#!/usr/bin/env tsx
/** 하루 14바퀴 시간표 검사 — 🔴 순수 함수만. DB 0 · 네트워크 0 · 변이 시험은 `day-window-mutation.mts` */
import {
  CYCLES, CYCLE_MINUTES, HEARTBEAT_INTERVAL_MINUTES, cycleIndexAt, cycleLabel, cycleLengthMinutes, cyclePublishWindow,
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
check('🔴 weight = cycle-weights.mts 출력(12-06 · 12-07 목록 80개) 그대로',
  CYCLES.map((c) => c.weight).join(',') === '89,61,41,83,168,168,122,106,203,214,96,201,300,173', CYCLES.map((c) => c.weight).join(','))
check('🔴 weight 합 = 원천 하루 글 수(산출 2025) — 비율로 다듬은 손값(합 30 따위)이 아니다', sum(CYCLES.map((c) => c.weight)) === 2025,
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

console.log('\n④ 공개 자리 — 바퀴 몫을 그 바퀴의 공개 창 앞에서부터 한 틱에 한 건 (2026-12-07 판정 3 · 4)')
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
  const labels = (n: number): string => { const d = cycleSlots(n); return d.ok ? d.minutes.map(cycleLabel).join(' ') : `불가 ${d.problems.join(' / ')}` }
  // 🔴 손계산(최대 나머지 · 앞 바퀴 먼저) — 몫 D20 1·0·0·1·2·2·1·1·2·2·1·2·3·2 · D30 1·1·1·1·3·2·2·2·3·3·1·3·4·3
  //    D50 2·2·1·2·4·4·3·3·5·5·2·5·8·4 · D100 4·3·2·4·8·8·6·5·10·11·5·10·15·9 — 23:50 바퀴 몫은 다음 날 00:10 부터(감긴다)
  const D20 = '00:10 00:15 01:20 08:40 10:20 10:25 11:40 11:45 12:40 13:40 15:40 15:45 17:40 17:45 18:40 20:40 20:45 22:40 22:45 22:50'
  const D30 = '00:10 00:15 00:20 01:20 04:20 06:50 08:40 10:20 10:25 10:30 11:40 11:45 12:40 12:45 13:40 13:45 15:40 15:45 15:50'
    + ' 17:40 17:45 17:50 18:40 20:40 20:45 20:50 22:40 22:45 22:50 22:55'
  const D50 = '00:10 00:15 00:20 00:25 01:20 01:25 04:20 04:25 06:50 08:40 08:45 10:20 10:25 10:30 10:35 11:40 11:45 11:50 11:55'
    + ' 12:40 12:45 12:50 13:40 13:45 13:50 15:40 15:45 15:50 15:55 16:00 17:40 17:45 17:50 17:55 18:00 18:40 18:45'
    + ' 20:40 20:45 20:50 20:55 21:00 22:40 22:45 22:50 22:55 23:00 23:05 23:10 23:15'
  check('🔴 D20 자리 (20칸)', labels(20) === D20, labels(20))
  check('🔴 D30 자리 (30칸)', labels(30) === D30, labels(30))
  check('🔴 D50 자리 (50칸) — 23:50 바퀴 몫 4편이 00:10~00:25 · 01:00 바퀴 몫 2편이 01:20 · 01:25', labels(50) === D50, labels(50))
  // 🔴 D100 — 14바퀴 전부 몫 ≤ 틱 · 100칸(가장 빡빡한 17:20 바퀴가 12틱에 11편 · 22:20 이 18틱에 15편 · 23:50 이 14틱에 9편)
  const q100 = cycleQuotas(100)
  check('🔴 D100 몫 = 손계산 4·3·2·4·8·8·6·5·10·11·5·10·15·9', q100.join(',') === '4,3,2,4,8,8,6,5,10,11,5,10,15,9', q100.join(','))
  check('🔴 D100 — 14바퀴 전부 몫 ≤ 틱 · 100칸',
    q100.every((q, i) => q <= (windows[i]!.end - windows[i]!.start) / HEARTBEAT_INTERVAL_MINUTES)
    && (() => { const d = cycleSlots(100); return d.ok && d.minutes.length === 100 })(), labels(100).slice(0, 120))
  // 🔴 d1~d100 전부 — 14바퀴 모두 몫 ≤ 틱 · 자리 수 = 목표(판정 3 조건 6)
  {
    const bad = Array.from({ length: 100 }, (_, k) => k + 1).filter((n) => { const d = cycleSlots(n); return !d.ok || d.minutes.length !== n })
    check('🔴 d1~d100 — 전부 자리가 만들어진다(14바퀴 × 100 목표)', bad.length === 0, bad.join(','))
  }
  // 🔴 (a)(d) 바퀴마다 몫만큼 · 그 바퀴 창 안 · k 번째 자리 = 창 시작 + 5분 × k · 같은 분 없음 · 오름차순
  //    23:50 바퀴의 창(1450~1520)은 1440 을 뺀 그날 00:10~01:15 로 본다
  for (const n of [20, 30, 50, 100]) {
    const d = cycleSlots(n)
    const mins = d.ok ? d.minutes : []
    const q = cycleQuotas(n)
    const front = windows.every((w, i) => {
      const own = mins.map((m) => (m < windows[0]!.start ? m + 1440 : m)).filter((m) => inWindow(m, w)).sort((x, y) => x - y)
      return own.length === q[i] && own.every((m, k) => m === w.start + HEARTBEAT_INTERVAL_MINUTES * k)
    })
    check(`🔴 ${n}편 — 14바퀴 전부 담김 · 바퀴별 자리 = 창 시작 + 5분 × k(k < 몫) · 같은 분 없음 · 오름차순`,
      d.ok && front && new Set(mins).size === n && mins.every((m, i) => i === 0 || m > mins[i - 1]!))
  }
  // 🔴 자정 감기 — 23:50 바퀴 자리는 전부 그날 00:10 부터다(조건 6)
  {
    const d = cycleSlots(50)
    const early = d.ok ? d.minutes.filter((m) => m < 60) : []
    check('🔴 23:50 바퀴 몫(D50 4편)은 00:10 · 00:15 · 00:20 · 00:25 — 감기가 없으면 1450 이상이라 어느 날에도 도래하지 않는다',
      early.join(',') === '10,15,20,25' && cycleQuotas(50)[13] === 4, early.join(','))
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
    check('🔴 담기는 목표 = 1~119 전부(빈틈 없음) · 자리가 전부 그날 안 · 하루 합 = 목표',
      okTargets.length === 119 && okTargets.at(-1) === 119 && bad.length === 0, `${okTargets.length}개 · 끝 ${okTargets.at(-1)} · 어긋남 ${bad.join(',')}`)
  }
  const d120 = cycleSlots(120)
  check('🔴 120편 — 17:20 바퀴 몫 13편 > 12틱이라 담지 못한다(한 틱 한 건 · 늦은 자리로 메우지 않는다)',
    !d120.ok && d120.problems.length === 1 && d120.problems[0]!.startsWith('17:20 바퀴'), d120.ok ? '' : d120.problems.join(' / '))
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
