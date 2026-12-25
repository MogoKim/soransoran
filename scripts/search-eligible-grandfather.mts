#!/usr/bin/env tsx
/**
 * 검색 자격 승계 1회 — 구글이 이미 보여 준(GSC 노출 ≥1) 자동 글에 searchEligibleAt 을 채운다.
 *
 * 왜: 설계 1판(2026-12-23 §5-4) 「조건은 들어가는 문턱이지 쫓아내는 규칙이 아니다 · 한 번 색인된 글은 빼지 않는다」가
 *     12-24 초기 채움(≥500자만)에 적용되지 않아, 구글이 보여 주던 글이 noindex 로 바뀌었다. 그 글들을 1회 승계한다.
 * 🔴 기본은 셈만(DB 쓰기 0). `--execute` 를 붙여야만 쓴다 — 게이트(셈)와 쓰기를 한 실행에 섞지 않는다.
 * 🔴 비어 있는 행만 채운다(먼저 채운 시각을 덮지 않는다). 되돌림 = 같은 id 의 칸을 null 로.
 * 🔴 러너 사슬 밖 · 한 번 손으로 돈다 · 새 규칙 0(기존 칸 · 기존 판정 함수 그대로).
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-grandfather.mts --ids=<파일>            # 셈만
 *   npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-grandfather.mts --ids=<파일> --execute  # 쓰기(창업자 허용 뒤)
 *
 * <파일> = 한 줄에 Post id 하나(GSC page 차원에서 뽑은 /post/<id> · /community/<board>/<id>).
 */
import { readFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'

const args = process.argv.slice(2)
const idsArg = args.find((a) => a.startsWith('--ids='))
const unknown = args.filter((a) => a !== '--execute' && !a.startsWith('--ids='))
if (!idsArg || unknown.length > 0) {
  console.error(`🔴 인자: --ids=<파일> [--execute] 만 받는다${unknown.length ? ` — 모르는 인자 ${unknown.join(' ')}` : ''}`)
  process.exit(2)
}
const execute = args.includes('--execute')
const ids = Array.from(
  new Set(
    readFileSync(idsArg.slice('--ids='.length), 'utf8')
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => /^[a-z0-9]{20,}$/.test(s)),
  ),
)

const prisma = new PrismaClient()

async function main(): Promise<void> {
  const now = new Date()
  const where = { id: { in: ids }, personaId: { not: null }, status: 'PUBLISHED' as const, searchEligibleAt: null }
  const [found, persona, alreadyFilled, target] = await Promise.all([
    prisma.post.count({ where: { id: { in: ids } } }),
    prisma.post.count({ where: { id: { in: ids }, personaId: { not: null } } }),
    prisma.post.count({ where: { id: { in: ids }, personaId: { not: null }, searchEligibleAt: { not: null } } }),
    prisma.post.count({ where }),
  ])
  console.log(`search-eligible 승계 — ${execute ? '🔴 쓰기(--execute)' : '셈만(쓰기 0)'} · id ${ids.length}개`)
  console.log(`  DB 에 있는 글 ${found} · 자동 글 ${persona} · 이미 자격 ${alreadyFilled} · 🎯 채울 대상(자동 · 공개 · 비어 있음) ${target}`)
  if (!execute) {
    console.log('  쓰기 0 — --execute 를 붙이면 위 대상 수만큼 쓴다')
    return
  }
  const r = await prisma.post.updateMany({ where, data: { searchEligibleAt: now } })
  const after = await prisma.post.count({ where: { id: { in: ids }, personaId: { not: null }, searchEligibleAt: { not: null } } })
  console.log(`  채움 ${r.count}편 · 자격 ${alreadyFilled} → ${after}편 · 시각 ${now.toISOString()}`)
}

main()
  .catch((e) => {
    console.error('🔴', e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
