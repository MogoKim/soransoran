/**
 * 예약 글 — 서버 액션의 몸 (미리보기 · 저장 · 취소)
 *
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (S1 · O2 · 고르는 순서). 고르기 · 시각 · 검사는 순수 핵심
 * `src/lib/operator-schedule.ts` 의 `previewSchedule` 하나가 한다 — 여기서 규칙을 더하지 않는다.
 *
 * 🔴 입구는 `actions/operator-compose.ts` 의 `createOperatorContent`(mode=schedule · schedule-cancel) 하나다.
 *    이 파일은 'use server' 가 아니다 — export 가 끝점이 되지 않는다. 읽기 · 쓰기 · 시계 · 비밀값은
 *    `deps` 로 받는다(시험이 같은 몸을 가짜 DB 로 돌린다 · scripts/operator-schedule-screen-check.mts).
 * 🔴 조작자는 부르는 쪽이 세션에서 얻어 넘긴다. null 이면 한 줄도 읽거나 쓰지 않는다.
 *
 * 🔴 S1 — **미리보기에 보인 것이 그대로 저장된다.** 미리보기는 `plan` 을 JSON 으로 만들어 서명(HMAC)해
 *    화면에 준다. 저장은 그 JSON 과 서명을 받아 서명을 맞춰 본 뒤 **그 값 그대로** 표에 넣는다 —
 *    다시 고르지도, 다시 계산하지도 않는다. 서명이 없거나 틀리면(미리보기 없이 저장 · 손댄 값) 거절한다.
 *    서명 키는 세션 비밀값(AUTH_SECRET)에 용도 이름을 붙여 쓴다(post-exposure 와 같은 방식 · 새 비밀값 0).
 * 🔴 저장 뒤 쓰기 직전 재검사(S2)는 실행기 몫이다. 여기서는 미리보기 뒤 바뀐 것을 저장 때 막지 않는다 —
 *    막으면 「본 것과 나간 것이 다르다」 대신 「본 것을 저장할 수 없다」 가 될 뿐이고, 어차피 쓰기 직전에 다시 본다.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

import type { BoardType } from '@prisma/client'

import { boardLabel, formatKst } from '@/lib/admin-format'
import {
  canTransitionSchedule,
  nextStepAtOf,
  previewSchedule,
  type PickReason,
  type PlannedLine,
  type ScheduleCandidate,
  type ScheduleInput,
  type ScheduleIssue,
  type SchedulePlan,
  type ScheduleStatus,
  type ScriptLineInput,
  type TriState,
} from '@/lib/operator-schedule'
import { isHtmlContent, postContentToText, sanitizePostHtml } from '@/lib/post-html'

// ─────────────────────────────────────────────────────────
// 화면이 받는 모양 — 🔴 클라이언트는 `import type` 만 쓴다
// ─────────────────────────────────────────────────────────

/** 걸린 검사 한 줄 — 🔴 바꿔 쓰지 않는다. 걸린 글자 앞뒤를 잘라 위치만 보여 준다 */
export type ScheduleIssueView = {
  where: string
  message: string
  snippet: { before: string; hit: string; after: string } | null
  names: string[]
}

export type ScheduleLineView = {
  /** 1부터 — 화면의 「n번」 */
  n: number
  body: string
  /** 답하는 줄(1부터) — 최상위 댓글이면 null */
  replyToN: number | null
  byAuthor: boolean
  nickname: string
  code: string
  atLabel: string
}

export type SchedulePreviewView =
  | {
      ok: true
      /** 화면 입력 지문 — 서버는 되돌려 줄 뿐이다. 지금 입력과 다르면 화면이 저장을 닫는다 */
      fingerprint: string
      seed: string
      boardLabel: string
      title: string
      contentText: string
      tagSlugs: string[]
      hasImage: boolean
      authorName: string
      authorCode: string
      /** 그날 자동 글이 있는 사람밖에 없어 뒤로 간 사람을 골랐다 — 막지 않는다(고르는 순서) */
      authorAutoPostedToday: boolean
      publishAtLabel: string
      lines: ScheduleLineView[]
      /** 🔴 저장에 그대로 돌려보낼 값 — 화면은 읽지도 고치지도 않는다 */
      planJson: string
      issuedAt: string
      token: string
    }
  | {
      ok: false
      fingerprint: string
      seed: string
      issues: ScheduleIssueView[]
      authorReasons: PickReason[]
      commenterReasons: PickReason[]
    }

