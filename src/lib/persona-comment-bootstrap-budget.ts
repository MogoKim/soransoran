/**
 * bootstrap 댓글 **예산** — 🔴 순수 함수. DB · 시계 · 네트워크 없음
 *
 * 🔴 **왜 30% 를 쓰지 않는가** (2026-09-11).
 *
 *    `judgeRatio` 는 "전체 댓글 중 Persona 가 30% 를 넘지 않는다" 로 예산을 만든다.
 *    그 규칙은 **사람이 이미 말하고 있는 곳**을 지키는 규칙이다.
 *    그런데 초기에는 실회원 댓글이 0 이고, 0 에 30% 를 곱하면 언제나 0 이다 —
 *    즉 **아무도 없으니 아무것도 만들지 않는다**가 되고, 그러면 영원히 아무도 없다.
 *
 *    초기 단계의 질문은 "사람 대비 몇 %인가" 가 아니라
 *    **"오늘 내보낸 글이 대화가 시작된 것처럼 보이는가"** 다.
 *    그래서 예산의 정본을 **오늘 관리형 공개 글에 남은 댓글 자리 수**로 잡는다.
 *
 * 🔴 **30% 는 지우지 않는다.** `organic` 단계로 내려가 그대로 살아 있다.
 *    초기 단계가 끝나면 다시 그 규칙이 예산을 만든다.
 *
 * 🔴 **coverage 50% 는 폐기했다** (2026-09-11). 옛 판은 "절반은 댓글 0 으로 남긴다" 였다.
 *    그 규칙이 지키려던 것은 "자동 응답기처럼 보이지 않기" 였는데, 실제로 남긴 것은
 *    **댓글이 하나도 없는 글이 절반**이라는 상태였다. 사람이 글을 열었을 때
 *    아무도 없으면 그 사람도 쓰지 않는다 — 그것이 지금 막고 있는 바로 그 일이다.
 *    지금 정본은 **모든 관리형 글에 자리를 열고, 댓글 0 인 글을 먼저 채운다**.
 */

// 🔴 순수 표만 가져온다(그날 공개 목표) — scale-profile 은 시계 · DB 를 읽지 않는다
import { isRuntimeStage, profileOf } from './scale-profile'

/**
 * 🔴 **bootstrap 운영 예산의 글당 자리 기준.** 구조 상한과 분리한다 (2026-11-04).
 *
 *    공개 구조는 한 글에 Persona 댓글을 구조 상한(`PERSONA_COMMENTS_PER_POST_MAX`)까지 허용하지만, 그 숫자를 곧바로
 *    첫 댓글 예산에 곱하면 상한 변경만으로 provider 호출 여력과 러너 용량이 두 배가 된다.
 *    5는 첫 댓글·일반 planner 의 글당 자리 기준이다. 추가 댓글은 이 값을 쓰지 않는다 — 글의 대화 계획과
 *    승인 profile(`deriveCommentScale` 이 계산)이 센다.
 *    10은 `persona-target-rules`·발행 트랜잭션·대화 감사가 막는 **글당 구조 상한**이고,
 *    5는 이 모듈이 쓰는 **하루 운영 용량 기준**이다. 어느 쪽도 목표 수량이 아니다.
 */
export const BOOTSTRAP_SLOTS_PER_POST = 5

/**
 * 🔴 하루 절대 상한 — 글이 아무리 많아도 이보다 많이 달지 않는다.
 *
 *    공개 글 100/day · 운영 예산 기준 5건의 곱이 500 이다.
 *    구조 상한이 커져도 이 값을 올리지 않는다. 실제 추가 댓글은 별도 승인 profile 이 더 좁게 막는다.
 *
 * 🔴 **첫 댓글과 추가 댓글이 같은 500 을 나눠 쓴다 — 첫 댓글 몫을 먼저 뗀다** (2026-12-08).
 *    첫 댓글은 500 끝까지 쓴다(`judgeBootstrapBudget`). 추가 댓글 · 답글은 `followupDailyCapOf`(500 − 첫 댓글 몫)까지만 쓴다.
 *    옛 판은 두 레인이 500 을 먼저 온 순서대로 썼다 — 12-07 19시쯤 500 이 차 저녁 공개 6편이 첫 댓글 0 이었다(FIRST_COMMENT_SHORT 43/50).
 */
