'use client'

import { useState } from 'react'
import { useFormState } from 'react-dom'
import ActionButton from '@/components/ui/ActionButton'
import { Button } from '@/components/ui/button'
import { ChoiceCheck } from '@/components/ui/choice'
import { QuietBox } from '@/components/ui/quiet-box'
import { withdraw, type WithdrawalState } from '@/lib/actions/withdrawal'

/** 탈퇴 확인 폼 — 확인란을 켜야 눌린다. 누구를 지울지는 서버가 세션으로 정하므로 여기서 보내지 않는다 */
export default function WithdrawalForm() {
  const [agreed, setAgreed] = useState(false)
  const [state, formAction] = useFormState<WithdrawalState, FormData>(withdraw, {})

  return (
    <form action={formAction} className="mt-6">
      <QuietBox variant="confirm">
        <ChoiceCheck
          name="confirm"
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
          label="지워지는 것을 확인했고, 되돌릴 수 없다는 것을 알고 있어요."
        />

        {state.error ? (
          <p role="alert" className="mt-2 text-sm text-state-danger">
            {state.error}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-2">
          <ActionButton tone="danger" label="탈퇴하기" pendingLabel="탈퇴하는 중…" disabled={!agreed} />
          <Button variant="quiet" href="/my">
            그대로 두기
          </Button>
        </div>
      </QuietBox>
    </form>
  )
}
