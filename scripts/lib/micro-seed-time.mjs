/**
 * 수집 · 공급 스크립트의 시각 · 환경 유틸
 *
 * 🔴 사람이 읽는 시각은 KST 벽시계 문자열(`YYYY-MM-DD HH:mm`) 하나로 적는다.
 *    변환을 스크립트마다 새로 적으면 한 곳만 틀려도 "같은 순간" 이 아니게 된다.
 *    DB 는 `timestamp(3) without time zone` 에 UTC 벽시계로 저장된다(Prisma 규약) —
 *    이 파일은 **Date → KST 문자열** 방향만 담당한다.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const pad = (n) => String(n).padStart(2, '0')

/** Date → `YYYY-MM-DD HH:mm` (KST) */
export function kstString(date) {
  const k = new Date(date.getTime() + KST_OFFSET_MS)
  return `${k.getUTCFullYear()}-${pad(k.getUTCMonth() + 1)}-${pad(k.getUTCDate())} ${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}`
}

/**
 * `.env.local` 을 읽어 process.env 에 채운다. 이미 있는 값은 덮지 않는다.
 *
 * 🔴 dotenv 를 더하지 않는다 — 스크립트 몇 개 때문에 공용 package.json 을 늘리지 않는다.
 * 🔴 값을 출력하지 않는다. 이 함수는 아무것도 console 에 쓰지 않는다.
 */
export async function loadEnvLocal() {
  const { readFileSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const path = join(process.cwd(), '.env.local')
  if (!existsSync(path)) return
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!m) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (process.env[m[1]] === undefined) process.env[m[1]] = v
  }
}
