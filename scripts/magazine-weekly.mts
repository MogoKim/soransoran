/**
 * 매거진 생산 — GitHub Actions(`.github/workflows/magazine-weekly.yml`)가 매일 10:00 KST 에 한 번 부르는 본체.
 *
 * 하는 일: 허브(태그 페이지) 하나의 실제 질문(최근 14일 글 제목 중 Persona 댓글이 가장 많은 것)을 골라,
 * 그 글의 Persona 댓글 3개를 인용한 매거진 글 1편(질문형 제목 · 첫 문단이 답 · 히어로 1장)을 만들어
 * 저장소 파일 셋(`articles.ts` 1편 · `public/magazine/<slug>/hero.webp` · `drafts/magazine-weekly/<slug>.json` 메모)에 쓴다.
 * 커밋 · 브랜치 push 는 워크플로가 한다. PR 은 열지 않는다 — 메인이 아침에 diff 를 읽고 연다(사람 계정이라 CI 가 돈다).
 *
 * 🔴 종료 코드: 후보 없음 · 오늘 이미 1편 있음만 0. 그 밖의 실패(허브 요약 · OpenAI 402/5xx/인증 · 원고 모양 · 검수)는 1 —
 *    「0편」과 「돈이 떨어져 못 만듦」이 같은 초록으로 보이면 아무도 모른다.
 * 🔴 히어로만 실패하면 글은 내고 메모 · 요약에 적는다(heroImage 는 없어도 되는 칸이다).
 * 🔴 운영 DB 를 읽지 않는다. 허브 정보는 내부 API(`/api/internal/hub-digest` · OIDC)로만 받는다.
 * 🔴 인용할 댓글 id 는 모델이 아니라 이 스크립트가 고른다 — 모델이 없는 id 를 지어낼 길을 막는다.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import OpenAI from 'openai'
import sharp from 'sharp'

import { MAGAZINE_ARTICLES } from '../src/content/magazine/articles'
import { MAGAZINE_CLUSTER_LABELS, type MagazineArticle, type MagazineBlock, type MagazineCluster } from '../src/content/magazine/types'
import { SITE } from '../src/lib/brand'
import { sourceNameHitsIn } from '../src/lib/collect-sources'
import { BRAND_BANNED_WORDS } from '../src/lib/content-guard'
import { HUB_DIGEST_AUDIENCE, type HubDigest } from '../src/lib/hub-digest'
import { TAGS } from '../src/lib/tags'
import { toHeroWebp } from './lib/magazine-hero-webp.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ARTICLES_TS = join(ROOT, 'src/content/magazine/articles.ts')
const MEMO_DIR = 'drafts/magazine-weekly'
const ARTICLES_END_MARKER = '\n} satisfies Record<string, MagazineArticleBody>'

/** 인용하는 댓글 수 */
export const QUOTE_COUNT = 3
/** 모델이 쓰는 본문 블록 상한(인용 · CTA 는 스크립트가 붙인다) */
export const BODY_BLOCKS_MAX = 8
/** 모양(ComposeError)이 틀렸을 때 같은 후보로 다시 묻는 횟수 — 내용 오류(402 · 5xx · 검수)는 다시 묻지 않는다 */
export const REASK_ON_SHAPE = 1
export const TITLE_MAX_CHARS = 40
export const MONTHLY_TITLE_PREFIX = `이달의 ${SITE.name}`
export const TEXT_MODEL = process.env.MAGAZINE_TEXT_MODEL || 'gpt-5.5'
export const IMAGE_MODEL = process.env.MAGAZINE_IMAGE_MODEL || 'gpt-image-2'

/** 검수가 보는 금지어 — 브랜드 금지어 정본 하나를 그대로 쓴다 */
const BANNED_WORDS: readonly string[] = BRAND_BANNED_WORDS

/**
 * 제목의 나이 표현 — 나이는 본문에서만 말한다(검색 제목이 특정 나이를 밀어내지 않게).
 * 「N살 · N세」는 20 이상만 건다 — 「7살 아이」 같은 아이 나이는 자녀 이야기의 말이지 독자의 나이가 아니다.
 */
const TITLE_AGE_RE = /(?<!\d)([2-9]\d|\d{3,})\s*(살|세)|\d+\s*대|[이삼사오육칠팔]십\s*대|서른|마흔|예순|쉰\s*(살|넘)|중년|나이/

