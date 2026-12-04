/**
 * Persona 목소리 댓글 · 답글 · 글 저장 트랜잭션 — 운영 레인 (정책 정본: docs/operations/OPERATOR-LANE-POLICY.md O1 · O4 · O5 · O7 · O8)
 *
 * 🔴 저장 모양은 운영자 쓰기와 같다 — 댓글 buildOperatorCommentData · 답글 buildOperatorReplyData · 글 writeOperatorPostRows
 *    (commentOrigin=OPERATOR · personaId 없음). 작성자 = 그 Persona 의 User, 작성자 행 = 그 Persona 의 `PV` 행.
 *    그래서 자동 레인(D100)의 예산·비율·단계 증거는 이 댓글을 세지 않는다.
 * 🔴 판정은 전부 이 트랜잭션 안에서 다시 한다(화면이 본 사진을 믿지 않는다).
 * 🔴 **거절은 throw 한다.** 콜백이 거절을 return 하면 트랜잭션이 커밋되어, 그 전에 만든 행이 남는다.
 *    그래서 PV 행 확보는 모든 판정 **뒤**에 두고, 거절은 Refused 로 던져 통째로 되돌린다.
 * 🔴 PV 행은 그 Persona 로 처음 쓸 때 만든다 — createMany(skipDuplicates)(= INSERT … ON CONFLICT DO NOTHING).
 *    두 요청이 동시에 와도 OperatorWriter.userId·code @unique 가 한 행만 남긴다. 그 뒤 다시 읽어 code 를 대조한다.
 * 🔴 /best 동기화(syncBestEligibility)를 부르지 않는다 — 운영 댓글은 /best 입력이 아니다.
 */
import type { Prisma, PrismaClient } from '@prisma/client'

import { judgeKstQuietWindow, PERSONA_VOICE_QUIET_WINDOW } from './kst-write-quiet-window'
import { judgePersonaVoiceSpeaker, judgePersonaVoiceTarget } from './operator-persona-voice'
import {
  assertOperatorCommentData, assertOperatorReplyData, buildOperatorCommentData, buildOperatorReplyData, judgeOperatorWriter,
  type OperatorBoard,
} from './operator-writer'
import { TX_MAX_WAIT_MS, TX_TIMEOUT_MS, isDuplicateRequest, writeOperatorPostRows, type ComposeResult } from './operator-compose-tx'
import { inAuthorRoster } from './operator-schedule'
import { POST_VISIBILITY_SELECT, pickPostVisibility } from './post-visibility'
import { holdReplyTarget, resolveReplyTarget } from './reply-target'

export type CreatePersonaVoiceCommentInput = {
  personaId: string
  postId: string
  content: string
  /** 🔴 서버 세션의 관리자 User.id. 클라이언트 입력이 아니다 */
  actorUserId: string
  requestKey: string
  /** 판정 시각 — 시간 창과 25시간 경계가 같은 시각을 본다 */
  now: Date
  /**
   * 답글이면 그 댓글 id(예약 글 대본의 답글 줄 · 글쓴이 답글 줄). 없으면 최상위 댓글.
   * 부모는 회원 답글과 같은 계약(있다 · 같은 글 · 안 지워짐 — resolveReplyTarget · holdReplyTarget)으로 본다.
   */
  parentId?: string
}

export const PERSONA_VOICE_MESSAGE = {
  personaGone: '그 Persona 를 찾을 수 없습니다.',
  postGone: '대상 글을 찾을 수 없습니다.',
  blockedByAuthor: '이 글을 쓴 회원이 이 Persona 를 차단했습니다. 회원에게 보이지 않으니 다른 Persona 를 골라 주세요.',
  writerMismatch: '🔴 이 Persona 의 작성자 행이 어긋났습니다 — 쓰지 않습니다.',
  parentGone: '답할 댓글을 찾을 수 없습니다.',
  notAuthorRoster: '글 명단에 없는 Persona 입니다 — Persona 이름 글은 글 명단 안에서만 씁니다(O8).',
  duplicate: '이미 등록된 댓글입니다. 작성 내역에서 확인해 주세요.',
  error: '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.',
} as const

class Refused extends Error {
  constructor(readonly userMessage: string) {
    super(userMessage)
  }
}

type SpeakerRow = { userId: string; user: { providerId: string | null; _count: { accounts: number } } }

/**
 * 🔴 PV 행 확보 + 작성자 판정(Persona 목소리 모드) — 댓글 · 글(O7)이 같은 함수를 쓴다. 모든 판정 **뒤**에 부른다.
 * 🔴 L2(예약 글 설계 2판): Persona 연결 여부를 하드코딩하지 않고 그 행의 User 에서 다시 읽는다 —
 *    NOT_PERSONA 갈래가 실제 값으로 판정된다(죽은 방어 0).
 */
