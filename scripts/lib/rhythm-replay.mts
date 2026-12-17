/**
 * 리듬 **재생** — 🔴 순수 함수뿐. DB · 네트워크 · 파일 · 시계(`Date.now()`) 0 (리듬 3판 W3)
 *
 * 실제 글(공개 시각 · 원천 댓글 수 · 글쓴이 종류)에 새 대화 계획(`threadPlanOf`)을 세우고 댓글 러너를 흉내 낸다.
 * 입력은 메인이 운영에서 읽기 전용으로 뽑아 준 JSON 하나다(`REPLAY_INPUT_SHAPE`). 시각은 입력의 시각만 쓴다.
 *
 * 흉내 내는 것(운영 코드의 값을 읽는다 — 숫자를 다시 적지 않는다):
 *   · 첫 댓글      공개 + `firstCommentDelayMs(글 id)`(3~9분 · 글 id 씨앗). 발행 뒤 깨움이 받으므로 회차 격자 · 회차 상한 밖이다
 *   · 추가 댓글    회차는 러너 첫 슬롯의 분(`COMMENT_RUNNER_SLOTS[0]` · :07)부터 `PLAN_RUNNER_TICK_MS` 마다.
 *                 한 회차에 글당 1건 · 그 자리가 설 수 있는 가장 이른 시각 = `slotDueAtMs(자리 목표 시각, 직전 Persona 댓글)` ·
 *                 회차 전체 상한(운영 profile 의 `runMax` — 코드 상수가 아니라 인자) · 대화 마감(`THREAD_DEADLINE_MS`) 뒤에는 열지 않는다.
 *                 자리가 모자라면 운영 순서(`orderFollowupGo`)와 같은 식 — 진척률 낮은 글 → 최신 글 → 글 id.
 *   · 운영자 글    러너 대상이 아니다 — 입력의 Persona 댓글을 그대로 둔다(시간대 합에만 든다).
 * 🔴 넣지 않은 것(출력에도 적는다): 사람 제약(카드 하루 · 주간 상한 · 같은 사람 반복 · 활동 시간) · 관문 막힘 · 생성 실패 ·
 *    실회원에게 답하는 자리 · 회차 소요 시간. 그래서 재생은 「계획과 러너 격자만으로 나오는 리듬」의 위쪽 끝이다.
 *
 * 전환 밤(`deployAtMs`): 그 시각 전에 공개된 글은 그 시각 전의 실제 Persona 댓글을 그대로 두고, 그 시각부터 새 계획의
 *   남은 자리(순번 = 그때까지 실제 Persona 댓글 수 + 1)를 잇는다. 목표 시각이 이미 지난 자리(「지난 자리」)는
 *   회차마다 글당 1건씩 나간다. 그 시각 뒤에 공개된 글은 처음부터 새 계획이다.
 */
import { firstCommentDelayMs } from '../../src/lib/persona-comment-auto-lane'
import { slotDueAtMs, threadPlanOf, type PlanSeatKind, type ThreadPlan } from '../../src/lib/persona-thread-plan'
import {
  PLAN_RUNNER_TICK_MS, THREAD_DEADLINE_MS, THREAD_NIGHT_END_KST_HOUR, THREAD_NIGHT_START_KST_HOUR, threadSourceForPost,
} from '../../src/lib/persona-thread-target'
import { COMMENT_RUNNER_SLOTS } from './persona-comment-runner-template'
import { HOUR_MS, MIN_MS, kstDayRangeOf, kstHourOf, type RhythmInput, type RhythmPost } from './rhythm-metrics.mjs'

// ─────────────────────────────────────────────────────────
// 입력 모양 — 엄격히 본다. 모르는 칸 · 모르는 값이면 멈춘다
// ─────────────────────────────────────────────────────────

