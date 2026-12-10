#!/usr/bin/env tsx
/**
 * 🔴 첫 댓글 몫 검사 — 하루 Persona 댓글 500 에서 첫 댓글 몫을 먼저 뗀다 (2026-12-08 · W6)
 *
 *   npm run check:first-comment-reserve
 *
 * 순수 함수만 돈다 — DB 0 · provider 0 · write 0. 트랜잭션 배선은 격리 DB 검사(`persona:followup-db-check`)가 본다.
 * 변이 시험(`first-comment-reserve-mutation.mts`)이 `RESERVE_MODULE` 로 변이 모듈을 주입한다.
 *
 * 잡는 것
 *   ① 낮에 추가 댓글이 많아도 저녁 공개 글의 첫 댓글 자리가 남는다(12-07 재현 · 통과선 48/50 · 판정 창 10분)
 *   ② 남은 공개 예정 0 · 기다리는 글 0 이면 추가 댓글이 500 끝까지 쓴다
 *   ③ 하루 내내 첫 댓글 + 추가 댓글 합 ≤ 500
 *   ④ 못 읽으면 추가 댓글만 0 — 첫 댓글 상한은 그대로
 *   ⑤ 읽는 중(3~9분) 글 · 어제 저녁 글도 기다리는 글로 센다 · 대화 마감(8시간) 지난 글은 안 센다
 *
 * 🔴 흉내의 발행 판정은 트랜잭션과 같은 함수(`judgeBootstrapBudget` · `laneAllowanceCapOf`)에
 *    공통 재검사와 같은 비교(`총 상한 − 오늘 사용 > 0` · `recheckBeforePublish`)를 쓴다 — 실제보다 강한 fixture 를 만들지 않는다.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as BudgetModule from '../src/lib/persona-comment-bootstrap-budget'
import { LADDER_RULE } from '../src/lib/ladder-table'
import { profileOf } from '../src/lib/scale-profile'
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
  check('⑤ 시계 없이 세면 몫 재료는 모름(null) — 지어내지 않는다',
    noClock.awaitingFirstComment === null && noClock.personaPostsToday === null && noClock.openSlots === 5)
}

// ═════════ 몫 · 추가 상한 ═════════
const target = profileOf('d50').dailyTarget
{
  const r = M.firstCommentReserveOf(M.countManagedPosts([], clockAt(at(0, 1))), 'd50')
  check(`몫 — 자정 직후(공개 0) = d50 목표 ${target}`, r?.reserve === target, r?.detail)
  check(`추가 상한 — 자정 직후 = 500 − ${target}`, M.followupDailyCapOf(r) === M.BOOTSTRAP_DAILY_MAX - target)
  const done = M.firstCommentReserveOf(M.countManagedPosts(
    Array.from({ length: target }, (_, i) => fact(at(0, 10 + i * 20), 1)), clockAt(at(23, 59))), 'd50')
  check('② 🔴 남은 공개 예정 0 · 기다리는 글 0 → 몫 0 · 추가 상한 500(상한 끝까지)',
    done?.reserve === 0 && M.followupDailyCapOf(done) === M.BOOTSTRAP_DAILY_MAX, done?.detail)
  const over = M.firstCommentReserveOf(M.countManagedPosts(
    Array.from({ length: target + 3 }, (_, i) => fact(at(0, 10 + i * 20), 1)), clockAt(at(23, 59))), 'd50')
  check('목표보다 많이 공개된 날 — 남은 공개 0(음수 몫 없음)', over?.reserve === 0 && over.scheduledLeft === 0)
}

// ═════════ ④ 모름 ═════════
{
  const m = M.countManagedPosts([fact(at(11, 58), 0)], clockAt(at(12, 0)))
  check('④ 관리형 조회 실패(null) → 몫 모름', M.firstCommentReserveOf(null, 'd50') === null)
  check('④ 그날 단계 모름 → 몫 모름', M.firstCommentReserveOf(m, null) === null)
  check('④ 정본 밖 단계 → 몫 모름', M.firstCommentReserveOf(m, 'd100') === null && M.firstCommentReserveOf(m, 'D50') === null)
  check('④ 시계 없는 셈 → 몫 모름', M.firstCommentReserveOf(M.countManagedPosts([fact(at(11, 58), 0)]), 'd50') === null)
  check('④ 🔴 몫 모름 → 추가 상한 모름', M.followupDailyCapOf(null) === null)
  const fuCap = M.laneAllowanceCapOf({ followupLane: true, bootstrapCap: 500, publishedToday: 10, followupProfileRemaining: 100, followupDailyCap: null })
  check('④ 🔴 추가 상한 모름 → 추가 댓글 총 상한 NaN(공통 재검사가 막는다)', Number.isNaN(fuCap))
  const firstCap = M.laneAllowanceCapOf({ followupLane: false, bootstrapCap: 37, publishedToday: 10, followupProfileRemaining: null, followupDailyCap: null })
  check('④ 🔴 몫을 몰라도 첫 댓글 총 상한은 bootstrap 예산 그대로', firstCap === 37)
  check('추가 댓글 profile 잔량 모름 → NaN',
    Number.isNaN(M.laneAllowanceCapOf({ followupLane: true, bootstrapCap: 500, publishedToday: 0, followupProfileRemaining: null, followupDailyCap: 450 })))
}

// ═════════ ①③ 하루 흉내 — 12-07 ═════════
/**
 * 글 50편(d50 목표) — 낮 43편 + 저녁 7편(19:11 · 19:51 · 20:40 · 21:11 · 21:51 · 22:31 · 23:10 = 12-07 실측 시각) + 어제 23:55 글 1편.
 * 매분: ① 공개 · ② 첫 댓글(공개 6분 뒤부터 · 창 8시간 · 매분 재시도) · ③ 추가 댓글 1분 1건(profile 잔량 넉넉 — 낮에 500 을 먹으려 든다).
 * 발행 판정은 트랜잭션과 같은 함수 + 공통 재검사와 같은 비교다.
 */
