import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import BoardListScreen from '@/components/features/BoardListScreen'
import { COMMUNITY_BOARDS, getBoardBySlug } from '@/lib/board-registry'
import { getPostsByBoard } from '@/lib/queries/posts'
import { buildBoardListHref, isPageOutOfRange, parseBoardSort, parsePageParam } from '@/lib/list-query'
import type { BoardType } from '@prisma/client'

export const dynamic = 'force-dynamic'

type AllSearchParams = { sort?: string; page?: string | string[] }

/**
 * 전체글 — 커뮤니티 게시판 전부(옛 두 게시판 글 포함)를 한 목록으로. 모아보기 영역이라 게시판이 아니다.
 *
 * 🔴 전체글의 이름 · 주소 · 빈 화면 문구는 표(board-registry)의 한 줄에서 읽는다 — 여기 적지 않는다.
 * 🔴 글을 읽는 쿼리 · 화면은 게시판 목록과 같다(getPostsByBoard · BoardListScreen) —
 *    차단 필터 · 가입 인사 제외 · 쪽 나눔이 게시판 목록과 한 규칙이다.
 * 🔴 게시판 목록과 같이 noindex, follow 다(목록 색인은 11 이 정한다).
 */
function allBoard() {
  return getBoardBySlug('all')
}

export function generateMetadata({ searchParams }: { searchParams: AllSearchParams }): Metadata {
  const board = allBoard()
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

export default async function AllPostsPage({ searchParams }: { searchParams: AllSearchParams }) {
  const board = allBoard()
  if (!board) notFound()

  const sort = parseBoardSort(searchParams.sort)
  const page = parsePageParam(searchParams.page)
  const { posts, total } = await getPostsByBoard(COMMUNITY_BOARDS.map((b) => b.type as BoardType), sort, page)
  if (isPageOutOfRange(page, total)) notFound()

  return (
    <BoardListScreen board={board} posts={posts} total={total} sort={sort} page={page} writeHref="/write" showBoard />
  )
}
