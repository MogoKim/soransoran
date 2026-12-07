/**
 * 말투 근거 **자산 로더** — 🔴 파일만 읽는다. DB · 네트워크 · AI 없음
 *
 * 🔴 **읽는 것은 `{ content: string }` 하나뿐이다** (2026-09-10, P0-3).
 *    `body` · `text` fallback 을 지웠다. 자리 이름이 여럿이면 "댓글 비슷한 것" 을 줍게 되고,
 *    실제로 그렇게 **닉네임 약 454건**이 말투 근거로 들어가 외부 모델까지 나갔다.
 *    자료가 `content` 라고 이름 붙여 준 것만 댓글로 인정한다.
 *
 * 🔴 **작성자 식별자는 이 파일 밖으로 나가지 않는다** (P0-4).
 *    묶는 일(anchor 판정)에는 쓰지만, 반환하는 묶음에는 **텍스트만** 담긴다.
 *    `VoiceReferenceBundle` 에 작성자를 담을 자리가 없다 — 타입으로 막는다.
 *
 * 🔴 **길이순 라운드로빈을 폐기했다** (P0-4).
 *    앞선 판은 코퍼스를 길이순으로 세워 Persona 에게 번갈아 나눠 담았다.
 *    그러면 묶음은 겹치지 않지만 **말투는 전부 같다** — 같은 사람들의 말을
 *    길이만 기준으로 섞어 놓은 것이기 때문이다.
 *    "겹치지 않는다" 를 말투 차이의 증거로 쓴 것이 잘못이었다.
 *    이제 **한 작성자(anchor)를 중심으로** 묶고, 모자라면 **문체가 가까운 댓글**로 채운다.
 */
import { sortPersonaCodes } from '../../src/lib/persona-code'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import {
  judgeReferenceBundle, judgeVoiceEvidence, looksLikePostBody,
  REFERENCE_MAX_CHARS, REFERENCE_MIN_CHARS, REFERENCE_MIN_COUNT, REFERENCE_MIN_SAFE_TEXTS,
  voiceSeparationBaseline, voiceTooClose,
  type VoiceReferenceBundle,
} from '../../src/lib/persona-voice-reference'
import { voiceBandOfBundle } from '../../src/lib/persona-autogen'
import { batchMonocultureProblem, populationAxisProblem } from '../../src/lib/persona-expansion'
import type { LengthBand } from '../../src/lib/original-post-persona-match'
import { FORM_POOL_MAX_CHARS, FORM_POOL_MIN_CHARS } from '../../src/lib/persona-comment-form'
import {
  judgeAssetReadiness, judgeAssetShape,
  REFERENCE_CORPUS_FILE, REFERENCE_MANIFEST_FILE,
  type ReferenceAsset,
} from '../../src/lib/persona-reference-asset'
import {
  SANITIZER_VERSION, type IdentityLeakCheck, type ReferenceManifest,
} from '../../src/lib/persona-eval-invalidation'
import {
  isProductionPersonaCode, PRODUCTION_PERSONA_CODES,
} from '../../src/lib/persona-cohort'
import { findExperienceClaims } from '../../src/lib/persona-experience-grounding'
import { classifyReaction } from './voice-comment-signals.mjs'
import {
  assignmentDigest, mergeSupplementAssignment, readSupplementSnapshot,
} from './persona-reference-supplement-store.mjs'
import { SUPPLEMENT_GENERATIONS, supplementFallbackPartition } from '../../src/lib/persona-reference-supplement'
import type { SupplementGeneration } from '../../src/lib/persona-reference-supplement'

/**
 * 🔴 **이 참고 댓글은 남의 경험을 담고 있는가** (2026-09-10, 창업자 판정 B).
 *
 *    참고 댓글의 표현·호흡을 가깝게 쓰는 것은 허용된다. 그러나 그 안에
 *    **그 사람의 경험**이 들어 있으면, 겪은 일이 없는 Persona 는 그것을
 *    자기 것으로 옮긴다 — 회차 `20260910-172838` 의 7/18 이 그렇게 나왔다.
 *
 * 🔴 **새 금지 문구나 어미 정규식을 만들지 않는다.**
 *    이미 있는 분류기 둘을 그대로 쓴다 —
 *      · `classifyReaction`      VE-M2 반응 유형 분류기
 *      · `findExperienceClaims`  후보 검증이 쓰는 바로 그 계약
 *    후보를 막는 기준과 근거를 고르는 기준이 **같아야** 한다.
 *
 *    실측(정본 자산 879건): 경험형 255건(29.0%) · 안전 624건(71.0%)
 */
export function carriesExperience(text: string): boolean {
  if (classifyReaction(text) === 'experience') return true
  return findExperienceClaims(text).length > 0
}

/**
 * 🔴 **댓글 꼴 풀** (2026-11-21) — 참고 댓글 자산의 행에서 `FORM_POOL_MIN_CHARS`~`FORM_POOL_MAX_CHARS`자 ·
 *    글 본문처럼 보이지 않는 것만 남긴다. 경험담도 남긴다 — 빼면 풀이 실제보다 짧아진다. 꼴 값만 쓰고 본문은 생성에 건네지 않으므로
 *    (`pickCommentForm`) 남의 경험이 내용으로 샐 자리가 없다. 새로 모으지도 저장하지도 않는다. 정본 879건에서 794건이 남는다.
 */
export function commentFormPool(rows: readonly LocalComment[]): string[] {
  return [...new Set(rows.map((r) => r.text))].filter((t) => {
    const n = [...t].length
    return n >= FORM_POOL_MIN_CHARS && n <= FORM_POOL_MAX_CHARS && !looksLikePostBody(t)
  })
}

const sha16 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16)

/**
 * 🔴 소란소란 저장소 안의 자산.
 *
 * 🔴 `_sample-corpus.json` 은 뺐다 — `comments` 가 **닉네임과 댓글이 번갈아 든
 *    평문 문자열 배열**이라 어느 쪽인지 자료가 말해 주지 않는다.
 *    홀짝으로 거르는 것은 검증되지 않은 가정이다.
 */
export const REFERENCE_SOURCES: readonly string[] = [
  'tmp/voice-m3-review/_speaker-b1.json',
]

export type ReferenceAssetReport = {
  path: string
  exists: boolean
  posts: number
  comments: number
  /** 🔴 `content` 가 아닌 자리에 있어 버린 항목 수 — 숨기지 않는다 */
  skipped: number
}

/**
 * 🔴 로컬 전용. **`speakerId` 는 불투명 값**이고 원래 닉네임을 되돌릴 수 없다.
 *    개발 자산을 읽을 때만 실제 author 가 잠깐 쓰이고, 즉시 speakerId 로 바뀐다.
 */
export type LocalComment = { speakerId: string; text: string }

/**
 * 🔴 **`content` 만 받는다.** 맨 문자열도, `body` 도, `text` 도 받지 않는다.
 *    "댓글일 것 같은 것" 을 추측해 줍는 순간 닉네임이 섞인다(실측).
 */
const contentOf = (c: unknown): string => {
  if (c === null || typeof c !== 'object') return ''
  const v = (c as { content?: unknown }).content
  return typeof v === 'string' ? v : ''
}

/**
 * 🔴 **되돌릴 수 없는 불투명 식별자.**
 *
 *    같은 사람은 같은 값이 되어야 묶을 수 있고, 그 값에서 닉네임을 복원할 수는
 *    없어야 한다. 그래서 **저장하지 않는 salt** 를 쓴다 —
 *    salt 는 이 프로세스 안에서만 살고, 대응표도 남기지 않는다.
 *
 * 🔴 salt 없이 해시만 하면 닉네임 사전을 만들어 맞춰 볼 수 있다.
 *    (닉네임 공간은 작다 — 730명이면 전수 대입이 순식간이다)
 */
