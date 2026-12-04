#!/usr/bin/env tsx
/**
 * 예약 글 — 실제 표 · 실제 tx · 실제 실행기 (격리 Postgres 전용)
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:<port>/soran_test DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway \
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-db-check.mts
 *
 * 보는 것:
 *   ① 저장(S1 그대로 · 이중 저장 1행) → 때 전 실행 0 → 글(PV 행 · OPERATOR 글 · personaId 없음 · 태그 OPERATOR · 기록)
 *      → 댓글 · 답글 · 글쓴이 답글(순서 · 부모 · OPERATOR) → DONE → 다시 실행 0
 *   ② 🔴 유실 복구 — 글 · 댓글을 쓴 뒤 대본 갱신이 끊긴 꼴 → 다음 실행이 기록에서 id 를 채움 · 두 번 쓰기 0
 *   ③ S2 — 글쓴이 자격 상실 → FAILED · 글 0 · PV 행 0 / 댓글러 상실 → 그 줄 skipped · 답글 PARENT_SKIPPED · 나머지 진행
 *   ④ 끝점 — 비밀 없음 401 · preview 무동작 · production 실행(실제 DB)
 *   ⑤ 겹친 실행 두 개 → 글 1 · 줄마다 댓글 1
 *   ⑥ 🔴 증명 경계 — 단계 증거 판정 · 자동 상한 셈 · Persona 댓글/글 · 활동 기록 · 큐 · 운영자 이름 목록 불변
 *   ⑦ 아침 보고(operator:schedule-status) — 실제 표에서 읽은 셈 · 읽기만(쓰기 0)
 *
 * 🔴 운영 DB 에 절대 붙이지 않는다 — 가드가 주소와 플래그를 확인한다. 끝나면(실패해도) 예약 행을 지운다 —
 *    다른 DB 검사의 wipe 가 Persona · User 를 지울 때 Restrict 에 걸리지 않게.
 */
import { PrismaClient } from '@prisma/client'

import type * as TxModule from '../src/lib/operator-schedule-tx'
import { previewSchedule, type PlannedLine, type ScheduleCandidate, type ScheduleInput, type SchedulePlan } from '../src/lib/operator-schedule'
import { AUTHOR_ROSTER } from '../src/lib/persona-cohort'
import { countCapUsage } from '../src/lib/persona-cap-usage'
import { readStageEvidenceFacts } from '../src/lib/stage-evidence-repo'
import { judgeStageEvidence } from '../src/lib/stage-evidence'
import { UNATTENDED_PUBLISH_DECIDED_BY } from '../src/lib/original-post-publish-tx'
import { OPERATOR_NAME_WRITER_WHERE } from '../src/lib/queries/operator-compose'
import { WRITABLE_BOARD_TYPES } from '../src/lib/board-registry'
import { readScheduleStatus } from './lib/operator-schedule-status.mjs'

/** 🔴 `OPERATOR_SCHEDULE_TX_MODULE` 로 실행기 사본을 바꿔 끼울 수 있다(격리 DB 변이 확인용) */
const txPath = process.env.OPERATOR_SCHEDULE_TX_MODULE ?? new URL('../src/lib/operator-schedule-tx.ts', import.meta.url).pathname
const { cancelScheduledThread, handleOperatorScheduleRequest, runDueSchedules, saveScheduledThread, scheduleRequestKey } = (await import(txPath)) as typeof TxModule

// ── 가드 ──────────────────────────────────────────────────────────────────
const URL_ = process.env.DATABASE_URL ?? ''
const problems: string[] = []
if ((process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') problems.push('SORAN_ISOLATED_DB=yes-throwaway 가 없다')
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\//.test(URL_)) problems.push('DATABASE_URL 이 localhost 주소가 아니다')
if (!/\/soran_test(\?|$)/.test(URL_)) problems.push('DATABASE_URL 의 DB 이름이 soran_test 가 아니다')
if (problems.length > 0) {
  console.error('🔴 격리 DB 가 아니다. 멈춘다.')
  for (const p of problems) console.error(`   · ${p}`)
  process.exit(2)
}

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — 실제 ${JSON.stringify(actual)} · 기대 ${JSON.stringify(want)}`}`)
}

