/**
 * 발행 러너 **마지막 실제 회차 기록** — 쓰기·읽기 (판정은 정본 `job-health.failingFromPublishRun`)
 *
 * 🔴 **쓰는 곳은 하나다** — `stage-consume-exec --by=publish` 가 러너가 끝난 뒤 한 번.
 *    plist 에 **명시한** 실행 표식(`SORAN_LAUNCHD_RUN=scheduled`)과 정확한 label(`SORAN_LAUNCHD_LABEL`)이
 *    둘 다 맞을 때만 쓴다. 손으로 돌린 회차 · 표식 없음 · label 다름은 쓰지 않는다 —
 *    수동 성공이 launchd 회차의 실패를 덮으면 안 된다.
 * 🔴 쓰기 실패는 발행 결과를 바꾸지 않는다 — 기록이 없으면 판정이 "모름" 으로 남을 뿐이다.
 * 🔴 파일 하나를 통째로 바꾼다(임시 파일 → rename). 반쯤 쓴 파일은 남지 않는다.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { parsePublishRunRecord, type PublishRunRead, type PublishRunRecord } from '../../src/lib/job-health'
import { PUBLISH_WINDOW_END_MINUTE, PUBLISH_WINDOW_START_MINUTE } from '../../src/lib/publish-slot-catchup'
import {
  HEARTBEAT_INTERVAL_MINUTES, LAUNCHD_LABEL_KEY, LAUNCHD_RUN_MARK_KEY, LAUNCHD_RUN_MARK_VALUE, PUBLISH_RUNNER_LABEL,
} from './original-post-runner-template'

/** 🔴 저장소 밖 — runtime 작업트리를 더럽히지 않는다. heartbeat 틱 표식과 같은 부모 디렉터리 */
/** 🔴 정본 디렉터리 이름 — `host-migrate` 분류가 이 상수를 쓴다(이름이 갈라지면 export 가 거부한다) */
export const PUBLISH_RUN_DIR_NAME = 'publish-runs'
export const PUBLISH_RUN_DIR = join(homedir(), 'Library', 'Application Support', 'soransoran', PUBLISH_RUN_DIR_NAME)
const LAST_FILE = 'last.json'

/**
 * 🔴 **기록이 믿을 만한 최대 나이** — 발행 창 밖 공백 + heartbeat 두 칸.
 *    창이 하루 전체(00:00~23:55 · 5분 격자)라 공백은 마지막 틱 뒤 5분뿐이다 — 최대 나이는 15분이다.
 *    그보다 오래된 기록은 "그 사이 한 번도 안 돌았다" 는 뜻일 수 있다 — 모른다로 둔다.
 *    🔴 발행 러너가 15분 넘게 내려가 있다가 결정(controller) 직전에 다시 올라오면(그 사이 회차 0) 그날 오류 신호가
 *       모름이 된다 — 배포 창은 결정 앞을 비운다(`CURRENT-MILESTONE` 배포 창).
 */
export const PUBLISH_RUN_MAX_AGE_MS =
  (24 * 60 - (PUBLISH_WINDOW_END_MINUTE - PUBLISH_WINDOW_START_MINUTE) + 2 * HEARTBEAT_INTERVAL_MINUTES) * 60_000

export function readPublishRunRecord(dir: string = PUBLISH_RUN_DIR): PublishRunRead {
  let text: string
  try { text = readFileSync(join(dir, LAST_FILE), 'utf-8') } catch (e) {
    return (e as { code?: string }).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'corrupt', reason: `읽지 못했다 — ${(e as { code?: string }).code ?? 'UNKNOWN'}` }
  }
  return parsePublishRunRecord(text)
}

export type RecordOutcome = { written: true } | { written: false; reason: string }

/** 🔴 launchd 발행 회차 하나를 남긴다. 던지지 않는다 */
export function recordPublishRun(
  i: { env: Readonly<Record<string, string | undefined>>; startedAt: Date; finishedAt: Date; exitCode: number },
  dir: string = PUBLISH_RUN_DIR,
): RecordOutcome {
  const mark = i.env[LAUNCHD_RUN_MARK_KEY]
  const label = i.env[LAUNCHD_LABEL_KEY]
  if (mark !== LAUNCHD_RUN_MARK_VALUE || label !== PUBLISH_RUNNER_LABEL) {
    return {
      written: false,
      reason: `launchd 발행 회차 표식이 아니다(${LAUNCHD_RUN_MARK_KEY}=${mark ?? '없음'} · ${LAUNCHD_LABEL_KEY}=${label ?? '없음'}) — 남기지 않는다`,
    }
  }
  const rec: PublishRunRecord = {
    v: 1, label,
    startedAt: i.startedAt.toISOString(), finishedAt: i.finishedAt.toISOString(), exitCode: i.exitCode,
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = join(dir, `${LAST_FILE}.${process.pid}.tmp`)
    writeFileSync(tmp, `${JSON.stringify(rec)}\n`, { mode: 0o600 })
    renameSync(tmp, join(dir, LAST_FILE))
    return { written: true }
  } catch (e) {
    return { written: false, reason: `기록을 쓰지 못했다 — ${(e as { code?: string }).code ?? 'UNKNOWN'}` }
  }
}
