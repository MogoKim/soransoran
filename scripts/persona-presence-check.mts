#!/usr/bin/env tsx
/**
 * 존재 곡선(2026-12-22 · 설계 2판 §4 · §6 · 🟣 P-1~P-10) 검사 — 🔴 네트워크 0 · DB 0 · env 파일 0 · 고정 입력
 *
 *   npm run check:persona-presence
 *
 * 반례
 *   ① 표 7원형 × 24칸 전부 0 < p ≤ 1 · 209장 고정 입력의 사람마다 24시 전부 0 < p ≤ 1 · 원형 분류 열쇠 = 표의 분포
 *   ② 새벽(01:00~05:59) 비중 — 표 파일에서 Σp(h)/N 으로 계산한 값이 3~5% 안(값을 출력한다) ·
 *      209장 사람마다 `presenceOf` 로 다시 센 값이 그 계산과 1%p 안(표의 기댓값과 실제 함수가 같은 것을 말한다)
 *   ③ 불면 변형 31명의 새벽 몫 ≤ 1/3(표 값 · 209장 실제 변형 둘 다)
 *   ④ 30일 시뮬(209명 · 하루 370 자리 · 씨앗 고정) — 집계는 관측 명령 `ops:rhythm` ⑩ 과 같은 함수 `presenceMetricsOf`
 *      ④-A 자리 시각 = 대화 시계(`activityRateAt`)에 비례(설계 2판 §6 의 전제) → 1인 시간대 중앙 ≥ 10 · 1인 상위 3시간 중앙 ≤ 50% ·
 *          새벽 비중 3~5% · 새벽에 말한 사람/일 8~15 · 「고를 사람 없음」 0 · 처지 연동
 *          (30일 새벽 몫 상위 31명은 값과 고른 추첨 기준선만 낸다 — 하루 12건이면 고르게 뽑아도 ≈ 1/3 이다 · 선은 ③ 표 값)
 *      ④-B 자리 시각 = 실제 공급(하루 70편 `cycleSlots` · 글마다 첫 댓글 + 대화 계획 `threadPlanOf`) → 사람 쪽 선(고를 사람 없음 ·
 *          시간대 · 상위 3시간 · 처지 연동)은 같은 선으로 막는다. 새벽 비중 · 새벽 인원은 공급 구조(새벽 글 몫 · 첫 댓글 3~9분 ·
 *          대화 마감 8시간)가 정한다 — 값을 출력하고 막지 않는다(운영 판정은 `ops:rhythm` ⑩ 이 실제 값으로 한다).
 *   ⑤ 결정적 — 같은 입력 두 번 = 같은 사람 · 사람 순서를 뒤집어도 같다
 *   ⑥ 대화 시계 `activityRateAt` 의 새벽 01~05시 평균이 낮(09~16시) 평균의 1/12~1/8
 *
 * 🔴 시뮬의 단순화: 글쓴이 답글 자리는 글쓴이가 선다(존재를 묻지 않는다 — 운영과 같다). 「댓글 쓴 사람이 다시 답글」 자리도
 *    새 사람 자리로 센다(운영보다 존재 가중 자리가 조금 많다 — 사람별 자국이 운영보다 좁게 나온다 = 검사가 더 엄하다).
 *    하루 · 주간 상한은 넣지 않는다(상한은 사람을 더 흩는다 — 넣지 않은 쪽이 엄하다).
 *
 * 🔴 변이 시험(`persona-presence-mutation.mts`)이 `PRESENCE_MODULE` · `PRESENCE_TABLE_MODULE` 로 변이 사본을 주입한다.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as PresenceModule from '../src/lib/persona-presence'
import type * as TableModule from '../src/lib/persona-presence-table'
import { cycleSlots } from '../src/lib/cycle-schedule'
import { activityRateAt, kstHourOf, threadPlanOf, unitOf } from '../src/lib/persona-thread-plan'
import { PRESENCE_DAWN_TOP_N, isDawnHour, presenceMetricsOf, type RhythmComment } from './lib/rhythm-metrics.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const lib = join(here, '../src/lib')
const Pr = (await import(process.env.PRESENCE_MODULE ?? join(lib, 'persona-presence.ts'))) as typeof PresenceModule
const Tb = (await import(process.env.PRESENCE_TABLE_MODULE ?? join(lib, 'persona-presence-table.ts'))) as typeof TableModule

let failures = 0
let total = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  total += 1
  if (!ok) failures += 1
  console.log(`${ok ? '✅' : '❌'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
}
const pct = (v: number): string => `${(100 * v).toFixed(2)}%`
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

// ─────────────────────────────────────────────────────────
// 고정 입력 — 2026-12-19 209장 원형 분류(`soransoran-work/2026-12-19/presence/archetype-209.json`) · 코드 번호만 · `*` = 갱년기 진행중(불면 변형)
// ─────────────────────────────────────────────────────────
const FIXTURE_209: Readonly<Record<TableModule.PresenceArchetype, string>> = {
  직장인: '21 24 32* 34* 38 40 44 48* 51* 55* 62 65 70* 73* 78* 81* 86 98 100 106* 108 117 123 125 129 130 135 140 144 149 152 156 157 166 167 169 171 172 173 181 185 187 192 193 194 204 211',
  육아: '64 94 96 97 99 102 107 109 110 113 114 118 119 121 126 127 132 133 134 136 137 141 154 160 163 165 168 170 174 175 178 179 184 186 188 190 191 195 201 203',
  돌봄: '05 12 15 23 27 29 30 36 39* 43 46 50 57 60* 69 72* 77* 85 88 93 104 116 138 143 150 161 183 196 200 209',
  자영업: '03 08* 11* 26 42* 45* 54 58* 63 68* 71 75* 79* 87 91 103 111 124 139 146 155 162 176 177 197 198 208',
  시간여유: '10* 14 17 18 19 37 41 47 52 56 61 82* 92 105 115 120 128 142 145 151 159 164 180 202 207 212',
  파트타임: '01 04* 07* 13 16 20 22* 25 35 49 53* 66 67 76* 80 84 89 90 101 112 131 148 182 189 199 206',
  전업: '02 06* 28* 59 74 83 95 122 147 153 158 205 210',
}
/** 원형 → 카드 identity 의 구조 칸(분류 열쇠 그대로 · 자유 텍스트 0) */
const IDENTITY_OF: Readonly<Record<TableModule.PresenceArchetype, Record<string, unknown>>> = {
  직장인: { workStatus: '직장인' }, 육아: { childrenAgeBands: ['영유아'], workStatus: '전업' }, 돌봄: { parentCare: '상시', workStatus: '직장인' },
  자영업: { workStatus: '자영업' }, 시간여유: { workStatus: '구직' }, 파트타임: { workStatus: '파트타임' }, 전업: { workStatus: '전업' },
}
type Person = { code: string; arch: TableModule.PresenceArchetype; insomnia: boolean; params: PresenceModule.PresenceParams }
const PEOPLE: readonly Person[] = Tb.PRESENCE_ARCHETYPES.flatMap((arch) => FIXTURE_209[arch].split(' ').map((t) => {
  const insomnia = t.endsWith('*')
  const code = `P${t.replace('*', '')}`
  const identity = { ...IDENTITY_OF[arch], menopauseStatus: insomnia ? '진행중' : '전' }
  return { code, arch, insomnia, params: Pr.presenceParamsOf(identity, code) }
}))
const INSOMNIA = PEOPLE.filter((p) => p.insomnia)

