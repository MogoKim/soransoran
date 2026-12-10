#!/usr/bin/env tsx
/**
 * 🔴 첫 댓글 몫 **변이 시험** (2026-12-08 · W6) — 막는 줄 하나를 깨면 `first-comment-reserve-check` 가 반드시 FAIL 해야 한다
 *
 *   npm run check:first-comment-reserve-mutation
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    검사에 `RESERVE_MODULE` 로 주입한다(`persona-comment-followup-mutation` 과 같은 방식).
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다. 변이 자리가 정확히 1곳이 아니면 FAIL 이다 — 지점 0곳은 죽은 방어다.
 * 회차 판정(`judgeFollowupTick`)의 하루 잔량 변이는 `persona-comment-followup-mutation` 에 있다.
 * 트랜잭션 배선(몫 대신 500 을 넘김)은 격리 DB 검사(`persona:followup-db-check`)가 잡는다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '../src/lib')
const source = readFileSync(join(libDir, 'persona-comment-bootstrap-budget.ts'), 'utf-8')
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

type Mutation = { name: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  { name: '🔴 떼어 두기 끔(추가 상한 = 500)',
    from: 'return r === null ? null : Math.max(0, BOOTSTRAP_DAILY_MAX - r.reserve)', to: 'return r === null ? null : BOOTSTRAP_DAILY_MAX' },
  { name: '🔴 첫 댓글도 떼어 둔 몫을 못 씀(첫 댓글 레인에 추가 상한 적용)',
    from: 'if (!f.followupLane) return f.bootstrapCap', to: 'if (!f.followupLane) return Math.min(f.bootstrapCap, f.followupDailyCap ?? 0)' },
  { name: '🔴 첫 댓글도 떼어 둔 몫을 못 씀(첫 댓글 예산에서 몫만큼 뺌)',
    from: 'const dayLeft = Math.max(0, BOOTSTRAP_DAILY_MAX - used)', to: 'const dayLeft = Math.max(0, BOOTSTRAP_DAILY_MAX - 50 - used)' },
  { name: '🔴 합이 상한 넘음(추가 댓글이 하루 천장을 안 봄)',
    from: 'return Math.min(f.followupDailyCap, f.publishedToday + f.followupProfileRemaining)', to: 'return f.publishedToday + f.followupProfileRemaining' },
  { name: '🔴 합이 상한 넘음(몫을 더함)',
    from: 'return r === null ? null : Math.max(0, BOOTSTRAP_DAILY_MAX - r.reserve)', to: 'return r === null ? null : BOOTSTRAP_DAILY_MAX + r.reserve' },
  { name: '🔴 남은 공개 예정 글 수 0 고정',
    from: 'const scheduledLeft = Math.max(0, target - managed.personaPostsToday)', to: 'const scheduledLeft = 0' },
  { name: '🔴 기다리는 글 0 고정',
    from: '    if (count === 0 && (at === null || clock.nowMs - at <= clock.awaitingWindowMs)) awaiting += 1\n', to: '' },
  { name: '🔴 읽는 중(9분 지연 안) 글을 몫에서 뺌 — 옛 구멍',
    from: 'clock.nowMs - at <= clock.awaitingWindowMs', to: 'clock.nowMs - at >= 9 * 60_000 && clock.nowMs - at <= clock.awaitingWindowMs' },
  { name: '🔴 단계 모름을 몫 0 으로 엶',
    from: 'if (!isRuntimeStage(runtimeStage)) return null', to: "if (!isRuntimeStage(runtimeStage)) return { reserve: 0, awaiting: 0, scheduledLeft: 0, detail: '' }" },
  { name: '🔴 관리형 조회 실패를 몫 0 으로 엶',
    from: "if (managed === null || !isCount(managed.awaitingFirstComment) || !isCount(managed.personaPostsToday)) return null",
    to: "if (managed === null || !isCount(managed.awaitingFirstComment) || !isCount(managed.personaPostsToday)) return { reserve: 0, awaiting: 0, scheduledLeft: 0, detail: '' }" },
  { name: '🔴 추가 상한 모름을 NaN 대신 숫자로',
    from: 'if (f.followupProfileRemaining === null || f.followupDailyCap === null) return Number.NaN', to: 'if (f.followupProfileRemaining === null) return Number.NaN' },
  { name: 'Persona 외 글을 오늘 공개 수에 셈',
    from: "if (r.authorKind === 'persona' && at !== null && at >= clock.dayStartMs)", to: 'if (at !== null && at >= clock.dayStartMs)' },
]

const dir = mkdtempSync(join(tmpdir(), 'first-reserve-mut-'))
const run = (code: string, tag: string): number => {
  const file = join(dir, `budget-${tag}.ts`)
  writeFileSync(file, code)
  const r = spawnSync('npx', ['tsx', join(here, 'first-comment-reserve-check.mts')], {
    env: { ...process.env, RESERVE_MODULE: file }, encoding: 'utf-8',
  })
  return r.status ?? 99
}

let bad = 0
try {
  const base = run(source, 'base')
  console.log(`${base === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base})`)
  if (base !== 0) bad++
  MUTATIONS.forEach((m, i) => {
    const hits = source.split(m.from).length - 1
    if (hits !== 1) {
      bad++
      console.log(`❌ [${m.name}] 변이 자리 ${hits}곳 — 정확히 1곳이어야 한다(하네스가 낡았다)`)
      return
    }
    const code = run(source.replace(m.from, m.to), String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
