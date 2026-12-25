/**
 * 매거진 생산(magazine-weekly) 검사 — 네트워크 0 · DB 0 · 고정 입력.
 *
 * 반례 10: ① 후보 0 → exit 0 · 쓰기 0  ② OpenAI 402 · 5xx → exit 1  ③ 출처 이름 든 원고 → 거절
 *        ④ 금지어 든 원고 → 거절  ⑤ hero 실패 → 글은 통과 + 표기  ⑥ 허브 요약에 Persona 아닌 댓글 → 응답 거절
 *        ⑦ OIDC: audience · 저장소 · 브랜치가 틀린 토큰 → 401  ⑧ 오늘 브랜치(또는 오늘 글) 있음 → 0편 exit 0 · 어제 것은 안 막음
 *        ⑨ 허브 요약이 404 · 5xx → exit 1(초록 0편 아님)  ⑩ 허브 요약 401 → 토큰 다시 받아 1회 재시도 · 또 401 이면 exit 1
 *        ⑪ 원고 모양(블록 9개) → 같은 후보로 1회 재질문 · 두 번째도 틀리면 exit 1(받은 수 표기) · 402/5xx 는 재질문 0 · 스키마 상한 = BODY_BLOCKS_MAX
 * 변이 3: 검수 금지어 목록을 비우면 ④ 가, 토큰의 저장소 검사를 지우면 ⑦ 이, REASK_ON_SHAPE 를 0 으로 하면 ⑪ 이 빨개져야 한다.
 *        변이는 원본 옆에 고친 사본을 잠깐 만들어 import 하고 바로 지운다 — 원본 파일은 건드리지 않는다.
 *
 * 🔴 가짜는 실제보다 강하지 않게: OpenAI 오류는 SDK 의 실제 오류 클래스로 만들고, hero 변환은 실제 sharp 변환을 쓴다.
 * 🔴 출처 이름 · 금지어는 이 파일에 적지 않는다 — 정본 목록에서 읽어 넣는다(공개 저장소).
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose'
import OpenAI from 'openai'
import sharp from 'sharp'

import { SOURCE_TRACE_NAMES } from '../src/lib/collect-sources'
import { BRAND_BANNED_WORDS } from '../src/lib/content-guard'

type WeeklyModule = typeof import('./magazine-weekly.mjs')
type DigestModule = typeof import('../src/lib/hub-digest')
type Case = [name: string, ok: boolean]

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WEEKLY_FILE = join(ROOT, 'scripts/magazine-weekly.mts')
const DIGEST_FILE = join(ROOT, 'src/lib/hub-digest.ts')

let failures = 0
function report(cases: readonly Case[]): void {
  for (const [name, ok] of cases) {
    console.log(`  ${ok ? '✅' : '🔴'} ${name}`)
    if (!ok) failures += 1
  }
}

// ─────────────────────────────────────────────────────────
// 고정 입력
// ─────────────────────────────────────────────────────────

/** 2026-12-24(목) 10:00 KST — 그 주는 12-21(월) ~ 12-27(일) */
const NOW = new Date('2026-12-24T01:00:00Z')
const HUB = 'menopause'
const POST = { id: 'post-1', title: '갱년기 열감은 보통 언제까지 가나요', personaCommentCount: 5 }
const COMMENTS = [1, 2, 3, 4].map((n) => ({ id: `c-${n}`, postId: POST.id, body: `저는 이렇게 지나갔어요 ${n}` }))

const GOOD_DRAFT = {
  slug: 'how-long-do-hot-flashes-last',
  title: '갱년기 열감은 언제까지 계속되나요?',
  description: '열감이 얼마나 이어지는지, 대화에서 나온 경험과 함께 정리했습니다.',
  cluster: 'menopause-symptom',
  medical: true,
  blocks: [
    { type: 'p', text: '사람마다 다르지만 몇 달에서 몇 년까지 이어질 수 있습니다. 심하면 진료를 받아 보세요.' },
    { type: 'h2', text: '대화에서 나온 이야기' },
    { type: 'list', items: ['얇게 겹쳐 입기', '밤에는 방을 서늘하게'] },
  ],
  ctaText: '이 주제의 이야기를 더 읽어 보세요.',
  heroPrompt: 'A calm bedroom by an open window at dawn',
  heroAlt: '새벽빛이 드는 창가의 조용한 침실',
}

