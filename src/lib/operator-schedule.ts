/**
 * 예약 글 — 순수 핵심 (DB · 세션 · 네트워크 · 시계 없음)
 *
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (O4 · O5 · O7 · O8 · S1 · S2 · S3 · 고르는 순서).
 * 이 파일은 입력 검사 · 글쓴이/댓글러 고르기 · 시각 계산 · 때가 된 걸음 · 상태 전이만 한다. 읽기 · 쓰기는 부르는 쪽이다.
 *
 * 🔴 운영 레인 소유다(파일 이름에 persona- 접두사를 쓰지 않는다 — 그 접두사는 D100 레인 규칙 · 가드의 대상이다).
 * 🔴 D100 쪽에서 가져오는 것은 순수 값 · 함수 셋뿐이다 — 글 명단(`AUTHOR_ROSTER` · O8) · 첫 댓글 지연(`firstCommentDelayMs` · S3) ·
 *    다음 줄 시각(`slotTimesOf` · `slotDueAtMs` · S3). 모두 DB · 시계가 없다. 그 밖의 D100 모듈은 import 하지 않는다(operator-schedule-check 가 import 목록을 못박는다).
 * 🔴 `post-html`(server-only)을 부르므로 서버 전용이다. 클라이언트 컴포넌트는 `import type` 만 쓴다 — 값은 서버가 props 로 넘긴다.
 * 🔴 시각은 부르는 쪽이 `nowMs` 로 넘긴다. 같은 입력 · 같은 씨앗 · 같은 nowMs 면 언제나 같은 결과다(S1).
 */
import { createHash } from 'node:crypto'

import { isWritableBoardType, type WritableBoardType } from './board-registry'
import { sourceNameHitsIn } from './collect-sources'
import { COMMENT_TOO_LONG, COMMENT_TOO_SHORT, MAX_COMMENT_LENGTH, MIN_COMMENT_LENGTH } from './comment-policy'
import { checkContent } from './content-guard'
import { judgePersonaVoiceSpeaker } from './operator-persona-voice'
import { judgeOperatorTitle } from './operator-writer'
import { AUTHOR_ROSTER } from './persona-cohort'
import { firstCommentDelayMs } from './persona-comment-auto-lane'
import { presenceOf, presenceParamsOf, presenceRankKey } from './persona-presence'
import { kstHourOf, slotDueAtMs, slotTimesOf } from './persona-thread-plan'
import { checkPostContent } from './post-guard-check'
import { hasPostPhoto, isHtmlContent, postContentToText, sanitizePostHtml } from './post-html'
import { MAX_POST_CONTENT_LENGTH, MIN_POST_CONTENT_LENGTH, POST_CONTENT_TOO_LONG, POST_CONTENT_TOO_SHORT } from './post-policy'
import { judgeRealMember } from './real-member-gate'

// ─────────────────────────────────────────────────────────
// 타입
// ─────────────────────────────────────────────────────────

/** 예약 행 상태 — Prisma enum 은 표(0034)와 함께 들어온다. 그때 이 유니온과 같은 값이어야 한다 */
export type ScheduleStatus = 'SCHEDULED' | 'DONE' | 'CANCELLED' | 'FAILED'
export const SCHEDULE_STATUSES: readonly ScheduleStatus[] = ['SCHEDULED', 'DONE', 'CANCELLED', 'FAILED']

/** 있음 · 없음 · 상관없음 */
export type TriState = 'any' | 'yes' | 'no'

/** 고를 수 있는 나이대 — 나이 게시판 셋과 같은 칸 */
export const SCHEDULE_AGE_BANDS = ['30대', '40대', '50대+'] as const
export type ScheduleAgeBand = (typeof SCHEDULE_AGE_BANDS)[number]

/** 글쓴이 조건. `ageBands` 가 비면 나이 상관없음 */
export type AuthorCriteria = {
  ageBands: string[]
  children: TriState
  work: TriState
}

/**
 * 시간대 — 「지금 바로」(기본값 · 맨 앞) + KST 여섯 칸(끝 시각은 들어가지 않는다).
 * 「지금 바로」는 시각이 없다 — 창을 지금에서 만든다(`validateScheduleInput`). 폼은 맨 앞 칸을 기본값으로 쓴다.
 */
type HourBandId = 'dawn' | 'morning' | 'lunch' | 'afternoon' | 'evening' | 'night'
export type TimeBandId = 'now' | HourBandId
export type TimeBand = { id: 'now'; label: string } | { id: HourBandId; label: string; startHour: number; endHour: number }
export const TIME_BANDS: readonly TimeBand[] = [
  { id: 'now', label: '지금 바로' },
  { id: 'dawn', label: '새벽', startHour: 0, endHour: 6 },
  { id: 'morning', label: '아침', startHour: 6, endHour: 9 },
  { id: 'lunch', label: '점심', startHour: 11, endHour: 14 },
  { id: 'afternoon', label: '오후', startHour: 14, endHour: 18 },
  { id: 'evening', label: '저녁', startHour: 18, endHour: 21 },
  { id: 'night', label: '밤', startHour: 21, endHour: 24 },
]

