/**
 * 예약 글 칸의 조회 — 고를 후보 · 오늘 자동 글이 있는 사람 · 차단 관계 (읽기 전용 · 운영 콘솔 전용)
 *
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (O4 · O5 · O8 · S1 · 고르는 순서).
 * 🔴 고르는 규칙은 순수 핵심(src/lib/operator-schedule.ts) 하나가 한다. 여기서는 **사실만 읽는다** —
 *    상태 · 명단 · 조건으로 미리 거르지 않는다. 미리 거르면 「왜 빠졌는지」 사유 셈이 화면에서 사라지고,
 *    같은 규칙이 두 곳에 적힌다.
 * 🔴 차단(UserBlock)은 읽어서 넘긴다 — 글쓴이가 차단한 사람은 핵심이 댓글러에서 뺀다(O5).
 * 🔴 고객 화면에서 import 하지 않는다.
 */
import { prisma } from '@/lib/prisma'
import { boardLabel, communityPostHref, formatKst } from '@/lib/admin-format'
import { displayName } from '@/lib/display-name'
import { scheduleProgress, type PlannedLine, type ScheduleCandidate, type ScheduleStatus } from '@/lib/operator-schedule'

const DAY_MS = 24 * 60 * 60 * 1000
/** KST = UTC+9 (서머타임 없음) */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * 고를 후보 전원 — Persona 전부와 그 계정의 실회원 판정 입력 · 처리 대기 신고 수.
 * 🔴 상태로 거르지 않는다(활동 중 아님도 사유 셈에 들어가야 한다). Persona 표는 수백 줄 이하다.
 * 🔴 신고 셈은 Persona 목소리 칸과 같은 조건(그 계정이 쓴 댓글 OR 글의 PENDING 신고)이다.
 */
export async function getScheduleCandidates(): Promise<ScheduleCandidate[]> {
  const personas = await prisma.persona.findMany({
    orderBy: { code: 'asc' },
    select: {
      id: true,
      code: true,
      status: true,
      userId: true,
      ageBand: true,
      identity: true,
      user: { select: { nickname: true, name: true, providerId: true, _count: { select: { accounts: true } } } },
    },
  })
  const userIds = personas.map((p) => p.userId)
  const reports = userIds.length === 0
    ? []
    : await prisma.report.findMany({
        where: {
          status: 'PENDING',
          OR: [{ comment: { authorId: { in: userIds } } }, { post: { authorId: { in: userIds } } }],
        },
        select: { comment: { select: { authorId: true } }, post: { select: { authorId: true } } },
      })
  const pendingOf = new Map<string, number>()
  for (const r of reports) {
    for (const uid of new Set([r.comment?.authorId, r.post?.authorId])) {
      if (uid) pendingOf.set(uid, (pendingOf.get(uid) ?? 0) + 1)
    }
  }
  return personas.map((p) => ({
    personaId: p.id,
    code: p.code,
    userId: p.userId,
    nickname: displayName(p.user),
    status: p.status,
    ageBand: p.ageBand,
    identity: p.identity,
    accountCount: p.user._count.accounts,
    providerId: p.user.providerId,
    pendingReports: pendingOf.get(p.userId) ?? 0,
  }))
}

/** `YYYY-MM-DD`(KST) → 그날 [0시, 다음날 0시) UTC. 형식이 틀리면 null */
function kstDayRange(date: string): { gte: Date; lt: Date } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return null
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - KST_OFFSET_MS
  if (!Number.isFinite(start)) return null
  return { gte: new Date(start), lt: new Date(start + DAY_MS) }
}

/**
 * 그날(KST) 자동 글 배정(큐 `matchedAt`)이 있는 personaId — 고르는 순서에서 뒤로 보낼 뿐 막지 않는다.
 * 🔴 「그날」 = 예약 글이 나갈 날이다. 오늘 글이면 오늘이고, 앞날이면 그날 이미 잡힌 배정만 보인다
 *    (앞날 배정은 보통 아직 없다 — 정책 「저장 때는 다음 날 배정을 알 수 없다」).
 * 🔴 읽기만 한다. 날짜 형식이 틀리면 빈 집합 — 입력 검사가 어차피 막는다.
 */