// ═════════ ① 칸 ═════════
console.log('\n① 표 · 사람 — 모든 칸 0 < p ≤ 1')
{
  const cells = Tb.PRESENCE_ARCHETYPES.flatMap((a) => Tb.PRESENCE_TABLE[a].map((p, h) => ({ a, h, p })))
  const bad = cells.filter((c) => !(c.p > 0 && c.p <= 1))
  check('① 표 7원형 × 24칸 전부 0 < p ≤ 1', cells.length === 7 * 24 && bad.length === 0,
    bad.length === 0 ? `수면 바닥 ${Tb.SLEEP_FLOOR}` : bad.slice(0, 5).map((c) => `${c.a} ${c.h}시 ${c.p}`).join(' · '))
  const badP = PEOPLE.flatMap((p) => Array.from({ length: 24 }, (_, h) => ({ p, h, v: Pr.presenceOf(p.params, h) }))).filter((x) => !(x.v > 0 && x.v <= 1))
  check('① 209장 사람마다 24시 전부 0 < p ≤ 1(이동 · 올빼미 · 진폭 · 불면 변형 뒤)', badP.length === 0,
    badP.slice(0, 3).map((x) => `${x.p.code} ${x.h}시 ${x.v}`).join(' · '))
  const dist = Tb.PRESENCE_ARCHETYPES.map((a) => `${a} ${PEOPLE.filter((p) => p.params.archetype === a).length}/${PEOPLE.filter((p) => p.params.archetype === a && p.params.insomnia).length}`)
  check('① 분류 열쇠(`archetypeOf` · 불면) = 표가 들고 가는 209 분포(원형별 수 / 불면 수)',
    PEOPLE.length === 209 && INSOMNIA.length === 31
    && Tb.PRESENCE_ARCHETYPES.every((a) => PEOPLE.filter((p) => p.params.archetype === a).length === Tb.PERSONA_ARCHETYPE_DIST[a].total
      && PEOPLE.filter((p) => p.params.archetype === a && p.params.insomnia).length === Tb.PERSONA_ARCHETYPE_DIST[a].insomnia),
    dist.join(' · '))
}

