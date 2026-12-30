import type { Metadata } from 'next'
import Link from 'next/link'
import { prisma } from '@/lib/prisma'
import { getReactionList, type ReactionRow } from '@/lib/queries/notifications'
import { BROWSE_HREF } from '@/lib/board-registry'
import { formatRelativeTime } from '@/lib/date'
import PageShell from '@/components/layouts/PageShell'
import { requireMyUserId, BackToMy, EmptyNotice } from '@/components/features/my/shell'
import MarkNotificationsSeen from '@/components/features/my/MarkNotificationsSeen'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '알림',
  robots: { index: false, follow: false },
}

const PATH = '/my/notifications'

function sentence(row: ReactionRow): string {
  return row.kind === 'reply'
    ? `${row.authorName}님이 내 댓글에 답글을 남겼어요`
    : `${row.authorName}님이 내 글에 댓글을 남겼어요`
}

/**
 * 종을 누르면 오는 곳 — 최근 30일 반응. 한 줄을 누르면 그 댓글 자리로 간다.
 *
 * 🔴 줄의 주 정보는 "누가 무엇을 했나" 이고, 언제 · 어느 글인지는 메타 한 줄이다(때를 앞에 — 긴 제목이 잘려도 때는 남는다). 댓글 본문은 싣지 않는다 —
 *    글을 열면 앞뒤 대화와 함께 읽는다.
 */
export default async function MyNotificationsPage() {
  const userId = await requireMyUserId(PATH)
  const rows = await getReactionList(prisma, userId)

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-3">
        <MarkNotificationsSeen />
        <BackToMy />
        <h1 className="mt-2 text-xl font-bold text-content-primary">알림</h1>

        {rows.length === 0 ? (
          <EmptyNotice
            text="최근 30일 동안 새 소식이 없어요. 글이나 댓글을 남기면 다른 분들의 답이 여기에 모여요."
            cta="게시판 둘러보기"
            href={BROWSE_HREF}
          />
        ) : (
          <ul className="mt-2 flex list-none flex-col p-0 [&>li+li]:border-t [&>li+li]:border-subtle">
            {rows.map((row) => (
              <li key={row.id}>
                <Link href={row.href} className="group block py-3.5 no-underline">
                  <span className="block break-keep leading-[1.5] text-content-primary transition-colors duration-150 group-hover:text-brand-strong group-active:text-brand-strong">
                    {sentence(row)}
                  </span>
                  <span className="mt-2.5 line-clamp-1 text-meta text-content-muted">
                    {formatRelativeTime(row.createdAt)} · 「{row.postTitle}」
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </PageShell>
  )
}
