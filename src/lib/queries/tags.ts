import { prisma } from '@/lib/prisma'
import { COMMUNITY_VISIBLE_WHERE, SEARCH_INDEXABLE_WHERE } from '@/lib/post-visibility'
import { COMMUNITY_BOARD_TYPES } from '@/lib/board-registry'
import { EXCLUDE_GREETING } from '@/lib/greeting-policy'
import type { BoardType, Prisma } from '@prisma/client'

/**
 * 태그 읽기 — 화면(게시판 목록의 칩 · 태그 페이지 · 글쓰기)이 쓴다.
 *
 * 🔴 화면의 태그 목록은 DB `Tag` 표(켜 둔 것)다. 글에 붙는 것(PostTag)이 그 행을 가리키므로,
 *    화면이 다른 목록을 읽으면 "고를 수는 있는데 저장이 거절되는 태그" 가 생긴다.
 *    표의 행은 태그 정본(tags.ts · 05)에서 넣는다.
 */
export type TagChip = { slug: string; label: string }

/** 칩을 고를 때 보는 기간 — "요즘 이 방에서 많이 쓰는 말" 이라 오래된 글은 세지 않는다 */
export const TOP_TAGS_WINDOW_DAYS = 30
/** 게시판 목록 위 칩 수 — 한 줄에 다 안 들어가도 옆으로 밀어 본다 */
export const TOP_TAGS_TAKE = 8

/** 켜 둔 태그 하나 — 없거나 꺼 두었으면 null(태그 페이지 · `?tag=` 는 404) */
export async function getActiveTag(slug: string): Promise<TagChip | null> {
  return prisma.tag.findFirst({ where: { slug, active: true }, select: { slug: true, label: true } })
}

/** 글쓰기에서 고를 수 있는 태그 전부 — 표의 순서대로 */
export async function getWritableTags(): Promise<TagChip[]> {
  return prisma.tag.findMany({
    where: { active: true },
    select: { slug: true, label: true },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
  })
}

/**
 * 이 게시판들에서 최근 30일 많이 붙은 태그 위 8개 — 손 목록이 아니라 집계다.
 *
 * 🔴 셈은 목록에 보이는 글만 한다(공개 · 가입 인사 제외). 숨긴 글의 태그가 칩으로 남으면
 *    눌렀을 때 글이 없다.
 * 🔴 같은 수면 표의 순서(sortOrder)로 — 화면을 다시 열 때마다 칩 자리가 바뀌지 않게.
 *    그래서 groupBy 에서 자르지 않고 다 받아 정렬한 뒤 자른다(태그 표는 수십 줄이다).
 */
export async function getTopTags(
  boardTypes: readonly BoardType[],
  now: Date = new Date(),
): Promise<TagChip[]> {
  const since = new Date(now.getTime() - TOP_TAGS_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const grouped = await prisma.postTag.groupBy({
    by: ['tagId'],
    where: {
      tag: { active: true },
      post: {
        boardType: { in: [...boardTypes] },
        createdAt: { gte: since },
        ...COMMUNITY_VISIBLE_WHERE,
        AND: [EXCLUDE_GREETING],
      },
    },
    _count: { tagId: true },
  })
  if (grouped.length === 0) return []

  const rows = await prisma.tag.findMany({
    where: { id: { in: grouped.map((g) => g.tagId) }, active: true },
    select: { id: true, slug: true, label: true, sortOrder: true },
  })
  const countOf = new Map(grouped.map((g) => [g.tagId, g._count.tagId]))
  return rows
    .sort((a, b) => (countOf.get(b.id) ?? 0) - (countOf.get(a.id) ?? 0) || a.sortOrder - b.sortOrder)
    .slice(0, TOP_TAGS_TAKE)
    .map(({ slug, label }) => ({ slug, label }))
}

/** 태그 페이지를 검색에 내는 하한 — 이보다 적으면 얇은 쪽이라 noindex 다 */
export const TAG_PAGE_INDEX_MIN_POSTS = 10

/**
 * 태그 페이지 색인 판정에 세는 글 — **색인 대상 글**(3축 SEARCH_INDEXABLE_WHERE)만.
 * 🔴 목록에 보이는 글 수로 세지 않는다. 색인되지 않는 글(Micro Seed · 영구 noindex)로 10편을 채운 쪽은
 *    검색이 보기에 여전히 얇은 쪽이다. 보는 사람과 무관한 값이라 차단 필터를 걸지 않는다.
 * 🔴 태그 페이지의 robots 와 sitemap 의 태그 줄이 이 조건 하나를 센다 — 둘이 갈리면 sitemap 에 noindex 쪽이 실린다.
 */
export const INDEXABLE_TAG_POST_WHERE = {
  boardType: { in: [...COMMUNITY_BOARD_TYPES] },
  ...SEARCH_INDEXABLE_WHERE,
  AND: [EXCLUDE_GREETING],
} satisfies Prisma.PostWhereInput

export async function countIndexableTagPosts(slug: string): Promise<number> {
  return prisma.post.count({
    where: { ...INDEXABLE_TAG_POST_WHERE, tags: { some: { tag: { slug, active: true } } } },
  })
}
