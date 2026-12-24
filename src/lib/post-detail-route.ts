import type { Metadata } from 'next'
import { notFound, permanentRedirect, redirect } from 'next/navigation'
import type { BoardMeta } from '@/lib/board-registry'
import { getPostDetail } from '@/lib/queries/posts'
import { isSearchBaseIndexable, robotsMetaFor } from '@/lib/post-visibility'
import { postMetaDescription } from '@/lib/post-html'
import { postHref, resolvePostRoute, type PostRouteRequest } from '@/lib/post-href'
import { postLastModified } from '@/lib/post-last-modified'
import { SITE } from '@/lib/brand'
import type { PostDetail } from '@/components/features/PostDetailScreen'

/**
 * 글 상세 라우트 두 벌(`/community/[boardSlug]/[postId]` · `/post/[postId]`)이 같이 쓰는 입구.
 * 주소 규칙은 post-href.ts 의 resolvePostRoute 하나가 정하고, 여기서는 그 답을 Next 동작으로 옮길 뿐이다.
 */

/**
 * 그릴 글과 그 글의 게시판을 돌려준다. 그리지 않을 요청이면 돌아오지 않는다(404 · 307 · 308).
 *
 * 🔴 getPostDetail 이 공개 글만 돌려준다 — 숨김 · 삭제 · 보는 회원이 차단한 작성자의 글은
 *    여기서 null 이라 이동보다 404 가 먼저다. 이동으로 존재가 새지 않는다.
 */
export async function openPostRoute(
  request: PostRouteRequest,
  postId: string,
  suffix: '' | '/edit' = '',
): Promise<{ detail: PostDetail; board: BoardMeta }> {
  const detail = await getPostDetail(postId)
  const decision = resolvePostRoute(request, detail?.post ?? null, suffix)
  if (decision.kind === 'notFound' || !detail) notFound()
  if (decision.kind === 'redirect') {
    if (decision.permanent) permanentRedirect(decision.to)
    redirect(decision.to)
  }
  return { detail, board: decision.board }
}

/**
 * 이 글이 마지막으로 바뀐 때 — 글 쓴 때와 마지막 공개 댓글 때 중 늦은 것(sitemap lastmod 와 같은 규칙).
 * 🔴 지운 댓글만 뺀다. 보는 사람이 차단한 댓글도 공개 댓글이다 — 보는 사람마다 값이 달라지지 않게.
 */
export function detailLastModified(detail: PostDetail): Date {
  let last: Date | null = null
  for (const t of detail.threads) {
    for (const c of [t.root, ...t.replies]) {
      if (c.state !== 'deleted' && (!last || c.createdAt > last)) last = c.createdAt
    }
  }
  return postLastModified(detail.post.createdAt, last)
}

/**
 * 글 상세 metadata — 정식 주소로 들어온 요청에만 만든다.
 * 이동할 요청(옛 꼴 · 다른 게시판 주소)에 canonical 을 만들면 같은 글이 두 주소로 색인된다.
 */
export async function postDetailMetadata(request: PostRouteRequest, postId: string): Promise<Metadata> {
  const detail = await getPostDetail(postId)
  if (!detail || resolvePostRoute(request, detail.post).kind !== 'render') return {}
  return postDetailMetadataOf(detail)
}

/** 정식 주소로 판정된 글의 metadata — DB · 세션을 읽지 않는다(격리 DB 검사가 같은 함수를 부른다) */
export function postDetailMetadataOf(detail: PostDetail): Metadata {
  const { post } = detail
  // 🔴 판정은 post-visibility 함수가 유일한 지점이다 (C-2).
  //    여기서 status/isMicroSeed 를 직접 비교하지 마라.
  // 🔴 두 축을 가른다(2026-12-23 · 🟣 A3) — 본문 노출 가부(description · canonical · OG)는 기본 자격(3축),
  //    검색 가부(robots)는 검색 자격(글자 자격까지)이다. 비자격 자동 글 = 접근 · 공유 가능 · noindex,follow.
  //    원문 유출 방지 결합(메타 · 공유 카드를 끈다)은 Micro Seed · 영구 noindex 에만 걸린다.
  const exposable = isSearchBaseIndexable(post)

  // 🔴 Micro Seed 는 본문을 description·OG 로 흘리지 않는다.
  //    원문 본문이 메타데이터로 구조화 노출되면 noindex 로도 막지 못한다.
  // 🔴 태그를 뺀 글자만 넣는다. 본문이 HTML 이 된 뒤로 그대로 자르면
  //    description 첫머리가 "<p><img src=..." 로 나간다 — 검색 결과에 그대로 보인다.
  const description = exposable ? postMetaDescription(post.content) : undefined

  // 공유 카드에 쓰는 절대 경로. canonical 과 같은 주소여야 한다 —
  // 카톡이 보여준 주소와 검색이 대표로 삼는 주소가 갈리면 같은 글이 둘로 읽힌다.
  const path = postHref(post)

  return {
    title: post.title,
    ...(description ? { description } : {}),
    // 🔴 비자격 자동 글(noindex)에도 canonical 을 둔다 — 크롤러는 noindex 쪽 canonical 을 무시하지만,
    //    두 주소 가족(/community/옛 · /post/)의 대표 주소 신호이고 글자 자격을 얻는 순간 그대로 쓰인다.
    //    Micro Seed · 영구 noindex 는 만들지 않는다.
    ...(exposable ? { alternates: { canonical: path } } : {}),
    /* 🔴 openGraph 를 여기서 만들면 layout 것을 통째로 덮는다.
          images 를 적지 않으면 그 글만 그림 없는 카드가 된다 — 실측으로 잡은 문제다.
          (Micro Seed · 영구 noindex 글은 이 블록을 만들지 않아 layout 의 브랜드 카드를 그대로 받는다) */
    ...(exposable
      ? {
          openGraph: {
            title: post.title,
            description,
            type: 'article' as const,
            url: path,
            // layout 의 openGraph 를 통째로 덮으므로 사이트 이름 · 언어를 여기서 다시 적는다
            siteName: SITE.name,
            locale: 'ko_KR',
            publishedTime: post.createdAt.toISOString(),
            modifiedTime: detailLastModified(detail).toISOString(),
            images: [{ url: `${path}/opengraph-image`, width: 1200, height: 630, alt: post.title }],
          },
        }
      : {}),
    // 🔴 접근은 허용하되 색인은 막는다. "접근 가능" 과 "색인 가능" 은 다른 축이다.
    //    robots 만 검색 자격(isSearchIndexable · 자동 글 글자 자격)을 읽는다.
    robots: robotsMetaFor(post),
  }
}
