/**
 * 네이버 카페 읽기 리듬 — 🔴 **사람이 읽는 속도 · 바퀴 시간 예산 · 날짜마다 다른 순서** (12-14 Safari 이관)
 *
 * 왜 이 파일이 있는가:
 *   Chrome 판은 글 하나를 3초 × 0.8~1.5 간격으로 열었다 — 12-11 22:20 바퀴는 본문 39편을 2.7분에 읽었다(편당 ≈4초).
 *   사람은 글자를 읽는다. 그래서 글을 연 뒤 **글 길이만큼 머문다**(초당 10자 · 20~90초 · ±30%).
 *   그런데 공급은 수집 시작 +15분에 돈다(`SUPPLY_AFTER_COLLECT_MINUTES`) — 늦게 읽은 글은 그 바퀴 공급을 놓친다.
 *   그래서 머무는 시간은 **바퀴 예산 안에서만** 늘린다: 실행기가 바퀴 시작 시각을 넘기고, 카페마다 남은 예산을
 *   남은 카페 수로 나눈 몫 안에 남은 글을 맞춘다. 🔴 예산이 모자라면 먼저 머무는 시간을 줄인다(하한 8초). 그래도 바퀴 마감
 *   (바퀴 시작 +12.5분 · 카페 넷이 함께 쓴다)에 닿으면 새 글을 열지 않는다 — 읽은 글은 남기고, 못 연 고른 글은
 *   다음 바퀴에 다시 후보다 — 마감에 걸린 회차는 후보의 앞 목록이 되지 않는다(`navercafe-list-carry.candidateMarkOf` · 고른 글은 순위 순 — 반응 자리 → 게시 최신 — 으로 열므로 넘어가는 것은 순위 끝의 글이다 · S2 ⑤).
 *
 *   날짜 · 바퀴마다 다른 시작 지연(0~2분)과 카페 순서는 **씨앗 난수**로 정한다 — 같은 날 같은 바퀴는 같은 값이라 기록으로 되짚을 수 있다.
 *
 * 🔴 순수 함수만 둔다 — 시계 · 난수는 부르는 쪽이 넘긴다(하네스 collect-safari-check 가 경계를 본다).
 * 🔴 이것은 자연화이지 우회가 아니다. 요청 수 · 하루 상한 · 차단기는 그대로다(늘리지 않는다).
 */

/**
 * 🔴 바퀴 시작(실행기 시작)부터 읽기를 끝낼 시각 — 공급 +15분 앞 2.5분 여유. 시작 지연도 이 안이다.
 * 🔴 **시계는 이것 하나다**(S2 ⑤ · 2026-12-15 — 옛 카페당 15분 실행 timeout 상수를 지웠다): 바퀴 마감(`cycleDeadlineMs`)이
 *    머묾을 맞추는 카페 몫 · 목록 · 본문을 새로 여는 마감 · 락 TTL(`LOCK_MAX_AGE_MS`) · 복구 손 실행 한도가 전부 이 값에서 나온다.
 */
export const CYCLE_READ_BUDGET_MS = 12.5 * 60_000
/** 바퀴 시작 지연 상한 — 날짜 · 바퀴 씨앗으로 0~2분 */
export const START_OFFSET_MAX_MS = 2 * 60_000
/** 글 읽기 속도(초당 글자) · 머무는 시간 하한/상한 · 흔들림 */
export const READ_CHARS_PER_SEC = 10
export const DWELL_MIN_MS = 20_000
export const DWELL_MAX_MS = 90_000
export const DWELL_JITTER = 0.3
/** 🔴 예산이 모자랄 때도 이만큼은 머문다 — 글을 열자마자 다음 글로 가지 않는다 */
export const DWELL_FLOOR_MS = 8_000
/** 글을 열기 전 짧은 틈(목록에서 제목을 고르는 시간) · 목록 쪽을 훑는 시간 */
export const OPEN_GAP_MS: readonly [number, number] = [2_000, 6_000]
export const LIST_DWELL_MS: readonly [number, number] = [5_000, 12_000]
/** 글 하나를 여는 데 드는 대략의 시간(틈 평균 + 화면 로드) — 예산 나눗셈에만 쓴다 */
export const OPEN_COST_MS = 6_000

/** 실행기 → 수집기 env — 바퀴 시작 시각(ms) · 이 카페 순번 · 카페 수 */
export const CYCLE_STARTED_AT_ENV = 'SORAN_COLLECT_CYCLE_STARTED_AT'
export const CAFE_INDEX_ENV = 'SORAN_COLLECT_CAFE_INDEX'
export const CAFE_COUNT_ENV = 'SORAN_COLLECT_CAFE_COUNT'

/** 문자열 씨앗 → [0,1) 난수열 (FNV-1a → mulberry32). 🔴 결정적이다 */
export function seededRandom(seed: string): () => number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) { h ^= seed.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  let a = h >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 🔴 바퀴 씨앗 — KST 날짜 + KST 시각(시:분). 사람이 읽는 값은 KST 다 */
export function cycleSeedOf(now: Date): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 16)
}

/** 씨앗 순서로 섞는다(Fisher–Yates) — 원본을 바꾸지 않는다 */
export function shuffledBy<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

export const between = (range: readonly [number, number], rand: () => number): number =>
  Math.floor(range[0] + rand() * (range[1] - range[0]))

export function startOffsetMs(rand: () => number): number {
  return Math.floor(rand() * START_OFFSET_MAX_MS)
}

