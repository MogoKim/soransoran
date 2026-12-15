/**
 * 수집 원천 · 바퀴 몫 검사 — 🔴 동작을 잰다. 네트워크 0 · DB 0 · 카페 요청 0
 *
 *   ① 하루 바퀴(14)를 어떻게 돌아도(최악 포함) 카페 하루 상한 · 계정 전체 상한을 넘지 않는다
 *   ② 몫은 새 글 수에 비례한다 — 새벽 바퀴는 작고, 마지막 바퀴는 남은 예산을 쓴다
 *   ③ 목록은 쪽이 전부 새 글일 때만 다음 쪽 · 날짜만 아는 새 글은 앞 목록 시각이 하한
 *   ④ 보호장치가 계정 전체 상한을 본다 · 403 · 429 · 로그인 화면이 각자의 코드로 남는다
 *   ⑤ 상세 원장의 사유 칸 — 옛 줄은 사유 없음으로 읽힌다
 *   ⑥ 회원 확인 하루 1번(`daily`) — 둘째 회차 0 · 가입 화면이면 회차 멈춤 + 다음 회차 다시 확인
 *   ⑦ 출처 카페 이름 불변식 — 표에서 파생 · 입력에서 「다른 곳」 · 마지막 적재에서 확인
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ACCOUNT_DAILY_REQUESTS, COLLECT_SOURCES, cycleDetailQuota, cyclesAfterMinute, detailCeilingPerDay, expectedLaterNew,
  COLLECT_SELECTIONS, isNewSince, laneOf, listMarkOf, MEMBER_CHECK_REQUESTS, memberChecksPerDay, overheadPerCycle, postedAfterOf, readNextPage,
  sourceIdOf, SOURCE_IDS, type CollectSourceRow,
} from '../src/lib/collect-sources'
import {
  isMemberGateText, judgeCollectTerminal, needsMemberCheck, type MemberCheckRun,
} from '../src/lib/naver-member-gate'
import { CYCLES } from '../src/lib/cycle-schedule'
import { canRequest, newGuardState } from '../src/lib/collect-guard'
import { failureCodeOf, judgeRunHealth, type CollectRunRecord } from '../src/lib/collect-run-record'
import { guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot } from './lib/collect-guard-store.mjs'
import { readLedgerAt } from './lib/collect-run-store.mjs'
import { boardListUrl, isLoginWallUrl } from './lib/micro-seed-navercafe.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else { fail += 1; console.log(`  🔴 FAIL  ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

console.log('\n══ 수집 원천 · 바퀴 몫 ══\n')

// ── 원천 목록 ──
check('원천 id 가 겹치지 않는다', new Set(COLLECT_SOURCES.map((s) => s.id)).size === COLLECT_SOURCES.length)
check('보호장치 이름은 원천 목록에서 만든다', SOURCE_IDS.length === COLLECT_SOURCES.length
  && COLLECT_SOURCES.every((s) => SOURCE_IDS.includes(sourceIdOf(s.id))))
check('카페 하루 상한 합이 계정 전체 상한 안이다', COLLECT_SOURCES.reduce((n, s) => n + s.dailyRequests, 0) <= ACCOUNT_DAILY_REQUESTS)
check('바퀴마다 목록을 다 읽어도 본문 몫이 남는다', COLLECT_SOURCES.every((s) => detailCeilingPerDay(s) > 0))
check('목록 주소가 원천 줄의 카페 번호 · 게시판을 쓴다',
  COLLECT_SOURCES.every((s) => boardListUrl(s, 2) === `https://cafe.naver.com/f-e/cafes/${s.cafeNo}/menus/${s.menuId}?viewType=L&page=2`))

// ── ① 하루 상한 — 하루 바퀴(14) 시뮬레이션 ──
type Sim = { used: number; accountUsed: number; quotas: number[]; minLeftAtStart: number }
/**
 * 한 원천의 하루. 바퀴마다 회원 확인(필요할 때) + 계정 창 목록(`pagesRead` · `newest` 만)을 먼저 쓰고 몫을 정한다 — 수집기와 같은 순서다.
 * `early-comments` 의 목록은 로그인 없는 창이라 이 장부에 들어가지 않는다(12-05).
 * `extraBefore` 는 그 바퀴 전에 끼어든 요청(수동 실행 · 실패한 재시도)이다.
 */
