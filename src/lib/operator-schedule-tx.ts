/**
 * 예약 글 — 저장 · 실행기 · 끝점 판정 (DB 쓰기 · 시계는 부르는 쪽이 넘긴다)
 *
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (O1 · O2 · O7 · S1 · S2 · S4).
 * 고르기 · 시각 · 때가 된 걸음은 순수 핵심(operator-schedule.ts)이 정하고, 이 파일은 그 결과를 쓰기만 한다.
 *
 * 🔴 쓰기는 기존 운영 tx 를 그대로 탄다 — 글 = createPersonaVoicePostTx(PV 행 · OPERATOR · personaId 없음) ·
 *    댓글 · 답글 = createPersonaVoiceCommentTx. 새 저장 모양을 만들지 않는다(O1).
 * 🔴 requestKey `sched:<행>:post` · `sched:<행>:c<줄>`(O2). 쓰기 tx 와 대본 갱신은 **다른 트랜잭션**이라
 *    「썼는데 대본 갱신이 끊김」이 생길 수 있다 → 다음 실행이 같은 키로 `duplicate` 를 받으면
 *    OperatorWriteLog 에서 그 키의 결과 id 를 읽어 대본을 채우고 다음 걸음으로 간다(유실 복구 · 두 번 쓰기 0).
 * 🔴 대본 갱신은 비교 후 쓰기 — updateMany({ id, updatedAt: 읽은 값, status: SCHEDULED }). 겹친 실행 · 취소와 부딪치면
 *    0 행이 되고, 그 행은 이번 실행에서 손을 뗀다(쓴 결과는 requestKey 가 지킨다). Raw SQL 0.
 * 🔴 S4 — 끝점은 production 에서만 실행한다(preview 는 운영 DB 를 같이 쓴다).
 */
import type { Prisma, PrismaClient } from '@prisma/client'

import { isWritableBoardType } from './board-registry'
import { sourceNameHitsIn } from './collect-sources'
import { MAX_COMMENT_LENGTH, MIN_COMMENT_LENGTH } from './comment-policy'
import { checkContent } from './content-guard'
import { judgeKstQuietWindow, PERSONA_VOICE_QUIET_WINDOW } from './kst-write-quiet-window'
import type { ComposeResult } from './operator-compose-tx'
import { createPersonaVoiceCommentTx, createPersonaVoicePostTx } from './operator-persona-voice-tx'
import {
  dueSteps, nextStepAtOf,
  type DueStep, type PlannedLine, type ScheduleRowFacts, type ScheduleStatus, type SchedulePlan,
} from './operator-schedule'
import { isOperatorBoard, judgeOperatorTitle } from './operator-writer'
import { validCleanupAuthorization } from './post-exposure-cleanup'
import { checkPostContent } from './post-guard-check'
import { isHtmlContent, postContentToText, sanitizePostHtml } from './post-html'
import { MAX_POST_CONTENT_LENGTH, MIN_POST_CONTENT_LENGTH } from './post-policy'

// ─────────────────────────────────────────────────────────
// 대본 JSON — 표의 한 칸(PlannedLine[])
// ─────────────────────────────────────────────────────────

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNullableStr = (v: unknown): v is string | null => v === null || typeof v === 'string'

/**
 * 표의 대본 칸을 읽는다 — 모양이 하나라도 어긋나면 null(그 행은 FAILED). 🔴 몰래 고쳐 쓰지 않는다.
 * 답글 대상은 앞 줄만(저장 검사와 같은 계약).
 */
