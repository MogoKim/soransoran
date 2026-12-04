import type { Metadata } from 'next'
import PostDetailScreen from '@/components/features/PostDetailScreen'
import PostStructuredData from '@/components/features/PostStructuredData'
import { openPostRoute, postDetailMetadata } from '@/lib/post-detail-route'

export const dynamic = 'force-dynamic'

/**
 * 게시판 없는 글 상세 — 옛 게시판이 아닌 글의 정식 주소다.
 *
 * 주소 규칙(post-href.ts resolvePostRoute):
 *   · 새 글 → 200 · canonical `/post/글번호`.
 *   · 옛 글 → 그 글의 게시판 주소로 307(임시) — 옛 글 주소는 바뀌지 않는다.
 *   · 없는 글 · 숨김 · 삭제 · 차단 작성자 · 커뮤니티 글이 아님 → 404.
 * 화면은 `/community/[boardSlug]/[postId]` 와 같은 PostDetailScreen 하나다.
 */
export async function generateMetadata({ params }: { params: { postId: string } }): Promise<Metadata> {
  return postDetailMetadata({ boardSlug: null }, params.postId)
}

export default async function PostDetailPage({ params }: { params: { postId: string } }) {
  const { detail, board } = await openPostRoute({ boardSlug: null }, params.postId)
  return (
    <>
      <PostStructuredData detail={detail} board={board} />
      <PostDetailScreen detail={detail} board={board} />
    </>
  )
}
