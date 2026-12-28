import type { ReactNode } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import Link from 'next/link'
import PageShell from '@/components/layouts/PageShell'
import EmptyState from '@/components/layouts/EmptyState'
import type { getPostsByBoard } from '@/lib/queries/posts'
import type { TagChip } from '@/lib/queries/tags'
import { boardListKeep, buildBoardListHref, lastPageOf, sortTabKeys, type BoardSort } from '@/lib/list-query'
import { OPEN_BOARD_SORTS } from '@/lib/board-registry'
import { cn } from '@/lib/utils'
import PostCard from '@/components/features/PostCard'
import PostExposureList from '@/components/features/PostExposureList'
import Pagination from '@/components/features/Pagination'

type BoardListPosts = Awaited<ReturnType<typeof getPostsByBoard>>['posts']

/**
 * 정렬 탭.
 *
 * 🔴 두 개로 끝낸다. 공감순·댓글순·인기순은 넣지 않는다 —
 *    고를 것이 늘수록 고르지 않게 되고, 목록의 기본 순서가 무엇인지 흐려진다.
 *
 * 🔴 최신순은 쿼리 없는 맨 주소로 돌아간다.
 *    기본값이 주소에 남지 않아야 링크를 주고받을 때 같은 화면이 열린다.
 *    page 도 같은 규칙이다 — 주소 만들기는 buildBoardListHref 한 곳이 맡는다.
 *
 * 🔴 정렬을 바꾸면 page 를 버린다.
 *    buildBoardListHref 에 page 를 넘기지 않아 1쪽으로 돌아간다. 3쪽에서 조회순을
 *    눌렀을 때 3쪽에 머무르면, 방금 고른 정렬의 맨 위를 보지 못한 채
 *    전혀 다른 글 묶음이 나온다.
 *
 * 🔴 탭은 지금 여는 정렬(OPEN_BOARD_SORTS)만 그린다 — 전환 스위치 켬이면 조회순이 빠지고,
 *    남는 것이 최신순 하나라 탭 줄 자체가 없다(sortTabKeys · 누를 것이 하나인 탭은 빈 동작이다).
 */
const SORT_TABS: ReadonlyArray<{ key: BoardSort; label: string }> = (
  [
    { key: 'latest', label: '최신순' },
    { key: 'views', label: '조회순' },
  ] as const
).filter((tab) => sortTabKeys(OPEN_BOARD_SORTS).includes(tab.key))

/**
 * 글 목록 화면 — 게시판 목록(`/community/[boardSlug]`) · 전체글(`/community/all`) · 태그(`/tag/[slug]`)가 같이 그린다.
 *
 * 🔴 라우트는 어떤 글을 읽을지(게시판 하나 · 커뮤니티 게시판 전부 · 태그 하나)와 제목 · metadata 만 정한다.
 *    화면을 라우트마다 두면 정렬 탭 · 쪽 이동 · 빈 화면 규칙이 한쪽만 바뀐다.
 *
 * @param header   목록 머리 — 게시판은 눈에서 감춘 <h1>(메뉴가 방을 말한다), 태그는 보이는 제목 · 소개
 * @param basePath 정렬 · 태그 · 쪽 링크가 붙는 주소
 * @param writeHref 빈 화면의 글쓰기 목적지 — 게시판이면 그 게시판, 그 밖은 게시판을 고르는 /write.
 *                  없으면(옛 게시판 · 쓰기 닫힘) 빈 화면에 버튼이 없다
 * @param showBoard 카드에 게시판 이름을 붙인다 — 여러 게시판 글이 섞이는 목록(전체글 · 태그)에서만
 * @param tagChips  목록 위 태그 칩(그 게시판에서 최근 많이 붙은 것) · activeTag = 지금 거른 태그
 */
