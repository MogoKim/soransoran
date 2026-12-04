import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import BoardListScreen from '@/components/features/BoardListScreen'
import ListHeader from '@/components/ui/list-header'
import { ALL_POSTS_OPEN, COMMUNITY_BOARDS, OPEN_BOARD_SORTS, SHOW_TAGS, getBoardBySlug } from '@/lib/board-registry'
import { getPostsByBoard } from '@/lib/queries/posts'
import { listRobots } from '@/lib/list-index'
import { getActiveTag, getTopTags } from '@/lib/queries/tags'
import {
  buildBoardListHref,
  isPageOutOfRange,
  parseBoardSort,
  parsePageParam,
  parseTagParam,
} from '@/lib/list-query'
import type { BoardType } from '@prisma/client'

export const dynamic = 'force-dynamic'

type AllSearchParams = { sort?: string; page?: string | string[]; tag?: string | string[] }

/**
 * 전체글 — 커뮤니티 게시판 전부(옛 두 게시판 글 포함)를 한 목록으로. 모아보기 영역이라 게시판이 아니다.
 *
 * 🔴 전체글의 이름 · 주소 · 빈 화면 문구는 표(board-registry)의 한 줄에서 읽는다 — 여기 적지 않는다.
 * 🔴 글을 읽는 쿼리 · 화면은 게시판 목록과 같다(getPostsByBoard · BoardListScreen) —
 *    차단 필터 · 가입 인사 제외 · 쪽 나눔이 게시판 목록과 한 규칙이다.
 * 🔴 색인은 list-index.ts — 1쪽(최신순 · 태그 거르기 없음)만 index, 그 밖은 noindex, follow.
 */
function allBoard() {
  // 스위치 꺼짐이면 없는 화면(404) — 메뉴에 없는 모아보기를 주소로만 열어 두지 않는다(ALL_POSTS_OPEN)
  return ALL_POSTS_OPEN ? getBoardBySlug('all') : undefined
}

export function generateMetadata({ searchParams }: { searchParams: AllSearchParams }): Metadata {
  const board = allBoard()
  if (!board) return {}
  const view = {
    page: parsePageParam(searchParams.page),
    sort: parseBoardSort(searchParams.sort, OPEN_BOARD_SORTS),
    tag: parseTagParam(searchParams.tag),
  }
  return {
    title: board.label,
    alternates: { canonical: buildBoardListHref(board.href, view) },
    // 열려 있으면(ALL_POSTS_OPEN) 색인 대상 목록이다
    robots: listRobots(true, view),
  }
}

export default async function AllPostsPage({ searchParams }: { searchParams: AllSearchParams }) {
  const board = allBoard()
  if (!board) notFound()

  const sort = parseBoardSort(searchParams.sort, OPEN_BOARD_SORTS)
  const page = parsePageParam(searchParams.page)
  const boardTypes = COMMUNITY_BOARDS.map((b) => b.type as BoardType)

  // 게시판 목록과 같은 규칙 — 표에 없거나 꺼 둔 태그면 404
  const tagSlug = parseTagParam(searchParams.tag)
  const activeTag = tagSlug ? await getActiveTag(tagSlug) : null
  if (tagSlug && !activeTag) notFound()

  const [{ posts, total }, tagChips] = await Promise.all([
    getPostsByBoard(boardTypes, sort, page, activeTag?.slug),
    // 스위치 꺼짐이면 칩 줄이 없다(SHOW_TAGS) — 지금 운영 목록 그대로
    SHOW_TAGS ? getTopTags(boardTypes) : [],
  ])
  if (isPageOutOfRange(page, total)) notFound()

  return (
    <BoardListScreen
      header={<ListHeader board={board} visuallyHidden />}
      basePath={board.href}
      empty={{ title: board.emptyTitle, body: board.emptyBody, ctaLabel: board.emptyCta }}
      posts={posts}
      total={total}
      sort={sort}
      page={page}
      writeHref="/write"
      showBoard
      tagChips={tagChips}
      activeTag={activeTag ?? undefined}
    />
  )
}
