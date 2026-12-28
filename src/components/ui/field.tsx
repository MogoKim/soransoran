import Link from 'next/link'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { Chevron } from '@/components/ui/chevron'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

/**
 * 🔴 실제 입력칸의 경계는 `border-interactive` 다(흰색 위 3.72:1). 옅은 선(1.31:1)이면 칸이 안 보인다.
 * 초점은 여기서 정하지 않는다 — `globals.css` 의 `:focus-visible` 테두리를 그대로 탄다(outline-none 금지).
 * 막힌 칸은 `aria-invalid` 하나로 말한다 — 빨간 선은 그 값을 따라오고, 화면이 색을 따로 정하지 않는다.
 * 52px 을 `TOUCH_MIN` 으로 쓰지 않는 이유는 그 상수의 주석에 있다(누르는 것이 아니라 쓰는 곳).
 */
const INPUT_CLASS =
  'min-h-[52px] w-full border-interactive text-content-primary placeholder:text-content-muted aria-[invalid=true]:border-state-danger'
const BOX_CLASS = `${INPUT_CLASS} rounded-lg border bg-surface-card px-4 text-sm`
/** 글쓰기 제목 — 쓰는 동안에도 글 상세의 제목처럼 크고 굵다. 안내 글자만 보통 굵기다. */
const UNDERLINE_CLASS = `${INPUT_CLASS} rounded-none border-b bg-transparent text-lg font-bold placeholder:font-normal`

type FieldProps = {
  label?: string
  /** 안에 든 입력의 id. 오류 · 도움말의 id 는 `{htmlFor}-error` · `{htmlFor}-hint` 가 된다 — 입력의 `aria-describedby` 에 잇는다 */
  htmlFor?: string
  error?: string
  hint?: string
  children: ReactNode
  /** 바깥 여백 보정용 */
  className?: string
}

/** 라벨 · 입력 · 도움말 · 오류의 틀. 라벨과 오류는 `text-sm` 이다 — 더 작으면 「작게」에서 15px 이 된다(정본 §12-4). */
export function Field({ label, htmlFor, error, hint, children, className }: FieldProps) {
  return (
    <div className={className}>
      {label ? (
        <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-semibold text-content-secondary">
          {label}
        </label>
      ) : null}
      {children}
      {hint ? (
        <p id={htmlFor ? `${htmlFor}-hint` : undefined} className="mt-1.5 break-keep text-sm text-content-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p
          id={htmlFor ? `${htmlFor}-error` : undefined}
          role="alert"
          className="mt-1.5 break-keep text-sm text-state-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  )
}

type FieldInputProps = ComponentPropsWithoutRef<'input'> & {
  /** underline = 아래 선만(글쓰기 제목) */
  variant?: 'box' | 'underline'
}

/** 아래 셋의 `className` 은 전부 바깥 여백 보정용이다. */
export const FieldInput = forwardRef<HTMLInputElement, FieldInputProps>(function FieldInput(
  { variant = 'box', className, ...input },
  ref,
) {
  return <input ref={ref} {...input} className={cn(className, variant === 'underline' ? UNDERLINE_CLASS : BOX_CLASS)} />
})

export const FieldTextarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'>>(
  function FieldTextarea({ className, ...textarea }, ref) {
    return <textarea ref={ref} {...textarea} className={cn(className, BOX_CLASS, 'resize-none py-3.5 leading-[1.7]')} />
  },
)

/** 브라우저 기본 화살표는 칸 끝에 붙어 다른 꺾쇠와 어긋난다 — 우리 꺾쇠를 얹는다. 아직 안 고른 값(`''`)은 안내 글자처럼 흐리다. */
export const FieldSelect = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<'select'>>(
  function FieldSelect({ className, ...select }, ref) {
    return (
      <span className={cn(className, 'relative block')}>
        <select
          ref={ref}
          {...select}
          className={cn(BOX_CLASS, 'appearance-none pr-11', select.value === '' && 'text-content-muted')}
        />
        <span aria-hidden className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-content-muted">
          <Chevron />
        </span>
      </span>
    )
  },
)

const PROMPT_CLASS =
  `flex w-full items-center gap-2.5 ${TOUCH_MIN} rounded-lg border border-subtle bg-surface-card px-4 ` +
  'text-left text-sm text-content-muted no-underline'

type FieldPromptProps =
  | ({ href: string } & Omit<ComponentPropsWithoutRef<typeof Link>, 'href'>)
  | ({ href?: undefined } & ComponentPropsWithoutRef<'button'>)

/** 「댓글을 남겨 보세요」 — 입력칸처럼 생겼지만 누르는 것이다. 그래서 옅은 선이고 52px 은 `TOUCH_MIN` 이다. */
export function FieldPrompt(props: FieldPromptProps) {
  if (props.href !== undefined) {
    const { className, ...link } = props
    return <Link {...link} className={cn(className, PROMPT_CLASS)} />
  }
  const { className, type = 'button', ...button } = props
  return <button {...button} type={type} className={cn(className, PROMPT_CLASS)} />
}
