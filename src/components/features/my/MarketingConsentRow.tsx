'use client'

import { useState, useTransition } from 'react'
import { ChoiceSwitch } from '@/components/ui/choice'
import { BRAND_NAME } from '@/lib/brand-name'
import { setMarketingConsent } from '@/lib/actions/profile'

type Feedback = { tone: 'ok' | 'error'; text: string } | null

/**
 * 마이 허브의 「광고성 정보 받기」 한 줄 — 누르면 바로 켜고 끈다.
 *
 * 🔴 허브는 메뉴판이라 폼을 펼치지 않는다. 그래서 하위 화면을 따로 두지 않고 한 줄 스위치로 둔다.
 * 🔴 처리 결과(날짜 · 서비스명 · 켬/끔)를 그 자리에서 글자로 알린다.
 */
export default function MarketingConsentRow({ initialOn }: { initialOn: boolean }) {
  const [on, setOn] = useState(initialOn)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [pending, startTransition] = useTransition()

  function onToggle() {
    const next = !on
    setFeedback(null)
    startTransition(async () => {
      const result = await setMarketingConsent(next)
      if (result.error || result.on === undefined) {
        setFeedback({ tone: 'error', text: result.error ?? '저장 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.' })
        return
      }
      setOn(result.on)
      if (result.unchanged) {
        setFeedback({ tone: 'ok', text: result.on ? '이미 받고 계세요.' : '이미 꺼져 있어요.' })
        return
      }
      setFeedback({
        tone: 'ok',
        text: result.on
          ? `${result.date}, ${BRAND_NAME} 광고성 정보 받기에 동의하셨어요.`
          : `${result.date}, ${BRAND_NAME} 광고성 정보 받기를 끄셨어요.`,
      })
    })
  }

  return (
    <li>
      <ChoiceSwitch
        id="marketing-consent"
        label="광고성 정보 받기"
        checked={on}
        disabled={pending}
        onClick={onToggle}
      />
      {feedback ? (
        <p
          role="status"
          className={
            feedback.tone === 'ok'
              ? 'm-0 pb-3 text-sm text-content-muted'
              : 'm-0 pb-3 text-sm font-bold text-state-danger'
          }
        >
          {feedback.text}
        </p>
      ) : null}
    </li>
  )
}
