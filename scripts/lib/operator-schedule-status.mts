/**
 * 예약 글 아침 보고 — 셈과 한 줄(순수) · DB 읽기 하나
 *
 * 🔴 읽기 전용 — findMany 하나. 쓰기 · 알림 0. 메인 07:47 점검이 부르고 결과 한 줄을 아침 보고에 붙인다.
 * 🔴 「지난 24시간」 = 그 사이에 손댄(updatedAt) 예약. 건너뜀은 그 예약 대본에서 skipped 가 찍힌 줄 수다.
 * 🔴 밀림 = 아직 SCHEDULED 인데 다음 걸음의 때가 10분 넘게 지났다 — 실행기(1분 cron)가 돌지 않는다는 유일한 신호다.
 */
import type { PrismaClient } from '@prisma/client'

import type { ScheduleStatus } from '../../src/lib/operator-schedule'
import { parseScheduleScript } from '../../src/lib/operator-schedule-tx'

const MIN = 60_000
export const STATUS_WINDOW_MS = 24 * 60 * MIN
export const STATUS_LATE_MS = 10 * MIN
/** 세부 줄 상한 — 실패 · 건너뜀 각각 */
export const STATUS_DETAIL_MAX = 10

export type ScheduleStatusRow = {
  id: string
  status: ScheduleStatus
  publishAt: Date
  nextStepAt: Date | null
  postId: string | null
  script: unknown
  error: string | null
  updatedAt: Date
}

export type ScheduleStatusSummary = {
  scheduled: number
  /** 다음 24시간 안에 나갈 글(글 전인 SCHEDULED · 글 시각이 지금 뒤 24시간 안) — 때가 지났는데 안 나간 글은 밀림이 센다 */
  postsNext24h: number
  late: number
  done: number
  failed: number
  cancelled: number
  skippedLines: number
  /** 대본을 못 읽은 행 — 0 이 아니면 그 자체가 이상이다 */
  unreadable: number
  failures: { id: string; error: string }[]
  skips: { id: string; line: number; reason: string }[]
}

export function summarizeSchedules(rows: readonly ScheduleStatusRow[], now: Date): ScheduleStatusSummary {
  const t = now.getTime()
  const since = t - STATUS_WINDOW_MS
  const s: ScheduleStatusSummary = {
    scheduled: 0, postsNext24h: 0, late: 0, done: 0, failed: 0, cancelled: 0, skippedLines: 0, unreadable: 0,
    failures: [], skips: [],
  }
  for (const r of rows) {
    if (r.status === 'SCHEDULED') {
      s.scheduled += 1
      if (r.postId === null && r.publishAt.getTime() > t && r.publishAt.getTime() <= t + STATUS_WINDOW_MS) s.postsNext24h += 1
      if (r.nextStepAt !== null && t - r.nextStepAt.getTime() > STATUS_LATE_MS) s.late += 1
    }
    if (r.updatedAt.getTime() < since) continue
    if (r.status === 'DONE') s.done += 1
    if (r.status === 'CANCELLED') s.cancelled += 1
    if (r.status === 'FAILED') {
      s.failed += 1
      s.failures.push({ id: r.id, error: r.error ?? '(이유 없음)' })
    }
    const lines = parseScheduleScript(r.script)
    if (lines === null) {
      s.unreadable += 1
      continue
    }
    lines.forEach((l, i) => {
      if (l.skipped === null) return
      s.skippedLines += 1
      s.skips.push({ id: r.id, line: i, reason: l.skipped })
    })
  }
  return s
}

const cut = (v: string, n = 80): string => (v.length > n ? `${v.slice(0, n)}…` : v)

/** 첫 줄이 아침 보고 한 줄이다. 실패 · 건너뜀이 있으면 그 아래에 하나씩(각 최대 10) */
export function formatScheduleStatus(s: ScheduleStatusSummary): string[] {
  const head = `예약 글 · 예정 ${s.scheduled}(다음 24시간 글 ${s.postsNext24h}) · 밀림 ${s.late}`
    + ` · 지난 24시간 완료 ${s.done} · 실패 ${s.failed} · 건너뜀 ${s.skippedLines}줄 · 취소 ${s.cancelled}`
    + (s.unreadable > 0 ? ` · 대본 못 읽음 ${s.unreadable}` : '')
  const out = [head]
  for (const f of s.failures.slice(0, STATUS_DETAIL_MAX)) out.push(`  실패 ${f.id} · ${cut(f.error)}`)
  if (s.failures.length > STATUS_DETAIL_MAX) out.push(`  실패 외 ${s.failures.length - STATUS_DETAIL_MAX}건`)
  for (const k of s.skips.slice(0, STATUS_DETAIL_MAX)) out.push(`  건너뜀 ${k.id} #${k.line} · ${cut(k.reason)}`)
  if (s.skips.length > STATUS_DETAIL_MAX) out.push(`  건너뜀 외 ${s.skips.length - STATUS_DETAIL_MAX}줄`)
  return out
}

/** 🔴 읽기 하나 — 예정인 행 전부 + 지난 24시간에 손댄 행 */
export async function readScheduleStatus(db: Pick<PrismaClient, 'scheduledThread'>, now: Date): Promise<ScheduleStatusSummary> {
  const rows = await db.scheduledThread.findMany({
    where: { OR: [{ status: 'SCHEDULED' }, { updatedAt: { gte: new Date(now.getTime() - STATUS_WINDOW_MS) } }] },
    select: { id: true, status: true, publishAt: true, nextStepAt: true, postId: true, script: true, error: true, updatedAt: true },
  })
  return summarizeSchedules(rows, now)
}
