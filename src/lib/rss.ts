/**
 * `/rss.xml` — 검색에 내보내는 글(sitemap 과 같은 범위) 최신 50편.
 *
 * 🔴 글 범위는 search-targets.ts 의 SEARCH_TARGET_POST_WHERE 하나다 — sitemap · IndexNow 와 같다.
 * 🔴 description 은 글 상세 meta description 과 같은 요약(postMetaDescription · 120자)이다. 본문 전문을 싣지 않는다
 *    (`content:encoded` 0) — 피드를 그대로 옮겨 싣는 곳이 생기면 같은 글의 원본이 둘이 된다.
 * 🔴 색인 스위치(SORAN_ALLOW_INDEXING)가 꺼져 있으면 글 0편인 빈 채널이다 — robots 가 막은 글을 피드로 내지 않는다.
 * 🔴 차단 필터는 걸지 않는다 — 보는 회원이 없는 표면이다(sitemap 과 같다 · SEO 정책 §3).
 */
import type { PrismaClient } from '@prisma/client'
import { SITE } from '@/lib/brand'
import { postMetaDescription } from '@/lib/post-html'
import type { BoardType } from '@/lib/board-registry'
import { RSS_PATH, SEARCH_TARGET_POST_WHERE, isIndexingAllowed, searchTargetPostUrl, type EnvLike } from '@/lib/search-targets'

type Db = Pick<PrismaClient, 'post'>

/** 피드에 싣는 글 수 */
export const RSS_ITEM_LIMIT = 50

export type RssItem = {
  title: string
  link: string
  description: string
  pubDate: Date
}

/** 글 행 → 피드 항목. 공개 시각은 `publishAt ?? createdAt`(공개 시각을 읽는 다른 자리와 같은 식) */
export function toRssItem(post: {
  id: string
  boardType: BoardType
  title: string
  content: string
  createdAt: Date
  publishAt: Date | null
}): RssItem {
  return {
    title: post.title,
    link: searchTargetPostUrl(post),
    description: postMetaDescription(post.content),
    pubDate: post.publishAt ?? post.createdAt,
  }
}

/** 최신 50편 — 색인 스위치가 꺼져 있으면 DB 를 읽지 않고 0편 */
export async function loadRssItems(db: Db, env: EnvLike = process.env): Promise<RssItem[]> {
  if (!isIndexingAllowed(env)) return []
  const posts = await db.post.findMany({
    where: SEARCH_TARGET_POST_WHERE,
    select: { id: true, boardType: true, title: true, content: true, createdAt: true, publishAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: RSS_ITEM_LIMIT,
  })
  return posts.map(toRssItem)
}

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** RSS 2.0 문서 */
export function renderRss(items: readonly RssItem[], now: Date = new Date()): string {
  const rows = items.map((item) =>
    [
      '<item>',
      `<title>${escapeXml(item.title)}</title>`,
      `<link>${escapeXml(item.link)}</link>`,
      `<guid isPermaLink="true">${escapeXml(item.link)}</guid>`,
      `<pubDate>${item.pubDate.toUTCString()}</pubDate>`,
      `<description>${escapeXml(item.description)}</description>`,
      '</item>',
    ].join(''),
  )
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '<channel>',
    `<title>${escapeXml(SITE.name)}</title>`,
    `<link>${escapeXml(SITE.url)}</link>`,
    `<description>${escapeXml(SITE.description)}</description>`,
    '<language>ko</language>',
    `<lastBuildDate>${now.toUTCString()}</lastBuildDate>`,
    `<atom:link href="${escapeXml(`${SITE.url}${RSS_PATH}`)}" rel="self" type="application/rss+xml"/>`,
    ...rows,
    '</channel>',
    '</rss>',
    '',
  ].join('\n')
}
