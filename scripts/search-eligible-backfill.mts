#!/usr/bin/env tsx
/**
 * 검색 자격 초기 채움 — 1시간 cron(`/api/internal/search-eligible`)과 **같은 함수**(fillSearchEligible)로 아직 비어 있는 자동 글 전부를 한 번 훑는다.
 *
 * 🔴 기본은 셈만이다(DB 쓰기 0) — 후보 수 · 자격 수(= `--execute` 의 write 기대 수) · 읽은 본문 바이트(= cron 한 틱의 전송량 어림)를 찍는다.
 *    `--execute` 를 붙여야만 쓴다. 게이트(셈)와 쓰기를 한 실행에 섞지 않는다.
 * 🔴 순서는 prisma/migrations/0036_post_search_eligible/APPLY.md — 0036 적용 → 셈 → 창업자 허용 뒤 --execute → 웹 PR 합침.
 *    합침 뒤에 채우면 그 사이 자동 글 전부가 noindex 인 sitemap 이 나간다.
 * 🔴 겹쳐 돌아도 안전하다 — 비어 있는 행만 채운다(먼저 채운 시각을 덮지 않는다 · 되돌리기 0).
 * 🔴 러너 사슬 밖이다(launchd · plist 0). 한 번 손으로 돈다.
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-backfill.mts             # 셈만
 *   npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-backfill.mts --execute   # 쓰기(창업자 허용 뒤)
 */
import { PrismaClient } from '@prisma/client'
import { SEARCH_ELIGIBLE_BATCH, SEARCH_ELIGIBLE_MIN_CHARS, fillSearchEligible, kstIso } from '../src/lib/search-eligible'

const args = process.argv.slice(2)
const unknown = args.filter((a) => a !== '--execute')
if (unknown.length > 0) {
  console.error(`🔴 모르는 인자: ${unknown.join(' ')} — --execute 하나만 받는다`)
  process.exit(2)
}
const execute = args.includes('--execute')

const prisma = new PrismaClient()

async function main(): Promise<void> {
  const now = new Date()
  const filledBefore = await prisma.post.count({ where: { personaId: { not: null }, searchEligibleAt: { not: null } } })
  console.log(`search-eligible 초기 채움 — ${execute ? '🔴 쓰기(--execute)' : '셈만(쓰기 0)'} · 하한 ${SEARCH_ELIGIBLE_MIN_CHARS}자 · batch ${SEARCH_ELIGIBLE_BATCH} · at=${kstIso(now)}`)
  console.log(`  이미 채운 자동 글 ${filledBefore}편`)

  const r = await fillSearchEligible(prisma, now, { write: execute })
  console.log(`  후보(Persona · 기본 3축 · 비어 있음) ${r.scanned}편 · 자격(≥${SEARCH_ELIGIBLE_MIN_CHARS}자) ${r.eligible}편 · 비자격 ${r.scanned - r.eligible}편`)
  console.log(`  읽은 본문(글 + 공개 댓글) ${r.readBytes.toLocaleString('en-US')}바이트(≈${(r.readBytes / 1_000_000).toFixed(2)}MB) — cron 한 틱 전송량 어림(채운 글은 다음 틱부터 읽지 않는다 · 행 머리 · 프로토콜 몫 제외)`)
  if (execute) {
    const filledAfter = await prisma.post.count({ where: { personaId: { not: null }, searchEligibleAt: { not: null } } })
    console.log(`  채움 ${r.filled}편 · 채운 자동 글 ${filledBefore} → ${filledAfter}편`)
  } else {
    console.log(`  write 기대 ${r.eligible}편 — 쓰려면 창업자 허용 뒤 --execute`)
  }
  console.log(`search-eligible scanned=${r.scanned} filled=${r.filled} at=${kstIso(now)}`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
