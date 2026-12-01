import { SITE } from '@/lib/brand'
import { POST_OG_SIZE, renderPostOgImage } from '@/lib/post-og-image'

/** 옛 글 주소의 공유 카드 — 판은 renderPostOgImage 하나다(`/post/[postId]` 와 같다). */
export const alt = SITE.title
export const size = POST_OG_SIZE
export const contentType = 'image/png'

export default async function BoardPostOgImage({ params }: { params: { boardSlug: string; postId: string } }) {
  return renderPostOgImage({ boardSlug: params.boardSlug }, params.postId)
}
