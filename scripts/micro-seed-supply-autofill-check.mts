#!/usr/bin/env tsx
/**
 * 공급 자동 보충 fixture — 🔴 **사람이 뺀 것을 기계가 도로 넣지 않는다** (§4-AN)
 *
 * 읽기만 한다. DB·네트워크·파일 쓰기 0.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { POST_CAP_PER_WEEK, MIN_DAYS_BETWEEN_POSTS } from '../src/lib/original-post-persona-match'
import { DAILY_PUBLISH_CAP } from '../src/lib/original-post-publish'
import {
  planRefill, judgeApply, readStock, verifyAfterRefill, isHeld, hasPendingSibling,
  provenanceKeyOf, baseArticleId, existingSourceKeysOf,
  AUTOFILL_ALLOWED_TYPES, REQUIRED_DECISION, SKIP_LABEL,
  type Candidate, type HeldEntry, type QueueRow,
  MACHINE_PROFILE, MACHINE_PROMPT_VERSION, MACHINE_MODEL, MACHINE_DECIDED_BY,
  MACHINE_SITE_PREFIX, HUMAN_ONLY_VALUES, USABLE_PROMPT_VERSIONS,
  machineProfileMismatch, impersonatesHuman, buildQueuePayload, queueProfileOf, semanticSummaryOf,
  AUTOFILL_PROMPT_VERSION, AUTOFILL_MODEL, AUTOFILL_SITE_PREFIX,
  type Envelope, type QueueProfileRow,
  sourceEvidenceOf, type EvidenceMaterial,
} from '../src/lib/micro-seed-supply-autofill'
import { SOURCE_EVIDENCE_KEY, SOURCE_STATS_METHOD, articleIdHashOf } from '../src/lib/source-slot-release'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  readSupplyIntent, SUPPLY_JIT_CONTRACT, WORKSET_KIND, WORKSET_VERSION, WORKSET_VERSION_JIT, worksetFileName, type SupplyIntent,
} from '../src/lib/supply-workset'
import { autoReadyPriority, fillOrderOf, intentsForFile } from './micro-seed-supply-autofill.mjs'
import { currentQualityContract, qualityContractDigest, QUALITY_CONTRACT_VERSION } from '../src/lib/quality-contract'
import { RULE_VERSION as CURRENT_AUTO_JUDGE_RULE_VERSION, PROMPT_VERSION as CURRENT_AUTO_JUDGE_PROMPT_VERSION } from '../src/lib/micro-seed-auto-judge'
import { STAGE_MODEL } from '../src/lib/content-core/pipeline'
import { planBoundedCommonPhase, planCommonPhase, type Pending } from '../src/lib/supply-process'
import { DRAFT_LIFE_ADVISORIES_KEY, DRAFT_LIFE_REVIEW_UNREAD } from '../src/lib/semantic-summary-codes'

const NOW = '2026-09-07T12:00:00.000Z'
const QUALITY = currentQualityContract()
/**
 * 🔴 후보 행이 싣는 것은 **잰 값**이다. 통과·탈락은 `draft-originality.ts` 가 정한다.
 *    `CLEAN` 은 옛 6자 기준이라면 막혔을 값이다 — 그게 이 판의 요점이다.
 */
const CLEAN = { runWords: 3, runChars: 8, coverRatio: 0 }
const COPIED = { runWords: 9, runChars: 31, coverRatio: 0.8 }

let pass = 0
let fail = 0
const check = (label: string, ok: boolean): void => {
  if (ok) { pass++; console.log(`  ✅ ${label}`) } else { fail++; console.log(`  ❌ ${label}`) }
}

/** 통과하는 표본 — 여기서 한 가지씩 어긋뜨려 본다 */
const ok = (o: Partial<Candidate> = {}): Candidate => ({
  candidateType: 'seedOriginality', sourceArticleId: '34998804',
  sourceSite: 'navercafe:remonterrace', sourceInput: 'navercafe:remonterrace',
  sourceDecision: 'ADOPT', title: '아이랑 같이 갈 숙소, 뭐 보고 고르세요?',
  body: '숙소 고를 때 뭘 먼저 보시는지 궁금해요.',
  safetyVerdict: 'pass', originality: CLEAN, leakedTokens: '', reviewedAt: '2026-09-06T11:00:00Z',
  // 🔴 기계 후보는 말투 근거가 필수다 (2026-09-13)
  voiceProvenance: { personaCode: 'P01', comments: 5, bundleDigest: 'bd1', sourceDigest: 'sd1' },
  ...o,
})
const base = { held: [] as HeldEntry[], existing: new Set<string>(), queue: [] as QueueRow[] }

// 🔴 2026-09-07 에 사람이 실제로 뺀 2건 — 이 fixture 의 존재 이유다
const HELD_REAL: HeldEntry[] = [
  { sourceArticleId: '34999239', title: '주방에서 제일 오래 쓴 물건이 뭐예요?', reason: '형제(후라이팬)가 큐에 있음' },
  { sourceArticleId: '35003196', title: '아침에 뭐 드세요?', reason: '형제(간식)가 이미 발행됨' },
]

console.log('\n공급 자동 보충 — 계약 확인')
console.log('─────────────────────────────────────────────────────────')

console.log('\n① 🔴 사람이 보류한 2건이 다시 들어오지 않는다')
{
  const held1 = ok({ sourceArticleId: '34999239', title: '주방에서 제일 오래 쓴 물건이 뭐예요?' })
  const held2 = ok({ sourceArticleId: '35003196', title: '아침에 뭐 드세요?' })
  check('🔴 "주방에서 제일 오래 쓴 물건" 이 보류로 잡힌다', isHeld(held1, HELD_REAL))
  check('🔴 "아침에 뭐 드세요?" 가 보류로 잡힌다', isHeld(held2, HELD_REAL))

  const r = planRefill({ ...base, held: HELD_REAL, candidates: [held1, ok(), held2] })
  check('🔴 보류 2건이 보충 대상에서 빠진다', r.targets.length === 1)
  check('🔴 남는 것은 보류가 아닌 1건뿐', r.targets[0]!.sourceArticleId === '34998804')
  check('빠진 이유가 HELD 로 남는다',
    r.skipped.filter((s) => s.code === 'HELD').length === 2)

  // 🔴 이것이 이 검사의 핵심이다 — 제목이 키에 들어가므로 "새 후보" 로 보인다
  check('🔴 보류 2건은 existing 으로는 못 막는다 — 올린 적이 없기 때문이다', (() => {
    const existing = new Set([provenanceKeyOf('34999239', '후라이팬 언제 바꾸세요?')])
    return !existing.has(provenanceKeyOf('34999239', '주방에서 제일 오래 쓴 물건이 뭐예요?'))
  })())
  check('🔴 보류 목록이 비면 그 2건이 도로 들어온다 — 목록이 유일한 방어다', (() => {
    const r2 = planRefill({ ...base, held: [], candidates: [held1, held2] })
    return r2.targets.length === 2
  })())

  check('제목의 공백 차이는 같은 것으로 본다', isHeld(
    ok({ sourceArticleId: '35003196', title: '아침에  뭐   드세요?' }), HELD_REAL))
  check('출처가 다르면 다른 글이다',
    !isHeld(ok({ sourceArticleId: '99999', title: '아침에 뭐 드세요?' }), HELD_REAL))
}

console.log('\n② 이미 큐에 올라간 것은 제외한다')
{
  const c = ok()
  // 🔴 (P0-B) 이미 올라간 열쇠는 큐의 synthetic 행을 원래 원천으로 되돌려 만든다 — 러너와 같은 함수
  const existing = existingSourceKeysOf([{ sourceSite: `${MACHINE_SITE_PREFIX}navercafe:remonterrace`, sourceArticleId: '34998804-aaaaaaaa', rawTitle: '아이랑 같이 갈 숙소, 뭐 보고 고르세요?' }])
  const r = planRefill({ ...base, existing, candidates: [c] })
  check('🔴 이미 올린 후보는 제외', r.targets.length === 0 && r.skipped[0]?.code === 'ALREADY')
  check('synthetic id 를 원래 id 로 되돌린다', baseArticleId('34998804-9588cfda') === '34998804')
  check('접미가 없으면 그대로', baseArticleId('34998804') === '34998804')
}

