import Link from 'next/link'
import type { ComponentPropsWithoutRef } from 'react'
import { Chevron } from '@/components/ui/chevron'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

const ROW_CLASS =
  `flex w-full items-center justify-between gap-3 ${TOUCH_MIN} border-b border-subtle py-2.5 ` +
  'text-sm font-semibold text-content-primary no-underline ' +
  'transition-colors duration-150 hover:text-brand-strong active:text-brand-strong'

/** 돌아가는 줄은 선이 없다 — 화면 맨 위에서 제목보다 먼저 읽히면 안 된다. */
const BACK_CLASS = `inline-flex items-center gap-1 ${TOUCH_MIN} text-sm text-content-muted no-underline`

type NavRowProps = Omit<ComponentPropsWithoutRef<typeof Link>, 'className' | 'children'> & {
  label: string
  /** 바깥 여백 보정용 */
  className?: string
} & (
    | { variant?: 'plain' | 'back'; sub?: undefined }
    /** 둘째 줄에 행선지 이름을 싣는다 — 누르는 줄 안에 이름이 있어야 어디로 가는지 안다 */
    | { variant: 'twoLine'; sub: string }
  )

/** 다른 곳으로 가는 한 줄 — 「더 보기 · 전체 보기 · 돌아가기」. 밑줄 링크를 흘려 두지 않는다. */
export function NavRow({ variant = 'plain', label, sub, className, ...link }: NavRowProps) {
  if (variant === 'back') {
    return (
      <Link {...link} className={cn(className, BACK_CLASS)}>
        <Chevron direction="left" />
        {label}
      </Link>
    )
  }
  return (
    <Link {...link} className={cn(className, ROW_CLASS)}>
      <span className="min-w-0 break-keep">
        {label}
        {sub ? <span className="mt-0.5 block text-meta font-normal text-content-muted">{sub}</span> : null}
      </span>
      <span className="shrink-0 text-content-muted">
        <Chevron />
      </span>
    </Link>
  )
}
