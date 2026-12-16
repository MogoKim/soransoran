/**
 * 네이버 카페 목록 단계 — 🔴 **어느 창으로 · 어느 장부로 · 몇 쪽을 읽나** (12-05 수집 재설계 · 창업자 12-04 승인)
 *
 * 왜 이 파일이 있는가:
 *   목록을 로그인 없는 창으로 옮기면 계정 하루 300 요청이 본문 · 회원 확인에만 쓰인다.
 *   창 · 장부 · 순서(목록 → 회원 확인 → 본문) · 회차 자동 대체가 한 자리에 있어야 가짜 browser 로 시험할 수 있다 —
 *   수집기(`micro-seed-collect-navercafe.mts`) 안에 두면 브라우저 없이는 확인할 수 없다.
 *
 * 🔴 네트워크 · 파일 · DB 를 직접 하지 않는다 — 창 열기 · 이동 · 읽기 · 회원 확인은 부르는 쪽이 넘긴다.
 * 🔴 고르는 줄은 길과 무관하게 하나다(`pickCandidateOf` · 2026-12-12 A) — 이 파일은 어느 창으로 몇 쪽을 읽는지만 정한다.
 */
import {
  accountFallbackLaneOf, laneOf, listSourceIdOf, readNextPage, sourceIdOf,
  type CollectLane, type CollectSource, type GuardSourceId, type ListRowTiming,
} from '../../src/lib/collect-sources'
import type { ListFallbackCode } from '../../src/lib/collect-run-record'
import { GuardedNavigationError } from './collect-guard-store.mjs'
import { boardListUrl, diagnoseEmptyList, summarizeProbes, type FrameProbe, type NaverListItem } from './micro-seed-navercafe.mjs'
import { CycleDeadlineStop } from './navercafe-pacing.mjs'

/** 🔴 글 · 목록 대신 네이버 로그인 화면이 열렸다 — 계정 창이면 세션이 풀린 것(`LOGIN_WALL`) · 로그인 없는 창이면 목록이 막힌 것 */
export class LoginWallStop extends Error {
  constructor(readonly url: string) { super(`로그인 화면으로 넘어갔다 (${url})`) }
}

/** 창을 여는 browser 의 최소 모양 — 가짜 browser 가 같은 모양으로 시험한다 */
export type LaneBrowser<P> = { newContext: (o: Record<string, unknown>) => Promise<{ newPage: () => Promise<P> }> }

/**
 * 🔴 **창을 연다.** 계정 창은 세션(`storageState`)으로, 목록 창은 **storageState 없는 다른 context** 로.
 *    두 창은 page 를 나눠 쓰지 않는다 — 쿠키가 섞이면 로그인 없는 목록이 계정 요청이 된다.
 */
export async function openLanePages<P>(browser: LaneBrowser<P>, input: { sessionPath: string }): Promise<{ listPage: P; accountPage: P }> {
  const account = await browser.newContext({ storageState: input.sessionPath, locale: 'ko-KR' })
  const accountPage = await account.newPage()
  return { listPage: await openAnonymousPage(browser), accountPage }
}

/** 로그인 없는 창 하나 — 🔴 storageState 를 넘기지 않는다 */
export async function openAnonymousPage<P>(browser: LaneBrowser<P>): Promise<P> {
  const anon = await browser.newContext({ locale: 'ko-KR' })
  return anon.newPage()
}

export type ListPhaseDeps<P> = {
  cafe: CollectSource
  listPage: P
  accountPage: P
  /** 보호장치를 지나 연다 — 로그인 화면이면 `LoginWallStop`, 막히면 `GuardedNavigationError` */
  navigate: (page: P, url: string, source: GuardSourceId) => Promise<void>
  readList: (page: P, pageNo: number, lane: CollectLane) => Promise<{ items: NaverListItem[]; probes: FrameProbe[] }>
  /** 목록 줄의 시각 — 목록을 본 시각 기준으로 푼다 */
  timingOf: (item: NaverListItem) => ListRowTiming
  /** 카페 홈 회원 확인(필요 없으면 요청 0 으로 끝난다) — 회원이 아니면 던진다 */
  memberCheck: () => Promise<void>
  now: () => Date
  pause: () => Promise<void>
  log: (line: string) => void
  timedOut: () => boolean
}

export type ListPhaseResult = {
  items: NaverListItem[]
  probes: FrameProbe[]
  /** 실제로 돈 길 — 자동 대체면 계정 창 대체 길(`accountFallbackLaneOf`) */
  lane: CollectLane
  pagesRead: number
  listFallback: ListFallbackCode | null
  fallbackReason: string | null
}

