import { NextResponse } from 'next/server'

import { prisma } from '@/lib/prisma'
import { runPushCron } from '@/lib/push-cron'

/**
 * Vercel cron(5분마다 · vercel.json) — 새 반응이 생긴 회원에게 앱 또는 웹으로 알림 1건(src/lib/push-cron.ts).
 * 인증은 indexnow · post-exposure-cleanup 과 같은 CRON_SECRET Bearer 다(runPushCron 안 · validCleanupAuthorization).
 * 웹(VAPID env 둘)과 앱(FCM_SERVICE_ACCOUNT_JSON) 구성이 둘 다 없으면 「구성 없음」 한 줄 · 0 건.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: Request) {
  const result = await runPushCron({
    authorization: request.headers.get('authorization'),
    env: process.env,
    db: prisma,
  })
  return NextResponse.json(result.body, { status: result.status, headers: { 'cache-control': 'no-store' } })
}