export function parseScheduleScript(json: unknown): PlannedLine[] | null {
  if (!Array.isArray(json)) return null
  const lines: PlannedLine[] = []
  for (let i = 0; i < json.length; i++) {
    const l: unknown = json[i]
    if (typeof l !== 'object' || l === null || Array.isArray(l)) return null
    const o = l as Record<string, unknown>
    const replyTo = o.replyTo
    if (!(replyTo === null || (typeof replyTo === 'number' && Number.isInteger(replyTo) && replyTo >= 0 && replyTo < i))) return null
    if (!isStr(o.body) || typeof o.byAuthor !== 'boolean') return null
    if (!isStr(o.personaId) || !isStr(o.pvCode) || !isStr(o.userId) || !isStr(o.nickname)) return null
    if (!isStr(o.at) || !Number.isFinite(Date.parse(o.at))) return null
    if (!isNullableStr(o.commentId) || !isNullableStr(o.skipped)) return null
    lines.push({
      body: o.body, replyTo, byAuthor: o.byAuthor,
      personaId: o.personaId, pvCode: o.pvCode, userId: o.userId, nickname: o.nickname,
      at: o.at, commentId: o.commentId, skipped: o.skipped,
    })
  }
  return lines
}

// ─────────────────────────────────────────────────────────
// 저장 · 취소 — 화면(작업자 A)의 액션이 부른다
// ─────────────────────────────────────────────────────────

export type SaveScheduleResult =
  | { kind: 'created'; id: string }
  | { kind: 'duplicate'; id: string | null }
  /** code 가 있으면 사람이 고칠 수 있는 거절 — PUBLISH_AT_PASSED = 미리보기의 글 시각이 이미 지났다(다시 미리보기) */
  | { kind: 'error'; message: string; code?: 'PUBLISH_AT_PASSED' }

export const SCHEDULE_SAVE_MESSAGE = {
  error: '예약을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  publishAtPassed: '미리보기의 글 시각이 이미 지났습니다. 다시 미리보기를 눌러 시각을 새로 고른 뒤 저장해 주세요.',
} as const

/**
 * 🔴 S1 — 미리보기 결과(plan)를 **그대로** 고정한다. 사람 · 시각을 여기서 다시 고르지 않는다.
 * requestKey 가 같으면(이중 클릭) 새 행을 만들지 않고 앞 행을 돌려준다.
 * 🔴 글 시각이 이미 지났으면 거절한다(PUBLISH_AT_PASSED) — 저장 즉시 실행기가 「정한 시각」 아닌 때에 내보내지 않게.
 *    같은 requestKey 로 이미 저장된 행이 있으면 그 행을 돌려준다(이중 클릭 사이에 시각이 지난 경우).
 */
export async function saveScheduledThread(
  db: PrismaClient,
  plan: SchedulePlan,
  opts: { requestKey: string; createdById: string; now: Date },
): Promise<SaveScheduleResult> {
  const publishAt = new Date(plan.publishAt)
  if (!(publishAt.getTime() > opts.now.getTime())) {
    const prev = await db.scheduledThread.findUnique({ where: { requestKey: opts.requestKey }, select: { id: true } })
    if (prev !== null) return { kind: 'duplicate', id: prev.id }
    return { kind: 'error', message: SCHEDULE_SAVE_MESSAGE.publishAtPassed, code: 'PUBLISH_AT_PASSED' }
  }
  try {
    const row = await db.scheduledThread.create({
      data: {
        status: 'SCHEDULED',
        boardType: plan.input.boardType,
        title: plan.input.title,
        contentHtml: plan.input.content,
        authorCriteria: plan.input.criteria as unknown as Prisma.InputJsonValue,
        authorPersonaId: plan.author.personaId,
        publishAt,
        script: plan.lines.map((l) => ({ ...l, commentId: null, skipped: null })) as unknown as Prisma.InputJsonValue,
        nextStepAt: publishAt,
        tagSlugs: plan.input.tagSlugs,
        photoRightsConfirmedAt: plan.input.hasImage ? opts.now : null,
        requestKey: opts.requestKey,
        createdById: opts.createdById,
      },
      select: { id: true },
    })
    return { kind: 'created', id: row.id }
  } catch (err) {
    if ((err as { code?: unknown })?.code === 'P2002') {
      const prev = await db.scheduledThread.findUnique({ where: { requestKey: opts.requestKey }, select: { id: true } })
      return { kind: 'duplicate', id: prev?.id ?? null }
    }
    console.error('[operator-schedule-save]', (err as Error)?.message)
    return { kind: 'error', message: SCHEDULE_SAVE_MESSAGE.error }
  }
}