/** 대본 한 줄(입력). `replyTo` = 앞 줄 번호(0부터) · `byAuthor` = 글쓴이 답글 */
export type ScriptLineInput = {
  body: string
  replyTo: number | null
  byAuthor: boolean
}

/** 화면이 보내는 예약 입력 */
export type ScheduleInput = {
  boardType: string
  title: string
  /** 작성기 본문(HTML 또는 평문) — 검사가 정리(sanitize)한 값을 돌려준다 */
  content: string
  tagSlugs: string[]
  criteria: AuthorCriteria
  /** KST 날짜 `YYYY-MM-DD` — 「지금 바로」면 읽지 않는다 */
  date: string
  timeBand: string
  script: ScriptLineInput[]
  /** 사진 권리 확인(직접 찍음 · 허락받음 · 무료 라이선스) — 본문에 사진이 있을 때만 본다 */
  photoRightsConfirmed: boolean
}

/** 검사를 지난 입력 — 저장은 이 값으로만 한다 */
export type ValidScheduleInput = {
  boardType: WritableBoardType
  title: string
  /** 🔴 정리(sanitize)를 지난 본문 */
  content: string
  tagSlugs: string[]
  /** 🔴 나이 게시판이면 게시판에서 나온 나이대로 바뀐 조건 */
  criteria: AuthorCriteria
  /** 창이 시작하는 KST 날짜 — 칸이면 입력 날짜, 「지금 바로」면 창 시작 시각의 날짜(오늘) */
  date: string
  timeBand: TimeBandId
  /** 고를 수 있는 글 시각 [startMs, endMs) — 지금 이후만 */
  window: { startMs: number; endMs: number }
  script: ScriptLineInput[]
  hasImage: boolean
}

export type ScheduleIssueField = 'board' | 'title' | 'content' | 'tags' | 'photo' | 'criteria' | 'date' | 'timeBand' | 'script'

/** 걸린 검사 하나 — 🔴 바꿔 쓰지 않는다. 어디서 걸렸는지만 보여 준다 */
export type ScheduleIssue = {
  field: ScheduleIssueField
  /** 대본 줄 번호(0부터) — 대본 줄의 검사일 때만 */
  line?: number
  code: string
  message: string
  /** 걸린 글자와 위치(제목 · 본문 · 줄 본문 기준) */
  matchedText?: string
  start?: number
  end?: number
  /** 출처 카페 이름 */
  names?: string[]
}

export type ScheduleValidation =
  | { ok: true; value: ValidScheduleInput }
  | { ok: false; issues: ScheduleIssue[] }

/** 고를 후보(Persona) 한 명의 사실 — 부르는 쪽이 DB 에서 읽어 넣는다. 모르는 값은 null(막는다) */
export type ScheduleCandidate = {
  personaId: string
  code: string
  userId: string
  /** 표시 이름(User.nickname) */
  nickname: string
  status: string | null
  /** 🔴 `Persona.ageBand` 컬럼 */
  ageBand: string | null
  /** `Persona.identity` 원값 — childrenCount · workStatus 를 읽는다 */
  identity: unknown
  /** 실회원 판정 정본(judgeRealMember) 입력 */
  accountCount: number | null | undefined
  providerId: string | null | undefined
  /** 그 계정이 쓴 글 · 댓글의 처리 대기 신고 수. 못 셌으면 null */
  pendingReports: number | null
}

/** 고른 사람 — `pvCode` = 그 Persona 의 운영 작성자 행 코드(O7 — Persona 이름 글 · 댓글은 PV 행으로 쓴다) */
export type PickedPersona = { personaId: string; code: string; pvCode: string; userId: string; nickname: string }

export type CandidateExclusion =
  | 'NOT_IN_ROSTER'
  | 'NOT_ACTIVE'
  | 'PENDING_REPORT'
  | 'BAD_CODE'
  | 'REAL_MEMBER'
  | 'AGE_BAND'
  | 'CHILDREN'
  | 'WORK'
  | 'IS_AUTHOR'
  | 'BLOCKED_BY_AUTHOR'
  | 'NO_CANDIDATES'
  | 'TOO_FEW'

/** 후보가 모자랄 때 왜 빠졌는지 — 사유별 사람 수 */
export type PickReason = { code: CandidateExclusion; count: number; label: string }

export const EXCLUSION_LABEL: Record<CandidateExclusion, string> = {
  NOT_IN_ROSTER: '글 명단 밖',
  NOT_ACTIVE: '활동 중 아님',
  PENDING_REPORT: '처리 대기 신고 있음',
  BAD_CODE: 'Persona 코드 형식 다름',
  REAL_MEMBER: '실회원 계정이거나 확인 못 함',
  AGE_BAND: '나이대 조건 밖(모름 포함)',
  CHILDREN: '자녀 조건 밖(모름 포함)',
  WORK: '직장 조건 밖(모름 포함)',
  IS_AUTHOR: '글쓴이 본인',
  BLOCKED_BY_AUTHOR: '글쓴이가 차단함',
  NO_CANDIDATES: '후보 목록이 비었음',
  TOO_FEW: '댓글 줄보다 고를 사람이 적음',
}

