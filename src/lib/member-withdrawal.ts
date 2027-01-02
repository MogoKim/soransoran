import 'server-only'
import { Prisma, type PrismaClient } from '@prisma/client'
import { syncBestEligibility } from '@/lib/best-ranking-db'
import { deleteMemberPhotos } from '@/lib/r2'

/**
 * 회원 탈퇴 — 🔴 **되돌릴 수 없다.** 이 저장소에서 회원 · 글 행을 실제로 지우는 경로는 이 파일 하나다.
 *
 *   withdrawMember          DB — 한 트랜잭션. 하나라도 실패하면 아무것도 지워지지 않는다
 *   cleanUpAfterWithdrawal  사진 폴더 · 카카오 연결 — 커밋 뒤. 실패해도 탈퇴는 끝난 것이다
 *
 * 🔴 회원 번호는 부르는 쪽이 **세션에서만** 얻는다(actions/withdrawal.ts). 화면이 보낸 값을 넘기지 않는다.
 * 🔴 이용 제한 · 가입 미완료를 보지 않는다 — 누구든 떠날 수는 있어야 한다(onboarding-guard.ts 와 같은 약속).
 * 🔴 표마다 무엇이 바뀌는지는 scripts/member-withdrawal-db-check.mts 의 표가 정본이다.
 *    회원 · 글 · 댓글을 가리키는 관계를 schema 에 더하면 그 표에도 줄을 더해야 검사가 통과한다.
 */

export type WithdrawalResult =
  | { ok: true; kakaoIds: string[] }
  | {
      ok: false
      /**
       * not-found  회원 행이 없다 — 이미 탈퇴했다
       * refused    이 화면에서 지울 수 없는 계정. 🔴 어떤 종류인지는 밖으로 내지 않는다
       * busy       다시 해도 계속 부딪혔다
       * failed     그 밖의 실패
       */
      reason: 'not-found' | 'refused' | 'busy' | 'failed'
    }

/** 운영자가 되살리거나 고쳐도 되는 댓글 — 탈퇴한 회원의 댓글(MEMBER · 작성자 없음)은 내용을 비웠으므로 빈 채로 둔다 */
export const RESTORABLE_COMMENT_WHERE = {
  NOT: { commentOrigin: 'MEMBER', authorId: null },
} satisfies Prisma.CommentWhereInput

/**
 * 회원이 고칠 수 있는 댓글 — 내가 쓴 것 · 지워지지 않은 것. 🔴 읽고 나서 막지 않고 **쓰는 조건**에 건다.
 * 읽은 뒤 저장하기 전에 탈퇴(또는 삭제)가 끝나면, 번호만으로 저장할 때 비운 댓글에 글자가 다시 들어간다.
 */
export const editableCommentWhere = (commentId: string, userId: string) =>
  ({ id: commentId, authorId: userId, isDeleted: false }) satisfies Prisma.CommentWhereInput

/** 부딪히면 처음부터 다시 — 모두 합쳐 이만큼 */
const MAX_ATTEMPTS = 3
const TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 }

class Stop extends Error {
  constructor(readonly reason: 'not-found' | 'refused') {
    super(reason)
  }
}
/** 읽은 공감과 지운 공감의 수가 다르다 — 다른 창이 그 사이 공감을 풀었다 */
class LikesMoved extends Error {}

/**
 * 처음부터 다시 하면 되는 실패인가 — 교착 · 직렬화 충돌 · 위의 공감 어긋남뿐이다.
 * 🔴 그 밖(제약 위반 · 시간 초과 · 끊김)은 다시 하지 않는다.
 */
function isRetryable(error: unknown): boolean {
  if (error instanceof LikesMoved) return true
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034'
  // 엔진이 코드를 못 붙인 교착(40P01) · 직렬화 실패(40001)
  return error instanceof Prisma.PrismaClientUnknownRequestError && /\b(40P01|40001)\b/.test(error.message)
}

/** 로그에는 종류만 — Prisma 문장에는 질의 값이 섞일 수 있다 */
function errorTag(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code
  return error instanceof Error ? error.name : 'unknown'
}

