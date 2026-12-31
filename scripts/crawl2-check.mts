#!/usr/bin/env tsx
/**
 * 🔴 **수집 재설계 검사**(12-05 · 지시서 2판 §3 · 「고르는 한 줄」) — 목록(로그인 없는 창 · 쪽 규칙 · 장부 분리) ·
 *    고르는 한 줄(댓글 ≥1 · 쓴 지 N 안 · 앞 목록 뒤 · 반응 자리 → 게시 최신 → 글 번호 · 본문은 고른 순서로) · 막힌 회차의 계정 창 1쪽 대체 ·
 *    A(사진 글은 수로만 · 12-06 판정 v6 뒤) · 공지 줄 해시.
 *    네트워크 0 · DB 0 · 운영 HOME 0 — 보호장치 장부는 임시 디렉터리(`setGuardRoot`)에만 쓴다. 가짜 browser · 가짜 page.
 *    변이 하네스: `scripts/crawl2-mutation.mts`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  accountFallbackLaneOf, ACCOUNT_DAILY_REQUESTS, cafeReadShare, COLLECT_SOURCES, cycleDetailQuota,
  cycleReadTarget, cyclesAfterMinute, detailCeilingPerDay, findSource, inCandidateWindow, laneOf, LIST_PAGE_SIZE, listDailyRequestsOf, listRowSpanOf,
  listSourceIdOf, memberChecksPerDay, overheadPerCycle, pickCandidateOf, readNextPage, SOURCE_IDS, sourceIdOf,
  type CollectLane, type GuardSourceId, type ListRowTiming,
} from '../src/lib/collect-sources'
import { ELIGIBILITY_WINDOW_MS, postedSpanOf, postedWindowOfKstDay } from '../src/lib/source-slot-release'
import { CYCLES } from '../src/lib/cycle-schedule'
import { canRequest, newGuardState, recordFailure } from '../src/lib/collect-guard'
import { failureCodeOf } from '../src/lib/collect-run-record'
import {
  accountUsedToday, guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot, settleRequest,
} from './lib/collect-guard-store.mjs'
import { planAutoFetch, type AutoFetchInput } from './lib/micro-seed-supply.mjs'
import { boardListUrl, isLoginWallUrl, parsePostedLabel, postedDayOfLabel, type NaverListItem } from './lib/micro-seed-navercafe.mjs'
import { LoginWallStop, openLanePages, runListPhase, type LaneBrowser } from './lib/navercafe-list-lane.mjs'
import { safetyFilter } from './lib/micro-seed-safety-filter.mjs'
import {
  emptyNoticeBook, lineKey, NOTICE_HASH_TTL_DAYS, stripCafeNoticeLinesWithBook, type NoticeHashBook,
} from './lib/cafe-notice-lines.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const H = 3_600_000
/** KST 날짜 · 시각 → Date */
const kst = (day: string, hm: string): Date => {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number]
  const [h, mi] = hm.split(':').map(Number) as [number, number]
  return new Date(Date.UTC(y, mo - 1, d, h, mi) - 9 * H)
}
const iso = (ms: number | null): string => (ms === null ? 'null' : new Date(ms).toISOString())
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const COLLECTOR = strip(readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf8'))
const LANE = strip(readFileSync('scripts/lib/navercafe-list-lane.mts', 'utf8'))
const SUPPLY = strip(readFileSync('scripts/lib/micro-seed-supply.mts', 'utf8'))
const miz = findSource('miznett')!

/** 목록 줄 — 시각 라벨을 목록을 본 시각 기준으로 푼다(수집기와 같은 함수) */
const row = (id: string, label: string, listedAt: Date, extra: Partial<ListRowTiming> = {}): ListRowTiming => ({
  sourceArticleId: id, sourcePinned: false,
  sourcePostedAt: parsePostedLabel(label, listedAt), sourcePostedDay: postedDayOfLabel(label, listedAt), ...extra,
})
/** 시각 라벨을 못 읽은 줄 */
const unknownRow = (id: string): ListRowTiming => ({ sourceArticleId: id, sourcePinned: false, sourcePostedAt: null, sourcePostedDay: null })

// ─────────────────────────────────────────────────────────
console.log('\n① 쪽 규칙 — 쪽의 일반 글이 전부 후보 창(지금 − N) 안이면 다음 쪽 · 한 줄이라도 밖이면 멈춤')
// ─────────────────────────────────────────────────────────
{
  check('전제 — N = 3h(공개 쪽과 같은 상수 `ELIGIBILITY_WINDOW_MS`)', ELIGIBILITY_WINDOW_MS === 3 * H, String(ELIGIBILITY_WINDOW_MS / H))
  const day = '2026-12-05'
  const now = kst(day, '13:20')
  const nextOf = (rows: ListRowTiming[], page = 1, max = 6, at: Date = now) =>
    readNextPage({ pageRows: rows, page, maxPages: max, listedAtMs: at.getTime() })
  check('🔴 전부 창 안(가장 오래된 글 10:30 · 2h50m) → 다음 쪽',
    nextOf([row('1050', '13:10', now), row('1040', '11:40', now), row('1030', '10:30', now)]))
  check('🔴 한 줄이라도 창 밖(가운데 10:00 · 3h20m) → 멈춤',
    !nextOf([row('1050', '13:10', now), row('1030', '10:00', now), row('1060', '13:15', now)]))
  check('🔴 쓴 지 정확히 N(10:20)은 창 밖 → 멈춤 · 1분 젊으면(10:21) 창 안 → 다음 쪽',
    !nextOf([row('1030', '10:20', now)]) && nextOf([row('1031', '10:21', now)]))
  check('고정 글은 쪽 판정에서 뺀다(오래된 공지가 있어도 다음 쪽)',
    nextOf([row('9', '2020.01.01.', now, { sourcePinned: true }), row('1030', '11:30', now)]))
  check('쪽 상한에 닿으면 멈춤 · 그 앞 쪽은 다음 쪽', !nextOf([row('1050', '13:10', now)], 6, 6) && nextOf([row('1050', '13:10', now)], 5, 6))
  check('빈 쪽 · 고정 글뿐인 쪽 → 멈춤', !nextOf([]) && !nextOf([row('9', '13:00', now, { sourcePinned: true })]))
  check('시각을 못 읽은 줄은 창 밖으로 본다 → 멈춤', !nextOf([row('1050', '13:10', now), unknownRow('1049')]))
  // 날짜만 아는 줄 — 어린 끝 = min(그날 끝, 목록 시각)
  const at01 = kst(day, '01:00')
  check('🔴 01:00 — 어제 날짜만 줄은 어린 끝(오늘 00:00)에서 1h → 창 안 → 다음 쪽', nextOf([row('5001', '2026.12.04.', at01)], 1, 6, at01))
  const at0259 = kst(day, '02:59')
  const at03 = kst(day, '03:00')
  check('🔴 날짜만 줄의 경계 — 02:59 는 창 안 · 03:00(어린 끝에서 정확히 N)은 창 밖',
    nextOf([row('5001', '2026.12.04.', at0259)], 1, 6, at0259) && !nextOf([row('5001', '2026.12.04.', at03)], 1, 6, at03))
  check('후보 창은 공개 쪽 구간 함수(`postedSpanOf`)를 지난다 — 날짜만 줄의 구간이 같다',
    JSON.stringify(listRowSpanOf(row('5001', '2026.12.04.', at01), at01.getTime()))
      === JSON.stringify(postedSpanOf({ exactMs: null, window: postedWindowOfKstDay('2026-12-04'), seenAtMs: at01.getTime() })))
  check('목록 단계가 쪽 규칙을 목록 시각으로 부른다',
    /readNextPage\(\{ pageRows: read\.items\.map\(d\.timingOf\), page: p, maxPages: lane\.maxListPages, listedAtMs: d\.now\(\)\.getTime\(\) \}\)/.test(LANE))
}

// ─────────────────────────────────────────────────────────
console.log('\n② 고르는 한 줄 — 댓글 ≥1 · 쓴 지 N 안 · 고정 글 아님 · 반응 자리 → 게시 최신 → 글 번호 · 본문은 고른 순서로')
// ─────────────────────────────────────────────────────────
{
  const day = '2026-12-05'
  const now = kst(day, '13:20')
  const pick = (r: ListRowTiming, commentCount: number | null, at: Date = now, prev: Date | null = null): number | null =>
    pickCandidateOf({ ...r, commentCount }, at.getTime(), prev === null ? null : prev.getTime())
  check('🔴 댓글 0 은 후보가 아니다(창 안이어도)', pick(row('1100', '12:50', now), 0) === null)
  check('🔴 댓글 수를 못 읽음(null)은 후보가 아니다', pick(row('1100', '12:50', now), null) === null)
  check('🔴 댓글 1 · 쓴 지 30분 → 후보(최소 나이 없음) · 순서 점 = 게시 시각',
    pick(row('1100', '12:50', now), 1) === kst(day, '12:50').getTime(), iso(pick(row('1100', '12:50', now), 1)))
  check('🔴 쓴 지 정확히 N(10:20)은 후보가 아니다 · 1분 젊으면(10:21) 후보',
    pick(row('900', '10:20', now), 5) === null && pick(row('901', '10:21', now), 5) === kst(day, '10:21').getTime())
  check('🔴 고정 글은 후보가 아니다(댓글이 많아도) · 창 판정에서도 빠진다',
    pick(row('1011', '11:50', now, { sourcePinned: true }), 30) === null && !inCandidateWindow(row('1011', '11:50', now, { sourcePinned: true }), now.getTime()))
  check('시각을 못 읽은 줄은 후보가 아니다', pick(unknownRow('1012'), 9) === null)
  // 날짜만 아는 줄
  const at01 = kst(day, '01:00')
  const d01 = pick(row('5001', '2026.12.04.', at01), 2, at01)
  check('🔴 01:00 — 어제 날짜만 줄(댓글 2)은 후보 · 순서 점은 그날 구간 가운데(어제 12:00)', d01 === kst('2026-12-04', '12:00').getTime(), iso(d01))
  const at0330 = kst(day, '03:30')
  check('🔴 03:30 — 같은 줄은 어린 끝(00:00)에서 3.5h → 후보 아님', pick(row('5001', '2026.12.04.', at0330), 2, at0330) === null)
  const sameDay = pick({ sourceArticleId: '5002', sourcePinned: false, sourcePostedAt: null, sourcePostedDay: day }, 1, at01)
  check('🔴 어린 끝은 min(그날 끝, 목록 시각) — 오늘 날짜만 줄을 01:00 에 보면 순서 점은 00:30', sameDay === kst(day, '00:30').getTime(), iso(sameDay))
  // 후보의 시작점 = max(지금 − N, 앞 목록 시각) — 2026-12-29. 앞 목록은 11:50:40 에 봤다(분으로 내리면 11:50)
  const prevAt = new Date(kst(day, '11:50').getTime() + 40_000)
  check('🔴 반례 ① 앞 목록 전 글은 댓글이 있어도 후보가 아니다 · 뒤 글은 후보다',
    pick(row('1101', '11:49', now), 9, now, prevAt) === null && pick(row('1102', '11:51', now), 1, now, prevAt) === kst(day, '11:51').getTime())
  check('🔴 반례 ② 앞 목록이 없으면 N 이다 — 10:21 글이 후보', pick(row('1101', '10:21', now), 1, now, null) === kst(day, '10:21').getTime())
  check('🔴 반례 ③ 앞 목록이 N 보다 오래되면 N 이다 — 창을 넓히지 않는다(10:20 밖 · 10:21 안)',
    pick(row('1101', '10:20', now), 9, now, kst(day, '08:00')) === null && pick(row('1102', '10:21', now), 9, now, kst(day, '08:00')) !== null)
  check('🔴 반례 ④ 쪽 넘김 · 후보의 바깥 창은 앞 목록과 무관하다 — 앞 목록 전 글뿐인 쪽도 N 안이면 다음 쪽을 읽는다',
    pick(row('1101', '11:30', now), 9, now, prevAt) === null && inCandidateWindow(row('1101', '11:30', now), now.getTime())
      && readNextPage({ pageRows: [row('1101', '11:30', now), row('1100', '10:40', now)], page: 1, maxPages: 6, listedAtMs: now.getTime() }))
  check('🔴 반례 ⑤ 게시 분이 앞 목록 분과 같으면 후보다(11:50 글 · 11:50:40 목록)',
    pick(row('1101', '11:50', now), 1, now, prevAt) === kst(day, '11:50').getTime())
  check('🔴 반례 ⑧ 앞 목록 때 댓글 0 이던 글은 지금 5여도 후보가 아니다',
    pick(row('1101', '11:40', now), 0, prevAt) === null && pick(row('1101', '11:40', now), 5, now, prevAt) === null)
  check('🔴 반례 ⑨ 날짜만 줄은 어린 끝으로 견준다 — 01:00 에 어제 줄: 앞 목록 23:50 이면 후보 · 00:20 이면 아니다 · 오늘 줄은 늘 뒤다',
    pick(row('5001', '2026.12.04.', at01), 2, at01, kst('2026-12-04', '23:50')) === d01
      && pick(row('5001', '2026.12.04.', at01), 2, at01, kst(day, '00:20')) === null
      && pick({ sourceArticleId: '5002', sourcePinned: false, sourcePostedAt: null, sourcePostedDay: day }, 1, at01, kst(day, '00:20')) !== null)
  const exact = (id: string, d: string, hm: string): ListRowTiming =>
    ({ sourceArticleId: id, sourcePinned: false, sourcePostedAt: kst(d, hm).toISOString(), sourcePostedDay: null })
  const between = planAutoFetch([
    { sourceArticleId: '7003', flags: [], postedOrderAt: iso(listRowSpanOf(exact('7003', '2026-12-04', '11:00'), at01.getTime())!.orderMs) },
    { sourceArticleId: '7002', flags: [], postedOrderAt: iso(d01) },
    { sourceArticleId: '7001', flags: [], postedOrderAt: iso(listRowSpanOf(exact('7001', '2026-12-04', '13:00'), at01.getTime())!.orderMs) },
  ], { max: 10 })
  check('🔴 날짜만 줄은 구간 가운데로 정확한 시각 줄 사이에 선다(13:00 → 날짜만 → 11:00)', between.picked.join() === '7001,7002,7003', between.picked.join())

  // 수집기와 같은 길 — 목록 줄 → pickCandidateOf → planAutoFetch(postedOrderAt) → picked 순서로 연다
  const listed: { r: ListRowTiming; c: number | null }[] = [
    { r: row('1200', '13:00', now), c: 0 }, // 댓글 0 → 빠짐
    { r: row('1190', '12:40', now), c: null }, // 못 읽음 → 빠짐
    { r: row('1180', '12:30', now), c: 1 },
    { r: row('1170', '12:30', now), c: 7 }, // 같은 시각 → 글 번호
    { r: row('1160', '11:00', now), c: 40 }, // 댓글 수 그대로는 순서에 없다(자리를 모르면 시각 순서)
    { r: row('1150', '07:00', now), c: 99 }, // 창 밖
    { r: row('1140', '12:10', now, { sourcePinned: true }), c: 9 }, // 고정 글
  ]
  const inputs: AutoFetchInput[] = listed.flatMap(({ r, c }) => {
    const at = pick(r, c)
    return at === null ? [] : [{ sourceArticleId: r.sourceArticleId, flags: [], postedOrderAt: iso(at) }]
  })
  const plan = planAutoFetch(inputs, { max: 10 })
  check('🔴 후보 = 댓글 ≥1 · N 안 · 고정 아님 · 자리를 모르면 순서 = 게시 최신 → 글 번호(댓글 수 그대로는 순서에 없다)', plan.picked.join() === '1170,1180,1160', plan.picked.join())
  check('🔴 몫이 순위의 앞을 자른다', planAutoFetch(inputs, { max: 2 }).picked.join() === '1170,1180')
  check('🔴 반응 자리가 큰 글을 먼저 연다 — 더 먼저 게시됐어도 · 자리를 모르면 0.5 · 몫은 그 순서의 앞을 자른다', (() => {
    const rs: AutoFetchInput[] = [
      { sourceArticleId: '4001', flags: [], reaction: 0.4, postedOrderAt: kst(day, '12:50').toISOString() },
      { sourceArticleId: '4002', flags: [], postedOrderAt: kst(day, '12:00').toISOString() },
      { sourceArticleId: '4003', flags: [], reaction: 0.95, postedOrderAt: kst(day, '09:00').toISOString() },
      { sourceArticleId: '4004', flags: [], reaction: 1, postedOrderAt: null },
    ]
    return planAutoFetch(rs, { max: 10 }).picked.join() === '4003,4002,4001,4004' && planAutoFetch(rs, { max: 1 }).picked.join() === '4003'
  })())
  check('🔴 자리가 같으면 더 늦게 게시된 글이 먼저다(글 번호가 작아도)',
    planAutoFetch([
      { sourceArticleId: '2001', flags: [], postedOrderAt: kst(day, '10:00').toISOString() },
      { sourceArticleId: '2002', flags: [], postedOrderAt: kst(day, '11:00').toISOString() },
    ], { max: 10 }).picked.join() === '2002,2001')
  check('게시 시각을 모르는 줄은 맨 뒤',
    planAutoFetch([
      { sourceArticleId: '3001', flags: [], postedOrderAt: null },
      { sourceArticleId: '3002', flags: [], postedOrderAt: kst(day, '08:00').toISOString() },
    ], { max: 10 }).picked.join() === '3002,3001')
  check('🔴 계획에 따로 여는 순서가 없다 — 본문은 picked 순서로 연다', Object.keys(plan).sort().join() === 'picked,skipped', Object.keys(plan).join())
  check('🔴 순위는 공개 쪽과 같은 정렬 하나(`sortBySourceRank` · 반응 자리 → 게시 순서 점 → 글 번호) — 따로 비교 함수가 없다',
    /const ordered = sortBySourceRank\(rows, \(r\) => \(\{ reaction: r\.reaction, latestAtMs: postedMsOf\(r\), tieBreak: r\.sourceArticleId \}\)\)/.test(SUPPLY)
      && !/\.sort\(/.test(SUPPLY) && !/compareEarlyComments|perHour|openOrder/.test(SUPPLY))
  check('🔴 수집기가 본문을 고른 순서(plan.picked)로 연다 · 뒤집지 않는다',
    /for \(const \[idx, id\] of plan\.picked\.entries\(\)\)/.test(COLLECTOR) && !/openOrder/.test(COLLECTOR)
      && (() => {
        // 고르기 ~ 본문 열기 사이에 순서를 바꾸는 손이 없다
        const seg = COLLECTOR.slice(COLLECTOR.indexOf('const plan = planAutoFetch('), COLLECTOR.indexOf('detailRequests += 1'))
        return seg.length > 0 && !/\.reverse\(\)|\.sort\(|toReversed|toSorted/.test(seg)
      })())
  check('🔴 수집기가 후보를 고르는 한 줄로 정한다 — 댓글을 못 읽은 줄은 null 로 넘긴다',
    /const at = pickCandidateOf\(\{/.test(COLLECTOR)
      && /commentCount: r\.sourceCommentCountRead \? r\.sourceCommentCount : null,\s*\}, listedAtMs, previousListedAtMs\)/.test(COLLECTOR)
      && /const listedAtMs = Date\.parse\(listedAtIso\)/.test(COLLECTOR)
      && /const pool = eligible\.filter\(\(r\) => orderAt\.has\(r\.sourceArticleId\)\)/.test(COLLECTOR))
  check('🔴 수집기가 반응 자리를 공급과 같은 길(목록 관측 → `evidenceMaterialFor` → `reactionPlaceOf`)로 내 planAutoFetch 에 넘긴다',
    /observed = readListObservations\(DATA_DIR, new Date\(listedAtMs\)\)/.test(COLLECTOR)
      && /const m = evidenceMaterialFor\(observed, \{/.test(COLLECTOR) && /return reactionPlaceOf\(ev\)/.test(COLLECTOR)
      && /reaction: reactionOf\(r\),/.test(COLLECTOR) && !/commentsPct|viewsPct/.test(COLLECTOR))
  check('🔴 수집기가 순서 점을 planAutoFetch 에 넘기고 몫만 준다',
    /postedOrderAt: new Date\(orderAt\.get\(r\.sourceArticleId\)!\)\.toISOString\(\)/.test(COLLECTOR) && /\{ max: q\.quota \}/.test(COLLECTOR)
      && !/postedFrom|earlyCandidateOf|candidateWindowOf|isNewSince|postedAfterOf/.test(COLLECTOR))
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 몫 — 목록은 계정 몫 밖 · 계정 하루 ≤ 300 · 어제 기록은 예약 · ok · 어제만')
// ─────────────────────────────────────────────────────────
{
  const ceilings = COLLECT_SOURCES.map((s) => detailCeilingPerDay(s))
  const members = COLLECT_SOURCES.map((s) => CYCLES.length * overheadPerCycle(s) + memberChecksPerDay(s))
  check('🔴 바퀴 몫에 목록이 없다(회원 확인만)', COLLECT_SOURCES.every((s) => overheadPerCycle(s) === (s.memberCheck === 'everyCycle' ? 1 : 0)))
  // (2026-12-07 23:50 바퀴) 바퀴마다 회원 확인하는 출처 B · C 가 하루 한 번씩 더 확인한다 — 계정 합 300 은 그대로 · 본문 272 → 270
  check('🔴 계정 본문 상한 270(출처 A 109 · B 66 · C 56 · D 39) + 회원 확인 30 = 300',
    ceilings.join() === '109,66,56,39' && members.reduce((a, b) => a + b, 0) === 30
      && ceilings.reduce((a, b) => a + b, 0) + members.reduce((a, b) => a + b, 0) === ACCOUNT_DAILY_REQUESTS,
    `${ceilings.join()} · 회원 ${members.join()}`)
  check('로그인 없는 창 하루 상한 = 14바퀴 × 쪽 상한(출처 A 84 · 나머지 28)', CYCLES.length === 14 && COLLECT_SOURCES.map(listDailyRequestsOf).join() === '84,28,28,28')
  check('🔴 목록 source 는 SOURCE_IDS(계정 합 · 공급 원천) 밖이다',
    COLLECT_SOURCES.every((s) => !(SOURCE_IDS as readonly string[]).includes(listSourceIdOf(s.id))) && SOURCE_IDS.length === COLLECT_SOURCES.length)

  // 14바퀴 모의 — 실제 보호장치(임시 장부)로 목록 · 회원 확인 · 본문을 보낸다
  const dir = mkdtempSync(join(tmpdir(), 'crawl2-quota-'))
  setGuardRoot(dir)
  try {
    const day = '2026-12-06'
    const ok = async (): Promise<{ status: () => number }> => ({ status: () => 200 })
    const perCafe = new Map<string, { list: number; body: number; member: number }>()
    const perCycle: number[] = []
    // 회차마다 후보가 넘친다고 둔다(가장 바쁜 날) — 바퀴 몫은 자리 × k 가 자르고, 하루 상한은 천장이다
    for (const [ci, c] of CYCLES.entries()) {
      let readLeft = cycleReadTarget(ci)
      let cycleBodies = 0
      for (const [si, s] of COLLECT_SOURCES.entries()) {
        const at = new Date(kst(day, '00:00').getTime() + c.minute * 60_000 + COLLECT_SOURCES.indexOf(s) * 60_000)
        const acc = sourceIdOf(s.id)
        const list = listSourceIdOf(s.id)
        const tally = perCafe.get(s.id) ?? { list: 0, body: 0, member: 0 }
        for (let p = 0; p < s.maxListPages; p += 1) { await guardedNavigate({ url: 'u', source: list, now: () => at, goto: ok }); tally.list += 1 }
        const memberNow = s.memberCheck === 'everyCycle' || ci === 0
        if (memberNow) { await guardedNavigate({ url: 'h', source: acc, now: () => at, goto: ok }); tally.member += 1 }
        const q = cycleDetailQuota({
          dailyLimit: s.dailyRequests, usedToday: readGuard(acc, at).requestsToday,
          accountLimit: ACCOUNT_DAILY_REQUESTS, accountUsedToday: accountUsedToday(at),
          cyclesAfter: cyclesAfterMinute(c.minute + 1), overheadPerCycle: overheadPerCycle(s),
          newCount: 120, readShare: cafeReadShare({ readLeft, cafesLeft: COLLECT_SOURCES.length - si }),
        })
        for (let i = 0; i < q.quota; i += 1) { await guardedNavigate({ url: 'b', source: acc, now: () => at, goto: ok }); tally.body += 1 }
        readLeft = Math.max(0, readLeft - q.quota)
        cycleBodies += q.quota
        perCafe.set(s.id, tally)
      }
      perCycle.push(cycleBodies)
    }
    const end = kst(day, '23:59')
    const accTotal = accountUsedToday(end)
    const bodies = [...perCafe.values()].reduce((n, t) => n + t.body, 0)
    console.log(`     모의(가장 바쁜 날 · 후보 넘침): ${[...perCafe].map(([id, t]) => `${id} 목록 ${t.list} · 회원 ${t.member} · 본문 ${t.body}`).join(' / ')} · 계정 ${accTotal}`)
    check('🔴 14바퀴 모의 — 계정 하루 ≤ 300 · 목록 요청은 계정 합에 안 들어간다', accTotal <= ACCOUNT_DAILY_REQUESTS
      && accTotal === [...perCafe.values()].reduce((n, t) => n + t.body + t.member, 0), String(accTotal))
    check('🔴 카페마다 계정 창 ≤ dailyRequests · 목록 ≤ 바퀴 수 × 쪽 상한',
      COLLECT_SOURCES.every((s) => readGuard(sourceIdOf(s.id), end).requestsToday <= s.dailyRequests
        && readGuard(listSourceIdOf(s.id), end).requestsToday <= listDailyRequestsOf(s)))
    check('🔴 바퀴마다 본문 = 그 바퀴 R(자리 × k) — 후보가 넘쳐도 더 읽지 않는다',
      perCycle.every((n, i) => n === cycleReadTarget(i)), perCycle.join(' '))
    check('🔴 하루 본문 = 129(d50 바퀴 자리 × 2.5 올림 합 · 2026-12-17 3판 weight) — 옛 하루 예산 비례(270 근처)의 절반 아래', bodies === 129, String(bodies))
  } finally {
    resetGuardRoot()
    rmSync(dir, { recursive: true, force: true })
  }

  check('🔴 수집기가 회차 기록에 고르는 방식(selection)을 남기지 않는다',
    /markRun\(\{ listFallback: phase\.listFallback, listPages: phase\.pagesRead \}\)/.test(COLLECTOR)
      && !/\bselection\b/.test(COLLECTOR)
      && !/\bselection\b/.test(strip(readFileSync('src/lib/collect-run-record.ts', 'utf8'))))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 로그인 없는 창 — storageState 0 · 두 창 · 차단기 묶음 · 목록 막힘이면 그 회차만 같은 게시판 계정 창 1쪽')
// ─────────────────────────────────────────────────────────
type FakePage = { id: string; goto: (u: string) => Promise<{ status: () => number }>; url: () => string }
const makeBrowser = () => {
  const contexts: Record<string, unknown>[] = []
  const pages: FakePage[] = []
  const browser: LaneBrowser<FakePage> = {
    newContext: async (o) => {
      contexts.push(o)
      return { newPage: async () => { const p: FakePage = { id: `p${pages.length}`, goto: async () => ({ status: () => 200 }), url: () => 'https://cafe.naver.com/x' }; pages.push(p); return p } }
    },
  }
  return { browser, contexts, pages }
}
{
  const e = makeBrowser()
  const lp = await openLanePages(e.browser, { sessionPath: '/s.json' })
  check('🔴 늘 창 둘 — 목록 창 context 에 storageState 가 없다 · 계정 창에는 있다',
    e.contexts.length === 2 && e.contexts.filter((o) => 'storageState' in o).length === 1
      && e.contexts.some((o) => !('storageState' in o)), JSON.stringify(e.contexts))
  check('🔴 두 창이 같은 page 를 쓰지 않는다', lp.listPage !== lp.accountPage)
  check('수집기 본문 · 회원 확인은 계정 창 · 계정 장부로 연다',
    /await open\(accountPage, ARTICLE_URL\(CAFE_ID, id\), GUARD_SOURCE\)/.test(COLLECTOR)
      && /await open\(accountPage, CAFE_HOME_URL\(CAFE_ID\), GUARD_SOURCE\)/.test(COLLECTOR)
      && /readArticleBody\(accountPage\)/.test(COLLECTOR))
  const probe = COLLECTOR.slice(COLLECTOR.indexOf('async function listProbe'), COLLECTOR.indexOf('function readPreviousList'))
  check('🔴 --list-probe 는 로그인 없는 창 목록만 — 계정 창 · 회원 확인 · 본문 · 파일 쓰기 0',
    probe.length > 0 && /openAnonymousPage\(browser\)/.test(probe) && /open\(page, url, LIST_GUARD_SOURCE\)/.test(probe)
      && !/openLanePages|storageState|sessionPath|ARTICLE_URL|CAFE_HOME_URL|\bGUARD_SOURCE\b|writeJsonl|appendRunRecord|appendDetailLedger|markRun/.test(probe.replace(/LIST_GUARD_SOURCE/g, 'L')))
  check('🔴 --list-probe 는 정기 회차와 같은 고르는 한 줄로 센다', /pickCandidateOf\(/.test(probe) && /inCandidateWindow\(/.test(probe))
  check('🔴 --list-probe 실패는 알림 · 회차 기록 없이 exit 1 — 하루 한 번 알림 키를 확인 실행이 쓰지 않는다',
    !/notifySessionAlert|finishRun|fail\(/.test(probe) && (() => {
      // 바깥 catch(마지막 catch ~ finally) 가 던지지 않고 exit 1 로 끝내야 한다
      const outer = probe.slice(probe.lastIndexOf('} catch (e) {'), probe.lastIndexOf('} finally {'))
      return outer.length > 0 && /process\.exitCode = 1/.test(outer) && !/\bthrow\b/.test(outer)
    })())
  check('--list-probe 는 live 갈래 맨 앞에서 끝난다(회차 기록 · 세션 판정 앞)',
    COLLECTOR.indexOf('if (LIST_PROBE) {') > 0 && COLLECTOR.indexOf('if (LIST_PROBE) {') < COLLECTOR.indexOf('runId: runIdOf(OPEN_ISO)')
      && COLLECTOR.indexOf('if (LIST_PROBE) {') < COLLECTOR.indexOf('const sv = judgeSession('))
}

/** 목록 단계 한 회차 — 실제 보호장치(임시 장부) · 가짜 page. 목록 줄은 전부 같은 게시 라벨이다 */
async function phaseRun(o: {
  listStatus?: number
  listUrlAfter?: string
  listItems?: number
  /** 목록 줄의 게시 라벨 — 기본 13:00(13:20 에 본 목록 · 창 안) */
  label?: string
  pre?: (now: Date) => Promise<void>
}) {
  const now = kst('2026-12-06', '13:20')
  const calls: { page: string; source: GuardSourceId; url: string }[] = []
  let member = 0
  const listPage: FakePage = { id: 'list', goto: async () => ({ status: () => o.listStatus ?? 200 }), url: () => o.listUrlAfter ?? 'https://cafe.naver.com/x' }
  const accountPage: FakePage = { id: 'account', goto: async () => ({ status: () => 200 }), url: () => 'https://cafe.naver.com/x' }
  await o.pre?.(now)
  const navigate = async (page: FakePage, url: string, source: GuardSourceId): Promise<void> => {
    await guardedNavigate({ url, source, now: () => now, goto: async (u) => { calls.push({ page: page.id, source, url: u }); return page.goto(u) } })
    if (isLoginWallUrl(page.url())) throw new LoginWallStop(url)
  }
  const items = (n: number, lane: CollectLane): NaverListItem[] => Array.from({ length: n }, (_, i) => ({
    sourceArticleId: String(9000 - i), sourceUrl: 'u', originalTitle: 't', sourceCommentCount: 1, sourceCommentCountRead: true,
    sourcePostedLabel: o.label ?? '13:00', sourceViewCount: 10, sourceBoardName: lane.boardLabel, sourcePinned: false, sourceMenuId: lane.menuId,
  }))
  let err: unknown = null
  let res: Awaited<ReturnType<typeof runListPhase<FakePage>>> | null = null
  try {
    res = await runListPhase<FakePage>({
      cafe: miz, listPage, accountPage, navigate,
      readList: async (page, _p, lane) => ({ items: page.id === 'list' ? items(o.listItems ?? 3, lane) : items(3, lane), probes: [] }),
      timingOf: (i) => ({ sourceArticleId: i.sourceArticleId, sourcePinned: i.sourcePinned, sourcePostedAt: parsePostedLabel(i.sourcePostedLabel, now), sourcePostedDay: null }),
      memberCheck: async () => { member += 1; await navigate(accountPage, 'https://cafe.naver.com/home', sourceIdOf(miz.id)) },
      now: () => now, pause: async () => {}, log: () => {}, timedOut: () => false,
    })
  } catch (e) { err = e }
  return { res, err, calls, member }
}
const withGuard = async <T,>(fn: () => Promise<T>): Promise<T> => {
  const dir = mkdtempSync(join(tmpdir(), 'crawl2-guard-'))
  setGuardRoot(dir)
  try { return await fn() } finally { resetGuardRoot(); rmSync(dir, { recursive: true, force: true }) }
}
const openBreaker = async (source: GuardSourceId, now: Date): Promise<void> => {
  await settleRequest(source, now, { ok: false, cls: 'FORBIDDEN' })
}
{
  check('전제 — 미즈넷 쪽 상한 2 · 게시판 771', miz.maxListPages === 2 && miz.menuId === '771')
  const normal = await withGuard(() => phaseRun({}))
  const listCalls = normal.calls.filter((c) => c.page === 'list')
  check('🔴 목록은 list 창 · navercafe-list 장부 · size=50 · 표의 게시판 · 그 뒤 회원 확인(계정 창)',
    normal.res !== null && normal.calls[0]!.page === 'list' && listCalls.every((c) => c.source === 'navercafe-list:miznett'
      && c.url.endsWith(`&size=${LIST_PAGE_SIZE}`) && c.url.includes('/menus/771?'))
      && normal.calls.at(-1)!.page === 'account' && normal.calls.at(-1)!.source === 'navercafe:miznett' && normal.member === 1
      && normal.res.lane.listContext === 'anonymous' && !normal.res.lane.listOnAccount && normal.res.listFallback === null,
    JSON.stringify(normal.calls))
  check('🔴 쪽이 전부 창 안이면 쪽 상한(2)까지 읽는다', normal.res?.pagesRead === 2 && listCalls.length === 2
    && listCalls[1]!.url.includes('page=2&'), JSON.stringify(listCalls))
  const stale = await withGuard(() => phaseRun({ label: '06:00' }))
  check('🔴 쪽에 창 밖 글(06:00 · 7h20m)이 있으면 1쪽에서 멈춘다', stale.res?.pagesRead === 1
    && stale.calls.filter((c) => c.page === 'list').length === 1, JSON.stringify(stale.calls))
  const listOpen = await withGuard(() => phaseRun({ pre: (now) => openBreaker('navercafe-list:miznett', now) }))
  check('🔴 목록 차단기 열림 → 회원 확인 · 계정 요청 0(대체하지 않는다)',
    listOpen.err instanceof GuardedNavigationError && listOpen.err.phase === 'reserve' && listOpen.member === 0 && listOpen.calls.length === 0,
    `${String(listOpen.err)} · 호출 ${listOpen.calls.length}`)
  const accOpen = await withGuard(() => phaseRun({ pre: (now) => openBreaker('navercafe:miznett', now) }))
  check('🔴 계정 차단기 열림 → 목록 요청 0', accOpen.err instanceof GuardedNavigationError && accOpen.calls.length === 0 && accOpen.member === 0,
    `${String(accOpen.err)} · 호출 ${accOpen.calls.length}`)
  const wall = await withGuard(() => phaseRun({ listUrlAfter: 'https://nid.naver.com/nidlogin.login' }))
  const wallAccountList = wall.calls.filter((c) => c.page === 'account' && c.url.includes('/menus/'))
  check('🔴 목록 막힘(로그인 화면) → 그 회차만 같은 게시판(771)을 계정 창 · 계정 장부로 1쪽 + LIST_ANON_BLOCKED',
    wall.err === null && wall.res?.listFallback === 'LIST_ANON_BLOCKED' && wall.res.lane.listContext === 'account' && wall.res.lane.listOnAccount
      && wall.res.lane.menuId === '771' && wall.res.lane.maxListPages === 1 && wall.res.pagesRead === 1 && wall.member === 1
      && wallAccountList.length === 1 && wallAccountList[0]!.source === 'navercafe:miznett'
      && wallAccountList[0]!.url === `https://cafe.naver.com/f-e/cafes/${miz.cafeNo}/menus/771?viewType=L&page=1&size=${LIST_PAGE_SIZE}`,
    `${String(wall.err)} · ${JSON.stringify(wall.calls)}`)
  check('🔴 대체 길은 쪽이 전부 창 안이어도 1쪽에서 멈춘다(계정 창 몫)', !wall.calls.some((c) => c.page === 'account' && c.url.includes('page=2')))
  check('🔴 LIST_ANON_BLOCKED 는 실패 코드가 아니다 — 세션 실패(LOGIN_WALL)로 기록 · 알림하지 않는다',
    /listFallback: phase\.listFallback/.test(COLLECTOR) && !/failureCodeOf\([^)]*LIST_ANON/.test(COLLECTOR)
      && failureCodeOf({ blockedBy: null, loginWall: false, message: 'LIST_ANON_BLOCKED' }) !== 'LOGIN_WALL'
      && /if \(e instanceof LoginWallStop\) return '로그인 화면'/.test(LANE))
  const empty = await withGuard(() => phaseRun({ listItems: 0 }))
  check('목록 막힘(빈 목록) → 계정 창 대체', empty.res?.listFallback === 'LIST_ANON_BLOCKED' && empty.res.items.length === 3 && empty.res.lane.listContext === 'account')
  const once429 = await withGuard(() => phaseRun({ listStatus: 429 }))
  check('429 한 번(차단기 아직 닫힘) → 계정 창 대체가 돈다', once429.res?.listFallback === 'LIST_ANON_BLOCKED' && once429.calls.some((c) => c.page === 'account' && c.url.includes('/menus/771?')))
  const forbidden = await withGuard(() => phaseRun({ listStatus: 403 }))
  check('🔴 403(목록 차단기 열림) → 대체 요청도 보호장치가 막는다 · 계정 요청 0',
    forbidden.err instanceof GuardedNavigationError && forbidden.err.blockedBy === 'FORBIDDEN'
      && forbidden.calls.filter((c) => c.page === 'account').length === 0, `${String(forbidden.err)} · ${JSON.stringify(forbidden.calls)}`)
  const g = newGuardState('navercafe:miznett', '2026-12-06')
  const sib = recordFailure(newGuardState('navercafe-list:miznett', '2026-12-06'), 'RATE_LIMIT', 0)
  check('429 차단기(2회 연속)도 두 창이 같이 본다', !canRequest(g, 1, { sibling: recordFailure(sib, 'RATE_LIMIT', 0) }).ok && canRequest(g, 1, { sibling: sib }).ok)
  check('목록 창은 계정 합을 보지 않는다(계정 300 다 써도 목록은 연다)', /isSourceId\(source\) \? \{ accountUsedToday/.test(strip(readFileSync('scripts/lib/collect-guard-store.mts', 'utf8'))))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 인기글 레인 없음(이번 PR)')
// ─────────────────────────────────────────────────────────
check('수집기 · 목록 단계에 인기글 요청이 없다', !/popular|WeeklyPopular|fromPopular/i.test(COLLECTOR + LANE))
check('카페 표에 popularLane 칸이 없다', !/popularLane/.test(readFileSync('src/lib/collect-sources.ts', 'utf8')))

// ─────────────────────────────────────────────────────────
console.log('\n⑥ A — 사진 글은 수로만 가른다(낱말 규칙 · 세 번째 갈래는 지웠다 · 사진 물음은 판정 v6 한 곳)')
// ─────────────────────────────────────────────────────────
{
  const vis = (title: string, body: string, imageCount: number, qualityFlags: string[] = []): boolean =>
    safetyFilter({ title, body, imageCount, qualityFlags }).reasons.some((x) => x.code === 'visualDependent')
  const q100 = '이거 무슨 꽃인지 아시는 분 계세요? 산책하다가 길가에 예쁘게 피어 있어서 한 장 찍어 왔는데 이름을 도무지 모르겠어요. 색이 참 곱고 향도 은은하네요.'
  check('사진 1 · 25자 → visualDependent(사진 1+ · 30자 미만 · 수로 확실한 것)', vis('점심', '오늘 점심 먹은 거예요 맛있었어요 진짜로', 1))
  check('🔴 사진 1 · imageLikelyBody(50자 미만 · 2줄 이하) → visualDependent', vis('색', '색이 너무 예쁘게 나왔어요. 다들 어떠세요? 저는 좋아요', 1, ['imageLikelyBody']))
  check('🔴 사진 0 · imageLikelyBody 짧은 글 → 통과(사진 없는 짧은 글을 「사진 의존」이라는 틀린 사유로 버리지 않는다)',
    !vis('하소연', '오늘 너무 피곤하네요. 다들 어떠세요? 저는 좀 쉬어야겠어요', 0, ['imageLikelyBody']))
  check('🔴 사진 1 · 「이거 무슨 …」 물음 100자 안팎 → 원천 필터는 통과(판정이 「사진 없이 읽히는가」를 묻는다)', !vis('꽃 이름', q100, 1), String(q100.length))
  check('🔴 낱말(「이 사진」「글씨체」「이미지」)로 버리지 않는다', !vis('이 사진 보세요', '이미지 관리 이야기예요. 글씨체 바꾸는 법도 궁금하고요. 요즘 다들 어떻게 하시나 싶어서 적어 봐요. 저는 동네 문화센터에서 배우고 있어요.', 0))
  const lib = strip(readFileSync('scripts/lib/micro-seed-safety-filter.mts', 'utf8'))
  check('🔴 낱말 규칙 · 세 번째 갈래가 없다', !/VISUAL_DEPENDENT|shortPhotoQuestionOf|VISUAL_SHORT_PHOTO/.test(lib))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 공지 줄 — 공백 종류 맞추기 · 두 회차에서 배운 해시 · 30일 · 글자 저장 0')
// ─────────────────────────────────────────────────────────
{
  const salt = 'crawl2-check-salt-0123456789abcdef'
  const notice = '※ 광고 · 홍보 글은 통보 없이 삭제됩니다 ※'
  const t0 = kst('2026-12-05', '08:20')
  const run = (book: NoticeHashBook | null, runId: string, now: Date, bodies: string[]) =>
    stripCafeNoticeLinesWithBook(bodies.map((body, i) => ({ id: `${runId}-${i}`, body })), book, { salt, runId, now })
  const r1 = run(emptyNoticeBook(), 'r1', t0, [`첫 글 이야기\n${notice}`, `두 번째 글\n${notice}`, `세 번째\n${notice}`])
  check('회차 규칙으로 걸린 줄은 그 회차에서 지운다 · 장부에 후보로 남는다(글자 0)',
    r1.removedLines === 3 && r1.book!.entries.length === 1 && r1.book!.entries[0]!.runs.join() === 'r1'
      && !JSON.stringify(r1.book).includes('광고'))
  const oneRun = run(r1.book, 'r2', new Date(t0.getTime() + H), [`글 하나\n${notice}`, '글 둘 — 공지 없음'])
  check('🔴 한 회차에서만 걸린 줄 → 다음 회차에 안 지움(배우지 않았다)', oneRun.removedLines === 0 && oneRun.removedByHash === 0)
  const r2 = run(r1.book, 'r2', new Date(t0.getTime() + 2 * H), [`넷째 글\n${notice}`, `다섯째 글\n${notice}`])
  const r3 = run(r2.book, 'r3', new Date(t0.getTime() + 4 * H), [`여섯째 글\n${notice}`, '일곱째 글 — 공지 없음'])
  check('🔴 2편 중 1편에만 고정 문구 + 두 회차에서 배운 해시 → 지움', r3.removedByHash === 1 && !r3.bodies[0]!.includes('광고'), JSON.stringify(r3.book))
  const lastSeen = r2.book!.entries[0]!.lastSeen
  check('해시로만 지운 줄은 「마지막 본 날」을 바꾸지 않는다', r3.book!.entries[0]!.lastSeen === lastSeen)
  const later = run(r3.book, 'r4', new Date(Date.parse(lastSeen) + (NOTICE_HASH_TTL_DAYS + 1) * 86_400_000), [`늦은 글\n${notice}`, '다른 글'])
  check('🔴 해시로만 지운 줄은 30일 뒤 사라진다', later.removedByHash === 0 && later.book!.entries.length === 0, JSON.stringify(later.book))
  check('🔴 NBSP · 전각 공백이 섞인 같은 줄 → 같은 줄', lineKey('공지 사항  입니다　') === lineKey('공지 사항 입니다')
    && run(emptyNoticeBook(), 'n1', t0, ['가\n공지 사항 입니다', '나\n공지 사항 입니다']).removedLines === 2)
  const single = run(r2.book, 'r5', new Date(t0.getTime() + 5 * H), ['한 편에만 있는 줄 — 그냥 내 말', '다른 글'])
  check('배운 적 없는 한 편 줄 → 안 지움', single.removedLines === 0)
  const noSalt = stripCafeNoticeLinesWithBook([{ id: 'a', body: `x\n${notice}` }, { id: 'b', body: 'y' }], r2.book, { salt: null, runId: 'q', now: t0 })
  check('소금이 없으면 장부를 쓰지 않는다(옛 동작)', noSalt.book === null && noSalt.removedByHash === 0)
  check('🔴 수집기가 장부를 읽고 이어 쓴다', /stripCafeNoticeLinesWithBook\(/.test(COLLECTOR) && /writeJsonAtomic\(noticeBookPath, noticeStrip\.book\)/.test(COLLECTOR)
    && /cafe-notice-lines-\$\{CAFE_ID\}\.json/.test(COLLECTOR))
}


// ─────────────────────────────────────────────────────────
console.log('\n⑧ 한 줄 — 고르는 방식 칸이 없다 · 길은 표의 길과 막힌 회차의 계정 창 1쪽 둘뿐 · 자리를 모르면 순위는 게시 최신순 그대로')
// ─────────────────────────────────────────────────────────
{
  check('🔴 카페 표에 고르는 방식(selection) · 되돌림(newest) 칸이 없다',
    COLLECT_SOURCES.every((s) => !('selection' in s) && !('newest' in s)))
  check('🔴 표의 길 = 로그인 없는 창 · 표의 게시판 · 50줄 쪽 · 쪽 상한', COLLECT_SOURCES.every((s) => {
    const lane = laneOf(s)
    return boardListUrl({ cafeNo: s.cafeNo, menuId: lane.menuId, pageSize: lane.pageSize }, 1)
      === `https://cafe.naver.com/f-e/cafes/${s.cafeNo}/menus/${s.menuId}?viewType=L&page=1&size=50`
      && lane.maxListPages === s.maxListPages && lane.listContext === 'anonymous' && !lane.listOnAccount && lane.boardLabel === s.boardLabel
  }))
  check('🔴 대체 길 = 같은 게시판 · 계정 창 · 계정 장부 · 1쪽', COLLECT_SOURCES.every((s) => {
    const f = accountFallbackLaneOf(s)
    return f.menuId === s.menuId && f.boardLabel === s.boardLabel && f.pageSize === LIST_PAGE_SIZE
      && f.maxListPages === 1 && f.listContext === 'account' && f.listOnAccount
  }))
  // origin/main 120fec32 의 planAutoFetch(newest)가 같은 입력에 낸 결과 — 반응 자리를 하나도 모르는 회차(관측 판독 실패)는 이 줄과 같다
  const rows: AutoFetchInput[] = [
    { sourceArticleId: '5101', flags: [], postedOrderAt: '2026-12-05T04:10:00.000Z' },
    { sourceArticleId: '5100', flags: [], postedOrderAt: '2026-12-05T03:40:00.000Z' },
    { sourceArticleId: '5090', flags: [], postedOrderAt: '2026-12-05T02:40:00.000Z' },
    { sourceArticleId: '5080', flags: ['hanjaLanguageFit'], postedOrderAt: '2026-12-05T02:00:00.000Z' },
    { sourceArticleId: '5070', flags: [], postedOrderAt: '2026-12-05T01:40:00.000Z', alreadyInVault: true },
    { sourceArticleId: '5060', flags: [], postedOrderAt: null },
    { sourceArticleId: '5050', flags: [], postedOrderAt: '2026-12-05T01:40:00.000Z' },
  ]
  const golden: Record<number, { picked: string; skipped: string }> = {
    1: { picked: '5101', skipped: '5100:OVER_MAX,5090:OVER_MAX,5080:SKIP_FLAG,5050:OVER_MAX,5070:ALREADY_IN_VAULT,5060:OVER_MAX' },
    3: { picked: '5101,5100,5090', skipped: '5080:SKIP_FLAG,5050:OVER_MAX,5070:ALREADY_IN_VAULT,5060:OVER_MAX' },
    10: { picked: '5101,5100,5090,5050,5060', skipped: '5080:SKIP_FLAG,5070:ALREADY_IN_VAULT' },
  }
  check('🔴 자리를 모르는 회차의 고르기 · 건너뛰기 = 게시 최신순 고정값(몫 1 · 3 · 10)', [1, 3, 10].every((max) => {
    const p = planAutoFetch(rows, { max })
    return p.picked.join() === golden[max]!.picked && p.skipped.map((x) => `${x.sourceArticleId}:${x.reason}`).join() === golden[max]!.skipped
  }), [1, 3, 10].map((max) => planAutoFetch(rows, { max }).picked.join()).join(' / '))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ fixture 는 실측 꼴을 넘지 않는다 · 카페 표')
// ─────────────────────────────────────────────────────────
{
  const listPage = Array.from({ length: 50 }, (_, i) => ({ comments: [0, 1, 2, 3, 5, 5, 7, 9, 12, 20][i % 10]!, photos: i % 3 === 0 ? 1 : 0 }))
  const sorted = [...listPage.map((x) => x.comments)].sort((a, b) => a - b)
  const median = (sorted[24]! + sorted[25]!) / 2
  const photoShare = listPage.filter((x) => x.photos > 0).length / listPage.length
  check('쪽당 줄 ≤ 50 · 레몬 댓글 중앙 ≈ 5 · 사진 비율 16~59%', listPage.length <= 50 && median === 5 && photoShare >= 0.16 && photoShare <= 0.59,
    `${listPage.length} · ${median} · ${photoShare}`)
  check('카페 표 — 미즈넷은 수다♡일상(771)', miz.menuId === '771')
  check('카페 표 — 쪽 상한 레몬 6 · 나머지 2', COLLECT_SOURCES.map((s) => s.maxListPages).join() === '6,2,2,2')
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
