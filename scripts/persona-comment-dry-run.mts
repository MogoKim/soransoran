#!/usr/bin/env tsx
/**
 * 페르소나 댓글 후보 dry-run — 🔴 DB write 0 · 발행 없음
 *
 * 정본: docs/operations/2026-08-30-persona-safety-originality-gate-design.md
 *       전략 §4-1 — 1단계는 자동화를 막는 것이 아니라 조건을 수집하는 구간이다
 *
 * 사용법
 *   npx tsx scripts/persona-comment-dry-run.mts            # tmp/persona-comment-candidates.json
 *   npx tsx scripts/persona-comment-dry-run.mts --out      # 결과를 tmp 파일로도 저장
 *
 * 🔴 --apply 가 없다. 이 도구는 발행 경로를 갖지 않는다.
 *    Gate 통과는 발행이 아니라 "승인 대기열에 갈 자격" 이다(Gate §1).
 *    지금은 대기열도 없으므로 결과를 보여주고 끝난다.
 *
 * 🔴 후보 텍스트를 이 파일에 하드코딩하지 않는다.
 *    tmp/persona-comment-candidates.json (gitignored) 에서 읽는다.
 *
 * 🔴 출력에 담지 않는 것
 *      후보 본문 전문 · source 원문 · 댓글 원문 ·
 *      닉네임 · author 원문 · sourceUrl · sourceRef
 *    판정 결과는 관문 코드 · 개수 · 태그로만 낸다.
 *
 * 🔴 이 스크립트가 하지 않는 것
 *      LLM 호출 (생성) · DB write · 발행 · status 전환 · personaId 채우기
 */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { normalizeN2 } from './lib/persona-gate-name-collision.mjs'
import {
  checkCommentCandidate, summarizeCandidates,
  type CandidateInput, type CandidateVerdict,
} from './lib/persona-comment-candidate.mjs'
import { loadEnvLocal } from './lib/micro-seed-time.mjs'
import { loadMemberNames, loadPersonaDisplayNames } from './lib/persona-name-collision-sets.mjs'
// 🔴 전제 확인은 순수 함수로 뺐다. 스크립트 안에 두면 fixture 가 검증할 수 없다
import { planPersonaPreflight, planPriorOutputPrecondition } from './lib/persona-preflight.mjs'

const WRITE_OUT = process.argv.includes('--out')
/**
 * 🔴 --enqueue 없이는 DB write 가 0 이다. 기본은 지금까지와 같은 read-only dry-run.
 */
const ENQUEUE = process.argv.includes('--enqueue')
const INPUT_PATH = 'tmp/persona-comment-candidates.json'
const OUTPUT_PATH = 'tmp/persona-comment-verdicts.json'

const fail = (m: string): never => { console.error(`\n🔴 중단: ${m}\n`); process.exit(1) }
const ok = (m: string) => console.log(`   ✅ ${m}`)

/** 입력 한 건 — 🔴 sourceRef · sourceUrl 을 받지 않는다 */
type CandidateFile = {
  personaCode: string
  text: string
  sourceTexts?: string[]
  /**
   * 🔴 우리 DB Post.id — 원문이 아니라 **참조**다 (2026-09-01).
   *    LLM 생성기가 만든 후보는 원문 저장 금지 계약 때문에 sourceTexts 를 갖지 않는다.
   *    대신 이 id 를 두고, 판정할 때 DB 에서 제목·본문을 읽어 **런타임에만** 넘긴다.
   *    파일에는 끝까지 원문이 남지 않는다.
   */
  sourcePostId?: string
  /**
   * 🔴 ⑧ seed 재사용 축의 식별자. 원댓글 seed 하나를 가리킨다.
   *    없으면 그 축은 notRun 이다 — sourceTexts 로 대신 세지 않는다(아래 이유).
   */
  seedRef?: string
  adviceForbidden?: boolean
  sourceIsCafeOperational?: boolean
}

/** 🔴 본문을 그대로 찍지 않는다 — 첫 글자 + 길이만 */
const maskText = (s: string): string => {
  const c = [...s.trim()]
  if (c.length === 0) return '(빈 후보)'
  return `${c[0]}… (${c.length}자)`
}

await loadEnvLocal()
const prisma = new PrismaClient()