type SimPost = { id: string; publishedAtMs: number; comments: number; firstAtMs: number | null }
type SimResult = { firstOk: number; closed: number; followups: number; firsts: number; maxUsed: number; misses: string[] }
function simulateDay(opts: { followupCap: (managed: BudgetModule.ManagedCount) => number | null }): SimResult {
  const evening = [[19, 11], [19, 51], [20, 40], [21, 11], [21, 51], [22, 31], [23, 10]] as const
  const posts: SimPost[] = []
  posts.push({ id: 'yesterday-2355', publishedAtMs: DAY0 - 5 * MIN, comments: 0, firstAtMs: null })
  for (let i = 0; i < target - evening.length; i++) posts.push({ id: `day-${i}`, publishedAtMs: at(0, 15) + i * 25 * MIN, comments: 0, firstAtMs: null })
  for (const [h, m] of evening) posts.push({ id: `eve-${h}${m}`, publishedAtMs: at(h, m), comments: 0, firstAtMs: null })
  let used = 0
  let followups = 0
  let firsts = 0
  let maxUsed = 0
  const managedAt = (nowMs: number): BudgetModule.ManagedCount => M.countManagedPosts(
    // 🔴 `countManagedPostsToday` 와 같은 하한 — KST 자정과 "지금 − 대화 마감(8시간)" 중 이른 쪽
    posts.filter((p) => p.publishedAtMs >= Math.min(DAY0, nowMs - WINDOW) && p.publishedAtMs <= nowMs)
      .map((p) => fact(p.publishedAtMs, p.comments)),
    clockAt(nowMs))
  for (let t = DAY0; t < DAY0 + 24 * 60 * MIN; t += MIN) {
    // ② 첫 댓글 — 무인 레인(공개 6분 뒤 · 대화 마감 8시간 창 · 글당 1건)
    for (const p of posts) {
      if (p.comments > 0 || t < p.publishedAtMs + 6 * MIN || t - p.publishedAtMs > WINDOW) continue
      const budget = M.judgeBootstrapBudget({ openSlots: managedAt(t).openSlots, publishedToday: used, killSwitchOff: true })
      const cap = M.laneAllowanceCapOf({ followupLane: false, bootstrapCap: budget.cap, publishedToday: used, followupProfileRemaining: null, followupDailyCap: null })
      if (cap - used > 0) { p.comments += 1; p.firstAtMs = t; used += 1; firsts += 1 }
    }
    // ③ 추가 댓글 — 첫 댓글이 있는 가장 최근 글에 1건
    const target3 = [...posts].reverse().find((p) => p.comments > 0 && p.publishedAtMs <= t)
    if (target3 !== undefined) {
      const fuCap = M.laneAllowanceCapOf({
        followupLane: true, bootstrapCap: Number.NaN, publishedToday: used, followupProfileRemaining: 10_000,
        followupDailyCap: opts.followupCap(managedAt(t)),
      })
      if (Number.isFinite(fuCap) && fuCap - used > 0) { target3.comments += 1; used += 1; followups += 1 }
    }
    maxUsed = Math.max(maxUsed, used)
  }
  // 🔴 하루 판정과 같은 창 — 그날 공개 글 중 공개 뒤 `firstCommentWindowMs`(10분) 안 첫 댓글
  const today = posts.filter((p) => p.publishedAtMs >= DAY0)
  const ok = today.filter((p) => p.firstAtMs !== null && p.firstAtMs - p.publishedAtMs <= LADDER_RULE.firstCommentWindowMs)
  return {
    firstOk: ok.length, closed: today.length, followups, firsts, maxUsed,
    misses: today.filter((p) => !ok.includes(p)).map((p) => p.id),
  }
}
{
  const floor = Math.ceil(target * LADDER_RULE.firstCommentRatio - 1e-9)
  const fixed = simulateDay({ followupCap: (m) => M.followupDailyCapOf(M.firstCommentReserveOf(m, 'd50')) })
  check(`① 🔴 낮에 추가 댓글이 500 을 먹으려 해도 저녁 7편까지 첫 댓글 10분 안 — ${fixed.firstOk}/${fixed.closed} ≥ ${floor}`,
    fixed.firstOk === fixed.closed && fixed.firstOk >= floor, `누락 ${fixed.misses.join(' · ') || '0'}`)
  check('③ 🔴 하루 내내 합 ≤ 500', fixed.maxUsed <= M.BOOTSTRAP_DAILY_MAX, `최대 ${fixed.maxUsed}`)
  check('② 🔴 첫 댓글이 끝나면 추가 댓글이 남은 자리를 끝까지 쓴다(합 = 500)',
    fixed.maxUsed === M.BOOTSTRAP_DAILY_MAX && fixed.followups === M.BOOTSTRAP_DAILY_MAX - fixed.firsts,
    `첫 댓글 ${fixed.firsts} · 추가 ${fixed.followups}`)
  // 하네스 감도 — 몫을 떼지 않던 옛 판(추가 상한 500)은 12-07 처럼 저녁 글을 굶긴다. 이 줄이 FAIL 이면 흉내가 사고를 재현하지 못한다
  const legacy = simulateDay({ followupCap: () => M.BOOTSTRAP_DAILY_MAX })
  check(`하네스 감도 — 옛 판(몫 0)은 저녁 글을 굶긴다(${legacy.firstOk}/${legacy.closed} < ${floor})`,
    legacy.firstOk < floor, `누락 ${legacy.misses.join(' · ')}`)
  const unknown = simulateDay({ followupCap: () => M.followupDailyCapOf(null) })
  check('④ 🔴 몫을 끝내 모르는 날 — 추가 댓글 0 · 첫 댓글은 전부 10분 안',
    unknown.followups === 0 && unknown.firstOk === unknown.closed, `첫 댓글 ${unknown.firstOk}/${unknown.closed} · 추가 ${unknown.followups}`)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — ${lines.length}개 검사 · DB 0 · provider 0 · write 0`)
process.exit(failures === 0 ? 0 : 1)
