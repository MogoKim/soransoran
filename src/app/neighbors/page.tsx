import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import PageShell from '@/components/layouts/PageShell'
import Pagination from '@/components/features/Pagination'
import { GreetingList } from '@/components/features/greeting/newcomer-greetings'
import { QuietBox } from '@/components/ui/quiet-box'
import { HOME_NEWCOMERS } from '@/lib/board-registry'
import { getBlockedUserIds } from '@/lib/queries/posts'
import { GREETING_PAGE_SIZE, getGreetingsPage } from '@/lib/queries/greeting'
import { isPageOutOfRange, lastPageOf, parsePageParam } from '@/lib/list-query'

export const dynamic = 'force-dynamic'

type NeighborsSearchParams = { page?: string | string[] }

/**
 * 🔴 noindex, follow. 인사는 이 안에서 주고받자고 쓴 글이라 검색에 내지 않는다
 *    (홈 「최근 새로 온 이웃」의 data-nosnippet 과 같은 이유). 인사 글 상세도 noindex 다.
 */
export const metadata: Metadata = {
  title: '새로 온 이웃',
  robots: { index: false, follow: true },
}

/**
 * 새로 온 이웃 — 첫 가입 인사 전부(최신순 · 쪽 나눔). 홈 「최근 새로 온 이웃」의 「더보기」 목적지다.
 *
 * 🔴 차단 필터 — 보는 회원이 차단한 사람의 인사는 빠진다(목록 · 개수 같은 where).
 * 🔴 글쓰기 진입점을 두지 않는다. 인사는 처음 온 사람이 홈에서 한 번 남기는 글이지 여기서 쓰는 글이 아니다.
 * 🔴 스위치 꺼짐이면 404 — 홈에 「더보기」가 없고, 주소로만 열려 있으면 색인될 수 있다.
 * 🔴 없는 쪽은 404 — 게시판 목록과 같은 계약. 인사가 0건이면 1쪽은 빈 안내다.
 */
export default async function NeighborsPage({ searchParams }: { searchParams: NeighborsSearchParams }) {
  // 홈에 「더보기」가 있을 때만 연다(스위치 꺼짐 = 404 · board-registry HOME_NEWCOMERS)
  if (!HOME_NEWCOMERS.moreHref) notFound()
  const page = parsePageParam(searchParams.page)
  const { greetings, total } = await getGreetingsPage(page, await getBlockedUserIds())
  if (isPageOutOfRange(page, total, GREETING_PAGE_SIZE)) notFound()

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-5 pb-16" data-nosnippet>
        <h1 className="py-6 text-xl font-bold text-content-primary">새로 온 이웃</h1>
        {greetings.length === 0 ? (
          <QuietBox variant="empty">
            <p className="break-keep text-content-secondary">아직 인사를 남긴 분이 없어요.</p>
          </QuietBox>
        ) : (
          <GreetingList greetings={greetings} />
        )}
        <Pagination currentPage={page} totalPages={lastPageOf(total, GREETING_PAGE_SIZE)} basePath="/neighbors" />
      </main>
    </PageShell>
  )
}
