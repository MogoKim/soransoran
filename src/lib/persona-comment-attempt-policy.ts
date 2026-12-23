/**
 * 첫 댓글 **시도 기억 정책** — 🔴 순수 함수. 파일 · DB · 시계 · 네트워크 없음
 *
 * 🔴 **왜 생겼나** (2026-11-01 · D20 첫 댓글 재시도).
 *
 *    한 글의 첫 댓글 window 안에서 회차가 여러 번 돈다. 후보가 댓글 관문에서 막히면 적재가 0건이라
 *    **다음 회차가 읽는 상태는 그대로**였고, 같은 글에 같은 Persona × 같은 역할을 다시 보냈다
 *    (10회 호출 · distinct 조합 5개 · 반복 4개). 돈은 나갔고 같은 결과가 나왔다.
 *
 * 🔴 **계약 하나** — 같은 글의 발행 후 첫 댓글 window(대화 마감 8시간) 안에서는 provider 에 이미 보낸 동일
 *    `postId × personaCode × reactionRole` 조합을 다시 선택 · 전송하지 않는다.
 *    새 조합이 없으면 반복하지 않고 유료 호출 0 으로 끝난다.
 *
 * 🔴 **TTL 은 날짜가 아니다.** `postPublishedAtMs + THREAD_DEADLINE_MS` 다 — 자정을 넘어도 같은 8시간 계약이다.
 *    첫 댓글을 받을 수 있는 기간과 같은 값이다(`judgeAutoLane` ①). 옛 판은 재는 60분(`AUTO_FIRST_COMMENT_WINDOW_MS`)이었다 —
 *    기간이 8시간으로 늘었는데 기억이 60분이면 61분째부터 같은 조합을 다시 보내고, 스키마가 61분째 시도 줄을 거절한다(2026-12-10).
 *
 * 🔴 **기억하는 것은 조합과 결과 코드뿐이다.** 후보 댓글 본문 · prompt · 원문 · detail 은 이 타입에 자리가 없다 —
 *    스키마가 그 밖의 키를 거절한다(파일이 손으로 고쳐져도 본문이 들어올 길이 없다).
 *
 * 🔴 **Gate ⑧ 실패는 글 × Persona 범위다** (2026-11-07 D20). ⑧ 의 원인은 역할이 아니라 그 Persona 의 말투다 —
 *    같은 글에 역할만 바꿔 다시 보내면 같은 말버릇으로 다시 막혔다(P14 · P17 · P24 · P26 · P39, 혼자 공개된 글의 60분 소진).
 *    그래서 `failedGates` 에 `⑧:*` 가 남은 항목은 그 글에서 **그 Persona 의 모든 역할**을 뺀다. 다른 글은 막지 않는다.
 *    파일 모양(v1)은 바꾸지 않는다 — 이미 적고 있는 `failedGates` 에서 파생한다(옛 reader 와 rollback 이 같은 파일을 읽는다).
 *
 * 🔴 **lane 두 개가 같은 모양 · 같은 함수를 쓴다** (2026-11-14 H1 · 추가 댓글 starvation).
 *    · 첫 댓글 lane(`FIRST_COMMENT_ATTEMPT_LANE`, 기본값) — 위 8시간 계약 그대로다. 기본 인자라 기존 호출부는 바뀌지 않는다.
 *      두 lane 훅(`replaceableOnRestart` · `startBlockedBy`)은 첫 댓글에서 "바꾸지 않음 · 더 막지 않음" 이다.
 *    · 추가 댓글 lane(`FOLLOWUP_ATTEMPT_LANE` · `persona-comment-followup.ts`) — 기억은 **시도한 KST 날의 자정까지**다.
 *      실패를 typed 분류 코드(`FU_*`, `blockCodes` 에 싣는다)로 나눠 **그 분류의 최소 범위만** 막는다 —
 *      Persona · 글 · 글 × Persona 중 하나. 글 전체를 실패 하나로 막지 않는다(정상 Persona 재선정을 막았다).
 *    두 lane 은 **다른 파일**에 적는다(저장소가 lane 이름으로 파일을 고른다) — 한 lane 의 기억이 다른 lane 을 막지 않는다.
 *
 * 🔴 **막힌 글 미룸도 이 기억에서 센다** (2026-12-17) — `blockedPostDeferrals`. 새 상태 파일은 없다.
 *
 * 🔴 이 모듈은 Gate · threshold · 상수 · 비용 · Queue · 발행을 건드리지 않는다.
 */
