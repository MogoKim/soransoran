/**
 * **세션 없이 도는 확인** — 🔴 순수 판정. DB · 시계 · 파일 · 네트워크 0 (2026-12-09 · 창업자 12-08 승인)
 *
 * 왜: 확인이 메인 세션(cron 예약) 안에만 있으면 세션이 죽을 때 확인도 같이 죽는다.
 *     12-07 밤 세션 토큰이 바닥나 사전 점검 · 배포 · 아침 보고가 통째로 빠졌고 아무도 몰랐다.
 *     그래서 세션이 **남기는** 신호의 **없음**을 상시 호스트(`runner-recover` 30분 회차)가 본다(dead man's switch).
 *
 * 🔴 **알림은 창업자가 할 일이 있을 때만 · 조건마다 하루 한 번 · BLOCKED 하나.** 판정 코드는 셋뿐이다.
 *    · W1 세션 점검 놓침 — 저녁 사전 점검(19:43) · 아침 보고(07:47) 신호가 정한 창 안에 없다 → 「세션을 새로 열기」
 *    · W2 배포 놓침     — 새벽(01:15~07:00)인데 전날 22:30 전에 합친 main 끝이 runtime 에 없다(보류 표식 없음)
 *    · W3 발행 멈춤     — 낮(09:00~23:00)에 Persona 글 공개가 3시간 넘게 없다(12-03 402 날 240분 · 다른 날 최대 90분)
 * 🔴 모르는 사실(git 을 못 읽음 · DB 를 못 읽음)은 알림이 아니라 메모다 — 모름을 「다름」으로 읽지 않는다.
 * 🔴 세션 신호 파일 이름은 `beat-<KST 날짜>-pre` · `beat-<KST 날짜>-am`, 배포 보류는 `hold-<배포 밤 KST 날짜>`,
 *    하루 한 번 표식은 `alerted-<날짜>-<코드>` 다. 쓰는 쪽은 `scripts/lib/sessionless-watch-run.mts` 와 메인 cron 첫 줄이다.
 */

const MIN = 60_000
const HOUR = 60 * MIN
const KST_OFFSET_MS = 9 * HOUR

export type WatchCode = 'W1_PRE' | 'W1_AM' | 'W2_DEPLOY' | 'W3_PUBLISH'

/** 시각 창(KST 분) — [시작, 끝) */
export const WATCH_WINDOWS: Readonly<Record<WatchCode, readonly [number, number]>> = {
  W1_PRE: [20 * 60 + 15, 22 * 60 + 30],
  W1_AM: [8 * 60 + 30, 10 * 60],
  W2_DEPLOY: [1 * 60 + 15, 7 * 60],
  W3_PUBLISH: [9 * 60, 23 * 60],
}
/** 세션 점검 예약 시각(KST 분) — 감시가 그보다 늦게 설치됐으면 그 회차는 보지 않는다 */
export const BEAT_SLOT_MINUTE = { pre: 19 * 60 + 43, am: 7 * 60 + 47 } as const
/** 배포 마감 — 이 시각 전에 main 에 들어온 것은 그 밤 배포 대상이다 */
export const DEPLOY_MERGE_CUTOFF_MINUTE = 22 * 60 + 30
/** 발행 멈춤 — 실측 12-01~08 낮 최대 간격 40~90분 · 402 소진 날(12-03) 240분 */
export const PUBLISH_STALL_MS = 3 * HOUR

export type WatchFacts = {
  nowMs: number
  /** 감시가 처음 돈 시각 — 모르면 null(W1 · W2 를 보지 않는다) */
  watchSinceMs: number | null
  /** session-beat 디렉터리 파일 이름들 */
  files: ReadonlySet<string>
  /** W2 창 안에서만 읽는다 — 못 읽었으면 null */
  deploy: { runtimeHead: string; mainHead: string; mainCommittedAtMs: number } | null
  /** W3 창 안에서만 읽는다 — 못 읽었으면 null · 글이 하나도 없으면 null */
  lastPersonaPostAtMs: number | null
}

export type WatchAlert = { code: WatchCode; marker: string; title: string; reason: string; next: string }
export type WatchVerdict = { alerts: WatchAlert[]; notes: string[] }

/** KST 날짜(`YYYY-MM-DD`) · KST 하루 안 분 */
export const kstDayOf = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10)
export const kstMinuteOf = (ms: number): number => { const d = new Date(ms + KST_OFFSET_MS); return d.getUTCHours() * 60 + d.getUTCMinutes() }
/** KST 날짜 + 분 → 절대 시각 */
export const kstAtMs = (day: string, minute: number): number => Date.parse(`${day}T00:00:00+09:00`) + minute * MIN
export const inWindow = (code: WatchCode, nowMs: number): boolean => {
  const m = kstMinuteOf(nowMs); const [a, b] = WATCH_WINDOWS[code]
  return m >= a && m < b
}