const prisma = new PrismaClient()
const MIN = 60_000
const HOUR = 60 * MIN
const AGE_BOARDS = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS']
const BOARD = WRITABLE_BOARD_TYPES.find((t) => !AGE_BOARDS.includes(t))!
const SECRET = 's'.repeat(40)

async function wipe(): Promise<void> {
  await prisma.scheduledThread.deleteMany({})
  await prisma.autoReadyAudit.deleteMany({})
  await prisma.report.deleteMany({})
  await prisma.operatorWriteLog.deleteMany({})
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.personaApprovalQueue.deleteMany({})
  await prisma.personaActivityLog.deleteMany({})
  await prisma.originalPostApprovalQueue.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.tag.deleteMany({ where: { slug: { startsWith: 'sched-' } } })
  await prisma.userBlock.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

// ── 사람 ──────────────────────────────────────────────────────────────────
let codeAt = 0
type Seeded = ScheduleCandidate
async function persona(): Promise<Seeded> {
  const code = AUTHOR_ROSTER[codeAt++]!
  const user = await prisma.user.create({ data: { nickname: `${code}님` }, select: { id: true } })
  const p = await prisma.persona.create({
    data: { code, userId: user.id, status: 'active', ageBand: '40대 초반' },
    select: { id: true },
  })
  return {
    personaId: p.id, code, userId: user.id, nickname: `${code}님`, status: 'active', ageBand: '40대 초반',
    identity: null, accountCount: 0, providerId: null, pendingReports: 0,
  }
}

/** 내일(KST) 오후 — 지금보다 뒤 */
function tomorrowKst(): string {
  return new Date(Date.now() + 9 * HOUR + 24 * HOUR).toISOString().slice(0, 10)
}

const SCRIPT: ScheduleInput['script'] = [
  { body: '저도 어제 똑같이 끓였어요 반가워요', replyTo: null, byAuthor: false },
  { body: '된장찌개엔 애호박이 최고죠 정말로', replyTo: 0, byAuthor: false },
  { body: '맞아요 오늘도 한 냄비 했답니다 ㅎㅎ', replyTo: 0, byAuthor: true },
  { body: '저는 오늘 김치찌개 끓였어요 같이 먹어요', replyTo: null, byAuthor: false },
]

async function plan(people: Seeded[], seed: string, script = SCRIPT, tagSlugs: string[] = []): Promise<SchedulePlan> {
  const p = previewSchedule({
    boardType: BOARD,
    title: '저녁 메뉴 고민',
    content: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p>',
    tagSlugs,
    criteria: { ageBands: [], children: 'any', work: 'any' },
    date: tomorrowKst(),
    timeBand: 'afternoon',
    script,
    photoRightsConfirmed: false,
  }, { candidates: people, autoPostedToday: new Set(), seed, nowMs: Date.now() })
  if (!p.ok) throw new Error(`미리보기 실패: ${JSON.stringify(p)}`)
  return p.plan
}

async function rowOf(id: string) {
  const r = await prisma.scheduledThread.findUniqueOrThrow({ where: { id } })
  return { ...r, lines: r.script as unknown as PlannedLine[] }
}

async function counts() {
  const [posts, comments, logs, writers] = await Promise.all([
    prisma.post.count(), prisma.comment.count(), prisma.operatorWriteLog.count(), prisma.operatorWriter.count(),
  ])
  return { posts, comments, logs, writers }
}

/** 🔴 증명 경계 스냅 — 자동 레인이 보는 숫자 전부 */
async function proofSnap(personaIds: string[]) {
  const now = new Date()
  const kstDate = new Date(now.getTime() + 9 * HOUR).toISOString().slice(0, 10)
  const facts = await readStageEvidenceFacts(prisma, { kstDate, stage: 'd20', decision: null, now })
  const cap = await countCapUsage(prisma, personaIds, now, { withOpenQueue: true })
  const op = await prisma.operatorWriter.findMany({ where: OPERATOR_NAME_WRITER_WHERE, select: { code: true }, orderBy: { code: 'asc' } })
  return {
    verdict: JSON.stringify(judgeStageEvidence(kstDate, 'd20', facts, null)),
    cap: JSON.stringify([...cap.entries()].sort()),
    personaComments: await prisma.comment.count({ where: { OR: [{ commentOrigin: 'PERSONA' }, { personaId: { not: null } }] } }),
    personaPosts: await prisma.post.count({ where: { personaId: { not: null } } }),
    activity: await prisma.personaActivityLog.count(),
    commentQueue: await prisma.personaApprovalQueue.count(),
    postQueue: await prisma.originalPostApprovalQueue.count(),
    operatorNames: op.map((w) => w.code),
  }
}

async function main(): Promise<void> {
  console.log('\n🔵 operator-schedule-db-check 시작 (격리 확인됨)\n')
  await wipe()

  const admin = await prisma.user.create({ data: { nickname: '운영자', isAdmin: true }, select: { id: true } })
  await prisma.tag.create({ data: { slug: 'sched-on', label: '켠 태그', active: true } })
  await prisma.tag.create({ data: { slug: 'sched-off', label: '끈 태그', active: false } })
  const opUser = await prisma.user.create({ data: { nickname: 'OP01사용자' }, select: { id: true } })
  await prisma.operatorWriter.create({ data: { code: 'OP01', userId: opUser.id } })

  // 자동 레인 기준선 — 오늘 Persona 자동 글 1 · 활동 기록 1(증명 숫자가 0 이 아닌 채로 비교)
  const auto = await persona()
  const autoAt = new Date(Date.now() - HOUR)
  const autoPost = await prisma.post.create({
    data: {
      boardType: BOARD, title: '자동 글', content: '자동 레인 글', status: 'PUBLISHED', source: 'SYSTEM',
      authorId: auto.userId, personaId: auto.personaId, publishAt: autoAt, createdAt: autoAt,
    },
    select: { id: true },
  })
  await prisma.personaActivityLog.create({
    data: {
      personaId: auto.personaId, kind: 'post', targetId: autoPost.id, gateStatus: 'PASS',
      decidedBy: UNATTENDED_PUBLISH_DECIDED_BY, publishedAt: autoAt, createdAt: autoAt,
    },
  })

  const people = [await persona(), await persona(), await persona(), await persona()]
  const allIds = [auto.personaId, ...people.map((p) => p.personaId)]
  const proofBefore = await proofSnap(allIds)

  // ══ ① 저장 → 실행 ══════════════════════════════════════════════════════
  console.log('── ① 저장 · 때 전 0 · 글 · 댓글 · DONE · 다시 0')
  const p1 = await plan(people, 'seed-main', SCRIPT, ['sched-on', 'sched-off', 'sched-none'])
  const s1 = await saveScheduledThread(prisma, p1, { requestKey: 'save-1', createdById: admin.id, now: new Date() })
  const s1b = await saveScheduledThread(prisma, p1, { requestKey: 'save-1', createdById: admin.id, now: new Date() })
  expect('저장 1 · 같은 키 다시 저장 → duplicate(같은 행) · 행 1', [s1.kind, s1b.kind, s1b.kind === 'duplicate' && s1.kind === 'created' && s1b.id === s1.id, await prisma.scheduledThread.count()], ['created', 'duplicate', true, 1])
  if (s1.kind !== 'created') throw new Error('저장 실패')
  const id1 = s1.id
  const r0 = await rowOf(id1)
  expect('🔴 S1 — 고정값 그대로(글쓴이 · 글 시각 · 줄 사람 · 줄 시각) · nextStepAt = 글 시각',
    [r0.authorPersonaId, r0.publishAt.toISOString(), r0.lines.map((l) => [l.personaId, l.at]), r0.nextStepAt?.toISOString()],
    [p1.author.personaId, p1.publishAt, p1.lines.map((l) => [l.personaId, l.at]), p1.publishAt])

  const pub = new Date(p1.publishAt)
  const c0 = await counts()
  const before = await runDueSchedules(prisma, new Date(pub.getTime() - MIN))
  expect('🔴 글 시각 전 실행 → 집은 행 0 · 쓰기 0', [before.rows, await counts()], [0, c0])

  const atPost = await runDueSchedules(prisma, new Date(pub.getTime() + 1000))
  const r1 = await rowOf(id1)
  expect('글 시각 → 글 1 · 댓글 0(첫 줄은 3~9분 뒤)', [atPost.posts, atPost.comments, r1.postId !== null], [1, 0, true])
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: r1.postId! },
    select: { authorId: true, personaId: true, status: true, source: true, publishAt: true, boardType: true, operatorWriter: { select: { code: true } }, tags: { select: { source: true, tag: { select: { slug: true } } } } },
  })
  const author = people.find((p) => p.personaId === p1.author.personaId)!
  expect('🔴 O7 — 글쓴이 = 그 Persona User · 작성자 행 PV · personaId 없음 · 바로 공개(publishAt 없음)',
    [post.authorId, post.operatorWriter?.code, post.personaId, post.status, post.source, post.publishAt, post.boardType],
    [author.userId, `PV${author.code.slice(1)}`, null, 'PUBLISHED', 'USER', null, BOARD])
  expect('🔴 태그 — 켠 태그만 · source OPERATOR · 끈 · 없는 slug 는 버림', post.tags.map((t) => [t.tag.slug, t.source]), [['sched-on', 'OPERATOR']])
  const postLog = await prisma.operatorWriteLog.findUnique({ where: { requestKey: scheduleRequestKey.post(id1) }, select: { targetId: true, kind: true } })
  expect('O2 — 작성 기록 requestKey sched:<행>:post', [postLog?.kind, postLog?.targetId], ['post', r1.postId])
  expect('nextStepAt = 첫 줄 시각', r1.nextStepAt?.toISOString(), p1.lines[0]!.at)

  const last = new Date(Date.parse(p1.lines[p1.lines.length - 1]!.at) + 1000)
  const atAll = await runDueSchedules(prisma, last)
  const r2 = await rowOf(id1)
  expect('모든 줄 → 댓글 4 · DONE · nextStepAt null', [atAll.comments, r2.status, r2.nextStepAt], [4, 'DONE', null])
  const cmts = await prisma.comment.findMany({
    where: { postId: r2.postId! },
    orderBy: { createdAt: 'asc' },
    select: { id: true, parentId: true, authorId: true, personaId: true, commentOrigin: true, operatorWriter: { select: { code: true } } },
  })
  const ids = r2.lines.map((l) => l.commentId)
  expect('🔴 순서 = 대본 줄 순서', cmts.map((c) => c.id), ids)
  expect('🔴 부모 — 1 · 2번 줄은 0번 댓글에 · 0 · 3번은 최상위', cmts.map((c) => c.parentId), [null, ids[0], ids[0], null])
  expect('🔴 글쓴이 답글 = 글쓴이 User', cmts[2]?.authorId, author.userId)
  expect('🔴 전부 OPERATOR · personaId 없음 · PV 행', cmts.map((c) => [c.commentOrigin, c.personaId, c.operatorWriter?.code.startsWith('PV')]), cmts.map(() => ['OPERATOR', null, true]))
  expect('줄 작성 기록 requestKey sched:<행>:c<n>', (await prisma.operatorWriteLog.findMany({ where: { requestKey: { startsWith: `sched:${id1}:c` } }, select: { requestKey: true }, orderBy: { requestKey: 'asc' } })).map((l) => l.requestKey),
    [0, 1, 2, 3].map((n) => scheduleRequestKey.line(id1, n)))
  const c1 = await counts()
  const again = await runDueSchedules(prisma, new Date(last.getTime() + HOUR))
  expect('🔴 DONE 뒤 다시 실행 → 쓰기 0', [again.rows, await counts()], [0, c1])

  // ══ ② 유실 복구 ════════════════════════════════════════════════════════
  console.log('── ② 유실 복구 — 대본 갱신이 끊긴 꼴')
  const p2 = await plan(people, 'seed-loss', SCRIPT.slice(0, 2))
  const s2 = await saveScheduledThread(prisma, p2, { requestKey: 'save-2', createdById: admin.id, now: new Date() })
  if (s2.kind !== 'created') throw new Error('저장 실패')
  const pub2 = new Date(p2.publishAt)
  await runDueSchedules(prisma, new Date(pub2.getTime() + 1000))
  const lostPostId = (await rowOf(s2.id)).postId
  // 글은 썼는데 행 갱신이 끊긴 꼴로 되돌린다(시험 전용 · 격리 DB)
  await prisma.scheduledThread.update({ where: { id: s2.id }, data: { postId: null, nextStepAt: pub2 } })
  const ca = await counts()
  const rec = await runDueSchedules(prisma, new Date(pub2.getTime() + 2000))
  const rr = await rowOf(s2.id)
  expect('🔴 글 유실 → 기록에서 같은 글 id 로 복구 · 글 수 그대로', [rec.recovered, rec.posts, rr.postId === lostPostId, (await counts()).posts], [1, 0, true, ca.posts])
  const line0At = new Date(Date.parse(p2.lines[0]!.at) + 1000)
  await runDueSchedules(prisma, line0At)
  const lostCommentId = (await rowOf(s2.id)).lines[0]!.commentId
  const broken = (await rowOf(s2.id)).lines.map((l, i) => (i === 0 ? { ...l, commentId: null } : l))
  await prisma.scheduledThread.update({ where: { id: s2.id }, data: { script: broken, nextStepAt: new Date(p2.lines[0]!.at) } })
  const cb = await counts()
  const rec2 = await runDueSchedules(prisma, line0At)
  expect('🔴 댓글 유실 → 같은 댓글 id 로 복구 · 댓글 수 그대로', [rec2.recovered, rec2.comments, (await rowOf(s2.id)).lines[0]!.commentId === lostCommentId, (await counts()).comments], [1, 0, true, cb.comments])
  await runDueSchedules(prisma, new Date(Date.parse(p2.lines[1]!.at) + 1000))
  const r2done = await rowOf(s2.id)
  const reply = await prisma.comment.findUnique({ where: { id: r2done.lines[1]!.commentId ?? '' }, select: { parentId: true } })
  expect('복구 뒤 이어 쓴 답글의 부모 = 복구한 댓글 · DONE', [reply?.parentId === lostCommentId, r2done.status], [true, 'DONE'])

  // ══ ③ S2 ══════════════════════════════════════════════════════════════
  console.log('── ③ S2 — 글쓴이 · 댓글러 자격 상실')
  const g3 = [await persona(), await persona(), await persona(), await persona()]
  const p3 = await plan(g3, 'seed-author-lost', SCRIPT.slice(0, 1))
  const s3 = await saveScheduledThread(prisma, p3, { requestKey: 'save-3', createdById: admin.id, now: new Date() })
  if (s3.kind !== 'created') throw new Error('저장 실패')
  await prisma.persona.update({ where: { id: p3.author.personaId }, data: { status: 'paused' } })
  const authorCode = g3.find((p) => p.personaId === p3.author.personaId)!.code
  const c3 = await counts()
  const run3 = await runDueSchedules(prisma, new Date(Date.parse(p3.lines[0]!.at) + 1000))
  const r3 = await rowOf(s3.id)
  expect('🔴 글쓴이 상실 → FAILED · 이유 · 글 0 · 댓글 0', [run3.failed, r3.status, r3.error?.startsWith('글쓴이 자격(S2)'), r3.postId, (await counts()).posts - c3.posts, (await counts()).comments - c3.comments], [1, 'FAILED', true, null, 0, 0])
  expect('🔴 거절된 글쓴이의 PV 행이 생기지 않음', await prisma.operatorWriter.count({ where: { code: `PV${authorCode.slice(1)}` } }), 0)
  expect('FAILED 행은 다시 안 집음', (await runDueSchedules(prisma, new Date(Date.parse(p3.lines[0]!.at) + HOUR))).rows, 0)

  const g4 = [await persona(), await persona(), await persona(), await persona()]
  const p4 = await plan(g4, 'seed-commenter-lost', SCRIPT)
  const s4 = await saveScheduledThread(prisma, p4, { requestKey: 'save-4', createdById: admin.id, now: new Date() })
  if (s4.kind !== 'created') throw new Error('저장 실패')
  await prisma.persona.update({ where: { id: p4.lines[0]!.personaId }, data: { status: 'paused' } })
  await runDueSchedules(prisma, new Date(Date.parse(p4.lines[3]!.at) + 1000))
  const r4 = await rowOf(s4.id)
  expect('🔴 댓글러 상실 → 그 줄 skipped · 그 줄의 답글 둘 PARENT_SKIPPED · 마지막 줄은 씀 · DONE',
    [r4.lines.map((l) => (l.skipped === null ? 'ok' : l.skipped === 'PARENT_SKIPPED' ? 'PARENT_SKIPPED' : 'skipped')), r4.lines[3]!.commentId !== null, r4.status],
    [['skipped', 'PARENT_SKIPPED', 'PARENT_SKIPPED', 'ok'], true, 'DONE'])
  expect('글은 그대로 나감 · 그 글 댓글 1', [r4.postId !== null, await prisma.comment.count({ where: { postId: r4.postId ?? '' } })], [true, 1])

  // ══ ④ 끝점 ═════════════════════════════════════════════════════════════
  console.log('── ④ 끝점 — 401 · preview · production')
  const g5 = [await persona(), await persona()]
  const p5 = await plan(g5, 'seed-endpoint', SCRIPT.slice(0, 1))
  const s5 = await saveScheduledThread(prisma, p5, { requestKey: 'save-5', createdById: admin.id, now: new Date() })
  if (s5.kind !== 'created') throw new Error('저장 실패')
  const due5 = new Date(Date.parse(p5.lines[0]!.at) + 1000)
  const call = (authorization: string | null, vercelEnv: string | undefined) => handleOperatorScheduleRequest({
    authorization, secret: SECRET, vercelEnv, run: () => runDueSchedules(prisma, due5),
  })
  const c5 = await counts()
  expect('🔴 비밀 없음 → 401 · 쓰기 0', [(await call(null, 'production')).status, await counts()], [401, c5])
  const pv5 = await call(`Bearer ${SECRET}`, 'preview')
  expect('🔴 S4 — preview → 200 · 쓰기 0(때 된 행이 있어도)', [pv5.status, pv5.body?.ran, await counts()], [200, false, c5])
  const pr5 = await call(`Bearer ${SECRET}`, 'production')
  expect('production → 200 · 글 1 · 댓글 1 · DONE', [pr5.status, pr5.body?.posts, pr5.body?.comments, (await rowOf(s5.id)).status], [200, 1, 1, 'DONE'])

  // ══ ④-b 저장 시각 · 취소 뒤 복구 ═════════════════════════════════════════
  console.log('── ④-b 지난 글 시각 저장 거절 · 취소가 실행기와 부딪친 꼴')
  const g7 = [await persona(), await persona(), await persona()]
  const p7 = await plan(g7, 'seed-cancel', SCRIPT.slice(0, 2))
  const stale7 = await saveScheduledThread(prisma, p7, { requestKey: 'save-7', createdById: admin.id, now: new Date(Date.parse(p7.publishAt) + 1000) })
  expect('🔴 글 시각이 지난 미리보기 → 거절(PUBLISH_AT_PASSED) · 행 0', [stale7.kind, stale7.kind === 'error' ? stale7.code : null, await prisma.scheduledThread.count({ where: { requestKey: 'save-7' } })], ['error', 'PUBLISH_AT_PASSED', 0])
  const s7 = await saveScheduledThread(prisma, p7, { requestKey: 'save-7', createdById: admin.id, now: new Date() })
  if (s7.kind !== 'created') throw new Error('저장 실패')
  await runDueSchedules(prisma, new Date(Date.parse(p7.lines[0]!.at) + 1000))
  const done7 = await rowOf(s7.id)
  // 실행기가 0번 줄까지 쓰고 대본에 적기 직전 취소가 낀 꼴 — 대본에서 글 · 0번 줄을 지운다(시험 전용 · 격리 DB)
  await prisma.scheduledThread.update({ where: { id: s7.id }, data: { postId: null, script: done7.lines.map((l) => ({ ...l, commentId: null })) } })
  const c7 = await counts()
  const cancel7 = await cancelScheduledThread(prisma, s7.id)
  const r7 = await rowOf(s7.id)
  expect('🔴 취소 → CANCELLED · 나간 글 · 0번 줄을 기록에서 채움 · 1번 줄은 비움 · 쓰기 0',
    [cancel7.kind, r7.status, r7.postId === done7.postId, r7.lines.map((l) => l.commentId === null ? null : l.commentId === done7.lines[0]!.commentId), r7.nextStepAt, await counts()],
    ['cancelled', 'CANCELLED', true, [true, null], null, c7])
  expect('취소된 행은 실행기가 안 집음', (await runDueSchedules(prisma, new Date(Date.parse(p7.lines[1]!.at) + HOUR))).rows, 0)

  // ══ ⑤ 겹친 실행 ═════════════════════════════════════════════════════════
  console.log('── ⑤ 겹친 실행 두 개')
  const g6 = [await persona(), await persona(), await persona(), await persona()]
  const p6 = await plan(g6, 'seed-race', SCRIPT)
  const s6 = await saveScheduledThread(prisma, p6, { requestKey: 'save-6', createdById: admin.id, now: new Date() })
  if (s6.kind !== 'created') throw new Error('저장 실패')
  const due6 = new Date(Date.parse(p6.lines[3]!.at) + 1000)
  const c6 = await counts()
  for (let k = 0; k < 6; k++) await Promise.all([runDueSchedules(prisma, due6), runDueSchedules(prisma, due6)])
  const r6 = await rowOf(s6.id)
  const c6b = await counts()
  expect('🔴 글 1 · 댓글 4(줄마다 1) · DONE · 대본 id 가 실제 댓글', [c6b.posts - c6.posts, c6b.comments - c6.comments, r6.status,
    await prisma.comment.count({ where: { id: { in: r6.lines.map((l) => l.commentId ?? '') } } })], [1, 4, 'DONE', 4])

  // ══ ⑥ 증명 경계 ═════════════════════════════════════════════════════════
  console.log('── ⑥ 증명 경계 — 자동 레인 숫자 불변')
  const allNow = [...allIds, ...g3, ...g4, ...g5, ...g6, ...g7].map((x) => (typeof x === 'string' ? x : x.personaId))
  const proofAfter = await proofSnap(allIds)
  expect('🔴 단계 증거 판정 · 자동 상한 셈 · Persona 댓글/글 · 활동 기록 · 큐 · 운영자 이름 목록 그대로', proofAfter, proofBefore)
  expect('빈 시험 아님 — 이번에 쓴 운영 글 · 댓글이 실제로 있다', [
    (await prisma.post.count({ where: { operatorWriter: { code: { startsWith: 'PV' } } } })) >= 5,
    (await prisma.comment.count({ where: { commentOrigin: 'OPERATOR' } })) >= 10,
  ], [true, true])
  expect('🔴 PV 행은 운영자 이름 목록(OP)에 새지 않음', (await prisma.operatorWriter.findMany({ where: OPERATOR_NAME_WRITER_WHERE, select: { code: true } })).map((w) => w.code), ['OP01'])
  const capAll = await countCapUsage(prisma, allNow, new Date(), { withOpenQueue: true })
  expect('예약 Persona 전원 자동 상한 사용량 0', [...capAll.entries()].filter(([pid]) => pid !== auto.personaId).every(([, c]) => c.usedToday === 0 && c.usedWeek === 0), true)

  // ══ ⑦ 아침 보고 ═════════════════════════════════════════════════════════
  console.log('── ⑦ 아침 보고 — 실제 표에서 읽기만')
  const g8 = [await persona(), await persona()]
  const p8 = await plan(g8, 'seed-status', SCRIPT.slice(0, 1))
  const s8 = await saveScheduledThread(prisma, p8, { requestKey: 'save-8', createdById: admin.id, now: new Date() })
  if (s8.kind !== 'created') throw new Error('저장 실패')
  const nowS = new Date()
  const c8 = await counts()
  const stamps = JSON.stringify(await prisma.scheduledThread.findMany({ select: { id: true, updatedAt: true }, orderBy: { id: 'asc' } }))
  const st = await readScheduleStatus(prisma, nowS)
  const pub8 = Date.parse(p8.publishAt)
  expect('🔴 셈 = 앞 시험이 남긴 행 그대로(예정 1 · 완료 5 · 실패 1 · 취소 1 · 건너뜀 3줄 · 밀림 0 · 못 읽음 0)',
    [st.scheduled, st.done, st.failed, st.cancelled, st.skippedLines, st.late, st.unreadable],
    [1, 5, 1, 1, 3, 0, 0])
  expect('다음 24시간 글 = 그 글 시각이 24시간 안일 때만', st.postsNext24h, pub8 - nowS.getTime() <= 24 * HOUR ? 1 : 0)
  expect('실패 세부 = 글쓴이 자격(S2) 행 · 건너뜀 세부 = 댓글러 상실 행의 0 · 1 · 2번 줄',
    [st.failures.map((f) => [f.id, f.error.startsWith('글쓴이 자격(S2)')]), st.skips.map((k) => [k.id, k.line])],
    [[[s3.id, true]], [[s4.id, 0], [s4.id, 1], [s4.id, 2]]])
  const late8 = await readScheduleStatus(prisma, new Date(pub8 + 11 * MIN))
  expect('🔴 실행기가 안 돌면 — 글 시각 11분 뒤 밀림 1', [late8.late, late8.scheduled], [1, 1])
  const later = await readScheduleStatus(prisma, new Date(nowS.getTime() + 25 * HOUR))
  expect('25시간 뒤 → 지난 24시간 셈은 0 · 예정은 그대로', [later.done, later.failed, later.cancelled, later.skippedLines, later.scheduled], [0, 0, 0, 0, 1])
  expect('🔴 읽기만 — 글 · 댓글 · 기록 · 예약 행 시각 그대로', [await counts(), JSON.stringify(await prisma.scheduledThread.findMany({ select: { id: true, updatedAt: true }, orderBy: { id: 'asc' } }))], [c8, stamps])
}

try {
  await main()
} catch (err) {
  fail += 1
  console.error('🔴 실행 오류', err)
} finally {
  await prisma.scheduledThread.deleteMany({}).catch(() => undefined)
  await prisma.$disconnect()
}
console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