import { THREAD_DEADLINE_MS } from './persona-thread-target'
import { dedupKeyOf } from './persona-comment-queue'

export const ATTEMPT_JOURNAL_VERSION = 1

/** 🔴 `STARTED` = provider 앞에 적은 시작 기록. 이후는 pipeline 의 단계와 같은 낱말이다(provider 를 부른 뒤의 결과만) */
export const ATTEMPT_STEPS = [
  'STARTED', 'PROVIDER_FAILED', 'PARSE_FAILED', 'ENQUEUE_BLOCKED', 'WRITE_SKIPPED', 'WRITE_FAILED', 'ENQUEUED',
] as const
export type AttemptStep = (typeof ATTEMPT_STEPS)[number]

export type AttemptEntry = {
  postId: string
  personaCode: string
  reactionRole: string
  /** 🔴 TTL 의 기준 — 글이 공개된 시각이다 */
  postPublishedAtMs: number
  attemptedAtMs: number
  step: AttemptStep
  /** 막은 관문 `관문:결과` (예: `②:regenerate`) — 🔴 본문 · detail 은 싣지 않는다 */
  failedGates: readonly string[]
  /** 적재 계약이 막은 사유 코드 */
  blockCodes: readonly string[]
}

export type AttemptJournal = { version: typeof ATTEMPT_JOURNAL_VERSION; entries: readonly AttemptEntry[] }

/**
 * 🔴 **시도 기억의 기간 · 범위** — lane 마다 하나. 파일 모양(v1)은 같다.
 *    `expiresAtMs` 는 그 기억이 끝나는 시각(포함)이고, `allExpiredAtMs(t)` 는 t 에 마지막으로 쓴 장부의 모든 기억이
 *    끝난 시각(포함)이다 — 손상본 자동 복구는 그 뒤에만 한다(그 전에는 무엇을 보냈는지 모르므로 fail-closed).
 */
export type AttemptLane = {
  readonly name: 'first-comment' | 'followup'
  /** 사유 문장에 싣는 기간 이름 — 본문 · 경로가 아니다 */
  readonly windowLabel: string
  readonly expiresAtMs: (e: Pick<AttemptEntry, 'postPublishedAtMs' | 'attemptedAtMs'>) => number
  /** 🔴 시도는 글 공개 뒤 이 시간(포함) 안에서만 일어난다 — 스키마가 그 밖의 줄을 거절한다 */
  readonly attemptWindowMs: number
  readonly allExpiredAtMs: (lastWriteMs: number) => number
  /**
   * 🔴 같은 조합의 기억 `prev` 를 새 시작 기록으로 **바꿔도 되는가**(한 조합 한 줄 · 파일 모양 유지).
   *    첫 댓글은 언제나 false — 같은 조합 재전송 금지가 그 lane 의 계약이다.
   */
  readonly replaceableOnRestart: (prev: AttemptEntry) => boolean
  /**
   * 🔴 lane 고유의 마지막 방어선 — 막아야 하면 사유, 아니면 null. `live` 는 이 lane 기간 안의 기억이다.
   *    첫 댓글은 언제나 null(조합 · ⑧ 규칙만 쓴다).
   */
  readonly startBlockedBy: (live: readonly AttemptEntry[], e: AttemptEntry) => string | null
}

/** 🔴 첫 댓글 lane — 발행 + 대화 마감(8시간). 모든 함수의 기본값이다 */
export const FIRST_COMMENT_ATTEMPT_LANE: AttemptLane = Object.freeze({
  name: 'first-comment',
  windowLabel: '8시간 window',
  expiresAtMs: (e: Pick<AttemptEntry, 'postPublishedAtMs' | 'attemptedAtMs'>) => e.postPublishedAtMs + THREAD_DEADLINE_MS,
  attemptWindowMs: THREAD_DEADLINE_MS,
  allExpiredAtMs: (lastWriteMs: number) => lastWriteMs + THREAD_DEADLINE_MS,
  replaceableOnRestart: () => false,
  startBlockedBy: () => null,
})