export type AuthorPick =
  | { ok: true; author: PickedPersona; autoPostedToday: boolean; eligibleCount: number }
  | { ok: false; reasons: PickReason[] }

/** 줄마다 고른 사람 — 글쓴이 답글 줄은 글쓴이 */
export type LineSpeaker = PickedPersona & { line: number; byAuthor: boolean }

export type CommenterPick =
  | { ok: true; lines: LineSpeaker[] }
  | { ok: false; reasons: PickReason[]; needed: number; available: number }

/** 저장되는 대본 한 줄(표 대본 JSON) — 🔴 S1: 저장 뒤 사람 · 시각을 바꾸지 않는다. 쓴 결과만 채운다 */
export type PlannedLine = ScriptLineInput & {
  personaId: string
  pvCode: string
  userId: string
  nickname: string
  /** 예정 시각 ISO */
  at: string
  /** 쓴 댓글 id — 아직이면 null */
  commentId: string | null
  /** 건너뛴 이유(S2) — 아니면 null */
  skipped: string | null
}

/** 미리보기 = 저장할 고정값 전부(S1) */
export type SchedulePlan = {
  input: ValidScheduleInput
  seed: string
  author: PickedPersona
  /** 글쓴이에게 오늘 자동 글이 있는가 — 고르는 순서에서 뒤로 갔다는 표시(막지 않음) */
  authorAutoPostedToday: boolean
  /** 글 시각 ISO */
  publishAt: string
  lines: PlannedLine[]
}

export type SchedulePreview =
  | { ok: true; plan: SchedulePlan }
  | { ok: false; issues: ScheduleIssue[]; authorReasons: PickReason[]; commenterReasons: PickReason[] }

/** 때가 된 걸음을 고를 때 보는 행의 사실 */
export type ScheduleRowFacts = {
  status: ScheduleStatus
  publishAt: Date
  postId: string | null
  script: readonly PlannedLine[]
}

export type DueStep =
  | { kind: 'post' }
  | { kind: 'comment'; line: number; parentLine: number | null }
  | { kind: 'skip'; line: number; reason: 'PARENT_SKIPPED' }

// ─────────────────────────────────────────────────────────
// 작은 도구
// ─────────────────────────────────────────────────────────

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
/** KST = UTC+9 (서머타임 없음) */
const KST_OFFSET_MS = 9 * HOUR_MS
/** 칸 예약 — 지금에서 이만큼 뒤부터 글 시각을 고른다(미리보기와 저장 사이 사람 손 시간) */
export const SCHEDULE_MIN_LEAD_MS = 5 * MINUTE_MS
/**
 * 「지금 바로」 — 창 시작 = 지금 + 이만큼(분 올림) · 폭 1분. 미리보기와 저장 사이 여유이고, 실행기(1분) 한 틱이면 나간다.
 * 이 여유를 넘겨 저장하면 저장이 「다시 미리보기」로 돌려보낸다(`operator-schedule-tx` PUBLISH_AT_PASSED).
 */
export const NOW_LEAD_MS = 2 * MINUTE_MS
const NOW_WINDOW_MS = MINUTE_MS
/** 태그 최대 수 — 회원 글쓰기 · 즉시 운영 글과 같은 상한(설계 2판 · Fable 6) */
export const SCHEDULE_MAX_TAGS = 3

/** [0, 1) — sha256 앞 13자리. 고르기 · 시각의 모든 흩뿌림이 이것 하나다(S1 — 씨앗이 같으면 같다) */
function unitOf(...parts: readonly string[]): number {
  const hex = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 13)
  return parseInt(hex, 16) / 2 ** 52
}

function objOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function timeBandOf(id: string): TimeBand | null {
  return TIME_BANDS.find((b) => b.id === id) ?? null
}

/** `YYYY-MM-DD` → 그날 KST 0시(UTC ms). 형식 · 달력이 틀리면 null */
function kstDayStartMs(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const utc = Date.UTC(y, mo - 1, d)
  const back = new Date(utc)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null
  return utc - KST_OFFSET_MS
}

const ceilToMinute = (ms: number): number => Math.ceil(ms / MINUTE_MS) * MINUTE_MS

/** UTC ms → 그 시각의 KST 날짜 `YYYY-MM-DD` */
const kstDateOf = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10)

/** 나이 게시판 → 그 나이대. 나이 게시판이 아니면 null */
const AGE_BOARD_BAND: Readonly<Record<string, ScheduleAgeBand>> = {
  THIRTIES: '30대',
  FORTIES: '40대',
  FIFTIES_PLUS: '50대+',
}

/**
 * `Persona.ageBand`('20대 후반' · '40대 후반' · '50대' · '60대 초반') → 고르는 칸. 읽지 못하면 null.
 * 🔴 자동 레인 게시판 정본(`original-post-publish` routeBoard — 39 이하 30대 · 40~49 40대 · 50 이상 50대+)과 같은 칸으로 자른다.
 *    그래서 20대도 30대 칸이다(30대 게시판 후보).
 */
