import Link from 'next/link'
import { Chevron } from '@/components/ui/chevron'
import { TOUCH_MIN } from '@/lib/spacing'
import { TITLE_SECTION } from '@/lib/typography'
import { cn } from '@/lib/utils'

type SectionHeaderProps = {
  title: string
  /** 제목 옆 개수. 0 을 보일지는 호출부가 정한다 — 숨기려면 넘기지 않는다 */
  count?: number
  sub?: string
  /** 목록이 한 화면보다 길 때만. 짧은 목록은 꼬리에 `NavRow` 를 둔다 */
  more?: { href: string; label: string }
  /** `<h2>` 의 id — 앵커 · aria-labelledby 용 */
  id?: string
  /** 바깥 여백 보정용 */
  className?: string
}

/** 구역 제목 — 화면 어디서나 `<h2>` 하나, 같은 크기 · 같은 굵기. 색 타일 · 아이콘을 붙이지 않는다. */
export function SectionHeader({ title, count, sub, more, id, className }: SectionHeaderProps) {
  return (
    <div className={cn(className, 'flex items-center justify-between gap-3')}>
      <div className="min-w-0">
        <h2 id={id} className={`break-keep text-base ${TITLE_SECTION} text-content-primary`}>
          {title}
          {count !== undefined ? (
            <span className="ml-1.5 text-meta font-normal text-content-muted">{count}</span>
          ) : null}
        </h2>
        {sub ? <p className="mt-0.5 break-keep text-meta text-content-muted">{sub}</p> : null}
      </div>
      {more ? (
        <Link
          href={more.href}
          className={`inline-flex shrink-0 items-center gap-0.5 ${TOUCH_MIN} text-sm text-content-muted no-underline`}
        >
          {more.label}
          <Chevron />
        </Link>
      ) : null}
    </div>
  )
}
