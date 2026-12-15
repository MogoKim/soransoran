/**
 * runtime manifest 파일 읽기·쓰기 — `runtime:deploy` 의 진짜 효과와 `runtime:isolation-check` fixture 가 같이 쓴다.
 *
 * 🔴 **쓰기는 받은 바이트를 그대로 쓴다.** 직렬화도 줄바꿈 추가도 하지 않는다.
 *    새 manifest 의 모양(JSON 들여쓰기 + 끝 줄바꿈 하나)은 `src/lib/runtime-deploy.ts` 의 `manifestBytesOf` 가 정한다.
 *
 *    막는 사고(2026-12-15 아침 배포): 쓰기 함수가 `${json}\n` 을 붙였다. 배포가 실패해 스스로 되돌릴 때
 *    미리 읽어 둔 원문(이미 끝에 `\n` 이 있다)을 같은 함수로 넘겨 끝이 `\n\n` 이 됐고(553바이트 vs 552),
 *    되돌림 뒤 대조가 「manifest 가 이전 값이 아니다」라는 거짓 잔여를 냈다.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

/** 없으면 null. 있으면 원문 그대로(trim 하지 않는다 — 되돌림 대조가 이 바이트와 비교한다) */
export function readManifestFile(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf-8') : null
}

/** 🔴 `bytes` 를 한 글자도 바꾸지 않고 원자적으로 쓴다 — 반쯤 쓰인 manifest 를 다음 검사가 읽지 않게 */
export function writeManifestFile(file: string, bytes: string): boolean {
  const tmp = `${file}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, bytes, { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, file)
    return true
  } catch { return false }
}
