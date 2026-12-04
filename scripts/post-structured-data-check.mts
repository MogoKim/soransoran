#!/usr/bin/env tsx
/**
 * 글 상세 구조화 데이터 — 구글 리치 결과(토론 포럼 · 이동 경로) 필수 칸을 로컬에서 확인한다(지시서 11).
 *
 *   1. DiscussionForumPosting: author.name · datePublished · text(필수) · headline · url · dateModified(권장)
 *      Comment: author.name · datePublished · text(필수) · 위에서 10개까지
 *      BreadcrumbList: itemListElement 마다 position · name · item(마지막 칸은 생략 가능)
 *   2. 댓글 0 글도 유효하다 · 댓글 수는 넘긴 실제 값 그대로 · 날짜는 ISO 8601
 *   3. `</script>` 가 든 제목 · 댓글이 스크립트를 닫지 못한다
 *   4. 변이 — 검사기 스스로: 필수 칸을 하나씩 지운 사본을 잡는가(죽은 검사가 아닌가)
 *
 * 사용법: npm run check:post-structured-data
 */
import { buildPostStructuredData, serializeJsonLd, STRUCTURED_COMMENTS_MAX } from '../src/lib/post-structured-data'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

type Json = Record<string, unknown>
const isIso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v))
const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim().length > 0
const personName = (v: unknown) => !!v && typeof v === 'object' && nonEmpty((v as Json).name)

/** 구글 문서의 필수 칸 — 어긋난 칸 이름을 돌려준다(빈 배열 = 유효) */
function problems(ld: Json[]): string[] {
  const out: string[] = []
  const post = ld.find((d) => d['@type'] === 'DiscussionForumPosting')
  const crumb = ld.find((d) => d['@type'] === 'BreadcrumbList')
  if (!post) return ['DiscussionForumPosting 없음']
  if (post['@context'] !== 'https://schema.org') out.push('posting.@context')
  if (!personName(post.author)) out.push('posting.author.name')
  if (!isIso(post.datePublished)) out.push('posting.datePublished')
  if (!nonEmpty(post.text)) out.push('posting.text')
  if (!nonEmpty(post.headline)) out.push('posting.headline')
  if (!nonEmpty(post.url)) out.push('posting.url')
  if (!isIso(post.dateModified)) out.push('posting.dateModified')
  if (typeof post.commentCount !== 'number' || !Number.isInteger(post.commentCount) || post.commentCount < 0) out.push('posting.commentCount')
  const stat = post.interactionStatistic as Json | undefined
  if (!stat || stat.interactionType !== 'https://schema.org/CommentAction' || stat.userInteractionCount !== post.commentCount) out.push('posting.interactionStatistic')
  if (!Array.isArray(post.comment)) out.push('posting.comment')
  else
    (post.comment as Json[]).forEach((c, i) => {
      if (c['@type'] !== 'Comment') out.push(`comment[${i}].@type`)
      if (!personName(c.author)) out.push(`comment[${i}].author.name`)
      if (!isIso(c.datePublished)) out.push(`comment[${i}].datePublished`)
      if (!nonEmpty(c.text)) out.push(`comment[${i}].text`)
    })
  if (!crumb) out.push('BreadcrumbList 없음')
  else {
    const items = crumb.itemListElement as Json[] | undefined
    if (!Array.isArray(items) || items.length < 2) out.push('breadcrumb.itemListElement')
    else
      items.forEach((it, i) => {
        if (it['@type'] !== 'ListItem' || it.position !== i + 1 || !nonEmpty(it.name)) out.push(`breadcrumb[${i}]`)
        if (i < items.length - 1 && !nonEmpty(it.item)) out.push(`breadcrumb[${i}].item`)
      })
  }
  return out
}

const at = new Date('2026-12-01T03:00:00.000Z')
const base = {
  title: '요즘 잠이 너무 안 와요',
  content: '<p>밤마다 두세 번 깨요.</p><p>다들 어떻게 하세요?</p>',
  createdAt: at,
  lastModified: new Date('2026-12-02T09:00:00.000Z'),
  authorName: '봄날의정원',
  path: '/post/abc123',
  board: { label: '40대', href: '/community/40s' },
}
const comments = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `이웃${i}`, content: `저도 그래요 ${i}`, createdAt: new Date(at.getTime() + (i + 1) * 60_000) }))

