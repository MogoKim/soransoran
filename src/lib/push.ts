/**
 * 밖으로 보내는 알림 — 내용 · `web-push` 래퍼 · 웹 구독과 앱 기기의 입력 검사 · 저장. 앱으로 보내기는 src/lib/fcm.ts.
 *
 * 🔴 웹 푸시의 구성은 env 둘이다 — `NEXT_PUBLIC_PUSH_VAPID_PUBLIC`(브라우저가 구독할 때 필요) · `PUSH_VAPID_PRIVATE`.
 *    하나라도 비면 웹 발송 0 · 내 정보 화면의 구독 줄도 숨는다(죽은 게이트 아님). 앱 구성과 서로 기대지 않는다.
 *    웹 푸시를 끄는 길이 이것 하나다 — env 둘을 비우면 코드 되돌림 없이 웹 발송 0.
 * 🔴 VAPID subject 는 SITE.url 이다(새 env 0). 키 값 · endpoint 값을 로그에 남기지 않는다.
 * 🔴 푸시 내용에 글 제목 · 댓글 본문을 넣지 않는다 — 잠금 화면에 그대로 보인다. 「새 댓글 N개」만 보낸다.
 * 🔴 이 파일은 서버 전용이다(web-push 는 node 모듈). 브라우저 쪽은 PushNotifyRow 가 공개 키만 props 로 받는다.
 */
import type { PrismaClient } from '@prisma/client'
import { WebPushError, sendNotification } from 'web-push'
import { SITE } from '@/lib/brand'
import { BRAND_NAME } from '@/lib/brand-name'

type Env = Readonly<Record<string, string | undefined>>

/** VAPID 키 꼴 — base64url(공개 키 65바이트 ≈ 87자 · 비밀 키 32바이트 ≈ 43자) */
const VAPID_KEY_RE = /^[A-Za-z0-9_-]{40,128}$/

/** 쓸 수 있는 공개 키 — 구성이 다 있을 때만(비밀 키가 없으면 공개 키도 내보내지 않는다) */
export function pushPublicKey(env: Env = process.env): string | null {
  const publicKey = env.NEXT_PUBLIC_PUSH_VAPID_PUBLIC?.trim() ?? ''
  const privateKey = env.PUSH_VAPID_PRIVATE?.trim() ?? ''
  return VAPID_KEY_RE.test(publicKey) && VAPID_KEY_RE.test(privateKey) ? publicKey : null
}

export function isPushConfigured(env: Env = process.env): boolean {
  return pushPublicKey(env) !== null
}

/** 푸시를 받는 곳 — 구독 한 행 */
export type PushTarget = { endpoint: string; p256dh: string; auth: string }

/** 기기에 가는 내용. 서비스워커(public/sw.js)가 그대로 그린다 */
export type PushPayload = { title: string; body: string; href: string }

export type SendPushResult = { ok: true } | { gone: true } | { error: string }

export type SendPush = (target: PushTarget, payload: PushPayload) => Promise<SendPushResult>

/** 탭하면 가는 곳 — 알림 목록(열면 markNotificationsSeen 이 종의 점을 끈다) */
export const PUSH_HREF = '/my/notifications'

/** 푸시 서비스가 못 전한 알림을 들고 있는 시간 — 하루 지난 「새 댓글」은 늦은 소식이다 */
export const PUSH_TTL_SECONDS = 24 * 60 * 60

export function reactionPushPayload(count: number): PushPayload {
  return { title: BRAND_NAME, body: `새 댓글 ${count}개가 달렸어요`, href: PUSH_HREF }
}

/**
 * 한 기기에 보낸다. 410/404 = 구독이 사라졌다(gone · 부르는 쪽이 행을 지운다).
 * 🔴 실패 이유에 endpoint · 키를 싣지 않는다 — 상태 코드나 오류 이름만.
 */
export async function sendPush(target: PushTarget, payload: PushPayload, env: Env = process.env): Promise<SendPushResult> {
  const publicKey = pushPublicKey(env)
  const privateKey = env.PUSH_VAPID_PRIVATE?.trim()
  if (!publicKey || !privateKey) return { error: 'not-configured' }
  try {
    await sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      JSON.stringify(payload),
      { TTL: PUSH_TTL_SECONDS, vapidDetails: { subject: SITE.url, publicKey, privateKey } },
    )
    return { ok: true }
  } catch (error) {
    if (error instanceof WebPushError) {
      if (error.statusCode === 404 || error.statusCode === 410) return { gone: true }
      return { error: `status ${error.statusCode}` }
    }
    return { error: error instanceof Error ? error.name : 'unknown' }
  }
}

// ─────────── 구독 입력 · 저장 ───────────

/** endpoint 길이 상한 — 실제 푸시 서비스 주소는 수백 자다 */
const ENDPOINT_MAX = 2048
/** p256dh(65바이트 ≈ 87자) · auth(16바이트 ≈ 22자) — base64url. 넉넉히 받되 상한은 둔다 */
const KEY_RE = /^[A-Za-z0-9_-]+={0,2}$/
const P256DH_MAX = 256
const AUTH_MAX = 64
const USER_AGENT_MAX = 300

export type PushSubscriptionInput = PushTarget & { userAgent: string | null }

function httpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/** 브라우저가 보낸 구독(`PushSubscription.toJSON()` + userAgent)을 검사한다. 틀리면 null */
export function parsePushSubscriptionInput(body: unknown): PushSubscriptionInput | null {
  if (typeof body !== 'object' || body === null) return null
  const { endpoint, keys, userAgent } = body as { endpoint?: unknown; keys?: unknown; userAgent?: unknown }
  if (typeof endpoint !== 'string' || endpoint.length > ENDPOINT_MAX || !httpsUrl(endpoint)) return null
  if (typeof keys !== 'object' || keys === null) return null
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown }
  if (typeof p256dh !== 'string' || p256dh.length > P256DH_MAX || !KEY_RE.test(p256dh)) return null
  if (typeof auth !== 'string' || auth.length > AUTH_MAX || !KEY_RE.test(auth)) return null
  return {
    endpoint,
    p256dh,
    auth,
    userAgent: typeof userAgent === 'string' && userAgent.trim() ? userAgent.trim().slice(0, USER_AGENT_MAX) : null,
  }
}

/** 끄기 본문 `{ endpoint }` 검사 */
export function parsePushEndpoint(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const { endpoint } = body as { endpoint?: unknown }
  return typeof endpoint === 'string' && endpoint.length <= ENDPOINT_MAX && httpsUrl(endpoint) ? endpoint : null
}

type SubscriptionDb = Pick<PrismaClient, '$transaction' | 'pushSubscription' | 'user'>

/**
 * 구독 저장(endpoint 로 upsert).
 *  · 없으면 만든다 + `user.lastPushAt = now`(🟣 N-2 — 첫 푸시가 「30일치 N개」가 되지 않게)
 *  · 다른 회원 것이면 **소유자를 바꾼다**(🟣 N-6 · 가족 공유 기기) + 새 주인 `lastPushAt = now`
 *  · 내 것이면 키 · 기기 정보만 새로 적는다(실패 수는 0 으로)
 */
export async function upsertPushSubscription(
  db: SubscriptionDb,
  userId: string,
  input: PushSubscriptionInput,
  now: Date = new Date(),
): Promise<'created' | 'transferred' | 'refreshed'> {
  const keys = { p256dh: input.p256dh, auth: input.auth, userAgent: input.userAgent, failCount: 0 }
  const existing = await db.pushSubscription.findUnique({ where: { endpoint: input.endpoint }, select: { id: true, userId: true } })
  if (existing && existing.userId === userId) {
    await db.pushSubscription.update({ where: { id: existing.id }, data: keys })
    return 'refreshed'
  }
  await db.$transaction([
    existing
      ? db.pushSubscription.update({ where: { id: existing.id }, data: { ...keys, userId, createdAt: now, lastOkAt: null } })
      : db.pushSubscription.create({ data: { ...keys, userId, endpoint: input.endpoint, createdAt: now } }),
    db.user.update({ where: { id: userId }, data: { lastPushAt: now } }),
  ])
  return existing ? 'transferred' : 'created'
}

/** 끄기 — 본인 것만 지운다(남의 endpoint 를 보내도 0) */
export async function removePushSubscription(db: Pick<PrismaClient, 'pushSubscription'>, userId: string, endpoint: string): Promise<number> {
  const { count } = await db.pushSubscription.deleteMany({ where: { endpoint, userId } })
  return count
}

// ─────────── 앱 기기 입력 · 저장 ───────────

/** 등록 토큰 길이 상한 — Firebase 는 길이를 약속하지 않는다. 유일 색인 한 줄에 들어가는 만큼만 받는다 */
const APP_TOKEN_MAX = 2048
const APP_TOKEN_RE = /^[A-Za-z0-9_:-]{20,}$/
const APP_PLATFORMS = ['android', 'ios'] as const

export type AppPushDeviceInput = { token: string; platform: (typeof APP_PLATFORMS)[number] }

/** 해제 본문 `{ token }` 검사 */
export function parseAppPushToken(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const { token } = body as { token?: unknown }
  return typeof token === 'string' && token.length <= APP_TOKEN_MAX && APP_TOKEN_RE.test(token) ? token : null
}

/** 등록 본문 `{ token, platform }` 검사. 틀리면 null */
export function parseAppPushDeviceInput(body: unknown): AppPushDeviceInput | null {
  const token = parseAppPushToken(body)
  const platform = APP_PLATFORMS.find((p) => p === (body as { platform?: unknown } | null)?.platform)
  return token && platform ? { token, platform } : null
}

/**
 * 앱 기기 저장(token 으로 upsert) — 규칙은 upsertPushSubscription 과 같다.
 * 처음 등록 · 주인 바꿈이면 `user.lastPushAt = now`, 같은 회원이 다시 등록하면(앱을 열 때마다) 그대로 둔다 —
 * 다시 등록할 때도 now 로 맞추면 앱을 연 순간 아직 알리지 않은 반응을 잃는다.
 */
export async function upsertAppPushDevice(
  db: Pick<PrismaClient, '$transaction' | 'appPushDevice' | 'user'>,
  userId: string,
  input: AppPushDeviceInput,
  now: Date = new Date(),
): Promise<'created' | 'transferred' | 'refreshed'> {
  const existing = await db.appPushDevice.findUnique({ where: { token: input.token }, select: { id: true, userId: true } })
  const data = { platform: input.platform, failCount: 0 }
  if (existing && existing.userId === userId) {
    await db.appPushDevice.update({ where: { id: existing.id }, data })
    return 'refreshed'
  }
  await db.$transaction([
    existing
      ? db.appPushDevice.update({ where: { id: existing.id }, data: { ...data, userId, createdAt: now, lastOkAt: null } })
      : db.appPushDevice.create({ data: { ...data, userId, token: input.token, createdAt: now } }),
    db.user.update({ where: { id: userId }, data: { lastPushAt: now } }),
  ])
  return existing ? 'transferred' : 'created'
}

/** 해제 — 본인 것만 지운다(남의 토큰을 보내도 0) */
export async function removeAppPushDevice(db: Pick<PrismaClient, 'appPushDevice'>, userId: string, token: string): Promise<number> {
  const { count } = await db.appPushDevice.deleteMany({ where: { token, userId } })
  return count
}