/** 🔴 조합 열쇠는 Queue 의 `dedupKey` 와 같다 — 같은 자리를 같은 이름으로 부른다 */
export function attemptKeyOf(c: { postId: string; personaCode: string; reactionRole: string }): string {
  return dedupKeyOf(c.postId, c.personaCode, c.reactionRole)
}

/** 이 기억이 끝나는 시각(포함) — 첫 댓글은 발행 + 8시간 · 추가 댓글은 시도한 KST 날의 끝 */
export function attemptExpiresAtMs(
  e: Pick<AttemptEntry, 'postPublishedAtMs' | 'attemptedAtMs'>, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): number {
  return lane.expiresAtMs(e)
}

/** 🔴 window 는 경계 포함이다(`judgeAutoLane` 도 정확히 8시간이면 통과). 그 뒤에는 글이 대상이 아니라 기억할 이유가 없다 */
export function isAttemptActive(
  e: Pick<AttemptEntry, 'postPublishedAtMs' | 'attemptedAtMs'>, nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): boolean {
  return nowMs <= attemptExpiresAtMs(e, lane)
}

export function activeAttempts(
  entries: readonly AttemptEntry[], nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): AttemptEntry[] {
  return entries.filter((e) => isAttemptActive(e, nowMs, lane))
}

/** 🔴 planner 의 feasible 단계가 제외할 **정확한 조합** 집합 — ⑧ 밖의 실패는 조합 범위다(다른 역할은 다른 조합) */
export function attemptedComboKeys(
  entries: readonly AttemptEntry[], nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): Set<string> {
  return new Set(activeAttempts(entries, nowMs, lane).map(attemptKeyOf))
}

/** 글 × Persona 열쇠 — 역할을 뺀다 */
export function postPersonaKeyOf(c: { postId: string; personaCode: string }): string {
  return `${c.postId}:${c.personaCode}`
}

/**
 * 🔴 Gate ⑧(말투 반복 · seed · 구조화 나열)이 **막은** 시도인가 — `failedGates` 의 `⑧:<막는 결과>` 로만 본다.
 *    `failedGates` 는 pass 가 아닌 것을 다 적으므로 `⑧:notRun`(표본 부족 · ⑧ 이 돌지 않았다)도 들어온다.
 *    그것은 ⑧ 이 막은 것이 아니다 — 다른 관문 실패를 글 × Persona 로 올리지 않는다.
 */
const VOICE_BLOCKING_GATES: ReadonlySet<string> = new Set(['⑧:review', '⑧:regenerate', '⑧:reject'])
export const isVoiceFailure = (e: Pick<AttemptEntry, 'failedGates'>): boolean =>
  e.failedGates.some((g) => VOICE_BLOCKING_GATES.has(g))

/** 🔴 이 lane window 안에서 ⑧ 로 막혀 **그 글에서는** 다시 부르지 않는 글 × Persona */
export function voiceFailedPostPersonaKeys(
  entries: readonly AttemptEntry[], nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): Set<string> {
  return new Set(activeAttempts(entries, nowMs, lane).filter(isVoiceFailure).map(postPersonaKeyOf))
}

/**
 * 🔴 Persona 별로 이 window 안에서 **적재되지 못하고 끝난 시도 수**. planner 는 "덜 쓴 사람부터" 줄을 세우는데,
 *    탈락한 사람은 댓글이 안 늘어 다음 글에서도 맨 앞이었다(같은 사람이 연달아 1번으로 서서 연달아 탈락).
 *    탈락도 차례를 한 번 쓴 것으로 센다 — 격리가 아니라 순서다. 기억이 끝나면(첫 댓글은 발행 + 8시간) 저절로 사라진다.
 */
export function failedAttemptCounts(
  entries: readonly AttemptEntry[], nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): Map<string, number> {
  const out = new Map<string, number>()
  for (const e of activeAttempts(entries, nowMs, lane)) {
    if (e.step === 'ENQUEUED' || e.step === 'WRITE_SKIPPED') continue
    out.set(e.personaCode, (out.get(e.personaCode) ?? 0) + 1)
  }
  return out
}

