/**
 * 종 알림 — 내 글에 달린 남의 댓글 + 내 댓글에 달린 남의 답글(설계 4판 2절 G).
 *
 * 🔴 알림 행을 쌓지 않는다. 열 때 댓글 표 하나를 읽어 센다.
 *    댓글이 만들어지는 경로가 여럿(회원 · 비회원 · 운영 · Persona)이라, 행을 쌓는 방식이면
 *    경로마다 고쳐야 하고 하나 빠지면 조용히 알림이 안 간다. 읽어서 세면 새 경로가 생겨도 고칠 곳이 0 이고,
 *    지운 댓글 · 차단이 저절로 반영된다.
 * 🔴 규칙은 reactionsWhere 하나다(범위는 loadScope). 종의 점과 목록이 같은 조건을 읽는다 — 둘이 다르면
 *    점은 켜졌는데 목록에 새 것이 없는 화면이 된다.
 *     · 내 글(공개 글)의 댓글 또는 내 댓글의 답글
 *     · 지운 댓글 · 내가 쓴 댓글 · 내가 차단한 사람의 댓글은 뺀다
 *     · 내가 차단한 사람의 글에서 온 반응도 뺀다 — 눌러도 그 글은 나에게 404 다
 *     · Persona · 운영자 · 비회원 댓글도 센다 — 회원이 받은 반응이다
 * 🔴 비회원 댓글은 authorId 가 null 이다. `authorId: { notIn }` 만 쓰면 SQL NOT IN 이 null 에
 *    참을 돌려주지 않아 비회원 댓글이 통째로 빠진다 — null 을 따로 연다.
 * 🔴 db 를 인자로 받는다. 화면은 공용 prisma 를, 격리 DB 검사는 자기 client 를 넘긴다. Raw SQL 0.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { COMMUNITY_VISIBLE_WHERE } from '@/lib/post-visibility'
import { commentAuthorName, commentAnchorId } from '@/lib/comment-view'
import { postHref } from '@/lib/post-href'

type Db = Pick<PrismaClient, 'user' | 'post' | 'comment' | 'userBlock'>

/** 목록이 보여 주는 기간 — 종의 점도 같은 기간만 본다(점은 켜졌는데 목록에 없는 일을 막는다) */
export const NOTIFICATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
/** 목록 한 화면 */
export const NOTIFICATION_LIST_MAX = 20

export type ReactionKind = 'comment' | 'reply'

export type ReactionRow = {
  id: string
  kind: ReactionKind
  /** 댓글 쓴 이 — 회원은 닉네임, 비회원은 직접 적은 이름 */
  authorName: string
  postTitle: string
  createdAt: Date
  /** 그 댓글 자리 — 글 주소 + `#comment-<id>` */
  href: string
}

export function reactionsWhere(args: {
  since: Date
  /** 반응을 받는 곳 — 내 공개 글 */
  myPostIds: readonly string[]
  /** 반응을 받는 곳 — 내 댓글 */
  myCommentIds: readonly string[]
  /** 세지 않는 쓴 이 — 나 + 내가 차단한 사람 */
  excludedAuthorIds: readonly string[]
  /** 글쓴이가 이 사람이면 그 글의 반응을 세지 않는다 — 내가 차단한 사람(나는 넣지 않는다) */
  blockedPostAuthorIds: readonly string[]
}): Prisma.CommentWhereInput {
  return {
    isDeleted: false,
    createdAt: { gt: args.since },
    post: { ...COMMUNITY_VISIBLE_WHERE, authorId: { notIn: [...args.blockedPostAuthorIds] } },
    OR: [{ postId: { in: [...args.myPostIds] } }, { parentId: { in: [...args.myCommentIds] } }],
    AND: [{ OR: [{ authorId: null }, { authorId: { notIn: [...args.excludedAuthorIds] } }] }],
  }
}

/**
 * 세는 범위 — 세기 시작하는 때(마지막으로 목록을 연 때, 없으면 가입한 때 · 단 30일보다 앞으로 가지 않는다)와
 * 반응을 받는 곳(내 글 · 내 댓글)의 id.
 * 🔴 내 글 · 내 댓글을 먼저 id 로 뽑는다. 관계 조건(`post: { authorId }` · `parent: { authorId }`)으로 적으면
 *    Prisma 가 조인 뒤 OR 로 거르는 SQL 을 내고, 그러면 답글 색인(Comment.parentId)을 타지 못한다.
 *    id 로 뽑아 두면 내 댓글은 Comment(authorId) · 답글은 Comment(parentId) · 내 글의 댓글은 Comment(postId, createdAt) 색인으로 끝난다.
 */