/**
 * 예약 취소 — SCHEDULED 에서만. 이미 나간 글 · 줄은 그대로 두고 남은 걸음만 멈춘다.
 * 🔴 취소 뒤 유실 복구를 한 번 돈다 — 실행기가 쓰고 대본에 적기 직전에 취소가 끼면(비교 후 쓰기가 0 행)
 *    나간 글 · 줄이 대본에 빠진다. 작성 기록(requestKey)에서 채워 목록에 「나감」으로 보이게 한다.
 */
export async function cancelScheduledThread(db: PrismaClient, id: string): Promise<{ kind: 'cancelled' | 'not-scheduled' }> {
  const r = await db.scheduledThread.updateMany({
    where: { id, status: 'SCHEDULED' },
    data: { status: 'CANCELLED', nextStepAt: null },
  })
  if (r.count !== 1) return { kind: 'not-scheduled' }
  await backfillWrittenSteps(db, id)
  return { kind: 'cancelled' }
}

/** 취소된 행의 대본에 이미 나간 글 · 줄을 기록에서 채운다(한 번 · 비교 후 쓰기). 채울 것이 없으면 쓰기 0 */
async function backfillWrittenSteps(db: PrismaClient, id: string): Promise<number> {
  const row = await db.scheduledThread.findUnique({ where: { id }, select: { status: true, postId: true, script: true, updatedAt: true } })
  if (row === null || row.status !== 'CANCELLED') return 0
  const script = parseScheduleScript(row.script)
  if (script === null) return 0
  let filled = 0
  let postId = row.postId
  if (postId === null) {
    const logged = await readLoggedTarget(db, scheduleRequestKey.post(id))
    if (logged !== null && (await db.post.findUnique({ where: { id: logged }, select: { id: true } })) !== null) {
      postId = logged
      filled += 1
    }
  }
  const next = [...script]
  for (let i = 0; i < next.length; i++) {
    const l = next[i]!
    if (l.commentId !== null || l.skipped !== null) continue
    const logged = await readLoggedTarget(db, scheduleRequestKey.line(id, i))
    if (logged !== null) {
      next[i] = { ...l, commentId: logged }
      filled += 1
    }
  }
  if (filled === 0) return 0
  await db.scheduledThread.updateMany({
    where: { id, status: 'CANCELLED', updatedAt: row.updatedAt },
    data: { postId, script: next as unknown as Prisma.InputJsonValue },
  })
  return filled
}

// ─────────────────────────────────────────────────────────
// S2 — 쓰기 직전 본문 재검사(금지어 · 출처 카페 이름 · 본문 정리)
// ─────────────────────────────────────────────────────────

/** 글 — 통과면 정리된 본문, 아니면 이유. 게시판이 지금 쓸 수 있는 곳인지도 본다(전환 스위치 · 운영 게시판) */
export function recheckSchedulePost(
  row: { boardType: string; title: string; contentHtml: string },
): { ok: true; content: string } | { ok: false; reason: string } {
  if (!isWritableBoardType(row.boardType) || !isOperatorBoard(row.boardType)) {
    return { ok: false, reason: `지금 쓸 수 없는 게시판입니다(${row.boardType}).` }
  }
  const titleError = judgeOperatorTitle(row.title)
  if (titleError !== null) return { ok: false, reason: titleError }
  const raw = row.contentHtml.trim()
  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw
  const text = postContentToText(content)
  if (text.length < MIN_POST_CONTENT_LENGTH || text.length > MAX_POST_CONTENT_LENGTH) return { ok: false, reason: '본문 길이가 맞지 않습니다.' }
  const guard = checkPostContent({ title: row.title.trim(), text })
  if (guard !== null) return { ok: false, reason: guard.message }
  const names = [...sourceNameHitsIn(row.title), ...sourceNameHitsIn(text)]
  if (names.length > 0) return { ok: false, reason: `출처 카페 이름이 들어 있습니다: ${[...new Set(names)].join(' · ')}` }
  return { ok: true, content }
}

