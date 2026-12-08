#!/usr/bin/env tsx
/**
 * 🔴 새 묶음 voiceBand 상한 — 말투 배정(`planAppendOnlyBundles` ③′)이 판정과 **같은 식**으로 고르는가 (2026-11-23 · wave8)
 *
 *   npm run persona:voice-band-cap-check
 *
 * 🔴 합성 문장만 쓴다(실제 말뭉치 · 근거 0) · 임시 HOME · DB 0 · provider 0 · 네트워크 0
 *
 *   ⓪ 같은 정의 — 밴드 · 상한 · 문체 거리 · seed 공유를 판정 쪽에서 가져온다(복제 0) · 합성 문체가 뜻한 대로 잰다
 *   ① 상위 순위가 한 밴드로 몰리면 상한까지만 그 밴드 — wave8 모양(보통 33/43 → 30) · 상한 안이면 바이트 그대로
 *   ② 교체 후보가 판정에 걸리면 건너뛴다 — 운영 묶음과 가까움 · 뒤 자리와 가까움 · seed 공유 → 통과하는 다음 순위
 *   ③ 기존 묶음 불변 — 운영 · 정본에서 받은 새 자리 · 동결 세대 · 기록 뒤 운영 60명 배정(`stableAssignment`)
 *   ④ 바꿀 화자가 모자라면 — 빈 자리 없이 원래 묶음을 두고, 판정과 같은 코드(BATCH_MONOCULTURE)로 기록을 막는다
 *   ⑤ 처음 자리도 판정과 같은 식(②′) — 운영 · 앞 자리와 가까운 보충 자리만 다시 앉힌다 · 한 자리를 빼도 밀리지 않는다
 *   ⑥ 집단 상한도 판정과 같은 식(①′ · 12-05 wave10) — 기존 보통 101/169 · 새 묶음 보통 28/40 → 24 · 측정 = 기록이 같은 기존 집단을 넘긴다
 *   🔴 판정을 통과하던 입력의 배정 바이트는 ②′ 전과 같다(PINNED_BEFORE — 기존 세대 v1~v3 모양 포함)
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import type { AutogenBlockCode, AutogenCandidate, Cadence } from '../src/lib/persona-autogen'
import type { VoiceReferenceBundle } from '../src/lib/persona-voice-reference'
import type { LocalComment } from './lib/persona-reference-store.mjs'

// 🔴 모듈을 읽기 전에 HOME 을 고정한다 — 정본 자산 경로(REFERENCE_DIR)가 import 시점에 정해진다
const home = mkdtempSync(join(tmpdir(), 'persona-voice-band-cap-'))
process.env.HOME = home
const repoRoot = process.cwd()

const { REFERENCE_DIR, REFERENCE_CORPUS_FILE, REFERENCE_MANIFEST_FILE, ASSET_VERSION } = await import('../src/lib/persona-reference-asset')
const { COHORTS, PRODUCTION_PERSONA_CODES, RUNNABLE_COHORTS } = await import('../src/lib/persona-cohort')
const { styleOf } = await import('../src/lib/persona-voice-reference')
const { voiceBandOfBundle, voiceCoreFromBundle } = await import('../src/lib/persona-autogen')
const { readLengthBand } = await import('../src/lib/original-post-persona-match')
const {
  axisCounts, BATCH_MIN_SIZE, BATCH_SHARE_MAX, diversitySubjectOf, expansionFixtureComparisonInputs, judgeExpansionFixtureScope,
  judgePopulationDiversity, populationExistingSubjects, POPULATION_SHARE_MAX,
} = await import('../src/lib/persona-expansion')
const { parsePoolDoc } = await import('../src/lib/persona-pool-card')
const {
  carriesExperience, loadCanonAsset, planAppendOnlyBundles, planBundles, referenceSeedShareCount, stableAssignment,
} = await import('./lib/persona-reference-store.mjs')
const { planSupplementSnapshot } = await import('./lib/persona-reference-supplement-plan.mjs')
const { assignmentDigest, writeSupplementSnapshot } = await import('./lib/persona-reference-supplement-store.mjs')
const { judgeAutogenBatch, voicePoolFor } = await import('./lib/persona-autogen.mjs')
const { judgeExpansionBatch, loadExpansionFixture } = await import('./lib/persona-expansion-gate.mjs')
const { PERSONA_POOL_DOC } = await import('./lib/voice-runtime.mjs')

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
/**
 * 🔴 처음 자리 문체 거리 확인(②′ · 2026-12-02)을 더하기 **전** 코드로 잰 배정 바이트 — 판정을 통과하던 입력에서는 한 바이트도 바뀌지 않는다.
 *    (기존 세대 v1~v3 를 세운 입력은 전부 VOICE_TOO_CLOSE 0 으로 통과했다 — 같은 입력이면 같은 묶음이 나와야 한다)
 */
const planBytes = (m: ReadonlyMap<string, VoiceReferenceBundle>): string =>
  createHash('sha256').update(JSON.stringify([...m].sort((a, b) => a[0].localeCompare(b[0])))).digest('hex').slice(0, 16)
const PINNED_BEFORE: Record<string, string> = {
  '②': '41832350f14791c9', '①': '2f6e4d5d63e757eb', '③-정본': 'd01b493750692fac', '③-prev': 'e23ae9ee28ad05bf',
  '③-next': 'cd8d275c918a8c6c', '④-none': 'e38cfe0de97d7390', '④-close': 'e38cfe0de97d7390', '④-partial': '46c3222715584e26',
  'v1': '0669c5e24c1981ba', 'v2': 'a9e3798382b43723', 'v3': 'c26eb7bfa7fded99',
}
const pinned = (key: string, actual: string): void => {
  console.log(`     배정 바이트 ${key} ${actual}`)
  check(`🔴 처음 자리 확인 전과 같은 배정 바이트 — ${key}`, PINNED_BEFORE[key] === actual, `${actual} ≠ ${PINNED_BEFORE[key]}`)
}

// ─────────────────────────────────────────────────────────
// 합성 문체 — 🔴 말버릇 좌표를 정확히 정해 문장을 만든다(내용은 뜻 없는 맞장구뿐)
// ─────────────────────────────────────────────────────────
type Band = '짧게' | '보통' | '길게'
/** len 글자 수 · j 자모 웃음 수 · k 꾸밈 수 · q 물음표 · y 요 끝 — `styleOf` 의 축 그대로 */
type Style = { len: number; j: number; k: number; q: boolean; y: boolean }
/**
 * 🔴 밴드마다 말버릇 조합을 나눈다 — 밴드가 다르면 조합도 달라 문체 거리가 0.04 이상 떨어진다.
 *    같은 조합은 길이가 20자 이상 떨어진다(거리 0.0167). 운영 기준(0.01)은 아래 PAIR 한 쌍이 정한다 — 나머지는 전부 그보다 멀다.
 */
const LEVELS: Record<Band, readonly number[]> = { 짧게: [24], 보통: [26, 46, 66], 길게: [80, 100, 120, 140, 160, 180, 200] }
const grid = (q: boolean, ys: readonly boolean[]): Omit<Style, 'len'>[] =>
  ys.flatMap((y) => [0, 1, 2, 3, 4].flatMap((j) => [0, 1, 2, 3].map((k) => ({ j, k, q, y }))))
const COMBOS: Record<Band, readonly Omit<Style, 'len'>[]> = { 짧게: grid(true, [true, false]), 보통: grid(false, [true]), 길게: grid(false, [false]) }
/** 한 세계 안에서 겹치지 않는 문체를 차례로 준다 */
const allocator = (): ((band: Band) => Style) => {
  const used: Record<Band, number> = { 짧게: 0, 보통: 0, 길게: 0 }
  return (band) => {
    const n = used[band]
    used[band] = n + 1
    const len = LEVELS[band][Math.floor(n / COMBOS[band].length)]
    if (len === undefined) throw new Error(`합성 ${band} 문체가 모자란다 (${n})`)
    return { ...COMBOS[band][n % COMBOS[band].length]!, len }
  }
}
/** 🔴 운영 기준 쌍 — 서로 0.01 떨어진 운영 묶음 둘(물음표 + 긴 길이 — 어느 밴드 조합과도 멀다) */
const PAIR_A: Style = { len: 180, j: 0, k: 0, q: true, y: true }
const PAIR_B: Style = { ...PAIR_A, len: 192 }
/** 🔴 반례용 — 같은 말버릇 · 길이만 조금 다른 문체(거리 < 운영 기준) */
const near = (s: Style, dLen: number): Style => ({ ...s, len: s.len + dLen })

