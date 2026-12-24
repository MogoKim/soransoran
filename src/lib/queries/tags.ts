import { prisma } from '@/lib/prisma'
import { COMMUNITY_VISIBLE_WHERE, DISCOVERY_ELIGIBLE_WHERE, SEARCH_BASE_WHERE } from '@/lib/post-visibility'
import { COMMUNITY_BOARD_TYPES } from '@/lib/board-registry'
import { EXCLUDE_GREETING } from '@/lib/greeting-policy'
import { POST_LIST_ITEM_SELECT } from '@/lib/queries/post-list-item-select'
import type { BoardType, Prisma, PrismaClient } from '@prisma/client'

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
export const TAG_PAGE_INDEX_MIN_POSTS = 8

/**
 * 태그 페이지 색인 판정에 세는 글 — **기본 자격 글**(3축 SEARCH_BASE_WHERE)만.
 * 🔴 목록에 보이는 글 수로 세지 않는다. Micro Seed · 영구 noindex 로 8편을 채운 쪽은
 *    검색이 보기에 여전히 얇은 쪽이다. 보는 사람과 무관한 값이라 차단 필터를 걸지 않는다.
 * 🔴 허브는 묶음이 내용이다 — 글의 글자 자격(searchEligibleAt · SEARCH_INDEXABLE_WHERE)을 세지 않는다
 *    (2026-12-23 설계 §11-7 · 허브 33 유지). 세면 활성 허브 33 중 12쪽이 8편을 못 채워 noindex 가 된다.
 * 🔴 태그 페이지의 robots 와 sitemap 의 태그 줄이 이 조건 하나를 센다 — 둘이 갈리면 sitemap 에 noindex 쪽이 실린다.
 */
export const INDEXABLE_TAG_POST_WHERE = {
  boardType: { in: [...COMMUNITY_BOARD_TYPES] },
  ...SEARCH_BASE_WHERE,
  AND: [EXCLUDE_GREETING],
} satisfies Prisma.PostWhereInput

export async function countIndexableTagPosts(slug: string): Promise<number> {
  return prisma.post.count({
    where: { ...INDEXABLE_TAG_POST_WHERE, tags: { some: { tag: { slug, active: true } } } },
  })
}

/** 「댓글 많은 1」을 고르는 기간 — 전 기간 댓글 수 정렬은 글 전수를 훑는다 */
export const HUB_SIBLINGS_TOP_WINDOW_DAYS = 30
/** 이어읽기 형제 수 — 댓글 많은 1 + 최신 2 */
export const HUB_SIBLINGS_TAKE = 3

export type HubSibling = Prisma.PostGetPayload<{ select: typeof POST_LIST_ITEM_SELECT }>

/**
 * 허브 형제 — 같은 태그의 다른 글. 최근 30일 댓글 많은 1 + 최신 2(그 1 제외) · 있는 만큼(0~3).
 *
 * 🔴 이어읽기는 discovery 표면이다 — DISCOVERY_ELIGIBLE_WHERE. 목록 조건(COMMUNITY_VISIBLE_WHERE)을 쓰면
 *    Micro Seed · 승격 차단 글이 「같은 고민 이야기」로 추천된다.
 * 🔴 차단 목록은 보는 사람마다 다르다 — 호출부가 getBlockedUserIds 로 읽어 넘긴다.
 *    db 를 인자로 받는 것은 격리 DB 검사가 같은 함수를 부르기 위해서다.
 * 🔴 「댓글 많은」은 관계 수 정렬이라 지운 댓글까지 센다(Post 에 댓글 수 칸이 없다). 순위가 아니라 한 편 고르기라 감수한다.
 * 0편이면 호출부가 최신 이어읽기(getRecentDiscoveryPosts)로 돌아간다.
 */
export async function getHubSiblings(
  db: Pick<PrismaClient, 'post'>,
  args: { currentPostId: string; tagSlugs: readonly string[]; blockedIds: readonly string[]; take?: number; now?: Date },
): Promise<HubSibling[]> {
  const take = args.take ?? HUB_SIBLINGS_TAKE
  if (args.tagSlugs.length === 0 || take <= 0) return []
  const where = {
    boardType: { in: [...COMMUNITY_BOARD_TYPES] },
    ...DISCOVERY_ELIGIBLE_WHERE,
    ...(args.blockedIds.length ? { authorId: { notIn: [...args.blockedIds] } } : {}),
    id: { not: args.currentPostId },
    tags: { some: { tag: { slug: { in: [...args.tagSlugs] }, active: true } } },
    AND: [EXCLUDE_GREETING],
  } satisfies Prisma.PostWhereInput
  const since = new Date((args.now ?? new Date()).getTime() - HUB_SIBLINGS_TOP_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const top = await db.post.findMany({
    where: { ...where, createdAt: { gte: since } },
    select: POST_LIST_ITEM_SELECT,
    orderBy: [{ comments: { _count: 'desc' } }, { createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
  })
  const latest = await db.post.findMany({
    where: top[0] ? { ...where, id: { notIn: [args.currentPostId, top[0].id] } } : where,
    select: POST_LIST_ITEM_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: take - top.length,
  })
  return [...top, ...latest]
}
