import { SITE } from '@/lib/brand'
import { prisma } from '@/lib/prisma'
import { countSitemapFiles, parseSitemapFileParam, renderUrlset, sitemapFileEntries } from '@/lib/sitemap-files'

/**
 * `/sitemap/<번호>.xml` — sitemap 파일 하나. 0 번은 홈 · 매거진 · 목록 줄 + 글, 1 번부터는 글만.
 * 🔴 파일 1개일 때 0.xml 은 301 → `/sitemap.xml`(그 내용이 거기서 나간다 · SITE.url 기준 절대 주소 — vercel.app 이 새지 않게).
 * 🔴 목차에 없는 번호 · 꼴이 아닌 주소는 404 — 빈 파일을 200 으로 내지 않는다.
 */
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: { file: string } }): Promise<Response> {
  const id = parseSitemapFileParam(params.file)
  const files = id === null ? 0 : await countSitemapFiles(prisma)
  if (id === 0 && files === 1) {
    return Response.redirect(new URL('/sitemap.xml', SITE.url), 301)
  }
  if (id === null || id >= files) {
    return new Response('Not Found', { status: 404 })
  }
  return new Response(renderUrlset(await sitemapFileEntries(prisma, id)), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  })
}
