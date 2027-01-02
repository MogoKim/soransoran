'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/admin'
import { RESTORABLE_COMMENT_WHERE } from '@/lib/member-withdrawal'
import { getBoardByType, type BoardType } from '@/lib/board-registry'
import { communityPostHref } from '@/lib/admin-format'
import {
  COMMENT_TOO_LONG,
  COMMENT_TOO_SHORT,
  MAX_COMMENT_LENGTH,
  MIN_COMMENT_LENGTH,
} from '@/lib/comment-policy'
import { checkContent } from '@/lib/content-guard'
import { sanitizePostHtml, isHtmlContent } from '@/lib/post-html'
import { firstImageUrl } from '@/lib/post-media'
import { applyMemberBlock, syncBestEligibility } from '@/lib/best-ranking-db'
import { BOARD_MOVE_BLOCK_MESSAGE, isMovableBoard, type MovableBoard } from '@/lib/board-move'
import { movePostBoardTx } from '@/lib/board-move-tx'

/**
 * 어드민 1차 MVP — 운영 write 경로. 🔴 이 파일이 유일한 지점이다.
 *
 * 🔴 hard delete 를 하지 않는다.
 *    prisma.delete · deleteMany 를 쓰지 않는다. 되돌릴 수 없는 조치는
 *    어드민에 두지 않는다 — 지운 글은 신고 근거도 함께 사라진다.
 *    글은 status='HIDDEN', 댓글은 isDeleted=true 로 가린다.
 *
 * 🔴 PostStatus.DELETED 도 쓰지 않는다.
 *    HIDDEN 과 화면 효과는 같은데 이름이 삭제라 나중에 정리 배치의 대상이 된다.
 *
 * 🔴 노출 판정을 여기서 직접 하지 않는다.
 *    status·isDeleted 만 바꾸면 post-visibility.ts 의 3축 where 를 쓰는
 *    모든 화면(목록·상세·홈 인기글·내 활동·좋아요·조회수)이 함께 따라온다.
 *
 * 🔴 전 함수가 requireAdmin 을 먼저 통과한다. 통과 못 하면 한 줄도 쓰지 않는다.
 *
 * 🔴 고객 글 경로를 문자열로 짐작하지 않는다.
 *    실제 경로는 /community/{boardSlug}/{postId} 이고 boardSlug 는 board-registry 가 정한다.
 *    없는 경로를 revalidate 하면 아무 일도 일어나지 않는다 — 조용히 실패해서
 *    "숨겼는데 고객 화면에 그대로 있다" 로 나타난다.
 */

/**
 * 이 글이 바뀌면 다시 그려야 할 고객 화면들.
 *
 * 🔴 board.href 를 문자열로 적지 않는다. registry 가 유일한 출처다.
 * 🔴 홈(/)과 /best 도 함께 넣는다 — 글이 홈 인기글과 베스트 목록에도 나온다.
 */
function revalidatePostSurfaces(postId: string, boardType: BoardType): void {
  const href = communityPostHref(postId, boardType)
  if (href) revalidatePath(href)
  const board = getBoardByType(boardType)
  if (board) revalidatePath(board.href)
  revalidatePath('/')
  revalidatePath('/best')
}

export type AdminActionState = { error?: string; ok?: true }

const DENIED: AdminActionState = { error: '권한이 없습니다.' }

