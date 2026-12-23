#!/usr/bin/env tsx
/**
 * 🔴 **댓글 러너 읽기 창 검사** (2026-12-22 · DB 전송량 2차) — `makeDbTargetSource({ runnerRound })` 가
 *    ① 판정이 볼 글(대화 마감 + 여유 안 · 최근 실회원 댓글이 온 옛 글)은 다 읽고 ② 그 밖은 읽지 않으며
 *    ③ 「내가 쓴 글」 제목은 창 밖 옛 글까지 따로 읽고 ④ 첫 댓글 후보 집합이 전체 읽기와 같고
 *    ⑤ 한 회차 Persona 카드 전체 읽기는 1번이되 회차 안에 새로 달린 Persona 댓글은 놓치지 않는지 잰다.
 *
 *   npx tsx scripts/persona-comment-read-window-check.mts                       # 가짜 Prisma(where 를 엄격히 해석 · 모르는 모양은 throw)
 *   READ_WINDOW_DB=isolated DATABASE_URL=… SORAN_ISOLATED_DB=yes-throwaway \
 *     npx tsx scripts/persona-comment-read-window-check.mts                     # 🔴 격리 Postgres — 같은 fixture · 실제 SQL
 *
 * 🔴 가짜 Prisma 는 실제보다 강할 수 없다 — where 해석기는 이 읽기가 쓰는 모양만 알고, 모르는 키는 throw 한다.
 *    같은 fixture 를 격리 Postgres 에서 실제 SQL 로 다시 돌려 관계 `some` · null 비교가 같은 집합을 내는지 본다.
 * 🔴 변이 시험(`persona-comment-read-window-mutation.mts`)은 `READ_WINDOW_MODULE` 로 고친 사본을 넣는다.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { PrismaClient } from '@prisma/client'

const DB_MODE = (process.env.READ_WINDOW_DB ?? '').trim() === 'isolated'
if (DB_MODE) {
  const url = process.env.DATABASE_URL ?? ''
  const problems: string[] = []
  if ((process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') problems.push('SORAN_ISOLATED_DB=yes-throwaway 가 없다')
  if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\//.test(url)) problems.push('DATABASE_URL 이 localhost 주소가 아니다')
  if (!/\/soran_test(\?|$)/.test(url)) problems.push('DATABASE_URL 의 DB 이름이 soran_test 가 아니다')
  if (problems.length > 0) {
    console.error('🔴 격리 DB 가 아니다. 멈춘다.')
    for (const p of problems) console.error(`   · ${p}`)
    process.exit(2)
  }
}

const here = fileURLToPath(new URL('.', import.meta.url))
const MODULE = process.env.READ_WINDOW_MODULE ?? join(here, 'lib/persona-comment-source-db.ts')
const M = await import(MODULE) as typeof import('./lib/persona-comment-source-db')
const { autoLaneTargetSource } = await import('./lib/persona-comment-loop.mjs')

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`) }
}
const sameSet = (a: Iterable<string>, b: Iterable<string>): boolean => {
  const x = [...new Set(a)].sort().join(',')
  const y = [...new Set(b)].sort().join(',')
  return x === y
}

// ─────────────────────────────────────────────────────────
// fixture — 두 백엔드가 같은 표를 쓴다
// ─────────────────────────────────────────────────────────
const NOW = new Date()
const H = 3_600_000
const ago = (ms: number): Date => new Date(NOW.getTime() - ms)

type FxComment = { key: string; personaCode: string | null; isDeleted: boolean; createdAt: Date; content: string }
type FxPost = { key: string; personaCode: string; title: string; publishAt: Date | null; createdAt: Date; comments: FxComment[] }
const member = (key: string, at: Date, isDeleted = false): FxComment => ({ key, personaCode: null, isDeleted, createdAt: at, content: `저도 그래요 ${key}` })
const byPersona = (key: string, code: string, at: Date): FxComment => ({ key, personaCode: code, isDeleted: false, createdAt: at, content: `맞아요 ${key}` })
const fxPost = (key: string, code: string, publishedAgo: number | null, comments: FxComment[] = [], createdAgo = publishedAgo ?? 0): FxPost => ({
  key, personaCode: code, title: `글 ${key}`, publishAt: publishedAgo === null ? null : ago(publishedAgo), createdAt: ago(createdAgo), comments,
})
/**
 * 창 = 공개 뒤 8시간(대화 마감) + 여유 2시간 = 10시간 · 실회원 댓글은 24시간.
 *    🔴 지시서의 「9시간 글 제외」는 이 창(10시간) 안이라 성립하지 않는다 — 제외 쪽은 11시간 글로 잰다(9시간 글은 여유 안 · 포함).
 */
