/**
 * 운영자 직접 작성 — 🔴 **순수 판정. DB · 세션 · 네트워크 없음**
 *
 * 창업자가 관리자 로그인 하나로 운영용 닉네임을 골라 **직접** 글·댓글을 쓰는 레인의 정본이다.
 *
 * 🔴 **자동 Persona 를 수동 조작하는 기능이 아니다.**
 *    자동 레인(생성 → Gate → 대기열 → 발행)은 이 파일을 지나지 않고,
 *    이 레인은 provider 를 부르지 않는다.
 * 🔴 **같은 Persona User 가 운영 레인에서도 말할 수 있다** (2026-11-16 창업자 결정 — Persona 목소리).
 *    그 댓글은 `commentOrigin=OPERATOR` · personaId 없음 · 작성자 행은 그 Persona 전용 `PV` 코드다.
 *    자동 레인의 예산·비율·단계 증거는 commentOrigin 과 personaId 로만 세므로 이 댓글을 보지 않는다.
 *    그래서 **D100·Persona 레인은 작성자 계정(authorId)으로 Persona 를 판단하지 않는다** —
 *    scripts/lane-author-identity-guard.mjs 가 지킨다.
 *
 * 🔴 **왜 여기에 판정을 모으는가.** 작성·수정·삭제 세 경로가 같은 질문을 한다 —
 *    *이 작성자를 써도 되는가* · *이 글이 이 도구의 것인가*. 경로마다 적으면
 *    한쪽만 고쳐지는 날이 오고, 그날 회원 글이 운영 도구로 지워진다.
 *
 * 🔴 이 파일은 고객 화면에서 import 되지 않는다.
 */

import { OPERATOR_POST_VISIBILITY_FLAGS } from './post-visibility'
import { isHtmlContent } from './post-content-format'
import { firstImageUrl } from './post-media'
import { isOwnPublicUrl } from './r2-public'
import { MAX_POST_TITLE_LENGTH, MIN_POST_TITLE_LENGTH } from './post-policy'
// 🔴 실회원 판별은 단일 정본이다. 여기서 `accountCount > 0` 을 다시 적지 않는다
import { judgeRealMember } from './real-member-gate'
import { COMMUNITY_BOARD_TYPES, WRITABLE_BOARDS, isWritableBoardType, type CommunityBoardType } from './board-registry'

// ─────────────────────────────────────────────────────────
// ① 작성자 자격 — 고를 수 있는 사람인가
// ─────────────────────────────────────────────────────────

/** 판정에 필요한 것만. 🔴 닉네임·메모를 받지 않는다 — 자격과 표시는 다른 질문이다 */
export type OperatorWriterFacts = {
  /** OperatorWriterStatus. 모르면 null */
  status: string | null
  /**
   * 🔴 이 작성자의 User 에 붙은 Account 수. `judgeRealMember` 와 같은 정본을 본다.
   *    실측하지 못했으면 null 이고, 그때는 **막는다**.
   */
  accountCount: number | null | undefined
  /** 🔴 방어적 보조. `undefined` 는 select 누락이므로 역시 막는다 */
  providerId: string | null | undefined
  /**
   * 🔴 이 User 에 자동 Persona 가 붙어 있는가.
   *    운영자 이름 모드에서는 **막는다** — 운영자 이름 칸과 Persona 목소리 칸을 섞지 않는다.
   *    Persona 목소리 모드에서는 **반드시 있어야** 한다. 모르면(null·undefined) 어느 모드든 막는다.
   */
  hasPersona: boolean | null | undefined
}

/** 운영자 작성자 행 code 접두사 — 운영자 이름(`OP01`~)과 Persona 목소리(`PV<Persona 번호>`)를 가른다 */
export const OPERATOR_NAME_CODE_PREFIX = 'OP'
export const PERSONA_VOICE_CODE_PREFIX = 'PV'

/** 어느 칸으로 쓰는가 — 운영자 이름 · Persona 목소리 */
export type WriterVoice = 'operator' | 'persona'

