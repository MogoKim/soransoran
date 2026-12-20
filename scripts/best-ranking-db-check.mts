#!/usr/bin/env tsx
/**
 * /best 「주간 베스트」 — **실제 Postgres** 에서 창 · 공개 자격 · 차단 · 점수순 · 쪽 · 걸린 시간을 본다 (2026-12-12 D).
 *
 * 🔴 CI 에 넣지 않는다. Postgres 가 필요하다. 순수 규칙은 `npm run check:best` 가 본다.
 * 🔴 운영 DB 에 절대 붙이지 않는다. 아래 가드가 주소를 보고 아니면 즉시 멈춘다.
 *    격리 Postgres(DB 이름 soran_test · `npx prisma migrate deploy`) 위에서만 돈다.
 * 🔴 화면과 같은 함수(loadBestPage)를 그대로 부른다. 옛 입성 기록 표(BestSelection)는 읽지도 쓰지도 않는다.
 *
 * 마지막 칸 ⑥ 은 걸린 시간이다 — 7일 창 한 번 그리기를 운영 규모 근사(하루 60편 · 글당 댓글 0~16)로 잰다.
 */
import { PrismaClient, type Prisma } from '@prisma/client'

import { loadBestPage } from '../src/lib/queries/best'
import { withCommenters } from '../src/lib/popularity-db'
import { BEST_WINDOW_DAYS } from '../src/lib/best-ranking'
import { BEST_PAGE_SIZE } from '../src/lib/list-query'

const URL = process.env.DATABASE_URL ?? ''
if (!/127\.0\.0\.1:\d+\/soran_test/.test(URL)) {
  console.error('🔴 격리 DB 가 아니다. 멈춘다. DATABASE_URL=' + URL)
  process.exit(2)
}

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const H = 3_600_000
const NOW = new Date('2026-12-15T12:00:00Z')

async function reset(): Promise<void> {
  await prisma.like.deleteMany({})
  await prisma.comment.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

let seq = 0
async function member(name: string, extra: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  const u = await prisma.user.create({ data: { nickname: name, ...extra }, select: { id: true } })
  seq += 1
  await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `k${seq}` } })
  return u.id
}
async function persona(code: string) {
  const u = await prisma.user.create({ data: { nickname: `페르소나${code}` }, select: { id: true } })
  const p = await prisma.persona.create({ data: { code, userId: u.id }, select: { id: true } })
  return { userId: u.id, personaId: p.id }
}
async function post(authorId: string, ageH: number, extra: Partial<Prisma.PostUncheckedCreateInput> = {}) {
  return (await prisma.post.create({
    data: { boardType: 'FREE', title: `t${ageH}`, content: 'c', authorId, createdAt: new Date(NOW.getTime() - ageH * H), ...extra },
    select: { id: true },
  })).id
}
const comment = (postId: string, data: Partial<Prisma.CommentUncheckedCreateInput>) =>
  prisma.comment.create({ data: { postId, content: 'x', ...data }, select: { id: true } })

type Page = Extract<Awaited<ReturnType<typeof loadBestPage>>, { outOfRange: false }>
async function listPage(page = 1, blockedIds: string[] = [], now = NOW): Promise<Page> {
  const r = await loadBestPage(prisma, { page, blockedIds, now })
  if (r.outOfRange) throw new Error(`${page}쪽 범위 밖`)
  return r
}
const ids = (p: Page) => p.posts.map((x) => x.id)