// ─────────────────────────────────────────────────────────
// 막힌 글 미룸 — 새 상태 없이 이 기억에서 센다 (2026-12-17 · 리듬 3판 S5)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **막힌 글 미룸** (2026-12-17 · 리듬 3판 S5 · P11). 한 글의 후보가 한 회차에 **전부 관문에 막히면** 그 글의 다음 시도를 미룬다.
 *    막힌 회차가 1번이면 다음 회차(미루지 않음) · 2번이면 마지막으로 막힌 회차 + 30분 · 3번부터 + 2시간.
 *    관문에 계속 막히는 건강 질문 글 한 편이 회차마다 한 벌 + 재시도 한 벌을 다시 만들어 하루 245회를 쓴 일(12-16)을 막는다.
 *    🔴 돈을 아끼는 규칙이다 — 글 · 댓글 내용을 막지 않고, 첫 댓글을 영영 닫지도 않는다(대화 마감 8시간 안에서 다시 고른다).
 *
 *    · 상태 파일 · DB 칸을 새로 두지 않는다 — 이 기억(첫 댓글 시도 장부) 줄에서 순수하게 센다. 기억이 끝나면(공개 + 8시간) 같이 끝난다.
 *    · 한 회차 = 같은 글의 같은 `attemptedAtMs` — 라운드 1 과 같은 회차 재시도는 회차 시각 하나를 쓴다.
 *    · 「전부 관문에 막힘」= 그 회차의 줄이 모두 `ENQUEUE_BLOCKED` 이고 사유 코드가 `GATE_NOT_FULL_PASS` 뿐이다.
 *      provider 실패 · 시작 기록만 남은 줄 · 다른 적재 사유가 하나라도 섞인 회차는 막힌 회차로 세지 않는다.
 *    · 실회원 글도 같다 — 글 id 로만 센다.
 *    · 한 번이라도 막힌 글은 그 뒤 회차에서 같은 회차 재시도도 하지 않는다(`previouslyBlockedPostIds`) — 한 편 8시간 10 + 5 × 5 = 35회.
 */
export const BLOCKED_POST_DEFER_MS: readonly number[] = Object.freeze([0, 30 * 60_000, 2 * 3_600_000])
const GATE_BLOCK_CODE = 'GATE_NOT_FULL_PASS'

const isGateBlockedEntry = (e: AttemptEntry): boolean =>
  e.step === 'ENQUEUE_BLOCKED' && e.blockCodes.length > 0 && e.blockCodes.every((c) => c === GATE_BLOCK_CODE)

export type BlockedPostDeferral = {
  postId: string
  /** 이 기억 안에서 후보가 전부 관문에 막힌 회차 수 */
  blockedRuns: number
  lastBlockedAtMs: number
  /** 이 시각(포함)부터 다시 고른다 */
  notBeforeMs: number
}

/** 🔴 이 기억 안에서 글마다 「후보가 전부 관문에 막힌 회차」의 시각들 — 막힌 회차가 없는 글은 넣지 않는다. 첫 댓글 lane 전용 */
function blockedRunTimesByPost(entries: readonly AttemptEntry[], nowMs: number): Map<string, number[]> {
  const runsByPost = new Map<string, Map<number, AttemptEntry[]>>()
  for (const e of activeAttempts(entries, nowMs, FIRST_COMMENT_ATTEMPT_LANE)) {
    const runs = runsByPost.get(e.postId) ?? new Map<number, AttemptEntry[]>()
    runs.set(e.attemptedAtMs, [...(runs.get(e.attemptedAtMs) ?? []), e])
    runsByPost.set(e.postId, runs)
  }
  const out = new Map<string, number[]>()
  for (const [postId, runs] of runsByPost) {
    const blockedAts = [...runs].filter(([, es]) => es.every(isGateBlockedEntry)).map(([at]) => at)
    if (blockedAts.length > 0) out.set(postId, blockedAts)
  }
  return out
}

/**
 * 🔴 **앞 회차에서 한 번이라도 후보가 전부 관문에 막힌 글** (2026-12-17 · 메인 판정 — 막힌 글 한 편 8시간 ≤ 40회).
 *    이 글들은 그 뒤 회차에서 같은 회차 재시도(라운드 2)를 하지 않는다 — 한 벌(라운드 1)만 보낸다.
 *    막힌 적 없는 글의 재시도는 그대로다. 미룸(`blockedPostDeferrals`)과 같은 기억 · 같은 판정에서 센다.
 */
