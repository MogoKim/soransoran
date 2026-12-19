/*
 * 서비스워커 — 웹 푸시(알림 2단계)만 한다. 캐시 · 오프라인 0.
 *
 * 🔴 fetch 를 가로채지 않는다. 화면 · 데이터는 지금처럼 네트워크에서만 온다.
 * 🔴 내용은 서버(src/lib/push.ts reactionPushPayload)가 정한다 — 「새 댓글 N개」뿐 · 글 제목 · 댓글 본문 0.
 * 🔴 tag 하나(soran-reactions) — 새 알림이 오면 앞 알림을 갈아 끼운다(알림 서랍에 쌓이지 않는다).
 * 🔴 누르면 같은 사이트 주소로만 간다. 열린 창이 있으면 그 창을 앞으로 가져와 옮긴다.
 */
const TAG = 'soran-reactions'
const ICON = '/brand/icon-192.png'
const FALLBACK_HREF = '/my/notifications'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function sameOriginPath(value) {
  try {
    const url = new URL(typeof value === 'string' ? value : FALLBACK_HREF, self.location.origin)
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : FALLBACK_HREF
  } catch {
    return FALLBACK_HREF
  }
}

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = typeof data.title === 'string' && data.title ? data.title : ' '
  const body = typeof data.body === 'string' ? data.body : ''
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: ICON,
      tag: TAG,
      renotify: true,
      data: { href: sameOriginPath(data.href) },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const href = sameOriginPath(event.notification.data && event.notification.data.href)
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (!open) return self.clients.openWindow(href)
      return open.focus().then((focused) => {
        const target = focused || open
        return 'navigate' in target ? target.navigate(href).catch(() => self.clients.openWindow(href)) : self.clients.openWindow(href)
      })
    }),
  )
})
