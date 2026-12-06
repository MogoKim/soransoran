/**
 * 반응 역할 **어휘 정본** — 🔴 순수 상수. 여기 없는 값은 어디서도 쓰지 않는다
 *
 * 🔴 **왜 여기로 올렸나** (2026-09-09).
 *
 *    댓글 분산 planner 가 `share` 라는 역할을 배정하고 있었다. 그런데 생성기가 받는
 *    `REACTION_TYPES` 에는 `share` 가 없다 — planner 가 고른 것을 `buildPrompt` 가
 *    `REACTION_TYPE_INVALID` 로 거부한다. **계획과 생성이 다른 낱말을 쓰고 있었다.**
 *
 *    어휘가 두 곳에 있으면 언젠가 갈린다. 그래서 정본을 `src/lib` 로 올리고
 *    `scripts/lib/persona-prompt.ts` 는 여기서 다시 내보낸다.
 *    scripts 는 src 를 import 할 수 있지만 그 반대는 Next 빌드 경계를 넘는다 —
 *    그래서 방향은 이쪽이다.
 */

/** 🔴 생성기가 받는 전체 어휘. 늘리려면 프롬프트의 REACTION_GUIDE 도 함께 늘린다 */
export const REACTION_TYPES = [
  'empathy', 'question', 'rebuttal', 'experience', 'information', 'other',
] as const

export type ReactionType = (typeof REACTION_TYPES)[number]

export const isReactionType = (v: unknown): v is ReactionType =>
  typeof v === 'string' && (REACTION_TYPES as readonly string[]).includes(v)

/**
 * 🔴 이번 범위에서 **만들지 않는** 역할.
 *
 *    `advice` · `caution` 은 전면 금지다. 둘은 애초에 `REACTION_TYPES` 에도 없지만,
 *    "없으니 괜찮다" 로 두지 않는다 — 어휘가 늘어날 때 조용히 들어오는 자리다.
 */
export const FORBIDDEN_REACTION_ROLES: readonly string[] = ['advice', 'caution']

/**
 * 🔴 **댓글 분산 planner 가 배정할 수 있는 역할.**
 *
 *    `REACTION_TYPES` 의 부분집합이어야 한다 — 아니면 planner 가 고른 것을
 *    생성기가 거부한다. `persona-comment-engine-check` 가 부분집합임을 행동으로 잠근다.
 *
 *    `rebuttal`(반박)·`information`(정보)는 넣지 않는다.
 *    반박은 첫 댓글로 붙을 자리가 아니고(창업자 11-28 결정 2 — 첫 댓글 제외), 정보 제공은 조언 금지선에 너무 가깝다.
 *    🔴 이 목록은 첫 댓글 planner 가 쓴다 — 반박을 여기 넣으면 첫 댓글에 반박이 붙는다. 추가 댓글은 `FOLLOWUP_REACTION_ROLES`.
 *
 * 🔴 **`other` 를 넣었다** (2026-09-10, 창업자 판정 A).
 *
 *    옛 목록은 `empathy · question · experience` 셋뿐이었다.
 *    그런데 실제 공개 댓글 879건을 기존 분류기(`classifyReaction`)로 재 보면
 *
 *      other 81.3% · question 11.5% · empathy 5.3% · rebuttal 0.8%
 *      experience 0.7% · information 0.3%
 *
 *    셋을 합쳐도 **17.5%** 다. 사람 댓글의 다섯 중 넷은 분류기의 어느 갈래에도 걸리지 않는데,
 *    planner 는 매 댓글을 셋 중 하나로 **억지로** 만들고 있었다.
 *    그래서 특별히 물을 것이 없어도 질문을 지어내고, 겪은 일이 없어도 공감할
 *    경험을 만들었다 — 회차 `20260910-172838` 의 근거 없는 자기 경험 7/18 이 그 결과다.
 *
 *    🔴 `other` 는 "그냥 한마디"가 아니라 **분류기에 안 걸린 나머지**다(댓글 ③ · 2026-12-06 고침). 실제 other 623건에는
 *       답 · 경험 · 의견이 다 들어 있다 — 1인칭 22% · 숫자 12% · 여러 줄 28% · 중앙 45자(W1 감사). 한마디로 읽으면 81% 자리가 납작해진다.
 *    🔴 `other` 가 **기본 후보**다. 반응할 특별한 이유가 있을 때만 다른 역할을 쓴다.
 */
