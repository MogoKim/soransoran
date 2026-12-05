#!/usr/bin/env tsx
/**
 * 🔴 **판은 기록이다 — 신뢰 경계 넷 변이 시험** (12-03 지문 밤 · 11-19 승인 #10 · DB 0 · 네트워크 0 · LLM 0)
 *
 *   npx tsx scripts/quality-contract-boundary-mutation.mts
 *
 * 품질 계약 표식의 신뢰 경계(`qualityContractStateOf` · `qualityContractReleasable`)와 그것을 부르는 네 자리
 * (발행 선택 · 자동 도장 · 발행 재검증 · 재고 셈)를 하나씩 망가뜨린 코드로 순수 검사 셋을 돌려
 * **기준선에 없던 FAIL 이 새로 생기는지** 본다. 새 FAIL 이 없으면 그 변이는 살아남은 것이다(죽은 방어).
 *   🔴 핵심 변이 — "모르는 판도 통과"(unknown → known-legacy) · "칸 없음도 통과" · "지금이 아니면 전부 막음"(앞판 회귀).
 * 겨냥 문장은 파일에 정확히 한 번 있어야 한다(0 · 2 이상 = 무효 = FAIL).
 * 🔴 제자리에서 바꾸고 변이마다 원본 바이트로 되돌린 뒤 sha256 을 대조한다. 신호 · 예외에도 되돌린다.
 *    도는 동안 이 worktree 를 고치거나 다른 검사를 돌리지 않는다.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const QC = 'src/lib/quality-contract.ts'
const SEL = 'src/lib/original-post-auto-publish.ts'
const REPO = 'src/lib/auto-ready-repo.ts'
const STOCK = 'scripts/lib/publishable-stock.mts'
const CHECKS = ['scripts/auto-ready-check.mts', 'scripts/auto-ready-quality-check.mts', 'scripts/supply-stock-parity-check.mts']

type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  { name: '🔴 모르는 판도 통과 — 이름을 모르는 표식을 옛 판으로 읽는다',
    edits: [{ file: QC, find: "  return KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS.includes(m.version) ? 'known-legacy' : 'unknown'",
      replace: "  return 'known-legacy'" }] },
  { name: '깨진 모양을 칸 없음으로 읽는다',
    edits: [{ file: QC, find: "  if (m === null) return 'unknown'", replace: "  if (m === null) return 'absent'" }] },
  { name: '지금 판 이름이면 digest 를 보지 않는다',
    edits: [{ file: QC, find: "  if (m.version === QUALITY_CONTRACT_VERSION) return m.digest === qualityContractDigest() ? 'current' : 'unknown'",
      replace: "  if (m.version === QUALITY_CONTRACT_VERSION) return 'current'" }] },
  { name: '🔴 지금이 아니면 전부 통과 — 신뢰 경계를 없앤다',
    edits: [{ file: QC, find: "  return s === 'current' || s === 'known-legacy'", replace: '  return true' }] },
  { name: '🔴 칸 없음도 통과 — 품질 계약 이전 행을 낸다',
    edits: [{ file: QC, find: "  return s === 'current' || s === 'known-legacy'", replace: "  return s !== 'unknown'" }] },
  { name: '🔴 앞판 회귀 — 지금 판만 나간다(옛 판 재고가 묶인다)',
    edits: [{ file: QC, find: "  return s === 'current' || s === 'known-legacy'", replace: "  return s === 'current'" }] },
  { name: '미래 판을 알려진 옛 판 목록에 넣는다',
    edits: [{ file: QC, find: "  'quality-v27', 'quality-v28', 'quality-v29', 'quality-v30', 'quality-v31', 'quality-v32', 'quality-v33', 'quality-v34',\n",
      replace: "  'quality-v27', 'quality-v28', 'quality-v29', 'quality-v30', 'quality-v31', 'quality-v32', 'quality-v33', 'quality-v34', 'quality-v99', 'quality-v0',\n" }] },
  { name: '발행 선택이 신뢰 경계를 보지 않는다',
    edits: [{ file: SEL, find: "      if (!qualityContractReleasable(r.gateResults)) { push(r.id, 'QUALITY_CONTRACT_MISMATCH'); continue }\n",
      replace: '' }] },
  { name: '발행 선택이 앞판처럼 지금 판만 받는다',
    edits: [{ file: SEL, find: "      if (!qualityContractReleasable(r.gateResults)) { push(r.id, 'QUALITY_CONTRACT_MISMATCH'); continue }",
      replace: "      if (qualityContractStateOf(r.gateResults) !== 'current') { push(r.id, 'QUALITY_CONTRACT_MISMATCH'); continue }" },
    { file: SEL, find: "import { qualityContractReleasable } from './quality-contract'",
      replace: "import { qualityContractReleasable, qualityContractStateOf } from './quality-contract'\nvoid qualityContractReleasable" }] },
  { name: '자동 도장이 신뢰 경계를 보지 않는다',
    edits: [{ file: REPO, find: '  if (!qualityContractReleasable(row.gateResults)) {', replace: '  if (false) {' }] },
  { name: '자동 도장이 앞판처럼 지금 판만 받는다',
    edits: [{ file: REPO, find: '  if (!qualityContractReleasable(row.gateResults)) {', replace: '  if (!isCurrentQualityContract(row.gateResults)) {' }] },
  { name: '발행 재검증이 신뢰 경계를 보지 않는다',
    edits: [{ file: REPO, find: '  if (!qualityContractReleasable(i.gateResults)) {', replace: '  if (false) {' }] },
  { name: '재고 셈이 믿을 수 없는 표식도 WIP 로 센다',
    edits: [{ file: STOCK, find: "      if (row === undefined || !qualityContractReleasable(row.gateResults)) return 'qualityContractMismatch'",
      replace: "      if (row === undefined) return 'qualityContractMismatch'" }] },
  { name: '재고 셈이 앞판처럼 옛 판을 불일치로 뺀다',
    edits: [{ file: STOCK, find: "      if (row === undefined || !qualityContractReleasable(row.gateResults)) return 'qualityContractMismatch'",
      replace: "      if (row === undefined || !isCurrentQualityContract(row.gateResults)) return 'qualityContractMismatch'" },
    { file: STOCK, find: "import { qualityContractReleasable } from '../../src/lib/quality-contract'",
      replace: "import { isCurrentQualityContract, qualityContractReleasable } from '../../src/lib/quality-contract'\nvoid qualityContractReleasable" }] },
]

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const FILES = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
const ORIGINAL = new Map(FILES.map((f) => [f, readFileSync(f, 'utf-8')]))
const HASH = new Map([...ORIGINAL].map(([f, s]) => [f, sha(s)]))
const restore = (): void => { for (const [f, s] of ORIGINAL) writeFileSync(f, s) }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { restore(); process.exit(130) })
const verifyRestored = (): void => {
  for (const f of FILES) {
    if (sha(readFileSync(f, 'utf-8')) !== HASH.get(f)) { restore(); console.log(`🔴 원복 해시 불일치 — ${f}`); process.exit(1) }
  }
}

/** 세 검사의 FAIL 줄 — 검사 이름과 함께 모은다(줄 끝의 실제 값은 떼고 이름만) */
function failures(): Set<string> {
  const out = new Set<string>()
  for (const c of CHECKS) {
    const r = spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'), [c], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
    for (const line of text.split('\n')) {
      if (/🔴 FAIL|❌/.test(line)) out.add(`${c} :: ${line.trim().split(' — ')[0]!.slice(0, 160)}`)
    }
    // 🔴 검사가 터져 FAIL 줄 없이 죽은 것도 잡힌 것이다(타입 · 실행 오류) — 단, 기준선과 견준다
    if (r.status !== 0 && !/🔴 FAIL|❌/.test(text)) out.add(`${c} :: 실행 오류 exit ${r.status}`)
  }
  return out
}

