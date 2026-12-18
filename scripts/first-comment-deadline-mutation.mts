#!/usr/bin/env tsx
/**
 * 🔴 늦은 첫 댓글 **변이 시험** (2026-12-10) — 막는 자리 하나를 60분으로 되돌리면 `first-comment-deadline-check` 가 반드시 FAIL 해야 한다
 *
 *   npm run check:first-comment-deadline-mutation
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    검사에 `*_MODULE` env 로 주입한다(`first-comment-reserve-mutation` 과 같은 방식).
 * 🔴 먼저 변이 없는 사본 다섯이 PASS 하는지 본다. 변이 자리가 정확히 1곳이 아니면 FAIL 이다 — 지점 0곳은 죽은 방어다.
 * 막는 다섯 자리(🟣 판정 1 표) — ① 발행 판정 ② 생성 전 후보 ③ 예산 조회 하한 ④ 기다리는 글 창 ⑤ 시도 기억(TTL · 스키마 범위 · 복구 시각)
 * + 새 글 먼저(planner 나이 해상도 시간 → 일).
 * + 추가 댓글 양보는 재는 60분 — followup-run 원문 사본을 `FOLLOWUP_RUN_FILE` 로 주입한다(텍스트만 읽으므로 import 는 그대로).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '../src/lib')

/** 검사가 읽는 모듈 넷 — env 이름 · 원본 파일 */
const MODULES = {
  lane: { env: 'AUTO_LANE_MODULE', file: 'persona-comment-auto-lane.ts' },
  source: { env: 'BOOTSTRAP_SOURCE_MODULE', file: 'persona-comment-bootstrap-source.ts' },
  policy: { env: 'ATTEMPT_POLICY_MODULE', file: 'persona-comment-attempt-policy.ts' },
  planner: { env: 'PLANNER_MODULE', file: 'persona-comment-planner.ts' },
} as const
type ModuleKey = keyof typeof MODULES
const sourceOf = (k: ModuleKey): string => readFileSync(join(libDir, MODULES[k].file), 'utf-8')
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

