import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getMyProfile } from '@/lib/queries/my'
import { loginHref } from '@/lib/callback-url'
import { displayName } from '@/lib/display-name'
import PageShell from '@/components/layouts/PageShell'
import SignOutButton from '@/components/features/SignOutButton'
import MarketingConsentRow from '@/components/features/my/MarketingConsentRow'
import PushNotifyRow from '@/components/features/my/PushNotifyRow'
import { pushPublicKey } from '@/lib/push'
import { requireMyUserId } from '@/components/features/my/shell'
import { List } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { NavRow } from '@/components/ui/nav-row'
import { SectionHeader } from '@/components/ui/section-header'

export const dynamic = 'force-dynamic'

/** 내 계정 화면은 검색 결과에 있을 이유가 없다 */
export const metadata: Metadata = {
  title: '내 정보',
  robots: { index: false, follow: false },
}

const MY_PATH = '/my'

/**
 * 🔴 허브는 메뉴판이다. 폼도 목록도 긴 안내문도 여기서 펼치지 않는다.
 *    한 화면에 다 펼치면 "내 계정" 이 아니라 관리 화면이 된다 —
 *    무엇을 하러 왔든 스크롤부터 해야 한다. 고를 것만 세우고 안은 각자 화면에 둔다.
 */
const MENU = [
  { href: '/my/nickname', label: '닉네임 변경' },
  { href: '/my/posts', label: '내가 쓴 글' },
  { href: '/my/comments', label: '내가 쓴 댓글' },
  { href: '/my/scraps', label: '스크랩한 글' },
  { href: '/my/blocks', label: '안 보기로 한 회원' },
] as const

const GUIDE = [
  { href: '/contact', label: '문의하기' },
  { href: '/faq', label: '자주 묻는 질문' },
  { href: '/rules', label: '커뮤니티 규칙' },
  { href: '/terms', label: '이용약관' },
  { href: '/privacy', label: '개인정보처리방침' },
  { href: '/my/withdrawal', label: '탈퇴 안내' },
] as const

function joinedOn(date: Date): string {
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 가입`
}

/** 메뉴 줄 묶음 — 선은 줄이 스스로 긋는다 */
function Menu({ items }: { items: ReadonlyArray<{ href: string; label: string }> }) {
  return (
    <ul className="m-0 list-none p-0">
      {items.map((item) => (
        <li key={item.href}>
          <NavRow {...item} />
        </li>
      ))}
    </ul>
  )
}

export default async function MyPage() {
  const userId = await requireMyUserId(MY_PATH)
  const profile = await getMyProfile(userId)
  if (!profile) redirect(loginHref(MY_PATH))
  // 웹 푸시 구성(VAPID env 둘)이 없으면 null — 「댓글 알림 받기」 줄을 그리지 않는다
  const pushKey = pushPublicKey()

  return (
    <PageShell>
      {/* 🔴 여기만 `pt-6` 이고 형제 화면은 `pt-3` 인 것은 의도다. 대칭으로 맞추지 않는다.
             여기는 자기 자신이라 `<BackToMy />`(52px)가 없다 — `pt-6` 은 그 빈자리를 부분적으로 메우는 값이고,
             `pt-3` 으로 줄이면 이름의 자리가 형제 화면 제목과 더 벌어진다. 상세는 정본 §13-3. */}
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-6">
        {/* 🔴 이름이 이 화면의 주인공이다. 섹션 제목보다 크게 둔다 —
              같은 크기면 "소란맘" 과 "내가 쓴 글" 이 구별되지 않는다. */}
        <h1 className="text-xl font-bold text-content-primary">{displayName(profile)}</h1>
        <MetaLine items={[joinedOn(profile.createdAt), '카카오 로그인']} className="mt-1" />

        {/* 🔴 두 묶음의 이름 방식이 다른 것은 의도다 — 위는 `aria-label` 로만, 아래는 보이는 제목으로 준다.
              위 묶음은 이름(h1) 바로 아래라 무엇인지 자명하고, 제목을 하나 더 세우면 첫 화면의 메뉴가 그만큼 밀린다.
              아래 묶음만 성격이 달라 가르는 제목이 필요하다. 정본 §12-13 참조. */}
        <section className="mt-6" aria-label="내 활동">
          <Menu items={MENU} />
          <List>
            {/* 개인정보처리방침이 「끄는 곳 = 마이 페이지」 라고 적는 자리다. 이 줄을 옮기면 방침 문장도 같이 고친다 */}
            <MarketingConsentRow initialOn={profile.marketingConsentAt !== null} />
            {pushKey ? <PushNotifyRow publicKey={pushKey} /> : null}
          </List>
        </section>

        <section className="mt-12" aria-labelledby="my-guide">
          <SectionHeader title="안내" id="my-guide" className="mb-1.5" />
          <Menu items={GUIDE} />
        </section>

        <div className="mt-6">
          <SignOutButton />
        </div>
      </main>
    </PageShell>
  )
}