console.log('\n③ 같은 원문의 형제가 안 나갔으면 제외한다')
{
  const q = (id: string, pub: string | null, site = `${MACHINE_SITE_PREFIX}navercafe:remonterrace`): QueueRow =>
    ({ sourceSite: site, sourceArticleId: id, status: pub === null ? 'APPROVED' : 'PUBLISHED', createdPostId: pub })
  check('🔴 형제가 미발행으로 큐에 있으면 제외', (() => {
    const r = planRefill({ ...base, queue: [q('34998804-aaaaaaaa', null)], candidates: [ok()] })
    return r.targets.length === 0 && r.skipped[0]?.code === 'SIBLING'
  })())
  check('🟢 형제가 이미 발행됐으면 넣는다 — 시간이 벌어졌다', (() => {
    const r = planRefill({ ...base, queue: [q('34998804-aaaaaaaa', 'post1')], candidates: [ok()] })
    return r.targets.length === 1
  })())
  check('다른 원문은 형제가 아니다',
    !hasPendingSibling('navercafe:remonterrace', '34998804', [q('35003196-bbbbbbbb', null)]))
  /**
   * 🔴 🔴 (2026-09-30 야간 P0-B) **같은 번호 · 같은 제목의 82cook · 네이버 후보** — 원천은 (사이트, id) 다.
   *    둘 다 targets 에 남고, 한 사이트의 큐 형제 · 이미 올라간 행은 **그 사이트 후보만** 막는다(양방향).
   */
  const C82 = '82cook'
  const NC = 'navercafe:remonterrace'
  const pair = [ok({ sourceSite: C82, title: '같은 제목 초안' }), ok({ sourceSite: NC, title: '같은 제목 초안' })]
  check('🔴 🔴 **(P0-B) 두 사이트 같은 id · 같은 제목 후보가 둘 다 남는다** (같은 회차 SIBLING · ALREADY 없음)',
    planRefill({ ...base, candidates: pair }).targets.length === 2)
  check('🔴 🔴 **(P0-B) 82cook 큐 형제는 82cook 후보만 막는다 · 네이버 형제는 네이버 후보만 막는다**', (() => {
    const a = planRefill({ ...base, queue: [q('34998804-aaaaaaaa', null, `${MACHINE_SITE_PREFIX}${C82}`)], candidates: pair })
    const b = planRefill({ ...base, queue: [q('34998804-bbbbbbbb', null, `${AUTOFILL_SITE_PREFIX}${NC}`)], candidates: pair })
    return a.targets.length === 1 && a.targets[0]!.sourceSite === NC && a.skipped[0]?.code === 'SIBLING'
      && b.targets.length === 1 && b.targets[0]!.sourceSite === C82 && b.skipped[0]?.code === 'SIBLING'
  })())
  check('🔴 🔴 **(P0-B) 이미 올라간 82cook 행(같은 제목)은 82cook 후보만 ALREADY — 네이버 후보는 남는다**', (() => {
    const existing = existingSourceKeysOf([{ sourceSite: `${MACHINE_SITE_PREFIX}${C82}`, sourceArticleId: '34998804-cccccccc', rawTitle: '같은 제목 초안' }])
    const r = planRefill({ ...base, existing, candidates: pair })
    return r.targets.length === 1 && r.targets[0]!.sourceSite === NC && r.skipped[0]?.code === 'ALREADY'
  })())
  /**
   * 🔴 🔴 (P0-B 리뷰 후속) **원천 identity 가 없는 신규 적재는 사람 · 기계 모두 막는다** — 빈 사이트 · 빈 id →
   *    targets 0 · PROFILE · payload 없음. 입력 순서와 무관하게 정상 후보는 그대로 남는다.
   */
  for (const [label, patch] of [['빈 사이트', { sourceSite: '' }], ['빈 id', { sourceArticleId: '' }]] as const) {
    const bad = ok({ ...patch, title: '원천 모름 초안' })
    const good = ok({ sourceSite: C82, title: '원천 아는 초안' })
    const a1 = planRefill({ ...base, candidates: [bad, good] })
    const a2 = planRefill({ ...base, candidates: [good, bad] })
    check(`🔴 🔴 **(P0-B) 사람 후보 ${label} → 신규 적재 0 · PROFILE · payload 없음 · 순서 무관**`,
      planRefill({ ...base, candidates: [bad] }).targets.length === 0
      && planRefill({ ...base, candidates: [bad] }).skipped[0]?.code === 'PROFILE'
      && buildQueuePayload({ envelope: {}, candidate: bad, now: NOW }) === null
      && a1.targets.length === 1 && a1.targets[0] === good && a2.targets.length === 1 && a2.targets[0] === good)
  }
  check('🔴 같은 회차 안에서도 형제가 겹치면 하나만', (() => {
    const r = planRefill({ ...base, candidates: [
      ok({ title: '첫 번째 초안' }), ok({ title: '두 번째 초안' }),
    ] })
    return r.targets.length === 1 && r.skipped[0]?.code === 'SIBLING'
  })())
}

console.log('\n④ 값이 어긋난 후보를 거른다')
{
  const cases: [string, Partial<Candidate>, string][] = [
    ['SRN 은 경로가 다르다', { candidateType: 'shortRawNoindex' }, 'TYPE'],
    ['모르는 유형', { candidateType: 'growthIssue' }, 'TYPE'],
    // 🔴 이제 profile 로 통째로 본다 — 사람도 기계도 아닌 조합은 PROFILE 이다
    ['Seed 인데 ADOPT 가 아니다', { candidateType: 'seedOriginality', sourceDecision: 'HOLD' }, 'PROFILE'],
    ['Raw 인데 SAVE 가 아니다', { candidateType: 'rawOriginality', sourceDecision: 'ADOPT' }, 'PROFILE'],
    ['safety hold', { safetyVerdict: 'hold' }, 'SAFETY'],
    ['safety 없음', { safetyVerdict: '' }, 'SAFETY'],
    ['원문을 옮김', { originality: COPIED }, 'COPIED'],
    ['독창성을 재지 않음', { originality: undefined }, 'UNMEASURED'],
    ['유출 토큰', { leakedTokens: '연락처' }, 'LEAK'],
    ['제목 빔', { title: '  ' }, 'EMPTY'],
    ['본문 빔', { body: '' }, 'EMPTY'],
  ]
  for (const [label, patch, code] of cases) {
    const r = planRefill({ ...base, candidates: [ok(patch)] })
    check(`🔴 ${label} → 제외 (${code})`, r.targets.length === 0 && r.skipped[0]?.code === code)
  }
  check('🟢 Raw 는 SAVE 면 통과', planRefill({ ...base, candidates: [
    ok({ candidateType: 'rawOriginality', sourceDecision: 'SAVE' }),
  ] }).targets.length === 1)
  /**
   * 🔴 **생성 쪽과 같은 함수로 판정한다.** 옛 판은 이 파일이 `>= 6`,
   *    생성 쪽이 `< 6` 을 따로 가져서 정확히 6자짜리의 운명이 단계마다 달랐다.
   *    이제 기준선 증명은 `draft-originality-check.mts` 한 곳이 한다.
   */
  check('🔴 실질 복제는 여기서도 거절된다',
    planRefill({ ...base, candidates: [ok({ originality: COPIED })] }).targets.length === 0)
  check('🟢 흔한 표현만 겹치는 것은 여기서도 통과한다',
    planRefill({ ...base, candidates: [ok({ originality: CLEAN })] }).targets.length === 1)
  check('🔴 옛 6자 기준이라면 막혔을 값이 지금은 통과한다',
    CLEAN.runChars >= 6
    && planRefill({ ...base, candidates: [ok({ originality: CLEAN })] }).targets.length === 1)
  check('허용 유형은 둘뿐', AUTOFILL_ALLOWED_TYPES.length === 2)
  check('유형마다 요구 결정이 다르다',
    REQUIRED_DECISION.seedOriginality === 'ADOPT' && REQUIRED_DECISION.rawOriginality === 'SAVE')
  check('제외 사유에 라벨이 하나씩 있다', Object.keys(SKIP_LABEL).length === 13)
}

console.log('\n⑤ 재고 계산 — 🔴 발행 러너가 인정하는 행만 센다')
{
  const hRow = (o: Partial<QueueProfileRow & { status: string; createdPostId: string | null }> = {}) => ({
    status: 'APPROVED', createdPostId: null,
    promptVersion: AUTOFILL_PROMPT_VERSION, model: AUTOFILL_MODEL,
    sourceSite: `${AUTOFILL_SITE_PREFIX}navercafe:x`, gateResults: {}, ...o,
  })
  const mRow = (o: Partial<QueueProfileRow & { status: string; createdPostId: string | null }> = {}) => ({
    status: 'APPROVED', createdPostId: null,
    promptVersion: MACHINE_PROMPT_VERSION, model: MACHINE_MODEL,
    sourceSite: `${MACHINE_SITE_PREFIX}82cook`,
    gateResults: { autoDraft: {
      provenance: MACHINE_PROFILE.envelopeProvenance,
      sourceDecision: MACHINE_PROFILE.sourceDecision,
      draftRuleVersion: MACHINE_PROFILE.envelopeRuleVersion,
    } }, ...o,
  })
  check('🟢 사람 행을 센다', readStock([hRow()]).human === 1)
  check('🟢 기계 행도 센다', readStock([mRow()]).machine === 1)
  check('합계가 맞다', readStock([hRow(), mRow()]).usable === 2)
  check('🔴 legacy 는 재고가 아니다',
    readStock([hRow({ promptVersion: '13~14판' })]).usable === 0)
  check('🔴 발행된 것은 재고가 아니다', readStock([hRow({ createdPostId: 'p' })]).usable === 0)
  check('🔴 PENDING 은 재고가 아니다', readStock([hRow({ status: 'PENDING' })]).usable === 0)
  check('EDITED 는 재고다', readStock([hRow({ status: 'EDITED' })]).usable === 1)

  // 🔴 **잘못된 machine tuple 은 재고 0** — 판만 맞고 나머지가 어긋나면 아무도 못 먹는다
  check('🔴 기계 판인데 사람 접두 → 재고 0',
    readStock([mRow({ sourceSite: `${AUTOFILL_SITE_PREFIX}82cook` })]).usable === 0)
  check('🔴 기계 판인데 모델이 사람 것 → 재고 0',
    readStock([mRow({ model: AUTOFILL_MODEL })]).usable === 0)
  check('🔴 기계 판인데 gateResults 표시 없음 → 재고 0',
    readStock([mRow({ gateResults: {} })]).usable === 0)
  check('🔴 기계 판인데 gate 가 옛 판 → 재고 0', readStock([mRow({
    gateResults: { autoDraft: { provenance: 'machine-generated', sourceDecision: 'AUTO_ADOPT', draftRuleVersion: 'auto-draft-v2' } },
  })]).usable === 0)
  check('🔴 사람 판인데 기계 접두 → 재고 0',
    readStock([hRow({ sourceSite: `${MACHINE_SITE_PREFIX}x` })]).usable === 0)

  // 🔴 (2026-09-30) 재고 눈금(경고 3 · 최소 5 · 목표 14 · level · shortfall)은 지웠다 — 형식 행 수만 센다
  check('🔴 readStock 은 수만 돌려준다 — 재고 등급 · 부족분 없음', (() => {
    const r = readStock(Array.from({ length: 5 }, () => hRow())) as Record<string, unknown>
    return r.usable === 5 && !('level' in r) && !('shortfall' in r)
  })())
}

