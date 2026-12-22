#!/usr/bin/env tsx
/**
 * 🔴 **24시간 공개(2026-11-23 · 11-19 승인 묶음 C) — 변이 시험**
 *
 *   npx tsx scripts/day-window-mutation.mts
 *
 *   하루 전체 발행 창 · 바퀴 비중 자리(`cycleSlots`) · 자정 넘는 댓글 회차 · 발행도 그날 결정 전에는 전날 결정으로 ·
 *   창 안에 고르게(01:00 바퀴 끝 자름) · 14바퀴(23:50 바퀴) · 산출 weight · 바퀴 순번 감기 · 결정 기준 02:50 · 감사 24시간(결정 전 새벽 자리의 감사 재시도) · 자정 넘는 첫 댓글 예산 — 고친 줄을 하나씩 되돌리거나 바꾸면
 *   그 계약을 재는 검사가 반드시 FAIL 해야 한다.
 *   한 변이라도 살아남으면 exit 1.
 *
 * 🔴 worktree 를 고치지 않는다. `src` · `scripts` 를 OS 임시 디렉터리에 복사하고 나머지는 symlink 로 잇는다.
 * 🔴 변이 지점은 정확히 한 곳이어야 한다 — 0 · 2 이상이면 멈춘다(지점이 사라진 죽은 변이를 통과로 세지 않는다).
 * 🔴 먼저 변이 없는 사본에서 쓰는 검사가 전부 PASS 하는지 본다 — 기준선이 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CYCLE = 'src/lib/cycle-schedule.ts'
const CATCHUP = 'src/lib/publish-slot-catchup.ts'
const GENERIC = 'src/lib/stage-ladder-generic.ts'
const STORE = 'src/lib/stage-decision-store.ts'
const EXEC = 'scripts/stage-consume-exec.mts'
const AUDIT = 'scripts/lib/auto-ready-audit-template.ts'
const BOOTSTRAP = 'src/lib/persona-comment-bootstrap-source.ts'
const COLLECT = 'src/lib/collect-sources.ts'

/** 검사 실행 인자 — npm 스크립트와 같은 tsconfig 로 돈다 */
const CHECKS = {
  cycle: ['tsx', 'scripts/cycle-schedule-check.mts'],
  scheduler: ['tsx', '--tsconfig', 'tsconfig.ops.json', 'scripts/stage-scheduler-check.mts'],
  ladder: ['tsx', 'scripts/stage-ladder-check.mts'],
  catchup: ['tsx', 'scripts/publish-slot-catchup-check.mts'],
  loop: ['tsx', 'scripts/ops-loop-check.mts'],
  audit: ['tsx', 'scripts/auto-ready-audit-check.mts'],
  supplyCycle: ['tsx', 'scripts/supply-cycle-check.mts'],
  engine: ['tsx', 'scripts/persona-comment-engine-check.mts'],
  collect: ['tsx', 'scripts/collect-sources-check.mts'],
} as const
type CheckName = keyof typeof CHECKS

