#!/usr/bin/env tsx
/**
 * 무인 Persona 댓글 루프 — 🔴 launchd 예약 진입점 (`com.soransoran.persona-comment-runner`)
 *
 * 🔴 **하는 일** — 한 회차에 대상 선정 → 생성 → 댓글 관문 → PENDING 적재 → 발행을 끝까지 잇는다.
 *    사람 승인 단계는 없다. 대신 `SORAN_PERSONA_COMMENT_STAGE=bootstrap-auto` 일 때만 돈다 —
 *    그 값은 창업자가 올리는 것이다. 이 스크립트는 env 를 바꾸지 않는다.
 *
 * 🔴 **--live 가 없으면** provider 0 · DB write 0. 무엇을 할지만 찍는다.
 * 🔴 **공통 진입점** (2026-10-11 Batch A4) — 정기(launchd 슬롯) · 복구(`runner-recover` kickstart) · (다음) 사건 깨움이
 *    **이 진입점 하나**를 지난다. 같은 lease(`runner-lease` = `/usr/bin/lockf` 커널 잠금 · 죽으면 저절로 풀린다) ·
 *    같은 하루 예산(댓글 장부 하나) · 같은 멱등(PENDING 먼저 내기 · 글당 1건 · 조건부 UPDATE)이다.
 *    · lease 를 못 잡은 깨움은 follow-up 표식 하나로 합쳐 물러난다 — 주인이 끝낸 뒤 **한 번만** 더 돈다
 *    · holder 가 죽거나(SIGKILL · 전원 · 재부팅) 끝나면 커널이 잠금을 푼다 — 사람이 파일을 지울 일이 없다
 *    · 살아 있는 holder 는 시각 · PID · rename 으로 뺏지 않는다
 *    · lease · 예산은 provider 호출 · DB write **전에** 본다 — lease 가 먼저, 유료 생성 전에 예산
 *    기계 사이는 발행 트랜잭션(Serializable · 글당 1건 재검사)이 막는다.
 * 🔴 **비용** — 댓글 전용 장부(`persona-comment-ledger`) · 하루 상한은 env(`SORAN_PERSONA_COMMENT_DAILY_BUDGET_USD`)가 정한다 —
 *    없으면 기본 $0.20 · 그날 단계의 코드 천장(`commentDailyCapOf` — D50 날 $2.50 · 그 밖과 모름 $0.90)을 넘는 값은 천장으로 내린다.
 *    그날 단계는 추가 댓글과 같은 판독(`followupStageOf`)이다 — 표식 없음 · 낡음 · 브레이크 날은 모름(→ $0.90).
 *
 * 종료 코드 — 0 정상(할 일이 없던 회차 포함) · 1 잠금/설정/예외 · 2 발행 오류(재시도 대상)가 남았다
 *
 *   npx tsx scripts/persona-comment-loop.mts            # dry-run
 *   npx tsx scripts/persona-comment-loop.mts --live     # 🔴 예약 실행과 같다
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PrismaClient } from '@prisma/client'

import { readConfirmedSelection } from '../src/lib/persona-comment-provenance'
import { AUTO_COMMENT_THINKING_LEVEL, commentLoopLimitsFromEnv } from '../src/lib/persona-comment-auto-lane'
import { leaseEntry, type LeaseProof, type PassContext } from './lib/runner-lease.mjs'
import { readCostSignals, readLedgerToday } from './lib/ops-signals.mjs'
import { followupEligibleFor, readFollowupContext, runFollowupPhase } from './lib/persona-comment-followup-run.mjs'
import { followupLedgerRunIdOf, followupRunRequestCap, followupStageOf } from '../src/lib/persona-comment-followup'
import { decisionStageEnv } from '../src/lib/scale-runtime'
import { COMMENT_RUNNER_LABEL } from './lib/persona-comment-runner-template'
import { attemptStoreInLease, followupAttemptStoreInLease } from './lib/persona-comment-attempt-store.mjs'
import { loadEnvLocal } from './lib/micro-seed-time.mjs'
import { emptyRunnerReadStats, makeDbTargetSource, runnerReadLineOf, type RunnerReadStats } from './lib/persona-comment-source-db'
import { bundlesForPersonas } from './lib/persona-reference-store.mjs'
import { buildPromptFromInput } from './lib/persona-comment-bridge'
import { judgeCommentCall } from './lib/persona-comment-call.mjs'
import { SupplyLlmSession, missingBudgetEnvNames } from './lib/supply-llm-call.mjs'
import { CRISIS_ALERT_STATE_FILE, makeCrisisNotify } from './lib/crisis-alert.mjs'
import { type ProviderModel } from './lib/voice-m3-provider.mjs'
import {
  COMMENT_LOOP_LOCK_FILE, commentLoopLedgerDir, commentLoopLockDir,
  autoLaneWaitMs, runCommentLoop, generationGateOf, type CommentGenerate, type SweepResult,
} from './lib/persona-comment-loop.mjs'

const LIVE = process.argv.includes('--live')

function sweepLine(label: string, s: SweepResult | null): string {
  return s === null ? `${label} —` : `${label} 본 ${s.seen} · 발행 ${s.published} · 닫음 ${s.expired} · 오류 ${s.errors}`
}

async function main(): Promise<number> {
  await loadEnvLocal()
  const lockDir = commentLoopLockDir()
  try { mkdirSync(lockDir, { recursive: true, mode: 0o700 }) } catch (e) {
    console.error(`🔴 잠금 디렉터리를 만들지 못했다 — ${(e as { code?: string }).code ?? 'UNKNOWN'}`)
    return 1
  }
  /**
   * 🔴 **공통 진입 — 커널 lease 가 먼저다.** 바깥은 wrapper(fd 9 커널 잠금 → exec)로 같은 스크립트를 다시 띄우기만 한다(DB · provider 0).
   *    안쪽은 커널 잠금 증명 뒤에만 DB 클라이언트를 만든다. 정기 · 복구 kickstart · (다음) 사건 · 수동이 같은 길이다.
   *    trigger 칸은 진단용이다 — 잠금 · 장부 · 상한은 회차 종류로 갈리지 않는다.
   */
  let prisma: PrismaClient | null = null
  try {
    return await leaseEntry({
      lockDir, lockFile: COMMENT_LOOP_LOCK_FILE, scriptPath: fileURLToPath(import.meta.url), argv: process.argv.slice(2),
      env: process.env, trigger: process.env.XPC_SERVICE_NAME === COMMENT_RUNNER_LABEL ? 'scheduled' : 'manual',
      log: (l) => console.log(l),
      pass: async (pass, proof, ctx) => {
        if (pass === 0) console.log(`\n══ 무인 Persona 댓글 루프 ${LIVE ? '(--live)' : '(dry-run)'} · 커널 lease 안 ══\n`)
        // 🔴 진단 — 이 회차를 연 깨움(정기 · 발행 뒤 사건 · 겹친 깨움). 잠금 · 장부 · 상한은 이 값으로 갈리지 않는다
        console.log(`  깨움 ${ctx.trigger}${ctx.absorbed === null ? '' : ` (거둔 표식 ${ctx.absorbed}${ctx.absorbedAt === null ? '' : ` · ${ctx.absorbedAt}`})`}`)
        prisma ??= new PrismaClient()
        // 🔴 회차 읽기 크기(글 · Persona 카드) — 대기 계산과 회차가 같은 장부에 센다 · 끝에 `COMMENT_READ` 한 줄
        const reads = emptyRunnerReadStats()
        await waitForReadingPosts(prisma, reads)
        return runPass(prisma, new Date(), pass, proof, ctx, reads)
      },
    })
  } catch (e) {
    console.error(`🔴 회차 예외 — ${e instanceof Error ? e.name : 'unknown'}`)
    return 1
  } finally {
    if (prisma !== null) await (prisma as PrismaClient).$disconnect().catch(() => undefined)
  }
}

