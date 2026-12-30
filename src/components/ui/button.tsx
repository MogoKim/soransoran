import Link from 'next/link'
import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

export type ButtonVariant = 'primary' | 'quiet' | 'selected' | 'danger' | 'text'

/** 켜진 상태의 옷 — Chip 의 selectable 도 이것을 쓴다. 켜짐이 두 가지 색으로 갈리지 않게 한 곳에 둔다. */
export const SELECTED_FACE = 'bg-surface-soft font-bold text-brand-strong'

/**
 * 갈래별 옷.
 *
 * 🔴 primary 의 흰 글씨는 크기와 한 몸이다 — 주황 면 위 3.53:1 이라 text-lg + font-bold 일 때만 통과한다.
 *    `check:contrast` 가 이 맵의 primary · danger · text 를 직접 읽는다. 키 이름과 문자열 모양을 유지한다.
 * 🔴 danger 는 면을 채우지 않는다 — 주황 대표 버튼과 색만으로는 갈리지 않는다.
 * text 는 조용한 행동(댓글 아래 · 댓글 정렬 · 글 아래 공유와 더보기)이다. 면 · 테두리 없이 글자색만 반응하고,
 *    켜짐(aria-pressed)은 글자색과 굵기로 보인다. 이동하는 글자는 TextLink 라 href 를 받지 않는다.
 */
const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'bg-cta text-lg font-bold text-cta-content',
  quiet: 'bg-surface-page text-sm font-semibold text-content-secondary',
  selected: `text-sm ${SELECTED_FACE}`,
  danger: 'border border-interactive text-sm font-bold text-state-danger',
  text: 'justify-start gap-1 px-2 text-sm font-semibold text-content-secondary',
}

const BASE_CLASS = `inline-flex items-center justify-center gap-2 ${TOUCH_MIN} rounded-lg px-5 transition duration-150`

/** 못 누를 때는 흐린 주황이 아니라 회색이다(ActionButton 과 같은 이유). 누름 반응은 enabled: 로 잠근다. */
const BUTTON_STATE =
  'enabled:hover:brightness-95 enabled:active:scale-95 ' +
  'disabled:border-subtle disabled:bg-surface-page disabled:text-content-muted'

/** text 의 반응 — 목록 제목 hover 와 같은 문법이다(면 변화 없음). */
const TEXT_STATE =
  'enabled:hover:text-brand-strong enabled:active:text-brand-strong aria-pressed:font-bold aria-pressed:text-brand-strong disabled:text-content-muted'

/** 링크에는 :enabled 가 걸리지 않는다 — 같은 반응을 접두 없이 준다. */
const LINK_STATE = 'no-underline hover:brightness-95 active:scale-95'

type Shape = {
  variant: ButtonVariant
  /** 가로로 꽉 채운다 */
  block?: boolean
  /** 바깥 여백 보정용(mt-* 등). 면 · 색 · 크기는 variant 가 정하고, 넘겨도 덮이지 않는다. */
  className?: string
}

type ButtonProps =
  | (Shape & { href: string; variant: Exclude<ButtonVariant, 'text'> } & Omit<ComponentPropsWithoutRef<typeof Link>, 'href' | 'className'>)
  | (Shape & { href?: undefined } & Omit<ComponentPropsWithoutRef<'button'>, 'className'>)

/**
 * 누르는 것 — `href` 가 있으면 링크, 없으면 `<button type="button">`. 어느 쪽이든 같은 모양이다.
 *
 * 폼 제출은 여기가 아니라 `ActionButton` 이다(제출 중 표시를 그쪽이 진다).
 * `ref` 는 `<button>` 쪽에만 간다 — 닫은 뒤 포커스를 이 버튼으로 돌려놓는 화면이 쓴다.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
  if (props.href !== undefined) {
    const { variant, block, className, ...link } = props
    // 메일 주소는 라우터에 맡기지 않는다 — next/link 로 열면 메일 앱이 뜬 뒤 화면 이동이 멎는다
    const Anchor = link.href.startsWith('mailto:') ? ('a' as unknown as typeof Link) : Link
    return <Anchor {...link} className={cn(className, BASE_CLASS, LINK_STATE, VARIANT_CLASS[variant], block && 'flex w-full')} />
  }
  const { variant, block, className, type = 'button', ...button } = props
  return (
    <button
      ref={ref}
      {...button}
      type={type}
      className={cn(className, BASE_CLASS, variant === 'text' ? TEXT_STATE : BUTTON_STATE, VARIANT_CLASS[variant], block && 'flex w-full')}
    />
  )
})