export type MagazineKind = 'weekly' | 'monthly'

export type WeeklyMemo = {
  kind: MagazineKind
  /** 만든 날(KST) */
  date: string
  slug: string
  branch: string
  hubs: string[]
  postIds: string[]
  questions: string[]
  commentIds: string[]
  models: { text: string; image: string }
  usage: { inputTokens: number; outputTokens: number; images: number }
  hero: { ok: true } | { ok: false; why: string }
  /** 모양이 틀려 1회 다시 물은 날만 true */
  reasked?: true
}

// ─────────────────────────────────────────────────────────
// 날짜 — 전부 KST
// ─────────────────────────────────────────────────────────

/** KST 날짜 YYYY-MM-DD */
export function kstDate(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** 달의 마지막 이틀 — 매일 깨어나는 틀 안의 월 1 소개 자리(마지막 날에 이미 글이 있어도 하루 더 기회가 있다) */
export function isMonthlyWindow(today: string): boolean {
  return addDays(today, 2).slice(0, 7) !== today.slice(0, 7)
}

// ─────────────────────────────────────────────────────────
// 주 상한 · 허브 순서 · 질문 고르기
// ─────────────────────────────────────────────────────────

const BRANCH_RE = /^magazine\/(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/

export function parseBranch(name: string): { date: string; slug: string } | null {
  const m = BRANCH_RE.exec(name)
  return m ? { date: m[1], slug: m[2] } : null
}

/**
 * 오늘 이미 낸 글 — 상한은 「깨어날 때마다 1편」 하나다(12-22 재도출 · 옛 「주 3」은 12-19 측정 설계의 숫자라 지웠다).
 * 매일 1회 깨어나는 cron 이 그 상한을 이미 만들므로, 이 가드가 막는 것은 같은 날 손으로 다시 누른 dispatch 와
 * 오늘 날짜로 이미 들어간 글(합쳐져 브랜치가 지워진 것 포함)이다. 브랜치(날짜 접두어)와 `articles.ts` 의 publishedAt 을 본다.
 * 얼마나 낼지는 숫자가 아니라 후보(Persona 댓글 ≥3 인 질문)가 정한다 — 후보 없는 날은 0편이다.
 */
export function producedToday(
  today: string,
  branches: readonly string[],
  articles: readonly { slug: string; publishedAt: string }[],
): string[] {
  const slugs = new Set<string>()
  for (const name of branches) {
    const b = parseBranch(name)
    if (b && b.date === today) slugs.add(b.slug)
  }
  for (const a of articles) if (a.publishedAt === today) slugs.add(a.slug)
  return [...slugs]
}

/** 허브 순서 — 마지막으로 쓴 허브의 다음부터 태그 표 순서로 한 바퀴 */
export function hubOrder(lastHub: string | null): string[] {
  const slugs = TAGS.map((t) => t.slug as string)
  const at = lastHub ? slugs.indexOf(lastHub) : -1
  return [...slugs.slice(at + 1), ...slugs.slice(0, at + 1)]
}

export function lastWeeklyHub(memos: readonly WeeklyMemo[]): string | null {
  const weekly = memos.filter((m) => m.kind === 'weekly').sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug))
  return weekly[0]?.hubs[0] ?? null
}

/** 질문 후보 — Persona 댓글이 인용 수 이상이고 아직 매거진이 되지 않은 글. 응답이 이미 Persona 댓글 수 순이다 */
export function pickQuestion(digest: HubDigest, usedPostIds: ReadonlySet<string>): HubDigest['posts'] {
  return digest.posts.filter((p) => p.personaCommentCount >= QUOTE_COUNT && !usedPostIds.has(p.id))
}

// ─────────────────────────────────────────────────────────
// 원고 → 글
// ─────────────────────────────────────────────────────────

export type Draft = {
  slug: string
  title: string
  description: string
  cluster: MagazineCluster
  medical: boolean
  blocks: MagazineBlock[]
  ctaText: string
  heroPrompt: string
  heroAlt: string
}

