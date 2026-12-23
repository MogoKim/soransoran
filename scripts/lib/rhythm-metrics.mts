/**
 * 하루 글 · 댓글 **리듬 지표** — 🔴 순수 함수뿐. DB · 시계 · 네트워크 · 파일 0 (리듬 3판 S6 · W3)
 *
 * 관측 명령(`ops:rhythm` — 운영 DB 읽기)과 재생 명령(`ops:rhythm-replay` — 입력 JSON)이 **같은 집계**를 쓴다.
 * 두 명령의 숫자가 다른 집계에서 나오면 「재생이 실제와 다르다」와 「집계가 다르다」를 가를 수 없다.
 *
 * · 사람이 읽는 시각은 전부 KST 다(UTC ms + 9시간 · `Date` 의 로컬 시간대를 쓰지 않는다).
 * · 새벽 창은 존재 곡선의 새벽 창과 같다(`PRESENCE_DAWN_HOURS` = 01:00~05:59 · 12-17 실측 `measure/night-seats` 와 같은 창).
 *   새벽 비중의 기대치는 손 숫자가 아니라 표 파일에서 계산한다(`presenceDawnShare()` = Σp(h)/N).
 * · 이 파일의 통과선(`RHYTHM_PASS_LINES`)은 3판 §7 표를 옮긴 것이다. 아무것도 막지 않는다 — 관측 명령이 나란히 보여 줄 뿐이다.
 *   🔴 통과선을 바꿀 때는 설계 문서를 먼저 고친다.
 * · 모르는 값은 `null` 로 둔다. 0 으로 적지 않는다(미관측은 미관측).
 */
import { otherVoicesMaxOf, threadPlanOf, threadSizeOf } from '../../src/lib/persona-thread-plan'
import { PRESENCE_DAWN_HOURS, presenceDawnShare } from '../../src/lib/persona-presence-table'
import { THREAD_DEADLINE_MS, type ThreadSource } from '../../src/lib/persona-thread-target'
import { tallyOf, type LedgerEntry } from '../../src/lib/llm-ledger'

export const MIN_MS = 60_000
export const HOUR_MS = 60 * MIN_MS
const DAY_MS = 24 * HOUR_MS
const KST_OFFSET_MS = 9 * HOUR_MS

