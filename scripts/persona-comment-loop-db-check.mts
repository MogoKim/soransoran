#!/usr/bin/env tsx
/**
 * 🔴 **무인 댓글 루프 — 격리 Postgres 실행 검사** (2026-09-28 · Track B)
 *
 *   실제 경로 그대로 돈다: `runCommentLoop` → `materializeTargets`(실제 DB source) → 관문 정본
 *   (`checkCommentCandidate`) → PENDING 적재 → `publishCandidateTx({ autoLane: true })`(Serializable).
 *   가짜는 한 곳뿐이다 — **생성 텍스트**(네트워크 0).
 *   모델 확정 정본 · artifact · reference manifest 는 **임시 HOME 아래에 실제 모양으로** 만든다 —
 *   provenance 대조가 운영과 같은 함수로 돈다.
 *
 * 🔴 운영 DB 에 붙지 않는다(sentinel · localhost · soran_test). 운영 장부·자산·env 0.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run persona:comment-loop-db-check
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL = process.env.DATABASE_URL ?? ''
{
  const problems: string[] = []
  if ((process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') problems.push('SORAN_ISOLATED_DB=yes-throwaway 가 없다')
  if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\//.test(URL)) problems.push('DATABASE_URL 이 localhost 주소가 아니다')
  if (!/\/soran_test(\?|$)/.test(URL)) problems.push('DATABASE_URL 의 DB 이름이 soran_test 가 아니다')
  if (problems.length > 0) {
    console.error('🔴 격리 DB 가 아니다. 멈춘다.')
    for (const p of problems) console.error(`   · ${p}`)
    process.exit(2)
  }
}

// ── 🔴 임시 HOME — 정본 파일·장부·잠금이 전부 이 아래다. 모듈을 읽기 **전에** 바꾼다 ──
const HOME = mkdtempSync(join(tmpdir(), 'soran-comment-loop-db-'))
process.env.HOME = HOME
process.env.SORAN_PERSONA_COMMENT_STAGE = 'bootstrap-auto'

const { PrismaClient } = await import('@prisma/client')
const { buildCanonFromScoring, provenanceOf, readConfirmedSelection, ARTIFACT_ROOT, MODEL_CANON_FILE } =
  await import('../src/lib/persona-comment-provenance')
const { SANITIZER_VERSION } = await import('../src/lib/persona-eval-invalidation')
const { PERSONA_COMMENTS_PER_POST_MAX } = await import('../src/lib/persona-target-rules')
const { REFERENCE_MANIFEST_FILE } = await import('../src/lib/persona-reference-asset')
const { GATE_CODES } = await import('../src/lib/persona-comment-gate-report')
const { publishCandidateTx } = await import('../src/lib/persona-publish-tx')
const { AUTO_LANE_DECIDED_BY, AUTO_LANE_EXPIRE_REASON, COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, commentLoopLimitsFromEnv } = await import('../src/lib/persona-comment-auto-lane')
const { dedupKeyOf } = await import('../src/lib/persona-comment-queue')
const { makeDbTargetSource } = await import('./lib/persona-comment-source-db')
const { runCommentLoop, sweepAutoLane, generationGateOf } = await import('./lib/persona-comment-loop.mjs')
const { createAttemptStore } = await import('./lib/persona-comment-attempt-store.mjs')
/** 🔴 호출마다 빈 시도 기억 — 이 검사의 시나리오는 서로 이어지지 않는다(첫 댓글 시도 기억 자체는 loop-check 가 시험한다) */
const freshAttemptStore = () => createAttemptStore({ dir: mkdtempSync(join(HOME, 'attempts-')) })
const { readCostSignals } = await import('./lib/ops-signals.mjs')
const { commentProvenanceOf } = await import('../src/lib/stage-evidence')
const { SupplyLlmSession } = await import('./lib/supply-llm-call.mjs')
const { judgeCommentCall } = await import('./lib/persona-comment-call.mjs')
const { appendLedgerLine, ledgerPathOf } = await import('./lib/llm-ledger-store.mjs')
const { ledgerDateOf } = await import('../src/lib/llm-ledger')
const { kstDayStart } = await import('../src/lib/persona-cap')
type CommentGenerate = import('./lib/persona-comment-loop.mjs').CommentGenerate
type TargetSource = import('./lib/persona-comment-targets').TargetSource

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`) }
}

// ── 🔴 확정 모델 정본을 운영과 같은 모양으로 만든다 (임시 HOME) ──
const RUN_ID = '20260928-120000'
const SUMMARY = JSON.stringify({
  s: 1,
  referenceManifest: {
    sanitizerVersion: SANITIZER_VERSION, sourceDigest: '0123456789abcdef', sanitizedCorpusDigest: 'fedcba9876543210',
    commentCount: 12, personaBundleDigest: 'aabbccddeeff0011', identityLeakCheck: { ran: true, hits: 0, detail: 'ok' },
  },
})
mkdirSync(join(ARTIFACT_ROOT, RUN_ID), { recursive: true })
writeFileSync(join(ARTIFACT_ROOT, RUN_ID, 'summary.json'), SUMMARY)
writeFileSync(join(ARTIFACT_ROOT, RUN_ID, 'samples.json'), '{"m":2}')
writeFileSync(join(ARTIFACT_ROOT, RUN_ID, 'key.json'), '{"k":3}')
const CANON = buildCanonFromScoring({
  runId: RUN_ID, summaryJson: SUMMARY, samplesJson: '{"m":2}', keyJson: '{"k":3}',
  winner: 'gemini-3.7-flash', decidedBy: 'check', decidedAt: '2026-09-28T00:00:00Z', scoredSamples: 9,
})
writeFileSync(MODEL_CANON_FILE, JSON.stringify(CANON))
mkdirSync(join(REFERENCE_MANIFEST_FILE, '..'), { recursive: true })
writeFileSync(REFERENCE_MANIFEST_FILE, JSON.stringify({
  sanitizedCorpusDigest: 'fedcba9876543210', identityLeakCheck: { ran: true, hits: 0, detail: 'ok' },
}))
const canonRead = readConfirmedSelection()
const PROV = provenanceOf(CANON)

const prisma = new PrismaClient()

// ─────────────────────────────────────────────────────────
// fixture
// ─────────────────────────────────────────────────────────
async function wipe(): Promise<void> {
  await prisma.comment.deleteMany({})
  await prisma.personaApprovalQueue.deleteMany({})
  await prisma.personaActivityLog.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
  await prisma.personaGlobalSwitch.deleteMany({})
}
let seq = 0
async function persona(code: string, status: 'active' | 'paused' = 'active'): Promise<{ id: string; userId: string; code: string }> {
  seq += 1
  const u = await prisma.user.create({ data: { nickname: `fxu${seq}zz` }, select: { id: true } })
  const p = await prisma.persona.create({
    data: {
      code, userId: u.id, status, ageBand: '50대 초반', region: '경기', lifeStage: '갱년기',
      identity: { menopauseStatus: '중', maritalStatus: '기혼' }, voiceCore: { ending: '요', register: '존댓말', length: '짧게' },
      voiceVariations: {}, dailyCap: 5, weeklyCap: 20,
    },
    select: { id: true },
  })
  return { id: p.id, userId: u.id, code }
}
const TITLE = (n: number) => `요즘 밤마다 잠이 안 와요 ${n}`
const BODY = (n: number) => `새벽 세 시만 되면 눈이 떠져서 다시 잠들기가 어렵네요. 다들 이런 밤 어떻게 보내세요? (${n})`
async function post(author: { id: string; userId: string }, minutesAgo: number): Promise<string> {
  seq += 1
  const now = new Date()
  const p = await prisma.post.create({
    data: {
      boardType: 'FREE', title: TITLE(seq), content: BODY(seq), status: 'PUBLISHED', source: 'SYSTEM',
      authorId: author.userId, personaId: author.id, publishAt: new Date(now.getTime() - minutesAgo * 60_000),
      // 🔴 createdAt 을 1초 과거로 **명시**한다. 기본값으로 두면 TIMESTAMP(3) 반올림 때문에 방금 만든 글이
      //    곧이어 도는 루프의 JS 기준 시각보다 최대 1ms 미래가 되어 "오늘의 관리형 글" 집계에서 빠진다
      //    (열린 자리 0 → ⑧ 간헐 실패 · 2026-10-01 branch·origin/main 양쪽 재현). 글의 나이는 publishAt 이 정한다.
      // 🔴 단 KST 당일 시작 아래로는 내리지 않는다 — 자정 직후 1초 안에 돌면 1초 전이 **전날**이 되어
      //    같은 집계에서 빠진다(같은 ⑧ 실패의 반대쪽 경계). 당일 시작은 운영과 같은 kstDayStart 로 잰다.
      createdAt: new Date(Math.max(kstDayStart(now).getTime(), now.getTime() - 1_000)),
    },
    select: { id: true },
  })
  return p.id
}
async function memberComments(postId: string, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    seq += 1
    const u = await prisma.user.create({ data: { nickname: `mem${seq}qq` }, select: { id: true } })
    await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `k${seq}` } })
    await prisma.comment.create({ data: { postId, authorId: u.id, content: `저도 그래요 ${seq}`, commentOrigin: 'MEMBER' } })
  }
}
/** 실회원(카카오 Account 1)이 쓴 글 — C-2 */
async function memberPost(minutesAgo: number): Promise<string> {
  seq += 1
  const now = new Date()
  const u = await prisma.user.create({ data: { nickname: `wri${seq}qq` }, select: { id: true } })
  await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `w${seq}` } })
  const p = await prisma.post.create({
    data: {
      boardType: 'FREE', title: TITLE(seq), content: BODY(seq), status: 'PUBLISHED', source: 'USER',
      authorId: u.id, publishAt: new Date(now.getTime() - minutesAgo * 60_000),
      createdAt: new Date(Math.max(kstDayStart(now).getTime(), now.getTime() - 1_000)),
    },
    select: { id: true },
  })
  return p.id
}
/** 🔴 생성 근거·Gate 가 온전한 PENDING 행 — sweep 의 트랜잭션 규칙만 시험할 때 쓴다(planner 우회) */
async function pending(p: { id: string; code: string }, postId: string, role = 'empathy'): Promise<string> {
  const q = await prisma.personaApprovalQueue.create({
    data: {
      personaId: p.id, targetPostId: postId, status: 'PENDING',
      candidateText: '읽으면서 고개가 계속 끄덕여졌어요. 그런 밤은 괜히 마음이 싱숭생숭하죠. 오늘은 푹 주무셨으면 좋겠네요~',
      reactionType: role, gateStatus: 'pass',
      gateResults: GATE_CODES.map((g) => ({ gate: g, outcome: 'pass', detail: 'fx' })),
      dedupKey: dedupKeyOf(postId, p.code, role),
      generatedModel: PROV.model, canonRunId: PROV.canonRunId, canonDigest: PROV.canonDigest,
    },
    select: { id: true },
  })
  return q.id
}

const GOOD = '읽으면서 고개가 계속 끄덕여졌어요. 그런 밤은 괜히 마음이 싱숭생숭하죠. 오늘은 푹 주무셨으면 좋겠네요~'
/** 🔴 네트워크 0 — 정해 둔 텍스트를 돌려주고 부른 횟수를 센다 */
function fakeGenerate(textFor: (postTitle: string) => string | Error = () => GOOD): { gen: CommentGenerate; calls: () => number } {
  let n = 0
  return {
    gen: async ({ input }) => {
      n += 1
      const t = textFor(input.post.title)
      if (t instanceof Error) throw t
      return { ok: true, text: t, errorCode: null }
    },
    calls: () => n,
  }
}
/** 🔴 실제 DB source 그대로 */
function source(): TargetSource {
  return makeDbTargetSource({ prisma, windowStart: new Date(Date.now() - 7 * 86_400_000) })
}
/**
 * 🔴 **Persona 답글 감시** — 시나리오마다 wipe 하므로 끝에서 한 번 세면 앞 시나리오의 답글을 못 본다.
 *    회차·sweep·직접 발행이 끝날 때마다 센다(부모가 있는 Persona 댓글 = 답글).
 */
let personaRepliesSeen = 0
const auditReplies = async (): Promise<void> => {
  personaRepliesSeen += await prisma.comment.count({ where: { personaId: { not: null }, parentId: { not: null } } })
}
async function loop(gen: CommentGenerate, over: { generation?: { ok: boolean; reason: string } } = {}) {
  const r = await runCommentLoop({
    prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
    makeGenerate: () => gen, generation: over.generation ?? { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
  })
  await auditReplies()
  return r
}
async function sweep() {
  const r = await sweepAutoLane(prisma, new Date())
  await auditReplies()
  return r
}
const personaComments = (postId?: string) => prisma.comment.findMany({
  where: { personaId: { not: null }, ...(postId === undefined ? {} : { postId }) },
  select: { id: true, postId: true, personaId: true, parentId: true, createdAt: true, commentOrigin: true },
})

async function main(): Promise<void> {
  console.log('\n══ 무인 댓글 루프 — 격리 DB 실행 검사 (운영 DB 0 · 네트워크 0) ══\n')
  check('🔴 임시 HOME 의 확정 정본이 운영과 같은 함수로 확정된다', canonRead.selection?.status === 'confirmed', canonRead.detail)

  console.log('\n① 새 글 → 60분 안에 Persona 댓글 정확히 1건')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02'); await persona('P03')
    const pid = await post(a, 10)
    const f = fakeGenerate()
    const r = await loop(f.gen)
    const cs = await personaComments(pid)
    const pub = await prisma.post.findUniqueOrThrow({ where: { id: pid }, select: { publishAt: true } })
    const q = await prisma.personaApprovalQueue.findMany({ select: { status: true, decidedBy: true, publishedCommentId: true } })
    const log = await prisma.personaActivityLog.findMany({ select: { decidedBy: true, kind: true } })
    check('🔴 댓글 정확히 1건', cs.length === 1, `${cs.length} · ${JSON.stringify(r.outcomes.map((o) => o.step + ':' + o.reason))} · ${JSON.stringify(r.sweepAfter?.lines)}`)
    check('🔴 공개 60분 안', cs.length === 1 && cs[0]!.createdAt.getTime() - pub.publishAt!.getTime() <= 60 * 60_000)
    check('🔴 글쓴 Persona 가 아니다', cs.length === 1 && cs[0]!.personaId !== a.id)
    check('🔴 Persona 레인 · 최상위 댓글(답글 아님)', cs.length === 1 && cs[0]!.commentOrigin === 'PERSONA' && cs[0]!.parentId === null)
    check('🔴 Queue 1행 PUBLISHED · 기계 결정 표식', q.length === 1 && q[0]!.status === 'PUBLISHED' && q[0]!.decidedBy === AUTO_LANE_DECIDED_BY && q[0]!.publishedCommentId === cs[0]?.id)
    check('🔴 ActivityLog 1행 · decidedBy auto', log.length === 1 && log[0]!.decidedBy === 'auto' && log[0]!.kind === 'comment')
    check('🔴 provider 1회', f.calls() === 1 && r.providerCalls === 1)
    const f2 = fakeGenerate()
    const r2 = await loop(f2.gen)
    check('🔴 다음 회차 — provider 0 · 댓글 그대로 1건', f2.calls() === 0 && r2.providerCalls === 0 && (await personaComments(pid)).length === 1)
  }

  /**
   * 🔴 **자정을 넘는 첫 댓글** (2026-11-23 · 공개 하루 전체) — 23:55 글의 첫 댓글 회차가 다음 날 00:05 에 돈다.
   *    옛 예산은 KST 자정부터 센 글만 자리로 봐서 이 글이 빠지고, 새 날 글이 없으면 "오늘 남은 자리 0" 으로 첫 댓글 0 이었다.
   *    회차 시각은 주입한다(오늘 00:05 · 글은 어제 23:55 — 시나리오 ① 과 같은 10분 나이). 트랜잭션 재검사도 같은 시각이다.
   */
  console.log('\n①-b 🔴 자정 넘는 첫 댓글 — 어제 23:55 글 · 오늘 00:05 회차 → Persona 댓글 1건')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02'); await persona('P03')
    const today = kstDayStart(new Date())
    const postAt = new Date(today.getTime() - 5 * 60_000)
    const runAt = new Date(today.getTime() + 5 * 60_000)
    seq += 1
    const pid = (await prisma.post.create({
      data: {
        boardType: 'FREE', title: TITLE(seq), content: BODY(seq), status: 'PUBLISHED', source: 'SYSTEM',
        authorId: a.userId, personaId: a.id, publishAt: postAt, createdAt: postAt,
      },
      select: { id: true },
    })).id
    const f = fakeGenerate()
    const r = await runCommentLoop({
      prisma, now: runAt, env: process.env, live: true, source: source(), canon: canonRead,
      makeGenerate: () => f.gen, generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
    })
    await auditReplies()
    const cs = await personaComments(pid)
    check('🔴 🔴 **어제 23:55 글이 오늘 00:05 회차의 첫 댓글 예산에 든다 — 댓글 정확히 1건 · 글쓴이 아님 · provider 1**',
      cs.length === 1 && cs[0]!.personaId !== a.id && f.calls() === 1,
      `${cs.length} · ${JSON.stringify(r.lines.filter((l) => l.startsWith('예산')))} · ${JSON.stringify(r.outcomes.map((o) => o.step + ':' + o.reason))}`)
  }

  console.log('\n② 늦은 첫 댓글 — 61분 글은 받고 · 대화 마감(8시간) 넘은 글 → 댓글 0 · provider 0 · 남은 후보는 닫는다')
  {
    // 🔴 (2026-12-10) 재는 60분은 막지 않는다 — 61분 된 첫 댓글 0 글도 실제 회차에서 첫 댓글 1건을 받는다
    await wipe()
    const a0 = await persona('P01'); await persona('P02')
    const late61 = await post(a0, 61)
    const f61 = fakeGenerate()
    await loop(f61.gen)
    const cs61 = await personaComments(late61)
    check('🔴 🔴 61분 글 — 실제 회차가 첫 댓글 1건을 낸다(글쓴이 아님)', cs61.length === 1 && cs61[0]!.personaId !== a0.id && f61.calls() >= 1,
      `댓글 ${cs61.length} · provider ${f61.calls()}`)
  }
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02')
    const late = await post(a, 8 * 60 + 1)
    const f = fakeGenerate()
    await loop(f.gen)
    check('🔴 8시간 1분 글 — provider 0 · 댓글 0', f.calls() === 0 && (await personaComments(late)).length === 0)
    const qid = await pending(b, late)
    const s = await sweep()
    const row = await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: qid }, select: { status: true, declineReason: true, decidedBy: true } })
    check('🔴 트랜잭션이 막는다 — 대화 마감 밖 PENDING 은 발행 0 · EXPIRED 로 닫는다',
      s.published === 0 && row.status === 'EXPIRED' && row.declineReason === AUTO_LANE_EXPIRE_REASON && row.decidedBy === AUTO_LANE_DECIDED_BY
      && (await personaComments(late)).length === 0, JSON.stringify(s.lines))
  }

  console.log('\n③ 자기 글에 달지 않는다')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02', 'paused')
    const pid = await post(a, 10)
    const f = fakeGenerate()
    await loop(f.gen)
    check('🔴 붙일 수 있는 Persona 가 글쓴이뿐 → provider 0 · 댓글 0', f.calls() === 0 && (await personaComments(pid)).length === 0)
    const qid = await pending(a, pid)
    const s = await sweep()
    const row = await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: qid }, select: { status: true } })
    check('🔴 🔴 **planner 를 우회해도 트랜잭션이 자기 글을 막는다**', s.published === 0 && row.status === 'EXPIRED'
      && (await personaComments(pid)).length === 0, JSON.stringify(s.lines))
  }

  console.log('\n④ 중복 — 글당 1건 · 같은 Persona 두 번 없음')
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02'); const c = await persona('P03'); const d = await persona('P04')
    const pid = await post(a, 10)
    await prisma.comment.create({ data: { postId: pid, authorId: b.userId, content: '먼저 단 댓글이에요', commentOrigin: 'PERSONA', personaId: b.id, source: 'SYSTEM' } })
    const f = fakeGenerate()
    await loop(f.gen)
    check('🔴 이미 Persona 댓글 1건인 글 → provider 0 · 추가 0', f.calls() === 0 && (await personaComments(pid)).length === 1)

    await wipe()
    const a2 = await persona('P01'); const c2 = await persona('P03'); const d2 = await persona('P04')
    const pid2 = await post(a2, 10)
    const q1 = await pending(c2, pid2); const q2 = await pending(d2, pid2)
    const s = await sweep()
    const rows = await prisma.personaApprovalQueue.findMany({ where: { id: { in: [q1, q2] } }, select: { status: true } })
    check('🔴 🔴 **같은 글 PENDING 둘 → 1건만 발행 · 나머지는 닫힌다**', (await personaComments(pid2)).length === 1
      && s.published === 1 && rows.filter((x) => x.status === 'PUBLISHED').length === 1 && rows.filter((x) => x.status === 'EXPIRED').length === 1, JSON.stringify(s.lines))
    let dup = false
    try { await pending(c2, pid2) } catch (e) { dup = (e as { code?: string }).code === 'P2002' }
    check('🔴 같은 글·Persona·역할 후보는 unique 로 두 번 들어가지 않는다', dup)
    void c; void d
  }

  console.log('\n⑤ 실회원 글 · 실회원 댓글(C-2) — 같은 엔진이 잇는다 · 글쓴 회원이 차단한 Persona 는 그 글에 가지 않는다')
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02')
    const busy = await post(a, 10)
    await memberComments(busy, 3)
    const byMember = await memberPost(10)
    const blocked = await memberPost(10)
    // 🔴 글쓴 회원이 두 Persona 를 다 차단했다 — 이 글에 달 Persona 가 없다
    const blockedWriter = (await prisma.post.findUniqueOrThrow({ where: { id: blocked }, select: { authorId: true } })).authorId
    for (const who of [a, b]) await prisma.userBlock.create({ data: { blockerId: blockedWriter, blockedUserId: who.userId } })
    const f = fakeGenerate()
    await loop(f.gen)
    check('🟢 실사용자 3건 글에도 Persona 첫 댓글 1(회원 3건 규칙을 지웠다)', (await personaComments(busy)).length === 1)
    check('🟢 실회원 글에도 Persona 첫 댓글 1', (await personaComments(byMember)).length === 1)
    check('🔴 글쓴 회원이 차단한 Persona 는 그 글에 달지 않는다 — 후보 적재도 0(원천이 차단을 안다)',
      (await personaComments(blocked)).length === 0 && (await prisma.personaApprovalQueue.count({ where: { targetPostId: blocked } })) === 0)
    const qid = await pending(b, blocked, 'question')
    await sweep()
    const row = await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: qid }, select: { status: true } })
    check('🔴 🔴 **planner 를 우회해도 트랜잭션이 글쓴이가 차단한 Persona 를 막는다**', row.status === 'EXPIRED' && (await personaComments(blocked)).length === 0)
  }

  console.log('\n⑥ 관문 실패 · 예외는 그 한 건만 — 다음 글은 계속')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02'); await persona('P03')
    const p1 = await post(a, 10); const p2 = await post(a, 11); const p3 = await post(a, 12)
    const t1 = (await prisma.post.findUniqueOrThrow({ where: { id: p1 }, select: { title: true, content: true } }))
    const t3 = (await prisma.post.findUniqueOrThrow({ where: { id: p3 }, select: { title: true } })).title
    const f = fakeGenerate((title) => title === t1.title ? t1.content : title === t3 ? new Error('network') : GOOD)
    const r = await loop(f.gen)
    const steps = r.outcomes.map((o) => o.step)
    check('🔴 원문 복제 글 → 관문에서 막혀 적재·발행 0', (await personaComments(p1)).length === 0
      && (await prisma.personaApprovalQueue.count({ where: { targetPostId: p1 } })) === 0, JSON.stringify(steps))
    check('🔴 provider 예외 글 → 그 글만 실패', (await personaComments(p3)).length === 0 && steps.includes('PROVIDER_FAILED'))
    check('🟢 나머지 글은 계속 — 정확히 1건', (await personaComments(p2)).length === 1, JSON.stringify(r.outcomes.map((o) => `${o.step}:${o.reason}`)))
    check('🔴 세 글 모두 시도하고 대체 후보를 포함해도 회차 호출 상한을 넘지 않았다',
      new Set(r.outcomes.map((o) => o.postId)).size === 3
      && f.calls() === r.providerCalls
      && f.calls() <= COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT,
    `calls=${f.calls()} posts=${new Set(r.outcomes.map((o) => o.postId)).size}`)

    await wipe()
    const author = await persona('P01'); await persona('P02'); await persona('P03')
    const fallbackPost = await post(author, 10)
    let fallbackCalls = 0
    const fallbackGen: CommentGenerate = async ({ input }) => {
      fallbackCalls += 1
      return {
        ok: true,
        text: fallbackCalls === 1 ? input.post.bodyDigest : GOOD,
        errorCode: null,
      }
    }
    const fallbackRun = await loop(fallbackGen)
    check('🔴 실제 DB 경로: 첫 후보 Gate 차단 후 다음 Persona가 같은 회차에서 댓글 1건을 만든다',
      fallbackCalls === 2
      && fallbackRun.outcomes[0]?.step === 'ENQUEUE_BLOCKED'
      && fallbackRun.outcomes[1]?.step === 'ENQUEUED'
      && (await personaComments(fallbackPost)).length === 1,
    JSON.stringify(fallbackRun.outcomes.map((o) => `${o.personaCode}:${o.step}`)))

    // 🔴 반례① DB 판 (2026-11-25) — 라운드 1 후보가 모두 관문에 막혀도 같은 회차 라운드 2 가 다른 조합으로 실제 PENDING 1행을 만든다
    //    라운드 1 한 벌(5)은 본문 복제 → ① 관문 막힘 · 그 뒤는 깨끗한 문장.
    //    🔴 (2026-11-28 밤 5-b) 오늘 자리(관리형 글 × 글당 상한 · 12-10 하루 500 · 글당 5 삭제)는 **적재 수** 상한이고 호출 상한이 아니다 — 막힌 호출은 자리를 쓰지 않는다.
    //       재시도 호출 = min(회차 호출 상한 − 라운드 1 호출, 오늘 자리 − 라운드 1 적재).
    const retryScenario = async (extraManagedPosts: number) => {
      await wipe()
      const author = await persona('P01')
      for (const c of ['P02', 'P03', 'P04', 'P05', 'P06', 'P07']) await persona(c)
      const target = await post(author, 10)
      // 🔴 대화 마감(8시간) 밖 · 오늘 만든 관리형 글 — 대상은 아니고 오늘 자리(+글당 상한)만 늘린다(createdAt 은 오늘로 둔다 · `post`)
      for (let i = 0; i < extraManagedPosts; i += 1) await post(author, 8 * 60 + 10 + i)
      const sent: { code: string; role: string }[] = []
      const gen: CommentGenerate = async ({ input }) => {
        sent.push({ code: input.personaCode, role: input.reactionRole })
        return { ok: true, text: sent.length <= 5 ? input.post.bodyDigest : GOOD, errorCode: null }
      }
      const run = await runCommentLoop({
        prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
        makeGenerate: () => gen, generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
      })
      await auditReplies()
      const blockedKeys = new Set(run.outcomes.filter((o) => o.step === 'ENQUEUE_BLOCKED').map((o) => dedupKeyOf(o.postId, o.personaCode, o.reactionRole)))
      const rows = await prisma.personaApprovalQueue.findMany({ where: { targetPostId: target }, select: { dedupKey: true, status: true } })
      return { run, sent, target, blockedKeys, rows }
    }
    {
      const only = await retryScenario(0)
      const onlyEnq = only.run.outcomes.find((o) => o.step === 'ENQUEUED')
      check(`🔴 🔴 반례③ DB (밤 5-b) — 오늘 자리 ${PERSONA_COMMENTS_PER_POST_MAX}(관리형 글 1편 · 자정 직후 모양)여도 라운드 1 관문 막힘 5 뒤 재시도가 돈다 · Queue 1행 · 댓글 1`,
        only.run.providerCalls === 6 && only.sent.length === 6 && only.blockedKeys.size === 5
        && only.rows.length === 1 && !only.blockedKeys.has(only.rows[0]!.dedupKey) && only.run.enqueued === 1
        && onlyEnq !== undefined && only.rows[0]!.dedupKey === dedupKeyOf(onlyEnq.postId, onlyEnq.personaCode, onlyEnq.reactionRole)
        && only.run.lines.some((l) => l.startsWith('예산 ') && l.endsWith(`→ 남은 ${PERSONA_COMMENTS_PER_POST_MAX}건`))
        && only.run.lines.some((l) => l.startsWith('재시도 — 후보가 모두 관문에 막힌 글 1편'))
        && !only.run.lines.some((l) => l.startsWith('재시도 없음'))
        && (await personaComments(only.target)).length === 1,
      `${only.run.providerCalls} · ${only.run.lines.filter((l) => l.startsWith('재시도') || l.startsWith('예산')).join(' / ')}`)
      const r = await retryScenario(1)
      const enq = r.run.outcomes.find((o) => o.step === 'ENQUEUED')
      check('🔴 🔴 반례① DB — 라운드 1 관문 막힘 5건 → 같은 회차 라운드 2 가 Queue 1행 · 막힌 조합 행 0 · 댓글 1',
        r.blockedKeys.size === 5 && r.rows.length === 1 && !r.blockedKeys.has(r.rows[0]!.dedupKey)
        && enq !== undefined && r.rows[0]!.dedupKey === dedupKeyOf(enq.postId, enq.personaCode, enq.reactionRole)
        && r.run.enqueued === 1 && r.run.providerCalls === 6 && r.sent.length === 6
        && r.run.lines.some((l) => l.startsWith('재시도 — 후보가 모두 관문에 막힌 글 1편'))
        && (await personaComments(r.target)).length === 1,
      `${JSON.stringify(r.run.outcomes.map((o) => `${o.personaCode}/${o.reactionRole}:${o.step}`))} · rows ${r.rows.length} · ${r.run.lines.filter((l) => l.startsWith('재시도') || l.startsWith('예산')).join(' / ')}`)
      check('🔴 반례① DB — 같은 조합 재전송 0(보낸 조합 6개 모두 다르다) · 회차 상한 안',
        new Set(r.sent.map((x) => `${x.code}:${x.role}`)).size === r.sent.length && r.run.providerCalls <= COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT)
    }
  }

  console.log('\n⑦ 비용 상한 — 요청 전에 막는다')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02')
    const pid = await post(a, 10)
    const f = fakeGenerate()
    const r = await loop(f.gen, { generation: { ok: false, reason: '예산 env 를 읽지 못했다' } })
    check('🔴 예산 보류 → provider 0 · 댓글 0', f.calls() === 0 && r.providerCalls === 0 && (await personaComments(pid)).length === 0)

    // 🔴 실제 장부 세션 — 오늘 $0.199 썼다. 생성 fetch 는 한 번도 나가지 않아야 한다
    const dir = join(HOME, 'ledger-cap')
    mkdirSync(dir, { recursive: true })
    const day = new Date()
    appendLedgerLine(ledgerPathOf(dir, ledgerDateOf(day)), {
      runId: 'earlier', stage: 'commentGen', attemptId: 'seed', requestNo: 0, provider: 'google', apiModelId: 'gemini-3.7-flash',
      model: 'gemini-3.7-flash', status: 'settled', blockCode: null, countedInputTokens: 1805, maxOutputTokens: 800,
      reservedUsd: 0.199, inputTokens: 1805, outputTokens: 231, cacheWriteTokens: 0, cacheReadTokens: 0, usageKeys: [],
      settledUsd: 0.199, pricingVersion: 'x', startedAt: day.toISOString(), endedAt: day.toISOString(), errorCode: null,
    })
    const session = new SupplyLlmSession({ runId: 'db-cap', dir, limits: commentLoopLimitsFromEnv({}, null).limits })
    let genFetch = 0
    const realFetch = globalThis.fetch
    process.env.GEMINI_API_KEY = 'fixture-fake-key'
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).includes(':countTokens')) return new Response(JSON.stringify({ totalTokens: 1805 }), { status: 200 })
      genFetch += 1
      return new Response('{}', { status: 500 })
    }) as typeof globalThis.fetch
    try {
      const ledgerGen: CommentGenerate = async ({ model }) => judgeCommentCall(await session.call({
        stage: 'commentGen', model: model as 'gemini-3.7-flash', systemPrompt: 's', userPayload: 'u', maxOutputTokens: 800, timeoutMs: 5_000,
      }))
      const r2 = await loop(ledgerGen)
      check('🔴 🔴 **하루 $0.20 에 닿으면 생성 요청 0 · 댓글 0 · 장부가 막은 사유가 남는다**',
        genFetch === 0 && (await personaComments(pid)).length === 0
        && r2.outcomes.some((o) => o.step === 'PROVIDER_FAILED' && o.reason.includes('DAILY_EXHAUSTED')),
        JSON.stringify(r2.outcomes.map((o) => o.reason)))
    } finally { globalThis.fetch = realFetch }
  }

  console.log('\n⑧ 동시 실행 — 두 회차가 같은 글에 두 번 달지 않는다')
  {
    await wipe()
    const a = await persona('P01'); await persona('P02'); await persona('P03')
    const pid = await post(a, 10)
    const [r1, r2] = await Promise.all([loop(fakeGenerate().gen), loop(fakeGenerate().gen)])
    const afterRace = (await personaComments(pid)).length
    check('🔴 🔴 **루프 두 개 동시 → 중복 0 (댓글 1건 이하)**', afterRace <= 1,
      `${afterRace} · ${JSON.stringify(r1.sweepAfter?.lines)} / ${JSON.stringify(r2.sweepAfter?.lines)}`)
    // 🔴 경쟁에서 진 쪽은 오류로 남고(PENDING) 다음 회차가 다시 본다 — 그 뒤에는 정확히 1건이다
    await sweep()
    check('🔴 다음 회차 뒤 정확히 1건 — 진 쪽이 두 번째 댓글이 되지 않는다', (await personaComments(pid)).length === 1)

    await wipe()
    const a2 = await persona('P01'); const b2 = await persona('P02'); const c2 = await persona('P03')
    const pid2 = await post(a2, 10)
    const [x, y] = [await pending(b2, pid2), await pending(c2, pid2)]
    const now = new Date()
    const res = await Promise.all([
      publishCandidateTx(prisma, { id: x, now, autoLane: true }),
      publishCandidateTx(prisma, { id: y, now, autoLane: true }),
    ])
    await auditReplies()
    check('🔴 🔴 **다른 Persona 후보 둘을 동시에 발행 → Serializable 이 1건만 남긴다**',
      (await personaComments(pid2)).length === 1 && res.filter((z) => z.kind === 'published').length === 1, JSON.stringify(res.map((z) => z.kind)))
    // 🔴 같은 기계의 두 번째 회차 — 커널 lease(lockf) 반례는 `persona:comment-loop-check` ⑧ 이 실제 subprocess 로 본다
  }

  console.log('\n⑨ 단계가 bootstrap-auto 가 아니면 — provider 0 · write 0 · 트랜잭션도 막는다')
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02')
    const pid = await post(a, 10)
    const qid = await pending(b, pid)
    process.env.SORAN_PERSONA_COMMENT_STAGE = 'bootstrap-review'
    const f = fakeGenerate()
    const r = await loop(f.gen)
    const direct = await publishCandidateTx(prisma, { id: qid, now: new Date(), autoLane: true })
    const row = await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: qid }, select: { status: true } })
    check('🔴 bootstrap-review → NOT_AUTO_STAGE · provider 0 · 후보 그대로 PENDING',
      r.outcome === 'NOT_AUTO_STAGE' && f.calls() === 0 && row.status === 'PENDING')
    check('🔴 트랜잭션을 직접 불러도 무인 레인은 막힌다', direct.kind === 'blocked' && (await personaComments(pid)).length === 0)
    process.env.SORAN_PERSONA_COMMENT_STAGE = 'bootstrap-auto'
  }

  console.log('\n⑩ 🔴 반례⑪ 커밋 뒤 죽고 복구 회차가 돌아도 — 중복 행 0 · provider 재호출 0 (2026-10-11 Batch A4)')
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03')
    const pid = await post(a, 10)
    // (가) 적재(유료 생성 끝)까지 커밋되고 발행 전에 죽었다 — PENDING 1행이 남았다
    const qid = await pending(b, pid)
    const f = fakeGenerate()
    const r = await loop(f.gen)
    const cs = await personaComments(pid)
    check('🔴 복구 회차 — 남은 PENDING 을 먼저 낸다 · provider 0 · 댓글 1', f.calls() === 0 && r.providerCalls === 0 && cs.length === 1
      && r.sweepBefore?.published === 1, `${f.calls()} ${cs.length} ${JSON.stringify(r.sweepBefore?.lines)}`)
    // (나) 발행까지 커밋된 뒤 죽었다 — 다시 돌아도 같은 글에 다시 만들지 않는다
    const f2 = fakeGenerate()
    const r2 = await loop(f2.gen)
    const q = await prisma.personaApprovalQueue.findMany({ where: { targetPostId: pid }, select: { id: true, status: true } })
    const logs = await prisma.personaActivityLog.count({ where: { kind: 'comment', targetId: { in: cs.map((c) => c.id) } } })
    check('🔴 🔴 커밋된 댓글 뒤 재실행 — provider 0 · 댓글 1 · Queue 1 · ActivityLog 1(중복 행 0)',
      f2.calls() === 0 && r2.providerCalls === 0 && (await personaComments(pid)).length === 1
      && q.length === 1 && q[0]!.id === qid && q[0]!.status === 'PUBLISHED' && logs === 1, `${f2.calls()} q=${q.length} logs=${logs}`)
    // 🔴 반례⑨ 실제 행으로 — 무인 레인이 남긴 세 행은 출처 판정에서 auto 다
    const c = cs[0]!
    const qs = await prisma.personaApprovalQueue.findMany({ where: { publishedCommentId: c.id },
      select: { targetPostId: true, personaId: true, status: true, decidedBy: true, decidedAt: true } })
    const ls = await prisma.personaActivityLog.findMany({ where: { kind: 'comment', targetId: c.id },
      select: { personaId: true, decidedBy: true, publishedAt: true } })
    const prov = commentProvenanceOf({
      comment: { postId: c.postId, personaId: c.personaId, createdAtMs: c.createdAt.getTime(), topLevel: c.parentId === null },
      queues: qs.map((x) => ({ ...x, decidedAtMs: x.decidedAt?.getTime() ?? null })),
      logs: ls.map((x) => ({ ...x, publishedAtMs: x.publishedAt?.getTime() ?? null })),
    })
    check('🟢 반례⑨ 실제 무인 발행 세 행(Comment · Queue · ActivityLog) → 출처 auto', prov === 'auto', prov)
  }

  console.log('\n⑪ 🔴 반례⑮ 예산 소진 상태의 복구 회차 — provider 0(사전 계산 포함) · 이미 만든 후보 발행은 돈다')
  {
    await wipe()
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03')
    const fresh = await post(a, 10)
    const left = await post(a, 11)
    await pending(b, left)
    const dir = join(HOME, 'ledger-exhausted')
    mkdirSync(dir, { recursive: true })
    const day = new Date()
    appendLedgerLine(ledgerPathOf(dir, ledgerDateOf(day)), {
      runId: 'earlier', stage: 'commentGen', attemptId: 'seed-x', requestNo: 0, provider: 'google', apiModelId: 'gemini-3.7-flash',
      model: 'gemini-3.7-flash', status: 'settled', blockCode: null, countedInputTokens: 1805, maxOutputTokens: 800,
      reservedUsd: 0.2, inputTokens: 1805, outputTokens: 231, cacheWriteTokens: 0, cacheReadTokens: 0, usageKeys: [],
      settledUsd: 0.2, pricingVersion: 'x', startedAt: day.toISOString(), endedAt: day.toISOString(), errorCode: null,
    })
    const ledger = readCostSignals(day, null, {}, { comment: dir }).commentLedger
    const gate = generationGateOf({ missingEnv: [], ledger })
    check('🔴 소진 장부 → 생성 문 닫힘(DAILY_EXHAUSTED)', !gate.ok && ledger.codes.includes('DAILY_EXHAUSTED'), `${gate.reason}`)
    let anyFetch = 0
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => { anyFetch += 1; return new Response('{}', { status: 500 }) }) as typeof globalThis.fetch
    try {
      const f = fakeGenerate()
      const r = await loop(f.gen, { generation: gate })
      check('🔴 🔴 반례⑮ 소진 상태 복구 회차 → provider 0 · 네트워크 0 · 새 글 댓글 0',
        f.calls() === 0 && r.providerCalls === 0 && anyFetch === 0 && (await personaComments(fresh)).length === 0, `${f.calls()} ${anyFetch}`)
      check('🟢 이미 돈을 쓴 PENDING 은 발행된다(유료 호출 없음)', (await personaComments(left)).length === 1 && r.sweepBefore?.published === 1)
    } finally { globalThis.fetch = realFetch }
    const okGate = generationGateOf({ missingEnv: [], ledger: readCostSignals(day, null, {}, { comment: join(HOME, 'ledger-empty') }).commentLedger })
    check('기준선 — 빈 장부(오늘 0원)는 생성 문이 열린다', okGate.ok, okGate.reason)
  }

  console.log('\n⑫ 🔴 2026-11-07 D20 — 혼자 공개된 글 · 이력이 잠긴 Persona(n=4 · 3-gram 4/4) — 실제 트랜잭션')
  {
    await wipe()
    const author = await persona('P02')
    const locked = await persona('P14')
    const free = await persona('P30')
    // 이력은 45일 전 글에 단다 — 60분 대상 창 · 30일 역할 창 밖이다(Queue 행 없는 이력이 역할 '모름'으로 사람을 빼지 않게).
    //    ⑧ 의 prior 는 창 없이 삭제되지 않은 전체 댓글이라 이 이력을 그대로 본다(운영과 같다)
    const OLD = new Date(Date.now() - 45 * 86_400_000)
    const holder = await post(author, 45 * 24 * 60)
    const history = async (p: { id: string; userId: string }, texts: readonly string[]): Promise<void> => {
      for (const content of texts) {
        await prisma.comment.create({ data: { postId: holder, authorId: p.userId, personaId: p.id, content, commentOrigin: 'PERSONA', source: 'SYSTEM', createdAt: OLD } })
      }
    }
    // 🔴 실측 P14 모양(합성 본문) — 4건 모두 같은 3-gram. 옛 판정은 이 Persona 에게 어떤 후보에도 regenerate 였다
    await history(locked, ['아침에 저도요 걸었어요', '점심엔 국수 먹고 저도요 쉬었네요', '비가 와서 저도요 집에 있었죠', '주말엔 저도요 시장 가요'])
    await history(free, ['가을 하늘이 높네요', '김장 준비는 하셨어요', '무릎엔 찜질이 최고죠', '시장 구경 다녀왔어요', '오랜만에 친구 만났어요', '손주 사진 보며 웃었네'])
    const lonely = await post(author, 10)
    const store = createAttemptStore({ dir: mkdtempSync(join(HOME, 'attempts-d20-')) })
    const TIC = '오늘도 저도요 그랬어요'
    const run = async (textOf: (code: string) => string | Error) => {
      const sent: { postId: string; code: string; role: string }[] = []
      const gen: CommentGenerate = async ({ input }) => {
        sent.push({ postId: input.post.id, code: input.personaCode, role: input.reactionRole })
        const t = textOf(input.personaCode)
        if (t instanceof Error) throw t
        return { ok: true, text: t, errorCode: null }
      }
      const r = await runCommentLoop({
        prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
        makeGenerate: () => gen, generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: store,
      })
      await auditReplies()
      return { r, sent }
    }

    // A — 잠긴 Persona 가 자기 말버릇을 다시 쓴다(최악) · 다른 Persona 는 provider 오류 → 적재 0
    const a = await run((code) => (code === 'P14' ? TIC : new Error('일시 오류')))
    const aLocked = a.r.outcomes.find((o) => o.personaCode === 'P14' && o.postId === lonely)
    const aLine = a.r.lines.find((l) => l.includes('P14 → 글')) ?? ''
    // 🔴 (2026-12-22) 「이력이 가장 적은 P14 를 먼저」는 옛 planner 가정이다 — 존재 곡선(#1042) 뒤 후보 순서는
    //    차례 수 → 존재 정렬 키(글 id × 사람 씨앗 · 그 시각 p) → 코드다. 글 id 가 회차마다 다르니 「누가 먼저」는 시각·씨앗에 따라 바뀐다
    //    (12-22 CI 에서 11:52 통과 · 15:25 / 16:11 / 19:5x 실패). 이 시나리오가 요구하는 것은 순서가 아니라
    //    「잠긴 P14 가 이 글에 시도되고 ⑧ 로 막힌다」이므로 시도 여부만 본다. 막힘은 바로 아래 줄이 본다.
    check('🔴 A — 잠긴 P14 가 이 글에 시도된다(순서는 존재 곡선 추첨 · 순서 자체는 보지 않는다)', a.sent.some((x) => x.code === 'P14' && x.postId === lonely), `${JSON.stringify(a.sent)} · ${a.r.generationSkipped ?? ''} · ${a.r.lines.slice(0, 6).join(' / ')}`)
    check('🔴 A — 우세 3-gram 을 다시 쓴 후보는 실제 관문에서 ⑧ 후보 원인으로 막힌다',
      aLocked?.step === 'ENQUEUE_BLOCKED' && aLine.includes('⑧ 후보 원인'), aLine)
    check('🔴 A — 이 글 댓글 0 · Queue 0', (await personaComments(lonely)).length === 0
      && (await prisma.personaApprovalQueue.count({ where: { targetPostId: lonely } })) === 0)
    const memA = store.read(Date.now())
    check('🔴 A — 시도 기억에 ⑧ 실패가 남는다(본문 없이 관문 코드만)',
      memA.ok && memA.entries.some((e) => e.postId === lonely && e.personaCode === 'P14' && e.failedGates.some((g) => g.startsWith('⑧:') && g !== '⑧:notRun')))

    // B — 이제는 깨끗하게 쓸 수 있어도, 이 글에서 ⑧ 로 막힌 P14 는 다시 부르지 않는다(역할만 바꾼 재호출 0) → 다른 Persona 가 낸다
    const b = await run(() => GOOD)
    check('🔴 🔴 B — 같은 글에서 ⑧ 로 막힌 P14 는 어떤 역할로도 다시 부르지 않는다(post × Persona)',
      !b.sent.some((x) => x.postId === lonely && x.code === 'P14') && b.r.lines.some((l) => l.startsWith('planner skip ⑧ 시도')), JSON.stringify(b.sent))
    const cs = await personaComments(lonely)
    const pub = await prisma.post.findUniqueOrThrow({ where: { id: lonely }, select: { publishAt: true } })
    const q = await prisma.personaApprovalQueue.findMany({ where: { targetPostId: lonely }, select: { status: true, personaId: true, publishedCommentId: true } })
    check('🔴 🔴 B — 혼자 공개된 글 PENDING → PUBLISHED · 첫 댓글 정확히 1건(P30)',
      cs.length === 1 && cs[0]!.personaId === free.id && q.length === 1 && q[0]!.status === 'PUBLISHED' && q[0]!.publishedCommentId === cs[0]!.id,
      `${cs.length} · ${JSON.stringify(q)} · ${JSON.stringify(b.r.outcomes.map((o) => `${o.personaCode}:${o.step}`))}`)
    const c0 = cs[0]
    const qs = c0 === undefined ? [] : await prisma.personaApprovalQueue.findMany({ where: { publishedCommentId: c0.id },
      select: { targetPostId: true, personaId: true, status: true, decidedBy: true, decidedAt: true } })
    const ls = c0 === undefined ? [] : await prisma.personaActivityLog.findMany({ where: { kind: 'comment', targetId: c0.id },
      select: { personaId: true, decidedBy: true, publishedAt: true } })
    const prov = c0 === undefined ? 'none' : commentProvenanceOf({
      comment: { postId: c0.postId, personaId: c0.personaId, createdAtMs: c0.createdAt.getTime(), topLevel: c0.parentId === null },
      queues: qs.map((x) => ({ ...x, decidedAtMs: x.decidedAt?.getTime() ?? null })),
      logs: ls.map((x) => ({ ...x, publishedAtMs: x.publishedAt?.getTime() ?? null })),
    })
    check('🔴 🔴 B — firstCommentOk 구성 — 자동 provenance(auto) · 공개 60분 안 · 최상위 · 글쓴이 아님',
      c0 !== undefined && prov === 'auto' && c0.createdAt.getTime() - pub.publishAt!.getTime() <= 60 * 60_000
      && c0.parentId === null && c0.personaId !== author.id, `${prov}`)

    // C — 다른 글에서는 P14 가 회복한다(영구 잠금 없음 · ⑧ 기억은 그 글에만)
    const other = await post(author, 10)
    const c = await run(() => GOOD)
    const oc = await personaComments(other)
    check('🔴 🔴 C — 다른 글에서는 같은 P14 가 깨끗한 후보로 통과해 발행된다(BASELINE_ONLY · 회복)',
      c.sent.some((x) => x.postId === other && x.code === 'P14') && oc.length === 1 && oc[0]!.personaId === locked.id
      && c.r.lines.some((l) => l.includes('P14 → 글') && l.includes('기준선 초과(후보 무관 · 통과)')), `${JSON.stringify(c.sent)} · ${oc.length}`)

    // 자기 · 중복 0 — 두 글 모두
    for (const pid of [lonely, other]) {
      const xs = await personaComments(pid)
      check(`🔴 자기 댓글 0 · 같은 Persona 중복 0 · 글당 첫 댓글 1 (${pid === lonely ? '혼자 글' : '다른 글'})`,
        xs.length === 1 && xs.every((x) => x.personaId !== author.id) && new Set(xs.map((x) => x.personaId)).size === xs.length)
    }
  }

  await auditReplies()
  check('🔴 🔴 **전 시나리오에서 Persona 답글(부모가 있는 Persona 댓글) 0** — Persona 끼리 답글 사슬이 생길 자리가 없다',
    personaRepliesSeen === 0, `${personaRepliesSeen}`)
  await wipe()
}

try {
  await main()
} finally {
  await prisma.$disconnect()
}
console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — 운영 DB 0 · 네트워크 0\n`)
process.exit(fail === 0 ? 0 : 1)
