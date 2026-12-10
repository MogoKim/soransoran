#!/usr/bin/env tsx
/**
 * 제공사 선불 크레딧(402) 변이 시험 — 2026-12-05
 *
 *   npx tsx scripts/alert402-mutation.mts
 *
 * 보호 장치를 지운 코드로 `alert402-check` 를 다시 돌려 **FAIL 로 바뀌는지** 본다(검사 ① 하루 한 번 · ③ 시험 send 0 ·
 * ④ 402 는 대상을 소모하지 않는다 · ⑤ 공급 회차 멈춤 · ⑥ 댓글 회차 멈춤 · 시도 기억 · ⑦ 알림 실패는 삼킨다).
 * 🔴 문장은 파일에 정확히 한 번 있어야 한다(0 · 2 이상이면 무효 — 죽은 변이를 통과로 세지 않는다).
 * 🔴 **git 체크포인트로 되돌린다.** 겨냥 파일은 시작 때 HEAD 와 같아야 한다(미커밋이면 시작하지 않는다). 변이마다
 *    `git checkout -- <파일>` 로 되돌리고 시작 해시와 대조한다. 신호 · 예외에도 되돌린다. 끝나면 겨냥 파일 diff 0 을 확인한다.
 * 🔴 도는 동안 이 작업 트리를 고치지 않는다 · 다른 검사를 같이 돌리지 않는다. 운영 파일 · DB · 네트워크 · Slack 0.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

type Edit = { file: string; find: string; replace: string }
const F = {
  call: 'scripts/lib/supply-llm-call.mts',
  gf: 'src/lib/content-core/generation-failure.ts',
  ask: 'scripts/lib/content-core-ledger-ask.mts',
  judge: 'scripts/micro-seed-auto-judge.mts',
  pipe: 'scripts/lib/persona-comment-pipeline.ts',
  loop: 'scripts/lib/persona-comment-loop.mts',
  fu: 'src/lib/persona-comment-followup.ts',
}
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  // ① 하루 한 번
  { name: '① 하루 한 번 제거 — 402 마다 소진 알림',
    edits: [{ file: F.call, find: '      if (!alertDueToday(state, key, today)) return\n', replace: '' }] },
  { name: '① 「풀림」 조건 제거 — 그날 402 가 없어도 성공마다 풀림',
    edits: [{ file: F.call, find: '      if (!exhausted && state[PROVIDER_CREDIT_ALERT_KEYS.exhausted] !== today) return\n', replace: '' }] },
  { name: '① 못 보낸 알림도 보낸 것으로 적는다 — 그날 다시 보내지 않는다',
    edits: [{ file: F.call, find: '      if (r.sent) writeCreditAlertState(', replace: '      writeCreditAlertState(' }] },
  // ③ 시험 send 0 · 운영 상태 경로 가드
  { name: '③ 상태 경로 가드 무력화 — 시험 모드에서도 운영 상태 파일에 쓴다',
    edits: [{ file: F.call, find: '  if (!testMode) return\n', replace: '  return\n' }] },
  { name: '③ 기본 켜짐이 시험 격리 표식을 보지 않는다',
    edits: [{ file: F.call, find: '  if (i.testMode || i.canonical === null) return false', replace: '  if (i.canonical === null) return false' }] },
  { name: '③ 기본 알림이 장부를 가리지 않는다 — 어느 세션이든 Slack',
    edits: [{ file: F.call, find: 'creditDefault ? SLACK_PROVIDER_CREDIT_NOTIFY : null', replace: 'SLACK_PROVIDER_CREDIT_NOTIFY' }] },
  // ④ 402 는 대상을 소모하지 않는다
  { name: '④ 402 → unattempted 줄 제거 — 회차를 넘는 재시도로 센다',
    edits: [{ file: F.gf, find: "      if (lastCall === 'creditExhausted') return 'unattempted'\n", replace: '' }] },
  { name: '④ 402 분류 제거 — 400 과 같은 영구 거절(terminal)',
    edits: [{ file: F.gf, find: "    if (providerCreditExhausted(code)) return 'creditExhausted'\n", replace: '' }] },
  // ⑤ 공급 회차 멈춤
  { name: '⑤ 글 생성 회차 멈춤 제거 — 402 뒤에도 원천마다 보낸다',
    edits: [{ file: F.ask, find: '    if (creditExhausted) return BLOCKED\n', replace: '' }] },
  { name: '⑤ 판정 회차 멈춤 제거 — 402 뒤에도 판정 요청',
    edits: [{ file: F.judge, find: '    if (stopped) return notSent(JUDGE_CREDIT_STOPPED', replace: '    if (false) return notSent(JUDGE_CREDIT_STOPPED' }] },
  { name: '⑤ 판정 402 멈춤 판정 무력화 — 402 · 멈춤도 다시 묻는다',
    edits: [{ file: F.judge, find: '  return providerCreditExhausted(errorCode) || errorCode === JUDGE_CREDIT_STOPPED', replace: '  return false' }] },
  // ⑥ 댓글 회차 멈춤 · 시도 기억
  { name: '⑥ 댓글 파이프라인 402 멈춤 제거 — 다음 대상으로 계속 보낸다',
    edits: [{ file: F.pipe, find: '    if (!res.ok && providerCreditExhausted(res.errorCode)) {\n', replace: '    if (false) {\n' }] },
  { name: '⑥ 402 대상의 시작 기록을 지우지 않는다 — 「시도함」 이 남는다',
    edits: [{ file: F.loop, find: '    unsent.add(attemptKeyOf(last))', replace: '    void last' }] },
  { name: '⑥ 추가 댓글 402 를 회차 정지(FU_HALT)로 — 격리 · 결론 쪽',
    edits: [{ file: F.fu, find: "      if (providerCreditExhausted(c)) return 'FU_TRANSIENT'\n", replace: '' }] },
  // ⑦ 알림 실패는 삼킨다
  { name: '⑦ 알림을 try 밖에서 부른다 — 알림 실패가 호출 결과를 바꾼다',
    edits: [{ file: F.call, find: '    await this.alertProviderCredit(res, input)', replace: "    if (!res.ok) await this.creditNotify?.({ kind: 'exhausted', at: this.now(), stage: input.stage, model: input.model })\n    await this.alertProviderCredit(res, input)" }] },
]

const CHECK = 'scripts/alert402-check.mts'
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const git = (args: string[]): { status: number | null; out: string } => {
  const r = spawnSync('git', args, { encoding: 'utf-8' })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]

// 🔴 git 체크포인트 — 겨냥 파일이 HEAD 와 같지 않으면 시작하지 않는다(되돌릴 자리가 커밋이어야 한다)
const dirty = git(['status', '--porcelain', '--', ...files])
if (dirty.status !== 0 || dirty.out.trim() !== '') {
  console.log(`🔴 겨냥 파일이 HEAD 와 다르다 — 커밋한 뒤 돌린다\n${dirty.out}`)
  process.exit(1)
}
const HASH = new Map(files.map((f) => [f, sha(readFileSync(f, 'utf-8'))]))
const restore = (): void => {
  // 파일마다 따로 — zsh 단어 나누기 · 셸을 거치지 않는다(인자 배열)
  for (const f of files) {
    const r = git(['checkout', '--', f])
    if (r.status !== 0) console.log(`🔴 git checkout 실패 — ${f}: ${r.out.trim()}`)
  }
}
const assertRestored = (): void => {
  for (const [f, h] of HASH) {
    if (sha(readFileSync(f, 'utf-8')) !== h) { console.log(`🔴 원복 해시 불일치 — ${f}`); process.exit(1) }
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { restore(); process.exit(130) })

const runCheck = (): { failed: boolean; summary: string } => {
  const r = spawnSync(process.execPath, [...process.execArgv, CHECK], { encoding: 'utf-8', timeout: 600_000 })
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`
  if (r.status === 0) return { failed: false, summary: 'exit 0' }
  const f = text.split('\n').filter((l) => l.includes('FAIL') || l.includes('❌') || /Error/.test(l)).slice(0, 1).map((l) => l.trim().slice(0, 160))
  return { failed: true, summary: `exit ${String(r.status)} ${f.join('')}` }
}

let killed = 0
let survived = 0
let invalid = 0
try {
  const base = runCheck()
  if (base.failed) { console.log(`🔴 기준선 FAIL — ${base.summary}`); process.exit(1) }
  console.log('  ✅ 기준선 PASS')
  for (const m of MUTATIONS) {
    let valid = true
    for (const e of m.edits) {
      const cur = readFileSync(e.file, 'utf-8')
      const n = cur.split(e.find).length - 1
      if (n !== 1) { valid = false; console.log(`  ❌ 변이 무효(문장 ${n}회) — ${m.name} · ${e.file}`); break }
      writeFileSync(e.file, cur.replace(e.find, e.replace))
    }
    if (!valid) { invalid += 1; restore(); assertRestored(); continue }
    const r = runCheck()
    restore()
    assertRestored()
    if (r.failed) { killed += 1; console.log(`  ✅ 잡았다 — ${m.name}\n       ${r.summary}`) } else { survived += 1; console.log(`  ❌ 살아남았다 — ${m.name}`) }
  }
} finally { restore() }
assertRestored()
const after = git(['status', '--porcelain', '--', ...files])
if (after.out.trim() !== '') { console.log(`🔴 끝난 뒤 겨냥 파일 diff 가 남았다\n${after.out}`); process.exit(1) }
const ok = survived === 0 && invalid === 0
console.log(`\n${ok ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${killed} · 살아남음 ${survived} · 무효 ${invalid} · git 원복 · 해시 · diff 0 확인`)
process.exit(ok ? 0 : 1)
