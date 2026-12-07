#!/usr/bin/env tsx
/**
 * 글 쓰는 명단(`AUTHOR_ROSTER` · `authorEligibleOf` · `authorEligibleSet`) — 변이 시험 (2026-12-01 35+ 피벗)
 *
 *   npx tsx scripts/author-roster-mutation.mts
 *
 * 방어를 지운 코드로 `author-roster-check` 를 다시 돌려 **FAIL 로 바뀌는지** 본다.
 * 겨냥 문장은 파일에 정확히 한 번 있어야 한다(0 · 2 이상은 무효 = FAIL).
 * 🔴 제자리에서 바꾸고 변이마다 원본 바이트로 되돌린 뒤 sha256 을 대조한다. 신호 · 예외에도 되돌린다.
 * 🔴 도는 동안 이 작업 트리를 고치지 않는다. DB 0 · provider 0 · 네트워크 0.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

import { AUTHOR_ROSTER_AS_OF, AUTHOR_ROSTER_COMPOSITION } from '../src/lib/persona-cohort'

type Edit = { file: string; find: string; replace: string }
// 🔴 겨냥 문장은 지금 정본 값에서 만든다 — 명단 · 표를 다음 판으로 올려도 변이가 무효(문장 0회)가 되지 않는다
const C0 = AUTHOR_ROSTER_COMPOSITION[0]!
const F = {
  cohort: 'src/lib/persona-cohort.ts',
  supply: 'scripts/supply-process.mts',
  shadow: 'scripts/lib/ops-shadow-cycle.mts',
}
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  { name: '🔴 명단 필터를 뺀다 — 말투가 선 사람 전원이 자리를 받는다',
    edits: [{ file: F.cohort, find: 'return new Set(AUTHOR_ROSTER.filter((code) => voiceEligible === null || voiceEligible.has(code)))',
      replace: 'return new Set(voiceEligible ?? AUTHOR_ROSTER)' }] },
  { name: '말투를 모르면 전원으로 넓힌다',
    edits: [{ file: F.cohort, find: 'return new Set(AUTHOR_ROSTER.filter((code) => voiceEligible === null || voiceEligible.has(code)))',
      replace: 'return new Set(voiceEligible === null ? [...AUTHOR_ROSTER, \'P104\', \'P105\', \'P106\'] : AUTHOR_ROSTER.filter((code) => voiceEligible.has(code)))' }] },
  { name: '말투 교집합을 뺀다 — 말투 근거 없는 명단 사람도 자리를 받는다',
    edits: [{ file: F.cohort, find: 'return new Set(AUTHOR_ROSTER.filter((code) => voiceEligible === null || voiceEligible.has(code)))',
      replace: 'return new Set(AUTHOR_ROSTER)' }] },
  { name: '입구가 명단을 거치지 않는다 — 말투 집합만',
    edits: [{ file: F.supply, find: '  return authorEligibleOf(voice.blockAllCode === null && voice.candidates.length > 0\n    ? new Set(voice.candidates.map((c) => c.code)) : null)',
      replace: '  return new Set(voice.candidates.map((c) => c.code))' }] },
  { name: '여력 파일이 명단을 건너뛴다',
    edits: [{ file: F.supply, find: 'scale, slotEligible: authorEligibleSet(RUN_AT),', replace: 'scale, slotEligible: null,' }] },
  { name: '회차 수요가 명단을 건너뛴다',
    edits: [{ file: F.supply, find: 'dataDir: DATA_DIR, slotEligible: authorEligibleSet(now) })', replace: 'dataDir: DATA_DIR, slotEligible: null })' }] },
  { name: '그림자 회차가 명단을 건너뛴다',
    edits: [{ file: F.shadow, find: 'dataDir, slotEligible: authorEligibleSet(now) })', replace: 'dataDir, slotEligible: null })' }] },
  { name: '명단 한 명을 뺀다(표 합 − 1)',
    edits: [{ file: F.cohort, find: "export const AUTHOR_ROSTER: readonly string[] = [\n  'P01', ", replace: "export const AUTHOR_ROSTER: readonly string[] = [\n  " }] },
  { name: '명단에 한 명을 더한다(표 합 + 1)',
    edits: [{ file: F.cohort, find: 'export const AUTHOR_ROSTER: readonly string[] = [\n', replace: "export const AUTHOR_ROSTER: readonly string[] = [\n  'P104',\n" }] },
  { name: '44세 이하 한 명을 명단 밖 예비로 바꾼다',
    edits: [{ file: F.cohort, find: '\n]\n\n/**\n * 🔴 **자리를 받을 수 있는 사람', replace: "\n].map((c) => (c === 'P103' ? 'P104' : c))\n\n/**\n * 🔴 **자리를 받을 수 있는 사람" }] },
  { name: `목표 표를 바꾼다(${C0.label} ${C0.count} → ${C0.count - 1})`,
    edits: [{ file: F.cohort, find: `{ label: '${C0.label}', from: ${C0.from}, to: ${C0.to}, count: ${C0.count}, fill: ${C0.fill} },`, replace: `{ label: '${C0.label}', from: ${C0.from}, to: ${C0.to}, count: ${C0.count - 1}, fill: ${C0.fill} },` }] },
  { name: '나이 세는 날을 옮긴다 — 표에 없는 나이(30세 미만)가 생긴다',
    edits: [{ file: F.cohort, find: `export const AUTHOR_ROSTER_AS_OF = '${AUTHOR_ROSTER_AS_OF}'`, replace: "export const AUTHOR_ROSTER_AS_OF = '2020-12-03'" }] },
]

const CHECKS = ['scripts/author-roster-check.mts'] as const

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
const ORIGINAL = new Map(files.map((f) => [f, readFileSync(f, 'utf-8')]))
const HASH = new Map([...ORIGINAL].map(([f, s]) => [f, sha(s)]))
const restore = (): void => { for (const [f, s] of ORIGINAL) writeFileSync(f, s) }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { restore(); process.exit(130) })
const verifyRestored = (): void => {
  for (const [f, h] of HASH) {
    if (sha(readFileSync(f, 'utf-8')) !== h) { restore(); console.log(`🔴 원복 해시 불일치 — ${f}`); process.exit(1) }
  }
}

const runOne = (script: string): { failed: boolean; summary: string } => {
  const r = spawnSync(process.execPath, [...process.execArgv, script], { encoding: 'utf-8', timeout: 600_000 })
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const fails = text.split('\n').filter((l) => l.includes('🔴 FAIL') || l.includes('Error')).slice(0, 2).map((l) => l.trim().slice(0, 160))
  return { failed: r.status !== 0, summary: `${script.replace('scripts/', '')} exit ${r.status} ${fails.join(' | ')}` }
}
/** 🔴 하나라도 실패하면 잡힌 것이다 */
const runChecks = (): { failed: boolean; summary: string } => {
  for (const c of CHECKS) {
    const r = runOne(c)
    if (r.failed) return r
  }
  return { failed: false, summary: '검사 모두 PASS' }
}

