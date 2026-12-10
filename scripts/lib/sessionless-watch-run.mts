/**
 * **세션 없이 도는 확인 — IO** (파일 · git · DB 읽기 · Slack). 판정은 `src/lib/sessionless-watch.ts`(순수)가 한다.
 *
 * 부르는 곳: `scripts/runner-recover.mts` 회차 끝(30분 · 상시 호스트 launchd). 새 launchd job 0 · plist 변경 0.
 *
 * 🔴 **본 동작과 섞지 않는다** — 이 단계가 throw · 실패해도 runner-recover 의 복구 판정 · kickstart · 종료 코드는 그대로다.
 *    부르는 쪽은 결과 줄만 찍는다(launchctl 호출 0).
 * 🔴 dry-run(기본)은 쓰기 0 · 전송 0 — 표식 파일도 만들지 않는다. `--apply` 일 때만 `watch-since` · `alerted-*` 를 쓴다.
 * 🔴 `alerted-*` 표식은 **전송이 성공한 뒤에만** 쓴다 — 전송이 실패하면 다음 회차가 다시 보낸다.
 * 🔴 git 은 W2 창(01:15~07:00) 안에서만 · 배포 잠금이 없을 때만 부른다. `git fetch origin main` 은 runtime 저장소의
 *    원격 추적 ref 만 바꾼다(배포기도 같은 ref 를 fetch 한다) — 작업 트리 · HEAD 는 건드리지 않는다. 실패 · 시간 초과면 모름이다.
 * 🔴 DB 는 W3 창(09:00~23:00) 안에서만 읽는다(findFirst 2번 · 쓰기 0).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  inWindow, judgeSessionlessWatch, type WatchAlert, type WatchFacts,
} from '../../src/lib/sessionless-watch'
import { buildMessage, send } from './slack-notify.mjs'
import { deployLockPresent } from './ops-shadow-io.mjs'
import { fillDbConnection } from './ops-signals.mjs'

export const SESSION_BEAT_DIR = join(homedir(), 'Library', 'Application Support', 'soransoran', 'session-beat')
const WATCH_SINCE_FILE = 'watch-since'
const GIT_PATH = '/usr/bin/git'
const GIT_FETCH_TIMEOUT_MS = 15_000
const GIT_READ_TIMEOUT_MS = 5_000

export type WatchRunResult = { lines: string[] }

function listFiles(dir: string): Set<string> {
  if (!existsSync(dir)) return new Set()
  try { return new Set(readdirSync(dir)) } catch { return new Set() }
}

function writeFileAtomic(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const p = join(dir, name)
  const tmp = `${p}.tmp-${process.pid}`
  writeFileSync(tmp, body, { mode: 0o600 })
  renameSync(tmp, p)
}

function readWatchSince(dir: string): number | null {
  const p = join(dir, WATCH_SINCE_FILE)
  if (!existsSync(p)) return null
  try {
    const ms = Date.parse(readFileSync(p, 'utf-8').trim())
    return Number.isFinite(ms) ? ms : null
  } catch { return null }
}

const git = (cwd: string, args: string[], timeout: number): string =>
  execFileSync(GIT_PATH, ['-C', cwd, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout }).trim()

/** W2 재료 — 못 읽으면 null(모름) */
function readDeployFacts(cwd: string): WatchFacts['deploy'] {
  try {
    git(cwd, ['fetch', '--quiet', '--no-tags', 'origin', 'main'], GIT_FETCH_TIMEOUT_MS)
    const runtimeHead = git(cwd, ['rev-parse', 'HEAD'], GIT_READ_TIMEOUT_MS)
    const mainHead = git(cwd, ['rev-parse', 'refs/remotes/origin/main'], GIT_READ_TIMEOUT_MS)
    const ct = Number(git(cwd, ['log', '-1', '--format=%ct', mainHead], GIT_READ_TIMEOUT_MS))
    if (!/^[0-9a-f]{40}$/.test(runtimeHead) || !/^[0-9a-f]{40}$/.test(mainHead) || !Number.isFinite(ct) || ct <= 0) return null
    return { runtimeHead, mainHead, mainCommittedAtMs: ct * 1000 }
  } catch { return null }
}

