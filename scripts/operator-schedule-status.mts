#!/usr/bin/env tsx
/**
 * 예약 글 아침 보고 — 🔴 읽기 전용(DB 읽기 하나 · 쓰기 0 · 알림 0 · 네트워크는 DB 뿐)
 *
 *   npm run operator:schedule-status            한 줄(+ 실패 · 건너뜀 세부)
 *   npm run operator:schedule-status -- --json  기계가 읽는 값
 *
 * 메인 07:47 점검이 부른다. 셈과 문장은 scripts/lib/operator-schedule-status.mts 하나다.
 */
import { PrismaClient } from '@prisma/client'

import { fillDbConnection } from './lib/ops-signals.mjs'
import { formatScheduleStatus, readScheduleStatus } from './lib/operator-schedule-status.mjs'

const argv = process.argv.slice(2)
if (argv.some((v) => v === '--apply' || v === '--execute' || v === '--write')) {
  console.error('읽기 전용 도구다 — 쓰는 옵션이 없다.')
  process.exit(2)
}
if (!fillDbConnection()) {
  console.error('예약 글 · DB 주소가 없다(미관측) — DATABASE_URL 을 설정하거나 .env.local 을 둔다')
  process.exit(2)
}

const prisma = new PrismaClient()
try {
  const summary = await readScheduleStatus(prisma, new Date())
  if (argv.includes('--json')) console.log(JSON.stringify(summary))
  else for (const line of formatScheduleStatus(summary)) console.log(line)
} catch (err) {
  console.error(`예약 글 · 읽기 실패(미관측) — ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`)
  process.exitCode = 2
} finally {
  await prisma.$disconnect()
}
