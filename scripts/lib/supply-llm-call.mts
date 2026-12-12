/**
 * 🔴 **공급의 모든 provider 요청이 지나가는 한 자리** (2026-09-17).
 *
 * 🔴 **무엇을 하는가**
 *    ① 보내기 전에 공식 `count_tokens` 로 입력 토큰을 **계산**한다 (무료)
 *    ② 그 값과 `max_tokens` 로 **예약액**을 내고, 오늘 남은 여력과 대조한다
 *    ③ 모자라거나 모르면 **요청을 보내지 않는다** — fetch 가 나가지 않는다
 *    ④ 보냈으면 응답의 `usage` 로 **정산**한다. 사용량을 모르면 예약을 풀지 않는다
 *
 * 🔴 **무엇을 하지 않는가 — "오늘 과금이 한도를 넘지 않는다" 는 보장.**
 *    ① `count_tokens` 는 공식 문서가 **estimate** 라고 적은 값이다
 *    ② 이미 보낸 요청의 과금은 취소할 수 없다
 *    ③ 이 장부는 **로컬 공급 회차**만 센다 — 다른 경로의 호출은 보이지 않는다
 *    그래서 이것을 `요청 전 차단`이라고 부른다. `예산 초과 방지`라고 쓰지 않는다.
 *
 * 🔴 **예산 금액을 코드가 정하지 않는다.** env 가 없으면 `null` 이고, 그러면 보류다.
 *    "일단 이 정도" 를 기본값으로 넣으면 아무도 정하지 않은 숫자가 운영값이 된다.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import {
  classifyReservations, judgeSettle, judgeSpend, ledgerDateOf, previousLedgerDate, runPaidCountOf, tallyOf,
  type BlockCode, type BudgetEnvSource, type BudgetLimits, type LedgerEntry, type LedgerStage,
  type OpenReservation, type SpendProtect,
} from '../../src/lib/llm-ledger'
import { runTokenShadowFromEnv } from './supply-lease.mjs'
import { shadowTagOf } from '../../src/lib/supply-run-token'
import {
  LAUNCHD_LABEL_ENV, SCHEDULED_COST_LOOKBACK_DAYS, SUPPLY_PROCESS_LAUNCHD_LABEL,
  activeSlotAt, missingTodayLedgerVerdict, slotHistoryFrom, supplyRunKindOf,
  supplySpendProtectAt, type SlotHistory, type SupplyRunKind,
} from '../../src/lib/supply-scheduled-reserve'
import { PRICING_VERSION, costOf, reserveOf } from '../../src/lib/llm-pricing'
import {
  addOpenReservation, appendLedgerLine, canonicalLedgerDir, clearOpenReservation, defaultLedgerDir, ledgerPathOf,
  openReservationsPathOf, pidAlive, readLedgerDay, readLedgerRun, readOpenReservations,
  readSettleHold, sameRealDir, settleHoldPathOf, supplyLedgerDirError, withLedgerLock,
  type LedgerRead, type OpenRead, type SettleHold,
} from './llm-ledger-store.mjs'
import {
  THINKING_LEVEL_UNSUPPORTED, callProvider, countInputTokens, failure, type LlmResponse, type ProviderModel,
} from './voice-m3-provider.mjs'
import { thinkingLevelVerdict, type ThinkingLevel } from '../../src/lib/provider-thinking-contract'
import { kstDateString } from '../../src/lib/release-canary'
import { providerCreditExhausted } from '../../src/lib/content-core/generation-failure'
import { alertDueToday } from '../../src/lib/naver-member-gate'
import { COMMENT_LEDGER_DIR_NAME, writeSettleHold } from './llm-ledger-store.mjs'
import { buildMessage, kstNow, send } from './slack-notify.mjs'
import { apiModelIdFor } from './voice-m3-contract.mjs'
import { runClockFrom } from './run-clock.mjs'
import { usesSupplyCostEnvelope } from '../../src/lib/supply-cost-envelope'
import {
  ACTIVE_RECOVERY_DATE_ENV, ACTIVE_RECOVERY_PAID_CUTOFF_MINUTE_KST,
  ACTIVE_RECOVERY_START_MINUTE_KST, kstMinuteOf,
} from '../../src/lib/stage-active-recovery'
import { validateStageRecoveryRuntimeEnv } from './stage-recovery-intent.mjs'

export function stageRecoveryProviderBoundaryReason(i: {
  env: Readonly<Record<string, string | undefined>>
  at: Date
  token: ReturnType<typeof runTokenShadowFromEnv>
  home?: string
}): string | null {
  const recoveryDate = (i.env[ACTIVE_RECOVERY_DATE_ENV] ?? '').trim()
  if (recoveryDate === '') return null
  try { validateStageRecoveryRuntimeEnv(i.env, i.at, i.home) } catch (e) {
    return `제한 복구 intent·nonce·마감 검증 실패 — ${e instanceof Error ? e.message : 'unknown'}`
  }
  if (i.token.ok !== true || i.token.trigger !== 'recovery' || i.token.launchTrigger !== 'recovery'
    || i.token.absorbedTrigger !== null || i.token.pass !== 0) {
    return '제한 복구 실행 token이 유일한 첫 회차를 증명하지 못한다'
  }
  const minute = kstMinuteOf(i.at)
  if (kstDateString(i.at) !== recoveryDate
    || minute < ACTIVE_RECOVERY_START_MINUTE_KST
    || minute >= ACTIVE_RECOVERY_PAID_CUTOFF_MINUTE_KST) {
    return `제한 복구 ${recoveryDate}의 유료 요청 시작 창 07:00~07:30이 끝났다`
  }
  return null
}

/** 🔴 차단된 요청이 돌려주는 오류 코드 머리 — 호출부가 provider 오류와 구분할 수 있게 한다 */
export const LEDGER_BLOCKED = 'LEDGER_BLOCKED'

/** env 이름. 🔴 값이 아니라 이름이다 */
export const BUDGET_ENV = {
  dailyUsd: 'SORAN_LLM_DAILY_BUDGET_USD',
  runRequestCap: 'SORAN_LLM_RUN_REQUEST_CAP',
  headroomMultiplier: 'SORAN_LLM_RESERVE_HEADROOM',
} as const

function numEnv(env: NodeJS.ProcessEnv, name: string, opts: { integer?: boolean } = {}): number | null {
  const raw = (env[name] ?? '').trim()
  if (raw === '') return null
  const n = Number(raw)
  // 🔴 읽을 수 없는 값을 0 으로 읽지 않는다. 모르면 null 이고, null 이면 보류다
  if (!Number.isFinite(n) || n <= 0) return null
  // 🔴 요청 **수** 상한에 2.5 같은 값이 오면 잘못 쓴 것이다 — 반올림해 넘기지 않는다
  if (opts.integer === true && !Number.isInteger(n)) return null
  return n
}

/**
 * 🔴 **예산은 전부 env 에서 온다. 기본값이 없다.**
 *    하나라도 비어 있으면 그 회차의 유료 요청은 보류된다 — 사람이 정하기 전까지 안 나간다.
 */
export function limitsFromEnv(env: NodeJS.ProcessEnv): BudgetLimits {
  return {
    dailyUsd: numEnv(env, BUDGET_ENV.dailyUsd),
    runRequestCap: numEnv(env, BUDGET_ENV.runRequestCap, { integer: true }),
    headroomMultiplier: numEnv(env, BUDGET_ENV.headroomMultiplier),
  }
}

/**
 * 🔴 **비어 있는 예산 env 의 이름**을 돌려준다 (2026-09-21).
 *
 *    하나라도 비면 그 회차는 **부르기 전에** 멈춰야 한다 — 호출부가
 *    이 목록이 비었는지만 보고 판단한다. 🔴 **값이 아니라 이름만** 돌려준다.
 *
 *    호출부에 흩어져 있던 `=== null` 세 줄을 여기 하나로 모은 이유는,
 *    그 자리에서는 지우거나 뒤집어도 아무 시험이 걸리지 않았기 때문이다.
 */
export function missingBudgetEnvNames(limits: BudgetLimits): string[] {
  const names: string[] = []
  if (limits.dailyUsd === null) names.push(BUDGET_ENV.dailyUsd)
  if (limits.runRequestCap === null) names.push(BUDGET_ENV.runRequestCap)
  if (limits.headroomMultiplier === null) names.push(BUDGET_ENV.headroomMultiplier)
  return names
}

/**
 * 🔴 **사람이 봐야 하는 덮어쓰기 — 돈의 한도(하루 예산 · 예약 여유)뿐이다.**
 *    회차 요청 상한은 공급 처리기가 단계마다 자식 env 로 싣는 값이라(판정 N · 생성 4N) `.env.local` 과 다른 것이 정상이다.
 *    그것까지 경고하면 모든 단계가 한 줄씩 찍어 진짜 오류가 묻힌다.
 */
export function moneyBudgetOverrides<T extends { name: string }>(overrides: readonly T[]): T[] {
  return overrides.filter((o) => o.name !== BUDGET_ENV.runRequestCap)
}

/**
 * 🔴 **예산 env 값의 출처** (2026-09-30) — 순수 함수. `.env.local` 본문을 **받는다**.
 *
 *    `loadEnvLocal` 은 이미 있는 `process.env` 를 덮지 않는다. 그래서 셸에서
 *    `SORAN_LLM_DAILY_BUDGET_USD=5 npx tsx …` 로 띄우면 `.env.local` 의 0.50 이 아니라 5 가 쓰인다 —
 *    2026-09-28 손 실행 9회가 그 길로 예산을 넘겼다(A4 진단 §3). 공급 장부의 판정은 이제
 *    min(env, 계약 천장)이라 덮어써도 천장을 못 넘지만, **덮어썼다는 사실**은 사람이 봐야 한다.
 *    이 함수는 키마다 출처를 가르고, `.env.local` 과 다른 값이면 `overrides` 에 담는다(값은 예산 숫자뿐이다).
 *
 *    `envLocalText === null` — `.env.local` 이 없다(→ 있는 값은 `process`). `undefined` — 읽지 못했다(→ `unknown`).
 */
