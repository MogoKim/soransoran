/**
 * `/llms.txt` — 사이트 한 줄 소개 · 주요 영역 주소 · sitemap · RSS 주소.
 *
 * 🔴 소개 문구는 brand.ts 의 SITE 정본을 그대로 쓴다 — 여기서 새 문구를 짓지 않는다.
 * 🔴 게시판 주소는 sitemap 이 싣는 목록(INDEXABLE_LIST_BOARDS · 전체글)과 같다 — noindex 목록을 알리지 않는다.
 * 🔴 매거진은 게시판이 아니라 콘텐츠 영역 · 전체글은 모아보기다(IA 정본). 따로 적는다.
 */
import { SITE } from '@/lib/brand'
import { ALL_POSTS_OPEN, getBoardBySlug } from '@/lib/board-registry'
import { INDEXABLE_LIST_BOARDS } from '@/lib/list-index'
import { RSS_PATH } from '@/lib/search-targets'

export function renderLlmsTxt(): string {
  const all = ALL_POSTS_OPEN ? getBoardBySlug('all') : undefined
  const link = (b: { label: string; href: string }) => `- [${b.label}](${SITE.url}${b.href})`
  return [
    `# ${SITE.name}`,
    '',
    `> ${SITE.description}`,
    '',
    // 전환 스위치 꺼짐이면 색인하는 목록이 없다 — 칸째 뺀다. 전체글은 게시판이 아니라 모아보기다(IA 정본)
    ...(INDEXABLE_LIST_BOARDS.length > 0 ? ['## 게시판', '', ...INDEXABLE_LIST_BOARDS.map(link), ''] : []),
    ...(all ? ['## 모아보기', '', link(all), ''] : []),
    '## 매거진',
    '',
    `- [매거진](${SITE.url}/magazine)`,
    '',
    '## 주소 목록',
    '',
    `- [sitemap](${SITE.url}/sitemap.xml)`,
    `- [RSS](${SITE.url}${RSS_PATH})`,
    '',
  ].join('\n')
}
