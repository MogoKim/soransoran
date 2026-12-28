'use client'

import { useState } from 'react'
import { useFormState, useFormStatus } from 'react-dom'
import { Button } from '@/components/ui/button'
import { FieldTextarea } from '@/components/ui/field'
import { QuietBox } from '@/components/ui/quiet-box'
import { SectionHeader } from '@/components/ui/section-header'
import { submitGreeting, type GreetingActionState } from '@/lib/actions/greeting'
import {
  FIRST_GREETING_MAX_LENGTH,
  FIRST_GREETING_MIN_LENGTH,
} from '@/lib/greeting-policy'

const PLACEHOLDER = '예) 안녕하세요, 잘 부탁드려요!'

/** 제출 중이거나 인사말이 짧으면 잠근다 — `useFormStatus` 는 폼 안쪽 컴포넌트에서만 읽힌다. */
function SubmitButton({ enabled }: { enabled: boolean }) {
  const { pending } = useFormStatus()
  const disabled = pending || !enabled

  return (
    <Button type="submit" variant="primary" block disabled={disabled} className="mt-3">
      {pending ? '남기는 중…' : '첫 인사 남기기'}
    </Button>
  )
}

/**
 * 홈 첫 인사 위젯 — 막 온 사람에게 한 줄 인사를 권한다.
 *
 * 🔴 보여줄지 말지는 여기서 정하지 않는다.
 *    홈이 서버에서 판정해 통과했을 때만 이 컴포넌트를 그린다
 *    (queries/greeting.ts). 클라이언트가 다시 판정하면 두 규칙이 생긴다.
 *
 * 🔴 다 쓰고 나면 다른 화면으로 보내지 않는다.
 *    인사 하나 남겼다고 홈 밖으로 끌어내면, 방금 "여기 있어도 된다" 고
 *    말해 놓고 내보내는 셈이다. 자리에서 인사만 바뀐다.
 *
 * 🔴 localStorage 를 쓰지 않는다.
 *    성공 뒤 이 화면에서 감추는 것은 지금 보이는 것을 정리하는 일이고,
 *    다음 방문에 다시 뜨지 않게 하는 것은 DB(firstGreetingAt)가 맡는다.
 */
export default function FirstGreetingWidget() {
  const [state, formAction] = useFormState<GreetingActionState, FormData>(submitGreeting, {})
  const [content, setContent] = useState('')

  // 저장이 끝나면 인사만 남긴다. 같은 자리에서 폼을 걷어낸다.
  if (state.postId) {
    return (
      <section className="mt-6 px-5" aria-label="첫 인사 완료">
        <QuietBox variant="flag">
          <p role="status" className="m-0 font-bold text-content-primary">
            인사를 남기셨어요. 반갑습니다!
          </p>
          <p className="m-0 mt-1 break-keep text-sm text-content-secondary">이웃들이 곧 인사를 건넬 거예요.</p>
        </QuietBox>
      </section>
    )
  }

  const enabled = content.trim().length >= FIRST_GREETING_MIN_LENGTH

  return (
    <section className="mt-6 px-5" aria-label="첫 인사 남기기">
      <SectionHeader
        title="처음 오셨군요! 첫 인사를 남겨보세요"
        sub="이웃들이 따뜻하게 맞아드릴 거예요. 한 줄이면 충분해요."
      />

      <form action={formAction} className="mt-3.5">
        <FieldTextarea
          name="content"
          rows={2}
          maxLength={FIRST_GREETING_MAX_LENGTH}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={PLACEHOLDER}
          aria-label="인사말"
        />

        {state.error ? (
          <p role="alert" className="mt-2 break-keep text-sm font-bold text-state-danger">
            {state.error}
          </p>
        ) : null}

        <SubmitButton enabled={enabled} />
      </form>
    </section>
  )
}
