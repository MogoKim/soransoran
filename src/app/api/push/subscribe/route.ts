import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { requireOnboarded } from '@/lib/onboarding-guard'
import {
  isPushConfigured,
  parsePushEndpoint,
  parsePushSubscriptionInput,
  removePushSubscription,
  upsertPushSubscription,
} from '@/lib/push'

/**
 * 웹 푸시 구독 — 내 정보 화면의 「댓글 알림 받기」 토글이 부른다(src/components/features/my/PushNotifyRow.tsx).
 *
 * 🔴 세션 필수 · 본인 id 는 세션에서만 읽는다(본문에 userId 를 받지 않는다).
 * 🔴 POST = endpoint 로 upsert(없으면 생성 · 다른 회원 것이면 소유자 교체 — src/lib/push.ts).
 *    DELETE = 본인 것만 지운다(끄면 즉시 삭제 · 개인정보처리방침 2항).
 * 🔴 구성(VAPID env 둘)이 없으면 받지 않는다 — 구독 줄도 숨어 있으므로 정상 경로로는 오지 않는다.
 * 🔴 endpoint · 키를 로그에 남기지 않는다.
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
  if (!isPushConfigured()) return bad('지금은 알림을 켤 수 없어요.', 503)
  const userId = await sessionUserId()
  if (!userId) return bad('로그인이 필요합니다.', 401)
  const blocked = await requireOnboarded(userId)
  if (blocked) return bad(blocked.error, 403)
  const input = parsePushSubscriptionInput(await readJson(request))
  if (!input) return bad('알림 구독 정보가 올바르지 않아요.', 400)
  const outcome = await upsertPushSubscription(prisma, userId, input)
  return NextResponse.json({ ok: true, outcome }, { status: outcome === 'refreshed' ? 200 : 201 })
}

/** 🔴 끄기는 가입 · 차단 상태를 보지 않는다 — 탈퇴처럼, 누구든 자기 기기의 알림은 끌 수 있어야 한다 */
export async function DELETE(request: Request) {
  const userId = await sessionUserId()
  if (!userId) return bad('로그인이 필요합니다.', 401)
  const endpoint = parsePushEndpoint(await readJson(request))
  if (!endpoint) return bad('알림 구독 정보가 올바르지 않아요.', 400)
  const removed = await removePushSubscription(prisma, userId, endpoint)
  return NextResponse.json({ ok: true, removed })
}
