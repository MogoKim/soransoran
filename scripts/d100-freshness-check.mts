#!/usr/bin/env tsx
/**
 * 🔴 **D100 Batch D1 — 날짜 정밀도 · 품질 동률 신선도 반례 검사** (2026-10-13) — fixture · DB 0 · 네트워크 0 · write 는 임시 디렉터리만
 *
 *   npm run check:d100-freshness
 *
 * 정본: `docs/operations/2026-09-21-d100-goal-canon.md` §2.1(날짜 정밀도) · §2.3(원천 순위 하나).
 *   ① 날짜만 보이는 라벨을 00:00 으로 만들지 않는다 — 수집 행 · 목록 관측 · 증거 기록 모두
 *   ② 자격은 하루 구간의 **어린 끝**(min(그날 끝, 수집 시각))이 N(6h) 안인가로 본다(2026-12-12 A) — 기록 나이는 늙은 끝
 *   ③ 원천 상대 반응 — 정확 시각은 관측 나이 구간 판(기존) · 날짜만 알면 **같은 원천 · 같은 날짜 · 같은 목록 회차** 판
 *      (별도 method). 날짜 · 회차 · 원천 · 정밀도가 다르면 섞지 않는다 · 한 점 표본은 모름
 *   ④ 정확한 게시 시각의 판정 · 스냅샷은 앞판과 **같다**(무작위 대조)
 *   ⑤ 수집 상세 선별: hard exclusion 뒤 **실제 원문 시각 최신 순**(날짜만이면 구간 가운데) — 옛 점수가 신선도를 이기지 않는다(무작위 대조)
 *   ⑥ 레몬테라스 1p 제외 · 2~6p · 회차 상세 jjong 20 + humor 1 · 하루 요청량 · 회차 불변
 *   ⑦ 출처·주제 선호 없음 — quota · 가중치 · 예약석이 없다
 *   ⑧ 배선 — 수집 행 → 얇은 행 → adapt → 공급 러너(`worksetRows`) → 생성 전 판정 · 적재기(`sourceEvidenceOf`)가 같은 구간을 싣는다
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildSourceEvidence, compareReleaseRank, judgeSlotRelease, observationBucketOf, parseEvidence,
  postedLowerBoundOf, postedSpanOf, postedWindowOfKstDay, rankSignalOf, relativePosition, sortBySourceRank, sourceStatsSnapshot,
  ELIGIBILITY_WINDOW_MS, EXPIRING_REASONS, RELEASE_REASONS, SOURCE_STATS_METHOD,
  SOURCE_STATS_METHOD_DAY, SAME_DAY_RUN_BUCKET,
  type ListObservation, type SlotReleaseVerdict, type SourceEvidenceRecord, type SourceStatsSnapshot,
} from '../src/lib/source-slot-release'
import { preGenerationRelease } from '../src/lib/supply-workset'
import { thinRowFromCollected } from '../src/lib/micro-seed-navercafe-thin'
import { toDetailRecord, toRawDetailRecord } from '../src/lib/micro-seed-82cook-thin-adapt'
import { sourceEvidenceOf, type Candidate } from '../src/lib/micro-seed-supply-autofill'
import { buildCollected, parsePostedLabel, postedDayOfLabel } from './lib/micro-seed-navercafe.mjs'
import { planAutoFetch, type AutoFetchInput } from './lib/micro-seed-supply.mjs'
import { ACCOUNT_DAILY_REQUESTS, COLLECT_SOURCES, accountFallbackLaneOf, findSource, laneOf } from '../src/lib/collect-sources'
import { CYCLES } from '../src/lib/cycle-schedule'
import { evidenceMaterialFor, postedOfListRow, readListObservations, type ListObservationIndex } from './lib/source-list-observations.mjs'
import { worksetRows } from './supply-process.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else {
    fail += 1
    console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

const H = 3_600_000
/** 🔴 결정적 난수 — 같은 입력이면 같은 결과다 */
const rng = (seed: number): (() => number) => {
  let x = seed >>> 0
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32 }
}

/** 하루 구간이 있는 기록 — 게시 날짜 `day`(KST) · 수집 `captured` · 목록 `listed` */
const dayEvidence = (day: string, listed: Date, captured: Date, stats: Partial<SourceStatsSnapshot> = {}): SourceEvidenceRecord =>
  buildSourceEvidence({
    postedAt: null, postedWindow: postedWindowOfKstDay(day),
    listedAt: listed.toISOString(), capturedAt: captured.toISOString(),
    sourceSite: 'navercafe:fixture', sourceArticleId: 'd1', dedupKey: 'navercafe:fixture|d1',
    response: { views: 100, comments: 5, listRank: 3, listPage: 2, observedAt: listed.toISOString() },
    observations: [],
    sourceStats: {
      basis: 'list-artifacts', method: SOURCE_STATS_METHOD_DAY, sourceKey: 'navercafe:fixture', bucket: SAME_DAY_RUN_BUCKET, n: 9,
      postedDay: day, observedAt: listed.toISOString(), commentsPct: 0.6, viewsPct: 0.5,
      windowFrom: new Date(captured.getTime() - 72 * H).toISOString(), windowTo: captured.toISOString(), ...stats,
    },
    participationDriver: '검사용',
  })
const judge = (ev: unknown, slotAt: Date, now: Date): SlotReleaseVerdict => judgeSlotRelease({
  evidence: ev, slotAt, now, hardGates: { ok: true, codes: [] }, assignment: 'pending', driver: 'pending', tieBreak: 't',
})