export function ageBandKeyOf(ageBand: string | null): string | null {
  const m = /^\s*(\d)0대/.exec(ageBand ?? '')
  if (!m) return null
  const decade = Number(m[1])
  if (decade <= 3) return '30대'
  if (decade === 4) return '40대'
  return '50대+'
}

/**
 * 직장 있음 · 없음 — `identity.workStatus` 원값을 가른다. 목록 밖 · 빈 값은 null(모름).
 * 값 목록은 Persona 카드 생성의 직장 값(`persona-autogen` WORKS)과 옛 카드 값(직장(정규) · 주부)이다.
 */
const WORK_YES = /^(직장|자영업|파트타임)/
const WORK_NO = /^(전업|구직|은퇴|주부)/
export function hasWorkOf(identity: unknown): boolean | null {
  const v = objOf(identity).workStatus
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (WORK_YES.test(s)) return true
  if (WORK_NO.test(s)) return false
  return null
}

/** 자녀 있음 · 없음 — `identity.childrenCount`. 정수가 아니면 null(모름) */
export function hasChildrenOf(identity: unknown): boolean | null {
  const v = objOf(identity).childrenCount
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return null
  return v > 0
}

const triOk = (want: TriState, has: boolean | null): boolean => want === 'any' || (has !== null && has === (want === 'yes'))

/** 나이 게시판이면 나이대는 게시판에서 나온다(따로 입력하지 않는다 — 어긋남 0) */
export function effectiveCriteria(boardType: string, criteria: AuthorCriteria): AuthorCriteria {
  const board = AGE_BOARD_BAND[boardType]
  return board ? { ...criteria, ageBands: [board] } : { ...criteria, ageBands: [...criteria.ageBands] }
}

function reasonsOf(counts: ReadonlyMap<CandidateExclusion, number>): PickReason[] {
  return [...counts.entries()].map(([code, count]) => ({ code, count, label: EXCLUSION_LABEL[code] }))
}

function bump(counts: Map<CandidateExclusion, number>, code: CandidateExclusion): void {
  counts.set(code, (counts.get(code) ?? 0) + 1)
}


// ─────────────────────────────────────────────────────────
// ① 입력 검사 — S2 의 금지어 · 출처 이름 · 본문 정리와 같은 정본
// ─────────────────────────────────────────────────────────

/**
 * 예약 입력이 저장될 수 있는가. 🔴 걸린 것을 **전부** 돌려준다(미리보기가 위치를 한 번에 보여 준다).
 * 검사는 즉시 운영 글 · 회원 글쓰기와 같은 함수다 — 운영 글만 다른 규칙을 쓰지 않는다.
 * 글 시각 창: 「지금 바로」 = [지금 + `NOW_LEAD_MS`(분 올림), +1분) · 칸 = 그 날 그 칸 중 지금 + `SCHEDULE_MIN_LEAD_MS` 이후.
 */
