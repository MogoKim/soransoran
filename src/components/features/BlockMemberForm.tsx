'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useFormState } from 'react-dom'
import ActionButton from '@/components/ui/ActionButton'
import { Button } from '@/components/ui/button'
import { QuietBox } from '@/components/ui/quiet-box'
import { useToast } from '@/components/ui/toast'
import { blockMember, type BlockActionState } from '@/lib/actions/blocks'

/** 글 더보기의 이름 — 댓글 아래에서는 화면 읽기용 이름으로 쓴다 */
export const BLOCK_MEMBER_LABEL = '이 회원 글 안 보기'
/** 댓글 아래에 보이는 짧은 이름 — 좁은 폭에서도 행동 줄이 한 줄에 들도록 */
export const BLOCK_MEMBER_SHORT_LABEL = '안 보기'
export const BLOCK_NEEDS_LOGIN = '로그인하시면 이 회원의 글을 안 보실 수 있어요.'

/**
 * 「이 회원 글 안 보기」 확인 — 글 아래와 댓글 아래가 같이 쓴다.
 *
 * 🔴 옅은 주황 확인 면(QuietBox confirm)을 쓰지 않는다. 그 면은 되돌릴 수 없는 일의 것이고 이것은 되돌릴 수 있다.
 * 🔴 글에서 누르면 문서째 새로 연다(location.replace). 앱 안 이동은 브라우저가 쥐고 있던 목록을 다시 그려
 *    방금 막은 사람의 글이 남을 수 있고, 뒤로 가기가 404 가 된 글로 돌아간다.
 *    댓글에서 누르면 그 자리에서 다시 읽는다 — router.refresh 가 쥐고 있던 화면을 모두 버린다.
 */
export default function BlockMemberForm({
  postId,
  commentId,
  onClose,
}: {
  postId?: string
  commentId?: string
  onClose: () => void
}) {
  const router = useRouter()
  const toast = useToast()
  const [state, formAction] = useFormState<BlockActionState, FormData>(blockMember, {})
  const textRef = useRef<HTMLParagraphElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)

  // 누른 항목이 사라진 자리에 펴진다 — 포커스가 문서 본문으로 빠지지 않게 여기로 옮긴다
  useEffect(() => textRef.current?.focus(), [])

  useEffect(() => {
    if (state.error) errorRef.current?.focus()
    if (!state.done) return
    if (state.redirectTo) {
      window.location.replace(state.redirectTo)
      return
    }
    toast.success('이제 이 회원의 글과 댓글이 보이지 않아요.', { key: 'member-block' })
    router.refresh()
    onClose()
    // toast · onClose 는 매 렌더 새로 만들어진다 — 넣으면 같은 결과로 다시 돈다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  return (
    <form action={formAction} className="w-full min-w-0">
      {postId ? <input type="hidden" name="postId" value={postId} /> : null}
      {commentId ? <input type="hidden" name="commentId" value={commentId} /> : null}

      <QuietBox variant="notice">
        <p ref={textRef} tabIndex={-1} className="m-0 break-keep outline-none">
          이 회원의 글과 댓글이 나에게만 보이지 않게 돼요. 상대에게는 알리지 않아요. 내 정보에서 언제든 되돌릴 수 있어요.
        </p>

        {state.error ? (
          <p ref={errorRef} role="alert" tabIndex={-1} className="mt-2 text-sm text-state-danger">
            {state.error}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-2">
          <ActionButton tone="danger" label="안 보기" pendingLabel="처리 중…" />
          <Button variant="quiet" onClick={onClose}>
            취소
          </Button>
        </div>
      </QuietBox>
    </form>
  )
}