// ─────────────────────────────────────────────────────────
console.log('\n① 날짜만 보이는 라벨을 00:00 으로 만들지 않는다')
// ─────────────────────────────────────────────────────────
{
  const listed = '2026-10-12T22:30:00.000Z' // KST 10-13 07:30
  const now = new Date(listed)
  check('🔴 시각 해석은 null', parsePostedLabel('2026.10.12.', now) === null && parsePostedLabel('10.12.', now) === null)
  check('날짜는 그대로 남는다', postedDayOfLabel('2026.10.12.', now) === '2026-10-12' && postedDayOfLabel('10.12.', now) === '2026-10-12')
  const row = buildCollected('remonterrace', {
    sourceArticleId: '35080001', sourceUrl: 'https://cafe.naver.com/remonterrace/35080001',
    originalTitle: '어제 밤 이야기', sourceCommentCount: 3, sourcePostedLabel: '2026.10.12.',
  }, '', listed, listed)
  check('🔴 수집 행: sourcePostedAt null · sourcePostedDay 날짜', row.sourcePostedAt === null && row.sourcePostedDay === '2026-10-12',
    `${String(row.sourcePostedAt)} · ${String(row.sourcePostedDay)}`)
  const w = postedWindowOfKstDay('2026-10-12')
  check('하루 구간 = KST 00:00 ~ 다음 날 00:00', w !== null && w.from === '2026-10-11T15:00:00.000Z' && w.to === '2026-10-12T15:00:00.000Z')
  check('🔴 달력에 없는 날 · 모양이 다른 값은 구간이 없다',
    postedWindowOfKstDay('2026-02-30') === null && postedWindowOfKstDay('2026.10.12.') === null && postedWindowOfKstDay(null) === null)

  // 목록 관측 — 옛 수집기 줄(라벨 날짜 + 00:00 sourcePostedAt)도 라벨이 정한다
  const legacy = postedOfListRow({
    sourcePostedLabel: '2026.10.12.', sourcePostedAt: '2026-10-11T15:00:00.000Z',
  }, 'navercafe-run', listed)
  check('🔴 옛 줄의 00:00 sourcePostedAt 을 믿지 않는다 — 라벨이 날짜만 말한다',
    legacy.postedAt === null && legacy.postedWindow?.from === '2026-10-11T15:00:00.000Z', JSON.stringify(legacy))
  const fresh = postedOfListRow({ sourcePostedDay: '2026-10-12', sourcePostedAt: null, sourcePostedLabel: '2026.10.12.' }, 'navercafe-run', listed)
  check('지금 줄의 sourcePostedDay → 구간', fresh.postedAt === null && fresh.postedWindow?.to === '2026-10-12T15:00:00.000Z')
  const exact = postedOfListRow({ sourcePostedLabel: '07:12', sourcePostedAt: '2026-10-12T22:12:00.000Z' }, 'navercafe-run', listed)
  check('시각 라벨은 정확한 시각 그대로', exact.postedAt === '2026-10-12T22:12:00.000Z' && exact.postedWindow === null)
  const cook = postedOfListRow({ sourcePostedLabel: '2026.10.12.', sourcePostedAt: '2026-10-11T15:00:00.000Z' }, '82cook-append', listed)
  check('🔴 네이버 회차 모양이 아니면 라벨 규칙을 추측해 쓰지 않는다', cook.postedAt === '2026-10-11T15:00:00.000Z' && cook.postedWindow === null)
}