type Mutation = { name: string; file: string; from: string; to: string; caughtBy: CheckName }
const M = (name: string, file: string, from: string, to: string, caughtBy: CheckName): Mutation => ({ name, file, from, to, caughtBy })
const MUTATIONS: Mutation[] = [
  // ① 바퀴 비중 자리 — 창 안에 고르게 한 틱 한 건(2026-12-17 리듬 3판 §S1) · 01:00 바퀴 끝 자름 · 5분 격자(판정 4) · 창 시작 · 몫 > 틱
  M('자리를 옛 「창 앞에서부터」(창 시작 + 틱 × k · 12-07 판정 3) 식으로 되돌린다', CYCLE,
    'const m = w.start + HEARTBEAT_INTERVAL_MINUTES * Math.floor((2 * k + 1) * ticks / (2 * q))',
    'const m = w.start + HEARTBEAT_INTERVAL_MINUTES * k', 'cycle'),
  M('01:00 바퀴 끝 자름을 뺀다(몫 10편의 마지막 자리 04:10 — 감사 재시도가 결정 뒤)', CYCLE,
    'const end = holdsDecision ? Math.min(w.end, STAGE_DECISION_BASE_MINUTE - 45 + HEARTBEAT_INTERVAL_MINUTES) : w.end',
    'const end = w.end', 'supplyCycle'),
  M('01:00 바퀴 자른 끝을 한 틱 늦춘다(−40 · 몫 10편의 마지막 02:10 자리 → 재시도 03:10)', CYCLE,
    'STAGE_DECISION_BASE_MINUTE - 45 + HEARTBEAT_INTERVAL_MINUTES', 'STAGE_DECISION_BASE_MINUTE - 40 + HEARTBEAT_INTERVAL_MINUTES', 'supplyCycle'),
  M('자정 넘는 자리를 그 달력일 앞자리로 감지 않는다(00:xx 자리가 어느 날에도 도래하지 않는다)', CYCLE,
    'minutes.push(m >= DAY_MINUTES ? m - DAY_MINUTES : m)', 'minutes.push(m)', 'cycle'),
  M('격자를 10분으로 되돌린다(D100 몫이 네 바퀴에서 넘친다)', CYCLE,
    'export const HEARTBEAT_INTERVAL_MINUTES = 5', 'export const HEARTBEAT_INTERVAL_MINUTES = 10', 'cycle'),
  M('한 틱에 두 건을 낸다(같은 분 두 편)', CATCHUP, 'export const PER_RUN_MAX = 1', 'export const PER_RUN_MAX = 2', 'catchup'),
  M('바퀴 공개 창이 공급 회차 뒤 첫 틱이 아니라 공급 분에서 시작한다', CYCLE,
    '(CYCLES[j]!.minute + SUPPLY_AFTER_COLLECT_MINUTES + HEARTBEAT_INTERVAL_MINUTES)', '(CYCLES[j]!.minute + SUPPLY_AFTER_COLLECT_MINUTES)', 'cycle'),
  M('몫이 틱보다 큰 바퀴를 막지 않는다(120편이 담긴 척한다)', CYCLE, '    if (q > ticks) {', '    if (false) {', 'cycle'),
  // ①-2 23:50 바퀴 · 산출 weight · 순번 감기(2026-12-07 Fable 판정 3 조건 7)
  M('23:50 행을 지운다(13바퀴로 돌아간다)', CYCLE, '  { minute: at(23, 50), weight: 187 },\n', '', 'cycle'),
  //   (2026-12-17 리듬 3판 §S1) 새 weight 로 합치면(82 + 187 = 269) d100 01:00 몫이 10 — 자른 끝 10틱에 담겨 `supplyCycle` 관계로는
  //   빨개지지 않는다. 산출 weight 문자열 · D100 몫 손계산을 재는 `cycle` 이 잡는다.
  M('23:50 행 몫을 01:00 에 합친다(옛 재료 구간 22:20 → 01:00 · weight 82 + 187)', CYCLE,
    '  { minute: at(1, 0), weight: 82 },', '  { minute: at(1, 0), weight: 269 },', 'cycle'),
  M('weight 를 옛 손값(하루 30편 비율 · 23:50 은 2)으로 되돌린다', CYCLE,
    '  { minute: at(1, 0), weight: 82 },\n  { minute: at(4, 0), weight: 70 },\n  { minute: at(6, 30), weight: 51 },\n  { minute: at(8, 20), weight: 100 },\n  { minute: at(10, 0), weight: 250 },\n  { minute: at(11, 20), weight: 227 },\n  { minute: at(12, 20), weight: 146 },\n  { minute: at(13, 20), weight: 147 },\n  { minute: at(15, 20), weight: 320 },\n  { minute: at(17, 20), weight: 297 },\n  { minute: at(18, 20), weight: 129 },\n  { minute: at(20, 20), weight: 211 },\n  { minute: at(22, 20), weight: 243 },\n  { minute: at(23, 50), weight: 187 },\n',
    '  { minute: at(1, 0), weight: 2 },\n  { minute: at(4, 0), weight: 1 },\n  { minute: at(6, 30), weight: 2 },\n  { minute: at(8, 20), weight: 3 },\n  { minute: at(10, 0), weight: 3 },\n  { minute: at(11, 20), weight: 3 },\n  { minute: at(12, 20), weight: 3 },\n  { minute: at(13, 20), weight: 2 },\n  { minute: at(15, 20), weight: 3 },\n  { minute: at(17, 20), weight: 2 },\n  { minute: at(18, 20), weight: 2 },\n  { minute: at(20, 20), weight: 2 },\n  { minute: at(22, 20), weight: 2 },\n  { minute: at(23, 50), weight: 2 },\n', 'cycle'),
  M('바퀴 순번을 감지 않는다(01:00 전을 옛 주석대로 22:20 바퀴로 본다)', CYCLE,
    'return minuteOfDay < CYCLES[0]!.minute ? CYCLES.length - 1 : idx', 'return minuteOfDay < CYCLES[0]!.minute ? CYCLES.length - 2 : idx', 'cycle'),
  M('읽는 수가 01:20 전 자리를 23:50 바퀴에 감지 않는다(23:50 바퀴 읽는 수 0)', COLLECT,
    '    const at = m < first ? m + DAY_MINUTES : m\n', '    const at = m\n', 'collect'),
  // 하루 전체 창 · 자정 넘는 댓글 회차(R1)
  M('발행 창을 옛 08:00 시작으로 되돌린다', CATCHUP,
    'export const PUBLISH_WINDOW_START_MINUTE = 0', 'export const PUBLISH_WINDOW_START_MINUTE = 8 * 60', 'scheduler'),
  M('댓글 덮개가 자정 넘는 회차를 세지 않는다(23:30 자리 시도 1회)', GENERIC,
    '    .flatMap((c) => [c, c + DAY_MINUTES])\n', '', 'scheduler'),
  // ② 발행도 그날 결정 전에는 전날 결정으로
  M('발행은 그날 결정만 따른다(전날 결정을 잇지 않는다)', STORE,
    '  if (!head.ok) return head\n', "  if (by === 'publish') return { ok: false, reason: '발행은 그날 결정만 따른다' }\n  if (!head.ok) return head\n", 'ladder'),
  M('브레이크 날에는 발행도 잇지 않는다', STORE,
    "  if (by === 'comment' && head.braked) {", "  if ((by === 'comment' || by === 'publish') && head.braked) {", 'ladder'),
  M('발행 consumer 가 이어 가기 갈래를 건너뛴다', EXEC,
    "    if (!outcome.ok && outcome.code === 'NO_DECISION' && prisma !== null) {",
    "    if (BY !== 'publish' && !outcome.ok && outcome.code === 'NO_DECISION' && prisma !== null) {", 'ladder'),
  // ④ 결정 기준 02:50(2026-12-07 Fable 판정 3 · 옛 02:20 · 그 전 01:50)
  M('결정 기준을 옛 07:00 으로 되돌린다', CYCLE,
    'export const STAGE_DECISION_BASE_MINUTE = at(2, 50)', 'export const STAGE_DECISION_BASE_MINUTE = at(7, 0)', 'loop'),
  // ③ 감사 24시간 · R5 결정 기준은 결정 전 새벽 자리의 감사 재시도 뒤
  M('감사 예약을 옛 08:10 시작으로 되돌린다', AUDIT,
    'for (let m = AUDIT_PHASE_MINUTE; m < DAY_MINUTES; m += AUDIT_INTERVAL_MINUTES) {',
    'for (let m = 8 * 60 + AUDIT_PHASE_MINUTE; m < DAY_MINUTES; m += AUDIT_INTERVAL_MINUTES) {', 'audit'),
  M('감사 계약이 자정 넘는 빈 시간을 보지 않는다', AUDIT,
    '  const gaps = mins.map((m, i) => ({ from: m, gap: (i + 1 < mins.length ? mins[i + 1]! : mins[0]! + DAY_MINUTES) - m }))',
    '  const gaps = mins.slice(0, -1).map((m, i) => ({ from: m, gap: mins[i + 1]! - m }))', 'audit'),
  //   (2026-12-17 3판) 지금 표의 결정 전 마지막 자리는 d100 02:00 이라 위상 :20 이면 그 재시도가 02:50 + 한 틱 — 실제 몫으로도 잡힌다.
  //   옛 표(마지막 01:35)에서는 10편 여유(마지막 02:05)만 이 변이를 잡았다.
  //   관계를 묶는 것은 01:00 몫 10편 여유(마지막 02:05)다 — 위상 :20 이면 그 재시도가 02:50 이라 한 틱이 넘친다.
  M('감사 위상을 :20 · :50 으로 늦춘다(01:00 몫 10편의 마지막 02:05 자리 재시도가 02:50 — 한 틱이 결정 뒤)', AUDIT,
    'export const AUDIT_PHASE_MINUTE = 10', 'export const AUDIT_PHASE_MINUTE = 20', 'supplyCycle'),
  M('결정 기준을 01:00 몫 10편의 감사 재시도 전(02:40)으로 당긴다', CYCLE,
    'export const STAGE_DECISION_BASE_MINUTE = at(2, 50)', 'export const STAGE_DECISION_BASE_MINUTE = at(2, 40)', 'supplyCycle'),
  M('결정 기준을 02:20 으로 되돌린다(01:00 몫 10편 여유가 없다)', CYCLE,
    'export const STAGE_DECISION_BASE_MINUTE = at(2, 50)', 'export const STAGE_DECISION_BASE_MINUTE = at(2, 20)', 'supplyCycle'),
  M('결정 기준을 옛 01:50 으로 되돌린다(자른 끝이 01:00 바퀴 창 시작 앞이라 새벽 자리를 만들지 못한다)', CYCLE,
    'export const STAGE_DECISION_BASE_MINUTE = at(2, 50)', 'export const STAGE_DECISION_BASE_MINUTE = at(1, 50)', 'supplyCycle'),
  // ⑤ 자정 근처 첫 댓글 — 예산 하한 = min(KST 자정, 지금 − 60분)
  M('첫 댓글 예산 하한을 KST 자정으로 되돌린다(23:55 글이 00:05 회차 예산에서 빠진다)', BOOTSTRAP,
    "      where: { status: 'PUBLISHED', createdAt: { gte: from, lte: now } },",
    "      where: { status: 'PUBLISHED', createdAt: { gte: dayStart, lte: now } },", 'engine'),
]