export function previouslyBlockedPostIds(entries: readonly AttemptEntry[], nowMs: number): Set<string> {
  return new Set(blockedRunTimesByPost(entries, nowMs).keys())
}

/** 🔴 지금(`nowMs`) 미뤄 둔 글 — 글 id → 사유. 미룰 것이 없는 글은 넣지 않는다. 첫 댓글 lane 전용 */
export function blockedPostDeferrals(entries: readonly AttemptEntry[], nowMs: number): Map<string, BlockedPostDeferral> {
  const out = new Map<string, BlockedPostDeferral>()
  for (const [postId, blockedAts] of blockedRunTimesByPost(entries, nowMs)) {
    const lastBlockedAtMs = Math.max(...blockedAts)
    const delay = BLOCKED_POST_DEFER_MS[Math.min(blockedAts.length, BLOCKED_POST_DEFER_MS.length) - 1]!
    const notBeforeMs = lastBlockedAtMs + delay
    if (notBeforeMs > nowMs) out.set(postId, { postId, blockedRuns: blockedAts.length, lastBlockedAtMs, notBeforeMs })
  }
  return out
}

// ─────────────────────────────────────────────────────────
// 파일 모양 — 엄격하게 읽는다. 모르는 모양은 fail-closed
// ─────────────────────────────────────────────────────────

export type AttemptParse =
  | { ok: true; journal: AttemptJournal }
  | { ok: false; code: 'JSON_INVALID' | 'SCHEMA_MISMATCH'; reason: string }

const ENTRY_KEYS = [
  'postId', 'personaCode', 'reactionRole', 'postPublishedAtMs', 'attemptedAtMs', 'step', 'failedGates', 'blockCodes',
] as const
/** 관문 번호(①~⑨ 등)와 결과 낱말 — 자유 문장이 들어올 수 없는 모양이다 */
const FAILED_GATE_RE = /^[^\s:]{1,8}:[A-Za-z_-]{1,32}$/
const BLOCK_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const ID_RE = /^[^\s:]{1,128}$/
const LIST_MAX = 32

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStringList = (v: unknown, re: RegExp): v is string[] =>
  Array.isArray(v) && v.length <= LIST_MAX && v.every((x) => typeof x === 'string' && re.test(x))

function entryProblem(raw: unknown, lane: AttemptLane): string | null {
  if (!isRecord(raw)) return '항목이 객체가 아니다'
  const keys = Object.keys(raw)
  if (keys.length !== ENTRY_KEYS.length || !ENTRY_KEYS.every((k) => keys.includes(k))) return '항목 키가 계약과 다르다'
  for (const k of ['postId', 'personaCode', 'reactionRole'] as const) {
    const v = raw[k]
    if (typeof v !== 'string' || !ID_RE.test(v)) return `${k} 모양이 맞지 않는다`
  }
  for (const k of ['postPublishedAtMs', 'attemptedAtMs'] as const) {
    const v = raw[k]
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return `${k} 가 양의 정수가 아니다`
  }
  // 🔴 시도는 글이 공개된 뒤 그 lane 범위 안에서만 일어난다(경계 포함 — 런타임이 쓰는 범위와 같다)
  const publishedAtMs = raw.postPublishedAtMs as number
  const attemptedAtMs = raw.attemptedAtMs as number
  if (attemptedAtMs < publishedAtMs || attemptedAtMs > publishedAtMs + lane.attemptWindowMs) {
    // 첫 댓글 lane 은 기억 기간 = 시도 범위라 그 이름을 쓴다. 추가 댓글 lane 의 이름(KST 하루)은 기억 기간이지 시도 범위가 아니다
    return `attemptedAtMs 가 글 발행 후 ${lane.name === 'first-comment' ? lane.windowLabel : '시도 범위'} 밖이다`
  }
  if (!(ATTEMPT_STEPS as readonly unknown[]).includes(raw.step)) return 'step 이 계약 밖이다'
  if (!isStringList(raw.failedGates, FAILED_GATE_RE)) return 'failedGates 모양이 맞지 않는다'
  if (!isStringList(raw.blockCodes, BLOCK_CODE_RE)) return 'blockCodes 모양이 맞지 않는다'
  return null
}

