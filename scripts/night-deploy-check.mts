#!/usr/bin/env tsx
/**
 * 밤 배포 도구 `deploy:night` 검사 — 🔴 **격리 git 저장소만.** 호스트 · 운영 DB · 실제 runtime · 네트워크 0 (2026-12-10)
 *
 *   npm run check:night-deploy
 *
 * 임시 폴더에 bare 저장소(가짜 origin) · runtime 사본(FROM) · staging 사본(TARGET) · 가짜 canon(pin · manifest) · 가짜 LaunchAgents 를
 * 만들고, **진짜 git 읽기 코드**로 판정을 돌린다. 바깥(GitHub API · launchctl · pgrep · DB · 정본 도구)만 가짜로 붙인다.
 * 🔴 가짜는 진짜가 낼 수 있는 값만 낸다(기억 fixture-cannot-exceed-reality):
 *    API 는 회차 목록 또는 null(실패) · launchctl 은 loaded/running 또는 null · 정본 도구는 rc 와 그 도구의 실제 출력 꼴 ·
 *    가짜 배포기의 apply 는 진짜처럼 runtime 을 TARGET 으로 옮기고 pin · manifest 를 쓴다(안 옮기고 rc 0 이면 확인이 잡아야 한다).
 * 잡아야 할 반례(설계 6-3 · 지시서 6): TARGET ≠ main 끝 · 선언 PR 누락 · 갈래 선언 불일치 · CI 미green · 창 밖 · 12-16 전 apply
 *   + 환경 불변(정체성 · 셸 DB 주소 · 잠금 · 다른 쓰기 도구 · FROM 실측 · 계보 · 상태 파일) · `--plan` 이 쓴 것 0(전체 파일 mtime).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CATCHUP_TICK_LABELS, ciStateOf, deployWindow, EXIT, FIRST_APPLY_NIGHT_KST, judgeApplyNight, judgeQuiet, minuteLabel, nextTickGap, nightDateOf,
  parseNightArgs, prNumberOf, QUIET_CATCHUP_GAP_SEC, QUIET_MIN_GAP_SEC, type BranchMeasure, type Slot, type CiRun, type NightArgs, type NightReport,
} from '../src/lib/night-deploy'
import {
  installChanges, parseInstallPlan, readState, runNight, stateDirOf, stateFileOf,
  type GithubPort, type HostPort, type JobProbe, type NightDeps, type NightPaths, type PullInfo, type ToolKind, type ToolRun,
} from './lib/night-deploy-run.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  ❌ ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

// ─────────────────────────────────────────────────────────
// 격리 세계
// ─────────────────────────────────────────────────────────
const ROOT = mkdtempSync(join(tmpdir(), 'night-deploy-check-'))
// 🔴 운영 경로 가드 — 이 검사가 쓰는 곳은 임시 폴더뿐이다(기억 test-wrapper-drops-ledger-path)
if (!ROOT.startsWith(tmpdir())) { console.error('임시 폴더가 아니다'); process.exit(2) }
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_OPTIONAL_LOCKS: '0' }
const g = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (dir: string, file: string, body: string): void => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), body) }

type World = { paths: NightPaths; bare: string; work: string; from: string; target: string; head101: string; n: number }
let worldNo = 0
// 달력 없이 간격(60초)으로만 도는 job 하나 — 실제 label 이 아니라 그 모양만 본뜬다(관측 job 참조 ratchet 밖)
const INTERVAL_JOB = 'com.soransoran.fixture-interval-job'
const JOBS = ['com.soransoran.original-post-runner', 'com.soransoran.persona-comment-runner', 'com.soransoran.supply-process', INTERVAL_JOB]
const plistOf = (label: string, slots: [number, number][]): string => `<?xml version="1.0"?><plist><dict><key>Label</key><string>${label}</string>`
  + (slots.length === 0 ? '<key>StartInterval</key><integer>60</integer>'
    : `<key>StartCalendarInterval</key><array>${slots.map(([h, m]) => `<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m}</integer></dict>`).join('')}</array>`)
  + '</dict></plist>'

/**
 * FROM = 바탕 커밋. 그 위에 #101(merge 합침 · 브랜치는 main 끝에서 땄다) · #102(squash `(#102)`) · 번호 없는 커밋(#104 · API 로만 이어진다).
 * opts 로 그날의 변경을 더한다(판 올림 · prisma). TARGET = main 끝. runtime = FROM · staging = TARGET.
 */
