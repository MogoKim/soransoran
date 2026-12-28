import { List, ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { SectionHeader } from '@/components/ui/section-header'
import type { NewcomerGreeting } from '@/lib/queries/greeting'

/**
 * 홈 "최근 새로 온 이웃".
 *
 * 첫 인사 글은 자유게시판 목록에도 홈 인기글에도 나오지 않는다. 그렇다고
 * 아무 데도 보이지 않으면 인사를 남긴 사람만 남고 받아 줄 사람이 없다.
 * 이 자리가 그 하나뿐인 창구다.
 *
 * 🔴 data-nosnippet 을 단다.
 *    인사 글 상세는 noindex 지만 홈은 색인 대상이다. 그대로 두면 새로 온
 *    회원의 이름과 인사말이 검색 결과 발췌로 나갈 수 있다 — 인사는
 *    이 안에서 주고받자고 쓴 글이지 검색에 걸리라고 쓴 글이 아니다.
 *
 * 🔴 SEO 유입 장치로 다루지 않는다. 홈에는 최근 몇 사람만 걸고, 나머지는 「더보기」(/neighbors · noindex)가 받는다.
 *
 * 🔴 0 건이면 부르는 쪽이 렌더하지 않는다.
 *    빈 목록에 머리글만 남으면 "아무도 안 왔다" 를 크게 적어 두는 화면이 된다.
 */
export default function NewcomerGreetings({
  greetings,
  moreHref,
}: {
  greetings: NewcomerGreeting[]
  /** 더 본 곳 — 갈 곳이 없으면 그리지 않는다 */
  moreHref?: string
}) {
  return (
    <section className="mt-12 px-5" aria-label="최근 새로 온 이웃" data-nosnippet>
      <SectionHeader title="최근 새로 온 이웃" more={moreHref ? { href: moreHref, label: '더보기' } : undefined} />
      <GreetingList greetings={greetings} />
    </section>
  )
}

/**
 * 인사 줄 목록 — 홈 「최근 새로 온 이웃」과 /neighbors 가 같이 그린다.
 *
 * 인사말이 먼저, 누가 남겼는지가 그 아래다. 인사말은 두 줄까지만 보이고 나머지는 눌러서 본다 —
 * 200자까지 쓸 수 있어 전부 실으면 한 사람이 목록을 차지한다.
 */
export function GreetingList({ greetings }: { greetings: NewcomerGreeting[] }) {
  return (
    <List>
      {greetings.map((g) => {
        const from = `${g.name}님이 인사를 남겼어요`
        return (
          <ListRow
            key={g.id}
            href={g.href}
            title={g.content || from}
            meta={g.content ? <MetaLine items={[from]} /> : undefined}
          />
        )
      })}
    </List>
  )
}
