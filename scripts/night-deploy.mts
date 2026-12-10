#!/usr/bin/env tsx
/**
 * 밤 배포 — `npm run deploy:night` (2026-12-10 · 1판 · 설계 `DESIGN-DEPLOY-TOOL-1208.md` · 🟣 Fable 12-08 판정 6)
 *
 *   npm run deploy:night -- --prs=<n,…> [--expect=contract,plist,migration,assets] --plan   쓰기 0(상태 파일 하나) · 창 무시
 *   npm run deploy:night -- --verify [--target=<SHA>]                                       읽기만 · 배포 뒤 확인
 *   npm run deploy:night -- --prs=<n,…> [--expect=…]                                        🔴 apply — **12-16 밤 전에는 거절**
 *
 * 🔴 상시 호스트에서 돈다 — git 은 staging 트리(`~/Documents/soransoran-runtime-stage`)에서 읽고, FROM 은 runtime 트리를 잰다.
 *    `--plan` 은 fetch · stage · 배포 · 설치를 하지 않는다. 옛 묶음 set-target(staging = TARGET) 뒤에 돌린다.
 * 🔴 판단은 `src/lib/night-deploy.ts`, 순서는 `scripts/lib/night-deploy-run.mts` — 여기는 진짜 명령(GitHub API · launchctl ·
 *    pgrep · 정본 도구)을 붙이는 자리다. server-only 0 · tsconfig 없이 tsx 로 돈다(러너 조건).
 * 종료: 0 GO/끝 · 2 사용법/거절 · 3 NOGO(쓰기 0) · 4 배포기 실패(스스로 되돌림) · 5 배포 뒤 확인 실패
 */
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { EXIT, parseNightArgs, type BranchMeasure, type CiRun } from '../src/lib/night-deploy'
import { parsePersonaAssetIdentityOutput } from '../src/lib/runtime-deploy'
import { judgeJobState, RUNTIME_JOBS } from '../src/lib/runtime-isolation'
import { leftoverPlaceholders, readInstalled, render, templatePathOf } from './lib/launchd-install.mjs'
import {
  git, installChanges, installOtherProblems, parseInstallPlan, printReport, runNight,
  type GithubPort, type HostPort, type NightPaths, type PullInfo, type ToolKind,
} from './lib/night-deploy-run.mjs'
import { DEPLOY_QUIESCE_JOBS } from './lib/runtime-quiesce-jobs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOME = homedir()
const PATHS: NightPaths = {
  runtimeRoot: join(HOME, 'Documents', 'soransoran-runtime'),
  stageRoot: join(HOME, 'Documents', 'soransoran-runtime-stage'),
  canonDir: join(HOME, 'Library', 'Application Support', 'soransoran'),
  agentDir: join(HOME, 'Library', 'LaunchAgents'),
}
const REPO_API = 'https://api.github.com/repos/MogoKim/soransoran'
const UID = process.getuid?.() ?? 0
/** 🔴 자식 tsx 에 부모의 tsconfig 가 새지 않게(기억 tsx-tsconfig-leaks-to-children) */
const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'TSX_TSCONFIG_PATH'))
/** 옛 common.sh:44 OTHER_WRITERS 그대로 — 배포 · 설치 · Persona 투입 · 해소 도구가 돌고 있으면 멈춘다 */
const OTHER_WRITERS = 'runtime-deploy.mts|ops-loop-install|persona-cohort-run.mts|persona-cohort-seed.mts|persona-reference-supplement-build.mts|persona-comment-cap-apply|persona-d30-oneshot|persona-p15-remediation|auto-ready-defect-resolve'
const TOOL_SCRIPT: Readonly<Record<Exclude<ToolKind, 'migrate-status'>, string>> = {
  'runtime-deploy': 'scripts/runtime-deploy.mts',
  'ops-loop-install': 'scripts/ops-loop-install.mts',
  'isolation-check': 'scripts/runtime-isolation-check.mts',
}