const POSTS: FxPost[] = [
  fxPost('h1', 'P01', 1 * H),
  fxPost('h7', 'P01', 7 * H),
  fxPost('h9', 'P02', 9 * H),
  fxPost('h11', 'P02', 11 * H),
  fxPost('h11-member2h', 'P02', 11 * H, [byPersona('c-h11-p', 'P01', ago(10 * H)), member('c-h11-m', ago(2 * H))]),
  fxPost('nullpub-1h', 'P02', null, [], 1 * H),
  fxPost('d30', 'P01', 30 * 24 * H),
  fxPost('d30-persona1h', 'P02', 30 * 24 * H, [byPersona('c-d30-p', 'P01', ago(1 * H))]),
  fxPost('d30-member25h', 'P02', 30 * 24 * H, [member('c-d30-m25', ago(25 * H))]),
  fxPost('d30-deleted1h', 'P02', 30 * 24 * H, [member('c-d30-del', ago(1 * H), true)]),
]
const WINDOW_IN = ['h1', 'h7', 'h9', 'h11-member2h', 'nullpub-1h']
const WINDOW_OUT = ['h11', 'd30', 'd30-persona1h', 'd30-member25h', 'd30-deleted1h']

// ─────────────────────────────────────────────────────────
// 백엔드 ① 가짜 Prisma — 이 읽기가 쓰는 where 모양만 해석한다(모르는 키는 throw)
// ─────────────────────────────────────────────────────────
type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !(v instanceof Date)
function cmpDate(v: Date | null, f: unknown, label: string): boolean {
  if (f === null) return v === null
  if (!isObj(f)) throw new Error(`가짜가 모르는 ${label} 조건`)
  for (const [k, x] of Object.entries(f)) {
    if (k !== 'gte' || !(x instanceof Date)) throw new Error(`가짜가 모르는 ${label}.${k}`)
    if (v === null || v.getTime() < x.getTime()) return false // SQL — NULL >= x 는 참이 아니다
  }
  return true
}
function matchNullable(v: string | null, f: unknown, label: string): boolean {
  if (f === null) return v === null
  if (isObj(f) && Object.keys(f).length === 1 && 'not' in f && f.not === null) return v !== null
  throw new Error(`가짜가 모르는 ${label} 조건`)
}
type FakeDb = { posts: FxPost[]; personaCodes: string[] }
const commentRowOf = (c: FxComment) => ({ ...c, id: c.key, commentOrigin: c.personaCode === null ? 'MEMBER' : 'PERSONA', persona: c.personaCode === null ? null : { code: c.personaCode } })
function matchComment(c: FxComment, w: Rec): boolean {
  for (const [k, v] of Object.entries(w)) {
    if (k === 'personaId') { if (!matchNullable(c.personaCode, v, 'comment.personaId')) return false } else if (k === 'isDeleted') {
      if (typeof v !== 'boolean') throw new Error('가짜가 모르는 isDeleted 조건')
      if (c.isDeleted !== v) return false
    } else if (k === 'createdAt') { if (!cmpDate(c.createdAt, v, 'comment.createdAt')) return false } else throw new Error(`가짜가 모르는 comment where 키 ${k}`)
  }
  return true
}
function matchPost(p: FxPost, w: Rec): boolean {
  for (const [k, v] of Object.entries(w)) {
    if (k === 'status') { if (v !== 'PUBLISHED') throw new Error('가짜는 PUBLISHED 만 안다') } else if (k === 'OR') {
      if (!Array.isArray(v)) throw new Error('OR 가 배열이 아니다')
      if (!v.some((x) => matchPost(p, x as Rec))) return false
    } else if (k === 'publishAt') { if (!cmpDate(p.publishAt, v, 'publishAt')) return false } else if (k === 'createdAt') {
      if (!cmpDate(p.createdAt, v, 'createdAt')) return false
    } else if (k === 'personaId') { if (!matchNullable(p.personaCode, v, 'post.personaId')) return false } else if (k === 'comments') {
      if (!isObj(v) || Object.keys(v).join() !== 'some' || !isObj(v.some)) throw new Error('가짜는 comments.some 만 안다')
      const some = v.some
      if (!p.comments.some((c) => matchComment(c, some))) return false
    } else throw new Error(`가짜가 모르는 post where 키 ${k}`)
  }
  return true
}
function fakePrisma(db: FakeDb, spy: { personaFull: number }): PrismaClient {
  const personaUser = { providerId: null, isAdmin: false, _count: { accounts: 0 } }
  return {
    post: {
      findMany: async (q: { where: Rec }) => db.posts.filter((p) => matchPost(p, q.where))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.key.localeCompare(b.key))
        .map((p) => ({
          id: p.key, source: 'SYSTEM', title: p.title, content: `본문 ${p.key} — 요즘 이런 일이 있었어요.`, boardType: 'FREE',
          publishAt: p.publishAt, createdAt: p.createdAt, category: null, sourceSite: null,
          status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false,
          persona: { code: p.personaCode }, operatorWriterId: null, authorId: `u-${p.personaCode}`, author: personaUser,
          comments: [...p.comments].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(commentRowOf),
        })),
    },
    userBlock: { findMany: async () => [] },
    personaApprovalQueue: { findMany: async () => [] },
    persona: {
      findMany: async (q: { select: Rec }) => {
        if (!('voiceCore' in q.select)) throw new Error('가짜는 Persona 카드 전체 읽기만 안다')
        spy.personaFull += 1
        return db.personaCodes.map((code) => ({
          code, status: 'active', identity: { maritalStatus: '기혼' }, voiceCore: { ending: '요' }, voiceVariations: {},
          ageBand: '40대', region: '경기', lifeStage: '갱년기', noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [],
          activityRhythm: null, user: { providerId: null, _count: { accounts: 0 } },
          comments: db.posts.flatMap((p) => p.comments).filter((c) => c.personaCode === code && !c.isDeleted)
            .map((c) => ({ id: c.key, content: c.content, createdAt: c.createdAt })),
        }))
      },
    },
    comment: {
      findMany: async (q: { where: Rec }) => db.posts.flatMap((p) => p.comments).filter((c) => matchComment(c, q.where))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(commentRowOf),
    },
  } as unknown as PrismaClient
}