export const BOOTSTRAP_DAILY_MAX = 500

/**
 * 한 글이 bootstrap 대상이 될 수 있는가를 판정하는 데 필요한 것만.
 * 🔴 본문도 제목도 받지 않는다 — 여기서 개인정보를 다루지 않는다.
 */
export type ManagedPostFacts = {
  /** `judgePostAuthor` 가 답한 작성자 유형 */
  authorKind: 'persona' | 'admin' | 'automated' | 'member' | 'operator' | 'unknown'
  /** 본문이 외부 커뮤니티에서 온 것인가. 모르면 null */
  externalSourced: boolean | null
  /**
   * 🔴 이 글에 **이미 있는 Persona 댓글 수**. 모르면 null — 그 글만 뺀다.
   *
   *    옛 판은 `hasPersonaComment: boolean` 이었다. 있으면 글을 통째로 뺐기 때문에
   *    "4건 있으니 1자리 남았다" 를 말할 수 없었다 — 글당 1건 계약의 잔재다.
   */
  personaCommentCount: number | null
  /** 글이 공개된 시각(`publishAt ?? createdAt`). 첫 댓글 몫(`countManagedPosts` 의 `clock`)을 셀 때만 쓴다. 모르면 null */
  publishedAtMs?: number | null
}

/**
 * 🔴 첫 댓글 몫을 세는 시계 — 부르는 쪽(DB 판독)이 넣는다. 이 파일은 시계를 읽지 않는다.
 *    `awaitingWindowMs` 는 첫 댓글을 받을 수 있는 기간 = 대화 마감(`THREAD_DEADLINE_MS` 8시간)이다 — 그 안의 글만 첫 댓글을 기다린다.
 */
export type ManagedClock = { nowMs: number; dayStartMs: number; awaitingWindowMs: number }

export type ManagedCount = {
  /** 댓글 자리가 하나라도 남은 글 수 */
  eligible: number
  /** 🔴 **오늘 열려 있는 댓글 자리 총합** — 예산의 정본이다 */
  openSlots: number
  /** 왜 빠졌는가 — 🔴 회차를 죽이지 않고 **그 글만** 뺀다 */
  excluded: Readonly<Record<string, number>>
  /**
   * 🔴 **첫 댓글을 기다리는 글 수** — 대화 마감(8시간) 안에 공개됐고 Persona 댓글이 0 인 관리형 글.
   *    읽는 중 지연(3~9분 · `firstCommentDelayMs`)과 무관하게 센다 — 지연이 안 지난 글도 곧 첫 댓글 자리가 필요하다.
   *    `clock` 없이 세면 null(모름).
   */
  awaitingFirstComment: number | null
  /** 오늘(KST) 공개된 **Persona 작성** 관리형 글 수 — 그날 공개 목표와 대조한다. `clock` 없이 세면 null */
  personaPostsToday: number | null
}

/** 🔴 DB count 가 될 수 있는 값인가 — NaN·Infinity·음수·소수·비-number 를 전부 막는다 */
const isCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0

/**
 * 🔴 **하나가 이상하다고 회차 전체를 죽이지 않는다.**
 *
 *    출처를 못 읽은 글 한 편 때문에 오늘 예산이 0 이 되면,
 *    운영자는 원인을 찾는 대신 검사를 끄게 된다. 그 글만 빼고 나머지로 센다.
 *    단, **빠진 이유는 반드시 센다** — 조용히 줄어드는 것이 가장 나쁘다.
 */