export const beatFileOf = (day: string, slot: 'pre' | 'am'): string => `beat-${day}-${slot}`
export const holdFileOf = (nightDay: string): string => `hold-${nightDay}`
export const alertedFileOf = (day: string, code: WatchCode): string => `alerted-${day}-${code}`

export function judgeSessionlessWatch(f: WatchFacts): WatchVerdict {
  const alerts: WatchAlert[] = []
  const notes: string[] = []
  const today = kstDayOf(f.nowMs)
  const once = (day: string, code: WatchCode, a: Omit<WatchAlert, 'code' | 'marker'>): void => {
    const marker = alertedFileOf(day, code)
    if (f.files.has(marker)) { notes.push(`${code} 오늘 이미 알렸다`); return }
    alerts.push({ code, marker, ...a })
  }

  // ── W1 세션 점검 놓침
  for (const [code, slot, label] of [['W1_PRE', 'pre', '저녁 사전 점검(19:43)'], ['W1_AM', 'am', '아침 보고(07:47)']] as const) {
    if (!inWindow(code, f.nowMs)) continue
    const slotAt = kstAtMs(today, BEAT_SLOT_MINUTE[slot])
    if (f.watchSinceMs === null || f.watchSinceMs > slotAt) { notes.push(`${code} 감시 설치 전 회차 — 보지 않는다`); continue }
    if (f.files.has(beatFileOf(today, slot))) { notes.push(`${code} 신호 있음`); continue }
    once(today, code, {
      title: `메인 세션이 ${label}을 하지 않았다`,
      reason: `${today} ${label} 신호가 없다 — 세션이 멈췄을 수 있다${slot === 'pre' ? ' · 오늘 밤 배포(22:44)가 빠질 수 있다' : ''}`,
      next: '메인 세션을 새로 열고 「HANDOFF.md 를 읽고 이어서 진행해라」라고 붙여 넣으세요',
    })
  }

  // ── W2 배포 놓침 — 배포 밤은 어제(KST)
  if (inWindow('W2_DEPLOY', f.nowMs)) {
    const night = kstDayOf(f.nowMs - 24 * HOUR)
    const cutoff = kstAtMs(night, DEPLOY_MERGE_CUTOFF_MINUTE)
    if (f.watchSinceMs === null || f.watchSinceMs > cutoff) notes.push('W2 감시 설치 전 밤 — 보지 않는다')
    else if (f.files.has(holdFileOf(night))) notes.push(`W2 ${night} 밤 배포 보류 표식 — 보지 않는다`)
    else if (f.deploy === null) notes.push('W2 git 을 읽지 못했다 — 모름(알림 아님)')
    else if (f.deploy.mainHead === f.deploy.runtimeHead) notes.push('W2 runtime = main 끝')
    else if (f.deploy.mainCommittedAtMs >= cutoff) notes.push('W2 main 끝이 22:30 뒤에 들어왔다 — 다음 밤 대상')
    else once(night, 'W2_DEPLOY', {
      title: '어젯밤 배포가 되지 않았다',
      reason: `${night} 22:30 전에 합친 main 끝 ${f.deploy.mainHead.slice(0, 8)} 이 runtime(${f.deploy.runtimeHead.slice(0, 8)})에 없다`,
      next: '오늘 낮에 메인 세션을 열어 원인을 보게 하세요(새벽 배포는 하지 않습니다)',
    })
  }

  // ── W3 발행 멈춤
  if (inWindow('W3_PUBLISH', f.nowMs)) {
    if (f.lastPersonaPostAtMs === null) notes.push('W3 마지막 공개 시각을 읽지 못했다 — 모름(알림 아님)')
    else if (f.nowMs - f.lastPersonaPostAtMs <= PUBLISH_STALL_MS) notes.push(`W3 마지막 공개 ${Math.round((f.nowMs - f.lastPersonaPostAtMs) / MIN)}분 전`)
    else once(today, 'W3_PUBLISH', {
      title: '글 발행이 3시간 넘게 멈췄다',
      reason: `마지막 Persona 글 공개 ${Math.round((f.nowMs - f.lastPersonaPostAtMs) / MIN)}분 전`,
      next: 'Gemini 크레딧 · 카페 로그인 알림이 같이 왔으면 그 일을 먼저, 아니면 메인 세션을 열어 원인을 보게 하세요',
    })
  }
  return { alerts, notes }
}
