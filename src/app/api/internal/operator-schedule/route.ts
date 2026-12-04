/**
 * 예약 글 실행기 — Vercel cron 이 1분마다 부른다(vercel.json). 판정 · 쓰기는 전부 operator-schedule-tx.
 * 🔴 CRON_SECRET 확인 → production 이 아니면 아무것도 안 함(S4) → 때가 된 걸음만 쓴다.
 */
import { NextResponse } from 'next/server'

import { handleOperatorScheduleRequest, runDueSchedules } from '@/lib/operator-schedule-tx'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'cache-control': 'no-store' } as const

export async function GET(request: Request) {
  const res = await handleOperatorScheduleRequest({
    authorization: request.headers.get('authorization'),
    secret: process.env.CRON_SECRET,
    vercelEnv: process.env.VERCEL_ENV,
    run: () => runDueSchedules(prisma, new Date()),
  })
  if (res.body === null) return new NextResponse(null, { status: res.status, headers: NO_STORE })
  return NextResponse.json(res.body, { status: res.status, headers: NO_STORE })
}