/** 🔴 로그인 없는 창 목록이 **막혔는가** — 로그인 화면 · 보낸 요청에 403 · 429. 보내기 전에 보호장치가 막은 것은 아니다 */
export function anonymousBlockOf(e: unknown): string | null {
  if (e instanceof LoginWallStop) return '로그인 화면'
  if (e instanceof GuardedNavigationError && e.phase === 'response' && (e.blockedBy === 'FORBIDDEN' || e.blockedBy === 'RATE_LIMIT')) {
    return `HTTP ${e.blockedBy === 'FORBIDDEN' ? 403 : 429}`
  }
  return null
}

/**
 * 🔴 **목록 단계 하나** — 순서는 목록(로그인 없는 창) → 회원 확인.
 *
 *    회차 자동 대체(12-05): 로그인 없는 목록이 막히면(로그인 화면 · 빈 목록 · 403/429 응답) 그 카페는 **그 회차만**
 *    같은 게시판을 계정 창으로 1쪽 읽는다(`accountFallbackLaneOf`) → `LIST_ANON_BLOCKED`. 세션 실패(`LOGIN_WALL`)가 아니다.
 *    🔴 고르는 줄은 같다 — 길이 바뀌어도 후보는 `pickCandidateOf` 하나가 정한다.
 *    🔴 403 은 목록 창의 차단기를 열고, 같은 카페 계정 창도 그 차단기를 보므로(`canRequest` sibling) 대체 요청은 보호장치가 막는다.
 *    🔴 보내기 전에 보호장치가 막은 것(예산 · 이미 열린 차단기)은 대체하지 않는다 — 그대로 던진다(회원 확인 · 본문 0).
 */
export async function runListPhase<P>(d: ListPhaseDeps<P>): Promise<ListPhaseResult> {
  const readPages = async (page: P, lane: CollectLane, source: GuardSourceId) => {
    const items: NaverListItem[] = []
    const probes: FrameProbe[] = []
    let pagesRead = 0
    for (let p = 1; ; p += 1) {
      // 🔴 바퀴 마감 뒤에는 목록을 새로 열지 않는다 — 본문 0편 마감이라 NETWORK 가 아니다(`CycleDeadlineStop` → OTHER)
      if (d.timedOut()) throw new CycleDeadlineStop('실행 timeout — 바퀴 마감 뒤라 목록을 열지 않았다')
      try {
        await d.navigate(page, boardListUrl({ cafeNo: d.cafe.cafeNo, menuId: lane.menuId, pageSize: lane.pageSize }, p), source)
      } catch (e) {
        // 🔴 로그인 없는 창의 하루 목록 상한에 닿았다 — 읽은 쪽까지로 고른다(계정 요청으로 바꾸지 않는다)
        if (!lane.listOnAccount && p > 1 && e instanceof GuardedNavigationError && e.phase === 'reserve' && e.blockedBy === 'budget') {
          d.log(`  목록 ${p}p — 로그인 없는 창 하루 상한 · 읽은 ${p - 1}쪽으로 고른다`)
          break
        }
        throw e
      }
      pagesRead = p
      await d.pause()
      const read = await d.readList(page, p, lane)
      items.push(...read.items)
      probes.push(...read.probes)
      d.log(`  목록 ${p}p → 누적 ${items.length}건`)
      // 🔴 0건일 때는 프레임별로 무슨 일이 있었는지 즉시 보여준다 — 한 줄짜리 "0건" 만 보고는 다음에 무엇을 고칠지 정할 수 없다
      if (read.items.length === 0) for (const line of summarizeProbes(read.probes)) d.log(`     · ${line}`)
      if (!readNextPage({ pageRows: read.items.map(d.timingOf), page: p, maxPages: lane.maxListPages, listedAtMs: d.now().getTime() })) break
      await d.pause()
    }
    return { items, probes, pagesRead }
  }

  const lane = laneOf(d.cafe)
  let blocked: string | null = null
  let anon: { items: NaverListItem[]; probes: FrameProbe[]; pagesRead: number } | null = null
  try {
    anon = await readPages(d.listPage, lane, listSourceIdOf(d.cafe.id))
    if (anon.items.length === 0) {
      const diag = diagnoseEmptyList(anon.probes)
      blocked = `빈 목록 [${diag.code}]`
    }
  } catch (e) {
    blocked = anonymousBlockOf(e)
    if (blocked === null) throw e
  }
  await d.memberCheck()
  if (blocked === null && anon !== null) {
    return { ...anon, lane, listFallback: null, fallbackReason: null }
  }
  const fallback = accountFallbackLaneOf(d.cafe)
  d.log(`  ⚠️ 로그인 없는 목록이 막혔다(${blocked}) — 이 회차만 계정 창(${fallback.boardLabel} · ${fallback.maxListPages}쪽)으로 읽는다 · LIST_ANON_BLOCKED`)
  const r = await readPages(d.accountPage, fallback, sourceIdOf(d.cafe.id))
  return {
    items: r.items, probes: [...(anon?.probes ?? []), ...r.probes], pagesRead: r.pagesRead,
    lane: fallback, listFallback: 'LIST_ANON_BLOCKED', fallbackReason: blocked,
  }
}