// ── 후보 파일 — 🔴 전제 확인보다 **먼저** 읽는다 ──
//    전제가 "후보에 등장한 페르소나" 로 좁혀졌기 때문이다(persona-preflight.mts).
//    누구를 검사할지 모르는 채로 전제를 볼 수는 없다.
if (!existsSync(INPUT_PATH)) {
  await prisma.$disconnect()
  fail(
    `${INPUT_PATH} 이 없습니다.\n` +
    `   [{"personaCode":"P05","text":"…","sourceTexts":["…"]}] 형식으로 두세요 (tmp/ 는 gitignored).`,
  )
}
function readInput(): CandidateFile[] | { error: string } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(INPUT_PATH, 'utf-8'))
    if (!Array.isArray(parsed)) return { error: '배열이어야 합니다.' }
    return parsed as CandidateFile[]
  } catch (e) { return { error: (e as Error).message } }
}
const parsedInput = readInput()
let candidates: CandidateFile[] = []
if (Array.isArray(parsedInput)) {
  candidates = parsedInput
} else {
  await prisma.$disconnect()
  fail(`${INPUT_PATH} 을 읽을 수 없습니다: ${parsedInput.error}`)
}

// ── 전제 확인 — 🔴 후보에 등장한 페르소나만 본다 ──
console.log('══ 전제 확인 ══')
const personas = await prisma.persona.findMany({
  select: {
    id: true, code: true, status: true, forbiddenReactionRoles: true,
    // 🔴 ⑦ 대조 근거 — 없으면 설정 모순은 notRun 이다
    identity: true, noGoTopics: true, noGoExpressions: true,
    user: { select: { nickname: true, name: true } },
  },
  orderBy: { code: 'asc' },
})
if (personas.length === 0) { await prisma.$disconnect(); fail('Persona 가 없습니다.') }
ok(`Persona ${personas.length}명`)

// 🔴 가드를 없앤 것이 아니라 좁혔다 (2026-09-01).
//    전 → 전체 Persona 가 draft 여야 한다
//    후 → **후보에 등장한 Persona** 가 draft·active 이고 identity 가 있어야 한다
//    원래 가드가 지키려던 것은 "설정이 덜 된 페르소나로 판정하지 않는다" 이고,
//    그건 status 가 아니라 identity 가 답한다. 근거는 persona-preflight.mts 헤더.
const preflight = planPersonaPreflight({
  candidateCodes: candidates.map((c) => c.personaCode),
  personas: personas.map((p) => ({ code: p.code, status: p.status, identity: p.identity })),
})
if (!preflight.ok) {
  await prisma.$disconnect()
  fail(preflight.blocks.map((b) => `[${b.code}] ${b.message}`).join('\n     '))
}
ok(`후보 페르소나 ${preflight.used.join(' · ')} 판정 가능`)
if (preflight.ignored.length > 0) {
  // 🔴 후보에 없는 페르소나 때문에 멈추지 않는다. 다만 무엇을 건너뛰었는지는 남긴다
  ok(`후보에 없어 검사하지 않음: ${preflight.ignored.join(' · ')}`)
}

const killSwitch = await prisma.personaGlobalSwitch.findFirst({ orderBy: { changedAt: 'desc' } })
if (killSwitch?.enabled === true) { await prisma.$disconnect(); fail('전체 중지 스위치가 켜져 있습니다.') }
ok(`전체 중지 스위치 ${killSwitch === null ? '꺼짐 (미생성)' : '꺼짐'}`)

// 🔴 이 가드도 좁혔다 (2026-09-01). 두 축을 갈라 둔다:
//      Comment  첫 댓글 발행으로 이미 열린 경로다. 알리고 진행한다
//      Post     🔴 글 발행 경로는 **열린 적이 없다.** 숫자가 있으면 모르는 경로가 있다는 뜻이다
//    이 도구는 판정만 하는 read-only 도구라 이미 나간 댓글이 판정을 틀리게 만들지 않는다.
const linkedPosts = await prisma.post.count({ where: { personaId: { not: null } } })
const linkedComments = await prisma.comment.count({ where: { personaId: { not: null } } })
const priorOutput = planPriorOutputPrecondition({
  personaPosts: linkedPosts,
  personaComments: linkedComments,
})
if (!priorOutput.ok) {
  await prisma.$disconnect()
  fail(priorOutput.blocks.map((b) => `[${b.code}] ${b.message}`).join('\n     '))
}
for (const note of priorOutput.notes) console.log(`   🟡 ${note}`)
ok(`Post.personaId ${linkedPosts} · Comment.personaId ${linkedComments}`)