export type ScheduleActionView =
  | { step: 'preview'; preview: SchedulePreviewView }
  | { step: 'saved'; id: string; publishAtLabel: string }
  | { step: 'cancelled'; id: string }

export type ScheduleActionResult =
  | { ok: true; view: ScheduleActionView; doneKey?: string }
  | { ok: false; error: string; view?: ScheduleActionView }

// ─────────────────────────────────────────────────────────
// 읽기 · 쓰기 · 시계 · 비밀값 — 부르는 쪽이 넣는다
// ─────────────────────────────────────────────────────────

/** 표에 넣을 한 행 — 🔴 값은 전부 미리보기 plan 에서 온다(S1) */
export type ScheduleInsertRow = {
  boardType: string
  title: string
  contentHtml: string
  authorCriteria: { ageBands: string[]; children: TriState; work: TriState }
  authorPersonaId: string
  publishAt: Date
  script: PlannedLine[]
  nextStepAt: Date | null
  tagSlugs: string[]
  photoRightsConfirmedAt: Date | null
  requestKey: string
  createdById: string
}

export type ScheduleComposeDeps = {
  now: () => Date
  /** 서명 키 — 없으면(16자 미만) 미리보기 · 저장 모두 멈춘다 */
  secret: string | null
  readCandidates: () => Promise<ScheduleCandidate[]>
  /** 그날(KST `YYYY-MM-DD`) 자동 글 배정이 있는 personaId */
  readAutoPostedOn: (date: string) => Promise<ReadonlySet<string>>
  readBlocksByUser: (userIds: readonly string[]) => Promise<ReadonlyMap<string, ReadonlySet<string>>>
  /** 켜 둔 태그 slug 전부(회원 글쓰기와 같은 표) */
  readActiveTagSlugs: () => Promise<ReadonlySet<string>>
  /** 🔴 requestKey 가 이미 있으면 duplicate(O2 — 이중 클릭 · 재전송) */
  insertSchedule: (row: ScheduleInsertRow) => Promise<{ kind: 'created'; id: string } | { kind: 'duplicate'; id: string | null }>
  readScheduleStatus: (id: string) => Promise<ScheduleStatus | null>
  /** 🔴 비교 후 바꾸기 — SCHEDULED 인 행만 CANCELLED 로. 바꿨으면 true */
  markCancelled: (id: string) => Promise<boolean>
}

export type ScheduleActor = { actorUserId: string } | null

export const SCHEDULE_DENIED = '권한이 없습니다.'
export const SCHEDULE_NEED_PREVIEW = '미리보기를 먼저 해 주세요. 미리보기에 보인 그대로 예약됩니다.'
export const SCHEDULE_PREVIEW_STALE = '미리보기가 오래됐습니다. 다시 미리보기를 눌러 주세요.'
export const SCHEDULE_PUBLISH_PASSED = '미리보기의 글 시각이 이미 지났습니다. 다시 미리보기를 눌러 주세요.'
export const SCHEDULE_TAG_UNKNOWN = '붙일 수 없는 태그가 있어요. 다시 골라 주세요.'
export const SCHEDULE_NO_SECRET = '서버 설정이 빠져 예약을 만들 수 없습니다(AUTH_SECRET).'
/** 미리보기 서명이 살아 있는 시간 — 그 뒤 저장은 다시 미리보기 */
export const SCHEDULE_PREVIEW_TTL_MS = 30 * 60 * 1000

// ─────────────────────────────────────────────────────────
// 서명 — S1 의 「미리보기에서 나온 값」 증명
// ─────────────────────────────────────────────────────────

/** 용도 이름을 붙인 HMAC — 같은 세션 비밀값을 다른 용도와 섞지 않는다 */
export function signSchedulePlan(secret: string, actorUserId: string, issuedAt: string, planJson: string): string {
  return createHmac('sha256', secret)
    .update(`soransoran:operator-schedule-preview:v1\u0000${actorUserId}\u0000${issuedAt}\u0000${planJson}`, 'utf8')
    .digest('hex')
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

export function scheduleSecretOf(env: NodeJS.ProcessEnv): string | null {
  const value = env.AUTH_SECRET ?? env.NEXTAUTH_SECRET
  return typeof value === 'string' && value.trim().length >= 16 ? value : null
}

// ─────────────────────────────────────────────────────────
// 폼 → 입력
// ─────────────────────────────────────────────────────────

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? '').trim()
const tri = (v: string): TriState => (v === 'yes' || v === 'no' ? v : 'any')
const SEED_RE = /^[A-Za-z0-9-]{8,64}$/