// ═════════ ② 새벽 비중 ═════════
console.log('\n② 새벽 01:00~05:59 비중 — 표 파일 Σp(h)/N')
const dawnShareOf = (pFor: (h: number) => number): number => {
  const all = Array.from({ length: 24 }, (_, h) => pFor(h))
  return Tb.PRESENCE_DAWN_HOURS.reduce((a, h) => a + all[h]!, 0) / all.reduce((a, b) => a + b, 0)
}
{
  const table = Tb.presenceDawnShare()
  check(`② 표가 낸 새벽 비중 = ${pct(table)} — 3~5% 안`, table >= 0.03 && table <= 0.05,
    `시간별 ${Array.from({ length: 24 }, (_, h) => Tb.communityPresenceAt(h).toFixed(3)).join(' ')}`)
  const realized = dawnShareOf((h) => PEOPLE.reduce((a, p) => a + Pr.presenceOf(p.params, h), 0))
  check(`② 209장 사람마다 presenceOf 로 다시 센 새벽 비중 ${pct(realized)} — 표 계산과 1%p 안`, Math.abs(realized - table) <= 0.01,
    `차이 ${((realized - table) * 100).toFixed(2)}%p`)
}

// ═════════ ③ 불면 몫 ═════════
console.log('\n③ 불면 변형 31명의 새벽 몫 ≤ 1/3')
{
  const dawnOf = (ps: readonly Person[]): number => ps.reduce((a, p) => a + Tb.PRESENCE_DAWN_HOURS.reduce((s, h) => s + Pr.presenceOf(p.params, h), 0), 0)
  const share = dawnOf(INSOMNIA) / dawnOf(PEOPLE)
  check(`③ 불면 31명이 새벽 존재의 ${pct(share)} — ≤ 1/3(× ${Tb.INSOMNIA_FACTOR})`, share <= 1 / 3)
  const top = [...PEOPLE].map((p) => Tb.PRESENCE_DAWN_HOURS.reduce((s, h) => s + Pr.presenceOf(p.params, h), 0)).sort((a, b) => b - a)
  const topShare = top.slice(0, PRESENCE_DAWN_TOP_N).reduce((a, b) => a + b, 0) / dawnOf(PEOPLE)
  check(`③ 새벽 존재 상위 ${PRESENCE_DAWN_TOP_N}명(누구든)이 ${pct(topShare)} — ≤ 1/3`, topShare <= 1 / 3)
}

