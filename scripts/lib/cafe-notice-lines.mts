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
 *
 * 🔴 **회차를 넘는 기억 — 공지 줄 해시**(12-05 · 미즈넷 고정 문구가 본문 8편 중 2편에 남았다).
 *    회차당 본문이 2~3편이면 「두 편 이상」을 못 채운다. 그래서 회차 규칙으로 걸린 줄의 **해시**(글자 저장 0)를 카페별 장부에 이어 쓰고,
 *    다음 회차는 배운 해시도 공지로 본다(`stripCafeNoticeLinesWithBook`). 🔴 되먹임 막기 — 해시는 **서로 다른 두 회차**에서
 *    회차 규칙으로 걸렸을 때만 배운다(첫 회차는 후보) · 「마지막 본 날」은 회차 규칙으로 다시 걸렸을 때만 바뀐다(해시로만 지운 줄은 안 바뀜) ·
 *    30일 지나면 지운다 · 최대 200. 해시는 말투 근거의 소금(`SORAN_VOICE_EVIDENCE_SALT`)으로 만든 HMAC 앞 16자다 — 소금이 없으면 장부를 쓰지 않는다.
 */
import { createHmac } from 'node:crypto'

/** 🔴 공지로 보는 비율 — 최근 본문 가운데 이만큼 이상에 같은 줄이 있으면 공지다 */
export const NOTICE_LINE_SHARE = 0.3

/**
 * 줄 열쇠 — 앞뒤 공백과 **보이지 않는 글자**(폭 없는 공백 · BOM)를 걷고, 🔴 **줄 안의 공백 종류(NBSP · 전각 공백 등 `\s`)를
 *    보통 공백 하나로 맞춘다**(12-05 — 같은 공지가 공백 종류만 달라 다른 줄로 셌다). 다 걷고 비면 글자 줄이 아니다 —
 *    공지로 세지도 지우지도 않는다. 네이버 스마트에디터는 빈 문단을 `U+200B` 한 글자 줄로 남긴다(10-07 로컬 얇은 파일 실측
 *    16편 중 10편) — 그 줄을 공지로 지우면 문단 사이가 붙는다. 그 글자 자체는 뒤의 마스킹(`maskSensitive`)이 지워 빈 줄로 남긴다.
 */
export const lineKey = (line: string): string => line.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim()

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

// ─────────────────────────────────────────────────────────
// 회차를 넘는 기억 — 공지 줄 해시 장부 (12-05)
// ─────────────────────────────────────────────────────────

/** 배운 해시가 회차 규칙으로 다시 걸리지 않고 이만큼 지나면 지운다 */
export const NOTICE_HASH_TTL_DAYS = 30
/** 카페 하나의 장부 상한 — 넘치면 마지막 본 날이 오래된 것부터 버린다 */
export const NOTICE_HASH_MAX = 200
/** 해시로 배우려면 회차 규칙으로 걸린 **서로 다른 회차** 수 */
export const NOTICE_HASH_LEARN_RUNS = 2

/** 장부 한 줄 — 🔴 줄 글자는 없다. 해시 · 걸린 회차 id(최대 2) · 날짜만 */
export type NoticeHashEntry = { hash: string; runs: string[]; firstSeen: string; lastSeen: string }
export type NoticeHashBook = { v: 1; entries: NoticeHashEntry[] }

export const emptyNoticeBook = (): NoticeHashBook => ({ v: 1, entries: [] })

/** 줄 열쇠의 HMAC 앞 16자 */
export function noticeLineHash(key: string, salt: string): string {
  return createHmac('sha256', salt).update(`cafe-notice-line\u0000${key}`, 'utf8').digest('hex').slice(0, 16)
}

const learned = (e: NoticeHashEntry): boolean => new Set(e.runs).size >= NOTICE_HASH_LEARN_RUNS