export const REPLAY_INPUT_SHAPE = `{
  "posts": [
    {
      "id": "<글 id>",
      "publishedAtMs": <공개 시각 UTC ms — 운영은 publishAt ?? createdAt>,
      "sourceComments": <원천 댓글 수(0 이상 정수) | null(모름)>,
      "authorKind": "persona" | "member" | "operator",
      "comments": [
        { "atMs": <UTC ms>, "origin": "PERSONA" | "MEMBER" | "GUEST", "seat": "<자리 이름 — 없어도 된다>" }
      ]
    }
  ]
}
· 모든 칸이 필수다(seat 만 빼도 된다). 칸이 더 있거나 값이 틀리면 멈춘다.
· comments 는 그 글의 살아 있는 댓글이다(본문 · 이름 없이). 공개 시각보다 1분 넘게 앞선 댓글은 멈춘다.
· 글 id 는 겹치면 멈춘다.`

export type ReplayAuthorKind = 'persona' | 'member' | 'operator'
export type ReplayOrigin = 'PERSONA' | 'MEMBER' | 'GUEST'
export type ReplayInputComment = { atMs: number; origin: ReplayOrigin; seat?: string }
export type ReplayInputPost = {
  id: string
  publishedAtMs: number
  sourceComments: number | null
  authorKind: ReplayAuthorKind
  comments: readonly ReplayInputComment[]
}
export type ReplayInput = { posts: readonly ReplayInputPost[] }

export class ReplayInputError extends Error {
  constructor(path: string, message: string) {
    super(`입력 모양이 틀렸다 — ${path}: ${message}`)
    this.name = 'ReplayInputError'
  }
}

const AUTHOR_KINDS: readonly ReplayAuthorKind[] = ['persona', 'member', 'operator']
const ORIGINS: readonly ReplayOrigin[] = ['PERSONA', 'MEMBER', 'GUEST']
/** 공개 시각보다 앞선 댓글을 받아 주는 시계 차이 */
const CLOCK_SKEW_MS = MIN_MS

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[], required: readonly string[], path: string): void => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new ReplayInputError(path, `모르는 칸 "${k}"`)
  for (const k of required) if (!(k in o)) throw new ReplayInputError(path, `"${k}" 칸이 없다`)
}
const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

export function parseReplayInput(raw: unknown): ReplayInput {
  if (!isPlainObject(raw)) throw new ReplayInputError('$', '객체가 아니다')
  onlyKeys(raw, ['posts'], ['posts'], '$')
  if (!Array.isArray(raw.posts)) throw new ReplayInputError('$.posts', '배열이 아니다')
  if (raw.posts.length === 0) throw new ReplayInputError('$.posts', '글이 없다')
  const seen = new Set<string>()
  const posts = raw.posts.map((p: unknown, i: number): ReplayInputPost => {
    const path = `$.posts[${i}]`
    if (!isPlainObject(p)) throw new ReplayInputError(path, '객체가 아니다')
    onlyKeys(p, ['id', 'publishedAtMs', 'sourceComments', 'authorKind', 'comments'], ['id', 'publishedAtMs', 'sourceComments', 'authorKind', 'comments'], path)
    if (typeof p.id !== 'string' || p.id.trim() === '' || p.id !== p.id.trim()) throw new ReplayInputError(`${path}.id`, '빈 문자열이거나 앞뒤 공백이 있다')
    if (seen.has(p.id)) throw new ReplayInputError(`${path}.id`, `글 id 가 겹친다(${p.id.slice(0, 8)})`)
    seen.add(p.id)
    if (!isMs(p.publishedAtMs)) throw new ReplayInputError(`${path}.publishedAtMs`, 'UTC ms 정수가 아니다')
    const s = p.sourceComments
    if (!(s === null || (typeof s === 'number' && Number.isSafeInteger(s) && s >= 0))) throw new ReplayInputError(`${path}.sourceComments`, '0 이상 정수 또는 null 이 아니다')
    if (typeof p.authorKind !== 'string' || !(AUTHOR_KINDS as readonly string[]).includes(p.authorKind)) {
      throw new ReplayInputError(`${path}.authorKind`, `${AUTHOR_KINDS.join(' | ')} 가 아니다`)
    }
    if (!Array.isArray(p.comments)) throw new ReplayInputError(`${path}.comments`, '배열이 아니다')
    const publishedAtMs = p.publishedAtMs
    const comments = p.comments.map((c: unknown, j: number): ReplayInputComment => {
      const cp = `${path}.comments[${j}]`
      if (!isPlainObject(c)) throw new ReplayInputError(cp, '객체가 아니다')
      onlyKeys(c, ['atMs', 'origin', 'seat'], ['atMs', 'origin'], cp)
      if (!isMs(c.atMs)) throw new ReplayInputError(`${cp}.atMs`, 'UTC ms 정수가 아니다')
      if (c.atMs < publishedAtMs - CLOCK_SKEW_MS) throw new ReplayInputError(`${cp}.atMs`, '공개 시각보다 1분 넘게 앞선다')
      if (typeof c.origin !== 'string' || !(ORIGINS as readonly string[]).includes(c.origin)) throw new ReplayInputError(`${cp}.origin`, `${ORIGINS.join(' | ')} 가 아니다`)
      if ('seat' in c && (typeof c.seat !== 'string' || c.seat.trim() === '')) throw new ReplayInputError(`${cp}.seat`, '빈 문자열이 아닌 문자열이 아니다')
      return { atMs: c.atMs, origin: c.origin as ReplayOrigin, ...(typeof c.seat === 'string' ? { seat: c.seat } : {}) }
    })
    return { id: p.id, publishedAtMs, sourceComments: s as number | null, authorKind: p.authorKind as ReplayAuthorKind, comments }
  })
  return { posts }
}