export type WriterBlockCode =
  | 'NOT_FOUND'
  | 'NOT_ACTIVE'
  | 'REAL_MEMBER'
  | 'ALSO_PERSONA'
  | 'NOT_PERSONA'
  | 'UNKNOWN_ACCOUNT'

export type WriterVerdict =
  | { ok: true }
  | { ok: false; code: WriterBlockCode; reason: string }

/** 사람이 읽을 문장. 🔴 화면마다 다시 적지 않는다 */
export const WRITER_BLOCK_LABEL: Record<WriterBlockCode, string> = {
  NOT_FOUND: '그 작성자를 찾을 수 없습니다.',
  NOT_ACTIVE: '지금은 쓸 수 없는 작성자입니다.',
  REAL_MEMBER: '🔴 실회원 계정입니다 — 회원 이름으로 글을 쓰지 않습니다.',
  ALSO_PERSONA: '🔴 자동 페르소나 계정입니다 — 운영자 이름 칸이 아니라 「Persona 목소리」로 씁니다.',
  NOT_PERSONA: '🔴 Persona 목소리는 Persona 계정으로만 씁니다.',
  UNKNOWN_ACCOUNT: '🔴 계정 정보를 확인하지 못했습니다.',
}

/**
 * 이 작성자 이름으로 써도 되는가.
 *
 * 🔴 **모르면 막는다(fail-closed).** 공개된 글은 되돌릴 수 없다 —
 *    `judgeRealMember` 가 같은 이유로 같은 모양을 하고 있다.
 * 🔴 `voice` 는 **필수**다(기본값 없음) — 부르는 쪽이 어느 칸인지 말해야 한다.
 *    두 모드는 Persona 연결 조건만 반대이고, 상태·실회원 판정은 같은 정본을 쓴다.
 */
export function judgeOperatorWriter(f: OperatorWriterFacts | null, voice: WriterVoice): WriterVerdict {
  if (f === null) {
    return { ok: false, code: 'NOT_FOUND', reason: WRITER_BLOCK_LABEL.NOT_FOUND }
  }
  if (f.status !== 'active') {
    return {
      ok: false,
      code: 'NOT_ACTIVE',
      reason: `${WRITER_BLOCK_LABEL.NOT_ACTIVE} (status=${String(f.status)})`,
    }
  }
  if (voice === 'operator' && f.hasPersona === true) {
    return { ok: false, code: 'ALSO_PERSONA', reason: WRITER_BLOCK_LABEL.ALSO_PERSONA }
  }
  if (voice === 'persona' && f.hasPersona === false) {
    return { ok: false, code: 'NOT_PERSONA', reason: WRITER_BLOCK_LABEL.NOT_PERSONA }
  }
  if (f.hasPersona !== true && f.hasPersona !== false) {
    return {
      ok: false,
      code: 'UNKNOWN_ACCOUNT',
      reason: `${WRITER_BLOCK_LABEL.UNKNOWN_ACCOUNT} (페르소나 연결 여부 미실측)`,
    }
  }
  /**
   * 🔴 실회원 판정은 **단일 정본**을 그대로 쓴다. 여기서 `accountCount > 0` 을
   *    다시 적지 않는다 — 그 비교가 두 곳에 있으면 한쪽만 고쳐진다.
   *    `NaN`·`Infinity`·소수·select 누락까지 그 함수가 막는다.
   */
  const real = judgeRealMember({ accountCount: f.accountCount, providerId: f.providerId })
  if (real.real) {
    return real.unknown
      ? { ok: false, code: 'UNKNOWN_ACCOUNT', reason: `${WRITER_BLOCK_LABEL.UNKNOWN_ACCOUNT} ${real.reason}` }
      : { ok: false, code: 'REAL_MEMBER', reason: `${WRITER_BLOCK_LABEL.REAL_MEMBER} ${real.reason}` }
  }
  return { ok: true }
}

// ─────────────────────────────────────────────────────────
// ② 쓸 수 있는 게시판 — 🔴 매거진·베스트는 게시판이 아니다
// ─────────────────────────────────────────────────────────

