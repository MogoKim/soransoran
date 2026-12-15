/**
 * 밤 배포 도구 `deploy:night` — 🔴 **순수 판단만.** git · 네트워크 · 파일 · launchctl · DB 0 (2026-12-10 · 1판)
 *
 * 왜 이 파일이 있는가:
 *   밤 배포는 날마다 저장소 밖 묶음(`deploy-12xx/` · gates.sh G1~G30)을 통째로 복사해 FROM · 창 · 글자 표식을 손으로 고쳐 왔다.
 *   그 표식은 실제 밤에 사고를 한 번도 막지 않았고(설계 `DESIGN-DEPLOY-TOOL-1208.md` 0절), 실제 밤을 멈춘 것은 환경(틈 · 낡은 manifest ·
 *   설치 계획 「실행 중」)이었다. 그래서 막는 것을 셋으로 줄인다 — 🟣 Fable 12-08 판정 6:
 *     ① TARGET = origin/main 끝이고 **그 정확한 트리가 CI green**(push 회차 · 또는 트리가 같은 PR 머리)
 *     ② 그날 선언한 PR 이 FROM..TARGET 에 **모두** 들어 있다(merge 커밋 문구 · squash `(#N)` · API 셋 중 하나)
 *     ③ 계산한 변경 갈래(판 올림 · 예약 원문 · migration · 말투 자산)가 그날 선언과 **같다**
 *   그리고 환경 불변 확인(옛 묶음의 확인을 하나씩 옮긴 것 — 각 확인의 `oldRef` 가 옛 묶음 file:line 이다).
 *
 * 🔴 배포 · 되돌림 · 설치는 여기서 하지 않는다 — `runtime-deploy` · `ops:loop-install` · `runtime-isolation-check` 가 정본이다.
 *    이 파일은 「해도 되는가」만 판정한다. 명령을 붙이는 자리는 `scripts/lib/night-deploy-run.mts` 다.
 * 🔴 import 는 `cycle-schedule`(import 0 인 시간표) 하나다 — 러너처럼 tsconfig 없이 tsx 로 돌아야 한다(server-only 0).
 */
import { SUPPLY_CYCLE_MINUTES } from './cycle-schedule'

/**
 * 🔴 **첫 실사용 날(KST 밤 날짜)** — 이 날 전에는 `--plan` · `--verify` 만 받는다. apply 는 거절한다.
 *    근거: 🟣 Fable 12-08 판정 6-(b) 「첫 실사용 12-16 · 12-10~12-15 매 밤 `--plan` 으로 나란히」 — D50 7일 연속 창(12-09~12-15)을
 *    도구 실험에 걸지 않는다. 🔴 코드 상수다 — 상태 파일 · 환경 변수로 풀 수 없다(바꾸려면 PR 하나).
 */
export const FIRST_APPLY_NIGHT_KST = '2026-12-16'

/** 변경 갈래 — 설계 3-3 단계 5 */
export const BRANCHES = ['contract', 'plist', 'migration', 'assets'] as const
export type Branch = (typeof BRANCHES)[number]
export const BRANCH_LABEL: Readonly<Record<Branch, string>> = {
  contract: '품질 계약 판 올림(지문 version FROM≠TARGET)',
  plist: '예약 원문(TARGET 으로 render 한 plist ≠ 설치본)',
  migration: 'prisma 변경(migration)',
  assets: '말투 자산 식별자(FROM 트리 ≠ TARGET 트리)',
}

/** 종료 코드 — 옛 묶음 README 「멈춤 조건」과 같은 뜻 */
export const EXIT = { OK: 0, USAGE: 2, NOGO: 3, DEPLOY_FAILED: 4, VERIFY_FAILED: 5 } as const

export type NightMode = 'plan' | 'verify' | 'apply'
export type NightArgs = {
  mode: NightMode
  prs: number[]
  /** 선언 갈래 — `--expect` 가 없으면 「갈래 없음」 선언(빈 배열) */
  expect: Branch[]
  /** `--verify` 에서만 — 없으면 상태 파일의 TARGET */
  target: string | null
}