async function loadScope(db: Db, userId: string, now: Date) {
  const [user, blocks, myPosts, myComments] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { notificationsSeenAt: true, createdAt: true } }),
    db.userBlock.findMany({ where: { blockerId: userId }, select: { blockedUserId: true } }),
    db.post.findMany({ where: { authorId: userId, ...COMMUNITY_VISIBLE_WHERE }, select: { id: true } }),
    db.comment.findMany({ where: { authorId: userId }, select: { id: true } }),
  ])
  if (!user) return null
  const windowStart = new Date(now.getTime() - NOTIFICATION_WINDOW_MS)
  const seenAt = user.notificationsSeenAt ?? user.createdAt
  return {
    seenAt,
    windowStart,
    myPostIds: myPosts.map((p) => p.id),
    myCommentIds: myComments.map((c) => c.id),
    excludedAuthorIds: [userId, ...blocks.map((b) => b.blockedUserId)],
    blockedPostAuthorIds: blocks.map((b) => b.blockedUserId),
  }
}

const hasTargets = (scope: { myPostIds: readonly string[]; myCommentIds: readonly string[] }) =>
  scope.myPostIds.length > 0 || scope.myCommentIds.length > 0

/** 종의 점 — 본 때 뒤에 새 반응이 하나라도 있는가. 숫자를 쓰지 않으므로 하나만 찾는다 */
export async function hasUnreadReactions(db: Db, userId: string, now: Date = new Date()): Promise<boolean> {
  const scope = await loadScope(db, userId, now)
  if (!scope || !hasTargets(scope)) return false
  const since = scope.seenAt > scope.windowStart ? scope.seenAt : scope.windowStart
  const hit = await db.comment.findFirst({
    where: reactionsWhere({ ...scope, since }),
    select: { id: true },
  })
  return hit !== null
}

/**
 * 새 반응 수 — 밖으로 보내는 알림(웹 푸시 · 앱 · src/lib/push-cron.ts)이 회원마다 부른다(🟣 N-1).
 * 🔴 점 · 목록과 같은 범위(loadScope) · 같은 조건(reactionsWhere)이다. 푸시가 조건을 따로 적으면
 *    「점은 꺼졌는데 푸시가 온다」 · 「차단한 사람 댓글로 푸시가 온다」가 생긴다.
 * 🔴 `since` 는 부르는 쪽이 정한다(푸시: max(lastPushAt, notificationsSeenAt, 30일 전)). 여기서는 30일 창보다
 *    앞으로 가지 않게만 자른다.
 * 🔴 latestAt = 센 반응의 max(createdAt) — 푸시는 이 값을 lastPushAt 으로 저장한다(N-3 · 발송 시각이 아니다).
 */
export async function countNewReactions(
  db: Db,
  userId: string,
  since: Date,
  now: Date = new Date(),
): Promise<{ count: number; latestAt: Date | null }> {
  const scope = await loadScope(db, userId, now)
  if (!scope || !hasTargets(scope)) return { count: 0, latestAt: null }
  const from = since > scope.windowStart ? since : scope.windowStart
  const agg = await db.comment.aggregate({
    where: reactionsWhere({ ...scope, since: from }),
    _count: { _all: true },
    _max: { createdAt: true },
  })
  return { count: agg._count._all, latestAt: agg._max.createdAt }
}

/**
 * 알림 목록 — 최근 30일 반응을 새것부터 20개.
 * 🔴 하나씩 읽음 표시를 두지 않는다. 점은 숫자가 아니라 "새 것이 있다" 하나라서, 목록을 열면 다 본 것이다.
 */
export async function getReactionList(db: Db, userId: string, now: Date = new Date()): Promise<ReactionRow[]> {
  const scope = await loadScope(db, userId, now)
  if (!scope || !hasTargets(scope)) return []
  const rows = await db.comment.findMany({
    where: reactionsWhere({ ...scope, since: scope.windowStart }),
    select: {
      id: true,
      createdAt: true,
      guestNickname: true,
      author: { select: { nickname: true, name: true } },
      parent: { select: { authorId: true } },
      post: { select: { id: true, title: true, boardType: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: NOTIFICATION_LIST_MAX,
  })
  return rows.map((row) => ({
    id: row.id,
    // 내 글에 달린 내 댓글의 답글이면 둘 다 맞다 — 더 가까운 쪽(내 댓글에 답했다)으로 부른다
    kind: row.parent?.authorId === userId ? 'reply' : 'comment',
    authorName: commentAuthorName(row),
    postTitle: row.post.title,
    createdAt: row.createdAt,
    href: `${postHref(row.post)}#${commentAnchorId(row.id)}`,
  }))
}

/** 목록을 연 때를 기록한다 — 그 뒤로 점이 꺼진다. 본 때는 앞으로만 간다 */
export async function markNotificationsSeen(db: Pick<PrismaClient, 'user'>, userId: string, now: Date = new Date()): Promise<void> {
  await db.user.updateMany({
    where: { id: userId, OR: [{ notificationsSeenAt: null }, { notificationsSeenAt: { lt: now } }] },
    data: { notificationsSeenAt: now },
  })
}
