#!/usr/bin/env tsx
/**
 * sitemap — **실제 Postgres** 에서 수정일 · 줄 · 파일 나눔을 확인한다(지시서 11 통과 기준).
 *
 *   · 조회수만 오른 글의 lastmod 는 그대로(updatedAt 이 움직여도) · 공개 댓글이 달리면 그 때로 · 지운 댓글은 아니다
 *   · 글 주소는 postHref(옛 글 = 게시판 주소 · 새 글 = /post) · 색인 대상이 아닌 글은 없다
 *   · 목록 줄: 전체글 · 글 쓰는 게시판 · 기본 자격 글 8편 이상 태그(lastmod = 그 태그의 가장 새 기본 자격 글) — 옛 게시판 목록 · 7편 태그는 없다
 *   · 자동(Persona) 글 줄은 검색 자격(searchEligibleAt) 뒤에만 · 허브 8편 셈은 자격과 무관(2026-12-23 검색 절벽 B-중 · 🟣 C4)
 *   · 5,000 편 = 파일 하나 → `/sitemap.xml`(renderSitemapRoot) 이 urlset 직접 · 5,001 편 = 파일 둘 → 목차(파일 둘)
 *     (라우트의 `/sitemap/0.xml` 301 은 정적 검사 check:seo-s4 가 잰다)
 *
 * 🔴 격리 DB 사슬(work/pg/run-chain.sh · scripts/ci-d100-db-check.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 전환 스위치를 켠 판(NEXT_PUBLIC_PIVOT_IA=on)으로 본다 — 목록 줄은 켬에서만 나온다. 꺼짐 판의 목록 줄 0 도 따로 본다.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run sitemap:db-check
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PrismaClient } from '@prisma/client'

const URL = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

// 스위치 꺼짐 판 — 자식 프로세스로 목록 줄만 센다(스위치는 모듈을 읽을 때 정해진다)
if (process.argv[2] === '--switch-off-lists') {
  const m = await import('../src/lib/sitemap-files')
  const prisma = new PrismaClient()
  const lines = (await m.sitemapFileEntries(prisma, 0)).map((e) => e.url).filter((u) => /\/community\/|\/tag\//.test(u) && !/\/community\/[^/]+\/[^/]+$/.test(u))
  console.log(JSON.stringify(lines))
  await prisma.$disconnect()
  process.exit(0)
}

process.env.NEXT_PUBLIC_PIVOT_IA = 'on'
const { SITE } = await import('../src/lib/brand')
const S = await import('../src/lib/sitemap-files')
const LI = await import('../src/lib/list-index')
const { getBoardBySlug } = await import('../src/lib/board-registry')

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const D = 24 * 3_600_000
const now = new Date()

async function wipe(): Promise<void> {
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.postTag.deleteMany({})
  await prisma.tag.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

const entriesOf = async (id = 0) => S.sitemapFileEntries(prisma, id, now)
const lastmodOf = async (path: string) => (await entriesOf()).find((e) => e.url === `${SITE.url}${path}`)?.lastModified?.toISOString() ?? null

async function main(): Promise<void> {
  await wipe()
  const u = await prisma.user.create({ data: { nickname: '쓴이' }, select: { id: true } })
  const at = new Date(now.getTime() - 10 * D)
  const mk = (data: Record<string, unknown>) =>
    prisma.post.create({ data: { title: '글', content: '본문', authorId: u.id, createdAt: at, boardType: 'THIRTIES', ...data }, select: { id: true } }).then((p) => p.id)

  console.log('\n① 수정일 — 조회 · 공감으로 움직이지 않는다')
  const newPost = await mk({})
  const oldPost = await mk({ boardType: 'FREE' })
  expect('처음 lastmod = 글 쓴 때', await lastmodOf(`/post/${newPost}`), at.toISOString())
  await prisma.post.update({ where: { id: newPost }, data: { viewCount: { increment: 7 }, likeCount: { increment: 2 } } })
  const moved = await prisma.post.findUniqueOrThrow({ where: { id: newPost }, select: { updatedAt: true } })
  expect('조회 · 공감 쓰기가 updatedAt 을 움직였다(전제)', moved.updatedAt.getTime() > at.getTime(), true)
  expect('그래도 lastmod 는 그대로', await lastmodOf(`/post/${newPost}`), at.toISOString())
  const c1 = new Date(now.getTime() - 2 * D)
  await prisma.comment.create({ data: { postId: newPost, authorId: u.id, content: '댓글', createdAt: c1 } })
  expect('공개 댓글이 달리면 lastmod = 그 댓글 때', await lastmodOf(`/post/${newPost}`), c1.toISOString())
  await prisma.comment.create({ data: { postId: newPost, authorId: u.id, content: '지움', createdAt: new Date(now.getTime() - D), isDeleted: true } })
  expect('지운 댓글은 lastmod 를 움직이지 않는다', await lastmodOf(`/post/${newPost}`), c1.toISOString())

  console.log('\n② 글 줄 — 주소 · 색인 대상')
  const hidden = await mk({ status: 'HIDDEN' })
  const urls = (await entriesOf()).map((e) => e.url)
  expect('옛 글 = 게시판 주소 그대로', urls.includes(`${SITE.url}/community/free/${oldPost}`), true)
  expect('새 글 = /post/글번호', urls.includes(`${SITE.url}/post/${newPost}`), true)
  expect('숨김 글은 없다', urls.some((x) => x.endsWith(hidden)), false)

  console.log('\n③ 목록 줄 — 1쪽만 · 화면 robots 와 같은 판정')
  const tag8 = await prisma.tag.create({ data: { slug: 'eight', label: '여덟' }, select: { id: true } })
  const tag7 = await prisma.tag.create({ data: { slug: 'seven', label: '일곱' }, select: { id: true } })
  for (let i = 0; i < 8; i += 1) {
    const p = await mk({})
    await prisma.postTag.create({ data: { postId: p, tagId: tag8.id, source: 'AUTO' } })
    if (i < 7) await prisma.postTag.create({ data: { postId: p, tagId: tag7.id, source: 'AUTO' } })
  }
  // 색인 대상이 아닌 글로 7 → 8 을 채워도 7 편 태그다
  await prisma.postTag.create({ data: { postId: hidden, tagId: tag7.id, source: 'AUTO' } })
  // 색인 대상이 아닌 더 새 글은 태그 줄 lastmod 를 움직이지 않는다
  const hiddenNewer = await mk({ status: 'HIDDEN', createdAt: new Date(now.getTime() - D) })
  await prisma.postTag.create({ data: { postId: hiddenNewer, tagId: tag8.id, source: 'AUTO' } })
  const lists = (await entriesOf()).map((e) => e.url.replace(SITE.url, '')).filter((x) => /^\/community\/[^/]+$|^\/tag\//.test(x))
  expect('전체글 · 새 게시판 다섯 · 8편 태그 · 옛 게시판 목록 없음 · 7편 태그 없음', lists.sort(), ['/community/30s', '/community/40s', '/community/50plus', '/community/all', '/community/beauty', '/community/ent', '/tag/eight'].sort())
  expect('태그 줄 lastmod = 그 태그의 가장 새 색인 대상 글 때(숨김 글은 세지 않는다)', await lastmodOf('/tag/eight'), at.toISOString())
  expect('게시판 목록 lastmod = 그 게시판의 가장 새 글 때', await lastmodOf('/community/30s'), at.toISOString())
  const board = (slug: string) => getBoardBySlug(slug)!
  expect('목록 robots — 새 게시판 1쪽만 index · 2쪽 · 조회순 · ?tag= · 옛 게시판은 noindex · follow 는 늘',
    [
      LI.listRobots(LI.isIndexableListBoard(board('30s')), { page: 1, sort: 'latest' }),
      LI.listRobots(LI.isIndexableListBoard(board('30s')), { page: 2, sort: 'latest' }),
      LI.listRobots(LI.isIndexableListBoard(board('30s')), { page: 1, sort: 'views' }),
      LI.listRobots(LI.isIndexableListBoard(board('30s')), { page: 1, sort: 'latest', tag: 'eight' }),
      LI.listRobots(LI.isIndexableListBoard(board('free')), { page: 1, sort: 'latest' }),
      LI.listRobots(LI.isIndexableListBoard(board('menopause')), { page: 1, sort: 'latest' }),
    ].map((r) => `${r.index ? 'index' : 'noindex'},${r.follow ? 'follow' : 'nofollow'}`),
    ['index,follow', 'noindex,follow', 'noindex,follow', 'noindex,follow', 'noindex,follow', 'noindex,follow'])
  const offLists = JSON.parse(
    execFileSync('node_modules/.bin/tsx', ['--tsconfig', 'tsconfig.ops.json', fileURLToPath(import.meta.url), '--switch-off-lists'], {
      env: { ...process.env, NEXT_PUBLIC_PIVOT_IA: '' },
      encoding: 'utf8',
    }).trim().split('\n').at(-1) ?? '[]',
  ) as string[]
  expect('스위치 꺼짐 — 목록 줄 0(옛 게시판 목록도 없다)', offLists, [])

  console.log('\n③-b 자동(Persona) 글 — 글 줄은 검색 자격 뒤에만 · 허브 8편 셈은 자격과 무관')
  const pu = await prisma.user.create({ data: { nickname: '자동' }, select: { id: true } })
  const pz = await prisma.persona.create({ data: { code: 'PS01', userId: pu.id, status: 'active' }, select: { id: true } })
  const tagP = await prisma.tag.create({ data: { slug: 'persona-eight', label: '자동여덟' }, select: { id: true } })
  const personaPosts: string[] = []
  for (let i = 0; i < 8; i += 1) {
    const p = await prisma.post
      .create({ data: { title: '자동 글', content: '본문', authorId: pu.id, personaId: pz.id, source: 'SYSTEM', createdAt: at, boardType: 'FORTIES' }, select: { id: true } })
      .then((r) => r.id)
    await prisma.postTag.create({ data: { postId: p, tagId: tagP.id, source: 'AUTO' } })
    personaPosts.push(p)
  }
  const thin = personaPosts[0]
  const lineOf = async (id: string) => (await entriesOf()).filter((e) => e.url.endsWith(`/${id}`)).length
  expect('🔴 검색 자격 전(searchEligibleAt null) 자동 글 줄 0', await lineOf(thin), 0)
  await prisma.post.update({ where: { id: thin }, data: { searchEligibleAt: now } })
  expect('검색 자격을 얻으면 글 줄 1', await lineOf(thin), 1)
  const tagLines = (await entriesOf()).map((e) => e.url.replace(SITE.url, '')).filter((x) => x === '/tag/persona-eight')
  expect('허브 8편 셈은 자격과 무관 — 자격 1 · 비자격 7 이어도 태그 줄 1', tagLines, ['/tag/persona-eight'])

  console.log('\n④ 파일 나눔 — 5,000 편 = 하나(/sitemap.xml 이 urlset) · 5,001 편 = 둘(목차)')
  await wipe()
  const w = await prisma.user.create({ data: { nickname: '많이' }, select: { id: true } })
  const rows = Array.from({ length: S.SITEMAP_POSTS_PER_FILE }, (_, i) => ({
    title: `글${i}`,
    content: '본문',
    authorId: w.id,
    boardType: 'FORTIES' as const,
    createdAt: new Date(now.getTime() - (S.SITEMAP_POSTS_PER_FILE - i) * 60_000),
  }))
  await prisma.post.createMany({ data: rows })
  expect('5,000 편 → 파일 1', await S.countSitemapFiles(prisma), 1)
  // 파일 1개 = /sitemap.xml 이 urlset 직접 — 글 줄 수 = 글 수 + 고정 줄(홈 · 매거진 · 목록 줄)
  const fixedLines = (await entriesOf(0)).filter((e) => !/\/post\//.test(e.url)).length
  const isFlatRoot = (xml: string, posts: number): boolean =>
    /^<\?xml[^>]*\?>\n<urlset /.test(xml) && !xml.includes('<sitemapindex') && (xml.match(/<url>/g) ?? []).length === posts + fixedLines
  const root1 = await S.renderSitemapRoot(prisma, now)
  expect('① 파일 1개 → /sitemap.xml 이 <urlset> · <sitemapindex> 0 · 줄 = 글 5,000 + 고정 줄', isFlatRoot(root1, S.SITEMAP_POSTS_PER_FILE), true)
  // 자기 반례 — renderSitemapRoot 가 늘 목차를 내도록 바뀌면(파일 1개 목차) 단언 ① 이 깨져야 한다
  expect('반례: 파일 1개인데 목차를 내면 단언 ① 이 FAIL', isFlatRoot(S.renderSitemapIndex(1), S.SITEMAP_POSTS_PER_FILE), false)
  expect('③ 파일 1개여도 0.xml 번호 꼴은 0 그대로(301 은 라우트 몫)', S.parseSitemapFileParam('0.xml'), 0)
  await prisma.post.create({ data: { title: '하나 더', content: '본문', authorId: w.id, boardType: 'FORTIES', createdAt: now } })
  expect('5,001 편 → 파일 2', await S.countSitemapFiles(prisma), 2)
  const root2 = await S.renderSitemapRoot(prisma, now)
  expect('② 5,001 편 → /sitemap.xml 이 <sitemapindex> · <sitemap> 2개 · /sitemap/0.xml · /sitemap/1.xml',
    [root2.includes('<sitemapindex'), (root2.match(/<sitemap>/g) ?? []).length, [...root2.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])],
    [true, 2, [`${SITE.url}/sitemap/0.xml`, `${SITE.url}/sitemap/1.xml`]])
  const f0 = (await entriesOf(0)).filter((e) => /\/post\//.test(e.url))
  const f1 = (await entriesOf(1)).filter((e) => /\/post\//.test(e.url))
  expect('0 번 파일 글 5,000 · 1 번 파일 글 1(가장 새 글)', [f0.length, f1.length, f1[0]?.lastModified?.toISOString()], [5000, 1, now.toISOString()])
  expect('1 번 파일에는 홈 · 매거진 · 목록 줄이 없다', (await entriesOf(1)).length, 1)
  expect('파일 번호 꼴 — 0.xml · 1.xml 만 · 01.xml · 1 · x.xml 은 아니다', ['0.xml', '1.xml', '01.xml', '1', 'x.xml'].map(S.parseSitemapFileParam), [0, 1, null, null, null])
  const xml = S.renderUrlset(await entriesOf(1))
  expect('urlset XML 꼴', /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/.test(xml) && /<lastmod>\d{4}-\d{2}-\d{2}T/.test(xml), true)

  await wipe()
  console.log(`\nsitemap 격리 DB 검사 — pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