export const COMMENT_REACTION_ROLES: readonly ReactionType[] = [
  'other', 'empathy', 'question', 'experience',
]

/**
 * 🔴 **추가 댓글 자리가 설 수 있는 모양** (댓글 ② · 2026-12-05) — 첫 댓글 역할에 부드러운 다른 의견(`rebuttal`) 하나를 더한다.
 *    대화 계획(`persona-thread-plan`)이 글에 답 · 답글 자리에 실제 몫으로만 뽑고, 자리 · 도장 검증(`persona-comment-followup`)이 이 목록을 본다.
 *    🔴 대체 순서(못 서면 한마디 · 되묻기 · 공감 · 경험)에는 반박이 없다 — 반박은 계획이 뽑은 자리에서만 선다.
 *    안내문은 이미 있다(`REACTION_GUIDE.rebuttal` — 조심스러운 다른 생각 · 가르치지 않고 "저는 이랬어요").
 */
export const FOLLOWUP_REACTION_ROLES: readonly ReactionType[] = [...COMMENT_REACTION_ROLES, 'rebuttal']

/**
 * 🔴 **실제 댓글의 역할 몫 — 역할을 고를 때 쓰는 단 한 곳** (2026-11-21).
 *
 *    위 실측과 같은 측정이다 — 정본 참고 댓글 자산 879건을 `classifyReaction`(scripts/lib/voice-comment-signals.mts)으로
 *    잰 값: other 715 · question 101 · empathy 47 · rebuttal 7 · experience 6 (information 3 은 배정하지 않는 역할이라 몫이 없다).
 *    대화 계획(`persona-thread-plan`)은 자리가 허용하는 역할 안에서 이 몫으로 뽑고,
 *    planner(`persona-comment-planner`)는 몫에 비해 덜 쓰인 역할부터 고른다. 고르게 돌리지 않는다.
 *    🔴 `rebuttal` 몫(7/879 · 댓글 ②)은 추가 댓글 계획만 쓴다 — 첫 댓글 planner 는 `COMMENT_REACTION_ROLES` 안에서만 고르므로 반박을 뽑지 않는다.
 */
export const REAL_REACTION_SHARE: Readonly<Partial<Record<ReactionType, number>>> = {
  other: 0.813, question: 0.115, empathy: 0.053, experience: 0.007, rebuttal: 7 / 879,
}

/**
 * 🔴 **Gate ⑤ 의 `adviceForbidden` 은 이 정본에서 파생한다.**
 *
 *    앞선 판은 대상 materializer 가 `adviceForbidden: false` 를 **고정**으로 넘겼다.
 *    필드가 채워졌으니 완비 판정은 통과했지만, 그 `false` 때문에 ⑤ 의 조언 검사가
 *    **한 번도 돌지 않았다** — 전면 금지라고 적어 둔 바로 그 축이 꺼져 있었다.
 *
 *    금지 목록을 여기 두고 함수로 파생시킨다. 복제 상수를 만들지 않는다 —
 *    만들면 한쪽만 고쳐지는 날이 온다.
 *
 *    persona 가 자기 금지 목록에 `advice` 를 더 적어 두었어도 결과는 같다(true).
 *    합집합으로 보는 이유는 정본이 좁아질 때도 persona 쪽이 살아남게 하기 위해서다.
 */
export function isAdviceForbidden(personaForbiddenRoles: readonly string[] = []): boolean {
  return FORBIDDEN_REACTION_ROLES.includes('advice')
    || personaForbiddenRoles.includes('advice')
}