function makeWorld(opts: { contractBump?: boolean; prisma?: boolean; lastMergeUpToDate?: boolean } = {}): World {
  worldNo += 1
  const base = join(ROOT, `w${worldNo}`)
  const bare = join(base, 'origin.git')
  const work = join(base, 'work')
  mkdirSync(base, { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env: ENV })
  execFileSync('git', ['clone', '-q', bare, work], { env: ENV, stdio: 'ignore' })
  g(work, 'checkout', '-q', '-b', 'main')
  put(work, 'package.json', '{ "name": "soransoran" }\n')
  put(work, '.gitignore', 'node_modules\n')
  put(work, 'src/lib/quality-contract.fingerprint.json', '{ "version": "quality-v36", "files": {} }\n')
  put(work, 'prisma/schema.prisma', '// schema\n')
  put(work, 'a.txt', 'a\n')
  g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'base')
  const from = g(work, 'rev-parse', 'HEAD')
  // #102 squash
  put(work, 'b.txt', 'b\n'); g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'fix: thing (#102)')
  // #104 번호 없는 커밋(rebase 합침 꼴) — API 만 안다
  put(work, 'd.txt', 'd\n'); g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'chore: rebased change')
  if (opts.contractBump) { put(work, 'src/lib/quality-contract.fingerprint.json', '{ "version": "quality-v37", "files": {} }\n'); g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'feat: v37 (#105)') }
  if (opts.prisma) { put(work, 'prisma/migrations/0035_x/migration.sql', '-- x\n'); g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'feat: 0035 (#106)') }
  // #101 merge — 브랜치를 main 끝에서 딴다(tree 같음 · 첫 부모 품음). lastMergeUpToDate=false 면 옛 main 에서 딴다
  g(work, 'checkout', '-q', '-b', 'feat-a', opts.lastMergeUpToDate === false ? from : 'main')
  put(work, 'c.txt', 'c\n'); g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'feat: c')
  const head101 = g(work, 'rev-parse', 'HEAD')
  g(work, 'checkout', '-q', 'main')
  g(work, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #101 from someone/feat-a', 'feat-a')
  g(work, 'push', '-q', 'origin', 'main')
  const target = g(work, 'rev-parse', 'HEAD')
  const runtimeRoot = join(base, 'runtime')
  const stageRoot = join(base, 'stage')
  execFileSync('git', ['clone', '-q', bare, runtimeRoot], { env: ENV, stdio: 'ignore' })
  g(runtimeRoot, 'checkout', '-q', '--detach', from)
  execFileSync('git', ['clone', '-q', bare, stageRoot], { env: ENV, stdio: 'ignore' })
  g(stageRoot, 'checkout', '-q', '--detach', target)
  mkdirSync(join(stageRoot, 'node_modules'))
  const canonDir = join(base, 'canon')
  mkdirSync(canonDir)
  writeFileSync(join(canonDir, 'runtime-pinned-sha'), `${from}\n`)
  writeFileSync(join(canonDir, 'runtime-manifest.json'), JSON.stringify({ sha: from }))
  const agentDir = join(base, 'LaunchAgents')
  mkdirSync(agentDir)
  // 예약: 발행 10분마다 · 댓글 :07/:27/:47 · 공급 22:35 · 간격 job 60초(달력 없음)
  writeFileSync(join(agentDir, 'com.soransoran.original-post-runner.plist'), plistOf('com.soransoran.original-post-runner', Array.from({ length: 288 }, (_, i) => [Math.floor(i / 12), (i % 12) * 5] as [number, number])))
  writeFileSync(join(agentDir, 'com.soransoran.persona-comment-runner.plist'), plistOf('com.soransoran.persona-comment-runner', Array.from({ length: 72 }, (_, i) => [Math.floor(i / 3), 7 + (i % 3) * 20] as [number, number])))
  writeFileSync(join(agentDir, 'com.soransoran.supply-process.plist'), plistOf('com.soransoran.supply-process', [[22, 35]]))
  writeFileSync(join(agentDir, `${INTERVAL_JOB}.plist`), plistOf(INTERVAL_JOB, []))
  return { paths: { runtimeRoot, stageRoot, canonDir, agentDir }, bare, work, from, target, head101, n: worldNo }
}

// ─────────────────────────────────────────────────────────
// 가짜 바깥 — 진짜가 낼 수 있는 값만
// ─────────────────────────────────────────────────────────
const run = (id: number, headSha: string, status: string, conclusion: string | null, createdAt = '2026-12-10T12:00:00Z', event = 'push'): CiRun =>
  ({ id, headSha, event, status, conclusion, createdAt })