/**
 * 🔴 IA 정본(board-registry): 매거진은 콘텐츠 영역이고 베스트 · 전체글은 모아보기다 — 운영 작성 대상이 아니다.
 *    두 축을 가른다.
 *      OPERATOR_BOARDS        = 커뮤니티 글이 **사는** 게시판(새 다섯 + 옛 둘) — 댓글 · 답글 대상 글을 고르는 자리
 *      OPERATOR_POST_BOARDS   = 지금 글을 **쓰는** 게시판(스위치 꺼짐 = 옛 둘 · 켬 = 새 다섯) — 새 글을 쓰는 자리
 *    둘 다 표에서 파생한다 — 손으로 적은 목록은 게시판이 바뀔 때 어긋난다.
 */
export const OPERATOR_BOARDS: readonly CommunityBoardType[] = COMMUNITY_BOARD_TYPES
export type OperatorBoard = CommunityBoardType
export const OPERATOR_POST_BOARDS = WRITABLE_BOARDS

export function isOperatorBoard(v: string): v is OperatorBoard {
  return (OPERATOR_BOARDS as readonly string[]).includes(v)
}

// ─────────────────────────────────────────────────────────
// ③ 저장 직전에 박는 값
// ─────────────────────────────────────────────────────────

export type OperatorPostInput = {
  boardType: OperatorBoard
  title: string
  content: string
  /** 🔴 선택된 운영용 작성자의 User.id — 로그인한 관리자의 id 가 아니다 */
  authorId: string
  /** 🔴 OperatorWriter.id — "누가 썼나" 의 정본 */
  operatorWriterId: string
}

/**
 * 글 생성 데이터.
 *
 * 🔴 **`personaId` 를 담지 않는다.** 타입에 자리를 두지 않는 것이 첫 번째 방어다 —
 *    호출부가 실수로 넘길 자리 자체가 없다. 두 축이 함께 채워지면
 *    30% 비율 판정이 모순으로 보고 자동 레인의 집계를 통째로 멈춘다.
 *
 * 🔴 **출처 필드도 없다.** 이 글은 어디서 가져온 것이 아니다.
 *
 * 🔴 `source` 는 `USER` 다. 사람이 직접 썼기 때문이다 —
 *    `SYSTEM` 으로 두면 `judgePostAuthor` 가 자동 생성물로 읽고,
 *    "창업자가 쓴 글" 과 "기계가 만든 글" 이 한 값에 섞인다.
 */
export function buildOperatorPostData(input: OperatorPostInput) {
  return {
    boardType: input.boardType,
    title: input.title,
    content: input.content,
    authorId: input.authorId,
    operatorWriterId: input.operatorWriterId,
    status: 'PUBLISHED',
    source: 'USER',
    // 🔴 예약 발행을 쓰지 않는다. 쓴 순간 올라간다
    publishAt: null,
    thumbnailUrl: operatorThumbnailUrl(input.content),
    // 🔴 항상 마지막. 위에서 무엇이 왔든 이 값이 이긴다
    ...OPERATOR_POST_VISIBILITY_FLAGS,
  }
}

/**
 * 대표 사진 — 목록·홈 카드에 쓴다. 없으면 null.
 *
 * 🔴 회원 글쓰기(`actions/posts.ts`)와 같은 함수(`firstImageUrl`)를 쓴다 — 본문의 첫 **우리 R2** 사진.
 *    외부 주소·blob:·data: 는 고르지 않는다.
 *
 * 🔴 **HTML 본문일 때만 고른다.** 평문 본문은 화면에서 글자로 이스케이프되어 그려지므로,
 *    평문 안에 `<img src="…">` 라는 글자가 적혀 있어도 그것은 사진이 아니다.
 *    그 글자를 대표 사진으로 세우면 목록에는 사진이 있는데 본문에는 없는 글이 된다.
 *
 * 🔴 부르는 쪽은 sanitize 를 **이미 지난** 본문을 넘긴다(actions/operator-compose).
 */
export function operatorThumbnailUrl(content: string): string | null {
  return isHtmlContent(content) ? firstImageUrl(content) : null
}

/** 🔴 이 레인의 글에 붙으면 안 되는 필드 */
export const FORBIDDEN_OPERATOR_POST_KEYS: readonly string[] = [
  'personaId',
  'sourceUrl',
  'sourceArticleId',
  'sheetCandidateId',
  'sourceSite',
  'sourceCapturedAt',
  'category',
]