export class ComposeError extends Error {
  constructor(why: string) {
    super(`원고 모양: ${why}`)
    this.name = 'ComposeError'
  }
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

function parseBlock(raw: unknown): MagazineBlock {
  const b = (raw ?? {}) as Record<string, unknown>
  if ((b.type === 'p' || b.type === 'h2' || b.type === 'h3' || b.type === 'callout') && isText(b.text)) {
    return { type: b.type, text: b.text.trim() }
  }
  if (b.type === 'list' && Array.isArray(b.items) && b.items.length > 0 && b.items.every(isText)) {
    return { type: 'list', items: b.items.map((i) => i.trim()), ...(b.ordered === true ? { ordered: true } : {}) }
  }
  throw new ComposeError(`읽을 수 없는 블록 ${JSON.stringify(raw).slice(0, 80)}`)
}

/** 모델 응답(JSON) → 원고. 모양이 틀리면 ComposeError(종료 코드 1) */
export function parseDraft(json: unknown, kind: MagazineKind): Draft {
  const d = (json ?? {}) as Record<string, unknown>
  if (!isText(d.slug) || !SLUG_RE.test(d.slug) || d.slug.length > 60) throw new ComposeError('slug 는 영문 소문자 kebab-case 60자 이하')
  if (!isText(d.title)) throw new ComposeError('제목이 없다')
  const title = d.title.trim()
  if (kind === 'weekly' && ([...title].length > TITLE_MAX_CHARS || !title.endsWith('?'))) {
    throw new ComposeError(`제목은 ${TITLE_MAX_CHARS}자 이하 질문형이어야 한다 — ${title}`)
  }
  if (kind === 'monthly' && !title.startsWith(MONTHLY_TITLE_PREFIX)) throw new ComposeError(`월 소개 제목은 「${MONTHLY_TITLE_PREFIX}」로 시작한다`)
  if (!isText(d.description)) throw new ComposeError('설명이 없다')
  if (typeof d.cluster !== 'string' || !(d.cluster in MAGAZINE_CLUSTER_LABELS)) throw new ComposeError(`분류가 틀렸다 — ${String(d.cluster)}`)
  if (!Array.isArray(d.blocks) || d.blocks.length === 0 || d.blocks.length > BODY_BLOCKS_MAX) {
    const got = Array.isArray(d.blocks) ? `${d.blocks.length}개` : typeof d.blocks
    throw new ComposeError(`본문 블록은 1~${BODY_BLOCKS_MAX}개 — 받은 것 ${got}`)
  }
  const blocks = d.blocks.map(parseBlock)
  if (blocks[0].type !== 'p') throw new ComposeError('첫 블록은 답을 적은 문단(p)이어야 한다')
  if (!isText(d.ctaText) || !isText(d.heroPrompt) || !isText(d.heroAlt)) throw new ComposeError('ctaText · heroPrompt · heroAlt 가 필요하다')
  return {
    slug: d.slug,
    title,
    description: d.description.trim(),
    cluster: d.cluster as MagazineCluster,
    medical: d.medical === true,
    blocks,
    ctaText: d.ctaText.trim(),
    heroPrompt: d.heroPrompt.trim(),
    heroAlt: d.heroAlt.trim(),
  }
}

/** 원고 + 스크립트가 고른 것(slug · 날짜 · 인용 id · 허브) → 글 한 편 */
export function composeArticle(
  draft: Draft,
  ctx: { slug: string; today: string; hub: { slug: string; label: string }; commentIds: string[]; hero: { width: number; height: number } | null },
): MagazineArticle {
  return {
    slug: ctx.slug,
    title: draft.title,
    description: draft.description,
    cluster: draft.cluster,
    publishedAt: ctx.today,
    ...(draft.medical ? { medical: true } : {}),
    ...(ctx.hero
      ? { heroImage: { src: `/magazine/${ctx.slug}/hero.webp`, alt: draft.heroAlt, width: ctx.hero.width, height: ctx.hero.height } }
      : {}),
    body: [
      ...draft.blocks,
      { type: 'quotes', commentIds: ctx.commentIds },
      { type: 'cta', href: `/tag/${ctx.hub.slug}`, label: `${ctx.hub.label} 이야기 더 보기`, text: draft.ctaText },
    ],
  }
}

function articleTexts(article: MagazineArticle): string[] {
  const out = [article.title, article.description, article.heroImage?.alt ?? '']
  for (const b of article.body) {
    if (b.type === 'list') out.push(...b.items)
    else if (b.type === 'cta') out.push(b.label, b.text ?? '')
    else if (b.type === 'image') out.push(b.image.alt)
    else if (b.type !== 'quotes') out.push(b.text)
  }
  return out
}

/** 검수 3줄 — 출처 카페 이름 0 · 금지어 0 · 제목에 나이 0. 걸린 것을 돌려준다(빈 배열 = 통과) */
export function review3(article: MagazineArticle): string[] {
  const all = articleTexts(article).join('\n')
  const issues: string[] = []
  if (sourceNameHitsIn(all).length > 0) issues.push('출처 카페 이름')
  if (BANNED_WORDS.some((w) => all.includes(w))) issues.push('금지어')
  if (TITLE_AGE_RE.test(article.title)) issues.push('제목에 나이 표현')
  return issues
}

// ─────────────────────────────────────────────────────────
// 지시문
// ─────────────────────────────────────────────────────────

type QuestionPick = { hub: { slug: string; label: string }; post: { id: string; title: string }; comments: { id: string; body: string }[] }

/**
 * 원고 JSON 스키마 — 모양 제약의 단일 자리. OpenAI structured outputs(strict) 가 생성 시점에 강제하고,
 * parseDraft 가 2차로 같은 제약을 다시 본다. 상한·분류는 상수·정본에서 만든다(숫자 두 곳 금지).
 */
export function draftSchema(): Record<string, unknown> {
  const text = (type: readonly string[]) => ({
    type: 'object',
    properties: { type: { type: 'string', enum: [...type] }, text: { type: 'string' } },
    required: ['type', 'text'],
    additionalProperties: false,
  })
  return {
    type: 'object',
    properties: {
      slug: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      cluster: { type: 'string', enum: Object.keys(MAGAZINE_CLUSTER_LABELS) },
      medical: { type: 'boolean' },
      blocks: {
        type: 'array',
        minItems: 1,
        maxItems: BODY_BLOCKS_MAX,
        items: {
          anyOf: [
            text(['p', 'h2', 'h3', 'callout']),
            {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['list'] },
                items: { type: 'array', minItems: 1, items: { type: 'string' } },
                ordered: { type: 'boolean' },
              },
              required: ['type', 'items', 'ordered'],
              additionalProperties: false,
            },
          ],
        },
      },
      ctaText: { type: 'string' },
      heroPrompt: { type: 'string' },
      heroAlt: { type: 'string' },
    },
    required: ['slug', 'title', 'description', 'cluster', 'medical', 'blocks', 'ctaText', 'heroPrompt', 'heroAlt'],
    additionalProperties: false,
  }
}

