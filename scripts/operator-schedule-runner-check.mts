#!/usr/bin/env tsx
/**
 * 예약 글 실행기 · 끝점 — 검사 (`src/lib/operator-schedule-tx.ts` · 정책 docs/operations/OPERATOR-LANE-POLICY.md)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-runner-check.mts
 *
 * 🔴 DB 를 켜지 않는다. 표 · 작성 기록 · 글은 가짜 DB 가 흉내 내고, 쓰기 tx 둘은 가짜 쓰기 함수로 바꿔 끼운다.
 *    가짜는 실제보다 강하지 않게 만든다 — 비교 후 쓰기는 `updatedAt` · `status` 둘 다 같을 때만 1 행, 아니면 0 행.
 *    실제 tx · 실제 표는 scripts/operator-schedule-db-check.mts(격리 DB)가 본다.
 * 🔴 `OPERATOR_SCHEDULE_TX_MODULE` 로 시험할 모듈 사본을 바꿔 끼운다(operator-schedule-runner-mutation 이 쓴다).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { PrismaClient } from '@prisma/client'

import type * as TxModule from '../src/lib/operator-schedule-tx'
import type { ComposeResult } from '../src/lib/operator-compose-tx'
import type { PlannedLine } from '../src/lib/operator-schedule'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const modulePath = process.env.OPERATOR_SCHEDULE_TX_MODULE ?? join(ROOT, 'src/lib/operator-schedule-tx.ts')
const T = (await import(modulePath)) as typeof TxModule
const { WRITABLE_BOARD_TYPES } = await import('../src/lib/board-registry')
const AGE_BOARDS = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS']
const BASE_BOARD = WRITABLE_BOARD_TYPES.find((t) => !AGE_BOARDS.includes(t))!

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — 실제 ${JSON.stringify(actual)} · 기대 ${JSON.stringify(want)}`}`)
}

const MIN = 60_000
/** 2026-12-04 12:00 KST */
const NOW = new Date(Date.UTC(2026, 11, 4, 3, 0))
const at = (min: number): Date => new Date(NOW.getTime() + min * MIN)
const SECRET = 'x'.repeat(40)

// ─────────────────────────────────────────────────────────
// 가짜 DB · 가짜 쓰기
// ─────────────────────────────────────────────────────────

type FakeRow = {
  id: string; status: string; boardType: string; title: string; contentHtml: string; authorPersonaId: string
  publishAt: Date; script: unknown; tagSlugs: string[]; postId: string | null; createdById: string
  updatedAt: Date; nextStepAt: Date | null; error: string | null
}

const clone = <V,>(v: V): V => structuredClone(v)

