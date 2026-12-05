import { prisma } from '@/lib/prisma'
import { loadRssItems, renderRss } from '@/lib/rss'

/**
 * `/rss.xml` — 검색에 내보내는 글 최신 50편(src/lib/rss.ts).
 * 색인 스위치가 꺼져 있으면 빈 채널이다. DB 를 못 읽어도 빈 채널을 200 으로 낸다(sitemap 과 같이 피드는 늘 열린다).
 */
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  let items: Awaited<ReturnType<typeof loadRssItems>> = []
  try {
    items = await loadRssItems(prisma)
  } catch {
    /* 빈 채널 */
  }
  return new Response(renderRss(items), {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      // 피드 수집기가 자주 묻는다 — 5분은 가장자리에서 답한다
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=300',
    },
  })
}