type Digest = Awaited<ReturnType<NonNullable<Parameters<WeeklyModule['runMagazineWeekly']>[0]['digest']>>>

function fakeDigest(withCandidate: boolean, calls: string[]) {
  return async (hub: string, post?: string): Promise<Digest> => {
    calls.push(`${hub}${post ? `/${post}` : ''}`)
    if (!withCandidate || hub !== HUB) return { hub, indexable: true, posts: [], comments: [] }
    return { hub, indexable: true, posts: [POST], comments: post === POST.id || !post ? COMMENTS : [] }
  }
}

async function samplePng(): Promise<Buffer> {
  return sharp({ create: { width: 1536, height: 1024, channels: 3, background: { r: 200, g: 190, b: 180 } } }).png().toBuffer()
}

async function deps(
  M: WeeklyModule,
  over: Partial<Parameters<WeeklyModule['runMagazineWeekly']>[0]> & { calls?: string[]; drafts?: unknown[] } = {},
) {
  const calls = over.calls ?? []
  const { toHeroWebp } = await import('./lib/magazine-hero-webp.mjs')
  const png = await samplePng()
  return {
    now: NOW,
    kind: 'weekly' as const,
    articles: [],
    branches: [],
    memos: [],
    digest: fakeDigest(true, calls),
    draft: async () => {
      over.drafts?.push(1)
      return { json: GOOD_DRAFT, inputTokens: 100, outputTokens: 200 }
    },
    image: async () => png,
    toWebp: toHeroWebp,
    ...over,
  }
}

const apiError = (status: number) => OpenAI.APIError.generate(status, { error: { message: `status ${status}` } }, `status ${status}`, new Headers())

// ─────────────────────────────────────────────────────────
// 반례 — 모듈을 받아 돌린다(변이 때 고친 사본을 넣는다)
// ─────────────────────────────────────────────────────────

async function case1(M: WeeklyModule): Promise<Case[]> {
  const drafts: unknown[] = []
  const r = await M.runMagazineWeekly(await deps(M, { digest: fakeDigest(false, []), drafts }))
  return [['① 후보 0 → exit 0 · 원고 요청 0 · 쓸 글 0', r.exitCode === 0 && r.outcome === 'no-candidate' && drafts.length === 0]]
}

async function case2(M: WeeklyModule): Promise<Case[]> {
  const out: Case[] = []
  for (const status of [402, 503]) {
    const r = await M.runMagazineWeekly(await deps(M, { draft: async () => { throw apiError(status) } }))
    out.push([`② OpenAI ${status} → exit 1 · 이유에 상태 코드`, r.exitCode === 1 && r.outcome === 'failed' && r.why.includes(String(status))])
  }
  return out
}

function articleWith(M: WeeklyModule, text: string, title = GOOD_DRAFT.title) {
  const draft = M.parseDraft({ ...GOOD_DRAFT, title }, 'weekly')
  const article = M.composeArticle(draft, { slug: 's', today: '2026-12-24', hub: { slug: HUB, label: '갱년기' }, commentIds: ['c-1'], hero: null })
  return { ...article, body: [...article.body, { type: 'p' as const, text }] }
}

async function case3(M: WeeklyModule): Promise<Case[]> {
  const name = SOURCE_TRACE_NAMES[0]
  const r = await M.runMagazineWeekly(await deps(M, {
    draft: async () => ({ json: { ...GOOD_DRAFT, blocks: [...GOOD_DRAFT.blocks, { type: 'p', text: `${name}에서도 그랬어요` }] }, inputTokens: 1, outputTokens: 1 }),
  }))
  return [
    ['③ 검수: 출처 이름 든 원고 → 거절', M.review3(articleWith(M, `${name}에서 본 이야기`)).includes('출처 카페 이름')],
    ['③ 실행: 출처 이름 든 원고 → exit 1 · 쓸 글 0', r.exitCode === 1 && r.outcome === 'failed' && r.why.includes('출처')],
  ]
}