const SPEAKER_SALT = randomUUID()
const speakerIdOf = (author: string): string =>
  author.trim() === ''
    ? ''
    : createHash('sha256').update(`${SPEAKER_SALT}\u0000${author.trim()}`).digest('hex').slice(0, 12)

const authorOf = (c: unknown): string => {
  if (c === null || typeof c !== 'object') return ''
  const v = (c as { author?: unknown }).author
  return typeof v === 'string' ? v.trim() : ''
}

const inBand = (t: string): boolean => {
  const n = [...t].length
  return n >= REFERENCE_MIN_CHARS && n <= REFERENCE_MAX_CHARS
}

/**
 * 🔴 **시험용 — 로더와 같은 규칙.** 규칙이 두 곳에 있으면 언젠가 갈리고,
 *    그러면 검사가 통과하는 동안 실제 로더는 닉네임을 계속 먹는다.
 */
export function loadCommentsFrom(comments: readonly unknown[]): string[] {
  const out: string[] = []
  for (const c of comments) {
    const t = contentOf(c).trim()
    if (t !== '' && inBand(t)) out.push(t)
  }
  return out
}

/**
 * 🔴 **정본 자산을 먼저 본다** (P1).
 *    `~/Library/Application Support/soransoran/persona-reference/` 아래 600 권한.
 *    부재·digest 불일치는 fail-closed 다 — 그 상태로 생성하면 근거를 재현할 수 없다.
 */
export function loadCanonAsset(): {
  rows: LocalComment[]
  ok: boolean
  code: string
  reason: string
  sourceDigest: string | null
} {
  const read = readCanonAsset()
  if (!read.ok || read.asset === null) {
    return { rows: [], ok: false, code: read.code, reason: read.reason, sourceDigest: read.digest }
  }
  const rows: LocalComment[] = []
  for (const c of read.asset.comments) {
    const t = c.content.trim()
    // 🔴 정본 자산에는 이미 불투명 값만 들어 있다 — 다시 해싱하지 않는다
    if (t !== '' && inBand(t)) rows.push({ speakerId: c.speakerId, text: t })
  }
  return { rows, ok: true, code: 'OK', reason: read.reason, sourceDigest: read.digest }
}

/**
 * 🔴 **자산을 여는 한 곳.** 경로·manifest·digest·권한·모양을 여기서 한 번만 본다.
 *    여는 곳이 둘이 되면 게이트가 두 벌이 되고, 한쪽만 고쳐지는 날이 온다.
 */
function readCanonAsset(): {
  ok: boolean
  code: string
  reason: string
  asset: ReferenceAsset | null
  digest: string | null
} {
  const corpusExists = existsSync(REFERENCE_CORPUS_FILE)
  const manifestExists = existsSync(REFERENCE_MANIFEST_FILE)
  let actualDigest: string | null = null
  let expectedDigest: string | null = null
  let mode: number | null = null
  let parsed: unknown = null
  if (corpusExists) {
    const raw = readFileSync(REFERENCE_CORPUS_FILE, 'utf-8')
    actualDigest = sha16(raw)
    mode = statSync(REFERENCE_CORPUS_FILE).mode
    try { parsed = JSON.parse(raw) } catch { parsed = null }
  }
  if (manifestExists) {
    try {
      /**
       * 🔴 **파일 digest 는 `sourceDigest` 와 대조한다.**
       *    `sanitizedCorpusDigest` 는 **정제된 본문 목록**의 digest 라 파일 digest 와 다르다.
       *    둘을 섞어 비교하면 정상 자산이 늘 불일치로 떨어진다(실측으로 잡음).
       */
      expectedDigest = (JSON.parse(readFileSync(REFERENCE_MANIFEST_FILE, 'utf-8')) as
        { sourceDigest?: string }).sourceDigest ?? null
    } catch { expectedDigest = null }
  }
  const ready = judgeAssetReadiness({
    corpusExists, manifestExists, actualDigest, expectedDigest, mode,
  })
  if (!ready.ok) return { ok: false, code: ready.code, reason: ready.reason, asset: null, digest: actualDigest }
  const shape = judgeAssetShape(parsed)
  if (!shape.ok) return { ok: false, code: shape.code, reason: shape.reason, asset: null, digest: actualDigest }
  return { ok: true, code: 'OK', reason: ready.reason, asset: parsed as ReferenceAsset, digest: actualDigest }
}

/** 자산을 읽어 **작성자와 댓글**을 모은다 — 🔴 작성자는 로컬에서만 쓴다 */
export function loadLocalComments(repoRoot: string): {
  rows: LocalComment[]
  assets: ReferenceAssetReport[]
} {
  const assets: ReferenceAssetReport[] = []
  const rows: LocalComment[] = []
  for (const rel of REFERENCE_SOURCES) {
    const path = `${repoRoot}/${rel}`
    if (!existsSync(path)) {
      assets.push({ path: rel, exists: false, posts: 0, comments: 0, skipped: 0 })
      continue
    }
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as { comments?: unknown }[]
    let n = 0
    let skipped = 0
    for (const row of Array.isArray(parsed) ? parsed : []) {
      const cs = row.comments
      if (!Array.isArray(cs)) continue
      for (const c of cs) {
        const t = contentOf(c).trim()
        // 🔴 버린 것을 센다. 조용히 줄어들면 자산이 바뀐 것을 아무도 모른다
        if (t === '' || !inBand(t)) { skipped += 1; continue }
        // 🔴 여기서 곧바로 불투명 값으로 바꾼다 — 실제 닉네임은 이 줄을 넘어가지 않는다
        rows.push({ speakerId: speakerIdOf(authorOf(c)), text: t })
        n += 1
      }
    }
    assets.push({ path: rel, exists: true, posts: Array.isArray(parsed) ? parsed.length : 0, comments: n, skipped })
  }
  return { rows, assets }
}

/**
 * 🔴 한 묶음이 "한 사람의 말투" 라고 불리려면 **같은 화자의 관측**이 이만큼은 있어야 한다.
 *    판정은 `judgeVoiceEvidence` 하나다 — 관측 3건 이상 · 그중 안전 원문 2건 이상.
 */
export const ANCHOR_MIN_COMMENTS = REFERENCE_MIN_COUNT
/**
 * 🔴 묶음 **상한**. 목표가 아니다 — 이보다 적어도 된다.
 *
 * 🔴 **다른 화자 댓글로 채우던 것을 없앴다** (2026-09-10).
 *    앞선 판은 8건을 맞추려고 문체가 가까운 **다른 사람의 댓글**로 보완했다.
 *    실측: 18개 중 13개가 anchor 3건 + 보완 5건이었다 —
 *    **말투 근거의 과반이 남의 말**이었고, 그것을 "이 Persona 의 말투" 라고 불렀다.
 *    한 묶음은 **정확히 한 화자**의 댓글만 쓴다. 모자라면 모자란 채로 둔다.
 */
export const BUNDLE_MAX = 8

export type BundlePlan = {
  bundles: VoiceReferenceBundle[]
  /** 🔴 사람이 볼 수 있게 남기는 근거 — 🔴 작성자 식별자는 담지 않는다 */
  table: {
    personaCode: string
    /** 🔴 같은 화자의 **관측 총수**(style-only 포함) — 계약의 말투 근거 수다 */
    anchorComments: number
    /** provider 로 원문을 싣는 안전 댓글 수 */
    safeTexts: number
    /** 경험형이라 원문 없이 문체·길이에만 쓴 관측 수 */
    styleOnly: number
    supplements: number
    /** 🔴 언제나 1.0 이다 — 한 묶음은 한 화자뿐이다 */
    anchorRatio: number
    medianLen: number
    p90Len: number
  }[]
  blocks: string[]
}