/**
 * 반드시 있어야 하는 필드.
 * 🔴 3축 이름을 여기 적지 않고 게이트 상수에서 **파생**한다 (C-2).
 */
export const REQUIRED_OPERATOR_POST_KEYS: readonly string[] = [
  'boardType', 'title', 'content', 'authorId', 'operatorWriterId', 'status', 'source', 'thumbnailUrl',
  ...Object.keys(OPERATOR_POST_VISIBILITY_FLAGS),
]

/**
 * 🔴 create 직전 실측 방어.
 *    함수가 있다는 것과 그 함수만 쓰인다는 것은 다르다 —
 *    original-post · micro-seed 가 같은 이유로 같은 방어를 둔다.
 */
export function assertOperatorPostData(data: Record<string, unknown>): void {
  for (const key of FORBIDDEN_OPERATOR_POST_KEYS) {
    if (key in data) {
      throw new Error(
        `운영 작성 데이터에 ${key} 가 있다. 직접 작성 글은 자동 레인의 축을 갖지 않는다.`,
      )
    }
  }
  for (const key of REQUIRED_OPERATOR_POST_KEYS) {
    if (!(key in data)) throw new Error(`운영 작성 데이터에 ${key} 가 없다`)
  }
  for (const [key, expected] of Object.entries(OPERATOR_POST_VISIBILITY_FLAGS)) {
    if (data[key] !== expected) {
      throw new Error(
        `${key}=${JSON.stringify(data[key])} (기대 ${JSON.stringify(expected)}) — 3축은 게이트에서만 온다`,
      )
    }
  }
  if (data.source !== 'USER') throw new Error(`source=${JSON.stringify(data.source)}`)
  if (data.status !== 'PUBLISHED') throw new Error(`status=${JSON.stringify(data.status)}`)
  if (!isWritableBoardType(String(data.boardType))) {
    throw new Error(`boardType=${JSON.stringify(data.boardType)} — 지금 글을 쓰는 게시판이 아닌 곳에 쓰지 않는다`)
  }
  for (const key of ['authorId', 'operatorWriterId'] as const) {
    const v = data[key]
    if (typeof v !== 'string' || v.trim() === '') {
      throw new Error(`${key} 가 비어 있다 — "누가 썼나" 가 반쪽이면 저장하지 않는다`)
    }
  }
  // 🔴 대표 사진은 본문에서만 온다. 본문에 없는 주소·우리 R2 가 아닌 주소를 세우지 않는다
  const thumb = data.thumbnailUrl
  const expected = operatorThumbnailUrl(String(data.content ?? ''))
  if (thumb !== expected) {
    throw new Error(`thumbnailUrl 이 본문의 첫 사진과 다르다 — 대표 사진은 본문에서만 정한다`)
  }
  if (thumb !== null && (typeof thumb !== 'string' || !isOwnPublicUrl(thumb))) {
    throw new Error('thumbnailUrl 이 우리 R2 주소가 아니다')
  }
}

export type OperatorCommentInput = {
  postId: string
  content: string
  authorId: string
  operatorWriterId: string
}

/**
 * 댓글 생성 데이터.
 *
 * 🔴 **세 축을 전부 명시한다.** `commentOrigin` 을 기본값에 맡기면 `MEMBER` 로 적재되고,
 *    그 순간 30% 비율의 **분모가 부풀어** 자동 댓글 상한이 근거 없이 열린다.
 *    `persona-publish-tx` 가 같은 이유로 같은 주석을 달고 있다.
 *
 * 🔴 `personaId` 는 타입에 자리가 없다. `commentOrigin=OPERATOR` 인데 `personaId` 가
 *    붙으면 `classifyComment` 가 **모순**으로 보고 집계를 멈춘다.
 *
 * 🔴 `parentId` 도 없다. 이 함수는 최상위 댓글만 쓴다 — 원글 작성자 이름의 대댓글은
 *    `buildOperatorReplyData` 가 따로 맡는다(③-b). 이 계약을 느슨하게 하지 않는다.
 */