// ─────────────────────────────────────────────────────────
// 러너 흉내
// ─────────────────────────────────────────────────────────

export type ReplayRunner = { tickMs: number; phaseMs: number; tickCap: number }
/** 3판 §4 「회차 상한 10」 — 운영 profile 의 회차 상한(`runMax`)이라 코드 상수가 없다. 명령은 `--tick-cap` 으로 바꿀 수 있다 */
export const REPLAY_TICK_CAP_DEFAULT = 10
export function replayRunnerOf(tickCap: number = REPLAY_TICK_CAP_DEFAULT): ReplayRunner {
  const first = COMMENT_RUNNER_SLOTS[0]
  if (first === undefined) throw new Error('러너 슬롯이 없다')
  return { tickMs: PLAN_RUNNER_TICK_MS, phaseMs: (first.minute * MIN_MS) % PLAN_RUNNER_TICK_MS, tickCap }
}
/** x 이상인 가장 이른 회차 시각 */
export const tickAtOrAfter = (x: number, r: Pick<ReplayRunner, 'tickMs' | 'phaseMs'>): number =>
  r.phaseMs + Math.ceil((x - r.phaseMs) / r.tickMs) * r.tickMs

export type ReplayLane = 'first' | 'followup' | 'kept' | 'outside'
export type ReplayEmit = {
  postId: string
  atMs: number
  /** 그 글의 몇 번째 Persona 댓글인가 */
  ordinal: number
  lane: ReplayLane
  /** 새 계획의 자리 종류 — 첫 댓글은 'first' · 실제를 둔 댓글은 null */
  kind: PlanSeatKind | 'first' | null
  /** 새 계획 자리의 목표 시각 — 첫 댓글은 공개 + 지연 · 실제를 둔 댓글은 null */
  slotAtMs: number | null
  /** 🔴 전환 밤의 「지난 자리」 — 목표 시각이 배포 시각 전인데 배포 뒤에 나간 자리 */
  overdue: boolean
}
export type ReplayResult = { emits: ReplayEmit[]; ticks: number; capHitTicks: number }

type Thread = {
  post: ReplayInputPost
  plan: ThreadPlan
  next: number
  lastMs: number
  firstAtMs: number
  deadlineMs: number
}

