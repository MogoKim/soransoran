/**
 * 원천 가치가 사라진 원글 큐 행의 만료 전이 — 🔴 **CAS 꼴은 여기 하나다** (2026-11-29 · 11-28 판정 F)
 *
 * 🔴 쓰는 자리는 둘이고 꼴은 하나다.
 *    ① 발행 트랜잭션(`original-post-publish-tx.ts` ⓪-c) — 고른 행이 트랜잭션 시계에서 eligible 이 아니면
 *    ② 발행 러너 계획(`original-post-auto-publish.mts` ③-e) — `prepareCandidates` 가 `held` 로 뺀 행 중 만료 사유인 행
 *    앞판은 ①만 있었다. ①은 선택기가 eligible 로 고른 행만 받으므로 `held` 로 빠진 행에는 구조적으로 닿지 않았다 —
 *    운영 EXPIRED 0행 · 열린 채 남은 만료 행 556(2026-11-27 실측).
 *
 * 🔴 판정을 새로 하지 않는다. 정본 `judgeSlotRelease` 가 낸 결과(`expires` 포함)를 그대로 받는다.
 *    만료 사유는 정본 `EXPIRING_REASONS` 하나다 — hard gate · Persona 배정(`NO_PERSONA_AT_SLOT`)은 만료 사유가 아니다.
 *
 * 🔴 CAS — 읽은 그때의 상태(열림) · 미발행 · 결정자 · `updatedAt` 이 그대로일 때만 쓴다.
 *    그 사이 누가 바꿨으면(다른 회차의 전이 · 발행 · 편집 · 철회) 0건이고 덮지 않는다.
 *    🔴 `decidedBy` · `decidedAt` 을 쓰지 않는다 — 누가 승인했는가는 그대로다(수율 cohort 가 그 값으로 경로를 가른다).
 */
import type { Prisma, PrismaClient } from '@prisma/client'

import { RELEASE_STAMP_KEY, releaseStampOf, type SlotReleaseVerdict } from './source-slot-release'

/** 🔴 만료 전이 사유의 접두 — 공급 회차 정합(`expiredDuringRun`)이 이 접두로 전이를 알아본다 */
export const RELEASE_EXPIRED_PREFIX = 'RELEASE_EXPIRED:'

/** 🔴 사유 문자열 — 코드와 손상 위치(경로 · 종류)만. 값 · 원문 없음 */
export const releaseExpiredReasonOf = (v: SlotReleaseVerdict): string =>
  `${RELEASE_EXPIRED_PREFIX}${v.reasons.join(',')}${v.issue === null ? '' : `@${v.issue}`}`

/** 🔴 CAS 에 결속할 읽은 그때의 값 */
export type ReleaseExpireSnapshot = {
  id: string
  decidedBy: string | null
  updatedAt: Date
  gateResults: unknown
}

/**
 * 🔴 **만료 전이 한 행의 조건과 값.** 발행 트랜잭션과 러너 계획이 이 함수 하나를 부른다.
 *    · 배정을 풀어 준다 — 나가지 않은 행이 Persona 의 주간 사용량 · 최소 간격(`matchedAt`)을 먹지 않게
 *    · 도장(`gateResults.release`)은 그 판정 그대로 — 감사가 "언제 · 무슨 사유로 만료됐나" 를 읽는다
 */
export function releaseExpireCasOf(row: ReleaseExpireSnapshot, v: SlotReleaseVerdict): {
  where: Prisma.OriginalPostApprovalQueueWhereInput
  data: Prisma.OriginalPostApprovalQueueUncheckedUpdateManyInput
} {
  const base = row.gateResults !== null && typeof row.gateResults === 'object' && !Array.isArray(row.gateResults)
    ? row.gateResults as Record<string, unknown> : {}
  return {
    where: {
      id: row.id, status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null,
      decidedBy: row.decidedBy, updatedAt: row.updatedAt,
    },
    data: {
      status: 'EXPIRED', declineReason: releaseExpiredReasonOf(v),
      gateResults: { ...base, [RELEASE_STAMP_KEY]: releaseStampOf(v) } as Prisma.InputJsonValue,
      matchedPersonaId: null, matchedAt: null,
    },
  }
}

