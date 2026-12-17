/**
 * 대화 계획의 **숫자** — 🔴 상수와 산수뿐. import 0 (고객·운영 화면 번들이 `persona-target-rules` 를 거쳐 읽는다)
 *
 * 🔴 **글당 Persona 댓글 수(첫 댓글 포함) = 실제 출처 글의 최종 댓글 수 분포에서 글 id 씨앗으로 한 번 뽑은 값**
 *    (`threadSizeOf` · `persona-thread-plan` · 2026-12-17 리듬 3판 S2). 하한은 적재 때 본 원천 댓글 수다 — 본 것보다 작게 잡지 않는다.
 *    계획 최대는 `THREAD_PLAN_MAX`(12)다. 원천 수 판독은 `persona-thread-source` 하나가 한다(러너 · 발행 트랜잭션 · 단계 증거가 같은 판독).
 *    뽑기는 `node:crypto` 씨앗이 필요해서 함수는 `persona-thread-plan` 에 있다. 이 파일에는 표만 있다.
 *
 * 🔴 **댓글 시각 = 실제 시차 곡선 × 시계** (`threadPlanOf` · 리듬 3판 S3). 자리마다 「공개 뒤 활동 시간 얼마」를 곡선
 *    (`THREAD_LAG_CURVE`)에서 뽑고, 새벽(KST `THREAD_NIGHT_START_KST_HOUR`~`THREAD_NIGHT_END_KST_HOUR`시)의 한 시간은
 *    `THREAD_NIGHT_ACTIVITY` 활동 시간으로 센다. 모든 자리는 공개 뒤 「대화 마감 − 러너 틱 2개」 안에 놓인다.
 *
 * 🔴 계획은 저장하지 않는다 — 세 곳이 언제 다시 세워도 같은 값이어야 해서, 크기는 큐 행에 **적재 때 이미 저장된**
 *    원천 관측(`gateResults.sourceEvidence`) · 글 id · 글 공개 시각으로만 정한다. 뒤에 자라는 값(관측 artifact 의 최신 값)을 읽지 않는다.
 */

const MIN = 60_000
const HOUR = 60 * MIN

/**
 * 🔴 **계획 최대(첫 댓글 포함)** — 대화 계획이 한 글에 세우는 Persona 댓글 수의 최댓값. 분포 표(`THREAD_SIZE_SHARE`)의 끝이다.
 *    원천에서 이보다 많이 본 글도 여기서 자른다.
 */
export const THREAD_PLAN_MAX = 12
/**
 * 🔴 **글당 Persona 댓글 구조 상한(첫 댓글 포함)** — 계획 최대(`THREAD_PLAN_MAX`)와 **다른 값**이다.
 *    `PERSONA_COMMENTS_PER_POST_MAX` · `FOLLOWUP_TOTAL_PER_POST_MAX` 가 이 값이다. 실회원 말에 답하는 자리 · 대화 감사
 *    (`FOLLOWUP_OVER_TOTAL`) · 사람 승인 발행 · 운영 수동 레인이 읽는다. 계획을 다 채운 글에도 실회원에게 답할 틈이 남는다.
 */
export const THREAD_SIZE_CAP = 20
/**
 * 🔴 **최종 댓글 수 분포(1~`THREAD_PLAN_MAX` 의 몫 · 합 1)** — 대화 크기를 뽑는 표.
 *    표본: 12-15~17 목록 관측 5,715편 중 댓글 1개 이상 · 12 에서 자름 · 평균 약 5.3 · 중앙 4.
 *    🔴 바꿀 때는 표본을 다시 잰다(손으로 몫을 옮기지 않는다).
 */
export const THREAD_SIZE_SHARE: readonly (readonly [size: number, share: number])[] = [
  [1, 0.17], [2, 0.14], [3, 0.12], [4, 0.10], [5, 0.08], [6, 0.06],
  [7, 0.05], [8, 0.04], [9, 0.04], [10, 0.03], [11, 0.03], [12, 0.14],
]
/**
 * 🔴 **시차 누적 곡선(공개 뒤 활동 시간 → 그때까지 달린 댓글 몫)** — 구간 안은 선형. 끝은 활동 8시간 · 1.
 *    표본: 같은 목록 관측의 공개 뒤 시차 — 두 표본(세 시간 넘어 본 글 · 목록 전체)의 사이에서 정했다. 🔴 바꿀 때는 표본을 다시 잰다.
 */