export function budgetEnvProvenance(
  env: Readonly<Record<string, string | undefined>>, envLocalText: string | null | undefined,
): { sources: Record<keyof typeof BUDGET_ENV, BudgetEnvSource>; overrides: { name: string; envLocal: string; process: string }[] } {
  const fileVals = new Map<string, string>()
  if (typeof envLocalText === 'string') {
    // 🔴 `loadEnvLocal`(micro-seed-time) 과 같은 규칙으로 읽는다 — 다른 규칙이면 "다르다" 가 거짓이 된다
    for (const line of envLocalText.split('\n')) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line)
      if (m === null) continue
      let v = (m[2] ?? '').trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      fileVals.set(m[1] ?? '', v)
    }
  }
  const same = (a: string, b: string): boolean => {
    const x = Number(a.trim())
    const y = Number(b.trim())
    return a.trim() === b.trim() || (a.trim() !== '' && b.trim() !== '' && Number.isFinite(x) && x === y)
  }
  const sources = {} as Record<keyof typeof BUDGET_ENV, BudgetEnvSource>
  const overrides: { name: string; envLocal: string; process: string }[] = []
  for (const key of Object.keys(BUDGET_ENV) as (keyof typeof BUDGET_ENV)[]) {
    const name = BUDGET_ENV[key]
    const pv = env[name]
    const fv = fileVals.get(name)
    if (pv === undefined || pv.trim() === '') sources[key] = 'missing'
    else if (envLocalText === undefined) sources[key] = 'unknown'
    else if (fv === undefined) sources[key] = 'process'
    else if (same(fv, pv)) sources[key] = 'env.local'
    else {
      sources[key] = 'process-override'
      overrides.push({ name, envLocal: fv, process: pv })
    }
  }
  return { sources, overrides }
}

/** `.env.local` 본문 — 없으면 `null`, 읽지 못하면 `undefined` */
function readEnvLocalText(path: string): string | null | undefined {
  if (!existsSync(path)) return null
  try { return readFileSync(path, 'utf-8') } catch { return undefined }
}

/**
 * 🔴 **시험 격리 표식** (2026-09-30) — 가짜 provider 프로세스만 건다.
 *
 *    공급 세션은 장부 자리가 정본(`canonicalLedgerDir`, 계정 홈)과 실경로로 같아야 요청을 보낸다.
 *    러너를 띄우는 시험은 임시 HOME 장부를 써야 운영 장부를 건드리지 않는다 — 그 시험만 이 표식을 건다.
 *    · 거는 곳: `scripts/lib/fake-provider-hook.mjs`(맨 위, `fetch` 를 가짜로 바꾸는 같은 파일) ·
 *      in-process 검사(`supply:reserve-check`)는 `fetch` 를 가짜로 바꾼 뒤 직접 건다.
 *    · 🔴 이 표식이 걸린 프로세스는 **실제 provider 로 나갈 수 없다**(fetch 가 가짜다). 운영 CLI·lib 는
 *      이 이름을 쓰지 않는다 — `supply:ledger-check` 가 저장소 전체를 훑어 확인한다.
 *    · env 가 아니다 — env 는 셸 한 줄로 넣을 수 있다. 이 표식은 코드(`--import`)로만 걸린다.
 */
export const SUPPLY_LEDGER_ISOLATION_MARK: unique symbol = Symbol.for('soransoran.test.fake-provider-ledger-isolation')

export function ledgerIsolationActive(): boolean {
  return (globalThis as unknown as Record<symbol, unknown>)[SUPPLY_LEDGER_ISOLATION_MARK] === true
}

/**
 * 🔴 **장부 입출력.** 운영은 기본 저장소를 쓰고, 시험이 실패를 주입한다.
 *
 *    이 저장소가 이미 쓰는 방식(`beforeStage` · `exec` 주입)과 같다.
 *    실제 디스크를 망가뜨려 "정산만 실패" 를 만들 방법이 없어서 이 자리를 둔다 —
 *    🔴 **기본값이 진짜 저장소**이고, fixture 가 그것을 확인한다.
 */
export type LedgerIo = {
  withLock: <T>(dir: string, fn: () => T) => T
  readDay: (path: string) => LedgerRead
  readRun: (dir: string, date: string, runId: string) => LedgerRead
  append: (path: string, entry: LedgerEntry) => void
  readHold: (dir: string) => string | null
  writeHold: (dir: string, hold: SettleHold) => void
  /** 🔴 요청 **전에** 남는 예약 목록 — 사후 표식이 실패해도 이것이 남는다 */
  readOpen: (dir: string) => OpenRead
  addOpen: (dir: string, r: OpenReservation) => void
  clearOpen: (dir: string, attemptId: string) => void
  pidAlive: (pid: number) => boolean
  /** 🔴 장부 파일이 있는가 — 공급 장부의 "오늘 파일 없음" 판정. 없으면 `existsSync` */
  exists?: (path: string) => boolean
}

export const REAL_LEDGER_IO: LedgerIo = {
  withLock: withLedgerLock,
  readDay: readLedgerDay,
  readRun: readLedgerRun,
  append: appendLedgerLine,
  readHold: readSettleHold,
  writeHold: writeSettleHold,
  readOpen: readOpenReservations,
  addOpen: addOpenReservation,
  clearOpen: clearOpenReservation,
  pidAlive,
  exists: existsSync,
}

export type SupplyCallInput = {
  stage: LedgerStage
  model: ProviderModel
  systemPrompt: string
  userPayload: string
  maxOutputTokens: number
  timeoutMs: number
  /** Gemini 전용 reasoning 깊이. 생성 계약이 정한 경우에만 전달한다. 모델별 허용값은 `provider-thinking-contract` */
  thinkingLevel?: ThinkingLevel
  /** 🔴 원천 해시(`articleIdHashOf`) — 장부 줄의 `sourceKey`. 원천 밖 요청은 비운다 */
  sourceKey?: string | null
  /** 🔴 JIT 공급 계약 표식 — 그 회차 `workset-v3` 묶음 안 원천일 때만. 장부 줄의 `supplyContract` */
  supplyContract?: string | null
}

export type SupplySessionConfig = {
  runId: string
  /**
   * 장부 디렉터리. 🔴 시험·다른 장부(댓글 루프 · 사후 감사)는 자기 자리를 준다.
   *    비우거나 공급 장부 자리(실경로 비교)를 주면 **공급 장부**다 — 보호·정본 확인·오늘 파일 판정이 켜진다.
   */
  dir?: string
  limits: BudgetLimits
  now?: () => Date
  /** 🔴 시험 전용 주입. 운영은 비워 두고 기본 저장소를 쓴다 */
  io?: LedgerIo
  /**
   * 🔴 **정기 회차 몫 보호** (2026-09-29) — 요청마다 판정 시각으로 부른다.
   *
   *    🔴 **공급 장부(기본 디렉터리)에서는 이 칸을 보지 않는다.** 그 장부는 언제나
   *       `supplyProtectFromEnv` 를 쓴다 — 호출부가 끄거나 바꿀 수 있으면 그것이 우회로다.
   *    다른 디렉터리(댓글 루프 · 사후 감사 · 시험 임시 장부)는 이 칸이 없으면 보호 없음이다.
   */
  protectAt?: (now: Date, ctx: ProtectContext) => ProtectDecision
  /** 예산 출처를 가를 `.env.local` — 없으면 `cwd/.env.local`(`loadEnvLocal` 과 같은 자리). 🔴 시험 전용 */
  envLocalPath?: string
  /**
   * 🔴 **사용량 미상 알림** (2026-10-09 P0) — 없으면 공급 장부는 D100 운영 알림(`slack-notify`)으로 보내고,
   *    다른 장부(댓글 루프 · 사후 감사 · 시험)는 보내지 않는다. 🔴 시험은 여기에 가짜를 준다.
   */
  notify?: UsageUnknownNotify
  /**
   * 🔴 **제공사 선불 크레딧(402) 알림** (2026-12-05). 없으면(`undefined`) 운영 장부(정본 자리의 공급 장부 · 댓글 장부)만
   *    D100 운영 알림으로 보내고, 그 밖(감사 · 임시 장부 · 시험 격리 표식이 걸린 프로세스)은 보내지 않는다. `null` 은 끈다.
   *    🔴 시험은 가짜를 주거나 끈다 — 줄 때는 상태 경로(`creditAlertStatePath`)도 임시 자리로 준다.
   */
  creditNotify?: ProviderCreditNotify | null
  /** 🔴 하루 한 번 상태 파일 — 없으면 정본 공급 장부 옆(`providerCreditAlertStatePath`). 🔴 시험은 `mkdtemp` 자리를 준다 */
  creditAlertStatePath?: string
}

/**
 * 🔴 **사용량 미상 알림 내용 — 회차 · 단계 · 건수 · 추정 예약액만** (2026-10-09 P0).
 *    payload · 원문 · 원천 해시 · 비밀 · 사용자 식별자 칸이 없다.
 *    앞판은 회차 로그의 개수 한 줄뿐이었다 — 2026-10-08 미상 2건이 아무 알림 없이 다음 날 D10 판정을 막았다.
 */