/** 🔴 글 길이만큼 머문다 — 초당 10자 · 20~90초 · ±30% */
export function readDwellMs(chars: number, rand: () => number): number {
  const base = Math.min(DWELL_MAX_MS, Math.max(DWELL_MIN_MS, (Math.max(0, chars) / READ_CHARS_PER_SEC) * 1000))
  return Math.round(base * (1 - DWELL_JITTER + rand() * 2 * DWELL_JITTER))
}

/**
 * 🔴 **바퀴 마감 시각** — 바퀴 시작 + 읽기 예산. 이 시각이 지나면 목록 · 본문을 새로 열지 않는다(읽은 글은 남긴다).
 *    env 가 없으면(손 실행 · 복구 수집) 지금부터 바퀴 예산 전부다.
 */
export function cycleDeadlineMs(input: { nowMs: number; cycleStartedAtMs: number | null }): number {
  return (input.cycleStartedAtMs ?? input.nowMs) + CYCLE_READ_BUDGET_MS
}

/**
 * 🔴 **바퀴 마감으로 멈춘 회차가 실패인가** — 본문을 한 편도 못 읽었을 때만이다. 마감은 카페 넷이 나눠 쓰는 정상 경로라
 *    한 편이라도 읽었으면 정상 종료다(읽은 글은 남고 남은 고른 글은 N 안이면 다음 바퀴에 다시 후보다). 마감에 안 걸렸으면(null) 실패가 아니다.
 */
export function deadlineStopFailed(input: { deadlineLeft: number | null; bodyRows: number }): boolean {
  return input.deadlineLeft !== null && input.bodyRows === 0
}

/**
 * 🔴 **바퀴 마감으로 본문 0편에 멈춘 회차의 예외**(12-16 판정 결함 4) — 상세 단계(`deadlineStopFailed`)와 목록 단계(마감 뒤 목록 시작) 둘 다 이것을 던진다.
 *    수집기는 이 예외를 `failureCodeOf({ cycleDeadline: true })` 로 넘겨 `OTHER` 로 적는다 — 글자의 `timeout` 때문에
 *    `NETWORK`(연결 · 응답 실패)와 섞이지 않게 한다. 메시지 「실행 timeout — 바퀴 마감 …」은 로그를 세는 쪽을 위해 그대로 둔다.
 */
export class CycleDeadlineStop extends Error {}

/**
 * 🔴 이 카페가 읽기를 끝낼 시각 — 바퀴 마감까지 남은 몫을 **남은 카페 수로 나눈다**(앞 카페가 늦으면 뒤 카페 몫이 준다).
 *    머묾을 맞추는 데만 쓴다(`fitDwellMs`) — 새 요청을 멈추는 선은 바퀴 마감 하나다.
 */
export function cafeDeadlineMs(input: { nowMs: number; cycleStartedAtMs: number | null; cafeIndex: number; cafeCount: number }): number {
  const end = cycleDeadlineMs(input)
  const left = Math.max(1, input.cafeCount - input.cafeIndex)
  return input.nowMs + Math.max(0, end - input.nowMs) / left
}

/**
 * 🔴 예산 안의 머무는 시간 — 남은 글(지금 글 포함 `remaining`)마다 같은 몫을 쓴다고 보고, 그 몫에서 여는 시간을 뺀다.
 *    결과는 [DWELL_FLOOR_MS, 자연 머묾] 사이다. 예산이 다 떨어져도 하한만큼은 머문다(글을 건너뛰지 않는다).
 */
export function fitDwellMs(natural: number, input: { nowMs: number; deadlineMs: number; remaining: number }): number {
  const share = (input.deadlineMs - input.nowMs) / Math.max(1, input.remaining) - OPEN_COST_MS
  return Math.max(DWELL_FLOOR_MS, Math.min(natural, Math.floor(share)))
}

/**
 * 🔴 실행기 → 수집기 env(S2 ①) — 이 바퀴 **남은 읽는 수**(R_left · 앞 카페가 실제로 연 본문을 뺀 값)와
 *    **아직 안 돈 카페 id**(쉼표). 수집기가 이 둘로 이 카페 몫을 정한다(`collect-sources.cafeReadShare`).
 */
export const READ_LEFT_ENV = 'SORAN_COLLECT_READ_LEFT'
export const CAFES_AFTER_ENV = 'SORAN_COLLECT_CAFES_AFTER'

/** env → 읽는 수 자리. 남은 읽는 수가 숫자가 아니면 null — 수집기는 손 실행으로 보고 지금 바퀴 R 을 모든 카페와 나눈다 */
export function readQuotaSlotOf(env: Record<string, string | undefined>): { readLeft: number; cafesAfter: string[] } | null {
  const v = env[READ_LEFT_ENV]
  if (v === undefined || !/^\d+$/.test(v)) return null
  const cafesAfter = (env[CAFES_AFTER_ENV] ?? '').split(',').map((x) => x.trim()).filter((x) => x.length > 0)
  return { readLeft: Number(v), cafesAfter }
}

/** env → 바퀴 자리(숫자가 아니면 손 실행으로 본다) */
export function cycleSlotOf(env: Record<string, string | undefined>): { cycleStartedAtMs: number | null; cafeIndex: number; cafeCount: number } {
  const n = (v: string | undefined): number | null => (v !== undefined && /^\d+$/.test(v) ? Number(v) : null)
  const started = n(env[CYCLE_STARTED_AT_ENV])
  const idx = n(env[CAFE_INDEX_ENV])
  const count = n(env[CAFE_COUNT_ENV])
  if (started === null || idx === null || count === null || count < 1 || idx >= count) {
    return { cycleStartedAtMs: null, cafeIndex: 0, cafeCount: 1 }
  }
  return { cycleStartedAtMs: started, cafeIndex: idx, cafeCount: count }
}
