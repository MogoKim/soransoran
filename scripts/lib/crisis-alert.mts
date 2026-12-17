/**
 * 🔴 **위기 신호로 자동 답을 열지 않은 자리 → 창업자 알림** (2026-12-16 판정 C-1 조건 3 · C-2 조건)
 *
 *    판정은 정본 `judgeCrisisSignal` 이 한다(이 파일은 판정하지 않는다). 걸린 자리를 운영 알림(`slack-notify` —
 *    공급 장부의 크레딧 알림과 같은 경로)으로 한 번 보낸다. 새 env · 새 credential · 새 외부 서비스 0.
 *    · 원문을 담지 않는다 — 글 id 앞 8자 · 어느 갈래가 걸렸는지(`SafetySignal.note`)만
 *    · 같은 대상(댓글 · 글)은 한 번만 — 회차마다(20분) 같은 자리가 다시 걸려도 다시 보내지 않는다(상태 파일 · 이틀 지난 기록은 지운다)
 *    · 🔴 「보냈다」는 전송이 실제로 닿았을 때만 적는다 — 닿지 않았으면(webhook 미설정 · 타임아웃 · HTTP 오류) 상태에 남기지 않아 다음 회차가 다시 보낸다.
 *      전송 전에 적으면 알림은 0 인데 그 대상이 이틀 동안 조용해진다(2026-12-17 재판정 결함 1)
 *    · 보내기 실패가 회차를 멈추지는 않는다 — 실패 건수를 돌려줘 회차 로그에 남긴다
 *    🔴 회차 러너는 이 함수를 주입받을 때만 보낸다(`crisisNotify`). 정기 회차 진입점(`persona-comment-loop`)만 운영 장부 옆 상태 파일로 만든다 —
 *       격리 DB 검사 · 시험은 주입하지 않는다(실제 send 0).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { buildMessage, send } from './slack-notify.mjs'

export type CrisisHold = {
  /** 어느 자리인가 — 실회원 말에 답(C-1) · 실회원 글에 댓글(C-2) */
  lane: 'member-reply' | 'member-post'
  postId: string
  /** 같은 대상 한 번 — 답 자리는 그 댓글 id · 글 자리는 글 id */
  targetId: string
  /** 걸린 갈래(원문 아님) */
  note: string
}

/** `sent` 실제로 닿은 새 대상 수 · `failed` 보내려 했지만 닿지 않은 대상 수(다음 회차가 다시 보낸다) */
export type CrisisNotify = (holds: readonly CrisisHold[]) => Promise<{ sent: number; failed: number }>

export const CRISIS_ALERT_STATE_FILE = '.crisis-alerts.json'
const KEEP_MS = 2 * 86_400_000

export function crisisAlertMessage(holds: readonly CrisisHold[]): { severity: 'WARN'; title: string; reason: string; next: string } {
  const where = holds.map((h) => `${h.lane === 'member-reply' ? '실회원 댓글' : '실회원 글'} ${h.postId.slice(0, 8)} (${h.note})`)
  return {
    severity: 'WARN',
    title: `위기 신호 — 자동 댓글을 열지 않았다 ${holds.length}건`,
    reason: where.join(' · '),
    next: '창업자가 지금 할 일: 그 글·댓글을 직접 읽고 필요하면 사람이 답한다(자동 댓글은 이 자리에 가지 않는다)',
  }
}

function readState(path: string): Record<string, number> {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'))
  } catch { return {} }
}

function writeState(path: string, state: Record<string, number>): void {
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, path)
  } catch { /* 상태를 못 적으면 다음 회차가 한 번 더 보낼 뿐이다 */ }
}

/**
 * 🔴 같은 대상은 한 번 — 처음 보는 대상만 골라 한 메시지로 보낸다. `deliver` 는 시험이 가짜를 준다.
 *    `deliver` 가 throw 하거나 `{ sent: false }` 를 돌려주면 닿지 않은 것이다(`slack-notify` 의 `send` 계약).
 */
export function makeCrisisNotify(statePath: string, deliver: (m: ReturnType<typeof crisisAlertMessage>) => Promise<unknown> =
  (m) => send(buildMessage({ ...m, logPath: undefined }), { dryRun: false }), nowMs: () => number = Date.now): CrisisNotify {
  return async (holds) => {
    const now = nowMs()
    const state = Object.fromEntries(Object.entries(readState(statePath)).filter(([, t]) => now - t < KEEP_MS))
    const fresh = holds.filter((h, i) => state[h.targetId] === undefined && holds.findIndex((x) => x.targetId === h.targetId) === i)
    if (fresh.length === 0) return { sent: 0, failed: 0 }
    let delivered = false
    try {
      const result = await deliver(crisisAlertMessage(fresh))
      delivered = !(result !== null && typeof result === 'object' && (result as { sent?: unknown }).sent === false)
    } catch { /* 알림 실패가 회차를 멈추지 않는다 */ }
    if (!delivered) return { sent: 0, failed: fresh.length }
    for (const h of fresh) state[h.targetId] = now
    writeState(statePath, state)
    return { sent: fresh.length, failed: 0 }
  }
}