// ─────────────────────────────────────────────────────────
// 백엔드 ② 격리 Postgres — 같은 fixture 를 실제 행으로 심는다
// ─────────────────────────────────────────────────────────
type Backend = {
  prisma: PrismaClient
  spy: { personaFull: number }
  idOf: (key: string) => string
  keyOf: (id: string) => string
  /** 회차 안 발행(sweep)을 흉내 — Persona 댓글 하나를 지금 시각으로 단다 */
  publishPersonaComment: (postKey: string, code: string, content: string) => Promise<void>
  close: () => Promise<void>
}
async function fakeBackend(): Promise<Backend> {
  const db: FakeDb = { posts: POSTS.map((p) => ({ ...p, comments: [...p.comments] })), personaCodes: ['P01', 'P02'] }
  const spy = { personaFull: 0 }
  return {
    prisma: fakePrisma(db, spy), spy, idOf: (k) => k, keyOf: (id) => id,
    publishPersonaComment: async (postKey, code, content) => {
      db.posts.find((p) => p.key === postKey)!.comments.push({ key: `new-${content}`, personaCode: code, isDeleted: false, createdAt: new Date(), content })
    },
    close: async () => undefined,
  }
}
async function dbBackend(): Promise<Backend> {
  const { PrismaClient: Client } = await import('@prisma/client')
  const prisma = new Client()
  for (const t of ['comment', 'personaApprovalQueue', 'personaActivityLog', 'post', 'persona', 'account', 'user'] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({})
  }
  const personaOf = new Map<string, { id: string; userId: string }>()
  for (const code of ['P01', 'P02']) {
    const u = await prisma.user.create({ data: { nickname: `rw${code}zz` }, select: { id: true } })
    const p = await prisma.persona.create({
      data: {
        code, userId: u.id, status: 'active', ageBand: '40대', region: '경기', lifeStage: '갱년기',
        identity: { maritalStatus: '기혼' }, voiceCore: { ending: '요' }, voiceVariations: {}, dailyCap: 5, weeklyCap: 20,
      },
      select: { id: true },
    })
    personaOf.set(code, { id: p.id, userId: u.id })
  }
  const mem = await prisma.user.create({ data: { nickname: 'rwmemqq' }, select: { id: true } })
  await prisma.account.create({ data: { userId: mem.id, type: 'oauth', provider: 'kakao', providerAccountId: 'rw-mem' } })
  const idByKey = new Map<string, string>()
  for (const p of POSTS) {
    const a = personaOf.get(p.personaCode)!
    const row = await prisma.post.create({
      data: {
        boardType: 'FREE', title: p.title, content: `본문 ${p.key} — 요즘 이런 일이 있었어요.`, status: 'PUBLISHED', source: 'SYSTEM',
        authorId: a.userId, personaId: a.id, publishAt: p.publishAt, createdAt: p.createdAt,
      },
      select: { id: true },
    })
    idByKey.set(p.key, row.id)
    for (const c of p.comments) {
      const by = c.personaCode === null ? null : personaOf.get(c.personaCode)!
      await prisma.comment.create({
        data: {
          postId: row.id, content: c.content, createdAt: c.createdAt, isDeleted: c.isDeleted,
          ...(by === null ? { authorId: mem.id, commentOrigin: 'MEMBER' as const } : { authorId: by.userId, personaId: by.id, commentOrigin: 'PERSONA' as const, source: 'SYSTEM' as const }),
        },
      })
    }
  }
  const keyById = new Map([...idByKey].map(([k, id]) => [id, k]))
  // 🔴 실제 DB 에서는 Persona 카드 전체 읽기를 Prisma 질의 훅으로 센다(`$extends` · persona.findMany 중 voiceCore 를 고르는 것)
  const spy = { personaFull: 0 }
  const counted = prisma.$extends({
    query: {
      persona: {
        findMany: async ({ args, query }) => {
          if (args.select !== undefined && args.select !== null && 'voiceCore' in args.select) spy.personaFull += 1
          return query(args)
        },
      },
    },
  }) as unknown as PrismaClient
  return {
    prisma: counted, spy,
    idOf: (k) => idByKey.get(k) ?? `missing:${k}`, keyOf: (id) => keyById.get(id) ?? `unknown:${id}`,
    publishPersonaComment: async (postKey, code, content) => {
      const by = personaOf.get(code)!
      await prisma.comment.create({ data: { postId: idByKey.get(postKey)!, content, authorId: by.userId, personaId: by.id, commentOrigin: 'PERSONA', source: 'SYSTEM' } })
    },
    close: async () => { await prisma.$disconnect() },
  }
}

