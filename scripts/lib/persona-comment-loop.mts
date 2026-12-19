/**
 * 무인 Persona 댓글 루프 **오케스트레이터** — 🔴 대상 선정 → 생성 → 댓글 관문 → PENDING → 발행을 한 회차로 잇는다
 *
 * 🔴 **왜 생겼나** (2026-09-28 · Track B).
 *
 *    부품은 전부 있었다 — `materializeTargets`(대상) · `runEnqueuePipeline`(생성·댓글 관문·적재) ·
 *    `publishCandidateTx`(발행). 그런데 **예약으로 이어 주는 자리가 없었다.**
 *    runner 는 사람이 승인한 행만 발행했고, 후보를 만드는 명령(`persona:comment-queue`)은
 *    사람이 손으로 돌려야 했다. 그래서 공개 Persona 댓글은 0/day 였다.
 *
 * 🔴 **새 판정을 만들지 않는다.** 이 파일이 하는 일은 순서뿐이다.
 *      · 대상 선정 · Persona-first 입력 · Gate 입력 — `materializeTargets` (Queue CLI 와 같은 함수)
 *      · 개인정보 판정 · provider · 댓글 관문 · 적재 계약 — `runEnqueuePipeline` · `planEnqueue`
 *      · 댓글 관문 판정 — `checkCommentCandidate` (완화 없음)
 *      · 발행 · 재검사 — `publishCandidateTx({ autoLane: true })` (Serializable · 재검사 전부)
 *      · 비용 — `SupplyLlmSession` 장부 (댓글 전용 디렉터리 · 하루 상한)
 *    무인 레인이 더하는 규칙 넷(대화 마감 8시간 · 글당 1건 · 자기 글 · 단계/주체/상태)은
 *    `src/lib/persona-comment-auto-lane.ts` 에만 있다.
 *
 * 🔴 **실패는 그 한 건만 격리한다.** provider 오류 · Gate 실패 · 적재 충돌 · 발행 차단은
 *    그 대상만 멈추고 다음 글로 간다. 회차 전체를 멈추는 것은 단계·모델·예산처럼
 *    **모든 대상에 같이 걸리는** 조건뿐이다.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Prisma, PrismaClient } from '@prisma/client'

import {
  judgeModelGate, judgePostAuthor, type ModelSelection,
} from '../../src/lib/persona-comment-release'
import { judgeGateReport } from '../../src/lib/persona-comment-gate-report'
import {
  judgeReadiness, windowFromRows, RATIO_WINDOW_DAYS,
} from '../../src/lib/persona-comment-governor'
import { legacyRunModeFor, readCommentStage, stagePowers } from '../../src/lib/persona-comment-stage'
import { countManagedPostsToday } from '../../src/lib/persona-comment-bootstrap-source'
import { dedupKeyOf } from '../../src/lib/persona-comment-queue'
import type { CommentInput } from '../../src/lib/persona-comment-input'
import type { ModelCanon } from '../../src/lib/persona-comment-provenance'
import { publishCandidateTx, type PublishTxResult } from '../../src/lib/persona-publish-tx'
import { createPendingCandidateLocked } from '../../src/lib/persona-candidate-write'
import {
  AUTO_LANE_DECIDED_BY, AUTO_LANE_EXPIRE_REASON, AUTO_LANE_STAGE,
  firstCommentWaitMs, firstPerPost, isAutoLaneCandidatePost, type AutoLanePostFacts,
} from '../../src/lib/persona-comment-auto-lane'
import {
  gateInputOf, materializeTargets, type GateContext, type MaterializeResult, type TargetSource,
} from './persona-comment-targets'
import {
  PROVIDER_CREDIT_EXHAUSTED, runEnqueuePipeline,
  type PipelineGate, type PipelineOutcome, type PipelineResult, type PipelineWriter,
} from './persona-comment-pipeline'
import { checkCommentCandidate, nameMixNoteOf } from './persona-comment-candidate.mjs'
import { voiceCauseNote } from '../../src/lib/persona-voice-repeat'
import { FOLLOWUP_KEY_PREFIX } from '../../src/lib/persona-comment-followup'
import {
  attemptedComboKeys, attemptKeyOf, attemptOutcomeOf, blockedPostDeferrals, failedAttemptCounts, previouslyBlockedPostIds, voiceFailedPostPersonaKeys,
  type AttemptEntry, type AttemptOutcomeUpdate, type BlockedPostDeferral,
} from '../../src/lib/persona-comment-attempt-policy'
import type { AttemptStore } from './persona-comment-attempt-store.mjs'
import { COMMENT_LEDGER_DIR_NAME } from './llm-ledger-store.mjs'
import type { FollowupPhaseReport } from './persona-comment-followup-run.mjs'
import type { CrisisNotify } from './crisis-alert.mjs'

// ─────────────────────────────────────────────────────────
// 자리 · 상한
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **댓글 전용 장부 디렉터리.** 공급 장부(`llm-ledger`) · 감사 장부(`auto-ready-audit-ledger`)와 형제이고
 *    섞이지 않는다. 장부 판정은 그 디렉터리의 하루 파일만 세므로 공급 지출이 댓글 여력을 먹지 않고,
 *    댓글 지출이 공급 여력을 먹지 않는다(감사 전용 장부와 같은 결정 · 2026-09-28).
 */
export function commentLoopLedgerDir(home: string = homedir()): string {
  return join(home, 'Library', 'Application Support', 'soransoran', COMMENT_LEDGER_DIR_NAME)
}
/** 🔴 잠금 디렉터리 — 정본은 `persona-comment-runner-template.commentLoopLockDir` 하나다(여기서는 다시 내보내기만) */
export { commentLoopLockDir } from './persona-comment-runner-template'
/**
 * 🔴 **커널 잠금 파일** (2026-10-11 Batch A4 보정). 옛 `wx` 잠금 파일(`loop.lock`)과 이름이 다르다 —
 *    옛 runtime 이 남긴 `loop.lock` 이 있어도 이 잠금을 막지 않는다. 이 파일도 **있다는 것 자체는 잠금이 아니다**.
 */
export const COMMENT_LOOP_LOCK_FILE = 'loop.kernel-lock'

/**
 * 🔴 **유료 생성 문 — provider(사전 계산 포함)를 부르기 전에 본다** (2026-10-11 Batch A4).
 *    정기 · 사건 · 복구 회차가 **같은 장부 · 같은 하루 상한**을 쓴다(`commentLoopLedgerDir` 하나 — 회차 종류별 몫이 없다).
 *    · 예산 env 를 못 읽었다 → 닫는다
 *    · 오늘 장부 판정(`judgeCost`)이 ok 가 아니다(상한 소진 · 정산 보류 · 초과 · 못 읽음 · 상한 없음) → 닫는다
 *    🔴 닫혀도 발행 sweep 은 돈다 — 이미 돈을 쓰고 적재된 후보를 내는 데는 유료 호출이 없다.
 */
