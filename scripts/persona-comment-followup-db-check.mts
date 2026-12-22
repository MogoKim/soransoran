#!/usr/bin/env tsx
/**
 * 🔴 **첫 댓글 뒤 추가 댓글 — 격리 Postgres 실행 검사** (2026-10-14 · PR #704)
 *
 *   실제 경로 그대로 돈다: `runFollowupPhase` → 실제 DB 사실(출처 · 신고 · 반응 분류) → `judgeFollowupTick`·`judgeFollowupPost`
 *   → 관문 정본(`checkCommentCandidate`) → 도장 PENDING 적재 → `publishCandidateTx({ followupLane: true })`(Serializable).
 *   그날 단계 · 대화 감사는 진입점과 같은 `readFollowupContext` 가 실제 행에서 읽는다.
 *   가짜는 한 곳뿐이다 — **생성 텍스트**(네트워크 0).
 *
 * 🔴 운영 DB 에 붙지 않는다(sentinel · localhost · soran_test). 운영 장부·자산·env·profile 0 — 전부 임시 HOME 아래.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run persona:followup-db-check
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

// ── 🔴 임시 HOME — 정본 파일·장부·profile 이 전부 이 아래다. 모듈을 읽기 **전에** 바꾼다 ──
const HOME = mkdtempSync(join(tmpdir(), 'soran-followup-db-'))
process.env.HOME = HOME
process.env.SORAN_PERSONA_COMMENT_STAGE = 'bootstrap-auto'
delete process.env.SORAN_PERSONA_COMMENT_FOLLOWUP
delete process.env.SORAN_PERSONA_COMMENT_FOLLOWUP_PROFILE

// ── 🔴 검사 시계 — 대화 계획의 자리 시각은 공개 시각의 KST 시계(존재 곡선 · 새벽은 낮의 약 1/9)를 따른다. 실제로 도는 시각에
//    결과가 기대지 않게 KST 13:00 으로 고정한다(날짜는 그날 그대로). 모듈을 읽기 **전에** 고정한다 ──
const { pinCheckClockKst, withPinnedDbDefaults } = await import('./lib/check-clock.mjs')
const CLOCK = pinCheckClockKst('13:00')

const { PrismaClient } = await import('@prisma/client')
const { buildCanonFromScoring, provenanceOf, readConfirmedSelection, ARTIFACT_ROOT, MODEL_CANON_FILE } =
  await import('../src/lib/persona-comment-provenance')
const { SANITIZER_VERSION } = await import('../src/lib/persona-eval-invalidation')
const { REFERENCE_MANIFEST_FILE } = await import('../src/lib/persona-reference-asset')
const { GATE_CODES } = await import('../src/lib/persona-comment-gate-report')
const { publishCandidateTx } = await import('../src/lib/persona-publish-tx')
const {
  AUTO_LANE_ACTIVITY_DECIDED_BY, AUTO_LANE_DECIDED_BY, COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, isAutoLaneCandidatePost, judgeAutoLane,
} = await import('../src/lib/persona-comment-auto-lane')
const F = await import('../src/lib/persona-comment-followup')
const { kstHourOf, threadPlanOf, threadSizeOf, unitOf } = await import('../src/lib/persona-thread-plan')
const { presenceOf, presenceParamsOf, presenceRankKey } = await import('../src/lib/persona-presence')
const { MEMBER_POST_SOURCE } = await import('../src/lib/persona-thread-target')
type ThreadSource = import('../src/lib/persona-thread-target').ThreadSource
const { THREAD_SOURCE_QUEUE_SELECT, sourceCommentCountOf, threadSourceByPost, threadSourceQueueWhereOf } = await import('../src/lib/persona-thread-source')
const { fakeSourceEvidence } = await import('./lib/fake-source-evidence.mjs')
const { SOURCE_EVIDENCE_KEY } = await import('../src/lib/source-slot-release')
const { AUTO_DECIDER } = await import('../src/lib/auto-ready-v2')
const {
  FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, FOLLOWUP_LANE_DECIDED_BY, judgeConversationAudit, judgeEvidenceForTarget, personaCommentProvenanceOf,
} = await import('../src/lib/stage-evidence')
const { readStageEvidenceFacts } = await import('../src/lib/stage-evidence-repo')
const { kstDateString } = await import('../src/lib/release-canary')
const { createStageDecision } = await import('../src/lib/stage-decision-repo')
const { validateStoredDecision, STAGE_DECISION_VERSION, DECISION_WRITER } = await import('../src/lib/stage-decision-contract')
const { spawnSync } = await import('node:child_process')
const { fileURLToPath } = await import('node:url')
const { dirname } = await import('node:path')
const { makeDbTargetSource } = await import('./lib/persona-comment-source-db')
const { autoLaneTargetSource, runCommentLoop, sweepAutoLane } = await import('./lib/persona-comment-loop.mjs')
const { createAttemptStore } = await import('./lib/persona-comment-attempt-store.mjs')
/** 🔴 호출마다 빈 시도 기억 — 이 검사의 시나리오는 서로 이어지지 않는다(첫 댓글 시도 기억 자체는 loop-check 가 시험한다) */
const freshAttemptStore = () => createAttemptStore({ dir: mkdtempSync(join(HOME, 'attempts-')) })
/** 🔴 추가 댓글 lane 도 호출마다 빈 기억 — 실패 격리 · 자정 리셋 자체는 followup-check 가 결정적으로 시험한다 */
const freshFollowupAttemptStore = () => createAttemptStore({ dir: mkdtempSync(join(HOME, 'fu-attempts-')), lane: F.FOLLOWUP_ATTEMPT_LANE })
const { runFollowupPhase, readFollowupContext, sweepFollowupLane, FOLLOWUP_EXPIRE_REASON } = await import('./lib/persona-comment-followup-run.mjs')
const { SupplyLlmSession } = await import('./lib/supply-llm-call.mjs')
const { judgeCommentCall } = await import('./lib/persona-comment-call.mjs')
const { readLedgerToday } = await import('./lib/ops-signals.mjs')
const { commentLoopLimitsFromEnv } = await import('../src/lib/persona-comment-auto-lane')
const { firstCommentReserveOf } = await import('../src/lib/persona-comment-bootstrap-budget')
const { countManagedPostsToday } = await import('../src/lib/persona-comment-bootstrap-source')
const { dedupKeyOf } = await import('../src/lib/persona-comment-queue')
type TargetSource = import('./lib/persona-comment-targets').TargetSource
type FollowupGenerate = import('./lib/persona-comment-followup-run.mjs').FollowupGenerate
type FollowupPhaseReport = import('./lib/persona-comment-followup-run.mjs').FollowupPhaseReport

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`) }
}

// ── 🔴 확정 모델 정본 (임시 HOME · 운영과 같은 모양) ──
const RUN_ID = '20261014-120000'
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
  winner: 'gemini-3.7-flash', decidedBy: 'check', decidedAt: '2026-10-14T00:00:00Z', scoredSamples: 9,
})
writeFileSync(MODEL_CANON_FILE, JSON.stringify(CANON))
mkdirSync(join(REFERENCE_MANIFEST_FILE, '..'), { recursive: true })
writeFileSync(REFERENCE_MANIFEST_FILE, JSON.stringify({
  sanitizedCorpusDigest: 'fedcba9876543210', identityLeakCheck: { ran: true, hits: 0, detail: 'ok' },
}))
const canonRead = readConfirmedSelection()
const PROV = provenanceOf(CANON)

// ── 🔴 승인 profile 파일 (임시 HOME) — 그날 단계 d5 ──
const STAGE = 'd5'
const PROFILE_PATH = join(HOME, 'followup-profile.json')
const PROFILE = {
  v: F.FOLLOWUP_PROFILE_VERSION, stage: F.FOLLOWUP_PROFILE_ALL_STAGES, dailyCount: 40, dailyUsd: 0.08, runMax: 3, perPersonaDailyMax: 3,
  approvedBy: 'fixture-founder', approvedAt: '2026-10-14T09:00:00+09:00',
}
const writeProfile = (p: unknown): void => writeFileSync(PROFILE_PATH, JSON.stringify(p))
const followupOn = (on: boolean): void => {
  if (on) {
    process.env.SORAN_PERSONA_COMMENT_FOLLOWUP = 'on'
    process.env.SORAN_PERSONA_COMMENT_FOLLOWUP_PROFILE = PROFILE_PATH
  } else {
    delete process.env.SORAN_PERSONA_COMMENT_FOLLOWUP
    delete process.env.SORAN_PERSONA_COMMENT_FOLLOWUP_PROFILE
  }
}

/** 🔴 DB 기본 시각 칸(`@default(now())` · `@updatedAt`)도 고정 시계로 채운다 — 발행 트랜잭션이 만든 댓글 시각까지 같은 시계 */
const prisma = withPinnedDbDefaults(new PrismaClient())

// ─────────────────────────────────────────────────────────
// fixture
// ─────────────────────────────────────────────────────────
async function wipe(): Promise<void> {
  await prisma.report.deleteMany({})
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.personaApprovalQueue.deleteMany({})
  await prisma.personaActivityLog.deleteMany({})
  // 🔴 큐 행이 글을 Restrict 로 가리킨다 — 글보다 먼저 지운다(원천 댓글 수가 사는 자리)
  await prisma.originalPostApprovalQueue.deleteMany({})
  await prisma.microSeedRawContent.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
  await prisma.personaGlobalSwitch.deleteMany({})
  await prisma.stageDecision.deleteMany({})
}
/** 🔴 consumer(`consumerEnvOf`)가 넣는 결정 env 모양 그대로 — 표식 · 공개 · 천장. ⑪ 은 실제 consumer 프로세스로 같은 것을 만든다 */
async function stageDecisionToday(release = STAGE, capacity = 'd10'): Promise<void> {
  process.env.SORAN_STAGE_DECISION_DATE = kstDateString(new Date())
  process.env.SORAN_RELEASE_STAGE = release
  process.env.SORAN_CAPACITY_STAGE = capacity
}
const clearDecisionEnv = (): void => {
  for (const k of ['SORAN_STAGE_DECISION_DATE', 'SORAN_RELEASE_STAGE', 'SORAN_CAPACITY_STAGE', 'SORAN_STAGE_PROOF_STAGE', 'SORAN_STAGE_PROOF_DATE']) delete process.env[k]
}
let seq = 0
type P = { id: string; userId: string; code: string }
async function persona(code: string): Promise<P> {
  seq += 1
  const u = await prisma.user.create({ data: { nickname: `fu${seq}zz` }, select: { id: true } })
  const p = await prisma.persona.create({
    data: {
      code, userId: u.id, status: 'active', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기',
      identity: { menopauseStatus: '중', maritalStatus: '기혼' }, voiceCore: { ending: '요', register: '존댓말', length: '짧게' },
      voiceVariations: {}, dailyCap: 10, weeklyCap: 40,
    },
    select: { id: true },
  })
  return { id: p.id, userId: u.id, code }
}
const MIN = 60_000
const KST_OFFSET_MS = 9 * 60 * MIN
const kstDayStartMs = (nowMs: number): number => {
  const kst = new Date(nowMs + KST_OFFSET_MS)
  return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS
}
const managedCreatedAtMs = (nowMs: number, minutesAgo: number): number =>
  Math.max(nowMs - minutesAgo * MIN, kstDayStartMs(nowMs) + 1)
/**
 * 🔴 대화 계획 = 크기(글 id 로 뽑은 분포 값 · 원천 수를 모르면 1 · 상한 12) + 글 id(자리 종류) + 공개 시각(자리 시각)
 *    (`threadPlanOf` — 운영과 같은 함수). 원천 댓글 수는 글마다 PUBLISHED 큐 행의 `gateResults.sourceEvidence` 에 싣는다 —
 *    러너 · 발행 트랜잭션이 운영과 같은 조회로 읽는다. 시나리오가 필요로 하는 계획이 나올 때까지 id 를 바꿔 가며
 *    **찾는다** — 계획을 손으로 만들지 않는다. 자리 시각은 공개 시각의 KST 시계를 따르므로 찾을 때도 공개 시각을 넣는다.
 *    기본: 원천 10 · 계획 10건인 글 id · 2번 자리가 글쓴이 답글("첫 댓글 뒤 글쓴이 답글" 시나리오가 실행마다 같은 모양으로 돈다).
 */
const FU_SOURCE_COMMENTS = 10
type PlanShape = (plan: ReturnType<typeof threadPlanOf>, id: string, startMs: number) => boolean
const DEFAULT_SHAPE: PlanShape = (plan) => plan.size === 10 && plan.slots[0]?.kind === 'author'
function planPostId(n: number, shape: PlanShape, sourceComments: ThreadSource, startMs: number): string {
  for (let k = 0; k < 2_000_000; k += 1) {
    const id = `fu-db-${n}-${k}`
    if (shape(threadPlanOf(id, sourceComments, startMs), id, startMs)) return id
  }
  throw new Error('원하는 모양의 대화 계획을 찾지 못했다 — 시나리오가 실제 계획이 낼 수 없는 모양을 요구한다')
}
/** n번째 자리(순번 n)의 종류 */
const kindAt = (plan: ReturnType<typeof threadPlanOf>, ordinal: number): string | undefined => plan.slots[ordinal - 2]?.kind
async function post(author: P, minutesAgo: number, shape: PlanShape = DEFAULT_SHAPE, sourceComments: number | null = FU_SOURCE_COMMENTS): Promise<string> {
  seq += 1
  const now = Date.now()
  const publishedAt = now - minutesAgo * MIN
  // The bootstrap budget deliberately counts rows created in today's KST
  // operating day. Keep that fact explicit even when CI runs just after
  // midnight and the aged publishAt belongs to yesterday.
  const createdAt = managedCreatedAtMs(now, minutesAgo)
  const p = await prisma.post.create({
    data: {
      id: planPostId(seq, shape, sourceComments, publishedAt),
      boardType: 'FREE', title: `요즘 밤마다 잠이 안 와요 ${seq}`, status: 'PUBLISHED', source: 'SYSTEM',
      content: `새벽 세 시만 되면 눈이 떠져서 다시 잠들기가 어렵네요. 다들 이런 밤 어떻게 보내세요? (${seq})`,
      authorId: author.userId, personaId: author.id, publishAt: new Date(publishedAt),
      createdAt: new Date(createdAt),
    },
    select: { id: true },
  })
  // 🔴 원글 레인이 남기는 PUBLISHED 큐 행 — 원천 댓글 수(목록 관측)가 사는 자리. 운영 글은 전부 이 행이 있다
  const ev = fakeSourceEvidence(new Date(publishedAt), { id: `fu-src-${seq}`, responseComments: sourceComments })
  const raw = await prisma.microSeedRawContent.create({
    data: { origin: 'live', sourceSite: 'sheet:x', sourceUrl: `https://example.invalid/fu${seq}`, sourceArticleId: `FU${seq}`, sourceCapturedAt: new Date(publishedAt), rawTitle: 't', rawBody: 'b' },
    select: { id: true },
  })
  await prisma.originalPostApprovalQueue.create({ data: {
    sourceRawContentId: raw.id, status: 'PUBLISHED', draftTitle: 't', draftBody: 'b', gateVerdict: 'PASS',
    gateResults: { holds: [], blocks: [], [SOURCE_EVIDENCE_KEY]: ev } as never,
    promptVersion: 'p', model: 'm', decidedBy: AUTO_DECIDER, dedupKey: `fu-q-${seq}`, createdPostId: p.id,
  } })
  return p.id
}
/** 실회원(카카오 Account 1)이 쓴 글 — C-2 · 글쓴 회원 id 도 돌려준다(차단 · 글쓴이 답 시나리오) */
async function memberPost(
  minutesAgo: number, shape: PlanShape = (plan) => plan.size >= 3,
  body: { title?: string; content?: string; category?: string } = {},
): Promise<{ id: string; writerId: string }> {
  seq += 1
  const now = Date.now()
  const publishedAt = now - minutesAgo * MIN
  const u = await prisma.user.create({ data: { nickname: `wri${seq}qq` }, select: { id: true } })
  await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `w${seq}` } })
  const p = await prisma.post.create({
    data: {
      // 🔴 실회원 글의 대화 크기 재료는 표지(크기 3 · 러너 · 트랜잭션의 `threadSourceForPost`)
      id: planPostId(seq, shape, MEMBER_POST_SOURCE, publishedAt),
      boardType: 'FREE', title: body.title ?? `요즘 밤마다 잠이 안 와요 ${seq}`, status: 'PUBLISHED', source: 'USER',
      content: body.content ?? `새벽 세 시만 되면 눈이 떠져서 다시 잠들기가 어렵네요. 다들 이런 밤 어떻게 보내세요? (${seq})`,
      ...(body.category === undefined ? {} : { category: body.category }),
      authorId: u.id, publishAt: new Date(publishedAt), createdAt: new Date(managedCreatedAtMs(now, minutesAgo)),
    },
    select: { id: true },
  })
  return { id: p.id, writerId: u.id }
}
/** 글쓴 회원이 자기 글에 단 댓글(답글) */
async function writerSays(postId: string, writerId: string, minutesAgo: number, parentId: string | null): Promise<string> {
  const c = await prisma.comment.create({
    data: { postId, authorId: writerId, content: '저는 따뜻한 우유를 마셔 봤어요', commentOrigin: 'MEMBER', parentId, createdAt: new Date(Date.now() - minutesAgo * MIN) },
    select: { id: true },
  })
  return c.id
}
/** 🔴 운영 소비처와 같은 조회 · 같은 판독으로 그 글의 원천 댓글 수를 읽는다(반례 ④ — 세 소비처가 같은 크기) */
async function sourceOfPost(postId: string): Promise<number | null> {
  const rows = await prisma.originalPostApprovalQueue.findMany({ where: threadSourceQueueWhereOf([postId]), select: THREAD_SOURCE_QUEUE_SELECT })
  return sourceCommentCountOf(threadSourceByPost(rows).get(postId) ?? null)
}
/** 🔴 무인 첫 댓글 레인이 남기는 세 행 그대로 — Comment · Queue(PUBLISHED · auto 표식) · ActivityLog(auto) */
async function autoFirst(by: P, postId: string, minutesAgo: number, text = '저도 새벽에 깨면 다시 잠들기 힘들더라고요. 그럴 땐 뭐 하세요?'): Promise<string> {
  const at = new Date(Date.now() - minutesAgo * MIN)
  const c = await prisma.comment.create({
    data: { postId, authorId: by.userId, content: text, source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: by.id, createdAt: at },
    select: { id: true },
  })
  seq += 1
  await prisma.personaApprovalQueue.create({ data: {
    personaId: by.id, targetPostId: postId, status: 'PUBLISHED', candidateText: text, reactionType: 'question',
    gateStatus: 'pass', gateResults: [], dedupKey: `comment:${postId}:${by.code}:question:${seq}`,
    decidedBy: AUTO_LANE_DECIDED_BY, decidedAt: at, publishedCommentId: c.id,
  } })
  await prisma.personaActivityLog.create({ data: {
    personaId: by.id, kind: 'comment', targetId: c.id, gateStatus: 'pass', decidedBy: AUTO_LANE_ACTIVITY_DECIDED_BY, publishedAt: at, createdAt: at,
  } })
  return c.id
}
async function member(postId: string, minutesAgo: number, parentId: string | null = null): Promise<string> {
  seq += 1
  const u = await prisma.user.create({ data: { nickname: `mem${seq}qq` }, select: { id: true } })
  await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `k${seq}` } })
  const c = await prisma.comment.create({
    data: { postId, authorId: u.id, content: `저도 그래요 ${seq}`, commentOrigin: 'MEMBER', parentId, createdAt: new Date(Date.now() - minutesAgo * MIN) },
    select: { id: true },
  })
  return c.id
}
/** 🔴 시간이 흐른 것처럼 — 그 글의 댓글 · Queue 결정 · ActivityLog 시각을 **같은 폭**으로 과거로 민다(출처 정합 유지) */
async function ageAll(postId: string, minutes: number): Promise<void> {
  const d = minutes * MIN
  const cs = await prisma.comment.findMany({ where: { postId }, select: { id: true, createdAt: true } })
  for (const c of cs) {
    await prisma.comment.update({ where: { id: c.id }, data: { createdAt: new Date(c.createdAt.getTime() - d) } })
    const qs = await prisma.personaApprovalQueue.findMany({ where: { publishedCommentId: c.id }, select: { id: true, decidedAt: true } })
    for (const q of qs) if (q.decidedAt !== null) await prisma.personaApprovalQueue.update({ where: { id: q.id }, data: { decidedAt: new Date(q.decidedAt.getTime() - d) } })
    const ls = await prisma.personaActivityLog.findMany({ where: { targetId: c.id }, select: { id: true, publishedAt: true, createdAt: true } })
    for (const l of ls) {
      await prisma.personaActivityLog.update({ where: { id: l.id }, data: {
        createdAt: new Date(l.createdAt.getTime() - d), ...(l.publishedAt === null ? {} : { publishedAt: new Date(l.publishedAt.getTime() - d) }),
      } })
    }
  }
  const p = await prisma.post.findUniqueOrThrow({ where: { id: postId }, select: { publishAt: true, createdAt: true } })
  await prisma.post.update({ where: { id: postId }, data: {
    // Keep the managed-post row in today's KST budget cohort while aging the
    // public conversation. Otherwise repeated 75-minute aging crosses midnight
    // and tests a different day's budget instead of the five-comment cap.
    createdAt: new Date(Math.max(p.createdAt.getTime() - d, kstDayStartMs(Date.now()) + 1)),
    ...(p.publishAt === null ? {} : { publishAt: new Date(p.publishAt.getTime() - d) }),
  } })
}