/** KST 시(0~23) */
export const kstHourOf = (ms: number): number => Math.floor(((((ms + KST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS) / HOUR_MS)
/** KST `HH:MM` */
export const kstHmOf = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(11, 16)
/** KST `YYYY-MM-DD HH:MM` */
export const kstStampOf = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')

/** KST 하루 [00:00, 24:00) — 모양이 틀리거나 없는 날짜면 null */
export function kstDayRangeOf(date: string): { fromMs: number; toMs: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const fromMs = Date.parse(`${date}T00:00:00+09:00`)
  if (!Number.isFinite(fromMs) || new Date(fromMs + KST_OFFSET_MS).toISOString().slice(0, 10) !== date) return null
  return { fromMs, toMs: fromMs + DAY_MS }
}

// ─────────────────────────────────────────────────────────
// 재는 법(정의) — 규칙이 아니라 숫자를 세는 칸이다
// ─────────────────────────────────────────────────────────

/** 공개 뒤 시차 누적 비중을 재는 눈금 — 3판 §3 S3 의 곡선 눈금과 같다 */
export const LAG_MARKS_MS: readonly number[] = [30 * MIN_MS, HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS, 4 * HOUR_MS, 6 * HOUR_MS, 8 * HOUR_MS]
/** 「공개 2시간 안 댓글」(§7) */
export const WITHIN_2H_MS = 2 * HOUR_MS
/** 「첫 댓글 10분 안」(§7) */
export const FIRST_COMMENT_FAST_MS = 10 * MIN_MS
/** 「6~8시 댓글」(§7) — KST 06:00~07:59 */
export const MORNING_FROM_KST_HOUR = 6
export const MORNING_TO_KST_HOUR = 8
/**
 * 「5분 간격으로 붙은 글 쌍」 — 이웃한 두 공개 글의 간격이 이 값 **미만**이면 센다.
 *    발행 자리는 5분 격자다. 실제 공개 시각에는 러너 지연이 붙으므로 5분 격자와 10분 격자의 가운데(7분 30초)로 가른다.
 */
export const CLOSE_PAIR_GAP_MS = 7.5 * MIN_MS
/** 「60분 넘는 공백」(3판 S1) — 이웃한 두 공개 글의 간격이 이 값을 넘으면 센다 */
export const LONG_GAP_MS = 60 * MIN_MS
/** 글당 댓글 수 분포의 끝 칸 — 이 수 이상은 한 칸(`12+`)으로 센다(계획 최대와 같은 값이지만 관측 칸이라 따로 둔다) */
export const PER_POST_TOP_BUCKET = 12

/** 새벽 창(KST 01:00~05:59) — 존재 곡선 표와 같은 창 */
export const isDawnHour = (h: number): boolean => PRESENCE_DAWN_HOURS.includes(h)

// ─────────────────────────────────────────────────────────
// 집계
// ─────────────────────────────────────────────────────────

/** 집계에 드는 글 — 제목 · 본문 없음 */
export type RhythmPost = {
  id: string
  /** 공개 시각(UTC ms) — 운영은 `publishAt ?? createdAt`(러너와 같은 판독) */
  publishedAtMs: number
  /** 계획 크기의 재료(`threadSizeOf`) — 원천 댓글 수 · 모름 null · 실회원 글 표지 */
  source: ThreadSource
  /** 글쓴 Persona — 모르면 null(그때 「타인 3명」은 판독 불가) */
  authorPersonaId: string | null
}
/** 살아 있는 Persona 댓글 하나 — 본문 · 이름 없음 */
export type RhythmComment = { postId: string; atMs: number; personaId: string | null }

export type RhythmInput = {
  posts: readonly RhythmPost[]
  /** `posts` 에 달린 살아 있는 Persona 댓글 전부(그날 밖에 달린 것 포함) — 시차 · 글당 수 · 계획 대비 · 첫 댓글의 재료 */
  postComments: readonly RhythmComment[]
  /** 시간대별 · 새벽 · 하루 합을 셀 Persona 댓글 시각(운영: 그날 KST 하루에 달린 Persona 댓글 전부 — 어느 글이든) */
  hourCommentMs: readonly number[]
  /** 읽은 시각 — 대화 마감(공개 + `THREAD_DEADLINE_MS`)이 이 시각 전이면 「닫힌 글」이다 */
  readAtMs: number
}

export type RhythmMetrics = {
  postsByHour: number[]
  commentsByHour: number[]
  commentTotal: number
  /** 새벽(01:00~05:59) 댓글 수 · 비중(댓글 0 이면 null) */
  nightCount: number
  nightShare: number | null
  morningShare: number | null
  busiest: { hour: number; count: number } | null
  /** 공개 뒤 시차 누적 비중(눈금 `LAG_MARKS_MS`) — 글에 달린 댓글이 0 이면 null */
  lagShares: { markMs: number; share: number }[] | null
  within2hShare: number | null
  /** 글당 Persona 댓글 수(글 순서대로) */
  perPostCounts: number[]
  /** 칸 → 편수. 칸은 '0' · '1' … '11' · '12+' */
  perPostDist: { bucket: string; posts: number }[]
  perPostMedian: number | null
  perPostMean: number | null
  onePosts: number
  zeroPosts: number
  /** 계획 대비 — 글마다 `threadSizeOf` 로 다시 세운 계획 크기의 합과 실제 합 */
  planned: number
  actual: number
  attainment: number | null
  /** 대화 마감이 지난 글만 — 단계 증거의 분모와 같은 범위 */
  closedPosts: number
  openPosts: number
  closedPlanned: number
  closedActual: number
  closedAttainment: number | null
  /** 「타인 3명」 — 닫힌 글 중 계획이 타인 3명을 세울 수 있는 글(`otherVoicesMaxOf` ≥ 3) · 그중 글쓴이 아닌 Persona 3명 이상. 판독 불가면 null */
  voiceable: number | null
  voices: number | null
  /** 첫 댓글까지 — 10분 안 편수 / 전체 글 · 첫 댓글이 있는 글의 중앙(분) */
  firstFast: number
  firstTotal: number
  firstMedianMin: number | null
  /** 이웃한 공개 글 간격 */
  closePairs: number
  longGaps: number
  maxGapMin: number | null
}

const share = (n: number, d: number): number | null => (d > 0 ? n / d : null)
export const medianOf = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export function rhythmMetricsOf(input: RhythmInput): RhythmMetrics {
  const posts = [...input.posts].sort((a, b) => a.publishedAtMs - b.publishedAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const postsByHour = Array<number>(24).fill(0)
  for (const p of posts) postsByHour[kstHourOf(p.publishedAtMs)]! += 1
  const commentsByHour = Array<number>(24).fill(0)
  for (const ms of input.hourCommentMs) commentsByHour[kstHourOf(ms)]! += 1
  const commentTotal = input.hourCommentMs.length
  const sumHours = (pred: (h: number) => boolean): number => commentsByHour.reduce((a, n, h) => a + (pred(h) ? n : 0), 0)
  const nightCount = sumHours(isDawnHour)
  const morning = sumHours((h) => h >= MORNING_FROM_KST_HOUR && h < MORNING_TO_KST_HOUR)
  const busiestHour = commentTotal === 0 ? null : commentsByHour.reduce((best, n, h) => (n > commentsByHour[best]! ? h : best), 0)

  const byPost = new Map<string, RhythmComment[]>()
  for (const p of posts) byPost.set(p.id, [])
  for (const c of input.postComments) byPost.get(c.postId)?.push(c)
  for (const cs of byPost.values()) cs.sort((a, b) => a.atMs - b.atMs)
  const pub = new Map(posts.map((p) => [p.id, p.publishedAtMs]))
  const lags = [...byPost.entries()].flatMap(([id, cs]) => cs.map((c) => c.atMs - pub.get(id)!))
  const lagShares = lags.length === 0 ? null : LAG_MARKS_MS.map((markMs) => ({ markMs, share: lags.filter((l) => l <= markMs).length / lags.length }))

  const perPostCounts = posts.map((p) => byPost.get(p.id)!.length)
  const bucketOf = (n: number): string => (n >= PER_POST_TOP_BUCKET ? `${PER_POST_TOP_BUCKET}+` : String(n))
  const buckets = [...Array.from({ length: PER_POST_TOP_BUCKET }, (_, i) => String(i)), `${PER_POST_TOP_BUCKET}+`]
  const perPostDist = buckets.map((bucket) => ({ bucket, posts: perPostCounts.filter((n) => bucketOf(n) === bucket).length }))

  const closed = posts.filter((p) => p.publishedAtMs + THREAD_DEADLINE_MS <= input.readAtMs)
  const sizeOf = (p: RhythmPost): number => threadSizeOf(p.id, p.source)
  const planned = posts.reduce((a, p) => a + sizeOf(p), 0)
  const actual = perPostCounts.reduce((a, n) => a + n, 0)
  const closedPlanned = closed.reduce((a, p) => a + sizeOf(p), 0)
  const closedActual = closed.reduce((a, p) => a + byPost.get(p.id)!.length, 0)
  const voiceReadable = closed.every((p) => p.authorPersonaId !== null && byPost.get(p.id)!.every((c) => c.personaId !== null))
  const voiceablePosts = closed.filter((p) => otherVoicesMaxOf(threadPlanOf(p.id, p.source, p.publishedAtMs)) >= 3)
  const voices = voiceablePosts.filter((p) => new Set(byPost.get(p.id)!
    .map((c) => c.personaId).filter((id) => id !== null && id !== p.authorPersonaId)).size >= 3).length

  const firstLags = posts.flatMap((p) => { const f = byPost.get(p.id)![0]; return f === undefined ? [] : [f.atMs - p.publishedAtMs] })
  const firstMedian = medianOf(firstLags)

  const gaps = posts.slice(1).map((p, i) => p.publishedAtMs - posts[i]!.publishedAtMs)
  return {
    postsByHour, commentsByHour, commentTotal,
    nightCount, nightShare: share(nightCount, commentTotal),
    morningShare: share(morning, commentTotal),
    busiest: busiestHour === null ? null : { hour: busiestHour, count: commentsByHour[busiestHour]! },
    lagShares, within2hShare: share(lags.filter((l) => l <= WITHIN_2H_MS).length, lags.length),
    perPostCounts, perPostDist,
    perPostMedian: medianOf(perPostCounts),
    perPostMean: posts.length === 0 ? null : actual / posts.length,
    onePosts: perPostCounts.filter((n) => n === 1).length,
    zeroPosts: perPostCounts.filter((n) => n === 0).length,
    planned, actual, attainment: share(actual, planned),
    closedPosts: closed.length, openPosts: posts.length - closed.length,
    closedPlanned, closedActual, closedAttainment: share(closedActual, closedPlanned),
    voiceable: voiceReadable ? voiceablePosts.length : null,
    voices: voiceReadable ? voices : null,
    firstFast: firstLags.filter((l) => l <= FIRST_COMMENT_FAST_MS).length,
    firstTotal: posts.length,
    firstMedianMin: firstMedian === null ? null : firstMedian / MIN_MS,
    closePairs: gaps.filter((g) => g < CLOSE_PAIR_GAP_MS).length,
    longGaps: gaps.filter((g) => g > LONG_GAP_MS).length,
    maxGapMin: gaps.length === 0 ? null : Math.max(...gaps) / MIN_MS,
  }
}

// ─────────────────────────────────────────────────────────
// 자리 종류 — 구조 칸만 읽는다(작성자 · 부모 · 부모의 출처 · 순서). 본문 0
// ─────────────────────────────────────────────────────────

export type SeatKind = 'first' | 'post' | 'author' | 'reply' | 'member' | 'unknown'
export const SEAT_KINDS: readonly SeatKind[] = ['first', 'post', 'author', 'reply', 'member', 'unknown']
export const SEAT_LABEL: Readonly<Record<SeatKind, string>> = {
  first: '첫 댓글', post: '글에 답', author: '글쓴이 답글', reply: '다른 사람 답글', member: '실회원에게 답', unknown: '판독 불가',
}

/** 그 글의 댓글 하나 — 지운 댓글 · 모든 출처 포함(부모를 찾고 순서를 세는 데 쓴다) */
export type SeatRow = {
  id: string
  postId: string
  parentId: string | null
  personaId: string | null
  /** `commentOrigin` 그대로 */
  origin: string
  isDeleted: boolean
  atMs: number
}

/**
 * 🔴 **살아 있는 Persona 댓글 하나의 자리 종류** — `measure/night-seats` 와 대화 감사(`judgeConversationAudit`)가 읽는 칸만 쓴다.
 *    · 첫 댓글      그 글의 Persona 댓글(지운 것 포함) 중 가장 이른 것 · 최상위 · 글쓴이 아님
 *    · 실회원에게 답  부모가 실회원 · 손님 댓글(`MEMBER` · `GUEST`)
 *    · 글쓴이 답글   부모가 Persona 댓글 · 말한 사람이 글쓴 Persona
 *    · 다른 사람 답글 부모가 Persona 댓글 · 글쓴이 아님
 *    · 글에 답      최상위 · 글쓴이 아님 · 첫 댓글 아님
 *    · 판독 불가    그 밖 — 이유를 같이 센다(지어내지 않는다).
 *    🔴 자동 출처(첫 댓글 레인 · 추가 댓글 레인 표식)는 읽지 않는다 — 사람이 손으로 단 Persona 댓글도 같은 칸으로 센다.
 */
export function seatKindsOf(
  rows: readonly SeatRow[], authorOf: ReadonlyMap<string, string | null>,
): Map<string, { kind: SeatKind; reason: string | null }> {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const firstPersona = new Map<string, SeatRow>()
  for (const r of [...rows].sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (r.origin === 'PERSONA' && !firstPersona.has(r.postId)) firstPersona.set(r.postId, r)
  }
  const out = new Map<string, { kind: SeatKind; reason: string | null }>()
  for (const r of rows) {
    if (r.origin !== 'PERSONA' || r.isDeleted) continue
    const unknown = (reason: string): void => { out.set(r.id, { kind: 'unknown', reason }) }
    const set = (kind: SeatKind): void => { out.set(r.id, { kind, reason: null }) }
    if (!authorOf.has(r.postId)) { unknown('글을 읽지 못했다'); continue }
    if (r.personaId === null) { unknown('Persona 가 비었다'); continue }
    const author = authorOf.get(r.postId) ?? null
    if (r.parentId === null) {
      if (author !== null && r.personaId === author) { unknown('글쓴이의 최상위 댓글(계획에 없는 자리)'); continue }
      set(firstPersona.get(r.postId)?.id === r.id ? 'first' : 'post')
      continue
    }
    const parent = byId.get(r.parentId)
    if (parent === undefined) { unknown('부모 댓글을 찾지 못했다'); continue }
    if (parent.origin === 'MEMBER' || parent.origin === 'GUEST') { set('member'); continue }
    if (parent.origin !== 'PERSONA') { unknown(`부모가 ${parent.origin} 댓글(계획에 없는 대상)`); continue }
    set(author !== null && r.personaId === author ? 'author' : 'reply')
  }
  return out
}

// ─────────────────────────────────────────────────────────
// 호스트 파일 — 러너 로그 · 댓글 장부 (있을 때만)
// ─────────────────────────────────────────────────────────

/** 러너 로그의 막힘 줄 — `outcomeLineOf` 모양(`… → 글 <id 앞 8자> · ENQUEUE_BLOCKED — …`) */
const BLOCKED_LINE = /글 ([0-9a-z]{8}) · ENQUEUE_BLOCKED\b/

/**
 * 러너 로그에서 그 글들(id 앞 8자)의 `ENQUEUE_BLOCKED` 줄 수. 🔴 로그 줄에는 시각이 없어 날짜로 자르지 않는다 —
 *    한 글의 시도는 공개 뒤 대화 마감 안에만 있으므로 글 id 로 가른다. 로그가 잘렸으면(회전) 적게 센다.
 */
export function blockedCountsOf(lines: Iterable<string>, id8s: ReadonlySet<string>): Map<string, number> {
  const out = new Map<string, number>()
  for (const line of lines) {
    const m = BLOCKED_LINE.exec(line)
    if (m === null || !id8s.has(m[1]!)) continue
    out.set(m[1]!, (out.get(m[1]!) ?? 0) + 1)
  }
  return out
}

/** 그날 댓글 장부 — 유료 요청 수 · 정산 합 · 열린 예약 합(`tallyOf` 와 같은 셈) */
export function ledgerSummaryOf(entries: readonly LedgerEntry[]): { paidRequests: number; settledUsd: number; openReservedUsd: number } {
  const t = tallyOf(entries)
  return { paidRequests: t.paidRequests, settledUsd: t.settledUsd, openReservedUsd: t.openReservedUsd }
}

// ─────────────────────────────────────────────────────────
// 3판 §7 통과선과 나란히
// ─────────────────────────────────────────────────────────

/** 🔴 3판 §7 「배포 뒤 확인」 표의 통과 칸 · S1 목표. 관측 표시용 — 아무것도 막지 않는다. 바꿀 때는 설계를 먼저 고친다 */
export const RHYTHM_PASS_LINES = {
  /** 새벽 01:00~05:59 비중 — 존재 곡선 2판 §6(옛 「≤ 8%」 는 시계 0.1 · 01:00~04:59 창의 선이었다) */
  nightShare: [0.03, 0.05] as const,
  within2hMin: 0.6,
  /** 글당 Persona 댓글 중앙 — D50 완성 기준 8줄(12-19 승인 · `2026-12-19/D50-DONE-CRITERIA-1219.md` 2번 「3~5」). 옛 3판 §7 의 4~5 는 12-23 창업자 결정으로 8줄에 맞췄다 */
  perPostMedian: [3, 5] as const,
  onePostsMax: 13,
  dailyComments: [230, 320] as const,
  morningShareMax: 0.12,
  /** 「첫 댓글 10분 안 ≥ 48/50」 — 하루 글 수가 50 이 아니어도 같은 비율로 본다 */
  firstFastShareMin: 48 / 50,
  blockedPerPostMax: 40,
  attainmentMin: 0.9,
  voicesShareMin: 0.7,
  closedPostsMin: 25,
  publishedMin: 45,
  dailyCommentUsdMax: 0.8,
  closePairsMax: 12,
  longGapsMax: 8,
} as const

export type PassMark = '✅' | '🔴' | '미관측'
export type PassRow = { name: string; value: string; line: string; mark: PassMark }

export type PassContext = {
  /** 그 KST 하루가 읽은 시각에 끝났는가 — 아니면 하루 합 칸은 미관측 */
  dayComplete: boolean
  /** 막힌 글 한 편의 `ENQUEUE_BLOCKED` 줄 최댓값 — 로그가 없으면 null */
  blockedTop: number | null
  /** 그날 댓글 장부 정산 + 열린 예약 — 장부가 없으면 null */
  costUsd: number | null
}

const pct = (v: number | null): string => (v === null ? '—' : `${(100 * v).toFixed(1)}%`)
const mark = (observed: boolean, ok: boolean): PassMark => (!observed ? '미관측' : ok ? '✅' : '🔴')

export function passTableOf(m: RhythmMetrics, ctx: PassContext): PassRow[] {
  const L = RHYTHM_PASS_LINES
  const settled = m.openPosts === 0
  const openNote = settled ? '' : ` (마감 전 ${m.openPosts}편)`
  const dayNote = ctx.dayComplete ? '' : ' (하루 진행 중)'
  const rows: PassRow[] = [
    { name: '새벽 01:00~05:59 댓글', value: `${m.nightCount}/${m.commentTotal} ${pct(m.nightShare)}${dayNote}`,
      line: `${pct(L.nightShare[0])}~${pct(L.nightShare[1])}(표 기대 ${pct(presenceDawnShare())})`,
      mark: mark(ctx.dayComplete && m.nightShare !== null, (m.nightShare ?? 1) >= L.nightShare[0] && (m.nightShare ?? 1) <= L.nightShare[1]) },
    { name: '공개 2시간 안 댓글', value: `${pct(m.within2hShare)}${openNote}`, line: `≥ ${pct(L.within2hMin)}`,
      mark: mark(settled && m.within2hShare !== null, (m.within2hShare ?? 0) >= L.within2hMin) },
    { name: '글당 댓글 중앙', value: `${m.perPostMedian ?? '—'}${openNote}`, line: `${L.perPostMedian[0]}~${L.perPostMedian[1]}`,
      mark: mark(settled && m.perPostMedian !== null, (m.perPostMedian ?? 0) >= L.perPostMedian[0] && (m.perPostMedian ?? 0) <= L.perPostMedian[1]) },
    { name: '댓글 1개짜리 글', value: `${m.onePosts}편${openNote}`, line: `≤ ${L.onePostsMax}편`,
      mark: mark(settled, m.onePosts <= L.onePostsMax) },
    { name: '하루 댓글', value: `${m.commentTotal}${dayNote}`, line: `${L.dailyComments[0]}~${L.dailyComments[1]}`,
      mark: mark(ctx.dayComplete, m.commentTotal >= L.dailyComments[0] && m.commentTotal <= L.dailyComments[1]) },
    { name: '6~8시 댓글', value: `${pct(m.morningShare)}${dayNote}`, line: `≤ ${pct(L.morningShareMax)}`,
      mark: mark(ctx.dayComplete && m.morningShare !== null, (m.morningShare ?? 1) <= L.morningShareMax) },
    { name: '첫 댓글 10분 안', value: `${m.firstFast}/${m.firstTotal}`, line: '≥ 48/50 비율',
      mark: mark(m.firstTotal > 0, m.firstFast >= m.firstTotal * L.firstFastShareMin - 1e-9) },
    { name: '막힌 글 한 편의 막힘 줄', value: ctx.blockedTop === null ? '미관측(로그 없음)' : `최대 ${ctx.blockedTop}`, line: `≤ ${L.blockedPerPostMax}`,
      mark: mark(ctx.blockedTop !== null, (ctx.blockedTop ?? 0) <= L.blockedPerPostMax) },
    { name: '계획 달성률(닫힌 글)', value: m.closedAttainment === null ? '—' : `${m.closedActual}/${m.closedPlanned} = ${m.closedAttainment.toFixed(2)}`, line: `≥ ${L.attainmentMin}`,
      mark: mark(m.closedAttainment !== null, (m.closedAttainment ?? 0) >= L.attainmentMin - 1e-9) },
    { name: '타인 3명(닫힌 글)', value: m.voiceable === null || m.voices === null ? '판독 불가' : `${m.voices}/${m.voiceable}`, line: `≥ ${L.voicesShareMin}`,
      mark: mark(m.voiceable !== null && m.voices !== null && m.voiceable > 0, (m.voices ?? 0) >= (m.voiceable ?? 0) * L.voicesShareMin - 1e-9) },
    { name: '대화 닫힌 글', value: `${m.closedPosts}편`, line: `≥ ${L.closedPostsMin}편`, mark: mark(true, m.closedPosts >= L.closedPostsMin) },
    { name: '하루 공개', value: `${m.perPostCounts.length}편${dayNote}`, line: `≥ ${L.publishedMin}편`, mark: mark(ctx.dayComplete, m.perPostCounts.length >= L.publishedMin) },
    { name: '하루 댓글 비용(정산+열린 예약)', value: ctx.costUsd === null ? '미관측(장부 없음)' : `$${ctx.costUsd.toFixed(4)}${dayNote}`, line: `≤ $${L.dailyCommentUsdMax}`,
      mark: mark(ctx.costUsd !== null && ctx.dayComplete, (ctx.costUsd ?? 0) <= L.dailyCommentUsdMax) },
    { name: '5분 간격 글 쌍(12-20 뒤)', value: `${m.closePairs}${dayNote}`, line: `≤ ${L.closePairsMax}`, mark: mark(ctx.dayComplete, m.closePairs <= L.closePairsMax) },
    { name: '60분 넘는 글 공백(S1)', value: `${m.longGaps}${dayNote}`, line: `≤ ${L.longGapsMax}`, mark: mark(ctx.dayComplete, m.longGaps <= L.longGapsMax) },
  ]
  return rows
}

// ─────────────────────────────────────────────────────────
// 존재 곡선 §6 — 30일 · 사람별 자국(2026-12-22 · 설계 2판 §6)
// ─────────────────────────────────────────────────────────

/** §6 은 30일 창이다 */
export const PRESENCE_WINDOW_DAYS = 30
/** 「1인 시간대 수 · 상위 3시간」을 셀 사람 — 창 안 Persona 댓글이 이 수 이상인 사람(실제 사람 기준선 §2 와 같은 표본 하한) */
export const PRESENCE_PERSON_MIN_COMMENTS = 8
/** 새벽 몫 상위 N명 — 불면 변형 31명과 같은 수(설계 2판 §4 · Q-2) */
export const PRESENCE_DAWN_TOP_N = 31

/** 🔴 §6 합격선 — 관측 표시용 · 아무것도 막지 않는다. 바꿀 때는 설계를 먼저 고친다 */
export const PRESENCE_PASS_LINES = {
  hoursMedianMin: 10,
  top3MedianMax: 0.5,
  dawnShare: [0.03, 0.05] as const,
  dawnPersonsPerDay: [8, 15] as const,
  dawnTopNShareMax: 1 / 3,
} as const

export type PresenceMetrics = {
  /** 창 안 KST 하루 수 */
  days: number
  comments: number
  /** `PRESENCE_PERSON_MIN_COMMENTS` 이상 말한 사람 수 */
  persons: number
  /** 사람별 서로 다른 KST 시 수의 중앙 */
  hoursMedian: number | null
  /** 사람별 가장 많이 말한 3개 시의 몫의 중앙 */
  top3Median: number | null
  dawnCount: number
  dawnShare: number | null
  /** KST 하루마다 새벽에 말한 서로 다른 사람 수의 평균 */
  dawnPersonsPerDay: number | null
  /** 창 전체 새벽 댓글 중 상위 `PRESENCE_DAWN_TOP_N` 명의 몫 */
  dawnTopNShare: number | null
}

/**
 * 🔴 순수 — `comments` 는 창 [fromMs, fromMs + days × 24h) 안의 살아 있는 Persona 댓글(personaId 없는 것은 사람별 칸에서 뺀다).
 *    창 밖 시각이 들어오면 세지 않는다.
 */
export function presenceMetricsOf(comments: readonly RhythmComment[], fromMs: number, days: number): PresenceMetrics {
  const toMs = fromMs + days * DAY_MS
  const inWin = comments.filter((c) => c.atMs >= fromMs && c.atMs < toMs)
  const byPerson = new Map<string, number[]>()
  for (const c of inWin) {
    if (c.personaId === null) continue
    const hours = byPerson.get(c.personaId) ?? Array<number>(24).fill(0)
    hours[kstHourOf(c.atMs)]! += 1
    byPerson.set(c.personaId, hours)
  }
  const counted = [...byPerson.values()].filter((hs) => hs.reduce((a, n) => a + n, 0) >= PRESENCE_PERSON_MIN_COMMENTS)
  const hoursOf = counted.map((hs) => hs.filter((n) => n > 0).length)
  const top3Of = counted.map((hs) => {
    const total = hs.reduce((a, n) => a + n, 0)
    return [...hs].sort((a, b) => b - a).slice(0, 3).reduce((a, n) => a + n, 0) / total
  })
  const dawn = inWin.filter((c) => isDawnHour(kstHourOf(c.atMs)))
  const dawnByPerson = new Map<string, number>()
  const dawnByDay = new Map<number, Set<string>>()
  for (const c of dawn) {
    if (c.personaId === null) continue
    dawnByPerson.set(c.personaId, (dawnByPerson.get(c.personaId) ?? 0) + 1)
    const day = Math.floor((c.atMs - fromMs) / DAY_MS)
    const set = dawnByDay.get(day) ?? new Set<string>()
    set.add(c.personaId)
    dawnByDay.set(day, set)
  }
  const dawnPersonDays = [...dawnByDay.values()].reduce((a, s) => a + s.size, 0)
  const topN = [...dawnByPerson.values()].sort((a, b) => b - a).slice(0, PRESENCE_DAWN_TOP_N).reduce((a, n) => a + n, 0)
  return {
    days, comments: inWin.length, persons: counted.length,
    hoursMedian: medianOf(hoursOf), top3Median: medianOf(top3Of),
    dawnCount: dawn.length, dawnShare: share(dawn.length, inWin.length),
    dawnPersonsPerDay: days > 0 ? dawnPersonDays / days : null,
    dawnTopNShare: share(topN, dawn.length),
  }
}

/** §6 다섯 줄 — `complete` 는 창이 읽은 시각에 끝났는가(아니면 전부 미관측) */
export function presencePassTableOf(pm: PresenceMetrics, complete: boolean): PassRow[] {
  const L = PRESENCE_PASS_LINES
  const within = (v: number | null, [lo, hi]: readonly [number, number]): boolean => v !== null && v >= lo && v <= hi
  return [
    { name: `1인 시간대 수 중앙(${PRESENCE_PERSON_MIN_COMMENTS}개 이상 말한 ${pm.persons}명)`, value: `${pm.hoursMedian ?? '—'}`, line: `≥ ${L.hoursMedianMin}`,
      mark: mark(complete && pm.hoursMedian !== null, (pm.hoursMedian ?? 0) >= L.hoursMedianMin) },
    { name: '1인 상위 3시간 비중 중앙', value: pct(pm.top3Median), line: `≤ ${pct(L.top3MedianMax)}`,
      mark: mark(complete && pm.top3Median !== null, (pm.top3Median ?? 1) <= L.top3MedianMax) },
    { name: `새벽 01:00~05:59 비중(${pm.days}일)`, value: `${pm.dawnCount}/${pm.comments} ${pct(pm.dawnShare)}`,
      line: `${pct(L.dawnShare[0])}~${pct(L.dawnShare[1])}(표 기대 ${pct(presenceDawnShare())})`,
      mark: mark(complete && pm.dawnShare !== null, within(pm.dawnShare, L.dawnShare)) },
    { name: '새벽에 말한 사람/일', value: pm.dawnPersonsPerDay === null ? '—' : pm.dawnPersonsPerDay.toFixed(1), line: `${L.dawnPersonsPerDay[0]}~${L.dawnPersonsPerDay[1]}명`,
      mark: mark(complete && pm.dawnPersonsPerDay !== null, within(pm.dawnPersonsPerDay, L.dawnPersonsPerDay)) },
    { name: `새벽 몫 상위 ${PRESENCE_DAWN_TOP_N}명`, value: pct(pm.dawnTopNShare), line: `≤ ${pct(L.dawnTopNShareMax)}`,
      mark: mark(complete && pm.dawnTopNShare !== null, (pm.dawnTopNShare ?? 1) <= L.dawnTopNShareMax + 1e-9) },
  ]
}

// ─────────────────────────────────────────────────────────
// 출력 — 사람이 읽는 줄
// ─────────────────────────────────────────────────────────

const hoursLine = (xs: readonly number[]): string => xs.map((n, h) => `${h}:${n}`).join(' ')

/** 지표 1~5 · 7 · 8 을 사람이 읽는 줄로 — `label` 은 줄 머리(실제 · 재생) */
export function metricsLines(m: RhythmMetrics, label = ''): string[] {
  const head = label === '' ? '' : `[${label}] `
  return [
    `${head}① 시간대별 공개 글 ${hoursLine(m.postsByHour)}`,
    `${head}① 시간대별 Persona 댓글 ${hoursLine(m.commentsByHour)} · 합 ${m.commentTotal}`,
    `${head}② 새벽(01:00~05:59) ${m.nightCount} = ${pct(m.nightShare)} (표 기대 ${pct(presenceDawnShare())})`
      + ` · 6~8시 ${pct(m.morningShare)} · 가장 바쁜 시간 ${m.busiest === null ? '—' : `${m.busiest.hour}시 ${m.busiest.count}개`}`,
    `${head}③ 공개 뒤 시차 누적 ${m.lagShares === null ? '— (글에 달린 댓글 0)' : m.lagShares.map((x) => `${x.markMs < HOUR_MS ? `${x.markMs / MIN_MS}분` : `${x.markMs / HOUR_MS}h`} ${pct(x.share)}`).join(' · ')}`,
    `${head}④ 글당 Persona 댓글 ${m.perPostDist.filter((d) => d.posts > 0).map((d) => `${d.bucket}개 ${d.posts}편`).join(' · ') || '—'}`
      + ` · 중앙 ${m.perPostMedian ?? '—'} · 평균 ${m.perPostMean === null ? '—' : m.perPostMean.toFixed(2)} · 1개짜리 ${m.onePosts}편 · 0개 ${m.zeroPosts}편`,
    `${head}⑤ 계획 대비 전체 ${m.actual}/${m.planned} = ${m.attainment === null ? '—' : m.attainment.toFixed(2)}`
      + ` · 닫힌 글 ${m.closedPosts}편 ${m.closedActual}/${m.closedPlanned} = ${m.closedAttainment === null ? '—' : m.closedAttainment.toFixed(2)} · 마감 전 ${m.openPosts}편`,
    `${head}⑦ 첫 댓글 10분 안 ${m.firstFast}/${m.firstTotal} · 중앙 ${m.firstMedianMin === null ? '—' : `${m.firstMedianMin.toFixed(1)}분`}`,
    `${head}⑧ 5분 간격 글 쌍 ${m.closePairs} · 60분 넘는 공백 ${m.longGaps} · 가장 긴 공백 ${m.maxGapMin === null ? '—' : `${Math.round(m.maxGapMin)}분`}`,
  ]
}

export function passTableLines(rows: readonly PassRow[]): string[] {
  return ['| 재는 것 | 값 | 통과선 | 판정 |', '|---|---|---|---|', ...rows.map((r) => `| ${r.name} | ${r.value} | ${r.line} | ${r.mark} |`)]
}