export type DraftPrompt = { system: string; user: string; schema: Record<string, unknown> }

export function draftPrompt(kind: MagazineKind, picks: readonly QuestionPick[]): DraftPrompt {
  const clusters = Object.entries(MAGAZINE_CLUSTER_LABELS).map(([k, v]) => `${k}(${v})`).join(', ')
  const system = [
    `당신은 ${SITE.name} 매거진 편집자다. ${SITE.name} 는 여성들이 육아 · 일 · 몸과 마음 · 일상을 편하게 나누는 커뮤니티다.`,
    '아래 커뮤니티 대화를 바탕으로 검색하는 사람에게 도움이 되는 매거진 글 1편을 JSON 으로만 쓴다.',
    '규칙:',
    kind === 'weekly'
      ? `- title: 검색창에 그대로 칠 법한 질문형 제목 · ${TITLE_MAX_CHARS}자 이하 · 물음표로 끝난다 · 나이(숫자+대/살/세 · 중년 등)를 넣지 않는다`
      : `- title: 「${MONTHLY_TITLE_PREFIX} — ○월에 많이 나눈 이야기」 꼴 · 나이 표현 없음`,
    '- blocks: 본문 블록 1~8개. 첫 블록은 질문에 대한 답을 두세 문장으로 바로 말하는 문단(type "p")이다. 쓸 수 있는 type 은 p · h2 · h3 · callout · list(items 배열) 뿐이다',
    kind === 'monthly' ? `- 마지막 문단 하나는 ${SITE.name} 가 어떤 곳인지 소개한다` : '- 대화에서 나온 경험을 정리하되 댓글 문장을 그대로 길게 옮기지 않는다(인용은 따로 붙는다)',
    '- 「몇 명이 말했다」 같은 숫자 · 「전문가에 따르면」 같은 권위 표현을 쓰지 않는다. 지어낸 통계 · 연구 · 기관 이름을 쓰지 않는다',
    `- 이 낱말을 쓰지 않는다: ${BANNED_WORDS.join(', ')} · 「우리 또래」도 쓰지 않는다`,
    '- 다른 사이트 · 카페 · 커뮤니티 이름을 쓰지 않는다',
    '- 건강 · 의학 내용이면 medical 을 true 로 하고 진단처럼 단정하지 않는다',
    `- cluster: 다음 중 하나의 key — ${clusters}`,
    '- description: 검색 결과에 보일 요약 한두 문장',
    '- slug: 글 내용을 나타내는 영어 소문자 kebab-case(60자 이하)',
    '- ctaText: 글 끝에서 이 주제의 이야기를 더 보러 가자는 한 문장',
    '- heroPrompt: 글 분위기에 맞는 장면 그림 설명(영어 가능). 사람 얼굴을 사실적으로 그리지 않는다 · 글자 · 로고 없음 · 나이 표현 없음',
    '- heroAlt: 그 그림의 장면을 한국어 한 문장으로',
    '응답은 이 키만 가진 JSON 객체 하나: slug, title, description, cluster, medical, blocks, ctaText, heroPrompt, heroAlt',
  ].join('\n')
  const user = picks
    .map((p, i) => [
      `## ${kind === 'monthly' ? `주제 ${i + 1}` : '주제'}: ${p.hub.label}`,
      `질문(커뮤니티 글 제목): ${p.post.title}`,
      '이 글에 달린 대화:',
      ...p.comments.map((c) => `- ${c.body}`),
    ].join('\n'))
    .join('\n\n')
  return { system, user, schema: draftSchema() }
}