/**
 * 대본 JSON → 줄들. 🔴 모양만 본다(배열 · 본문 문자열 · replyTo 정수 또는 null · byAuthor 참거짓).
 * 내용 규칙(길이 · 금지어 · 답글 대상)은 핵심의 입력 검사가 본다. 모양이 틀리면 null.
 */
export function parseScriptJson(raw: string): ScriptLineInput[] | null {
  let v: unknown
  try { v = JSON.parse(raw === '' ? '[]' : raw) } catch { return null }
  if (!Array.isArray(v)) return null
  const out: ScriptLineInput[] = []
  for (const item of v) {
    if (item === null || typeof item !== 'object') return null
    const o = item as Record<string, unknown>
    if (typeof o.body !== 'string') return null
    const replyTo = o.replyTo === null || o.replyTo === undefined ? null : o.replyTo
    if (replyTo !== null && !Number.isInteger(replyTo)) return null
    out.push({ body: o.body, replyTo: replyTo as number | null, byAuthor: o.byAuthor === true })
  }
  return out
}

export function scheduleInputOf(fd: FormData): { input: ScheduleInput } | { error: string } {
  const script = parseScriptJson(str(fd, 'script'))
  if (script === null) return { error: '댓글 대본을 읽지 못했습니다. 새로고침 후 다시 시도해 주세요.' }
  return {
    input: {
      boardType: str(fd, 'boardType'),
      title: str(fd, 'title'),
      content: str(fd, 'content'),
      tagSlugs: fd.getAll('tags').map((t) => String(t).trim()).filter((t) => t !== ''),
      criteria: {
        ageBands: fd.getAll('ageBands').map((t) => String(t).trim()).filter((t) => t !== ''),
        children: tri(str(fd, 'children')),
        work: tri(str(fd, 'work')),
      },
      date: str(fd, 'date'),
      timeBand: str(fd, 'timeBand'),
      script,
      photoRightsConfirmed: str(fd, 'photoRights') === 'yes',
    },
  }
}

// ─────────────────────────────────────────────────────────
// 걸린 검사 → 화면 줄
// ─────────────────────────────────────────────────────────

const FIELD_LABEL: Record<ScheduleIssue['field'], string> = {
  board: '게시판', title: '제목', content: '본문', tags: '태그', photo: '사진', criteria: '글쓴이 조건',
  date: '날짜', timeBand: '시간대', script: '댓글 대본',
}
const SNIPPET_SIDE = 20

/** 입력 검사가 위치를 잰 글자(제목 · 본문 글자 · 대본 줄 본문)를 같은 방식으로 다시 만든다 */
function sourcesOf(input: ScheduleInput): { title: string; text: string; lines: string[] } {
  const raw = input.content.trim()
  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw
  return { title: input.title.trim(), text: postContentToText(content), lines: input.script.map((l) => l.body.trim()) }
}

export function issueViewOf(issue: ScheduleIssue, input: ScheduleInput): ScheduleIssueView {
  const src = sourcesOf(input)
  const where = issue.field === 'script' && issue.line !== undefined
    ? `${FIELD_LABEL.script} ${issue.line + 1}번 줄`
    : FIELD_LABEL[issue.field]
  const text = issue.field === 'title' ? src.title
    : issue.field === 'content' ? src.text
      : issue.field === 'script' && issue.line !== undefined ? (src.lines[issue.line] ?? '')
        : ''
  let snippet: ScheduleIssueView['snippet'] = null
  if (issue.start !== undefined && issue.start >= 0 && issue.start < text.length) {
    const len = issue.end !== undefined ? issue.end - issue.start : (issue.matchedText ?? issue.names?.[0] ?? '').length
    if (len > 0) {
      const end = Math.min(text.length, issue.start + len)
      snippet = {
        before: (issue.start > SNIPPET_SIDE ? '…' : '') + text.slice(Math.max(0, issue.start - SNIPPET_SIDE), issue.start),
        hit: text.slice(issue.start, end),
        after: text.slice(end, end + SNIPPET_SIDE) + (end + SNIPPET_SIDE < text.length ? '…' : ''),
      }
    }
  }
  return { where, message: issue.message, snippet, names: issue.names ?? [] }
}

