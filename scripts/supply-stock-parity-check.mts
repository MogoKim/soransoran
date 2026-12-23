#!/usr/bin/env tsx
/**
 * 🔴 **공급 capacity 준비 · 재고 분류 · Persona 여력 대기 — 순수 계약** (2026-09-26 · DB 0 · 네트워크 0)
 *
 *   ① 재고 분류(`classifyStock`) — 정본 결과를 칸으로 나누기만 한다. 칸은 겹치지 않고 빠지지 않는다.
 *      자동 도장 대기는 publishable 이 아니고 WIP 에 남는다. 품질 격리와 TTL 은 WIP 가 아니다.
 *      깨진 복구가 있으면 러너는 전체를 멈추므로 발행 가능 0 이다.
 *   ② 공급 계획 눈금 — capacity. 발행 눈금 — release. 새 단계·새 숫자 없음.
 *   ③ Persona 여력 대기 — `noDraft`(초안 실패)가 아니라 `personaCapacityDeferred` 로 적는다.
 *   ④ 소비자 연결 — 공급 러너 · 보충기 · wave-c 가 공용 분류를 실제로 부른다.
 *   ⑤ 옛 품질 계약 기계 초안 — 큐에 남고 · 자동 발행 0 · 지금 계약의 Persona WIP 0 (2026-09-28).
 *      지금 계약 자동 도장 대기 · 발행 가능 · 사람이 검토한 옛 계약 행을 구분한다.
 *
 *   실제 DB 로 부딪혀 보는 반례(공급 9 · 발행 0 / release d1 · capacity d5)는
 *   `supply:stock-parity-db-check`(격리 Postgres)가 맡는다.
 */
import { readFileSync } from 'node:fs'