/** 글 제목·본문 수정 — 다른 필드는 건드리지 않는다 */
export async function updatePost(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED

  const id = String(formData.get('postId') ?? '')
  const title = String(formData.get('title') ?? '').trim()
  const raw = String(formData.get('content') ?? '').trim()

  if (!id) return { error: '글을 찾지 못했습니다.' }
  if (title === '') return { error: '제목을 적어 주세요.' }
  if (title.length > 200) return { error: '제목은 200자까지 쓸 수 있습니다.' }
  if (raw === '') return { error: '본문을 적어 주세요.' }

  /**
   * 🔴 운영자가 고친 본문도 sanitize 를 지난다.
   *    운영자를 의심해서가 아니라, 신고 글에서 본문을 통째로 복사해 붙이는 일이
   *    이 화면에서 실제로 일어나기 때문이다. 그때 딸려 온 태그를 그대로 저장하면
   *    고객 화면에서 그대로 살아난다.
   *
   * 🔴 평문으로 온 것은 평문으로 둔다 — 옛 글을 고칠 때 형식을 바꾸지 않는다.
   */
  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw

  const exists = await prisma.post.findUnique({
    where: { id },
    select: { id: true, boardType: true },
  })
  if (!exists) return { error: '글을 찾지 못했습니다.' }

  await prisma.post.update({
    where: { id },
    data: { title, content, thumbnailUrl: firstImageUrl(content) },
  })

  revalidatePath(`/admin/content/${id}`)
  revalidatePath('/admin/content')
  revalidatePostSurfaces(id, exists.boardType)
  return { ok: true }
}

/**
 * 글 공개/숨김 전환.
 * @param hidden true 면 HIDDEN, false 면 PUBLISHED.
 *   🔴 토글이 아니라 명시값을 받는다 — 두 사람이 동시에 누르면 의도와 반대가 된다.
 */
export async function setPostHidden(postId: string, hidden: boolean): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED
  if (!postId) return { error: '글을 찾지 못했습니다.' }

  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, boardType: true },
  })
  if (!post) return { error: '글을 찾지 못했습니다.' }
  // DELETED 는 이 화면이 만드는 상태가 아니다. 되돌리는 것도 여기서 하지 않는다.
  if (post.status === 'DELETED') return { error: '삭제 상태인 글은 여기서 바꾸지 않습니다.' }

  // /best — 상태를 바꾼 **뒤의** 공개 자격으로 판정한다. 둘이 한 트랜잭션이다.
  //    숨긴 글은 입성하지 않는다(이미 입성한 기록은 남고 목록·개수에서만 빠진다).
  //    되살린 글은 원래 입성 자리로 돌아오고, 기록이 없던 글이 그때 W ≥ 2 면 되살린 순간 입성한다.
  await prisma.$transaction(async (tx) => {
    await tx.post.update({
      where: { id: postId },
      data: { status: hidden ? 'HIDDEN' : 'PUBLISHED' },
      select: { id: true },
    })
    await syncBestEligibility(tx, postId)
  })

  revalidatePath(`/admin/content/${postId}`)
  revalidatePath('/admin/content')
  revalidatePath('/admin/reports')
  revalidatePath('/admin/home')
  revalidatePostSurfaces(postId, post.boardType)
  return { ok: true }
}

export type BoardMoveActionState =
  | { ok: true; from: MovableBoard; to: MovableBoard; href: string | null }
  | { ok?: undefined; error: string; code?: string }

/**
 * 게시판 변경 — 자유게시판 ↔ 갱년기톡. 본문 수정(updatePost)과 다른 action 이다.
 *
 * 🔴 판정 · 쓰기는 board-move-tx.ts 의 트랜잭션 하나다. 여기서는 권한 · 입력 모양 · revalidate 만 한다.
 *    화면이 막아도 서버가 다시 판정한다 — 자동 운영 글 · 가입인사 · 열린 Persona 후보 · 숨김 글.
 * 🔴 옛 두 게시판 사이로 옮긴 글의 옛 주소는 고객 상세가 지금 주소로 307(임시) 보낸다(post-href.ts resolvePostRoute).
 *    그래서 옛 게시판의 목록 · 상세와 새 게시판의 목록 · 상세를 함께 다시 그린다.
 */
