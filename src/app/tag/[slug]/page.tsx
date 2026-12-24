import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import BoardListScreen from '@/components/features/BoardListScreen'
import { hubOf, magazineLinkLabel } from '@/content/hubs'
import { getMagazineArticleBySlug } from '@/lib/magazine'
import { TOUCH_MIN } from '@/lib/spacing'
import { COMMUNITY_BOARD_TYPES, OPEN_BOARD_SORTS, SHOW_TAGS } from '@/lib/board-registry'
import { getPostsByBoard } from '@/lib/queries/posts'
import { listRobots } from '@/lib/list-index'
import { TAG_PAGE_INDEX_MIN_POSTS, countIndexableTagPosts, getActiveTag } from '@/lib/queries/tags'
import { buildBoardListHref, isPageOutOfRange, parseBoardSort, parsePageParam, tagHref } from '@/lib/list-query'

export const dynamic = 'force-dynamic'

type TagSearchParams = { sort?: string; page?: string | string[] }

/** 태그 페이지 제목 — 허브면 사람이 검색창에 치는 질문, 아니면 "○○ 이야기"(이 주제에 사람들이 실제로 뭐라고 했나의 모음) */
function tagTitle(tag: { slug: string; label: string }): string {
  return hubOf(tag.slug)?.title ?? `${tag.label} 이야기`
}

/**
 * 태그 페이지 — 그 태그가 붙은 커뮤니티 글 전부(옛 게시판 글 포함 · 최신순). 모아보기라 게시판이 아니다.
 *
 * 🔴 글 목록은 게시판 목록과 같은 쿼리 · 화면이다(getPostsByBoard · BoardListScreen) —
 *    차단 필터 · 가입 인사 제외 · 쪽 나눔이 한 규칙이다.
 * 🔴 색인: 기본 자격 글(3축 · 글자 자격은 세지 않는다)이 TAG_PAGE_INDEX_MIN_POSTS 미만이면 모든 쪽 noindex(얇은 쪽을 검색에 내지 않는다).
 *    그 이상이면 1쪽(최신순)만 index · 2쪽부터 noindex, follow(list-index.ts).
 *    표에 없거나 꺼 둔 태그는 404. 스위치 꺼짐이면 모든 태그 페이지가 404.
 * 🔴 제목 · 설명 · 대표 매거진은 허브 상수 hubs.ts 하나에서 온다 — 허브가 아닌 태그는 제목만 그린다.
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
  const hub = hubOf(tag.slug)
  return {
    title: tagTitle(tag),
    ...(hub
      ? {
          description: hub.description,
          openGraph: { type: 'website', title: hub.title, description: hub.description },
        }
      : {}),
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
  const hub = hubOf(tag.slug)
  // 대표 매거진은 공개 글일 때만 — 예약 · 내린 글을 가리키면 누른 사람이 404 를 본다
  const magazine = hub?.magazineSlug ? getMagazineArticleBySlug(hub.magazineSlug) : undefined

  return (
    <BoardListScreen
      /* 메뉴에 없는 화면이라 제목을 보인다 — 어디에 들어왔는지 말해 줄 것이 이것뿐이다 */
      header={
        hub ? (
          <div className="py-4">
            <h1 className="break-keep text-xl font-bold text-content-primary">{hub.title}</h1>
            <p className="mt-2 break-keep text-content-secondary">{hub.description}</p>
            {/* 글 수는 이 목록의 total — 보는 사람이 넘겨 볼 수 있는 수다(색인 수가 아니다) */}
            <p className="mt-2 text-meta text-content-muted">이 주제의 이야기 {total}편</p>
            {magazine ? (
              <Link
                href={`/magazine/${magazine.slug}`}
                className={`inline-flex ${TOUCH_MIN} items-center break-keep text-link underline underline-offset-2`}
              >
                {magazineLinkLabel(magazine.title)}
              </Link>
            ) : null}
          </div>
        ) : (
          <h1 className="py-4 text-xl font-bold text-content-primary">{tagTitle(tag)}</h1>
        )
      }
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