export function generationGateOf(i: {
  missingEnv: readonly string[]
  ledger: { health: 'ok' | 'bad' | 'unknown'; codes: readonly string[]; reasons: readonly string[] } | null
}): { ok: boolean; reason: string } {
  if (i.missingEnv.length > 0) return { ok: false, reason: `예산 env 를 읽지 못했다 — ${i.missingEnv.join(' · ')}` }
  if (i.ledger === null) return { ok: false, reason: '댓글 장부를 읽지 못했다 — 유료 호출 0' }
  if (i.ledger.health !== 'ok') {
    return { ok: false, reason: `댓글 장부 ${i.ledger.health} [${i.ledger.codes.join(',')}] — 유료 호출 0` }
  }
  return { ok: true, reason: '' }
}
/** 🔴 한 회차가 만들 수 있는 후보 상한 — Queue CLI(`QUEUE_RUN_MAX`) · 발행 배치(`BATCH_MAX`)와 같다 */
export const COMMENT_LOOP_RUN_MAX = 25
/** 🔴 발행 sweep 이 다시 보는 PENDING 의 나이 — 첫 댓글 창(대화 마감 8시간)보다 넉넉히, 하루를 넘지 않게 */
export const COMMENT_LOOP_SWEEP_LOOKBACK_MS = 24 * 3_600_000
/** 🔴 sweep 한 번이 보는 행 상한 — 회차가 끝나야 한다 */
export const COMMENT_LOOP_SWEEP_MAX = 50
/** 🔴 inspect 회차 미리보기 수 — provider 0 */
export const COMMENT_LOOP_PREVIEW = 5

// ─────────────────────────────────────────────────────────
// 대상 — 대화 마감(8시간) 안의 첫 댓글 없는 관리형 글만
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **유료 호출 전에** 창 밖 · 이미 Persona 댓글이 있는 글 · 열린 후보가 있는 글 ·
 *    외부로 보낼 수 없는 글(실회원 · 외부 원문 · 운영자 · 불명)을 뺀다.
 *    판정은 정본 함수(`isAutoLaneCandidatePost` · `judgePostAuthor`)가 한다 — 여기서 다시 적지 않는다.
 *    🔴 이것은 **돈을 아끼는 필터**다. 막는 권한은 발행 트랜잭션에 그대로 있다.
 */
type SourcePostOf = Awaited<ReturnType<TargetSource['posts']>>[number]
/** 이 글의 첫 댓글 레인 사실 — 대상 고르기와 기다리기가 같은 값을 본다 */
const autoLaneFactsOf = (p: SourcePostOf, openPostIds: ReadonlySet<string>): AutoLanePostFacts => ({
  id: p.id, publishedAtMs: p.publishAtMs,
  personaComments: p.comments.filter((c) => c.origin === 'PERSONA' || c.personaCode !== null).length,
  hasOpenQueue: openPostIds.has(p.id),
})
/** 외부 모델로 보낼 수 있는 관리형 글인가 — 정본 판정(`judgePostAuthor`) 그대로 */
const externalSendAllowedOf = (p: SourcePostOf): boolean => judgePostAuthor({
  authorPersonaCode: p.authorPersonaCode,
  authorOperatorWriterId: p.authorOperatorWriterId,
  source: p.source,
  authorRealMember: p.author === null ? null : {
    accountCount: p.author.accountCount, providerId: p.author.providerId,
  },
  authorIsAdmin: p.author?.isAdmin ?? null,
  visibility: p.visibility,
}).externalSendAllowed
const openPostIdsOf = (openKeys: readonly string[]): ReadonlySet<string> =>
  new Set(openKeys.map((k) => k.split(':')[1] ?? '').filter((x) => x !== ''))

export function autoLaneTargetSource(base: TargetSource, nowMs: number): TargetSource {
  return {
    ...base,
    posts: async () => {
      const [posts, openKeys] = await Promise.all([base.posts(), base.openDedupKeys()])
      const openPostIds = openPostIdsOf(openKeys)
      return posts.filter((p) => isAutoLaneCandidatePost(autoLaneFactsOf(p, openPostIds), nowMs) && externalSendAllowedOf(p))
    },
  }
}

/**
 * 🔴 **첫 댓글을 달 글이 아직 읽는 중이면 열릴 때까지 남은 시간(ms)** — 없으면 0.
 *    대상 고르기(`autoLaneTargetSource`)와 같은 글 · 같은 사실 · 같은 판정을 본다. 읽기만 한다.
 */
export async function autoLaneWaitMs(base: TargetSource, nowMs: number): Promise<number> {
  const [posts, openKeys] = await Promise.all([base.posts(), base.openDedupKeys()])
  const openPostIds = openPostIdsOf(openKeys)
  return firstCommentWaitMs(posts.filter(externalSendAllowedOf).map((p) => autoLaneFactsOf(p, openPostIds)), nowMs)
}

// ─────────────────────────────────────────────────────────
// 생성 · Gate · 적재 — Queue CLI 와 같은 정본 함수를 잇는다
// ─────────────────────────────────────────────────────────

/** 🔴 생성 한 건. 운영은 장부를 지나는 provider, 시험은 가짜다(네트워크 0) */
export type CommentGenerate = (args: {
  model: string
  input: CommentInput
  recentTexts: readonly string[]
}) => Promise<{ ok: boolean; text: string | null; errorCode: string | null }>

/**
 * 🔴 **댓글 관문은 `checkCommentCandidate` 정본 그대로다.** Queue CLI 와 같은 모양으로 감싼다 —
 *    bootstrap 여부는 호출자 주장이 아니라 Gate 모양으로 판정한다.
 *    판정부 결함(관문 수 불일치 throw)은 **그 후보만** 막는다 — 빈 gates 는 `planEnqueue` 가 거절한다.
 */
export function makeCanonGate(ctxOf: (input: CommentInput) => GateContext | undefined): PipelineGate {
  return ({ input, text }) => {
    const ctx = ctxOf(input)
    if (ctx === undefined) return { gates: [], gateStatus: 'INPUT_CONTEXT_MISSING', isBootstrap: false }
    try {
      const verdict = checkCommentCandidate(gateInputOf(ctx, input, text))
      const report = judgeGateReport({ gates: verdict.gates, status: verdict.status })
      return {
        gates: verdict.gates.map((g) => ({ gate: g.gate, outcome: g.outcome, detail: g.detail })),
        gateStatus: verdict.status,
        isBootstrap: report.missingRequired.length === 1 && report.missingRequired[0] === '⑧',
      }
    } catch {
      return { gates: [], gateStatus: 'GATE_ERROR', isBootstrap: false }
    }
  }
}

