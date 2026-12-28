import type { ReactNode } from 'react'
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
  /** 제목 줄 오른쪽 끝의 조작(`Button text`) — 이 구역을 보는 방식을 고른다. 좁으면 다음 줄 오른쪽으로 내려간다 */
  action?: ReactNode
  /** `<h2>` 의 id — 앵커 · aria-labelledby 용 */
  id?: string
  /** 바깥 여백 보정용 */
  className?: string
}

/** 구역 제목 — 화면 어디서나 `<h2>` 하나, 같은 크기 · 같은 굵기. 색 타일 · 아이콘을 붙이지 않는다. */
export function SectionHeader({ title, count, sub, more, action, id, className }: SectionHeaderProps) {
  return (
    <div className={cn(className, 'flex items-center justify-between gap-x-3', action && 'flex-wrap')}>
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
      {/* 끝 버튼의 글자가 본문 오른쪽 선에 맞도록 버튼 안 여백(8px)만큼 뺀다 */}
      {action ? <div className="-mr-2 ml-auto flex items-center gap-x-1">{action}</div> : null}
    </div>
  )
}