const HERO_STYLE =
  'Warm editorial illustration, soft natural light, calm everyday scene. No text, letters, numbers or logos. ' +
  'No realistic human faces: show people only from behind, far away, or as hands. Landscape composition.'

// ─────────────────────────────────────────────────────────
// 한 번 돌기 — 바깥 일(허브 요약 · OpenAI · 변환)은 deps 로 받는다(검사가 가짜를 넣는다)
// ─────────────────────────────────────────────────────────

export type WeeklyDeps = {
  now: Date
  kind: MagazineKind
  articles: readonly { slug: string; publishedAt: string }[]
  branches: readonly string[]
  memos: readonly WeeklyMemo[]
  /** 허브 요약 — 꺼 둔 허브는 indexable:false 로 온다 · 2xx 가 아니면 던진다 */
  digest: (hub: string, post?: string) => Promise<HubDigest>
  draft: (prompt: DraftPrompt) => Promise<{ json: unknown; inputTokens: number; outputTokens: number }>
  image: (prompt: string) => Promise<Buffer>
  toWebp: (input: Buffer) => Promise<{ ok: true; buffer: Buffer } | { ok: false; why: string }>
}

export type WeeklyResult =
  | { exitCode: 0; outcome: 'day-full'; slugs: string[] }
  | { exitCode: 0; outcome: 'no-candidate' }
  | { exitCode: 0; outcome: 'produced'; article: MagazineArticle; memo: WeeklyMemo; hero: Buffer | null }
  | { exitCode: 1; outcome: 'failed'; why: string }

function failureWhy(err: unknown): string {
  if (err instanceof OpenAI.APIError) return `OpenAI ${err.status ?? '연결'} — ${err.message.split('\n')[0].slice(0, 160)}`
  if (err instanceof Error) return `${err.name}: ${err.message.split('\n')[0].slice(0, 200)}`
  return String(err)
}

async function weeklyPicks(deps: WeeklyDeps, usedPostIds: ReadonlySet<string>): Promise<QuestionPick[]> {
  for (const hub of hubOrder(lastWeeklyHub(deps.memos))) {
    const digest = await deps.digest(hub)
    if (!digest.indexable) continue
    for (const post of pickQuestion(digest, usedPostIds)) {
      const detail = await deps.digest(hub, post.id)
      const comments = (detail?.comments ?? []).filter((c) => c.postId === post.id).slice(0, QUOTE_COUNT)
      if (comments.length < QUOTE_COUNT) continue
      const label = TAGS.find((t) => t.slug === hub)?.label ?? hub
      return [{ hub: { slug: hub, label }, post, comments }]
    }
  }
  return []
}

