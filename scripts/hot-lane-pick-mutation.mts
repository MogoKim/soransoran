#!/usr/bin/env tsx
/**
 * 🔴 **화제 레인 변이 하네스** (2026-12-23 · PR-A · 12-24 PR-B 로 켜진 자리 · 예약 · 배선 추가) — 방어 하나를 지운 판마다
 *    `hot-lane-pick-check`(배선은 `hot-lane-wire-check` · 요청 총량은 `micro-seed-supply-check`)가 FAIL 해야 한다.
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
  lane: 'src/lib/pick-lane.ts',
  collector: 'scripts/micro-seed-collect-navercafe.mts',
  runner: 'scripts/micro-seed-navercafe-run.mts',
  supply: 'scripts/lib/micro-seed-supply.mts',
  workset: 'src/lib/supply-workset.ts',
  sources: 'src/lib/collect-sources.ts',
  adapt: 'src/lib/micro-seed-82cook-thin-adapt.ts',
  release: 'src/lib/source-slot-release.ts',
  thin: 'src/lib/micro-seed-82cook-thin.ts',
  judge: 'src/lib/micro-seed-auto-judge.ts',
}
const CHECK = 'scripts/hot-lane-pick-check.mts'
// 🔴 배선(8 홉) 변이는 배선 검사가 잡는다 — 2026-12-24 PR-B
const WIRE = 'scripts/hot-lane-wire-check.mts'
// 🔴 요청 총량 R 불변(무작위 500벌)은 수집 순서 검사가 잡는다
const SUPPLY = 'scripts/micro-seed-supply-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[]; checks?: string[] }[] = [
  // 설계 3판 P-7 의 세 지점
  { name: '몫 h → 0', edits: [{ file: F.lane, find: 'export const HOT_LANE_SHARE = 0.25', replace: 'export const HOT_LANE_SHARE = 0' }] },
  { name: '댓글 문턱 T 를 지운다', edits: [{ file: F.pick, find: '    if (comments === null || !(comments >= T)) continue', replace: '    if (comments === null) continue' }] },
  { name: '나이 ≤ 4h 를 지운다', edits: [{ file: F.pick, find: '    if (input.nowMs - postedMs > maxAgeMs) continue\n', replace: '' }] },
  // 그 밖의 규칙
  { name: '댓글 수를 못 읽은 줄도 화제로', edits: [{ file: F.pick, find: 'r.sourcePostedAt === null || r.sourceCommentCountRead !== true', replace: 'r.sourcePostedAt === null' }] },
  { name: '6h 창 · 고정 글 판정(pickCandidateOf)을 부르지 않는다', edits: [{ file: F.pick, find: '    if (pickCandidateOf({ ...r, commentCount: comments }, input.nowMs) === null) continue\n', replace: '' }] },
  { name: '댓글 오름차순', edits: [{ file: F.pick, find: 'cands.sort((a, b) => b.comments - a.comments ||', replace: 'cands.sort((a, b) => a.comments - b.comments ||' }] },
  { name: '몫을 자르지 않는다', edits: [{ file: F.pick, find: '    wouldPick: cands.slice(0, H).map((c) => ({', replace: '    wouldPick: cands.map((c) => ({' }] },
  { name: 'off 를 읽지 않는다(off 도 shadow)', edits: [{ file: F.pick, find: "  return v === 'off' ? 'off' : v === 'on' ? 'on' : 'shadow'", replace: "  return v === 'on' ? 'on' : 'shadow'" }] },
  { name: 'on 을 읽지 않는다(on 도 shadow)', edits: [{ file: F.pick, find: "  return v === 'off' ? 'off' : v === 'on' ? 'on' : 'shadow'", replace: "  return v === 'off' ? 'off' : 'shadow'" }] },
  { name: '모르는 값을 on 으로(fail-open)', edits: [{ file: F.pick, find: "  return v === 'off' ? 'off' : v === 'on' ? 'on' : 'shadow'", replace: "  return v === 'off' ? 'off' : v === 'shadow' ? 'shadow' : 'on'" }] },
  { name: '다음 공급을 놓친 목록도 같은 바퀴 공급으로', edits: [{ file: F.pick, find: '      if (t > listedAtMs && t < best) best = t', replace: '      if (t > listedAtMs - 60 * MINUTE_MS && t < best) best = t' }] },
  { name: '공급 지평에서 다음 창 첫 자리를 뺀다', edits: [{ file: F.pick, find: '  return [...inWindow, ...(next === undefined ? [] : [next])].map((m) => dayStart + m * MINUTE_MS)', replace: '  return inWindow.map((m) => dayStart + m * MINUTE_MS)' }] },
  { name: '그림자 줄에 제목 칸을 싣는다', edits: [{ file: F.pick, find: '    return { ...p, linkableSlots: linkable.length }', replace: "    return { ...p, linkableSlots: linkable.length, title: '' }" }] },
  // 수집기 · 동등성
  { name: '수집기 — 그림자가 고른 글을 바꾼다', edits: [{ file: F.collector, find: '          listedAtMs, R: q.quota, picked: plan.picked, mode: hotMode,\n        })\n', replace: '          listedAtMs, R: q.quota, picked: plan.picked, mode: hotMode,\n        })\n        plan.picked.splice(0, line.alreadyPicked)\n' }] },
  { name: '수집기 — 쓰기 실패를 삼키지 않는다', edits: [{ file: F.collector, find: "      } catch (e) {\n        console.error(`  ⚠️ 화제 그림자 기록 실패(수집은 계속)", replace: "      } finally {\n        console.error(`  ⚠️ 화제 그림자 기록 실패(수집은 계속)" }] },
  { name: '수집기 — off 여도 그림자를 쓴다', edits: [{ file: F.collector, find: "    if (hotMode !== 'off') {", replace: '    if (true) {' }] },
  { name: '정본 — planAutoFetch 의 몫 비교를 바꾼다', edits: [{ file: F.supply, find: '    if (picked.length >= max) {', replace: '    if (picked.length > max) {' }] },
  // ── 2026-12-24 PR-B: 켜진 화제 자리(P-1) · 공급 예약(P-2) · 배선(P-3) ──
  { name: '앞자리 — hot.max 를 무시한다(카페 몫 전부를 화제로)', edits: [{ file: F.supply, find: '    const room = Math.min(max, opts.hot.max)', replace: '    const room = max' }] },
  { name: '앞자리 — 이미 연 글도 담는다', edits: [{ file: F.supply, find: '      if (r === undefined || front.has(id) || r.alreadyInVault === true || r.flags.some(isAutoSkipFlag)) continue', replace: '      if (r === undefined || front.has(id) || r.flags.some(isAutoSkipFlag)) continue' }] },
  { name: '앞자리 — 정본 루프가 같은 글을 또 담는다', edits: [{ file: F.supply, find: '    if (front.has(r.sourceArticleId)) continue\n', replace: '' }], checks: [CHECK, SUPPLY] },
  { name: '앞자리 — 몫 밖으로 센다(요청 총량 R 이 늘어난다)', edits: [{ file: F.supply, find: '    if (picked.length >= max) {', replace: '    if (picked.length - front.size >= max) {' }], checks: [SUPPLY] },
  { name: '수집기 — 고른 글 전부를 hot 으로 표시', edits: [{ file: F.collector, find: "pickLaneById.set(id, hotSet.has(id) ? 'hot' : 'fresh')", replace: "pickLaneById.set(id, 'hot')" }] },
  { name: '수집기 — 화제로 연 본문을 세지 않는다', edits: [{ file: F.collector, find: '        hotDetailRequests += 1\n', replace: '' }] },
  { name: '실행기 — 연 화제만큼 바퀴 몫을 줄이지 않는다', edits: [{ file: F.runner, find: '  if (hotLeft !== null) hotLeft = Math.max(0, hotLeft - hotSpent)\n', replace: '' }] },
  // 🔴 12-25: 스위치가 실행기에 닿지 않으면(.env.local 미로딩) on 이어도 HOT_LEFT 가 안 넘어가 카페마다 폴백 — 바퀴 몫(P-1)이 깨진다
  { name: '실행기 — .env.local 을 읽지 않는다(스위치가 실행기에 안 닿음)', edits: [{ file: F.runner, find: 'await loadEnvLocal()\nconst hotOn = ', replace: 'const hotOn = ' }] },
  { name: '차감 — hotDetailRequests 대신 detailRequests 를 센다', edits: [{ file: F.sources, find: '    const d = r[field]', replace: '    const d = r.detailRequests' }] },
  { name: '예약 — 화제를 덮기 맨 뒤로', edits: [{ file: F.workset, find: '  const coverOrder = [...hotFirst, ...byRank.filter((c) => !hotSet.has(c))]', replace: '  const coverOrder = [...byRank.filter((c) => !hotSet.has(c)), ...hotFirst]' }] },
  { name: '예약 — 바닥을 n 으로 묶지 않는다(cap × h)', edits: [{ file: F.workset, find: 'const hotFloor = Math.ceil(Math.min(cap, n) * HOT_LANE_SHARE)', replace: 'const hotFloor = Math.ceil(cap * HOT_LANE_SHARE)' }] },
  { name: '예약 — extra 에도 화제를 먼저 적용', edits: [{ file: F.workset, find: '  for (const c of byRank) {\n    if (cover.length + extra.length >= cap) break', replace: '  for (const c of coverOrder) {\n    if (cover.length + extra.length >= cap) break' }] },
  { name: '예약 — 재선정 글도 화제 바닥에 든다', edits: [{ file: F.workset, find: "byRank.filter((c) => laneOf(c) === 'fresh' && c.r.input.pickLane === 'hot')", replace: "byRank.filter((c) => c.r.input.pickLane === 'hot')" }] },
  // 배선 8 홉 — 한 홉만 끊어도 큐 sourceEvidence.pickLane 이 사라져야 FAIL
  { name: '배선 ② — 얇은 행이 표식을 버린다', edits: [{ file: F.thin, find: '    ...pickLaneField(input.pickLane),\n', replace: '' }], checks: [WIRE] },
  { name: '배선 ③ — 상세 기록(toDetailRecord)이 표식을 버린다', edits: [{ file: F.adapt, find: "    // 🔴 고른 자리 표식(홉 ③) — `lane`(원천 레인 'originalRaw')과 다른 칸이다. 아는 값만 옮긴다\n    ...pickLaneField(r.pickLane),\n", replace: '' }], checks: [WIRE] },
  { name: '배선 ④ — 판정 입력 정규화가 표식을 버린다', edits: [{ file: F.judge, find: '    ...pickLaneField(raw.pickLane),\n', replace: '' }], checks: [WIRE] },
  { name: '배선 ⑧ — 원천 증거가 표식을 버린다', edits: [{ file: F.release, find: '    ...pickLaneField(input.pickLane),\n', replace: '' }], checks: [WIRE] },
  { name: '배선 ⑧ — 원천 증거가 모르는 값도 싣는다', edits: [{ file: F.release, find: '    ...pickLaneField(input.pickLane),\n', replace: '    pickLane: input.pickLane as PickLane,\n' }], checks: [WIRE] },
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
    // 🔴 검사 중 하나라도 FAIL 이면 잡힌 것이다
    const by = (m.checks ?? [CHECK]).find((c) => spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, c)], { cwd: ROOT, encoding: 'utf-8' }).status !== 0)
    for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
    if (by !== undefined) { caught += 1; console.log(`  ✅ 잡음 — ${m.name} (${by.replace('scripts/', '')})`) } else { survived += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
  }
} finally {
  for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
}
const restored = files.every((f) => sha(f) === hashes.get(f))
  && files.every((f) => spawnSync('git', ['diff', '--quiet', 'HEAD', '--', f], { cwd: ROOT }).status === 0)
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 복원(해시 · git HEAD) ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