// ── GitHub API — 공개 저장소 · 무인증(GITHUB_TOKEN 이 있으면 붙인다) · 실패는 null(fail-closed) ──
async function getJson(url: string): Promise<unknown | null> {
  try {
    const token = process.env.GITHUB_TOKEN
    const r = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'deploy-night', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(15_000),
    })
    return r.ok ? ((await r.json()) as unknown) : null
  } catch { return null }
}
const str = (o: Record<string, unknown>, k: string): string | null => (typeof o[k] === 'string' ? (o[k] as string) : null)
const github: GithubPort = {
  runsFor: async (sha) => {
    const j = await getJson(`${REPO_API}/actions/workflows/visibility-guard.yml/runs?head_sha=${sha}&per_page=30`)
    if (typeof j !== 'object' || j === null || !Array.isArray((j as { workflow_runs?: unknown }).workflow_runs)) return null
    const runs: CiRun[] = []
    for (const x of (j as { workflow_runs: unknown[] }).workflow_runs) {
      if (typeof x !== 'object' || x === null) return null
      const o = x as Record<string, unknown>
      if (typeof o.id !== 'number' || str(o, 'head_sha') !== sha) continue
      runs.push({ id: o.id, headSha: sha, event: str(o, 'event') ?? '?', status: str(o, 'status') ?? '?', conclusion: str(o, 'conclusion'), createdAt: str(o, 'created_at') ?? '' })
    }
    return runs
  },
  pull: async (n) => {
    const j = await getJson(`${REPO_API}/pulls/${n}`)
    if (typeof j !== 'object' || j === null) return null
    const o = j as Record<string, unknown>
    const head = typeof o.head === 'object' && o.head !== null ? str(o.head as Record<string, unknown>, 'sha') : null
    return { merged: o.merged === true, mergeCommitSha: str(o, 'merge_commit_sha'), headSha: head } satisfies PullInfo
  },
}