// ═════════ ④ 30일 시뮬 ═════════
const DAYS = 30
const DAY0 = Date.parse('2026-11-23T00:00:00+09:00')
const SEATS_PER_DAY = 370
const POSTS_PER_DAY = 70
type Seat = { postId: string; ordinal: number; atMs: number; kind: 'first' | 'post' | 'reply' | 'author'; authorCode: string | null }
type Pick = { postId: string; ordinal: number; code: string; atMs: number }
/** ④-A — 하루 370 자리의 시각을 대화 시계에 비례해 놓는다(역누적 · 씨앗 고정). 자리마다 글 하나 · 첫 댓글 키 */
function clockSeats(): Seat[] {
  const rate = Array.from({ length: 24 }, (_, h) => activityRateAt(DAY0 + h * HOUR + 30 * MIN))
  const cum = rate.map((_, h) => rate.slice(0, h + 1).reduce((a, b) => a + b, 0) / rate.reduce((a, b) => a + b, 0))
  return Array.from({ length: DAYS * SEATS_PER_DAY }, (_, k) => {
    const d = Math.floor(k / SEATS_PER_DAY)
    const u = unitOf('presence-sim-seat', String(k))
    const h = cum.findIndex((c) => u < c)
    const within = unitOf('presence-sim-minute', String(k))
    return { postId: `presence-seat-${k}`, ordinal: 1, atMs: DAY0 + d * DAY + h * HOUR + Math.floor(within * 60) * MIN, kind: 'first', authorCode: null }
  })
}
/** ④-B — 실제 공급: 하루 70편(`cycleSlots`) · 글마다 첫 댓글(공개 + 6분) + 대화 계획 자리. 글쓴이는 씨앗으로 */
function supplySeats(people: readonly Person[]): Seat[] {
  const slots = cycleSlots(POSTS_PER_DAY)
  if (!slots.ok) throw new Error(`cycleSlots(${POSTS_PER_DAY}) — ${slots.problems.join(' · ')}`)
  const seats: Seat[] = []
  for (let d = 0; d < DAYS; d++) {
    slots.minutes.forEach((minute, i) => {
      const postId = `presence-sim-${d}-${i}`
      const pub = DAY0 + d * DAY + minute * MIN
      const author = [...people].sort((a, b) => unitOf('sim-author', postId, a.code) - unitOf('sim-author', postId, b.code))[0]!.code
      seats.push({ postId, ordinal: 1, atMs: pub + 6 * MIN, kind: 'first', authorCode: author })
      for (const s of threadPlanOf(postId, 30, pub).slots) seats.push({ postId, ordinal: s.ordinal, atMs: s.atMs, kind: s.kind, authorCode: author })
    })
  }
  return seats
}
/** 자리마다 운영과 같은 정렬 키(첫 댓글 · 추가 댓글 씨앗) 1번 — 그 글에 이미 선 사람 · 글쓴이는 빼고. 글쓴이 답글 자리는 글쓴이 */
function simulate(people: readonly Person[], seats: readonly Seat[]): { picks: Pick[]; noPick: number } {
  const picks: Pick[] = []
  let noPick = 0
  const onPost = new Map<string, Set<string>>()
  for (const seat of seats) {
    const on = onPost.get(seat.postId) ?? new Set<string>(seat.authorCode === null ? [] : [seat.authorCode])
    onPost.set(seat.postId, on)
    if (seat.kind === 'author' && seat.authorCode !== null) { picks.push({ postId: seat.postId, ordinal: seat.ordinal, code: seat.authorCode, atMs: seat.atMs }); continue }
    const hour = kstHourOf(seat.atMs)
    let best: Person | null = null
    let bestKey = Number.POSITIVE_INFINITY
    for (const p of people) {
      if (on.has(p.code)) continue
      const u = seat.kind === 'first' ? unitOf('first-persona', seat.postId, p.code) : unitOf('followup-persona', seat.postId, String(seat.ordinal), p.code)
      const key = Pr.presenceRankKey(u, Pr.presenceOf(p.params, hour))
      if (key < bestKey || (key === bestKey && best !== null && p.code < best.code)) { best = p; bestKey = key }
    }
    if (best === null || !Number.isFinite(bestKey)) { noPick += 1; continue }
    on.add(best.code)
    picks.push({ postId: seat.postId, ordinal: seat.ordinal, code: best.code, atMs: seat.atMs })
  }
  return { picks, noPick }
}
const archOf = new Map(PEOPLE.map((p) => [p.code, p.arch]))
/** 원형의 낮(10~16시) 몫 — 처지 연동 */
const dayShareOf = (picks: readonly Pick[], arch: TableModule.PresenceArchetype): number => {
  const mine = picks.filter((c) => archOf.get(c.code) === arch)
  return mine.filter((c) => { const h = kstHourOf(c.atMs); return h >= 10 && h <= 16 }).length / Math.max(1, mine.length)
}
/** 209명에게 n 건을 고르게(씨앗 고정) 나눴을 때 상위 31명 몫 — 표본 잡음 기준선 */
const uniformTopShare = (n: number): number => {
  const c = Array<number>(PEOPLE.length).fill(0)
  for (let k = 0; k < n; k++) c[Math.floor(unitOf('presence-uniform', String(k)) * PEOPLE.length)]! += 1
  return n === 0 ? 0 : c.sort((a, b) => b - a).slice(0, PRESENCE_DAWN_TOP_N).reduce((a, b) => a + b, 0) / n
}
/** 처지 연동 선 — 같은 자리 시각 위에서 전업의 낮 몫이 직장인보다 이만큼 크다(존재를 안 보면 ≈ 0) */
const SITUATION_GAP_MIN = 0.1
const SEATS_A = clockSeats()
const simA = simulate(PEOPLE, SEATS_A)
const SEATS_B = supplySeats(PEOPLE)
const simB = simulate(PEOPLE, SEATS_B)
for (const [label, seats, sim, full] of [['④-A 자리 시각 = 대화 시계 비례', SEATS_A, simA, true], ['④-B 자리 시각 = 실제 공급(70편 · 첫 댓글 · 대화 계획)', SEATS_B, simB, false]] as const) {
  console.log(`\n${label} — 209명 · ${DAYS}일 · 자리 ${seats.length}개(하루 ${(seats.length / DAYS).toFixed(0)})`)
  const comments: RhythmComment[] = sim.picks.map((p) => ({ postId: p.postId, atMs: p.atMs, personaId: p.code }))
  const m = presenceMetricsOf(comments, DAY0, DAYS)
  const tag = label.slice(0, 3)
  check(`${tag} 「고를 사람 없음」 0 — 새벽 자리에도 누군가 선다`, sim.noPick === 0, `${sim.noPick}/${seats.length}`)
  check(`${tag} 1인 시간대 수 중앙 ≥ 10(${m.persons}명)`, (m.hoursMedian ?? 0) >= 10, `${m.hoursMedian}`)
  check(`${tag} 1인 상위 3시간 비중 중앙 ≤ 50%`, (m.top3Median ?? 1) <= 0.5, pct(m.top3Median ?? 1))
  const home = dayShareOf(sim.picks, '전업')
  const office = dayShareOf(sim.picks, '직장인')
  check(`${tag} 처지 연동 — 전업의 낮 10~16시 몫 − 직장인의 그 몫 ≥ ${pct(SITUATION_GAP_MIN)}p`, home - office >= SITUATION_GAP_MIN, `전업 ${pct(home)} · 직장인 ${pct(office)}`)
  const insomniaCodes = new Set(INSOMNIA.map((p) => p.code))
  const dawn = comments.filter((c) => isDawnHour(kstHourOf(c.atMs)))
  const dawnLine = `새벽 비중 ${pct(m.dawnShare ?? 0)} · 새벽에 말한 사람/일 ${(m.dawnPersonsPerDay ?? 0).toFixed(1)} · 새벽 몫 상위 ${PRESENCE_DAWN_TOP_N}명 ${pct(m.dawnTopNShare ?? 1)}`
    + ` · 새벽 댓글 ${dawn.length}개 중 불면 31명 ${pct(dawn.filter((c) => insomniaCodes.has(c.personaId!)).length / Math.max(1, dawn.length))}`
  if (full) {
    check(`${tag} 새벽 01:00~05:59 비중 3~5%`, (m.dawnShare ?? 0) >= 0.03 && (m.dawnShare ?? 0) <= 0.05, pct(m.dawnShare ?? 0))
    check(`${tag} 새벽에 말한 사람/일 8~15`, (m.dawnPersonsPerDay ?? 0) >= 8 && (m.dawnPersonsPerDay ?? 0) <= 15, (m.dawnPersonsPerDay ?? 0).toFixed(1))
    // 상위 31명 몫 ≤ 1/3 은 표 값 검사(③)다. 30일 실제 수(하루 12건 · 30일 ≈ 370건)로 세면 고르게 뽑아도 ≈ 1/3 이라(표본 잡음)
    //    선으로 막지 않고 값만 낸다 — 고른 추첨 기준선(같은 수 · 209명)을 같이 낸다
    const uniform = uniformTopShare(dawn.length)
    console.log(`   ${dawnLine} · (고르게 뽑았을 때 상위 ${PRESENCE_DAWN_TOP_N}명 ${pct(uniform)})`)
  } else {
    console.log(`   관측(막지 않음 · 공급 구조가 정한다 — 운영 판정은 ops:rhythm ⑩) ${dawnLine} · (고르게 뽑았을 때 상위 ${PRESENCE_DAWN_TOP_N}명 ${pct(uniformTopShare(dawn.length))})`)
  }
}

