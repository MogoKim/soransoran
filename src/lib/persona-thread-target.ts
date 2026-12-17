/**
 * 대화 계획의 **숫자** — 🔴 상수와 산수뿐. import 0 (고객·운영 화면 번들이 `persona-target-rules` 를 거쳐 읽는다)
 *
 * 🔴 **글당 Persona 댓글 수(첫 댓글 포함) = 그 글 원천의 댓글 수 그대로** (`threadSizeOf` · 2026-12-11 리듬 P1).
 *    원천에서 4개 달린 글은 4개, 24개 달린 글은 상한 20 에서 자른다. 원천 수를 모르면 첫 댓글 하나뿐이다.
 *    원천 수 판독은 `persona-thread-source` 하나가 한다(러너 · 발행 트랜잭션 · 단계 증거가 같은 판독).
 *    옛 판(글당 목표 평균 줄 · 평균에서 나온 이항 분포 · 뜨거운 글 칸)은 지웠다 — 원천 분포가 그 일을 대신한다
 *    (12-11 실측 선정 글 원천: 중앙 4 · 0건 22% · 상위 10% 글이 41%. 옛 판은 중앙 6 · 상위 10% 20% 로 글마다 고르게 퍼졌다).
 *
 * 🔴 계획은 저장하지 않는다 — 세 곳이 언제 다시 세워도 같은 값이어야 해서, 크기는 큐 행에 **적재 때 이미 저장된**
 *    원천 관측(`gateResults.sourceEvidence`)으로만 정한다. 뒤에 자라는 값(관측 artifact 의 최신 값)을 읽지 않는다.
 */

const MIN = 60_000
const HOUR = 60 * MIN

/**
 * 🔴 **원천 댓글 수 → 글당 댓글 수 배율** — 기본 1(원천 그대로 · 사실상 숫자 없음).
 *    비용 손잡이로만 쓴다(1 이면 공급 50 기준 하루 약 $0.63 · 12-11 리듬 2판 §2). 🔴 바꿀 때는 Codex 결정이다.
 */
export const THREAD_SOURCE_K = 1
/**
 * 🔴 **글당 Persona 댓글 상한(첫 댓글 포함)** — 8시간 마감 ÷ 20분 틱 = 24 자리에서 첫 댓글 · 양보 몫을 뺀 약 20.
 *    글당 구조 상한(`PERSONA_COMMENTS_PER_POST_MAX`)이 이 값이다. 원천 p90 24 · 최대 42 를 여기서 자른다.
 */
export const THREAD_SIZE_CAP = 20
/** 🔴 대화 마감 — 공개 뒤 이 시간이 지나면 새 자리를 열지 않는다. 간격이 이것에서 역산된다 */
export const THREAD_DEADLINE_MS = 8 * HOUR
/** 🔴 가장 짧은 간격 — 발행 트랜잭션이 다시 보는 하한이다(`FOLLOWUP_MIN_GAP_MS`) */
export const PLAN_MIN_GAP_MS = 10 * MIN
/**
 * 댓글 러너 틱 간격(`COMMENT_RUNNER_MAX_GAP_MINUTES`) — 자리마다 다음 틱까지 기다리는 시간을 마감 안에 미리 남긴다.
 * 🔴 이 파일은 scripts 를 import 하지 않는다. 같은 값인지는 `persona-comment-followup-check` 가 잰다.
 */
export const PLAN_RUNNER_TICK_MS = 20 * MIN

/** 🔴 글쓴이 답글 자리 상한 — 대화 감사가 FAIL 로 세는 구조 상한(`PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX`)이 이 값이다 */
export const PLAN_AUTHOR_SEATS_MAX = 3

/**
 * 🔴 **실회원 글의 대화 크기(첫 댓글 포함) = 3** (2026-12-16 창업자 결정 · C-2).
 *    실회원 글에는 원천이 없다(원천 수 null 이면 첫 댓글 1뿐). 자동 글 평균(5~6)보다 적게 둔다 — 사람이 쓴 글에
 *    Persona 가 몰려 붐벼 보이지 않게. 1 이면 글쓴 회원에게 방치로 보인다.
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

/**
 * 🔴 **글당 Persona 댓글 수(첫 댓글 포함) = min(상한, round(원천 댓글 수 × K))** — 첫 댓글 1 은 늘 남는다.
 *    · 실회원 글(`MEMBER_POST_SOURCE`) → `MEMBER_POST_THREAD_SIZE`(3)
 *    · 원천 수를 모른다(null · 관측 실패 · 큐 행 없는 Persona 글) → 1(첫 댓글만). 지어내지 않는다
 *    · 원천 0 → 1(첫 댓글 보장은 따로 있는 설계다 — 원천이 조용한 글은 우리도 조용하다)
 *    · 유한한 수가 아니거나 음수(손상) → 1
 */
export function threadSizeOf(sourceComments: ThreadSource): number {
  if (sourceComments === MEMBER_POST_SOURCE) return MEMBER_POST_THREAD_SIZE
  if (sourceComments === null || !Number.isFinite(sourceComments) || sourceComments < 0) return 1
  return Math.max(1, Math.min(THREAD_SIZE_CAP, Math.round(sourceComments * THREAD_SOURCE_K)))
}
