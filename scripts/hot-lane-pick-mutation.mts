#!/usr/bin/env tsx
/**
 * 🔴 **화제 레인 그림자 변이 하네스** (2026-12-23 · PR-A) — 방어 하나를 지운 판마다 `hot-lane-pick-check` 가 FAIL 해야 한다.
 *    살아남는 변이는 죽은 방어다. 지점을 못 찾은 변이(0곳 · 여러 곳)도 실패다 — 겨냥 문자열이 없으면 아무것도 지키지 않는다.
 *    파일을 제자리에서 바꾸므로 🔴 이 하네스가 도는 동안 같은 worktree 에서 다른 검사를 돌리지 않는다.
 *    🔴 겨냥 파일에 커밋 안 된 변경이 있으면 시작하지 않는다 — 끝나면 원본 해시를 확인하고 git 기준(HEAD)과도 대조한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = {
  pick: 'scripts/lib/hot-lane-pick.ts',
  collector: 'scripts/micro-seed-collect-navercafe.mts',
  supply: 'scripts/lib/micro-seed-supply.mts',
}
const CHECK = 'scripts/hot-lane-pick-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  // 설계 3판 P-7 의 세 지점
  { name: '몫 h → 0', edits: [{ file: F.pick, find: 'export const HOT_LANE_SHARE = 0.25', replace: 'export const HOT_LANE_SHARE = 0' }] },
  { name: '댓글 문턱 T 를 지운다', edits: [{ file: F.pick, find: '    if (comments === null || !(comments >= T)) continue', replace: '    if (comments === null) continue' }] },
  { name: '나이 ≤ 4h 를 지운다', edits: [{ file: F.pick, find: '    if (input.nowMs - postedMs > maxAgeMs) continue\n', replace: '' }] },
  // 그 밖의 규칙
  { name: '댓글 수를 못 읽은 줄도 화제로', edits: [{ file: F.pick, find: 'r.sourcePostedAt === null || r.sourceCommentCountRead !== true', replace: 'r.sourcePostedAt === null' }] },
  { name: '6h 창 · 고정 글 판정(pickCandidateOf)을 부르지 않는다', edits: [{ file: F.pick, find: '    if (pickCandidateOf({ ...r, commentCount: comments }, input.nowMs) === null) continue\n', replace: '' }] },
  { name: '댓글 오름차순', edits: [{ file: F.pick, find: 'cands.sort((a, b) => b.comments - a.comments ||', replace: 'cands.sort((a, b) => a.comments - b.comments ||' }] },
  { name: '몫을 자르지 않는다', edits: [{ file: F.pick, find: '    wouldPick: cands.slice(0, H).map((c) => ({', replace: '    wouldPick: cands.map((c) => ({' }] },
  { name: 'off 를 읽지 않는다(늘 shadow)', edits: [{ file: F.pick, find: "  return (env[HOT_LANE_ENV] ?? '').trim() === 'off' ? 'off' : 'shadow'", replace: "  return 'shadow'" }] },
  { name: '다음 공급을 놓친 목록도 같은 바퀴 공급으로', edits: [{ file: F.pick, find: '      if (t > listedAtMs && t < best) best = t', replace: '      if (t > listedAtMs - 60 * MINUTE_MS && t < best) best = t' }] },
  { name: '공급 지평에서 다음 창 첫 자리를 뺀다', edits: [{ file: F.pick, find: '  return [...inWindow, ...(next === undefined ? [] : [next])].map((m) => dayStart + m * MINUTE_MS)', replace: '  return inWindow.map((m) => dayStart + m * MINUTE_MS)' }] },
  { name: '그림자 줄에 제목 칸을 싣는다', edits: [{ file: F.pick, find: '    return { ...p, linkableSlots: linkable.length }', replace: "    return { ...p, linkableSlots: linkable.length, title: '' }" }] },
  // 수집기 · 동등성
  { name: '수집기 — 그림자가 고른 글을 바꾼다', edits: [{ file: F.collector, find: "          listedAtMs, R: q.quota, picked: plan.picked, mode: 'shadow',\n        })\n", replace: "          listedAtMs, R: q.quota, picked: plan.picked, mode: 'shadow',\n        })\n        plan.picked.splice(0, line.alreadyPicked)\n" }] },
  { name: '수집기 — 쓰기 실패를 삼키지 않는다', edits: [{ file: F.collector, find: "      } catch (e) {\n        console.error(`  ⚠️ 화제 그림자 기록 실패(수집은 계속)", replace: "      } finally {\n        console.error(`  ⚠️ 화제 그림자 기록 실패(수집은 계속)" }] },
  { name: '수집기 — off 여도 그림자를 쓴다', edits: [{ file: F.collector, find: "    if (hotLaneModeOf(process.env) === 'shadow') {", replace: '    if (true) {' }] },
  { name: '정본 — planAutoFetch 의 몫 비교를 바꾼다', edits: [{ file: F.supply, find: '    if (picked.length >= max) {', replace: '    if (picked.length > max) {' }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
const dirty = files.filter((f) => spawnSync('git', ['diff', '--quiet', 'HEAD', '--', f], { cwd: ROOT }).status !== 0)
if (dirty.length > 0) {
  console.log(`🔴 겨냥 파일에 커밋 안 된 변경이 있다 — 먼저 커밋(체크포인트)한 뒤 돌린다: ${dirty.join(' · ')}`)
  process.exit(1)
}
const original = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf-8')]))
const hashes = new Map(files.map((f) => [f, sha(f)]))
let caught = 0
let survived = 0
let invalid = 0
try {
  for (const m of MUTATIONS) {
    const next = new Map(original)
    let ok = true
    for (const e of m.edits) {
      const t = next.get(e.file)!
      if (t.split(e.find).length !== 2) { ok = false; break }
      next.set(e.file, t.replace(e.find, e.replace))
    }
    if (!ok) { invalid += 1; console.log(`  ⚠️ 무효 — 지점을 찾지 못했다(0곳 또는 여러 곳): ${m.name}`); continue }
    for (const [f, t] of next) writeFileSync(join(ROOT, f), t, 'utf-8')
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, CHECK)], { cwd: ROOT, encoding: 'utf-8' })
    for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
    if (r.status !== 0) { caught += 1; console.log(`  ✅ 잡음 — ${m.name}`) } else { survived += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
  }
} finally {
  for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
}
const restored = files.every((f) => sha(f) === hashes.get(f))
  && files.every((f) => spawnSync('git', ['diff', '--quiet', 'HEAD', '--', f], { cwd: ROOT }).status === 0)
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 복원(해시 · git HEAD) ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