/** 장부 모양이 맞는가 — 못 읽거나 모양이 틀리면 빈 장부로 시작한다(배운 해시 0 · 회차 규칙은 그대로 돈다) */
export function parseNoticeBook(raw: unknown): NoticeHashBook {
  const r = raw as { v?: unknown; entries?: unknown }
  if (r === null || typeof r !== 'object' || r.v !== 1 || !Array.isArray(r.entries)) return emptyNoticeBook()
  const entries = r.entries.filter((e): e is NoticeHashEntry => {
    const x = e as Partial<NoticeHashEntry>
    return typeof x?.hash === 'string' && /^[0-9a-f]{16}$/.test(x.hash) && Array.isArray(x.runs) && x.runs.every((id) => typeof id === 'string')
      && typeof x.firstSeen === 'string' && typeof x.lastSeen === 'string' && Number.isFinite(Date.parse(x.lastSeen))
  })
  return { v: 1, entries }
}

/**
 * 🔴 **공지 줄 걷기 + 장부 갱신** — 회차 규칙(`noticeLinesOf`)에 걸린 줄과 **배운 해시**에 걸린 줄을 지운다.
 *    장부는 회차 규칙으로 걸린 줄로만 자란다: 처음 보면 후보(회차 1) · 다른 회차에서 다시 걸리면 배움(회차 2) · 그때마다 `lastSeen` 갱신.
 *    해시로만 지운 줄은 장부를 바꾸지 않는다 — 그래서 30일 동안 회차 규칙에 다시 걸리지 않으면 사라진다.
 *    소금이 없으면(`salt === null`) 옛 동작 그대로이고 장부는 null 이다(쓰지 않는다).
 */
export function stripCafeNoticeLinesWithBook(
  items: readonly NoticeSource[],
  book: NoticeHashBook | null,
  ctx: { salt: string | null; runId: string; now: Date },
  share: number = NOTICE_LINE_SHARE,
): { bodies: string[]; noticeLineKinds: number; removedLines: number; removedByHash: number; book: NoticeHashBook | null } {
  const runNotice = noticeLinesOf(items, share)
  if (ctx.salt === null) {
    const plain = stripCafeNoticeLines(items, share)
    return { ...plain, removedByHash: 0, book: null }
  }
  const salt = ctx.salt
  const nowIso = ctx.now.toISOString()
  const ttlMs = NOTICE_HASH_TTL_DAYS * 86_400_000
  const kept = (book ?? emptyNoticeBook()).entries.filter((e) => ctx.now.getTime() - Date.parse(e.lastSeen) <= ttlMs)
  const learnedHashes = new Set(kept.filter(learned).map((e) => e.hash))

  let removedLines = 0
  let removedByHash = 0
  const bodies = items.map((it) => {
    let removed = 0
    const out = it.body.split('\n').filter((line) => {
      const key = lineKey(line)
      if (key === '') return true
      const byRun = runNotice.has(key)
      const byHash = !byRun && learnedHashes.has(noticeLineHash(key, salt))
      if (byRun || byHash) {
        removed += 1
        if (byHash) removedByHash += 1
        return false
      }
      return true
    })
    removedLines += removed
    return removed === 0 ? it.body : out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  })

  // 🔴 장부는 회차 규칙으로 걸린 줄로만 자란다 — 해시로 지운 줄은 손대지 않는다(되먹임 없음)
  const byHash = new Map(kept.map((e) => [e.hash, { ...e, runs: [...e.runs] }]))
  for (const key of runNotice) {
    const h = noticeLineHash(key, salt)
    const e = byHash.get(h)
    if (e === undefined) { byHash.set(h, { hash: h, runs: [ctx.runId], firstSeen: nowIso, lastSeen: nowIso }); continue }
    if (!e.runs.includes(ctx.runId)) e.runs = [...e.runs, ctx.runId].slice(-NOTICE_HASH_LEARN_RUNS)
    e.lastSeen = nowIso
  }
  const entries = [...byHash.values()]
    .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen) || (a.hash < b.hash ? -1 : 1))
    .slice(0, NOTICE_HASH_MAX)
  return { bodies, noticeLineKinds: runNotice.size, removedLines, removedByHash, book: { v: 1, entries } }
}