console.log('\n══ 판은 기록이다 — 신뢰 경계 넷 변이 시험 (DB 0 · 네트워크 0) ══')
const base = failures()
console.log(`  기준선 FAIL ${base.size}줄${base.size > 0 ? ` — ${[...base].join(' | ')}` : ''}`)
let survived = 0
let invalid = 0
try {
  for (const m of MUTATIONS) {
    let ok = true
    for (const e of m.edits) {
      const cur = readFileSync(e.file, 'utf-8')
      const n = cur.split(e.find).length - 1
      if (n !== 1) { ok = false; console.log(`  🔴 무효 — ${m.name}: 겨냥 문장 ${n}곳 (${e.file})`); break }
      writeFileSync(e.file, cur.replace(e.find, e.replace))
    }
    if (!ok) { invalid += 1; restore(); verifyRestored(); continue }
    const got = failures()
    restore(); verifyRestored()
    const fresh = [...got].filter((x) => !base.has(x))
    if (fresh.length > 0) console.log(`  ✅ 잡힘 — ${m.name} (새 FAIL ${fresh.length}: ${fresh[0]})`)
    else { survived += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
  }
} finally {
  restore(); verifyRestored()
}
console.log(`\n${survived === 0 && invalid === 0 ? '✅' : '🔴'} 변이 ${MUTATIONS.length} · 잡힘 ${MUTATIONS.length - survived - invalid} · 살아남음 ${survived} · 무효 ${invalid}`)
if (survived > 0 || invalid > 0) process.exit(1)