const textOf = (s: Style, tag: string): string => {
  const tail = `${'ㅋ'.repeat(s.j)}${'♡'.repeat(s.k)} 그렇네${s.y ? '요' : ''}${s.q ? '?' : '.'}`
  const room = s.len - tag.length - [...tail].length
  if (room < 1) throw new Error(`합성 문장 ${tag} — 길이 ${s.len} 이 너무 짧다`)
  return `${tag}${` ${'정말 '.repeat(Math.ceil(room / 3))}`.slice(0, room)}${tail}`
}
/** `tag` 는 문장 머리 — 화자 id 가 정본 자산 모양(12자 hex)이라 길 때만 따로 준다 */
type Speaker = { id: string; tag?: string; style: Style; shared?: string }
const rowsOf = (sp: Speaker): LocalComment[] => {
  const texts = [0, 1, 2].map((i) => textOf(sp.style, `${sp.tag ?? sp.id}-${i}`))
  // 🔴 seed 공유 반례 — 다른 화자의 댓글 하나를 같이 가진다
  if (sp.shared !== undefined) texts[0] = sp.shared
  return texts.map((text) => ({ speakerId: sp.id, text }))
}
const rowsAll = (sps: readonly Speaker[]): LocalComment[] => sps.flatMap(rowsOf)
const speakersOf = (prefix: string, bands: readonly Band[], next: (b: Band) => Style): Speaker[] =>
  bands.map((band, i) => ({ id: `${prefix}${String(i).padStart(3, '0')}`, style: next(band) }))

type Plan = ReturnType<typeof planAppendOnlyBundles>
const bandOf = (b: VoiceReferenceBundle | undefined): string => (b === undefined ? '없음' : voiceBandOfBundle(b) ?? '없음')
const countBands = (byCode: ReadonlyMap<string, VoiceReferenceBundle>, codes: readonly string[]): Record<string, number> =>
  codes.reduce((m: Record<string, number>, c) => { const k = bandOf(byCode.get(c)); m[k] = (m[k] ?? 0) + 1; return m }, {})
const texts = (b: VoiceReferenceBundle | undefined): string[] => (b?.comments ?? []).map((c) => c.text)
/** ③ 만 쓰던 옛 배정 — 상위 N 을 코드순 자리에 그대로 */
const legacyOf = (extraRows: readonly LocalComment[], codes: readonly string[]): Map<string, VoiceReferenceBundle> =>
  new Map(planBundles({ rows: extraRows, personaCodes: codes }).bundles.map((b) => [b.personaCode, b]))

// ── 판정 재료 — 승인 d50 fixture 의 생활사 · creative(이름 · 원문 아님) ──
const D50 = loadExpansionFixture(repoRoot, 'scripts/__fixtures__/persona-expansion-d50.json')
if (!D50.ok) throw new Error(`d50 fixture: ${D50.problems.join(' / ')}`)
const FX = D50.fixture
const D50_CODES = FX.candidates.map((c) => c.code)
const fxOf = (code: string) => FX.candidates.find((c) => c.code === code)!
const CAD: Cadence = { dailyCap: 3, weeklyCap: 12, silenceRate: 0.3, activityRhythm: { activeHours: [[10, 13], [21, 23]], burstiness: 0.3, weekdayBias: 0.5 } }
const pool = parsePoolDoc(readFileSync(PERSONA_POOL_DOC, 'utf-8'))
// 🔴 wave8 때의 운영 = wave8 의 선행 회차 코드 합(60). universe − wave8 로 세면 뒤 회차가 들어올 때마다 늘어난다
const PRIOR_CODES = COHORTS['wave8-d50'].requires.flatMap((id) => [...COHORTS[id].codes])

/** 🔴 판정 그대로(`judgeAutogenBatch` ③) — 운영 묶음 + 새 자리에서 VOICE_TOO_CLOSE · VOICE_SPEAKER_DUPLICATE 가 나는 코드 */
const voiceVerdict = (byCode: ReadonlyMap<string, VoiceReferenceBundle>, codes: readonly string[], production: readonly VoiceReferenceBundle[]) => {
  const all = new Map<string, VoiceReferenceBundle>([
    ...production.map((b) => [b.personaCode, b] as const), ...codes.map((c) => [c, { ...byCode.get(c)!, personaCode: c }] as const),
  ])
  const cands: AutogenCandidate[] = codes.map((code) => {
    const f = fxOf(code)
    return {
      code, life: f.life, creative: f.creative,
      voice: { bundle: all.get(code)!, seedShareCount: referenceSeedShareCount(all, code) },
      cadence: CAD, binding: { accountCount: 0, providerId: null }, displayName: { name: f.displayName, gate: 'pass' },
    }
  })
  const r = judgeAutogenBatch(cands, { takenCodes: new Set(), existingCards: [], productionBundles: production })
  const blocked = (b: AutogenBlockCode): string[] => r.verdicts.filter((v) => v.blocks.includes(b)).map((v) => v.code)
  return { tooClose: blocked('VOICE_TOO_CLOSE'), dup: blocked('VOICE_SPEAKER_DUPLICATE'), baseline: r.voiceBaseline }
}
/** 🔴 판정 그대로(`judgePopulationDiversity`) — 묶음 voiceBand 단일 품종 문제만 */
const bandProblems = (byCode: ReadonlyMap<string, VoiceReferenceBundle>, codes: readonly string[]) =>
  judgePopulationDiversity({
    existing: [],
    batch: codes.map((c) => diversitySubjectOf(c, fxOf(c).life, fxOf(c).creative, byCode.has(c) ? voiceBandOfBundle(byCode.get(c)!) : null)),
  }).problems.filter((p) => p.rule === 'BATCH_MONOCULTURE' && p.detail.startsWith('묶음 voiceBand='))

// ── 순수 세계 공통 — 운영 3명(정본) · 기준 쌍 + 먼 하나 ──
const pureWorld = () => {
  const next = allocator()
  const canon: Speaker[] = [{ id: 'c000', style: PAIR_A }, { id: 'c001', style: PAIR_B }, { id: 'c002', style: next('길게') }]
  return { next, canon, canonRows: rowsAll(canon), PROD: ['P01', 'P02', 'P03'] as const }
}
const operatingOf = (plan: Plan, codes: readonly string[]): VoiceReferenceBundle[] => codes.map((c) => plan.byCode.get(c)!)

