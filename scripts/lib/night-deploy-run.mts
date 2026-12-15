/**
 * 밤 배포 도구 `deploy:night` — 🔴 **명령을 붙이는 자리**(판단은 `src/lib/night-deploy.ts`) · 2026-12-10 1판
 *
 * 순서(설계 `DESIGN-DEPLOY-TOOL-1208.md` 3-3 · 🟣 판정 6):
 *   확인(정체성 · 셸 DB 주소 · 잠금 · 다른 쓰기 도구 · 창 · FROM 실측 · TARGET = origin/main 끝 · 계보 · 상태 파일 ·
 *   staging = TARGET · CI · 선언 PR · 변경 갈래 · 틈) → `--plan` 은 여기서 끝(쓰기 0 · 상태 파일 하나 제외)
 *   → apply(🔴 12-16 전 거절): `runtime-deploy --stage` → migration 확인 → 틈 → `runtime-deploy --apply` →
 *     `ops:loop-install`(원문 변경이 선언된 밤만 `--apply`) → 확인(`--verify` 와 같은 것)
 *
 * 🔴 배포 · 되돌림 · 설치를 새로 만들지 않는다 — 정본 도구를 부른다. 이 파일이 갖는 것은 순서 · 기다림 · 판정 · 상태 파일뿐이다.
 * 🔴 git 은 읽기만 한다 — fetch 0 · `GIT_OPTIONAL_LOCKS=0`(status 가 index 를 다시 쓰지 않게). staging 을 만드는 것은 `runtime-deploy --stage` 다.
 * 🔴 바깥(GitHub API · launchctl · DB · 정본 도구 실행)은 `NightDeps` 로 받는다 — 검사(`night-deploy-check.mts`)가 격리 git 저장소와
 *    가짜 API · 가짜 호스트를 붙인다. 가짜는 진짜가 낼 수 있는 값(성공 · 실패 · 못 읽음)만 낸다.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  BRANCHES, CATCHUP_TICK_LABELS, deployWindow, EXIT, fail, humanLines, inWindow, judgeApplyNight, judgeBranches, judgeCi, judgePrs, judgeQuiet,
  kstOf, minuteLabel, nextTickGap, nightDateOf, pass, prNumberOf, verdictOf,
  type Branch, type BranchMeasure, type Check, type CiAlt, type CiRun, type MainCommit, type NightArgs, type NightReport, type Slot,
} from '../../src/lib/night-deploy'
import { calendarSlots, readInstalled } from './launchd-install.mjs'

export type NightPaths = {
  /** 지금 돌고 있는 runtime 트리(FROM) */
  runtimeRoot: string
  /** TARGET 을 준비하는 staging 트리 — git 은 여기서 읽는다(`runtime-deploy --stage` 가 fetch 해 둔 곳) */
  stageRoot: string
  /** `~/Library/Application Support/soransoran` — pin · manifest · 배포 잠금 · 상태 파일 폴더 */
  canonDir: string
  agentDir: string
}
export const stateDirOf = (p: NightPaths): string => join(p.canonDir, 'night-deploy')

export type JobProbe = { loaded: boolean | null; running: boolean | null }
export type ToolKind = 'runtime-deploy' | 'ops-loop-install' | 'isolation-check' | 'migrate-status'
export type ToolRun = { rc: number; out: string }
export type PullInfo = { merged: boolean; mergeCommitSha: string | null; headSha: string | null }
export type GithubPort = {
  /** visibility-guard 회차 — null = API 실패 */
  runsFor: (sha: string) => Promise<CiRun[] | null>
  pull: (n: number) => Promise<PullInfo | null>
}
export type HostPort = {
  /** 셸에 있는 DB 주소 변수 이름 */
  shellDbVars: () => string[]
  /** 다른 쓰기 도구 프로세스 줄 · null = 못 읽음 */
  otherWriters: () => string[] | null
  probeJob: (label: string) => JobProbe
  pendingFirstComments: () => number | null
  /** TARGET 코드로 render 한 예약 원문 ≠ 설치본? — staging 트리가 TARGET 일 때만 부른다 */
  measurePlist: (target: string) => BranchMeasure
  /** FROM 트리 · TARGET 트리 코드로 잰 말투 자산 식별자가 다른가 — staging 트리가 TARGET 일 때만 부른다 */
  measureAssets: () => BranchMeasure
  /** 정본 도구 한 번 — 출력 전부 */
  runTool: (kind: ToolKind, cwd: string, args: readonly string[]) => ToolRun
}
export type NightDeps = {
  paths: NightPaths
  /** origin 주소가 이 꼴이어야 한다(정체성) */
  expectOrigin: RegExp
  /** 틈 · 확인이 보는 job — `DEPLOY_QUIESCE_JOBS` + `RUNTIME_JOBS` */
  jobs: readonly string[]
  github: GithubPort
  host: HostPort
  nowMs: () => number
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

// ─────────────────────────────────────────────────────────
// git — 읽기만
// ─────────────────────────────────────────────────────────
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
export function git(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], env: GIT_ENV }).trim()
  } catch { return null }
}
const gitOk = (cwd: string, args: readonly string[]): boolean => git(cwd, args) !== null
const isAncestor = (cwd: string, a: string, b: string): boolean => gitOk(cwd, ['merge-base', '--is-ancestor', a, b])
const hasCommit = (cwd: string, sha: string): boolean => gitOk(cwd, ['cat-file', '-e', `${sha}^{commit}`])

/** FROM..TARGET 첫 부모 줄 — 합침 커밋 · squash 커밋 */
export function mainCommits(cwd: string, from: string, target: string): MainCommit[] | null {
  const out = git(cwd, ['log', '--first-parent', '--format=%H%x09%P%x09%s', `${from}..${target}`])
  if (out === null) return null
  return out.split('\n').filter((l) => l.trim() !== '').map((l) => {
    const [sha, parents, ...subject] = l.split('\t')
    return { sha: sha!, parents: (parents ?? '').split(' ').filter((x) => x !== '').length, subject: subject.join('\t') }
  })
}

