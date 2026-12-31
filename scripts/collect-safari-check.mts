#!/usr/bin/env tsx
/**
 * 🔴 **Safari 수집 검사**(12-14 Chrome → Safari 이관 · S1) — 화면 판정 · 쿠키 단계 · 읽기 리듬 · 403 자동 시험 · 수집기 배선.
 *    네트워크 0 · DB 0 · Safari 0 · 운영 HOME 0 — 보호장치 장부는 임시 디렉터리(`setGuardRoot`)에만 쓴다.
 *    변이 하네스: `scripts/collect-safari-mutation.mts`.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BREAKER, breakerOf, canRequest, newGuardState, recordFailure, recordRequest, recordSuccess } from '../src/lib/collect-guard'
import { ACCOUNT_PROTECTION_ALERT, BLOCK_ALERT, cycleDependencyDown, DEPENDENCY_DOWN_ALERT, failureCodeOf, judgeRunHealth, RUN_STARTED_STALE_MS, type CollectRunRecord } from '../src/lib/collect-run-record'
import { CYCLES } from '../src/lib/cycle-schedule'
import { judgeSessionExpiry } from '../src/lib/naver-member-gate'
import { SESSION_BACKUP_KEEP_MS, sessionBackupPathOf } from '../src/lib/naver-session-canon'
import { notifyOncePerDay } from './lib/collect-alert.mjs'
import { classifyNavigation, guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot } from './lib/collect-guard-store.mjs'
import {
  ACCOUNT_COOKIE_NAMES, cookiesForHost, inferPageBlock, isNaverHost, isStaleSafariError, launchSafari, navigationResponseOf, purgeSessionBackup, sessionBackupPurgeAllowed, SHORT_PAGE_CHARS,
  WebDriverError, webDriverCookieOf, writeBackSession, type SafariBrowser, type StorageCookie, type WebDriverCookie,
} from './lib/safari-browser.mjs'
import {
  CAFE_COUNT_ENV, CAFE_INDEX_ENV, CYCLE_READ_BUDGET_MS, CYCLE_STARTED_AT_ENV, cafeDeadlineMs, CycleDeadlineStop, cycleDeadlineMs, cycleSeedOf, cycleSlotOf,
  deadlineStopFailed,
  DWELL_FLOOR_MS, DWELL_JITTER, DWELL_MAX_MS, DWELL_MIN_MS, fitDwellMs, readDwellMs, seededRandom, shuffledBy,
  START_OFFSET_MAX_MS, startOffsetMs,
} from './lib/navercafe-pacing.mjs'

const ROOT = join(import.meta.dirname, '..')
let pass = 0
let failN = 0
const check = (name: string, ok: boolean): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { failN += 1; console.log(`  🔴 ${name}`) }
}
const text = (f: string): string => readFileSync(join(ROOT, f), 'utf-8')

console.log('\n══ Safari 수집 검사 (S1) ══\n')

// ① 화면 판정 — 응답 코드가 없어서 화면 꼴로 본다
console.log('① 화면 판정')
const article = '오늘 은행 앱에서 본인 확인 하라길래 휴대전화 인증까지 했어요. '.repeat(40)
check('카페 글 본문의 「본인 확인 · 휴대전화 인증」은 보호조치가 아니다',
  inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '글', texts: [article] }) === null)
check('카페 밖 네이버 화면(nid)의 보호조치 문구는 protection',
  inferPageBlock({ url: 'https://nid.naver.com/user2/help/idSafetyRelease', title: '', texts: ['회원님의 아이디를 보호하고 있습니다. 보호조치 해제'] }) === 'protection')
check('보호 문구 없는 nid 화면(로그인)은 판정하지 않는다 — 로그인 화면은 주소로 따로 본다',
  inferPageBlock({ url: 'https://nid.naver.com/nidlogin.login', title: '네이버 : 로그인', texts: ['아이디 비밀번호 로그인'] }) === null)
check('제목 403 은 forbidden', inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '403 Forbidden', texts: [''] }) === 'forbidden')
check('짧은 화면의 접근 거부 문구는 forbidden',
  inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '', texts: ['접근이 거부되었습니다.'] }) === 'forbidden')
check('🔴 긴 글 안의 forbidden 낱말로는 막힘을 판정하지 않는다',
  inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '글', texts: [`${'가'.repeat(SHORT_PAGE_CHARS)} forbidden 403 forbidden`] }) === null)
check('🔴 「403 …」으로 시작하는 제목의 긴 글은 막힘이 아니다 — 제목도 짧은 화면에서만 본다',
  inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '403 에러 뜰 때 이렇게 했어요', texts: [article] }) === null
  && inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: 'Too many requests 가 떠요', texts: [article] }) === null)
check('🔴 네이버 화면은 점 경계로 본다 — 비슷한 이름의 남의 도메인은 네이버가 아니다',
  isNaverHost('naver.com') && isNaverHost('nid.naver.com') && !isNaverHost('evilnaver.com') && !isNaverHost('naver.com.evil.io')
  && inferPageBlock({ url: 'https://evilnaver.com/x', title: '', texts: ['아이디를 보호하고 있습니다. 보호조치 해제'] }) !== 'protection')
check('짧은 화면의 요청 과다 문구는 rate-limit',
  inferPageBlock({ url: 'https://cafe.naver.com/x/1', title: '', texts: ['요청이 너무 많습니다. 잠시 후 다시 시도해 주세요'] }) === 'rate-limit')
check('보통 목록 화면은 막힘이 아니다',
  inferPageBlock({ url: 'https://cafe.naver.com/x?iframe_url=/ArticleList.nhn', title: '카페', texts: ['목록', '제목 '.repeat(300)] }) === null)
check('🔴 화면 판정이 보호장치 숫자로 간다 — 403 · 보호조치 → FORBIDDEN · 429 → RATE_LIMIT · 정상 → 통과',
  classifyNavigation({ status: navigationResponseOf('forbidden')!.status() }) === 'FORBIDDEN'
  && classifyNavigation({ status: navigationResponseOf('protection')!.status() }) === 'FORBIDDEN'
  && classifyNavigation({ status: navigationResponseOf('rate-limit')!.status() }) === 'RATE_LIMIT'
  && navigationResponseOf(null) === null && classifyNavigation({ status: null }) === null)
check('WebDriver timeout 은 NETWORK 로 센다', classifyNavigation({ error: Object.assign(new Error('timeout: page load'), { code: 'timeout' }) }) === 'NETWORK')
check('🔴 fetch 시간 초과(DOMException · 숫자 code 23)도 NETWORK 로 센다 — 분류가 깨지지 않는다',
  classifyNavigation({ error: new DOMException('The operation was aborted due to timeout', 'TimeoutError') }) === 'NETWORK')
check('🔴 숫자 code 만 있는 오류도 분류가 던지지 않는다', (() => { try { return typeof classifyNavigation({ error: { code: 23 } }) === 'string' } catch { return false } })())
check('🔴 드라이버 요청이 한도에 끊기면 timeout 이름으로 바꾼다(수집기가 화면을 다시 읽고 · 보호장치가 NETWORK 로 센다)',
  /if \(name === 'TimeoutError' \|\| name === 'AbortError'\) throw new WebDriverError\('timeout'/.test(text('scripts/lib/safari-browser.mts')))

// ② 쿠키 단계
console.log('\n② 쿠키 단계')
const jar: StorageCookie[] = [
  { name: 'NID_AUT', value: 'v', domain: '.naver.com', path: '/', expires: 1900000000.5, httpOnly: true, secure: true },
  { name: 'NID_SES', value: 'v', domain: '.naver.com', path: '/', expires: -1, httpOnly: true, secure: true },
  { name: 'CAFE_ONLY', value: 'v', domain: 'cafe.naver.com', path: '/' },
  { name: 'WWW_ONLY', value: 'v', domain: 'www.naver.com', path: '/' },
]
const onCafe = cookiesForHost(jar, 'cafe.naver.com').map((c) => c.name)
check('cafe 화면에서 넣는 쿠키 = .naver.com + cafe 전용(www 전용 제외)',
  onCafe.join(',') === 'NID_AUT,NID_SES,CAFE_ONLY')
check('🔴 비슷한 이름의 남의 도메인에는 하나도 넣지 않는다', cookiesForHost(jar, 'evilnaver.com').length === 0)
check('계정 쿠키 이름 = NID_AUT · NID_SES', ACCOUNT_COOKIE_NAMES.join(',') === 'NID_AUT,NID_SES')
check('세션 쿠키(-1)는 만료를 넘기지 않는다 · 만료는 정수 초',
  webDriverCookieOf(jar[1]!).expiry === undefined && webDriverCookieOf(jar[0]!).expiry === 1900000000)
const adapter = text('scripts/lib/safari-browser.mts')
check('🔴 로그인 없는 이동 뒤마다 계정 쿠키가 없는지 다시 본다(창이 섞이면 멈춤)',
  /if \(pageMode === 'anon'\) \{[\s\S]{0,400}visibleCookieNames\(\)[\s\S]{0,200}throw new Error/.test(adapter))
check('🔴 계정 단계로 넘어간 뒤 계정 쿠키가 보이지 않으면 멈춘다',
  /const missing = ACCOUNT_COOKIE_NAMES\.filter\(\(n\) => !names\.includes\(n\)\)\n\s+if \(missing\.length > 0\) throw/.test(adapter))
check('🔴 UA · 자동화 표시를 건드리지 않는다(capabilities 는 browserName 하나)',
  /alwaysMatch: \{ browserName: 'safari' \}/.test(adapter) && !/userAgent|webdriver.*false|navigator\.webdriver/i.test(adapter))

// ③ 읽기 리듬
console.log('\n③ 읽기 리듬')
const r0 = (): number => 0
const r1 = (): number => 0.999999
check('짧은 글도 최소 20초 × (1 − 0.3) 머문다', readDwellMs(10, r0) === Math.round(DWELL_MIN_MS * (1 - DWELL_JITTER)))
check('긴 글은 90초 × (1 + 0.3) 를 넘지 않는다', readDwellMs(100_000, r1) <= Math.round(DWELL_MAX_MS * (1 + DWELL_JITTER)))
check('글 길이만큼 — 500자는 50초 근처', Math.abs(readDwellMs(500, () => 0.5) - 50_000) <= 1)
check('예산이 넉넉하면 자연 머묾 그대로', fitDwellMs(50_000, { nowMs: 0, deadlineMs: 10 * 60_000, remaining: 2 }) === 50_000)
check('🔴 예산이 모자라면 줄이되 하한 8초는 머문다(글을 건너뛰지 않는다)',
  fitDwellMs(50_000, { nowMs: 0, deadlineMs: 10_000, remaining: 5 }) === DWELL_FLOOR_MS)
check('예산 몫 = (남은 시간 / 남은 글) − 여는 시간',
  fitDwellMs(90_000, { nowMs: 0, deadlineMs: 100_000, remaining: 2 }) === 50_000 - 6_000)
check('🔴 바퀴 예산은 공급 +15분 앞에서 끝난다', CYCLE_READ_BUDGET_MS + 60_000 <= 15 * 60_000)
check('카페 몫 — 남은 바퀴 예산을 남은 카페 수로 나눈다',
  cafeDeadlineMs({ nowMs: 1_000, cycleStartedAtMs: 1_000, cafeIndex: 0, cafeCount: 4 }) === 1_000 + CYCLE_READ_BUDGET_MS / 4
  && cafeDeadlineMs({ nowMs: 1_000 + CYCLE_READ_BUDGET_MS, cycleStartedAtMs: 1_000, cafeIndex: 3, cafeCount: 4 }) === 1_000 + CYCLE_READ_BUDGET_MS)
check('손 실행(env 없음 · 깨진 값)은 지금부터 바퀴 예산 전부',
  cycleSlotOf({}).cycleStartedAtMs === null && cycleSlotOf({ [CYCLE_STARTED_AT_ENV]: 'x', [CAFE_INDEX_ENV]: '0', [CAFE_COUNT_ENV]: '4' }).cafeCount === 1
  && cycleSlotOf({ [CYCLE_STARTED_AT_ENV]: '5', [CAFE_INDEX_ENV]: '4', [CAFE_COUNT_ENV]: '4' }).cycleStartedAtMs === null
  && cafeDeadlineMs({ nowMs: 0, ...cycleSlotOf({}) }) === CYCLE_READ_BUDGET_MS)
check('실행기 env 를 그대로 읽는다', (() => {
  const s = cycleSlotOf({ [CYCLE_STARTED_AT_ENV]: '1000', [CAFE_INDEX_ENV]: '2', [CAFE_COUNT_ENV]: '4' })
  return s.cycleStartedAtMs === 1000 && s.cafeIndex === 2 && s.cafeCount === 4
})())
// 🔴 S2 ⑤ — 실행 시계는 바퀴 마감 하나다(옛 카페당 15분 timeout 지움)
check('바퀴 마감 = 바퀴 시작 + 예산(손 실행은 지금 + 예산)',
  cycleDeadlineMs({ nowMs: 9_000, cycleStartedAtMs: 1_000 }) === 1_000 + CYCLE_READ_BUDGET_MS
  && cycleDeadlineMs({ nowMs: 9_000, cycleStartedAtMs: null }) === 9_000 + CYCLE_READ_BUDGET_MS)
check('🔴 마지막 카페 몫의 끝 = 바퀴 마감(두 시계가 어긋나지 않는다)',
  cafeDeadlineMs({ nowMs: 5_000, cycleStartedAtMs: 1_000, cafeIndex: 3, cafeCount: 4 })
    === cycleDeadlineMs({ nowMs: 5_000, cycleStartedAtMs: 1_000 }))
{
  const collector = text('scripts/micro-seed-collect-navercafe.mts')
  const detailLoop = collector.slice(collector.indexOf('for (const [idx, id] of plan.picked.entries())'))
  check('🔴 수집기 실행 시계는 바퀴 마감 하나다(카페당 timeout 상수가 없다)',
    /const readUntilMs = cycleDeadlineMs\(\{ nowMs: Date\.now\(\), cycleStartedAtMs: slot\.cycleStartedAtMs \}\)/.test(collector)
    && !/RUN_TIMEOUT_MS/.test(collector) && !/RUN_TIMEOUT_MS/.test(text('scripts/lib/micro-seed-navercafe.mts')))
  check('🔴 목록 단계도 같은 마감을 본다', /timedOut: \(\) => Date\.now\(\) > readUntilMs,/.test(collector))
  const deadlineBranch = detailLoop.slice(detailLoop.indexOf('if (Date.now() > readUntilMs) {'), detailLoop.indexOf('await sleep(between(OPEN_GAP_MS'))
  const verdictAt = collector.indexOf('if (deadlineStopFailed({ deadlineLeft, bodyRows: runRecord?.bodyRows ?? 0 })) {')
  check('🔴 상세 단계 — 마감이 지나면 새 글을 열지 않고 멈춘다(열지 못한 고른 글 수를 관측 칸에 남긴다)',
    /^\s*for \(const \[idx, id\] of plan\.picked\.entries\(\)\) \{\n\s*if \(Date\.now\(\) > readUntilMs\) \{\n(\s*\/\/.*\n)?\s*deadlineLeft = plan\.picked\.length - idx\n\s*markRun\(\{ deadlineLeft \}\)\n[^\n]*\n\s*break\n/m.test(collector)
    && detailLoop.indexOf('if (Date.now() > readUntilMs)') < detailLoop.indexOf('detailRequests += 1'))
  check('🔴 (e) 본문을 읽고 마감에 멈춘 회차는 정상 종료 — 실패 판정이 아니다 · 막힘 변수(detailStop)를 쓰지 않는다',
    deadlineStopFailed({ deadlineLeft: 1, bodyRows: 2 }) === false && !/detailStop|throw/.test(deadlineBranch))
  check('🔴 (e) 마감 판정은 읽은 글을 파일로 남긴 뒤 · 막힘을 던진 뒤 · 종료 판정 앞이고, 되쓰기는 그 뒤다',
    verdictAt > collector.indexOf('if (collected.length > 0) {') && verdictAt > collector.indexOf('if (detailStop !== null) throw detailStop')
      && verdictAt < collector.indexOf('const terminal = judgeCollectTerminal(') && collector.indexOf('writeBackSession(sessionPath') > verdictAt)
  check('🔴 (f) 본문 0편으로 마감에 걸리면 실패다(조용히 넘기지 않는다)',
    deadlineStopFailed({ deadlineLeft: 3, bodyRows: 0 }) === true
      && /if \(deadlineStopFailed\(\{ deadlineLeft, bodyRows: runRecord\?\.bodyRows \?\? 0 \}\)\) \{\n\s*throw new CycleDeadlineStop\(`실행 timeout — 바퀴 마감/.test(collector))
  check('마감에 안 걸렸으면 마감 실패가 아니다', deadlineStopFailed({ deadlineLeft: null, bodyRows: 0 }) === false)
  // 🔴 (12-16 판정 결함 4) 본문 0편 마감은 NETWORK(연결 · 응답 실패)와 다른 코드로 적는다
  const deadlineMsg = new CycleDeadlineStop('실행 timeout — 바퀴 마감을 넘겼다(본문 0편 · 남은 3편은 다음 바퀴에 N 안이면 다시 후보)').message
  check('🔴 (f) 본문 0편 마감은 OTHER 로 적는다 — 같은 글자라도 마감 표시가 없으면 NETWORK(둘이 섞이지 않는다)',
    failureCodeOf({ message: deadlineMsg, cycleDeadline: true }) === 'OTHER' && failureCodeOf({ message: deadlineMsg }) === 'NETWORK'
    && failureCodeOf({ message: 'x', cycleDeadline: true, loginWall: true }) === 'LOGIN_WALL'
    && failureCodeOf({ message: 'x', cycleDeadline: true, blockedBy: 'FORBIDDEN' }) === 'HTTP_403')
  check('🔴 (f) 수집기 catch 가 마감 예외를 실패 코드로 넘기고 · 목록 단계도 마감에 같은 예외를 던진다',
    /cycleDeadline: e instanceof CycleDeadlineStop,/.test(collector)
    && /if \(d\.timedOut\(\)\) throw new CycleDeadlineStop\(/.test(text('scripts/lib/navercafe-list-lane.mts'))
    && !/if \(d\.timedOut\(\)\) throw new Error\(/.test(text('scripts/lib/navercafe-list-lane.mts')))
  check('🔴 마감 OTHER 는 차단 알림이 아니다(BLOCK_ALERT 밖)', BLOCK_ALERT.OTHER === undefined)
  check('🔴 회차 기록에 마감 관측 칸이 있다', /deadlineLeft\?: number \| null/.test(text('src/lib/collect-run-record.ts')))
  // 🔴 (12-16 판정 그 밖의 결함) 「끝나지 않은 회차」 나이도 같은 시계에서 — 옛 15분 리터럴(카페당 timeout) 대신 바퀴 예산 + 마무리 5분
  check('🔴 started 회차가 끝났어야 할 나이 = 바퀴 예산 + 마감 뒤 마무리 5분(시계는 하나)',
    RUN_STARTED_STALE_MS === CYCLE_READ_BUDGET_MS + 5 * 60_000 && !/15 \* 60_000/.test(text('src/lib/collect-run-record.ts')))
  {
    const NOWR = Date.UTC(2026, 11, 16, 3, 0)
    const rec = (ageMs: number): CollectRunRecord => ({
      runId: 'r', source: 'navercafe:x', trigger: 'schedule', mode: 'detail', status: 'started',
      startedAt: new Date(NOWR - ageMs).toISOString(), endedAt: null, code: null, listRows: 0, detailRequests: 0, bodyRows: 0,
      thinRows: 0, skippedSeen: 0, repeatedRows: 0, newUniqueThinRows: 0,
    })
    check('🔴 바퀴 예산 안의 started 는 도는 중 · 예산 + 마무리를 넘긴 started 는 끝나지 않은 회차',
      judgeRunHealth([rec(CYCLE_READ_BUDGET_MS + 60_000)], { nowMs: NOWR }).code === 'RUN_IN_PROGRESS'
      && judgeRunHealth([rec(RUN_STARTED_STALE_MS + 60_000)], { nowMs: NOWR }).code === 'RUN_STALE_STARTED')
  }
  check('🔴 락 TTL 은 바퀴 예산에서 끌어낸 30분이다',
    /export const LOCK_MAX_AGE_MS = 2 \* CYCLE_READ_BUDGET_MS \+ 5 \* 60_000/.test(text('scripts/lib/micro-seed-navercafe.mts'))
    && 2 * CYCLE_READ_BUDGET_MS + 5 * 60_000 === 30 * 60_000)
}
const seedA = cycleSeedOf(new Date(Date.UTC(2026, 11, 14, 13, 20)))
check('바퀴 씨앗은 KST 날짜 · 시각', seedA === '2026-12-14T22:20')
const a1 = seededRandom(seedA)
const a2 = seededRandom(seedA)
check('같은 씨앗 = 같은 난수열(되짚을 수 있다)', [0, 1, 2].every(() => a1() === a2()))
const ids = ['A', 'B', 'C', 'D']
const orders = new Set(Array.from({ length: 14 }, (_, i) => shuffledBy(ids, seededRandom(`2026-12-14T${String(i).padStart(2, '0')}:20`)).join('')))
check('🔴 바퀴마다 카페 순서가 바뀐다(하루 14바퀴에서 3가지 이상)', orders.size >= 3)
check('섞어도 카페는 그대로 넷', shuffledBy(ids, seededRandom('x')).slice().sort().join('') === 'ABCD' && ids.join('') === 'ABCD')
check('시작 지연 0~2분', startOffsetMs(r0) === 0 && startOffsetMs(r1) < START_OFFSET_MAX_MS && START_OFFSET_MAX_MS === 120_000)

// ④ 403 차단기 — 스스로 시험
console.log('\n④ 403 차단기')
const minGapMs = Math.min(...CYCLES.map((c, i) => ((CYCLES[(i + 1) % CYCLES.length]!.minute - c.minute + 1440) % 1440) * 60_000))
check('🔴 403 은 한 번에 열린다', BREAKER.FORBIDDEN.threshold === 1)
check('🔴 403 은 사람 해제 없이 쿨다운 뒤 스스로 시험한다', BREAKER.FORBIDDEN.requiresHuman === false)
check('🔴 쿨다운 < 가장 짧은 바퀴 간격 — 다음 바퀴가 꼭 한 편으로 시험한다', BREAKER.FORBIDDEN.cooldownMs < minGapMs && BREAKER.FORBIDDEN.cooldownMs >= 30 * 60_000)
// 한 바퀴 안의 가장 늦은 막힘 = 시작 지연 + 읽기 예산. 예산은 무른 선이라(글 하나를 여는 도중이면 넘긴다) 5분을 더 둔다
check('🔴 바퀴 끝에 막힌 카페도 다음 바퀴에 시험한다 — 쿨다운 ≤ 간격 − (시작 지연 + 읽기 예산 + 5분)',
  BREAKER.FORBIDDEN.cooldownMs <= minGapMs - (START_OFFSET_MAX_MS + CYCLE_READ_BUDGET_MS + 5 * 60_000))
const T0 = Date.UTC(2026, 11, 14, 5, 0)
const CD = BREAKER.FORBIDDEN.cooldownMs
let g = recordFailure(newGuardState('navercafe:wgang', '2026-12-14'), 'FORBIDDEN', T0)
check('열린 동안은 요청하지 않는다', breakerOf(g, 'FORBIDDEN', T0 + CD - 1) === 'open' && !canRequest(g, T0 + CD - 1).ok)
check('쿨다운 뒤 half-open — 한 편 시험', breakerOf(g, 'FORBIDDEN', T0 + CD) === 'half-open' && canRequest(g, T0 + CD).ok)
const probing = recordRequest(g, T0 + CD)
check('시험 한 편이 나가 있는 동안 두 번째는 없다', !canRequest(probing, T0 + CD + 1).ok)
check('🔴 시험이 막히면 다시 쿨다운만큼 닫힌다', breakerOf(recordFailure(probing, 'FORBIDDEN', T0 + CD + 5), 'FORBIDDEN', T0 + CD + 10) === 'open')
check('🔴 시험이 통과하면 닫힌다(사람 없이 다시 돈다)', breakerOf(recordSuccess(probing), 'FORBIDDEN', T0 + CD + 10) === 'closed')
g = newGuardState('navercafe:wgang', '2026-12-14')
check('알림 글이 「사람이 풀 때까지」를 말하지 않는다', !/사람이 풀/.test(BLOCK_ALERT.HTTP_403!.why) && new RegExp(`${CD / 60_000}분`).test(BLOCK_ALERT.HTTP_403!.why))
check('🔴 보호조치 알림에 창업자 할 일이 있다', /^창업자:/.test(ACCOUNT_PROTECTION_ALERT.why))

// ⑤ 보호장치 통합 — 화면이 403 꼴이면 장부에 FORBIDDEN 이 남는다(임시 장부)
console.log('\n⑤ 보호장치 통합')
const tmp = mkdtempSync(join(tmpdir(), 'collect-safari-check-'))
setGuardRoot(tmp)
try {
  const now = () => new Date(T0)
  let threw: unknown = null
  try {
    await guardedNavigate({ url: 'https://cafe.naver.com/x/1', source: 'navercafe:wgang', now, goto: async () => navigationResponseOf('forbidden') })
  } catch (e) { threw = e }
  check('🔴 403 꼴 화면 → GuardedNavigationError(FORBIDDEN · response)',
    threw instanceof GuardedNavigationError && threw.blockedBy === 'FORBIDDEN' && threw.phase === 'response')
  check('🔴 장부에 403 차단기가 열린다', breakerOf(readGuard('navercafe:wgang', new Date(T0)), 'FORBIDDEN', T0) === 'open')
  const ok = await guardedNavigate({ url: 'https://cafe.naver.com/y/1', source: 'navercafe:miznett', now, goto: async () => navigationResponseOf(null) })
  check('정상 화면은 통과하고 예산 1건', ok.state.requestsToday === 1)
} finally {
  resetGuardRoot()
  rmSync(tmp, { recursive: true, force: true })
}

// ⑥ 수집기 · 실행기 배선
console.log('\n⑥ 배선')
const collector = text('scripts/micro-seed-collect-navercafe.mts')
const runner = text('scripts/micro-seed-navercafe-run.mts')
check('🔴 수집기는 Safari 로 뜬다 — Playwright · Chrome 경로 0',
  /await launchSafari\(/.test(collector) && !/loadChromium|PLAYWRIGHT_SPECS|browserLaunchOptions|BROWSER_CHANNEL_ENV/.test(collector))
check('🔴 본문 연달아 빔 2편이면 멈춘다', /const EMPTY_BODY_STOP = 2\n/.test(collector)
  && /if \(emptyInRow >= EMPTY_BODY_STOP\) \{[\s\S]{0,200}break/.test(collector) && /\n      emptyInRow = 0\n/.test(collector))
check('🔴 (g) 본문 단계에서 막히면(403 등) 다음 요청 없이 멈추고, 읽은 글을 남긴 뒤 던진다 — 마감과 달리 실패다',
  /detailStop = e\n[\s\S]{0,200}break/.test(collector)
  && collector.indexOf('if (detailStop !== null) throw detailStop') > collector.indexOf('if (collected.length > 0) {')
  && collector.indexOf('if (detailStop !== null) throw detailStop') < collector.indexOf('const terminal = judgeCollectTerminal('))
check('🔴 보호조치는 모든 카페의 403 차단기를 연다',
  /page\.lastBlock\(\) === 'protection'[\s\S]{0,300}for \(const s of COLLECT_SOURCES\)[\s\S]{0,200}settleRequest\(sourceIdOf\(s\.id\), at, \{ ok: false, cls: 'FORBIDDEN' \}\)/.test(collector))
check('🔴 이미 열린 차단기로 막힌 회차(reserve)는 알리지 않는다',
  /e instanceof GuardedNavigationError && e\.phase === 'reserve' \? undefined : BLOCK_ALERT\[code\]/.test(collector))
check('🔴 글을 읽은 뒤 바퀴 예산 안에서 머문다(마지막 글 뒤는 0)',
  /const dwell = remaining === 0 \? 0\n\s+: fitDwellMs\(readDwellMs\(chars, Math\.random\), \{ nowMs: Date\.now\(\), deadlineMs, remaining \}\)/.test(collector)
  && /\n      if \(dwell > 0\) await sleep\(dwell\)\n    \}/.test(collector))
check('🔴 실행기가 씨앗 순서로 돌고 바퀴 시각 · 순번을 넘긴다',
  /for \(const \[i, s\] of order\.entries\(\)\)/.test(runner) && /\[CYCLE_STARTED_AT_ENV\]: String\(cycleStartedAt\)/.test(runner)
  && /await new Promise\(\(r\) => setTimeout\(r, offset\)\)/.test(runner))
check('실행기 dry-run 은 기다리지 않는다(지연은 --live 뒤)', runner.indexOf('if (!LIVE)') < runner.indexOf('setTimeout(r, offset)'))

// ⑦ 세션 정본 되쓰기(S2 ④) — 임시 디렉터리 · 값은 출력하지 않는다
console.log('\n⑦ 세션 되쓰기')
{
  const dir = mkdtempSync(join(tmpdir(), 'collect-safari-writeback-'))
  const NOW = Date.UTC(2026, 11, 15, 3, 0)
  const oldJar = [
    { name: 'NID_AUT', value: 'a0', domain: '.naver.com', path: '/', expires: 1900000000.5, httpOnly: true, secure: true, sameSite: 'Lax' },
    { name: 'NID_SES', value: 's0', domain: '.naver.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' },
    { name: 'NID_JKL', value: 'j0', domain: 'nid.naver.com', path: '/', expires: 1900000000, httpOnly: false, secure: true, sameSite: 'Lax' },
  ]
  const oldText = `${JSON.stringify({ cookies: oldJar, origins: [] }, null, 2)}\n`
  const wdc = (name: string, value: string, expiry?: number, domain = 'naver.com'): WebDriverCookie =>
    ({ name, value, domain, path: '/', secure: true, httpOnly: true, ...(expiry === undefined ? {} : { expiry }) })
  const good: WebDriverCookie[] = [wdc('NID_AUT', 'a1', 1900003600), wdc('NID_SES', 's1'), wdc('NEW_ONE', 'n1', 1900000000, '.cafe.naver.com')]
  let seq = 0
  const fresh = (text: string): string => {
    seq += 1
    const p = join(dir, `s${seq}`, 'soransoran-storage-state.json')
    mkdirSync(join(dir, `s${seq}`), { mode: 0o700 })
    writeFileSync(p, text, { mode: 0o600 })
    chmodSync(p, 0o600)
    return p
  }
  const mode = (p: string): number => statSync(p).mode & 0o777
  const unchanged = (p: string, text: string, r: { written: boolean }): boolean =>
    !r.written && readFileSync(p, 'utf-8') === text && mode(p) === 0o600 && !existsSync(sessionBackupPathOf(p))
  try {
    // 통과 — 같은 열쇠는 값 · 만료만 바뀌고, 다른 주소 쿠키는 남고, 새 쿠키는 붙는다 · 600 · 직전 사본
    const p1 = fresh(oldText)
    const r1 = writeBackSession(p1, good, new Date(NOW))
    const next = JSON.parse(readFileSync(p1, 'utf-8')) as { cookies: (StorageCookie & { sameSite?: string })[]; origins: unknown[] }
    const by = (n: string) => next.cookies.find((c) => c.name === n)
    check('🔴 검사 3칸을 지나면 덮는다 — 값 · 만료만 새것 · 도메인 표기 · 다른 칸 그대로 · 다른 주소 쿠키 남음 · 새 쿠키 붙음',
      r1.written && by('NID_AUT')?.value === 'a1' && by('NID_AUT')?.expires === 1900003600 && by('NID_AUT')?.domain === '.naver.com'
      && by('NID_AUT')?.sameSite === 'Lax' && by('NID_SES')?.value === 's1' && by('NID_SES')?.expires === -1
      && by('NID_JKL')?.value === 'j0' && by('NEW_ONE')?.value === 'n1' && next.cookies.length === 4 && Array.isArray(next.origins))
    check('🔴 덮은 정본 · 직전 사본이 둘 다 600 이고 사본은 옛 바이트 그대로',
      mode(p1) === 0o600 && existsSync(sessionBackupPathOf(p1)) && mode(sessionBackupPathOf(p1)) === 0o600
      && readFileSync(sessionBackupPathOf(p1), 'utf-8') === oldText)
    check('🔴 되쓰기 사유에 쿠키 값이 없다', !/a1|s1|n1|a0|s0/.test(r1.reason))
    const again = writeBackSession(p1, good, new Date(NOW))
    check('바뀐 쿠키가 없으면 쓰지 않는다', !again.written && readFileSync(sessionBackupPathOf(p1), 'utf-8') === oldText)
    // (f) 인증 쿠키 없음 · 만료 당겨짐 · 모양 깨짐 → 정본 바이트 불변 · 600 · 사본 0
    const p2 = fresh(oldText)
    check('🔴 이번에 읽은 쿠키에 NID_AUT 가 없으면 덮지 않는다(정본 바이트 불변 · 600)',
      unchanged(p2, oldText, writeBackSession(p2, [wdc('NID_SES', 's1'), wdc('NEW_ONE', 'n1')], new Date(NOW))))
    const p3 = fresh(oldText)
    check('🔴 NID_AUT 만료가 앞당겨지면 덮지 않는다',
      unchanged(p3, oldText, writeBackSession(p3, [wdc('NID_AUT', 'a1', 1800000000), wdc('NID_SES', 's1')], new Date(NOW))))
    const p4 = fresh(oldText)
    check('🔴 세션 쿠키(NID_SES · 끝 없음)를 날짜 있는 쿠키로 바꾸면 당겨진 것이다 — 덮지 않는다',
      unchanged(p4, oldText, writeBackSession(p4, [wdc('NID_AUT', 'a1', 1900003600), wdc('NID_SES', 's1', 1900003600)], new Date(NOW))))
    const broken = `${JSON.stringify({ cookies: oldJar }, null, 2)}\n`
    const p5 = fresh(broken)
    check('🔴 지금 정본이 storageState 모양이 아니면(origins 없음) 덮지 않는다', unchanged(p5, broken, writeBackSession(p5, good, new Date(NOW))))
    const p6 = fresh('{ not json')
    check('🔴 지금 정본이 깨진 JSON 이면 덮지 않는다', unchanged(p6, '{ not json', writeBackSession(p6, good, new Date(NOW))))
    const p7 = fresh(oldText)
    check('🔴 합친 결과의 NID_AUT 가 이미 만료면 덮지 않는다',
      unchanged(p7, oldText, writeBackSession(p7, good, new Date(1900003600 * 1000 + 1000))))
    // (12-16 판정 결함 1) ③-가 — 정본의 인증 쿠키에 만료 날짜가 있는데 새 쿠키에 만료가 없으면(-1) 그 쿠키는 덮지 않는다
    const p8 = fresh(oldText)
    const r8 = writeBackSession(p8, [wdc('NID_AUT', 'a1'), wdc('NID_SES', 's0')], new Date(NOW))
    check('🔴 반례 — 정본 NID_AUT 날짜 있음 · 새 쿠키 만료 없음(-1) → 정본 바이트 불변 · 사유에 이름만(값 없음)',
      unchanged(p8, oldText, r8) && r8.reason.includes('만료 날짜 유지 NID_AUT') && !/a1|s0|a0/.test(r8.reason))
    const p9 = fresh(oldText)
    const r9 = writeBackSession(p9, [wdc('NID_AUT', 'a1'), wdc('NID_SES', 's1'), wdc('NEW_ONE', 'n1', 1900000000, '.cafe.naver.com')], new Date(NOW))
    const next9 = JSON.parse(readFileSync(p9, 'utf-8')) as { cookies: StorageCookie[] }
    const by9 = (n: string) => next9.cookies.find((c) => c.name === n)
    check('🔴 다른 쿠키가 바뀌어 덮어도 날짜 있는 NID_AUT 는 옛 값 · 옛 만료 그대로(세션 쿠키 NID_SES 는 새 값)',
      r9.written && by9('NID_AUT')?.value === 'a0' && by9('NID_AUT')?.expires === 1900000000.5
      && by9('NID_SES')?.value === 's1' && by9('NEW_ONE')?.value === 'n1' && r9.reason.includes('만료 날짜 유지 NID_AUT'))
    // 가드가 「세션 만료 7일 전」 예고를 살린다 — 5일 뒤 만료 정본 + 만료 없는 새 쿠키 → 되쓴 뒤에도 예고 true
    const soon = Math.floor(NOW / 1000) + 5 * 86_400
    const soonJar = oldJar.map((c) => (ACCOUNT_COOKIE_NAMES.includes(c.name) ? { ...c, expires: soon } : c))
    const soonText = `${JSON.stringify({ cookies: soonJar, origins: [] }, null, 2)}\n`
    check('정본 예고 전제 — 되쓰기 전 5일 뒤 만료면 예고 true', judgeSessionExpiry(soonJar, NOW).warn)
    const p10 = fresh(soonText)
    const r10 = writeBackSession(p10, [wdc('NID_AUT', 'a1'), wdc('NID_SES', 's1'), wdc('NEW_ONE', 'n1', 1900000000, '.cafe.naver.com')], new Date(NOW))
    const after10 = (JSON.parse(readFileSync(p10, 'utf-8')) as { cookies: StorageCookie[] }).cookies
    const v10 = judgeSessionExpiry(after10, NOW)
    check('🔴 가드가 judgeSessionExpiry 의 7일 전 경고를 살린다 — 되쓴 뒤에도 예고 true · 가장 이른 만료가 날짜',
      r10.written && v10.warn && v10.soonest !== null && v10.soonest.daysLeft === 5
      && after10.filter((c) => ACCOUNT_COOKIE_NAMES.includes(c.name)).every((c) => c.expires === soon))
    // 사본 정리 — 하루 지난 사본만 지운다
    const bak = sessionBackupPathOf(p1)
    check('하루 안 사본은 남긴다', purgeSessionBackup(p1, new Date(NOW)) === 'kept' && existsSync(bak))
    const old = (NOW - SESSION_BACKUP_KEEP_MS - 60_000) / 1000
    utimesSync(bak, old, old)
    check('🔴 하루 지난 사본은 지운다', purgeSessionBackup(p1, new Date(NOW)) === 'removed' && !existsSync(bak))
    check('사본이 없으면 none', purgeSessionBackup(p2, new Date(NOW)) === 'none')
    // (12-16 판정 결함 6) 사본 정리는 로그인 상태로 본문을 1편 이상 읽은 회차만 — 실패 회차가 되돌릴 사본을 지우지 않는다
    check('🔴 사본 정리는 로그인 상태 · 본문 1편 이상인 회차만(본문 0 · 로그인 없음이면 지우지 않는다)',
      sessionBackupPurgeAllowed({ loggedIn: true, bodyRows: 1 }) && !sessionBackupPurgeAllowed({ loggedIn: true, bodyRows: 0 })
      && !sessionBackupPurgeAllowed({ loggedIn: false, bodyRows: 5 }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // (g) 배선 — 계정 단계만 읽고 · 닫기 전에 읽고 · 정상 종료가 확정된 뒤 한 번만 쓴다
  check('🔴 되쓰기 재료는 계정 단계일 때만 읽는다(로그인 없는 단계면 null)',
    /async accountCookies\(\) \{\n\s+if \(mode !== 'account'\) return null/.test(adapter))
  check('🔴 수집기는 브라우저를 닫기 전에 계정 쿠키를 읽는다',
    /freshAccountCookies = await browser\.accountCookies\(\)\.catch\(\(\) => null\)\n\s+await browser\.close\(\)/.test(collector))
  const wb = collector.indexOf('writeBackSession(sessionPath')
  check('🔴 되쓰기는 한 곳 · 정상 종료가 확정된 뒤(본문 단계 막힘을 던진 뒤 · 종료 판정 실패가 끝난 뒤)',
    collector.split('writeBackSession(').length === 2 && wb > collector.indexOf('if (detailStop !== null) throw detailStop')
    && wb > collector.indexOf('await endWithSessionFailure(terminal,') && wb < collector.indexOf('const open = async (page: NaverPage'))
  const purgeAt = collector.indexOf('purgeSessionBackup(sessionPath')
  check('🔴 하루 지난 사본 정리는 회차 끝 한 곳 — 되쓰기 뒤 · 로그인 상태로 본문을 읽은 회차만(회차 시작에서 지우지 않는다)',
    collector.split('purgeSessionBackup(sessionPath').length === 2 && purgeAt > wb && purgeAt < collector.indexOf('const open = async (page: NaverPage')
    && /sessionBackupPurgeAllowed\(\{ loggedIn: freshAccountCookies !== null, bodyRows: runRecord\?\.bodyRows \?\? 0 \}\)\) \{\n\s*try \{\n\s*if \(purgeSessionBackup\(sessionPath/.test(collector))
}

// ⑨ 답하지 않는 Safari(12-21) — 끄고 한 번만 다시 · 모두 실패한 바퀴만 알림
console.log('\n⑨ 답하지 않는 Safari')
{
  // 12-20 20:43 재부팅 뒤 회차 기록에 남은 문구 그대로다
  const stale = new WebDriverError('session not created', 'Could not create a session: The session timed out while connecting to a Safari instance. Please try again.')
  const wrap = (cause: unknown): Error => new Error('Safari 자동화 세션을 못 열었다', { cause })
  const okBrowser = {} as SafariBrowser
  const run = async (fails: unknown[], quit: (() => Promise<boolean>) | null): Promise<{ opened: number; quits: number; got: boolean }> => {
    let opened = 0
    let quits = 0
    const opts = quit === null ? {} : { quitStaleSafari: async () => { quits += 1; return quit() } }
    const got = await launchSafari(opts, async () => {
      const e = fails[opened]
      opened += 1
      if (e !== undefined) throw e
      return okBrowser
    }).then((b) => b === okBrowser, () => false)
    return { opened, quits, got }
  }
  const same = (r: { opened: number; quits: number; got: boolean }, opened: number, quits: number, got: boolean): boolean =>
    r.opened === opened && r.quits === quits && r.got === got
  const quitOk = async (): Promise<boolean> => true
  check('🔴 답하지 않는 Safari → 끄고 한 번 다시 열어 성공', same(await run([wrap(stale)], quitOk), 2, 1, true))
  check('🔴 다시 열어도 같으면 실패로 끝낸다 — 두 번 끄지 않는다', same(await run([wrap(stale), wrap(stale)], quitOk), 2, 1, false))
  check('🔴 Safari 를 못 끄면 다시 열지 않는다', same(await run([wrap(stale)], async () => false), 1, 1, false))
  check('🔴 정상이면 Safari 를 끄지 않는다', same(await run([], quitOk), 1, 0, true))
  check('🔴 끄는 함수를 안 넘기면(손 실행) Safari 를 끄지 않는다', same(await run([wrap(stale)], null), 1, 0, false))
  for (const [label, cause] of [
    ['원격 자동화 꺼짐', new WebDriverError('session not created', "You must enable 'Allow remote automation' in the Developer section")],
    ['다른 세션', new WebDriverError('session not created', 'The Safari instance is already paired with another WebDriver session.')],
    ['드라이버 무응답', new WebDriverError('timeout', 'The session timed out while connecting to a Safari instance')],
    ['까닭 없음', undefined],
  ] as const) {
    check(`🔴 다른 실패(${label})는 Safari 를 끄지 않고 바로 실패`, !isStaleSafariError(cause) && same(await run([wrap(cause)], quitOk), 1, 0, false))
  }
  check('🔴 세션을 못 연 오류가 원래 까닭을 담는다(없으면 다시 열기가 영영 안 돈다)',
    /throw new Error\(`Safari 자동화 세션을 못 열었다[\s\S]{0,260}\{ cause: e \}\)/.test(adapter))
  check('🔴 이 사용자의 Safari 만 이름 그대로 끈다', /\['-x', '-U', String\(process\.getuid\?\.\(\) \?\? ''\), 'Safari'\]/.test(adapter))
  const collector = text('scripts/micro-seed-collect-navercafe.mts')
  check('🔴 수집기 — 정기 회차에서만 끄는 함수를 넘긴다 · 다른 자리는 넘기지 않는다',
    collector.includes('quitStaleSafari: slot.cycleStartedAtMs === null ? undefined : quitSafari,') && collector.split('quitStaleSafari').length === 2)

  const since = Date.parse('2026-12-20T15:00:00.000Z')
  const rec = (over: Partial<CollectRunRecord>): CollectRunRecord => ({ startedAt: '2026-12-20T15:01:00.000Z', status: 'failed', code: 'RUNTIME_DEPENDENCY', ...over } as CollectRunRecord)
  const old = rec({ startedAt: '2026-12-20T13:01:00.000Z', status: 'ok', code: null })
  check('🔴 모든 카페가 브라우저를 못 열면 참 — 앞 바퀴 성공은 보지 않는다', cycleDependencyDown([[old, rec({})], [rec({})]], since))
  check('🔴 한 곳이라도 성공 · 다른 실패 · 회차 없음이면 거짓',
    !cycleDependencyDown([[rec({})], [rec({ status: 'ok', code: null })]], since)
    && !cycleDependencyDown([[rec({})], [rec({ code: 'LOCK_BUSY' })]], since)
    && !cycleDependencyDown([[rec({})], [rec({ startedAt: '2026-12-20T13:01:00.000Z' })]], since)
    && !cycleDependencyDown([[rec({})], []], since) && !cycleDependencyDown([], since))
  const runner = text('scripts/micro-seed-navercafe-run.mts')
  check('🔴 실행기 — 모든 카페를 돈 뒤 그 판정이 참일 때만 알린다 · 종료 코드는 그대로',
    /if \(failed\.length === order\.length\n\s*&& cycleDependencyDown\([^\n]*cycleStartedAt\)\) \{[\s\S]{0,120}await notifyOncePerDay\(key, alert\)\n\}/.test(runner)
    && runner.indexOf('await notifyOncePerDay(') > runner.indexOf('failed.push(s.id)')
    && runner.trimEnd().endsWith('process.exit(failed.length === 0 ? 0 : 1)'))
  check('🔴 알림에 창업자가 지금 할 일이 있다', DEPENDENCY_DOWN_ALERT.next.startsWith('창업자: '))

  const dir = mkdtempSync(join(tmpdir(), 'collect-alert-'))
  try {
    const { key, ...alert } = DEPENDENCY_DOWN_ALERT
    let sends = 0
    let ok = true
    const deps = (at: string, boom = false): Parameters<typeof notifyOncePerDay>[2] => ({
      dir, now: new Date(at), send: async () => { sends += 1; if (boom) throw new Error('x'); return { sent: ok, reason: 'x' } },
    })
    ok = false
    await notifyOncePerDay(key, alert, deps('2026-12-21T00:10:00+09:00'))
    ok = true
    await notifyOncePerDay(key, alert, deps('2026-12-21T01:50:00+09:00'))
    check('🔴 못 보낸 알림은 보낸 것으로 적지 않는다', sends === 2)
    await notifyOncePerDay(key, alert, deps('2026-12-21T23:50:00+09:00'))
    const sameDay = sends
    await notifyOncePerDay(key, alert, deps('2026-12-22T00:10:00+09:00'))
    check('🔴 같은 날(KST)은 한 번 · 다음 날은 다시', sameDay === 2 && (sends as number) === 3)
    check('🔴 알림이 던져도 회차는 흔들리지 않는다', await notifyOncePerDay('OTHER', alert, deps('2026-12-22T00:10:00+09:00', true)).then(() => sends === 4, () => false))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

console.log(`\n${failN === 0 ? '✅' : '🔴'} Safari 수집 검사 — 통과 ${pass} · 실패 ${failN}\n`)
process.exit(failN === 0 ? 0 : 1)
