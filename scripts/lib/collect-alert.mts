/**
 * 🔴 **수집 알림 — 같은 알림은 하루 한 번** (2026-10-07 · 2026-12-21 수집기에서 옮김 — 바퀴 실행기도 같은 함수를 쓴다).
 *    10/4~10/7 가입 안내 사고는 3일 넘게 아무도 몰랐다. 회차가 전부 ok 로 끝났고 알림이 없었다.
 *    · 하루 기록은 회차 기록 디렉터리 안에 둔다 — 상시 호스트 이관 묶음이 그대로 옮긴다.
 *    · 🔴 Slack 실패가 수집을 죽이지 않는다(`send` 는 throw 하지 않는다). 기록을 못 읽으면 보낸다.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { alertDueToday } from '../../src/lib/naver-member-gate'
import { RUN_RECORD_DIR } from './collect-run-store.mjs'
import { kstString } from './micro-seed-time.mjs'
import { buildMessage, send } from './slack-notify.mjs'

export type CollectAlert = { severity: 'WARN' | 'BLOCKED'; title: string; reason: string; next: string }

export async function notifyOncePerDay(
  key: string, alert: CollectAlert,
  deps: { dir?: string; now?: Date; send?: (m: ReturnType<typeof buildMessage>) => Promise<{ sent: boolean; reason: string }> } = {},
): Promise<void> {
  const dir = deps.dir ?? RUN_RECORD_DIR
  const statePath = join(dir, 'session-alerts.json')
  // 🔴 어떤 경우에도 던지지 않는다 — 알림 하나 때문에 실패 기록·종료가 흔들리면 안 된다
  try {
    const today = kstString(deps.now ?? new Date()).slice(0, 10)
    let sent: Record<string, string> = {}
    try { sent = JSON.parse(readFileSync(statePath, 'utf-8')) as Record<string, string> } catch { /* 처음이거나 못 읽음 — 보낸다 */ }
    if (!alertDueToday(sent, key, today)) {
      console.log(`  🔕 오늘 이미 보낸 알림이다 — ${key}`)
      return
    }
    const deliver = deps.send ?? ((m) => send(m, { dryRun: false }))
    const r = await deliver(buildMessage({ ...alert, logPath: undefined }))
    console.log(`  📣 Slack ${r.sent ? '보냄' : `못 보냄(${r.reason})`} — ${key}`)
    if (!r.sent) return
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(statePath, `${JSON.stringify({ ...sent, [key]: today }, null, 2)}\n`, 'utf-8')
    } catch { /* 다음 회차가 한 번 더 보낼 뿐이다 */ }
  } catch {
    console.log(`  📣 Slack 알림 처리 중 오류 — ${key} (회차 결과는 바뀌지 않는다)`)
  }
}