// ─────────────────────────────────────────────────────────
// ops:loop-install 계획 출력 읽기 — 그 스크립트의 console.log 꼴(scripts/ops-loop-install.mts:92-106)
// ─────────────────────────────────────────────────────────
export type InstallPlan = {
  readable: boolean
  rows: { label: string; status: string }[]
  supplyOk: boolean | null
  /** 「🔴 …」 문제 줄 */
  problems: string[]
  planOnly: boolean
}
export function parseInstallPlan(out: string): InstallPlan {
  const readable = out.includes('══ 무인 운영 루프 설치') && /(🟢 적용 가능|🔴 막힘 [0-9]+건|✅ 설치 완료)/.test(out)
  const rows = [...out.matchAll(/^ {3}(com\.soransoran\.[a-z0-9.-]+)\s+(신규|최신|교체|미설치)/gm)].map((m) => ({ label: m[1]!, status: m[2]! }))
  const supply = /^ {3}supply consumer (✅|🔴)/m.exec(out)
  const problems = [...out.matchAll(/^ {3}🔴 (.+)$/gm)].map((m) => m[1]!)
  return { readable, rows, supplyOk: supply === null ? null : supply[1] === '✅', problems, planOnly: out.includes('계획만 (변경 0)') }
}
const RUNNING_PROBLEM = /실행 중이다/
const SUPPLY_PROBLEM = /공급 job이 stage consumer 배선이 아니다/
/** 계획이 말하는 「설치본이 바뀔 job」 — 신규 · 교체 · 공급 배선 다름 */
export function installChanges(p: InstallPlan): string[] {
  return [
    ...p.rows.filter((r) => r.status === '신규' || r.status === '교체').map((r) => `${r.label} ${r.status}`),
    ...(p.supplyOk === false ? ['com.soransoran.supply-process 배선 다름'] : []),
  ]
}
/** 실행 중 · 공급 배선 말고 다른 문제 — 있으면 계획을 믿지 않는다 */
export const installOtherProblems = (p: InstallPlan): string[] => p.problems.filter((x) => !RUNNING_PROBLEM.test(x) && !SUPPLY_PROBLEM.test(x))

// ─────────────────────────────────────────────────────────
// 「쓴 것 0」 증명 — 감시 경로의 mtime 전후
// ─────────────────────────────────────────────────────────
function walkFiles(dir: string, out: Map<string, number>): void {
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const n of names) {
    const p = join(dir, n)
    try {
      const st = statSync(p)
      if (st.isDirectory()) walkFiles(p, out)
      else out.set(p, st.mtimeMs)
    } catch { /* 사이에 사라진 파일 — 다음 비교에서 바뀜으로 잡힌다 */ }
  }
}
/** 🔴 상태 파일 폴더는 감시하지 않는다(유일하게 쓰는 곳) */
export function watchSnapshot(p: NightPaths): Map<string, number> {
  const out = new Map<string, number>()
  for (const root of [p.stageRoot, p.runtimeRoot]) {
    const gd = git(root, ['rev-parse', '--absolute-git-dir'])
    if (gd === null) continue
    for (const f of ['HEAD', 'index', 'FETCH_HEAD', 'ORIG_HEAD', 'packed-refs', 'config']) {
      const fp = join(gd, f)
      try { out.set(fp, statSync(fp).mtimeMs) } catch { /* 없는 파일 */ }
    }
    walkFiles(join(gd, 'refs'), out)
  }
  const sd = stateDirOf(p)
  try {
    for (const n of readdirSync(p.canonDir)) {
      const fp = join(p.canonDir, n)
      if (fp === sd) continue
      try { const st = statSync(fp); if (st.isFile()) out.set(fp, st.mtimeMs) } catch { /* 사라짐 */ }
    }
  } catch { /* canon 폴더 없음 */ }
  try {
    for (const n of readdirSync(p.agentDir)) {
      if (!n.startsWith('com.soransoran.')) continue
      const fp = join(p.agentDir, n)
      try { out.set(fp, statSync(fp).mtimeMs) } catch { /* 사라짐 */ }
    }
  } catch { /* LaunchAgents 없음 */ }
  return out
}
export function changedPaths(before: Map<string, number>, after: Map<string, number>): string[] {
  const keys = new Set([...before.keys(), ...after.keys()])
  return [...keys].filter((k) => before.get(k) !== after.get(k)).sort()
}