console.log('\n⑤-b 🔴 통합 — 만들어질 행이 발행 러너에게 machine 으로 보이는가')
{
  const mEnv: Envelope = {
    provenance: MACHINE_PROFILE.envelopeProvenance,
    ruleVersion: MACHINE_PROFILE.envelopeRuleVersion,
    promptVersion: MACHINE_PROFILE.envelopePromptVersion,
    pipelineVersion: MACHINE_PROFILE.envelopePipelineVersion,
    stageModels: STAGE_MODEL,
    // 🔴 생성기가 적는 값 — 적재기는 자기 코드 상수와 같은지만 본다 (2026-09-27)
    qualityContractDigest: qualityContractDigest(),
  }
  const mc = ok({
    sourceDecision: 'AUTO_ADOPT', sourceInput: 'auto-judge',
    candidateType: 'seedOriginality', originality: CLEAN, leakedTokens: '',
  // 🔴 기계 후보는 말투 근거가 필수다 (2026-09-13)
  voiceProvenance: { personaCode: 'P01', comments: 5, bundleDigest: 'bd1', sourceDigest: 'sd1' },

  })
  const aj = { ruleVersion: CURRENT_AUTO_JUDGE_RULE_VERSION, promptVersion: CURRENT_AUTO_JUDGE_PROMPT_VERSION,
    model: 'claude-haiku-4.5', inputHash: 'abc123', provenance: 'machine-shadow', topic: 'BEAUTY', tags: ['skin'] }
  const p1 = buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: aj, now: NOW })
  check('🟢 기계 payload 가 만들어진다', p1 !== null && p1.profile === 'machine')
  /**
   * 🔴 **JIT 공급 의도가 Queue 까지 간다** — 같은 회차 current-quality 묶음(workset-v4) → 적재기 → `gateResults.supplyIntent`.
   */
  {
    const RID = '20261004-031500'
    const site = String((mc as unknown as Record<string, unknown>).sourceSite)
    const id = String((mc as unknown as Record<string, unknown>).sourceArticleId)
    const intent: SupplyIntent = {
      contract: SUPPLY_JIT_CONTRACT, runId: RID, sourceHash: articleIdHashOf(site, id),
      intendedSlotAt: '2026-10-04T02:00:00.000Z', ageAtSlotH: 7.5, qualityContract: QUALITY,
    }
    const p2 = buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: aj, intent, now: NOW })
    check('🔴 🔴 **의도(계약 · 회차 · 원천 해시 · intendedSlotAt)가 큐 행 gateResults 에 그대로 실린다**',
      p2 !== null && JSON.stringify(readSupplyIntent(p2.gateResults)) === JSON.stringify(intent))
    check('🔴 의도가 없으면 싣지 않는다 — legacy 행(JIT 근거로 세지 않는다)', p1 !== null && readSupplyIntent(p1.gateResults) === null)
    const wrong = buildQueuePayload({
      envelope: mEnv, candidate: mc, autoJudge: aj, intent: { ...intent, sourceHash: articleIdHashOf(site, `${id}-other`) }, now: NOW,
    })
    check('🔴 🔴 **D 의도 원천 해시 ≠ 후보 원천 해시 → payload null(적재 0)** — 남의 의도로 현재 계약 표본을 오염시키지 않는다',
      wrong === null)
    const dir = mkdtempSync(join(tmpdir(), 'intent-'))
    try {
      const cand = join(dir, `auto-draft-${RID}.candidates.json`)
      writeFileSync(cand, '{}')
      writeFileSync(join(dir, worksetFileName(RID)), JSON.stringify({
        kind: WORKSET_KIND, version: WORKSET_VERSION_JIT, contract: SUPPLY_JIT_CONTRACT, qualityContract: QUALITY,
        runId: RID, takenAt: '2026-10-04T03:15:00.000Z',
        limit: 10, sources: [{ sourceSite: site, sourceArticleId: id, slotAt: intent.intendedSlotAt, ageAtSlotH: 7.5 }],
      }))
      const m = intentsForFile(cand)
      check('🔴 적재기는 후보 파일과 **같은 회차** v3 묶음에서 의도를 찾는다',
        m !== null && m.size === 1 && JSON.stringify([...m.values()][0]) === JSON.stringify(intent))
      writeFileSync(join(dir, worksetFileName(RID)), JSON.stringify({
        kind: WORKSET_KIND, version: WORKSET_VERSION, runId: RID, takenAt: '2026-10-04T03:15:00.000Z',
        limit: 10, sources: [{ sourceSite: site, sourceArticleId: id }],
      }))
      check('🔴 옛 판(v2) 묶음이면 의도 없음 — 옵션 칸으로 옛 묶음을 새 근거로 인정하지 않는다', intentsForFile(cand) === null)
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const runner = readFileSync('scripts/micro-seed-supply-autofill.mts', 'utf-8')
    check('🔴 사전 판정·미리보기·실제 적재가 모두 후보의 의도를 넘긴다',
      (runner.match(/candidate: c, intent: intentOf\(c\),/g) ?? []).length === 3)
  }
  // 🔴 (P0-B) 원천 identity 가 한 칸이라도 없으면 기계 후보가 아니다 — 접두뿐인 synthetic 사이트를 만들지 않는다
  for (const [label, patch] of [['사이트 빈 값', { sourceSite: '' }], ['id 빈 값', { sourceArticleId: '' }]] as const) {
    const bad = { ...mc, ...patch }
    check(`🔴 🔴 **(P0-B) 기계 후보 ${label} → 모양 불일치 · 선별 PROFILE · payload 없음**`,
      machineProfileMismatch(mEnv, bad).some((x) => x.includes('sourceSite, sourceArticleId'))
      && planRefill({ ...base, envelope: mEnv, candidates: [bad] }).skipped[0]?.code === 'PROFILE'
      && buildQueuePayload({ envelope: mEnv, candidate: bad, autoJudge: aj, now: NOW }) === null)
  }
  // 🔴 이것이 P0 회귀 fixture다 — 만든 행을 그대로 발행 러너 눈으로 본다
  check('🔴 만들어진 machine 행이 profileOf=machine 이다', p1 !== null && queueProfileOf({
    promptVersion: p1.promptVersion, model: p1.model,
    sourceSite: p1.syntheticSite, gateResults: p1.gateResults,
  }) === 'machine')
  check('🔴 기계 접두를 쓴다', p1 !== null && p1.syntheticSite.startsWith(MACHINE_SITE_PREFIX))
  check('🔴 decidedBy 가 founder 가 아니다', p1 !== null && p1.decidedBy === MACHINE_DECIDED_BY)
  check('🔴 autoJudge 를 상수가 아니라 후보 값으로 남긴다', (() => {
    const g = p1?.gateResults.autoJudge as Record<string, unknown> | undefined
    return g?.ruleVersion === CURRENT_AUTO_JUDGE_RULE_VERSION && g?.inputHash === 'abc123'
      && g?.topic === 'BEAUTY' && JSON.stringify(g?.tags) === '["skin"]' && !('boardTopic' in (g ?? {}))
  })())
  check('🔴 🔴 **적재가 품질 계약을 코드 상수로 남긴다**', (() => {
    const q = p1?.gateResults.qualityContract as Record<string, unknown> | undefined
    return q?.digest === qualityContractDigest() && q?.version === QUALITY_CONTRACT_VERSION
  })())
  check('🔴 판정 출처가 없으면 payload 를 만들지 않는다',
    buildQueuePayload({ envelope: mEnv, candidate: mc, now: NOW }) === null)
  check('🔴 판정 출처 표식(provenance)이 machine-shadow 와 정확히 같지 않으면 payload 를 만들지 않는다 — 발행 경계와 같은 조건(죽은 재고 0)',
    ['', 'founder', ' machine-shadow ', 'machine'].every((p) => buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, provenance: p }, now: NOW }) === null)
    && buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, provenance: undefined }, now: NOW }) === null)
  {
    // 🔴 진열 정보는 막지 않는다 — 깨진 주제 · 태그는 기본값(LIFE · 표 밖 버림 · 최대 3)으로 실린다
    const shown = (o: Record<string, unknown>) => {
      const p = buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, ...o } as never, now: NOW })
      const g = p?.gateResults.autoJudge as Record<string, unknown> | undefined
      return p === null ? 'null' : `${String(g?.topic)}[${(g?.tags as string[]).join(',')}]`
    }
    const cases: [string, Record<string, unknown>, string][] = [
      ['주제 · 태그 없음', { topic: undefined, tags: undefined }, 'LIFE[]'],
      ['주제 이상값 · 옛 값', { topic: 'MENOPAUSE' }, 'LIFE[skin]'],
      ['태그 5개', { tags: ['husband', 'in-laws', 'money', 'work', 'travel'] }, 'BEAUTY[husband,in-laws,money]'],
      ['표에 없는 태그', { tags: ['없는태그', 'hair'] }, 'BEAUTY[hair]'],
      ['태그가 배열이 아님', { tags: 'skin' }, 'BEAUTY[]'],
    ]
    for (const [label, o, want] of cases) {
      check(`🔴 진열 정보 ${label} → payload 를 만든다 · ${want}`, shown(o) === want)
    }
  }
  check('🔴 과거·모르는 판정판을 오늘 새 legacy Queue 행으로 만들지 않는다',
    buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, ruleVersion: 'auto-judge-v4' }, now: NOW }) === null
    && buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, ruleVersion: 'auto-judge-v3' }, now: NOW }) === null
    && buildQueuePayload({ envelope: mEnv, candidate: mc, autoJudge: { ...aj, ruleVersion: 'auto-judge-v99' }, now: NOW }) === null)
  check('🔴 provenance 에 원문·제목·본문이 없다', (() => {
    const j = JSON.stringify(p1?.gateResults ?? {})
    return !/bodyHead|rawBody|"title"|"body"/.test(j)
  })())

  const p2 = buildQueuePayload({ envelope: {}, candidate: ok(), now: NOW })
  check('🟢 사람 payload 도 만들어진다', p2 !== null && p2.profile === 'human')
  check('🔴 만들어진 human 행이 profileOf=human 이다', p2 !== null && queueProfileOf({
    promptVersion: p2.promptVersion, model: p2.model,
    sourceSite: p2.syntheticSite, gateResults: p2.gateResults,
  }) === 'human')

  // 🔴 provenance 세탁 금지 — 입력이 틀렸는데 정상 상수를 찍지 않는다
  for (const [label, patch] of [
    ['envelope.promptVersion 없음', { promptVersion: '' }],
    ['envelope.pipelineVersion 이 다름', { pipelineVersion: 'content-core-v1' }],
    // 🔴 단계별 모델을 손대면 통과하지 않는다 — 어느 모델이 썼는지가 계약이다
    ['stageModels 가 없음', { stageModels: undefined }],
    ['stageModels 한 칸이 다름', { stageModels: { ...STAGE_MODEL, draftGen: 'claude-haiku-4.5' } }],
    ['stageModels 에 모르는 단계', { stageModels: { ...STAGE_MODEL, extra: 'x' } }],
    // 🔴 품질 계약 — 다른(수정 전) 코드가 만든 파일은 적재하지 않는다 (2026-09-27)
    ['품질 계약 digest 없음', { qualityContractDigest: undefined }],
    ['품질 계약 digest 가 다름', { qualityContractDigest: '0'.repeat(64) }],
  ] as const) {
    check(`🔴 ${label} → payload 없음`,
      buildQueuePayload({ envelope: { ...mEnv, ...patch }, candidate: mc, autoJudge: aj, now: NOW }) === null)
  }
  for (const [label, patch] of [
    ['독창성을 재지 않음', { originality: undefined }],
    ['실질 복제', { originality: COPIED }],
    ['safety 미통과', { safetyVerdict: 'hold' }],
    ['leakedTokens 있음', { leakedTokens: '연락처' }],
  ] as const) {
    check(`🔴 ${label} → payload 없음`, buildQueuePayload({
      envelope: mEnv, candidate: ok({ ...mc, ...patch } as never), autoJudge: aj, now: NOW,
    }) === null)
  }
}

