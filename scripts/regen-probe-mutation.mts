#!/usr/bin/env tsx
/**
 * 🔴 **재생성 실측 변이 하네스**(REDESIGN-1206 §3-F) — 가드 하나를 지운 판마다 `regen-probe-check` 가 FAIL 해야 한다.
 *    살아남는 변이는 죽은 가드다. 지점을 못 찾은 변이(무효)도 실패다 — 겨냥 문자열이 0곳이면 그 가드는 아무도 지키지 않는다.
 *    파일을 제자리에서 바꾸므로 🔴 이 하네스가 도는 동안 같은 worktree 에서 다른 검사를 돌리지 않는다. 끝나면 원본 해시를 복원 · 확인한다.
 *    🔴 검사의 CLI 거부 시험은 `--out` 을 주지 않는다 — 어떤 변이가 실행으로 새도 정본 실측 장부(계정 홈)에 닿지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = { lib: 'scripts/lib/regen-probe.mts', cli: 'scripts/regen-probe.mts' }
const CHECK = 'scripts/regen-probe-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  // ① 장부 자리
  { name: '장부 — 운영 앱 폴더를 품는 자리를 허용', edits: [{ file: F.lib, find: '    if (insideOrSame(app, d)) return', replace: '    if (false) return' }] },
  { name: '장부 — 운영 앱 폴더 안 다른 이름을 허용', edits: [{ file: F.lib, find: '    if (insideOrSame(d, app) && d !== realDirOf(probeLedgerDirFor(home))) {', replace: '    if (false) {' }] },
  { name: '장부 — 겹쳐도 던지지 않는다', edits: [{ file: F.lib, find: '  if (e !== null) throw new Error(`${REGEN_PROBE_LEDGER_BLOCKED}: ${e}`)', replace: '  void e' }] },
  { name: '장부 — 실행이 자리 확인을 건너뛴다', edits: [{ file: F.lib, find: '  assertProbeLedgerDir(i.ledgerDir, i.homes ?? operatingHomes())\n', replace: '' }] },
  { name: '장부 — 정본 자리를 $HOME 에서', edits: [{ file: F.lib, find: '  const home = userInfo().homedir\n  if (typeof home', replace: '  const home = homedir()\n  if (typeof home' }] },
  // ② 예산
  { name: '예산 — 천장을 보지 않는다', edits: [{ file: F.lib, find: '  if (n > REGEN_PROBE_DAILY_CEILING_USD) {', replace: '  if (false) {' }] },
  { name: '예산 — 실행이 예산을 다시 확인하지 않는다', edits: [{ file: F.lib, find: '  if (!budget.ok) throw new Error(`${REGEN_PROBE_LEDGER_BLOCKED}: ${budget.reason}`)', replace: "  if (!budget.ok) return runProbe({ ...i, budgetUsd: REGEN_PROBE_DAILY_CEILING_USD })" }] },
  { name: '예산 — 장부 하루 예산을 인자 대신 천장으로', edits: [{ file: F.lib, find: 'limits: { dailyUsd: budget.usd,', replace: 'limits: { dailyUsd: REGEN_PROBE_DAILY_CEILING_USD,' }] },
  { name: '예산 — 회차 요청 상한을 비운다', edits: [{ file: F.lib, find: 'runRequestCap: i.plan.maxRequests,', replace: 'runRequestCap: null,' }] },
  // ③ 실행 조건
  { name: '실행 — 예산만 있어도 실행', edits: [{ file: F.lib, find: '  if (!wantsExecute) {', replace: '  if (!wantsExecute && budgetRaw === undefined) {' }] },
  { name: '실행 — --execute 만 있으면 계획으로 조용히 바꾼다', edits: [{ file: F.lib, find: "  if (!budget.ok) return { mode: 'refuse', reason: `--execute 를 거부한다 — ${budget.reason}` }", replace: "  if (!budget.ok) return { ...base, mode: 'dry', budgetUsd: null, note: null }" }] },
  { name: '실행 — CLI 가 계획만 갈래를 지운다', edits: [{ file: F.cli, find: "  if (args.mode === 'dry') {", replace: "  if (args.mode !== 'execute' && false) {" }] },
  // ④ 입력 · 결과 파일
  { name: '입력 — 초안 제목 가림 kind 를 뺀다(운영과 다르게 잰다)', edits: [{ file: F.lib, find: "      title: maskSensitive(m.title, 'title'), maskedBody: m.bodyHead,", replace: '      title: maskSensitive(m.title), maskedBody: m.bodyHead,' }] },
  { name: '입력 — 같은 원천 두 번을 받는다', edits: [{ file: F.lib, find: '    if (seen.has(key)) return', replace: '    if (false) return' }] },
  { name: '결과 — 저장소 안 폴더를 허용', edits: [{ file: F.lib, find: '  if (!insideOrSame(d, root)) return null', replace: '  return null' }] },
  { name: '결과 — 0600 을 끈다', edits: [{ file: F.lib, find: "  writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o600 })\n  chmodSync(tmp, 0o600)", replace: "  writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o644 })\n  chmodSync(tmp, 0o644)" }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
/** 🔴 강제 종료 대비 백업 — 앞 실행이 남긴 백업이 있으면 그것으로 먼저 되돌린 뒤 시작한다 */
const BACKUP = join(tmpdir(), `regen-probe-mutation-backup-${createHash('sha256').update(ROOT).digest('hex').slice(0, 12)}`)
if (existsSync(BACKUP)) {
  for (const f of files) {
    const b = join(BACKUP, f.replace(/\//g, '__'))
    if (existsSync(b)) writeFileSync(join(ROOT, f), readFileSync(b, 'utf-8'), 'utf-8')
  }
  console.log(`  ⚠️ 앞 실행이 남긴 백업으로 원본을 되돌렸다 — ${BACKUP}`)
}
mkdirSync(BACKUP, { recursive: true })
for (const f of files) writeFileSync(join(BACKUP, f.replace(/\//g, '__')), readFileSync(join(ROOT, f), 'utf-8'), 'utf-8')
const original = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf-8')]))
const hashes = new Map(files.map((f) => [f, sha(f)]))

// 🔴 기준선 — 원본에서 검사가 통과해야 변이 결과를 믿는다
const baseline = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, CHECK)], { cwd: ROOT, encoding: 'utf-8' })
if (baseline.status !== 0) {
  console.log(`🔴 기준선 실패 — 원본에서 ${CHECK} 가 통과하지 않는다\n${(baseline.stdout ?? '').slice(-800)}`)
  process.exit(1)
}
let caught = 0
let survived = 0
let invalid = 0
try {
  for (const m of MUTATIONS) {
    const next = new Map(original)
    let ok = true
    for (const e of m.edits) {
      const t = next.get(e.file)!
      if (t.split(e.find).length !== 2) { ok = false; break }
      next.set(e.file, t.replace(e.find, e.replace))
    }
    if (!ok) { invalid += 1; console.log(`  ⚠️ 무효 — 지점을 찾지 못했다(0곳 또는 여러 곳): ${m.name}`); continue }
    for (const [f, t] of next) writeFileSync(join(ROOT, f), t, 'utf-8')
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, CHECK)], { cwd: ROOT, encoding: 'utf-8' })
    for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
    if (r.status !== 0) { caught += 1; console.log(`  ✅ 잡음 — ${m.name}`) } else { survived += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
  }
} finally {
  for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
}
const restored = files.every((f) => sha(f) === hashes.get(f))
if (restored) rmSync(BACKUP, { recursive: true, force: true })
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 해시 복원 ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
