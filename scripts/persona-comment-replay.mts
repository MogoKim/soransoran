#!/usr/bin/env tsx
/**
 * 추가 댓글 자리 **발행 없는 재생성** — 🔴 DB write 0 · 발행 0 · 장부 write 0 · 시도 기억 write 0
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-replay.mts --slots=<자리.json> --out=<결과.json>
 *       입력 조립까지(기본 · provider 호출 0)
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-replay.mts --slots=... --out=... --call --max-calls=N --max-usd=X [--repeat=K]
 *       🔴 유료 — 상한 둘을 다 적어야 부른다. 넘기 전에 멈춘다
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-replay.mts --compare=<앞.json>,<뒤.json> --md=<표.md>
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-replay.mts --prompt-diff=<앞.json>,<뒤.json> --md=<diff.md>
 *       두 판(예: origin/main worktree 와 이 판)이 dry 로 만든 프롬프트를 자리마다 줄 단위로 나란히 — 빠진 줄 · 더한 줄만(DB · provider 0)
 *   npx tsx ... --slots=... --out=... --texts-from=<앞 판 결과.json>
 *       다른 판의 생성 글을 이 판의 관문으로 다시 잰다(호출 0)
 *   (공통) --env-from=<env 파일>  DB 주소 · 키를 그 파일에서 읽기만 한다(복사 · 출력 0). 없으면 정본 env 경로
 *       두 판을 같은 자리끼리 나란히 놓는다(DB · provider 0)
 *
 * 🔴 **왜 있나** (2026-11-29 · 품질 근본 설계 E 순서 0). 댓글 생성 코드를 바꿀 때마다 운영에 내보내지 않고
 *    같은 예시 자리를 지금 코드와 바꾼 코드로 다시 만들어 나란히 본다. 읽기 검수가 짚은 결함이 줄었는지,
 *    결함이 없던 자리에 새 결함이 생겼는지를 배포 전에 잰다.
 *
 * 🔴 **운영과 같은 길을 쓴다 — 적재(writer)만 메모리다.**
 *      · 자리 입력 글 칸 — `followupInputPostOf`(추가 댓글 회차와 같은 함수)
 *      · 입력 · 프롬프트 — `buildCommentInput` · `buildPromptFromInput`(말투 근거 · 꼴 풀은 `bundlesForPersonas`)
 *      · 호출 — `callProvider`(이 저장소의 단일 유료 경로) · 모델은 확정 정본(`readConfirmedSelection`) · thinking 은 운영값
 *      · 관문 — `checkCommentCandidate` · `judgeFollowupText`(운영과 같은 판정 · 막아도 기록만 한다)
 *    장부(`SupplyLlmSession`)는 지나지 않는다 — 운영 장부에 시험 호출을 적지 않는다. 비용은 응답 토큰으로 직접 센다.
 *
 * 🔴 **자리는 이미 공개된 추가 댓글 하나다.** 그 댓글이 만들어지던 순간의 글 · 앞 댓글 · 화자 · 순번 · 역할을
 *    DB 에서 읽어 다시 세운다(그 댓글보다 먼저 달린 살아 있는 댓글만). 첫 댓글 자리(순번 1)는 이 도구 범위 밖이다.
 *    재현이 운영과 다를 수 있는 곳: 지운 댓글의 지운 시각 · 앞 댓글 순서(DB 반환 순서 대신 시각순) · 이 Mac 의 말투 근거 자산.
 *
 * 🔴 **원문 저장 금지.** 결과 파일에는 우리 사이트에 공개된 글 · 댓글과 우리가 만든 입력만 남긴다.
 *    시스템 프롬프트의 "평소 말버릇(실제 댓글)" 절은 원문이라 결과 파일에서 지우고 줄 수만 남긴다(전체는 해시로만).
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'

import { buildCommentInput, voiceEvidenceFromAssets, type CommentInput } from '../src/lib/persona-comment-input'
import { endingKindOf } from '../src/lib/persona-comment-form'
import { FOLLOWUP_KEY_PREFIX, judgeFollowupText, type FollowupSpeaker, type FollowupTarget } from '../src/lib/persona-comment-followup'
import { isAdviceForbidden } from '../src/lib/persona-reaction-roles'
import { judgeSourceContext } from '../src/lib/persona-comment-source-context'
import { POST_VISIBILITY_SELECT, pickPostVisibility } from '../src/lib/post-visibility'
import { readConfirmedSelection } from '../src/lib/persona-comment-provenance'
import { AUTO_COMMENT_THINKING_LEVEL } from '../src/lib/persona-comment-auto-lane'
import { priceOf } from '../src/lib/llm-pricing'
import { COMMENT_CALL_SHAPE } from '../src/lib/persona-comment-cost'
import { buildPromptFromInput, formForInput } from './lib/persona-comment-bridge'
import { firstPostOrdinalOf, threadPlanOf } from '../src/lib/persona-thread-plan'
import { threadSourceForPost } from '../src/lib/persona-thread-target'
import { judgePostAuthor } from '../src/lib/persona-comment-release'
import { THREAD_SOURCE_QUEUE_SELECT, sourceCommentCountOf, threadSourceByPost, threadSourceQueueWhereOf } from '../src/lib/persona-thread-source'
import { followupInputPostOf } from './lib/persona-comment-followup-run.mjs'
import { gateInputOf, sourceTextsOf, type GateContext } from './lib/persona-comment-targets'
import { loadMemberNames, loadPersonaDisplayNames } from './lib/persona-name-collision-sets.mjs'
import { checkCommentCandidate } from './lib/persona-comment-candidate.mjs'
import { bundlesForPersonas, referenceSeedShareCount } from './lib/persona-reference-store.mjs'
import { callProvider, type ProviderModel } from './lib/voice-m3-provider.mjs'
import { parseCandidate } from './lib/persona-prompt'
import { fillDbConnection, readEnvKeys } from './lib/ops-signals.mjs'

// ─────────────────────────────────────────────────────────
// 인자
// ─────────────────────────────────────────────────────────
const argOf = (k: string): string | undefined => {
  const v = process.argv.find((a) => a.startsWith(`--${k}=`))
  return v === undefined ? undefined : v.slice(k.length + 3)
}
const CALL = process.argv.includes('--call')
/** 말투 근거가 없는 자리도 근거 없이 프롬프트 모양만 세워 본다(보기 전용 · 유료 모드는 그 자리를 부르지 않는다) */
const STRUCTURE = process.argv.includes('--structure')
const COMPARE = argOf('compare')
const PROMPT_DIFF = argOf('prompt-diff')
/**
 * 다른 판이 만든 생성 글을 이 판의 관문으로 다시 잰다(호출 0) — 관문 코드가 같은 판끼리 막힘 칸(⑧ 등)을 같은 자로 맞춘다.
 * 앞 판 도구가 관문별 막힘을 적지 않았을 때 쓴다. 글 · 입력 · 관문 맥락은 이 판에서 다시 세운다.
 */