/**
 * @param checkAdmin 관리자 판정 — 늘 `checkAdminForUser`(admin.ts)를 넘긴다. 여기서 import 하지 않는 것은
 *   그 파일이 로그인 모듈을 끌고 와 DB 검사에서 불러올 수 없기 때문이다. 빠뜨리지 못하게 필수로 둔다.
 */
export async function withdrawMember(
  db: PrismaClient,
  userId: string,
  checkAdmin: (userId: string) => Promise<{ ok: boolean }>,
): Promise<WithdrawalResult> {
  if (!userId) return { ok: false, reason: 'not-found' }
  if ((await checkAdmin(userId)).ok) return { ok: false, reason: 'refused' }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const kakaoIds = await db.$transaction((tx) => eraseMember(tx, userId), TX_OPTIONS)
      return { ok: true, kakaoIds }
    } catch (error) {
      if (error instanceof Stop) return { ok: false, reason: error.reason }
      if (!isRetryable(error)) {
        console.error('[withdrawal] failed:', errorTag(error))
        return { ok: false, reason: 'failed' }
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt + Math.floor(Math.random() * 50)))
    }
  }
  console.error(`[withdrawal] ${MAX_ATTEMPTS}번 연속 부딪혔다`)
  return { ok: false, reason: 'busy' }
}

/** 🔴 순서를 바꾸지 않는다. 카카오 회원번호를 돌려준다(회원 행과 함께 사라지므로 여기서 읽는다) */
async function eraseMember(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const member = await tx.user.findUnique({
    where: { id: userId },
    select: {
      persona: { select: { id: true } },
      operatorWriter: { select: { id: true } },
      scheduledThreadsCreated: { take: 1, select: { id: true } },
    },
  })
  if (!member) throw new Stop('not-found')
  if (member.persona || member.operatorWriter || member.scheduledThreadsCreated.length > 0) throw new Stop('refused')

  /**
   * 1. 회원 행을 잠근다.
   * 🔴 유일 칸(email)의 값이 **실제로 바뀌어야** 이 회원을 가리키는 새 행(글 · 댓글 · 공감)이 기다린다.
   *    null 로 비우지 않는다 — 이메일이 원래 없던 회원은 값이 안 바뀌어 잠기지 않고,
   *    탈퇴하는 동안 쓴 댓글이 주인 없이 남는다(격리 DB 실측).
   */
  const locked = await tx.user.updateMany({ where: { id: userId }, data: { email: `withdrawn:${userId}` } })
  if (locked.count === 0) throw new Stop('not-found')

  const [accounts, likes, commentLikes, comments] = [
    await tx.account.findMany({ where: { userId, provider: 'kakao' }, select: { providerAccountId: true } }),
    await tx.like.findMany({ where: { userId }, select: { postId: true, post: { select: { authorId: true } } } }),
    await tx.commentLike.findMany({ where: { userId }, select: { commentId: true } }),
    await tx.comment.findMany({
      where: { authorId: userId, post: { authorId: { not: userId } } },
      distinct: ['postId'],
      select: { postId: true },
    }),
  ]

  // 2. 반응이 줄어드는 남의 글 — 8 에서 다시 센다
  const likedPostIds = likes.filter((l) => l.post.authorId !== userId).map((l) => l.postId)
  const recountPostIds = [...new Set([...likedPostIds, ...comments.map((c) => c.postId)])].sort()

  /**
   * 3. 공감을 거두고 그만큼 수를 뺀다 — likeCount 는 저절로 줄지 않는다.
   * 🔴 읽은 것을 모두 내가 지웠을 때만 뺀다. 다른 창이 그 사이 공감을 풀었으면 수는 이미 줄었다 —
   *    여기서 또 빼면 남의 공감까지 사라진다.
   */
  const removedLikes = await tx.like.deleteMany({ where: { userId } })
  const removedCommentLikes = await tx.commentLike.deleteMany({ where: { userId } })
  if (removedLikes.count !== likes.length || removedCommentLikes.count !== commentLikes.length) throw new LikesMoved()
  await tx.post.updateMany({
    where: { id: { in: likedPostIds }, likeCount: { gt: 0 } },
    data: { likeCount: { decrement: 1 } },
  })
  await tx.comment.updateMany({
    where: { id: { in: commentLikes.map((l) => l.commentId) }, likeCount: { gt: 0 } },
    data: { likeCount: { decrement: 1 } },
  })

  // 4. 내 댓글 — 글자와 이름을 비우고 자리만 남긴다. 행을 지우면 남의 답글이 엉뚱한 자리로 올라간다
  await tx.comment.updateMany({
    where: { authorId: userId },
    data: { content: '', isDeleted: true, authorId: null },
  })

  // 5. 내 글 — 홈 고정 · 숨김 기록은 Restrict 라 먼저 지운다. 글의 댓글 · 공감 · 스크랩 · 신고는 따라 지워진다
  await tx.homeExposureOverride.deleteMany({ where: { post: { authorId: userId } } })
  await tx.post.deleteMany({ where: { authorId: userId } })

  // 6. 내가 낸 신고(Restrict)
  await tx.report.deleteMany({ where: { reporterId: userId } })

  // 7. 회원 — 로그인 연결 · 동의 · 스크랩 · 차단 · 알림 구독은 따라 지워진다
  await tx.user.delete({ where: { id: userId }, select: { id: true } })

  // 8. 베스트 자격 — 글 번호 순으로 하나씩(잠금 순서 · best-ranking-db.ts)
  for (const postId of recountPostIds) await syncBestEligibility(tx, postId)

  return accounts.map((a) => a.providerAccountId)
}