/** 인자 — 🔴 모르는 인자 · 빈 PR 목록 · 모르는 갈래는 거절한다(조용히 넘기지 않는다) */
export function parseNightArgs(argv: readonly string[]): { ok: true; args: NightArgs } | { ok: false; reason: string } {
  const plan = argv.includes('--plan')
  const verify = argv.includes('--verify')
  if (plan && verify) return { ok: false, reason: '--plan 과 --verify 를 함께 쓰지 않는다' }
  const known = /^(--plan|--verify|--prs=.*|--expect=.*|--target=.*)$/
  const unknown = argv.filter((a) => !known.test(a))
  if (unknown.length > 0) return { ok: false, reason: `모르는 인자 — ${unknown.join(' ')}` }
  const mode: NightMode = plan ? 'plan' : verify ? 'verify' : 'apply'
  const prsRaw = argv.find((a) => a.startsWith('--prs='))?.slice('--prs='.length) ?? null
  const prs: number[] = []
  if (prsRaw !== null) {
    for (const p of prsRaw.split(',').map((x) => x.trim()).filter((x) => x !== '')) {
      if (!/^[1-9][0-9]*$/.test(p)) return { ok: false, reason: `--prs 는 PR 번호 목록이다 — 「${p}」` }
      prs.push(Number(p))
    }
  }
  if (mode !== 'verify' && prs.length === 0) return { ok: false, reason: '--prs=<그날 실을 PR 번호,…> 가 필요하다' }
  const expectRaw = argv.find((a) => a.startsWith('--expect='))?.slice('--expect='.length) ?? ''
  const expect: Branch[] = []
  for (const e of expectRaw.split(',').map((x) => x.trim()).filter((x) => x !== '')) {
    if (!(BRANCHES as readonly string[]).includes(e)) return { ok: false, reason: `--expect 는 ${BRANCHES.join(',')} 중에서 — 「${e}」` }
    if (!expect.includes(e as Branch)) expect.push(e as Branch)
  }
  const target = argv.find((a) => a.startsWith('--target='))?.slice('--target='.length).trim() ?? null
  if (target !== null && mode !== 'verify') return { ok: false, reason: '--target 은 --verify 에서만 받는다 — 배포 대상은 origin/main 끝이다' }
  if (target !== null && !/^[0-9a-f]{40}$/.test(target)) return { ok: false, reason: '--target 은 40자리 전체 SHA 여야 한다' }
  return { ok: true, args: { mode, prs, expect, target } }
}

// ─────────────────────────────────────────────────────────
// 시각 — KST
// ─────────────────────────────────────────────────────────
const KST_OFFSET_MS = 9 * 3600_000
export function kstOf(nowMs: number): { date: string; minute: number; secondOfDay: number; hm: string } {
  const d = new Date(nowMs + KST_OFFSET_MS)
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes()
  return {
    date: d.toISOString().slice(0, 10),
    minute,
    secondOfDay: minute * 60 + d.getUTCSeconds(),
    hm: `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`,
  }
}
/** 🔴 「그날 밤」의 날짜 — 06:00 전은 전날 밤이다(자정 뒤 `--verify` 가 같은 상태 파일을 읽는다) */
export function nightDateOf(nowMs: number): string {
  return kstOf(nowMs - 6 * 3600_000).date
}

/** 🔴 apply 날짜 가드 — `--plan` · `--verify` 는 이 가드를 지나지 않는다 */
export function judgeApplyNight(nightDate: string): { ok: true } | { ok: false; code: 'APPLY_BEFORE_FIRST_USE'; reason: string } {
  if (nightDate < FIRST_APPLY_NIGHT_KST) {
    return {
      ok: false, code: 'APPLY_BEFORE_FIRST_USE',
      reason: `첫 실사용은 ${FIRST_APPLY_NIGHT_KST} 밤이다(🟣 판정 6-b) — 오늘(${nightDate})은 --plan · --verify 만. 배포는 옛 묶음이 한다`,
    }
  }
  return { ok: true }
}

