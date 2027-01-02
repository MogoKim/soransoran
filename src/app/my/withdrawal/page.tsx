import type { Metadata } from 'next'
import { Button } from '@/components/ui/button'
import { SectionHeader } from '@/components/ui/section-header'
import { TextLink } from '@/components/ui/text-link'
import PageShell from '@/components/layouts/PageShell'
import SignOutButton from '@/components/features/SignOutButton'
import WithdrawalForm from '@/components/features/my/WithdrawalForm'
import { BackToMy } from '@/components/features/my/shell'
import { loginHref } from '@/lib/callback-url'
import { MEMBER_GONE_PATH, getRequestMember } from '@/lib/request-session'

export const dynamic = 'force-dynamic'
/** 탈퇴 액션이 이 화면에서 불린다 — 글이 많은 회원은 지우고 다시 세는 데 시간이 걸린다 */
export const maxDuration = 60

export const metadata: Metadata = {
  title: '탈퇴하기',
  robots: { index: false, follow: false },
}

/**
 * 탈퇴 — 로그인하지 않아도 열린다. 무엇이 지워지는지는 누구나 먼저 읽을 수 있어야 한다.
 *
 * 🔴 `/my` 의 다른 화면과 관문이 다르다. 이용 제한된 회원과 가입을 마치지 않은 회원도 떠날 수 있어야 해서
 *    requireMyUserId 를 쓰지 않는다.
 */
export default async function WithdrawalPage({ searchParams }: { searchParams: { done?: string } }) {
  const member = await getRequestMember()

  return (
    <PageShell>
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-3">
        {member.state === 'member' ? <BackToMy /> : null}
        {member.state === 'gone' ? <Gone /> : member.state === 'signed-out' && searchParams.done ? <Done /> : (
          <>
            <h1 className="mt-2 text-xl font-bold text-content-primary">탈퇴하기</h1>
            <WhatGoes />
            {member.state === 'member' ? (
              <WithdrawalForm />
            ) : (
              <>
                <p className="mt-6 leading-relaxed text-content-primary">로그인하시면 이 화면에서 바로 탈퇴하실 수 있어요.</p>
                <Button variant="primary" href={loginHref(MEMBER_GONE_PATH)} className="mt-3">
                  로그인하기
                </Button>
              </>
            )}
            <p className="mt-6 text-sm leading-relaxed text-content-secondary">
              잘 안 되시면 <TextLink href="/contact">문의하기</TextLink>로 알려 주세요.
            </p>
          </>
        )}
      </main>
    </PageShell>
  )
}

function WhatGoes() {
  return (
    <>
      <p className="mt-4 leading-relaxed text-content-primary">
        탈퇴하시면 아래 내용이 바로 지워지고, 다시 되돌릴 수 없어요.
      </p>
      <section className="mt-12">
        <SectionHeader title="지워지는 것" />
        <ul className="mt-3.5 flex list-disc flex-col gap-2 pl-5 leading-relaxed text-content-primary">
          <li>내가 쓴 글과 올린 사진, 그 글에 달린 댓글</li>
          <li>내가 쓴 댓글의 내용과 이름</li>
          <li>공감 · 스크랩 · 신고 · 알림 설정</li>
          <li>닉네임 · 이메일 · 전화번호 같은 회원 정보와 카카오 연결</li>
        </ul>
      </section>
      <section className="mt-12">
        <SectionHeader title="알아 두세요" />
        <ul className="mt-3.5 flex list-disc flex-col gap-2 pl-5 leading-relaxed text-content-primary">
          <li>내 댓글에 다른 분의 답글이 있으면 「삭제된 댓글」이라는 자리만 남아요.</li>
          <li>이미 사진을 본 기기나 인터넷 중간 저장소에는 사진이 한동안 남아 있을 수 있어요.</li>
          <li>다시 가입하셔도 지운 글과 댓글은 돌아오지 않아요.</li>
        </ul>
      </section>
    </>
  )
}

function Done() {
  return (
    <>
      <h1 className="mt-2 text-xl font-bold text-content-primary">탈퇴가 끝났어요</h1>
      <p className="mt-4 leading-relaxed text-content-primary">글과 댓글, 회원 정보를 지웠어요. 그동안 함께해 주셔서 고맙습니다.</p>
      <Button variant="quiet" href="/" className="mt-6">
        홈으로 가기
      </Button>
    </>
  )
}

/** 다른 기기에서 이미 탈퇴했는데 이 기기에 로그인이 남은 상태 */
function Gone() {
  return (
    <>
      <h1 className="mt-2 text-xl font-bold text-content-primary">회원 정보를 찾을 수 없어요</h1>
      <p className="mt-4 leading-relaxed text-content-primary">
        이미 탈퇴하신 계정의 로그인이 이 기기에 남아 있어요. 로그아웃하신 뒤 다시 시작해 주세요.
      </p>
      <div className="mt-6">
        <SignOutButton />
      </div>
    </>
  )
}
