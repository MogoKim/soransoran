import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import { cn } from '@/lib/utils'

const ROW_CLASS = `flex items-center gap-3 ${TOUCH_MIN} text-sm text-content-primary`

type ChoiceCheckProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'className'> & {
  label: ReactNode
  /** 바깥 여백 보정용 — 줄(`<label>`)에 붙는다 */
  className?: string
}

/**
 * 체크 한 줄 — 진짜 checkbox 를 `<label>` 로 감싸 줄 전체가 누르는 자리다.
 *
 * 🔴 「보기」 같은 링크는 이 부품 **밖에** 둔다. 안에 두면 약관을 읽으려고 누른 것이 동의를 켜고 끈다.
 */
export const ChoiceCheck = forwardRef<HTMLInputElement, ChoiceCheckProps>(function ChoiceCheck(
  { label, className, ...input },
  ref,
) {
  return (
    <label className={cn(className, ROW_CLASS, 'cursor-pointer')}>
      <input ref={ref} {...input} type="checkbox" className="h-6 w-6 shrink-0 accent-brand-strong" />
      <span className="min-w-0 flex-1 break-keep">{label}</span>
    </label>
  )
})

type ChoiceSwitchProps = Omit<
  ComponentPropsWithoutRef<'button'>,
  'id' | 'type' | 'role' | 'children' | 'className' | 'onChange' | 'aria-checked' | 'aria-labelledby'
> & {
  /** 라벨과 스위치를 잇는 이름의 뿌리. 훅(useId)을 쓰지 않으려고 받는다 */
  id: string
  label: string
  checked: boolean
  /** 다음 값을 넘긴다 */
  onChange?: (next: boolean) => void
  /** 스위치 옆 글자. 색과 손잡이 위치만으로 상태를 알리지 않는다 */
  stateText?: { on: string; off: string }
  /** 바깥 여백 보정용 */
  className?: string
}

/** 스위치 한 줄 — 누르면 바로 바뀌는 설정. 켜진 면은 CTA 주황이 아니라 `brand-strong` 이다(누르라는 뜻이 아니라 상태). */
export function ChoiceSwitch({
  id,
  label,
  checked,
  onChange,
  onClick,
  stateText = { on: '받음', off: '안 받음' },
  className,
  ...button
}: ChoiceSwitchProps) {
  const labelId = `${id}-label`
  return (
    <div className={cn(className, ROW_CLASS)}>
      <span id={labelId} className="break-keep">
        {label}
      </span>
      <button
        {...button}
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        onClick={onChange ? (event) => { onClick?.(event); onChange(!checked) } : onClick}
        className={`ml-auto inline-flex shrink-0 items-center gap-2 ${TOUCH_MIN} disabled:opacity-60`}
      >
        <span className="whitespace-nowrap text-content-muted">{checked ? stateText.on : stateText.off}</span>
        <span
          aria-hidden
          className={cn(
            'relative inline-block h-8 w-[52px] shrink-0 rounded-full border transition-colors duration-150',
            checked ? 'border-transparent bg-brand-strong' : 'border-interactive bg-surface-page',
          )}
        >
          <span
            className={cn(
              'absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full bg-surface-card shadow-sm transition-[left] duration-150',
              checked ? 'left-[23px]' : 'left-[3px]',
            )}
          />
        </span>
      </button>
    </div>
  )
}