const dir = mkdtempSync(join(tmpdir(), 'day-window-mut-'))
const run = (c: CheckName): { ok: boolean; tail: string } => {
  const r = spawnSync('npx', [...CHECKS[c]], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  return { ok: r.status === 0, tail: out.trim().split('\n').slice(-1)[0] ?? '' }
}
let survived = 0
try {
  for (const e of readdirSync(root)) {
    if (e === 'src' || e === 'scripts' || e === '.git' || e === '.next') continue
    symlinkSync(join(root, e), join(dir, e))
  }
  cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
  cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true })

  console.log('\n══ 24시간 공개 변이 시험 (worktree 변경 0) ══')
  for (const c of new Set(MUTATIONS.map((m) => m.caughtBy))) {
    const base = run(c)
    console.log(`  ${base.ok ? '✅' : '🔴'} 변이 없는 사본 — ${c} ${base.ok ? 'PASS' : 'FAIL'} (${base.tail})`)
    if (!base.ok) throw new Error(`하네스 기준선 ${c} 가 FAIL 이다 — 변이 시험이 아무것도 증명하지 않는다`)
  }
  for (const m of MUTATIONS) {
    const path = join(dir, m.file)
    const orig = readFileSync(path, 'utf-8')
    const n = orig.split(m.from).length - 1
    if (n !== 1) throw new Error(`변이 대상이 정확히 한 곳이 아니다(${n}) — ${m.name}`)
    writeFileSync(path, orig.replace(m.from, m.to))
    try {
      const r = run(m.caughtBy)
      if (r.ok) { survived += 1; console.log(`  🔴 살아남음 ${m.name} (${m.caughtBy})`) } else console.log(`  ✅ 잡힘 ${m.name} (${m.caughtBy})`)
    } finally {
      writeFileSync(path, orig)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${survived === 0 ? '✅' : '🔴'} 변이 ${MUTATIONS.length - survived}/${MUTATIONS.length} 잡힘`)
process.exit(survived === 0 ? 0 : 1)
