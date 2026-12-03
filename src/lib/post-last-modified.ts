/**
 * 글이 마지막으로 바뀐 때 — sitemap 의 lastmod · 상세의 dateModified · article:modified_time 이 같이 읽는다.
 *
 * = max(글 쓴 때, 마지막 공개 댓글 때). 대화가 이어지면 글이 새로워진 것이다.
 *
 * 🔴 `Post.updatedAt` 을 쓰지 않는다. 그 칸은 조회수 · 공감 수 · 가중치 쓰기에도 움직여
 *    (Prisma @updatedAt) 읽기만 한 글이 "방금 바뀐 글" 로 검색에 다시 제출된다 — 검색은 그런 lastmod 를 믿지 않게 된다.
 * 🔴 "공개 댓글" = 지우지 않은 댓글(`isDeleted: false`). 보는 사람의 차단과 무관한 값이다.
 */
export function postLastModified(createdAt: Date, lastPublicCommentAt: Date | null | undefined): Date {
  return lastPublicCommentAt && lastPublicCommentAt > createdAt ? lastPublicCommentAt : createdAt
}

/** 공개 댓글 — 마지막 공개 댓글 때를 셀 때의 조건 */
export const PUBLIC_COMMENT_WHERE = { isDeleted: false } as const
