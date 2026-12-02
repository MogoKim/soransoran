'use client'

import { useState, useTransition } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import { BRAND_NAME } from '@/lib/brand-name'
import { setMarketingConsent } from '@/lib/actions/profile'

type Feedback = { tone: 'ok' | 'error'; text: string } | null

const LABEL_ID = 'marketing-consent-label'

/**
 * 마이 허브의 「광고성 정보 받기」 한 줄 — 누르면 바로 켜고 끈다.
 *
 * 🔴 허브는 메뉴판이라 폼을 펼치지 않는다. 그래서 하위 화면을 따로 두지 않고 한 줄 스위치로 둔다.
 * 🔴 처리 결과(날짜 · 서비스명 · 켬/끔)를 그 자리에서 글자로 알린다. 색과 손잡이 위치만으로
 *    상태를 알리지 않는다 — 스위치 옆에 「받음 / 안 받음」 을 같이 적는다.
 * 🔴 켜진 스위치 면은 `--cta` 가 아니라 `--brand-strong` 이다. 누르는 primary CTA 가 아니라 글자 없는 작은 상태 표시라
 *    CTA 면(흰 글씨 + 큰 굵은 글씨 계약)을 쓰지 않는다 — 흰 바탕 위 5.50:1 로 비텍스트 대비(3:1)를 넉넉히 넘는다.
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
      <div className="flex min-h-[56px] items-center gap-3 py-1">
        <span id={LABEL_ID} className="break-keep text-content-primary">
          광고성 정보 받기
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={LABEL_ID}
          disabled={pending}
          onClick={onToggle}
          className={`ml-auto inline-flex ${TOUCH_MIN} shrink-0 items-center gap-2 disabled:opacity-60`}
        >
          <span className="whitespace-nowrap text-sm text-content-muted">{on ? '받음' : '안 받음'}</span>
          <span
            aria-hidden
            className={`relative inline-block h-8 w-[52px] shrink-0 rounded-full border transition-colors duration-150 ${
              on ? 'border-transparent bg-brand-strong' : 'border-interactive bg-surface-page'
            }`}
          >
            <span
              className={`absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full bg-surface-card shadow-sm transition-[left] duration-150 ${
                on ? 'left-[23px]' : 'left-[3px]'
              }`}
            />
          </span>
        </button>
      </div>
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
