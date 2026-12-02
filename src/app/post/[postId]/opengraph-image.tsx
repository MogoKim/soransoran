import { SITE } from '@/lib/brand'
import { POST_OG_SIZE, renderPostOgImage } from '@/lib/post-og-image'

/** 새 글 주소의 공유 카드 — 판은 renderPostOgImage 하나다(옛 글 주소와 같다). */
export const alt = SITE.title
export const size = POST_OG_SIZE
export const contentType = 'image/png'

export default async function PostOgImage({ params }: { params: { postId: string } }) {
  return renderPostOgImage({ boardSlug: null }, params.postId)
}
