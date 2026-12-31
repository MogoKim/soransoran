/**
 * 수집 원천 · 바퀴 몫 검사 — 🔴 동작을 잰다. 네트워크 0 · DB 0 · 카페 요청 0
 *
 *   ① 하루 바퀴(14)를 어떻게 돌아도(최악 포함) 카페 하루 상한 · 계정 전체 상한을 넘지 않는다
 *   ② 읽는 수 = 이 바퀴 공개 자리 × k — 후보가 적으면 전부 · 카페 사이는 고르게(덜 읽은 몫은 뒤 카페로) · 하루 상한은 천장
 *   ③ 목록 줄의 게시 구간 · 후보 창(쓴 지 N 안 · 공개 쪽과 같은 함수) · 쪽 규칙(전부 창 안이면 다음 쪽)
 *   ④ 보호장치가 계정 전체 상한을 본다 · 403 · 429 · 로그인 화면이 각자의 코드로 남는다
 *   ⑤ 상세 원장의 사유 칸 — 옛 줄은 사유 없음으로 읽힌다
 *   ⑥ 회원 확인 하루 1번(`daily`) — 둘째 회차 0 · 가입 화면이면 회차 멈춤 + 다음 회차 다시 확인
 *   ⑦ 출처 카페 이름 불변식 — 표에서 파생 · 입력에서 「다른 곳」 · 마지막 적재에서 확인
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  accountFallbackLaneOf, ACCOUNT_DAILY_REQUESTS, cafeReadShare, COLLECT_SOURCES, cycleDetailQuota,
  cycleReadTarget, cycleSeatsOf, cyclesAfterMinute, detailCeilingPerDay, detailRequestsSince, inCandidateWindow, laneOf, listRowSpanOf,
  MEMBER_CHECK_REQUESTS, memberChecksPerDay, overheadPerCycle, pickCandidateOf, READ_SEAT_STAGE, READS_PER_SEAT, readNextPage,
  sourceIdOf, SOURCE_IDS, type CollectSourceRow, type CycleRunLite, type ListRowTiming,
} from '../src/lib/collect-sources'
import { HIGHEST_RUNTIME_STAGE, profileOf, RUNTIME_STAGES } from '../src/lib/scale-profile'
import { ELIGIBILITY_WINDOW_MS } from '../src/lib/source-slot-release'
import {
  isMemberGateText, judgeCollectTerminal, needsMemberCheck, type MemberCheckRun,
} from '../src/lib/naver-member-gate'
import { CYCLES } from '../src/lib/cycle-schedule'
import { canRequest, newGuardState } from '../src/lib/collect-guard'
import { collapseByRunId, failureCodeOf, isDetailSuccess, judgeRunHealth, type CollectRunRecord } from '../src/lib/collect-run-record'
import { guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot } from './lib/collect-guard-store.mjs'
import { readLedgerAt } from './lib/collect-run-store.mjs'
import { boardListUrl, isLoginWallUrl } from './lib/micro-seed-navercafe.mjs'
import { CAFES_AFTER_ENV, READ_LEFT_ENV, readQuotaSlotOf } from './lib/navercafe-pacing.mjs'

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
 * 한 원천의 하루. 바퀴마다 회원 확인(필요할 때)을 먼저 쓰고 몫을 정한다 — 수집기와 같은 순서다.
 * 목록은 로그인 없는 창이라 이 장부에 들어가지 않는다(12-05). 목록이 막힌 회차(`fallbackAt`)만 계정 창 대체 목록 1쪽
 * (`accountFallbackLaneOf`)이 이 장부에 든다 — 바퀴 몫 밖의 예외라 보호장치가 하루 합으로 막는다(상한을 넘는 요청은 나가지 않는다).
 * `extraBefore` 는 그 바퀴 전에 끼어든 요청(수동 실행 · 실패한 재시도)이다.
 */