export async function movePostBoard(postId: string, from: string, to: string): Promise<BoardMoveActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return { error: '권한이 없습니다.', code: 'DENIED' }
  if (!postId) return { error: '글을 찾지 못했습니다.' }
  // 목표는 여기서 먼저 거른다. 지금 게시판(from)은 트랜잭션이 실제 값과 대조한다(매거진이면 거기서 막힌다).
  if (typeof from !== 'string' || !isMovableBoard(to)) {
    return { error: BOARD_MOVE_BLOCK_MESSAGE.INVALID_TARGET, code: 'INVALID_TARGET' }
  }

  const res = await movePostBoardTx(prisma, { postId, from, to })
  if (!res.ok) return { error: res.message, code: res.code }

  revalidatePath(`/admin/content/${postId}`)
  revalidatePath('/admin/content')
  revalidatePath('/admin/home')
  // 옛 게시판 — 목록에서 빠지고 상세는 새 주소로 보낸다
  const oldHref = communityPostHref(postId, res.from)
  if (oldHref) revalidatePath(oldHref)
  const oldBoard = getBoardByType(res.from)
  if (oldBoard) revalidatePath(oldBoard.href)
  // 새 게시판 목록 · 상세 · 홈 · /best
  revalidatePostSurfaces(postId, res.to)
  return { ok: true, from: res.from, to: res.to, href: communityPostHref(postId, res.to) }
}

const COMMENT_WITHDRAWN: AdminActionState = { error: '탈퇴한 회원의 댓글은 되살릴 수 없습니다. 내용이 남아 있지 않습니다.' }

/**
 * 댓글 숨김/복구 — isDeleted 만 바꾼다 (행을 지우지 않는다)
 *
 * 🔴 탈퇴한 회원의 댓글(MEMBER · 작성자 없음)은 복구하지 않는다. 내용이 비어 있어 빈 댓글만 살아난다.
 *    읽고 나서 막지 않고 **쓰는 조건**에 건다 — 그 사이 탈퇴가 끝나도 되살아나지 않는다.
 */
export async function setCommentHidden(
  commentId: string,
  hidden: boolean,
): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED
  if (!commentId) return { error: '댓글을 찾지 못했습니다.' }

  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { postId: true, post: { select: { boardType: true } } },
  })
  if (!comment) return { error: '댓글을 찾지 못했습니다.' }

  // 숨김·복구 모두 실반응 수가 바뀐다. /best 자격(W · 최초 입성)을 같은 트랜잭션에서 다시 본다.
  const changed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.comment.updateMany({
      where: { id: commentId, ...(hidden ? {} : RESTORABLE_COMMENT_WHERE) },
      data: { isDeleted: hidden },
    })
    if (count > 0) await syncBestEligibility(tx, comment.postId)
    return count > 0
  })
  if (!changed) return hidden ? { error: '댓글을 찾지 못했습니다.' } : COMMENT_WITHDRAWN

  revalidatePath(`/admin/content/${comment.postId}`)
  revalidatePath('/admin/reports')
  // 댓글 수가 홈 인기글 점수에 들어간다 — 글 표면을 함께 다시 그린다.
  revalidatePostSurfaces(comment.postId, comment.post.boardType)
  return { ok: true }
}

/**
 * 댓글 본문 수정 — 운영자용.
 *
 * 🔴 고객용 updateComment 를 쓰지 않는다.
 *    그쪽은 "본인 댓글만" 이 성립 조건이라 authorId 를 세션과 대조하고 rate limit 을 건다.
 *    운영자는 남의 댓글을 고치는 사람이라 그 경로로는 통과할 수 없다.
 *
 * 🔴 바꾸는 것은 content 하나뿐이다.
 *    authorId · postId · createdAt · isDeleted · source · commentOrigin · personaId 는
 *    건드리지 않는다. 누가 언제 어느 레인에서 썼는지가 바뀌면 추적이 끊긴다.
 *
 * 🔴 숨김 댓글도 고칠 수 있다. 대신 숨김 상태는 그대로 둔다 —
 *    고치는 것과 다시 보이게 하는 것은 다른 판단이고, 묶으면 실수로 되살아난다.
 *
 * 🔴 길이·금지어는 고객과 같은 기준을 쓴다(comment-policy · content-guard).
 *    운영자가 고쳤다는 이유로 고객 화면에 다른 기준의 글이 남으면 안 된다.
 */