export function countManagedPosts(rows: readonly ManagedPostFacts[], clock?: ManagedClock): ManagedCount {
  const excluded: Record<string, number> = {}
  const drop = (why: string): void => { excluded[why] = (excluded[why] ?? 0) + 1 }
  let eligible = 0
  let openSlots = 0
  let awaiting = 0
  let personaToday = 0
  /**
   * 🔴 첫 댓글 몫 재료 — 자리 판정과 **같은 글 · 같은 작성자 판정**에서 센다(두 번째 조회 0).
   *    공개 시각을 모르는 글은 "기다린다"로 세고 "오늘 공개됐다"로는 세지 않는다 — 둘 다 몫을 키우는 쪽(첫 댓글 보호)이다.
   */
  const tallyFirst = (r: ManagedPostFacts, count: number): void => {
    if (clock === undefined) return
    const at = typeof r.publishedAtMs === 'number' && Number.isFinite(r.publishedAtMs) ? r.publishedAtMs : null
    if (at !== null && at > clock.nowMs) return
    if (count === 0 && (at === null || clock.nowMs - at <= clock.awaitingWindowMs)) awaiting += 1
    if (r.authorKind === 'persona' && at !== null && at >= clock.dayStartMs) personaToday += 1
  }
  for (const r of rows) {
    if (r.externalSourced === null) { drop('출처 불명'); continue }
    if (r.externalSourced) { drop('외부 커뮤니티 원문'); continue }
    if (r.authorKind === 'member') { drop('실회원 글'); continue }
    /**
     * 🔴 **운영자 직접 글은 자동 예산에 중립이다** (2026-09-17).
     *
     *    창업자가 운영용 이름으로 글을 쓴다고 해서 자동 댓글 자리가 늘거나 줄지 않는다.
     *    늘리면 "수동 활동이 자동 여력을 움직인다" 가 되고, 그 순간 관제가
     *    자동 레인의 상태를 수동 활동과 분리해 읽을 수 없게 된다.
     *    빼면 계산에 들어가지 않으므로 **수동 작성 전후의 `openSlots` 가 같다** —
     *    그것이 이 레인이 자동 운영과 분리됐다는 유일한 증명이다.
     *
     * 🔴 "차감하지 않는다" 와 "더하지 않는다" 를 함께 지키는 자리는 여기뿐이다.
     */
    if (r.authorKind === 'operator') { drop('운영자 직접 글'); continue }
    if (r.authorKind === 'unknown') { drop('작성자 유형 불명'); continue }
    if (!isCount(r.personaCommentCount)) { drop('기존 Persona 댓글 수 불명'); continue }
    tallyFirst(r, r.personaCommentCount)
    const slots = BOOTSTRAP_SLOTS_PER_POST - r.personaCommentCount
    if (slots <= 0) { drop(`운영 예산 기준 ${BOOTSTRAP_SLOTS_PER_POST}건이 이미 찼다`); continue }
    eligible += 1
    openSlots += slots
  }
  return {
    eligible, openSlots, excluded,
    awaitingFirstComment: clock === undefined ? null : awaiting,
    personaPostsToday: clock === undefined ? null : personaToday,
  }
}

export type FirstCommentReserve = {
  /** 🔴 하루 500 에서 첫 댓글을 위해 먼저 떼어 두는 건수 */
  reserve: number
  /** 지금 첫 댓글을 기다리는 글 */
  awaiting: number
  /** 그날 공개 목표 중 아직 공개되지 않은 글 */
  scheduledLeft: number
  /** 사람이 읽는 한 줄 */
  detail: string
}

/**
 * 🔴 **첫 댓글 몫 — 오늘 아직 첫 댓글을 받아야 할 글 수.** 정의는 여기 하나다 (2026-12-08).
 *
 *    몫 = 기다리는 글 + max(0, 그날 공개 목표 − 오늘 공개된 Persona 글)
 *
 *    · 그날 공개 목표는 공개 러너가 따르는 그 값(`profileOf(stage).dailyTarget` · `original-post-publish-tx`)이다 — 새 추정 식이 아니다.
 *    · 추가 댓글 회차의 돈 몫(`firstCommentReserveUsd`)과 발행 트랜잭션 · 회차의 건수 몫(`followupDailyCapOf`)이 **같은 이 수**에서 나온다.
 *      옛 판은 돈 몫만 회차 안 인라인 식으로 셌고, 그 식은 읽는 중(3~9분) 글을 빠뜨렸다.
 *    · 공급이 목표에 못 미친 날은 모자란 만큼 몫이 자정까지 남는다 — 추가 댓글이 그만큼 덜 나간다(최대 = 목표 − 실제 공개).
 *
 * 🔴 **모르면 null** — 관리형 글을 못 셌거나(조회 실패 · 시계 없음) 그날 단계를 모르면 몫을 지어내지 않는다.
 *    null 이면 추가 댓글이 0 이다(첫 댓글은 그대로). 추가 댓글은 같은 모름(단계 모름 → profile 검증)에서 원래도 0 이고,
 *    조회 실패는 첫 댓글 예산(`openSlots` NaN)도 원래 닫는다 — 이 기본값이 새로 닫는 정상 경로는 없다.
 */