// ─────────────────────────────────────────────────────────
// 검사 — 두 백엔드가 같은 문장을 통과해야 한다
// ─────────────────────────────────────────────────────────
const b = DB_MODE ? await dbBackend() : await fakeBackend()
console.log(`\n══ 댓글 러너 읽기 창 검사 (${DB_MODE ? '격리 Postgres · 실제 SQL' : '가짜 Prisma'}) ══\n`)
const windowStart = new Date(NOW.getTime() - 7 * 24 * H)
const runner = () => M.makeDbTargetSource({ prisma: b.prisma, windowStart, now: NOW, runnerRound: { stats: M.emptyRunnerReadStats() } })
const full = () => M.makeDbTargetSource({ prisma: b.prisma, windowStart, now: NOW })

const windowKeys = (await runner().posts()).map((p) => b.keyOf(p.id))
const fullKeys = (await full().posts()).map((p) => b.keyOf(p.id))
check('① 창 안 집합 = {1시간 · 7시간 · 9시간(여유 안) · 11시간+최근 실회원 댓글 · 공개 시각 없음(만든 지 1시간)}',
  sameSet(windowKeys, WINDOW_IN), `읽음 ${windowKeys.join(',')}`)
check('② 창 밖은 읽지 않는다 — 11시간 · 30일 · Persona 댓글만 · 25시간 전 실회원 댓글 · 지운 실회원 댓글',
  WINDOW_OUT.every((k) => !windowKeys.includes(k)), `읽음 ${windowKeys.join(',')}`)
check('④-0 인자 생략(손 CLI)은 공개 글 전부를 읽는다', sameSet(fullKeys, POSTS.map((p) => p.key)), `읽음 ${fullKeys.join(',')}`)

{
  const ownTitlesOf = await M.readOwnPostTitles(b.prisma)
  const t = ownTitlesOf('P01', b.idOf('h1'))
  check('③ 「내가 쓴 글」 제목은 창 밖 30일 전 글까지 돌려준다', t.includes('글 d30'), t.join(' · '))
  check('③-2 지금 글은 빼고 · 다른 사람 글은 넣지 않는다',
    !t.includes('글 h1') && t.includes('글 h7') && !t.includes('글 h9'), t.join(' · '))
  check('③-3 만든 순서(옛 읽기의 실제 순서) — 30일 전 글이 7시간 글보다 앞', t.indexOf('글 d30') < t.indexOf('글 h7'), t.join(' · '))
}

