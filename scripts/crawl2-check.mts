#!/usr/bin/env tsx
/**
 * 🔴 **수집 재설계 검사**(12-05 · 지시서 2판 §3) — 주 레인(로그인 없는 목록 · 쪽 규칙 · 시간당 댓글 순 · 장부 분리) ·
 *    A(사진이 본문인 짧은 글) · 공지 줄 해시 · 되돌림 한 칸.
 *    네트워크 0 · DB 0 · 운영 HOME 0 — 보호장치 장부는 임시 디렉터리(`setGuardRoot`)에만 쓴다. 가짜 browser · 가짜 page.
 *    변이 하네스: `scripts/crawl2-mutation.mts`.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ACCOUNT_DAILY_REQUESTS, candidateWindowOf, COLLECT_SOURCES, cycleDetailQuota, cycleHistoryOf, cyclesAfterMinute,
  detailCeilingPerDay, EARLY_WINDOW_MAX_MS, earlyCandidateOf, expectedLaterNew, findSource, laneOf, listDailyRequestsOf,
  listSourceIdOf, memberChecksPerDay, overheadPerCycle, readNextPage, SOURCE_IDS, sourceIdOf,
  type CollectLane, type CollectSourceRow, type CycleRunLite, type GuardSourceId, type ListMark, type ListRowTiming,
} from '../src/lib/collect-sources'
import { CYCLES } from '../src/lib/cycle-schedule'
import { canRequest, newGuardState, recordFailure } from '../src/lib/collect-guard'
import { failureCodeOf } from '../src/lib/collect-run-record'
import {
  accountUsedToday, guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot, settleRequest,
} from './lib/collect-guard-store.mjs'
import { compareEarlyComments, planAutoFetch, type AutoFetchInput } from './lib/micro-seed-supply.mjs'
import { boardListUrl, isLoginWallUrl, parsePostedLabel, postedDayOfLabel, type NaverListItem } from './lib/micro-seed-navercafe.mjs'
import { LoginWallStop, openLanePages, runListPhase, type LaneBrowser } from './lib/navercafe-list-lane.mjs'
import { safetyFilter, shortPhotoQuestionOf, VISUAL_SHORT_PHOTO_MAX_CHARS } from './lib/micro-seed-safety-filter.mjs'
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
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const COLLECTOR = strip(readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf8'))
const LANE = strip(readFileSync('scripts/lib/navercafe-list-lane.mts', 'utf8'))
const remon = findSource('remonterrace')!
const miz = findSource('miznett')!

/** 목록 줄 — 시각 라벨을 목록을 본 시각 기준으로 푼다(수집기와 같은 함수) */
const row = (id: string, label: string, listedAt: Date, extra: Partial<ListRowTiming> = {}): ListRowTiming => ({
  sourceArticleId: id, sourcePinned: false,
  sourcePostedAt: parsePostedLabel(label, listedAt), sourcePostedDay: postedDayOfLabel(label, listedAt), ...extra,
})
const markAt = (maxArticleId: number, at: Date): ListMark => ({ maxArticleId, listedAt: at.toISOString() })