/** 🔴 한 틱의 결과 — 러너가 그대로 찍는다 */
export type HeldExpireTally = {
  /** 이 틱에 EXPIRED 로 옮긴 행 */
  expired: string[]
  /** CAS 0건 — 그 사이 다른 회차가 옮겼거나 행이 바뀌었다(덮지 않았다) */
  raced: string[]
  /** 읽은 그때의 `updatedAt` · `gateResults` 가 없어 결속할 수 없다 — 쓰지 않았다(fail-closed) */
  unbound: string[]
  /** 쓰기가 예외로 끝났다 — 그 행은 열린 채 남는다(다음 틱이 다시 본다) · 예외 이름만 */
  errors: { id: string; error: string }[]
}

/** 🔴 클라이언트 · 트랜잭션 클라이언트 둘 다 받는다 — 쓰는 것은 큐 표 `updateMany` 하나다 */
type QueueWriter = Pick<PrismaClient | Prisma.TransactionClient, 'originalPostApprovalQueue'>

/**
 * 🔴 **계획에서 만료 사유로 뺀 행을 이 틱에 EXPIRED 로 옮긴다.**
 *    입력은 `prepareCandidates` 의 `held` · `verdicts`(뺀 행은 첫 판정 그대로) 와 그 계획이 읽은 행 스냅샷이다.
 *    🔴 만료가 아닌 사유(hard gate · Persona) · eligible 은 건드리지 않는다.
 */
export async function expireHeldRows(prisma: QueueWriter, input: {
  held: readonly { queueId: string; expires: boolean }[]
  verdicts: ReadonlyMap<string, SlotReleaseVerdict>
  /** 🔴 계획이 읽은 행 — 발행 선택기 행(`AutoRow`)을 그대로 받는다. `updatedAt` · `gateResults` 가 없으면 결속하지 않는다 */
  rows: readonly { id: string; decidedBy: string | null; updatedAt?: Date; gateResults?: unknown }[]
}): Promise<HeldExpireTally> {
  const out: HeldExpireTally = { expired: [], raced: [], unbound: [], errors: [] }
  const byId = new Map(input.rows.map((r) => [r.id, r]))
  for (const h of input.held) {
    const v = input.verdicts.get(h.queueId)
    if (!h.expires || v === undefined || v.verdict === 'eligible' || !v.expires) continue
    const row = byId.get(h.queueId)
    // 🔴 `gateResults` 가 없는 스냅샷으로 쓰면 도장을 얹으며 기존 칸(원천 증거 · 의도 · 계약 표식)을 지운다 — 쓰지 않는다
    if (row === undefined || row.updatedAt === undefined || row.gateResults === undefined) { out.unbound.push(h.queueId); continue }
    try {
      const r = await prisma.originalPostApprovalQueue.updateMany(releaseExpireCasOf({
        id: row.id, decidedBy: row.decidedBy, updatedAt: row.updatedAt, gateResults: row.gateResults,
      }, v))
      ;(r.count === 1 ? out.expired : out.raced).push(h.queueId)
    } catch (e) {
      out.errors.push({ id: h.queueId, error: e instanceof Error ? e.name : 'unknown' })
    }
  }
  return out
}

/** 사람이 읽을 한 줄 */
export function describeHeldExpire(t: HeldExpireTally): string {
  return `만료 전이 ${t.expired.length}건`
    + `${t.raced.length > 0 ? ` · 경쟁 skip ${t.raced.length}건(그 사이 바뀐 행은 덮지 않았다)` : ''}`
    + `${t.unbound.length > 0 ? ` · 결속 불가 ${t.unbound.length}건(쓰지 않았다)` : ''}`
    + `${t.errors.length > 0 ? ` · 🔴 쓰기 실패 ${t.errors.length}건(${[...new Set(t.errors.map((e) => e.error))].join(',')} — 열린 채 남는다)` : ''}`
}