export const THREAD_LAG_CURVE: readonly (readonly [activeMs: number, share: number])[] = [
  [0, 0], [30 * MIN, 0.30], [1 * HOUR, 0.47], [2 * HOUR, 0.65], [3 * HOUR, 0.75], [4 * HOUR, 0.82], [6 * HOUR, 0.92], [8 * HOUR, 1],
]
/** 🔴 시계 — KST 이 시각부터(포함) … */
export const THREAD_NIGHT_START_KST_HOUR = 1
/** … 이 시각 전까지(제외) 의 한 시간은 … */
export const THREAD_NIGHT_END_KST_HOUR = 5
/** … 이만큼의 활동 시간으로 센다(그 밖의 한 시간은 1). 값은 12-17 창업자 결정 · 목록 실측 새벽 속도는 낮의 약 7분의 1 이다 */
export const THREAD_NIGHT_ACTIVITY = 0.1
/** 🔴 대화 마감 — 공개 뒤 이 시간이 지나면 새 자리를 열지 않는다. 계획의 자리는 이 마감 − 러너 틱 2개 안에 놓인다 */
export const THREAD_DEADLINE_MS = 8 * HOUR
/** 🔴 같은 글의 Persona 댓글 사이 가장 짧은 간격 — 생성 판정 · 발행 재판정이 같이 본다(`FOLLOWUP_MIN_GAP_MS`) */
export const PLAN_MIN_GAP_MS = 5 * MIN
/**
 * 댓글 러너 틱 간격(`COMMENT_RUNNER_MAX_GAP_MINUTES`) — 계획의 자리를 마감보다 틱 2개 앞에 놓아, 다음 틱을 기다려도 마감 안에 선다.
 * 🔴 이 파일은 scripts 를 import 하지 않는다. 같은 값인지는 `persona-comment-followup-check` 가 잰다.
 */
export const PLAN_RUNNER_TICK_MS = 10 * MIN

/** 🔴 글쓴이 답글 자리 상한 — 대화 감사가 FAIL 로 세는 구조 상한(`PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX`)이 이 값이다 */
export const PLAN_AUTHOR_SEATS_MAX = 3

/**
 * 🔴 **실회원 글의 대화 크기(첫 댓글 포함) = 3** (2026-12-16 창업자 결정 · C-2).
 *    실회원 글에는 원천이 없다. 자동 글 평균(5~6)보다 적게 둔다 — 사람이 쓴 글에
 *    Persona 가 몰려 붐벼 보이지 않게. 1 이면 글쓴 회원에게 방치로 보인다. 분포에서 뽑지 않는다.
 *    🔴 Persona · 운영자 이름 글은 이 값을 쓰지 않는다(원천 판독 그대로). 실회원 여부는 `judgePostAuthor` 하나가 정한다.
 */
export const MEMBER_POST_THREAD_SIZE = 3
/** 원천 판독 자리에 넣는 실회원 글 표지 — 러너 · 발행 트랜잭션이 `threadSourceForPost` 하나로 만든다 */
export const MEMBER_POST_SOURCE = 'member-post' as const
/** 대화 크기의 재료 — 원천 댓글 수(모르면 null) 또는 실회원 글 표지 */
export type ThreadSource = number | null | typeof MEMBER_POST_SOURCE

/**
 * 🔴 **대화 크기 재료 하나** — 작성자 유형(`judgePostAuthor(...).kind`)이 실회원이면 표지, 아니면 원천 댓글 수.
 *    생성 판정(러너)과 발행 트랜잭션이 같은 함수를 불러야 두 곳이 다른 크기에서 닫히지 않는다.
 */
export function threadSourceForPost(authorKind: string | null, sourceComments: number | null): ThreadSource {
  return authorKind === 'member' ? MEMBER_POST_SOURCE : sourceComments
}