function simulate(s: CollectSourceRow, o: {
  newAt: (i: number) => number
  expected: (i: number) => number | null
  pagesRead?: (i: number) => number
  extraBefore?: (i: number) => number
  accountLimit?: number
  otherAccountUsed?: number
}): Sim {
  let used = 0
  let minLeft = Number.POSITIVE_INFINITY
  const quotas: number[] = []
  const accountLimit = o.accountLimit ?? ACCOUNT_DAILY_REQUESTS
  for (let i = 0; i < CYCLES.length; i += 1) {
    // 🔴 끼어든 요청도 보호장치를 지난다 — 상한을 넘는 요청은 나가지 않는다
    used += Math.min(o.extraBefore?.(i) ?? 0, Math.max(0, Math.min(s.dailyRequests, accountLimit - (o.otherAccountUsed ?? 0)) - used))
    const left = Math.min(s.dailyRequests - used, accountLimit - (o.otherAccountUsed ?? 0) - used)
    minLeft = Math.min(minLeft, left)
    // 🔴 수집기는 남은 예산이 바퀴 최소(회원 확인 · 목록 + 본문 1)보다 적으면 요청 0 으로 끝낸다
    // 🔴 `daily` 카페의 회원 확인은 그날 첫 회차에만 — 바퀴 몫(`overheadPerCycle`) 밖이다
    const memberExtra = i === 0 ? memberChecksPerDay(s) : 0
    if (left < overheadPerCycle(s) + memberExtra + 1) { quotas.push(0); continue }
    const lane = laneOf(s)
    used += memberExtra + (s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0)
      + (lane.listOnAccount ? Math.min(lane.maxListPages, o.pagesRead?.(i) ?? lane.maxListPages) : 0)
    const q = cycleDetailQuota({
      dailyLimit: s.dailyRequests, usedToday: used, accountLimit, accountUsedToday: (o.otherAccountUsed ?? 0) + used,
      cyclesAfter: cyclesAfterMinute(CYCLES[i]!.minute + 1), overheadPerCycle: overheadPerCycle(s),
      newCount: o.newAt(i), expectedLater: o.expected(i),
    }).quota
    quotas.push(q)
    used += q
  }
  return { used, accountUsed: (o.otherAccountUsed ?? 0) + used, quotas, minLeftAtStart: minLeft }
}

for (const s of COLLECT_SOURCES.flatMap((row) => COLLECT_SELECTIONS.map((selection): CollectSourceRow => ({ ...row, selection })))) {
  const worst = [
    { name: '새 글이 늘 넘친다 · 어제 기록 없음', newAt: () => 999, expected: () => null },
    { name: '새 글이 넘치는데 "뒤에 새 글 없다" 고 믿는다', newAt: () => 999, expected: () => 0 },
    { name: '새 글이 넘치는데 뒤 예상이 터무니없이 크다', newAt: () => 999, expected: () => 1e9 },
    { name: '바퀴마다 끼어든 요청 5건', newAt: () => 999, expected: () => 0, extraBefore: () => 5 },
    { name: '목록 쪽을 다 읽지 않은 바퀴가 섞인다', newAt: (i: number) => (i % 2 === 0 ? 999 : 1), expected: () => null, pagesRead: (i: number) => (i % 3) + 1 },
  ]
  for (const w of worst) {
    const r = simulate(s, w)
    check(`🔴 [${s.id} · ${s.selection}] ${w.name} — 하루 ${r.used} ≤ 상한 ${s.dailyRequests}`, r.used <= s.dailyRequests, String(r.used))
  }
  // 🔴 남은 바퀴의 목록 몫을 먼저 뗐으므로, 끼어든 요청이 없으면 마지막 바퀴까지 목록을 읽을 수 있다
  const greedy = simulate(s, { newAt: () => 999, expected: () => 0 })
  check(`🔴 [${s.id} · ${s.selection}] 앞 바퀴가 몫을 다 써도 마지막 바퀴까지 목록을 읽고 하나는 열 예산이 남는다`,
    greedy.minLeftAtStart >= overheadPerCycle(s) + 1, String(greedy.minLeftAtStart))
  check(`[${s.id} · ${s.selection}] 끼어든 요청이 없으면 상한을 거의 다 쓴다(놀리지 않는다)`, greedy.used >= s.dailyRequests - 1, String(greedy.used))
  // 🔴 계정 전체 상한 — 다른 카페가 이미 많이 썼으면 이 카페 몫이 줄어든다
  const shared = simulate(s, { newAt: () => 999, expected: () => null, accountLimit: 200, otherAccountUsed: 120 })
  check(`🔴 [${s.id} · ${s.selection}] 계정 전체 상한(200 · 다른 카페 120)을 넘지 않는다 — ${shared.accountUsed}`, shared.accountUsed <= 200, String(shared.accountUsed))
}

