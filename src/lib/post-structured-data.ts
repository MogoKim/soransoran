/**
 * 커뮤니티 글 상세의 구조화 데이터 — `DiscussionForumPosting` + `BreadcrumbList`(설계 4판 13절 · 지시서 11).
 *
 * AI 답변 · 검색이 "질문 + 겪어 본 사람들의 답" 을 기계로 읽게 한다. 글을 따로 꾸미지 않는다.
 *
 * 🔴 숫자는 실제 값만 — 댓글 수는 지금 보이는(지우지 않은) 댓글 수 그대로다.
 *    보이는 숫자(display-counts)를 여기서 쓰지 않는다(check:display-counts 가 import 를 막는다).
 * 🔴 색인 대상 글(isSearchIndexable)에만 그린다 — 부르는 쪽(PostStructuredData)이 판정한다.
 *    Micro Seed 원문이 구조화 데이터로 나가면 noindex 로 막지 못한다.
 * 🔴 dateModified 는 postLastModified(글 쓴 때 · 마지막 공개 댓글 때) — sitemap lastmod 와 같은 값이다.
 * 🔴 지운 댓글 · 보는 사람이 차단한 댓글은 싣지 않는다(이름 · 본문이 이미 비어 있다).
 * 순수 함수다 — 검사 스크립트가 그대로 부른다.
 */
import { SITE } from '@/lib/brand'
import { postContentToSummary } from '@/lib/post-html'

/** 글 본문 요약 길이 */
export const STRUCTURED_TEXT_MAX = 300
/** 싣는 댓글 수 — 위에서부터 */
export const STRUCTURED_COMMENTS_MAX = 10
/** 댓글 한 개의 글자 상한 */
export const STRUCTURED_COMMENT_TEXT_MAX = 500

export type StructuredPostInput = {
  title: string
  content: string
  createdAt: Date
  lastModified: Date
  authorName: string
  /** 글의 정식 주소(경로) — canonical 과 같은 postHref */
  path: string
  board: { label: string; href: string }
  /** 실제 공개 댓글 수 */
  commentCount: number
  /** 화면 순서대로의 살아 있는 댓글 */
  comments: ReadonlyArray<{ id: string; name: string; content: string; createdAt: Date }>
}

const flat = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

export function buildPostStructuredData(input: StructuredPostInput): Record<string, unknown>[] {
  const url = `${SITE.url}${input.path}`
  const posting = {
    '@context': 'https://schema.org',
    '@type': 'DiscussionForumPosting',
    '@id': url,
    url,
    mainEntityOfPage: url,
    headline: input.title,
    text: flat(postContentToSummary(input.content), STRUCTURED_TEXT_MAX) || input.title,
    datePublished: input.createdAt.toISOString(),
    dateModified: input.lastModified.toISOString(),
    author: { '@type': 'Person', name: input.authorName },
    commentCount: input.commentCount,
    interactionStatistic: {
      '@type': 'InteractionCounter',
      interactionType: 'https://schema.org/CommentAction',
      userInteractionCount: input.commentCount,
    },
    comment: input.comments.slice(0, STRUCTURED_COMMENTS_MAX).map((c) => ({
      '@type': 'Comment',
      url: `${url}#comment-${c.id}`,
      text: flat(c.content, STRUCTURED_COMMENT_TEXT_MAX),
      datePublished: c.createdAt.toISOString(),
      author: { '@type': 'Person', name: c.name },
    })),
    isPartOf: { '@type': 'WebSite', name: SITE.name, url: SITE.url },
  }
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '홈', item: SITE.url },
      { '@type': 'ListItem', position: 2, name: input.board.label, item: `${SITE.url}${input.board.href}` },
      { '@type': 'ListItem', position: 3, name: input.title, item: url },
    ],
  }
  return [posting, breadcrumb]
}

/**
 * `<script type="application/ld+json">` 안에 넣을 글자. 회원이 쓴 제목 · 댓글이 들어가므로
 * `</script>` 로 스크립트를 닫지 못하게 `<` 를 유니코드 이스케이프(백슬래시 u003c)로 바꾼다. JSON 으로는 같은 글자다.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}
