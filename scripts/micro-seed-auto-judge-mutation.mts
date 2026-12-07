#!/usr/bin/env tsx
/**
 * 판정 v5 · 게시판 확정 · 태그 — 변이 시험 (2026-12-02 피벗 05)
 *
 *   npx tsx scripts/micro-seed-auto-judge-mutation.mts
 *
 * 막는 줄 하나를 바꾸면 그 축의 순수 검사가 **판정으로** FAIL 해야 한다. 한 변이라도 살아남으면 exit 1.
 *   ① 진열 정보(주제 · 태그)가 깨졌다고 `null`(보류)을 돌려주는 변이 — 잡혀야 한다
 *   ② 위험 판정(decision · confidence · risks)이 깨졌는데 통과시키는 변이 — 잡혀야 한다
 *   ③ 게시판 경계(39/40 · 49/50 · 나이 미상) · 신뢰 경계 넷 · 적재 · 트랜잭션 순서 변이
 *   ④ (v6 · 12-06) 사진 물음 — 입력 사진 수 · 물음 · 보류 사유 · v5 옛 판 재고
 * 🔴 문법 · 로드 오류는 잡힌 변이로 세지 않는다 — 실패 판정 줄을 찍었을 때만 잡힘이다.
 * 🔴 worktree 를 고치지 않는다. `src` · `scripts` 를 OS 임시 디렉터리에 복사하고 나머지는 symlink 로 잇는다.
 * 🔴 먼저 변이 없는 사본이 각 검사에서 PASS 하는지 본다 — 기준선이 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const JUDGE = 'src/lib/micro-seed-auto-judge.ts'
const RUNNER = 'scripts/micro-seed-auto-judge.mts'
const TAGS = 'src/lib/tags.ts'
const PUB = 'src/lib/original-post-publish.ts'
const TX = 'src/lib/original-post-publish-tx.ts'
const FILL = 'src/lib/micro-seed-supply-autofill.ts'
const JUDGE_CHECK = 'scripts/micro-seed-auto-judge-check.mts'
const PUB_CHECK = 'scripts/original-post-publish-check.mts'
const FILL_CHECK = 'scripts/micro-seed-supply-autofill-check.mts'

type Mutation = { name: string; file: string; from: string; to: string; check: string }
const M = (name: string, file: string, check: string, from: string, to: string): Mutation => ({ name, file, from, to, check })
const MUTATIONS: Mutation[] = [
  // ── ① 진열 정보 오류에 null(보류) ──
  M('① 주제가 셋 밖이면 판정 전체를 null(옛 strict enum 부활)', JUDGE, JUDGE_CHECK,
    '  // ── ② 진열 정보 — 모르면 기본값 ──\n',
    "  if (!(JUDGE_TOPICS as readonly string[]).includes(String(j.topic ?? ''))) return null\n"),
  M('① 태그가 배열이 아니면 판정 전체를 null', JUDGE, JUDGE_CHECK,
    '  // ── ② 진열 정보 — 모르면 기본값 ──\n', '  if (!Array.isArray(j.tags)) return null\n'),
  M('① 표에 없는 태그가 섞이면 판정 전체를 null', JUDGE, JUDGE_CHECK,
    '  // ── ② 진열 정보 — 모르면 기본값 ──\n',
    "  if (Array.isArray(j.tags) && j.tags.some((t) => readTags([t]).length === 0)) return null\n"),
  M('① 적재가 깨진 주제의 후보를 버림', FILL, FILL_CHECK,
    "    if (S(aj.ruleVersion) !== CURRENT_AUTO_JUDGE_RULE_VERSION || aj.provenance !== AUTO_PROVENANCE) return null",
    "    if (S(aj.ruleVersion) !== CURRENT_AUTO_JUDGE_RULE_VERSION || aj.provenance !== AUTO_PROVENANCE || readTopic(aj.topic) !== S(aj.topic)) return null"),
  M('① 발행 경계가 지금 판의 깨진 주제를 발행 0 으로', PUB, PUB_CHECK,
    '  return { topic: readTopic(aj.topic), tags: readTags(aj.tags) }',
    "  if (readTopic(aj.topic) !== aj.topic) return null\n  return { topic: readTopic(aj.topic), tags: readTags(aj.tags) }"),
  // ── ② 위험 판정 오류를 통과 ──
  M('② risks 가 배열이 아니어도 빈 위험으로 통과(옛 느슨한 읽기)', JUDGE, JUDGE_CHECK,
    '  if (!Array.isArray(j.risks)) return null\n  // 🔴 막는 위험은 `JUDGE_RISKS` 넷뿐이다 — 그 밖의 이름은 막는 사유가 아니라서 읽지 않는다\n  const risks = j.risks.map(String)',
    '  const risks = (Array.isArray(j.risks) ? j.risks : []).map(String)'),
  M('② 모르는 decision 을 통과', JUDGE, JUDGE_CHECK,
    '  if (!(AUTO_DECISIONS as readonly string[]).includes(d)) return null',
    '  if (d === \'\') return null'),
  M('② confidence 가 숫자가 아니어도 통과', JUDGE, JUDGE_CHECK,
    '  if (!Number.isFinite(conf) || conf < 0 || conf > 1) return null', '  if (conf > 1) return null'),
  M('② 지금 판인데 판정 출처 표식이 깨져도 발행', PUB, PUB_CHECK,
    '  if (aj.provenance !== AUTO_PROVENANCE) return null\n', ''),
  M('② 모르는 판을 LIFE 로 발행(fail-open)', PUB, PUB_CHECK,
    "  if (aj.state === 'unknown') return null", "  if (aj.state === 'unknown') return { topic: DEFAULT_TOPIC, tags: [] }"),
  // ── ③ 게시판 · 옛 판 · 순서 ──
  M('③ 39/40 경계가 한 살 밀림', PUB, PUB_CHECK, '  if (exactAge <= 39) return \'THIRTIES\'', '  if (exactAge < 39) return \'THIRTIES\''),
  M('③ 49/50 경계가 한 살 밀림', PUB, PUB_CHECK, '  if (exactAge <= 49) return \'FORTIES\'', '  if (exactAge < 49) return \'FORTIES\''),
  M('③ 나이 미상이 FORTIES 가 아님', PUB, PUB_CHECK,
    '  if (exactAge === null || !Number.isFinite(exactAge)) return AGE_UNKNOWN_BOARD', '  if (exactAge === null || !Number.isFinite(exactAge)) return \'THIRTIES\''),
  M('③ 뷰티 글도 나이로 보냄', PUB, PUB_CHECK, "  if (topic === 'BEAUTY') return 'BEAUTY'\n", ''),
  M('③ v4 를 옛 판에서 뺌(v4 큐 행 발행 0)', PUB, PUB_CHECK, "  'auto-judge-v4',\n", ''),
  M('② v4 깨진 boardTopic 을 옛 판으로 통과시킴', PUB, PUB_CHECK,
    "    if (aj.v4Topic !== 'MENOPAUSE' && aj.v4Topic !== 'FREE') return null\n", ''),
  M('② 적재가 출처 표식을 비었는지만 봄(발행 경계와 어긋남 · 죽은 재고)', FILL, FILL_CHECK,
    '|| aj.provenance !== AUTO_PROVENANCE) return null', "|| S(aj.provenance) === '') return null"),
  M('③ v4 MENOPAUSE 의 갱년기 태그를 잃음', PUB, PUB_CHECK,
    "tags: aj.v4Topic === 'MENOPAUSE' ? ['menopause'] : [] }", 'tags: [] }'),
  M('③ 태그 3개 상한이 풀림', TAGS, JUDGE_CHECK, '    if (out.length === MAX_POST_TAGS) break\n', ''),
  M('③ 트랜잭션이 태그를 쓰지 않음', TX, PUB_CHECK,
    "        await tx.postTag.createMany({ data: tagRows.map((t) => ({ postId: post.id, tagId: t.id, source: 'AUTO' as const })) })\n", ''),
  // ── ④ v6 사진 물음 · v5 옛 판 재고 ──
  M('④ v5 를 옛 판에서 뺌(v5 READY 재고 발행 0)', PUB, PUB_CHECK, "  'auto-judge-v4',\n  'auto-judge-v5',\n", "  'auto-judge-v4',\n"),
  M('④ v5 를 진열 같은 옛 판에서 뺌(v5 뷰티 · 연예 재고가 LIFE 로 샘)', PUB, PUB_CHECK,
    "export const SAME_DISPLAY_LEGACY_RULE_VERSIONS: readonly string[] = [\n  'auto-judge-v5',\n]", 'export const SAME_DISPLAY_LEGACY_RULE_VERSIONS: readonly string[] = []'),
  M('④ 사진 물음 false 를 보류하지 않음', JUDGE, JUDGE_CHECK, '  if (!semantic.readsWithoutPhoto) {', '  if (semantic.readsWithoutPhoto === null) {'),
  M('④ 사진 물음 false 를 버림(DROP)으로', JUDGE, JUDGE_CHECK,
    "    return { ...base, decision: 'AUTO_HOLD', reasonCodes: ['visualDependent'] }", "    return { ...base, decision: 'AUTO_DROP', reasonCodes: ['visualDependent'] }"),
  M('④ 사진 물음 답이 없으면 통과로 지어냄', JUDGE, JUDGE_CHECK,
    "  if (typeof j.readsWithoutPhoto !== 'boolean') return null\n  const readsWithoutPhoto = j.readsWithoutPhoto", '  const readsWithoutPhoto = j.readsWithoutPhoto !== false'),
  M('④ 판정 입력에서 사진 수를 뺌', RUNNER, JUDGE_CHECK, '    imageCount: t.imageCount ?? null,\n', ''),
  M('④ 사진 수 모름을 0 으로 지어냄', JUDGE, JUDGE_CHECK,
    '  return typeof raw === \'number\' && Number.isInteger(raw) && raw >= 0 ? raw : null', '  return typeof raw === \'number\' && Number.isInteger(raw) && raw >= 0 ? raw : 0'),
  M('④ 상세 행의 사진 수를 판정 입력으로 옮기지 않음', JUDGE, JUDGE_CHECK, '    imageCount: imageCountOf(raw.imageCount),\n', ''),
  M('④ 지시문에서 물음 줄을 뺌', RUNNER, JUDGE_CHECK,
    "  '    물음은 하나다: 이 글은 사진 없이, 글만으로 우리 게시판의 글로 읽히는가. 읽히면 true, 아니면 false.',\n", ''),
  M('④ 지시문에서 사진 물음의 참 예 줄을 뺌', RUNNER, JUDGE_CHECK,
    "  '    예(true): 사진이 붙어 있었어도 글이 제 이야기를 다 하는 글(\"김장 40포기 했어요, 허리가 끊어질 것 같네요\"). 🔴 사진 수만으로 false 라 답하지 않는다.',\n", ''),
  M('④ 가입인사 통과 줄 되살림', RUNNER, JUDGE_CHECK,
    "  '    예: \"드라마 보다가 남편이랑 말다툼했어요\" (중심은 부부 사이)',\n",
    "  '    예: \"드라마 보다가 남편이랑 말다툼했어요\" (중심은 부부 사이)',\n  '    🔴 가입인사 · 자기소개 · 등업 양식 글도 LIFE 다. 막지 않는다(AUTO_SEED).',\n"),
  M('④ 캐시 열쇠에서 사진 수를 뺌', RUNNER, JUDGE_CHECK, "|img:${t.imageCount ?? 'null'}", ''),
]

/** 판정 FAIL 줄 — 판정 검사는 ❌ · 발행 검사는 `N PASS · M FAIL`(M ≥ 1) */
const FAIL_LINE = /❌|[1-9]\d* FAIL/
const dir = mkdtempSync(join(tmpdir(), 'judge-v5-mut-'))
const run = (check: string): { code: number; judged: boolean; tail: string } => {
  const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.ops.json', check], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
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

  console.log('\n══ 판정 v6 · 게시판 확정 · 태그 · 사진 물음 변이 시험 (worktree 변경 0 · 판정 FAIL 만 잡힘으로 센다) ══')
  for (const c of [...new Set(MUTATIONS.map((m) => m.check))]) {
    const b = run(c)
    console.log(`  ${b.code === 0 ? '✅' : '🔴'} 기준선 ${c} — exit ${b.code} (${b.tail})`)
    if (b.code !== 0) throw new Error(`기준선이 FAIL 이다 — ${c}`)
  }
  for (const m of MUTATIONS) {
    const path = join(dir, m.file)
    const orig = readFileSync(path, 'utf-8')
    const n = orig.split(m.from).length - 1
    if (n !== 1) { bad += 1; console.log(`  🔴 변이 자리 ${n}곳(정확히 1곳이어야 한다) — ${m.name}`); continue }
    writeFileSync(path, orig.replace(m.from, m.to))
    try {
      const r = run(m.check)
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