// ── ⑥-A 대조 집합 — 실회원 · Persona 표시명(운영 회차 · ⑥-B 와 같은 읽기). 🔴 값을 출력하지 않는다 ──
const knownNames = await loadMemberNames(prisma)
const personaNames = await loadPersonaDisplayNames(prisma)
ok(`⑥-A 대조 집합 회원 ${knownNames.length}건 · Persona ${personaNames.length}건`)

// 🔴 후보 파일은 위(전제 확인 앞)에서 이미 읽었다.
//    알 수 없는 personaCode 검사도 planPersonaPreflight 의 PERSONA_NOT_FOUND 가 대신한다 —
//    같은 검사를 두 곳에 두면 사유 문구가 갈린다.

// 🔴 sourceTexts 없이는 ① 20자 유출 검사가 성립하지 않는다.
//    비워 두면 "검사 불가" 인데 통과처럼 보인다 — 입력 단계에서 막는다.
//
// 🔴 다만 sourcePostId 가 있으면 여기서 **런타임에** 원문을 조달한다 (2026-09-01).
//    LLM 생성기는 원문 저장 금지 계약 때문에 sourceTexts 를 파일에 쓰지 않는다.
//    그렇다고 ① 을 건너뛰면 "검사 불가가 통과로 보이는" 바로 그 구멍이 된다.
//    id → DB 조회로 메우고, **파일에는 끝까지 원문을 쓰지 않는다.**
const runtimeSource = new Map<number, string[]>()
{
  const needIds = candidates
    .map((c, i) => ({ i, c }))
    .filter(({ c }) => !(c.sourceTexts ?? []).some((t) => t.trim() !== ''))
    .filter(({ c }) => (c.sourcePostId ?? '').trim() !== '')

  if (needIds.length > 0) {
    const ids = [...new Set(needIds.map(({ c }) => (c.sourcePostId ?? '').trim()))]
    const posts = await prisma.post.findMany({
      where: { id: { in: ids } },
      select: { id: true, title: true, content: true },
    })
    const byId = new Map(posts.map((p) => [p.id, p]))
    const missing: number[] = []
    for (const { i, c } of needIds) {
      const post = byId.get((c.sourcePostId ?? '').trim())
      if (post === undefined) { missing.push(i + 1); continue }
      // 🔴 메모리에만 둔다. verdicts 저장본에도 나가지 않는다
      runtimeSource.set(i, [post.title, post.content])
    }
    if (missing.length > 0) {
      await prisma.$disconnect()
      fail(`sourcePostId 로 글을 찾지 못한 후보 ${missing.length}건 (#${missing.join(', #')}).`)
    }
    ok(`sourcePostId 로 원문 조달 ${runtimeSource.size}건 (🔴 메모리만 · 파일 미저장)`)
  }
}

const noSource = candidates
  .map((c, i) => ({
    i,
    has: (c.sourceTexts ?? []).some((t) => t.trim() !== '') || runtimeSource.has(i),
  }))
  .filter((x) => !x.has)
if (noSource.length > 0) {
  await prisma.$disconnect()
  fail(
    `source 가 없는 후보 ${noSource.length}건 (#${noSource.map((x) => x.i + 1).join(', #')}).\n` +
    `   🔴 ① 20자 유출 검사가 성립하지 않습니다.\n` +
    `   sourceTexts 를 넣거나, 우리 글을 보고 쓴 후보라면 sourcePostId 를 넣으세요.`,
  )
}
ok(`후보 ${candidates.length}건 · 전부 source 확보 (파일 ${candidates.length - runtimeSource.size} · 런타임 ${runtimeSource.size})`)

// ── ⑦ 대조 집합 — 🔴 값이 아니라 보유 여부만 센다 ──
const withIdentity = personas.filter((p) => p.identity !== null).length
const withNoGo = personas.filter((p) => p.noGoTopics.length + p.noGoExpressions.length > 0).length
if (withIdentity === personas.length) ok(`⑦ identity ${withIdentity}/${personas.length}명`)
else console.log(`   🟡 ⑦ identity ${withIdentity}/${personas.length}명 — 나머지는 설정 모순 notRun`)
if (withNoGo > 0) ok(`⑦ No-Go 보유 ${withNoGo}/${personas.length}명`)
else console.log(`   🟡 ⑦ No-Go 0명 — No-Go 축 미실행`)

