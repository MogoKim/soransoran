import PageShell from '@/components/layouts/PageShell'
import AdSlot from '@/components/ads/AdSlot'
import PostListItem from '@/components/features/PostListItem'
import PostExposureList from '@/components/features/PostExposureList'
import MagazineCard from '@/components/features/MagazineCard'
import HomeHero from '@/components/features/HomeHero'
import HomeJoinCta from '@/components/features/HomeJoinCta'
import FirstGreetingWidget from '@/components/features/greeting/first-greeting-widget'
import NewcomerGreetings from '@/components/features/greeting/newcomer-greetings'
import { List } from '@/components/ui/list'
import { SectionHeader } from '@/components/ui/section-header'
import { auth } from '@/lib/auth'
import { HOME_NEWCOMERS } from '@/lib/board-registry'
import { getBlockedUserIds, getHomePopularViews } from '@/lib/queries/posts'
import { getRecentGreetings, shouldShowFirstGreeting } from '@/lib/queries/greeting'
import { HOME_MAGAZINE_COUNT } from '@/lib/home-exposure'
import { getAllMagazineArticles } from '@/lib/magazine'
import type { MagazineArticle } from '@/content/magazine/types'

export const dynamic = 'force-dynamic'

/**
 * 홈에 실을 글을 고른다 — 그림 있는 글이 먼저, 모자라면 최신 순으로 채운다.
 *
 * 🔴 목록(/magazine)의 최신순은 건드리지 않는다. 여기서만 앞뒤를 바꾼다.
 *    홈은 지나가는 사람을 붙드는 자리라 그림이 한 장도 없으면 지나쳐 버린다.
 *    목록은 찾아 들어온 사람이 보는 곳이라 최신순이 맞다.
 *
 * 두 갈래로 나눠 이어 붙인다. 한 배열을 정렬로 뒤집으면 그림 없는 글끼리의
 * 최신 순서가 정렬 안정성에 기대게 된다.
 */
function pickForHome(articles: MagazineArticle[], count: number): MagazineArticle[] {
  const withImage = articles.filter((a) => a.heroImage)
  const withoutImage = articles.filter((a) => !a.heroImage)
  return [...withImage, ...withoutImage].slice(0, count)
}

/**
 * 홈 — 첫 화면에서 "여기 사람이 있다"가 보여야 한다.
 * 브랜드 문구는 짧게 두고 실제 글을 위로 올린다.
 *
 * 🔴 접속자 수 / 실시간 배지 / 게시글 수를 넣지 않는다.
 *
 * 커뮤니티 글이 위, 매거진이 아래다. 참여가 먼저이고 읽을거리가 그다음이다.
 *
 * 구역은 여백과 구역 제목이 가르고, 줄 사이는 선 하나가 가른다. 순번 · 배지 · 색 아이콘을 두지 않는다.
 */
export default async function HomePage() {
  const { mobile: posts } = await getHomePopularViews()
  // 카드는 비로그인에게만 나간다. JWT 전략이라 auth() 는 쿠키 디코드뿐이다.
  const session = await auth()
  // 막 온 사람에게만 첫 인사를 권한다. 판정은 queries/greeting 이 한다.
  const showFirstGreeting = await shouldShowFirstGreeting(session?.user?.id)
  // 인사는 목록에도 인기글에도 안 나온다. 홈이 첫 창구이고 나머지는 「더보기」(/neighbors · 켬만)가 받는다.
  const greetings = await getRecentGreetings(HOME_NEWCOMERS.take, await getBlockedUserIds())
  const articles = pickForHome(getAllMagazineArticles(), HOME_MAGAZINE_COUNT)

  return (
    <PageShell showWriteFab>
      <main className="mx-auto max-w-3xl pb-16">
        <HomeHero />

        {showFirstGreeting ? <FirstGreetingWidget /> : null}

        {posts.length > 0 ? (
          <section className="mt-6 px-5">
            <SectionHeader title="지금 뜨는 이야기" more={{ href: '/best', label: '더보기' }} />
            <PostExposureList surface="HOME">
              {posts.map((post) => (
                <PostListItem key={post.id} post={post} />
              ))}
            </PostExposureList>
          </section>
        ) : null}

        {greetings.length > 0 ? <NewcomerGreetings greetings={greetings} moreHref={HOME_NEWCOMERS.moreHref ?? undefined} /> : null}

        {articles.length > 0 ? (
          <section className="mt-12 px-5">
            <SectionHeader title="읽어볼 이야기" more={{ href: '/magazine', label: '더보기' }} />
            <List>
              {articles.map((article) => (
                <MagazineCard key={article.slug} article={article} brief />
              ))}
            </List>
          </section>
        ) : null}

        <HomeJoinCta isLoggedIn={Boolean(session?.user)} />

        {/* S-MON 홈 최하단 광고 슬롯 — 기본 OFF. 켬 조건은 src/lib/ads/gate.ts 하나가 정한다. */}
        <AdSlot slot="home-bottom" />
      </main>
    </PageShell>
  )
}