/** 월 소개 — Persona 댓글이 가장 많았던 허브 3곳의 대표 이야기 하나씩 · 인용은 허브마다 1개 */
async function monthlyPicks(deps: WeeklyDeps): Promise<QuestionPick[]> {
  const scored: { hub: string; score: number; digest: HubDigest }[] = []
  for (const hub of hubOrder(null)) {
    const digest = await deps.digest(hub)
    if (!digest.indexable || digest.posts.length === 0) continue
    scored.push({ hub, score: digest.posts.reduce((n, p) => n + p.personaCommentCount, 0), digest })
  }
  scored.sort((a, b) => b.score - a.score)
  const picks: QuestionPick[] = []
  for (const { hub, digest } of scored) {
    if (picks.length === QUOTE_COUNT) break
    const post = digest.posts.find((p) => p.personaCommentCount > 0)
    const comment = post ? digest.comments.find((c) => c.postId === post.id) : undefined
    if (!post || !comment) continue
    picks.push({ hub: { slug: hub, label: TAGS.find((t) => t.slug === hub)?.label ?? hub }, post, comments: [comment] })
  }
  return picks.length === QUOTE_COUNT ? picks : []
}

function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

export async function runMagazineWeekly(deps: WeeklyDeps): Promise<WeeklyResult> {
  const today = kstDate(deps.now)
  try {
    const done = producedToday(today, deps.branches, deps.articles)
    if (done.length > 0) return { exitCode: 0, outcome: 'day-full', slugs: done }

    const usedPostIds = new Set(deps.memos.filter((m) => m.kind === 'weekly').flatMap((m) => m.postIds))
    const picks = deps.kind === 'monthly' ? await monthlyPicks(deps) : await weeklyPicks(deps, usedPostIds)
    if (picks.length === 0) return { exitCode: 0, outcome: 'no-candidate' }

    const prompt = draftPrompt(deps.kind, picks)
    let drafted = await deps.draft(prompt)
    let draft: Draft
    let reasked = false
    try {
      draft = parseDraft(drafted.json, deps.kind)
    } catch (err) {
      if (!(err instanceof ComposeError) || REASK_ON_SHAPE < 1) throw err
      // 모양만 틀렸다 — 같은 후보 · 같은 프롬프트에 틀린 이유 한 줄을 붙여 1회 다시 묻는다(내용 오류는 여기 오지 않는다)
      const again = await deps.draft({ ...prompt, user: `${prompt.user}\n\n앞선 응답은 모양이 틀렸다(${err.message}). 같은 내용으로 모양만 맞춰 다시 쓴다.` })
      drafted = { json: again.json, inputTokens: drafted.inputTokens + again.inputTokens, outputTokens: drafted.outputTokens + again.outputTokens }
      reasked = true
      try {
        draft = parseDraft(again.json, deps.kind)
      } catch (err2) {
        if (err2 instanceof ComposeError) throw new ComposeError(`재질문 ${REASK_ON_SHAPE}회 뒤에도 — ${err2.message.replace(/^원고 모양: /, '')}`)
        throw err2
      }
    }
    const taken = new Set([...deps.articles.map((a) => a.slug), ...deps.branches.flatMap((b) => parseBranch(b)?.slug ?? [])])
    const slug = uniqueSlug(draft.slug, taken)

    let hero: Buffer | null = null
    let heroSize: { width: number; height: number } | null = null
    let heroState: WeeklyMemo['hero'] = { ok: true }
    let images = 0
    try {
      images = 1
      const webp = await deps.toWebp(await deps.image(`${draft.heroPrompt}\n\n${HERO_STYLE}`))
      if (!webp.ok) throw new Error(webp.why)
      const meta = await sharp(webp.buffer).metadata()
      if (!meta.width || !meta.height) throw new Error('webp: 크기를 읽지 못했다')
      hero = webp.buffer
      heroSize = { width: meta.width, height: meta.height }
    } catch (err) {
      heroState = { ok: false, why: failureWhy(err) }
    }

    const commentIds = picks.flatMap((p) => p.comments.map((c) => c.id))
    const article = composeArticle(draft, { slug, today, hub: picks[0].hub, commentIds, hero: heroSize })
    const issues = review3(article)
    if (issues.length > 0) return { exitCode: 1, outcome: 'failed', why: `검수 실패 — ${issues.join(' · ')}` }

    const memo: WeeklyMemo = {
      kind: deps.kind,
      date: today,
      slug,
      branch: `magazine/${today}-${slug}`,
      hubs: picks.map((p) => p.hub.slug),
      postIds: picks.map((p) => p.post.id),
      questions: picks.map((p) => p.post.title),
      commentIds,
      models: { text: TEXT_MODEL, image: IMAGE_MODEL },
      usage: { inputTokens: drafted.inputTokens, outputTokens: drafted.outputTokens, images },
      hero: heroState,
      ...(reasked ? { reasked: true as const } : {}),
    }
    return { exitCode: 0, outcome: 'produced', article, memo, hero }
  } catch (err) {
    return { exitCode: 1, outcome: 'failed', why: failureWhy(err) }
  }
}