export function validateScheduleInput(input: ScheduleInput, nowMs: number): ScheduleValidation {
  const issues: ScheduleIssue[] = []
  const add = (i: ScheduleIssue): void => { issues.push(i) }

  const boardType = input.boardType.trim()
  if (!isWritableBoardType(boardType)) add({ field: 'board', code: 'BOARD', message: '게시판을 골라 주세요.' })

  const title = input.title.trim()
  const titleError = judgeOperatorTitle(title)
  if (titleError !== null) add({ field: 'title', code: 'TITLE_LENGTH', message: titleError })

  // 🔴 즉시 운영 글과 같은 순서 — 정리(sanitize) → 글자 추출 → 길이 → 금지어
  const raw = input.content.trim()
  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw
  const text = postContentToText(content)
  if (text.length < MIN_POST_CONTENT_LENGTH) add({ field: 'content', code: 'CONTENT_LENGTH', message: POST_CONTENT_TOO_SHORT })
  if (text.length > MAX_POST_CONTENT_LENGTH) add({ field: 'content', code: 'CONTENT_LENGTH', message: POST_CONTENT_TOO_LONG })
  const guard = checkPostContent({ title, text })
  if (guard !== null) {
    add({
      field: guard.field, code: guard.code, message: guard.message,
      ...(guard.matchedText !== undefined ? { matchedText: guard.matchedText } : {}),
      ...(guard.start !== undefined ? { start: guard.start } : {}),
      ...(guard.end !== undefined ? { end: guard.end } : {}),
    })
  }
  for (const [field, where] of [['title', title], ['content', text]] as const) {
    const names = sourceNameHitsIn(where)
    if (names.length > 0) {
      add({ field, code: 'SOURCE_NAME', message: `출처 카페 이름이 들어 있습니다: ${names.join(' · ')}`, names, start: where.indexOf(names[0]!) })
    }
  }

  // 태그 — 개수 · 중복만(쓸 수 있는 목록인지는 DB 를 읽는 쪽이 본다)
  const tagSlugs = input.tagSlugs.map((t) => t.trim()).filter((t) => t !== '')
  if (new Set(tagSlugs).size !== tagSlugs.length) add({ field: 'tags', code: 'TAG_DUP', message: '같은 태그를 두 번 골랐습니다.' })
  if (tagSlugs.length > SCHEDULE_MAX_TAGS) add({ field: 'tags', code: 'TAG_MAX', message: `태그는 ${SCHEDULE_MAX_TAGS}개까지 고릅니다.` })

  const hasImage = hasPostPhoto(content)
  if (hasImage && !input.photoRightsConfirmed) {
    add({ field: 'photo', code: 'PHOTO_RIGHTS', message: '사진을 써도 되는지(직접 찍음 · 허락받음 · 무료 라이선스) 확인해 주세요.' })
  }

  // 글쓴이 조건
  const criteria = effectiveCriteria(boardType, input.criteria)
  const unknownBands = criteria.ageBands.filter((b) => !(SCHEDULE_AGE_BANDS as readonly string[]).includes(b))
  if (unknownBands.length > 0) add({ field: 'criteria', code: 'AGE_BAND', message: `모르는 나이대입니다: ${unknownBands.join(' · ')}` })

  // 날 · 시간대 — 「지금 바로」는 지금에서 창을 만든다(날은 읽지 않는다 · 언제나 미래라 PAST 가 없다).
  // 칸은 그 날 그 칸에서 지금 이후에 고를 시각이 남아 있어야 한다
  const band = timeBandOf(input.timeBand)
  if (band === null) add({ field: 'timeBand', code: 'TIME_BAND', message: '시간대를 골라 주세요.' })
  let window = { startMs: 0, endMs: 0 }
  let date = input.date
  if (band?.id === 'now') {
    const startMs = ceilToMinute(nowMs + NOW_LEAD_MS)
    window = { startMs, endMs: startMs + NOW_WINDOW_MS }
    date = kstDateOf(startMs)
  } else {
    const day0 = kstDayStartMs(input.date)
    if (day0 === null) add({ field: 'date', code: 'DATE', message: '날짜를 골라 주세요.' })
    if (band !== null && day0 !== null) {
      const startMs = Math.max(day0 + band.startHour * HOUR_MS, ceilToMinute(nowMs + SCHEDULE_MIN_LEAD_MS))
      const endMs = day0 + band.endHour * HOUR_MS
      if (startMs >= endMs) add({ field: 'date', code: 'PAST', message: '그 날 그 시간대는 이미 지났습니다.' })
      window = { startMs, endMs }
    }
  }

  // 대본 줄 — 본문 · 답글 대상(앞 줄만) · 글쓴이 답글(최상위 댓글에만)
  const script = input.script.map((l) => ({ body: l.body.trim(), replyTo: l.replyTo, byAuthor: l.byAuthor }))
  script.forEach((l, i) => {
    if (l.body.length < MIN_COMMENT_LENGTH) add({ field: 'script', line: i, code: 'LINE_LENGTH', message: COMMENT_TOO_SHORT })
    if (l.body.length > MAX_COMMENT_LENGTH) add({ field: 'script', line: i, code: 'LINE_LENGTH', message: COMMENT_TOO_LONG })
    const g = checkContent(l.body, { audience: 'user' })
    if (!g.ok) {
      const issue = g.issue
      add({
        field: 'script', line: i, code: issue?.code ?? 'BLOCKED', message: g.reason,
        ...(issue && 'matchedText' in issue && typeof issue.matchedText === 'string' ? { matchedText: issue.matchedText } : {}),
        ...(issue && 'start' in issue && typeof issue.start === 'number' ? { start: issue.start } : {}),
        ...(issue && 'end' in issue && typeof issue.end === 'number' ? { end: issue.end } : {}),
      })
    }
    const names = sourceNameHitsIn(l.body)
    if (names.length > 0) {
      add({ field: 'script', line: i, code: 'SOURCE_NAME', message: `출처 카페 이름이 들어 있습니다: ${names.join(' · ')}`, names, start: l.body.indexOf(names[0]!) })
    }
    if (l.replyTo !== null && (!Number.isInteger(l.replyTo) || l.replyTo < 0 || l.replyTo >= i)) {
      add({ field: 'script', line: i, code: 'REPLY_TARGET', message: '답글은 앞에 있는 줄에만 답합니다.' })
    } else if (l.byAuthor && (l.replyTo === null || script[l.replyTo]!.replyTo !== null)) {
      add({ field: 'script', line: i, code: 'AUTHOR_REPLY', message: '글쓴이 답글은 최상위 댓글에만 답합니다.' })
    }
  })

  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    value: {
      boardType: boardType as WritableBoardType, title, content, tagSlugs, criteria,
      date, timeBand: band!.id, window, script, hasImage,
    },
  }
}

// ─────────────────────────────────────────────────────────
// ② 고르기 — O4 · O5 · O8 · 고르는 순서
// ─────────────────────────────────────────────────────────

/**
 * O4 — Persona 이름으로 써도 되는 사람인가(글쓴이 · 댓글러 공통 · 쓰기 직전 재검사 S2 도 이 함수).
 * 활성 · 처리 대기 신고 0 · PV 코드 형식은 Persona 목소리 판정 정본, 실회원은 실회원 판정 정본. 모르면 막는다.
 */
