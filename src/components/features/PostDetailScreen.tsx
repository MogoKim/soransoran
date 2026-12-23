import { TOUCH_MIN } from '@/lib/spacing'
import Link from 'next/link'
import PageShell from '@/components/layouts/PageShell'
import CommentSection from '@/components/features/CommentSection'
import DeleteButton from '@/components/features/DeleteButton'
import NextToRead, { type NextToReadHub } from '@/components/features/NextToRead'
import { getPostLikeState } from '@/lib/queries/post-like'
import { getPostScrapState } from '@/lib/queries/post-scrap'
import { getLikedCommentIds } from '@/lib/queries/comment-like'
import PostActionBar from '@/components/features/PostActionBar'
import PostViewBeacon from '@/components/features/PostViewBeacon'
import SignupFunnelBoundary from '@/components/features/signup-funnel/SignupFunnelBoundary'
import SignupFunnelCommentsEnd from '@/components/features/signup-funnel/SignupFunnelCommentsEnd'
import SignupFunnelMarker from '@/components/features/signup-funnel/SignupFunnelMarker'
import SignupReturnHandler from '@/components/features/signup-funnel/SignupReturnHandler'
import WriteCta from '@/components/features/WriteCta'
import TrustStrip from '@/components/features/TrustStrip'
import { getRequestSession } from '@/lib/request-session'
import { isSignupFunnelTracking } from '@/lib/signup-funnel-tracking'
import { SIGNUP_RETURN_ANCHORS } from '@/lib/signup-return'
import { MENU_BOARDS, SHOW_TAGS, type BoardMeta } from '@/lib/board-registry'
import { formatRelativeTime } from '@/lib/date'
import { getBlockedUserIds, getRecentDiscoveryPosts, type getPostDetail } from '@/lib/queries/posts'
import { getHubSiblings } from '@/lib/queries/tags'
import { prisma } from '@/lib/prisma'
import { hubOfTags, magazineLinkLabel } from '@/content/hubs'
import { getMagazineArticleBySlug } from '@/lib/magazine'
import { displayName } from '@/lib/display-name'
import PostBody from '@/components/features/PostBody'
import { SCROLL_START_MARK } from '@/lib/comment-compose-bar'
import { postEditHref, postHref } from '@/lib/post-href'
import { countLiveComments } from '@/lib/comment-view'
import { displayPostCounts } from '@/lib/display-counts'
import { tagHref } from '@/lib/list-query'

export type PostDetail = NonNullable<Awaited<ReturnType<typeof getPostDetail>>>

/**
 * 이어읽기 — 글이 허브 태그를 달고 있으면 같은 허브의 형제, 아니면(또는 형제 0편) 최신 글.
 * 🔴 태그를 끈 판(SHOW_TAGS)이면 허브도 없다 — 허브 페이지가 404 라 「이 주제 전체 보기」가 죽은 링크가 된다.
 * 🔴 최신 글 쪽은 현재 글이 섞여 있을 수 있어 넉넉히(6) 받아 NextToRead 가 걸러낸다.
 */
async function loadNextToRead(post: PostDetail['post']): Promise<{ posts: Awaited<ReturnType<typeof getRecentDiscoveryPosts>>; hub?: NextToReadHub }> {
  const hub = SHOW_TAGS ? hubOfTags(post.tags.map(({ tag }) => tag.slug)) : null
  if (hub) {
    const siblings = await getHubSiblings(prisma, { currentPostId: post.id, tagSlugs: [hub.tagSlug], blockedIds: await getBlockedUserIds() })
    if (siblings.length > 0) {
      // 대표 매거진은 공개 글일 때만 — 예약 · 내린 글을 가리키면 누른 사람이 404 를 본다
      const magazine = hub.magazineSlug ? getMagazineArticleBySlug(hub.magazineSlug) : undefined
      return {
        posts: siblings,
        hub: {
          tagSlug: hub.tagSlug,
          title: hub.title,
          href: tagHref(hub.tagSlug),
          // 커뮤니티 화면 글자 — 제목에 나이가 있으면 중립 글자(magazineLinkLabel)
          ...(magazine ? { magazine: { title: magazineLinkLabel(magazine.title), href: `/magazine/${magazine.slug}` } } : {}),
        },
      }
    }
  }
  return { posts: await getRecentDiscoveryPosts(6) }
}

/**
 * 상단 메뉴에서 켤 방 — 글이 사는 게시판. 그 게시판이 메뉴에 없으면(전환 뒤 옛 게시판 글) 모아보기(전체글)를 켠다.
 * 🔴 `/post/글번호` 는 주소에 게시판이 없어 메뉴가 스스로 알 수 없다 — 그래서 화면이 넘긴다.
 */