const TEXTS_FROM = argOf('texts-from')

export type ReplaySlot = { label: string; group: string; commentId: string }

export type ReplayRow = {
  label: string
  group: string
  commentId: string
  postId: string
  status: 'BUILT' | 'SKIPPED' | 'BLOCKED'
  /** 이 Mac 에 그 Persona 의 말투 근거가 없어 근거 없이 모양만 세웠다(`--structure`) — 유료 호출 대상이 아니다 */
  referenceMissing: boolean
  reason: string
  ordinal: number | null
  role: string | null
  speaker: '글쓴이' | '돌아온 사람' | '새 사람' | null
  /** 답하는 댓글을 쓴 사람 — 글쓴이 · 이 화자 자신 · 다른 Persona · 실회원 */
  replyToWriter: '글쓴이' | '자기' | '다른 Persona' | '실회원' | null
  /** 본문 말투(문장 끝 요 · 다 수 — 니다는 요로 센다) */
  bodyTone: { yo: number; da: number; level: '요' | '다' | '없음' } | null
  postTitle: string
  /** 그 자리에 실제로 공개된 댓글(우리 산출물) */
  published: string
  form: unknown
  /** userPayload 전체(우리 글 · 우리 댓글 요약 · 꼴 값) */
  userPayload: string | null
  /** 시스템 프롬프트 — 실제 댓글(말버릇) 절은 지우고 줄 수만 남긴다 */
  systemPromptRedacted: string | null
  systemPromptSha: string | null
  generations: ReplayGeneration[]
}

export type ReplayGeneration = {
  n: number
  ok: boolean
  text: string | null
  errorCode: string | null
  endingKind: string | null
  /** 반말 '-다' 로 끝나는가(니다 제외) */
  plainDa: boolean | null
  gateStatus: string | null
  /** 통과가 아닌 관문(⑧ 되풀이 등) — `관문:결과` */
  gateBlocks: string[] | null
  followupTextOk: boolean | null
  inputTokens: number | null
  outputTokens: number | null
  usd: number | null
}