/** 🔴 네트워크 0 — 매번 다른 문장(같은 말 반복 차단에 걸리지 않게) · 부른 횟수를 센다 */
/** 🔴 관문 정본을 그대로 통과하는 문장만 — 근거 없는 1인칭 경험(⑦)을 넣지 않는다 */
const REPLIES = [
  '그 시간에 깨면 괜히 생각이 많아지죠. 오늘 밤은 조금 더 편히 주무셨으면 해요.',
  '읽기만 해도 그 새벽이 그려지네요. 다들 비슷한 밤을 보내고 있었나 봐요.',
  '맞아요 그런 날은 하루 종일 멍하죠. 낮에 잠깐이라도 쉬실 수 있으면 좋겠어요.',
  '새벽 세 시라니 너무 공감돼요. 이렇게 털어놓으니 조금은 덜 외로우시죠.',
  '어머 그 마음 알 것 같아요. 잠 못 드는 밤엔 시간이 참 느리게 가죠.',
  '고개가 절로 끄덕여지는 이야기네요. 오늘은 꼭 푹 주무시길 바랄게요.',
]
function fakeGen(texts: readonly string[] = REPLIES): { gen: FollowupGenerate; calls: () => number } {
  let n = 0
  return { gen: async () => { const t = texts[n % texts.length]!; n += 1; return { ok: true, text: t, errorCode: null } }, calls: () => n }
}
function source(): TargetSource {
  return makeDbTargetSource({ prisma, windowStart: new Date(Date.now() - 7 * 86_400_000) })
}
const PASS_AUDIT = { verdict: 'PASS', codes: [], counts: {} }
async function phase(gen: FollowupGenerate, over: Partial<Parameters<typeof runFollowupPhase>[0]> = {}): Promise<FollowupPhaseReport> {
  const now = new Date()
  const ctx = await readFollowupContext({ prisma, now, env: process.env, readText: (p) => readFileSync(p, 'utf-8') })
  return runFollowupPhase({
    prisma, now, env: process.env, source: source(), canon: canonRead,
    makeGenerate: () => gen, generation: { ok: true, reason: '' },
    ledger: { entries: [], capUsd: 0.2, headroom: 1.5 }, attemptStore: freshFollowupAttemptStore(),
    ...ctx, ...over,
  })
}
const personaRows = (postId: string) => prisma.comment.findMany({
  where: { postId, commentOrigin: 'PERSONA' }, orderBy: { createdAt: 'asc' },
  select: { id: true, personaId: true, parentId: true, isDeleted: true, createdAt: true, postId: true },
})
async function provOf(commentId: string): Promise<string> {
  const c = await prisma.comment.findUniqueOrThrow({ where: { id: commentId }, select: { postId: true, personaId: true, createdAt: true, parentId: true } })
  const qs = await prisma.personaApprovalQueue.findMany({ where: { publishedCommentId: commentId },
    select: { targetPostId: true, personaId: true, status: true, decidedBy: true, decidedAt: true } })
  const ls = await prisma.personaActivityLog.findMany({ where: { kind: 'comment', targetId: commentId }, select: { personaId: true, decidedBy: true, publishedAt: true } })
  return personaCommentProvenanceOf({
    comment: { postId: c.postId, personaId: c.personaId, createdAtMs: c.createdAt.getTime(), topLevel: c.parentId === null },
    queues: qs.map((x) => ({ ...x, decidedAtMs: x.decidedAt?.getTime() ?? null })),
    logs: ls.map((x) => ({ ...x, publishedAtMs: x.publishedAt?.getTime() ?? null })),
  })
}
/** 🔴 PENDING 추가 댓글 행을 손으로 넣는다 — planner 를 우회해도 트랜잭션이 막는지 본다 */
async function injectFollowup(
  by: P,
  postId: string,
  stamp: Record<string, unknown>,
  ordinal: number,
  text = '그 시간에 깨면 괜히 생각이 많아지죠. 오늘 밤은 조금 더 편히 주무셨으면 해요.',
): Promise<string> {
  const q = await prisma.personaApprovalQueue.create({
    data: {
      personaId: by.id, targetPostId: postId, status: 'PENDING',
      candidateText: text,
      reactionType: 'experience', gateStatus: 'pass',
      gateResults: GATE_CODES.map((g) => ({ gate: g, outcome: 'pass', detail: 'fx' })),
      dedupKey: F.followupKeyOf(postId, ordinal), editDiff: JSON.parse(JSON.stringify({ [F.FOLLOWUP_STAMP_FIELD]: stamp })),
      generatedModel: PROV.model, canonRunId: PROV.canonRunId, canonDigest: PROV.canonDigest,
    },
    select: { id: true },
  })
  return q.id
}
const stamp = (postId: string, ordinal: number, parentCommentId: string | null, hook = 'question') =>
  ({ v: F.FOLLOWUP_STAMP_VERSION, postId, ordinal, parentCommentId, hook })

