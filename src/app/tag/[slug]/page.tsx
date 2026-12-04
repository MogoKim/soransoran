import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import BoardListScreen from '@/components/features/BoardListScreen'
import { COMMUNITY_BOARD_TYPES, OPEN_BOARD_SORTS, SHOW_TAGS } from '@/lib/board-registry'
import { getPostsByBoard } from '@/lib/queries/posts'
import { listRobots } from '@/lib/list-index'
import { TAG_PAGE_INDEX_MIN_POSTS, countIndexableTagPosts, getActiveTag } from '@/lib/queries/tags'
import { buildBoardListHref, isPageOutOfRange, parseBoardSort, parsePageParam, tagHref } from '@/lib/list-query'

export const dynamic = 'force-dynamic'

type TagSearchParams = { sort?: string; page?: string | string[] }

/** 태그 페이지 제목 — "○○ 이야기"(설계 4판 13절: 이 주제에 사람들이 실제로 뭐라고 했나의 모음) */
function tagTitle(label: string): string {
  return `${label} 이야기`
}

/**
 * 태그 페이지 — 그 태그가 붙은 커뮤니티 글 전부(옛 게시판 글 포함 · 최신순). 모아보기라 게시판이 아니다.
 *
 * 🔴 글 목록은 게시판 목록과 같은 쿼리 · 화면이다(getPostsByBoard · BoardListScreen) —
 *    차단 필터 · 가입 인사 제외 · 쪽 나눔이 한 규칙이다.
 * 🔴 색인: 색인 대상 글이 10편 미만이면 모든 쪽 noindex(얇은 쪽을 검색에 내지 않는다).
 *    10편 이상이면 1쪽(최신순)만 index · 2쪽부터 noindex, follow(list-index.ts).
 *    표에 없거나 꺼 둔 태그는 404. 스위치 꺼짐이면 모든 태그 페이지가 404.
 * 🔴 소개 두세 줄은 태그 정본(tags.ts · 05)에 칸이 생기면 제목 아래에 붙는다 — 비어 있으면 그리지 않는다.
 */
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: { slug: string }
  searchParams: TagSearchParams
}): Promise<Metadata> {
  if (!SHOW_TAGS) return {}
  const tag = await getActiveTag(params.slug)
  if (!tag) return {}
  const indexable = (await countIndexableTagPosts(tag.slug)) >= TAG_PAGE_INDEX_MIN_POSTS
  const view = { page: parsePageParam(searchParams.page), sort: parseBoardSort(searchParams.sort, OPEN_BOARD_SORTS) }
  return {
    title: tagTitle(tag.label),
    alternates: { canonical: buildBoardListHref(tagHref(tag.slug), view) },
    robots: listRobots(indexable, view),
  }
}

export default async function TagPage({
  params,
  searchParams,
}: {
  params: { slug: string }
  searchParams: TagSearchParams
}) {
  // 스위치 꺼짐이면 태그를 그리지 않는다 — 태그 페이지도 없는 화면(404 · SHOW_TAGS)
  if (!SHOW_TAGS) notFound()
  const tag = await getActiveTag(params.slug)
  if (!tag) notFound()

  const sort = parseBoardSort(searchParams.sort, OPEN_BOARD_SORTS)
  const page = parsePageParam(searchParams.page)
  const { posts, total } = await getPostsByBoard([...COMMUNITY_BOARD_TYPES], sort, page, tag.slug)
  if (isPageOutOfRange(page, total)) notFound()

  return (
    <BoardListScreen
      /* 메뉴에 없는 화면이라 제목을 보인다 — 어디에 들어왔는지 말해 줄 것이 이것뿐이다 */
      header={<h1 className="py-4 text-xl font-bold text-content-primary">{tagTitle(tag.label)}</h1>}
      basePath={tagHref(tag.slug)}
      empty={{ title: '아직 이 태그가 붙은 글이 없어요', body: '첫 이야기를 남겨 보세요.', ctaLabel: '글쓰기' }}
      posts={posts}
      total={total}
      sort={sort}
      page={page}
      writeHref="/write"
      showBoard
    />
  )
}
