import 'server-only'

import { cache } from 'react'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

/**
 * 요청 하나 안에서 세션 판정을 한 번만 한다.
 * 정책: 회원가입 전환 영역 정본(docs/operations/MEMBER-CONVERSION-CANON.md) §8-11 (D1).
 *
 * 🔴 같은 화면 렌더 안의 HeaderAuth · 콘텐츠 상세 · 가입 제안 판정이 이 함수 하나를 본다.
 *    따로 auth() 를 부르면 같은 쿠키를 요청마다 여러 번 해독한다.
 * 🔴 React cache 는 서버 컴포넌트 렌더 범위에서만 공유된다. server action 과 route handler 는
 *    지금처럼 auth() 를 직접 부른다 — 그 경로의 인증 동작은 이 파일이 바꾸지 않는다.
 * 🔴 세션은 JWT 라 이 판정에 DB 조회가 없다. 그래서 탈퇴한 회원의 **다른 기기**에는 로그인이 남아 보인다 —
 *    행까지 봐야 하는 자리는 아래 getRequestMember 를 쓴다. 모든 화면에 조회를 더하지 않는다.
 */
export const getRequestSession = cache(() => auth())

/** 로그인은 남아 있는데 회원 행이 없을 때 보내는 곳 — 탈퇴 화면이 그 상태를 알아보고 로그아웃을 안내한다 */
export const MEMBER_GONE_PATH = '/my/withdrawal'

export type RequestMember = { state: 'signed-out' } | { state: 'gone' } | { state: 'member'; userId: string }

/**
 * **로그인만** 보는 관문 — 회원 행이 있는지는 확인하되 이용 제한 · 가입 미완료는 통과시킨다.
 * 🔴 탈퇴 화면 전용이다. 쓰기 경로는 지금처럼 requireOnboarded 를 지난다(onboarding-guard.ts).
 */
export const getRequestMember = cache(async (): Promise<RequestMember> => {
  const userId = (await getRequestSession())?.user?.id
  if (!userId) return { state: 'signed-out' }
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
  return row ? { state: 'member', userId } : { state: 'gone' }
})