const INSTALL_PLAN_OK = [
  '', '══ 무인 운영 루프 설치 — 계획만 (변경 0) ══', '',
  '   runtime abcdef0 · publish heartbeat', '   supply consumer ✅',
  `   ${'com.soransoran.original-post-runner'.padEnd(42)} 최신`,
  `   ${'com.soransoran.persona-comment-runner'.padEnd(42)} 최신`,
  '', '🟢 적용 가능 · 실제 적용은 --apply', '',
].join('\n')
type Fake = {
  runs: Map<string, CiRun[] | null>
  pulls: Map<number, PullInfo | null>
  probe: (label: string) => JobProbe
  pending: number | null
  plist: BranchMeasure
  assets: BranchMeasure
  dbVars: string[]
  writers: string[] | null
  tool: (kind: ToolKind, cwd: string, args: readonly string[]) => ToolRun
  calls: string[]
  now: number
}
/** 2026-12-10 22:50 KST — 오늘 밤 --plan 자리 */
const PLAN_NOW = Date.parse('2026-12-10T13:50:00Z')
function fake(w: World): Fake {
  const f: Fake = {
    runs: new Map([[w.target, [run(1, w.target, 'completed', 'success')]]]),
    pulls: new Map<number, PullInfo | null>([[104, null]]),
    probe: () => ({ loaded: true, running: false }),
    pending: 0,
    plist: { changed: false, detail: '설치본 = TARGET render' },
    assets: { changed: false, detail: 'FROM 트리 = TARGET 트리' },
    dbVars: [],
    writers: [],
    calls: [],
    now: PLAN_NOW,
    tool: (kind, _cwd, args) => {
      if (kind === 'isolation-check') return { rc: 0, out: '  예약 실행 격리\n  12 pass · 0 fail\n' }
      if (kind === 'ops-loop-install') return { rc: 0, out: INSTALL_PLAN_OK }
      if (kind === 'migrate-status') return { rc: 0, out: 'Database schema is up to date!' }
      if (args.includes('--stage')) return { rc: 0, out: `\n✅ STAGED PASS — runtime·target 미해소 0.\n` }
      // 🔴 진짜 배포기처럼 runtime 을 옮기고 pin · manifest 를 쓴다
      const t = args.find((a) => a.startsWith('--target='))!.slice('--target='.length)
      g(w.paths.runtimeRoot, 'fetch', '-q', 'origin')
      g(w.paths.runtimeRoot, 'checkout', '-q', '--detach', t)
      writeFileSync(join(w.paths.canonDir, 'runtime-pinned-sha'), `${t}\n`)
      writeFileSync(join(w.paths.canonDir, 'runtime-manifest.json'), JSON.stringify({ sha: t }))
      return { rc: 0, out: 'runtime 단계 통과\n' }
    },
  }
  // #104 는 API 로만 이어진다
  const sha104 = g(w.work, 'log', '--format=%H', '--grep=chore: rebased change', '-n', '1')
  f.pulls.set(104, { merged: true, mergeCommitSha: sha104, headSha: null })
  f.pulls.set(103, { merged: false, mergeCommitSha: null, headSha: null })
  return f
}
function deps(w: World, f: Fake, expectOrigin = new RegExp(`${w.bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)): NightDeps {
  const github: GithubPort = { runsFor: async (sha) => (f.runs.has(sha) ? f.runs.get(sha)! : []), pull: async (n) => f.pulls.get(n) ?? null }
  const host: HostPort = {
    shellDbVars: () => f.dbVars,
    otherWriters: () => f.writers,
    probeJob: (l) => f.probe(l),
    pendingFirstComments: () => f.pending,
    measurePlist: () => f.plist,
    measureAssets: () => f.assets,
    runTool: (kind, cwd, args) => { f.calls.push(`${kind} ${args.join(' ')}`.trim()); return f.tool(kind, cwd, args) },
  }
  return {
    paths: w.paths, expectOrigin, jobs: JOBS, github, host,
    nowMs: () => f.now, sleep: async (ms) => { f.now += ms }, log: () => {},
  }
}
const argsOf = (argv: string[]): NightArgs => {
  const p = parseNightArgs(argv)
  if (!p.ok) throw new Error(p.reason)
  return p.args
}
const first = (r: NightReport): string => (r.firstReason ?? '').split(' — ')[0]!
function allFiles(dir: string, out = new Map<string, number>()): Map<string, number> {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    const st = statSync(p)
    if (st.isDirectory()) allFiles(p, out); else out.set(p, st.mtimeMs)
  }
  return out
}
const PLAN = (prs: string, ...more: string[]): NightArgs => argsOf(['--plan', `--prs=${prs}`, ...more])

try {
  // ═══ 순수 판단 ═══
  console.log('── 순수 판단')
  check('merge 합침 문구 → PR 번호', prNumberOf({ sha: 'x', parents: 2, subject: 'Merge pull request #959 from MogoKim/feat/e' }) === 959)
  check('squash 제목 끝 (#N) → PR 번호(판정 6-c)', prNumberOf({ sha: 'x', parents: 1, subject: 'feat(x): y (#973)' }) === 973)
  check('부모 하나인 「Merge pull request」 는 squash 꼴로만 본다', prNumberOf({ sha: 'x', parents: 1, subject: 'Merge pull request #5 from a/b' }) === null)
  check('main 을 브랜치에 합친 커밋은 PR 이 아니다', prNumberOf({ sha: 'x', parents: 2, subject: "Merge remote-tracking branch 'origin/main' into feat/x" }) === null)
  check('창 = 마지막 공급 회차 + 9분 ~ 23:50(시간표에서)', minuteLabel(deployWindow().start) === '22:44' && minuteLabel(deployWindow().end) === '23:50')
  check('🔴 apply 날짜 가드 — 12-15 거절 · 12-16 통과', !judgeApplyNight('2026-12-15').ok && judgeApplyNight(FIRST_APPLY_NIGHT_KST).ok)
  check('밤 날짜 — 01:30 KST 는 전날 밤', nightDateOf(Date.parse('2026-12-10T16:30:00Z')) === '2026-12-10')
  check('CI — 성공 뒤 같은 SHA 재실행 실패면 실패', ciStateOf([run(1, 's', 'completed', 'success', '2026-12-10T10:00:00Z'), run(2, 's', 'completed', 'failure', '2026-12-10T11:00:00Z')]).state === 'failed')
  check('CI — 취소는 green 이 아니다(앞 성공이 있으면 그것)', ciStateOf([run(1, 's', 'completed', 'cancelled', '2026-12-10T11:00:00Z')]).state === 'none'
    && ciStateOf([run(1, 's', 'completed', 'success', '2026-12-10T10:00:00Z'), run(2, 's', 'completed', 'cancelled', '2026-12-10T11:00:00Z')]).state === 'green')
  check('다음 회차 — 정각 직후 90초 안은 0초(11-28 경계)', nextTickGap([{ label: 'p', hour: 23, minute: 20 }], 23 * 3600 + 20 * 60 + 3)?.gapSec === 0)
  check('다음 회차 — 자정 넘어 이어 센다', nextTickGap([{ label: 'c', hour: 1, minute: 0 }], 23 * 3600 + 50 * 60)?.gapSec === 70 * 60)
  {
    // ── 틈은 job 종류로 가른다(12-14 밤 NOGO) ──
    const q = (gap: number, catchUp: number | null) => judgeQuiet({
      running: [], missing: [], pendingFirstComments: 0,
      gap: { gapSec: gap, who: 'navercafe-collect' }, catchUpGap: catchUp === null ? null : { gapSec: catchUp, who: 'original-post-runner' },
    }, true)
    check('틈 — 시각 job 6분 · 따라잡는 job 150초면 통과', q(QUIET_MIN_GAP_SEC, QUIET_CATCHUP_GAP_SEC).ok)
    check('🔴 틈 — 따라잡는 job 이 150초 안이면 아니다(배포기가 job 을 내리기 전에 회차가 뜬다)', !q(QUIET_MIN_GAP_SEC, QUIET_CATCHUP_GAP_SEC - 1).ok)
    check('🔴 틈 — 시각 job 이 6분 안이면 아니다(수집 · 공급 · 결정 회차를 놓친다)', !q(QUIET_MIN_GAP_SEC - 1, 10_000).ok)
    check('틈 — 설치된 따라잡는 job 이 없으면 그 조건은 없다', q(QUIET_MIN_GAP_SEC, null).ok)
    // 따라잡는 job 목록 = 템플릿 label 대조는 `runtime-isolation-check` ⑧ 에 있다(템플릿 의존이 깊어 이 검사의 변이 사본에 넣지 않는다)
    check('따라잡는 job 목록 — 발행 · 감사 · 댓글 셋', CATCHUP_TICK_LABELS.length === 3 && CATCHUP_TICK_LABELS.includes('original-post-runner'))
    // 🔴 12-14 호스트 설치본 예약표 그대로 — 하루 30초 칸마다 판정을 재 본다
    const at = (label: string, hm: [number, number][]): Slot[] => hm.map(([hour, minute]) => ({ label, hour, minute }))
    const every = (step: number, offset = 0): [number, number][] => Array.from({ length: 1440 / step }, (_, i) => [Math.floor((i * step + offset) / 60), (i * step + offset) % 60] as [number, number])
    const cycles: [number, number][] = [[1, 0], [4, 0], [6, 30], [8, 20], [10, 0], [11, 20], [12, 20], [13, 20], [15, 20], [17, 20], [18, 20], [20, 20], [22, 20], [23, 50]]
    const strict = [
      ...at('navercafe-collect', cycles),
      ...at('supply-process', [[1, 15], [4, 15], [6, 45], [8, 35], [10, 15], [11, 35], [12, 35], [13, 35], [15, 35], [17, 35], [18, 35], [20, 35], [22, 35], [0, 5]]),
      ...at('stage-controller', [[2, 50], [3, 10], [3, 30], [3, 45], [3, 48]]),
    ]
    const catchUp = [...at('original-post-runner', every(5)), ...at('auto-ready-audit', every(30, 10)), ...at('persona-comment-runner', every(20, 7))]
    const win = deployWindow()
    let oldPass = 0
    let newPass = 0
    let inWin = 0
    let unsafe = 0
    for (let t = 0; t < 86400; t += 30) {
      if ((nextTickGap([...strict, ...catchUp], t)?.gapSec ?? 0) >= QUIET_MIN_GAP_SEC) oldPass += 1
      const ok = q(nextTickGap(strict, t)!.gapSec, nextTickGap(catchUp, t)!.gapSec).ok
      if (!ok) continue
      newPass += 1
      if (t >= win.start * 60 && t < win.end * 60) inWin += 1
      if (strict.some((s) => { const d = ((s.hour * 60 + s.minute) * 60 - t + 86400) % 86400; return d < QUIET_MIN_GAP_SEC })) unsafe += 1
    }
    check('🔴 5분 발행 예약표에서 옛 규칙(모든 job 6분)은 하루 한 번도 통과하지 못한다 — 12-14 밤 NOGO 재현', oldPass === 0, `${oldPass}`)
    check('🔴 새 규칙은 배포 창 안에 틈이 있다', inWin > 0, `창 ${inWin} · 하루 ${newPass}`)
    check('🔴 새 규칙이 통과한 칸 어디에도 시각 job 회차가 6분 안에 없다', unsafe === 0, `${unsafe}`)
  }
  check('인자 — PR 없음 · 모르는 갈래 · 모르는 인자 거절', !parseNightArgs(['--plan']).ok && !parseNightArgs(['--plan', '--prs=1', '--expect=css']).ok && !parseNightArgs(['--plan', '--prs=1', '--force']).ok)
  {
    const plan = parseInstallPlan(INSTALL_PLAN_OK.replace(`${'com.soransoran.persona-comment-runner'.padEnd(42)} 최신`, `${'com.soransoran.persona-comment-runner'.padEnd(42)} 교체`))
    check('설치 계획 출력 읽기 — 교체 한 줄', plan.readable && installChanges(plan).length === 1, JSON.stringify(installChanges(plan)))
  }

  // ═══ 기준: 오늘 밤 꼴 GO ═══
  console.log('── 기준(GO)')
  {
    const w = makeWorld()
    const f = fake(w)
    const before = allFiles(join(ROOT, `w${w.n}`))
    const r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('선언 PR 셋(merge · squash · API) · 갈래 없음 · CI green → GO exit 0', r.verdict === 'GO' && r.exitCode === EXIT.OK, `${r.verdict} ${r.firstReason}`)
    check('FROM = runtime 실측 · TARGET = origin/main 끝', r.from === w.from && r.target === w.target)
    check('CI 길 (가)', r.ci.path === '가')
    const after = allFiles(join(ROOT, `w${w.n}`))
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k))
    const sf = stateFileOf(w.paths, '2026-12-10')
    check('🔴 --plan 이 쓴 것 = 상태 파일 하나뿐(격리 세계 전체 파일 mtime)', changed.length === 1 && changed[0] === sf, changed.join(' · '))
    check('도구 자신의 감시 — 바뀐 것 0', r.writes.changed.length === 0 && r.writes.watched > 0, r.writes.changed.join(' · '))
    check('--plan 은 정본 도구를 부르지 않는다(stage · apply · 설치 0)', f.calls.length === 0, f.calls.join(' · '))
    check('상태 파일 — TARGET 을 고정하지 않는다(옛 REHEARSE)', readState(w.paths, '2026-12-10')?.target === null)
    check('더 들어온 PR 은 막지 않고 목록에만', r.prs.extra.length === 0 && r.prs.missing.length === 0)
    const r2 = await runNight(PLAN('101'), deps(w, f))
    check('더 들어온 PR(#102) → 목록에만 · GO', r2.verdict === 'GO' && r2.prs.extra.includes(102), `${r2.verdict} ${r2.firstReason}`)
  }

  // ═══ 반례 — 각각 NOGO ═══
  console.log('── 반례(NOGO)')
  {
    // TARGET ≠ main 끝 — 옛 set-target 뒤 main 이 움직였다
    const w = makeWorld()
    put(w.work, 'e.txt', 'e\n'); g(w.work, 'add', '-A'); g(w.work, 'commit', '-q', '-m', 'feat: late (#107)'); g(w.work, 'push', '-q', 'origin', 'main')
    const f = fake(w)
    const late = g(w.work, 'rev-parse', 'HEAD')
    f.runs.set(late, [run(9, late, 'completed', 'success')])
    let r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 main 이 움직였다(staging 에 그 커밋 없음) → NOGO TARGET_OBJECT_MISSING', r.verdict === 'NOGO' && first(r) === 'TARGET_OBJECT_MISSING', `${first(r)}`)
    g(w.paths.stageRoot, 'fetch', '-q', 'origin')
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 main 이 움직였다(fetch 됨 · staging 은 옛 끝) → NOGO STAGE_NOT_AT_TARGET', r.verdict === 'NOGO' && first(r) === 'STAGE_NOT_AT_TARGET', `${first(r)}`)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    let r = await runNight(PLAN('101,102,103,104'), deps(w, f))
    check('🔴 선언 PR #103 이 없다(API: 안 합침) → NOGO PR_NOT_IN_TARGET', r.verdict === 'NOGO' && first(r) === 'PR_NOT_IN_TARGET' && r.prs.missing.join() === '103', `${first(r)} ${r.prs.missing}`)
    f.pulls.set(104, null)
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 문구 없는 PR · API 실패 → NOGO(fail-closed)', r.verdict === 'NOGO' && first(r) === 'PR_NOT_IN_TARGET', first(r))
    f.pulls.set(104, { merged: true, mergeCommitSha: w.from, headSha: null })
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 API 의 합침 커밋이 FROM 안(이미 배포됨) → 범위 밖 NOGO', r.verdict === 'NOGO' && first(r) === 'PR_NOT_IN_TARGET', first(r))
  }
  {
    const w = makeWorld()
    const f = fake(w)
    let r = await runNight(PLAN('101,102,104', '--expect=contract'), deps(w, f))
    check('🔴 판 올림 선언 · 실제 안 올림 → NOGO BRANCH_MISMATCH', r.verdict === 'NOGO' && first(r) === 'BRANCH_MISMATCH', first(r))
    f.plist = { changed: true, detail: 'com.soransoran.persona-comment-runner 교체' }
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 예약 원문 바뀜 · 선언 없음 → NOGO BRANCH_MISMATCH', r.verdict === 'NOGO' && first(r) === 'BRANCH_MISMATCH', first(r))
    r = await runNight(PLAN('101,102,104', '--expect=plist'), deps(w, f))
    check('예약 원문 바뀜 · 선언 plist → GO', r.verdict === 'GO', `${r.verdict} ${r.firstReason}`)
    f.plist = { changed: false, detail: '' }
    f.assets = { changed: null, detail: '말투 자산 식별자를 재지 못했다' }
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 말투 자산 못 잼 → NOGO BRANCH_UNMEASURED(fail-closed)', r.verdict === 'NOGO' && first(r) === 'BRANCH_UNMEASURED', first(r))
    f.assets = { changed: true, detail: 'TARGET 코드가 다른 자산을 읽는다' }
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 말투 자산 바뀜 · 선언 없음 → NOGO', r.verdict === 'NOGO' && first(r) === 'BRANCH_MISMATCH', first(r))
  }
  {
    const w = makeWorld({ contractBump: true })
    const f = fake(w)
    let r = await runNight(PLAN('101,102,104,105'), deps(w, f))
    check('🔴 판 올림(v36 → v37) · 선언 없음 → NOGO BRANCH_MISMATCH', r.verdict === 'NOGO' && first(r) === 'BRANCH_MISMATCH', first(r))
    r = await runNight(PLAN('101,102,104,105', '--expect=contract'), deps(w, f))
    check('판 올림 · 선언 contract → GO', r.verdict === 'GO' && r.branches.computed.join() === 'contract', `${r.verdict} ${r.firstReason}`)
  }
  {
    const w = makeWorld({ prisma: true })
    const f = fake(w)
    let r = await runNight(PLAN('101,102,104,106'), deps(w, f))
    check('🔴 prisma migration · 선언 없음 → NOGO BRANCH_MISMATCH', r.verdict === 'NOGO' && first(r) === 'BRANCH_MISMATCH', first(r))
    r = await runNight(PLAN('101,102,104,106', '--expect=migration'), deps(w, f))
    check('prisma migration · 선언 migration → GO', r.verdict === 'GO', `${r.verdict} ${r.firstReason}`)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.runs.set(w.target, [run(1, w.target, 'in_progress', null)])
    f.runs.set(w.head101, [])
    let r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 CI 진행 중 → NOGO CI_PENDING', r.verdict === 'NOGO' && first(r) === 'CI_PENDING', first(r))
    f.runs.set(w.target, [run(1, w.target, 'completed', 'failure')])
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 CI 실패 → NOGO CI_FAILED', r.verdict === 'NOGO' && first(r) === 'CI_FAILED', first(r))
    f.runs.set(w.target, [run(1, w.target, 'completed', 'cancelled')])
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 CI 취소만 → NOGO CI_NONE', r.verdict === 'NOGO' && first(r) === 'CI_NONE', first(r))
    f.runs.set(w.target, null)
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 GitHub API 실패 → NOGO CI_API_FAIL(fail-closed)', r.verdict === 'NOGO' && first(r) === 'CI_API_FAIL', first(r))
    // (나) — TARGET 회차 없음 · 트리가 같은 PR 머리 green
    f.runs.set(w.target, [])
    f.runs.set(w.head101, [run(5, w.head101, 'completed', 'success', '2026-12-10T09:00:00Z', 'pull_request')])
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('(나) 트리 같은 PR 머리 green · 첫 부모 품음 → GO', r.verdict === 'GO' && r.ci.path === '나', `${r.verdict} ${r.firstReason}`)
  }
  {
    const w = makeWorld({ lastMergeUpToDate: false })
    const f = fake(w)
    f.runs.set(w.target, [])
    f.runs.set(w.head101, [run(5, w.head101, 'completed', 'success', '2026-12-10T09:00:00Z', 'pull_request')])
    const r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 (나) PR 머리 green 이지만 옛 main 에서 땄다(트리 다름) → NOGO', r.verdict === 'NOGO' && first(r) === 'CI_NONE', `${first(r)} ${r.firstReason}`)
  }

  // ═══ 환경 불변 ═══
  console.log('── 환경 불변(NOGO)')
  {
    const w = makeWorld()
    const f = fake(w)
    let r = await runNight(PLAN('101,102,104'), deps(w, f, /github\.com[:/]MogoKim\/soransoran(\.git)?$/))
    check('🔴 origin 이 다르다 → NOGO IDENTITY', r.verdict === 'NOGO' && first(r) === 'IDENTITY', first(r))
    f.dbVars = ['DATABASE_URL']
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 셸에 DB 주소 → NOGO SHELL_DB_ENV', r.verdict === 'NOGO' && first(r) === 'SHELL_DB_ENV', first(r))
    f.dbVars = []
    writeFileSync(join(w.paths.canonDir, 'runtime-deploy.lock'), 'x')
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 배포기 잠금 → NOGO LOCKED', r.verdict === 'NOGO' && first(r) === 'LOCKED', first(r))
    rmSync(join(w.paths.canonDir, 'runtime-deploy.lock'))
    f.writers = ['4242 npx tsx scripts/auto-ready-defect-resolve.mts']
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 다른 쓰기 도구 → NOGO OTHER_WRITER', r.verdict === 'NOGO' && first(r) === 'OTHER_WRITER', first(r))
    f.writers = null
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 pgrep 판독 실패 → NOGO(fail-closed)', r.verdict === 'NOGO' && first(r) === 'OTHER_WRITER_UNREADABLE', first(r))
    f.writers = []
    writeFileSync(join(w.paths.canonDir, 'runtime-pinned-sha'), `${w.target}\n`)
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 pin ≠ runtime HEAD → NOGO RUNTIME_NOT_FROM', r.verdict === 'NOGO' && first(r) === 'RUNTIME_NOT_FROM', first(r))
    writeFileSync(join(w.paths.canonDir, 'runtime-pinned-sha'), `${w.from}\n`)
    writeFileSync(join(w.paths.runtimeRoot, 'a.txt'), 'dirty\n')
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 runtime 추적 파일 변경 → NOGO RUNTIME_NOT_FROM', r.verdict === 'NOGO' && first(r) === 'RUNTIME_NOT_FROM', first(r))
    g(w.paths.runtimeRoot, 'checkout', '-q', '--', 'a.txt')
    writeFileSync(join(w.paths.stageRoot, 'stray.txt'), 'x\n')
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 staging 에 새 파일 → NOGO STAGE_NOT_AT_TARGET', r.verdict === 'NOGO' && first(r) === 'STAGE_NOT_AT_TARGET', first(r))
    rmSync(join(w.paths.stageRoot, 'stray.txt'))
    // 상태 파일 — apply 가 고정한 TARGET 과 다르다
    mkdirSync(stateDirOf(w.paths), { recursive: true })
    writeFileSync(stateFileOf(w.paths, '2026-12-10'), JSON.stringify({ nightDate: '2026-12-10', target: w.from, from: w.from, stage: 'nogo', opsRollbackDir: null, history: [] }))
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 상태 파일 TARGET ≠ 지금 → NOGO TARGET_CHANGED', r.verdict === 'NOGO' && first(r) === 'TARGET_CHANGED', first(r))
    writeFileSync(stateFileOf(w.paths, '2026-12-10'), '{ broken')
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 상태 파일을 못 읽는다 → NOGO STATE_UNREADABLE · 덮어쓰지 않는다', r.verdict === 'NOGO' && first(r) === 'STATE_UNREADABLE'
      && readFileSync(stateFileOf(w.paths, '2026-12-10'), 'utf-8') === '{ broken', first(r))
    rmSync(stateDirOf(w.paths), { recursive: true })
    // 틈은 --plan 에서 정보다(옛 REHEARSE)
    f.probe = (l) => ({ loaded: true, running: l.endsWith('persona-comment-runner') })
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('틈 아님(댓글 러너 도는 중) — --plan 은 적기만 · GO', r.verdict === 'GO' && /JOB_RUNNING/.test(r.quiet), `${r.verdict} ${r.quiet}`)
    // FROM 이 조상이 아니다 — runtime 을 옆 가지로
    f.probe = () => ({ loaded: true, running: false })
    g(w.paths.runtimeRoot, 'checkout', '-q', '-b', 'side', w.from)
    put(w.paths.runtimeRoot, 'z.txt', 'z\n'); g(w.paths.runtimeRoot, 'add', '-A'); g(w.paths.runtimeRoot, 'commit', '-q', '-m', 'side')
    g(w.paths.runtimeRoot, 'push', '-q', 'origin', 'side')
    g(w.paths.stageRoot, 'fetch', '-q', 'origin', 'side')
    const side = g(w.paths.runtimeRoot, 'rev-parse', 'HEAD')
    writeFileSync(join(w.paths.canonDir, 'runtime-pinned-sha'), `${side}\n`)
    writeFileSync(join(w.paths.canonDir, 'runtime-manifest.json'), JSON.stringify({ sha: side }))
    r = await runNight(PLAN('101,102,104'), deps(w, f))
    check('🔴 FROM 이 TARGET 의 조상 아님 → NOGO FROM_NOT_ANCESTOR', r.verdict === 'NOGO' && first(r) === 'FROM_NOT_ANCESTOR', first(r))
  }

  // ═══ apply — 날짜 가드 · 창 · 순서 ═══
  console.log('── apply(가짜 정본 도구)')
  {
    const w = makeWorld()
    const f = fake(w)
    const r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('🔴 12-16 전 apply → 거절 exit 2(APPLY_BEFORE_FIRST_USE)', r.exitCode === EXIT.USAGE && first(r) === 'APPLY_BEFORE_FIRST_USE', `${r.exitCode} ${first(r)}`)
    check('거절은 쓰기 0(상태 파일도 없음) · 정본 도구 0', !existsSync(stateDirOf(w.paths)) && f.calls.length === 0)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.now = Date.parse('2026-12-16T05:00:00Z') // 14:00 KST
    const r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('🔴 창 밖 apply → NOGO OUTSIDE_WINDOW · 정본 도구 0', r.verdict === 'NOGO' && first(r) === 'OUTSIDE_WINDOW' && f.calls.length === 0, `${first(r)} ${f.calls}`)
    check('NOGO 는 상태 nogo', readState(w.paths, '2026-12-16')?.stage === 'nogo')
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.now = Date.parse('2026-12-16T13:50:00Z') // 22:50 KST
    let r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('창 안 · 12-16 → apply 끝 DONE exit 0', r.verdict === 'DONE' && r.exitCode === EXIT.OK, `${r.verdict} ${r.firstReason}`)
    check('순서 — stage(runtime 트리) → apply(staging 트리) → 설치 계획 → 격리 · 계획(확인)',
      f.calls.join(' | ') === `runtime-deploy --stage --target=${w.target} | runtime-deploy --apply --target=${w.target} | ops-loop-install | isolation-check --require-runtime | ops-loop-install`, f.calls.join(' | '))
    check('상태 applied · TARGET 고정', readState(w.paths, '2026-12-16')?.stage === 'applied' && readState(w.paths, '2026-12-16')?.target === w.target)
    check('잠금 폴더 남지 않음', !existsSync(join(stateDirOf(w.paths), 'run.lockdir')))
    const n = f.calls.length
    r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('같은 밤 다시 → 이미 applied · 정본 도구 0', r.verdict === 'DONE' && f.calls.length === n, `${r.verdict} ${f.calls.length - n}`)
    r = await runNight(argsOf(['--verify']), deps(w, f))
    check('--verify → DONE(SHA 셋 · clean · 격리 · 계획 · job)', r.verdict === 'DONE' && r.exitCode === EXIT.OK, `${r.verdict} ${r.firstReason}`)
    const base = f.tool
    f.tool = (k, c, a) => (k === 'isolation-check' ? { rc: 1, out: '  11 pass · 1 fail\n' } : base(k, c, a))
    r = await runNight(argsOf(['--verify']), deps(w, f))
    check('🔴 --verify 격리 1 fail → FAILED exit 5', r.verdict === 'FAILED' && r.exitCode === EXIT.VERIFY_FAILED && first(r) === 'ISOLATION', `${first(r)}`)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.now = Date.parse('2026-12-16T13:50:00Z')
    const base = f.tool
    f.tool = (k, c, a) => (k === 'runtime-deploy' && a.includes('--apply') ? { rc: 4, out: '🔴 중단\n직전 상태로 되돌렸다\n' } : base(k, c, a))
    const r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('🔴 배포기 rc≠0 → exit 4 · 상태 apply-failed · 되돌림 complete 문구', r.exitCode === EXIT.DEPLOY_FAILED && readState(w.paths, '2026-12-16')?.stage === 'apply-failed' && /complete/.test(r.firstReason ?? ''), `${r.exitCode} ${r.firstReason}`)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.now = Date.parse('2026-12-16T13:50:00Z')
    f.probe = (l) => ({ loaded: true, running: l.endsWith('persona-comment-runner') })
    const r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('🔴 apply — 틈이 창 끝까지 없다 → NOGO QUIET_TIMEOUT · apply 0', r.verdict === 'NOGO' && first(r) === 'QUIET_TIMEOUT' && !f.calls.some((c) => c.includes('--apply')), `${first(r)} ${f.calls}`)
  }
  {
    const w = makeWorld()
    const f = fake(w)
    f.now = Date.parse('2026-12-16T13:50:00Z')
    const base = f.tool
    f.tool = (k, c, a) => (k === 'runtime-deploy' && a.includes('--stage') ? { rc: 3, out: 'BLOCK TARGET_UNRESOLVED 7\n' } : base(k, c, a))
    const r = await runNight(argsOf(['--prs=101,102,104']), deps(w, f))
    check('판 올림 미해소(stage BLOCK) → NOGO CONTRACT_UNRESOLVED · apply 0', r.verdict === 'NOGO' && first(r) === 'CONTRACT_UNRESOLVED' && !f.calls.some((c) => c.includes('--apply')), first(r))
  }
} finally {
  rmSync(ROOT, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — 격리 git 저장소 · 호스트 0 · DB 0 · 네트워크 0`)
if (fail > 0) process.exit(1)