function makeDb(rows: FakeRow[], opts: { logs?: Record<string, string>; posts?: string[]; beforeUpdate?: (r: FakeRow) => void } = {}) {
  const logs = new Map(Object.entries(opts.logs ?? {}))
  const posts = new Set(opts.posts ?? [])
  let updates = 0
  const db = {
    scheduledThread: {
      findMany: async (args: { where: { status: string; nextStepAt: { lte: Date } }; take: number; orderBy?: Record<string, 'asc' | 'desc'>[] }) => {
        if (args.where.status !== 'SCHEDULED' || !(args.where.nextStepAt?.lte instanceof Date)) throw new Error('조회 조건이 다르다')
        // 🔴 정렬은 호출이 준 orderBy 그대로(없으면 넣은 순서) — 가짜가 스스로 정렬하면 실행기의 순서 결함을 덮는다
        const keyOf = (r: FakeRow, k: string): number | string => {
          const v = (r as unknown as Record<string, unknown>)[k]
          return v instanceof Date ? v.getTime() : String(v)
        }
        const order = args.orderBy ?? []
        return rows
          .filter((r) => r.status === 'SCHEDULED' && r.nextStepAt !== null && r.nextStepAt.getTime() <= args.where.nextStepAt.lte.getTime())
          .sort((a, b) => {
            for (const o of order) {
              const [k, dir] = Object.entries(o)[0]!
              const x = keyOf(a, k)
              const y = keyOf(b, k)
              if (x !== y) return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1)
            }
            return 0
          })
          .slice(0, args.take)
          .map((r) => clone(r))
      },
      findUnique: async (args: { where: { id?: string; requestKey?: string } }) => {
        const r = rows.find((x) => (args.where.id !== undefined ? x.id === args.where.id : (x as FakeRow & { requestKey?: string }).requestKey === args.where.requestKey))
        return r ? clone(r) : null
      },
      create: async (args: { data: Record<string, unknown> }) => {
        const key = args.data.requestKey as string
        if (rows.some((x) => (x as FakeRow & { requestKey?: string }).requestKey === key)) throw Object.assign(new Error('unique'), { code: 'P2002' })
        const r = { ...(clone(args.data) as unknown as FakeRow), id: `new-${rows.length}`, updatedAt: new Date(), error: null, postId: null }
        rows.push(r)
        return { id: r.id }
      },
      updateMany: async (args: { where: { id: string; updatedAt?: Date; status?: string }; data: Record<string, unknown> }) => {
        const r = rows.find((x) => x.id === args.where.id)
        if (!r) return { count: 0 }
        opts.beforeUpdate?.(r)
        // 🔴 실제와 같다 — 조건에 없는 칸은 비교하지 않는다(조건을 빼면 덮어쓴다)
        if (args.where.updatedAt !== undefined && r.updatedAt.getTime() !== args.where.updatedAt.getTime()) return { count: 0 }
        if (args.where.status !== undefined && r.status !== args.where.status) return { count: 0 }
        Object.assign(r, clone(args.data))
        updates += 1
        return { count: 1 }
      },
    },
    operatorWriteLog: {
      findUnique: async (args: { where: { requestKey: string } }) => {
        const t = logs.get(args.where.requestKey)
        return t === undefined ? null : { targetId: t }
      },
    },
    post: {
      findUnique: async (args: { where: { id: string } }) => (posts.has(args.where.id) ? { id: args.where.id } : null),
    },
  }
  return { db: db as unknown as PrismaClient, logs, posts, updates: () => updates }
}

type PostCall = Parameters<TxModule.ScheduleWriters['post']>[1]
type CommentCall = Parameters<TxModule.ScheduleWriters['comment']>[1]

function makeWriters(plan: { post?: (c: PostCall) => ComposeResult; comment?: (c: CommentCall) => ComposeResult } = {}) {
  const posts: PostCall[] = []
  const comments: CommentCall[] = []
  let seq = 0
  const writers: TxModule.ScheduleWriters = {
    post: async (_db, input) => {
      posts.push(input)
      return plan.post?.(input) ?? { kind: 'created', targetId: `post-${++seq}`, postId: `post-${seq}`, boardType: input.boardType }
    },
    comment: async (_db, input) => {
      comments.push(input)
      return plan.comment?.(input) ?? { kind: 'created', targetId: `cmt-${++seq}`, postId: input.postId, boardType: BASE_BOARD }
    },
  }
  return { writers, posts, comments }
}

const line = (over: Partial<PlannedLine> & { at: string }): PlannedLine => ({
  body: '저도 그 마음 알아요 정말로요', replyTo: null, byAuthor: false,
  personaId: 'pc1', pvCode: 'PV11', userId: 'uc1', nickname: '댓글러',
  commentId: null, skipped: null, ...over,
})

const row = (over: Partial<FakeRow> = {}): FakeRow => ({
  id: 'r1', status: 'SCHEDULED', boardType: BASE_BOARD, title: '저녁 메뉴 고민',
  contentHtml: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p>', authorPersonaId: 'pa',
  publishAt: at(-10), script: [], tagSlugs: ['menopause'], postId: null, createdById: 'admin',
  updatedAt: new Date(Date.UTC(2026, 11, 4, 0, 0)), nextStepAt: at(-10), error: null, ...over,
})