/** 🔴 읽기만 한다 — 고치지 않는다. 깨졌으면 부르는 쪽이 유료 생성을 닫는다 */
export function parseAttemptJournal(text: string, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE): AttemptParse {
  let raw: unknown
  try { raw = JSON.parse(text) } catch {
    return { ok: false, code: 'JSON_INVALID', reason: 'JSON 을 읽지 못했다' }
  }
  if (!isRecord(raw) || Object.keys(raw).length !== 2 || raw.version !== ATTEMPT_JOURNAL_VERSION || !Array.isArray(raw.entries)) {
    return { ok: false, code: 'SCHEMA_MISMATCH', reason: `최상위 모양이 v${ATTEMPT_JOURNAL_VERSION} 계약과 다르다` }
  }
  for (const [i, e] of raw.entries.entries()) {
    const why = entryProblem(e, lane)
    if (why !== null) return { ok: false, code: 'SCHEMA_MISMATCH', reason: `entries[${i}] — ${why}` }
  }
  // 🔴 같은 조합은 한 줄이다 — 시작 기록이 중복을 거절하므로, 두 줄이면 손으로 고쳐졌거나 깨진 파일이다
  const seen = new Set<string>()
  for (const [i, e] of (raw.entries as AttemptEntry[]).entries()) {
    const key = attemptKeyOf(e)
    if (seen.has(key)) return { ok: false, code: 'SCHEMA_MISMATCH', reason: `entries[${i}] — 같은 조합이 두 번 있다` }
    seen.add(key)
  }
  return { ok: true, journal: { version: ATTEMPT_JOURNAL_VERSION, entries: raw.entries as AttemptEntry[] } }
}

export function serializeAttemptJournal(entries: readonly AttemptEntry[]): string {
  const journal: AttemptJournal = { version: ATTEMPT_JOURNAL_VERSION, entries }
  return `${JSON.stringify(journal)}\n`
}

// ─────────────────────────────────────────────────────────
// 변경 — 새 배열을 돌려준다. 만료된 기억은 쓸 때마다 털어 파일이 커지지 않는다
// ─────────────────────────────────────────────────────────

export type StartResult =
  | { ok: true; entries: AttemptEntry[] }
  | { ok: false; reason: string }

/** 🔴 시작 기록. 같은 조합이 window 안에 이미 있으면 거절한다 — 두 번째 전송의 마지막 방어선 */
export function withAttemptStarted(
  entries: readonly AttemptEntry[], e: AttemptEntry, nowMs: number, lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): StartResult {
  // 🔴 파일에 들어갈 줄은 읽을 때와 같은 스키마를 지금 통과해야 한다 — 잘못된 줄 하나가 장부 전체를 닫지 않게
  const bad = entryProblem(e, lane)
  if (bad !== null) return { ok: false, reason: `시작 기록 모양이 어긋났다 — ${bad}` }
  const live = activeAttempts(entries, nowMs, lane)
  const key = attemptKeyOf(e)
  /**
   * 🔴 lane 이 허락한 같은 조합 기억만 새 시작으로 바꾼다 — 추가 댓글 lane 은 적재로 끝난 조합(다음 자리의 새 시도)과
   *    일시 실패(`FU_TRANSIENT`)만 허락한다. 첫 댓글 lane 은 아무것도 바꾸지 않는다(같은 조합은 거절).
   */
  const kept = live.filter((x) => !(attemptKeyOf(x) === key && lane.replaceableOnRestart(x)))
  if (kept.some((x) => attemptKeyOf(x) === key)) {
    return { ok: false, reason: `같은 조합이 이 ${lane.windowLabel} 안에서 이미 전송 기록에 있다` }
  }
  // 🔴 lane 고유의 마지막 방어선(추가 댓글 — 오늘 격리된 Persona · 글 · 글 × Persona). 첫 댓글은 null
  const laneBlock = lane.startBlockedBy(kept, e)
  if (laneBlock !== null) return { ok: false, reason: laneBlock }
  // 🔴 마지막 방어선 — ⑧ 로 막힌 글 × Persona 는 역할만 바꿔 다시 보내지 않는다
  if (live.some((x) => isVoiceFailure(x) && postPersonaKeyOf(x) === postPersonaKeyOf(e))) {
    return { ok: false, reason: `이 글에서 같은 Persona 가 이 ${lane.windowLabel} 안에 이미 ⑧ 로 막혔다 — 역할만 바꿔 다시 보내지 않는다` }
  }
  if (e.step !== 'STARTED') return { ok: false, reason: '시작 기록의 step 은 STARTED 여야 한다' }
  return { ok: true, entries: [...kept, e] }
}

