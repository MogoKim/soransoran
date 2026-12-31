#!/usr/bin/env tsx
/**
 * 🔴 **P0-2 JIT 공급 계약 검사 — 가까운 슬롯의 실제 부족분만 산다** (2026-10-04 · canon §3 · §3.1)
 *
 *   ① 수요 = 다가오는 슬롯 − 그 슬롯에 eligible 인 READY(정본 `judgeSlotRelease` · 슬롯 시각) · 0 이면 유료 0
 *   ② 유료 원천 수 = 부족분 · 증폭은 결말 수율 근거로만(`paidSourcesFor`) · 묶음 상한은 안전장치
 *   ③ 지금 유효해도 예정 슬롯 전에 만료되면 커버리지 밖 · 손실 확정
 *   ④ 대기 READY 3분류 — 예정 슬롯 · 손실 확정 · 모름(근거 부족은 PASS 도 FAIL 도 아니다)
 *   ⑤ 원천 기회 할인은 결말 수율 — 대기 포함 raw 수율이 아니다
 *   ⑥ 같은 원천 중복 유료 생성 0 · retryable 과 terminal 구분
 *   ⑦ 장부 · 묶음 · 기회 스냅샷 손상 → 모름(조용히 빼지 않는다)
 *   ⑧ 비용 귀속 — 원천 해시로 연결된 비용만 결과당 단가 · raw 단가로 대신하지 않는다
 *   ⑨ 발행 시점 재검사 유지 · 러너 배선(소스 잠금)
 *
 * 🔴 DB 0 · 네트워크 0 · provider 0 · 파일 write 는 OS 임시 디렉터리에만(끝나면 지운다).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  judgeSlotRelease, matchOpportunitiesToSlots, buildSourceEvidence, articleIdHashOf, SOURCE_STATS_METHOD,
  type SlotOpportunity,
} from '../src/lib/source-slot-release'
import {
  pendingFateOf, cohortFatesOf, terminalYieldOf, paidSourcesFor, costAttributionOf, TIME_INVARIANT_LOSS_REASONS, AGE_LIMIT_LOSS_REASONS, pipelineRunOfLedger,
  type CostFate,
} from '../src/lib/ready-fate'
import { judgeJitDemand, fillUpToOf, ledgerRunIdOf, runFileName } from '../src/lib/supply-process'
import { judgeSettle, tallyOf } from '../src/lib/llm-ledger'
import {
  concludedSourceKeys, attemptedOutcomes, CONCLUDED_STATES, worksetFileName, opportunitiesFileName,
  WORKSET_KIND, WORKSET_VERSION, WORKSET_VERSION_JIT, WORKSET_VERSION_JIT_LEGACY,
  SUPPLY_JIT_CONTRACT, SUPPLY_JIT_CONTRACT_LEGACY, type PriorOutcome,
} from '../src/lib/supply-workset'
import {
  judgeNextPreflight, preflightLogLine, preflightPlainLinesOf, type PreflightFacts, type SupplyCostCarryoverFact,
} from '../src/lib/stage-ladder-generic'
import { judgeSupplyCostEnvelope, supplyCostMinResultSampleOf } from '../src/lib/supply-cost-envelope'
import { jitCoverageOf, type LoadedStock, type ResolvedScale } from './lib/publishable-stock.mjs'
import { AUTO_DECIDER } from '../src/lib/auto-ready-v2'
import { profileOf } from '../src/lib/scale-profile'
import { sourceKeyOf } from '../src/lib/source-identity'
import { claimsJitContract, intentLinkIssue, type SupplyIntent } from '../src/lib/supply-intent'
import { currentQualityContract } from '../src/lib/quality-contract'
import type { LedgerEntry } from '../src/lib/llm-ledger'
import { PRICING_VERSION } from '../src/lib/llm-pricing'
import { budgetWindowShadowOf, supplyRunIdOf } from '../src/lib/supply-run-token'
import {
  pooledEntries, worksetSourcesIn, latestOpportunities, combineOpportunityBounds, slotValidOpportunitiesOf, costFateOf, RUNNER_GRID,
  jitWorksetsIn, otherQualityContractsIn, supplyCostCarryoverOf, type CohortRow,
} from './lib/stage-preflight-facts.mjs'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  🔴 FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const strip = (p: string): string => readFileSync(p, 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')

const H = 3_600_000
const NOW = new Date('2026-10-04T07:00:00+09:00')
const QUALITY = currentQualityContract()
/**
 * 다가오는 슬롯 5개 — 07:30 · 08:00 · 08:30 · 09:00 · 09:20 KST.
 * 🔴 (2026-11-25 밤 4 · 2026-12-12 A) 지평은 지금 창 끝 + 다음 창 첫 자리이고 원천은 게시 뒤 N(3h) 안의 자리에만 걸린다 —
 *    그보다 넓게 벌린 다섯 자리는 한 회차의 READY 가 덮을 수 없는 모양이다. 게시(06:30) 뒤 N 안 다섯 자리로 잰다.
 */
const SLOTS = ['07:30', '08:00', '08:30', '09:00', '09:20'].map((t) => new Date(`2026-10-04T${t}:00+09:00`))
const iso = (ms: number): string => new Date(ms).toISOString()
/** 🔴 정본 판정이 읽는 증거 — 게시 시각만 바꾼다(반응 · 원천 상대 표본 · 참여 동력 있음) */
const gate = (postedMs: number, o: { capturedMs?: number; driver?: string } = {}): unknown => {
  const cap = o.capturedMs ?? postedMs + 30 * 60_000
  return {
    sourceEvidence: buildSourceEvidence({
      postedAt: iso(postedMs), capturedAt: iso(cap), sourceSite: 'fx', sourceArticleId: `a${postedMs}`,
      response: { comments: 3, views: 100, observedAt: iso(cap) },
      sourceStats: { basis: 'list-artifacts', method: SOURCE_STATS_METHOD, sourceKey: 'fx', bucket: '<3h', n: 5,
        commentsPct: 0.5, viewsPct: 0.5, windowFrom: iso(postedMs - 72 * H), windowTo: iso(cap) },
      participationDriver: o.driver ?? '공감',
    }),
  }
}
/** 🔴 커버리지와 같은 판정 — 슬롯 시각에 정본 판정 */
const readyOpp = (key: string, g: unknown): SlotOpportunity => ({
  key, validAt: (slotAt) => judgeSlotRelease({
    gateResults: g, slotAt, now: NOW, hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: key,
  }).verdict === 'eligible',
})
/** 게시 07:00 − 0.5h = 06:30 · 수집 07:00 — 09:20 자리까지 게시 뒤 2.83h */
const fresh = NOW.getTime() - 0.5 * H

console.log('\n① 반례 — 슬롯 5 · slot-valid READY 5 → 수요 0 · 유료 0')
{
  const ready = Array.from({ length: 5 }, (_, i) => readyOpp(`r${i}`, gate(fresh - i * 60_000)))
  const filled = matchOpportunitiesToSlots(SLOTS, ready).filled
  const policy = judgeJitDemand({ slots: SLOTS.length, readyFilled: filled, writable: SLOTS.length })
  const paid = paidSourcesFor({ deficit: policy.upTo, yieldHigh: 0.1, cap: 10 })
  check('🔴 eligible READY 5 가 슬롯 5 를 덮는다 → 모델 단계 없음 · 적재 없음 · 유료 원천 0',
    filled === 5 && !policy.llm && !policy.fill && policy.upTo === 0 && paid.sources === 0 && paid.basis === 'noDemand',
    JSON.stringify({ filled, policy, paid }))
}

console.log('\n①-b 🔴 사람 승인 READY 는 자동 공급을 닫지 않는다 (JIT 커버리지 = 자동 READY 만)')
{
  // 🔴 (2026-11-25 밤 4) 08:15 KST — 06:30 바퀴(창 끝 08:50)이고 08:10 자리는 이미 나갔다. 지금 창에 남은 몫 0 ·
  //    가까운 지평은 다음 창 첫 자리(10:50) 1칸이다. 옛 판은 23:55 · 내일 08:10 이었다 — 게시 뒤 N 밖이라
  //    어떤 READY 도 그 칸을 덮지 못한다(지평 · 만료가 같이 바뀌었다)
  const late = new Date('2026-10-04T08:15:00+09:00')
  // 게시 07:57 · 수집 08:05 — 10:50 자리까지 게시 뒤 2.88h
  const g = gate(late.getTime() - 0.3 * H, { capturedMs: late.getTime() - 10 * 60_000 })
  const row = (id: string, decidedBy: string): Record<string, unknown> => ({ id, decidedBy, gateResults: g, matchedPersonaId: null })
  const view = (rows: Record<string, unknown>[]): { loaded: LoadedStock; resolved: ResolvedScale } => ({
    loaded: { targets: rows, history: [], publishedToday: 1, codeOfPersonaId: new Map() } as unknown as LoadedStock,
    resolved: { scale: { releaseProfile: profileOf('d5'), capacityProfile: profileOf('d5') } } as unknown as ResolvedScale,
  })
  const human = jitCoverageOf(view(Array.from({ length: 5 }, (_, i) => row(`h${i}`, 'founder'))), late)
  const auto = jitCoverageOf(view(Array.from({ length: 5 }, (_, i) => row(`a${i}`, AUTO_DECIDER))), late)
  const dh = judgeJitDemand({ ...human, writable: human.unfilled.length })
  const da = judgeJitDemand({ ...auto, writable: auto.unfilled.length })
  check('🔴 🔴 **사람 READY 5 · 자동 0 → 부족 1(다음 첫 기회) — 사람 글이 자동 공급을 줄이지 않는다**',
    human.slots === 1 && human.readyFilled === 0 && dh.upTo === 1 && human.unfilled.length === 1, JSON.stringify({ human: { ...human, horizon: undefined }, dh }))
  check('🔴 🔴 **자동 READY 5 → 다음 첫 기회를 덮는다 · 부족 0 · 유료 0 (남는 READY 로 수요를 부풀리지 않는다)**',
    auto.slots === 1 && auto.readyFilled === 1 && da.upTo === 0 && !da.llm && auto.unfilled.length === 0, JSON.stringify(da))
}

console.log('\n② 반례 — 슬롯 5 · 유효 READY 3 → 부족 2 만')
{
  const ready = Array.from({ length: 3 }, (_, i) => readyOpp(`r${i}`, gate(fresh - i * 60_000)))
  const policy = judgeJitDemand({ slots: SLOTS.length, readyFilled: matchOpportunitiesToSlots(SLOTS, ready).filled, writable: SLOTS.length })
  check('🔴 수요 = 5 − 3 = 2 · 적재 상한 2', policy.llm && policy.upTo === 2 && fillUpToOf(policy.upTo, 10) === 2, JSON.stringify(policy))
  check('🔴 수율을 모르면 작은 회복 canary — 부족 2 × 원천 3 = 유료 원천 6',
    JSON.stringify(paidSourcesFor({ deficit: 2, yieldHigh: null, cap: 10 })) === JSON.stringify({ sources: 6, basis: 'boundedRecovery' }))
  check('🔴 결말 수율 상한 0.5 → ceil(2 ÷ 0.5) = 4 (실측 근거로만 증폭)',
    paidSourcesFor({ deficit: 2, yieldHigh: 0.5, cap: 10 }).sources === 4)
  check('🔴 수율 0도 단일 HOLD 고착을 복구하는 작은 canary — 부족 2 × 원천 3 = 6',
    paidSourcesFor({ deficit: 2, yieldHigh: 0, cap: 10 }).sources === 6)
  check('🔴 회복 canary도 묶음 상한을 넘지 않는다 — 부족 5 × 원천 3이어도 10',
    paidSourcesFor({ deficit: 5, yieldHigh: null, cap: 10 }).sources === 10)
  check('🔴 묶음 상한은 안전장치 — ceil(2 ÷ 0.05) = 40 이어도 10',
    paidSourcesFor({ deficit: 2, yieldHigh: 0.05, cap: 10 }).sources === 10)
  check('🔴 수요를 모르면(null) 모델 · 적재 0', !judgeJitDemand(null).llm && judgeJitDemand(null).upTo === 0)
  {
    // 🔴 계약 2 — 수요식이 이월 후보를 센다
    const c3 = judgeJitDemand({ slots: 5, readyFilled: 0, writable: 5, carried: 3 })
    check('🔴 🔴 **이월 후보 3 · 빈 자리 5 → 새로 사는 수 2** (적재는 5까지)', c3.llm && c3.fill && c3.buy === 2 && c3.upTo === 5, JSON.stringify(c3))
    const c5 = judgeJitDemand({ slots: 3, readyFilled: 0, writable: 3, carried: 5 })
    check('🔴 이월 5 · 빈 자리 3 → 사지 않고 이월만 적재 3(모델 0)', !c5.llm && c5.fill && c5.buy === 0 && c5.upTo === 3, JSON.stringify(c5))
    const c0 = judgeJitDemand({ slots: 5, readyFilled: 0, writable: 5 })
    check('이월을 모르면(0) 이 PR 전과 같다 — 새로 사는 수 = 적재 수요', c0.llm && c0.buy === 5 && c0.upTo === 5)
    const cw = judgeJitDemand({ slots: 5, readyFilled: 0, writable: 2, carried: 1 })
    check('🔴 쓸 사람이 있는 자리만 센 뒤 이월을 뺀다 — 쓸 사람 2 · 이월 1 → 1', cw.buy === 1 && cw.upTo === 2, JSON.stringify(cw))
    const cf = judgeJitDemand({ slots: 4, readyFilled: 4, writable: 4, carried: 3 })
    check('빈 자리가 없으면 이월이 있어도 적재 0', !cf.fill && cf.upTo === 0 && cf.buy === 0)
  }
}