const SCRIPT3 = (): PlannedLine[] => [
  line({ at: at(-5).toISOString(), personaId: 'pc1' }),
  line({ at: at(-3).toISOString(), personaId: 'pc2', replyTo: 0 }),
  line({ at: at(+20).toISOString(), personaId: 'pa', replyTo: 0, byAuthor: true }),
]

// ─────────────────────────────────────────────────────────
console.log('\n① 끝점 — 비밀 · 환경(S4) · 실행')
{
  let runs = 0
  const run = async (): Promise<TxModule.ScheduleRunReport> => {
    runs += 1
    return { rows: 0, posts: 0, comments: 0, recovered: 0, skipped: 0, failed: 0, retried: 0, deferred: 0, conflicts: 0, done: 0 }
  }
  const call = (authorization: string | null, secret: string | undefined, vercelEnv: string | undefined) =>
    T.handleOperatorScheduleRequest({ authorization, secret, vercelEnv, run })
  expect('비밀 없음 → 401 · 실행 0', [(await call(null, SECRET, 'production')).status, runs], [401, 0])
  expect('틀린 비밀 → 401 · 실행 0', [(await call(`Bearer ${'y'.repeat(40)}`, SECRET, 'production')).status, runs], [401, 0])
  expect('서버 비밀이 짧음(32자 미만) → 401', (await call('Bearer short', 'short', 'production')).status, 401)
  expect('🔴 비밀 확인이 환경 확인보다 먼저(preview 라도 비밀 없으면 401)', (await call(null, SECRET, 'preview')).status, 401)
  const pv = await call(`Bearer ${SECRET}`, SECRET, 'preview')
  expect('🔴 S4 — preview → 200 · 실행 0', [pv.status, pv.body, runs], [200, { ok: true, ran: false, reason: 'NOT_PRODUCTION' }, 0])
  expect('🔴 S4 — 환경 모름(로컬) → 실행 0', [(await call(`Bearer ${SECRET}`, SECRET, undefined)).status, runs], [200, 0])
  const pr = await call(`Bearer ${SECRET}`, SECRET, 'production')
  expect('production → 200 · 실행 1', [pr.status, pr.body?.ran, runs], [200, true, 1])
  const boom = await T.handleOperatorScheduleRequest({
    authorization: `Bearer ${SECRET}`, secret: SECRET, vercelEnv: 'production', run: async () => { throw new Error('db down') },
  })
  expect('실행 실패 → 500(이유 숨김)', [boom.status, boom.body], [500, { ok: false }])
}

console.log('\n② 대본 칸 읽기')
{
  expect('바른 대본', T.parseScheduleScript(SCRIPT3())?.length, 3)
  expect('배열 아님 → null', T.parseScheduleScript({}), null)
  expect('답글이 뒤 줄을 가리킴 → null', T.parseScheduleScript([line({ at: at(1).toISOString(), replyTo: 0 })]), null)
  expect('칸 빠짐(personaId) → null', T.parseScheduleScript([{ ...line({ at: at(1).toISOString() }), personaId: undefined }]), null)
  expect('시각 깨짐 → null', T.parseScheduleScript([line({ at: 'nope' })]), null)
  expect('requestKey 모양(O2)', [T.scheduleRequestKey.post('r9'), T.scheduleRequestKey.line('r9', 3)], ['sched:r9:post', 'sched:r9:c3'])
}