// ─────────────────────────────────────────────────────────
console.log('\n① 쪽 규칙 — 가장 오래된 일반 글이 후보 창보다 오래되면 멈춘다 · 날짜만 아는 줄은 앞 바퀴 표식')
// ─────────────────────────────────────────────────────────
{
  const day = '2026-12-05'
  const now = kst(day, '13:20')
  const mark = markAt(1000, kst(day, '12:20'))
  const w = candidateWindowOf(now, mark)
  check('낮 바퀴 창 시작 = 앞 바퀴 − 1h (11:20)', w.fromMs === kst(day, '11:20').getTime(), new Date(w.fromMs).toISOString())
  const nextOf = (rows: ListRowTiming[], page = 1, max = 6) =>
    readNextPage({ pageRows: rows, mark, page, maxPages: max, selection: 'early-comments', window: w })
  check('🔴 창 안(가장 오래된 글 11:30) → 다음 쪽', nextOf([row('1050', '13:10', now), row('1040', '12:00', now), row('1030', '11:30', now)]))
  check('🔴 창 밖(가장 오래된 글 11:00) → 멈춤', !nextOf([row('1050', '13:10', now), row('1030', '11:00', now)]))
  check('고정 글은 쪽 판정에서 뺀다', nextOf([row('9', '2020.01.01.', now, { sourcePinned: true }), row('1030', '11:30', now)]))
  check('상한 도달 → 멈춤', !nextOf([row('1050', '13:10', now)], 6, 6))
  check('빈 쪽 → 멈춤', !nextOf([]))
  // 01:00 — 어제 글은 목록에 날짜만 나온다
  const at01 = kst(day, '01:00')
  const mark2220 = markAt(5000, kst('2026-12-04', '22:20'))
  const w01 = candidateWindowOf(at01, mark2220)
  const dateOnlyNew = row('5001', '2026.12.04.', at01)
  check('날짜만 + 표식보다 새 글 → 다음 쪽', readNextPage({ pageRows: [dateOnlyNew], mark: mark2220, page: 1, maxPages: 6, selection: 'early-comments', window: w01 }))
  check('날짜만 + 표식 이하 → 멈춤', !readNextPage({ pageRows: [row('4999', '2026.12.04.', at01)], mark: mark2220, page: 1, maxPages: 6, selection: 'early-comments', window: w01 }))
  check('날짜만 + 표식 없음 → 멈춤', !readNextPage({ pageRows: [dateOnlyNew], mark: null, page: 1, maxPages: 6, selection: 'early-comments', window: candidateWindowOf(at01, null) }))
  // 🆕 01:00 fixture — 전날 22:30 날짜만 줄 + 22:20 표식 → 후보 · 04:00 에 같은 줄(01:00 표식 뒤) → 후보 아님
  const c01 = earlyCandidateOf(dateOnlyNew, w01)
  check('🔴 01:00 — 전날 22:30 날짜만 줄(22:20 표식 뒤)이 후보에 든다', c01 !== null && c01.ageHours >= 1 && c01.ageHours <= 2.7,
    JSON.stringify(c01))
  const at04 = kst(day, '04:00')
  const w04 = candidateWindowOf(at04, markAt(5100, kst(day, '01:00')))
  check('🔴 04:00 — 같은 줄은 01:00 표식 이하라 후보가 아니다', earlyCandidateOf(row('5001', '2026.12.04.', at04), w04) === null)
  // 창 상한 — 앞 목록이 이틀 전이어도 창은 가장 긴 바퀴 간격 + 1h(4h)
  const stale = candidateWindowOf(now, markAt(10, kst('2026-12-03', '13:20')))
  check('🔴 창 시작은 지금 − 4h 보다 이르지 않다(앞 목록이 오래돼도)', stale.fromMs >= now.getTime() - 4 * H && EARLY_WINDOW_MAX_MS === 4 * H,
    `${(now.getTime() - stale.fromMs) / H}h`)
  check('표식이 없으면 창은 쓴 지 3h', candidateWindowOf(now, null).fromMs === now.getTime() - 3 * H)
  // newest 쪽 규칙은 옛 동작 그대로
  check('newest — 쪽이 전부 새 글이면 다음 쪽 · 하나라도 본 글이면 멈춤(옛 규칙)',
    readNextPage({ pageRows: [row('1050', '13:10', now), row('1001', '12:00', now)], mark, page: 1, maxPages: 3, selection: 'newest', window: null })
    && !readNextPage({ pageRows: [row('1050', '13:10', now), row('999', '13:00', now)], mark, page: 1, maxPages: 3, selection: 'newest', window: null }))
}

