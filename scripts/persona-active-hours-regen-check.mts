#!/usr/bin/env tsx
/**
 * Persona activeHours 재생성 — 순수 함수 검사(🔴 DB 0 · 파일 write 0 · 네트워크 0)
 *
 *   npx tsx scripts/persona-active-hours-regen-check.mts
 *
 * 무엇을 잠그나
 *   ① 가중치 24칸 · 합 100 · 가중 추첨 경계
 *   ② 식 — 결정적(같은 코드 같은 값) · 모든 코드가 `validateRhythm` 통과 · 자정 넘김은 나눈다 · 겹치면 합친다
 *   ③ 계획 — 실회원 · 읽을 수 없는 행은 건너뜀 · activeHours 만 바꾸고 다른 키는 그대로
 *   ④ 백업 · 되돌림 계획 — 모양이 틀리면 되돌리지 않는다 · DB 에 없는 코드는 문제
 *   ⑤ 측정 둘(새벽 시작 비율 · 24칸 최솟값) — 🔴 출력만 한다. 이 검사는 그 수로 PASS/FAIL 을 가르지 않는다
 */
import { personaCodeOf } from '../src/lib/persona-code'
import {
  BACKUP_VERSION, SOURCE_POST_HOUR_WEIGHTS, backupOf, drawActiveHours, measureLines, mergeIntervals, parseBackup,
  planRegen, planRestore, weightedHourOf,
} from './persona-active-hours-regen.mjs'
import { activeHoursOf, measureActiveHours, validateRhythm } from './persona-voice-profile.mjs'

let failures = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures += 1
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
}

// ① 가중치
{
  const total = SOURCE_POST_HOUR_WEIGHTS.reduce((a, b) => a + b, 0)
  check('① 가중치 24칸 · 모두 > 0 · 합 100', SOURCE_POST_HOUR_WEIGHTS.length === 24 && SOURCE_POST_HOUR_WEIGHTS.every((w) => w > 0) && Math.abs(total - 100) < 1e-9, String(total))
  check('① 새벽 01~05 칸 몫 합 4.6%(원천 실측 묶음)', Math.abs(SOURCE_POST_HOUR_WEIGHTS.slice(1, 6).reduce((a, b) => a + b, 0) - 4.6) < 1e-9)
  check('① 가중 추첨 경계 — u=0 → 00시 · u=0.02999 → 00시 · u=0.0301 → 01시 · u→1 → 23시',
    weightedHourOf(0) === 0 && weightedHourOf(0.02999) === 0 && weightedHourOf(0.0301) === 1 && weightedHourOf(0.999999) === 23)
}