async function case4(M: WeeklyModule): Promise<Case[]> {
  const word = BRAND_BANNED_WORDS[0]
  const r = await M.runMagazineWeekly(await deps(M, {
    draft: async () => ({ json: { ...GOOD_DRAFT, description: `${word}도 읽는 이야기` }, inputTokens: 1, outputTokens: 1 }),
  }))
  return [
    ['④ 검수: 금지어 든 원고 → 거절', BRAND_BANNED_WORDS.every((w) => M.review3(articleWith(M, `${w} 이야기`)).includes('금지어'))],
    ['④ 실행: 금지어 든 원고 → exit 1', r.exitCode === 1 && r.outcome === 'failed' && r.why.includes('금지어')],
    ['④ (대조) 제목 「7살 아이 밤잠, 어떻게 재우세요?」 통과 · 「45살에 시작한 운동?」 거절(나이)',
      !M.review3(articleWith(M, '본문', '7살 아이 밤잠, 어떻게 재우세요?')).includes('제목에 나이 표현')
      && M.review3(articleWith(M, '본문', '45살에 시작한 운동?')).includes('제목에 나이 표현')],
  ]
}

async function case5(M: WeeklyModule): Promise<Case[]> {
  const failedHero = await M.runMagazineWeekly(await deps(M, { image: async () => { throw apiError(500) } }))
  const okHero = await M.runMagazineWeekly(await deps(M))
  return [
    ['⑤ hero 실패 → 글은 통과(exit 0) · heroImage 없음 · 메모에 실패 표기',
      failedHero.exitCode === 0 && failedHero.outcome === 'produced' && failedHero.hero === null
      && !failedHero.article.heroImage && failedHero.memo.hero.ok === false],
    ['⑤ (대조) hero 성공 → 실제 변환 1200×675 webp · 인용 3 · CTA = 허브 주소',
      okHero.outcome === 'produced' && okHero.hero !== null && okHero.article.heroImage?.width === 1200 && okHero.article.heroImage?.height === 675
      && okHero.article.body.some((b) => b.type === 'quotes' && b.commentIds.length === 3)
      && okHero.article.body.some((b) => b.type === 'cta' && b.href === `/tag/${HUB}`)],
  ]
}

const ROUTE_FILE = join(ROOT, 'src/app/api/internal/hub-digest/route.ts')

async function case6(D: DigestModule): Promise<Case[]> {
  const base = { hub: HUB, indexable: true, posts: [{ ...POST, title: `${SOURCE_TRACE_NAMES[0]} 이야기` }] }
  let leaked = false
  try {
    D.shapeHubDigest({ ...base, comments: [{ id: 'm-1', postId: POST.id, content: '실회원 댓글', personaId: null }] })
  } catch (err) {
    leaked = err instanceof D.HubDigestLeakError
  }
  const ok = D.shapeHubDigest({ ...base, comments: [{ id: 'p-1', postId: POST.id, content: 'Persona 댓글', personaId: 'persona-1' }] })
  return [
    ['⑥ Persona 아닌 댓글이 섞이면 응답 거절(HubDigestLeakError)', leaked],
    ['⑥ (대조) Persona 댓글만이면 통과 · Persona 표식 칸 0 · 제목의 출처 이름 가림',
      ok.comments.length === 1 && !('personaId' in ok.comments[0]) && !ok.posts[0].title.includes(SOURCE_TRACE_NAMES[0])],
    ['⑥ (대조) 질문 후보 글은 Persona 글만 — 작성자 조건이 personaId not null 이고 라우트의 글 where 에 들어 있다',
      D.HUB_DIGEST_POST_AUTHOR_WHERE.personaId.not === null && readFileSync(ROUTE_FILE, 'utf8').includes('...HUB_DIGEST_POST_AUTHOR_WHERE,')],
  ]
}