export function judgeScheduleSpeaker(c: ScheduleCandidate): { ok: true; pvCode: string } | { ok: false; code: CandidateExclusion } {
  const speaker = judgePersonaVoiceSpeaker({ code: c.code, status: c.status, pendingReports: c.pendingReports })
  if (!speaker.ok) return { ok: false, code: speaker.code }
  const real = judgeRealMember({ accountCount: c.accountCount, providerId: c.providerId })
  if (real.real) return { ok: false, code: 'REAL_MEMBER' }
  // O7 — Persona 이름으로 쓰는 행은 그 Persona 의 PV 행이다(운영자 이름 칸 OP 와 섞지 않는다)
  return { ok: true, pvCode: speaker.pvCode }
}

const pickedOf = (c: ScheduleCandidate, pvCode: string): PickedPersona => ({
  personaId: c.personaId, code: c.code, pvCode, userId: c.userId, nickname: c.nickname,
})

/** O8 — 글쓴이는 글 명단 안에서만 */
export function inAuthorRoster(code: string): boolean {
  return AUTHOR_ROSTER.includes(code)
}

/** 글쓴이 조건(나이대 · 자녀 · 직장) — 모르는 값은 조건이 「상관없음」일 때만 통과 */
function criteriaMiss(c: ScheduleCandidate, criteria: AuthorCriteria): CandidateExclusion | null {
  if (criteria.ageBands.length > 0) {
    const key = ageBandKeyOf(c.ageBand)
    if (key === null || !criteria.ageBands.includes(key)) return 'AGE_BAND'
  }
  if (!triOk(criteria.children, hasChildrenOf(c.identity))) return 'CHILDREN'
  if (!triOk(criteria.work, hasWorkOf(c.identity))) return 'WORK'
  return null
}

/**
 * 글쓴이 하나를 고른다 — O8(명단) → O4(자격) → 조건 순으로 거르고, **고르는 순서**대로 첫 사람.
 * 🔴 고르는 순서: 오늘 자동 글이 없는 사람 먼저 · 다 있으면 그중에서(막지 않는다 — 정책 「고르는 순서」).
 *    같은 무리 안에서는 씨앗으로 흩는다(S1 — 같은 씨앗이면 같은 사람).
 * 🔴 나이 게시판이면 나이대는 게시판에서 나온다(`effectiveCriteria`).
 * 후보가 0 이면 사유별 사람 수를 돌려준다 — 저장을 막는다.
 *
 * @param autoPostedToday 오늘(KST) 자동 글 배정(큐 matchedAt)이 있는 personaId 들 — 읽기만 한다
 */
export function pickAuthor(
  candidates: readonly ScheduleCandidate[],
  criteria: AuthorCriteria,
  boardType: string,
  autoPostedToday: ReadonlySet<string>,
  seed: string,
): AuthorPick {
  if (candidates.length === 0) return { ok: false, reasons: reasonsOf(new Map([['NO_CANDIDATES', 0]])) }
  const want = effectiveCriteria(boardType, criteria)
  const counts = new Map<CandidateExclusion, number>()
  const eligible: { c: ScheduleCandidate; pvCode: string }[] = []
  for (const c of candidates) {
    if (!inAuthorRoster(c.code)) { bump(counts, 'NOT_IN_ROSTER'); continue }
    const s = judgeScheduleSpeaker(c)
    if (!s.ok) { bump(counts, s.code); continue }
    const miss = criteriaMiss(c, want)
    if (miss !== null) { bump(counts, miss); continue }
    eligible.push({ c, pvCode: s.pvCode })
  }
  if (eligible.length === 0) return { ok: false, reasons: reasonsOf(counts) }
  const ordered = eligible
    .map((e) => ({ ...e, late: autoPostedToday.has(e.c.personaId) ? 1 : 0, u: unitOf('sched-author', seed, e.c.personaId) }))
    .sort((a, b) => a.late - b.late || a.u - b.u)
  const first = ordered[0]!
  return { ok: true, author: pickedOf(first.c, first.pvCode), autoPostedToday: first.late === 1, eligibleCount: eligible.length }
}

/**
 * 대본 줄마다 말할 사람을 고른다.
 * · 글쓴이 답글 줄 = 글쓴이(고르지 않는다)
 * · 나머지 줄 = O4 를 지난 · 글쓴이가 아닌 · 글쓴이가 차단하지 않은(O5) Persona 를 줄마다 **서로 다르게**.
 *   줄마다 그 줄 예정 시각(KST 시)의 존재 곡선 정렬 키(`presenceRankKey` — 자동 댓글과 같은 키 · 🟣 P-10)가 가장 작은 사람.
 *   아무도 거르지 않는다(새벽 줄이어도 사람은 선다). 댓글러는 글 명단과 무관하다(명단은 글쓴이만).
 * 모자라면 사유별 사람 수를 돌려준다 — 저장을 막는다.
 *
 * @param times 줄마다 예정 시각(`planTimes`) — 줄 수와 같다
 * @param blockedByAuthor 글쓴이가 차단한 userId 들(O5) — 쓰기 직전에도 다시 본다(S2)
 */
