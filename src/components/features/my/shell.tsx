import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { loginHref, onboardingHref } from '@/lib/callback-url'
import { MEMBER_NOT_FOUND, requireOnboarded } from '@/lib/onboarding-guard'
import { MEMBER_GONE_PATH } from '@/lib/request-session'
import { Chevron } from '@/components/ui/chevron'
import { NavRow } from '@/components/ui/nav-row'
import { QuietBox } from '@/components/ui/quiet-box'
import { TextLink } from '@/components/ui/text-link'

/**
 * 마이페이지 다섯 화면이 함께 쓰는 조각.
 *
 * 🔴 게이트를 화면마다 다시 적지 않는다. 네 줄짜리라도 다섯 곳에 흩어지면
 *    한 곳을 고칠 때 나머지를 잊는다 — 로그인 화면이 그렇게 어긋난다.
 */

/** 로그인·온보딩을 통과한 회원의 id. 아니면 이 자리에서 보낸다 */
export async function requireMyUserId(returnTo: string): Promise<string> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) redirect(loginHref(returnTo))

  const blocked = await requireOnboarded(userId)
  if (blocked?.needsOnboarding) redirect(onboardingHref(returnTo))
  // 회원 행이 없으면 세션만 남은 상태다(다른 기기에서 탈퇴). 까닭을 말하고 로그아웃을 안내하는 곳으로 보낸다
  if (blocked?.error === MEMBER_NOT_FOUND) redirect(MEMBER_GONE_PATH)
  if (blocked) redirect(loginHref(returnTo))

  return userId
}

/** 하위 화면의 되돌아가는 줄 */
export function BackToMy() {
  return (
    <nav aria-label="이동">
      <NavRow variant="back" href="/my" label="내 정보" />
    </nav>
  )
}

/**
 * 빈 목록 안내 — 문구 한 줄과 갈 곳 하나.
 *
 * 🔴 **면은 주되 크게 키우지 않는다.** 면이 없으면 "빈 방" 이 아니라 "덜 그려진 화면" 으로 읽히고,
 *    게시판의 빈 상태(`QuietBox empty`)를 그대로 쓰면 내 목록 화면에서 과하다.
 *
 * 🔴 **핵심은 면이 아니라 갈 곳이다.** 여기서 막히면 다음 행동까지 세 번 이동해야 한다
 *    (my/* 에는 글쓰기 FAB 도 없다). 그래서 갈 곳이 본체다 — 다만 채운 버튼이 아니라 링크다.
 */
export function EmptyNotice({ text, cta, href }: { text: string; cta: string; href: string }) {
  return (
    <QuietBox variant="notice" className="mt-3.5">
      <p className="m-0">{text}</p>
      <TextLink variant="standalone" href={href} className="-mb-2.5">
        {cta} <Chevron />
      </TextLink>
    </QuietBox>
  )
}
