import type { Prisma } from '@prisma/client'
import { REAL_MEMBER_WHERE } from '@/lib/admin-format'
import { countCommenters, personKeyOf } from '@/lib/popularity'

/**
 * 반응을 세는 DB 조회 둘 — 목적이 다른 정의 둘이라 이름을 가른다(2026-12-12 창업자 승인 D).
 *
 *   화면 인기   withCommenters           그 글에 댓글을 단 사람 수 · 글쓴이 제외 · Persona 포함 · 한 사람 = 1.
 *                                        홈 「지금 뜨는 이야기」와 /best 의 점수 입력(popularity.ts) — 화면 편성이다.
 *   실회원 반응 withRealMemberReactions  댓글 단 실회원 사람 수 + min(비회원 댓글 수, GUEST_COMMENT_CAP).
 *                                        어드민 홈 노출의 「실회원 반응」 칸 전용 — 성과를 보는 숫자다. 순서에 넣지 않는다.
 *
 * 🔴 화면의 댓글 수(POST_LIST_ITEM_SELECT `_count.comments`)와 **다른 숫자다.** 둘 다 사람을 센다, 행을 세지 않는다.
 * 🔴 `prisma` 를 import 하지 않는다. 화면은 prisma 를, 검사·replay 는 자기 클라이언트를 넘긴다.
 * 🔴 넘겨받은 글의 다른 필드(화면 표시용 `_count.comments` 포함)는 건드리지 않는다.
 * 🔴 글쓴이는 목록 select 에 싣지 않고 여기서 따로 읽는다 — 화면 props 로 작성자 id 를 흘리지 않는다.
 */

type Db = Prisma.TransactionClient

/** 글쓴이 열쇠 — 댓글의 사람 열쇠와 같은 규칙(personKeyOf) */
async function authorKeysOf(db: Db, ids: string[]): Promise<Map<string, string | null>> {
  const authors = await db.post.findMany({
    where: { id: { in: ids } },
    select: { id: true, authorId: true, personaId: true, operatorWriterId: true },
  })
  return new Map(authors.map((a) => [a.id, personKeyOf(a)]))
}

/**
 * 화면 인기 — 글마다 댓글 단 사람 수를 붙인다. 점수 입력(ScorablePost.commenters)은 여기서만 만든다.
 *
 * 🔴 글 수와 무관하게 쿼리 둘이다 — 글쓴이 · (글, 사람 열쇠 재료) 짝.
 * 🔴 지운 댓글만 뺀다. Persona · 운영 · 비회원 · 관리자 차단 회원의 댓글도 화면에 보이면 센다.
 */
export async function withCommenters<T extends { id: string }>(
  db: Db,
  posts: readonly T[],
  /** replay 전용 — 이 시각까지 달린 댓글만 센다. 화면 경로는 넘기지 않는다 */
  { asOf }: { asOf?: Date } = {},
): Promise<(T & { commenters: number })[]> {
  if (posts.length === 0) return []
  const ids = [...new Set(posts.map((p) => p.id))]
  const [authorKeys, rows] = await Promise.all([
    authorKeysOf(db, ids),
    // 같은 사람의 여러 댓글이 한 줄로 접힌다 — 열쇠는 popularity.ts personKeyOf 가 만든다
    db.comment.groupBy({
      by: ['postId', 'personaId', 'operatorWriterId', 'authorId', 'guestNickname'],
      where: { postId: { in: ids }, isDeleted: false, ...(asOf ? { createdAt: { lte: asOf } } : {}) },
    }),
  ])
  const counts = countCommenters(authorKeys, rows)
  return posts.map((p) => ({ ...p, commenters: counts.get(p.id) ?? 0 }))
}

/** 비회원 댓글은 이 건수까지만 실회원 반응에 센다 — 사람을 구분할 수단이 없어 무한히 늘지 않게 막는다 */
export const GUEST_COMMENT_CAP = 3