function simulate(s: CollectSourceRow, o: {
  newAt: (i: number) => number
  /** 이 카페 몫(`cafeReadShare`) — 최악은 999(몫이 천장에 닿을 때까지) */
  share: (i: number) => number
  fallbackAt?: (i: number) => boolean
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
    used += memberExtra + (s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0)
    // 🔴 표의 길은 계정 장부에 목록을 쓰지 않는다(아래 검사) · 막힌 회차의 대체 목록은 보호장치를 지난다
    if (o.fallbackAt?.(i) === true) {
      const f = accountFallbackLaneOf(s)
      used += Math.min(f.listOnAccount ? f.maxListPages : 0, Math.max(0, Math.min(s.dailyRequests, accountLimit - (o.otherAccountUsed ?? 0)) - used))
    }
    const q = cycleDetailQuota({
      dailyLimit: s.dailyRequests, usedToday: used, accountLimit, accountUsedToday: (o.otherAccountUsed ?? 0) + used,
      cyclesAfter: cyclesAfterMinute(CYCLES[i]!.minute + 1), overheadPerCycle: overheadPerCycle(s),
      newCount: o.newAt(i), readShare: o.share(i),
    }).quota
    quotas.push(q)
    used += q
  }
  return { used, accountUsed: (o.otherAccountUsed ?? 0) + used, quotas, minLeftAtStart: minLeft }
}

check('🔴 표의 길은 목록을 계정 장부에 쓰지 않는다 — 바퀴 몫(`overheadPerCycle`)이 목록을 세지 않는 근거',
  COLLECT_SOURCES.every((s) => !laneOf(s).listOnAccount && laneOf(s).listContext === 'anonymous'))
for (const s of COLLECT_SOURCES as readonly CollectSourceRow[]) {
  const worst = [
    { name: '새 글이 늘 넘친다 · 몫이 바퀴 R 전부', newAt: () => 999, share: (i: number) => cycleReadTarget(i) },
    { name: '새 글도 몫도 늘 넘친다(천장만 남는다)', newAt: () => 999, share: () => 999 },
    { name: '바퀴마다 끼어든 요청 5건', newAt: () => 999, share: () => 999, extraBefore: () => 5 },
    { name: '목록이 막혀 계정 창 대체 1쪽을 읽는 바퀴가 섞인다', newAt: (i: number) => (i % 2 === 0 ? 999 : 1), share: () => 999, fallbackAt: (i: number) => i % 3 === 0 },
    { name: '모든 바퀴가 목록이 막혀 계정 창 대체 1쪽', newAt: () => 999, share: () => 999, fallbackAt: () => true },
  ]
  for (const w of worst) {
    const r = simulate(s, w)
    check(`🔴 [${s.id}] ${w.name} — 하루 ${r.used} ≤ 상한 ${s.dailyRequests}`, r.used <= s.dailyRequests, String(r.used))
  }
  // 🔴 남은 바퀴의 목록 몫을 먼저 뗐으므로, 끼어든 요청이 없으면 마지막 바퀴까지 목록을 읽을 수 있다
  const greedy = simulate(s, { newAt: () => 999, share: () => 999 })
  check(`🔴 [${s.id}] 앞 바퀴가 몫을 다 써도 마지막 바퀴까지 목록을 읽고 하나는 열 예산이 남는다`,
    greedy.minLeftAtStart >= overheadPerCycle(s) + 1, String(greedy.minLeftAtStart))
  check(`[${s.id}] 끼어든 요청이 없으면 상한을 거의 다 쓴다(놀리지 않는다)`, greedy.used >= s.dailyRequests - 1, String(greedy.used))
  // 🔴 계정 전체 상한 — 다른 카페가 이미 많이 썼으면 이 카페 몫이 줄어든다
  const shared = simulate(s, { newAt: () => 999, share: () => 999, accountLimit: 200, otherAccountUsed: 120 })
  check(`🔴 [${s.id}] 계정 전체 상한(200 · 다른 카페 120)을 넘지 않는다 — ${shared.accountUsed}`, shared.accountUsed <= 200, String(shared.accountUsed))
}

