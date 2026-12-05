#!/usr/bin/env tsx
/**
 * 예약 글 아침 보고 — 셈 · 한 줄 · 읽기 전용 경계 (DB 없음)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-status-check.mts
 *
 * DB 에서 실제로 읽는 쪽은 operator-schedule-db-check ⑦ 이 본다.
 */
import { readFileSync } from 'node:fs'

import type { PlannedLine } from '../src/lib/operator-schedule'
import {
  STATUS_DETAIL_MAX, formatScheduleStatus, summarizeSchedules, type ScheduleStatusRow,
} from './lib/operator-schedule-status.mjs'

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — 실제 ${JSON.stringify(actual)} · 기대 ${JSON.stringify(want)}`}`)
}

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = new Date('2026-12-05T22:47:00.000Z') // KST 12-06 07:47
const at = (ms: number): Date => new Date(NOW.getTime() + ms)
const line = (skipped: string | null, commentId: string | null = null): PlannedLine => ({
  body: '저도 그래요 반가워요', replyTo: null, byAuthor: false,
  personaId: 'p', pvCode: 'PV001', userId: 'u', nickname: '닉', at: at(-HOUR).toISOString(), commentId, skipped,
})
const row = (id: string, o: Partial<ScheduleStatusRow>): ScheduleStatusRow => ({
  id, status: 'SCHEDULED', publishAt: at(2 * HOUR), nextStepAt: at(2 * HOUR), postId: null,
  script: [line(null)], error: null, updatedAt: at(-HOUR), ...o,
})

console.log('\n── ① 셈')
const rows: ScheduleStatusRow[] = [
  row('s-soon', {}),
  row('s-due', { publishAt: at(-MIN), nextStepAt: at(-MIN) }),
  row('s-far', { publishAt: at(30 * HOUR), nextStepAt: at(30 * HOUR) }),
  row('s-edge', { publishAt: at(24 * HOUR), nextStepAt: at(24 * HOUR) }),
  row('s-late', { postId: 'post-1', publishAt: at(-2 * HOUR), nextStepAt: at(-11 * MIN), updatedAt: at(-30 * HOUR) }),
  row('s-ontime', { postId: 'post-2', publishAt: at(-2 * HOUR), nextStepAt: at(-10 * MIN) }),
  row('d-new', { status: 'DONE', nextStepAt: null, postId: 'post-3', script: [line(null, 'c1'), line('S2 줄 재검사: 정지'), line('PARENT_SKIPPED')] }),
  row('d-old', { status: 'DONE', nextStepAt: null, postId: 'post-4', updatedAt: at(-25 * HOUR), script: [line('S2 줄 재검사: 정지')] }),
  row('f-new', { status: 'FAILED', nextStepAt: null, error: 'STEP_STALE: 글 · 때가 지난 지 60분이 넘었습니다.', updatedAt: at(-2 * HOUR) }),
  row('f-old', { status: 'FAILED', nextStepAt: null, error: '옛 실패', updatedAt: at(-25 * HOUR) }),
  row('c-new', { status: 'CANCELLED', nextStepAt: null, updatedAt: at(-3 * HOUR) }),
  row('bad', { status: 'DONE', nextStepAt: null, script: { not: 'array' } }),
]
const s = summarizeSchedules(rows, NOW)
expect('예정 = SCHEDULED 전부(지난 24시간 밖에 손댄 행 포함)', s.scheduled, 6)
expect('다음 24시간 글 = 글 전 · 지금 뒤 24시간 안(경계 포함) · 때 지난 글 · 30시간 뒤 · 글 나간 행 제외', s.postsNext24h, 2)
expect('🔴 밀림 = 다음 걸음 때가 10분 넘게 지남(10분 정각은 아님)', s.late, 1)
expect('지난 24시간 완료 · 실패 · 취소 — 25시간 전 행은 셈 밖', [s.done, s.failed, s.cancelled], [2, 1, 1])
expect('건너뜀 = 지난 24시간 행의 skipped 줄(PARENT_SKIPPED 포함)', s.skippedLines, 2)
expect('🔴 대본을 못 읽은 행은 따로 센다(조용히 0 이 되지 않게)', s.unreadable, 1)
expect('실패 세부 = 지난 24시간 FAILED 행과 이유', s.failures, [{ id: 'f-new', error: 'STEP_STALE: 글 · 때가 지난 지 60분이 넘었습니다.' }])
expect('건너뜀 세부 = 행 · 줄 번호 · 이유', s.skips, [{ id: 'd-new', line: 1, reason: 'S2 줄 재검사: 정지' }, { id: 'd-new', line: 2, reason: 'PARENT_SKIPPED' }])

console.log('\n── ② 한 줄')
const out = formatScheduleStatus(s)
expect('첫 줄 = 아침 보고 한 줄', out[0],
  '예약 글 · 예정 6(다음 24시간 글 2) · 밀림 1 · 지난 24시간 완료 2 · 실패 1 · 건너뜀 2줄 · 취소 1 · 대본 못 읽음 1')
expect('그 아래 실패 · 건너뜀 하나씩', out.slice(1), [
  '  실패 f-new · STEP_STALE: 글 · 때가 지난 지 60분이 넘었습니다.',
  '  건너뜀 d-new #1 · S2 줄 재검사: 정지',
  '  건너뜀 d-new #2 · PARENT_SKIPPED',
])
const empty = formatScheduleStatus(summarizeSchedules([], NOW))
expect('빈 표 → 숫자 0 한 줄 · 못 읽음 칸 없음', empty, ['예약 글 · 예정 0(다음 24시간 글 0) · 밀림 0 · 지난 24시간 완료 0 · 실패 0 · 건너뜀 0줄 · 취소 0'])
const many = summarizeSchedules(Array.from({ length: STATUS_DETAIL_MAX + 2 }, (_, i) => row(`f${i}`, { status: 'FAILED', nextStepAt: null, error: 'x'.repeat(100) })), NOW)
const manyOut = formatScheduleStatus(many)
expect('세부는 최대 10줄 + 「외 n건」 · 이유는 80자에서 자름', [manyOut.length, manyOut[manyOut.length - 1], manyOut[1]], [1 + STATUS_DETAIL_MAX + 1, '  실패 외 2건', `  실패 f0 · ${'x'.repeat(80)}…`])

console.log('\n── ③ 읽기 전용 경계')
const lib = readFileSync(new URL('./lib/operator-schedule-status.mts', import.meta.url), 'utf8')
const cli = readFileSync(new URL('./operator-schedule-status.mts', import.meta.url), 'utf8')
const WRITE = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRaw|\$transaction/
expect('🔴 셈 · CLI 에 쓰는 호출 · Raw SQL · 트랜잭션 0', [WRITE.test(lib), WRITE.test(cli)], [false, false])
expect('DB 읽기는 findMany 하나', (lib.match(/\.findMany\(/g) ?? []).length + (cli.match(/\.findMany\(/g) ?? []).length, 1)
expect('쓰는 옵션(--apply · --execute · --write)을 거절', /--apply' \|\| v === '--execute' \|\| v === '--write'/.test(cli) && /process\.exit\(2\)/.test(cli), true)
expect('알림을 보내지 않는다(notify · webhook · fetch 0)', /notify|webhook|fetch\(/i.test(lib + cli), false)
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }
expect('npm run operator:schedule-status 가 이 CLI 를 부른다',
  pkg.scripts['operator:schedule-status'], 'tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-status.mts')

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
