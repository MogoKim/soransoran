import { NextResponse } from 'next/server'

import { prisma } from '@/lib/prisma'
import { runIndexNowCron } from '@/lib/indexnow'

/**
 * Vercel cron(10분마다 · vercel.json) — 새로 공개된 색인 대상 글을 IndexNow 로 알린다(src/lib/indexnow.ts).
 * 인증은 post-exposure-cleanup 과 같은 CRON_SECRET Bearer 다(runIndexNowCron 안 · validCleanupAuthorization).
 */
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const result = await runIndexNowCron({
    authorization: request.headers.get('authorization'),
    env: process.env,
    db: prisma,
  })
  return NextResponse.json(result.body, { status: result.status, headers: { 'cache-control': 'no-store' } })
}
