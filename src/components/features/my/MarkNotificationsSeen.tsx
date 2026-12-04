'use client'

import { useEffect, useRef } from 'react'
import { markNotificationsSeenAction } from '@/lib/actions/notifications'

/** 알림 목록이 화면에 뜨면 한 번 「다 봤다」를 기록한다. 그리는 것은 없다 */
export default function MarkNotificationsSeen() {
  const sent = useRef(false)
  useEffect(() => {
    if (sent.current) return
    sent.current = true
    markNotificationsSeenAction().catch(() => {
      /* 기록이 실패해도 목록은 그대로 보인다 — 점은 다음에 열 때 꺼진다 */
    })
  }, [])
  return null
}
