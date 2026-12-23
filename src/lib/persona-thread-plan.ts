/**
 * 글 하나의 **대화 계획** — 🔴 순수 함수. DB · 시계 · 네트워크 · provider 없음
 *
 * 계획은 코드가, 말은 모델이 정한다. 글 id · 원천 댓글 수 · 공개 시각으로 그 글에 Persona 댓글이 몇 개 달릴지, 자리마다 누가 어디에
 * 어떤 모양으로 언제 말할지가 정해진다. 길이는 계획이 정하지 않는다 — 자리마다 뽑는 실제 댓글 하나의 꼴 값이 정한다(`persona-comment-form`). 저장하지 않는다 — 같은 글은 언제 다시 세워도 같은 계획이다.
 *
 * 🔴 크기는 실제 최종 댓글 수 분포에서 글 id 씨앗으로 한 번 뽑는다(`threadSizeOf` · 최대 12). 원천 수의 크기는 따르지 않는다.
 *    자리 시각은 실제 시차 곡선 × 시계로 공개 시각에서 정한다(`slotTimesOf`). 자리 종류 · 모양 · 순서도 글 id 씨앗이다.
 *    숫자(분포 표 · 곡선 · 계획 최대 · 구조 상한 · 대화 마감)는 `persona-thread-target` 에, 시계의 재료(존재 곡선 표)는
 *    `persona-presence-table` 에만 있다.
 *
 * · 1번 자리는 첫 댓글 레인(`persona-comment-auto-lane`)의 것이다. 이 파일은 2번 자리부터 정한다.
 * · 자리 종류는 셋뿐이다 — 글에 답(새 사람) · 글쓴이가 앞 댓글에 답 · 다른 사람이 앞 댓글에 답.
 * · 자리가 지금 설 수 있는지(대상이 살아 있는지 · 사람이 있는지)는 부르는 쪽이 사실로 본다. 계획은 **먼저 서 볼 순서**와 목표 시각만 준다.
 */
import { createHash } from 'node:crypto'

import { PRESENCE_DAY_HOURS, communityPresenceAt } from './persona-presence-table'
import { REAL_REACTION_SHARE, type ReactionType } from './persona-reaction-roles'
import {
  MEMBER_POST_SOURCE, MEMBER_POST_THREAD_SIZE, PLAN_AUTHOR_SEATS_MAX, PLAN_MIN_GAP_MS, PLAN_RUNNER_TICK_MS,
  THREAD_DEADLINE_MS, THREAD_LAG_CURVE, THREAD_SIZE_SHARE, type ThreadSource,
} from './persona-thread-target'

export { PLAN_MIN_GAP_MS, THREAD_DEADLINE_MS } from './persona-thread-target'

/** [0, 1) — sha256 앞 13자리. 계획의 모든 선택과 동률 순서가 이것 하나로 정해진다 */
export function unitOf(...parts: readonly string[]): number {
  const hex = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 13)
  return parseInt(hex, 16) / 2 ** 52
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** KST = UTC + 9시간(일광 절약 없음) */
const KST_OFFSET_MS = 9 * HOUR_MS

/** 누적 몫 표에서 u 가 처음 들어가는 칸 — 몫 없는 칸은 빠지고 남은 몫을 1로 다시 맞춘다 */
const cdfOf = <T>(rows: readonly (readonly [T, number])[]): readonly (readonly [T, number])[] => {
  const total = rows.reduce((a, [, w]) => a + Math.max(0, w), 0)
  let acc = 0
  return rows.flatMap(([v, w]) => {
    if (!(w > 0)) return []
    acc += w / total
    return [[v, acc] as const]
  })
}
const pick = <T>(cdf: readonly (readonly [T, number])[], u: number): T => (cdf.find(([, upTo]) => u < upTo) ?? cdf[cdf.length - 1]!)[0]

const SIZE_CDF = cdfOf(THREAD_SIZE_SHARE)

/**
 * 🔴 **글당 Persona 댓글 수(첫 댓글 포함) — 크기 계산 함수는 이것 하나다.** 러너 · 발행 트랜잭션 · 단계 증거가 같이 부른다.
 *    · 실회원 글(`MEMBER_POST_SOURCE`) → `MEMBER_POST_THREAD_SIZE`(3). 분포에서 뽑지 않는다
 *    · 원천 수를 모른다(null · 관측 실패 · 큐 행 없는 Persona 글) · 유한한 수가 아니거나 음수(손상) → 1(첫 댓글만). 지어내지 않는다
 *    · 원천 수 s(0 이상) → 분포에서 글 id 씨앗으로 뽑은 값 그대로(1~`THREAD_PLAN_MAX`). 크기는 원천 수의 크기를 따르지 않는다 —
 *      실제 최종 분포를 따른다. 원천 수는 「안다」는 사실만 쓴다(모르는 글만 1)
 */