/** 문장 끝 반말 '-다'(…니다 는 존댓말이라 뺀다) — 보고용 잣대 · 제품 판정이 아니다 */
export function plainDaOf(text: string): boolean {
  if (endingKindOf(text) !== '다') return false
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '')
  const last = (lines.at(-1) ?? '').replace(/[^가-힣]+$/u, '')
  const word = last.split(/[^가-힣]+/).filter((w) => w !== '').at(-1) ?? ''
  return word.endsWith('다') && !word.endsWith('니다')
}

/** 본문 말투 — 문장 조각마다 말끝 종류를 세어 요 · 다 가운데 많은 쪽. 니다는 존댓말(요)로 센다 · 보고용 */
export function bodyToneOf(body: string): { yo: number; da: number; level: '요' | '다' | '없음' } {
  const parts = body.split(/(?<=[.?!~…])\s+|\n+/).map((s) => s.trim()).filter((s) => /[가-힣]/.test(s))
  let yo = 0
  let da = 0
  for (const s of parts) {
    const k = endingKindOf(s)
    if (k === '요') yo += 1
    else if (k === '다') { if (plainDaOf(s)) da += 1; else yo += 1 }
  }
  return { yo, da, level: yo === 0 && da === 0 ? '없음' : yo >= da ? '요' : '다' }
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16)

/** 🔴 실제 댓글(말버릇) 절 — 원문이다. 결과 파일에는 줄 수만 남긴다 */
export function redactReference(systemPrompt: string): string {
  const lines = systemPrompt.split('\n')
  const out: string[] = []
  let skipping = false
  let dropped = 0
  for (const l of lines) {
    if (l.startsWith('## 당신의 평소 말버릇')) { skipping = true; out.push(l); continue }
    if (skipping && l.startsWith('## ')) { out.push(`(실제 댓글 ${dropped}줄 — 원문이라 싣지 않음)`, ''); skipping = false }
    if (skipping) { if (l.startsWith('- ')) dropped += 1; continue }
    out.push(l)
  }
  return out.join('\n')
}

const formOfPayload = (payload: string): unknown => {
  const i = payload.indexOf('\n[꼴]\n')
  if (i < 0) return null
  try { return JSON.parse(payload.slice(i + '\n[꼴]\n'.length).split('\n')[0] ?? '') } catch { return null }
}

// ─────────────────────────────────────────────────────────
// 나란히 — DB · provider 0
// ─────────────────────────────────────────────────────────
function compare(aPath: string, bPath: string, mdPath: string | undefined): void {
  const a = JSON.parse(readFileSync(aPath, 'utf-8')) as { variant: string; rows: ReplayRow[] }
  const b = JSON.parse(readFileSync(bPath, 'utf-8')) as { variant: string; rows: ReplayRow[] }
  const bOf = new Map(b.rows.map((r) => [r.commentId, r]))
  const esc = (s: string | null): string => (s ?? '—').replace(/\|/g, '｜').replace(/\n/g, ' / ')
  const lines: string[] = [
    `| 자리 | 묶음 | 화자 → 대상 | 꼴 말끝 ${a.variant} → ${b.variant} | 실제 공개 | ${a.variant} | ${b.variant} |`,
    '|---|---|---|---|---|---|---|',
  ]
  const tally = { [a.variant]: { authorDa: 0, authorN: 0, gens: 0 }, [b.variant]: { authorDa: 0, authorN: 0, gens: 0 } }
  for (const ra of a.rows) {
    const rb = bOf.get(ra.commentId)
    if (rb === undefined) continue
    const fa = (ra.form as { 말끝?: string } | null)?.말끝 ?? '—'
    const fb = (rb.form as { 말끝?: string } | null)?.말끝 ?? '—'
    for (const [v, r] of [[a.variant, ra], [b.variant, rb]] as const) {
      for (const g of r.generations) {
        tally[v]!.gens += 1
        if (r.speaker === '글쓴이' && r.bodyTone?.level === '요' && g.ok) { tally[v]!.authorN += 1; if (g.plainDa === true) tally[v]!.authorDa += 1 }
      }
    }
    const gen = (r: ReplayRow): string => r.generations.length === 0 ? '(호출 없음)'
      : r.generations.map((g) => (g.ok ? `${esc(g.text)}${g.plainDa === true ? ' 〔반말〕' : ''}${g.gateStatus !== null && g.gateStatus !== 'PASS' ? ` 〔관문 ${g.gateStatus}〕` : ''}` : `〔${g.errorCode}〕`)).join(' ∥ ')
    lines.push(`| ${esc(ra.label)} | ${ra.group} | ${ra.speaker ?? '—'} → ${ra.replyToWriter ?? '글'} | ${fa} → ${fb} | ${esc(ra.published)} | ${gen(ra)} | ${gen(rb)} |`)
  }
  const head = Object.entries(tally).map(([v, t]) => `${v}: 생성 ${t.gens} · 존댓말 본문 글쓴이 답글 ${t.authorN} 중 반말 '-다' 끝 ${t.authorDa}`).join(' / ')
  const md = [`# 재생성 나란히 — ${a.variant} ↔ ${b.variant}`, '', head, '', ...lines, ''].join('\n')
  if (mdPath !== undefined) writeFileSync(mdPath, md)
  console.log(head)
  console.log(`자리 ${a.rows.length} · 짝 ${lines.length - 2}${mdPath === undefined ? '' : ` → ${mdPath}`}`)
}