console.log('\n③ 반례 — 지금은 유효하지만 예정 슬롯 전에 만료')
{
  // 🔴 (2026-12-12 A) 게시 04:29 원문을 방금(06:30) 수집했다 — 수집 뒤로는 1h 지만 게시 뒤 N 이 먼저 닫는다
  const g = gate(SLOTS[0]!.getTime() - 3 * H - 60_000, { capturedMs: NOW.getTime() - 30 * 60_000 })
  const nowV = judgeSlotRelease({ gateResults: g, slotAt: NOW, now: NOW, hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: 'x' })
  const filled = matchOpportunitiesToSlots(SLOTS, [readyOpp('soon', g)]).filled
  check('🔴 지금(07:00 · 게시 뒤 2.52h)은 eligible · 첫 슬롯(07:30)에서는 게시 뒤 N 초과 → 커버리지 0 · 수요 5',
    nowV.verdict === 'eligible' && filled === 0 && judgeJitDemand({ slots: 5, readyFilled: filled, writable: 5 }).upTo === 5)
  const f = pendingFateOf({ gateResults: g, matched: false, horizon: SLOTS, now: NOW, tieBreak: 'soon' })
  check('🔴 그 대기 READY 는 손실 확정(SOURCE_TOO_OLD_AT_SLOT) — 구제하지 않는다',
    f.fate === 'lost' && f.reason === 'SOURCE_TOO_OLD_AT_SLOT', JSON.stringify(f))
}

console.log('\n③-b 🔴 🔴 반례 — 늦게 수집해도 게시 뒤 N 은 줄지 않는다 (2026-11-25 밤 4 R12 → 2026-12-12 A)')
{
  // 게시 05:00 · 수집 06:50(지금 07:00 기준 10분 전) — 08:00 자리부터 게시 뒤 3h 이상(수집 뒤로는 1.2h 뿐)
  const g = gate(NOW.getTime() - 2 * H, { capturedMs: NOW.getTime() - 10 * 60_000 })
  const nowV = judgeSlotRelease({ gateResults: g, slotAt: NOW, now: NOW, hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: 'x' })
  const lateSlots = SLOTS.slice(1)
  const filled = matchOpportunitiesToSlots(lateSlots, [readyOpp('cap', g)]).filled
  check('🔴 지금(07:00)은 eligible · 08:00 부터는 게시 뒤 N 초과 → 그 자리들의 커버리지 0 (방금 수집했어도)',
    nowV.verdict === 'eligible' && filled === 0, JSON.stringify({ v: nowV.verdict, filled }))
  const f = pendingFateOf({ gateResults: g, matched: false, horizon: lateSlots, now: NOW, tieBreak: 'cap' })
  check('🔴 🔴 **그 대기 READY 는 손실 확정(SOURCE_TOO_OLD_AT_SLOT) — unknown 으로 남겨 수율을 부풀리지 않는다**',
    f.fate === 'lost' && f.reason === 'SOURCE_TOO_OLD_AT_SLOT', JSON.stringify(f))
  check('🔴 나이 한도 손실 사유는 게시 뒤 N 하나다',
    AGE_LIMIT_LOSS_REASONS.length === 1 && AGE_LIMIT_LOSS_REASONS[0] === 'SOURCE_TOO_OLD_AT_SLOT', JSON.stringify(AGE_LIMIT_LOSS_REASONS))
  // 🔴 반응은 자격이 아니다 — 반응 관측 · 원천 표본이 없는 행도 시간 불변 손실로 세지 않는다
  check('🔴 반응 사유는 시간 불변 손실 사유가 아니다(자격 축이 아니다)',
    !(TIME_INVARIANT_LOSS_REASONS as readonly string[]).some((r) => /^RESPONSE_/.test(r)), JSON.stringify(TIME_INVARIANT_LOSS_REASONS))
  const c = cohortFatesOf([{ status: 'APPROVED', fate: f.fate }])
  check('🔴 cohort 에서도 손실로 센다 → 결말 수율 상한에 들어가지 않는다',
    c.lost === 1 && c.unknown === 0 && terminalYieldOf(c, 1)?.high === 0, JSON.stringify(c))
}

console.log('\n④ 대기 READY 3분류 — 예정 · 손실 확정 · 모름')
{
  check('🔴 정본 짝짓기로 예정 슬롯에 걸린 대기 → scheduled',
    pendingFateOf({ gateResults: gate(fresh), matched: true, horizon: SLOTS, now: NOW, tieBreak: 'a' }).fate === 'scheduled')
  const surplus = pendingFateOf({ gateResults: gate(fresh), matched: false, horizon: SLOTS, now: NOW, tieBreak: 'b' })
  check('🔴 eligible 이지만 예정 슬롯 짝이 없다(잉여 · Persona) → unknown (성공으로 세지 않는다)',
    surplus.fate === 'unknown' && surplus.reason === null, JSON.stringify(surplus))
  const noSlot = pendingFateOf({ gateResults: gate(fresh), matched: false, horizon: [], now: NOW, tieBreak: 'c' })
  check('🔴 🔴 예정 슬롯 근거가 없는 대기 → unknown', noSlot.fate === 'unknown', JSON.stringify(noSlot))
  const legacy = pendingFateOf({ gateResults: {}, matched: false, horizon: SLOTS, now: NOW, tieBreak: 'd' })
  check('🔴 증거가 없는 legacy READY → 손실 확정(EVIDENCE_MISSING) — 구제 · backfill 없음',
    legacy.fate === 'lost' && legacy.reason === 'EVIDENCE_MISSING', JSON.stringify(legacy))
  const old = pendingFateOf({ gateResults: gate(NOW.getTime() - 80 * H), matched: false, horizon: SLOTS, now: NOW, tieBreak: 'e' })
  check('🔴 원문 80h → 손실 확정', old.fate === 'lost' && old.reason === 'SOURCE_TOO_OLD_AT_SLOT')
  const future = pendingFateOf({
    gateResults: gate(fresh, { capturedMs: NOW.getTime() + H }), matched: false, horizon: SLOTS, now: NOW, tieBreak: 'f',
  })
  check('🔴 시계에 기대는 실패(CAPTURED_IN_FUTURE)는 손실 확정이 아니다 → unknown',
    future.fate === 'unknown' && future.reason === 'CAPTURED_IN_FUTURE' && !TIME_INVARIANT_LOSS_REASONS.includes('CAPTURED_IN_FUTURE'),
    JSON.stringify(future))
  const c = cohortFatesOf([
    { status: 'PUBLISHED', fate: null }, { status: 'EXPIRED', fate: null },
    { status: 'APPROVED', fate: 'scheduled' }, { status: 'APPROVED', fate: 'lost' }, { status: 'EDITED', fate: 'unknown' },
  ])
  check('🔴 cohort 합계 — 공개 1 · 손실 2(만료 + 손실 확정 대기) · 예정 1 · 모름 1',
    c.published === 1 && c.lost === 2 && c.scheduled === 1 && c.unknown === 1, JSON.stringify(c))
}

console.log('\n⑤ 원천 기회 할인은 결말 수율 — 대기 포함 raw 수율이 아니다')
{
  // 운영 10월 4일 모양 5/0/9 와 같은 비율: 공개 5 · 손실 0 · 대기 9 · 원천 160
  const allUnknown = terminalYieldOf({ published: 5, lost: 0, scheduled: 0, unknown: 9 }, 160)
  check('🔴 결말 수율 구간 = 5/160 ~ 14/160 (raw 14/160 을 하한으로 쓰지 않는다)',
    allUnknown !== null && allUnknown.low === 5 / 160 && allUnknown.high === 14 / 160, JSON.stringify(allUnknown))
  const lost = terminalYieldOf({ published: 0, lost: 3, scheduled: 0, unknown: 0 }, 30)
  check('🔴 READY 3 이 전부 손실이면 결말 수율 0 (raw 수율이면 0.1)', lost !== null && lost.low === 0 && lost.high === 0)
  check('🔴 원천 수를 모르면 수율도 모른다', terminalYieldOf({ published: 3, lost: 0, scheduled: 0, unknown: 0 }, null) === null)
  const sources = Array.from({ length: 40 }, (_, i): SlotOpportunity => ({ key: `s${i}`, validAt: () => true }))
  const at = (y: number | null): number => slotValidOpportunitiesOf({ slots: SLOTS, ready: [], sources, readyPerSource: y }).total
  check('🔴 원천 40 · 수율 0 → 기회 0 · 수율 0.1 → 4 · 모르면 0(과대평가 금지)', at(0) === 0 && at(0.1) === 4 && at(null) === 0)
  check('🔴 구간 합치기 — 같으면 그 값 · 하한이 다 덮으면 하한 · 상한도 못 덮으면 하한 · 그 사이는 모름(null)',
    combineOpportunityBounds(3, 3, 5) === 3 && combineOpportunityBounds(5, 5, 5) === 5
    && combineOpportunityBounds(2, 4, 5) === 2 && combineOpportunityBounds(3, 5, 5) === null)
}

