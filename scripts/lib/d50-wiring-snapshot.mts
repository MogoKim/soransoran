/**
 * 🔴 **d1~d50 동작 사진 — D100 배선 앞뒤 대조용** (2026-12-07 · FABLE-1207 판정 4 물음 2 기준 2)
 *
 *    단계 목록에 d100 을 더해도 d1~d50 인 날의 동작은 바이트 같아야 한다. 이 파일은 그 동작을 같은 입력으로
 *    돌려 JSON 하나로 찍는다. 배선 **앞**(origin/main `59573ba8`)에서 찍은 값이 `scripts/fixtures/d100-wiring-d50-baseline.json`
 *    이고, `d100-stage-wiring-check` 가 지금 코드로 다시 찍어 한 칸씩 대조한다.
 *
 *    🔴 단계 목록은 손으로 적은 옛 일곱 칸이다 — `RUNTIME_STAGES` 를 읽으면 d100 이 섞여 사진이 저절로 달라진다.
 *    🔴 배선 앞뒤에 둘 다 있는 함수만 부른다. 이름을 바꾸면 기준 사진을 다시 찍을 수 없다.
 *    🔴 자리 분(minute)은 값이 아니라 **출처 관계**로 찍는다 — d1~d10 은 `PROFILES` 그대로 · d20 이상은 `cycleSlotsOf(목표)` 그대로.
 *       자리 펴기(`cycle-schedule`)는 다른 PR 이 바꾸는 몫이라, 분 값을 박으면 그 PR 이 이 대조를 깬다(판정문: 「자리 펴기를 따로 실은 뒤 기준」).
 *       편수 · 자리 수 · 간격 · 상한은 값으로 찍는다.
 *
 * 순수 계산 — DB · 네트워크 · 파일 write 0.
 */
import {
  PROFILES, RELEASE_STAGES, profileOf, releaseCapsOf, derive, cycleSlotsOf, resolveRuntimeStage, stageRank,
  isRuntimeStage, type RuntimeStage,
} from '../../src/lib/scale-profile'
import {
  nextStage, preparedStageOf, planStageDecision, validateStoredDecision, previousKstDate,
  STAGE_DECISION_VERSION, DECISION_WRITER, type ValidatedStageDecision,
} from '../../src/lib/stage-ladder'
import { previousStage, decideStage, supplyHeadStartEnvOf, type HealthSignal } from '../../src/lib/stage-controller'
import { commentDailyCapOf, commentLoopLimitsFromEnv, COMMENT_LOOP_BUDGET_ENV } from '../../src/lib/persona-comment-auto-lane'
import { supplyApprovedDailyUsdOf } from '../../src/lib/supply-cost-envelope'
import { schedulerSupportOf, d100Plan, type D100Stage } from '../../src/lib/d100-capacity'
import { genericDailyTarget, genericNextStage, isGenericStage, type PreflightVerdict } from '../../src/lib/stage-ladder-generic'
import { followupStageOf } from '../../src/lib/persona-comment-followup'
import { decisionStageEnv, releaseStageCeiling, boundedReleaseStage, resolveScale } from '../../src/lib/scale-runtime'

/** 🔴 배선 앞의 러너 단계 — 손으로 적는다(위 주석) */
export const OLD_STAGES = ['d1', 'd3', 'd5', 'd10', 'd20', 'd30', 'd50'] as const satisfies readonly RuntimeStage[]

const DATE = '2026-12-10'
const PREV = previousKstDate(DATE)!
const AT = `${DATE}T01:50:00.000Z`
const NOW = new Date('2026-12-10T10:00:00+09:00')

const sameSlots = (a: readonly unknown[], b: readonly unknown[]): boolean => JSON.stringify(a) === JSON.stringify(b)