/**
 * 🔴 **PENDING 적재 — 중복은 unique constraint 가 가른다.** Queue CLI 와 같은 계약이다.
 *    미리 조회해서 이기려 하지 않는다 — 그 사이에 다른 회차가 넣을 수 있다.
 */
export function makePendingWriter(prisma: PrismaClient): PipelineWriter {
  return async ({ input, text, dedupKey, gates, gateStatus, provenance }) => {
    // 🔴 저장은 공용 계약 하나다 — 트랜잭션 · Post 잠금 · 생성 때 게시판(boardLabel = boardType) 재확인 뒤 create
    //    (persona-candidate-write.ts). provider 호출은 이미 끝났다 — 잠금은 여기서 처음 잡는다.
    const res = await createPendingCandidateLocked(prisma, {
      postId: input.post.id,
      expectedBoardType: input.post.boardLabel,
      data: {
        persona: { connect: { code: input.personaCode } },
        candidateText: text,
        reactionType: input.reactionRole,
        gateStatus,
        gateResults: gates as unknown as Prisma.InputJsonValue,
        dedupKey,
        generatedModel: provenance.model,
        canonRunId: provenance.canonRunId,
        canonDigest: provenance.canonDigest,
      },
    })
    if (res.created) return { created: true, reason: 'PENDING 적재' }
    const code = res.errorCode // 🔴 중복은 unique constraint(P2002)가 가른다
    return {
      created: false,
      reason: code === 'P2002'
        ? '🔴 같은 dedupKey 가 이미 있다 — 다른 회차가 먼저 넣었다(fail-closed)'
        : res.reason,
    }
  }
}

// ─────────────────────────────────────────────────────────
// 발행 sweep — PENDING → (트랜잭션) → PUBLISHED | 닫힘
// ─────────────────────────────────────────────────────────

export type SweepResult = {
  seen: number
  published: number
  /** 🔴 막혀서 닫은 수 — 다음 회차가 같은 글에 다른 Persona 를 붙일 수 있게 자리를 비운다 */
  expired: number
  /** 🔴 경쟁·일시 오류 — 행은 PENDING 으로 남아 다음 회차(창 안이면)가 다시 본다 */
  errors: number
  lines: string[]
}

/**
 * 🔴 **무인 레인 발행.** 생성 근거가 있는 최근 PENDING 을 결정적 순서로 하나씩 트랜잭션에 넣는다.
 *
 *    · published — 끝
 *    · blocked   — 🔴 **그 행만 닫는다**(EXPIRED · `AUTO_LANE_BLOCKED` · 기계 결정 표식).
 *                  닫지 않으면 그 글의 자리를 영원히 차지한다(planner 가 열린 후보로 센다).
 *                  대화 마감(8시간)이 지난 행도 여기서 닫힌다 — 끝난 대화에 첫 댓글을 내보내지 않는다.
 *    · error     — 직렬화 충돌 등. 남겨 둔다 — 창 안이면 다음 회차가 다시 보고, 창 밖이면 막혀 닫힌다.
 *
 * 🔴 이 함수는 단계를 보지 않는다 — 부르는 쪽이 bootstrap-auto 일 때만 부르고,
 *    트랜잭션이 env 에서 단계를 **다시** 읽어 한 번 더 막는다.
 */
