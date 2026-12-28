import Link from 'next/link'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'
import { TITLE_ROW } from '@/lib/typography'
import { cn } from '@/lib/utils'

/** 목록 — 테두리 카드가 아니라 행 **사이** 선으로 읽힌다. 선은 목록이 긋고 행은 모른다. */
export const List = forwardRef<HTMLUListElement, ComponentPropsWithoutRef<'ul'>>(function List({ className, ...ul }, ref) {
  return <ul ref={ref} {...ul} className={cn(className, 'm-0 list-none divide-y divide-subtle p-0')} />
})

type ListRowProps = Omit<ComponentPropsWithoutRef<typeof Link>, 'className' | 'title' | 'children'> & {
  title: string
  /** 게시판 · 내 글은 h2, 매거진은 span 을 유지한다(정본 §12-14) */
  titleAs?: 'h2' | 'h3' | 'span'
  /** 보통 `MetaLine`. 숫자 계산은 호출부가 한다 — 이 부품은 받은 것을 그리기만 한다 */
  meta?: ReactNode
  excerpt?: string
  /** 오른쪽 그림 — 호출부는 `next/image` 를 `fill` 로 넘긴다. 틀(4:3 · 모서리)은 행이 정해 그림 비율이 줄 수에 흔들리지 않는다 */
  thumb?: ReactNode
  /** 메타 위 한 줄 — 매거진 연결 이유 · 슬롯 라벨 */
  note?: ReactNode
  /** 바깥 여백 보정용 — `<li>` 에 붙는다 */
  className?: string
}

/**
 * 목록 한 줄 — 글 · 매거진 · 내 글이 전부 이 한 벌이다. 순번 · 배지 · 아이콘이 없다.
 *
 * 🔴 hover 는 면을 만들지 않고 제목만 반응한다 — 가리킬 때만 생기는 네모가 글보다 먼저 읽힌다(정본 §7-A).
 * 나머지 속성(`ref` · `onClick` · `data-*`)은 링크로 그대로 간다 — 노출 · 클릭 계측이 여기 붙는다.
 */
export const ListRow = forwardRef<HTMLAnchorElement, ListRowProps>(function ListRow(
  { title, titleAs: Title = 'span', meta, excerpt, thumb, note, className, ...link },
  ref,
) {
  return (
    <li className={className}>
      <Link ref={ref} {...link} className={`group flex items-start gap-3.5 ${TOUCH_MIN} py-[18px] no-underline`}>
        <div className="min-w-0 flex-1">
          <Title
            className={
              `line-clamp-2 break-keep ${TITLE_ROW} text-content-primary ` +
              'transition-colors duration-150 group-hover:text-brand-strong group-active:text-brand-strong'
            }
          >
            {title}
          </Title>
          {excerpt ? (
            <p className="mt-1 line-clamp-1 break-keep text-xs text-content-secondary">{excerpt}</p>
          ) : null}
          {note ? <div className="mt-1.5 break-keep text-meta text-content-muted">{note}</div> : null}
          {meta ? <div className="mt-1.5">{meta}</div> : null}
        </div>
        {thumb ? (
          <div className="relative aspect-[4/3] w-28 shrink-0 overflow-hidden rounded-lg bg-surface-page sm:w-40">{thumb}</div>
        ) : null}
      </Link>
    </li>
  )
})
