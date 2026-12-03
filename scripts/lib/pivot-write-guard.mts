/**
 * 피벗 전환 밤 운영 도구(R3 게시판 되돌림 · 옛 갱년기톡 #갱년기 태그) 공용 — 🔴 순수 판정 + 파일 입출력.
 *
 * 세 모드는 같다.
 *   게이트(기본)                    — DB 쓰기 0 · 대상 목록 · 수 · id 목록 파일 · 확인 지문
 *   --execute --ids=<파일>          — 그 id 들만 쓴다 · 장부(JSONL) · 두 번 실행 안전
 *   --restore --ledger=<파일>       — 장부로 되돌린다
 *
 * 🔴 시험과 운영을 가른다(기억 「운영 write 스크립트를 시험 삼아 돌리지 않는다」).
 *    격리 DB(sentinel `SORAN_ISOLATED_DB=yes-throwaway` + localhost + `soran_test`)가 아니면 전부 운영으로 본다.
 *    운영에서 쓰기(--execute · --restore)는 `--production --confirm=<지문>` 둘 다 있어야 열린다.
 *    지문은 그 실행이 건드릴 id 집합에서 나온다 — 다른 목록 · 다른 장부에는 맞지 않는다.
 *    거절은 DB 에 붙기 전에 끝난다(쓰기 0 · 접속 0).
 * 🔴 DATABASE_URL 은 부르는 셸이 준다 — `.env.local` · canonical env 를 읽지 않는다(운영 주소를 실수로 잡지 않게).
 */
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'

export type ToolMode = 'gate' | 'execute' | 'restore'

export type ToolArgs = {
  mode: ToolMode
  ids: string | null
  ledger: string | null
  out: string | null
  production: boolean
  confirm: string | null
}

const VALUE_FLAGS = ['--ids', '--ledger', '--out', '--confirm'] as const
const BOOL_FLAGS = ['--execute', '--restore', '--production'] as const

/** 인자 해석 — 모르는 플래그 · 빈 값 · 모드와 안 맞는 짝은 전부 거절(오타가 조용히 다른 모드로 가지 않게) */
export function parseToolArgs(argv: readonly string[]): { ok: true; args: ToolArgs } | { ok: false; problems: string[] } {
  const problems: string[] = []
  const values = new Map<string, string>()
  const bools = new Set<string>()
  for (const a of argv) {
    const eq = a.indexOf('=')
    const key = eq < 0 ? a : a.slice(0, eq)
    if ((VALUE_FLAGS as readonly string[]).includes(key)) {
      const v = eq < 0 ? '' : a.slice(eq + 1).trim()
      if (v === '') problems.push(`${key}=<값> 이 비었다`)
      else if (values.has(key)) problems.push(`${key} 가 두 번 왔다`)
      else values.set(key, v)
    } else if ((BOOL_FLAGS as readonly string[]).includes(a)) {
      bools.add(a)
    } else {
      problems.push(`모르는 인자: ${a}`)
    }
  }
  const execute = bools.has('--execute')
  const restore = bools.has('--restore')
  if (execute && restore) problems.push('--execute 와 --restore 는 함께 쓰지 않는다')
  const mode: ToolMode = execute ? 'execute' : restore ? 'restore' : 'gate'
  if (mode === 'execute' && !values.has('--ids')) problems.push('--execute 는 --ids=<게이트가 낸 id 목록 파일> 이 필요하다')
  if (mode === 'restore' && !values.has('--ledger')) problems.push('--restore 는 --ledger=<장부 파일> 이 필요하다')
  if (mode === 'restore' && values.has('--ids')) problems.push('--restore 는 --ids 를 받지 않는다(장부가 대상이다)')
  if (mode === 'gate' && (values.has('--ids') || values.has('--ledger'))) problems.push('게이트 모드는 --ids · --ledger 를 받지 않는다')
  if (mode === 'gate' && (bools.has('--production') || values.has('--confirm'))) problems.push('게이트 모드는 쓰지 않는다 — --production · --confirm 은 쓰기 모드에만')
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    args: {
      mode,
      ids: values.get('--ids') ?? null,
      ledger: values.get('--ledger') ?? null,
      out: values.get('--out') ?? null,
      production: bools.has('--production'),
      confirm: values.get('--confirm') ?? null,
    },
  }
}

export const ISOLATED_SENTINEL = 'yes-throwaway'
const ISOLATED_URL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/

export type DbEnv =
  | { kind: 'isolated' }
  | { kind: 'production' }
  | { kind: 'missing' }
  | { kind: 'contradiction'; reason: string }