export function threadSizeOf(postId: string, sourceComments: ThreadSource): number {
  if (sourceComments === MEMBER_POST_SOURCE) return MEMBER_POST_THREAD_SIZE
  if (sourceComments === null || !Number.isFinite(sourceComments) || sourceComments < 0) return 1
  return pick(SIZE_CDF, unitOf('plan-size', postId))
}

/** KST 시(0~23) — UTC ms + 9시간. 🔴 `Date` 의 로컬 시간대를 쓰지 않는다 */
export function kstHourOf(ms: number): number {
  return Math.floor((((ms + KST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS / HOUR_MS)
}

/**
 * 🔴 **시계 = 커뮤니티 존재 곡선을 낮 평균 1 로 맞춘 24칸** — 새벽 상수를 따로 두지 않는다(겹 하나 · 존재 곡선 2026-12-22).
 *    새벽 한 시간은 낮의 약 9분의 1 · 저녁 봉우리는 1 을 조금 넘는다. 값은 `persona-presence-table` 이 정한다.
 */
const ACTIVITY_RATE_BY_HOUR: readonly number[] = (() => {
  const all = Array.from({ length: 24 }, (_, h) => communityPresenceAt(h))
  const day = PRESENCE_DAY_HOURS.reduce((a, h) => a + all[h]!, 0) / PRESENCE_DAY_HOURS.length
  return all.map((p) => p / day)
})()

/** 이 시각(UTC ms)의 한 시간이 몇 활동 시간인가 — KST 시로 본다(낮 09~16시 평균 = 1) */
export function activityRateAt(ms: number): number {
  return ACTIVITY_RATE_BY_HOUR[kstHourOf(ms)]!
}

/** 다음 정시(UTC 정시 = KST 정시) */
const nextHourOf = (ms: number): number => (Math.floor(ms / HOUR_MS) + 1) * HOUR_MS

/** [fromMs, toMs) 의 활동 시간 합(ms) */
export function activeMsBetween(fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return Number.NaN
  let sum = 0
  for (let t = fromMs; t < toMs;) {
    const next = Math.min(nextHourOf(t), toMs)
    sum += (next - t) * activityRateAt(t)
    t = next
  }
  return sum
}

/** fromMs 에서 활동 시간 activeMs 가 지난 벽시계 시각 — `activeMsBetween` 의 역. 수가 아닌 입력은 NaN(그 자리는 서지 않는다) */
export function wallClockAfter(fromMs: number, activeMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(activeMs)) return Number.NaN
  let t = fromMs
  let left = Math.max(0, activeMs)
  for (;;) {
    const rate = activityRateAt(t)
    const next = nextHourOf(t)
    if (left <= (next - t) * rate) return t + left / rate
    left -= (next - t) * rate
    t = next
  }
}

/** 곡선의 역함수 — 몫 u ∈ [0, 1) → 공개 뒤 활동 시간(ms). 구간 안은 선형 */
export function lagOfShare(u: number): number {
  for (let i = 1; i < THREAD_LAG_CURVE.length; i += 1) {
    const [t0, s0] = THREAD_LAG_CURVE[i - 1]!
    const [t1, s1] = THREAD_LAG_CURVE[i]!
    if (u < s1) return t0 + ((t1 - t0) * (u - s0)) / (s1 - s0)
  }
  return THREAD_LAG_CURVE[THREAD_LAG_CURVE.length - 1]![0]
}

/**
 * 🔴 **계획의 자리 시각 — 실제 시차 곡선 × 시계 · 대화 마감 안.** 2번 자리부터 `count` 개, 오름차순(순번이 클수록 늦다).
 *    창 = [공개, 공개 + 대화 마감 − 러너 틱 2개]. 창의 활동 시간 합 A 를 구하고, 자리 i 마다 몫 u(글 id 씨앗)를
 *    곡선의 역함수로 활동 시간으로 바꿔 A / (곡선 끝) 로 줄인 뒤, 시계를 거슬러 벽시계 시각으로 놓는다.
 *    새벽(KST 01~05시)은 활동이 낮의 약 9분의 1 이라 자리가 거의 놓이지 않는다. 공개 시각에서 전부 정해진다 — 뒤늦게 생기는 자리가 없다.
 *    🔴 운영 레인 예약 글(`operator-schedule` · 정책 S3)이 같은 함수를 부른다 — 새 시각 규칙을 만들지 않으려고 export 한다.
 */
export function slotTimesOf(postId: string, count: number, startMs: number): number[] {
  const endMs = startMs + THREAD_DEADLINE_MS - 2 * PLAN_RUNNER_TICK_MS
  const scale = activeMsBetween(startMs, endMs) / THREAD_LAG_CURVE[THREAD_LAG_CURVE.length - 1]![0]
  return Array.from({ length: Math.max(0, count) }, (_, i) =>
    Math.min(endMs, Math.floor(wallClockAfter(startMs, lagOfShare(unitOf('plan-at', postId, String(i + 2))) * scale))))
    .sort((a, b) => a - b)
}

/**
 * 🔴 **다음 자리가 설 수 있는 가장 이른 시각 = max(그 자리 목표 시각, 직전 Persona 댓글 + 최소 간격).**
 *    생성 판정 · 발행 재판정(`persona-comment-followup`) · 운영 예약 글(`operator-schedule`)이 같은 식을 쓴다.
 */
export function slotDueAtMs(slotAtMs: number, lastPersonaMs: number): number {
  return Math.max(slotAtMs, lastPersonaMs + PLAN_MIN_GAP_MS)
}

/** 글에 답(새 사람의 새 댓글) · 글쓴이 답글 · 다른 사람의 답글 */
export type PlanSeatKind = 'post' | 'author' | 'reply'

export type PlanSlot = {
  /** 이 글의 몇 번째 Persona 댓글인가(2부터) */
  ordinal: number
  kind: PlanSeatKind
  /** 이 자리의 모양 — 한마디(other) · 공감 · 되묻기 · 경험으로 답 · 부드러운 다른 의견(글에 답 · 답글 자리만) */
  shape: ReactionType
  /** 🔴 이 자리의 목표 시각(UTC ms · 공개 시각 기준 절대 시각) — 실제로 서는 가장 이른 시각은 `slotDueAtMs` 다 */
  atMs: number
}

export type ThreadPlan = { size: number; slots: readonly PlanSlot[] }

/** 자리 종류가 허용하는 모양 — 그 안에서 실제 몫(`REAL_REACTION_SHARE`)으로 뽑는다 */
/**
 * 🔴 **부드러운 다른 의견(`rebuttal`)은 글에 답 · 답글 자리에만**(댓글 ② · 창업자 11-28 결정 2 — 실제 카페만큼 · 첫 댓글 제외).
 *    글쓴이 자리에는 없다 — 글쓴이가 자기 글에 반박하지 않는다. 첫 댓글(1번 자리)은 이 표 밖이다(`COMMENT_REACTION_ROLES` 에 없다).
 *    🔴 모양만 바뀐다 — 크기 · 자리 종류 · 순서 · 시각은 다른 씨앗이라 열린 글의 계획이 그대로다(`comment2-check` ⑧).
 */
const SHAPES: Readonly<Record<PlanSeatKind, readonly ReactionType[]>> = {
  post: ['other', 'empathy', 'question', 'experience', 'rebuttal'],
  author: ['other', 'experience', 'question'],
  reply: ['other', 'empathy', 'question', 'rebuttal'],
}
/** 자리 종류의 몫 — 새 사람의 글에 답 절반 · 글쓴이 답글 4분의 1(상한 `PLAN_AUTHOR_SEATS_MAX`) · 나머지 답글 */
const POST_SHARE = 0.5
const AUTHOR_SHARE = 0.25
/** 허용된 모양들의 누적 몫 — 몫 없는 모양은 빠지고 남은 몫을 1로 다시 맞춘다 */
const shapeCdfOf = (shapes: readonly ReactionType[]): readonly (readonly [ReactionType, number])[] => {
  const total = shapes.reduce((a, r) => a + (REAL_REACTION_SHARE[r] ?? 0), 0)
  let acc = 0
  return shapes.flatMap((r) => {
    const w = REAL_REACTION_SHARE[r] ?? 0
    if (w <= 0) return []
    acc += w / total
    return [[r, acc] as const]
  })
}
const SHAPE_CDF: Readonly<Record<PlanSeatKind, readonly (readonly [ReactionType, number])[]>> = {
  post: shapeCdfOf(SHAPES.post), author: shapeCdfOf(SHAPES.author), reply: shapeCdfOf(SHAPES.reply),
}

/** 자리 종류별 개수 — 4개 이상인 글은 글쓴이 아닌 사람이 3명 이상(첫 댓글 1 + 새 댓글 2)이 되게 한다 */
function kindCounts(size: number): Record<PlanSeatKind, number> {
  const extras = size - 1
  const post = size >= 4 ? Math.max(2, Math.round(extras * POST_SHARE)) : size === 3 ? 1 : 0
  const author = Math.min(PLAN_AUTHOR_SEATS_MAX, extras - post, Math.max(1, Math.round(extras * AUTHOR_SHARE)))
  return { post, author, reply: extras - post - author }
}

/**
 * @param sourceComments 그 글 원천의 댓글 수(`sourceCommentCountOf` — 그 글을 낸 큐 행의 적재 때 관측) · 모르면 null(첫 댓글만) ·
 *        실회원 글이면 `MEMBER_POST_SOURCE`(크기 3 · `threadSourceForPost`).
 * @param startMs 그 글의 공개 시각(UTC ms) — 자리 시각의 기준이다.
 *        🔴 둘 다 기본값이 없다. 부르는 곳(생성 판정 · 발행 트랜잭션 · 단계 증거)이 같은 판독을 넘겨야 한 곳만 고친 상태가 컴파일되지 않는다.
 */
export function threadPlanOf(postId: string, sourceComments: ThreadSource, startMs: number): ThreadPlan {
  const size = threadSizeOf(postId, sourceComments)
  const counts = kindCounts(size)
  const kinds = (Object.keys(counts) as PlanSeatKind[])
    .flatMap((k) => Array.from({ length: counts[k] }, (_, n) => ({ k, u: unitOf('plan-order', postId, k, String(n)) })))
    .sort((a, b) => a.u - b.u).map((x) => x.k)
  // 🔴 묻는 글에 답하는 사람이 앞쪽에 있어야 한다 — 세 번째 댓글 안에 "글에 답"이 하나는 온다
  const firstPost = kinds.indexOf('post')
  if (firstPost > 1) { kinds.splice(firstPost, 1); kinds.splice(1, 0, 'post') }
  const times = slotTimesOf(postId, size - 1, startMs)
  const slots = kinds.map((kind, i): PlanSlot => {
    const ordinal = i + 2
    return { ordinal, kind, shape: pick(SHAPE_CDF[kind], unitOf('plan-shape', postId, String(ordinal))), atMs: times[i]! }
  })
  return { size, slots }
}

/**
 * 🔴 **계획의 첫 "글에 답" 자리의 순번**(댓글 ②) — 글이 묻는다면 그 물음에 답하는 자리다. 없으면 null(크기 2 · 3 의 일부 계획).
 *    위에서 첫 "글에 답"을 세 번째 댓글 안으로 당겨 두었으므로 2 또는 3 이다.
 */
export function firstPostOrdinalOf(plan: ThreadPlan): number | null {
  return plan.slots.find((s) => s.kind === 'post')?.ordinal ?? null
}

/**
 * 🔴 **계획이 세울 수 있는 글쓴이 아닌 화자 수의 최대** — 첫 댓글 1 + 글쓴이 자리가 아닌 자리 수.
 *    단계 증거 「타인 3명」의 분모가 이것으로 갈린다: 이 값이 3 아래인 글(계획 1~3)은 계획을 다 채워도 타인 3명이 산술로 불가다.
 */
export function otherVoicesMaxOf(plan: ThreadPlan): number {
  return 1 + plan.slots.filter((s) => s.kind !== 'author').length
}

/**
 * 이 순번의 자리. 순번은 지운 댓글까지 세어 올라가므로 계획 크기를 넘을 수 있다 — 그때는 마지막 자리를 쓴다
 * (계획을 다 채웠는지는 **살아 있는 댓글 수**로 부르는 쪽이 본다).
 */
export function planSlotAt(plan: ThreadPlan, ordinal: number): PlanSlot | null {
  if (plan.slots.length === 0 || ordinal < 2) return null
  return plan.slots[Math.min(ordinal, plan.size) - 2] ?? plan.slots[plan.slots.length - 1]!
}