// ─────────────────────────────────────────────────────────
// ① 미리보기
// ─────────────────────────────────────────────────────────

export async function previewScheduleAction(deps: ScheduleComposeDeps, actor: ScheduleActor, fd: FormData): Promise<ScheduleActionResult> {
  if (actor === null) return { ok: false, error: SCHEDULE_DENIED }
  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }
  const parsed = scheduleInputOf(fd)
  if ('error' in parsed) return { ok: false, error: parsed.error }
  const { input } = parsed
  const fingerprint = str(fd, 'fingerprint')
  const askedSeed = str(fd, 'seed')
  const seed = SEED_RE.test(askedSeed) ? askedSeed : randomUUID()

  const now = deps.now()
  const [candidates, autoPosted, activeTags] = await Promise.all([
    deps.readCandidates(),
    deps.readAutoPostedOn(input.date),
    deps.readActiveTagSlugs(),
  ])
  const blocksByUser = await deps.readBlocksByUser(candidates.map((c) => c.userId))
  const preview = previewSchedule(input, { candidates, autoPostedToday: autoPosted, seed, nowMs: now.getTime(), blocksByUser })

  // 🔴 태그가 켜 둔 표에 있는지는 DB 를 읽는 이쪽이 본다(핵심은 개수 · 중복만) — 회원 글쓰기와 같은 거절
  const unknownTags = input.tagSlugs.filter((t) => !activeTags.has(t))
  const tagIssue: ScheduleIssueView[] = unknownTags.length > 0
    ? [{ where: FIELD_LABEL.tags, message: SCHEDULE_TAG_UNKNOWN, snippet: null, names: unknownTags }]
    : []

  if (!preview.ok || tagIssue.length > 0) {
    return {
      ok: true,
      view: {
        step: 'preview',
        preview: {
          ok: false, fingerprint, seed,
          issues: [...(preview.ok ? [] : preview.issues.map((i) => issueViewOf(i, input))), ...tagIssue],
          authorReasons: preview.ok ? [] : preview.authorReasons,
          commenterReasons: preview.ok ? [] : preview.commenterReasons,
        },
      },
    }
  }

  const plan = preview.plan
  const planJson = JSON.stringify(plan)
  const issuedAt = now.toISOString()
  const token = signSchedulePlan(deps.secret, actor.actorUserId, issuedAt, planJson)
  return {
    ok: true,
    view: {
      step: 'preview',
      preview: {
        ok: true, fingerprint, seed,
        boardLabel: boardLabel(plan.input.boardType as BoardType),
        title: plan.input.title,
        contentText: postContentToText(plan.input.content),
        tagSlugs: plan.input.tagSlugs,
        hasImage: plan.input.hasImage,
        authorName: plan.author.nickname,
        authorCode: plan.author.code,
        authorAutoPostedToday: plan.authorAutoPostedToday,
        publishAtLabel: formatKst(new Date(plan.publishAt)),
        lines: plan.lines.map((l, i) => ({
          n: i + 1, body: l.body, replyToN: l.replyTo === null ? null : l.replyTo + 1, byAuthor: l.byAuthor,
          nickname: l.nickname, code: l.byAuthor ? plan.author.code : codeOf(candidates, l.personaId), atLabel: formatKst(new Date(l.at)),
        })),
        planJson, issuedAt, token,
      },
    },
  }
}

const codeOf = (candidates: readonly ScheduleCandidate[], personaId: string): string =>
  candidates.find((c) => c.personaId === personaId)?.code ?? ''

// ─────────────────────────────────────────────────────────
// ② 저장 — S1: 서명을 맞춘 plan 을 그대로
// ─────────────────────────────────────────────────────────

