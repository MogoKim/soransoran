#!/usr/bin/env tsx
/**
 * 변이 — 피벗 운영 도구(R3 게시판 되돌림 · #갱년기 태그)의 막는 줄을 하나씩 지우거나 뒤집어,
 * check:pivot-rollback-boards / check:pivot-menopause-tags 가 FAIL 하는지 본다(죽은 게이트 0).
 *
 * 🔴 겨냥 문자열이 파일에 정확히 한 번 있어야 한다 — 0번이면 그 변이 자체가 죽은 방어라 FAIL 로 센다.
 * 🔴 파일은 메모리의 원본으로 되돌린다(try/finally) · 끝에 원본과 바이트 대조. 이 하네스가 도는 동안 같은 worktree 를 고치지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const R3 = 'scripts/pivot-rollback-boards-check.mts'
const TAGS = 'scripts/pivot-menopause-tags-check.mts'
const GUARD = 'scripts/lib/pivot-write-guard.mts'
const R3LIB = 'scripts/lib/pivot-rollback-boards.mts'
const TAGLIB = 'scripts/lib/pivot-menopause-tags.mts'
const MOVE = 'src/lib/board-move.ts'
const R3CLI = 'scripts/pivot-rollback-boards.mts'
const TAGCLI = 'scripts/pivot-menopause-tags.mts'

type Mutation = { name: string; file: string; find: string; replace: string; check: string }

const MUTATIONS: Mutation[] = [
  { name: '격리 판정에서 sentinel 을 뺀다', file: GUARD, check: R3,
    find: 'if (sentinel === ISOLATED_SENTINEL && isolatedUrl) return', replace: 'if (isolatedUrl) return' },
  { name: '모순(sentinel + 운영 주소)을 운영으로 흘린다', file: GUARD, check: R3,
    find: "if (sentinel !== '') return { kind: 'contradiction'", replace: "if (false) return { kind: 'contradiction'" },
  { name: '운영 쓰기에 --production 을 요구하지 않는다', file: GUARD, check: R3,
    find: "if (!input.production) problems.push(", replace: 'if (false) problems.push(' },
  { name: '운영 쓰기에서 지문 일치를 보지 않는다', file: GUARD, check: R3,
    find: 'else if (input.confirm !== input.digest)', replace: 'else if (false)' },
  { name: '격리에서 --production 을 받아 준다', file: GUARD, check: R3,
    find: 'if (input.production || input.confirm !== null) return', replace: 'if (false) return' },
  { name: '모르는 플래그를 받아 준다', file: GUARD, check: R3,
    find: 'problems.push(`모르는 인자: ${a}`)', replace: 'void a' },
  { name: 'id 모양 검사를 뺀다', file: GUARD, check: R3,
    find: 'if (!POST_ID_SHAPE.test(line)) {', replace: 'if (false) {' },
  { name: 'R3 — 이미 FREE 를 건너뛰지 않는다', file: R3LIB, check: R3,
    find: 'else if (b === PIVOT_ROLLBACK_BOARD) plan.already.push(id)\n    else plan.notTarget', replace: 'else plan.notTarget' },
  { name: 'R3 — 옛 게시판 글도 옮긴다', file: R3LIB, check: R3,
    find: 'else if (isNewBoard(b)) plan.move.push({ id, from: b })', replace: "else if (b !== 'FREE') plan.move.push({ id, from: b })" },
  { name: 'R3 — 장부의 앞 값 충돌을 보지 않는다', file: R3LIB, check: R3,
    find: 'if (prev !== undefined && prev !== e.from) conflicted.add(e.id)\n    else fromById.set', replace: 'fromById.set' },
  { name: 'R3 — 장부 앞 값이 새 다섯인지 보지 않는다', file: R3LIB, check: R3,
    find: 'if (!isNewBoard(e.from)) {', replace: 'if (false) {' },
  { name: 'R3 — 되살림에서 이미 앞 게시판을 건너뛰지 않는다', file: R3LIB, check: R3,
    find: 'else if (b === from) plan.already.push(id)\n', replace: '' },
  { name: 'R3 — 되살림이 FREE 아닌 글도 옮긴다', file: R3LIB, check: R3,
    find: 'else if (b === PIVOT_ROLLBACK_BOARD) plan.restore.push({ id, to: from })', replace: 'else plan.restore.push({ id, to: from })' },
  { name: '판정 — restore 가 아무 게시판으로나 보낸다', file: MOVE, check: R3,
    find: 'if (from === PIVOT_ROLLBACK_BOARD && isNew(to))', replace: "if (from === PIVOT_ROLLBACK_BOARD && typeof to === 'string')" },
  { name: '판정 — rollback 이 옛 게시판에서도 옮긴다', file: MOVE, check: R3,
    find: 'if (isNew(from) && to === PIVOT_ROLLBACK_BOARD)', replace: 'if (to === PIVOT_ROLLBACK_BOARD && from !== to)' },
  { name: 'R3 CLI — 쓰기 거절을 무시한다', file: R3CLI, check: R3,
    find: "if (!w.ok) return stop(['쓰지 않는다(write 0 · DB 접속 0)', ...w.problems])", replace: 'void w' },
  { name: '태그 — 이미 붙은 글을 건너뛰지 않는다', file: TAGLIB, check: TAGS,
    find: 'else if (tagged.has(id)) plan.already.push(id)\n', replace: '' },
  { name: '태그 — 숨김 글에도 붙인다', file: TAGLIB, check: TAGS,
    find: '|| r.status !== TAG_TARGET_WHERE.status', replace: '' },
  { name: '태그 — 꺼진 Tag 행에도 붙인다', file: TAGLIB, check: TAGS,
    find: 'if (!row.active) return', replace: 'if (false) return' },
  { name: '태그 — 되돌림이 createdAt 을 보지 않는다(남이 다시 붙인 행을 지움)', file: TAGLIB, check: TAGS,
    find: "c.source === TAG_SOURCE && c.createdAt.toISOString() === row.createdAt", replace: 'c.source === TAG_SOURCE' },
  { name: '태그 — 장부 source 검사를 뺀다', file: TAGLIB, check: TAGS,
    find: 'if (e.source !== TAG_SOURCE) {', replace: 'if (false) {' },
  { name: '태그 CLI — 만든 수가 계획과 달라도 커밋한다', file: TAGCLI, check: TAGS,
    find: 'if (made.count !== plan.add.length) throw new Error(RACE)', replace: 'void made' },
  { name: '태그 CLI — 쓰기 거절을 무시한다', file: TAGCLI, check: TAGS,
    find: "if (!w.ok) return stop(['쓰지 않는다(write 0 · DB 접속 0)', ...w.problems])", replace: 'void w' },
]

const run = (check: string): number => spawnSync('npx', ['tsx', check], { encoding: 'utf8' }).status ?? 99

let ok = 0
let bad = 0
for (const c of [R3, TAGS]) {
  const s = run(c)
  console.log(`  기준선 ${c}: ${s === 0 ? '✅ PASS' : `🔴 exit ${s}`}`)
  if (s !== 0) { console.log('🔴 기준선이 PASS 가 아니다 — 변이를 돌리지 않는다'); process.exit(1) }
}

const originals = new Map<string, string>()
for (const m of MUTATIONS) if (!originals.has(m.file)) originals.set(m.file, readFileSync(m.file, 'utf8'))

for (const m of MUTATIONS) {
  const src = originals.get(m.file)!
  const hits = src.split(m.find).length - 1
  if (hits !== 1) { bad += 1; console.log(`  🔴 ${m.name} — 겨냥 문자열이 ${hits}곳(1곳이어야 한다 · 죽은 방어)`); continue }
  try {
    writeFileSync(m.file, src.replace(m.find, m.replace))
    const s = run(m.check)
    if (s !== 0) { ok += 1; console.log(`  ✅ ${m.name} → ${m.check} FAIL(exit ${s})`) }
    else { bad += 1; console.log(`  🔴 ${m.name} → ${m.check} 가 여전히 PASS(죽은 게이트)`) }
  } finally {
    writeFileSync(m.file, src)
  }
}
for (const [f, src] of originals) {
  if (readFileSync(f, 'utf8') !== src) { bad += 1; console.log(`  🔴 ${f} 원본으로 돌아오지 않았다`) }
}
console.log(`\n${bad === 0 ? '✅' : '🔴'} pivot-tools-mutation: 변이 ${MUTATIONS.length} · 잡힘 ${ok} · 놓침/오류 ${bad}`)
process.exitCode = bad === 0 ? 0 : 1
