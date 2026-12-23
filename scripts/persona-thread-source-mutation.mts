#!/usr/bin/env tsx
/**
 * 대화 계획의 크기 · 시각(리듬 3판 S2 · S3) **변이 시험** — 막는 줄 하나를 바꾸면 `persona-thread-source-check` 가 반드시 FAIL 해야 한다
 * (옛 `persona-thread-hot-mutation` 자리)
 *
 *   npx tsx scripts/persona-thread-source-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 세 모듈(숫자 · 계획 · 판독)의 사본을 OS 임시 디렉터리에 쓰고, 서로의 import 는 사본으로 ·
 *    나머지 상대 import 는 절대 경로로 바꿔 검사에 `THREAD_TARGET_MODULE` · `THREAD_PLAN_MODULE` · `THREAD_SOURCE_MODULE` 로 주입한다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 판정이 원천 수를 계획에 넘기는지는 `persona-comment-followup-mutation` 이, 통과선(계획 달성률)은 `stage-evidence-followup-mutation` 이 잰다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '../src/lib')
type Mod = 'target' | 'plan' | 'source'
const FILES: Record<Mod, string> = { target: 'persona-thread-target', plan: 'persona-thread-plan', source: 'persona-thread-source' }
const ENV: Record<Mod, string> = { target: 'THREAD_TARGET_MODULE', plan: 'THREAD_PLAN_MODULE', source: 'THREAD_SOURCE_MODULE' }

type Mutation = { name: string; mod: Mod; from: string; to: string }
const MUTATIONS: Mutation[] = [
  // ── 숫자 ──
  { name: '🔴 계획 최대를 올린다(12 → 20)', mod: 'target', from: 'export const THREAD_PLAN_MAX = 12\n', to: 'export const THREAD_PLAN_MAX = 20\n' },
  { name: '🔴 구조 상한을 계획 최대로 내린다(20 → 12)', mod: 'target', from: 'export const THREAD_SIZE_CAP = 20\n', to: 'export const THREAD_SIZE_CAP = 12\n' },
  { name: '🔴 분포 표의 몫을 손으로 옮긴다(12개 0.14 → 0.04 · 1개 0.17 → 0.27)', mod: 'target',
    from: '[1, 0.17], [2, 0.14]', to: '[1, 0.27], [2, 0.14]' },
  { name: '🔴 시계를 끈다(모든 시간 1)', mod: 'plan', from: '  return ACTIVITY_RATE_BY_HOUR[kstHourOf(ms)]!\n', to: '  return 1\n' },
  { name: '🔴 시계를 낮 평균으로 맞추지 않는다(존재 곡선 그대로)', mod: 'plan', from: '  return all.map((p) => p / day)\n', to: '  return all.map((p) => p)\n' },
  { name: '🔴 시차 곡선을 늦춘다(2시간 0.65 → 0.45)', mod: 'target', from: '[2 * HOUR, 0.65]', to: '[2 * HOUR, 0.45]' },
  { name: '🔴 최소 간격을 되돌린다(5분 → 10분)', mod: 'target', from: 'export const PLAN_MIN_GAP_MS = 5 * MIN\n', to: 'export const PLAN_MIN_GAP_MS = 10 * MIN\n' },
  // ── 실회원 글 크기(2026-12-16 · C-2) ──
  { name: '🔴 실회원 글 크기를 바꾼다(3 → 5)', mod: 'target', from: 'export const MEMBER_POST_THREAD_SIZE = 3\n', to: 'export const MEMBER_POST_THREAD_SIZE = 5\n' },
  { name: '🔴 실회원 글에 표지를 안 붙인다(원천 수 그대로)', mod: 'target',
    from: "  return authorKind === 'member' ? MEMBER_POST_SOURCE : sourceComments\n", to: '  return sourceComments\n' },
  { name: '🔴 운영자 이름 글도 실회원 크기로 센다', mod: 'target',
    from: "  return authorKind === 'member' ? MEMBER_POST_SOURCE : sourceComments\n",
    to: "  return authorKind === 'member' || authorKind === 'operator' ? MEMBER_POST_SOURCE : sourceComments\n" },
  // ── 크기 함수 ──
  { name: '🔴 원천 수를 하한으로 다시 넣는다(max(s, 뽑기))', mod: 'plan',
    from: "  return pick(SIZE_CDF, unitOf('plan-size', postId))\n",
    to: "  return Math.min(12, Math.max(1, Math.round(sourceComments), pick(SIZE_CDF, unitOf('plan-size', postId))))\n" },
  { name: '🔴 원천 수를 상한으로 쓴다(min(s, 뽑기))', mod: 'plan',
    from: "  return pick(SIZE_CDF, unitOf('plan-size', postId))\n",
    to: "  return Math.max(1, Math.min(Math.round(sourceComments), pick(SIZE_CDF, unitOf('plan-size', postId))))\n" },
  { name: '🔴 옛 판 부활 — 원천 수 그대로(분포에서 뽑지 않는다)', mod: 'plan',
    from: "  return pick(SIZE_CDF, unitOf('plan-size', postId))\n", to: '  return Math.min(12, Math.max(1, Math.round(sourceComments)))\n' },
  { name: '🔴 원천 수 모름을 지어낸다(null → 6)', mod: 'plan',
    from: '|| sourceComments < 0) return 1\n', to: '|| sourceComments < 0) return 6\n' },
  { name: '🔴 크기 함수가 실회원 표지를 안 본다(→ 1)', mod: 'plan',
    from: '  if (sourceComments === MEMBER_POST_SOURCE) return MEMBER_POST_THREAD_SIZE\n', to: '' },
  { name: '🔴 크기 씨앗이 글 id 가 아니다(모든 글이 같은 크기)', mod: 'plan',
    from: "unitOf('plan-size', postId)", to: "unitOf('plan-size', 'same')" },
  // ── 계획 · 시각 ──
  { name: '🔴 계획이 크기 함수를 안 쓴다(원천 수 그대로)', mod: 'plan',
    from: '  const size = threadSizeOf(postId, sourceComments)\n',
    to: '  const size = sourceComments === null || sourceComments < 0 ? 1 : Math.min(12, Math.max(1, Math.round(sourceComments)))\n' },
  { name: '🔴 시계를 거스르지 않는다(활동 시간을 벽시계로 그대로 쓴다)', mod: 'plan',
    from: 'Math.floor(wallClockAfter(startMs, lagOfShare(', to: 'Math.floor(startMs + (lagOfShare(' },
  { name: '🔴 창 끝을 마감 그대로(틱 2개를 남기지 않는다)', mod: 'plan',
    from: 'const endMs = startMs + THREAD_DEADLINE_MS - 2 * PLAN_RUNNER_TICK_MS', to: 'const endMs = startMs + THREAD_DEADLINE_MS + 2 * PLAN_RUNNER_TICK_MS' },
  { name: '🔴 자리 시각을 정렬하지 않는다(순번과 시각이 엇갈린다)', mod: 'plan', from: '    .sort((a, b) => a - b)\n', to: '\n' },
  { name: '🔴 KST 가 아니라 UTC 시로 시계를 본다', mod: 'plan', from: 'const KST_OFFSET_MS = 9 * HOUR_MS', to: 'const KST_OFFSET_MS = 0 * HOUR_MS' },
  { name: '🔴 다음 자리 시각이 최소 간격을 안 본다', mod: 'plan',
    from: 'return Math.max(slotAtMs, lastPersonaMs + PLAN_MIN_GAP_MS)', to: 'return slotAtMs' },
  // ── 판독 ──
  { name: '🔴 반복 관측을 안 본다(목록 관측만)', mod: 'source', from: '  if (seen.length > 0) return Math.max(...seen)\n', to: '' },
  { name: '🔴 반복 관측 최솟값을 쓴다', mod: 'source', from: '  if (seen.length > 0) return Math.max(...seen)\n', to: '  if (seen.length > 0) return Math.min(...seen)\n' },
  { name: '🔴 「안 셌다(null)」를 0 으로 센다', mod: 'source',
    from: '.map((o) => o.comments).filter((c): c is number => c !== null)', to: '.map((o) => o.comments ?? 0)' },
  { name: '🔴 목록 관측으로 내려가지 않는다', mod: 'source', from: '  return read.record.response?.comments ?? null\n', to: '  return null\n' },
  { name: '🔴 조회수로 대신한다', mod: 'source',
    from: '  return read.record.response?.comments ?? null\n', to: '  return read.record.response?.comments ?? read.record.response?.views ?? null\n' },
  { name: '🔴 손상 · 증거 없음을 0 으로 읽는다', mod: 'source', from: '  if (!read.ok) return null\n', to: '  if (!read.ok) return 0\n' },
  { name: '같은 글 두 행(유일성 깨짐)을 모름으로 두지 않음', mod: 'source', from: '  for (const id of dup) seen.set(id, null)\n', to: '' },
  { name: '🔴 PUBLISHED 아닌 큐 행도 읽음', mod: 'source', from: "status: 'PUBLISHED' as const", to: 'status: undefined' },
]

const dir = mkdtempSync(join(tmpdir(), 'thread-source-mut-'))
const pathOf = (m: Mod, tag: string): string => join(dir, `${FILES[m]}-${tag}.ts`)
const sources: Record<Mod, string> = {
  target: readFileSync(join(libDir, `${FILES.target}.ts`), 'utf-8'),
  plan: readFileSync(join(libDir, `${FILES.plan}.ts`), 'utf-8'),
  source: readFileSync(join(libDir, `${FILES.source}.ts`), 'utf-8'),
}
const run = (code: Record<Mod, string>, tag: string): number => {
  const rewire = (src: string): string => src.replace(/from '\.\/([^']+)'/g, (_m, p: string) => {
    const mod = (Object.keys(FILES) as Mod[]).find((k) => FILES[k] === p)
    return `from '${mod === undefined ? join(libDir, p) : pathOf(mod, tag)}'`
  })
  const env: Record<string, string> = {}
  for (const m of Object.keys(FILES) as Mod[]) {
    writeFileSync(pathOf(m, tag), rewire(code[m]))
    env[ENV[m]] = pathOf(m, tag)
  }
  const r = spawnSync('npx', ['tsx', join(here, 'persona-thread-source-check.mts')], { env: { ...process.env, ...env }, encoding: 'utf-8' })
  return r.status ?? 99
}

let bad = 0
try {
  const base = run(sources, 'base')
  console.log(`${base === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base})`)
  if (base !== 0) bad++
  MUTATIONS.forEach((m, i) => {
    const n = sources[m.mod].split(m.from).length - 1
    if (n !== 1) {
      bad++
      console.log(`❌ [${m.name}] 변이 자리가 ${n}곳이다(1곳이어야 한다) — 하네스가 낡았다`)
      return
    }
    const code = run({ ...sources, [m.mod]: sources[m.mod].replace(m.from, m.to) }, String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
