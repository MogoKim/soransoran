import { prisma } from '@/lib/prisma'
import { countSitemapFiles, renderSitemapIndex } from '@/lib/sitemap-files'

/**
 * `/sitemap.xml` — sitemap 목차. 파일(`/sitemap/<번호>.xml`)마다 글 5,000 편까지다(sitemap-files.ts).
 * 🔴 robots.txt 와 검색 콘솔이 이 주소를 들고 있다 — 주소를 옮기지 않는다.
 * 요청마다 DB 를 읽는다(글 수가 파일 수를 정한다).
 */
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const files = await countSitemapFiles(prisma)
  return new Response(renderSitemapIndex(files), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  })
}
