#!/usr/bin/env tsx
/**
 * quality-v36 변이 검사 (2026-12-06 · REDESIGN-1206 §3-E)
 *
 *   v36 이 새로 세운 동작 셋을 **소스를 일부러 되돌린 사본**에서 증명한다:
 *     ① 화자 — 1인칭이 아닌 자리도 같은 자격 대조를 **선호로** 쓴다(맞는 사람 먼저 · 없으면 첫 사람 · HOLD 0)
 *     ② 가족 사전 한 벌 — 발행 배정이 `family-specifics` 의 낱말(신생아 · 아기 · 조리원 · 애가)을 읽는다 · 반례를 읽지 않는다
 *     ③ 지킬 말 — 띄어 쓴 이름(4어절까지)은 지키고 문장부호 · 줄바꿈 · 4어절 넘음만 절로 버린다
 *
 *   🔴 변이마다 **겨냥한 시험 줄이 실패로 찍히고 그 검사가 0 이 아닌 값으로 끝날 때만** DETECTED 다.
 *      러너가 죽었거나(문법 · 로드 오류) 겨냥 줄이 없으면 INVALID(검사 실패)다.
 *   🔴 변이는 **임시 사본**에만 적용한다 — 작업 트리의 소스는 건드리지 않는다.
 *   🔴 변이 지점 문자열이 사본에 정확히 한 번 없으면 검사가 실패한다(고친 소스를 따라가지 못한 죽은 변이를 막는다).
 *   🔴 DB 0 · 네트워크 0 · provider 0 · LLM 0.
 *
 *   `tsx scripts/quality-v36-mutation.mts`
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SPEAKER = 'src/lib/content-core/speaker.ts'
const FS = 'src/lib/content-core/family-specifics.ts'
const MATCH = 'src/lib/original-post-persona-match.ts'
const FACTS = 'src/lib/content-core/source-facts.ts'

const GEN = 'scripts/generation-loss-check.mts'
const CC = 'scripts/content-core-v2-check.mts'
const PM = 'scripts/original-post-persona-match-check.mts'
const DLG = 'scripts/draft-life-gates-check.mts'

type Mutation = { id: string; why: string; file: string; from: string; to: string; check: string; mustFail: string }

const MUTATIONS: readonly Mutation[] = [
  // ── ① 화자 선호 ──
  { id: 'S1', why: '1인칭 아닌 자리가 처지를 보지 않고 순서상 첫 사람(앞판)', file: SPEAKER,
    from: 'const chosen = fits[0] ?? input.personas[0]!', to: 'const chosen = input.personas[0]!',
    check: GEN, mustFail: '(v36) 1인칭 아닌 자리 — 원문의 처지' },
  { id: 'S2', why: '원문에 없는 처지 줄도 선호에 쓴다(근거 대조 뺌)', file: SPEAKER,
    from: "!== '' && foundInSpan(w.evidenceText, w.evidenceRef, spans)", to: "!== ''",
    check: GEN, mustFail: '(v36) 원문에 없는 처지 줄은 버린다' },
  { id: 'S3', why: '처지 맞는 사람이 없을 때 후보 기록이 비어 버린다(첫 사람 대체를 기록하지 않음)', file: SPEAKER,
    from: 'decision: decision(fits.length > 0 ? fits : input.personas, chosen.code)', to: 'decision: decision(fits, chosen.code)',
    check: GEN, mustFail: '(v36) 처지를 채우는 사람이 없으면' },
  { id: 'S4', why: '근거 글자가 빈 처지 줄도 쓴다', file: SPEAKER,
    from: "  return w.evidenceText.trim() !== '' && foundInSpan", to: '  return foundInSpan',
    check: GEN, mustFail: '(v36) 근거 글자가 빈 처지 줄은 버린다' },
  // ── ② 가족 사전 한 벌 ──
  { id: 'F1', why: '새 자녀 낱말(아기 · 신생아 · 애가)을 뺀다(앞판 낱말표)', file: FS,
    from: "|우리 애|아기(?!자기)|신생아|애가(?!\\\\s*(?:타|탄|탈|녹))'", to: "|우리 애'",
    check: PM, mustFail: '(v36) 가족 사전 한 벌' },
  { id: 'F2', why: '`애가 타다` 관용구를 자녀로 읽는다', file: FS,
    from: '|애가(?!\\\\s*(?:타|탄|탈|녹))', to: '|애가',
    check: PM, mustFail: '(v36) 가족 사전 한 벌' },
  { id: 'F3', why: '`아기자기` 를 아기로 읽는다', file: FS,
    from: '|아기(?!자기)|', to: '|아기|',
    check: PM, mustFail: '(v36) 가족 사전 한 벌' },
  { id: 'F5', why: '`조리원` 을 영유아로 읽지 않는다', file: FS,
    from: "kid: /어린이집|유치원|신생아|갓난|조리원/", to: "kid: /어린이집|유치원|신생아|갓난/",
    check: DLG, mustFail: '(v36) 판독 — "조리원"' },
  { id: 'F6', why: '발행 배정이 다시 자기 낱말표를 쓴다(사전 두 벌로 되돌림)', file: MATCH,
    from: "const CHILDREN_RE = new RegExp(CHILD_WORDS_SOURCE, 'g')", to: 'const CHILDREN_RE = /딸|아들|애들|아이들|큰애|작은애|자식|우리 애/g',
    check: PM, mustFail: '(v36) 가족 사전 한 벌' },
  { id: 'F7', why: '1인칭 판독이 시기 말(`스무살` · `수능`)까지 자녀로 읽는다', file: FS,
    from: '.map((x) => [x.kid, x.band] as const)', to: '.map((x) => [new RegExp(`${x.kid.source}|${x.stage?.source ?? x.kid.source}`), x.band] as const)',
    check: DLG, mustFail: '(v36) 판독 — 시기 말' },
  // ── ③ 지킬 말 ──
  { id: 'P1', why: '공백 하나면 절(앞판) — 띄어 쓴 이름이 지킬 말에서 빠진다', file: FACTS,
    from: 't.split(/\\s+/).length > 4', to: '/\\s/.test(t)',
    check: CC, mustFail: '(v36) 띄어 쓴 이름' },
  { id: 'P2', why: '5어절도 이름으로 지킨다(상한 느슨)', file: FACTS,
    from: 't.split(/\\s+/).length > 4', to: 't.split(/\\s+/).length > 5',
    check: CC, mustFail: '(v36) 5어절' },
]

const ROOT = process.cwd()
const TSX = join(ROOT, 'node_modules/.bin/tsx')
let pass = 0
let fail = 0
const report = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  🔴 FAIL ${label}${detail === '' ? '' : ` — ${detail}`}`) }
}

const tmp = mkdtempSync(join(tmpdir(), 'q36-mut-'))
try {
  for (const rel of ['src', 'scripts', 'docs', 'prisma']) if (existsSync(join(ROOT, rel))) cpSync(join(ROOT, rel), join(tmp, rel), { recursive: true })
  for (const f of ['package.json', 'tsconfig.json']) if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(tmp, f))
  symlinkSync(join(ROOT, 'node_modules'), join(tmp, 'node_modules'))

  const run = (check: string): { status: number | null; out: string } => {
    const r = spawnSync(TSX, [check], { cwd: tmp, encoding: 'utf8', timeout: 300_000 })
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` }
  }

  console.log('\n══ quality-v36 변이 ══\n')
  console.log('── 기준선(변이 없음) — 겨냥 검사가 사본에서 전부 통과해야 한다 ──')
  const baseOut = new Map<string, string>()
  for (const c of [...new Set(MUTATIONS.map((m) => m.check))]) {
    const r = run(c)
    baseOut.set(c, r.out)
    report(`기준선 ${c}`, r.status === 0, `exit ${r.status}`)
  }
  // 🔴 겨냥 줄이 기준선에서 ✅ 로 찍혀야 한다 — 없으면 변이가 무엇을 떨어뜨렸는지 증명하지 못한다
  for (const m of MUTATIONS) {
    const lines = (baseOut.get(m.check) ?? '').split('\n').filter((l) => l.includes(m.mustFail))
    if (lines.length === 0 || !lines.every((l) => l.includes('✅'))) report(`${m.id} 겨냥 줄이 기준선에서 통과로 찍힌다`, false, m.mustFail)
  }

  console.log('\n── 변이 ──')
  for (const m of MUTATIONS) {
    const path = join(tmp, m.file)
    const orig = readFileSync(path, 'utf8')
    const at = orig.split(m.from).length - 1
    if (at !== 1) { report(`${m.id} 지점 정확히 한 곳`, false, `${m.file} 에 ${at}곳 — ${m.from.slice(0, 60)}`); continue }
    writeFileSync(path, orig.replace(m.from, m.to))
    try {
      const r = run(m.check)
      const target = r.out.split('\n').filter((l) => l.includes(m.mustFail))
      const failed = target.some((l) => !l.includes('✅'))
      const loadError = target.length === 0
      report(`${m.id} ${m.why}`, r.status !== 0 && failed && !loadError,
        loadError ? `INVALID — 겨냥 줄이 출력에 없다(로드 오류?) exit ${r.status}` : `exit ${r.status} · 겨냥 줄 실패 ${failed}`)
    } finally {
      writeFileSync(path, orig)
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail (변이 ${MUTATIONS.length})`)
process.exit(fail === 0 ? 0 : 1)
