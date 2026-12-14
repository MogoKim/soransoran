/**
 * 🔴 **무인 운영 루프 launchd 템플릿 셋 — 문자열만 만든다. 등록 0 · 파일 write 0** (2026-09-28)
 *
 *   ① `com.soransoran.stage-controller` 하루 단계 결정(02:50 · 03:10 · 03:30 · 03:45 · 03:48 — 전날 마지막 바퀴(23:50)가 닫히고 새벽 자리 감사 재시도가 끝난 뒤)
 *   ② `com.soransoran.runner-recover`   실패·누락 회차 복구(30분마다 · 기본 dry-run 아님 → `--apply` 로 등록)
 *   ③ `com.soransoran.keep-awake`       `caffeinate -i -s` 로 **유휴·AC 전원 잠자기**를 막는다
 *   ④ `com.soransoran.ops-shadow-observer` 자연 공급 회차가 끝나면 shadow 계획을 한 번 관측해 감사 장부에 적는다
 *      (60초마다 · 권위 0 · 공급 · controller · 발행 · 댓글을 부르지도 기다리지도 않는다 · 2026-11-11 Phase 2)
 *
 * 🔴 **③ 이 막지 못하는 것 — 정직하게 적는다.**
 *    · 노트북 **덮개를 닫으면** 외부 모니터·전원·입력장치가 없는 한 macOS 는 잔다(clamshell).
 *      `caffeinate` 는 이것을 막지 못한다. 막으려면 `sudo pmset -a disablesleep 1` 인데 관리자 권한 ·
 *      시스템 전역 설정이고 배터리 발열 위험이 있다 — 이 템플릿은 그 명령을 **쓰지 않는다**.
 *    · **로그아웃**하면 gui 도메인의 LaunchAgent 전부(발행·공급 포함)가 내려간다. keep-awake 도 같다.
 *    · 배터리만일 때 `-s` 는 효과가 없다(`-i` 만 남는다).
 *    그래서 이것은 **임시 bridge** 다. 상시 실행 주체는 별도 결정이다(보고서 참고).
 */
import { AUDIT_RUNNER_LABEL } from './auto-ready-audit-template'
import { PUBLISH_RUNNER_LABEL, runnerPathValue, type RunnerPlistInput } from './original-post-runner-template'
import { STAGE_DECISION_BASE_MINUTE, cycleLabel } from '../../src/lib/cycle-schedule'
import { COMMENT_RUNNER_LABEL } from './persona-comment-runner-template'
import type { RecoveryPolicy } from '../../src/lib/runner-recovery'
import { OBSERVER_INTERVAL_SEC } from '../../src/lib/ops-shadow-observer'

export const STAGE_CONTROLLER_LABEL = 'com.soransoran.stage-controller'
export const STAGE_CONTROLLER_SCRIPT = 'scripts/stage-controller.mts'
/** 🔴 예약 실행은 `--apply` — 그래도 `STAGE_CONTROLLER_ENABLED=on` 이 아니면 쓰지 않는다 */
export const STAGE_CONTROLLER_ARGS: readonly string[] = ['--apply']
/** 운영상 최종 판정 — 기준(`STAGE_DECISION_BASE_MINUTE`) + 55분. 그 뒤의 공급 busy 는 미루지 않고 안전 HOLD 다 */
const FINAL_DECISION_OFFSET_MINUTES = 55
/**
 * 🔴 controller 가 깨는 분 — 기준에서 센 오프셋. 앞 셋은 공급 lease 를 기다리는 재시도, 넷째가 최종 판정,
 *    다섯째는 같은 결정을 다시 저장하는 fallback 이다(같은 날 결정은 하나 · 있으면 읽기만).
 */
const STAGE_CONTROLLER_OFFSETS: readonly number[] = [0, 20, 40, FINAL_DECISION_OFFSET_MINUTES, FINAL_DECISION_OFFSET_MINUTES + 3]
export const STAGE_CONTROLLER_FINAL_DECISION_MINUTE_KST = STAGE_DECISION_BASE_MINUTE + FINAL_DECISION_OFFSET_MINUTES

export const RUNNER_RECOVER_LABEL = 'com.soransoran.runner-recover'
export const RUNNER_RECOVER_SCRIPT = 'scripts/runner-recover.mts'
export const RUNNER_RECOVER_ARGS: readonly string[] = ['--apply']
/** 🔴 복구 점검 간격(초) — launchd `StartInterval`. 잠에서 깨면 놓친 한 번을 바로 돈다 */
export const RUNNER_RECOVER_INTERVAL_SEC = 1800

/**
 * 🔴 **ops shadow observer** (2026-11-11 Phase 2) — 권위 0. 공급 job(`RUNTIME_JOBS`)이 아니다 —
 *    배포 동안만 잠시 멈추고(`DEPLOY_QUIESCE_JOBS`) 이 설치기가 render · install · snapshot · rollback 을 소유한다.
 *    인자가 없다 — 실행 명령(`--apply` 등)을 받지 않는 관측 전용 진입점이다.
 */