console.log('\n⑥ 같은 원천 중복 유료 생성 0 · retryable 과 terminal 구분')
{
  const k1 = sourceKeyOf('fx', 'term')
  const k2 = sourceKeyOf('fx', 'retry')
  const rows: PriorOutcome[] = [
    { sourceKey: k1, sourceArticleId: 'term', atMs: 1, stage: 'judge', state: 'terminal' },
    { sourceKey: k2, sourceArticleId: 'retry', atMs: 1, stage: 'draft', state: 'retryable' },
  ]
  const concluded = concludedSourceKeys(rows)
  check('🔴 terminal 은 결론(다시 고르지 않는다) · retryable 은 결론이 아니다(근거 지문당 한 번 · 신규 먼저 · 재선정은 신규가 남긴 자리의 후보)',
    concluded.has(k1) && !concluded.has(k2) && attemptedOutcomes(rows).has(k2)
    && (CONCLUDED_STATES as readonly string[]).includes('terminal') && !(CONCLUDED_STATES as readonly string[]).includes('retryable'))
  const judge = strip('scripts/micro-seed-auto-judge.mts')
  check('🔴 판정 성공 캐시 — 같은 원천 · 같은 입력은 캐시 hit(유료 0) · 실패는 캐시하지 않는다(retryable 만 다시)',
    /if \(c !== undefined && typeof c\.readsWithoutPhoto === 'boolean'\) \{\s*hit \+= 1/.test(judge) && /if \(outcome\.status === 'ok'\) \{\s*cache\.set/.test(judge)
    && /if \(!isRetryable\(lastStatus\)\) break/.test(judge))
  const ws = strip('src/lib/supply-workset.ts')
  check('🔴 묶음 선택이 큐 · 글 · 이월 · 결론 원천을 뺀다 — 같은 원문으로 두 번째 유료 생성 없음',
    // 🔴 (2026-10-10 P0-B0) 빼는 자리는 `drop()` 하나 — 수를 세고(`dropped[d] += 1`) 관측 기록기에 같은 사유를 적는다
    /const drop = \([^)]*\): void => \{\s*dropped\[d\] \+= 1/.test(ws)
    && /hasSource\(input\.queuedSources, r\.sourceSite, r\.sourceArticleId\)\) \{ drop\(r, K\(r\), 'alreadyQueued'\)/.test(ws)
    && /hasSource\(input\.carriedOver, r\.sourceSite, r\.sourceArticleId\)\) \{ drop\(r, K\(r\), 'carriedOver'\)/.test(ws)
    && /input\.concluded\.has\(K\(r\)\)\) \{ drop\(r, K\(r\), 'terminal'\)/.test(ws))
}

console.log('\n⑦ 장부 · 묶음 · 기회 스냅샷 손상 → 모름')
{
  check('🔴 장부 하루라도 손상(null) → 합계 모름 · 파일 없는 날(빈 장부)은 0',
    pooledEntries([[], null]) === null && pooledEntries([[], []])?.length === 0 && pooledEntries([]) === null)
  const dir = mkdtempSync(join(tmpdir(), 'jit-'))
  try {
    const from0 = Date.parse('2026-10-02T15:00:00Z')
    const to0 = Date.parse('2026-10-03T15:00:00Z')
    // 🔴 옛 판(v2)만 있으면 손상은 아니지만 JIT 근거가 없다 → null (옵션 칸으로 옛 묶음을 새 증거로 세지 않는다)
    writeFileSync(join(dir, worksetFileName('20261003-011500')), JSON.stringify({
      kind: WORKSET_KIND, version: WORKSET_VERSION, runId: '20261003-011500', takenAt: '2026-10-03T01:15:00.000Z', limit: 10,
      sources: Array.from({ length: 10 }, (_, i) => ({ sourceSite: 'fx', sourceArticleId: `old-${i}`, slotAt: '2026-10-03T03:00:00.000Z', ageAtSlotH: 3 })),
    }))
    check('🔴 🔴 legacy(v2) 묶음만 있으면 JIT 원천 수 모름(null) — optional 칸이 있어도 v2 는 근거가 아니다',
      worksetSourcesIn(dir, from0, to0) === null)
    const w = (runId: string, n: number): void => writeFileSync(join(dir, worksetFileName(runId)), JSON.stringify({
      kind: WORKSET_KIND, version: WORKSET_VERSION_JIT, contract: SUPPLY_JIT_CONTRACT, qualityContract: QUALITY,
      runId, takenAt: '2026-10-03T03:15:00.000Z', limit: 10,
      sources: Array.from({ length: n }, (_, i) => ({
        sourceSite: 'fx', sourceArticleId: `${runId}-${i}`, slotAt: '2026-10-03T05:00:00.000Z', ageAtSlotH: 4,
      })),
    }))
    w('20261003-031500', 10)
    w('20261003-091500', 10)
    const from = Date.parse('2026-10-02T15:00:00Z')
    const to = Date.parse('2026-10-03T15:00:00Z')
    check('🔴 JIT 묶음 2개 + legacy 1개 → JIT 원천 20 만', worksetSourcesIn(dir, from, to) === 20)
    w('20261003-071500', 10)
    writeFileSync(join(dir, runFileName('20261003-071500')), JSON.stringify({
      runId: '20261003-071500',
      runTokenShadow: { trigger: 'recovery', launchTrigger: 'recovery' },
    }))
    check('🟢 제한 복구 묶음 10개는 다음 시험의 자연 수율 분자·분모에 섞이지 않는다',
      worksetSourcesIn(dir, from, to) === 20)
    writeFileSync(join(dir, runFileName('20261003-071500')), '{ 손상')
    check('🔴 제한 복구 여부를 읽을 회차 기록이 손상되면 자연 수율을 낙관하지 않고 모름(null)',
      worksetSourcesIn(dir, from, to) === null)
    rmSync(join(dir, runFileName('20261003-071500')))
    rmSync(join(dir, worksetFileName('20261003-071500')))
    writeFileSync(join(dir, worksetFileName('20261003-101500')), JSON.stringify({
      kind: WORKSET_KIND, version: WORKSET_VERSION_JIT_LEGACY, contract: SUPPLY_JIT_CONTRACT_LEGACY,
      runId: '20261003-101500', takenAt: '2026-10-03T10:15:00.000Z', limit: 10,
      sources: [{ sourceSite: 'fx', sourceArticleId: 'v3-old', slotAt: '2026-10-03T11:00:00.000Z', ageAtSlotH: 4 }],
    }))
    check('🔴 옛 JIT 판(workset-v3 · supply-jit-v1)은 손상이 아니라 legacy — 현재 품질 cohort 20 유지',
      worksetSourcesIn(dir, from, to) === 20)
    writeFileSync(join(dir, worksetFileName('20261003-111500')), JSON.stringify({
      kind: WORKSET_KIND, version: WORKSET_VERSION_JIT, contract: SUPPLY_JIT_CONTRACT,
      runId: '20261003-111500', takenAt: '2026-10-03T11:15:00.000Z', limit: 10,
      sources: [{ sourceSite: 'fx', sourceArticleId: 'broken-quality', slotAt: '2026-10-03T12:00:00.000Z', ageAtSlotH: 4 }],
    }))
    check('🔴 현재 JIT 판이 품질 표식을 빼면 legacy로 숨지 않고 cohort 전체를 모름으로 닫는다',
      worksetSourcesIn(dir, from, to) === null)
    rmSync(join(dir, worksetFileName('20261003-111500')))
    writeFileSync(join(dir, worksetFileName('20261003-121500')), '{ 손상')
    check('🔴 🔴 창 안 묶음 하나 손상 → 원천 수 모름(null) — 손상 파일을 빼고 20 으로 세지 않는다',
      worksetSourcesIn(dir, from, to) === null)
    const snap = (runId: string, body: string): void => writeFileSync(join(dir, opportunitiesFileName(runId)), body)
    const run = (runId: string, observedAt: string, written: number, status: 'written' | 'failed' = 'written'): void =>
      writeFileSync(join(dir, runFileName(runId)), JSON.stringify({
        runId, startedAt: observedAt, status: status === 'written' ? 'done' : 'failed', completedAt: observedAt,
        opportunityInventory: {
          status, runId, observedAt, written: status === 'written' ? written : null,
          reason: status === 'written' ? null : 'fixture-failure',
        },
      }))
    const inventory = (runId: string, takenAt: string): string => JSON.stringify({
      kind: 'supply-opportunities', version: 'opportunities-v3', runId, takenAt,
      inventory: {
        basis: 'stage-neutral-lifecycle-v1', axis: 'auto-seed',
        counts: { inputRows: 0, lifecyclePassed: 0, autoSeed: 0, evidenceMissing: 0, written: 0 },
      },
      evidence: [],
    })
    snap('20261003-031500', JSON.stringify({ kind: 'supply-opportunities', version: 'opportunities-v2', runId: '20261003-031500',
      takenAt: '2026-10-03T03:15:00.000Z', slotAt: '2026-10-03T03:00:00.000Z', evidence: [] }))
    check('🔴 v2 는 현재 release horizon 의존 옛 판 → 모름',
      latestOpportunities(dir, NOW.getTime()).issue === 'LEGACY_CONTRACT')
    snap('20261003-091500', JSON.stringify({ kind: 'supply-opportunities', version: 'opportunities-v1', runId: '20261003-091500',
      takenAt: '2026-10-03T09:15:00.000Z', slotAt: '2026-10-03T09:00:00.000Z', evidence: [] }))
    const legacy = latestOpportunities(dir, NOW.getTime())
    check('🔴 🔴 가장 최근 스냅샷이 옛 판(v1)이면 모름 — 더 오래된 파일로 내려가지 않는다',
      legacy.evidence === null && legacy.issue === 'LEGACY_CONTRACT', JSON.stringify(legacy))
    snap('20261003-111500', inventory('20261003-111500', '2026-10-03T11:15:00.000Z'))
    run('20261003-111500', '2026-10-03T11:15:00.000Z', 0)
    const current = latestOpportunities(dir, NOW.getTime())
    check('🔴 새 회차가 stage-neutral v3 를 쓰면 정상 복구',
      current.evidence?.length === 0 && current.runId === '20261003-111500' && current.inventory?.basis === 'stage-neutral-lifecycle-v1')
    snap('20261003-111600', inventory('20261003-111600', '2026-10-03T11:16:00.000Z'))
    run('20261003-111600', '2026-10-03T11:16:00.000Z', 0, 'failed')
    check('🔴 최신 live 공급 회차 marker가 failed면 같은 회차 v3도 쓰지 않고 직전 v3로 내려가지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-111700', inventory('20261003-111700', '2026-10-03T11:17:00.000Z'))
    writeFileSync(join(dir, runFileName('20261003-111700')), JSON.stringify({
      runId: '20261003-111700', startedAt: '2026-10-03T11:17:00.000Z', status: 'done',
    }))
    check('🔴 최신 live 공급 회차 marker가 없으면 같은 회차 v3도 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-111800', inventory('20261003-111800', '2026-10-03T11:18:00.000Z'))
    run('20261003-111800', '2026-10-03T11:18:01.000Z', 0)
    check('🔴 marker observedAt과 v3 takenAt이 다르면 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-111900', inventory('20261003-111900', '2026-10-03T11:19:00.000Z'))
    run('20261003-111900', '2026-10-03T11:19:00.000Z', 1)
    check('🔴 marker written과 v3 written이 다르면 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-112000', inventory('20261003-112000', '2026-10-03T11:20:00.000Z'))
    writeFileSync(join(dir, runFileName('20261003-112000')), JSON.stringify({
      runId: '20261003-112000', startedAt: '2026-10-03T11:20:00.000Z', status: 'done',
      opportunityInventory: {
        status: 'written', runId: '20261003-112000', observedAt: '2026-10-03T11:20:00.000Z', written: 0,
        reason: 'unexpected',
      },
    }))
    check('🔴 written marker에 reason이 남으면 정상 증거로 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-112100', inventory('20261003-112100', '2026-10-03T11:21:00.000Z'))
    writeFileSync(join(dir, runFileName('20261003-112100')), JSON.stringify({
      runId: '20261003-112101', startedAt: '2026-10-03T11:21:00.000Z', status: 'done',
      opportunityInventory: {
        status: 'written', runId: '20261003-112100', observedAt: '2026-10-03T11:21:00.000Z', written: 0, reason: null,
      },
    }))
    check('🔴 run 파일명과 본문 runId가 다르면 정상 증거로 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-112200', inventory('20261003-112200', '2026-10-03T11:22:00.000Z'))
    writeFileSync(join(dir, runFileName('20261003-112200')), '{ 손상')
    check('🔴 최신 run 파일이 손상되면 같은 회차 v3도 쓰지 않는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'STALE')
    snap('20261003-112300', inventory('20261003-112300', '2026-10-03T11:22:59.000Z'))
    run('20261003-112300', '2026-10-03T11:22:59.000Z', 0)
    check('🔴 v3 takenAt이 회차 시작보다 이르면 손상으로 닫는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'CORRUPT')
    const noInventoryDir = mkdtempSync(join(tmpdir(), 'supply-jit-no-inventory-'))
    try {
      writeFileSync(join(noInventoryDir, runFileName('20261003-112400')), JSON.stringify({
        runId: '20261003-112400', startedAt: '2026-10-03T11:24:00.000Z', status: 'done',
      }))
      check('🔴 최신 live 공급 회차만 있고 opportunity 파일이 없으면 STALE로 닫는다',
        latestOpportunities(noInventoryDir, NOW.getTime()).issue === 'STALE')
    } finally { rmSync(noInventoryDir, { recursive: true, force: true }) }
    const badCounts = JSON.parse(inventory('20261003-113000', '2026-10-03T11:30:00.000Z')) as {
      inventory: { counts: { written: number } }
    }
    badCounts.inventory.counts.written = 1
    snap('20261003-113000', JSON.stringify(badCounts))
    run('20261003-113000', '2026-10-03T11:30:00.000Z', 1)
    check('🔴 v3 수량 보존식이 틀리면 전체를 손상으로 닫는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'CORRUPT')
    snap('20261003-114500', inventory('20261003-114501', '2026-10-03T11:45:00.000Z'))
    run('20261003-114500', '2026-10-03T11:45:00.000Z', 0)
    check('🔴 파일명 runId와 본문 runId가 다르면 전체를 손상으로 닫는다',
      latestOpportunities(dir, NOW.getTime()).issue === 'CORRUPT')
    snap('20261003-121500', JSON.stringify({ kind: 'supply-opportunities', version: 'opportunities-v99', runId: '20261003-121500',
      takenAt: '2026-10-03T12:15:00.000Z', evidence: [] }))
    run('20261003-121500', '2026-10-03T12:15:00.000Z', 0)
    check('🔴 알지 못하는 미래 판은 손상과 구분해 모름',
      latestOpportunities(dir, NOW.getTime()).issue === 'UNKNOWN_CONTRACT')
    snap('20261003-131500', '{ 손상')
    run('20261003-131500', '2026-10-03T13:15:00.000Z', 0)
    const corrupt = latestOpportunities(dir, NOW.getTime())
    check('🔴 🔴 가장 최근 기회 스냅샷 손상 → 모름(null · CORRUPT) — 더 오래된 스냅샷으로 내려가지 않는다',
      corrupt.evidence === null && corrupt.issue === 'CORRUPT')
    snap('20261004-000000', inventory('20261004-000000', '2026-10-04T00:00:00.000Z'))
    const futureSnapshot = latestOpportunities(dir, NOW.getTime())
    check('🔴 최신 기회 스냅샷 시각이 미래면 모름(null · CORRUPT) — 더 오래된 스냅샷으로 내려가지 않는다',
      futureSnapshot.evidence === null && futureSnapshot.issue === 'CORRUPT')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

console.log('\n⑧ 비용 귀속 — 원천 해시로 연결된 비용만 결과당 단가')
{
  const e = (key: string | null, usd: number | null, status: LedgerEntry['status'] = 'settled'): LedgerEntry => ({
    runId: '20261004-031500-j', stage: 'judge', attemptId: `${key}-${usd}-${status}-${Math.random()}`, requestNo: 0, provider: 'google',
    apiModelId: 'm', model: 'm', status, blockCode: null, countedInputTokens: null, maxOutputTokens: 1, reservedUsd: 0.01,
    inputTokens: null, outputTokens: null, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [], settledUsd: usd,
    pricingVersion: null, startedAt: '', endedAt: null, errorCode: null, ...(key === null ? {} : { sourceKey: key }),
    supplyContract: SUPPLY_JIT_CONTRACT,
  })
  /** 🔴 계약 표식 없는 옛 장부 줄 */
  const legacyLine = (usd: number): LedgerEntry => ({ ...e(null, usd), supplyContract: undefined })
  /** 🔴 이 cohort 의 회차 — 장부 줄 `20261004-031500-j` 의 파이프라인 회차 */
  const COHORT: ReadonlySet<string> = new Set(['20261004-031500'])
  const hp = articleIdHashOf('fx', 'pub')
  const hs = articleIdHashOf('fx', 'sch')
  const hl = articleIdHashOf('fx', 'lost')
  const fateByKey = new Map<string, CostFate>([[hp, 'published'], [hs, 'scheduled'], [hl, 'lost']])
  const effectiveEntry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
    ...e(hp, 0.02),
    runId: `${supplyRunIdOf(new Date('2026-11-05T06:15:02+09:00'))}-j`,
    startedAt: '2026-11-04T21:15:03.000Z',
    endedAt: '2026-11-04T21:15:10.000Z',
    pricingVersion: PRICING_VERSION,
    reservedUsd: 0.03,
    budgetDailyUsd: 1.2,
    budgetCeilingUsd: 1.2,
    budgetCapUsd: 1.2,
    budgetSource: 'env.local',
    runKind: 'scheduled',
    runSlot: '2026-11-05 06:15',
    runTokenShadow: {
      ok: true, code: null, tokenId: 'token-0615', trigger: 'scheduled', launchTrigger: 'scheduled',
      absorbedTrigger: null, absorbedAt: null, pass: 0, budgetWindow: '2026-11-05 06:15',
    },
    ...o,
  })
  const effectiveCohort: ReadonlySet<string> = new Set([supplyRunIdOf(new Date('2026-11-05T06:15:02+09:00'))])
  const effectiveValid = costAttributionOf({
    entries: [effectiveEntry()], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🟢 시행일부터 계약·가격판·원천·회차·예약·예산 provenance가 완전하면 preflight 비용 표본이다',
    effectiveValid?.usdPerSlotValidResult === 0.02 && effectiveValid.trialIneligibleRequests === 0,
    JSON.stringify(effectiveValid))
  const recoveryAt = new Date('2026-11-05T07:05:00+09:00')
  const recoveryPipelineRun = supplyRunIdOf(recoveryAt)
  const recoveryEntry = effectiveEntry({
    attemptId: 'recovery-u-1', runId: `${recoveryPipelineRun}-d`,
    startedAt: recoveryAt.toISOString(), endedAt: new Date(recoveryAt.getTime() + 5_000).toISOString(),
    status: 'usageUnknown', settledUsd: null, reservedUsd: 0.03,
    runKind: 'manual', runSlot: null,
    runTokenShadow: {
      ok: true, code: null, tokenId: 'recovery-token-1', trigger: 'recovery', launchTrigger: 'recovery',
      absorbedTrigger: null, absorbedAt: null, pass: 0, budgetWindow: budgetWindowShadowOf(recoveryAt),
    },
  })
  const effectiveWithRecovery = costAttributionOf({
    entries: [effectiveEntry(), recoveryEntry], fateByKey,
    counts: { published: 1, scheduled: 0 },
    cohortRuns: new Set([...effectiveCohort, recoveryPipelineRun]),
  })
  check('🟢 제한 복구 미상은 자연 정산 표본에서 분리되고 위험 단가에는 포함된다',
    effectiveWithRecovery?.settledRequests === 1
    && effectiveWithRecovery.usageUnknownRequests === 0
    && effectiveWithRecovery.recoveryUsageUnknownRequests === 1
    && effectiveWithRecovery.trialIneligibleRequests === 0
    && Math.abs((effectiveWithRecovery.trialRiskUsdPerSlotValidResult ?? 0) - 0.05) < 1e-12,
    JSON.stringify(effectiveWithRecovery))
  const recoveryWithoutExactRun = costAttributionOf({
    entries: [effectiveEntry(), recoveryEntry], fateByKey,
    counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🔴 exact 복구 supply run을 비용 cohort에 넣지 않으면 복구 미상 비용이 trial에서 빠지는 반례를 고정',
    recoveryWithoutExactRun?.recoveryUsageUnknownRequests === 0
    && recoveryWithoutExactRun?.openRequests === 0
    && recoveryWithoutExactRun?.totalUsd === 0.02
    && recoveryWithoutExactRun?.trialRiskUsdPerSlotValidResult === null,
    JSON.stringify(recoveryWithoutExactRun))
  const recoveryOverrun = costAttributionOf({
    entries: [effectiveEntry(), {
      ...recoveryEntry, status: 'settled', settledUsd: 0.04, reservedUsd: 0.01,
    }],
    fateByKey, counts: { published: 1, scheduled: 0 },
    cohortRuns: new Set([...effectiveCohort, recoveryPipelineRun]),
  })
  check('🔴 exact 복구 supply run의 정산·예약 초과는 recovery 비용과 hard overrun으로 함께 귀속',
    recoveryOverrun?.recoverySettledRequests === 1 && recoveryOverrun.trialOverrunRequests === 1,
    JSON.stringify(recoveryOverrun))
  const malformedRecovery = costAttributionOf({
    entries: [effectiveEntry(), {
      ...recoveryEntry,
      runTokenShadow: { ...recoveryEntry.runTokenShadow!, tokenId: '' },
    }],
    fateByKey, counts: { published: 1, scheduled: 0 },
    cohortRuns: new Set([...effectiveCohort, recoveryPipelineRun]),
  })
  check('🔴 손상된 recovery tag는 자연 표본으로 강등되지 않고 preflight 귀속 불명',
    malformedRecovery?.recoveryUsageUnknownRequests === 0
    && malformedRecovery?.trialIneligibleRequests === 1,
    JSON.stringify(malformedRecovery))
  const legacyHumanResolved = costAttributionOf({
    entries: [{ ...e(hp, 0.02), resolvedBy: 'human' }], fateByKey,
    counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT,
  })
  check('🔴 시행일 전 행이어도 사람 마감은 대상 cohort의 자연 비용 표본이 아니다',
    legacyHumanResolved?.usdPerSlotValidResult === null
    && legacyHumanResolved.trialIneligibleRequests === 1
    && legacyHumanResolved.unlinkedUsd === 0.02,
    JSON.stringify(legacyHumanResolved))
  const sidecarEntries: readonly LedgerEntry[] = [
    effectiveEntry({ stage: 'commentGen', runId: 'manual-comment', settledUsd: 0.001 }),
    effectiveEntry({ stage: 'commentFollowupGen', runId: 'manual-followup', settledUsd: 0.002 }),
    effectiveEntry({ stage: 'semanticAudit', runId: 'manual-audit', settledUsd: 0.003 }),
  ]
  const withSidecars = costAttributionOf({
    entries: [effectiveEntry(), ...sidecarEntries], fateByKey,
    counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🟢 댓글·후속 댓글·감사는 whole-day 비용에는 남지만 본문 preflight cohort를 오염시키지 않는다',
    tallyOf(sidecarEntries).settledUsd === 0.006
    && withSidecars?.usdPerSlotValidResult === effectiveValid?.usdPerSlotValidResult
    && withSidecars?.trialIneligibleRequests === 0
    && withSidecars?.unlinkedUsd === 0,
    JSON.stringify(withSidecars))
  for (const [name, row] of [
    ['가격판 누락', effectiveEntry({ pricingVersion: null })],
    ['예산 출처 누락', effectiveEntry({ budgetSource: null })],
    ['옛 계약 혼입', effectiveEntry({ supplyContract: SUPPLY_JIT_CONTRACT_LEGACY })],
    ['event 실행 token', effectiveEntry({
      runTokenShadow: {
        ok: true, code: null, tokenId: 'token-event', trigger: 'event', launchTrigger: 'event',
        absorbedTrigger: null, absorbedAt: null, pass: 0, budgetWindow: '2026-11-05 06:15',
      },
    })],
    ['사람이 사후 정산한 행', effectiveEntry({ resolvedBy: 'human' })],
    ['슬롯 시작 1ms 전 요청', effectiveEntry({ startedAt: '2026-11-04T21:14:59.999Z' })],
    ['정확히 45분 경계에서 시작한 요청', effectiveEntry({ startedAt: '2026-11-04T22:00:00.000Z' })],
  ] as const) {
    const invalid = costAttributionOf({
      entries: [row], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
    })
    check(`🔴 시행일부터 ${name}은 preflight에서도 비용 UNKNOWN — 밤 proof와 같은 계약`,
      invalid?.usdPerSlotValidResult === null && invalid?.trialIneligibleRequests === 1,
      JSON.stringify(invalid))
  }
  const finalValidMillisecond = costAttributionOf({
    entries: [effectiveEntry({ startedAt: '2026-11-04T21:59:59.999Z' })], fateByKey,
    counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🟢 06:15 자연 슬롯의 마지막 유효 시각(06:59:59.999 KST)은 preflight 비용 표본이다',
    finalValidMillisecond?.usdPerSlotValidResult === 0.02
    && finalValidMillisecond.trialIneligibleRequests === 0,
    JSON.stringify(finalValidMillisecond))
  const ineligibleOverrun = costAttributionOf({
    entries: [effectiveEntry({ pricingVersion: null, settledUsd: 0.04, reservedUsd: 0.01 })],
    fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🔴 metadata 부적격 행이어도 실제 정산이 예약을 넘으면 hard overrun을 숨기지 않는다',
    ineligibleOverrun?.trialOverrunRequests === 1 && ineligibleOverrun.trialIneligibleRequests === 1,
    JSON.stringify(ineligibleOverrun))
  const otherSlot = '2026-11-05 08:15'
  const outOfCohortOverrun = costAttributionOf({
    entries: [effectiveEntry({
      runId: `${supplyRunIdOf(new Date('2026-11-05T08:15:02+09:00'))}-j`,
      runSlot: otherSlot,
      startedAt: '2026-11-04T23:15:03.000Z',
      endedAt: '2026-11-04T23:15:10.000Z',
      settledUsd: 0.04,
      reservedUsd: 0.01,
      runTokenShadow: {
        ok: true, code: null, tokenId: 'token-0815', trigger: 'scheduled', launchTrigger: 'scheduled',
        absorbedTrigger: null, absorbedAt: null, pass: 0, budgetWindow: otherSlot,
      },
    })],
    fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: effectiveCohort,
  })
  check('🟢 다른 cohort의 예약 초과는 whole-day 브레이크가 맡고 현재 preflight를 거짓 차단하지 않는다',
    outOfCohortOverrun?.trialOverrunRequests === 0 && outOfCohortOverrun.otherCohortUsd === 0.04,
    JSON.stringify(outOfCohortOverrun))
  const overrunPreflight = judgeNextPreflight('d5', {
    proofKstDate: '2026-11-05', slotValidOpportunities: 5,
    readyCohort: {
      sources: 10, published: 5, lost: 0, scheduled: 0, unknown: 0,
      usdPerSlotValidResult: null,
      trialCost: {
        settledRequests: 20, usageUnknownRequests: 0,
        overrunRequests: ineligibleOverrun?.trialOverrunRequests ?? 0,
        ineligibleRequests: ineligibleOverrun?.trialIneligibleRequests ?? 0,
        riskUsdPerSlotValidResult: 0.01,
      },
    },
    latencyP50H: 20, latencyP90H: 40, contractValidPersonas: 24,
    supplyDailyUsdCap: 1.2,
  }, RUNNER_GRID)
  check('🔴 hard overrun이 하나라도 있으면 preflight는 UNKNOWN으로 숨기지 않고 SUPPLY_COST_SHORT',
    overrunPreflight.warnings.includes('SUPPLY_COST_SHORT')
      && !overrunPreflight.warnings.includes('SUPPLY_COST_UNKNOWN'),
    JSON.stringify(overrunPreflight.codes))
  const linked = costAttributionOf({
    entries: [e(hp, 0.02), e(hs, 0.02), e(hl, 0.02), e(articleIdHashOf('fx', 'hold'), 0.04)],
    fateByKey, counts: { published: 1, scheduled: 1 }, cohortRuns: COHORT,
  })
  check('🔴 연결 완전 — slot-valid 결과 2 · 전 비용 $0.10 → $0.05/결과 · 낭비 $0.02 · READY 못 된 원천 $0.04',
    linked !== null && Math.abs((linked.usdPerSlotValidResult ?? 0) - 0.05) < 1e-12
    && Math.abs((linked.wasteUsd ?? 0) - 0.02) < 1e-12 && Math.abs((linked.noReadyUsd ?? 0) - 0.04) < 1e-12
    && linked.usdPerPublished === null, JSON.stringify(linked))
  const unlinked = costAttributionOf({ entries: [e(hp, 0.02), e(null, 0.03)], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 🔴 원천 해시 없는 정산이 있으면 결과당 · 공개당 단가 · 낭비 모름(null) — raw 단가로 대신하지 않는다',
    unlinked !== null && unlinked.usdPerSlotValidResult === null && unlinked.usdPerPublished === null
    && unlinked.wasteUsd === null && unlinked.unlinkedUsd === 0.03, JSON.stringify(unlinked))
  const open = costAttributionOf({ entries: [e(hp, 0.02), e(hp, null, 'reserved')], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 정산 안 된 유료 요청이 있으면 공개당 단가(정확값)는 모른다 · 미정산 1건으로 센다', open !== null && open.openRequests === 1 && open.usdPerPublished === null)
  // 🔴 2026-10-04 운영 모양 — 창 안 공급 장부가 계약 표식 없는 옛 줄 $0.939 뿐
  const legacyOnly = costAttributionOf({ entries: [legacyLine(0.5), legacyLine(0.439)], fateByKey, counts: { published: 5, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 🔴 옛 장부 $0.939 만 → legacy $0.939 · 결과당 비용 모름(null)',
    legacyOnly !== null && Math.abs(legacyOnly.legacyUsd - 0.939) < 1e-12 && legacyOnly.usdPerSlotValidResult === null, JSON.stringify(legacyOnly))
  const legacyFacts: PreflightFacts = {
    proofKstDate: '2026-11-05',
    slotValidOpportunities: 5,
    readyCohort: {
      sources: 160, published: 5, lost: 0, scheduled: 0, unknown: 9,
      usdPerSlotValidResult: legacyOnly?.usdPerSlotValidResult ?? null, trialCost: null,
    },
    latencyP50H: 20, latencyP90H: 40, contractValidPersonas: 24,
    supplyDailyUsdCap: 0.5,
  }
  const lv = judgeNextPreflight('d5', legacyFacts, RUNNER_GRID)
  check('🔴 🔴 **옛 장부 $0.939 만 있는 상태 → SUPPLY_COST_UNKNOWN (SUPPLY_COST_SHORT 아님 · raw 단가 authority 없음)**',
    lv.warnings.includes('SUPPLY_COST_UNKNOWN') && !lv.warnings.includes('SUPPLY_COST_SHORT') && !('rawReadyUsd' in lv.counts),
    JSON.stringify(lv.codes))
  // 🔴 B — legacy + 완전 연결 현재 계약 → 현재 계약 표본만으로 단가(legacy 는 보고만 · 분자에 없음)
  const mixed = costAttributionOf({
    entries: [e(hp, 0.02), e(hs, 0.02), e(hl, 0.02), legacyLine(0.939), { ...legacyLine(0.5), status: 'reserved', settledUsd: null }],
    fateByKey, counts: { published: 1, scheduled: 1 }, cohortRuns: COHORT,
  })
  check('🔴 🔴 **B legacy $0.939 + 완전 연결 현재 계약 $0.06 → 결과 2 → $0.03/결과 (legacy 는 분자 · 차단 모두 아님)**',
    mixed !== null && Math.abs((mixed.usdPerSlotValidResult ?? 0) - 0.03) < 1e-12 && Math.abs(mixed.totalUsd - 0.06) < 1e-12
    && Math.abs(mixed.legacyUsd - 0.939) < 1e-12 && mixed.legacyOpenRequests === 1 && mixed.openRequests === 0, JSON.stringify(mixed))
  // 🔴 C — 미연결 · 미정산은 모름. 결말 모름 비용은 확인된 결과만 분모에 둔 보수적 상한에 포함한다.
  const cUnlinked = costAttributionOf({ entries: [e(hp, 0.02), e(null, 0.01)], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  const cOpen = costAttributionOf({ entries: [e(hp, 0.02), e(hp, null, 'reserved')], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  const hu = articleIdHashOf('fx', 'unk')
  const cUnknown = costAttributionOf({
    entries: [e(hp, 0.02), e(hu, 0.01)], fateByKey: new Map([...fateByKey, [hu, 'unknown']]), counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT,
  })
  check('🔴 🔴 **C 현재 계약 미연결 · 미정산 → 결과당 비용 모름**',
    cUnlinked?.usdPerSlotValidResult === null && cOpen?.usdPerSlotValidResult === null)
  // ── 🔴 (2026-10-09) 추정 예약액은 실제 비용도 그 한계도 아니다 — 미정산이 하나라도 있으면 단가를 확정하지 않는다 ──
  check('🔴 🔴 **예약 있는 미정산(reserved) → 단가 null · 미정산 1건 · 추정 예약액 $0.01 은 보고만(분자 $0.02 그대로)**',
    cOpen !== null && cOpen.usdPerSlotValidResult === null && cOpen.openRequests === 1
    && Math.abs(cOpen.openReservedUsd - 0.01) < 1e-12 && Math.abs(cOpen.totalUsd - 0.02) < 1e-12, JSON.stringify(cOpen))
  const uu = { ...e(hl, null, 'usageUnknown'), reservedUsd: 0.0086 }
  const cUu = costAttributionOf({ entries: [e(hp, 0.02), uu], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 🔴 **예약 있는 usageUnknown(2026-10-08 모양) → 단가 null · 낭비 모름 · 장부 줄 상태는 usageUnknown 그대로**',
    cUu !== null && cUu.usdPerSlotValidResult === null && cUu.wasteUsd === null && Math.abs(cUu.openReservedUsd - 0.0086) < 1e-12
    && uu.status === 'usageUnknown' && uu.settledUsd === null, JSON.stringify(cUu))
  const noRes = costAttributionOf({ entries: [e(hp, 0.02), { ...e(hl, null, 'usageUnknown'), reservedUsd: null }], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 🔴 **예약 없는 usageUnknown → 단가 null · 추정 예약액 0**', noRes !== null && noRes.usdPerSlotValidResult === null
    && noRes.openRequests === 1 && noRes.openReservedUsd === 0, JSON.stringify(noRes))
  const badRun = costAttributionOf({ entries: [e(hp, 0.02), { ...e(hp, null, 'usageUnknown'), runId: 'manual-x' }], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 회차 id 를 읽을 수 없는 현재 계약 미정산 → 이 cohort 를 막는다 → null', badRun !== null && badRun.usdPerSlotValidResult === null && badRun.openRequests === 1)
  const otherRun = costAttributionOf({ entries: [e(hp, 0.02), { ...e(hp, null, 'usageUnknown'), runId: '20261001-031500-d' }], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 다른 cohort 회차의 미정산은 이 cohort 를 막지 않는다', otherRun !== null && otherRun.openRequests === 0
    && Math.abs((otherRun.usdPerSlotValidResult ?? 0) - 0.02) < 1e-12)
  // 🔴 실제 정산이 예약을 넘을 수 있다(overran) — 분자는 실제 정산액이다. 예약을 한계로 쓰면 과소평가한다
  const over = judgeSettle({ reservedUsd: 0.01, cost: { known: true, usd: 0.03 } as never })
  const cOver = costAttributionOf({ entries: [{ ...e(hp, over.settledUsd), reservedUsd: 0.01 }], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
  check('🔴 🔴 **실제 정산 $0.03 > 추정 예약 $0.01 (overran) — 정산 계약 그대로 · 분자는 실제 $0.03**',
    over.status === 'settled' && over.overran && over.settledUsd === 0.03 && cOver !== null && Math.abs((cOver.usdPerSlotValidResult ?? 0) - 0.03) < 1e-12)
  const unkV = judgeNextPreflight('d5', {
    proofKstDate: '2026-11-05',
    slotValidOpportunities: 5, readyCohort: {
      sources: 10, published: 5, lost: 0, scheduled: 0, unknown: 0,
      usdPerSlotValidResult: cUu?.usdPerSlotValidResult ?? null,
      trialCost: cUu === null ? null : {
        settledRequests: cUu.settledRequests, usageUnknownRequests: cUu.usageUnknownRequests,
        overrunRequests: cUu.trialOverrunRequests,
        ineligibleRequests: cUu.trialIneligibleRequests,
        riskUsdPerSlotValidResult: cUu.trialRiskUsdPerSlotValidResult,
      },
    },
    latencyP50H: 20, latencyP90H: 40, contractValidPersonas: 24, supplyDailyUsdCap: 0.5,
  }, RUNNER_GRID)
  check('🔴 🔴 **예약 있는 usageUnknown 이 cohort 에 있으면 preflight 는 SUPPLY_COST_UNKNOWN (SHORT · PASS 아님)**',
    unkV.warnings.includes('SUPPLY_COST_UNKNOWN') && !unkV.warnings.includes('SUPPLY_COST_SHORT'), JSON.stringify(unkV.codes))
  const liveSettled = Array.from({ length: 34 }, (_, i) => ({ ...e(hp, 0.003), attemptId: `20261004-031500-s${i}` }))
  const liveUnknown = { ...e(hp, null, 'usageUnknown'), attemptId: '20261004-031500-u', reservedUsd: 0.006 }
  const liveCost = costAttributionOf({
    entries: [...liveSettled, liveUnknown], fateByKey, counts: { published: 3, scheduled: 0 }, cohortRuns: COHORT,
  })
  const trialCostOf = (c: NonNullable<typeof liveCost>) => ({
    settledRequests: c.settledRequests,
    usageUnknownRequests: c.usageUnknownRequests,
    overrunRequests: c.trialOverrunRequests,
    ineligibleRequests: c.trialIneligibleRequests,
    riskUsdPerSlotValidResult: c.trialRiskUsdPerSlotValidResult,
  })
  const trialVerdict = (cost: NonNullable<typeof liveCost>, cap = 0.5) => judgeNextPreflight('d5', {
    proofKstDate: '2026-11-05',
    slotValidOpportunities: 5,
    readyCohort: {
      sources: 10, published: 3, lost: 0, scheduled: 0, unknown: 0,
      usdPerSlotValidResult: cost.usdPerSlotValidResult, trialCost: trialCostOf(cost),
    },
    latencyP50H: 20, latencyP90H: 40, contractValidPersonas: 24,
    supplyDailyUsdCap: cap,
  }, RUNNER_GRID)
  const liveTrial = liveCost === null ? null : trialVerdict(liveCost)
  check('🟢 제한 trial — 정산 34 + usageUnknown 1(예약 양수) · 비율 97.1% · 위험액 D5 상한 안 → PASS + 명시 경고',
    liveCost !== null && liveCost.usdPerSlotValidResult === null && liveCost.settledRequests === 34
    && liveCost.usageUnknownRequests === 1 && liveCost.trialIneligibleRequests === 0
    && liveTrial?.verdict === 'PASS' && liveTrial.warnings.includes('SUPPLY_COST_TRIAL_RISK')
    && !liveTrial.warnings.includes('SUPPLY_COST_UNKNOWN'), JSON.stringify({ liveCost, liveTrial }))
  const tooSmall = costAttributionOf({
    entries: [...liveSettled.slice(0, 19), liveUnknown], fateByKey, counts: { published: 3, scheduled: 0 }, cohortRuns: COHORT,
  })
  check('🔴 정산 표본 19건은 제한 trial 하한 20 미달 → SUPPLY_COST_UNKNOWN',
    tooSmall !== null && trialVerdict(tooSmall).warnings.includes('SUPPLY_COST_UNKNOWN'))
  const twoUnknown = costAttributionOf({
    entries: [...liveSettled, liveUnknown, { ...liveUnknown, attemptId: 'u2' }], fateByKey,
    counts: { published: 3, scheduled: 0 }, cohortRuns: COHORT,
  })
  check('🔴 정산 34 + usageUnknown 2는 정산 비율 95% 미만 → SUPPLY_COST_UNKNOWN',
    twoUnknown !== null && trialVerdict(twoUnknown).warnings.includes('SUPPLY_COST_UNKNOWN'))
  const noReservationTrial = costAttributionOf({
    entries: [...liveSettled, { ...liveUnknown, reservedUsd: null }], fateByKey,
    counts: { published: 3, scheduled: 0 }, cohortRuns: COHORT,
  })
  check('🔴 양수 예약 없는 usageUnknown은 위험 envelope를 만들지 않는다 → SUPPLY_COST_UNKNOWN',
    noReservationTrial !== null && noReservationTrial.trialIneligibleRequests === 1
    && trialVerdict(noReservationTrial).warnings.includes('SUPPLY_COST_UNKNOWN'))
  check('🔴 제한 trial 위험액이 공급 상한을 넘으면 UNKNOWN으로 숨기지 않고 SUPPLY_COST_SHORT',
    liveCost !== null && trialVerdict(liveCost, 0.1).warnings.includes('SUPPLY_COST_SHORT'))
  check('🟢 결말 모름 $0.01도 분자에 포함 — 전체 $0.03 ÷ 확인 결과 1 = 보수적 상한 $0.03',
    cUnknown !== null && Math.abs((cUnknown.usdPerSlotValidResult ?? 0) - 0.03) < 1e-12
    && Math.abs(cUnknown.byFate.unknown - 0.01) < 1e-12, JSON.stringify(cUnknown))
  const currentShapeCost = costAttributionOf({
    entries: [e(hp, 0.0147585), e(hs, 0.030907), e(hl, 0.010834), e(hu, 0.0500965), e(articleIdHashOf('fx', 'no-ready'), 0.113595)],
    fateByKey: new Map([...fateByKey, [hu, 'unknown']]), counts: { published: 1, scheduled: 3 }, cohortRuns: COHORT,
  })
  const currentShape = judgeNextPreflight('d5', {
    proofKstDate: '2026-11-05',
    slotValidOpportunities: 5,
    readyCohort: {
      sources: 42, published: 1, lost: 1, scheduled: 3, unknown: 4,
      usdPerSlotValidResult: currentShapeCost?.usdPerSlotValidResult ?? null,
      trialCost: currentShapeCost === null ? null : {
        settledRequests: currentShapeCost.settledRequests,
        usageUnknownRequests: currentShapeCost.usageUnknownRequests,
        overrunRequests: currentShapeCost.trialOverrunRequests,
        ineligibleRequests: currentShapeCost.trialIneligibleRequests,
        riskUsdPerSlotValidResult: currentShapeCost.trialRiskUsdPerSlotValidResult,
      },
    },
    latencyP50H: 57.14, latencyP90H: 70.59, contractValidPersonas: 24,
    supplyDailyUsdCap: 0.5,
  }, RUNNER_GRID)
  check('🟢 운영 모양 표본 5건 — 전부 정산·귀속 완전·예산 안이면 clean 비용 PASS',
    currentShapeCost !== null && Math.abs((currentShapeCost.usdPerSlotValidResult ?? 0) - 0.05504775) < 1e-12
    && !currentShape.warnings.includes('SUPPLY_COST_UNKNOWN') && !currentShape.warnings.includes('SUPPLY_COST_SHORT'),
    JSON.stringify({ cost: currentShapeCost, verdict: currentShape }))
  check('🔴 현재 계약 정산 0 · slot-valid 결과 0 → 모름',
    costAttributionOf({ entries: [e(hp, 0)], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })?.usdPerSlotValidResult === null
    && costAttributionOf({ entries: [e(hl, 0.02)], fateByKey, counts: { published: 0, scheduled: 0 }, cohortRuns: COHORT })?.usdPerSlotValidResult === null)
  // 🔴 cohort 불변식 — 현재 계약이어도 다른 cohort 회차(창 밖 묶음)의 정산은 이 cohort 분자가 아니다
  const other = costAttributionOf({
    entries: [e(hp, 0.02), e(hs, 0.02), { ...e(hp, 0.5), runId: '20261001-031500-d' }],
    fateByKey, counts: { published: 1, scheduled: 1 }, cohortRuns: COHORT,
  })
  check('🔴 🔴 **다른 cohort 회차(창 밖 묶음) 현재 계약 정산 $0.50 은 분자에서 빠진다 — $0.04 / 결과 2 = $0.02 · otherCohortUsd 보고**',
    other !== null && Math.abs((other.usdPerSlotValidResult ?? 0) - 0.02) < 1e-12 && Math.abs(other.otherCohortUsd - 0.5) < 1e-12
    && Math.abs(other.totalUsd - 0.04) < 1e-12, JSON.stringify(other))
  check('🔴 회차 id 를 읽을 수 없는 현재 계약 줄 → 미연결 → 결과당 비용 모름',
    costAttributionOf({ entries: [e(hp, 0.02), { ...e(hp, 0.01), runId: 'manual' }], fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT })
      ?.usdPerSlotValidResult === null)
  check('🔴 장부 회차 → 파이프라인 회차는 ledgerRunIdOf 의 역',
    pipelineRunOfLedger(ledgerRunIdOf('20261004-031500', 'judge')) === '20261004-031500'
    && pipelineRunOfLedger(ledgerRunIdOf('20261004-031500', 'draft')) === '20261004-031500' && pipelineRunOfLedger('r') === null)
  check('🔴 장부를 못 읽으면 귀속 자체가 null', costAttributionOf({ entries: null, fateByKey, counts: { published: 1, scheduled: 0 }, cohortRuns: COHORT }) === null)
  check('🔴 결말 → 비용 결말: 공개 · 만료 · 대기 결말 그대로',
    costFateOf({ id: 'a', status: 'PUBLISHED', hash: null, fate: null }) === 'published'
    && costFateOf({ id: 'b', status: 'DECLINED', hash: null, fate: null }) === 'lost'
    && costFateOf({ id: 'c', status: 'APPROVED', hash: null, fate: 'scheduled' }) === 'scheduled'
    && costFateOf({ id: 'd', status: 'APPROVED', hash: null, fate: null }) === 'unknown')
  check('🔴 장부 원천 열쇠 = 증거 기록 provenance.articleIdHash 와 같은 식 — 원문 · id 평문 아님',
    articleIdHashOf('fx', 'pub') === (buildSourceEvidence({ sourceSite: 'fx', sourceArticleId: 'pub' }).provenance.articleIdHash)
    && /^[0-9a-f]{64}$/.test(hp))
}

console.log('\n⑧-b 🔴 공급 의도 연결 — 큐 의도 = 그 회차 current-quality workset-v4 의도 = 원문 증거 해시')
{
  const hash = articleIdHashOf('fx', 'k1')
  const ok: SupplyIntent = {
    contract: SUPPLY_JIT_CONTRACT, runId: '20261004-031500', sourceHash: hash,
    intendedSlotAt: '2026-10-04T02:00:00.000Z', ageAtSlotH: 7.5, qualityContract: QUALITY,
  }
  const linked = (x: Omit<Parameters<typeof intentLinkIssue>[0], 'expectedQualityContract'>) =>
    intentLinkIssue({ ...x, expectedQualityContract: QUALITY })
  check('🔴 F 완전 일치 → 이유 없음', linked({ intent: ok, evidenceHash: hash, runInCohort: true, workset: ok }) === null)
  const cases: [string, Omit<Parameters<typeof intentLinkIssue>[0], 'expectedQualityContract'>, string][] = [
    ['품질 계약', { intent: { ...ok, qualityContract: { version: 'quality-v8', digest: 'b'.repeat(64) } }, evidenceHash: hash, runInCohort: true, workset: ok }, 'QUALITY_CONTRACT_MISMATCH'],
    ['run', { intent: ok, evidenceHash: hash, runInCohort: true, workset: { ...ok, runId: '20261004-091500' } }, 'RUN_MISMATCH'],
    ['hash', { intent: ok, evidenceHash: hash, runInCohort: true, workset: { ...ok, sourceHash: articleIdHashOf('fx', 'k2') } }, 'SOURCE_HASH_MISMATCH'],
    ['slot', { intent: ok, evidenceHash: hash, runInCohort: true, workset: { ...ok, intendedSlotAt: '2026-10-04T04:00:00.000Z' } }, 'SLOT_MISMATCH'],
    ['age', { intent: ok, evidenceHash: hash, runInCohort: true, workset: { ...ok, ageAtSlotH: 7.6 } }, 'AGE_MISMATCH'],
    ['증거 해시', { intent: ok, evidenceHash: articleIdHashOf('fx', 'other'), runInCohort: true, workset: ok }, 'EVIDENCE_HASH_MISMATCH'],
    ['같은 cohort 회차 묶음에 그 원천 없음', { intent: ok, evidenceHash: hash, runInCohort: true, workset: null }, 'WORKSET_NOT_FOUND'],
    ['창 밖 회차(파일이 정상이어도)', { intent: ok, evidenceHash: hash, runInCohort: false, workset: ok }, 'WORKSET_OUTSIDE_COHORT'],
    ['모양 틀림', { intent: null, evidenceHash: hash, runInCohort: true, workset: ok }, 'INTENT_MALFORMED'],
  ]
  for (const [name, input, want] of cases) {
    check(`🔴 E ${name} 불일치 → ${want}`, linked(input) === want, String(linked(input)))
  }
  check('🔴 계약을 주장한 칸은 모양이 틀려도 주장이다(legacy 로 빠지지 않는다) · 칸 없음 · 다른 계약은 주장 아님',
    claimsJitContract({ supplyIntent: { contract: SUPPLY_JIT_CONTRACT, runId: 1 } }) && !claimsJitContract({})
    && !claimsJitContract({ supplyIntent: { contract: 'other' } }) && !claimsJitContract(null))
  const facts = strip('scripts/lib/stage-preflight-facts.mts')
  check('🔴 cohort 판독이 계약 주장 행을 그 회차 묶음(readWorkset) · 증거 해시로 대조하고, 하나라도 틀리면 cohort 전체를 모름',
    /const claimed = autoPath\.filter\(\(r\) => claimsJitContract\(r\.gateResults\)\)/.test(facts)
    && /intentLinkIssue\(\{/.test(facts) && /if \(intentMismatches\.length > 0\) throw new IntentMismatch\(\)/.test(facts)
    && /const run = intent === null \? undefined : ws\?\.byRun\.get\(intent\.runId\)/.test(facts)
    && /runInCohort: run !== undefined,/.test(facts)
    && (facts.match(/readWorkset\(/g) ?? []).length === 1 && !/function parseWorkset|runIntentsOf/.test(facts))
  check('🔴 🔴 cohort 불변식 — 큐 결과 · worksetSources · 현재 계약 비용이 같은 창 묶음 회차 집합 하나에서 나온다',
    /cohortRuns: new Set\(ws\?\.byRun\.keys\(\) \?\? \[\]\)/.test(facts)
    && /const worksetSources = ws\?\.sources \?\? null/.test(facts)
    && /const costCohortRuns = new Set\(cohort\.cohortRuns\)/.test(facts)
    && /if \(recoveryCostRunId !== null\) costCohortRuns\.add\(recoveryCostRunId\)/.test(facts)
    && /costAttributionOf\(\{ entries: supplyEntries, fateByKey, counts: fates, cohortRuns: costCohortRuns \}\)/.test(facts))
}

console.log('\n⑨ 배선 · 발행 시점 재검사 (소스 잠금)')
{
  const runner = strip('scripts/supply-process.mts')
  check('🔴 러너 유료 묶음 = paidSourcesFor(부족분 · 결말 수율 상한) — 고정 WORKSET_LIMIT 로 판정 · 생성하지 않는다',
    /const paid = paidSourcesFor\(\{ deficit: policy\.buy, yieldHigh: before\?\.sourceYield\?\.high \?\? null, cap: WORKSET_LIMIT \}\)/.test(runner)
    && /judgeStageBudget\(PAID_LIMIT\)/.test(runner)
    // 🔴 (2026-10-10 P0-B1) 배정 · 선택은 `selectWorkset({ jit })` 하나 — 상한은 같은 PAID_LIMIT
    && /jit: \{ slots: unfilledSlots, now: RUN_AT, cap: PAID_LIMIT, qualityContract: currentQualityContract\(\), retryMode \},\s*limit: PAID_LIMIT, runId, takenAt: runAt,/.test(runner)
    && !/judgeStageBudget\(WORKSET_LIMIT\)/.test(runner) && !/limit: WORKSET_LIMIT, runId/.test(runner))
  check('🔴 묶음은 수요가 있을 때만 만든다(policy.llm) — 수요 0 이면 판정 · 생성 0',
    /if \(policy\.llm\) \{\s*(?:\/\/[^\n]*\n\s*)?const retryMode = retryModeFor\(\{ paidBasis: paid\.basis \}\)\s*const plan = selectWorkset\(\{\s*\.\.\.eligibilityInput, attempted: prior\.attempted,\s*jit: \{ slots: unfilledSlots/.test(runner)
    && !/assignSourceSlots|intendedSlotOf/.test(runner))
  check('🔴 🔴 원천은 부족 슬롯 각각의 시각에 판정 — 배정 슬롯에서 다시 판정 · nextSlotAt 하나로 모두 판정하지 않는다',
    /: \(before\?\.jit\?\.fillable \?\? \[\]\)/.test(runner)
    // 🔴 (2026-10-10 P0-B1) 슬롯별 판정 · 배정 슬롯 재판정은 JIT 선택 안에 있다(정본 `preGenerationRelease`)
    && /const valid = slots\.map\(\(d\) => preGenerationRelease\(r, d, jit\.now\)\.verdict === 'eligible'\)/.test(strip('src/lib/supply-workset.ts'))
    && /ageAtSlotH: preGenerationRelease\(c\.r, d, jit\.now\)\.rank\.ageAtSlotH \?\? 0/.test(strip('src/lib/supply-workset.ts'))
    && !/preGenerationRelease\(r, nextSlotAt, RUN_AT\)/.test(runner))
  {
    const wsrc = strip('src/lib/supply-workset.ts')
    const jitBody = wsrc.slice(wsrc.indexOf('function selectJitWorkset'), wsrc.indexOf('function selectJitWorkset') + 4000)
    check('🔴 🔴 JIT 선택은 슬롯 판정, 다음 단계 기회는 stage-neutral inventory 로 분리하되 auto-seed 축은 같다',
      /export const isAutoSupplyConsumable = \(r: WorksetRow\): boolean => worksetAxisOf\(r\) === 'seed'/.test(wsrc)
      && /if \(!isAutoSupplyConsumable\(r\)\) \{ rawExcluded \+= 1;/.test(jitBody) && !/worksetAxisOf\(r\) === 'raw'|RAW_AXIS/.test(jitBody)
      && /const freshPrior = priorState\(opportunityRows, currentContractBase\(RUN_AT\)\)/.test(runner)
      && /inventory: worksetInventory\(postRunInput\)/.test(runner)
      && /buildOpportunitySnapshot\(\{/.test(runner)
      && /export const OPPORTUNITY_VERSION = 'opportunities-v3'/.test(wsrc))
    check('🔴 회차 후 inventory 관측 시각은 벽시계와 RUN_AT 중 늦은 값 — 회차 시작보다 이를 수 없다',
      /const observedAt = new Date\(Math\.max\(Date\.now\(\), RUN_AT\.getTime\(\)\)\)/.test(runner))
  }
  check('🔴 러너 수율은 preflight 와 같은 판독(readReadyCohort) · 같은 짝짓기 열쇠(jit.matched)',
    /readReadyCohort\(prisma, \{/.test(runner) && /matched: new Set\(jit\.matched\), horizon: jit\.horizon/.test(runner))
  const facts = strip('scripts/lib/stage-preflight-facts.mts')
  check('🔴 🔴 cohort 는 현재 JIT 계약 행만(gateResults.supplyIntent) — legacy READY 는 수율 · 손실 근거가 아니다',
    /const claimed = autoPath\.filter\(\(r\) => claimsJitContract\(r\.gateResults\)\)/.test(facts)
    && /rows = counted\.map\(/.test(facts) && /if \(r\.intents === null\) continue/.test(facts))
  check('🔴 🔴 cohort 시계는 회차 하나 — 분자를 decidedAt 창으로 자르지 않고 의도 runId ∈ 창 안 묶음 회차로 고른다 (2026-10-09 P0)',
    /where: \{ createdAt: \{ gte: i\.windowFrom, lt: i\.windowTo \} \}/.test(facts) && !/decidedAt: \{ gte: i\.windowFrom/.test(facts)
    && /return intent === null \|\| ws\?\.byRun\.has\(intent\.runId\) === true/.test(facts)
    && /const pending = terminal \? null : pendingFateOf\(\{/.test(facts)
    // 🔴 도장 전 행은 예정 슬롯에 걸려도 성공이 아니다(모름) · 손실은 확정한다(2026-12-21)
    && /fate: !stamped && pending === 'scheduled' \? 'unknown' : pending,/.test(facts))
  check('🔴 🔴 미도장 기계 행은 정본 eligibilityOf 로만 나눈다 — 자동 부적격은 분자 제외 · 제외 수를 사실로 보고 · 분모는 묶음 원천 그대로 (2026-10-09 P0-a)',
    /const counted = current\.filter\(\(r\) => r\.decidedBy === AUTO_DECIDER \|\| autoEligible\(r\)\)/.test(facts)
    && /eligibilityOf\(\{\s*gateVerdict: r\.gateVerdict, gateResults: r\.gateResults,/.test(facts)
    && /autoIneligibleExcluded = current\.length - counted\.length/.test(facts)
    && /const worksetSources = ws\?\.sources \?\? null/.test(facts))
  check('🔴 preflight 도 같은 판독 · 원천 기회 할인은 결말 수율 구간(raw yieldOf 없음)',
    /const cohort = await readReadyCohort\(prisma, \{/.test(facts) && /oppAt\(yieldBounds\?\.low \?\? null\)/.test(facts)
    && !/export function yieldOf/.test(facts))
  const judge = strip('scripts/micro-seed-auto-judge.mts')
  const draft = strip('scripts/micro-seed-auto-draft.mts')
  check('🔴 판정 · 생성 장부 줄이 원천 해시를 싣는다(articleIdHashOf)',
    /maxOutputTokens: JUDGE_MAX_TOKENS, timeoutMs: JUDGE_TIMEOUT_MS, \.\.\.cost,/.test(judge) && /articleIdHashOf\(t\.sourceSite!/.test(judge)
    && /supplyContract: ik === null \? null : INTENTS\?\.get\(ik\)\?\.contract \?\? null/.test(judge)
    && /timeoutMs: DRAFT_TIMEOUT_MS, sourceKey: COST_KEY, supplyContract: COST_CONTRACT,/.test(draft) && /COST_KEY = S\(j\.sourceSite\)/.test(draft)
    && /COST_CONTRACT = ik === null \? null : RUN_INTENTS\?\.get\(ik\)\?\.contract \?\? null/.test(draft))
  const tx = strip('src/lib/original-post-publish-tx.ts')
  // 🔴 (2026-11-29) 만료 쓰기의 조건 · 값은 `releaseExpireCasOf` 하나로 옮겼다 — 러너 계획의 held 정리도 같은 함수다
  const expireLib = strip('src/lib/release-expire.ts')
  check('🔴 발행 시점 재검사 유지 — 발행 트랜잭션이 그 시각에 정본 판정 · eligible 아니면 EXPIRED',
    /judgeSlotRelease\(\{\s*gateResults: row\.gateResults, slotAt: txNow, now: txNow,/.test(tx)
    && /if \(release\.verdict !== 'eligible'\) \{\s*const expired = await tx\.originalPostApprovalQueue\.updateMany\(releaseExpireCasOf\(row, release\)\)/.test(tx)
    && /status: 'EXPIRED', declineReason: releaseExpiredReasonOf\(v\),/.test(expireLib)
    && /export const RELEASE_EXPIRED_PREFIX = 'RELEASE_EXPIRED:'/.test(expireLib)
    && !/status: 'EXPIRED'/.test(tx))
  const fate = strip('src/lib/ready-fate.ts')
  check('🔴 대기 결말 분류는 정본 judgeSlotRelease 하나 — 새 점수 · 가중치 없음',
    (fate.match(/judgeSlotRelease\(/g) ?? []).length === 1 && !/score|weight/i.test(fate))
}

console.log('\n⑩ 품질 계약 판이 바뀐 직후의 비용 표본 — 최소 결과 편수 · 72시간 창 전체 승계')
{
  // 최소 표본 — 하루 목표의 1/3(올림). preflight 판정과 승계 조건이 이 함수 하나를 쓴다
  check('🔴 최소 결과 표본 = 하루 목표 ÷ 3 올림 (d30 → 10 · d20 → 7 · d50 → 17 · d1 → 1)',
    supplyCostMinResultSampleOf(30) === 10 && supplyCostMinResultSampleOf(20) === 7
    && supplyCostMinResultSampleOf(50) === 17 && supplyCostMinResultSampleOf(1) === 1)
  const env = (o: { riskUsd: number; resultSample?: { results: number; minimum: number } }) => judgeSupplyCostEnvelope({
    settledRequests: 25, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, budgetUsd: 1.8, ...o,
  })
  const oneResult = env({ riskUsd: 3.307, resultSample: { results: 1, minimum: 10 } })
  check('🔴 🔴 **결과 1편짜리 표본은 예산 초과로 확정하지 않는다 — 모름**(11-18 07:00 재현: $0.1102 × 30 = $3.307 > $1.80)',
    oneResult.kind === 'unknown' && oneResult.reasons.some((r) => r.includes('글 1편뿐')), JSON.stringify(oneResult))
  check('🔴 표본이 충분하면 예산 초과는 그대로 FAIL(bad)',
    env({ riskUsd: 3.307, resultSample: { results: 10, minimum: 10 } }).kind === 'bad')
  check('🔴 표본이 모자라면 예산 안이어도 초록이 아니다 — 모름',
    env({ riskUsd: 1.0, resultSample: { results: 9, minimum: 10 } }).kind === 'unknown')
  check('운영 증거(실측 합계 · resultSample 없음)의 예산 초과 판정은 그대로다',
    env({ riskUsd: 3.307 }).kind === 'bad' && env({ riskUsd: 1.0 }).kind === 'clean')

  // 판정 — d30. 현재 계약 표본은 06:15 미니 회차 하나(원천 6 · 결과 1 · $0.1102 · 정산 25요청)
  const trialOf = (settled: number): NonNullable<NonNullable<PreflightFacts['readyCohort']>['trialCost']> => ({
    settledRequests: settled, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsdPerSlotValidResult: null,
  })
  const d30Facts = (o: Partial<PreflightFacts> = {}): PreflightFacts => ({
    proofKstDate: '2026-11-18', slotValidOpportunities: 30, slotValidReadyStock: 1, futureSupplyCapacity: 0,
    readyCohort: {
      sources: 6, published: 0, lost: 0, scheduled: 1, unknown: 0,
      usdPerSlotValidResult: 0.11023825, trialCost: trialOf(25),
    },
    latencyP50H: 20, latencyP90H: 40, contractValidPersonas: 60, stageActivePersonas: 60,
    supplyDailyUsdCap: 1.8,...o,
  })
  const carryOf = (o: Partial<SupplyCostCarryoverFact> = {}): SupplyCostCarryoverFact => ({
    versions: ['quality-v26', 'quality-v27'], results: 64, usdPerSlotValidResult: 0.0487, trialCost: trialOf(1700), ...o,
  })
  const judge = (f: PreflightFacts) => judgeNextPreflight('d30', f, RUNNER_GRID)
  // 비용 추정은 경고 칸에 든다(2026-11-19) — 막는 코드(`codes`)에는 없어야 한다
  const costCodes = (v: ReturnType<typeof judge>): string => (v.codes.some((c) => c.startsWith('SUPPLY_COST')) ? 'BLOCKS:' : '')
    + v.warnings.filter((c) => c.startsWith('SUPPLY_COST')).join(',')

  const alone = judge(d30Facts())
  check('🔴 🔴 **11-18 07:00 재현 — 창 안에 다른 판 표본이 없으면 SUPPLY_COST_SHORT 가 아니라 SUPPLY_COST_UNKNOWN**',
    costCodes(alone) === 'SUPPLY_COST_UNKNOWN' && alone.costCohort === 'current'
    && alone.counts.supplyCostResults === 1 && alone.counts.supplyCostResultsMin === 10, `${costCodes(alone)} ${alone.costCohort}`)
  const carried = judge(d30Facts({ supplyCostCarryover: carryOf() }))
  check('🔴 🔴 **현재 표본 1편 < 10편 → 72시간 창 전체를 합친 단가로 판정한다 — 비용 코드 없음 · 판정 줄에 승계가 찍힌다**',
    costCodes(carried) === '' && carried.costCohort === 'window72h(quality-v26+quality-v27)'
    && carried.counts.supplyCostResults === 64 && carried.counts.usdPerSlotValidResult === 0.0487
    && Math.abs(carried.counts.supplyDailyUsdNeeded! - 1.461) < 1e-9
    && preflightLogLine('d30', carried).includes(' costCohort=window72h(quality-v26+quality-v27) ('),
    `${costCodes(carried)} ${carried.costCohort} ${JSON.stringify(carried.counts)}`)
  const quality = (v: ReturnType<typeof judge>): string => JSON.stringify([
    v.counts.readyRaw, v.counts.readySources, v.counts.readyPublished, v.counts.readyScheduled, v.counts.readyStock,
    v.counts.readyCapacity, v.counts.readyNeededMin, v.counts.readyNeededMax, v.counts.opportunities, v.forecastWarnings,
  ])
  check('🔴 🔴 **승계는 비용 단가 한 칸뿐 — READY 재고·수율·처리량·필요 READY·예측 경고는 현재 판 값 그대로**',
    quality(carried) === quality(alone) && carried.counts.readySources === 6 && carried.counts.readyRaw === 1,
    `${quality(carried)} ≠ ${quality(alone)}`)

  const enough = { sources: 60, published: 10, lost: 0, scheduled: 0, unknown: 0, usdPerSlotValidResult: 0.05, trialCost: trialOf(300) }
  const noCarry = judge(d30Facts({ readyCohort: enough, supplyCostCarryover: carryOf({ usdPerSlotValidResult: 0.2 }) }))
  check('🔴 🔴 **현재 표본이 충분하면(10편) 승계하지 않는다 — 비싼 옛 판이 있어도 현재 단가로 통과**',
    costCodes(noCarry) === '' && noCarry.costCohort === 'current' && noCarry.counts.usdPerSlotValidResult === 0.05,
    `${costCodes(noCarry)} ${noCarry.costCohort}`)
  const noRescue = judge(d30Facts({ readyCohort: { ...enough, usdPerSlotValidResult: 0.07 }, supplyCostCarryover: carryOf() }))
  check('🔴 🔴 **현재 표본이 충분하고 예산을 넘으면 싼 옛 판이 구제하지 않는다 — SUPPLY_COST_SHORT**',
    costCodes(noRescue) === 'SUPPLY_COST_SHORT' && noRescue.costCohort === 'current', `${costCodes(noRescue)} ${noRescue.costCohort}`)
  const bothShort = judge(d30Facts({ supplyCostCarryover: carryOf({ results: 9 }) }))
  check('🔴 합쳐도 최소 표본에 못 미치면 모름(SUPPLY_COST_UNKNOWN)',
    costCodes(bothShort) === 'SUPPLY_COST_UNKNOWN' && bothShort.costCohort === 'window72h(quality-v26+quality-v27)', costCodes(bothShort))
  const carriedOver = judge(d30Facts({ supplyCostCarryover: carryOf({ usdPerSlotValidResult: 0.0625 }) }))
  check('🔴 합친 표본이 충분하고 예산을 넘으면 경고(SUPPLY_COST_SHORT) — 승계가 초과를 지우지 않는다',
    costCodes(carriedOver) === 'SUPPLY_COST_SHORT', costCodes(carriedOver))
  const carriedUnknown = judge(d30Facts({ supplyCostCarryover: carryOf({ usdPerSlotValidResult: null, trialCost: null }) }))
  check('🔴 합친 표본의 단가를 모르면(미정산·미연결) 모름', costCodes(carriedUnknown) === 'SUPPLY_COST_UNKNOWN', costCodes(carriedUnknown))

  // 사람이 읽는 한 줄 — 같은 코드 이름 아래의 "표본 부족"과 "예산 초과"를 문장으로 가른다
  check('🔴 표본 부족은 "글 1편뿐이라 추정할 수 없다" 경고로 읽힌다 — 막지 않는다',
    preflightPlainLinesOf(alone).join(' | ') === '비용 경고(막지 않음) — 표본이 글 1편뿐이라 추정할 수 없다(최소 10편)',
    preflightPlainLinesOf(alone).join(' | '))
  check('🔴 예산 초과는 단가 × 편수 > 예산 숫자로 읽힌다',
    preflightPlainLinesOf(noRescue).join(' | ') === '비용 경고(막지 않음) — 추정 공급 비용이 예산을 넘는다: 글 1편당 $0.0700 × 30편 = $2.10 > 하루 예산 $1.80 (표본 10편). 실제 지출은 장부의 하루 천장이 막는다',
    preflightPlainLinesOf(noRescue).join(' | '))
  check('🔴 승계가 쓰였으면 그 사실이 문장으로 찍힌다 · 문제없는 날은 한 줄도 없다',
    preflightPlainLinesOf(carried).join(' | ') === '공급 비용 단가는 현재 품질 계약 표본이 모자라 최근 72시간의 모든 판 표본을 합쳐 냈다 — window72h(quality-v26+quality-v27) · 결과 64편'
    && preflightPlainLinesOf(noCarry).length === 0, preflightPlainLinesOf(carried).join(' | '))
  check('🔴 controller 가 판정 줄과 함께 이 문장들을 찍는다',
    /log\(preflightLogLine\(target, nextPreflight\)\)\n\s+for \(const line of preflightPlainLinesOf\(nextPreflight\)\) log\(`   ▸ \$\{line\}`\)/
      .test(readFileSync('scripts/stage-controller.mts', 'utf-8')))

  // 합칠 판 — 72시간 창 안 묶음 파일의 현재가 아닌 계약 전부(창이 범위를 묶는다)
  const dir = mkdtempSync(join(tmpdir(), 'jit-carry-'))
  try {
    const older = { version: 'quality-older', digest: 'a'.repeat(64) }
    const prev = { version: 'quality-prev', digest: 'b'.repeat(64) }
    const w = (runId: string, n: number, q: { version: string; digest: string }): void => writeFileSync(join(dir, worksetFileName(runId)), JSON.stringify({
      kind: WORKSET_KIND, version: WORKSET_VERSION_JIT, contract: SUPPLY_JIT_CONTRACT, qualityContract: q,
      runId, takenAt: '2026-10-03T03:15:00.000Z', limit: 20,
      sources: Array.from({ length: n }, (_, k) => ({ sourceSite: 'fx', sourceArticleId: `${runId}-${k}`, slotAt: '2026-10-03T05:00:00.000Z', ageAtSlotH: 4 })),
    }))
    const from = Date.parse('2026-10-01T22:00:00Z')
    const to = Date.parse('2026-10-04T22:00:00Z')
    const names = (): string => otherQualityContractsIn(dir, from, to).map((q) => q.version).join('+')
    w('20261004-211500', 6, QUALITY)
    check('현재 계약 묶음만 있으면 합칠 판 없음(빈 목록) — 승계 후보를 만들지 않는다', otherQualityContractsIn(dir, from, to).length === 0)
    w('20261001-031500', 20, { version: 'quality-outside', digest: 'd'.repeat(64) })
    w('20261002-031500', 20, older)
    w('20261002-091500', 20, older)
    w('20261003-031500', 20, prev)
    w('20261003-091500', 13, prev)
    check('🔴 🔴 **72시간 창 안의 옛 판은 전부 합친다(옛 것부터) — 창 밖 묶음의 판은 들어오지 않는다**',
      names() === 'quality-older+quality-prev', names())
    const prevSet = jitWorksetsIn(dir, from, to, prev)
    check('🔴 판별 cohort 는 그 판 회차만이다(원천 33 · 회차 2)',
      prevSet?.sources === 33 && [...prevSet.byRun.keys()].sort().join() === '20261003-031500,20261003-091500', JSON.stringify(prevSet?.sources))
    check('🔴 현재 계약 cohort 는 그대로다(원천 6) — READY·수율의 분모에 옛 판이 들어오지 않는다', worksetSourcesIn(dir, from, to) === 6)
    check('창을 좁히면 그 밖의 판은 빠진다', otherQualityContractsIn(dir, Date.parse('2026-10-04T00:00:00Z'), to).length === 0)
    w('20261004-011500', 5, { version: 'quality-recovery-only', digest: 'c'.repeat(64) })
    writeFileSync(join(dir, runFileName('20261004-011500')), JSON.stringify({
      runId: '20261004-011500', runTokenShadow: { trigger: 'recovery', launchTrigger: 'recovery' },
    }))
    check('제한 복구 회차의 판은 합치지 않는다', names() === 'quality-older+quality-prev', names())
    writeFileSync(join(dir, worksetFileName('20261004-051500')), '{broken')
    check('🔴 묶음 하나라도 못 읽으면 합칠 판이 없다(빈 목록) — 모르는 표본을 합치지 않는다', otherQualityContractsIn(dir, from, to).length === 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }

  // 합친 비용 귀속 — 분자는 창 안 모든 판 회차 정산 · 분모는 현재 공개+예정 + 옛 판 공개
  const line = (run: string, key: string, usd: number): LedgerEntry => ({
    runId: `${run}-d`, stage: 'judge', attemptId: `${run}-${key}-${usd}`, requestNo: 0, provider: 'google',
    apiModelId: 'm', model: 'm', status: 'settled', blockCode: null, countedInputTokens: null, maxOutputTokens: 1, reservedUsd: 0.5,
    inputTokens: null, outputTokens: null, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [], settledUsd: usd,
    pricingVersion: null, startedAt: '', endedAt: null, errorCode: null, sourceKey: key, supplyContract: SUPPLY_JIT_CONTRACT,
  })
  const row = (id: string, status: string, fate: CohortRow['fate'] = null): CohortRow => ({ id, status, hash: articleIdHashOf('fx', id), fate })
  const curRows = [row('c1', 'APPROVED', 'scheduled')]
  const prevRows = [row('p1', 'PUBLISHED'), row('p2', 'PUBLISHED'), row('p3', 'APPROVED', 'unknown'), row('p4', 'EXPIRED')]
  const olderRows = [row('o1', 'PUBLISHED')]
  const merged = supplyCostCarryoverOf({
    versions: ['quality-older', 'quality-prev', 'quality-now'],
    entries: [
      line('20261004-211500', articleIdHashOf('fx', 'c1'), 0.11),
      line('20261003-091500', articleIdHashOf('fx', 'p1'), 0.03), line('20261003-091500', articleIdHashOf('fx', 'p2'), 0.03),
      line('20261003-091500', articleIdHashOf('fx', 'p3'), 0.03), line('20261003-031500', articleIdHashOf('fx', 'p4'), 0.04),
      line('20261002-091500', articleIdHashOf('fx', 'o1'), 0.05),
      line('20260930-091500', articleIdHashOf('fx', 'outside'), 9),
    ],
    current: { rows: curRows, fates: cohortFatesOf(curRows), cohortRuns: new Set(['20261004-211500']) },
    prior: [
      { rows: olderRows, fates: cohortFatesOf(olderRows), cohortRuns: new Set(['20261002-091500']) },
      // 옛 판 대기 행에 예정(scheduled)이 섞여 들어와도 결과로 세지 않는다
      { rows: prevRows, fates: { ...cohortFatesOf(prevRows), scheduled: 5 }, cohortRuns: new Set(['20261003-031500', '20261003-091500']) },
    ],
  })
  check('🔴 🔴 **합친 표본 = (창 안 세 판 정산 $0.29) ÷ (현재 예정 1 + 옛 판 공개 3) — 옛 판 대기·창 밖 회차 $9 는 밖**',
    merged !== null && merged.fact.results === 4 && Math.abs(merged.attribution.totalUsd - 0.29) < 1e-9
    && Math.abs((merged.fact.usdPerSlotValidResult ?? 0) - 0.0725) < 1e-9 && merged.attribution.otherCohortUsd === 9
    && merged.fact.versions.join('+') === 'quality-older+quality-prev+quality-now' && merged.fact.trialCost?.settledRequests === 6,
    JSON.stringify(merged))
  check('장부를 못 읽었으면 승계 후보도 없다(null)',
    supplyCostCarryoverOf({ versions: ['quality-prev', 'quality-now'], entries: null,
      current: { rows: curRows, fates: cohortFatesOf(curRows), cohortRuns: new Set() },
      prior: [{ rows: prevRows, fates: cohortFatesOf(prevRows), cohortRuns: new Set() }] }) === null)
  const facts = strip('scripts/lib/stage-preflight-facts.mts')
  check('🔴 배선 — 사실 수집이 창 안 옛 판 cohort 를 같은 판독기·같은 창으로 읽어 승계 후보를 사실에 싣는다(현재 cohort 는 그대로)',
    /const otherQualities = otherQualityContractsIn\(i\.dataDir, win\.capacity\.from\.getTime\(\), win\.capacity\.to\.getTime\(\)\)/.test(facts)
    && /const \{ from: windowFrom, to: windowTo \} = win\.capacity/.test(facts)
    && /matched: new Set\(\), horizon: i\.proofSlots, now: i\.now, quality,/.test(facts)
    && /\n    supplyCostCarryover,\n/.test(facts)
    && /sources: worksetSources, \.\.\.fates,\n\s+usdPerSlotValidResult: costAttribution\?\.usdPerSlotValidResult \?\? null,/.test(facts))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
console.log('🔴 DB 0 · 네트워크 0 · provider 0 · 임시 파일만(정리함).')
if (fail > 0) process.exit(1)
