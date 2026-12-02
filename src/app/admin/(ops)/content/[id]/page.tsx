import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/admin'
import { boardLabel, communityPostHref, formatKst } from '@/lib/admin-format'
import { REPORT_REASONS } from '@/lib/report-reasons'
import { GUEST_BADGE } from '@/lib/guest-comment-policy'
import AdminActionButton from '@/components/admin/AdminActionButton'
import AdminPostEditForm from '@/components/admin/AdminPostEditForm'
import AdminCommentEditForm from '@/components/admin/AdminCommentEditForm'
import AdminBoardMovePanel from '@/components/admin/AdminBoardMovePanel'
import { readBoardMoveFacts } from '@/lib/board-move-tx'
import { judgeBoardMoveSource } from '@/lib/board-move'
import {
  AdminPageHeader,
  AdminSection,
  AdminBadge,
  AdminEmptyState,
  AdminQuote,
  AdminActionGroup,
  AdminStatusBadge,
} from '@/components/admin/AdminUi'
import { setPostHidden, setCommentHidden } from '@/lib/actions/admin'
import PostBody from '@/components/features/PostBody'
import { displayPostCounts } from '@/lib/display-counts'

/**
 * 게시글 상세 · 수정.
 *
 * 🔴 삭제 버튼을 두지 않는다. 가리기만 한다 —
 *    지우면 신고 근거도 함께 사라져 왜 조치했는지 설명할 수 없다.
 * 🔴 고객 화면 링크를 문자열로 적지 않는다.
 *    실제 경로는 /community/{boardSlug}/{postId} 이고 boardSlug 는 board-registry 가 정한다.
 *    매거진은 하위가 Post.id 가 아니라 파일 slug 라 링크를 만들 수 없다 —
 *    만들 수 없으면 걸지 않는다. 404 로 가는 링크는 없느니만 못하다.
 *
 * 🔴 숨김은 status 만 바꾼다. 그러면 목록·상세·홈 인기글이 함께 따라온다
 *    (post-visibility.ts 3축이 유일한 판정 지점이다).
 *
 * 🔴 화면 순서는 판단 순서다 — 무슨 글인가(머리) → 왜 여기 왔나(신고) →
 *    무엇을 고칠까(본문·댓글) → 내릴까(조치). 조치가 맨 끝인 것은
 *    읽기 전에 손이 먼저 나가지 않게 하려는 것이다.
 */
export const metadata: Metadata = { title: '게시글 상세' }
export const dynamic = 'force-dynamic'

const REASON_LABEL = new Map<string, string>(REPORT_REASONS.map((r) => [r.value, r.label]))