// ── ② 읽는 수 = 이 바퀴 공개 자리 × k (S2 ①) ──
{
  check('🔴 k 는 2.5 하나 · 자리 단계는 코드 천장(D′ · 지금 d50)',
    READS_PER_SEAT === 2.5 && READ_SEAT_STAGE === HIGHEST_RUNTIME_STAGE && READ_SEAT_STAGE === RUNTIME_STAGES[RUNTIME_STAGES.length - 1])
  const table = CYCLES.map((_c, i) => cycleReadTarget(i, 'd50'))
  // 🔴 손계산(2026-12-17 리듬 3판 §S1 · 12-15~17 weight) — d50 바퀴 자리 2·1·1·2·5·5·3·3·6·6·3·4·5·4 × 2.5 올림
  //    (22:20 바퀴의 감긴 00:00 자리는 +1440 으로 그 바퀴 창에서 센다)
  check('🔴 d50 바퀴별 읽는 수 = ⌈자리 × 2.5⌉ — 5 3 3 5 13 13 8 8 15 15 8 10 13 10 · 하루 129',
    table.join(' ') === '5 3 3 5 13 13 8 8 15 15 8 10 13 10' && table.reduce((a, b) => a + b, 0) === 129, table.join(' '))
  check('🔴 기본 단계(D′)의 읽는 수가 d50 표와 같다', CYCLES.every((_c, i) => cycleReadTarget(i) === table[i]))
  check('🔴 (e) 22:20 바퀴(d50 자리 5 · 감긴 00:00 포함) R = 13', cycleSeatsOf(12, 'd50') === 5 && cycleReadTarget(12, 'd50') === 13)
  check('🔴 단계마다 바퀴 자리 합 = 하루 목표(고정 슬롯 d1~d10 도 같은 식)',
    RUNTIME_STAGES.every((st) => CYCLES.reduce((n, _c, i) => n + cycleSeatsOf(i, st), 0) === profileOf(st).dailyTarget),
    RUNTIME_STAGES.map((st) => `${st}:${CYCLES.reduce((n, _c, i) => n + cycleSeatsOf(i, st), 0)}`).join(' '))
  check('d1 의 09:30 자리는 08:20 바퀴 창(08:40~10:20)에 든다',
    cycleSeatsOf(3, 'd1') === 1 && CYCLES.every((_c, i) => i === 3 || cycleSeatsOf(i, 'd1') === 0))
  check('모르는 바퀴는 0', cycleSeatsOf(99) === 0 && cycleReadTarget(-1) === 0)

  const base = { dailyLimit: 110, usedToday: 0, accountLimit: 300, accountUsedToday: 0, cyclesAfter: 5, overheadPerCycle: 0 }
  check('🔴 (a) 자리 × k 가 후보보다 크면 후보 전부', cycleDetailQuota({ ...base, newCount: 3, readShare: 20 }).quota === 3)
  check('🔴 몫이 후보보다 작으면 몫까지', cycleDetailQuota({ ...base, newCount: 30, readShare: 7 }).quota === 7)
  check('🔴 (b) 카페 하루 상한이 1 남으면 1',
    cycleDetailQuota({ ...base, usedToday: 109, cyclesAfter: 0, newCount: 30, readShare: 20 }).quota === 1)
  check('🔴 남은 바퀴 몫(회원 확인 + 본문 1)은 몫보다 먼저 뗀다',
    cycleDetailQuota({ ...base, dailyLimit: 40, usedToday: 20, cyclesAfter: 5, overheadPerCycle: 1, newCount: 30, readShare: 20 }).quota === 10)
  check('🔴 계정 하루 상한도 천장이다',
    cycleDetailQuota({ ...base, accountUsedToday: 298, cyclesAfter: 0, newCount: 30, readShare: 20 }).quota === 2)
  check('🔴 (e) 23:50 바퀴(오늘 마지막)도 남은 예산을 다 쓰지 않는다 — 몫까지',
    cycleDetailQuota({ ...base, cyclesAfter: 0, newCount: 30, readShare: cycleReadTarget(13, 'd50') }).quota === 10)
  check('후보 0 이면 0', cycleDetailQuota({ ...base, newCount: 0, readShare: 20 }).quota === 0)
  check('몫 0 이면 0(다른 카페 몫)', cycleDetailQuota({ ...base, newCount: 30, readShare: 0 }).quota === 0)

  // 카페 사이 — 고르게 하나 · 덜 읽은 몫은 남은 R 로 뒤 카페가 받는다
  check('🔴 (a) 남은 R 20 · 남은 카페 4 → 5', cafeReadShare({ readLeft: 20, cafesLeft: 4 }) === 5)
  check('🔴 (c) 마지막 카페는 남은 R 전부', cafeReadShare({ readLeft: 9, cafesLeft: 1 }) === 9 && cafeReadShare({ readLeft: 13, cafesLeft: 1 }) === 13)
  check('남은 R 0 이면 0 · 나머지는 올림', cafeReadShare({ readLeft: 0, cafesLeft: 2 }) === 0 && cafeReadShare({ readLeft: 13, cafesLeft: 4 }) === 4)
  {
    // 🔴 (b) 앞 카페가 2 만 읽으면 다음 카페 = ⌈18 ÷ 3⌉ = 6 — 실행기가 실제로 연 본문만큼만 R 을 줄인다
    let left = 20
    const first = cafeReadShare({ readLeft: left, cafesLeft: 4 })
    left -= 2
    const second = cafeReadShare({ readLeft: left, cafesLeft: 3 })
    const runner = readFileSync('scripts/micro-seed-navercafe-run.mts', 'utf8')
    check('🔴 (b) 앞 카페가 2 만 읽으면 다음 카페 몫 = ⌈18 ÷ 3⌉ = 6 · 실행기가 실제로 연 본문만큼 R 을 줄인다',
      first === 5 && second === 6
        && /const spent = detailRequestsSince\(collapseByRunId\(readRunRecords\(sourceIdOf\(s\.id\)\)\), cycleStartedAt\)\n\s*readLeft = Math\.max\(0, readLeft - spent\)/.test(runner),
      `${first} → ${second}`)
  }
  {
    // 바퀴 하나 모의 — 카페마다 후보가 다르다(1 · 30 · 30 · 30). 덜 읽은 몫은 뒤 카페가 받아 바퀴 합이 R 을 채운다
    const R = cycleReadTarget(12, 'd50')
    const cands = [1, 30, 30, 30]
    let left = R
    let opened = 0
    for (let k = 0; k < cands.length; k += 1) {
      const q = cycleDetailQuota({ ...base, newCount: cands[k]!, readShare: cafeReadShare({ readLeft: left, cafesLeft: cands.length - k }) }).quota
      opened += q
      left = Math.max(0, left - q)
    }
    check('🔴 바퀴 합은 R 을 넘지 않고 R 을 채운다(앞 카페가 1편만 읽어도)', opened === R, `${opened}/${R}`)
  }
  {
    const collector = readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf8')
    check('🔴 (d) 손 실행(env 없음)은 지금 바퀴 R ÷ 전체 카페 수',
      cafeReadShare({ readLeft: cycleReadTarget(12, 'd50'), cafesLeft: COLLECT_SOURCES.length }) === 4
        && /const readLeft = readSlot\?\.readLeft \?\? \(cycleIdx === null \? 0 : cycleReadTarget\(cycleIdx\)\)/.test(collector)
        && /const cafesLeft = 1 \+ \(readSlot\?\.cafesAfter \?\? COLLECT_SOURCES\.map\(\(s\) => s\.id\)\)\n\s*\.filter\(\(id\) => id !== CAFE_ID && findSource\(id\) !== null\)\.length/.test(collector))
  }
  {
    const runs: CycleRunLite[] = [
      { startedAt: '2026-12-15T13:21:00.000Z', detailRequests: 6 },
      { startedAt: '2026-12-15T13:22:00.000Z', detailRequests: 2 },
      { startedAt: '2026-12-15T11:21:00.000Z', detailRequests: 9 },
    ]
    check('🔴 실행기 차감 — 이 바퀴 시작 뒤 연 본문(실패 회차 포함) · 앞 바퀴는 빼지 않는다',
      detailRequestsSince(runs, Date.parse('2026-12-15T13:20:00.000Z')) === 8)
    /*
     * 🔴 (2026-12-24 · HOT-LANE PR-B) 회차 기록에 선택 칸 `hotDetailRequests` 가 더해졌다 — 그 칸이 없는 옛 기록 줄이
     *    판독(`collapseByRunId` · `isDetailSuccess`)을 그대로 지나고, 화제 차감에서는 0 으로 센다(남은 화제 몫을 줄이지 않는다).
     */
    const oldLine = JSON.parse(JSON.stringify({
      runId: 'r-old', source: 'navercafe:fixture', trigger: 'schedule', mode: 'detail', status: 'ok',
      startedAt: '2026-12-15T13:21:00.000Z', endedAt: '2026-12-15T13:30:00.000Z', code: null,
      listRows: 50, detailRequests: 3, bodyRows: 3, thinRows: 3, skippedSeen: 0, repeatedRows: 0, newUniqueThinRows: 3,
    })) as CollectRunRecord
    const read = collapseByRunId([oldLine])
    check('🔴 hotDetailRequests 없는 옛 회차 기록 — 판독 통과 · 상세 성공 그대로 · 화제 차감 0 · 읽는 수 차감 그대로',
      read.length === 1 && isDetailSuccess(read[0]!) && !('hotDetailRequests' in read[0]!)
        && detailRequestsSince(read, Date.parse('2026-12-15T13:20:00.000Z'), 'hotDetailRequests') === 0
        && detailRequestsSince(read, Date.parse('2026-12-15T13:20:00.000Z')) === 3)
  }
  // 🔴 (2026-12-07 Fable 판정 3 조건 6) 23:55 에 오늘 남은 수집 바퀴는 0 · 23:49 에는 23:50 하나
  check('🔴 23:55 의 「남은 수집 바퀴」 = 0 · 23:49 = 1(23:50)', cyclesAfterMinute(23 * 60 + 55) === 0 && cyclesAfterMinute(23 * 60 + 49) === 1,
    `${cyclesAfterMinute(23 * 60 + 55)} · ${cyclesAfterMinute(23 * 60 + 49)}`)

  check('🔴 실행기 env → 남은 R · 안 돈 카페 — 없거나 깨지면 손 실행(null)',
    readQuotaSlotOf({}) === null && readQuotaSlotOf({ [READ_LEFT_ENV]: 'x' }) === null && readQuotaSlotOf({ [READ_LEFT_ENV]: '-3' }) === null
      && JSON.stringify(readQuotaSlotOf({ [READ_LEFT_ENV]: '12', [CAFES_AFTER_ENV]: 'a, b,' })) === JSON.stringify({ readLeft: 12, cafesAfter: ['a', 'b'] })
      && JSON.stringify(readQuotaSlotOf({ [READ_LEFT_ENV]: '0' })) === JSON.stringify({ readLeft: 0, cafesAfter: [] }))
  // 배선 — 실행기가 R 을 정해 넘기고 줄인다 · 수집기가 몫을 쓴다
  const runner = readFileSync('scripts/micro-seed-navercafe-run.mts', 'utf8')
  const collector = readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf8')
  const sourcesCode = readFileSync('src/lib/collect-sources.ts', 'utf8')
  check('🔴 실행기가 이 바퀴 R 을 자리 × k 로 정하고 남은 R · 안 돈 카페를 넘긴다',
    /let readLeft = cycleIdx === null \? 0 : cycleReadTarget\(cycleIdx\)/.test(runner)
      && /\[READ_LEFT_ENV\]: String\(readLeft\), \[CAFES_AFTER_ENV\]: order\.slice\(i \+ 1\)\.map\(\(x\) => x\.id\)\.join\(','\)/.test(runner))
  check('🔴 실행기가 카페마다 실제로 연 본문만큼 R 을 줄인다',
    /const spent = detailRequestsSince\(collapseByRunId\(readRunRecords\(sourceIdOf\(s\.id\)\)\), cycleStartedAt\)\n\s*readLeft = Math\.max\(0, readLeft - spent\)/.test(runner))
  check('🔴 수집기가 남은 R 을 남은 카페 수로 고르게 나눈 몫을 쓴다',
    /const readShare = cafeReadShare\(\{ readLeft, cafesLeft \}\)/.test(collector) && /newCount, readShare,\n/.test(collector))
  check('🔴 옛 몫 규칙이 남아 있지 않다(하루 예산 비례 · 마지막 바퀴 전부 · 어제 후보 비율 가중)',
    !/expectedLater/.test(sourcesCode) && !/expectedLater/.test(collector) && !/남은 예산을 다 쓴다/.test(sourcesCode)
      && !/candidatesOfCycle|cycleHistoryOf|weights/.test(sourcesCode) && !/candidatesOfCycle|cycleHistoryOf|weights/.test(collector))
}

