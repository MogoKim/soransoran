#!/usr/bin/env tsx
/**
 * 예약 실행 격리 검사 — 🔴 **read-only. DB 0 · 네트워크 0 · launchctl 변경 0**
 *
 * 🔴 두 층을 함께 본다.
 *    ① **행동 fixture** — 판정 규칙이 실제로 잡는지 (CI 어디서나 돈다)
 *    ② **실제 관측** — 이 기계의 launchd·worktree 가 계약대로인지
 *       (runtime 이 없는 기계에서는 관측을 건너뛰고 fixture 만 본다)
 *
 * 🔴 관측을 건너뛰는 것과 통과시키는 것은 다르다 — 건너뛰면 화면에 그렇게 적는다.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync,
  readdirSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { statSync } from 'node:fs'

import {
  JOB_ENV_REQUIREMENTS, judgeJobEnv, partitionJobsByEnv,
  RUNTIME_JOBS, RETIRED_JOBS,
  judgeCanonicalMode, judgeJobPath, judgeJobState, judgeLoadedConfig, judgeLoadedJobs,
  judgeRuntimeClean, judgeRuntimeSetup, judgeRuntimeSha, judgeRetiredPlists, judgeDisabledPlists,
  parseLaunchctlPrint, type JobState,
  judgeOptionalRuntimeJob, parseLaunchctlPlistPath, OPS_LOOP_TEMPLATE_DEFER_LABELS,
} from '../src/lib/runtime-isolation'
import {
  judgeCheckpointFreshness, judgePromotionFreshness, judgeSlotEvidence, parseSuccessRuns, runIdToMs,
} from '../src/lib/runtime-evidence'
import {
  judgeDeploy, judgeDeployLock, judgeLockRelease, manifestBytesOf, parsePersonaAssetIdentityOutput, runDeploy,
  type DeployEffects,
} from '../src/lib/runtime-deploy'
/** 🔴 배포기가 manifest 를 읽고 쓰는 **실제 함수** — fixture 도 이것을 부른다 */
import { readManifestFile, writeManifestFile } from './lib/runtime-manifest-file.mjs'
import { runtimePersonaAssetIdentityOf } from '../src/lib/persona-reference-digest'
/** 🔴 보관소 이름의 정본 — 배포기와 **같은 상수**를 쓴다. 문자열을 다시 적지 않는다 */
import { programArguments, rollbackDirOf, sameArgs } from './lib/launchd-install.mjs'
/** 🔴 발행 러너 label 의 정본 — 여기에 문자열을 다시 적지 않는다 */
import { COLLECT_JOB_LABEL } from '../src/lib/collect-sources'
import { PUBLISH_RUNNER_LABEL } from './lib/original-post-runner-template'
/** 🔴 감사 러너 label · 렌더 입력 형식의 정본 */
import { AUDIT_RUNNER_LABEL } from './lib/auto-ready-audit-template'
import { COMMENT_RUNNER_LABEL } from './lib/persona-comment-runner-template'
/** 🔴 배포 틈에서 따라잡는 job 목록의 정본 — 템플릿 label 과 대조한다 */
import { CATCHUP_TICK_LABELS } from '../src/lib/night-deploy'
import { OPS_SHADOW_OBSERVER_LABEL, RUNNER_RECOVER_LABEL, STAGE_CONTROLLER_LABEL } from './lib/ops-loop-templates'
/** 🔴 배포기가 잠시 멈출 job 목록의 정본 — 배포기와 **같은 상수** */
import { DEPLOY_QUIESCE_JOBS, DEPLOY_QUIESCE_READER_JOBS, DEPLOY_QUIESCE_WRITER_JOBS } from './lib/runtime-quiesce-jobs'
import { readRuntimeEnv } from './lib/runtime-env.mjs'
/** 🔴 단일 실행 authority — 활성 호출 그래프 판정(⑦) */
import {
  judgeAuthority, readAuthorityInputs, describeReach, entryKindOf, type AuthorityInputs, type ViolationCode,
} from './lib/stage-authority-graph'
import { renderedLaunchd } from './lib/stage-authority-repo'
import { resolveScale, releaseStageCeiling, boundedReleaseStage } from '../src/lib/scale-runtime'
import { consumerEnvOf } from '../src/lib/stage-controller'

/** 🔴 예약 실행 전용 worktree — 개발 작업트리와 **다른 곳**이다 */
export const RUNTIME_ROOT = join(homedir(), 'Documents', 'soransoran-runtime')
/** 🔴 코드가 아닌 것(비밀·상태)의 정본. 어느 worktree 에도 속하지 않는다 */
export const CANON_DIR = join(homedir(), 'Library', 'Application Support', 'soransoran')
export const PINNED_SHA_FILE = join(CANON_DIR, 'runtime-pinned-sha')
const AGENT_DIR = join(homedir(), 'Library', 'LaunchAgents')

/**
 * 🔴 **관측을 건너뛴 것을 "통과" 로 쓰지 않기 위한 스위치.**
 *
 *    CI 에는 runtime worktree 가 없다. 거기서는 규칙(fixture)만 시험하는 것이 맞다.
 *    그런데 **운영 판정**(Wave C 준비도)이 같은 exit code 를 믿으면,
 *    runtime 이 아예 없는 기계에서도 "격리 성립" 이 되어 버린다 — fail-open 이다.
 *    그래서 운영 경로는 `--require-runtime` 을 붙여 **관측 없으면 실패**하게 한다.
 */
const REQUIRE_RUNTIME = process.argv.includes('--require-runtime')

/**
 * 🔴 **runtime:deploy 전환 전용 유예 스위치** (2026-10-29 · D20 rollout 순서).
 *
 *    배포기는 잠시 멈춘 ops-loop 소유 job(runner-recover·stage-controller·observer·댓글 러너·감사 러너)을 **옛 설치본 그대로** 되올린다.
 *    strict 검사는 그 옛 원문 ≠ 새 템플릿으로 막혀, 새 원문을 설치할 ops-loop-install 까지 가지 못했다.
 *    이 스위치는 그 둘의 **설치본 원문 불일치 하나만** pending 으로 돌린다 — 나머지는 전부 strict 그대로다.
 *    🔴 `--require-runtime` 없이는 쓸 수 없다(exit 2) — 관측 없는 유예는 통과를 꾸며 낸다.
 */
export function judgeIsolationArgs(argv: readonly string[]): {
  requireRuntime: boolean; deferOpsLoopTemplates: boolean; error: string | null
} {
  const requireRuntime = argv.includes('--require-runtime')
  const deferOpsLoopTemplates = argv.includes('--defer-ops-loop-templates')
  const error = deferOpsLoopTemplates && !requireRuntime
    ? '--defer-ops-loop-templates 는 --require-runtime 과 함께만 쓴다 — runtime:deploy 전환 전용'
    : null
  return { requireRuntime, deferOpsLoopTemplates, error }
}
const ISOLATION_ARGS = judgeIsolationArgs(process.argv.slice(2))
if (ISOLATION_ARGS.error !== null) {
  console.error(`🔴 ${ISOLATION_ARGS.error}`)
  process.exit(2)
}
const DEFER_OPS_LOOP_TEMPLATES = ISOLATION_ARGS.deferOpsLoopTemplates
/** 🔴 유예한 것 — 끝에서 "배포 미완료" 로 따로 보고한다. 통과 수에 섞지 않는다 */
const opsLoopPending: string[] = []

let pass = 0
let failN = 0
const check = (n: string, ok: boolean): void => {
  if (ok) { pass += 1 } else { failN += 1; console.log(`  🔴 FAIL  ${n}`) }
}

console.log('\n══ 예약 실행 격리 검사 (read-only) ══\n')

// ─────────────────────────────────────────────────────────
// ① 행동 fixture — 규칙이 실제로 잡는가
// ─────────────────────────────────────────────────────────
console.log('① 판정 규칙 (행동)')
const RT = '/Users/x/Documents/soransoran-runtime'
const DEV = '/Users/x/Documents/soransoran-m0'

{
  const good = judgeJobPath({
    label: 'j', programPath: `${RT}/scripts/a.mts`, workingDirectory: RT,
    runtimeRoot: RT, devRoots: [DEV],
  })
  check('🟢 runtime 경로를 실행하면 통과한다', good.ok)

  const dev = judgeJobPath({
    label: 'j', programPath: `${DEV}/scripts/a.mts`, workingDirectory: DEV,
    runtimeRoot: RT, devRoots: [DEV],
  })
  check('🔴 개발 작업트리를 실행하면 FAIL 한다', !dev.ok)
  check('🔴 그 이유를 개발 작업트리라고 말한다',
    dev.problems.some((p) => p.includes('개발 작업트리를 실행한다')))

  // 🔴 접두 일치만 보면 `-dev` 같은 이웃 경로가 통과한다
  const neighbour = judgeJobPath({
    label: 'j', programPath: `${RT}-dev/scripts/a.mts`, workingDirectory: `${RT}-dev`,
    runtimeRoot: RT, devRoots: [DEV],
  })
  check('🔴 이름이 비슷한 이웃 경로를 runtime 으로 착각하지 않는다', !neighbour.ok)

  const noWd = judgeJobPath({
    label: 'j', programPath: `${RT}/scripts/a.mts`, workingDirectory: null,
    runtimeRoot: RT, devRoots: [DEV],
  })
  check('🔴 WorkingDirectory 가 없으면 FAIL — env·데이터를 못 찾는다', !noWd.ok)

  const wdDev = judgeJobPath({
    label: 'j', programPath: `${RT}/scripts/a.mts`, workingDirectory: DEV,
    runtimeRoot: RT, devRoots: [DEV],
  })
  check('🔴 스크립트는 runtime 인데 WorkingDirectory 가 개발이면 FAIL', !wdDev.ok)
}

{
  const pinned = 'a'.repeat(40)
  const ok = judgeRuntimeSha({ head: pinned, pinned, detached: true, ancestorOfMain: true })
  check('🟢 detached · 고정 SHA 일치 · main 계보면 통과', ok.ok)
  check('🔴 브랜치를 물고 있으면 FAIL — 브랜치가 움직이면 실행 코드가 바뀐다',
    !judgeRuntimeSha({ head: pinned, pinned, detached: false, ancestorOfMain: true }).ok)
  check('🔴 고정 SHA 와 다르면 FAIL',
    !judgeRuntimeSha({ head: 'b'.repeat(40), pinned, detached: true, ancestorOfMain: true }).ok)
  const notMain = judgeRuntimeSha({ head: pinned, pinned, detached: true, ancestorOfMain: false })
  check('🔴 main 계보가 아니면 FAIL — feature branch 커밋을 고정해도 잡힌다', !notMain.ok)
  check('🔴 그 이유를 feature branch 라고 말한다',
    notMain.problems.some((p) => p.includes('feature branch')))
  check('🔴 계보를 확인하지 못하면 통과시키지 않는다 (fail-closed)',
    !judgeRuntimeSha({ head: pinned, pinned, detached: true, ancestorOfMain: null }).ok)
  check('🔴 고정 기록이 없으면 FAIL',
    !judgeRuntimeSha({ head: pinned, pinned: null, detached: true, ancestorOfMain: true }).ok)
}

{
  check(`🟢 예약 job ${RUNTIME_JOBS.length}개만 loaded 면 통과`, judgeLoadedJobs({ loaded: [...RUNTIME_JOBS] }).ok)
  const retired = judgeLoadedJobs({ loaded: [...RUNTIME_JOBS, RETIRED_JOBS[0]!] })
  check('🔴 옛 1회판이 같이 loaded 면 FAIL', !retired.ok)
  check('🔴 그 이유를 "두 배로 두드린다" 로 말한다',
    retired.problems.some((p) => p.includes('두 배로')))
  check('🔴 같은 job 이 중복 loaded 면 FAIL',
    !judgeLoadedJobs({ loaded: [...RUNTIME_JOBS, RUNTIME_JOBS[0]!] }).ok)
  check('🔴 예약 job 이 빠지면 FAIL',
    !judgeLoadedJobs({ loaded: RUNTIME_JOBS.slice(1) }).ok)
}

{
  const full = {
    hasNodeModules: true, hasPrismaClient: true, hasEnvLocal: true, envIsLink: true,
    hasDataDir: true, dataIsLink: true, dataSharedWithDev: true,
  }
  check('🟢 전부 갖추면 통과', judgeRuntimeSetup(full).ok)
  check('🔴 node_modules 가 없으면 FAIL', !judgeRuntimeSetup({ ...full, hasNodeModules: false }).ok)
  check('🔴 Prisma client 가 없으면 FAIL', !judgeRuntimeSetup({ ...full, hasPrismaClient: false }).ok)
  check('🔴 .env.local 이 없으면 FAIL', !judgeRuntimeSetup({ ...full, hasEnvLocal: false }).ok)
  const copied = judgeRuntimeSetup({ ...full, envIsLink: false })
  check('🔴 env 를 평문으로 복제하면 FAIL', !copied.ok)
  check('🔴 그 이유를 "두 곳에 두지 않는다" 로 말한다',
    copied.problems.some((p) => p.includes('두 곳에 두지 않는다')))
  const split = judgeRuntimeSetup({ ...full, dataSharedWithDev: false })
  check('🔴 데이터 원장이 갈라지면 FAIL', !split.ok)
  check('🔴 그 이유를 "예산이 둘로 갈라져" 로 말한다',
    split.problems.some((p) => p.includes('예산이 둘로 갈라져')))
}

{
  // 🔴 **설치 plist 는 runtime 인데 실제 loaded 는 개발 경로** (P0-4)
  const devLoaded = parseLaunchctlPrint(`	path = /x.plist
	state = not running
	program = /usr/bin/npx
	arguments = {
		/usr/bin/npx
		tsx
		${DEV}/scripts/supply-process.mts
		--live
	}
	working directory = ${DEV}
`)
  check('🔴 launchctl 원문에서 실제 경로를 뽑는다', devLoaded.readable && devLoaded.programPath === `${DEV}/scripts/supply-process.mts`)
  check('🔴 파일은 runtime 인데 loaded 가 개발 경로면 FAIL',
    !judgeLoadedConfig({ label: 'j', loaded: devLoaded, runtimeRoot: RT, devRoots: [DEV] }).ok)
  const rtLoaded = parseLaunchctlPrint(`	arguments = {\n\t\ttsx\n\t\t${RT}/scripts/a.mts\n\t}\nworking directory = ${RT}\n`)
  check('🟢 loaded 도 runtime 이면 통과',
    judgeLoadedConfig({ label: 'j', loaded: rtLoaded, runtimeRoot: RT, devRoots: [DEV] }).ok)
  const unread = judgeLoadedConfig({ label: 'j', loaded: parseLaunchctlPrint(null), runtimeRoot: RT, devRoots: [DEV] })
  check('🔴 launchctl 관측 실패는 통과가 아니다 (fail-closed)', !unread.ok)
  check('🔴 그때 이유를 "실제 설정을 읽지 못했다" 로 말한다 — 경로 문제와 구분한다',
    unread.problems.some((x) => x.includes('실제 설정을 읽지 못했다')))

  // 🔴 runtime 손댐 (P1-1)
  check('🟢 추적 변경이 없으면 통과', judgeRuntimeClean({ porcelain: '' }).ok)
  const dirty = judgeRuntimeClean({ porcelain: ' M scripts/supply-process.mts' })
  check('🔴 runtime 의 추적 파일이 바뀌면 FAIL', !dirty.ok)
  check('🔴 그 이유를 "손대졌다" 로 말한다', dirty.problems.some((x) => x.includes('손대졌다')))
  check('🔴 git 상태를 못 읽으면 FAIL (fail-closed)', !judgeRuntimeClean({ porcelain: null }).ok)

  // 🔴 정본 권한 (P1-3)
  const ok600 = judgeCanonicalMode({ label: 'env', actual: { exists: true, mode: 0o600, uid: 501 }, maxMode: 0o600, currentUid: 501 })
  check('🟢 600 · 소유자 일치면 통과', ok600.ok)
  check('🔴 644 면 FAIL — 같은 기계의 다른 계정이 읽는다',
    !judgeCanonicalMode({ label: 'env', actual: { exists: true, mode: 0o644, uid: 501 }, maxMode: 0o600, currentUid: 501 }).ok)
  check('🔴 755 디렉터리면 FAIL',
    !judgeCanonicalMode({ label: 'dir', actual: { exists: true, mode: 0o755, uid: 501 }, maxMode: 0o700, currentUid: 501 }).ok)
  // 🔴 maxMode 로는 안 잡히는 자리 — 소유자 권한은 0 인데 group 만 열린 경우
  check('🔴 group 에만 권한이 열려도 FAIL (maxMode 비교로는 못 잡는다)',
    !judgeCanonicalMode({ label: 'env', actual: { exists: true, mode: 0o060, uid: 501 }, maxMode: 0o600, currentUid: 501 }).ok)
  check('🔴 소유자가 다르면 FAIL',
    !judgeCanonicalMode({ label: 'env', actual: { exists: true, mode: 0o600, uid: 999 }, maxMode: 0o600, currentUid: 501 }).ok)
  check('🔴 정본이 없으면 FAIL',
    !judgeCanonicalMode({ label: 'env', actual: { exists: false, mode: 0, uid: 0 }, maxMode: 0o600, currentUid: 501 }).ok)

  // 🔴 격리 ≠ 최신
  const behind = judgePromotionFreshness({ runtimeSha: 'a'.repeat(40), originMainSha: 'b'.repeat(40), lag: 3 })
  check('🔴 뒤처진 것은 승격 불가지만 **격리 실패가 아니다**', !behind.fresh && behind.detail.includes('격리는 성립'))
  check('🟢 origin/main 과 같으면 승격 가능',
    judgePromotionFreshness({ runtimeSha: 'a'.repeat(40), originMainSha: 'a'.repeat(40), lag: 0 }).fresh)
  check('🔴 SHA 를 못 읽으면 승격 불가 (fail-closed)',
    !judgePromotionFreshness({ runtimeSha: null, originMainSha: 'a'.repeat(40), lag: null }).fresh)
}

