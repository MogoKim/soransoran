#!/usr/bin/env tsx
/**
 * 무인 댓글 루프 **순수 검사** — 🔴 DB 0 · 네트워크 0(fetch 는 가짜) · 운영 장부·env 0
 *
 *   ① 무인 레인 규칙(`judgeAutoLane`) — 대화 마감 8시간(재는 60분은 막지 않는다) · 글당 1건 · 자기 글 · 실사용자 3건 · 단계·주체·상태
 *   ② 생성 전 대상 필터 · 글당 첫 대상만
 *   ③ 예산 env — 기본 $0.20 · 코드 천장 $0.90(env 는 낮추기만) · 잘못 쓴 값은 보류
 *   ④ 🔴 실제 장부 세션(댓글 전용 디렉터리)이 하루 상한에서 **요청 전에** 막는다 — 생성 fetch 0
 *   ⑤ 댓글 1건의 실제 비용 계산(가격표 정본 · 운영 장부 실측 토큰)
 *   ⑥ 오케스트레이터 — 단계·모델이 아니면 provider 0 · write 0 · 관문 정본 그대로
 *   ⑦ schedule 템플릿 · 배포 quiesce 목록
 *   ⑨ 첫 댓글 재시도 — 같은 글 첫 댓글 window(대화 마감 8시간) 안에서 post×Persona×role 을 다시 보내지 않는다(2026-11-01 D20 재현)
 *
 *   npm run persona:comment-loop-check
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'

import {
  AUTO_COMMENT_THINKING_LEVEL, AUTO_FIRST_COMMENT_WINDOW_MINUTES, AUTO_PERSONA_COMMENTS_PER_POST_MAX, COMMENT_LOOP_BUDGET_ENV,
  COMMENT_DAILY_USD_CAP, COMMENT_DAILY_USD_NOTICE, commentDailyCapOf, commentSpendNoticeOf, commentLoopLimitsFromEnv, firstPerPost, isAutoLaneCandidatePost,
  judgeAutoLane, type AutoLaneFacts,
  firstCommentDelayMs, firstCommentWaitMs, FIRST_COMMENT_DELAY_MIN_MS, FIRST_COMMENT_DELAY_MAX_MS, AUTO_FIRST_COMMENT_WINDOW_MS,
  COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT,
} from '../src/lib/persona-comment-auto-lane'
import { costOf, reserveOf } from '../src/lib/llm-pricing'
import { ledgerDateOf, type LedgerEntry } from '../src/lib/llm-ledger'
import { appendLedgerLine, defaultLedgerDir, ledgerPathOf } from './lib/llm-ledger-store.mjs'
import { SupplyLlmSession, LEDGER_BLOCKED } from './lib/supply-llm-call.mjs'
import { THINKING_LEVEL_UNSUPPORTED, callProvider } from './lib/voice-m3-provider.mjs'
import {
  GEMINI_THINKING_LEVELS, thinkingLevelVerdict, type SupportedThinkingLevel,
} from '../src/lib/provider-thinking-contract'
import { MAX_OUTPUT_TOKENS } from './lib/persona-prompt'
import {
  commentLoopLedgerDir, makeCanonGate, runCommentLoop, generationGateOf, COMMENT_LOOP_LOCK_FILE, type CommentGenerate,
  autoLaneTargetSource, retryPostIdsOf, outcomeLineOf,
} from './lib/persona-comment-loop.mjs'
import { followupOutcomeLineOf } from './lib/persona-comment-followup-run.mjs'
import { checkCommentCandidate, nameMixNoteOf } from './lib/persona-comment-candidate.mjs'
import { materializeTargets, type SourcePersona, type SourcePost } from './lib/persona-comment-targets'
import { legacyRepeatBand } from './lib/persona-voice-legacy-oracle.mjs'
import { COMMENT_REACTION_ROLES } from '../src/lib/persona-reaction-roles'
import { dedupKeyOf } from '../src/lib/persona-comment-queue'
import { GATE_CODES, gateBlockNoteOf } from '../src/lib/persona-comment-gate-report'
import { BRAND_BANNED_WORDS } from '../src/lib/content-guard'
import {
  ATTEMPT_JOURNAL_CORRUPT_FILE, ATTEMPT_JOURNAL_FILE, ATTEMPT_JOURNAL_PREVIOUS_CORRUPT_FILE, createAttemptStore,
  type AttemptFsOps, type AttemptStore,
} from './lib/persona-comment-attempt-store.mjs'
import {
  BLOCKED_POST_DEFER_MS, FIRST_COMMENT_ATTEMPT_LANE, blockedPostDeferrals, failedAttemptCounts, parseAttemptJournal, previouslyBlockedPostIds, serializeAttemptJournal,
  type AttemptEntry,
} from '../src/lib/persona-comment-attempt-policy'
import { COMMENT_RUNNER_MAX_GAP_MINUTES as RUNNER_GAP_MINUTES } from './lib/persona-comment-runner-template'
import { THREAD_DEADLINE_MS } from '../src/lib/persona-thread-target'
import { kstHourOf, unitOf } from '../src/lib/persona-thread-plan'
import { presenceOf, presenceParamsOf, presenceRankKey } from '../src/lib/persona-presence'
import { PLANNER_SLOTS_PER_POST } from '../src/lib/persona-comment-planner'
import { PERSONA_COMMENTS_PER_POST_MAX } from '../src/lib/persona-target-rules'
import { lockfUsable, shouldRunFollowUp, MAX_FOLLOW_UPS, LOCKF_PATH, LEASE_INNER_ENV, LEASE_FD_ENV, FOLLOW_UP_FILE } from './lib/runner-lease.mjs'
import { spawn } from 'node:child_process'
import type { TargetSource, GateContext } from './lib/persona-comment-targets'
import type { CommentInput } from '../src/lib/persona-comment-input'
import {
  COMMENT_RUNNER_LABEL, COMMENT_RUNNER_SCRIPT, COMMENT_RUNNER_SLOTS, FIRST_COMMENT_MAX_MINUTES,
  FIRST_COMMENT_ATTEMPTS, COMMENT_RUNNER_MAX_GAP_MINUTES,
  renderCommentRunnerPlist,
} from './lib/persona-comment-runner-template'
import { DEPLOY_QUIESCE_JOBS } from './lib/runtime-quiesce-jobs'
import { auditLedgerDir } from './lib/auto-ready-semantic-provider.mjs'
import { RUNTIME_STAGES } from '../src/lib/scale-profile'
import { decisionStageEnv } from '../src/lib/scale-runtime'
import { followupStageOf } from '../src/lib/persona-comment-followup'
import { kstDateString } from '../src/lib/release-canary'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else {
    fail += 1
    console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

console.log('\n══ 무인 댓글 루프 순수 검사 (🔴 DB 0 · 네트워크 0 · 운영 장부 0) ══\n')

// ─────────────────────────────────────────────────────────
console.log('① 무인 레인 규칙 — 트랜잭션 안에서 부르는 그 함수')
// ─────────────────────────────────────────────────────────
const NOW = Date.parse('2026-09-28T03:00:00.000Z')
const base: AutoLaneFacts = {
  stage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING', nowMs: NOW,
  postPublishedAtMs: NOW - 10 * 60_000, personaCommentsOnPost: 0,
  postAuthorPersonaId: 'persona-author', candidatePersonaId: 'persona-commenter',
}
const lane = (o: Partial<AutoLaneFacts>) => judgeAutoLane({ ...base, ...o })
{
  check('🟢 새 글(10분) · 댓글 0 · 다른 Persona → 통과', lane({}).ok)
  check('🟢 61분 → 통과 (재는 60분은 막지 않는다 · 2026-12-10)', lane({ postPublishedAtMs: NOW - 61 * 60_000 }).ok)
  check('🟢 경계 — 정확히 대화 마감 8시간이면 통과', lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS }).ok)
  check('🔴 8시간 1초 → 막힌다', !lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS - 1_000 }).ok)
  check('🔴 8시간 1분 → 막히고 사유가 대화 마감을 말한다', (() => {
    const v = lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS - 60_000 })
    return !v.ok && v.blockers.some((b) => b.includes('대화 마감 8시간'))
  })())
  check('🔴 공개 시각이 미래 → 막힌다', !lane({ postPublishedAtMs: NOW + 60_000 }).ok)
  check('🔴 공개 시각 모름 → 막힌다(fail-closed)', !lane({ postPublishedAtMs: null }).ok)
  check('🔴 글당 1건 — 이미 Persona 댓글 1건 → 막힌다', !lane({ personaCommentsOnPost: 1 }).ok)
  check('🔴 Persona 댓글 수 모름 → 막힌다', !lane({ personaCommentsOnPost: null }).ok)
  check('🔴 자기 글 → 막힌다', !lane({ postAuthorPersonaId: 'persona-commenter' }).ok)
  check('🟢 사람이 쓴 글(작성 Persona 없음) → 통과', lane({ postAuthorPersonaId: null }).ok)
  check('🔴 작성 Persona 를 못 읽음 → 막힌다', !lane({ postAuthorPersonaId: undefined }).ok)
  check('🔴 bootstrap-review 단계 → 무인 발행 없음', !lane({ stage: 'bootstrap-review' }).ok)
  check('🔴 organic 단계 → 이 레인이 아니다', !lane({ stage: 'organic' }).ok)
  check('🔴 shadow 단계 → 막힌다', !lane({ stage: 'shadow' }).ok)
  check('🔴 사람이 누른 발행(manual-admin)은 무인 레인이 아니다', !lane({ actor: 'manual-admin' }).ok)
  check('🔴 APPROVED 행은 무인 레인으로 내지 않는다(PENDING 만)', !lane({ queueStatus: 'APPROVED' }).ok)
  check('🔴 EXPIRED 행 → 막힌다', !lane({ queueStatus: 'EXPIRED' }).ok)
  check('🔴 막힐 때 사유를 전부 모은다', lane({ personaCommentsOnPost: 1, postAuthorPersonaId: 'persona-commenter' }).blockers.length === 2)
  check('🔴 정본 수 — 60분 · 글당 1건', AUTO_FIRST_COMMENT_WINDOW_MINUTES === 60 && AUTO_PERSONA_COMMENTS_PER_POST_MAX === 1)
  check('🔴 짧은 댓글 생성은 gemini-3.7-flash 가 받는 가장 낮은 thinking(low) — minimal 은 HTTP_400 이다',
    AUTO_COMMENT_THINKING_LEVEL === GEMINI_THINKING_LEVELS['gemini-3.7-flash'][0]
    && thinkingLevelVerdict('gemini-3.7-flash', AUTO_COMMENT_THINKING_LEVEL).ok)
  const runnerSource = readFileSync('scripts/persona-comment-loop.mts', 'utf-8')
  check('🔴 운영 runner가 정본 thinking 값을 provider 요청에 전달한다',
    /thinkingLevel:\s*AUTO_COMMENT_THINKING_LEVEL/.test(runnerSource))
  check('🔴 schedule 템플릿의 시한이 레인 정본과 같은 값이다', FIRST_COMMENT_MAX_MINUTES === AUTO_FIRST_COMMENT_WINDOW_MINUTES)
}

// ─────────────────────────────────────────────────────────
console.log('\n② 생성 전 대상 필터 · 글당 첫 대상만')
// ─────────────────────────────────────────────────────────
{
  const p = (o: Partial<Parameters<typeof isAutoLaneCandidatePost>[0]>) =>
    isAutoLaneCandidatePost({ id: 'x', publishedAtMs: NOW - 10 * 60_000, personaComments: 0, hasOpenQueue: false, ...o }, NOW)
  check('🟢 10분 된 새 글 → 대상', p({}))
  // 🔴 첫 댓글은 글을 읽을 시간이 지난 뒤에 — 글마다 3~9분 · 글 id 로 정해진다
  const ids = Array.from({ length: 200 }, (_, i) => `cmw${(i * 7919).toString(36)}post${i}`)
  const delays = ids.map(firstCommentDelayMs)
  check('🔴 읽는 시간은 모든 글에서 3분 이상 9분 이하다',
    delays.every((d) => d >= FIRST_COMMENT_DELAY_MIN_MS && d <= FIRST_COMMENT_DELAY_MAX_MS))
  check('🔴 같은 글은 언제 물어도 같은 값이다(난수가 아니다)', ids.every((id, i) => firstCommentDelayMs(id) === delays[i]))
  check('🔴 글마다 흩어진다 — 200편이 분 단위 7칸에 고루 놓인다',
    new Set(delays.map((d) => Math.floor(d / 60_000))).size >= 6 && new Set(delays).size > 150)
  check('🔴 방금(2분 전) 올라온 글 → 아직 대상 아님', !p({ publishedAtMs: NOW - 2 * 60_000 }))
  check('🔴 읽는 시간이 정확히 지난 순간 → 대상', ids.slice(0, 20).every((id) =>
    !isAutoLaneCandidatePost({ id, publishedAtMs: NOW - firstCommentDelayMs(id) + 1, personaComments: 0, hasOpenQueue: false }, NOW)
    && isAutoLaneCandidatePost({ id, publishedAtMs: NOW - firstCommentDelayMs(id), personaComments: 0, hasOpenQueue: false }, NOW)))
  const fresh = { id: 'fresh', publishedAtMs: NOW - 60_000, personaComments: 0, hasOpenQueue: false }
  check('🔴 기다릴 시간 = 가장 먼저 열리는 글까지 남은 시간',
    firstCommentWaitMs([fresh, { ...fresh, id: 'older', publishedAtMs: NOW - 20 * 60_000 }], NOW) === firstCommentDelayMs('fresh') - 60_000)
  check('🔴 기다릴 글이 없으면 0 — 이미 댓글이 있거나 · 열린 후보가 있거나 · 읽는 시간이 지난 글',
    firstCommentWaitMs([{ ...fresh, personaComments: 1 }, { ...fresh, hasOpenQueue: true }, { ...fresh, publishedAtMs: NOW - 30 * 60_000 }, { ...fresh, publishedAtMs: null }], NOW) === 0)
  check('🔴 기다림은 9분을 넘지 않는다', firstCommentWaitMs([{ ...fresh, publishedAtMs: NOW }], NOW) <= FIRST_COMMENT_DELAY_MAX_MS)
  check('🔴 읽는 시간 상한 뒤에도 재는 60분 안에 50분이 남는다 — 정기 회차(10분 간격) 네 번 이상',
    AUTO_FIRST_COMMENT_WINDOW_MS - FIRST_COMMENT_DELAY_MAX_MS >= 50 * 60_000)
  check('🟢 61분 · 첫 댓글 0 → 대상(대화 마감 안 · 2026-12-10)', p({ publishedAtMs: NOW - 61 * 60_000 }))
  check('🟢 7시간 59분 · 첫 댓글 0 → 대상', p({ publishedAtMs: NOW - THREAD_DEADLINE_MS + 60_000 }))
  check('🔴 8시간 1분 → 대상 아님(돈을 쓰지 않는다)', !p({ publishedAtMs: NOW - THREAD_DEADLINE_MS - 60_000 }))
  check('🔴 Persona 댓글이 이미 있으면 대상 아님', !p({ personaComments: 1 }))
  check('🔴 열린 후보가 있으면 대상 아님(sweep 이 먼저 낸다)', !p({ hasOpenQueue: true }))
  check('🔴 공개 시각 모름 → 대상 아님', !p({ publishedAtMs: null }))
  const picked = firstPerPost([{ p: 'a', n: 1 }, { p: 'a', n: 2 }, { p: 'b', n: 3 }], (x) => x.p)
  check('🔴 글당 첫 대상 하나만 남긴다', picked.length === 2 && picked[0]!.n === 1 && picked[1]!.n === 3)
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 예산 env — 기본값 · 그날 단계 천장 · 잘못 쓴 값')
// ─────────────────────────────────────────────────────────
{
  const daily = (raw: string) => ({ [COMMENT_LOOP_BUDGET_ENV.dailyUsd]: raw })
  const d = commentLoopLimitsFromEnv({}, null)
  check('🟢 env 가 없으면 기본값 — 하루 $0.20 · 회차 10 · 여유 1.5',
    d.limits.dailyUsd === 0.2 && d.limits.runRequestCap === 10 && d.limits.headroomMultiplier === 1.5)
  check('🔴 반례⑦ 첫 댓글 회차 상한 기본값 10 = 한 글 후보 한 벌 + 같은 회차 재시도 한 벌(2 × PLANNER_SLOTS_PER_POST)',
    d.limits.runRequestCap === 2 * PLANNER_SLOTS_PER_POST, `${d.limits.runRequestCap}`)
  check('🟢 기본값은 그날 단계로 올라가지 않는다 — D50 날도 env 가 없으면 기본값', commentLoopLimitsFromEnv({}, 'd50').limits.dailyUsd === d.limits.dailyUsd)
  // 🔴 천장 값은 상수에서 읽는다(값 고정은 stage-scheduler-check 의 비용 상한 정본 한 줄) — 여기는 단계 → 칸의 갈림만 본다
  check('🔴 🔴 **그날 단계 천장 — d50 만 d50 칸 · d1~d30 과 모름(null)은 base 칸 · null 을 내지 않는다**',
    commentDailyCapOf('d50') === COMMENT_DAILY_USD_CAP.d50
    && [...RUNTIME_STAGES.filter((s) => s !== 'd50'), null].every((s) => commentDailyCapOf(s) === COMMENT_DAILY_USD_CAP.base)
    && COMMENT_DAILY_USD_CAP.d50 > COMMENT_DAILY_USD_CAP.base)
  check('🔴 단계는 기본값 없는 필수 인자다(부르는 곳마다 그날 단계를 넘긴다)', commentLoopLimitsFromEnv.length === 2)
  /**
   * 🔴 **돈 두 선** (2026-12-10 · 하루 500 삭제 뒤 유일한 하루 브레이크) — 막는 선 d50 $2.50 · 알림 선 $1.80(막지 않음).
   *    정상 날 실측 최대 $1.232(12-08) < 알림 선 < 막는 선. 알림은 넘은 날 한 줄만 — 모르면 줄 없음.
   */
  check('🔴 돈 선 — 정상 날 최대 $1.232 < 알림 선 $1.80 < d50 막는 선 $2.50',
    COMMENT_DAILY_USD_CAP.d50 === 2.5 && COMMENT_DAILY_USD_NOTICE === 1.8
    && 1.232 < COMMENT_DAILY_USD_NOTICE && COMMENT_DAILY_USD_NOTICE < COMMENT_DAILY_USD_CAP.d50)
  check('🔴 알림 줄 — $1.79 · 모름 · NaN 은 줄 없음 · $1.80 · $2.50 은 「막지 않음」 한 줄',
    commentSpendNoticeOf(1.79) === null && commentSpendNoticeOf(null) === null && commentSpendNoticeOf(Number.NaN) === null
    && (commentSpendNoticeOf(1.8) ?? '').includes('막지 않음') && (commentSpendNoticeOf(2.5) ?? '').includes('$2.50'))
  for (const s of [...RUNTIME_STAGES, null]) {
    const v = commentLoopLimitsFromEnv(daily('3.0'), s).limits.dailyUsd
    check(`🔴 env $3.00 · 단계 ${s ?? '모름'} → ${s === 'd50' ? 'd50' : 'base'} 칸으로 내린다`,
      v === (s === 'd50' ? COMMENT_DAILY_USD_CAP.d50 : COMMENT_DAILY_USD_CAP.base), String(v))
  }
  const atCap = commentLoopLimitsFromEnv(daily(String(COMMENT_DAILY_USD_CAP.base)), 'd30')
  check('🟢 env = base 천장이면 그대로 읽는다', atCap.limits.dailyUsd === COMMENT_DAILY_USD_CAP.base)
  for (const s of ['d50', 'd30', null] as const) {
    const prev = commentLoopLimitsFromEnv(daily('0.5'), s)
    check(`🟢 env $0.50 · 단계 ${s ?? '모름'} → $0.50 그대로 — 천장을 올려도 운영값은 env 를 바꿀 때까지 그대로다`, prev.limits.dailyUsd === 0.5)
  }
  const mid = (COMMENT_DAILY_USD_CAP.base + COMMENT_DAILY_USD_CAP.d50) / 2
  check('🔴 env 가 두 칸 사이면 — D50 날은 env 그대로(낮추기만) · D30 날은 base 로 내린다 = min(env, 그날 천장)',
    commentLoopLimitsFromEnv(daily(String(mid)), 'd50').limits.dailyUsd === mid
    && commentLoopLimitsFromEnv(daily(String(mid)), 'd30').limits.dailyUsd === COMMENT_DAILY_USD_CAP.base)
  const hi = commentLoopLimitsFromEnv(daily('5'), null)
  check('🔴 🔴 **env 가 $5 여도 그날 단계 천장(모름 → base)으로 내린다**', hi.limits.dailyUsd === COMMENT_DAILY_USD_CAP.base)
  const lo = commentLoopLimitsFromEnv(daily('0.05'), 'd50')
  check('🟢 낮추는 것은 된다 — $0.05', lo.limits.dailyUsd === 0.05)
  for (const s of ['d50', null] as const) {
    const bad = commentLoopLimitsFromEnv(daily('0.2O'), s)
    check(`🔴 오타는 기본값이 아니라 보류다(null) — 단계 ${s ?? '모름'}에서도 천장으로 덮지 않는다`, bad.limits.dailyUsd === null)
  }
  check('🔴 회차 상한 2.5 → 보류', commentLoopLimitsFromEnv({ [COMMENT_LOOP_BUDGET_ENV.runRequestCap]: '2.5' }, null).limits.runRequestCap === null)
  check('🔴 여유 배수 0.5 → 보류(1 미만은 예약이 추정 오차를 못 덮는다)',
    commentLoopLimitsFromEnv({ [COMMENT_LOOP_BUDGET_ENV.headroomMultiplier]: '0.5' }, null).limits.headroomMultiplier === null)

  /**
   * 🔴 **러너의 그날 단계 = 추가 댓글과 같은 판독**(`followupStageOf(decisionStageEnv(env), now)`).
   *    오늘 표식 · 그날 결정 전의 어제 표식만 단계를 낸다. 표식 없음 · 깨짐 · 이틀 낡음은 모름 → base(유료 생성을 닫지 않는다).
   */
  const at = new Date(NOW)
  const today = kstDateString(at)
  const yesterday = kstDateString(new Date(NOW - 864e5))
  const twoDaysAgo = kstDateString(new Date(NOW - 2 * 864e5))
  const runnerEnv = (mark: string | undefined, release: string) => ({
    ...daily('3.0'), SORAN_RELEASE_STAGE: release, SORAN_CAPACITY_STAGE: release,
    ...(mark === undefined ? {} : { SORAN_STAGE_DECISION_DATE: mark }),
  })
  const runnerCap = (env: Record<string, string>): number | null =>
    commentLoopLimitsFromEnv(env, followupStageOf(decisionStageEnv(env), at).stage).limits.dailyUsd
  const cases: [string, Record<string, string>, number][] = [
    ['오늘 결정 d50', runnerEnv(today, 'd50'), COMMENT_DAILY_USD_CAP.d50],
    ['그날 결정 전 · 어제 표식 d50', runnerEnv(yesterday, 'd50'), COMMENT_DAILY_USD_CAP.d50],
    ['오늘 결정 d30', runnerEnv(today, 'd30'), COMMENT_DAILY_USD_CAP.base],
    ['표식 없음(consumer 미경유) · 칸은 d50', runnerEnv(undefined, 'd50'), COMMENT_DAILY_USD_CAP.base],
    ['깨진 표식 · 칸은 d50', runnerEnv('today', 'd50'), COMMENT_DAILY_USD_CAP.base],
    ['이틀 낡은 표식 d50', runnerEnv(twoDaysAgo, 'd50'), COMMENT_DAILY_USD_CAP.base],
  ]
  for (const [name, env, want] of cases) {
    const got = runnerCap(env)
    check(`🔴 러너 그날 단계 — ${name} → ${want === COMMENT_DAILY_USD_CAP.d50 ? 'd50' : 'base'} 칸 · null 아님`, got === want, String(got))
  }
  const runnerSource = readFileSync('scripts/persona-comment-loop.mts', 'utf-8')
  check('🔴 연결: 러너가 그날 단계를 한 번 읽어 세션 상한과 장부 관문에 같은 값을 넘긴다',
    /const day = followupStageOf\(decisionStageEnv\(process\.env\), now\)/.test(runnerSource)
    && /commentLoopLimitsFromEnv\(process\.env, day\.stage\)/.test(runnerSource)
    && /readCostSignals\(now, day\.stage, process\.env/.test(runnerSource)
    && (runnerSource.match(/commentLoopLimitsFromEnv\(/g) ?? []).length === 1
    && (runnerSource.match(/readCostSignals\(/g) ?? []).length === 1)
  check('🔴 env 이름이 공급·감사와 다르다',
    Object.values(COMMENT_LOOP_BUDGET_ENV).every((n) => n.startsWith('SORAN_PERSONA_COMMENT_')))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 🔴 실제 장부 세션 — 하루 상한에서 요청 전에 막는다 (fetch 만 가짜)')
// ─────────────────────────────────────────────────────────
const realFetch = globalThis.fetch
let countCalls = 0
let genCalls = 0
const fakeFetch = (inTokens: number, outTokens: number): typeof globalThis.fetch =>
  (async (url: string | URL | Request) => {
    const u = String(url)
    if (u.includes(':countTokens') || u.includes('/count_tokens')) {
      countCalls += 1
      return new Response(JSON.stringify({ totalTokens: inTokens }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    genCalls += 1
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"text":"시험 댓글"}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: inTokens, candidatesTokenCount: outTokens, thoughtsTokenCount: 0, totalTokenCount: inTokens + outTokens },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
{
  check('🔴 댓글 전용 장부 디렉터리 — 공급·감사 장부와 다르다',
    commentLoopLedgerDir('/h') !== defaultLedgerDir() && commentLoopLedgerDir('/h') !== auditLedgerDir('/h')
    && commentLoopLedgerDir('/h').endsWith('persona-comment-ledger'))
  const day = new Date('2026-09-28T03:00:00.000Z')
  const seedSpent = (dir: string, usd: number): void => {
    const e: LedgerEntry = {
      runId: 'earlier', stage: 'commentGen', attemptId: `seed-${usd}`, requestNo: 0, provider: 'google',
      apiModelId: 'gemini-3.7-flash', model: 'gemini-3.7-flash', status: 'settled', blockCode: null,
      countedInputTokens: 1805, maxOutputTokens: 800, reservedUsd: usd, inputTokens: 1805, outputTokens: 231,
      cacheWriteTokens: 0, cacheReadTokens: 0, usageKeys: [], settledUsd: usd, pricingVersion: 'x',
      startedAt: day.toISOString(), endedAt: day.toISOString(), errorCode: null,
    }
    appendLedgerLine(ledgerPathOf(dir, ledgerDateOf(day)), e)
  }
  const callOnce = async (spent: number) => {
    countCalls = 0; genCalls = 0
    const dir = mkdtempSync(join(tmpdir(), 'soran-comment-loop-ledger-'))
    if (spent > 0) seedSpent(dir, spent)
    const session = new SupplyLlmSession({ runId: 'loop-check', dir, limits: commentLoopLimitsFromEnv({}, null).limits, now: () => day })
    process.env.GEMINI_API_KEY = 'test-key-not-real'
    globalThis.fetch = fakeFetch(1805, 231)
    try {
      return await session.call({
        stage: 'commentGen', model: 'gemini-3.7-flash', systemPrompt: '시험', userPayload: '시험',
        maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: 5_000,
      })
    } finally { globalThis.fetch = realFetch }
  }
  const fresh = await callOnce(0)
  check('🟢 오늘 0원 → 요청이 나가고 정산된다', fresh.ok && genCalls === 1 && fresh.settledUsd !== null, `${fresh.errorCode ?? ''}`)
  const nearCap = await callOnce(0.198)
  check('🔴 🔴 **오늘 $0.198 썼으면 다음 요청은 보내지 않는다(예약 > 남은 $0.002)**',
    !nearCap.ok && (nearCap.errorCode ?? '').startsWith(`${LEDGER_BLOCKED}:DAILY_EXHAUSTED`) && genCalls === 0,
    `${nearCap.errorCode ?? ''} · gen ${genCalls}`)
  const midCap = await callOnce(0.19)
  check('🟢 $0.19 썼으면 아직 한 건은 된다(예약 ≈ $0.005)', midCap.ok && genCalls === 1, `${midCap.errorCode ?? ''}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n④-b 🔴 thinkingLevel 계약 — 실제 요청 body · 네트워크 전 거부 (2026-10-24 D10 HTTP_400)')
// ─────────────────────────────────────────────────────────
{
  // @ts-expect-error — gemini-3.7-flash 는 minimal 을 받지 않는다. 이 줄이 컴파일되면 계약 타입이 무너진 것이다
  const compileTimeReject: SupportedThinkingLevel<'gemini-3.7-flash'> = 'minimal'
  void compileTimeReject

  const day = new Date('2026-09-28T03:00:00.000Z')
  const bodies: Record<string, unknown>[] = []
  let sent = 0
  const capture = (async (url: string | URL | Request, init?: RequestInit) => {
    sent += 1
    if (String(url).includes(':countTokens')) {
      return new Response(JSON.stringify({ totalTokens: 1805 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"text":"시험 댓글"}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1805, candidatesTokenCount: 231, thoughtsTokenCount: 0, totalTokenCount: 2036 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
  const thinkingOf = (b: Record<string, unknown> | undefined): unknown =>
    ((b?.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig as Record<string, unknown> | undefined)?.thinkingLevel
  const callWith = async (stage: 'commentGen' | 'commentFollowupGen', level: Parameters<typeof thinkingLevelVerdict>[1]) => {
    bodies.length = 0; sent = 0
    const dir = mkdtempSync(join(tmpdir(), 'soran-comment-thinking-'))
    const session = new SupplyLlmSession({ runId: 'thinking-check', dir, limits: commentLoopLimitsFromEnv({}, null).limits, now: () => day })
    process.env.GEMINI_API_KEY = 'test-key-not-real'
    globalThis.fetch = capture
    try {
      const res = await session.call({
        stage, model: 'gemini-3.7-flash', systemPrompt: '시험', userPayload: '시험',
        maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: 5_000, thinkingLevel: level,
      })
      return { res, ledgerFiles: readdirSync(dir).length }
    } finally { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }) }
  }

  // 첫 댓글 · 추가 댓글은 runner 의 같은 makeGenerate → session.call 을 지난다 — 두 단계 모두 같은 body 를 낸다
  for (const stage of ['commentGen', 'commentFollowupGen'] as const) {
    const ok = await callWith(stage, AUTO_COMMENT_THINKING_LEVEL)
    check(`🟢 ${stage} — 실제 Gemini body 의 generationConfig.thinkingConfig.thinkingLevel = low`,
      ok.res.ok && bodies.length === 1 && thinkingOf(bodies[0]) === 'low',
      `${ok.res.errorCode ?? ''} · body ${JSON.stringify(thinkingOf(bodies[0]))}`)
  }
  const bad = await callWith('commentGen', 'minimal')
  check('🔴 gemini-3.7-flash + minimal → 장부·사전 계산·요청 전에 거부(fetch 0 · 장부 파일 0)',
    !bad.res.ok && bad.res.errorCode === THINKING_LEVEL_UNSUPPORTED && sent === 0 && bad.ledgerFiles === 0,
    `${bad.res.errorCode ?? ''} · fetch ${sent} · ledger ${bad.ledgerFiles}`)

  // provider 자체도 같은 계약으로 막는다 — 장부를 지나지 않는 호출부가 있어도 네트워크로 나가지 않는다
  sent = 0
  globalThis.fetch = capture
  try {
    const direct = await callProvider({
      model: 'gemini-3.7-flash', systemPrompt: '시험', userPayload: '시험', maxOutputTokens: 100, timeoutMs: 5_000, thinkingLevel: 'minimal',
    })
    check('🔴 callProvider 직접 호출도 minimal 을 네트워크 전에 거부', !direct.ok && direct.errorCode === THINKING_LEVEL_UNSUPPORTED && sent === 0,
      `${direct.errorCode} · fetch ${sent}`)
  } finally { globalThis.fetch = realFetch }

  // 순수 계약 — 값마다 판정
  check('🟢 low · medium · high 는 받는다', (['low', 'medium', 'high'] as const).every((l) => thinkingLevelVerdict('gemini-3.7-flash', l).ok))
  check('🔴 minimal 은 받지 않는다', !thinkingLevelVerdict('gemini-3.7-flash', 'minimal').ok)
  check('🔴 계약 표에 없는 Gemini 모델에 thinkingLevel → 거부(fail-closed)', !thinkingLevelVerdict('gemini-9-unknown', 'low').ok)
  check('🟢 thinkingLevel 을 싣지 않는 provider(Anthropic)는 판정 대상이 아니다', thinkingLevelVerdict('claude-haiku-4.5', 'minimal').ok)
  check('🟢 thinkingLevel 미지정 → 모델 기본값(판정 통과)', thinkingLevelVerdict('gemini-3.7-flash', undefined).ok)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 댓글 1건의 실제 비용 — 가격표 정본 · 운영 장부 실측 토큰(입력 1805 · 출력 231)')
// ─────────────────────────────────────────────────────────
{
  const settled = costOf({ model: 'gemini-3.7-flash', usage: { inputTokens: 1805, outputTokens: 231, cacheWriteTokens: 0, cacheReadTokens: 0 } })
  const reserve = reserveOf({ model: 'gemini-3.7-flash', countedInputTokens: 1805, maxOutputTokens: MAX_OUTPUT_TOKENS, headroomMultiplier: 1.5 })
  const s = settled.known ? settled.usd : Number.NaN
  const r = reserve.known ? reserve.usd : Number.NaN
  console.log(`     정산 $${s.toFixed(6)} / 건 · 예약 $${r.toFixed(6)} / 건 · 하루 $0.20 → 예약 기준 ${Math.floor(0.2 / r)}건 · 정산 기준 ${Math.floor(0.2 / s)}건`)
  check('🔴 실측 1건 정산 ≈ $0.0022 (운영 장부 2026-09-22 줄과 같다)', Math.abs(s - 0.00222) < 0.00001)
  check('🔴 1건 예약(최악 출력 800tok) ≈ $0.0050', Math.abs(r - 0.00503) < 0.00002)
  check('🔴 하루 $0.20 은 예약 기준으로도 d10(글 10편·10건)을 넉넉히 덮는다', Math.floor(0.2 / r) >= 30)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 오케스트레이터 — 단계·모델 관문 · 관문 정본')
// ─────────────────────────────────────────────────────────
{
  let generated = 0
  const gen: CommentGenerate = async () => { generated += 1; return { ok: true, text: 'x', errorCode: null } }
  const noDb = new Proxy({}, { get: () => { throw new Error('DB 에 닿았다') } }) as PrismaClient
  const noSource = new Proxy({}, { get: () => { throw new Error('대상 source 에 닿았다') } }) as TargetSource
  const canonOk = {
    selection: { status: 'confirmed' as const, winner: 'gemini-3.7-flash' },
    canon: { runId: 'r', artifactSha: { summary: 'a', samples: 'b', key: 'c' }, winner: 'gemini-3.7-flash', decidedBy: 'x', decidedAt: 'y', scoredSamples: 9 },
    detail: 'ok',
  }
  const noStore = new Proxy({}, { get: () => { throw new Error('시도 기억 저장소에 닿았다') } }) as AttemptStore
  const deps = (stage: string | undefined, over: Partial<Parameters<typeof runCommentLoop>[0]> = {}) => ({
    prisma: noDb, now: new Date(NOW), env: { SORAN_PERSONA_COMMENT_STAGE: stage }, live: true,
    source: noSource, canon: canonOk, makeGenerate: () => gen, generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT,
    attemptStore: noStore, ...over,
  })
  for (const stage of [undefined, 'shadow', 'bootstrap-review', 'organic', 'release', 'bootstrap-autoo']) {
    const r = await runCommentLoop(deps(stage))
    check(`🔴 단계 ${stage ?? '(없음)'} → NOT_AUTO_STAGE · DB 0 · provider 0`, r.outcome === 'NOT_AUTO_STAGE' && generated === 0)
  }
  const noCanon = await runCommentLoop(deps('bootstrap-auto', { canon: { selection: { status: 'provisional', winner: null }, canon: null, detail: 'x' } }))
  check('🔴 모델 미확정 → MODEL_NOT_CONFIRMED · DB 0 · provider 0', noCanon.outcome === 'MODEL_NOT_CONFIRMED' && generated === 0)
  const wrongModel = await runCommentLoop(deps('bootstrap-auto', { canon: { ...canonOk, selection: { status: 'confirmed', winner: 'gpt-4o' } } }))
  check('🔴 등록되지 않은 모델 → 막힌다', wrongModel.outcome === 'MODEL_NOT_CONFIRMED')

  // 🔴 관문은 정본 그대로 — 원문 20자 복제는 ① 에서 막힌다
  const input = {
    personaCode: 'P01', reactionRole: 'empathy',
    persona: { code: 'P01', ageBand: '50대', region: null, lifeStage: '갱년기', identity: { menopauseStatus: '중' }, voiceCore: { ending: '요' }, voiceVariations: {}, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] },
    post: { id: 'post-1', title: '요즘 잠이 안 와요', bodyDigest: '새벽 세 시만 되면 눈이 떠져서 다시 잠들기가 너무 어려워요 정말로', boardLabel: 'FREE', existingCommentDigests: [] },
    voice: { source: 'voice-derived', openers: [], endings: ['요'], punctuation: [], sampleCount: 1 },
    memory: { has: false, note: '' }, fingerprint: 'f',
  } as unknown as CommentInput
  const ctx: GateContext = {
    sourceTexts: [input.post.title, input.post.bodyDigest], knownNames: [], personaNames: [],
    priorTexts: [], seedUseCount: 1, adviceForbidden: true, sourceIsCafeOperational: false, sourceContextReason: 'x',
  }
  const gate = makeCanonGate(() => ctx)
  const copied = gate({ input, text: '새벽 세 시만 되면 눈이 떠져서 다시 잠들기가 너무 어려워요 저도요' })
  check('🔴 원문 20자 복제 → ① regenerate (정본 판정 그대로)',
    copied.gates.length === GATE_CODES.length && copied.gates.find((g) => g.gate === '①')?.outcome === 'regenerate')
  const advice = gate({ input, text: '그럴 땐 꼭 병원 가서 검사받으셔야 합니다. 약 드셔야 해요.' })
  check('🔴 단정형 의료 조언 → ⑤ regenerate (완화 없음)', advice.gates.find((g) => g.gate === '⑤')?.outcome === 'regenerate')
  const none = makeCanonGate(() => undefined)({ input, text: '괜찮아요' })
  check('🔴 Gate 입력을 못 찾으면 빈 gates — 적재 계약이 거절한다', none.gates.length === 0)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ schedule 템플릿 · 배포 quiesce')
// ─────────────────────────────────────────────────────────
{
  const xml = renderCommentRunnerPlist({
    runtimeRoot: '/Users/x/Documents/soransoran-runtime', npxPath: '/nvm/bin/npx',
    nodeBinDir: '/nvm/bin', logDir: '/Users/x/Library/Logs/soransoran',
  })
  check('🔴 예약 대상 스크립트가 무인 루프다', COMMENT_RUNNER_SCRIPT === 'scripts/persona-comment-loop.mts' && existsSync(COMMENT_RUNNER_SCRIPT))
  check('🔴 --live 로 부른다', xml.includes('<string>/Users/x/Documents/soransoran-runtime/scripts/persona-comment-loop.mts</string>\n        <string>--live</string>'))
  check('🔴 PATH 앞에 node 디렉터리', xml.includes('<key>PATH</key><string>/nvm/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>'))
  check('🔴 로그가 Documents 밖이다', !/<string>[^<]*\/Documents\/[^<]*\.log<\/string>/.test(xml))
  check('🔴 RunAtLoad false', xml.includes('<key>RunAtLoad</key><false/>'))
  const mins = COMMENT_RUNNER_SLOTS.map((s) => s.hour * 60 + s.minute)
  // 🔴 자정을 넘는 마지막→첫 회차 간격까지 센다(24시간 격자)
  const maxGap = mins.slice(1).reduce((m, x, i) => Math.max(m, x - mins[i]!), mins[0]! + 24 * 60 - mins[mins.length - 1]!)
  check(`🔴 회차 간격 최대 ${maxGap}분 ≤ 첫 댓글 시한 ${FIRST_COMMENT_MAX_MINUTES}분`, maxGap <= FIRST_COMMENT_MAX_MINUTES)
  // 🔴 (2026-09-28) 60분 안에 한 번뿐이면 관문 한 번 막힘이 그 글의 첫 댓글을 통째로 잃는다
  check(`🔴 한 글이 시한 안에 ${FIRST_COMMENT_ATTEMPTS}번 시도를 받는다 — 간격 ${maxGap}분 ≤ ${COMMENT_RUNNER_MAX_GAP_MINUTES}분`,
    maxGap <= COMMENT_RUNNER_MAX_GAP_MINUTES)
  check('🔴 배포 동안 멈출 job 에 댓글 루프가 있다', DEPLOY_QUIESCE_JOBS.includes(COMMENT_RUNNER_LABEL))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 🔴 공통 lease · 겹친 깨움 합치기 · 예산 선검사 (2026-10-11 Batch A4)')
// ─────────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'comment-lease-check-'))
  const LOCKD = join(dir, 'lease')
  mkdirSync(LOCKD)
  const LOG = join(dir, 'passes.log')
  const LOCKP = join(LOCKD, 'probe.kernel-lock')
  /** 🔴 실제 진입 함수(`leaseEntry`)를 그대로 부르는 하네스 — 본체는 시작·끝을 적고 잠깐 잔다 */
  const HARNESS = join(dir, 'harness.mts')
  writeFileSync(HARNESS, [
    "import { appendFileSync } from 'node:fs'",
    "import { fileURLToPath } from 'node:url'",
    `import { leaseEntry } from ${JSON.stringify(join(process.cwd(), 'scripts/lib/runner-lease.mjs'))}`,
    'const [lockDir, logFile, holdMs, lockf] = process.argv.slice(2)',
    "const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))",
    'const code = await leaseEntry({ lockDir: lockDir!, lockFile: "probe.kernel-lock", scriptPath: fileURLToPath(import.meta.url),',
    '  argv: process.argv.slice(2), env: process.env, trigger: "manual", lockf: lockf === "-" ? undefined : lockf, log: () => undefined,',
    '  pass: async (pass) => {',
    '    appendFileSync(logFile!, `start ${process.pid} ${process.ppid} ${pass} ${Date.now()}\\n`)',
    '    await sleep(Number(holdMs))',
    '    appendFileSync(logFile!, `end ${process.pid} ${process.ppid} ${pass} ${Date.now()}\\n`)',
    '    return 0',
    '  } })',
    'process.exit(code)',
  ].join('\n'))
  const childEnv = (): NodeJS.ProcessEnv => {
    const e = { ...process.env }
    delete e[LEASE_INNER_ENV]
    delete e[LEASE_FD_ENV]
    return e
  }
  type Opt = { lockf?: string; env?: NodeJS.ProcessEnv; fd9?: number }
  const run = (holdMs: number, o: Opt = {}) => spawn(process.execPath,
    [...process.execArgv, HARNESS, LOCKD, LOG, String(holdMs), o.lockf ?? '-'], {
      env: o.env ?? childEnv(),
      stdio: o.fd9 === undefined ? 'ignore' : ['ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', o.fd9],
    })
  const exitOf = (c: ReturnType<typeof spawn>): Promise<number | null> => new Promise((r) => {
    if (c.exitCode !== null) r(c.exitCode); else c.on('exit', (code) => r(code))
  })
  type Line = { kind: string; pid: number; ppid: number; pass: number; at: number }
  const lines = (): Line[] => (existsSync(LOG) ? readFileSync(LOG, 'utf-8') : '')
    .split('\n').filter((l) => l !== '').map((l) => { const [kind, pid, ppid, pass, at] = l.split(' '); return { kind: kind!, pid: Number(pid), ppid: Number(ppid), pass: Number(pass), at: Number(at) } })
  const starts = (): Line[] => lines().filter((l) => l.kind === 'start')
  const waitFor = async (pred: () => boolean, ms = 20_000): Promise<boolean> => {
    const until = Date.now() + ms
    while (Date.now() < until) { if (pred()) return true; await new Promise((r) => setTimeout(r, 50)) }
    return pred()
  }
  /** 🔴 동시에 돈 본체 수의 최대 — start/end 구간 겹침으로 센다. 끝나지 않은 본체는 끝까지 열린 것으로 본다 */
  const maxConcurrent = (): number => {
    const ev = lines().map((l) => ({ at: l.at, d: l.kind === 'start' ? 1 : -1 })).sort((x, y) => x.at - y.at || x.d - y.d)
    let cur = 0; let max = 0
    for (const e of ev) { cur += e.d; max = Math.max(max, cur) }
    return max
  }
  /** 🔴 테스트가 직접 받은 PID 만 죽인다 — 이름으로 찾지 않는다 */
  const killOwn = (pid: number | undefined): boolean => {
    if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return false
    try { process.kill(pid, 'SIGKILL'); return true } catch { return false }
  }
  const REAL = process.platform === 'darwin' && lockfUsable(LOCKF_PATH)
  const skip = (name: string): void => console.log(`  ⏭️  SKIP(macOS + /usr/bin/lockf 전용 · PASS 로 세지 않는다) ${name}`)
  const REAL_CASES = [
    '옛 lockf 부모 구조의 겹침 재현(전)', 'holder 1 + contender 3 · follow-up 1 · 최대 동시 1', '상한 뒤 깨움은 남는다',
    '바깥(부모) 강제 종료 뒤 contender — 겹침 0(후)', '별도 lockf 부모 없음', '본체 SIGKILL → 파일 삭제 없이 즉시 재획득',
    '남은 잠금 파일 + 커널 holder 없음 → 획득', 'holder 가 도는 동안 같은 파일 fd 위조 → 거절', 'holder 가 도는 동안 다른 파일 fd 위조 → 거절',
  ]
  try {
    // ── Linux 에서도 도는 것: fail-closed · 위조 거부 ──
    const missing = await exitOf(run(0, { lockf: join(dir, 'no-such-lockf') }))
    const noexec = join(dir, 'not-exec'); writeFileSync(noexec, '#!/bin/sh\n', { mode: 0o600 })
    const cannot = await exitOf(run(0, { lockf: noexec }))
    check('🔴 🔴 반례 lockf 없음 · 실행 불가 → exit 1 · 본체 0(provider 0 · DB 0)', missing === 1 && cannot === 1 && starts().length === 0, `${missing} ${cannot}`)
    const forgedNoFd = await exitOf(run(0, { env: { ...childEnv(), [LEASE_INNER_ENV]: LOCKP, [LEASE_FD_ENV]: '9' } }))
    check('🔴 🔴 반례 표식 env 만 위조 · fd 없음 → 증명 실패(exit 1) · 본체 0', forgedNoFd === 1 && starts().length === 0, String(forgedNoFd))
    writeFileSync(LOCKP, '')
    const otherFile = join(dir, 'other.file'); writeFileSync(otherFile, '')
    const ofd = openSync(otherFile, 'a')
    const forgedOther = await exitOf(run(0, { env: { ...childEnv(), [LEASE_INNER_ENV]: LOCKP, [LEASE_FD_ENV]: '9' }, fd9: ofd }))
    closeSync(ofd)
    check('🔴 🔴 반례 fd 9 가 다른 파일 → 증명 실패(exit 1) · 본체 0', forgedOther === 1 && starts().length === 0, String(forgedOther))

    if (!REAL) { for (const c of REAL_CASES) skip(c) } else {
      check('🔴 /usr/bin/lockf 가 있고 실행할 수 있다(이 기계 · macOS)', true)
      // ── 전: 옛 `lockf <파일> <명령>` 구조 — lockf 부모만 죽이면 잠금이 풀려 두 본체가 겹친다 ──
      const SLEEPER = join(dir, 'sleeper.mjs')
      writeFileSync(SLEEPER, [
        "import { appendFileSync } from 'node:fs'",
        'const [log, ms] = process.argv.slice(2)',
        'appendFileSync(log, `start ${process.pid} ${process.ppid} 0 ${Date.now()}\\n`)',
        'setTimeout(() => { appendFileSync(log, `end ${process.pid} ${process.ppid} 0 ${Date.now()}\\n`) }, Number(ms))',
      ].join('\n'))
      const OLDL = join(dir, 'old.lock')
      const oldA = spawn(LOCKF_PATH, ['-k', '-t', '0', OLDL, process.execPath, SLEEPER, LOG, '2500'], { stdio: 'ignore' })
      await waitFor(() => starts().length === 1)
      killOwn(oldA.pid)
      await exitOf(oldA)
      const oldB = spawn(LOCKF_PATH, ['-k', '-t', '0', OLDL, process.execPath, SLEEPER, LOG, '200'], { stdio: 'ignore' })
      const oldBExit = await exitOf(oldB)
      await waitFor(() => lines().filter((l) => l.kind === 'end').length === 2, 10_000)
      check('🔴 🔴 (전) 옛 lockf 부모 구조 — lockf 만 죽이면 새 실행이 즉시 잠금을 얻어 본체 2개가 겹친다(P0 재현)',
        oldBExit === 0 && starts().length === 2 && maxConcurrent() === 2, `exit ${oldBExit} · 동시 ${maxConcurrent()}`)
      writeFileSync(LOG, '')

      // ── 후: holder 1 + contender 3 ──
      const holder = run(2_500)
      const holderExit = exitOf(holder)
      check('holder 가 본체에 들어갔다', await waitFor(() => starts().length >= 1))
      const contenders = [run(0), run(0), run(0)]
      const cExits = await Promise.all(contenders.map(exitOf))
      check('🔴 🔴 반례 holder 1 + 동시 contender 3 → 셋 다 본체에 들어가지 않고 0 으로 물러난다',
        cExits.every((c) => c === 0) && starts().length === 1, JSON.stringify(cExits))
      check('🔴 🔴 반례 진 깨움 셋 → follow-up 표식 정확히 1개', readdirSync(LOCKD).filter((f) => f === FOLLOW_UP_FILE).length === 1)
      const h0 = starts()[0]
      check('🔴 🔴 별도의 lockf 부모 없음 — 본체의 부모는 테스트가 띄운 바깥 Node 자신이다(wrapper 는 exec 로 사라졌다)',
        h0 !== undefined && h0.ppid === holder.pid, `${h0?.ppid} vs ${holder.pid}`)
      await waitFor(() => starts().some((l) => l.pass === 1))
      const late = await exitOf(run(0))
      const hc = await holderExit
      const passes = starts()
      check('🔴 🔴 반례 follow-up 은 최대 1회 — holder 가 같은 프로세스로 pass 0 · 1 만 돌았다',
        hc === 0 && passes.length === 2 && passes.every((p) => p.pid === passes[0]!.pid) && passes.map((p) => p.pass).join(',') === '0,1',
        JSON.stringify(passes.map((p) => p.pass)))
      check('🔴 🔴 반례 상한 뒤 생긴 깨움 — 더 돌지 않고 표식은 남는다(다음 holder 가 받는다)', late === 0 && existsSync(join(LOCKD, FOLLOW_UP_FILE)))
      check('🔴 🔴 subprocess 실측 — 본체 동시 실행 최대 1', maxConcurrent() === 1, String(maxConcurrent()))
      rmSync(join(LOCKD, FOLLOW_UP_FILE), { force: true })

      // ── 후: 바깥(부모) 을 죽여도 본체가 잠금을 쥔다 → contender 는 못 들어간다 ──
      writeFileSync(LOG, '')
      const keep = run(3_000)
      const keepExit = exitOf(keep)
      await waitFor(() => starts().length === 1)
      killOwn(keep.pid)
      await keepExit
      const afterParentKill = await exitOf(run(0))
      // 🔴 contender 가 남긴 깨움을 바로 치운다 — 남기면 그 본체가 follow-up 회차를 더 돌아 다음 시나리오와 섞인다
      rmSync(join(LOCKD, FOLLOW_UP_FILE), { force: true })
      check('🔴 🔴 (후) 바깥 Node 를 SIGKILL 해도 본체가 커널 잠금을 쥔다 — contender 본체 0 · 겹침 0',
        afterParentKill === 0 && starts().length === 1, `${afterParentKill} ${starts().length}`)
      const orphanBody = starts()[0]
      await waitFor(() => lines().some((l) => l.kind === 'end'), 10_000)
      await new Promise((r) => setTimeout(r, 500))
      check('(후) 그 본체는 자기 회차를 끝까지 혼자 돌았다 · follow-up 없이 끝났다', orphanBody !== undefined && maxConcurrent() === 1 && starts().length === 1)

      // ── 본체 SIGKILL → 파일을 지우지 않아도 즉시 재획득 ──
      writeFileSync(LOG, '')
      const victim = run(60_000)
      const victimExit = exitOf(victim)
      await waitFor(() => starts().length === 1)
      const busy = await exitOf(run(0))
      check('🔴 반례 살아 있는 holder → 두 번째 실행은 획득 실패(본체 0)', busy === 0 && starts().length === 1)
      rmSync(join(LOCKD, FOLLOW_UP_FILE), { force: true })
      const vb = starts()[0]
      check('본체 PID 를 테스트가 직접 받았다(그 본체의 부모 = 테스트가 띄운 victim)', vb !== undefined && vb.ppid === victim.pid && killOwn(vb.pid),
        `${vb?.ppid} vs ${victim.pid}`)
      await victimExit
      const t1 = Date.now()
      const re = await exitOf(run(0))
      check('🔴 🔴 반례 본체 SIGKILL → 파일 삭제 없이 즉시 재획득', re === 0 && starts().length === 2 && existsSync(LOCKP) && Date.now() - t1 < 10_000,
        `${re} ${Date.now() - t1}ms`)
      writeFileSync(LOG, '')
      const again = await exitOf(run(0))
      check('🔴 🔴 반례 잠금 파일만 남고 커널 holder 없음 → 바로 획득', again === 0 && starts().length === 1)

      // ── holder 가 도는 동안 같은 잠금 파일을 fd 9 로 열기만 한 위조 → 내 fd 잠금이 아니므로 거절 ──
      writeFileSync(LOG, '')
      const h2 = run(3_000)
      const h2Exit = exitOf(h2)
      await waitFor(() => starts().length === 1)
      const lfd = openSync(LOCKP, 'a')
      const forgedSame = await exitOf(run(0, { env: { ...childEnv(), [LEASE_INNER_ENV]: LOCKP, [LEASE_FD_ENV]: '9' }, fd9: lfd }))
      closeSync(lfd)
      await h2Exit
      check('🔴 🔴 반례 holder 실행 중 같은 파일 fd 위조 → 증명 실패(exit 1) · 본체 0', forgedSame === 1 && starts().length === 1, String(forgedSame))
      // holder 실행 중 fd 9 가 다른 파일 — 그 파일 잠금은 얻을 수 있으므로 dev·ino 대조만이 막는다
      writeFileSync(LOG, '')
      const h3 = run(3_000)
      const h3Exit = exitOf(h3)
      await waitFor(() => starts().length === 1)
      const ofd2 = openSync(otherFile, 'a')
      const forgedOther2 = await exitOf(run(0, { env: { ...childEnv(), [LEASE_INNER_ENV]: LOCKP, [LEASE_FD_ENV]: '9' }, fd9: ofd2 }))
      closeSync(ofd2)
      await h3Exit
      check('🔴 🔴 반례 holder 실행 중 fd 9 가 다른 파일 → dev·ino 불일치로 거절(exit 1) · 본체 0', forgedOther2 === 1 && starts().length === 1, String(forgedOther2))
      rmSync(join(LOCKD, FOLLOW_UP_FILE), { force: true })
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }

  check('🔴 follow-up 상한 함수 — pass 0 뒤에만 한 번 · pass 1 뒤에는 표식이 있어도 더 돌지 않는다',
    shouldRunFollowUp(0, 'TAKEN') && !shouldRunFollowUp(1, 'TAKEN') && !shouldRunFollowUp(0, 'NONE') && MAX_FOLLOW_UPS === 1)
  const wrapper = readFileSync('scripts/lib/runner-lease.sh', 'utf-8')
  const wcode = wrapper.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  check('🔴 🔴 wrapper 계약 — fd 9 열기 → `lockf -s -t 0 9` → 표식 → `exec "$@"` · eval · 셸 조립 · kill · 시각 0',
    /exec 9>>"\$lock"/.test(wcode) && /"\$lockf" -s -t 0 9/.test(wcode) && /exec "\$@"/.test(wcode)
    && !/eval|\$\(|`|kill|date|sleep|pgrep|sh -c/.test(wcode)
    && wcode.indexOf('-s -t 0 9') < wcode.indexOf('exec "$@"'))
  const lease = readFileSync('scripts/lib/runner-lease.mts', 'utf-8')
  const leaseCode = lease.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  check('🔴 🔴 lease 모듈 — wrapper 를 인자 배열로만 띄운다 · 부모 명령줄 · ppid · kill · wx 잠금(collect-lock) 0 (follow-up marker 원자 claim rename 은 허용)',
    !/process\.kill|ppid|\/bin\/ps|exec\(|execSync\(|shell: true|collect-lock|acquireLock/.test(leaseCode)
    && /spawnSync\('\/bin\/sh', \[LEASE_WRAPPER, i\.lockPath, lockf, i\.command, \.\.\.i\.args\]/.test(leaseCode)
    && /fstatSync\(LEASE_FD\)/.test(leaseCode) && /a\.dev === b\.dev && a\.ino === b\.ino/.test(leaseCode))
  const entry = readFileSync('scripts/persona-comment-loop.mts', 'utf-8')
  const entryCode = entry.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  check('🔴 🔴 진입점 — 공통 진입(leaseEntry) 하나 · DB 클라이언트는 커널 잠금 증명 뒤 회차 안에서만',
    (entryCode.match(/leaseEntry\(/g) ?? []).length === 1 && (entryCode.match(/new PrismaClient\(\)/g) ?? []).length === 1
    && entryCode.indexOf('pass: async (pass, proof, ctx)') >= 0 && entryCode.indexOf('pass: async (pass, proof, ctx)') < entryCode.indexOf('new PrismaClient()'))
  check('🔴 🔴 정상 · 복구 회차가 같은 잠금 파일 · 같은 장부 — 회차 종류로 갈리는 경로가 없다',
    /lockFile: COMMENT_LOOP_LOCK_FILE/.test(entryCode) && /dir: commentLoopLedgerDir\(\)/.test(entryCode)
    && !/XPC_SERVICE_NAME[^\n]*(budget|limits|dailyUsd|lockFile|Ledger)/.test(entryCode))
  check('🔴 🔴 진입점 — 유료 생성 문은 장부 판정(generationGateOf) 하나',
    /const gate = generationGateOf\(\{ missingEnv: missing, ledger \}\)/.test(entry) && /generation: gate,/.test(entry))
  check('잠금 파일 이름이 옛 wx 잠금(loop.lock)과 다르다 — 옛 runtime 이 남긴 파일이 막지 않는다', COMMENT_LOOP_LOCK_FILE === 'loop.kernel-lock')
  // 반례⑮ 예산 — 생성 문
  const bad = { health: 'bad' as const, codes: ['DAILY_EXHAUSTED'], reasons: ['x'] }
  check('🔴 반례⑮ 하루 상한 소진 → 생성 문 닫힘', !generationGateOf({ missingEnv: [], ledger: bad }).ok)
  check('🔴 장부 못 읽음 · 상태 모름 · env 없음 → 닫힘(fail-closed)',
    !generationGateOf({ missingEnv: [], ledger: null }).ok
    && !generationGateOf({ missingEnv: [], ledger: { health: 'unknown', codes: ['NO_BUDGET'], reasons: [] } }).ok
    && !generationGateOf({ missingEnv: ['X'], ledger: { health: 'ok', codes: [], reasons: [] } }).ok)
  check('기준선 — 장부 ok · env 있음 → 열림', generationGateOf({ missingEnv: [], ledger: { health: 'ok', codes: [], reasons: [] } }).ok)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ 🔴 첫 댓글 재시도 — 같은 글 첫 댓글 window 안에서 이미 보낸 post×Persona×role 을 다시 보내지 않는다 (2026-11-01 D20)')
// ─────────────────────────────────────────────────────────
{
  /**
   * 🔴 운영 모양을 줄인 결정적 재현. **운영 경로 그대로** — `runCommentLoop` → 진짜 `autoLaneTargetSource` → `materializeTargets` →
   *    `runEnqueuePipeline` → 진짜 관문(`makeCanonGate`) 을 부르고, 읽기(TargetSource) · provider · DB(prisma) 만 가짜다.
   *    시도 기억은 **진짜 파일 저장소**(임시 디렉터리)다. 네트워크 0 · 운영 DB 0 · 운영 파일 0.
   *
   *    · 14:20 KST 발행 · 20분 간격 3회차(+15 · +35 · +55분) — 전부 첫 댓글 window 안
   *    · 경쟁 대상 글은 발행 시각만 다르다 — 대상 수 1 → 2 → 3 은 정본 필터가 만든다
   *    · 회차 provider 호출 상한은 운영 기본(runRequestCap 10) → 이 글의 호출 10(한 벌 5 + 같은 회차 재시도 5) → 5 → 0
   *      (2026-11-25 회차 안 재시도 · 조합 15개를 반복 없이 다 쓰면 3회차는 보낼 새 조합이 없다)
   *    · 모든 후보가 Gate 에서 막힌다(생성문이 글 본문 그대로 → ① 복제) → 적재 0 → 다음 회차가 읽는 DB 상태는 그대로다
   *    · (2026-12-17) 3회차(+55분)는 막힌 글 미룸에도 걸린다 — 두 번 막힌 글은 마지막 막힘(+35) + 30분까지 고르지 않는다
   */
  const MIN = 60_000
  const PUBLISHED_MS = Date.parse('2026-11-01T05:20:00.000Z') // 14:20 KST
  /** 🔴 첫 댓글 시도 기억 window = 대화 마감(8시간 · 2026-12-10) — 재는 60분이 아니다 */
  const WINDOW_MS = FIRST_COMMENT_ATTEMPT_LANE.attemptWindowMs
  const ROUND_OFFSETS_MIN = [15, 35, 55] as const
  const TARGET_ID = 'cmvxdsy4u0001xm0ihsm8u05w'
  const POOL = ['P14', 'P17', 'P24', 'P26', 'P28'] as const
  const BODY = '오늘 동네를 한 바퀴 걸었어요. 바람이 선선했어요.'
  const ENV = { SORAN_PERSONA_COMMENT_STAGE: 'bootstrap-auto' }
  const winner = 'gemini-3.7-flash'
  const canon = {
    selection: { status: 'confirmed' as const, winner },
    canon: { runId: 'r', artifactSha: { summary: 'a', samples: 'b', key: 'c' }, winner, decidedBy: 'x', decidedAt: 'y', scoredSamples: 9 },
    detail: 'ok',
  }

  const persona = (code: string, forbidden: readonly string[] = []): SourcePersona => ({
    code, status: 'active',
    identity: { job: '강사', maritalStatus: '기혼' },
    voiceCore: { ending: '~해요', register: '존댓말', emoji: '가끔', length: '짧은 문장' },
    voiceVariations: ['질문형'],
    ageBand: '50대', region: '경기', lifeStage: '자녀 대학생',
    noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [...forbidden],
    user: { providerId: null, accountCount: 0 },
    recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    comments: [
      '저도 그런 날이 있었어요', '무릎이 시큰해서 병원에 갔어요', '햇살이 좋더라고요',
      '같이 걸으면 더 좋아요', '오늘은 좀 쉬려고요',
    ].map((content, i) => ({ content, createdAtMs: PUBLISHED_MS - (i + 1) * 3_600_000 })),
  })
  const postAt = (id: string, publishedAtMs: number, title: string): SourcePost => ({
    id, source: 'SYSTEM', title, content: BODY,
    boardType: 'FREE', publishAtMs: publishedAtMs, category: null,
    sourceSite: null, authorPersonaCode: 'P02', authorOperatorWriterId: null, author: null,
    visibility: { status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false },
    comments: [], personaCodesEverOnPost: [], authorBlockedPersonaCodes: [],
  })
  const sourceOf = (posts: readonly SourcePost[], personas: readonly SourcePersona[]): TargetSource => ({
    posts: async () => posts,
    personas: async () => personas,
    openDedupKeys: async () => [],
    recentRoleCounts: async () => ({}),
    knownNames: async () => ['홍길동'],
    personaNames: async () => [],
    seedUseCount: async () => 1,
    // 🔴 카드 상한 — 넉넉한 상한 · 사용 0(상한 판정은 아래 전용 검사가 본다)
    capStates: async () => new Map(personas.map((p) => [p.code, { limits: { dailyCap: 99, weeklyCap: 999 }, used: { usedToday: 0, usedWeek: 0 } }])),
  })

  /**
   * 🔴 DB 는 읽기 몇 개만 안다. create · $transaction 등 그 밖의 접근은 `bypass` 에 남는다 — 0 이어야 한다.
   *    오늘 자리는 운영과 같은 읽기로 정한다 — 오늘 관리형 글(`managedPosts` 편) × (글당 상한 − 글마다 이미 있는 Persona 댓글 `managedPersonaComments`).
   *    하루 건수 상한은 없다(2026-12-10) — 오늘 발행한 Persona 댓글 수(`publishedToday`)는 자리를 줄이지 않는다.
   */
  const makeDb = (o: { managedPosts?: number; managedPersonaComments?: number; publishedToday?: number } = {}) => {
    const bypass: string[] = []
    const calls = { sweepFind: 0 }
    const known: Record<string, unknown> = {
      personaApprovalQueue: new Proxy({
        findMany: async () => { calls.sweepFind += 1; return [] },
      }, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : (bypass.push(`personaApprovalQueue.${String(k)}`), async () => { throw new Error('우회') })) }),
      comment: { findMany: async () => [], count: async () => o.publishedToday ?? 0 },
      personaGlobalSwitch: { findUnique: async () => null },
      // 🔴 오늘 예산(`countManagedPostsToday`)이 읽는 모양 — 기본은 관리형 Persona 글 6편 × 글당 상한
      post: { findMany: async () => Array.from({ length: o.managedPosts ?? 6 }, () => ({
        source: 'SYSTEM', status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false,
        persona: { code: 'P02' }, operatorWriterId: null, author: null,
        comments: Array.from({ length: o.managedPersonaComments ?? 0 }, (_, i) => ({ personaId: `managed-persona-${i}` })),
      })) },
    }
    const prisma = new Proxy(known, {
      get: (t, k) => (k in t ? t[k as string] : (bypass.push(String(k)), async () => { throw new Error('우회') })),
    }) as unknown as PrismaClient
    return { prisma, bypass, calls }
  }

  type Sent = { round: number; postId: string; personaCode: string; role: string }
  const newDir = (): string => mkdtempSync(join(tmpdir(), 'comment-attempt-check-'))
  const keyOfSent = (s: Sent): string => `${s.postId.slice(0, 8)}:${s.personaCode}:${s.role}`
  const dirs: string[] = []
  const freshDir = (): string => { const d = newDir(); dirs.push(d); return d }

  /** 한 회차를 운영 경로 그대로 돌린다 */
  const runRound = async (o: {
    round: number; nowMs: number; source: TargetSource; store: ReturnType<typeof createAttemptStore>
    db: ReturnType<typeof makeDb>; sent: Sent[]; text?: string
  }) => runCommentLoop({
    prisma: o.db.prisma, now: new Date(o.nowMs), env: ENV, live: true, source: o.source, canon,
    makeGenerate: () => async ({ input }) => {
      o.sent.push({ round: o.round, postId: input.post.id, personaCode: input.personaCode, role: input.reactionRole })
      return { ok: true, text: o.text ?? BODY, errorCode: null }
    },
    generation: { ok: true, reason: '' }, runRequestCap: commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0,
    attemptStore: o.store,
  })

  // ── A. 2026-11-01 운영 재현 — 수정 뒤 반복 0 · 후속 회차가 새 조합으로 채운다 ──
  {
    const dir = freshDir()
    const store = createAttemptStore({ dir })
    const db = makeDb()
    const posts: readonly SourcePost[] = [
      postAt(TARGET_ID, PUBLISHED_MS, '동네 산책'),
      postAt('cmvxe0competitor1aaaaaaaaa', PUBLISHED_MS + 20 * MIN, '오늘 저녁 반찬'),
      postAt('cmvxe0competitor2bbbbbbbbb', PUBLISHED_MS + 40 * MIN, '요즘 잠이 안 와요'),
    ]
    const source = sourceOf(posts, POOL.map((c) => persona(c)))
    const sent: Sent[] = []
    const steps: string[] = []
    const reports = []
    for (const [i, offsetMin] of ROUND_OFFSETS_MIN.entries()) {
      const r = await runRound({ round: i + 1, nowMs: PUBLISHED_MS + offsetMin * MIN, source, store, db, sent })
      reports.push(r)
      for (const o of r.outcomes) if (o.postId === TARGET_ID) steps.push(o.step)
    }
    const onTarget = sent.filter((x) => x.postId === TARGET_ID)
    const perRound = [1, 2, 3].map((r) => onTarget.filter((x) => x.round === r).length)
    for (let r = 1; r <= ROUND_OFFSETS_MIN.length; r += 1) {
      console.log(`     회차 ${r} (+${ROUND_OFFSETS_MIN[r - 1]}분) 이 글 → ${onTarget.filter((x) => x.round === r).map((x) => `${x.personaCode}/${x.role}`).join(' · ')}`)
    }
    const seen = new Map<string, number[]>()
    for (const x of onTarget) seen.set(keyOfSent(x), [...(seen.get(keyOfSent(x)) ?? []), x.round])
    const repeated = [...seen.entries()].filter(([, rounds]) => rounds.length > 1)
    console.log(`     distinct Persona ${new Set(onTarget.map((x) => x.personaCode)).size}명 · 호출 ${onTarget.length}회 · distinct 조합 ${seen.size}개`)
    for (const [k, rounds] of repeated) console.log(`     ↻ 반복 ${k} — 회차 ${rounds.join('·')}`)

    check('🟢 재현 모양 — 세 회차 모두 발행 후 60분 안(재는 창) · 20분 간격',
      ROUND_OFFSETS_MIN.every((m) => m * MIN <= AUTO_FIRST_COMMENT_WINDOW_MINUTES * MIN) && ROUND_OFFSETS_MIN.every((m, i) => i === 0 || m - ROUND_OFFSETS_MIN[i - 1]! === 20))
    check('🔴 재현 모양 — 이 글의 호출 10 → 5 → 0 (1회차는 한 벌 + 같은 회차 재시도 한 벌 · 새 조합을 다 쓰면 멈춘다)',
      perRound.join(',') === '10,5,0', `호출 ${perRound.join(',')}`)
    const r1Lines = reports[0]!.lines
    const retryAt = r1Lines.findIndex((l) => l.startsWith('재시도 — 후보가 모두 관문에 막힌 글'))
    const r1Pass1 = r1Lines.slice(0, retryAt < 0 ? r1Lines.length : retryAt).filter((l) => l.includes(`→ 글 ${TARGET_ID.slice(0, 8)}`)).length
    check('🔴 구조 상한 — 한 라운드의 한 글 provider 기회는 운영 예산 기준 5 이하 · 회차(두 라운드 합)는 2 × 5 이하',
      perRound[0] !== undefined && perRound[0] <= 2 * PLANNER_SLOTS_PER_POST && r1Pass1 <= PLANNER_SLOTS_PER_POST && retryAt > 0,
      `첫 회차 ${perRound[0] ?? '없음'} · 라운드 1 ${r1Pass1} · planner 한 벌 ${PLANNER_SLOTS_PER_POST}`)
    check('🔴 🔴 같은 글 첫 댓글 window — provider 로 보낸 post×Persona×role 조합 반복 0 (이전 회차 실패를 기억한다)',
      repeated.length === 0,
      `반복 ${repeated.length}개 — ${repeated.map(([k, rounds]) => `${k}(회차 ${rounds.join('·')})`).join(' · ')}`)
    check('🔴 총 15회 호출이면 distinct 조합도 15 — 재시도 · 후속 회차가 새 조합으로 채운다',
      onTarget.length === 15 && seen.size === 15, `호출 ${onTarget.length} · distinct ${seen.size}`)
    check('🔴 Gate 우회 0 — 이 글 호출 15회 전부 진짜 관문에서 막힘(ENQUEUE_BLOCKED) · 첫 댓글 적재 0',
      steps.length === 15 && steps.every((x) => x === 'ENQUEUE_BLOCKED') && reports.every((r) => r.enqueued === 0),
      `${steps.join(',')}`)
    check('🔴 Queue · publish 우회 0 — 가짜 DB 의 읽기 밖 접근 0 · 발행 sweep 은 회차마다 앞뒤로 돈다',
      db.bypass.length === 0 && db.calls.sweepFind === 6 && reports.every((r) => r.sweepBefore !== null && r.sweepAfter !== null),
      `우회 [${db.bypass.join(',')}] · sweep 조회 ${db.calls.sweepFind}`)
    const second = reports[1]!
    check('🟢 2회차 — 이미 보낸 조합을 제외했다고 말한다(attemptExcluded > 0 · 줄 있음)',
      second.attemptExcluded > 0 && second.lines.some((l) => l.includes('이미 보낸 조합')), `제외 ${second.attemptExcluded}`)
    const read = store.read(PUBLISHED_MS + 55 * MIN)
    check('🔴 기억의 모양 — 조합·시각·단계·실패 관문만(전부 ENQUEUE_BLOCKED + 실패 관문 기록) · 후보 본문 없음 · 0600',
      read.ok && read.entries.filter((e) => e.postId === TARGET_ID).length === 15
      && read.entries.every((e) => e.step === 'ENQUEUE_BLOCKED' && e.failedGates.some((g) => g.startsWith('①:')))
      && !readFileSync(store.path, 'utf-8').includes(BODY.slice(0, 10))
      && (statSync(store.path).mode & 0o777) === 0o600 && readdirSync(dir).length === 1,
      read.ok ? JSON.stringify(read.entries[0]) : read.reason)
  }

  // ── A-2. 🔴 2026-11-07 D20 COMMENT_MISSING 재현 — 혼자 공개된 글 · 이력이 잠긴 Persona 5명이 매 회차 맨 앞 ──
  {
    /**
     * 운영 모양(본문은 합성):
     *   · 12:10 KST 공개된 글 하나 · 경쟁 글 없음 · 정기 회차 12:25 · 12:45 · 13:05(+15 · +35 · +55분)
     *   · P14 · P24(3-gram 4/4) · P17 · P26(시작어절 2/4) · P39(말끝 2/4)는 이력 4건 — 12시 존재 곡선 정렬 키로 planner 맨 앞
     *     (2026-12-22 · 옛 「최근 댓글이 가장 적은 사람 먼저」 규칙은 지웠다. 그 자리를 재현하려고 나머지를 직장인 원형으로 둔다 —
     *      이 글 · 이 씨앗에서 직장인 원형 6명의 12시 키 최솟값 1.21 > 잠긴 5명 최댓값 0.99 · 맨 앞 다섯이 잠긴 5명인지는 아래 「재현」이 실행으로 본다)
     *   · 나머지는 이력 5~6건 · 서로 겹치지 않는 말투 · 직장인 원형
     *   · 옛 판정은 이 5명에게 어떤 후보에도 ⑧ regenerate 였다(실측 11회 중 10회) → 60분 동안 적재 0
     */
    const PUB = Date.parse('2026-11-07T03:10:00.000Z')
    const LONELY = 'cmw5tsxvh0001xm1z7dddww50'
    const u = (j: number): string => String.fromCharCode(0xAC00 + j)
    /** 서로 겹치지 않는 발화 — 시작 · 말끝 · 3글자 조각이 전부 다르다 */
    const distinct = (base: number, k: number): string[] =>
      Array.from({ length: k }, (_, i) => `${u(base + i * 9)}${u(base + i * 9 + 1)} ${u(base + i * 9 + 2)}${u(base + i * 9 + 3)}${u(base + i * 9 + 4)}`)
    const LOCKED_PRIOR: Record<string, string[]> = {
      P14: ['아침에 저도요 걸었어요', '점심엔 국수 먹고 저도요 쉬었네요', '비가 와서 저도요 집에 있었죠', '주말엔 저도요 시장 가요'],
      P24: ['커피 한잔 맞는말 이에요', '그 말이 맞는말 같네요', '다들 맞는말 하시네', '역시 맞는말 이지요'],
      P17: ['저는 산책이 좋아요', '저는 오늘 쉬어요', '요즘 무릎이 아파서요', '날이 추워졌네요'],
      P26: ['그냥 웃고 말아요', '그냥 넘기셔도 돼요', '시장 다녀왔어요', '바람이 차네요'],
      P39: ['오늘 비 오는 것 같아요', '내일은 맑을 것 같아요', '산책 다녀왔어요', '점심은 김밥이에요'],
    }
    const LOCKED_CODES = Object.keys(LOCKED_PRIOR)
    const withHistory = (code: string, texts: readonly string[], office = false): SourcePersona => ({
      ...persona(code),
      ...(office ? { identity: { ...(persona(code).identity as object), workStatus: '직장인' } } : {}),
      comments: texts.map((content, i) => ({ content, createdAtMs: PUB - (i + 1) * 3_600_000 })),
    })
    const pool: SourcePersona[] = [
      ...LOCKED_CODES.map((c) => withHistory(c, LOCKED_PRIOR[c]!)),
      withHistory('P37', distinct(3000, 5), true),
      // 🔴 P02 는 글쓴이다 — 자기 글에 첫 댓글을 달지 않으므로 pool 에 넣지 않는다
      ...['P01', 'P03', 'P04', 'P05', 'P06'].map((c, i) => withHistory(c, distinct(4000 + i * 200, 6), true)),
    ]
    // 🔴 이 재현은 ⑧ 만 본다(다른 관문은 진짜 정본이 그대로 돈다)
    const replaySource = (): TargetSource =>
      sourceOf([postAt(LONELY, PUB, '대구공항 주정차 라인이 궁금해서 여쭤봐요')], pool)
    /** PENDING 쓰기까지 받는 가짜 DB — 잠금(findUnique · updateMany)과 create 만 안다. 그 밖은 bypass */
    const makeWriteDb = () => {
      const base = makeDb()
      const created: { dedupKey: string; personaCode: string }[] = []
      const tx = {
        post: {
          findUnique: async () => ({ id: LONELY, boardType: 'FREE', status: 'PUBLISHED', updatedAt: new Date(PUB) }),
          updateMany: async () => ({ count: 1 }),
        },
        personaApprovalQueue: {
          create: async ({ data }: { data: { dedupKey: string; persona: { connect: { code: string } } } }) => {
            created.push({ dedupKey: data.dedupKey, personaCode: data.persona.connect.code })
            return { id: `q${created.length}` }
          },
        },
      }
      const prisma = new Proxy(base.prisma as unknown as Record<string, unknown>, {
        get: (t, k) => (k === '$transaction' ? async (fn: (x: typeof tx) => Promise<unknown>) => fn(tx) : t[k as string]),
      }) as unknown as PrismaClient
      return { ...base, prisma, created }
    }
    const CLEAN = '이런 얘기 들으니 마음이 편해지네'
    /** 잠긴 5명은 자기 말버릇을 다시 쓰는 생성(최악) · 나머지는 깨끗한 생성 */
    const TIC: Record<string, string> = {
      P14: '오늘도 저도요 그랬어', P24: '오늘도 맞는말 이네', P17: '저는 이번에도 그래', P26: '그냥 그렇게 해요', P39: '이번에도 그럴 것 같아요',
    }
    type Out = { round: number; persona: string; step: string; line: string }
    const replay = async (gen: (code: string) => string) => {
      const store = createAttemptStore({ dir: freshDir() })
      const db = makeWriteDb()
      const sent: Sent[] = []
      const outs: Out[] = []
      const reports = []
      for (const [i, offsetMin] of ROUND_OFFSETS_MIN.entries()) {
        const r = await runCommentLoop({
          prisma: db.prisma, now: new Date(PUB + offsetMin * MIN), env: ENV, live: true, source: replaySource(), canon,
          makeGenerate: () => async ({ input }) => {
            sent.push({ round: i + 1, postId: input.post.id, personaCode: input.personaCode, role: input.reactionRole })
            return { ok: true, text: gen(input.personaCode), errorCode: null }
          },
          generation: { ok: true, reason: '' }, runRequestCap: commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0,
          attemptStore: store,
        })
        reports.push(r)
        for (const o of r.outcomes) outs.push({ round: i + 1, persona: o.personaCode, step: o.step, line: r.lines.find((l) => l.includes(`${o.personaCode} → 글`)) ?? '' })
        if (db.created.length > 0) break // 🔴 적재되면 그 글은 끝 — 다음 회차의 대상이 아니다(운영은 열린 Queue 가 막는다)
      }
      return { sent, outs, reports, created: db.created }
    }

    // S1 — 깨끗한 생성: 잠긴 5명도 첫 회차에 통과한다(옛 판정은 막았다)
    const s1 = await replay(() => CLEAN)
    const first1 = s1.outs[0]
    console.log(`     S1 깨끗한 생성 — 첫 시도 ${first1?.persona ?? '없음'} ${first1?.step ?? ''} · 적재 ${s1.created.map((c) => c.personaCode).join(',')}`)
    check('🔴 재현 — planner 가 잠긴 Persona 를 맨 앞에 세운다(12시 존재 곡선 정렬 키)',
      first1 !== undefined && LOCKED_CODES.includes(first1.persona))
    // 🔴 같은 3회차에 옛 판정을 실제로 적용한다 — planner · 회차 상한 · 조합 범위 시도 기억은 그대로, ⑧ 반복 축만 옛 oracle.
    //    다른 관문은 S1 에서 실제로 통과한 같은 문장이라 같다(이 비교는 ⑧ 의 차이만 잰다).
    const legacy = await (async () => {
      const attempted = new Set<string>()
      const sentL: { round: number; persona: string; band: string }[] = []
      let firstEnqueueRound: number | null = null
      for (const [i, offsetMin] of ROUND_OFFSETS_MIN.entries()) {
        const nowMs = PUB + offsetMin * MIN
        const mat = await materializeTargets({
          source: autoLaneTargetSource(replaySource(), nowMs), limit: commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0,
          nowMs, attemptedCombos: attempted,
        })
        for (const t of mat.targets) {
          const prior = pool.find((x) => x.code === t.target.facts.personaCode)!.comments.map((c) => c.content)
          const band = legacyRepeatBand(prior, CLEAN)
          sentL.push({ round: i + 1, persona: t.target.facts.personaCode, band })
          attempted.add(dedupKeyOf(t.target.facts.postId, t.target.facts.personaCode, t.target.facts.reactionRole))
          if (band === 'pass') { firstEnqueueRound = i + 1; break }
        }
        if (firstEnqueueRound !== null) break
      }
      return { sentL, firstEnqueueRound }
    })()
    console.log(`     옛 판정 같은 3회차 — ${legacy.sentL.map((x) => `${x.round}:${x.persona}:${x.band}`).join(' ')} · 첫 적재 회차 ${legacy.firstEnqueueRound ?? '없음(60분 0)'}`)
    check('🔴 🔴 옛 판정(같은 planner · 같은 회차 · 조합 범위 기억)은 1회차를 잠긴 5명에게 모두 쓰고 전부 막는다',
      legacy.sentL.filter((x) => x.round === 1).length > 0
      && legacy.sentL.filter((x) => x.round === 1).every((x) => LOCKED_CODES.includes(x.persona) && x.band !== 'pass'),
      legacy.sentL.map((x) => `${x.round}:${x.persona}:${x.band}`).join(' '))
    check(`🔴 옛 판정의 첫 적재는 ${legacy.firstEnqueueRound === null ? '60분 안에 없다' : `${legacy.firstEnqueueRound}회차(+${ROUND_OFFSETS_MIN[legacy.firstEnqueueRound - 1]}분)`} — 새 판정은 1회차`,
      legacy.firstEnqueueRound === null || legacy.firstEnqueueRound > 1)
    check('🔴 🔴 S1 — 혼자 공개된 글이 첫 회차(+15분)에 첫 댓글 후보를 적재한다',
      s1.created.length === 1 && s1.outs.filter((o) => o.round === 1).some((o) => o.step === 'ENQUEUED'),
      s1.outs.map((o) => `${o.round}:${o.persona}:${o.step}`).join(' '))
    check('🔴 S1 — 잠긴 Persona 의 통과는 기준선 초과(후보 무관)로 로그에 남는다',
      s1.outs.some((o) => o.step === 'ENQUEUED' && o.line.includes('기준선 초과(후보 무관 · 통과)')))

    // S2 — 최악: 잠긴 5명이 자기 말버릇을 다시 쓴다 → ⑧ 이 막고 · 다음 회차에는 그 글에서 그 5명을 다시 부르지 않는다
    const s2 = await replay((code) => TIC[code] ?? CLEAN)
    const r1 = s2.sent.filter((x) => x.round === 1)
    const later = s2.sent.filter((x) => x.round > 1)
    console.log(`     S2 말버릇 재사용 — 1회차 ${r1.map((x) => `${x.personaCode}/${x.role}`).join(' · ')} | 이후 ${later.map((x) => `${x.round}:${x.personaCode}/${x.role}`).join(' · ')} · 적재 ${s2.created.map((c) => c.personaCode).join(',')}`)
    check('🔴 S2 — 우세 패턴을 다시 쓴 후보는 ⑧ 후보 원인으로 막힌다(완화 0)',
      s2.outs.filter((o) => o.round === 1 && LOCKED_CODES.includes(o.persona)).every((o) => o.step === 'ENQUEUE_BLOCKED' && o.line.includes('⑧ 후보 원인'))
      && s2.outs.some((o) => o.round === 1 && LOCKED_CODES.includes(o.persona)))
    const blockedR1 = new Set(s2.outs.filter((o) => o.round === 1 && o.step === 'ENQUEUE_BLOCKED' && o.line.includes('⑧ 후보 원인')).map((o) => o.persona))
    // 🔴 같은 회차 재시도(라운드 2)까지 포함해 ⑧ 로 막힌 Persona 는 그 글에 한 번만 불린다
    check('🔴 🔴 S2 — ⑧ 로 막힌 Persona 는 그 글에서 역할만 바꿔 다시 부르지 않는다(post × Persona · 같은 회차 재시도 포함)',
      blockedR1.size > 0 && [...blockedR1].every((c) => s2.sent.filter((x) => x.personaCode === c).length === 1)
      && later.every((x) => !blockedR1.has(x.personaCode)), [...blockedR1].join(','))
    check('🔴 🔴 S2 — 같은 회차 재시도가 다른 Persona 로 이어 첫 회차(+15분)에 적재한다(다음 회차를 기다리지 않는다)',
      s2.created.length === 1 && !blockedR1.has(s2.created[0]!.personaCode)
      && s2.outs.some((o) => o.round === 1 && o.step === 'ENQUEUED') && later.length === 0,
      s2.outs.map((o) => `${o.round}:${o.persona}:${o.step}`).join(' '))
    const s2r1 = s2.reports[0]!.lines
    const s2Retry = s2r1.findIndex((l) => l.startsWith('재시도 — 후보가 모두 관문에 막힌 글 1편'))
    check('🔴 S2 — planner skip 이 원인별로 로그에 남는다(⑧ 시도 · 재시도 라운드)',
      s2Retry >= 0 && s2r1.slice(s2Retry).some((l) => l.startsWith('planner skip ⑧ 시도')))
  }

  // ── R. 🔴 회차 안 재시도(라운드 2) — 후보가 모두 관문에 막힌 글만 · 기억을 다시 읽어 한 번만 (2026-11-25 D50 첫 댓글 10분) ──
  {
    /**
     * 운영 실측(11-25 16:00 글): 공개 깨움 회차가 첫 댓글 후보 5건을 모두 관문에 막혀 적재 0 → 다음 시도는 20분 뒤 회차였다.
     * 이 블록은 **운영 경로 그대로**(`runCommentLoop` → 진짜 target source 필터 → `materializeTargets` → pipeline → 진짜 관문)를 돌리고
     * provider · DB 쓰기만 가짜다. 막히는 후보는 글 본문을 그대로 쓴다(① 복제 → ENQUEUE_BLOCKED), 통과 후보는 깨끗한 문장이다.
     */
    const RX = 'cmw9retryx0001xm0aaaaaaaa1'
    const RY = 'cmw9retryy0001xm0bbbbbbbb2'
    const PUB_R = Date.parse('2026-11-25T07:00:00.000Z') // 16:00 KST
    const NOW_R = PUB_R + 12 * MIN // 읽는 시간(최대 9분)이 지난 뒤
    const PASS_TEXT = '이런 얘기 들으니 마음이 편해지네'
    const makeRetryDb = (day: Parameters<typeof makeDb>[0] = {}) => {
      const base = makeDb(day)
      const created: { dedupKey: string; personaCode: string }[] = []
      const tx = {
        post: {
          findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id, boardType: 'FREE', status: 'PUBLISHED', updatedAt: new Date(PUB_R) }),
          updateMany: async () => ({ count: 1 }),
        },
        personaApprovalQueue: {
          create: async ({ data }: { data: { dedupKey: string; persona: { connect: { code: string } } } }) => {
            created.push({ dedupKey: data.dedupKey, personaCode: data.persona.connect.code })
            return { id: `q${created.length}` }
          },
        },
      }
      const prisma = new Proxy(base.prisma as unknown as Record<string, unknown>, {
        get: (t, k) => (k === '$transaction' ? async (fn: (x: typeof tx) => Promise<unknown>) => fn(tx) : t[k as string]),
      }) as unknown as PrismaClient
      return { ...base, prisma, created }
    }
    type Call = { n: number; postId: string; personaCode: string; role: string }
    /** 한 회차 — `answer(call)` 이 이 호출의 생성 결과를 정한다 */
    const retryRound = async (o: {
      posts: readonly SourcePost[]; runRequestCap: number
      answer: (c: Call) => { ok: boolean; text: string | null; errorCode: string | null }
      /** 오늘 자리 — 생략하면 관리형 글 6편 × 글당 상한 */
      day?: Parameters<typeof makeDb>[0]
    }) => {
      const store = createAttemptStore({ dir: freshDir() })
      const db = makeRetryDb(o.day)
      const calls: Call[] = []
      const report = await runCommentLoop({
        prisma: db.prisma, now: new Date(NOW_R), env: ENV, live: true,
        source: sourceOf(o.posts, POOL.map((c) => persona(c))), canon,
        makeGenerate: () => async ({ input }) => {
          const c: Call = { n: calls.length + 1, postId: input.post.id, personaCode: input.personaCode, role: input.reactionRole }
          calls.push(c)
          return o.answer(c)
        },
        generation: { ok: true, reason: '' }, runRequestCap: o.runRequestCap, attemptStore: store,
      })
      const comboOf = (c: { postId: string; personaCode: string; role: string }) => `${c.postId}:${c.personaCode}:${c.role}`
      const retryLine = report.lines.findIndex((l) => l.startsWith('재시도 — '))
      return { report, calls, db, store, comboOf, retryLine, distinct: new Set(calls.map(comboOf)).size }
    }
    const blockText = { ok: true, text: BODY, errorCode: null }
    const passText = { ok: true, text: PASS_TEXT, errorCode: null }
    const cap = commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0

    // ① 라운드 1 이 모두 관문 막힘 → 라운드 2 가 다른 Persona 로 적재 · 같은 조합 재전송 0
    {
      const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, answer: (c) => (c.n <= 5 ? blockText : passText) })
      const round1 = r.calls.filter((c) => c.n <= 5)
      const enq = r.report.outcomes.find((o) => o.step === 'ENQUEUED')
      console.log(`     R① 라운드 1 ${round1.map((c) => `${c.personaCode}/${c.role}`).join(' · ')} → 라운드 2 적재 ${enq ? `${enq.personaCode}/${enq.reactionRole}` : '없음'}`)
      check('🔴 🔴 반례① 라운드 1 이 모두 관문 막힘(5건) → 같은 회차 라운드 2 가 적재 1 · PENDING 1행',
        r.report.enqueued === 1 && r.db.created.length === 1 && r.report.providerCalls === 6 && r.calls.length === 6
        && r.report.outcomes.filter((o) => o.step === 'ENQUEUE_BLOCKED').length === 5 && r.retryLine > 0,
        `적재 ${r.report.enqueued} · 호출 ${r.report.providerCalls} · 줄 ${r.retryLine}`)
      check('🔴 🔴 반례① 라운드 2 는 라운드 1 에서 보낸 조합을 다시 보내지 않는다(재전송 0 · 적재 조합은 새 조합)',
        r.distinct === r.calls.length && enq !== undefined
        && !round1.some((c) => r.comboOf(c) === `${enq.postId}:${enq.personaCode}:${enq.reactionRole}`)
        && r.report.outcomes.every((o) => o.step !== 'ATTEMPT_BLOCKED'),
        `호출 ${r.calls.length} · distinct ${r.distinct}`)
      check('🟢 반례① 줄 — "재시도 — 후보가 모두 관문에 막힌 글 1편 · 후보 N건" · 이미 보낸 조합 제외 줄 · 요약 칸 합계',
        r.report.lines.some((l) => /^재시도 — 후보가 모두 관문에 막힌 글 1편 · 후보 \d+건$/.test(l))
        && r.report.lines.slice(r.retryLine).some((l) => /^이미 보낸 조합 \d+건 제외/.test(l))
        && r.report.attemptExcluded > 0 && r.report.targets === 1 && r.report.outcomes.length === 6)
      const mem = r.store.read(NOW_R)
      check('🔴 반례① 두 라운드 모두 시도 기억에 결과까지 남는다(STARTED 0 · 6건)',
        mem.ok && mem.entries.length === 6 && mem.entries.every((e) => e.step !== 'STARTED'),
        mem.ok ? mem.entries.map((e) => e.step).join(',') : mem.reason)
    }

    // ② 라운드 1 에서 적재된 글은 라운드 2 대상이 아니다
    {
      const seenY = { n: 0 }
      const r = await retryRound({
        posts: [postAt(RX, PUB_R, '동네 산책'), postAt(RY, PUB_R - MIN, '오늘 저녁 반찬')], runRequestCap: cap,
        answer: (c) => {
          if (c.postId === RX) return blockText
          seenY.n += 1
          return seenY.n === 1 ? blockText : passText
        },
      })
      const onY = r.calls.filter((c) => c.postId === RY)
      const afterRetry = r.retryLine < 0 ? [] : r.report.lines.slice(r.retryLine).filter((l) => / → 글 /.test(l))
      check('🔴 🔴 반례② 라운드 1 에서 적재된 글(관문 막힘 1 + 적재 1)은 라운드 2 대상이 아니다 — 재시도는 막히기만 한 글 1편',
        onY.length === 2 && r.db.created.length === 1 && r.report.lines.some((l) => l.startsWith('재시도 — 후보가 모두 관문에 막힌 글 1편'))
        && afterRetry.length > 0 && afterRetry.every((l) => l.includes(`→ 글 ${RX.slice(0, 8)}`)),
        `Y 호출 ${onY.length} · 재시도 줄 ${afterRetry.length}`)
      check('🔴 반례⑤ 두 라운드 합 providerCalls ≤ 회차 상한 · 호출 수 = provider 실제 호출',
        r.report.providerCalls <= cap && r.report.providerCalls === r.calls.length && r.distinct === r.calls.length,
        `${r.report.providerCalls}/${cap}`)
      const pure = retryPostIdsOf([
        { postId: 'a', personaCode: 'P1', reactionRole: 'other', step: 'ENQUEUE_BLOCKED', reason: '', plan: null },
        { postId: 'a', personaCode: 'P2', reactionRole: 'other', step: 'ENQUEUED', reason: '', plan: null },
        { postId: 'b', personaCode: 'P1', reactionRole: 'other', step: 'ENQUEUE_BLOCKED', reason: '', plan: null },
        { postId: 'c', personaCode: 'P1', reactionRole: 'other', step: 'PROVIDER_FAILED', reason: '', plan: null },
        { postId: 'd', personaCode: 'P1', reactionRole: 'other', step: 'ATTEMPT_BLOCKED', reason: '', plan: null },
      ])
      check('🔴 반례②④ 재시도 대상 판정 — 관문 막힘 있고 적재 0 인 글만(적재된 글 · provider 실패만 · 시도 기록 막힘만은 아니다)',
        [...pure].join(',') === 'b', [...pure].join(','))
    }

    // ③ 남은 호출 0 이면 라운드 2 없음
    {
      const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: PLANNER_SLOTS_PER_POST, answer: () => blockText })
      check('🔴 반례③ 남은 호출 0(상한 5 · 라운드 1 이 5 사용) → 라운드 2 없음 · 이유 한 줄',
        r.report.providerCalls === 5 && r.calls.length === 5 && r.retryLine < 0
        && r.report.lines.some((l) => l.startsWith('재시도 없음 — 후보가 모두 관문에 막힌 글 1편 · 남은 호출 0')),
        `호출 ${r.report.providerCalls}`)
    }

    // ④ provider 실패만 있었던 글 · 라운드 1 이 멈춘 경우 → 라운드 2 없음
    {
      const failOnly = await retryRound({
        posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, answer: () => ({ ok: false, text: null, errorCode: 'HTTP_503' }),
      })
      check('🔴 반례④ provider 실패만 있었던 글 → 라운드 2 없음(재시도 줄 0 · 호출 = 라운드 1 후보 수)',
        failOnly.report.providerCalls === 5 && failOnly.retryLine < 0
        && !failOnly.report.lines.some((l) => l.startsWith('재시도')),
        `호출 ${failOnly.report.providerCalls}`)
      const stopped = await retryRound({
        posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap,
        answer: (c) => (c.n === 1 ? blockText : { ok: false, text: null, errorCode: 'HTTP_400' }),
      })
      check('🔴 반례④ 라운드 1 이 stoppedReason 으로 멈췄으면(관문 막힘이 있어도) 라운드 2 없음',
        stopped.report.providerCalls === 2 && stopped.retryLine < 0
        && stopped.report.lines.some((l) => l.startsWith('재시도 없음 — 후보가 모두 관문에 막힌 글 1편 · 라운드 1 이 멈췄다')),
        `호출 ${stopped.report.providerCalls}`)
    }

    // ⑤ 두 라운드 합 ≤ limit — 상한 7 이면 라운드 2 는 남은 2 만
    {
      const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: 7, answer: () => blockText })
      check('🔴 반례⑤ 두 라운드 합 providerCalls ≤ 회차 상한 — 상한 7 · 라운드 1 5 → 라운드 2 는 남은 2 만',
        r.report.providerCalls === 7 && r.calls.length === 7 && r.distinct === 7 && r.retryLine > 0,
        `호출 ${r.report.providerCalls}`)
    }

    // ⑥ 라운드 3 없음 — 상한이 넉넉하고 새 조합이 남아도 두 라운드에서 멈춘다
    {
      const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: 25, answer: () => blockText })
      check('🔴 반례⑥ 라운드 3 없음 — 상한 25 · 새 조합이 남아도 두 라운드(5 + 5)에서 멈춘다',
        r.report.providerCalls === 10 && r.calls.length === 10 && r.distinct === 10
        && r.report.lines.filter((l) => l.startsWith('재시도 — ')).length === 1,
        `호출 ${r.report.providerCalls}`)
    }

    /**
     * 🔴 **밤 5-b (2026-11-28) — 호출 한도(돈)와 자리 한도(적재 수)를 뗀다.**
     *    운영 모양(11-28 당시): 자정 직후 60분 창 안 관리형 글 1편 → 오늘 남은 자리 5 · 회차 호출 상한 10(기본값).
     *    옛 식은 재시도 한도를 `min(25, 회차 상한, 남은 자리) − 라운드 1 호출` 로 잡아 라운드 1 이 막힌 호출 5 를 쓰면 0 이었다.
     *    오늘 자리는 운영과 같은 읽기로만 정한다 — 관리형 글 1편의 남은 자리(글당 상한 − 이미 있는 Persona 댓글).
     *    (12-10 하루 상한 500 삭제 전에는 「500 − 오늘 발행 수」로 자리를 눌렀다 — 지금은 그 축이 없어 글의 남은 자리로 같은 모양을 만든다.)
     *    🟡 "라운드 1 뒤 남은 자리 0 인데 막힌 글이 있다" 는 한 회차 안에서 생기지 않는다 — 라운드 1 후보 ≤ 자리이고 막힌 후보는 적재가 아니다.
     */
    {
      const RZ = 'cmw9retryz0001xm0cccccccc3'
      /** 남은 자리 n — 관리형 글 1편에 Persona 댓글 (글당 상한 − n)건 */
      const slotsLeft = (n: number) => ({ managedPosts: 1, managedPersonaComments: PERSONA_COMMENTS_PER_POST_MAX - n })
      const midnight = slotsLeft(5)
      type RetryRun = Awaited<ReturnType<typeof retryRound>>
      /** 라운드 1 — 첫 `재시도` 줄 앞의 결과 줄 수만큼이 라운드 1 호출이다(이 시나리오는 결과마다 provider 1회) */
      const roundOneOf = (r: RetryRun) => {
        const at = r.report.lines.findIndex((l) => l.startsWith('재시도'))
        const n = r.report.lines.slice(0, at < 0 ? undefined : at).filter((l) => / → 글 /.test(l)).length
        return { calls: r.calls.slice(0, n), created: r.report.outcomes.slice(0, n).filter((o) => o.step === 'ENQUEUED').length }
      }
      const budgetLine = (r: RetryRun): string => r.report.lines.find((l) => l.startsWith('예산 ')) ?? ''
      const retryLines = (r: RetryRun): string => r.report.lines.filter((l) => l.startsWith('재시도')).join(' / ')

      // ① 자리 5 · 후보 5 전부 관문 막힘 · 호출 상한 10 → 재시도가 돈다
      {
        const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, day: midnight, answer: () => blockText })
        const one = roundOneOf(r)
        check('🟢 밤 5-b 모양 — 자정 직후 오늘 남은 자리 5 · 회차 호출 상한 10(기본값)',
          budgetLine(r).endsWith('→ 남은 5건') && cap === 10, budgetLine(r))
        check('🔴 🔴 밤 5-b 반례① 자리 5 · 라운드 1 후보 5 전부 관문 막힘 · 호출 상한 10 → 재시도가 돈다(재시도 5 = min(10 − 5, 5 − 0) · 합 ≤ 10)',
          r.retryLine > 0 && one.calls.length === 5 && r.calls.length - one.calls.length === 5
          && r.report.providerCalls === r.calls.length && r.report.providerCalls <= cap && r.distinct === r.calls.length
          && !r.report.lines.some((l) => l.startsWith('재시도 없음')),
          `라운드 1 ${one.calls.length} · 재시도 ${r.calls.length - one.calls.length} · ${retryLines(r)}`)
        check('🔴 밤 5-b 반례④ 라운드 1 은 옛 식 그대로 — 호출 5 = min(호출 상한 10, 자리 5) · 적재 0',
          one.calls.length === 5 && one.created === 0, `${one.calls.length} · ${one.created}`)
        const first = await retryRound({
          posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, day: midnight, answer: (c) => (c.n <= 5 ? blockText : passText),
        })
        check('🔴 🔴 밤 5-b 반례① 자정 첫 글 — 라운드 1 막힘 5 뒤 같은 회차 재시도가 적재 1(첫 댓글을 다음 회차로 미루지 않는다)',
          first.report.enqueued === 1 && first.db.created.length === 1 && first.report.providerCalls === 6 && first.retryLine > 0,
          `적재 ${first.report.enqueued} · 호출 ${first.report.providerCalls} · ${retryLines(first)}`)
      }

      // ② 오늘 남은 자리 0 → 재시도 안 돈다(라운드 1 도 없다)
      {
        const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, day: slotsLeft(0), answer: () => blockText })
        check('🔴 밤 5-b 반례② 오늘 남은 자리 0 → provider 0 · 재시도 줄 0 · 이유는 자리',
          budgetLine(r).endsWith('→ 남은 0건') && r.calls.length === 0 && r.report.providerCalls === 0 && r.report.enqueued === 0
          && !r.report.lines.some((l) => l.startsWith('재시도')) && (r.report.generationSkipped ?? '').startsWith('오늘 남은 자리 0'),
          `${budgetLine(r)} · ${r.report.generationSkipped ?? ''}`)
      }

      // ③ 호출 상한을 라운드 1 이 다 썼으면 재시도 안 돈다(자리가 남아도)
      {
        const r = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: PLANNER_SLOTS_PER_POST, day: midnight, answer: () => blockText })
        check('🔴 밤 5-b 반례③ 호출 상한 5 를 라운드 1 이 다 썼다(자리 5 남음) → 재시도 없음 · 이유 줄은 호출 상한을 말한다',
          r.report.providerCalls === 5 && r.calls.length === 5 && r.retryLine < 0
          && r.report.lines.includes('재시도 없음 — 후보가 모두 관문에 막힌 글 1편 · 남은 호출 0 (회차 호출 상한 5 · 사용 5 · 오늘 남은 자리 5)'),
          retryLines(r))
      }

      // ④ 라운드 1 의 호출 수 · 적재 수는 바꾸기 전과 같다
      {
        const r = await retryRound({
          posts: [postAt(RX, PUB_R, '동네 산책'), postAt(RY, PUB_R - MIN, '오늘 저녁 반찬'), postAt(RZ, PUB_R - 2 * MIN, '요즘 잠이 안 와요')],
          runRequestCap: cap, day: slotsLeft(2), answer: () => blockText,
        })
        const one = roundOneOf(r)
        check('🔴 🔴 밤 5-b 반례④ 라운드 1 은 자리에 눌린 채다 — 자리 2 · 호출 상한 10 · 글 3편 → 라운드 1 호출 2(글 2편) · 적재 0',
          budgetLine(r).endsWith('→ 남은 2건') && one.calls.length === 2 && new Set(one.calls.map((c) => c.postId)).size === 2 && one.created === 0,
          `${budgetLine(r)} · 라운드 1 ${one.calls.map((c) => c.postId.slice(0, 10)).join(',')}`)
        check('🔴 밤 5-b 반례④ 재시도는 라운드 1 에서 막힌 글에만 — 라운드 1 이 닿지 않은 글은 부르지 않는다(재시도 2 = 남은 자리)',
          r.retryLine > 0 && r.calls.length - one.calls.length === 2
          && r.calls.slice(one.calls.length).every((c) => one.calls.some((x) => x.postId === c.postId)) && !r.calls.some((c) => c.postId === RZ),
          `재시도 ${r.calls.slice(one.calls.length).map((c) => c.postId.slice(0, 10)).join(',')}`)
        const enq = await retryRound({
          posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, day: midnight, answer: (c) => (c.n <= 2 ? blockText : passText),
        })
        check('🔴 밤 5-b 반례④ 라운드 1 에서 적재되면 옛 식과 같다 — 자리 5 · 막힘 2 → 3번째 적재 · 호출 3 · 재시도 줄 0',
          enq.report.providerCalls === 3 && enq.report.enqueued === 1 && enq.db.created.length === 1
          && !enq.report.lines.some((l) => l.startsWith('재시도')),
          `호출 ${enq.report.providerCalls} · 적재 ${enq.report.enqueued}`)
      }

      // ⑤ 재시도 적재(와 호출)는 남은 자리 − 라운드 1 적재를 넘지 않는다
      {
        const r = await retryRound({
          posts: [postAt(RX, PUB_R, '동네 산책'), postAt(RY, PUB_R - MIN, '오늘 저녁 반찬')],
          runRequestCap: cap, day: slotsLeft(2), answer: (c) => (c.n <= 2 ? blockText : passText),
        })
        check('🔴 🔴 밤 5-b 반례⑤ 재시도 적재 ≤ 남은 자리 — 자리 2 · 라운드 1 막힘 2 → 재시도 적재 2(글마다 1) · 회차 합 2 = 자리',
          r.report.enqueued === 2 && r.db.created.length === 2 && r.report.providerCalls === 4 && r.retryLine > 0,
          `적재 ${r.report.enqueued} · 행 ${r.db.created.length} · 호출 ${r.report.providerCalls}`)
        const lone = await retryRound({ posts: [postAt(RX, PUB_R, '동네 산책')], runRequestCap: cap, day: slotsLeft(2), answer: () => blockText })
        const one = roundOneOf(lone)
        check('🔴 🔴 밤 5-b 반례⑤ 재시도 호출도 남은 자리까지 — 자리 2 · 글 1편 전부 막힘 → 라운드 1 2 · 재시도 2(호출 상한이 8 남아도 글 자리 5 까지 가지 않는다)',
          one.calls.length === 2 && lone.calls.length === 4 && lone.report.providerCalls === 4 && lone.retryLine > 0 && lone.distinct === 4,
          `라운드 1 ${one.calls.length} · 합 ${lone.calls.length}`)
      }
    }
  }

  // ── R-2. 🔴 막힌 글 미룸 — 후보가 회차마다 전부 관문에 막히는 글 (2026-12-17 · 리듬 3판 S5 · 운영 로그 한 편 245회) ──
  {
    /**
     * 운영 경로 그대로(`runCommentLoop` → 진짜 원천 필터 → `materializeTargets` → pipeline → 진짜 관문)를 **대화 마감 8시간 내내**
     * 러너 주기(`COMMENT_RUNNER_MAX_GAP_MINUTES` · 10분)마다 돌린다. 생성문은 늘 글 본문 복제(① 막힘)다 — 시도 기억은 진짜 파일 저장소다.
     * 회차 유료 요청 상한은 운영 기본(10 = 한 벌 5 + 같은 회차 재시도 5). 한 번 전부 막힌 글은 그 뒤 회차에 재시도 없이 한 벌만 보낸다.
     */
    const DPUB = Date.parse('2026-12-17T05:00:00.000Z') // 14:00 KST
    const DPOOL = Array.from({ length: 25 }, (_, i) => `P${30 + i}`)
    const DX = 'cmw9deferx0001xm0aaaaaaaa1'
    const DY = 'cmw9defery0001xm0bbbbbbbb2'
    const runCap = commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0
    /** 공개 + 5분부터 러너 주기마다 · 공개 + 8시간까지 */
    const ticks = (from: number): number[] => {
      const out: number[] = []
      for (let t = from + 5 * MIN; t <= from + THREAD_DEADLINE_MS; t += RUNNER_GAP_MINUTES * MIN) out.push(t)
      return out
    }
    const deferReplay = async (posts: readonly SourcePost[], until: number = DPUB + THREAD_DEADLINE_MS) => {
      const store = createAttemptStore({ dir: freshDir() })
      const db = makeDb()
      const source = sourceOf(posts, DPOOL.map((c) => persona(c)))
      const calls: { atMs: number; postId: string }[] = []
      const reports: { atMs: number; lines: readonly string[]; targets: number; providerCalls: number }[] = []
      for (const t of ticks(DPUB).filter((x) => x <= until)) {
        const r = await runCommentLoop({
          prisma: db.prisma, now: new Date(t), env: ENV, live: true, source, canon,
          makeGenerate: () => async ({ input }) => { calls.push({ atMs: t, postId: input.post.id }); return { ok: true, text: BODY, errorCode: null } },
          generation: { ok: true, reason: '' }, runRequestCap: runCap, attemptStore: store,
        })
        reports.push({ atMs: t, lines: r.lines, targets: r.targets, providerCalls: r.providerCalls })
      }
      return { calls, reports, store, bypass: db.bypass }
    }
    const offsetsOf = (calls: readonly { atMs: number }[]): number[] => [...new Set(calls.map((c) => (c.atMs - DPUB) / MIN))]
    const perRunOf = (calls: readonly { atMs: number }[]): string => offsetsOf(calls).map((m) => calls.filter((c) => c.atMs === DPUB + m * MIN).length).join(',')
    /** 🔴 메인 판정(2026-12-17) — 막힌 글 한 편이 8시간에 쓰는 유료 요청 상한 */
    const BLOCKED_POST_8H_MAX = 40

    // ① 한 글 · 8시간 내내 전부 막힘 → 미룸 표대로만 다시 고른다
    {
      const r = await deferReplay([postAt(DX, DPUB, '동네 산책')])
      const onX = r.calls.filter((c) => c.postId === DX)
      const offsets = offsetsOf(onX)
      const noDeferRuns = ticks(DPUB).length
      console.log(`     R-2① 막힌 글 한 편 · 8시간 — 유료 요청 ${onX.length}회 · 회차 ${offsets.length}번(공개 뒤 ${offsets.join(' · ')}분) · 미룸이 없으면 ${noDeferRuns}회차 × ${runCap} = ${noDeferRuns * runCap}회`)
      check('🔴 🔴 R-2① 막힌 글은 미룸 표대로만 다시 고른다 — 공개 뒤 5 · 15(1번 막힘 → 다음 회차) · 45(2번 → 30분) · 165 · 285 · 405분(3번부터 → 2시간)',
        offsets.join(',') === '5,15,45,165,285,405', offsets.join(','))
      check(`🔴 🔴 R-2① 한 편의 8시간 유료 요청 ≤ ${BLOCKED_POST_8H_MAX} — 첫 회차만 한 벌 + 재시도(10) · 그 뒤 5회차는 한 벌(5)씩 = 35 (미룸이 없으면 48회차 × 10 = 480)`,
        onX.length <= BLOCKED_POST_8H_MAX && onX.length === 35 && perRunOf(onX) === '10,5,5,5,5,5' && runCap === 10 && noDeferRuns === 48,
        `${onX.length} · 회차별 ${perRunOf(onX)}`)
      const skipped = r.reports.filter((x) => x.lines.some((l) => l.startsWith('재시도 건너뜀 — 앞 회차에서도 후보가 전부 관문에 막힌 글 1편')))
      check('🟢 R-2① 재시도를 건너뛴 회차는 이유 한 줄을 남긴다 — 둘째 회차부터 5번', skipped.length === 5, `${skipped.length}`)
      const deferredRuns = r.reports.filter((x) => x.lines.some((l) => l.startsWith('막힌 글 미룸 1편 — 글 cmw9defe 관문 막힘')))
      check('🟢 R-2① 미룬 회차는 이유 한 줄을 남긴다(글 id 앞 8자 · 막힌 회차 수 · 다시 고르는 KST 시각) · 유료 호출 0',
        deferredRuns.length === r.reports.length - 6 && deferredRuns.every((x) => x.providerCalls === 0 && x.targets === 0)
        && deferredRuns.some((x) => x.lines.some((l) => l.includes('관문 막힘 2회 · 14:45 KST 부터'))),
        deferredRuns[0]?.lines.find((l) => l.startsWith('막힌 글 미룸')) ?? '')
      check('🔴 R-2① Gate 우회 0 · 가짜 DB 읽기 밖 접근 0', r.bypass.length === 0, r.bypass.join(','))
    }

    // ② 미룬 글은 회차 상한을 먹지 않는다 — 같은 회차의 새 글(막힌 적 없음)이 한 벌 + 재시도 한 벌을 다 쓴다
    {
      // Y 는 X 의 둘째 회차(+15)에 공개된다(읽는 시간 약 6분이라 그 회차엔 아직 대상 밖) — +25 회차에 X 는 미뤄져 있다(+45 까지)
      const Y_PUB = DPUB + 15 * MIN
      const r = await deferReplay([postAt(DX, DPUB, '동네 산책'), postAt(DY, Y_PUB, '오늘 저녁 반찬')], DPUB + 25 * MIN)
      const at25 = r.calls.filter((c) => c.atMs === DPUB + 25 * MIN)
      check('🔴 🔴 R-2② 미룬 글(X)은 그 회차 대상에서 빠지고 막힌 적 없는 새 글(Y)은 재시도 그대로 — 회차 상한 10 을 다 쓴다(라운드 1 5 + 재시도 5)',
        at25.length === runCap && at25.every((c) => c.postId === DY), at25.map((c) => c.postId.slice(0, 9)).join(','))
      const at5 = r.calls.filter((c) => c.atMs === DPUB + 5 * MIN)
      check('🟢 R-2② 대조 — 미루기 전(+5)에는 X 가 그 회차 상한을 쓴다', at5.length === runCap && at5.every((c) => c.postId === DX))
      const at15 = r.calls.filter((c) => c.atMs === DPUB + 15 * MIN)
      check('🔴 R-2② 한 번 막힌 X 는 둘째 회차(+15)에 한 벌(5)만 — 재시도 없음', at15.length === 5 && at15.every((c) => c.postId === DX), `${at15.length}`)
    }

    // ③ 실회원 글도 같은 미룸을 탄다
    {
      const member: SourcePost = {
        ...postAt(DX, DPUB, '동네 산책'), source: 'USER', authorPersonaCode: null,
        author: { providerId: 'kakao', isAdmin: false, accountCount: 1 },
      }
      const r = await deferReplay([member])
      const offsets = offsetsOf(r.calls)
      check('🔴 🔴 R-2③ 실회원 글의 첫 댓글도 같은 미룸 · 같은 재시도 건너뜀 — 회차 6번 · 35회',
        offsets.join(',') === '5,15,45,165,285,405' && r.calls.length === 35, `${offsets.join(',')} · ${r.calls.length}`)
    }

    // ④ 순수 판정 — 「전부 관문에 막힘」만 센다 · 표 · 만료
    {
      const e = (o: Partial<AttemptEntry> & { attemptedAtMs: number; personaCode: string }): AttemptEntry => ({
        postId: 'pz', reactionRole: 'other', postPublishedAtMs: DPUB, step: 'ENQUEUE_BLOCKED', failedGates: ['⑤:review'],
        blockCodes: ['GATE_NOT_FULL_PASS'], ...o,
      })
      const t1 = DPUB + 10 * MIN
      const t2 = DPUB + 20 * MIN
      const t3 = DPUB + 30 * MIN
      const one = [e({ attemptedAtMs: t1, personaCode: 'P1' }), e({ attemptedAtMs: t1, personaCode: 'P2' })]
      const two = [...one, e({ attemptedAtMs: t2, personaCode: 'P3' })]
      const three = [...two, e({ attemptedAtMs: t3, personaCode: 'P4' })]
      check('🔴 R-2④ 표 — 1번 막힘 → 미루지 않음 · 2번 → 마지막 + 30분 · 3번 → 마지막 + 2시간',
        BLOCKED_POST_DEFER_MS.join(',') === `0,${30 * MIN},${120 * MIN}`
        && blockedPostDeferrals(one, t1 + MIN).size === 0
        && blockedPostDeferrals(two, t2 + MIN).get('pz')?.notBeforeMs === t2 + 30 * MIN
        && blockedPostDeferrals(two, t2 + 30 * MIN).size === 0
        && blockedPostDeferrals(three, t3 + MIN).get('pz')?.notBeforeMs === t3 + 120 * MIN
        && blockedPostDeferrals(three, t3 + MIN).get('pz')?.blockedRuns === 3)
      const mixed = [...one, e({ attemptedAtMs: t2, personaCode: 'P3' }), e({ attemptedAtMs: t2, personaCode: 'P4', step: 'PROVIDER_FAILED', failedGates: [], blockCodes: [] })]
      const started = [...one, e({ attemptedAtMs: t2, personaCode: 'P3', step: 'STARTED', failedGates: [], blockCodes: [] })]
      const otherCode = [...one, e({ attemptedAtMs: t2, personaCode: 'P3', blockCodes: ['DUPLICATE_QUEUE'] })]
      check('🔴 R-2④ 관문 막힘 말고 다른 것이 섞인 회차는 세지 않는다 — provider 실패 · 시작 기록만 · 다른 적재 사유',
        blockedPostDeferrals(mixed, t2 + MIN).size === 0 && blockedPostDeferrals(started, t2 + MIN).size === 0
        && blockedPostDeferrals(otherCode, t2 + MIN).size === 0)
      check('🔴 R-2④ 기억이 끝나면(공개 + 8시간) 미룸도 끝난다 · 다른 글은 미루지 않는다',
        blockedPostDeferrals(three, DPUB + THREAD_DEADLINE_MS + 1).size === 0
        && blockedPostDeferrals([...three, e({ postId: 'other', attemptedAtMs: t3, personaCode: 'P9', step: 'ENQUEUED', failedGates: [], blockCodes: [] })], t3 + MIN).size === 1)
      const onlyMixed = mixed.filter((x) => x.attemptedAtMs === t2)
      check('🔴 R-2④ 재시도 건너뜀 대상 — 전부 막힌 회차가 한 번이라도 있던 글만(미룸이 풀린 뒤에도) · 섞인 회차만 있던 글 · 다른 글 · 기억 밖은 아니다',
        [...previouslyBlockedPostIds(one, t1 + MIN)].join(',') === 'pz'
        && previouslyBlockedPostIds(two, t2 + 30 * MIN).has('pz') && blockedPostDeferrals(two, t2 + 30 * MIN).size === 0
        && previouslyBlockedPostIds(onlyMixed, t2 + MIN).size === 0
        && !previouslyBlockedPostIds([...one, e({ postId: 'other', attemptedAtMs: t1, personaCode: 'P9', step: 'ENQUEUED', failedGates: [], blockCodes: [] })], t1 + MIN).has('other')
        && previouslyBlockedPostIds(three, DPUB + THREAD_DEADLINE_MS + 1).size === 0)
    }
  }

  // ── 첫 댓글 사람 순서 — 카드 identity 의 존재 곡선(지금 KST 시) 정렬 키 · 아무도 빼지 않는다 (2026-12-22 존재 곡선) ──
  {
    const now = PUBLISHED_MS + 15 * MIN // 14:35 KST
    const posts = [postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')]
    const codesOf = async (personas: readonly SourcePersona[]): Promise<string[]> => (await materializeTargets({
      source: autoLaneTargetSource(sourceOf(posts, personas), now), limit: 5, nowMs: now,
    })).targets.map((t) => t.target.facts.personaCode)
    // 기대 순서 — 러너가 카드 identity 로 존재 변수를 만들고 지금 KST 시의 p 로 정렬 키를 세운다(planner 와 같은 씨앗)
    const orderOf = (identityOf: (code: string) => unknown): string[] => [...POOL].sort((x, y) =>
      presenceRankKey(unitOf('first-persona', TARGET_ID, x), presenceOf(presenceParamsOf(identityOf(x), x), kstHourOf(now)))
      - presenceRankKey(unitOf('first-persona', TARGET_ID, y), presenceOf(presenceParamsOf(identityOf(y), y), kstHourOf(now))))
    const plain = await codesOf(POOL.map((c) => persona(c)))
    const plainWant = orderOf(() => persona('x').identity)
    check('🔴 첫 댓글 순서 = 카드 identity 존재 곡선의 정렬 키 순서(같은 원형이면 씨앗 · 이동 · 진폭으로)',
      plain.join(',') === plainWant.join(','), `${plain.join(',')} · 기대 ${plainWant.join(',')}`)
    // 한 사람만 전업(14시 p 0.7) · 나머지는 직장인(14시 p 0.15) — 기대 순서가 옛 순서와 달라지는 배치를 계산으로 고른다
    const configOf = (home: string) => (c: string): Record<string, unknown> => ({ ...(persona(c).identity as object), workStatus: c === home ? '전업' : '직장인' })
    const home = POOL.find((h) => orderOf(configOf(h)).join(',') !== plain.join(',')) ?? ''
    const ordered = await codesOf(POOL.map((c) => ({ ...persona(c), identity: configOf(home)(c) })))
    check('🔴 카드 identity 를 바꾸면 순서가 존재 곡선대로 바뀐다 · 아무도 빠지지 않는다',
      home !== '' && ordered.join(',') === orderOf(configOf(home)).join(',') && ordered.join(',') !== plain.join(',') && ordered.length === plain.length,
      `전업 ${home} · 옛 ${plain.join(',')} → ${ordered.join(',')}`)
  }

  // ── 같은 Persona 의 다른 허용 role 은 별 조합 — planner feasible 단계에서 정확한 조합만 뺀다 ──
  {
    const posts = [postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')]
    // 🔴 planner 가 먼저 고르는 역할(몫에 비해 가장 덜 쓰인 것 — 이력 0 이면 몫이 큰 other)을 이미 보낸 조합으로 둔다
    const attempted = new Set([dedupKeyOf(TARGET_ID, 'P14', 'other')])
    const mat = await materializeTargets({
      source: autoLaneTargetSource(sourceOf(posts, [persona('P14')]), PUBLISHED_MS + 15 * MIN), limit: 6,
      nowMs: PUBLISHED_MS + 15 * MIN, attemptedCombos: attempted,
    })
    const roles = mat.targets.map((t) => t.target.facts.reactionRole)
    check('🔴 같은 Persona 의 다른 허용 role 은 별 조합 — other 만 빠지고 다른 role 로 이어진다',
      roles.length > 0 && !roles.includes('other') && mat.targets.every((t) => t.target.facts.personaCode === 'P14')
      && mat.counts.attemptExcluded >= 1, `roles ${roles.join(',')} · 제외 ${mat.counts.attemptExcluded}`)
    const plain = await materializeTargets({
      source: autoLaneTargetSource(sourceOf(posts, [persona('P14')]), PUBLISHED_MS + 15 * MIN), limit: 6,
      nowMs: PUBLISHED_MS + 15 * MIN,
    })
    check('🟢 기억을 넘기지 않으면 옛 동작 그대로 — 제외 0', plain.counts.attemptExcluded === 0 && plain.targets.length > 0)
  }

  // ── 방금 탈락한 Persona 는 다음 글의 1번이 아니다 — 탈락도 차례를 쓴 것으로 센다(격리가 아니라 순서) ──
  {
    const OTHER_POST = 'post-earlier'
    const now = PUBLISHED_MS + 15 * MIN
    const entry = (step: AttemptEntry['step']): AttemptEntry => ({
      postId: OTHER_POST, personaCode: 'P14', reactionRole: 'empathy', postPublishedAtMs: PUBLISHED_MS - 20 * MIN,
      attemptedAtMs: PUBLISHED_MS - 10 * MIN, step, failedGates: step === 'ENQUEUE_BLOCKED' ? ['⑦:regenerate'] : [], blockCodes: [],
    })
    const failed = failedAttemptCounts([entry('ENQUEUE_BLOCKED')], now)
    check('🔴 탈락 시도만 센다 — 적재는 세지 않고(댓글 수가 이미 센다) · 기억이 끝나면 사라진다',
      failed.get('P14') === 1 && failedAttemptCounts([entry('ENQUEUED')], now).size === 0
      && failedAttemptCounts([entry('ENQUEUE_BLOCKED')], PUBLISHED_MS - 20 * MIN + WINDOW_MS + 1).size === 0)
    const firstOf = async (recentFailedAttempts?: ReadonlyMap<string, number>) => (await materializeTargets({
      source: autoLaneTargetSource(sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], [persona('P14'), persona('P15')]), now), limit: 6,
      nowMs: now, ...(recentFailedAttempts === undefined ? {} : { recentFailedAttempts }),
    })).targets[0]?.target.facts.personaCode
    const before = await firstOf()
    const after = await firstOf(failed)
    check('🔴 방금 탈락한 Persona 는 다음 글의 1번으로 다시 서지 않는다(뒤로 갈 뿐 빠지지 않는다)',
      before === 'P14' && after === 'P15', `기억 없음 1번 ${before} · 탈락 기억 뒤 1번 ${after}`)
    const loopSrc = readFileSync('scripts/lib/persona-comment-loop.mts', 'utf-8')
    check('🔴 회차가 탈락 기억을 planner 줄 세우기에 넘긴다(미리보기 · 생성 둘 다)',
      loopSrc.split('recentFailedAttempts: failedAttemptCounts(').length === 3)
  }

  // ── B·C. 가능한 조합이 하나뿐인 글 — 소진되면 유료 호출 0 · 자정을 넘겨도 기억 유지 · 발행+8시간 뒤 만료 ──
  {
    const ONLY = 'empathy'
    const oneCombo = persona('P14', COMMENT_REACTION_ROLES.filter((r) => r !== ONLY))
    const KST_2350 = Date.parse('2026-11-01T14:50:00.000Z') // 23:50 KST
    const posts = [postAt(TARGET_ID, KST_2350, '밤 산책')]
    const source = sourceOf(posts, [oneCombo])
    const dir = freshDir()
    const store = createAttemptStore({ dir })
    const db = makeDb()
    const sent: Sent[] = []
    const r1 = await runRound({ round: 1, nowMs: KST_2350 + 5 * MIN, source, store, db, sent })
    const r2 = await runRound({ round: 2, nowMs: KST_2350 + 30 * MIN, source, store, db, sent }) // 00:20 KST — 날짜가 바뀌었다
    check('🔴 B 소진 — 1회차는 유일한 조합을 보내고, 2회차는 새 조합이 없어 provider 0 · 반복 0',
      sent.length === 1 && r1.providerCalls === 1 && r2.providerCalls === 0, `보냄 ${sent.length} · ${r1.providerCalls}/${r2.providerCalls}`)
    check('🔴 B 소진 — 이유를 말한다(generationSkipped · 줄)',
      (r2.generationSkipped ?? '').includes('새 조합이 없다') && r2.lines.some((l) => l.includes('이미 보낸 조합 1건 제외')),
      `${r2.generationSkipped} · ${r2.lines.join(' / ')}`)
    check('🔴 C 자정 — 23:50 발행 글의 기억이 다음날 00:20 에도 유지된다(KST 날짜가 아니라 발행+8시간)',
      new Date(KST_2350 + 30 * MIN).toISOString().slice(0, 13) === '2026-11-01T15' // 00:20 KST = 11-02
      && r2.attemptExcluded === 1 && r2.sweepBefore !== null && r2.sweepAfter !== null)
    const exp = KST_2350 + WINDOW_MS
    const at = (ms: number) => { const r = store.read(ms); return r.ok ? r.entries.length : -1 }
    check('🔴 C 만료 — 발행+8시간까지(포함) 유지, 1ms 뒤 만료', at(exp) === 1 && at(exp + 1) === 0, `${at(exp)} / ${at(exp + 1)}`)
    check('🔴 C 만료 — 같은 store 에 만료 뒤 새 유효 entry 를 쓰면 실제 파일에 새 entry 만 남는다(만료 기억을 턴다)', (() => {
      // 🔴 recordOutcomes([]) 는 no-op 이라 털기를 증명하지 못한다 — 실제 쓰기(recordStart)로 본다
      const before = (JSON.parse(readFileSync(store.path, 'utf-8')).entries as { postId: string }[]).map((e) => e.postId)
      const next = { postId: 'p-next', personaCode: 'P01', reactionRole: 'empathy', postPublishedAtMs: exp - 5 * MIN, attemptedAtMs: exp + 2, step: 'STARTED' as const, failedGates: [], blockCodes: [] }
      const w = store.recordStart(next, exp + 2)
      const kept = (JSON.parse(readFileSync(store.path, 'utf-8')).entries as { postId: string }[]).map((e) => e.postId)
      const reread = store.read(exp + 2)
      return before.length === 1 && before[0] === TARGET_ID && w.ok
        && kept.length === 1 && kept[0] === 'p-next' && reread.ok && reread.entries.length === 1
    })())
    check('🔴 G 우회 0 — 소진·자정 회차도 가짜 DB 의 읽기 밖 접근 0', db.bypass.length === 0, db.bypass.join(','))
  }

  // ── D. 파일 없음 = 정상 빈 기억 ──
  {
    const store = createAttemptStore({ dir: join(freshDir(), 'not-created-yet') })
    const r = store.read(PUBLISHED_MS)
    check('🟢 D 파일이 없다 → 정상 빈 기억(ok · missing · 0건)', r.ok && r.missing && r.entries.length === 0)
    const db = makeDb(); const sent: Sent[] = []
    const rep = await runRound({
      round: 1, nowMs: PUBLISHED_MS + 15 * MIN, store, db, sent,
      source: sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], [persona('P14')]),
    })
    check('🟢 D 파일이 없어도 첫 회차는 평소처럼 보낸다 · 경고 0', rep.providerCalls > 0 && rep.attemptWarnings.length === 0 && existsSync(store.path))
  }

  // ── E. 손상 · 스키마 불일치 · 읽기 실패 → 첫 댓글 유료 생성 0 · sweep 은 돈다 · 경고 ──
  {
    const good = { postId: 'p1', personaCode: 'P01', reactionRole: 'empathy', postPublishedAtMs: PUBLISHED_MS, attemptedAtMs: PUBLISHED_MS + MIN, step: 'STARTED', failedGates: [], blockCodes: [] }
    const bad: [string, (dir: string) => void][] = [
      ['JSON 손상', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), '{"version":1,"entries":[')],
      ['버전 불일치', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 2, entries: [] }))],
      ['entries 가 배열 아님', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: {} }))],
      ['항목에 본문 키가 끼어듦', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, text: '후보 본문' }] }))],
      ['step 이 계약 밖', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, step: 'DONE' }] }))],
      ['실패 관문이 자유 문장', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, failedGates: ['후보 본문이 이상함'] }] }))],
      ['시각이 문자열', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, postPublishedAtMs: 'x' }] }))],
      ['시도 시각이 발행 시각보다 이름', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, attemptedAtMs: PUBLISHED_MS - 1 }] }))],
      ['시도 시각이 발행+8시간을 1ms 넘김', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [{ ...good, attemptedAtMs: PUBLISHED_MS + WINDOW_MS + 1 }] }))],
      ['같은 조합이 두 줄', (d) => writeFileSync(join(d, ATTEMPT_JOURNAL_FILE), JSON.stringify({ version: 1, entries: [good, { ...good, attemptedAtMs: PUBLISHED_MS + 2 * MIN, step: 'ENQUEUE_BLOCKED' }] }))],
      ['읽기 실패(경로가 디렉터리)', (d) => mkdirSync(join(d, ATTEMPT_JOURNAL_FILE))],
    ]
    for (const [label, arrange] of bad) {
      const dir = freshDir(); arrange(dir)
      const store = createAttemptStore({ dir })
      const db = makeDb(); const sent: Sent[] = []
      const rep = await runRound({
        round: 1, nowMs: PUBLISHED_MS + 15 * MIN, store, db, sent,
        source: sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], POOL.map((c) => persona(c))),
      })
      check(`🔴 🔴 E ${label} → 유료 provider 0 · sweep 앞뒤로 실행 · 경고 · 생성 건너뜀 이유`,
        sent.length === 0 && rep.providerCalls === 0 && rep.outcome === 'RAN'
        && rep.sweepBefore !== null && rep.sweepAfter !== null && db.calls.sweepFind === 2
        && rep.attemptWarnings.length === 1 && rep.attemptWarnings[0]!.includes('유료 생성은 0')
        && (rep.generationSkipped ?? '').includes('시도 기억을 읽지 못했다') && db.bypass.length === 0,
        `보냄 ${sent.length} · 경고 ${rep.attemptWarnings.length} · ${rep.generationSkipped}`)
      // 🔴 안내는 실제 동작만 말한다 — 손상 JSON 은 시간이 지나도 읽기 실패가 계속되므로 자동 복구를 암시하면 안 된다
      check(`🔴 E ${label} → 경고는 로그 줄(lines)에 한 번만 · 자동 복구를 암시하지 않고 복구 전까지 0 이라고만 말한다`,
        rep.lines.filter((l) => l === rep.attemptWarnings[0]).length === 1
        && rep.attemptWarnings[0]!.includes('복구되기 전까지') && !/window\s*가\s*지난|비운다/.test(rep.attemptWarnings[0]!),
        rep.attemptWarnings[0] ?? '(경고 없음)')
    }
    // 같은 읽기 실패에서 dry-run 도 경고를 보인다(쓰지 않는다)
    const dir = freshDir(); bad[0]![1](dir)
    const dry = await runCommentLoop({
      prisma: makeDb().prisma, now: new Date(PUBLISHED_MS + 15 * MIN), env: ENV, live: false,
      source: sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], [persona('P14')]), canon,
      makeGenerate: () => { throw new Error('dry-run 에서 생성기를 만들면 안 된다') },
      generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: createAttemptStore({ dir }),
    })
    check('🟢 E dry-run — 읽기 실패 경고를 보이되 쓰지 않는다(provider 0 · 파일 그대로)',
      dry.outcome === 'DRY_RUN' && dry.attemptWarnings.length === 1 && readFileSync(join(dir, ATTEMPT_JOURNAL_FILE), 'utf-8') === '{"version":1,"entries":[')
    check('🔴 E dry-run — 경고도 lines 에 한 번만 실린다', dry.lines.filter((l) => l === dry.attemptWarnings[0]).length === 1)

    // 🔴 시각 스키마 경계 — 런타임이 쓰는 [발행, 발행+8시간](양끝 포함)은 유효하고, 한 칸 밖은 SCHEMA_MISMATCH 다
    const parseAt = (attemptedAtMs: number, extra: readonly object[] = []) =>
      parseAttemptJournal(JSON.stringify({ version: 1, entries: [{ ...good, attemptedAtMs }, ...extra] }))
    check('🟢 E 시각 경계 — 발행 시각 · 발행+61분 · 발행+8시간 정각은 유효',
      parseAt(PUBLISHED_MS).ok && parseAt(PUBLISHED_MS + 61 * MIN).ok && parseAt(PUBLISHED_MS + WINDOW_MS).ok)
    const early = parseAt(PUBLISHED_MS - 1)
    const late = parseAt(PUBLISHED_MS + WINDOW_MS + 1)
    const dup = parseAt(PUBLISHED_MS + MIN, [{ ...good, attemptedAtMs: PUBLISHED_MS + 2 * MIN }])
    const otherRole = parseAt(PUBLISHED_MS + MIN, [{ ...good, reactionRole: 'question' }])
    check('🔴 E 시각 범위 밖(발행 전 · +8시간 1ms 초과)과 같은 조합 중복은 SCHEMA_MISMATCH · 다른 role 은 별 조합이라 유효',
      !early.ok && early.code === 'SCHEMA_MISMATCH' && !late.ok && late.code === 'SCHEMA_MISMATCH'
      && !dup.ok && dup.code === 'SCHEMA_MISMATCH' && otherRole.ok)
  }

  // ── E-2. 손상본은 8시간 동안 fail-closed, 그 뒤 격리 보존 + 새 장부로 자동 복구 ──
  {
    const dir = freshDir()
    const path = join(dir, ATTEMPT_JOURNAL_FILE)
    writeFileSync(path, '{oops')
    utimesSync(path, new Date(PUBLISHED_MS), new Date(PUBLISHED_MS))
    const store = createAttemptStore({ dir })
    const fresh = store.read(PUBLISHED_MS + WINDOW_MS)
    check('🔴 E-2 손상 직후 8시간 경계까지는 fail-closed · 격리 0',
      !fresh.ok && fresh.code === 'JSON_INVALID' && existsSync(path)
      && !existsSync(join(dir, ATTEMPT_JOURNAL_CORRUPT_FILE)))

    const later = PUBLISHED_MS + WINDOW_MS + 86_400_000
    const previewDir = freshDir()
    const previewPath = join(previewDir, ATTEMPT_JOURNAL_FILE)
    writeFileSync(previewPath, '{expired-corrupt')
    utimesSync(previewPath, new Date(PUBLISHED_MS), new Date(PUBLISHED_MS))
    const preview = await runCommentLoop({
      prisma: makeDb().prisma, now: new Date(later), env: ENV, live: false,
      source: sourceOf([postAt(TARGET_ID, later - 10 * MIN, '동네 산책')], [persona('P14')]), canon,
      makeGenerate: () => { throw new Error('preview에서 생성기를 만들면 안 된다') },
      generation: { ok: true, reason: '' }, runRequestCap: COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, attemptStore: createAttemptStore({ dir: previewDir }),
    })
    check('🔴 E-2 만료된 손상 장부여도 dry-run preview는 격리·초기화·새 파일 write 0',
      preview.outcome === 'DRY_RUN' && preview.providerCalls === 0
      && readFileSync(previewPath, 'utf-8') === '{expired-corrupt'
      && readdirSync(previewDir).join(',') === ATTEMPT_JOURNAL_FILE,
      readdirSync(previewDir).join(','))
    const db = makeDb(); const sent: Sent[] = []
    const rep = await runRound({
      round: 1, nowMs: later, store, db, sent,
      source: sourceOf([postAt(TARGET_ID, later - 10 * MIN, '동네 산책')], POOL.map((c) => persona(c))),
    })
    const restored = store.read(later)
    check('🔴 E-2 8시간이 지난 손상본 → 격리 보존 · 새 장부 유효 · 새 글 provider 재개',
      sent.length > 0 && rep.providerCalls > 0 && restored.ok && existsSync(path)
      && existsSync(join(dir, ATTEMPT_JOURNAL_CORRUPT_FILE)),
      `보냄 ${sent.length} · provider ${rep.providerCalls} · 파일 ${readdirSync(dir).join(',')}`)
    check('🔴 E-2 복구는 구조화 경고 한 번 · 본문/경로 노출 0',
      rep.attemptWarnings.length === 1 && rep.attemptWarnings[0]!.includes('격리하고 빈 장부로 복구')
      && rep.lines.filter((line) => line === rep.attemptWarnings[0]).length === 1
      && !rep.attemptWarnings[0]!.includes(BODY.slice(0, 10)) && !rep.attemptWarnings[0]!.includes(dir),
      rep.attemptWarnings.join(' / '))

    const oldCorrupt = (targetDir: string): string => {
      const target = join(targetDir, ATTEMPT_JOURNAL_FILE)
      writeFileSync(target, '{oops')
      utimesSync(target, new Date(PUBLISHED_MS), new Date(PUBLISHED_MS))
      return target
    }
    {
      const statDir = freshDir(); const statPath = oldCorrupt(statDir)
      const r = createAttemptStore({ dir: statDir, ops: { statSync: (p) => {
        if (p === statPath) throw Object.assign(new Error('x'), { code: 'EIO' })
        return statSync(p)
      } } }).read(later)
      check('🔴 E-2 손상 시각 stat 실패 → 자동 비우기 0 · 원본 유지 · fail-closed',
        !r.ok && r.reason.includes('손상 시각 확인 실패 EIO') && existsSync(statPath)
        && !existsSync(join(statDir, ATTEMPT_JOURNAL_CORRUPT_FILE)))
    }
    {
      const renameDir = freshDir(); const renamePath = oldCorrupt(renameDir)
      const r = createAttemptStore({ dir: renameDir, ops: { renameSync: () => {
        throw Object.assign(new Error('x'), { code: 'EIO' })
      } } }).read(later)
      check('🔴 E-2 손상본 rename 실패 → 자동 비우기 0 · 원본 유지 · fail-closed',
        !r.ok && r.reason.includes('손상본 격리 실패 EIO') && existsSync(renamePath)
        && !existsSync(join(renameDir, ATTEMPT_JOURNAL_CORRUPT_FILE)))
    }
    {
      const resetDir = freshDir(); oldCorrupt(resetDir)
      const r = createAttemptStore({ dir: resetDir, ops: { writeSync: () => {
        throw Object.assign(new Error('x'), { code: 'ENOSPC' })
      } } }).read(later)
      check('🔴 E-2 격리 뒤 새 장부 쓰기 실패(ENOSPC) → 그 회차만 fail-closed · 손상본 보존 · 정본 장부 없음',
        !r.ok && r.code === 'READ_FAILED' && r.reason.includes('새 장부 쓰기 실패 ENOSPC')
        && existsSync(join(resetDir, ATTEMPT_JOURNAL_CORRUPT_FILE)) && !existsSync(join(resetDir, ATTEMPT_JOURNAL_FILE)))
      // 프로세스가 죽은 뒤와 같다 — 메모리 상태 없이 새 인스턴스가 정본 없음 + 격리본을 본다
      const previewBefore = readdirSync(resetDir).sort().join(',')
      const preview = createAttemptStore({ dir: resetDir }).read(later + 1, { repair: false })
      check('🔴 E-2 그 상태의 preview(repair:false) → 닫힌 채 write 0',
        !preview.ok && preview.code === 'READ_FAILED' && readdirSync(resetDir).sort().join(',') === previewBefore)
      const failedAgain = createAttemptStore({ dir: resetDir, ops: { writeSync: () => {
        throw Object.assign(new Error('x'), { code: 'ENOSPC' })
      } } }).read(later + 2)
      check('🔴 E-2 새 인스턴스 재시도도 ENOSPC 면 그 회차만 실패 · 정본 없음 · 격리본 그대로',
        !failedAgain.ok && failedAgain.reason.includes('재생성 실패 ENOSPC')
        && !existsSync(join(resetDir, ATTEMPT_JOURNAL_FILE)) && existsSync(join(resetDir, ATTEMPT_JOURNAL_CORRUPT_FILE)))
      const second = createAttemptStore({ dir: resetDir }).read(later + 3)
      check('🔴🔴 E-2 디스크가 회복된 뒤 새 인스턴스 live 읽기 → 빈 장부를 다시 만들고 진행 · 격리본 한 개 보존',
        second.ok && second.entries.length === 0 && second.warning !== undefined
        && readFileSync(join(resetDir, ATTEMPT_JOURNAL_FILE), 'utf-8') === serializeAttemptJournal([])
        && readdirSync(resetDir).sort().join(',') === [ATTEMPT_JOURNAL_FILE, ATTEMPT_JOURNAL_CORRUPT_FILE].sort().join(','),
        second.ok ? readdirSync(resetDir).join(',') : second.reason)
      const resumed = createAttemptStore({ dir: resetDir })
      const db = makeDb(); const sent: Sent[] = []
      const rep2 = await runRound({
        round: 1, nowMs: later + 4, store: resumed, db, sent,
        source: sourceOf([postAt(TARGET_ID, later - 10 * MIN, '동네 산책')], POOL.map((c) => persona(c))),
      })
      check('🔴 E-2 복구된 장부로 다음 회차 첫 댓글 provider 재개', rep2.providerCalls > 0 && sent.length > 0,
        `provider ${rep2.providerCalls} · 보냄 ${sent.length}`)
    }
    {
      // 격리본 mtime 이 8시간 window 안이면(그 안의 시도를 모른다) 정본이 없어도 새 장부를 만들지 않는다
      const recentDir = freshDir()
      const recentCorrupt = join(recentDir, ATTEMPT_JOURNAL_CORRUPT_FILE)
      writeFileSync(recentCorrupt, '{oops')
      utimesSync(recentCorrupt, new Date(later - 10 * MIN), new Date(later - 10 * MIN))
      const r = createAttemptStore({ dir: recentDir }).read(later)
      check('🔴 E-2 격리본이 8시간 window 안이면 정본 없음이어도 fail-closed · write 0',
        !r.ok && r.reason.includes('8시간 window 안') && readdirSync(recentDir).join(',') === ATTEMPT_JOURNAL_CORRUPT_FILE)
    }
    {
      const boundedDir = freshDir()
      for (let i = 0; i < 3; i += 1) {
        oldCorrupt(boundedDir)
        const recovered = createAttemptStore({ dir: boundedDir }).read(later + i)
        if (!recovered.ok) break
      }
      const files = readdirSync(boundedDir).sort()
      check('🔴 E-2 반복 손상 격리본은 현재·직전 두 개만 보존한다',
        files.length === 3 && files.includes(ATTEMPT_JOURNAL_FILE)
        && files.includes(ATTEMPT_JOURNAL_CORRUPT_FILE)
        && files.includes(ATTEMPT_JOURNAL_PREVIOUS_CORRUPT_FILE), files.join(','))
    }
  }

  // ── F. 시작 기록의 atomic write 실패 → provider 0 · 원본 그대로 · 임시 파일 정리 ──
  {
    const fails: [string, Partial<AttemptFsOps>][] = [
      ['rename 실패', { renameSync: () => { throw Object.assign(new Error('x'), { code: 'EIO' }) } }],
      ['임시 파일 열기 실패', { openSync: (p, f, m) => { if (String(p).endsWith('.tmp')) throw Object.assign(new Error('x'), { code: 'EACCES' }); return openSync(p, f, m) } }],
      ['쓰기 실패', { writeSync: () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }) } }],
      ['fsync 실패', { fsyncSync: () => { throw Object.assign(new Error('x'), { code: 'EIO' }) } }],
      // 🔴 writeSync 가 던지지 않고 "일부만 썼다 / 하나도 못 썼다" 고 돌아오는 경우 — 성공으로 세면 잘린 파일이 rename 된다
      ['0 byte 쓰기', { writeSync: () => 0 }],
      ['부분 쓰기 뒤 진전 없음', (() => {
        let first = true
        return { writeSync: (fd: number, b: Uint8Array, off: number, len: number) => {
          if (!first) return 0
          first = false
          return writeSync(fd, b, off, Math.max(1, Math.floor(len / 2)))
        } }
      })()],
      ['요청보다 많이 썼다고 보고', { writeSync: (_fd: number, _b: Uint8Array, _off: number, len: number) => len + 1 }],
    ]
    for (const [label, ops] of fails) {
      const dir = freshDir()
      const seed = createAttemptStore({ dir })
      const e0 = { postId: 'other', personaCode: 'P01', reactionRole: 'empathy', postPublishedAtMs: PUBLISHED_MS, attemptedAtMs: PUBLISHED_MS + MIN, step: 'STARTED' as const, failedGates: [], blockCodes: [] }
      seed.recordStart(e0, PUBLISHED_MS + MIN)
      const before = readFileSync(seed.path, 'utf-8')
      const store = createAttemptStore({ dir, ops })
      const db = makeDb(); const sent: Sent[] = []
      const rep = await runRound({
        round: 1, nowMs: PUBLISHED_MS + 15 * MIN, store, db, sent,
        source: sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], POOL.map((c) => persona(c))),
      })
      check(`🔴 🔴 F 시작 기록 ${label} → provider 0 · 호출 수 0 · 경고 · 원본 그대로 · 임시 파일 없음`,
        sent.length === 0 && rep.providerCalls === 0 && rep.attemptWarnings.some((w) => w.includes('시도 기록을 남기지 못했다'))
        && rep.outcomes.length === 1 && rep.outcomes[0]!.step === 'ATTEMPT_BLOCKED'
        && readFileSync(seed.path, 'utf-8') === before && readdirSync(dir).length === 1 && rep.sweepAfter !== null,
        `보냄 ${sent.length} · 결과 ${rep.outcomes.map((o) => o.step).join(',')} · 파일 ${readdirSync(dir).join(',')}`)
    }
    // 🟢 부분 쓰기는 offset 을 전진시켜 끝까지 쓰면 정상이다 — 7바이트씩만 받아도 온전한 파일이 남는다
    {
      const dir = freshDir()
      let calls = 0
      const chunked = createAttemptStore({ dir, ops: { writeSync: (fd, b, off, len) => { calls += 1; return writeSync(fd, b, off, Math.min(7, len)) } } })
      const e0 = { postId: 'other', personaCode: 'P01', reactionRole: 'empathy', postPublishedAtMs: PUBLISHED_MS, attemptedAtMs: PUBLISHED_MS + MIN, step: 'STARTED' as const, failedGates: [], blockCodes: [] }
      const w = chunked.recordStart(e0, PUBLISHED_MS + MIN)
      check('🟢 F 부분 쓰기(7바이트씩) → 끝까지 쓴다 · 파일이 온전하다 · 임시 파일 없음',
        w.ok && calls > 1 && readFileSync(chunked.path, 'utf-8') === serializeAttemptJournal([e0])
        && readdirSync(dir).length === 1, `쓰기 호출 ${calls}`)
    }
    // 결과 갱신만 실패 — 조용히 사라지지 않고, 시작 기록이 남아 같은 조합은 다시 가지 않는다
    const dir = freshDir()
    let renames = 0
    const flaky = createAttemptStore({ dir, ops: { renameSync: (a, b) => {
      renames += 1
      // 1회차의 시작 기록 5건은 통과, 그 뒤(결과 갱신)만 실패
      if (renames > 5) throw Object.assign(new Error('x'), { code: 'EIO' })
      renameSync(a, b)
    } } })
    const source = sourceOf([postAt(TARGET_ID, PUBLISHED_MS, '동네 산책')], POOL.map((c) => persona(c)))
    const db = makeDb(); const sent: Sent[] = []
    const r1 = await runRound({ round: 1, nowMs: PUBLISHED_MS + 15 * MIN, source, store: flaky, db, sent })
    const afterFail = createAttemptStore({ dir }).read(PUBLISHED_MS + 16 * MIN)
    check('🔴 F 결과 갱신 실패 → 경고가 남고 · 시작 기록(STARTED)은 그대로',
      r1.providerCalls === 5 && r1.attemptWarnings.some((w) => w.includes('시도 결과를 갱신하지 못했다'))
      && afterFail.ok && afterFail.entries.length === 5 && afterFail.entries.every((e) => e.step === 'STARTED'),
      `${r1.providerCalls} · ${r1.attemptWarnings.join('/')}`)
    const r2 = await runRound({ round: 2, nowMs: PUBLISHED_MS + 35 * MIN, source, store: createAttemptStore({ dir }), db, sent })
    const keys = sent.map(keyOfSent)
    check('🔴 F 결과 갱신이 실패했어도 같은 조합은 다시 가지 않는다(STARTED 가 막는다)',
      r2.providerCalls > 0 && new Set(keys).size === keys.length, `${keys.length} / distinct ${new Set(keys).size}`)
  }

  // ── G. 구조 — 첫 댓글 lane 에만 · 진입점과 production 이 같은 store · 후속 댓글 무관 ──
  {
    const loopSrc = readFileSync('scripts/lib/persona-comment-loop.mts', 'utf-8')
    const entrySrc = readFileSync('scripts/persona-comment-loop.mts', 'utf-8')
    const followSrc = readFileSync('scripts/lib/persona-comment-followup-run.mts', 'utf-8')
    check('🔴 G 진입점은 커널 lease 증명(proof)에서 만든 저장소를 runCommentLoop 에 넘긴다',
      /attemptStore:\s*attemptStoreInLease\(proof\)/.test(entrySrc) && /attemptStore:\s*AttemptStore/.test(loopSrc))
    // 🔴 경고는 lines 한 길로만 찍힌다 — 진입점이 attemptWarnings 를 다시 돌며 찍으면 launchd 로그에 같은 줄이 두 번 남는다
    check('🔴 G 진입점은 attemptWarnings 를 다시 출력하지 않는다(개수만 요약 줄에 싣는다)',
      !/of\s+report\.attemptWarnings/.test(entrySrc) && /attemptWarnings=\$\{report\.attemptWarnings\.length\}/.test(entrySrc))
    // 🔴 (2026-11-13 H1) 추가 댓글은 시도 기억을 쓰되 **다른 lane 파일**이다 — 첫 댓글 저장소 · 첫 댓글 lease 생성자를 쓰지 않는다
    check('🔴 G 추가 댓글(followup)은 첫 댓글 시도 기억을 쓰지 않는다(다른 lane 저장소만)',
      !/attemptStoreInLease\(/.test(followSrc.replace(/followupAttemptStoreInLease\(/g, ''))
      && !followSrc.includes('first-comment-attempts') && /i\.store\.lane !== 'followup'/.test(followSrc)
      && /attemptStore:\s*followupAttemptStoreInLease\(proof\)/.test(entrySrc))
    check('🔴 G 전용 파일 이름 — 비용 장부(persona-comment-ledger)와 다른 디렉터리·이름',
      ATTEMPT_JOURNAL_FILE === 'first-comment-attempts.v1.json' && !commentLoopLedgerDir().includes('persona-comment-loop'))
  }

  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}

// ── ⑥ 막힘 건수가 runner 로그 줄에 실린다 — 이름 글자 0 · 관측만(2026-12-10 D-1) ──
{
  const SECRET_MEMBER = '봄뜰합성회원'
  const hit = checkCommentCandidate({
    personaCode: 'P05', text: `${SECRET_MEMBER}님 말씀이 맞아요`, sourceTexts: ['아무 관계 없는 원문 한 줄입니다 길게 적어 둡니다'],
    knownNames: [SECRET_MEMBER],
  })
  const clean = checkCommentCandidate({
    personaCode: 'P05', text: '그 말씀이 맞아요', sourceTexts: ['아무 관계 없는 원문 한 줄입니다 길게 적어 둡니다'], knownNames: [SECRET_MEMBER],
  })
  const note = nameMixNoteOf(hit.gates)
  check('🔴 ⑥ 막힘 → 건수 한 줄(회원 1 · Persona 호명 0)', note === '⑥ 닉네임 혼입 회원 1 · Persona 호명 0', note)
  check('⑥ 통과 → 빈 줄(로그에 아무것도 더하지 않는다)', nameMixNoteOf(clean.gates) === '')
  check('🔴 ⑥ detail 꼴이 바뀌어 이름이 섞여도 로그에는 이름 0(숫자만 다시 읽는다)',
    !nameMixNoteOf([{ gate: '⑥', outcome: 'regenerate', detail: `${SECRET_MEMBER} 이 들어 있다` }]).includes(SECRET_MEMBER))
  const plan = { gates: hit.gates } as unknown as Parameters<typeof outcomeLineOf>[0]['plan']
  const o = { personaCode: 'P05', postId: 'post-d1-0000', step: 'ENQUEUE_BLOCKED' as const, reason: '관문 [⑥:regenerate]', plan }
  const first = outcomeLineOf(o)
  const follow = followupOutcomeLineOf(o)
  check('🔴 첫 댓글 runner 결과 줄에 ⑥ 건수', first.endsWith(' · ⑥ 닉네임 혼입 회원 1 · Persona 호명 0') && !first.includes(SECRET_MEMBER), first)
  check('🔴 추가 댓글 runner 결과 줄에 ⑥ 건수', follow.endsWith(' · ⑥ 닉네임 혼입 회원 1 · Persona 호명 0') && !follow.includes(SECRET_MEMBER), follow)
  check('⑥ 이 막지 않은 줄은 옛 모양 그대로',
    outcomeLineOf({ ...o, plan: null }) === '   P05 → 글 post-d1- · ENQUEUE_BLOCKED — 관문 [⑥:regenerate]'
    && followupOutcomeLineOf({ ...o, plan: null }) === '   추가 P05 → 글 post-d1- · ENQUEUE_BLOCKED — 관문 [⑥:regenerate]')
  // 🔴 만든 것과 연결된 것은 다르다 — 두 회차가 실제로 이 줄 함수로 찍는다(두 라운드 · 추가 댓글)
  const loopLib = readFileSync('scripts/lib/persona-comment-loop.mts', 'utf-8')
  const followLib = readFileSync('scripts/lib/persona-comment-followup-run.mts', 'utf-8')
  check('🔴 첫 댓글 두 라운드가 outcomeLineOf 로 찍는다 · 추가 댓글 회차가 followupOutcomeLineOf 로 찍는다',
    loopLib.split('lines.push(outcomeLineOf(o))').length - 1 === 2
    && followLib.includes('for (const o of gen.outcomes) lines.push(followupOutcomeLineOf(o))'))
}

// ── 막힘 사유 한 줄 — 관문 [⑤:regenerate(…)] · 코드 · 개수 · 정책명만(2026-12-17 · 리듬 3판 S5) ──
{
  const SRC = ['오늘 동네를 한 바퀴 걸었어요. 바람이 선선했어요.']
  const copy = checkCommentCandidate({ personaCode: 'P05', text: SRC[0]!, sourceTexts: SRC, knownNames: [] })
  // 🔴 금지어는 이 파일에 쓰지 않는다 — 정본 목록에서 하나를 꺼낸다
  const BANNED = BRAND_BANNED_WORDS[1]
  const brand = checkCommentCandidate({ personaCode: 'P05', text: `${BANNED} 분들 힘내세요`, sourceTexts: SRC, knownNames: [] })
  const notesOf = (gates: readonly { gate: string; outcome: string; detail: string }[]): string[] =>
    gates.filter((g) => g.outcome !== 'pass').map(gateBlockNoteOf)
  check('🔴 진짜 관문 사유가 줄에 실린다 — ① 연속 일치 · ⑤ 브랜드 금지어 개수(낱말 자체는 싣지 않는다)',
    notesOf(copy.gates).includes('①:regenerate(20자 이상 연속 일치)')
    && notesOf(brand.gates).includes('⑤:regenerate(브랜드 금지어 1)') && !notesOf(brand.gates).join(',').includes(BANNED),
    `${notesOf(copy.gates).join(',')} | ${notesOf(brand.gates).join(',')}`)
  check('🔴 ⑦ 사유 — 근거 없는 경험 종류 · 확인 범위 문구는 그대로',
    gateBlockNoteOf({ gate: '⑦', outcome: 'regenerate', detail: '근거 없는 자기 경험 1건 (HEALTH)' }) === '⑦:regenerate(근거 없는 자기 경험 1건 (HEALTH))'
    && gateBlockNoteOf({ gate: '⑦', outcome: 'notRun', detail: 'identity · 개인 No-Go 없음 — 가족 경유 진술 · 공통 금지만 확인' })
      === '⑦:notRun(identity · 개인 No-Go 없음 — 가족 경유 진술 · 공통 금지만 확인)')
  check('🔴 정책 낱말 밖 한글 · 따옴표 · 긴 detail 은 싣지 않는다 — (사유 모양 밖)',
    gateBlockNoteOf({ gate: '⑤', outcome: 'regenerate', detail: '오늘 동네를 걸었어요' }) === '⑤:regenerate(사유 모양 밖)'
    && gateBlockNoteOf({ gate: '③', outcome: 'review', detail: '"walk"' }) === '③:review(사유 모양 밖)'
    && gateBlockNoteOf({ gate: '①', outcome: 'regenerate', detail: 'x'.repeat(121) }) === '①:regenerate(사유 모양 밖)')
  check('🔴 ⑨ 는 갈래 이름만 — 걸린 낱말(출처 이름일 수 있다)은 0',
    gateBlockNoteOf({ gate: '⑨', outcome: 'reject', detail: '출처 호칭 — 가나다카페' }) === '⑨:reject(출처 호칭)'
    && gateBlockNoteOf({ gate: '⑨', outcome: 'reject', detail: '가나다카페' }) === '⑨:reject(사유 모양 밖)')
  check('⑥ · ⑧ · 빈 detail 은 옛 모양(관문:결과) — 건수 · 원인 축은 러너 줄이 따로 붙인다',
    gateBlockNoteOf({ gate: '⑥', outcome: 'regenerate', detail: '닉네임 혼입 1건 (회원 1 · Persona 호명 0)' }) === '⑥:regenerate'
    && gateBlockNoteOf({ gate: '⑧', outcome: 'notRun', detail: '대조 발화 부족 — 표본 1 (최소 5)' }) === '⑧:notRun'
    && gateBlockNoteOf({ gate: '②', outcome: 'review', detail: '' }) === '②:review')
  const pipelineSrc = readFileSync('scripts/lib/persona-comment-pipeline.ts', 'utf-8')
  check('🔴 적재 막힘 줄이 이 함수로 찍는다(만든 것 ≠ 연결된 것)',
    pipelineSrc.includes(".filter((x) => x.outcome !== 'pass').map(gateBlockNoteOf)"))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
console.log('🔴 DB 0 · 실제 provider 0 · 운영 장부·env 0\n')
process.exit(fail === 0 ? 0 : 1)
