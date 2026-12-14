#!/usr/bin/env tsx
/**
 * 🔴 **Safari 수집 검사**(12-14 Chrome → Safari 이관 · S1) — 화면 판정 · 쿠키 단계 · 읽기 리듬 · 403 자동 시험 · 수집기 배선.
 *    네트워크 0 · DB 0 · Safari 0 · 운영 HOME 0 — 보호장치 장부는 임시 디렉터리(`setGuardRoot`)에만 쓴다.
 *    변이 하네스: `scripts/collect-safari-mutation.mts`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BREAKER, breakerOf, canRequest, newGuardState, recordFailure, recordRequest, recordSuccess } from '../src/lib/collect-guard'
import { ACCOUNT_PROTECTION_ALERT, BLOCK_ALERT } from '../src/lib/collect-run-record'
import { CYCLES } from '../src/lib/cycle-schedule'
import { classifyNavigation, guardedNavigate, GuardedNavigationError, readGuard, resetGuardRoot, setGuardRoot } from './lib/collect-guard-store.mjs'
import {
  ACCOUNT_COOKIE_NAMES, cookiesForHost, inferPageBlock, isNaverHost, navigationResponseOf, SHORT_PAGE_CHARS, webDriverCookieOf, type StorageCookie,
} from './lib/safari-browser.mjs'
import {
  CAFE_COUNT_ENV, CAFE_INDEX_ENV, CYCLE_READ_BUDGET_MS, CYCLE_STARTED_AT_ENV, cafeDeadlineMs, cycleSeedOf, cycleSlotOf,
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
check('🔴 본문 단계에서 막히면 다음 요청 없이 멈추고, 읽은 글을 남긴 뒤 던진다',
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

console.log(`\n${failN === 0 ? '✅' : '🔴'} Safari 수집 검사 — 통과 ${pass} · 실패 ${failN}\n`)
process.exit(failN === 0 ? 0 : 1)