async function ensurePersonaVoiceWriter(
  tx: Prisma.TransactionClient,
  persona: SpeakerRow,
  pvCode: string,
): Promise<{ id: string }> {
  await tx.operatorWriter.createMany({ data: [{ code: pvCode, userId: persona.userId }], skipDuplicates: true })
  const writer = await tx.operatorWriter.findUnique({
    where: { userId: persona.userId },
    select: { id: true, code: true, status: true, user: { select: { persona: { select: { id: true } } } } },
  })
  // 🔴 그 Persona User 에 다른 코드의 작성자 행이 이미 있으면(손으로 만든 OP 행 등) 쓰지 않는다 — 원인을 문장에 담는다
  if (writer === null || writer.code !== pvCode) {
    throw new Refused(`${PERSONA_VOICE_MESSAGE.writerMismatch} (지금 행 ${writer?.code ?? '없음'} · 기대 ${pvCode})`)
  }
  const writerVerdict = judgeOperatorWriter(
    {
      status: writer.status,
      accountCount: persona.user._count.accounts,
      providerId: persona.user.providerId,
      hasPersona: writer.user.persona !== null,
    },
    'persona',
  )
  if (!writerVerdict.ok) throw new Refused(writerVerdict.reason)
  return { id: writer.id }
}

export async function createPersonaVoiceCommentTx(
  db: PrismaClient,
  input: CreatePersonaVoiceCommentInput,
): Promise<ComposeResult> {
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient): Promise<ComposeResult> => {
      // ① 시간 창 (임시)
      const quiet = judgeKstQuietWindow(input.now, PERSONA_VOICE_QUIET_WINDOW)
      if (!quiet.ok) throw new Refused(quiet.reason)

      // ② 말하는 Persona — 상태 · 처리 대기 신고(그 계정의 댓글·글)
      const persona = await tx.persona.findUnique({
        where: { id: input.personaId },
        select: {
          id: true,
          code: true,
          status: true,
          userId: true,
          user: { select: { providerId: true, _count: { select: { accounts: true } } } },
        },
      })
      if (persona === null) throw new Refused(PERSONA_VOICE_MESSAGE.personaGone)
      const pendingReports = await tx.report.count({
        where: {
          status: 'PENDING',
          OR: [{ comment: { authorId: persona.userId } }, { post: { authorId: persona.userId } }],
        },
      })
      const speaker = judgePersonaVoiceSpeaker({ code: persona.code, status: persona.status, pendingReports })
      if (!speaker.ok) throw new Refused(speaker.reason)

      // ③ 대상 글 — 공개 · 게시판 · Micro Seed · 자동 글 나이 · 글쓴이
      const post = await tx.post.findUnique({
        where: { id: input.postId },
        select: {
          id: true,
          boardType: true,
          personaId: true,
          operatorWriterId: true,
          authorId: true,
          publishAt: true,
          createdAt: true,
          ...POST_VISIBILITY_SELECT,
          author: { select: { providerId: true, _count: { select: { accounts: true } } } },
        },
      })
      if (post === null) throw new Refused(PERSONA_VOICE_MESSAGE.postGone)
      const target = judgePersonaVoiceTarget(
        {
          ...pickPostVisibility(post),
          boardType: post.boardType,
          personaId: post.personaId,
          operatorWriterId: post.operatorWriterId,
          publishedAt: post.publishAt ?? post.createdAt,
          authorAccountCount: post.author._count.accounts,
          authorProviderId: post.author.providerId,
        },
        input.now.getTime(),
      )
      if (!target.ok) throw new Refused(target.reason)

      // ④ 글쓴이가 이 Persona 를 차단했는가 — 글쓴이에게 보이지 않는 댓글은 답이 아니다
      const blocked = await tx.userBlock.count({ where: { blockerId: post.authorId, blockedUserId: persona.userId } })
      if (blocked > 0) throw new Refused(PERSONA_VOICE_MESSAGE.blockedByAuthor)

      // ④-b 답글이면 부모 — 회원 답글과 같은 계약(있다 · 같은 글 · 안 지워짐) · 저장 시점에 잡는다
      const parentRaw = (input.parentId ?? '').trim()
      let parentId: string | null = null
      if (parentRaw !== '') {
        const target = await resolveReplyTarget(tx, parentRaw, post.id, null)
        if (!target.ok || target.parentId === null) throw new Refused(PERSONA_VOICE_MESSAGE.parentGone)
        if (!(await holdReplyTarget(tx, target, post.id))) throw new Refused(PERSONA_VOICE_MESSAGE.parentGone)
        parentId = target.parentId
      }

      // ⑤ 🔴 판정이 모두 끝난 뒤에만 PV 행을 확보한다
      const writer = await ensurePersonaVoiceWriter(tx, persona, speaker.pvCode)

      // ⑥ 저장 — 운영자 댓글과 같은 모양(답글이면 운영 답글 정본) · 감사 기록과 한 트랜잭션
      const base = { postId: post.id, content: input.content, authorId: persona.userId, operatorWriterId: writer.id }
      let data: Record<string, unknown>
      if (parentId === null) {
        data = buildOperatorCommentData(base)
        assertOperatorCommentData(data)
      } else {
        data = buildOperatorReplyData({ ...base, parentId })
        assertOperatorReplyData(data)
      }
      const comment = await tx.comment.create({
        data: data as unknown as Prisma.CommentUncheckedCreateInput,
        select: { id: true },
      })
      await tx.operatorWriteLog.create({
        data: {
          operatorWriterId: writer.id,
          actorUserId: input.actorUserId,
          kind: 'comment',
          action: 'create',
          targetId: comment.id,
          postId: post.id,
          requestKey: input.requestKey,
        },
        select: { id: true },
      })
      return { kind: 'created', targetId: comment.id, postId: post.id, boardType: post.boardType }
    }, { maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS })
  } catch (err) {
    if (err instanceof Refused) return { kind: 'blocked', message: err.userMessage }
    if (isDuplicateRequest(err)) return { kind: 'duplicate', message: PERSONA_VOICE_MESSAGE.duplicate }
    console.error('[operator-persona-voice]', (err as Error)?.message)
    return { kind: 'error', message: PERSONA_VOICE_MESSAGE.error }
  }
}

