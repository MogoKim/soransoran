import type { BoardMeta } from '@/lib/board-registry'
import { isSearchIndexable } from '@/lib/post-visibility'
import { postHref } from '@/lib/post-href'
import { displayName } from '@/lib/display-name'
import { countLiveComments } from '@/lib/comment-view'
import { detailLastModified } from '@/lib/post-detail-route'
import { buildPostStructuredData, serializeJsonLd } from '@/lib/post-structured-data'
import type { PostDetail } from '@/components/features/PostDetailScreen'

/**
 * 글 상세의 구조화 데이터(`DiscussionForumPosting` · `BreadcrumbList`) — 두 상세 라우트가 화면 옆에 같이 그린다.
 *
 * 🔴 색인 대상 글만(isSearchIndexable · C-2). 아니면 아무것도 그리지 않는다.
 * 🔴 숫자는 실제 값(countLiveComments) — 화면의 보이는 숫자(display-counts)를 받지 않으려고
 *    PostDetailScreen 안이 아니라 라우트에서 detail 을 직접 받는다.
 */
export default function PostStructuredData({ detail, board }: { detail: PostDetail; board: BoardMeta }) {
  const { post, threads } = detail
  if (!isSearchIndexable(post)) return null
  const live = threads
    .flatMap((t) => [t.root, ...t.replies])
    .flatMap((c) => (c.state === 'live' && c.name !== null ? [{ id: c.id, name: c.name, content: c.content, createdAt: c.createdAt }] : []))
  const data = buildPostStructuredData({
    title: post.title,
    content: post.content,
    createdAt: post.createdAt,
    lastModified: detailLastModified(detail),
    authorName: displayName(post.author),
    path: postHref(post),
    board: { label: board.label, href: board.href },
    commentCount: countLiveComments(threads),
    comments: live,
  })
  return (
    <>
      {data.map((d) => (
        <script key={String(d['@type'])} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />
      ))}
    </>
  )
}
