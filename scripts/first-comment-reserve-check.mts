#!/usr/bin/env tsx
/**
 * 🔴 첫 댓글 돈 몫 검사 — 하루 건수 상한 없이(2026-12-10 · 500 삭제) 돈 하나로 막는 하루를 흉내 낸다 (2026-12-08 · W6 → 12-10)
 *
 *   npm run check:first-comment-reserve
 *
 * 순수 함수만 돈다 — DB 0 · provider 0 · write 0. 트랜잭션 배선은 격리 DB 검사(`persona:followup-db-check`)가 본다.
 * 변이 시험(`first-comment-reserve-mutation.mts`)이 `RESERVE_MODULE` 로 변이 모듈을 주입한다.
 *
 * 잡는 것
 *   ① 정상 날(글 50) — 돈에 안 막힌다 · 지출 < 알림 선 $1.8 · 첫 댓글 전부 10분 안
 *   ② 글 60편 날 — 하루 Persona 댓글이 500 을 넘는다 · 돈 말고 막는 것이 없다 · 20시 글도 첫 댓글 + 추가 댓글
 *   ③ 글이 더 많은 날(120) — 돈 선에서 멈춘다(지출 ≤ 막는 선) · 500 을 넘긴 뒤에 멈춘다
 *   ④ 몫을 모르면 추가 댓글만 0 — 첫 댓글은 그대로
 *   ⑤ 몫 재료 — 읽는 중(3~9분) 글 · 어제 저녁 글도 기다리는 글로 센다 · 대화 마감(8시간) 지난 글은 안 센다
 *   감도 — 돈이 빠듯한 날 몫을 끄면 낮의 추가 댓글이 저녁 첫 댓글 돈을 먹는다(이 줄이 FAIL 이면 흉내가 사고를 재현하지 못한다)
 *
 * 🔴 흉내는 실제와 같은 함수를 쓴다 — 첫 댓글 자리: `judgeBootstrapBudget` + 공통 재검사 비교(`총 상한 − 오늘 사용 > 0`),
 *    첫 댓글 돈: `judgeSpend` 의 `DAILY_EXHAUSTED` 비교(정산 + 이번 예약 > 하루 상한이면 막음),
 *    추가 댓글: `judgeFollowupTick`(첫 댓글 대기 양보 · 공유 장부 − 첫 댓글 돈 몫) 그대로. 실제보다 강한 fixture 를 만들지 않는다.
 * 🟡 추가 댓글 profile 은 넉넉하게 둔다(건수 10000 · USD 10) — 돈 선(장부)만 남겼을 때를 보려는 것이다.
 *    운영 profile(하루 513건 · $1.50)은 이보다 먼저 추가 댓글을 멈출 수 있다 — 공급에 비례해 다시 정하는 운영 파일이다.
 * 🟡 1건 실제 비용 $0.0024 = 정상 날 실측(12-07~09 하루 $1.0~1.23 ÷ 약 500건) · 예약액 = 실제 × 1.5(`COMMENT_LOOP_HEADROOM_DEFAULT`).
 * 🟡 글마다 원하는 댓글 수(`demand`) — 정상 날은 10(실측 하루 약 500건 ÷ 글 50) · 뜨거운 날은 글당 구조 상한(지금 20).
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as BudgetModule from '../src/lib/persona-comment-bootstrap-budget'
import { LADDER_RULE } from '../src/lib/ladder-table'
import { profileOf } from '../src/lib/scale-profile'
import { FOLLOWUP_PROFILE_ALL_STAGES, FOLLOWUP_PROFILE_VERSION, judgeFollowupTick } from '../src/lib/persona-comment-followup'
import {
  COMMENT_DAILY_USD_NOTICE, COMMENT_LOOP_HEADROOM_DEFAULT, commentDailyCapOf, commentSpendNoticeOf,
} from '../src/lib/persona-comment-auto-lane'
import { PERSONA_COMMENTS_PER_POST_MAX } from '../src/lib/persona-target-rules'
import { THREAD_DEADLINE_MS } from '../src/lib/persona-thread-target'

const here = dirname(fileURLToPath(import.meta.url))
const M = (await import(process.env.RESERVE_MODULE ?? join(here, '../src/lib/persona-comment-bootstrap-budget.ts'))) as typeof BudgetModule

let failures = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const MIN = 60_000
/** 🔴 첫 댓글을 받을 수 있는 기간 = 대화 마감(8시간) — `countManagedPostsToday` 가 넘기는 값과 같다 */
const WINDOW = THREAD_DEADLINE_MS
/** 2026-12-07 00:00 KST */
const DAY0 = Date.parse('2026-12-07T00:00:00+09:00')
const at = (h: number, m: number): number => DAY0 + (h * 60 + m) * MIN
const clockAt = (nowMs: number): BudgetModule.ManagedClock => ({ nowMs, dayStartMs: DAY0, awaitingWindowMs: WINDOW })
type AuthorKind = BudgetModule.ManagedPostFacts['authorKind']
function fact(publishedAtMs: number, personaCommentCount: number, authorKind: AuthorKind = 'persona'): BudgetModule.ManagedPostFacts {
  return { authorKind, externalSourced: false, personaCommentCount, publishedAtMs }
}