/**
 * 실회원 반응이 "실회원" 으로 세는 사람 — 어드민 정본 REAL_MEMBER_WHERE(카카오 계정 · Persona 아님 · 운영 작성자 아님)
 * + 운영 차단 아님. REAL_MEMBER_WHERE 자체는 고치지 않는다(어드민 「실회원 수」는 차단된 사람도 센다).
 */
export const REAL_MEMBER_REACTION_WHERE = {
  ...REAL_MEMBER_WHERE,
  isBlocked: false,
} satisfies Prisma.UserWhereInput

const REAL_COMMENT_BASE = {
  isDeleted: false,
  personaId: null,
  operatorWriterId: null,
} satisfies Prisma.CommentWhereInput

export const REAL_MEMBER_COMMENT_WHERE = {
  ...REAL_COMMENT_BASE,
  commentOrigin: 'MEMBER',
  author: { is: REAL_MEMBER_REACTION_WHERE },
} satisfies Prisma.CommentWhereInput

export const REAL_GUEST_COMMENT_WHERE = {
  ...REAL_COMMENT_BASE,
  commentOrigin: 'GUEST',
} satisfies Prisma.CommentWhereInput

/** 음수·NaN·소수를 0 이상의 정수로 누른다 */
function toCount(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** 두 원재료를 실회원 반응 하나로 — 순수 함수 */
export function realMemberReactionOf(r: { memberCommenters: number; guestComments: number }): number {
  return toCount(r.memberCommenters) + Math.min(toCount(r.guestComments), GUEST_COMMENT_CAP)
}

/**
 * 실회원 반응 — 어드민 홈 노출의 「실회원 반응」 칸 전용. 순서 · 점수에 넣지 않는다.
 *
 *   = 댓글 단 실회원 **사람 수**(글쓴이 제외) + min(비회원 댓글 수, GUEST_COMMENT_CAP)
 *   실회원  — commentOrigin MEMBER 이고 작성자 relation 이 REAL_MEMBER_REACTION_WHERE. 한 사람이 10번 달아도 1명이다.
 *   제외    — PERSONA · OPERATOR · MICRO_SEED_VERBATIM · 삭제 · personaId/operatorWriterId 가 붙은 모순 행
 * 🔴 글 수와 무관하게 쿼리 셋이다 — 글쓴이 · (글, 실회원) 짝 · 비회원 건수.
 */
export async function withRealMemberReactions<T extends { id: string }>(
  db: Db,
  posts: readonly T[],
): Promise<(T & { realMemberReactions: number })[]> {
  if (posts.length === 0) return []
  const ids = [...new Set(posts.map((p) => p.id))]
  const [authors, memberPairs, guests] = await Promise.all([
    db.post.findMany({ where: { id: { in: ids } }, select: { id: true, authorId: true } }),
    db.comment.groupBy({
      by: ['postId', 'authorId'],
      where: { postId: { in: ids }, ...REAL_MEMBER_COMMENT_WHERE },
    }),
    db.comment.groupBy({
      by: ['postId'],
      where: { postId: { in: ids }, ...REAL_GUEST_COMMENT_WHERE },
      _count: { _all: true },
    }),
  ])
  const authorOf = new Map(authors.map((a) => [a.id, a.authorId]))
  const members = new Map<string, number>()
  for (const { postId, authorId } of memberPairs) {
    // 🔴 글쓴이 본인 답글은 반응이 아니다
    if (authorId === null || authorId === authorOf.get(postId)) continue
    members.set(postId, (members.get(postId) ?? 0) + 1)
  }
  const guestCount = new Map(guests.map((g) => [g.postId, g._count._all]))
  return posts.map((p) => ({
    ...p,
    realMemberReactions: realMemberReactionOf({
      memberCommenters: members.get(p.id) ?? 0,
      guestComments: guestCount.get(p.id) ?? 0,
    }),
  }))
}
