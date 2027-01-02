import type { Metadata } from 'next'
import { getMyBlockedMembers } from '@/lib/queries/my'
import { BROWSE_HREF } from '@/lib/board-registry'
import PageShell from '@/components/layouts/PageShell'
import BlockedMemberRow from '@/components/features/my/BlockedMemberRow'
import { requireMyUserId, BackToMy, EmptyNotice } from '@/components/features/my/shell'
import { List } from '@/components/ui/list'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '안 보기로 한 회원',
  robots: { index: false, follow: false },
}

const PATH = '/my/blocks'

/** 안 보기로 한 회원과 되돌리기. 막는 일은 글 더보기와 댓글 아래가 맡는다. */
export default async function MyBlocksPage() {
  const userId = await requireMyUserId(PATH)
  const members = await getMyBlockedMembers(userId)

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-3">
        <BackToMy />
        <h1 className="mt-2 text-xl font-bold text-content-primary">안 보기로 한 회원</h1>

        {members.length === 0 ? (
          <EmptyNotice
            text="안 보기로 한 회원이 없어요. 글 아래 더보기의 “이 회원 글 안 보기”나 댓글 아래의 “안 보기”로 고르실 수 있어요."
            cta="글 보러 가기"
            href={BROWSE_HREF}
          />
        ) : (
          <List className="mt-2">
            {members.map((m) => (
              <BlockedMemberRow key={m.blockId} blockId={m.blockId} name={m.name} />
            ))}
          </List>
        )}
      </main>
    </PageShell>
  )
}