/** 줄 단위 차이 — 빠진 줄(-) · 더한 줄(+)만. 최장 공통 부분열(프롬프트는 수백 줄이라 그대로 센다) */
export function lineDiffOf(before: string, after: string): string[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const L: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) {
    L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  }
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1 } else if (L[i + 1]![j]! >= L[i]![j + 1]!) { out.push(`- ${a[i]}`); i += 1 } else { out.push(`+ ${b[j]}`); j += 1 }
  }
  for (; i < a.length; i += 1) out.push(`- ${a[i]}`)
  for (; j < b.length; j += 1) out.push(`+ ${b[j]}`)
  return out
}

/**
 * 🔴 **프롬프트 나란히(댓글 ② 전후 비교)** — 두 판의 dry 결과(같은 자리 파일)를 자리마다 줄 단위로 비교한다. DB · provider 0.
 *    말버릇 절은 결과 파일에서 이미 지워져 있다(`redactReference`) — 원문은 이 표에도 없다.
 */
function promptDiff(aPath: string, bPath: string, mdPath: string | undefined): void {
  const a = JSON.parse(readFileSync(aPath, 'utf-8')) as { variant: string; rows: ReplayRow[] }
  const b = JSON.parse(readFileSync(bPath, 'utf-8')) as { variant: string; rows: ReplayRow[] }
  const bOf = new Map(b.rows.map((r) => [r.commentId, r]))
  const out: string[] = [`# 프롬프트 나란히 — ${a.variant} → ${b.variant}`, '']
  let paired = 0
  let changed = 0
  for (const ra of a.rows) {
    const rb = bOf.get(ra.commentId)
    if (rb === undefined || ra.userPayload === null || rb.userPayload === null) continue
    paired += 1
    const sys = lineDiffOf(ra.systemPromptRedacted ?? '', rb.systemPromptRedacted ?? '')
    const user = lineDiffOf(ra.userPayload, rb.userPayload)
    if (sys.length + user.length > 0) changed += 1
    out.push(`## ${ra.label} · ${ra.speaker ?? '—'} → ${ra.replyToWriter ?? '글'} · 「${ra.postTitle}」`, '',
      `실제 공개: ${ra.published.replace(/\n/g, ' / ')}`, '',
      '```diff', '# system', ...(sys.length === 0 ? ['(같음)'] : sys), '# user', ...(user.length === 0 ? ['(같음)'] : user), '```', '')
  }
  const head = `짝 ${paired} · 바뀐 자리 ${changed}`
  out.splice(2, 0, head, '')
  if (mdPath !== undefined) writeFileSync(mdPath, out.join('\n'))
  console.log(`${head}${mdPath === undefined ? '' : ` → ${mdPath}`}`)
}