export type UsageUnknownAlert = {
  runId: string
  stage: LedgerStage
  /** 이 회차에서 지금까지 생긴 사용량 미상 건수 */
  count: number
  /** 이번 건의 추정 예약액(USD) — 실제 비용이 아니다 · 모르면 null */
  reservedUsd: number | null
  /** 이 회차 미상 건 추정 예약액 합(USD) — 실제 비용이 아니다 */
  reservedTotalUsd: number
}
export type UsageUnknownNotify = (a: UsageUnknownAlert) => Promise<unknown>

export function usageUnknownAlertMessage(a: UsageUnknownAlert): { severity: 'WARN'; title: string; reason: string; next: string } {
  const usd = (v: number | null): string => (v === null ? '모름' : `$${v.toFixed(4)}`)
  return {
    severity: 'WARN',
    title: '공급 장부 — 제공사 사용량 미상(미정산)',
    reason: `회차 ${a.runId} · 단계 ${a.stage} · 이 회차 미상 ${a.count}건 · 이번 추정 예약액 ${usd(a.reservedUsd)}`
      + ` · 회차 추정 예약액 합 ${usd(a.reservedTotalUsd)} (실제 비용 아님) — 이 회차가 든 cohort 의 승급 공급 비용은 UNKNOWN 이다`,
    next: '실제 금액을 확인해 `npm run supply:ledger-resolve` 로 마감하거나, 이 회차가 3일 cohort 창을 벗어나야 공급 비용 판정이 풀린다',
  }
}

/** 🔴 운영 알림 경로 — `slack-notify.send` 는 어떤 경우에도 throw 하지 않는다 */
export const SLACK_USAGE_UNKNOWN_NOTIFY: UsageUnknownNotify = (a) =>
  send(buildMessage({ ...usageUnknownAlertMessage(a), logPath: undefined }), { dryRun: false })

/**
 * 🔴 **제공사 선불 크레딧 알림** (2026-12-05) — 12-03 13:36 부터 Gemini 생성 호출이 전부 HTTP 402 였는데 3시간 반 동안 알림이 0 이었다.
 *    소진(402)은 하루(KST) 한 번 · 그날 소진 알림 뒤 첫 성공 호출에 「풀림」 한 번. 🔴 금액 · 키 · 원문 · 응답 본문 칸이 없다.
 */
export const PROVIDER_CREDIT_ALERT_KEYS = { exhausted: 'provider-402', resolved: 'provider-402-resolved' } as const
export type ProviderCreditAlert = {
  kind: 'exhausted' | 'resolved'
  /** 그 호출의 결과를 본 시각 */
  at: Date
  stage: LedgerStage
  /** 제공사가 아는 모델 이름(`apiModelIdFor`) */
  model: string
}
/** 🔴 `sent` 가 참일 때만 그날 보낸 것으로 적는다(설정이 없어 못 보냈으면 다음 건이 다시 보낸다) */
export type ProviderCreditNotify = (a: ProviderCreditAlert) => Promise<{ sent: boolean }>

export function providerCreditAlertMessage(a: ProviderCreditAlert): {
  severity: 'BLOCKED' | 'INFO'; title: string; reason: string; next: string
} {
  const where = `단계 ${a.stage} · 모델 ${a.model}`
  return a.kind === 'exhausted'
    ? {
      severity: 'BLOCKED',
      title: 'Gemini 선불 크레딧 소진 — 글 · 댓글 생성이 멈췄다',
      reason: `처음 본 시각 ${kstNow(a.at.getTime())} · ${where} · 제공사 응답 HTTP 402`,
      next: 'AI Studio(ai.studio/projects)에서 충전 — 충전하면 다음 회차가 저절로 다시 고른다',
    }
    : {
      severity: 'INFO',
      title: 'Gemini 선불 크레딧 — 풀림(생성 호출이 다시 성공했다)',
      reason: `처음 성공 시각 ${kstNow(a.at.getTime())} · ${where}`,
      next: '할 일 없음 — 막혀 있던 원천은 다음 회차가 처음처럼 다시 고른다',
    }
}

/** 🔴 운영 알림 경로 — `slack-notify.send` 는 어떤 경우에도 throw 하지 않는다 */
export const SLACK_PROVIDER_CREDIT_NOTIFY: ProviderCreditNotify = async (a) => {
  const r = await send(buildMessage({ ...providerCreditAlertMessage(a), logPath: undefined }), { dryRun: false }) as { sent?: unknown }
  return { sent: r.sent === true }
}

/** 🔴 하루 한 번 상태 파일 — 공급 장부 디렉터리 안(설정 보류 표식 · 열린 예약 목록 옆). 공급 · 댓글 레인이 함께 쓴다 */
export const PROVIDER_CREDIT_ALERT_STATE_FILE = '.provider-credit-alerts.json'
/** 🔴 정본(계정 홈) 자리 — `$HOME` 을 보지 않는다. 계정을 못 읽으면 `null`(→ 알림 상태를 못 적는다 · 그래도 알림은 보낸다) */
export function providerCreditAlertStatePath(canonical: string | null = canonicalLedgerDir()): string | null {
  return canonical === null ? null : join(canonical, PROVIDER_CREDIT_ALERT_STATE_FILE)
}

const sameRealFile = (a: string, b: string): boolean => basename(a) === basename(b) && sameRealDir(dirname(a), dirname(b))

/**
 * 🔴 **시험이 운영 알림 상태 파일에 쓰지 않게 한다.** 시험 격리 표식이 걸린 프로세스(가짜 provider)에서 알림을 켰는데
 *    상태 경로가 운영 자리(또는 모름)면 던진다 — 시험 래퍼가 주입한 경로를 버리면 여기서 멈춘다.
 */
export function assertCreditAlertStatePathAllowed(
  path: string | null, testMode: boolean, operational: string | null = providerCreditAlertStatePath(),
): void {
  if (!testMode) return
  if (path === null || (operational !== null && sameRealFile(path, operational))) {
    throw new Error('🔴 시험 모드에서 운영 알림 상태 파일을 쓰려 했다 — 상태 경로를 임시 자리(mkdtemp)로 주입한다')
  }
}

/**
 * 🔴 **기본 알림을 켜는 장부인가** — 정본 공급 장부 또는 그 옆의 정본 댓글 장부(실경로 비교). 시험 격리 표식이 걸린
 *    프로세스 · 감사 장부 · 임시 장부는 거짓이다.
 */
export function creditAlertDefaultOn(i: { dir: string; testMode: boolean; canonical: string | null }): boolean {
  if (i.testMode || i.canonical === null) return false
  return sameRealDir(i.dir, i.canonical) || sameRealDir(i.dir, join(dirname(i.canonical), COMMENT_LEDGER_DIR_NAME))
}

/** 하루 기록 — 문자열 값만 받는다. 없거나 깨졌으면 빈 기록(→ 보낸다) */
function readCreditAlertState(path: string | null): Record<string, string> {
  if (path === null) return {}
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch { return {} }
}
/** 🔴 임시 파일 → rename. 실패는 삼킨다 — 다음 건이 한 번 더 보낼 뿐이다 */
function writeCreditAlertState(path: string | null, state: Record<string, string>): void {
  if (path === null) return
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, path)
  } catch { /* 알림 상태를 못 적으면 다음 건이 다시 보낸다 */ }
}

/**
 * 보호 판정 한 건. `protect` 가 `null` 이면 보호 없음(공급 장부 밖의 시험·다른 장부 전용).
 * 🔴 `slot` 은 정기 회차의 슬롯 이름 — 장부 줄의 `runSlot` 으로 남아 다음 날의 실측이 된다.
 */
export type ProtectDecision = { kind: SupplyRunKind; why: string; slot?: string | null; protect: SpendProtect | null }

/** 🔴 **보호 판정이 받는 장부 문맥** — 오늘 장부는 **잠금 안에서** 읽은 것이다 */
export type ProtectContext = {
  todayEntries: readonly LedgerEntry[]
  dailyUsd: number | null
  /** 🔴 이 세션을 만든 벽시계 시각 — 회차 시작 시각(잠·늦은 복귀 규칙)의 한쪽 근거 */
  sessionStartedAt: Date
  /** 🔴 회차 시각별 지난 7일 지출 — 세션 시작 때 **한 번** 읽은 것(`slotHistoryOfLedger`). 요청마다 다시 읽지 않는다 */
  slotHistory: SlotHistory
}

/**
 * 🔴 **회차 몫 실측의 입력 — 오늘 앞 `SCHEDULED_COST_LOOKBACK_DAYS` 일 장부** (2026-12-11).
 *
 *    `today` 는 세션 시작의 KST 날짜다(장부 파일 날짜와 같은 달력). 오늘 파일은 넣지 않는다(오늘 몫은 오늘 지출로 정하지 않는다).
 *    · 파일이 없거나 · 깨진 날은 표본이 아니다 — 0 을 넣지 않는다(`slotHistoryFrom`). 지난 장부 하나가 깨져도
 *      회차는 돈다(그날이 빠질 뿐이다). 어제 장부가 깨지면 회차 집계가 따로 `LEDGER_ERROR` 로 멈춘다.
 *    · 세션이 자정을 넘어도 다시 읽지 않는다 — 몫의 근거가 하루 늦을 뿐 금액 규칙은 같다.
 */
export function slotHistoryOfLedger(io: Pick<LedgerIo, 'readDay'>, dir: string, today: string): SlotHistory {
  const days: (readonly LedgerEntry[])[] = []
  let d = today
  for (let i = 0; i < SCHEDULED_COST_LOOKBACK_DAYS; i += 1) {
    d = previousLedgerDate(d)
    const r = io.readDay(ledgerPathOf(dir, d))
    if (r.ok) days.push(r.entries)
  }
  return slotHistoryFrom(days)
}