export const OPS_SHADOW_OBSERVER_LABEL = 'com.soransoran.ops-shadow-observer'
export const OPS_SHADOW_OBSERVER_SCRIPT = 'scripts/ops-shadow-observer.mts'
export const OPS_SHADOW_OBSERVER_ARGS: readonly string[] = []

export const KEEP_AWAKE_LABEL = 'com.soransoran.keep-awake'
export const CAFFEINATE_PATH = '/usr/bin/caffeinate'
/** 🔴 `-i` 유휴 잠자기 방지 · `-s` AC 전원에서 시스템 잠자기 방지. 화면(-d)은 끄게 둔다 */
export const CAFFEINATE_ARGS: readonly string[] = ['-i', '-s']

/**
 * 🔴 **controller 는 전날이 닫힌 뒤 돈다** (2026-11-23 · 옛 07:00 은 발행 창 08:00 앞이었다).
 *    공개는 자정에도 이어진다 — 그날 결정 전 회차(공급 · 댓글 · 발행)는 전날 결정이 지킨 단계로 잇는다(`headStartFor`).
 *    다섯 번 깨우는 것은 **재시도**다(같은 날 결정은 하나 · 이미 있으면 읽기만). 마지막은 최종 판정의 일시 저장 장애만 받는 fallback 이다.
 */
export function stageControllerSlots(): { hour: number; minute: number }[] {
  return STAGE_CONTROLLER_OFFSETS.map((after) => {
    const m = STAGE_DECISION_BASE_MINUTE + after
    return { hour: Math.floor(m / 60), minute: m % 60 }
  })
}

export type StageControllerLeaseDisposition = 'proceed' | 'defer' | 'safe-hold'

/** 공급 lease가 마지막 예약까지 이어지면 부분 재고 대신 지속 단계 HOLD를 선택한다. */
export function stageControllerLeaseDisposition(
  lease: 'free' | 'busy' | 'unknown', now: Date,
): StageControllerLeaseDisposition {
  if (lease === 'free') return 'proceed'
  const kstMinute = ((now.getUTCHours() + 9) % 24) * 60 + now.getUTCMinutes()
  return kstMinute >= STAGE_CONTROLLER_FINAL_DECISION_MINUTE_KST ? 'safe-hold' : 'defer'
}