console.log('\n⑥ 실행 게이트 — 두 스위치가 다 있어야 한다')
{
  const t = [ok()]
  const g = { targets: t, apply: true, limit: 1 }
  check('🟢 전부 맞으면 통과', judgeApply(g).ok)
  check('🔴 --apply 없으면 안 돈다', !judgeApply({ ...g, apply: false }).ok)
  check('🔴 --limit 없으면 안 돈다', !judgeApply({ ...g, limit: null }).ok)
  check('🔴 --limit 0 이면 안 돈다', !judgeApply({ ...g, limit: 0 }).ok)
  check('🔴 --limit 이 음수면 안 돈다', !judgeApply({ ...g, limit: -1 }).ok)
  check('🔴 후보 0건이면 안 돈다', !judgeApply({ ...g, targets: [] }).ok)
  check('🔴 (2026-09-30) 재고 목표 인자가 없다 — 판정이 형식 행 수로 적재를 막지 않는다', !/usable|target:/.test(judgeApply.toString()))
  check('🔴 --limit 을 못 채우면 잘라내지 않고 멈춘다', (() => {
    const r = judgeApply({ ...g, limit: 3 })
    return !r.ok && r.reason.includes('잘라내지 않고 멈춘다')
  })())
  /**
   * 🔴 **자동 경로는 상한이다** (2026-09-09 Wave B 실측).
   *    목표를 42 로 올리자 부족분 29 를 `--limit` 으로 요구해 후보 1건에서 **적재 0건**이 됐다.
   *    사람이 주는 `--limit`(정확히)과 러너가 주는 `--up-to`(상한까지)를 나눈다.
   */
  check('🔴 --up-to 는 못 채워도 있는 만큼 적재한다', (() => {
    const r = judgeApply({ ...g, limit: null, upTo: 29 })
    return r.ok && r.take.length === g.targets.length
  })())
  check('🔴 --up-to 도 상한을 넘기지 않는다', (() => {
    const many = Array.from({ length: 5 }, (_, i) => ok({ title: `t${i}`, sourceArticleId: `a${i}` }))
    const r = judgeApply({ targets: many, apply: true, limit: null, upTo: 2 })
    return r.ok && r.take.length === 2
  })())
  check('🔴 --up-to 가 후보보다 크면 있는 만큼만 — 재고 목표로 다시 자르지 않는다(JIT 수요가 유일한 상한)', (() => {
    const many = Array.from({ length: 5 }, (_, i) => ok({ title: `t${i}`, sourceArticleId: `a${i}` }))
    const r = judgeApply({ targets: many, apply: true, limit: null, upTo: 99 })
    return r.ok && r.take.length === 5
  })())
  check('🔴 --up-to 와 --limit 을 함께 주면 막는다', (() => {
    const r = judgeApply({ ...g, limit: 1, upTo: 1 })
    return !r.ok && r.reason.includes('함께 주지 않는다')
  })())
  check('🔴 --up-to 여도 후보 0건이면 안 돈다', !judgeApply({ ...g, limit: null, upTo: 29, targets: [] }).ok)
  check('🔴 사람이 주는 --limit 의 "정확히" 계약은 그대로다', (() => {
    const r = judgeApply({ ...g, limit: 3 })
    return !r.ok && r.reason.includes('잘라내지 않고 멈춘다')
  })())
  /**
   * 🔴 **인자를 값으로 본다** (2026-09-20 보정). 앞판은 호출 문장을 글자로 박아
   *    두었는데, 작업 묶음이 생기며 문장 모양이 바뀌자 계약은 그대로인데 검사가 깨졌다.
   *    계약은 "러너는 상한까지(`--up-to`)로 부른다 · 정확히(`--limit`)로 부르지 않는다" 다.
   */
  check('🔴 러너는 --up-to 로 부른다 — --limit 으로 부르지 않는다', (() => {
    const pending: Pending = {
      rawCafe: {}, thin: {}, detail: ['a.detail.jsonl'], shadow: [],
      candidates: ['auto-draft-x.candidates.json'],
    }
    const policy = { llm: true, fill: true, upTo: 29, buy: 29, reason: '' }
    const gate = { kind: 'ready' as const, snapshotPath: '/d/s.json', runId: 'R1' }
    const plans = [
      // 🔴 옛 경로(묶음 없음)와 새 경로(묶음 있음) **둘 다** 본다
      ...planCommonPhase(pending, policy, gate),
      ...planBoundedCommonPhase(pending, policy, gate, {
        manifestPath: '/d/w.json', shadowPath: '/d/s.shadow.jsonl',
        candidatesPath: '/d/c.json', limit: 5, perStage: { judge: 5, draft: 15 },
      }),
    ].filter((p) => p.stage === 'fill')
    return plans.length === 2
      && plans.every((p) => p.args.some((a: string) => a.startsWith('--up-to=')))
      && plans.every((p) => !p.args.some((a: string) => a.startsWith('--limit=')))
  })())
  check('🔴 autofill CLI 가 --up-to 를 실제로 판정부에 넘긴다', (() => {
    const cli = readFileSync('scripts/micro-seed-supply-autofill.mts', 'utf-8')
    return /const UP_TO = UP_TO_RAW === null \? null : Number\.parseInt\(UP_TO_RAW, 10\)/.test(cli)
      && /judgeApply\(\{ targets: orderedTargets, apply: APPLY, limit: LIMIT, upTo: UP_TO \}\)/.test(cli)
  })())
  check('여력만큼만 가져간다', (() => {
    const many = Array.from({ length: 5 }, (_, i) => ok({ title: `t${i}`, sourceArticleId: `a${i}` }))
    const r = judgeApply({ targets: many, apply: true, limit: 2 })
    return r.ok && r.take.length === 2
  })())
}