/** W3 재료 — 마지막 Persona 글 공개 시각(`publishAt ?? createdAt` · 공개된 것만). 못 읽으면 null(모름) */
async function readLastPersonaPostAt(now: Date): Promise<number | null> {
  if (!fillDbConnection()) return null
  const { PrismaClient } = await import('@prisma/client')
  const prisma = new PrismaClient()
  try {
    const base = { personaId: { not: null }, status: 'PUBLISHED' as const }
    const [scheduled, immediate] = await Promise.all([
      prisma.post.findFirst({ where: { ...base, publishAt: { lte: now } }, orderBy: { publishAt: 'desc' }, select: { publishAt: true } }),
      prisma.post.findFirst({ where: { ...base, publishAt: null }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ])
    const times = [scheduled?.publishAt?.getTime(), immediate?.createdAt.getTime()].filter((t): t is number => typeof t === 'number')
    return times.length === 0 ? null : Math.max(...times)
  } catch { return null } finally {
    await prisma.$disconnect().catch(() => undefined)
  }
}

export async function runSessionlessWatch(opts: {
  apply: boolean
  now: Date
  cwd?: string
  dir?: string
  /** 시험용 — 실제 git · DB · Slack 대신 */
  io?: {
    readDeploy?: (cwd: string) => WatchFacts['deploy']
    readLastPost?: (now: Date) => Promise<number | null>
    sendAlert?: (a: WatchAlert, dryRun: boolean) => Promise<{ sent: boolean; reason: string }>
    deployLocked?: () => boolean
  }
}): Promise<WatchRunResult> {
  const { apply, now } = opts
  const dir = opts.dir ?? SESSION_BEAT_DIR
  const cwd = opts.cwd ?? process.cwd()
  const nowMs = now.getTime()
  const lines: string[] = []

  let watchSinceMs = readWatchSince(dir)
  if (watchSinceMs === null && apply) {
    writeFileAtomic(dir, WATCH_SINCE_FILE, `${now.toISOString()}\n`)
    watchSinceMs = nowMs
    lines.push('   · 세션 없이 도는 확인 — 설치 표식을 남겼다(이번 회차 · 이전 창은 보지 않는다)')
  }

  const locked = (opts.io?.deployLocked ?? deployLockPresent)()
  const deploy = inWindow('W2_DEPLOY', nowMs) && !locked ? (opts.io?.readDeploy ?? readDeployFacts)(cwd) : null
  if (inWindow('W2_DEPLOY', nowMs) && locked) lines.push('   · W2 배포 잠금 중 — git 을 읽지 않는다')
  const lastPersonaPostAtMs = inWindow('W3_PUBLISH', nowMs) ? await (opts.io?.readLastPost ?? readLastPersonaPostAt)(now) : null

  const v = judgeSessionlessWatch({ nowMs, watchSinceMs, files: listFiles(dir), deploy, lastPersonaPostAtMs })
  for (const n of v.notes) lines.push(`   · ${n}`)

  const sendAlert = opts.io?.sendAlert ?? (async (a: WatchAlert, dryRun: boolean) => {
    const r = await send(buildMessage({ severity: 'BLOCKED', title: a.title, reason: a.reason, next: a.next, logPath: undefined, now: nowMs }), { dryRun, timeoutMs: 5000 })
    return { sent: r.sent, reason: r.reason }
  })
  for (const a of v.alerts) {
    const r = await sendAlert(a, !apply)
    if (r.sent && apply) writeFileAtomic(dir, a.marker, `${now.toISOString()}\n`)
    lines.push(`   ${r.sent ? '🔔' : apply ? '🔴' : '·'} ${a.code} ${a.title} — ${apply ? (r.sent ? '보냈다' : `전송 실패(${r.reason}) · 다음 회차가 다시 보낸다`) : 'dry-run · 전송 0'}`)
  }
  return { lines }
}
