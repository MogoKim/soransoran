import type { Metadata } from 'next'
import { getMyPosts } from '@/lib/queries/my'
import { getBoardByType } from '@/lib/board-registry'
import { postHref } from '@/lib/post-href'
import { formatRelativeTime } from '@/lib/date'
import PageShell from '@/components/layouts/PageShell'
import { requireMyUserId, BackToMy, EmptyNotice } from '@/components/features/my/shell'
import { List, ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '내가 쓴 글',
  robots: { index: false, follow: false },
}

const PATH = '/my/posts'

/**
 * 🔴 지우는 버튼을 여기 두지 않는다. 행을 누르면 글 화면으로 가고,
 *    지우는 일은 거기 있는 본인 흐름이 맡는다 — 지우는 곳이 둘이면 규칙도 둘이 된다.
 */
export default async function MyPostsPage() {
  const userId = await requireMyUserId(PATH)
  const posts = await getMyPosts(userId)

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-3">
        <BackToMy />
        <h1 className="mt-2 text-xl font-bold text-content-primary">내가 쓴 글</h1>

        {posts.length === 0 ? (
          <EmptyNotice
            text="아직 쓰신 글이 없어요. 편할 때 한 줄 남겨보세요."
            cta="글쓰러 가기"
            href="/write"
          />
        ) : (
          <List className="mt-2">
            {posts.map((post) => {
              const board = getBoardByType(post.boardType)
              if (!board) return null
              return (
                <ListRow
                  key={post.id}
                  href={postHref(post)}
                  title={post.title}
                  titleAs="h2"
                  meta={<MetaLine items={[board.label, formatRelativeTime(post.createdAt)]} />}
                />
              )
            })}
          </List>
        )}
      </main>
    </PageShell>
  )
}