// ─────────────────────────────────────────────────────────
// 상태 파일 — 밤마다 하나(`<canon>/night-deploy/<KST 밤 날짜>.json`). 🔴 날짜 폴더 복사 0
// ─────────────────────────────────────────────────────────
export type NightStage = 'none' | 'nogo' | 'staging' | 'applying' | 'applied' | 'apply-failed' | 'verify-failed'
export type NightState = {
  nightDate: string
  /** apply 가 고정한 TARGET — `--plan` 은 고정하지 않는다(옛 REHEARSE 가 TARGET 파일을 쓰지 않은 것과 같다 · set-target.sh:33) */
  target: string | null
  from: string | null
  stage: NightStage
  opsRollbackDir: string | null
  history: { at: string; mode: string; target: string | null; verdict: string; code: string | null }[]
}
export const stateFileOf = (p: NightPaths, nightDate: string): string => join(stateDirOf(p), `${nightDate}.json`)
export function readState(p: NightPaths, nightDate: string): NightState | null {
  const f = stateFileOf(p, nightDate)
  if (!existsSync(f)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(f, 'utf-8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    const s = parsed as Partial<NightState>
    if (s.nightDate !== nightDate || !Array.isArray(s.history) || typeof s.stage !== 'string') return null
    return {
      nightDate, target: typeof s.target === 'string' ? s.target : null, from: typeof s.from === 'string' ? s.from : null,
      stage: s.stage, opsRollbackDir: typeof s.opsRollbackDir === 'string' ? s.opsRollbackDir : null, history: s.history,
    }
  } catch { return null }
}
function writeState(p: NightPaths, s: NightState): string {
  const f = stateFileOf(p, s.nightDate)
  mkdirSync(stateDirOf(p), { recursive: true, mode: 0o700 })
  const tmp = `${f}.tmp-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 })
  renameSync(tmp, f)
  return f
}

// ─────────────────────────────────────────────────────────
// 관측 → 확인
// ─────────────────────────────────────────────────────────
const FP_FILE = 'src/lib/quality-contract.fingerprint.json'
function versionAt(cwd: string, sha: string): string | null {
  const raw = git(cwd, ['show', `${sha}:${FP_FILE}`])
  if (raw === null) return null
  try {
    const v: unknown = (JSON.parse(raw) as { version?: unknown }).version
    return typeof v === 'string' && v !== '' ? v : null
  } catch { return null }
}
function readPin(p: NightPaths): string | null {
  try { return readFileSync(join(p.canonDir, 'runtime-pinned-sha'), 'utf-8').trim() } catch { return null }
}
function readManifestSha(p: NightPaths): string | null {
  try {
    const v: unknown = (JSON.parse(readFileSync(join(p.canonDir, 'runtime-manifest.json'), 'utf-8')) as { sha?: unknown }).sha
    return typeof v === 'string' ? v : null
  } catch { return null }
}
function packageName(root: string): string | null {
  try {
    const v: unknown = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { name?: unknown }).name
    return typeof v === 'string' ? v : null
  } catch { return null }
}
const stagedAt = (p: NightPaths, target: string): { ok: boolean; why: string } => {
  const head = git(p.stageRoot, ['rev-parse', 'HEAD'])
  if (head !== target) return { ok: false, why: `staging HEAD ${(head ?? '?').slice(0, 12)} ≠ TARGET ${target.slice(0, 12)}` }
  const st = git(p.stageRoot, ['status', '--porcelain'])
  if (st === null || st !== '') return { ok: false, why: st === null ? 'staging 상태 판독 실패' : 'staging 에 변경 · 새 파일이 있다' }
  if (!existsSync(join(p.stageRoot, 'node_modules'))) return { ok: false, why: 'staging 에 node_modules 가 없다' }
  return { ok: true, why: '' }
}

/** 틈 관측 한 번 */
export function observeQuiet(d: NightDeps): Parameters<typeof judgeQuiet>[0] {
  const running: string[] = []
  const missing: string[] = []
  let unreadable = false
  const slots: Slot[] = []
  const catchUpSlots: Slot[] = []
  for (const label of d.jobs) {
    const installed = readInstalled(d.paths.agentDir, label)
    if (installed === null) continue // 🔴 설치되지 않은 job 은 배포도 설치하지 않는다(runtime-quiesce-jobs 머리) — 틈 판정 밖
    const pr = d.host.probeJob(label)
    if (pr.loaded === null || pr.running === null) { unreadable = true; continue }
    if (!pr.loaded) { missing.push(label); continue }
    if (pr.running) running.push(label)
    const bare = label.replace(/^com\.soransoran\./, '')
    // 🔴 따라잡는 job 은 따로 센다(`CATCHUP_TICK_LABELS` · 12-14 밤 NOGO) — 시각 job 의 6분 틈에 5분 발행이 끼면 틈이 영영 없다
    const into = CATCHUP_TICK_LABELS.includes(bare) ? catchUpSlots : slots
    for (const s of calendarSlots(installed)) into.push({ label: bare, hour: s.hour, minute: s.minute })
  }
  return {
    running: unreadable ? null : running,
    missing,
    gap: nextTickGap(slots, kstOf(d.nowMs()).secondOfDay),
    catchUpGap: nextTickGap(catchUpSlots, kstOf(d.nowMs()).secondOfDay),
    pendingFirstComments: d.host.pendingFirstComments(),
  }
}

type Gathered = {
  checks: Check[]
  from: string | null
  target: string | null
  prs: { declared: number[]; found: number[]; missing: number[]; extra: number[] }
  computed: Branch[]
  ci: { path: '가' | '나' | null; state: string }
  quiet: Check
  nothingToDo: boolean
}

/**
 * 🔴 확인을 **전부** 잰다(첫 실패에서 멈추지 않는다 — 비교 표가 칸마다 값을 가져야 한다). 판정은 `verdictOf` 의 첫 실패다.
 *    opts.staged=false(apply 의 stage 전)면 staging = TARGET 확인과 그 트리로 재는 갈래를 미룬다.
 */
export async function gather(d: NightDeps, args: NightArgs, opts: { windowBlocking: boolean; staged: boolean; state: NightState | null; ownLock?: boolean }): Promise<Gathered> {
  const p = d.paths
  const checks: Check[] = []
  const now = d.nowMs()

  // E1 정체성 — 옛 자리 게이트(DIR=deploy-12xx · common.sh:56-59)를 저장소 정체성으로 바꿨다
  {
    const bad: string[] = []
    for (const [n, root] of [['runtime', p.runtimeRoot], ['staging', p.stageRoot]] as const) {
      const name = packageName(root)
      const origin = git(root, ['remote', 'get-url', 'origin'])
      if (name !== 'soransoran') bad.push(`${n} package ${name ?? '?'}`)
      if (origin === null || !d.expectOrigin.test(origin)) bad.push(`${n} origin 다름`)
    }
    checks.push(bad.length === 0
      ? pass('E1', '저장소 정체성(runtime · staging = soransoran)', 'package · origin 일치', 'common.sh:56-59(자리 게이트)')
      : fail('E1', '저장소 정체성(runtime · staging = soransoran)', 'IDENTITY', bad.join(' · '), 'common.sh:56-59(자리 게이트)'))
  }
  // E2 셸 DB 주소
  {
    const vars = d.host.shellDbVars()
    checks.push(vars.length === 0
      ? pass('E2', '셸에 DB 주소 없음', '없음', 'common.sh:61-63')
      : fail('E2', '셸에 DB 주소 없음', 'SHELL_DB_ENV', `${vars.join(' · ')} 가 있다(값은 찍지 않는다) — unset 한 새 셸에서`, 'common.sh:61-63'))
  }
  // E3 잠금 — 배포기 잠금 · 이 도구의 잠금(apply 가 잡고 있으면 다른 실행이 있다)
  {
    const locks = [join(p.canonDir, 'runtime-deploy.lock'), ...(opts.ownLock === true ? [] : [join(stateDirOf(p), 'run.lockdir')])].filter((f) => existsSync(f))
    checks.push(locks.length === 0
      ? pass('E3', '잠금 없음(배포기 · 이 도구)', '없음', 'run-deploy.sh:41 · common.sh:79-83')
      : fail('E3', '잠금 없음(배포기 · 이 도구)', 'LOCKED', locks.join(' · '), 'run-deploy.sh:41 · common.sh:79-83'))
  }
  // E4 다른 쓰기 도구
  {
    const w = d.host.otherWriters()
    checks.push(w === null
      ? fail('E4', '다른 쓰기 도구 없음', 'OTHER_WRITER_UNREADABLE', 'pgrep 판독 실패 — fail-closed', 'common.sh:44 · run-deploy.sh:42')
      : w.length === 0
        ? pass('E4', '다른 쓰기 도구 없음', '없음', 'common.sh:44 · run-deploy.sh:42')
        : fail('E4', '다른 쓰기 도구 없음', 'OTHER_WRITER', w.join(' | ').slice(0, 200), 'common.sh:44 · run-deploy.sh:42'))
  }
  // E5 창 — 값은 cycle-schedule 에서(옛 묶음은 날마다 손으로 고쳤다)
  {
    const k = kstOf(now)
    const w = deployWindow()
    const label = `${minuteLabel(w.start)}~${minuteLabel(w.end)}`
    checks.push(inWindow(k.minute)
      ? pass('E5', `배포 창 ${label}`, `지금 ${k.hm}`, 'common.sh:33-34 · :74-78', opts.windowBlocking)
      : fail('E5', `배포 창 ${label}`, 'OUTSIDE_WINDOW', `지금 ${k.hm}${opts.windowBlocking ? '' : ' (--plan 은 창을 보지 않는다)'}`, 'common.sh:33-34 · :74-78', opts.windowBlocking))
  }
  // E6 FROM = runtime 실측 — HEAD = pin = manifest · 추적 파일 변경 0 (손 입력 0)
  const from = git(p.runtimeRoot, ['rev-parse', 'HEAD'])
  {
    const pin = readPin(p)
    const man = readManifestSha(p)
    const dirty = git(p.runtimeRoot, ['status', '--porcelain', '--untracked-files=no'])
    const bad = from === null ? 'runtime HEAD 판독 실패'
      : pin !== from ? `pin ${(pin ?? '?').slice(0, 12)} ≠ HEAD ${from.slice(0, 12)}`
        : man !== from ? `manifest ${(man ?? '?').slice(0, 12)} ≠ HEAD ${from.slice(0, 12)}`
          : dirty === null ? 'runtime 상태 판독 실패' : dirty !== '' ? 'runtime 에 추적 파일 변경' : null
    checks.push(bad === null
      ? pass('E6', 'FROM = runtime HEAD = pin = manifest · clean', `FROM ${from!.slice(0, 12)}`, 'common.sh:110-117 · run-deploy.sh:44')
      : fail('E6', 'FROM = runtime HEAD = pin = manifest · clean', 'RUNTIME_NOT_FROM', bad, 'common.sh:110-117 · run-deploy.sh:44'))
  }
  // E7 TARGET = origin/main 끝(ls-remote — 🔴 fetch 하지 않는다) · 그 커밋이 staging 저장소에 있다
  const lsRemote = git(p.stageRoot, ['ls-remote', 'origin', 'refs/heads/main'])
  const target = lsRemote === null ? null : (/^([0-9a-f]{40})\s/.exec(lsRemote)?.[1] ?? null)
  {
    const bad = target === null ? 'origin/main 을 읽지 못했다(ls-remote)'
      : !hasCommit(p.stageRoot, target) ? `TARGET ${target.slice(0, 12)} 커밋이 staging 저장소에 없다 — --plan 은 fetch 하지 않는다(옛 set-target · runtime-deploy --stage 뒤에 돈다)` : null
    checks.push(bad === null
      ? pass('E7', 'TARGET = origin/main 끝', `TARGET ${target!.slice(0, 12)}`, 'set-target.sh:21-25 · run-deploy.sh:46-47')
      : fail('E7', 'TARGET = origin/main 끝', target === null ? 'NO_ORIGIN_MAIN' : 'TARGET_OBJECT_MISSING', bad, 'set-target.sh:21-25 · run-deploy.sh:46-47'))
  }
  // E8 FROM 이 TARGET 의 조상
  let nothingToDo = false
  {
    const name = 'FROM 이 TARGET 의 조상'
    if (from === null || target === null) checks.push(fail('E8', name, 'LINEAGE_UNKNOWN', 'FROM 또는 TARGET 모름', 'set-target.sh:26'))
    else if (from === target) { nothingToDo = true; checks.push(pass('E8', name, 'FROM = TARGET — 할 일 없음', 'set-target.sh:26')) }
    else if (!hasCommit(p.stageRoot, from)) checks.push(fail('E8', name, 'FROM_OBJECT_MISSING', `FROM ${from.slice(0, 12)} 이 staging 저장소에 없다`, 'set-target.sh:26 · run-deploy.sh:45'))
    else checks.push(isAncestor(p.stageRoot, from, target)
      ? pass('E8', name, '계보 이어짐', 'set-target.sh:26')
      : fail('E8', name, 'FROM_NOT_ANCESTOR', `FROM ${from.slice(0, 12)} 이 TARGET 의 조상이 아니다`, 'set-target.sh:26'))
  }
  // E9 같은 밤 상태 파일의 TARGET 과 같다(apply 가 고정한 뒤 main 이 움직였으면 멈춘다)
  {
    const s = opts.state
    const name = '같은 밤 상태 파일의 TARGET 과 같음'
    checks.push(s === null || s.target === null || s.target === target
      ? pass('E9', name, s?.target == null ? '고정된 TARGET 없음' : '같음', 'set-target.sh:16-18 · common.sh:93-97')
      : fail('E9', name, 'TARGET_CHANGED', `상태 파일 ${s.target.slice(0, 12)} ≠ 지금 ${(target ?? '?').slice(0, 12)}(${s.stage}) — 대상이 정말 바뀌었으면 메인이 상태 파일을 보고 결정`, 'set-target.sh:16-18 · common.sh:93-97'))
  }
  // E11 staging = TARGET · clean · node_modules (그 트리로 갈래를 잰다)
  let stageOk = false
  if (opts.staged) {
    const s = target === null ? { ok: false, why: 'TARGET 모름' } : stagedAt(p, target)
    stageOk = s.ok
    checks.push(s.ok
      ? pass('E11', 'staging 트리 = TARGET · clean', '같음', 'common.sh:118-122 · run-deploy.sh:48')
      : fail('E11', 'staging 트리 = TARGET · clean', 'STAGE_NOT_AT_TARGET', `${s.why} — main 이 옛 set-target 뒤에 움직였거나 staging 이 준비되지 않았다`, 'common.sh:118-122 · run-deploy.sh:48'))
  }

  // R1 CI
  let ci: Gathered['ci'] = { path: null, state: '판정 안 함(TARGET 모름)' }
  if (target !== null) {
    const targetRuns = await d.github.runsFor(target)
    let alt: CiAlt | null = null
    if (!(targetRuns !== null && targetRuns.some((r) => r.conclusion === 'success'))) {
      const parents = (git(p.stageRoot, ['rev-list', '--parents', '-n', '1', target]) ?? '').split(' ').slice(1)
      const first = parents[0] ?? null
      let head: string | null = parents.length >= 2 ? parents[1]! : null
      if (head === null) {
        // squash 합침 — 머리는 API 만 안다(같은 판독 함수 prNumberOf)
        const n = prNumberOf({ sha: target, parents: 1, subject: git(p.stageRoot, ['log', '-1', '--format=%s', target]) ?? '' })
        if (n !== null) head = (await d.github.pull(n))?.headSha ?? null
      }
      if (head !== null && first !== null) {
        const tt = git(p.stageRoot, ['rev-parse', `${target}^{tree}`])
        const ht = git(p.stageRoot, ['rev-parse', `${head}^{tree}`])
        alt = { headSha: head, sameTree: tt !== null && tt === ht, holdsFirstParent: hasCommit(p.stageRoot, head) && isAncestor(p.stageRoot, first, head), runs: await d.github.runsFor(head) }
      }
    }
    const j = judgeCi({ target, targetRuns, alt })
    checks.push(j.check)
    ci = { path: j.path, state: j.state }
  } else {
    checks.push(fail('R1', 'TARGET 의 정확한 트리가 CI green', 'CI_NO_TARGET', 'TARGET 모름', '새 규칙(판정 6-a)'))
  }

  // R2 선언 PR
  let prs: Gathered['prs'] = { declared: args.prs, found: [], missing: args.prs, extra: [] }
  if (from !== null && target !== null && from !== target) {
    const commits = mainCommits(p.stageRoot, from, target)
    if (commits === null) {
      checks.push(fail('R2', '선언 PR 이 FROM..TARGET 에 모두 있다', 'PR_LOG_UNREADABLE', 'git log 판독 실패', '새 규칙(판정 6-c)'))
    } else {
      const inMessages = new Set(judgePrs({ declared: args.prs, commits, viaApi: [] }).found)
      const viaApi: number[] = []
      for (const n of args.prs.filter((x) => !inMessages.has(x))) {
        const info = await d.github.pull(n)
        const m = info?.mergeCommitSha ?? null
        if (info !== null && info.merged && m !== null && hasCommit(p.stageRoot, m) && isAncestor(p.stageRoot, m, target) && !isAncestor(p.stageRoot, m, from)) viaApi.push(n)
      }
      const j = judgePrs({ declared: args.prs, commits, viaApi })
      checks.push(j.check)
      prs = { declared: args.prs, found: [...new Set([...j.found, ...viaApi])].sort((a, b) => a - b), missing: j.missing, extra: j.extra }
    }
  } else if (!nothingToDo) {
    checks.push(fail('R2', '선언 PR 이 FROM..TARGET 에 모두 있다', 'PR_RANGE_UNKNOWN', 'FROM..TARGET 범위 모름', '새 규칙(판정 6-c)'))
  }

  // R3 변경 갈래
  let computed: Branch[] = []
  if (from !== null && target !== null && !nothingToDo) {
    const vf = versionAt(p.stageRoot, from)
    const vt = versionAt(p.stageRoot, target)
    const prismaDiff = git(p.stageRoot, ['diff', '--name-only', from, target, '--', 'prisma'])
    const notStaged = { changed: null, detail: opts.staged ? 'staging 이 TARGET 이 아니다' : 'stage 전' } satisfies BranchMeasure
    const m: Record<Branch, BranchMeasure> = {
      contract: vf === null || vt === null ? { changed: null, detail: '지문 version 판독 실패' } : { changed: vf !== vt, detail: `${vf} → ${vt}` },
      migration: prismaDiff === null ? { changed: null, detail: 'git diff 실패' } : { changed: prismaDiff !== '', detail: prismaDiff === '' ? '변경 0' : prismaDiff.split('\n').join(' ') },
      plist: stageOk ? d.host.measurePlist(target) : notStaged,
      assets: stageOk ? d.host.measureAssets() : notStaged,
    }
    // stage 전(apply 첫 확인)에는 git 으로 재는 둘만 판정한다 — 나머지 둘은 stage 뒤 다시 잰다
    const j = judgeBranches(m, args.expect, opts.staged ? BRANCHES : ['contract', 'migration'])
    checks.push(j.check)
    computed = j.computed
  }

  // E12 틈 — `--plan` 은 같은 시각 한 번 재서 적기만 한다(옛 REHEARSE · common.sh:211)
  const quiet = judgeQuiet(observeQuiet(d), false)
  return { checks, from, target, prs, computed, ci, quiet, nothingToDo }
}

// ─────────────────────────────────────────────────────────
// 배포 뒤 확인 — `--verify` 와 apply 의 마지막 단계가 같은 것을 쓴다
// ─────────────────────────────────────────────────────────
export async function verifyChecks(d: NightDeps, target: string): Promise<Check[]> {
  const p = d.paths
  const out: Check[] = []
  const head = git(p.runtimeRoot, ['rev-parse', 'HEAD'])
  const pin = readPin(p)
  const man = readManifestSha(p)
  out.push(head === target && pin === target && man === target
    ? pass('V1', 'runtime HEAD = pin = manifest = TARGET', target.slice(0, 12), 'run-deploy.sh:98-99 · post-check ①')
    : fail('V1', 'runtime HEAD = pin = manifest = TARGET', 'SHA_MISMATCH', `H=${(head ?? '?').slice(0, 12)} P=${(pin ?? '?').slice(0, 12)} M=${(man ?? '?').slice(0, 12)} ≠ ${target.slice(0, 12)}`, 'run-deploy.sh:98-99'))
  const dirty = git(p.runtimeRoot, ['status', '--porcelain', '--untracked-files=no'])
  out.push(dirty === ''
    ? pass('V2', 'runtime 추적 파일 변경 0', 'clean', 'run-deploy.sh:100')
    : fail('V2', 'runtime 추적 파일 변경 0', 'RUNTIME_DIRTY_AFTER', dirty === null ? '판독 실패' : '변경 있음', 'run-deploy.sh:100'))
  const iso = d.host.runTool('isolation-check', p.runtimeRoot, ['--require-runtime'])
  const isoLine = [...iso.out.matchAll(/([0-9]+) pass · ([0-9]+) fail/g)].pop() ?? null
  out.push(iso.rc === 0 && isoLine !== null && isoLine[2] === '0'
    ? pass('V3', '격리 strict 0 fail', `${isoLine[1]} pass · 0 fail`, 'run-deploy.sh:103-107')
    : fail('V3', '격리 strict 0 fail', 'ISOLATION', `rc ${iso.rc} · ${isoLine === null ? '결과 줄 없음' : isoLine[0]}`, 'run-deploy.sh:103-107'))
  // 설치 계획 — 「실행 중」 문제만이면 30초 뒤 다시(최대 6번 · 12-06 22:58 거짓 실패 · run-deploy.sh:109-120)
  let plan = parseInstallPlan('')
  let rc = -1
  for (let i = 1; i <= 6; i++) {
    const r = d.host.runTool('ops-loop-install', p.runtimeRoot, [])
    rc = r.rc
    plan = parseInstallPlan(r.out)
    const onlyRunning = plan.problems.length > 0 && plan.problems.every((x) => RUNNING_PROBLEM.test(x))
    if (!onlyRunning || i === 6) break
    d.log(`설치 계획 — 실행 중 job 만 막힘 · 30초 뒤 다시(${i}/6)`)
    await d.sleep(30_000)
  }
  const changes = installChanges(plan)
  const notInstalled = plan.rows.filter((r) => r.status === '미설치').map((r) => r.label)
  const planBad = !plan.readable ? '계획 출력을 읽지 못했다'
    : !plan.planOnly ? '「계획만 (변경 0)」 줄이 없다'
      : changes.length > 0 ? `원문이 새 코드 판과 다르다 — ${changes.join(' · ')}`
        : notInstalled.length > 0 ? `미설치 ${notInstalled.join(' · ')}`
          : plan.problems.length > 0 ? plan.problems.join(' · ') : null
  out.push(planBad === null && rc === 0
    ? pass('V4', '설치 계획 전부 최신(교체 · 신규 · 미설치 · 🔴 0)', `최신 ${plan.rows.filter((r) => r.status === '최신').length}`, 'run-deploy.sh:109-126')
    : fail('V4', '설치 계획 전부 최신(교체 · 신규 · 미설치 · 🔴 0)', 'INSTALL_PLAN_NOT_LATEST', planBad ?? `rc ${rc}`, 'run-deploy.sh:109-126'))
  const q = observeQuiet(d)
  out.push(q.running !== null && q.missing.length === 0
    ? pass('V5', '설치된 job 전부 loaded', `${d.jobs.length}개 중 설치본 있는 것 전부`, 'run-deploy.sh:127 · post-check ④')
    : fail('V5', '설치된 job 전부 loaded', 'JOBS_MISSING_AFTER', q.running === null ? 'launchctl 판독 실패' : `빠짐 ${q.missing.join(' · ')}`, 'run-deploy.sh:127'))
  return out
}

// ─────────────────────────────────────────────────────────
// 한 번 실행
// ─────────────────────────────────────────────────────────
export async function runNight(args: NightArgs, d: NightDeps): Promise<NightReport> {
  const p = d.paths
  const nowMs = d.nowMs()
  const nightDate = nightDateOf(nowMs)
  const before = watchSnapshot(p)
  const state = readState(p, nightDate)
  const steps: string[] = []
  const base = (): NightReport => ({
    tool: 'deploy:night', mode: args.mode, at: new Date(nowMs).toISOString(), nightDate, from: null, target: null,
    verdict: 'NOGO', firstReason: null, exitCode: EXIT.NOGO, branches: { computed: [], declared: args.expect },
    prs: { declared: args.prs, found: [], missing: [], extra: [] }, ci: { path: null, state: '-' }, quiet: '-', checks: [],
    writes: { watched: before.size, changed: [], stateFile: null }, steps,
  })

  // ── --verify — 읽기만 · 상태 파일도 쓰지 않는다 ──
  if (args.mode === 'verify') {
    const target = args.target ?? state?.target ?? [...(state?.history ?? [])].reverse().find((h) => h.target !== null)?.target ?? null
    const r = base()
    if (target === null) {
      r.firstReason = 'NO_TARGET — 상태 파일에 TARGET 이 없다(--target=<SHA>)'
      r.exitCode = EXIT.USAGE
    } else {
      r.target = target
      r.checks = await verifyChecks(d, target)
      const v = verdictOf(r.checks)
      r.verdict = v.go ? 'DONE' : 'FAILED'
      r.firstReason = v.first === null ? null : `${v.first.code} — ${v.first.detail}`
      r.exitCode = v.go ? EXIT.OK : EXIT.VERIFY_FAILED
    }
    r.writes.changed = changedPaths(before, watchSnapshot(p))
    return r
  }

  // 🔴 상태 파일이 있는데 못 읽으면 덮어쓰지 않는다 — 그 밤의 표식(applying · applied …)을 잃는다
  if (state === null && existsSync(stateFileOf(p, nightDate))) {
    const r = base()
    r.firstReason = `STATE_UNREADABLE — ${stateFileOf(p, nightDate)} 를 읽지 못했다 · 메인이 본다`
    r.writes.changed = changedPaths(before, watchSnapshot(p))
    return r
  }

  // ── --plan — 쓰기 0(상태 파일 하나 제외) · 창 무시 · stage 를 부르지 않는다 ──
  if (args.mode === 'plan') {
    const g = await gather(d, args, { windowBlocking: false, staged: true, state })
    const r = fill(base(), g)
    const v = verdictOf(g.checks)
    r.verdict = g.nothingToDo && v.go ? 'DONE' : v.go ? 'GO' : 'NOGO'
    r.firstReason = v.first === null ? null : `${v.first.code} — ${v.first.detail}`
    r.exitCode = v.go ? EXIT.OK : EXIT.NOGO
    const next: NightState = state ?? { nightDate, target: null, from: null, stage: 'none', opsRollbackDir: null, history: [] }
    next.history.push({ at: r.at, mode: 'plan', target: g.target, verdict: r.verdict, code: v.first?.code ?? null })
    r.writes.stateFile = writeState(p, next)
    r.writes.changed = changedPaths(before, watchSnapshot(p))
    return r
  }

  // ── apply — 🔴 12-16 전 거절(코드 상수 · 상태 파일 · 환경 변수로 못 푼다) ──
  const dateGate = judgeApplyNight(nightDate)
  if (!dateGate.ok) {
    const r = base()
    r.firstReason = `${dateGate.code} — ${dateGate.reason}`
    r.exitCode = EXIT.USAGE
    r.writes.changed = changedPaths(before, watchSnapshot(p))
    return r
  }
  return applyNight(args, d, { nightDate, state, before, base, steps })
}

function fill(r: NightReport, g: Gathered): NightReport {
  r.from = g.from
  r.target = g.target
  r.checks = [...g.checks, g.quiet]
  r.branches.computed = g.computed
  r.prs = g.prs
  r.ci = g.ci
  r.quiet = g.quiet.ok ? `틈 ✅ ${g.quiet.detail}` : `틈 아님 — ${g.quiet.code} · ${g.quiet.detail}`
  return r
}

async function applyNight(args: NightArgs, d: NightDeps, c: {
  nightDate: string; state: NightState | null; before: Map<string, number>; base: () => NightReport; steps: string[]
}): Promise<NightReport> {
  const p = d.paths
  const st: NightState = c.state ?? { nightDate: c.nightDate, target: null, from: null, stage: 'none', opsRollbackDir: null, history: [] }
  const finish = (r: NightReport, stage: NightStage | null): NightReport => {
    if (stage !== null) st.stage = stage
    st.history.push({ at: new Date(d.nowMs()).toISOString(), mode: 'apply', target: r.target, verdict: r.verdict, code: r.firstReason?.split(' — ')[0] ?? null })
    r.writes.stateFile = writeState(p, st)
    r.writes.changed = changedPaths(c.before, watchSnapshot(p))
    return r
  }
  // 같은 밤 표식 — 옛 run-deploy.sh:19-26(applied 면 다시 하지 않는다 · applying · verify-failed 는 사람 판단)
  if (st.stage === 'applied') {
    const r = c.base(); r.target = st.target; r.verdict = 'DONE'; r.exitCode = EXIT.OK; r.firstReason = '이미 applied — 다시 하지 않는다'
    return finish(r, null)
  }
  if (st.stage === 'applying' || st.stage === 'verify-failed') {
    const r = c.base(); r.target = st.target; r.firstReason = `STATE_${st.stage.toUpperCase()} — 사람 판단(옛 ROLLBACK §R4 · 상태 파일)`
    return finish(r, null)
  }
  const lockDir = join(stateDirOf(p), 'run.lockdir')
  // 잠금 전 확인(E3 가 잠금 폴더를 본다) — 잠금은 확인이 GO 일 때만 잡는다
  let g = await gather(d, args, { windowBlocking: true, staged: false, state: st })
  // CI 진행 중이면 창 끝까지 60초마다 다시(설계 3-3 단계 4)
  while (g.checks.some((x) => x.id === 'R1' && (x.code === 'CI_PENDING' || x.code === 'CI_NONE')) && inWindow(kstOf(d.nowMs()).minute)) {
    d.log('CI 기다림 — 60초 뒤 다시')
    await d.sleep(60_000)
    g = await gather(d, args, { windowBlocking: true, staged: false, state: st })
  }
  let r = fill(c.base(), g)
  let v = verdictOf(g.checks)
  if (g.nothingToDo && v.go) { r.verdict = 'DONE'; r.exitCode = EXIT.OK; r.firstReason = 'FROM = TARGET — 할 일 없음'; return finish(r, null) }
  if (!v.go) { r.firstReason = `${v.first!.code} — ${v.first!.detail}`; return finish(r, 'nogo') }
  const target = g.target!
  try { mkdirSync(stateDirOf(p), { recursive: true, mode: 0o700 }); mkdirSync(lockDir) } catch {
    r.firstReason = 'LOCKED — 다른 실행이 있다'; return finish(r, null)
  }
  try {
    st.target = target
    st.from = g.from
    st.stage = 'staging'
    writeState(p, st)
    // ① stage — 정본 배포기(runtime 트리 · FROM 코드). 판 올림 해소는 1판 밖이다(설계 4절 · 옛 resolve 절차)
    c.steps.push('runtime-deploy --stage')
    const sr = d.host.runTool('runtime-deploy', p.runtimeRoot, ['--stage', `--target=${target}`])
    if (sr.rc !== 0 || !sr.out.includes('✅ STAGED PASS')) {
      r.firstReason = /TARGET_UNRESOLVED/.test(sr.out)
        ? 'CONTRACT_UNRESOLVED — 판 올림 해소(resolve)는 1판 밖이다. 옛 resolve 절차 뒤 다시'
        : `STAGED_NOT_PASS — rc ${sr.rc}`
      return finish(r, 'nogo')
    }
    // ② staging 트리로 갈래를 다시 잰다(예약 원문 · 말투 자산은 TARGET 코드로만 잴 수 있다)
    g = await gather(d, args, { windowBlocking: true, staged: true, state: st, ownLock: true })
    r = fill(c.base(), g)
    v = verdictOf(g.checks)
    if (!v.go) { r.firstReason = `${v.first!.code} — ${v.first!.detail}`; return finish(r, 'nogo') }
    // ③ migration 밤 — 운영 DB 적용 끝인지 읽기만(도구는 migrate 하지 않는다)
    if (args.expect.includes('migration')) {
      c.steps.push('prisma migrate status')
      const m = d.host.runTool('migrate-status', p.stageRoot, [])
      if (m.rc !== 0 || !/Database schema is up to date/.test(m.out)) { r.firstReason = 'MIGRATION_NOT_APPLIED — 낮에 창업자 결정 · 적용 뒤'; return finish(r, 'nogo') }
    }
    // ④ 틈 — 20초마다 · 창 끝까지
    for (;;) {
      const q = judgeQuiet(observeQuiet(d), true)
      if (q.ok) { r.quiet = `틈 ✅ ${q.detail}`; break }
      if (!inWindow(kstOf(d.nowMs()).minute)) { r.firstReason = `QUIET_TIMEOUT — 창 끝까지 틈 없음(${q.code})`; return finish(r, 'nogo') }
      await d.sleep(20_000)
    }
    // ⑤ main 이 그 사이 움직였나 — 배포기는 origin/main 끝만 받는다(runtime-deploy.ts NOT_ORIGIN_MAIN)
    const tip = /^([0-9a-f]{40})\s/.exec(git(p.stageRoot, ['ls-remote', 'origin', 'refs/heads/main']) ?? '')?.[1] ?? null
    if (tip !== target) { r.firstReason = `MAIN_MOVED — origin/main ${(tip ?? '?').slice(0, 12)} ≠ TARGET`; return finish(r, 'nogo') }
    // ⑥ apply — staging 트리의 배포기(TARGET 코드). 실패하면 배포기가 스스로 되돌린다(runtime-deploy ⑬)
    st.stage = 'applying'
    writeState(p, st)
    c.steps.push('runtime-deploy --apply')
    const ar = d.host.runTool('runtime-deploy', p.stageRoot, ['--apply', `--target=${target}`])
    if (ar.rc !== 0) {
      r.verdict = 'FAILED'
      r.exitCode = EXIT.DEPLOY_FAILED
      r.firstReason = `DEPLOY_RC_${ar.rc} — ${ar.out.includes('직전 상태로 되돌렸다') ? '배포기가 스스로 되돌렸다(complete)' : '🔴 되돌림이 완전하지 않을 수 있다(residual) — 출력 끝을 본다'}`
      return finish(r, 'apply-failed')
    }
    // ⑦ 설치 — 계획(변경 0) · 원문이 바뀌는 밤(plist 선언)만 --apply
    c.steps.push('ops:loop-install (계획)')
    const plan = parseInstallPlan(d.host.runTool('ops-loop-install', p.runtimeRoot, []).out)
    const changes = installChanges(plan)
    if (changes.length > 0) {
      if (!args.expect.includes('plist')) {
        r.verdict = 'FAILED'; r.exitCode = EXIT.VERIFY_FAILED
        r.firstReason = `UNDECLARED_INSTALL_CHANGE — ${changes.join(' · ')}`
        return finish(r, 'verify-failed')
      }
      c.steps.push('ops:loop-install --apply')
      const ir = d.host.runTool('ops-loop-install', p.runtimeRoot, ['--apply'])
      st.opsRollbackDir = /--rollback=(\S+)/.exec(ir.out)?.[1] ?? null
      if (ir.rc !== 0) {
        r.verdict = 'FAILED'; r.exitCode = EXIT.VERIFY_FAILED; r.firstReason = `INSTALL_FAILED rc ${ir.rc}`
        return finish(r, 'verify-failed')
      }
    }
    // ⑧ 확인
    c.steps.push('확인(--verify 와 같음)')
    const vc = await verifyChecks(d, target)
    r.checks = [...r.checks, ...vc]
    const vv = verdictOf(vc)
    if (!vv.go) {
      r.verdict = 'FAILED'; r.exitCode = EXIT.VERIFY_FAILED; r.firstReason = `${vv.first!.code} — ${vv.first!.detail}`
      return finish(r, 'verify-failed')
    }
    r.verdict = 'DONE'; r.exitCode = EXIT.OK; r.firstReason = null
    return finish(r, 'applied')
  } finally {
    try { rmdirSync(lockDir) } catch { /* 이미 없음 */ }
  }
}

export const printReport = (r: NightReport, out: (line: string) => void): void => {
  out(JSON.stringify(r))
  for (const l of humanLines(r)) out(l)
}
