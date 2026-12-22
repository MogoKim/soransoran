/**
 * 허브 요약 — 매거진 워크플로(GitHub Actions `magazine-weekly.yml`)가 읽는 내부 API 의 인증과 응답 모양.
 * 라우트(`src/app/api/internal/hub-digest/route.ts`)는 DB 를 읽어 여기 넘길 뿐이고, 판정은 전부 이 파일이다.
 *
 * 🔴 인증은 비밀값이 아니라 GitHub Actions 신원 토큰(OIDC)이다. 같은 비밀값을 Vercel · GitHub 두 곳에 두면
 *    보관처가 둘이 되고, 이 API 는 댓글 본문을 돌려주므로 새면 범위가 크다. 토큰은 GitHub 공개키로 서명을 검증하고,
 *    저장소 · 브랜치 · 워크플로 파일이 정확히 이 셋일 때만 연다 — 포크 · 다른 브랜치 · 다른 워크플로는 401.
 * 🔴 cron 비밀값을 함께 쓰지 않는다. 그 값은 cron 을 깨우기만 하고 데이터를 돌려주지 않는다.
 * 🔴 응답에는 Persona 댓글만 싣는다. 실회원 · 비회원 댓글은 id 도 싣지 않는다 — 외부 모델로 나가는 입력이다.
 *    라우트의 where 가 이미 거르지만, 여기서 한 번 더 보고 섞이면 응답 전체를 버린다(본문 0).
 * 🔴 출처 카페 이름은 응답 직전에 가린다(입력에서 가린다 · 마지막 쓰기는 워크플로 검수가 다시 본다).
 *    자르기 전에 가린다 — 300자 끝에서 이름이 반으로 잘리면 가리기를 빠져나간다.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

import { replaceSourceNames } from '@/lib/collect-sources'

export const ACTIONS_OIDC_ISSUER = 'https://token.actions.githubusercontent.com'
export const HUB_DIGEST_AUDIENCE = 'soransoran-hub-digest'
export const HUB_DIGEST_REPOSITORY = 'MogoKim/soransoran'
export const HUB_DIGEST_REF = 'refs/heads/main'
/** GitHub 이 주는 `workflow_ref` 는 `<owner>/<repo>/<경로>@<ref>` 꼴이다 — 앞부분까지 통째로 맞춘다 */
export const HUB_DIGEST_WORKFLOW_REF = `${HUB_DIGEST_REPOSITORY}/.github/workflows/magazine-weekly.yml@${HUB_DIGEST_REF}`

/**
 * 질문 후보 글의 작성자 축 — Persona 글만. 실회원 글 제목을 외부 모델과 공개 저장소 메모로 내보내지 않는다.
 * 창업자가 실회원 글을 매거진 질문으로 열기로 하면 이 상수 하나를 지운다.
 */
export const HUB_DIGEST_POST_AUTHOR_WHERE = { personaId: { not: null } } as const

/** 질문 후보를 보는 기간 */
export const HUB_DIGEST_WINDOW_DAYS = 14
/** 한 번에 훑는 글 수 상한 — 기간 안 글을 이만큼 읽어 Persona 댓글 수로 다시 줄 세운다 */
export const HUB_DIGEST_SCAN = 200
export const HUB_DIGEST_POSTS = 20
export const HUB_DIGEST_COMMENTS = 10
export const HUB_DIGEST_BODY_CHARS = 300

let actionsJwks: JWTVerifyGetKey | null = null

/** GitHub 공개키 — 캐시는 jose 기본값(키 회전 때 다시 받는다) */
function githubActionsJwks(): JWTVerifyGetKey {
  actionsJwks ??= createRemoteJWKSet(new URL(`${ACTIONS_OIDC_ISSUER}/.well-known/jwks`))
  return actionsJwks
}

/** `Authorization: Bearer <jwt>` 에서 jwt 만. 꼴이 틀리면 null */
export function bearerToken(header: string | null): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header ?? '')
  return m ? m[1] : null
}

/**
 * Actions 신원 토큰 검증 — 서명 · 발급자 · audience · 만료(exp 필수) + 저장소 · 브랜치 · 워크플로 셋.
 * 하나라도 틀리면 false. 시험은 로컬 키쌍으로 서명한 토큰과 그 공개키(`jwks`)를 넣는다(네트워크 0).
 */
export async function verifyActionsToken(
  jwt: string,
  opts: { jwks?: JWTVerifyGetKey; now?: Date } = {},
): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(jwt, opts.jwks ?? githubActionsJwks(), {
      issuer: ACTIONS_OIDC_ISSUER,
      audience: HUB_DIGEST_AUDIENCE,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
      currentDate: opts.now,
    })
    if (payload.repository !== HUB_DIGEST_REPOSITORY) return false
    if (payload.ref !== HUB_DIGEST_REF) return false
    if (payload.workflow_ref !== HUB_DIGEST_WORKFLOW_REF) return false
    return true
  } catch {
    return false
  }
}

export type HubDigestPostRow = { id: string; title: string; personaCommentCount: number }
export type HubDigestCommentRow = { id: string; postId: string; content: string; personaId: string | null }

export type HubDigest = {
  hub: string
  /** 허브 페이지가 검색에 나가는가(태그 색인 하한을 넘는가) — 아니면 워크플로가 다음 허브로 넘어간다 */
  indexable: boolean
  posts: { id: string; title: string; personaCommentCount: number }[]
  comments: { id: string; postId: string; body: string }[]
}

/** Persona 가 아닌 댓글이 응답에 섞이려 했다 — 라우트는 본문 없이 500 으로 끝낸다 */
export class HubDigestLeakError extends Error {
  constructor() {
    super('hub-digest: Persona 가 아닌 댓글이 섞였다')
    this.name = 'HubDigestLeakError'
  }
}

/** DB 행 → 응답. Persona 표식 칸은 싣지 않는다(실리는 댓글이 전부 Persona 다) */
export function shapeHubDigest(input: {
  hub: string
  indexable: boolean
  posts: readonly HubDigestPostRow[]
  comments: readonly HubDigestCommentRow[]
}): HubDigest {
  if (input.comments.some((c) => !c.personaId)) throw new HubDigestLeakError()
  return {
    hub: input.hub,
    indexable: input.indexable,
    posts: input.posts.slice(0, HUB_DIGEST_POSTS).map((p) => ({
      id: p.id,
      title: replaceSourceNames(p.title),
      personaCommentCount: p.personaCommentCount,
    })),
    comments: input.comments.slice(0, HUB_DIGEST_COMMENTS).map((c) => ({
      id: c.id,
      postId: c.postId,
      body: [...replaceSourceNames(c.content)].slice(0, HUB_DIGEST_BODY_CHARS).join(''),
    })),
  }
}