import {
  classifyStock, STOCK_BUCKETS, STOCK_BUCKET_META,
  type LoadedStock, type PublishPlan, type StockBucket, type RecoveryOwner,
} from './lib/publishable-stock.mjs'
import { upcomingSlots } from './lib/publishable-stock.mjs'
import { resolveScale } from '../src/lib/scale-runtime'
import { PROFILES, RUNTIME_PROFILES, CAPACITY_ENV, RELEASE_ENV, RELEASE_STAGES } from '../src/lib/scale-profile'
import { pickDraft, DRAFT_REASON_LABEL } from '../src/lib/micro-seed-auto-draft'
import type { RejectCode } from '../src/lib/original-post-auto-publish'
import {
  currentQualityContract, readQualityContract, QUALITY_CONTRACT_KEY, QUALITY_CONTRACT_VERSION,
} from '../src/lib/quality-contract'
import { digestOf } from '../src/lib/auto-ready-v2'
import { markedStageEnv } from './lib/stage-decision-fixture'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else {
    fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`)
  }
}
/**
 * 🔴 **프로필은 값으로 비교한다.** CI(Node 20)의 tsx 는 같은 파일을 ESM·CJS 두 인스턴스로 적재할 수 있어
 *    `===` 가 값이 같아도 거짓이 된다(PR #578 첫 CI 실측). 검사의 뜻은 "같은 눈금" 이지 "같은 객체" 가 아니다.
 */
const sameProfile = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|')

type ContractMark = 'current' | 'knownLegacy' | 'otherDigest' | 'otherVersion' | 'none'
/** 🔴 PR #591 에 기대지 않는다 — "지금 계약 ≠ 행의 계약" 을 행 쪽 표식으로 만든다 */
const gateOfMark = (m: ContractMark): Record<string, unknown> => {
  const semanticReview = {
    complete: true, deterministicPass: true, unsupportedAdditions: 0,
    lifeContradictions: 0, droppedFromSource: 0, confidence: 1,
  }
  switch (m) {
    case 'current': return { holds: [], blocks: [], semanticReview, [QUALITY_CONTRACT_KEY]: currentQualityContract() }
    case 'knownLegacy': return { holds: [], blocks: [], semanticReview, [QUALITY_CONTRACT_KEY]: { version: 'quality-v33', digest: digestOf('직전 판') } }
    case 'otherDigest': return { holds: [], blocks: [], semanticReview, [QUALITY_CONTRACT_KEY]: { version: QUALITY_CONTRACT_VERSION, digest: digestOf('옛 게이트 · 옛 검수') } }
    case 'otherVersion': return { holds: [], blocks: [], semanticReview, [QUALITY_CONTRACT_KEY]: { version: 'quality-v0', digest: digestOf('옛 판') } }
    case 'none': return { holds: [], blocks: [], semanticReview }
    default: {
      const never: never = m
      return never
    }
  }
}

/** 🔴 분류가 읽는 칸만 채운 입력 — 판정은 이미 끝난 값이다(정본이 낸 모양 그대로) */
function fixture(o: {
  rejected?: { id: string; code: RejectCode }[]
  targets?: string[]
  held?: { id: string; hold: 'SOURCE_TOO_OLD_AT_SLOT' | 'POSTED_MISSING' | 'EVIDENCE_MISSING' | 'DRIVER_UNKNOWN' }[]
  ready?: string[]
  deferred?: string[]
  exceptions?: string[]
  broken?: string[]
  /** 새 배정이 안 된 행 — 정본 `BatchAssignment` 의 `deferredBy` · `blocked` 그대로 */
  unassigned?: { id: string; deferredBy?: string[]; blocked?: { code: string; reasons: { code: string }[] }[] }[]
  /** 기계 글의 말투 — 주지 않으면 사람 profile(말투 없음)이다 */
  voiceOf?: Record<string, string>
  /**
   * 🔴 행에 저장된 품질 계약 표식 — 주지 않으면 **지금 계약**이다(`currentQualityContract()`).
   *    `knownLegacy` 알려진 옛 판 → 나간다 / `none` 표식 없음(계약 이전 행 · 앞판 그대로) · `otherDigest` 지금 판 이름의
   *    다른 digest · `otherVersion` 모르는 판 → 막는다(신뢰 경계 넷 · 승인 #10)
   */
  contractOf?: Record<string, ContractMark>
  /** 자동 READY 예외를 재현할 현재 계약 행 */
  warningIds?: string[]
}): { loaded: LoadedStock; plan: PublishPlan } {
  const rejected = o.rejected ?? []
  const targets = (o.targets ?? []).map((id) => ({ id }))
  const queueCandidates = (o.targets ?? []).map((id) => {
    const v = o.voiceOf?.[id]
    return v === undefined
      ? { queueId: id, voice: null, profile: 'human' }
      : { queueId: id, voice: { personaCode: v, bundleDigest: `bd-${v}`, comments: 3 }, profile: 'machine' }
  })
  /** 🔴 분류가 읽는 저장값 — 정본 로더처럼 `allRows` 에 모든 행이 있다 */
  const warned = new Set(o.warningIds ?? [])
  const allRows = [...rejected.map((r) => r.id), ...targets.map((t) => t.id)]
    .map((id) => {
      const gate = gateOfMark(o.contractOf?.[id] ?? 'current')
      return {
        id, gateVerdict: 'PASS', title: `제목 ${id}`, body: `본문 ${id}`,
        gateResults: warned.has(id) ? { ...gate, holds: ['DRAFT_LIFE_REVIEW:unread'] } : gate,
      }
    })
  const loaded = { queueTotal: rejected.length + targets.length, rejected, targets, queueCandidates, allRows } as unknown as LoadedStock
  const assignOf = new Map((o.unassigned ?? []).map((u) => [u.id, {
    queueId: u.id, assigned: null, deferredBy: u.deferredBy ?? [], blocked: u.blocked ?? [], recoveryProblem: null,
  }]))
  const plan = {
    prepared: { held: (o.held ?? []).map((h) => ({ queueId: h.id, hold: h.hold, reason: '' })) },
    assignmentReady: o.ready ?? [],
    assignOf,
    autoDeferred: (o.deferred ?? []).map((id) => ({ id, codes: ['TOO_SOON'] })),
    autoExceptions: (o.exceptions ?? []).map((id) => ({ id, codes: ['VOICE_MISMATCH(x)'] })),
    brokenRecovery: (o.broken ?? []).map((id) => ({ id, problem: 'x' })),
  } as unknown as PublishPlan
  return { loaded, plan }
}
const wip = (c: ReturnType<typeof classifyStock>, id: string): boolean => c.personaWipIds.includes(id)

console.log('\n══ 공급 capacity · 재고 분류 · 여력 대기 (DB 0 · 네트워크 0 · LLM 0) ══\n')

console.log('① 재고 분류 — 정본 결과를 나누기만 한다 · 칸마다 WIP 여부와 복구 주체')
{
  /** 🔴 마스터 계약 그대로 — 칸 표가 이 값과 다르면 빨갛다 */
  const EXPECT: Record<StockBucket, { wip: boolean; owner: RecoveryOwner }> = {
    publishableNow: { wip: true, owner: 'none' },
    haltedByBrokenRecovery: { wip: true, owner: 'human' },
    autoReadyPending: { wip: true, owner: 'autoReadyGate' },
    qualityQuarantine: { wip: false, owner: 'none' },
    autoReadyClosed: { wip: true, owner: 'autoReadyGate' },
    autoReadyStale: { wip: false, owner: 'none' },
    assignmentDeferred: { wip: true, owner: 'time' },
    // 🔴 (2026-09-30) 원천 가치 없음 · 증거 모름 — 사람이 살리는 칸이 아니다(owner none · 트랜잭션이 EXPIRED)
    releaseIneligible: { wip: false, owner: 'none' },
    releaseUnknown: { wip: false, owner: 'none' },
    recoveryBroken: { wip: false, owner: 'human' },
    assignmentException: { wip: false, owner: 'human' },
    // 🔴 옛 품질 계약 기계 초안 — WIP 아님 · 운영자 구제 없음
    qualityContractMismatch: { wip: false, owner: 'none' },
    profileMismatch: { wip: false, owner: 'none' },
    gateBlocked: { wip: false, owner: 'none' },
  }
  check('🔴 칸 표 = 계약 (WIP 여부 · 복구 주체)', STOCK_BUCKETS.length === Object.keys(EXPECT).length
    && STOCK_BUCKETS.every((b) => STOCK_BUCKET_META[b].wip === EXPECT[b].wip && STOCK_BUCKET_META[b].owner === EXPECT[b].owner),
    STOCK_BUCKETS.filter((b) => STOCK_BUCKET_META[b].wip !== EXPECT[b]?.wip || STOCK_BUCKET_META[b].owner !== EXPECT[b]?.owner).join(','))

  /** 🔴 운영 반례 모양: 검토 대기 8 · 사람 1(TTL) · legacy 1 · gate 1 */
  const review = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, code: 'HUMAN_REVIEW_REQUIRED' as const }))
  const f = fixture({
    rejected: [...review, { id: 'legacy', code: 'PROFILE' }, { id: 'gate', code: 'GATE' }],
    warningIds: review.slice(4).map((r) => r.id),
    targets: ['ttl'], held: [{ id: 'ttl', hold: 'SOURCE_TOO_OLD_AT_SLOT' }],
  })
  const c = classifyStock(f)
  check('🔴 🔴 **운영 반례 — 발행 가능 0** (앞판 공급 표시 9)', c.counts.publishableNow === 0)
  check('🔴 자동 적격 4건은 autoReadyPending — 다음 도장 회차까지 WIP',
    c.counts.autoReadyPending === 4 && review.slice(0, 4).every((r) => wip(c, r.id)))
  check('🔴 자동 예외 4건은 qualityQuarantine — 발행 0 · WIP 0',
    c.counts.qualityQuarantine === 4 && review.slice(4).every((r) => !wip(c, r.id)))
  check('🔴 슬롯에서 게시 뒤 N 초과는 releaseIneligible — 발행 재고가 아니다', same(c.ids.releaseIneligible, ['ttl']) && !c.ids.publishableNow.includes('ttl'))
  check('🔴 🔴 **원천 가치 없는 행은 WIP 를 점유하지 않는다**', !wip(c, 'ttl'))
  // 🔴 (2026-12-12 A) 나이 초과는 게시 뒤 N 하나만 원천 가치 없음 칸이다 — "모름" 칸으로 보내면 다음 칸 해제 · 진단이 사유를 잃는다
  const old6 = classifyStock(fixture({ targets: ['old6'], held: [{ id: 'old6', hold: 'SOURCE_TOO_OLD_AT_SLOT' }] }))
  check('🔴 🔴 **게시 뒤 N(SOURCE_TOO_OLD_AT_SLOT) 하나만 있는 재고 → releaseIneligible · releaseUnknown 0 · WIP 아님**',
    same(old6.ids.releaseIneligible, ['old6']) && old6.counts.releaseUnknown === 0 && !wip(old6, 'old6'))
  // 그 밖의 판정 제외(동력 모름 등)는 나이가 아니다 — releaseUnknown
  const drv = classifyStock(fixture({ targets: ['drv'], held: [{ id: 'drv', hold: 'DRIVER_UNKNOWN' }] }))
  check('🔴 나이가 아닌 제외(DRIVER_UNKNOWN)는 releaseUnknown — releaseIneligible 로 세지 않는다',
    same(drv.ids.releaseUnknown, ['drv']) && drv.counts.releaseIneligible === 0, JSON.stringify(drv.counts))
  check('legacy → profileMismatch · gate → gateBlocked', same(c.ids.profileMismatch, ['legacy']) && same(c.ids.gateBlocked, ['gate']))
  check('🔴 legacy · gate 탈락은 WIP 가 아니다', !wip(c, 'legacy') && !wip(c, 'gate'))
  const total = STOCK_BUCKETS.reduce((n, b) => n + c.counts[b], 0)
  check('🔴 칸의 합 = 대기열 전체', total === c.queueTotal && total === 11)

  const g = classifyStock(fixture({
    targets: ['ok', 'age', 'stale', 'pinT', 'pinX', 'seat', 'weekly', 'life'],
    held: [{ id: 'age', hold: 'POSTED_MISSING' }, { id: 'stale', hold: 'EVIDENCE_MISSING' }],
    ready: ['ok'], deferred: ['pinT'], exceptions: ['pinX'],
    unassigned: [
      { id: 'seat', deferredBy: ['P03'] },
      { id: 'weekly', blocked: [{ code: 'P01', reasons: [{ code: 'WEEKLY_CAP' }] }, { code: 'P02', reasons: [{ code: 'LIFE_HISTORY' }] }] },
      { id: 'life', blocked: [{ code: 'P01', reasons: [{ code: 'LIFE_HISTORY' }, { code: 'TOO_SOON' }] }] },
    ],
  }))
  check('배정 성공만 publishableNow · WIP', same(g.ids.publishableNow, ['ok']) && wip(g, 'ok'))
  check('🔴 🔴 **기존 배정 시간성 유예(route defer) → assignmentDeferred · WIP 유지**',
    g.ids.assignmentDeferred.includes('pinT') && wip(g, 'pinT'))
  check('🔴 🔴 **기존 배정 영구 예외(route exception) → WIP 점유 금지**',
    g.ids.assignmentException.includes('pinX') && !wip(g, 'pinX'))
  check('🔴 새 배정 — 자리가 없어 밀림(`deferredBy`) → 유예 · WIP', g.ids.assignmentDeferred.includes('seat') && wip(g, 'seat'))
  check('🔴 새 배정 — 시간성 사유만 가진 Persona 가 있다 → 유예 · WIP', g.ids.assignmentDeferred.includes('weekly') && wip(g, 'weekly'))
  check('🔴 🔴 **새 배정 — 시간이 풀지 않는 사유가 섞인 Persona 뿐 → 예외 · WIP 아님**',
    g.ids.assignmentException.includes('life') && !wip(g, 'life'))
  check('🔴 원천 증거 모름(게시 시각 없음 · 증거 없음) → releaseUnknown · WIP 아님',
    same(g.ids.releaseUnknown, ['age', 'stale']) && !wip(g, 'age') && !wip(g, 'stale'))

  /**
   * 🔴 **마스터 반례 (2026-09-26 3차)** — voice=P03 · 성인 딸 글 · P03 무자녀(NO_CHILDREN) ·
   *    P01·P02 는 자녀가 있지만 주간 상한 + 최소 간격 · deferredBy 없음.
   *    시간이 풀려도 P01·P02 는 남의 말투, P03 은 계속 무자녀 → **예외 · WIP 아님**.
   */
  const cx = classifyStock(fixture({
    targets: ['daughter'], voiceOf: { daughter: 'P03' },
    unassigned: [{ id: 'daughter', blocked: [
      { code: 'P01', reasons: [{ code: 'WEEKLY_CAP' }, { code: 'TOO_SOON' }] },
      { code: 'P02', reasons: [{ code: 'WEEKLY_CAP' }, { code: 'TOO_SOON' }] },
      { code: 'P03', reasons: [{ code: 'NO_CHILDREN' }] },
    ] }],
  }))
  check('🔴 🔴 **남의 말투 Persona 의 시간 코드로 유예를 추정하지 않는다 → 예외 · WIP 아님**',
    same(cx.ids.assignmentException, ['daughter']) && !wip(cx, 'daughter'))
  /** 🔴 같은 글쓴이의 리듬만 막힌 경우 — 유예 · WIP */
  const cy = classifyStock(fixture({
    targets: ['own'], voiceOf: { own: 'P01' },
    unassigned: [{ id: 'own', blocked: [
      { code: 'P01', reasons: [{ code: 'WEEKLY_CAP' }, { code: 'TOO_SOON' }] },
      { code: 'P03', reasons: [{ code: 'NO_CHILDREN' }] },
    ] }],
  }))
  check('🔴 🔴 **글쓴이 본인이 리듬(주간 상한 · 최소 간격)만 막혔다 → 유예 · WIP**',
    same(cy.ids.assignmentDeferred, ['own']) && wip(cy, 'own'))
  const cz = classifyStock(fixture({
    targets: ['mix'], voiceOf: { mix: 'P01' },
    unassigned: [{ id: 'mix', blocked: [{ code: 'P01', reasons: [{ code: 'WEEKLY_CAP' }, { code: 'NO_CHILDREN' }] }] }],
  }))
  check('🔴 글쓴이 본인에게 비시간성 사유가 섞였다 → 예외', same(cz.ids.assignmentException, ['mix']))

  const h = classifyStock(fixture({ targets: ['a', 'b'], ready: ['a'], broken: ['b'] }))
  check('🔴 깨진 복구가 있으면 러너가 멈춘다 → 발행 가능 0', h.counts.publishableNow === 0)
  check('🔴 🔴 **깨진 복구 행은 WIP 를 점유하지 않는다**', same(h.ids.recoveryBroken, ['b']) && !wip(h, 'b'))
  check('🔴 멈춤에 걸린 정상 행은 WIP 에 남는다 (그 행 탓이 아니다)', same(h.ids.haltedByBrokenRecovery, ['a']) && wip(h, 'a'))

  const auto = classifyStock(fixture({
    rejected: [{ id: 'c', code: 'AUTO_READY_CLOSED' }, { id: 's', code: 'AUTO_READY_STALE' }, { id: 't', code: 'TITLE_COPIES_SOURCE' }],
  }))
  check('🔴 자동 도장 닫힘 · 낡음은 서로 다른 칸이다',
    same(auto.ids.autoReadyClosed, ['c']) && same(auto.ids.autoReadyStale, ['s'])
    && auto.counts.autoReadyPending === 0 && auto.counts.qualityQuarantine === 0)
  check('🔴 닫힘은 자동 READY 문이 풀어 WIP · 낡은 도장은 자동 격리라 WIP 아님',
    STOCK_BUCKET_META.autoReadyClosed.owner === 'autoReadyGate' && STOCK_BUCKET_META.autoReadyStale.owner === 'none'
    && wip(auto, 'c') && !wip(auto, 's'))
  check('제목 복제는 gateBlocked', same(auto.ids.gateBlocked, ['t']))
}

console.log('\n② 🔴 가까운 수요 지평 — 지금 창 끝까지의 실제 catch-up 기회 + 다음 창 첫 자리 1칸 (2026-11-25 밤 4)')
{
  const at = (hm: string): Date => new Date(`2026-10-12T${hm}:00+09:00`)
  const tomorrowFirst = (p: (typeof PROFILES)[keyof typeof PROFILES]): string =>
    new Date(`2026-10-13T${String(p.slots[0]!.hour).padStart(2, '0')}:${String(p.slots[0]!.minute).padStart(2, '0')}:00+09:00`).toISOString()
  const hms = (xs: readonly Date[]): string => xs.map((d) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(5, 16)).join(',')
  // 반례④ d5 공개 · d10 준비 — 07:00(06:30 바퀴 · 창 끝 08:40) 지금 창의 d5 08:10 + 다음 창 첫 자리 10:50 = 2
  //   (옛 하루 끝 지평: 오늘 5 + 내일 첫 1 = 6 · 그 전: 오늘 5 + 내일 d10 10 = 15) — 내일 d10 을 끌어오지 않는다
  const morning = upcomingSlots({ now: at('07:00'), publishedToday: 0, release: PROFILES.d5 })
  check('🔴 🔴 반례④ d5 공개 · d10 준비 07:00 — 지평 2(지금 창 08:10 + 다음 창 첫 자리 10:50) · 내일 칸을 끌어오지 않는다',
    hms(morning) === hms([at('08:10'), at('10:50')]), hms(morning))
  const afternoon = upcomingSlots({ now: at('14:00'), publishedToday: 3, release: PROFILES.d5 })
  check('반례④ 14:00 · 3편 낸 뒤(13:20 바퀴 · 창 끝 15:40) — 지금 창에 남은 자리 0 + 다음 창 첫 자리 16:10 = 1 · 옛 3',
    hms(afternoon) === hms([at('16:10')]), hms(afternoon))
  // 목표를 다 채웠으면 다음 첫 기회 하나만
  const night = upcomingSlots({ now: at('21:15'), publishedToday: 5, release: PROFILES.d5 })
  check('🔴 🔴 반례⑤ 오늘 d5 슬롯 끝(21:15 · 5편) — 지평 1(다음 첫 기회만) · 옛 10',
    night.length === 1 && night[0]!.toISOString() === tomorrowFirst(PROFILES.d5), `${night.length}`)
  const shortDay = upcomingSlots({ now: at('21:15'), publishedToday: 2, release: PROFILES.d5 })
  check('🔴 반례③ 21:15 · 2/5 — 발행기와 같은 catch-up 3회(21:15 틱부터 5분마다) + 다음 첫 기회 = 지평 4',
    shortDay.length === 4
    && shortDay.slice(0, 3).map((d) => d.toISOString()).join(',') === ['21:15', '21:20', '21:25']
      .map((hm) => at(hm).toISOString()).join(','), `${shortDay.map((d) => d.toISOString()).join(',')}`)
  // 🔴 (2026-11-23) 운영 창은 하루 전체 — 22:00 뒤에도 catch-up 이 마지막 틱(23:55)까지 이어진다
  const evening = upcomingSlots({ now: at('21:58'), publishedToday: 3, release: PROFILES.d5 })
  check('🔴 22시 직전(21:58) 3/5 — 창이 이어지므로 22:00 · 22:05 두 건을 회수 기회로 센다 + 다음 첫 기회',
    evening.length === 3 && evening.slice(0, 2).map((d) => d.toISOString()).join(',') === ['22:00', '22:05'].map((hm) => at(hm).toISOString()).join(',')
    && evening[2]!.toISOString() === tomorrowFirst(PROFILES.d5), `${evening.map((d) => d.toISOString()).join(',')}`)
  const nearClose = upcomingSlots({ now: at('23:53'), publishedToday: 3, release: PROFILES.d5 })
  check('🔴 운영 창 직전(23:53) 3/5 — 마지막 틱(23:55) 한 건만 회수하고 나머지는 다음 날로 넘긴다',
    nearClose.length === 2 && nearClose[0]!.toISOString() === at('23:55').toISOString()
    && nearClose[1]!.toISOString() === tomorrowFirst(PROFILES.d5), `${nearClose.length}`)
  const afterClose = upcomingSlots({ now: at('23:57'), publishedToday: 3, release: PROFILES.d5 })
  check('🔴 운영 창 뒤(23:57) 부족분은 되살리지 않는다 — 다음 첫 기회만',
    afterClose.length === 1 && afterClose[0]!.toISOString() === tomorrowFirst(PROFILES.d5), `${afterClose.length}`)
  // 반례⑥ 열린 d10 증명일 — 지금 창(11:20 바퀴 · 끝 12:40)의 d10 자리 + 다음 창 첫 자리. 내일 d20 을 끌어오지 않는다
  const proof = upcomingSlots({ now: at('12:00'), publishedToday: 3, release: PROFILES.d10 })
  check('🔴 🔴 반례⑥ 열린 d10 증명일 12:00 · 3편 — 지평 2(지금 창 12:10 + 다음 창 첫 자리 13:30) · 옛 8 · 그 전 27',
    hms(proof) === hms([at('12:10'), at('13:30')]), hms(proof))
  const lib = readFileSync('scripts/lib/publishable-stock.mts', 'utf-8')
  const body = lib.slice(lib.indexOf('export function upcomingSlots'), lib.indexOf('export type PublishPlan'))
  check('🔴 공급 수요가 발행기와 같은 heartbeat · 운영 창 · 회차 상한을 쓴다',
    /HEARTBEAT_INTERVAL_MINUTES/.test(body) && /PUBLISH_WINDOW_END_MINUTE/.test(body) && /PER_RUN_MAX/.test(body)
    && !/todayLeft/.test(body))
  check('🔴 🔴 수요 지평 · JIT 짝짓기 · Persona 여력 cap 에 capacity 눈금이 없다(옛 길 제거)',
    !/capacity/.test(body.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'))
    && /caps: releaseCapsOf\(scale\.releaseProfile\)/.test(body))
  check('🔴 release d1 · capacity d5 정본 읽기는 그대로다(발행 상한 d1 · 다음 증명 d5)', (() => {
    const s15 = resolveScale(markedStageEnv({ [RELEASE_ENV]: 'd1', [CAPACITY_ENV]: 'd5' }))
    return s15.capacityStage === 'd5' && s15.releaseStage === 'd1' && sameProfile(s15.releaseProfile, PROFILES.d1)
      && sameProfile(s15.capacityProfile, RUNTIME_PROFILES.d5)
  })())
  check('모든 release 단계 — 07:00 · 0편 지평 = 지금 창(~08:40) 안 자리 + 다음 창 첫 자리 1 · 마지막 칸은 창 끝 뒤 첫 정규 자리',
    RELEASE_STAGES.every((st) => {
      const h = upcomingSlots({ now: at('07:00'), publishedToday: 0, release: PROFILES[st] })
      const minutes = PROFILES[st].slots.map((s) => s.hour * 60 + s.minute).sort((a, b) => a - b)
      const inWindow = minutes.filter((m) => m >= 7 * 60 && m < 8 * 60 + 40).length
      const first = minutes.find((m) => m >= 8 * 60 + 40)!
      return h.length === inWindow + 1 && h.slice(0, -1).every((d) => d.getTime() < at('08:40').getTime())
        && hms(h.slice(-1)) === hms([at(`${String(Math.floor(first / 60)).padStart(2, '0')}:${String(first % 60).padStart(2, '0')}`)])
    }))
}

console.log('\n②-b 🔴 🔴 판정서 §2.1 반례 표 — D50 자리표 (지금 창 끝 + 다음 창 첫 자리 1칸)')
{
  /** 🔴 D50 자리는 바퀴 표가 계산한다(`cycleSlots(50)`) — 손으로 옮기지 않는다. 오늘 = 11-26 · 내일 = 11-27 */
  const d50 = RUNTIME_PROFILES.d50
  const at = (day: '26' | '27', hm: string): Date => new Date(`2026-11-${day}T${hm}:00+09:00`)
  const hms = (xs: readonly Date[]): string => xs.map((d) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(5, 16)).join(',')
  const before = (hm: string): number => d50.slots.filter((s) => s.hour * 60 + s.minute <= Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))).length
  const row = (hm: string, expect: Date[], label: string): void => {
    // 🔴 그 시각까지 도래한 자리를 다 냈다(제때 나간 날) — 밀린 몫 0
    const h = upcomingSlots({ now: at('26', hm), publishedToday: before(hm), release: d50 })
    check(label, hms(h) === hms(expect), `${hm} → ${hms(h)}`)
  }
  // 🔴 (2026-12-17 리듬 3판 §S1) 14바퀴 · 12-15~17 산출 weight · 창 안에 고르게 — 손계산은 `cycle-schedule-check` 의 D50 자리표와 같다.
  //    22:20 바퀴 몫(5)이 22:45 · 23:05 · 23:25 · 23:40 + 마지막 자리 00:00(그 달력일 앞자리로 감긴다) · 23:50 바퀴 몫(4)이
  //    00:15 · 00:35 · 00:50 · 01:10 · 01:00 바퀴 몫(2)이 01:30 · 01:55(자른 끝 02:10 안) · 04:00 바퀴 몫(1)이 05:35 · 06:30 바퀴 몫(1)이 07:45.
  const hmSet = (xs: readonly string[]): boolean => xs.every((hm) => d50.slots.some((s) => s.hour === Number(hm.slice(0, 2)) && s.minute === Number(hm.slice(3))))
  check('D50 자리표 확인 — 50칸 · 첫 자리 00:00(22:20 바퀴 감김) · 23:50 바퀴 몫 00:15 · 00:35 · 00:50 · 01:10 · 01:00 바퀴 01:30 · 01:55 · 22:20 바퀴 22:45~23:40 · 01:15~01:25 · 02:00~05:30 자리 0',
    d50.slots.length === 50 && hmSet(['00:00', '00:15', '00:35', '00:50', '01:10', '01:30', '01:55', '05:35', '07:45', '22:45', '23:40'])
    && d50.slots.every((s) => { const m = s.hour * 60 + s.minute; return !(m > 70 && m < 90) && !(m > 115 && m < 335) }))
  row('00:05', [at('26', '00:15'), at('26', '00:35'), at('26', '00:50'), at('26', '01:10'), at('26', '01:30')],
    '🔴 🔴 **00:05(23:50 바퀴의 공급 회차 · 바퀴 13 · 끝 01:20) — 00:15 · 00:35 · 00:50 · 01:10 넷 + 다음 창 첫 자리 01:30**')
  row('00:20', [at('26', '00:35'), at('26', '00:50'), at('26', '01:10'), at('26', '01:30')],
    '🔴 🔴 **00:20(바퀴 13 · 끝 01:20) — 지금 창에 남은 00:35 · 00:50 · 01:10 + 다음 창 첫 자리 01:30 · 하루 끝까지가 아니다(검토 R1)**')
  row('01:15', [at('26', '01:30'), at('26', '01:55'), at('26', '05:35')],
    '🔴 🔴 **01:15(바퀴 0 · 끝 04:20) — 01:30 · 01:55 + 다음 창 첫 자리 05:35**')
  row('22:35', [at('26', '22:45'), at('26', '23:05'), at('26', '23:25'), at('26', '23:40'), at('27', '00:00'), at('27', '00:15')],
    '🔴 🔴 **22:35(바퀴 12 · 끝 다음 날 00:10) — 오늘 22:45~23:40 넷 + 내일 00:00(22:20 바퀴의 감긴 자리 · 지금 창 몫) + 다음 창 첫 자리 내일 00:15(창 끝 = 열린 끝)**')
  // 🔴 자정을 넘는 창의 내일 몫 — 23:50 바퀴(끝 다음 날 01:20)의 자리는 전부 내일 00:10~ 이고, 22:20 바퀴의 감긴 자리(내일 00:00)도 그 창 끝 전이다
  row('23:52', [at('27', '00:00'), at('27', '00:15'), at('27', '00:35'), at('27', '00:50'), at('27', '01:10'), at('27', '01:30')],
    '🔴 🔴 **23:52(바퀴 13 · 끝 다음 날 01:20) — 내일 00:00 · 00:15 · 00:35 · 00:50 · 01:10 다섯이 지금 창 몫(자정을 넘는 창) + 다음 창 첫 자리 내일 01:30**')
  row('23:57', [at('27', '00:00'), at('27', '00:15'), at('27', '00:35'), at('27', '00:50'), at('27', '01:10'), at('27', '01:30')],
    '🔴 🔴 **23:57(운영 창 뒤) — 내일 00:00~01:10 다섯 + 01:30**')
  // 🔴 밀린 몫 — 06:55 · 0편: 06:55~07:30 여덟 틱이 밀린 8칸(00:00~05:35)을 받고 07:45 는 제 자리 · 다음 창 첫 자리 09:05
  const backlog = upcomingSlots({ now: at('26', '06:55'), publishedToday: 0, release: d50 })
  const ticks = Array.from({ length: 8 }, (_, k) => new Date(at('26', '06:55').getTime() + k * 5 * 60_000))
  check('🔴 🔴 **밀린 몫은 지금 창의 빈 틱이 받는다 — 06:55~07:30 여덟 틱 + 제 자리 07:45 · 다음 창 첫 자리 09:05**',
    hms(backlog) === hms([...ticks, at('26', '07:45'), at('26', '09:05')]), hms(backlog))
  // 🔴 창 끝 틱은 열린 끝이다 — 고르게 놓으면 06:55 의 밀린 몫이 창 끝(08:40)까지 닿지 않으므로, 창 끝 전에 밀린 몫이 남는 시각으로 잰다.
  //    08:15 · 0편(06:30 바퀴 · 끝 08:40): 밀린 9칸(00:00~07:45)을 08:15~08:35 다섯 틱이 받고 넷은 남는다 — 창 끝 틱(08:40)은
  //    다음 창 몫이라 세지 않는다(08:20 부터는 08:20 바퀴라 창 끝이 10:20 이다)
  const atEnd = upcomingSlots({ now: at('26', '08:15'), publishedToday: 0, release: d50 })
  check('🔴 🔴 **창 끝 틱(08:40)은 열린 끝이라 세지 않는다 — 08:15 · 0편: 08:15~08:35 다섯 틱 + 다음 창 첫 자리 09:05**',
    hms(atEnd) === hms([at('26', '08:15'), at('26', '08:20'), at('26', '08:25'), at('26', '08:30'), at('26', '08:35'), at('26', '09:05')]), hms(atEnd))
  check('🔴 바퀴를 모르는 시각(자정 기준 분이 범위 밖)은 없다 — 하루 모든 5분 시각에서 지평이 비지 않는다(D50)',
    Array.from({ length: 288 }, (_, k) => k * 5).every((m) => upcomingSlots({
      now: new Date(at('26', '00:00').getTime() + m * 60_000), publishedToday: before(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`), release: d50,
    }).length >= 1))
}