export async function getAutoPostedOn(date: string): Promise<Set<string>> {
  const range = kstDayRange(date)
  if (range === null) return new Set()
  const rows = await prisma.originalPostApprovalQueue.findMany({
    where: { matchedPersonaId: { not: null }, matchedAt: range },
    select: { matchedPersonaId: true },
    distinct: ['matchedPersonaId'],
  })
  return new Set(rows.flatMap((r) => (r.matchedPersonaId ? [r.matchedPersonaId] : [])))
}

/**
 * 차단 관계 — 차단한 userId → 차단당한 userId 들. 🔴 후보 계정이 차단한 것만 읽는다(글쓴이가 될 수 있는 사람).
 * 핵심은 고른 글쓴이 쪽만 본다(O5).
 */
export async function getBlocksByUser(userIds: readonly string[]): Promise<Map<string, Set<string>>> {
  if (userIds.length === 0) return new Map()
  const rows = await prisma.userBlock.findMany({
    where: { blockerId: { in: [...userIds] } },
    select: { blockerId: true, blockedUserId: true },
  })
  const out = new Map<string, Set<string>>()
  for (const r of rows) {
    const set = out.get(r.blockerId) ?? new Set<string>()
    set.add(r.blockedUserId)
    out.set(r.blockerId, set)
  }
  return out
}

/** 예약 목록 한 줄 — 화면(OperatorScheduleList)이 그대로 그린다 */
export type ScheduleListRow = {
  id: string
  status: ScheduleStatus
  boardLabel: string
  title: string
  authorName: string
  authorCode: string
  publishAtLabel: string
  nextStepAtLabel: string | null
  /** 글이 나갔는가(postId 있음) */
  posted: boolean
  progress: { written: number; skipped: number; total: number }
  /** 건너뛴 줄의 이유(S2) — 줄 번호와 함께 */
  skippedReasons: string[]
  error: string | null
  /** 글이 나갔으면 고객 화면 주소 */
  postHref: string | null
}

/** 목록에 싣는 예약 수 — 화면이 「최근 N건」 을 함께 말한다 */
export const SCHEDULE_LIST_TAKE = 100

/** 대본 JSON → 줄들. 🔴 저장한 모양(PlannedLine[])이 아니면 빈 대본으로 본다 — 목록이 깨지지 않게 */
function scriptLinesOf(v: unknown): PlannedLine[] {
  return Array.isArray(v) ? (v as PlannedLine[]) : []
}

/**
 * 예약 목록 — 글 시각 최근 순 100건(예정은 앞날이라 맨 앞에 온다).
 * 🔴 읽기만 한다. 진행 셈은 핵심(scheduleProgress) 하나로.
 */
export async function getScheduledThreads(): Promise<ScheduleListRow[]> {
  const rows = await prisma.scheduledThread.findMany({
    orderBy: [{ publishAt: 'desc' }, { id: 'desc' }],
    take: SCHEDULE_LIST_TAKE,
    select: {
      id: true, status: true, boardType: true, title: true, publishAt: true, nextStepAt: true, script: true, error: true,
      authorPersona: { select: { code: true, user: { select: { nickname: true, name: true } } } },
      post: { select: { id: true, boardType: true } },
    },
  })
  return rows.map((r) => {
    const script = scriptLinesOf(r.script)
    return {
      id: r.id,
      status: r.status,
      boardLabel: boardLabel(r.boardType),
      title: r.title,
      authorName: displayName(r.authorPersona.user),
      authorCode: r.authorPersona.code,
      publishAtLabel: formatKst(r.publishAt),
      nextStepAtLabel: r.nextStepAt ? formatKst(r.nextStepAt) : null,
      posted: r.post !== null,
      progress: scheduleProgress(script),
      skippedReasons: script.flatMap((l, i) => (l.skipped ? [`${i + 1}번 ${l.skipped}`] : [])),
      error: r.error,
      postHref: r.post ? communityPostHref(r.post.id, r.post.boardType) : null,
    }
  })
}
