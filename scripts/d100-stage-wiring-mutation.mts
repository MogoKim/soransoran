#!/usr/bin/env tsx
/**
 * D100 단계 배선 변이 시험 (2026-12-07 · FABLE-1207 판정 4 물음 2 예행 기준 5)
 *
 *   npx tsx scripts/d100-stage-wiring-mutation.mts
 *
 * 배선을 한 줄씩 되돌리거나 비튼 코드로 `d100-stage-wiring-check` 를 다시 돌려 **FAIL 로 잡는지** 본다.
 * 첫 변이가 판정문 기준 5 그대로다 — 단계 이름 `d100` → `d1000` 이면 빨강(죽은 문이 아니다).
 * 🔴 작업 트리를 고치지 않는다. `src`·`scripts`를 임시 디렉터리로 복사하고 그 사본만 바꾼다(`node_modules` 는 링크).
 * 🔴 잡았다 = 종료 1 + 검사 줄 `  FAIL `. 로드·문법 실패(FAIL 줄 없음)는 잡은 것이 아니다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 · 변이 자리를 못 찾으면 하네스가 낡은 것이다(FAIL).
 * DB·네트워크·launchctl·provider 0.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

type Mutation = { name: string; file: string; find: string; replace: string; also?: readonly [string, string][] }

const SP = 'src/lib/scale-profile.ts'
const SDC = 'src/lib/stage-decision-contract.ts'
const LANE = 'src/lib/persona-comment-auto-lane.ts'
const GEN = 'src/lib/stage-ladder-generic.ts'

const MUTATIONS: Mutation[] = [
  {
    name: '🔴 기준 5 — 단계 이름 d100 → d1000(목록 · 프로필 칸 둘 다)',
    file: SP,
    find: "'d50', 'd100'] as const",
    replace: "'d50', 'd1000'] as const",
    also: [['  d100: { dailyTarget: 100,', '  d1000: { dailyTarget: 100,']],
  },
  { name: '단계 목록에서 d100 을 뺀다(배선 전으로)', file: SP, find: "'d50', 'd100'] as const", replace: "'d50'] as const" },
  { name: 'd100 자리를 손으로 다른 편수에서 만든다', file: SP, find: 'slots: derivedSlots(100) }', replace: 'slots: derivedSlots(50) }' },
  { name: 'd100 하루 목표를 50 으로', file: SP, find: 'd100: { dailyTarget: 100,', replace: 'd100: { dailyTarget: 50,' },
  { name: 'd100 주 상한이 승인값 7 이 아니다(d50 값 5 로 되돌림)', file: SP, find: '  postsPerWeek: 7,\n', replace: '  postsPerWeek: EXTENDED_CAPS.postsPerWeek,\n' },
  { name: 'd100 간격이 승인값 0 이 아니다(d50 값 1 로 되돌림)', file: SP, find: '  minDaysBetween: 0,\n', replace: '  minDaysBetween: EXTENDED_CAPS.minDaysBetween,\n' },
  { name: '승인값이 d50 칸으로 샌다(d50 도 주 7 · 간격 0)', file: SP, find: "  d50: { dailyTarget: 50, ...EXTENDED_CAPS,", replace: "  d50: { dailyTarget: 50, ...D100_CAPS," },
  { name: 'd20~d50 간격이 바뀐다(d50 동작 변화)', file: SP, find: 'const EXTENDED_CAPS = { postsPerWeek: PROFILES.d10.postsPerWeek,', replace: 'const EXTENDED_CAPS = { postsPerWeek: 6,' },
  { name: '🔴 사다리 천장을 d100 으로(자동 열림)', file: SDC, find: "export const LADDER_TOP_STAGE: RuntimeStage = 'd50'", replace: "export const LADDER_TOP_STAGE: RuntimeStage = 'd100'" },
  { name: '🔴 다음 칸 계산이 천장을 무시한다', file: SDC, find: 'i < 0 || i >= top || i + 1 >= RUNTIME_STAGES.length', replace: 'i < 0 || i + 1 >= RUNTIME_STAGES.length' },
  {
    name: '🔴 저장 검증이 천장 위 준비 칸(d100)을 받는다',
    file: SDC,
    find: 'if (rank(capacity) > Math.max(rank(release), rank(LADDER_TOP_STAGE))) {',
    replace: 'if (false) {',
  },
  { name: '천장 아래도 막는다(d30 → d50 이 안 오름)', file: SDC, find: "export const LADDER_TOP_STAGE: RuntimeStage = 'd50'", replace: "export const LADDER_TOP_STAGE: RuntimeStage = 'd30'" },
  {
    name: '🔴 댓글 한도를 d50 직접 비교로 되돌린다(d100 날 base 로 떨어짐)',
    file: LANE,
    find: '(stage === null ? undefined : COMMENT_STAGE_CAP[stage]) ?? COMMENT_DAILY_USD_CAP.base',
    replace: "stage === 'd50' ? COMMENT_DAILY_USD_CAP.d50 : COMMENT_DAILY_USD_CAP.base",
  },
  { name: '모르는 단계가 가장 낮은 값이 아니다', file: LANE, find: ') ?? COMMENT_DAILY_USD_CAP.base', replace: ') ?? COMMENT_DAILY_USD_CAP.d50' },
  { name: 'd100 칸이 base 아래로', file: LANE, find: '  d100: 1.5,\n', replace: '  d100: 0.5,\n' },
  { name: 'd50 칸 값이 바뀐다(d50 동작 변화)', file: LANE, find: '  d50: 1.5,\n', replace: '  d50: 1.6,\n' },
  {
    name: '빈 자리를 바퀴 문제 대신 「slots 가 비었다」 로 뭉갠다',
    file: GEN,
    find: '  if (profile.slots.length === 0) {\n',
    replace: '  if (false) {\n',
  },
]

const CHECK = 'scripts/d100-stage-wiring-check.mts'
const ROOT = process.cwd()
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const targets = [...new Set(MUTATIONS.map((m) => m.file))]
const WORKTREE_HASH = new Map(targets.map((f) => [f, sha(readFileSync(join(ROOT, f), 'utf-8'))]))

const sandbox = mkdtempSync(join(tmpdir(), 'soran-d100-wiring-mutation-'))
const cleanup = (): void => { rmSync(sandbox, { recursive: true, force: true }) }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { cleanup(); process.exit(130) })

let bad = 0
try {
  for (const dir of ['src', 'scripts']) cpSync(join(ROOT, dir), join(sandbox, dir), { recursive: true })
  for (const f of ['package.json', 'tsconfig.json', 'tsconfig.ops.json']) copyFileSync(join(ROOT, f), join(sandbox, f))
  symlinkSync(resolve(ROOT, 'node_modules'), join(sandbox, 'node_modules'), 'dir')

  const ORIGINAL = new Map(targets.map((f) => [f, readFileSync(join(sandbox, f), 'utf-8')]))
  const restore = (): void => { for (const [f, s] of ORIGINAL) writeFileSync(join(sandbox, f), s) }
  const runCheck = (): { status: number | null; fails: string[] } => {
    const r = spawnSync(process.execPath, [...process.execArgv, join(sandbox, CHECK)], { cwd: sandbox, encoding: 'utf-8', timeout: 300_000 })
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`
    return { status: r.status, fails: text.split('\n').filter((l) => l.startsWith('  FAIL ')).map((l) => l.trim()) }
  }

  const base = runCheck()
  console.log(`${base.status === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base.status})`)
  if (base.status !== 0) bad += 1

  for (const m of MUTATIONS) {
    const src = ORIGINAL.get(m.file)!
    const hits = src.split(m.find).length - 1
    if (hits !== 1) {
      bad += 1
      console.log(`❌ [${m.name}] 변이 자리 ${hits}곳(1곳이어야 한다) — 하네스가 낡았다`)
      continue
    }
    let mutated = src.replace(m.find, m.replace)
    for (const [f, t] of m.also ?? []) {
      if (mutated.split(f).length - 1 !== 1) throw new Error(`[${m.name}] 함께 바꿀 자리 「${f}」 가 1곳이 아니다`)
      mutated = mutated.replace(f, t)
    }
    writeFileSync(join(sandbox, m.file), mutated)
    const r = runCheck()
    restore()
    if ([...ORIGINAL].some(([f, s]) => sha(readFileSync(join(sandbox, f), 'utf-8')) !== sha(s))) throw new Error('사본 원복 실패')
    const killed = r.status !== 0 && r.fails.length > 0
    if (!killed) bad += 1
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? `잡았다 (${r.fails.length}줄 · ${r.fails[0]})` : `🔴 살아남았다(exit ${r.status} · FAIL 줄 ${r.fails.length})`}`)
  }
} finally {
  cleanup()
}

const touched = targets.filter((f) => sha(readFileSync(join(ROOT, f), 'utf-8')) !== WORKTREE_HASH.get(f))
if (touched.length > 0) { bad += 1; console.log(`❌ 작업 트리 파일이 바뀌었다: ${touched.join(', ')}`) }
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개 · 작업 트리 변경 0`)
process.exit(bad === 0 ? 0 : 1)
