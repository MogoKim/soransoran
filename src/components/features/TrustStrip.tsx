import { getCommunityStoryCount } from '@/lib/queries/story-count'
import { cn } from '@/lib/utils'

/** 이 자리가 무엇인지 말하는 한 줄 — 숫자 앞 문장 */
const TRUST_STRIP_LEAD = '서로 묻고 답하는 곳'

/**
 * 신뢰 띠 — 검색으로 글 하나에 처음 닿은 사람에게 「여기가 어떤 곳인지」를 한 줄로 말한다.
 *
 * 🔴 숫자는 공개 글 수 하나다(getCommunityStoryCount). 접속자 · 실시간 · 조회 · 공감 · 「N명」은 쓰지 않는다 —
 *    셀 수 있고 누구나 목록에서 확인할 수 있는 사실만 말한다.
 * 🔴 커뮤니티 화면이라 나이를 쓰지 않는다. 나이는 매거진 · 소개(/about) 안에서만.
 * 🔴 0편이면 숫자를 감춘다(0 은 감춘다 · 창업자 11-24) — 문장만 남는다.
 */
export default async function TrustStrip({ className }: { className?: string }) {
  const count = await getCommunityStoryCount()
  return (
    <p className={cn('m-0 break-keep text-meta text-content-muted', className)}>
      {TRUST_STRIP_LEAD}
      {count > 0 ? (
        <>
          {' '}
          <span aria-hidden>·</span> 이야기 {count.toLocaleString('ko-KR')}편
        </>
      ) : null}
    </p>
  )
}