export function buildOperatorCommentData(input: OperatorCommentInput) {
  return {
    postId: input.postId,
    authorId: input.authorId,
    content: input.content,
    operatorWriterId: input.operatorWriterId,
    source: 'USER',
    commentOrigin: 'OPERATOR',
  }
}

export function assertOperatorCommentData(data: Record<string, unknown>): void {
  if ('personaId' in data) {
    throw new Error('운영 댓글에 personaId 가 있다 — 레인이 섞이면 비율 집계가 멈춘다')
  }
  if ('parentId' in data) {
    throw new Error('운영 댓글은 최상위만 쓴다 — 답글은 이 도구의 범위가 아니다')
  }
  if (data.commentOrigin !== 'OPERATOR') {
    throw new Error(`commentOrigin=${JSON.stringify(data.commentOrigin)} — OPERATOR 여야 한다`)
  }
  if (data.source !== 'USER') throw new Error(`source=${JSON.stringify(data.source)}`)
  for (const key of ['postId', 'authorId', 'operatorWriterId'] as const) {
    const v = data[key]
    if (typeof v !== 'string' || v.trim() === '') throw new Error(`${key} 가 비어 있다`)
  }
}

// ─────────────────────────────────────────────────────────
// ③-b 작성자 대댓글 — 🔴 최상위 댓글(③)과 다른 계약이다 (2026-10-21)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **작성자는 입력에 없다.** `authorId` · `operatorWriterId` 는 트랜잭션이 **원글에서** 읽어 넣는다
 *    (operator-reply-tx.ts). 화면도 action 도 작성자 값을 보내거나 받지 않는다.
 * 🔴 최상위 댓글 계약(`buildOperatorCommentData` · `assertOperatorCommentData`)은 그대로다 —
 *    그쪽은 여전히 `parentId` 가 있으면 막는다. 이 둘을 한 함수로 합치지 않는다.
 */
export type OperatorReplyInput = {
  postId: string
  parentId: string
  content: string
  /** 원글의 Post.authorId — 🔴 원글에서 읽은 값 */
  authorId: string
  /** 원글의 Post.operatorWriterId — 🔴 원글에서 읽은 값 */
  operatorWriterId: string
}

export function buildOperatorReplyData(input: OperatorReplyInput) {
  return {
    postId: input.postId,
    parentId: input.parentId,
    authorId: input.authorId,
    content: input.content,
    operatorWriterId: input.operatorWriterId,
    source: 'USER',
    commentOrigin: 'OPERATOR',
  }
}

export function assertOperatorReplyData(data: Record<string, unknown>): void {
  if ('personaId' in data) {
    throw new Error('운영 대댓글에 personaId 가 있다 — 레인이 섞이면 비율 집계가 멈춘다')
  }
  if (data.commentOrigin !== 'OPERATOR') {
    throw new Error(`commentOrigin=${JSON.stringify(data.commentOrigin)} — OPERATOR 여야 한다`)
  }
  if (data.source !== 'USER') throw new Error(`source=${JSON.stringify(data.source)}`)
  // 🔴 대댓글이다 — 부모가 없으면 최상위 댓글이고, 그건 이 함수의 일이 아니다
  for (const key of ['postId', 'parentId', 'authorId', 'operatorWriterId'] as const) {
    const v = data[key]
    if (typeof v !== 'string' || v.trim() === '') throw new Error(`${key} 가 비어 있다`)
  }
}

/** 작성자 대댓글을 달 원글인가 — 판정에 필요한 사실만 */
export type OperatorReplyPostFacts = {
  status: string
  boardType: string
  personaId: string | null
  microSeedLane: boolean
  originalQueueLinked: boolean
  operatorWriterId: string | null
  authorId: string
  /** 원글 작성자(OperatorWriter)의 User.id — 작성자 행이 없으면 null */
  writerUserId: string | null
  /** 원글 작성자 자격 — `judgeOperatorWriter` 정본 입력 */
  writer: OperatorWriterFacts | null
}

