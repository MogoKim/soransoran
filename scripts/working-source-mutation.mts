#!/usr/bin/env tsx
/**
 * 🔴 **보관 300 · 작업은 전문 — 변이 시험** (quality-v35 · 설계 FP2 2판 · 지시서 §6)
 *
 *   npx tsx scripts/working-source-mutation.mts
 *
 *   막는 줄 하나를 바꾸면 `scripts/working-source-check.mts` 가 **판정으로** FAIL 해야 한다. 한 변이라도 살아남으면 exit 1.
 *
 * 🔴 문법·로드 오류는 잡힌 변이로 세지 않는다 — 검사가 non-zero 로 끝나고 **실패 판정 줄(❌ · 🔴 FAIL)을 찍었을 때만** 잡힘이다.
 * 🔴 worktree 를 고치지 않는다. `src` · `scripts` 를 OS 임시 디렉터리에 복사하고 나머지는 symlink 로 잇는다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 기준선이 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = 'scripts/working-source-check.mts'
const RUN = 'scripts/lib/content-core-run.mts'
const WS = 'scripts/lib/working-source.mts'
const EVID = 'src/lib/content-core/evidence.ts'
const DRAFT = 'scripts/micro-seed-auto-draft.mts'
const LOADER = 'scripts/lib/defect-reverify-context.mts'
const COLLECT = 'scripts/micro-seed-collect-navercafe.mts'
const SUPPLY = 'scripts/supply-process.mts'
const ORIG = 'scripts/lib/micro-seed-raw-originality.mts'

type Mutation = { name: string; file: string; from: string; to: string }
const M = (name: string, file: string, from: string, to: string): Mutation => ({ name, file, from, to })
const MUTATIONS: Mutation[] = [
  // ── ③ 복제 검사는 작업 묶음 ──
  M('복제 검사가 기록 묶음(300)만 봄', RUN,
    'judgeCopy(measureOriginality(draftText, evidenceText(workPacket)))',
    'judgeCopy(measureOriginality(draftText, evidenceText(recordPacket)))'),
  // ── ④ 계획 · 지시문은 작업 묶음 ──
  M('계획 근거 대조가 기록 묶음(300)만 봄', RUN,
    'parseSpeakerPlan(pRes.rawText, workPacket,', 'parseSpeakerPlan(pRes.rawText, recordPacket,'),
  M('초안 지시문 원문이 기록 묶음(300)', RUN,
    "buildV2DraftPayload({ packet: workPacket, plan })", "buildV2DraftPayload({ packet: recordPacket, plan })"),
  // ── ⑤ 기록 묶음은 300 ──
  M('산출물 근거에 작업 묶음(전문)을 그대로 적음', RUN,
    "const recordPacket: SourceEvidencePacket = workingScope === 'full'", 'const recordPacket: SourceEvidencePacket = false'),
  // ── ② 작업 본문이 없으면 앞판 그대로 ──
  M('작업 본문이 없어도 큰 예산으로 묶음을 만듦', RUN,
    "...(workingScope === 'full' ? { budget:", '...(true ? { budget:'),
  M('작업 본문이 없으면 걷지 않은 머리로 묶음을 만듦', RUN,
    '    : closedCutBody(input.maskedBody, input.sourceMeta.bodyLength)\n', '    : input.maskedBody\n'),
  // ── ⑧ 생성 게이트 원래 길이 ──
  M('새 생성 게이트가 끝 공백 포함 길이를 원래 길이로 받음', RUN,
    '      source: { title: input.title, body: sourceBody, ...gateSourceMeta },',
    '      source: { title: input.title, body: sourceBody, ...input.sourceMeta },'),
  // ── ⑧ 재판정 자리가 표식을 무시 ──
  M('재판정 원래 길이가 표식을 무시', EVID,
    "  return scope === 'full' ? S(gateBody).length : bodyLength", '  return bodyLength'),
  M('결함 재검증이 표식을 넘기지 않음', LOADER,
    "gateBodyLengthOf(rec(raw.evidence).workingScope === 'full' ? 'full' : 'head',", "gateBodyLengthOf('head',"),
  M('캐시 채택이 산출물 표식을 넘기지 않음', DRAFT,
    "art.evidence.workingScope ?? 'head')", "'head')"),
  M('러너가 작업 본문을 넘기지 않음', DRAFT, '        workingBody,\n', '        workingBody: null,\n'),
  M('러너가 다른 머리의 작업 본문도 받음', DRAFT,
    '{ dataDir: DATA_DIR, head: meta.bodyHead })', '{ dataDir: DATA_DIR })'),
  // ── ② 짝 맞추기 ──
  M('작업 본문 읽기가 머리 대조를 버림', WS,
    '      if (opts.head !== undefined && !r.body.trim().startsWith(opts.head.trim())) continue\n', ''),
  // ── ① 수명 ──
  M('수명을 숫자로 다시 적음', WS,
    'WORKING_SOURCE_TTL_MS = CAPTURE_AGE_LIMIT_HOURS * 3600_000', 'WORKING_SOURCE_TTL_MS = 6 * 3600_000'),
  M('수명이 두 배', WS,
    'WORKING_SOURCE_TTL_MS = CAPTURE_AGE_LIMIT_HOURS * 3600_000', 'WORKING_SOURCE_TTL_MS = CAPTURE_AGE_LIMIT_HOURS * 2 * 3600_000'),
  M('지우기가 한도를 2분 늦게 봄', WS,
    '    if (latest < now.getTime() - WORKING_SOURCE_TTL_MS) {', '    if (latest < now.getTime() - WORKING_SOURCE_TTL_MS - 120_000) {'),
  M('지우기가 가장 이른 행으로 잼', WS,
    'if (times.length > 0) latest = Math.max(...times)', 'if (times.length > 0) latest = Math.min(...times)'),
  M('읽기가 수명을 보지 않음', WS,
    '      if (!(now.getTime() - at < WORKING_SOURCE_TTL_MS)) continue\n', ''),
  M('수집기가 시작에서 지우지 않음', COLLECT,
    'purgeWorkingSource(new Date(), { dataDir: DATA_DIR })', 'void ({ dataDir: DATA_DIR })'),
  M('공급이 시작에서 지우지 않음', SUPPLY,
    'const p = purgeWorkingSource(', 'const p = ((..._: unknown[]) => ({ removed: 0, kept: 0 }))('),
  // ── ⑥ 마스킹본만 ──
  M('수집기가 마스킹 전 날것 본문을 씀', COLLECT,
    "capturedAt: String(row.sourceCapturedAt ?? ''), body: masked,",
    "capturedAt: String(row.sourceCapturedAt ?? ''), body: String(r.rawBody ?? ''),"),
  M('수집기가 공지 줄만 걷고 마스킹 전 본문을 씀', COLLECT,
    "capturedAt: String(row.sourceCapturedAt ?? ''), body: masked,",
    "capturedAt: String(row.sourceCapturedAt ?? ''), body: noticeStrip.bodies[at] ?? '',"),
  // ── ⑦ 보관 300 ──
  M('보관 머리가 300 을 넘음', ORIG,
    'export const BODY_HEAD_CHARS = RETAINED_SOURCE_CHARS', 'export const BODY_HEAD_CHARS = RETAINED_SOURCE_CHARS * 5'),
  M('보관 상한이 300 을 넘음', EVID,
    'export const RETAINED_SOURCE_CHARS = 300', 'export const RETAINED_SOURCE_CHARS = 1500'),
  // ── ⑩ 끝 잘림 — 원래 길이를 두 벌 걷기까지 넘긴다 ──
  M('두 벌 걷기가 원래 길이를 버림', EVID,
    '  const cutAtCollection = isCutAtCollection(t, originalLength)\n', '  const cutAtCollection = isCutAtCollection(t)\n'),
  M('근거 묶음이 원래 길이를 두 벌 걷기에 넘기지 않음', EVID,
    'collapseRepeatedBody(S(input.maskedBody), input.originalLength ?? null)', 'collapseRepeatedBody(S(input.maskedBody))'),
  M('작업 묶음에 원래 길이를 넘기지 않음', RUN,
    '    originalLength: gateSourceMeta.bodyLength,\n', ''),
  M('기록 묶음에 원래 길이를 넘기지 않음', RUN,
    'maskedBody: sourceBody, originalLength: gateSourceMeta.bodyLength,\n', 'maskedBody: sourceBody,\n'),
  // ── ⓪ 쓰기 ──
  M('한 행 상한을 지키지 않음', WS,
    '.map((r) => ({ ...r, body: r.body.slice(0, WORKING_SOURCE_ROW_MAX_CHARS) }))', '.map((r) => ({ ...r }))'),
]

const FAIL_LINE = /❌|🔴 FAIL/
const dir = mkdtempSync(join(tmpdir(), 'working-source-mut-'))
const run = (check: string): { code: number; judged: boolean; tail: string } => {
  const r = spawnSync('npx', ['tsx', check], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  return { code: r.status ?? 99, judged: FAIL_LINE.test(r.stdout ?? ''), tail: out.trim().split('\n').slice(-1)[0] ?? '' }
}
let bad = 0
try {
  for (const e of readdirSync(root)) {
    if (e === 'src' || e === 'scripts' || e === '.git' || e === '.next') continue
    symlinkSync(join(root, e), join(dir, e))
  }
  cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
  cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true })

  console.log('\n══ 보관 300 · 작업은 전문 변이 시험 (worktree 변경 0 · 판정 FAIL 만 잡힘으로 센다) ══')
  const b = run(CHECK)
  console.log(`  ${b.code === 0 ? '✅' : '🔴'} 기준선 ${CHECK} — exit ${b.code} (${b.tail})`)
  if (b.code !== 0) throw new Error(`기준선이 FAIL 이다 — ${CHECK}`)
  for (const m of MUTATIONS) {
    const path = join(dir, m.file)
    const orig = readFileSync(path, 'utf-8')
    const n = orig.split(m.from).length - 1
    if (n !== 1) { bad += 1; console.log(`  🔴 변이 자리 ${n}곳(정확히 1곳이어야 한다) — ${m.name}`); continue }
    writeFileSync(path, orig.replace(m.from, m.to))
    try {
      const r = run(CHECK)
      if (r.code === 0) { bad += 1; console.log(`  🔴 살아남음 ${m.name}`) }
      else if (!r.judged) { bad += 1; console.log(`  🔴 로드 실패(잡힘 아님) ${m.name} — exit ${r.code} · ${r.tail}`) }
      else console.log(`  ✅ 잡힘 ${m.name}`)
    } finally {
      writeFileSync(path, orig)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `🔴 FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개`)
process.exit(bad === 0 ? 0 : 1)