// ─────────────────────────────────────────────────────────
// 실제 입출력 — 워크플로에서만 돈다
// ─────────────────────────────────────────────────────────

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
}

function remoteMagazineBranches(): string[] {
  return git(['ls-remote', '--heads', 'origin', 'magazine/*'])
    .split('\n')
    .map((line) => line.split('\t')[1]?.replace(/^refs\/heads\//, ''))
    .filter((name): name is string => Boolean(name))
}

function readMemos(branches: readonly string[]): WeeklyMemo[] {
  const dir = join(ROOT, MEMO_DIR)
  const local = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readFileSync(join(dir, f), 'utf8'))
    : []
  // 아직 합치지 않은 브랜치의 메모 — 워크플로가 magazine/* 를 미리 fetch 해 둔다. 못 읽으면 건너뛴다(주 상한은 브랜치 이름으로 센다)
  const remote = branches.flatMap((name) => {
    const b = parseBranch(name)
    if (!b) return []
    try {
      return [git(['show', `refs/remotes/origin/${name}:${MEMO_DIR}/${b.slug}.json`])]
    } catch {
      return []
    }
  })
  return [...local, ...remote].map((text) => JSON.parse(text) as WeeklyMemo)
}

export async function actionsIdToken(): Promise<string> {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL
  const token = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  if (!url || !token) throw new Error('OIDC 토큰 요청 주소가 없다 — 워크플로 permissions 에 id-token: write 가 필요하다')
  const res = await fetch(`${url}&audience=${encodeURIComponent(HUB_DIGEST_AUDIENCE)}`, { headers: { authorization: `bearer ${token}` } })
  if (!res.ok) throw new Error(`OIDC 토큰 요청 ${res.status}`)
  const body = (await res.json()) as { value?: unknown }
  if (typeof body.value !== 'string') throw new Error('OIDC 토큰 응답에 value 가 없다')
  return body.value
}

type DigestFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>

/**
 * 허브 요약 클라이언트. 🔴 2xx 가 아니면 전부 던진다(exit 1) — 404 는 「API 가 아직 없다 · 주소가 틀렸다」일 수 있어
 *    「후보 없음」(초록)으로 삼키면 매일 0편이 조용히 이어진다. 꺼 둔 허브는 서버가 200 indexable:false 로 준다.
 * 신원 토큰은 발급 뒤 몇 분이면 끝난다 — 401 이면 한 번 새로 받아 다시 부르고, 그래도 401 이면 던진다.
 */
export function digestClient(getToken: () => Promise<string>, fetchImpl: DigestFetch = fetch): WeeklyDeps['digest'] {
  let jwt: string | null = null
  return async (hub, post) => {
    const qs = new URLSearchParams({ hub, ...(post ? { post } : {}) })
    const call = async () => fetchImpl(`${SITE.url}/api/internal/hub-digest?${qs}`, { headers: { authorization: `Bearer ${jwt}` } })
    jwt ??= await getToken()
    let res = await call()
    if (res.status === 401) {
      jwt = await getToken()
      res = await call()
    }
    if (!res.ok) throw new Error(`hub-digest ${res.status}`)
    return (await res.json()) as HubDigest
  }
}

function openaiDeps(): Pick<WeeklyDeps, 'draft' | 'image'> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  return {
    draft: async ({ system, user, schema }) => {
      const res = await client.chat.completions.create({
        model: TEXT_MODEL,
        // 모양은 생성 시점에 API 가 강제한다(strict) · parseDraft 는 2차 방어
        response_format: { type: 'json_schema', json_schema: { name: 'magazine_draft', strict: true, schema } },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      })
      const text = res.choices[0]?.message?.content
      if (!text) throw new Error('원고 응답이 비었다')
      return { json: JSON.parse(text), inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 }
    },
    image: async (prompt) => {
      const res = await client.images.generate({ model: IMAGE_MODEL, prompt, size: '1536x1024', quality: 'medium', n: 1 })
      const b64 = res.data?.[0]?.b64_json
      if (!b64) throw new Error('이미지 응답이 비었다')
      return Buffer.from(b64, 'base64')
    },
  }
}