/**
 * 🔴 **방금 올라온 글이 아직 읽는 중이면 그 글이 열릴 때까지 기다린다** (`--live` 만 · 최대 9분).
 *    발행 직후 깨움은 그대로 받되, 댓글은 사람이 글을 읽고 쓸 만한 시간이 지난 뒤에 만든다.
 *    기다린 뒤 회차 시각을 새로 읽는다. 대기 계산이 실패해도 회차는 그대로 돈다 — 그 글은 다음 정기 회차가 받는다.
 */
async function waitForReadingPosts(prisma: PrismaClient, reads: RunnerReadStats): Promise<void> {
  if (!LIVE) return
  try {
    const now = new Date()
    const source = makeDbTargetSource({ prisma, windowStart: new Date(now.getTime() - 7 * 86_400_000), runnerRound: { stats: reads } })
    const waitMs = await autoLaneWaitMs(source, now.getTime())
    if (waitMs <= 0) return
    console.log(`  첫 댓글 대기 — 방금 올라온 글을 읽는 시간 ${Math.ceil(waitMs / 1000)}초`)
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs))
  } catch (e) {
    console.log(`  🟡 첫 댓글 대기 계산 실패(${e instanceof Error ? e.name : 'unknown'}) — 기다리지 않고 돈다`)
  }
}

