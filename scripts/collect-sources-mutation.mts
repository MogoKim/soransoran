#!/usr/bin/env tsx
/**
 * 🔴 **카페 표 · 회원 확인 · 출처 이름 · 공급 계약 2 변이 하네스** (12-02 지시서 07) — 방어 하나를 지운 판마다
 *    그 방어를 지키는 검사가 FAIL 해야 한다. 살아남는 변이는 죽은 방어다. 지점을 못 찾은 변이(무효)도 실패다 —
 *    겨냥 문자열이 0곳이면 그 방어는 아무도 지키지 않는다. 끝나면 원본 해시를 복원 · 확인한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = {
  table: 'src/lib/collect-sources.ts',
  gate: 'src/lib/naver-member-gate.ts',
  collector: 'scripts/micro-seed-collect-navercafe.mts',
  mask: 'scripts/lib/micro-seed-raw-originality.mts',
  profile: 'scripts/lib/source-profile.ts',
  fill: 'scripts/micro-seed-supply-autofill.mts',
  demand: 'src/lib/supply-process.ts',
  carry: 'src/lib/supply-fill-retry.ts',
  runner: 'scripts/supply-process.mts',
  recovery: 'scripts/stage-active-recovery.mts',
}
const CHECK = {
  sources: 'scripts/collect-sources-check.mts',
  jit: 'scripts/supply-jit-contract-check.mts',
  process: 'scripts/supply-process-check.mts',
  recovery: 'scripts/stage-active-recovery-check.mts',
}
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; check: string; edits: Edit[] }[] = [
  // ⑤ 출처 이름 불변식 — 지시서 덧붙임의 변이 셋
  { name: '출처 이름 — 가리기 단계 뺌(maskSensitive 가 이름을 바꾸지 않는다)', check: CHECK.sources,
    edits: [{ file: F.mask, find: '  return replaceSourceNames(tidy\n', replace: '  return (tidy\n' }] },
  { name: '출처 이름 — recheck 줄 뺌(이름이 든 초안이 적재된다)', check: CHECK.sources,
    edits: [{ file: F.fill, find: '  if (trace.length > 0) bad.push(`${ORIGIN_TRACE}: 출처 흔적(${trace.join(\' · \')})`)\n', replace: '' }] },
  { name: '출처 이름 — 파생 대신 빈 목록', check: CHECK.sources,
    edits: [{ file: F.table, find: 'export const SOURCE_TRACE_NAMES: readonly string[] = [...new Set(ALL_SOURCE_ROWS.flatMap((s) => s.traceNames))]',
      replace: 'export const SOURCE_TRACE_NAMES: readonly string[] = ([] as string[])' }] },
  { name: '출처 이름 — 마지막 확인이 표의 이름을 보지 않는다(손 목록만)', check: CHECK.sources,
    edits: [{ file: F.profile, find: '  ...sourceNameHitsIn(text),\n', replace: '' }] },
  { name: '출처 이름 — 바꾸는 말을 「다른 카페」로(「카페에 올렸」 패턴에 걸려 살리려던 글이 건너뛰어진다)', check: CHECK.sources,
    edits: [{ file: F.table, find: "out = out.replace(re, '다른 곳')", replace: "out = out.replace(re, '다른 카페')" }] },
  { name: '출처 이름 — 경계 없이 낱말 속도 가린다(레테르 · 스파룸)', check: CHECK.sources,
    edits: [{ file: F.table, find: "  const before = [...name].length <= 2 ? '(?<![가-힣A-Za-z0-9])' : ''", replace: "  const before = ''" }] },
  // 회원 확인 하루 1번
  { name: '회원 확인 — 늘 건너뛴다', check: CHECK.sources,
    edits: [{ file: F.gate, find: "  if (input.mode === 'everyCycle') return { check: true, reason: '매 회차 회원 확인 카페' }",
      replace: "  return { check: false, reason: 'x' }" }] },
  { name: '회원 확인 — 늘 한다', check: CHECK.sources,
    edits: [{ file: F.gate, find: "    ? { check: false, reason: '오늘 이미 회원 확인 — 본문 감지기가 지킨다' }", replace: "    ? { check: true, reason: 'x' }" }] },
  { name: '회원 확인 — 가입 화면 · 세션 실패 뒤 다시 확인하지 않는다', check: CHECK.sources,
    edits: [{ file: F.gate, find: '  if (last !== undefined && last.code !== null && MEMBER_RECHECK_CODES.includes(last.code)) {',
      replace: '  if (last === null) {' }] },
  { name: '회원 확인 — 수집기가 판정을 무시하고 늘 카페 홈을 연다', check: CHECK.sources,
    edits: [{ file: F.collector, find: '    if (memberPlan.check) {', replace: '    if (true) {' }] },
  { name: '회원 확인 — 수집기가 확인 성공을 기록하지 않는다', check: CHECK.sources,
    edits: [{ file: F.collector, find: "      markRun({ memberCheck: 'ok' })\n", replace: '' }] },
  { name: '회원 확인 — 표본 없는 카페를 daily 로 둔다', check: CHECK.sources,
    edits: [{ file: F.table, find: "    traceNames: ['미즈넷'], memberCheck: 'everyCycle',", replace: "    traceNames: ['미즈넷'], memberCheck: 'daily'," }] },
  // 공급 계약 2(지문 밖)
  { name: '계약 2 — 수요식이 이월을 세지 않는다', check: CHECK.jit,
    edits: [{ file: F.demand, find: '  const carried = Math.min(demand, count(input.carried) ? input.carried : 0)', replace: '  const carried = 0' }] },
  { name: '계약 2 — 이월이 수요를 덮어도 모델을 부른다', check: CHECK.jit,
    edits: [{ file: F.demand, find: '      llm: false, fill: true, upTo: demand, buy: 0,', replace: '      llm: true, fill: true, upTo: demand, buy: 0,' }] },
  { name: '계약 2 — 이월 몫만큼 적재 자리를 더 두지 않는다', check: CHECK.process,
    edits: [{ file: F.demand, find: '    const upTo = fillUpToOf(policy.upTo, workset.limit + Math.max(0, policy.upTo - policy.buy))',
      replace: '    const upTo = fillUpToOf(policy.upTo, workset.limit)' }] },
  { name: '계약 2 — 이월 고르기를 옛 「오래된 파일부터」로', check: CHECK.process,
    edits: [{ file: F.carry, find: '  const ranked = sortBySourceRank(ok, (x) => ({ latestAtMs: latestCapturedMsOf(x.sources), tieBreak: x.name }))',
      replace: '  const ranked = [...ok].sort((a, b) => a.runId.localeCompare(b.runId))' }] },
  { name: '계약 2 — 이월 수에 만료를 빼지 않는다', check: CHECK.process,
    edits: [{ file: F.carry, find: '  return Math.max(0, Math.min(pick.cut, fresh))', replace: '  return Math.max(0, pick.cut)' }] },
  { name: '계약 2 — 이월 만료를 빈 자리가 아니라 회차 시각으로 센다(12-03 04:15 사고)', check: CHECK.process,
    edits: [{ file: F.carry, find: '  const atMs = fillable.reduce((m, d) => Math.max(m, d.getTime()), nowMs)', replace: '  const atMs = nowMs' }] },
  { name: '계약 2 — 러너가 빈 자리 시각을 이월 셈에 넘기지 않는다', check: CHECK.process,
    edits: [{ file: F.runner, find: 'carriedForSlots(carry.picked, SIM === null ? (before?.jit?.fillable ?? []) : [], now.getTime())',
      replace: 'carriedForSlots(carry.picked, [], now.getTime())' }] },
  { name: '계약 2 — 러너가 이월 수를 수요식에 넘기지 않는다', check: CHECK.process,
    edits: [{ file: F.runner, find: '  const carried = carryAt.carried', replace: '  const carried = 0' }] },
  { name: '계약 2 — 이월이 수요를 덮은 회차에 이월을 적재하지 않는다', check: CHECK.process,
    edits: [{ file: F.runner, find: '(worksetEmpty || !policy.llm ? planCarryOverFill(', replace: '(worksetEmpty ? planCarryOverFill(' }] },
  // 회복 수집
  { name: '회복 수집 — 옛 인자(--board · --max · --thin)로 되돌린다', check: CHECK.recovery,
    edits: [{ file: F.recovery, find: "        '--source=wgang', '--live'],", replace: "        '--board=wgang:all', `--max=${intent.collectMax}`, '--thin', '--live']," }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
/** 🔴 강제 종료 대비 백업 — 앞 실행이 남긴 백업이 있으면 그것으로 먼저 되돌린 뒤 시작한다 */
const BACKUP = join(tmpdir(), `collect-sources-mutation-backup-${createHash('sha256').update(ROOT).digest('hex').slice(0, 12)}`)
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
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, m.check)], { cwd: ROOT, encoding: 'utf-8' })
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
