#!/usr/bin/env tsx
/**
 * 🔴 **글 주소 규칙 — HTTP 검사** (격리 DB + 로컬 `next start` 전용) · 설계 4판 2절 B · 지시서 04
 *
 *   · 옛 글을 옛 주소로 → 200 · 이동 0 · canonical = 그 주소(지금 운영과 같은 꼴)
 *   · 옛 글을 `/post/글번호` 로 → 307(임시) · Location = 옛 주소 · 따라가면 한 번 뒤 200
 *   · 옛 글을 다른 옛 게시판 주소로 → 307 · Location = 그 글의 주소
 *   · 새 글을 `/post/글번호` 로 → 200 · canonical `/post/글번호`
 *   · 새 글을 `/community/<아무 커뮤니티 게시판>/글번호` 로 → 308(영구) · Location = `/post/글번호`
 *   · 숨김 글 · 없는 글 → 두 꼴 모두 404 · Location 없음
 *
 * 🔴 새 글은 표에 글을 쓸 수 있는 커뮤니티 게시판(writable)이 있고 DB BoardType 에 그 값이 있을 때만 만든다(02 · 03 뒤).
 *    그 전에는 새 글 줄을 "돌지 않음" 으로 따로 적는다 — 통과로 세지 않는다.
 * 🔴 운영 DB · 외부 네트워크 0 — localhost 서버와 격리 Postgres(soran_test)만. 이 검사가 만든 행만 지운다.
 *
 *   실행: BASE_URL=http://localhost:3998 DATABASE_URL=…/soran_test npx tsx scripts/post-href-http-check.mts
 */
import { BoardType as DbBoardType, PrismaClient } from '@prisma/client'
import { BOARD_REGISTRY } from '../src/lib/board-registry'
import { SITE } from '../src/lib/brand'

const DB = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test$/.test(DB)) {
  console.error('🔴 격리 DB 가 아니다. 멈춘다.'); process.exit(2)
}
const BASE = process.env.BASE_URL ?? 'http://localhost:3998'
if (!/^http:\/\/localhost:\d+$/.test(BASE)) { console.error('🔴 localhost 가 아니다.'); process.exit(2) }

let pass = 0
let fail = 0
const table: string[] = []
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const tag = `pvh${Date.now().toString(36)}`
const users: string[] = []
const posts: string[] = []

type Hit = { status: number; location: string | null; canonical: string | null }
const get = async (path: string): Promise<Hit> => {
  const r = await fetch(`${BASE}${path}`, { redirect: 'manual' })
  const html = await r.text()
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1] ?? null
  return { status: r.status, location: r.headers.get('location'), canonical }
}
/** 상태 코드 표 한 줄 — 보고에 그대로 붙인다 */
const row = (rule: string, path: string, h: Hit) =>
  table.push(`| ${rule} | \`${path}\` | ${h.status} | ${h.location ?? '—'} | ${h.canonical ?? '—'} |`)

async function main(): Promise<void> {
  console.log('\n══ 글 주소 규칙 — HTTP (localhost · 격리 DB) ══\n')
  const u = await prisma.user.create({ data: { nickname: `${tag}-a` }, select: { id: true } })
  users.push(u.id)
  const make = async (boardType: DbBoardType, status: 'PUBLISHED' | 'HIDDEN' = 'PUBLISHED') => {
    const p = await prisma.post.create({
      data: { boardType, status, title: `${tag} ${boardType}`, content: '본문 열 글자는 넘게 적어 둔다', authorId: u.id },
      select: { id: true },
    })
    posts.push(p.id)
    return p.id
  }

  console.log('1. 옛 글 — 주소 · canonical 그대로')
  for (const [type, slug, other] of [['FREE', 'free', 'menopause'], ['MENOPAUSE', 'menopause', 'free']] as const) {
    const id = await make(type)
    const own = `/community/${slug}/${id}`
    const h = await get(own)
    row(`옛 글(${type})을 옛 주소로`, own, h)
    expect(`${type} 옛 주소 → 200 · 이동 0 · canonical = ${SITE.url}${own}`, h, { status: 200, location: null, canonical: `${SITE.url}${own}` })
    const viaPost = await get(`/post/${id}`)
    row(`옛 글(${type})을 /post 로`, `/post/${id}`, viaPost)
    expect(`${type} /post → 307 · Location = 옛 주소`, [viaPost.status, viaPost.location], [307, own])
    const viaOther = await get(`/community/${other}/${id}`)
    row(`옛 글(${type})을 다른 옛 게시판 주소로`, `/community/${other}/${id}`, viaOther)
    expect(`${type} 다른 옛 게시판 주소 → 307 · Location = 그 글의 주소`, [viaOther.status, viaOther.location], [307, own])
    const editViaPost = await get(`/post/${id}/edit`)
    expect(`${type} /post/…/edit → 307 · Location = 옛 수정 주소`, [editViaPost.status, editViaPost.location], [307, `${own}/edit`])
  }

  console.log('\n2. 새 글 — /post · 옛 꼴은 308')
  const dbTypes = new Set<string>(Object.values(DbBoardType))
  const newBoards = BOARD_REGISTRY.filter((b) => b.isCommunity && (b as { writable?: boolean }).writable === true)
  const runnable = newBoards.filter((b) => dbTypes.has(b.type))
  if (runnable.length === 0) {
    console.log(`  🟡 돌지 않음 — 표의 새 게시판 ${newBoards.length}곳 · 그중 DB 에 값이 있는 곳 0(02 · 03 뒤에 돈다). 통과로 세지 않는다.`)
    table.push('| 새 글 규칙 | — | 돌지 않음(02·03 전) | — | — |')
  }
  for (const b of runnable) {
    const id = await make(b.type as DbBoardType)
    const canon = `/post/${id}`
    const h = await get(canon)
    row(`새 글(${b.type})을 /post 로`, canon, h)
    expect(`${b.type} /post → 200 · canonical = ${SITE.url}${canon}`, h, { status: 200, location: null, canonical: `${SITE.url}${canon}` })
    for (const slug of [b.slug, 'free', 'menopause']) {
      const old = `/community/${slug}/${id}`
      const r = await get(old)
      row(`새 글(${b.type})을 /community/${slug} 로`, old, r)
      expect(`${b.type} ${old} → 308 · Location = /post`, [r.status, r.location], [308, canon])
    }
  }

  console.log('\n3. 404 — 이동으로 존재가 새지 않는다')
  const hidden = await make('FREE', 'HIDDEN')
  for (const path of [`/community/free/${hidden}`, `/post/${hidden}`, '/post/not-a-post-id', '/community/free/not-a-post-id', `/community/magazine/${hidden}`]) {
    const h = await get(path)
    row('숨김 · 없는 글 · 커뮤니티 아닌 게시판', path, h)
    expect(`${path} → 404 · Location 없음`, [h.status, h.location], [404, null])
  }
}

try {
  await main()
} finally {
  await prisma.post.deleteMany({ where: { id: { in: posts } } })
  await prisma.user.deleteMany({ where: { id: { in: users } } })
  await prisma.$disconnect()
}
console.log('\n| 규칙 | 경로 | 상태 | Location | canonical |\n|---|---|---|---|---|')
console.log(table.join('\n'))
console.log(`\n${fail === 0 ? '✅' : '🔴'} post-href-http-check: ${pass} 통과 · ${fail} 실패\n`)
if (fail > 0) process.exit(1)