/** 대본 줄 — 통과면 null, 아니면 건너뛸 이유 */
export function recheckScheduleLine(body: string): string | null {
  const t = body.trim()
  if (t.length < MIN_COMMENT_LENGTH || t.length > MAX_COMMENT_LENGTH) return '줄 길이가 맞지 않습니다.'
  const g = checkContent(t, { audience: 'user' })
  if (!g.ok) return g.reason
  const names = sourceNameHitsIn(t)
  if (names.length > 0) return `출처 카페 이름이 들어 있습니다: ${names.join(' · ')}`
  return null
}

// ─────────────────────────────────────────────────────────
// 실행기
// ─────────────────────────────────────────────────────────

/** 한 번 실행에서 쓰는 걸음 상한 — 1분마다 돌고, 걸음 하나는 tx 하나(수십 ms)라 Vercel 함수 시간(60초) 안이다 */
export const SCHEDULE_RUN_MAX_STEPS = 20

/**
 * 🔴 일시 오류가 걸음의 때보다 이만큼 넘게 이어지면 그 예약은 FAILED(아침 보고).
 *    막는 사고: 1분마다 끝없이 다시 부름 · 정한 시간대를 벗어나 뒤늦게 나가는 글(시간대 충실).
 */
export const SCHEDULE_STEP_STALE_MS = 60 * 60_000

export const scheduleRequestKey = {
  post: (id: string): string => `sched:${id}:post`,
  line: (id: string, line: number): string => `sched:${id}:c${line}`,
} as const

export type ScheduleRunReport = {
  /** 때가 된 행 수(이번에 집은 것) */
  rows: number
  posts: number
  comments: number
  /** 유실 복구 — duplicate 를 받아 기록에서 id 를 채운 걸음 */
  recovered: number
  /** 건너뛴 줄(S2 · 원댓글 없음) */
  skipped: number
  /** FAILED 로 멈춘 행 */
  failed: number
  /** 다음 실행으로 미룬 행 — 일시 오류 · 쉼 창 */
  retried: number
  deferred: number
  /** 비교 후 쓰기가 0 행 — 겹친 실행 · 취소 */
  conflicts: number
  /** 끝난 행(DONE) */
  done: number
}

const emptyReport = (): ScheduleRunReport => ({
  rows: 0, posts: 0, comments: 0, recovered: 0, skipped: 0, failed: 0, retried: 0, deferred: 0, conflicts: 0, done: 0,
})

/**
 * 쓰기 함수 — 기본은 운영 tx 둘. 🔴 시험만 바꿔 끼운다(실행기 갈래를 DB 없이 본다). 운영 경로는 인자를 넘기지 않는다.
 */
export type ScheduleWriters = {
  post: (db: PrismaClient, input: Parameters<typeof createPersonaVoicePostTx>[1]) => Promise<ComposeResult>
  comment: (db: PrismaClient, input: Parameters<typeof createPersonaVoiceCommentTx>[1]) => Promise<ComposeResult>
}

const DEFAULT_WRITERS: ScheduleWriters = { post: createPersonaVoicePostTx, comment: createPersonaVoiceCommentTx }

const ROW_SELECT = {
  id: true, status: true, boardType: true, title: true, contentHtml: true, authorPersonaId: true,
  publishAt: true, script: true, tagSlugs: true, postId: true, createdById: true, updatedAt: true,
} as const

type RawRow = {
  id: string
  status: ScheduleStatus
  boardType: string
  title: string
  contentHtml: string
  authorPersonaId: string
  publishAt: Date
  script: Prisma.JsonValue
  tagSlugs: string[]
  postId: string | null
  createdById: string
  updatedAt: Date
}

type Row = Omit<RawRow, 'script'> & { script: PlannedLine[] }

/** 한 걸음의 결과 — 대본 · 행에 남길 것 */
type Change =
  | { kind: 'post'; postId: string }
  | { kind: 'comment'; line: number; commentId: string }
  | { kind: 'skip'; line: number; reason: string }
  | { kind: 'fail'; error: string }
  | { kind: 'sync' }

