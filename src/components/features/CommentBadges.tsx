import { GUEST_BADGE } from '@/lib/guest-comment-policy'

/**
 * 이름 바로 오른쪽 표시 — 글쓴이 · 비회원. 메타 줄의 글자다(면 · 색을 갖지 않는다).
 *
 * 🔴 "글쓴이" 는 게시글 작성자의 살아 있는 댓글에만 붙는다(comment-view.ts 가 판정한다).
 *    비대화식 정보라 버튼처럼 보이는 모양을 주지 않는다 — 누르게 된다.
 */
export const POST_AUTHOR_BADGE = '글쓴이'

export default function CommentBadges({ isPostAuthor, isGuest }: { isPostAuthor: boolean; isGuest: boolean }) {
  return (
    <>
      {isPostAuthor ? <span className="whitespace-nowrap font-semibold">{POST_AUTHOR_BADGE}</span> : null}
      {isPostAuthor && isGuest ? ' ' : null}
      {isGuest ? <span className="whitespace-nowrap">{GUEST_BADGE}</span> : null}
    </>
  )
}