async function case7(D: DigestModule): Promise<Case[]> {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  const jwks = createLocalJWKSet({ keys: [jwk] })
  const claims = {
    repository: D.HUB_DIGEST_REPOSITORY,
    ref: D.HUB_DIGEST_REF,
    workflow_ref: D.HUB_DIGEST_WORKFLOW_REF,
  }
  const sign = (over: Record<string, unknown>, aud = D.HUB_DIGEST_AUDIENCE, exp = '5m') =>
    new SignJWT({ ...claims, ...over })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(D.ACTIONS_OIDC_ISSUER)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(privateKey)
  // 라우트와 같은 길 — Bearer 를 꺼내 검증하고 false 면 401
  const status = async (jwt: string) => {
    const token = D.bearerToken(`Bearer ${jwt}`)
    return token && (await D.verifyActionsToken(token, { jwks })) ? 200 : 401
  }
  return [
    ['⑦ (대조) 맞는 토큰 → 200', (await status(await sign({}))) === 200],
    ['⑦ audience 틀림 → 401', (await status(await sign({}, 'other-audience'))) === 401],
    ['⑦ 저장소 다름(포크) → 401', (await status(await sign({ repository: 'someone/soransoran' }))) === 401],
    ['⑦ ref 가 main 아님 → 401', (await status(await sign({ ref: 'refs/heads/magazine/x' }))) === 401],
    ['⑦ 다른 워크플로 → 401', (await status(await sign({ workflow_ref: `${D.HUB_DIGEST_REPOSITORY}/.github/workflows/other.yml@refs/heads/main` }))) === 401],
    ['⑦ 만료 → 401', (await status(await sign({}, D.HUB_DIGEST_AUDIENCE, '-1m'))) === 401],
    ['⑦ Bearer 없음 → 401', D.bearerToken(null) === null && D.bearerToken('Basic abc') === null],
  ]
}

async function case8(M: WeeklyModule): Promise<Case[]> {
  const calls: string[] = []
  // deps() 의 now 가 가리키는 오늘(KST) 기준 — 오늘 브랜치 1 · 어제 브랜치 1 · 어제 합친 글 1
  const today = M.kstDate(NOW)
  const yesterday = M.addDays(today, -1)
  const branches = [`magazine/${today}-same-day-dispatch`, `magazine/${yesterday}-yesterday-story`]
  const articles = [{ slug: 'merged-yesterday', publishedAt: yesterday }]
  const r = await M.runMagazineWeekly(await deps(M, { branches, articles, calls, digest: fakeDigest(true, calls) }))
  const next = await M.runMagazineWeekly(await deps(M, { branches: branches.slice(1), articles }))
  const merged = await M.runMagazineWeekly(await deps(M, { branches: [], articles: [{ slug: 'merged-today', publishedAt: today }] }))
  return [
    ['⑧ 오늘 브랜치 있음(같은 날 dispatch) → 0편 exit 0 · 허브 요약 호출 0', r.exitCode === 0 && r.outcome === 'day-full' && r.slugs.join() === 'same-day-dispatch' && calls.length === 0],
    ['⑧ 오늘 글이 이미 합쳐져 브랜치가 없어도 → 0편', merged.outcome === 'day-full'],
    ['⑧ (대조) 어제 브랜치 · 어제 글만 있으면 만든다 — 주 단위 상한은 없다', next.outcome === 'produced'],
  ]
}

type FakeResponse = { status: number; ok: boolean; json(): Promise<unknown> }
const respond = (status: number, body: unknown = null): FakeResponse => ({ status, ok: status >= 200 && status < 300, json: async () => body })

/** 실제 digestClient 에 가짜 fetch 를 넣는다 — 상태 코드 처리는 실제 코드가 한다 */
async function case9(M: WeeklyModule): Promise<Case[]> {
  const out: Case[] = []
  for (const status of [404, 503]) {
    const digest = M.digestClient(async () => 'jwt', async () => respond(status))
    const r = await M.runMagazineWeekly(await deps(M, { digest }))
    out.push([`⑨ 허브 요약 ${status} → exit 1(초록 0편 아님)`, r.exitCode === 1 && r.outcome === 'failed' && r.why.includes(String(status))])
  }
  // 대조: 첫 허브는 꺼져 있어(200 indexable:false) 넘어가고, 후보가 있는 허브에서 만든다
  const first = M.hubOrder(null)[0]
  const seen: string[] = []
  const digest = M.digestClient(async () => 'jwt', async (url) => {
    const q = new URL(url).searchParams
    const hub = q.get('hub') ?? ''
    seen.push(hub)
    if (hub === first) return respond(200, { hub, indexable: false, posts: [], comments: [] })
    if (hub !== HUB) return respond(200, { hub, indexable: true, posts: [], comments: [] })
    return respond(200, { hub, indexable: true, posts: [POST], comments: COMMENTS })
  })
  const r = await M.runMagazineWeekly(await deps(M, { digest }))
  out.push(['⑨ (대조) indexable:false 200 이면 다음 허브로 넘어가 만든다', r.outcome === 'produced' && seen[0] === first && seen.includes(HUB)])
  return out
}

