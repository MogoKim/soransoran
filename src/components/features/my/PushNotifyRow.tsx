'use client'

import { useEffect, useState, useTransition } from 'react'
import { TOUCH_MIN } from '@/lib/spacing'

type Feedback = { tone: 'ok' | 'error'; text: string } | null
/** checking = 아직 브라우저를 못 봤다 · ios-home = iPhone 인데 홈 화면 앱이 아니다 · none = 푸시를 못 받는 브라우저 */
type Support = 'checking' | 'ready' | 'ios-home' | 'none'

const LABEL_ID = 'push-notify-label'
const SUBSCRIBE_URL = '/api/push/subscribe'

/** VAPID 공개 키(base64url) → 구독에 넘기는 바이트 */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function isIos(): boolean {
  const ua = navigator.userAgent
  // iPadOS 13+ 는 데스크톱 Safari 로 자기를 소개한다 — 터치 지점 수로 가른다
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
}

function isStandalone(): boolean {
  const legacy = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return legacy || window.matchMedia('(display-mode: standalone)').matches
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/')
  return registration ? registration.pushManager.getSubscription() : null
}

/**
 * 마이 허브의 「댓글 알림 받기」 한 줄 — 켜면 이 기기에 웹 푸시를 구독하고, 끄면 구독을 지운다.
 *
 * 🔴 구성(VAPID env 둘)이 없으면 이 줄 자체가 나오지 않는다 — 내 정보 화면(page.tsx)이 공개 키가 있을 때만 그린다.
 * 🔴 iPhone 은 홈 화면에 추가한 앱 안에서만 웹 푸시를 받는다(iOS 16.4+). 그 밖이면 스위치 대신 안내 한 줄.
 *    푸시를 아예 못 받는 브라우저면 줄을 숨긴다 — 눌러도 아무 일이 없는 스위치를 세우지 않는다.
 * 🔴 스위치 모양 · 색은 「광고성 정보 받기」 줄(MarketingConsentRow)과 같다 — 켜진 면은 `--brand-strong`,
 *    상태는 색만이 아니라 「받음 / 안 받음」 글자로도 알린다.
 * 🔴 끄면 서버 행을 먼저 지우고 기기 구독도 푼다(개인정보처리방침 「끄면 즉시 삭제」).
 */
export default function PushNotifyRow({ publicKey }: { publicKey: string }) {
  const [support, setSupport] = useState<Support>('checking')
  const [on, setOn] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    let alive = true
    const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
    if (isIos() && !isStandalone()) {
      setSupport('ios-home')
      return
    }
    if (!capable) {
      setSupport('none')
      return
    }
    currentSubscription()
      .then((subscription) => {
        if (!alive) return
        setOn(subscription !== null && Notification.permission === 'granted')
        setSupport('ready')
      })
      .catch(() => {
        if (alive) setSupport('ready')
      })
    return () => {
      alive = false
    }
  }, [])

  async function turnOn(): Promise<Feedback> {
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      return { tone: 'error', text: '브라우저에서 알림을 허용해야 받을 수 있어요.' }
    }
    await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    const registration = await navigator.serviceWorker.ready
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }))
    const response = await fetch(SUBSCRIBE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...subscription.toJSON(), userAgent: navigator.userAgent }),
    })
    if (!response.ok) {
      await subscription.unsubscribe().catch(() => false)
      return { tone: 'error', text: '알림을 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.' }
    }
    setOn(true)
    return { tone: 'ok', text: '이 기기에서 댓글 알림을 받아요.' }
  }

  async function turnOff(): Promise<Feedback> {
    const subscription = await currentSubscription()
    if (subscription) {
      const response = await fetch(SUBSCRIBE_URL, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      })
      await subscription.unsubscribe().catch(() => false)
      if (!response.ok) {
        setOn(false)
        return { tone: 'error', text: '이 기기의 알림은 껐지만 저장된 정보를 지우지 못했어요. 잠시 뒤 다시 켰다 꺼 주세요.' }
      }
    }
    setOn(false)
    return { tone: 'ok', text: '이 기기에서 댓글 알림을 껐어요.' }
  }

  function onToggle() {
    setFeedback(null)
    startTransition(async () => {
      try {
        setFeedback(on ? await turnOff() : await turnOn())
      } catch {
        setFeedback({ tone: 'error', text: '알림 설정 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.' })
      }
    })
  }

  if (support === 'none') return null

  if (support === 'ios-home') {
    return (
      <li>
        <div className="flex min-h-[56px] flex-col justify-center gap-1 py-2">
          <span className="break-keep text-content-primary">댓글 알림 받기</span>
          <span className="break-keep text-sm text-content-muted">홈 화면에 추가한 뒤 켤 수 있어요</span>
        </div>
      </li>
    )
  }

  return (
    <li>
      <div className="flex min-h-[56px] items-center gap-3 py-1">
        <span id={LABEL_ID} className="break-keep text-content-primary">
          댓글 알림 받기
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={LABEL_ID}
          disabled={pending || support === 'checking'}
          onClick={onToggle}
          className={`ml-auto inline-flex ${TOUCH_MIN} shrink-0 items-center gap-2 disabled:opacity-60`}
        >
          <span className="whitespace-nowrap text-sm text-content-muted">{on ? '받음' : '안 받음'}</span>
          <span
            aria-hidden
            className={`relative inline-block h-8 w-[52px] shrink-0 rounded-full border transition-colors duration-150 ${
              on ? 'border-transparent bg-brand-strong' : 'border-interactive bg-surface-page'
            }`}
          >
            <span
              className={`absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full bg-surface-card shadow-sm transition-[left] duration-150 ${
                on ? 'left-[23px]' : 'left-[3px]'
              }`}
            />
          </span>
        </button>
      </div>
      {feedback ? (
        <p
          role="status"
          className={
            feedback.tone === 'ok'
              ? 'm-0 pb-3 text-sm text-content-muted'
              : 'm-0 pb-3 text-sm font-bold text-state-danger'
          }
        >
          {feedback.text}
        </p>
      ) : null}
    </li>
  )
}
