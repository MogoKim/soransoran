import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import BoardListScreen from '@/components/features/BoardListScreen'
import { getBoardBySlug } from '@/lib/board-registry'
import { getPostsByBoard } from '@/lib/queries/posts'
import { buildBoardListHref, isPageOutOfRange, parseBoardSort, parsePageParam } from '@/lib/list-query'
import type { BoardType } from '@prisma/client'

export const dynamic = 'force-dynamic'

/** 🔴 page 가 `string[]` 일 수 있다 — `?page=2&page=5` 처럼 같은 키가 둘이면 Next 가 배열을 준다. */
type BoardSearchParams = { sort?: string; page?: string | string[] }

/**
 * 🔴 M0 안정성 우선 — 커뮤니티 board list 는 noindex, follow 다.
 *
 * Micro Seed 는 이 목록에 "보여야" 한다(정본 §7-A). 그런데 목록 페이지가 색인되면
 * Micro Seed 제목·본문 일부가 목록 카드를 통해 검색에 잡힌다.
 * 글 단위 noindex 만으로는 목록 페이지에 실린 발췌를 막지 못한다.
 *
 * follow 는 유지한다 — 색인 대상인 개별 글로 크롤러가 이동하는 경로는 남긴다.
 *
 * ⚠️ M0 의 보수적 기본값이다. 목록에서 Micro Seed 를 분리해 렌더할 수 있게 되면
 *    재검토한다(정본 TODO-17). 매거진 목록은 이 정책의 대상이 아니다.
 *
 * 🔴 canonical 은 **지금 보고 있는 쪽**을 가리킨다. 2쪽의 정본을 1쪽으로 적지 않는다.
 *    지금은 noindex 라 크롤러가 이 값을 읽지 않지만, 색인을 여는 날
 *    2쪽 이후가 통째로 1쪽의 복제로 처리되어 깊은 글이 색인에서 사라진다.
 *    (우나어가 그 상태다 — `?page=2` 의 canonical 이 `/community/stories` 다. 2026-09-21 실측)
 */
export function generateMetadata({
  params,
  searchParams,
}: {
  params: { boardSlug: string }
  searchParams: BoardSearchParams
}): Metadata {
  const board = getBoardBySlug(params.boardSlug)
  if (!board) return {}
  return {
    title: board.label,
    alternates: {
      canonical: buildBoardListHref(board.href, {
        page: parsePageParam(searchParams.page),
        sort: parseBoardSort(searchParams.sort),
      }),
    },
    robots: { index: false, follow: true },
  }
}

export default async function BoardPage({
  params,
  searchParams,
}: {
  params: { boardSlug: string }
  searchParams: BoardSearchParams
}) {
  const board = getBoardBySlug(params.boardSlug)
  if (!board || !board.isCommunity) notFound()

  const sort = parseBoardSort(searchParams.sort)
  const page = parsePageParam(searchParams.page)
  const { posts, total } = await getPostsByBoard([board.type as BoardType], sort, page)

  /**
   * 🔴 없는 쪽을 200 으로 주지 않는다.
   *    빈 목록을 돌려주면 사용자에게는 "이전" 이 또 빈 쪽으로 가는 막다른 골목이 되고
   *    (우나어 `/best?page=50` 실측), 색인을 여는 날에는 끝없이 이어지는 soft-404 가 된다.
   *
   * 🔴 글이 하나도 없는 게시판의 1쪽은 여기 걸리지 않는다.
   *    게시판은 존재하고 "아직 글이 없습니다" 는 정상 화면이다 — lastPageOf 하한이 1이다.
   */
  if (isPageOutOfRange(page, total)) notFound()

  return (
    <BoardListScreen
      board={board}
      posts={posts}
      total={total}
      sort={sort}
      page={page}
      writeHref={`/write?board=${board.slug}`}
    />
  )
}
