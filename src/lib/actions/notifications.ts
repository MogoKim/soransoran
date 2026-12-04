'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { auth } from '@/lib/auth'
import { markNotificationsSeen } from '@/lib/queries/notifications'

/**
 * 알림 목록을 열었다 — 「본 때」를 지금으로.
 *
 * 🔴 목록 화면(GET)이 그리면서 쓰지 않는다. 미리 불러오기 · 새로고침이 사람이 보지 않은 채
 *    점을 끄게 된다. 화면이 뜬 뒤 브라우저가 이 동작을 부른다.
 * 🔴 revalidatePath 는 브라우저가 들고 있는 다른 화면의 머리줄(점이 켜진 채 저장된 것)까지 버리게 한다 —
 *    빼면 목록을 본 뒤 뒤로 가기에서 점이 다시 보인다.
 */
export async function markNotificationsSeenAction(): Promise<void> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return
  await markNotificationsSeen(prisma, userId)
  revalidatePath('/my/notifications')
}