const header = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>`

function tsxArgs(input: RunnerPlistInput, script: string, args: readonly string[]): string {
  return [
    `        <string>${input.npxPath}</string>`,
    '        <string>tsx</string>',
    `        <string>${input.runtimeRoot}/${script}</string>`,
    ...args.map((a) => `        <string>${a}</string>`),
  ].join('\n')
}

export function renderStageControllerPlist(input: RunnerPlistInput): string {
  const slots = stageControllerSlots().map((s) =>
    `        <dict><key>Hour</key><integer>${s.hour}</integer>`
    + `<key>Minute</key><integer>${s.minute}</integer></dict>`).join('\n')
  return `${header}
    <key>Label</key><string>${STAGE_CONTROLLER_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${tsxArgs(input, STAGE_CONTROLLER_SCRIPT, STAGE_CONTROLLER_ARGS)}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key><string>${runnerPathValue(input.nodeBinDir)}</string>
    </dict>
    <key>WorkingDirectory</key><string>${input.runtimeRoot}</string>
    <key>StartCalendarInterval</key>
    <array>
${slots}
    </array>
    <key>StandardOutPath</key><string>${input.logDir}/stage-controller.log</string>
    <key>StandardErrorPath</key><string>${input.logDir}/stage-controller-error.log</string>
    <key>RunAtLoad</key><false/>
</dict>
</plist>
`
}

export function renderRunnerRecoverPlist(input: RunnerPlistInput): string {
  return `${header}
    <key>Label</key><string>${RUNNER_RECOVER_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${tsxArgs(input, RUNNER_RECOVER_SCRIPT, RUNNER_RECOVER_ARGS)}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key><string>${runnerPathValue(input.nodeBinDir)}</string>
    </dict>
    <key>WorkingDirectory</key><string>${input.runtimeRoot}</string>
    <key>StartInterval</key><integer>${RUNNER_RECOVER_INTERVAL_SEC}</integer>
    <key>StandardOutPath</key><string>${input.logDir}/runner-recover.log</string>
    <key>StandardErrorPath</key><string>${input.logDir}/runner-recover-error.log</string>
    <key>RunAtLoad</key><false/>
</dict>
</plist>
`
}

/**
 * 🔴 **ops shadow observer** — `StartInterval` 60초 · `RunAtLoad` 없음. 디렉터리 감시(WatchPaths)를 쓰지 않는다 —
 *    공급 회차 기록은 한 회차에 여러 번 원자 교체되므로 감시는 같은 회차로 여러 번 깨운다. 무엇을 볼지는 observer 가 정한다.
 */
export function renderOpsShadowObserverPlist(input: RunnerPlistInput): string {
  return `${header}
    <key>Label</key><string>${OPS_SHADOW_OBSERVER_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${tsxArgs(input, OPS_SHADOW_OBSERVER_SCRIPT, OPS_SHADOW_OBSERVER_ARGS)}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key><string>${runnerPathValue(input.nodeBinDir)}</string>
    </dict>
    <key>WorkingDirectory</key><string>${input.runtimeRoot}</string>
    <key>StartInterval</key><integer>${OBSERVER_INTERVAL_SEC}</integer>
    <key>StandardOutPath</key><string>${input.logDir}/ops-shadow-observer.log</string>
    <key>StandardErrorPath</key><string>${input.logDir}/ops-shadow-observer-error.log</string>
    <key>RunAtLoad</key><false/>
</dict>
</plist>
`
}

/**
 * 🔴 **keep-awake — node 도 저장소도 쓰지 않는다.** 시스템 `caffeinate` 하나다.
 *    `KeepAlive` 로 죽으면 launchd 가 다시 띄운다. `RunAtLoad` 로 로그인 즉시 잡는다.
 *    🔴 sudo · pmset 쓰기 없음. 끄는 법 = `launchctl bootout gui/<uid>/com.soransoran.keep-awake`.
 */
export function renderKeepAwakePlist(input: { logDir: string }): string {
  const args = [CAFFEINATE_PATH, ...CAFFEINATE_ARGS].map((a) => `        <string>${a}</string>`).join('\n')
  return `${header}
    <key>Label</key><string>${KEEP_AWAKE_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${args}
    </array>
    <key>KeepAlive</key><true/>
    <key>RunAtLoad</key><true/>
    <key>ProcessType</key><string>Background</string>
    <key>StandardOutPath</key><string>${input.logDir}/keep-awake.log</string>
    <key>StandardErrorPath</key><string>${input.logDir}/keep-awake-error.log</string>
</dict>
</plist>
`
}

/**
 * 🔴 **복구 대상 — 같은 회차를 한 번 더 돌려도 안전한 job 만.**
 *    · 댓글 러너 (2026-10-11 Batch A4): 공통 진입점 하나 · 같은 lease(자동 회수 없음) · 같은 하루 장부 ·
 *      PENDING 먼저 내기 · 글당 1건 · 조건부 UPDATE — 같은 회차가 다시 돌아도 커밋된 댓글을 다시 만들지 않는다.
 *      🔴 판정 정책은 `slot`(지난 예약 슬롯 누락 · 슬롯 창마다 최대 1회) — `RECOVERY_POLICY_OF`
 *    · 발행: 트랜잭션이 `도래 슬롯 − 오늘 발행 수` 로 정한다(중복 0 · heartbeat 틱 잠금)
 *    · 공급 처리: 회차 잠금 · 적재 멱등
 *    · 감사: 전용 잠금 · 같은 글 두 번 고르지 않음(기본키)
 *    · 단계 controller: 하루 결정은 하나 · 있으면 읽기만
 *    🔴 **수집 job 은 넣지 않는다** — 외부 source 요청 간격·일 상한은 영구 안전장치다.
 *       밀린 수집을 한꺼번에 당기면 그 간격을 깬다.
 */
export const RECOVERABLE_LABELS: readonly string[] = [
  PUBLISH_RUNNER_LABEL,
  'com.soransoran.supply-process',
  AUDIT_RUNNER_LABEL,
  STAGE_CONTROLLER_LABEL,
  COMMENT_RUNNER_LABEL,
]

/** 🔴 label → 복구 판정 정책. 없으면 `stale`(기존 판정 그대로) */
export const RECOVERY_POLICY_OF: Readonly<Record<string, RecoveryPolicy>> = {
  [COMMENT_RUNNER_LABEL]: 'slot',
}

/** 설치 절차 — 공식 설치기 한 명령으로 적용하고 같은 설치기로 되돌린다. */
export const OPS_LOOP_INSTALL_STEPS: readonly string[] = [
  '① runtime 을 이 PR 이 들어간 main SHA 로 배포한다 (npm run runtime:deploy — controller plist 는 아직 갱신되지 않는다)',
  `② 필수 계획: npm run ops:loop-install (stage-controller ${stageControllerSlots().map((s) => cycleLabel(s.hour * 60 + s.minute)).join('·')} 다섯 슬롯 대조)`,
  '③ 필수 적용: npm run ops:loop-install -- --apply (runtime deploy 만 하고 끝내지 않는다)',
  '④ 단계 ON: npm run stage:switch -- --on --apply 뒤 npm run stage:controller -- --apply',
  '⑤ 되돌리기: npm run stage:switch -- --off --apply 뒤 npm run ops:loop-install -- --rollback=<백업 경로>',
]