/**
 * 🔴 **한 화자 = 한 묶음 = 한 Persona.**
 *
 *    ① 화자별로 **모든 관측**을 모으고, 그중 경험형이 아닌 **안전 댓글**을 따로 센다.
 *    ② `judgeVoiceEvidence`(관측 ≥ 3 · 안전 원문 ≥ 2)를 통과한 화자만 후보다.
 *    ③ 안전 원문이 많은 순 · 동수는 화자 id 순으로 Persona 에 하나씩 배정한다 —
 *       🔴 이 정렬은 옛 판(안전 3건 이상만 후보)과 같은 키다. 그래서 그때 서 있던 18명의 배정은
 *       **그대로**이고, 새로 서는 화자(안전 2건)는 그 뒤에 붙는다.
 *    ④ provider 로 나가는 원문(`comments`)은 **안전 댓글뿐**이다. 경험형은 `styleOnlyTexts` 로
 *       관측 수 · 문체 좌표 · 길이 분포에만 들어간다 — 그 사람의 장면·사실이 실리지 않는다.
 *
 * 🔴 Persona 수만큼 화자가 없으면 **억지로 채우지 않고 blocker 를 낸다.**
 */
export function planBundles(input: {
  rows: readonly LocalComment[]
  personaCodes: readonly string[]
  target?: number
}): BundlePlan {
  const cap = input.target ?? BUNDLE_MAX
  const blocks: string[] = []

  // ── 화자별로 묶는다 — 원문 후보(안전)와 style-only(경험형)를 가른다 ──
  const bySpeaker = new Map<string, { send: string[]; styleOnly: string[] }>()
  let excluded = 0
  for (const r of input.rows) {
    if (r.speakerId === '') continue
    const cur = bySpeaker.get(r.speakerId) ?? { send: [], styleOnly: [] }
    // 🔴 경험형은 **언제나** style-only 다 — 원문으로 싣는 옵션 · 분기가 없다(Phase F 보정)
    const exp = carriesExperience(r.text)
    const into = exp ? cur.styleOnly : cur.send
    if (!cur.send.includes(r.text) && !cur.styleOnly.includes(r.text)) {
      into.push(r.text)
      if (exp) excluded += 1
    }
    bySpeaker.set(r.speakerId, cur)
  }
  if (excluded > 0) {
    blocks.push(`🟡 경험형 참고 댓글 ${excluded}건은 원문 제외 — 같은 화자의 문체·길이 관측(style-only)으로만 쓴다`)
  }
  /**
   * 🔴 안전 원문이 많은 순 · 동수는 화자 id 순 — 순서를 고정해야 다시 돌려도 같은 배정이 나온다.
   * 🔴 `judgeVoiceEvidence` 를 통과하지 못한 화자는 아예 후보가 아니다.
   */
  const speakers = [...bySpeaker.entries()]
    .filter(([, s]) => judgeVoiceEvidence({ observed: s.send.length + s.styleOnly.length, safeTexts: s.send.length }).ok)
    .sort((a, b) => b[1].send.length - a[1].send.length || a[0].localeCompare(b[0]))

  // 🔴 숫자순 — 두 자리끼리는 옛 사전순과 같다(운영 30명 배정 불변). P100 이 기존 순번을 밀지 않는다
  const codes = sortPersonaCodes(new Set(input.personaCodes))
  if (speakers.length < codes.length) {
    blocks.push(
      `화자가 ${speakers.length}명뿐이다 — Persona ${codes.length}종을 채울 수 없다`
      + ` (기준 관측 ${REFERENCE_MIN_COUNT}건 · 안전 원문 ${REFERENCE_MIN_SAFE_TEXTS}건 이상)`,
    )
  }

  const bundles: VoiceReferenceBundle[] = []
  const table: BundlePlan['table'] = []
  for (let i = 0; i < Math.min(codes.length, speakers.length); i += 1) {
    const code = codes[i]!
    const s = speakers[i]![1]
    /**
     * 🔴 **이 화자의 안전 댓글만** 원문으로 싣는다. 다른 화자에서 가져오지 않는다.
     *    길이순으로 세워 고르게 집어 짧은 것만 모이지 않게 한다.
     */
    const own = s.send.slice()
      .sort((a, b) => [...a].length - [...b].length || a.localeCompare(b))
    const take = own.length <= cap
      ? own
      : Array.from({ length: cap }, (_, k) => own[Math.floor(k * (own.length / cap))]!)

    const v = judgeReferenceBundle({ personaCode: code, texts: take, anchorCount: take.length, styleOnlyTexts: s.styleOnly })
    if (!v.ok) { blocks.push(...v.blocks.map((b) => b.message)); continue }
    bundles.push(v.bundle)
    table.push({
      personaCode: code,
      anchorComments: v.bundle.observedCount,
      safeTexts: v.bundle.comments.length,
      styleOnly: v.bundle.styleOnlyCount,
      supplements: 0,
      anchorRatio: 1,
      medianLen: v.bundle.lengths.median,
      p90Len: v.bundle.lengths.p90,
    })
  }
  return { bundles, table, blocks }
}

/**
 * 🔴 **보충 코퍼스 원자료 → 불투명 행** (2026-10-13). `loadLocalComments` 와 같은 규칙이다 —
 *    `content` 만 받고, 작성자는 이 자리에서 곧바로 저장하지 않는 salt 의 불투명 값으로 바꾼다.
 *    🔴 메모리에만 올린다. 이 함수는 파일 · DB 에 쓰지 않는다.
 */
export function opaqueRowsFrom(records: readonly unknown[]): { rows: LocalComment[]; skipped: number } {
  const rows: LocalComment[] = []
  let skipped = 0
  for (const c of records) {
    const t = contentOf(c).trim()
    if (t === '' || !inBand(t)) { skipped += 1; continue }
    // 🔴 여기서 곧바로 불투명 값으로 바꾼다 — 실제 닉네임은 이 줄을 넘어가지 않는다
    rows.push({ speakerId: speakerIdOf(authorOf(c)), text: t })
  }
  return { rows, skipped }
}

/**
 * 🔴 **화자 공급 — 기준을 넘는 화자가 몇 명인가.** 기준은 `judgeVoiceEvidence` 하나다(낮추지 않는다).
 *    `nearMiss` 는 관측이 기준보다 하나 모자란 화자 — 기준을 낮추면 들어온다는 뜻이 아니라,
 *    같은 사람의 관측이 더 모이면 설 수 있는 화자 수다(보고용).
 */
export function speakerSupply(rows: readonly LocalComment[]): { speakers: number; eligible: number; nearMiss: number } {
  const by = new Map<string, { obs: number; safe: number }>()
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.speakerId === '' || seen.has(`${r.speakerId}\u0000${r.text}`)) continue
    seen.add(`${r.speakerId}\u0000${r.text}`)
    const cur = by.get(r.speakerId) ?? { obs: 0, safe: 0 }
    cur.obs += 1
    if (!carriesExperience(r.text)) cur.safe += 1
    by.set(r.speakerId, cur)
  }
  let eligible = 0
  let nearMiss = 0
  for (const s of by.values()) {
    if (judgeVoiceEvidence({ observed: s.obs, safeTexts: s.safe }).ok) eligible += 1
    else if (s.obs === REFERENCE_MIN_COUNT - 1) nearMiss += 1
  }
  return { speakers: by.size, eligible, nearMiss }
}

/**
 * 🔴 **보충 화자는 뒤에만 붙는다** (2026-10-13).
 *
 *    정본 자산의 화자 id 는 저장하지 않은 salt 로 만든 값이라, 정본을 다시 만들면 id 가 바뀌고 동수 순서가 흔들려
 *    운영 Persona 의 묶음이 바뀐다. 그래서 정본은 그대로 두고 **층을 나눠** 배정한다.
 *
 *      ① 운영 코드 — 정본만으로 `planBundles` (= `stableAssignment` 와 같은 입력 · 같은 결과)
 *      ② 새 코드   — 정본 + 운영 + 새 코드로 다시 나눠 정본에 남은 화자를 먼저 받는다(운영 묶음이 바뀌면 drift)
 *      ③ 그래도 빈 새 코드 — 보충 화자만으로 `planBundles`. 보충 화자가 정본 댓글과 같은 글자를 하나라도 가지면
 *         같은 사람 · 같은 원천일 수 있어 뺀다(같은 말투를 이름만 바꿔 복제하지 않는다)
 *
 *    🔴 보충 화자가 아무리 많아도 ①은 정본 행만 본다 — 운영 Persona 의 묶음은 보충 코퍼스와 무관하다.
 *    ③′ ③ 의 자리 중 새 묶음 voiceBand 상한을 넘는 자리만 다음 순위 여분으로 바꾼다(`capNewVoiceBands` — 판정과 같은 식)
 */
