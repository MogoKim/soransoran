#!/usr/bin/env tsx
/**
 * 🔴 첫 댓글 돈 몫 **변이 시험** (2026-12-08 · W6 · 12-10 하루 500 삭제 뒤 돈 몫으로 다시 겨냥) — 막는 줄 하나를 깨면 `first-comment-reserve-check` 가 반드시 FAIL 해야 한다
 *
 *   npm run check:first-comment-reserve-mutation
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    검사에 `RESERVE_MODULE` 로 주입한다(`persona-comment-followup-mutation` 과 같은 방식).
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다. 변이 자리가 정확히 1곳이 아니면 FAIL 이다 — 지점 0곳은 죽은 방어다.
 * 회차 판정(`judgeFollowupTick`)의 돈 잔량 변이는 `persona-comment-followup-mutation` 에 있다.
 * 트랜잭션 배선(하루 500 을 넘는 날 발행)은 격리 DB 검사(`persona:followup-db-check`)가 잡는다.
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
  { name: '🔴 첫 댓글 돈 몫 끔(몫 0)',
    from: 'const reserve = managed.awaitingFirstComment + scheduledLeft', to: 'const reserve = 0' },
  { name: '🔴 하루 500 건수 상한 되살림(첫 댓글 예산)',
    from: 'const remaining = blockers.length > 0 ? 0 : slots', to: 'const remaining = blockers.length > 0 ? 0 : Math.max(0, Math.min(slots, 500 - used))' },
  { name: '🔴 오늘 발행 수 이중 차감 되살림',
    from: 'const remaining = blockers.length > 0 ? 0 : slots', to: 'const remaining = blockers.length > 0 ? 0 : Math.max(0, slots - used)' },
  { name: '🔴 글당 자리를 옛 운영 예산 5 로 되돌림',
    from: 'const slots = PERSONA_COMMENTS_PER_POST_MAX - r.personaCommentCount', to: 'const slots = 5 - r.personaCommentCount' },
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