function menuHrefFor(board: BoardMeta): string | undefined {
  if (MENU_BOARDS.some((b) => b.href === board.href)) return board.href
  return MENU_BOARDS.find((b) => b.type === 'ALL')?.href
}

/**
 * 커뮤니티 글 상세 화면 — `/community/[boardSlug]/[postId]`(옛 글) · `/post/[postId]`(새 글) 두 라우트가 같이 그린다.
 *
 * 🔴 라우트는 어떤 글을 그릴지(주소 규칙 · resolvePostRoute)만 정하고 화면은 여기 하나다.
 *    두 라우트에 화면을 따로 두면 한쪽만 고친 날부터 같은 글이 주소에 따라 다르게 보인다.
 * 🔴 board 는 글이 지금 사는 게시판이다(들어온 주소의 게시판이 아니다).
 * 🔴 참여 동선(검색 성장 설계 §5) — 첫 줄 신뢰 띠(TrustStrip · 공개 글 수만) → 본문 → 댓글 → 바로 아래 작성 칸
 *    (비회원은 남긴 뒤 「답이 오면 알려드릴까요?」) → 같은 고민 이야기(NextToRead · 허브 + 형제 3).
 */
export default async function PostDetailScreen({ detail, board }: { detail: PostDetail; board: BoardMeta }) {
  const { post, threads } = detail
  const session = await getRequestSession()
  // 회원가입 전환 — 수집 gate 가 열리고 로그인되지 않은 방문일 때만 tracker 와 감지 지점을 그린다.
  const tracking = await isSignupFunnelTracking()
  // 공감 상태는 getPostDetail 을 넓히지 않고 따로 읽는다 — 그 select 는 목록과 함께 쓴다.
  const [nextToRead, likeState, isScrapped, likedCommentIds] = await Promise.all([
    loadNextToRead(post),
    getPostLikeState(post.id, session?.user?.id),
    getPostScrapState(post.id, session?.user?.id),
    // 댓글 수와 무관하게 한 번만 묻는다. 비로그인이면 DB 를 두드리지 않는다.
    // 답글 id 도 함께 넘긴다 — 답글에도 공감 버튼이 있다. 지운·차단 자리에는 공감이 없다.
    getLikedCommentIds(
      threads.flatMap((t) => [t.root, ...t.replies]).filter((c) => c.state === 'live').map((c) => c.id),
      session?.user?.id,
    ),
  ])
  // 보이는 조회 · 공감 — 실제 + 글의 나이 · 공개 댓글 수에 맞춘 값(display-counts · 스위치 꺼짐이면 실제 그대로).
  // 공감 버튼에는 더한 몫만 넘긴다 — 누른 뒤 서버가 돌려주는 실제 값 위에 같은 몫을 얹어야 숫자가 튀지 않는다.
  const shown = displayPostCounts(
    {
      id: post.id,
      createdAt: post.createdAt,
      commentCount: countLiveComments(threads),
      realViews: post.viewCount,
      realLikes: likeState.likeCount,
    },
    new Date(),
  )

  return (
    <PageShell menuActiveHref={menuHrefFor(board)}>
      {/* 화면이 실제로 열린 뒤에만 조회를 알린다. 아무것도 그리지 않는다. */}
      <PostViewBeacon postId={post.id} />
      {/* 가입 제안 인증 왕복에서 돌아온 순간만 일한다. gate · 로그인과 무관하게 늘 있다. 아무것도 그리지 않는다. */}
      <SignupReturnHandler contentType="community" />

      <SignupFunnelBoundary active={tracking} contentType="community">
        <main className="mx-auto max-w-3xl px-4 pb-16">
          {/* 🔴 글 맨 위를 가리키는 표시. 하단 댓글 바가 "여기서 얼마나 내려왔는지" 를 잰다.
                높이 0 이라 화면에는 아무것도 더하지 않는다. 지우면 짧은 글에서 바가
                첫 화면부터 뜬다(comment-compose-bar 의 SCROLL_START_GAP_PX 주석). */}
          <div {...{ [SCROLL_START_MARK]: '' }} aria-hidden />

          {/* 돌아가는 길과 신뢰 띠가 한 줄을 나눈다 — 좁은 화면 · 큰 글자에서는 띠가 아랫줄로 내려간다 */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 py-2">
            <nav>
              <Link
                href={board.href}
                className={`inline-flex ${TOUCH_MIN} items-center text-sm text-link`}
              >
                ← {board.label}
              </Link>
            </nav>
            <TrustStrip />
          </div>

          {/* 🔴 본문도 흰 면 위에 올린다.
              바탕이 중립 회색이 된 뒤, 상세만 바탕 위에 글자를 직접 두면
              서비스에서 가장 오래 읽는 화면이 유일하게 "종이 없는 화면" 이 된다.
              목록·매거진 카드와 같은 면을 써서 읽는 자리를 분명히 한다. */}
          <article className="rounded-2xl border border-subtle bg-surface-card px-4 py-5 sm:px-6 sm:py-6">
            <h1 className="text-2xl font-bold leading-snug text-content-primary">{post.title}</h1>

            <p className="mt-3 flex flex-wrap items-center gap-x-2 text-meta text-content-muted">
              <span className="font-bold text-brand-strong">{displayName(post.author)}</span>
              <span aria-hidden>·</span>
              {/* 기계가 읽는 날짜 — 화면 글자는 "3시간 전" 이어도 dateTime 은 정확한 시각이다 */}
              <time dateTime={post.createdAt.toISOString()}>{formatRelativeTime(post.createdAt)}</time>
              {/* 🔴 조회 0 은 감춘다(창업자 11-24) — 보이는 값으로 판정한다. 구분점도 같이 빠진다 */}
              {shown.views > 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span>조회 {shown.views}</span>
                </>
              ) : null}
            </p>
            {/* 🔴 sanitize 는 PostBody 안에서 한다 — 이 화면이 잊을 수 있는 일이 아니게. */}
            <PostBody content={post.content} className="mt-5" />
            {/* 태그 — 누르면 그 태그의 글 모음(/tag/slug). 52px 누름 자리 안에 작은 알약을 그린다.
                본문 아래 · 수정 줄 위: 다 읽은 사람이 "이런 이야기 더" 로 넘어가는 자리다. */}
            {SHOW_TAGS && post.tags.length > 0 ? (
              <ul aria-label="태그" className="mt-4 flex list-none flex-wrap gap-x-1.5 p-0">
                {post.tags.map(({ tag }) => (
                  <li key={tag.slug}>
                    <Link href={tagHref(tag.slug)} className={`inline-flex ${TOUCH_MIN} items-center no-underline`}>
                      <span className="whitespace-nowrap rounded-full border border-interactive px-3 py-1 text-sm text-content-secondary">
                        #{tag.label}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {session?.user?.id === post.author.id ? (
              <div className="mt-6 flex items-center gap-3 border-t border-subtle pt-3">
                {/* 🔴 코랄 fill 을 쓰지 않는다. 여기는 글을 읽는 화면이고
                      수정·삭제는 필요할 때만 찾는 손잡이다. 삭제와 같은 무게로 둔다. */}
                <Link
                  href={postEditHref(post)}
                  className={`inline-flex ${TOUCH_MIN} items-center px-3 text-sm text-content-muted underline`}
                >
                  수정
                </Link>
                <DeleteButton boardSlug={board.slug} postId={post.id} />
              </div>
            ) : null}
          </article>
          {/* 회원가입 전환 — 본문 끝 감지 지점. 높이 0 이라 화면에 아무것도 더하지 않는다. */}
          {tracking ? <SignupFunnelMarker kind="body-end" /> : null}

          {/* 🔴 행동 줄은 본문 밖에 둔다. 카드 안에 넣으면 글의 일부로 읽힌다 —
                여기는 다 읽은 뒤 무엇을 할지 고르는 자리다.
                신고는 여기 더보기 안으로 옮겼다. 글마다 신고 버튼이 상시 떠 있을 자리가 아니다. */}
          <PostActionBar
            postId={post.id}
            title={post.title}
            currentPath={postHref(post)}
            isLoggedIn={Boolean(session?.user)}
            likeCount={likeState.likeCount}
            addedLikes={shown.likes - likeState.likeCount}
            isLiked={likeState.isLiked}
            isScrapped={isScrapped}
          />

          {/* 가입 제안 복귀 위치(댓글 영역) — 로그인한 사람에게도 늘 있다. 높이 0 · 고정 헤더 아래로 멈춘다. */}
          <div id={SIGNUP_RETURN_ANCHORS.community} aria-hidden className="scroll-mt-40" />
          <CommentSection
            threads={threads}
            boardSlug={board.slug}
            postId={post.id}
            isLoggedIn={Boolean(session?.user)}
            currentUserId={session?.user?.id}
            likedCommentIds={likedCommentIds}
            afterComments={tracking ? <SignupFunnelCommentsEnd /> : undefined}
          />

          <NextToRead posts={nextToRead.posts} currentPostId={post.id} hub={nextToRead.hub} />

          <WriteCta boardSlug={board.slug} />
        </main>
      </SignupFunnelBoundary>
    </PageShell>
  )
}