// ─────────────────────────────────────────────────────────
// 재생성
// ─────────────────────────────────────────────────────────
async function replay(): Promise<void> {
  const slotsPath = argOf('slots')
  const outPath = argOf('out')
  const variant = argOf('variant') ?? 'replay'
  if (slotsPath === undefined || outPath === undefined) { console.error('--slots= · --out= 가 필요하다'); process.exit(2) }
  const maxCalls = Number(argOf('max-calls') ?? NaN)
  const maxUsd = Number(argOf('max-usd') ?? NaN)
  const repeat = Math.max(1, Math.floor(Number(argOf('repeat') ?? 1)))
  if (CALL && (!Number.isFinite(maxCalls) || maxCalls <= 0 || !Number.isFinite(maxUsd) || maxUsd <= 0)) {
    console.error('🔴 유료 모드는 --max-calls= · --max-usd= 를 둘 다 적어야 한다 — 부르지 않는다'); process.exit(2)
  }
  const slots = JSON.parse(readFileSync(slotsPath, 'utf-8')) as ReplaySlot[]
  // 🔴 env 는 복사하지 않고 경로로 읽기만 한다(`--env-from`) — 값은 어디에도 찍지 않는다. 없으면 정본 env(`readEnvKeys` 기본 경로)
  const envFrom = argOf('env-from')
  const envKeys = ['DATABASE_URL', 'DIRECT_URL', ...(CALL ? ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY'] : [])]
  const envRead = envFrom === undefined ? readEnvKeys(envKeys) : readEnvKeys(envKeys, envFrom)
  if (!envRead.ok) { console.error(`env 를 읽지 못했다 — ${envFrom === undefined ? '정본 경로' : '--env-from 경로'}`); process.exit(2) }
  for (const [k, v] of Object.entries(envRead.values)) if ((process.env[k] ?? '') === '' && v !== '') process.env[k] = v
  if (!fillDbConnection()) { console.error('DB 주소를 읽지 못했다'); process.exit(2) }

  const canon = readConfirmedSelection()
  const model = canon.selection?.winner ?? null
  const price = model === null ? null : priceOf(model)
  if (CALL) {
    if (model === null || price === null) { console.error(`🔴 확정 모델 · 단가를 읽지 못했다 — ${canon.detail}`); process.exit(2) }
  }
  const perCallEstimate = price === null ? null
    : (COMMENT_CALL_SHAPE.inputTokens * price.inputPerMTok + COMMENT_CALL_SHAPE.outputTokens * price.outputPerMTok) / 1_000_000

  const prisma = new PrismaClient()
  const rows: ReplayRow[] = []
  let calls = 0
  let spent = 0
  let stopped: string | null = null
  try {
    // ── 읽기(findMany 만) ──
    const ids = slots.map((s) => s.commentId)
    const targets = await prisma.comment.findMany({
      where: { id: { in: ids } },
      select: { id: true, postId: true, parentId: true, personaId: true, createdAt: true, content: true },
    })
    const tOf = new Map(targets.map((t) => [t.id, t]))
    const queues = await prisma.personaApprovalQueue.findMany({
      where: { publishedCommentId: { in: ids } }, select: { publishedCommentId: true, reactionType: true, dedupKey: true },
    })
    const qOf = new Map(queues.map((q) => [q.publishedCommentId, q]))
    const postIds = [...new Set(targets.map((t) => t.postId))]
    const posts = await prisma.post.findMany({
      where: { id: { in: postIds } },
      select: {
        id: true, title: true, content: true, boardType: true, personaId: true, authorId: true, sourceSite: true, publishAt: true, createdAt: true, ...POST_VISIBILITY_SELECT,
        // 🔴 작성자 유형(`judgePostAuthor`) — 실회원 글의 대화 크기(3)를 회차·발행 트랜잭션과 같은 판독으로 세운다
        source: true, operatorWriterId: true, persona: { select: { code: true } },
        author: { select: { providerId: true, isAdmin: true, _count: { select: { accounts: true } } } },
        comments: { select: { id: true, parentId: true, createdAt: true, isDeleted: true, commentOrigin: true, personaId: true, authorId: true, content: true } },
      },
    })
    const pOf = new Map(posts.map((p) => [p.id, p]))
    // 🔴 대화 계획(물음 답 자리 · 댓글 ②)은 회차와 같은 판독으로 세운다 — 원천 댓글 수 재료도 같은 조회 모양(읽기만)
    const threadSourceOf = threadSourceByPost(await prisma.originalPostApprovalQueue.findMany({ where: threadSourceQueueWhereOf(postIds), select: THREAD_SOURCE_QUEUE_SELECT }))
    const personaIds = [...new Set(targets.flatMap((t) => (t.personaId === null ? [] : [t.personaId])))]
    const personas = await prisma.persona.findMany({
      where: { id: { in: personaIds } },
      select: {
        id: true, code: true, identity: true, voiceCore: true, voiceVariations: true, ageBand: true, region: true, lifeStage: true,
        noGoTopics: true, noGoExpressions: true, forbiddenReactionRoles: true,
        comments: { where: { isDeleted: false }, select: { content: true, createdAt: true } },
        posts: { where: { status: 'PUBLISHED' }, select: { id: true, title: true, createdAt: true, publishAt: true } },
      },
    })
    const peOf = new Map(personas.map((p) => [p.id, p]))
    // 🔴 ⑥-A 두 집합 — 운영 회차와 같은 읽기로 실회원 · Persona 를 가른다
    const names = CALL || TEXTS_FROM !== undefined
      ? { knownNames: await loadMemberNames(prisma), personaNames: await loadPersonaDisplayNames(prisma) }
      : undefined
    // 🔴 다시 잴 글 — 우리 산출물(생성 글)만 담긴 앞 판 결과 파일
    const priorRows = new Map(TEXTS_FROM === undefined ? []
      : (JSON.parse(readFileSync(TEXTS_FROM, 'utf-8')) as { rows: ReplayRow[] }).rows.map((r) => [r.commentId, r] as const))
    const reference = bundlesForPersonas({ repoRoot: process.cwd(), personaCodes: personas.map((p) => p.code) })
    console.log(`자리 ${slots.length} · 글 ${posts.length} · Persona ${personas.length} · 말투 근거 ${reference.byCode.size}명 · 꼴 풀 ${reference.formPool.length} · 모델 ${model ?? '(없음)'}`)
    for (const b of reference.blocks.slice(0, 5)) console.log(`  근거 ${b}`)

    for (const slot of slots) {
      const t = tOf.get(slot.commentId)
      const base: ReplayRow = {
        label: slot.label, group: slot.group, commentId: slot.commentId, postId: t?.postId ?? '', status: 'SKIPPED', reason: '', referenceMissing: false,
        ordinal: null, role: null, speaker: null, replyToWriter: null, bodyTone: null, postTitle: '', published: t?.content ?? '',
        form: null, userPayload: null, systemPromptRedacted: null, systemPromptSha: null, generations: [],
      }
      const q = qOf.get(slot.commentId)
      const post = t === undefined ? undefined : pOf.get(t.postId)
      const pe = t?.personaId === null || t === undefined ? undefined : peOf.get(t.personaId)
      if (t === undefined || post === undefined || pe === undefined) { rows.push({ ...base, reason: '댓글 · 글 · Persona 를 찾지 못했다' }); continue }
      base.postTitle = post.title
      base.bodyTone = bodyToneOf(post.content)
      if (q === undefined || !q.dedupKey.startsWith(FOLLOWUP_KEY_PREFIX)) { rows.push({ ...base, reason: '첫 댓글 자리(순번 1) — 이 도구 범위 밖' }); continue }
      const ordinal = Number(q.dedupKey.slice(q.dedupKey.lastIndexOf(':') + 1))
      const at = t.createdAt.getTime()
      const byId = new Map(post.comments.map((c) => [c.id, c]))
      const liveComments = post.comments
        .filter((c) => !c.isDeleted && c.createdAt.getTime() < at)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      const contentOf = new Map(post.comments.map((c) => [c.id, c.content]))
      const parent = t.parentId === null ? undefined : byId.get(t.parentId)
      const rootOf = (id: string): string => { let c = byId.get(id); while (c?.parentId) c = byId.get(c.parentId); return c?.id ?? id }
      const target: FollowupTarget = parent === undefined
        ? { kind: 'post', hook: q.reactionType as FollowupTarget['hook'] }
        : { kind: 'reply', commentId: parent.id, hook: q.reactionType as FollowupTarget['hook'], threadRootId: rootOf(parent.id) }
      const grand = parent?.parentId === null || parent === undefined ? undefined : byId.get(parent.parentId)
      const speaker: FollowupSpeaker = t.personaId === post.personaId ? { kind: 'author', personaId: pe.id }
        : grand !== undefined && grand.personaId === t.personaId ? { kind: 'returning', personaId: pe.id } : { kind: 'other' }
      const recentTexts = pe.comments.filter((c) => c.createdAt.getTime() < at)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime()).map((c) => c.content)
      const ownPostTitles = pe.posts.filter((p) => p.id !== post.id && (p.publishAt ?? p.createdAt).getTime() < at).map((p) => p.title)
      const publishedAtMs = (post.publishAt ?? post.createdAt).getTime()
      const inputPost = followupInputPostOf({
        post: { id: post.id, title: post.title, content: post.content, boardType: String(post.boardType), publishedAtMs },
        liveComments: liveComments.map((c) => ({ id: c.id, commentOrigin: String(c.commentOrigin), personaId: c.personaId, authorId: c.authorId })),
        contentOf, seat: { ordinal, target, speaker },
        persona: { ageBand: pe.ageBand, region: pe.region, identity: pe.identity }, authorPersonaId: post.personaId, postAuthorId: post.authorId, ownPostTitles,
        firstPostOrdinal: firstPostOrdinalOf(threadPlanOf(post.id, threadSourceForPost(judgePostAuthor({
          authorPersonaCode: post.persona?.code ?? null, authorOperatorWriterId: post.operatorWriterId, source: post.source,
          authorRealMember: { accountCount: post.author._count.accounts, providerId: post.author.providerId },
          authorIsAdmin: post.author.isAdmin, visibility: pickPostVisibility(post),
        }).kind, sourceCommentCountOf(threadSourceOf.get(post.id) ?? null)), publishedAtMs)),
      })
      const built = buildCommentInput({
        persona: {
          code: pe.code, ageBand: pe.ageBand, region: pe.region, lifeStage: pe.lifeStage, identity: pe.identity,
          voiceCore: pe.voiceCore, voiceVariations: pe.voiceVariations, noGoTopics: pe.noGoTopics,
          noGoExpressions: pe.noGoExpressions, forbiddenReactionRoles: pe.forbiddenReactionRoles,
        },
        post: inputPost, reactionRole: q.reactionType,
        voice: voiceEvidenceFromAssets({ voiceCore: pe.voiceCore, voiceVariations: pe.voiceVariations, recentTexts }),
        memory: { has: false, note: '' },
      })
      const row: ReplayRow = {
        ...base, ordinal, role: q.reactionType,
        speaker: speaker.kind === 'author' ? '글쓴이' : speaker.kind === 'returning' ? '돌아온 사람' : '새 사람',
        replyToWriter: parent === undefined ? null
          : parent.commentOrigin !== 'PERSONA' ? '실회원'
          : parent.personaId === post.personaId ? '글쓴이' : parent.personaId === t.personaId ? '자기' : '다른 Persona',
      }
      if (!built.ok) { rows.push({ ...row, status: 'BLOCKED', reason: `입력 ${built.blocks.map((b) => b.code).join(' · ')}` }); continue }
      const input: CommentInput = built.input
      // 🔴 꼴은 프롬프트와 같은 함수로 따로 한 번 더 잰다 — 말투 근거가 없어 프롬프트가 막혀도 꼴은 보인다
      row.form = formForInput(input, reference.formPool)
      const bundle = reference.byCode.get(pe.code)
      // 🔴 [지금] — 그 댓글이 만들어지던 시각(`at`)으로 다시 세운다(댓글 ②)
      const real = buildPromptFromInput(input, recentTexts, bundle, { requireReference: reference.byCode.size > 0, formPool: reference.formPool, nowMs: at })
      const onlyReference = !real.ok && real.blocks.every((b) => b.code === 'REFERENCE_MISSING')
      const prompt = real.ok || !STRUCTURE || !onlyReference ? real
        : buildPromptFromInput(input, recentTexts, undefined, { requireReference: false, formPool: reference.formPool, nowMs: at })
      if (!prompt.ok) { rows.push({ ...row, status: 'BLOCKED', reason: `프롬프트 ${prompt.blocks.map((b) => b.code).join(' · ')}` }); continue }
      row.referenceMissing = !real.ok
      row.status = 'BUILT'
      row.reason = real.ok ? '입력 조립' : '입력 조립 — 🟡 이 Mac 에 말투 근거가 없어 근거 없이 모양만(유료 대상 아님)'
      row.userPayload = prompt.prompt.userPayload
      if (formOfPayload(prompt.prompt.userPayload) === null && row.form !== null) row.reason += ' · 🔴 꼴이 요청에 없다'
      row.systemPromptRedacted = redactReference(prompt.prompt.systemPrompt)
      row.systemPromptSha = sha(prompt.prompt.systemPrompt)
      const prior = TEXTS_FROM === undefined ? undefined : priorRows.get(slot.commentId)
      if ((CALL || prior !== undefined) && model !== null && price !== null && !row.referenceMissing) {
        const ctxSource = judgeSourceContext({
          visibility: pickPostVisibility(post), sourceSite: post.sourceSite, boardType: String(post.boardType), title: post.title, body: post.content,
        })
        const gateCtx: GateContext = {
          sourceTexts: sourceTextsOf(input), knownNames: names?.knownNames, personaNames: names?.personaNames, priorTexts: recentTexts,
          seedUseCount: referenceSeedShareCount(reference.byCode, pe.code), adviceForbidden: isAdviceForbidden(pe.forbiddenReactionRoles),
          sourceIsCafeOperational: ctxSource.operational, sourceContextReason: ctxSource.reason,
        }
        const existing = [{ text: `${post.title}\n${post.content}`, persona: false },
          ...liveComments.map((c) => ({ text: c.content, persona: c.commentOrigin === 'PERSONA' }))]
        for (const g of prior?.generations ?? []) {
          const gate = g.text === null ? null : checkCommentCandidate(gateInputOf(gateCtx, input, g.text))
          row.generations.push({
            ...g,
            gateStatus: gate === null ? null : gate.status,
            gateBlocks: gate === null ? null : gate.gates.filter((x) => x.outcome !== 'pass' && x.outcome !== 'notRun').map((x) => `${x.gate}:${x.outcome}`),
            followupTextOk: g.text === null ? null : judgeFollowupText({ text: g.text, existing }).ok,
          })
        }
        for (let n = 1; CALL && n <= repeat; n += 1) {
          if (calls >= maxCalls) { stopped = `호출 상한 ${maxCalls} 에 닿았다`; break }
          if (perCallEstimate !== null && spent + perCallEstimate > maxUsd) { stopped = `비용 상한 $${maxUsd} 앞에서 멈췄다(쓴 돈 $${spent.toFixed(4)})`; break }
          calls += 1
          const res = await callProvider({
            model: model as ProviderModel, systemPrompt: prompt.prompt.systemPrompt, userPayload: prompt.prompt.userPayload,
            maxOutputTokens: prompt.prompt.maxOutputTokens, thinkingLevel: AUTO_COMMENT_THINKING_LEVEL, timeoutMs: 60_000,
          })
          const usd = res.usageKnown ? (res.inputTokens * price.inputPerMTok + res.outputTokens * price.outputPerMTok) / 1_000_000 : null
          spent += usd ?? perCallEstimate ?? 0
          const parsed = !res.ok ? null : res.maxTokensReached ? null : parseCandidate(res.rawText)
          const text = parsed !== null && parsed.ok ? parsed.text : null
          const gate = text === null ? null : checkCommentCandidate(gateInputOf(gateCtx, input, text))
          row.generations.push({
            n, ok: text !== null, text,
            errorCode: !res.ok ? res.errorCode : res.maxTokensReached ? 'MAX_TOKENS_REACHED' : parsed !== null && !parsed.ok ? parsed.errorCode : null,
            endingKind: text === null ? null : endingKindOf(text), plainDa: text === null ? null : plainDaOf(text),
            gateStatus: gate === null ? null : gate.status,
            gateBlocks: gate === null ? null : gate.gates.filter((x) => x.outcome !== 'pass' && x.outcome !== 'notRun').map((x) => `${x.gate}:${x.outcome}`),
            followupTextOk: text === null ? null : judgeFollowupText({ text, existing }).ok,
            inputTokens: res.usageKnown ? res.inputTokens : null, outputTokens: res.usageKnown ? res.outputTokens : null, usd,
          })
        }
        if (stopped !== null) { rows.push(row); break }
      }
      rows.push(row)
    }
  } finally {
    await prisma.$disconnect()
  }
  const built = rows.filter((r) => r.status === 'BUILT' && !r.referenceMissing).length
  const shapeOnly = rows.filter((r) => r.status === 'BUILT' && r.referenceMissing).length
  writeFileSync(outPath, JSON.stringify({
    variant, mode: CALL ? 'call' : TEXTS_FROM !== undefined ? `regate:${TEXTS_FROM.split('/').pop()}` : 'dry', model, thinkingLevel: AUTO_COMMENT_THINKING_LEVEL, repeat,
    perCallEstimateUsd: perCallEstimate, calls, spentUsd: Math.round(spent * 1_000_000) / 1_000_000, stopped, rows,
  }, null, 1))
  console.log(`${CALL ? '유료' : 'dry'} — 자리 ${rows.length} · 조립 ${built}${shapeOnly > 0 ? ` · 근거 없이 모양만 ${shapeOnly}` : ''} · 막힘 ${rows.filter((r) => r.status === 'BLOCKED').length} · 건너뜀 ${rows.filter((r) => r.status === 'SKIPPED').length}`
    + ` · 호출 ${calls} · 쓴 돈 $${spent.toFixed(4)}${stopped === null ? '' : ` · 🔴 ${stopped}`} → ${outPath}`)
  if (!CALL && perCallEstimate !== null) {
    console.log(`  유료 1회 추정: 조립 ${built} 자리 × 반복 1 = 호출 ${built} · 호출당 $${perCallEstimate.toFixed(6)}(COMMENT_CALL_SHAPE ${COMMENT_CALL_SHAPE.inputTokens}/${COMMENT_CALL_SHAPE.outputTokens} 토큰 × ${model} 단가) = $${(built * perCallEstimate).toFixed(4)}`)
  }
}

if (PROMPT_DIFF !== undefined) {
  const [a, b] = PROMPT_DIFF.split(',')
  if (a === undefined || b === undefined) { console.error('--prompt-diff=<앞.json>,<뒤.json>'); process.exit(2) }
  promptDiff(a, b, argOf('md'))
} else if (COMPARE !== undefined) {
  const [a, b] = COMPARE.split(',')
  if (a === undefined || b === undefined) { console.error('--compare=<앞.json>,<뒤.json>'); process.exit(2) }
  compare(a, b, argOf('md'))
} else {
  await replay()
}