/** 🔴 한 회차 — lease 를 쥔 채로만 부른다. 0 정상 · 1 예외 · 2 발행 오류가 남았다 */
/** 🔴 `proof` — 커널 잠금 fd 증명을 받은 쪽만 회차를 돈다(타입이 요구한다). 첫 댓글 시도 기억 저장소도 이 증명에서 만든다 */
async function runPass(prisma: PrismaClient, now: Date, pass: number, proof: LeaseProof, ctx: PassContext, reads: RunnerReadStats): Promise<number> {
  try {
    // 🔴 그날 단계 — 세션 상한과 장부 관문이 **같은 값**을 쓴다(한 번만 읽는다). 모르면 null → base 천장
    const day = followupStageOf(decisionStageEnv(process.env), now)
    const budget = commentLoopLimitsFromEnv(process.env, day.stage)
    const missing = missingBudgetEnvNames(budget.limits)
    console.log(`  예산  그날 단계 ${day.stage ?? '모름'} — ${day.reason}`)
    for (const n of budget.notes) console.log(`  예산  ${n}`)
    /**
     * 🔴 **예산 — 유료 생성 전에 본다**(정기 · 사건 · 복구가 같은 장부 · 같은 상한). 소진 · 보류 · 못 읽음이면
     *    provider 0(사전 계산 포함). 발행 sweep 은 돈다 — 이미 쓴 돈으로 만든 후보를 내는 데는 유료 호출이 없다.
     */
    const ledger = ((): Parameters<typeof generationGateOf>[0]['ledger'] => {
      try { return readCostSignals(now, day.stage, process.env as Record<string, string>).commentLedger } catch { return null }
    })()
    const gate = generationGateOf({ missingEnv: missing, ledger })
    // 🔴 첫 댓글과 추가 댓글은 장부 회차가 다르다 — 회차 유료 요청 상한을 서로 먹지 않는다(하루 USD 는 같은 장부라 공용)
    const runId = `comment-loop-${now.toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}${pass === 0 ? '' : `-f${pass}`}`
    const session = new SupplyLlmSession({ runId, limits: budget.limits, dir: commentLoopLedgerDir() })
    let followupSession: SupplyLlmSession | null = null

    const makeGenerate = (
      personaCodes: readonly string[], stage: 'commentGen' | 'commentFollowupGen' = 'commentGen', via: SupplyLlmSession = session,
    ): CommentGenerate => {
      // 🔴 말투 근거 · 꼴 풀 — Queue CLI 와 같은 규칙: 자산이 있으면 강제, 없으면 buildPrompt 가 판단한다
      const reference = bundlesForPersonas({ repoRoot: process.cwd(), personaCodes })
      return async ({ model, input, recentTexts }) => {
        // 🔴 회차의 now — 첫 댓글 · 추가 댓글 모두 글 칸 맨 위에 [지금] 줄(댓글 ②). 호출마다 시계를 새로 읽지 않는다
        const prompt = buildPromptFromInput(input, recentTexts, reference.byCode.get(input.personaCode),
          { requireReference: reference.byCode.size > 0, formPool: reference.formPool, nowMs: now.getTime() })
        if (!prompt.ok) return { ok: false, text: null, errorCode: 'PROMPT_BLOCKED' }
        // 🔴 장부를 지나서만 부른다 — 계산 → 예약 → 요청 → 정산
        const res = await via.call({
          stage,
          model: model as ProviderModel,
          systemPrompt: prompt.prompt.systemPrompt,
          userPayload: prompt.prompt.userPayload,
          maxOutputTokens: prompt.prompt.maxOutputTokens,
          thinkingLevel: AUTO_COMMENT_THINKING_LEVEL,
          timeoutMs: 60_000,
        })
        return judgeCommentCall(res)
      }
    }

    const canon = readConfirmedSelection()
    /**
     * 🔴 **추가 댓글 단계 — 정기 회차 · `--live` · 스위치 on 일 때만 만든다** (2026-10-14 · PR #704 · 기본 OFF).
     *    사건 깨움 · 복구 · 수동 회차는 첫 댓글만 한다. 스위치가 꺼져 있으면 아래 준비 읽기도 0 이다.
     */
    // 🔴 회차 source 하나를 첫 댓글 · 추가 댓글이 같이 쓴다 — 글은 읽기 창 안만 · Persona 카드는 회차에 한 번(`runnerRound`)
    const source = makeDbTargetSource({ prisma, windowStart: new Date(now.getTime() - 7 * 86_400_000), runnerRound: { stats: reads } })
    const followupOn = followupEligibleFor({ live: LIVE, trigger: ctx.trigger, env: process.env }).ok
    const followupPhase = !followupOn ? undefined : async () => {
      const fctx = await readFollowupContext({ prisma, now, env: process.env, readText: (path) => readFileSync(path, 'utf-8') })
      const ledgerRead = readLedgerToday(commentLoopLedgerDir(), now)
      const fuSession = new SupplyLlmSession({
        runId: followupLedgerRunIdOf(runId), dir: commentLoopLedgerDir(),
        limits: { ...budget.limits, runRequestCap: followupRunRequestCap(fctx.profile, fctx.runtimeStage) },
      })
      followupSession = fuSession
      return runFollowupPhase({
        prisma, now, env: process.env, source, canon,
        makeGenerate: (codes) => makeGenerate(codes, 'commentFollowupGen', fuSession),
        generation: gate,
        ledger: { entries: ledgerRead.entries, capUsd: budget.limits.dailyUsd, headroom: budget.limits.headroomMultiplier },
        // 🔴 추가 댓글 실패 격리(KST 하루) — 같은 lease 디렉터리의 다른 파일. 첫 댓글 시도 기억을 쓰지 않는다
        attemptStore: followupAttemptStoreInLease(proof),
        // 🔴 위기 신호로 답 자리를 열지 않으면 창업자 알림(운영 알림 경로 · 같은 대상 한 번) — 운영 회차(`--live`)만
        ...(LIVE ? { crisisNotify: makeCrisisNotify(join(commentLoopLedgerDir(), CRISIS_ALERT_STATE_FILE)) } : {}),
        ...fctx,
      })
    }
    const report = await runCommentLoop({
      prisma, now, env: process.env, live: LIVE,
      source,
      canon,
      makeGenerate,
      generation: gate,
      runRequestCap: budget.limits.runRequestCap ?? 0,
      // 🔴 같은 글 첫 댓글 window(대화 마감 8시간) 안에서 이미 보낸 조합을 다시 보내지 않는다 — lease 증명에서 만든 로컬 저장소
      attemptStore: attemptStoreInLease(proof),
      // 🔴 위기 신호가 든 실회원 글에 첫 댓글을 열지 않으면 창업자 알림 — 추가 댓글 단계와 같은 상태 파일(같은 글 한 번) · 운영 회차만
      ...(LIVE ? { crisisNotify: makeCrisisNotify(join(commentLoopLedgerDir(), CRISIS_ALERT_STATE_FILE)) } : {}),
      ...(followupPhase === undefined ? {} : { followupPhase }),
    })

    console.log(`  단계  ${report.stage} — ${report.reason}`)
    console.log(`  모델  ${canon.selection?.winner ?? '(없음)'} · ${canon.detail}`)
    for (const l of report.lines) console.log(`  ${l}`)
    for (const s of [report.sweepBefore, report.sweepAfter]) for (const l of s?.lines ?? []) console.log(`     ${l}`)
    if (report.generationSkipped !== null) console.log(`  생성 건너뜀 — ${report.generationSkipped}`)
    const fu = report.followup ?? null
    console.log(`  추가 댓글  ${fu === null ? (followupOn ? '예외' : '단계 없음(OFF · 정기 회차 아님 · dry-run)') : `${fu.outcome} — ${fu.reason}`}`)
    for (const l of fu?.lines ?? []) console.log(`  ${l}`)
    for (const sw of [fu?.sweepBefore ?? null, fu?.sweepAfter ?? null]) for (const l of sw?.lines ?? []) console.log(`     ${l}`)
    const ft = (followupSession as SupplyLlmSession | null)?.tally ?? null
    const t = ft === null ? session.tally : {
      paid: session.tally.paid + ft.paid, blocked: session.tally.blocked + ft.blocked,
      reservedUsd: session.tally.reservedUsd + ft.reservedUsd, settledUsd: session.tally.settledUsd + ft.settledUsd,
      usageUnknown: session.tally.usageUnknown + ft.usageUnknown, settleHeld: session.tally.settleHeld + ft.settleHeld,
    }
    console.log(`  비용  유료 ${t.paid}회(첫 댓글 ${session.tally.paid} · 추가 ${ft?.paid ?? 0}) · 막힘 ${t.blocked}회 · 예약 $${t.reservedUsd.toFixed(6)} · 정산 $${t.settledUsd.toFixed(6)}`
      + `${t.usageUnknown > 0 ? ` · 🔴 사용량 미상 ${t.usageUnknown}` : ''}${t.settleHeld > 0 ? ` · 🔴 정산 보류 ${t.settleHeld}` : ''}`)
    // 🔴 한 줄 요약 — launchd 로그를 grep 하는 자리
    console.log(`COMMENT_LOOP pass=${pass} outcome=${report.outcome} targets=${report.targets} providerCalls=${report.providerCalls}`
      + ` enqueued=${report.enqueued} attemptExcluded=${report.attemptExcluded} attemptWarnings=${report.attemptWarnings.length} | ${sweepLine('sweep①', report.sweepBefore)} | ${sweepLine('sweep②', report.sweepAfter)}`)
    // 🔴 회차 DB 읽기 크기 — 전송량 2차(2026-12-22)가 「작동했는가」를 다음 날 이 줄로 잰다
    console.log(`${runnerReadLineOf(reads)}\n`)
    const errors = (report.sweepBefore?.errors ?? 0) + (report.sweepAfter?.errors ?? 0)
      + (fu?.sweepBefore?.errors ?? 0) + (fu?.sweepAfter?.errors ?? 0)
    return errors > 0 || t.settleHeld > 0 ? 2 : 0
  } catch (e) {
    console.error(`🔴 회차 예외 — ${e instanceof Error ? e.name : 'unknown'}`)
    return 1
  }
}

process.exit(await main())
