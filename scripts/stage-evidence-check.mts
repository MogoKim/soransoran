#!/usr/bin/env tsx
/**
 * 🔴 **단계 승격 운영 증거 검사 — 순수 fixture. DB 0 · 네트워크 0 · 파일 write 0** (2026-09-29 P0)
 *
 *   ① 증거 판정 — PASS 기준선과 조건마다의 반례(댓글 없음 · 60분 초과 · 감사 · 결함 · 중복 · 비용 · 수동 · 편수)
 *   ② 시험 계획 — PASS → 한 칸 위 · FAIL → 같은 단계 재시험 · 모름 → 머문다 · 날짜만으로는 오르지 않는다
 *   ③ controller 끝까지 — 09-29 반례: D3 FAIL 이면 09-30 은 TRIAL d3(재시험)이지 d5 가 아니다
 *   ④ 저장 validator — 재시험 모양은 받고, 근거 없는 d3→d5 는 거절한다 · 옛 d1 기반 행은 그대로 읽힌다
 *
 * 🔴 fixture 는 정본 판정기(`judgeStageEvidence` · `judgeNextPreflight` · `judgeCost` · `validateStoredDecision`)만
 *    지난다 — 손으로 PASS 를 지어내지 않는다. DB 왕복은 `stage:evidence-db-check`(격리 DB)가 본다.
 */
import { readFileSync } from 'node:fs'

import {
  judgeStageEvidence, evidenceReasonOf, STAGE_EVIDENCE_CODES, INTEGRITY_CODES,
  commentProvenanceOf, AUTO_COMMENT_CLOCK_SKEW_MS, type CommentLinkFacts,
  personaCommentProvenanceOf, judgeConversationAudit, CONVERSATION_AUDIT_CODES,
  FOLLOWUP_LANE_DECIDED_BY, FOLLOWUP_LANE_ACTIVITY_DECIDED_BY,
  type StageEvidenceFacts, type EvidencePost, type EvidenceSideSignals, type StageEvidenceVerdict,
} from '../src/lib/stage-evidence'
import { AUTO_FIRST_COMMENT_WINDOW_MS } from '../src/lib/persona-comment-auto-lane'
import { PERSONA_COMMENTS_PER_POST_MAX } from '../src/lib/persona-target-rules'
import { AUTO_LANE_DECIDED_BY, AUTO_LANE_ACTIVITY_DECIDED_BY } from '../src/lib/persona-comment-auto-lane'
import { decideStage, consumerEnvOf, qualitySignalOf, validateForToday, openStageOf, type HealthSignal, type ControllerInputs } from '../src/lib/stage-controller'
import { consecutivePassDays } from '../src/lib/stage-ladder'
import { LADDER_RULE } from '../src/lib/ladder-table'
import { nextStage } from '../src/lib/stage-decision-contract'
import {
  validateStoredDecision, STAGE_DECISION_VERSION, DECISION_WRITER, previousKstDate,
  type ValidatedStageDecision,
} from '../src/lib/stage-decision-contract'
import { RUNTIME_PROFILES as PROFILES, type RuntimeStage } from '../src/lib/scale-profile'
import { judgeNextPreflight, type PreflightFacts } from '../src/lib/stage-ladder-generic'
import { RUNNER_GRID } from './lib/stage-preflight-facts.mjs'
import { fakeEvidenceGate } from './lib/fake-source-evidence.mjs'
import { judgeCost } from '../src/lib/ops-status'
import {
  recordedSupplyBudgetOf, supplyProofCostObservationOf, tallyOf,
  type DayTally, type LedgerEntry,
} from '../src/lib/llm-ledger'
import { SUPPLY_JIT_CONTRACT } from '../src/lib/supply-intent'
import { PRICING_VERSION } from '../src/lib/llm-pricing'
import {
  judgeSupplyCostEnvelope, supplyCostContractOf, supplyCostProofBudgetUsd, supplyCostRecordedBudgetCapOf,
  supplyCostScheduledSlotOf, usesSupplyCostEnvelope, SUPPLY_COST_ENVELOPE_EFFECTIVE_KST_DATE,
  supplyCostContractHistory, validSupplyCostContractHistory,
} from '../src/lib/supply-cost-envelope'
import { SUPPLY_RUN_SLOTS_KST, SUPPLY_RUN_WINDOW_MS } from '../src/lib/supply-schedule-contract'
import { budgetWindowShadowOf, supplyRunIdOf } from '../src/lib/supply-run-token'
import { parsePoolDoc, cardToPersona } from '../src/lib/persona-pool-card'
import { PERSONA_POOL_DOC } from './lib/voice-runtime.mjs'
import { prepareCandidates, type QueueCandidate } from '../src/lib/supply-candidates'
import { postIdWithSourcePlan } from './lib/plan-fixture-ids.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else {
    fail += 1
    console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

// ── 날짜 — 공급 비용 계약(envelope) 시행 뒤의 하루 ──
const D = '2026-11-20'
const TODAY = '2026-11-21'
const NOW = new Date('2026-11-21T07:00:00+09:00')
const AT = NOW.toISOString()
const T0 = Date.parse(`${D}T09:30:00+09:00`)
const HOUR = 3600_000
const MIN = 60_000

// ── ① 사실 fixture ──
const defaultThread = (i: number): EvidencePost['personaComments'][number][] => [
  { personaId: `commenter-${i}`, createdAtMs: T0 + i * 4 * HOUR + 5 * MIN, topLevel: true, provenance: 'auto' },
  ...[1, 2, 3, 4, 5].map((k) => ({
    personaId: `voice-${i}-${k}`, createdAtMs: T0 + i * 4 * HOUR + (k + 1) * 15 * MIN, topLevel: true, provenance: 'followup' as const,
  })),
]
/** 🔴 기준선 — 자동 READY(AUTO_DECIDER) 로 무인 발행된 글 · 감사 표본은 첫 글 하나(정본 표본 ceil(3×0.2)=1) */
/** 글 id — 계획 = 원천 수(6)가 되는 id(분포 뽑기가 원천을 넘지 않는다). 감사 표본도 같은 id 를 쓴다 */
const pid = (i: number): string => postIdWithSourcePlan(`p-${i}`, 6)
const post = (i: number, o: Partial<EvidencePost> = {}): EvidencePost => ({
  postId: pid(i), queueId: `q-${i}`,
  publishedAtMs: T0 + i * 4 * HOUR, unattended: true, queueRows: 1, publishLogs: 1, authorPersonaId: `author-${i}`,
  decider: 'auto', release: 'STAMPED_ELIGIBLE',
  // 🔴 원천 댓글 6 · 계획 6(pid 로 고른 글) — 아래 첫 댓글 1 + 추가 5 로 계획을 다 채운 글
  sourceComments: 6,
  // 첫 댓글 5분 뒤 + 추가 댓글 5건(화자 5명) — 결의 통과선을 넉넉히 넘는 글
  personaComments: defaultThread(i),
  conversationComments: defaultThread(i).map((c, k) => ({
    id: `dc-${i}-${k}`, personaId: c.personaId, parentId: null, commentOrigin: 'PERSONA', isDeleted: false,
    createdAtMs: c.createdAtMs, reportedAtMs: null, provenance: c.provenance,
  })),
  ...o,
})
/** 🔴 감사 표본 한 행 — 그날 자동 target(postId·queueId)에 속해야 표본으로 센다 */
const sample = (i: number, o: Partial<{ postId: string; queueId: string; judged: boolean }> = {}) => ({
  postId: pid(i), queueId: `q-${i}`, judged: true, ...o,
})
const JUDGED = sample(0)
const CLEAN_AUDITS = {
  rows: [JUDGED],
}
const facts = (stage: RuntimeStage = 'd3', o: Partial<StageEvidenceFacts> = {}): StageEvidenceFacts => ({
  kstDate: D, stage,
  decision: { kstDate: D, release: stage, decidedBy: DECISION_WRITER },
  posts: Array.from({ length: PROFILES[stage].dailyTarget }, (_, i) => post(i)),
  readAtMs: NOW.getTime() + 24 * HOUR,
  orphanPublishLogs: 0, unloggedPublishes: 0, audits: CLEAN_AUDITS, ...o,
})
/** 🔴 비용은 정본 `judgeCost` 로 만든다 — health 를 손으로 적지 않는다 */
const tally = (usd: number, overruns = 0): DayTally => ({ ...tallyOf([]), settledUsd: usd, overruns })
const costOk = judgeCost({ uses: true, tally: tally(0.01), ledgerError: null, settleHold: null, capUsd: 1 })
const SUPPLY_COST_OK = {

  wholeDayCriticalHealth: 'ok',
  envelope: { settledRequests: 20, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.08, budgetUsd: 1 },
} as const
const side = (o: Partial<EvidenceSideSignals> = {}): EvidenceSideSignals => ({
  cost: [
    { lane: 'comment', name: '댓글 장부', health: costOk.health },
    { lane: 'audit', name: '감사 장부', health: costOk.health },
  ],
supplyCostEvidence: SUPPLY_COST_OK, ...o,
})
const judge = (f: StageEvidenceFacts | null, s: EvidenceSideSignals | null = side(), stage: RuntimeStage = 'd3') =>
  judgeStageEvidence(D, stage, f, s)
const has = (v: StageEvidenceVerdict, code: string): boolean => (v.codes as readonly string[]).includes(code)
/** 무결성 코드만 — 글 한 편의 양(댓글 수)이 모자라 붙는 코드와 가른다 */
const integ = (v: StageEvidenceVerdict): string[] => v.codes.filter((c) => (INTEGRITY_CODES as readonly string[]).includes(c))
const failWith = (name: string, v: StageEvidenceVerdict, code: string): void =>
  check(name, v.verdict === 'FAIL' && has(v, code), `${v.verdict} ${v.codes.join(',')}`)

