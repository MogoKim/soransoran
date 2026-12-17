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
import { PERSONA_COMMENTS_PER_POST_MAX } from './persona-target-rules'

/**
 * 🔴 **하루 Persona 댓글 건수 상한은 없다** (2026-12-10 · 창업자 「500 삭제」).
 *
 *    옛 판은 하루 절대 상한 500(`BOOTSTRAP_DAILY_MAX` = 글 100 × 글당 운영 예산 5)과 글당 운영 예산 5
 *    (`BOOTSTRAP_SLOTS_PER_POST`)를 따로 두었다. 실제 댓글은 글당 구조 상한(지금 20)까지 갔고(추가 댓글 레인),
 *    500 은 매일 19시쯤 차서 저녁 글이 첫 댓글 · 대화를 받지 못했다(12-07~09 장부 — 19시 뒤 지출 0).
 *    자정에 다시 열려 새벽에 몰렸다. 건수 상한이 시간대 분포를 비틀었다.
 *
 *    지금 남는 것은 둘이다.
 *    · **글당 상한**(`PERSONA_COMMENTS_PER_POST_MAX` · 지금 20) — 하루 최대는 저절로 「글당 상한 × 그날 글 수」다
 *    · **돈** — 댓글 장부 하루 상한(`commentDailyCapOf` · env `SORAN_PERSONA_COMMENT_DAILY_BUDGET_USD`)이 요청 전에 막는다
 *    (추가 댓글은 호스트 승인 profile 의 하루 건수 · USD 도 따로 본다 — 공급에 비례해 계산된 운영 파일이다.)
 */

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
    // 🔴 실회원 글은 빼지 않는다 — Persona 글과 같은 엔진의 글 하나다(2026-12-12 C-2 · 자리 · 첫 댓글 몫이 같이 센다)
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
    // 🔴 남은 자리 = 글당 구조 상한 − 이미 있는 Persona 댓글. 하루 건수로 따로 누르지 않는다(위 머리말)
    const slots = PERSONA_COMMENTS_PER_POST_MAX - r.personaCommentCount
    if (slots <= 0) { drop(`글당 ${PERSONA_COMMENTS_PER_POST_MAX}건이 이미 찼다`); continue }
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
  /** 🔴 오늘 아직 첫 댓글을 받아야 할 글 수 — 추가 댓글 회차가 이만큼의 돈을 남긴다 */
  reserve: number
  /** 지금 첫 댓글을 기다리는 글 */
  awaiting: number
  /** 그날 공개 목표 중 아직 공개되지 않은 글 */
  scheduledLeft: number
  /** 사람이 읽는 한 줄 */
  detail: string
}

/**
 * 🔴 **첫 댓글 몫 — 오늘 아직 첫 댓글을 받아야 할 글 수.** 정의는 여기 하나다 (2026-12-08 · 12-10 돈 몫만 남김).
 *
 *    몫 = 기다리는 글 + max(0, 그날 공개 목표 − 오늘 공개된 Persona 글)
 *
 *    · 그날 공개 목표는 공개 러너가 따르는 그 값(`profileOf(stage).dailyTarget` · `original-post-publish-tx`)이다 — 새 추정 식이 아니다.
 *    · 🔴 **돈 몫으로만 쓴다**(`persona-comment-followup-run` 의 `firstCommentReserveUsd` = 몫 × 1건 예약액).
 *      첫 댓글과 추가 댓글은 같은 댓글 장부 하루 상한을 나눠 쓴다. 하루 건수 상한(500)이 없어진 뒤로는 그 장부가
 *      유일한 하루 브레이크라, 이 몫이 없으면 낮의 추가 댓글이 저녁 글의 첫 댓글 돈을 먹는다(12-07 의 500 사고와 같은 모양).
 *      옛 판의 건수 몫(`followupDailyCapOf` = 500 − 몫)은 500 과 함께 지웠다.
 *    · 공급이 목표에 못 미친 날은 모자란 만큼 몫이 자정까지 남는다 — 추가 댓글이 그만큼 돈을 덜 쓴다.
 *
 * 🔴 **모르면 null** — 관리형 글을 못 셌거나(조회 실패 · 시계 없음) 그날 단계를 모르면 몫을 지어내지 않는다.
 *    null 이면 추가 댓글이 0 이다(회차 판정의 비용 값 모름 · 첫 댓글은 그대로).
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
 * 🔴 **남은 수량 = 오늘 관리형 글의 남은 자리(글당 상한 − 이미 있는 Persona 댓글)의 합.** 하루 건수 상한은 없다.
 *
 *    글당 상한 20 이면 글 1 → 20 · 50 → 1000 · 60 → 1200. 하루 최대는 「글당 상한 × 그날 글 수」이고, 돈은 댓글 장부가 요청 전에 막는다.
 *
 * 🔴 **오늘 발행 수를 두 번 빼지 않는다** (2026-09-11 정정).
 *
 *    `openSlots` 는 이미 **기존 Persona 댓글을 뺀 남은 자리**다. 오늘 발행한 댓글은
 *    그 글의 `personaCommentCount` 로 이미 반영돼 자리에서 빠져 있다.
 *    옛 산식은 거기서 `publishedToday` 를 **다시** 뺐다 — 한 건 나갈 때마다 예산이 **2씩** 줄었다
 *    (실측: 글 1편이 5건이 아니라 **3건**, 글 100편이 500건이 아니라 **250건**에서 멈췄다).
 *
 * 🔴 `cap` 은 **총 상한**(= 남은 + 쓴)이다. 발행 트랜잭션의 공통 재검사가 `allowanceCap − publishedTodayInTx`
 *    로 다시 빼기 때문이다 — 그 재검사는 `organic` 단계(30% ratio · 일 cap)와 추가 댓글 profile 잔량도 같은 모양으로
 *    지킨다. bootstrap 에서는 빼고 더한 `publishedToday` 가 상쇄돼 **남은 자리**만 본다(하루 건수를 세지 않는다).
 *    그래서 `publishedToday` 를 못 세면 여전히 0(fail-closed)이다 — 재검사 산식이 그 값을 쓴다.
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
  // 🔴 남은 수량 = 남은 자리. 자리에서 `used` 를 또 빼지 않는다
  const remaining = blockers.length > 0 ? 0 : slots
  // 🔴 총 상한 = 남은 + 쓴. 트랜잭션이 `cap - used` 로 다시 빼도 같은 값이 나온다
  const cap = blockers.length > 0 ? 0 : remaining + used
  return {
    cap, used, remaining, blockers,
    reason: blockers.length > 0
      ? blockers[0]!
      : `열린 댓글 자리 ${slots}개(글당 ${PERSONA_COMMENTS_PER_POST_MAX}) · 오늘 ${used}건 발행 → 남은 ${remaining}건`,
  }
}