// ═════════ ⑤ 몫의 재료 ═════════
{
  const now = at(12, 0)
  const m = M.countManagedPosts([
    fact(at(11, 58), 0), // 읽는 중(2분) — 기다린다
    fact(at(11, 30), 0), // 30분 — 기다린다
    fact(at(11, 0), 0), // 61분 — 재는 60분은 지났지만 대화 마감 안이다 — 기다린다
    fact(at(3, 59), 0), // 8시간 1분 — 대화 마감이 지났다
    fact(at(11, 50), 1), // 첫 댓글 있음
    fact(at(11, 55), 0, 'admin'), // 관리자 글 — 기다리지만 Persona 공개 수에는 안 든다
    fact(at(11, 40), 0, 'operator'), // 운영자 글 — 자동 예산 밖
    fact(at(12, 5), 0), // 미래 — 아직 공개 전
  ], clockAt(now))
  check('⑤ 🔴 읽는 중(3~9분 지연 안) 글 · 61분 된 글도 기다리는 글이다 · 8시간 지난 글 · 운영자 글 · 미래 글은 아니다',
    m.awaitingFirstComment === 4, `기다리는 글 ${m.awaitingFirstComment}`)
  check('⑤ 오늘 공개 Persona 글 = Persona 작성 · 공개 시각이 지금 이전(관리자 · 운영자 · 미래 제외)',
    m.personaPostsToday === 5, `오늘 공개 ${m.personaPostsToday}`)
  const night = M.countManagedPosts([fact(at(0, 0) - 5 * MIN, 0), fact(at(0, 0) - 90 * MIN, 0)], clockAt(at(0, 20)))
  check('⑤ 🔴 어제 23:55 · 22:30 글은 자정 뒤에도 기다리는 글이다 · 오늘 공개 수에는 안 든다',
    night.awaitingFirstComment === 2 && night.personaPostsToday === 0, JSON.stringify(night))
  const noClock = M.countManagedPosts([fact(at(11, 58), 0)])
  check(`⑤ 시계 없이 세면 몫 재료는 모름(null) — 지어내지 않는다 · 자리는 글당 ${PERSONA_COMMENTS_PER_POST_MAX}`,
    noClock.awaitingFirstComment === null && noClock.personaPostsToday === null && noClock.openSlots === PERSONA_COMMENTS_PER_POST_MAX,
    `자리 ${noClock.openSlots}`)
}

// ═════════ 몫 ═════════
const target = profileOf('d50').dailyTarget
{
  const r = M.firstCommentReserveOf(M.countManagedPosts([], clockAt(at(0, 1))), 'd50')
  check(`몫 — 자정 직후(공개 0) = d50 목표 ${target}`, r?.reserve === target, r?.detail)
  const done = M.firstCommentReserveOf(M.countManagedPosts(
    Array.from({ length: target }, (_, i) => fact(at(0, 10 + i * 20), 1)), clockAt(at(23, 59))), 'd50')
  check('🔴 남은 공개 예정 0 · 기다리는 글 0 → 몫 0(추가 댓글이 장부 끝까지 쓴다)', done?.reserve === 0, done?.detail)
  const over = M.firstCommentReserveOf(M.countManagedPosts(
    Array.from({ length: target + 3 }, (_, i) => fact(at(0, 10 + i * 20), 1)), clockAt(at(23, 59))), 'd50')
  check('목표보다 많이 공개된 날 — 남은 공개 0(음수 몫 없음)', over?.reserve === 0 && over.scheduledLeft === 0)
  const mid = M.firstCommentReserveOf(M.countManagedPosts(
    [fact(at(11, 58), 0), ...Array.from({ length: 10 }, (_, i) => fact(at(1, i * 30), 2))], clockAt(at(12, 0))), 'd50')
  check('몫 = 기다리는 글 + 남은 공개(목표 − 오늘 공개)', mid?.reserve === 1 + (target - 11), mid?.detail)
}