/**
 * 🔴 **재생 본체.** `deployAtMs` 가 null 이면 모든 글이 처음부터 새 계획이다.
 *    같은 입력 · 같은 인자 → 같은 출력(시계 · 난수 0 — 씨앗은 글 id).
 */
export function replayOf(input: ReplayInput, opt: { deployAtMs: number | null; runner: ReplayRunner }): ReplayResult {
  const { runner } = opt
  const deployAt = opt.deployAtMs
  const emits: ReplayEmit[] = []
  const threads: Thread[] = []
  for (const post of input.posts) {
    const persona = post.comments.filter((c) => c.origin === 'PERSONA').map((c) => c.atMs).sort((a, b) => a - b)
    if (post.authorKind === 'operator') {
      persona.forEach((atMs, i) => emits.push({ postId: post.id, atMs, ordinal: i + 1, lane: 'outside', kind: null, slotAtMs: null, overdue: false }))
      continue
    }
    const plan = threadPlanOf(post.id, threadSourceForPost(post.authorKind, post.sourceComments), post.publishedAtMs)
    const deadlineMs = post.publishedAtMs + THREAD_DEADLINE_MS
    const firstSlotMs = post.publishedAtMs + firstCommentDelayMs(post.id)
    const fresh = deployAt === null || post.publishedAtMs >= deployAt
    if (fresh) {
      emits.push({ postId: post.id, atMs: firstSlotMs, ordinal: 1, lane: 'first', kind: 'first', slotAtMs: firstSlotMs, overdue: false })
      threads.push({ post, plan, next: 2, lastMs: firstSlotMs, firstAtMs: firstSlotMs, deadlineMs })
      continue
    }
    const kept = persona.filter((ms) => ms < deployAt)
    kept.forEach((atMs, i) => emits.push({ postId: post.id, atMs, ordinal: i + 1, lane: 'kept', kind: null, slotAtMs: null, overdue: false }))
    if (deadlineMs <= deployAt) continue
    if (kept.length === 0) {
      // 첫 댓글이 배포 시각까지 없었다 — 목표 시각이 남았으면 그때, 지났으면 배포 뒤 첫 회차
      const overdue = firstSlotMs < deployAt
      const atMs = overdue ? tickAtOrAfter(deployAt, runner) : firstSlotMs
      emits.push({ postId: post.id, atMs, ordinal: 1, lane: 'first', kind: 'first', slotAtMs: firstSlotMs, overdue })
      threads.push({ post, plan, next: 2, lastMs: atMs, firstAtMs: atMs, deadlineMs })
      continue
    }
    threads.push({ post, plan, next: kept.length + 1, lastMs: kept[kept.length - 1]!, firstAtMs: kept[0]!, deadlineMs })
  }

  let ticks = 0
  let capHitTicks = 0
  const open = threads.filter((t) => t.next <= t.plan.size && t.next >= 2)
  if (open.length > 0) {
    const startFrom = Math.max(Math.min(...open.map((t) => t.firstAtMs)), deployAt ?? Number.NEGATIVE_INFINITY)
    const endAt = Math.max(...open.map((t) => t.deadlineMs))
    for (let t = tickAtOrAfter(startFrom, runner); t < endAt; t += runner.tickMs) {
      ticks += 1
      const ready = open.flatMap((th) => {
        if (th.next > th.plan.size || th.firstAtMs > t || t >= th.deadlineMs) return []
        const slot = th.plan.slots[th.next - 2]!
        return slotDueAtMs(slot.atMs, th.lastMs) <= t ? [{ th, slot }] : []
      })
      // 운영 순서(`orderFollowupGo`)와 같은 식 — 진척률(추가 ÷ (계획 − 1)) 낮은 글 → 최신 공개 글 → 글 id
      ready.sort((a, b) => (a.th.next - 2) * (b.th.plan.size - 1) - (b.th.next - 2) * (a.th.plan.size - 1)
        || b.th.post.publishedAtMs - a.th.post.publishedAtMs
        || (a.th.post.id < b.th.post.id ? -1 : a.th.post.id > b.th.post.id ? 1 : 0))
      if (ready.length > runner.tickCap) capHitTicks += 1
      for (const { th, slot } of ready.slice(0, runner.tickCap)) {
        emits.push({
          postId: th.post.id, atMs: t, ordinal: th.next, lane: 'followup', kind: slot.kind, slotAtMs: slot.atMs,
          overdue: deployAt !== null && slot.atMs < deployAt,
        })
        th.next += 1
        th.lastMs = t
      }
    }
  }
  emits.sort((a, b) => a.atMs - b.atMs || (a.postId < b.postId ? -1 : a.postId > b.postId ? 1 : 0) || a.ordinal - b.ordinal)
  return { emits, ticks, capHitTicks }
}

