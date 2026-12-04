import { indexNowKey } from '@/lib/indexnow'

/**
 * `/indexnow-key.txt` — IndexNow 키 확인 파일. 제출 때 keyLocation 이 이 주소다.
 * 키(env INDEXNOW_KEY)가 없거나 꼴이 틀리면 404 — 빈 200 을 내지 않는다.
 */
export const dynamic = 'force-dynamic'

export function GET(): Response {
  const key = indexNowKey()
  if (!key) return new Response('Not Found', { status: 404 })
  return new Response(key, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
