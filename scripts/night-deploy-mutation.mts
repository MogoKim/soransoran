#!/usr/bin/env tsx
/**
 * 밤 배포 도구 `deploy:night` — **변이 검사** (2026-12-10) · 🔴 worktree 를 고치지 않는다(임시 디렉터리의 사본만)
 *
 *   npm run check:night-deploy-mutation
 *
 * 막는 장치 하나를 끈 사본에서 `night-deploy-check.mts` 를 다시 돌려 반드시 FAIL 하는지 본다(죽은 게이트 0 · 기억 no-dead-guards).
 * 사본은 검사의 import 사슬 다섯 파일만 복사하고 `node_modules` 는 링크한다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 늘 FAIL 하는 검사로는 변이가 아무것도 증명하지 않는다.
 * 🔴 변이 지점 문자열이 원본에 정확히 한 번 있어야 한다 — 0번이면 죽은 방어라 이 검사가 FAIL 한다(기억 mutation-harness-string-targets).
 * 🔴 사본 검사는 tsconfig 없이 돈다(러너 조건 · 부모의 TSX_TSCONFIG_PATH 를 물려주지 않는다).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILES = {
  lib: 'src/lib/night-deploy.ts',
  run: 'scripts/lib/night-deploy-run.mts',
  check: 'scripts/night-deploy-check.mts',
  cycle: 'src/lib/cycle-schedule.ts',
  launchd: 'scripts/lib/launchd-install.mts',
} as const
type Key = keyof typeof FILES
type Mutation = { name: string; file: Key; from: string; to: string }

const MUTATIONS: Mutation[] = [
  // ── 지시서 6 의 반례 여섯 ──
  { name: '🔴 TARGET ≠ main 끝 — staging HEAD 대조를 끈다', file: 'run',
    from: '  if (head !== target) return { ok: false, why: `staging HEAD', to: '  if (head === null) return { ok: false, why: `staging HEAD' },
  { name: '🔴 선언 PR 누락을 본 척만 한다', file: 'lib',
    from: '  const missing = input.declared.filter((n) => !inRange.has(n))', to: '  const missing: number[] = []' },
  { name: '🔴 갈래 — 선언 없이 바뀐 것을 넘긴다', file: 'lib',
    from: '  const missingDecl = on.filter((b) => !expect.includes(b))', to: '  const missingDecl: Branch[] = []' },
  { name: '🔴 CI 진행 중을 green 으로 읽는다', file: 'lib',
    from: "  if (t.state === 'green') {", to: "  if (t.state === 'green' || t.state === 'pending') {" },
  { name: '🔴 창 밖을 창 안으로 본다', file: 'run',
    from: '    checks.push(inWindow(k.minute)', to: '    checks.push(true' },
  { name: '🔴 12-16 전 apply 를 받는다(날짜 가드를 끈다)', file: 'lib',
    from: '  if (nightDate < FIRST_APPLY_NIGHT_KST) {', to: "  if (nightDate < '2026-01-01') {" },
  // ── 판정 6-c · 환경 불변 · CI 세부 ──
  { name: '🔴 squash 합침(#N)을 못 읽는다(판정 6-c)', file: 'lib',
    from: '  const s = /\\(#([0-9]+)\\)\\s*$/.exec(c.subject)', to: '  const s = null as RegExpExecArray | null' },
  { name: '🔴 취소된 회차를 판정에 넣는다', file: 'lib',
    from: ".filter((r) => r.conclusion !== 'cancelled')", to: '.filter(() => true)' },
  { name: '🔴 FROM 계보를 보지 않는다', file: 'run',
    from: '    else checks.push(isAncestor(p.stageRoot, from, target)', to: '    else checks.push(true' },
  { name: '🔴 셸 DB 주소를 보지 않는다', file: 'run',
    from: '    const vars = d.host.shellDbVars()', to: '    const vars: string[] = []' },
  { name: '🔴 (나) 길에서 tree 같음을 보지 않는다', file: 'lib',
    from: '  if (a !== null && a.sameTree && a.holdsFirstParent && a.runs !== null) {', to: '  if (a !== null && a.runs !== null) {' },
  // ── 틈은 job 종류로(12-14 밤 NOGO) ──
  { name: '🔴 틈 — 따라잡는 job 을 시각 job 과 같이 센다(옛 판 · 5분 발행이면 틈 0)', file: 'run',
    from: '    const into = CATCHUP_TICK_LABELS.includes(bare) ? catchUpSlots : slots', to: '    const into = slots' },
  { name: '🔴 틈 — 따라잡는 job 회차를 보지 않는다', file: 'lib',
    from: '  if (q.catchUpGap !== null && q.catchUpGap.gapSec < QUIET_CATCHUP_GAP_SEC) {', to: '  if (q.catchUpGap !== null && q.catchUpGap.gapSec < 0) {' },
  { name: '🔴 틈 — 시각 job 기준을 따라잡는 job 기준으로 낮춘다', file: 'lib',
    from: '  if (q.gap.gapSec < QUIET_MIN_GAP_SEC) return fail', to: '  if (q.gap.gapSec < QUIET_CATCHUP_GAP_SEC) return fail' },
]

const hashAll = (): string => createHash('sha256')
  .update(Object.values(FILES).map((f) => readFileSync(join(root, f), 'utf-8')).join('\u0000')).digest('hex')
const before = hashAll()
const dir = mkdtempSync(join(tmpdir(), 'night-deploy-mut-'))
for (const f of Object.values(FILES)) { mkdirSync(join(dir, dirname(f)), { recursive: true }); cpSync(join(root, f), join(dir, f)) }
cpSync(join(root, 'package.json'), join(dir, 'package.json'))
symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'TSX_TSCONFIG_PATH'))
const run = (): { code: number; timedOut: boolean } => {
  const r = spawnSync('npx', ['tsx', join(dir, FILES.check)], { cwd: dir, env: childEnv, encoding: 'utf-8', timeout: 180_000 })
  return { code: r.status ?? 99, timedOut: r.error !== undefined || r.signal !== null }
}

let bad = 0
try {
  const b = run()
  console.log(`${b.code === 0 ? '✅' : '❌'} 원본 사본 — 검사 exit ${b.code}`)
  if (b.code !== 0) bad += 1
  for (const m of MUTATIONS) {
    const path = join(dir, FILES[m.file])
    const src = readFileSync(path, 'utf-8')
    const n = src.split(m.from).length - 1
    if (n !== 1) { bad += 1; console.log(`❌ [${m.name}] 변이 지점 ${n}곳 — 정확히 1곳이어야 한다(죽은 방어)`); continue }
    writeFileSync(path, src.replace(m.from, m.to))
    try {
      const r = run()
      if (r.timedOut) { bad += 1; console.log(`❌ [${m.name}] → 검사가 시간 안에 끝나지 않았다(잡았다고 보지 않는다)`) }
      else if (r.code === 0) { bad += 1; console.log(`❌ [${m.name}] → 검사가 통과했다(살아남음)`) }
      else console.log(`✅ [${m.name}] → 검사가 잡았다 (exit ${r.code})`)
    } finally {
      writeFileSync(path, src)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const unchanged = hashAll() === before
if (!unchanged) bad += 1
console.log(`\n${bad === 0 ? '✅ PASS' : '❌ FAIL'} — 변이 ${MUTATIONS.length}개 · worktree 변경 ${unchanged ? 0 : '있음'}`)
if (bad > 0) process.exit(1)
