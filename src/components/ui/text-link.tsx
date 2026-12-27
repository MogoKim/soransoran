import Link from 'next/link'
import type { ComponentPropsWithoutRef } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

/** 링크는 색만으로 가르지 않는다 — 밑줄이 항상 같이 간다. 크기는 둘레 글자를 물려받는다. */
const BASE_CLASS = 'text-link underline underline-offset-2'

type TextLinkProps = Omit<ComponentPropsWithoutRef<typeof Link>, 'className'> & {
  /**
   * inline      문장 속. 52px 예외다 — inline 요소에는 min-height 가 먹지 않는다(정본 §13-4)
   * standalone  혼자 서는 링크. 누르는 높이 52px 을 갖는다
   */
  variant?: 'inline' | 'standalone'
  /** 바깥 여백 보정용 */
  className?: string
}

/** 문장 속 · 안내 속 링크. 목록 꼬리의 「더 보기」는 이것이 아니라 `NavRow` 다. */
export function TextLink({ variant = 'inline', className, ...link }: TextLinkProps) {
  return (
    <Link
      {...link}
      className={cn(className, BASE_CLASS, variant === 'standalone' && `inline-flex items-center ${TOUCH_MIN}`)}
    />
  )
}
