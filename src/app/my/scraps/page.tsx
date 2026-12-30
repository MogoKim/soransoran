import type { Metadata } from 'next'
import { getMyScraps } from '@/lib/queries/my'
import { BROWSE_HREF, getBoardByType } from '@/lib/board-registry'
import { postHref } from '@/lib/post-href'
import { formatRelativeTime } from '@/lib/date'
import PageShell from '@/components/layouts/PageShell'
import { requireMyUserId, BackToMy, EmptyNotice } from '@/components/features/my/shell'
import { List, ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '스크랩한 글',
  robots: { index: false, follow: false },
}

const PATH = '/my/scraps'

/**
 * 🔴 해제 버튼을 여기 두지 않는다. 행을 누르면 글 화면으로 가고,
 *    담고 푸는 일은 거기 더보기가 맡는다 — 푸는 곳이 둘이면 규칙도 둘이 된다.
 */
export default async function MyScrapsPage() {
  const userId = await requireMyUserId(PATH)
  const scraps = await getMyScraps(userId)

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-3">
        <BackToMy />
        <h1 className="mt-2 text-xl font-bold text-content-primary">스크랩한 글</h1>

        {scraps.length === 0 ? (
          <EmptyNotice
            text="아직 담아 두신 글이 없어요. 글 아래 더보기에서 스크랩하면 여기 모입니다."
            cta="글 보러 가기"
            href={BROWSE_HREF}
          />
        ) : (
          <List className="mt-2">
            {scraps.map((scrap) => {
              const board = getBoardByType(scrap.post.boardType)
              if (!board) return null
              return (
                <ListRow
                  key={scrap.id}
                  href={postHref(scrap.post)}
                  title={scrap.post.title}
                  meta={<MetaLine items={[board.label, formatRelativeTime(scrap.post.createdAt)]} />}
                />
              )
            })}
          </List>
        )}
      </main>
    </PageShell>
  )
}