/**
 * 🔴 **회차 시작 시각** (2026-09-29 3차) — min(부모 `SORAN_RUN_AT`, 세션 생성 시각).
 *
 *    부모(`supply-process`)가 자식에게 넘긴 회차 시각이 있으면 그것도 본다 — 아침 회차에 시작한 부모가
 *    잠들었다 점심 회차 창에서 깨어 **새로 띄운** 초안 자식은 세션 생성 시각만 보면 점심 회차 창
 *    안으로 보인다. 둘 중 **이른 것**을 쓰므로 `SORAN_RUN_AT` 은 판정을 더 엄격하게만 만든다.
 *    🔴 값이 있는데 모양이 틀리면 `null`(모름) → 정기로 인정하지 않는다.
 */
export function runStartedAtOf(env: NodeJS.ProcessEnv, sessionStartedAt: Date): Date | null {
  let parent: Date | null
  try {
    const c = runClockFrom(env)
    parent = c.from === 'parent' ? c.at : null
  } catch {
    return null
  }
  if (!Number.isFinite(sessionStartedAt.getTime())) return null
  return parent !== null && parent.getTime() < sessionStartedAt.getTime() ? parent : sessionStartedAt
}

/**
 * 🔴 **공급 장부의 보호 판정 — 운영 경로는 이것 하나다.**
 *    정기 여부는 launchd 가 넣은 `XPC_SERVICE_NAME` 과 **벽시계**로만 정한다(정본 `supply-scheduled-reserve`).
 *    회차 몫은 그 회차 시각의 7일 실측(평균 × 1.2 · 표본 3 미만은 미측정 = 균등 몫)이다 — 이력은 `ctx.slotHistory`.
 */
export function supplyProtectFromEnv(env: NodeJS.ProcessEnv): (now: Date, ctx: ProtectContext) => ProtectDecision {
  return (now, ctx) => {
    const seam = SUPPLY_PROTECT_TEST_SEAM.clock
    const t = seam?.() ?? now
    return supplySpendProtectAt({
      env, now: t,
      todayEntries: ctx.todayEntries, dailyUsd: ctx.dailyUsd, slotHistory: ctx.slotHistory,
      // 🔴 시험 이음매가 걸리면 시작 시각도 그 시각이다(가짜 provider 프로세스 전용 — 아래 주석)
      runStartedAt: seam === null ? runStartedAtOf(env, ctx.sessionStartedAt) : t,
    })
  }
}

/**
 * 🔴 **시험 전용 이음매 — 보호 판정의 벽시계만** 바꾼다. 운영은 `null`(진짜 시계)이다.
 *
 *    정기 슬롯 창은 벽시계로 판정한다. 러너를 띄우는 시험은 그 시각을 고르지 못하면
 *    하루 중 언제 돌리느냐에 따라 결과가 달라진다. 그래서 `fake-provider-hook` 만 이 칸을 건다
 *    (`FAKE_SUPPLY_PROTECT_NOW`). 🔴 그 훅은 provider 를 가짜로 바꾼다 — 이 칸이 걸린 프로세스는
 *    **실제 유료 요청을 보낼 수 없다.** 운영 경로는 그 훅을 import 하지 않는다.
 *    🔴 실행 종류(라벨)는 바꾸지 않는다 — 라벨은 여전히 진짜 env 에서 온다.
 *    🔴 이 칸이 걸리면 회차 시작 시각도 같은 고정 시각으로 본다 — 부모가 넘긴 진짜 `SORAN_RUN_AT` 과
 *       고정 시각이 창이 달라 모든 fixture 가 손 실행이 되는 것을 막는다. 잠·늦은 복귀 규칙은
 *       이 칸 없이 `supply:reserve-check` 가 세션으로 본다.
 */
export const SUPPLY_PROTECT_TEST_SEAM: { clock: (() => Date) | null } = { clock: null }

/** 회차 집계 — 🔴 사전 계산과 유료 요청을 **따로** 센다 */
export type SessionTally = {
  paid: number
  blocked: number
  countTokens: number
  reservedUsd: number
  settledUsd: number
  usageUnknown: number
  overruns: number
  /** 🔴 정산을 못 적어 보류를 건 횟수 */
  settleHeld: number
  /** 🔴 보류 표식조차 못 쓴 횟수 — 다음 회차가 이 보류를 못 본다 */
  holdWriteFailed: number
  blockedBy: Map<BlockCode, number>
}

/** 요청을 보내지 않았을 때 돌려주는 응답 — 🔴 provider 실패와 같은 모양이라 호출부가 안 바뀐다 */
function blockedResponse(code: BlockCode, reason: string): LlmResponse {
  return {
    ok: false, rawText: '',
    inputTokens: 0, outputTokens: 0,
    finishReason: '', reasoningTokens: null, responseChars: 0, maxTokensReached: false,
    // 🔴 보내지 않았으므로 사용량은 "모름" 이 아니라 **없음**이다. 그래도 0 을 값으로
    //    읽히게 두지 않는다 — 이 건은 장부에서 blocked 로 따로 세어진다
    usageKnown: false, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [],
    errorCode: `${LEDGER_BLOCKED}:${code}`,
    errorMessage: reason,
  }
}

/** 🔴 정산 줄을 적지 못한 건의 원인 코드 — 부르는 쪽이 이것으로 완주 실패를 읽는다 */
export const SETTLE_NOT_RECORDED = 'SETTLE_NOT_RECORDED'

/**
 * 🔴 **응답 + 정산 기록 여부.** 둘을 한 값으로 돌려준다 —
 *    "provider 는 성공했는데 장부에는 안 적혔다" 를 부르는 쪽이 못 보면 안 된다.
 */
export type SupplyCallResult = LlmResponse & {
  settledUsd: number | null
  /** 🔴 정산 줄이 장부에 실제로 적혔는가. `false` 면 그 단계는 완주가 아니다 */
  settlementRecorded: boolean
}

export class SupplyLlmSession {
  readonly runId: string
  readonly dir: string
  readonly limits: BudgetLimits
  private readonly now: () => Date
  private readonly io: LedgerIo
  private readonly notify: UsageUnknownNotify | null
  /** 🔴 제공사 선불 크레딧(402) 알림 — 꺼져 있으면 null */
  private readonly creditNotify: ProviderCreditNotify | null
  private readonly creditStatePath: string | null
  /** 🔴 알림 출처 — 사람이 읽는 판정 · 검사용(`slack` 기본 운영 · `injected` 주입 · `off` 꺼짐) */
  readonly creditAlert: 'slack' | 'injected' | 'off'
  /** 🔴 이 세션의 사용량 미상 추정 예약액 합 — 알림에만 쓴다(실제 비용 아님) */
  private unknownReservedUsd = 0
  /**
   * 🔴 **공급 장부인가** — 정본 자리(계정 홈) 또는 이 프로세스 `$HOME` 의 공급 장부 자리와 **실경로로** 같으면 참.
   *    참이면 ① 호출부 보호 설정을 보지 않고 ② 자리가 정본인지 요청마다 확인하고 ③ 오늘 파일 없음을 판정하고
   *    ④ 적용 한도·출처를 줄에 남긴다. 댓글 루프·사후 감사·시험 임시 장부(다른 자리)는 거짓이다.
   */
  readonly supply: boolean
  /** 🔴 예산 env 출처 — 공급 장부만. 덮어쓴 키가 있으면 세션을 만들 때 한 번 경고한다 */
  readonly budgetEnv: ReturnType<typeof budgetEnvProvenance> | null
  /** 🔴 정기 회차 몫 보호 — 공급 장부면 언제나 켜져 있다 */
  private readonly protectAt: ((now: Date, ctx: ProtectContext) => ProtectDecision) | null
  /** 🔴 회차 몫 실측의 입력 — 세션을 만들 때 한 번 읽는다(보호가 꺼진 장부는 빈 이력) */
  private readonly slotHistory: SlotHistory
  /** 🔴 세션을 만든 벽시계 시각 — 회차 시작 시각의 근거(잠·늦은 복귀 규칙) */
  private readonly createdAt: Date
  /**
   * 🔴 **자연 회차가 출발한 슬롯.** 세션 생성 시각이 아니라 부모 `SORAN_RUN_AT` 을
   *    포함한 최초 회차 시각으로 한 번 고정한다. 값이 있으면 늦게 생성된 자식도
   *    수동 실행으로 강등하지 않고, 원래 슬롯 창 밖에서는 provider 호출을 못 한다.
   */
  private readonly scheduledRunSlot: string | null
  /** 부모가 회차 시각을 주었는데 읽을 수 없으면 손 실행으로 우회하지 않고 모든 유료 호출을 막는다. */
  private readonly scheduledRunOriginError: string | null
  /** 비용 envelope 시행일 전에는 새 producer 경계를 켜지 않아 한 KST 일자에 옛·새 실행을 섞지 않는다. */
  private readonly scheduledWindowGuardActive: boolean
  /** 마지막 판정의 실행 종류 — 사람이 읽는 줄에만 쓴다 */
  private lastKind: ProtectDecision | null = null
  /** 🔴 이 세션의 표식 — pid 가 재사용돼도 갈린다 */
  private readonly sessionId = randomUUID()
  /**
   * 🔴 **정산을 못 적은 순간부터 이 회차의 유료 요청을 멈춘다.**
   *    파일 표식(`settleHoldPathOf`)과 **둘 다** 둔다 — 파일은 재시작을 넘고,
   *    이 플래그는 파일 쓰기마저 실패한 경우에 이 프로세스 안에서라도 막는다.
   */
  private settleFailed: string | null = null
  private readonly t: SessionTally = {
    paid: 0, blocked: 0, countTokens: 0,
    reservedUsd: 0, settledUsd: 0, usageUnknown: 0, overruns: 0,
    settleHeld: 0, holdWriteFailed: 0,
    blockedBy: new Map(),
  }

