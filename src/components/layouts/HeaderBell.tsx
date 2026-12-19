import { Suspense } from 'react'
import Link from 'next/link'
import { TOUCH_MIN } from '@/lib/spacing'
import { prisma } from '@/lib/prisma'
import { hasUnreadReactions } from '@/lib/queries/notifications'

/**
 * 머리줄의 종 — 로그인한 사람에게만. 누르면 알림 목록(`/my/notifications`).
 *
 * 🔴 숫자를 쓰지 않는다. 새 반응이 하나라도 있으면 점 하나다(가짜 활동 지표 · 붉은 알림 도트 남발 금지).
 *    점은 경고색이 아니라 브랜드 면색(`--brand` · 비텍스트 3:1 이상)에 카드색 테두리를 두른다.
 * 🔴 점은 따로 늦게 그린다(Suspense). 머리줄은 모든 화면에 있다 — 점 조회가 화면을 기다리게 하지 않는다.
 * 🔴 점 조회가 실패해도 화면은 그대로 둔다. 점이 안 뜨는 쪽이 화면 전체가 깨지는 쪽보다 낫다.
 */
export default function HeaderBell({ userId }: { userId: string }) {
  return (
    <Link
      href="/my/notifications"
      className={`relative inline-flex ${TOUCH_MIN} min-w-[52px] items-center justify-center rounded-lg text-content-primary no-underline transition duration-150 hover:bg-surface-soft active:scale-[0.98]`}
    >
      {/* 🔴 aria-label 을 쓰지 않는다 — 라벨이 안쪽 글자를 덮어 점의 "새 소식 있음" 이 읽히지 않는다 */}
      <span className="sr-only">알림</span>
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        className="h-7 w-7"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6.2 16.8V11a5.8 5.8 0 0 1 11.6 0v5.8l1.6 1.8H4.6z" />
        <path d="M10 20.6a2.2 2.2 0 0 0 4 0" />
      </svg>
      <Suspense fallback={null}>
        <UnreadDot userId={userId} />
      </Suspense>
    </Link>
  )
}

async function UnreadDot({ userId }: { userId: string }) {
  let unread = false
  try {
    unread = await hasUnreadReactions(prisma, userId)
  } catch (error) {
    // 🔴 어느 계정인지 남기지 않는다
    console.error('[header-bell] unread lookup failed:', (error as Error).message)
  }
  if (!unread) return null
  return (
    <span className="absolute right-2.5 top-2.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface-card">
      <span className="sr-only">새 소식 있음</span>
    </span>
  )
}