// ─────────────────────────────────────────────────────────
// 배포 창 — 🔴 값은 시간표(`cycle-schedule`)에서 계산한다. 날마다 손으로 고치지 않는다
// ─────────────────────────────────────────────────────────
/** 마지막 공급 회차 시작 뒤 이만큼 — 옛 common.sh:33 「22:44 = 공급 22:35 회차 2~3분 + 여유」 */
export const WINDOW_AFTER_LAST_SUPPLY_MINUTES = 9
/** 🔴 시작 마감 — CURRENT-MILESTONE §3.1 「배포 창은 … ~ 23:50」 · 「01:00 뒤 배포 · 설치 0」(이 시각 뒤에는 새 쓰기 단계를 시작하지 않는다) */
export const WINDOW_END_MINUTE = 23 * 60 + 50
export function deployWindow(): { start: number; end: number } {
  return { start: Math.max(...SUPPLY_CYCLE_MINUTES) + WINDOW_AFTER_LAST_SUPPLY_MINUTES, end: WINDOW_END_MINUTE }
}
export const minuteLabel = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export function inWindow(kstMinute: number): boolean {
  const w = deployWindow()
  return kstMinute >= w.start && kstMinute < w.end
}

// ─────────────────────────────────────────────────────────
// 확인 한 줄
// ─────────────────────────────────────────────────────────
export type Check = {
  id: string
  name: string
  ok: boolean
  /** 실패 코드(ok 면 'OK') */
  code: string
  detail: string
  /** false 면 판정에 넣지 않는다(정보) — `--plan` 의 창 · 틈이 그렇다(옛 REHEARSE 와 같다) */
  blocking: boolean
  /** 옛 묶음의 같은 확인(file:line) — 새 규칙이면 「새 규칙」 */
  oldRef: string
}
export const pass = (id: string, name: string, detail: string, oldRef: string, blocking = true): Check =>
  ({ id, name, ok: true, code: 'OK', detail, blocking, oldRef })
export const fail = (id: string, name: string, code: string, detail: string, oldRef: string, blocking = true): Check =>
  ({ id, name, ok: false, code, detail, blocking, oldRef })

/** 🔴 판정 — 막는 확인 중 첫 실패가 첫 사유다. 막는 확인이 0개면 GO 가 아니다(빈 판정은 판정이 아니다) */
export function verdictOf(checks: readonly Check[]): { go: boolean; first: Check | null } {
  const blocking = checks.filter((c) => c.blocking)
  const first = blocking.find((c) => !c.ok) ?? null
  return { go: blocking.length > 0 && first === null, first }
}

// ─────────────────────────────────────────────────────────
// ② 선언 PR — 🔴 막는 규칙(판정 6-c). 더 들어온 PR 은 목록에만
// ─────────────────────────────────────────────────────────
export type MainCommit = { sha: string; parents: number; subject: string }
/**
 * FROM..TARGET 첫 부모 줄의 커밋 하나가 어느 PR 인가.
 *   merge 합침: `Merge pull request #N from …`(부모 2) · squash 합침: 제목 끝 `(#N)`(부모 1)
 *   🔴 판정 6-c 「merge 문구만 읽으면 squash 를 놓친다」 — 두 꼴을 다 읽고, 못 읽은 것은 API 로 잇는다(호출부)
 */