export function planAppendOnlyBundles(input: {
  canonRows: readonly LocalComment[]
  extraRows: readonly LocalComment[]
  productionCodes: readonly string[]
  newCodes: readonly string[]
  /** 이미 동결·배정된 묶음. 같은 근거 화자를 다음 세대에 다시 주지 않는다. */
  occupiedBundles?: readonly VoiceReferenceBundle[]
  target?: number
  /**
   * 🔴 기존 집단의 voiceBand 값 수 · 분모 — 판정(`judgeExpansionBatch`)이 기존 집단을 세는 것과 같은 정의
   *    (`axisCounts(populationExistingSubjects(…), 'voiceBand')`). 주면 새 묶음 voiceBand 가 집단 상한(`populationAxisProblem`)도 지킨다.
   *    주지 않으면 묶음 상한만 본다(옛 판 그대로 — 판정에 기존 집단이 없는 쓰임).
   */
  populationVoiceBands?: PopulationVoiceBands
}): {
  byCode: Map<string, VoiceReferenceBundle>
  fromCanon: string[]
  fromExtra: string[]
  extraSpeakers: number
  extraEligibleSpeakers: number
  excludedExtraSpeakers: number
  productionDrift: string[]
  voiceBandCap: VoiceBandCap
} {
  const digest = (b: VoiceReferenceBundle | undefined): string =>
    b === undefined ? '∅' : sha16(JSON.stringify(b.comments.map((c) => c.text)))
  const base = planBundles({ rows: input.canonRows, personaCodes: input.productionCodes, target: input.target })
  const baseBy = new Map(base.bundles.map((b) => [b.personaCode, b]))
  const wide = planBundles({ rows: input.canonRows, personaCodes: [...input.productionCodes, ...input.newCodes], target: input.target })
  const wideBy = new Map(wide.bundles.map((b) => [b.personaCode, b]))
  const productionDrift = input.productionCodes.filter((c) => digest(baseBy.get(c)) !== digest(wideBy.get(c)))

  const byCode = new Map<string, VoiceReferenceBundle>()
  for (const c of input.productionCodes) { const b = baseBy.get(c); if (b !== undefined) byCode.set(c, b) }
  const fromCanon: string[] = []
  for (const c of input.newCodes) { const b = wideBy.get(c); if (b !== undefined) { byCode.set(c, b); fromCanon.push(c) } }

  // ── ③ 보충 — 정본과 같은 글자를 가진 화자는 통째로 뺀다 ──
  const canonTexts = new Set(input.canonRows.map((r) => r.text))
  const occupiedTexts = new Set((input.occupiedBundles ?? []).flatMap((bundle) => bundle.comments.map((comment) => comment.text)))
  const canonSpeakers = new Set(input.canonRows.map((r) => r.speakerId))
  const tainted = new Set(input.extraRows
    .filter((r) => canonTexts.has(r.text) || occupiedTexts.has(r.text) || canonSpeakers.has(r.speakerId))
    .map((r) => r.speakerId))
  const extra = input.extraRows.filter((r) => !tainted.has(r.speakerId))
  const extraSupply = speakerSupply(extra)
  // 🔴 보충 화자 순위(안전 원문 많은 순 · 동수 화자 id 순) — 공급 수를 세고, voiceBand 상한의 여분도 이 순서로 고른다
  const extraRanked = planBundles({
    rows: extra,
    personaCodes: Array.from({ length: 999 }, (_, index) => `VE${String(index + 1).padStart(3, '0')}`),
    target: input.target,
  }).bundles
  const remaining = input.newCodes.filter((c) => !byCode.has(c))
  const fromExtra: string[] = []
  if (remaining.length > 0 && extra.length > 0) {
    const plan = planBundles({ rows: extra, personaCodes: remaining, target: input.target })
    for (const b of plan.bundles) { byCode.set(b.personaCode, b); fromExtra.push(b.personaCode) }
  }
  // ── ③′ 새 묶음 voiceBand 상한 — 판정이 막는 것을 고르는 단계에서 같은 식으로 피한다 ──
  const voiceBandCap = capNewVoiceBands({
    byCode, fromCanon, fromExtra, ranked: extraRanked, digest,
    population: input.populationVoiceBands,
    // 🔴 운영 묶음 = 판정의 문체 거리 기준과 같은 집합 — 이미 동결·배정된 묶음이 이기고, 없으면 정본 배정(①)
    operating: () => {
      const occupiedBy = new Map((input.occupiedBundles ?? []).map((bundle) => [bundle.personaCode, bundle]))
      return [...new Set(input.productionCodes)].flatMap((code) => {
        const bundle = occupiedBy.get(code) ?? baseBy.get(code)
        return bundle === undefined ? [] : [bundle]
      })
    },
  })
  return {
    byCode, fromCanon, fromExtra,
    extraSpeakers: extraSupply.speakers,
    extraEligibleSpeakers: extraRanked.length,
    excludedExtraSpeakers: tainted.size,
    productionDrift,
    voiceBandCap,
  }
}

/** 🔴 기존 집단의 voiceBand 값 수 · 분모(값 없는 사람은 분모에서 뺀다) — 판정과 같은 셈(`axisCounts`) */
export type PopulationVoiceBands = { counts: ReadonlyMap<string, number>; total: number }

/** 🔴 새 묶음 voiceBand 상한의 결과 — 코드 · 밴드 · 수만 담는다(원문 · 화자 id 0) */
export type VoiceBandCap = {
  /** 상한을 넘어 바꾼 자리 — 코드순 */
  replaced: { code: string; from: LengthBand; to: LengthBand }[]
  /** 판정과 같은 식에 걸려 건너뛴 여분 화자 수 — 문체 거리(VOICE_TOO_CLOSE) · seed 공유(VOICE_SPEAKER_DUPLICATE) */
  skipped: { tooClose: number; seedShared: number }
  /**
   * ②′ 처음 자리부터 판정(VOICE_TOO_CLOSE)에 걸려 다시 앉힌 보충 자리 — 코드순 · 가까웠던 상대.
   *    다시 앉힐 여분이 없으면 원래 묶음을 두고 `to` 가 null 이다(판정이 그 자리를 막는다 — 조용히 넘어가지 않는다)
   */
  reseated: { code: string; nearest: string; to: LengthBand | null }[]
  /**
   * 문체 거리 기준(운영 묶음 최소 분리). 바꿀 자리가 없으면 재지 않는다(null).
   * 운영 묶음이 2개 미만이어도 null — 그때는 통과를 보일 수 없어 바꾸지 않는다(판정도 VOICE_SEPARATION_UNMEASURED)
   */
  baseline: number | null
  /** 🔴 바꿀 화자가 모자라 남은 넘침 — 판정(`judgePopulationDiversity`)과 같은 식 · 같은 코드(BATCH_MONOCULTURE · POPULATION_AXIS_DOMINANT) */
  problems: { rule: 'BATCH_MONOCULTURE' | 'POPULATION_AXIS_DOMINANT'; detail: string }[]
}

