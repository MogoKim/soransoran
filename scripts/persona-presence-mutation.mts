#!/usr/bin/env tsx
/**
 * 존재 곡선 **변이 시험** — 막는 줄 하나를 바꾸면 `persona-presence-check` 가 반드시 FAIL 해야 한다(🟣 P-2 · P-5)
 *
 *   npm run check:persona-presence-mutation
 *
 * 🔴 worktree 를 고치지 않는다. 두 모듈(존재 · 표)의 사본을 OS 임시 디렉터리에 쓰고, 서로의 import 는 사본으로 ·
 *    나머지 상대 import 는 절대 경로로 바꿔 검사에 `PRESENCE_MODULE` · `PRESENCE_TABLE_MODULE` 로 주입한다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 바꿀 문자열이 정확히 1곳이 아니면 FAIL 이다(지점 0곳 = 죽은 방어).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '../src/lib')
type Mod = 'presence' | 'table'
const FILES: Record<Mod, string> = { presence: 'persona-presence', table: 'persona-presence-table' }
const ENV: Record<Mod, string> = { presence: 'PRESENCE_MODULE', table: 'PRESENCE_TABLE_MODULE' }

type Mutation = { name: string; mod: Mod; from: string; to: string }
const MUTATIONS: Mutation[] = [
  // ── 🟣 지시서 변이 3 ──
  { name: '🔴 (a) presenceOf 를 상수 1 로(처지 · 시각 무시)', mod: 'presence',
    from: '  return Math.min(1, PRESENCE_TABLE[persona.archetype][from]! * persona.amp * dawn)\n', to: '  return 1\n' },
  { name: '🔴 (b) 표의 수면 바닥을 0 으로', mod: 'table', from: 'export const SLEEP_FLOOR = 0.03\n', to: 'export const SLEEP_FLOOR = 0\n' },
  { name: '🔴 (c) 정렬 키에서 /p(now) 를 지움(씨앗 순서만)', mod: 'presence', from: '-Math.log(1 - u) / p', to: '-Math.log(1 - u)' },
  // ── 더 — 설계 2판 결정값 ──
  { name: '🔴 불면 변형을 ×4 로(31명이 새벽을 가져간다 · Q-2 이전 값)', mod: 'table', from: 'export const INSOMNIA_FACTOR = 2.5\n', to: 'export const INSOMNIA_FACTOR = 4\n' },
  { name: '🔴 불면을 카드 칸과 무관하게 모두에게', mod: 'presence',
    from: "    insomnia: str(id.menopauseStatus) === '진행중',\n", to: '    insomnia: true,\n' },
]

const sources: Record<Mod, string> = {
  presence: readFileSync(join(libDir, `${FILES.presence}.ts`), 'utf-8'),
  table: readFileSync(join(libDir, `${FILES.table}.ts`), 'utf-8'),
}
const dir = mkdtempSync(join(tmpdir(), 'presence-mut-'))
const pathOf = (m: Mod, tag: string): string => join(dir, `${FILES[m]}-${tag}.ts`)

function run(code: Record<Mod, string>, tag: string): number {
  // 존재 모듈 사본은 표 사본을 읽는다 · 그 밖의 상대 import 는 정본 절대 경로
  const rewire = (src: string): string => src
    .replace(/from '\.\/persona-presence-table'/g, `from '${pathOf('table', tag)}'`)
    .replace(/from '\.\/([^']+)'/g, (_whole, rel: string) => `from '${join(libDir, rel)}'`)
  const env: Record<string, string> = {}
  for (const m of Object.keys(FILES) as Mod[]) {
    writeFileSync(pathOf(m, tag), m === 'presence' ? rewire(code[m]) : code[m])
    env[ENV[m]] = pathOf(m, tag)
  }
  const r = spawnSync('npx', ['tsx', join(here, 'persona-presence-check.mts')], { env: { ...process.env, ...env }, encoding: 'utf-8' })
  const failed = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('❌')).map((l) => l.slice(0, 120))
  if (tag !== 'base' && failed.length > 0) console.log(`     잡은 반례: ${failed.join(' | ')}`)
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
