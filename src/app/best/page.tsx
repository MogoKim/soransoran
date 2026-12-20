import { notFound } from 'next/navigation'
import PageShell from '@/components/layouts/PageShell'
import EmptyState from '@/components/layouts/EmptyState'
import ListHeader from '@/components/ui/list-header'
import PostListItem from '@/components/features/PostListItem'
import PostExposureList from '@/components/features/PostExposureList'
import Pagination from '@/components/features/Pagination'
import { getBoardBySlug } from '@/lib/board-registry'
import { buildListHref, parsePageParam } from '@/lib/list-query'
import { prisma } from '@/lib/prisma'
import { getBlockedUserIds } from '@/lib/queries/posts'
import { loadBestPage } from '@/lib/queries/best'

import type { Metadata } from 'next'

// 보는 사람마다 차단 필터가 다르고, 순서는 반응 · 시간에 따라 바뀐다 — 캐시하지 않는다.
export const dynamic = 'force-dynamic'

/** 🔴 page 가 `string[]` 일 수 있다 — `?page=2&page=5` 면 Next 가 배열을 준다. 첫 값을 쓴다. */
type BestSearchParams = { page?: string | string[] }

/**
 * 🔴 canonical 은 지금 보고 있는 쪽이다. 1쪽은 `/best`(`?page=1` 도 여기로), 2쪽부터는 자기 자신.
 * 🔴 noindex 는 유지한다. 순서가 수시로 바뀌는 목록이라 색인 대상이 아니다. 메뉴·쪽 링크는 따라갈 수 있게 둔다.
 */
export function generateMetadata({ searchParams }: { searchParams: BestSearchParams }): Metadata {
  return {
    title: '베스트',
    alternates: { canonical: buildListHref('/best', { page: parsePageParam(searchParams.page) }) },
    robots: { index: false, follow: true },
  }
}

/**
 * 베스트 — 주간 베스트. 쓴 지 7일 안 공개 글을 홈 「지금 뜨는 이야기」와 같은 점수순으로 12개씩.
 *
 * 창은 src/lib/best-ranking.ts, 점수는 src/lib/popularity.ts, 읽기는 src/lib/queries/best.ts 다.
 * 🔴 순번을 그리지 않는다 — 점수순이지만 순위 숫자는 보이지 않는다.
 * 🔴 홈과 같은 점수를 쓰되, 홈 운영 큐레이션(PIN·HIDE)은 여기로 따라오지 않는다.
 * 🔴 모아보기 영역이다. 글쓰기 진입점(FAB·빈 상태 버튼)을 두지 않는다.
 */
export default async function BestPage({ searchParams }: { searchParams: BestSearchParams }) {
  const board = getBoardBySlug('best')!
  const page = parsePageParam(searchParams.page)
  const blockedIds = await getBlockedUserIds()
  const result = await loadBestPage(prisma, { page, blockedIds, now: new Date() })

  // 없는 쪽은 빈 200 이 아니라 404 다 — 게시판과 같은 계약. 창 안 글이 0건이면 1쪽은 빈 상태, 2쪽부터 404 다.
  if (result.outOfRange) notFound()

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-4 pb-16">
        <ListHeader board={board} />

        {result.posts.length === 0 ? (
          <EmptyState title={board.emptyTitle} body={board.emptyBody} />
        ) : (
          /* -mx-4 로 바깥 여백을 되돌린다 — 행이 자기 px-4 를 가지므로 그대로 두면 32px 이 된다.
             구분선은 항목 사이에만 긋는다.
             🔴 rank 를 넘기지 않는다 — 순번 자리 자체가 그려지지 않는다(PostListItem). */
          <PostExposureList as="ul" surface="BEST" className="m-0 -mx-4 flex list-none flex-col p-0 [&>li+li]:border-t [&>li+li]:border-subtle">
            {result.posts.map((post) => (
              <li key={post.id}>
                <PostListItem post={post} surface="page" emphasis hideEmptyStats />
              </li>
            ))}
          </PostExposureList>
        )}

        {/* 쪽이 하나뿐이면 Pagination 이 스스로 아무것도 그리지 않는다. */}
        <Pagination currentPage={result.page} totalPages={result.lastPage} basePath="/best" />
      </main>
    </PageShell>
  )
}