async function main(): Promise<void> {
  await reset()
  const author = await member('글쓴이')
  const m1 = await member('회원1')
  const m2 = await member('회원2')
  const blockedMember = await member('운영차단', { isBlocked: true })
  const pa = await persona('PA1')
  const pb = await persona('PB1')

  console.log('\n① 창 — 쓴 지 7일 안(경계 포함) · 7일 + 1분은 밖')
  const edge = await post(author, BEST_WINDOW_DAYS * 24)
  const inside = await post(author, BEST_WINDOW_DAYS * 24 - 1 / 60)
  const outside = await post(author, BEST_WINDOW_DAYS * 24 + 1 / 60)
  {
    const r = await listPage()
    expect('7일 정각 · 7일 − 1분 글은 있다 · 7일 + 1분 글은 없다', [ids(r).includes(edge), ids(r).includes(inside), ids(r).includes(outside)], [true, true, false])
    expect('개수 = 창 안 글 수', r.total, 2)
  }

  console.log('\n② 공개 자격 — 숨김 · 삭제 · 매거진 · 색인 막힘은 없다')
  const hidden = await post(author, 1, { status: 'HIDDEN' })
  const deleted = await post(author, 1, { status: 'DELETED' })
  const magazine = await post(author, 1, { boardType: 'MAGAZINE' })
  const blockedIndex = await post(author, 1, { indexPromotionBlocked: true })
  {
    const r = await listPage()
    expect('넷 다 없다', [hidden, deleted, magazine, blockedIndex].filter((id) => ids(r).includes(id)), [])
  }

  console.log('\n③ 점수 — 댓글 단 사람 수(글쓴이 제외 · Persona 포함 · 한 사람 = 1 · 운영 차단 회원도 화면에 보이면 센다)')
  await prisma.post.deleteMany({ where: { id: { in: [edge, inside, outside, hidden, deleted, magazine, blockedIndex] } } })
  const talked = await post(author, 10) //   사람 4 → 5/14^0.8 ≈ 0.61
  const fresh = await post(author, 1) //     사람 0 → 1/5^0.8 ≈ 0.28
  const selfOnly = await post(author, 2) //  글쓴이 답글만 → 사람 0 → 1/6^0.8 ≈ 0.24
  for (let i = 0; i < 3; i += 1) await comment(talked, { authorId: pa.userId, personaId: pa.personaId, source: 'SYSTEM', commentOrigin: 'PERSONA' })
  await comment(talked, { authorId: pb.userId, personaId: pb.personaId, source: 'SYSTEM', commentOrigin: 'PERSONA' })
  await comment(talked, { authorId: m1 })
  await comment(talked, { authorId: m1 })
  await comment(talked, { authorId: blockedMember })
  await comment(talked, { authorId: m2, isDeleted: true }) // 지운 댓글은 세지 않는다
  await comment(talked, { authorId: author }) //              글쓴이 답글은 세지 않는다
  await comment(selfOnly, { authorId: author })
  {
    const counted = await withCommenters(prisma, [{ id: talked }, { id: fresh }, { id: selfOnly }])
    expect('사람 수 = Persona 2 + 회원 1 + 운영 차단 회원 1 = 4 · 0 · 0', counted.map((c) => c.commenters), [4, 0, 0])
    const r = await listPage()
    expect('순서 = 점수순(사람 4 · 10시간 글이 맨 위)', ids(r), [talked, fresh, selfOnly])
    expect('화면 댓글 수는 그대로(삭제만 뺀 실제 개수)', r.posts.find((p) => p.id === talked)?._count.comments, 8)
  }

  console.log('\n④ 보는 사람 차단 — 차단한 작성자의 글은 목록 · 개수 둘 다 빠진다')
  const other = await post(m2, 3)
  {
    const r = await listPage(1, [m2])
    expect('차단한 회원 글 없음 · 개수 3', [ids(r).includes(other), r.total], [false, 3])
    expect('차단 없으면 4', (await listPage()).total, 4)
  }

  console.log('\n⑤ 쪽 — 12개씩 · 범위 밖은 404 · 쪽 경계에서 순서가 갈라지지 않는다')
  await reset()
  const w = await member('쓴이')
  const made: string[] = []
  for (let i = 0; i < 25; i += 1) made.push(await post(w, 1 + i))
  {
    const p1 = await listPage(1)
    const p2 = await listPage(2)
    const p3 = await listPage(3)
    expect('1·2·3쪽 = 12 · 12 · 1 · 마지막 쪽 3', [p1.posts.length, p2.posts.length, p3.posts.length, p1.lastPage], [12, 12, 1, 3])
    expect('세 쪽을 이으면 점수순 25(최신 글이 위 — 사람 수가 모두 0)', [...ids(p1), ...ids(p2), ...ids(p3)], made)
    expect('4쪽은 범위 밖', (await loadBestPage(prisma, { page: 4, blockedIds: [], now: NOW })).outOfRange, true)
    await prisma.post.deleteMany({})
    const empty = await loadBestPage(prisma, { page: 1, blockedIds: [], now: NOW })
    expect('글 0 → 1쪽은 빈 목록 · 2쪽은 범위 밖', [empty.outOfRange === false && empty.posts.length, (await loadBestPage(prisma, { page: 2, blockedIds: [], now: NOW })).outOfRange], [0, true])
  }

  console.log('\n⑥ 걸린 시간 — 7일 창 한 번 그리기(운영 규모 근사)')
  await reset()
  {
    const PER_DAY = 60
    const writers = await Promise.all(Array.from({ length: 30 }, (_, i) => member(`w${i}`)))
    const personas = await Promise.all(Array.from({ length: 43 }, (_, i) => persona(`T${i}`)))
    // 창 안 7일 + 창 밖 30일 — 창 밖 글도 같은 표에 있어야 인덱스 · 필터 비용이 실제와 닮는다
    const days = 37
    const rows: Prisma.PostCreateManyInput[] = []
    for (let d = 0; d < days; d += 1) {
      for (let i = 0; i < PER_DAY; i += 1) {
        rows.push({ id: `perf-${d}-${i}`, boardType: 'FREE', title: 't', content: 'c', authorId: writers[(d * PER_DAY + i) % writers.length],
          createdAt: new Date(NOW.getTime() - (d * 24 + (i * 24) / PER_DAY) * H) })
      }
    }
    await prisma.post.createMany({ data: rows })
    let r = 7
    const rnd = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648)
    const comments: Prisma.CommentCreateManyInput[] = []
    for (const p of rows) {
      const n = Math.floor(rnd() * 17) // 글당 0~16 — 평균 8
      for (let k = 0; k < n; k += 1) {
        const ps = personas[Math.floor(rnd() * personas.length)]
        comments.push(rnd() < 0.8
          ? { postId: p.id as string, content: 'x', authorId: ps.userId, personaId: ps.personaId, source: 'SYSTEM', commentOrigin: 'PERSONA' }
          : { postId: p.id as string, content: 'x', authorId: writers[Math.floor(rnd() * writers.length)] })
      }
    }
    for (let i = 0; i < comments.length; i += 5000) await prisma.comment.createMany({ data: comments.slice(i, i + 5000) })
    const inWindow = await prisma.post.count({ where: { createdAt: { gte: new Date(NOW.getTime() - BEST_WINDOW_DAYS * 24 * H) } } })
    console.log(`  · 표본: 글 ${rows.length} (창 안 ${inWindow}) · 댓글 ${comments.length}`)
    await listPage(1) // 데우기 — 연결 · 계획 캐시
    const times: number[] = []
    for (let i = 0; i < 7; i += 1) {
      const t0 = performance.now()
      await listPage(1)
      times.push(performance.now() - t0)
    }
    times.sort((a, b) => a - b)
    const median = times[3]
    console.log(`  · loadBestPage 1쪽 7회: 중앙 ${median.toFixed(1)}ms · 최소 ${times[0].toFixed(1)}ms · 최대 ${times[6].toFixed(1)}ms`)
    const last = await listPage(Math.ceil(inWindow / BEST_PAGE_SIZE))
    expect('마지막 쪽도 읽힌다', last.posts.length > 0, true)
    // 이 숫자는 격리 DB(같은 기계 · 네트워크 0) 기준이다 — 운영은 왕복 지연이 더해진다. 막는 선은 넉넉히 1초
    expect('중앙값 < 1000ms', median < 1000, true)
  }

  await reset()
  console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await prisma.$disconnect()
  process.exit(1)
})
