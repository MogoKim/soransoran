'use client'

import { useEffect, useId, useState } from 'react'
import { useFormState } from 'react-dom'
import ActionButton from '@/components/ui/ActionButton'
import { Button } from '@/components/ui/button'
import { Field, FieldInput, FieldTextarea } from '@/components/ui/field'
import { QuietBox } from '@/components/ui/quiet-box'
import { useComposeLock } from '@/components/features/ComposeModeProvider'
import {
  updateGuestComment,
  deleteGuestComment,
  type GuestCommentState,
} from '@/lib/actions/guest-comments'
import { MAX_COMMENT_LENGTH, MIN_COMMENT_LENGTH } from '@/lib/comment-policy'
import { GUEST_PASSWORD_LENGTH, GUEST_PASSWORD_PLACEHOLDER } from '@/lib/guest-comment-policy'

/**
 * 비회원 댓글의 수정 · 삭제. 버튼 이름은 회원 댓글과 같다 — 같은 일을 두 이름으로 부르지 않는다.
 *
 * 🔴 비밀번호는 눌러야 열린다. 댓글마다 입력칸을 펼쳐 두면 목록을 읽을 수 없고,
 *    읽으려던 사람이 실수로 고치게 된다.
 *
 * 🔴 고치기와 지우기를 각각 독립 form 으로 둔다.
 *    한 form 에 버튼 둘을 두면 어느 것을 눌렀는지 구분할 방법이 submitter 로 돌아가는데,
 *    react-dom 18 + useFormState 에서는 submitter 의 name·value 가 FormData 에 오지 않는다.
 *
 * 🔴 우나어의 바텀시트를 가져오지 않는다. 이 자리에서 바로 끝내는 편이 짧다.
 */
type Mode = 'edit' | 'delete' | null

export default function GuestCommentControls({
  commentId,
  boardSlug,
  content,
}: {
  commentId: string
  boardSlug: string
  content: string
}) {
  const [mode, setMode] = useState<Mode>(null)
  const [password, setPassword] = useState('')
  const [draft, setDraft] = useState(content)
  const passwordId = useId()

  const [editState, editAction] = useFormState<GuestCommentState, FormData>(updateGuestComment, {})
  const [deleteState, deleteAction] = useFormState<GuestCommentState, FormData>(
    deleteGuestComment,
    {},
  )

  const state = mode === 'delete' ? deleteState : editState

  /** 🔴 회원 수정(CommentEditor)과 같은 계약이다 — 열려 있는 동안 하단 바가 비킨다. */
  useComposeLock(mode !== null)

  // 성공하면 닫는다. 지운 댓글은 다시 그려지며 사라진다.
  useEffect(() => {
    if (editState.ok || deleteState.ok) {
      setMode(null)
      setPassword('')
    }
  }, [editState.ok, deleteState.ok])

  if (!mode) {
    return (
      <>
        <Button variant="text" onClick={() => setMode('edit')}>
          수정
        </Button>
        <Button variant="text" onClick={() => setMode('delete')}>
          삭제
        </Button>
      </>
    )
  }

  const fields = (
    <div className="flex flex-col gap-2">
      {mode === 'edit' ? (
        <FieldTextarea
          name="content"
          rows={3}
          maxLength={MAX_COMMENT_LENGTH}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      ) : (
        <p className="m-0 text-sm text-content-primary">이 댓글을 지울까요?</p>
      )}

      {state.error ? (
        <p role="alert" className="m-0 text-sm text-state-danger">
          {state.error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <Field label="비밀번호" htmlFor={passwordId} className="w-[140px]">
          <FieldInput
            id={passwordId}
            type="password"
            name="guestPassword"
            value={password}
            onChange={(e) => setPassword(e.target.value.replace(/\D/g, ''))}
            inputMode="numeric"
            maxLength={GUEST_PASSWORD_LENGTH}
            placeholder={GUEST_PASSWORD_PLACEHOLDER}
            autoComplete="off"
          />
        </Field>
        <ActionButton
          tone={mode === 'delete' ? 'danger' : 'primary'}
          label={mode === 'delete' ? '삭제' : '저장'}
          pendingLabel="처리 중…"
          disabled={
            password.length !== GUEST_PASSWORD_LENGTH ||
            (mode === 'edit' && draft.trim().length < MIN_COMMENT_LENGTH)
          }
          className="min-w-[76px] shrink-0 whitespace-nowrap"
        />
        <Button
          variant="quiet"
          onClick={() => {
            setMode(null)
            setPassword('')
            setDraft(content)
          }}
        >
          취소
        </Button>
      </div>
    </div>
  )

  return (
    <form action={mode === 'delete' ? deleteAction : editAction} className="mt-2 w-full min-w-0">
      <input type="hidden" name="commentId" value={commentId} />
      <input type="hidden" name="boardSlug" value={boardSlug} />
      {/* 옅은 주황 면은 되돌릴 수 없는 지우기에만 깐다 */}
      {mode === 'delete' ? <QuietBox variant="confirm">{fields}</QuietBox> : fields}
    </form>
  )
}