// ─────────── 커밋 뒤 ───────────

const KAKAO_UNLINK_URL = 'https://kapi.kakao.com/v1/user/unlink'
const KAKAO_TIMEOUT_MS = 5_000
/** 사진 폴더 — 처음 한 번 + 다시 두 번 */
const PHOTO_ATTEMPTS = 3

/** 카카오 연결 끊기. 🔴 키 · 응답 본문을 오류에 담지 않는다 */
export async function unlinkKakao(
  kakaoId: string,
  adminKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!/^\d+$/.test(kakaoId)) throw new Error('카카오 회원번호 모양이 아니다')
  const response = await fetchFn(KAKAO_UNLINK_URL, {
    method: 'POST',
    headers: {
      Authorization: `KakaoAK ${adminKey}`,
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    },
    body: new URLSearchParams({ target_id_type: 'user_id', target_id: kakaoId }),
    cache: 'no-store',
    signal: AbortSignal.timeout(KAKAO_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

export type CleanupDeps = {
  deletePhotos?: (memberId: string) => Promise<number>
  fetchFn?: typeof fetch
  kakaoAdminKey?: string
}

/**
 * 커밋 뒤 정리 — 🔴 **던지지 않는다.** 여기서 무엇이 실패해도 탈퇴는 이미 끝났다.
 *
 * 🔴 사진을 끝내 못 지우면 회원 번호를 운영 로그에 남긴다. 회원 행이 사라진 뒤라
 *    이 줄이 없으면 어느 폴더를 지워야 하는지 다시 알 길이 없다.
 */
export async function cleanUpAfterWithdrawal(
  input: { memberId: string; kakaoIds: readonly string[] },
  deps: CleanupDeps = {},
): Promise<void> {
  const deletePhotos = deps.deletePhotos ?? deleteMemberPhotos
  const adminKey = (deps.kakaoAdminKey ?? process.env.KAKAO_ADMIN_KEY ?? '').trim()

  const photos = async () => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await deletePhotos(input.memberId)
        return
      } catch (error) {
        if (attempt < PHOTO_ATTEMPTS) continue
        console.error(
          `[withdrawal] PHOTO_CLEANUP_FAILED member=${input.memberId} — 사진 폴더를 손으로 지워야 한다:`,
          (error as Error).name,
        )
        return
      }
    }
  }
  const kakao = async () => {
    if (input.kakaoIds.length === 0) return
    if (!adminKey) {
      console.error('[withdrawal] KAKAO_ADMIN_KEY 가 없다 — 카카오 연결 끊기를 건너뛴다')
      return
    }
    for (const kakaoId of input.kakaoIds) {
      try {
        await unlinkKakao(kakaoId, adminKey, deps.fetchFn)
      } catch (error) {
        console.error('[withdrawal] 카카오 연결 끊기 실패:', (error as Error).message)
      }
    }
  }
  await Promise.all([photos(), kakao()])
}