// ═════════ ④ 모름 ═════════
{
  const m = M.countManagedPosts([fact(at(11, 58), 0)], clockAt(at(12, 0)))
  check('④ 관리형 조회 실패(null) → 몫 모름', M.firstCommentReserveOf(null, 'd50') === null)
  check('④ 그날 단계 모름 → 몫 모름', M.firstCommentReserveOf(m, null) === null)
  check('④ 정본 밖 단계 → 몫 모름', M.firstCommentReserveOf(m, 'd100') === null && M.firstCommentReserveOf(m, 'D50') === null)
  check('④ 시계 없는 셈 → 몫 모름', M.firstCommentReserveOf(M.countManagedPosts([fact(at(11, 58), 0)]), 'd50') === null)
}

// ═════════ 하루 흉내 — 돈 하나로 막는 날 ═════════
const ACTUAL_USD = 0.0024
const RESERVE_USD = ACTUAL_USD * COMMENT_LOOP_HEADROOM_DEFAULT
const CAP_D50 = commentDailyCapOf('d50')
const ROOMY_PROFILE = {
  v: FOLLOWUP_PROFILE_VERSION, stage: FOLLOWUP_PROFILE_ALL_STAGES, dailyCount: 10_000, dailyUsd: 10, runMax: 25,
  perPersonaDailyMax: 99, approvedBy: 'fixture-founder', approvedAt: '2026-12-07T00:00:00+09:00',
}
const EVENING = [[19, 11], [19, 51], [20, 0], [20, 40], [21, 11], [21, 51], [22, 31], [23, 10]] as const
type SimPost = { id: string; publishedAtMs: number; comments: number; firstAtMs: number | null }
type SimResult = {
  firstOk: number; closed: number; firsts: number; followups: number; total: number; spentUsd: number
  moneyBlocked: number; misses: string[]; eight: SimPost | undefined; evening: number
}
/**
 * 글 `posts` 편 — 낮 글(00:15 부터 19:00 전까지 고르게) + 저녁 8편(19:11 ~ 23:10 · 12-07 실측 시각 + 20:00) + 어제 23:55 글 1편.
 * 매분: ① 첫 댓글(공개 6분 뒤부터 · 창 60분 · 매분 재시도) · ② 추가 댓글 1건(첫 댓글이 있고 자리가 남은 가장 최근 글).
 */
