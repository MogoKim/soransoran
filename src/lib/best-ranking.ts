/**
 * /best 정본 — 「주간 베스트」. 홈 「지금 뜨는 이야기」와 **같은 점수**(popularity.ts popularityScore)를 더 긴 창으로 읽는다
 * (2026-12-12 창업자 승인 D · 메인 결정: 창 7일).
 *
 *   후보  = 공개 커뮤니티 글(best-ranking-db.ts BEST_PUBLIC_WHERE) 중 쓴 지 BEST_WINDOW_DAYS 안
 *   순서  = 점수 = (댓글 단 사람 수 + 1) / (경과시간h + 4)^0.8 — 홈과 같은 식 · 같은 동점 규칙
 *   쪽    = 12개씩(list-query.ts BEST_PAGE_SIZE) · 순번 없음 · noindex
 *
 * 🔴 가중치 · 입성 문턱 · 입성 기록이 없다. 같은 점수 하나다 — 홈과 /best 의 인기 정의가 두 벌이 되지 않는다.
 * 🔴 옛 입성 기록 표(BestSelection) · Post.bestReactionWeight 칸은 DB 에 남아 있지만 읽지도 쓰지도 않는다
 *    (migration 없이 칼럼을 지울 수 없다 · bestReactionWeight 는 post-row-lock.ts 의 +0 잠금이 쓴다).
 * 🔴 조회수 · 공감을 쓰지 않는다 — 조회수는 쿠키만 지우면 오르고, 보이는 숫자는 더한 값이다.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** 주간 베스트의 창 — 쓴 지 이 날수 안의 글만 후보다(경계 포함) */
export const BEST_WINDOW_DAYS = 7

/** 창의 시작 시각 — 이 시각 이후(같거나 뒤)에 쓴 글이 후보다 */
export function bestWindowStart(now: Date): Date {
  return new Date(now.getTime() - BEST_WINDOW_DAYS * DAY_MS)
}