function profileFacts(s: RuntimeStage): Record<string, unknown> {
  const p = profileOf(s)
  const source = (RELEASE_STAGES as readonly string[]).includes(s)
    ? sameSlots(p.slots, PROFILES[s as keyof typeof PROFILES].slots)
    : (() => { const d = cycleSlotsOf(p.dailyTarget); return d.ok && sameSlots(p.slots, d.slots) })()
  return {
    dailyTarget: p.dailyTarget, postsPerWeek: p.postsPerWeek, minDaysBetween: p.minDaysBetween,
    slotCount: p.slots.length, slotsFromSource: source,
    releaseCaps: releaseCapsOf(p), derive: derive(p),
  }
}

function prevRow(release: RuntimeStage): ValidatedStageDecision | null {
  const v = validateStoredDecision({
    row: {
      kstDate: PREV, capacity: preparedStageOf(release), release, state: 'HOLD',
      reasons: [], blocks: [], dayPinned: false, supply: null,
      decidedAt: `${PREV}T01:50:00.000Z`, contractVersion: STAGE_DECISION_VERSION,
      decidedBy: DECISION_WRITER, transition: null,
    },
    expectKstDate: PREV,
  })
  return v.ok ? v.decision : null
}

function verdictOf(stage: RuntimeStage, verdict: 'PASS' | 'FAIL'): PreflightVerdict {
  return {
    stage, verdict, codes: verdict === 'PASS' ? [] : ['PERSONA_SHORT'], forecastWarnings: [], warnings: [],
    counts: {}, costCohort: 'current',
  }
}

const SIGNALS: Record<string, readonly HealthSignal[]> = {
  ok: [{ axis: 'quality', health: 'ok', reasons: [] }, { axis: 'cost', health: 'ok', reasons: [] }, { axis: 'errors', health: 'ok', reasons: [] }],
  costBad: [{ axis: 'quality', health: 'ok', reasons: [] }, { axis: 'cost', health: 'bad', reasons: ['x'] }, { axis: 'errors', health: 'ok', reasons: [] }],
}

/**
 * 그날 결정 env — 단계 칸 이름은 운영 문(`supplyHeadStartEnvOf`)이 내는 키를 그대로 빌린다.
 * 🔴 이 파일은 `-check` 가 아니라 단계 칸 이름을 직접 적으면 authority 가드(`STAGE_ENV_OUTSIDE`)가 막는다 — 막는 것이 맞다.
 */
function markedEnv(release: string, capacity: string, mark: string): Record<string, string | undefined> {
  const [releaseKey, capacityKey, markKey] = Object.keys(supplyHeadStartEnvOf({ stage: 'd1', previousKstDate: mark }))
  return { [releaseKey!]: release, [capacityKey!]: capacity, [markKey!]: mark }
}