/**
 * 🔴 **새 묶음 voiceBand 상한 — 판정이 막는 것을 고르는 단계에서 같은 식으로 피한다** (2026-11-23 · wave8 막힘).
 *
 *    ③ 은 "안전 원문 많은 순 상위 N명" 만 본다. 상위 화자가 한 길이 밴드에 몰리면(wave8 실측 보통 33/43)
 *    판정(`judgePopulationDiversity` BATCH_MONOCULTURE)이 묶음을 막는다. 고르는 쪽이 판정의 정의를 그대로 쓴다 —
 *      밴드      `voiceBandOfBundle`                          판정(`persona-expansion-gate`)이 새 후보 밴드를 재는 함수
 *      상한      `batchMonocultureProblem`                    판정이 묶음 단일 품종을 막는 식(BATCH_SHARE_MAX · BATCH_MIN_SIZE)
 *      문체 거리 `voiceSeparationBaseline` · `voiceTooClose`  판정(`judgeAutogenBatch` ③ VOICE_TOO_CLOSE)의 기준 · 식
 *      seed 공유 `referenceSeedShareCount`                    판정(VOICE_SPEAKER_DUPLICATE)이 세는 식
 *    🔴 문턱을 바꾸거나 새 규칙을 더하지 않는다. 상한만 지키고 하한 쿼터는 없다.
 *
 *    ① 정본에서 받은 자리는 먼저 세고 바꾸지 않는다. 보충 자리는 코드순으로 세다가 상한을 넘는 자리만 고른다.
 *    ② 그 자리만 **다음 순위 여분 중 상한 안 밴드이고 판정과 같은 식을 통과하는 첫 화자**로 바꾼다(순위순 · 결정적).
 *    ③ 바꿀 화자가 없으면 원래 묶음을 둔다(빈 자리를 만들지 않는다) — 남은 넘침은 판정과 같은 코드로 돌려주고,
 *       기록(`planSupplementSnapshot`)이 그 코드로 막는다. 조용히 넘어가지 않는다.
 *    ②′ (2026-12-02 · wave9-pivot) **처음 자리도 판정과 같은 식으로 본다.** 판정(`judgeAutogenBatch` ③)은 새 자리를 코드순으로
 *       운영 묶음 + 앞 코드의 새 자리와 견줘 VOICE_TOO_CLOSE 를 낸다. 처음 자리를 순위대로 앉히기만 하면, 막힌 사람을
 *       fixture 에서 뺄 때마다 뒤 코드가 한 칸씩 다른 화자를 받아 새로 막힌다(12-02 실측: 66→61 에서 막힌 넷이 바뀌었다).
 *       그래서 같은 상대로 재서 가까운 보충 자리만 ② 와 같은 방식(다음 순위 여분 · 상한 안 밴드 · 판정과 같은 식)으로 다시 앉힌다.
 *       판정을 통과하던 입력에서는 아무것도 바꾸지 않는다 — 기존 세대(v1~v3)의 배정 바이트는 그대로다.
 *    ①′ (2026-12-05 · wave10-d100) **상한은 집단 식도 본다.** 판정은 묶음 상한과 함께 합친 집단 축 쏠림(`populationAxisProblem`)도 막는다.
 *       기존 보통 101/169 에 새 묶음 보통 28/40 이면 묶음 상한(70%)은 통과하고 집단(62% > 60%)이 막혔다(12-05 측정).
 *       `population`(판정과 같은 정의로 센 기존 집단 voiceBand)이 있으면 자리 하나를 셀 때마다 두 식을 다 본다 — 문턱 · 규칙 변화 0.
 *       최종 분모(기존 + 이번 묶음 전체)로 세므로, 판정을 통과하던 배정은 어느 자리에서도 두 식에 걸리지 않는다(바이트 그대로).
 *    🔴 운영 코드 · 동결 묶음 · 정본에서 받은 새 코드는 건드리지 않는다 — 바꾸는 것은 이번 세대 보충 자리뿐이다.
 */
function capNewVoiceBands(input: {
  byCode: Map<string, VoiceReferenceBundle>
  fromCanon: readonly string[]
  fromExtra: readonly string[]
  /** 보충 화자 순위순 묶음 — 여분은 여기서 이미 앉은 화자를 뺀 것이다 */
  ranked: readonly VoiceReferenceBundle[]
  digest: (b: VoiceReferenceBundle | undefined) => string
  /** 운영 묶음 — 바꿀 자리가 있을 때만 잰다 */
  operating: () => VoiceReferenceBundle[]
  /** 기존 집단 voiceBand — 있으면 집단 식도 본다(①′) */
  population?: PopulationVoiceBands
}): VoiceBandCap {
  const bandAt = (code: string): LengthBand | null => {
    const bundle = input.byCode.get(code)
    return bundle === undefined ? null : voiceBandOfBundle(bundle)
  }
  const extraSeats = sortPersonaCodes(input.fromExtra)
  const seats = [...input.fromCanon, ...extraSeats]
  // 🔴 분모는 판정과 같다 — 밴드를 잴 수 있는 새 자리 수(말투 근거가 없는 자리는 판정도 그 축에서 뺀다)
  const total = seats.filter((code) => bandAt(code) !== null).length
  const count = new Map<LengthBand, number>()
  const take = (band: LengthBand): void => { count.set(band, (count.get(band) ?? 0) + 1) }
  // 🔴 집단 식 — 판정과 같은 함수 · 같은 분모(기존 + 이번 묶음 전체)
  const pop = input.population
  const populationProblem = (band: LengthBand, n: number) => pop === undefined ? null : populationAxisProblem({
    axis: 'voiceBand', value: band, count: (pop.counts.get(band) ?? 0) + n, total: pop.total + total,
    existingCount: pop.counts.get(band) ?? 0, existingTotal: pop.total,
  })
  const roomFor = (band: LengthBand): boolean =>
    batchMonocultureProblem({ axis: 'voiceBand', value: band, count: (count.get(band) ?? 0) + 1, total }) === null
    && populationProblem(band, (count.get(band) ?? 0) + 1) === null

  // ① 넘는 자리 — 정본 자리는 먼저 센다(바꾸지 않는다) · 보충 자리는 코드순이라 앞 자리가 남는다
  for (const code of input.fromCanon) { const band = bandAt(code); if (band !== null) take(band) }
  const over: string[] = []
  for (const code of extraSeats) {
    const band = bandAt(code)
    if (band === null) continue
    if (roomFor(band)) take(band)
    else over.push(code)
  }

  // ② 넘는 자리만 — 다음 순위 여분 중 상한 안 밴드이고 판정과 같은 식을 통과하는 첫 화자
  const replaced: VoiceBandCap['replaced'] = []
  const skipped = { tooClose: 0, seedShared: 0 }
  let baseline: number | null = null
  let operatingCache: VoiceReferenceBundle[] | null = null
  if (over.length > 0) {
    const operating = input.operating()
    operatingCache = operating
    baseline = voiceSeparationBaseline(operating)
    const overSet = new Set(over)
    // 🔴 남는 자리 전부를 상대로 본다(앞 자리만이 아니다) — 판정은 뒤 코드를 앞 코드와 견주므로,
    //    교체 화자가 뒤 자리와 가까우면 그 뒤 자리가 VOICE_TOO_CLOSE 로 격리된다
    const kept = seats.filter((code) => !overSet.has(code)).map((code) => ({ ...input.byCode.get(code)!, personaCode: code }))
    const seated = new Set([...input.byCode.values()].map(input.digest))
    const spares = input.ranked.filter((bundle) => !seated.has(input.digest(bundle)))
    const chosen: VoiceReferenceBundle[] = []
    for (const code of over) {
      const from = bandAt(code)!
      let placed: VoiceReferenceBundle | null = null
      for (let j = 0; baseline !== null && j < spares.length;) {
        const to = voiceBandOfBundle(spares[j]!)
        if (to === null || !roomFor(to)) { j += 1; continue }
        const mine = { ...spares[j]!, personaCode: code }
        const others = [...operating, ...kept, ...chosen]
        // 🔴 상대는 늘기만 한다 — 여기서 걸린 여분은 뒤 자리에서도 걸린다(다시 세지 않게 뺀다)
        if (voiceTooClose(mine, others, baseline) !== null) { spares.splice(j, 1); skipped.tooClose += 1; continue }
        const share = referenceSeedShareCount(new Map([...others.map((b) => [b.personaCode, b] as const), [code, mine] as const]), code)
        if (share === null || share > 1) { spares.splice(j, 1); skipped.seedShared += 1; continue }
        spares.splice(j, 1)
        placed = mine
        break
      }
      // 🔴 바꿀 화자가 없다 — 원래 묶음을 둔다(빈 자리를 만들지 않는다). 남은 넘침은 ③ 이 판정과 같은 코드로 돌려준다
      if (placed === null) { take(from); continue }
      input.byCode.set(code, placed)
      chosen.push(placed)
      const to = voiceBandOfBundle(placed)!
      take(to)
      replaced.push({ code, from, to })
    }
  }

  // ②′ 처음 자리 문체 거리 — 판정과 같은 상대(운영 묶음 + 앞 코드의 새 자리) · 같은 식으로 재고, 가까운 보충 자리만 다시 앉힌다
  const reseated: VoiceBandCap['reseated'] = []
  const operatingAll = operatingCache ?? input.operating()
  const separation = baseline ?? voiceSeparationBaseline(operatingAll)
  if (separation !== null) {
    const extraSet = new Set(input.fromExtra)
    const ordered = sortPersonaCodes(seats).filter((code) => input.byCode.has(code))
    const before: VoiceReferenceBundle[] = []
    for (const code of ordered) {
      const mine = { ...input.byCode.get(code)!, personaCode: code }
      const near = voiceTooClose(mine, [...operatingAll, ...before], separation)
      // 🔴 정본에서 받은 자리는 바꾸지 않는다(① 과 같은 원칙) — 가까우면 판정이 그 자리를 막는다
      if (near === null || !extraSet.has(code)) { before.push(mine); continue }
      const from = voiceBandOfBundle(mine)
      if (from !== null) count.set(from, (count.get(from) ?? 0) - 1)
      // 🔴 상대는 판정이 보는 앞 자리만이 아니다 — 뒤 자리와 가까운 여분을 앉히면 그 뒤 자리가 새로 막힌다(② 와 같은 판단)
      const rest = ordered.filter((c) => c !== code).map((c) => ({ ...input.byCode.get(c)!, personaCode: c }))
      const seatedNow = new Set([...input.byCode.values()].map(input.digest))
      let placed: VoiceReferenceBundle | null = null
      for (const spare of input.ranked) {
        if (seatedNow.has(input.digest(spare))) continue
        const to = voiceBandOfBundle(spare)
        if (to === null || !roomFor(to)) continue
        const cand = { ...spare, personaCode: code }
        if (voiceTooClose(cand, [...operatingAll, ...rest], separation) !== null) { skipped.tooClose += 1; continue }
        const shared = referenceSeedShareCount(new Map([...[...operatingAll, ...rest].map((b) => [b.personaCode, b] as const), [code, cand] as const]), code)
        if (shared === null || shared > 1) { skipped.seedShared += 1; continue }
        placed = cand
        break
      }
      if (placed === null) {
        // 🔴 다시 앉힐 여분이 없다 — 원래 묶음을 둔다(빈 자리 0). 판정이 그 자리를 VOICE_TOO_CLOSE 로 막는다
        if (from !== null) take(from)
        reseated.push({ code, nearest: near.nearest, to: null })
        before.push(mine)
        continue
      }
      input.byCode.set(code, placed)
      const to = voiceBandOfBundle(placed)!
      take(to)
      reseated.push({ code, nearest: near.nearest, to })
      before.push(placed)
    }
  }

  // ③ 남은 넘침 — 판정과 같은 식 · 같은 코드
  const problems: VoiceBandCap['problems'] = [...count.entries()].flatMap(([value, n]) => {
    const p = batchMonocultureProblem({ axis: 'voiceBand', value, count: n, total })
    return p === null ? [] : [p]
  })
  for (const [value, n] of count) {
    const p = populationProblem(value, n)
    if (p !== null) problems.push(p)
  }
  // 🔴 기준은 무엇을 바꿨을 때만 보고한다(바꾼 것이 없으면 null — 옛 보고 그대로)
  return { replaced, skipped, reseated, baseline: replaced.length + reseated.length > 0 ? separation : baseline, problems }
}

