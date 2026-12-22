#!/usr/bin/env tsx
/**
 * 리듬 관측 · 재생 검사 — 🔴 DB · provider · 네트워크 · 호스트 파일 0 (리듬 3판 W3)
 *
 *   npm run ops:rhythm-check
 *
 *   ① 재생 — 같은 입력 → 같은 출력(글 순서를 섞어도 같다)
 *   ② 손으로 만든 글 3편 — 재생 댓글 시각 · 실제 · 재생 지표의 기댓값
 *   ③ 23:00 KST 공개 글 — 재생 댓글 중 01~05시 비중이 낮다(계획 시계 0.1)
 *   ④ 전환 밤 반례 — 배포 전 실제 댓글이 그대로 남는다 · 배포 뒤 실제 댓글은 새 계획으로 바뀐다 · 지난 자리는 회차마다 글당 1건
 *   ⑤ 입력 모양이 틀리면 멈춘다
 *   ⑥ 관측 집계(순수 함수) — fixture 로 지표 · 자리 종류 · 막힘 줄 · 통과선 표(미관측은 미관측)
 *   ⑦ 정적 — 재생 · 집계에 시계 0 · 관측 명령에 쓰기 · Raw SQL 0
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { firstCommentDelayMs } from '../src/lib/persona-comment-auto-lane'
import { slotDueAtMs, threadPlanOf } from '../src/lib/persona-thread-plan'
import { MEMBER_POST_SOURCE, PLAN_RUNNER_TICK_MS, THREAD_DEADLINE_MS } from '../src/lib/persona-thread-target'
import { postIdWithPlanSize } from './lib/plan-fixture-ids.mjs'
import {
  PRESENCE_DAWN_TOP_N, PRESENCE_PERSON_MIN_COMMENTS, blockedCountsOf, isDawnHour, kstDayRangeOf, kstHourOf, passTableOf,
  presenceMetricsOf, presencePassTableOf, rhythmMetricsOf, seatKindsOf, type RhythmMetrics, type SeatRow,
} from './lib/rhythm-metrics.mjs'
import { presenceDawnShare } from '../src/lib/persona-presence-table'
import {
  ReplayInputError, actualRhythmInputOf, nightSummaryOf, parseKstIso, parseReplayInput, replayOf, replayRhythmInputOf,
  replayRunnerOf, tickAtOrAfter, type ReplayInput,
} from './lib/rhythm-replay.mjs'

let failures = 0
let passes = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (cond) passes++
  else failures++
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const MIN = 60_000
const HOUR = 60 * MIN
const at = (kst: string): number => parseKstIso(kst)!
const runner = replayRunnerOf(10)
const minuteOf = (ms: number): number => Math.floor((ms % HOUR) / MIN)

// ═════════ ② 손으로 만든 글 3편 ═════════
const P1 = postIdWithPlanSize('rhythm-check-p1', null) // 계획 1(원천 모름)
const P2 = postIdWithPlanSize('rhythm-check-p2', 3) // 계획 3(분포에서 3 이 뽑히는 id)
const P3 = 'rhythm-check-p3' // 실회원 글 — 계획 3
const three: ReplayInput = parseReplayInput(JSON.parse(JSON.stringify({
  posts: [
    { id: P1, publishedAtMs: at('2026-12-16T12:00'), sourceComments: null, authorKind: 'persona',
      comments: [{ atMs: at('2026-12-16T12:05'), origin: 'PERSONA', seat: '첫 댓글' }, { atMs: at('2026-12-16T13:35'), origin: 'PERSONA' }] },
    { id: P2, publishedAtMs: at('2026-12-16T12:05'), sourceComments: 3, authorKind: 'persona',
      comments: [{ atMs: at('2026-12-16T12:09'), origin: 'PERSONA', seat: '첫 댓글' }] },
    { id: P3, publishedAtMs: at('2026-12-16T12:30'), sourceComments: null, authorKind: 'member',
      comments: [{ atMs: at('2026-12-16T12:38'), origin: 'PERSONA' }, { atMs: at('2026-12-16T12:40'), origin: 'MEMBER' }] },
  ],
})))

// ═════════ ① 같은 입력 → 같은 출력 ═════════
{
  const a = JSON.stringify(replayOf(three, { deployAtMs: null, runner }))
  const b = JSON.stringify(replayOf(three, { deployAtMs: null, runner }))
  const shuffled: ReplayInput = { posts: [...three.posts].reverse() }
  const c = JSON.stringify(replayOf(shuffled, { deployAtMs: null, runner }))
  check('① 같은 입력 → 같은 재생(두 번)', a === b)
  check('① 글 순서를 섞어도 같은 재생', a === c)
  const d1 = JSON.stringify(replayOf(three, { deployAtMs: at('2026-12-16T12:20'), runner }))
  const d2 = JSON.stringify(replayOf(shuffled, { deployAtMs: at('2026-12-16T12:20'), runner }))
  check('① 전환 재생도 같은 입력 → 같은 출력', d1 === d2)
  const m1 = JSON.stringify(rhythmMetricsOf(actualRhythmInputOf(three)))
  const m2 = JSON.stringify(rhythmMetricsOf(actualRhythmInputOf(shuffled)))
  check('① 같은 입력 → 같은 지표', m1 === m2)
}

{
  const r = replayOf(three, { deployAtMs: null, runner })
  const of = (id: string) => r.emits.filter((e) => e.postId === id)
  const p1 = of(P1)
  check('② P1(원천 모름 → 계획 1) — 재생 댓글 1개 = 공개 + 첫 댓글 지연(3~9분)',
    p1.length === 1 && p1[0]!.atMs === at('2026-12-16T12:00') + firstCommentDelayMs(P1) && p1[0]!.lane === 'first'
    && firstCommentDelayMs(P1) >= 3 * MIN && firstCommentDelayMs(P1) <= 9 * MIN, `${p1.length}개`)
  // P2 · P3 — 다음 자리 = 가장 이른 회차 ≥ max(자리 목표 시각, 직전 + 최소 간격) · 손으로 이어 센다
  const expectThread = (id: string, source: number | null | typeof MEMBER_POST_SOURCE, pubMs: number): number[] => {
    const plan = threadPlanOf(id, source, pubMs)
    const out = [pubMs + firstCommentDelayMs(id)]
    for (const slot of plan.slots) out.push(tickAtOrAfter(slotDueAtMs(slot.atMs, out[out.length - 1]!), runner))
    return out
  }
  const e2 = expectThread(P2, 3, at('2026-12-16T12:05'))
  const e3 = expectThread(P3, MEMBER_POST_SOURCE, at('2026-12-16T12:30'))
  check('② P2(원천 3 → 계획 3) — 재생 시각이 손셈과 같다', JSON.stringify(of(P2).map((e) => e.atMs)) === JSON.stringify(e2),
    of(P2).map((e) => new Date(e.atMs + 9 * HOUR).toISOString().slice(11, 16)).join(','))
  check('② P3(실회원 글 → 계획 3) — 재생 시각이 손셈과 같다', JSON.stringify(of(P3).map((e) => e.atMs)) === JSON.stringify(e3))
  const fu = r.emits.filter((e) => e.lane === 'followup')
  check('② 추가 댓글은 회차 격자(:07 부터 10분마다) 위에만 · 자리 목표 시각 뒤에만',
    fu.length === 4 && fu.every((e) => minuteOf(e.atMs) % (PLAN_RUNNER_TICK_MS / MIN) === 7 % (PLAN_RUNNER_TICK_MS / MIN) && e.atMs >= e.slotAtMs!),
    `${fu.length}개`)
  check('② 회차 간격은 계획 상수(PLAN_RUNNER_TICK_MS) · 위상은 러너 첫 슬롯(:07)', runner.tickMs === PLAN_RUNNER_TICK_MS && runner.phaseMs === 7 * MIN % PLAN_RUNNER_TICK_MS)

  const act = rhythmMetricsOf(actualRhythmInputOf(three))
  check('② 실제 — Persona 글만 글 단위(2편) · 글당 [2,1] · 1개짜리 1 · 중앙 1.5',
    JSON.stringify(act.perPostCounts) === '[2,1]' && act.onePosts === 1 && act.perPostMedian === 1.5, JSON.stringify(act.perPostCounts))
  check('② 실제 — 시간대 합은 입력 글 전부의 Persona 댓글(4) · 12시 3 · 13시 1',
    act.commentTotal === 4 && act.commentsByHour[12] === 3 && act.commentsByHour[13] === 1)
  check('② 실제 — 시차 30분 안 2/3 · 2시간 안 3/3', act.lagShares![0]!.share === 2 / 3 && act.within2hShare === 1)
  check('② 실제 — 첫 댓글 10분 안 2/2 · 중앙 4.5분', act.firstFast === 2 && act.firstTotal === 2 && act.firstMedianMin === 4.5)
  check('② 실제 — 계획 4(1+3) · 실제 3 · 달성률 0.75', act.planned === 4 && act.actual === 3 && act.attainment === 0.75)
  check('② 실제 — 5분 간격 글 쌍 1 · 60분 공백 0', act.closePairs === 1 && act.longGaps === 0)
  const rep = rhythmMetricsOf(replayRhythmInputOf(three, r))
  check('② 재생 — 글당 [1,3] · 계획 4 · 달성률 1 · 시간대 합 7(실회원 글의 재생 3 포함)',
    JSON.stringify(rep.perPostCounts) === '[1,3]' && rep.planned === 4 && rep.attainment === 1 && rep.commentTotal === 7,
    `${JSON.stringify(rep.perPostCounts)} · 합 ${rep.commentTotal}`)
  check('② 재생 — 글쓴이를 모르면 「타인 3명」은 판독 불가(null) — 0 으로 적지 않는다', rep.voiceable === null && rep.voices === null)

  // 운영자 글 — 러너 밖 · 실제 Persona 댓글을 그대로 둔다
  const op = parseReplayInput({ posts: [{ id: 'rhythm-check-op', publishedAtMs: at('2026-12-16T10:00'), sourceComments: 5, authorKind: 'operator',
    comments: [{ atMs: at('2026-12-16T10:30'), origin: 'PERSONA' }, { atMs: at('2026-12-16T11:00'), origin: 'PERSONA' }, { atMs: at('2026-12-16T11:10'), origin: 'MEMBER' }] }] })
  const ro = replayOf(op, { deployAtMs: null, runner })
  check('② 운영자 글 — 러너가 계획을 세우지 않고 실제 Persona 댓글 2개를 그대로 둔다',
    ro.emits.length === 2 && ro.emits.every((e) => e.lane === 'outside') && ro.emits[0]!.atMs === at('2026-12-16T10:30'))
}

// ═════════ ③ 23:00 KST 공개 글 — 새벽 비중 ═════════
{
  const posts = Array.from({ length: 60 }, (_, i) => ({
    id: postIdWithPlanSize(`rhythm-night-${i}`, 12), publishedAtMs: at('2026-12-16T23:00') + (i % 6) * MIN, sourceComments: 12, authorKind: 'persona' as const, comments: [],
  }))
  const r = replayOf({ posts }, { deployAtMs: null, runner: replayRunnerOf(1000) })
  const night = r.emits.filter((e) => { const h = kstHourOf(e.atMs); return h >= 1 && h < 5 }).length
  const share = night / r.emits.length
  check('③ 23:00 공개 글 60편(계획 12) — 재생 댓글 중 01:00~04:59 ≤ 12%(3판 재생 선 · 그 창 그대로)', share <= 0.12 && r.emits.length === 60 * 12,
    `${night}/${r.emits.length} = ${(100 * share).toFixed(1)}%`)
  const before1 = r.emits.filter((e) => e.atMs < at('2026-12-17T01:00')).length
  const after5 = r.emits.filter((e) => e.atMs >= at('2026-12-17T05:00')).length
  check('③ 23:00 공개 글 — 자리는 23~01시와 05시 뒤에 놓인다(둘 다 비지 않는다)', before1 > 0 && after5 > 0, `01시 전 ${before1} · 05시 뒤 ${after5}`)
  check('③ 모든 재생 댓글은 대화 마감 안', r.emits.every((e) => e.atMs < at('2026-12-16T23:00') + 5 * MIN + THREAD_DEADLINE_MS))
}

// ═════════ ④ 전환 밤 반례 ═════════
{
  const deploy = at('2026-12-19T22:44')
  const Q = postIdWithPlanSize('rhythm-transition-q', 12)
  const qPub = at('2026-12-19T20:00')
  const qActual = ['20:06', '20:40', '21:30', '22:50', '23:10'].map((hm) => at(`2026-12-19T${hm}`))
  const late = 'rhythm-transition-late'
  const closedId = 'rhythm-transition-closed'
  const noFirst = 'rhythm-transition-nofirst'
  const input = parseReplayInput({ posts: [
    { id: Q, publishedAtMs: qPub, sourceComments: 12, authorKind: 'persona', comments: qActual.map((atMs) => ({ atMs, origin: 'PERSONA' })) },
    { id: late, publishedAtMs: at('2026-12-19T23:00'), sourceComments: 0, authorKind: 'persona', comments: [] },
    { id: closedId, publishedAtMs: at('2026-12-19T14:00'), sourceComments: 6, authorKind: 'persona',
      comments: [{ atMs: at('2026-12-19T14:05'), origin: 'PERSONA' }, { atMs: at('2026-12-19T15:00'), origin: 'PERSONA' }] },
    { id: noFirst, publishedAtMs: at('2026-12-19T22:30'), sourceComments: 2, authorKind: 'persona',
      comments: [{ atMs: at('2026-12-19T22:50'), origin: 'PERSONA' }] },
  ] })
  const r = replayOf(input, { deployAtMs: deploy, runner })
  const q = r.emits.filter((e) => e.postId === Q)
  const kept = q.filter((e) => e.lane === 'kept')
  check('④ 배포 전 실제 댓글 3개가 시각 그대로 남는다(순번 1~3)',
    JSON.stringify(kept.map((e) => [e.atMs, e.ordinal])) === JSON.stringify(qActual.slice(0, 3).map((ms, i) => [ms, i + 1])))
  check('④ 배포 뒤 실제 댓글(22:50 · 23:10)은 재생에 없다 — 새 계획으로 바뀐다',
    !q.some((e) => e.lane === 'kept' && e.atMs >= deploy) && !q.some((e) => e.atMs === qActual[3] || e.atMs === qActual[4]))
  const fu = q.filter((e) => e.lane === 'followup')
  check('④ 이어지는 순번은 4 부터', fu.length > 0 && fu[0]!.ordinal === 4 && fu.every((e, i) => e.ordinal === 4 + i))
  const overdue = fu.filter((e) => e.overdue)
  const firstTick = tickAtOrAfter(deploy, runner)
  check('④ 지난 자리는 배포 뒤 첫 회차(22:47)부터 회차마다 글당 1건',
    overdue.length >= 2 && overdue.every((e, i) => e.atMs === firstTick + i * PLAN_RUNNER_TICK_MS),
    overdue.map((e) => new Date(e.atMs + 9 * HOUR).toISOString().slice(11, 16)).join(','))
  const perTick = new Map<string, number>()
  for (const e of r.emits.filter((x) => x.lane === 'followup')) perTick.set(`${e.postId}@${e.atMs}`, (perTick.get(`${e.postId}@${e.atMs}`) ?? 0) + 1)
  check('④ 어느 글도 한 회차에 2건 이상 나가지 않는다', [...perTick.values()].every((n) => n === 1))
  check('④ 배포 뒤 공개 글은 처음부터 새 계획(첫 댓글 = 공개 + 지연 · 지난 자리 0)',
    r.emits.filter((e) => e.postId === late).every((e) => !e.overdue)
    && r.emits.find((e) => e.postId === late && e.ordinal === 1)?.atMs === at('2026-12-19T23:00') + firstCommentDelayMs(late))
  check('④ 배포 전에 대화가 닫힌 글은 실제 그대로 · 새 댓글 0',
    r.emits.filter((e) => e.postId === closedId).every((e) => e.lane === 'kept') && r.emits.filter((e) => e.postId === closedId).length === 2)
  const nf = r.emits.filter((e) => e.postId === noFirst)
  const nfFirst = nf.find((e) => e.ordinal === 1)
  check('④ 배포까지 첫 댓글이 없던 글 — 지난 첫 댓글은 배포 뒤 첫 회차에 · 배포 뒤 실제 첫 댓글(22:50)은 쓰지 않는다',
    nfFirst !== undefined && nfFirst.lane === 'first' && nfFirst.overdue && nfFirst.atMs === firstTick && !nf.some((e) => e.atMs === at('2026-12-19T22:50')))
  const s = nightSummaryOf('배포 22:44', r.emits, at('2026-12-19T23:00'))
  check('④ 전환 밤 요약 — 지난 자리 수가 재생의 overdue 수와 같다 · 시간대 합 = 창 합',
    s.overdue === r.emits.filter((e) => e.overdue).length && s.byHour.reduce((a, x) => a + x.count, 0) === s.total)
  const none = replayOf(input, { deployAtMs: null, runner })
  check('④ 배포 없음(전부 새 계획)에는 지난 자리가 없다', none.emits.every((e) => !e.overdue))
}

// ═════════ ⑤ 입력 모양이 틀리면 멈춘다 ═════════
{
  const ok = { id: 'x1', publishedAtMs: at('2026-12-16T12:00'), sourceComments: 2, authorKind: 'persona', comments: [{ atMs: at('2026-12-16T12:05'), origin: 'PERSONA' }] }
  const bad: [string, unknown][] = [
    ['객체 아님', []],
    ['모르는 최상위 칸', { posts: [ok], extra: 1 }],
    ['글 없음', { posts: [] }],
    ['글에 모르는 칸', { posts: [{ ...ok, title: '제목' }] }],
    ['칸 빠짐(sourceComments)', { posts: [{ id: 'x1', publishedAtMs: ok.publishedAtMs, authorKind: 'persona', comments: [] }] }],
    ['원천 수 음수', { posts: [{ ...ok, sourceComments: -1 }] }],
    ['원천 수 소수', { posts: [{ ...ok, sourceComments: 1.5 }] }],
    ['모르는 authorKind', { posts: [{ ...ok, authorKind: 'bot' }] }],
    ['공개 시각이 문자열', { posts: [{ ...ok, publishedAtMs: '2026-12-16' }] }],
    ['댓글에 모르는 칸(본문)', { posts: [{ ...ok, comments: [{ atMs: ok.publishedAtMs, origin: 'PERSONA', content: '본문' }] }] }],
    ['모르는 origin', { posts: [{ ...ok, comments: [{ atMs: ok.publishedAtMs, origin: 'OPERATOR' }] }] }],
    ['공개보다 1분 넘게 앞선 댓글', { posts: [{ ...ok, comments: [{ atMs: ok.publishedAtMs - 2 * MIN, origin: 'PERSONA' }] }] }],
    ['빈 seat', { posts: [{ ...ok, comments: [{ atMs: ok.publishedAtMs, origin: 'PERSONA', seat: '' }] }] }],
    ['글 id 겹침', { posts: [ok, ok] }],
  ]
  for (const [name, raw] of bad) {
    let stopped = false
    try { parseReplayInput(raw) } catch (e) { stopped = e instanceof ReplayInputError }
    check(`⑤ 멈춘다 — ${name}`, stopped)
  }
  let fine = true
  try { parseReplayInput({ posts: [ok, { ...ok, id: 'x2', sourceComments: null, authorKind: 'member', comments: [] }] }) } catch { fine = false }
  check('⑤ 맞는 모양은 통과한다(seat 없어도 · null 원천)', fine)
}

// ═════════ ⑥ 관측 집계 — fixture ═════════
{
  const day = kstDayRangeOf('2026-12-16')!
  const pub = (hm: string): number => at(`2026-12-16T${hm}`)
  const posts = [
    { id: 'obs-a', publishedAtMs: pub('09:00'), source: 3, authorPersonaId: 'pa' },
    { id: 'obs-b', publishedAtMs: pub('09:05'), source: null, authorPersonaId: 'pb' },
    { id: 'obs-c', publishedAtMs: pub('11:00'), source: 0, authorPersonaId: 'pc' },
    { id: 'obs-d', publishedAtMs: pub('22:00'), source: 2, authorPersonaId: 'pd' },
  ]
  const c = (postId: string, hm: string, personaId: string, dayStr = '2026-12-16') => ({ postId, atMs: at(`${dayStr}T${hm}`), personaId })
  const postComments = [
    c('obs-a', '09:06', 'x1'), c('obs-a', '09:40', 'x2'), c('obs-a', '10:30', 'x3'), c('obs-a', '12:00', 'pa'),
    c('obs-b', '09:20', 'x1'),
    c('obs-d', '22:07', 'x4'), c('obs-d', '02:30', 'x5', '2026-12-17'),
  ]
  const hourCommentMs = [...postComments.filter((x) => x.atMs < day.toMs).map((x) => x.atMs), at('2026-12-16T01:30'), at('2026-12-16T05:30'), at('2026-12-16T06:30')]
  const readAtMs = at('2026-12-17T03:00')
  const m = rhythmMetricsOf({ posts, postComments, hourCommentMs, readAtMs })
  check('⑥ 시간대 — 그날 댓글 9개 · 새벽(01:00~05:59) 2(01:30 · 05:30) · 6~8시 1',
    m.commentTotal === 9 && m.nightCount === 2 && m.morningShare === 1 / 9, `${m.commentTotal} · ${m.nightCount}`)
  check('⑥ 가장 바쁜 한 시간 = 9시 3개', m.busiest?.hour === 9 && m.busiest.count === 3)
  check('⑥ 글당 [4,1,0,2] · 0개 1편 · 1개짜리 1편 · 중앙 1.5 · 평균 1.75',
    JSON.stringify(m.perPostCounts) === '[4,1,0,2]' && m.zeroPosts === 1 && m.onePosts === 1 && m.perPostMedian === 1.5 && m.perPostMean === 1.75)
  check('⑥ 분포 칸 — 0 · 1 · 2 · 4 에만 편수', m.perPostDist.filter((d) => d.posts > 0).map((d) => d.bucket).join(',') === '0,1,2,4')
  check('⑥ 닫힌 글 3 · 마감 전 1(22:00 공개 · 읽은 03:00)', m.closedPosts === 3 && m.openPosts === 1)
  check('⑥ 첫 댓글 10분 안 2/4(첫 댓글 없는 글도 분모) · 중앙 7분(6 · 7 · 15)', m.firstFast === 2 && m.firstTotal === 4 && m.firstMedianMin === 7, `${m.firstFast}/${m.firstTotal} · ${m.firstMedianMin}`)
  check('⑥ 5분 간격 쌍 1(09:00 · 09:05) · 60분 넘는 공백 2 · 가장 긴 공백 660분', m.closePairs === 1 && m.longGaps === 2 && m.maxGapMin === 660)
  check('⑥ 시차 — 2시간 안 5/7 · 8시간 안 7/7', m.within2hShare === 5 / 7 && m.lagShares![6]!.share === 1)
  const voicesBefore = m.voices
  const m2 = rhythmMetricsOf({ posts: posts.map((p) => (p.id === 'obs-a' ? { ...p, authorPersonaId: null } : p)), postComments, hourCommentMs, readAtMs })
  check('⑥ 글쓴이를 모르는 닫힌 글이 있으면 「타인 3명」은 판독 불가(null)', voicesBefore !== null && m2.voices === null && m2.voiceable === null)

  // 통과선 표 — 미관측은 미관측
  const rowOf = (mm: RhythmMetrics, name: string, ctx: Parameters<typeof passTableOf>[1]) => passTableOf(mm, ctx).find((r) => r.name.startsWith(name))!
  const open = { dayComplete: false, blockedTop: null, costUsd: null }
  check('⑥ 하루 진행 중 → 하루 댓글 · 새벽 칸은 미관측', rowOf(m, '하루 댓글', open).mark === '미관측' && rowOf(m, '새벽', open).mark === '미관측')
  check('⑥ 마감 전 글이 있으면 글당 중앙 · 1개짜리 · 2시간 안은 미관측', rowOf(m, '글당 댓글 중앙', open).mark === '미관측' && rowOf(m, '댓글 1개짜리', open).mark === '미관측' && rowOf(m, '공개 2시간', open).mark === '미관측')
  check('⑥ 로그 · 장부 없음 → 막힘 · 비용 칸은 미관측(0 으로 ✅ 가 되지 않는다)',
    rowOf(m, '막힌 글', open).mark === '미관측' && rowOf(m, '하루 댓글 비용', open).mark === '미관측')
  const done = { dayComplete: true, blockedTop: 245, costUsd: 0.64 }
  check('⑥ 막힘 245 → 🔴 · 비용 $0.64 → ✅ · 하루 댓글 9 → 🔴', rowOf(m, '막힌 글', done).mark === '🔴' && rowOf(m, '하루 댓글 비용', done).mark === '✅' && rowOf(m, '하루 댓글', done).mark === '🔴')
  check('⑥ 새벽 2/9 = 22% → 🔴(3~5%) · 통과선 칸에 표 파일 기대치를 적는다',
    rowOf(m, '새벽', done).mark === '🔴' && rowOf(m, '새벽', done).line.includes(`${(100 * presenceDawnShare()).toFixed(1)}%`), rowOf(m, '새벽', done).line)
  const dawnOk = rhythmMetricsOf({ posts, postComments, hourCommentMs: [at('2026-12-16T03:00'), ...Array.from({ length: 24 }, (_, i) => at('2026-12-16T10:00') + i * MIN)], readAtMs })
  check('⑥ 새벽 1/25 = 4% → ✅(3~5% 안)', rowOf(dawnOk, '새벽', done).mark === '✅', rowOf(dawnOk, '새벽', done).value)

  // 자리 종류
  const row = (id: string, postId: string, parentId: string | null, personaId: string | null, origin: string, hm: string, isDeleted = false): SeatRow =>
    ({ id, postId, parentId, personaId, origin, isDeleted, atMs: at(`2026-12-16T${hm}`) })
  const rows: SeatRow[] = [
    row('s0', 'pp', null, 'x0', 'PERSONA', '09:01', true), // 지운 첫 Persona 댓글 — 세지 않지만 「첫 댓글」 자리를 차지한다
    row('s1', 'pp', null, 'x1', 'PERSONA', '09:06'),
    row('s2', 'pp', 's1', 'author', 'PERSONA', '09:30'),
    row('s3', 'pp', 's1', 'x2', 'PERSONA', '09:40'),
    row('m1', 'pp', null, null, 'MEMBER', '09:45'),
    row('s4', 'pp', 'm1', 'author', 'PERSONA', '09:50'),
    row('s5', 'pp', null, 'x3', 'PERSONA', '10:00'),
    row('s6', 'pp', null, 'author', 'PERSONA', '10:10'),
    row('s7', 'pp', 'gone', 'x4', 'PERSONA', '10:20'),
    row('o1', 'pp', null, null, 'OPERATOR', '10:25'),
    row('s8', 'pp', 'o1', 'x5', 'PERSONA', '10:30'),
    row('f1', 'qq', null, 'y1', 'PERSONA', '11:00'),
    row('f2', 'zz', null, 'y2', 'PERSONA', '11:00'),
  ]
  const k = seatKindsOf(rows, new Map([['pp', 'author'], ['qq', null]]))
  const kindOf = (id: string): string | undefined => k.get(id)?.kind
  check('⑥ 자리 — 지운 첫 Persona 댓글이 있으면 다음 최상위는 「글에 답」', kindOf('s1') === 'post' && !k.has('s0'))
  check('⑥ 자리 — 글쓴이 답글 · 다른 사람 답글 · 실회원에게 답 · 글에 답', kindOf('s2') === 'author' && kindOf('s3') === 'reply' && kindOf('s4') === 'member' && kindOf('s5') === 'post')
  check('⑥ 자리 — 판독 불가: 글쓴이 최상위 · 부모 없음 · 부모가 운영 댓글 · 글을 못 읽음',
    kindOf('s6') === 'unknown' && kindOf('s7') === 'unknown' && kindOf('s8') === 'unknown' && kindOf('f2') === 'unknown'
    && k.get('s8')!.reason!.includes('OPERATOR'))
  check('⑥ 자리 — 글쓴이를 모르는 글의 첫 최상위 Persona 댓글은 첫 댓글', kindOf('f1') === 'first')

  // 러너 로그 막힘 줄
  const log = [
    '   P20 → 글 cmuxrq5a · ENQUEUE_BLOCKED — 관문',
    '   P21 → 글 cmuxrq5a · ENQUEUE_BLOCKED — 관문',
    '   P22 → 글 cmuxrq5a · ENQUEUED — 적재',
    '   P23 → 글 cmother1 · ENQUEUE_BLOCKED — 관문',
    '   P24 → 글 cmzzzzzz · ENQUEUE_BLOCKED — 다른 날 글',
  ]
  const b = blockedCountsOf(log, new Set(['cmuxrq5a', 'cmother1']))
  check('⑥ 막힘 줄 — 그 글들의 ENQUEUE_BLOCKED 만 센다', b.get('cmuxrq5a') === 2 && b.get('cmother1') === 1 && !b.has('cmzzzzzz'))
  check('⑥ 날짜 모양 — 틀린 날짜는 null · KST 하루 = 24시간', kstDayRangeOf('2026-13-01') === null && kstDayRangeOf('2026-12-16')!.toMs - kstDayRangeOf('2026-12-16')!.fromMs === 24 * HOUR)
  check('⑥ KST ISO — 다른 시간대 표기는 null', parseKstIso('2026-12-19T22:44Z') === null && parseKstIso('2026-12-19T22:44+09:00') === at('2026-12-19T22:44'))
}

// ═════════ ⑥-2 존재 곡선 §6 — 30일 사람별 자국 · fixture ═════════
{
  const from = at('2026-11-17T00:00')
  const c = (personaId: string | null, dayIdx: number, hour: number) => ({ postId: '', atMs: from + dayIdx * 24 * HOUR + hour * HOUR + 5 * MIN, personaId })
  // 넓은 사람(12개 시) · 좁은 사람(3개 시) · 표본 미달(7개) · 사람 없음 — 사람별 칸은 8개 이상 말한 사람만
  const wide = Array.from({ length: 12 }, (_, i) => c('wide', i, 8 + i))
  const narrow = Array.from({ length: 9 }, (_, i) => c('narrow', i, 20 + (i % 3)))
  const thin = Array.from({ length: 7 }, (_, i) => c('thin', i, 10))
  const pm = presenceMetricsOf([...wide, ...narrow, ...thin, c(null, 0, 3), c('wide', 30, 3)], from, 30)
  check(`⑥-2 사람별 칸 — ${PRESENCE_PERSON_MIN_COMMENTS}개 이상 말한 사람만(2명) · 시간대 중앙 (12+3)/2 · 상위 3시간 중앙 (3/12+1)/2 · 창 밖 0`,
    pm.persons === 2 && pm.hoursMedian === 7.5 && pm.top3Median === (3 / 12 + 1) / 2 && pm.comments === 12 + 9 + 7 + 1,
    `${pm.persons} · ${pm.hoursMedian} · ${pm.top3Median} · ${pm.comments}`)
  check('⑥-2 새벽 — 01:00~05:59 만(wide 의 없음 · 사람 없음 03시 1개) · 비중 1/29', pm.dawnCount === 1 && pm.dawnShare === 1 / 29, `${pm.dawnCount}`)
  // 새벽 인원/일 · 상위 31명 몫
  const dawnRows = [
    ...Array.from({ length: 30 }, (_, d) => Array.from({ length: 10 }, (_, k) => c(`d${(d * 10 + k) % 120}`, d, 1 + (k % 5)))).flat(),
  ]
  const pd = presenceMetricsOf(dawnRows, from, 30)
  check('⑥-2 새벽에 말한 사람/일 — 하루 10명 · 30일 → 10.0', pd.dawnPersonsPerDay === 10, `${pd.dawnPersonsPerDay}`)
  check(`⑥-2 새벽 몫 상위 ${PRESENCE_DAWN_TOP_N}명 — 120명에게 고루(각 2~3) → ≤ 1/3`, (pd.dawnTopNShare ?? 1) <= 1 / 3, `${pd.dawnTopNShare}`)
  const fewRows = Array.from({ length: 30 }, (_, d) => Array.from({ length: 10 }, (_, k) => c(`f${k}`, d, 2))).flat()
  const pf = presenceMetricsOf(fewRows, from, 30)
  check('⑥-2 새벽을 같은 10명이 30일 내내 → 상위 31명 몫 100% → 🔴', pf.dawnTopNShare === 1
    && presencePassTableOf(pf, true).find((r) => r.name.startsWith('새벽 몫'))!.mark === '🔴')
  const rowsP = presencePassTableOf(pm, true)
  check('⑥-2 §6 다섯 줄 — 시간대 7.5 🔴 · 상위 3시간 62.5% 🔴 · 새벽 기대치는 표 파일 값',
    rowsP.length === 5 && rowsP[0]!.mark === '🔴' && rowsP[1]!.mark === '🔴'
    && rowsP[2]!.line.includes(`${(100 * presenceDawnShare()).toFixed(1)}%`), JSON.stringify(rowsP.map((r) => r.mark)))
  check('⑥-2 창이 안 끝났으면 다섯 줄 전부 미관측', presencePassTableOf(pm, false).every((r) => r.mark === '미관측'))
  const empty = presenceMetricsOf([], from, 30)
  check('⑥-2 댓글 0 → 비중 · 중앙 null(0 으로 적지 않는다)', empty.dawnShare === null && empty.hoursMedian === null && empty.dawnTopNShare === null)
  check('⑥-2 새벽 창 = 01~05시(다섯 칸)', [0, 1, 2, 3, 4, 5, 6].map(isDawnHour).join() === 'false,true,true,true,true,true,false')
}

// ═════════ ⑦ 정적 ═════════
{
  const here = dirname(fileURLToPath(import.meta.url))
  const src = (p: string): string => readFileSync(join(here, p), 'utf-8')
  const code = (p: string): string => src(p).split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n')
  check('⑦ 재생 · 집계 · 재생 명령에 시계 0(Date.now · new Date())',
    ['lib/rhythm-replay.mts', 'lib/rhythm-metrics.mts', 'ops/rhythm-replay.mts'].every((p) => !/Date\.now\(|new Date\(\)/.test(code(p))))
  check('⑦ 재생 · 집계에 DB · 네트워크 import 0',
    ['lib/rhythm-replay.mts', 'lib/rhythm-metrics.mts', 'ops/rhythm-replay.mts'].every((p) => !/@prisma\/client|node:http|fetch\(/.test(code(p))))
  const obs = code('ops/rhythm.mts')
  check('⑦ 관측 명령 — 쓰기 · Raw SQL 0(findMany 만)',
    !/\$queryRaw|\$executeRaw|\$transaction|\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/.test(obs) && /\.findMany\(/.test(obs))
  check('⑦ 관측 명령 — 본문 · 제목 · 닉네임 칸을 고르지 않는다', !/content: true|title: true|nickname|guestNickname/.test(obs))
}

console.log(lines.join('\n'))
console.log(`\n${failures === 0 ? '✅' : '❌'} ops:rhythm-check — 통과 ${passes} · 실패 ${failures}`)
process.exit(failures === 0 ? 0 : 1)