async function case10(M: WeeklyModule): Promise<Case[]> {
  let tokens = 0
  const statuses = [401, 200]
  const digest = M.digestClient(async () => `jwt-${++tokens}`, async (_url, init) => {
    const status = statuses.shift() ?? 200
    return respond(status, status === 200 ? { hub: HUB, indexable: true, posts: [], comments: [], auth: init.headers.authorization } : null)
  })
  const once = (await digest(HUB)) as unknown as { auth: string }
  let tokens2 = 0
  const always401 = M.digestClient(async () => `jwt-${++tokens2}`, async () => respond(401))
  const r = await M.runMagazineWeekly(await deps(M, { digest: always401 }))
  return [
    ['⑩ 401 → 토큰 다시 받아 1회 재시도 · 새 토큰으로 성공', tokens === 2 && once.auth === 'Bearer jwt-2'],
    ['⑩ 다시 받아도 401 → exit 1 · 토큰은 두 번만 받는다', r.exitCode === 1 && r.outcome === 'failed' && r.why.includes('401') && tokens2 === 2],
  ]
}

// ─────────────────────────────────────────────────────────
// 변이 — 원본 옆에 고친 사본을 만들어 import · 끝나면 지운다
// ─────────────────────────────────────────────────────────

const made = new Set<string>()
process.on('exit', () => { for (const f of made) if (existsSync(f)) unlinkSync(f) })

async function case11(M: WeeklyModule): Promise<Case[]> {
  const nine = { ...GOOD_DRAFT, blocks: Array.from({ length: 9 }, (_, n) => ({ type: 'p', text: `문단 ${n + 1}` })) }
  const out: Case[] = []

  // a) 첫 응답 9블록 → 두 번째 정상 → produced · 요청 2 · 토큰 합산 · memo.reasked
  {
    const drafts: unknown[] = []
    const r = await M.runMagazineWeekly(await deps(M, {
      drafts,
      draft: async (prompt) => {
        drafts.push(prompt.user)
        return drafts.length === 1
          ? { json: nine, inputTokens: 100, outputTokens: 200 }
          : { json: GOOD_DRAFT, inputTokens: 30, outputTokens: 40 }
      },
    }))
    const secondAsksShape = typeof drafts[1] === 'string' && (drafts[1] as string).includes('모양이 틀렸다') && (drafts[1] as string).includes('9개')
    out.push(['⑪-a 블록 9개 → 1회 재질문(틀린 이유 포함) → produced · 요청 2 · 토큰 합산 · memo.reasked',
      r.outcome === 'produced' && drafts.length === 2 && secondAsksShape
      && r.memo.usage.inputTokens === 130 && r.memo.usage.outputTokens === 240 && r.memo.reasked === true])
  }
  // b) 두 번 다 9블록 → exit 1 · 이유에 받은 수 · 재질문
  {
    const drafts: unknown[] = []
    const r = await M.runMagazineWeekly(await deps(M, { drafts, draft: async () => { drafts.push(1); return { json: nine, inputTokens: 1, outputTokens: 1 } } }))
    out.push(['⑪-b 두 번 다 9개 → exit 1 · 요청 2(세 번째 없음) · 이유에 「9개」 · 「재질문」',
      r.exitCode === 1 && r.outcome === 'failed' && drafts.length === 2 && r.why.includes('9개') && r.why.includes('재질문')])
  }
  // c) 내용 오류(OpenAI 500)는 재질문 0
  {
    const drafts: unknown[] = []
    const r = await M.runMagazineWeekly(await deps(M, { drafts, draft: async () => { drafts.push(1); throw apiError(500) } }))
    out.push(['⑪-c OpenAI 500 은 재질문 0(요청 1)', r.exitCode === 1 && drafts.length === 1])
  }
  // d) 스키마 = 상한·분류 정본과 한 숫자
  {
    const schema = M.draftSchema() as { properties: Record<string, { maxItems?: number; minItems?: number; enum?: string[] }>; additionalProperties: boolean; required: string[] }
    const { MAGAZINE_CLUSTER_LABELS } = await import('../src/content/magazine/types')
    const blocks = schema.properties.blocks
    out.push(['⑪-d 스키마: blocks.maxItems = BODY_BLOCKS_MAX · minItems 1 · cluster enum = 라벨 키 · additionalProperties false · 9칸 required',
      blocks.maxItems === M.BODY_BLOCKS_MAX && blocks.minItems === 1
      && JSON.stringify(schema.properties.cluster.enum) === JSON.stringify(Object.keys(MAGAZINE_CLUSTER_LABELS))
      && schema.additionalProperties === false && schema.required.length === 9
      && M.draftPrompt('weekly', []).schema !== undefined])
  }
  return out
}