function simulateDay(opts: {
  posts: number; capUsd: number; demand: number
  /** 1분에 낼 수 있는 추가 댓글 최대(기본 1) — 회차 판정의 `allowed` 를 넘지 않는다 */
  followupsPerMinute?: number
  reserveOf: (managed: BudgetModule.ManagedCount) => BudgetModule.FirstCommentReserve | null
}): SimResult {
  const posts: SimPost[] = [{ id: 'yesterday-2355', publishedAtMs: DAY0 - 5 * MIN, comments: 0, firstAtMs: null }]
  const dayN = opts.posts - EVENING.length
  const gap = Math.floor((19 * 60 - 15) / dayN)
  for (let i = 0; i < dayN; i++) posts.push({ id: `day-${i}`, publishedAtMs: at(0, 15) + i * gap * MIN, comments: 0, firstAtMs: null })
  for (const [h, m] of EVENING) posts.push({ id: `eve-${h}${String(m).padStart(2, '0')}`, publishedAtMs: at(h, m), comments: 0, firstAtMs: null })
  let settled = 0
  let used = 0
  let firsts = 0
  let followups = 0
  let followupUsd = 0
  let moneyBlocked = 0
  const managedAt = (nowMs: number): BudgetModule.ManagedCount => M.countManagedPosts(
    // 🔴 `countManagedPostsToday` 와 같은 하한 — KST 자정과 "지금 − 대화 마감(8시간)" 중 이른 쪽
    posts.filter((p) => p.publishedAtMs >= Math.min(DAY0, nowMs - WINDOW) && p.publishedAtMs <= nowMs)
      .map((p) => fact(p.publishedAtMs, p.comments)),
    clockAt(nowMs))
  for (let t = DAY0; t < DAY0 + 24 * 60 * MIN; t += MIN) {
    // ① 첫 댓글 — 공개 6분 뒤 · 대화 마감 8시간 창 · 자리(예산 + 공통 재검사) 뒤 돈(`judgeSpend` 의 DAILY_EXHAUSTED 비교)
    for (const p of posts) {
      if (p.comments > 0 || t < p.publishedAtMs + 6 * MIN || t - p.publishedAtMs > WINDOW) continue
      const budget = M.judgeBootstrapBudget({ openSlots: managedAt(t).openSlots, publishedToday: used, killSwitchOff: true })
      if (!(budget.cap - used > 0)) continue
      if (RESERVE_USD > opts.capUsd - settled) { moneyBlocked += 1; continue }
      p.comments += 1; p.firstAtMs = t; used += 1; firsts += 1; settled += ACTUAL_USD
    }
    // ② 추가 댓글 — 실제 회차 판정 그대로
    const pending = posts.filter((p) => p.comments === 0 && p.publishedAtMs <= t && t - p.publishedAtMs <= WINDOW).length
    const reserve = opts.reserveOf(managedAt(t))
    const tick = judgeFollowupTick({
      switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', killSwitchOff: true,
      pendingFirstComments: pending, profile: ROOMY_PROFILE, runtimeStage: 'd50',
      followupsToday: followups, followupUsdToday: followupUsd,
      commentLedgerRemainingUsd: Math.max(0, opts.capUsd - settled),
      firstCommentReserveUsd: reserve === null ? null : reserve.reserve * RESERVE_USD,
      perCallReserveUsd: RESERVE_USD, conversationAudit: { verdict: 'PASS', codes: [], counts: {} },
    })
    for (let k = 0; k < Math.min(tick.allowed, opts.followupsPerMinute ?? 1); k++) {
      const next = [...posts].reverse().find((p) => p.comments > 0 && p.comments < Math.min(opts.demand, PERSONA_COMMENTS_PER_POST_MAX) && p.publishedAtMs <= t)
      if (next === undefined) break
      next.comments += 1; used += 1; followups += 1; settled += ACTUAL_USD; followupUsd += ACTUAL_USD
    }
  }
  // 🔴 하루 판정과 같은 창 — 그날 공개 글 중 공개 뒤 `firstCommentWindowMs`(10분) 안 첫 댓글
  const today = posts.filter((p) => p.publishedAtMs >= DAY0)
  const ok = today.filter((p) => p.firstAtMs !== null && p.firstAtMs - p.publishedAtMs <= LADDER_RULE.firstCommentWindowMs)
  return {
    firstOk: ok.length, closed: today.length, firsts, followups, total: used, spentUsd: settled, moneyBlocked,
    misses: today.filter((p) => !ok.includes(p)).map((p) => p.id),
    eight: posts.find((p) => p.id === 'eve-2000'),
    evening: today.filter((p) => p.id.startsWith('eve-') && ok.includes(p)).length,
  }
}
const withReserve = (m: BudgetModule.ManagedCount) => M.firstCommentReserveOf(m, 'd50')
const fmt = (r: SimResult): string =>
  `첫 댓글 ${r.firstOk}/${r.closed} · 합 ${r.total}(첫 ${r.firsts} · 추가 ${r.followups}) · $${r.spentUsd.toFixed(3)} · 돈에 막힘 ${r.moneyBlocked}`
{
  check(`막는 선 — d50 댓글 장부 하루 $${CAP_D50} · 알림 선 $${COMMENT_DAILY_USD_NOTICE}(막지 않음) < 막는 선`,
    CAP_D50 === 2.5 && COMMENT_DAILY_USD_NOTICE === 1.8 && COMMENT_DAILY_USD_NOTICE < CAP_D50)

  const normal = simulateDay({ posts: target, capUsd: CAP_D50, demand: 10, reserveOf: withReserve })
  check(`① 🔴 정상 날(글 ${target} · 글당 10) — 돈에 안 막힌다 · 첫 댓글 전부 10분 안 · 지출 $1.0~1.3 < 알림 선`,
    normal.moneyBlocked === 0 && normal.firstOk === normal.closed && normal.spentUsd >= 1.0 && normal.spentUsd < 1.3
    && commentSpendNoticeOf(normal.spentUsd) === null, fmt(normal))

  const sixty = simulateDay({ posts: 60, capUsd: CAP_D50, demand: 10, reserveOf: withReserve })
  check('② 🔴 글 60편 날 — 하루 Persona 댓글이 500 을 넘는다 · 돈에도 안 막힌다 · 첫 댓글 전부 10분 안',
    sixty.total > 500 && sixty.total >= 60 * 10 && sixty.moneyBlocked === 0 && sixty.firstOk === sixty.closed, fmt(sixty))
  check('② 🔴 20:00 글 — 첫 댓글 10분 안 + 추가 댓글(500 을 넘긴 저녁에도)',
    sixty.eight !== undefined && sixty.eight.firstAtMs !== null && sixty.eight.firstAtMs - sixty.eight.publishedAtMs <= LADDER_RULE.firstCommentWindowMs
    && sixty.eight.comments >= 2, `20:00 글 댓글 ${sixty.eight?.comments ?? '없음'}`)

  const K = PERSONA_COMMENTS_PER_POST_MAX
  const many = simulateDay({ posts: 120, capUsd: CAP_D50, demand: K, followupsPerMinute: 3, reserveOf: withReserve })
  check(`③ 🔴 글 120편 · 글당 ${K} 날 — 500 을 넘긴 뒤 돈 선에서 멈춘다(지출 ≤ $${CAP_D50} · 자리 ${120 * K} 보다 적게 · 알림 줄 있음)`,
    many.total > 500 && many.total < 120 * K && many.spentUsd <= CAP_D50 + 1e-9 && CAP_D50 - many.spentUsd < RESERVE_USD * 2
    && commentSpendNoticeOf(many.spentUsd) !== null, `${fmt(many)} · 저녁 첫 댓글 ${many.evening}/${EVENING.length}`)

  const unknown = simulateDay({ posts: target, capUsd: CAP_D50, demand: 10, reserveOf: () => null })
  check('④ 🔴 몫을 끝내 모르는 날 — 추가 댓글 0 · 첫 댓글은 전부 10분 안',
    unknown.followups === 0 && unknown.firstOk === unknown.closed, fmt(unknown))

  // 감도 — 돈이 빠듯한 날($0.90 · base 천장 · 글마다 상한까지 원함). 몫이 있으면 저녁 첫 댓글이 살고, 몫을 끄면 낮의 추가 댓글이 그 돈을 먹는다
  const floor = Math.ceil(target * LADDER_RULE.firstCommentRatio - 1e-9)
  const tight = simulateDay({ posts: target, capUsd: commentDailyCapOf(null), demand: K, reserveOf: withReserve })
  check(`🔴 빠듯한 날($${commentDailyCapOf(null)}) — 첫 댓글 돈 몫이 저녁 글까지 첫 댓글을 지킨다(${tight.firstOk}/${tight.closed} ≥ ${floor})`,
    tight.firstOk === tight.closed && tight.firstOk >= floor, `${fmt(tight)} · 누락 ${tight.misses.join(' · ') || '0'}`)
  const noReserve = simulateDay({
    posts: target, capUsd: commentDailyCapOf(null), demand: K,
    reserveOf: (m) => { const r = M.firstCommentReserveOf(m, 'd50'); return r === null ? null : { ...r, reserve: 0 } },
  })
  check(`하네스 감도 — 몫을 끄면 빠듯한 날 저녁 글을 굶긴다(${noReserve.firstOk}/${noReserve.closed} < ${floor})`,
    noReserve.firstOk < floor, `${fmt(noReserve)} · 누락 ${noReserve.misses.length}편`)

  // ℹ️ 판정 아님 — 공급이 그날 목표(d50 50)를 넘고 글마다 상한까지 원하는 날. 몫의 「남은 공개」는 목표까지만 세서
  //    목표를 넘긴 저녁 글은 「기다리는 글」로만 지켜진다 — 돈이 바닥나는 날 그 글이 첫 댓글을 놓칠 수 있다(보고 발견).
  const hot60 = simulateDay({ posts: 60, capUsd: CAP_D50, demand: K, reserveOf: withReserve })
  lines.push(`ℹ️ 참고(판정 아님) — 글 60편 · 글당 ${K} 날: ${fmt(hot60)} · 저녁 첫 댓글 ${hot60.evening}/${EVENING.length} · 누락 ${hot60.misses.join(' · ') || '0'}`)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — ${lines.length}개 검사 · DB 0 · provider 0 · write 0`)
process.exit(failures === 0 ? 0 : 1)
