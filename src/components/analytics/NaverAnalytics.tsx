'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'

/**
 * 네이버 애널리틱스 — 네이버 검색에서 들어온 방문을 네이버 쪽 화면에서 본다.
 *
 * 🔴 운영 도메인에서만 · 운영 콘솔(/admin) 밖에서만 보낸다. GoogleAnalytics.tsx 와 같은 조건이다.
 *    그 파일은 건드리지 않는 것이 약속이라(src/lib/analytics/track.ts) 조건을 여기 한 번 더 적는다 —
 *    한쪽 조건을 바꾸면 다른 쪽도 같이 본다.
 * 🔴 이 태그를 붙이면 개인정보처리방침 5항 · 9항에 네이버 애널리틱스가 적혀 있어야 한다.
 *    지울 때는 방침의 그 줄도 같이 지운다.
 *
 * 네이버가 주는 스니펫은 `wcs_add["wa"]` 를 채우고 `wcs_do()` 를 한 번 부른다.
 * 여기는 화면 전환이 새로고침 없이 일어나므로 경로가 바뀔 때마다 `wcs_do()` 를 다시 부른다.
 */
const NAVER_ANALYTICS_ID = '940585f57bd9c8'
const NAVER_ANALYTICS_SRC = 'https://wcs.pstatic.net/wcslog.js'
const TRACKED_HOSTS = new Set(['soransoran.com', 'www.soransoran.com'])

declare global {
  interface Window {
    wcs_add?: Record<string, string>
    wcs?: object
    wcs_do?: () => void
    __soranNaverAnalyticsRequested?: boolean
  }
}

function shouldTrack() {
  return typeof window !== 'undefined' && TRACKED_HOSTS.has(window.location.hostname)
}

function sendPageView() {
  if (window.wcs && window.wcs_do) window.wcs_do()
}

export default function NaverAnalytics() {
  const pathname = usePathname()

  useEffect(() => {
    if (pathname.startsWith('/admin')) return
    if (!shouldTrack()) return

    window.wcs_add = { ...window.wcs_add, wa: NAVER_ANALYTICS_ID }

    // 이미 받아 둔 뒤의 화면 전환 — 바로 보낸다
    if (window.__soranNaverAnalyticsRequested) {
      sendPageView()
      return
    }

    // 첫 화면 — 스크립트를 받은 뒤 한 번 보낸다. 받는 중에 경로가 바뀌어도 그때의 주소로 한 번만 나간다
    window.__soranNaverAnalyticsRequested = true
    const script = document.createElement('script')
    script.async = true
    script.src = NAVER_ANALYTICS_SRC
    script.onload = sendPageView
    document.head.appendChild(script)
  }, [pathname])

  return null
}