let killed = 0
let survived = 0
let invalid = 0
try {
  for (const c of CHECKS) {
    const base = runOne(c)
    if (base.failed) { console.log(`🔴 기준선 FAIL — ${base.summary}`); process.exit(1) }
  }
  console.log('  ✅ 기준선 PASS')
  for (const m of MUTATIONS) {
    let valid = true
    for (const e of m.edits) {
      const cur = readFileSync(e.file, 'utf-8')
      const n = cur.split(e.find).length - 1
      if (n !== 1) { valid = false; console.log(`  ❌ 변이 무효(문장 ${n}회) — ${m.name} · ${e.file}`); break }
      writeFileSync(e.file, cur.replace(e.find, e.replace))
    }
    if (!valid) { invalid += 1; restore(); verifyRestored(); continue }
    const r = runChecks()
    restore()
    verifyRestored()
    if (r.failed) { killed += 1; console.log(`  ✅ 잡았다 — ${m.name}\n       ${r.summary}`) } else { survived += 1; console.log(`  ❌ 살아남았다 — ${m.name}\n       ${r.summary}`) }
  }
} finally { restore() }
verifyRestored()
const ok = survived === 0 && invalid === 0
console.log(`\n${ok ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${killed} · 살아남음 ${survived} · 무효 ${invalid} · 원본 해시 복원 확인(${files.length}개 파일)`)
process.exit(ok ? 0 : 1)