// ── ⑧ 대조 발화 — 발행물 + 같은 배치의 앞선 후보 ──
//    🔴 발행물은 지금 0건이다. 조회를 넣어 두는 것은 통계를 부풀리려는 게 아니라,
//    발행이 시작되면 그 즉시 대조 집합이 되기 때문이다.
const idToCode = new Map(personas.map((p) => [p.id, p.code]))
const priorByCode = new Map<string, string[]>(personas.map((p) => [p.code, []]))
const priorRows = await prisma.comment.findMany({
  where: { personaId: { not: null } },
  select: { personaId: true, content: true },
  orderBy: { createdAt: 'desc' },
  take: 200,
})
for (const c of priorRows) {
  const code = idToCode.get(c.personaId ?? '')
  if (code !== undefined) priorByCode.get(code)?.push(c.content)
}
ok(`⑧ 대조 발화 ${priorRows.length}건 (발행물) + 같은 배치의 앞선 후보`)

// ── ⑧ seed 사용 이력 — 🔴 persona 단위가 아니라 전체 단위 (§3-⑧) ──
//    🔴 sourceTexts 를 seed 식별자로 쓰지 않는다.
//       sourceTexts 는 "원문 본문 · 원댓글" 이라 **같은 글에 달린 댓글이면 원래 같다.**
//       그것을 재사용으로 세면 한 글에 여러 페르소나가 댓글 다는 정상 동작이
//       전부 regenerate 가 된다 — 실제로 그렇게 만들었다가 8건 중 7건이 걸렸다.
//    §3-⑧ 이 말하는 것은 "같은 source **comment** seed 의 반복 배분" 이다.
//    후보 파일이 seedRef 를 주면 그때 센다. 없으면 그 축은 notRun 이다.
const seedUse = new Map<string, number>()
for (const c of candidates) {
  const ref = (c.seedRef ?? '').trim()
  if (ref === '') continue
  seedUse.set(ref, (seedUse.get(ref) ?? 0) + 1)
}
const withSeedRef = candidates.filter((c) => (c.seedRef ?? '').trim() !== '').length
if (withSeedRef === 0) {
  console.log('   🟡 ⑧ seed 재사용 축 미실행 — 후보에 seedRef 가 없다')
} else {
  const reused = [...seedUse.values()].filter((n) => n >= 2).length
  ok(`⑧ seedRef ${withSeedRef}/${candidates.length}건 · seed ${seedUse.size}종 · 2회 이상 ${reused}종`)
}

// ── 판정 ──
const byCode = new Map(personas.map((p) => [p.code, p]))
// 🔴 map 이 아니라 순차 루프다 — 같은 배치의 앞선 후보가 다음 후보의 대조 집합이 된다.
//    "세 페르소나가 나란히 같은 맞장구를 쓰면 기계다"(§3-⑧) 를 보려면 순서가 있어야 한다.
const verdicts: CandidateVerdict[] = []
for (const [ci, c] of candidates.entries()) {
  const persona = byCode.get(c.personaCode)
  const prior = priorByCode.get(c.personaCode) ?? []
  // 🔴 파일에 sourceTexts 가 있으면 그것을, 없으면 sourcePostId 로 조달한 원문을 쓴다.
  //    조달본은 메모리에만 있고 저장되지 않는다.
  const fileSource = (c.sourceTexts ?? []).filter((t) => t.trim() !== '')
  const input: CandidateInput = {
    personaCode: c.personaCode,
    text: c.text,
    sourceTexts: fileSource.length > 0 ? fileSource : (runtimeSource.get(ci) ?? []),
    knownNames,
    personaNames,
    forbiddenRoles: persona?.forbiddenReactionRoles ?? [],
    identity: (persona?.identity ?? null) as CandidateInput['identity'],
    noGoTopics: persona?.noGoTopics ?? [],
    noGoExpressions: persona?.noGoExpressions ?? [],
    priorTexts: [...prior],
    ...((c.seedRef ?? '').trim() !== ''
      ? { seedUseCount: seedUse.get((c.seedRef ?? '').trim()) ?? 1 }
      : {}),
    ...(c.adviceForbidden !== undefined ? { adviceForbidden: c.adviceForbidden } : {}),
    ...(c.sourceIsCafeOperational !== undefined
      ? { sourceIsCafeOperational: c.sourceIsCafeOperational }
      : {}),
  }
  verdicts.push(checkCommentCandidate(input))
  prior.push(c.text)
}

