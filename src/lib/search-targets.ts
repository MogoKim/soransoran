/**
 * 검색에 내보내는 글 — sitemap · RSS(`/rss.xml`) · IndexNow 셋이 이 파일 하나를 읽는다.
 *
 * 🔴 판정을 여기서 새로 만들지 않는다. 색인 대상 판정은 post-visibility 의 SEARCH_INDEXABLE_WHERE(검색 자격 · 자동 글은 글자 자격까지) 하나이고(C-2),
 *    여기서는 "커뮤니티 게시판의 글" 이라는 sitemap 의 범위를 더할 뿐이다. 셋이 따로 조건을 적으면
 *    한 곳만 Micro Seed · 영구 noindex 를 빼먹어 noindex 글이 검색에 알려진다.
 * 🔴 주소도 하나다 — 화면 · canonical 과 같은 postHref 를 SITE.url 에 붙인다.
 * 🔴 순수 모듈이다(DB 를 부르지 않는다). 검사 스크립트가 Prisma 없이 읽는다.
 */
import { SITE } from '@/lib/brand'
import { COMMUNITY_BOARD_TYPES } from '@/lib/board-registry'
import { SEARCH_INDEXABLE_WHERE } from '@/lib/post-visibility'
import { postHref, type PostAddress } from '@/lib/post-href'

/** 검색에 내보내는 글 — 커뮤니티 게시판의 색인 대상 글 */
export const SEARCH_TARGET_POST_WHERE = {
  ...SEARCH_INDEXABLE_WHERE,
  boardType: { in: [...COMMUNITY_BOARD_TYPES] },
}

/** RSS 주소 — 라우트 · 레이아웃 alternate · llms.txt 가 같이 읽는다 */
export const RSS_PATH = '/rss.xml'

/** 검색에 내보내는 글의 절대 주소 */
export function searchTargetPostUrl(post: PostAddress): string {
  return `${SITE.url}${postHref(post)}`
}

/** 환경 변수 꼴 — process.env 와 시험용 객체를 같이 받는다 */
export type EnvLike = Readonly<Record<string, string | undefined>>

/**
 * 색인을 여는가 — robots.txt · RSS · IndexNow 가 같은 스위치를 읽는다.
 * 🔴 preview 기간(미설정)에는 robots 가 전체를 막는다. 그때 RSS 는 빈 채널, IndexNow 는 요청 0 이다 —
 *    robots 가 막은 주소를 다른 길로 검색에 알리지 않는다(SEO 정책 §5 제출 게이트).
 */
export function isIndexingAllowed(env: EnvLike = process.env): boolean {
  return env.SORAN_ALLOW_INDEXING === 'true'
}