console.log('\n③ Persona 여력 대기 — 초안 실패가 아니다')
{
  const j = { sourceArticleId: '453182', decision: 'AUTO_SEED', semanticRisks: [] } as never
  const base = { judgement: j, drafts: [], seenTitles: new Set<string>(), seenBodies: new Set<string>(), sourceUsed: false }
  const deferred = pickDraft({ ...base, personaDeferred: true }, '2026-09-26T03:15:15Z')
  check('🔴 🔴 **화자가 없어 미룬 원천 → personaCapacityDeferred** (앞판: noDraft)',
    deferred.reason === 'personaCapacityDeferred' && deferred.decision === 'AUTO_HOLD' && deferred.draftNo === null)
  check('🔴 초안이 정말 없으면 여전히 noDraft — 둘을 가른다', pickDraft(base, '2026-09-26T03:15:15Z').reason === 'noDraft')
  check('판정 탈락이 먼저다 — 여력 대기가 notAutoSeed 를 덮지 않는다',
    pickDraft({ ...base, judgement: { ...(j as object), decision: 'AUTO_HOLD' } as never, personaDeferred: true }, 'x').reason === 'notAutoSeed')
  check('사람이 읽는 사유가 초안 실패가 아니라고 말한다', DRAFT_REASON_LABEL.personaCapacityDeferred.includes('초안 실패 아님'))

  const src = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf-8')
  // 🔴 (P0-B) 화자 묶음은 원천 열쇠(사이트, id)로 찾는다
  // 🔴 시도 계약이면 전체 후보 풀(`attemptPool.take()`), 옛 계약이면 묶음 — 어느 쪽이든 빈 후보는 호출 전 여력 대기다
  const at = src.indexOf('const slotCodes = attemptPool !== null ? attemptPool.take() : slotOf.get(keyOfJ(j)) ?? []')
  const line = src.slice(at, src.indexOf('\n', src.indexOf('if (slotCodes.length === 0)', at)))
  check('🔴 🔴 **생성 러너가 빈 화자 묶음을 여력 대기로 적는다** (호출 전)',
    at > 0 && /if \(slotCodes\.length === 0\) \{ capacityDeferred \+= 1; holdPick\(\{ personaDeferred: true \}\); continue \}/.test(line),
    line.trim().slice(-120))
  check('holdPick 이 그 표식을 pickDraft 로 넘긴다',
    /personaDeferred: o\.personaDeferred === true/.test(src))
}