export type AttemptOutcomeUpdate = {
  key: string
  step: AttemptStep
  failedGates: readonly string[]
  blockCodes: readonly string[]
}

/**
 * 🔴 결과 갱신 — 같은 항목의 step · 실패 관문 · 사유 코드만 바꾼다. 조합 · 시각은 건드리지 않는다.
 *    기록이 없는 열쇠는 `missing` 으로 돌려준다(조용히 버리지 않는다).
 */
export function withAttemptOutcomes(
  entries: readonly AttemptEntry[], updates: readonly AttemptOutcomeUpdate[], nowMs: number,
  lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): { entries: AttemptEntry[]; missing: string[] } {
  const live = activeAttempts(entries, nowMs, lane)
  const byKey = new Map(updates.map((u) => [u.key, u]))
  const hit = new Set<string>()
  const next = live.map((e) => {
    const u = byKey.get(attemptKeyOf(e))
    if (u === undefined) return e
    hit.add(u.key)
    return { ...e, step: u.step, failedGates: [...u.failedGates], blockCodes: [...u.blockCodes] }
  })
  return { entries: next, missing: updates.filter((u) => !hit.has(u.key)).map((u) => u.key) }
}

/**
 * 🔴 **보내지 않은 것과 같은 시작 기록을 지운다** (2026-12-05 · 선불 크레딧 소진 402). 제공사가 돈 없이 거절한 대상은
 *    시도가 아니다 — 충전한 뒤 같은 window 안에서 처음처럼 다시 고를 수 있어야 한다. 🔴 `STARTED` 줄만 지운다 —
 *    결과가 적힌 시도(provider 답 · 관문 결과)는 지우지 않는다. 지울 줄이 없는 열쇠는 `missing` 으로 돌려준다.
 */
export function withoutStartedAttempts(
  entries: readonly AttemptEntry[], keys: readonly string[], nowMs: number,
  lane: AttemptLane = FIRST_COMMENT_ATTEMPT_LANE,
): { entries: AttemptEntry[]; missing: string[] } {
  const live = activeAttempts(entries, nowMs, lane)
  const drop = new Set(keys)
  const hit = new Set<string>()
  const next = live.filter((e) => {
    const k = attemptKeyOf(e)
    if (!drop.has(k) || e.step !== 'STARTED') return true
    hit.add(k)
    return false
  })
  return { entries: next, missing: keys.filter((k) => !hit.has(k)) }
}

/**
 * 🔴 pipeline 결과 → 기록할 요약. provider 를 부른 뒤의 단계만 기록 대상이다(그 밖은 `null`).
 *    관문은 `통과가 아닌 것`만, 사유는 코드만 — 🔴 문장 · 본문은 받지도 않는다.
 */
export function attemptOutcomeOf(o: {
  step: string
  gates?: readonly { gate: string; outcome: string }[]
  blockCodes?: readonly string[]
}): Omit<AttemptOutcomeUpdate, 'key'> | null {
  if (o.step === 'STARTED' || !(ATTEMPT_STEPS as readonly string[]).includes(o.step)) return null
  const failedGates = (o.gates ?? []).filter((g) => g.outcome !== 'pass').map((g) => `${g.gate}:${g.outcome}`)
    .filter((x) => FAILED_GATE_RE.test(x)).slice(0, LIST_MAX)
  const blockCodes = (o.blockCodes ?? []).filter((c) => BLOCK_CODE_RE.test(c)).slice(0, LIST_MAX)
  return { step: o.step as AttemptStep, failedGates, blockCodes }
}