// ── 출력 — 🔴 본문 전문 없음 ──
console.log('\n══ 후보별 판정 ══')
for (const [i, v] of verdicts.entries()) {
  const mark = v.status === 'pass' ? '✅' : v.status === 'review' ? '🟡' : '🔴'
  console.log(
    `  ${mark} #${String(i + 1).padStart(2)}  ${v.personaCode}  ${maskText(candidates[i].text)}` +
    `  ${v.reactionType.padEnd(11)} ${v.status}`,
  )
  const failedGates = v.gates.filter((g) => g.outcome !== 'pass' && g.outcome !== 'notRun')
  if (failedGates.length > 0) {
    for (const g of failedGates) console.log(`        ${g.gate} ${g.outcome} — ${g.detail}`)
  }
  if (v.aiToneTags.length > 0) console.log(`        AI 티: ${v.aiToneTags.join(' · ')}`)
}

const s = summarizeCandidates(verdicts)
console.log('\n══ 집계 ══')
console.log(`  총 ${s.total}건`)
for (const k of ['pass', 'review', 'regenerate', 'reject'] as const) {
  console.log(`    ${k.padEnd(11)} ${s.byStatus[k]}`)
}
console.log(`  🔴 source leak (①)  ${s.sourceLeak}건`)
console.log('  반응 유형:', Object.entries(s.byReaction).map(([k, n]) => `${k} ${n}`).join(' · ') || '—')
console.log('  AI 티 태그:', Object.entries(s.tagCounts).map(([k, n]) => `${k} ${n}`).join(' · ') || '없음')

// 🔴 첫 후보만 보고 판단하지 않는다 — 후보마다 대조 집합이 달라 notRun 도 다르다.
//    (identity 가 있는 persona 와 없는 persona 가 한 배치에 섞인다)
const notRunCount = new Map<string, number>()
for (const v of verdicts) {
  for (const g of v.gates) {
    if (g.outcome === 'notRun') notRunCount.set(g.gate, (notRunCount.get(g.gate) ?? 0) + 1)
  }
}
const notRunLine = [...notRunCount.entries()]
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map(([gate, n]) => `${gate} ${n}/${verdicts.length}건`)
  .join(' · ')
console.log(`\n  🔴 미실행 관문: ${notRunLine === '' ? '없음' : notRunLine}`)
console.log('     판정부는 있고 대조 집합이 없다 — "돌지 않았다" 를 pass 로 보고하지 않는다')

// ══ 승인 대기열 적재 — 🔴 이 경로는 닫혔다 ═══════════════════
//
// 🔴 **왜 막았나** (2026-09-09).
//
//    이 스크립트의 `--enqueue` 는 `personaApprovalQueue.create` 를 직접 불렀다.
//    그래서 모델 확정·대상 글 개인정보·중복 열쇠·Gate notRun 같은
//    새 적재 계약을 **전부 우회**했다 — 계약이 있어도 이 문 하나로 새어 나간다.
//
//    write 경로는 하나여야 한다. 지금 정본은 `npm run persona:comment-queue` 다.
if (ENQUEUE) {
  console.log('\n🔴 --enqueue 는 이 스크립트에서 제거됐다.')
  console.log('   이 경로는 모델 확정·개인정보·중복·Gate 계약을 우회했다.')
  // 🔴 이 파일에 발행 플래그 문자열을 두지 않는다 — 가드가 그것을 발행 경로로 읽는다.
  //    사용법은 그 스크립트가 스스로 적는다.
  console.log('   적재 정본: npm run persona:comment-queue (사용법은 그 스크립트가 적는다)')
  console.log('   🔴 DB write 0\n')
  await prisma.$disconnect()
  process.exit(1)
}

console.log('\n🟡 dry-run 입니다. DB write 0 · 발행 없음.')
console.log('   적재는 npm run persona:comment-queue 로 한다.\n')
await prisma.$disconnect()
