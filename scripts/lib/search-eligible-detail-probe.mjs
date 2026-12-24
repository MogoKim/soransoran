/**
 * 글 상세 표면 탐침 — scripts/search-eligible-db-check.mts 가 자식 프로세스로 부른다(격리 DB 전용).
 *
 * 글 id 들을 받아, 상세 라우트가 실제로 쓰는 두 함수(queries/posts loadPostDetail · post-detail-route postDetailMetadataOf)로
 * robots · description · og:title · canonical · JSON-LD 조건(isSearchIndexable · PostStructuredData 와 같은 술어)을 JSON 한 줄로 낸다.
 *
 * 🔴 왜 .mjs 자식인가 — 상세 쪽 모듈은 auth(next-auth) · Next 를 import 한다. ops 타입검사(tsconfig.ops.json)에 그 타입이
 *    들어오면 Next 전역 타입(ProcessEnv.NODE_ENV 필수)이 상관없는 스크립트 수십 개를 깨뜨린다(2026-12-24 실측 109건).
 *    그래서 타입검사 밖의 JS 자식이 실제 모듈을 그대로 불러 결과만 넘긴다 — 판정 사본을 만들지 않는다.
 * 🔴 세션 없이 부른다 — 차단 목록 [](손님 관점) · getPostDetail 이 세션에서 읽는 값만 빠진다.
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/lib/search-eligible-detail-probe.mjs <postId> [<postId> …]
 */
import { PrismaClient } from '@prisma/client'
import { loadPostDetail } from '../../src/lib/queries/posts.ts'
import { postDetailMetadataOf } from '../../src/lib/post-detail-route.ts'
import { isSearchIndexable } from '../../src/lib/post-visibility.ts'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

const prisma = new PrismaClient()
const out = {}
try {
  for (const id of process.argv.slice(2)) {
    const detail = await loadPostDetail(prisma, id, [])
    if (!detail) {
      out[id] = null
      continue
    }
    const m = postDetailMetadataOf(detail)
    const robots = m.robots && typeof m.robots === 'object' ? `${m.robots.index ? 'index' : 'noindex'},${m.robots.follow ? 'follow' : 'nofollow'}` : String(m.robots)
    out[id] = {
      robots,
      description: typeof m.description === 'string' && m.description.length > 0,
      ogTitle: m.openGraph?.title === detail.post.title,
      canonical: Boolean(m.alternates?.canonical),
      jsonLd: isSearchIndexable(detail.post),
    }
  }
  console.log(JSON.stringify(out))
} finally {
  await prisma.$disconnect()
}
