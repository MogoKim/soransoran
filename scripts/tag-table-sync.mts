#!/usr/bin/env tsx
/**
 * DB `Tag` 행을 태그 표 정본(`src/lib/tags.ts`)에 맞춘다 — 일회 · 더하기만.
 *
 *   npm run tag:sync                 # 게이트 모드 — 무엇을 더하고 고칠지 보여 준다 · DB write 0
 *   npm run tag:sync -- --execute    # 실제로 쓴다 — 🔴 메인만 · 게이트 모드 결과를 본 뒤
 *
 * 🔴 지우지 않는다 · 끄지 않는다. 표에 없는 DB 행은 보고만 한다(이미 붙은 글이 있을 수 있다).
 * 🔴 없는 slug 는 만들고(active true), 있는 slug 는 이름(label) · 순서(sortOrder)만 표에 맞춘다. 이미 꺼진 행을 켜지 않는다.
 * 🔴 DATABASE_URL 은 부르는 셸이 준다 — 이 도구는 `.env.local` 을 읽지 않는다(운영 URL 을 실수로 잡지 않게).
 */
import { PrismaClient } from '@prisma/client'

import { TAGS } from '../src/lib/tags'

const argv = process.argv.slice(2)
const EXECUTE = argv.includes('--execute')
const fail = (m: string): never => { console.error(`🔴 ${m}`); process.exit(1) }
const url = process.env.DATABASE_URL ?? ''
if (url === '') fail('DATABASE_URL 이 없다 — 부르는 셸에서 넘긴다(.env.local 을 읽지 않는다)')
const host = /@([^/:?]+)/.exec(url)?.[1] ?? '(알 수 없음)'

const prisma = new PrismaClient()
try {
  const rows = await prisma.tag.findMany({ select: { id: true, slug: true, label: true, sortOrder: true, active: true } })
  const bySlug = new Map(rows.map((r) => [r.slug, r]))
  const create = TAGS.filter((t) => !bySlug.has(t.slug))
  const update = TAGS.filter((t) => {
    const r = bySlug.get(t.slug)
    return r !== undefined && (r.label !== t.label || r.sortOrder !== t.sortOrder)
  })
  const extra = rows.filter((r) => !TAGS.some((t) => t.slug === r.slug))
  const inactive = rows.filter((r) => !r.active && TAGS.some((t) => t.slug === r.slug))

  console.log(`\n══ 태그 표 맞추기 — ${EXECUTE ? '🔴 실제 쓰기(--execute)' : '게이트 모드(write 0)'} · DB ${host} ══`)
  console.log(`  표 ${TAGS.length}줄 · DB ${rows.length}행`)
  console.log(`  더할 것 ${create.length}: ${create.map((t) => `${t.slug}(${t.label})`).join(' · ') || '없음'}`)
  console.log(`  고칠 것 ${update.length}: ${update.map((t) => `${t.slug} → ${t.label}·${t.sortOrder}`).join(' · ') || '없음'}`)
  console.log(`  표에 없는 DB 행 ${extra.length}(그대로 둔다): ${extra.map((r) => r.slug).join(' · ') || '없음'}`)
  console.log(`  꺼진 행 ${inactive.length}(켜지 않는다): ${inactive.map((r) => r.slug).join(' · ') || '없음'}`)

  if (!EXECUTE) {
    console.log('\n  게이트 모드 — 쓰지 않았다. 쓰려면 --execute 를 붙인다(메인만).\n')
  } else {
    await prisma.$transaction(async (tx) => {
      if (create.length > 0) {
        await tx.tag.createMany({ data: create.map((t) => ({ slug: t.slug, label: t.label, sortOrder: t.sortOrder })), skipDuplicates: true })
      }
      for (const t of update) await tx.tag.update({ where: { slug: t.slug }, data: { label: t.label, sortOrder: t.sortOrder } })
    })
    const after = await prisma.tag.count({ where: { slug: { in: TAGS.map((t) => t.slug) } } })
    console.log(`\n  ✅ 썼다 — 더함 ${create.length} · 고침 ${update.length} · 표의 slug 가 DB 에 ${after}/${TAGS.length}\n`)
    if (after !== TAGS.length) process.exitCode = 1
  }
} finally {
  await prisma.$disconnect()
}
