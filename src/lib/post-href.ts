/**
 * 글 주소 — 고객 글 주소를 만드는 곳은 여기 하나다(설계 4판 2절 B).
 *
 * 규칙 둘:
 *   · 옛 글(글이 살지만 지금은 쓸 수 없는 옛 게시판의 글) → 게시판이 들어간 지금 주소 그대로.
 *     검색 색인 · 공유 링크 · 매거진 안 링크가 그 주소를 들고 있다 — 한 글자도 바꾸지 않는다.
 *   · 그 밖의 글 → 게시판 없는 `/post/글번호`. 게시판을 옮겨도 주소가 그대로다.
 *
 * 🔴 화면 · 액션 · sitemap 이 주소를 각자 조립하지 않는다. 자리마다 조립하면
 *    한 자리만 옛 꼴로 남아 같은 글이 두 주소로 나간다.
 * 🔴 순수 함수만 둔다 — 서버 라우트 · 클라이언트 목록 · 검사 스크립트가 같이 읽는다.
 */
import { getBoardBySlug, getBoardByType, type BoardMeta, type BoardType } from '@/lib/board-registry'

/** 게시판 없는 글 주소의 머리 */
export const POST_PATH_PREFIX = '/post'

/** 주소를 정하는 데 필요한 것은 글 번호와 지금 게시판 둘뿐이다 */
export interface PostAddress {
  id: string
  boardType: BoardType
}

/**
 * 이 게시판의 글이 게시판 주소(`/community/<slug>/<글번호>`)를 계속 쓰는가 — 옛 게시판이다.
 *
 * 🔴 전환 스위치와 무관한 표의 속성(`writable`)을 본다. 스위치로 갈리는 `WRITABLE_BOARDS` 를
 *    보면 스위치를 켜고 끌 때마다 옛 글 주소가 흔들린다.
 */
export function keepsBoardPath(board: BoardMeta): boolean {
  // 🟡 03(표의 writable) 이 들어오면 `board.isCommunity && board.writable === false` 한 줄로 줄인다.
  //    그 전의 표에는 writable 이 없고, 지금 커뮤니티 게시판은 전부 옛 게시판이다.
  return board.isCommunity && (!('writable' in board) || board.writable === false)
}

/** 고객이 보는 글 주소 */
export function postHref(post: PostAddress): string {
  const home = getBoardByType(post.boardType)
  if (home && keepsBoardPath(home)) {
    const listPath = home.href
    return `${listPath}/${post.id}`
  }
  return `${POST_PATH_PREFIX}/${post.id}`
}

/** 글 수정 화면 주소 — 글 주소 뒤에 `/edit` */
export function postEditHref(post: PostAddress): string {
  return `${postHref(post)}/edit`
}

/** 들어온 길 — `/community/<boardSlug>/<글번호>` 이면 boardSlug, `/post/<글번호>` 이면 null */
export type PostRouteRequest = { boardSlug: string | null }

export type PostRouteDecision =
  | { kind: 'render'; board: BoardMeta }
  | { kind: 'redirect'; to: string; permanent: boolean }
  | { kind: 'notFound' }

/**
 * 글 상세 · 수정 라우트가 무엇을 할지 — 두 라우트(`/community/[boardSlug]/[postId]` · `/post/[postId]`)가 같이 쓴다.
 *
 *   · 글의 정식 주소로 들어왔다 → 그린다.
 *   · 옛 글을 다른 주소로(`/post/글번호` · 다른 옛 게시판) → 정식 주소로 **임시(307)**.
 *     옛 게시판 주소는 바뀔 수 있다 — 되돌림 R3 이 새 글을 옛 게시판으로 돌리고,
 *     운영자가 옛 두 게시판 사이로 옮긴다. 브라우저 · 검색이 영구 이동을 기억하면 되돌린 뒤 고리가 된다.
 *   · 새 글을 게시판 주소로(`/community/<아무 커뮤니티 게시판>/글번호`) → `/post/글번호` 로 **영구(308)**.
 *     목적지에 게시판이 없어 게시판이 바뀌어도 목적지가 안 바뀐다 — 고리가 생기지 않는다.
 *   · 글이 없거나(숨김 · 삭제 · 차단 작성자는 조회가 이미 null) 커뮤니티 글이 아니다 → 404.
 *     이동보다 404 가 먼저라 이동으로 존재가 새지 않는다.
 *
 * @param suffix 수정 화면이면 `/edit` — 같은 규칙으로 그 글의 수정 주소를 고른다.
 */
export function resolvePostRoute(
  request: PostRouteRequest,
  post: PostAddress | null,
  suffix: '' | '/edit' = '',
): PostRouteDecision {
  if (request.boardSlug !== null && !getBoardBySlug(request.boardSlug)?.isCommunity) return { kind: 'notFound' }
  if (!post) return { kind: 'notFound' }
  const home = getBoardByType(post.boardType)
  if (!home || !home.isCommunity) return { kind: 'notFound' }

  const keepsBoard = keepsBoardPath(home)
  const onCanonical = keepsBoard ? request.boardSlug === home.slug : request.boardSlug === null
  if (onCanonical) return { kind: 'render', board: home }
  return { kind: 'redirect', to: `${postHref(post)}${suffix}`, permanent: !keepsBoard }
}