// ─────────────────────────────────────────────────────────
// 지표 입력 — 실제 · 재생을 같은 집계(`rhythmMetricsOf`)에 넣는다
// ─────────────────────────────────────────────────────────

/** 모든 글의 대화가 닫힌 시각 — 재생은 끝까지 돈 결과라 전부 닫힌 글로 잰다 */
const allClosedAtOf = (input: ReplayInput): number => Math.max(...input.posts.map((p) => p.publishedAtMs)) + THREAD_DEADLINE_MS

const rhythmPostsOf = (input: ReplayInput): RhythmPost[] => input.posts
  .filter((p) => p.authorKind === 'persona')
  .map((p) => ({ id: p.id, publishedAtMs: p.publishedAtMs, source: threadSourceForPost(p.authorKind, p.sourceComments), authorPersonaId: null }))

/**
 * 🔴 글 단위 지표(시차 · 글당 수 · 계획 대비 · 첫 댓글 · 글 간격)는 Persona 글만 · 시간대 지표는 입력 글 전부의 Persona 댓글이다 —
 *    운영 관측(`ops:rhythm`)의 범위(자동 글 · 그날의 Persona 댓글 전부)와 같게.
 */
export function actualRhythmInputOf(input: ReplayInput): RhythmInput {
  const persona = input.posts.flatMap((p) => p.comments.filter((c) => c.origin === 'PERSONA').map((c) => ({ postId: p.id, atMs: c.atMs, personaId: null })))
  return { posts: rhythmPostsOf(input), postComments: persona, hourCommentMs: persona.map((c) => c.atMs), readAtMs: allClosedAtOf(input) }
}
export function replayRhythmInputOf(input: ReplayInput, result: ReplayResult): RhythmInput {
  const cs = result.emits.map((e) => ({ postId: e.postId, atMs: e.atMs, personaId: null }))
  return { posts: rhythmPostsOf(input), postComments: cs, hourCommentMs: cs.map((c) => c.atMs), readAtMs: allClosedAtOf(input) }
}

// ─────────────────────────────────────────────────────────
// 전환 밤
// ─────────────────────────────────────────────────────────

/** 「23시~05시」 — 23:00 부터 일곱 시간(05시 칸 포함) */
export const NIGHT_HOURS: readonly number[] = [23, 0, 1, 2, 3, 4, 5]
/** 🔴 비교할 배포 시각(KST) — 메인 지시 12-17 「22:44 · 23:20 · 23:50」 */
export const DEPLOY_COMPARE_KST: readonly string[] = ['22:44', '23:20', '23:50']

/** 배포 시각이 속한 밤의 23:00(KST) — 배포 12시간 전 날짜의 23:00 */
export function nightStartOf(deployAtMs: number): number {
  const day = new Date(deployAtMs - 12 * HOUR_MS + 9 * HOUR_MS).toISOString().slice(0, 10)
  return kstDayRangeOf(day)!.fromMs + 23 * HOUR_MS
}

