import { ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { getBoardByType } from '@/lib/board-registry'
import { formatRelativeTime } from '@/lib/date'
import { displayPostViews } from '@/lib/display-counts'
import { postHref } from '@/lib/post-href'
import type { BoardType } from '@prisma/client'

export type PostListItemData = {
  id: string
  title: string
  boardType: BoardType
  createdAt: Date
  viewCount: number
  _count: { comments: number }
}

/**
 * 여러 게시판 글이 섞이는 짧은 목록의 한 줄 — 홈 「지금 뜨는 이야기」 · /best 가 같이 쓴다.
 * 제목과 메타(게시판 · 댓글 · 조회 · 시간)만 싣고 미리보기는 싣지 않는다.
 *
 * 🔴 0 은 감춘다(창업자 11-24). 조회는 보이는 값(display-counts)이고 0 판정도 그 값으로 한다.
 */
export default function PostListItem({ post }: { post: PostListItemData }) {
  const board = getBoardByType(post.boardType)
  if (!board) return null
  const comments = post._count.comments
  const views = displayPostViews(
    { id: post.id, createdAt: post.createdAt, commentCount: comments, realViews: post.viewCount },
    new Date(),
  )

  return (
    <ListRow
      href={postHref(post)}
      data-post-exposure-id={post.id}
      data-surface="page"
      title={post.title}
      meta={
        <MetaLine
          items={[
            board.label,
            comments > 0 ? `댓글 ${comments}` : null,
            views > 0 ? `조회 ${views}` : null,
            formatRelativeTime(post.createdAt),
          ]}
        />
      }
    />
  )
}