export type OperatorReplyBlockCode =
  | 'AUTOMATED' | 'NOT_OPERATOR_POST' | 'AUTHOR_MISMATCH' | 'WRITER_BLOCKED' | 'NOT_PUBLISHED' | 'NOT_COMMUNITY'

export const OPERATOR_REPLY_BLOCK_LABEL: Record<Exclude<OperatorReplyBlockCode, 'WRITER_BLOCKED'>, string> = {
  AUTOMATED: '자동 운영 글에는 작성자 대댓글을 달지 않습니다.',
  NOT_OPERATOR_POST: '운영자가 직접 작성한 글만 작성자 대댓글을 달 수 있습니다.',
  AUTHOR_MISMATCH: '🔴 이 글의 작성자 정보가 서로 맞지 않습니다 — 대댓글을 달지 않습니다.',
  NOT_PUBLISHED: '공개 중인 글에만 대댓글을 달 수 있습니다.',
  NOT_COMMUNITY: '매거진에는 댓글을 달지 않습니다.',
}

/**
 * 이 글에 원글 작성자 이름으로 대댓글을 달아도 되는가.
 *
 * 🔴 순서가 곧 우선순위다 — 자동 운영 자산이면 다른 이유보다 먼저 그렇게 말한다.
 * 🔴 작성자 자격은 최상위 댓글과 **같은 정본**(`judgeOperatorWriter`)으로 본다 — retired · Persona 연결 · 실회원.
 * 🔴 `operatorWriterId` 와 `Post.authorId` 가 같은 사람을 가리키지 않으면 막는다 —
 *    어느 이름으로 쓸지 정할 근거가 깨진 글이다.
 */
export function judgeOperatorReplyPost(
  f: OperatorReplyPostFacts,
): { ok: true; operatorWriterId: string; authorId: string } | { ok: false; code: OperatorReplyBlockCode; reason: string } {
  const blocked = (code: Exclude<OperatorReplyBlockCode, 'WRITER_BLOCKED'>) =>
    ({ ok: false, code, reason: OPERATOR_REPLY_BLOCK_LABEL[code] }) as const
  if ((f.personaId !== null && f.personaId !== '') || f.microSeedLane || f.originalQueueLinked) return blocked('AUTOMATED')
  if (f.operatorWriterId === null || f.operatorWriterId.trim() === '') return blocked('NOT_OPERATOR_POST')
  if (f.writerUserId === null || f.writerUserId !== f.authorId) return blocked('AUTHOR_MISMATCH')
  const writer = judgeOperatorWriter(f.writer, 'operator')
  if (!writer.ok) return { ok: false, code: 'WRITER_BLOCKED', reason: writer.reason }
  if (f.status !== 'PUBLISHED') return blocked('NOT_PUBLISHED')
  if (!isOperatorBoard(f.boardType)) return blocked('NOT_COMMUNITY')
  return { ok: true, operatorWriterId: f.operatorWriterId, authorId: f.authorId }
}

// ─────────────────────────────────────────────────────────
// ④ 대화 맥락 — 🔴 자동 생성이 **참고**하는 것과 **자산으로 삼는** 것의 경계
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **운영 댓글은 자동 생성의 맥락으로 참고된다** (2026-09-17 · 창업자 결정).
 *
 *    한때 이 레인은 "운영 댓글을 프롬프트에서 뺀다" 였다. 그 판단을 철회했다 —
 *    창업자가 남긴 말만 빼 놓으면 모델이 그 말을 못 본 채 같은 말을 다시 하거나
 *    대화를 끊는다. 자연스럽게 이어 가는 것이 그 목록이 있는 이유다.
 *
 * 🔴 **그래서 지켜야 할 경계가 어디인지 여기 적어 둔다.** 막는 코드가 아니라
 *    **표의 모양**이 지키고 있다는 사실을 잃지 않기 위해서다.
 *
 *      허용 — 그 글의 대화 맥락      `Post.comments` (글에 달린 모든 댓글)
 *             발췌 길이·유출 대조는 다른 댓글과 **같은 것**이 걸린다
 *
 *      금지 — Persona 의 말투·경험   `Persona.comments` (personaId 관계)
 *             ⑧ seed 표본 · voice 근거 · seedUseCount 가 전부 이 관계에서 온다
 *             운영 댓글은 `personaId` 가 **null** 이라 구조적으로 들어갈 수 없다
 *
 *      금지 — Persona 의 기억 자산   `PersonaSelfMemory` 등 memory 표
 *             이 레인은 그 표에 한 줄도 쓰지 않는다
 *
 * 🔴 **학습 방지 장치를 새로 만들지 않는다.** 위 세 줄은 이미 그렇게 되어 있고,
 *    새 게이트를 하나 더 만드는 것은 언제나 쉽고 그래서 늘 그쪽으로 기운다.
 *    확인은 fixture 가 한다 — `operator:compose-check` §⑦.
 */