// ─────────────────────────────────────────────────────────
// Persona 이름 글 (O7 · 예약 글) — 🔴 쓰는 쪽은 예약 실행기다(operator-schedule-tx)
// ─────────────────────────────────────────────────────────

export type CreatePersonaVoicePostInput = {
  personaId: string
  boardType: OperatorBoard
  title: string
  /** 🔴 정리(sanitize)를 지난 본문 */
  content: string
  /** 예약을 만든 관리자 User.id */
  actorUserId: string
  requestKey: string
  tagSlugs?: readonly string[]
}

/**
 * Persona 의 이름으로 글을 쓴다(O7 — 작성자 행은 그 Persona 의 PV 행 · personaId 없음 · O1).
 * 판정: O4(활성 · 신고 대기 0 · PV 코드 · 실회원 아님) · O8(글 명단) → PV 행 확보 → 운영 글 저장 한 곳(writeOperatorPostRows).
 * 🔴 publishAt 을 쓰지 않는다 — 예약은 「때가 되면 그 순간 쓴다」(buildOperatorPostData 의 publishAt: null 그대로).
 */
export async function createPersonaVoicePostTx(
  db: PrismaClient,
  input: CreatePersonaVoicePostInput,
): Promise<ComposeResult> {
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient): Promise<ComposeResult> => {
      const persona = await tx.persona.findUnique({
        where: { id: input.personaId },
        select: {
          id: true, code: true, status: true, userId: true,
          user: { select: { providerId: true, _count: { select: { accounts: true } } } },
        },
      })
      if (persona === null) throw new Refused(PERSONA_VOICE_MESSAGE.personaGone)
      const pendingReports = await tx.report.count({
        where: {
          status: 'PENDING',
          OR: [{ comment: { authorId: persona.userId } }, { post: { authorId: persona.userId } }],
        },
      })
      const speaker = judgePersonaVoiceSpeaker({ code: persona.code, status: persona.status, pendingReports })
      if (!speaker.ok) throw new Refused(speaker.reason)
      if (!inAuthorRoster(persona.code)) throw new Refused(PERSONA_VOICE_MESSAGE.notAuthorRoster)

      const writer = await ensurePersonaVoiceWriter(tx, persona, speaker.pvCode)
      const post = await writeOperatorPostRows(tx, {
        writerId: writer.id,
        authorId: persona.userId,
        boardType: input.boardType,
        title: input.title,
        content: input.content,
        actorUserId: input.actorUserId,
        requestKey: input.requestKey,
        ...(input.tagSlugs ? { tagSlugs: input.tagSlugs } : {}),
      })
      return { kind: 'created', targetId: post.id, postId: post.id, boardType: post.boardType }
    }, { maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS })
  } catch (err) {
    if (err instanceof Refused) return { kind: 'blocked', message: err.userMessage }
    if (isDuplicateRequest(err)) return { kind: 'duplicate', message: PERSONA_VOICE_MESSAGE.duplicate }
    console.error('[operator-persona-voice-post]', (err as Error)?.message)
    return { kind: 'error', message: PERSONA_VOICE_MESSAGE.error }
  }
}