/** 서명이 맞는 plan 만 돌려준다 — 🔴 서명이 틀리면 JSON 을 읽지도 않는다 */
export function verifiedPlanOf(
  secret: string, actorUserId: string, fd: FormData, nowMs: number,
): { plan: SchedulePlan } | { error: string } {
  const planJson = String(fd.get('planJson') ?? '')
  const issuedAt = str(fd, 'issuedAt')
  const token = str(fd, 'token')
  // 🔴 값이 비어도 서명 대조에서 떨어진다(빈 서명은 길이가 다르다) — 따로 막는 줄을 두지 않는다
  if (!sameToken(signSchedulePlan(secret, actorUserId, issuedAt, planJson), token)) return { error: SCHEDULE_NEED_PREVIEW }
  const issuedMs = Date.parse(issuedAt)
  if (!Number.isFinite(issuedMs) || issuedMs > nowMs || nowMs - issuedMs > SCHEDULE_PREVIEW_TTL_MS) return { error: SCHEDULE_PREVIEW_STALE }
  let plan: SchedulePlan
  try { plan = JSON.parse(planJson) as SchedulePlan } catch { return { error: SCHEDULE_NEED_PREVIEW } }
  if (!(Date.parse(plan.publishAt) > nowMs)) return { error: SCHEDULE_PUBLISH_PASSED }
  return { plan }
}

/** plan → 표의 한 행. 🔴 고르지도 계산하지도 않는다 — 옮겨 담기만(S1) */
export function insertRowOf(plan: SchedulePlan, requestKey: string, createdById: string, now: Date): ScheduleInsertRow {
  const publishAt = new Date(plan.publishAt)
  return {
    boardType: plan.input.boardType,
    title: plan.input.title,
    contentHtml: plan.input.content,
    authorCriteria: plan.input.criteria,
    authorPersonaId: plan.author.personaId,
    publishAt,
    script: plan.lines,
    nextStepAt: nextStepAtOf({ status: 'SCHEDULED', publishAt, postId: null, script: plan.lines }),
    tagSlugs: plan.input.tagSlugs,
    // 사진이 있을 때만 — 입력 검사가 확인 없이는 미리보기를 내주지 않는다
    photoRightsConfirmedAt: plan.input.hasImage ? now : null,
    requestKey,
    createdById,
  }
}

export async function saveScheduleAction(deps: ScheduleComposeDeps, actor: ScheduleActor, fd: FormData): Promise<ScheduleActionResult> {
  if (actor === null) return { ok: false, error: SCHEDULE_DENIED }
  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }
  const requestKey = str(fd, 'requestKey')
  if (requestKey === '') return { ok: false, error: '다시 시도해 주세요.' }
  const now = deps.now()
  const v = verifiedPlanOf(deps.secret, actor.actorUserId, fd, now.getTime())
  if ('error' in v) return { ok: false, error: v.error }
  const activeTags = await deps.readActiveTagSlugs()
  if (v.plan.input.tagSlugs.some((t) => !activeTags.has(t))) return { ok: false, error: SCHEDULE_TAG_UNKNOWN }

  const row = insertRowOf(v.plan, requestKey, actor.actorUserId, now)
  const res = await deps.insertSchedule(row)
  const publishAtLabel = formatKst(row.publishAt)
  // 🔴 같은 요청 키 = 이미 저장된 그 요청(이중 클릭 · 재전송) — 두 번째 행을 만들지 않고 성공으로 답한다
  return { ok: true, doneKey: requestKey, view: { step: 'saved', id: res.id ?? '', publishAtLabel } }
}

// ─────────────────────────────────────────────────────────
// ③ 취소 — 나간 줄은 그대로 · 남은 걸음만 멈춘다
// ─────────────────────────────────────────────────────────

export async function cancelScheduleAction(deps: ScheduleComposeDeps, actor: ScheduleActor, fd: FormData): Promise<ScheduleActionResult> {
  if (actor === null) return { ok: false, error: SCHEDULE_DENIED }
  const id = str(fd, 'id')
  if (id === '') return { ok: false, error: '예약을 찾지 못했습니다.' }
  const status = await deps.readScheduleStatus(id)
  if (status === null) return { ok: false, error: '예약을 찾지 못했습니다.' }
  if (!canTransitionSchedule(status, 'CANCELLED')) return { ok: false, error: '이미 끝났거나 취소된 예약입니다.' }
  // 🔴 실행기와 겹치면 비교 후 바꾸기가 하나만 이기게 한다 — 졌으면 상태가 이미 바뀐 것이다
  if (!(await deps.markCancelled(id))) return { ok: false, error: '이미 끝났거나 취소된 예약입니다.' }
  return { ok: true, view: { step: 'cancelled', id } }
}
