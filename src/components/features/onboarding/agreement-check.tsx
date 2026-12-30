'use client'

import { ChoiceCheck } from '@/components/ui/choice'
import { QuietBox } from '@/components/ui/quiet-box'
import { TextLink } from '@/components/ui/text-link'
import { cn } from '@/lib/utils'

type Badge = 'required' | 'optional'

const BADGE_TEXT: Record<Badge, string> = {
  required: '[필수]',
  optional: '[선택]',
}

/** 필수는 색이 아니라 굵기로 가른다 — 주황은 누르는 것에만 쓴다 */
const BADGE_CLASS: Record<Badge, string> = {
  required: 'font-bold text-content-secondary',
  optional: 'text-content-muted',
}

/**
 * 동의 한 줄. 「전체 동의」(summary)만 조용한 면에 올려 아래 항목들을 대표하는 줄임을 보인다.
 *
 * 🔴 배지를 이름과 같은 흐름에 둔다.
 *    따로 떼면 320px 에서 이름 쪽 폭이 눌려 한 줄이 서너 줄로 접힌다.
 */
export default function AgreementCheck({
  id,
  label,
  checked,
  onToggle,
  badge,
  href,
  variant = 'item',
}: {
  id: string
  label: string
  checked: boolean
  onToggle: () => void
  /** 없으면 배지를 붙이지 않는다 (전체 동의) */
  badge?: Badge
  /** 전문을 볼 수 있는 곳. 없으면 '보기' 를 두지 않는다 */
  href?: string
  /** summary = 아래 항목 전체를 대표하는 줄 */
  variant?: 'item' | 'summary'
}) {
  const isSummary = variant === 'summary'
  const check = (
    <ChoiceCheck
      id={id}
      checked={checked}
      onChange={onToggle}
      className="min-w-0 flex-1"
      label={
        <span className={cn(isSummary && 'font-bold')}>
          {label}
          {badge ? <span className={cn('ml-1', BADGE_CLASS[badge])}>{BADGE_TEXT[badge]}</span> : null}
        </span>
      }
    />
  )

  if (isSummary) {
    return (
      <QuietBox variant="flag">
        <div className="-my-2">{check}</div>
      </QuietBox>
    )
  }

  return (
    <div className="flex items-center gap-1 px-4 text-sm">
      {check}
      {href ? (
        <TextLink
          variant="standalone"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${label} 전문 보기`}
          className="min-w-[52px] shrink-0 justify-end"
        >
          보기
        </TextLink>
      ) : null}
    </div>
  )
}