/**
 * 🔴 **안정 배정 — 전체 정본 universe 를 기준으로 **한 번** 계산한다** (2026-09-10).
 *
 *    앞선 판은 부르는 쪽이 넘긴 코드 목록으로 그때그때 나눴다.
 *    그래서 **같은 Persona 가 배치에 따라 다른 묶음**을 받았다 —
 *    실측: `P10` 이 단독 · 둘 · 24명 안에서 각각 다른 8건을 받았다(digest 3종).
 *    말투가 배치마다 달라지면 그 Persona 의 말투라고 부를 수 없다.
 *
 *    이제 **현재 production 정본 universe 전체로 한 번 계산하고, 실행 대상은 거기서 꺼내 쓴다.**
 *    배치 인원·순서·다른 Persona 포함 여부가 바뀌어도 결과가 같다.
 *
 * 🔴 정본 밖 코드는 **임의로 재배정하지 않는다.** 묶음을 주지 않으면
 *    `buildPrompt` 가 `REFERENCE_MISSING` 으로 막는다.
 */
export function stableAssignment(input: {
  repoRoot: string
  target?: number
  /**
   * Expansion provenance only. Runtime callers omit this and read the active
   * generation. A cohort verifier passes the baseline generation chosen by
   * `preInsertVoiceBaseline` (the newest frozen generation without the cohort)
   * so it can prove that the new append-only snapshot did not rewrite an old
   * Persona's frozen voice bundle.
   */
  supplementGeneration?: SupplementGeneration
}): {
  byCode: Map<string, VoiceReferenceBundle>
  assets: ReferenceAssetReport[]
  table: BundlePlan['table']
  blocks: string[]
  origin: string
  /** The base corpus came from the verified canonical asset, independent of display text. */
  canonicalAsset: boolean
  rows: LocalComment[]
  sourceDigest: string | null
  /** Valid frozen bundles for codes that are not production yet. */
  supplementByCode: Map<string, VoiceReferenceBundle>
} {
  const canon = loadCanonAsset()
  const dev = canon.ok ? { rows: [] as LocalComment[], assets: [] as ReferenceAssetReport[] }
    : loadLocalComments(input.repoRoot)
  const rows = canon.ok ? canon.rows : dev.rows
  const assets = canon.ok
    ? [{ path: REFERENCE_CORPUS_FILE, exists: true, posts: 0, comments: rows.length, skipped: 0 }]
    : dev.assets
  const origin = canon.ok ? '정본 자산' : `🟡 개발 자산 (정본 없음 — ${canon.code})`
  if (rows.length === 0) {
    return {
      byCode: new Map(), assets, table: [],
      blocks: [`말투 근거 자산이 없다 — ${canon.reason}`],
      origin, canonicalAsset: canon.ok, rows: [], sourceDigest: canon.sourceDigest, supplementByCode: new Map(),
    }
  }
  /**
   * 🔴 보충 스냅샷이 있으면 그 파일이 기록한 기존 universe 로 정본 배정을 다시 만들고,
   * 새 코드 묶음만 뒤에 붙인다. 새 증거가 더 쌓여도 기존 30명과 이미 고정한 새 코드는
   * 바뀌지 않는다. 스냅샷이 없거나 깨졌으면 옛 정본 경로로만 계산한다.
   */
  const supplement = canon.ok && canon.sourceDigest !== null
    ? readSupplementSnapshot({
      baseSourceDigest: canon.sourceDigest,
      generation: input.supplementGeneration,
      baseAssignmentDigestFor: (codes) => {
        // Manifest identity is independent of a caller's display/sample cap.
        const base = planBundles({ rows, personaCodes: codes })
        return assignmentDigest(new Map(base.bundles.map((bundle) => [bundle.personaCode, bundle])), codes)
      },
    })
    : { ok: false as const, code: 'SUPPLEMENT_BASE_UNKNOWN', reason: '정본 원천 digest 를 모른다' }
  const fallback = supplementFallbackPartition(PRODUCTION_PERSONA_CODES)
  const baseCodes = supplement.ok ? supplement.asset.baseCodes : fallback.baseCodes
  const plan = planBundles({ rows, personaCodes: baseCodes, target: input.target })
  const merged = supplement.ok
    ? mergeSupplementAssignment({
      productionCodes: PRODUCTION_PERSONA_CODES,
      baseCodes: supplement.asset.baseCodes,
      baseBundles: plan.bundles,
      supplementByCode: supplement.byCode,
    })
    : {
      byCode: new Map(plan.bundles.map((bundle) => [bundle.personaCode, bundle])),
      missing: fallback.missingCodes,
      baseOutside: [] as string[],
    }
  const { byCode } = merged
  const table = [...plan.table]
  const blocks = [...plan.blocks]
  if (!supplement.ok && supplement.code !== 'SUPPLEMENT_ABSENT') {
    blocks.push(`보충 말투 스냅샷이 유효하지 않다 — ${supplement.code}`)
  }
  if (!supplement.ok) {
    for (const code of merged.missing) blocks.push(`${code}: 보충 말투 스냅샷에 묶음이 없다`)
  }
  if (supplement.ok) {
    if (merged.baseOutside.length > 0) blocks.push(`보충 스냅샷 base 코드가 production 밖이다 — ${merged.baseOutside.join(',')}`)
    for (const code of merged.missing) blocks.push(`${code}: 보충 말투 스냅샷에 묶음이 없다`)
    for (const code of PRODUCTION_PERSONA_CODES.filter((candidate) => !baseCodes.includes(candidate))) {
      const bundle = byCode.get(code)
      if (bundle === undefined) continue
      table.push({
        personaCode: code,
        anchorComments: bundle.observedCount,
        safeTexts: bundle.comments.length,
        styleOnly: bundle.styleOnlyCount,
        supplements: bundle.supplementCount,
        anchorRatio: bundle.anchorRatio,
        medianLen: bundle.lengths.median,
        p90Len: bundle.lengths.p90,
      })
    }
  }
  return {
    byCode,
    assets,
    table,
    blocks,
    origin: supplement.ok ? `${origin} + 보충 스냅샷` : origin,
    canonicalAsset: canon.ok,
    rows,
    sourceDigest: canon.sourceDigest ?? sha16(JSON.stringify(rows.map((r) => r.text).sort())),
    supplementByCode: supplement.ok ? new Map(supplement.byCode) : new Map(),
  }
}

