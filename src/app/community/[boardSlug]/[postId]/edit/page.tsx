import PostEditScreen from '@/components/features/PostEditScreen'
import { openPostRoute } from '@/lib/post-detail-route'

export const dynamic = 'force-dynamic'

/** 옛 글의 수정 화면 주소. 주소 규칙은 상세와 같다(post-href.ts resolvePostRoute) · 화면은 PostEditScreen 하나다. */
export default async function BoardPostEditPage({
  params,
}: {
  params: { boardSlug: string; postId: string }
}) {
  const { detail, board } = await openPostRoute({ boardSlug: params.boardSlug }, params.postId, '/edit')
  return <PostEditScreen detail={detail} board={board} />
}