/** 🔴 첫 댓글 대상 materializer(⑧) — scripts/lib 의 .ts 라 상대 import 를 두 갈래(src/lib · scripts/lib)로 절대 경로로 바꾼다 */
const TARGETS_PATH = join(here, 'lib/persona-comment-targets.ts')
const TARGETS_ENV = 'TARGETS_MODULE'
const targetsSource = (): string => readFileSync(TARGETS_PATH, 'utf-8')
  .replace(/from '\.\.\/\.\.\/src\/lib\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(here, 'lib', p)}'`)

/** 🔴 추가 댓글 양보(⑦) — 검사가 원문 텍스트만 읽는다 */
const FOLLOWUP_RUN_PATH = join(here, 'lib/persona-comment-followup-run.mts')
const FOLLOWUP_ENV = 'FOLLOWUP_RUN_FILE'

const OLD = '60 * 60_000'
type Mutation = { name: string; module: ModuleKey | 'followup' | 'targets'; from: string; to: string }
const MUTATIONS: Mutation[] = [
  { name: '🔴 자리 1 — 발행 판정(`judgeAutoLane` ①)을 재는 60분으로 되돌림', module: 'lane',
    from: '  } else if (f.nowMs - f.postPublishedAtMs > THREAD_DEADLINE_MS) {', to: '  } else if (f.nowMs - f.postPublishedAtMs > AUTO_FIRST_COMMENT_WINDOW_MS) {' },
  { name: '🔴 자리 2 — 생성 전 후보(`isAutoLaneCandidatePost`)를 60분으로 되돌림', module: 'lane',
    from: '  if (nowMs - p.publishedAtMs > THREAD_DEADLINE_MS) return false', to: '  if (nowMs - p.publishedAtMs > AUTO_FIRST_COMMENT_WINDOW_MS) return false' },
  { name: '🔴 자리 3 — 예산 조회 하한을 지금 − 60분으로 되돌림(어제 22:30 글이 자정 뒤 조회에서 빠진다)', module: 'source',
    from: 'now.getTime() - THREAD_DEADLINE_MS))', to: `now.getTime() - ${OLD}))` },
  { name: '🔴 자리 4 — 기다리는 글 창(`awaitingWindowMs`)을 60분으로 되돌림', module: 'source',
    from: 'awaitingWindowMs: THREAD_DEADLINE_MS,', to: `awaitingWindowMs: ${OLD},` },
  { name: '🔴 자리 5-a — 시도 기억 TTL 을 발행 + 60분으로 되돌림', module: 'policy',
    from: 'e.postPublishedAtMs + THREAD_DEADLINE_MS,', to: `e.postPublishedAtMs + ${OLD},` },
  { name: '🔴 자리 5-b — 스키마 시도 범위를 60분으로 되돌림(61분째 줄 거절)', module: 'policy',
    from: '  attemptWindowMs: THREAD_DEADLINE_MS,', to: `  attemptWindowMs: ${OLD},` },
  { name: '🔴 자리 5-c — 손상본 복구 시각을 마지막 쓰기 + 60분으로 되돌림', module: 'policy',
    from: 'lastWriteMs + THREAD_DEADLINE_MS,', to: `lastWriteMs + ${OLD},` },
  { name: '자리 5-d — 사유 문장의 window 이름표를 60분으로 되돌림', module: 'policy',
    from: "  windowLabel: '8시간 window',", to: "  windowLabel: '60분 window'," },
  { name: '🔴 새 글 먼저 — planner 나이 해상도를 시간 → 일로 되돌림', module: 'planner',
    from: '    : (nowMs - post.publishedAtMs) / 3_600_000', to: '    : (nowMs - post.publishedAtMs) / 86_400_000' },
  { name: '🔴 추가 댓글 양보를 받는 기간(8시간)으로 넓힘 — 막힌 글 하나가 추가 댓글을 8시간 굶긴다', module: 'followup',
    from: 'nowMs - p.publishAtMs > AUTO_FIRST_COMMENT_WINDOW_MS) return false', to: 'nowMs - p.publishAtMs > THREAD_DEADLINE_MS) return false' },
  // ── 실회원 글(2026-12-16 · C-2) ──
  { name: '🔴 양보 수가 planner 제외를 안 본다(조건 f)', module: 'followup',
    from: '    return judgePlannerPost(plannerPostOf(p, []), nowMs).length === 0\n', to: '    return true\n' },
  { name: '🔴 planner 가 실회원 글 위기 신호를 안 본다', module: 'planner',
    from: '  if (post.memberCrisis !== null) {', to: '  if (false) {' },
  { name: '🔴 실회원 가입인사도 뺀다(결정 b 되돌림)', module: 'targets',
    from: "    onHold: p.category === '가입인사' && !memberPost,", to: "    onHold: p.category === '가입인사'," },
  { name: '🔴 가입인사를 누구 글이든 연다', module: 'targets',
    from: "    onHold: p.category === '가입인사' && !memberPost,", to: '    onHold: false,' },
  { name: '🔴 실회원 글 위기 판정을 끈다', module: 'targets',
    from: '  return judgeCrisisSignal({ title: p.title, body: postContentToText(p.content) })?.note ?? null\n', to: '  return null\n' },
  { name: '🔴 위기 판정이 제목을 안 본다', module: 'targets',
    from: 'judgeCrisisSignal({ title: p.title, body:', to: "judgeCrisisSignal({ title: '', body:" },
  { name: '🔴 위기 판정을 실회원 글 밖까지 넓힌다(범위 변경)', module: 'targets',
    from: "  if (judgePostAuthor(postAuthorFactsOf(p)).kind !== 'member') return null\n", to: '' },
]

const dir = mkdtempSync(join(tmpdir(), 'first-deadline-mut-'))
const base: Record<ModuleKey | 'followup' | 'targets', string> = {
  lane: sourceOf('lane'), source: sourceOf('source'), policy: sourceOf('policy'), planner: sourceOf('planner'),
  followup: readFileSync(FOLLOWUP_RUN_PATH, 'utf-8'),
  targets: targetsSource(),
}
const run = (code: Partial<Record<ModuleKey | 'followup' | 'targets', string>>, tag: string): number => {
  const env: Record<string, string | undefined> = { ...process.env }
  for (const k of Object.keys(MODULES) as ModuleKey[]) {
    const file = join(dir, `${k}-${tag}.ts`)
    writeFileSync(file, code[k] ?? base[k])
    env[MODULES[k].env] = file
  }
  const followupFile = join(dir, `followup-${tag}.mts`)
  writeFileSync(followupFile, code.followup ?? base.followup)
  env[FOLLOWUP_ENV] = followupFile
  const targetsFile = join(dir, `targets-${tag}.ts`)
  writeFileSync(targetsFile, code.targets ?? base.targets)
  env[TARGETS_ENV] = targetsFile
  const r = spawnSync('npx', ['tsx', join(here, 'first-comment-deadline-check.mts')], { env, encoding: 'utf-8' })
  return r.status ?? 99
}

let bad = 0
try {
  const b = run({}, 'base')
  console.log(`${b === 0 ? '✅' : '❌'} 변이 없는 사본 다섯 → PASS (exit ${b})`)
  if (b !== 0) bad++
  MUTATIONS.forEach((m, i) => {
    const src = base[m.module]
    const hits = src.split(m.from).length - 1
    if (hits !== 1) {
      bad++
      console.log(`❌ [${m.name}] 변이 자리 ${hits}곳 — 정확히 1곳이어야 한다(하네스가 낡았다)`)
      return
    }
    const code = run({ [m.module]: src.replace(m.from, m.to) }, String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