export default function BoardListScreen({
  header,
  basePath,
  empty,
  posts,
  total,
  sort,
  page,
  writeHref,
  showBoard = false,
  tagChips = [],
  activeTag,
}: {
  header: ReactNode
  basePath: string
  empty: { title: string; body: string; ctaLabel: string }
  posts: BoardListPosts
  total: number
  sort: BoardSort
  page: number
  writeHref?: string
  showBoard?: boolean
  tagChips?: readonly TagChip[]
  activeTag?: TagChip
}) {
  /* 지금 거른 태그가 위 8개 밖이어도 칩 줄에 세운다 — 그래야 눌러서 풀 수 있다 */
  const chips =
    activeTag && !tagChips.some((c) => c.slug === activeTag.slug) ? [activeTag, ...tagChips] : tagChips

  return (
    <PageShell showWriteFab>
      {/* 제목을 감춘 자리라 메뉴와 목록이 맞붙는다. 위 여백은 이 pt 가 혼자 만든다.
          아래 여백은 pb-16 이면 충분하다 — FAB 자리는 PageShell 이 따로 확보한다. */}
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-3">
        {header}

        {/* 태그 칩 한 줄 — 넘치면 옆으로 민다(줄을 바꾸면 칩이 목록을 밀어낸다).
            누르면 `?tag=` 로 거르고, 켜진 칩을 다시 누르면 푼다. 정렬은 그대로 · 쪽은 1쪽으로.
            🔴 칩은 52px 높이의 링크 안에 작은 알약을 그린다 — 눈에 보이는 크기와 누르는 크기를 가른다. */}
        {chips.length > 0 ? (
          <nav aria-label="태그" className="-mx-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <ul className="flex w-max list-none gap-1.5 p-0 px-4">
              {chips.map((chip) => {
                const active = chip.slug === activeTag?.slug
                return (
                  <li key={chip.slug}>
                    <Link
                      href={buildBoardListHref(basePath, { sort, tag: active ? undefined : chip.slug })}
                      aria-current={active ? 'true' : undefined}
                      className={`inline-flex ${TOUCH_MIN} items-center no-underline`}
                    >
                      <span
                        className={cn(
                          'whitespace-nowrap rounded-full border px-3 py-1 text-sm',
                          active
                            ? 'border-brand bg-surface-soft font-bold text-content-primary'
                            : 'border-interactive text-content-secondary',
                        )}
                      >
                        #{chip.label}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>
        ) : null}

        {/* 🔴 글이 없으면 탭도 없다. 정렬할 것이 없는데 고르게 하면 눌러도 아무 일이 없다.
               고를 정렬이 하나뿐이어도(SORT_TABS 가 빈 목록) 같은 이유로 없다.
               제목이 sr-only 라, 글이 있을 때는 이 줄이 화면의 첫 줄이 된다.
               -mr-3 은 마지막 탭의 좌우 여백을 되돌린다 — 그래야 마지막 탭의 오른쪽 끝이
               아래 글 카드의 글자 끝과 같은 선에 선다. */}
        {posts.length > 0 && SORT_TABS.length > 0 ? (
          <nav aria-label="정렬" className="-mr-3 flex items-center justify-end">
            {SORT_TABS.map((tab) => {
              const active = tab.key === sort
              return (
                <Link
                  key={tab.key}
                  href={buildBoardListHref(basePath, { sort: tab.key, tag: activeTag?.slug })}
                  /* 🔴 'page' 가 아니라 'true' 다. 값은 **이 묶음이 무엇의 집합인가**로 고른다.
                     'page' 는 "여러 쪽 중 지금 쪽" 을 뜻하고, 그 집합은 아래 페이지 이동이다.
                     여기는 쪽의 집합이 아니라 **정렬 방식의 집합**이라 'true'(이 묶음에서 지금 것)가 맞다.

                     문서 전체에 aria-current 가 몇 개인지는 기준이 아니다 —
                     nav 가 여럿이면 각 nav 가 자기 집합의 현재 항목을 표시하는 것이 정상이고,
                     보조기술도 묶음 단위로 읽는다. 상단 메뉴(IconMenu)가 현재 게시판에
                     'page' 를 쓰는 것도 같은 이유로 고치지 않는다. */
                  aria-current={active ? 'true' : undefined}
                  /* 밑줄은 border-b-2 로 항상 자리를 차지한다. 비활성일 때 투명하게 두면
                     고를 때마다 글자가 위아래로 흔들리지 않는다.
                     brand 는 글자로는 대비가 모자라 밑줄로만 쓴다 (globals.css §브랜드). */
                  className={`inline-flex ${TOUCH_MIN} shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm no-underline transition-colors duration-150 ${
                    active
                      ? 'border-brand font-bold text-content-primary'
                      : 'border-transparent text-content-muted hover:text-content-primary'
                  }`}
                >
                  {tab.label}
                </Link>
              )
            })}
          </nav>
        ) : null}

        {posts.length === 0 ? (
          <EmptyState
            title={empty.title}
            body={empty.body}
            ctaLabel={writeHref ? empty.ctaLabel : undefined}
            ctaHref={writeHref}
          />
        ) : (
          /* 🔴 목록에 면을 주지 않는다.
                흰 면 + 위아래 선 + 화면 끝까지 닿는 폭이 겹치면 목록이 "표" 로 읽힌다.
                글은 바탕 위에 그대로 얹고, 사이를 가르는 선만 남긴다.
                행 hover 는 PostCard 가 제목색으로 처리한다 — 면을 만들지 않는다. */
          <PostExposureList as="ul" surface="BOARD" className="flex flex-col [&>li+li]:border-t [&>li+li]:border-subtle">
            {posts.map((post) => (
              <li key={post.id}>
                <PostCard post={post} showBoard={showBoard} />
              </li>
            ))}
          </PostExposureList>
        )}

        {/* 🔴 쪽이 하나뿐이면 Pagination 이 스스로 아무것도 그리지 않는다.
               "1 / 1" 만 남은 조작부는 누를 것이 없는데 자리를 차지한다.
               글이 0건일 때도 같다 — total 이 0이면 마지막 쪽은 1이다. */}
        <Pagination
          currentPage={page}
          totalPages={lastPageOf(total)}
          basePath={basePath}
          keep={boardListKeep(sort, activeTag?.slug)}
        />
      </main>
    </PageShell>
  )
}