type StepOutcome =
  | { kind: 'change'; change: Change; recovered: boolean }
  | { kind: 'retry' }
  | { kind: 'deferred' }

const factsOf = (r: Pick<Row, 'status' | 'publishAt' | 'postId' | 'script'>): ScheduleRowFacts => ({
  status: r.status, publishAt: r.publishAt, postId: r.postId, script: r.script,
})

/** 변경을 행에 얹은 결과 — 상태 · 다음 걸음 시각까지 같이 맞춘다 */
export function applyScheduleChange(
  row: Pick<Row, 'status' | 'publishAt' | 'postId' | 'script'>,
  change: Change,
): { status: ScheduleStatus; postId: string | null; script: PlannedLine[]; nextStepAt: Date | null; error: string | null } {
  if (change.kind === 'fail') {
    return { status: 'FAILED', postId: row.postId, script: [...row.script], nextStepAt: null, error: change.error }
  }
  const script = row.script.map((l) => ({ ...l }))
  let postId = row.postId
  if (change.kind === 'post') postId = change.postId
  if (change.kind === 'comment') script[change.line] = { ...script[change.line]!, commentId: change.commentId }
  if (change.kind === 'skip') script[change.line] = { ...script[change.line]!, skipped: change.reason }
  if (row.status !== 'SCHEDULED') return { status: row.status, postId, script, nextStepAt: null, error: null }
  const next = nextStepAtOf({ status: 'SCHEDULED', publishAt: row.publishAt, postId, script })
  return { status: next === null ? 'DONE' : 'SCHEDULED', postId, script, nextStepAt: next, error: null }
}

/** OperatorWriteLog 에서 그 requestKey 의 결과 id — 유실 복구 */
async function readLoggedTarget(db: PrismaClient, requestKey: string): Promise<string | null> {
  const log = await db.operatorWriteLog.findUnique({ where: { requestKey }, select: { targetId: true } })
  return log?.targetId ?? null
}

async function runPostStep(db: PrismaClient, row: Row, writers: ScheduleWriters): Promise<StepOutcome> {
  const re = recheckSchedulePost(row)
  if (!re.ok) return { kind: 'change', change: { kind: 'fail', error: `S2 글 재검사: ${re.reason}` }, recovered: false }
  const requestKey = scheduleRequestKey.post(row.id)
  const r: ComposeResult = await writers.post(db, {
    personaId: row.authorPersonaId,
    boardType: row.boardType as Parameters<typeof createPersonaVoicePostTx>[1]['boardType'],
    title: row.title.trim(),
    content: re.content,
    actorUserId: row.createdById,
    requestKey,
    tagSlugs: row.tagSlugs,
  })
  if (r.kind === 'created') return { kind: 'change', change: { kind: 'post', postId: r.targetId }, recovered: false }
  // 🔴 S2 — 글쓴이가 자격을 잃었다 → 그 예약은 멈춘다(다른 사람으로 몰래 바꾸지 않는다)
  if (r.kind === 'blocked') return { kind: 'change', change: { kind: 'fail', error: `글쓴이 자격(S2): ${r.message}` }, recovered: false }
  if (r.kind === 'duplicate') {
    const postId = await readLoggedTarget(db, requestKey)
    if (postId === null) return { kind: 'change', change: { kind: 'fail', error: '중복 키인데 작성 기록이 없습니다.' }, recovered: false }
    const exists = await db.post.findUnique({ where: { id: postId }, select: { id: true } })
    if (exists === null) return { kind: 'change', change: { kind: 'fail', error: '이미 쓴 글이 지워졌습니다.' }, recovered: false }
    return { kind: 'change', change: { kind: 'post', postId }, recovered: true }
  }
  return { kind: 'retry' }
}

