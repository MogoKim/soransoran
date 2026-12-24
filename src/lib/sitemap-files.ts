/**
 * sitemap — `/sitemap.xml` 과 `/sitemap/<번호>.xml` 이 이 모듈 하나를 읽는다.
 *
 * 정본(m3 §3): sitemap · robots · canonical 정책은 단순하게 유지한다.
 * URL 기준은 SITE.url 이라 배포별 vercel.app 주소가 새지 않는다.
 *
 * ⚠️ SORAN_ALLOW_INDEXING 이 꺼져 있으면 robots 가 전체를 차단하므로
 *    sitemap 에 글이 들어 있어도 색인되지 않는다. 색인 허용은 별도 판단이다.
 *
 * 🔴 파일 하나에 글 5,000 편까지. 넘으면 다음 파일로 나눈다 — 예전에는 `take: 5000` 하나라
 *    넘는 순간 가장 오래된 글부터 말없이 빠졌다(우나어 F5 · 274건 누락).
 *    글은 오래된 것부터 채운다 — 새 글이 늘어도 앞 파일의 경계가 움직이지 않는다.
 * 🔴 파일 1개 = `/sitemap.xml` 이 urlset 을 직접 낸다 · 파일 ≥2 = 목차 + robots.txt 에 파일마다 `Sitemap:` 줄
 *    (renderSitemapRoot · 2026-12-18 · 12-04~12-18 목차형 동안 구글이 목차 아래를 읽지 않아 12-02~12-11 글 약 460편 미발견).
 *    근거: docs/operations/2026-08-23-soransoran-seo-index-policy.md
 *    (Next 14 의 generateSitemaps 는 `/sitemap/<id>.xml` 만 만들고 `/sitemap.xml` 을 없앤다 — 그래서 라우트 둘로 직접 낸다)
 *
 * 🔴 Micro Seed 제외 — SEARCH_INDEXABLE_WHERE 가 유일한 판정 지점이다 (C-2). 글 범위는 search-targets.ts 의
 *    SEARCH_TARGET_POST_WHERE 하나를 RSS · IndexNow 와 같이 읽는다.
 *    여기서 status/isMicroSeed 를 직접 비교하지 마라. 우나어는 그렇게 해서
 *    제외 조건이 49곳/9파일로 흩어졌다.
 * 🔴 글의 lastmod 는 postLastModified(글 쓴 때 · 마지막 공개 댓글 때) — updatedAt 이 아니다(조회 · 공감이 움직인다).
 * 🔴 목록 줄(전체글 · 글 쓰는 게시판 · 태그)은 그 목록 1쪽이다. 화면의 robots 와 같은 판정(list-index ·
 *    INDEXABLE_TAG_POST_WHERE)을 읽는다 — noindex 쪽을 sitemap 에 싣지 않는다.
 * 🔴 db 를 인자로 받는다. 라우트는 공용 prisma 를, 격리 DB 검사는 자기 client 를 넘긴다.
 */
import type { PrismaClient } from '@prisma/client'
import { SITE } from '@/lib/brand'
import { ALL_POSTS_OPEN, SHOW_TAGS, getBoardBySlug } from '@/lib/board-registry'
import { getAllMagazineArticles } from '@/lib/magazine'
import { SEARCH_TARGET_POST_WHERE, searchTargetPostUrl } from '@/lib/search-targets'
import { PUBLIC_COMMENT_WHERE, postLastModified } from '@/lib/post-last-modified'
import { INDEXABLE_LIST_BOARDS } from '@/lib/list-index'
import { INDEXABLE_TAG_POST_WHERE, TAG_PAGE_INDEX_MIN_POSTS } from '@/lib/queries/tags'
import { tagHref } from '@/lib/list-query'

type Db = Pick<PrismaClient, 'post' | 'comment' | 'postTag' | 'tag'>

/** 파일 하나에 싣는 글 수 상한 */
export const SITEMAP_POSTS_PER_FILE = 5000