// ② 식
{
  const codes = Array.from({ length: 999 }, (_, i) => personaCodeOf(i + 1))
  const all = codes.map((c) => drawActiveHours(c))
  check('② 결정적 — 같은 코드는 언제 불러도 같은 값', codes.every((c, i) => JSON.stringify(drawActiveHours(c)) === JSON.stringify(all[i])))
  const invalid = codes.filter((c, i) => validateRhythm({ activeHours: all[i]!, weekdayBias: 0.5, burstiness: 0.3 }) !== null)
  check('② P01~P999 전부 `validateRhythm` 통과(0~24 · 시작<끝 · 겹침 0)', invalid.length === 0, invalid.slice(0, 5).join(','))
  const hoursOf = (h: [number, number][]) => h.reduce((a, [s, e]) => a + (e - s), 0)
  const tot = all.map(hoursOf)
  check('② 하루 활동 시간 2~9h(구간 2~3개 × 2~3h · 합치면 줄어든다)', tot.every((t) => t >= 2 && t <= 9), `${Math.min(...tot)}~${Math.max(...tot)}`)
  check('② 겹치거나 맞닿으면 합친다', JSON.stringify(mergeIntervals([[1, 3], [2, 5]])) === '[[1,5]]'
    && JSON.stringify(mergeIntervals([[10, 12], [12, 14], [20, 22]])) === '[[10,14],[20,22]]'
    && JSON.stringify(mergeIntervals([[21, 24], [0, 1], [22, 23]])) === '[[0,1],[21,24]]')
  const wrapped = codes.map((c, i) => [c, all[i]!] as const).find(([, h]) => h.some(([s]) => s === 0) && h.some(([, e]) => e === 24))
  check('② 자정을 넘는 구간은 [시작, 24) + [0, 끝) 로 나뉜다(그런 코드가 실제로 있다)', wrapped !== undefined, wrapped === undefined ? '' : `${wrapped[0]} ${JSON.stringify(wrapped[1])}`)
  // 🔴 같은 값을 버리고 다시 뽑는 장치가 없다 — 「새벽 넘으면 씨앗 다시」는 지웠다(측정만)
  const src = (await import('node:fs')).readFileSync(new URL('./persona-active-hours-regen.mts', import.meta.url), 'utf-8')
  check('② 🔴 기각 표본추출 0 — 측정값으로 다시 뽑는 길이 없다(씨앗에 회차·재시도 꼬리 0)',
    !/unitOf\('active-hours'[^)]*(retry|attempt|reseed)/.test(src) && !/while\s*\(/.test(src))
}

// ③ 계획
{
  const rhythm = (h: [number, number][], extra: Record<string, unknown> = {}) => ({ activeHours: h, weekdayBias: 0.4, burstiness: 0.6, ...extra })
  const plan = planRegen([
    { code: 'P01', activityRhythm: rhythm([[10, 13], [21, 23]], { note: 'keep' }), realMember: false, lifeStage: 'a' },
    { code: 'P02', activityRhythm: rhythm([[10, 13]]), realMember: true, lifeStage: 'b' },
    { code: 'P03', activityRhythm: null, realMember: false, lifeStage: 'c' },
    { code: 'P04', activityRhythm: { activeHours: 'x' }, realMember: false, lifeStage: 'd' },
  ])
  const p1 = plan.apply.find((a) => a.code === 'P01')
  check('③ 쓸 행은 읽을 수 있는 비실회원 행만 — 실회원 · null · 깨짐은 건너뜀(값을 지어내지 않는다)',
    plan.apply.length === 1 && plan.skipped.map((s) => s.code).join(',') === 'P02,P03,P04' && plan.issues.length === 0, JSON.stringify(plan.skipped))
  check('③ activeHours 만 바뀌고 weekdayBias · burstiness · 다른 키는 그대로',
    p1 !== undefined && p1.after.weekdayBias === 0.4 && p1.after.burstiness === 0.6 && p1.after.note === 'keep'
    && JSON.stringify(p1.after.activeHours) === JSON.stringify(drawActiveHours('P01')) && JSON.stringify(p1.before.activeHours) === '[[10,13],[21,23]]')
  check('③ 새 값은 소비처 판독(`activeHoursOf`)으로 그대로 읽힌다', p1 !== undefined && JSON.stringify(activeHoursOf(p1.after)) === JSON.stringify(p1.activeHours))
}

// ④ 백업 · 되돌림
{
  const plan = planRegen([
    { code: 'P01', activityRhythm: { activeHours: [[10, 13]], weekdayBias: 0.5, burstiness: 0.3 }, realMember: false, lifeStage: null },
    { code: 'P05', activityRhythm: { activeHours: [[9, 12]], weekdayBias: 0.5, burstiness: 0.3 }, realMember: false, lifeStage: null },
  ])
  const b = backupOf(plan, new Date('2026-12-16T14:30:00Z'))
  const parsed = parseBackup(JSON.parse(JSON.stringify(b)))
  check('④ 백업 왕복 — 판 · KST 날짜 · 행이 그대로', parsed !== null && parsed.v === BACKUP_VERSION && parsed.kstDate === '2026-12-16' && parsed.rows.length === 2
    && JSON.stringify(parsed.rows[0]!.activityRhythm) === JSON.stringify({ activeHours: [[10, 13]], weekdayBias: 0.5, burstiness: 0.3 }))
  check('④ 모양이 틀린 백업은 되돌리지 않는다(판 · rows · 중복 코드)',
    parseBackup({ ...b, v: 'x' }) === null && parseBackup({ ...b, rows: 'x' }) === null && parseBackup({ ...b, rows: [...b.rows, b.rows[0]] }) === null && parseBackup(null) === null)
  const r = planRestore(new Set(['P01']), b)
  check('④ 되돌림 계획 — DB 에 없는 코드는 문제(부르는 쪽이 아무것도 쓰지 않는다)', r.apply.length === 1 && r.issues.length === 1 && r.issues[0]!.code === 'P05')
}

// ⑤ 측정 — 🔴 출력만. 판정은 측정 함수가 정의대로 세는지만 본다
{
  const m = measureActiveHours([[[1, 3]], [[0, 2], [22, 24]], [[10, 13]]])
  check('⑤ 측정 정의 — 새벽 시작은 시작 01~04 만(00 시작 · 23 시작은 아니다) · 24칸 [시작, 끝)',
    m.dawnStartCount === 1 && m.perHour[0] === 1 && m.perHour[1] === 2 && m.perHour[2] === 1 && m.perHour[3] === 0 && m.perHour[23] === 1 && m.minCount === 0)
  const list = Array.from({ length: 209 }, (_, i) => drawActiveHours(personaCodeOf(i + 1)))
  for (const l of measureLines('측정(출력만 · 막지 않음) P01~P209', list)) lines.push(l)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — ${lines.filter((l) => /^[✅❌]/.test(l)).length}개 검사 · DB 0 · write 0`)
process.exit(failures === 0 ? 0 : 1)