/** `articles.ts` 끝에 한 편을 붙인다 — 끝 표식이 정확히 하나일 때만 */
export function appendArticleSource(source: string, article: MagazineArticle): string {
  const at = source.indexOf(ARTICLES_END_MARKER)
  if (at < 0 || source.indexOf(ARTICLES_END_MARKER, at + 1) >= 0) throw new Error('articles.ts 끝 표식을 하나로 찾지 못했다')
  const { slug, ...body } = article
  const entry = `  ${JSON.stringify(slug)}: ${JSON.stringify(body, null, 2).replace(/\n/g, '\n  ')},`
  return `${source.slice(0, at)}\n${entry}${source.slice(at)}`
}

function writeOutputs(result: Extract<WeeklyResult, { outcome: 'produced' }>): void {
  const { article, memo, hero } = result
  if (hero) {
    mkdirSync(join(ROOT, 'public/magazine', article.slug), { recursive: true })
    writeFileSync(join(ROOT, 'public/magazine', article.slug, 'hero.webp'), hero)
  }
  writeFileSync(ARTICLES_TS, appendArticleSource(readFileSync(ARTICLES_TS, 'utf8'), article))
  mkdirSync(join(ROOT, MEMO_DIR), { recursive: true })
  writeFileSync(join(ROOT, MEMO_DIR, `${article.slug}.json`), `${JSON.stringify(memo, null, 2)}\n`)
}

function summaryLines(result: WeeklyResult, dryRun: boolean): string[] {
  const head = `## 매거진 ${dryRun ? '(dry-run) ' : ''}— ${result.outcome}`
  if (result.outcome === 'day-full') return [head, `오늘 이미 ${result.slugs.join(', ')} — 하루 1편 · 0편`]
  if (result.outcome === 'no-candidate') return [head, '후보 없음 · 0편']
  if (result.outcome === 'failed') return [head, `🔴 실패 — ${result.why}`]
  const { memo, article } = result
  return [
    head,
    `| 칸 | 값 |`,
    `|---|---|`,
    `| 종류 | ${memo.kind} |`,
    `| 제목 | ${article.title} |`,
    `| 브랜치 | \`${memo.branch}\` |`,
    `| 허브 | ${memo.hubs.join(' · ')} |`,
    `| 질문 | ${memo.questions.join(' · ')} |`,
    `| 댓글 id | ${memo.commentIds.join(' · ')} |`,
    `| 비용(사용량) | 글 입력 ${memo.usage.inputTokens} · 출력 ${memo.usage.outputTokens} 토큰 · 이미지 ${memo.usage.images}장 (${memo.models.text} · ${memo.models.image})${memo.reasked ? ' · 모양 재질문 1회' : ''} |`,
    `| hero | ${memo.hero.ok ? '성공' : `🔴 실패 — ${memo.hero.why} (글은 hero 없이 냄)`} |`,
  ]
}

async function main(): Promise<void> {
  const now = new Date()
  const dryRun = process.env.MAGAZINE_DRY_RUN === 'true'
  const branches = remoteMagazineBranches()
  const memos = readMemos(branches)
  const asked = process.env.MAGAZINE_KIND
  const today = kstDate(now)
  const monthlyDone = memos.some((m) => m.kind === 'monthly' && m.date.slice(0, 7) === today.slice(0, 7))
  const kind: MagazineKind =
    asked === 'weekly' || asked === 'monthly' ? asked : isMonthlyWindow(today) && !monthlyDone ? 'monthly' : 'weekly'

  const result = await runMagazineWeekly({
    now,
    kind,
    articles: MAGAZINE_ARTICLES,
    branches,
    memos,
    digest: digestClient(actionsIdToken),
    ...openaiDeps(),
    toWebp: toHeroWebp,
  })
  if (result.outcome === 'produced') writeOutputs(result)

  const lines = summaryLines(result, dryRun)
  console.log(lines.join('\n'))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
  if (process.env.GITHUB_OUTPUT) {
    const produced = result.outcome === 'produced'
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `produced=${produced}\n${produced ? `slug=${result.article.slug}\nbranch=${result.memo.branch}\n` : ''}`,
    )
  }
  process.exitCode = result.exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`🔴 ${failureWhy(err)}`)
    process.exitCode = 1
  })
}
