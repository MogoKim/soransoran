import type { Prisma } from '@prisma/client'
import { BEST_PUBLIC_WHERE } from '@/lib/best-ranking-db'
import { bestWindowStart } from '@/lib/best-ranking'
import { rankByPopularity } from '@/lib/popularity'
import { withCommenters } from '@/lib/popularity-db'
import { BEST_PAGE_SIZE, isPageOutOfRange, lastPageOf } from '@/lib/list-query'
import { POST_LIST_ITEM_SELECT } from '@/lib/queries/post-list-item-select'

/**
 * /best 읽기 — 주간 베스트. 창(best-ranking.ts BEST_WINDOW_DAYS) 안 공개 글을 홈과 같은 점수순으로 12개씩.
 *
 * 🔴 읽기 전용이다. 어떤 행도 만들거나 고치지 않는다.
 * 🔴 `prisma` 를 import 하지 않는다. 화면은 prisma 를, 격리 DB 검사는 자기 클라이언트를 넘긴다.
 * 🔴 `now` 하나를 창 · 점수에 같이 쓴다. 시계를 직접 읽지 않는다.
 * 🔴 점수는 창 안 글 전부를 센 뒤 세운다 — 쪽마다 따로 세면 쪽 경계에서 순서가 갈라진다.
 *
 * 보는 사람 필터 — 숨김·삭제 글 · 차단한 작성자의 글은 뺀다(목록과 개수가 같은 where 를 쓴다).
 */

type Db = Prisma.TransactionClient

export type BestPageResult =
  | { outOfRange: true }
  | {
      outOfRange: false
      page: number
      lastPage: number
      /** 이 보는 사람에게 보이는 창 안 글 전체 수 */
      total: number
      posts: Prisma.PostGetPayload<{ select: typeof POST_LIST_ITEM_SELECT }>[]
    }

export async function loadBestPage(
  db: Db,
  { page, blockedIds, now }: { page: number; blockedIds: readonly string[]; now: Date },
): Promise<BestPageResult> {
  const candidates = await db.post.findMany({
    where: {
      ...BEST_PUBLIC_WHERE,
      createdAt: { gte: bestWindowStart(now) },
      ...(blockedIds.length ? { authorId: { notIn: [...blockedIds] } } : {}),
    },
    select: POST_LIST_ITEM_SELECT,
  })

  /**
   * 🔴 범위 밖이면 404 — 게시판과 같은 계약. 창 안 글이 0건이어도 1쪽은 있다(빈 상태 화면).
   *    2쪽부터는 404 — lastPageOf 가 하한을 1로 잡는다.
   */
  const total = candidates.length
  if (isPageOutOfRange(page, total, BEST_PAGE_SIZE)) return { outOfRange: true }

  const ranked = rankByPopularity(await withCommenters(db, candidates), now)
  const start = (page - 1) * BEST_PAGE_SIZE
  return {
    outOfRange: false,
    page,
    lastPage: lastPageOf(total, BEST_PAGE_SIZE),
    total,
    posts: ranked.slice(start, start + BEST_PAGE_SIZE),
  }
}