console.log('\n1. 필수 칸')
const full = buildPostStructuredData({ ...base, commentCount: 12, comments })
check('댓글 12 글 — 유효', problems(full).length === 0, problems(full).join(' · '))
const posting = full[0]!
check(`댓글은 위에서 ${STRUCTURED_COMMENTS_MAX}개까지 · 순서 그대로`, Array.isArray(posting.comment) && (posting.comment as Json[]).length === STRUCTURED_COMMENTS_MAX && (posting.comment as Json[])[0]?.text === '저도 그래요 0')
check('본문은 태그를 뺀 요약', posting.text === '밤마다 두세 번 깨요. 다들 어떻게 하세요?', String(posting.text))
check('dateModified = 넘긴 수정일(글 · 마지막 공개 댓글)', posting.dateModified === '2026-12-02T09:00:00.000Z')
check('이동 경로 = 홈 › 게시판 › 글', JSON.stringify((full[1]!.itemListElement as Json[]).map((i) => i.name)) === JSON.stringify(['홈', '40대', base.title]))

console.log('\n2. 댓글 0 · 실제 값')
const zero = buildPostStructuredData({ ...base, lastModified: at, commentCount: 0, comments: [] })
check('댓글 0 글도 유효(comment 빈 배열 · 수 0)', problems(zero).length === 0 && (zero[0]!.comment as unknown[]).length === 0 && zero[0]!.commentCount === 0, problems(zero).join(' · '))
const real = buildPostStructuredData({ ...base, commentCount: 3, comments: comments.slice(0, 3) })
check('댓글 수 = 넘긴 실제 값(3) · 통계 칸도 같은 값', real[0]!.commentCount === 3 && (real[0]!.interactionStatistic as Json).userInteractionCount === 3)
const imageOnly = buildPostStructuredData({ ...base, content: '<p><img src="/x.png"></p>', commentCount: 0, comments: [] })
check('글자 없는 본문(사진만) — text 는 제목으로 채운다(필수 칸이 비지 않는다)', imageOnly[0]!.text === base.title)

console.log('\n3. 스크립트 닫힘')
const evil = serializeJsonLd(buildPostStructuredData({ ...base, title: '</script><script>alert(1)</script>', commentCount: 1, comments: [{ id: 'e', name: '나</script>', content: '<b>x</b>', createdAt: at }] }))
check('직렬화 결과에 `<` 가 없다', !evil.includes('<'))
check('되읽으면 원래 글자', (JSON.parse(evil) as Json[])[0]!.headline === '</script><script>alert(1)</script>')

console.log('\n4. 변이 — 검사기가 빠진 칸을 잡는가')
const drop = (path: string[]) => {
  const copy = JSON.parse(JSON.stringify(full)) as Json[]
  let node: Json = copy[path[0] === 'crumb' ? 1 : 0]!
  for (const key of path.slice(1, -1)) node = (Array.isArray(node) ? (node as unknown as Json[])[Number(key)] : node[key]) as Json
  delete node[path.at(-1)!]
  return copy
}
const cases: [string, string[]][] = [
  ['글 author', ['post', 'author']],
  ['글 datePublished', ['post', 'datePublished']],
  ['글 text', ['post', 'text']],
  ['글 dateModified', ['post', 'dateModified']],
  ['댓글 author', ['post', 'comment', '0', 'author']],
  ['댓글 datePublished', ['post', 'comment', '0', 'datePublished']],
  ['댓글 text', ['post', 'comment', '0', 'text']],
  ['이동 경로 칸', ['crumb', 'itemListElement']],
]
for (const [label, path] of cases) check(`${label} 를 지운 사본 → 잡힘`, problems(drop(path)).length > 0)

console.log(`\n구조화 데이터 검사 — pass=${pass} fail=${fail}`)
if (fail > 0) process.exit(1)