export function pickCommenters(
  candidates: readonly ScheduleCandidate[],
  script: readonly ScriptLineInput[],
  author: PickedPersona,
  seed: string,
  times: readonly Date[],
  blockedByAuthor: ReadonlySet<string> = new Set(),
): CommenterPick {
  const needed = script.filter((l) => !l.byAuthor).length
  const counts = new Map<CandidateExclusion, number>()
  const eligible: { picked: PickedPersona; c: ScheduleCandidate }[] = []
  for (const c of candidates) {
    if (c.personaId === author.personaId) { bump(counts, 'IS_AUTHOR'); continue }
    const s = judgeScheduleSpeaker(c)
    if (!s.ok) { bump(counts, s.code); continue }
    if (blockedByAuthor.has(c.userId)) { bump(counts, 'BLOCKED_BY_AUTHOR'); continue }
    eligible.push({ picked: pickedOf(c, s.pvCode), c })
  }
  if (eligible.length < needed) {
    bump(counts, 'TOO_FEW')
    return { ok: false, reasons: reasonsOf(counts), needed, available: eligible.length }
  }
  const remaining = eligible.map((e) => ({ ...e, u: unitOf('sched-commenter', seed, e.picked.personaId), params: presenceParamsOf(e.c.identity, e.c.code) }))
  const lines = script.map((l, line): LineSpeaker => {
    if (l.byAuthor) return { ...author, line, byAuthor: true }
    const hour = kstHourOf(times[line]!.getTime())
    let best = 0
    let bestKey = Number.POSITIVE_INFINITY
    remaining.forEach((e, i) => {
      const key = presenceRankKey(e.u, presenceOf(e.params, hour))
      if (key < bestKey || (key === bestKey && e.u < remaining[best]!.u)) { best = i; bestKey = key }
    })
    const [who] = remaining.splice(best, 1)
    return { ...who!.picked, line, byAuthor: false }
  })
  return { ok: true, lines }
}

// ─────────────────────────────────────────────────────────
// ③ 시각 — S3(자동 댓글과 같은 함수) · S1(씨앗 고정)
// ─────────────────────────────────────────────────────────

/** 글 시각 — 고를 수 있는 창 안에서 씨앗으로 고른 분(分) */
export function pickPublishAt(seed: string, window: { startMs: number; endMs: number }): Date {
  const minutes = Math.max(1, Math.floor((window.endMs - window.startMs) / MINUTE_MS))
  return new Date(window.startMs + Math.floor(unitOf('sched-publish', seed) * minutes) * MINUTE_MS)
}

/**
 * 대본 줄마다 예정 시각.
 * 🔴 S3 — 첫 줄 = 글 시각 + `firstCommentDelayMs`(자동 첫 댓글 3~9분) · 다음 줄 = `slotDueAtMs(자리 목표 시각, 앞 줄)` —
 *    자리 목표 시각은 자동 추가 댓글과 같은 함수(`slotTimesOf` · 실제 시차 곡선 × 시계)이고, 앞 줄에서 최소 간격을 띄우는 식도 같다.
 *    새 시각 규칙을 만들지 않는다. 글 id 자리에 씨앗을 넣는다 — 같은 씨앗이면 같은 시각(S1).
 *    앞 줄 + 최소 간격 이상이므로 줄 순서 = 시각 순서이고, 답글(앞 줄만 가리킴)은 언제나 원댓글 뒤다.
 *    🔴 이미 저장된 예약 시각은 다시 계산하지 않는다(S1) — 새 예약부터 이 시각이다.
 */
export function planTimes(seed: string, publishAt: Date, script: readonly ScriptLineInput[]): Date[] {
  if (script.length === 0) return []
  const slots = slotTimesOf(seed, script.length - 1, publishAt.getTime())
  const out: Date[] = []
  let t = publishAt.getTime() + firstCommentDelayMs(seed)
  for (let i = 0; i < script.length; i++) {
    if (i > 0) t = slotDueAtMs(slots[i - 1]!, t)
    out.push(new Date(t))
  }
  return out
}

// ─────────────────────────────────────────────────────────
// ④ 미리보기 — 검사 · 고르기 · 시각을 한 번에(= 저장할 고정값 · S1)
// ─────────────────────────────────────────────────────────

/**
 * 미리보기 = 저장할 값 전부. 🔴 저장은 이 결과(`plan`)를 그대로 표에 넣는다 — 다시 계산하지 않는다(S1).
 * 「다시 고르기」는 씨앗을 바꿔 다시 부른다.
 *
 * @param blocksByUser 차단 관계(차단한 userId → 차단당한 userId 들). 글쓴이 쪽만 본다(O5)
 */