// ── ③ 목록 줄의 게시 구간 · 후보 창 · 쪽 규칙 ──
{
  const H = 3_600_000
  const listed = Date.parse('2026-11-19T04:20:00.000Z') // 13:20 KST
  const exactAt = (id: string, isoAt: string, extra: Partial<ListRowTiming> = {}): ListRowTiming =>
    ({ sourceArticleId: id, sourcePostedAt: isoAt, sourcePostedDay: null, ...extra })
  const dayOnly = (id: string, day: string): ListRowTiming => ({ sourceArticleId: id, sourcePostedAt: null, sourcePostedDay: day })
  const sp = listRowSpanOf(exactAt('1', '2026-11-19T03:00:00.000Z'), listed)
  check('정확한 시각 줄의 구간은 한 점이다', sp !== null && sp.oldestMs === sp.youngestMs && sp.orderMs === Date.parse('2026-11-19T03:00:00.000Z'))
  const yd = listRowSpanOf(dayOnly('2', '2026-11-18'), listed)
  check('🔴 어제 날짜만 줄 = [어제 00:00 KST, 오늘 00:00 KST] · 순서 점은 가운데',
    yd !== null && yd.oldestMs === Date.parse('2026-11-17T15:00:00.000Z') && yd.youngestMs === Date.parse('2026-11-18T15:00:00.000Z')
      && yd.orderMs === Date.parse('2026-11-18T03:00:00.000Z'), JSON.stringify(yd))
  const td = listRowSpanOf(dayOnly('3', '2026-11-19'), listed)
  check('🔴 오늘 날짜만 줄의 어린 끝은 목록을 본 시각에서 닫힌다(그날 끝이 아니다)',
    td !== null && td.youngestMs === listed && td.orderMs === (Date.parse('2026-11-18T15:00:00.000Z') + listed) / 2, JSON.stringify(td))
  check('시각 · 날짜를 모르거나 날짜가 달력에 없으면 구간이 없다',
    listRowSpanOf({ sourceArticleId: '4', sourcePostedAt: null, sourcePostedDay: null }, listed) === null
      && listRowSpanOf(dayOnly('5', '2026-11-31'), listed) === null && listRowSpanOf(exactAt('6', '어제 밤'), listed) === null)
  const edge = new Date(listed - ELIGIBILITY_WINDOW_MS).toISOString()
  const inside = new Date(listed - ELIGIBILITY_WINDOW_MS + 60_000).toISOString()
  check('🔴 후보 창 끝은 열려 있다 — 쓴 지 정확히 N 은 밖 · 1분 젊으면 안', !inCandidateWindow(exactAt('7', edge), listed) && inCandidateWindow(exactAt('8', inside), listed))
  check('고정 글은 창 안 시각이어도 후보 창 밖이다', !inCandidateWindow(exactAt('9', inside, { sourcePinned: true }), listed))
  check('🔴 고르는 한 줄 — 창 안이어도 댓글 0 · 못 읽음은 후보 아님 · 댓글 1 이면 순서 점',
    pickCandidateOf({ ...exactAt('10', inside), commentCount: 0 }, listed) === null
      && pickCandidateOf({ ...exactAt('10', inside), commentCount: null }, listed) === null
      && pickCandidateOf({ ...exactAt('10', inside), commentCount: 1 }, listed) === Date.parse(inside)
      && pickCandidateOf({ ...exactAt('11', edge), commentCount: 50 }, listed) === null)
  const page = (isos: string[]) => isos.map((t, i) => exactAt(String(100 + i), t))
  const at = (h: number): string => new Date(listed - h * H).toISOString()
  check('🔴 쪽의 일반 글이 전부 창 안이면 다음 쪽을 읽는다', readNextPage({ pageRows: page([at(0.5), at(5.9)]), page: 1, maxPages: 3, listedAtMs: listed }))
  check('🔴 한 줄이라도 창 밖이면 멈춘다(앞 줄이 창 안이어도)', !readNextPage({ pageRows: page([at(0.5), at(6.1), at(1)]), page: 1, maxPages: 3, listedAtMs: listed }))
  check('최대 쪽이면 멈춘다', !readNextPage({ pageRows: page([at(0.5)]), page: 3, maxPages: 3, listedAtMs: listed }))
  check('빈 쪽이면 멈춘다', !readNextPage({ pageRows: [], page: 1, maxPages: 3, listedAtMs: listed }))
  check('막힌 회차의 대체 길은 1쪽이라 다음 쪽을 읽지 않는다',
    !readNextPage({ pageRows: page([at(0.5)]), page: 1, maxPages: accountFallbackLaneOf(COLLECT_SOURCES.find((s) => s.id === 'remonterrace')!).maxListPages, listedAtMs: listed }))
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