export function firstCommentReserveOf(
  managed: ManagedCount | null, runtimeStage: string | null,
): FirstCommentReserve | null {
  if (managed === null || !isCount(managed.awaitingFirstComment) || !isCount(managed.personaPostsToday)) return null
  if (!isRuntimeStage(runtimeStage)) return null
  const target = profileOf(runtimeStage).dailyTarget
  const scheduledLeft = Math.max(0, target - managed.personaPostsToday)
  const reserve = managed.awaitingFirstComment + scheduledLeft
  return {
    reserve, awaiting: managed.awaitingFirstComment, scheduledLeft,
    detail: `첫 댓글 몫 ${reserve} = 기다리는 글 ${managed.awaitingFirstComment}`
      + ` + 남은 공개 ${scheduledLeft}(${runtimeStage} 목표 ${target} − 오늘 공개 ${managed.personaPostsToday})`,
  }
}

/**
 * 🔴 **추가 댓글 · 답글의 하루 총 상한** = 500 − 첫 댓글 몫. 몫을 모르면 null(→ 추가 댓글 0).
 *    발행 트랜잭션(`persona-publish-tx` 추가 댓글 `allowanceCap`)과 회차 판정(`judgeFollowupTick`)이 이 값 하나를 쓴다.
 *    첫 댓글은 이 값을 쓰지 않는다 — 떼어 둔 몫을 포함한 500 끝까지 쓴다(`judgeBootstrapBudget`).
 */
export function followupDailyCapOf(r: FirstCommentReserve | null): number | null {
  return r === null ? null : Math.max(0, BOOTSTRAP_DAILY_MAX - r.reserve)
}

/**
 * 🔴 **발행 트랜잭션이 공통 재검사(`recheckBeforePublish`)에 넘기는 레인별 총 상한** — 재검사는 `총 상한 − 오늘 사용 ≤ 0` 이면 막는다.
 *    · 첫 댓글 · 사람 수동: bootstrap 예산의 총 상한(`judgeBootstrapBudget().cap` — 500 끝까지)
 *    · 추가 댓글 · 답글: min(500 − 첫 댓글 몫, 오늘 사용 + profile 잔량). 둘 중 하나라도 모르면 NaN(재검사가 막는다)
 *    트랜잭션 인라인 식을 여기로 옮긴 이유: 두 레인이 한 500 을 나눠 쓰는 규칙을 DB 없이 하루 흉내로 검사하려고(`first-comment-reserve-check`).
 */
export function laneAllowanceCapOf(f: {
  followupLane: boolean
  bootstrapCap: number
  publishedToday: number
  followupProfileRemaining: number | null
  followupDailyCap: number | null
}): number {
  if (!f.followupLane) return f.bootstrapCap
  if (f.followupProfileRemaining === null || f.followupDailyCap === null) return Number.NaN
  return Math.min(f.followupDailyCap, f.publishedToday + f.followupProfileRemaining)
}

export type BootstrapBudgetFacts = {
  /** `countManagedPosts` 가 답한 오늘의 열린 댓글 자리 수 */
  openSlots: number
  /** 오늘 이미 발행한 Persona 댓글 수. 못 셌으면 null */
  publishedToday: number | null | undefined
  /** kill switch 가 꺼져 있는가(=발행해도 되는가). 모르면 null */
  killSwitchOff: boolean | null | undefined
}