export type SitemapEntry = {
  url: string
  lastModified?: Date
  changeFrequency?: 'daily' | 'weekly'
  priority?: number
}

/** sitemap 에 싣는 글 — RSS · IndexNow 와 같은 판정(search-targets.ts) */
const SITEMAP_POST_WHERE = SEARCH_TARGET_POST_WHERE

/** 파일 수 — 글이 없거나 DB 를 못 읽어도 1(홈 · 매거진 줄은 늘 나간다) */
export async function countSitemapFiles(db: Db): Promise<number> {
  try {
    const n = await db.post.count({ where: SITEMAP_POST_WHERE })
    return Math.max(1, Math.ceil(n / SITEMAP_POSTS_PER_FILE))
  } catch {
    return 1
  }
}

/** 글 줄 — id 번째 파일의 글 5,000 편 */
async function postEntries(db: Db, id: number): Promise<SitemapEntry[]> {
  const posts = await db.post.findMany({
    where: SITEMAP_POST_WHERE,
    select: { id: true, boardType: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: id * SITEMAP_POSTS_PER_FILE,
    take: SITEMAP_POSTS_PER_FILE,
  })
  if (posts.length === 0) return []
  const lastComments = await db.comment.groupBy({
    by: ['postId'],
    where: { postId: { in: posts.map((p) => p.id) }, ...PUBLIC_COMMENT_WHERE },
    _max: { createdAt: true },
  })
  const lastCommentAt = new Map(lastComments.map((c) => [c.postId, c._max.createdAt]))
  // 주소는 화면 · canonical 과 같은 postHref 하나에서 나온다(searchTargetPostUrl)
  return posts.map((post) => ({
    url: searchTargetPostUrl(post),
    lastModified: postLastModified(post.createdAt, lastCommentAt.get(post.id)),
    changeFrequency: 'weekly' as const,
    priority: 0.6,
  }))
}

/** 목록 1쪽 줄 — 전체글 · 글 쓰는 게시판(가장 새 검색 자격 글 때) · 기본 자격 글이 TAG_PAGE_INDEX_MIN_POSTS 이상인 태그(그 태그의 가장 새 기본 자격 글 때) */
async function listEntries(db: Db): Promise<SitemapEntry[]> {
  const out: SitemapEntry[] = []
  const newest = await db.post.groupBy({ by: ['boardType'], where: SITEMAP_POST_WHERE, _max: { createdAt: true } })
  const newestOf = new Map(newest.map((g) => [g.boardType as string, g._max.createdAt]))
  const all = getBoardBySlug('all')
  if (ALL_POSTS_OPEN && all) {
    const latest = newest.reduce<Date | null>((m, g) => (g._max.createdAt && (!m || g._max.createdAt > m) ? g._max.createdAt : m), null)
    out.push({ url: `${SITE.url}${all.href}`, ...(latest ? { lastModified: latest } : {}), changeFrequency: 'daily', priority: 0.8 })
  }
  for (const board of INDEXABLE_LIST_BOARDS) {
    const latest = newestOf.get(board.type)
    out.push({ url: `${SITE.url}${board.href}`, ...(latest ? { lastModified: latest } : {}), changeFrequency: 'daily', priority: 0.7 })
  }
  if (SHOW_TAGS) {
    const counted = await db.postTag.groupBy({
      by: ['tagId'],
      where: { tag: { active: true }, post: INDEXABLE_TAG_POST_WHERE },
      _count: { tagId: true },
    })
    const tagIds = counted.filter((c) => c._count.tagId >= TAG_PAGE_INDEX_MIN_POSTS).map((c) => c.tagId)
    if (tagIds.length > 0) {
      // lastmod = 그 태그의 기본 자격 글 중 가장 새 글 때 — 같은 조건(INDEXABLE_TAG_POST_WHERE)의 한 편만 읽는다
      const tags = await db.tag.findMany({
        where: { id: { in: tagIds }, active: true },
        select: {
          slug: true,
          posts: {
            where: { post: INDEXABLE_TAG_POST_WHERE },
            select: { post: { select: { createdAt: true } } },
            orderBy: { post: { createdAt: 'desc' } },
            take: 1,
          },
        },
        orderBy: { slug: 'asc' },
      })
      for (const tag of tags) {
        const latest = tag.posts[0]?.post.createdAt
        out.push({ url: `${SITE.url}${tagHref(tag.slug)}`, ...(latest ? { lastModified: latest } : {}), changeFrequency: 'daily', priority: 0.6 })
      }
    }
  }
  return out
}

/**
 * id 번째 파일의 줄. 0 번 파일은 홈 · 매거진 · 목록 줄을 먼저 싣는다.
 * DB 를 못 읽으면 그 부분만 빈다 — 홈 · 매거진 줄은 늘 나간다(sitemap 은 200 으로 나가야 한다).
 */
export async function sitemapFileEntries(db: Db, id: number, now: Date = new Date()): Promise<SitemapEntry[]> {
  const fixed: SitemapEntry[] = []
  if (id === 0) {
    fixed.push(
      { url: SITE.url, lastModified: now, changeFrequency: 'daily', priority: 1 },
      // 베스트는 noindex 모아보기라 싣지 않는다. 옛 두 게시판 목록은 noindex 라 싣지 않는다.
      {
        url: `${SITE.url}/magazine`,
        lastModified: now,
        changeFrequency: 'weekly' as const,
        priority: 0.7,
      },
    )
    const magazineEntries: SitemapEntry[] = getAllMagazineArticles().map((article) => ({
      url: `${SITE.url}/magazine/${article.slug}`,
      lastModified: new Date(article.publishedAt),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }))
    fixed.push(...magazineEntries)
    try {
      fixed.push(...(await listEntries(db)))
    } catch {
      /* 목록 줄을 못 읽어도 나머지는 나간다 */
    }
  }
  try {
    return [...fixed, ...(await postEntries(db, id))]
  } catch {
    return fixed
  }
}

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export function renderUrlset(entries: readonly SitemapEntry[]): string {
  const rows = entries.map((e) =>
    [
      '<url>',
      `<loc>${escapeXml(e.url)}</loc>`,
      e.lastModified ? `<lastmod>${e.lastModified.toISOString()}</lastmod>` : '',
      e.changeFrequency ? `<changefreq>${e.changeFrequency}</changefreq>` : '',
      e.priority !== undefined ? `<priority>${e.priority}</priority>` : '',
      '</url>',
    ].join(''),
  )
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`
}

/**
 * `/sitemap.xml` 의 본문 — 파일이 1개면 그 파일(urlset)을 직접 · 2개 이상이면 목차.
 * 라우트가 판단하지 않고 여기서 판단한다(격리 DB 검사가 같은 함수를 잰다).
 */
export async function renderSitemapRoot(db: Db, now: Date = new Date()): Promise<string> {
  const files = await countSitemapFiles(db)
  return files === 1 ? renderUrlset(await sitemapFileEntries(db, 0, now)) : renderSitemapIndex(files)
}

/** 파일 주소 — 목차 · 파일 라우트 · robots 가 같은 꼴을 쓴다(파일 ≥2 일 때) */
export const sitemapFileUrl = (id: number): string => `${SITE.url}/sitemap/${id}.xml`

export function renderSitemapIndex(fileCount: number): string {
  const rows = Array.from({ length: fileCount }, (_, id) => `<sitemap><loc>${escapeXml(sitemapFileUrl(id))}</loc></sitemap>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</sitemapindex>\n`
}

/** `/sitemap/<번호>.xml` 의 번호 — 꼴이 아니면 null */
export function parseSitemapFileParam(raw: string): number | null {
  const m = /^(0|[1-9]\d{0,5})\.xml$/.exec(raw)
  return m ? Number(m[1]) : null
}