// ── 호스트 ──
const sh = (cmd: string, args: readonly string[], cwd?: string): { rc: number; out: string; err: string } => {
  const r = spawnSync(cmd, [...args], { cwd, encoding: 'utf-8', env: CHILD_ENV, maxBuffer: 64 * 1024 * 1024 })
  return { rc: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '' }
}
const RENDER_VARS = {
  npx: process.execPath.replace(/\/node$/, '/npx'), node: process.execPath, nodebin: dirname(process.execPath),
  repo: PATHS.runtimeRoot, logdir: join(HOME, 'Library', 'Logs', 'soransoran'),
}
const PERSONA_IDENTITY_SNIPPET = "import('./src/lib/persona-reference-digest.ts').then((m) => console.log(JSON.stringify(m.readRuntimePersonaAssetIdentity())))"
const host: HostPort = {
  shellDbVars: () => ['DATABASE_URL', 'DIRECT_URL', 'SORAN_ISOLATED_DB'].filter((k) => (process.env[k] ?? '') !== ''),
  otherWriters: () => {
    const r = sh('pgrep', ['-fl', OTHER_WRITERS])
    if (r.rc === 1) return []
    if (r.rc !== 0) return null
    return r.out.split('\n').filter((l) => l.trim() !== '' && !/\bpgrep\b/.test(l) && !l.startsWith(`${process.pid} `))
  },
  probeJob: (label) => {
    const r = sh('launchctl', ['print', `gui/${UID}/${label}`])
    const st = judgeJobState({ exitCode: r.rc === -1 ? null : r.rc, stdout: r.out, stderr: r.err }).state
    if (st === 'unknown') return { loaded: null, running: null }
    if (st === 'unloaded') return { loaded: false, running: false }
    const m = /^\s*state = (.+)$/m.exec(r.out)
    return { loaded: true, running: m === null ? null : m[1]!.trim() === 'running' }
  },
  pendingFirstComments: () => {
    const r = spawnSync('npx', ['tsx', join(HERE, 'lib', 'night-deploy-readonly.mts')], {
      cwd: PATHS.stageRoot, encoding: 'utf-8', env: { ...CHILD_ENV, STAGE_ROOT: PATHS.stageRoot },
    })
    const m = /^PENDING count=([0-9]+) /m.exec(r.stdout ?? '')
    return r.status === 0 && m !== null ? Number(m[1]) : null
  },
  measurePlist: (target) => {
    // ① ops-loop 소유 job — TARGET 코드(staging 트리)의 설치기 계획(변경 0 · scripts/ops-loop-install.mts:105-110 에서 끝난다)
    const r = sh('npx', ['tsx', TOOL_SCRIPT['ops-loop-install']], PATHS.stageRoot)
    const plan = parseInstallPlan(r.out)
    if (!plan.readable) return { changed: null, detail: `설치 계획 판독 실패(rc ${r.rc})` }
    const other = installOtherProblems(plan)
    if (other.length > 0) return { changed: null, detail: `설치 계획 문제 — ${other.join(' · ')}` }
    const changes = installChanges(plan)
    // ② 공급 job — 배포기가 TARGET 템플릿으로 다시 쓴다(runtime-deploy ⑦ renderFromTarget 과 같은 render)
    for (const label of RUNTIME_JOBS) {
      const installed = readInstalled(PATHS.agentDir, label)
      if (installed === null) continue
      const raw = git(PATHS.stageRoot, ['show', `${target}:${templatePathOf(label)}`])
      if (raw === null || raw === '') return { changed: null, detail: `${label} 템플릿 없음` }
      const xml = render(raw, RENDER_VARS)
      if (leftoverPlaceholders(xml).length > 0) return { changed: null, detail: `${label} placeholder 남음` }
      if (xml !== installed && !changes.some((c) => c.startsWith(label))) changes.push(`${label} 교체`)
    }
    return { changed: changes.length > 0, detail: changes.length === 0 ? '설치본 = TARGET render' : changes.join(' · ') } satisfies BranchMeasure
  },
  measureAssets: () => {
    const of = (cwd: string): string | null => {
      const r = sh('npx', ['tsx', '-e', PERSONA_IDENTITY_SNIPPET], cwd)
      const id = parsePersonaAssetIdentityOutput(r.rc === 0 ? r.out : null)
      return id === null ? null : JSON.stringify(id)
    }
    const a = of(PATHS.runtimeRoot)
    const b = of(PATHS.stageRoot)
    if (a === null || b === null) return { changed: null, detail: '말투 자산 식별자를 재지 못했다' }
    return { changed: a !== b, detail: a === b ? 'FROM 트리 = TARGET 트리' : 'TARGET 코드가 다른 자산을 읽는다' }
  },
  runTool: (kind, cwd, args) => {
    const r = kind === 'migrate-status' ? sh('npx', ['prisma', 'migrate', 'status'], cwd) : sh('npx', ['tsx', TOOL_SCRIPT[kind], ...args], cwd)
    const out = `${r.out}\n${r.err}`
    process.stderr.write(out)
    return { rc: r.rc, out }
  },
}

const parsed = parseNightArgs(process.argv.slice(2))
if (!parsed.ok) {
  console.error(`🔴 ${parsed.reason}`)
  console.error('   npm run deploy:night -- --prs=<n,…> [--expect=contract,plist,migration,assets] --plan')
  process.exit(EXIT.USAGE)
}
const report = await runNight(parsed.args, {
  paths: PATHS,
  expectOrigin: /github\.com[:/]MogoKim\/soransoran(\.git)?$/,
  jobs: [...DEPLOY_QUIESCE_JOBS, ...RUNTIME_JOBS],
  github, host,
  nowMs: () => Date.now(),
  sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  log: (line) => console.error(line),
})
printReport(report, (l) => console.log(l))
process.exit(report.exitCode)