/** 변이 사본 번호 — 같은 파일을 두 번 변이하면 같은 경로가 되어 ESM import 캐시가 첫 변이 모듈을 돌려준다(12-25 변이 3 에서 발견). 번호로 경로를 다르게 한다 */
let mutantSeq = 0

async function withMutant<T>(file: string, find: string, replace: string, run: (mod: T) => Promise<Case[]>): Promise<Case[] | null> {
  const source = readFileSync(file, 'utf8')
  if (source.split(find).length !== 2) return null
  const ext = file.endsWith('.mts') ? '.mts' : '.ts'
  mutantSeq += 1
  const copy = join(dirname(file), `.mutant-magazine-weekly-${process.pid}-${mutantSeq}${ext}`)
  made.add(copy)
  writeFileSync(copy, source.replace(find, replace))
  try {
    return await run((await import(pathToFileURL(copy).href)) as T)
  } finally {
    unlinkSync(copy)
    made.delete(copy)
  }
}

async function mutation(name: string, file: string, find: string, replace: string, run: (mod: never) => Promise<Case[]>): Promise<void> {
  const cases = await withMutant(file, find, replace, run as (mod: unknown) => Promise<Case[]>)
  if (cases === null) {
    report([[`변이 ${name} — 지점을 정확히 1곳 찾지 못함(죽은 변이)`, false]])
    return
  }
  const caught = cases.some(([, ok]) => !ok)
  report([[`변이 ${name} → 잡힘(${cases.filter(([, ok]) => !ok).map(([n]) => n).join(' · ') || '없음'})`, caught]])
}

async function main(): Promise<void> {
  const M = (await import('./magazine-weekly.mjs')) as WeeklyModule
  const D = (await import('../src/lib/hub-digest')) as DigestModule

  console.log('반례 11')
  for (const run of [case1, case2, case3, case4, case5]) report(await run(M))
  report(await case6(D))
  report(await case7(D))
  report(await case8(M))
  report(await case9(M))
  report(await case10(M))
  report(await case11(M))

  console.log('\n변이 3')
  await mutation('1: 검수 금지어 목록 비움', WEEKLY_FILE,
    'const BANNED_WORDS: readonly string[] = BRAND_BANNED_WORDS',
    'const BANNED_WORDS: readonly string[] = []',
    (mod: WeeklyModule) => case4(mod))
  await mutation('2: 토큰 저장소 검사 지움', DIGEST_FILE,
    '    if (payload.repository !== HUB_DIGEST_REPOSITORY) return false\n',
    '',
    (mod: DigestModule) => case7(mod))
  await mutation('3: 모양 재질문 0회', WEEKLY_FILE,
    'export const REASK_ON_SHAPE = 1',
    'export const REASK_ON_SHAPE = 0',
    (mod: WeeklyModule) => case11(mod))

  console.log(failures === 0 ? '\n✅ magazine-weekly 검사 통과' : `\n🔴 실패 ${failures}`)
  process.exitCode = failures === 0 ? 0 : 1
}

await main()