// ── ② 새 글 비례 ──
{
  // 시간대별 새 글(우아한 갱년기 7일 평균 · R1 §4-3) — 어제도 오늘도 같다고 둔다
  //   (2026-12-07) 옛 01:00 칸 24(22:20 → 01:00)를 23:50 바퀴 16 · 01:00 바퀴 8 로 나눴다(바퀴 표 weight 173 : 89 비율)
  const arrivals = [8, 5, 2, 9, 22, 23, 17, 16, 33, 30, 12, 24, 21, 16]
  const history = CYCLES.map((c, i) => ({ minute: c.minute + 1, newSincePrevious: arrivals[i]! }))
  // 비례 셈은 본문 예산이 넉넉한 카페로 잰다 — 하루 40 카페는 바퀴마다 1건씩이라 비례가 보이지 않는다
  const s = [...COLLECT_SOURCES].sort((a, b) => detailCeilingPerDay(b) - detailCeilingPerDay(a))[0]!
  const r = simulate(s, { newAt: (i) => arrivals[i]!, expected: (i) => expectedLaterNew(history, CYCLES[i]!.minute + 1) })
  check('🔴 몫은 새 글 수를 넘지 않는다', r.quotas.every((q, i) => q <= arrivals[i]!), r.quotas.join(' '))
  check('🔴 새벽(04:00 · 06:30) 몫이 오후(15:20) 몫보다 작다', r.quotas[1]! < r.quotas[8]! && r.quotas[2]! < r.quotas[8]!, r.quotas.join(' '))
  check('🔴 간격 비례가 아니다 — 3시간 바퀴(04:00)가 1시간 바퀴(12:20)보다 적게 연다', r.quotas[1]! < r.quotas[6]!, r.quotas.join(' '))
  check('하루 상한 안이다', r.used <= s.dailyRequests, String(r.used))
  const last = cycleDetailQuota({ dailyLimit: 150, usedToday: 100, accountLimit: 300, accountUsedToday: 100, cyclesAfter: 0, overheadPerCycle: 4, newCount: 30, expectedLater: 999 })
  check('🔴 오늘 마지막 바퀴는 남은 예산을 쓴다(새 글 수까지)', last.quota === 30)
  check('새 글 0 이면 몫 0', cycleDetailQuota({ dailyLimit: 150, usedToday: 0, accountLimit: 300, accountUsedToday: 0, cyclesAfter: 5, overheadPerCycle: 2, newCount: 0, expectedLater: null }).quota === 0)
  check('새 글이 있고 예산이 있으면 적어도 1건', cycleDetailQuota({ dailyLimit: 150, usedToday: 0, accountLimit: 300, accountUsedToday: 0, cyclesAfter: 12, overheadPerCycle: 2, newCount: 1, expectedLater: 500 }).quota === 1)
  check('어제 기록이 없으면 null(고르게 나눈다)', expectedLaterNew([], 60) === null)
  check('오늘 마지막 바퀴(23:50) 뒤 예상은 0 · 23:00 에는 23:50 바퀴가 남았다',
    expectedLaterNew(history, 23 * 60 + 50) === 0 && expectedLaterNew(history, 23 * 60) === 16)
  check('빠진 바퀴는 있는 바퀴 평균으로 채운다(18:21 뒤 20:20 · 22:20 · 23:50 세 바퀴)',
    expectedLaterNew([{ minute: CYCLES[11]!.minute + 2, newSincePrevious: 10 }], CYCLES[10]!.minute + 1) === 30)
  // 🔴 (2026-12-07 Fable 판정 3 조건 6) 23:55 에 오늘 남은 수집 바퀴는 0 · 23:49 에는 23:50 하나
  check('🔴 23:55 의 「남은 수집 바퀴」 = 0 · 23:49 = 1(23:50)', cyclesAfterMinute(23 * 60 + 55) === 0 && cyclesAfterMinute(23 * 60 + 49) === 1,
    `${cyclesAfterMinute(23 * 60 + 55)} · ${cyclesAfterMinute(23 * 60 + 49)}`)
  // 🔴 감기(`cycleOfMinute`) — 00:30 에 시작한 회차 기록은 전날 23:50 바퀴다(옛 22:20 아님)
  check('🔴 00:30 에 시작한 회차 기록은 23:50 바퀴로 읽힌다(22:30 기준 남은 23:50 바퀴 예상 = 7)',
    expectedLaterNew([{ minute: 30, newSincePrevious: 7 }], 22 * 60 + 30) === 7)
}