export function prNumberOf(c: MainCommit): number | null {
  if (c.parents >= 2) {
    const m = /^Merge pull request #([0-9]+) from /.exec(c.subject)
    return m === null ? null : Number(m[1])
  }
  const s = /\(#([0-9]+)\)\s*$/.exec(c.subject)
  return s === null ? null : Number(s[1])
}
export function judgePrs(input: {
  declared: readonly number[]
  commits: readonly MainCommit[]
  /** 커밋 문구로 못 찾은 선언 PR 중 API 가 「FROM..TARGET 안에 합쳐졌다」고 확인한 것 */
  viaApi: readonly number[]
}): { check: Check; found: number[]; missing: number[]; extra: number[] } {
  const found = [...new Set(input.commits.map(prNumberOf).filter((n): n is number => n !== null))].sort((a, b) => a - b)
  const inRange = new Set([...found, ...input.viaApi])
  const missing = input.declared.filter((n) => !inRange.has(n))
  const extra = found.filter((n) => !input.declared.includes(n))
  const name = '선언 PR 이 FROM..TARGET 에 모두 있다'
  const check = missing.length > 0
    ? fail('R2', name, 'PR_NOT_IN_TARGET', `빠진 선언 PR #${missing.join(' #')} — 안 합쳤거나 TARGET 이 다른 끝이다`, '새 규칙(G6~G30 의 「합친 것이 맞나」 대신 · 판정 6-c)')
    : pass('R2', name, `선언 #${input.declared.join(' #')} 모두 있음${input.viaApi.length > 0 ? `(API 로 확인 #${input.viaApi.join(' #')})` : ''}${extra.length > 0 ? ` · 더 들어온 PR #${extra.join(' #')}(목록만)` : ''}`, '새 규칙(G6~G30 대신 · 판정 6-c)')
  return { check, found, missing, extra }
}

// ─────────────────────────────────────────────────────────
// ① CI — 🔴 「push 회차」가 아니라 「TARGET 의 정확한 트리가 green」(판정 6-a)
// ─────────────────────────────────────────────────────────
export type CiRun = { id: number; headSha: string; event: string; status: string; conclusion: string | null; createdAt: string }
export type CiState = 'green' | 'pending' | 'failed' | 'none'
/**
 * 한 SHA 의 visibility-guard 회차들 → 상태. 🔴 가장 최근의 **취소 아닌** 회차가 판정한다
 *   (concurrency 가 앞 회차를 취소한다 — 「취소됨」은 green 이 아니다 · 그 뒤 다시 돈 회차가 실패면 실패다)
 */
export function ciStateOf(runs: readonly CiRun[]): { state: CiState; run: CiRun | null } {
  const live = runs.filter((r) => r.conclusion !== 'cancelled')
    .sort((a, b) => (a.createdAt === b.createdAt ? b.id - a.id : a.createdAt < b.createdAt ? 1 : -1))
  const top = live[0] ?? null
  if (top === null) return { state: 'none', run: null }
  if (top.status !== 'completed') return { state: 'pending', run: top }
  return { state: top.conclusion === 'success' ? 'green' : 'failed', run: top }
}
export type CiAlt = {
  /** PR 머리 H(merge 합침이면 TARGET 의 둘째 부모 · squash 면 API 의 head) */
  headSha: string
  /** tree(H) === tree(TARGET) */
  sameTree: boolean
  /** TARGET 의 첫 부모가 H 의 조상인가(H 가 합치기 직전 main 을 품었나) */
  holdsFirstParent: boolean
  /** H 의 회차들 — null 이면 API 실패 */
  runs: readonly CiRun[] | null
}
export function judgeCi(input: { target: string; targetRuns: readonly CiRun[] | null; alt: CiAlt | null }): { check: Check; path: '가' | '나' | null; state: CiState | 'api-fail' } {
  const name = 'TARGET 의 정확한 트리가 CI green'
  const ref = '새 규칙(판정 6-a · 옛 묶음은 CI 를 보지 않았다)'
  if (input.targetRuns === null) {
    return { check: fail('R1', name, 'CI_API_FAIL', 'GitHub API 를 읽지 못했다 — fail-closed(모르면 배포하지 않는다)', ref), path: null, state: 'api-fail' }
  }
  const t = ciStateOf(input.targetRuns)
  if (t.state === 'green') {
    return { check: pass('R1', name, `(가) TARGET ${input.target.slice(0, 12)} 회차 ${t.run!.id}(${t.run!.event}) success`, ref), path: '가', state: 'green' }
  }
  // (나) 트리가 같은 PR 머리의 green — 되돌림 브랜치를 그날 main 끝 위에 만들면 35분 기다림 없이 간다(설계 3-4)
  const a = input.alt
  if (a !== null && a.sameTree && a.holdsFirstParent && a.runs !== null) {
    const h = ciStateOf(a.runs)
    if (h.state === 'green') {
      return { check: pass('R1', name, `(나) PR 머리 ${a.headSha.slice(0, 12)} 회차 ${h.run!.id} success · tree 같음 · 첫 부모 품음`, ref), path: '나', state: 'green' }
    }
  }
  const altNote = a === null ? '(나) 후보 없음'
    : !a.sameTree ? `(나) ${a.headSha.slice(0, 12)} tree 다름`
      : !a.holdsFirstParent ? `(나) ${a.headSha.slice(0, 12)} 첫 부모를 품지 않음`
        : a.runs === null ? '(나) API 실패' : `(나) ${a.headSha.slice(0, 12)} ${ciStateOf(a.runs).state}`
  const code = t.state === 'pending' ? 'CI_PENDING' : t.state === 'failed' ? 'CI_FAILED' : 'CI_NONE'
  const what = t.state === 'pending' ? `진행 중(회차 ${t.run!.id})` : t.state === 'failed' ? `실패(회차 ${t.run!.id} ${t.run!.conclusion})` : '회차 없음(또는 취소만)'
  return { check: fail('R1', name, code, `(가) TARGET ${input.target.slice(0, 12)} ${what} · ${altNote}`, ref), path: null, state: t.state }
}

// ─────────────────────────────────────────────────────────
// ③ 변경 갈래 — 🔴 막는 규칙. 계산 = 선언이어야 한다(null = 못 쟀다 → fail-closed)
// ─────────────────────────────────────────────────────────
export type BranchMeasure = { changed: boolean | null; detail: string }
/** `only` — 잴 수 있는 갈래만 본다(apply 의 stage 전에는 git 으로 재는 contract · migration 만) */
export function judgeBranches(computed: Readonly<Record<Branch, BranchMeasure>>, expect: readonly Branch[], only: readonly Branch[] = BRANCHES): { check: Check; computed: Branch[] } {
  const name = only.length === BRANCHES.length ? '계산한 변경 갈래 = 그날 선언(--expect)' : `계산한 변경 갈래 = 그날 선언(--expect · ${only.join(' · ')} 만)`
  const ref = 'G1(gates.sh:95-109) · G2/G2b(gates.sh:111-131) · G3(gates.sh:133-135) · 자산(run-deploy.sh:50-66) 를 일반화'
  const unmeasured = only.filter((b) => computed[b].changed === null)
  const on = only.filter((b) => computed[b].changed === true)
  if (unmeasured.length > 0) {
    return { check: fail('R3', name, 'BRANCH_UNMEASURED', `못 잰 갈래 ${unmeasured.map((b) => `${b}(${computed[b].detail})`).join(' · ')} — fail-closed`, ref), computed: on }
  }
  const missingDecl = on.filter((b) => !expect.includes(b))
  const extraDecl = expect.filter((b) => only.includes(b) && !on.includes(b))
  if (missingDecl.length > 0 || extraDecl.length > 0) {
    const parts = [
      ...missingDecl.map((b) => `선언 없이 바뀜 ${b}(${computed[b].detail})`),
      ...extraDecl.map((b) => `선언했는데 안 바뀜 ${b}`),
    ]
    return { check: fail('R3', name, 'BRANCH_MISMATCH', `계산 {${on.join(',') || '없음'}} ≠ 선언 {${expect.join(',') || '없음'}} — ${parts.join(' · ')}`, ref), computed: on }
  }
  return { check: pass('R3', name, `{${on.join(',') || '없음'}} 일치`, ref), computed: on }
}

// ─────────────────────────────────────────────────────────
// 틈 — 쓰기 job 전부 쉼 · 다음 달력 회차(job 종류별) · 첫 댓글 대기 0 (옛 common.sh:190-217)
// ─────────────────────────────────────────────────────────
/**
 * 🔴 **틈은 job 종류로 가른다** (2026-12-14 밤 NOGO 고침).
 *    옛 판은 모든 달력 job 의 다음 회차 ≥ 360s 였다(30분 · 10분 발행 시절). 12-12 설치로 발행이 5분(288)이 된 뒤
 *    그 순간은 하루 어디에도 없다 — 12-14 밤 배포 래퍼가 22:46~23:50 내내 기다리다 NOGO 했다(쓰기 0).
 *    배포기는 apply 직전 「도는 회차 0」을 다시 재고 job 을 전부 내린 뒤 교체한다(`runtime-deploy.ts` pre-unload-recheck) —
 *    교체 중 끼어들기는 없다. 틈이 지킬 것은 「내려가 있는 동안 지나간 회차」뿐이다.
 *    · 시각 job(수집 · 공급 · 결정) — 놓치면 그 바퀴 · 그날 결정이 빈다 → 다음 회차 ≥ `QUIET_MIN_GAP_SEC`
 *    · 따라잡는 job(`CATCHUP_TICK_LABELS`) — 놓친 회차를 다음 회차가 메운다(발행 catch-up · 감사 멱등 · 첫 댓글은 대기 0 이 따로 지킨다)
 *      → 다음 회차가 배포기가 job 을 내리기까지보다 넉넉히 뒤면 된다 → `QUIET_CATCHUP_GAP_SEC`
 */
/** 시각 job 의 다음 회차까지 — 12-12 apply 실측 3분 22초 + 여유 (옛 run-deploy.sh:70 `wait_quiet DEPLOY_LABELS 360`) */
export const QUIET_MIN_GAP_SEC = 360
/** 따라잡는 job 의 다음 회차까지 — 배포기 시작 → job 내림(12-14 stage 실측 50초)의 3배 · 90초 방금-지남 아래 5분 주기 최대 210s */
export const QUIET_CATCHUP_GAP_SEC = 150
/** 🔴 따라잡는 job(접두사 뺀 label) — 템플릿 상수와 같은지 `night-deploy-check` 가 본다 */
export const CATCHUP_TICK_LABELS: readonly string[] = ['original-post-runner', 'auto-ready-audit', 'persona-comment-runner']
/** 정각 직후 이 초 안의 회차는 「방금 떴거나 뜨는 중」 — 옛 common.sh:47 (11-28 23:20:03 경계 사고) */
export const JUST_FIRED_SEC = 90
export type Slot = { label: string; hour: number; minute: number }
/** 다음 달력 회차까지 남은 초 — 방금 지난 회차(JUST_FIRED_SEC 안)는 0 초로 센다. 회차가 0 개면 null(fail-closed) */
export function nextTickGap(slots: readonly Slot[], nowSecOfDay: number): { gapSec: number; who: string } | null {
  if (slots.length === 0) return null
  let best = Number.POSITIVE_INFINITY
  let who = ''
  for (const s of slots) {
    let d = (s.hour * 60 + s.minute) * 60 - nowSecOfDay
    if (d <= 0 && d > -JUST_FIRED_SEC) { if (best > 0) { best = 0; who = `${s.label} ${minuteLabel(s.hour * 60 + s.minute)} 방금 지남` } continue }
    if (d < 0) d += 86400
    if (d < best) { best = d; who = `${s.label} ${minuteLabel(s.hour * 60 + s.minute)}` }
  }
  return { gapSec: best, who }
}
export type QuietInput = {
  /** 돌고 있는 job · null = launchctl 판독 실패 */
  running: readonly string[] | null
  /** 빠진(unloaded) job */
  missing: readonly string[]
  /** 시각 job 의 다음 회차 · null = 예약표를 못 읽음(fail-closed) */
  gap: { gapSec: number; who: string } | null
  /** 따라잡는 job 의 다음 회차 · null = 설치된 따라잡는 job 이 없다(지킬 회차 없음) */
  catchUpGap: { gapSec: number; who: string } | null
  /** 첫 댓글 대기(판정 창 안 · 댓글 0 Persona 글 수) · null = 못 읽음 */
  pendingFirstComments: number | null
}
export function judgeQuiet(q: QuietInput, blocking: boolean): Check {
  const name = `쓰기 틈(job 쉼 · 시각 job ${QUIET_MIN_GAP_SEC / 60}분 · 따라잡는 job ${QUIET_CATCHUP_GAP_SEC}초 · 첫 댓글 대기 0)`
  const ref = 'common.sh:190-217 wait_quiet · run-deploy.sh:70-71'
  if (q.running === null) return fail('E12', name, 'QUIET_UNREADABLE', 'launchctl 판독 실패 — fail-closed', ref, blocking)
  if (q.missing.length > 0) return fail('E12', name, 'JOB_MISSING', `빠진 job ${q.missing.join(' · ')}`, ref, blocking)
  if (q.running.length > 0) return fail('E12', name, 'JOB_RUNNING', `도는 job ${q.running.join(' · ')}`, ref, blocking)
  if (q.gap === null) return fail('E12', name, 'TICK_UNREADABLE', '설치본 예약표를 읽지 못했다 — fail-closed', ref, blocking)
  if (q.gap.gapSec < QUIET_MIN_GAP_SEC) return fail('E12', name, 'NEXT_TICK_CLOSE', `시각 job ${q.gap.who} 까지 ${q.gap.gapSec}s < ${QUIET_MIN_GAP_SEC}s`, ref, blocking)
  if (q.catchUpGap !== null && q.catchUpGap.gapSec < QUIET_CATCHUP_GAP_SEC) {
    return fail('E12', name, 'NEXT_TICK_CLOSE', `따라잡는 job ${q.catchUpGap.who} 까지 ${q.catchUpGap.gapSec}s < ${QUIET_CATCHUP_GAP_SEC}s`, ref, blocking)
  }
  if (q.pendingFirstComments === null) return fail('E12', name, 'PENDING_UNREADABLE', '첫 댓글 대기를 읽지 못했다 — fail-closed', ref, blocking)
  if (q.pendingFirstComments > 0) return fail('E12', name, 'FIRST_COMMENT_PENDING', `첫 댓글 대기 ${q.pendingFirstComments}`, ref, blocking)
  const catchUp = q.catchUpGap === null ? '따라잡는 job 없음' : `따라잡는 job ${q.catchUpGap.who} 까지 ${q.catchUpGap.gapSec}s`
  return pass('E12', name, `시각 job ${q.gap.who} 까지 ${q.gap.gapSec}s · ${catchUp} · 첫 댓글 대기 0`, ref, blocking)
}

// ─────────────────────────────────────────────────────────
// 출력 — JSON 한 줄 + 사람 줄 (설계 6-2 비교 표의 칸 그대로)
// ─────────────────────────────────────────────────────────
export type NightReport = {
  tool: 'deploy:night'
  mode: NightMode
  at: string
  nightDate: string
  from: string | null
  target: string | null
  verdict: 'GO' | 'NOGO' | 'DONE' | 'FAILED'
  firstReason: string | null
  exitCode: number
  branches: { computed: Branch[]; declared: Branch[] }
  prs: { declared: number[]; found: number[]; missing: number[]; extra: number[] }
  ci: { path: '가' | '나' | null; state: string }
  quiet: string
  checks: Check[]
  writes: { watched: number; changed: string[]; stateFile: string | null }
  steps: string[]
}
export function humanLines(r: NightReport): string[] {
  const s = (x: string | null): string => (x === null ? '?' : x.slice(0, 12))
  const lines = [
    `══ deploy:night ${r.mode === 'plan' ? '--plan (쓰기 0 · 창 무시)' : r.mode === 'verify' ? '--verify (읽기만)' : '🔴 apply'} · 밤 ${r.nightDate} · ${r.at}`,
    `  FROM ${s(r.from)} → TARGET ${s(r.target)}`,
    `  판정 ${r.verdict}${r.firstReason === null ? '' : ` — 첫 사유 ${r.firstReason}`} · exit ${r.exitCode}`,
    `  갈래 계산 {${r.branches.computed.join(',') || '없음'}} · 선언 {${r.branches.declared.join(',') || '없음'}}`,
    `  PR 선언 #${r.prs.declared.join(' #') || '-'} · 빠짐 ${r.prs.missing.length === 0 ? '0' : `#${r.prs.missing.join(' #')}`} · 더 들어옴 ${r.prs.extra.length === 0 ? '0' : `#${r.prs.extra.join(' #')}`}`,
    `  CI ${r.ci.state}${r.ci.path === null ? '' : ` · 길 (${r.ci.path})`}`,
    `  틈(같은 시각) ${r.quiet}`,
    '  ── 확인',
    ...r.checks.map((c) => `   ${c.ok ? '✅' : c.blocking ? '🔴' : '🟡'} ${c.id} ${c.name} — ${c.ok ? c.detail : `${c.code} · ${c.detail}`}   [옛: ${c.oldRef}]`),
  ]
  if (r.steps.length > 0) lines.push('  ── 단계', ...r.steps.map((x) => `   ${x}`))
  lines.push(`  쓴 것: 감시 ${r.writes.watched}곳 중 바뀐 것 ${r.writes.changed.length === 0 ? '0' : r.writes.changed.join(' · ')} · 상태 파일 ${r.writes.stateFile ?? '없음'}`)
  return lines
}
