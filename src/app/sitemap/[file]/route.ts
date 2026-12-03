import { prisma } from '@/lib/prisma'
import { countSitemapFiles, parseSitemapFileParam, renderUrlset, sitemapFileEntries } from '@/lib/sitemap-files'

/**
 * `/sitemap/<번호>.xml` — sitemap 파일 하나. 0 번은 홈 · 매거진 · 목록 줄 + 글, 1 번부터는 글만.
 * 🔴 목차에 없는 번호 · 꼴이 아닌 주소는 404 — 빈 파일을 200 으로 내지 않는다.
 */
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: { file: string } }): Promise<Response> {
  const id = parseSitemapFileParam(params.file)
  if (id === null || id >= (await countSitemapFiles(prisma))) {
    return new Response('Not Found', { status: 404 })
  }
  return new Response(renderUrlset(await sitemapFileEntries(prisma, id)), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  })
}
