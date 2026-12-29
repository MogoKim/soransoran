import CommentItem from '@/components/features/CommentItem'
import ThreadReplies from '@/components/features/ThreadReplies'
import { formatRelativeTime } from '@/lib/date'
import { THREAD_COLLAPSE_MIN_REPLIES, THREAD_PREVIEW_REPLIES } from '@/lib/comment-policy'
import type { ThreadView } from '@/lib/comment-view'

/**
 * 대화 스레드 하나 — 원댓글은 기존 자리, 후속 답변은 그 아래 한 단계 들여 쓴다(ThreadReplies).
 *
 * 🔴 답글의 답글도 같은 들여쓰기다. 깊이는 "↳ 누구님에게 답글" 이 말한다.
 * 🔴 구분선은 목록이 진다 — 이 줄은 위아래 여백만 갖는다.
 */
export default function CommentThread({
  thread,
  boardSlug,
  postId,
  currentUserId,
  isLoggedIn,
  likedCommentIds,
  shownLikes,
}: {
  thread: ThreadView
  boardSlug: string
  postId: string
  currentUserId?: string
  isLoggedIn: boolean
  likedCommentIds: Set<string>
  /** 보이는 공감 — CommentSection 이 한 번 계산한 값(정렬 · 문턱과 같은 값). 없는 id 는 실제 값 그대로 그린다 */
  shownLikes: Map<string, number>
}) {
  const item = (c: ThreadView['root']) => (
    <CommentItem
      comment={c}
      boardSlug={boardSlug}
      postId={postId}
      currentUserId={currentUserId}
      isLoggedIn={isLoggedIn}
      isLiked={likedCommentIds.has(c.id)}
      shownLikes={shownLikes.get(c.id) ?? c.likeCount}
    />
  )
  const root = thread.root
  const rootLabel = root.state === 'live' ? `${root.name}님 댓글` : '삭제되거나 차단된 댓글'

  return (
    <li className="py-5">
      {item(root)}
      {thread.replies.length > 0 ? (
        <ThreadReplies
          threadId={root.id}
          rootId={root.id}
          label={`${rootLabel}에 달린 답글 ${thread.replies.length}개`}
          items={thread.replies.map((r) => ({ id: r.id, node: item(r) }))}
          collapsible={thread.replies.length >= THREAD_COLLAPSE_MIN_REPLIES}
          preview={THREAD_PREVIEW_REPLIES}
          lastReply={
            thread.lastReply ? `${formatRelativeTime(thread.lastReply.createdAt)} · ${thread.lastReply.name}` : null
          }
        />
      ) : null}
    </li>
  )
}
