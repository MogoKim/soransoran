import { NextResponse } from 'next/server'

import { prisma } from '@/lib/prisma'
import { validCleanupAuthorization } from '@/lib/post-exposure-cleanup'
import { fillSearchEligible, kstIso } from '@/lib/search-eligible'

/**
 * Vercel cron(1시간마다 · vercel.json) — 글 + 공개 댓글 글자가 500 을 넘은 자동 글의 검색 자격 칸을 채운다(src/lib/search-eligible.ts).
 * 인증은 post-exposure-cleanup · indexnow 와 같은 CRON_SECRET Bearer 다(validCleanupAuthorization).
 * 🔴 채운 글은 다음 IndexNow 틱(10분)이 「자격이 생긴 때」로 한 번 알린다(src/lib/indexnow.ts).
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'cache-control': 'no-store' }

export async function GET(request: Request) {
  if (!validCleanupAuthorization(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return new NextResponse(null, { status: 401, headers: NO_STORE })
  }

  try {
    const now = new Date()
    const { scanned, filled } = await fillSearchEligible(prisma, now)
    console.log(`search-eligible scanned=${scanned} filled=${filled} at=${kstIso(now)}`)
    return NextResponse.json({ ok: true, scanned, filled }, { headers: NO_STORE })
  } catch (error) {
    console.error(`search-eligible 실패 at=${kstIso(new Date())}`, error instanceof Error ? error.message : error)
    return NextResponse.json({ ok: false }, { status: 500, headers: NO_STORE })
  }
}
