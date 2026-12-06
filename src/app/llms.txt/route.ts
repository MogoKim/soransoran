import { renderLlmsTxt } from '@/lib/llms-txt'

/**
 * `/llms.txt` — 사이트 소개 · 주요 영역 · sitemap · RSS 주소(src/lib/llms-txt.ts).
 * DB 를 읽지 않는 고정 텍스트다.
 */
export function GET(): Response {
  return new Response(renderLlmsTxt(), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