console.log('\n══ 단계 승격 운영 증거 (DB 0 · 네트워크 0) ══')
console.log('\n① 증거 판정 — 기준선과 조건별 반례')
{
  const base = judge(facts())
  check('🟢 기준선 — 여섯 조건을 다 채운 D3 는 PASS', base.verdict === 'PASS' && base.codes.length === 0, base.codes.join(','))
  check('🟢 기준선 — D5 도 dailyTarget(5) 을 채우면 PASS', judge(facts('d5'), side(), 'd5').verdict === 'PASS')
  check('비용 fixture 는 정본 judgeCost 의 ok 다', costOk.health === 'ok')

  // ① 결정
  failWith('🔴 결정 없음 → FAIL', judge(facts('d3', { decision: null })), 'DECISION_MISSING')
  failWith('🔴 사람이 쓴 결정(decidedBy≠controller) → FAIL', judge(facts('d3', {
    decision: { kstDate: D, release: 'd3', decidedBy: 'human' } })), 'DECISION_NOT_CONTROLLER')
  failWith('🔴 결정 공개 단계 ≠ 판정 단계 → FAIL', judge(facts('d3', {
    decision: { kstDate: D, release: 'd1', decidedBy: DECISION_WRITER } })), 'DECISION_STAGE_MISMATCH')

  // ② 수 — 🔴 자동 READY 로 무인 발행된 글만 자동 target 이다(사람 승인 글은 0건). 통과선은 목표의 90%(올림)
  failWith('🔴 자동 target 이 통과선보다 적다(2/3) → FAIL', judge(facts('d3', { posts: [post(0), post(1)] })), 'PUBLISH_SHORT')
  failWith('🔴 dailyTarget 보다 많이 냈다(4/3) → FAIL', judge(facts('d3', { posts: [post(0), post(1), post(2), post(3)] })), 'PUBLISH_OVER')
  const manual = judge(facts('d3', { posts: [post(0), post(1, { unattended: false }), post(2)] }))
  failWith('🔴 자동 READY 글이라도 무인 표식 없이(수동) 나갔으면 자동 target 이 아니다 → FAIL', manual, 'PUBLISH_SHORT')
  check('그때 counts — 자동 target 2', manual.counts.autoTargets === 2, JSON.stringify(manual.counts))
  const humanOnly = judge(facts('d3', { posts: [0, 1, 2].map((i) => post(i, { decider: 'human', personaComments: [] })), audits: { ...CLEAN_AUDITS, rows: [] } }))
  failWith('🔴 🔴 **전부 사람 승인 글 3건 · 감사 0 → 자동 물량 0 · FAIL**', humanOnly, 'PUBLISH_SHORT')
  check('그때 counts — 자동 target 0 · 사람 승인 3', humanOnly.counts.autoTargets === 0 && humanOnly.counts.humanApproved === 3, JSON.stringify(humanOnly.counts))
  failWith('🔴 혼합(자동 2 · 사람 1) — 사람 글은 세지 않는다 → FAIL', judge(facts('d3', { posts: [post(0), post(1), post(2, { decider: 'human' })] })), 'PUBLISH_SHORT')
  const d10Audits = { ...CLEAN_AUDITS, rows: [sample(0), sample(1)] }
  const d10Of = (posts: EvidencePost[]) => judgeStageEvidence(D, 'd10', facts('d10', { posts, audits: d10Audits }), side())
  const ten = Array.from({ length: 10 }, (_, i) => post(i, { publishedAtMs: T0 + i * HOUR,
    personaComments: post(i).personaComments.map((c) => ({ ...c, createdAtMs: c.createdAtMs - i * 3 * HOUR })) }))
  check('🟢 D10 자동 10 → PASS', d10Of(ten).verdict === 'PASS', d10Of(ten).codes.join(','))
  check('🟢 D10 자동 9(목표의 90%) → PASS — 한 편 모자라도 하루가 무효가 되지 않는다', d10Of(ten.slice(0, 9)).verdict === 'PASS', d10Of(ten.slice(0, 9)).codes.join(','))
  failWith('🔴 D10 자동 8 → FAIL', d10Of(ten.slice(0, 8)), 'PUBLISH_SHORT')
  failWith('🔴 D10 자동 11 → FAIL(상한 초과)', d10Of([...ten, post(10)]), 'PUBLISH_OVER')
  failWith('🔴 D10 자동 8 + 사람 1 → FAIL', d10Of([...ten.slice(0, 8), post(9, { decider: 'human' })]), 'PUBLISH_SHORT')

  // ③ 첫 댓글 — 비율(판정 창 = 대기 상한 + 처리 여유). d3·d10 처럼 작은 단계에서는 한 건 누락이 곧 미달이다
  failWith('🔴 3편 중 1편에 Persona 댓글 없음 → FAIL', judge(facts('d3', {
    posts: [post(0, { personaComments: [] }), post(1), post(2)] })), 'FIRST_COMMENT_SHORT')
  const lateFirst = (afterMs: number): EvidencePost => post(0, { personaComments: [
    { personaId: 'c0', createdAtMs: T0 + afterMs, topLevel: true, provenance: 'auto' as const }, ...post(0).personaComments.slice(1)] })
  failWith('🔴 판정 창을 넘겨 붙은 첫 댓글 → 없는 것과 같다', judge(facts('d3', { posts: [lateFirst(LADDER_RULE.firstCommentWindowMs + 1), post(1), post(2)] })), 'FIRST_COMMENT_SHORT')
  check('경계 — 정확히 창 끝은 창 안이다', judge(facts('d3', { posts: [lateFirst(LADDER_RULE.firstCommentWindowMs), post(1), post(2)] })).verdict === 'PASS')
  failWith('🔴 발행 전 시각의 댓글은 창 안이 아니다', judge(facts('d3', { posts: [lateFirst(-MIN), post(1), post(2)] })), 'FIRST_COMMENT_SHORT')
  failWith('🔴 대댓글만 있다 → 최상위 첫 댓글이 없다', judge(facts('d3', { posts: [post(0, {
    personaComments: post(0).personaComments.map((c) => ({ ...c, topLevel: false })) }), post(1), post(2)] })), 'FIRST_COMMENT_SHORT')
  const withComments = (n: number, o: { same?: boolean; self?: boolean } = {}): EvidencePost => post(0, {
    personaComments: Array.from({ length: n }, (_, k) => ({
      personaId: o.self === true && k === n - 1 ? 'author-0' : o.same === true ? 'c-same' : `c${k}`,
      createdAtMs: T0 + (5 + k) * MIN, topLevel: true, provenance: 'auto' as const,
    })),
  })
  const withP0 = (p0: EvidencePost) => facts('d3', { posts: [p0, post(1), post(2)] })
  check('🟢 첫 댓글 레인에서 서로 다른 Persona 여러 건은 결함이 아니다 — 글당 댓글에 그대로 든다', judge(withP0(withComments(6))).verdict === 'PASS')
  failWith('🔴 같은 Persona 2건 → FAIL', judge(withP0(withComments(6, { same: true }))), 'DUP_COMMENT')
  failWith('🔴 자기 글 댓글 → FAIL', judge(withP0(withComments(6, { self: true }))), 'COMMENT_SELF')
  const humanNoComment = judge(facts('d3', { posts: [post(0), post(1), post(2), post(3, { decider: 'human', personaComments: [] })] }))
  check('결은 자동 target 글만 본다 — 사람 승인 글의 댓글 0 은 첫 댓글 미달이 아니다(그 날은 편수 초과로 FAIL)',
    !has(humanNoComment, 'FIRST_COMMENT_SHORT') && has(humanNoComment, 'PUBLISH_OVER'), humanNoComment.codes.join(','))
  failWith('🔴 중복 계약은 사람 승인 글에도 든다 — 같은 Persona 2건 → FAIL', judge(facts('d3', {
    posts: [post(0), post(1), post(2), post(3, { decider: 'human', personaComments: [
      { personaId: 'c9', createdAtMs: T0 + 5 * MIN, topLevel: true, provenance: 'auto' as const }, { personaId: 'c9', createdAtMs: T0 + 9 * MIN, topLevel: true, provenance: 'auto' as const }] })] })), 'DUP_COMMENT')

  // ④ 감사 — 🔴 정본 표본 계약: 판정이 끝난 표본 ≥ auditTarget(자동 target N) = ceil(N×20%) · 전수 감사 아님
  const unknownWith = (name: string, v: StageEvidenceVerdict, code: string): void =>
    check(name, v.verdict === 'UNKNOWN' && has(v, code), `${v.verdict} ${v.codes.join(',')}`)
  const zero = judge(facts('d3', { audits: { ...CLEAN_AUDITS, rows: [] } }))
  unknownWith('🔴 🔴 **자동 target 3 · 감사 표본 0 → AUDIT_COVERAGE_SHORT (selected 0 을 PASS 로 삼키지 않는다)**', zero, 'AUDIT_COVERAGE_SHORT')
  check('그때 counts — 자동 target 3 · 기대 1 · 표본 0', zero.counts.autoTargets === 3 && zero.counts.auditExpected === 1 && zero.counts.auditSampled === 0, JSON.stringify(zero.counts))
  unknownWith('🔴 표본이 그날 자동 target 집합 밖(다른 글)이면 표본으로 세지 않는다', judge(facts('d3', { audits: { ...CLEAN_AUDITS, rows: [sample(9)] } })), 'AUDIT_COVERAGE_SHORT')
  unknownWith('🔴 postId 는 맞는데 queueId 가 다르면 표본이 아니다', judge(facts('d3', { audits: { ...CLEAN_AUDITS, rows: [sample(0, { queueId: 'q-9' })] } })), 'AUDIT_COVERAGE_SHORT')
  unknownWith('🔴 판정 전 표본은 세지 않는다', judge(facts('d3', { audits: { ...CLEAN_AUDITS, rows: [sample(0, { judged: false })] } })), 'AUDIT_COVERAGE_SHORT')
  check('expected 정본 — N=3→1 · N=5→1 · N=10→2 · N=0→0',
    judge(facts('d3')).counts.auditExpected === 1
    && judgeStageEvidence(D, 'd5', facts('d5'), side()).counts.auditExpected === 1
    && d10Of(ten).counts.auditExpected === 2
    && humanOnly.counts.auditExpected === 0)
  const d10 = (rows: ReturnType<typeof sample>[]) => judgeStageEvidence(D, 'd10', facts('d10', { posts: ten, audits: { ...CLEAN_AUDITS, rows } }), side())
  unknownWith('🔴 D10 자동 10 · 기대 2 · 표본 1 → AUDIT_COVERAGE_SHORT', d10([sample(0)]), 'AUDIT_COVERAGE_SHORT')
  unknownWith('🔴 같은 글의 감사 행 2개는 표본 1개다(중복 없이 센다)', d10([sample(0), sample(0)]), 'AUDIT_COVERAGE_SHORT')
  check('🟢 D10 표본 2(서로 다른 글) → PASS', d10([sample(0), sample(5)]).verdict === 'PASS', d10([sample(0), sample(5)]).codes.join(','))
  const unknownDecider = judge(facts('d3', { posts: [post(0), post(1, { decider: 'unknown' }), post(2)] }))
  check('🔴 결정자를 모르는 글(빈 값 · 확인 안 된 machine:*) → AUDIT_TARGET_UNKNOWN · 자동 target 에도 못 든다',
    has(unknownDecider, 'AUDIT_TARGET_UNKNOWN') && has(unknownDecider, 'PUBLISH_SHORT') && unknownDecider.verdict === 'FAIL', unknownDecider.codes.join(','))
  check('🔴 감사 표본의 결함·재시도·시한·글 유실은 하루 판정이 아니라 controller 품질 신호가 막는다(같은 것을 두 번 막지 않는다)',
    qualitySignalOf({ unresolvedDefects: 1, missingPosts: 1, retryableFailures: 1, overdueAudits: 1 }).health === 'bad'
    && !(STAGE_EVIDENCE_CODES as readonly string[]).some((c) => /AUDIT_(DEFECT|OVERDUE|RETRYABLE|MISSING_POST)/.test(c)))

  // ⑤ 중복
  failWith('🔴 한 글을 가리키는 Queue 행이 1 이 아니다 → FAIL', judge(facts('d3', { posts: [post(0, { queueRows: 0 }), post(1), post(2)] })), 'DUP_QUEUE')
  failWith('🔴 한 글의 발행 기록이 둘 → FAIL', judge(facts('d3', { posts: [post(0, { publishLogs: 2 }), post(1), post(2)] })), 'DUP_PUBLISH_LOG')
  failWith('🔴 발행 기록 없는 Queue 발행 → FAIL', judge(facts('d3', { unloggedPublishes: 1 })), 'UNLOGGED_PUBLISH')
  failWith('🔴 글·Queue 없는 발행 기록 → FAIL', judge(facts('d3', { orphanPublishLogs: 1 })), 'PUBLISH_LOG_ORPHAN')

  // ⑥ 비용 — 댓글·감사 장부. 공급은 아래 envelope 하나로 본다
  const over = judgeCost({ uses: true, tally: tally(0.05, 1), ledgerError: null, settleHold: null, capUsd: 1 })
  const ledgerErr = judgeCost({ uses: true, tally: null, ledgerError: '장부 3번째 줄이 JSON 이 아니다', settleHold: null, capUsd: 1 })
  const noCap = judgeCost({ uses: true, tally: tally(0.01), ledgerError: null, settleHold: null, capUsd: null })
  const lanes = (comment: typeof over.health, audit: typeof over.health): EvidenceSideSignals['cost'] => [
    { lane: 'comment', name: '댓글 장부', health: comment }, { lane: 'audit', name: '감사 장부', health: audit }]
  failWith('🔴 댓글 장부 초과(UNSETTLED_OVERRUN) → FAIL', judge(facts(), side({ cost: lanes(over.health, costOk.health) })), 'COST_BAD')
  failWith('🔴 감사 장부 읽기 오류(LEDGER_ERROR) → FAIL', judge(facts(), side({ cost: lanes(costOk.health, ledgerErr.health) })), 'COST_BAD')
  const unk = judge(facts(), side({ cost: lanes(noCap.health, costOk.health) }))
  check('⬚ 상한 없음(NO_BUDGET) → UNKNOWN (PASS 아님)', unk.verdict === 'UNKNOWN' && has(unk, 'COST_UNKNOWN'), unk.verdict)
  check('⬚ 비용 칸이 비었다 → UNKNOWN', judge(facts(), side({ cost: [] })).verdict === 'UNKNOWN')
  check('🔴 공급 회차의 성패는 하루 판정의 입력이 아니다 — 양은 수가 재고 당일 러너는 브레이크 오류 축이 본다',
    !(STAGE_EVIDENCE_CODES as readonly string[]).some((c) => c.startsWith('RUNNER_')))

  // ⑥-b 공급 비용 증거 — 그날 정기 회차 전부의 비용 envelope 하나를 쓴다
  {
    const base = facts()  // d3 PASS 기준선
    const vNull = judge(base, side({ supplyCostEvidence: null }))
    check('⬚ 공급 장부를 못 읽었다 → UNKNOWN (COST_UNKNOWN)',
      vNull.verdict === 'UNKNOWN' && has(vNull, 'COST_UNKNOWN'), `${vNull.verdict} ${vNull.codes.join(',')}`)

    // 장부 판독 함수 자체의 반례 — 그날 정기 회차 전부가 비용 표본이다(낮 회차와 밤 회차를 가르지 않는다).
    // 회차 시각은 바퀴 표(`SUPPLY_RUN_SLOTS_KST`)에서 계산한다 — 여기 손으로 적지 않는다.
    const EFFECTIVE = '2026-11-05'
    const SLOT_MINUTES = SUPPLY_RUN_SLOTS_KST.map((slot) => slot.hour * 60 + slot.minute).sort((a, b) => a - b)
    const WINDOW_MINUTES = SUPPLY_RUN_WINDOW_MS / MIN
    /** 낮 회차(가운데) · 밤 회차(그날 마지막) · 표식 대조용 다른 회차(그날 첫) */
    const DAY_SLOT = SLOT_MINUTES[Math.floor(SLOT_MINUTES.length / 2)]!
    const NIGHT_SLOT = SLOT_MINUTES.at(-1)!
    const FIRST_SLOT = SLOT_MINUTES[0]!
    const hhmm = (minute: number): string =>
      `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
    /** KST 그날 자정에서 `minute` 분 `second` 초 뒤의 순간 */
    const kstAt = (date: string, minute: number, second = 0): string =>
      new Date(Date.parse(`${date}T00:00:00+09:00`) + minute * MIN + second * 1000).toISOString()
    const labelOf = (date: string, minute: number): string => `${date} ${hhmm(minute)}`
    const ledgerRunIdAt = (at: string): string => `${supplyRunIdOf(new Date(at))}-d`
    const naturalShadow = (slot: string): NonNullable<LedgerEntry['runTokenShadow']> => ({
      ok: true, code: null, tokenId: `token-${slot}`, trigger: 'scheduled', launchTrigger: 'scheduled',
      absorbedTrigger: null, absorbedAt: null, pass: 0, budgetWindow: slot,
    })
    /** 회차 `slot` 이 시작 2초 뒤에 뜨고, 그 회차 안에서 `startOffsetMin` 분 뒤에 보낸 유료 요청 한 줄의 회차 표식 */
    const inSlot = (slot: number, startOffsetMin = 1, date = EFFECTIVE): Partial<LedgerEntry> => ({
      runId: ledgerRunIdAt(kstAt(date, slot, 2)),
      startedAt: kstAt(date, slot + startOffsetMin), endedAt: kstAt(date, slot + startOffsetMin, 25),
      runKind: 'scheduled', runSlot: labelOf(date, slot), runTokenShadow: naturalShadow(labelOf(date, slot)),
    })
    const base0 = (o: Partial<LedgerEntry>): LedgerEntry => ({
      runId: 'unset', stage: 'draftGen', attemptId: 'a', requestNo: 0,
      provider: 'google', apiModelId: 'm', model: 'm',
      status: 'usageUnknown', blockCode: null,
      countedInputTokens: 100, maxOutputTokens: 1024, reservedUsd: 0.006, inputTokens: null,
      outputTokens: null, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [],
      settledUsd: null, pricingVersion: PRICING_VERSION,
      startedAt: 'unset', endedAt: null,
      errorCode: 'TIMEOUT', budgetCapUsd: 1.2, budgetSource: 'process-override',
      budgetDailyUsd: 1.2, budgetCeilingUsd: 1.2,
      sourceKey: 'src-hash-A', supplyContract: SUPPLY_JIT_CONTRACT, ...inSlot(DAY_SLOT), ...o,
    })
    const newFacts = {
      ...base, kstDate: EFFECTIVE,
      decision: { ...base.decision!, kstDate: EFFECTIVE },
    }
    const settled = Array.from({ length: 20 }, (_, i) => base0({
      attemptId: `s-${i}`, requestNo: i, sourceKey: `src-${i}`,
      status: 'settled', settledUsd: 0.004, inputTokens: 100, outputTokens: 200, errorCode: null,
    }))
    const dayUnknown = base0({ ...inSlot(DAY_SLOT, 2), attemptId: 'u-day', requestNo: 21, sourceKey: 'src-u-day' })
    const nightUnknown = base0({ ...inSlot(NIGHT_SLOT), attemptId: 'u-night', requestNo: 22, sourceKey: 'src-u-night' })
    const nightSettled = base0({
      ...inSlot(NIGHT_SLOT, 3), attemptId: 's-night', requestNo: 23, sourceKey: 'src-s-night',
      status: 'settled', settledUsd: 0.004, inputTokens: 100, outputTokens: 200, errorCode: null,
    })
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-12
    const slotOf = (runAt: string, runSlot: string, runKind: LedgerEntry['runKind'] = 'scheduled') =>
      supplyCostScheduledSlotOf({ runId: ledgerRunIdAt(runAt), runKind, runSlot })
    check(`🟢 UTC runId 와 KST 회차 표식이 같은 회차면 그 회차다 — 그날 정기 회차 ${SLOT_MINUTES.length}개 전부`,
      SLOT_MINUTES.every((slot) => {
        const got = slotOf(kstAt(EFFECTIVE, slot, 4), labelOf(EFFECTIVE, slot))
        return got?.minute === slot && got.kstDate === EFFECTIVE
      }))
    // 지금 시각표에 없는 옛 회차 시각. 비용 증거는 기록된 표식끼리의 정합만 본다 — 지금 표와 대조하지 않는다.
    const OFF_TABLE_SLOT = 14 * 60 + 15
    check('🟢 지금 시각표에 없는 회차 표식도 runId 와 정합이면 통과한다 — 바퀴 시각을 바꾼 날 전날 장부가 그대로 읽힌다',
      !SLOT_MINUTES.includes(OFF_TABLE_SLOT)
      && slotOf(kstAt(EFFECTIVE, OFF_TABLE_SLOT, 2), labelOf(EFFECTIVE, OFF_TABLE_SLOT))?.minute === OFF_TABLE_SLOT)
    check('🔴 표식과 runId 가 서로 다른 회차면 정기 회차 증거가 아니다 (낮 runId · 밤 표식 / 밤 runId · 낮 표식)',
      slotOf(kstAt(EFFECTIVE, DAY_SLOT, 2), labelOf(EFFECTIVE, NIGHT_SLOT)) === null
      && slotOf(kstAt(EFFECTIVE, NIGHT_SLOT, 2), labelOf(EFFECTIVE, DAY_SLOT)) === null)
    check('🔴 runId 가 표식 회차의 창 밖이면 증거가 아니다 — 시작 포함 · 창 끝 제외 · 시작 1초 전 제외',
      slotOf(kstAt(EFFECTIVE, DAY_SLOT), labelOf(EFFECTIVE, DAY_SLOT))?.minute === DAY_SLOT
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT + WINDOW_MINUTES - 1, 59), labelOf(EFFECTIVE, DAY_SLOT))?.minute === DAY_SLOT
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT + WINDOW_MINUTES), labelOf(EFFECTIVE, DAY_SLOT)) === null
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT - 1, 59), labelOf(EFFECTIVE, DAY_SLOT)) === null)
    check('🔴 표식 날짜와 runId 날짜가 다르면 증거가 아니다 (같은 시각 · 하루 뒤 runId)',
      slotOf(kstAt('2026-11-06', DAY_SLOT, 2), labelOf(EFFECTIVE, DAY_SLOT)) === null)
    check('🔴 모양이 틀린 표식(없는 시각 · 초 포함 · 빈 값)과 손 실행은 회차를 만들지 못한다',
      slotOf(kstAt(EFFECTIVE, DAY_SLOT, 2), `${EFFECTIVE} 24:00`) === null
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT, 2), `${EFFECTIVE} ${hhmm(DAY_SLOT)}:00`) === null
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT, 2), '') === null
      && slotOf(kstAt(EFFECTIVE, DAY_SLOT, 2), labelOf(EFFECTIVE, DAY_SLOT), 'manual') === null
      && supplyCostScheduledSlotOf({ runId: 'not-a-run-id', runKind: 'scheduled', runSlot: labelOf(EFFECTIVE, DAY_SLOT) }) === null)
    check('🔴 KST를 UTC처럼 적은 가짜 runId는 정기 회차 증거가 아니다',
      supplyCostScheduledSlotOf({
        runId: `${EFFECTIVE.replace(/-/g, '')}-${hhmm(DAY_SLOT).replace(':', '')}02-d`,
        runKind: 'scheduled', runSlot: labelOf(EFFECTIVE, DAY_SLOT),
      }) === null)

    const observation = supplyProofCostObservationOf([...settled, dayUnknown], EFFECTIVE)
    check('🟢 낮 회차 — 정산 20 · 미상 1 · 귀속 불명 0 · 당시 예산은 장부에 기록된 상한에서 읽는다',
      observation.settledRequests === 20 && observation.usageUnknownRequests === 1
      && observation.ineligibleRequests === 0 && observation.recordedDailyCapUsd === 1.2
      && near(observation.riskUsd, 20 * 0.004 + 0.006),
      JSON.stringify(observation))
    const withNight = supplyProofCostObservationOf([...settled, dayUnknown, nightSettled, nightUnknown], EFFECTIVE)
    check('🟢 밤 회차 요청도 표본에 든다 — 정산 수 · 미상 수 · 위험액에 모두 포함(조용히 빠지지 않는다)',
      withNight.settledRequests === 21 && withNight.usageUnknownRequests === 2 && withNight.ineligibleRequests === 0
      && near(withNight.settledUsd, 21 * 0.004) && near(withNight.usageUnknownReservedUsd, 2 * 0.006)
      && near(withNight.riskUsd, 21 * 0.004 + 2 * 0.006) && withNight.recordedDailyCapUsd === 1.2,
      JSON.stringify(withNight))
    const boundedSide = side({ supplyCostEvidence: {
      wholeDayCriticalHealth: 'ok',
      envelope: { ...observation, budgetUsd: 1 },
    } })
    const bounded = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, boundedSide)
    check('🟢 새 계약 — 정산 20 + 미상 1, 비율·예약·예산 충족 → PASS',
      bounded.verdict === 'PASS' && bounded.counts.supplyUsageUnknown === 1,
      `${bounded.verdict} ${bounded.codes.join(',')}`)
    const nightTipsRatio = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({ supplyCostEvidence: {
      wholeDayCriticalHealth: 'ok',
      envelope: { ...supplyProofCostObservationOf([...settled, dayUnknown, nightUnknown], EFFECTIVE), budgetUsd: 1 },
    } }))
    check('⬚ 밤 회차 미상 1건이 더해지면 정산 비율(20/22)이 95% 아래로 내려가 그날 증거가 UNKNOWN 이다 — 밤 요청이 판정에 실제로 든다',
      nightTipsRatio.verdict === 'UNKNOWN' && has(nightTipsRatio, 'COST_UNKNOWN')
      && nightTipsRatio.counts.supplyUsageUnknown === 2,
      `${nightTipsRatio.verdict} ${nightTipsRatio.codes.join(',')} ${JSON.stringify(nightTipsRatio.counts)}`)
    const criticalWholeDayBad = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({
      supplyCostEvidence: boundedSide.supplyCostEvidence === null ? null : {
        ...boundedSide.supplyCostEvidence, wholeDayCriticalHealth: 'bad',
      },
    }))
    failWith('🔴 새 계약 — 장부 판독·정산 보류·예약 초과 같은 whole-day 중대 결함은 계속 FAIL',
      criticalWholeDayBad, 'COST_BAD')
    const nonSupplyBad = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({
      cost: [
        { lane: 'comment', name: '댓글 장부', health: 'bad' },
        { lane: 'audit', name: '감사 장부', health: 'ok' },
      ],
      supplyCostEvidence: boundedSide.supplyCostEvidence,
    }))
    failWith('🔴 새 계약 — 댓글·감사 장부 bad는 계속 그날 증거를 막는다', nonSupplyBad, 'COST_BAD')
    const missingAuditLane = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({
      cost: [{ lane: 'comment', name: '댓글 장부', health: 'ok' }],
      supplyCostEvidence: boundedSide.supplyCostEvidence,
    }))
    check('⬚ 새 계약 — 댓글·감사 lane 중 하나라도 누락되면 PASS가 아니다',
      missingAuditLane.verdict === 'UNKNOWN' && has(missingAuditLane, 'COST_UNKNOWN'),
      `${missingAuditLane.verdict} ${missingAuditLane.codes.join(',')}`)

    const tooThin = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({ supplyCostEvidence: {
      wholeDayCriticalHealth: 'ok',
      envelope: { settledRequests: 18, usageUnknownRequests: 1, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.1, budgetUsd: 1 },
    } }))
    check('⬚ 새 계약 — 정산 표본 20 미만은 PASS가 아니라 UNKNOWN',
      tooThin.verdict === 'UNKNOWN' && has(tooThin, 'COST_UNKNOWN'), `${tooThin.verdict} ${tooThin.codes.join(',')}`)
    const tooRisky = judgeStageEvidence(EFFECTIVE, 'd3', newFacts, side({ supplyCostEvidence: {
      wholeDayCriticalHealth: 'ok',
      envelope: { settledRequests: 20, usageUnknownRequests: 1, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 1.01, budgetUsd: 1 },
    } }))
    failWith('🔴 새 계약 — 예약 포함 위험액이 예산을 넘으면 FAIL', tooRisky, 'COST_BAD')
    const noReservation = supplyProofCostObservationOf([...settled, { ...dayUnknown, reservedUsd: null }], EFFECTIVE)
    check('⬚ 새 계약 — 미상 요청의 양수 예약이 없으면 ineligible로 닫힌다',
      noReservation.ineligibleRequests === 1 && noReservation.usageUnknownRequests === 0,
      JSON.stringify(noReservation))

    const nightOnly = supplyProofCostObservationOf([...settled, nightUnknown], EFFECTIVE)
    const nightOnlyDayTally = tallyOf([...settled, nightUnknown])
    check('🟢 밤 회차 미상은 비용 표본과 하루 열린 예약 양쪽에 같은 금액으로 남는다 — 두 판독이 갈리지 않는다',
      nightOnly.settledRequests === 20 && nightOnly.usageUnknownRequests === 1 && nightOnly.ineligibleRequests === 0
      && nightOnly.usageUnknownReservedUsd === nightUnknown.reservedUsd
      && nightOnlyDayTally.usageUnknownUsd === nightUnknown.reservedUsd
      && nightOnlyDayTally.openReservedUsd === nightUnknown.reservedUsd,
      `${JSON.stringify(nightOnly)} ${JSON.stringify(nightOnlyDayTally)}`)

    const badLabel = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown, runSlot: labelOf(EFFECTIVE, NIGHT_SLOT), runTokenShadow: naturalShadow(labelOf(EFFECTIVE, NIGHT_SLOT)),
      },
    ], EFFECTIVE)
    check('⬚ 낮 회차 runId 에 밤 회차 표식(장부·token 모두)을 붙인 요청은 조용히 버리지 않고 ineligible',
      badLabel.ineligibleRequests === 1 && badLabel.usageUnknownRequests === 0, JSON.stringify(badLabel))
    const badTokenWindow = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, runTokenShadow: naturalShadow(labelOf(EFFECTIVE, FIRST_SLOT)) },
    ], EFFECTIVE)
    check('⬚ 자연 token의 budgetWindow과 장부 runSlot이 다르면 ineligible로 닫는다',
      badTokenWindow.ineligibleRequests === 1 && badTokenWindow.usageUnknownRequests === 0,
      JSON.stringify(badTokenWindow))
    const badStart = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, startedAt: kstAt(EFFECTIVE, NIGHT_SLOT + 1) },
    ], EFFECTIVE)
    check('⬚ 낮 회차 표식의 요청이 밤 회차 시각에 시작했으면 조용히 빼지 않고 ineligible — 시작 시각으로 회차를 다시 추측하지 않는다',
      badStart.ineligibleRequests === 1 && badStart.usageUnknownRequests === 0, JSON.stringify(badStart))
    // 손 실행(정기 회차 귀속 없음)은 하루 어느 시각에 보냈든 귀속 불명이다 — 시각으로 "증거 밖"이 되는 구간이 없다.
    const inAnyWindow = (minute: number): boolean =>
      SLOT_MINUTES.some((slot) => minute >= slot && minute < slot + WINDOW_MINUTES)
    const GAP_MINUTE = Array.from({ length: 24 * 60 }, (_, minute) => minute).find((minute) => !inAnyWindow(minute)) ?? null
    if (GAP_MINUTE === null) throw new Error('회차 창이 하루를 전부 덮는다 — 창 사이 시각을 만들 수 없다')
    const manualAt = (minute: number): LedgerEntry => ({
      ...dayUnknown, attemptId: `manual-${minute}`, runKind: 'manual', runSlot: null,
      runId: ledgerRunIdAt(kstAt(EFFECTIVE, minute)),
      startedAt: kstAt(EFFECTIVE, minute, 5), endedAt: kstAt(EFFECTIVE, minute, 15),
    })
    const manualTimes: readonly (readonly [string, number])[] = [
      ['낮 회차 창 안', DAY_SLOT + 10], ['밤 회차 창 안', NIGHT_SLOT + 10], ['어느 회차 창에도 없는 시각', GAP_MINUTE],
      ['첫 회차 전', Math.max(0, FIRST_SLOT - 30)], ['마지막 회차 창이 끝난 뒤', Math.min(24 * 60 - 1, NIGHT_SLOT + WINDOW_MINUTES + 5)],
    ]
    const manualSeen = manualTimes.map(([name, minute]) =>
      ({ name, minute, o: supplyProofCostObservationOf([...settled, manualAt(minute)], EFFECTIVE) }))
    check('⬚ 손 실행 유료 요청은 어느 시각이든 귀속 불명 — 회차 창 안 · 창 사이 · 첫 회차 전 · 마지막 회차 뒤 모두 ineligible 1',
      manualSeen.length === 5
      && manualSeen.every(({ o }) => o.ineligibleRequests === 1 && o.usageUnknownRequests === 0 && o.settledRequests === 20),
      JSON.stringify(manualSeen.map(({ name, minute, o }) => [name, minute, o.ineligibleRequests, o.usageUnknownRequests])))
    const otherDayRow = { ...dayUnknown, ...inSlot(DAY_SLOT, 1, '2026-11-04'), attemptId: 'other-day-row' }
    const mixedDate = supplyProofCostObservationOf([...settled, otherDayRow], EFFECTIVE)
    check('⬚ 날짜 혼합 — 11-04 회차의 정합한 행을 11-05 장부에 섞으면 조용히 포함하지 않고 ineligible',
      mixedDate.ineligibleRequests === 1 && mixedDate.settledRequests === 20,
      JSON.stringify(mixedDate))
    const corruptStartedAt = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, startedAt: 'not-an-instant', runSlot: null },
    ], EFFECTIVE)
    check('⬚ 해당 날짜 장부의 손상된 요청 시각은 조용히 버리지 않고 ineligible',
      corruptStartedAt.ineligibleRequests === 1 && corruptStartedAt.usageUnknownRequests === 0,
      JSON.stringify(corruptStartedAt))
    const badPrice = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, pricingVersion: 'old-price' },
    ], EFFECTIVE)
    check('⬚ 현재 가격표와 다른 요청은 bounded 근거로 쓰지 않는다',
      badPrice.ineligibleRequests === 1 && badPrice.usageUnknownRequests === 0, JSON.stringify(badPrice))
    const mixedBudget = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, budgetDailyUsd: 0.5, budgetCapUsd: 0.5 },
    ], EFFECTIVE)
    check('🟢 같은 날 표본의 승인된 cap이 달라도 가장 큰 유효 cap으로 위험을 판정한다',
      mixedBudget.ineligibleRequests === 0 && mixedBudget.usageUnknownRequests === 1
      && mixedBudget.recordedDailyCapUsd === 1.2, JSON.stringify(mixedBudget))
    const missingBudgetSource = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, budgetSource: undefined },
    ], EFFECTIVE)
    check('⬚ 기록 예산의 출처가 없으면 bounded 근거로 쓰지 않는다',
      missingBudgetSource.ineligibleRequests === 1 && missingBudgetSource.usageUnknownRequests === 0,
      JSON.stringify(missingBudgetSource))

    const startedAtOffset = (slot: number, offsetMin: number) => supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, ...inSlot(slot, offsetMin) },
    ], EFFECTIVE)
    const windowEdges = [DAY_SLOT, NIGHT_SLOT].map((slot) => ({
      slot, last: startedAtOffset(slot, WINDOW_MINUTES - 1), past: startedAtOffset(slot, WINDOW_MINUTES),
    }))
    check('🟢 회차 창은 시작 포함·45분 끝 제외 — 낮·밤 회차 모두 창 마지막 분은 표본, 창 끝 시각은 ineligible',
      windowEdges.every(({ last, past }) => last.usageUnknownRequests === 1 && last.ineligibleRequests === 0
        && past.usageUnknownRequests === 0 && past.ineligibleRequests === 1),
      JSON.stringify(windowEdges.map(({ slot, last, past }) =>
        [hhmm(slot), last.usageUnknownRequests, last.ineligibleRequests, past.usageUnknownRequests, past.ineligibleRequests])))
    const unlabeledNight = supplyProofCostObservationOf([
      ...settled, { ...nightUnknown, runKind: null },
    ], EFFECTIVE)
    check('⬚ 밤 회차 시각의 요청도 runKind 가 손상되면 조용히 빠지지 않고 ineligible',
      unlabeledNight.usageUnknownRequests === 0 && unlabeledNight.ineligibleRequests === 1,
      JSON.stringify(unlabeledNight))
    const manualDifferentCap = recordedSupplyBudgetOf([
      ...settled, {
        ...nightUnknown, runKind: 'manual', runSlot: null,
        budgetDailyUsd: 0.5, budgetCapUsd: 0.5,
      },
    ], EFFECTIVE)
    check('🟢 같은 날 요청의 승인된 cap이 달라도 whole-day 예산은 가장 큰 유효 cap을 쓴다',
      manualDifferentCap.kind === 'valid' && manualDifferentCap.capUsd === 1.2,
      JSON.stringify(manualDifferentCap))
    const mixedContractDay = recordedSupplyBudgetOf([
      ...settled, { ...nightUnknown, supplyContract: 'supply-jit-v1' },
    ], EFFECTIVE)
    check('🟢 하루 예산은 콘텐츠 계약과 분리 — 옛 계약 행도 기록 상한·출처가 같으면 예산 근거는 유효',
      mixedContractDay.kind === 'valid' && mixedContractDay.capUsd === 1.2,
      JSON.stringify(mixedContractDay))
    const missingDayCap = recordedSupplyBudgetOf([
      ...settled, { ...nightUnknown, budgetCapUsd: null },
    ], EFFECTIVE)
    check('⬚ 계약과 무관하게 하루 기록 상한이 빠지면 예산은 invalid로 닫는다',
      missingDayCap.kind === 'invalid' && missingDayCap.capUsd === null, JSON.stringify(missingDayCap))
    const unapprovedDayCap = recordedSupplyBudgetOf([
      ...settled, {
        ...nightUnknown, budgetDailyUsd: 2, budgetCeilingUsd: 2, budgetCapUsd: 2,
      },
    ], EFFECTIVE)
    check('🔴 승인 천장보다 큰 기록 cap은 whole-day 예산 근거가 아니다',
      unapprovedDayCap.kind === 'invalid' && unapprovedDayCap.capUsd === null,
      JSON.stringify(unapprovedDayCap))
    const delayedPastWindow = supplyProofCostObservationOf([
      ...settled,
      {
        // 밤 회차가 창을 넘겨 이어 보낸 요청 — 러너는 창 밖 요청을 손 실행으로 적는다
        ...nightUnknown, attemptId: 'u-night-delayed', runKind: 'manual', runSlot: null,
        startedAt: kstAt(EFFECTIVE, NIGHT_SLOT + WINDOW_MINUTES + 5), endedAt: kstAt(EFFECTIVE, NIGHT_SLOT + WINDOW_MINUTES + 5, 10),
      },
      {
        // 같은 지연 요청이 회차 표식을 그대로 달고 있는 모양
        ...nightUnknown, attemptId: 'u-night-delayed-labeled',
        startedAt: kstAt(EFFECTIVE, NIGHT_SLOT + WINDOW_MINUTES + 5), endedAt: kstAt(EFFECTIVE, NIGHT_SLOT + WINDOW_MINUTES + 5, 10),
      },
    ], EFFECTIVE)
    check('⬚ 45분 창을 벗어난 지연 요청은 표식이 있든 없든 표본이 아니고, 조용히 빠지지도 않는다 — ineligible 2',
      delayedPastWindow.settledRequests === 20 && delayedPastWindow.usageUnknownRequests === 0
      && delayedPastWindow.ineligibleRequests === 2, JSON.stringify(delayedPastWindow))
    const eventProof = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown,
        runTokenShadow: {
          ...naturalShadow(labelOf(EFFECTIVE, DAY_SLOT)), trigger: 'event', launchTrigger: 'event',
        },
      },
    ], EFFECTIVE)
    check('🔴 event token은 scheduled 라벨을 흉내 내도 정기 회차 표본이 되지 못한다',
      eventProof.usageUnknownRequests === 0 && eventProof.ineligibleRequests === 1,
      JSON.stringify(eventProof))
    const recoveryStartedAt = `${EFFECTIVE}T07:05:00+09:00`
    const recoveryRunId = ledgerRunIdAt(recoveryStartedAt)
    const recoveryShadow = {
      ok: true as const, code: null, tokenId: 'token-recovery',
      trigger: 'recovery' as const, launchTrigger: 'recovery' as const,
      absorbedTrigger: null, absorbedAt: null, pass: 0,
      budgetWindow: budgetWindowShadowOf(new Date(recoveryStartedAt)),
    }
    const recoveryProof = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown, attemptId: 'u-recovery', runKind: 'manual', runSlot: null,
        runId: recoveryRunId,
        startedAt: recoveryStartedAt, endedAt: `${EFFECTIVE}T07:05:10+09:00`,
        sourceKey: 'src-u-recovery', runTokenShadow: recoveryShadow,
      },
    ], EFFECTIVE)
    check('🟢 제한 복구 비용은 자연 정산 표본을 바꾸지 않고 당일 위험액에는 들어간다',
      recoveryProof.settledRequests === 20 && recoveryProof.usageUnknownRequests === 0
      && recoveryProof.recoverySettledRequests === 0 && recoveryProof.recoveryUsageUnknownRequests === 1
      && recoveryProof.recoveryUsageUnknownReservedUsd === dayUnknown.reservedUsd
      && recoveryProof.ineligibleRequests === 0
      && recoveryProof.riskUsd === recoveryProof.settledUsd + recoveryProof.recoveryUsageUnknownReservedUsd,
      JSON.stringify(recoveryProof))
    const duplicateRecoveryRuns = supplyProofCostObservationOf([
      ...settled,
      {
        ...dayUnknown, attemptId: 'u-recovery-1', runId: recoveryRunId,
        runKind: 'manual', runSlot: null, startedAt: recoveryStartedAt,
        endedAt: `${EFFECTIVE}T07:05:10+09:00`, sourceKey: 'src-u-recovery-1',
        runTokenShadow: recoveryShadow,
      },
      {
        ...dayUnknown, attemptId: 'u-recovery-2',
        runId: ledgerRunIdAt(`${EFFECTIVE}T07:06:00+09:00`),
        runKind: 'manual', runSlot: null, startedAt: `${EFFECTIVE}T07:06:00+09:00`,
        endedAt: `${EFFECTIVE}T07:06:10+09:00`, sourceKey: 'src-u-recovery-2',
        runTokenShadow: { ...recoveryShadow, tokenId: 'token-recovery-2' },
      },
    ], EFFECTIVE)
    check('🔴 하루 복구 pipeline run이 둘이면 비용 위험은 보존하되 증거는 fail-closed',
      duplicateRecoveryRuns.recoveryUsageUnknownRequests === 2
      && duplicateRecoveryRuns.ineligibleRequests === 2,
      JSON.stringify(duplicateRecoveryRuns))
    const malformedRecovery = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown, attemptId: 'u-recovery-malformed', runId: recoveryRunId,
        runKind: 'manual', runSlot: null, startedAt: recoveryStartedAt,
        endedAt: `${EFFECTIVE}T07:05:10+09:00`, sourceKey: 'src-u-recovery-malformed',
        runTokenShadow: { ...recoveryShadow, tokenId: '' },
      },
    ], EFFECTIVE)
    check('🔴 손상된 recovery tag는 자연 요청으로 떨어지지 않고 ineligible',
      malformedRecovery.recoveryUsageUnknownRequests === 0
      && malformedRecovery.ineligibleRequests === 1,
      JSON.stringify(malformedRecovery))
    const recoveryFollowup = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown, attemptId: 'u-recovery-followup', runKind: 'manual', runSlot: null,
        runId: recoveryRunId,
        startedAt: recoveryStartedAt, endedAt: `${EFFECTIVE}T07:05:10+09:00`,
        sourceKey: 'src-u-recovery-followup', runTokenShadow: { ...recoveryShadow, pass: 1 },
      },
    ], EFFECTIVE)
    check('🔴 제한 복구 follow-up은 비용 귀속을 얻지 못하고 ineligible로 닫힌다',
      recoveryFollowup.recoveryUsageUnknownRequests === 0 && recoveryFollowup.ineligibleRequests === 1,
      JSON.stringify(recoveryFollowup))
    const recoveryLate = supplyProofCostObservationOf([
      ...settled, {
        ...dayUnknown, attemptId: 'u-recovery-late', runKind: 'manual', runSlot: null,
        runId: ledgerRunIdAt(`${EFFECTIVE}T07:30:00+09:00`),
        startedAt: `${EFFECTIVE}T07:30:00+09:00`, endedAt: `${EFFECTIVE}T07:30:10+09:00`,
        sourceKey: 'src-u-recovery-late', runTokenShadow: recoveryShadow,
      },
    ], EFFECTIVE)
    check('🔴 07:30 이후 recovery tag는 비용 귀속을 얻지 못하고 ineligible로 닫힌다',
      recoveryLate.recoveryUsageUnknownRequests === 0 && recoveryLate.ineligibleRequests === 1,
      JSON.stringify(recoveryLate))
    const humanProof = supplyProofCostObservationOf([
      ...settled, { ...dayUnknown, resolvedBy: 'human' },
    ], EFFECTIVE)
    check('🔴 사람이 마감한 장부 줄은 정기 회차 표본이 되지 못한다',
      humanProof.usageUnknownRequests === 0 && humanProof.ineligibleRequests === 1,
      JSON.stringify(humanProof))

    const ratio95 = judgeSupplyCostEnvelope({
      settledRequests: 38, usageUnknownRequests: 2, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 1.2, budgetUsd: 1.2,
    })
    check('🟢 정산 38 + 미상 2 = 정확히 95%이고 위험액=예산이면 bounded',
      ratio95.kind === 'bounded' && ratio95.settledRatio === 0.95, JSON.stringify(ratio95))
    const recoveryBounded = judgeSupplyCostEnvelope({
      settledRequests: 20, usageUnknownRequests: 0, recoveryUsageUnknownRequests: 1,
      overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.09, budgetUsd: 1,
    })
    check('🟢 복구 미상은 자연 정산 비율 100%를 유지하되 clean이 아닌 bounded로 남는다',
      recoveryBounded.kind === 'bounded' && recoveryBounded.settledRatio === 1,
      JSON.stringify(recoveryBounded))
    const ratioBelow = judgeSupplyCostEnvelope({
      settledRequests: 37, usageUnknownRequests: 2, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 1.19, budgetUsd: 1.2,
    })
    check('⬚ 정산 37 + 미상 2는 95% 미만이라 UNKNOWN', ratioBelow.kind === 'unknown', JSON.stringify(ratioBelow))
    const overBudget = judgeSupplyCostEnvelope({
      settledRequests: 38, usageUnknownRequests: 2, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 1.200001, budgetUsd: 1.2,
    })
    check('🔴 정산 비율이 충분해도 위험액>예산이면 bad', overBudget.kind === 'bad', JSON.stringify(overBudget))
    const overBudgetAndUnknown = judgeSupplyCostEnvelope({
      settledRequests: 38, usageUnknownRequests: 2, overrunRequests: 0, ineligibleRequests: 1, riskUsd: 1.200001, budgetUsd: 1.2,
    })
    check('🔴 귀속 불명이 함께 있어도 알려진 예산 초과는 UNKNOWN으로 약화하지 않는다',
      overBudgetAndUnknown.kind === 'bad', JSON.stringify(overBudgetAndUnknown))
    const overrun = judgeSupplyCostEnvelope({
      settledRequests: 20, usageUnknownRequests: 0, overrunRequests: 1, ineligibleRequests: 1, riskUsd: 0.08, budgetUsd: 1,
    })
    check('🔴 예약 초과는 귀속 불명과 함께 있어도 UNKNOWN으로 약화하지 않고 bad',
      overrun.kind === 'bad' && overrun.reasons.some((reason) => reason.includes('예약액을 넘은')),
      JSON.stringify(overrun))
    const clean = judgeSupplyCostEnvelope({
      settledRequests: 20, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.08, budgetUsd: 1,
    })
    check('🟢 미상 0도 최소 표본·귀속·예산을 모두 통과해야 clean', clean.kind === 'clean', JSON.stringify(clean))
    const cleanSmallSample = judgeSupplyCostEnvelope({
      settledRequests: 1, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.004, budgetUsd: 1,
    })
    check('🟢 미상 0이고 모든 근거가 완전하면 소표본 1건도 clean — 효율 개선을 실패로 만들지 않는다',
      cleanSmallSample.kind === 'clean', JSON.stringify(cleanSmallSample))
    const cleanOverBudget = judgeSupplyCostEnvelope({
      settledRequests: 20, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 1.01, budgetUsd: 1,
    })
    check('🔴 미상 0이어도 위험액이 예산을 넘으면 bad', cleanOverBudget.kind === 'bad', JSON.stringify(cleanOverBudget))
    const emptyEnvelope = judgeSupplyCostEnvelope({
      settledRequests: 0, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0, budgetUsd: null,
    })
    check('⬚ 빈 장부는 clean이 아니라 UNKNOWN', emptyEnvelope.kind === 'unknown', JSON.stringify(emptyEnvelope))
    const zeroSettledWithNumbers = judgeSupplyCostEnvelope({
      settledRequests: 0, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsd: 0.01, budgetUsd: 1,
    })
    check('🔴 위험액·예산 숫자만 있어도 정산 0건이면 clean이 아니다',
      zeroSettledWithNumbers.kind === 'unknown', JSON.stringify(zeroSettledWithNumbers))
    check('🟢 시행일 경계는 엄격한 KST 날짜만 받는다',
      !usesSupplyCostEnvelope('2026-11-04') && usesSupplyCostEnvelope('2026-11-05')
      && !usesSupplyCostEnvelope('2026-11-99') && !usesSupplyCostEnvelope('not-a-date'))
    const contract = supplyCostContractOf(EFFECTIVE)
    const history = supplyCostContractHistory()
    check('🟢 시행일 계약 창은 계약·가격·예산·출처·저예산 몫(5/7 · $1.20 부터 전액)을 날짜에 고정하고 과거 날짜에는 적용되지 않는다',
      contract?.supplyContract === SUPPLY_JIT_CONTRACT && contract.pricingVersion === PRICING_VERSION
      && contract.approvedDailyUsd === 1.2
      && contract.trustedBudgetSources.join(',') === 'env.local,process,process-override'
      && contract.proofFullBudgetAtUsd === 1.2
      && contract.proofBudgetNumerator === 5
      && contract.proofBudgetDenominator === 7
      && supplyCostProofBudgetUsd(EFFECTIVE, 1.19) === 1.19 * 5 / 7
      && supplyCostProofBudgetUsd(EFFECTIVE, 1.2) === 1.2
      && supplyCostContractOf('2026-11-04') === null, JSON.stringify(contract))
    check('🔴 첫 비용 계약 역사 행은 현재 상수 참조가 아니라 11-05 literal로 불변이고 날짜가 엄격히 증가한다',
      validSupplyCostContractHistory(history)
      && history[0]?.fromKstDate === '2026-11-05'
      && history[0]?.supplyContract === 'supply-jit-v2'
      && history[0]?.pricingVersion === 'supply-2026-09-19'
      && history[0]?.approvedDailyUsd === 1.2
      && history[0]?.proofBudgetNumerator === 5 && history[0]?.proofBudgetDenominator === 7,
      JSON.stringify(history))
    {
      const row = (ceiling: number) => ({ budgetDailyUsd: 1.8, budgetCeilingUsd: ceiling, budgetCapUsd: Math.min(1.8, ceiling), budgetSource: 'env.local' })
      check('🔴 장부 기록 상한 — 11-17 의 천장 $1.80 은 유효 · 11-16 장부 행에 $1.80 천장은 무효(소급 0) · 11-16 의 $1.20 은 유효',
        supplyCostRecordedBudgetCapOf(row(1.8), '2026-11-17') === 1.8
        && supplyCostRecordedBudgetCapOf(row(1.8), '2026-11-16') === null
        && supplyCostRecordedBudgetCapOf(row(1.2), '2026-11-16') === 1.2
        && supplyCostProofBudgetUsd('2026-11-17', 1.8) === 1.8 && supplyCostProofBudgetUsd('2026-11-16', 1.2) === 1.2)
    }
    const latestContract = history.at(-1)
    check('🔴 최신 비용 계약 창은 현재 producer 계약·가격·승인 예산(11-17 · $1.80)과 일치하고 저예산 몫 칸은 그대로다',
      latestContract?.supplyContract === SUPPLY_JIT_CONTRACT
      && latestContract.pricingVersion === PRICING_VERSION
      && latestContract.fromKstDate === '2026-11-17' && latestContract.approvedDailyUsd === 1.8
      && latestContract.trustedBudgetSources.join(',') === 'env.local,process,process-override'
      && latestContract.proofFullBudgetAtUsd === 1.2
      && latestContract.proofBudgetNumerator === 5
      && latestContract.proofBudgetDenominator === 7,
      JSON.stringify(latestContract))
    check('🔴 비용 계약 창의 중복·역순·시행일 교체는 validator가 거절한다',
      !validSupplyCostContractHistory([...history, { ...history[0]! }])
      && !validSupplyCostContractHistory([{ ...history[0]!, fromKstDate: '2026-11-06' }])
      && !validSupplyCostContractHistory([
        history[0]!, { ...history[0]!, fromKstDate: '2026-11-03' },
      ]))
  }

  // 못 읽음
  const unread = judge(null)
  check('⬚ DB 를 못 읽었다 → UNKNOWN (READ_ERROR)', unread.verdict === 'UNKNOWN' && has(unread, 'READ_ERROR'))
  check('⬚ 장부·러너를 못 읽었다 → UNKNOWN', judge(facts(), null).verdict === 'UNKNOWN')
  check('🔴 FAIL 이 모름을 이긴다 (둘 다 있으면 FAIL)', judge(facts('d3', { posts: [] }), null).verdict === 'FAIL')
  check('🔴 다른 날의 사실로 판정하지 않는다', judge({ ...facts(), kstDate: '2026-09-28' }).verdict !== 'PASS')
  check('🔴 다른 단계의 사실로 판정하지 않는다', judgeStageEvidence(D, 'd5', facts('d3'), side()).verdict !== 'PASS')

  const r = evidenceReasonOf(manual)
  check('reasons 에는 코드와 개수만 — id·원문 없음', r.startsWith(`EVIDENCE ${D} d3 FAIL [`) && !/author-|commenter-/.test(r), r)
  check('코드는 정본 목록 안에서만 나온다', manual.codes.every((c) => (STAGE_EVIDENCE_CODES as readonly string[]).includes(c)))

  // 계약이 리팩터링 중 조용히 약해지지 않게 권위 지점 자체도 고정한다.
  const envelopeSource = readFileSync('src/lib/supply-cost-envelope.ts', 'utf-8')
  const evidenceSource = readFileSync('src/lib/stage-evidence.ts', 'utf-8')
  check('🔴 비용 envelope 시행일·clean 최소 1·bounded 최소 20·95%는 코드 정본 한 곳에 남는다',
    /SUPPLY_COST_ENVELOPE_EFFECTIVE_KST_DATE = '2026-11-05'/.test(envelopeSource)
    && /SUPPLY_COST_ENVELOPE_MIN_CLEAN_SETTLED_REQUESTS = 1/.test(envelopeSource)
    && /SUPPLY_COST_ENVELOPE_MIN_BOUNDED_SETTLED_REQUESTS = 20/.test(envelopeSource)
    && /SUPPLY_COST_ENVELOPE_MIN_SETTLED_RATIO = 0\.95/.test(envelopeSource))
  check('🔴 운영 비용 증거는 optional이 아니다 — 누락을 검사 skip으로 되돌리지 못한다',
    /supplyCostEvidence: SupplyCostEvidence \| null/.test(evidenceSource)
    && !/supplyCostEvidence\?: SupplyCostEvidence/.test(evidenceSource))
}

// ── 전날 결정 fixture — 정본 validator 를 지나야만 만들어진다 ──
const PREV = previousKstDate(TODAY)!
const PREV2 = previousKstDate(PREV)!
const row = (o: Record<string, unknown>, kstDate = PREV): Record<string, unknown> => ({
  kstDate, capacity: 'd10', release: 'd1', state: 'HOLD', reasons: [], blocks: [], dayPinned: false, supply: null,
  decidedAt: `${previousKstDate(kstDate)}T22:10:00.000Z`, contractVersion: STAGE_DECISION_VERSION,
  decidedBy: DECISION_WRITER, transition: null, ...o,
})
const validated = (o: Record<string, unknown>): ValidatedStageDecision => {
  const v = validateStoredDecision({ row: row(o), expectKstDate: PREV })
  if (!v.ok) throw new Error(`fixture 전날 결정이 깨졌다 — ${v.reason}`)
  return v.decision
}
/** 🔴 09-29 운영 행 그대로의 모양 — TRIAL d3 · 기반 d1 · 근거 칸 없음(표식 이전 행) */
const PREV_TRIAL_D3 = validated({ release: 'd3', state: 'TRIAL', transition: { kind: 'TRIAL', trialBase: 'd1', previousKstDate: PREV2, target: 'd3' } })
const PREV_HOLD_D3 = validated({ release: 'd3', state: 'HOLD' })
const PASS3 = judge(facts('d3'))
const PASS5 = judgeStageEvidence(D, 'd5', facts('d5'), side())
const FAIL3 = judge(facts('d3', { posts: [post(0, { personaComments: [] }), post(1), post(2)] }))

console.log('\n①-c 🔴 자동 첫 댓글 출처 — Comment ↔ Queue(무인 표식) ↔ ActivityLog 세 행이 한 사건이어야 센다 (2026-10-11 Batch A3)')
{
  const DEC = T0 + 10 * MIN
  const link = (o: { queue?: Partial<CommentLinkFacts['queues'][number]> | null; log?: Partial<CommentLinkFacts['logs'][number]> | null;
    extraLog?: boolean; comment?: Partial<CommentLinkFacts['comment']> } = {}): CommentLinkFacts => ({
    comment: { postId: 'p-0', personaId: 'commenter-0', createdAtMs: DEC + 200, topLevel: true, ...o.comment },
    queues: o.queue === null ? [] : [{ targetPostId: 'p-0', personaId: 'commenter-0', status: 'PUBLISHED',
      decidedBy: AUTO_LANE_DECIDED_BY, decidedAtMs: DEC, ...o.queue }],
    logs: o.log === null ? [] : [
      { personaId: 'commenter-0', decidedBy: AUTO_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: DEC, ...o.log },
      ...(o.extraLog === true ? [{ personaId: 'commenter-0', decidedBy: AUTO_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: DEC }] : []),
    ],
  })
  check('🟢 반례⑨ 세 행이 맞물린 무인 댓글 → auto', commentProvenanceOf(link()) === 'auto')
  check('🔴 반례⑧ 사람이 어드민에서 낸 Persona 댓글(Queue operator · 로그 operator) → none(증거 0)',
    commentProvenanceOf(link({ queue: { decidedBy: 'admin:founder' }, log: { decidedBy: 'operator' } })) === 'none')
  check('🔴 반례⑧ 연결 행이 하나도 없는 Persona 댓글 → none', commentProvenanceOf(link({ queue: null, log: null })) === 'none')
  const broken: [string, CommentLinkFacts][] = [
    ['ActivityLog 없음', link({ log: null })],
    ['Queue 없음(로그만 auto)', link({ queue: null })],
    ['로그 targetId 가 다른 댓글을 가리킴(= 이 댓글 로그 없음)', link({ log: null })],
    ['Queue 대상 글 ≠ 댓글 글', link({ queue: { targetPostId: 'p-9' } })],
    ['Queue 무인 표식 · 로그 operator(표식 불일치)', link({ log: { decidedBy: 'operator' } })],
    ['로그 auto · Queue 사람 표식(표식 불일치)', link({ queue: { decidedBy: 'admin:founder' } })],
    ['로그 중복(같은 댓글 두 줄)', link({ extraLog: true })],
    ['Queue Persona ≠ 댓글 Persona', link({ queue: { personaId: 'other' } })],
    ['로그 Persona ≠ 댓글 Persona', link({ log: { personaId: 'other' } })],
    ['Queue 상태가 PUBLISHED 아님', link({ queue: { status: 'EXPIRED' } })],
    ['결정 시각 ≠ 로그 발행 시각', link({ log: { publishedAtMs: DEC + 1 } })],
    ['결정 시각 없음', link({ queue: { decidedAtMs: null } })],
    ['댓글이 결정보다 시계 차이 넘게 앞섬', link({ comment: { createdAtMs: DEC - AUTO_COMMENT_CLOCK_SKEW_MS - 1 } })],
    ['댓글이 결정 뒤 60분 넘어', link({ comment: { createdAtMs: DEC + AUTO_FIRST_COMMENT_WINDOW_MS + 1 } })],
    ['답글(최상위 아님)', link({ comment: { topLevel: false } })],
  ]
  for (const [name, f] of broken) check(`🔴 반례⑩ ${name} → broken`, commentProvenanceOf(f) === 'broken', commentProvenanceOf(f))
  // 판정 본체 — 증거 칸
  const withProv = (prov: 'auto' | 'none' | 'broken') => judge(facts('d3', { posts: [post(0, {
    personaComments: [{ personaId: 'commenter-0', createdAtMs: T0 + 5 * MIN, topLevel: true, provenance: prov }] }), post(1), post(2)] }))
  const viaAuto = withProv('auto')
  check('🟢 반례⑨ 창 안 연결된 자동 댓글 → 첫 댓글 1건으로 센다 · 무결성 코드 없음', integ(viaAuto).length === 0 && viaAuto.counts.firstCommentOk === 3, viaAuto.codes.join(','))
  const viaManual = withProv('none')
  failWith('🔴 반례⑧ 수동 Persona 댓글만 있는 자동 target 글 → 첫 댓글 증거 0 · 사람 손(COMMENT_MANUAL_PERSONA)', viaManual, 'COMMENT_MANUAL_PERSONA')
  check('그때 counts — 첫 댓글 2(나머지 두 글) · 수동 Persona 1', viaManual.counts.firstCommentOk === 2 && viaManual.counts.manualPersonaOnTargets === 1 && has(viaManual, 'FIRST_COMMENT_SHORT'),
    JSON.stringify(viaManual.counts))
  failWith('🔴 반례⑩ 출처가 깨진 댓글 → COMMENT_PROVENANCE_BROKEN FAIL', withProv('broken'), 'COMMENT_PROVENANCE_BROKEN')
  const brokenOnHuman = judge(facts('d3', { posts: [post(0), post(1), post(2), ] .map((p, i) => i === 0 ? { ...p, personaComments: [...p.personaComments,
    { personaId: 'x', createdAtMs: T0 + 30 * MIN, topLevel: true, provenance: 'broken' as const }] } : p) }))
  failWith('🔴 반례⑩ 첫 댓글이 따로 있어도 깨진 출처가 하나라도 있으면 FAIL', brokenOnHuman, 'COMMENT_PROVENANCE_BROKEN')
}

console.log('\n①-d 🔴 추가 댓글(followup) — 첫 댓글 증거와 분리 · 단계 분자·상한 밖 · 결함은 대화 감사 (2026-10-13 · PR #704 E1)')
{
  const DEC = T0 + 90 * MIN
  type Q = CommentLinkFacts['queues'][number]
  type L = CommentLinkFacts['logs'][number]
  const fl = (o: { queue?: Partial<Q> | null; log?: Partial<L> | null; extraLog?: boolean; comment?: Partial<CommentLinkFacts['comment']> } = {}): CommentLinkFacts => ({
    comment: { postId: 'p-0', personaId: 'fu-1', createdAtMs: DEC + 200, topLevel: false, ...o.comment },
    queues: o.queue === null ? [] : [{ targetPostId: 'p-0', personaId: 'fu-1', status: 'PUBLISHED',
      decidedBy: FOLLOWUP_LANE_DECIDED_BY, decidedAtMs: DEC, ...o.queue }],
    logs: o.log === null ? [] : [
      { personaId: 'fu-1', decidedBy: FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: DEC, ...o.log },
      ...(o.extraLog === true ? [{ personaId: 'fu-1', decidedBy: FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: DEC }] : []),
    ],
  })
  // 분류기
  check('표식은 첫 댓글 레인과 다른 값이다',
    (FOLLOWUP_LANE_DECIDED_BY as string) !== AUTO_LANE_DECIDED_BY && (FOLLOWUP_LANE_ACTIVITY_DECIDED_BY as string) !== AUTO_LANE_ACTIVITY_DECIDED_BY)
  check('🟢 세 행이 맞물린 추가 댓글(답글) → followup', personaCommentProvenanceOf(fl()) === 'followup', personaCommentProvenanceOf(fl()))
  check('🟢 추가 댓글은 60분 창이 없다 — 결정 뒤 5시간 · 최상위도 followup',
    personaCommentProvenanceOf(fl({ comment: { createdAtMs: DEC + 5 * HOUR, topLevel: true } })) === 'followup')
  check('🔴 첫 댓글 판정(`commentProvenanceOf`)은 그대로 — 추가 댓글을 auto 로 세지 않는다(none)', commentProvenanceOf(fl()) === 'none')
  const firstLink: CommentLinkFacts = {
    comment: { postId: 'p-0', personaId: 'c-1', createdAtMs: T0 + 5 * MIN, topLevel: true },
    queues: [{ targetPostId: 'p-0', personaId: 'c-1', status: 'PUBLISHED', decidedBy: AUTO_LANE_DECIDED_BY, decidedAtMs: T0 + 5 * MIN }],
    logs: [{ personaId: 'c-1', decidedBy: AUTO_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: T0 + 5 * MIN }],
  }
  check('🟢 첫 댓글은 새 분류기에서도 auto', personaCommentProvenanceOf(firstLink) === 'auto')
  check('🔴 수동(사람 표식) → none', personaCommentProvenanceOf(fl({ queue: { decidedBy: 'admin:founder' }, log: { decidedBy: 'operator' } })) === 'none')
  check('🔴 연결 행 없음 → none', personaCommentProvenanceOf(fl({ queue: null, log: null })) === 'none')
  check('🔴 표식 섞임(Queue 추가 · 로그 첫 댓글) → 첫 댓글 축 broken (추가 표식으로 FAIL 을 피하지 못한다)',
    personaCommentProvenanceOf(fl({ log: { decidedBy: AUTO_LANE_ACTIVITY_DECIDED_BY } })) === 'broken')
  check('🔴 표식 섞임(Queue 첫 댓글 · 로그 추가) → 첫 댓글 축 broken',
    personaCommentProvenanceOf({ ...firstLink, logs: [{ personaId: 'c-1', decidedBy: FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, publishedAtMs: T0 + 5 * MIN }] }) === 'broken')
  const fuBroken: [string, CommentLinkFacts][] = [
    ['로그 없음', fl({ log: null })],
    ['Queue 없음', fl({ queue: null })],
    ['로그 두 줄', fl({ extraLog: true })],
    ['Queue 상태가 PUBLISHED 아님', fl({ queue: { status: 'PENDING' } })],
    ['Queue 표식은 추가 · 로그 operator', fl({ log: { decidedBy: 'operator' } })],
    ['로그 표식은 추가 · Queue 사람', fl({ queue: { decidedBy: 'admin:founder' } })],
    ['Persona 불일치', fl({ comment: { personaId: 'other' } })],
    ['대상 글 불일치', fl({ queue: { targetPostId: 'p-9' } })],
    ['결정 시각 ≠ 로그 시각', fl({ log: { publishedAtMs: DEC + 1 } })],
    ['결정 시각 없음', fl({ queue: { decidedAtMs: null } })],
    ['댓글이 결정보다 시계 차이 넘게 앞섬', fl({ comment: { createdAtMs: DEC - AUTO_COMMENT_CLOCK_SKEW_MS - 1 } })],
  ]
  for (const [name, f] of fuBroken) check(`🔴 추가 댓글 ${name} → followup-broken`, personaCommentProvenanceOf(f) === 'followup-broken', personaCommentProvenanceOf(f))

  // 판정 본체
  type ThreadComment = EvidencePost['personaComments'][number] & {
    id: string; parentId: string | null; reportedAtMs?: number | null; isDeleted?: boolean
  }
  const first: ThreadComment = {
    id: 'first-0', personaId: 'commenter-0', parentId: null,
    createdAtMs: T0 + 5 * MIN, topLevel: true, provenance: 'auto' as const,
  }
  const fu = (k: number, o: Partial<ThreadComment> = {}): ThreadComment =>
    ({
      id: `fu-${k}`, personaId: `fu-${k}`, parentId: k === 1 ? first.id : `fu-${k - 1}`,
      createdAtMs: T0 + (90 + 40 * k) * MIN, topLevel: false, provenance: 'followup' as const, ...o,
    })
  const conversationOf = (cs: readonly ThreadComment[]) => cs.map((c) => ({
    id: c.id, personaId: c.personaId, parentId: c.parentId, commentOrigin: 'PERSONA',
    isDeleted: c.isDeleted ?? false, createdAtMs: c.createdAtMs, reportedAtMs: c.reportedAtMs ?? null,
    provenance: c.provenance,
  }))
  const withThread = (cs: readonly ThreadComment[]) =>
    judge(facts('d3', {posts: [post(0, {
      personaComments: cs,
      conversationComments: conversationOf(cs),
    }), post(1), post(2)] }))

  const four = withThread([first, fu(1), fu(2), fu(3), fu(4)])
  check('🟢 자동 첫 댓글 1 + 추가 4 → 무결성 코드 없음', integ(four).length === 0, `${four.verdict} ${four.codes.join(',')}`)
  check('그때 counts — 첫 댓글 3(글마다 1) · 글당 댓글에는 첫 댓글과 추가 댓글이 함께 든다(5 + 6 + 6) · 수동 0', four.counts.firstCommentOk === 3 && four.counts.personaComments === 17
    && four.counts.manualPersonaOnTargets === 0, JSON.stringify(four.counts))
  check('그때 대화 감사 PASS · 이유 줄에 CONVERSATION 없음', four.conversation?.verdict === 'PASS' && !evidenceReasonOf(four).includes('CONVERSATION'),
    JSON.stringify(four.conversation))
  for (const n of [0, 1, 2, 3]) {
    const v = withThread([first, ...Array.from({ length: n }, (_, k) => fu(k + 1))])
    check(`🟢 첫 댓글 1 + 추가 ${n} → 무결성 코드 없음 · 대화 감사 PASS`, integ(v).length === 0 && v.conversation?.verdict === 'PASS', `${v.verdict} ${v.codes.join(',')}`)
  }
  failWith('🔴 수동 Persona 댓글은 추가 댓글이 있어도 그대로 막힌다 — 첫 댓글 + 수동 1 + 추가 2',
    withThread([first, { ...first, personaId: 'm-1', provenance: 'none' }, fu(1), fu(2)]), 'COMMENT_MANUAL_PERSONA')
  const manualNotEvidence = withThread([{ ...first, provenance: 'none' }, fu(1)])
  failWith('🔴 수동 Persona 댓글은 자동 증거가 아니다 — 수동 + 추가만 있는 글 → 첫 댓글 미달', manualNotEvidence, 'FIRST_COMMENT_SHORT')
  check('그때 counts — 수동 1 · 첫 댓글 2 · 글당 댓글의 분자에는 추가 1건만(1 + 6 + 6)', manualNotEvidence.counts.manualPersonaOnTargets === 1
    && manualNotEvidence.counts.personaComments === 13 && manualNotEvidence.counts.firstCommentOk === 2, JSON.stringify(manualNotEvidence.counts))
  const fuOnly = withThread([fu(1, { createdAtMs: T0 + 5 * MIN, topLevel: true })])
  failWith('🔴 창 안 최상위라도 추가 댓글은 첫 댓글 증거가 아니다 → 첫 댓글 미달', fuOnly, 'FIRST_COMMENT_SHORT')
  check('그때 대화 감사 FAIL — FOLLOWUP_WITHOUT_FIRST', fuOnly.conversation?.verdict === 'FAIL'
    && fuOnly.conversation.codes.includes('FOLLOWUP_WITHOUT_FIRST'), JSON.stringify(fuOnly.conversation))

  const fuBrokenThread = withThread([first, fu(1), fu(2, { provenance: 'followup-broken' })])
  check('🔴 추가 댓글 출처가 깨짐 → 하루 판정도 FAIL(글당 댓글·타인 3명의 근거가 깨졌다) · 첫 댓글 3 은 그대로',
    fuBrokenThread.verdict === 'FAIL' && fuBrokenThread.counts.firstCommentOk === 3 && has(fuBrokenThread, 'COMMENT_PROVENANCE_BROKEN'),
    `${fuBrokenThread.verdict} ${fuBrokenThread.codes.join(',')}`)
  check('🔴 그때 대화 감사 FAIL — FOLLOWUP_PROVENANCE_BROKEN · 깨짐 1',
    fuBrokenThread.conversation?.verdict === 'FAIL' && fuBrokenThread.conversation.codes.includes('FOLLOWUP_PROVENANCE_BROKEN')
    && fuBrokenThread.conversation.counts.followupBroken === 1, JSON.stringify(fuBrokenThread.conversation))
  const rr = evidenceReasonOf(fuBrokenThread)
  check('🔴 이유 줄에 대화 감사 FAIL 이 따로 남는다 — 단계 코드와 섞이지 않게', rr.startsWith(`EVIDENCE ${D} d3 FAIL [COMMENT_PROVENANCE_BROKEN`)
    && rr.endsWith('CONVERSATION FAIL [FOLLOWUP_PROVENANCE_BROKEN]') && !/fu-|commenter-/.test(rr), rr)
  failWith('🔴 첫 댓글 축 broken 은 추가 댓글이 있어도 단계 FAIL',
    withThread([first, { ...first, personaId: 'x', provenance: 'broken' }, fu(1)]), 'COMMENT_PROVENANCE_BROKEN')

  // 🔴 글쓴이 아닌 사람은 한 글에 두 번까지 — 두 번째는 자기 댓글에 달린 답에 다는 답글이다(새 댓글을 또 달지 않는다)
  const comeBack = withThread([first, fu(1, { personaId: 'author-0' }), fu(2, { personaId: 'commenter-0' })])
  check('🟢 댓글 쓴 사람이 글쓴이 답에 한 번 더 답한다 → 대화 감사 PASS · 무결성 코드 없음(첫 댓글 3 · 수동 0)',
    integ(comeBack).length === 0 && comeBack.conversation?.verdict === 'PASS' && comeBack.counts.firstCommentOk === 3
    && comeBack.counts.manualPersonaOnTargets === 0,
    `${comeBack.verdict} ${comeBack.codes.join(',')} ${JSON.stringify(comeBack.conversation)}`)
  const dupFirst = withThread([first, fu(1, { personaId: 'commenter-0', parentId: null, topLevel: true })])
  check('🔴 첫 댓글 Persona 가 새 댓글을 또 단다 → 단계 DUP_COMMENT 아님 · 대화 감사 FOLLOWUP_DUP_PERSONA',
    !has(dupFirst, 'DUP_COMMENT') && dupFirst.conversation?.codes.includes('FOLLOWUP_DUP_PERSONA') === true, JSON.stringify(dupFirst.conversation))
  const dupFu = withThread([first, fu(1), fu(2), fu(3, { personaId: 'fu-1' }), fu(4), fu(5, { personaId: 'fu-1' })])
  check('🔴 같은 Persona 가 세 번 말한다 → 대화 감사 FOLLOWUP_DUP_PERSONA', dupFu.conversation?.codes.includes('FOLLOWUP_DUP_PERSONA') === true)
  // 🔴 (2026-11-04) 글쓴이는 자기 글의 서로 다른 Persona 발화에 답글로 최대 세 번 답할 수 있다.
  const authorReply = withThread([first, fu(1, { personaId: 'author-0' })])
  check('🟢 글쓴이 답글 한 번(최상위 아님) → 대화 감사 PASS · 단계 COMMENT_SELF 아님',
    !has(authorReply, 'COMMENT_SELF') && authorReply.conversation?.verdict === 'PASS', JSON.stringify(authorReply.conversation))
  const self = withThread([first, fu(1, { personaId: 'author-0', parentId: null, topLevel: true })])
  check('🔴 글쓴이의 최상위 추가 댓글(자기 글) → 단계 COMMENT_SELF 아님 · 대화 감사 FOLLOWUP_SELF',
    !has(self, 'COMMENT_SELF') && self.conversation?.codes.includes('FOLLOWUP_SELF') === true, JSON.stringify(self.conversation))
  const authorConversation = (n: number): ThreadComment[] => [
    first,
    ...Array.from({ length: n }, (_, i) => fu(20 + i, {
      id: `target-${i + 1}`, personaId: `speaker-${i + 1}`, parentId: null, topLevel: true,
    })),
    ...Array.from({ length: n }, (_, i) => fu(30 + i, {
      id: `author-reply-${i + 1}`, personaId: 'author-0', parentId: `target-${i + 1}`, topLevel: false,
    })),
  ]
  const selfThree = withThread(authorConversation(3))
  check('🟢 글쓴이 답글 세 번 → 대화 감사 PASS', selfThree.conversation?.verdict === 'PASS', JSON.stringify(selfThree.conversation))
  const selfFour = withThread(authorConversation(4))
  check('🔴 글쓴이 답글 네 번 → 대화 감사 FOLLOWUP_SELF', selfFour.conversation?.codes.includes('FOLLOWUP_SELF') === true, JSON.stringify(selfFour.conversation))
  const authorFourHistory = authorConversation(4)
  const deletedAuthorId = 'author-reply-1'
  const deletedAuthorStillCounts = judgeConversationAudit([post(0, {
    personaComments: authorFourHistory.filter((c) => c.id !== deletedAuthorId),
    conversationComments: conversationOf(authorFourHistory.map((c) => c.id === deletedAuthorId ? { ...c, isDeleted: true } : c)),
  })])
  check('🔴 삭제된 글쓴이 답글도 과거 턴이다 — 4회를 3회로 축소하지 않음',
    deletedAuthorStillCounts.codes.includes('FOLLOWUP_SELF'), JSON.stringify(deletedAuthorStillCounts))
  const over = withThread([first, ...Array.from({ length: PERSONA_COMMENTS_PER_POST_MAX }, (_, i) => fu(i + 1, { personaId: `fu-${i + 1}` }))])
  check('🔴 첫 댓글 1 + 추가가 구조 상한을 넘김 → 대화 감사 FOLLOWUP_OVER_TOTAL · 하루 판정의 무결성 코드는 아니다',
    integ(over).length === 0 && over.conversation?.codes.includes('FOLLOWUP_OVER_TOTAL') === true, JSON.stringify(over.conversation))
  const early = withThread([first, fu(1, { createdAtMs: T0 + 4 * MIN })])
  check('🔴 첫 댓글보다 앞선 추가 댓글 → FOLLOWUP_WITHOUT_FIRST', early.conversation?.codes.includes('FOLLOWUP_WITHOUT_FIRST') === true)
  const depth6 = withThread([first, ...Array.from({ length: 5 }, (_, i) => fu(i + 1))])
  check('🟢 루트 포함 사슬 깊이 6 → 대화 감사 PASS', depth6.conversation?.verdict === 'PASS', JSON.stringify(depth6.conversation))
  const depth7 = withThread([first, ...Array.from({ length: 6 }, (_, i) => fu(i + 1))])
  check('🔴 루트 포함 사슬 깊이 7 → FOLLOWUP_CHAIN_OVER_DEPTH',
    depth7.conversation?.codes.includes('FOLLOWUP_CHAIN_OVER_DEPTH') === true, JSON.stringify(depth7.conversation))
  const reused = withThread([first, fu(1), fu(2, { parentId: first.id })])
  check('🔴 같은 답글 대상을 두 번 소비 → FOLLOWUP_TARGET_REUSED',
    reused.conversation?.codes.includes('FOLLOWUP_TARGET_REUSED') === true, JSON.stringify(reused.conversation))
  const missingTarget = withThread([first, fu(1, { parentId: 'missing-target' })])
  check('🔴 없는·삭제된 답글 대상 → FOLLOWUP_TARGET_INVALID',
    missingTarget.conversation?.codes.includes('FOLLOWUP_TARGET_INVALID') === true, JSON.stringify(missingTarget.conversation))
  const missingStructure = judgeConversationAudit([post(0, { personaComments: [first, fu(1)], conversationComments: undefined })])
  check('🔴 대화 시간순 장부를 못 읽음 → FOLLOWUP_TARGET_INVALID(fail-closed)',
    missingStructure.codes.includes('FOLLOWUP_TARGET_INVALID'), JSON.stringify(missingStructure))
  const reportedTarget = withThread([{ ...first, reportedAtMs: T0 + 20 * MIN }, fu(1)])
  check('🔴 발행 전에 신고된 답글 대상 → FOLLOWUP_TARGET_INVALID',
    reportedTarget.conversation?.codes.includes('FOLLOWUP_TARGET_INVALID') === true, JSON.stringify(reportedTarget.conversation))
  const lateMemberReply = {
    id: 'member-later', personaId: null, parentId: first.id, commentOrigin: 'MEMBER', isDeleted: false,
    createdAtMs: T0 + 300 * MIN, reportedAtMs: null, provenance: null,
  }
  const laterInteraction = judgeConversationAudit([post(0, {
    personaComments: [first, fu(1)], conversationComments: [...conversationOf([first, fu(1)]), lateMemberReply],
  })])
  check('🟢 Persona 답글 발행 뒤 실회원이 같은 대상에 답해도 소급 실패 없음',
    laterInteraction.verdict === 'PASS', JSON.stringify(laterInteraction))
  const laterReport = judgeConversationAudit([post(0, {
    personaComments: [first, fu(1)], conversationComments: conversationOf([{ ...first, reportedAtMs: T0 + 300 * MIN }, fu(1)]),
  })])
  check('🟢 Persona 답글 발행 뒤 신고는 소급 실패를 만들지 않음', laterReport.verdict === 'PASS', JSON.stringify(laterReport))
  const deletedTarget = judgeConversationAudit([post(0, {
    personaComments: [first, fu(2, { id: 'later-live', parentId: 'deleted-mid' })],
    conversationComments: conversationOf([
      first,
      fu(1, { id: 'deleted-mid', isDeleted: true }),
      fu(2, { id: 'later-live', parentId: 'deleted-mid' }),
    ]),
  })])
  check('🟢 정상 발행 뒤 중간 Persona 댓글이 삭제돼도 사슬 사실은 보존',
    deletedTarget.verdict === 'PASS', JSON.stringify(deletedTarget))
  const selfTarget = withThread([first, fu(1), fu(2, { personaId: 'fu-1' })])
  check('🔴 자기 댓글에 답글 → FOLLOWUP_SELF',
    selfTarget.conversation?.codes.includes('FOLLOWUP_SELF') === true, JSON.stringify(selfTarget.conversation))
  check('대화 감사 코드는 단계 코드 목록 밖이다', CONVERSATION_AUDIT_CODES.every((c) => !(STAGE_EVIDENCE_CODES as readonly string[]).includes(c)))
  check('⬚ 사실을 못 읽었으면 대화 감사도 없다', judge(null).conversation === undefined)
  check('🟢 기준선(서로 다른 화자의 추가 댓글) → 대화 감사 PASS', judge(facts()).conversation?.verdict === 'PASS', JSON.stringify(judge(facts()).conversation))
  check('🟢 추가 댓글이 없는 글 → 대화 감사 PASS(이어지지 않는 글이 정상)', judgeConversationAudit([post(0, { personaComments: [first], conversationComments: conversationOf([first]) })]).verdict === 'PASS')
  check('대화 감사는 단계 판정 함수와 같은 결과다(직접 호출)', judgeConversationAudit([post(0, {
    personaComments: [first, fu(1)], conversationComments: conversationOf([first, fu(1)]),
  })]).verdict === 'PASS')
}

console.log('\n② 연속 통과 — 날짜가 아니라 그날 판정으로 센다')
{
  const n = (open: RuntimeStage, days: readonly ([ValidatedStageDecision, StageEvidenceVerdict | null] | null)[]) =>
    consecutivePassDays(TODAY, open, days.map((d) => (d === null ? null : { decision: d[0], evidence: d[1] })))
  check('🟢 전날 d3 PASS → 1일', n('d3', [[PREV_TRIAL_D3, PASS3]]) === 1)
  check('🔴 전날 d3 FAIL → 0일', n('d3', [[PREV_TRIAL_D3, FAIL3]]) === 0)
  check('🔴 🔴 **판정 없음(날짜만) → 0일**', n('d3', [[PREV_TRIAL_D3, null]]) === 0)
  check('⬚ 모름 → 0일', n('d3', [[PREV_TRIAL_D3, judge(null)]]) === 0)
  check('🔴 다른 날짜의 PASS 는 세지 않는다', n('d3', [[PREV_TRIAL_D3, { ...PASS3, kstDate: '2026-09-27' }]]) === 0)
  check('🔴 다른 단계의 PASS(D5 PASS 를 D3 날에)는 세지 않는다', n('d3', [[PREV_TRIAL_D3, { ...PASS5 }]]) === 0)
  check('🔴 그날 공개가 열린 단계가 아니면 세지 않는다(d3 날의 PASS 는 d5 의 연속이 아니다)', n('d5', [[PREV_TRIAL_D3, PASS3]]) === 0)
  check('🔴 전날 행이 빠지면 그 앞날은 세지 않는다', n('d3', [null, [PREV_TRIAL_D3, PASS3]]) === 0)
}

// ── controller 끝까지 — 정본 조립(다음 칸 preflight · 운영 신호) ──
const PERSONAS = parsePoolDoc(readFileSync(PERSONA_POOL_DOC, 'utf-8')).cards.filter((c) => c.voiceLength !== null).map(cardToPersona)
/**
 * 🔴 preflight 는 정본 `judgeNextPreflight` 로 만든다 — PASS 를 손으로 적지 않는다.
 *    넉넉한 사실(기회 · 수율 · 지연 · 계약 유효 Persona · 비용 · 러너)이면 PASS 가 **나와야** 한다.
 */
const GOOD_FACTS = (s: RuntimeStage): PreflightFacts => ({
  proofKstDate: SUPPLY_COST_ENVELOPE_EFFECTIVE_KST_DATE,
  slotValidOpportunities: PROFILES[s].dailyTarget * 2,
  readyCohort: {
    sources: PROFILES[s].dailyTarget, published: PROFILES[s].dailyTarget, lost: 0, scheduled: 0, unknown: 0,
    usdPerSlotValidResult: 0.001,
    trialCost: { settledRequests: 20, usageUnknownRequests: 0, overrunRequests: 0, ineligibleRequests: 0, riskUsdPerSlotValidResult: 0.001 },
  },
  latencyP50H: 20, latencyP90H: 50,
  contractValidPersonas: 500,
  supplyDailyUsdCap: 0.5,
})
const preflightFor = (s: RuntimeStage, o: Partial<PreflightFacts> = {}) => judgeNextPreflight(s, { ...GOOD_FACTS(s), ...o }, RUNNER_GRID)
const OK_SIGNALS: HealthSignal[] = [
  { axis: 'quality', health: 'ok', reasons: [] }, { axis: 'cost', health: 'ok', reasons: [] }, { axis: 'errors', health: 'ok', reasons: [] },
]
/** 이틀 전 행 — 같은 단계 유지 · 그날 판정 PASS. 연속 통과의 둘째 날로 쓴다 */
const dayBeforeOf = (stage: RuntimeStage): { decision: ValidatedStageDecision; evidence: StageEvidenceVerdict } => {
  const v = validateStoredDecision({ row: row({ release: stage, state: 'PREPARE', capacity: nextStage(stage) ?? stage }, PREV2), expectKstDate: PREV2 })
  if (!v.ok) throw new Error(`이틀 전 fixture 가 깨졌다 — ${v.reason}`)
  return { decision: v.decision, evidence: judgeStageEvidence(PREV2, stage, { ...facts(stage), kstDate: PREV2, decision: { kstDate: PREV2, release: stage, decidedBy: DECISION_WRITER } }, side()) }
}
/** controller 스크립트와 같은 조립 — 올라갈 칸(열린 단계의 다음 칸)의 preflight 를 넘긴다 */
const run = (prev: ValidatedStageDecision, ev: StageEvidenceVerdict | null, o: Partial<ControllerInputs> = {}) => {
  const up = nextStage(openStageOf(prev))
  return decideStage({
    kstDate: TODAY, decidedAt: AT, previousDecision: prev, previousEvidence: ev,
    nextPreflight: up === null ? null : preflightFor(up), publishedToday: 0, signals: OK_SIGNALS, ...o,
  })
}

console.log('\n③ controller 끝까지 — 미달이어도 내리지 않고 · 이틀 연속이면 올린다')
{
  check('fixture 기준선 — 넉넉한 사실이면 d3 · d5 · d10 preflight 가 정본 판정으로 PASS',
    (['d3', 'd5', 'd10'] as const).every((s) => preflightFor(s).verdict === 'PASS'),
    (['d3', 'd5', 'd10'] as const).map((s) => `${s}:${preflightFor(s).verdict}[${preflightFor(s).codes.join(',')}]`).join(' '))
  check('fixture 기준선 — 이틀 전 d3 날은 PASS 다', dayBeforeOf('d3').evidence.verdict === 'PASS', dayBeforeOf('d3').evidence.codes.join(','))
  const afterFail = run(PREV_TRIAL_D3, FAIL3)
  const d = afterFail.decision
  check('🔴 🔴 **올린 날(d3)이 미달이어도 다음 날 공개는 d3 다 — d1 로 되돌리지 않는다**',
    d.state === 'PREPARE' && d.release === 'd3' && d.transition === null && afterFail.sustained === 'd3' && afterFail.brake === 'none',
    `${d.state} ${d.release} ${JSON.stringify(d.transition)} · ${d.reasons.join(' | ')}`)
  check('그 결정은 정본 validator 를 통과한다', validateForToday(d).ok)
  const env = consumerEnvOf({ ok: true, decision: (validateForToday(d) as { ok: true; decision: ValidatedStageDecision }).decision })
  check('🔴 러너 env — 공개 d3 (결정 그대로) · 단계 칸 둘과 표식뿐',
    env.SORAN_RELEASE_STAGE === 'd3' && Object.keys(env).length === 3 && !Object.keys(env).some((k) => /CANARY|WINDOW|PROOF/.test(k)), JSON.stringify(env))
  check('reasons 에 하루 판정(코드)이 남는다', d.reasons.some((r) => r.startsWith(`EVIDENCE ${D} d3 FAIL [`) && r.includes('FIRST_COMMENT_SHORT')))

  const oneDay = run(PREV_TRIAL_D3, PASS3)
  check('🔴 하루 통과로는 올리지 않는다(연속 1일)', oneDay.decision.release === 'd3' && oneDay.passDays === 1 && oneDay.decision.state !== 'TRIAL')
  const promote = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3') })
  check('🟢 d3 이틀 연속 통과 → 올림 d5 (기반 d3 · PASS)',
    promote.decision.state === 'TRIAL' && promote.decision.release === 'd5' && promote.decision.transition?.kind === 'TRIAL'
    && promote.decision.transition.trialBase === 'd3' && promote.decision.transition.basis === 'PASS' && promote.passDays === 2,
    `${promote.decision.state} ${promote.decision.release} ${promote.passDays}`)
  check('그 결정도 validator 를 통과한다', validateForToday(promote.decision).ok)
  const noEv = run(PREV_HOLD_D3, null, { dayBefore: dayBeforeOf('d3') }).decision
  check('🔴 전날 판정이 없으면 올리지 않는다', noEv.release === 'd3' && noEv.state !== 'TRIAL')

  const forged = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), nextPreflight: preflightFor('d10') }).decision
  check('🔴 🔴 **다른 단계(d10)의 초록 preflight 를 끼워 넣어도 두 칸을 뛰지 않는다**',
    forged.release === 'd3' && forged.state !== 'TRIAL' && forged.blocks.some((b) => b.code === 'PREFLIGHT_UNKNOWN'),
    `${forged.state} ${forged.release} ${forged.blocks.map((b) => b.code).join(',')}`)
  check('그 결정도 저장 가능한 모양이다', validateForToday(forged).ok)

  const braked = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), signals: [{ axis: 'quality', health: 'bad', reasons: ['확정 결함 1건'] }, OK_SIGNALS[1]!, OK_SIGNALS[2]!] })
  check('브레이크 — 나쁜 신호면 이틀 통과여도 올리지 않고 오늘만 한 칸 낮춘다(열린 단계는 행에 남는다)',
    braked.brake === 'slowdown' && braked.decision.release === 'd1' && braked.sustained === 'd3'
    && braked.decision.transition?.kind === 'CERTIFIED' && braked.decision.transition.certified === 'd3' && validateForToday(braked.decision).ok,
    JSON.stringify(braked.decision.transition))
  const unknownSig = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), signals: [OK_SIGNALS[0]!, { axis: 'cost', health: 'unknown', reasons: [] }, OK_SIGNALS[2]!] })
  check('브레이크 — 모르는 신호면 이틀 통과여도 올림을 보류한다(d3 를 지킨다)',
    unknownSig.brake === 'holdUnknown' && unknownSig.decision.release === 'd3' && unknownSig.decision.state !== 'TRIAL',
    `${unknownSig.decision.state} ${unknownSig.decision.release}`)
  const noPersona = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), nextPreflight: preflightFor('d5', { contractValidPersonas: null }) }).decision
  check('🔴 🔴 **계약 유효 Persona 를 모르면(null) 이틀 통과여도 d5 로 올리지 않는다 — PERSONA_UNKNOWN**',
    noPersona.release === 'd3' && noPersona.state !== 'TRIAL' && noPersona.blocks.some((b) => b.code === 'PREFLIGHT_UNKNOWN')
    && noPersona.reasons.some((r) => r.includes('PERSONA_UNKNOWN')), `${noPersona.state} ${noPersona.release}`)
  const shortOpp = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), nextPreflight: preflightFor('d5', { slotValidOpportunities: 2 }) }).decision
  check('🟢 slot-valid 기회가 d5 목표(5)보다 적어도 올리고 OPPORTUNITY_SHORT 는 예측 경고로 남는다',
    shortOpp.state === 'TRIAL' && shortOpp.release === 'd5' && !shortOpp.blocks.some((b) => b.code === 'PREFLIGHT_FAIL')
    && shortOpp.supply !== null && 'forecastWarnings' in shortOpp.supply
    && shortOpp.supply.forecastWarnings.includes('OPPORTUNITY_SHORT'),
    `${shortOpp.state} ${shortOpp.release} ${JSON.stringify(shortOpp.supply)}`)
  const shortPersona = run(PREV_HOLD_D3, PASS3, { dayBefore: dayBeforeOf('d3'), nextPreflight: preflightFor('d5', { contractValidPersonas: 2 }) }).decision
  check('🔴 계약 유효 Persona 가 하한보다 적으면 PREFLIGHT_FAIL',
    shortPersona.release === 'd3' && shortPersona.blocks.some((b) => b.code === 'PREFLIGHT_FAIL'),
    `${shortPersona.state} ${shortPersona.release} ${shortPersona.blocks.map((b) => b.code).join(',')}`)
  /** 🔴 계약 경계 — 옛 판(v4) 전날 결정은 단계의 근거가 아니다 */
  const legacyPrev = validateStoredDecision({ row: row({ release: 'd3', state: 'TRIAL', contractVersion: 'stage-decision-v4',
    transition: { kind: 'TRIAL', trialBase: 'd1', previousKstDate: PREV2, target: 'd3' } }), expectKstDate: PREV })
  if (!legacyPrev.ok) throw new Error(`v4 fixture 가 깨졌다 — ${legacyPrev.reason}`)
  const fromLegacy = run(legacyPrev.decision, PASS3)
  check('🔴 🔴 **v4 전날 d3 + PASS → 열린 단계 d1 · 올리지 않는다**',
    fromLegacy.sustained === 'd1' && fromLegacy.decision.release === 'd1' && fromLegacy.decision.state !== 'TRIAL',
    `${fromLegacy.sustained} ${fromLegacy.decision.state} ${fromLegacy.decision.release}`)
}

console.log('\n④ 저장 validator — 재시험 모양은 받고 근거 없는 점프는 거절')
{
  const trial = (tr: Record<string, unknown>, release: RuntimeStage) => validateStoredDecision({
    row: row({ release, state: 'TRIAL', transition: { kind: 'TRIAL', previousKstDate: PREV, target: release, ...tr } }, TODAY),
    expectKstDate: TODAY,
  })
  const r1 = trial({ trialBase: 'd3' }, 'd5')
  check('🔴 🔴 **근거 칸 없는 d3→d5 TRIAL 은 거절 (날짜만으로 오른 행)**', !r1.ok, r1.ok ? '' : r1.reason)
  check('🔴 FLOOR 근거로 d3→d5 는 거절', !trial({ trialBase: 'd3', basis: 'FLOOR' }, 'd5').ok)
  check('🔴 모르는 근거 값은 거절', !trial({ trialBase: 'd3', basis: 'DATE' }, 'd5').ok)
  check('PASS 근거의 d3→d5 는 통과', trial({ trialBase: 'd3', basis: 'PASS' }, 'd5').ok)
  check('RETEST 근거의 d3→d5 는 통과', trial({ trialBase: 'd3', basis: 'RETEST' }, 'd5').ok)
  check('🟢 재시험 d1→d3 (RETEST) 는 통과', trial({ trialBase: 'd1', basis: 'RETEST' }, 'd3').ok)
  check('🟢 옛 행 모양(d1→d3 · 근거 칸 없음 · 09-29 운영 행)은 그대로 읽힌다', trial({ trialBase: 'd1' }, 'd3').ok)
  check('🔴 재시험이어도 점프(d1→d5)는 거절', !trial({ trialBase: 'd1', basis: 'RETEST' }, 'd5').ok)
  const v = trial({ trialBase: 'd1', basis: 'RETEST' }, 'd3')
  check('검증된 값에 근거 칸이 남는다', v.ok && v.decision.transition?.kind === 'TRIAL' && v.decision.transition.basis === 'RETEST')
}

console.log('\n⑤ 후보 순서 — lane·복구 상태는 순서를 바꾸지 않는다')
{
  // 순서 — lane·복구 상태는 신선도/결정적 열쇠 순서를 바꾸지 않는다
  const cand = (id: string, recovery: boolean): QueueCandidate => ({
    queueId: id, title: `${id} 산책`, body: `${id} 동네를 걸었어요. 다들 요즘 뭐 하세요?`, gateVerdict: 'PASS', createdAt: 0,
    assignedPersonaCode: recovery ? PERSONAS[0]!.code : null, voice: null, profile: 'human' as const,
    gateResults: fakeEvidenceGate(NOW, { id }),
  })
  const cands = [cand('h-rec', true), cand('h-1', false), cand('a-1', false), cand('a-2', false)]
  const order = prepareCandidates({ candidates: cands, personas: PERSONAS as never, at: NOW }).auto.map((c) => c.queueId)
  check('🔴 🔴 **lane·복구 상태는 순서를 바꾸지 않는다**', order.join(',') === 'a-1,a-2,h-1,h-rec', order.join(','))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