  constructor(cfg: SupplySessionConfig) {
    this.runId = cfg.runId
    this.dir = cfg.dir ?? defaultLedgerDir()
    this.limits = cfg.limits
    this.now = cfg.now ?? (() => new Date())
    this.createdAt = this.now()
    this.io = cfg.io ?? REAL_LEDGER_IO
    /**
     * 🔴 **공급 장부면 호출부 설정을 보지 않는다.** 판정·초안·댓글 CLI 가 모두 이 장부를 쓴다 —
     *    어느 하나가 보호를 끄는 칸을 가지면 손 실행이 정기 몫을 먹는 길이 다시 열린다.
     *
     * 🔴 **실경로로 비교한다** (2026-09-30). 앞판은 `this.dir === defaultLedgerDir()` 문자열 비교였다 —
     *    끝 `/` 하나, 심볼릭 경로 하나로 거짓이 되어 보호가 꺼지고(`cfg.protectAt ?? null` → 천장 없음)
     *    env 예산만 남았다. 그 비교는 지웠다. 이제 정본(계정 홈) 자리와 이 프로세스 `$HOME` 자리 둘 다와
     *    **실경로**로 대조한다 — 어느 쪽과 같아도 공급 장부이고, 보호는 끌 수 없다.
     */
    const canonical = canonicalLedgerDir()
    this.supply = cfg.dir === undefined
      || sameRealDir(this.dir, defaultLedgerDir())
      || (canonical !== null && sameRealDir(this.dir, canonical))
    const runStartedAt = runStartedAtOf(process.env, this.createdAt)
    const rawParentRunAt = (process.env.SORAN_RUN_AT ?? '').trim()
    // 가짜 provider 시험은 보호 판정의 벽시계를 고정한다. 부모 회차 시각이 없는 시험에 한해
    // 같은 고정 시각을 세션 출발 시각으로 써야 실제 실행 시각에 따라 fixture가 흔들리지 않는다.
    // 부모 SORAN_RUN_AT이 있으면 그 값이 계속 우선하므로 늦은 자연 자식 반례는 느슨해지지 않는다.
    const originAt = rawParentRunAt === '' && SUPPLY_PROTECT_TEST_SEAM.clock !== null
      ? SUPPLY_PROTECT_TEST_SEAM.clock()
      : runStartedAt
    // 시행일 판정은 날짜별 장부 파일 선택과 별개다. 요청 장부 날짜는 아래 `call()`에서
    // `startedAt`으로 딱 한 번 고정하고, 여기서는 세션 기원의 KST 날짜만 읽는다.
    this.scheduledWindowGuardActive = usesSupplyCostEnvelope(kstDateString(originAt ?? this.createdAt))
    const originKind = this.supply && originAt !== null
      ? supplyRunKindOf(process.env, originAt, undefined, undefined, originAt)
      : null
    const launchdSupplyRun = (process.env[LAUNCHD_LABEL_ENV] ?? '').trim() === SUPPLY_PROCESS_LAUNCHD_LABEL
    // 격리 표식은 가짜 provider를 코드로 설치한 시험 프로세스만 켤 수 있다(env로 켤 수 없음).
    // 그 fixture는 실제 launchd 기원이 아니므로 늦은 launchd 차단을 적용하지 않는다.
    this.scheduledRunOriginError = this.supply && rawParentRunAt !== '' && runStartedAt === null
      ? '부모 자연 회차의 SORAN_RUN_AT 을 읽지 못했다 — 손 실행으로 강등하지 않고 유료 요청을 막는다'
      : this.supply && !ledgerIsolationActive() && launchdSupplyRun && originKind?.kind !== 'scheduled'
        ? '공급 launchd 회차가 자연 슬롯 창 밖에서 시작했다 — 수동 실행으로 강등하지 않고 다음 자연 슬롯이 이어받는다'
        : null
    this.scheduledRunSlot = originKind?.kind === 'scheduled' ? originKind.slot : null
    // 🔴 알림 — 주입이 이긴다. 없으면 공급 장부만 운영 알림으로 보낸다(시험 · 다른 장부는 보내지 않는다)
    this.notify = cfg.notify ?? (this.supply ? SLACK_USAGE_UNKNOWN_NOTIFY : null)
    // 🔴 크레딧 알림 — 주입이 이긴다(`null` 은 끈다). 없으면 정본 공급 · 댓글 장부만 운영 알림(시험 격리 프로세스 · 감사 · 임시 장부는 0)
    const testMode = ledgerIsolationActive()
    const creditDefault = creditAlertDefaultOn({ dir: this.dir, testMode, canonical })
    this.creditNotify = cfg.creditNotify !== undefined ? cfg.creditNotify : creditDefault ? SLACK_PROVIDER_CREDIT_NOTIFY : null
    this.creditAlert = cfg.creditNotify !== undefined ? (cfg.creditNotify === null ? 'off' : 'injected') : creditDefault ? 'slack' : 'off'
    this.creditStatePath = cfg.creditAlertStatePath ?? providerCreditAlertStatePath(canonical)
    if (this.creditNotify !== null) assertCreditAlertStatePathAllowed(this.creditStatePath, testMode, providerCreditAlertStatePath(canonical))
    this.protectAt = this.supply
      ? supplyProtectFromEnv(process.env)
      : cfg.protectAt ?? null
    // 🔴 세션 시작의 KST 날짜(`kstDateString` = 장부 날짜와 같은 달력) — 요청 장부 날짜는 `call()` 의 startedAt 으로 한 번만 정한다
    this.slotHistory = this.protectAt === null ? new Map() : slotHistoryOfLedger(this.io, this.dir, kstDateString(this.createdAt))
    this.budgetEnv = this.supply
      ? budgetEnvProvenance(process.env, readEnvLocalText(cfg.envLocalPath ?? join(process.cwd(), '.env.local')))
      : null
    const moneyOverrides = this.budgetEnv === null ? [] : moneyBudgetOverrides(this.budgetEnv.overrides)
    if (moneyOverrides.length > 0) {
      console.warn(`🔴 예산 env 를 프로세스가 .env.local 과 다르게 덮었다 — ${moneyOverrides
        .map((o) => `${o.name} (.env.local ${o.envLocal} · 프로세스 ${o.process})`).join(' · ')}`
        + ' · 공급 장부 하루 상한은 min(env, 계약 천장) 그대로다 — 장부 줄에 budgetSource=process-override 로 남긴다')
    }
  }

  /**
   * 🔴 **공급 장부 자리가 정본인가** — 요청마다 본다(세션을 만든 뒤 `$HOME` 이 바뀌어도 같은 판정).
   *    시험 격리 표식(가짜 provider 프로세스)이 걸렸을 때만 정본이 아닌 자리(임시 HOME)를 허용한다.
   */
  private ledgerDirError(): string | null {
    if (!this.supply || ledgerIsolationActive()) return null
    return supplyLedgerDirError(this.dir)
  }

  /**
   * 🔴 **오늘 공급 장부 파일이 없을 때** — 잠금 안에서, 오늘 파일에 첫 줄을 적기 **전에** 부른다.
   *    보류면 사유를, 아니면 `null`. 판정 정본은 `missingTodayLedgerVerdict`.
   */
  private missingTodayError(path: string, date: string, startedAt: Date): string | null {
    if (!this.supply || this.protectAt === null) return null
    const exists = this.io.exists ?? existsSync
    if (exists(path)) return null
    let recent = false
    let d = date
    for (let i = 0; i < SCHEDULED_COST_LOOKBACK_DAYS && !recent; i += 1) {
      d = previousLedgerDate(d)
      recent = exists(ledgerPathOf(this.dir, d))
    }
    // 실행 종류만 본다 — 몫 계산은 여기서 쓰지 않는다
    const kind = this.protectAt(startedAt, {
      todayEntries: [], dailyUsd: this.limits.dailyUsd, sessionStartedAt: this.createdAt, slotHistory: this.slotHistory,
    }).kind
    const v = missingTodayLedgerVerdict({ now: startedAt, todayExists: false, recentDaysExist: recent, kind })
    return v.ok ? null : v.reason
  }

  /** 🔴 적용 한도 — 공급 장부 줄에만 싣는다(다른 장부의 줄 모양은 그대로) */
  private budgetTag(protect: SpendProtect | null): Pick<LedgerEntry,
    'budgetDailyUsd' | 'budgetCeilingUsd' | 'budgetCapUsd' | 'budgetSource'> | Record<string, never> {
    if (!this.supply) return {}
    const daily = this.limits.dailyUsd
    const ceiling = protect?.ceilingUsd ?? null
    return {
      budgetDailyUsd: daily,
      budgetCeilingUsd: ceiling,
      budgetCapUsd: daily === null ? null : ceiling === null ? daily : Math.min(daily, ceiling),
      budgetSource: this.budgetEnv?.sources.dailyUsd ?? null,
    }
  }

  get tally(): Readonly<SessionTally> { return this.t }

