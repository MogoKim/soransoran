import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '@/lib/utils'

export type QuietBoxVariant = 'flag' | 'media' | 'notice' | 'empty' | 'confirm'

/**
 * 🔴 confirm 만 옅은 주황 면이다 — 되돌릴 수 없는 일의 확인 폼(삭제 · 신고)을 여느 안내와 가른다.
 *    그 밖에 옅은 주황을 쓰면 「켜진 상태」와 섞인다.
 */
const VARIANT_CLASS: Record<QuietBoxVariant, string> = {
  flag: 'bg-surface-page',
  media: 'flex items-center gap-3.5 bg-surface-page',
  notice: 'bg-surface-page text-sm text-content-secondary',
  empty: 'bg-surface-page px-5 py-10 text-center',
  confirm: 'bg-surface-soft',
}

type QuietBoxProps = ComponentPropsWithoutRef<'div'> & {
  /**
   * flag     따로 뽑아 보이는 것(많이 공감한 댓글)
   * media    그림 + 글 한 묶음
   * notice   한두 줄 안내
   * empty    빈 상태 — 안에 제목 · 한 줄 · `Button` 을 조립한다
   * confirm  되돌릴 수 없는 일의 확인
   */
  variant: QuietBoxVariant
}

/** 따로 떼어 보일 묶음 — 테두리 없이 조용한 면 하나로 가른다. `className` 은 바깥 여백 보정용이다. */
export function QuietBox({ variant, className, ...div }: QuietBoxProps) {
  return <div {...div} className={cn(className, 'rounded-lg p-4', VARIANT_CLASS[variant])} />
}
