import Link from 'next/link'
import PostListItem, { type PostListItemData } from '@/components/features/PostListItem'
import PostExposureList from '@/components/features/PostExposureList'
import NextReadTrack from '@/components/features/NextReadTrack'
import { TOUCH_MIN } from '@/lib/spacing'

/** 이어읽기에 최대 몇 건을 보여줄지. 더 길면 댓글에서 시선이 멀어진다. */
const TAKE = 3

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
  posts: PostListItemData[]
  currentPostId: string
  hub?: NextToReadHub
}) {
  const next = posts.filter((p) => p.id !== currentPostId).slice(0, TAKE)
  // 보여줄 글이 없으면 빈 제목만 남는다. 아예 렌더하지 않는다.
  if (next.length === 0) return null

  // 흰 카드 위에 올려 본문과 갈라 보이게 한다. hover 는 면을 쓰지 않는다. 가로 여백은 행이 자기 px-4 로 가진다.
  const list = (
    <PostExposureList as="ol" surface="NEXT_TO_READ" className="m-0 mt-2 flex list-none flex-col overflow-hidden rounded-2xl border border-subtle bg-surface-card p-0 [&>li+li]:border-t [&>li+li]:border-subtle">
      {next.map((post, index) => (
        <li key={post.id}>
          {/* 🔴 0 은 감춘다(창업자 11-24) — 홈 · /best 와 같은 hideEmptyStats */}
          {hub ? (
            <NextReadTrack hub={hub.tagSlug} kind="sibling">
              <PostListItem post={post} rank={index + 1} hideEmptyStats />
            </NextReadTrack>
          ) : (
            <PostListItem post={post} rank={index + 1} hideEmptyStats />
          )}
        </li>
      ))}
    </PostExposureList>
  )

  return (
    <section className="mt-10 border-t border-subtle pt-6">
      <h2 className="text-lg font-bold text-content-primary">{hub ? '같은 고민 이야기' : '이어서 읽어보세요'}</h2>
      {list}

      {hub ? (
        <>
          <NextReadTrack hub={hub.tagSlug} kind="hub" className="mt-2">
            <Link href={hub.href} className={`inline-flex ${TOUCH_MIN} items-center break-keep text-link underline underline-offset-2`}>
              이 주제 전체 보기 → {hub.title}
            </Link>
          </NextReadTrack>
          {hub.magazine ? (
            <NextReadTrack hub={hub.tagSlug} kind="magazine" className="flex flex-wrap items-center gap-x-2">
              <span className="text-meta text-content-muted">읽어 보면 좋은 글</span>
              <Link href={hub.magazine.href} className={`inline-flex ${TOUCH_MIN} items-center break-keep text-link underline underline-offset-2`}>
                {hub.magazine.title}
              </Link>
            </NextReadTrack>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