export default async function AdminContentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { ok } = await requireAdmin()
  if (!ok) return null

  const { id } = await params

  const post = await prisma.post.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      content: true,
      boardType: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      viewCount: true,
      likeCount: true,
      author: { select: { id: true, nickname: true, name: true } },
      comments: {
        select: {
          id: true,
          content: true,
          isDeleted: true,
          createdAt: true,
          author: { select: { id: true, nickname: true, name: true } },
          guestNickname: true,
        },
        orderBy: { createdAt: 'asc' },
      },
      reports: {
        select: { id: true, reason: true, detail: true, status: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  })

  if (!post) notFound()

  const deleted = post.status === 'DELETED'
  const hidden = post.status === 'HIDDEN'
  const publicHref = communityPostHref(post.id, post.boardType)
  const pendingReports = post.reports.filter((r) => r.status === 'PENDING').length
  const hiddenComments = post.comments.filter((c) => c.isDeleted).length
  // 고객 화면의 보이는 숫자(display-counts) — 운영은 실제 값과 나란히 본다. 광고 · 제휴에 내는 숫자는 실제 값만이다.
  const shown = displayPostCounts(
    {
      id: post.id,
      createdAt: post.createdAt,
      commentCount: post.comments.length - hiddenComments,
      realViews: post.viewCount,
      realLikes: post.likeCount,
    },
    new Date(),
  )
  // 게시판 변경 — 서버 트랜잭션과 같은 사실 읽기 · 같은 판정 함수를 쓴다(표시용)
  const moveFacts = await readBoardMoveFacts(prisma, post.id)
  const moveBlock = moveFacts === null ? null : judgeBoardMoveSource(moveFacts)

  return (
    <div>
      <AdminPageHeader
        backHref="/admin/content"
        title={post.title}
        badges={
          <>
            <AdminBadge>{boardLabel(post.boardType)}</AdminBadge>
            <AdminStatusBadge kind="post" value={post.status} />
            {post.reports.length > 0 ? (
              <AdminBadge tone="danger">신고 {post.reports.length}건</AdminBadge>
            ) : null}
            <AdminBadge>댓글 {post.comments.length}건</AdminBadge>
          </>
        }
      />

      <p className="-mt-3 mb-0 flex flex-wrap items-center gap-x-1 text-sm text-content-muted">
        <Link href={`/admin/members/${post.author.id}`} className="inline-flex min-h-[52px] items-center font-semibold text-link lg:min-h-[44px]">
          {post.author.nickname ?? post.author.name ?? '회원'}
        </Link>{' '}
        · 작성 {formatKst(post.createdAt)} · 수정 {formatKst(post.updatedAt)}
        {publicHref ? (
          <>
            {' '}
            ·{' '}
            <Link href={publicHref} className="inline-flex min-h-[52px] items-center font-semibold text-link lg:min-h-[44px]">
              고객 화면에서 보기
            </Link>
          </>
        ) : null}
      </p>
      <p className="mb-0 mt-1 text-sm tabular-nums text-content-muted">
        조회 실제 {post.viewCount} · 보이는 {shown.views} / 공감 실제 {post.likeCount} · 보이는 {shown.likes}
      </p>

      {/* 🔴 읽기와 조치를 가른다(Admin Golden Master).
             1280 이상 — 왼쪽: 신고 · 본문 · 수정 · 댓글 / 오른쪽 레일: 게시판 변경 · 위험한 조치(맨 아래).
             1279 이하 · 모바일 — 한 줄. 레일이 댓글 뒤로 내려가 위험한 조치가 콘텐츠 맨 끝이 된다. */}
      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_20rem] xl:items-start xl:gap-10">
      <div className="min-w-0">
      <AdminSection
        className="mt-6"
        title={`신고 ${post.reports.length}건`}
        description={
          pendingReports > 0
            ? `미처리 ${pendingReports}건 · 처리는 신고 관리에서 합니다`
            : undefined
        }
      >
        {post.reports.length === 0 ? (
          <AdminEmptyState>이 글에 접수된 신고가 없습니다.</AdminEmptyState>
        ) : (
          <ul className="m-0 mt-3 flex list-none flex-col border-y border-[color:var(--admin-border)] p-0">
            {post.reports.map((r) => (
              <li key={r.id} className="border-b border-[color:var(--admin-divider)] px-1 py-3 last:border-b-0">
                <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-content-primary">
                  <AdminBadge tone="brand">
                    {REASON_LABEL.get(r.reason) ?? r.reason}
                  </AdminBadge>
                  <AdminStatusBadge kind="report" value={r.status} />
                  <span className="text-xs tabular-nums text-content-muted">{formatKst(r.createdAt)}</span>
                </p>
                {r.detail ? (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-content-muted">
                    {r.detail}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <Link href="/admin/reports" className="mt-1 inline-flex min-h-[52px] items-center text-sm font-semibold text-link lg:min-h-[44px]">
          신고 관리로 가기 →
        </Link>
      </AdminSection>

      {/* 🔴 사진·영상을 글자로 대신하지 않는다.
             신고 사유의 대부분이 사진이라, 주소만 보이면 무엇을 신고한 것인지
             판단할 수 없어 매번 고객 화면을 새 창으로 열어야 한다.
             고객 화면과 같은 컴포넌트를 쓰므로 보이는 것도 같다. */}
      <AdminSection title="본문" description="고객 화면에 보이는 그대로입니다.">
        {/* 읽는 자리 — 상자 대신 위아래 선 사이에 둔다 */}
        <div className="mt-3 border-y border-[color:var(--admin-border)] py-4">
          <PostBody content={post.content} />
        </div>
      </AdminSection>

      {/* 🔴 수정 폼을 펼친 채 두면 textarea 가 화면 절반을 먹어 상태·신고·댓글이 밀린다.
             이 화면에 오는 이유는 대개 "무슨 글인지 보려고" 지 고치려는 것이 아니다. */}
      <section className="mt-4">
        <details>
          <summary className="flex min-h-[52px] cursor-pointer list-none flex-wrap items-center gap-x-1 border-b border-[color:var(--admin-divider)] py-2 text-base font-bold text-content-primary lg:min-h-[44px]">
            글 내용 수정{' '}
            <span className="text-sm font-normal text-content-muted">
              (수정해도 작성자에게 알림이 가지 않습니다)
            </span>
          </summary>
          <div className="mt-3">
            <AdminPostEditForm postId={post.id} title={post.title} content={post.content} />
          </div>
        </details>
      </section>

      <AdminSection
        title={`댓글 ${post.comments.length}건`}
        description={hiddenComments > 0 ? `숨긴 댓글 ${hiddenComments}건 포함` : undefined}
      >
        {post.comments.length === 0 ? (
          <AdminEmptyState>아직 달린 댓글이 없습니다.</AdminEmptyState>
        ) : (
          <ul className="m-0 mt-3 flex list-none flex-col border-y border-[color:var(--admin-border)] p-0">
            {post.comments.map((c) => (
              <li key={c.id} className="border-b border-[color:var(--admin-divider)] px-1 py-4 last:border-b-0">
                <p className="m-0 whitespace-pre-wrap break-words text-base text-content-primary">
                  {c.content}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-content-muted">
                  {/* 🔴 비회원 댓글은 author 가 null 이다. 회원 상세 링크를 걸면 404 로 보낸다. */}
                  {c.author ? (
                    <Link href={`/admin/members/${c.author.id}`} className="inline-flex min-h-[52px] items-center font-semibold text-link lg:min-h-[44px]">
                      {c.author.nickname ?? c.author.name ?? '회원'}
                    </Link>
                  ) : (
                    <>
                      <span>{c.guestNickname ?? '비회원'}</span>
                      <AdminBadge>{GUEST_BADGE}</AdminBadge>
                    </>
                  )}
                  <span className="tabular-nums">{formatKst(c.createdAt)}</span>
                  {c.isDeleted ? <AdminBadge tone="danger">숨김</AdminBadge> : null}
                </p>
                {/* 숨김 댓글도 고칠 수 있다. 고치는 것과 되살리는 것은 다른 판단이라
                    수정 폼과 숨김 버튼을 나란히 두되 서로 건드리지 않는다. */}
                <div className="mt-2 flex flex-wrap gap-2">
                  <AdminCommentEditForm commentId={c.id} content={c.content} />

                  {c.isDeleted ? (
                    <AdminActionButton
                      label="댓글 다시 보이기"
                      successText="댓글을 다시 보이게 했어요."
                      run={async () => {
                        'use server'
                        return setCommentHidden(c.id, false)
                      }}
                    />
                  ) : (
                    <AdminActionButton
                      label="댓글 숨기기"
                      successText="댓글을 숨겼어요."
                      tone="danger"
                      confirmText="댓글 내용을 숨길까요? 자리와 답글은 그대로 남습니다."
                      run={async () => {
                        'use server'
                        return setCommentHidden(c.id, true)
                      }}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </AdminSection>
      </div>

      {/* 오른쪽 레일 — 조치. 게시판 변경 위 · 위험한 조치 맨 아래 */}
      <aside className="min-w-0" aria-label="조치">
      {/* 🔴 게시판 변경은 본문 수정과 다른 조치다 — 판정 · 쓰기가 따로다(board-move-tx.ts).
            옮길 수 없는 글도 패널을 숨기지 않고 이유를 보인다. 판정은 서버가 트랜잭션 안에서 다시 한다. */}
      <AdminBoardMovePanel
        postId={post.id}
        current={post.boardType}
        blockedReason={moveBlock?.message ?? (moveFacts === null ? '글을 찾지 못했습니다.' : null)}
      />

      {/* 🔴 위험한 조치 — 레일 맨 아래 · 모바일 콘텐츠 맨 끝. 위와 점선으로 떨어뜨린다 */}
      <section className="mt-8 border-t border-dashed border-interactive pt-6">
        {deleted ? (
          <>
            <h2 className="m-0 text-lg font-bold text-content-primary">조치</h2>
            <AdminQuote>
              삭제 상태인 글입니다. 이 화면에서는 공개 상태를 바꾸지 않습니다.
            </AdminQuote>
          </>
        ) : (
          <AdminActionGroup
            danger
            label={hidden ? '되돌리기' : '위험한 조치'}
            hint={
              hidden
                ? '다시 공개하면 게시판·홈 인기글에 함께 돌아옵니다.'
                : '숨기면 게시판·상세·홈 인기글에서 함께 사라집니다. 글은 지워지지 않습니다.'
            }
          >
            {hidden ? (
              <AdminActionButton
                label="글 다시 공개"
                run={async () => {
                  'use server'
                  return setPostHidden(post.id, false)
                }}
              />
            ) : (
              <AdminActionButton
                label="글 숨기기"
                successText="글을 숨겼어요."
                tone="danger"
                confirmText="이 글을 숨길까요? 고객 화면에서 바로 사라집니다."
                run={async () => {
                  'use server'
                  return setPostHidden(post.id, true)
                }}
              />
            )}
          </AdminActionGroup>
        )}
      </section>
      </aside>
      </div>
    </div>
  )
}
