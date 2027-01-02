import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { isAppPushConfigured } from '@/lib/fcm'
import { requireOnboarded } from '@/lib/onboarding-guard'
import { parseAppPushDeviceInput, parseAppPushToken, removeAppPushDevice, upsertAppPushDevice } from '@/lib/push'

/**
 * 앱 알림 기기 — 앱 안의 웹 화면이 부른다(로그인 쿠키가 웹뷰에만 있다). 규칙은 웹 구독(/api/push/subscribe)과 같다.
 *
 * 🔴 세션 필수 · 본인 id 는 세션에서만 읽는다(본문에 userId 를 받지 않는다).
 * 🔴 POST `{ token, platform }` = token 으로 upsert(없으면 생성 · 다른 회원 것이면 소유자 교체 — src/lib/push.ts).
 *    DELETE `{ token }` = 본인 것만 지운다. 로그아웃할 때는 로그아웃보다 먼저 부른다 — 세션이 있어야 지운다.
 * 🔴 구성(FCM_SERVICE_ACCOUNT_JSON)이 없으면 등록을 받지 않는다. 해제는 구성과 무관하게 받는다.
 * 🔴 token 을 로그에 남기지 않는다.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function bad(message: string, status: number) {
  return NextResponse.json({ error: message }, { status })
}

async function sessionUserId(): Promise<string | null> {
  const session = await auth()
  return session?.user?.id ?? null
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  if (!isAppPushConfigured()) return bad('지금은 알림을 켤 수 없어요.', 503)
  const userId = await sessionUserId()
  if (!userId) return bad('로그인이 필요합니다.', 401)
  const blocked = await requireOnboarded(userId)
  if (blocked) return bad(blocked.error, 403)
  const input = parseAppPushDeviceInput(await readJson(request))
  if (!input) return bad('알림 기기 정보가 올바르지 않아요.', 400)
  const outcome = await upsertAppPushDevice(prisma, userId, input)
  return NextResponse.json({ ok: true, outcome }, { status: outcome === 'refreshed' ? 200 : 201 })
}

/** 🔴 해제는 가입 · 이용 제한 상태를 보지 않는다 — 누구든 자기 기기의 알림은 끌 수 있어야 한다 */
export async function DELETE(request: Request) {
  const userId = await sessionUserId()
  if (!userId) return bad('로그인이 필요합니다.', 401)
  const token = parseAppPushToken(await readJson(request))
  if (!token) return bad('알림 기기 정보가 올바르지 않아요.', 400)
  const removed = await removeAppPushDevice(prisma, userId, token)
  return NextResponse.json({ ok: true, removed })
}
