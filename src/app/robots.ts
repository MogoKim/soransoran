import type { MetadataRoute } from 'next'
import { SITE } from '@/lib/brand'
import { prisma } from '@/lib/prisma'
import { isIndexingAllowed } from '@/lib/search-targets'
import { countSitemapFiles, sitemapFileUrl } from '@/lib/sitemap-files'

/**
 * 요청마다 낸다 — sitemap 파일 수(글 수)를 읽는다. `/sitemap.xml` 라우트와 같은 순간의 파일 수를 봐야
 * 2개로 넘어가는 날 robots 의 파일 줄과 목차가 어긋나지 않는다. 빌드 때 DB 를 읽지 않는다.
 */
export const dynamic = 'force-dynamic'

/**
 * robots
 *
 * 🔴 preview 기간에는 색인을 막는다.
 *    미완성 사이트를 검색엔진이 먼저 보면 초기 신뢰가 깎인다.
 *    production 배포일(go 판정 후)에 SORAN_ALLOW_INDEXING=true 로 해제한다.
 *
 * 🔴 우나어의 robots 를 복사하지 않았다.
 *    우나어에는 googleBot 전용 noindex(E0 정책)가 있으나
 *    소란소란은 그 정책의 대상이 아니다. 단순하게 유지한다.
 *
 * 🔴 sitemap 줄 — 파일 1개면 `/sitemap.xml` 하나(urlset) · 2개 이상이면 `/sitemap.xml`(목차) + 파일마다 한 줄.
 *    구글은 목차 아래를 따라오지 않은 적이 있다(2026-12-04~12-18) — robots 의 줄은 직접 읽는다(sitemap-files.ts).
 *    DB 를 못 읽으면 `/sitemap.xml` 하나(robots 는 늘 200).
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  // 같은 스위치를 RSS · IndexNow 가 읽는다(search-targets.ts)
  const allowIndexing = isIndexingAllowed()

  if (!allowIndexing) {
    return { rules: [{ userAgent: '*', disallow: '/' }] }
  }

  const root = `${SITE.url}/sitemap.xml`
  // countSitemapFiles 는 DB 를 못 읽으면 1 을 낸다(안에서 try/catch) — 그때 루트 하나
  const files = await countSitemapFiles(prisma)

  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/', '/admin/'] }],
    sitemap: files === 1 ? root : [root, ...Array.from({ length: files }, (_, id) => sitemapFileUrl(id))],
  }
}