  /** 사람이 읽는 한 줄 — 🔴 사전 계산과 유료 요청을 섞지 않는다 */
  describe(): string {
    const by = [...this.t.blockedBy.entries()].map(([c, n]) => `${c} ${n}`).join(' · ')
    return [
      `장부 ${this.runId} · 유료 ${this.t.paid}건 · 보류 ${this.t.blocked}건${by === '' ? '' : ` (${by})`}`,
      ...(this.lastKind === null ? [] : [
        `  실행 종류 ${this.lastKind.kind === 'scheduled' ? '정기' : '손 실행'} — ${this.lastKind.why}`
          + (this.lastKind.protect === null ? '' : ` · 🔴 정기 회차 몫을 남긴다: ${this.lastKind.protect.reason}`),
      ]),
      ...(this.supply && this.budgetEnv !== null ? [
        `  적용 한도 — env 하루 예산 ${this.limits.dailyUsd === null ? '없음' : `$${this.limits.dailyUsd}`}`
          + ` (출처 ${this.budgetEnv.sources.dailyUsd})`
          + (this.lastKind?.protect == null ? '' : ` · 천장 ${this.lastKind.protect.ceilingUsd === null ? '없음' : `$${this.lastKind.protect.ceilingUsd}`}`)
          + (moneyBudgetOverrides(this.budgetEnv.overrides).length > 0 ? ' · 🔴 프로세스가 .env.local 예산을 덮었다' : ''),
      ] : []),
      `  사전 계산 ${this.t.countTokens}건 (무료)`,
      `  예약 $${this.t.reservedUsd.toFixed(6)} · 정산 $${this.t.settledUsd.toFixed(6)}`
        + ` · 사용량 미상 ${this.t.usageUnknown}건 · 예약 초과 ${this.t.overruns}건`,
      ...(this.t.settleHeld > 0
        ? [`  🔴 정산을 적지 못해 유료 요청을 멈췄다 ${this.t.settleHeld}건`
          + ` — ${settleHoldPathOf(this.dir)} 을 사람이 확인한다`
          + (this.t.holdWriteFailed > 0 ? ` · 🔴 표식조차 못 쓴 것 ${this.t.holdWriteFailed}건` : '')]
        : []),
      '  🔴 이 숫자는 이 회차가 센 것이다. 제공사 청구서가 정본이다',
    ].join('\n')
  }

  private bump(code: BlockCode): void {
    this.t.blocked += 1
    this.t.blockedBy.set(code, (this.t.blockedBy.get(code) ?? 0) + 1)
  }

  /** 자연 회차와 제한 복구가 자기 유료 시작 창 안에 있는지 요청 경계마다 같은 방식으로 본다. */
  private scheduledWindowClosedReason(at: Date): string | null {
    // 자연 회차 대부분은 recovery env가 없다. 그때는 kernel token shadow를 불필요하게
    // 다시 읽지 않고 기존 자연 슬롯 판정으로 바로 간다.
    if ((process.env[ACTIVE_RECOVERY_DATE_ENV] ?? '').trim() !== '') {
      const recoveryReason = stageRecoveryProviderBoundaryReason({
        env: process.env, at, token: runTokenShadowFromEnv(process.env, at),
      })
      if (recoveryReason !== null) return recoveryReason
    }
    if (!this.scheduledWindowGuardActive) return null
    if (this.scheduledRunOriginError !== null) return this.scheduledRunOriginError
    if (this.scheduledRunSlot === null || activeSlotAt(at)?.label === this.scheduledRunSlot) return null
    return `자연 회차 ${this.scheduledRunSlot} 창이 끝났다 — 새 유료 요청은 다음 자연 슬롯이 이어받는다`
  }

  /**
   * 요청의 끝을 장부에 먼저 적고 열린 예약을 지우는 유일한 출구다.
   * 끝 기록이 실패하면 `clearOpen`에 닿지 않아 예약이 복구 증거로 남는다.
   */
  private writeTerminalAndClearOpen(path: string, attemptId: string, entry: LedgerEntry): void {
    this.io.withLock(this.dir, () => {
      this.write(path, entry)
      this.io.clearOpen(this.dir, attemptId)
    })
  }