{
  const nowMs = NOW.getTime()
  const fullCand = (await autoLaneTargetSource(full(), nowMs).posts()).map((p) => b.keyOf(p.id))
  const winCand = (await autoLaneTargetSource(runner(), nowMs).posts()).map((p) => b.keyOf(p.id))
  check('④ 첫 댓글 후보 집합이 전체 읽기와 같다', sameSet(fullCand, winCand), `전체 ${fullCand.join(',')} · 창 ${winCand.join(',')}`)
  check('④-2 그 집합은 비어 있지 않다(빈 집합끼리 같은 것은 증명이 아니다)', fullCand.includes('h1') && fullCand.includes('h7'), fullCand.join(','))
}

{
  // ⑤ 한 회차 — 첫 댓글 라운드 1 · 라운드 2 · 추가 댓글이 같은 source 의 personas() 를 부른다
  const stats = M.emptyRunnerReadStats()
  const src = M.makeDbTargetSource({ prisma: b.prisma, windowStart, now: NOW, runnerRound: { stats } })
  const before = b.spy.personaFull
  const first = await src.personas()
  await src.personas()
  const h7Before = (await src.posts()).find((p) => b.keyOf(p.id) === 'h7')
  // 회차 안 발행(sweep) — P02 가 방금 단 댓글을 다음 부름이 알아야 한다
  await b.publishPersonaComment('h7', 'P02', '방금 단 말이에요')
  const third = await src.personas()
  check('⑤ 한 회차 Persona 카드 전체 읽기 1번', b.spy.personaFull - before === 1, `전체 읽기 ${b.spy.personaFull - before}번`)
  check('⑤-2 그 뒤 부름은 새 댓글만 읽는다(회차 로그 숫자)', stats.personasFull === 1 && stats.personasDelta === 2, JSON.stringify(stats))
  const p02 = (xs: typeof first) => xs.find((x) => x.code === 'P02')?.comments.map((c) => c.content) ?? []
  check('⑤-3 회차 안에 막 달린 자기 댓글을 다음 부름이 안다(앞 댓글 표본 · ⑧ 재료가 낡지 않는다)',
    !p02(first).includes('방금 단 말이에요') && p02(third).includes('방금 단 말이에요'), p02(third).join(' · '))
  // 🔴 겹쳐 읽는 구간(여유 2시간) 안에 이미 아는 댓글이 있어야 이 문장이 무엇을 증명한다 — P01 의 1시간 전 댓글
  const all = (xs: typeof first) => xs.flatMap((x) => x.comments.map((c) => `${x.code}:${c.content}`))
  check('⑤-4 이미 아는 댓글을 두 번 넣지 않는다(겹쳐 읽는 구간의 1시간 전 댓글 포함)',
    all(first).includes('P01:맞아요 c-d30-p') && all(third).length === new Set(all(third)).size && all(third).length === all(first).length + 1,
    `${all(first).length} → ${all(third).length}`)
  const before2 = b.spy.personaFull
  const hand = full()
  await hand.personas(); await hand.personas()
  check('⑤-5 인자 생략(손 CLI)은 부를 때마다 전체를 읽는다(옛 동작)', b.spy.personaFull - before2 === 2, `${b.spy.personaFull - before2}번`)
  // 글은 회차 안에서도 부를 때마다 다시 읽는다 — 발행 뒤 판정이 낡은 댓글 수를 보지 않게
  const again = (await src.posts()).find((p) => b.keyOf(p.id) === 'h7')
  check('⑤-6 글은 부를 때마다 다시 읽는다 — 회차 안 발행 뒤 댓글 수가 새 값이다(첫 댓글을 또 만들거나 추가 댓글이 양보하지 않게)',
    h7Before?.comments.length === 0 && again?.comments.some((c) => c.content === '방금 단 말이에요') === true,
    `${h7Before?.comments.length} → ${again?.comments.length}`)
  const line = M.runnerReadLineOf(stats)
  check('⑤-7 회차 로그 한 줄에 읽은 글 수 · 바이트 · Persona 전체/새 댓글 횟수가 있다',
    /^COMMENT_READ posts=2x rows=\d+ bytes~\d+ \| personas full=1 delta=2 bytes~\d+$/.test(line), line)
}

await b.close()
console.log(`\n${fail === 0 ? '✅' : '❌'} 읽기 창 검사 — PASS ${pass} · FAIL ${fail}\n`)
process.exit(fail === 0 ? 0 : 1)
