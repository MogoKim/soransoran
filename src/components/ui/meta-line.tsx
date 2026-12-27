import { Fragment, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

type MetaLineProps = {
  /** 빈 조각(false · null · undefined · '')은 뺀다. 숫자 0 은 그대로 보인다 — 0 을 뺄지는 호출부가 정한다 */
  items: ReadonlyArray<ReactNode>
  /** 첫 조각을 한 단 진하게 — 글쓴이 이름 자리 */
  lead?: boolean
  /** 바깥 여백 보정용 */
  className?: string
}

const isShown = (item: ReactNode) => item !== null && item !== undefined && item !== '' && typeof item !== 'boolean'

/** 「30대 · 댓글 17 · 조회 357 · 12월 9일」 — 작은 정보는 아이콘 · 배지 없이 글자 한 줄이다. */
export function MetaLine({ items, lead = false, className }: MetaLineProps) {
  return (
    <p className={cn(className, 'break-keep text-meta text-content-muted')}>
      {items.filter(isShown).map((item, i) => (
        <Fragment key={i}>
          {i > 0 ? (
            <>
              {' '}
              <span aria-hidden>·</span>{' '}
            </>
          ) : null}
          {lead && i === 0 ? <span className="font-semibold text-content-secondary">{item}</span> : item}
        </Fragment>
      ))}
    </p>
  )
}