console.log('\n③ 한 행 — 글 → 댓글 → 답글 → 때가 안 된 줄에서 멈춤 → 다음 실행이 마저 → DONE')
{
  const rows = [row({ script: SCRIPT3() })]
  const f = makeDb(rows)
  const w = makeWriters()
  const r1 = await T.runDueSchedules(f.db, NOW, { writers: w.writers })
  expect('글 1 · 댓글 2 · 아직 SCHEDULED', [r1.posts, r1.comments, rows[0]!.status], [1, 2, 'SCHEDULED'])
  expect('🔴 글 requestKey · 글쓴이 · 만든 사람 · 태그', [w.posts[0]?.requestKey, w.posts[0]?.personaId, w.posts[0]?.actorUserId, w.posts[0]?.tagSlugs], ['sched:r1:post', 'pa', 'admin', ['menopause']])
  expect('댓글 requestKey · 댓글러 · 글', w.comments.map((c) => [c.requestKey, c.personaId, c.postId, c.parentId ?? null]),
    [['sched:r1:c0', 'pc1', 'post-1', null], ['sched:r1:c1', 'pc2', 'post-1', 'cmt-2']])
  const s1 = rows[0]!.script as PlannedLine[]
  expect('대본에 쓴 id 를 채움 · 남은 줄은 비움', s1.map((l) => l.commentId), ['cmt-2', 'cmt-3', null])
  expect('🔴 nextStepAt = 다음 안 쓴 줄 시각', rows[0]!.nextStepAt?.toISOString(), at(20).toISOString())
  const r2 = await T.runDueSchedules(f.db, NOW, { writers: w.writers })
  expect('🔴 같은 시각 다시 실행 → 집은 행 0 · 쓰기 0', [r2.rows, w.posts.length + w.comments.length], [0, 3])
  const r3 = await T.runDueSchedules(f.db, at(21), { writers: w.writers })
  expect('글쓴이 답글 — 글쓴이 Persona · 부모 = 0번 줄', [w.comments[2]?.personaId, w.comments[2]?.parentId], ['pa', 'cmt-2'])
  expect('끝 → DONE · nextStepAt null', [r3.done, rows[0]!.status, rows[0]!.nextStepAt], [1, 'DONE', null])
  const r4 = await T.runDueSchedules(f.db, at(500), { writers: w.writers })
  expect('DONE 행은 다시 안 집음', [r4.rows, w.posts.length + w.comments.length], [0, 4])
}

console.log('\n④ 때 · 상태 · 순서')
{
  const rows = [row({ id: 'late', publishAt: at(30), nextStepAt: at(30) })]
  const f = makeDb(rows)
  const w = makeWriters()
  const r = await T.runDueSchedules(f.db, NOW, { writers: w.writers })
  expect('🔴 때 안 된 행 → 조회 0 · 쓰기 0', [r.rows, w.posts.length], [0, 0])

  const stale = [row({ id: 'stale', publishAt: at(30), nextStepAt: at(-1) })]
  const f2 = makeDb(stale)
  const r2 = await T.runDueSchedules(f2.db, NOW, { writers: w.writers })
  expect('nextStepAt 이 어긋난 행 → 쓰기 0 · nextStepAt 을 글 시각으로 맞춤', [r2.rows, w.posts.length, stale[0]!.nextStepAt?.toISOString()], [1, 0, at(30).toISOString()])

  const cancelled = [row({ id: 'c', status: 'CANCELLED' })]
  const r3 = await T.runDueSchedules(makeDb(cancelled).db, NOW, { writers: w.writers })
  expect('CANCELLED 행은 안 집음', [r3.rows, w.posts.length], [0, 0])

  const two = [row({ id: 'b', nextStepAt: at(-1) }), row({ id: 'a', nextStepAt: at(-9) })]
  const w2 = makeWriters()
  await T.runDueSchedules(makeDb(two).db, NOW, { writers: w2.writers })
  expect('오래된 걸음 먼저', w2.posts.map((p) => p.requestKey), ['sched:a:post', 'sched:b:post'])

  const many = [row({ id: 'm', script: Array.from({ length: 30 }, (_v, i) => line({ at: at(-9 + i * 0.1).toISOString(), personaId: `pc${i}` })) })]
  const w3 = makeWriters()
  const r4 = await T.runDueSchedules(makeDb(many).db, NOW, { writers: w3.writers })
  expect(`🔴 한 번 상한 ${T.SCHEDULE_RUN_MAX_STEPS} 걸음`, [w3.posts.length + w3.comments.length, r4.posts + r4.comments], [T.SCHEDULE_RUN_MAX_STEPS, T.SCHEDULE_RUN_MAX_STEPS])
  expect('상한 값 = 20', T.SCHEDULE_RUN_MAX_STEPS, 20)
}