try {
  console.log('\n══ 새 묶음 voiceBand 상한 — 배정이 판정과 같은 식으로 고른다 ══\n')

  // ─────────────────────────────────────────────────────────
  console.log('⓪ 같은 정의 · 합성 문체')
  // ─────────────────────────────────────────────────────────
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const storeSrc = strip(readFileSync('scripts/lib/persona-reference-store.mts', 'utf-8'))
  const capSrc = storeSrc.slice(storeSrc.indexOf('function capNewVoiceBands'))
  check('🔴 배정은 판정의 정의를 가져온다 — 상한 batchMonocultureProblem · 집단 populationAxisProblem · 밴드 voiceBandOfBundle · 문체 거리 voiceSeparationBaseline/voiceTooClose · seed referenceSeedShareCount',
    /import \{ batchMonocultureProblem, populationAxisProblem \} from '\.\.\/\.\.\/src\/lib\/persona-expansion'/.test(storeSrc)
    && /import \{ voiceBandOfBundle \} from '\.\.\/\.\.\/src\/lib\/persona-autogen'/.test(storeSrc)
    && /voiceSeparationBaseline, voiceTooClose,/.test(storeSrc)
    && ['batchMonocultureProblem(', 'populationAxisProblem(', 'voiceBandOfBundle(', 'voiceSeparationBaseline(', 'voiceTooClose(', 'referenceSeedShareCount('].every((f) => capSrc.includes(f)))
  check('🔴 배정에 문턱 · 밴드 · 거리 식을 다시 적지 않는다(0.7 · 0.6 · BATCH_SHARE_MAX · POPULATION_SHARE_MAX · readLengthBand · styleDistance · judgeVoiceSeparation 0)',
    !/0\.7\b|0\.6\b|BATCH_SHARE_MAX|POPULATION_SHARE_MAX|BATCH_MIN_SIZE|readLengthBand\(|styleDistance\(|judgeVoiceSeparation\(/.test(capSrc))
  const gateSrc = strip(readFileSync('scripts/lib/persona-expansion-gate.mts', 'utf-8'))
  const autogenSrc = strip(readFileSync('scripts/lib/persona-autogen.mts', 'utf-8'))
  const expSrc = strip(readFileSync('src/lib/persona-expansion.ts', 'utf-8'))
  check('🔴 판정도 같은 정의를 쓴다 — 다양성 판정 밴드 · VOICE_TOO_CLOSE · BATCH_MONOCULTURE',
    /voiceBandOfBundle\(v\.bundle\)/.test(gateSrc) && !/readLengthBand\(voiceCoreFromBundle/.test(gateSrc)
    && /voiceSeparationBaseline\(ctx\.productionBundles\)/.test(autogenSrc) && /voiceTooClose\(mine, others, voiceBaseline\)/.test(autogenSrc)
    && /const p = batchMonocultureProblem\(t\)/.test(expSrc)
    && /const p = populationAxisProblem\(\{/.test(expSrc) && !/t\.share <= POPULATION_SHARE_MAX/.test(expSrc))
  // 🔴 만든 것과 연결된 것은 다르다 — 측정 · 기록이 같은 정의의 기존 집단을 배정에 넘기고, 판정도 그 정의로 센다
  const expCliSrc = strip(readFileSync('scripts/persona-expansion.mts', 'utf-8'))
  const buildSrc = strip(readFileSync('scripts/persona-reference-supplement-build.mts', 'utf-8'))
  const planSrc = strip(readFileSync('scripts/lib/persona-reference-supplement-plan.mts', 'utf-8'))
  check('🔴 집단 상한 연결 — 판정 기존 집단 = populationExistingSubjects · 측정(voicePoolFor) · 기록(planSupplementSnapshot)이 같은 함수로 센 값을 넘긴다',
    /existing: populationExistingSubjects\(\{ cards: input\.existingCards, productionCodes: input\.productionCodes \}\)/.test(gateSrc)
    && /const populationExisting = populationExistingSubjects\(\{ cards: existingCards, productionCodes: baselineCodes \}\)/.test(expCliSrc)
    && /populationVoiceBands: axisCounts\(populationExisting, 'voiceBand'\)/.test(expCliSrc) && /^\s+existingCards,\n\s+productionCodes: baselineCodes,/m.test(expCliSrc)
    && /populationVoiceBands: axisCounts\(populationExisting, 'voiceBand'\)/.test(buildSrc)
    && /populationExistingSubjects\(\{\n\s+cards: pool\.cards, productionCodes: PRODUCTION_PERSONA_CODES\.filter\(\(code\) => !newCodeSet\.has\(code\)\),/.test(buildSrc)
    && /populationVoiceBands: input\.populationVoiceBands/.test(planSrc) && /populationVoiceBands: input\.populationVoiceBands/.test(autogenSrc)
    && /population: input\.populationVoiceBands,/.test(storeSrc))
  check(`문턱은 판정 상수 그대로 — 묶음 ${BATCH_MIN_SIZE}명 이상 · ${BATCH_SHARE_MAX * 100}% 초과`, BATCH_MIN_SIZE === 5 && BATCH_SHARE_MAX === 0.7)
  const probe = allocator()
  const samples: Style[] = [...(['짧게', '보통', '길게'] as const).flatMap((b) => [probe(b), probe(b)]), PAIR_A, PAIR_B, near(PAIR_A, 4)]
  const exact = samples.every((s) => {
    const t = textOf(s, 'x000-0')
    const st = styleOf(t)
    return [...t].length === s.len && st.len === Math.min(1, s.len / 200) && st.question === (s.q ? 1 : 0) && st.jamo === s.j / 4
      && st.deco === s.k / 3 && st.yo === (s.y ? 1 : 0) && st.sentences === 0.25
  })
  check('준비 — 합성 문장의 말버릇 좌표가 뜻한 그대로 잰다(글자 수 · 물음표 · 자모 · 꾸밈 · 요 · 문장 수)', exact)
  check('준비 — 합성 문장은 경험형이 아니다(안전 원문으로 센다)', samples.every((s) => !carriesExperience(textOf(s, 'x000-1'))))
  const one = (s: Style): VoiceReferenceBundle => planBundles({ rows: rowsOf({ id: 'x900', style: s }), personaCodes: ['P99'] }).bundles[0]!
  const edges = ([[25, '짧게'], [26, '보통'], [70, '보통'], [71, '길게']] as const).map(([len, band]) => {
    const b = one({ len, j: 0, k: 0, q: false, y: true })
    return voiceBandOfBundle(b) === band && voiceBandOfBundle(b) === readLengthBand(voiceCoreFromBundle(b).length)
  })
  check('🔴 밴드 경계 25 짧게 · 26 보통 · 70 보통 · 71 길게 = 판정의 readLengthBand(voiceCoreFromBundle)', edges.every(Boolean))

  // ─────────────────────────────────────────────────────────
  console.log('② 교체 후보가 판정에 걸리면 건너뛴다 — 통과하는 다음 순위')
  // ─────────────────────────────────────────────────────────
  {
    const w = pureWorld()
    const NEW = D50_CODES.slice(0, 10)
    // 상위 10 — 보통 9 · 짧게 1 → 상한 7(7/10) 이라 8번째 · 9번째 보통 자리(P71 · P73)가 넘는다
    const top = speakersOf('x', ['보통', '보통', '보통', '보통', '보통', '보통', '보통', '보통', '짧게', '보통'], w.next)
    const s3Text = rowsOf(top[3]!)[1]!.text
    const spares: Speaker[] = [
      { id: 'x010', style: w.next('보통') },                    // 보통 — 상한이 찼다
      { id: 'x011', style: near(w.canon[2]!.style, 4) },          // 길게 — 운영 묶음(P03)과 거의 같은 말투
      { id: 'x012', style: near(top[8]!.style, -2) },             // 짧게 — 뒤 자리(P72)와 거의 같은 말투
      { id: 'x013', style: w.next('길게'), shared: s3Text },      // 길게 — P67 의 댓글 하나를 같이 가진다
      { id: 'x014', style: w.next('길게') },                     // 길게 — 통과
      { id: 'x015', style: w.next('짧게') },                     // 짧게 — 통과
    ]
    const extraRows = rowsAll([...top, ...spares])
    const plan = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: NEW })
    const prod = operatingOf(plan, w.PROD)
    const cap = plan.voiceBandCap
    check('넘는 자리 P71 · P73 만 바꾼다 — P71 보통→길게 · P73 보통→짧게', same(cap.replaced, [
      { code: 'P71', from: '보통', to: '길게' }, { code: 'P73', from: '보통', to: '짧게' },
    ]), JSON.stringify(cap.replaced))
    const bundleOfSpare = (id: string): string[] => rowsOf(spares.find((s) => s.id === id)!).map((r) => r.text).sort()
    check('🔴 바뀐 묶음은 판정을 통과하는 첫 여분이다 — P71 ← x014 · P73 ← x015',
      same([...texts(plan.byCode.get('P71'))].sort(), bundleOfSpare('x014')) && same([...texts(plan.byCode.get('P73'))].sort(), bundleOfSpare('x015')))
    check('🔴 건너뛴 여분 — 문체 거리 2(운영 묶음 · 뒤 자리) · seed 공유 1', same(cap.skipped, { tooClose: 2, seedShared: 1 }), JSON.stringify(cap.skipped))
    check('운영 기준 = 판정의 기준(운영 묶음 최소 분리) · 0.01', cap.baseline !== null && Math.abs(cap.baseline - 0.01) < 1e-9
      && voiceVerdict(plan.byCode, NEW, prod).baseline === cap.baseline, String(cap.baseline))
    const v = voiceVerdict(plan.byCode, NEW, prod)
    check('🔴 판정 그대로 — 교체 뒤 VOICE_TOO_CLOSE 0 · VOICE_SPEAKER_DUPLICATE 0', v.tooClose.length === 0 && v.dup.length === 0, JSON.stringify(v))
    check('교체 뒤 묶음 밴드 보통 7 · 짧게 2 · 길게 1 — 판정 BATCH_MONOCULTURE 0', same(countBands(plan.byCode, NEW), { 보통: 7, 길게: 1, 짧게: 2 })
      && bandProblems(plan.byCode, NEW).length === 0 && cap.problems.length === 0, JSON.stringify(countBands(plan.byCode, NEW)))
    // 반례 — 건너뛴 여분을 그 자리에 앉히면 판정이 막는다(배정이 피한 것이 정확히 판정이 막는 것이다)
    const placed = (id: string): Map<string, VoiceReferenceBundle> => {
      const m = new Map(plan.byCode)
      const b = planBundles({ rows: extraRows.filter((r) => r.speakerId === id), personaCodes: ['P71'] }).bundles[0]!
      m.set('P71', b)
      return m
    }
    const c1 = voiceVerdict(placed('x011'), NEW, prod)
    const c2 = voiceVerdict(placed('x012'), NEW, prod)
    const c3 = voiceVerdict(placed('x013'), NEW, prod)
    check('🔴 반례 — 운영 묶음과 가까운 여분을 P71 에 앉히면 판정이 P71 을 VOICE_TOO_CLOSE 로 막는다', c1.tooClose.includes('P71'), JSON.stringify(c1))
    check('🔴 반례 — 뒤 자리와 가까운 여분을 앉히면 판정이 뒤 자리 P72 를 VOICE_TOO_CLOSE 로 막는다', c2.tooClose.includes('P72'), JSON.stringify(c2))
    check('🔴 반례 — 댓글을 나눠 가진 여분을 앉히면 판정이 P67 · P71 을 VOICE_SPEAKER_DUPLICATE 로 막는다',
      c3.dup.includes('P67') && c3.dup.includes('P71'), JSON.stringify(c3))
    const again = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: NEW })
    check('결정적 — 같은 입력이면 같은 배정 · 같은 보고', same([...again.byCode], [...plan.byCode]) && same(again.voiceBandCap, cap))
    const legacy = legacyOf(extraRows, NEW)
    pinned('②', planBytes(plan.byCode))
    check('🔴 넘지 않은 8자리는 옛 배정과 바이트까지 같다', NEW.filter((c) => c !== 'P71' && c !== 'P73').every((c) => same(plan.byCode.get(c), legacy.get(c))))
  }

  // ─────────────────────────────────────────────────────────
  console.log('① 상위 순위가 한 밴드로 몰리면 상한까지만 — 상한 안이면 아무것도 바꾸지 않는다')
  // ─────────────────────────────────────────────────────────
  {
    // 상한 안 43 — 보통 18 · 짧게 13 · 길게 12 (wave6 · wave7 처럼 섞인 모양) + 여분 17
    const w = pureWorld()
    const mixed: Band[] = Array.from({ length: 60 }, (_, i) => (['보통', '짧게', '보통', '길게', '길게', '짧게', '보통'] as Band[])[i % 7]!)
    const extraRows = rowsAll(speakersOf('m', mixed, w.next))
    const plan = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: D50_CODES })
    const legacy = legacyOf(extraRows, D50_CODES)
    check('🔴 상한 안 → 교체 0 · 43자리 모두 옛 배정과 바이트까지 같다 · 문체 거리를 재지도 않는다',
      plan.voiceBandCap.replaced.length === 0 && plan.voiceBandCap.baseline === null && plan.voiceBandCap.problems.length === 0
      && D50_CODES.every((c) => same(plan.byCode.get(c), legacy.get(c))), JSON.stringify(countBands(plan.byCode, D50_CODES)))
    pinned('①', planBytes(plan.byCode))
    // 경계 — 10명 묶음은 7 까지(7/10 = 70% 는 넘지 않는다) · 8 부터 넘는다
    const edge = (n: number): Plan => {
      const ww = pureWorld()
      const bands: Band[] = [...Array<Band>(n).fill('보통'), ...Array<Band>(10 - n).fill('짧게'), '길게', '짧게', '길게']
      return planAppendOnlyBundles({ canonRows: ww.canonRows, extraRows: rowsAll(speakersOf('e', bands, ww.next)), productionCodes: ww.PROD, newCodes: D50_CODES.slice(0, 10) })
    }
    const e7 = edge(7)
    const e8 = edge(8)
    check('🔴 경계 — 보통 7/10 은 판정이 통과시키므로 바꾸지 않는다', e7.voiceBandCap.replaced.length === 0 && bandProblems(e7.byCode, D50_CODES.slice(0, 10)).length === 0)
    check('🔴 경계 — 보통 8/10 은 판정이 막으므로 넘는 한 자리(P71)만 바꾼다', same(e8.voiceBandCap.replaced.map((r) => r.code), ['P71'])
      && countBands(e8.byCode, D50_CODES.slice(0, 10))['보통'] === 7 && bandProblems(e8.byCode, D50_CODES.slice(0, 10)).length === 0,
    JSON.stringify(e8.voiceBandCap.replaced))
    const ws = pureWorld()
    const small = planAppendOnlyBundles({
      canonRows: ws.canonRows, extraRows: rowsAll(speakersOf('s', ['보통', '보통', '보통', '보통', '짧게', '길게'], ws.next)),
      productionCodes: ws.PROD, newCodes: D50_CODES.slice(0, 4),
    })
    check(`작은 묶음(${BATCH_MIN_SIZE}명 미만 — 판정도 보지 않는다) → 교체 0 · 넘침 0`, small.voiceBandCap.replaced.length === 0 && small.voiceBandCap.problems.length === 0)
  }

  // ─────────────────────────────────────────────────────────
  console.log('③ 기존 묶음 불변 — 운영 · 정본 자리 · 동결 세대')
  // ─────────────────────────────────────────────────────────
  {
    // 정본에 운영 3 + 남는 화자 2(보통) → 새 앞 두 자리(P64 · P65)는 정본 묶음. 보충 8자리 중 보통 6 → 합 8/10 → 보충 한 자리만 바뀐다
    const w = pureWorld()
    const canon2 = [...w.canon, { id: 'c003', style: w.next('보통') }, { id: 'c004', style: w.next('보통') }]
    const canonRows = rowsAll(canon2)
    const NEW = D50_CODES.slice(0, 10)
    const extraRows = rowsAll(speakersOf('f', ['보통', '보통', '보통', '보통', '보통', '짧게', '보통', '짧게', '길게', '길게'], w.next))
    const plan = planAppendOnlyBundles({ canonRows, extraRows, productionCodes: w.PROD, newCodes: NEW })
    const base = new Map(planBundles({ rows: canonRows, personaCodes: w.PROD }).bundles.map((b) => [b.personaCode, b]))
    const wide = new Map(planBundles({ rows: canonRows, personaCodes: [...w.PROD, ...NEW] }).bundles.map((b) => [b.personaCode, b]))
    check('🔴 운영 3자리 = 정본만으로 나눈 묶음(바이트) · 운영 배정 변동 0', w.PROD.every((c) => same(plan.byCode.get(c), base.get(c))) && plan.productionDrift.length === 0)
    check('정본에서 받은 새 자리(P64 · P65)는 먼저 세고 바꾸지 않는다(바이트)', same(plan.fromCanon, ['P64', 'P65'])
      && plan.fromCanon.every((c) => same(plan.byCode.get(c), wide.get(c))))
    check('🔴 정본 자리 보통 2 를 세서 보충 쪽 넘는 자리만 바꾼다 — P72 하나 · 묶음 보통 7/10',
      same(plan.voiceBandCap.replaced.map((r) => r.code), ['P72']) && countBands(plan.byCode, NEW)['보통'] === 7 && bandProblems(plan.byCode, NEW).length === 0,
      `${JSON.stringify(plan.voiceBandCap.replaced)} ${JSON.stringify(countBands(plan.byCode, NEW))}`)
    pinned('③-정본', planBytes(plan.byCode))

    // 동결 세대 — 앞 세대 묶음은 다음 세대 자산에 바이트 그대로 · 기존 배정 digest 그대로
    const w2 = pureWorld()
    const BASE = ['P01', 'P02', 'P03']
    const prevCodes = ['P34', 'P35', 'P36', 'P37', 'P38']
    const prev = planSupplementSnapshot({
      canonRows: w2.canonRows, extraRows: rowsAll(speakersOf('p', ['보통', '짧게', '길게', '보통', '짧게'], w2.next)),
      baseCodes: BASE, newCodes: prevCodes, baseSourceDigest: 'a'.repeat(16), saltId: 'b'.repeat(12), generatedAt: '2026-11-14T00:00:00.000Z', reason: 'synthetic prev',
    })
    const next = planSupplementSnapshot({
      canonRows: w2.canonRows, extraRows: rowsAll(speakersOf('q', ['보통', '보통', '보통', '보통', '보통', '보통', '보통', '보통', '짧게', '보통', '길게', '짧게'], w2.next)),
      baseCodes: BASE, newCodes: NEW, frozenBundles: prev.asset.bundles,
      baseSourceDigest: 'a'.repeat(16), saltId: 'b'.repeat(12), generatedAt: '2026-11-23T00:00:00.000Z', reason: 'synthetic next',
    })
    pinned('③-prev', prev.planDigest.slice(0, 16))
    pinned('③-next', next.planDigest.slice(0, 16))
    check('다음 세대 계획이 선다 — 넘는 두 자리를 바꿨다', prev.ok && next.ok && next.voiceBandCap.replaced.length === 2, next.problems.join(' / '))
    check('🔴 동결 세대 묶음은 다음 세대 자산에 바이트 그대로', same(next.asset.bundles.filter((b) => prevCodes.includes(b.personaCode)), prev.asset.bundles))
    check('🔴 기존 배정 digest 그대로 — manifest baseAssignmentDigest = 정본만으로 나눈 운영 배정',
      next.manifest.baseAssignmentDigest === prev.manifest.baseAssignmentDigest
      && next.manifest.baseAssignmentDigest === assignmentDigest(new Map(planBundles({ rows: w2.canonRows, personaCodes: BASE }).bundles.map((b) => [b.personaCode, b])), BASE))
  }

  // ─────────────────────────────────────────────────────────
  console.log('④ 바꿀 화자가 모자라면 — 빈 자리 없이 두고, 판정과 같은 코드로 막는다')
  // ─────────────────────────────────────────────────────────
  {
    const NEW = D50_CODES.slice(0, 10)
    const shortWorld = (extra: (w: ReturnType<typeof pureWorld>) => Speaker[], prodCodes?: readonly string[]) => {
      const w = pureWorld()
      const top = speakersOf('y', Array<Band>(10).fill('보통'), w.next)
      const extraRows = rowsAll([...top, ...extra(w)])
      const productionCodes = prodCodes ?? w.PROD
      const canonRows = prodCodes === undefined ? w.canonRows : rowsAll(w.canon.slice(0, prodCodes.length))
      return {
        extraRows, canonRows, productionCodes,
        plan: planAppendOnlyBundles({ canonRows, extraRows, productionCodes, newCodes: NEW }),
        snapshot: planSupplementSnapshot({
          canonRows, extraRows, baseCodes: productionCodes, newCodes: NEW,
          baseSourceDigest: 'a'.repeat(16), saltId: 'b'.repeat(12), generatedAt: '2026-11-23T00:00:00.000Z', reason: 'synthetic short',
        }),
      }
    }
    const none = shortWorld(() => [])
    pinned('④-none', none.snapshot.planDigest.slice(0, 16))
    const judged = bandProblems(none.plan.byCode, NEW)
    check('🔴 여분 0 → 교체 0 · 10자리 모두 원래 묶음 그대로(빈 자리 0)', none.plan.voiceBandCap.replaced.length === 0
      && NEW.every((c) => same(none.plan.byCode.get(c), legacyOf(none.extraRows, NEW).get(c))))
    check('🔴 남은 넘침은 판정과 같은 코드 · 같은 문장 — BATCH_MONOCULTURE 묶음 voiceBand=보통 10/10 > 70%',
      same(none.plan.voiceBandCap.problems, judged) && same(judged, [{ rule: 'BATCH_MONOCULTURE', detail: '묶음 voiceBand=보통 10/10 > 70%' }]),
      JSON.stringify(none.plan.voiceBandCap.problems))
    check('🔴 기록은 그 코드로 막힌다 — 빈 자리(BUNDLE_MISSING) 없이 BATCH_MONOCULTURE 로 not ok',
      !none.snapshot.ok && none.snapshot.problems.includes('BATCH_MONOCULTURE:묶음 voiceBand=보통 10/10 > 70%')
      && !none.snapshot.problems.some((p) => p.startsWith('BUNDLE_MISSING')), none.snapshot.problems.join(' / '))
    const close = shortWorld((w) => [
      { id: 'y010', style: near(w.canon[2]!.style, 4) }, { id: 'y011', style: near(w.canon[2]!.style, -4) }, { id: 'y012', style: near(w.canon[2]!.style, 8) },
    ])
    pinned('④-close', close.snapshot.planDigest.slice(0, 16))
    check('🔴 여분이 전부 판정에 걸리면 — 건너뛴 3 · 교체 0 · 같은 코드로 막는다', close.plan.voiceBandCap.replaced.length === 0
      && close.plan.voiceBandCap.skipped.tooClose === 3 && !close.snapshot.ok && close.snapshot.problems.some((p) => p.startsWith('BATCH_MONOCULTURE:')),
    JSON.stringify(close.plan.voiceBandCap))
    const partial = shortWorld((w) => [{ id: 'y010', style: w.next('짧게') }])
    pinned('④-partial', partial.snapshot.planDigest.slice(0, 16))
    check('여분이 1명이면 1자리만 바꾸고 남은 넘침(보통 9/10)을 같은 코드로 돌려준다',
      same(partial.plan.voiceBandCap.replaced.map((r) => r.code), ['P71'])
      && same(partial.plan.voiceBandCap.problems, bandProblems(partial.plan.byCode, NEW))
      && partial.plan.voiceBandCap.problems[0]?.detail === '묶음 voiceBand=보통 9/10 > 70%' && !partial.snapshot.ok,
    JSON.stringify(partial.plan.voiceBandCap))
    const unmeasured = shortWorld((w) => [{ id: 'y010', style: w.next('짧게') }, { id: 'y011', style: w.next('길게') }], ['P01'])
    check('🔴 운영 묶음 1개(문체 거리 기준을 못 잰다) → 통과를 보일 수 없어 바꾸지 않는다 · 같은 코드로 막는다',
      unmeasured.plan.voiceBandCap.baseline === null && unmeasured.plan.voiceBandCap.replaced.length === 0
      && unmeasured.plan.voiceBandCap.problems.length === 1 && !unmeasured.snapshot.ok, JSON.stringify(unmeasured.plan.voiceBandCap))
  }

  // ─────────────────────────────────────────────────────────
  console.log('⑤ 처음 자리도 판정과 같은 식 — 운영 · 앞 자리와 가까운 보충 자리는 다시 앉힌다(②′ · 12-02 wave9-pivot)')
  // ─────────────────────────────────────────────────────────
  {
    const w = pureWorld()
    const NEW = D50_CODES.slice(0, 5)
    const s0: Style = w.next('보통')
    // 처음 순위 5명 — 두 번째는 운영 묶음(P03)과 · 네 번째는 앞 자리(P64)와 거의 같은 말투
    const top: Speaker[] = [
      { id: 'r000', style: s0 }, { id: 'r001', style: near(w.canon[2]!.style, 4) }, { id: 'r002', style: w.next('짧게') },
      { id: 'r003', style: near(s0, 2) }, { id: 'r004', style: w.next('길게') },
    ]
    const spares: Speaker[] = [
      { id: 'r005', style: near(w.canon[2]!.style, -4) },                         // 운영 묶음과 가깝다 — 건너뛴다
      { id: 'r006', style: w.next('짧게'), shared: rowsOf(top[0]!)[1]!.text },    // P64 의 댓글 하나를 같이 가진다 — 건너뛴다
      { id: 'r007', style: w.next('짧게') },                                       // 통과
      { id: 'r008', style: w.next('보통') },                                       // 통과
    ]
    const extraRows = rowsAll([...top, ...spares])
    const legacy = legacyOf(extraRows, NEW)
    const plan = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: NEW })
    const prod = operatingOf(plan, w.PROD)
    const old = voiceVerdict(legacy, NEW, prod)
    check('🔴 반례 — 순위대로만 앉히면 판정이 P65(운영 P03 과 가까움) · P67(앞 자리 P64 와 가까움)을 VOICE_TOO_CLOSE 로 막는다',
      same(old.tooClose, ['P65', 'P67']), JSON.stringify(old))
    const cap = plan.voiceBandCap
    check('🔴 다시 앉힌 자리 — P65 ← 짧게(상대 P03) · P67 ← 보통(상대 P64) · 밴드 상한 교체 0',
      same(cap.reseated, [{ code: 'P65', nearest: 'P03', to: '짧게' }, { code: 'P67', nearest: 'P64', to: '보통' }]) && cap.replaced.length === 0,
      JSON.stringify(cap.reseated))
    const bundleOf = (id: string): string[] => rowsOf([...top, ...spares].find((x) => x.id === id)!).map((r) => r.text).sort()
    check('🔴 다시 앉힌 묶음은 판정을 통과하는 첫 여분이다 — 운영과 가까운 r005 · 댓글을 나눠 가진 r006 은 건너뛴다 · P65 ← r007 · P67 ← r008',
      same([...texts(plan.byCode.get('P65'))].sort(), bundleOf('r007')) && same([...texts(plan.byCode.get('P67'))].sort(), bundleOf('r008'))
      && cap.skipped.tooClose >= 1 && cap.skipped.seedShared >= 1, JSON.stringify(cap.skipped))
    const v = voiceVerdict(plan.byCode, NEW, prod)
    check('🔴 판정 그대로 — 다시 앉힌 뒤 VOICE_TOO_CLOSE 0 · VOICE_SPEAKER_DUPLICATE 0', v.tooClose.length === 0 && v.dup.length === 0, JSON.stringify(v))
    check('기준 = 판정의 기준(운영 묶음 최소 분리)', cap.baseline !== null && cap.baseline === v.baseline)
    check('🔴 가깝지 않은 자리(P64 · P66 · P68)는 옛 배정과 바이트까지 같다', ['P64', 'P66', 'P68'].every((c) => same(plan.byCode.get(c), legacy.get(c))))
    const again = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: NEW })
    check('결정적 — 같은 입력이면 같은 배정 · 같은 보고', same([...again.byCode], [...plan.byCode]) && same(again.voiceBandCap, cap))
    // 🔴 뺄 때마다 밀리지 않는다 — 어느 한 자리를 빼고 다시 세워도 판정이 막는 자리가 0 이다(12-02 66→61 의 반대)
    const drops = NEW.map((gone) => {
      const rest = NEW.filter((c) => c !== gone)
      const p2 = planAppendOnlyBundles({ canonRows: w.canonRows, extraRows, productionCodes: w.PROD, newCodes: rest })
      const v2 = voiceVerdict(p2.byCode, rest, operatingOf(p2, w.PROD))
      return v2.tooClose.length + v2.dup.length
    })
    check('🔴 한 자리를 빼고 다시 세워도 VOICE_TOO_CLOSE · VOICE_SPEAKER_DUPLICATE 0(다섯 경우 전부)', drops.every((n) => n === 0), JSON.stringify(drops))
    // 다시 앉힐 여분이 없으면 — 원래 묶음을 두고 보고한다(빈 자리 0) · 판정이 그 자리를 막는다(조용히 넘어가지 않는다)
    const thin = planAppendOnlyBundles({
      canonRows: w.canonRows, extraRows: rowsAll([...top, spares[0]!]), productionCodes: w.PROD, newCodes: NEW,
    })
    const vt = voiceVerdict(thin.byCode, NEW, operatingOf(thin, w.PROD))
    check('🔴 여분이 전부 판정에 걸리면 — 원래 묶음 그대로(to null) · 빈 자리 0 · 판정이 P65 · P67 을 막는다',
      same(thin.voiceBandCap.reseated.map((r) => [r.code, r.to]), [['P65', null], ['P67', null]]) && NEW.every((c) => thin.byCode.has(c))
      && same(vt.tooClose, ['P65', 'P67']), JSON.stringify(thin.voiceBandCap.reseated))
  }

  // ─────────────────────────────────────────────────────────
  console.log('⑥ 집단 상한도 판정과 같은 식 — 기존 집단 voiceBand 를 판정과 같은 정의로 세고 합친 집단 60% 를 지킨다(①′ · 12-05 wave10)')
  // ─────────────────────────────────────────────────────────
  {
    const NEW = D50_CODES.slice(0, 40)
    // 기존 집단 — 판정이 받는 모양(DiversitySubject) 그대로 · voiceBand 만 정해 둔다(다른 축은 판정에서 걸러 본다)
    const existingOf = (bands: Record<Band, number>) => (['보통', '짧게', '길게'] as const).flatMap((band) =>
      Array.from({ length: bands[band] }, (_, i) => {
        const f = FX.candidates[i % FX.candidates.length]!
        return diversitySubjectOf(`E-${band}-${i}`, f.life, f.creative, band)
      }))
    const popVB = (byCode: ReadonlyMap<string, VoiceReferenceBundle>, existing: ReturnType<typeof existingOf>) =>
      judgePopulationDiversity({
        existing,
        batch: NEW.map((c) => diversitySubjectOf(c, fxOf(c).life, fxOf(c).creative, byCode.has(c) ? voiceBandOfBundle(byCode.get(c)!) : null)),
      }).problems.filter((p) => (p.rule === 'POPULATION_AXIS_DOMINANT' && p.detail.startsWith('voiceBand=')) || (p.rule === 'BATCH_MONOCULTURE' && p.detail.startsWith('묶음 voiceBand=')))
    const world = (spareBands: readonly Band[]) => {
      const w = pureWorld()
      // 상위 40 — 보통 28 · 짧게 6 · 길게 6 (묶음 28/40 = 70% — 묶음 상한은 넘지 않는다)
      const top = speakersOf('u', [...Array<Band>(28).fill('보통'), ...Array<Band>(6).fill('짧게'), ...Array<Band>(6).fill('길게')], w.next)
      const spares = spareBands.map((band, i) => ({ id: `v${String(i).padStart(3, '0')}`, style: w.next(band) }))
      return { w, extraRows: rowsAll([...top, ...spares]) }
    }
    const plan = (x: ReturnType<typeof world>, population?: { counts: ReadonlyMap<string, number>; total: number }) =>
      planAppendOnlyBundles({ canonRows: x.w.canonRows, extraRows: x.extraRows, productionCodes: x.w.PROD, newCodes: NEW, ...(population === undefined ? {} : { populationVoiceBands: population }) })
    const W = world(['짧게', '길게', '짧게', '길게', '짧게', '길게'])
    const E101 = existingOf({ 보통: 101, 짧게: 49, 길게: 19 })
    const pop101 = axisCounts(E101, 'voiceBand')
    check('준비 — 기존 집단 voiceBand 는 판정과 같은 셈(axisCounts) · 보통 101/169 · 문턱은 판정 상수 60%',
      pop101.total === 169 && pop101.counts.get('보통') === 101 && POPULATION_SHARE_MAX === 0.6)
    const legacy = plan(W)
    const legacyProblems = popVB(legacy.byCode, E101)
    check('🔴 반례 — 집단을 보지 않는 옛 식: 보통 28/40 · 묶음 상한 통과 · 판정은 POPULATION_AXIS_DOMINANT voiceBand=보통 62% > 60% (기존 60%) 로 막는다(12-05 측정 모양)',
      countBands(legacy.byCode, NEW)['보통'] === 28 && legacy.voiceBandCap.replaced.length === 0 && legacy.voiceBandCap.problems.length === 0
      && same(legacyProblems, [{ rule: 'POPULATION_AXIS_DOMINANT', detail: 'voiceBand=보통 62% > 60% (기존 60%)' }]), JSON.stringify(legacyProblems))
    const capped = plan(W, pop101)
    const cappedBands = countBands(capped.byCode, NEW)
    check('🔴 집단 식을 보는 배정 — 보통 28 → 24(넘는 네 자리만 짧게 · 길게로) · 남은 넘침 0',
      cappedBands['보통'] === 24 && capped.voiceBandCap.replaced.length === 4 && capped.voiceBandCap.replaced.every((r) => r.from === '보통' && r.to !== '보통')
      && capped.voiceBandCap.problems.length === 0, `${JSON.stringify(cappedBands)} ${JSON.stringify(capped.voiceBandCap.replaced)}`)
    check('🔴 판정 그대로 — 집단 식을 본 배정은 POPULATION_AXIS_DOMINANT · BATCH_MONOCULTURE(voiceBand) 0', popVB(capped.byCode, E101).length === 0,
      JSON.stringify(popVB(capped.byCode, E101)))
    check('🔴 넘지 않는 자리 36개는 옛 배정과 바이트까지 같다',
      NEW.filter((c) => !capped.voiceBandCap.replaced.some((r) => r.code === c)).every((c) => same(capped.byCode.get(c), legacy.byCode.get(c))))
    const v = voiceVerdict(capped.byCode, NEW, operatingOf(capped, W.w.PROD))
    check('🔴 교체 뒤에도 VOICE_TOO_CLOSE · VOICE_SPEAKER_DUPLICATE 0', v.tooClose.length === 0 && v.dup.length === 0, JSON.stringify(v))
    // 판정을 통과하던 입력 — 기존 보통 80/169 면 (80+28)/209 = 52% · 아무것도 바뀌지 않는다
    const E80 = existingOf({ 보통: 80, 짧게: 60, 길게: 29 })
    const calm = plan(W, axisCounts(E80, 'voiceBand'))
    check('🔴 판정을 통과하던 입력은 바이트 그대로 — 기존 보통 80/169 · 교체 0 · 배정 = 옛 배정',
      popVB(legacy.byCode, E80).length === 0 && calm.voiceBandCap.replaced.length === 0 && planBytes(calm.byCode) === planBytes(legacy.byCode)
      && same(calm.voiceBandCap, legacy.voiceBandCap))
    // 나빠질 때만 — 기존이 이미 넘었으면(보통 110/169 = 65%) 그 점유를 넘지 않는 데까지만(26) 둔다
    const E110 = existingOf({ 보통: 110, 짧게: 40, 길게: 19 })
    const over = plan(W, axisCounts(E110, 'voiceBand'))
    check('🔴 나빠질 때만 — 기존 보통 65% 면 합친 집단이 65% 를 넘지 않는 데까지(보통 26) · 판정 통과 · 옛 식은 판정이 막는다',
      countBands(over.byCode, NEW)['보통'] === 26 && popVB(over.byCode, E110).length === 0 && popVB(legacy.byCode, E110).some((p) => p.rule === 'POPULATION_AXIS_DOMINANT'),
      JSON.stringify(countBands(over.byCode, NEW)))
    // 바꿀 화자가 없으면 — 원래 묶음을 두고(빈 자리 0) 판정과 같은 코드 · 같은 문장으로 돌려주고, 기록이 막는다
    const bare = world([])
    const stuck = plan(bare, pop101)
    const snapshotOf = (x: ReturnType<typeof world>, population?: { counts: ReadonlyMap<string, number>; total: number }) => planSupplementSnapshot({
      canonRows: x.w.canonRows, extraRows: x.extraRows, baseCodes: x.w.PROD, newCodes: NEW,
      baseSourceDigest: 'a'.repeat(16), saltId: 'b'.repeat(12), generatedAt: '2026-12-05T00:00:00.000Z', reason: 'synthetic population',
      ...(population === undefined ? {} : { populationVoiceBands: population }),
    })
    const stuckSnap = snapshotOf(bare, pop101)
    check('🔴 여분 0 → 원래 묶음 그대로(빈 자리 0) · 남은 넘침 = 판정과 같은 코드 · 같은 문장 · 기록은 그 코드로 막힌다',
      stuck.voiceBandCap.replaced.length === 0 && NEW.every((c) => stuck.byCode.has(c))
      && same(stuck.voiceBandCap.problems, popVB(stuck.byCode, E101))
      && !stuckSnap.ok && stuckSnap.problems.includes('POPULATION_AXIS_DOMINANT:voiceBand=보통 62% > 60% (기존 60%)')
      && !stuckSnap.problems.some((p) => p.startsWith('BUNDLE_MISSING')), `${JSON.stringify(stuck.voiceBandCap.problems)} / ${stuckSnap.problems.join(' / ')}`)
    const snap = snapshotOf(W, pop101)
    check('🔴 기록(planSupplementSnapshot)도 같은 값을 받아 같은 배정 — 측정 = 기록',
      snap.ok && same(snap.voiceBandCap, capped.voiceBandCap) && NEW.every((c) => same(snap.asset.bundles.find((b) => b.personaCode === c)?.comments, capped.byCode.get(c)?.comments)),
      snap.problems.join(' / '))
    check('기록도 집단 값을 주지 않으면 옛 배정 그대로', same(snapshotOf(W).voiceBandCap, legacy.voiceBandCap))
    // 🔴 실제 저장소 — 측정이 판정에 넘기는 기존 집단과 기록이 세는 기존 집단이 같은 사람 · 같은 수다(열린 회차 · 제안 fixture 모두)
    for (const fxPath of ['scripts/__fixtures__/persona-expansion-d100.json'] as const) {
      const real = loadExpansionFixture(repoRoot, fxPath)
      if (!real.ok) { check(`실제 fixture ${fxPath}`, false, real.problems.join(' / ')); continue }
      const codes = real.fixture.candidates.map((c) => c.code)
      const scope = judgeExpansionFixtureScope({ fixtureCohort: real.fixture.cohort, fixtureCodes: codes, productionCodes: PRODUCTION_PERSONA_CODES,
        runnableCohorts: RUNNABLE_COHORTS.map((id) => COHORTS[id]) })
      const cmp = scope.ok ? expansionFixtureComparisonInputs({ mode: scope.mode, fixtureCodes: codes, poolCodes: pool.cards.map((c) => c.code), dbCodes: [] }) : null
      const measured = scope.ok && cmp !== null && cmp.ok
        ? populationExistingSubjects({ cards: pool.cards.filter((c) => cmp.existingCardCodes.includes(c.code)), productionCodes: scope.baselineCodes }) : []
      const newSet = new Set(codes)
      const recorded = populationExistingSubjects({ cards: pool.cards, productionCodes: PRODUCTION_PERSONA_CODES.filter((c) => !newSet.has(c)) })
      const a = axisCounts(measured, 'voiceBand')
      const b = axisCounts(recorded, 'voiceBand')
      console.log(`     ${real.fixture.cohort} 기존 집단 ${measured.length}명 · voiceBand ${[...a.counts].map(([k, n]) => `${k} ${n}`).join(' · ')}`)
      check(`🔴 ${real.fixture.cohort} — 측정의 기존 집단 = 기록의 기존 집단(사람 · voiceBand 값 수 · 분모)`,
        measured.length > 0 && same(measured.map((x) => x.code), recorded.map((x) => x.code)) && same([...a.counts].sort(), [...b.counts].sort()) && a.total === b.total)
    }
  }

  // ─────────────────────────────────────────────────────────
  console.log('①·③ wave8 모양 — 임시 HOME · 운영 60(정본 30 + 동결 v1 10 + v2 20) · 측정 = 기록 · 기록 뒤 운영 배정 불변')
  // ─────────────────────────────────────────────────────────
  {
    const next = allocator()
    const BASE_CODES = PRODUCTION_PERSONA_CODES.slice(0, 30)
    const V1 = COHORTS['wave6-d20-canary'].codes
    const V2 = COHORTS['wave7-d30'].codes
    const cycle = (n: number): Band[] => Array.from({ length: n }, (_, i) => (['짧게', '보통', '길게'] as Band[])[i % 3]!)
    // 정본 30 — 기준 쌍(0.01) + 나머지는 긴 말투. 🔴 정본 자산의 화자 id 는 12자 hex 모양이어야 읽힌다
    const canon: Speaker[] = [PAIR_A, PAIR_B, ...Array.from({ length: 28 }, () => next('길게'))]
      .map((style, i) => ({ id: `ca${String(i).padStart(10, '0')}`, tag: `c${String(i).padStart(3, '0')}`, style }))
    const canonRows = rowsAll(canon)
    mkdirSync(REFERENCE_DIR, { recursive: true, mode: 0o700 })
    const corpusRaw = JSON.stringify({ version: ASSET_VERSION, generatedAt: '2026-10-15T00:00:00.000Z', comments: canonRows.map((r) => ({ speakerId: r.speakerId, content: r.text })) })
    writeFileSync(REFERENCE_CORPUS_FILE, corpusRaw, { mode: 0o600 })
    chmodSync(REFERENCE_CORPUS_FILE, 0o600)
    const sourceDigest = createHash('sha256').update(corpusRaw).digest('hex').slice(0, 16)
    writeFileSync(REFERENCE_MANIFEST_FILE, JSON.stringify({ sourceDigest }), { mode: 0o600 })
    chmodSync(REFERENCE_MANIFEST_FILE, 0o600)
    const canonRead = loadCanonAsset()
    check('준비 — 합성 정본 자산이 정본 경로로 읽힌다', canonRead.ok && canonRead.sourceDigest === sourceDigest, canonRead.code)
    const v2Speakers = speakersOf('v2s', cycle(V2.length), next)
    const v1 = planSupplementSnapshot({
      canonRows: canonRead.rows, extraRows: rowsAll(speakersOf('v1s', cycle(V1.length), next)), baseCodes: BASE_CODES, newCodes: V1,
      baseSourceDigest: sourceDigest, saltId: 'c'.repeat(12), generatedAt: '2026-10-15T00:00:00.000Z', reason: 'synthetic v1',
    })
    const v2 = planSupplementSnapshot({
      canonRows: canonRead.rows, extraRows: rowsAll(v2Speakers), baseCodes: BASE_CODES, newCodes: V2, frozenBundles: v1.asset.bundles,
      baseSourceDigest: sourceDigest, saltId: 'd'.repeat(12), generatedAt: '2026-11-14T00:00:00.000Z', reason: 'synthetic v2',
    })
    pinned('v1', v1.planDigest.slice(0, 16))
    pinned('v2', v2.planDigest.slice(0, 16))
    check('준비 — 동결 v1 · v2 가 선다(섞인 밴드 · 교체 0)', v1.ok && v2.ok && v1.voiceBandCap.replaced.length + v2.voiceBandCap.replaced.length === 0,
      [...v1.problems, ...v2.problems].join(' / '))
    writeSupplementSnapshot({ assetText: v1.assetText, manifestText: v1.manifestText, generation: 1 })
    writeSupplementSnapshot({ assetText: v2.assetText, manifestText: v2.manifestText, generation: 2 })
    const before = stableAssignment({ repoRoot })
    check('준비 — 운영 60명 배정이 정본 + 동결 v2 로 선다', PRIOR_CODES.length === 60 && PRIOR_CODES.every((c) => before.byCode.has(c)), String(before.byCode.size))

    // 보충 v3 — 상위 43 = 보통 33 · 짧게 6 · 길게 4 (wave8 측정 모양) + 여분 17. 여분 두 번째는 동결 v2 묶음(P44)과 거의 같은 말투
    const TOP: Band[] = Array.from({ length: 43 }, (_, i) => ([3, 8, 13, 18, 24, 29].includes(i) ? '짧게' : [6, 16, 27, 36].includes(i) ? '길게' : '보통'))
    const TAIL: Band[] = ['보통', '짧게', '짧게', '보통', '길게', '보통', '짧게', '보통', '길게', '보통', '짧게', '보통', '길게', '보통', '짧게', '보통', '길게']
    const p44Speaker = v2Speakers[0]!
    const tail = speakersOf('x1', TAIL, next).map((s, i) => (i === 1 ? { ...s, style: near(p44Speaker.style, -2) } : s))
    const v3Rows = rowsAll([...speakersOf('x0', TOP, next), ...tail])
    const frozenP44 = v2.asset.bundles.find((b) => b.personaCode === V2[0])!
    check('준비 — 반례 여분이 기댈 동결 묶음은 짧은 말투다(P44)', V2[0] === 'P44' && voiceBandOfBundle(frozenP44) === '짧게')

    const voice = voicePoolFor({ repoRoot, newCodes: D50_CODES, supplementalRows: v3Rows })
    const plan3 = planSupplementSnapshot({
      canonRows: canonRead.rows, extraRows: v3Rows, baseCodes: v2.asset.baseCodes, newCodes: D50_CODES, frozenBundles: v2.asset.bundles,
      baseSourceDigest: sourceDigest, saltId: 'e'.repeat(12), generatedAt: '2026-11-23T00:00:00.000Z', reason: 'synthetic v3',
    })
    const planned = new Map(plan3.asset.bundles.map((b) => [b.personaCode, b]))
    pinned('v3', plan3.planDigest.slice(0, 16))
    const expected = [{ code: 'P104', from: '보통', to: '짧게' }, { code: 'P105', from: '보통', to: '길게' }, { code: 'P106', from: '보통', to: '짧게' }]
    check('🔴 상위 43 보통 33 → 넘는 자리 P104 · P105 · P106 만 바꾼다(코드순 마지막 보통 3자리)', same(plan3.voiceBandCap.replaced, expected),
      JSON.stringify(plan3.voiceBandCap.replaced))
    check('🔴 교체 뒤 보통 30/43(판정 상한) · 짧게 8 · 길게 5', same(countBands(planned, D50_CODES), { 보통: 30, 짧게: 8, 길게: 5 }), JSON.stringify(countBands(planned, D50_CODES)))
    check('🔴 동결 묶음(P44)과 거의 같은 여분은 건너뛴다 — 문체 거리 1 · 기준 = 운영 60 최소 분리', plan3.voiceBandCap.skipped.tooClose === 1
      && plan3.voiceBandCap.skipped.seedShared === 0 && plan3.voiceBandCap.baseline === voiceVerdict(planned, D50_CODES, voice.productionBundles).baseline,
    JSON.stringify(plan3.voiceBandCap))
    const legacy = legacyOf(v3Rows, D50_CODES)
    check('🔴 나머지 40자리는 옛 배정과 바이트까지 같다', D50_CODES.filter((c) => !expected.some((e) => e.code === c)).every((c) => same(planned.get(c), legacy.get(c))))
    check('🔴 측정(voicePoolFor) = 기록(planSupplementSnapshot) — 43명 묶음 바이트 · 교체 보고가 같다',
      plan3.ok && D50_CODES.every((c) => same(voice.byCode.get(c)?.bundle, planned.get(c))) && same(voice.voiceBandCap, plan3.voiceBandCap),
      plan3.problems.join(' / '))

    // 판정 그대로 — 측정 CLI 와 같은 입력(운영 카드 60 · 운영 묶음 60 · 승인 fixture · 대조 집합 빈 값)
    const prior = new Set(PRIOR_CODES)
    const judge = (byCode: ReadonlyMap<string, VoiceReferenceBundle>) => {
      const all = new Map<string, VoiceReferenceBundle>([...before.byCode, ...D50_CODES.map((c) => [c, { ...byCode.get(c)!, personaCode: c }] as const)])
      return judgeExpansionBatch({
        fixture: FX, existingCards: pool.cards.filter((c) => prior.has(c.code)), productionCodes: PRIOR_CODES,
        takenCodes: new Set(pool.cards.map((c) => c.code).filter((c) => !D50_CODES.includes(c))),
        voiceByCode: new Map(D50_CODES.map((c) => [c, { bundle: all.get(c)!, seedShareCount: referenceSeedShareCount(all, c) }])),
        productionBundles: voice.productionBundles, cadence: CAD, nameSets: { memberNames: [], personaNames: [] },
      })
    }
    const old = judge(legacy)
    const now = judge(planned)
    check('🔴 판정 그대로 — 옛 배정은 BATCH_MONOCULTURE(voiceBand=보통 33/43) 로 막힌다',
      !old.diversity.ok && old.diversity.problems.some((p) => p.rule === 'BATCH_MONOCULTURE' && p.detail === '묶음 voiceBand=보통 33/43 > 70%'),
      old.diversity.problems.map((p) => `${p.rule} ${p.detail}`).join(' / '))
    const voiceReasons = now.candidates.filter((c) => c.reasons.some((r) => r === 'VOICE_TOO_CLOSE' || r === 'VOICE_SPEAKER_DUPLICATE'))
    check('🔴 판정 그대로 — 교체 뒤 집단 다양성 OK · VOICE_TOO_CLOSE · VOICE_SPEAKER_DUPLICATE 0 · 43명 ready',
      now.diversity.ok && voiceReasons.length === 0 && now.candidates.every((c) => c.status === 'ready') && now.ok,
      `${now.diversity.problems.map((p) => `${p.rule} ${p.detail}`).join(' / ')} ${now.candidates.filter((c) => c.status !== 'ready').map((c) => `${c.code}:${c.reasons.join('+')}`).join(' ')}`)
    const swapped = new Map(planned)
    swapped.set('P104', planBundles({ rows: v3Rows.filter((r) => r.speakerId === tail[1]!.id), personaCodes: ['P104'] }).bundles[0]!)
    check('🔴 반례 — 건너뛴 여분을 P104 에 앉히면 판정이 VOICE_TOO_CLOSE 로 막는다(동결 묶음 기준)',
      judge(swapped).candidates.find((c) => c.code === 'P104')?.reasons.includes('VOICE_TOO_CLOSE') === true)

    // 기록 → 운영 60명 배정은 한 바이트도 바뀌지 않는다
    const written = writeSupplementSnapshot({ assetText: plan3.assetText, manifestText: plan3.manifestText, generation: 3 })
    const after = stableAssignment({ repoRoot })
    check('v3 가 정본 경로에 기록된다', written.ok)
    check('🔴 v3 기록 뒤 운영 60명 배정 = 기록 전(바이트)', PRIOR_CODES.every((c) => same(after.byCode.get(c), before.byCode.get(c))))
    check('🔴 v3 자산의 동결 v1 · v2 묶음 = v2 자산(바이트) · 새 43명 = 계획', same(plan3.asset.bundles.slice(0, 30), v2.asset.bundles)
      && D50_CODES.every((c) => same(after.supplementByCode.get(c), planned.get(c))))
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패 — 합성 문장 · 임시 HOME · DB 0 · provider 0`)
if (fail > 0) process.exit(1)
