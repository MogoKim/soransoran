import Link from 'next/link'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { SELECTED_FACE } from '@/components/ui/button'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

const FACE_CLASS = 'inline-flex items-center rounded-sm bg-surface-page px-2.5 py-1 text-meta text-content-muted'

/** 누르는 칩은 보이는 면보다 누르는 자리가 크다 — 면은 작게 두고 바깥이 52px 을 진다. */
const HIT_CLASS = `inline-flex items-center ${TOUCH_MIN} no-underline`

type Common = {
  children: ReactNode
  /** 바깥 여백 보정용 */
  className?: string
}
type LinkRest = Omit<ComponentPropsWithoutRef<typeof Link>, 'href' | 'className' | 'children'>
type ButtonRest = Omit<ComponentPropsWithoutRef<'button'>, 'className' | 'children'>
type SpanRest = Omit<ComponentPropsWithoutRef<'span'>, 'className' | 'children'>

type ChipProps =
  | (Common & { variant?: 'static'; href?: undefined; selected?: undefined } & SpanRest)
  | (Common & { variant: 'link'; href: string; selected?: undefined } & LinkRest)
  /** 켜짐을 읽어 주는 속성은 호출부가 준다 — 링크면 `aria-current`, 버튼이면 `aria-pressed` */
  | (Common & { variant: 'selectable'; href: string; selected: boolean } & LinkRest)
  | (Common & { variant: 'selectable'; href?: undefined; selected: boolean } & ButtonRest)

/** 태그 · 작은 분류 · 고르는 칩. 더 고를 수 없는 칩(`disabled`)은 흐려질 뿐 자리를 지킨다. */
export function Chip(props: ChipProps) {
  if (props.variant === 'link' || props.variant === 'selectable') {
    const face = <span className={cn(FACE_CLASS, props.selected && SELECTED_FACE)}>{props.children}</span>
    if (props.href !== undefined) {
      const { variant: _variant, selected: _selected, className, children: _children, ...link } = props
      return (
        <Link {...link} className={cn(className, HIT_CLASS)}>
          {face}
        </Link>
      )
    }
    const { variant: _variant, selected: _selected, className, children: _children, type = 'button', ...button } = props
    return (
      <button {...button} type={type} className={cn(className, HIT_CLASS, 'disabled:opacity-40')}>
        {face}
      </button>
    )
  }
  const { variant: _variant, selected: _selected, className, ...span } = props
  return <span {...span} className={cn(className, FACE_CLASS)} />
}