async function runCommentStep(
  db: PrismaClient,
  row: Row,
  step: Extract<DueStep, { kind: 'comment' }>,
  now: Date,
  writers: ScheduleWriters,
): Promise<StepOutcome> {
  // 🔴 Persona 목소리 쉼 창(임시 · B3 에서 지움) — 건너뛰지 않고 미룬다. 창이 끝나면 다음 실행이 쓴다
  if (!judgeKstQuietWindow(now, PERSONA_VOICE_QUIET_WINDOW).ok) return { kind: 'deferred' }
  const line = row.script[step.line]!
  const bad = recheckScheduleLine(line.body)
  if (bad !== null) return { kind: 'change', change: { kind: 'skip', line: step.line, reason: `S2 줄 재검사: ${bad}` }, recovered: false }
  const parentId = step.parentLine === null ? null : row.script[step.parentLine]?.commentId ?? null
  if (step.parentLine !== null && parentId === null) {
    return { kind: 'change', change: { kind: 'skip', line: step.line, reason: 'PARENT_MISSING' }, recovered: false }
  }
  const requestKey = scheduleRequestKey.line(row.id, step.line)
  const r: ComposeResult = await writers.comment(db, {
    personaId: line.personaId,
    postId: row.postId!,
    content: line.body.trim(),
    actorUserId: row.createdById,
    requestKey,
    now,
    ...(parentId !== null ? { parentId } : {}),
  })
  if (r.kind === 'created') return { kind: 'change', change: { kind: 'comment', line: step.line, commentId: r.targetId }, recovered: false }
  // 🔴 S2 — 댓글러가 자격을 잃었다(또는 글 · 부모가 닫혔다) → 그 줄만 건너뛰고 기록
  if (r.kind === 'blocked') return { kind: 'change', change: { kind: 'skip', line: step.line, reason: r.message }, recovered: false }
  if (r.kind === 'duplicate') {
    const commentId = await readLoggedTarget(db, requestKey)
    if (commentId === null) return { kind: 'change', change: { kind: 'skip', line: step.line, reason: '중복 키인데 작성 기록이 없습니다.' }, recovered: false }
    return { kind: 'change', change: { kind: 'comment', line: step.line, commentId }, recovered: true }
  }
  return { kind: 'retry' }
}

/**
 * 비교 후 쓰기 — 읽은 updatedAt · SCHEDULED 그대로일 때만. 🔴 updatedAt 을 직접 넣어 다음 비교의 기준을 손에 쥔다
 * (같은 ms 에 두 번 갱신해도 값이 같아지지 않게 앞 값 +1ms 이상).
 */
async function persist(db: PrismaClient, row: Row, change: Change): Promise<Row | null> {
  const next = applyScheduleChange(row, change)
  const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1))
  const r = await db.scheduledThread.updateMany({
    where: { id: row.id, updatedAt: row.updatedAt, status: 'SCHEDULED' },
    data: {
      status: next.status,
      postId: next.postId,
      script: next.script as unknown as Prisma.InputJsonValue,
      nextStepAt: next.nextStepAt,
      ...(next.error !== null ? { error: next.error } : {}),
      updatedAt,
    },
  })
  if (r.count !== 1) return null
  return { ...row, status: next.status, postId: next.postId, script: next.script, updatedAt }
}

/**
 * 때가 된 예약을 쓴다 — `status=SCHEDULED AND nextStepAt <= now`(색인) 를 오래된 순으로. 할 일 0 이면 그 조회 1번.
 * 🔴 한 걸음 쓸 때마다 행을 갱신하고 dueSteps 를 다시 부른다(쓰다 건너뛴 줄이 뒤 답글에 반영되게).
 */
