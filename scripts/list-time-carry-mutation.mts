#!/usr/bin/env tsx
/**
 * 🔴 **앞 목록 시각 이어 받기 변이 하네스** (12-07 · Fable 판정 3 조건 11) — 방어 하나를 지운 판마다
 *    `scripts/list-time-carry-check.mts` 가 FAIL 해야 한다. 살아남는 변이는 죽은 방어다. 지점이 0곳 · 여러 곳인 변이(무효)도 실패다.
 *    끝나면 원본을 되돌리고 해시로 확인한다. 🔴 돌리기 전에 커밋해 두고(git 체크포인트) 끝난 뒤 `git status` 가 깨끗한지 본다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = { lib: 'scripts/lib/navercafe-list-carry.mts', collector: 'scripts/micro-seed-collect-navercafe.mts' }
const CHECK = 'scripts/list-time-carry-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  { name: '이어 받기를 끈다 — 그 글이 후보에서 빠진다',
    edits: [{ file: F.lib, find: '  const t = carriedTimeOf(row, prev)\n', replace: '  const t = null as CarriedTime | null\n' }] },
  { name: '번호 대신 아무 줄(첫 줄)로 짝짓는다',
    edits: [{ file: F.lib, find: '  const t = prev.carry.get(row.sourceArticleId)\n', replace: '  const t = prev.carry.values().next().value as CarriedTime | undefined\n' }] },
  { name: '번호 대신 제목으로 짝짓는다',
    edits: [{ file: F.lib, find: '    if (t !== null) carry.set(r.sourceArticleId as string, t)\n', replace: "    if (t !== null) carry.set(String(r.originalTitle).replace('제목 ', ''), t)\n" }] },
  { name: '이미 정확한 시각인 줄을 덮어쓴다(날짜 대조도 함께 뺀다 — 둘 중 하나만 지우면 다른 하나가 막는다)',
    edits: [{ file: F.lib, find: 'if (prev === null || row.sourcePostedAt !== null || row.sourcePostedDay === null) return null\n  const t = prev.carry.get(row.sourceArticleId)\n  if (t === undefined || kstDayOf(t.postedAt) !== row.sourcePostedDay) return null',
      replace: 'if (prev === null) return null\n  const t = prev.carry.get(row.sourceArticleId)\n  if (t === undefined) return null' }] },
  { name: '다른 게시판 줄과 짝짓는다',
    edits: [{ file: F.lib, find: "rows.filter((r) => r.sourceMenuId === menuId && typeof r.sourceArticleId === 'string')", replace: "rows.filter((r) => typeof r.sourceArticleId === 'string')" }] },
  { name: '옛 수집기가 날짜 라벨에 지어 넣은 00:00 을 이어 받는다',
    edits: [{ file: F.lib, find: '  if (postedDayOfLabel(r.sourcePostedLabel, new Date(listedAt)) !== null) return null\n', replace: '' }] },
  { name: '날짜 대조를 뺀다',
    edits: [{ file: F.lib, find: '  if (t === undefined || kstDayOf(t.postedAt) !== row.sourcePostedDay) return null', replace: '  if (t === undefined) return null' }] },
  { name: '이어 받은 줄을 다시 이어 받지 못한다(처음 본 목록을 잃는다)',
    edits: [{ file: F.lib, find: '  if (carriedFrom !== null) return { postedAt, from: carriedFrom }\n', replace: '' }] },
  { name: '이어 받은 줄에 날짜 칸을 남긴다(수집 계약이 막는다)',
    edits: [{ file: F.lib, find: 'sourcePostedAt: t.postedAt, sourcePostedDay: null, ', replace: 'sourcePostedAt: t.postedAt, ' }] },
  { name: '고정 글도 짝에 넣는다',
    edits: [{ file: F.lib, find: '    if (r.sourcePinned === true) continue\n', replace: '' }] },
  // 2026-12-12 A — 앞 목록은 표식 대신 「일반 글이 있고 목록 시각을 아는 파일」이다
  { name: '일반 글이 없는(고정 글뿐인) 파일도 앞 목록으로 삼는다',
    edits: [{ file: F.lib, find: '  if (!general || Number.isNaN(Date.parse(listedAt))) return null', replace: '  if (Number.isNaN(Date.parse(listedAt))) return null' }] },
  { name: '목록 시각이 깨진 파일도 앞 목록으로 삼는다',
    edits: [{ file: F.lib, find: '  if (!general || Number.isNaN(Date.parse(listedAt))) return null', replace: '  if (!general) return null' }] },
  { name: '수집기 — 목록 · 본문 행(rowOf)이 이어 받지 않는다',
    edits: [{ file: F.collector, find: 'withCarriedTime(buildCollected(CAFE_ID, i, body, capturedAtIso, listedAtIso), previousListFor(i.sourceMenuId))',
      replace: 'withCarriedTime(buildCollected(CAFE_ID, i, body, capturedAtIso, listedAtIso), null)' }] },
  { name: '수집기 — 본문 행이 rowOf 를 건너뛴다(후보와 얇은 행의 시각이 갈린다)',
    edits: [{ file: F.collector, find: 'const row = rowOf(known.get(id)!, body, new Date().toISOString())',
      replace: 'const row = buildCollected(CAFE_ID, known.get(id)!, body, new Date().toISOString(), listedAtIso)' }] },
  { name: '수집기 — 쪽 규칙(timingOf)이 이어 받지 않는다',
    edits: [{ file: F.collector, find: '    }, previousListFor(i.sourceMenuId))\n', replace: '    }, null)\n' }] },
  { name: '수집기 — 확인 실행이 이어 받지 않는다',
    edits: [{ file: F.collector, find: '    }, prev))\n', replace: '    }, null))\n' }] },
  { name: '수집기 — 앞 목록을 회차마다 한 번이 아니라 부를 때마다 읽는다',
    edits: [{ file: F.collector, find: '  if (!previousLists.has(menuId)) previousLists.set(menuId, readPreviousList(menuId))\n', replace: '  previousLists.set(menuId, readPreviousList(menuId))\n' }] },
  // 2026-12-29 — 후보의 앞 목록(`candidateMarkOf`)
  { name: '앞 목록 — 실패한 회차도 쓴다',
    edits: [{ file: F.lib, find: 'r.status === \'ok\' && ', replace: '' }] },
  { name: '앞 목록 — 손 실행도 쓴다',
    edits: [{ file: F.lib, find: ' && r.trigger === \'schedule\'', replace: '' }] },
  { name: '앞 목록 — 목록만 본 회차도 쓴다',
    edits: [{ file: F.lib, find: ' && r.mode === \'detail\'', replace: '' }] },
  { name: '앞 목록 — 계정 창 1쪽 대체 회차도 쓴다',
    edits: [{ file: F.lib, find: '(r.listFallback ?? null) === null && ', replace: '' }] },
  { name: '앞 목록 — 마감에 걸린 회차도 쓴다',
    edits: [{ file: F.lib, find: ' && !((r.deadlineLeft ?? 0) > 0)', replace: '' }] },
  { name: '앞 목록 — 본문이 연달아 빈 회차도 쓴다',
    edits: [{ file: F.lib, find: '    && r.detailRequests - r.bodyRows < emptyBodyStop\n', replace: '' }] },
  { name: '앞 목록 — N 보다 오래된 회차도 쓴다',
    edits: [{ file: F.lib, find: '    if (!(i.nowMs - Date.parse(r.startedAt) < ELIGIBILITY_WINDOW_MS)) return null\n', replace: '' }] },
  { name: '앞 목록 — 가장 오래된 회차부터 본다',
    edits: [{ file: F.lib, find: 'collapseByRunId(i.runs).reverse()', replace: 'collapseByRunId(i.runs)' }] },
  { name: '수집기 — 확인 실행이 앞 목록을 넘기지 않는다(후보 수가 정기 회차와 갈린다)',
    edits: [{ file: F.collector, find: 'listedAt.getTime(), previousListedAtMs) !== null', replace: 'listedAt.getTime(), null) !== null' }] },
  { name: '수집기 — 앞 목록 시각을 늘 null 로 낸다',
    edits: [{ file: F.collector, find: '    const previousListedAtMs = candidateMarkFor(lane.menuId, listedAtMs)\n', replace: '    const previousListedAtMs = null as number | null\n' }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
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
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 해시 복원 ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
