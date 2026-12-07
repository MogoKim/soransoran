#!/usr/bin/env tsx
/**
 * 🔴 **D100 단계 배선 검사** (2026-12-07 · FABLE-1207 판정 4 물음 2 예행 기준 1 · 2 · 3 + 열림 천장)
 *
 *   npx tsx scripts/d100-stage-wiring-check.mts
 *
 *   ① 기준 1 — 단계 d100 은 d1 로 떨어지지 않는다 · 하루 자리 수 100
 *      (13바퀴가 전부 담기는지는 격자 작업 `cycle-schedule` 뒤의 일이다 — 여기서는 「담기지 않으면 자리 0 + 관문이 닫힌다」까지)
 *   ② 기준 2 — 단계가 d1~d50 인 날은 배선 앞뒤가 같다. 배선 앞(origin/main `59573ba8`)에서 찍은 사진
 *      (`scripts/fixtures/d100-wiring-d50-baseline.json`)을 지금 코드로 다시 찍어 한 칸씩 대조한다(`lib/d50-wiring-snapshot`)
 *   ③ 기준 3 — 댓글 한도는 「그 단계의 칸」을 읽는다(d100 칸 · 모르는 단계는 가장 낮은 값). 공급 한도는 날짜 표다(판정문 물음 1-4)
 *      — D100 날에도 내려가지 않는다. Persona 간격 · 주 상한은 d100 프로필 칸에서 읽는다
 *      (2026-12-07 창업자 승인 · Fable 판정 4 ④ — d100 칸만 간격 0 · 주 7 · 명단 140 × 7 ÷ 7 = 140 ≥ 100 × 1.4 · d1~d50 칸은 그대로)
 *   ④ 열림 천장 — 단계 목록에 d100 이 들어가도 사다리 · 컨트롤러 · 저장 행 검증이 d100 을 스스로 열지 않는다(`LADDER_TOP_STAGE` = d50)
 *   ⑤ 창업자 값 자리 — 값이 비어 있는 칸(비용 둘)마다 「창업자 승인 대기 · 12-09 메인」 표시 · 승인된 칸(Persona 둘)은 승인 표시
 *
 *   기준 5(변이 — 단계 이름 d100 → d1000 이면 빨강)는 `d100-stage-wiring-mutation.mts` 가 이 검사를 다시 돌려 본다.
 *
 * 🔴 DB 0 · 네트워크 0 · 파일 write 0 · LLM 0.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  RUNTIME_STAGES, isRuntimeStage, resolveRuntimeStage, profileOf, releaseCapsOf, verifyProfile, cycleSlotsOf,
  RELEASE_ENV, CAPACITY_ENV, type RuntimeStage,
} from '../src/lib/scale-profile'
import {
  nextStage, preparedStageOf, planStageDecision, validateStoredDecision, previousKstDate,
  STAGE_DECISION_VERSION, DECISION_WRITER, type ValidatedStageDecision,
} from '../src/lib/stage-ladder'
import { LADDER_TOP_STAGE } from '../src/lib/stage-decision-contract'
import { decideStage, previousStage, type HealthSignal } from '../src/lib/stage-controller'
import {
  COMMENT_DAILY_USD_CAP, COMMENT_LOOP_BUDGET_ENV, commentDailyCapOf, commentLoopLimitsFromEnv,
} from '../src/lib/persona-comment-auto-lane'
import { supplyApprovedDailyUsdOf, supplyCostContractHistory } from '../src/lib/supply-cost-envelope'
import { schedulerSupportOf, d100Plan } from '../src/lib/d100-capacity'
import { genericDailyTarget, genericProfileOf, type PreflightVerdict } from '../src/lib/stage-ladder-generic'
import { followupStageOf } from '../src/lib/persona-comment-followup'
import { decisionStageEnv, releaseStageCeiling, boundedReleaseStage, resolveScale, STAGE_DECISION_MARK_ENV } from '../src/lib/scale-runtime'
import { ladderRowOf } from '../src/lib/ladder-table'
import { AUTHOR_ROSTER, PRODUCTION_PERSONA_CODES } from '../src/lib/persona-cohort'
import { RUNNER_GRID } from './lib/stage-preflight-facts.mjs'
import { d50WiringSnapshot } from './lib/d50-wiring-snapshot.mjs'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else {
    fail += 1
    console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string): string => readFileSync(join(here, '..', rel), 'utf-8')

const D100: RuntimeStage = 'd100'
const DATE = '2026-12-12'
const PREV = previousKstDate(DATE)!
const AT = `${DATE}T01:50:00.000Z`
const NOW = new Date('2026-12-12T10:00:00+09:00')

const markedEnv = (release: string, capacity: string): Record<string, string> =>
  ({ [RELEASE_ENV]: release, [CAPACITY_ENV]: capacity, [STAGE_DECISION_MARK_ENV]: DATE })

const rowOf = (o: Record<string, unknown>): unknown => ({
  kstDate: PREV, reasons: [], blocks: [], dayPinned: false, supply: null,
  decidedAt: `${PREV}T01:50:00.000Z`, contractVersion: STAGE_DECISION_VERSION, decidedBy: DECISION_WRITER, ...o,
})
const prevOf = (release: RuntimeStage): ValidatedStageDecision | null => {
  const v = validateStoredDecision({
    row: rowOf({ capacity: preparedStageOf(release), release, state: 'HOLD', transition: null }), expectKstDate: PREV,
  })
  return v.ok ? v.decision : null
}
const passVerdict = (stage: RuntimeStage): PreflightVerdict => ({
  stage, verdict: 'PASS', codes: [], forecastWarnings: [], warnings: [], counts: {}, costCohort: 'current',
})
const OK_SIGNALS: readonly HealthSignal[] = (['quality', 'cost', 'errors'] as const).map((axis) => ({ axis, health: 'ok' as const, reasons: [] }))

// ─────────────────────────────────────────────────────────
console.log('① 기준 1 — d100 은 d1 로 떨어지지 않는다 · 하루 자리 수 100')
// ─────────────────────────────────────────────────────────
{
  check('단계 목록에 d100 이 있다(맨 끝)', isRuntimeStage(D100) && RUNTIME_STAGES[RUNTIME_STAGES.length - 1] === D100,
    RUNTIME_STAGES.join(','))
  const r = resolveRuntimeStage('d100')
  check('env "d100" → d100 그대로(가장 안전한 d1 로 떨어지지 않는다)', r.stage === D100 && r.fromEnv && r.fallbackReason === null, JSON.stringify(r))
  check('d100 프로필 하루 목표 = 100 = 창업자 계획 publicPostsPerDay = 관문 목표',
    profileOf(D100).dailyTarget === 100 && d100Plan('d100').publicPostsPerDay === 100 && genericDailyTarget(D100) === 100)

  const env = markedEnv('d100', 'd100')
  const scale = resolveScale(env)
  check('그날 결정 d100 → 러너 규모 d100(공개 100/day)', scale.releaseStage === D100 && scale.capacityStage === D100
    && scale.releaseProfile.dailyTarget === 100 && !scale.throttledByCapacity, JSON.stringify({ r: scale.releaseStage, c: scale.capacityStage }))
  check('그날 결정 d100 → 발행 천장 d100 · 요청 d100 은 d100 으로 남는다',
    releaseStageCeiling(env, NOW) === D100 && boundedReleaseStage('d100', env, NOW) === D100)
  check('그날 결정 d100 → 추가 댓글이 믿는 단계 d100', followupStageOf(decisionStageEnv(env), NOW).stage === D100)
  const sup = schedulerSupportOf('d100')
  check('D100 용량표가 러너 프로필 d100 을 읽는다(러너 밖 `schedulerUnsupported` 가 아니다)',
    sup.releaseStage === D100 && sup.reason !== 'schedulerUnsupported', JSON.stringify(sup))

  // 자리 — 격자가 바퀴 몫을 담으면 100 자리 · 못 담으면 0 자리 + 관문이 닫힌다(늦은 자리로 메우지 않는다)
  const cyc = cycleSlotsOf(100)
  const slots = profileOf(D100).slots
  const gp = genericProfileOf(D100, RUNNER_GRID)
  if (cyc.ok) {
    check('🟢 격자가 담는다 — d100 자리 100 · 프로필 계약 통과 · 관문 프로필 ok',
      slots.length === 100 && verifyProfile(profileOf(D100)).length === 0 && gp.ok && sup.supported)
  } else {
    check('🟡 지금 격자는 d100 바퀴 몫을 못 담는다 — 자리 0 (지어내지 않는다)', slots.length === 0, String(slots.length))
    check('  그 결과 관문 프로필이 닫힌다(SLOTS_INFEASIBLE 의 원인) · 바퀴 문제를 그대로 말한다',
      !gp.ok && gp.problems.length > 0 && gp.problems.every((p) => /바퀴 몫/.test(p)), JSON.stringify(gp))
    check('  용량표도 감당 못 함(slotsInsufficient)', !sup.supported && sup.reason === 'slotsInsufficient')
    console.log(`     ⬚ cycle-schedule 작업 뒤 다시 본다: ${cyc.problems.join(' / ')}`)
  }
}

// ─────────────────────────────────────────────────────────
console.log('② 기준 2 — d1~d50 은 배선 앞뒤가 같다(같은 입력 · 사진 대조)')
// ─────────────────────────────────────────────────────────
{
  const base = JSON.parse(read('scripts/fixtures/d100-wiring-d50-baseline.json')) as { baseCommit: string; snapshot: Record<string, unknown> }
  const now = JSON.parse(JSON.stringify(d50WiringSnapshot())) as Record<string, unknown>
  check('기준 사진은 배선 앞 origin/main 59573ba8 에서 찍었다', base.baseCommit.startsWith('59573ba8'), base.baseCommit)
  for (const key of Object.keys(base.snapshot)) {
    const a = JSON.stringify(base.snapshot[key])
    const b = JSON.stringify(now[key])
    let at = 0
    while (at < a.length && a[at] === b?.[at]) at += 1
    check(`사진 「${key}」 바이트 같음`, a === b, a === b ? '' : `${at}번째 글자부터 다르다: …${a.slice(Math.max(0, at - 60), at + 60)}… → …${(b ?? '').slice(Math.max(0, at - 60), at + 60)}…`)
  }
  check('사진 칸 수가 같다(빠진 칸 · 더한 칸 없음)', Object.keys(base.snapshot).join(',') === Object.keys(now).join(','))
}

// ─────────────────────────────────────────────────────────
console.log('③ 기준 3 — 한도는 그 단계의 칸을 읽는다 · 모르는 단계는 가장 낮은 값')
// ─────────────────────────────────────────────────────────
{
  const table = COMMENT_DAILY_USD_CAP as Readonly<Record<string, number>>
  const lowest = Math.min(...Object.values(table))
  check('댓글 — d100 날은 d100 칸을 읽는다', commentDailyCapOf(D100) === table.d100, String(commentDailyCapOf(D100)))
  check('댓글 — d100 칸은 base 로 떨어지지 않는다(d50 칸 이상)', commentDailyCapOf(D100) >= commentDailyCapOf('d50') && commentDailyCapOf(D100) > table.base!)
  check('댓글 — 모르는 단계(null)는 표의 가장 낮은 값', commentDailyCapOf(null) === lowest && lowest === table.base)
  check('댓글 — 모든 러너 단계가 「칸이 있으면 그 칸 · 없으면 base」 하나로 읽힌다',
    RUNTIME_STAGES.every((s) => commentDailyCapOf(s) === (table[s] ?? table.base)))
  const hi = { [COMMENT_LOOP_BUDGET_ENV.dailyUsd]: '50' }
  check('댓글 — env 가 커도 d100 날은 d100 칸으로 내린다 · 모름은 base 로',
    commentLoopLimitsFromEnv(hi, D100).limits.dailyUsd === table.d100 && commentLoopLimitsFromEnv(hi, null).limits.dailyUsd === table.base)
  const lane = read('src/lib/persona-comment-auto-lane.ts')
  const fn = /export const commentDailyCapOf[\s\S]*?\n(?=\S)/.exec(lane)?.[0] ?? ''
  check('댓글 — 단계 이름 직접 비교(`=== \'d50\'` 꼴)가 없다(다음 단계에서 다시 떨어지지 않게)',
    fn !== '' && !/===\s*'d\d+'/.test(fn), fn)

  const hist = supplyCostContractHistory()
  const last = hist[hist.length - 1]!
  check('공급 — 단계를 받지 않는 날짜 표다(판정문 물음 1-4 · 단계가 d100 이어도 같은 날은 같은 값)', supplyApprovedDailyUsdOf.length === 1)
  check(`공급 — D100 날(12-11 이후)에도 마지막 행 $${last.approvedDailyUsd} 를 읽는다(내려가지 않는다)`,
    ['2026-12-11', '2026-12-12', '2027-01-15'].every((d) => supplyApprovedDailyUsdOf(d) === last.approvedDailyUsd)
    && last.approvedDailyUsd >= Math.max(...hist.map((w) => w.approvedDailyUsd)))

  const caps = releaseCapsOf(profileOf(D100))
  const d50 = releaseCapsOf(profileOf('d50'))
  check('Persona — d100 간격 · 주 상한은 d100 프로필 칸에서 나온다(2026-12-07 창업자 승인 — 간격 0 · 주 7)',
    profileOf(D100).postsPerWeek === 7 && profileOf(D100).minDaysBetween === 0
    && caps.postsPerWeek === 7 && caps.minDaysBetween === 0, JSON.stringify(caps))
  check('Persona — 승인값은 d100 칸에만 있다(d20~d50 은 d10 운영값 주 5 · 간격 1 그대로)',
    (['d20', 'd30', 'd50'] as const).every((s) => {
      const c = releaseCapsOf(profileOf(s))
      return c.postsPerWeek === d50.postsPerWeek && c.minDaysBetween === d50.minDaysBetween
    }) && d50.postsPerWeek === 5 && d50.minDaysBetween === 1, JSON.stringify(d50))
  const usable = AUTHOR_ROSTER.filter((c) => PRODUCTION_PERSONA_CODES.includes(c)).length
  const perDay = Math.floor((usable * caps.postsPerWeek) / 7)
  check(`Persona — 명단 ${usable} × 주 ${caps.postsPerWeek} ÷ 7 = ${perDay} ≥ 하루 ${profileOf(D100).dailyTarget} × 1.4(여유 40%)`,
    perDay * 10 >= profileOf(D100).dailyTarget * 14, `${perDay}`)
  check('Persona — d100 프로필의 간격 · 상한은 계약 안이다(자리 말고는 verifyProfile 문제 없음)',
    verifyProfile(profileOf(D100)).every((p) => /slots|슬롯 합/.test(p)), JSON.stringify(verifyProfile(profileOf(D100))))
  check('사다리 표에 d100 행이 있다(Persona 하한)', ladderRowOf('d100') !== null)
}

// ─────────────────────────────────────────────────────────
console.log('④ 열림 천장 — 사다리는 d100 을 스스로 열지 않는다(LADDER_TOP_STAGE = d50)')
// ─────────────────────────────────────────────────────────
{
  check('천장 = d50', LADDER_TOP_STAGE === 'd50')
  check('d50 의 다음 칸 없음 · 준비 단계 d50', nextStage('d50') === null && preparedStageOf('d50') === 'd50')
  check('d30 → d50 은 그대로 오른다(천장 아래 사다리는 같다)', nextStage('d30') === 'd50' && preparedStageOf('d30') === 'd50')
  const top = planStageDecision({
    kstDate: DATE, openStage: 'd50', previousDecision: prevOf('d50'), passDays: 2,
    nextPreflight: passVerdict(D100), decidedAt: AT,
  })
  check('🔴 d50 이틀 연속 통과 + d100 관문 PASS 여도 HOLD d50 · 준비 d50', top.release === 'd50' && top.capacity === 'd50'
    && top.state === 'HOLD' && top.transition === null, JSON.stringify({ r: top.release, c: top.capacity, s: top.state }))
  const ctl = decideStage({
    kstDate: DATE, decidedAt: AT, previousDecision: prevOf('d50'), previousEvidence: null,
    nextPreflight: passVerdict(D100), publishedToday: 0, signals: OK_SIGNALS,
  })
  check('🔴 컨트롤러도 d50 에 머문다', ctl.decision.release === 'd50' && ctl.decision.capacity === 'd50' && ctl.sustained === 'd50')
  const trial = validateStoredDecision({
    row: rowOf({ capacity: D100, release: D100, state: 'TRIAL', transition: { kind: 'TRIAL', trialBase: 'd50', previousKstDate: previousKstDate(PREV), target: D100, basis: 'PASS' } }),
    expectKstDate: PREV,
  })
  check('🔴 저장 행 검증 — d50 → d100 시험 행은 받지 않는다(다음 칸이 아니다)', !trial.ok, JSON.stringify(trial))
  const prep = validateStoredDecision({ row: rowOf({ capacity: D100, release: 'd50', state: 'PREPARE', transition: null }), expectKstDate: PREV })
  check('🔴 저장 행 검증 — 준비 칸 d100 · 공개 d50 행은 받지 않는다(공급이 d100 몫을 몰래 준비하는 길 · 배선 전과 같은 거절)', !prep.ok, JSON.stringify(prep))
  const rehearsal = validateStoredDecision({ row: rowOf({ capacity: D100, release: D100, state: 'HOLD', transition: null }), expectKstDate: PREV })
  check('예행 행 — 공개 = 준비 = d100 행은 읽힌다(d1 로 떨어지지 않는다)', rehearsal.ok && rehearsal.decision.release === D100, JSON.stringify(rehearsal))

  // 예행(d100 이 열린 뒤)의 모양 — 맨 위에 머물고, 브레이크는 d50 으로 한 칸 내린다
  const at100 = planStageDecision({ kstDate: DATE, openStage: D100, previousDecision: prevOf(D100), passDays: 2, nextPreflight: null, decidedAt: AT })
  check('d100 이 열린 날은 맨 위에 머문다(다음 칸 없음 · 준비 d100)', nextStage(D100) === null && at100.release === D100 && at100.capacity === D100 && at100.state === 'HOLD')
  check('d100 아래 칸 = d50(브레이크가 한 칸 내리는 곳)', previousStage(D100) === 'd50')
  const braked = decideStage({
    kstDate: DATE, decidedAt: AT, previousDecision: prevOf(D100), previousEvidence: null, nextPreflight: null, publishedToday: 0,
    signals: [{ axis: 'cost', health: 'bad', reasons: ['x'] }, { axis: 'quality', health: 'ok', reasons: [] }, { axis: 'errors', health: 'ok', reasons: [] }],
  })
  check('d100 날 비용 신호 나쁨 → 공개 d50 · 열린 단계 d100 기록(CERTIFIED)', braked.decision.release === 'd50' && braked.sustained === D100
    && braked.decision.transition?.kind === 'CERTIFIED', JSON.stringify({ r: braked.decision.release, t: braked.decision.transition }))
}

// ─────────────────────────────────────────────────────────
console.log('⑤ 창업자 값 자리 — 값이 오기 전 칸마다 표시가 있다')
// ─────────────────────────────────────────────────────────
{
  const MARK = '창업자 승인 대기 · 12-09 메인'
  const count = (rel: string): number => read(rel).split(MARK).length - 1
  const APPROVED = '2026-12-07 창업자 승인 · Fable 판정 4 ④'
  check('Persona 주 상한 · 간격 — 승인됐다(scale-profile 대기 표시 0 · 승인 표시 두 칸)',
    count('src/lib/scale-profile.ts') === 0 && read('src/lib/scale-profile.ts').split(APPROVED).length - 1 >= 2)
  check('댓글 하루 한도 d100 칸 — persona-comment-auto-lane 한 칸', count('src/lib/persona-comment-auto-lane.ts') === 1)
  check('공급 하루 한도 D100 행 자리 — supply-cost-envelope 한 줄', count('src/lib/supply-cost-envelope.ts') === 1)
}

console.log(`\n${fail === 0 ? '✅ PASS' : '❌ FAIL'} — ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
