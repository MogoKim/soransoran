#!/usr/bin/env tsx
/**
 * 종 알림 — **실제 Postgres** 에서 점과 목록이 무엇을 세고 무엇을 빼는지 확인한다(설계 4판 2절 G · 5절 G 반례).
 *
 * 🔴 격리 DB 사슬(scripts/ci-d100-db-check.sh · work/pg/run-chain.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 화면이 부르는 함수(hasUnreadReactions · getReactionList · markNotificationsSeen)를 그대로 부른다 —
 *    조건을 여기서 다시 적으면 화면이 틀려도 이 검사는 통과한다.
 * 🔴 색인은 Prisma 가 실제로 낸 SQL 을 받아 EXPLAIN 한다(검사 전용 · 격리 DB). 행을 넉넉히 넣고 ANALYZE 한 뒤라
 *    작은 표라서 순차 읽기를 고르는 일은 없다.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run notifications:db-check
 */
import { PrismaClient } from '@prisma/client'

import { getReactionList, hasUnreadReactions, markNotificationsSeen } from '../src/lib/queries/notifications'

const URL = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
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

const prisma = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
const captured: { query: string; params: string }[] = []
let capturing = false
prisma.$on('query', (e) => {
  if (capturing) captured.push({ query: e.query, params: e.params })
})

const H = 3_600_000
const MIN = 60_000

async function wipe(): Promise<void> {
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.postTag.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

let seq = 0
const user = (name: string, createdAt: Date) =>
  prisma.user.create({ data: { nickname: `${name}${(seq += 1)}`, isOnboarded: true, createdAt }, select: { id: true } }).then((u) => u.id)
const post = (authorId: string, data: Record<string, unknown> = {}) =>
  prisma.post
    .create({ data: { boardType: 'THIRTIES', title: `글${(seq += 1)}`, content: '본문', authorId, ...data }, select: { id: true } })
    .then((p) => p.id)
const comment = (postId: string, authorId: string | null, at: Date, data: Record<string, unknown> = {}) =>
  prisma.comment
    .create({
      data: {
        postId,
        authorId,
        content: '댓글',
        createdAt: at,
        commentOrigin: authorId ? 'MEMBER' : 'GUEST',
        ...(authorId ? {} : { guestNickname: '지나가는이' }),
        ...data,
      },
      select: { id: true },
    })
    .then((c) => c.id)

async function unread(userId: string, now: Date): Promise<{ dot: boolean; ids: string[] }> {
  const dot = await hasUnreadReactions(prisma, userId, now)
  const seen = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { notificationsSeenAt: true, createdAt: true } })
  const since = seen.notificationsSeenAt ?? seen.createdAt
  const ids = (await getReactionList(prisma, userId, now)).filter((r) => r.createdAt > since).map((r) => r.id)
  return { dot, ids }
}

