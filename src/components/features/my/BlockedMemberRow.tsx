'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { unblockMember } from '@/lib/actions/blocks'

const FAILED = '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.'

/** 안 보기로 한 회원 한 줄 — 이름과 「다시 보기」. 되돌리는 일이라 확인을 묻지 않는다. */
export default function BlockedMemberRow({ blockId, name }: { blockId: string; name: string }) {
  const router = useRouter()
  const toast = useToast()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function onUnblock() {
    setError(null)
    startTransition(async () => {
      const result = await unblockMember(blockId).catch(() => ({ error: FAILED }))
      if (result.error) {
        setError(result.error)
        return
      }
      toast.success('이제 이 회원의 글과 댓글이 다시 보여요.', { key: 'member-unblock' })
      // 쥐고 있던 목록을 모두 버리고 다시 읽는다 — 다른 화면에서도 바로 돌아온다
      router.refresh()
    })
  }

  return (
    <li className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 font-semibold text-content-primary [overflow-wrap:anywhere]">{name}</span>
        <Button
          variant="quiet"
          disabled={pending}
          onClick={onUnblock}
          aria-label={`${name}님 글 다시 보기`}
          className="shrink-0 whitespace-nowrap"
        >
          다시 보기
        </Button>
      </div>
      {error ? (
        <p role="alert" className="m-0 mt-2 text-sm text-state-danger">
          {error}
        </p>
      ) : null}
    </li>
  )
}