/**
 * 🔴 **투입 전 기준선** — 이 cohort 코드를 하나도 담지 않은 **가장 최근 동결 세대**의 배정 (2026-11-23).
 *
 *    cohort seed 와 DB seed 직전 검사는 "새 세대가 기존 Persona 말투를 한 바이트도 바꾸지 않았다" 를
 *    기준선 ↔ 지금 활성 배정으로 증명한다. 기준선 세대를 숫자로 박으면(옛 v1 고정) 다음 cohort 에서
 *    직전 회차 Persona 가 기준선에 없어 막히고, 숫자를 하나 더 올리면 새 세대를 자기 자신과 비교해 아무것도 증명하지 않는다.
 *    그래서 세대를 **데이터에서** 고른다 — 가장 높은 세대부터 내려가며 이 cohort 코드를 담은 세대는 건너뛰고,
 *    처음 만나는 세대가 기준선이다. 기준선은 이 cohort 를 담을 수 없으므로 자기 비교가 구조적으로 없다.
 *
 *    🔴 깨졌거나 반쪽인 세대는 건너뛰지 않고 멈춘다(`VOICE_BASELINE_INVALID`). 없는 세대는 아직 쓰지 않은 것이라 건너뛴다.
 *       끝까지 못 찾으면 `VOICE_BASELINE_MISSING` — 기존 Persona 를 덮는 기준선 없이 투입하지 않는다.
 */
export function preInsertVoiceBaseline(input: { repoRoot: string; cohortCodes: readonly string[] }):
  | { ok: true; generation: SupplementGeneration; assignment: ReturnType<typeof stableAssignment> }
  | { ok: false; code: 'VOICE_BASELINE_MISSING' | 'VOICE_BASELINE_INVALID'; reason: string } {
  const canon = loadCanonAsset()
  const canonDigest = canon.sourceDigest
  if (!canon.ok || canonDigest === null || canon.rows.length === 0) {
    return { ok: false, code: 'VOICE_BASELINE_INVALID', reason: `정본 말투 자산이 아니다 — ${canon.reason}` }
  }
  const cohort = new Set(input.cohortCodes)
  for (const generation of [...SUPPLEMENT_GENERATIONS].reverse()) {
    const snapshot = readSupplementSnapshot({
      baseSourceDigest: canonDigest,
      generation,
      baseAssignmentDigestFor: (codes) => {
        const base = planBundles({ rows: canon.rows, personaCodes: codes })
        return assignmentDigest(new Map(base.bundles.map((bundle) => [bundle.personaCode, bundle])), codes)
      },
    })
    if (!snapshot.ok && snapshot.code === 'SUPPLEMENT_ABSENT') continue
    if (!snapshot.ok) {
      return { ok: false, code: 'VOICE_BASELINE_INVALID', reason: `보충 v${generation} ${snapshot.code} — ${snapshot.reason}` }
    }
    if ([...snapshot.byCode.keys()].some((code) => cohort.has(code))) continue
    return { ok: true, generation, assignment: stableAssignment({ repoRoot: input.repoRoot, supplementGeneration: generation }) }
  }
  return { ok: false, code: 'VOICE_BASELINE_MISSING', reason: '이 cohort 코드를 담지 않은 동결 보충 세대가 없다' }
}

/**
 * 🔴 **⑧ seed 재사용 — 같은 seed 를 받은 Persona 가 몇 명인가** (2026-09-29).
 *
 *    계약(§3-⑧ · 안전·독창성 게이트 설계): seed 재사용은 "같은 source comment seed 가
 *    **여러 페르소나에게** 반복 배분" 되는 것이고, **persona 단위가 아니라 전체 단위**로 본다.
 *    이 경로의 seed 는 고정 배정 reference 묶음의 댓글이다. 그래서 내 묶음의 댓글 하나하나가
 *    **몇 개의 묶음에 들어 있는가**를 세고, 그중 최대를 돌려준다(겹침 하나도 재사용이다).
 *
 *    🔴 앞판(`comments + queue + 1`)은 **그 Persona 의 댓글 이력**을 셌다 — 다른 축이다.
 *       같은 댓글을 Comment 와 PUBLISHED Queue 로 두 번 세어, 댓글 1건을 단 Persona 는
 *       3 → ⑧ regenerate 로 **영구히** 막혔다(2026-09-28·29 운영 반례 P01).
 *       자기 말투 반복은 ⑧ 의 반복 축(`priorTexts` 말끝·시작어절·3-gram)이 본다.
 *    🔴 이 Persona 에게 묶음이 없으면(배정이 통째로 비었어도) `1` — 받은 seed 가 없으니 나눈 seed 도 없다.
 *       생성 경로도 같은 뜻으로 읽는다(배정이 비면 reference 없이 부르고, 일부만 없으면 그 대상만
 *       `REFERENCE_MISSING`). 여기서 null 을 내면 materializer 가 **회차 전체**를 멈춘다 —
 *       fail-closed 가 정상 대상까지 막는다(CI 격리 DB 검사가 실제로 그렇게 멈췄다).
 *    🔴 `null`(못 셈)은 **배정을 읽다 실패한 경우**뿐이다 — 호출부(`makeDbTargetSource`)가 예외를 null 로 바꾼다.
 */
