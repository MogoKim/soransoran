'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useFormState } from 'react-dom'
import ActionButton from '@/components/ui/ActionButton'
import { Button } from '@/components/ui/button'
import { QuietBox } from '@/components/ui/quiet-box'
import { deletePost, deleteComment, type DeleteActionState } from '@/lib/actions/delete'

/**
 * 작성자 본인 삭제 버튼
 *
 * danger 는 fill 버튼을 쓰지 않는다 (정본 §3-2).
 * 되돌릴 수 없는 동작이므로 한 번 더 확인하는 단계를 둔다.
 *
 * 글을 지우면 상세 페이지가 notFound() 가 되므로,
 * action 이 돌려준 redirectTo 로 목록으로 이동시킨다.
 */
type DeleteButtonProps = {
  boardSlug: string
  postId: string
  /** 있으면 댓글 삭제, 없으면 글 삭제 */
  commentId?: string
}

export default function DeleteButton({ boardSlug, postId, commentId }: DeleteButtonProps) {
  const isComment = Boolean(commentId)
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [state, formAction] = useFormState<DeleteActionState, FormData>(
    isComment ? deleteComment : deletePost,
    {},
  )

  useEffect(() => {
    if (state.redirectTo) router.replace(state.redirectTo)
  }, [state, router])

  if (!open) {
    return (
      <Button variant={isComment ? 'text' : 'quiet'} onClick={() => setOpen(true)}>
        삭제
      </Button>
    )
  }

  return (
    <form action={formAction} className="w-full min-w-0">
      <input type="hidden" name="boardSlug" value={boardSlug} />
      <input type="hidden" name="postId" value={postId} />
      {commentId ? <input type="hidden" name="commentId" value={commentId} /> : null}

      <QuietBox variant="confirm">
        <p className="text-sm text-content-primary">
          {isComment ? '이 댓글을 지울까요?' : '이 글을 지울까요?'} 지운 뒤에는 되돌릴 수 없습니다.
        </p>

        {state.error ? (
          <p role="alert" className="mt-2 text-sm text-state-danger">
            {state.error}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-2">
          <ActionButton tone="danger" label="삭제" pendingLabel="삭제 중…" />
          <Button variant="quiet" onClick={() => setOpen(false)}>
            그대로 두기
          </Button>
        </div>
      </QuietBox>
    </form>
  )
}