export async function updateCommentContent(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED

  const commentId = String(formData.get('commentId') ?? '')
  const content = String(formData.get('content') ?? '').trim()

  if (!commentId) return { error: '댓글을 찾지 못했습니다.' }
  if (content.length < MIN_COMMENT_LENGTH) return { error: COMMENT_TOO_SHORT }
  if (content.length > MAX_COMMENT_LENGTH) return { error: COMMENT_TOO_LONG }

  const guard = checkContent(content, { audience: 'official' })
  if (!guard.ok) return { error: guard.reason }

  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { id: true, postId: true, post: { select: { boardType: true } } },
  })
  if (!comment) return { error: '댓글을 찾지 못했습니다.' }

  // 탈퇴로 비운 댓글은 0건이다 — 열어 둔 화면의 옛 글자를 저장해도 떠난 회원의 글이 되살아나지 않는다
  const { count } = await prisma.comment.updateMany({ where: { id: commentId, ...RESTORABLE_COMMENT_WHERE }, data: { content } })
  if (count === 0) return { error: '댓글을 찾지 못했습니다.' }

  revalidatePath(`/admin/content/${comment.postId}`)
  revalidatePath('/admin/content')
  revalidatePath('/admin/reports')
  revalidatePostSurfaces(comment.postId, comment.post.boardType)
  return { ok: true }
}

/**
 * 회원 차단/해제.
 * 🔴 isAdmin 은 건드리지 않는다 — 권한 부여는 어드민 화면의 일이 아니다.
 * 🔴 관리자 계정은 차단하지 않는다. 자기 권한을 스스로 잠그는 사고를 막는다.
 */
export async function setMemberBlocked(
  userId: string,
  blocked: boolean,
): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED
  if (!userId) return { error: '회원을 찾지 못했습니다.' }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isAdmin: true },
  })
  if (!user) return { error: '회원을 찾지 못했습니다.' }
  if (user.isAdmin && blocked) return { error: '관리자는 차단할 수 없습니다.' }

  /**
   * 차단 여부는 /best 실회원 판정의 입력이다(best-ranking-db.ts BEST_REAL_MEMBER_WHERE).
   * 🔴 차단·해제와 그 회원이 반응한 글들의 자격 재판정(W · 최초 입성)이 한 트랜잭션이다 —
   *    어느 하나만 남지 않는다. 기존 입성 기록은 지우지 않는다.
   * 🔴 영향 글이 많으면 길어진다. 기본 5초 대신 넉넉히 준다(글당 수 ms · 실측은 PR 본문).
   */
  await prisma.$transaction((tx) => applyMemberBlock(tx, userId, blocked), {
    maxWait: 10_000,
    timeout: 60_000,
  })

  revalidatePath(`/admin/members/${userId}`)
  revalidatePath('/admin/members')
  return { ok: true }
}

/**
 * 신고 상태 변경.
 * 🔴 처리 사유를 남기지 않는다 — Report 에 사유 컬럼이 없다.
 *    1차에서 스키마를 바꾸지 않기로 했다. 사유가 필요해지면 컬럼을 먼저 만든다.
 * 🔴 status 를 바꿔도 대상 글·댓글은 그대로다. 가리는 것은 별도 버튼이다 —
 *    "확인함" 과 "가림" 은 다른 판단이고, 하나로 묶으면 되돌릴 수 없다.
 */
export async function setReportStatus(
  reportId: string,
  status: 'PENDING' | 'REVIEWED' | 'RESOLVED',
): Promise<AdminActionState> {
  const { ok } = await requireAdmin()
  if (!ok) return DENIED
  if (!reportId) return { error: '신고를 찾지 못했습니다.' }

  const report = await prisma.report.findUnique({ where: { id: reportId }, select: { id: true } })
  if (!report) return { error: '신고를 찾지 못했습니다.' }

  await prisma.report.update({
    where: { id: reportId },
    // PENDING 으로 되돌리면 검토 시각도 지운다 — 남아 있으면 "언제 봤나" 가 거짓이 된다.
    data: { status, reviewedAt: status === 'PENDING' ? null : new Date() },
  })

  revalidatePath('/admin/reports')
  revalidatePath('/admin')
  return { ok: true }
}