// ── ③ 목록 · 새 글 · 게시 시각 하한 ──
{
  const mark = listMarkOf([{ sourceArticleId: '100' }, { sourceArticleId: '120' }, { sourceArticleId: '999', sourcePinned: true }], '2026-11-19T13:20:00.000Z')
  check('표식은 고정 글을 빼고 가장 큰 번호다', mark?.maxArticleId === 120)
  check('표식보다 큰 번호가 새 글이다', isNewSince({ sourceArticleId: '121' }, mark) && !isNewSince({ sourceArticleId: '120' }, mark))
  check('고정 글은 새 글이 아니다', !isNewSince({ sourceArticleId: '500', sourcePinned: true }, mark))
  check('표식이 없으면 새 글이라 말하지 않는다', !isNewSince({ sourceArticleId: '500' }, null))
  // 🔴 `newest`(되돌림) 쪽 규칙 — 옛 동작 그대로. `early-comments` 쪽 규칙은 `crawl2-check` ① 이 본다
  const page = (ids: string[]) => ids.map((i) => ({ sourceArticleId: i, sourcePostedAt: null, sourcePostedDay: null }))
  const old = { selection: 'newest' as const, window: null }
  check('🔴 쪽이 전부 새 글이면 다음 쪽을 읽는다', readNextPage({ ...old, pageRows: page(['130', '125']), mark, page: 1, maxPages: 3 }))
  check('🔴 앞 바퀴가 본 글이 하나라도 있으면 멈춘다', !readNextPage({ ...old, pageRows: page(['130', '119']), mark, page: 1, maxPages: 3 }))
  check('최대 쪽이면 멈춘다', !readNextPage({ ...old, pageRows: page(['130']), mark, page: 3, maxPages: 3 }))
  check('첫 회차(표식 없음)는 최대 쪽까지 읽는다', readNextPage({ ...old, pageRows: page(['1']), mark: null, page: 1, maxPages: 3 }))
  check('빈 쪽이면 멈춘다', !readNextPage({ ...old, pageRows: [], mark: null, page: 1, maxPages: 3 }))
  check('newest 로 되돌리면 쫑알은 1쪽만 읽는다', !readNextPage({ ...old, pageRows: page(['999']), mark: null, page: 1, maxPages: laneOf(COLLECT_SOURCES.find((s) => s.id === 'remonterrace')!, 'newest').maxListPages }))
  check('🔴 날짜만 아는 새 글 → 앞 목록을 읽은 시각이 하한', postedAfterOf({ sourceArticleId: '130', sourcePostedDay: '2026-11-19' }, mark) === '2026-11-19T13:20:00.000Z')
  check('시각을 아는 글에는 하한을 붙이지 않는다', postedAfterOf({ sourceArticleId: '130', sourcePostedDay: null }, mark) === null)
  check('앞 바퀴가 본 글에는 하한을 붙이지 않는다', postedAfterOf({ sourceArticleId: '110', sourcePostedDay: '2026-11-19' }, mark) === null)
}