console.log('\n⑦ 🔴 발행하지 않는다 — 정합이 이것을 잡는다')
{
  const b = { raw: 48, queue: 14, post: 38 }
  check('🟢 정상 보충', verifyAfterRefill({ before: b, after: { raw: 50, queue: 16, post: 38 }, added: 2 }).ok)
  check('🔴 Post 가 늘면 실패다 — 공급은 발행하지 않는다', (() => {
    const r = verifyAfterRefill({ before: b, after: { raw: 50, queue: 16, post: 39 }, added: 2 })
    return !r.ok && r.problems.some((p) => p.includes('발행하지 않는다'))
  })())
  check('🔴 Post 가 줄어도 실패다', !verifyAfterRefill({
    before: b, after: { raw: 50, queue: 16, post: 37 }, added: 2 }).ok)
  check('RawContent 증가가 안 맞으면 실패', !verifyAfterRefill({
    before: b, after: { raw: 49, queue: 16, post: 38 }, added: 2 }).ok)
  check('Queue 증가가 안 맞으면 실패', !verifyAfterRefill({
    before: b, after: { raw: 50, queue: 15, post: 38 }, added: 2 }).ok)
}

console.log('\n⑧ 🔴 원문 컬럼을 만들지 않는다 · 발행 코드가 없다')
{
  // 🔴 주석을 지우고 본다 — 주석에 적힌 금지 패턴이 자기 자신을 잡으면 안 된다
  const codeOf = (p: string): string => readFileSync(p, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const lib = codeOf('src/lib/micro-seed-supply-autofill.ts')
  const runner = codeOf('scripts/micro-seed-supply-autofill.mts')

  for (const [label, re] of [
    ['post.create', /post\.create|Post\.create/],
    ['comment 생성', /comment\.create/i],
    ['ActivityLog 생성', /ActivityLog\.create/i],
    ['persona 배정', /matchedPersonaId|planBatch|planStore/],
    // 🔴 로그에 이름을 적는 것은 호출이 아니다. import 와 호출 형태만 잡는다
    ['publish 호출', /publishOriginalPostTx\s*\(|from\s+'[^']*(?:publish-live|auto-publish)'/],
    ['PUBLISHED 전환', /status:\s*'PUBLISHED'/],
    ['Raw SQL', /\$executeRaw|\$queryRaw/],
    ['LLM', /openai|anthropic|gemini|gpt-/i],
    ['Sheet', /googleapis|sheets\.|spreadsheet/i],
    ['네이버 네트워크', /naver\.com|playwright|chromium/i],
  ] as const) {
    check(`🔴 러너에 ${label} 없음`, !re.test(runner))
  }

  // 🔴 원문 컬럼 — 남의 글 전문을 우리 저장소에 쌓지 않는다 (§4-AF ⑤)
  for (const col of ['bodyHead', 'sourceBody', 'sourceTitle', 'rawComments'] as const) {
    check(`🔴 ${col} 컬럼을 쓰지 않는다`, !new RegExp(`\\b${col}\\b`).test(runner + lib))
  }

  check('🔴 lib 은 순수 함수만이다 — DB·파일·네트워크 없음',
    !/PrismaClient|readFileSync|writeFileSync|fetch\(|await /.test(lib))
  check('러너가 두 스위치를 요구한다',
    /--apply/.test(runner) && /--limit=N/.test(runner))
  check('러너가 보류 파일을 읽는다', /held-candidates\.json/.test(runner))
  check('🔴 보류 파일이 없으면 멈춘다', (() => {
    // `if (missing) { … process.exit(1) }` 블록이 실제로 있는지 본다
    const i = runner.indexOf('if (missing)')
    if (i < 0) return false
    const block = runner.slice(i, runner.indexOf('\n  }', i))
    return /process\.exit\(1\)/.test(block)
  })())
  check('🔴 "없다" 와 "비었다" 를 구분한다',
    /missing:\s*true/.test(runner) && /missing:\s*false/.test(runner))
  check('엔트리포인트 가드가 있다', /isDirectRun/.test(runner))
}

console.log('\n⑨ 🔴 pacing 상수를 건드리지 않았다')
{
  const m = readFileSync('src/lib/original-post-persona-match.ts', 'utf-8')
  // 🔴 **소스 문자열이 아니라 실제 값**을 본다 (2026-09-08).
  //    상수를 `RUNTIME_PROFILE` 에서 파생시키면서 `= 1` 같은 리터럴이 사라졌다.
  //    문자열을 찾던 검사는 "값이 그대로인가" 를 물으려던 것이므로, 값으로 묻는 편이 더 강하다 —
  //    프로필이 바뀌면 문자열은 그대로여도 값이 달라질 수 있다.
  check('POST_CAP_PER_WEEK = 1 그대로', POST_CAP_PER_WEEK === 1)
  check('MIN_DAYS_BETWEEN_POSTS = 5 그대로', MIN_DAYS_BETWEEN_POSTS === 5)
  const pub = readFileSync('src/lib/original-post-publish.ts', 'utf-8')
  check('DAILY_PUBLISH_CAP = 1 그대로', DAILY_PUBLISH_CAP === 1)
  const lib = readFileSync('src/lib/micro-seed-supply-autofill.ts', 'utf-8')
  check('🔴 공급 lib 이 발행 상수를 재정의하지 않는다',
    !/DAILY_PUBLISH_CAP|POST_CAP_PER_WEEK|MIN_DAYS_BETWEEN_POSTS/.test(lib))
}

// ─────────────────────────────────────────────────────────
// [ST] 적재가 읽을 원문 시각 — 🔴 **이 PR 은 아직 DB 에 쓰지 않는다**
//
//   `0026_raw_content_source_times` migration 을 적용한 뒤 별도 PR 에서 잇는다.
//   지금 잇고 migration 을 안 하면 컬럼이 없어 적재 전체가 죽는다.
// ─────────────────────────────────────────────────────────
{
  const POSTED = '2020-12-13T15:00:00.000Z'
  const CAPTURED = '2026-09-17T00:00:00.000Z'

  /**
   * 🔴 (2026-09-30 · source-slot-v1) 옛 `queueSourceTimesOf`(검사만 부르던 죽은 함수)를 지웠다.
   *    같은 계약을 **적재 경로가 실제로 쓰는** `sourceEvidenceOf` 로 잠근다 — 증거는 `gateResults.sourceEvidence` 에 실린다.
   */
  const cand = (o: Record<string, unknown>) => ({ ...ok(), ...o }) as Candidate
  const ev = (o: Record<string, unknown>) => sourceEvidenceOf(cand(o), null) as Record<string, unknown>
  const t = ev({ sourcePostedAt: POSTED, sourceListedAt: CAPTURED, sourceCapturedAt: CAPTURED })
  check('🔴 [ST] 게시 시각을 ISO 로 싣는다', t.postedAt === POSTED)
  check('🔴 [ST] 세 칸이 서로 다른 값을 들 수 있다', t.postedAt !== t.capturedAt)
  const none = ev({ sourcePostedAt: undefined, sourceCapturedAt: CAPTURED })
  check('🔴 [ST] 게시 시각이 없으면 null (모른다)', none.postedAt === null)
  check('🔴 [ST] 🔴 가져온 시각으로 **메우지 않는다** — 옛 이슈가 새 글이 되는 길을 막는다',
    none.postedAt === null && none.capturedAt === CAPTURED)
  const bad = ev({ sourcePostedAt: '2020년 겨울쯤', sourceCapturedAt: CAPTURED })
  check('🔴 [ST] 읽을 수 없는 값은 지금 시각으로 바꾸지 않는다 — 받은 글자 그대로(손상 표시)',
    bad.postedAt === '2020년 겨울쯤')
  check('🔴 [ST] 빈 문자열은 null 이다', ev({ sourcePostedAt: '' }).postedAt === null)
  check('🔴 [ST] 초안 시각은 draftedAt 칸에만 — 게시 시각으로 새지 않는다', (() => {
    const d = ev({ sourcePostedAt: undefined, reviewedAt: '2026-09-18T00:00:00.000Z' })
    return d.draftedAt === '2026-09-18T00:00:00.000Z' && d.postedAt === null
  })())
  check('🔴 [ST] 적재 payload 가 증거를 gateResults 에 싣는다(사람 · 기계 둘 다)', (() => {
    const lib = readFileSync('src/lib/micro-seed-supply-autofill.ts', 'utf-8')
    return (lib.match(/\[SOURCE_EVIDENCE_KEY\]: sourceEvidenceOf\(/g) ?? []).length >= 2 && SOURCE_EVIDENCE_KEY === 'sourceEvidence'
  })())

  // 🔴 이번 PR 의 **정지선** — 적재가 아직 이 값을 쓰지 않는다
  {
    const runner = readFileSync('scripts/micro-seed-supply-autofill.mts', 'utf-8')
    const create = runner.slice(runner.indexOf('microSeedRawContent.create'))
      .slice(0, runner.slice(runner.indexOf('microSeedRawContent.create')).indexOf('select:'))
    check('🔴 [ST] 적재가 아직 sourcePostedAt 을 쓰지 않는다 (migration 미적용)',
      !create.includes('sourcePostedAt'))
    check('🔴 [ST] 기존 sourceCapturedAt 적재는 그대로다', create.includes('sourceCapturedAt:'))
  }

  /**
   * ── 🔴 **DB 변경 없이 배포 가능해야 한다** (2026-09-17 보정) ──
   *
   *    앞선 판은 활성 schema 에 컬럼을 올려 두고 migration 을 적용하지 않았다.
   *    Prisma 의 `create()` 는 `select` 를 주지 않으면 **모든 스칼라 필드를 돌려주므로**
   *    `RETURNING` 에 없는 컬럼이 들어가 그 자리에서 죽는다.
   *    실측: `micro-seed-import-82cook-live.mts` 의 `create()` 두 곳이 `select` 가 없다.
   *    그래서 schema 변경·migration 적용·적재 연결을 **한 작업으로 묶어** 별도 PR 로 뺀다.
   */
  {
    const schema = readFileSync('prisma/schema.prisma', 'utf-8')
    check('🔴 [ST] 활성 schema 에 sourcePostedAt 이 **없다** — DB 변경 없이 배포 가능해야 한다',
      !/sourcePostedAt/.test(schema))
    check('🔴 [ST] 활성 schema 에 sourceListedAt 이 **없다**', !/sourceListedAt/.test(schema))
    check('🔴 [ST] 기존 sourceCapturedAt 은 그대로다',
      /model MicroSeedRawContent[\s\S]*?sourceCapturedAt DateTime\n/.test(schema))
    check('🔴 [ST] 적용 대기 migration 을 prisma/migrations 에 두지 않는다',
      !existsSync('prisma/migrations/0026_raw_content_source_times'))

    // 🔴 초안은 보존한다 — 다음 작업이 그대로 옮겨 쓴다
    const mig = readFileSync(
      'prisma/migrations-draft/0026_raw_content_source_times/migration.sql', 'utf-8')
    check('🔴 [ST] 초안이 두 칸을 더한다', /ADD COLUMN "sourcePostedAt"/.test(mig)
      && /ADD COLUMN "sourceListedAt"/.test(mig))
    check('🔴 [ST] 초안이 기존 행을 가져온 시각으로 채우지 않는다',
      !/UPDATE\s+"MicroSeedRawContent"/i.test(mig))
    check('🔴 [ST] 초안이 기존 컬럼을 바꾸지 않는다', !/ALTER COLUMN|DROP COLUMN/i.test(mig))
    check('🔴 [ST] 초안 디렉터리가 왜 따로인지 적어 둔다',
      readFileSync('prisma/migrations-draft/README.md', 'utf-8').includes('select'))
  }

  /**
   * 🔴 **호환성 근거 — 읽기 질의는 전부 `select` 를 준다.**
   *    이 성질이 깨지면 다음에 컬럼을 더할 때 같은 사고가 난다.
   */
  {
    const files = [
      'scripts/original-post-enqueue.mts',
      'scripts/original-post-decide.mts', 'scripts/original-post-generate.mts',
    ]
    for (const f of files) {
      const src = readFileSync(f, 'utf-8')
      const calls = src.split('microSeedRawContent.find').slice(1)
      check(`🔴 [ST] ${f} 의 읽기 질의가 select 를 준다`,
        calls.every((c) => c.slice(0, 400).includes('select:')))
    }
  }
}

console.log('\n⑳ 🔴 🔴 **의미 검수 경고가 적재까지 온다 — 실제 artifact 파일로 확인한다**')
{
  /**
   * 🔴 **손으로 베낀 fixture 가 아니다.** 운영 러너가 쓴 `.microseed-data/*.artifacts.json`
   *    에서 `review.semantic` 이 실린 장을 찾아, artifact → 요약 → 후보가 나르는 모양 →
   *    적재 payload → `gateResults.holds` 까지 **한 경로로** 확인한다.
   *
   * 🔴 2026-09-22 실측 결함: 후보 `cmucp5zkd…`(P07) 에서 semanticReview 가
   *    `unsupportedAdditions` 2건을 찾았는데 DB 의 `holds` 는 비어 있었다.
   *    적재가 `holds: [], blocks: []` 를 하드코딩했기 때문이다.
   */
  // 🔴 이 블록만의 fixture — 바깥 스코프에 기대지 않는다
  const eEnv: Envelope = {
    provenance: MACHINE_PROFILE.envelopeProvenance,
    ruleVersion: MACHINE_PROFILE.envelopeRuleVersion,
    promptVersion: MACHINE_PROFILE.envelopePromptVersion,
    pipelineVersion: MACHINE_PROFILE.envelopePipelineVersion,
    stageModels: STAGE_MODEL,
    // 🔴 생성기가 적는 값 — 적재기는 자기 코드 상수와 같은지만 본다 (2026-09-27)
    qualityContractDigest: qualityContractDigest(),
  }
  const eC = ok({
    sourceDecision: 'AUTO_ADOPT', sourceInput: 'auto-judge',
    candidateType: 'seedOriginality', originality: CLEAN, leakedTokens: '',
    voiceProvenance: { personaCode: 'P01', comments: 5, bundleDigest: 'bd1', sourceDigest: 'sd1' },
    // 🔴 (quality-v2) 생성기 봉투가 싣는 칸 — 채택 판정이 모호함 없음(빈 배열)으로 낸 후보다
    lifeReview: [],
  })
  const eAj = { ruleVersion: CURRENT_AUTO_JUDGE_RULE_VERSION, promptVersion: CURRENT_AUTO_JUDGE_PROMPT_VERSION,
    model: 'claude-haiku-4.5', inputHash: 'abc123', provenance: 'machine-shadow', topic: 'LIFE', tags: [] }

  const dirs = [join(homedir(), 'Documents/soransoran-runtime/.microseed-data'), '.microseed-data']
  let real: { file: string; review: unknown; n: number } | null = null
  for (const d of dirs) {
    let names: string[] = []
    try { names = readdirSync(d).filter((x) => x.includes('artifacts')) } catch { continue }
    for (const n of names) {
      try {
        const o = JSON.parse(readFileSync(join(d, n), 'utf-8')) as { artifacts?: unknown[] }
        const arr = (Array.isArray(o) ? o : (o.artifacts ?? [])) as Array<Record<string, unknown>>
        for (const a of arr) {
          const sum = semanticSummaryOf(a.review)
          // 🔴 **결함이 하나라도 있는 장**을 찾는다 — 깨끗한 장만 보면 전달을 증명하지 못한다
          if (sum !== null && sum.unsupportedAdditions > 0) {
            real = { file: n, review: a.review, n: sum.unsupportedAdditions }; break
          }
        }
      } catch { /* 깨진 파일은 건너뛴다 */ }
      if (real !== null) break
    }
    if (real !== null) break
  }

  /**
   * 🔴 **CI 에는 `.microseed-data` 가 없다** — 그 파일은 운영 머신의 로컬 산출물이다.
   *    그래서 "파일이 없으면 실패" 로 두면 CI 가 언제나 빨갛다.
   *
   * 🔴 대신 **실제 artifact 에서 그대로 옮겨 온 값**으로 같은 경로를 검증한다.
   *    아래 값은 2026-09-22 22:15 회차 원천 35019068(P07) 의 `review` 다 —
   *    지어낸 모양이 아니라 운영이 실제로 낸 판정이고, 그렇게 적는다.
   *    로컬에서는 위에서 찾은 **실제 파일**이 이 자리를 대신한다.
   */
  const SNAPSHOT_35019068 = {
    deterministic: { pass: true, failures: [] },
    semantic: {
      issues: [], unknownIssues: [], droppedFromSource: [],
      unsupportedAdditions: [
        { evidence: '어디서 글을 읽다 보니까 …', why: "원문에는 '아들 낳으면 왜 안쓰럽게 보는지' 궁금해하는 주제인데, 초안은 구체적 행동을 추가했다" },
        { evidence: '주변 보면 … 많잖아요.', why: "원문은 '봤거든요'(경험)인데, 초안은 '주변 보면' 으로 바꿨다" },
      ],
      lifeContradictions: [], confidence: 0.75,
    },
    semanticCompletion: { complete: true, reason: null, cause: null },
  }
  const src = real ?? { file: '(스냅샷 — 실제 22:15 회차 값)', review: SNAPSHOT_35019068, n: 2 }
  check('🔴 결함이 실린 판정을 근거로 쓴다 (로컬=실제 파일 · CI=실제 값 스냅샷)',
    semanticSummaryOf(src.review) !== null)
  {
    const sum = semanticSummaryOf(src.review)!
    check('🔴 ① 그 판정에서 결함을 읽는다', sum.unsupportedAdditions === src.n && sum.unsupportedAdditions > 0)

    // ② 후보 파일이 나르는 모양 (micro-seed-auto-draft 가 싣는 값)
    const carried = { semantic: sum, deterministic: { pass: sum.deterministicPass },
      semanticCompletion: { complete: sum.complete } }
    const sum2 = semanticSummaryOf(carried)
    check('🔴 ② 후보 파일을 거쳐도 값이 보존된다 — 수로 실어도 같다',
      JSON.stringify(sum) === JSON.stringify(sum2))

    // ③ 적재 payload — **실제 `buildQueuePayload`** 를 부른다
    const pl = buildQueuePayload({ envelope: eEnv, candidate: eC, autoJudge: eAj, review: carried, now: NOW })
    const g = (pl?.gateResults ?? {}) as Record<string, unknown>
    const holds = Array.isArray(g.holds) ? (g.holds as unknown[]).map(String) : []
    check('🔴 🔴 **③ 적재가 경고를 `holds` 에 싣는다 — 하드코딩된 빈 배열이 아니다**',
      holds.some((h) => h.startsWith('SEMANTIC_UNSUPPORTED_ADDITION')))
    check('🔴 🔴 **③ `blocks` 는 비어 있다 — 후보 생성은 계속된다**',
      Array.isArray(g.blocks) && (g.blocks as unknown[]).length === 0)
    check('🔴 ③ 요약도 함께 실린다', g.semanticReview != null)
    check('🔴 🔴 **원문·근거 문장을 DB 로 복제하지 않는다 — 수와 완전성 6칸뿐이다**', (() => {
      const j = JSON.stringify(g.semanticReview)
      return !j.includes('evidence') && !j.includes('why')
        && Object.keys(g.semanticReview as object).length === 6
    })())
  }

  // ④ 깨끗한 후보는 경고가 없다 — 불필요하게 막지 않는다
  const cleanRev = { semantic: { unsupportedAdditions: [], lifeContradictions: [], droppedFromSource: [], confidence: 0.95 },
    deterministic: { pass: true }, semanticCompletion: { complete: true } }
  const cleanPl = buildQueuePayload({ envelope: eEnv, candidate: eC, autoJudge: eAj, review: cleanRev, now: NOW })
  const cg = (cleanPl?.gateResults ?? {}) as Record<string, unknown>
  check('🔴 🔴 **④ 깨끗한 후보는 `holds` 가 비어 있다**',
    Array.isArray(cg.holds) && (cg.holds as unknown[]).length === 0)

  // ④-b (quality-v2) 생활 일관성 판정을 싣지 않은 후보는 경고다 — 모호함 없음으로 읽지 않는다
  const noLife = { ...eC }
  delete noLife.lifeReview
  const nlPl = buildQueuePayload({ envelope: eEnv, candidate: noLife, autoJudge: eAj, review: cleanRev, now: NOW })
  const nlg = (nlPl?.gateResults ?? {}) as Record<string, unknown>
  check('🔴 🔴 **④-b lifeReview 칸이 없으면 `DRAFT_LIFE_REVIEW:unread` 경고 (통과 아님)**',
    Array.isArray(nlg.holds) && (nlg.holds as string[]).includes('DRAFT_LIFE_REVIEW:unread'))
  const amPl = buildQueuePayload({ envelope: eEnv, candidate: { ...eC, lifeReview: ['unsupportedHealthClaim'] }, autoJudge: eAj, review: cleanRev, now: NOW })
  const amg = (amPl?.gateResults ?? {}) as Record<string, unknown>
  check('🟢 🟢 **④-c Content Core advisory는 기록되지만 holds·blocks 0 · 자동 READY 적격**',
    Array.isArray(amg.holds) && (amg.holds as unknown[]).length === 0
    && Array.isArray(amg.blocks) && (amg.blocks as unknown[]).length === 0
    && Array.isArray(amg[DRAFT_LIFE_ADVISORIES_KEY])
    && JSON.stringify(amg[DRAFT_LIFE_ADVISORIES_KEY]) === JSON.stringify(['unsupportedHealthClaim'])
    && autoReadyPriority({ candidate: { ...eC, lifeReview: ['unsupportedHealthClaim'] }, payload: amPl }).priority)
  const leakedBlock = buildQueuePayload({ envelope: eEnv, candidate: { ...eC, lifeReview: ['truncatedSourceCompletion'] }, autoJudge: eAj, review: cleanRev, now: NOW })
  const leakedGate = (leakedBlock?.gateResults ?? {}) as Record<string, unknown>
  check('🔴 차단 분류가 lifeReview로 새면 unread fail-closed',
    Array.isArray(leakedGate.holds) && JSON.stringify(leakedGate.holds) === JSON.stringify([DRAFT_LIFE_REVIEW_UNREAD])
    && !autoReadyPriority({ candidate: { ...eC, lifeReview: ['truncatedSourceCompletion'] }, payload: leakedBlock }).priority)

  // ⑤ 판정 기록이 없으면 경고다 — 재지 못한 것을 "이상 없음" 으로 읽지 않는다
  const nonePl = buildQueuePayload({ envelope: eEnv, candidate: eC, autoJudge: eAj, now: NOW })
  const ng = (nonePl?.gateResults ?? {}) as Record<string, unknown>
  check('🔴 🔴 **⑤ 판정 기록이 없으면 경고가 남는다**',
    Array.isArray(ng.holds) && (ng.holds as string[]).includes('SEMANTIC_REVIEW_INCOMPLETE'))
  check('🔴 ⑤ 그때도 `blocks` 는 비어 있다 — 후보 생성은 멈추지 않는다',
    Array.isArray(ng.blocks) && (ng.blocks as unknown[]).length === 0)

  // ⑥ 운영 2026-10-20 22:15 반례 — 부적격 둘 뒤의 깨끗한 후보가 --up-to=1 자리를 가져야 한다.
  const blockedA = { ...eC, sourceArticleId: 'blocked-a', title: '백내장 진단 이야기', lifeReview: null }
  const blockedB = { ...eC, sourceArticleId: 'blocked-b', title: '시어머니 안마의자 이야기', lifeReview: null }
  const clean = { ...eC, sourceArticleId: 'clean-c', title: '연애박사 OST 이야기', lifeReview: [] }
  const candidates = [blockedA, blockedB, clean]
  const priority = candidates.filter((candidate) => autoReadyPriority({
    candidate,
    payload: buildQueuePayload({ envelope: eEnv, candidate, autoJudge: eAj, review: cleanRev, now: NOW }),
  }).priority)
  const deferred = candidates.filter((candidate) => !priority.includes(candidate))
  const ordered = [...priority, ...deferred]
  const one = judgeApply({ targets: ordered, apply: true, limit: null, upTo: 1 })
  check('🔴 🔴 **⑥ 자동 부적격 2건은 JIT 자리를 먹지 않고 깨끗한 1건이 --up-to=1에 선택된다**',
    priority.length === 1 && priority[0]?.sourceArticleId === 'clean-c'
    && one.ok && one.take[0]?.sourceArticleId === 'clean-c')
  check('🔴 기존 경고 후보는 제거하지 않고 후순위로 보존한다',
    ordered.length === 3 && ordered[1]?.sourceArticleId === 'blocked-a' && ordered[2]?.sourceArticleId === 'blocked-b')
  const blockedVerdict = autoReadyPriority({
    candidate: blockedA,
    payload: buildQueuePayload({ envelope: eEnv, candidate: blockedA, autoJudge: eAj, review: cleanRev, now: NOW }),
  })
  check('🔴 자동 READY 정본의 실제 차단 사유를 보존한다',
    !blockedVerdict.priority
    && blockedVerdict.verdict?.reasons.some((r) => r.includes(DRAFT_LIFE_REVIEW_UNREAD)) === true)

  /**
   * ⑦ 적재 순서 = 원천 순위 정본(2026-11-28 밤 5-a) — 옛 정렬(원문 번호순)은 시각을 보지 않아, 번호가 작은
   *    이월 후보가 앞에 서면 더 최근 후보가 `--up-to` 에 잘렸다.
   *    🔴 (2026-12-12 A · 고르는 한 줄) 순서 열쇠에 수집 시각은 없다 — `timed()` 는 게시 = 수집 − 1h 로 둔다.
   *    🔴 후보 행은 생성 봉투(`candidate-envelope`)가 실제로 적는 칸만 쓴다 — 원문 세 시각은 ISO 문자열 · 모르면 빈 문자열,
   *       사람 후보(`publish-candidates`)는 세 칸이 아예 없다(`ok()`).
   */
  const HUMAN = new WeakSet<object>()
  const timed = (id: string, capturedAt: string, o: Partial<Candidate> = {}): Candidate => ({
    ...eC, sourceArticleId: id, title: `이야기 ${id}`, lifeReview: [],
    sourcePostedAt: capturedAt === '' ? '' : new Date(Date.parse(capturedAt) - 3_600_000).toISOString(),
    sourceListedAt: capturedAt, sourceCapturedAt: capturedAt, ...o,
  })
  const human = (id: string): Candidate => { const c = ok({ sourceArticleId: id, title: `사람 ${id}` }); HUMAN.add(c); return c }
  const sv = (v: unknown): string => (typeof v === 'string' ? v : '')
  const idsOf = (xs: readonly Candidate[]): string => xs.map((c) => sv(c.sourceArticleId)).join(',')
  /** 목록 관측이 없는 회차 — 반응 자리가 전부 모름(0.5)이라 게시 최신 순이다. 자리가 있는 순서는 ⑥ 이 본다 */
  const orderOf = (rows: readonly Candidate[]): Candidate[] => fillOrderOf(rows, () => null)
  /** 러너 ③-b · ④ 그대로 — 정본 순서 → 자동 READY 우선 / 후순위 → `--up-to` 컷 */
  const planFill = (rows: readonly Candidate[], upTo: number): { targets: Candidate[]; take: readonly Candidate[]; cut: Candidate[] } => {
    const pri: Candidate[] = []
    const def: Candidate[] = []
    for (const c of orderOf(rows)) {
      const payload = buildQueuePayload({
        envelope: HUMAN.has(c) ? {} : eEnv, candidate: c, autoJudge: HUMAN.has(c) ? {} : eAj, review: cleanRev, now: NOW,
      })
      if (autoReadyPriority({ candidate: c, payload }).priority) pri.push(c)
      else def.push(c)
    }
    const targets = [...pri, ...def]
    const g = judgeApply({ targets, apply: true, limit: null, upTo })
    const take = g.ok ? g.take : []
    return { targets, take, cut: targets.filter((c) => !take.includes(c)) }
  }

  // ① 늦게 게시된 후보가 먼저 — 원문 번호가 커도 작아도
  const a1 = timed('35000001', '2026-11-27T10:00:00.000Z')
  const b1 = timed('34000001', '2026-11-27T12:00:00.000Z')
  const c1 = timed('36000001', '2026-11-27T14:00:00.000Z')
  check('🔴 ⑦-① 늦게 게시된 후보가 먼저 선다 — 번호가 더 작아도(34…) · 더 커도(36…)',
    idsOf(orderOf([a1, b1, c1])) === '36000001,34000001,35000001'
    && idsOf(orderOf([c1, a1, b1])) === '36000001,34000001,35000001')

  // ② --up-to 컷 — 이월(앞 회차 · 먼저 게시 · 작은 번호) 3건 + 이번 회차 새 후보 2건, 자리 2
  const carry = [timed('35010001', '2026-11-27T09:10:00.000Z'), timed('35010002', '2026-11-27T09:12:00.000Z'),
    timed('35010003', '2026-11-27T09:15:00.000Z')]
  const fresh = [timed('35020001', '2026-11-27T13:30:00.000Z'), timed('35020002', '2026-11-27T13:32:00.000Z')]
  const cutPlan = planFill([...carry, ...fresh], 2)
  check('🔴 ⑦-② `--up-to=2` 은 새로 게시된 2건을 싣고 먼저 게시된 이월 3건이 잘린다',
    idsOf(cutPlan.take) === '35020002,35020001' && idsOf(cutPlan.cut) === '35010003,35010002,35010001')

  // ③ 게시 시각을 모르면 언제나 뒤 — 빈 문자열(생성 봉투의 "모른다") · 깨진 값 · 칸 없음(사람 후보)
  //    🔴 (2026-12-12 A) 깨진 값은 게시 칸에 둔다 — 순서 열쇠가 게시 시각이라 수집 칸만 깨면 아는 후보다
  const blank = timed('30000001', '')
  const broken = timed('30000002', '2026-11-27T23:00:00.000Z', { sourcePostedAt: '2026-11-27 22:00' })
  const noKey = human('30000003')
  const known = timed('39000001', '2026-11-26T01:00:00.000Z')
  const unk = orderOf([blank, noKey, broken, known])
  check('🔴 ⑦-③ 게시 시각을 아는 후보(하루 넘게 오래됐어도)가 먼저 · 모르는 셋은 뒤 · 그 셋도 열쇠로 결정적',
    idsOf(unk) === '39000001,30000001,30000002,30000003'
    && idsOf(orderOf([broken, known, noKey, blank])) === idsOf(unk))

  // ④ 게시 시각이 같으면(같은 분에 올라온 글) 파일 순서와 무관하게 같은 순서
  const T = '2026-11-27T11:00:00.000Z'
  const same = [timed('20000009', T), timed('20000001', T), timed('20000005', T, { sourceSite: 'navercafe:wgang' }),
    timed('20000001', T, { title: '이야기 20000001 둘째' })]
  const perms = (xs: readonly Candidate[]): Candidate[][] => xs.length <= 1 ? [[...xs]]
    : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]))
  const orders = new Set(perms(same).map((p) => orderOf(p).map((c) => `${sv(c.sourceSite)}/${sv(c.sourceArticleId)}/${sv(c.title)}`).join('|')))
  check('🔴 ⑦-④ 게시 시각이 같으면 24가지 파일 순서가 전부 같은 결과 — 사이트 · 원문 id · 제목 코드 포인트 순',
    orders.size === 1 && [...orders][0] === [
      'navercafe:remonterrace/20000001/이야기 20000001', 'navercafe:remonterrace/20000001/이야기 20000001 둘째',
      'navercafe:remonterrace/20000009/이야기 20000009', 'navercafe:wgang/20000005/이야기 20000005',
    ].join('|'))

  // ⑤ 「자동 READY 우선」 나눔은 그대로 — 각 묶음 안에서만 게시 시각 최신 먼저
  const priOld = timed('35030001', '2026-11-27T08:00:00.000Z')
  const priNew = timed('35030002', '2026-11-27T12:00:00.000Z')
  const defNew = timed('35030003', '2026-11-27T15:00:00.000Z', { lifeReview: null })
  const defOld = timed('35030004', '2026-11-27T09:00:00.000Z', { lifeReview: null })
  const hum = human('35030005')
  const split = planFill([hum, defOld, priOld, defNew, priNew], 1)
  check('🔴 ⑦-⑤ 자동 READY 우선 묶음이 앞(더 늦게 게시된 후순위보다도) · 묶음 안은 최신 먼저 · 사람 후보는 맨 뒤 · 컷은 앞에서',
    idsOf(split.targets) === '35030002,35030001,35030003,35030004,35030005' && idsOf(split.take) === '35030002')
  // ⑥ 반응 자리가 게시 최신보다 앞이다(2026-12-29) — 재료는 큐 행이 싣는 것과 같은 목록 관측이다
  const matOf = (comments: number | null, postedAt: string): EvidenceMaterial => ({
    response: null, observations: [], sourceStats: comments === null ? null : {
      basis: 'list-artifacts', method: SOURCE_STATS_METHOD, sourceKey: 'navercafe:remonterrace', bucket: '<3h', n: 9,
      commentsPct: comments, viewsPct: 0.1, windowFrom: new Date(Date.parse(postedAt) - 72 * 3_600_000).toISOString(), windowTo: postedAt,
    },
  })
  const hotOld = timed('35040001', '2026-11-27T10:00:00.000Z')
  const coldNew = timed('35040002', '2026-11-27T12:00:00.000Z')
  const unseen = timed('35040003', '2026-11-27T11:00:00.000Z')
  const pct: Readonly<Record<string, number | null>> = { '35040001': 0.95, '35040002': 0.2, '35040003': null }
  const byReaction = (xs: readonly Candidate[]): string =>
    idsOf(fillOrderOf(xs, (c) => matOf(pct[sv(c.sourceArticleId)] ?? null, sv(c.sourceCapturedAt))))
  check('🔴 ⑦-⑥ 먼저 게시됐어도 반응 자리가 큰 후보가 먼저 · 관측이 없으면 0.5 라 그 사이 · 재료가 없으면 전부 게시 최신',
    byReaction([coldNew, unseen, hotOld]) === '35040001,35040003,35040002'
    && byReaction([hotOld, coldNew, unseen]) === '35040001,35040003,35040002'
    && idsOf(orderOf([hotOld, coldNew, unseen])) === '35040002,35040003,35040001')
  const runnerCode = readFileSync('scripts/micro-seed-supply-autofill.mts', 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '')
  const fillFn = runnerCode.slice(runnerCode.indexOf('export function fillOrderOf('), runnerCode.indexOf('export function autoReadyPriority('))
  check('🔴 ⑦ 배선 — 러너가 파일을 합친 뒤 `fillOrderOf` 로 세우고 그 순서로 선별한다 · 옛 문자열 정렬이 없다',
    /const candidates = fillOrderOf\(fileRows, materialOf\)/.test(runnerCode)
    && runnerCode.indexOf('const candidates = fillOrderOf(fileRows, materialOf)') < runnerCode.indexOf('for (const c of candidates) {')
    && !/candidates\.sort\(/.test(runnerCode)
    && fillFn.includes('sortBySourceRank(') && fillFn.includes('sourceRankSignalOf(')
    && fillFn.includes('sourceEvidenceOf(c, materialOf(c))') && runnerCode.split('evidence: materialOf(c)').length === 2 && !fillFn.includes('localeCompare'))
  check('🔴 ⑦ 배선 — 「자동 READY 우선」 나눔과 컷은 그 순서를 그대로 쓴다',
    /for \(const c of targets\) \{\s*const payload = buildQueuePayload\(/.test(runnerCode)
    && runnerCode.includes('const orderedTargets = [...priorityTargets, ...deferredTargets.map((x) => x.c)]')
    && runnerCode.includes('judgeApply({ targets: orderedTargets, apply: APPLY, limit: LIMIT, upTo: UP_TO })'))
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail\n`)
if (fail > 0) process.exit(1)
