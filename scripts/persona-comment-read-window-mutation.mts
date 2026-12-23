#!/usr/bin/env tsx
/**
 * 댓글 러너 읽기 창 **변이 시험** (2026-12-22 · DB 전송량 2차) — 막는 줄 하나를 바꾸면 검사가 반드시 FAIL 해야 한다
 *
 *   npx tsx scripts/persona-comment-read-window-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. `persona-comment-source-db.ts` 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로)
 *    검사에 `READ_WINDOW_MODULE` 로 주입한다. 변이 원복 사고(백업 0개 · 누적)가 구조적으로 생기지 않는다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 변이마다 **기대한 검사 줄**이 ❌ 인지 본다 — 엉뚱한 줄이 빨개져 통과하는 변이는 그 방어를 증명하지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, 'lib')
const source = readFileSync(join(libDir, 'persona-comment-source-db.ts'), 'utf-8')
  .replace(/from '(\.\.?\/[^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

type Mutation = { name: string; from: string; to: string; red: string }
const MUTATIONS: Mutation[] = [
  // ── 지시서 변이 2 ──
  {
    name: '(a) 실회원 댓글 OR 가지를 지운다 — 마감 지난 글의 실회원 말에 답이 안 간다',
    from: '      { comments: { some: { personaId: null, isDeleted: false, createdAt: { gte: new Date(now.getTime() - RUNNER_MEMBER_COMMENT_LOOKBACK_MS) } } } },\n',
    to: '', red: '① 창 안 집합',
  },
  {
    name: '(b) 창을 지운다(공개 글 전부) — 전송량이 그대로다',
    from: "where: round === null ? { status: 'PUBLISHED' } : runnerPostsWhere(args.now ?? new Date()),",
    to: "where: { status: 'PUBLISHED' },", red: '② 창 밖은 읽지 않는다',
  },
  // ── 같은 창의 다른 경계 ──
  { name: '(c) Persona 댓글도 「실회원 댓글」로 센다', from: 'some: { personaId: null, isDeleted: false, ', to: 'some: { isDeleted: false, ', red: '② 창 밖은 읽지 않는다' },
  { name: '(d) 지운 실회원 댓글도 센다', from: 'some: { personaId: null, isDeleted: false, ', to: 'some: { personaId: null, ', red: '② 창 밖은 읽지 않는다' },
  { name: '(e) 공개 시각 없는 글(만든 시각)을 놓친다', from: '      { publishAt: null, createdAt: { gte: since } },\n', to: '', red: '① 창 안 집합' },
  { name: '(f) 여유를 지운다(마감 8시간 딱)', from: '(THREAD_DEADLINE_MS + RUNNER_READ_MARGIN_MS)', to: '(THREAD_DEADLINE_MS)', red: '① 창 안 집합' },
  // ── Persona 카드 회차 공유 ──
  { name: '(g) 회차 공유를 끈다(부를 때마다 전체)', from: 'if (round === null || personaShare === null) {', to: 'if (true) {', red: '⑤ 한 회차 Persona 카드 전체 읽기 1번' },
  { name: '(h) 회차 안 새 Persona 댓글을 더하지 않는다(낡은 앞 댓글 표본)', from: '.filter((c) => !known.has(c.id))', to: '.filter(() => false)', red: '⑤-3 회차 안에 막 달린 자기 댓글' },
  { name: '(i) 이미 아는 댓글을 거르지 않는다(두 번 넣음)', from: '.filter((c) => !known.has(c.id))', to: '', red: '⑤-4 이미 아는 댓글을 두 번 넣지 않는다' },
  // ── 「내가 쓴 글」 제목 ──
  { name: '(j) 제목 읽기를 창 안 글로 줄인다', from: "where: { status: 'PUBLISHED', personaId: { not: null } },", to: "where: { ...runnerPostsWhere(new Date()), personaId: { not: null } },", red: '③ 「내가 쓴 글」 제목은 창 밖 30일 전 글까지' },
]

const dir = mkdtempSync(join(tmpdir(), 'read-window-mut-'))
const run = (code: string, tag: string): { status: number; out: string } => {
  const file = join(dir, `source-db-${tag}.ts`)
  writeFileSync(file, code)
  const r = spawnSync('npx', ['tsx', join(here, 'persona-comment-read-window-check.mts')], {
    env: { ...process.env, READ_WINDOW_MODULE: file, READ_WINDOW_DB: '' }, encoding: 'utf-8',
  })
  return { status: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

let bad = 0
try {
  const base = run(source, 'base')
  if (base.status !== 0) {
    console.log('🔴 변이 없는 사본이 PASS 하지 않는다 — 하네스부터 고친다')
    console.log(base.out)
    process.exit(1)
  }
  console.log('  ✅ 변이 없는 사본 PASS')
  MUTATIONS.forEach((m, i) => {
    const hits = source.split(m.from).length - 1
    if (hits !== 1) { bad += 1; console.log(`  ❌ ${m.name} — 변이 지점 ${hits}곳(1곳이어야 한다)`); return }
    const r = run(source.replace(m.from, m.to), `m${i}`)
    const redLine = r.out.split('\n').some((l) => l.includes('❌') && l.includes(m.red))
    if (r.status !== 0 && redLine) console.log(`  ✅ 잡음 — ${m.name}`)
    else { bad += 1; console.log(`  ❌ 놓침 — ${m.name} (exit ${r.status} · 기대한 빨간 줄 「${m.red}」 ${redLine ? '있음' : '없음'})`) }
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅' : '❌'} 읽기 창 변이 ${MUTATIONS.length - bad}/${MUTATIONS.length} 잡음\n`)
process.exit(bad === 0 ? 0 : 1)