// ─────────────────────────────────────────────────────────
console.log('\n② 판정은 하루 구간 전체로 — fail-closed')
// ─────────────────────────────────────────────────────────
{
  // 게시 10-12(KST) · 목록 10-13 07:30 KST · 수집 07:31
  const listed = new Date('2026-10-12T22:30:00.000Z')
  const captured = new Date('2026-10-12T22:31:00.000Z')
  const ev = dayEvidence('2026-10-12', listed, captured)
  check('기록 모양 확인 통과', parseEvidence(ev).ok)
  check('🔴 기록에 00:00 시각이 없다', ev.postedAt === null && ev.postedWindow?.from === '2026-10-11T15:00:00.000Z')

  // 🔴 (2026-12-12 A) 어제 날짜 라벨을 오늘 07:30 KST 에 봤다 — 어린 끝 = 그날 끝(오늘 00:00 KST = 10-12T15:00Z) · 이미 7.5h
  const seen = judge(ev, captured, captured)
  check('🔴 🔴 **어제 날짜 라벨을 07:30 에 봤다 → 어린 끝(오늘 00:00)에서 7.5h → SOURCE_TOO_OLD_AT_SLOT** (수집 시각으로 늘리지 않는다)',
    seen.verdict === 'ineligible' && seen.reasons[0] === 'SOURCE_TOO_OLD_AT_SLOT' && seen.expires, `${seen.verdict} ${seen.reasons.join()}`)
  // 같은 라벨을 05:00 KST 회차에 봤다 — 어린 끝은 여전히 그날 끝(수집이 그날 뒤라)
  const dawnCap = new Date('2026-10-12T20:00:00.000Z') // KST 10-13 05:00
  const dawn = dayEvidence('2026-10-12', new Date(dawnCap.getTime() - 60_000), dawnCap)
  const dayEnd = Date.parse('2026-10-12T15:00:00.000Z')
  const inWin = judge(dawn, new Date(dayEnd + 5.99 * H), dawnCap)
  const atWin = judge(dawn, new Date(dayEnd + 6 * H), dawnCap)
  check('🔴 🔴 **경계 — 그날 끝 + 5.99h 슬롯 eligible · + 6h SOURCE_TOO_OLD** (늙은 끝은 이미 29h 전이어도 막지 않는다 · unknown 아님)',
    inWin.verdict === 'eligible' && inWin.reasons.length === 0 && atWin.verdict === 'ineligible' && atWin.reasons[0] === 'SOURCE_TOO_OLD_AT_SLOT',
    `${inWin.verdict} ${inWin.reasons.join()} · ${atWin.verdict} ${atWin.reasons.join()}`)
  check('🔴 rank 나이는 늙은 끝(그날 00:00 기준) — 신선도를 부풀리지 않는다', inWin.rank.ageAtSlotH === 29.99,
    String(inWin.rank.ageAtSlotH))
  check('🔴 구간 걸침 unknown 사유가 없어졌다 — 날짜만 아는 글도 eligible · ineligible 둘 중 하나로 닫힌다',
    !(RELEASE_REASONS as readonly string[]).includes('POSTED_WITHIN_DAY_AT_SLOT') && !(EXPIRING_REASONS as readonly string[]).includes('POSTED_WITHIN_DAY_AT_SLOT'))
  check('정책 값 — N = 6h', ELIGIBILITY_WINDOW_MS === 6 * H)

  // 🔴 어린 끝은 수집 시각에서 닫는다 — 오늘 날짜 라벨을 아침에 봤으면 구간은 [00:00, 수집]
  const todayCap = new Date('2026-10-12T21:00:00.000Z') // KST 10-13 06:00
  const today = dayEvidence('2026-10-13', new Date('2026-10-12T20:59:00.000Z'), todayCap)
  const beforeEdge = judge(today, new Date(todayCap.getTime() + 5.99 * H), todayCap)
  const atEdge = judge(today, new Date(todayCap.getTime() + 6 * H), todayCap)
  check('🔴 🔴 **어린 끝 = min(다음 날 00:00, 수집 시각) — 오늘 라벨: 수집 뒤 5.99h eligible · 6h 만료** (그날 끝 15:00Z 까지 늘리지 않는다)',
    beforeEdge.verdict === 'eligible' && atEdge.verdict === 'ineligible' && atEdge.reasons[0] === 'SOURCE_TOO_OLD_AT_SLOT',
    `${beforeEdge.verdict} ${beforeEdge.reasons.join()} · ${atEdge.verdict} ${atEdge.reasons.join()}`)
  check('🔴 날짜만 — 순서 점은 [00:00, 어린 끝] 가운데',
    beforeEdge.rank.postedAtMs === (Date.parse('2026-10-12T15:00:00.000Z') + todayCap.getTime()) / 2
    && inWin.rank.postedAtMs === (Date.parse('2026-10-11T15:00:00.000Z') + dayEnd) / 2, `${beforeEdge.rank.postedAtMs} · ${inWin.rank.postedAtMs}`)

  // 날짜가 수집보다 뒤 — 올라오기 전에 볼 수 없다
  const after = dayEvidence('2026-10-14', listed, captured)
  check('🔴 구간 시작이 수집보다 늦으면 POSTED_AFTER_CAPTURE', judge(after, new Date('2026-10-14T00:00:00.000Z'), new Date('2026-10-15T00:00:00.000Z')).reasons[0] === 'POSTED_AFTER_CAPTURE')

  // 🔴 구간 시작보다 이른 관측 — 순서 위반
  const before = { ...ev, listedAt: '2026-10-11T14:00:00.000Z', response: { ...ev.response!, observedAt: '2026-10-11T14:00:00.000Z' } }
  const bv = judge(before, new Date('2026-10-13T00:00:00.000Z'), captured)
  check('🔴 그날 00:00 보다 이른 관측은 EVIDENCE_INVALID(before-posted)', bv.reasons[0] === 'EVIDENCE_INVALID' && (bv.issue ?? '').endsWith(':before-posted'),
    `${bv.reasons.join()} ${String(bv.issue)}`)

  // 🔴 이 칸을 모르는 옛 판정기는 null 게시 시각을 모름으로 읽는다(fail-closed) — 칸을 지우면 POSTED_MISSING
  const stripped: Record<string, unknown> = { ...ev }
  delete stripped.postedWindow
  check('🔴 구간을 잃으면 POSTED_MISSING(unknown) — 00:00 으로 되살아나지 않는다', judge(stripped, new Date('2026-10-13T00:00:00.000Z'), captured).reasons[0] === 'POSTED_MISSING')

  // 기록 손상
  const bad = (patch: Record<string, unknown>): string | null => {
    const r = parseEvidence({ ...ev, ...patch })
    return r.ok ? null : r.issue
  }
  check('🔴 구간이 하루가 아니면 손상', bad({ postedWindow: { from: '2026-10-11T15:00:00.000Z', to: '2026-10-12T16:00:00.000Z' } }) === 'postedWindow:corrupt')
  check('🔴 KST 자정에서 시작하지 않으면 손상', bad({ postedWindow: { from: '2026-10-11T16:00:00.000Z', to: '2026-10-12T16:00:00.000Z' } }) === 'postedWindow:corrupt')
  check('🔴 정규 ISO 가 아니면 손상', bad({ postedWindow: { from: '2026-10-12T00:00:00+09:00', to: '2026-10-12T15:00:00.000Z' } }) === 'postedWindow:corrupt')
  check('🔴 정확한 시각과 함께 오면 손상(하나를 조용히 고르지 않는다)', bad({ postedAt: '2026-10-11T15:00:00.000Z' }) === 'postedWindow:with-postedAt')
  check('구간 null 은 칸 없음과 같다', parseEvidence({ ...ev, postedWindow: null, postedAt: '2026-10-12T01:00:00.000Z' }).ok)
  check('하한 helper: 정확 → 그 시각 · 구간 → 00:00 · 손상 → null',
    postedLowerBoundOf({ postedAt: '2026-10-12T01:00:00.000Z' })?.toISOString() === '2026-10-12T01:00:00.000Z'
      && postedLowerBoundOf(ev)?.toISOString() === '2026-10-11T15:00:00.000Z'
      && postedLowerBoundOf({ postedAt: 'x', postedWindow: ev.postedWindow }) === null)
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 원천 상대 반응 — 정확 시각은 관측 나이 구간 판 · 날짜만 알면 같은 날짜 · 같은 회차 판')
// ─────────────────────────────────────────────────────────
{
  const site = 'navercafe:fixture'
  const at = new Date('2026-10-12T23:00:00.000Z')
  const run1 = '2026-10-12T22:30:00.000Z' // KST 10-13 07:30
  const run0 = '2026-10-12T19:30:00.000Z' // KST 10-13 04:30 — 다른 회차
  const w12 = postedWindowOfKstDay('2026-10-12')
  const w11 = postedWindowOfKstDay('2026-10-11')
  const day = (id: string, w: typeof w12, observedAt: string, comments: number, key = site): ListObservation => ({
    sourceKey: key, articleKey: `${key}::${id}`, postedAt: null, postedWindow: w, observedAt, views: comments * 10, comments,
  })
  const exactRow = (id: string, ageH: number, comments: number): ListObservation => ({
    sourceKey: site, articleKey: `${site}::${id}`, postedAt: new Date(Date.parse(run1) - ageH * H).toISOString(),
    observedAt: run1, views: comments * 10, comments,
  })
  const peers = [day('p1', w12, run1, 1), day('p2', w12, run1, 3), day('p3', w12, run1, 9)]
  // 🔴 섞이면 안 되는 줄 — 다른 날짜 · 다른 회차 · 다른 원천 · 정확 시각 · 후보 자신
  const intruders = [
    day('x1', w11, run1, 100), day('x2', w12, run0, 100), day('x3', w12, run1, 100, 'navercafe:other'),
    exactRow('x4', 8, 100), day('cand', w12, run1, 100),
  ]
  const snapOf = (sample: ListObservation[], comments = 5) => sourceStatsSnapshot({
    sourceKey: site, articleKey: `${site}::cand`, postedAt: null, postedWindow: w12, observedAt: run1, comments, views: comments * 10, sample, at,
  })
  const s1 = snapOf([...peers, ...intruders])
  check('🔴 날짜만 아는 후보는 날짜 판(별도 method) · 같은 날짜 · 같은 회차 표본 3', s1?.method === SOURCE_STATS_METHOD_DAY && s1.bucket === SAME_DAY_RUN_BUCKET
    && s1.n === 3 && s1.postedDay === '2026-10-12' && s1.observedAt === run1, JSON.stringify(s1))
  check('🔴 다른 날짜 · 회차 · 원천 · 정확 시각 · 자기 자신이 섞이지 않는다(섞이면 자리가 내려간다)', s1?.commentsPct === 0.6667, String(s1?.commentsPct))
  check('표본 없음 → n 0(모름)', snapOf(intruders)?.n === 0)
  const onePoint = snapOf([day('q1', w12, run1, 4), day('q2', w12, run1, 4)])
  check('🔴 표본이 한 점이면 자리가 없다(백분위 null — 순위 관측값이 없다)', onePoint?.n === 2 && onePoint.commentsPct === null && onePoint.viewsPct === null, JSON.stringify(onePoint))
  // 🔴 늙은 끝이 관측 때 이미 상한 밖 — 견줄 대상이 아니다
  const old = sourceStatsSnapshot({
    sourceKey: site, articleKey: `${site}::cand`, postedAt: null, postedWindow: postedWindowOfKstDay('2026-10-09'), observedAt: run1, comments: 5, views: 50,
    sample: [day('o1', postedWindowOfKstDay('2026-10-09'), run1, 1), day('o2', postedWindowOfKstDay('2026-10-09'), run1, 9)], at,
  })
  check('🔴 그날 00:00 기준 관측 나이가 72h 밖이면 스냅샷 없음', old === null, JSON.stringify(old))

  // 정확 시각 후보 — 기존 판 · 날짜만 아는 줄은 표본이 아니다
  const ex = sourceStatsSnapshot({
    sourceKey: site, articleKey: `${site}::cand`, postedAt: new Date(Date.parse(run1) - 9 * H).toISOString(), observedAt: run1, comments: 5, views: 50,
    sample: [exactRow('e1', 8, 1), exactRow('e2', 10, 9), ...peers, day('z', w12, run1, 2)], at,
  })
  check('🔴 정확 시각 후보는 기존 판 · 같은 관측 나이 구간 정확 시각 줄만(날짜 줄 제외)', ex?.method === SOURCE_STATS_METHOD && ex.bucket === '6-12h' && ex.n === 2
    && ex.commentsPct === 0.5 && ex.postedDay === undefined, JSON.stringify(ex))

  // 🔴 옛 판의 함정 — 날짜만 아는 줄을 00:00 으로 읽으면 24~72h 구간 표본이 된다. 정확 시각 판은 그 줄을 쓰지 않는다
  const ex72 = sourceStatsSnapshot({
    sourceKey: site, articleKey: `${site}::cand`, postedAt: new Date(Date.parse(run1) - 30 * H).toISOString(), observedAt: run1, comments: 5, views: 50,
    sample: [exactRow('e3', 28, 1), exactRow('e4', 40, 9), ...peers], at,
  })
  check('🔴 정확 시각 판의 24~72h 표본에 날짜만 아는 줄(00:00 기준 31.5h)이 들어가지 않는다', ex72?.bucket === '24-72h' && ex72.n === 2, JSON.stringify(ex72))

  // 판정 — 🔴 (2026-12-12 A) 반응은 자격이 아니다: 판이 정밀도와 맞지 않아도 자격 영향 0. 모양 손상만 EVIDENCE_INVALID 다
  //    (오늘 날짜 라벨을 07:30 에 봤다 — 어린 끝 = 수집 시각 · 슬롯 09:00 은 N 안)
  const listed = new Date(run1)
  const captured = new Date('2026-10-12T22:31:00.000Z')
  const slot = new Date('2026-10-13T00:00:00.000Z')
  const dayEv = dayEvidence('2026-10-13', listed, captured)
  check('날짜 판 스냅샷 + 하루 구간 → eligible', judge(dayEv, slot, captured).verdict === 'eligible', judge(dayEv, slot, captured).reasons.join())
  const reasonOf = (patch: Partial<SourceStatsSnapshot>): string => {
    const ev = { ...dayEv, sourceStats: { ...dayEv.sourceStats!, ...patch } }
    const v = judge(ev, slot, captured)
    return `${v.verdict}:${v.reasons.join()}${v.issue === null ? '' : `@${v.issue}`}`
  }
  check('🔴 날짜 원천에 정확 시각 판 스냅샷 → 자격 영향 0(eligible)',
    reasonOf({ method: SOURCE_STATS_METHOD, bucket: '24-72h', postedDay: undefined, observedAt: undefined }) === 'eligible:',
    reasonOf({ method: SOURCE_STATS_METHOD, bucket: '24-72h', postedDay: undefined, observedAt: undefined }))
  check('🔴 다른 회차 표본 → 자격 영향 0(eligible)', reasonOf({ observedAt: run0 }) === 'eligible:', reasonOf({ observedAt: run0 }))
  check('🔴 다른 날짜 표본 → 기록 손상(cross-day) — 모양 확인은 그대로', reasonOf({ postedDay: '2026-10-11' }) === 'unknown:EVIDENCE_INVALID@sourceStats.postedDay:cross-day',
    reasonOf({ postedDay: '2026-10-11' }))
  check('🔴 한 점 표본 → 자격 영향 0(eligible)', reasonOf({ commentsPct: null, viewsPct: null }) === 'eligible:', reasonOf({ commentsPct: null, viewsPct: null }))
  const exactEv = { ...dayEv, postedAt: '2026-10-12T22:00:00.000Z', postedWindow: null }
  const ev2 = { ...exactEv, sourceStats: { ...dayEv.sourceStats! } }
  check('🔴 정확 시각 원천에 날짜 판 스냅샷 → 자격 영향 0(eligible)', judge(ev2, slot, captured).verdict === 'eligible', judge(ev2, slot, captured).reasons.join())
  const bad = (st: Record<string, unknown>): string | null => { const r = parseEvidence({ ...dayEv, sourceStats: { ...dayEv.sourceStats!, ...st } }); return r.ok ? null : r.issue }
  check('🔴 날짜 판 라벨이 관측 나이 구간이면 손상', bad({ bucket: '24-72h' }) === 'sourceStats.bucket:unknown')
  check('🔴 정확 시각 판에 날짜 칸이 붙으면 손상', bad({ method: SOURCE_STATS_METHOD, bucket: '24-72h' }) === 'sourceStats.method:day-fields')
  check('🔴 날짜 판에 회차 시각이 없으면 손상', bad({ observedAt: undefined }) === 'sourceStats.observedAt:corrupt')

  // 🔴 정확한 시각이면 앞판 스냅샷과 같다 — 앞판 식을 그대로 옮긴 참조 구현과 무작위 대조
  const legacySnapshot = (input: { postedAt: string; observedAt: string; comments: number | null; views: number | null; sample: ListObservation[] }): SourceStatsSnapshot | null => {
    const bucket = observationBucketOf((Date.parse(input.observedAt) - Date.parse(input.postedAt)) / H)
    if (bucket === null) return null
    const toMs = at.getTime()
    const fromMs = toMs - 72 * H
    const latest = new Map<string, ListObservation>()
    for (const o of input.sample) {
      if (o.sourceKey !== site || o.postedAt === null) continue
      const om = Date.parse(o.observedAt)
      if (om < fromMs || om > toMs) continue
      if (observationBucketOf((om - Date.parse(o.postedAt)) / H) !== bucket) continue
      if (o.articleKey === `${site}::cand`) continue
      const prev = latest.get(o.articleKey)
      if (prev === undefined || prev.observedAt < o.observedAt) latest.set(o.articleKey, o)
    }
    const rows = [...latest.values()]
    return {
      basis: 'list-artifacts', method: SOURCE_STATS_METHOD, sourceKey: site, bucket, n: rows.length,
      commentsPct: relativePosition(input.comments, rows.map((r) => r.comments).filter((x): x is number => x !== null)),
      viewsPct: relativePosition(input.views, rows.map((r) => r.views).filter((x): x is number => x !== null)),
      windowFrom: new Date(fromMs).toISOString(), windowTo: at.toISOString(),
    }
  }
  const r = rng(20261013)
  let same = 0
  const N = 400
  for (let k = 0; k < N; k += 1) {
    const obs = new Date(at.getTime() - Math.floor(r() * 60) * H).toISOString()
    const smp: ListObservation[] = Array.from({ length: 4 + Math.floor(r() * 20) }, (_, j) => ({
      sourceKey: r() < 0.9 ? site : 'navercafe:other', articleKey: `${site}::${j % 7}`,
      postedAt: new Date(Date.parse(obs) - r() * 80 * H).toISOString(),
      observedAt: new Date(Date.parse(obs) - Math.floor(r() * 3) * H).toISOString(),
      views: r() < 0.1 ? null : Math.floor(r() * 50), comments: r() < 0.1 ? null : Math.floor(r() * 6),
    }))
    const posted = new Date(Date.parse(obs) - r() * 80 * H).toISOString()
    const c = Math.floor(r() * 6)
    const a = sourceStatsSnapshot({ sourceKey: site, articleKey: `${site}::cand`, postedAt: posted, observedAt: obs, comments: c, views: c * 7, sample: smp, at })
    const b2 = legacySnapshot({ postedAt: posted, observedAt: obs, comments: c, views: c * 7, sample: smp })
    if (JSON.stringify(a) === JSON.stringify(b2)) same += 1
  }
  check(`🔴 정확한 시각의 스냅샷은 앞판과 같다(표본이 정확 시각 줄뿐일 때) (무작위 ${N}벌)`, same === N, `${same}/${N}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 정확한 게시 시각의 판정은 앞판과 같다')
// ─────────────────────────────────────────────────────────
{
  const r = rng(7)
  let ok = 0
  const N = 500
  const seen = { eligible: 0, SOURCE_TOO_OLD_AT_SLOT: 0 }
  let captureWouldFlip = 0
  for (let k = 0; k < N; k += 1) {
    const now = new Date(Date.UTC(2026, 9, 12, Math.floor(r() * 24)))
    // 🔴 목록 · 수집은 판정 시각보다 앞이다(fixture 가 실제보다 강하지 않게 — 미래 관측은 따로 막힌다)
    //    수집은 목록 뒤 지금까지 아무 때나 — 수집 시각이 판정에 들어가면 대조가 갈린다
    const posted = new Date(now.getTime() - (2 + r() * 6) * H)
    const listed = new Date(posted.getTime() + r() * 2 * H)
    const captured = new Date(listed.getTime() + 60_000 + r() * (now.getTime() - listed.getTime() - 60_000))
    const ev = buildSourceEvidence({
      postedAt: posted.toISOString(), listedAt: listed.toISOString(), capturedAt: captured.toISOString(),
      sourceSite: 's', sourceArticleId: String(k), response: { views: 3, comments: 1, observedAt: listed.toISOString() },
      sourceStats: {
        basis: 'list-artifacts', method: SOURCE_STATS_METHOD, sourceKey: 's', bucket: '<3h', n: 4, commentsPct: 0.5, viewsPct: 0.5,
        windowFrom: new Date(now.getTime() - 72 * H).toISOString(), windowTo: now.toISOString(),
      },
      participationDriver: 'x',
    })
    const slot = new Date(now.getTime() + r() * 6 * H)
    const v = judge(ev, slot, now)
    // 🔴 (2026-12-12 A) 식: age = max(0, slot − posted) · `age < 6` 면 eligible, 아니면 SOURCE_TOO_OLD_AT_SLOT. 수집 시각은 식에 없다
    const age = Math.max(0, slot.getTime() - posted.getTime()) / H
    const expect = age >= 6 ? 'SOURCE_TOO_OLD_AT_SLOT' : 'eligible'
    seen[expect] += 1
    // 수집 시각으로 쟀다면 결과가 달랐을 벌 — 이 표본이 수집 시계를 실제로 가르는지
    if ((((slot.getTime() - captured.getTime()) / H) < 6) !== (age < 6)) captureWouldFlip += 1
    if (v.rank.ageAtSlotH === Math.round(age * 1000) / 1000 && v.rank.postedAtMs === posted.getTime()
      && (expect === 'eligible' ? v.verdict === 'eligible' : v.verdict === 'ineligible' && v.reasons[0] === expect)) ok += 1
  }
  check(`🔴 정확한 시각 — 판정 · 나이 · 순서 점 · 사유가 게시 뒤 N(6h) 식과 같다 (무작위 ${N}벌)`, ok === N, `${ok}/${N}`)
  check('🔴 무작위 표본이 두 갈래(eligible · N 밖)를 모두 지나고, 수집 시각으로 쟀다면 갈렸을 벌도 있다 — 빈 검사가 아니다',
    seen.eligible > 0 && seen.SOURCE_TOO_OLD_AT_SLOT > 0 && captureWouldFlip > 0, `${JSON.stringify(seen)} flip=${captureWouldFlip}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 목록 관측 → 증거 재료: 수집이 본 줄이 날짜만 말하면 구간이다')
// ─────────────────────────────────────────────────────────
{
  const site = 'navercafe:remonterrace'
  const observedAt = '2026-10-12T22:30:00.000Z'
  const row = (id: string, postedAt: string | null, postedWindow: ReturnType<typeof postedWindowOfKstDay>, comments: number) => ({
    sourceKey: site, articleKey: `${site}::${id}`, postedAt, postedWindow, observedAt, views: comments * 10, comments, listRank: 1, listPage: 2,
  })
  const w = postedWindowOfKstDay('2026-10-12')
  const sample = [
    row('cand', null, w, 5), row('d1', null, w, 1), row('d2', null, w, 9),
    ...Array.from({ length: 6 }, (_, i) => row(`o${i}`, new Date(Date.parse(observedAt) - (30 + i * 5) * H).toISOString(), null, i * 3)),
    ...Array.from({ length: 6 }, (_, i) => row(`m${i}`, new Date(Date.parse(observedAt) - (13 + i) * H).toISOString(), null, i)),
    ...Array.from({ length: 6 }, (_, i) => row(`y${i}`, new Date(Date.parse(observedAt) - (7 + i * 0.5) * H).toISOString(), null, i)),
  ]
  const idx: ListObservationIndex = {
    sample, byArticle: new Map(sample.map((o) => [o.articleKey, [o]])), files: 1, ignoredFiles: 0,
    byFormat: { 'navercafe-run': 1, '82cook-append': 0 }, unreadable: 0, unobservable: 0,
  }
  // 상세 행이 옛 수집기의 00:00 을 실어 와도
  const m = evidenceMaterialFor(idx, {
    sourceKey: site, articleId: 'cand', postedAt: '2026-10-11T15:00:00.000Z', listedAt: observedAt, at: new Date('2026-10-12T23:00:00.000Z'),
  })
  check('🔴 재료가 하루 구간을 낸다', m.postedWindow?.from === w?.from)
  check('🔴 스냅샷은 날짜 판 — 같은 날짜 · 같은 회차의 날짜만 아는 줄 2개와만 견준다(정확 시각 18줄 제외)',
    m.sourceStats?.method === SOURCE_STATS_METHOD_DAY && m.sourceStats.n === 2 && m.sourceStats.commentsPct === 0.5, JSON.stringify(m.sourceStats))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 수집 상세 선별 — 신선도 1순위 (2026-10-19 창업자 결정) · 점수는 자격 gate 가 아니다')
// ─────────────────────────────────────────────────────────
{
  const today = (hh: number): string => new Date(Date.UTC(2026, 9, 12, hh - 9 + 24)).toISOString()
  /** 🔴 날짜만 아는 줄의 순서 점 — 수집 쪽(`listRowSpanOf`)과 같은 `postedSpanOf` 의 가운데(목록을 10-13 10 KST 에 봤다) */
  const dayOrder = (day: string): string =>
    new Date(postedSpanOf({ exactMs: null, window: postedWindowOfKstDay(day), seenAtMs: Date.parse(today(10)) })!.orderMs).toISOString()
  const p = planAutoFetch([
    { sourceArticleId: '35080001', score: 40, flags: [], postedOrderAt: today(6) },        // 10-13 06 KST
    { sourceArticleId: '35080500', score: 40, flags: [], postedOrderAt: today(9) },        // 10-13 09 KST (가장 최신)
    { sourceArticleId: '35070000', score: 40, flags: [], postedOrderAt: dayOrder('2026-10-12') }, // 날짜만 10-12 → 10-12 12 KST
    { sourceArticleId: '35060000', score: 55, flags: [], postedOrderAt: dayOrder('2026-10-11') }, // 날짜만 10-11 · 점수만 55
  ], { max: 3 })
  check('🔴 가장 최신 글이 1순위 — 점수가 높아도 늙었으면 뒤', p.picked[0] === '35080500', p.picked.join())
  check('🔴 신선도 순서로 2위·3위 — 10-13 06시 → 날짜만 10-12', p.picked[1] === '35080001' && p.picked[2] === '35070000', p.picked.join())
  check('🔴 점수만 큰 오래된 글(score 55, 10-11)은 신선 글에 밀려 OVER_MAX',
    p.skipped.some((s) => s.sourceArticleId === '35060000' && s.reason === 'OVER_MAX'))
  const sameDay = planAutoFetch([
    { sourceArticleId: '35070000', score: 40, flags: [], postedOrderAt: dayOrder('2026-10-12') },
    { sourceArticleId: '35070900', score: 40, flags: [], postedOrderAt: dayOrder('2026-10-12') },
  ], { max: 1 })
  check('🔴 같은 게시 시각(effective tie) — 결정적 id lex 로 간다 (숫자 article id 를 time proxy 로 쓰지 않는다 · 2026-10-19)',
    sameDay.picked[0] === '35070000', sameDay.picked.join())
  const noTime = planAutoFetch([
    { sourceArticleId: '100', score: 40, flags: [] },
    { sourceArticleId: '99', score: 40, flags: [] },
  ], { max: 1 })
  check('🔴 모두 시각이 없으면 lex 순 — 숫자 id 를 time proxy 로 쓰지 않는다 ("100" < "99")',
    noTime.picked[0] === '100', noTime.picked.join())
  check('숫자가 아닌 열쇠도 결정적 순서', planAutoFetch([
    { sourceArticleId: 'a2', score: 0, flags: [] }, { sourceArticleId: 'a1', score: 0, flags: [] },
  ], { max: 1 }).picked[0] === 'a1')

  // 🔴 무작위 대조 — 고른 순서는 **신선도 내림차순**을 지킨다. 옛 판(점수 1순위 → 글 번호)과는 **적어도 한 벌 이상** 다르다
  //    (점수가 신선도를 더 이상 이기지 않는 운영이 복원되지 않았는지 검증)
  const r = rng(99)
  let sortedByFreshness = 0
  let changedFromLegacy = 0
  const N = 500
  for (let k = 0; k < N; k += 1) {
    const rows: AutoFetchInput[] = Array.from({ length: 5 + Math.floor(r() * 30) }, (_, i) => ({
      sourceArticleId: String(3_500_000_000 + Math.floor(r() * 100_000) * 100 + i),
      score: [0, 8, 20, 40, 48, 55, 63][Math.floor(r() * 7)]!,
      flags: r() < 0.08 ? ['politicalTopicLikely'] : [],
      alreadyInVault: r() < 0.1,
      postedOrderAt: r() < 0.2 ? null : new Date(Date.UTC(2026, 9, 10) + Math.floor(r() * 72) * H).toISOString(),
    }))
    const max = 1 + Math.floor(r() * 12)
    const now = planAutoFetch(rows, { max })
    const admissible = planAutoFetch(rows, { max: Number.MAX_SAFE_INTEGER }).picked
    const byId = new Map(rows.map((x) => [x.sourceArticleId, x]))
    const legacy = [...admissible].sort((a, b) => byId.get(b)!.score - byId.get(a)!.score || a.localeCompare(b)).slice(0, max)
    // 🔴 신선도 내림차순 성립 — 앞 글의 게시 순서 점(postedOrderAt)이 뒤 글보다 더 최근(또는 같음). null 은 뒤로 간다
    const ms = (id: string): number => {
      const v = byId.get(id)!.postedOrderAt
      const t = typeof v === 'string' ? Date.parse(v) : Number.NaN
      return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY
    }
    if (now.picked.every((id, i) => i === 0 || ms(now.picked[i - 1]!) >= ms(id))) sortedByFreshness += 1
    if (now.picked.join() !== legacy.join()) changedFromLegacy += 1
  }
  check(`🔴 고른 순서는 신선도 내림차순을 지킨다 (무작위 ${N}벌)`, sortedByFreshness === N, `${sortedByFreshness}/${N}`)
  check(`🔴 옛 점수 1순위 판정과 **다른 결과를 내는 벌이 있다** — 점수가 신선도를 이기지 않는다`, changedFromLegacy > 0, `${changedFromLegacy}/${N}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 원천 목록 — 쫑알 1쪽부터 · 유머 게시판 없음 · 카페 하루 상한 합 = 계정 상한 · 14바퀴')
// ─────────────────────────────────────────────────────────
{
  const jjong = findSource('remonterrace')!
  const wgang = findSource('wgang')!
  check('🔴 쫑알은 1쪽(가장 새 글)부터 읽는다', jjong.menuId === '23' && jjong.maxListPages >= 1)
  check('🔴 유머 게시판을 읽지 않는다', COLLECT_SOURCES.every((c) => String(c.menuId) !== '56'))
  check('wgang 전체글보기 · 50줄 쪽 상한 2 · 목록이 막힌 회차의 계정 창 대체 길 1쪽',
    wgang.menuId === '0' && laneOf(wgang).maxListPages === 2 && accountFallbackLaneOf(wgang).maxListPages === 1 && accountFallbackLaneOf(wgang).menuId === '0')
  check('🔴 카페 하루 상한 합이 계정 상한(300) 안 · 바퀴 14회(23:50 바퀴 · 2026-12-07)',
    COLLECT_SOURCES.reduce((n, c) => n + c.dailyRequests, 0) <= ACCOUNT_DAILY_REQUESTS && CYCLES.length === 14)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 게시 최신순 하나 (2026-12-12 A) — 가장 최근에 쓰인 글이 먼저다 · 수집 시각·나이·반응·출처·주제는 순서에 없다 · 본문을 열 글도 같은 순서')
// ─────────────────────────────────────────────────────────
{
  const rank = (postedAtMs: number, commentsPct: number, ageAtSlotH: number) => ({ postedAtMs, commentsPct, viewsPct: 0.5, ageAtSlotH, velocity: null, tieBreak: '' })
  // 🔴 공급 묶음이 세우는 방식 그대로 — 판정 rank + 원천 열쇠를 정본 정렬에 넘긴다(`rankSignalOf(rank, key)` · 2026-12-12 M3)
  const supplyOrder = (xs: { r: ReturnType<typeof rank>; key: string }[]): string =>
    sortBySourceRank(xs, (x) => rankSignalOf(x.r, x.key)).map((x) => x.key).join()
  check('🔴 더 늦게 게시된 글이 먼저다 — 반응이 더 낮고 기록 나이 칸이 더 커도(나이 칸은 순서에 안 쓴다)',
    supplyOrder([{ r: rank(1000, 0.9, 1), key: 'a' }, { r: rank(2000, 0.1, 40), key: 'b' }]) === 'b,a'
      && compareReleaseRank(rank(2000, 0.1, 70), rank(1000, 0.9, 1)) < 0)
  check('🔴 게시 시각이 같으면 결정적 열쇠로 — 나이·반응·출처·주제 보너스 없음',
    supplyOrder([{ r: rank(1000, 0.9, 5), key: 'b' }, { r: rank(1000, 0.1, 30), key: 'a' }]) === 'a,b')
  // 정적: 판정 정본 · 공급 순위 · 수집 동률 비교에 주제 · 출처 · 가중치가 들어 있지 않다
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const release = strip(readFileSync('src/lib/source-slot-release.ts', 'utf8'))
  check('🔴 판정 정본에 갱년기 · wgang · 가중치 · quota 가 없다', !/menopause|wgang|WEIGHT|weight|quota/i.test(release))
  const workset = strip(readFileSync('src/lib/supply-workset.ts', 'utf8'))
  const jitStart = workset.indexOf('function selectJitWorkset')
  const sr = workset.slice(workset.indexOf('const ranked = ', jitStart), workset.indexOf('const byRank = ', jitStart))
  check('🔴 공급 순위도 정본 정렬 + 열쇠 — 주제 · 출처 · 가중치 없음',
    /sortBySourceRank\(.*rankSignalOf\(c\.sk\.rank, c\.sk\.key\)\)/.test(sr) && !/menopause|wgang|WEIGHT|weight|quota|bonus/i.test(sr), sr)
  // 🔴 (2026-12-12 A) 수집 순서는 하나 — 정본 정렬에 게시 순서 점 · 글 번호만. 시간당 댓글 순(`early-comments`)은 지웠다.
  //    어디에도 점수 · 주제 · 출처 · 가중치 · 반응은 없다
  const supply = strip(readFileSync('scripts/lib/micro-seed-supply.mts', 'utf8'))
  const plan = supply.slice(supply.indexOf('export function planAutoFetch'))
  const order = plan.slice(plan.indexOf('const ordered = '), plan.indexOf('}))') + 3)
  check('🔴 수집 순서는 정본 정렬(게시 순서 점 · 글 번호) 하나 — 점수·주제·출처·가중치·반응 없음',
    /^const ordered = sortBySourceRank\(rows, \(r\) => \(\{ latestAtMs: postedMsOf\(r\), tieBreak: r\.sourceArticleId \}\)\)$/.test(order)
      && !/score|flags|menopause|wgang|weight|quota|comment|view/i.test(order), order)
  check('🔴 두 번째 수집 순서(시간당 댓글 비교)가 남아 있지 않다', !/compareEarlyComments|early-comments|commentCount|ageHours/.test(supply))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ 배선 — 수집 행 → 얇은 행 → adapt → 공급 러너 · 적재기가 같은 하루 구간을 싣는다')
// ─────────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'd100-fresh-'))
  const listed = '2026-10-12T22:30:00.000Z' // KST 10-13 07:30 회차
  const captured = '2026-10-12T22:31:00.000Z'
  const item = (id: string, label: string, comments: number) => ({
    sourceArticleId: id, sourceUrl: `https://cafe.naver.com/remonterrace/${id}`, originalTitle: `우리 집 이야기 ${id}`,
    sourceCommentCount: comments, sourceCommentCountRead: true, sourceViewCount: comments * 40, sourcePostedLabel: label,
    sourcePage: 3, sourceRankOnPage: 1, sourceBoardName: '쫑알쫑알 게시판', sourceBoardKey: 'remonterrace:jjong',
  })
  const rows = [
    buildCollected('remonterrace', item('35080100', '2026.10.12.', 6), '', listed, listed),
    // 같은 날짜 · 같은 회차의 날짜만 아는 동료 — 날짜 판 표본
    buildCollected('remonterrace', item('35080300', '2026.10.12.', 1), '', listed, listed),
    buildCollected('remonterrace', item('35080400', '2026.10.12.', 12), '', listed, listed),
    // 표본 — 정확한 시각(24-72h · 12-24h · 6-12h 에 고루) · 같은 원천
    ...[30, 34, 40, 46, 52, 60].map((h, i) => ({
      ...buildCollected('remonterrace', item(String(35070000 + i), '01:00', i * 4), '', listed, listed),
      sourcePostedAt: new Date(Date.parse(listed) - h * H).toISOString(),
    })),
    ...[13, 15, 17, 19, 21, 23].map((h, i) => ({
      ...buildCollected('remonterrace', item(String(35075000 + i), '01:00', i), '', listed, listed),
      sourcePostedAt: new Date(Date.parse(listed) - h * H).toISOString(),
    })),
    ...[7, 8, 9, 10, 11, 11.5].map((h, i) => ({
      ...buildCollected('remonterrace', item(String(35079000 + i), '01:00', i), '', listed, listed),
      sourcePostedAt: new Date(Date.parse(listed) - h * H).toISOString(),
    })),
  ]
  // 🔴 옛 수집기 모양 하나 — 날짜 라벨 + 00:00 sourcePostedAt(라벨이 이긴다)
  const legacyRow = { ...buildCollected('remonterrace', item('35080200', '2026.10.12.', 6), '', listed, listed), sourcePostedAt: '2026-10-11T15:00:00.000Z', sourcePostedDay: undefined }
  writeFileSync(join(dir, 'navercafe-remonterrace-20261012-223000.list.jsonl'), `${[...rows, legacyRow].map((r) => JSON.stringify(r)).join('\n')}\n`)
  const thinOf = (c: Record<string, unknown>) => thinRowFromCollected({
    collected: { ...c, sourceCapturedAt: captured },
    maskedBody: '합성 본문입니다. 우리 또래 이야기를 시험용으로 지었습니다. 다들 어떠세요? 충분히 길게 적어 둡니다.',
    bodyHeadChars: 300, axis: 'seedOriginality', safetyVerdict: 'pass', safetyReasons: [], reason: 'ok',
    runId: '20261012-223000', fetchedAt: captured,
  })
  const thins = [thinOf(rows[0]! as unknown as Record<string, unknown>), thinOf(legacyRow as unknown as Record<string, unknown>)]
  check('얇은 행: 지금 수집기 행은 게시 시각이 비고 · 옛 행은 00:00 을 실어 온다(목록이 바로잡는다)',
    thins[0]!.sourcePostedAt === '' && thins[1]!.sourcePostedAt === '2026-10-11T15:00:00.000Z', JSON.stringify(thins.map((t) => t.sourcePostedAt)))
  writeFileSync(join(dir, '82cook-adapt-remonterrace-20261012-223000.detail.jsonl'), `${thins.map((t) => JSON.stringify(toDetailRecord(t))).join('\n')}\n`)
  writeFileSync(join(dir, '82cook-adapt-remonterrace-20261012-223000.raw-detail.jsonl'), `${thins.map((t) => JSON.stringify(toRawDetailRecord(t))).join('\n')}\n`)
  const at = new Date('2026-10-12T23:00:00.000Z')
  const idx = readListObservations(dir, at)
  const ws = worksetRows([
    join(dir, '82cook-adapt-remonterrace-20261012-223000.detail.jsonl'), join(dir, '82cook-adapt-remonterrace-20261012-223000.raw-detail.jsonl'),
  ], idx, at) ?? []
  for (const id of ['35080100', '35080200']) {
    const w = ws.find((r) => r.sourceArticleId === id)
    const ev = w?.evidence ?? null
    check(`🔴 공급 러너 증거(${id === '35080100' ? '지금' : '옛'} 수집기 행): postedAt null · 하루 구간 · 날짜 판(같은 날짜 · 같은 회차 3줄)`,
      ev !== null && ev.postedAt === null && ev.postedWindow?.from === '2026-10-11T15:00:00.000Z'
        && ev.sourceStats?.method === SOURCE_STATS_METHOD_DAY && ev.sourceStats.n === 3 && ev.sourceStats.commentsPct === 0.5 && parseEvidence(ev).ok,
      JSON.stringify({ p: ev?.postedAt, w: ev?.postedWindow, b: ev?.sourceStats?.bucket }))
    // 🔴 (2026-12-12 A) 어제 날짜 라벨을 07:30 에 봤다 — 자격은 어린 끝(오늘 00:00 KST)으로 N 밖 · 기록 나이는 늙은 끝
    const v = w === undefined ? null : preGenerationRelease(w, new Date('2026-10-13T01:50:00.000Z'), at)
    check(`생성 전 판정이 구간으로 잰다 — 나이는 늙은 끝 34.833h · 자격은 어린 끝(10.833h ≥ N) → SOURCE_TOO_OLD · ${id}`,
      v?.rank.ageAtSlotH === 34.833 && v.verdict === 'ineligible' && v.reasons[0] === 'SOURCE_TOO_OLD_AT_SLOT'
        && v.rank.postedAtMs === (Date.parse('2026-10-11T15:00:00.000Z') + Date.parse('2026-10-12T15:00:00.000Z')) / 2,
      JSON.stringify({ v: v?.verdict, r: v?.reasons, a: v?.rank.ageAtSlotH, p: v?.rank.postedAtMs }))
  }
  // 적재기 — 후보가 00:00 을 실어 와도 재료의 구간이 이긴다
  const m = evidenceMaterialFor(idx, { sourceKey: 'navercafe:remonterrace', articleId: '35080200', postedAt: '2026-10-11T15:00:00.000Z', listedAt: listed, at })
  const rec = sourceEvidenceOf({
    sourceSite: 'navercafe:remonterrace', sourceArticleId: '35080200',
    sourcePostedAt: '2026-10-11T15:00:00.000Z', sourceListedAt: listed, sourceCapturedAt: captured,
  } as Candidate, m) as unknown as SourceEvidenceRecord
  check('🔴 적재기 증거도 postedAt null · 같은 하루 구간 · 모양 확인 통과',
    rec.postedAt === null && rec.postedWindow?.from === '2026-10-11T15:00:00.000Z' && parseEvidence(rec).ok, JSON.stringify({ p: rec.postedAt, w: rec.postedWindow }))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패`)
if (fail > 0) process.exit(1)