console.log('\n④ 소비자 연결 — 공용 분류를 실제로 부른다 · 거짓 문구가 없다')
{
  const proc = readFileSync('scripts/supply-process.mts', 'utf-8')
  const fill = readFileSync('scripts/micro-seed-supply-autofill.mts', 'utf-8')
  const wave = readFileSync('scripts/wave-c-readiness.mts', 'utf-8')
  const FALSE = /러너가 먹을 수 있는 것/
  /** 🔴 주석(앞판 기록)은 빼고 **찍히는 코드**만 본다 */
  const code = (t: string): string => t.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n')
  check('🔴 공급 러너 snapshot 이 공용 분류를 부른다',
    /const view = await loadStockClassification\(prisma, opts\.env, opts\.now\)\s*\n\s*classification = view\.classification/.test(proc))
  check('🔴 🔴 반례⑦ 공급 러너 화자 여력이 공용 분류와 **JIT 수요와 같은 지평**(jitCoverageOf · release)을 쓴다',
    /jitCoverageOf\(\{ loaded, resolved: \{ \.\.\.view\.resolved, scale: opts\.scale \} \}, opts\.now\)/.test(proc)
    && /classification\.personaWipIds/.test(proc)
    && /dailyTarget: seatsByDate\.get\(kstDateString\(at\)\)\?\.seats \?\? 0/.test(proc))
  check('🔴 🔴 반례⑦ 고정 7일 지평 · capacity 공급 눈금이 돌아오지 않았다',
    !/SPEAKER_LOAD_HORIZON_DAYS|supplyPlanningProfile|horizonStart\(/.test(code(proc)))
  check('🔴 공급 러너가 main 의 scale 을 넘긴다', /writeSpeakerLoad\(prisma, runId, scale\)/.test(proc))
  check('🔴 🔴 **공급 러너 main 의 회차 id 가 RUN_AT 에서 나온다** (다시 new Date() 를 만들지 않는다)',
    /const now = RUN_AT\n\s*const runId = runIdOf\(now\)/.test(proc))
  check('🔴 공급 러너 RUN_AT 은 자식과 같은 규칙(runClockFrom)으로 읽는다',
    /export const RUN_CLOCK = runClockFrom\(process\.env\)/.test(proc))
  check('🔴 보충기가 공용 분류로 발행 가능 재고를 잰다',
    /loadStockClassification\(prisma, process\.env, new Date\(\)\)/.test(fill)
    // 🔴 (2026-09-30) 재고 눈금(stockBandOf · 700 LIMITS)은 지웠다 — 적재 상한은 `--up-to` 하나다
    && !/stockBandOf|LIMITS|STOCK_BANDS/.test(code(fill)))
  check('🔴 wave-c 준비도가 publishableNow 로 잰다', /classification\.counts\.publishableNow/.test(wave) && !/readStock\(/.test(wave))
  check('🔴 🔴 **"러너가 먹을 수 있는 것" 이라는 거짓 문구가 없다**', !FALSE.test(code(proc)) && !FALSE.test(code(fill)))
}

console.log('\n⑤ 🔴 판은 기록이다 — 옛 판 기계 초안은 WIP 로 남고 · 믿을 수 없는 표식만 자동 발행 0 (승인 #10)')
{
  /**
   * 🔴 반례 ① — 판을 올린 순간의 큐: 기계 초안 48건(검토 대기) · 표식 넷을 섞는다.
   *    알려진 옛 판 → 자동 경로가 산다(WIP) / 표식 없음 · 지금 판 이름의 다른 digest · 모르는 판 → 불일치 칸(WIP 아님).
   *    🔴 "지금이 아니면 전부 불일치" (앞판) 도 "지금이 아니면 전부 통과" 도 여기서 FAIL 이다.
   */
  const marks: ContractMark[] = ['knownLegacy', 'none', 'otherDigest', 'otherVersion']
  const old = Array.from({ length: 48 }, (_, i) => ({ id: `v1-${i}`, code: 'HUMAN_REVIEW_REQUIRED' as const }))
  const contractOf = Object.fromEntries(old.map((r, i) => [r.id, marks[i % 4]!])) as Record<string, ContractMark>
  const c = classifyStock(fixture({ rejected: old, contractOf }))
  check('🔴 🔴 **#10 — 알려진 옛 판 12건 → autoReadyPending · 칸 없음 · 믿을 수 없는 표식 36건 → qualityContractMismatch**',
    c.counts.autoReadyPending === 12 && c.counts.qualityContractMismatch === 36 && c.counts.qualityQuarantine === 0, JSON.stringify(c.counts))
  check('🔴 🔴 **옛 판 행은 Persona WIP 다 — 판이 올라도 곧 나갈 글이다**', c.personaWipIds.length === 12, String(c.personaWipIds.length))
  check('🔴 자동 발행 가능 0 (도장 전)', c.counts.publishableNow === 0)
  check('🔴 큐에서 빠지지 않는다 — 칸의 합 = 대기열 48', STOCK_BUCKETS.reduce((n, b) => n + c.counts[b], 0) === 48 && c.queueTotal === 48)
  check('fixture 표식은 모양이 온전하다 — 같은 판 · digest 만 다르다(모양 탓이 아니다)',
    readQualityContract(gateOfMark('otherDigest'))?.version === QUALITY_CONTRACT_VERSION
    && readQualityContract(gateOfMark('otherVersion')) !== null && readQualityContract(gateOfMark('knownLegacy')) !== null
    && readQualityContract(gateOfMark('none')) === null)
  check('🔴 표식마다 칸이 정확하다 — 옛 판은 대기, 칸 없음 · 다른 digest · 모르는 판은 불일치',
    old.every((r) => (contractOf[r.id] === 'knownLegacy'
      ? c.ids.autoReadyPending.includes(r.id) : c.ids.qualityContractMismatch.includes(r.id))))

  /** 🔴 반례 ② ③ ④ — 지금 계약 검토 대기 · 발행 가능 · 사람이 검토한 옛 계약 행 */
  const mix = classifyStock(fixture({
    rejected: [
      { id: 'curReview', code: 'HUMAN_REVIEW_REQUIRED' },
      { id: 'curQuarantine', code: 'HUMAN_REVIEW_REQUIRED' },
      { id: 'oldReview', code: 'HUMAN_REVIEW_REQUIRED' },
      { id: 'legacyReview', code: 'HUMAN_REVIEW_REQUIRED' },
      { id: 'oldAuto', code: 'QUALITY_CONTRACT_MISMATCH' },
      { id: 'curClosed', code: 'AUTO_READY_CLOSED' },
    ],
    warningIds: ['curQuarantine'],
    targets: ['curReady', 'humanOld', 'humanOldDeferred'],
    ready: ['curReady', 'humanOld'],
    unassigned: [{ id: 'humanOldDeferred', deferredBy: ['P03'] }],
    contractOf: {
      oldReview: 'otherDigest', legacyReview: 'knownLegacy', oldAuto: 'otherDigest', humanOld: 'otherDigest', humanOldDeferred: 'none',
    },
  }))
  check('🔴 자동 적격 미도장 행은 판과 무관하게 autoReadyPending · WIP (지금 판 · 옛 판)',
    same(mix.ids.autoReadyPending, ['curReview', 'legacyReview']) && wip(mix, 'curReview') && wip(mix, 'legacyReview'))
  check('🔴 경고가 있는 현재 계약 행은 qualityQuarantine · WIP 아님',
    same(mix.ids.qualityQuarantine, ['curQuarantine']) && !wip(mix, 'curQuarantine'))
  check('🔴 🔴 **지금 계약 발행 가능 행은 기존 뜻 그대로** (publishableNow · WIP)',
    mix.ids.publishableNow.includes('curReady') && wip(mix, 'curReady'))
  check('🔴 🔴 **사람이 검토한 옛 계약 행은 제외하지 않는다** — selector 대상이면 배정 규칙이 정한다',
    mix.ids.publishableNow.includes('humanOld') && mix.ids.assignmentDeferred.includes('humanOldDeferred')
    && wip(mix, 'humanOld') && wip(mix, 'humanOldDeferred') && !mix.ids.qualityContractMismatch.includes('humanOld'))
  check('🔴 🔴 **믿을 수 없는 표식의 자동 도장 행(QUALITY_CONTRACT_MISMATCH) → 불일치 칸 · WIP 아님**',
    mix.ids.qualityContractMismatch.includes('oldAuto') && !wip(mix, 'oldAuto'))
  check('🔴 지금 계약 자동 도장 닫힘은 그대로 autoReadyClosed · WIP', same(mix.ids.autoReadyClosed, ['curClosed']) && wip(mix, 'curClosed'))
  check('지금 판 이름의 다른 digest 검토 대기 → 불일치 칸 · WIP 아님', mix.ids.qualityContractMismatch.includes('oldReview') && !wip(mix, 'oldReview'))
  check('🔴 믿을 수 없는 표식 행은 정기 운영자 구제 대상이 아니다 — WIP 0 · owner none',
    STOCK_BUCKET_META.qualityContractMismatch.owner === 'none' && STOCK_BUCKET_META.qualityContractMismatch.wip === false)

  /** 🔴 회귀 ⑨ — 계약 칸이 생겨도 TTL · 배정 · 복구 칸은 그대로다(모든 행이 옛 계약이어도) */
  const allOld = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, 'otherDigest' as const]))
  const r = classifyStock(fixture({
    targets: ['ttl', 'age', 'pinT', 'pinX', 'b', 'a'], held: [{ id: 'ttl', hold: 'SOURCE_TOO_OLD_AT_SLOT' }, { id: 'age', hold: 'POSTED_MISSING' }],
    deferred: ['pinT'], exceptions: ['pinX'], broken: ['b'], ready: ['a'],
    contractOf: allOld(['ttl', 'age', 'pinT', 'pinX', 'b', 'a']),
  }))
  check('🔴 🔴 **원천 판정 · 기존 배정 유예/예외 · 깨진 복구 분류는 계약과 무관하게 그대로** (selector 대상 행)',
    same(r.ids.releaseIneligible, ['ttl']) && same(r.ids.releaseUnknown, ['age']) && same(r.ids.assignmentDeferred, ['pinT'])
    && same(r.ids.assignmentException, ['pinX']) && same(r.ids.recoveryBroken, ['b']) && same(r.ids.haltedByBrokenRecovery, ['a'])
    && r.counts.qualityContractMismatch === 0)
  const g = classifyStock(fixture({
    rejected: [{ id: 'p', code: 'PROFILE' }, { id: 'gt', code: 'GATE' }, { id: 'st', code: 'AUTO_READY_STALE' }],
    contractOf: allOld(['p', 'gt', 'st']),
  }))
  check('🔴 profile · gate · 도장 낡음 칸도 그대로 (계약 칸이 가로채지 않는다)',
    same(g.ids.profileMismatch, ['p']) && same(g.ids.gateBlocked, ['gt']) && same(g.ids.autoReadyStale, ['st']))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
console.log('🔴 DB 0 · 네트워크 0 · LLM 0 · 파일 write 0\n')
if (fail > 0) process.exit(1)
