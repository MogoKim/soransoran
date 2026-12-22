#!/usr/bin/env tsx
/** 하루 14바퀴 시간표 검사 — 🔴 순수 함수만. DB 0 · 네트워크 0 · 변이 시험은 `day-window-mutation.mts` */
import {
  CYCLES, CYCLE_MINUTES, HEARTBEAT_INTERVAL_MINUTES, STAGE_DECISION_BASE_MINUTE, cycleIndexAt, cycleLabel, cycleLengthMinutes, cyclePublishWindow,
  cycleQuotas, cycleSlots, placeCycleSlots,
} from '../src/lib/cycle-schedule'

let pass = 0; let fail = 0
const check = (label: string, ok: boolean, d = ''): void => { if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${d ? ` — ${d}` : ''}`) } }
const sum = (a: number[]): number => a.reduce((s, n) => s + n, 0)

console.log('\n① 표 — 창업자 결정(2026-11-19) · 23:50 바퀴(2026-12-07 Fable 판정 3)')
check('14바퀴', CYCLES.length === 14, String(CYCLES.length))
check('시각 — 22:20 뒤 23:50', CYCLE_MINUTES.map(cycleLabel).join(' ') === '01:00 04:00 06:30 08:20 10:00 11:20 12:20 13:20 15:20 17:20 18:20 20:20 22:20 23:50', CYCLE_MINUTES.map(cycleLabel).join(' '))
check('오름차순 · 중복 없음', CYCLE_MINUTES.every((m, i) => i === 0 || m > CYCLE_MINUTES[i - 1]!))
// 🔴 weight 는 `scripts/ops/cycle-weights.mts` 의 출력 그대로다(손값 아님) — 바꾸려면 도구를 다시 돌려 이 줄과 표를 같이 고친다
check('🔴 weight = cycle-weights.mts 출력(--since 20261215 · 목록 168개 · 14바퀴 · 추정 칸 0) 그대로',
  CYCLES.map((c) => c.weight).join(',') === '82,70,51,100,250,227,146,147,320,297,129,211,243,187', CYCLES.map((c) => c.weight).join(','))
check('🔴 weight 합 = 원천 하루 글 수(산출 2460) — 비율로 다듬은 손값(합 30 따위)이 아니다', sum(CYCLES.map((c) => c.weight)) === 2460,
  String(sum(CYCLES.map((c) => c.weight))))
check('바퀴 칸은 시각 · weight 둘뿐(옛 band 없음)', CYCLES.every((c) => Object.keys(c).sort().join(',') === 'minute,weight'))

console.log('\n② 진행 중인 바퀴')
check('🔴 00:30 → 전날 23:50 바퀴(13)', cycleIndexAt(30) === 13, String(cycleIndexAt(30)))
check('00:00 → 13', cycleIndexAt(0) === 13)
check('01:00 → 0', cycleIndexAt(60) === 0)
check('08:19 → 06:30 바퀴(2)', cycleIndexAt(8 * 60 + 19) === 2)
check('08:20 → 3', cycleIndexAt(8 * 60 + 20) === 3)
check('23:49 → 22:20 바퀴(12)', cycleIndexAt(23 * 60 + 49) === 12)
check('23:50 · 23:59 → 13', cycleIndexAt(23 * 60 + 50) === 13 && cycleIndexAt(23 * 60 + 59) === 13)
check('범위 밖 · 소수 → null', cycleIndexAt(-1) === null && cycleIndexAt(1440) === null && cycleIndexAt(1.5) === null)
check('길이 합 = 24시간', sum(CYCLES.map((_, i) => cycleLengthMinutes(i) ?? 0)) === 1440)
check('22:20 바퀴 90분 · 마지막 바퀴(23:50)는 자정을 넘는다(70분)', cycleLengthMinutes(12) === 90 && cycleLengthMinutes(13) === 70)
check('없는 순번 → null', cycleLengthMinutes(14) === null)

console.log('\n③ 몫')
for (const t of [1, 20, 30, 50, 100]) check(`${t}편 — 합이 정확히 ${t}`, sum(cycleQuotas(t)) === t, cycleQuotas(t).join(','))
check('0 · 음수 · 소수 → 전부 0', [cycleQuotas(0), cycleQuotas(-3), cycleQuotas(2.5)].every((q) => sum(q) === 0))
check('같은 입력 → 같은 답', cycleQuotas(47).join(',') === cycleQuotas(47).join(','))

console.log('\n④ 공개 자리 — 바퀴 몫을 그 바퀴의 공개 창 안에 고르게 한 틱에 한 건 (2026-12-17 리듬 3판 §S1 · 판정 4)')
{
  check('🔴 격자 5분 — 단계와 무관하게 하나(판정 4)', HEARTBEAT_INTERVAL_MINUTES === 5, String(HEARTBEAT_INTERVAL_MINUTES))
  const windows = CYCLES.map((_, i) => cyclePublishWindow(i)!)
  const inWindow = (m: number, w: { start: number; end: number }): boolean => m >= w.start && m < w.end
  // 창 시작 = (공급 + 한 틱)을 격자 위로 · 끝 = 다음 바퀴 창 시작(마지막 23:50 바퀴는 창 전체가 다음 날 00:10~01:20)
  check('창 시작 — 공급 회차 뒤 첫 틱(공급 +5분) · 23:50 바퀴는 00:10(1450)',
    windows.map((w) => cycleLabel(w.start % 1440)).join(' ') === '01:20 04:20 06:50 08:40 10:20 11:40 12:40 13:40 15:40 17:40 18:40 20:40 22:40 00:10'
    && windows[13]!.start === 1450, windows.map((w) => cycleLabel(w.start % 1440)).join(' '))
  // 🔴 손 계산 — 창 길이 ÷ 5분(22:20 바퀴 22:40~00:10 = 18 · 23:50 바퀴 00:10~01:20 = 14)
  check('🔴 창 틱 수 36·30·22·20·16·12·12·24·24·12·24·24·18·14 · 합 = 하루 틱 288 · 마지막 창은 다음 날 첫 창 시작에서 끝난다',
    windows.map((w) => (w.end - w.start) / HEARTBEAT_INTERVAL_MINUTES).join(',') === '36,30,22,20,16,12,12,24,24,12,24,24,18,14'
    && sum(windows.map((w) => w.end - w.start)) === 1440 && windows[13]!.end === windows[0]!.start + 1440
    && cyclePublishWindow(14) === null, windows.map((w) => (w.end - w.start) / HEARTBEAT_INTERVAL_MINUTES).join(','))
  /**
   * 자리를 펴는 끝 — 창이 그날 결정 기준 시각을 품는 바퀴(01:00 바퀴)만 「결정 기준 − 45 + 한 틱」(02:10)에서 자른다.
   * 🔴 손으로 박은 값: 01:00 바퀴 자른 끝 02:10 · 틱 10. 결정 기준이 바뀌면 이 줄부터 다시 본다.
   */
  const spreadEnd = (i: number): number => (i === 0 ? 2 * 60 + 10 : windows[i]!.end)
  check('🔴 01:00 바퀴만 결정 기준(02:50)을 품는다 · 자른 끝 02:10 = 10틱 — 다른 바퀴 창은 기준 시각을 품지 않는다',
    windows.every((w, i) => (w.start <= STAGE_DECISION_BASE_MINUTE && STAGE_DECISION_BASE_MINUTE < w.end) === (i === 0))
    && (spreadEnd(0) - windows[0]!.start) / HEARTBEAT_INTERVAL_MINUTES === 10, cycleLabel(spreadEnd(0)))
  const labels = (n: number): string => { const d = cycleSlots(n); return d.ok ? d.minutes.map(cycleLabel).join(' ') : `불가 ${d.problems.join(' / ')}` }
  // 🔴 손계산(최대 나머지 · 앞 바퀴 먼저 · 새 weight 합 2460) — 몫 D20 1·1·0·1·2·2·1·1·3·2·1·2·2·1 · D30 1·1·1·1·3·3·2·2·4·4·1·2·3·2
  //    D50 2·1·1·2·5·5·3·3·6·6·3·4·5·4 · D100 3·3·2·4·10·9·6·6·13·12·5·9·10·8
  //    자리 = 창 시작 + 5 × floor((2k+1)T/2q) · 01:00 바퀴는 T = 10(01:20~02:10 으로 자른 끝) · 22:20 바퀴(창 22:40~00:10)의
  //    00:00 · 00:05 자리와 23:50 바퀴 자리는 그 달력일 앞자리로 감긴다. 함수 출력을 옮긴 것이 아니다 — 손으로 셌다.
  //    예) D50 22:20 바퀴 q5 T18 → floor(1.8 · 5.4 · 9 · 12.6 · 16.2) = 1 · 5 · 9 · 12 · 16 → 22:45 23:05 23:25 23:40 00:00(감김)
  const D20 = '00:45 01:45 05:35 09:30 10:40 11:20 11:55 12:25 13:10 14:40 16:00 16:40 17:20 17:55 18:25 19:40 21:10 22:10 23:00 23:45'
  const D30 = '00:25 01:00 01:45 05:35 07:45 09:30 10:30 11:00 11:25 11:50 12:10 12:30 12:55 13:25 14:10 15:10 15:55 16:25 16:55 17:25'
    + ' 17:45 18:00 18:15 18:30 19:40 21:10 22:10 22:55 23:25 23:55'
  const D50 = '00:00 00:15 00:35 00:50 01:10 01:30 01:55 05:35 07:45 09:05 09:55 10:25 10:40 11:00 11:15 11:30 11:45 11:55 12:10 12:20'
    + ' 12:30 12:50 13:10 13:30 14:00 14:40 15:20 15:50 16:10 16:30 16:50 17:10 17:30 17:45 17:55 18:05 18:15 18:25 18:35 19:00'
    + ' 19:40 20:20 20:55 21:25 21:55 22:25 22:45 23:05 23:25 23:40'
  const D100 = '00:05 00:10 00:20 00:30 00:40 00:45 00:55 01:05 01:15 01:25 01:45 02:00 04:45 05:35 06:25 07:15 08:10 08:50 09:15 09:40'
    + ' 10:05 10:20 10:30 10:40 10:45 10:55 11:00 11:10 11:20 11:25 11:35 11:40 11:50 11:55 12:00 12:10 12:15 12:20 12:30 12:35'
    + ' 12:45 12:55 13:05 13:15 13:25 13:35 13:50 14:10 14:30 14:50 15:10 15:30 15:40 15:50 16:00 16:10 16:20 16:30 16:40 16:45'
    + ' 16:55 17:05 17:15 17:25 17:35 17:40 17:45 17:50 17:55 18:00 18:05 18:10 18:15 18:20 18:25 18:30 18:35 18:50 19:15 19:40'
    + ' 20:00 20:25 20:45 21:00 21:10 21:25 21:40 21:50 22:05 22:20 22:30 22:40 22:50 23:00 23:10 23:20 23:25 23:35 23:45 23:55'
  check('🔴 D20 자리 (20칸)', labels(20) === D20, labels(20))
  check('🔴 D30 자리 (30칸)', labels(30) === D30, labels(30))
  check('🔴 D50 자리 (50칸) — 23:50 바퀴 몫 4편이 00:15 · 00:35 · 00:50 · 01:10 · 01:00 바퀴 몫 2편이 01:30 · 01:55 · 22:20 바퀴 마지막 자리가 00:00',
    labels(50) === D50, labels(50))
  check('🔴 D100 자리 (100칸) — 01:00 바퀴 01:25 · 01:45 · 02:00 · 22:20 바퀴 마지막 자리가 00:05', labels(100) === D100, labels(100))
  // 🔴 D100 — 14바퀴 전부 몫 ≤ 틱 · 100칸(가장 빡빡한 17:20 바퀴가 12틱에 12편 · 15:20 이 24틱에 13편 · 01:00 이 자른 10틱에 3편)
  const q100 = cycleQuotas(100)
  check('🔴 D100 몫 = 손계산 3·3·2·4·10·9·6·6·13·12·5·9·10·8', q100.join(',') === '3,3,2,4,10,9,6,6,13,12,5,9,10,8', q100.join(','))
  check('🔴 D100 — 14바퀴 전부 몫 ≤ 틱(01:00 바퀴는 자른 틱) · 100칸',
    q100.every((q, i) => q <= (spreadEnd(i) - windows[i]!.start) / HEARTBEAT_INTERVAL_MINUTES)
    && (() => { const d = cycleSlots(100); return d.ok && d.minutes.length === 100 })(), labels(100).slice(0, 120))
  // 🔴 d1~d100 전부 — 14바퀴 모두 몫 ≤ 틱 · 자리 수 = 목표(판정 3 조건 6)
  {
    const bad = Array.from({ length: 100 }, (_, k) => k + 1).filter((n) => { const d = cycleSlots(n); return !d.ok || d.minutes.length !== n })
    check('🔴 d1~d100 — 전부 자리가 만들어진다(14바퀴 × 100 목표)', bad.length === 0, bad.join(','))
  }
  // 🔴 (a)(d) 바퀴마다 몫만큼 · 그 바퀴 창 안 · k 번째 자리 = 창 시작 + 5 × floor((2k+1)T/2q)(T = 펴는 틱 · 01:00 바퀴 끝 자름)
  //    · 같은 분 없음 · 오름차순. 23:50 바퀴의 창(1450~1520)은 1440 을 뺀 그날 00:10~01:15 로, 22:20 바퀴의 감긴 자리(00:00 · 00:05)는
  //    1440 을 더해 그 바퀴 창(22:40~00:10) 안으로 본다
  for (const n of [20, 30, 50, 100]) {
    const d = cycleSlots(n)
    const mins = d.ok ? d.minutes : []
    const q = cycleQuotas(n)
    const even = windows.every((w, i) => {
      const own = mins.map((m) => (m < windows[0]!.start ? m + 1440 : m)).filter((m) => inWindow(m, w)).sort((x, y) => x - y)
      const t = (spreadEnd(i) - w.start) / HEARTBEAT_INTERVAL_MINUTES
      return own.length === q[i] && own.every((m, k) => m === w.start + HEARTBEAT_INTERVAL_MINUTES * Math.floor(((2 * k + 1) * t) / (2 * q[i]!)))
        && own.every((m) => m < spreadEnd(i))
    })
    check(`🔴 ${n}편 — 14바퀴 전부 담김 · 바퀴별 자리 = 창 시작 + 5 × floor((2k+1)T/2q)(01:00 바퀴 끝 자름) · 같은 분 없음 · 오름차순`,
      d.ok && even && new Set(mins).size === n && mins.every((m, i) => i === 0 || m > mins[i - 1]!))
  }
  // 🔴 자정 감기 — 23:50 바퀴 자리 + 22:20 바퀴의 감긴 자리는 그 달력일 앞자리다(조건 6)
  {
    const d = cycleSlots(50)
    const early = d.ok ? d.minutes.filter((m) => m < 60) : []
    check('🔴 D50 의 60분 전 자리 = 22:20 바퀴 감긴 자리(0) + 23:50 바퀴 몫 4편 중 앞 셋(15 · 35 · 50 · 넷째는 01:10) — 감기가 없으면 1440 이상이라 어느 날에도 도래하지 않는다',
      early.join(',') === '0,15,35,50' && cycleQuotas(50)[13] === 4 && cycleQuotas(50)[12] === 5 && d.ok && d.minutes.includes(70), early.join(','))
  }
  // 🔴 01:00 바퀴 마지막 자리 ≤ 02:05 — 결정 전에 감사 첫 회 + 재시도 한 번(리듬 3판 §S1)
  {
    const lastDawn = (n: number): number => { const d = cycleSlots(n); return d.ok ? Math.max(...d.minutes.filter((m) => m >= windows[0]!.start && m < windows[1]!.start)) : Number.NaN }
    check('🔴 01:00 바퀴 마지막 자리 — D20 01:45 · D30 01:45 · D50 01:55 · D100 02:00 (전부 ≤ 02:05)',
      [20, 30, 50, 100].map((n) => cycleLabel(lastDawn(n))).join(' ') === '01:45 01:45 01:55 02:00', [20, 30, 50, 100].map((n) => cycleLabel(lastDawn(n))).join(' '))
  }
  // 🔴 자리 통계(설계 §S1 수치) — D50 5분 간격 쌍 ≤ 12 · 60분 넘는 공백 ≤ 8. 실제값 0 · 3(앞에서부터였을 때 36 · 9)
  {
    const d = cycleSlots(50)
    const m = d.ok ? d.minutes : []
    const pairs5 = m.filter((x, i) => i > 0 && x - m[i - 1]! === HEARTBEAT_INTERVAL_MINUTES).length
    const gaps = m.map((x, i) => (i === 0 ? x + 1440 - m.at(-1)! : x - m[i - 1]!))
    const gap60 = gaps.filter((g) => g > 60).length
    check('🔴 D50 5분 간격 쌍 ≤ 12 · 60분 넘는 공백 ≤ 8 (실제 0 · 3 — 01:55→05:35 · 05:35→07:45 · 07:45→09:05)',
      d.ok && pairs5 <= 12 && gap60 <= 8 && pairs5 === 0 && gap60 === 3, `쌍 ${pairs5} · 공백 ${gap60}`)
  }
  // 🔴 담기는 목표 전부에서 자리가 그 달력일 안이고(0 ≤ 자리 < 1440) 하루 합이 정확히 목표다
  {
    const okTargets: number[] = []
    const bad: string[] = []
    for (let n = 1; n <= 200; n += 1) {
      const d = cycleSlots(n)
      if (!d.ok) continue
      okTargets.push(n)
      if (d.minutes.length !== n || !d.minutes.every((m) => m >= 0 && m < 1440)) bad.push(String(n))
    }
    check('🔴 담기는 목표 = 1~102 전부(빈틈 없음) · 자리가 전부 그날 안 · 하루 합 = 목표',
      okTargets.length === 102 && okTargets.at(-1) === 102 && bad.length === 0, `${okTargets.length}개 · 끝 ${okTargets.at(-1)} · 어긋남 ${bad.join(',')}`)
  }
  const d103 = cycleSlots(103)
  check('🔴 103편 — 17:20 바퀴 몫 13편 > 12틱이라 담지 못한다(한 틱 한 건 · 늦은 자리로 메우지 않는다)',
    !d103.ok && d103.problems.length === 1 && d103.problems[0]!.startsWith('17:20 바퀴 몫 13편'), d103.ok ? '' : d103.problems.join(' / '))
  // 🔴 01:00 바퀴는 자른 끝(02:10)까지 10틱이다 — 몫 10 은 01:20~02:05 · 11 은 담지 못한다(02:10 자리는 재시도가 03:10 이라 결정 뒤)
  {
    const first = (q0: number): number[] => CYCLES.map((_, i) => (i === 0 ? q0 : 0))
    const q10 = placeCycleSlots(first(10))
    const q11 = placeCycleSlots(first(11))
    check('🔴 01:00 바퀴 몫 10 → 01:20~02:05 열 자리 · 11 → 담지 못한다(자른 10틱)',
      q10.ok && q10.minutes.join(',') === '80,85,90,95,100,105,110,115,120,125'
      && !q11.ok && q11.problems.length === 1 && q11.problems[0]!.startsWith('01:00 바퀴 몫 11편') && q11.problems[0]!.includes('01:20~02:10'),
      q11.ok ? q11.minutes.join(',') : q11.problems.join(' / '))
  }
  // 🔴 22:20 바퀴 마지막 자리가 자정을 넘으면 그 달력일 앞자리로 감긴다(창 22:40~00:10 · 18틱)
  {
    const at2220 = (q: number): number[] => CYCLES.map((_, i) => (i === 12 ? q : 0))
    const w5 = placeCycleSlots(at2220(5))
    const w18 = placeCycleSlots(at2220(18))
    check('🔴 22:20 바퀴 몫 5 → 22:45 23:05 23:25 23:40 00:00(감김) · 몫 18(창 전부) → 00:00 · 00:05 도 감긴다',
      w5.ok && w5.minutes.map(cycleLabel).join(' ') === '00:00 22:45 23:05 23:25 23:40'
      && w18.ok && w18.minutes.length === 18 && w18.minutes[0] === 0 && w18.minutes[1] === 5 && w18.minutes.every((m) => m < 1440),
      w5.ok ? w5.minutes.map(cycleLabel).join(' ') : w5.problems.join(' / '))
  }
  // 🔴 마지막 바퀴(23:50) 몫 — 창 14틱 전부 감긴다
  {
    const q = (last: number): number[] => CYCLES.map((_, i) => (i === CYCLES.length - 1 ? last : 0))
    const w14 = placeCycleSlots(q(14))
    const m14 = w14.ok ? w14.minutes : []
    check('🔴 마지막 바퀴 몫 14 → 00:10~01:15 14자리(전부 그 달력일 앞자리로 감는다)',
      m14.length === 14 && m14[0] === 10 && m14.at(-1) === 75 && m14.every((m, k) => m === 10 + 5 * k), m14.join(','))
    check('마지막 바퀴 몫 14(창 전부) → 담긴다 · 15 → 담지 못한다', placeCycleSlots(q(14)).ok && !placeCycleSlots(q(15)).ok)
  }
  check('0 · 소수 · 음수 목표 → 만들지 않는다', [0, 2.5, -1].every((n) => !cycleSlots(n).ok))
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail\n`)
process.exit(fail === 0 ? 0 : 1)
