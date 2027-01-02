'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { checkAdminForUser } from '@/lib/admin'
import { auth, signOut } from '@/lib/auth'
import { cleanUpAfterWithdrawal, withdrawMember } from '@/lib/member-withdrawal'
import { prisma } from '@/lib/prisma'

export type WithdrawalState = { error?: string }

const MESSAGE = {
  // 🔴 어떤 계정이라 안 되는지 말하지 않는다 — 거절된 사람에게는 이 한 문장뿐이다
  refused: '이 계정은 여기서 탈퇴할 수 없어요. 문의로 알려 주세요.',
  busy: '지금은 처리하지 못했어요. 지워진 것은 없으니 잠시 뒤 다시 눌러 주세요.',
  failed: '지금은 처리하지 못했어요. 지워진 것은 없으니 잠시 뒤 다시 눌러 주세요.',
} as const

/**
 * 본인 탈퇴.
 *
 * 🔴 회원 번호는 세션에서만 얻는다. 폼에서 읽는 것은 확인란 하나뿐이다.
 * 🔴 이 파일에서 다른 함수를 내보내지 않는다 — 'use server' 파일의 export 는 전부 밖에서 부를 수 있는 주소가 된다.
 */
export async function withdraw(_prev: WithdrawalState, formData: FormData): Promise<WithdrawalState> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return { error: '로그인이 필요합니다.' }
  if (formData.get('confirm') !== 'on') return { error: '지워지는 것을 확인하고 표시해 주세요.' }

  const result = await withdrawMember(prisma, userId, checkAdminForUser)
  // 회원 행이 이미 없으면(두 번 누름 · 다른 기기에서 먼저) 끝난 것이다 — 이 기기의 로그인만 지운다
  if (!result.ok && result.reason !== 'not-found') return { error: MESSAGE[result.reason] }

  if (result.ok) {
    // 아래 정리가 도중에 끊겨도(함수 시간 제한) 어느 사진 폴더가 남았는지 알 수 있게 먼저 적는다
    console.info(`[withdrawal] committed member=${userId}`)
    await cleanUpAfterWithdrawal({ memberId: userId, kakaoIds: result.kakaoIds })
    // 지운 글이 있던 곳과, 내 댓글 · 공감이 빠진 남의 글
    revalidatePath('/')
    revalidatePath('/best')
    revalidatePath('/community/all')
    revalidatePath('/community/[boardSlug]', 'page')
    revalidatePath('/community/[boardSlug]/[postId]', 'page')
    revalidatePath('/post/[postId]', 'page')
  }

  try {
    await signOut({ redirect: false })
  } catch (error) {
    // 쿠키를 못 지워도 탈퇴는 끝났다 — 다음 화면이 남은 로그인을 알아보고 로그아웃을 안내한다
    console.error('[withdrawal] sign-out failed:', (error as Error).name)
  }
  redirect('/my/withdrawal?done=1')
}