export function d50WiringSnapshot(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  out.stages = OLD_STAGES.map((s) => ({
    stage: s,
    isRuntime: isRuntimeStage(s), rank: stageRank(s),
    next: nextStage(s), prepared: preparedStageOf(s), previous: previousStage(s),
    resolved: resolveRuntimeStage(s),
    profile: profileFacts(s),
    commentCap: commentDailyCapOf(s),
    isGeneric: isGenericStage(s), genericTarget: genericDailyTarget(s), genericNext: genericNextStage(s),
  }))
  out.commentCapUnknown = commentDailyCapOf(null)
  out.commentLimits = [...OLD_STAGES, null].flatMap((s) => [undefined, '0.5', '0.9', '1.2', '1.5', '5', 'x'].map((v) => ({
    stage: s, env: v ?? null, got: commentLoopLimitsFromEnv(v === undefined ? {} : { [COMMENT_LOOP_BUDGET_ENV.dailyUsd]: v }, s),
  })))
  out.supplyCap = ['2026-10-01', '2026-11-05', '2026-11-16', '2026-11-17', '2026-12-07', '2026-12-10', '2026-12-11', '2026-12-31', '2027-06-01', 'bad']
    .map((d) => ({ date: d, usd: supplyApprovedDailyUsdOf(d) }))
  // 🔴 이름이 아닌 값 — 안전 단계로 떨어지는 길(그 이유 문장에는 단계 목록이 들어가 d100 을 더하면 바뀐다 → 단계 · 출처만 찍는다)
  out.resolveUnknown = ['', ' ', 'D50', 'd0', 'garbage'].map((v) => {
    const r = resolveRuntimeStage(v)
    return { v, stage: r.stage, fromEnv: r.fromEnv }
  })
  out.scheduler = (['d3', 'd5', 'd10', 'd20', 'd30', 'd50'] as const satisfies readonly D100Stage[])
    .map((s) => ({ stage: s, support: schedulerSupportOf(s), plan: d100Plan(s) }))

  // 사다리 — 열린 단계 × 연속 통과 × 관문
  const ladder: unknown[] = []
  for (const open of OLD_STAGES) {
    const prev = prevRow(open)
    const up = nextStage(open) ?? open
    for (const passDays of [0, 1, 2]) {
      for (const pf of ['none', 'PASS', 'FAIL', 'other'] as const) {
        const nextPreflight = pf === 'none' ? null : pf === 'other' ? verdictOf(open === 'd1' ? 'd3' : 'd1', 'PASS') : verdictOf(up, pf)
        ladder.push({
          open, passDays, pf,
          decision: planStageDecision({ kstDate: DATE, openStage: open, previousDecision: prev, passDays, nextPreflight, decidedAt: AT }),
        })
      }
    }
  }
  out.ladder = ladder

  // 컨트롤러 — 사다리 위의 브레이크(신호 · 오늘 낸 편수)
  const controller: unknown[] = []
  for (const open of OLD_STAGES) {
    const prev = prevRow(open)
    for (const sig of Object.keys(SIGNALS)) {
      for (const publishedToday of [0, 60]) {
        controller.push({
          open, sig, publishedToday,
          result: decideStage({
            kstDate: DATE, decidedAt: AT, previousDecision: prev, previousEvidence: null,
            nextPreflight: verdictOf(nextStage(open) ?? open, 'PASS'), publishedToday, signals: SIGNALS[sig]!,
          }),
        })
      }
    }
  }
  out.controller = controller

  // 저장 행 검증 — 평상일 행 · 시험 행
  out.validate = OLD_STAGES.flatMap((s) => {
    const up = nextStage(s)
    const rows: { name: string; row: Record<string, unknown> }[] = [
      { name: 'hold', row: { capacity: preparedStageOf(s), release: s, state: preparedStageOf(s) === s ? 'HOLD' : 'PREPARE', transition: null } },
      { name: 'over', row: { capacity: 'd1', release: s, state: 'HOLD', transition: null } },
    ]
    if (up !== null) {
      rows.push({ name: 'trial', row: { capacity: preparedStageOf(up), release: up, state: 'TRIAL', transition: { kind: 'TRIAL', trialBase: s, previousKstDate: previousKstDate(PREV), target: up, ...(s === 'd1' ? {} : { basis: 'PASS' }) } } })
    }
    return rows.map(({ name, row }) => {
      const v = validateStoredDecision({
        row: {
          kstDate: PREV, reasons: [], blocks: [], dayPinned: false, supply: null,
          decidedAt: `${PREV}T01:50:00.000Z`, contractVersion: STAGE_DECISION_VERSION, decidedBy: DECISION_WRITER, ...row,
        },
        expectKstDate: PREV,
      })
      return { stage: s, name, ok: v.ok, reason: v.ok ? null : v.reason }
    })
  })

  // 그날 결정 표식 → 러너들이 읽는 단계
  const today = '2026-12-10'
  out.runtimeEnv = OLD_STAGES.flatMap((s) => [s, preparedStageOf(s), 'd1'].map((cap) => {
    const env = markedEnv(s, cap, today)
    return {
      release: s, capacity: cap,
      followup: followupStageOf(decisionStageEnv(env), NOW),
      ceiling: releaseStageCeiling(env, NOW),
      bounded: OLD_STAGES.map((asked) => boundedReleaseStage(asked, env, NOW)),
      scale: (() => { const r = resolveScale(env); return { capacity: r.capacityStage, requested: r.requestedRelease, release: r.releaseStage, throttled: r.throttledByCapacity, notes: r.notes, source: r.source } })(),
    }
  }))
  return out
}
