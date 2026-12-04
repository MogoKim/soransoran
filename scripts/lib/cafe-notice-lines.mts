/**
 * 카페 공지 줄 걷기 — **side effect 가 없는 순수 함수만** 둔다 (12-03 지문 밤 · 모든 카페)
 *
 * 🔴 규칙 한 줄 — **그 카페의 최근 본문 N편 가운데 30% 이상에 똑같이 나오는 줄**은 글쓴이의 말이 아니라 카페가 붙인 공지다.
 *    그 줄만 지운다. 글은 버리지 않는다.
 *
 * 🔴 왜 낱말 · 모양이 아니라 "되풀이" 인가
 *    앞판(`stripCafeNotice`)은 우나어의 `💗…💗` 꼴 하나만 알았다 — 카페가 늘 때마다 꼴을 하나씩 더해야 했고,
 *    수집 본문에는 아예 걸리지 않았다(학습용 한 곳만 썼다). 공지는 카페마다 모양이 다르지만
 *    **같은 카페의 여러 글에 글자 그대로 되풀이된다**는 점은 같다. 그 하나만 본다.
 *
 * 🔴 "똑같이 나오는 줄" 은 **두 편 이상**에 나와야 한다 — 한 편에만 있는 줄은 되풀이가 아니다
 *    (본문이 세 편 이하면 30% 가 한 편이 되어 모든 줄이 걸린다). 줄은 앞뒤 공백 · 보이지 않는 글자만 걷고 견준다.
 * 🔴 원문의 다른 줄은 한 글자도 바꾸지 않는다 — 오타 · 줄바꿈 · 이모티콘은 자산이다.
 */

/** 🔴 공지로 보는 비율 — 최근 본문 가운데 이만큼 이상에 같은 줄이 있으면 공지다 */
export const NOTICE_LINE_SHARE = 0.3

/**
 * 줄 열쇠 — 앞뒤 공백과 **보이지 않는 글자**(폭 없는 공백 · BOM)를 걷는다. 다 걷고 비면 글자 줄이 아니다 —
 *    공지로 세지도 지우지도 않는다. 네이버 스마트에디터는 빈 문단을 `U+200B` 한 글자 줄로 남긴다(10-07 로컬 얇은 파일 실측
 *    16편 중 10편) — 그 줄을 공지로 지우면 문단 사이가 붙는다.
 */
const lineKey = (line: string): string => line.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim()

/** 본문 하나 — `id` 는 그 글의 원문 id 다. 같은 글이 묶음에 두 번 들어와도 한 편으로 센다 */
export type NoticeSource = { id: string; body: string }

/**
 * 공지 줄 — 본문 묶음(같은 카페의 최근 본문)에서 `NOTICE_LINE_SHARE` 이상 · 두 편 이상에 똑같이 나온 줄.
 *    🔴 편은 **글 id** 로 센다 — 같은 글을 두 번 담은 묶음(9-07 로컬 얇은 파일 실측: 4줄 중 2글)에서 그 글의 모든 줄이
 *    "두 편에 나온 줄" 이 되어 본문이 통째로 지워졌다. 한 글 안에서 같은 줄이 여러 번 나와도 한 번으로 센다.
 */
export function noticeLinesOf(items: readonly NoticeSource[], share: number = NOTICE_LINE_SHARE): Set<string> {
  const byId = new Map<string, Set<string>>()
  for (const it of items) {
    const lines = byId.get(it.id) ?? new Set<string>()
    for (const l of it.body.split('\n').map(lineKey)) if (l !== '') lines.add(l)
    byId.set(it.id, lines)
  }
  const seen = new Map<string, number>()
  for (const lines of byId.values()) for (const l of lines) seen.set(l, (seen.get(l) ?? 0) + 1)
  const need = Math.max(2, share * byId.size)
  return new Set([...seen].filter(([, n]) => n >= need).map(([l]) => l))
}

/** 본문 하나에서 공지 줄을 지운다 — 지운 자리에 생긴 세 줄 이상 빈 줄은 두 줄로 줄이고 앞뒤 공백을 다듬는다 */
export function stripNoticeLines(body: string, notice: ReadonlySet<string>): { text: string; removed: number } {
  if (notice.size === 0) return { text: body, removed: 0 }
  let removed = 0
  const kept = body.split('\n').filter((line) => {
    const hit = notice.has(lineKey(line))
    if (hit) removed += 1
    return !hit
  })
  if (removed === 0) return { text: body, removed: 0 }
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed }
}

/** 같은 카페의 본문 묶음을 한 번에 — 공지 줄을 찾고 본문마다 지운다. 순서는 그대로다 */
export function stripCafeNoticeLines(items: readonly NoticeSource[], share: number = NOTICE_LINE_SHARE): {
  bodies: string[]
  /** 공지로 본 줄 종류 수 */
  noticeLineKinds: number
  /** 본문들에서 지운 줄 수 합 */
  removedLines: number
} {
  const notice = noticeLinesOf(items, share)
  let removedLines = 0
  const out = items.map((it) => {
    const r = stripNoticeLines(it.body, notice)
    removedLines += r.removed
    return r.text
  })
  return { bodies: out, noticeLineKinds: notice.size, removedLines }
}