{
  // ── 🔴 Naver 슬롯 증거 (P0-1 · P0-2) ──
  const SLOTS = [{ hour: 4, minute: 20 }, { hour: 10, minute: 20 }, { hour: 16, minute: 20 }, { hour: 22, minute: 20 }]
  const line = (id: string): string => `  → ./x/navercafe-thin-a-${id}.thin-detail.jsonl (2건 · run ${id})\n`
  const since = runIdToMs('20260909-133000')!
  const now2 = runIdToMs('20260910-110000')!
  const ev = (body: string, at = now2): ReturnType<typeof judgeSlotEvidence> =>
    judgeSlotEvidence({ runs: parseSuccessRuns(body), slots: SLOTS, since, now: at })

  // A. 전환 이전 10회 + 이후 0회
  const past = Array.from({ length: 10 }, (_, i) => line(`2026090${(i % 8) + 1}-092004`)).join('')
  check('🔴 [A] 전환 이전 회차는 세지 않는다 (옛 방식은 10 이었다)', ev(past).succeeded === 0)
  // B. 같은 runId 4줄
  check('🔴 [B] 같은 runId 는 한 회차다', ev(line('20260909-162004').repeat(4)).succeeded === 1)
  check('🔴 [B] 파서가 중복을 **한 건으로** 돌려준다 (슬롯 매칭에 기대지 않는다)',
    parseSuccessRuns(line('20260909-162004').repeat(4)).length === 1)
  // C. 자정을 가로지른 4회
  const across = ['20260909-162004', '20260909-222005', '20260910-042003', '20260910-102004'].map(line).join('')
  check('🔴 [C] 자정을 넘겨도 최근 4슬롯 증거가 유지된다', ev(across).succeeded === 4)
  // D. 하나 누락
  const missing = ['20260909-162004', '20260910-042003', '20260910-102004'].map(line).join('')
  check('🔴 [D] 슬롯 하나가 비면 3/4', ev(missing).succeeded === 3)
  // E. 실패·중단 출력
  check('🔴 [E] 시작 줄·중단 출력은 성공이 아니다',
    ev('  🔴 실제 수집 · run 20260909-162004\n  🔴 중단: 세션 만료\n').succeeded === 0)
  check('🔴 아직 4슬롯이 지나지 않았으면 판정할 수 없다고 말한다',
    ev(across, runIdToMs('20260909-170000')!).detail.includes('지나야 판정할 수 있다'))
  check('🔴 배포 기록이 없으면 아무 회차도 인정하지 않는다',
    judgeSlotEvidence({ runs: parseSuccessRuns(across), slots: SLOTS, since: Number.MAX_SAFE_INTEGER, now: now2 }).succeeded === 0)
  /**
   * 🔴 **전환 직전 회차가 슬롯에 가까우면** 시각만으로는 구분되지 않는다 —
   *    `since` 필터가 실제로 일을 해야 잡힌다.
   */
  const justBefore = judgeSlotEvidence({
    // 🔴 22:20 슬롯 **10분 전**에 돈 회차 — 전환은 그 5분 뒤였다.
    //    `since` 필터가 없으면 이 회차가 22:20 슬롯을 채워 버린다
    runs: parseSuccessRuns(line('20260909-221000')),
    slots: SLOTS, since: runIdToMs('20260909-221500')!, now: runIdToMs('20260909-230000')!, expected: 1,
  })
  check('🔴 전환 **직전**(슬롯 바로 앞) 회차도 세지 않는다', justBefore.succeeded === 0)
  /**
   * 🔴 한 회차가 **여러 슬롯을 채우지 못한다** — 슬롯이 가까울 때만 드러난다
   */
  const closeSlots = [{ hour: 16, minute: 0 }, { hour: 16, minute: 30 }]
  const one = judgeSlotEvidence({
    runs: parseSuccessRuns(line('20260909-161500')),
    slots: closeSlots, since, now: now2, expected: 2,
  })
  check('🔴 한 회차는 슬롯 하나에만 붙는다 (가까운 슬롯 2개 · 회차 1개 → 1/2)', one.succeeded === 1)

  /**
   * 🔴 **창은 한 방향이다 — 슬롯 이후 tolerance 안.**
   *
   *    옛 판은 `Math.abs(run - slot) <= 90분` 이었다. 그래서 **13:20 에 손으로 돌린 회차가
   *    14:50 예약 슬롯을 채웠다.** 예약이 돌았다는 증거를 손으로 만든 증거가 대신할 수 없다 —
   *    슬롯보다 먼저 끝난 회차는 그 슬롯이 돌았는지에 대해 아무것도 말해 주지 않는다.
   */
  const wgang = [{ hour: 14, minute: 50 }]
  const at = (id: string, sl: readonly { hour: number; minute: number }[], nowId: string): number =>
    judgeSlotEvidence({
      runs: parseSuccessRuns(line(id)), slots: sl,
      since: runIdToMs('20260909-000000')!, now: runIdToMs(nowId)!, expected: 1,
    }).succeeded
  check('🔴 13:20 수동 회차는 14:50 슬롯을 채우지 못한다 (옛 판은 1/1 이었다)',
    at('20260909-132000', wgang, '20260909-180000') === 0)
  check('🟢 슬롯 정각 회차는 그 슬롯의 것이다', at('20260909-145000', wgang, '20260909-180000') === 1)
  check('🟢 슬롯 뒤 89분 지연도 그 슬롯의 것이다', at('20260909-161900', wgang, '20260909-180000') === 1)
  check('🔴 슬롯 뒤 91분이면 그 슬롯의 것이 아니다', at('20260909-162100', wgang, '20260909-180000') === 0)
  check('🔴 슬롯 1분 전 회차도 채우지 못한다', at('20260909-144900', wgang, '20260909-180000') === 0)

  /** 🔴 로그의 runId 는 그냥 글자다 — 앞당겨 적힌 **미래 회차**를 증거로 쓰지 않는다 */
  check('🔴 now 이후의 미래 회차는 세지 않는다',
    at('20260910-145000', wgang, '20260909-180000') === 0)
  /** 🔴 없는 날짜는 굴러가서 **다음 날 슬롯**을 채운다 — 되읽기 대조로 막는다 */
  check('🔴 9월 31일 같은 없는 날짜 runId 는 회차로 읽지 않는다',
    runIdToMs('20260931-145000') === null && parseSuccessRuns(line('20260931-145000')).length === 0)
  check('🔴 2월 30일 · 25시도 마찬가지다',
    runIdToMs('20260230-120000') === null && runIdToMs('20260909-250000') === null)

  // ── 🔴 checkpoint 신선도 (P0-3) ──
  //
  //    🔴 시각은 **로컬 시각 문자열**로 적는다 (Z 없이). 슬롯 대조가 로컬 시각이라
  //       UTC 로 적으면 기계 시간대에 따라 판정이 달라진다.
  const dep = Date.parse('2026-09-09T04:22:00.000Z')
  const NOWMS = Date.parse('2026-09-10T01:00:00.000Z')
  const SHA_RT = 'a'.repeat(40)
  /** 공급 회차의 예약 슬롯 — 21:10 */
  const SUP = [{ hour: 21, minute: 10 }]
  const cpAt = (startedAt: string, completedAt: string | null, over: Record<string, unknown> = {}): {
    status: string | null; startedAt: string | null; completedAt: string | null; runtimeSha?: string | null
  } => ({ status: 'done', startedAt, completedAt, runtimeSha: SHA_RT, ...over })
  const judgeCp = (cp: Parameters<typeof judgeCheckpointFreshness>[0]['cp'], over: Record<string, unknown> = {}): { ok: boolean; reason: string } =>
    judgeCheckpointFreshness({ cp, deployedAt: dep, runtimeSha: SHA_RT, now: NOWMS, slots: SUP, ...over })

  const cpOk = judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00'))
  check('🟢 전환 이후 · SHA 일치 · 21:10 슬롯 회차면 통과', cpOk.ok)

  /**
   * 🔴 **runtimeSha 가 없으면 막는다.**
   *
   *    옛 판은 "전환 이전 회차엔 없을 수 있다" 며 없는 것을 통과시켰다. 그런데
   *    전환 이전 회차는 `deployedAt` 에서 이미 걸러진다 — 그 허용은 구멍일 뿐이었다.
   *    실제로 이 입력은 옛 판에서 ok=true 가 나왔다.
   */
  const cpNoSha = judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00', { runtimeSha: undefined }))
  check('🔴 checkpoint 에 runtimeSha 가 없으면 막는다', !cpNoSha.ok && cpNoSha.reason.includes('runtimeSha'))
  check('🔴 빈 문자열 runtimeSha 도 없는 것으로 본다',
    !judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00', { runtimeSha: '' })).ok)
  check('🔴 다른 runtime SHA 에서 돈 회차는 막는다',
    !judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00', { runtimeSha: 'b'.repeat(40) })).ok)
  check('🔴 지금 runtime SHA 를 모르면 막는다 (fail-closed)',
    !judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00'), { runtimeSha: null }).ok)

  const cpOld = judgeCp(cpAt('2026-09-08T21:12:00', '2026-09-08T21:20:00'))
  check('🔴 전환 이전 done 은 증거가 아니다', !cpOld.ok && cpOld.reason.includes('이전'))
  check('🔴 running 은 막는다', !judgeCp(cpAt('2026-09-09T21:12:00', null, { status: 'running' })).ok)
  check('🔴 failed 는 막는다', !judgeCp(cpAt('2026-09-09T21:12:00', null, { status: 'failed' })).ok)
  const noStart = judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00', { startedAt: null }))
  check('🔴 startedAt 이 없으면 막는다 (fail-closed)', !noStart.ok && noStart.reason.includes('startedAt'))
  const noEnd = judgeCp(cpAt('2026-09-09T21:12:00', null))
  check('🔴 done 인데 completedAt 이 없으면 막는다', !noEnd.ok && noEnd.reason.includes('completedAt'))
  check('🔴 시각이 손상되면 막는다', !judgeCp(cpAt('not-a-date', '2026-09-09T21:20:00')).ok)
  const rev = judgeCp(cpAt('2026-09-09T21:20:00', '2026-09-09T21:12:00'))
  check('🔴 completedAt 이 startedAt 보다 이르면 막는다 (손상)', !rev.ok && rev.reason.includes('이르다'))
  const future = judgeCp(cpAt('2026-09-11T21:12:00', '2026-09-11T21:20:00'))
  check('🔴 미래 시각 회차는 막는다', !future.ok)
  check('🔴 배포 기록이 없으면 막는다', !judgeCp(cpAt('2026-09-09T21:12:00', '2026-09-09T21:20:00'), { deployedAt: null }).ok)

  /**
   * 🔴 **손으로 돌린 회차는 정기 회차 증거가 아니다.**
   *    20:00 에 사람이 돌려 done 이 되어도 21:10 예약이 돌았다는 말은 아니다.
   *    🔴 **슬롯보다 먼저** 끝난 회차라 방향을 열어 두면 이게 통과한다.
   */
  const manual = judgeCp(cpAt('2026-09-09T20:00:00', '2026-09-09T20:10:00'))
  check('🔴 슬롯 직전 20:00 수동 회차는 21:10 슬롯 증거가 아니다', !manual.ok && manual.reason.includes('예약 슬롯'))
  check('🔴 슬롯과 상관없는 18:20 회차도 막는다',
    !judgeCp(cpAt('2026-09-09T18:20:00', '2026-09-09T18:30:00')).ok)
  check('🟢 슬롯 뒤 80분 지연 시작은 그 슬롯의 회차다',
    judgeCp(cpAt('2026-09-09T22:30:00', '2026-09-09T22:40:00')).ok)
  check('🔴 슬롯 뒤 100분이면 그 슬롯의 회차가 아니다',
    !judgeCp(cpAt('2026-09-09T22:50:00', '2026-09-09T23:00:00')).ok)
  // 🔴 자정을 넘긴 회차는 **전날** 슬롯의 것일 수 있다 — 같은 날만 보면 이걸 놓친다
  check('🟢 23:40 슬롯의 00:20 회차는 전날 슬롯의 것이다',
    judgeCp(cpAt('2026-09-10T00:20:00', '2026-09-10T00:30:00'),
      { slots: [{ hour: 23, minute: 40 }], now: Date.parse('2026-09-10T02:00:00') }).ok)

  // ── 🔴 배포 게이트 (P1-2) ──
  const SHA_A = 'a'.repeat(40)
  const base = { apply: true, target: SHA_A, originMain: SHA_A, targetOnMain: true, runtimeDirty: false, jobsRunning: [] as string[] }
  check('🟢 조건이 다 맞으면 배포 가능', judgeDeploy(base).ok)
  check('🔴 기본은 dry-run — --apply 없으면 막는다', !judgeDeploy({ ...base, apply: false }).ok)
  check('🔴 축약 SHA 는 받지 않는다', !judgeDeploy({ ...base, target: 'aaaaaaa' }).ok)
  // 🔴 origin/main 비교로는 안 잡히는 자리 — 둘 다 축약이면 같아 보인다
  check('🔴 origin/main 과 "같아 보여도" 40자리가 아니면 막는다',
    !judgeDeploy({ ...base, target: 'aaaaaaa', originMain: 'aaaaaaa' }).ok)
  check('🔴 origin/main 과 다른 SHA 는 막는다', !judgeDeploy({ ...base, target: 'b'.repeat(40) }).ok)
  check('🔴 main 계보가 아니면 막는다 (feature branch)', !judgeDeploy({ ...base, targetOnMain: false }).ok)
  check('🔴 runtime 이 dirty 면 막는다', !judgeDeploy({ ...base, runtimeDirty: true }).ok)
  check('🔴 runtime 상태를 못 읽으면 막는다 (fail-closed)', !judgeDeploy({ ...base, runtimeDirty: null }).ok)
  check('🔴 job 이 돌고 있으면 막는다', !judgeDeploy({ ...base, jobsRunning: ['supply-process'] }).ok)
  check('🔴 origin/main 을 못 읽으면 막는다', !judgeDeploy({ ...base, originMain: null }).ok)
}

{
  // 🔴 운영 판정이 이 스위치를 실제로 쓰는지 본다 — 안 쓰면 fail-open 이 되살아난다
  const waveC = readFileSync('scripts/wave-c-readiness.mts', 'utf-8')
  check('🔴 Wave C 판정이 --require-runtime 으로 관측을 요구한다',
    /runtime-isolation-check\.mts', '--require-runtime'/.test(waveC))
}

{
  // ── 🔴 옛 plist 재등록 방지 (2026-09-09) ──
  const files = RETIRED_JOBS.map((l) => `${l}.plist`)
  /** 🔴 지금 살아 있어야 하는 것 — 폐기 목록과 겹치면 안 된다 */
  const alive = ['com.soransoran.supply-process.plist']
  check('🟢 옛 plist 가 LaunchAgents 에 없고 보관본이 있으면 통과',
    judgeRetiredPlists({ agentFiles: alive, rollbackFiles: files }).ok)
  /**
   * 🔴 **unload 만으로는 되돌아온다.** 파일이 그 자리에 있으면 로그인·재부팅 때
   *    launchd 가 다시 등록한다 — 실제로 그렇게 2개가 되살아났다.
   */
  const left = judgeRetiredPlists({ agentFiles: [...alive, files[0]!], rollbackFiles: files })
  check('🔴 옛 plist 가 LaunchAgents 에 남아 있으면 막는다', !left.ok)
  check('🔴 그 이유를 "다시 등록된다" 로 말한다',
    left.problems.some((p) => p.includes('다시 등록된다')))
  check('🔴 보관본이 없으면 알린다 (되돌릴 수 없다)',
    !judgeRetiredPlists({ agentFiles: alive, rollbackFiles: [] }).ok)
  check('🟢 보관소를 안 넘기면 존재 여부만 본다',
    judgeRetiredPlists({ agentFiles: alive }).ok)
}

// ─────────────────────────────────────────────────────────
// 🔴 배포 행동 fixture (P1-3) — A~I
//
//    🔴 **문자열 검사가 아니라 행동**을 본다. 가짜 명령 세계를 만들고
//       실행 **순서**와 **끝난 뒤의 상태**(SHA·의존성·manifest·pin·올라온 job)를 확인한다.
//       진짜 launchctl·git·npm 은 하나도 부르지 않는다.
// ─────────────────────────────────────────────────────────
console.log('\n🔴 배포 행동 fixture (가짜 명령 · 실제 launchctl 0)')
{
  const J = ['job-a', 'job-b', 'job-c']
  /** 🔴 퇴역 job — unload 하고 설치본도 보관소로 옮겨야 한다 */
  const RETIRED = ['job-old']
  /**
   * 🔴 **배포 동안만 멈춰 두는 job** — 공급 job 이 아니지만 같은 runtime 트리에서 돈다.
   *    운영에서는 `com.soransoran.original-post-runner` 다.
   */
  const QJOB = 'job-publish'
  /**
   * 🔴 **실제 배포기가 넘기는 잠시 멈출 job 목록 그대로** (2026-09-28).
   *    fixture 가 이름을 다시 적으면 배포기 목록에서 label 이 빠져도 시험은 초록이다 —
   *    그래서 [QA] 는 **이 상수**로 배포를 돌린다. 발행 러너·감사 러너의 진짜 label 이다.
   */
  const RQ = DEPLOY_QUIESCE_JOBS
  const AJOB = AUDIT_RUNNER_LABEL
  /** fixture 세계에 있는 job 전부 — 가짜 공급 job · 퇴역 · 가짜 발행 러너 · 진짜 잠시 멈출 job */
  const UNIVERSE = (): string[] => [...new Set([...J, ...RETIRED, QJOB, ...RQ])]
  // 🔴 40자리 **hex** 여야 한다 — judgeDeploy 가 축약·비-SHA 를 막는다
  const PREV = 'c'.repeat(40)
  const NEXT = 'd'.repeat(40)
  const RTDIR = '/Users/x/Documents/soransoran-runtime'
  const DEVDIR = '/Users/x/Documents/soransoran-m0'
  const PATHS = { runtimeRoot: RTDIR, devRoots: [DEVDIR] }

  /**
   * 🔴 **실제 `launchctl print` 출력 형태 그대로.**
   *
   *    정상 출력에는 runtime 밖 경로가 셋 들어 있다 — plist · stdout log · stderr log.
   *    이것들은 runtime 아래일 필요가 **없다**. 이 표본이 없으면
   *    "soransoran 이 들어간 경로는 전부 runtime 밑" 같은 판정이 통과해 버린다
   *    (그 판정으로 실제 정상 job 3개가 전부 실패했다).
   */
  const printSample = (label: string, program: string, wd: string): string =>
    `gui/501/com.soransoran.${label} = {\n`
    + '\tactive count = 0\n'
    + `\tpath = /Users/x/Library/LaunchAgents/com.soransoran.${label}.plist\n`
    + '\ttype = LaunchAgent\n'
    + '\tstate = not running\n\n'
    + '\tprogram = /Users/x/.nvm/versions/node/v24.14.0/bin/npx\n'
    + '\targuments = {\n'
    + '\t\t/Users/x/.nvm/versions/node/v24.14.0/bin/npx\n'
    + '\t\ttsx\n'
    + `\t\t${program}\n`
    + '\t\t--live\n'
    + '\t}\n\n'
    + `\tworking directory = ${wd}\n\n`
    + `\tstdout path = /Users/x/Library/Logs/soransoran/${label}.log\n`
    + `\tstderr path = /Users/x/Library/Logs/soransoran/${label}-error.log\n`
    + '\tinherited environment = {\n'
    + '\t\tSSH_AUTH_SOCK => /private/tmp/com.apple.launchd.Kp6Fop8NYu/Listeners\n'
    + '\t}\n}\n'

  // ── 🔴 tri-state 판정 자체 (실측 exit code·문구 그대로) ──
  check('🟢 exit 0 은 loaded',
    judgeJobState({ exitCode: 0, stdout: printSample('x', `${RTDIR}/scripts/x.mts`, RTDIR), stderr: '' }).state === 'loaded')
  check('🔴 "Could not find service" 만 unloaded 로 인정한다',
    judgeJobState({
      exitCode: 113, stdout: '',
      stderr: 'Bad request.\nCould not find service "com.soransoran.x" in domain for user gui: 501',
    }).state === 'unloaded')
  const dom = judgeJobState({
    exitCode: 125, stdout: '', stderr: 'Could not print domain: 125: Domain does not support specified action',
  })
  check('🔴 도메인 오류는 unloaded 가 아니라 unknown 이다', dom.state === 'unknown')
  check('🔴 그때 무엇 때문인지 말한다', dom.reason.includes('125'))
  check('🔴 launchctl 을 아예 못 돌리면 unknown',
    judgeJobState({ exitCode: null, stdout: '', stderr: '' }).state === 'unknown')
  check('🔴 exit code 만으로 가르지 않는다 (113 이어도 문구가 없으면 unknown)',
    judgeJobState({ exitCode: 113, stdout: '', stderr: 'Bad request.' }).state === 'unknown')

  // ── 🔴 실제 출력에서 계약을 뽑아 판정한다 ──
  {
    const good = parseLaunchctlPrint(printSample('supply-process', `${RTDIR}/scripts/supply-process.mts`, RTDIR))
    check('🟢 [E] 정상 출력에 plist·log 경로가 있어도 loaded 설정은 PASS',
      judgeLoadedConfig({ label: 'x', loaded: good, runtimeRoot: RTDIR, devRoots: [DEVDIR] }).ok)
    check('🔴 [E] 파서가 program 은 .mts, wd 는 working directory 만 본다',
      good.programPath === `${RTDIR}/scripts/supply-process.mts` && good.workingDirectory === RTDIR)
    const devProgram = parseLaunchctlPrint(printSample('x', `${DEVDIR}/scripts/supply-process.mts`, RTDIR))
    check('🔴 [F] program 이 개발 트리면 FAIL',
      !judgeLoadedConfig({ label: 'x', loaded: devProgram, runtimeRoot: RTDIR, devRoots: [DEVDIR] }).ok)
    const devWd = parseLaunchctlPrint(printSample('x', `${RTDIR}/scripts/supply-process.mts`, DEVDIR))
    check('🔴 [F] WorkingDirectory 가 개발 트리면 FAIL',
      !judgeLoadedConfig({ label: 'x', loaded: devWd, runtimeRoot: RTDIR, devRoots: [DEVDIR] }).ok)

    /**
     * 🔴 **옛 판이 왜 틀렸는지를 표본으로 못박는다.**
     *
     *    "출력에서 soransoran 이 들어간 절대경로를 모아 전부 runtime 아래인지" 보면
     *    plist·stdout·stderr 경로 때문에 **정상 job 이 실패한다.** 실측으로 3개 모두 false 였다.
     *    이 두 줄은 같은 입력에서 두 규칙이 반대 답을 낸다는 사실 자체를 기록한다.
     */
    const raw = printSample('supply-process', `${RTDIR}/scripts/supply-process.mts`, RTDIR)
    const adHoc = ((): boolean => {
      const paths = [...raw.matchAll(/(?:^|\s)(\/[^\s"]+)/g)].map((m) => m[1]!).filter((x) => x.includes('soransoran'))
      return paths.length > 0 && paths.every((x) => x.startsWith(RTDIR))
    })()
    check('🔴 원문 전체 경로 규칙은 **정상 출력에서 실패한다** (그래서 버렸다)', !adHoc)
    check('🔴 runtime 밖 경로 3종이 정상 출력에 실제로 들어 있다',
      raw.includes('/Library/LaunchAgents/') && raw.includes('/Library/Logs/soransoran/')
      && raw.includes('-error.log'))
  }

  /**
   * 🔴 배포 도구가 **정본 파서**를 쓰는지 본다.
   *    판정이 두 벌이 되는 순간 하나가 조용히 낡는다 — 그게 이번 결함이었다.
   */
  {
    const src = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
    check('🔴 배포 도구가 parseLaunchctlPrint 정본을 쓴다', /parseLaunchctlPrint\(/.test(src))
    check('🔴 배포 도구가 launchctl 원문에서 경로를 직접 긁지 않는다',
      !/matchAll\(\/.*\\\/\[\^/.test(src) && !/includes\('soransoran'\)/.test(src))
    check('🔴 배포 도구가 tri-state 판정을 쓴다', /judgeJobState\(/.test(src))
    check('🔴 배포 도구가 잠금 소유권을 확인하고 푼다', /judgeLockRelease\(/.test(src))
  }

  type Fault = {
    fetch?: boolean
    /** 🔴 (2026-10-13) runtime 트리의 품질 계약을 못 읽는다 · 모양이 깨졌다 */
    runtimeContract?: string | null
    /** 🔴 (2026-10-13) checkout 뒤 품질 계약 전환 재확인이 BLOCK 이다 */
    contractBlock?: boolean
    /** 🔴 (2026-10-13) job 을 내리기 전 staging 트리 전환 preflight 가 BLOCK 이다 */
    stagedBlock?: boolean
    checkout?: boolean
    install?: boolean
    gateFail?: string
    isolation?: boolean
    rollbackInstall?: boolean
    noPrevManifest?: boolean
    /**
     * 🔴 배포 전 manifest 원문 바이트. 기본은 실제 배포기가 쓴 모양(`manifestBytesOf` — 끝 줄바꿈 하나)이다.
     *    끝 줄바꿈이 없는 원문(손으로 고친 파일 등)도 되돌림이 그대로 복원하는지 이걸로 시험한다.
     */
    prevManifestBytes?: string
    /** 🔴 명령 반환값과 실제 상태 변화를 **따로** 정한다 */
    unloadReturns?: Readonly<Record<string, boolean>>
    unloadEffect?: Readonly<Record<string, JobState | 'keep'>>
    loadReturns?: Readonly<Record<string, boolean>>
    loadEffect?: Readonly<Record<string, JobState | 'keep'>>
    /**
     * 🔴 **한 번만** 실패하는 load. n번째 호출이 실패하고 상태도 안 바뀐다.
     *    `loadReturns` 는 그 job 에 대해 **계속** 실패한다 — 둘은 다른 상황이다
     *    (일시적 실패는 되돌리기가 성공해야 하고, 영구적 실패는 그러지 못한다).
     */
    loadFailAt?: number
    /** 관측 자체가 실패하는 job */
    probeUnknown?: readonly string[]
    /** 🔴 처음부터 **돌고 있는** job */
    running?: readonly string[]
    /** 🔴 preflight 뒤(=checkout 직전 재관측부터) 돌기 시작한 job */
    runningLater?: readonly string[]
    /** 🔴 checkout 직전 재관측에서 실행 여부를 알 수 없는 job */
    runningUnknownLater?: readonly string[]
    /** 🔴 되올린 job 의 WorkingDirectory 가 설치본과 다른 상태 */
    wdMismatch?: boolean
    /**
     * 🔴 **배포 막바지에 잠시 멈춘 job 의 상태가 어긋난다** — manifest 를 쓰는 시점에
     *    끼어든다. 배포가 "안 건드렸다" 를 **값으로 확인하는지** 보는 결함이다.
     */
    quiesceDrift?: 'loaded' | 'plist' | 'unknown'
    /** 🔴 `quiesceDrift` 를 걸 job — 기본은 가짜 발행 러너(QJOB) */
    quiesceDriftJob?: string
    /** 🔴 배포 manifest 에 결속할 실제 Persona 자산 식별자. null/깨진 digest 는 unload 전에 차단한다. */
    personaAssets?: { referenceDigest: string; supplementDigest: string | null } | null
    /** 🔴 n번째 조회별 자산. preflight→post-load→rollback 대조 사이 drift 반례를 만든다. */
    personaAssetReads?: readonly ({ referenceDigest: string; supplementDigest: string | null } | null)[]
    /**
     * 🔴 **그 트리의 코드가 읽는 식별자** (2026-11-15 · P0). 실제와 같게 runtime 측정은 지금 checkout 된 SHA 의
     *    코드가, staged 측정은 target 코드가 잰다. 둘을 다르게 주면 보충 세대 전환(v1→v2)이 된다.
     *    `personaAssetReads` 가 있으면 runtime 측정은 그 순서를 따른다(drift 반례).
     */
    personaAssetsBySha?: { prev: { referenceDigest: string; supplementDigest: string | null } | null
      next: { referenceDigest: string; supplementDigest: string | null } | null }
    /**
     * 🔴 **감사 러너의 배포 전 모양** (2026-09-28). 기본은 `absent` — 지금 운영이 그렇다.
     *    absent            설치본 없음 · unloaded
     *    loaded            설치본 있음 · loaded
     *    installed-unloaded 설치본 있음 · unloaded
     */
    audit?: 'absent' | 'loaded' | 'installed-unloaded'
    /** 처음부터 이 상태로 시작한다 */
    initial?: Readonly<Record<string, JobState>>
    /** 실제 loaded 설정이 개발 트리를 가리키는 job */
    devPathJobs?: readonly string[]
    // ── 🔴 plist cutover 결함 주입 ──
    /** 템플릿을 render 하지 못하는 job (치환이 남았거나 파일이 없다) */
    renderFail?: readonly string[]
    /** 설치(write)가 실패하는 job */
    plistWriteFail?: readonly string[]
    /** plutil 검증이 실패하는 job */
    lintFail?: readonly string[]
    /** 퇴역 이동이 실패하는 job */
    retireFail?: readonly string[]
    /** 🔴 **배포 전에 설치본이 아예 없는** job — 첫 설치를 시험한다 */
    noInstalledPlist?: readonly string[]
    /** rollback 중 plist 복원이 실패하는 job */
    restorePlistFail?: readonly string[]
    /** loaded 인자가 템플릿과 다른 job (옛 인자로 도는 상태) */
    staleArgsJobs?: readonly string[]
    /**
     * 🔴 **이전 runtime(옛 SHA)에 템플릿이 없는 job.**
     *    첫 cutover 가 바로 이 상황이다 — 새 job 의 템플릿은 target 에만 있다.
     */
    missingInOldRuntime?: readonly string[]
    /** 🔴 배포기가 **옛 runtime 작업트리**에서 읽도록 되돌린 상태(회귀 재주입) */
    renderFromOldRuntime?: boolean
    /** 활성화 스위치가 막는 job */
    envBlocked?: readonly string[]
    /**
     * 🔴 **옛 rollback 순서를 재주입한다** — plist 를 먼저 지우고 그 다음 unload.
     *    이것이 PR #501 배포에서 새 job 3개를 남긴 순서다.
     *    되돌리면 [R-2] 가 깨져야 한다 — 그것이 이 fixture 의 검증력이다.
     */
    legacyRollbackOrder?: boolean
    /**
     * 🔴 **bootout 이 먹히지 않는 job** — 명령은 돌지만 상태가 그대로다.
     *    "명령을 보냈다" 를 "내려갔다" 로 읽으면 안 된다는 것을 이 주입기가 증명한다.
     */
    bootoutNoop?: readonly string[]
    /**
     * 🔴 **옮겼다고 하는데 파일이 그대로인 job** — 명령은 성공을 돌려주고
     *    설치본은 그 자리에 남는다. 로그인 재등록이 남긴 결과와 같은 모양이다.
     *    배포는 명령의 반환값이 아니라 **다시 읽은 파일**로 판정해야 한다.
     */
    retireNoop?: readonly string[]
  }
  type World = {
    dir: string; manifestFile: string; pinFile: string
    sha: string; deps: string; state: Map<string, JobState>
    /** 🔴 설치된 plist 원문 — 실제 파일처럼 다룬다 */
    plists: Map<string, string>
    /** 🔴 퇴역 보관소 */
    retiredStore: Map<string, string>
    order: string[]; installs: number
    fx: DeployEffects
  }
  /** 🔴 **target** 템플릿을 render 한 결과 — 새 인자가 값으로 들어 있다 */
  const ARGS_OF = (l: string): string[] => ['/nvm/bin/npx', 'tsx', `${RTDIR}/scripts/${l}.mts`, '--live']
  const RENDERED = (l: string): string => `<plist>${l}:new:${ARGS_OF(l).join(' ')}</plist>`
  /**
   * 🔴 **옛 runtime 작업트리**의 템플릿을 render 한 결과 — 옛 인자다.
   *    이것이 설치되면 배포는 "성공" 이라고 적으면서 아무것도 고치지 않은 것이다.
   */
  const OLD_ARGS_OF = (l: string): string[] =>
    ['/nvm/bin/npx', 'tsx', `${RTDIR}/scripts/${l}.mts`, '--pages=1', '--max=10']
  const OLD_RENDERED = (l: string): string => `<plist>${l}:stale:${OLD_ARGS_OF(l).join(' ')}</plist>`
  /** 🔴 배포 전 설치본 — **옛 인자**가 들어 있다. 되돌리면 이 인자로 돌아와야 한다 */
  const OLD_PLIST = (l: string): string => `<plist>${l}:stale:${OLD_ARGS_OF(l).join(' ')}</plist>`
  /** 설치본에서 인자를 되꺼낸다 — fixture 안의 `argsOf` 정본 */
  const PARSE_ARGS = (xml: string): string[] => {
    const m = /:(?:new|stale):([^<]*)</.exec(xml)
    return m === null ? [] : m[1]!.split(' ').filter((x) => x !== '')
  }

  const worlds: string[] = []
  const makeWorld = (f: Fault = {}): World => {
    const dir = mkdtempSync(join(tmpdir(), 'soran-deploy-fx-'))
    worlds.push(dir)
    const manifestFile = join(dir, 'runtime-manifest.json')
    const pinFile = join(dir, 'runtime-pinned-sha')
    // 🔴 기본 원문은 실제 배포기가 남기는 바이트처럼 **끝에 줄바꿈이 있다** — 12-15 아침 결함은 이 모양에서만 드러났다
    if (f.noPrevManifest !== true) {
      writeFileSync(manifestFile, f.prevManifestBytes ?? `${JSON.stringify({ sha: PREV }, null, 2)}\n`, 'utf-8')
    }
    writeFileSync(pinFile, `${PREV}\n`, 'utf-8')

    const audit = f.audit ?? 'absent'
    const defaultState = (l: string): JobState => {
      if (l === AJOB) return audit === 'loaded' ? 'loaded' : 'unloaded'
      return J.includes(l) || l === QJOB || RQ.includes(l) ? 'loaded' : 'unloaded'
    }
    const state = new Map<string, JobState>(
      UNIVERSE().map((l) => [l, f.initial?.[l] ?? defaultState(l)]),
    )
    // 🔴 배포 전 설치본 — 옛 내용이 들어 있다. `noInstalledPlist` 면 아예 없다
    const plists = new Map<string, string>()
    for (const l of UNIVERSE()) {
      if ((f.noInstalledPlist ?? []).includes(l)) continue
      // 🔴 감사 러너는 설치가 선택이다 — absent 면 설치본이 없다
      if (l === AJOB && audit === 'absent') continue
      plists.set(l, OLD_PLIST(l))
    }
    const w: World = {
      dir, manifestFile, pinFile,
      sha: PREV, deps: PREV, state, plists, retiredStore: new Map(),
      order: [], installs: 0, fx: {} as DeployEffects,
    }
    const rec = (m: string): void => { w.order.push(m) }
    let loads = 0
    /** 🔴 `runningJobs` 관측 횟수 — preflight 와 checkout 직전을 가른다 */
    let probes = 0
    /** 🔴 `quiesceDrift: 'unknown'` 이 켜지면 그때부터 관측이 실패한다 */
    let driftUnknown = false
    let personaAssetReadCount = 0
    /** 🔴 명령이 실제로 상태를 바꿨는가 — 반환값과 독립이다 */
    const applyEffect = (l: string, eff: JobState | 'keep' | undefined, fallback: JobState): void => {
      const e = eff ?? fallback
      if (e !== 'keep') state.set(l, e)
    }
    w.fx = {
      fetch: () => { rec('fetch'); return f.fetch !== true },
      currentSha: () => w.sha,
      originMain: () => NEXT,
      isAncestor: () => true,
      dirty: () => false,
      runtimePersonaAssets: () => {
        rec(`persona-assets:runtime:${w.sha === NEXT ? 'target' : 'prev'}`)
        const fallback = f.personaAssets === undefined
          ? { referenceDigest: 'c'.repeat(64), supplementDigest: 'd'.repeat(64) }
          : f.personaAssets
        const bySha = f.personaAssetsBySha === undefined
          ? fallback
          : (w.sha === NEXT ? f.personaAssetsBySha.next : f.personaAssetsBySha.prev)
        const configured = f.personaAssetReads
        const value = configured === undefined || configured.length === 0
          ? bySha
          : configured[Math.min(personaAssetReadCount, configured.length - 1)]!
        personaAssetReadCount += 1
        return value
      },
      // 🔴 staging 트리는 target 코드다 — runtime 트리의 SHA 와 무관하다
      stagedPersonaAssets: (target) => {
        rec(`persona-assets:staged:${target === NEXT ? 'target' : 'other'}`)
        if (target !== NEXT) return null
        if (f.personaAssetsBySha !== undefined) return f.personaAssetsBySha.next
        return f.personaAssets === undefined
          ? { referenceDigest: 'c'.repeat(64), supplementDigest: 'd'.repeat(64) }
          : f.personaAssets
      },
      // 🔴 실제 배포기와 같게 — 퇴역 job 도 본다 (돌고 있는 옛 job 위로 배포하지 않는다)
      /**
       * 🔴 실제 배포기와 같게 — 퇴역 job 과 **잠시 멈출 job** 도 본다.
       *
       * 🔴 **`launchctl` 처럼 군다** (2026-09-20 보정). 내려간 job 은 `state = running`
       *    으로 보고되지 않는다 — 그래서 `state` 가 `loaded` 인 것만 running 이 될 수 있다.
       *    앞선 fixture 는 unload 뒤에도 `runningLater` 를 그대로 돌려줬다. 그 가짜 계약
       *    때문에 **재관측이 unload 뒤에 있어도 통과**했다 — 실제로는 아무것도 못 잡는데.
       *
       * 🔴 `runningLater` 는 **두 번째 관측부터** 돌기 시작한 회차다 —
       *    preflight 와 unload 사이의 틈이 그것이다.
       */
      runningJobs: () => {
        probes += 1
        const later = probes >= 2 ? (f.runningLater ?? []) : []
        return {
          // 🔴 내려간 job 은 돌 수 없다
          running: [...(f.running ?? []), ...later].filter((l) => state.get(l) === 'loaded'),
          unknown: [
            ...(f.probeUnknown ?? []).filter((l) => UNIVERSE().includes(l)),
            ...(probes >= 2 ? (f.runningUnknownLater ?? []) : []),
          ],
        }
      },

      /**
       * 🔴 **실제 `launchctl unload <plist>` 를 그대로 흉내낸다** (2026-09-11).
       *
       *    앞선 fixture 는 plist 유무와 무관하게 성공했다. 그래서 "plist 를 먼저 지우고
       *    그 다음 unload" 라는 **실제로 불가능한 순서**를 통과시켰다 —
       *    운영에서 새 job 3개가 내려가지 않고 남은 것이 그 결함이다.
       *    파일이 없으면 unload 는 실패하고 상태도 바뀌지 않는다.
       */
      unload: (l) => {
        rec(`unload:${l}`)
        if (!plists.has(l)) return false
        applyEffect(l, f.unloadEffect?.[l], 'unloaded')
        return f.unloadReturns?.[l] ?? true
      },
      /**
       * 🔴 **label 기반 정지** — 파일에 의존하지 않는다.
       *    `legacyRollbackOrder` 면 옛 판을 재주입한다: bootout 이 없던 시절처럼
       *    **plist 경로에 의존**하게 만들어, 파일이 지워진 뒤에는 내려가지 않게 한다.
       */
      /**
       * 🔴 **label 기반 정지.** 파일에 의존하지 않는다.
       *
       *    `legacyRollbackOrder` 는 **이 수단이 없던 옛 판**을 재주입한다 —
       *    그때는 정지가 `launchctl unload <plist>` 뿐이었고, rollback 이 파일을
       *    먼저 지운 뒤라 전부 실패했다. 그 상태에서는 복구가 불완전해야 한다.
       */
      bootout: (l) => {
        rec(`bootout:${l}`)
        if (f.legacyRollbackOrder === true) return false
        // 🔴 반환값은 성공인데 상태는 그대로 — 실제로 겪는 모양이다
        if ((f.bootoutNoop ?? []).includes(l)) return true
        state.set(l, 'unloaded')
        return true
      },
      probeJob: (l) => (
        (f.probeUnknown ?? []).includes(l) || (driftUnknown && l === (f.quiesceDriftJob ?? QJOB))
          ? 'unknown' : state.get(l)!),
      load: (l) => {
        rec(`load:${l}`); loads += 1
        if (f.loadFailAt === loads) return false
        applyEffect(l, f.loadEffect?.[l], 'loaded')
        return f.loadReturns?.[l] ?? true
      },

      checkout: (sha) => {
        rec(`checkout:${sha === PREV ? 'prev' : 'target'}`)
        if (f.checkout === true && sha === NEXT) return false
        w.sha = sha; return true
      },
      install: () => {
        w.installs += 1; rec('install')
        if (f.install === true && w.installs === 1) return false
        // 🔴 rollback 중 npm ci 가 죽어도 **뒤 단계를 계속 시도**해야 한다
        if (f.rollbackInstall === true && w.installs >= 2) return false
        w.deps = w.sha; return true
      },
      generate: () => { rec('generate'); return true },

      offlineGate: (g) => { rec(`gate:${g}`); return f.gateFail !== g },
      runtimeQualityContract: () => {
        rec('runtime-contract')
        return f.runtimeContract === undefined ? `quality-v7:${'e'.repeat(64)}` : f.runtimeContract
      },
      stagedTransitionCheck: (target, rt) => {
        // 🔴 job 을 내리기 전 — 런타임 SHA 는 아직 직전 것이어야 한다
        rec(`staged-check:${target === NEXT ? 'target' : 'other'}:${w.sha === PREV ? 'runtime-prev' : 'runtime-moved'}:${String(rt).split(':')[0]}`)
        return f.stagedBlock !== true
      },
      contractTransitionGate: (rt) => {
        // 🔴 target 코드로 돈다 — checkout 된 SHA 와 넘겨받은 runtime 계약을 값으로 남긴다
        rec(`contract-gate:${w.sha === NEXT ? 'target' : 'prev'}:${String(rt).split(':')[0]}`)
        return f.contractBlock !== true
      },

      // ── 🔴 plist cutover ──
      readInstalledPlist: (l) => plists.get(l) ?? null,
      /**
       * 🔴 **target 을 받는다.** `renderFromOldRuntime` 이면 옛 작업트리를 읽는 회귀를 재현한다 —
       *    그때 새 job 은 템플릿이 없고, 옛 job 은 옛 인자가 나온다.
       */
      renderPlist: (target, l) => {
        rec(`render:${l}`)
        if ((f.renderFail ?? []).includes(l)) return null
        if (f.renderFromOldRuntime === true) {
          // 🔴 옛 runtime 에 없는 템플릿은 못 읽는다
          if ((f.missingInOldRuntime ?? []).includes(l)) return null
          return OLD_RENDERED(l)
        }
        // 🔴 target 에는 전부 있다 — 그것이 이 배포가 설치하려는 것이다
        return target === NEXT ? RENDERED(l) : OLD_RENDERED(l)
      },
      argsOf: (xml) => PARSE_ARGS(xml),
      // 🔴 설치본의 WorkingDirectory — fixture plist 는 runtime 을 가리킨다
      workingDirOf: () => (f.wdMismatch === true ? `${RTDIR}-other` : RTDIR),
      envBlockers: (jobs) => (f.envBlocked ?? [])
        .filter((l) => jobs.includes(l))
        .map((l) => ({ job: l, key: `SWITCH_${l}`, detail: `SWITCH_${l} 가 없다 (unset)` })),
      writePlist: (l, xml) => {
        rec(`write-plist:${l}`)
        // 🔴 rollback(옛 내용 복원)과 설치(새 내용)를 **따로** 실패시킬 수 있어야 한다
        const restoring = xml !== RENDERED(l)
        if (restoring && (f.restorePlistFail ?? []).includes(l)) return false
        if (!restoring && (f.plistWriteFail ?? []).includes(l)) return false
        plists.set(l, xml)
        return true
      },
      removePlist: (l) => {
        rec(`remove-plist:${l}`)
        if ((f.restorePlistFail ?? []).includes(l)) return false
        plists.delete(l); return true
      },
      retirePlist: (l) => {
        rec(`retire:${l}`)
        if ((f.retireFail ?? []).includes(l)) return false
        if ((f.retireNoop ?? []).includes(l)) return true
        const cur = plists.get(l)
        if (cur !== undefined) { w.retiredStore.set(l, cur); plists.delete(l) }
        return true
      },
      unretirePlist: (l) => {
        rec(`unretire:${l}`)
        const kept = w.retiredStore.get(l)
        if (kept === undefined) return true
        plists.set(l, kept); w.retiredStore.delete(l)
        return true
      },
      lintPlist: (l) => { rec(`lint:${l}`); return !(f.lintFail ?? []).includes(l) },
      // 🔴 실제 launchctl 출력 형태를 그대로 파싱한다
      /**
       * 🔴 **실제 launchctl 처럼 "지금 물고 있는" 설정을 돌려준다.**
       *
       *    launchd 는 load 시점의 plist 를 들고 있다. 그래서 fixture 도
       *    **현재 설치된 plist 에서** 인자를 뽑아야 한다 —
       *    항상 새 인자를 돌려주면 "plist 는 옛것인데 인자는 새것" 인 상태를 못 잡는다.
       */
      loadedConfig: (l) => {
        rec(`loaded-config:${l}`)
        const dev = (f.devPathJobs ?? []).includes(l)
        const base = parseLaunchctlPrint(printSample(l, `${dev ? DEVDIR : RTDIR}/scripts/${l}.mts`, RTDIR))
        if ((f.staleArgsJobs ?? []).includes(l)) {
          // 🔴 옛 인자로 도는 job 재현 — 경로만 보면 이것이 통과한다
          return { ...base, args: ['/nvm/bin/npx', 'tsx', `${RTDIR}/scripts/${l}.mts`, '--pages=1', '--max=10'] }
        }
        const xml = plists.get(l)
        return { ...base, args: xml === undefined ? [] : PARSE_ARGS(xml) }
      },
      isolationGate: () => { rec('isolation-gate'); return f.isolation !== true },

      // 🔴 manifest 읽기·쓰기는 **배포기의 실제 함수**다 — fixture 가 실제보다 관대하면 줄바꿈 결함을 덮는다
      readManifest: () => readManifestFile(manifestFile),
      readPin: () => { try { return readFileSync(pinFile, 'utf-8').trim() } catch { return null } },
      writeManifest: (j) => {
        rec('write-manifest')
        // 🔴 배포 막바지에 잠시 멈춘 job 이 어긋나는 상황을 여기서 끼워 넣는다
        const dj = f.quiesceDriftJob ?? QJOB
        if (f.quiesceDrift === 'loaded') state.set(dj, 'loaded')
        if (f.quiesceDrift === 'plist') plists.set(dj, `<plist>${dj}:new:누가 바꿨다</plist>`)
        if (f.quiesceDrift === 'unknown') driftUnknown = true
        return writeManifestFile(manifestFile, j)
      },
      removeManifest: () => { rec('remove-manifest'); rmSync(manifestFile, { force: true }); return true },
      writePin: (sha) => { writeFileSync(pinFile, `${sha}\n`, 'utf-8'); return true },
      log: () => { /* fixture 는 조용히 */ },
    }
    return w
  }
  const deploy = async (
    w: World, disabledJobs: readonly string[] = [],
    quiesceJobs: readonly string[] = [QJOB],
  ): Promise<Awaited<ReturnType<typeof runDeploy>>> =>
    runDeploy({
      // 🔴 내려 둔 job 은 배포 대상에서 빠진다 — 실제 배포기가 넘기는 모양 그대로다
      target: NEXT, jobs: J.filter((l) => !disabledJobs.includes(l)),
      retiredJobs: RETIRED, disabledJobs, quiesceJobs, paths: PATHS,
      offlineGates: ['gate1', 'gate2'], now: () => '2026-09-09T00:00:00.000Z',
    }, w.fx)
  const idx = (w: World, m: string): number => w.order.findIndex((x) => x === m || x.startsWith(m))
  const countOf = (w: World, m: string): number => w.order.filter((x) => x === m).length
  const allLoaded = (w: World): boolean => J.every((l) => w.state.get(l) === 'loaded')
  const pinOf = (w: World): string => readFileSync(w.pinFile, 'utf-8').trim()
  const manifestSha = (w: World): string | null => {
    if (!existsSync(w.manifestFile)) return null
    try { return (JSON.parse(readFileSync(w.manifestFile, 'utf-8')) as { sha?: string }).sha ?? null } catch { return null }
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [P] plist cutover — **배포가 실제로 설치본을 바꾸는가**
  //
  //    2026-09-11 재현: 배포기는 기존 설치 plist 를 unload 하고 그대로 다시 load 했다.
  //    그래서 저장소의 새 템플릿이 설치본에 닿지 못했고, 네이버 job 은 배포를 몇 번 해도
  //    옛 `--pages=1 --max=10` 을 계속 돌았다. 새 job 은 영영 등록되지 않았다.
  //    아래는 그 결함이 되살아나면 **전부 빨개지는** 자리다.
  // ─────────────────────────────────────────────────────────
  {
    const w = makeWorld()
    const r = await deploy(w)
    check('🟢 [P] 정상 배포가 성공한다 (plist 설치 포함)', r.ok)
    check('🔴 [P] 예약 job 의 설치본이 **템플릿 render 결과로 바뀐다**',
      J.every((l) => w.plists.get(l) === RENDERED(l)))
    check('🔴 [P] 옛 설치본이 남아 있지 않다',
      J.every((l) => w.plists.get(l) !== OLD_PLIST(l)))
    // 🔴 순서: 설치는 게이트 뒤, load 앞이어야 한다 — 순서가 뒤집히면 옛 plist 로 올라간다
    check('🔴 [P] plist 설치가 offline 게이트 **뒤**, load **앞**이다',
      J.every((l) => idx(w, `write-plist:${l}`) > idx(w, 'gate:gate2')
        && idx(w, `write-plist:${l}`) < idx(w, 'load:job-a')))
    check('🔴 [P] plutil 검증이 설치 **직후**에 돈다',
      J.every((l) => idx(w, `lint:${l}`) > idx(w, `write-plist:${l}`)))
    check('🔴 [P] render 는 unload **앞**에서 한다 — 설치할 것이 없으면 job 을 내리지 않는다',
      J.every((l) => idx(w, `render:${l}`) < idx(w, 'unload:job-a')))
    // 🔴 퇴역 — unload 만으로는 재부팅 때 되살아난다. 파일이 그 자리에 없어야 한다
    check('🔴 [P] 퇴역 job 의 설치본이 사라진다', !w.plists.has('job-old'))
    check('🔴 [P] 퇴역 설치본은 **보관소로 옮겨진다** (지우지 않는다)',
      w.retiredStore.get('job-old') === OLD_PLIST('job-old'))
  }

  // ── [P-1] 🔴 **처음부터 설치본이 없던 job** — 첫 설치 ──
  {
    const w = makeWorld({ noInstalledPlist: ['job-b'], initial: { 'job-b': 'unloaded' } })
    const r = await deploy(w)
    check('🟢 [P-1] 설치본이 없던 job 도 배포가 설치한다', r.ok && w.plists.get('job-b') === RENDERED('job-b'))
    check('🔴 [P-1] 없던 job 을 내리려 하지 않는다 — unload 를 부르지 않는다', idx(w, 'unload:job-b') === -1)
    check('🟢 [P-1] 그 job 이 끝에는 올라와 있다', w.state.get('job-b') === 'loaded')
  }

  // ── [P-2] 🔴 템플릿을 render 하지 못하면 **job 을 내리기 전에** 멈춘다 ──
  {
    const w = makeWorld({ renderFail: ['job-c'] })
    const r = await deploy(w)
    check('🔴 [P-2] render 실패면 배포하지 않는다', !r.ok && r.phase === 'render')
    check('🔴 [P-2] job 을 하나도 내리지 않았다', idx(w, 'unload:job-a') === -1)
    check('🔴 [P-2] 설치본도 그대로다', J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
    check('🔴 [P-2] SHA 도 그대로다', w.sha === PREV)
  }

  // ── [P-3] 🔴 설치 도중 실패 → **plist 원문까지 되돌린다** ──
  {
    const w = makeWorld({ plistWriteFail: ['job-c'] })
    const r = await deploy(w)
    check('🔴 [P-3] 설치 실패면 배포하지 않는다', !r.ok && r.phase === 'plist-install')
    check('🔴 [P-3] 이미 바꾼 설치본이 **옛 내용으로 복원된다**',
      J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
    check('🔴 [P-3] SHA 가 이전으로 돌아간다', w.sha === PREV)
    check('🔴 [P-3] 예약 job 이 다시 올라온다', allLoaded(w))
    check('🟢 [P-3] 복구가 완전하다고 보고한다', r.rollback?.complete === true)
  }

  // ── [P-4] 🔴 plutil 이 거절하면 멈추고 되돌린다 ──
  {
    const w = makeWorld({ lintFail: ['job-b'] })
    const r = await deploy(w)
    check('🔴 [P-4] plutil 실패면 배포하지 않는다', !r.ok && r.phase === 'plist-lint')
    check('🔴 [P-4] 문법이 깨진 설치본을 남기지 않는다',
      J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
    check('🔴 [P-4] 예약 job 이 다시 올라온다', allLoaded(w))
  }

  // ── [P-5] 🔴 **원래 없던 설치본은 되돌릴 때 지운다** ──
  {
    const w = makeWorld({ noInstalledPlist: ['job-b'], initial: { 'job-b': 'unloaded' }, isolation: true })
    const r = await deploy(w)
    check('🔴 [P-5] post-load 게이트 실패면 배포하지 않는다', !r.ok)
    check('🔴 [P-5] 원래 없던 설치본이 **지워진다** — 배포 안 했는데 파일이 남으면 안 된다',
      !w.plists.has('job-b'))
    check('🔴 [P-5] 원래 있던 것은 옛 내용으로 돌아간다',
      w.plists.get('job-a') === OLD_PLIST('job-a') && w.plists.get('job-c') === OLD_PLIST('job-c'))
    check('🔴 [P-5] 원래 내려가 있던 job 을 "복구" 한다며 올리지 않는다', w.state.get('job-b') === 'unloaded')
  }

  // ── [P-6] 🔴 **loaded 상태까지 원래대로** — 퇴역 job 이 원래 올라가 있었다면 되돌린다 ──
  {
    const w = makeWorld({ initial: { 'job-old': 'loaded' }, isolation: true })
    const r = await deploy(w)
    check('🔴 [P-6] 실패하면 퇴역 job 의 설치본도 되살린다',
      !r.ok && w.plists.get('job-old') === OLD_PLIST('job-old'))
    check('🔴 [P-6] 원래 loaded 였던 퇴역 job 이 다시 올라온다', w.state.get('job-old') === 'loaded')
  }

  // ── [P-7] 🔴 퇴역 job 이 돌고 있으면 **배포를 시작하지 않는다** ──
  {
    const w = makeWorld({ initial: { 'job-old': 'loaded' }, probeUnknown: ['job-old'] })
    const r = await deploy(w)
    check('🔴 [P-7] 퇴역 job 상태를 못 보면 시작하지 않는다(fail-closed)', !r.ok && r.phase === 'preflight')
    check('🔴 [P-7] 아무것도 건드리지 않았다',
      w.sha === PREV && J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
  }

  // ── [P-8] 🔴 퇴역 이동이 실패하면 멈추고 되돌린다 ──
  {
    const w = makeWorld({ initial: { 'job-old': 'loaded' }, retireFail: ['job-old'] })
    const r = await deploy(w)
    check('🔴 [P-8] 퇴역 실패면 배포하지 않는다', !r.ok && r.phase === 'retire')
    check('🔴 [P-8] 예약 job 설치본이 옛 내용으로 돌아간다',
      J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
  }

  // ── [P-9] 🔴 **옛 인자로 도는 job 을 잡는다** — 경로만 보면 통과한다 ──
  {
    const w = makeWorld({ staleArgsJobs: ['job-a'] })
    const r = await deploy(w)
    check('🔴 [P-9] loaded 인자가 템플릿과 다르면 실패한다', !r.ok && r.phase === 'post-load')
    check('🔴 [P-9] 이유에 ProgramArguments 가 적힌다',
      r.problems.some((x) => x.includes('ProgramArguments')))
    /**
     * 🔴 **대조군** — 인자를 대조하지 않으면 같은 상태가 통과한다.
     *    이 줄이 초록이어야 위 검사에 검증력이 있다는 뜻이다.
     */
    const loose = judgeLoadedConfig({
      label: 'job-a',
      loaded: { ...parseLaunchctlPrint(printSample('job-a', `${RTDIR}/scripts/job-a.mts`, RTDIR)),
        args: ['/nvm/bin/npx', 'tsx', `${RTDIR}/scripts/job-a.mts`, '--pages=1', '--max=10'] },
      runtimeRoot: RTDIR, devRoots: [DEVDIR],
    })
    check('🔴 인자를 안 보면 옛 인자 job 이 통과한다 — 그래서 대조가 필요하다', loose.ok)
  }

  // ── [P-10] 🔴 rollback 중 plist 복원이 실패해도 **뒤 단계를 계속 시도**한다 ──
  {
    const w = makeWorld({ isolation: true, restorePlistFail: ['job-b'] })
    const r = await deploy(w)
    check('🔴 [P-10] 복구가 완전하지 않다고 보고한다', !r.ok && r.rollback?.complete === false)
    check('🔴 [P-10] 남은 것에 그 job 이 적힌다',
      (r.rollback?.residual ?? []).some((x) => x.includes('job-b')))
    check('🔴 [P-10] 그래도 나머지 plist 는 복원했다',
      w.plists.get('job-a') === OLD_PLIST('job-a') && w.plists.get('job-c') === OLD_PLIST('job-c'))
    check('🔴 [P-10] 그래도 SHA 는 되돌렸다', w.sha === PREV)
    check('🔴 [P-10] 그래도 job 은 다시 올렸다', allLoaded(w))
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [T] **첫 cutover** — target commit 의 템플릿을 읽는가
  //
  //    2026-09-11 실측 재현: 배포기가 `RUNTIME_ROOT` **작업트리**에서 템플릿을 읽었다.
  //    그 시점 runtime 은 아직 옛 SHA(7049ddc)에 checkout 되어 있고, 거기에는
  //      · `supply-process` · `supply-collect-82cook-thin` 템플릿이 **없고**
  //      · 네이버 템플릿은 `micro-seed-collect-navercafe.mts --pages=1 --max=10` 이다.
  //    → 새 job 은 render 에서 멈추고, 네이버는 **옛 인자를 그대로 다시 설치**한다.
  //    **첫 cutover 가 구조적으로 불가능했다.**
  // ─────────────────────────────────────────────────────────
  {
    // 🔴 이전 runtime 에 **새 템플릿이 하나도 없다** — 첫 cutover 의 실제 상황
    const w = makeWorld({
      missingInOldRuntime: J,
      noInstalledPlist: ['job-b', 'job-c'],
      initial: { 'job-b': 'unloaded', 'job-c': 'unloaded' },
    })
    const r = await deploy(w)
    check('🟢 [T] 이전 runtime 에 새 템플릿이 0개여도 첫 cutover 가 성공한다', r.ok)
    check('🔴 [T] 설치본이 **target 템플릿** 결과다 (옛 작업트리 것이 아니다)',
      J.every((l) => w.plists.get(l) === RENDERED(l)))
    check('🔴 [T] 옛 인자가 설치되지 않았다',
      J.every((l) => w.plists.get(l) !== OLD_RENDERED(l)))
    check('🟢 [T] 원래 없던 job 도 설치되고 올라온다',
      w.plists.has('job-b') && w.state.get('job-b') === 'loaded'
      && w.plists.has('job-c') && w.state.get('job-c') === 'loaded')
  }

  /**
   * 🔴 **회귀 재주입** — 옛 runtime 작업트리를 읽도록 되돌리면 **이 fixture 가 실패해야 한다.**
   *    그래야 이 검사가 결함을 실제로 잡는다는 뜻이다.
   */
  {
    const w = makeWorld({ renderFromOldRuntime: true, missingInOldRuntime: J })
    const r = await deploy(w)
    check('🔴 [T-회귀] 옛 runtime 을 읽으면 첫 cutover 가 render 에서 멈춘다',
      !r.ok && r.phase === 'render')
    check('🔴 [T-회귀] 그때 job 을 하나도 내리지 않는다', idx(w, 'unload:job-a') === -1)
    check('🔴 [T-회귀] 이유에 target 이 적힌다',
      r.problems.some((x) => x.includes(NEXT.slice(0, 7))))
  }
  {
    /**
     * 🔴 **옛 runtime 에 템플릿이 있으면 post-load 대조로는 잡지 못한다** (2026-09-11 정정).
     *
     *    기대 인자(`expectedArgs`)는 **방금 render 한 그 문자열**에서 나온다.
     *    옛 템플릿을 render 해서 설치하면 설치한 것과 기대가 **같아지므로** 대조는 통과한다.
     *    앞선 fixture 는 `loadedConfig` 가 plist 와 무관하게 늘 새 인자를 돌려줘서
     *    이 검사가 **우연히** 초록이었다 — 허구였다.
     *
     *    🔴 그래서 **유일한 방어는 render 를 target commit 에서 하는 것**이다([T] 참조).
     *    아래는 그 사실 자체를 기록한다 — 다음 사람이 post-load 대조를 믿지 않도록.
     */
    const w = makeWorld({ renderFromOldRuntime: true })
    const r = await deploy(w)
    check('🔴 [T-회귀] 옛 템플릿이 설치되면 배포는 "성공" 으로 끝난다 — 대조로는 못 잡는다', r.ok)
    check('🔴 [T-회귀] 그때 설치본이 옛 인자다 (그래서 render 출처가 유일한 방어다)',
      J.every((l) => PARSE_ARGS(w.plists.get(l)!).join(' ') === OLD_ARGS_OF(l).join(' ')))
  }

  /** 🔴 render 와 기대 인자가 **같은 문자열 하나**에서 나온다 — 두 번 읽지 않는다 */
  {
    const w = makeWorld()
    const r = await deploy(w)
    check('🟢 [T] render 결과와 대조 기준이 같은 target 산출물이다', r.ok
      && J.every((l) => PARSE_ARGS(w.plists.get(l)!).join(' ') === ARGS_OF(l).join(' ')))
    const src = readFileSync('src/lib/runtime-deploy.ts', 'utf-8')
    check('🔴 대조 기준을 템플릿에서 **다시 읽지 않는다**',
      /expectedArgs: fx\.argsOf\(rendered\.get\(l\)!\)/.test(src)
      && !/expectedArgs: fx\.expectedArgs/.test(src))
    check('🔴 배포기가 target 을 넘겨 render 한다',
      /fx\.renderPlist\(input\.target, l\)/.test(src))
  }

  /** 🔴 실제 배포 도구가 **작업트리가 아니라 target commit** 에서 읽는지 소스로 본다 */
  {
    const tool = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
    check('🔴 배포 도구가 git show <target>:<path> 로 읽는다',
      /read\('git', \['show', `\$\{target\}:\$\{templatePathOf\(label\)\}`\]\)/.test(tool))
    check('🔴 배포 도구가 RUNTIME_ROOT 의 템플릿 파일을 읽지 않는다',
      !/readFileSync\(\s*join\(RUNTIME_ROOT, templatePathOf/.test(tool))
    check('🔴 dry-run 계획도 target 템플릿으로 찍는다', /renderFromTarget\(planTarget, l\)/.test(tool))
  }

  // ─────────────────────────────────────────────────────────
  // 🔴 [E] 활성화 스위치 — **파일이 있는 것과 일하는 것은 다르다**
  //
  //    실측(runtime .env.local): SORAN_SUPPLY_PROCESS_ENABLED 가 **unset** 이다.
  //    plist 를 올려도 처리기는 매 회차 재고만 읽고 끝난다.
  // ─────────────────────────────────────────────────────────
  {
    const w = makeWorld({ envBlocked: ['job-c'] })
    const r = await deploy(w)
    check('🔴 [E] 스위치가 닫혀 있으면 배포하지 않는다', !r.ok && r.phase === 'preflight')
    check('🔴 [E] **job 을 내리기 전에** 막는다 — 되돌릴 것이 없다',
      idx(w, 'unload:job-a') === -1 && w.sha === PREV)
    check('🔴 [E] 설치본도 건드리지 않는다', J.every((l) => w.plists.get(l) === OLD_PLIST(l)))
    check('🔴 [E] 어떤 스위치인지 이름을 적는다', r.problems.some((x) => x.includes('SWITCH_job-c')))
    check('🔴 [E] env 를 고치라고만 하고 스스로 고치지 않는다',
      r.problems.some((x) => x.includes('배포가 env 를 고치지 않는다')))
  }
  {
    // 🔴 하나씩 빠뜨려도 전부 막힌다
    for (const l of J) {
      const w = makeWorld({ envBlocked: [l] })
      const r = await deploy(w)
      check(`🔴 [E] ${l} 스위치 하나만 없어도 배포하지 않는다`, !r.ok && r.phase === 'preflight')
    }
  }
  {
    const w = makeWorld({ envBlocked: [] })
    const r = await deploy(w)
    check('🟢 [E] 스위치가 전부 열려 있으면 통과한다', r.ok)
  }

  // ─────────────────────────────────────────────────────────
  // 🔴 [D] 의도적으로 내려 둔 job — **없는 것이 정상이다**
  //
  //    2026-09-14 실측: 82cook 두 job 을 수집 중단 결정에 따라 `false` 로 내려 두고
  //    unload 했다. 그런데 preflight 가 `RUNTIME_JOBS` 다섯 개 전부에 `true` 를
  //    요구해 `ENV_NOT_READY` 로 **배포가 막혔다** — 82cook 을 다시 켜는 것 말고는
  //    통과할 길이 없었다. 아래는 그 오판정이 되살아나면 전부 빨개지는 자리다.
  // ─────────────────────────────────────────────────────────
  {
    /** 🔴 job-c 를 "내려 둔 job" 으로 둔다 — 스위치 false + 이미 unloaded */
    const DIS = ['job-c']
    const ACT = J.filter((l) => !DIS.includes(l))

    // ① false + unloaded + plist 존재 → 배포는 통과하고 **설치본을 보관소로 옮긴다**
    {
      const w = makeWorld({ initial: { 'job-c': 'unloaded' }, envBlocked: DIS })
      const r = await deploy(w, DIS)
      check('🟢 [D] 내려 둔 job 이 unloaded 면 배포가 통과한다', r.ok)
      check('🔴 [D] 내려 둔 job 을 render 조차 하지 않는다', idx(w, 'render:job-c') === -1)
      check('🔴 [D] 내려 둔 job 을 설치하지 않는다',
        w.plists.get('job-c') !== RENDERED('job-c'))
      check('🔴 [D] 내려 둔 job 을 load 하지 않는다', idx(w, 'load:job-c') === -1)
      check('🔴 [D] 이미 내려가 있으면 bootout 하지 않는다', idx(w, 'bootout:job-c') === -1)
      check('🔴 [D] 내려 둔 job 을 unload 하지도 않는다', idx(w, 'unload:job-c') === -1)
      check('🔴 [D] 배포 뒤에도 내려 둔 job 은 unloaded 그대로다',
        w.state.get('job-c') === 'unloaded')
      /**
       * 🔴 **여기가 2026-09-16 실측 결함의 자리다.** 옛 판은 설치본을 그대로 두었고,
       *    로그인·재부팅 때 launchd 가 그 파일을 다시 등록해 job 이 되살아났다.
       */
      check('🔴 [D] 내려 둔 job 의 설치본이 LaunchAgents 에서 사라진다',
        !w.plists.has('job-c'))
      check('🔴 [D] 지우지 않고 보관소로 옮긴다 — 되돌릴 수 있다',
        w.retiredStore.get('job-c') === OLD_PLIST('job-c'))
      // 🔴 활성 job 의 기존 검증은 그대로여야 한다
      check('🔴 [D] 활성 job 은 전부 새 설치본으로 바뀐다',
        ACT.every((l) => w.plists.get(l) === RENDERED(l)))
      check('🔴 [D] 활성 job 은 전부 loaded 다',
        ACT.every((l) => w.state.get(l) === 'loaded'))
      check('🔴 [D] 활성 job 마다 lint 를 거친다',
        ACT.every((l) => idx(w, `lint:${l}`) !== -1))
      check('🔴 [D] offline 게이트는 그대로 돈다',
        idx(w, 'gate:gate1') !== -1 && idx(w, 'gate:gate2') !== -1)
      check('🔴 [D] 격리 게이트도 그대로 돈다', idx(w, 'isolation-gate') !== -1)
      check('🔴 [D] pin·manifest 는 target 으로 간다',
        pinOf(w) === NEXT && manifestSha(w) === NEXT)
    }

    // ② false + loaded + plist 존재 → bootout → unloaded 재확인 → 보관소 이동
    {
      const w = makeWorld({ initial: { 'job-c': 'loaded' }, envBlocked: DIS })
      const r = await deploy(w, DIS)
      check('🟢 [D] 되살아난 job 은 배포가 내리고 계속 간다', r.ok)
      check('🔴 [D] label 기반으로 내린다 — plist 경로에 기대지 않는다',
        idx(w, 'bootout:job-c') !== -1 && idx(w, 'unload:job-c') === -1)
      check('🔴 [D] 내린 뒤 **다시 관측**해서 unloaded 를 확인한다',
        w.state.get('job-c') === 'unloaded')
      check('🔴 [D] 되살아난 job 의 설치본도 보관소로 옮긴다',
        !w.plists.has('job-c') && w.retiredStore.get('job-c') === OLD_PLIST('job-c'))
      check('🔴 [D] 내리면서도 render·install·load 는 하지 않는다',
        idx(w, 'render:job-c') === -1 && idx(w, 'load:job-c') === -1
        && w.plists.get('job-c') !== RENDERED('job-c'))
      check('🔴 [D] 활성 job 은 영향받지 않는다',
        ACT.every((l) => w.state.get(l) === 'loaded' && w.plists.get(l) === RENDERED(l)))
    }

    // ③ false + unloaded + plist 없음 → 옮길 것이 없다. 그대로 통과한다
    {
      const w = makeWorld({
        initial: { 'job-c': 'unloaded' }, envBlocked: DIS, noInstalledPlist: ['job-c'],
      })
      const r = await deploy(w, DIS)
      check('🟢 [D] 내려 둠 + 설치본 없음이면 그대로 통과한다', r.ok)
      check('🔴 [D] 없는 설치본을 옮기려 들지 않는다', idx(w, 'retire:job-c') === -1)
      check('🔴 [D] 보관소에 없던 것을 만들어 넣지 않는다', !w.retiredStore.has('job-c'))
      check('🔴 [D] 그래도 job 은 unloaded 그대로다', w.state.get('job-c') === 'unloaded')
    }

    // ②-b bootout 을 보냈는데도 안 내려가면 **막는다** (fail-closed)
    {
      const w = makeWorld({
        initial: { 'job-c': 'loaded' }, envBlocked: DIS, bootoutNoop: ['job-c'],
      })
      const r = await deploy(w, DIS)
      check('🔴 [D] 내리려 했는데 그대로면 배포를 막는다', !r.ok)
      check('🔴 [D] preflight 에서 막는다 — 되돌릴 것이 없다', r.phase === 'preflight')
      check('🔴 [D] 이유를 DISABLED_JOB_LOADED 로 적는다',
        r.problems.some((x) => x.includes('DISABLED_JOB_LOADED')))
      check('🔴 [D] 명령 반환값이 아니라 **관측한 상태**로 판정한다',
        idx(w, 'bootout:job-c') !== -1 && w.state.get('job-c') === 'loaded')
      check('🔴 [D] 막을 때 코드도 건드리지 않는다 (checkout 0)',
        idx(w, 'checkout:target') === -1)
      check('🔴 [D] 막을 때 설치본을 옮기지 않는다 — 되돌릴 것을 늘리지 않는다',
        w.plists.has('job-c') && !w.retiredStore.has('job-c'))
    }

    /**
     * ⑦ 🔴 **다시 켜면 되돌아온다.** 스위치가 `true` 가 되면 `partitionJobsByEnv` 가
     *    active 로 넘기고, 배포가 **새 plist 를 render·설치·load** 한다.
     *    격리가 되돌릴 수 없는 길이면 그것은 격리가 아니라 폐기다.
     */
    {
      // 🔴 앞선 격리로 설치본이 보관소에 가 있는 상태 그대로에서 시작한다
      const w = makeWorld({ initial: { 'job-c': 'unloaded' }, noInstalledPlist: ['job-c'] })
      const r = await deploy(w, [])
      check('🟢 [D] 다시 켠 뒤 배포가 통과한다', r.ok)
      check('🔴 [D] 새 plist 를 render 한다', idx(w, 'render:job-c') !== -1)
      check('🔴 [D] 보관소의 옛 사본이 아니라 **새 설치본**이 들어간다',
        w.plists.get('job-c') === RENDERED('job-c'))
      check('🔴 [D] 문법 검증을 거친다', idx(w, 'lint:job-c') !== -1)
      check('🔴 [D] load 되어 loaded 가 된다',
        idx(w, 'load:job-c') !== -1 && w.state.get('job-c') === 'loaded')
      check('🔴 [D] 다시 켠 job 을 보관소로 옮기지 않는다', !w.retiredStore.has('job-c'))
    }

    /**
     * ⑧ 🔴 **rollback 이 내려 둔 job 을 되살리면 안 된다.**
     *    배포가 실패하면 활성 job 은 배포 전으로 돌아가야 하지만,
     *    내려 둔 job 까지 돌려놓으면 격리가 배포 실패 한 번에 풀린다.
     */
    {
      const w = makeWorld({ initial: { 'job-c': 'loaded' }, envBlocked: DIS, gateFail: 'gate2' })
      const r = await deploy(w, DIS)
      check('🔴 [D] 게이트 실패로 배포가 멈춘다', !r.ok && r.rollback?.attempted === true)
      check('🔴 [D] rollback 이 내려 둔 job 을 다시 올리지 않는다',
        w.state.get('job-c') === 'unloaded' && idx(w, 'load:job-c') === -1)
      check('🔴 [D] rollback 이 보관소의 사본을 제자리로 되돌리지 않는다',
        !w.plists.has('job-c'))
      check('🔴 [D] 활성 job 은 배포 전 설치본·상태로 돌아간다',
        ACT.every((l) => w.plists.get(l) === OLD_PLIST(l) && w.state.get(l) === 'loaded'))
      check('🔴 [D] 복구가 완전하다', r.rollback?.complete === true)
    }

    /**
     * 🔴 **"옮겼다" 는 말이 아니라 파일로 확인한다.** 배포 끝에 다시 읽어서
     *    아직 그 자리에 있으면 실패다 — 그대로 두면 다음 로그인에 되살아난다.
     */
    {
      const w = makeWorld({
        initial: { 'job-c': 'unloaded' }, envBlocked: DIS, retireNoop: ['job-c'],
      })
      const r = await deploy(w, DIS)
      check('🔴 [D] 옮겼다는 반환값만 믿지 않는다 — 파일이 남으면 실패다', !r.ok)
      check('🔴 [D] post-load 에서 잡는다', r.phase === 'post-load')
      check('🔴 [D] 되살아나는 이유를 적는다',
        r.problems.some((x) => x.includes('LaunchAgents') && x.includes('재부팅')))
    }

    // ③ 관측 불가는 통과시키지 않는다 (fail-closed)
    {
      const w = makeWorld({ initial: { 'job-c': 'unloaded' }, probeUnknown: ['job-c'], envBlocked: DIS })
      const r = await deploy(w, DIS)
      check('🔴 [D] 내려 둔 job 의 상태를 못 보면 통과시키지 않는다', !r.ok)
    }

    // ④ 판정부 — 정본 스위치 이름으로 내려 둔 job 만 갈린다(수집 스위치를 false 로 내린 경우)
    {
      const env: Record<string, string> = {
        SORAN_NAVERCAFE_COLLECT_ENABLED: 'false',
        SORAN_SUPPLY_PROCESS_ENABLED: 'true',
      }
      const part = partitionJobsByEnv({ jobs: RUNTIME_JOBS, env })
      check('🔴 [D] 수집 스위치를 false 로 내리면 수집 job 만 내려 둔 것으로 갈린다',
        part.disabled.length === 1 && part.disabled[0] === COLLECT_JOB_LABEL && part.active.length === 1)
      check('🔴 [D] 내려 둔 job 을 뺀 나머지는 blocker 0 — 배포가 열린다',
        judgeJobEnv({ jobs: part.active, env }).length === 0)
      /** 🔴 `unset` 을 disabled 로 넘기면 "등록만 되고 공급 0" 이 초록이 된다 */
      const unset = { ...env }
      delete unset.SORAN_SUPPLY_PROCESS_ENABLED
      const p2 = partitionJobsByEnv({ jobs: RUNTIME_JOBS, env: unset })
      check('🔴 [D] unset 은 disabled 가 아니다 — 그대로 blocker 로 막힌다',
        p2.disabled.length === 1
        && judgeJobEnv({ jobs: p2.active, env: unset }).length === 1)
      check('🔴 [D] 빈 값도 disabled 가 아니다',
        partitionJobsByEnv({
          jobs: RUNTIME_JOBS, env: { ...env, SORAN_SUPPLY_PROCESS_ENABLED: '' },
        }).disabled.length === 1)
      check('🔴 [D] 오타(FALSEY)는 disabled 가 아니다',
        partitionJobsByEnv({
          jobs: RUNTIME_JOBS, env: { ...env, SORAN_SUPPLY_PROCESS_ENABLED: 'FALSEY' },
        }).disabled.length === 1)
      check('🔴 [D] 대소문자는 가리지 않는다 (False)',
        partitionJobsByEnv({
          jobs: RUNTIME_JOBS, env: { ...env, SORAN_SUPPLY_PROCESS_ENABLED: 'False' },
        }).disabled.length === 2)
      /** 🔴 격리 검사도 같은 계약이어야 한다 — 활성만 loaded 를 요구한다 */
      check('🔴 [D] 활성만 loaded 면 격리 판정이 통과한다',
        judgeLoadedJobs({ loaded: part.active, expected: part.active }).ok)
      check('🔴 [D] 내려 둔 job 이 올라와 있으면 격리 판정이 막는다',
        !judgeLoadedJobs({
          loaded: [...part.active, part.disabled[0]!],
          expected: part.active, disabled: part.disabled,
        }).ok)
    /**
     * 🔴 **로그인·재부팅 재등장** (2026-09-16 실측).
     *    `false` 로 내리고 unload 했는데 이틀 뒤 두 job 이 다시 loaded 였다.
     *    원인은 `~/Library/LaunchAgents` 에 남은 설치 plist 다 —
     *    그 자리에 파일이 있으면 "내려 두었다" 는 다음 로그인까지만 참이다.
     */
    {
      const dis = [COLLECT_JOB_LABEL]
      const files = dis.map((l) => `${l}.plist`)
      const alive = RUNTIME_JOBS.filter((l) => !dis.includes(l)).map((l) => `${l}.plist`)
      check('🟢 [D] 설치본이 보관소로 옮겨졌으면 통과한다',
        judgeDisabledPlists({ agentFiles: alive, rollbackFiles: files, disabled: dis }).ok)
      const back = judgeDisabledPlists({
        agentFiles: [...alive, files[0]!], rollbackFiles: files, disabled: dis,
      })
      check('🔴 [D] plist 가 LaunchAgents 에 재등장하면 격리가 막는다', !back.ok)
      check('🔴 [D] 어느 파일인지 이름으로 적는다',
        back.problems.some((x) => x.includes(files[0]!)))
      check('🔴 [D] 보관본이 없으면 되돌릴 수 없다고 적는다',
        !judgeDisabledPlists({ agentFiles: alive, rollbackFiles: [], disabled: dis }).ok)
      check('🔴 [D] 보관소를 못 읽으면 잔존 여부만 본다',
        judgeDisabledPlists({ agentFiles: alive, disabled: dis }).ok)
      /** 🔴 스위치가 다시 `true` 가 되면 대상에서 저절로 빠진다 — 이름을 박지 않았다 */
      check('🔴 [D] disabled 가 비면 검사할 것이 없다',
        judgeDisabledPlists({ agentFiles: [...alive, ...files], disabled: [] }).ok)
    }

    /** 🔴 특정 job 이름을 판정부에 박지 않았다 — 대상은 언제나 `disabled` 집합이다 */
    {
      const iso = readFileSync('src/lib/runtime-isolation.ts', 'utf-8')
      const dep = readFileSync('src/lib/runtime-deploy.ts', 'utf-8')
      /**
       * 🔴 이름이 **명부와 스위치 표**에 있는 것은 정상이다 — 거기가 정본이다.
       *    막아야 하는 것은 **격리 로직이 특정 label 로 분기하는 것**이다.
       */
      const noLabel = (src: string, from: string, to: string): boolean =>
        !/82cook|navercafe|supply-process/.test(src.slice(src.indexOf(from), src.indexOf(to)))
      check('🔴 [D] 내려 둔 job 판정부가 label 로 분기하지 않는다',
        noLabel(iso, 'export function judgeDisabledPlists', 'function judgeLeftoverPlists'))
      check('🔴 [D] 공통 잔존 plist 판정부도 label 로 분기하지 않는다',
        noLabel(iso, 'function judgeLeftoverPlists', 'export type PathVerdict'))
      check('🔴 [D] 배포기의 내려 둔 job 격리 구간이 label 로 분기하지 않는다',
        noLabel(dep, 'const disabledLoaded: string[] = []', 'const gate = judgeDeploy(')
        && noLabel(dep, '  for (const l of disabled) {\n    if (fx.readInstalledPlist(l) === null)', "steps.push('retire-verified')"))
      check('🔴 [D] 배포 판정부 전체에 실행되는 82cook 분기가 없다',
        !/if\s*\([^)]*82cook/.test(dep) && !/includes\('com\.soransoran\./.test(dep))
      check('🔴 [D] 내려 둔 job 판정은 `disabled` 를 인자로 받는다',
        /judgeDisabledPlists\(input: \{[\s\S]{0,400}?disabled: readonly string\[\]/.test(iso))
    }

      check('🔴 [D] 내려 둔 job 이 빠져 있는 것은 실패가 아니다',
        judgeLoadedJobs({ loaded: part.active, expected: part.active, disabled: part.disabled }).ok)
    }

    // ⑤ 🔴 배포 전체에서 **82cook 쪽으로 나가는 요청이 0** 이다
    {
      const w = makeWorld({ initial: { 'job-c': 'unloaded' }, envBlocked: DIS })
      const r = await deploy(w, DIS)
      check('🟢 [D] 배포는 성공하고', r.ok)
      /**
       * 🔴 **격리 말고는 아무것도 하지 않는다.** 실행 기록에 남아도 되는 것은
       *    내리기(`bootout`)와 설치본 옮기기(`retire`) 둘뿐이다 —
       *    render·install·load·unload 는 하나도 없어야 한다.
       */
      check('🔴 [D] 실행 기록에 내려 둔 job 의 render·install·load 가 0 이다',
        w.order.every((x) => !/^(render|load|write-plist|lint|unload):job-c$/.test(x)))
      check('🔴 [D] 남는 것은 격리 흔적뿐이다',
        w.order.filter((x) => x.endsWith(':job-c'))
          .every((x) => x.startsWith('bootout:') || x.startsWith('retire:')))
    }
  }

  /** 🔴 판정부 — `unset` 과 `false` 를 구분해 적는다. 다음에 할 일이 다르다 */
  {
    const JOBS5 = [...RUNTIME_JOBS]
    const full: Record<string, string> = {}
    for (const l of JOBS5) {
      const k = JOB_ENV_REQUIREMENTS[l]
      if (k !== undefined) full[k] = 'true'
    }
    check('🟢 [E] 5개 job 의 스위치가 전부 true 면 blocker 0',
      judgeJobEnv({ jobs: JOBS5, env: full }).length === 0)
    /** 🔴 실측 상태 그대로 — 처리기 스위치만 unset */
    const measured = { ...full }
    delete measured.SORAN_SUPPLY_PROCESS_ENABLED
    const b = judgeJobEnv({ jobs: JOBS5, env: measured })
    check('🔴 [E] 실측(.env.local)에서 처리기 스위치가 blocker 로 잡힌다',
      b.length === 1 && b[0]!.key === 'SORAN_SUPPLY_PROCESS_ENABLED')
    check('🔴 [E] unset 이라고 적는다', b[0]!.detail.includes('unset'))
    const off = { ...full, SORAN_SUPPLY_PROCESS_ENABLED: 'false' }
    const b2 = judgeJobEnv({ jobs: JOBS5, env: off })
    check('🔴 [E] false 는 unset 과 다르게 적는다',
      b2.length === 1 && b2[0]!.detail.includes('false') && !b2[0]!.detail.includes('unset'))
    check('🔴 [E] 빈 값도 막는다',
      judgeJobEnv({ jobs: JOBS5, env: { ...full, SORAN_SUPPLY_PROCESS_ENABLED: '' } }).length === 1)
    check('🔴 [E] 같은 스위치를 쓰는 두 job 은 한 줄로만 적는다', (() => {
      const noNaver = { ...full }
      delete noNaver.SORAN_NAVERCAFE_COLLECT_ENABLED
      return judgeJobEnv({ jobs: JOBS5, env: noNaver }).length === 1
    })())
    check('🔴 [E] 5개 job 전부 필요한 스위치가 정의돼 있다',
      JOBS5.every((l) => JOB_ENV_REQUIREMENTS[l] !== undefined))
    /** 🔴 퇴역 job 의 스위치는 요구하지 않는다 — 그 job 은 없어질 것이다 */
    check('🔴 [E] 퇴역 job 의 스위치를 요구하지 않는다',
      !Object.values(JOB_ENV_REQUIREMENTS).includes('SORAN_SUPPLY_AUTOPILOT_ENABLED'))
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [Q] **배포 동안만 멈추는 발행 러너** — 사람이 예약 시각을 피해 기다리던 병목
  //
  //    2026-09-20 실측: `com.soransoran.original-post-runner` 는 공급 job 이 아니지만
  //    같은 runtime 작업 트리에서 돈다. 그런데 배포의 관측·정지·복구 어디에도 없어,
  //    16:10 발행 슬롯이 checkout·npm ci 중에 뜨면 **반쯤 바뀐 트리**를 읽을 수 있었다.
  //    그때는 사람이 시각을 보고 기다려서 피했다.
  //
  //    🔴 배포가 이 job 에 하는 일은 **잠시 내렸다 그대로 되올리는 것뿐**이다 —
  //       render ✗ · write ✗ · retire ✗ · env 판정 ✗.
  // ─────────────────────────────────────────────────────────
  {
    // ── ① 돌고 있으면 아무것도 건드리지 않고 멈춘다 ──
    {
      const w = makeWorld({ running: [QJOB] })
      const r = await deploy(w)
      check('🔴 [Q] 발행 러너가 돌고 있으면 배포하지 않는다', !r.ok && r.phase === 'preflight')
      check('🔴 [Q] 🔴 **write 0** — plist 를 건드리지 않았다', countOf(w, `write-plist:${QJOB}`) === 0)
      check('🔴 [Q] 🔴 **unload 0** — 돌고 있는 회차를 자르지 않았다',
        idx(w, `unload:${QJOB}`) === -1 && !r.steps.includes(`quiesce-unload:${QJOB}`))
      check('🔴 [Q] 🔴 **checkout 0** — 코드도 그대로다', idx(w, 'checkout:target') === -1)
      check('🔴 [Q] 발행 러너는 그대로 loaded 다', w.state.get(QJOB) === 'loaded')
    }

    // ── ② loaded 지만 idle 이면 checkout 전에 내리고, 성공 후 되올린다 ──
    {
      const w = makeWorld()
      const r = await deploy(w)
      check('🟢 [Q] 정상 배포가 통과한다', r.ok, )
      check('🔴 [Q] 🔴 **checkout 전에 내려간다**',
        r.steps.includes(`quiesce-unload:${QJOB}`)
        && idx(w, `unload:${QJOB}`) !== -1
        && idx(w, `unload:${QJOB}`) < idx(w, 'checkout:target'))
      check('🔴 [Q] 🔴 **성공 뒤 다시 올라온다**', w.state.get(QJOB) === 'loaded')
      check('🔴 [Q] 되올린 단계가 기록에 남는다', r.steps.includes('quiesce-restored'))
      check('🔴 [Q] 🔴 **성공 배포에서도 plist 를 render·write 하지 않는다**',
        countOf(w, `render:${QJOB}`) === 0 && countOf(w, `write-plist:${QJOB}`) === 0)
      check('🔴 [Q] 🔴 **퇴역시키지도 않는다**',
        countOf(w, `retire:${QJOB}`) === 0 && countOf(w, `remove-plist:${QJOB}`) === 0)
      check('🔴 [Q] 🔴 **plist 원문이 배포 전과 같다**', w.plists.get(QJOB) === OLD_PLIST(QJOB))
      check('🔴 [Q] 🔴 **되올린 인자가 설치본과 같다**',
        sameArgs(PARSE_ARGS(w.plists.get(QJOB)!), w.fx.loadedConfig(QJOB).args))
      check('🔴 [Q] 🔴 **WorkingDirectory 가 runtime 을 가리킨다**',
        w.fx.loadedConfig(QJOB).workingDirectory === RTDIR)
    }

    // ── ③ 원래 내려가 있었으면 끝까지 내려가 있다 ──
    {
      const w = makeWorld({ initial: { [QJOB]: 'unloaded' } })
      const r = await deploy(w)
      check('🟢 [Q] 원래 내려가 있어도 배포는 통과한다', r.ok)
      check('🔴 [Q] 🔴 **내리지도 올리지도 않는다**',
        idx(w, `unload:${QJOB}`) === -1 && idx(w, `load:${QJOB}`) === -1
        && !r.steps.includes(`quiesce-unload:${QJOB}`))
      check('🔴 [Q] 🔴 **끝까지 unloaded 다** — 배포가 운영 상태를 바꾸지 않는다',
        w.state.get(QJOB) === 'unloaded')
      check('🔴 [Q] 🔴 **그 경우에도 plist 원문이 그대로다**',
        w.plists.get(QJOB) === OLD_PLIST(QJOB))
    }
    // 🔴 원래 unloaded 였는데 배포 중에 올라오면 성공으로 보고하지 않는다
    {
      const w = makeWorld({ initial: { [QJOB]: 'unloaded' }, loadEffect: { [QJOB]: 'loaded' } })
      w.state.set(QJOB, 'unloaded')
      const r = await deploy(w)
      // 🔴 fixture 로는 "배포가 올리는" 경로가 없다 — 그래서 정상 통과가 맞다
      check('🟢 [Q] 배포가 원래 내려가 있던 job 을 올리지 않는다', r.ok && w.state.get(QJOB) === 'unloaded')
    }

    // ── ④ unload 가 안 되면 checkout 0 ──
    {
      const w = makeWorld({ unloadEffect: { [QJOB]: 'keep' } })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **내려가지 않으면 배포하지 않는다**', !r.ok && r.phase === 'unload')
      check('🔴 [Q] 🔴 **checkout 0 · write 0**',
        idx(w, 'checkout:target') === -1 && countOf(w, `write-plist:${QJOB}`) === 0)
      check('🔴 [Q] 원래 loaded 였던 것은 되돌아온다', w.state.get(QJOB) === 'loaded')
    }
    {
      const w = makeWorld({ probeUnknown: [QJOB] })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **상태를 모르면 통과시키지 않는다(fail-closed)**',
        !r.ok && idx(w, 'checkout:target') === -1)
    }

    /**
     * ── ⑤ preflight 와 unload 사이에 시작한 회차 ──
     *
     * 🔴 **첫 unload 바로 앞**에서 잡아야 한다. `launchctl` 은 내려간 job 을
     *    running 으로 보고하지 않으므로, 재관측이 unload 뒤에 있으면 이 시험이 FAIL 한다.
     */
    {
      const w = makeWorld({ runningLater: [QJOB] })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **첫 unload 앞의 재관측이 그 틈을 잡는다**',
        !r.ok && r.phase === 'pre-unload-recheck')
      check('🔴 [Q] 🔴 **unload 0 · write 0 · checkout 0** — 아무것도 바뀌지 않았다',
        idx(w, `unload:${QJOB}`) === -1 && idx(w, 'bootout:') === -1
        && countOf(w, `write-plist:${QJOB}`) === 0 && idx(w, 'checkout:target') === -1)
      check('🔴 [Q] 발행 러너는 그대로 loaded 다', w.state.get(QJOB) === 'loaded')
      check('🔴 [Q] 🔴 **재관측이 어떤 unload 보다 앞이다**', (() => {
        const re = r.steps.indexOf('pre-unload-recheck')
        const firstUnload = r.steps.findIndex((x) => x.startsWith('unload:') || x.startsWith('quiesce-unload:'))
        return re !== -1 && (firstUnload === -1 || re < firstUnload)
      })())
    }
    {
      const w = makeWorld({ runningUnknownLater: [QJOB] })
      const r = await deploy(w)
      check('🔴 [Q] 재관측에서 알 수 없으면 멈춘다(fail-closed)',
        !r.ok && r.phase === 'pre-unload-recheck'
        && idx(w, `unload:${QJOB}`) === -1 && idx(w, 'checkout:target') === -1)
    }

    // ── ⑥ 실패하면 loaded 상태와 plist 원문이 배포 전으로 ──
    for (const [name, fault] of [
      ['checkout 실패', { checkout: true }],
      ['offline 게이트 실패', { gateFail: 'gate2' }],
    ] as const) {
      const w = makeWorld(fault)
      const r = await deploy(w)
      check(`🔴 [Q] ${name} 이면 배포가 멈춘다`, !r.ok)
      check(`🔴 [Q] 🔴 **${name} 뒤 발행 러너가 원래대로 loaded 다**`,
        w.state.get(QJOB) === 'loaded', )
      check(`🔴 [Q] ${name} 뒤에도 plist 원문이 그대로다`, w.plists.get(QJOB) === OLD_PLIST(QJOB))
      check(`🔴 [Q] ${name} 복구가 완전하다`, r.rollback?.complete === true,
      )
    }

    // ── ⑥-b 🔴 사후 상태를 **값으로** 확인한다 — "안 건드렸다" 를 말로 적지 않는다 ──
    {
      const w = makeWorld({ initial: { [QJOB]: 'unloaded' }, quiesceDrift: 'loaded' })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **원래 unloaded 였는데 배포 뒤 loaded 면 실패다**',
        !r.ok && r.phase === 'quiesce-restore')
    }
    {
      const w = makeWorld({ initial: { [QJOB]: 'unloaded' }, quiesceDrift: 'plist' })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **원래 unloaded 였는데 plist 원문이 바뀌면 실패다**',
        !r.ok && r.phase === 'quiesce-restore')
    }
    {
      const w = makeWorld({ initial: { [QJOB]: 'unloaded' }, quiesceDrift: 'unknown' })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **사후 상태를 모르면 통과시키지 않는다(fail-closed)**',
        !r.ok && r.phase === 'quiesce-restore')
    }
    {
      const w = makeWorld({ quiesceDrift: 'plist' })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **원래 loaded 였을 때도 plist 원문이 바뀌면 실패다**',
        !r.ok && r.phase === 'quiesce-restore')
    }

    // ── ⑦ 되올렸는데 설정이 설치본과 다르면 성공으로 보고하지 않는다 ──
    {
      const w = makeWorld({ wdMismatch: true })
      const r = await deploy(w)
      check('🔴 [Q] 🔴 **WorkingDirectory 가 설치본과 다르면 실패다**',
        !r.ok && r.phase === 'quiesce-restore')
    }

    // ── ⑧ 공급 job 계약은 그대로다 ──
    check('🔴 [Q] 🔴 **발행 러너를 RUNTIME_JOBS 에 넣지 않았다**',
      !RUNTIME_JOBS.includes(PUBLISH_RUNNER_LABEL) && RUNTIME_JOBS.length === 2)
    check('🔴 [Q] 🔴 **퇴역 job 으로 취급하지 않는다**', !RETIRED_JOBS.includes(PUBLISH_RUNNER_LABEL))
    // 🔴 12-14 밤 NOGO — 배포 틈의 「따라잡는 job」은 발행 · 감사 · 댓글 템플릿 label 그대로다(`src/lib/night-deploy.ts` CATCHUP_TICK_LABELS)
    check('🔴 [Q] 배포 틈의 따라잡는 job = 발행 · 감사 · 댓글 템플릿 label',
      [PUBLISH_RUNNER_LABEL, AUDIT_RUNNER_LABEL, COMMENT_RUNNER_LABEL].map((l) => l.replace(/^com\.soransoran\./, '')).sort().join(',')
        === [...CATCHUP_TICK_LABELS].sort().join(','))
    check('🔴 [Q] 🔴 **활성화 스위치를 요구하지 않는다**',
      !Object.keys(JOB_ENV_REQUIREMENTS).includes(PUBLISH_RUNNER_LABEL))
    check('🔴 [Q] 🔴 **label 을 새로 적지 않고 정본을 쓴다**', (() => {
      const src = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
      return /import \{ DEPLOY_QUIESCE_JOBS \} from '\.\/lib\/runtime-quiesce-jobs'/.test(src)
        && /QUIESCE_JOBS: readonly string\[\] = DEPLOY_QUIESCE_JOBS\n/.test(src)
        && /quiesceJobs: QUIESCE_JOBS/.test(src)
        && /\.\.\.QUIESCE_JOBS\]/.test(src)
        && !/'com\.soransoran\.original-post-runner'/.test(src)
        && !/'com\.soransoran\.auto-ready-audit'/.test(src)
    })())
    check('🔴 [Q] 🔴 **잠시 멈출 job 정본 = 발행·감사·댓글·복구·단계 controller·ops shadow observer**',
      DEPLOY_QUIESCE_JOBS.length === 6 && DEPLOY_QUIESCE_JOBS.includes(PUBLISH_RUNNER_LABEL)
      && DEPLOY_QUIESCE_JOBS.includes(OPS_SHADOW_OBSERVER_LABEL) && !RUNTIME_JOBS.includes(OPS_SHADOW_OBSERVER_LABEL)
      && DEPLOY_QUIESCE_JOBS.includes(AUDIT_RUNNER_LABEL) && DEPLOY_QUIESCE_JOBS.includes(COMMENT_RUNNER_LABEL)
      && DEPLOY_QUIESCE_JOBS.includes(RUNNER_RECOVER_LABEL)
      && DEPLOY_QUIESCE_JOBS.includes(STAGE_CONTROLLER_LABEL))
    check('🔴 [Q] 🔴 **무인 댓글 루프도 공급·퇴역·스위치 목록 밖이다** — 설치는 선택이다',
      !RUNTIME_JOBS.includes(COMMENT_RUNNER_LABEL) && !RETIRED_JOBS.includes(COMMENT_RUNNER_LABEL)
      && !Object.keys(JOB_ENV_REQUIREMENTS).includes(COMMENT_RUNNER_LABEL))
    check('🔴 [Q] 무인 댓글 루프 label 을 배포기에 다시 적지 않는다',
      !/'com\.soransoran\.persona-comment-runner'/.test(readFileSync('scripts/runtime-deploy.mts', 'utf-8')))
    check('🔴 [Q] 🔴 **감사 러너도 공급·퇴역·스위치 목록 밖이다**',
      !RUNTIME_JOBS.includes(AUDIT_RUNNER_LABEL) && !RETIRED_JOBS.includes(AUDIT_RUNNER_LABEL)
      && !Object.keys(JOB_ENV_REQUIREMENTS).includes(AUDIT_RUNNER_LABEL))
    check('🔴 [Q] 🔴 **매거진 job 은 대상이 아니다** — 다른 runtime 을 쓴다', (() => {
      const src = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
      return !/magazine/.test(src)
    })())
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [QA] **자동 READY 감사 러너도 배포 동안 멈춘다** (2026-09-28)
  //
  //    `com.soransoran.auto-ready-audit` 는 같은 runtime 트리에서 30분마다 깬다. 앞선 배포는
  //    이 label 을 관측·정지·복구 어디에도 넣지 않았다 — checkout 중에 회차가 뜨면 반쯤 바뀐 트리로
  //    감사 행을 쓴다. 🔴 **설치는 선택이다** — 설치되지 않았으면 배포 뒤에도 설치되지 않아야 한다.
  //
  //    🔴 여기서는 **배포기가 쓰는 정본 목록(`DEPLOY_QUIESCE_JOBS`)** 으로 돌린다.
  //       목록에서 감사 label 을 빼면 아래가 곧바로 빨개진다.
  // ─────────────────────────────────────────────────────────
  {
    const noAuditTouch = (w: World): boolean =>
      countOf(w, `unload:${AJOB}`) === 0 && countOf(w, `load:${AJOB}`) === 0
      && countOf(w, `bootout:${AJOB}`) === 0 && countOf(w, `render:${AJOB}`) === 0
      && countOf(w, `write-plist:${AJOB}`) === 0 && countOf(w, `remove-plist:${AJOB}`) === 0
      && countOf(w, `retire:${AJOB}`) === 0

    // ── ① 미설치(지금 운영) — 배포는 통과하고 감사 러너는 **끝까지 미설치**다 ──
    {
      const w = makeWorld({ audit: 'absent' })
      const r = await deploy(w, [], RQ)
      check('🟢 [QA] 감사 러너 미설치여도 배포가 통과한다', r.ok)
      check('🔴 [QA] 🔴 **미설치 → 끝까지 미설치 · unloaded** — 배포가 설치하지 않는다',
        !w.plists.has(AJOB) && w.state.get(AJOB) === 'unloaded')
      check('🔴 [QA] 🔴 **미설치 → unload·load·render·write·retire 0**', noAuditTouch(w))
      check('🔴 [QA] 발행 러너는 여전히 내렸다 되올린다(같은 목록)',
        r.steps.includes(`quiesce-unload:${PUBLISH_RUNNER_LABEL}`) && w.state.get(PUBLISH_RUNNER_LABEL) === 'loaded')
      /** 🔴 (2026-09-28) 무인 댓글 루프도 **배포기가 쓰는 같은 목록**으로 내렸다 되올린다 — 설치본은 건드리지 않는다 */
      check('🔴 [QA] 무인 댓글 루프도 checkout 전에 내리고 뒤에 같은 설치본으로 되올린다',
        r.steps.includes(`quiesce-unload:${COMMENT_RUNNER_LABEL}`)
        && idx(w, `unload:${COMMENT_RUNNER_LABEL}`) !== -1 && idx(w, `unload:${COMMENT_RUNNER_LABEL}`) < idx(w, 'checkout:target')
        && w.state.get(COMMENT_RUNNER_LABEL) === 'loaded'
        && w.plists.get(COMMENT_RUNNER_LABEL) === OLD_PLIST(COMMENT_RUNNER_LABEL)
        && countOf(w, `render:${COMMENT_RUNNER_LABEL}`) === 0 && countOf(w, `write-plist:${COMMENT_RUNNER_LABEL}`) === 0)
    }

    // ── ② 설치·loaded — checkout 전에 내리고, 성공 뒤 **같은 설치본으로** 되올린다 ──
    {
      const w = makeWorld({ audit: 'loaded' })
      const r = await deploy(w, [], RQ)
      check('🟢 [QA] 감사 러너 설치·loaded 여도 배포가 통과한다', r.ok)
      check('🔴 [QA] 🔴 **checkout 전에 감사 러너가 내려간다**',
        r.steps.includes(`quiesce-unload:${AJOB}`)
        && idx(w, `unload:${AJOB}`) !== -1 && idx(w, `unload:${AJOB}`) < idx(w, 'checkout:target'))
      check('🔴 [QA] 🔴 **성공 뒤 감사 러너가 다시 loaded 다**', w.state.get(AJOB) === 'loaded')
      check('🔴 [QA] 🔴 **plist 원문이 배포 전과 같다 · render·write·retire 0**',
        w.plists.get(AJOB) === OLD_PLIST(AJOB) && countOf(w, `render:${AJOB}`) === 0
        && countOf(w, `write-plist:${AJOB}`) === 0 && countOf(w, `retire:${AJOB}`) === 0)
      check('🔴 [QA] 🔴 **되올린 인자가 설치본과 같다 · WD 는 runtime**',
        sameArgs(PARSE_ARGS(w.plists.get(AJOB)!), w.fx.loadedConfig(AJOB).args)
        && w.fx.loadedConfig(AJOB).workingDirectory === RTDIR)
      check('🔴 [QA] 되올림은 격리 검사보다 앞이다',
        idx(w, `load:${AJOB}`) !== -1 && idx(w, `load:${AJOB}`) < idx(w, 'isolation-gate'))
    }

    // ── ③ 설치됐지만 unloaded — 그대로 둔다 (올리지 않는다) ──
    {
      const w = makeWorld({ audit: 'installed-unloaded' })
      const r = await deploy(w, [], RQ)
      check('🟢 [QA] 설치·unloaded 여도 배포가 통과한다', r.ok)
      check('🔴 [QA] 🔴 **원래 unloaded → 끝까지 unloaded · plist 그대로 · load 0**',
        w.state.get(AJOB) === 'unloaded' && w.plists.get(AJOB) === OLD_PLIST(AJOB) && noAuditTouch(w))
    }

    // ── ④ 🔴 반례: 감사 회차가 돌고 있다 — 배포가 겹치지 않는다 (기존 정책: 멈춘다) ──
    {
      const w = makeWorld({ audit: 'loaded', running: [AJOB] })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **감사 회차가 돌고 있으면 배포하지 않는다**',
        !r.ok && r.phase === 'preflight' && r.problems.some((p) => p.includes(AJOB) || p.includes('실행 중')))
      check('🔴 [QA] 🔴 **그때 unload 0 · checkout 0 · write 0 — 도는 회차를 자르지 않았다**',
        idx(w, 'unload:') === -1 && idx(w, 'checkout:target') === -1 && idx(w, 'write-plist:') === -1)
      check('🔴 [QA] 감사 러너는 그대로 loaded 다', w.state.get(AJOB) === 'loaded')
    }
    {
      // 🔴 preflight 뒤·첫 unload 앞에 시작한 감사 회차
      const w = makeWorld({ audit: 'loaded', runningLater: [AJOB] })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **preflight 뒤에 시작한 감사 회차도 첫 unload 앞에서 잡는다**',
        !r.ok && r.phase === 'pre-unload-recheck'
        && idx(w, 'unload:') === -1 && idx(w, 'checkout:target') === -1)
    }
    // ── 🔴 [QO] 배포 겹침 — ops shadow observer(reader · 권위 0)의 quiesce 주인은 runtime:deploy 다 ──
    {
      const OBS = OPS_SHADOW_OBSERVER_LABEL
      check('🔴 [QO] observer 는 배포 quiesce 의 reader 다 — writer 목록 밖', RQ.includes(OBS)
        && DEPLOY_QUIESCE_READER_JOBS.includes(OBS) && !DEPLOY_QUIESCE_WRITER_JOBS.includes(OBS))
      const busy = makeWorld({ running: [OBS] })
      const rb = await deploy(busy, [], RQ)
      check('🔴 [QO] observer tick 이 돌고 있으면 배포하지 않는다 — unload · checkout · write 0(반쯤 바뀐 트리를 읽게 하지 않는다)',
        !rb.ok && rb.phase === 'preflight' && idx(busy, 'unload:') === -1 && idx(busy, 'checkout:target') === -1
        && idx(busy, 'write-plist:') === -1 && busy.state.get(OBS) === 'loaded')
      const late = makeWorld({ runningLater: [OBS] })
      const rl = await deploy(late, [], RQ)
      check('🔴 [QO] preflight 뒤 첫 unload 앞에 시작한 observer tick 도 잡는다', !rl.ok && rl.phase === 'pre-unload-recheck'
        && idx(late, 'unload:') === -1 && idx(late, 'checkout:target') === -1)
      const idle = makeWorld()
      const ri = await deploy(idle, [], RQ)
      check('🟢 [QO] idle observer — checkout 전에 내리고 성공 뒤 그대로 되올린다 · 설치본 write 0(배포가 설치 · 교체하지 않는다)',
        ri.ok && ri.steps.includes(`quiesce-unload:${OBS}`) && idx(idle, `unload:${OBS}`) < idx(idle, 'checkout:target')
        && idle.state.get(OBS) === 'loaded' && countOf(idle, `write-plist:${OBS}`) === 0)
      if (!ri.ok) console.log(`      [QO] idle 배포 실패: ${ri.problems.join(' · ')}`)
      // 🔴 원래 상태 복원 — 설치본은 있는데 unloaded 면 끝까지 unloaded · 미설치면 끝까지 미설치(배포가 설치 · load 하지 않는다)
      const parked = makeWorld({ initial: { [OBS]: 'unloaded' } })
      const rp = await deploy(parked, [], RQ)
      check('🔴 [QO] 원래 unloaded observer → 배포 뒤에도 unloaded · load 0 · write 0', rp.ok && parked.state.get(OBS) === 'unloaded'
        && idx(parked, `load:${OBS}`) === -1 && countOf(parked, `write-plist:${OBS}`) === 0)
      const absent = makeWorld({ noInstalledPlist: [OBS], initial: { [OBS]: 'unloaded' } })
      const ra = await deploy(absent, [], RQ)
      check('🔴 [QO] 미설치 observer → 배포 뒤에도 미설치 · unloaded · 손댐 0(code-only merge 의 배포가 설치하지 않는다)', ra.ok
        && absent.state.get(OBS) === 'unloaded' && !absent.plists.has(OBS) && idx(absent, `load:${OBS}`) === -1 && countOf(absent, `write-plist:${OBS}`) === 0)
    }
    {
      const w = makeWorld({ audit: 'loaded', probeUnknown: [AJOB] })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 감사 러너 상태를 모르면 배포하지 않는다(fail-closed)',
        !r.ok && idx(w, 'checkout:target') === -1)
    }

    // ── ⑤ 내려가지 않으면 checkout 0 · 원래대로 ──
    {
      const w = makeWorld({ audit: 'loaded', unloadEffect: { [AJOB]: 'keep' } })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **감사 러너가 내려가지 않으면 checkout 0**',
        !r.ok && r.phase === 'unload' && idx(w, 'checkout:target') === -1)
      check('🔴 [QA] 그때도 감사 러너·발행 러너가 loaded 다',
        w.state.get(AJOB) === 'loaded' && w.state.get(PUBLISH_RUNNER_LABEL) === 'loaded')
    }

    // ── ⑥ 실패 → rollback 이 **배포 전 상태 그대로** 되돌린다 (설치·미설치 둘 다) ──
    for (const [name, fault] of [
      ['checkout 실패', { checkout: true }],
      ['offline 게이트 실패', { gateFail: 'gate2' }],
      ['격리 검사 실패', { isolation: true }],
    ] as const) {
      {
        const w = makeWorld({ ...fault, audit: 'loaded' })
        const r = await deploy(w, [], RQ)
        check(`🔴 [QA] ${name} → 배포 멈춤 · rollback 완전`, !r.ok && r.rollback?.complete === true)
        check(`🔴 [QA] 🔴 **${name} 뒤 감사 러너가 원래대로 loaded · plist 그대로**`,
          w.state.get(AJOB) === 'loaded' && w.plists.get(AJOB) === OLD_PLIST(AJOB))
        check(`🔴 [QA] ${name} 뒤 감사 러너 인자가 설치본 그대로`,
          sameArgs(PARSE_ARGS(OLD_PLIST(AJOB)), w.fx.loadedConfig(AJOB).args))
      }
      {
        const w = makeWorld({ ...fault, audit: 'absent' })
        const r = await deploy(w, [], RQ)
        check(`🔴 [QA] 🔴 **${name} · 미설치 → rollback 뒤에도 미설치 · unloaded · 손댐 0**`,
          !r.ok && r.rollback?.complete === true && !w.plists.has(AJOB)
          && w.state.get(AJOB) === 'unloaded' && noAuditTouch(w))
      }
      {
        const w = makeWorld({ ...fault, audit: 'installed-unloaded' })
        const r = await deploy(w, [], RQ)
        check(`🔴 [QA] ${name} · 설치·unloaded → rollback 뒤에도 unloaded · plist 그대로`,
          !r.ok && r.rollback?.complete === true && w.state.get(AJOB) === 'unloaded'
          && w.plists.get(AJOB) === OLD_PLIST(AJOB))
      }
    }

    // ── ⑦ 🔴 "설치하지 않았다" 를 값으로 확인한다 — 배포 중 누가 깔면 성공으로 적지 않는다 ──
    {
      const w = makeWorld({ audit: 'absent', quiesceDrift: 'plist', quiesceDriftJob: AJOB })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **미설치였는데 배포 뒤 설치본이 생기면 실패다**', !r.ok && r.phase === 'quiesce-restore')
    }
    {
      const w = makeWorld({ audit: 'absent', quiesceDrift: 'loaded', quiesceDriftJob: AJOB })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **미설치였는데 배포 뒤 loaded 면 실패다**', !r.ok && r.phase === 'quiesce-restore')
    }
    {
      const w = makeWorld({ audit: 'loaded', quiesceDrift: 'plist', quiesceDriftJob: AJOB })
      const r = await deploy(w, [], RQ)
      check('🔴 [QA] 🔴 **loaded 였는데 배포 중 설치본이 바뀌면 실패다**', !r.ok && r.phase === 'quiesce-restore')
    }
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [QI] **감사 러너 격리 판정** — 설치됐으면 경로·인자·원문·loaded·SHA 를 값으로 본다 (2026-09-28)
  //
  //    앞선 격리 검사는 이 label 을 전혀 보지 않았다(`judgeLoadedJobs` 는 여분 label 을 문제 삼지 않는다).
  //    누가 개발 트리 경로로 다시 깔거나, 템플릿이 바뀐 뒤 옛 설치본이 돌아도 잡는 게이트가 없었다.
  // ─────────────────────────────────────────────────────────
  {
    const NPX = '/Users/x/.nvm/versions/node/v24.14.0/bin/npx'
    const AGENT_PLIST = `/Users/x/Library/LaunchAgents/${AJOB}.plist`
    const argsFor = (root: string): string[] => [NPX, 'tsx', `${root}/scripts/auto-ready-audit.mts`, '--apply']
    const xmlFor = (root: string, wd: string = root): string =>
      `<plist><key>Label</key><string>${AJOB}</string>`
      + `<key>ProgramArguments</key><array>${argsFor(root).map((a) => `<string>${a}</string>`).join('')}</array>`
      + `<key>WorkingDirectory</key><string>${wd}</string></plist>`
    const auditPrint = (o: { path?: string; args?: readonly string[]; wd?: string } = {}): string =>
      `gui/501/${AJOB} = {\n`
      + '\tactive count = 0\n'
      + `\tpath = ${o.path ?? AGENT_PLIST}\n`
      + '\ttype = LaunchAgent\n'
      + '\tstate = not running\n\n'
      + `\tprogram = ${NPX}\n`
      + '\targuments = {\n'
      + (o.args ?? argsFor(RTDIR)).map((a) => `\t\t${a}\n`).join('')
      + '\t}\n\n'
      + `\tworking directory = ${o.wd ?? RTDIR}\n\n`
      + '\tstdout path = /Users/x/Library/Logs/soransoran/auto-ready-audit.log\n'
      + '\tstderr path = /Users/x/Library/Logs/soransoran/auto-ready-audit-error.log\n'
      + '}\n'
    type In = Parameters<typeof judgeOptionalRuntimeJob>[0]
    const base = (o: Partial<In> = {}): In => ({
      label: AJOB, expectedPlistPath: AGENT_PLIST,
      installedXml: xmlFor(RTDIR), installedArgs: argsFor(RTDIR), installedWorkingDirectory: RTDIR,
      state: 'loaded', loadedPlistPath: parseLaunchctlPlistPath(auditPrint()),
      loaded: parseLaunchctlPrint(auditPrint()), expectedXml: xmlFor(RTDIR),
      runtimeRoot: RTDIR, devRoots: [DEVDIR], runtimeHead: PREV, pinnedSha: PREV, programTrackedAtHead: true,
      ...o,
    })
    const j = (o: Partial<In> = {}) => judgeOptionalRuntimeJob(base(o))

    check('🔴 [QI] 파서가 plist 경로만 뽑는다 (stdout/stderr path 는 아니다)',
      parseLaunchctlPlistPath(auditPrint()) === AGENT_PLIST && parseLaunchctlPlistPath(null) === null)
    check('🟢 [QI] 설치·loaded · 전부 runtime 과 같으면 통과', j().ok && j().installed)

    // ── 미설치 ──
    const absent = j({ installedXml: null, installedArgs: [], installedWorkingDirectory: null, state: 'unloaded', loadedPlistPath: null, loaded: parseLaunchctlPrint(null), expectedXml: null })
    check('🟢 [QI] 🔴 **미설치 + unloaded → 통과(필수 아님)**', absent.ok && !absent.installed)
    check('🔴 [QI] 미설치도 **보고한다** — 조용히 넘기지 않는다', absent.notes.some((n) => n.includes('필수 아님')))
    check('🟢 [QI] 미설치면 runtime SHA 가 어긋나도 이 판정은 막지 않는다(SHA 는 따로 본다)',
      judgeOptionalRuntimeJob({ ...base(), installedXml: null, installedArgs: [], installedWorkingDirectory: null, state: 'unloaded', runtimeHead: NEXT }).ok)

    // ── 🔴 loaded 상태 대조 ──
    check('🔴 [QI] 🔴 **설치본 없이 loaded → 실패** (다른 자리 plist 로 올라와 있다)',
      !j({ installedXml: null, installedArgs: [], installedWorkingDirectory: null, loadedPlistPath: `${DEVDIR}/ops/${AJOB}.plist` }).ok)
    {
      const v = j({ state: 'unloaded', loadedPlistPath: null, loaded: parseLaunchctlPrint(null) })
      check('🔴 [QI] 🔴 **설치본은 있는데 unloaded → 실패** (다음 로그인에 등록된다) · 사유가 loaded 상태다',
        !v.ok && v.problems.some((p) => p.includes('loaded 가 아니다')))
    }
    check('🔴 [QI] 🔴 **관측 unknown → 실패(fail-closed)** — 미설치여도',
      !j({ state: 'unknown' }).ok && !j({ state: 'unknown', installedXml: null }).ok)

    // ── 🔴 설치 경로 대조 ──
    {
      const v = j({ loadedPlistPath: `${DEVDIR}/docs/operations/launchd/${AJOB}.plist` })
      check('🔴 [QI] 🔴 **실제 load 된 plist 가 정본 자리가 아니면 실패** (원문·인자가 같아도)',
        !v.ok && v.problems.some((p) => p.includes('정본 자리가 아니다')))
    }
    check('🔴 [QI] load 된 plist 경로를 못 읽으면 실패', !j({ loadedPlistPath: null }).ok)

    // ── 🔴 runtime 경로 · SHA 대조 ──
    {
      const v = j({ runtimeHead: NEXT })
      check('🔴 [QI] 🔴 **runtime HEAD ≠ 고정 SHA → 실패**', !v.ok && v.problems.some((p) => p.includes('고정 SHA 와 다르다')))
    }
    check('🔴 [QI] 🔴 **실행 스크립트가 runtime HEAD 에 없으면 실패**', !j({ programTrackedAtHead: false }).ok)
    check('🔴 [QI] HEAD·pin·추적 여부를 못 보면 실패(fail-closed)',
      !j({ runtimeHead: null }).ok && !j({ pinnedSha: null }).ok && !j({ programTrackedAtHead: null }).ok)
    {
      // 🔴 render 입력까지 개발 트리로 틀어진 경우 — 원문 대조는 같다고 나온다. 경로 판정이 따로 잡아야 한다
      const devXml = xmlFor(DEVDIR)
      const v = j({
        installedXml: devXml, expectedXml: devXml, installedArgs: argsFor(DEVDIR), installedWorkingDirectory: DEVDIR,
        loaded: parseLaunchctlPrint(auditPrint({ args: argsFor(DEVDIR), wd: DEVDIR })),
      })
      check('🔴 [QI] 🔴 **설치본·loaded 가 개발 트리를 실행하면 실패** (원문 대조가 같다고 나와도)', !v.ok
        && v.problems.some((p) => p.includes('개발 작업트리')))
    }

    // ── 🔴 인자·원문 대조 ──
    check('🔴 [QI] 🔴 **loaded 인자가 설치본과 다르면 실패** (옛 인자로 load 된 채)',
      !j({ loaded: parseLaunchctlPrint(auditPrint({ args: [NPX, 'tsx', `${RTDIR}/scripts/auto-ready-audit.mts`] })) }).ok)
    check('🔴 [QI] 🔴 **loaded WD 가 설치본과 다르면 실패**',
      !j({ loaded: parseLaunchctlPrint(auditPrint({ wd: `${RTDIR}/scripts` })) }).ok)
    check('🔴 [QI] 🔴 **설치본이 runtime 템플릿 render 와 다르면 실패** (템플릿이 바뀌었는데 옛 설치본)',
      !j({ expectedXml: xmlFor(RTDIR).replace('--apply', '--apply --x') }).ok)
    check('🔴 [QI] runtime 템플릿을 render 하지 못하면 실패(fail-closed)', !j({ expectedXml: null }).ok)

    // ── 🔴 [D20] ops-loop 원문 유예 — runtime:deploy 전환 전용 · 원문 불일치 **하나만** · 소유 label 셋만 ──
    const OPS_OWNED = [RUNNER_RECOVER_LABEL, STAGE_CONTROLLER_LABEL, OPS_SHADOW_OBSERVER_LABEL, COMMENT_RUNNER_LABEL, AJOB] as const
    const opsJ = (label: string, o: Partial<In> = {}) => {
      const plist = `/Users/x/Library/LaunchAgents/${label}.plist`
      return judgeOptionalRuntimeJob(base({ label, expectedPlistPath: plist, loadedPlistPath: plist, ...o }))
    }
    // 옛 설치본 그대로 되올린 상태 — 새 템플릿 render 와 원문만 다르다
    const STALE: Partial<In> = { expectedXml: xmlFor(RTDIR).replace('--apply', '--apply --x') }
    check('🔴 [D20] 유예 가능 label 은 ops-loop 설치기 소유 정본의 runner-recover·stage-controller·ops-shadow-observer·persona-comment-runner·auto-ready-audit 다섯뿐이다(문자열 drift 0)',
      JSON.stringify([...OPS_LOOP_TEMPLATE_DEFER_LABELS].sort()) === JSON.stringify([...OPS_OWNED].sort()))
    for (const L of OPS_OWNED) {
      const strict = opsJ(L, STALE)
      check(`🔴 [D20] ${L}: 유예 플래그 없으면 원문 불일치 → FAIL · pending 0`,
        !strict.ok && strict.pending.length === 0 && strict.problems.some((p) => p.includes('템플릿 render 와 다르다')))
      const deferred = opsJ(L, { ...STALE, deferOpsLoopTemplate: true })
      check(`🟢 [D20] ${L}: 유예 플래그 + 원문 불일치만 → PASS · pending 1건으로 **기록**한다`,
        deferred.ok && deferred.problems.length === 0 && deferred.pending.length === 1
        && deferred.pending[0]!.includes('ops-loop-install') && deferred.notes.some((n) => n.includes('ops-loop-install 대기')))
      const same = opsJ(L, { deferOpsLoopTemplate: true })
      check(`🟢 [D20] ${L}: 유예 플래그여도 원문이 같으면 pending 0`, same.ok && same.pending.length === 0)
      // 🔴 유예는 원문 하나뿐 — 나머지 실패는 유예 플래그가 있어도 그대로 FAIL 이다
      const strictCases: readonly [string, Partial<In>][] = [
        ['render 실패(null)', { expectedXml: null }],
        ['unloaded', { state: 'unloaded', loadedPlistPath: null, loaded: parseLaunchctlPrint(null) }],
        ['관측 unknown', { state: 'unknown' }],
        ['설치본 없이 loaded', { installedXml: null, installedArgs: [], installedWorkingDirectory: null }],
        ['load 된 plist 경로', { loadedPlistPath: `${DEVDIR}/docs/operations/launchd/${L}.plist` }],
        ['loaded 인자', { loaded: parseLaunchctlPrint(auditPrint({ path: `/Users/x/Library/LaunchAgents/${L}.plist`, args: [NPX, 'tsx', `${RTDIR}/scripts/auto-ready-audit.mts`] })) }],
        ['loaded WD', { loaded: parseLaunchctlPrint(auditPrint({ path: `/Users/x/Library/LaunchAgents/${L}.plist`, wd: `${RTDIR}/scripts` })) }],
        ['HEAD≠pin', { runtimeHead: NEXT }],
        ['HEAD 모름', { runtimeHead: null }],
        ['pin 모름', { pinnedSha: null }],
        ['추적 안 된 스크립트', { programTrackedAtHead: false }],
        ['추적 여부 모름', { programTrackedAtHead: null }],
        ['개발 트리 경로', {
          installedXml: xmlFor(DEVDIR), installedArgs: argsFor(DEVDIR), installedWorkingDirectory: DEVDIR,
          loaded: parseLaunchctlPrint(auditPrint({ args: argsFor(DEVDIR), wd: DEVDIR })),
        }],
      ]
      const leaked = strictCases.filter(([, o]) => opsJ(L, { ...STALE, ...o, deferOpsLoopTemplate: true }).ok).map(([n]) => n)
      check(`🔴 [D20] ${L}: 유예 플래그여도 경로·설치/loaded·인자/WD·HEAD=pin·추적·unknown/unloaded·render 실패는 FAIL (${strictCases.length - leaked.length}/${strictCases.length})`,
        leaked.length === 0)
      for (const n of leaked) console.log(`      유예가 새어 나간 사례: ${n}`)
    }
    // 🔴 [D20-O] observer 전용 — 선택 설치(`--observer=on`)라 미설치 · unloaded 호스트도 통과한다(보고는 한다).
    //    이 반례는 observer 하나에만 건다 — runner-recover · stage-controller 의 필수 여부는 이 판정의 몫이 아니고 여기서 낮추지 않는다.
    {
      const offObs = opsJ(OPS_SHADOW_OBSERVER_LABEL, { installedXml: null, installedArgs: [], installedWorkingDirectory: null, state: 'unloaded', loadedPlistPath: null, loaded: parseLaunchctlPrint(null), expectedXml: null })
      check('🟢 [D20-O] observer 미설치 · unloaded → 통과(선택 설치) · 보고한다', offObs.ok && !offObs.installed && offObs.notes.some((n) => n.includes('필수 아님')))
      const ghost = opsJ(OPS_SHADOW_OBSERVER_LABEL, { installedXml: null, installedArgs: [], installedWorkingDirectory: null, deferOpsLoopTemplate: true })
      check('🔴 [D20-O] observer 설치본 없이 loaded → 유예 플래그여도 FAIL(선택 설치가 느슨한 통과가 아니다)', !ghost.ok)
    }
    // 🔴 (2026-11-22) 댓글 러너 · (2026-11-23) 감사 러너는 이제 ops-loop 설치기 소유다(위 OPS_OWNED 가 같은 반례를 돈다) — 남은 비소유는 발행 러너
    for (const L of [PUBLISH_RUNNER_LABEL]) {
      const v = opsJ(L, { ...STALE, deferOpsLoopTemplate: true })
      check(`🔴 [D20] ops-loop 소유가 아닌 ${L} 는 유예 플래그로도 원문 불일치를 미루지 못한다`, !v.ok && v.pending.length === 0)
    }

    // ── 🔴 [D20] CLI — 유예 플래그는 --require-runtime 과 함께만 ──
    check('🔴 [D20] --defer-ops-loop-templates 단독은 인자 오류다',
      judgeIsolationArgs(['--defer-ops-loop-templates']).error !== null)
    {
      const both = judgeIsolationArgs(['--require-runtime', '--defer-ops-loop-templates'])
      const strictOnly = judgeIsolationArgs(['--require-runtime'])
      check('🟢 [D20] --require-runtime + 유예는 허용 · --require-runtime 단독은 유예 꺼짐',
        both.error === null && both.requireRuntime && both.deferOpsLoopTemplates
        && strictOnly.error === null && !strictOnly.deferOpsLoopTemplates && judgeIsolationArgs([]).error === null)
    }
    // 🔴 실제 CLI 가 exit 2 로 끝나는가 — 판정 함수만 맞고 배선이 없으면 죽은 게이트다.
    //    자식은 probe env 를 받아 다시 자식을 띄우지 않는다(가드가 빠져도 재귀하지 않는다)
    if (process.env.SORAN_ISOLATION_ARGS_PROBE !== '1') {
      const r = spawnSync(process.execPath, [...process.execArgv, 'scripts/runtime-isolation-check.mts', '--defer-ops-loop-templates'], {
        encoding: 'utf-8', env: { ...process.env, SORAN_ISOLATION_ARGS_PROBE: '1' }, timeout: 120_000,
      })
      check('🔴 [D20] CLI: --defer-ops-loop-templates 단독 실행은 exit 2 · 검사를 시작하지 않는다',
        r.status === 2 && String(r.stderr).includes('--require-runtime') && !String(r.stdout).includes('① 판정 규칙'))
    }
  }

  // ── 🔴 실제 관측 배선이 이 판정을 부른다 — 부르지 않으면 판정은 죽은 코드다 ──
  {
    const src = readFileSync('scripts/runtime-isolation-check.mts', 'utf-8')
    const real = src.slice(src.indexOf('② 이 기계의 실제 상태'))
    check('🔴 [QI] 실제 관측 구간이 선택 설치 runtime 러너 네 개를 판정한다',
      /judgeOptionalRuntimeJob\(/.test(real) && /label: AUDIT_RUNNER_LABEL/.test(real)
      && /label: COMMENT_RUNNER_LABEL/.test(real)
      && /label: RUNNER_RECOVER_LABEL/.test(real)
      && /label: STAGE_CONTROLLER_LABEL/.test(real)
      && /check\(`🔴 \$\{opt\.label\}/.test(real))
    check('🔴 [D20] 실제 관측이 유예 스위치를 판정에 넘기고 pending 을 모아 보고한다',
      /deferOpsLoopTemplate: DEFER_OPS_LOOP_TEMPLATES,\n\s+\}\)\n\s+opsLoopPending\.push\(\.\.\.v\.pending\)/.test(real)
      && /for \(const p of v\.pending\) console\.log/.test(real)
      && /ops-loop 원문 유예\(pending\) \$\{opsLoopPending\.length\}건 — 🔴 \*\*배포 미완료\*\*/.test(real))
    check('🔴 [D20] 인자 오류(exit 2)는 어떤 검사보다 먼저 끝낸다',
      src.indexOf('process.exit(2)') > 0 && src.indexOf('process.exit(2)') < src.indexOf("console.log('① 판정 규칙 (행동)')"))
    const deploy = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
    check('🔴 [D20] runtime:deploy 마지막 격리 검사는 --require-runtime + --defer-ops-loop-templates 다',
      /isolationGate: \(\) => act\('npx', \['tsx', 'scripts\/runtime-isolation-check\.mts', '--require-runtime', '--defer-ops-loop-templates'\]\),/.test(deploy))
    check('🔴 [D20] runtime:deploy 는 성공해도 ops:loop-install 전까지 배포 미완료라고 말한다(✅ 배포 완료 0)',
      /배포는 아직 미완료/.test(deploy) && /npm run ops:loop-install -- --apply/.test(deploy)
      && !/✅ 배포 완료 —/.test(deploy))
    const deployCore = readFileSync('src/lib/runtime-deploy.ts', 'utf-8')
    check('🔴 [D20] 공용 배포 코어도 완료를 사칭하지 않고 ops-loop strict 대기를 기록한다',
      /runtime 단계 완료 · ops-loop strict 대기/.test(deployCore)
      && !/fx\.log\(`배포 완료 —/.test(deployCore))
    /**
     * 🔴 유예 플래그를 argv 로 넘기는 운영 호출은 runtime:deploy 하나뿐이어야 한다.
     *    wave-c · host-migrate · ops-loop-install · production-activation 이 붙이면 strict 판정이 조용히 느슨해진다.
     */
    const ALLOWED = new Set(['scripts/runtime-deploy.mts', 'scripts/runtime-isolation-check.mts', 'scripts/ops-loop-check.mts'])
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : /\.(mts|mjs|ts|js)$/.test(e.name) ? [join(dir, e.name)] : [])
    const users = [...walk('scripts'), ...walk('src')]
      .filter((f) => readFileSync(f, 'utf-8').includes("'--defer-ops-loop-templates'") && !ALLOWED.has(f))
    check('🔴 [D20] 유예 플래그를 넘기는 운영 호출은 runtime:deploy 하나다 — strict 호출처에 섞이지 않는다', users.length === 0)
    for (const f of users) console.log(`      유예 플래그를 쓰는 곳: ${f}`)
  }


  // ─────────────────────────────────────────────────────────
  // 🔴 [R] **PR #501 배포를 막은 두 결함** — 실제 실패를 그대로 재현한다
  //
  //    2026-09-11 실측: 배포가 loaded-paths 까지 전부 통과하고 마지막
  //    `isolation-gate` 한 줄에서 멈췄다(266 pass · 1 fail).
  //      · 결함 ① 보관소 이름이 두 벌 — 배포기는 옮겼는데 검사는 다른 폴더를 봤다
  //      · 결함 ② rollback 이 plist 를 먼저 지우고 unload 해서 새 job 3개가 남았다
  // ─────────────────────────────────────────────────────────

  /**
   * 🔴 ① 보관소 경로는 **한 곳에서만** 나온다.
   *
   *    🔴 검사 대상은 **운영 코드**다(배포기 · 정본 모듈). 이 fixture 자신은 제외한다 —
   *    결함을 설명하려면 그 문자열을 써야 하고, 그것까지 금지하면 왜 고쳤는지 남길 수 없다.
   */
  {
    const deploy = readFileSync('scripts/runtime-deploy.mts', 'utf-8')
    const lib = readFileSync('scripts/lib/launchd-install.mts', 'utf-8')
    /** 🔴 이름의 정본은 상수 선언 한 줄뿐이다 */
    check('🔴 [R-1] 보관소 이름이 정본 모듈에 상수로 한 번만 선언된다',
      (lib.match(/export const ROLLBACK_DIR_NAME = '[a-z-]+'/g) ?? []).length === 1)
    check('🔴 [R-1] 배포기가 보관소 이름을 스스로 적지 않는다',
      !/['"]launchd-rollback['"]|['"]launchagents-rollback['"]/.test(deploy))
    check('🔴 [R-1] 배포기가 정본 함수를 쓴다', /rollbackDirOf\(CANON_DIR\)/.test(deploy))
    /** 🔴 **같은 함수에서 나오므로 값이 갈라질 수 없다** — 그것이 이 수정의 전부다 */
    check('🔴 [R-1] 배포기와 격리 검사가 같은 정본 함수를 import 한다', (() => {
      const isol = readFileSync('scripts/runtime-isolation-check.mts', 'utf-8')
      const imported = (src: string): boolean =>
        /import \{[^}]*rollbackDirOf[^}]*\} from '\.\/lib\/launchd-install\.mjs'/.test(src)
      return imported(deploy) && imported(isol) && /rollbackDirOf\(CANON_DIR\)/.test(isol)
    })())
    /**
     * 🔴 옛 이름이 **실행되는 코드**에 남아 있지 않다 — 남으면 다음 사람이 그걸 쓴다.
     *    🔴 주석은 뺀다. 왜 바뀌었는지 적으려면 그 이름을 써야 하고,
     *    그것까지 금지하면 다음 사람이 같은 실수를 반복한다.
     */
    const codeOnly = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    check('🔴 [R-1] 옛 이름(launchagents-rollback)이 실행 코드에 0건이다',
      !codeOnly(deploy).includes('launchagents-rollback')
      && !codeOnly(lib).includes('launchagents-rollback'))
  }

  /**
   * 🔴 ② **실제 실패 시나리오 그대로.**
   *
   *    이전: 네이버 2개 + supply-autopilot loaded (새 3개는 plist 도 없다)
   *    배포: 새 5개 설치·load · supply-autopilot 퇴역
   *    실패: isolation-gate
   *    복구: 네이버 2개 + supply-autopilot 만 **옛 인자로** loaded ·
   *          새 3개는 unloaded 이고 plist 도 없다 · SHA·pin·manifest·plist bytes 원복
   */
  {
    const w = makeWorld({
      isolation: true,
      // 🔴 새 job 3개는 배포 전에 plist 도 없고 내려가 있었다
      noInstalledPlist: ['job-b', 'job-c'],
      initial: { 'job-b': 'unloaded', 'job-c': 'unloaded', 'job-old': 'loaded' },
    })
    const r = await deploy(w)
    check('🔴 [R-2] isolation-gate 실패로 배포하지 않는다', !r.ok && r.phase === 'post-load')

    // ── 복구 결과 ──
    check('🔴 [R-2] 배포 중 올린 새 job 이 전부 내려간다',
      w.state.get('job-b') === 'unloaded' && w.state.get('job-c') === 'unloaded')
    check('🔴 [R-2] 원래 없던 plist 가 남지 않는다',
      !w.plists.has('job-b') && !w.plists.has('job-c'))
    check('🔴 [R-2] 배포 전 loaded 였던 job 만 다시 올라온다',
      w.state.get('job-a') === 'loaded' && w.state.get('job-old') === 'loaded')
    check('🔴 [R-2] 그 job 들이 **옛 plist 원문**으로 돌아온다',
      w.plists.get('job-a') === OLD_PLIST('job-a')
      && w.plists.get('job-old') === OLD_PLIST('job-old'))
    check('🔴 [R-2] 퇴역했던 plist 가 보관소에서 제자리로 돌아온다', !w.retiredStore.has('job-old'))
    check('🔴 [R-2] SHA · pin · manifest 가 배포 전 값이다',
      w.sha === PREV && pinOf(w) === PREV && manifestSha(w) === PREV)
    check('🟢 [R-2] 복구가 완전하다고 보고한다', r.rollback?.complete === true)

    /**
     * 🔴 **순서를 값으로 못박는다.** 정지가 **가장 먼저**, 그 다음 파일 복원, 그 다음 load.
     *    "plist 를 먼저 지우고 unload" 로 되돌아가면 여기가 깨진다.
     */
    // 🔴 `steps` 는 runDeploy 가 남긴 단계 이름이다 — 순서를 값으로 본다
    const st = (m: string): number => r.steps.findIndex((x) => x === m || x.startsWith(m))
    const iStop = st('rollback:stop')
    const iPlist = st('rollback:plist')
    const iLoad = st('rollback:load')
    if (iStop < 0 || iPlist < 0 || iLoad < 0) console.log(`      steps: ${r.steps.join(' → ')}`)
    check('🔴 [R-2] 정지가 plist 복원보다 **먼저**다', iStop >= 0 && iStop < iPlist)
    check('🔴 [R-2] plist 복원이 load 보다 **먼저**다', iPlist >= 0 && iLoad >= 0 && iPlist < iLoad)
    check('🔴 [R-2] 정지는 label 기반 bootout 으로 한다 — plist 경로에 의존하지 않는다',
      w.order.some((x) => x.startsWith('bootout:')))
    if (r.rollback?.complete !== true) {
      console.log(`      residual: ${(r.rollback?.residual ?? []).join(' / ')}`)
    }
  }

  /**
   * 🔴 **실패 재주입** — 옛 순서로 되돌리면 이 fixture 가 깨진다는 것을 증명한다.
   *    plist 를 먼저 지우면 `launchctl unload <없는 파일>` 이 실패하고 job 이 남는다.
   */
  {
    const w = makeWorld({
      isolation: true,
      noInstalledPlist: ['job-b', 'job-c'],
      initial: { 'job-b': 'unloaded', 'job-c': 'unloaded', 'job-old': 'loaded' },
      legacyRollbackOrder: true,
    })
    const r = await deploy(w)
    check('🔴 [R-3] label 기반 정지가 없으면 복구가 불완전하다고 보고한다',
      r.rollback?.complete === false)
    check('🔴 [R-3] 그때 새 job 이 loaded 로 남는다',
      w.state.get('job-b') === 'loaded' || w.state.get('job-c') === 'loaded')
    check('🔴 [R-3] residual 이 "정지하지 못했다" 를 정확히 적는다',
      (r.rollback?.residual ?? []).some((x) => x.includes('정지하지 못했다')))
  }

  // ── [A] 정상 배포 ──
  {
    const w = makeWorld()
    const r = await deploy(w)
    check('🟢 [A] 정상 배포가 성공한다', r.ok)
    // 🔴 실제로 부른 명령의 순서로 본다 — 상태 머신이 적어 준 이름이 아니라
    check('🔴 [A] 예약 job unload 가 checkout 보다 **먼저** 끝난다',
      J.every((l) => idx(w, `unload:${l}`) >= 0 && idx(w, `unload:${l}`) < idx(w, 'checkout')))
    check('🔴 [A] offline 게이트는 job 이 내려간 뒤·load 앞에서 돈다',
      idx(w, 'gate:gate1') > idx(w, 'unload:job-c') && idx(w, 'gate:gate2') < idx(w, 'load:job-a'))
    /**
     * 🔴 **이게 첫 판이 구조적으로 실패한 자리다.**
     *    `runtime:isolation-check --require-runtime` 은 예약 job 이 전부 loaded 여야 통과한다.
     *    그런데 옛 순서는 job 을 내려 둔 채 그것을 돌렸다 — 정상 배포가 항상 실패했다.
     */
    check('🔴 [A] 격리 검사는 job 을 **다시 올린 뒤에** 돈다',
      idx(w, 'isolation-gate') > idx(w, 'load:job-c'))
    check('🔴 [A] 실제 loaded 설정 대조가 격리 검사보다 앞에 있다',
      idx(w, 'loaded-config') > 0 && idx(w, 'loaded-config') < idx(w, 'isolation-gate'))
    check('🔴 [A] 끝난 뒤 예약 job 이 모두 올라와 있다', allLoaded(w))
    check('🔴 [A] SHA·의존성·manifest·pin 이 새 것이다',
      w.sha === NEXT && w.deps === NEXT && manifestSha(w) === NEXT && pinOf(w) === NEXT)
    const manifest = JSON.parse(readFileSync(w.manifestFile, 'utf-8')) as {
      personaAssets?: { referenceDigest?: string; supplementDigest?: string }
    }
    check('🔴 [A] manifest 는 코드 SHA뿐 아니라 실제 Persona 기본·보충 자산 digest도 결속한다',
      manifest.personaAssets?.referenceDigest === 'c'.repeat(64)
      && manifest.personaAssets?.supplementDigest === 'd'.repeat(64))
    const noSupplement = makeWorld({ personaAssets: { referenceDigest: 'c'.repeat(64), supplementDigest: null } })
    const noSupplementResult = await deploy(noSupplement)
    const noSupplementManifest = JSON.parse(readFileSync(noSupplement.manifestFile, 'utf-8')) as {
      personaAssets?: { supplementDigest?: string | null }
    }
    check('🔴 [A] 보충 자산 두 파일이 모두 없는 정상 미도입 상태는 null로 결속하고 배포를 막지 않는다',
      noSupplementResult.ok && noSupplementManifest.personaAssets?.supplementDigest === null)
  }

  // ── [A-2] Persona 자산 식별자를 모르면 job 을 내리기 전에 멈춘다 ──
  {
    for (const [label, personaAssets] of [
      ['없음', null],
      ['기본 digest 모양 오류', { referenceDigest: 'short', supplementDigest: 'd'.repeat(64) }],
      ['보충 digest 모양 오류', { referenceDigest: 'c'.repeat(64), supplementDigest: 'short' }],
    ] as const) {
      const w = makeWorld({ personaAssets })
      const r = await deploy(w)
      check(`🔴 [A-2] Persona 자산 ${label} → preflight 차단 · unload/checkout/manifest 0 · 기존 상태 보존`,
        !r.ok && r.phase === 'preflight' && r.steps.includes('runtime-persona-assets')
        && idx(w, 'unload') === -1 && idx(w, 'checkout') === -1 && countOf(w, 'write-manifest') === 0
        && w.sha === PREV && pinOf(w) === PREV && manifestSha(w) === PREV && allLoaded(w))
    }
  }

  // ── [A-2b] preflight 뒤 자산 drift는 성공으로 기록하지 않고 rollback에서도 숨기지 않는다 ──
  {
    const before = { referenceDigest: 'c'.repeat(64), supplementDigest: 'd'.repeat(64) }
    const drifted = { referenceDigest: 'e'.repeat(64), supplementDigest: 'd'.repeat(64) }
    const w = makeWorld({ personaAssetReads: [before, drifted, drifted] })
    const r = await deploy(w)
    check('🔴 [A-2b] job 재기동 뒤 Persona 자산 drift는 post-load에서 배포를 실패시킨다',
      !r.ok && r.phase === 'post-load' && r.steps.includes('persona-assets-verify'))
    check('🔴 [A-2b] 외부 자산을 원래 값으로 되돌리지 못했으면 완전 rollback이라 하지 않는다',
      r.rollback?.complete === false
      && (r.rollback?.residual ?? []).some((x) => x.includes('Persona 말투 자산')))
  }

  // ── [A-2c] rollback 검증 시점에만 생긴 drift도 복구 잔여로 잡는다 ──
  {
    const before = { referenceDigest: 'c'.repeat(64), supplementDigest: 'd'.repeat(64) }
    const drifted = { referenceDigest: 'f'.repeat(64), supplementDigest: 'd'.repeat(64) }
    const w = makeWorld({ gateFail: 'gate1', personaAssetReads: [before, drifted] })
    const r = await deploy(w)
    check('🔴 [A-2c] rollback 대조 중 Persona 자산 drift가 생기면 복구 불완전으로 남긴다',
      !r.ok && r.rollback?.complete === false
      && (r.rollback?.residual ?? []).some((x) => x.includes('Persona 말투 자산')))
  }

  // ── [A-2d] 🔴 보충 세대 전환(v1→v2): manifest 는 **target 코드**가 잰 식별자다 (2026-11-15 P0 재현) ──
  //    옛 판은 배포기 프로세스 코드 한 번의 측정을 manifest·재기동 대조·rollback 에 모두 썼다.
  //    runtime 트리(옛 SHA)에서 시작한 배포는 옛 코드의 v1 식별자를 새 runtime 에 적었다(실측 6d1b8688 vs 실제 b27b0305).
  {
    const v1 = { referenceDigest: 'c'.repeat(64), supplementDigest: '1'.repeat(64) }
    const v2 = { referenceDigest: 'c'.repeat(64), supplementDigest: '2'.repeat(64) }
    const w = makeWorld({ personaAssetsBySha: { prev: v1, next: v2 } })
    const r = await deploy(w)
    const manifest = JSON.parse(readFileSync(w.manifestFile, 'utf-8')) as {
      personaAssets?: { referenceDigest?: string; supplementDigest?: string | null }
    }
    check('🔴 [A-2d] 세대 전환 배포는 성공한다', r.ok)
    check('🔴 [A-2d] manifest 는 target 코드 식별자(v2)다 — source(v1)를 적지 않는다',
      manifest.personaAssets?.supplementDigest === v2.supplementDigest
      && manifest.personaAssets?.referenceDigest === v2.referenceDigest)
    check('🔴 [A-2d] target 식별자는 staging 트리에서 job 을 내리기 전에 잰다',
      idx(w, 'persona-assets:staged:target') !== -1 && idx(w, 'persona-assets:staged:target') < idx(w, 'unload'))
    check('🔴 [A-2d] source 식별자는 checkout 전 runtime 트리(옛 코드)로 잰다',
      idx(w, 'persona-assets:runtime:prev') !== -1 && idx(w, 'persona-assets:runtime:prev') < idx(w, 'checkout'))
    check('🔴 [A-2d] 재기동 뒤 대조는 runtime 트리의 target 코드로 잰다',
      w.order.lastIndexOf('persona-assets:runtime:target') > w.order.lastIndexOf('checkout:target')
      && w.order.includes('persona-assets:runtime:target'))
  }

  // ── [A-2e] 🔴 세대 전환 중 실패하면 rollback 은 **source 식별자**로 되돌아간 것을 확인한다 ──
  {
    const v1 = { referenceDigest: 'c'.repeat(64), supplementDigest: '1'.repeat(64) }
    const v2 = { referenceDigest: 'c'.repeat(64), supplementDigest: '2'.repeat(64) }
    const w = makeWorld({ gateFail: 'gate1', personaAssetsBySha: { prev: v1, next: v2 } })
    const r = await deploy(w)
    check('🔴 [A-2e] 게이트 실패 → rollback 이 완전하다(옛 코드가 v1 을 읽는다 = source 와 같다)',
      !r.ok && r.rollback?.complete === true
      && !(r.rollback?.residual ?? []).some((x) => x.includes('Persona 말투 자산')))
    check('🔴 [A-2e] 되돌린 뒤 SHA·pin·manifest 가 이전 값이다',
      w.sha === PREV && pinOf(w) === PREV && manifestSha(w) === PREV)
  }

  // ── [A-2f] 🔴 target 코드로 식별자를 못 재면 job 을 내리기 전에 멈춘다 ──
  {
    const v1 = { referenceDigest: 'c'.repeat(64), supplementDigest: '1'.repeat(64) }
    for (const [label, next] of [
      ['측정 실패', null],
      ['digest 모양 오류', { referenceDigest: 'c'.repeat(64), supplementDigest: 'short' }],
    ] as const) {
      const w = makeWorld({ personaAssetsBySha: { prev: v1, next } })
      const r = await deploy(w)
      check(`🔴 [A-2f] staged 식별자 ${label} → preflight 차단 · unload/checkout/manifest 0`,
        !r.ok && r.phase === 'preflight' && r.steps.includes('staged-persona-assets')
        && idx(w, 'unload') === -1 && idx(w, 'checkout') === -1 && countOf(w, 'write-manifest') === 0
        && w.sha === PREV && pinOf(w) === PREV && manifestSha(w) === PREV && allLoaded(w))
    }
  }

  // ── [A-2g] 식별자 출력 파서 — 마지막 줄 JSON · 키 두 개 · digest 64 hex 만 받는다 ──
  {
    const ok = JSON.stringify({ referenceDigest: 'a'.repeat(64), supplementDigest: 'b'.repeat(64) })
    const none = JSON.stringify({ referenceDigest: 'a'.repeat(64), supplementDigest: null })
    check('[A-2g] 앞줄 잡음 뒤 마지막 줄 JSON 을 받는다',
      parsePersonaAssetIdentityOutput(`warn: x\n${ok}\n`)?.supplementDigest === 'b'.repeat(64))
    check('[A-2g] 보충 미도입(null) 은 정상 값이다', parsePersonaAssetIdentityOutput(none)?.supplementDigest === null)
    for (const [label, out] of [
      ['빈 출력', ''], ['null 출력', null], ['JSON null', 'null'], ['깨진 JSON', '{'],
      ['짧은 digest', JSON.stringify({ referenceDigest: 'a', supplementDigest: null })],
      ['키 추가', JSON.stringify({ referenceDigest: 'a'.repeat(64), supplementDigest: null, x: 1 })],
      ['키 누락', JSON.stringify({ referenceDigest: 'a'.repeat(64) })],
      ['식별자 뒤 다른 줄', `${ok}\ndone`],
    ] as const) {
      check(`🔴 [A-2g] ${label} → null(fail-closed)`, parsePersonaAssetIdentityOutput(out) === null)
    }
  }

  // ── [A-3] 자산 식별자는 corpus뿐 아니라 manifest 바이트도 결속한다 ──
  {
    const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
    const referenceRaw = JSON.stringify({
      version: 1, generatedAt: '2026-11-02T00:00:00.000Z',
      comments: [{ speakerId: 'a'.repeat(12), content: '저도 그랬어요' }],
    })
    const contents = ['저도 그랬어요']
    const manifestOf = (generatedAt: string): string => JSON.stringify({
      sourceDigest: sha256(referenceRaw).slice(0, 16),
      sanitizedCorpusDigest: sha256(JSON.stringify(contents)).slice(0, 16),
      generatedAt,
    })
    const first = runtimePersonaAssetIdentityOf({
      referenceRaw, referenceManifestRaw: manifestOf('2026-11-02T00:00:00.000Z'),
      supplementRaw: null, supplementManifestRaw: null,
    })
    const manifestOnlyChange = runtimePersonaAssetIdentityOf({
      referenceRaw, referenceManifestRaw: manifestOf('2026-11-02T00:01:00.000Z'),
      supplementRaw: null, supplementManifestRaw: null,
    })
    check('🔴 [A-3] 같은 corpus라도 manifest 바이트가 바뀌면 runtime 자산 식별자가 달라진다',
      first !== null && manifestOnlyChange !== null
      && first.referenceDigest !== manifestOnlyChange.referenceDigest)
    check('🔴 [A-3] 보충 corpus·manifest 중 하나만 있으면 정상 미도입으로 꾸미지 않고 차단한다',
      runtimePersonaAssetIdentityOf({
        referenceRaw, referenceManifestRaw: manifestOf('2026-11-02T00:00:00.000Z'),
        supplementRaw: '{}', supplementManifestRaw: null,
      }) === null)
    check('🔴 [A-3] 기본 manifest가 corpus digest를 속이면 차단한다',
      runtimePersonaAssetIdentityOf({
        referenceRaw,
        referenceManifestRaw: JSON.stringify({
          sourceDigest: '0'.repeat(16), sanitizedCorpusDigest: sha256(JSON.stringify(contents)).slice(0, 16),
        }),
        supplementRaw: null, supplementManifestRaw: null,
      }) === null)
  }

  // ── [B] fetch 실패 ──
  {
    const w = makeWorld({ fetch: true })
    const r = await deploy(w)
    check('🔴 [B] fetch 가 실패하면 배포하지 않는다', !r.ok && r.phase === 'preflight')
    check('🔴 [B] unload 도 checkout 도 하지 않는다',
      idx(w, 'unload') === -1 && idx(w, 'checkout') === -1)
    check('🔴 [B] 예약 job 이 그대로 올라와 있고 SHA·manifest 도 그대로다',
      allLoaded(w) && w.sha === PREV && manifestSha(w) === PREV)
  }

  /**
   * ── [C-old] 두 번째 unload 실패 (반환값·실제 상태가 함께 실패) ──
   */
  {
    const w = makeWorld({ unloadReturns: { 'job-b': false }, unloadEffect: { 'job-b': 'keep' } })
    const r = await deploy(w)
    check('🔴 [C] unload 하나가 실패하면 배포하지 않는다', !r.ok && r.phase === 'unload')
    check('🔴 [C] 코드는 건드리지 않는다 (checkout 0)', idx(w, 'checkout') === -1)
    check('🔴 [C] 이미 내린 job 을 **다시 올린다** — 전부 올라와 있다', allLoaded(w))
    check('🔴 [C] SHA·의존성은 직전 그대로다', w.sha === PREV && w.deps === PREV)
  }

  // ── [D-2] 🔴 품질 계약 전환 preflight (2026-10-13 · PR #710 보정) ──
  {
    const ok = makeWorld()
    const r0 = await deploy(ok)
    check('🔴 [D-2] 정상 — runtime 계약 → staging(target) 전환 preflight → unload → checkout·generate → 재확인 → offline 게이트',
      r0.ok && idx(ok, 'runtime-contract') < idx(ok, 'staged-check:target:runtime-prev:quality-v7')
      && idx(ok, 'staged-check:target:runtime-prev:quality-v7') < idx(ok, 'unload')
      && idx(ok, 'generate') < idx(ok, 'contract-gate:target:quality-v7')
      && idx(ok, 'contract-gate:target:quality-v7') < idx(ok, 'gate:gate1'))
    {
      const st = makeWorld({ stagedBlock: true })
      const rs = await deploy(st)
      check('🔴 🔴 [D-2] staging 전환 preflight BLOCK → preflight 에서 멈춘다 · unload·checkout·plist·manifest 0 · job 그대로 · 되돌릴 것 없음',
        !rs.ok && rs.phase === 'preflight' && idx(st, 'unload') === -1 && idx(st, 'checkout') === -1 && idx(st, 'write-plist') === -1
        && countOf(st, 'write-manifest') === 0 && st.sha === PREV && pinOf(st) === PREV && allLoaded(st) && rs.rollback === null)
    }
    for (const [why, bad] of [['못 읽음', null], ['모양이 깨짐', 'quality-v7:zz']] as const) {
      const w = makeWorld({ runtimeContract: bad })
      const r = await deploy(w)
      check(`🔴 🔴 [D-2] runtime 계약 ${why} → preflight 에서 멈춘다 · unload·checkout·plist 0`,
        !r.ok && r.phase === 'preflight' && idx(w, 'unload') === -1 && idx(w, 'checkout') === -1 && idx(w, 'write-plist') === -1
        && w.sha === PREV && allLoaded(w) && r.rollback === null)
    }
    const w = makeWorld({ contractBlock: true })
    const r = await deploy(w)
    check('🔴 🔴 [D-2] checkout 뒤 재확인 BLOCK → 배포하지 않는다 (contract-transition)', !r.ok && r.phase === 'contract-transition')
    check('🔴 [D-2] BLOCK 이면 offline 게이트 0 · 새 plist 0(설치본은 배포 전 그대로) · manifest 쓰기 0', idx(w, 'gate:gate1') === -1
      && J.every((l) => w.plists.get(l) === OLD_PLIST(l))
      && !r.steps.some((x) => x === 'write-manifest' || x.startsWith('plist:') || x.startsWith('gate:gate')))
    check('🔴 [D-2] 직전 SHA·의존성·manifest·pin 으로 되돌아가고 job 이 다시 올라온다',
      w.sha === PREV && w.deps === PREV && manifestSha(w) === PREV && pinOf(w) === PREV && allLoaded(w) && r.rollback?.complete === true)
    // 🔴 main 최신 판정과 품질 계약 판정은 서로를 대신하지 않는다
    const offMain = makeWorld()
    offMain.fx = { ...offMain.fx, isAncestor: () => false }
    const r2 = await deploy(offMain)
    check('🔴 🔴 [D-2] 전환 preflight 가 통과여도 target 이 main 이 아니면 막는다 — 계약 검사는 main 판정을 대신하지 않는다',
      !r2.ok && r2.phase === 'preflight' && /NOT_ON_MAIN|NOT_ORIGIN_MAIN|main/.test(r2.problems.join(' ')) && idx(offMain, 'checkout') === -1)
  }

  // ── [D-3] 🔴 승계 · source snapshot 배선 (contract-transition-v4) — 실제 배포기 효과가 넘기는 경로 ──
  {
    const src = readFileSync(join(process.cwd(), 'scripts/runtime-deploy.mts'), 'utf-8')
    const between = (a: string, b: string): string => {
      const i = src.indexOf(a)
      const j = i < 0 ? -1 : src.indexOf(b, i + a.length)
      return i < 0 || j < 0 ? '' : src.slice(i, j)
    }
    const staged = between('stagedTransitionCheck: (target, rt) => {', 'contractTransitionGate:')
    const recheck = between('contractTransitionGate: (rt) =>', '// ── 🔴 plist cutover')
    const stage = between('const rt = readRuntimeContract()', 'process.exit(ok ? 0 : 1)')
    const snapFn = between('const snapshotSource = (target: string): string | null => {', 'const sourceArgs =')
    const fxStaged = staged.includes('--verify-succession=${successionFileOf(target)}')
    const fxRecheck = recheck.includes('--verify-succession=${successionFileOf(TARGET)}')
    const stageRec = stage.includes('--record-succession=${successionFileOf(target)}')
    check('🔴 🔴 [D-3] job 을 내리기 전 staging 재확인 · checkout 뒤 재확인이 둘 다 stage 승계 집합으로 대조한다', fxStaged && fxRecheck)
    check('🔴 [D-3] --stage 가 승계 집합을 남긴다(같은 경로 함수)', stageRec)
    // 🔴 (v4 hotfix) source 는 runtime 트리가 센다 — stage · staging 재확인은 그 자리에서 뜨고, checkout 뒤 재확인은 다시 뜨지 않는다
    check('🔴 🔴 [D-3] source snapshot 은 runtime 트리(RUNTIME_ROOT)에서 뜬다 — staging(target) 트리가 아니다',
      /readRuntimeGate\(RUNTIME_ROOT\)/.test(snapFn) && /takeSourceSnapshot\(RUNTIME_ROOT\)/.test(snapFn) && !/STAGE_ROOT/.test(snapFn))
    check('🔴 🔴 [D-3] stage · staging 재확인 — snapshot 을 먼저 뜨고, 못 뜨면 BLOCK · 전환 검사에 그 snapshot 을 넘긴다',
      /snapshotSource\(target\)/.test(stage) && /gate === null\) fail\(/.test(stage) && stage.includes('...sourceArgs(target, gate!)')
      && /SOURCE_GATE = snapshotSource\(target\)/.test(staged) && /SOURCE_GATE === null\) return false/.test(staged)
      && staged.indexOf('snapshotSource(target)') < staged.indexOf('TRANSITION_CHECK') && staged.includes('...sourceArgs(target, SOURCE_GATE)'))
    check('🔴 🔴 [D-3] checkout 뒤 재확인 — runtime 트리가 이미 target 이라 다시 뜨지 않고 job 을 내리기 전 snapshot 을 쓴다 · 없으면 BLOCK',
      !/snapshotSource\(/.test(recheck) && /SOURCE_GATE !== null/.test(recheck) && recheck.includes('...sourceArgs(TARGET, SOURCE_GATE)'))
    // 🔴 전환 검사에 넘기는 인자는 runtime · source · 승계 기록/대조뿐이다(staging 트리 정리용 `git checkout --force` 는 다른 명령이다)
    const transitionCalls = src.split('\n').filter((l) => l.includes('TRANSITION_CHECK,'))
    check('🔴 [D-3] 승인 · 우회 인자 없음 — 전환 검사 호출 3곳 모두 --runtime · source snapshot · --record/--verify-succession 뿐',
      transitionCalls.length === 3 && transitionCalls.every((l) => l.includes('...sourceArgs(') && !/--force|--approve|--defect-plan|--contract-|--skip/.test(l))
      && !/--contract-approve|--approve-transition/.test(src))
  }

  // ── [D] offline 게이트 실패 ──
  {
    const w = makeWorld({ gateFail: 'gate2' })
    const r = await deploy(w)
    check('🔴 [D] 게이트가 실패하면 배포하지 않는다', !r.ok && r.phase === 'offline-gate')
    check('🔴 [D] 직전 SHA·의존성으로 되돌아간다', w.sha === PREV && w.deps === PREV)
    check('🔴 [D] 직전 manifest·pin 이 복원된다', manifestSha(w) === PREV && pinOf(w) === PREV)
    check('🔴 [D] 예약 job 이 다시 올라온다', allLoaded(w))
    check('🔴 [D] 복구가 완전하다고 보고한다', r.rollback?.complete === true)
  }

  // ── [E] load 실패 ──
  {
    const w = makeWorld({ loadFailAt: 2 })
    const r = await deploy(w)
    check('🔴 [E] load 가 실패하면 배포 완료가 아니다', !r.ok && r.phase === 'load')
    check('🔴 [E] 되돌린 뒤 직전 예약 job 이 올라와 있다', allLoaded(w))
    check('🔴 [E] SHA·manifest 가 직전 것이다', w.sha === PREV && manifestSha(w) === PREV)
  }

  // ── [F] rollback 중 npm ci 실패 ──
  {
    const w = makeWorld({ gateFail: 'gate1', rollbackInstall: true })
    const r = await deploy(w)
    check('🔴 [F] 되돌리다 npm ci 가 죽어도 **뒤 단계를 계속 시도한다**',
      idx(w, 'generate') > idx(w, 'install') && r.rollback?.attempted === true)
    check('🔴 [F] manifest 복원과 job 재load 까지 간다', manifestSha(w) === PREV && allLoaded(w))
    check('🔴 [F] 그래도 "완전히 복구했다" 고 말하지 않는다', r.rollback?.complete === false)
    check('🔴 [F] 무엇이 남았는지 그대로 적는다',
      (r.rollback?.residual ?? []).some((x) => x.includes('npm ci')))
  }

  // ── [G] 직전 manifest 가 없었다 ──
  {
    /**
     * 🔴 **새 manifest 를 이미 쓴 뒤에 실패해야** 이 보호장치가 시험된다.
     *    게이트 단계에서 실패시키면 manifest 를 쓰기 전이라 아무것도 증명하지 못한다.
     */
    const w = makeWorld({ noPrevManifest: true, loadFailAt: 1 })
    const r = await deploy(w)
    check('🔴 [G] 새 manifest 를 쓴 뒤 실패했다', !r.ok && idx(w, 'write-manifest') >= 0)
    check('🔴 [G] 원래 manifest 가 없었으면 되돌린 뒤에도 **없다**', !existsSync(w.manifestFile))
    check('🔴 [G] 배포하지 않았는데 새 manifest 가 남지 않는다', manifestSha(w) === null)
    check('🔴 [G] 그래도 예약 job 은 다시 올라온다', allLoaded(w))
    const w2 = makeWorld({ noPrevManifest: true, gateFail: 'gate1' })
    await deploy(w2)
    check('🔴 [G] 게이트 단계에서 실패해도 manifest 는 생기지 않는다', !existsSync(w2.manifestFile))
  }

  // ── [G-2] 🔴 되돌림은 manifest **원문 바이트 그대로** (2026-12-15 아침 배포 재현) ──
  //    쓰기 함수가 `${json}\n` 을 붙이던 판은, 끝에 `\n` 이 있는 원문을 되돌리며 `\n\n` 으로 만들었다(553 vs 552바이트).
  //    그래서 사후 대조가 「manifest 가 이전 값이 아니다」라는 거짓 잔여를 냈다.
  {
    // ① 실제 쓰기 함수 — 받은 바이트를 한 글자도 바꾸지 않는다
    const dir = mkdtempSync(join(tmpdir(), 'soran-manifest-bytes-'))
    worlds.push(dir)
    const file = join(dir, 'runtime-manifest.json')
    const withNl = `${JSON.stringify({ sha: PREV }, null, 2)}\n`
    const withoutNl = JSON.stringify({ sha: PREV }, null, 2)
    check('🔴 [G-2] 끝에 \\n 이 있는 원문을 쓰면 파일 바이트가 원문과 같다(\\n\\n 아님)',
      writeManifestFile(file, withNl) && readFileSync(file, 'utf-8') === withNl && readManifestFile(file) === withNl)
    check('🔴 [G-2] 끝 줄바꿈이 없는 원문도 그대로 쓴다',
      writeManifestFile(file, withoutNl) && readFileSync(file, 'utf-8') === withoutNl)
    // ② 정상 경로의 새 manifest 바이트는 예전과 같다 — 2칸 들여쓴 JSON + 끝 줄바꿈 하나
    const fresh = {
      sha: NEXT, deployedAt: '2026-12-15T00:00:00.000Z', gates: ['g'], previousSha: PREV,
      personaAssets: { referenceDigest: 'a'.repeat(64), supplementDigest: null },
    }
    const freshBytes = manifestBytesOf(fresh)
    check('🟢 [G-2] 새 manifest 바이트는 2칸 JSON + 끝 \\n 하나다',
      freshBytes === `${JSON.stringify(fresh, null, 2)}\n` && !freshBytes.endsWith('\n\n'))
    check('🟢 [G-2] 새 manifest 를 쓰면 파일 바이트가 그 바이트 그대로다',
      writeManifestFile(file, freshBytes) && readFileSync(file, 'utf-8') === freshBytes)

    // ③ 배포가 manifest 를 쓴 **뒤** 실패해 되돌린다 — 끝에 \n 이 있는 원문(실제 배포기가 남기는 모양)
    for (const [label, bytes] of [['끝 \\n 있음', withNl], ['끝 줄바꿈 없음', withoutNl]] as const) {
      const w = makeWorld({ prevManifestBytes: bytes, loadFailAt: 1 })
      const r = await deploy(w)
      check(`🔴 [G-2] ${label}: 새 manifest 를 쓴 뒤 실패했다`, !r.ok && idx(w, 'write-manifest') >= 0)
      check(`🔴 [G-2] ${label}: 되돌린 manifest 파일 바이트가 배포 전 원문과 정확히 같다`,
        readFileSync(w.manifestFile, 'utf-8') === bytes)
      check(`🔴 [G-2] ${label}: 「manifest 가 이전 값이 아니다」 거짓 잔여가 없다`,
        !(r.rollback?.residual ?? []).some((x) => x.includes('manifest 가 이전 값이 아니다')))
      check(`🔴 [G-2] ${label}: 복구가 완전하다`, r.rollback?.complete === true)
    }
  }

  // ── [H] 배포 두 개가 겹친다 · 잠금 소유권 ──
  {
    const dir = mkdtempSync(join(tmpdir(), 'soran-deploy-lock-'))
    worlds.push(dir)
    const lockFile = join(dir, 'runtime-deploy.lock')
    const tryLock = (token: string): { ok: boolean; reason: string } => {
      try {
        const fd = openSync(lockFile, 'wx', 0o600)
        try { writeSync(fd, `${token}\n1 iso\n`) } finally { closeSync(fd) }
        return judgeDeployLock({ acquired: true })
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        return judgeDeployLock({ acquired: false, unknown: code !== 'EEXIST' })
      }
    }
    const readToken = (): string | null => {
      try { return readFileSync(lockFile, 'utf-8').split('\n')[0]!.trim() } catch { return null }
    }
    check('🟢 [H] 먼저 온 배포가 잠금을 잡는다', tryLock('tok-1').ok)
    const second = tryLock('tok-2')
    check('🔴 [H] 두 번째 배포는 들어오지 못한다', !second.ok && second.reason.includes('진행 중'))
    check('🔴 [H] 잠금 상태를 못 읽으면 통과시키지 않는다 (fail-closed)',
      !judgeDeployLock({ acquired: true, unknown: true }).ok)

    /**
     * 🔴 **옛 프로세스의 뒷정리가 새 배포의 잠금을 지우면 안 된다.**
     *    무조건 unlink 하면, 먼저 죽은 배포가 그 사이 시작한 배포의 잠금을 날린다.
     */
    check('🔴 [H] 내 token 이면 지운다', judgeLockRelease({ fileToken: 'tok-1', myToken: 'tok-1' }).release)
    const other = judgeLockRelease({ fileToken: readToken(), myToken: 'tok-옛것' })
    check('🔴 [H] 남의 token 이면 지우지 않는다', !other.release && other.reason.includes('다른 배포'))
    check('🔴 [H] 잠금 파일을 읽지 못하면 지우지 않는다',
      !judgeLockRelease({ fileToken: null, myToken: 'tok-1' }).release)
    // 🔴 그래서 잠금은 그대로 남아 있고, 뒤에 온 배포는 여전히 막힌다
    rmSync(lockFile, { force: true })
    check('🔴 [H] stale 잠금을 스스로 회수하지 않는다 (사람이 지운다)',
      !judgeLockRelease({ fileToken: 'tok-남의것', myToken: 'tok-내것' }).release)
  }

  // ── [I] load 뒤 실제 설정이 개발 트리 ──
  {
    const w = makeWorld({ devPathJobs: ['job-b'] })
    const r = await deploy(w)
    check('🔴 [I] 올라온 설정이 개발 트리면 배포 완료가 아니다', !r.ok && r.phase === 'post-load')
    check('🔴 [I] 그때 격리 검사까지 가지 않는다', idx(w, 'isolation-gate') === -1)
    check('🔴 [I] 되돌린 뒤 직전 SHA·manifest·예약 job 이다',
      w.sha === PREV && manifestSha(w) === PREV && allLoaded(w))
    const w2 = makeWorld({ isolation: true })
    const r2 = await deploy(w2)
    check('🔴 [I] 최종 격리 검사가 실패해도 되돌린다', !r2.ok && w2.sha === PREV && allLoaded(w2))

    // 🔴 일시적 실패와 달리 **계속** 실패하는 load 는 복구가 완전할 수 없다 — 그렇게 적어야 한다
    const w3 = makeWorld({ loadReturns: { 'job-b': false }, loadEffect: { 'job-b': 'keep' } })
    const r3 = await deploy(w3)
    check('🔴 [I] load 가 계속 실패하면 "복구했다" 고 말하지 않는다', r3.rollback?.complete === false)
    check('🔴 [I] 어느 job 이 내려간 채인지 적는다',
      (r3.rollback?.residual ?? []).some((x) => x.includes('job-b')))
    check('🔴 [I] 그래도 나머지 2개는 올려 둔다',
      w3.state.get('job-a') === 'loaded' && w3.state.get('job-c') === 'loaded')
  }

  // ─────────────────────────────────────────────────────────
  // 🔴 실제 연결부 fixture A~G — 명령 반환값과 실제 상태가 어긋날 때
  // ─────────────────────────────────────────────────────────

  // ── [실A] unload 가 false 를 돌려줬는데 **실제로는 내려갔다** ──
  {
    /**
     * 🔴 반환값만 믿고 "성공한 것만" 되돌리면 이 job 은 내려간 채 남는다.
     *    복구 대상은 목록이 아니라 **지금의 실제 상태**여야 한다.
     */
    const w = makeWorld({ unloadReturns: { 'job-b': false }, unloadEffect: { 'job-b': 'unloaded' } })
    const r = await deploy(w)
    check('🔴 [실A] 반환값이 실패면 배포하지 않는다', !r.ok && r.phase === 'unload')
    check('🔴 [실A] 실제로 내려간 job-b 까지 복구한다 — 최종 3/3', allLoaded(w))
    check('🔴 [실A] 복구가 완전하다고 보고한다', r.rollback?.complete === true)
    check('🔴 [실A] 코드는 건드리지 않았다', idx(w, 'checkout') === -1)
  }

  // ── [실B] unload 가 false 이고 **실제로도 안 내려갔다** ──
  {
    const w = makeWorld({ unloadReturns: { 'job-b': false }, unloadEffect: { 'job-b': 'keep' } })
    const r = await deploy(w)
    check('🔴 [실B] 최종 3/3 이다', !r.ok && allLoaded(w))
    /** 🔴 이미 loaded 인 job 에 `launchctl load` 를 다시 부르면 "already loaded" 로 실패한다 */
    check('🔴 [실B] 이미 올라와 있는 job-b·job-c 에 load 를 다시 부르지 않는다',
      countOf(w, 'load:job-b') === 0 && countOf(w, 'load:job-c') === 0)
    check('🔴 [실B] 내려간 job-a 만 다시 올린다', countOf(w, 'load:job-a') === 1)
  }

  // ── [실C] 관측이 unknown ──
  {
    const w = makeWorld({ probeUnknown: ['job-b'] })
    const r = await deploy(w)
    check('🔴 [실C] preflight 에서 관측 실패는 "실행 중 0" 이 아니다', !r.ok && r.phase === 'preflight')
    check('🔴 [실C] 무엇을 못 봤는지 적는다', r.problems.some((x) => x.includes('job-b')))
    check('🔴 [실C] 그때 unload 도 checkout 도 하지 않는다',
      idx(w, 'unload') === -1 && idx(w, 'checkout') === -1)

    // 🔴 unload 뒤 관측이 unknown 이면 성공이 아니다
    const w2 = makeWorld()
    let unloaded = 0
    const baseUnload = w2.fx.unload
    w2.fx.unload = (l): boolean => { unloaded += 1; return baseUnload(l) }
    const baseProbe = w2.fx.probeJob
    w2.fx.probeJob = (l): JobState => (l === 'job-b' && unloaded >= 2 ? 'unknown' : baseProbe(l))
    const r2 = await deploy(w2)
    check('🔴 [실C] unload 뒤 unknown 은 성공이 아니다', !r2.ok && r2.phase === 'unload')
    check('🔴 [실C] 상태 불명을 그대로 적는다',
      r2.problems.some((x) => x.includes('확인하지 못했다'))
      || (r2.rollback?.residual ?? []).some((x) => x.includes('확인하지 못했다')))
  }

  // ── [실D] rollback 시작 시 일부 job 이 이미 loaded ──
  {
    /** 🔴 게이트 실패는 unload 뒤라 예약 job 이 다 내려가 있다. 그중 하나를 사람이 올려 둔 상황을 만든다 */
    const w = makeWorld({ gateFail: 'gate1', unloadEffect: { 'job-c': 'keep' } })
    // job-c 는 unload 명령이 성공을 돌려주지만 실제로는 loaded 로 남는다 → unload 단계에서 잡힌다
    const r = await deploy(w)
    check('🔴 [실D] unload 했는데 안 내려간 것도 잡는다', !r.ok && r.phase === 'unload')
    check('🔴 [실D] 최종 3/3 · 이미 loaded 인 job-c 에 중복 load 없음',
      allLoaded(w) && countOf(w, 'load:job-c') === 0)
    check('🔴 [실D] 복구가 완전하다고 보고한다', r.rollback?.complete === true)
  }

  // ── [실G] load 명령은 성공했는데 관측이 unknown ──
  {
    const w = makeWorld()
    const baseProbe = w.fx.probeJob
    let loaded = 0
    const baseLoad = w.fx.load
    w.fx.load = (l): boolean => { loaded += 1; return baseLoad(l) }
    w.fx.probeJob = (l): JobState => (l === 'job-b' && loaded >= 2 ? 'unknown' : baseProbe(l))
    const r = await deploy(w)
    check('🔴 [실G] load 뒤 관측이 unknown 이면 완료하지 않는다', !r.ok && r.phase === 'load')
    check('🔴 [실G] 격리 검사까지 가지 않는다', idx(w, 'isolation-gate') === -1)
    check('🔴 [실G] 상태 불명을 복구 잔여로 남긴다',
      (r.rollback?.residual ?? []).some((x) => x.includes('확인하지 못했다')))
  }

  for (const d of worlds) rmSync(d, { recursive: true, force: true })
}

// ─────────────────────────────────────────────────────────
// ⑦ 🔴 단일 실행 authority — 활성 호출 그래프 (2026-09-30 · D100 Lane A)
// ─────────────────────────────────────────────────────────
/**
 * 🔴 정본 "single always-on runtime owner · no routine human stage/env command".
 *    판정은 `stage-authority-graph` — workflow YAML 파싱 · package.json 해석 · launchd ProgramArguments ·
 *    TypeScript import 그래프로 **실제로 닿는 경로**를 따라간다. 문자열 grep 이 아니다.
 *    아래 변이는 실제 저장소 입력을 한 곳씩 되돌려(옛 authority 복원) **정확히 그 위반 코드**가 나는지 본다.
 */
console.log('\n⑦ 🔴 단일 실행 authority (StageDecision → consumer → launchd 러너 하나)')
{
  const base = readAuthorityInputs(process.cwd(), renderedLaunchd())
  const v0 = judgeAuthority(base)
  console.log(`   발행 엔트리(import 그래프) ${v0.publishEntries.join(' · ')}`)
  console.log(`   예약 workflow ${v0.workflows.filter((w) => w.scheduled).map((w) => `${w.file}(${w.cronCount})`).join(' · ') || '없음'}`)
  for (const r of v0.reaches.filter((x) => entryKindOf(x.entry, v0.publishEntries) !== null)) console.log(`   · ${describeReach(r)}`)
  for (const x of v0.violations) console.log(`   🔴 [${x.code}] ${x.where} — ${x.detail}`)
  check('🔴 🔴 지금 저장소 — 단일 실행 authority 위반 0', v0.ok)
  check('🔴 발행 엔트리는 import 그래프로 찾는다 — 자동 러너 · 수동 긴급 도구 둘',
    v0.publishEntries.includes('scripts/original-post-auto-publish.mts') && v0.publishEntries.includes('scripts/original-post-publish-live.mts'))
  check('🔴 launchd 발행 러너가 consumer(--by=publish)를 지나 러너에 닿는다(실제 렌더 plist)',
    v0.reaches.some((r) => r.invoker === `launchd:${PUBLISH_RUNNER_LABEL}` && r.entry === 'scripts/original-post-auto-publish.mts' && r.wrappedBy === 'publish'))
  check('🔴 launchd 공급 러너가 consumer(--by=supply)를 지나 supply-process 에 닿는다(템플릿)',
    v0.reaches.some((r) => r.invoker === 'launchd:com.soransoran.supply-process' && r.entry === 'scripts/supply-process.mts' && r.wrappedBy === 'supply'))
  check('🔴 발행 엔트리의 자동 schedule owner 는 launchd 러너 하나다',
    JSON.stringify(v0.owners['scripts/original-post-auto-publish.mts'] ?? []) === JSON.stringify([`launchd:${PUBLISH_RUNNER_LABEL}`]))

  // ── 행동 — 옛 변수는 어떤 결정도 내리지 못한다 ──
  const T = new Date('2026-09-30T03:00:00Z')
  const hand = { SORAN_CAPACITY_STAGE: 'd10', SORAN_RELEASE_STAGE: 'd10', SORAN_RELEASE_WINDOW_STAGE: 'd10',
    SORAN_RELEASE_WINDOW_FROM: '2026-09-01', SORAN_RELEASE_WINDOW_UNTIL: '2026-12-31', SORAN_RELEASE_CANARY_STAGE: 'd10',
    SORAN_RELEASE_CANARY_DATE: '2026-09-30', SORAN_STAGE_PROOF_STAGE: 'd10', SORAN_STAGE_PROOF_DATE: '2026-09-30' }
  check('🔴 🔴 **손으로 적은 옛 변수 전부(d10) → resolveScale d1 · 천장 d1 · 증명일 없음**',
    resolveScale(hand).releaseStage === 'd1' && resolveScale(hand).capacityStage === 'd1'
    && releaseStageCeiling(hand, T) === 'd1' && boundedReleaseStage('d10', hand, T) === 'd1')
  const off = consumerEnvOf({ ok: false, code: 'NO_DECISION', fallback: 'safest', reason: 'kill switch' })
  check('🔴 🔴 **controller OFF(kill switch) → consumer 가 d1 을 명시해서 넣는다 — env 파일 단계가 이기는 legacy 경로 없음**',
    resolveScale({ ...hand, ...off }).releaseStage === 'd1' && off.SORAN_RELEASE_STAGE === 'd1')
  const withDecision = { ...hand, ...consumerEnvOf({ ok: true, decision: { kstDate: '2026-09-30', release: 'd3', capacity: 'd5', state: 'TRIAL' } as never }) }
  check('🟢 결정이 넣은 칸(d3 · 표식)만 단계가 된다 — 옛 canary/window d10 은 무시',
    resolveScale(withDecision).releaseStage === 'd3' && releaseStageCeiling(withDecision, T) === 'd3')
  const consumeSrc = readFileSync('scripts/stage-consume-exec.mts', 'utf-8')
  check('🔴 consumer 는 kill switch 에서도 결정 칸을 넣는다(빈 overrides 로 실행하는 길 없음)',
    !/let overrides: Record<string, string> = \{\}/.test(consumeSrc) && /overrides = consumerEnvOf\(\{ ok: false, code: 'NO_DECISION', fallback: 'safest'/.test(consumeSrc))

  // ── 변이 — 옛 authority 를 한 곳씩 되살리면 정확히 그 코드로 실패한다 ──
  type Mut = { name: string; want: ViolationCode; apply: (i: AuthorityInputs) => AuthorityInputs }
  const wf = (i: AuthorityInputs, file: string, f: (t: string) => string): AuthorityInputs =>
    ({ ...i, workflows: i.workflows.map((w) => (w.file === file ? { ...w, text: f(w.text) } : w)) })
  const src = (i: AuthorityInputs, file: string, f: (t: string) => string): AuthorityInputs => {
    const m = new Map(i.sources); m.set(file, f(m.get(file) ?? '')); return { ...i, sources: m }
  }
  const sched = (t: string): string => t.replace('on:\n  workflow_dispatch:', "on:\n  schedule:\n    - cron: '30 0 * * *'\n  workflow_dispatch:")
  const muts: Mut[] = [
    { name: 'auto-publish.yml 에 cron 복원', want: 'SCHEDULE_PUBLISH', apply: (i) => wf(i, 'auto-publish.yml', sched) },
    { name: 'auto-publish.yml 이 러너를 직접 실행(--apply)', want: 'CONSUMER_BYPASS',
      apply: (i) => wf(i, 'auto-publish.yml', (t) => t.replace('npx tsx scripts/stage-consume-exec.mts --by=publish -- npx tsx scripts/original-post-auto-publish.mts', 'npx tsx scripts/original-post-auto-publish.mts --apply --limit=1 --trigger=schedule')) },
    { name: 'auto-publish.yml 이 vars.SORAN_RELEASE_STAGE 를 넘김', want: 'LEGACY_ENV',
      apply: (i) => wf(i, 'auto-publish.yml', (t) => t.replace('      DIRECT_URL: ${{ secrets.DIRECT_URL }}\n', '      DIRECT_URL: ${{ secrets.DIRECT_URL }}\n      SORAN_RELEASE_STAGE: ${{ vars.SORAN_RELEASE_STAGE }}\n')) },
    { name: 'auto-publish.yml 이 window 변수를 넘김', want: 'LEGACY_ENV',
      apply: (i) => wf(i, 'auto-publish.yml', (t) => t.replace('      DIRECT_URL: ${{ secrets.DIRECT_URL }}\n', '      DIRECT_URL: ${{ secrets.DIRECT_URL }}\n      SORAN_RELEASE_WINDOW_STAGE: ${{ vars.SORAN_RELEASE_WINDOW_STAGE }}\n')) },
    { name: 'workflow 가 npm run original-post:auto-publish 로 우회(package.json 해석)', want: 'CONSUMER_BYPASS',
      apply: (i) => wf(i, 'auto-publish.yml', (t) => t.replace('npx tsx scripts/stage-consume-exec.mts --by=publish -- npx tsx scripts/original-post-auto-publish.mts', 'npm run -s original-post:auto-publish -- --apply --limit=1')) },
    { name: '발행 러너를 --by=supply 로 감쌈', want: 'CONSUMER_BYPASS',
      apply: (i) => wf(i, 'auto-publish.yml', (t) => t.replace('--by=publish -- npx tsx scripts/original-post-auto-publish.mts', '--by=supply -- npx tsx scripts/original-post-auto-publish.mts')) },
    { name: 'launchd 발행 plist 가 consumer 없이 러너를 부름', want: 'CONSUMER_BYPASS',
      apply: (i) => ({ ...i, launchd: i.launchd.map((l) => (l.source.startsWith('render:original-post-runner(fixed)')
        ? { ...l, xml: l.xml.replace(/<string>[^<]*stage-consume-exec\.mts<\/string>\s*<string>--by=publish<\/string>\s*<string>--<\/string>\s*<string>[^<]*<\/string>\s*<string>tsx<\/string>/, '') } : l)) }) },
    { name: 'launchd 템플릿 env 에 SORAN_CAPACITY_STAGE', want: 'LEGACY_ENV',
      apply: (i) => ({ ...i, launchd: i.launchd.map((l) => (l.source.endsWith('supply-process.plist.template')
        ? { ...l, xml: l.xml.replace('<key>EnvironmentVariables</key>\n  <dict>', '<key>EnvironmentVariables</key>\n  <dict>\n    <key>SORAN_CAPACITY_STAGE</key><string>d10</string>') } : l)) }) },
    // 🔴 공급 처리를 GHA 에서 예약으로 돌리던 워크플로(supply-collect.yml)는 지웠다 — 같은 모양을 새로 만들면 잡힌다
    { name: '새 workflow 가 launchd supply-process 와 같은 작업을 예약', want: 'DUPLICATE_OWNER',
      apply: (i) => ({ ...i, workflows: [...i.workflows, { file: 'mut-supply.yml', text: "on:\n  schedule:\n    - cron: '0 */4 * * *'\njobs:\n  s:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx tsx scripts/stage-consume-exec.mts --by=supply -- npx tsx scripts/supply-process.mts --live\n" }] }) },
    { name: 'workflow 예약이 package.json 을 거쳐 발행 엔트리에 닿음', want: 'SCHEDULE_PUBLISH',
      apply: (i) => ({ ...i, workflows: [...i.workflows, { file: 'mut-pkg.yml', text: "on:\n  schedule:\n    - cron: '0 */4 * * *'\njobs:\n  s:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run original-post:auto-publish\n" }] }) },
    { name: '러너 TS 가 SORAN_RELEASE_WINDOW_STAGE 를 다시 읽음', want: 'DEAD_KEY_READ',
      apply: (i) => src(i, 'scripts/original-post-auto-publish.mts', (t) => `${t}\nconst w = process.env.SORAN_RELEASE_WINDOW_STAGE\nvoid w\n`) },
    { name: '공급 TS 가 SORAN_RELEASE_STAGE 를 직접 읽음(두 번째 stage authority)', want: 'STAGE_ENV_OUTSIDE',
      apply: (i) => src(i, 'scripts/supply-process.mts', (t) => `${t}\nconst s = process.env.SORAN_RELEASE_STAGE\nvoid s\n`) },
    { name: '운영 러너가 검사 전용 표식 fixture 를 import', want: 'FIXTURE_IN_RUNTIME',
      apply: (i) => src(i, 'scripts/original-post-auto-publish.mts', (t) => `import { markedStageEnv } from './lib/stage-decision-fixture'\n${t}\nvoid markedStageEnv\n`) },
    { name: 'package.json script 가 SORAN_RELEASE_STAGE=d10 을 적음', want: 'LEGACY_ENV',
      apply: (i) => ({ ...i, packageScripts: { ...i.packageScripts, 'publish:d10': 'SORAN_RELEASE_STAGE=d10 tsx scripts/stage-consume-exec.mts --by=publish -- npx tsx scripts/original-post-auto-publish.mts' } }) },
    { name: '새 발행 스크립트(import 그래프로만 발견)를 launchd 가 직접 부름', want: 'CONSUMER_BYPASS',
      apply: (i) => {
        const m = new Map(i.sources)
        m.set('scripts/new-publisher.mts', "import { publishOriginalPostTx } from '../src/lib/original-post-publish-tx'\nawait publishOriginalPostTx({} as never)\n")
        return { ...i, sources: m, launchd: [...i.launchd, { source: 'mut:new', xml: '<plist><dict><key>Label</key><string>com.soransoran.new</string><key>ProgramArguments</key><array><string>/x/npx</string><string>tsx</string><string>/rt/scripts/new-publisher.mts</string></array><key>StartInterval</key><integer>600</integer></dict></plist>' }] }
      } },
    { name: '운영 셸이 러너를 직접 실행', want: 'CONSUMER_BYPASS',
      apply: (i) => ({ ...i, shells: [...i.shells, { file: 'scripts/ops/publish-now.sh', text: '#!/bin/sh\ncd "$REPO" && npx tsx scripts/original-post-auto-publish.mts --apply --limit=1 --trigger=local\n' }] }) },
    { name: '고친 관제 화면이 단계 env 읽기를 되살림(ops-status)', want: 'STAGE_ENV_OUTSIDE',
      apply: (i) => src(i, 'scripts/ops-status.mts', (t) => t.replace('    CONTROLLER_ENV, ...COMMENT_LEDGER_ENV_KEYS,', "    'SORAN_RELEASE_STAGE', 'SORAN_CAPACITY_STAGE', CONTROLLER_ENV, ...COMMENT_LEDGER_ENV_KEYS,")) },
  ]
  let killed = 0
  for (const m of muts) {
    const v = judgeAuthority(m.apply(base))
    const hit = v.violations.some((x) => x.code === m.want)
    const baseHad = v0.violations.some((x) => x.code === m.want)
    if (hit && !baseHad) killed += 1
    else console.log(`   🔴 변이 생존 — ${m.name} (기대 ${m.want} · 실제 ${v.violations.map((x) => x.code).join(',') || '위반 0'})`)
  }
  console.log(`   변이 ${killed}/${muts.length} 잡힘`)
  check(`🔴 🔴 **변이 ${muts.length}개 전부 정확한 코드로 잡힌다 (${killed}/${muts.length})**`, killed === muts.length)
}

// ─────────────────────────────────────────────────────────
// ② 실제 관측 — 이 기계가 계약대로인가
// ─────────────────────────────────────────────────────────
console.log('\n② 이 기계의 실제 상태')

const git = (args: readonly string[], cwd: string): string | null => {
  try { return execFileSync('git', [...args], { cwd, encoding: 'utf-8' }).trim() } catch { return null }
}
const valueOf = (xml: string, key: string): string | null => {
  const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)
  return m === null ? null : m[1]!
}
const programOf = (xml: string): string | null => {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)
  if (m === null) return null
  const args = [...m[1]!.matchAll(/<string>([^<]*)<\/string>/g)].map((x) => x[1]!)
  return args.find((a) => a.endsWith('.mts')) ?? null
}
const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink() } catch { return false } }
const real = (p: string): string | null => { try { return realpathSync(p) } catch { return null } }

if (!existsSync(RUNTIME_ROOT)) {
  console.log(`   ⚪ runtime worktree 가 없다 (${RUNTIME_ROOT}) — 이 기계는 예약 실행 기계가 아니다`)
  console.log('   🔴 관측을 건너뛴다. 건너뛴 것은 통과가 아니다')
  // 🔴 운영 판정은 관측 없이는 통과할 수 없다
  check('🔴 [--require-runtime] 관측 없이 격리를 주장하지 않는다', !REQUIRE_RUNTIME)
} else {
  const DEV_ROOTS = (git(['worktree', 'list', '--porcelain'], RUNTIME_ROOT) ?? '')
    .split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length))
    .filter((p) => p !== RUNTIME_ROOT)
  console.log(`   runtime  ${RUNTIME_ROOT}`)
  console.log(`   개발 트리 ${DEV_ROOTS.length}개 — 이 중 어느 것도 실행되면 안 된다`)

  /**
   * 🔴 **내려 둔 job 은 "없어야 정상" 이다** (2026-09-14).
   *    앞선 판은 `RUNTIME_JOBS` 다섯 개가 전부 loaded 여야 통과했다. 그래서
   *    82cook 을 결정에 따라 내려 둔 정상 상태가 **격리 실패**로 찍혔고,
   *    같은 이유로 배포 preflight 도 막혔다. 스위치가 `false` 인 job 은
   *    **등록되지 않은 것이 계약**이고, 올라와 있으면 그때가 실패다.
   */
  const RT_ENV = readRuntimeEnv(RUNTIME_ROOT)
  const { active: ACTIVE_JOBS, disabled: DISABLED_JOBS } = partitionJobsByEnv({
    jobs: RUNTIME_JOBS, env: RT_ENV,
  })
  console.log(`   예약 job  활성 ${ACTIVE_JOBS.length}개`
    + (DISABLED_JOBS.length > 0 ? ` · 🟡 내려 둠 ${DISABLED_JOBS.length}개 (${DISABLED_JOBS.join(' · ')})` : ''))

  // ── 경로 ──
  for (const label of ACTIVE_JOBS) {
    const plist = join(AGENT_DIR, `${label}.plist`)
    if (!existsSync(plist)) { check(`🔴 ${label} plist 가 있다`, false); continue }
    const xml = readFileSync(plist, 'utf-8')
    const v = judgeJobPath({
      label, programPath: programOf(xml), workingDirectory: valueOf(xml, 'WorkingDirectory'),
      runtimeRoot: RUNTIME_ROOT, devRoots: DEV_ROOTS,
    })
    check(`🔴 ${label} 이 runtime 만 가리킨다`, v.ok)
    for (const p of v.problems) console.log(`      ${p}`)
  }

  // ── 🔴 실제 loaded 설정 대조 (파일만 고치고 load 를 안 한 상태를 잡는다) ──
  for (const label of ACTIVE_JOBS) {
    const out = ((): string | null => {
      try { return execFileSync('launchctl', ['print', `gui/${process.getuid?.() ?? 0}/${label}`], { encoding: 'utf-8' }) }
      catch { return null }
    })()
    const v = judgeLoadedConfig({
      label, loaded: parseLaunchctlPrint(out), runtimeRoot: RUNTIME_ROOT, devRoots: DEV_ROOTS,
    })
    // 🔴 관측 실패는 --require-runtime 에서만 실패로 본다 (평소엔 launchctl 이 없을 수 있다)
    if (!v.ok && !REQUIRE_RUNTIME && out === null) {
      console.log(`   ⚪ ${label}: launchctl 관측 불가 — --require-runtime 에서만 막는다`)
    } else {
      check(`🔴 ${label} 의 **실제 loaded** 설정도 runtime 이다`, v.ok)
      for (const p of v.problems) console.log(`      ${p}`)
    }
  }

  // ── loaded 목록 ──
  const loadedRaw = ((): string => { try { return execFileSync('launchctl', ['list'], { encoding: 'utf-8' }) } catch { return '' } })()
  const loaded = loadedRaw.split('\n').map((l) => l.trim().split(/\s+/).pop() ?? '')
    .filter((l) => l.startsWith('com.soransoran.'))
  // 🔴 내려 둔 job 은 **올라와 있으면 실패**다 — 같은 판정부가 함께 본다
  const jobs = judgeLoadedJobs({ loaded, expected: ACTIVE_JOBS, disabled: DISABLED_JOBS })
  check(`🔴 활성 예약 job ${ACTIVE_JOBS.length}개만 loaded 다 — 옛 job·내려 둔 job·중복 0`, jobs.ok)
  for (const p of jobs.problems) console.log(`      ${p}`)

  // ── SHA 고정 ──
  const head = git(['rev-parse', 'HEAD'], RUNTIME_ROOT)
  const detached = git(['symbolic-ref', '-q', 'HEAD'], RUNTIME_ROOT) === null
  const pinned = existsSync(PINNED_SHA_FILE) ? readFileSync(PINNED_SHA_FILE, 'utf-8').trim() : null
  const ancestor = head === null ? null
    : git(['merge-base', '--is-ancestor', head, 'origin/main'], RUNTIME_ROOT) !== null
  const sha = judgeRuntimeSha({ head, pinned, detached, ancestorOfMain: ancestor })
  check('🔴 runtime 이 main 계보의 고정 SHA 에 detached 로 묶여 있다', sha.ok)
  for (const p of sha.problems) console.log(`      ${p}`)
  console.log(`   고정 SHA ${(pinned ?? '(없음)').slice(0, 7)} · HEAD ${(head ?? '?').slice(0, 7)}`
    + ` · detached ${detached ? 'yes' : 'no'} · main 계보 ${ancestor === null ? '확인 못함' : ancestor ? 'yes' : 'no'}`)

  /**
   * ── 🔴 감사 러너 (설치는 선택) — 설치됐으면 값으로 대조한다 (2026-09-28) ──
   *
   *    🔴 **read-only.** plist 를 읽고 `launchctl print` 로 관측하고 runtime 템플릿을 import 해 문자열만 만든다.
   *       파일 쓰기 · launchctl 변경 · DB 0.
   *    🔴 기대 원문은 **runtime 작업 트리의 템플릿**으로 render 한다 — 검사를 돌린 트리의 템플릿이 아니다.
   *    🔴 node 경로(npx · PATH 앞 bin)만 설치본에서 읽는다 — 검사를 돌린 node 버전이 설치 node 와 달라도
   *       거짓 실패가 나지 않게. 스크립트 · 인자 · WD · 예약 시각 · 로그 · PATH 구성은 전부 템플릿과 바이트로 같아야 한다.
   */
  /**
   * 🔴 (2026-09-28 · Track B) 무인 댓글 루프 `com.soransoran.persona-comment-runner` 도 같은 규칙이다 —
   *    설치는 선택이고, 설치됐으면 **그 runtime 트리의 템플릿**으로 render 한 원문과 바이트로 같아야 한다.
   */
  const OPTIONAL_RUNNERS: readonly { label: string; module: string; render: string }[] = [
    { label: AUDIT_RUNNER_LABEL, module: 'auto-ready-audit-template.ts', render: 'renderAuditRunnerPlist' },
    { label: COMMENT_RUNNER_LABEL, module: 'persona-comment-runner-template.ts', render: 'renderCommentRunnerPlist' },
    { label: RUNNER_RECOVER_LABEL, module: 'ops-loop-templates.ts', render: 'renderRunnerRecoverPlist' },
    { label: STAGE_CONTROLLER_LABEL, module: 'ops-loop-templates.ts', render: 'renderStageControllerPlist' },
    // 2026-11-11 Phase 2 — ops shadow observer(권위 0 · ops-loop 소유)도 설치됐으면 같은 규칙으로 대조한다
    { label: OPS_SHADOW_OBSERVER_LABEL, module: 'ops-loop-templates.ts', render: 'renderOpsShadowObserverPlist' },
  ]
  for (const opt of OPTIONAL_RUNNERS) {
    const label = opt.label
    const expectedPlistPath = join(AGENT_DIR, `${label}.plist`)
    const installedXml = ((): string | null => {
      try { return existsSync(expectedPlistPath) ? readFileSync(expectedPlistPath, 'utf-8') : null } catch { return null }
    })()
    const probe = ((): { exitCode: number | null; stdout: string; stderr: string } => {
      try {
        const out = execFileSync('launchctl', ['print', `gui/${process.getuid?.() ?? 0}/${label}`], {
          encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { exitCode: 0, stdout: out, stderr: '' }
      } catch (e) {
        const x = e as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer }
        return { exitCode: typeof x.status === 'number' ? x.status : null, stdout: String(x.stdout ?? ''), stderr: String(x.stderr ?? '') }
      }
    })()
    const { state } = judgeJobState(probe)
    const printed = state === 'loaded' ? probe.stdout : null
    const installedArgs = installedXml === null ? [] : programArguments(installedXml)
    const npxPath = installedArgs[0] ?? null
    const expectedXml = installedXml === null || npxPath === null ? null : await (async (): Promise<string | null> => {
      try {
        const mod: unknown = await import(pathToFileURL(join(RUNTIME_ROOT, 'scripts', 'lib', opt.module)).href)
        const fn = (mod as Record<string, unknown>)[opt.render]
        if (typeof fn !== 'function') return null
        const out: unknown = fn({
          runtimeRoot: RUNTIME_ROOT, npxPath, nodeBinDir: dirname(npxPath),
          logDir: join(homedir(), 'Library', 'Logs', 'soransoran'),
        })
        return typeof out === 'string' ? out : null
      } catch { return null }
    })()
    const program = installedArgs.find((a) => a.endsWith('.mts')) ?? null
    const rel = program !== null && program.startsWith(`${RUNTIME_ROOT}/`) ? program.slice(RUNTIME_ROOT.length + 1) : null
    const tracked = head === null ? null : rel === null ? false : ((): boolean => {
      try { execFileSync('git', ['cat-file', '-e', `${head}:${rel}`], { cwd: RUNTIME_ROOT, stdio: 'ignore' }); return true } catch { return false }
    })()
    const v = judgeOptionalRuntimeJob({
      label, expectedPlistPath, installedXml, installedArgs,
      installedWorkingDirectory: installedXml === null ? null : valueOf(installedXml, 'WorkingDirectory'),
      state, loadedPlistPath: parseLaunchctlPlistPath(printed), loaded: parseLaunchctlPrint(printed), expectedXml,
      runtimeRoot: RUNTIME_ROOT, devRoots: DEV_ROOTS, runtimeHead: head, pinnedSha: pinned, programTrackedAtHead: tracked,
      deferOpsLoopTemplate: DEFER_OPS_LOOP_TEMPLATES,
    })
    opsLoopPending.push(...v.pending)
    // 🔴 관측 실패는 --require-runtime 에서만 실패로 본다 (다른 job 과 같은 규칙)
    if (state === 'unknown' && !REQUIRE_RUNTIME) {
      console.log(`   ⚪ ${label}: launchctl 관측 불가 — --require-runtime 에서만 막는다`)
    } else {
      check(`🔴 ${opt.label} (설치 선택) — 미설치면 통과 · 설치됐으면 경로·인자·원문·loaded·SHA 가 runtime 과 같다`, v.ok)
    }
    for (const p of v.problems) console.log(`      ${p}`)
    for (const p of v.pending) console.log(`      ${p}`)
    for (const n of v.notes) console.log(`   ${v.installed ? '🟢' : '⚪'} ${n}`)
  }

  // ── 자립성 ──
  const devData = DEV_ROOTS.map((d) => real(join(d, '.microseed-data'))).filter((x): x is string => x !== null)
  const rtData = real(join(RUNTIME_ROOT, '.microseed-data'))
  const setup = judgeRuntimeSetup({
    hasNodeModules: existsSync(join(RUNTIME_ROOT, 'node_modules')),
    hasPrismaClient: existsSync(join(RUNTIME_ROOT, 'node_modules', '.prisma', 'client')),
    hasEnvLocal: existsSync(join(RUNTIME_ROOT, '.env.local')),
    envIsLink: isLink(join(RUNTIME_ROOT, '.env.local')),
    hasDataDir: existsSync(join(RUNTIME_ROOT, '.microseed-data')),
    dataIsLink: isLink(join(RUNTIME_ROOT, '.microseed-data')),
    // 🔴 개발 트리가 하나도 없으면 "갈라질 것" 자체가 없다 — 그때는 참으로 본다
    dataSharedWithDev: devData.length === 0 || (rtData !== null && devData.every((d) => d === rtData)),
  })
  check('🔴 runtime 이 혼자서도 돈다 (node_modules · Prisma · env 링크 · 데이터 정본 공유)', setup.ok)
  for (const p of setup.problems) console.log(`      ${p}`)
  console.log(`   데이터 정본 ${rtData ?? '(없음)'}`)

  // ── 🔴 runtime 이 손대지지 않았는가 ──
  const clean = judgeRuntimeClean({ porcelain: git(['status', '--porcelain', '--untracked-files=no'], RUNTIME_ROOT) })
  check('🔴 runtime 에 추적 파일 변경이 없다', clean.ok)
  for (const p of clean.problems) console.log(`      ${p}`)

  // ── 🔴 정본 권한 — 값·해시는 찍지 않는다. 권한만 본다 ──
  const uid = process.getuid?.() ?? -1
  const modeOf = (p: string): { exists: boolean; mode: number; uid: number } => {
    // 🔴 링크가 아니라 **최종 실체**를 본다
    try { const st = statSync(p); return { exists: true, mode: st.mode, uid: st.uid } }
    catch { return { exists: false, mode: 0, uid: -1 } }
  }
  for (const [label, path, max] of [
    ['정본 디렉터리', CANON_DIR, 0o700],
    ['비밀(env)', join(CANON_DIR, 'env.local'), 0o600],
    ['상태(data)', join(CANON_DIR, 'microseed-data'), 0o700],
  ] as const) {
    const v = judgeCanonicalMode({ label, actual: modeOf(path), maxMode: max, currentUid: uid })
    check(`🔴 ${label} 권한이 닫혀 있다 (${max.toString(8)} 이하 · group/other 0)`, v.ok)
    for (const p of v.problems) console.log(`      ${p}`)
  }

  // ── 🔴 옛 plist 가 그 자리에 없는가 — unload 는 지금 세션만 내린다 ──
  const agentFiles = ((): string[] => {
    try { return readdirSync(AGENT_DIR) } catch { return [] }
  })()
  const rollbackFiles = ((): string[] => {
    try { return readdirSync(rollbackDirOf(CANON_DIR)) } catch { return [] }
  })()
  const retiredPlists = judgeRetiredPlists({ agentFiles, rollbackFiles })
  check('🔴 옛 1회판 plist 가 LaunchAgents 에 없다 (재부팅 재등록 차단)', retiredPlists.ok)
  for (const msg of retiredPlists.problems) console.log(`      ${msg}`)

  /**
   * 🔴 **내려 둔 job 의 설치본도 그 자리에 없어야 한다** (2026-09-16 실측).
   *    `false` 로 내리고 unload 했는데 이틀 뒤 두 job 이 다시 loaded 였다 —
   *    파일이 남아 있어 로그인·재부팅 때 launchd 가 다시 등록했다.
   *    🔴 대상은 `partitionJobsByEnv` 의 `disabled` 집합이다 — 이름을 박지 않는다.
   */
  const disabledPlists = judgeDisabledPlists({
    agentFiles, rollbackFiles, disabled: DISABLED_JOBS,
  })
  check('🔴 내려 둔 job 의 plist 가 LaunchAgents 에 없다 (로그인 재등록 차단)', disabledPlists.ok)
  for (const msg of disabledPlists.problems) console.log(`      ${msg}`)

  // ── 🔴 격리 ≠ 최신 — lag 는 알리되 격리 실패로 세지 않는다 ──
  const originMain = git(['rev-parse', 'origin/main'], RUNTIME_ROOT)
  const lagRaw = head === null || originMain === null ? null
    : git(['rev-list', '--count', `${head}..${originMain}`], RUNTIME_ROOT)
  const fresh = judgePromotionFreshness({
    runtimeSha: head, originMainSha: originMain, lag: lagRaw === null ? null : Number(lagRaw),
  })
  console.log(`   승격 신선도 ${fresh.fresh ? '🟢 최신' : '🟡 뒤처짐'} — ${fresh.detail}`)
  console.log('   🔴 뒤처짐은 격리 실패가 아니다 — Wave C 승격 때만 막는다')
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${failN === 0 ? '✅' : '🔴'} ${pass} pass · ${failN} fail\n`)
if (DEFER_OPS_LOOP_TEMPLATES) {
  console.log(opsLoopPending.length === 0
    ? '  🟡 ops-loop 원문 유예 0건 — 그래도 strict 확인은 ops:loop-install --apply 가 한다'
    : `  🟡 ops-loop 원문 유예(pending) ${opsLoopPending.length}건 — 🔴 **배포 미완료**`)
  console.log('  🔴 npm run ops:loop-install -- --apply 가 새 원문을 설치하고 strict 격리 검사를 통과해야 배포 완료다\n')
}
process.exit(failN === 0 ? 0 : 1)
