import Link from 'next/link'
import StatIcon from '@/components/icons/StatIcon'
import { displayPostViews } from '@/lib/display-counts'
import { formatRelativeTime } from '@/lib/date'
import { toPreview } from '@/lib/post-html'
import { displayName } from '@/lib/display-name'
import { TITLE_CARD } from '@/lib/typography'
import { postHref } from '@/lib/post-href'
import BoardBadge from '@/components/ui/board-badge'
import { SHOW_TAGS } from '@/lib/board-registry'
import type { BoardType } from '@prisma/client'

export type PostCardData = {
  id: string
  title: string
  boardType: BoardType
  content: string
  createdAt: Date
  viewCount: number
  author: { name: string | null; nickname: string | null }
  _count: { comments: number }
  /** 붙은 태그(최대 3 · 켜 둔 것만 — queries/posts POST_TAGS_SELECT) */
  tags?: ReadonlyArray<{ tag: { slug: string; label: string } }>
}

/**
 * @param showBoard 게시판 이름 배지를 붙인다 — 여러 게시판 글이 섞이는 목록(전체글 · 태그)에서만.
 *   게시판 목록은 상단 메뉴가 이미 어느 방인지 말해 붙이지 않는다.
 *   옛 글도 옛 게시판 이름("자유게시판" · "갱년기톡")을 그대로 단다 — 주소와 같은 말이라 숨기지 않는다.
 *
 * 🔴 태그는 카드 안에서 글자로만 보인다(`#육아 #남편`). 카드 전체가 글로 가는 링크라
 *    태그를 링크로 두면 링크 안에 링크가 생기고, 52px 누름 자리를 태그마다 주면 카드가 한 줄씩 늘어난다.
 *    태그 페이지로 가는 길은 글 상세의 태그 칩이 맡는다.
 */
export default function PostCard({ post, showBoard = false }: { post: PostCardData; showBoard?: boolean }) {
  const preview = toPreview(post.content)
  const commentCount = post._count.comments
  // 보이는 조회 — 실제 + 글의 나이 · 댓글 수에 맞춘 값(display-counts · 전환 스위치가 꺼져 있으면 실제 그대로)
  const views = displayPostViews(
    { id: post.id, createdAt: post.createdAt, commentCount, realViews: post.viewCount },
    new Date(),
  )

  return (
    /* 구분선은 목록이 `[&>li+li]` 로 긋는다. 이 <a> 는 <li> 의 유일한 자식이라
       `last:` 가 항상 참이 되어, 여기 두면 선이 한 줄도 그려지지 않는다.

       🔴 hover 는 면을 만들지 않는다 — 제목만 브랜드색으로 반응한다.

       가로 여백은 <main> 의 px-4 가 준다 — 여기서 또 주면 글자가 안쪽으로 밀린다. */
    <Link
      href={postHref(post)}
      data-post-exposure-id={post.id}
      className="group block py-3.5 no-underline"
    >
      <h2 className={`line-clamp-2 break-keep ${TITLE_CARD} text-content-primary transition-colors duration-150 group-hover:text-brand-strong group-active:text-brand-strong`}>
        {post.title}
      </h2>

      {/* 🔴 위계는 크기가 아니라 굵기와 색이 만든다 —
          제목(body/700 primary) · 미리보기(caption/400 secondary) · 메타(caption muted).
          제목을 본문 크기에 둔다: 목록은 훑는 화면이라 한 화면에 들어오는 줄 수가
          제목 한 급 키우는 것보다 낫다. 굵기와 색만으로도 제목이 먼저 잡힌다.
          답답함은 행을 줄여서가 아니라 덩어리를 갈라서 푼다 — 그래서 여백은 오히려 늘렸다. */}
      {preview ? (
        <p className="mt-2 line-clamp-2 break-keep text-xs text-content-secondary">
          {preview}
        </p>
      ) : null}

      {/* 메타는 한 줄이다 — 두 줄이면 행 안에 덩어리가 하나 더 생겨 오히려 빽빽해진다.
          작성자·시간을 한 span 으로 묶어, 줄이 바뀌어도 "누가"와 "언제"가 갈라지지 않게 한다.
          작성자에만 굵기를 줘 "누가 썼는지"가 통계 숫자보다 먼저 잡히게 한다. */}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-content-muted">
        {/* 배지는 메타 줄 맨 앞 — 홈 · 베스트 줄(PostListItem)과 같은 quiet 굵기라 제목보다 앞서지 않는다 */}
        {showBoard ? <BoardBadge boardType={post.boardType} quiet /> : null}
        <span className="flex items-center gap-1.5 font-medium">
          {displayName(post.author)}
          <span aria-hidden>·</span>
          {formatRelativeTime(post.createdAt)}
        </span>
        {/* 🔴 0 은 감춘다(창업자 11-24 · 빈 숫자가 죽은 게시판처럼 읽히지 않게). 홈 · /best 의 hideEmptyStats 와 같은 규칙이다.
              조회는 보이는 값(display-counts)이다 — 0 을 감추는 판정도 그 값으로 한다. */}
        {commentCount > 0 ? (
          <span className="flex items-center gap-1">
            <StatIcon name="comment" /> {commentCount}
          </span>
        ) : null}
        {views > 0 ? (
          <span className="flex items-center gap-1">
            <StatIcon name="eye" /> {views}
          </span>
        ) : null}
        {SHOW_TAGS && post.tags && post.tags.length > 0 ? (
          <span className="break-keep">{post.tags.map(({ tag }) => `#${tag.label}`).join(' ')}</span>
        ) : null}
      </div>
    </Link>
  )
}
