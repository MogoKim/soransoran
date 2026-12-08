import sanitize from 'sanitize-html'
import { isHtmlContent } from './post-content-format'

/**
 * 본문에서 글자만 뽑는다 — 길이 검사·미리보기·description · 자동 댓글 입력 요약 용.
 *
 * 🔴 post-html.ts 에서 떼어 냈다(2026-12-06). 그쪽은 `server-only` 를 import 한다.
 *    운영 러너(launchd)는 `npx tsx` 를 tsconfig 지정 없이 돌려 `server-only` 를 풀지 못한다 —
 *    댓글 러너가 post-html 을 부르면 MODULE_NOT_FOUND 로 회차가 통째로 죽는다(12-06 탐침).
 *    그래서 함수 하나를 그대로 옮기고 post-html 은 다시 내보내기만 한다. 웹 쪽 동작은 같다.
 *
 * 🔴 길이·금칙어를 HTML 그대로 재면 안 된다.
 *    이미지 URL 하나가 100 자를 넘어 사진 몇 장이면 5000 자 상한에 걸리고,
 *    content-guard 의 URL 개수 판정(3개)은 사진 세 장에서 "링크가 너무 많습니다" 가 된다.
 *    사람이 쓴 글자만 세는 것이 원래 의도다.
 *
 * 🔴 평문은 손대지 않고 그대로 돌려준다 — 평문 글의 댓글 입력은 바이트까지 예전과 같다.
 */
export function postContentToText(content: string): string {
  if (!isHtmlContent(content)) return content
  return sanitize(
    // 🔴 블록 태그를 먼저 공백으로 바꾼다.
    //    그냥 태그를 떼면 "<p>첫 문단</p><p>둘째 문단</p>" 이 "첫 문단둘째 문단" 이 된다 —
    //    목록 미리보기에서 문장이 붙어 읽히지 않는다. 실제로 그렇게 나왔다.
    content.replace(/<\/(?:p|div|h[1-6]|li|blockquote)>|<br\s*\/?>/gi, ' '),
    { allowedTags: [], allowedAttributes: {} },
  )
    // 🔴 &amp; 를 마지막에 푼다. 먼저 풀면 "&amp;lt;" 가 "&lt;" 를 거쳐 "<" 가 된다.
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}