// ── ④ 보호장치 · 차단 코드 ──
{
  const g = newGuardState('navercafe:wgang', '2026-11-19')
  check('🔴 계정 전체 사용량이 상한이면 요청을 막는다', canRequest(g, 0, { accountUsedToday: ACCOUNT_DAILY_REQUESTS }).blockedBy === 'accountBudget')
  check('계정 전체 사용량이 상한 아래면 통과', canRequest(g, 0, { accountUsedToday: ACCOUNT_DAILY_REQUESTS - 1 }).ok)
  const wgangDaily = COLLECT_SOURCES.find((x) => x.id === 'wgang')!.dailyRequests
  check('카페 상한은 원천 줄에서 온다', !canRequest({ ...g, requestsToday: wgangDaily }, 0).ok && canRequest({ ...g, requestsToday: wgangDaily - 1 }, 0).ok)
  check('403 → HTTP_403', failureCodeOf({ blockedBy: 'FORBIDDEN', message: 'x' }) === 'HTTP_403')
  check('429 → HTTP_429', failureCodeOf({ blockedBy: 'RATE_LIMIT', message: 'x' }) === 'HTTP_429')
  check('로그인 화면 → LOGIN_WALL', failureCodeOf({ loginWall: true, blockedBy: 'FORBIDDEN', message: 'x' }) === 'LOGIN_WALL')
  check('목록 0건 → SELECTOR', failureCodeOf({ message: '목록이 비었다 [SELECTOR_ZERO]' }) === 'SELECTOR')
  check('로그인 화면 주소를 알아본다', isLoginWallUrl('https://nid.naver.com/nidlogin.login?url=x') && !isLoginWallUrl('https://cafe.naver.com/wgang/1'))
  const rec = (code: CollectRunRecord['code']): CollectRunRecord => ({
    runId: 'r1', source: 'navercafe:wgang', trigger: 'schedule', mode: 'detail', status: 'failed', startedAt: '2026-11-19T00:00:00.000Z',
    endedAt: '2026-11-19T00:01:00.000Z', code, listRows: 0, detailRequests: 0, bodyRows: 0, thinRows: 0, skippedSeen: 0, repeatedRows: 0, newUniqueThinRows: 0,
  })
  check('🔴 403 회차는 관제에 CRITICAL 로 오른다', judgeRunHealth([rec('HTTP_403')]).code === 'RUN_HTTP_403' && judgeRunHealth([rec('HTTP_403')]).level === 'CRITICAL')

  // 🔴 실제 보호장치 경로 — 403 응답이 분류값을 실은 오류로 나오고, 다음 요청은 차단기가 막는다
  const root = mkdtempSync(join(tmpdir(), 'collect-sources-check-'))
  setGuardRoot(root)
  try {
    const now = (): Date => new Date('2026-11-19T03:00:00.000Z')
    let first: unknown = null
    try { await guardedNavigate({ url: 'https://cafe.naver.com/x', source: 'navercafe:wgang', now, goto: async () => ({ status: () => 403 }) }) } catch (e) { first = e }
    check('🔴 403 이면 FORBIDDEN 을 실은 오류', first instanceof GuardedNavigationError && first.blockedBy === 'FORBIDDEN')
    let second: unknown = null
    try { await guardedNavigate({ url: 'https://cafe.naver.com/x', source: 'navercafe:wgang', now, goto: async () => ({ status: () => 200 }) }) } catch (e) { second = e }
    check('🔴 403 뒤 다음 요청은 차단기가 막고, 막은 이유도 FORBIDDEN 이다', second instanceof GuardedNavigationError && second.blockedBy === 'FORBIDDEN')
    check('막힌 요청은 예산을 쓰지 않는다', readGuard('navercafe:wgang', now()).requestsToday === 1)
  } finally { resetGuardRoot(); rmSync(root, { recursive: true, force: true }) }
}