export function previewSchedule(
  input: ScheduleInput,
  opts: {
    candidates: readonly ScheduleCandidate[]
    autoPostedToday: ReadonlySet<string>
    seed: string
    nowMs: number
    blocksByUser?: ReadonlyMap<string, ReadonlySet<string>>
  },
): SchedulePreview {
  const v = validateScheduleInput(input, opts.nowMs)
  if (!v.ok) return { ok: false, issues: v.issues, authorReasons: [], commenterReasons: [] }
  const a = pickAuthor(opts.candidates, v.value.criteria, v.value.boardType, opts.autoPostedToday, opts.seed)
  if (!a.ok) return { ok: false, issues: [], authorReasons: a.reasons, commenterReasons: [] }
  const blocked = opts.blocksByUser?.get(a.author.userId) ?? new Set<string>()
  // 🔴 시각이 먼저다 — 줄마다 말할 사람은 그 줄 시각의 존재로 고른다(시각은 씨앗 · 창 · 대본만으로 정해진다)
  const publishAt = pickPublishAt(opts.seed, v.value.window)
  const times = planTimes(opts.seed, publishAt, v.value.script)
  const c = pickCommenters(opts.candidates, v.value.script, a.author, opts.seed, times, blocked)
  if (!c.ok) return { ok: false, issues: [], authorReasons: [], commenterReasons: c.reasons }
  const lines = v.value.script.map((l, i): PlannedLine => {
    const who = c.lines[i]!
    return {
      ...l, personaId: who.personaId, pvCode: who.pvCode, userId: who.userId, nickname: who.nickname,
      at: times[i]!.toISOString(), commentId: null, skipped: null,
    }
  })
  return {
    ok: true,
    plan: {
      input: v.value, seed: opts.seed, author: a.author, authorAutoPostedToday: a.autoPostedToday,
      publishAt: publishAt.toISOString(), lines,
    },
  }
}

// ─────────────────────────────────────────────────────────
// ⑤ 실행 — 때가 된 걸음 · 다음 걸음 시각 · 진행
// ─────────────────────────────────────────────────────────

const lineDone = (l: PlannedLine): boolean => l.commentId !== null || l.skipped !== null

/**
 * 지금 쓸 걸음 — 🔴 글 먼저, 그다음 줄 순서. 아직 때가 아닌 줄을 만나면 거기서 멈춘다(뒤 줄이 앞 줄을 앞지르지 않는다).
 * · SCHEDULED 가 아니면 없다.
 * · 글이 아직이고 글 시각 전이면 없다(댓글은 글 뒤에만).
 * · 원댓글이 건너뛰어진 답글은 `skip`(PARENT_SKIPPED) — 붙을 자리가 없다.
 * 🔴 부르는 쪽은 한 걸음 쓸 때마다 행을 갱신하고 다시 부른다 — 쓰다가 건너뛴 줄(S2)이 뒤 답글에 반영되게.
 */
export function dueSteps(row: ScheduleRowFacts, nowMs: number): DueStep[] {
  if (row.status !== 'SCHEDULED') return []
  const steps: DueStep[] = []
  if (row.postId === null) {
    if (row.publishAt.getTime() > nowMs) return []
    steps.push({ kind: 'post' })
  }
  const skippedNow = new Set<number>()
  for (let i = 0; i < row.script.length; i++) {
    const l = row.script[i]!
    if (lineDone(l)) continue
    if (Date.parse(l.at) > nowMs) break
    const parent = l.replyTo === null ? null : row.script[l.replyTo] ?? null
    if (l.replyTo !== null && (parent === null || parent.skipped !== null || skippedNow.has(l.replyTo))) {
      skippedNow.add(i)
      steps.push({ kind: 'skip', line: i, reason: 'PARENT_SKIPPED' })
      continue
    }
    steps.push({ kind: 'comment', line: i, parentLine: l.replyTo })
  }
  return steps
}

/** 다음 걸음 시각(표 `nextStepAt`) — 남은 걸음이 없으면 null(= DONE 으로 넘길 때) */
export function nextStepAtOf(row: ScheduleRowFacts): Date | null {
  if (row.status !== 'SCHEDULED') return null
  if (row.postId === null) return row.publishAt
  const next = row.script.find((l) => !lineDone(l))
  return next ? new Date(next.at) : null
}

/** 목록의 「줄 진행 3/7」 — 쓴 줄 · 건너뛴 줄 · 전체 */
export function scheduleProgress(script: readonly PlannedLine[]): { written: number; skipped: number; total: number } {
  return {
    written: script.filter((l) => l.commentId !== null).length,
    skipped: script.filter((l) => l.skipped !== null).length,
    total: script.length,
  }
}

// ─────────────────────────────────────────────────────────
// ⑥ 상태 전이
// ─────────────────────────────────────────────────────────

/** SCHEDULED 에서만 움직인다 — 끝난 행(DONE · CANCELLED · FAILED)은 다시 열지 않는다 */
const SCHEDULE_TRANSITIONS: Readonly<Record<ScheduleStatus, readonly ScheduleStatus[]>> = {
  SCHEDULED: ['DONE', 'CANCELLED', 'FAILED'],
  DONE: [],
  CANCELLED: [],
  FAILED: [],
}

export function canTransitionSchedule(from: ScheduleStatus, to: ScheduleStatus): boolean {
  return SCHEDULE_TRANSITIONS[from].includes(to)
}