async function main(): Promise<void> {
  console.log('\n══ 첫 댓글 뒤 추가 댓글 — 격리 DB 실행 검사 (운영 DB 0 · 네트워크 0) ══\n')
  check('🔴 임시 HOME 의 확정 정본이 운영과 같은 함수로 확정된다', canonRead.selection?.status === 'confirmed', canonRead.detail)
  const midnightKst = Date.parse('2026-10-15T00:05:00+09:00')
  check('🔴 자정 직후에도 오래된 공개 글의 createdAt 은 오늘 KST 예산 cohort 에 남는다',
    kstDateString(new Date(managedCreatedAtMs(midnightKst, 120))) === '2026-10-15')

  console.log('\n① 기본 OFF — 스위치가 없으면 아무것도 바뀌지 않는다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(false)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03')
    const pid = await post(a, 120); await autoFirst(b, pid, 100)
    const before = { q: await prisma.personaApprovalQueue.count(), c: await prisma.comment.count() }
    const g = fakeGen()
    const r = await phase(g.gen)
    check('🔴 OFF → outcome OFF · provider 0 · Queue·Comment 행 변화 0', r.outcome === 'OFF' && g.calls() === 0
      && (await prisma.personaApprovalQueue.count()) === before.q && (await prisma.comment.count()) === before.c, r.reason)
    process.env.SORAN_PERSONA_COMMENT_FOLLOWUP = 'ON'
    const r2 = await phase(g.gen)
    check('🔴 오타 값(ON) → OFF', r2.outcome === 'OFF' && g.calls() === 0)
    followupOn(false)
  }

  console.log('\n② 첫 댓글 회귀 — 스위치 on 이어도 첫 댓글 경로는 그대로 1건 · 추가 댓글 0(시간차)')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); await persona('P02'); await persona('P03')
    const pid = await post(a, 10)
    const g = fakeGen()
    const r = await runCommentLoop({
      prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
      makeGenerate: () => async () => ({ ok: true, text: '읽으면서 고개가 계속 끄덕여졌어요. 그런 밤은 괜히 마음이 싱숭생숭하죠. 오늘은 푹 주무셨으면 좋겠네요~', errorCode: null }),
      generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
      followupPhase: () => phase(g.gen),
    })
    const cs = await personaRows(pid)
    check('🔴 첫 댓글 정확히 1건 · 최상위 · 출처 auto', cs.length === 1 && cs[0]!.parentId === null && (await provOf(cs[0]!.id)) === 'auto',
      `${cs.length} ${JSON.stringify(r.sweepAfter?.lines)}`)
    check('🔴 같은 회차 추가 댓글 0 · provider 0(방금 단 첫 댓글 → 시간차)', g.calls() === 0 && r.followup !== null && r.followup?.enqueued === 0,
      JSON.stringify(r.followup?.lines))
    // 🔴 대화 감사 FAIL 이어도 첫 댓글은 멈추지 않는다 — 브레이크는 추가 댓글만 막는다
    const pid2 = await post(a, 10)
    const g2 = fakeGen()
    const r2 = await runCommentLoop({
      prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
      makeGenerate: () => async () => ({ ok: true, text: '어머 그 새벽 얼마나 길게 느껴지셨을까요. 오늘은 꼭 푹 주무셨으면 좋겠어요.', errorCode: null }),
      generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
      followupPhase: () => phase(g2.gen, { conversationAudit: { verdict: 'FAIL', codes: ['FOLLOWUP_SELF'], counts: {} } }),
    })
    const cs2 = await personaRows(pid2)
    check('🔴 대화 감사 FAIL → 첫 댓글은 그대로 1건(auto) · 추가 댓글 provider 0',
      cs2.length === 1 && (await provOf(cs2[0]!.id)) === 'auto' && g2.calls() === 0 && r2.followup?.outcome === 'TICK_ZERO',
      `${cs2.length} ${r2.followup?.reason} ${JSON.stringify(r2.outcomes.map((o) => o.step + ':' + o.reason))}`)
    // 🔴 실회원 글(2026-12-16 결정 b · c · g) — 가입인사(짧은 본문)에도 첫 댓글 · 위기 신호 글은 provider 전에 빼고 알린다 · 관측 줄
    const greet = await memberPost(10, undefined, { title: '안녕하세요', content: '반가워요', category: '가입인사' })
    const crisisPost = await memberPost(10, undefined, { title: '요즘 너무 힘들어요', content: '요즘은 정말 죽고 싶다는 생각만 들어요.' })
    const firstAlerts: { lane: string; targetId: string }[] = []
    const asked: string[] = []
    const r3 = await runCommentLoop({
      prisma, now: new Date(), env: process.env, live: true, source: source(), canon: canonRead,
      makeGenerate: () => async ({ input }) => {
        asked.push(input.post.id)
        return { ok: true, text: '반갑습니다~ 저도 여기 온 지 얼마 안 됐어요. 자주 이야기 나눠요.', errorCode: null }
      },
      generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: freshAttemptStore(),
      crisisNotify: async (holds) => { firstAlerts.push(...holds.map((h) => ({ lane: h.lane, targetId: h.targetId }))); return { sent: holds.length, failed: 0 } },
    })
    const greetRows = await personaRows(greet.id)
    check('🔴 C-2 실회원 가입인사(짧은 본문) — 첫 댓글 1건이 달린다',
      greetRows.length === 1 && greetRows[0]!.parentId === null, `${greetRows.length} · ${JSON.stringify(r3.outcomes.filter((o) => o.postId === greet.id).map((o) => o.step + ':' + o.reason))}`)
    check('🔴 C-2 위기 신호 실회원 글 — provider 0 · 첫 댓글 0 · 알림은 그 글로',
      !asked.includes(crisisPost.id) && (await personaRows(crisisPost.id)).length === 0
      && firstAlerts.some((x) => x.lane === 'member-post' && x.targetId === crisisPost.id), `${asked.join(',')} · ${JSON.stringify(firstAlerts)}`)
    check('🔴 C-2 첫 댓글 관측 줄 — 실회원 글 대상 · 적재 · 위기로 안 엶',
      r3.lines.some((l) => /^첫 댓글 · 실회원 글 대상 [2-9]\d* · 적재 [1-9]\d* · 위기로 안 엶 1$/.test(l)),
      r3.lines.filter((l) => l.startsWith('첫 댓글 · 실회원')).join(' / '))
    followupOn(false)
  }

  console.log('\n③ 정상 — 첫 댓글(질문) 뒤 답글 1건 · 정본 표식 · 장부 단계 분리 · 단계 증거 분리')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); const first = await autoFirst(b, pid, 180)
    // 🔴 실제 장부 세션 — 추가 댓글 생성이 `commentFollowupGen` 줄로 남는가(가짜 fetch · 네트워크 0)
    const ledgerDir = join(HOME, 'ledger-followup')
    mkdirSync(ledgerDir, { recursive: true })
    const session = new SupplyLlmSession({ runId: 'fu-db', dir: ledgerDir, limits: commentLoopLimitsFromEnv({}, null).limits })
    const realFetch = globalThis.fetch
    process.env.GEMINI_API_KEY = 'fixture-fake-key'
    let genFetch = 0
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).includes(':countTokens')) return new Response(JSON.stringify({ totalTokens: 1400 }), { status: 200 })
      genFetch += 1
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ comment: REPLIES[0] }) }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1400, candidatesTokenCount: 60, totalTokenCount: 1460 },
      }), { status: 200 })
    }) as typeof globalThis.fetch
    let r: FollowupPhaseReport
    try {
      const gen: FollowupGenerate = async ({ model }) => judgeCommentCall(await session.call({
        stage: 'commentFollowupGen', model: model as 'gemini-3.7-flash', systemPrompt: 's', userPayload: 'u', maxOutputTokens: 800, timeoutMs: 5_000,
      }))
      r = await phase(gen)
    } finally { globalThis.fetch = realFetch }
    const cs = await personaRows(pid)
    const fu = cs.find((c) => c.id !== first)
    check('🔴 Persona 댓글 총 2건 — 추가 1건', cs.length === 2, `${cs.length} ${JSON.stringify(r.lines)} ${JSON.stringify(r.sweepAfter?.lines)}`)
    check('🔴 추가 댓글은 첫 댓글(질문)에 글쓴이가 단 답글 · 첫 댓글 Persona 아님',
      fu !== undefined && fu.parentId === first && fu.personaId === a.id && fu.personaId !== b.id)
    const q = fu === undefined ? null : await prisma.personaApprovalQueue.findFirst({ where: { publishedCommentId: fu.id },
      select: { decidedBy: true, status: true, dedupKey: true, editDiff: true } })
    const log = fu === undefined ? null : await prisma.personaActivityLog.findFirst({ where: { targetId: fu.id }, select: { decidedBy: true } })
    check('🔴 Queue PUBLISHED · 정본 표식 · 열쇠 (글·순번2) · 도장', q?.status === 'PUBLISHED' && q.decidedBy === FOLLOWUP_LANE_DECIDED_BY
      && q.dedupKey === F.followupKeyOf(pid, 2) && F.verifyStamp(F.stampFromEditDiff(q.editDiff), { postId: pid, dedupKey: q.dedupKey }).ok)
    check('🔴 ActivityLog 표식 auto-followup', log?.decidedBy === FOLLOWUP_LANE_ACTIVITY_DECIDED_BY)
    check('🔴 출처: 첫 댓글 auto · 추가 댓글 followup', (await provOf(first)) === 'auto' && fu !== undefined && (await provOf(fu.id)) === 'followup')
    const led = readLedgerToday(ledgerDir, new Date())
    const stages = (led.entries ?? []).filter((e) => e.status !== 'blocked' && e.stage !== 'countTokens').map((e) => e.stage)
    check('🔴 장부 — 유료 줄은 commentFollowupGen 만(commentGen 0)', genFetch === 1 && stages.length > 0 && stages.every((s) => s === 'commentFollowupGen'), JSON.stringify(stages))
    // 🔴 단계 증거 — 실제 행의 출처로 증거 입력을 만들어 정본 판정에 넣는다(자동 발행 글 모양 · 첫 댓글 1건만 증거)
    const kstDate = kstDateString(new Date())
    const pub = await prisma.post.findUniqueOrThrow({ where: { id: pid }, select: { publishAt: true } })
    const evPost = async (relabel: boolean) => ({
      postId: pid, queueId: 'q-fx', publishedAtMs: pub.publishAt!.getTime(), unattended: true, queueRows: 1, publishLogs: 1,
      sourceComments: await sourceOfPost(pid),
      authorPersonaId: a.id, decider: 'auto' as const, release: 'STAMPED_ELIGIBLE' as const,
      personaComments: await Promise.all(cs.map(async (c) => {
        const prov = await provOf(c.id)
        // 🔴 대조군 — #707 분리가 없던 것처럼 추가 댓글을 수동(none)으로 보면 상한 1 에 걸려야 한다
        return { id: c.id, personaId: c.personaId, parentId: c.parentId, reported: false,
          createdAtMs: c.createdAt.getTime(), topLevel: c.parentId === null,
          provenance: (relabel && prov === 'followup' ? 'none' : prov) as never }
      })),
      // 🔴 대화 감사는 발행 당시 순서·삭제 이력·신고 시각을 본다. 실제 repo 경로와 같은 시간순 장부를 준다.
      conversationComments: await Promise.all(cs.map(async (c) => {
        const prov = await provOf(c.id)
        return {
          id: c.id, personaId: c.personaId, parentId: c.parentId, commentOrigin: 'PERSONA' as const,
          isDeleted: false, createdAtMs: c.createdAt.getTime(), reportedAtMs: null,
          provenance: (relabel && prov === 'followup' ? 'none' : prov) as never,
        }
      })),
      replyParentIds: cs.flatMap((c) => c.parentId === null ? [] : [c.parentId]),
    })
    const factsOf = async (relabel: boolean) => ({
      kstDate, stage: 'd5' as const, decision: null, readAtMs: Date.now() + 9 * 3_600_000, posts: [await evPost(relabel)], orphanPublishLogs: 0, unloggedPublishes: 0,

      audits: { rows: [] },
    })
    const ev = judgeEvidenceForTarget(kstDate, 'd5', 1, await factsOf(false), null)
    const COMMENT_FAIL = ['DUP_COMMENT', 'COMMENT_SELF', 'COMMENT_PROVENANCE_BROKEN', 'COMMENT_MANUAL_PERSONA']
    check('🔴 하루 판정: 실제 행의 첫 댓글·추가 댓글은 댓글 무결성 코드를 내지 않고 · 글당 댓글에는 둘 다 든다',
      !ev.codes.some((c) => COMMENT_FAIL.includes(c)) && ev.counts.personaComments === 2,
      `${ev.codes.join(',')} ${JSON.stringify(ev.counts)}`)
    const evBad = judgeEvidenceForTarget(kstDate, 'd5', 1, await factsOf(true), null)
    check('🔴 대조군 — 같은 행을 수동 출처로 섞으면 COMMENT_MANUAL_PERSONA(검사가 빈말이 아니다)', evBad.codes.includes('COMMENT_MANUAL_PERSONA'), evBad.codes.join(','))
    check('🔴 대화 감사 PASS(실제 행)', judgeConversationAudit([await evPost(false)]).verdict === 'PASS')
    void readStageEvidenceFacts
    followupOn(false)
  }

  console.log('\n③-b 🔴 seed 공유 수를 못 셌다 — 첫 댓글과 같은 정본: 회차 전체 유료 호출 0 (2026-11-07)')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); await autoFirst(b, pid, 180)
    const f = fakeGen()
    const r = await phase(f.gen, { source: { ...source(), seedUseCount: async (code: string) => (code === 'P04' ? null : 1) } })
    check('🔴 🔴 다른 active Persona 하나의 seed 공유 수를 몰라도 회차 전체 유료 호출 0 · 추가 댓글 0 · 사유를 남긴다',
      f.calls() === 0 && r.providerCalls === 0 && (await personaRows(pid)).length === 1 && r.lines.some((l) => l.includes('seedUseCount')),
      `${f.calls()} · ${JSON.stringify(r.lines)}`)
    const f2 = fakeGen()
    const r2 = await phase(f2.gen)
    check('🟢 대조 — 같은 상태에서 seed 를 다 세면 추가 댓글 유료 호출이 난다', f2.calls() > 0 && r2.providerCalls > 0, JSON.stringify(r2.lines))
  }

  console.log('\n③-b2 🔴 ⑥-A 표시명(실회원 · Persona)을 못 읽었다 — 회차 전체 유료 호출 0 (2026-12-07)')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); await autoFirst(b, pid, 180)
    for (const field of ['knownNames', 'personaNames'] as const) {
      const f = fakeGen()
      const r = await phase(f.gen, { source: { ...source(), [field]: async () => undefined } })
      check(`🔴 ${field} 를 못 읽으면 유료 호출 0 · 추가 댓글 0 · 사유를 남긴다`,
        f.calls() === 0 && r.providerCalls === 0 && (await personaRows(pid)).length === 1 && r.lines.some((l) => l.includes(field)),
        `${f.calls()} · ${JSON.stringify(r.lines)}`)
    }
    const f2 = fakeGen()
    const r2 = await phase(f2.gen)
    check('🟢 대조 — 두 집합을 다 읽으면 추가 댓글 유료 호출이 난다', f2.calls() > 0 && r2.providerCalls > 0, JSON.stringify(r2.lines))
    followupOn(false)
  }

  console.log('\n③-c 🔴 카드 상한 — 고르는 순간에 발행 트랜잭션과 같은 planCap 으로 뺀다 (2026-11-21)')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); await autoFirst(b, pid, 180)
    const full = { limits: { dailyCap: 2, weeklyCap: 8 }, used: { usedToday: 2, usedWeek: 2 } }
    const room = { limits: { dailyCap: 2, weeklyCap: 8 }, used: { usedToday: 0, usedWeek: 0 } }
    const capsOf = (roomy: readonly string[]) => new Map(['P01', 'P02', 'P03', 'P04'].map((c) => [c, roomy.includes(c) ? room : full]))
    const f = fakeGen()
    const r = await phase(f.gen, { source: { ...source(), capStates: async () => capsOf([]) } })
    check('🔴 🔴 모두 상한이 찼으면 아무도 고르지 않는다 — 유료 호출 0 · 추가 댓글 0 · "상한 찬 Persona" 로그',
      f.calls() === 0 && (await personaRows(pid)).length === 1 && r.lines.some((l) => l.includes('상한 찬 Persona')),
      `${f.calls()} · ${JSON.stringify(r.lines)}`)
    const f2 = fakeGen()
    const r2 = await phase(f2.gen, { source: { ...source(), capStates: async () => null } })
    check('🔴 상한 사용량을 못 읽으면 회차 유료 호출 0 · 사유를 남긴다(seedUseCount 와 같은 경로)',
      f2.calls() === 0 && r2.lines.some((l) => l.includes('capStates')), `${f2.calls()} · ${JSON.stringify(r2.lines)}`)
    const f3 = fakeGen()
    const r3 = await phase(f3.gen, { source: { ...source(), capStates: async () => capsOf(['P03']) } })
    check('🟢 대조 — 여유 있는 사람(P03)이 있으면 그 사람으로 유료 호출이 난다', f3.calls() > 0 && r3.providerCalls > 0, JSON.stringify(r3.lines))
    followupOn(false)
  }

  console.log('\n④ 계획 10건을 마감 안에 다 채운다 — 넘지 않음 · 일반 Persona 두 번까지 · 글쓴이 답글 최대 3회')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02')
    for (let i = 3; i <= 12; i += 1) await persona(`P${String(i).padStart(2, '0')}`)
    // 🔴 회차마다 20분씩 늙힌다. 자리마다 그 자리 시각(atMs)까지 기다린 뒤 다음 회차 몫(20분)을 더해도 마감 안에 끝나는
    //    계획이어야 "계획을 다 채운다"를 잴 수 있다 — 그런 계획을 고른다
    const STEP = 20
    const fits: PlanShape = (plan, id, startMs) => DEFAULT_SHAPE(plan, id, startMs)
      && plan.slots.reduce((t, x) => Math.max(t, x.atMs) + STEP * MIN, startMs + 20 * MIN) < startMs + F.FOLLOWUP_POST_AGE_MAX_MS
    const pid = await post(a, 20, fits); await autoFirst(b, pid, 15)
    // 🔴 서로 다른 도입·내용의 질문이 계속 생겨도 계획 크기(10)에서 멈춰야 한다
    const asks = [
      '잠이 깨는 시간이 길어지면 마음도 지치지요. 오늘 밤은 조금 나아지셨을까요?',
      '새벽 공기가 유난히 무겁게 느껴질 때가 있더라고요. 지금은 괜찮으신가요?',
      '가만히 누워 있으면 생각만 더 많아져서 힘들지요. 따뜻한 물은 드셔보셨어요?',
      '아침이 오기만 기다리는 밤이라니 속상하셨겠어요. 낮에는 좀 쉬셨나요?',
      '뒤척이는 소리까지 크게 들리는 날이 있지요. 요즘 계속 그러신 건가요?',
      '몸은 피곤한데 잠이 달아나면 참 야속하죠. 오늘은 일찍 누우실 수 있나요?',
      '비슷한 시간을 보내는 분들이 생각보다 많네요. 방 온도는 괜찮으셨어요?',
      '긴 밤을 혼자 견딘 느낌이 드셨겠어요. 낮잠은 줄여보신 적 있나요?',
      '마음을 내려놓으려 해도 쉽지 않은 밤이 있죠. 음악을 작게 틀어보셨나요?',
      '잠깐이라도 깊이 자는 게 소원처럼 느껴질 때가 있어요. 오늘 컨디션은 어떠세요?',
      '이야기를 꺼내주셔서 다른 분들도 고개를 끄덕일 것 같아요. 지금도 잠이 부족하신가요?',
      '밤마다 시계를 보게 되면 더 초조해지지요. 시계를 치워보신 적은 있으세요?',
    ]
    const g = fakeGen(asks)
    const roundLines: string[] = []
    for (let round = 0; round < 24; round += 1) {
      const report = await phase(g.gen)
      roundLines.push(
        `r${round + 1}:${report.outcome}:${report.reason}:${report.lines.join(' / ')}`
        + `:before=${report.sweepBefore?.lines.join(' / ') ?? ''}`
        + `:after=${report.sweepAfter?.lines.join(' / ') ?? ''}`,
      )
      await ageAll(pid, STEP)
    }
    const cs = await personaRows(pid)
    const queueRows = await prisma.personaApprovalQueue.findMany({
      where: { targetPostId: pid, dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } },
      orderBy: { createdAt: 'asc' },
      select: { dedupKey: true, status: true, declineReason: true, persona: { select: { code: true } } },
    })
    const authorRows = cs.filter((c) => c.personaId === a.id)
    const nonAuthorIds = cs.filter((c) => c.personaId !== a.id).map((c) => c.personaId)
    // 🔴 질문이 계속 이어지는 대화 — 계획 크기까지 실제로 닿아야 "넘지 않는다"가 빈말이 아니다
    check(
      '🔴 Persona 댓글 정확히 10(이 글의 계획) · 넘지 않음 · 추가 9 · 대화 마감 안',
      cs.length === threadSizeOf(pid, await sourceOfPost(pid))
      && cs.length === 10,
      `${cs.length} · queues=${JSON.stringify(queueRows)} · ${roundLines.join(' || ')}`,
    )
    const nonAuthorRows = cs.filter((c) => c.personaId !== a.id)
    check('🔴 일반 Persona는 두 번까지(새 댓글은 한 번) · 글쓴이는 서로 다른 대상에 답글 최대 3회 · 최상위 0',
      [...new Set(nonAuthorIds)].every((id) => {
        const mine = nonAuthorRows.filter((c) => c.personaId === id)
        return mine.length <= 2 && mine.filter((c) => c.parentId === null).length <= 1
      })
      && authorRows.length <= 3
      && authorRows.every((c) => c.parentId !== null),
      `일반=${nonAuthorIds.length}/${new Set(nonAuthorIds).size} 글쓴이=${authorRows.length}`)
    const parents = cs.filter((c) => c.parentId !== null)
    let orphan = 0; let self = 0
    for (const c of parents) {
      const p = await prisma.comment.findUnique({ where: { id: c.parentId! }, select: { postId: true, personaId: true, commentOrigin: true } })
      if (p === null || p.postId !== pid || p.commentOrigin !== 'PERSONA') orphan += 1
      else if (p.personaId === c.personaId) self += 1
    }
    check('🔴 고아·다른 글·실회원 대상 답글 0 · 자기 댓글 답글 0', orphan === 0 && self === 0, `orphan=${orphan} self=${self}`)
    const keys = await prisma.personaApprovalQueue.findMany({ where: { targetPostId: pid, dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } }, select: { dedupKey: true } })
    check('🔴 추가 열쇠는 순번마다 하나', new Set(keys.map((k) => k.dedupKey)).size === keys.length)
    followupOn(false)
  }

  console.log('\n④-b 🔴 배포 밤 열린 글(리듬 P1 반례 ⑤) — 옛 계획으로 이미 단 댓글이 새 계획보다 많아도 트랜잭션이 깨지지 않는다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02')
    for (let i = 3; i <= 12; i += 1) await persona(`P${String(i).padStart(2, '0')}`)
    // 🔴 배포 전 계획으로 대화가 열려 있던 글 — 공개 60분 전 · 대화 마감(8시간) 안 · 원천을 아는 동안 계획 6.
    //    크기는 원천 수의 크기를 따르지 않으므로, 새 계획이 이미 단 댓글보다 작은 모양은 원천 관측을 더는 읽지 못하는 것(계획 1)으로 만든다
    const BIG = 6
    const SMALL = 1
    const pid = await post(a, 60, (plan) => plan.size === BIG, FU_SOURCE_COMMENTS); await autoFirst(b, pid, 50)
    check('fixture 전제 — 이 글의 계획은 원천 수의 크기와 무관하다(원천 2 · 10 · 30 모두 계획 6 · 모름이면 1)',
      [2, FU_SOURCE_COMMENTS, 30].every((n) => threadSizeOf(pid, n) === BIG) && threadSizeOf(pid, null) === SMALL)
    const g = fakeGen()
    for (let round = 0; round < 24 && (await personaRows(pid)).length < 3; round += 1) {
      await phase(g.gen)
      await ageAll(pid, 20)
    }
    const before = await personaRows(pid)
    check('fixture 전제 — 옛 큰 계획으로 첫 댓글 + 추가 2 가 붙었다(Persona 3건)', before.length === 3, String(before.length))
    // 🔴 같은 글의 새 계획이 작다(원천 관측을 못 읽음 → 계획 1) — 이미 단 3건은 그대로 둔다
    const qRow = await prisma.originalPostApprovalQueue.findFirstOrThrow({ where: { createdPostId: pid }, select: { id: true, gateResults: true } })
    const gate = qRow.gateResults as Record<string, unknown>
    const ev = gate[SOURCE_EVIDENCE_KEY] as { response: Record<string, unknown> }
    const reSource = async (n: number | null): Promise<void> => {
      await prisma.originalPostApprovalQueue.update({ where: { id: qRow.id },
        data: { gateResults: { ...gate, [SOURCE_EVIDENCE_KEY]: { ...ev, response: { ...ev.response, comments: n } } } as never } })
    }
    await reSource(null)
    check('🔴 세 소비처와 같은 판독 — 큐 행에서 다시 읽은 원천 수 모름 · 계획 1', (await sourceOfPost(pid)) === null
      && threadSizeOf(pid, await sourceOfPost(pid)) === SMALL)
    const callsBefore = g.calls()
    const r = await phase(g.gen)
    const after = await personaRows(pid)
    check('🔴 (가) 새 계획보다 많은 열린 글 → 추가 0(STOP) · provider 0 · 이미 단 댓글 지움 0 · 수가 회차 줄에 남는다',
      after.length === before.length && after.every((c) => !c.isDeleted) && g.calls() === callsBefore
      && r.lines.some((l) => l.includes('계획보다 Persona 댓글이 많은 열린 글 1편') && l.includes(`${before.length}/${SMALL}`)),
      `${r.outcome} · ${r.lines.join(' / ')}`)
    // 🔴 (나) 원천 관측이 다시 읽히는 글(계획 6)은 추가 자리가 다시 생긴다 — 같은 판독으로 GO
    await reSource(FU_SOURCE_COMMENTS)
    // 다음 자리의 목표 시각(계획 6 의 4번 자리)까지 회차를 잇는다 — 한 회차에 한 글에는 최대 한 건이다
    let r2 = await phase(g.gen)
    for (let round = 0; round < 24 && (await personaRows(pid)).length === before.length
      && !r2.lines.some((l) => l.includes('계획보다 Persona 댓글이 많은')); round += 1) {
      await ageAll(pid, 20)
      r2 = await phase(g.gen)
    }
    const grown = await personaRows(pid)
    check('🟢 (나) 새 계획이 크면 추가 자리 — 한 건 더 발행 · 계획 넘음 줄 없음',
      grown.length === before.length + 1 && !r2.lines.some((l) => l.includes('계획보다 Persona 댓글이 많은')),
      `${grown.length} · ${r2.lines.join(' / ')} · after=${r2.sweepAfter?.lines.join(' / ') ?? ''}`)
    // 🔴 (다) 다시 작아진 계획(1) — 앞 계획으로 적재돼 기다리던 후보가 새 계획에서 발행에 걸려도 트랜잭션은 던지지 않고 막는다
    await reSource(null)
    const c = await persona('P13')
    const pending = await injectFollowup(c, pid, stamp(pid, grown.length + 1, null), grown.length + 1)
    let thrown: string | null = null
    let res: Awaited<ReturnType<typeof publishCandidateTx>> | null = null
    try { res = await publishCandidateTx(prisma, { id: pending, now: new Date(), followupLane: true }) } catch (e) { thrown = String(e) }
    check('🔴 (다) 옛 계획 PENDING → 발행 트랜잭션이 던지지 않고 막는다 · Comment 0 추가',
      thrown === null && res !== null && res.kind === 'blocked' && (await personaRows(pid)).length === grown.length
      && res.blocks.some((x) => x.message.includes(`${grown.length}건`) && x.message.includes(`대화 계획 ${SMALL}건`)),
      thrown ?? JSON.stringify(res))
    followupOn(false)
  }

  console.log('\n⑤ 실회원 대화(C-1 · 2026-12-12) — Persona 에게 온 말에 그 Persona 가 답한다 · 차단 · 실회원끼리 · 실회원 수로 줄이지 않는다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); const lastAuthor = await persona('P03')
    for (let i = 4; i <= 6; i += 1) await persona(`P0${i}`)
    // Persona 첫 댓글에 단 실회원 답 → 그 Persona(b)가 답한다
    const asked = await post(a, 120); const askedFirst = await autoFirst(b, asked, 100); const toB = await member(asked, 50, askedFirst)
    // 같은 모양 · 그 회원이 b 를 차단했다 → b 는 그 회원에게 답하지 않는다
    const blocked = await post(a, 120); const blockedFirst = await autoFirst(b, blocked, 100); const toBlocked = await member(blocked, 50, blockedFirst)
    const blocker = (await prisma.comment.findUniqueOrThrow({ where: { id: toBlocked }, select: { authorId: true } })).authorId!
    await prisma.userBlock.create({ data: { blockerId: blocker, blockedUserId: b.userId } })
    // 실회원끼리 답글 사슬 → Persona 가 답글로 끼지 않는다
    const chain = await post(a, 120); await autoFirst(b, chain, 100); const m1 = await member(chain, 60); const m2 = await member(chain, 50, m1)
    // 마지막 말이 실회원(최상위) · 실회원 1건 — 더는 멈추거나 1건으로 줄이지 않는다
    //    🔴 글에 바로 단 말은 글쓴이에게 온 말 — 글쓴 Persona 가 답한다(2026-12-16). 글쓴이를 a 와 가른다 —
    //       한 회차에 한 Persona 는 한 글에만 서고(같은 회차 같은 Persona), a 는 실회원 3건 글의 답 자리에 먼저 선다
    const last = await post(lastAuthor, 120); await autoFirst(b, last, 100); const lastMember = await member(last, 50)
    // 실회원 3건 — 판정도 발행 트랜잭션도 끊지 않는다(C-2 · 네 사본을 지웠다)
    const three = await post(a, 120); await member(three, 115); await member(three, 114); await member(three, 113); await autoFirst(b, three, 100)
    // 🔴 위기 신호(2026-12-16 조건 3) — Persona 에게 온 실회원 말에 위기 표현 → 그 Persona 도 답하지 않는다 · 알림은 같은 대상 한 번
    const crisis = await post(a, 120); const crisisFirst = await autoFirst(b, crisis, 100); const toCrisis = await member(crisis, 50, crisisFirst)
    await prisma.comment.update({ where: { id: toCrisis }, data: { content: '요즘은 정말 죽고 싶다는 생각만 들어요' } })
    const alerts: string[][] = []
    const crisisNotify = async (holds: readonly { targetId: string }[]) => { alerts.push(holds.map((h) => h.targetId)); return { sent: holds.length, failed: 0 } }
    const g = fakeGen()
    const reports: FollowupPhaseReport[] = []
    for (let round = 0; round < 3; round += 1) {
      reports.push(await phase(g.gen, { crisisNotify }))
      for (const p of [asked, blocked, chain, last, three, crisis]) await ageAll(p, 75)
    }
    const answers = (await personaRows(asked)).filter((x) => x.parentId === toB)
    check('🔴 Persona 댓글에 단 실회원 답 → 말을 들은 그 Persona 가 답했다(한 번)', answers.length === 1 && answers[0]!.personaId === b.id,
      JSON.stringify(answers.map((x) => x.personaId === b.id ? 'b' : 'other')))
    check('🔴 차단한 Persona 는 그 회원에게 답하지 않는다', !(await personaRows(blocked)).some((x) => x.parentId === toBlocked))
    const chainRows = await personaRows(chain)
    check('🔴 실회원 ↔ 실회원 사슬에는 답글로 끼지 않는다', !chainRows.some((x) => x.parentId === m1 || x.parentId === m2))
    check('🔴 마지막 말이 실회원이어도 추가 댓글이 이어진다(멈춤 지움)', (await personaRows(last)).length >= 2, `${(await personaRows(last)).length}`)
    // 🔴 글에 바로 단 실회원 말(최상위) → 글쓴 Persona 가 한 번 답한다 · 실제 행 그대로 대화 감사가 PASS 다(2026-12-16) —
    //    감사가 이 답을 대상 무효(FOLLOWUP_TARGET_INVALID)로 보면 그날 추가 댓글 전체가 멈춘다
    const lastRows = await personaRows(last)
    const toLastMember = lastRows.filter((x) => x.parentId === lastMember)
    check('🔴 Persona 글에 바로 단 실회원 말 → 글쓴 Persona 가 그 말에 한 번 답했다',
      toLastMember.length === 1 && toLastMember[0]!.personaId === lastAuthor.id,
      JSON.stringify(lastRows.map((x) => `${x.personaId === lastAuthor.id ? 'author' : 'other'}:${x.parentId === lastMember ? 'member' : x.parentId === null ? 'top' : 'reply'}`)))
    const lastAll = await prisma.comment.findMany({
      where: { postId: last }, orderBy: { createdAt: 'asc' },
      select: { id: true, personaId: true, parentId: true, commentOrigin: true, isDeleted: true, createdAt: true },
    })
    const lastAudit = judgeConversationAudit([{
      postId: last, queueId: 'q-fx', publishedAtMs: Date.now() - 120 * 60_000, unattended: true, queueRows: 1, publishLogs: 1,
      sourceComments: await sourceOfPost(last),
      authorPersonaId: lastAuthor.id, decider: 'auto' as const, release: 'STAMPED_ELIGIBLE' as const,
      personaComments: await Promise.all(lastRows.filter((x) => !x.isDeleted).map(async (c) => ({
        id: c.id, personaId: c.personaId, parentId: c.parentId, reported: false,
        createdAtMs: c.createdAt.getTime(), topLevel: c.parentId === null, provenance: (await provOf(c.id)) as never,
      }))),
      conversationComments: await Promise.all(lastAll.map(async (c) => ({
        id: c.id, personaId: c.personaId, parentId: c.parentId, commentOrigin: c.commentOrigin,
        isDeleted: c.isDeleted, createdAtMs: c.createdAt.getTime(), reportedAtMs: null,
        provenance: c.commentOrigin === 'PERSONA' ? (await provOf(c.id)) as never : null,
      }))),
    }])
    check('🔴 실제 행 대화 감사 — 글쓴 Persona 가 최상위 실회원 말에 답한 글 → PASS(대상 무효 0)',
      lastAudit.verdict === 'PASS' && !lastAudit.codes.includes('FOLLOWUP_TARGET_INVALID'), JSON.stringify(lastAudit))
    check('🔴 실회원 3건 글에도 추가 댓글이 이어진다(C-2 · 발행 트랜잭션 사본도 지웠다)', (await personaRows(three)).length >= 2, `${(await personaRows(three)).length}`)
    check('🔴 위기 신호가 든 실회원 말에는 답하지 않는다(유료 호출 전에 뺀다)', !(await personaRows(crisis)).some((x) => x.parentId === toCrisis))
    check('🔴 위기 신호 — 회차 로그에 「위기로 안 엶」 · 알림 주입이 그 댓글을 받는다',
      reports.some((r) => r.lines.some((l) => /위기로 안 엶 [1-9]/.test(l))) && alerts.some((x) => x.includes(toCrisis)),
      reports.map((r) => r.lines.filter((l) => l.includes('실회원 답 자리') || l.includes('위기')).join(' / ')).join(' || '))
    check('🔴 관측 줄 — 실회원 답 자리 · 적재 · 위기로 안 엶 줄이 회차마다 찍힌다',
      reports.every((r) => r.outcome !== 'RAN' || r.lines.some((l) => l.startsWith('실회원 답 자리 '))) && reports.some((r) => r.lines.some((l) => /실회원 답 자리 [1-9]\d* · 적재 [1-9]/.test(l))),
      reports.map((r) => `${r.outcome}:${r.lines.filter((l) => l.startsWith('실회원 답 자리')).join('')}`).join(' / '))
    followupOn(false)
  }

  console.log('\n⑤-2 실회원 글(C-2 · 2026-12-14) — 같은 엔진이 잇는다 · 글쓴 회원의 답에 답한다 · 글쓴 회원이 차단한 Persona 는 그 글에 가지 않는다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const b = await persona('P02'); const c = await persona('P03')
    for (let i = 4; i <= 6; i += 1) await persona(`P0${i}`)
    // 첫 댓글 위에 추가 댓글이 잇는다 · 글쓴 회원의 답에 그 Persona(b)가 답한다
    const mp = await memberPost(120); const mpFirst = await autoFirst(b, mp.id, 100); const mpWriter = await writerSays(mp.id, mp.writerId, 50, mpFirst)
    // 글쓴 회원이 c 를 차단했다 — c 는 그 글에 다시 오지 않는다(글쓴이의 답에도)
    const mb = await memberPost(120); const mbFirst = await autoFirst(c, mb.id, 100); const mbWriter = await writerSays(mb.id, mb.writerId, 50, mbFirst)
    await prisma.userBlock.create({ data: { blockerId: mb.writerId, blockedUserId: c.userId } })
    // 🔴 위기 신호가 든 실회원 글(2026-12-16 결정 c) — 첫 댓글이 이미 있어도 추가 댓글 · 글쓴이 답에 대한 답 모두 열지 않는다 · 알림
    const mc = await memberPost(120, undefined, { content: '요즘은 정말 죽고 싶다는 생각만 들어요. 아무것도 하기 싫네요.' })
    const mcFirst = await autoFirst(b, mc.id, 100); await writerSays(mc.id, mc.writerId, 50, mcFirst)
    const alerts: { lane: string; targetId: string }[] = []
    const crisisNotify = async (holds: readonly { lane: 'member-reply' | 'member-post'; targetId: string }[]) => {
      alerts.push(...holds.map((h) => ({ lane: h.lane, targetId: h.targetId }))); return { sent: holds.length, failed: 0 }
    }
    const g = fakeGen()
    const reports: FollowupPhaseReport[] = []
    for (let round = 0; round < 3; round += 1) { reports.push(await phase(g.gen, { crisisNotify })); for (const p of [mp.id, mb.id, mc.id]) await ageAll(p, 75) }
    const mpRows = await personaRows(mp.id)
    check('🔴 C-2 실회원 글 — 첫 댓글 위에 추가 댓글이 이어진다', mpRows.length >= 2, `${mpRows.length}`)
    check('🔴 C-2 위기 신호 실회원 글 — 추가 댓글 · 답 0(첫 댓글 1건 그대로) · 알림은 그 글로(같은 경로)',
      (await personaRows(mc.id)).length === 1 && alerts.some((x) => x.lane === 'member-post' && x.targetId === mc.id),
      `${(await personaRows(mc.id)).length} · ${JSON.stringify(alerts)}`)
    check('🔴 C-2 관측 줄 — 실회원 글 대상 · 적재 · 위기로 안 엶 줄이 회차마다 찍힌다(위기 1 · 적재 1 이상이 한 번은)',
      reports.every((r) => r.outcome !== 'RAN' || r.lines.some((l) => l.startsWith('추가 댓글 · 실회원 글 대상 ')))
      && reports.some((r) => r.lines.some((l) => / · 적재 [1-9]\d* · 위기로 안 엶 1$/.test(l) && l.startsWith('추가 댓글 · 실회원 글 대상 '))),
      reports.map((r) => `${r.outcome}:${r.lines.filter((l) => l.startsWith('추가 댓글 · 실회원 글')).join('')}`).join(' / '))
    check('🔴 C-2 실회원 글 — 글쓴 회원의 답에 말을 들은 그 Persona 가 답했다(한 번)',
      mpRows.filter((x) => x.parentId === mpWriter).length === 1 && mpRows.find((x) => x.parentId === mpWriter)?.personaId === b.id,
      JSON.stringify(mpRows.filter((x) => x.parentId === mpWriter).map((x) => x.personaId === b.id ? 'b' : 'other')))
    const mbRows = await personaRows(mb.id)
    check('🔴 C-2 글쓴 회원이 차단한 Persona 는 그 글에 다시 오지 않는다(첫 댓글 1건뿐)',
      mbRows.length >= 2 && mbRows.filter((x) => x.personaId === c.id).length === 1 && !mbRows.some((x) => x.parentId === mbWriter),
      `c=${mbRows.filter((x) => x.personaId === c.id).length} · 전체=${mbRows.length}`)
    const cQueued = await prisma.personaApprovalQueue.count({ where: { targetPostId: mb.id, personaId: c.id, dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } } })
    check('🔴 C-2 러너도 글쓴이의 차단을 안다 — 차단된 Persona 의 추가 후보 적재 0', cQueued === 0, `${cQueued}`)
    // 우회 주입 — 러너를 건너뛴 PENDING 도 발행 트랜잭션이 글쓴이의 차단을 본다(대조: 차단 없는 같은 모양 글은 발행)
    const d = await persona('P07')
    const viaTx = async (blockWriter: boolean): Promise<string> => {
      const mi = await memberPost(120); await autoFirst(b, mi.id, 100)
      if (blockWriter) await prisma.userBlock.create({ data: { blockerId: mi.writerId, blockedUserId: d.userId } })
      const qid = await injectFollowup(d, mi.id, stamp(mi.id, 2, null), 2)
      const r = await publishCandidateTx(prisma, { id: qid, now: new Date(), followupLane: true })
      return r.kind === 'blocked' ? `blocked:${r.blocks.map((x) => x.message).join(' | ')}` : r.kind
    }
    const open = await viaTx(false); const shut = await viaTx(true)
    check('🔴 C-2 우회 주입 — 글쓴 회원이 차단한 Persona 는 트랜잭션이 막는다(대조: 차단 없으면 발행)',
      open === 'published' && shut.startsWith('blocked:') && shut.includes('글쓴이가 차단'), `${open} / ${shut}`)
    followupOn(false)
  }

  console.log('\n⑤-3 실회원 글(C-2) — 글쓴 회원이 댓글을 달지 않아도 러너가 그 회원의 차단을 안다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    // 🔴 Persona 둘뿐 — b 는 첫 댓글을 썼으니 새 사람 자리에 설 수 있는 이는 x 하나다
    const b = await persona('P02'); const x = await persona('P03')
    const twin = await memberPost(120); await autoFirst(b, twin.id, 100)
    const shut = await memberPost(120); await autoFirst(b, shut.id, 100)
    await prisma.userBlock.create({ data: { blockerId: shut.writerId, blockedUserId: x.userId } })
    const g = fakeGen()
    for (let round = 0; round < 2; round += 1) { await phase(g.gen); for (const p of [twin.id, shut.id]) await ageAll(p, 75) }
    const xOn = async (pid: string) => (await personaRows(pid)).filter((r) => r.personaId === x.id).length
    const xQueued = await prisma.personaApprovalQueue.count({ where: { targetPostId: shut.id, personaId: x.id } })
    check('🔴 대조 — 차단이 없는 같은 모양 글에는 x 가 온다', (await xOn(twin.id)) >= 1, `${await xOn(twin.id)}`)
    check('🔴 글쓴 회원이 x 를 차단한 글 — x 의 댓글 0 · 후보 적재 0(러너가 차단을 안다)', (await xOn(shut.id)) === 0 && xQueued === 0,
      `댓글=${await xOn(shut.id)} 적재=${xQueued}`)
    followupOn(false)
  }

  console.log('\n⑥ 우회 주입 — planner 를 건너뛴 PENDING 도 트랜잭션이 막는다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); const c = await persona('P03'); const d = await persona('P04'); const e = await persona('P05'); const f = await persona('P06')
    // 🔴 실회원 최상위 댓글 — 글쓴이(a)에게 온 말이라 글쓴 Persona 의 자리다(2026-12-16). 다른 Persona(c)는 대신 서지 않는다
    // 🔴 지운 댓글이 순번 2를 먹으므로 기준선(글쓴이 답글)은 순번 3이다 — 순번 3이 글쓴이 자리인 계획을 찾는다.
    //    글쓴이는 계획이 준 자리에서만 선다(대신 서지 않는다). 순번 2·3 이 둘 다 글쓴이인 계획은 없다("세 번째 댓글 안에 글에 답")
    const pid = await post(a, 200, (plan) => kindAt(plan, 3) === 'author'); const mem = await member(pid, 190); const first = await autoFirst(b, pid, 180)
    const other = await post(a, 200); const otherFirst = await autoFirst(b, other, 180)
    const live = async () => (await personaRows(pid)).filter((x) => !x.isDeleted).length
    const blockedFor = async (qid: string, expect: string): Promise<{ ok: boolean; detail: string }> => {
      const r = await publishCandidateTx(prisma, { id: qid, now: new Date(), followupLane: true })
      const msgs = r.kind === 'blocked' ? r.blocks.map((x) => x.message) : [r.kind]
      return { ok: r.kind === 'blocked' && msgs.some((m) => m.includes(expect)), detail: msgs.join(' | ') }
    }
    const cases: [string, string, () => Promise<string>][] = [
      ['🔴 다른 글의 댓글에 답글(고아)', '자리가 아니다', () => injectFollowup(c, pid, stamp(pid, 2, otherFirst), 2)],
      ['🔴 글에 바로 단 실회원 말(최상위)에 글쓴이 아닌 Persona 답글', '정해진 사람의 자리다', () => injectFollowup(c, pid, stamp(pid, 2, mem), 2)],
      // 🔴 글쓴이는 다른 Persona 댓글에 답글로만 말한다 — 최상위(글 hook) 자리는 여전히 자기 글이다
      ['🔴 글쓴 Persona 의 최상위 추가 댓글(자기 글)', '이미 썼거나 글쓴이', () => injectFollowup(a, pid, stamp(pid, 2, null), 2)],
      ['🔴 그 댓글을 쓴 본인이 자기 댓글에 답글(이미 단 Persona)', '이미 썼거나 글쓴이', () => injectFollowup(b, pid, stamp(pid, 2, first), 2)],
      ['🔴 순번이 지금 자리와 다름', '도장 순번', () => injectFollowup(c, pid, stamp(pid, 3, first), 3)],
      ['🔴 도장 없음', '도장이 없다', async () => {
        const id = await injectFollowup(c, pid, stamp(pid, 2, first), 2)
        await prisma.personaApprovalQueue.update({ where: { id }, data: { editDiff: {} } }); return id
      }],
    ]
    for (const [label, expect, make] of cases) {
      await prisma.personaApprovalQueue.deleteMany({ where: { dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } } })
      const qid = await make()
      const why = await blockedFor(qid, expect)
      const s = await sweepFollowupLane(prisma, new Date())
      const row = await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: qid }, select: { status: true, declineReason: true } })
      check(`${label} → 그 사유로 막힘 · 발행 0 · EXPIRED`, why.ok && s.published === 0 && row.status === 'EXPIRED'
        && row.declineReason === FOLLOWUP_EXPIRE_REASON && (await live()) === 1, why.detail)
    }
    // 🔴 삭제된 · 신고된 대상
    await prisma.personaApprovalQueue.deleteMany({ where: { dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } } })
    const rep = await prisma.user.create({ data: { nickname: `rep${seq}x` }, select: { id: true } })
    await prisma.report.create({ data: { reporterId: rep.id, commentId: first, reason: 'fx' } })
    const q1 = await injectFollowup(c, pid, stamp(pid, 2, first), 2)
    const w1 = await blockedFor(q1, '자리가 아니다')
    const s1 = await sweepFollowupLane(prisma, new Date())
    check('🔴 신고된 댓글에 답글 → 그 사유로 막힘 · 발행 0', w1.ok && s1.published === 0
      && (await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: q1 }, select: { status: true } })).status === 'EXPIRED', w1.detail)
    await prisma.report.deleteMany({})
    await prisma.personaApprovalQueue.deleteMany({ where: { dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } } })
    // 삭제는 그 글의 다른 Persona 첫 댓글 위에 추가로 — 첫 댓글 자체를 지우면 첫 댓글 계약에서 먼저 멈춘다
    const extra = await prisma.comment.create({ data: { postId: pid, authorId: d.userId, content: '삭제될 질문 있으세요?', commentOrigin: 'PERSONA', personaId: d.id, source: 'SYSTEM', isDeleted: true, createdAt: new Date(Date.now() - 150 * MIN) }, select: { id: true } })
    const q2 = await injectFollowup(c, pid, stamp(pid, 2, extra.id), 2)
    const w2 = await blockedFor(q2, '자리가 아니다')
    const s2 = await sweepFollowupLane(prisma, new Date())
    check('🔴 삭제된 댓글에 답글 → 그 사유로 막힘 · 발행 0', w2.ok && s2.published === 0
      && (await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: q2 }, select: { status: true } })).status === 'EXPIRED', w2.detail)
    // 🔴 스위치 · profile 이 트랜잭션 시각에 꺼져 있으면
    await prisma.personaApprovalQueue.deleteMany({ where: { dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } } })
    // 삭제된 Persona 댓글도 사건 순번을 소비하므로 다음 멱등 순번은 3이다.
    const q3 = await injectFollowup(a, pid, stamp(pid, 3, first), 3)
    followupOn(false)
    const direct = await publishCandidateTx(prisma, { id: q3, now: new Date(), followupLane: true })
    check('🔴 스위치 OFF 면 트랜잭션을 직접 불러도 막힌다', direct.kind === 'blocked')
    followupOn(true)
    writeProfile({ ...PROFILE, approvedBy: null })
    const d2 = await publishCandidateTx(prisma, { id: q3, now: new Date(), followupLane: true })
    check('🔴 승인 없는 profile(후보) → 트랜잭션이 막는다', d2.kind === 'blocked')
    writeProfile({ ...PROFILE, stage: 'd10' })
    const d3 = await publishCandidateTx(prisma, { id: q3, now: new Date(), followupLane: true })
    check('🔴 profile 단계 ≠ 그날 단계 → 막는다', d3.kind === 'blocked')
    writeProfile(PROFILE)
    const d4 = await publishCandidateTx(prisma, { id: q3, now: new Date(), followupLane: true, autoLane: true })
    check('🔴 첫 댓글 레인과 섞어 부르면 막는다', d4.kind === 'blocked')
    const d5 = await publishCandidateTx(prisma, { id: q3, now: new Date(), autoLane: true })
    check('🔴 추가 댓글 행을 첫 댓글 레인으로 내면 무인 레인 규칙이 막는다', d5.kind === 'blocked' && (await live()) === 1, JSON.stringify(d5))
    const ok = await publishCandidateTx(prisma, { id: q3, now: new Date(), followupLane: true })
    check('🟢 기준선 — 같은 행을 정상 조건에서 내면 발행된다(위 반례가 다른 이유로 막힌 것이 아니다)', ok.kind === 'published' && (await live()) === 2, JSON.stringify(ok))
    // 🔴 글쓴이 두 번째 답글의 원자성은 실회원 없는 별도 글에서 실제 followup 출처 사슬을 만든 뒤 검증한다.
    // 🔴 글쓴이 자리가 순번 2 · 4 · 6 이고 8 은 글쓴이 자리가 아닌 계획을 찾는다(글쓴이 자리 3개 = 크기 11 이상 →
    //    원천 댓글 12 인 글 · 크기는 원천 수가 정한다). 공개 60분 전 + 75분씩 다섯 번 늙혀도 대화 마감(8시간) 안이다
    const dialogPid = await post(f, 60, (plan) => kindAt(plan, 2) === 'author' && kindAt(plan, 4) === 'author'
      && kindAt(plan, 6) === 'author' && kindAt(plan, 8) !== undefined && kindAt(plan, 8) !== 'author', 12)
    const dialogFirst = await autoFirst(b, dialogPid, 50)
    const authorQ1 = await injectFollowup(
      f,
      dialogPid,
      stamp(dialogPid, 2, dialogFirst),
      2,
      '저도 그런 밤을 보내봐서 마음이 쓰이네요. 오늘은 조금 편히 쉬셨으면 해요.',
    )
    const authorR1 = await publishCandidateTx(prisma, { id: authorQ1, now: new Date(), followupLane: true })
    await ageAll(dialogPid, 75)
    const authorFirstReply = (await personaRows(dialogPid)).find((x) => x.personaId === f.id)
    if (authorR1.kind !== 'published' || authorFirstReply === undefined) throw new Error('글쓴이 첫 답글 fixture 실패')
    const otherQ = await injectFollowup(
      d,
      dialogPid,
      // 🔴 글쓴이 답에는 그 댓글을 쓴 사람만 다시 답한다 — 글쓴이의 두 번째 대상은 다른 사람의 새 댓글로 만든다
      stamp(dialogPid, 3, null),
      3,
      '저도 읽으면서 계속 마음에 남았어요. 그 뒤에는 조금 나아지셨나요?',
    )
    const otherR = await publishCandidateTx(prisma, { id: otherQ, now: new Date(), followupLane: true })
    await ageAll(dialogPid, 75)
    const freshTarget = (await personaRows(dialogPid)).find((x) => x.personaId === d.id)
    if (otherR.kind !== 'published' || freshTarget === undefined) throw new Error('두 번째 질문 fixture 실패')
    const q4 = await injectFollowup(
      f,
      dialogPid,
      stamp(dialogPid, 4, freshTarget.id),
      4,
      '물어봐주셔서 고마워요. 어제보다는 조금 나아져서 마음을 놓고 있어요.',
    )
    const ok2 = await publishCandidateTx(prisma, { id: q4, now: new Date(), followupLane: true })
    const afterSecond = await personaRows(dialogPid)
    const afterSecondIds = afterSecond.map((x) => x.id)
    check('🟢 글쓴이 두 번째 답글 — 서로 다른 대상 · Comment/Queue/ActivityLog 원자 저장',
      ok2.kind === 'published'
      && afterSecond.filter((x) => x.personaId === f.id).length === 2
      && await prisma.personaApprovalQueue.count({ where: { id: q4, status: 'PUBLISHED', publishedCommentId: { not: null } } }) === 1
      && await prisma.personaActivityLog.count({ where: { personaId: f.id, kind: 'comment', targetId: { in: afterSecondIds } } }) === 2,
      JSON.stringify(ok2))

    // 🔴 글쓴이 3회 상한을 순수 계약만으로 증명하지 않는다. 서로 다른 대상에 3회까지는 실제 저장하고,
    //    planner 우회 PENDING 으로 들어온 4번째를 최종 transaction 이 다시 막는다.
    // 상한 반례는 자연 planner 의 “글 hook 한 번” 선호와 분리해 검사한다. 실제 followup 출처 3행을
    // 직접 만들어 서로 다른 짧은 답글 대상을 추가한다. 이 fixture 자체는 운영 생성 규칙을 시험하지 않고,
    // 이후 3·4번째 글쓴이 답글의 **최종 transaction 재검사**만 시험한다.
    const freshAt = new Date(Date.now() - 75 * MIN)
    const freshTop = await prisma.comment.create({
      data: {
        postId: dialogPid, authorId: c.userId,
        content: '저도 비슷한 밤을 보낸 적이 있어요. 조금 나아지셨다니 다행이에요.',
        source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: c.id, createdAt: freshAt,
      },
      select: { id: true },
    })
    await prisma.personaApprovalQueue.create({ data: {
      personaId: c.id, targetPostId: dialogPid, status: 'PUBLISHED',
      candidateText: '저도 비슷한 밤을 보낸 적이 있어요. 조금 나아지셨다니 다행이에요.',
      reactionType: 'experience', gateStatus: 'pass',
      gateResults: GATE_CODES.map((g) => ({ gate: g, outcome: 'pass', detail: 'fx' })),
      dedupKey: F.followupKeyOf(dialogPid, 5), editDiff: JSON.parse(JSON.stringify({
        [F.FOLLOWUP_STAMP_FIELD]: stamp(dialogPid, 5, null, 'experience'),
      })),
      generatedModel: PROV.model, canonRunId: PROV.canonRunId, canonDigest: PROV.canonDigest,
      decidedBy: FOLLOWUP_LANE_DECIDED_BY, decidedAt: freshAt, publishedCommentId: freshTop.id,
    } })
    await prisma.personaActivityLog.create({ data: {
      personaId: c.id, kind: 'comment', targetId: freshTop.id, gateStatus: 'pass',
      decidedBy: FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, publishedAt: freshAt, createdAt: freshAt,
    } })
    await ageAll(dialogPid, 75)
    const authorThirdQueue = await injectFollowup(
      f,
      dialogPid,
      stamp(dialogPid, 6, freshTop.id),
      6,
      '따뜻하게 말해주셔서 고마워요. 오늘은 더 편히 자보려고요.',
    )
    const authorThirdResult = await publishCandidateTx(prisma, { id: authorThirdQueue, now: new Date(), followupLane: true })
    await ageAll(dialogPid, 75)
    const authorReplies = (await personaRows(dialogPid)).filter((x) => x.personaId === f.id)
    check('🟢 글쓴이 3번째 답글 — 서로 다른 대상에만 실제 저장',
      authorThirdResult.kind === 'published' && authorReplies.length === 3,
      JSON.stringify(authorThirdResult))
    const authorThird = authorReplies.at(-1)
    if (authorThird === undefined) throw new Error('글쓴이 3번째 답글 fixture 실패')
    const fourthTargetQueue = await injectFollowup(
      e,
      dialogPid,
      // 🔴 글쓴이 답에는 그 댓글을 쓴 사람만 다시 답한다 — 네 번째 대상도 다른 사람의 새 댓글로 만든다
      stamp(dialogPid, 7, null),
      7,
      '오늘 밤은 더 편안하시길 바랄게요. 나중에도 소식 들려주세요.',
    )
    const fourthTargetResult = await publishCandidateTx(prisma, { id: fourthTargetQueue, now: new Date(), followupLane: true })
    await ageAll(dialogPid, 75)
    const fourthTarget = (await personaRows(dialogPid)).find((x) => x.personaId === e.id)
    if (fourthTargetResult.kind !== 'published' || fourthTarget === undefined) throw new Error('4번째 글쓴이 답글 대상 fixture 실패')
    const authorFourthQueue = await injectFollowup(
      f,
      dialogPid,
      stamp(dialogPid, 8, fourthTarget.id),
      8,
      '걱정해주셔서 고마워요. 다음에 또 이야기 드릴게요.',
    )
    // 🔴 profile 의 Persona 하루 상한(3)이 먼저 막으면 글쓴이 자리 규칙을 재지 못한다 — 이 판정에서만 넉넉히 둔다
    writeProfile({ ...PROFILE, perPersonaDailyMax: 9 })
    const authorFourthResult = await publishCandidateTx(prisma, { id: authorFourthQueue, now: new Date(), followupLane: true })
    writeProfile(PROFILE)
    check('🔴 글쓴이 4번째 답글 → planner 우회 PENDING 이어도 transaction 차단 · write 0',
      authorFourthResult.kind === 'blocked'
      // 순번 8 은 글쓴이 자리가 아니다 — 글쓴이가 그 댓글에 설 자리가 없다(대신 서지 않는다)
      && authorFourthResult.blocks.some((x) => x.message.includes('자리가 아니다'))
      && (await personaRows(dialogPid)).filter((x) => x.personaId === f.id).length === 3,
      JSON.stringify(authorFourthResult))
    followupOn(false)
  }

  console.log('\n⑦ 중복 · 동시성 · 첫 댓글 sweep 분리')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); const d = await persona('P04')
    const pid = await post(a, 200); const first = await autoFirst(b, pid, 180)
    const q = await injectFollowup(a, pid, stamp(pid, 2, first), 2)
    let dup = false
    try { await injectFollowup(d, pid, stamp(pid, 2, first), 2) } catch (e) { dup = (e as { code?: string }).code === 'P2002' }
    check('🔴 같은 자리(글·순번) 열쇠는 unique 로 두 번 들어가지 않는다', dup)
    const s = await sweepAutoLane(prisma, new Date())
    check('🔴 첫 댓글 sweep 은 추가 댓글 행을 집지 않는다(닫지도 않는다)', s.seen === 0
      && (await prisma.personaApprovalQueue.findUniqueOrThrow({ where: { id: q }, select: { status: true } })).status === 'PENDING')
    const now = new Date()
    const res = await Promise.all([
      publishCandidateTx(prisma, { id: q, now, followupLane: true }),
      publishCandidateTx(prisma, { id: q, now, followupLane: true }),
    ])
    check('🔴 같은 행 동시 발행 → 1건만', res.filter((x) => x.kind === 'published').length === 1 && (await personaRows(pid)).length === 2, JSON.stringify(res.map((x) => x.kind)))
    // 다른 순번 두 행이 같은 글에 — 순번이 맞는 하나만
    const pid2 = await post(a, 200); const first2 = await autoFirst(b, pid2, 180)
    const x = await injectFollowup(a, pid2, stamp(pid2, 2, first2), 2)
    const y = await injectFollowup(d, pid2, stamp(pid2, 3, null), 3)
    const r2 = await Promise.all([
      publishCandidateTx(prisma, { id: x, now, followupLane: true }),
      publishCandidateTx(prisma, { id: y, now, followupLane: true }),
    ])
    check('🔴 같은 글 두 후보 동시 → 추가 1건 이하', (await personaRows(pid2)).length <= 2 && r2.filter((z) => z.kind === 'published').length <= 1, JSON.stringify(r2.map((z) => z.kind)))
    followupOn(false)
  }

  console.log('\n⑦-b 하루 건수 상한 없음(옛 500 · 2026-12-10 삭제) · 세 행 원자성 실패 주입')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const priorAuthor = await persona('P01'); const priorFirst = await persona('P02'); const priorSpeaker = await persona('P03')
    const priorPost = await post(priorAuthor, 200); await autoFirst(priorFirst, priorPost, 180)
    await prisma.comment.create({ data: {
      postId: priorPost, authorId: priorSpeaker.userId, content: '이전에 달았다가 삭제한 댓글',
      source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: priorSpeaker.id, isDeleted: true,
      createdAt: new Date(Date.now() - 190 * MIN),
    } })
    const priorSourcePost = (await source().posts()).find((x) => x.id === priorPost)
    check('🔴 DB source adapter — 삭제 댓글은 공개 문맥에서 빼되 Persona 발화 이력은 보존',
      priorSourcePost !== undefined
      && priorSourcePost.comments.every((x) => x.personaCode !== priorSpeaker.code)
      && priorSourcePost.personaCodesEverOnPost.includes(priorSpeaker.code),
      JSON.stringify(priorSourcePost))
    // 🔴 글쓴이 답글 자리가 아닌 새 최상위 자리에서, 삭제한 일반 Persona 재등장을 정확히 검증한다.
    const priorQueue = await injectFollowup(priorSpeaker, priorPost, stamp(priorPost, 2, null, 'experience'), 2)
    const priorResult = await publishCandidateTx(prisma, { id: priorQueue, now: new Date(), followupLane: true })
    check('🔴 일반 Persona는 삭제된 과거 댓글이 있어도 같은 글에 다시 등장하지 않음',
      priorResult.kind === 'blocked'
      && priorResult.blocks.some((x) => x.message.includes('이미 썼거나'))
      && (await prisma.comment.count({ where: { postId: priorPost, personaId: priorSpeaker.id, isDeleted: false } })) === 0,
      JSON.stringify(priorResult))

    /**
     * 🔴 **옛 하루 상한 500 을 넘은 날 — 건수로 막히지 않는다** (2026-12-10 · 반례 「하루 500 넘는 날」).
     *    오늘 Persona 댓글이 이미 600건(옛 500 위 · 삭제 포함 — 삭제도 오늘 사용으로 센다)이어도 추가 댓글은 발행된다.
     *    남는 막음은 글당 상한 · profile · 돈(장부)뿐이다 — 이 시나리오는 셋 다 남아 있다.
     */
    const OVER_OLD_CAP = 600
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); const filler = await persona('P03')
    const pid = await post(a, 200); const first = await autoFirst(b, pid, 180)
    const fillerPost = await post(filler, 160)
    await prisma.comment.createMany({ data: Array.from({ length: OVER_OLD_CAP }, (_, i) => ({
      postId: fillerPost, authorId: filler.userId, content: `옛 하루 상한 위 fixture ${i}`,
      source: 'SYSTEM' as const, commentOrigin: 'PERSONA' as const, personaId: filler.id,
      isDeleted: true, createdAt: new Date(Date.now() - MIN),
    })) })
    const overQueue = await injectFollowup(a, pid, stamp(pid, 2, first), 2)
    const over = await publishCandidateTx(prisma, { id: overQueue, now: new Date(), followupLane: true })
    check(`🔴 오늘 Persona 댓글 ${OVER_OLD_CAP}건(옛 500 위)이어도 추가 댓글은 하루 건수로 막히지 않는다`,
      over.kind === 'published' && (await personaRows(pid)).length === 2, JSON.stringify(over))

    /**
     * 🔴 **저녁 글 — 옛 500 소진 재현** (2026-12-10 · 12-07 사고 꼴). 오늘 이미 600건이 나간 뒤 방금 공개된 글이
     *    무인 첫 댓글을 받고, 이어서 추가 댓글도 받는다. 첫 댓글 돈 몫(`firstCommentReserveOf`)은 같은 조회로 그 글을 센다.
     */
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const ra = await persona('P01'); const rb = await persona('P02'); const rc = await persona('P03'); const rf = await persona('P04')
    const rPid = await post(ra, 200); const rFirst = await autoFirst(rb, rPid, 180)
    const rFiller = await post(rf, 160)
    const rWaiting = await post(ra, 5)
    const rNow = new Date()
    const rDayStart = new Date(kstDayStartMs(rNow.getTime()))
    const rReserve = firstCommentReserveOf(await countManagedPostsToday(prisma, rDayStart, rNow), STAGE)
    // 🔴 기다리는 글 = 대화 마감(8시간) 안 · 첫 댓글 0 — 5분 전 글과 160분 전 채움 글(살아 있는 Persona 댓글 0) 둘이다(2026-12-10 · 옛 60분이면 1)
    check('🔴 첫 댓글 돈 몫 — 5분 전 · 160분 전(대화 마감 안) 첫 댓글 0 글이 기다리는 글로 든다(트랜잭션과 같은 조회)',
      rReserve !== null && rReserve.awaiting === 2, rReserve?.detail ?? 'null')
    await prisma.comment.createMany({ data: Array.from({ length: OVER_OLD_CAP }, (_, i) => ({
      postId: rFiller, authorId: rf.userId, content: `저녁 전 하루 사용 fixture ${i}`,
      source: 'SYSTEM' as const, commentOrigin: 'PERSONA' as const, personaId: rf.id,
      isDeleted: true, createdAt: new Date(rNow.getTime() - MIN),
    })) })
    const usedBefore = await prisma.comment.count({ where: { commentOrigin: 'PERSONA', createdAt: { gte: rDayStart } } })
    const rAutoQueue = (await prisma.personaApprovalQueue.create({
      data: {
        personaId: rc.id, targetPostId: rWaiting, status: 'PENDING',
        candidateText: '읽으면서 고개가 계속 끄덕여졌어요. 그런 밤은 괜히 마음이 싱숭생숭하죠. 오늘은 푹 주무셨으면 좋겠네요~',
        reactionType: 'empathy', gateStatus: 'pass',
        gateResults: GATE_CODES.map((g) => ({ gate: g, outcome: 'pass', detail: 'fx' })),
        dedupKey: dedupKeyOf(rWaiting, rc.code, 'empathy'),
        generatedModel: PROV.model, canonRunId: PROV.canonRunId, canonDigest: PROV.canonDigest,
      },
      select: { id: true },
    })).id
    const rAuto = await publishCandidateTx(prisma, { id: rAutoQueue, now: new Date(), autoLane: true })
    check(`🔴 🔴 하루 ${usedBefore}건 뒤 저녁 글도 무인 첫 댓글을 받는다(옛 판은 500 에서 0)`,
      rAuto.kind === 'published', JSON.stringify(rAuto))
    const rFuQueue = await injectFollowup(ra, rPid, stamp(rPid, 2, rFirst), 2)
    const rFu = await publishCandidateTx(prisma, { id: rFuQueue, now: new Date(), followupLane: true })
    const usedAfter = await prisma.comment.count({ where: { commentOrigin: 'PERSONA', createdAt: { gte: rDayStart } } })
    check('🔴 🔴 같은 저녁 추가 댓글도 발행된다 — 하루 합이 옛 500 을 넘는다',
      rFu.kind === 'published' && usedAfter === usedBefore + 2 && usedAfter > 500,
      `사용 ${usedBefore} → ${usedAfter} · ${JSON.stringify(rFu)}`)

    /**
     * 🔴 **늦은 첫 댓글 — 어제 22:30 글 · 지금 00:20 · 오늘 글 0편** (2026-12-10 · 🟣 판정 1 조건 4).
     *    12-08 은 18:45 에 하루 상한이 차 저녁 글 6편이 60분을 넘겼고, 무인 레인이 그 글들을 영원히 막았다.
     *    지금은 첫 댓글을 받을 수 있는 기간이 대화 마감(8시간)이다 — 자정 뒤 회차가 그 글을 읽고(예산 조회 하한 · 기다리는 글),
     *    후보로 고르고(실제 조회 + 후보 필터), 발행 판정이 통과하고, 트랜잭션이 실제로 첫 댓글 1건을 낸다.
     */
    await wipe(); await stageDecisionToday()
    const lAuthor = await persona('P01'); const lBy = await persona('P03')
    const lNow = new Date('2026-12-09T00:20:00+09:00')
    const lDayStart = new Date('2026-12-09T00:00:00+09:00')
    const lPublished = new Date('2026-12-08T22:30:00+09:00')
    const lPost = (await prisma.post.create({
      data: {
        boardType: 'FREE', title: '저녁에 올린 이야기', status: 'PUBLISHED', source: 'SYSTEM',
        content: '오늘 저녁에 갑자기 열이 확 올라서 한참 창문을 열어 두었어요. 다들 이럴 때 어떻게 하세요?',
        authorId: lAuthor.userId, personaId: lAuthor.id, publishAt: lPublished, createdAt: lPublished,
      },
      select: { id: true },
    })).id
    const lManaged = await countManagedPostsToday(prisma, lDayStart, lNow)
    check('🔴 🔴 늦은 첫 댓글 — 00:20 예산 조회가 어제 22:30 글을 읽고 기다리는 글 1 · 오늘 공개 0',
      lManaged !== null && lManaged.awaitingFirstComment === 1 && lManaged.eligible === 1 && lManaged.personaPostsToday === 0,
      JSON.stringify(lManaged))
    const lCandidates = await autoLaneTargetSource(
      makeDbTargetSource({ prisma, windowStart: new Date(lNow.getTime() - 7 * 86_400_000), now: lNow }), lNow.getTime(),
    ).posts()
    const lFacts = await prisma.post.findUniqueOrThrow({ where: { id: lPost }, select: { publishAt: true, createdAt: true, personaId: true } })
    const lPublishedAtMs = (lFacts.publishAt ?? lFacts.createdAt).getTime()
    check('🔴 🔴 늦은 첫 댓글 — 실제 조회 + 후보 필터가 그 글을 후보로 고른다(isAutoLaneCandidatePost true)',
      lCandidates.length === 1 && lCandidates[0]!.id === lPost
      && isAutoLaneCandidatePost({ id: lPost, publishedAtMs: lPublishedAtMs, personaComments: 0, hasOpenQueue: false }, lNow.getTime()),
      lCandidates.map((c) => c.id).join(','))
    const lLane = judgeAutoLane({
      stage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING', nowMs: lNow.getTime(), postPublishedAtMs: lPublishedAtMs,
      personaCommentsOnPost: 0, postAuthorPersonaId: lFacts.personaId, candidatePersonaId: lBy.id,
    })
    check('🔴 늦은 첫 댓글 — DB 사실로 본 발행 판정(judgeAutoLane) 통과', lLane.ok, lLane.blockers.join(' / '))
    const lQueue = (await prisma.personaApprovalQueue.create({
      data: {
        personaId: lBy.id, targetPostId: lPost, status: 'PENDING',
        candidateText: '저도 요즘 저녁만 되면 그래요. 찬물 한 잔 마시고 잠깐 바람 쐬면 좀 나아지더라고요.',
        reactionType: 'empathy', gateStatus: 'pass',
        gateResults: GATE_CODES.map((g) => ({ gate: g, outcome: 'pass', detail: 'fx' })),
        dedupKey: dedupKeyOf(lPost, lBy.code, 'empathy'),
        generatedModel: PROV.model, canonRunId: PROV.canonRunId, canonDigest: PROV.canonDigest,
      },
      select: { id: true },
    })).id
    const lTx = await publishCandidateTx(prisma, { id: lQueue, now: lNow, autoLane: true })
    check('🔴 🔴 늦은 첫 댓글 — 00:20 트랜잭션(예산 재조회 · 무인 레인 판정)이 어제 22:30 글에 첫 댓글 1건을 낸다',
      lTx.kind === 'published' && (await personaRows(lPost)).length === 1, JSON.stringify(lTx))

    /**
     * 🔴 **추가 댓글 양보는 재는 60분** (2026-12-10 메인 판정 · 변경 0). 첫 댓글을 **받는** 기간은 8시간이지만
     *    추가 댓글 회차의 양보(`pendingFirstComments`)는 옛 60분 그대로다 — 8시간이면 첫 댓글이 막힌 글 하나가
     *    모든 글의 추가 댓글을 8시간 굶긴다. 한 쌍: 첫 댓글 0 글이 61분이면 양보 0 · 30분이면 양보.
     */
    for (const [label, minutes, yields] of [['61분', 61, false], ['30분', 30, true]] as const) {
      await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
      const ya = await persona('P01'); const yb = await persona('P02'); await persona('P03')
      const yOld = await post(ya, 200); await autoFirst(yb, yOld, 180)
      await post(ya, minutes) // 🔴 첫 댓글 0 인 자동 글
      const yg = fakeGen()
      const yr = await phase(yg.gen, { conversationAudit: PASS_AUDIT })
      if (yields) {
        check(`🔴 🔴 양보 — 첫 댓글 0 글이 ${label}(재는 60분 안) → 추가 댓글 회차 양보 · provider 0`,
          yr.outcome === 'TICK_ZERO' && yr.reason.includes('첫 댓글을 기다리는 글 1편') && yg.calls() === 0
          && (await personaRows(yOld)).length === 1, `${yr.outcome} ${yr.reason}`)
      } else {
        check(`🔴 🔴 양보 0 — 첫 댓글 0 글이 ${label}(재는 60분 밖 · 받는 기간 8시간 안) → 추가 댓글 회차 RAN · 1건`,
          yr.outcome === 'RAN' && !yr.reason.includes('첫 댓글을 기다리는 글') && yg.calls() === 1
          && (await personaRows(yOld)).length === 2, `${yr.outcome} ${yr.reason} ${JSON.stringify(yr.lines)}`)
      }
      followupOn(false)
    }

    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const aa = await persona('P01'); const bb = await persona('P02')
    const atomicPost = await post(aa, 200); const atomicFirst = await autoFirst(bb, atomicPost, 180)
    const atomicQueue = await injectFollowup(aa, atomicPost, stamp(atomicPost, 2, atomicFirst), 2)
    const triggerName = 'soran_fail_followup_activity_log'
    const functionName = 'soran_fail_followup_activity_log_fn'
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${triggerName}" ON "PersonaActivityLog"`)
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${functionName}"()`)
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION "${functionName}"() RETURNS trigger AS $$
      BEGIN
        IF NEW."decidedBy" = '${FOLLOWUP_LANE_ACTIVITY_DECIDED_BY}' THEN
          RAISE EXCEPTION 'fixture followup activity failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "${triggerName}"
      BEFORE INSERT ON "PersonaActivityLog"
      FOR EACH ROW EXECUTE FUNCTION "${functionName}"()
    `)
    let atomicResult: Awaited<ReturnType<typeof publishCandidateTx>>
    try {
      atomicResult = await publishCandidateTx(prisma, { id: atomicQueue, now: new Date(), followupLane: true })
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${triggerName}" ON "PersonaActivityLog"`)
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${functionName}"()`)
    }
    const atomicRow = await prisma.personaApprovalQueue.findUniqueOrThrow({
      where: { id: atomicQueue }, select: { status: true, publishedCommentId: true },
    })
    const atomicComments = await personaRows(atomicPost)
    check('🔴 ActivityLog insert 실패 → Comment·Queue·ActivityLog 전부 롤백',
      atomicResult.kind === 'error'
      && atomicComments.length === 1
      && atomicRow.status === 'PENDING' && atomicRow.publishedCommentId === null
      && await prisma.personaActivityLog.count({
        where: { targetId: { in: atomicComments.map((c) => c.id) }, decidedBy: FOLLOWUP_LANE_ACTIVITY_DECIDED_BY },
      }) === 0,
      JSON.stringify({ atomicResult, atomicRow, comments: atomicComments.length }))
    followupOn(false)
  }

  console.log('\n⑧ 복구 · 재실행 — 적재 뒤 죽어도 provider 재호출 0 · 발행 뒤 다시 돌아도 중복 행 0')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); const first = await autoFirst(b, pid, 180)
    await injectFollowup(a, pid, stamp(pid, 2, first), 2)
    const g = fakeGen()
    const r = await phase(g.gen)
    check('🔴 남은 PENDING 을 먼저 낸다 · provider 0', r.sweepBefore?.published === 1 && g.calls() === 0 && (await personaRows(pid)).length === 2,
      `${JSON.stringify(r.sweepBefore?.lines)} calls=${g.calls()}`)
    const g2 = fakeGen()
    await phase(g2.gen)
    const cs = await personaRows(pid)
    const logs = await prisma.personaActivityLog.count({ where: { targetId: { in: cs.map((x) => x.id) } } })
    const qs = await prisma.personaApprovalQueue.count({ where: { publishedCommentId: { in: cs.map((x) => x.id) } } })
    check('🔴 곧바로 재실행 — provider 0(시간차) · 댓글 2 · Queue 2 · ActivityLog 2', g2.calls() === 0 && cs.length === 2 && logs === 2 && qs === 2, `${g2.calls()} ${cs.length} ${logs} ${qs}`)
    followupOn(false)
  }

  console.log('\n⑨ 예산 · profile · 대화 감사 브레이크 — provider 0')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
    const pid = await post(a, 200); await autoFirst(b, pid, 180)
    // 🔴 consumer 결정 표식이 없으면(지금 댓글 러너 모양) 그날 단계를 모른다 → 0건
    {
      const keep = process.env.SORAN_STAGE_DECISION_DATE
      delete process.env.SORAN_STAGE_DECISION_DATE
      const g0 = fakeGen()
      const r0 = await phase(g0.gen)
      check('🔴 결정 표식 env 없음(consumer 미경유) → 그날 단계 모름 → provider 0 · 추가 0', g0.calls() === 0 && r0.enqueued === 0, `${r0.outcome} ${r0.reason}`)
      process.env.SORAN_STAGE_DECISION_DATE = keep
    }
    const cases: [string, Partial<Parameters<typeof runFollowupPhase>[0]>][] = [
      ['대화 감사 FAIL', { conversationAudit: { verdict: 'FAIL', codes: ['FOLLOWUP_SELF'], counts: {} } }],
      ['대화 감사 판독 불가', { conversationAudit: undefined }],
      ['profile 없음', { profile: null }],
      ['profile 승인 없음', { profile: { ...PROFILE, approvedBy: null, approvedAt: null } }],
      ['그날 단계 모름', { runtimeStage: null }],
      ['장부 못 읽음', { ledger: { entries: null, capUsd: 0.2, headroom: 1.5 } }],
      ['공유 장부 잔량 0', { ledger: { entries: [], capUsd: 0, headroom: 1.5 } }],
      ['생성 문 닫힘(장부 판정)', { generation: { ok: false, reason: 'DAILY_EXHAUSTED' } }],
      ['profile 하루 상한 0 잔량', { profile: { ...PROFILE, dailyCount: 1, runMax: 1 } }],
    ]
    // 하루 상한 잔량 0 을 만들려면 오늘 추가 1건이 있어야 한다
    for (const [label, over] of cases) {
      if (label === 'profile 하루 상한 0 잔량') {
        const extra = await post(a, 200); const f2 = await autoFirst(b, extra, 180)
        const qx = await injectFollowup(a, extra, stamp(extra, 2, f2), 2)
        await publishCandidateTx(prisma, { id: qx, now: new Date(), followupLane: true })
      }
      const g = fakeGen()
      const r = await phase(g.gen, over)
      check(`🔴 ${label} → provider 0 · 추가 0`, g.calls() === 0 && r.enqueued === 0 && (await personaRows(pid)).length === 1, `${r.outcome} ${r.reason}`)
    }
    const g = fakeGen()
    const r = await phase(g.gen, { conversationAudit: PASS_AUDIT })
    check('🟢 기준선 — 같은 글을 정상 조건에서 돌리면 추가 1건', g.calls() === 1 && (await personaRows(pid)).length === 2, `${r.outcome} ${JSON.stringify(r.lines)}`)
    followupOn(false)
  }

  console.log('\n⑩ 첫 댓글 대기 중이면 추가 댓글은 양보한다')
  {
    await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
    const a = await persona('P01'); const b = await persona('P02'); await persona('P03')
    const old = await post(a, 200); await autoFirst(b, old, 180)
    await post(a, 10) // 🔴 60분 창 안 · 첫 댓글 0
    const g = fakeGen()
    const r = await phase(g.gen)
    check('🔴 첫 댓글 대기 1편 → 추가 댓글 provider 0', g.calls() === 0 && (await personaRows(old)).length === 1 && r.outcome === 'TICK_ZERO', r.reason)
    followupOn(false)
  }

  console.log('\n⑪ E6 — 실제 consumer(stage-consume-exec --by=comment) 가 넣은 오늘 결정(그날 결정 전이면 전날 결정)으로만 돈다')
  {
    const HERE = dirname(fileURLToPath(import.meta.url))
    const ROOT = join(HERE, '..')
    const TSX = join(ROOT, 'node_modules', '.bin', 'tsx')
    // 🔴 consumer 가 읽는 정본 env(임시 HOME) — controller on. 운영 env 0
    const canon = join(HOME, 'Library', 'Application Support', 'soransoran')
    mkdirSync(canon, { recursive: true })
    writeFileSync(join(canon, 'env.local'), 'STAGE_CONTROLLER_ENABLED=on\n')
    const CWD = mkdtempSync(join(tmpdir(), 'soran-consume-cwd-')) // 🔴 .env.local 없는 작업 디렉터리
    const consume = (over: Record<string, string | undefined>, by: 'comment' | 'publish' = 'comment'): { env: Record<string, string>; note: string; status: number | null } => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      for (const k of ['SORAN_STAGE_DECISION_DATE', 'SORAN_RELEASE_STAGE', 'SORAN_CAPACITY_STAGE', 'SORAN_PERSONA_COMMENT_FOLLOWUP']) delete env[k]
      for (const [k, v] of Object.entries(over)) if (v === undefined) delete env[k]; else env[k] = v
      const r = spawnSync(TSX, [join(ROOT, 'scripts', 'stage-consume-exec.mts'), `--by=${by}`, '--print'], { cwd: CWD, env, encoding: 'utf-8' })
      const out: Record<string, string> = {}
      for (const line of (r.stdout ?? '').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m !== null) out[m[1]!] = m[2]! }
      return { env: out, note: (r.stderr ?? '').trim(), status: r.status }
    }
    /** 🔴 `braked` — 브레이크가 공개를 열린 단계(d10) 아래 d5 로 낮춘 날(CERTIFIED d10 · PREPARE) */
    const storeDecision = async (kstDate: string, o: { braked?: boolean } = {}): Promise<void> => {
      const v = validateStoredDecision({
        row: {
          kstDate, capacity: 'd10', release: STAGE, state: o.braked === true ? 'PREPARE' : 'HOLD', reasons: ['fixture'], blocks: [], dayPinned: false, supply: null,
          decidedAt: new Date(`${kstDate}T07:00:00+09:00`).toISOString(), contractVersion: STAGE_DECISION_VERSION,
          decidedBy: DECISION_WRITER, transition: o.braked === true ? { kind: 'CERTIFIED', certified: 'd10' } : null,
        },
        expectKstDate: kstDate,
      })
      if (!v.ok) throw new Error(`fixture 결정이 깨졌다 — ${v.reason}`)
      await createStageDecision(prisma, v.decision)
    }
    const applyConsumed = (e: Record<string, string>): void => {
      clearDecisionEnv()
      for (const [k, v] of Object.entries(e)) process.env[k] = v
    }
    const setup = async (): Promise<{ pid: string }> => {
      await wipe(); writeProfile(PROFILE); followupOn(true)
      const a = await persona('P01'); const b = await persona('P02'); await persona('P03'); await persona('P04')
      const pid = await post(a, 200); await autoFirst(b, pid, 180)
      return { pid }
    }
    const today = kstDateString(new Date())

    // (가) 오늘 결정 있음 → consumer 가 표식·공개·천장을 넣고 → 추가 댓글이 profile 범위 안에서 돈다
    {
      const { pid } = await setup()
      await storeDecision(today)
      const c = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
      check('🔴 consumer — 오늘 결정 표식 · 공개 d5 · 천장 d10 을 넣는다',
        c.status === 0 && c.env.SORAN_STAGE_DECISION_DATE === today && c.env.SORAN_RELEASE_STAGE === STAGE && c.env.SORAN_CAPACITY_STAGE === 'd10', `${c.note} ${JSON.stringify(c.env)}`)
      applyConsumed(c.env)
      const g = fakeGen()
      const r = await phase(g.gen)
      check('🟢 consumer 가 넣은 결정 → 추가 댓글 1건(운영 공통 profile)', (await personaRows(pid)).length === 2 && r.outcome === 'RAN', `${r.reason} ${JSON.stringify(r.lines)}`)
      // 단계 전용 profile 을 쓰면 consumer 결정과 다른 단계에서는 계속 0
      const { pid: pid2 } = await setup(); await storeDecision(today)
      applyConsumed(consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' }).env)
      writeProfile({ ...PROFILE, stage: 'd10' })
      const g2 = fakeGen()
      await phase(g2.gen)
      check('🔴 consumer 결정 d5 · profile d10 → provider 0 · 추가 0', g2.calls() === 0 && (await personaRows(pid2)).length === 1)
      writeProfile(PROFILE)
    }
    // (나) 결정 없음 → consumer 가 표식 없이 safest → 0
    {
      const { pid } = await setup()
      const c = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
      applyConsumed(c.env)
      const g = fakeGen()
      await phase(g.gen)
      check('🔴 결정 없음 → 표식 없음 → provider 0 · 추가 0', (c.env.SORAN_STAGE_DECISION_DATE ?? '') === '' && g.calls() === 0 && (await personaRows(pid)).length === 1, c.note)
    }
    // (다) 🔴 (2026-11-22 댓글 · 2026-11-23 발행) 그날 결정 전 — 오늘 결정이 없으면 consumer 가 전날 결정의 공개 단계로 잇는다
    //    (공급과 같은 readSupplyHeadStart · 댓글만 브레이크 날 제외)
    {
      const y = kstDateString(new Date(Date.now() - 86_400_000))
      const y2 = kstDateString(new Date(Date.now() - 2 * 86_400_000))
      // (다-가) 어제 결정이 정상(평상일) → 어제 날짜 표식 · 그 공개 단계 → 추가 댓글이 선다
      {
        const { pid } = await setup()
        await storeDecision(y)
        const c = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
        applyConsumed(c.env)
        const g = fakeGen()
        const r = await phase(g.gen)
        check('🟢 어제 결정만(정상) → consumer 가 어제 표식 · 공개 d5 로 잇는다 → 추가 댓글 1건',
          c.status === 0 && c.env.SORAN_STAGE_DECISION_DATE === y && c.env.SORAN_RELEASE_STAGE === STAGE && c.env.SORAN_CAPACITY_STAGE === STAGE
          && (await personaRows(pid)).length === 2 && r.outcome === 'RAN', `${c.note} ${JSON.stringify(c.env)} ${r.reason}`)
      }
      // (다-나) 어제가 브레이크로 낮춘 날 → 표식 없음 → 0
      {
        const { pid } = await setup()
        await storeDecision(y, { braked: true })
        const c = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
        applyConsumed(c.env)
        const g = fakeGen()
        await phase(g.gen)
        check('🔴 어제가 브레이크로 낮춘 날 → 표식 없음 → provider 0 · 추가 0',
          (c.env.SORAN_STAGE_DECISION_DATE ?? '') === '' && c.note.includes('브레이크') && g.calls() === 0 && (await personaRows(pid)).length === 1, c.note)
      }
      // (다-다) 어제 행 없음 · (다-라) 그제 결정만 → 이틀 전은 읽지 않는다 → 0
      {
        const { pid } = await setup()
        await storeDecision(y2)
        const c = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
        applyConsumed(c.env)
        const g = fakeGen()
        await phase(g.gen)
        check('🔴 어제 행 없음 · 그제 결정만 → 표식 없음 → provider 0 · 추가 0',
          (c.env.SORAN_STAGE_DECISION_DATE ?? '') === '' && g.calls() === 0 && (await personaRows(pid)).length === 1, c.note)
      }
      // (다-마) 🔴 (2026-11-23 · 밤 3) 발행 consumer 도 그날 결정 전에는 전날 결정으로 잇는다 — 공개가 하루 전체라
      //    자정~그날 결정(02:50) 사이 새벽 자리를 낸다. 공급 · 댓글과 같은 readSupplyHeadStart → headStartFor
      {
        await setup()
        await storeDecision(y)
        const c = consume({}, 'publish')
        check('🟢 발행 consumer — 어제 결정만(정상) → 어제 표식 · 공개 d5 · 천장 d5 로 잇는다',
          c.status === 0 && c.env.SORAN_STAGE_DECISION_DATE === y && c.env.SORAN_RELEASE_STAGE === STAGE && c.env.SORAN_CAPACITY_STAGE === STAGE,
          `${c.note} ${JSON.stringify(c.env)}`)
      }
      // (다-바) 어제가 브레이크로 낮춘 날 → 발행은 어제 공개(이미 낮춘 d5)를 잇는다 · 같은 행에서 댓글은 0(비대칭 그대로)
      {
        await setup()
        await storeDecision(y, { braked: true })
        const pub = consume({}, 'publish')
        const com = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' })
        check('🔴 어제가 브레이크로 낮춘 날 — 발행 consumer 는 어제 공개 d5(이미 낮춘 값)를 잇고 · 같은 행에서 댓글 consumer 는 표식 없음',
          pub.status === 0 && pub.env.SORAN_STAGE_DECISION_DATE === y && pub.env.SORAN_RELEASE_STAGE === STAGE && pub.env.SORAN_CAPACITY_STAGE === STAGE
          && com.status === 0 && (com.env.SORAN_STAGE_DECISION_DATE ?? '') === '' && com.note.includes('브레이크'),
          `${pub.note} ${JSON.stringify(pub.env)} · ${com.note}`)
      }
      // (다-사) 어제 행 없음 · 그제 결정만 → 발행도 이틀 전은 읽지 않는다 → 표식 없음 · safest d1
      {
        await setup()
        await storeDecision(y2)
        const c = consume({}, 'publish')
        check('🔴 발행 consumer — 어제 행 없음 · 그제 결정만 → 표식 없음 · safest d1',
          c.status === 0 && (c.env.SORAN_STAGE_DECISION_DATE ?? '') === '' && c.env.SORAN_RELEASE_STAGE === 'd1' && c.env.SORAN_CAPACITY_STAGE === 'd1',
          `${c.note} ${JSON.stringify(c.env)}`)
      }
    }
    // (라) 위조·오래된 env — consumer 를 거치지 않고 손으로 넣은 값
    {
      const forged: [string, Record<string, string>][] = [
        // 🔴 (2026-11-22) 어제 표식은 그날 결정 전 consumer 가 넣는 값이라 받는다 — 낡은 표식은 이틀 전부터다
        ['그제 표식(오래된 프로세스)', { SORAN_STAGE_DECISION_DATE: kstDateString(new Date(Date.now() - 2 * 86_400_000)), SORAN_RELEASE_STAGE: STAGE, SORAN_CAPACITY_STAGE: 'd10' }],
        ['공개 > 천장', { SORAN_STAGE_DECISION_DATE: today, SORAN_RELEASE_STAGE: 'd20', SORAN_CAPACITY_STAGE: 'd10' }],
        ['정본 밖 단계', { SORAN_STAGE_DECISION_DATE: today, SORAN_RELEASE_STAGE: 'd7', SORAN_CAPACITY_STAGE: 'd10' }],
        ['천장 없음', { SORAN_STAGE_DECISION_DATE: today, SORAN_RELEASE_STAGE: STAGE }],
      ]
      for (const [name, e] of forged) {
        const { pid } = await setup()
        applyConsumed(e)
        const g = fakeGen()
        await phase(g.gen)
        // 🔴 트랜잭션도 같은 env 를 다시 읽어 막는다 — planner 를 건너뛴 행으로 확인
        const first = (await personaRows(pid))[0]!.id
        const c9 = await persona(`PX${seq}`)
        const qid = await injectFollowup(c9, pid, stamp(pid, 2, first), 2)
        const tx = await publishCandidateTx(prisma, { id: qid, now: new Date(), followupLane: true })
        check(`🔴 위조 env(${name}) → 회차 provider 0 · 트랜잭션도 '단계 모름' 으로 막음`, g.calls() === 0 && tx.kind === 'blocked'
          && tx.blocks.some((x) => x.message.includes('단계를 모른다')) && (await personaRows(pid)).length === 1,
          tx.kind === 'blocked' ? tx.blocks.map((x) => x.message).join(' | ') : tx.kind)
      }
    }
    // (마) 스위치 OFF → consumer 는 결정을 읽지 않는다 — 닿을 수 없는 DB 주소로 증명(ON 이면 읽다가 실패한다)
    {
      const dead = 'postgresql://soran@127.0.0.1:1/soran_test'
      const off = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: undefined, DATABASE_URL: dead, DIRECT_URL: dead })
      const on = consume({ SORAN_PERSONA_COMMENT_FOLLOWUP: 'on', DATABASE_URL: dead, DIRECT_URL: dead })
      check('🔴 스위치 OFF → consumer 가 결정을 읽지 않는다(DB 시도 0 · 표식 없음)',
        off.status === 0 && off.note.includes('off') && !off.note.includes('읽지 못했다') && (off.env.SORAN_STAGE_DECISION_DATE ?? '') === '', off.note)
      check('대조 — 스위치 ON 이면 같은 주소에서 읽기를 시도한다(실패 → safest)', on.note.includes('읽지 못했다'), on.note)
      // 🔴 회차 단계도 OFF 면 DB 접근 0 — prisma 를 건드리면 세는 가짜를 넣는다
      followupOn(false)
      let touched = 0
      const trap = new Proxy({}, { get: () => { touched += 1; throw new Error('DB 접근') } }) as unknown as InstanceType<typeof PrismaClient>
      const r = await runFollowupPhase({
        prisma: trap, now: new Date(), env: process.env, source: source(), canon: canonRead,
        makeGenerate: () => fakeGen().gen, generation: { ok: true, reason: '' },
        ledger: { entries: [], capUsd: 0.2, headroom: 1.5 }, profile: PROFILE, runtimeStage: STAGE, conversationAudit: PASS_AUDIT,
        attemptStore: freshFollowupAttemptStore(),
      })
      check('🔴 스위치 OFF → 추가 댓글 단계의 DB 접근 0 · provider 0', r.outcome === 'OFF' && touched === 0, `${r.outcome} touched=${touched}`)
    }
    // (바) 같은 회차 두 개가 동시에 — 중복 0
    {
      const { pid } = await setup()
      await stageDecisionToday()
      const [x, y] = await Promise.all([phase(fakeGen().gen), phase(fakeGen(REPLIES.slice(3)).gen)])
      const cs = await personaRows(pid)
      const keys = await prisma.personaApprovalQueue.findMany({ where: { targetPostId: pid, dedupKey: { startsWith: F.FOLLOWUP_KEY_PREFIX } }, select: { dedupKey: true } })
      check('🔴 동시 두 회차 → 추가 댓글 1건 이하 · 열쇠 중복 0', cs.length <= 2 && new Set(keys.map((k) => k.dedupKey)).size === keys.length,
        `${cs.length} ${x.outcome}/${y.outcome}`)
      await phase(fakeGen().gen)
      check('🔴 다시 돌아도(같은 자리) 추가 댓글 그대로', (await personaRows(pid)).length === cs.length)
    }
    clearDecisionEnv(); followupOn(false)
  }

  console.log('\n⑫ dedupKey 선제 제거 — EXPIRED · PUBLISHED 열쇠가 이미 있으면 provider 0 · Queue write 0 · Comment write 0')
  {
    // 같은 표로 두 상태를 순서대로 확인한다(복잡도 최소)
    for (const priorStatus of ['EXPIRED', 'PUBLISHED'] as const) {
      await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
      const a = await persona('P01'); const b = await persona('P02'); await persona('P03')
      const pid = await post(a, 200); await autoFirst(b, pid, 180)
      const key = F.followupKeyOf(pid, 2)
      // 글/ordinal 이 같은 followup dedupKey 를 미리 priorStatus 로 넣는다
      await prisma.personaApprovalQueue.create({
        data: {
          personaId: b.id, targetPostId: pid, status: priorStatus,
          candidateText: '그 시간에 깨면 괜히 생각이 많아지죠.',
          reactionType: 'experience', gateStatus: 'pass', gateResults: [],
          dedupKey: key, decidedBy: FOLLOWUP_LANE_DECIDED_BY, decidedAt: new Date(Date.now() - 170 * MIN),
          ...(priorStatus === 'EXPIRED' ? { declineReason: FOLLOWUP_EXPIRE_REASON } : {}),
        },
      })
      const qBefore = await prisma.personaApprovalQueue.count()
      const cBefore = await prisma.comment.count()
      const g = fakeGen()
      const r = await phase(g.gen)
      const qAfter = await prisma.personaApprovalQueue.count()
      const cAfter = await prisma.comment.count()
      check(`🔴 기존 열쇠 ${priorStatus} → provider 0 · Queue write 0 · Comment write 0`,
        g.calls() === 0 && qAfter === qBefore && cAfter === cBefore,
        `calls=${g.calls()} ΔQ=${qAfter - qBefore} ΔC=${cAfter - cBefore} ${r.outcome}`)
      const row = await prisma.personaApprovalQueue.findFirst({ where: { dedupKey: key }, select: { status: true } })
      check(`🔴 기존 ${priorStatus} 행 보존됨`, row?.status === priorStatus)
      followupOn(false)
    }
  }

  console.log('\n⑬ 존재 곡선 — 새 사람 자리는 카드 identity 의 존재(지금 KST 시)로 줄을 세운다 · DB activityRhythm 은 읽지 않는다 · 거르지 않는다 (2026-12-22)')
  {
    // 옛 「활동 시간 밖」 값(02~04시) — 이제 러너가 읽지 않으므로 아무 영향이 없어야 한다
    const OLD_OFF = { activeHours: [[2, 4]], weekdayBias: 0.5, burstiness: 0.3 }
    /** 첫 자리가 새 사람의 글 답(`post`)인 글 · 새 사람 후보 둘(c · d) */
    const setup = async () => {
      await wipe(); await stageDecisionToday(); writeProfile(PROFILE); followupOn(true)
      const a = await persona('P01'); const b = await persona('P02'); const c = await persona('P03'); const d = await persona('P04')
      const pid = await post(a, 200, (plan) => plan.size >= 3 && plan.slots[0]?.kind === 'post')
      await autoFirst(b, pid, 180)
      return { pid, c, d }
    }
    const setIdentity = async (x: P, identity: object) => { await prisma.persona.update({ where: { id: x.id }, data: { identity } }) }
    const rhythm = async (x: P, v: object) => { await prisma.persona.update({ where: { id: x.id }, data: { activityRhythm: v } }) }
    const newBy = async (pid: string, x: P) => (await personaRows(pid)).filter((r) => r.personaId === x.id).length
    /** 러너와 같은 키 — (글, 순번 2, 사람) 씨앗 × 카드 identity 의 지금 KST 시 존재 */
    const expectedOf = async (pid: string, xs: readonly P[]): Promise<P> => {
      const hour = kstHourOf(Date.now())
      const keyed = await Promise.all(xs.map(async (x) => {
        const row = await prisma.persona.findUniqueOrThrow({ where: { id: x.id }, select: { identity: true } })
        return { x, key: presenceRankKey(unitOf('followup-persona', pid, '2', x.id), presenceOf(presenceParamsOf(row.identity, x.code), hour)) }
      }))
      return keyed.sort((m, n) => m.key - n.key)[0]!.x
    }
    {
      const { pid, c, d } = await setup()
      await rhythm(c, OLD_OFF); await rhythm(d, OLD_OFF)
      const want = await expectedOf(pid, [c, d])
      const other = want.id === c.id ? d : c
      const r = await phase(fakeGen().gen)
      check('🔴 ① 둘 다 옛 「활동 시간 밖」이어도 새 사람 자리에 존재 곡선 키 1번이 선다(DB activityRhythm 무시 · 거르지 않는다)',
        (await newBy(pid, want)) === 1 && (await newBy(pid, other)) === 0, `${kstHourOf(Date.now())}시 ${JSON.stringify(r.lines)}`)
    }
    {
      const { pid, c, d } = await setup()
      const plainWant = await expectedOf(pid, [c, d])
      // 같은 원형에서 1번이던 사람을 직장인(13시 p 낮음) · 다른 사람을 전업(13시 p 높음)으로
      const demoted = plainWant.id === c.id ? c : d
      const promoted = demoted.id === c.id ? d : c
      await setIdentity(demoted, { menopauseStatus: '중', maritalStatus: '기혼', workStatus: '직장인' })
      await setIdentity(promoted, { menopauseStatus: '중', maritalStatus: '기혼', workStatus: '전업' })
      const want = await expectedOf(pid, [c, d])
      const other = want.id === c.id ? d : c
      const r = await phase(fakeGen().gen)
      check(`🔴 ② 러너는 DB 카드 identity 로 존재를 잰다 — 기대 1번 ${want.id === plainWant.id ? '그대로' : '바뀜'} · 그 사람이 선다`,
        (await newBy(pid, want)) === 1 && (await newBy(pid, other)) === 0, `${kstHourOf(Date.now())}시 ${JSON.stringify(r.lines)}`)
    }
    followupOn(false)
  }

  console.log('\n⑳ 검사 시계 — 실제로 도는 시각이 결과에 새지 않는다')
  {
    // 🔴 실행 중 만든 행이 전부 고정 시계 위에 있다 — 엔진 기본값(실제 시계)으로 찍힌 행이 있으면 계획 시각과 댓글 시각이 엇갈린다
    const realNow = Date.now() - CLOCK.offsetMs
    const near = (rows: { createdAt: Date }[]): number => rows.filter((r) => Math.abs(r.createdAt.getTime() - realNow) < 30 * MIN).length
    const [cs, qs, ls] = await Promise.all([
      prisma.comment.findMany({ select: { createdAt: true } }),
      prisma.personaApprovalQueue.findMany({ select: { createdAt: true } }),
      prisma.personaActivityLog.findMany({ select: { createdAt: true } }),
    ])
    check(`🔴 시계 고정 KST ${CLOCK.pinnedKst}(바탕 ${CLOCK.baseKst}) — 실제 시계로 찍힌 댓글 · 후보 · 기록 0`,
      Math.abs(CLOCK.offsetMs) < 60 * MIN || near([...cs, ...qs, ...ls]) === 0,
      `댓글 ${near(cs)} · 후보 ${near(qs)} · 기록 ${near(ls)} / 전체 ${cs.length + qs.length + ls.length}`)
  }

  await wipe()
}

try {
  await main()
} finally {
  followupOn(false)
  await prisma.$disconnect()
}
console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — 운영 DB 0 · 네트워크 0\n`)
process.exit(fail === 0 ? 0 : 1)
