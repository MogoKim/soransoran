import { prisma } from '@/lib/prisma'
import { renderSitemapRoot } from '@/lib/sitemap-files'

/**
 * `/sitemap.xml` — 파일 1개면 urlset · 2개 이상이면 목차(`/sitemap/<번호>.xml` · 판단은 sitemap-files.ts 의 renderSitemapRoot).
 * 🔴 robots.txt 와 검색 콘솔(구글 12-04 · 네이버 08-28)이 이 주소를 들고 있다 — 주소를 옮기지 않는다.
 * 요청마다 DB 를 읽는다(글 수가 파일 수를 정한다).
 */
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return new Response(await renderSitemapRoot(prisma), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  })
}