async function main(): Promise<void> {
  await wipe()
  const now = new Date()
  const joined = new Date(now.getTime() - 10 * H)
  const me = await user('나', joined)
  const other = await user('이웃', joined)
  const blocked = await user('차단한이', joined)
  const myPost = await post(me)
  const otherPost = await post(other)

  console.log('\n① 처음 — 아무 일도 없으면 점이 없다')
  expect('반응 0 → 점 없음 · 목록 0', await unread(me, now), { dot: false, ids: [] })

  console.log('\n② 내 글에 남의 댓글 → 1')
  const c1 = await comment(myPost, other, new Date(now.getTime() - 3 * H))
  expect('점 켜짐 · 새 반응 1', await unread(me, now), { dot: true, ids: [c1] })
  const row1 = (await getReactionList(prisma, me, now))[0]
  expect('목록 한 줄 — 댓글 · 쓴 이 이름 · 그 댓글 자리 주소', [row1?.kind, row1?.authorName.startsWith('이웃'), row1?.href], ['comment', true, `/post/${myPost}#comment-${c1}`])

  console.log('\n③ 내 댓글에 답글 → 1')
  await markNotificationsSeen(prisma, me, new Date(now.getTime() - 2 * H))
  const mine = await comment(otherPost, me, new Date(now.getTime() - 90 * MIN))
  const reply = await comment(otherPost, other, new Date(now.getTime() - 80 * MIN), { parentId: mine })
  const plainOnOther = await comment(otherPost, other, new Date(now.getTime() - 70 * MIN))
  expect('남의 글의 내 댓글에 달린 답글만 센다(같은 글의 다른 댓글은 아니다)', await unread(me, now), { dot: true, ids: [reply] })
  expect('답글 줄은 reply 로 부른다', (await getReactionList(prisma, me, now)).find((r) => r.id === reply)?.kind, 'reply')
  void plainOnOther

  console.log('\n④ 내가 쓴 댓글 → 0')
  await markNotificationsSeen(prisma, me, new Date(now.getTime() - 60 * MIN))
  const selfOnMyPost = await comment(myPost, me, new Date(now.getTime() - 50 * MIN))
  await comment(myPost, me, new Date(now.getTime() - 45 * MIN), { parentId: selfOnMyPost })
  expect('내 글에 내가 쓴 댓글 · 내 댓글에 내가 단 답글 → 0', await unread(me, now), { dot: false, ids: [] })

  console.log('\n⑤ 차단한 사람 → 0')
  await prisma.userBlock.create({ data: { blockerId: me, blockedUserId: blocked } })
  await comment(myPost, blocked, new Date(now.getTime() - 40 * MIN))
  await comment(myPost, blocked, new Date(now.getTime() - 39 * MIN), { parentId: selfOnMyPost })
  expect('차단한 사람의 댓글 · 답글 → 0', await unread(me, now), { dot: false, ids: [] })

  console.log('\n⑥ 삭제된 댓글 → 0')
  await comment(myPost, other, new Date(now.getTime() - 35 * MIN), { isDeleted: true })
  expect('지운 댓글 → 0', await unread(me, now), { dot: false, ids: [] })

  console.log('\n⑦ 비회원 · Persona · 운영자 댓글도 센다')
  const pu = await user('자동이', joined)
  const pz = await prisma.persona.create({ data: { code: 'PN01', userId: pu, status: 'active' }, select: { id: true } })
  const ou = await user('운영이름', joined)
  const ow = await prisma.operatorWriter.create({ data: { code: 'ON01', userId: ou }, select: { id: true } })
  const guest = await comment(myPost, null, new Date(now.getTime() - 30 * MIN))
  const persona = await comment(myPost, pu, new Date(now.getTime() - 29 * MIN), { personaId: pz.id, commentOrigin: 'PERSONA', source: 'SYSTEM' })
  const operator = await comment(myPost, ou, new Date(now.getTime() - 28 * MIN), { operatorWriterId: ow.id, commentOrigin: 'OPERATOR' })
  expect('비회원(authorId null) · Persona · 운영자 → 3', await unread(me, now), { dot: true, ids: [operator, persona, guest] })
  expect('비회원 이름은 직접 적은 이름', (await getReactionList(prisma, me, now)).find((r) => r.id === guest)?.authorName, '지나가는이')

  console.log('\n⑧ 목록을 연 뒤 → 0')
  await markNotificationsSeen(prisma, me, now)
  expect('본 때 = 지금 → 점 없음 · 새 반응 0', await unread(me, now), { dot: false, ids: [] })
  expect('목록은 30일 반응을 그대로 보여 준다(읽음 표시 없음)', (await getReactionList(prisma, me, now)).length, 5)
  await markNotificationsSeen(prisma, me, new Date(now.getTime() - H))
  expect('본 때는 뒤로 가지 않는다', (await prisma.user.findUniqueOrThrow({ where: { id: me }, select: { notificationsSeenAt: true } })).notificationsSeenAt?.getTime(), now.getTime())
  const after = new Date(now.getTime() + MIN)
  const late = await comment(myPost, other, after)
  expect('본 뒤에 달린 댓글 → 다시 1', await unread(me, new Date(after.getTime() + MIN)), { dot: true, ids: [late] })

  console.log('\n⑨ 내려간 글 · 30일 밖')
  const later = new Date(after.getTime() + MIN)
  await markNotificationsSeen(prisma, me, later)
  const hiddenPost = await post(me, { status: 'HIDDEN' })
  await comment(hiddenPost, other, new Date(later.getTime() + MIN))
  const hiddenOther = await post(other)
  const mineOnHidden = await comment(hiddenOther, me, new Date(later.getTime() + MIN))
  await comment(hiddenOther, other, new Date(later.getTime() + MIN + 1000), { parentId: mineOnHidden })
  await prisma.post.update({ where: { id: hiddenOther }, data: { status: 'HIDDEN' } })
  expect('숨김 글의 댓글 · 숨김 글 안 내 댓글의 답글 → 0(눌러도 갈 곳이 없다)', await unread(me, new Date(later.getTime() + 2 * MIN)), { dot: false, ids: [] })
  const fresh = await user('새회원', new Date(now.getTime() - 40 * 24 * H))
  const freshPost = await post(fresh)
  await comment(freshPost, other, new Date(now.getTime() - 35 * 24 * H))
  expect('한 번도 안 연 회원 — 30일보다 오래된 반응은 점을 켜지 않는다', await unread(fresh, now), { dot: false, ids: [] })

  console.log('\n⑩ 색인 — Prisma 가 낸 SQL 이 parentId · authorId 색인을 탄다')
  const crowd: string[] = []
  for (let i = 0; i < 40; i += 1) crowd.push(await user('군중', joined))
  const crowdPosts = await Promise.all(crowd.map((u) => post(u)))
  const bulk: { postId: string; authorId: string; content: string; createdAt: Date; commentOrigin: 'MEMBER' }[] = []
  for (let i = 0; i < 6000; i += 1) {
    bulk.push({ postId: crowdPosts[i % crowdPosts.length]!, authorId: crowd[(i * 7) % crowd.length]!, content: '군중', createdAt: new Date(now.getTime() - (i % 600) * MIN), commentOrigin: 'MEMBER' })
  }
  await prisma.comment.createMany({ data: bulk })
  // 한 번도 목록을 안 연 회원 = 30일 전체를 보는 가장 무거운 경우
  const viewer = await user('보는이', new Date(now.getTime() - 40 * 24 * H))
  const viewerPosts = [await post(viewer), await post(viewer)]
  const viewerComments: string[] = []
  for (let i = 0; i < 3; i += 1) viewerComments.push(await comment(crowdPosts[i]!, viewer, new Date(now.getTime() - (i + 1) * H)))
  await comment(viewerPosts[0]!, crowd[0]!, new Date(now.getTime() - 20 * MIN))
  await comment(crowdPosts[0]!, crowd[1]!, new Date(now.getTime() - 10 * MIN), { parentId: viewerComments[0] })
  for (const table of ['Comment', 'Post', 'User', 'UserBlock']) await prisma.$executeRawUnsafe(`ANALYZE "${table}"`)
  captured.length = 0
  capturing = true
  const viewerDot = await hasUnreadReactions(prisma, viewer, now)
  capturing = false
  expect('보는 이 — 점 켜짐(내 글의 댓글 · 내 댓글의 답글)', viewerDot, true)
  const plans: string[] = []
  for (const c of captured.filter((q) => q.query.includes('FROM "public"."Comment"'))) {
    // 시각 인자는 로그에 글자로 찍힌다 — 그대로 넘기면 text 로 묶여 비교가 깨진다. Date 로 되돌린다
    const params = (JSON.parse(c.params) as unknown[]).map((v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:/.test(v) ? new Date(v.replace(' UTC', 'Z').replace(' ', 'T')) : v))
    const rows = (await prisma.$queryRawUnsafe(`EXPLAIN ${c.query}`, ...params)) as { 'QUERY PLAN': string }[]
    plans.push(rows.map((r) => r['QUERY PLAN']).join('\n'))
  }
  const all = plans.join('\n----\n')
  expect('점 조회가 Comment 를 읽는 SQL 둘(내 댓글 · 반응)을 잡았다', plans.length, 2)
  expect('내 댓글 찾기 — Comment(authorId) 색인', /Comment_authorId_idx/.test(all), true)
  expect('내 댓글의 답글 — Comment(parentId) 색인', /Comment_parentId_idx/.test(all), true)
  expect('내 글의 댓글 — Comment(postId, createdAt) 색인', /Comment_postId_createdAt_idx/.test(all), true)
  expect('Comment 표 전체 순차 읽기 없음', /Seq Scan on "Comment"/.test(all), false)
  if (fail > 0) console.log(all)

  await wipe()
  console.log(`\n종 알림 격리 DB 검사 — pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
