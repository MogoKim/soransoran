'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import BlockMemberForm, { BLOCK_MEMBER_LABEL, BLOCK_MEMBER_SHORT_LABEL, BLOCK_NEEDS_LOGIN } from '@/components/features/BlockMemberForm'
import ReportButton from '@/components/features/ReportButton'
import { Button } from '@/components/ui/button'
import { TextLink } from '@/components/ui/text-link'
import { loginHref } from '@/lib/callback-url'

const REPORT_NEEDS_LOGIN = '로그인하시면 신고하실 수 있어요.'

/**
 * 남의 댓글에서 나를 지키는 두 가지 — 신고 · 안 보기.
 *
 * 🔴 비회원 댓글에는 신고만 있다. 작성 회원이 없어 막을 상대가 없다.
 * 🔴 비로그인 사람에게도 항목은 보이고, 누르면 로그인 안내가 나온다.
 */
export default function CommentSafetyActions({
  commentId,
  isGuest,
  isLoggedIn,
}: {
  commentId: string
  isGuest: boolean
  isLoggedIn: boolean
}) {
  const pathname = usePathname()
  const [notice, setNotice] = useState<string | null>(null)
  const [blockOpen, setBlockOpen] = useState(false)
  const blockButtonRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  // 취소하면 다시 나타난 버튼으로 포커스를 돌려준다
  useEffect(() => {
    if (wasOpen.current && !blockOpen) blockButtonRef.current?.focus()
    wasOpen.current = blockOpen
  }, [blockOpen])

  return (
    <>
      {isLoggedIn ? (
        <ReportButton commentId={commentId} />
      ) : (
        <Button variant="text" onClick={() => setNotice(REPORT_NEEDS_LOGIN)}>
          신고
        </Button>
      )}

      {isGuest ? null : blockOpen ? (
        <BlockMemberForm commentId={commentId} onClose={() => setBlockOpen(false)} />
      ) : (
        <Button
          ref={blockButtonRef}
          variant="text"
          aria-label={BLOCK_MEMBER_LABEL}
          onClick={() => (isLoggedIn ? setBlockOpen(true) : setNotice(BLOCK_NEEDS_LOGIN))}
        >
          {BLOCK_MEMBER_SHORT_LABEL}
        </Button>
      )}

      {notice ? (
        <p role="status" className="m-0 w-full break-keep px-2 text-right text-sm text-content-secondary">
          {notice} <TextLink href={loginHref(pathname)}>카카오로 시작하기</TextLink>
        </p>
      ) : null}
    </>
  )
}