// ─────────────────────────────────────────────────────────
console.log('\n② 고르기 — 쓴 지 1h 이상 · 후보 창 안 · 시간당 댓글 순 · 본문은 역순으로')
// ─────────────────────────────────────────────────────────
{
  const day = '2026-12-05'
  const now = kst(day, '13:20')
  const w = candidateWindowOf(now, markAt(1000, kst(day, '12:20')))
  check('🔴 쓴 지 0.5h 글은 후보가 아니다', earlyCandidateOf(row('1100', '12:50', now), w) === null)
  check('🔴 낮 바퀴 3.5h 글(09:50)은 후보가 아니다', earlyCandidateOf(row('900', '09:50', now), w) === null)
  const c = earlyCandidateOf(row('1010', '11:50', now), w)
  check('낮 바퀴 1.5h 글은 후보 · 나이 1.5h', c !== null && Math.abs(c.ageHours - 1.5) < 1e-9, JSON.stringify(c))
  const at04 = kst(day, '04:00')
  const w04 = candidateWindowOf(at04, markAt(5100, kst(day, '01:00')))
  const c04 = earlyCandidateOf(row('5101', '00:30', at04), w04)
  check('🔴 04:00 바퀴 00:30 글(3.5h)은 후보', c04 !== null && Math.abs(c04.ageHours - 3.5) < 1e-9, JSON.stringify(c04))
  check('고정 글은 후보가 아니다', earlyCandidateOf(row('1011', '11:50', now, { sourcePinned: true }), w) === null)

  const r = (id: string, comments: number | null, views: number | null, ageHours: number, extra: Partial<AutoFetchInput> = {}): AutoFetchInput => ({
    sourceArticleId: id, score: 0, flags: [], commentCount: comments, viewCount: views, ageHours,
    postedFrom: new Date(now.getTime() - ageHours * H).toISOString(), ...extra,
  })
  const rows = [
    r('a', 6, 100, 2), // 3/h
    r('b', 4, 50, 1), // 4/h
    r('c', 3, 90, 1), // 3/h · 조회 90/h
    r('d', 6, 100, 2, { postedFrom: new Date(now.getTime() - 2 * H + 60_000).toISOString() }), // a 와 동점 · 1분 늦게 씀
    r('e', null, 900, 1.5), // 댓글 못 읽음
    r('f', 0, 10, 3),
  ]
  const plan = planAutoFetch(rows, { max: 10, order: 'early-comments' })
  check('🔴 시간당 댓글 순 · 동점은 조회/h → 최신 · 댓글 미상은 뒤', plan.picked.join() === 'b,c,d,a,f,e', plan.picked.join())
  check('🔴 여는 순서 = 고른 순위의 역순(가장 좋은 글을 마지막에)', plan.openOrder.join() === [...plan.picked].reverse().join(), plan.openOrder.join())
  const cut = planAutoFetch(rows, { max: 2, order: 'early-comments' })
  check('몫이 순위의 앞을 자른다 · 여는 순서는 그 둘의 역순', cut.picked.join() === 'b,c' && cut.openOrder.join() === 'c,b', `${cut.picked} / ${cut.openOrder}`)
  check('비교는 점수를 보지 않는다', compareEarlyComments(r('x', 5, 0, 1, { score: 0 }), r('y', 1, 0, 1, { score: 99 })) < 0)
  // 🔴 원천 순위 정본(발행 · 적재 · 재시도가 같이 쓴다)은 바이트 그대로
  const rel = readFileSync('src/lib/source-slot-release.ts', 'utf8')
  const at = rel.indexOf('export function sortBySourceRank')
  let depth = 0
  let end = rel.indexOf('{', rel.indexOf(')', at))
  for (; end < rel.length; end += 1) { if (rel[end] === '{') depth += 1; else if (rel[end] === '}') { depth -= 1; if (depth === 0) break } }
  const hash = createHash('sha256').update(rel.slice(at, end + 1)).digest('hex')
  check('🔴 sortBySourceRank 는 바뀌지 않았다(origin/main 120fec32 의 함수 바이트)', hash === '40096be8b7121b55159d75dfdcea565c3061f1005d074bcbef1a1467e93a5d6e', hash)
  check('수집기가 본문을 여는 순서는 openOrder 다', /for \(const \[idx, id\] of plan\.openOrder\.entries\(\)\)/.test(COLLECTOR))
  check('수집기가 고르는 방식을 planAutoFetch 에 넘긴다', /\{ max: q\.quota, order: lane\.selection \}/.test(COLLECTOR))
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 몫 — 목록은 계정 몫 밖 · 계정 하루 ≤ 300 · 어제 기록은 같은 고르는 방식만')
// ─────────────────────────────────────────────────────────
{
  const ceilings = COLLECT_SOURCES.map((s) => detailCeilingPerDay(s))
  const members = COLLECT_SOURCES.map((s) => CYCLES.length * overheadPerCycle(s) + memberChecksPerDay(s))
  check('🔴 early-comments 바퀴 몫에 목록이 없다(회원 확인만)', COLLECT_SOURCES.every((s) => overheadPerCycle(s) === (s.memberCheck === 'everyCycle' ? 1 : 0)))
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
    let listGotos = 0
    const ok = async (): Promise<{ status: () => number }> => { listGotos += 0; return { status: () => 200 } }
    const perCafe = new Map<string, { list: number; body: number; member: number }>()
    // 회차마다 후보가 넘친다고 둔다(가장 바쁜 날) — 몫은 남은 예산이 자른다
    for (const [ci, c] of CYCLES.entries()) {
      for (const s of COLLECT_SOURCES) {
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
          newCount: 120, expectedLater: null,
        })
        for (let i = 0; i < q.quota; i += 1) { await guardedNavigate({ url: 'b', source: acc, now: () => at, goto: ok }); tally.body += 1 }
        perCafe.set(s.id, tally)
      }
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
    check('본문 합이 270 에 가깝다(놀리지 않는다)', bodies >= 266 && bodies <= 270, String(bodies))
  } finally {
    resetGuardRoot()
    rmSync(dir, { recursive: true, force: true })
  }

  // 🆕 어제 기록이 다른 고르는 방식이면 무시 — 바꾼 첫날 01:00 몫이 한 바퀴로 쏠리지 않는다
  const today01 = kst('2026-12-06', '01:00')
  const yesterdayNewest: CycleRunLite[] = CYCLES.map((c) => ({
    trigger: 'schedule', status: 'ok', startedAt: new Date(kst('2026-12-05', '00:00').getTime() + c.minute * 60_000 + 60_000).toISOString(),
    newSincePrevious: 15, // 옛 기록 — selection 칸 없음(= newest)
  }))
  const histEarly = cycleHistoryOf(yesterdayNewest, today01, 'early-comments')
  const histNewest = cycleHistoryOf(yesterdayNewest, today01, 'newest')
  check('옛 기록(selection 없음)은 newest 로 읽는다', histEarly.length === 0 && histNewest.length === CYCLES.length)
  const budget = detailCeilingPerDay(remon)
  const first = cycleDetailQuota({
    dailyLimit: remon.dailyRequests, usedToday: 1, accountLimit: ACCOUNT_DAILY_REQUESTS, accountUsedToday: 3,
    cyclesAfter: cyclesAfterMinute(61), overheadPerCycle: overheadPerCycle(remon), newCount: 150,
    expectedLater: expectedLaterNew(histEarly, 61),
  })
  check('🔴 바꾼 첫날 01:00 레몬 몫 ≤ 하루 본문 몫의 25%', first.quota <= budget * 0.25, `${first.quota} / ${budget}`)
  // 되돌린 날 — 레몬 newest 하루 본문은 옛 값과 같다
  const oldOverhead = 1 // origin/main: maxListPages 1 + daily 회원 확인(바퀴 몫 밖)
  const oldCeiling = remon.dailyRequests - CYCLES.length * oldOverhead - 1
  const simDay = (overhead: number): number => {
    let used = 1
    let bodies = 0
    for (const c of CYCLES) {
      used += overhead
      const q = cycleDetailQuota({ dailyLimit: remon.dailyRequests, usedToday: used, accountLimit: ACCOUNT_DAILY_REQUESTS, accountUsedToday: used,
        cyclesAfter: cyclesAfterMinute(c.minute + 1), overheadPerCycle: overhead, newCount: 15, expectedLater: null }).quota
      used += q
      bodies += q
    }
    return bodies
  }
  check('🔴 되돌린 날(newest) 레몬 하루 본문 상한 · 모의가 옛 값과 같다',
    detailCeilingPerDay(remon, 'newest') === oldCeiling && overheadPerCycle(remon, 'newest') === oldOverhead
      && simDay(overheadPerCycle(remon, 'newest')) === simDay(oldOverhead),
    `${detailCeilingPerDay(remon, 'newest')} vs ${oldCeiling}`)
  check('수집기가 어제 기록을 그 회차의 고르는 방식으로 거른다',
    /cycleHistoryOf\(collapseByRunId\(readRunRecords\(GUARD_SOURCE\)\), nowAt, lane\.selection\)/.test(COLLECTOR)
      && /markRun\(\{ selection: lane\.selection, listFallback: phase\.listFallback/.test(COLLECTOR))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 로그인 없는 창 — storageState 0 · 두 창 · 차단기 묶음 · 목록 막힘이면 그 회차만 newest')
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
  const lp = await openLanePages(e.browser, { selection: 'early-comments', sessionPath: '/s.json' })
  check('🔴 early — 목록 창 context 에 storageState 가 없다 · 계정 창에는 있다',
    e.contexts.length === 2 && e.contexts.filter((o) => 'storageState' in o).length === 1
      && e.contexts.some((o) => !('storageState' in o)), JSON.stringify(e.contexts))
  check('🔴 두 창이 같은 page 를 쓰지 않는다', lp.listPage !== lp.accountPage)
  const n = makeBrowser()
  const np = await openLanePages(n.browser, { selection: 'newest', sessionPath: '/s.json' })
  check('newest — 계정 창 하나(옛 동작)', n.contexts.length === 1 && 'storageState' in n.contexts[0]! && np.listPage === np.accountPage)
  check('수집기 본문 · 회원 확인은 계정 창 · 계정 장부로 연다',
    /await open\(accountPage, ARTICLE_URL\(CAFE_ID, id\), GUARD_SOURCE\)/.test(COLLECTOR)
      && /await open\(accountPage, CAFE_HOME_URL\(CAFE_ID\), GUARD_SOURCE\)/.test(COLLECTOR)
      && /readArticleBody\(accountPage\)/.test(COLLECTOR))
  const probe = COLLECTOR.slice(COLLECTOR.indexOf('async function listProbe'), COLLECTOR.indexOf('function readPreviousList'))
  check('🔴 --list-probe 는 로그인 없는 창 목록만 — 계정 창 · 회원 확인 · 본문 · 파일 쓰기 0',
    probe.length > 0 && /openAnonymousPage\(browser\)/.test(probe) && /open\(page, url, LIST_GUARD_SOURCE\)/.test(probe)
      && !/openLanePages|storageState|sessionPath|ARTICLE_URL|CAFE_HOME_URL|\bGUARD_SOURCE\b|writeJsonl|appendRunRecord|appendDetailLedger|markRun/.test(probe.replace(/LIST_GUARD_SOURCE/g, 'L')))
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

/** 목록 단계 한 회차 — 실제 보호장치(임시 장부) · 가짜 page */
async function phaseRun(o: {
  selection: 'early-comments' | 'newest'
  listStatus?: number
  listUrlAfter?: string
  listItems?: number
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
    sourcePostedLabel: '13:00', sourceViewCount: 10, sourceBoardName: lane.boardLabel, sourcePinned: false, sourceMenuId: lane.menuId,
  }))
  let err: unknown = null
  let res: Awaited<ReturnType<typeof runListPhase<FakePage>>> | null = null
  try {
    res = await runListPhase<FakePage>({
      cafe: miz, selection: o.selection, listPage, accountPage, navigate,
      readList: async (page, _p, lane) => ({ items: page.id === 'list' ? items(o.listItems ?? 3, lane) : items(3, lane), probes: [] }),
      timingOf: (i) => ({ sourceArticleId: i.sourceArticleId, sourcePinned: i.sourcePinned, sourcePostedAt: parsePostedLabel(i.sourcePostedLabel, now), sourcePostedDay: null }),
      markOf: () => markAt(8000, kst('2026-12-06', '12:20')),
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
  const normal = await withGuard(() => phaseRun({ selection: 'early-comments' }))
  check('🔴 early — 목록은 list 창 · navercafe-list 장부 · size=50 · 그 뒤 회원 확인(계정 창)',
    normal.res !== null && normal.calls[0]!.page === 'list' && normal.calls[0]!.source === 'navercafe-list:miznett'
      && normal.calls[0]!.url.endsWith('&size=50') && normal.calls[0]!.url.includes('/menus/771?')
      && normal.calls.at(-1)!.page === 'account' && normal.calls.at(-1)!.source === 'navercafe:miznett' && normal.member === 1
      && normal.res.lane.selection === 'early-comments' && normal.res.listFallback === null,
    JSON.stringify(normal.calls))
  const listOpen = await withGuard(() => phaseRun({ selection: 'early-comments', pre: (now) => openBreaker('navercafe-list:miznett', now) }))
  check('🔴 목록 차단기 열림 → 회원 확인 · 계정 요청 0(대체하지 않는다)',
    listOpen.err instanceof GuardedNavigationError && listOpen.err.phase === 'reserve' && listOpen.member === 0 && listOpen.calls.length === 0,
    `${String(listOpen.err)} · 호출 ${listOpen.calls.length}`)
  const accOpen = await withGuard(() => phaseRun({ selection: 'early-comments', pre: (now) => openBreaker('navercafe:miznett', now) }))
  check('🔴 계정 차단기 열림 → 목록 요청 0', accOpen.err instanceof GuardedNavigationError && accOpen.calls.length === 0 && accOpen.member === 0,
    `${String(accOpen.err)} · 호출 ${accOpen.calls.length}`)
  const wall = await withGuard(() => phaseRun({ selection: 'early-comments', listUrlAfter: 'https://nid.naver.com/nidlogin.login' }))
  check('🔴 목록 막힘(로그인 화면) → 그 회차 newest(계정 창 · 옛 게시판 0 · 1쪽) + LIST_ANON_BLOCKED',
    wall.err === null && wall.res?.listFallback === 'LIST_ANON_BLOCKED' && wall.res.lane.selection === 'newest'
      && wall.calls.filter((c) => c.page === 'account' && c.url.includes('/menus/0?viewType=L&page=1')).length === 1
      && !wall.calls.some((c) => c.page === 'account' && c.url.includes('size=')),
    `${String(wall.err)} · ${JSON.stringify(wall.calls)}`)
  check('🔴 LIST_ANON_BLOCKED 는 실패 코드가 아니다 — 세션 실패(LOGIN_WALL)로 기록 · 알림하지 않는다',
    /listFallback: phase\.listFallback/.test(COLLECTOR) && !/failureCodeOf\([^)]*LIST_ANON/.test(COLLECTOR)
      && failureCodeOf({ blockedBy: null, loginWall: false, message: 'LIST_ANON_BLOCKED' }) !== 'LOGIN_WALL'
      && /if \(e instanceof LoginWallStop\) return '로그인 화면'/.test(LANE))
  const empty = await withGuard(() => phaseRun({ selection: 'early-comments', listItems: 0 }))
  check('목록 막힘(빈 목록) → newest 대체', empty.res?.listFallback === 'LIST_ANON_BLOCKED' && empty.res.items.length === 3)
  const once429 = await withGuard(() => phaseRun({ selection: 'early-comments', listStatus: 429 }))
  check('429 한 번(차단기 아직 닫힘) → newest 대체가 돈다', once429.res?.listFallback === 'LIST_ANON_BLOCKED' && once429.calls.some((c) => c.page === 'account'))
  const forbidden = await withGuard(() => phaseRun({ selection: 'early-comments', listStatus: 403 }))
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
console.log('\n⑥ A — 사진이 본문인 짧은 글(세 번째 갈래 · 같은 사유)')
// ─────────────────────────────────────────────────────────
{
  const vis = (title: string, body: string, imageCount: number): boolean =>
    safetyFilter({ title, body, imageCount }).reasons.some((x) => x.code === 'visualDependent')
  const q100 = '이거 무슨 꽃인지 아시는 분 계세요? 산책하다가 길가에 예쁘게 피어 있어서 한 장 찍어 왔는데 이름을 도무지 모르겠어요. 색이 참 곱고 향도 은은하네요.'
  const good120 = '요즘 새로 산 전기 주전자예요. 이게 좋긴 하네 싶은 게 물이 금방 끓고 소리도 조용해요. 예전 것은 소리가 너무 커서 아침마다 식구들이 깼거든요. 손잡이도 덜 뜨겁고요.'
  check('사진 1 · 「이게 뭔지 아시는 분」(지시서 예) → visualDependent', vis('이게 뭔지 아시는 분', '이게 뭔지 아시는 분 계세요? 집 앞 화단에 올라온 건데 처음 보는 거라서요.', 1))
  check('🔴 사진 1 · 「이거 무슨 …」 물음 100자 안팎 → visualDependent(세 번째 갈래)', vis('꽃 이름', q100, 1) && shortPhotoQuestionOf({ title: '꽃 이름', body: q100, imageCount: 1 }), String(q100.length))
  check('사진 1 · 「이게 좋긴 하네」 120자 안팎 → 통과(물음 아님)', !vis('주전자', good120, 1), String(good120.length))
  check('🔴 사진 0 · 같은 물음 글 → 통과', !vis('꽃 이름', q100, 0))
  check('사진 1 · 200자 물음 글 → 통과', !vis('꽃 이름', `${q100} ${'오늘은 날이 맑아서 동네 한 바퀴를 더 돌았어요. '.repeat(3)}`, 1))
  check('사진 1 · 25자 → visualDependent(옛 규칙)', vis('점심', '오늘 점심 먹은 거예요 맛있었어요 진짜로', 1))
  check('🔴 사진 3 · 「사진엔 없지만」 나눔 글 130자 안팎 → 통과(맨 낱말 「사진」은 가리킴이 아니다 · 12-05 호스트 오탐)',
    !vis('쿠키 구워서 나눔', '남편 회사에서 단체 티타임이 있다고 해서 오랜만에 오븐 돌렸어요. 쿠키 네 가지와 사진엔 없지만 초콜릿 쿠키도 구웠어요. 다들 맛있게 드셨대요.', 3))
  check('사진을 가리키는 말(보시면) · 사진 1 · 짧은 글 → visualDependent', vis('색', '보시면 아시겠지만 색이 너무 예쁘게 나왔어요. 다들 어떠세요?', 1))
  check('문턱은 150자 미만', VISUAL_SHORT_PHOTO_MAX_CHARS === 150)
  const lib = strip(readFileSync('scripts/lib/micro-seed-safety-filter.mts', 'utf8'))
  check('🔴 켜고 끄는 상수 하나 — 끄면 세 번째 갈래 0', /export const VISUAL_SHORT_PHOTO_BRANCH = (true|false)/.test(lib)
    && /if \(!VISUAL_SHORT_PHOTO_BRANCH\) return false/.test(lib))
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
console.log('\n⑧ 되돌림 — selection: newest 면 목록 · 쪽 · 고르기 · 몫이 origin/main 과 같다')
// ─────────────────────────────────────────────────────────
{
  const oldMenu: Record<string, string> = { remonterrace: '23', miznett: '0', cosmania: '3', wgang: '0' }
  const back = COLLECT_SOURCES.map((s): CollectSourceRow => ({ ...s, selection: 'newest' }))
  check('🔴 newest 목록 주소 = 옛 주소(옛 게시판 · size 없음)', back.every((s) => {
    const lane = laneOf(s)
    return boardListUrl({ cafeNo: s.cafeNo, menuId: lane.menuId, pageSize: lane.pageSize }, 1)
      === `https://cafe.naver.com/f-e/cafes/${s.cafeNo}/menus/${oldMenu[s.id]}?viewType=L&page=1` && lane.maxListPages === 1
      && lane.listContext === 'account' && lane.listOnAccount
  }))
  // (2026-12-07) 14바퀴 — 바퀴 하나가 계정 창 목록 · 회원 확인을 한 번 더 쓴다(13바퀴 때 96 · 54 · 44 · 26)
  check('newest 몫 상한(14바퀴) = 95 · 52 · 42 · 25', back.map((s) => detailCeilingPerDay(s)).join() === '95,52,42,25', back.map((s) => detailCeilingPerDay(s)).join())
  // origin/main 120fec32 의 planAutoFetch 가 같은 입력에 낸 결과(이 PR 을 만들 때 옛 코드로 뽑아 박았다)
  const rows: AutoFetchInput[] = [
    { sourceArticleId: '5101', score: 40, flags: [], postedFrom: '2026-12-05T04:10:00.000Z', commentCount: 1, viewCount: 30, ageHours: 0.5 },
    { sourceArticleId: '5100', score: 10, flags: [], postedFrom: '2026-12-05T03:40:00.000Z', commentCount: 9, viewCount: 80, ageHours: 1 },
    { sourceArticleId: '5090', score: 55, flags: [], postedFrom: '2026-12-05T02:40:00.000Z', commentCount: 4, viewCount: 120, ageHours: 2 },
    { sourceArticleId: '5080', score: 20, flags: ['hanjaLanguageFit'], postedFrom: '2026-12-05T02:00:00.000Z', commentCount: 20, viewCount: 300, ageHours: 2.7 },
    { sourceArticleId: '5070', score: 20, flags: [], postedFrom: '2026-12-05T01:40:00.000Z', commentCount: 12, viewCount: 90, ageHours: 3, alreadyInVault: true },
    { sourceArticleId: '5060', score: 63, flags: [], postedFrom: null, commentCount: null, viewCount: null, ageHours: null },
    { sourceArticleId: '5050', score: 8, flags: [], postedFrom: '2026-12-05T01:40:00.000Z', commentCount: 0, viewCount: 5, ageHours: 3 },
  ]
  const golden: Record<number, { picked: string; skipped: string }> = {
    1: { picked: '5101', skipped: '5100:OVER_MAX,5090:OVER_MAX,5080:SKIP_FLAG,5050:OVER_MAX,5070:ALREADY_IN_VAULT,5060:OVER_MAX' },
    3: { picked: '5101,5100,5090', skipped: '5080:SKIP_FLAG,5050:OVER_MAX,5070:ALREADY_IN_VAULT,5060:OVER_MAX' },
    10: { picked: '5101,5100,5090,5050,5060', skipped: '5080:SKIP_FLAG,5070:ALREADY_IN_VAULT' },
  }
  check('🔴 newest 고르기 = origin/main 결과 · 여는 순서 = 고른 순서', [1, 3, 10].every((max) => {
    const p = planAutoFetch(rows, { max, order: 'newest' })
    const d = planAutoFetch(rows, { max })
    return p.picked.join() === golden[max]!.picked && p.skipped.map((x) => `${x.sourceArticleId}:${x.reason}`).join() === golden[max]!.skipped
      && p.openOrder.join() === p.picked.join() && d.picked.join() === p.picked.join()
  }))
  const early = planAutoFetch(rows, { max: 3, order: 'early-comments' })
  check('같은 입력에서 early-comments 는 다른 순서를 낸다(시간당 댓글 9 → 2 · 2 는 조회/h 같아 최신)', early.picked.join() === '5100,5101,5090', early.picked.join())
  const nb = makeBrowser()
  const back0 = laneOf(back[0]!)
  const lp = await openLanePages(nb.browser, { selection: back0.selection, sessionPath: '/s.json' })
  check('🔴 newest 는 로그인 없는 창을 쓰지 않는다', nb.contexts.every((o) => 'storageState' in o) && lp.listPage === lp.accountPage)
  const n = await withGuard(() => phaseRun({ selection: 'newest' }))
  check('🔴 newest 목록 단계 = 회원 확인 → 계정 창 목록(옛 게시판) · 목록 장부 0',
    n.res?.lane.selection === 'newest' && n.calls[0]!.url === 'https://cafe.naver.com/home'
      && n.calls.slice(1).every((c) => c.page === 'account' && c.source === 'navercafe:miznett' && c.url.includes('/menus/0?') && !c.url.includes('size='))
      && !n.calls.some((c) => c.source === 'navercafe-list:miznett'), JSON.stringify(n.calls))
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
  check('카페 표 — 넷 다 early-comments · 미즈넷 771(newest 는 0)', COLLECT_SOURCES.every((s) => s.selection === 'early-comments')
    && miz.menuId === '771' && miz.newest.menuId === '0')
  check('카페 표 — 쪽 상한 레몬 6 · 나머지 2', COLLECT_SOURCES.map((s) => s.maxListPages).join() === '6,2,2,2')
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
