'use server'

import { prisma } from '@/lib/prisma'
import { auth } from '@/lib/auth'
import { getBoardByType } from '@/lib/board-registry'
import { COMMENT_NOT_FOUND } from '@/lib/comment-policy'
import { requireOnboarded } from '@/lib/onboarding-guard'
import { POST_NOT_FOUND } from '@/lib/post-policy'
import { COMMUNITY_VISIBLE_WHERE } from '@/lib/post-visibility'
import { checkActionRateLimit, retryMessage } from '@/lib/rate-limit'

/** 안 보기 · 되돌리기: 사용자당 1분에 30건. 스크랩과 같은 한도다 — 누르고 되돌리는 결이 같다 */
const BLOCK_LIMIT = 30
const BLOCK_WINDOW_MS = 60 * 1000

const LOGIN_REQUIRED = '로그인이 필요합니다.'
const BLOCK_SELF = '내가 쓴 글과 댓글은 안 보기로 할 수 없어요.'
const BLOCK_FAILED = '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.'

export type BlockActionState = {
  error?: string
  done?: true
  /** 글에서 눌렀을 때 갈 목록 — 보던 글은 이제 이 사람에게 404 다. 이동은 화면이 한다(actions/delete.ts 와 같은 이유) */
  redirectTo?: string
  needsOnboarding?: true
}

/** 로그인 · 가입 완료 · 이용 제한 · 횟수 — 통과하면 회원 id */
async function requireMember(): Promise<{ userId: string } | { state: BlockActionState }> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return { state: { error: LOGIN_REQUIRED } }

  const stopped = await requireOnboarded(userId)
  if (stopped) return { state: stopped }

  const limited = checkActionRateLimit('member-block', userId, BLOCK_LIMIT, BLOCK_WINDOW_MS)
  if (!limited.ok) return { state: { error: retryMessage(limited.retryAfterSec) } }
  return { userId }
}

/**
 * 이 회원 글 안 보기 — 누른 글(postId) 또는 댓글(commentId)의 작성자를 막는다.
 *
 * 🔴 회원 번호를 받지 않는다. 글 · 댓글 번호로 서버가 작성자를 찾는다 —
 *    화면에 남의 회원 번호를 내보낼 일이 없고, 아무 번호나 넣어 볼 길도 없다.
 * 🔴 지금 보이는 글 · 댓글만 받는다. 없는 것과 내려간 것은 같은 문장이다.
 * 🔴 작성자가 어떤 계정이든 처리와 문구가 같다. 비회원 댓글만 작성자가 없어 여기서 끝난다(화면에도 항목이 없다).
 * 🔴 `createMany + skipDuplicates`(ON CONFLICT DO NOTHING) — 동시에 두 번 눌러도 한 줄이고 둘 다 성공이다.
 */
export async function blockMember(_prev: BlockActionState, formData: FormData): Promise<BlockActionState> {
  const member = await requireMember()
  if ('state' in member) return member.state
  const { userId } = member

  const postId = String(formData.get('postId') ?? '')
  const commentId = String(formData.get('commentId') ?? '')

  let authorId: string | null
  let redirectTo: string | undefined
  if (commentId) {
    const comment = await prisma.comment.findFirst({
      where: { id: commentId, isDeleted: false, post: { ...COMMUNITY_VISIBLE_WHERE } },
      select: { authorId: true },
    })
    authorId = comment?.authorId ?? null
  } else {
    const post = postId
      ? await prisma.post.findFirst({
          where: { id: postId, ...COMMUNITY_VISIBLE_WHERE },
          select: { authorId: true, boardType: true },
        })
      : null
    authorId = post?.authorId ?? null
    redirectTo = post ? (getBoardByType(post.boardType)?.href ?? '/') : undefined
  }
  if (!authorId) return { error: commentId ? COMMENT_NOT_FOUND : POST_NOT_FOUND }
  if (authorId === userId) return { error: BLOCK_SELF }

  try {
    await prisma.userBlock.createMany({
      data: [{ blockerId: userId, blockedUserId: authorId }],
      skipDuplicates: true,
    })
  } catch (error) {
    // 🔴 어느 계정인지 남기지 않는다.
    console.error('[blocks] block failed:', (error as Error).name)
    return { error: BLOCK_FAILED }
  }
  return { done: true, ...(redirectTo ? { redirectTo } : {}) }
}

/**
 * 다시 보기 — 내 목록(/my/blocks)의 줄 번호로 푼다.
 * 🔴 `blockerId` 를 함께 건다. 남의 줄 번호를 보내도 아무것도 지워지지 않는다.
 * 🔴 이미 풀린 줄도 성공이다 — 두 번 눌러도 결과가 같다.
 */
export async function unblockMember(blockId: string): Promise<BlockActionState> {
  const member = await requireMember()
  if ('state' in member) return member.state

  try {
    await prisma.userBlock.deleteMany({ where: { id: String(blockId), blockerId: member.userId } })
  } catch (error) {
    console.error('[blocks] unblock failed:', (error as Error).name)
    return { error: BLOCK_FAILED }
  }
  return { done: true }
}
