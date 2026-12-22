import { NextResponse } from 'next/server'

import {
  HUB_DIGEST_POST_AUTHOR_WHERE,
  HUB_DIGEST_SCAN,
  HUB_DIGEST_COMMENTS,
  HUB_DIGEST_WINDOW_DAYS,
  bearerToken,
  shapeHubDigest,
  verifyActionsToken,
} from '@/lib/hub-digest'
import { DISCOVERY_ELIGIBLE_WHERE } from '@/lib/post-visibility'
import { prisma } from '@/lib/prisma'
import { INDEXABLE_TAG_POST_WHERE, TAG_PAGE_INDEX_MIN_POSTS, countIndexableTagPosts, getActiveTag } from '@/lib/queries/tags'
import { isTagSlug } from '@/lib/tags'

/**
 * 허브 요약(읽기 전용) — 매거진 워크플로가 허브 하나의 질문 후보와 Persona 댓글을 읽는다.
 * 인증 · 응답 모양 · Persona 만 싣기 · 출처 이름 가리기는 src/lib/hub-digest.ts 에 있다.
 *
 * 글 범위 = 허브 페이지 색인 조건(INDEXABLE_TAG_POST_WHERE) + 추천 표면 조건(DISCOVERY_ELIGIBLE_WHERE) + Persona 글(HUB_DIGEST_POST_AUTHOR_WHERE).
 * 매거진 인용 줄은 추천 표면 조건으로 다시 걸러지므로, 여기서 같이 걸러야 인용이 비는 글을 고르지 않는다.
 * 보는 사람이 없는 서버 간 호출이라 차단 목록을 걸지 않는다. 캐시 0.
 * 🔴 꺼 두었거나 없는 허브도 404 가 아니라 200(indexable:false · 빈 목록)이다 — 404 는 「이 API 가 아직 배포되지 않았다 ·
 *    주소가 틀렸다」와 구별되지 않아, 워크플로가 그것을 「후보 없음」(초록)으로 읽게 된다. 워크플로는 2xx 가 아니면 전부 실패로 본다.
 */
export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

export async function GET(request: Request) {
  const jwt = bearerToken(request.headers.get('authorization'))
  if (!jwt || !(await verifyActionsToken(jwt))) {
    return new NextResponse(null, { status: 401, headers: NO_STORE })
  }

  const url = new URL(request.url)
  const hub = url.searchParams.get('hub') ?? ''
  const postParam = url.searchParams.get('post')
  try {
    const tag = isTagSlug(hub) ? await getActiveTag(hub) : null
    if (!tag) return NextResponse.json(shapeHubDigest({ hub, indexable: false, posts: [], comments: [] }), { headers: NO_STORE })

    const since = new Date(Date.now() - HUB_DIGEST_WINDOW_DAYS * 24 * 60 * 60 * 1000)
    const postWhere = {
      ...INDEXABLE_TAG_POST_WHERE,
      ...DISCOVERY_ELIGIBLE_WHERE,
      ...HUB_DIGEST_POST_AUTHOR_WHERE,
      tags: { some: { tag: { slug: hub, active: true } } },
    }
    const personaComment = { isDeleted: false, personaId: { not: null } }
    const [indexableCount, rows] = await Promise.all([
      countIndexableTagPosts(hub),
      prisma.post.findMany({
        where: { ...postWhere, createdAt: { gte: since } },
        select: { id: true, title: true, createdAt: true, _count: { select: { comments: { where: personaComment } } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HUB_DIGEST_SCAN,
      }),
    ])
    const posts = rows
      .map((p) => ({ id: p.id, title: p.title, personaCommentCount: p._count.comments, createdAt: p.createdAt }))
      .sort((a, b) => b.personaCommentCount - a.personaCommentCount || b.createdAt.getTime() - a.createdAt.getTime())

    // 댓글은 고른 글 하나의 것만 — post 를 주면 그 글(이 허브 · 이 기간 안일 때만), 없으면 Persona 댓글이 가장 많은 글
    const target = postParam ? posts.find((p) => p.id === postParam) : posts[0]
    const comments = target
      ? await prisma.comment.findMany({
          where: { ...personaComment, postId: target.id, post: postWhere },
          select: { id: true, postId: true, content: true, personaId: true },
          orderBy: [{ likeCount: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
          take: HUB_DIGEST_COMMENTS,
        })
      : []

    const body = shapeHubDigest({
      hub,
      indexable: indexableCount >= TAG_PAGE_INDEX_MIN_POSTS,
      posts,
      comments,
    })
    return NextResponse.json(body, { headers: NO_STORE })
  } catch {
    return new NextResponse(null, { status: 500, headers: NO_STORE })
  }
}