export type BootstrapBudget = {
  /** 오늘 총 상한 */
  cap: number
  /** 오늘 이미 쓴 수 */
  used: number
  /** 🔴 남은 수량 */
  remaining: number
  blockers: readonly string[]
  reason: string
}

/**
 * 🔴 **글 1편이면 운영 예산 5건, 100편이면 500건이다.**
 *
 *    글 1 → 5 · 10 → 50 · 100 → 500 · 200 → 500(절대 상한).
 *
 * 🔴 **오늘 발행 수를 두 번 빼지 않는다** (2026-09-11 정정).
 *
 *    `openSlots` 는 이미 **기존 Persona 댓글을 뺀 남은 자리**다. 오늘 발행한 댓글은
 *    그 글의 `personaCommentCount` 로 이미 반영돼 자리에서 빠져 있다.
 *    그런데 옛 산식은 `cap = min(500, openSlots)` 를 잡고 거기서 `publishedToday` 를
 *    **다시** 뺐다 — 한 건 나갈 때마다 예산이 **2씩** 줄었다.
 *    실측: 글 1편이 5건이 아니라 **3건**에서, 글 100편이 500건이 아니라
 *    **250건**에서 멈췄다. 절반이 조용히 사라지고 있었다.
 *
 *    남은 수량은 **남은 자리**와 **하루 절대 상한에서 오늘 쓴 만큼을 뺀 값** 중
 *    작은 쪽이다. 자리는 자리대로, 일 상한은 일 상한대로 한 번씩만 센다.
 *
 * 🔴 `cap` 은 여전히 **총 상한**(= 남은 + 쓴)이다. 발행 트랜잭션이
 *    `allowanceCap - publishedTodayInTx` 로 다시 빼서 자리를 확인하기 때문이다 —
 *    그 재검증은 그대로 두고, 여기서 미리 빼지 않는다.
 *
 * 🔴 이것은 **상한**이지 목표가 아니다. 실제로 몇 건이 나가는지는 planner 가
 *    붙일 수 있는 Persona 수와 Gate 가 정한다 — 상한을 채우려 하지 않는다.
 */
export function judgeBootstrapBudget(f: BootstrapBudgetFacts): BootstrapBudget {
  const blockers: string[] = []
  if (!isCount(f.openSlots)) {
    blockers.push('열린 댓글 자리 수가 count 가 아니다 — 상한 0(fail-closed)')
  }
  if (!isCount(f.publishedToday)) {
    blockers.push('오늘 발행 수를 세지 못했다 — 상한 0(fail-closed)')
  }
  if (f.killSwitchOff === false) blockers.push('kill switch 가 켜져 있다 — 발행하지 않는다')
  if (f.killSwitchOff !== true && f.killSwitchOff !== false) {
    blockers.push('kill switch 상태를 읽지 못했다 — 상한 0(fail-closed)')
  }

  const slots = isCount(f.openSlots) ? f.openSlots : 0
  const used = isCount(f.publishedToday) ? f.publishedToday : 0
  // 🔴 하루 절대 상한에서 오늘 쓴 만큼을 뺀다 — **여기서만** 뺀다
  const dayLeft = Math.max(0, BOOTSTRAP_DAILY_MAX - used)
  // 🔴 남은 수량 = min(남은 자리, 일 상한의 잔량). 자리에서 `used` 를 또 빼지 않는다
  const remaining = blockers.length > 0 ? 0 : Math.min(slots, dayLeft)
  // 🔴 총 상한 = 남은 + 쓴. 트랜잭션이 `cap - used` 로 다시 빼도 같은 값이 나온다
  const cap = blockers.length > 0 ? 0 : remaining + used
  return {
    cap, used, remaining, blockers,
    reason: blockers.length > 0
      ? blockers[0]!
      : `열린 댓글 자리 ${slots}개(글당 운영 예산 기준 ${BOOTSTRAP_SLOTS_PER_POST})`
        + ` · 오늘 ${used}건 발행 → 일 상한 잔량 ${dayLeft}건(절대 ${BOOTSTRAP_DAILY_MAX})`
        + ` → 남은 ${remaining}건`,
  }
}
