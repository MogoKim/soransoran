import type { Metadata } from 'next'
import PostDetailScreen from '@/components/features/PostDetailScreen'
import PostStructuredData from '@/components/features/PostStructuredData'
import { openPostRoute, postDetailMetadata } from '@/lib/post-detail-route'

export const dynamic = 'force-dynamic'

/**
 * 게시판 주소의 글 상세 — 옛 글(옛 게시판의 글)이 사는 주소다.
 *
 * 주소 규칙(post-href.ts resolvePostRoute):
 *   · 옛 글을 그 게시판 주소로 → 200 · canonical 그대로.
 *   · 옛 글을 다른 옛 게시판 주소로 → 그 글의 게시판 주소로 307(임시).
 *   · 새 글을 아무 커뮤니티 게시판 주소로 → `/post/글번호` 로 308(영구).
 *   · 없는 글 · 숨김 · 삭제 · 차단 작성자 · 커뮤니티가 아닌 게시판 → 404.
 * 화면은 `/post/[postId]` 와 같은 PostDetailScreen 하나다.
 */
export async function generateMetadata({
  params,
}: {
  params: { boardSlug: string; postId: string }
}): Promise<Metadata> {
  return postDetailMetadata({ boardSlug: params.boardSlug }, params.postId)
}

export default async function BoardPostDetailPage({
  params,
}: {
  params: { boardSlug: string; postId: string }
}) {
  const { detail, board } = await openPostRoute({ boardSlug: params.boardSlug }, params.postId)
  return (
    <>
      <PostStructuredData detail={detail} board={board} />
      <PostDetailScreen detail={detail} board={board} />
    </>
  )
}