export const OPERATOR_COMMENT_CONTEXT_POLICY =
  '운영 댓글은 그 글의 대화 맥락으로 참고된다. Persona 의 말투·경험·기억 자산에는 '
  + 'personaId 관계가 아니라서 들어가지 않는다 — 막는 필터가 아니라 표의 모양이 답한다.'

// ─────────────────────────────────────────────────────────
// ⑤ 수정·삭제 권한 — 🔴 이 도구의 것만 손댄다
// ─────────────────────────────────────────────────────────

export type OwnershipFacts = {
  /** 대상 행의 `operatorWriterId`. 회원·Persona 글은 null 이다 */
  operatorWriterId: string | null | undefined
  /** 대상 행의 `personaId`. 🔴 붙어 있으면 자동 레인의 것이다 */
  personaId?: string | null
}

export type OwnershipVerdict =
  | { ok: true; operatorWriterId: string }
  | { ok: false; reason: string }

/**
 * 이 글·댓글을 운영 도구로 고치거나 지워도 되는가.
 *
 * 🔴 **회원 콘텐츠는 건드리지 않는다.** 이 도구의 수정·삭제는 어드민의 신고 조치와 다르다 —
 *    저쪽은 "가린다"(status/isDeleted)이고 이쪽은 "내가 쓴 것을 고친다" 다.
 *    자기 글이 아닌 것에 그 권한을 주면 두 조치가 한 화면에서 구분되지 않는다.
 *
 * 🔴 **`undefined` 는 통과가 아니다.** select 에서 빠뜨린 것이고, 그 상태의 판정은 근거가 없다.
 */
export function judgeOperatorOwnership(f: OwnershipFacts | null): OwnershipVerdict {
  if (f === null) return { ok: false, reason: '대상을 찾을 수 없습니다.' }
  if (f.operatorWriterId === undefined) {
    return { ok: false, reason: '작성 경로를 확인하지 못했습니다 — 손대지 않습니다.' }
  }
  if (f.operatorWriterId === null || f.operatorWriterId.trim() === '') {
    return { ok: false, reason: '🔴 이 도구로 쓴 글이 아닙니다 — 회원·자동 레인의 글은 여기서 고치지 않습니다.' }
  }
  if (f.personaId !== null && f.personaId !== undefined && f.personaId !== '') {
    return { ok: false, reason: '🔴 자동 페르소나가 붙어 있습니다 — 자동 레인의 것은 여기서 고치지 않습니다.' }
  }
  return { ok: true, operatorWriterId: f.operatorWriterId }
}

// ─────────────────────────────────────────────────────────
// ⑥ 입력 길이 — 회원 글쓰기와 같은 정책을 쓴다
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **새 금지 규칙을 만들지 않는다.** 길이·금칙어·개인정보 검사는 회원 글쓰기가
 *    이미 쓰는 것(`post-policy` · `comment-policy` · `checkContent`)을 그대로 재사용한다.
 *    운영자만 다른 규칙을 쓰면 "회원에게는 막히는 말이 운영 글에서는 나간다" 가 된다.
 */
export function judgeOperatorTitle(title: string): string | null {
  const t = title.trim()
  if (t.length < MIN_POST_TITLE_LENGTH) return '제목을 조금만 더 적어 주세요.'
  if (t.length > MAX_POST_TITLE_LENGTH) return `제목은 ${MAX_POST_TITLE_LENGTH}자까지 쓸 수 있어요.`
  return null
}