export async function sweepAutoLane(prisma: PrismaClient, now: Date): Promise<SweepResult> {
  const out: SweepResult = { seen: 0, published: 0, expired: 0, errors: 0, lines: [] }
  const rows = await prisma.personaApprovalQueue.findMany({
    where: {
      status: 'PENDING', publishedCommentId: null,
      // 🔴 근거 없는 옛 행은 자동 발행 대상이 아니다(트랜잭션도 막는다) — 애초에 집지 않는다
      canonRunId: { not: null }, targetPostId: { not: null },
      // 🔴 추가 댓글 행은 집지 않는다 — 집으면 글당 1건 규칙에 막혀 닫힌다(그 레인은 `sweepFollowupLane` 이 낸다)
      NOT: { dedupKey: { startsWith: FOLLOWUP_KEY_PREFIX } },
      createdAt: { gte: new Date(now.getTime() - COMMENT_LOOP_SWEEP_LOOKBACK_MS) },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: COMMENT_LOOP_SWEEP_MAX,
    select: { id: true, targetPostId: true },
  })
  for (const r of rows) {
    out.seen += 1
    let res: PublishTxResult
    try {
      res = await publishCandidateTx(prisma, { id: r.id, now, autoLane: true })
    } catch {
      res = { kind: 'error', message: '발행 호출이 예외로 끝났다' }
    }
    if (res.kind === 'published') {
      out.published += 1
      out.lines.push(`✅ ${r.id.slice(0, 8)} → comment ${res.commentId.slice(0, 8)} (글 ${res.postId.slice(0, 8)})`)
      continue
    }
    if (res.kind === 'blocked') {
      // 🔴 조건부로 닫는다 — 그 사이 누가 발행했으면 0건이고, 그 사실을 적는다
      const closed = await prisma.personaApprovalQueue.updateMany({
        where: { id: r.id, status: 'PENDING', publishedCommentId: null },
        data: {
          status: 'EXPIRED', declineReason: AUTO_LANE_EXPIRE_REASON,
          decidedBy: AUTO_LANE_DECIDED_BY, decidedAt: now,
        },
      }).catch(() => ({ count: 0 }))
      if (closed.count === 1) out.expired += 1
      out.lines.push(`⏭️  ${r.id.slice(0, 8)} 막힘 → ${closed.count === 1 ? '닫음' : '닫지 못함'} — ${res.blocks[0]?.message ?? '?'}`)
      continue
    }
    out.errors += 1
    out.lines.push(`⚠️  ${r.id.slice(0, 8)} 오류 — ${res.message} (남겨 둔다)`)
  }
  return out
}

// ─────────────────────────────────────────────────────────
// 한 회차
// ─────────────────────────────────────────────────────────

export type CommentLoopDeps = {
  prisma: PrismaClient
  now: Date
  /** 🔴 단계 env — 발행 트랜잭션은 `process.env` 를 **다시** 읽는다(호출부 주장을 믿지 않는다) */
  env: Readonly<Record<string, string | undefined>>
  /** 🔴 false 면 provider 0 · DB write 0 — 무엇을 할지만 보인다 */
  live: boolean
  source: TargetSource
  canon: { selection: ModelSelection | null; canon: ModelCanon | null; detail: string }
  /** 🔴 이번 회차 대상 Persona 가 정해진 뒤 생성기를 만든다(말투 근거 묶음이 그때 정해진다) */
  makeGenerate: (personaCodes: readonly string[]) => CommentGenerate
  /** 🔴 유료 요청을 보내도 되는 예산 상태인가 — 아니면 생성 0 · 발행 sweep 은 돈다 */
  generation: { ok: boolean; reason: string }
  /** 회차 유료 요청 상한(장부 runRequestCap 과 같은 값) */
  runRequestCap: number
  /**
   * 🔴 **첫 댓글 뒤 선택적 추가 댓글 단계** (2026-10-14 · PR #704 · 기본 OFF).
   *    진입점이 **정기 회차 · 스위치 on** 일 때만 넘긴다. 첫 댓글 sweep 이 끝난 **뒤에** 한 번 부른다 —
   *    첫 댓글 경로는 이 단계를 보지 않고, 이 단계가 실패해도 첫 댓글 결과는 그대로다.
   */
  followupPhase?: () => Promise<FollowupPhaseReport>
  /**
   * 🔴 **첫 댓글 시도 기억** (2026-11-01 · D20). 같은 글 첫 댓글 window(대화 마감 8시간) 안에서 provider 로 이미 보낸 `post × Persona × role` 을
   *    다시 고르지 않고 보내지도 않는다. 진입점은 커널 lease 증명에서 만든 저장소를 넘긴다 — **필수**다(빠뜨리면 typecheck 가 막는다).
   *    추가 댓글 단계는 이 저장소를 보지 않는다.
   */
  attemptStore: AttemptStore
  /**
   * 🔴 위기 신호가 든 실회원 글에 첫 댓글을 열지 않으면 창업자 알림(2026-12-16 판정 C-2 · 추가 댓글 단계와 같은 경로 ·
   *    같은 대상 한 번). 정기 회차 진입점이 운영 회차(`--live`)에만 준다 — 없으면 로그 줄만 남긴다.
   */
  crisisNotify?: CrisisNotify
}

export type CommentLoopOutcome =
  | 'NOT_AUTO_STAGE'
  | 'MODEL_NOT_CONFIRMED'
  | 'DRY_RUN'
  | 'RAN'

export type CommentLoopReport = {
  outcome: CommentLoopOutcome
  stage: string
  reason: string
  sweepBefore: SweepResult | null
  sweepAfter: SweepResult | null
  /** 이번 회차 대상 글 수(글당 1) */
  targets: number
  providerCalls: number
  enqueued: number
  generationSkipped: string | null
  outcomes: readonly PipelineOutcome[]
  lines: string[]
  /** 🔴 시도 기억 때문에 이번 계획에서 빠진 조합 수 */
  attemptExcluded: number
  /** 🔴 시도 기억을 읽지 못했거나 기록을 남기지 못한 사실 — `lines` 에도 실려 로그에는 그쪽으로 한 번만 찍힌다(여기는 개수·판정용) */
  attemptWarnings: string[]
  /** 🔴 추가 댓글 단계 — 넘기지 않았으면 null */
  followup?: FollowupPhaseReport | null
}

/** 🔴 읽지 못한 기억은 "없다" 가 아니다 — 경고 문장 하나로 모은다(원문 · 경로 없이 코드만) */
const attemptReadWarning = (m: { code: string; reason: string }): string =>
  `🔴 첫 댓글 시도 기억을 읽지 못했다 [${m.code}] ${m.reason} — 파일이 복구되기 전까지 첫 댓글 유료 생성은 0`

const emptyReport = (outcome: CommentLoopOutcome, stage: string, reason: string): CommentLoopReport => ({
  outcome, stage, reason, sweepBefore: null, sweepAfter: null, targets: 0,
  providerCalls: 0, enqueued: 0, generationSkipped: null, outcomes: [], lines: [],
  attemptExcluded: 0, attemptWarnings: [],
})

/** 🔴 후보를 만든 사정 — 차단 사유 · 이미 보낸 조합 · planner skip 원인별(고정 잠금 = 후보 무관 · ⑧ 시도 = 그 글만). 두 라운드가 같은 줄을 찍는다 */
const materialLines = (material: MaterializeResult): string[] => {
  const out: string[] = []
  for (const b of material.providerBlockers) out.push(`유료 호출 차단 사유: ${b}`)
  const excluded = material.counts.attemptExcluded
  if (excluded > 0) out.push(`이미 보낸 조합 ${excluded}건 제외 — 같은 글 첫 댓글 window(대화 마감 8시간) 안에서는 다시 보내지 않는다`)
  if (material.counts.voiceAttemptExcluded > 0) {
    out.push(`planner skip ⑧ 시도 ${material.counts.voiceAttemptExcluded}건 — 그 글에서 ⑧ 로 막힌 Persona 는 다른 역할로 다시 보내지 않는다`)
  }
  if (material.capExcluded.length > 0) {
    out.push(`planner skip 카드 상한 ${material.capExcluded.map((x) => `${x.code}[${x.codes.join(',')}]`).join(' · ')} — 한 건 더 달면 발행에서 닫힌다(같은 planCap)`)
  }
  if (material.voiceStaticLocked.length > 0) {
    out.push(`planner skip 고정 잠금 ${material.voiceStaticLocked.map((x) => `${x.code}[${x.codes.join(',')}]`).join(' · ')} — 후보와 무관하게 ⑧ 이 막아 유료 호출 0`)
  }
  return out
}

/**
 * 🔴 결과 한 줄 — 두 라운드가 같은 모양으로 찍는다. ⑧ 원인을 가른다(후보 원인 막음 · 기준선 초과 통과) · 축 이름만.
 *    ⑥ 이 막았으면 건수(회원 N · Persona 호명 N)를 붙인다 — 이름 글자 0 · 관측만(12-10 D-1)
 */
export const outcomeLineOf = (o: Pick<PipelineOutcome, 'personaCode' | 'postId' | 'step' | 'reason' | 'plan'>): string => {
  const notes = [voiceCauseNote(o.plan?.gates ?? []), nameMixNoteOf(o.plan?.gates ?? [])].filter((n) => n !== '')
  return `   ${o.personaCode} → 글 ${o.postId.slice(0, 8)} · ${o.step} — ${o.reason}${notes.map((n) => ` · ${n}`).join('')}`
}

/**
 * 🔴 **라운드 2 대상 글** — 관문 막힘(`ENQUEUE_BLOCKED`)이 1건 이상이고 적재(`ENQUEUED`)가 0 인 글.
 *    provider 실패 · 시도 기록 막힘만 있었던 글은 아니다(관문이 후보를 거른 글만 다른 Persona 로 다시 고를 이유가 있다).
 */
export function retryPostIdsOf(outcomes: readonly PipelineOutcome[]): Set<string> {
  const blocked = new Set<string>()
  const enqueuedPosts = new Set<string>()
  for (const o of outcomes) {
    if (o.step === 'ENQUEUE_BLOCKED') blocked.add(o.postId)
    if (o.step === 'ENQUEUED') enqueuedPosts.add(o.postId)
  }
  return new Set([...blocked].filter((id) => !enqueuedPosts.has(id)))
}

/** 🔴 라운드 2 는 그 글들만 다시 고른다 — 다른 글이 planner 자리를 먹지 않게 원천에서 거른다(판정은 그대로) */
const onlyPosts = (base: TargetSource, postIds: ReadonlySet<string>): TargetSource => ({
  ...base,
  posts: async () => (await base.posts()).filter((p) => postIds.has(p.id)),
})

/**
 * 🔴 **미룬 글은 원천에서 뺀다** (2026-12-17 · 막힌 글 미룸) — planner 가 보기 전에 빼야 그 글이 회차 상한(호출 · 자리)을 먹지 않고
 *    다른 글의 첫 댓글 몫이 그대로다. 판정은 `blockedPostDeferrals`(첫 댓글 시도 기억) 하나다.
 */
const exceptPosts = (base: TargetSource, postIds: ReadonlySet<string>): TargetSource => (postIds.size === 0 ? base : {
  ...base,
  posts: async () => (await base.posts()).filter((p) => !postIds.has(p.id)),
})
const kstHm = (ms: number): string => new Date(ms + 9 * 3_600_000).toISOString().slice(11, 16)
/** 🔴 미룸 한 줄 — 글 id 앞 8자 · 막힌 회차 수 · 다시 고르는 시각(KST)만 */
export const deferredLineOf = (deferred: ReadonlyMap<string, BlockedPostDeferral>): string | null => (deferred.size === 0 ? null
  : `막힌 글 미룸 ${deferred.size}편 — ${[...deferred.values()]
    .map((d) => `글 ${d.postId.slice(0, 8)} 관문 막힘 ${d.blockedRuns}회 · ${kstHm(d.notBeforeMs)} KST 부터`).join(' · ')}`)

/**
 * 🔴 **첫 댓글 한 라운드** — 대상 → 시작 기록 → provider → 관문 → 적재 → 결과 기록. 라운드 1 · 2 가 **이 함수 하나**를 쓴다.
 *    후보는 넘겨받은 기억(`entries`)으로 만든다 — 라운드 2 는 라운드 1 결과를 적은 뒤 **다시 읽은** 기억을 넘긴다.
 *    경고는 `warnings` 에 모은다(찍는 것은 부르는 쪽).
 */
async function runFirstCommentRound(i: {
  deps: CommentLoopDeps
  source: TargetSource
  nowMs: number
  windowMs: number
  limit: number
  entries: readonly AttemptEntry[]
  warnings: string[]
}): Promise<{
  material: MaterializeResult
  candidates: MaterializeResult['targets']
  result: PipelineResult
  /** 🔴 시작 기록한 조합의 결과를 기억에 적었는가 — false 면 라운드 2 를 하지 않는다 */
  outcomesRecorded: boolean
}> {
  const { deps, nowMs, limit } = i
  const material = await materializeTargets({
    source: i.source, limit, nowMs, windowMs: i.windowMs,
    attemptedCombos: attemptedComboKeys(i.entries, nowMs),
    voiceFailedPostPersonas: voiceFailedPostPersonaKeys(i.entries, nowMs),
    recentFailedAttempts: failedAttemptCounts(i.entries, nowMs),
  })
  // 🔴 같은 글의 후보를 모두 넘긴다. 첫 후보가 Gate 에서 막히면 다음 Persona 로 넘어가고,
  //    하나가 적재되면 pipeline 이 그 글의 나머지 후보를 부르지 않는다.
  const candidates = material.targets
  const ctxByKey = new Map(candidates.map((t) => [
    dedupKeyOf(t.target.facts.postId, t.target.facts.personaCode, t.target.facts.reactionRole),
    { gate: t.gate, recentTexts: t.recentTexts },
  ]))
  const ctxOf = (input: CommentInput) => ctxByKey.get(dedupKeyOf(input.post.id, input.personaCode, input.reactionRole))
  const publishedByKey = new Map(candidates.map((t) => [
    dedupKeyOf(t.target.facts.postId, t.target.facts.personaCode, t.target.facts.reactionRole), t.postPublishedAtMs,
  ]))
  /** 🔴 이 라운드에 시작 기록을 남긴 조합 — 결과 갱신은 이것만 한다 */
  const started = new Set<string>()
  const generate = candidates.length === 0
    ? null
    : deps.makeGenerate(candidates.map((t) => t.target.input.personaCode))

  const result = await runEnqueuePipeline({
    selection: deps.canon.selection,
    canon: deps.canon.canon,
    targets: candidates.map((t) => t.target),
    preflightOk: material.providerAllowed,
    preflightBlockers: material.providerBlockers,
    provider: async ({ model, input }) => {
      const ctx = ctxOf(input)
      if (ctx === undefined || generate === null) return { ok: false, text: null, errorCode: 'NO_GATE_CONTEXT' }
      // 🔴 한 건의 예외가 회차를 끝내지 않는다 — 그 대상만 실패다
      try { return await generate({ model, input, recentTexts: ctx.recentTexts }) } catch {
        return { ok: false, text: null, errorCode: 'PROVIDER_EXCEPTION' }
      }
    },
    gate: makeCanonGate((input) => ctxOf(input)?.gate),
    writer: makePendingWriter(deps.prisma),
    providerCallLimit: limit,
    limit,
    oneCreatedPerPost: true,
    // 🔴 provider 앞에서 시작 기록을 내구적으로 남긴다 — 못 남기면 부르지 않는다
    beforeProvider: (t) => {
      const key = dedupKeyOf(t.facts.postId, t.facts.personaCode, t.facts.reactionRole)
      const publishedAtMs = publishedByKey.get(key)
      if (publishedAtMs === null || publishedAtMs === undefined) {
        const reason = '글 공개 시각을 몰라 시도 기록의 만료를 정할 수 없다'
        i.warnings.push(`🔴 ${reason} — 이 대상은 보내지 않는다`)
        return { proceed: false, reason, stopRound: false }
      }
      const entry: AttemptEntry = {
        postId: t.facts.postId, personaCode: t.facts.personaCode, reactionRole: t.facts.reactionRole,
        postPublishedAtMs: publishedAtMs, attemptedAtMs: nowMs, step: 'STARTED', failedGates: [], blockCodes: [],
      }
      const w = deps.attemptStore.recordStart(entry, nowMs)
      if (w.ok) { started.add(key); return { proceed: true } }
      i.warnings.push(`🔴 시도 기록을 남기지 못했다 [${w.kind}] ${w.reason} — provider 0`)
      return { proceed: false, reason: `시도 기록 실패 [${w.kind}] ${w.reason}`, stopRound: w.kind === 'IO' }
    },
  })
  /**
   * 🔴 **선불 크레딧 소진(402)으로 멈춘 대상은 시도가 아니다** (2026-12-05) — 제공사가 돈 없이 거절했다. 마지막 결과가 그 대상이고,
   *    그 시작 기록은 결과로 갱신하지 않고 지운다(충전 뒤 같은 window 안에서 처음처럼 다시 고른다). 지우지 못하면 시작 기록이 남아
   *    그 조합은 window 동안 막힌 채다 — 조용히 넘기지 않고 경고한다.
   */
  const unsent = new Set<string>()
  const last = result.outcomes.at(-1)
  if (result.stoppedCode === PROVIDER_CREDIT_EXHAUSTED && last !== undefined && started.has(attemptKeyOf(last))) {
    unsent.add(attemptKeyOf(last))
  }
  // 🔴 결과를 같은 항목에 적는다. 실패해도 시작 기록이 남아 있어 같은 조합의 재시도는 막힌 채다 — 대신 조용히 넘기지 않는다
  const updates: AttemptOutcomeUpdate[] = []
  for (const o of result.outcomes) {
    const key = attemptKeyOf(o)
    if (!started.has(key) || unsent.has(key)) continue
    const summary = attemptOutcomeOf({
      step: o.step, gates: o.plan?.gates ?? [], blockCodes: o.plan?.blocks.map((b) => b.code) ?? [],
    })
    if (summary !== null) updates.push({ key, ...summary })
  }
  const done = deps.attemptStore.recordOutcomes(updates, nowMs)
  if (!done.ok) {
    i.warnings.push(`🔴 시도 결과를 갱신하지 못했다 [${done.kind}] ${done.reason} — 시작 기록은 남아 같은 조합은 다시 보내지 않는다`)
  }
  const forgot = deps.attemptStore.forgetStarts([...unsent], nowMs)
  if (!forgot.ok) {
    i.warnings.push(`🔴 크레딧 소진(402) 대상의 시작 기록을 지우지 못했다 [${forgot.kind}] ${forgot.reason} — 그 조합은 window 동안 다시 보내지 않는다`)
  }
  return { material, candidates, result, outcomesRecorded: done.ok }
}

/**
 * 🔴 **한 회차.** 순서는 이렇다.
 *
 *    ① 단계가 bootstrap-auto 가 아니면 아무것도 하지 않는다(provider 0 · write 0)
 *    ② 모델이 확정되지 않았으면 아무것도 하지 않는다
 *    ③ 발행 sweep — 앞 회차가 남긴 PENDING 을 먼저 낸다(창 밖이면 닫는다)
 *    ④ 오늘 예산이 남았으면 대화 마감(8시간) 안의 첫 댓글 없는 글마다 **한 대상만** 만들고 댓글 관문을 거쳐 PENDING 적재
 *       — 앞 회차들에서 후보가 전부 관문에 막힌 글은 미룬다(`blockedPostDeferrals` · 2회째 30분 · 3회째부터 2시간)
 *       — 후보가 모두 관문에 막힌 글은 기억을 다시 읽어 **한 번만** 다시 고른다(라운드 2 · 남은 호출 안)
 *    ⑤ 발행 sweep — 방금 적재한 것을 낸다
 *
 * 🔴 ③ 을 ④ 앞에 두는 이유 — 적재만 되고 발행되지 못한 행이 있으면 그 글에는 **이미 후보가 있다.**
 *    새로 만들면 유료 호출이 두 번이 되고, 둘 중 하나는 글당 1건 규칙에 막혀 버려진다.
 */
export async function runCommentLoop(deps: CommentLoopDeps): Promise<CommentLoopReport> {
  const stage = readCommentStage(deps.env)
  if (stage.stage !== AUTO_LANE_STAGE) {
    return emptyReport('NOT_AUTO_STAGE', stage.stage,
      `${stage.reason} — 무인 루프는 ${AUTO_LANE_STAGE} 에서만 돈다 (provider 0 · write 0)`)
  }
  const modelGate = judgeModelGate({ selection: deps.canon.selection })
  if (!modelGate.canWriteQueue || deps.canon.canon === null) {
    return emptyReport('MODEL_NOT_CONFIRMED', stage.stage, `${modelGate.reason} · ${deps.canon.detail}`)
  }

  const nowMs = deps.now.getTime()
  const windowMs = RATIO_WINDOW_DAYS * 86_400_000
  const lines: string[] = []

  if (!deps.live) {
    // 🔴 미리보기도 같은 기억을 읽는다(읽기만 — 쓰지 않는다). 못 읽으면 기억 없이 보이되 경고를 남긴다
    const previewMemory = deps.attemptStore.read(nowMs, { repair: false })
    const previewWarnings: string[] = previewMemory.ok
      ? (previewMemory.warning === undefined ? [] : [previewMemory.warning])
      : [attemptReadWarning(previewMemory)]
    // 🔴 미리보기도 운영 회차와 같은 미룸을 본다(읽기만)
    const previewDeferred = previewMemory.ok ? blockedPostDeferrals(previewMemory.entries, nowMs) : new Map<string, BlockedPostDeferral>()
    const previewDeferredLine = deferredLineOf(previewDeferred)
    if (previewDeferredLine !== null) lines.push(previewDeferredLine)
    const preview = await materializeTargets({
      source: exceptPosts(autoLaneTargetSource(deps.source, nowMs), new Set(previewDeferred.keys())), limit: COMMENT_LOOP_PREVIEW, nowMs, windowMs,
      ...(previewMemory.ok ? {
        attemptedCombos: attemptedComboKeys(previewMemory.entries, nowMs),
        voiceFailedPostPersonas: voiceFailedPostPersonaKeys(previewMemory.entries, nowMs),
        recentFailedAttempts: failedAttemptCounts(previewMemory.entries, nowMs),
      } : {}),
    })
    const picked = firstPerPost(preview.targets, (t) => t.target.facts.postId)
    for (const t of picked) {
      lines.push(`대상 예정 글 ${t.target.facts.postId.slice(0, 8)} · ${t.target.facts.personaCode} · ${t.target.facts.reactionRole}`)
    }
    return {
      ...emptyReport('DRY_RUN', stage.stage, '--live 가 없다 — provider 0 · DB write 0'),
      targets: picked.length, lines: [...previewWarnings, ...lines],
      attemptExcluded: preview.counts.attemptExcluded, attemptWarnings: previewWarnings,
    }
  }

  const sweepBefore = await sweepAutoLane(deps.prisma, deps.now)

  // ── 오늘 예산 — Queue CLI 와 같은 입력으로 같은 정본(`judgeReadiness`)을 부른다 ──
  const kstDayStart = new Date(Math.floor((nowMs + 9 * 3_600_000) / 86_400_000) * 86_400_000 - 9 * 3_600_000)
  const commentWindow = await (async () => {
    try {
      return windowFromRows(await deps.prisma.comment.findMany({
        where: { isDeleted: false, createdAt: { gte: new Date(nowMs - windowMs), lte: deps.now } },
        select: { commentOrigin: true, personaId: true },
      }), RATIO_WINDOW_DAYS)
    } catch { return { measured: false, real: 0, persona: 0, windowDays: RATIO_WINDOW_DAYS } }
  })()
  const publishedToday = await deps.prisma.comment.count({
    // 삭제는 화면의 live 수만 줄인다. 이미 쓴 일일 예산은 돌려주지 않는다.
    where: { commentOrigin: 'PERSONA', createdAt: { gte: kstDayStart } },
  }).catch(() => null)
  const killSwitchOff = await (async (): Promise<boolean | null> => {
    try {
      const r = await deps.prisma.personaGlobalSwitch.findUnique({ where: { id: 'global' }, select: { enabled: true } })
      return r === null ? true : !r.enabled
    } catch { return null }
  })()
  const managed = stagePowers(stage.stage).budget === 'bootstrap'
    ? await countManagedPostsToday(deps.prisma, kstDayStart, deps.now)
    : null
  const readiness = judgeReadiness({
    window: commentWindow, mode: legacyRunModeFor(stage.stage), stage: stage.stage,
    publishedToday, killSwitchOff,
    bootstrap: { openSlots: managed?.openSlots ?? Number.NaN, publishedToday, killSwitchOff },
  })
  lines.push(`예산 ${readiness.detail}`)

  /**
   * 🔴 **한도는 둘이다** (2026-11-28 밤 5-b). 하나로 묶으면 자정 직후(오늘 남은 자리 5) 라운드 1 이 관문에 막힌 호출 5 로
   *    한도를 다 써 재시도가 0 이 된다 — 막힌 호출은 자리를 쓰지 않는다.
   *    · 호출 한도 `callCap` — 돈을 막는다(`COMMENT_LOOP_RUN_MAX` · 장부 회차 상한 `runRequestCap`)
   *    · 자리 한도 `readiness.allowance.remaining` — 적재 수를 막는다
   *    라운드 1 한도(`limit`)는 둘 중 작은 것이다(옛 식 그대로). 재시도는 아래 라운드 2 에서 두 한도를 따로 뺀다.
   */
  const callCap = Math.max(0, Math.min(COMMENT_LOOP_RUN_MAX, deps.runRequestCap))
  const limit = Math.max(0, Math.min(callCap, readiness.allowance.remaining))
  let generationSkipped: string | null = null
  let providerCalls = 0
  let enqueued = 0
  let targets = 0
  let outcomes: PipelineOutcome[] = []
  let attemptExcluded = 0
  const attemptWarnings: string[] = []
  if (!deps.generation.ok) generationSkipped = deps.generation.reason
  else if (limit === 0) generationSkipped = `오늘 남은 자리 0 — ${readiness.blockers[0] ?? readiness.detail}`

  /**
   * 🔴 **시도 기억을 읽지 못하면 유료 생성은 0 이다**(fail-closed). 없는 파일은 정상 빈 기억이다.
   *    같은 조합을 또 보내는 것보다 이번 회차 생성을 쉬는 쪽이 싸다 — 앞 단계의 PENDING 발행 sweep 은 이미 돌았고 뒤 sweep 도 돈다.
   */
  const memory = generationSkipped === null ? deps.attemptStore.read(nowMs) : null
  if (memory !== null && memory.ok && memory.warning !== undefined) {
    attemptWarnings.push(memory.warning)
  }
  if (memory !== null && !memory.ok) {
    const warning = attemptReadWarning(memory)
    attemptWarnings.push(warning)
    lines.push(warning)
    generationSkipped = `첫 댓글 시도 기억을 읽지 못했다 [${memory.code}] — 유료 호출 0 · 이미 적재된 PENDING 발행은 계속한다`
  }

  // 🔴 실회원 글 관측(2026-12-16 판정 C-2 조건 g) — 라운드 1 이 돈 회차는 0 이어도 찍는다
  let memberLine = '첫 댓글 · 실회원 글 대상 0 · 적재 0 · 위기로 안 엶 0 (생성 건너뜀 — 대상을 읽지 않았다)'
  if (generationSkipped === null && memory !== null && memory.ok) {
    // 🔴 막힌 글 미룸 — 회차가 시작할 때 읽은 기억으로 한 번 정한다. 미룬 글은 라운드 1 원천에서 빠져 회차 상한을 먹지 않는다
    const deferred = blockedPostDeferrals(memory.entries, nowMs)
    const deferredLine = deferredLineOf(deferred)
    if (deferredLine !== null) lines.push(deferredLine)
    // 🔴 앞 회차에서 한 번이라도 전부 막힌 글 — 이번 회차에는 한 벌(라운드 1)만 보낸다(같은 기억 · 같은 판정)
    const blockedBefore = previouslyBlockedPostIds(memory.entries, nowMs)
    const round1Warnings: string[] = []
    const r1 = await runFirstCommentRound({
      deps, source: exceptPosts(autoLaneTargetSource(deps.source, nowMs), new Set(deferred.keys())), nowMs, windowMs, limit,
      entries: memory.entries, warnings: round1Warnings,
    })
    const material = r1.material
    attemptExcluded = material.counts.attemptExcluded
    const candidates = r1.candidates
    targets = new Set(candidates.map((t) => t.target.facts.postId)).size
    lines.push(`대상 글 ${targets}편 · 후보 ${candidates.length}건 (planner ${material.counts.planned} · 입력 ${material.counts.built})`)
    lines.push(...materialLines(material))
    if (candidates.length === 0 && attemptExcluded > 0) {
      generationSkipped = `이 8시간 window 의 새 조합이 없다 — 이미 보낸 ${attemptExcluded}건 제외 · 유료 호출 0`
    }
    // 🔴 앞서 모은 기억 경고(memory.warning)와 이 라운드 경고를 한 번씩 찍는다(옛 순서 그대로)
    attemptWarnings.push(...round1Warnings)
    for (const w of attemptWarnings) lines.push(w)
    const result = r1.result
    providerCalls = result.providerCalls
    enqueued = result.created
    outcomes = [...result.outcomes]
    if (result.stoppedReason !== null) lines.push(`생성 멈춤: ${result.stoppedReason}`)
    for (const o of result.outcomes) lines.push(outcomeLineOf(o))

    /**
     * 🔴 **라운드 2 — 회차 안 재시도 한 번** (2026-11-25 · D50 첫 댓글 10분 창).
     *    후보가 모두 관문에 막힌 글은 다음 회차(10분 뒤)를 기다리면 10분 창을 넘긴다. 같은 회차 안에서 **한 번만** 다시 고른다.
     *    · 대상 — 라운드 1 에서 관문 막힘(`ENQUEUE_BLOCKED`)이 1건 이상이고 적재가 0 인 글만(provider 실패만 있었던 글은 아니다)
     *    · 라운드 1 이 멈췄으면(`stoppedReason`) · 결과를 기억에 적지 못했으면 · 남은 호출이나 오늘 자리가 0 이면 하지 않는다
     *    · 남은 호출 = 호출 한도(`callCap`) − 라운드 1 호출 · 남은 자리 = 오늘 자리 − 라운드 1 적재 — 둘 중 작은 것까지만 부른다
     *      (라운드 1 한도 `limit` 에서 빼지 않는다 — 그것은 자리에 눌린 값이라 막힌 호출이 재시도 몫까지 먹는다 · 밤 5-b)
     *    · 기억을 **다시 읽어** 같은 함수로 후보를 만든다 — 라운드 1 에서 보낸 조합은 기억이 빼므로 같은 조합을 다시 보내지 않는다
     *    · 라운드 2 도 막히면 거기서 끝이다(라운드 3 없음 — 다음 회차가 본다)
     *    · 🔴 앞 회차에서 이미 한 번 전부 막힌 글은 재시도하지 않는다(`previouslyBlockedPostIds` · 2026-12-17 메인 판정) —
     *      관문에 계속 막히는 글 한 편이 8시간에 10 + 5 × 5 = 35회만 쓴다. 처음 막힌 회차의 재시도는 그대로다
     */
    const blockedRetryIds = retryPostIdsOf(result.outcomes)
    const retryPostIds = new Set([...blockedRetryIds].filter((id) => !blockedBefore.has(id)))
    if (retryPostIds.size < blockedRetryIds.size) {
      lines.push(`재시도 건너뜀 — 앞 회차에서도 후보가 전부 관문에 막힌 글 ${blockedRetryIds.size - retryPostIds.size}편(한 벌만 보낸다)`)
    }
    const retryCallLimit = Math.max(0, Math.min(callCap - result.providerCalls, readiness.allowance.remaining - result.created))
    if (retryPostIds.size > 0) {
      const skip = result.stoppedReason !== null ? '라운드 1 이 멈췄다'
        : !r1.outcomesRecorded ? '라운드 1 결과를 시도 기억에 적지 못했다'
          : retryCallLimit === 0
            ? `남은 호출 0 (회차 호출 상한 ${callCap} · 사용 ${result.providerCalls} · 오늘 남은 자리 ${readiness.allowance.remaining - result.created})`
            : null
      const memory2 = skip === null ? deps.attemptStore.read(nowMs) : null
      if (skip !== null || memory2 === null) {
        lines.push(`재시도 없음 — 후보가 모두 관문에 막힌 글 ${retryPostIds.size}편 · ${skip ?? '?'}`)
      } else if (!memory2.ok) {
        const warning = attemptReadWarning(memory2)
        attemptWarnings.push(warning)
        lines.push(`재시도 없음 — 후보가 모두 관문에 막힌 글 ${retryPostIds.size}편 · 시도 기억을 다시 읽지 못했다`)
        lines.push(warning)
      } else {
        const round2Warnings: string[] = []
        if (memory2.warning !== undefined && !attemptWarnings.includes(memory2.warning)) round2Warnings.push(memory2.warning)
        const r2 = await runFirstCommentRound({
          deps, source: onlyPosts(autoLaneTargetSource(deps.source, nowMs), retryPostIds), nowMs, windowMs,
          limit: retryCallLimit, entries: memory2.entries, warnings: round2Warnings,
        })
        lines.push(`재시도 — 후보가 모두 관문에 막힌 글 ${retryPostIds.size}편 · 후보 ${r2.candidates.length}건`)
        lines.push(...materialLines(r2.material))
        attemptWarnings.push(...round2Warnings)
        for (const w of round2Warnings) lines.push(w)
        attemptExcluded += r2.material.counts.attemptExcluded
        providerCalls += r2.result.providerCalls
        enqueued += r2.result.created
        outcomes = [...outcomes, ...r2.result.outcomes]
        if (r2.result.stoppedReason !== null) lines.push(`재시도 생성 멈춤: ${r2.result.stoppedReason}`)
        for (const o of r2.result.outcomes) lines.push(outcomeLineOf(o))
      }
    }
    const memberIds = new Set(material.memberPosts.ids)
    const memberEnqueued = outcomes.filter((o) => o.step === 'ENQUEUED' && memberIds.has(o.postId)).length
    const crisis = material.memberPosts.crisis
    memberLine = `첫 댓글 · 실회원 글 대상 ${memberIds.size} · 적재 ${memberEnqueued} · 위기로 안 엶 ${crisis.length}`
    if (crisis.length > 0) {
      lines.push(`🔴 위기 신호 — 실회원 글 ${crisis.length}편에 첫 댓글을 열지 않았다 (${crisis.map((c) => `${c.postId.slice(0, 8)} ${c.note}`).join(' · ')})`)
      const sent = deps.crisisNotify === undefined ? null
        : await deps.crisisNotify(crisis.map((c) => ({ lane: 'member-post' as const, postId: c.postId, targetId: c.postId, note: c.note })))
      lines.push(sent === null ? '위기 신호 알림 — 주입 없음(보내지 않음)' : `위기 신호 알림 — 새로 보냄 ${sent.sent}건(같은 대상은 한 번)${sent.failed > 0 ? ` · 🔴 닿지 않음 ${sent.failed}건(다음 회차에 다시 보낸다)` : ''}`)
    }
  }
  lines.push(memberLine)

  const sweepAfter = await sweepAutoLane(deps.prisma, deps.now)
  // 🔴 첫 댓글이 다 끝난 뒤에만 — 실패해도 첫 댓글 결과를 지우지 않는다
  let followup: FollowupPhaseReport | null = null
  if (deps.followupPhase !== undefined) {
    try { followup = await deps.followupPhase() } catch {
      lines.push('🔴 추가 댓글 단계 예외 — 첫 댓글 결과는 그대로')
    }
  }
  return {
    outcome: 'RAN', stage: stage.stage, reason: stage.reason,
    sweepBefore, sweepAfter, targets, providerCalls, enqueued, generationSkipped,
    outcomes, lines, followup, attemptExcluded, attemptWarnings,
  }
}