console.log('\n⑤ S2 — 글쓴이 자격 상실 → FAILED · 댓글러 상실 → 그 줄만 건너뜀')
{
  const rows = [row({ script: SCRIPT3() })]
  const w = makeWriters({ post: () => ({ kind: 'blocked', message: '활동 중인 Persona 만 씁니다(status=paused).' }) })
  const r = await T.runDueSchedules(makeDb(rows).db, NOW, { writers: w.writers })
  expect('🔴 FAILED · 이유 · nextStepAt null · 댓글 0', [rows[0]!.status, rows[0]!.error?.startsWith('글쓴이 자격(S2)'), rows[0]!.nextStepAt, w.comments.length, r.failed], ['FAILED', true, null, 0, 1])

  const rows2 = [row({ script: SCRIPT3() })]
  const w2 = makeWriters({ comment: (c) => (c.personaId === 'pc1' ? { kind: 'blocked', message: '활동 중인 Persona 만 씁니다(status=paused).' } : { kind: 'created', targetId: 'x', postId: c.postId, boardType: BASE_BOARD }) })
  await T.runDueSchedules(makeDb(rows2).db, at(30), { writers: w2.writers })
  const s = rows2[0]!.script as PlannedLine[]
  expect('🔴 댓글러 상실 줄 → skipped(이유) · 그 답글 · 글쓴이 답글 → PARENT_SKIPPED(쓰기 0)', [s.map((l) => l.skipped), w2.comments.length],
    [['활동 중인 Persona 만 씁니다(status=paused).', 'PARENT_SKIPPED', 'PARENT_SKIPPED'], 1])
  expect('모든 줄 끝 → DONE', rows2[0]!.status, 'DONE')

  const bad = [row({ title: '레몬테라스 이야기 들어 보셨어요', script: SCRIPT3() })]
  const w3 = makeWriters()
  await T.runDueSchedules(makeDb(bad).db, NOW, { writers: w3.writers })
  expect('🔴 글 재검사(출처 카페 이름) → FAILED · 쓰기 0', [bad[0]!.status, bad[0]!.error?.startsWith('S2 글 재검사'), w3.posts.length], ['FAILED', true, 0])

  const dirty = [row({ contentHtml: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p><script>alert(1)</script>' })]
  const w4 = makeWriters()
  await T.runDueSchedules(makeDb(dirty).db, NOW, { writers: w4.writers })
  expect('🔴 본문 정리(sanitize)를 지난 값으로 씀', [w4.posts.length, /<script/i.test(w4.posts[0]?.content ?? '<script')], [1, false])

  const badBoard = [row({ boardType: 'MAGAZINE' })]
  const w5 = makeWriters()
  await T.runDueSchedules(makeDb(badBoard).db, NOW, { writers: w5.writers })
  expect('🔴 쓸 수 없는 게시판 → FAILED · 쓰기 0', [badBoard[0]!.status, w5.posts.length], ['FAILED', 0])

  const badLine = [row({ postId: 'p0', script: [line({ at: at(-1).toISOString(), body: '어제 82cook 에서 본 이야기 맞아요' })] })]
  const w6 = makeWriters()
  await T.runDueSchedules(makeDb(badLine).db, NOW, { writers: w6.writers })
  expect('🔴 줄 재검사(출처 카페 이름) → 그 줄 skipped · 쓰기 0', [(badLine[0]!.script as PlannedLine[])[0]!.skipped?.startsWith('S2 줄 재검사'), w6.comments.length], [true, 0])

  const broken = [row({ script: [{ body: 1 }] })]
  const w7 = makeWriters()
  await T.runDueSchedules(makeDb(broken).db, NOW, { writers: w7.writers })
  expect('대본 칸 깨짐 → FAILED · 쓰기 0', [broken[0]!.status, w7.posts.length], ['FAILED', 0])
}

console.log('\n⑥ 🔴 유실 복구 — duplicate 를 받으면 작성 기록에서 id 를 채우고 이어 간다(두 번 쓰기 0)')
{
  const rows = [row({ script: SCRIPT3() })]
  const f = makeDb(rows, { logs: { 'sched:r1:post': 'p-lost', 'sched:r1:c0': 'c-lost' }, posts: ['p-lost'] })
  const dup: ComposeResult = { kind: 'duplicate', message: '이미' }
  const w = makeWriters({ post: () => dup, comment: (c) => (c.requestKey === 'sched:r1:c0' ? dup : { kind: 'created', targetId: 'c1', postId: c.postId, boardType: BASE_BOARD }) })
  const r = await T.runDueSchedules(f.db, NOW, { writers: w.writers })
  const s = rows[0]!.script as PlannedLine[]
  expect('글 · 0번 줄 복구 · 1번 줄은 복구한 글 · 부모로 씀', [rows[0]!.postId, s[0]!.commentId, w.comments[1]?.postId, w.comments[1]?.parentId], ['p-lost', 'c-lost', 'p-lost', 'c-lost'])
  expect('복구 셈 2 · 새로 쓴 셈(글 0 · 댓글 1)', [r.recovered, r.posts, r.comments], [2, 0, 1])

  const noLog = [row()]
  await T.runDueSchedules(makeDb(noLog).db, NOW, { writers: makeWriters({ post: () => dup }).writers })
  expect('기록 없는 duplicate → FAILED(그 자리에서 영원히 돌지 않음)', noLog[0]!.status, 'FAILED')
  const gone = [row()]
  await T.runDueSchedules(makeDb(gone, { logs: { 'sched:r1:post': 'p-del' } }).db, NOW, { writers: makeWriters({ post: () => dup }).writers })
  expect('기록의 글이 지워짐 → FAILED(postId 를 없는 글로 채우지 않음)', [gone[0]!.status, gone[0]!.postId], ['FAILED', null])
}

console.log('\n⑦ 일시 오류 · 쉼 창 · 겹친 실행')
{
  const rows = [row({ script: SCRIPT3() })]
  const before = clone(rows[0]!)
  const f = makeDb(rows)
  const r = await T.runDueSchedules(f.db, NOW, { writers: makeWriters({ post: () => ({ kind: 'error', message: 'x' }) }).writers })
  expect('🔴 일시 오류 → 행 그대로(다음 실행이 다시) · 갱신 0', [r.retried, f.updates(), rows[0]!.status, rows[0]!.updatedAt.getTime()], [1, 0, 'SCHEDULED', before.updatedAt.getTime()])

  // 07:00 KST — Persona 목소리 쉼 창(06:30~08:30) 안
  const QUIET = new Date(Date.UTC(2026, 11, 3, 22, 0))
  const qrows = [row({ publishAt: new Date(QUIET.getTime() - 20 * MIN), nextStepAt: new Date(QUIET.getTime() - 20 * MIN),
    script: [line({ at: new Date(QUIET.getTime() - 5 * MIN).toISOString() })] })]
  const wq = makeWriters()
  const rq = await T.runDueSchedules(makeDb(qrows).db, QUIET, { writers: wq.writers })
  expect('🔴 쉼 창 — 글은 쓰고 댓글은 미룸(건너뛰지 않음)', [wq.posts.length, wq.comments.length, rq.deferred, (qrows[0]!.script as PlannedLine[])[0]!.skipped], [1, 0, 1, null])
  const rq2 = await T.runDueSchedules(makeDb(qrows).db, new Date(QUIET.getTime() + 95 * MIN), { writers: wq.writers })
  expect('창이 끝나면 그 줄을 씀', [rq2.comments, wq.comments.length], [1, 1])

  // 겹친 실행 — 읽은 뒤 다른 실행이 먼저 행을 고쳤다
  const crows = [row({ script: SCRIPT3() })]
  let bumped = false
  const fc = makeDb(crows, { beforeUpdate: (x) => { if (!bumped) { bumped = true; x.updatedAt = new Date(x.updatedAt.getTime() + 5) } } })
  const wc = makeWriters()
  const rc = await T.runDueSchedules(fc.db, NOW, { writers: wc.writers })
  expect('🔴 비교 후 쓰기 — 남이 고친 행을 덮지 않음 · 그 행에서 손 뗌', [rc.conflicts, crows[0]!.postId, wc.comments.length], [1, null, 0])

  const xrows = [row({ script: SCRIPT3() })]
  const fx = makeDb(xrows, { beforeUpdate: (x) => { x.status = 'CANCELLED' } })
  const rx = await T.runDueSchedules(fx.db, NOW, { writers: makeWriters().writers })
  expect('🔴 취소된 행에 대본을 쓰지 않음(SCHEDULED 조건)', [rx.conflicts, xrows[0]!.status, xrows[0]!.postId], [1, 'CANCELLED', null])
}

console.log('\n⑦-b 오래 이어진 일시 오류 · 저장 시각 · 취소 뒤 복구')
{
  const err = (): ComposeResult => ({ kind: 'error', message: 'x' })
  const rows = [row({ script: SCRIPT3() })]
  const r59 = await T.runDueSchedules(makeDb(rows).db, at(-10 + 59), { writers: makeWriters({ post: err }).writers })
  expect('글 때 + 59분 일시 오류 → 아직 다시 시도(SCHEDULED)', [r59.retried, rows[0]!.status], [1, 'SCHEDULED'])
  const r61 = await T.runDueSchedules(makeDb(rows).db, at(-10 + 61), { writers: makeWriters({ post: err }).writers })
  expect('🔴 글 때 + 61분 일시 오류 → FAILED(STEP_STALE)', [r61.failed, rows[0]!.status, rows[0]!.error?.startsWith('STEP_STALE')], [1, 'FAILED', true])
  expect('상한 값 = 60분', T.SCHEDULE_STEP_STALE_MS, 60 * MIN)
  const crow = [row({ postId: 'p0', script: [line({ at: at(-70).toISOString() })] })]
  await T.runDueSchedules(makeDb(crow).db, NOW, { writers: makeWriters({ comment: err }).writers })
  expect('🔴 줄 때 + 70분 일시 오류 → FAILED(줄 시각 기준)', [crow[0]!.status, crow[0]!.error?.includes('0번 줄')], ['FAILED', true])

  const plan = {
    input: { boardType: BASE_BOARD, title: '제목입니다', content: '<p>본문</p>', tagSlugs: [], criteria: { ageBands: [], children: 'any', work: 'any' }, date: '2026-12-04', timeBand: 'afternoon', window: { startMs: 0, endMs: 0 }, script: [], hasImage: false },
    seed: 's', author: { personaId: 'pa', code: 'P01', pvCode: 'PV01', userId: 'ua', nickname: 'n' }, authorAutoPostedToday: false,
    publishAt: at(-1).toISOString(), lines: [],
  } as unknown as Parameters<typeof T.saveScheduledThread>[1]
  const srows: FakeRow[] = []
  const fs = makeDb(srows)
  const past = await T.saveScheduledThread(fs.db, plan, { requestKey: 'k1', createdById: 'admin', now: NOW })
  expect('🔴 글 시각이 지난 미리보기 저장 → 거절(PUBLISH_AT_PASSED) · 행 0', [past.kind, past.kind === 'error' ? past.code : null, srows.length], ['error', 'PUBLISH_AT_PASSED', 0])
  const same = await T.saveScheduledThread(fs.db, { ...plan, publishAt: NOW.toISOString() }, { requestKey: 'k1', createdById: 'admin', now: NOW })
  expect('글 시각 = 지금 → 거절(경계)', same.kind, 'error')
  const ok = await T.saveScheduledThread(fs.db, { ...plan, publishAt: at(30).toISOString() }, { requestKey: 'k1', createdById: 'admin', now: NOW })
  expect('미래 → 저장 · nextStepAt = 글 시각', [ok.kind, srows.length, srows[0]?.nextStepAt?.toISOString()], ['created', 1, at(30).toISOString()])
  const late = await T.saveScheduledThread(fs.db, plan, { requestKey: 'k1', createdById: 'admin', now: NOW })
  expect('이미 저장된 키 · 그 사이 시각이 지남 → 앞 행(duplicate)', [late.kind, late.kind === 'duplicate' ? late.id : null], ['duplicate', srows[0]?.id])

  const crows = [row({ script: SCRIPT3() })]
  const fc = makeDb(crows, { logs: { 'sched:r1:post': 'p-out', 'sched:r1:c0': 'c-out' }, posts: ['p-out'] })
  const c = await T.cancelScheduledThread(fc.db, 'r1')
  const cs = crows[0]!.script as PlannedLine[]
  expect('🔴 취소 → CANCELLED · 이미 나간 글 · 줄을 기록에서 채움 · 안 나간 줄은 비움', [c.kind, crows[0]!.status, crows[0]!.postId, cs.map((l) => l.commentId), crows[0]!.nextStepAt],
    ['cancelled', 'CANCELLED', 'p-out', ['c-out', null, null], null])
  const c2 = await T.cancelScheduledThread(fc.db, 'r1')
  expect('이미 취소된 행 → not-scheduled', c2.kind, 'not-scheduled')
  const grows = [row({ script: SCRIPT3() })]
  await T.cancelScheduledThread(makeDb(grows, { logs: { 'sched:r1:post': 'p-del' } }).db, 'r1')
  expect('기록의 글이 지워짐 → postId 를 채우지 않음', grows[0]!.postId, null)
}

console.log('\n⑧ 변경 얹기 · 소스 계약')
{
  const base = { status: 'SCHEDULED' as const, publishAt: at(-10), postId: 'p', script: SCRIPT3() }
  const done = T.applyScheduleChange({ ...base, script: [SCRIPT3()[0]!] }, { kind: 'comment', line: 0, commentId: 'c' })
  expect('마지막 줄 → DONE · null', [done.status, done.nextStepAt], ['DONE', null])
  const failed = T.applyScheduleChange(base, { kind: 'fail', error: 'e' })
  expect('fail → FAILED · null · 이유', [failed.status, failed.nextStepAt, failed.error], ['FAILED', null, 'e'])

  const route = readFileSync(join(ROOT, 'src/app/api/internal/operator-schedule/route.ts'), 'utf8')
  const tx = readFileSync(modulePath, 'utf8')
  const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) as { crons: { path: string; schedule: string }[] }
  expect('🔴 cron 1분 · 이 끝점', vercel.crons.filter((c) => c.path === '/api/internal/operator-schedule').map((c) => c.schedule), ['* * * * *'])
  expect('끝점 = 판정 함수 하나 · CRON_SECRET · VERCEL_ENV · 동적 · 60초',
    [/handleOperatorScheduleRequest\(/.test(route), /secret: process\.env\.CRON_SECRET/.test(route), /vercelEnv: process\.env\.VERCEL_ENV/.test(route),
      /export const dynamic = 'force-dynamic'/.test(route), /export const maxDuration = 60/.test(route)], [true, true, true, true, true])
  expect('끝점은 쓰기를 직접 하지 않음(prisma 쓰기 호출 0)', /prisma\.\w+\.(create|update|delete|upsert)/.test(route), false)
  expect('🔴 끝점 판정은 기존 비밀 검증 함수 재사용', /validCleanupAuthorization\(args\.authorization, args\.secret\)/.test(tx), true)
  expect('쓰기 경로 = 운영 tx 둘(새 저장 모양 0)', [/post: createPersonaVoicePostTx, comment: createPersonaVoiceCommentTx/.test(tx), /\.(post|comment)\.create\(/.test(tx)], [true, false])
  expect('Raw SQL 0', /\$(queryRaw|executeRaw)/.test(tx), false)
}

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