// ═════════ ⑤ 결정적 ═════════
console.log('\n⑤ 결정적')
{
  const key = (r: ReturnType<typeof simulate>): string => r.picks.map((p) => `${p.postId}:${p.ordinal}:${p.code}`).join('|')
  const again = simulate(PEOPLE, SEATS_B)
  const reversed = simulate([...PEOPLE].reverse(), supplySeats([...PEOPLE].reverse()))
  check('⑤ 같은 입력 두 번 = 같은 사람 · 사람 순서를 뒤집어도 같다(실제 공급 시뮬)', key(again) === key(simB) && key(reversed) === key(simB), `${simB.picks.length}자리`)
  const p0 = PEOPLE[0]!
  check('⑤ 같은 카드 · 코드 → 같은 존재 변수', JSON.stringify(Pr.presenceParamsOf({ ...IDENTITY_OF[p0.arch], menopauseStatus: p0.insomnia ? '진행중' : '전' }, p0.code)) === JSON.stringify(p0.params))
}

// ═════════ ⑥ 대화 시계 ═════════
console.log('\n⑥ 대화 시계 — 새벽 평균이 낮의 1/12~1/8')
{
  const at = (h: number): number => Date.parse(`2026-12-17T${String(h).padStart(2, '0')}:30:00+09:00`)
  const avg = (hs: readonly number[]): number => hs.reduce((a, h) => a + activityRateAt(at(h)), 0) / hs.length
  const dawn = avg(Tb.PRESENCE_DAWN_HOURS)
  const day = avg(Tb.PRESENCE_DAY_HOURS)
  check(`⑥ activityRateAt 새벽 평균 ${dawn.toFixed(3)} = 낮(${day.toFixed(3)})의 1/${(day / dawn).toFixed(1)} — 1/12~1/8`,
    dawn / day >= 1 / 12 && dawn / day <= 1 / 8)
}

console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — 존재 곡선 검사 ${total}개 · 네트워크 0 · DB 0`)
process.exit(failures === 0 ? 0 : 1)