export async function runDueSchedules(
  db: PrismaClient,
  now: Date,
  opts: { maxSteps?: number; writers?: ScheduleWriters } = {},
): Promise<ScheduleRunReport> {
  const maxSteps = opts.maxSteps ?? SCHEDULE_RUN_MAX_STEPS
  const writers = opts.writers ?? DEFAULT_WRITERS
  const report = emptyReport()
  const raws = (await db.scheduledThread.findMany({
    where: { status: 'SCHEDULED', nextStepAt: { lte: now } },
    orderBy: [{ nextStepAt: 'asc' }, { id: 'asc' }],
    take: maxSteps,
    select: ROW_SELECT,
  })) as RawRow[]
  report.rows = raws.length
  let steps = 0

  for (const raw of raws) {
    if (steps >= maxSteps) break
    const script = parseScheduleScript(raw.script)
    let row: Row | null = { ...raw, script: script ?? [] }
    if (script === null) {
      if ((await persist(db, row, { kind: 'fail', error: '대본 칸의 모양이 다릅니다.' })) === null) report.conflicts += 1
      else report.failed += 1
      continue
    }
    while (row !== null && row.status === 'SCHEDULED' && steps < maxSteps) {
      const due = dueSteps(factsOf(row), now.getTime())
      if (due.length === 0) {
        // nextStepAt 이 실제 다음 걸음과 어긋났다(손으로 고친 행 등) — 맞춰 두고 다음 행으로
        const saved = await persist(db, row, { kind: 'sync' })
        if (saved === null) report.conflicts += 1
        else if (saved.status === 'DONE') report.done += 1
        break
      }
      const step = due[0]!
      let outcome: StepOutcome
      if (step.kind === 'post') outcome = await runPostStep(db, row, writers)
      else if (step.kind === 'skip') outcome = { kind: 'change', change: { kind: 'skip', line: step.line, reason: step.reason }, recovered: false }
      else outcome = await runCommentStep(db, row, step, now, writers)

      if (outcome.kind === 'retry') {
        const dueAt = step.kind === 'post' ? row.publishAt.getTime() : Date.parse(row.script[step.line]!.at)
        if (now.getTime() - dueAt <= SCHEDULE_STEP_STALE_MS) { report.retried += 1; break }
        outcome = { kind: 'change', change: { kind: 'fail', error: `STEP_STALE: 걸음 때가 지난 지 60분 넘게 쓰지 못했습니다(${step.kind === 'post' ? '글' : `${step.line}번 줄`}).` }, recovered: false }
      }
      if (outcome.kind === 'deferred') { report.deferred += 1; break }
      steps += 1
      const saved = await persist(db, row, outcome.change)
      if (saved === null) { report.conflicts += 1; break }
      const c = outcome.change
      if (outcome.recovered) report.recovered += 1
      else if (c.kind === 'post') report.posts += 1
      else if (c.kind === 'comment') report.comments += 1
      if (c.kind === 'skip') report.skipped += 1
      if (c.kind === 'fail') report.failed += 1
      if (saved.status === 'DONE') report.done += 1
      row = saved
    }
  }
  return report
}

// ─────────────────────────────────────────────────────────
// 끝점 판정 — route.ts 는 이 함수에 요청 사실만 넘긴다(시험이 같은 갈래를 본다)
// ─────────────────────────────────────────────────────────

export type ScheduleEndpointResponse = { status: number; body: Record<string, unknown> | null }

/**
 * ① 비밀 없음 · 틀림 → 401(DB 0)  ② production 이 아님 → 200 · 아무것도 안 함(S4 · DB 0)  ③ production → 실행.
 * 🔴 비밀 검사가 환경 검사보다 먼저다 — 누구든 부를 수 있는 주소에서 환경을 알려 주지 않는다.
 */
export async function handleOperatorScheduleRequest(args: {
  authorization: string | null
  secret: string | undefined
  vercelEnv: string | undefined
  run: () => Promise<ScheduleRunReport>
}): Promise<ScheduleEndpointResponse> {
  if (!validCleanupAuthorization(args.authorization, args.secret)) return { status: 401, body: null }
  if (args.vercelEnv !== 'production') return { status: 200, body: { ok: true, ran: false, reason: 'NOT_PRODUCTION' } }
  try {
    const report = await args.run()
    return { status: 200, body: { ok: true, ran: true, ...report } }
  } catch (err) {
    console.error('[operator-schedule-run]', (err as Error)?.message)
    return { status: 500, body: { ok: false } }
  }
}
