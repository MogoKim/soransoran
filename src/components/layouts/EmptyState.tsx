import { Button } from '@/components/ui/button'
import { QuietBox } from '@/components/ui/quiet-box'

/**
 * 목록이 비었을 때 — 제목 · 한 줄 · (쓸 수 있는 곳이면) 글쓰기 버튼.
 *
 * 톤 정본 (soransoran-brand-design-spec.md §10)
 *   - "아직 아무도 없어요" 처럼 쓸쓸함을 강조하지 않는다
 *   - 접속자 수 / 게시글 수 / 실시간 배지를 넣지 않는다 (활발한 척 금지)
 *   - 짧게 써도 된다는 신호를 준다
 */
type EmptyStateProps = {
  title: string
  body?: string
  ctaLabel?: string
  ctaHref?: string
}

export default function EmptyState({ title, body, ctaLabel, ctaHref }: EmptyStateProps) {
  return (
    <QuietBox variant="empty" className="mt-3.5">
      <p className="break-keep font-bold text-content-primary">{title}</p>
      {body ? <p className="mt-1 break-keep text-sm text-content-muted">{body}</p> : null}
      {ctaLabel && ctaHref ? (
        <Button variant="primary" href={ctaHref} className="mt-5">
          {ctaLabel}
        </Button>
      ) : null}
    </QuietBox>
  )
}