// ── ⑤ 상세 원장 사유 칸 ──
{
  const dir = mkdtempSync(join(tmpdir(), 'collect-ledger-'))
  try {
    const p = join(dir, 'l.jsonl')
    const old = { articleId: '1', outcome: 'dropped', at: '2026-11-01T00:00:00.000Z', runId: 'r', attempts: 1 }
    writeFileSync(p, `${JSON.stringify(old)}\n${JSON.stringify({ ...old, articleId: '2', reasons: ['DROP', 'imageDependent'] })}\n`)
    const r = readLedgerAt(p)
    check('🔴 옛 줄(사유 없음)과 새 줄이 섞여도 읽힌다', r.ok && r.entries.size === 2)
    check('옛 줄은 사유 없음으로 읽힌다', r.ok && r.entries.get('1')?.reasons === undefined)
    check('새 줄의 사유가 남는다', r.ok && r.entries.get('2')?.reasons?.join() === 'DROP,imageDependent')
    writeFileSync(p, `${JSON.stringify({ ...old, reasons: 'DROP' })}\n`)
    check('사유 칸 모양이 틀리면 멈춘다(이미 본 글을 모르면 다시 연다)', !readLedgerAt(p).ok)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ── ⑥ 회원 확인 하루 1번 ──
{
  const DAY = '2026-12-03T'
  const run = (hhmm: string, o: Partial<MemberCheckRun> = {}): MemberCheckRun => ({
    // KST hh:mm → UTC
    startedAt: new Date(Date.parse(`${DAY}${hhmm}:00.000+09:00`)).toISOString(), status: 'ok', code: null, memberCheck: 'ok', ...o,
  })
  const at = (hhmm: string): Date => new Date(Date.parse(`${DAY}${hhmm}:00.000+09:00`))
  const daily = (runs: MemberCheckRun[], now: string): boolean => needsMemberCheck({ mode: 'daily', runs, now: at(now) }).check
  check('🔴 오늘 첫 회차는 회원 확인 1', daily([], '01:00'))
  check('🔴 둘째 회차는 회원 확인 요청 0', !daily([run('01:00')], '04:00'))
  check('셋째 회차도 0 — 건너뛴 회차(skipped)가 끼어도 오늘 확인 성공이 남아 있다',
    !daily([run('01:00'), run('04:00', { memberCheck: 'skipped' })], '06:30'))
  check('🔴 본문이 가입 화면으로 멈춘 회차(MEMBER_GATE) 뒤 다음 회차는 회원 확인 1',
    daily([run('01:00'), run('04:00', { memberCheck: 'skipped', status: 'failed', code: 'MEMBER_GATE' })], '06:30'))
  check('🔴 본문 0(BODY_EMPTY) 뒤 다음 회차는 회원 확인 1',
    daily([run('01:00'), run('04:00', { memberCheck: 'skipped', status: 'failed', code: 'BODY_EMPTY' })], '06:30'))
  check('로그인 화면(LOGIN_WALL) 뒤 다음 회차는 회원 확인 1',
    daily([run('01:00'), run('04:00', { memberCheck: 'skipped', status: 'failed', code: 'LOGIN_WALL' })], '06:30'))
  check('🔴 어제 마지막 회차가 MEMBER_GATE · 오늘 첫 회차 → 1(날이 바뀌어도)',
    needsMemberCheck({ mode: 'daily', runs: [run('22:20', { status: 'failed', code: 'MEMBER_GATE', memberCheck: 'ok' })],
      now: new Date(at('22:20').getTime() + 3 * 3_600_000) }).check)
  check('🔴 어제 확인 성공은 오늘을 덮지 않는다(KST 자정)',
    needsMemberCheck({ mode: 'daily', runs: [run('22:20')], now: new Date(at('22:20').getTime() + 3 * 3_600_000) }).check)
  check('네트워크 실패는 회원 문제가 아니다 — 다시 확인하지 않는다',
    !daily([run('01:00'), run('04:00', { memberCheck: 'skipped', status: 'failed', code: 'NETWORK' })], '06:30'))
  check('끝나지 않은 회차(started)는 판정에 들지 않는다', daily([run('01:00', { status: 'started', memberCheck: undefined })], '04:00'))
  check('옛 기록(회원 확인 칸 없음)은 확인한 것으로 치지 않는다', daily([run('01:00', { memberCheck: undefined })], '04:00'))
  check('🔴 매 회차 카페(everyCycle)는 둘째 회차도 1', needsMemberCheck({ mode: 'everyCycle', runs: [run('01:00')], now: at('04:00') }).check)
  check('🔴 가입 화면을 만난 회차는 MEMBER_GATE 로 끝난다(카페 멈춤)',
    judgeCollectTerminal({ memberGateId: '123', detailRequests: 3, bodyRows: 2 }) === 'MEMBER_GATE')

  /**
   * 🔴 **카페별 가입 화면 표본** — 회원 확인을 건너뛴 회차는 본문 감지기만 지킨다. 표본이 없는(감지기가 그 카페
   *    화면을 아는지 모르는) 카페는 `daily` 가 될 수 없다. 레몬테라스 · 우아한 갱년기는 2026-10-07 실측 문구로 맞췄다.
   *    🟡 미즈넷 · 파우더룸 — 자리표시(null). 메인이 비회원 화면 글자를 채취하면 여기 넣고 표의 `memberCheck` 를 `daily` 로.
   */
  const GATE_SAMPLES: Readonly<Record<string, string | null>> = {
    remonterrace: '게시물을 확인하기 위해서는 가입이 필요합니다 이 카페의 멤버가 되어보세요 10초 만에 가입하기',
    wgang: '카페에 가입하면 바로 글을 볼 수 있어요 13.4만명의 멤버와 함께하는 우아한 갱년기에 가입해 보세요 10초 만에 가입하기',
    miznett: null,
    cosmania: null,
  }
  for (const c of COLLECT_SOURCES) {
    const sample = GATE_SAMPLES[c.id]
    if (sample === undefined || sample === null) {
      console.log(`  🟡 [${c.id}] 가입 화면 표본 자리표시 — 메인 채취 대기 (memberCheck ${c.memberCheck})`)
      check(`🔴 [${c.id}] 가입 화면 표본이 없으면 매 회차 회원 확인이다`, c.memberCheck === 'everyCycle')
      continue
    }
    check(`🔴 [${c.id}] 본문 감지기가 그 카페 가입 화면을 잡는다`, isMemberGateText(sample))
  }

  // 🔴 수집기 배선 — 회원 확인 요청은 판정이 참일 때만 · 가입 화면이면 상세를 멈춘다
  const collector = readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf-8')
  check('🔴 수집기는 회원 확인 판정이 참일 때만 카페 홈을 연다',
    /if \(memberPlan\.check\) \{\s*await open\(accountPage, CAFE_HOME_URL\(CAFE_ID\), GUARD_SOURCE\)/.test(collector)
    && /const memberPlan = needsMemberCheck\(\{/.test(collector))
  check('🔴 수집기는 회원 확인 결과를 회차 기록에 남긴다(다음 회차 판정의 근거)',
    /markRun\(\{ memberCheck: 'ok' \}\)/.test(collector) && /markRun\(\{ memberCheck: 'skipped' \}\)/.test(collector))
  check('🔴 본문이 가입 화면이면 상세 요청을 멈춘다', /if \(isMemberGateText\(body\)\) \{\s*memberGateId = id[\s\S]{0,400}?break\s*\}/.test(collector))
}

// ── 하루 본문 상한 표 ──
{
  console.log(`\n  하루 본문 상한(카페별 · ${CYCLES.length}바퀴 목록을 끝까지 읽어도 남는 몫)`)
  console.log('  카페            하루  쪽  회원 확인     지금 상한  전부 daily 일 때')
  let now = 0
  let allDaily = 0
  for (const c of COLLECT_SOURCES) {
    const cur = detailCeilingPerDay(c)
    const d = detailCeilingPerDay({ ...c, memberCheck: 'daily' })
    now += cur
    allDaily += d
    console.log(`  ${c.label.padEnd(10)} ${String(c.dailyRequests).padStart(6)} ${String(c.maxListPages).padStart(3)}  ${c.memberCheck.padEnd(11)} ${String(cur).padStart(8)} ${String(d).padStart(10)}`)
  }
  const req = COLLECT_SOURCES.reduce((n, c) => n + c.dailyRequests, 0)
  console.log(`  합${' '.repeat(10)} ${String(req).padStart(6)}${' '.repeat(19)} ${String(now).padStart(8)} ${String(allDaily).padStart(10)}`)
  check('🔴 카페 넷', COLLECT_SOURCES.length === 4)
  check('🔴 하루 요청 합 ≤ 계정 상한 300', req <= ACCOUNT_DAILY_REQUESTS, String(req))
  check('🔴 회원 확인을 하루 1번으로 하면 하루 본문 상한 합이 230 이상', allDaily >= 230, String(allDaily))
  check('🔴 지금(새 카페 매 회차 확인)도 카페마다 본문 상한 > 0', COLLECT_SOURCES.every((c) => detailCeilingPerDay(c) > 0))
}

// ── ⑦ 출처 카페 이름 불변식 ──
{
  const { maskSensitive } = await import('./lib/micro-seed-raw-originality.mjs')
  const { originTraceHitsIn, ORIGIN_TRACE_TERMS, EXTERNAL_ADDRESS_TERMS } = await import('./lib/source-profile')
  const { recheck } = await import('./micro-seed-supply-autofill.mjs')
  const { RETIRED_SOURCES, SOURCE_TRACE_NAMES, sourceNameHitsIn, replaceSourceNames } = await import('../src/lib/collect-sources')
  const names = [...COLLECT_SOURCES, ...RETIRED_SOURCES].flatMap((c) => c.traceNames)
  // ① 지어낸 시험 원문(창업자 예시 꼴) — 가린 뒤 출처 이름 0 · 「다른 곳」으로 읽힌다
  const samples = ['레테에 극우 성향 글이 자꾸 올라와요', '우갱 보다가 생각나서 써요', '레테님들 혹시 이거 아세요']
  for (const t of samples) {
    const m = maskSensitive(t)
    check(`🔴 ① 「${t}」 → 「${m}」 출처 이름 0`, sourceNameHitsIn(m).length === 0 && originTraceHitsIn(m).length === 0, m)
  }
  check('🔴 ① 「레테에」는 「다른 곳에」로 읽힌다', maskSensitive(samples[0]!).startsWith('다른 곳에 '))
  check('🔴 ① 호칭은 「다들」로 바뀐다', maskSensitive(samples[2]!).startsWith('다들 혹시'))
  check('① 대괄호 표식을 쓰지 않는다', !/\[[^\]]*카페[^\]]*\]/.test(samples.map((t) => maskSensitive(t)).join(' ')))
  check('① 긴 이름이 먼저 — 「레몬테라스」가 「다른 곳」 하나로 바뀐다', replaceSourceNames('레몬테라스에서') === '다른 곳에서')
  check('① 「우아한 갱년기」 · 「미즈넷」 · 「파우더룸」 · 「파룸」 · 「82쿡」도 바뀐다',
    ['우아한 갱년기에', '미즈넷에', '파우더룸에', '파룸 언니들', '82쿡 보면'].every((t) => sourceNameHitsIn(maskSensitive(t)).length === 0))
  check('① 주소 속 출처 이름은 링크로 통째로 가린다', maskSensitive('https://www.82cook.com/a 여기') === '[링크] 여기')
  // ② 이름이 든 초안은 recheck 가 건너뛴다(사유 ORIGIN_TRACE)
  const orig = { measure: 'x' }
  const r1 = recheck('레테에 올라온 얘기', '본문입니다 우리 동네 이야기', orig)
  check('🔴 ② 이름이 든 초안은 recheck 가 건너뛴다(ORIGIN_TRACE)', r1.some((b) => b.startsWith('ORIGIN_TRACE')), r1.join(' · '))
  const posted = maskSensitive('레테에 올렸는데 답이 없네요')
  check('🔴 ② 「레테에 올렸는데」 → 「다른 곳에 올렸는데」', posted === '다른 곳에 올렸는데 답이 없네요', posted)
  const r3 = recheck('고민이 있어요', posted, orig)
  check('🔴 ② 바꾼 말은 출처 흔적(행동 패턴 · 「다른 데」 포함)에 걸리지 않아 recheck 가 건너뛰지 않는다',
    originTraceHitsIn(posted).length === 0 && !r3.some((b) => b.startsWith('ORIGIN_TRACE')), `${originTraceHitsIn(posted).join(',')} · ${r3.join(' · ')}`)
  check('② 바꾸는 말 「다른 곳」 자체가 출처 흔적이 아니다',
    ['다른 곳', '다른 곳에', '다른 곳에서', '다른 곳에 올렸', '다른 곳에도 물어봤'].every((t) => originTraceHitsIn(t).length === 0))
  const r2 = recheck('동네 카페라떼 맛집', '본문입니다 우리 동네 이야기', orig)
  check('② 이름이 없으면 ORIGIN_TRACE 로 건너뛰지 않는다', !r2.some((b) => b.startsWith('ORIGIN_TRACE')), r2.join(' · '))
  // ③ 표에서 파생 — 표의 이름이 전부 가려지고 확인된다(가짜 줄을 더한 표는 아래 파생 함수로 잰다)
  check('🔴 ③ 표의 이름 전부가 출처 흔적 목록에 있다', names.every((n) => ORIGIN_TRACE_TERMS.includes(n) && SOURCE_TRACE_NAMES.includes(n)))
  check('🔴 ③ 표의 호칭 전부가 외부 호칭 목록에 있다',
    [...COLLECT_SOURCES, ...RETIRED_SOURCES].flatMap((c) => c.addressTerms).every((t) => EXTERNAL_ADDRESS_TERMS.includes(t)))
  check('🔴 ③ 표의 이름 전부가 입력에서 바뀌고 마지막 확인에 걸린다',
    names.every((n) => sourceNameHitsIn(`${n} 얘기`).length > 0 && sourceNameHitsIn(maskSensitive(`${n} 얘기`)).length === 0
      && originTraceHitsIn(`${n} 얘기`).length > 0))
  // ④ 다른 낱말은 바뀌지 않는다
  for (const t of ['레테르를 붙였어요', '커피 카페에서 만나요', '카페라떼 한 잔', '스파룸 예약했어요']) {
    check(`🔴 ④ 「${t}」는 바뀌지 않고 걸리지 않는다`, maskSensitive(t) === t && sourceNameHitsIn(t).length === 0)
  }
  // ⑤ 변이는 scripts/source-trace-mutation.mts 가 실제 파일을 바꿔 잰다(가리기 단계 뺌 · recheck 줄 뺌 · 빈 목록)
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail\n`)
process.exit(fail === 0 ? 0 : 1)