  /**
   * 🔴 **요청 하나.** 계산 → 예약 → 생성 → 정산이 전부 여기서 일어난다.
   *
   * 🔴 재시도도 나이 검수도 이 함수를 지난다. 어느 하나가 우회하면
   *    장부는 있는데 막지는 못하는 상태가 된다 — fixture 가 그것을 검사한다.
   */
  /**
   * 🔴 **장부가 정산한 금액을 응답에 실어 보낸다** (2026-09-20).
   *    부르는 쪽이 비용을 **다시 계산하지 않게** 하려는 것이다 — 같은 값을 두 곳에서
   *    계산하면 반드시 어긋난다. 정산하지 못한 건은 `null` 이다(0원이 아니다).
   *
   * 🔴 **정산 줄을 못 적었으면 성공으로 돌려주지 않는다** (2026-09-20 보정).
   *    앞판은 provider 응답이 성공이면 `settledUsd` 까지 그대로 돌려줬다 —
   *    장부에는 그 건이 **미정산으로 남아 있는데** 부르는 쪽은 완주로 읽었다.
   *    그러면 금액을 모르는 글이 후보·캐시·AUTO_ADOPT 까지 갈 수 있다.
   *    🔴 `settlementRecorded` 로 **명시**한다. 부르는 쪽은 이것이 `false` 면
   *       그 단계를 완주로 세지 않는다.
   */
  async call(input: SupplyCallInput): Promise<SupplyCallResult> {
    /**
     * 🔴 **provider 가 받지 않는 thinkingLevel 은 장부에 닿기 전에 거부한다** (2026-10-24 D10 HTTP_400).
     *    `callProvider` 도 같은 판정으로 막지만, 거기까지 가면 예약 줄이 먼저 적혀 미정산이 남는다.
     */
    const thinking = thinkingLevelVerdict(input.model, input.thinkingLevel)
    if (!thinking.ok) {
      return { ...failure(THINKING_LEVEL_UNSUPPORTED, thinking.reason), settledUsd: null, settlementRecorded: false }
    }
    /**
     * 🔴 **정산 실패가 한 번이라도 있으면 더 보내지 않는다.**
     *    사전 계산(무료)조차 하지 않는다 — 어차피 보류될 요청이다.
     */
    if (this.settleFailed !== null) {
      this.bump('SETTLE_ERROR')
      return { ...blockedResponse('SETTLE_ERROR', this.settleFailed), settledUsd: null, settlementRecorded: false }
    }
    /**
     * 🔴 **공급 장부 자리가 정본이 아니면 아무것도 하지 않는다** (2026-09-30) — 사전 계산도, 잠금도, 장부 쓰기도.
     *    `$HOME` 을 바꿔 띄운 손 실행이 빈 장부로 새 예산을 여는 길을 막는다. 그 자리에 줄을 적지도 않는다.
     */
    const dirError = this.ledgerDirError()
    if (dirError !== null) {
      this.bump('LEDGER_ERROR')
      return { ...blockedResponse('LEDGER_ERROR', dirError), settledUsd: null, settlementRecorded: false }
    }
    const startedAt = this.now()
    /**
     * 🔴 **자연 회차의 꼬리 유료 호출을 시작하지 않는다.**
     *
     *    과거에는 정기 회차가 자기 창을 넘겨 돌면 이후 요청을 `manual` 로 재분류해 남은 예산으로
     *    보냈다. 그 요청은 뒤 회차의 몫을 먹으면서 비용과 usageUnknown 만 만들었다. 정기 회차는
     *    자기 창 안에서만 새 요청을 시작하고, 부족분은 다음 정기 회차가 이어받는다. 무료 사전 계산과 장부 write보다 먼저 막는다.
     */
    const startWindowClosed = this.scheduledWindowClosedReason(startedAt)
    if (startWindowClosed !== null) {
      this.bump('SCHEDULED_WINDOW_CLOSED')
      return {
        ...blockedResponse('SCHEDULED_WINDOW_CLOSED', startWindowClosed),
        settledUsd: null,
        settlementRecorded: false,
      }
    }
    /**
     * 🔴 **날짜는 요청을 시작한 때로 고정한다.** 자정을 넘겨 응답이 와도 정산은
     *    예약과 **같은 파일**에 적힌다. 다른 날에 적으면 그날 예약이 영원히 안 풀린다.
     */
    const date = ledgerDateOf(startedAt)
    const path = ledgerPathOf(this.dir, date)
    const attemptId = randomUUID()

    // ── ① 공식 사전 계산 (무료). 🔴 유료 요청 수에 넣지 않는다 ──
    const counted = await countInputTokens({
      model: input.model,
      systemPrompt: input.systemPrompt,
      userPayload: input.userPayload,
      timeoutMs: input.timeoutMs,
    })
    this.t.countTokens += 1
    // countTokens는 무료지만 비동기다. 그 사이 창이 닫혔으면 장부 예약과 provider 호출로 넘어가지 않는다.
    const afterCountWindowClosed = this.scheduledWindowClosedReason(this.now())
    if (afterCountWindowClosed !== null) {
      this.bump('SCHEDULED_WINDOW_CLOSED')
      return {
        ...blockedResponse('SCHEDULED_WINDOW_CLOSED', afterCountWindowClosed),
        settledUsd: null,
        settlementRecorded: false,
      }
    }
    const seq = this.t.paid + this.t.blocked
    try {
      this.io.withLock(this.dir, () => {
        /**
         * 🔴 **오늘 파일에 첫 줄을 적기 전에** 본다 — 이 줄이 파일을 만들면 다음 요청부터는
         *    "있는 파일" 이 되어 규칙이 한 번만 걸린다. 보류면 던지고 아무 줄도 적지 않는다.
         */
        const missing = this.missingTodayError(path, date, startedAt)
        if (missing !== null) throw new Error(missing)
        this.write(path, {
          ...this.base(`${attemptId}-count`, 'countTokens', input, startedAt, seq),
          status: counted.ok ? 'settled' : 'blocked',
          blockCode: counted.ok ? null : 'NO_COUNT',
          countedInputTokens: counted.inputTokens,
          // 🔴 무료다. 0 이 **모름이 아니라 진짜 0** 인 유일한 자리다
          reservedUsd: 0, settledUsd: 0,
          endedAt: this.now().toISOString(),
          errorCode: counted.errorCode,
        })
      })
    } catch (e) {
      // 🔴 장부에 못 적으면 유료 요청으로 넘어가지 않는다
      this.bump('LEDGER_ERROR')
      return {
        ...blockedResponse('LEDGER_ERROR',
          `사전 계산을 장부에 적지 못했다 — ${e instanceof Error ? e.message : 'unknown'}`),
        settledUsd: null, settlementRecorded: false,
      }
    }

    // ── ② 예약액 — 🔴 여유 배수는 호출부(env)가 준다. 코드가 고르지 않는다 ──
    const reserve = counted.inputTokens === null || this.limits.headroomMultiplier === null
      ? { known: false as const, code: 'NO_USAGE' as const, reason: '공식 사전 계산값이나 여유 배수가 없다' }
      : reserveOf({
        model: input.model,
        countedInputTokens: counted.inputTokens,
        maxOutputTokens: input.maxOutputTokens,
        headroomMultiplier: this.limits.headroomMultiplier,
      })

    /**
     * 🔴 **실행 token shadow** (2026-10-12 Batch C1) — 공급 장부만. 잠금 밖에서 한 번 본다(lockf probe 가 장부 잠금을 붙들지 않게).
     *    결과는 줄에 **나란히 적기만** 한다 — 아래 판정(`protectAt` · `judgeSpend`)은 이 값을 받지 않는다.
     */
    const tokenShadow = this.supply ? { runTokenShadow: shadowTagOf(runTokenShadowFromEnv(process.env, startedAt)) } : {}

    // ── ③ 🔴 읽기·판정·예약 기록을 **한 잠금 안에서** 한다 ──
    let verdict: ReturnType<typeof judgeSpend>
    /** 🔴 요청 전 판정이 정한 실행 종류 · 슬롯 — 예약 줄과 정산 줄에 똑같이 남긴다 */
    let tag: { runKind: SupplyRunKind; runSlot: string | null } | null = null
    /** 🔴 요청 전 판정에 적용한 한도 — 예약 줄과 정산 줄에 똑같이 남긴다(접으면 정산 줄이 이긴다) */
    let budget: ReturnType<SupplyLlmSession['budgetTag']> = {}
    try {
      verdict = this.io.withLock(this.dir, () => {
        /**
         * 🔴 **공급 장부면 오늘 파일이 있어야 한다** — 바로 앞 잠금에서 사전 계산 줄을 적었다.
         *    없으면 그 사이 누군가 옮기거나 지운 것이다. 빈 장부(= 사용액 0)로 읽지 않는다.
         */
        const vanished = this.supply && !(this.io.exists ?? existsSync)(path)
        const read: LedgerRead = vanished
          ? { ok: false, reason: '오늘 공급 장부 파일이 사전 계산 줄을 적은 뒤 사라졌다' }
          : this.io.readDay(path)
        /**
         * 🔴 **회차 사용량을 장부에서 센다 — 잠금 안에서.**
         *    메모리 카운터는 판정·생성이 다른 프로세스라 서로를 못 보고,
         *    재시작하면 0 이 되고, 같은 회차가 둘 돌면 각자 자기 것만 센다.
         *    어제 파일도 함께 읽으므로 자정을 넘어도 상한이 초기화되지 않는다.
         */
        const runRead = this.io.readRun(this.dir, date, this.runId)
        /**
         * 🔴 **끝을 기록하지 못한 예약이 있는가** (2026-09-17 2차 보정).
         *    사후 표식이 없어도 이것만으로 막힌다 — 표식 쓰기까지 실패한 경우를 덮는다.
         */
        const openRead = this.io.readOpen(this.dir)
        const split = classifyReservations({
          open: openRead.ok ? openRead.list : [],
          now: startedAt, sessionId: this.sessionId, pid: process.pid, pidAlive: this.io.pidAlive,
        })
        /**
         * 🔴 **정기 회차 몫 — 잠금 안에서, 판정 시각으로 정한다** (2026-09-29).
         *    같은 잠금 안에서 집계·판정·예약 기록이 일어나므로 손 실행과 정기 회차가 동시에 와도
         *    둘이 같은 여력을 두 번 보지 않는다.
         *    🔴 시각은 `startedAt` 이다 — 집계하는 장부 파일(`path`)과 **같은 KST 날짜**여야
         *       자정 경계에서 어제 장부를 오늘 슬롯으로 판정하는 일이 없다.
         */
        const decided = this.protectAt === null ? null : this.protectAt(startedAt, {
          todayEntries: read.ok ? read.entries : [],
          dailyUsd: this.limits.dailyUsd,
          sessionStartedAt: this.createdAt,
          slotHistory: this.slotHistory,
        })
        this.lastKind = decided
        tag = decided === null ? null : { runKind: decided.kind, runSlot: decided.slot ?? null }
        budget = this.budgetTag(decided?.protect ?? null)
        const v = judgeSpend({
          protect: decided?.protect ?? null,
          limits: this.limits,
          tally: read.ok ? tallyOf(read.entries) : tallyOf([]),
          runPaid: runRead.ok ? runPaidCountOf(runRead.entries, this.runId) : 0,
          reserve,
          // 🔴 열린 예약 목록을 못 읽어도 보류다 — 모르면 멈춘다
          ledgerOk: read.ok && runRead.ok && openRead.ok,
          // 🔴 보류 표식도 **잠금 안에서** 본다. 밖에서 보면 그 사이에 걸릴 수 있다
          settleHold: this.io.readHold(this.dir),
          unresolved: split.unresolved,
        })
        this.write(path, {
          ...this.base(attemptId, input.stage, input, startedAt, seq),
          ...(tag ?? {}),
          ...budget,
          ...tokenShadow,
          status: v.ok ? 'reserved' : 'blocked',
          blockCode: v.ok ? null : v.code,
          countedInputTokens: counted.inputTokens,
          reservedUsd: v.ok ? v.reservedUsd : null,
          endedAt: v.ok ? null : this.now().toISOString(),
          errorCode: v.ok ? null : `${LEDGER_BLOCKED}:${v.code}`,
        })
        /**
         * 🔴 **예약을 남기고 나서야 보낸다.** 이 쓰기가 실패하면 `withLock` 이 던지고
         *    요청은 나가지 않는다 — 적지 못할 것을 보내지 않는다.
         */
        if (v.ok) {
          this.io.addOpen(this.dir, {
            attemptId, runId: this.runId, stage: input.stage, date,
            startedAt: startedAt.toISOString(), timeoutMs: input.timeoutMs,
            reservedUsd: v.reservedUsd, pid: process.pid, sessionId: this.sessionId,
          })
        }
        return v
      })
    } catch (e) {
      // 🔴 잠금·기록에 실패하면 **보낸다는 선택지는 없다.** 못 적는 요청은 안 보낸다
      const reason = `장부에 적지 못했다 — ${e instanceof Error ? e.message : 'unknown'}`
      this.bump('LEDGER_ERROR')
      return { ...blockedResponse('LEDGER_ERROR', reason), settledUsd: null, settlementRecorded: false }
    }

    if (!verdict.ok) {
      this.bump(verdict.code)
      return { ...blockedResponse(verdict.code, verdict.reason), settledUsd: null, settlementRecorded: false }
    }

    /**
     * 비동기 countTokens와 장부 잠금 사이에 창이 닫힐 수 있다. provider 직전 다시 보고,
     * 닫혔다면 예약을 blocked 종결 줄로 접은 뒤 열린 예약을 지운다. 이 경계 뒤에는
     * await가 없으므로 같은 JS turn에서 곧바로 provider 함수로 들어간다.
     */
    const providerAt = this.now()
    const providerWindowClosed = this.scheduledWindowClosedReason(providerAt)
    if (providerWindowClosed !== null) {
      try {
        this.writeTerminalAndClearOpen(path, attemptId, {
          ...this.base(attemptId, input.stage, input, startedAt, seq),
          ...(tag ?? {}),
          ...budget,
          ...tokenShadow,
          status: 'blocked',
          blockCode: 'SCHEDULED_WINDOW_CLOSED',
          countedInputTokens: counted.inputTokens,
          reservedUsd: null,
          endedAt: providerAt.toISOString(),
          errorCode: `${LEDGER_BLOCKED}:SCHEDULED_WINDOW_CLOSED`,
        })
      } catch (e) {
        this.bump('LEDGER_ERROR')
        return {
          ...blockedResponse('LEDGER_ERROR',
            `닫힌 자연 회차 예약을 종결하지 못했다 — ${e instanceof Error ? e.message : 'unknown'}`),
          settledUsd: null,
          settlementRecorded: false,
        }
      }
      this.bump('SCHEDULED_WINDOW_CLOSED')
      return {
        ...blockedResponse('SCHEDULED_WINDOW_CLOSED', providerWindowClosed),
        settledUsd: null,
        settlementRecorded: false,
      }
    }

    // ── ④ 🔴 여기서만 유료 요청이 나간다 ──
    this.t.paid += 1
    this.t.reservedUsd += verdict.reservedUsd
    const res = await callProvider({
      model: input.model,
      systemPrompt: input.systemPrompt,
      userPayload: input.userPayload,
      maxOutputTokens: input.maxOutputTokens,
      timeoutMs: input.timeoutMs,
      ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
    })

    // ── ⑤ 정산. 🔴 사용량을 모르면 예약을 풀지 않는다 ──
    const cost = res.usageKnown
      ? costOf({
        model: input.model,
        usage: {
          inputTokens: res.inputTokens, outputTokens: res.outputTokens,
          cacheWriteTokens: res.cacheWriteTokens, cacheReadTokens: res.cacheReadTokens,
        },
      })
      : { known: false as const, code: 'NO_USAGE' as const, reason: '제공사 사용량을 읽지 못했다' }
    const settled = judgeSettle({ reservedUsd: verdict.reservedUsd, cost })
    /** 🔴 정산 **줄을 실제로 적었는가.** 적지 못하면 이 단계는 완주가 아니다 */
    let settlementRecorded = true
    /** 🔴 사용량 미상 — 장부 처리가 끝난 **뒤** 알린다(알림이 기록을 막지 않는다) */
    const unknownUsage = settled.status === 'usageUnknown'
    /**
     * 🔴 **집계는 기록이 끝난 뒤에 한다** (2026-09-20 보정).
     *
     *    앞판은 `judgeSettle` 직후에 `settledUsd`·`overruns`·`usageUnknown` 을 올렸다.
     *    그런데 그 아래 append 나 `clearOpen` 이 실패하면 **장부에는 아무것도 안 적혔는데
     *    회차 집계에는 금액이 올라간다.** 화면·보고가 실제보다 많이 쓴 것으로 보인다.
     *    🔴 그래서 **줄을 적고 열린 예약을 지운 뒤**에만 센다.
     */
    try {
      this.writeTerminalAndClearOpen(path, attemptId, {
        ...this.base(attemptId, input.stage, input, startedAt, seq),
        // 🔴 정산 줄도 같은 표식을 싣는다 — 접을 때 이 줄이 이기므로, 빠뜨리면 실측에서 사라진다
        ...(tag ?? {}),
        ...budget,
        ...tokenShadow,
        status: settled.status,
        blockCode: null,
        countedInputTokens: counted.inputTokens,
        reservedUsd: verdict.reservedUsd,
        inputTokens: res.usageKnown ? res.inputTokens : null,
        outputTokens: res.usageKnown ? res.outputTokens : null,
        cacheWriteTokens: res.cacheWriteTokens,
        cacheReadTokens: res.cacheReadTokens,
        usageKeys: res.usageKeys,
        usageNumbers: res.usageNumbers ?? null,
        settledUsd: settled.settledUsd,
        endedAt: this.now().toISOString(),
        errorCode: res.errorCode,
      })
      // 🔴 여기까지 왔다 = 줄이 적혔고 열린 예약도 풀렸다. 그때만 센다
      if (settled.status === 'usageUnknown') this.t.usageUnknown += 1
      if (settled.settledUsd !== null) this.t.settledUsd += settled.settledUsd
      if (settled.overran) this.t.overruns += 1
    } catch (e) {
      /**
       * 🔴 **정산을 못 적었다.** 요청은 이미 나갔고 예약 줄은 남아 있다 —
       *    그 건은 미정산으로 남아 여력에서 계속 빠진다. 예약 보존은 그대로다.
       *
       * 🔴 **그것만으로는 모자라다** (2026-09-17 보정). 같은 원인이면 다음 정산도
       *    못 적는다. 그래서 **이후 유료 요청을 멈춘다** — 메모리 플래그 하나와
       *    파일 표식 하나로. 파일은 재시작을 넘고, 사람이 제공사 사용량과 대조한 뒤
       *    직접 지워야 풀린다. 재시작이 우회가 되지 않게 하는 것이 요점이다.
       */
      /**
       * 🔴 **사용량을 알았는데 기록만 실패한 것은 `usageUnknown` 이 아니다** (2026-09-20).
       *    앞판은 무조건 올려서, 제공사가 사용량을 준 건까지 "사용량 미상" 으로 셌다 —
       *    원인이 다른 두 가지를 한 칸에 담으면 어느 쪽인지 알 수 없다.
       *    🔴 기록 실패는 `settleHeld` 가 센다.
       */
      if (settled.status === 'usageUnknown') this.t.usageUnknown += 1
      settlementRecorded = false
      const why = `정산을 장부에 적지 못했다 — ${e instanceof Error ? e.message : 'unknown'}`
      this.settleFailed = `${why}`
        + ` · 🔴 예약 ${attemptId} 가 ${openReservationsPathOf(this.dir)} 에 열린 채로 남는다`
        + ' · 제공사 사용량과 대조한 뒤 `npm run supply:ledger-resolve` 로 사람이 마감한다'
      this.t.settleHeld += 1
      try {
        this.io.writeHold(this.dir, {
          runId: this.runId, attemptId, date,
          reservedUsd: verdict.reservedUsd,
          at: this.now().toISOString(), reason: why,
        })
      } catch {
        /**
         * 🔴 **표식마저 못 썼다.** 이 프로세스는 위 플래그로 멈춘다.
         *    다음 프로세스는 이 보류를 못 본다 — 다만 같은 원인이 이어지면
         *    그쪽의 첫 장부 쓰기가 실패해 `LEDGER_ERROR` 로 막힌다.
         *    원인이 그 사이 사라진 경우는 막지 못한다. 숨기지 않고 적어 둔다.
         */
        this.t.holdWriteFailed += 1
      }
    }
    if (unknownUsage) await this.alertUsageUnknown(input.stage, verdict.reservedUsd)
    // 🔴 크레딧 알림도 장부 처리가 끝난 **뒤**다 — 알림이 던지거나 늦어도 장부 줄 · 결과는 그대로다
    await this.alertProviderCredit(res, input)
    /**
     * 🔴 **정산 줄을 적지 못했으면 금액을 주지 않고 완주로도 세지 않는다.**
     *    요청은 이미 나갔으니 사용량은 그대로 싣되, 이 단계는 **실패**다.
     */
    return settlementRecorded
      ? { ...res, settledUsd: settled.settledUsd, settlementRecorded: true }
      : { ...res, ok: false, errorCode: res.errorCode ?? SETTLE_NOT_RECORDED,
        settledUsd: null, settlementRecorded: false }
  }

