import type { PostListItemData } from '@/components/features/PostListItem'
import PostExposureList from '@/components/features/PostExposureList'
import NextReadTrack from '@/components/features/NextReadTrack'
import { ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { NavRow } from '@/components/ui/nav-row'
import { QuietBox } from '@/components/ui/quiet-box'
import { SectionHeader } from '@/components/ui/section-header'
import { TextLink } from '@/components/ui/text-link'
import { getBoardByType } from '@/lib/board-registry'
import { formatRelativeTime } from '@/lib/date'
import { postHref } from '@/lib/post-href'

/** 이어읽기에 최대 몇 건을 보여줄지. 더 길면 댓글에서 시선이 멀어진다. */
const TAKE = 3

/** 조회는 보이는 값이다 — 화면(PostDetailScreen)이 display-counts 로 계산해 넘긴다 */
export type NextToReadPost = PostListItemData & { shownViews: number }

export type NextToReadHub = {
  /** 계측에 싣는 허브 이름(태그 slug) */
  tagSlug: string
  title: string
  href: string
  magazine?: { title: string; href: string }
}

/**
 * 상세 하단 이어읽기 — 글 하나를 읽고 끝나지 않게 다음 이야기로 잇는다.
 *
 * 🔴 pool 은 discovery 표면이다.
 *    허브 형제(getHubSiblings)든 최신 글(getRecentDiscoveryPosts)이든 DISCOVERY_ELIGIBLE_WHERE 를 쓴다 —
 *    게시판 목록과 달리 Micro Seed · 승격 차단 글은 여기 올라오지 않는다.
 *
 * 🔴 현재 글 제외는 여기서도 한다.
 *    최신 글 쿼리는 홈과 같이 쓰므로 제외 인자를 더하지 않고 넉넉히 받아 걸러낸다.
 *
 * 🔴 허브 = 같은 태그다. 「같은 고민 이야기」는 그 사실만 말한다 — 글이 허브 태그를 달고 있고,
 *    같은 태그의 다른 글을 잇는다. 허브가 아니거나 형제가 0편이면 최신 글을 「이어서 읽어보세요」로 잇는다.
 */
export default function NextToRead({
  posts,
  currentPostId,
  hub,
}: {
  posts: NextToReadPost[]
  currentPostId: string
  hub?: NextToReadHub
}) {
  const next = posts.filter((p) => p.id !== currentPostId).slice(0, TAKE)
  // 보여줄 글이 없으면 빈 제목만 남는다. 아예 렌더하지 않는다.
  if (next.length === 0) return null

  const list = (
    <PostExposureList as="list" surface="NEXT_TO_READ" className="mt-1">
      {next.map((post) => {
        const board = getBoardByType(post.boardType)
        if (!board) return null
        const comments = post._count.comments
        return (
          <ListRow
            key={post.id}
            href={postHref(post)}
            data-post-exposure-id={post.id}
            data-surface="card"
            title={post.title}
            meta={
              /* 🔴 0 은 감춘다(창업자 11-24) — 홈 · /best 와 같다 */
              <MetaLine
                items={[
                  board.label,
                  comments > 0 ? `댓글 ${comments}` : null,
                  post.shownViews > 0 ? `조회 ${post.shownViews}` : null,
                  formatRelativeTime(post.createdAt),
                ]}
              />
            }
          />
        )
      })}
    </PostExposureList>
  )

  return (
    <section className="mt-12">
      <SectionHeader title={hub ? '같은 고민 이야기' : '이어서 읽어보세요'} />
      {hub ? (
        <>
          {/* 목록을 한 번 감싼다 — 링크를 누른 것만 세므로 줄마다 감싼 것과 같은 수가 나온다 */}
          <NextReadTrack hub={hub.tagSlug} kind="sibling">
            {list}
          </NextReadTrack>
          <NextReadTrack hub={hub.tagSlug} kind="hub">
            <NavRow variant="twoLine" href={hub.href} label="이 주제 전체 보기" sub={hub.title} />
          </NextReadTrack>
          {hub.magazine ? (
            <NextReadTrack hub={hub.tagSlug} kind="magazine" className="mt-3.5">
              <QuietBox variant="media">
                <div className="min-w-0">
                  <p className="text-meta text-content-muted">읽어 보면 좋은 글</p>
                  <TextLink variant="standalone" href={hub.magazine.href}>
                    <span className="break-keep">{hub.magazine.title}</span>
                  </TextLink>
                </div>
              </QuietBox>
            </NextReadTrack>
          ) : null}
        </>
      ) : (
        list
      )}
    </section>
  )
}