/** 이 env 가 가리키는 DB — 격리 셋(sentinel · localhost · soran_test)이 모두 맞을 때만 격리다. 나머지는 운영으로 본다 */
export function classifyDbEnv(env: { DATABASE_URL?: string; SORAN_ISOLATED_DB?: string }): DbEnv {
  const url = (env.DATABASE_URL ?? '').trim()
  if (url === '') return { kind: 'missing' }
  const sentinel = (env.SORAN_ISOLATED_DB ?? '').trim()
  const isolatedUrl = ISOLATED_URL.test(url)
  if (sentinel === ISOLATED_SENTINEL && isolatedUrl) return { kind: 'isolated' }
  if (sentinel !== '') return { kind: 'contradiction', reason: 'SORAN_ISOLATED_DB 가 있는데 DATABASE_URL 이 격리 주소(localhost · soran_test)가 아니다' }
  return { kind: 'production' }
}

/**
 * 🔴 쓰기를 여는가 — 쓰기 모드에서만 부른다. 게이트 모드는 쓰지 않으므로 env 와 무관하게 돈다.
 *    운영: `--production` + `--confirm=<이 실행의 지문>` 둘 다. 격리: 둘 다 없어야 한다(시험이 운영 플래그를 익히지 않게).
 */
export function judgeWrite(input: { env: DbEnv; production: boolean; confirm: string | null; digest: string }):
  { ok: true } | { ok: false; problems: string[] } {
  const { env } = input
  if (env.kind === 'missing') return { ok: false, problems: ['DATABASE_URL 이 없다 — 부르는 셸에서 넘긴다'] }
  if (env.kind === 'contradiction') return { ok: false, problems: [env.reason] }
  if (env.kind === 'isolated') {
    if (input.production || input.confirm !== null) return { ok: false, problems: ['격리 DB 인데 --production · --confirm 이 왔다 — 어느 DB 인지 다시 본다'] }
    return { ok: true }
  }
  const problems: string[] = []
  if (!input.production) problems.push('운영 DB 로 보인다 — --production 이 없다')
  if (input.confirm === null) problems.push(`운영 DB 로 보인다 — --confirm=${input.digest} 가 없다(이 실행의 id 집합 지문)`)
  else if (input.confirm !== input.digest) problems.push(`--confirm 이 이 실행의 지문과 다르다(지금 지문 ${input.digest}) — 목록 · 장부가 바뀌었다`)
  return problems.length === 0 ? { ok: true } : { ok: false, problems }
}

/** Post id 모양(cuid) — 공백 · 따옴표 · 경로가 섞인 줄을 id 로 받지 않는다 */
export const POST_ID_SHAPE = /^[a-z0-9]{20,40}$/

/** id 목록 파일 — 한 줄에 id 하나 · `#` 줄과 빈 줄은 건너뛴다 · 중복은 하나로 */
export function parseIdsFile(text: string): { ids: string[]; problems: string[] } {
  const ids: string[] = []
  const seen = new Set<string>()
  const problems: string[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) return
    if (!POST_ID_SHAPE.test(line)) { problems.push(`${i + 1}번째 줄이 글 id 모양이 아니다`); return }
    if (seen.has(line)) return
    seen.add(line)
    ids.push(line)
  })
  return { ids, problems }
}

export function formatIdsFile(ids: readonly string[], header: readonly string[]): string {
  return [...header.map((h) => `# ${h}`), ...ids, ''].join('\n')
}

/** 확인 지문 — 이 실행이 건드릴 대상 집합(정렬 · 중복 제거)의 sha256 앞 16자. 순서가 달라도 같은 집합이면 같다 */
export function digestOf(keys: readonly string[]): string {
  const sorted = [...new Set(keys)].sort()
  return createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 16)
}

/** JSONL 한 줄씩 — 깨진 줄은 problems 로 모은다(건너뛰지 않고 보이게) */
export function parseJsonl(text: string): { rows: unknown[]; problems: string[] } {
  const rows: unknown[] = []
  const problems: string[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (line === '') return
    try { rows.push(JSON.parse(line)) } catch { problems.push(`${i + 1}번째 줄이 JSON 이 아니다`) }
  })
  return { rows, problems }
}

/** 장부 한 줄 덧붙이기 — 쓰기 직전 · 직후에 부른다(앞 줄이 먼저 디스크에 있다) */
export function appendLedger(path: string, entry: object): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8' })
}

/** 기본 파일 이름에 쓰는 시각 — 2026-12-03T14-05-09 꼴(파일 이름에 콜론을 쓰지 않는다) */
export function fileStamp(now: Date): string {
  return now.toISOString().slice(0, 19).replace(/:/g, '-')
}