  /**
   * 🔴 **사용량 미상 알림 — 실패는 삼킨다.** 장부 줄 · 열린 예약 처리는 이미 끝났다. 알림이 던지거나 늦어도
   *    정산 결과 · 회차 진행은 바뀌지 않는다.
   */
  private async alertUsageUnknown(stage: LedgerStage, reservedUsd: number | null): Promise<void> {
    if (reservedUsd !== null && Number.isFinite(reservedUsd)) this.unknownReservedUsd += reservedUsd
    if (this.notify === null) return
    try {
      await this.notify({ runId: this.runId, stage, count: this.t.usageUnknown, reservedUsd, reservedTotalUsd: this.unknownReservedUsd })
    } catch { /* 알림 실패는 장부 · 회차 결과를 바꾸지 않는다 */ }
  }

  /**
   * 🔴 **제공사 선불 크레딧 알림 — 실패는 삼킨다** (2026-12-05).
   *    · 402 → 그날(KST) 첫 번째면 「소진」 한 번
   *    · 성공 → 그날 「소진」 을 보냈고 「풀림」 은 아직이면 한 번
   *    보냈을 때만(`sent`) 그날 보낸 것으로 적는다. 상태 파일을 못 읽으면 보낸다(못 알리는 것보다 두 번이 낫다).
   */
  private async alertProviderCredit(res: LlmResponse, input: SupplyCallInput): Promise<void> {
    if (this.creditNotify === null) return
    try {
      const exhausted = !res.ok && providerCreditExhausted(res.errorCode)
      if (!exhausted && !res.ok) return
      const at = this.now()
      const today = kstDateString(at)
      const state = readCreditAlertState(this.creditStatePath)
      const key = exhausted ? PROVIDER_CREDIT_ALERT_KEYS.exhausted : PROVIDER_CREDIT_ALERT_KEYS.resolved
      if (!exhausted && state[PROVIDER_CREDIT_ALERT_KEYS.exhausted] !== today) return
      if (!alertDueToday(state, key, today)) return
      const r = await this.creditNotify({
        kind: exhausted ? 'exhausted' : 'resolved', at, stage: input.stage, model: apiModelIdFor(input.model),
      })
      if (r.sent) writeCreditAlertState(this.creditStatePath, { ...readCreditAlertState(this.creditStatePath), [key]: today })
    } catch { /* 알림 실패는 장부 · 회차 결과를 바꾸지 않는다 */ }
  }

  /** 장부 한 줄의 고정 칸 — 🔴 본문이 들어갈 자리가 없다 */
  private base(
    id: string, stage: LedgerStage, input: SupplyCallInput, startedAt: Date, seq: number,
  ): LedgerEntry {
    return {
      runId: this.runId,
      stage,
      attemptId: id,
      requestNo: seq,
      provider: input.model.startsWith('gemini-') ? 'google'
        : input.model.startsWith('claude-') ? 'anthropic' : 'openai',
      // 🔴 **제공사가 아는 이름**을 적는다. 내부 라벨과 다르다 —
      //    청구서와 대조할 때 이 칸이 없으면 어느 모델이 얼마였는지 맞출 수 없다
      apiModelId: apiModelIdFor(input.model),
      model: input.model,
      status: 'blocked',
      blockCode: null,
      countedInputTokens: null,
      maxOutputTokens: input.maxOutputTokens,
      reservedUsd: null,
      inputTokens: null, outputTokens: null,
      cacheWriteTokens: null, cacheReadTokens: null,
      usageKeys: [],
      settledUsd: null,
      pricingVersion: PRICING_VERSION,
      startedAt: startedAt.toISOString(),
      endedAt: null,
      ...(typeof input.sourceKey === 'string' && input.sourceKey !== '' ? { sourceKey: input.sourceKey } : {}),
      ...(typeof input.supplyContract === 'string' && input.supplyContract !== '' ? { supplyContract: input.supplyContract } : {}),
      errorCode: null,
    }
  }

  private write(path: string, entry: LedgerEntry): void {
    this.io.append(path, entry)
  }
}
