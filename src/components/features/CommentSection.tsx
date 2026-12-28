import type { ReactNode } from 'react'
import CommentForm from '@/components/features/CommentForm'
import GuestCommentForm from '@/components/features/GuestCommentForm'
import CommentThread from '@/components/features/CommentThread'
import ThreadNavProvider from '@/components/features/ThreadNavProvider'
import CommentComposeAnchor from '@/components/features/CommentComposeAnchor'
import ComposeModeProvider from '@/components/features/ComposeModeProvider'
import SortableCommentList, { CommentSortProvider, CommentSortTabs } from '@/components/features/SortableCommentList'
import { MetaLine } from '@/components/ui/meta-line'
import { QuietBox } from '@/components/ui/quiet-box'
import { SectionHeader } from '@/components/ui/section-header'
import { countLiveComments, type ThreadView } from '@/lib/comment-view'
import { displayCommentLikes } from '@/lib/display-counts'
import { GUEST_BADGE } from '@/lib/guest-comment-policy'
import {
  COMMENT_SORT_TABS_MIN,
  POPULAR_COMMENT_MIN_COMMENTS,
  POPULAR_COMMENT_MIN_LIKES,
  POPULAR_COMMENT_TAKE,
} from '@/lib/comment-policy'

export default function CommentSection({
  threads,
  boardSlug,
  postId,
  isLoggedIn,
  currentUserId,
  likedCommentIds,
  afterComments,
}: {
  /** 대화 스레드 — 원댓글 + 시간순 후속 답변(getPostDetail · comment-thread) */
  threads: ThreadView[]
  boardSlug: string
  postId: string
  isLoggedIn: boolean
  /** 비로그인이면 undefined */
  currentUserId?: string
  /** 이 사람이 공감한 댓글 id. 비로그인이면 비어 있다 */
  likedCommentIds: Set<string>
  /**
   * 공개 댓글·답글 목록 바로 뒤, 입력창 앞에 놓는 선택 슬롯. 감싸는 DOM 을 더하지 않는다.
   * 🔴 작성 모드 provider 안에 있다 — 넣은 쪽이 useComposeMode 를 읽을 수 있다. 없으면 아무것도 그리지 않는다.
   */
  afterComments?: ReactNode
}) {
  /* 답글도 사람이 남긴 말이라 함께 센다. 지운 댓글 · 차단한 회원의 댓글은 세지 않는다(예전과 같은 기준). */
  const totalCount = countLiveComments(threads)

  /* 정렬되는 것은 스레드(원댓글 단위)다 — 탭을 열지 말지는 살아 있는 원댓글 수로 정한다. */
  const liveRoots = threads.map((t) => t.root).filter((c) => c.state === 'live')
  const sortableCount = liveRoots.length

  /* 🔴 보이는 공감 — 여기서 한 번 계산한다. 공감순 정렬 · 「많이 공감한 댓글」 문턱과 순서 · 그 숫자 · 각 댓글의 공감 버튼이
        모두 이 값을 읽는다. 숫자와 순서가 어긋나면(보이는 5 가 보이는 0 아래) 그것이 먼저 가짜로 보인다.
        지운·차단 자리는 공감을 그리지 않으므로 0 이다. */
  const now = new Date()
  const shownLikes = new Map<string, number>()
  for (const thread of threads) {
    for (const c of [thread.root, ...thread.replies]) {
      if (c.state === 'live') shownLikes.set(c.id, displayCommentLikes(c.id, c.createdAt, c.likeCount, now))
    }
  }
  const shown = (id: string) => shownLikes.get(id) ?? 0

  /* 답글과 지운·차단 자리는 넣지 않는다 — 앞뒤 없는 대답과 본문 없는 자리는 보여줄 것이 없다. */
  const popular =
    totalCount >= POPULAR_COMMENT_MIN_COMMENTS
      ? [...liveRoots]
          .filter((c) => shown(c.id) >= POPULAR_COMMENT_MIN_LIKES)
          .sort((a, b) => shown(b.id) - shown(a.id))
          .slice(0, POPULAR_COMMENT_TAKE)
      : []

  return (
    <section className="mt-12">
      {/* 정렬 버튼(제목 줄)과 목록이 같은 선택을 본다 */}
      <CommentSortProvider>
        {/* 🔴 0 은 감춘다(창업자 11-24). 댓글 수는 실제 값이다.
              "많이 공감한 댓글" 은 보이는 공감(shownLikes) POPULAR_COMMENT_MIN_LIKES(3) 이상을 그 값의 순서로 고르고
              같은 값을 그린다 — 아래 목록의 공감 버튼 · 공감순과 같은 숫자다 */}
        <SectionHeader
          title="댓글"
          count={totalCount > 0 ? totalCount : undefined}
          action={sortableCount >= COMMENT_SORT_TABS_MIN ? <CommentSortTabs /> : undefined}
        />

        {/* 🔴 여기에는 공감 버튼을 두지 않는다. 같은 댓글의 버튼이 위아래로 둘이면
              한쪽만 눌린 채로 갈라져, 어느 숫자가 맞는지 알 수 없게 된다.
              이 칸은 "먼저 보여주는" 자리이고, 누르는 일은 아래 목록에서 한다. */}
        {popular.length > 0 ? (
          <QuietBox variant="flag" className="mt-3.5">
            <p className="text-meta font-bold text-brand-strong">많이 공감한 댓글</p>
            <ul className="m-0 mt-2 flex list-none flex-col gap-4 p-0">
              {popular.map((comment) => (
                <li key={comment.id}>
                  <MetaLine
                    lead
                    items={[
                      <span key="name" className="[overflow-wrap:anywhere]">{comment.name}</span>,
                      comment.isGuest ? GUEST_BADGE : null,
                      <span key="likes">공감 {shown(comment.id)}</span>,
                    ]}
                  />
                  {/* 전문은 아래 목록에 그대로 있다 — 여기서는 두 줄까지만 보여준다 */}
                  <p className="mt-1.5 line-clamp-2 break-keep leading-[1.7] text-content-primary [overflow-wrap:anywhere]">
                    {comment.content}
                  </p>
                </li>
              ))}
            </ul>
          </QuietBox>
        ) : null}

        {/* 답글 · 댓글 수정 · 하단 진입 바가 같은 열림 상태를 본다 — 작성 자리가 둘이 되지 않게. */}
        <ComposeModeProvider>
          <ThreadNavProvider>
            {threads.length === 0 ? (
              <QuietBox variant="empty" className="mt-3.5">
                <p className="font-bold text-content-primary">아직 댓글이 없어요</p>
                <p className="mt-2 break-keep text-sm leading-relaxed text-content-muted">
                  짧아도 괜찮습니다. 첫 마디를 남겨보세요.
                </p>
              </QuietBox>
            ) : (
              <SortableCommentList
                items={threads.map((thread) => ({
                  id: thread.root.id,
                  // 공감순은 원댓글의 보이는 공감으로 스레드째 옮긴다 — 답글만 따로 떠오르지 않는다
                  shownLikes: shown(thread.root.id),
                  node: (
                    <CommentThread
                      thread={thread}
                      boardSlug={boardSlug}
                      postId={postId}
                      currentUserId={currentUserId}
                      isLoggedIn={isLoggedIn}
                      likedCommentIds={likedCommentIds}
                      shownLikes={shownLikes}
                    />
                  ),
                }))}
              />
            )}

            {afterComments}

            {/* 입력은 만들지 않고 있는 것을 부른다 — 확인 절차·비밀번호·글자수는 각 폼의 규칙이다.
                  🔴 key 로 글마다 새로 만든다. 같은 경로 모양(/[boardSlug]/[postId])을 오갈 때
                     React 가 같은 자리로 보고 상태를 이어 주면, 앞 글에서 뜬 바가 다음 글
                     첫 화면에 그대로 남는다. */}
            <CommentComposeAnchor key={postId}>
              {isLoggedIn ? (
                <CommentForm postId={postId} boardSlug={boardSlug} />
              ) : (
                <GuestCommentForm postId={postId} boardSlug={boardSlug} />
              )}
            </CommentComposeAnchor>
          </ThreadNavProvider>
        </ComposeModeProvider>
      </CommentSortProvider>
    </section>
  )
}
