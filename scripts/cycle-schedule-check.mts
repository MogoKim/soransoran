#!/usr/bin/env tsx
/** 하루 13바퀴 시간표 검사 — 🔴 순수 함수만. DB 0 · 네트워크 0 · 변이 시험은 `day-window-mutation.mts` */
import {
  CYCLES, CYCLE_MINUTES, HEARTBEAT_INTERVAL_MINUTES, cycleIndexAt, cycleLabel, cycleLengthMinutes, cyclePublishWindow,
  cycleQuotas, cycleSlots, placeCycleSlots,
} from '../src/lib/cycle-schedule'

let pass = 0; let fail = 0
const check = (label: string, ok: boolean, d = ''): void => { if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${d ? ` — ${d}` : ''}`) } }
const sum = (a: number[]): number => a.reduce((s, n) => s + n, 0)

console.log('\n① 표 — 창업자 결정(2026-11-19)')
check('13바퀴', CYCLES.length === 13)
check('시각', CYCLE_MINUTES.map(cycleLabel).join(' ') === '01:00 04:00 06:30 08:20 10:00 11:20 12:20 13:20 15:20 17:20 18:20 20:20 22:20', CYCLE_MINUTES.map(cycleLabel).join(' '))
check('오름차순 · 중복 없음', CYCLE_MINUTES.every((m, i) => i === 0 || m > CYCLE_MINUTES[i - 1]!))
{
  const by = (b: string): number => sum(CYCLES.filter((c) => c.band === b).map((c) => c.weight))
  const n = (b: string): number => CYCLES.filter((c) => c.band === b).length
  check('바퀴 수 — 새벽 2 · 아침 3 · 점심 2 · 오후 3 · 저녁 3', [n('dawn'), n('morning'), n('noon'), n('afternoon'), n('evening')].join(',') === '2,3,2,3,3')
  check('30편 몫 — 새벽 3 · 아침 8 · 점심 6 · 오후 7 · 저녁 6', [by('dawn'), by('morning'), by('noon'), by('afternoon'), by('evening')].join(',') === '3,8,6,7,6')
}

console.log('\n② 진행 중인 바퀴')
check('00:30 → 전날 22:20 바퀴(12)', cycleIndexAt(30) === 12)
check('01:00 → 0', cycleIndexAt(60) === 0)
check('08:19 → 06:30 바퀴(2)', cycleIndexAt(8 * 60 + 19) === 2)
check('08:20 → 3', cycleIndexAt(8 * 60 + 20) === 3)
check('23:59 → 12', cycleIndexAt(23 * 60 + 59) === 12)
check('범위 밖 · 소수 → null', cycleIndexAt(-1) === null && cycleIndexAt(1440) === null && cycleIndexAt(1.5) === null)
check('길이 합 = 24시간', sum(CYCLES.map((_, i) => cycleLengthMinutes(i) ?? 0)) === 1440)
check('마지막 바퀴는 자정을 넘는다(160분)', cycleLengthMinutes(12) === 160)
check('없는 순번 → null', cycleLengthMinutes(13) === null)

console.log('\n③ 몫')
check('30편 = 표의 weight 그대로', cycleQuotas(30).join(',') === CYCLES.map((c) => c.weight).join(','))
for (const t of [1, 20, 30, 50, 100]) check(`${t}편 — 합이 정확히 ${t}`, sum(cycleQuotas(t)) === t, cycleQuotas(t).join(','))
check('0 · 음수 · 소수 → 전부 0', [cycleQuotas(0), cycleQuotas(-3), cycleQuotas(2.5)].every((q) => sum(q) === 0))
check('같은 입력 → 같은 답', cycleQuotas(47).join(',') === cycleQuotas(47).join(','))

console.log('\n④ 공개 자리 — 바퀴 몫을 그 바퀴의 공개 창 앞에서부터 한 틱에 한 건 (2026-12-07 판정 3 · 4)')
{
  check('🔴 격자 5분 — 단계와 무관하게 하나(판정 4)', HEARTBEAT_INTERVAL_MINUTES === 5, String(HEARTBEAT_INTERVAL_MINUTES))
  const windows = CYCLES.map((_, i) => cyclePublishWindow(i)!)
  const inWindow = (m: number, w: { start: number; end: number }): boolean => m >= w.start && m < w.end
  // 창 시작 = (공급 + 한 틱)을 격자 위로 · 끝 = 다음 바퀴 창 시작(마지막은 다음 날 01:20)
  check('창 시작 — 공급 회차 뒤 첫 틱(공급 +5분)',
    windows.map((w) => cycleLabel(w.start)).join(' ') === '01:20 04:20 06:50 08:40 10:20 11:40 12:40 13:40 15:40 17:40 18:40 20:40 22:40',
    windows.map((w) => cycleLabel(w.start)).join(' '))
  // 🔴 판정문(12-07 판정 4 물음 1-2)의 손 계산 「36·30·22·20·16·12·12·24·24·12·24·24·32」 를 코드로 재현한다
  check('🔴 창 틱 수 36·30·22·20·16·12·12·24·24·12·24·24·32 · 합 = 하루 틱 288 · 마지막 창은 다음 날 첫 창 시작에서 끝난다',
    windows.map((w) => (w.end - w.start) / HEARTBEAT_INTERVAL_MINUTES).join(',') === '36,30,22,20,16,12,12,24,24,12,24,24,32'
    && sum(windows.map((w) => w.end - w.start)) === 1440 && windows[12]!.end === windows[0]!.start + 1440
    && cyclePublishWindow(13) === null, windows.map((w) => (w.end - w.start) / HEARTBEAT_INTERVAL_MINUTES).join(','))
  const labels = (n: number): string => { const d = cycleSlots(n); return d.ok ? d.minutes.map(cycleLabel).join(' ') : `불가 ${d.problems.join(' / ')}` }
  // 🔴 손계산 — 바퀴마다 창 시작부터 5분씩 몫만큼(D20 몫 2·1·2·2·2·2·2·1·2·1·1·1·1 · D30 = weight · D50 4·2·4·5·5·5·5·3·5·3·3·3·3)
  const D20 = '01:20 01:25 04:20 06:50 06:55 08:40 08:45 10:20 10:25 11:40 11:45 12:40 12:45 13:40 15:40 15:45 17:40 18:40 20:40 22:40'
  const D30 = '01:20 01:25 04:20 06:50 06:55 08:40 08:45 08:50 10:20 10:25 10:30 11:40 11:45 11:50 12:40 12:45 12:50 13:40 13:45'
    + ' 15:40 15:45 15:50 17:40 17:45 18:40 18:45 20:40 20:45 22:40 22:45'
  const D50 = '01:20 01:25 01:30 01:35 04:20 04:25 06:50 06:55 07:00 07:05 08:40 08:45 08:50 08:55 09:00 10:20 10:25 10:30 10:35 10:40'
    + ' 11:40 11:45 11:50 11:55 12:00 12:40 12:45 12:50 12:55 13:00 13:40 13:45 13:50 15:40 15:45 15:50 15:55 16:00 17:40 17:45 17:50'
    + ' 18:40 18:45 18:50 20:40 20:45 20:50 22:40 22:45 22:50'
  check('🔴 D20 자리 (20칸)', labels(20) === D20, labels(20))
  check('🔴 D30 자리 (30칸)', labels(30) === D30, labels(30))
  check('🔴 D50 자리 (50칸) — 01:00 바퀴 몫 4편이 01:20~01:35', labels(50) === D50, labels(50))
  // 🔴 (b) D100 — 판정문 몫 7·3·7·10·10·10·10·7·10·7·7·6·6 이 13바퀴 전부 몫 ≤ 틱 · 100칸이 담긴다
  const q100 = cycleQuotas(100)
  check('🔴 D100 몫 = 판정문 7·3·7·10·10·10·10·7·10·7·7·6·6', q100.join(',') === '7,3,7,10,10,10,10,7,10,7,7,6,6', q100.join(','))
  check('🔴 D100 — 13바퀴 전부 몫 ≤ 틱(가장 빡빡한 11:20 · 12:20 · 17:20 이 12틱에 10·10·7편) · 100칸',
    q100.every((q, i) => q <= (windows[i]!.end - windows[i]!.start) / HEARTBEAT_INTERVAL_MINUTES)
    && (() => { const d = cycleSlots(100); return d.ok && d.minutes.length === 100 })(), labels(100).slice(0, 120))
  // 🔴 (a)(d) 바퀴마다 몫만큼 · 그 바퀴 창 안 · k 번째 자리 = 창 시작 + 5분 × k · 같은 분 없음 · 오름차순
  for (const n of [20, 30, 50, 100]) {
    const d = cycleSlots(n)
    const mins = d.ok ? d.minutes : []
    const q = cycleQuotas(n)
    const front = windows.every((w, i) => {
      const own = mins.filter((m) => inWindow(m, w))
      return own.length === q[i] && own.every((m, k) => m === w.start + HEARTBEAT_INTERVAL_MINUTES * k)
    })
    check(`🔴 ${n}편 — 13바퀴 전부 담김 · 바퀴별 자리 = 창 시작 + 5분 × k(k < 몫) · 같은 분 없음 · 오름차순`,
      d.ok && front && new Set(mins).size === n && mins.every((m, i) => i === 0 || m > mins[i - 1]!))
  }
  {
    // D30 시간대 몫(창 기준) — 새벽 3 · 아침 8 · 점심 6 · 오후 7 · 저녁 6
    const d = cycleSlots(30)
    const mins = d.ok ? d.minutes : []
    const band = (b: string): number => CYCLES.reduce((s, c, i) =>
      s + (c.band === b ? mins.filter((m) => inWindow(m, windows[i]!)).length : 0), 0)
    check('D30 시간대 — 새벽 3 · 아침 8 · 점심 6 · 오후 7 · 저녁 6', ['dawn', 'morning', 'noon', 'afternoon', 'evening'].map(band).join(',') === '3,8,6,7,6')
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
    check('🔴 담기는 목표 = 1~122 전부(빈틈 없음) · 자리가 전부 그날 안 · 하루 합 = 목표',
      okTargets.length === 122 && okTargets.at(-1) === 122 && bad.length === 0, `${okTargets.length}개 · 끝 ${okTargets.at(-1)} · 어긋남 ${bad.join(',')}`)
  }
  const d123 = cycleSlots(123)
  check('🔴 123편 — 11:20 바퀴 몫 13편 > 12틱이라 담지 못한다(한 틱 한 건 · 늦은 자리로 메우지 않는다)',
    !d123.ok && d123.problems.length === 1 && d123.problems[0]!.startsWith('11:20 바퀴'), d123.ok ? '' : d123.problems.join(' / '))
  // 🔴 자정 감기 — 지금 비중에서는 마지막 바퀴 몫이 16 이하라 닿지 않는다. 바퀴 몫이 원천 분포로 바뀌면 닿는다(시간대 설계 B)
  {
    const q = (last: number): number[] => CYCLES.map((_, i) => (i === CYCLES.length - 1 ? last : 0))
    const w20 = placeCycleSlots(q(20))
    const m20 = w20.ok ? w20.minutes : []
    check('🔴 마지막 바퀴 몫 20 → 22:40~23:55 16자리 + 00:00 · 00:05 · 00:10 · 00:15 4자리(그 달력일 앞자리로 감는다)',
      m20.length === 20 && m20.slice(0, 4).join(',') === '0,5,10,15' && m20[4] === 22 * 60 + 40 && m20.at(-1) === 23 * 60 + 55
      && m20.every((m) => m >= 0 && m < 1440), m20.join(','))
    check('마지막 바퀴 몫 32(창 22:40~01:15 전부) → 담긴다 · 33 → 담지 못한다',
      placeCycleSlots(q(32)).ok && !placeCycleSlots(q(33)).ok)
  }
  check('0 · 소수 · 음수 목표 → 만들지 않는다', [0, 2.5, -1].every((n) => !cycleSlots(n).ok))
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail\n`)
process.exit(fail === 0 ? 0 : 1)
