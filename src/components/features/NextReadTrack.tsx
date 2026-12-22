'use client'

/**
 * 이어읽기 한 줄의 클릭 계측 — 이 줄 하나만 클라이언트다.
 *
 * 🔴 목록(NextToRead)과 줄 안의 글(PostListItem)은 서버 컴포넌트로 남는다. 계측 때문에 목록 전체를
 *    클라이언트로 내리면 글 데이터가 통째로 브라우저까지 간다. 그래서 children 을 감싸 링크 클릭만 센다.
 * 🔴 계측이 이동을 막지 않는다 — preventDefault 없음 · trackEvent 는 gtag 가 없거나 던져도 삼킨다.
 */
import type { MouseEvent, ReactNode } from 'react'
import type { SoranEventMap } from '@/lib/analytics/events'
import { trackEvent } from '@/lib/analytics/track'

export default function NextReadTrack({
  hub,
  kind,
  className,
  children,
}: SoranEventMap['next_read_click'] & { className?: string; children: ReactNode }) {
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    // 링크를 누른 것만 센다 — 줄의 빈 자리를 누른 것은 이동이 아니다
    if (event.target instanceof Element && event.target.closest('a')) trackEvent('next_read_click', { hub, kind })
  }
  return (
    <div className={className} onClickCapture={onClickCapture}>
      {children}
    </div>
  )
}