/** KST ISO(`YYYY-MM-DDTHH:MM[:SS][+09:00]`) → UTC ms. 다른 시간대 표기 · 모양이 틀리면 null */
export function parseKstIso(s: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(\+09:00)?$/.exec(s.trim())
  if (m === null) return null
  const day = kstDayRangeOf(m[1]!)
  const h = Number(m[2]); const mi = Number(m[3]); const se = Number(m[4] ?? '0')
  if (day === null || h > 23 || mi > 59 || se > 59) return null
  return day.fromMs + h * HOUR_MS + mi * MIN_MS + se * 1000
}

export type NightSummary = {
  label: string
  byHour: { hour: number; count: number }[]
  /** 계획 시계의 새벽(01:00~04:59) 댓글 수 */
  night: number
  /** 「지난 자리」 — 전체 · 그 밤 창 안 · 새벽(01:00~04:59) 안 */
  overdue: number
  overdueInWindow: number
  overdueNight: number
  total: number
}

const isClockNight = (ms: number): boolean => { const h = kstHourOf(ms); return h >= THREAD_NIGHT_START_KST_HOUR && h < THREAD_NIGHT_END_KST_HOUR }

export function nightSummaryOf(label: string, emitsOrMs: readonly ReplayEmit[] | readonly number[], nightStartMs: number): NightSummary {
  const all: { atMs: number; overdue: boolean }[] = emitsOrMs.map((e: ReplayEmit | number) =>
    (typeof e === 'number' ? { atMs: e, overdue: false } : { atMs: e.atMs, overdue: e.overdue }))
  const endMs = nightStartMs + NIGHT_HOURS.length * HOUR_MS
  const inWin = all.filter((e) => e.atMs >= nightStartMs && e.atMs < endMs)
  return {
    label,
    byHour: NIGHT_HOURS.map((hour, i) => ({ hour, count: inWin.filter((e) => e.atMs >= nightStartMs + i * HOUR_MS && e.atMs < nightStartMs + (i + 1) * HOUR_MS).length })),
    night: inWin.filter((e) => isClockNight(e.atMs)).length,
    overdue: all.filter((e) => e.overdue).length,
    overdueInWindow: inWin.filter((e) => e.overdue).length,
    overdueNight: inWin.filter((e) => e.overdue && isClockNight(e.atMs)).length,
    total: inWin.length,
  }
}

export function nightSummaryLines(rows: readonly NightSummary[]): string[] {
  return [
    `| 경우 | ${NIGHT_HOURS.map((h) => `${h}시`).join(' | ')} | 창 합 | 새벽 01~05시 | 지난 자리(전체 · 창 안 · 새벽) |`,
    `|---|${NIGHT_HOURS.map(() => '---|').join('')}---|---|---|`,
    ...rows.map((r) => `| ${r.label} | ${r.byHour.map((x) => x.count).join(' | ')} | ${r.total} | ${r.night} | ${r.overdue} · ${r.overdueInWindow} · ${r.overdueNight} |`),
  ]
}

/** 입력 `seat` 칸의 자리 이름별 수(Persona 댓글) — 칸이 없는 댓글은 「(없음)」 */
export function actualSeatTally(input: ReplayInput): { seat: string; count: number }[] {
  const m = new Map<string, number>()
  for (const p of input.posts) for (const c of p.comments) if (c.origin === 'PERSONA') m.set(c.seat ?? '(없음)', (m.get(c.seat ?? '(없음)') ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1]).map(([seat, count]) => ({ seat, count }))
}
export function replaySeatTally(result: ReplayResult): { seat: string; count: number }[] {
  const label: Record<string, string> = { first: '첫 댓글', post: '글에 답', author: '글쓴이 답글', reply: '다른 사람 답글' }
  const m = new Map<string, number>()
  for (const e of result.emits) { const k = e.kind === null ? `실제 그대로(${e.lane === 'outside' ? '운영자 글' : '배포 전'})` : label[e.kind]!; m.set(k, (m.get(k) ?? 0) + 1) }
  return [...m].sort((a, b) => b[1] - a[1]).map(([seat, count]) => ({ seat, count }))
}