export function referenceSeedShareCount(
  byCode: ReadonlyMap<string, VoiceReferenceBundle>,
  personaCode: string,
): number | null {
  const mine = byCode.get(personaCode)
  if (mine === undefined || mine.comments.length === 0) return 1
  const holders = new Map<string, number>()
  for (const b of byCode.values()) {
    for (const t of new Set(b.comments.map((c) => c.text))) holders.set(t, (holders.get(t) ?? 0) + 1)
  }
  return Math.max(...mine.comments.map((c) => holders.get(c.text) ?? 1))
}

/**
 * 🔴 **생성 경로가 쓰는 단일 진입점.**
 *
 *    고정 배정에서 **필요한 것만 꺼낸다.** 여기서 다시 나누지 않는다 —
 *    나누는 순간 배치에 따라 달라진다.
 */
export function bundlesForPersonas(input: {
  repoRoot: string
  personaCodes: readonly string[]
  target?: number
}): {
  byCode: Map<string, VoiceReferenceBundle>
  assets: ReferenceAssetReport[]
  table: BundlePlan['table']
  blocks: string[]
  origin: string
  canonicalAsset: boolean
  rows: LocalComment[]
  sourceDigest: string | null
  /** 🔴 댓글 꼴 풀 — 같은 자산 행에서 거른다(`commentFormPool`). 꼴 값만 쓴다. 자산이 없으면 비어 있다 */
  formPool: string[]
} {
  const all = stableAssignment({ repoRoot: input.repoRoot, target: input.target })
  const want = [...new Set(input.personaCodes)]
  const byCode = new Map<string, VoiceReferenceBundle>()
  const blocks = [...all.blocks]
  for (const code of want) {
    if (!isProductionPersonaCode(code)) {
      // 🔴 정본 밖은 채우지 않는다. 받지 못하면 buildPrompt 가 막는다
      blocks.push(`${code}: production 정본 universe 밖이다 — reference 를 주지 않는다`)
      continue
    }
    const b = all.byCode.get(code)
    if (b === undefined) {
      blocks.push(`${code}: anchor 가 모자라 묶음이 서지 않았다`)
      continue
    }
    byCode.set(code, b)
  }
  return {
    byCode,
    assets: all.assets,
    table: all.table.filter((t) => byCode.has(t.personaCode)),
    blocks,
    origin: all.origin,
    canonicalAsset: all.canonicalAsset,
    rows: all.rows,
    sourceDigest: all.sourceDigest,
    formPool: commentFormPool(all.rows),
  }
}

/**
 * 🔴 **식별자 유출 검사** — 근거 텍스트가 작성자 식별자와 **같은지** 본다.
 *
 * 🔴 **회차에서는 이 함수를 쓰지 않는다.** 회차 시점에 남아 있는 것은 불투명
 *    `speakerId` 뿐이라, 그것을 "작성자" 라고 부르며 대조하면 **늘 0건**이 나온다 —
 *    검사한 적 없는 것을 검사했다고 보고하는 셈이다.
 *    실제 작성자명 대조는 **자산 생성 시점에만** 가능하고,
 *    회차는 그 증거를 `inheritedIdentityLeakCheck` 로 이어받는다.
 */
export function identityLeakCheck(input: {
  texts: readonly string[]
  authors: readonly string[]
}): IdentityLeakCheck {
  const names = new Set(input.authors.map((a) => a.trim()).filter((a) => a !== ''))
  const hits = input.texts.filter((t) => names.has(t.trim())).length
  return {
    ran: true,
    hits,
    detail: hits === 0
      ? `근거 ${input.texts.length}건 대 식별자 ${names.size}개 — 일치 0`
      : `근거 텍스트가 식별자와 같은 것 ${hits}건`,
  }
}

/**
 * 🔴 **자산 manifest 의 검사 증거를 이어받는다.**
 *    이어받을 것이 없으면 **`ran: false`** 다 — 회차가 스스로 돌린 척하지 않는다.
 */
export function inheritedIdentityLeakCheck(): IdentityLeakCheck {
  try {
    if (!existsSync(REFERENCE_MANIFEST_FILE)) {
      return { ran: false, hits: 0, detail: '자산 manifest 가 없어 이어받을 증거가 없다' }
    }
    const m = JSON.parse(readFileSync(REFERENCE_MANIFEST_FILE, 'utf-8')) as
      { identityLeakCheck?: { ran?: unknown; hits?: unknown; detail?: unknown } }
    const l = m.identityLeakCheck
    if (l === undefined || typeof l.ran !== 'boolean' || typeof l.hits !== 'number'
      || typeof l.detail !== 'string') {
      return { ran: false, hits: 0, detail: '자산 manifest 의 검사 기록을 읽지 못했다' }
    }
    return {
      ran: l.ran,
      hits: l.hits,
      detail: `자산 생성 시점 실제 작성자명 대조를 이어받음 — ${l.detail}`,
    }
  } catch {
    return { ran: false, hits: 0, detail: '자산 manifest 를 읽지 못했다' }
  }
}

/**
 * 🔴 **회차가 남길 manifest.** 이것이 없으면 canon 승격이 막힌다.
 *    묶음 digest 는 **텍스트만**으로 낸다 — 작성자가 digest 에도 들어가지 않는다.
 */
export function buildReferenceManifest(input: {
  sourceDigest: string
  rows: readonly LocalComment[]
  bundles: readonly VoiceReferenceBundle[]
}): ReferenceManifest {
  const texts = input.rows.map((r) => r.text)
  const sanitizedCorpusDigest = sha16(JSON.stringify(texts.slice().sort()))
  const personaBundleDigest = sha16(JSON.stringify(
    input.bundles.map((b) => [b.personaCode, b.comments.map((c) => c.text)]),
  ))
  return {
    sanitizerVersion: SANITIZER_VERSION,
    sourceDigest: input.sourceDigest,
    sanitizedCorpusDigest,
    commentCount: texts.length,
    personaBundleDigest,
    identityLeakCheck: inheritedIdentityLeakCheck(),
  }
}

/**
 * 🔴 **실제 코퍼스 분포로 역할을 배정한다.**
 *    고정 교대는 인위적 균등 분배다 — 실제 댓글은 `other` 가 81.3% 다.
 * 🔴 분포는 **자산에서 매번 다시 잰다.** 최대잉여법 · 무작위 없음 · 재현 가능.
 */
export function allocateRolesByCorpus(input: {
  rows: readonly LocalComment[]
  roles: readonly string[]
  count: number
}): { roles: string[]; distribution: { role: string; corpusPct: number; assigned: number }[] } {
  const seen = new Map<string, number>()
  for (const r of input.rows) {
    const k = classifyReaction(r.text)
    seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  const total = input.rows.length || 1
  const usable = input.roles.map((role) => ({ role, n: seen.get(role) ?? 0 }))
  const sum = usable.reduce((a, x) => a + x.n, 0) || 1
  const base = usable.map((x) => {
    const share = (x.n / sum) * input.count
    return { ...x, share, floor: Math.floor(share) }
  })
  let left = input.count - base.reduce((a, x) => a + x.floor, 0)
  const order = base.slice().sort((a, b) =>
    (b.share - b.floor) - (a.share - a.floor) || b.n - a.n || a.role.localeCompare(b.role))
  const assigned = new Map(base.map((x) => [x.role, x.floor]))
  for (const o of order) {
    if (left <= 0) break
    assigned.set(o.role, (assigned.get(o.role) ?? 0) + 1)
    left -= 1
  }
  const roles: string[] = []
  for (const x of base.slice().sort((a, b) => (assigned.get(b.role) ?? 0) - (assigned.get(a.role) ?? 0)
    || a.role.localeCompare(b.role))) {
    for (let k = 0; k < (assigned.get(x.role) ?? 0); k += 1) roles.push(x.role)
  }
  return {
    roles,
    distribution: base.map((x) => ({
      role: x.role,
      corpusPct: Math.round((x.n / total) * 1000) / 10,
      assigned: assigned.get(x.role) ?? 0,
    })),
  }
}
