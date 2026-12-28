import { Fragment } from 'react'
import { ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { SHOW_TAGS, getBoardByType } from '@/lib/board-registry'
import { formatRelativeTime } from '@/lib/date'
import { displayPostViews } from '@/lib/display-counts'
import { displayName } from '@/lib/display-name'
import { postHref } from '@/lib/post-href'
import { toPreview } from '@/lib/post-html'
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
 * 게시판 목록(게시판 · 전체글 · 태그)의 한 줄 — 제목 · 미리보기 한 줄 · 메타.
 *
 * @param showBoard 게시판 이름을 메타 맨 앞에 적는다 — 여러 게시판 글이 섞이는 목록(전체글 · 태그)에서만.
 *   게시판 목록은 상단 메뉴가 이미 어느 방인지 말해 적지 않는다.
 *   옛 글도 옛 게시판 이름("자유게시판" · "갱년기톡")을 그대로 단다 — 주소와 같은 말이라 숨기지 않는다.
 *
 * 🔴 태그는 글자로만 보인다(`#육아 #남편`). 줄 전체가 글로 가는 링크라 태그를 링크로 두면 링크 안에 링크가 생긴다.
 *    태그 페이지로 가는 길은 글 상세의 태그 칩이 맡는다.
 * 🔴 0 은 감춘다(창업자 11-24 · 빈 숫자가 죽은 게시판처럼 읽히지 않게).
 *    조회는 보이는 값(display-counts)이고 0 판정도 그 값으로 한다.
 */
export default function PostCard({ post, showBoard = false }: { post: PostCardData; showBoard?: boolean }) {
  const commentCount = post._count.comments
  const views = displayPostViews(
    { id: post.id, createdAt: post.createdAt, commentCount, realViews: post.viewCount },
    new Date(),
  )
  const tags = SHOW_TAGS ? (post.tags ?? []) : []

  return (
    <ListRow
      href={postHref(post)}
      data-post-exposure-id={post.id}
      titleAs="h2"
      title={post.title}
      excerpt={toPreview(post.content)}
      meta={
        <MetaLine
          items={[
            showBoard ? getBoardByType(post.boardType)?.label : null,
            displayName(post.author),
            formatRelativeTime(post.createdAt),
            commentCount > 0 ? `댓글 ${commentCount}` : null,
            views > 0 ? `조회 ${views}` : null,
            tags.length > 0
              ? tags.map(({ tag }, i) => (
                  <Fragment key={tag.slug}>
                    {i > 0 ? ' ' : null}
                    {/* `#` 과 낱말 사이에서 줄이 갈리지 않게 한다 */}
                    <span className="whitespace-nowrap">#{tag.label}</span>
                  </Fragment>
                ))
              : null,
          ]}
        />
      }
    />
  )
}
