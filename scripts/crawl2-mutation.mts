#!/usr/bin/env tsx
/**
 * 🔴 **수집 재설계 변이 하네스**(12-05 · 지시서 2판 §3) — 방어 하나를 지운 판마다 `crawl2-check` 가 FAIL 해야 한다.
 *    살아남는 변이는 죽은 방어다. 지점을 못 찾은 변이(무효)도 실패다 — 겨냥 문자열이 0곳이면 그 방어는 아무도 지키지 않는다.
 *    파일을 제자리에서 바꾸므로 🔴 이 하네스가 도는 동안 같은 worktree 에서 다른 검사를 돌리지 않는다. 끝나면 원본 해시를 복원 · 확인한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = {
  table: 'src/lib/collect-sources.ts',
  guard: 'src/lib/collect-guard.ts',
  store: 'scripts/lib/collect-guard-store.mts',
  supply: 'scripts/lib/micro-seed-supply.mts',
  lane: 'scripts/lib/navercafe-list-lane.mts',
  collector: 'scripts/micro-seed-collect-navercafe.mts',
  safety: 'scripts/lib/micro-seed-safety-filter.mts',
  notice: 'scripts/lib/cafe-notice-lines.mts',
}
const CHECK = 'scripts/crawl2-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  // ① 쪽 규칙
  { name: '쪽 — 창을 앞 바퀴 − 30h 로(창 → 30h)', edits: [{ file: F.table, find: 'export const EARLY_MARK_OVERLAP_MS = H_MS', replace: 'export const EARLY_MARK_OVERLAP_MS = 30 * H_MS' }] },
  { name: '쪽 — 창 상한 4h → 30h', edits: [{ file: F.table, find: 'export const EARLY_WINDOW_MAX_MS = maxCycleGapMinutes() * 60_000 + EARLY_MARK_OVERLAP_MS', replace: 'export const EARLY_WINDOW_MAX_MS = 30 * H_MS' }] },
  { name: '쪽 — early 도 옛 「전부 새 글이면 다음 쪽」', edits: [{ file: F.table, find: '    return input.window !== null && rows.every((r) => notOlderThanWindow(r, input.window!))', replace: '    return input.mark !== null && rows.every((r) => isNewSince(r, input.mark))' }] },
  { name: '쪽 — 날짜만 아는 줄을 표식 없이 창 안으로', edits: [{ file: F.table, find: '  if (r.sourcePostedDay !== null) return isNewSince(r, w.mark)', replace: '  if (r.sourcePostedDay !== null) return true' }] },
  // ② 고르기
  { name: '고르기 — 최신순 복귀', edits: [{ file: F.supply, find: "  const ordered = opts.order === 'early-comments'", replace: '  const ordered = false' }] },
  { name: '고르기 — 여는 순서 정순', edits: [{ file: F.supply, find: "openOrder: opts.order === 'early-comments' ? [...picked].reverse() : [...picked]", replace: 'openOrder: [...picked]' }] },
  { name: '고르기 — 쓴 지 1h 하한 끔', edits: [{ file: F.table, find: '    if (age < EARLY_MIN_AGE_MS || posted < w.fromMs) return null', replace: '    if (posted < w.fromMs) return null' }] },
  { name: '고르기 — 댓글 미상을 0 으로(뒤로 보내지 않음)', edits: [{ file: F.supply, find: '  if ((ca === null) !== (cb === null)) return ca === null ? 1 : -1\n', replace: '' }] },
  { name: '확인 실행 — 실패를 수집기 catch(알림)로 던진다', edits: [{ file: F.collector, find: "    process.exitCode = 1\n  } finally {\n    await browser.close().catch(() => {})", replace: "    throw e\n  } finally {\n    await browser.close().catch(() => {})" }] },
  { name: '고르기 — 수집기가 순위 순서로 본문을 연다', edits: [{ file: F.collector, find: 'for (const [idx, id] of plan.openOrder.entries())', replace: 'for (const [idx, id] of plan.picked.entries())' }] },
  // ③ 몫
  { name: '몫 — 목록을 계정에 다시 셈', edits: [{ file: F.table, find: '  return (lane.listOnAccount ? lane.maxListPages : 0) + ', replace: '  return lane.maxListPages + ' }] },
  { name: '몫 — 목록 장부를 계정 합에 넣음', edits: [{ file: F.store, find: '  for (const id of SOURCE_IDS) {', replace: "  for (const id of [...SOURCE_IDS, ...SOURCE_IDS.map((x) => x.replace('navercafe:', 'navercafe-list:'))] as SourceId[]) {" }] },
  { name: '몫 — 어제 기록 selection 거름 끔', edits: [{ file: F.table, find: "      && (r.selection ?? 'newest') === selection && day(new Date(r.startedAt)) === yesterday)", replace: '      && day(new Date(r.startedAt)) === yesterday)' }] },
  { name: '몫 — 수집기가 회차 기록에 selection 을 남기지 않는다', edits: [{ file: F.collector, find: 'markRun({ selection: lane.selection, listFallback: phase.listFallback, listPages: phase.pagesRead })', replace: 'markRun({ listFallback: phase.listFallback, listPages: phase.pagesRead })' }] },
  // ④ 로그인 없는 창
  { name: '창 — 목록을 계정 창으로', edits: [{ file: F.lane, find: '  return { listPage: await openAnonymousPage(browser), accountPage }', replace: '  return { listPage: accountPage, accountPage }' }] },
  { name: '창 — 로그인 없는 창에 세션을 넘김', edits: [{ file: F.lane, find: "  const anon = await browser.newContext({ locale: 'ko-KR' })", replace: "  const anon = await browser.newContext({ storageState: 'session.json', locale: 'ko-KR' })" }] },
  { name: '창 — 차단기 묶음 끔', edits: [{ file: F.guard, find: "export const SHARED_BREAKERS: readonly FailureClass[] = ['FORBIDDEN', 'RATE_LIMIT']", replace: 'export const SHARED_BREAKERS: readonly FailureClass[] = []' }] },
  { name: '창 — 다른 창 상태를 넘기지 않음', edits: [{ file: F.store, find: '      sibling,\n', replace: '' }] },
  { name: '창 — 목록 막힘 대체 끔', edits: [{ file: F.lane, find: '    blocked = anonymousBlockOf(e)', replace: '    blocked = null' }] },
  { name: '창 — 보내기 전 거절(열린 차단기)도 대체', edits: [{ file: F.lane, find: "e.phase === 'response' && (e.blockedBy === 'FORBIDDEN'", replace: "(e.blockedBy === 'FORBIDDEN'" }] },
  { name: '창 — 목록 장부를 계정 장부로', edits: [{ file: F.lane, find: '    anon = await readPages(d.listPage, early, listSourceIdOf(d.cafe.id), mark, window)', replace: '    anon = await readPages(d.listPage, early, sourceIdOf(d.cafe.id), mark, window)' }] },
  { name: '창 — 목록 창이 계정 합을 본다(계정 300 이면 목록도 막힘)', edits: [{ file: F.store, find: '      ...(isSourceId(source) ? { accountUsedToday: accountUsedToday(now, { [source]: state }) } : {}),', replace: '      accountUsedToday: accountUsedToday(now, { [source]: state }),' }] },
  // ⑤ 인기글 없음
  { name: '인기글 — 수집기에 인기글 주소', edits: [{ file: F.lane, find: "/** 🔴 글 · 목록 대신 네이버 로그인 화면이 열렸다", replace: "export const POPULAR = 'popular'\n/** 🔴 글 · 목록 대신 네이버 로그인 화면이 열렸다" }] },
  // ⑥ A
  { name: 'A — 사진 1+ · 30자 미만(imageOnly) 끔', edits: [{ file: F.safety, find: "  if (imageOnly || (hasPhoto && flags.includes('imageLikelyBody'))) {", replace: "  if ((hasPhoto && flags.includes('imageLikelyBody'))) {" }] },
  { name: 'A — imageLikelyBody 를 사진 수와 무관하게(옛 규칙)', edits: [{ file: F.safety, find: "(hasPhoto && flags.includes('imageLikelyBody'))", replace: "flags.includes('imageLikelyBody')" }] },
  { name: 'A — imageLikelyBody 를 아예 안 봄', edits: [{ file: F.safety, find: "  if (imageOnly || (hasPhoto && flags.includes('imageLikelyBody'))) {", replace: '  if (imageOnly) {' }] },
  { name: 'A — 낱말 규칙 되살림(이 사진 · 이미지 · 글씨체)', edits: [{ file: F.safety, find: "  if (imageOnly || (hasPhoto && flags.includes('imageLikelyBody'))) {", replace: "  if (imageOnly || (hasPhoto && flags.includes('imageLikelyBody')) || /이 ?사진|이미지|글씨체/.test(`${title} ${body}`)) {" }] },
  // ⑦ 공지 줄
  { name: '공지 — 해시 이어 쓰기 끔', edits: [{ file: F.collector, find: '      try { writeJsonAtomic(noticeBookPath, noticeStrip.book) } catch (e) {', replace: '      try { void noticeBookPath } catch (e) {' }] },
  { name: '공지 — 배운 해시를 보지 않음', edits: [{ file: F.notice, find: '  const learnedHashes = new Set(kept.filter(learned).map((e) => e.hash))', replace: '  const learnedHashes = new Set<string>()' }] },
  { name: '공지 — 한 회차 학습', edits: [{ file: F.notice, find: 'export const NOTICE_HASH_LEARN_RUNS = 2', replace: 'export const NOTICE_HASH_LEARN_RUNS = 1' }] },
  { name: '공지 — 공백 종류 맞추기 끔', edits: [{ file: F.notice, find: ".replace(/\\s+/g, ' ').trim()", replace: '.trim()' }] },
  { name: '공지 — 30일 지움 끔', edits: [{ file: F.notice, find: '  const kept = (book ?? emptyNoticeBook()).entries.filter((e) => ctx.now.getTime() - Date.parse(e.lastSeen) <= ttlMs)', replace: '  const kept = (book ?? emptyNoticeBook()).entries' }] },
  { name: '공지 — 장부에 줄 글자를 남김', edits: [{ file: F.notice, find: '    if (e === undefined) { byHash.set(h, { hash: h, runs: [ctx.runId], firstSeen: nowIso, lastSeen: nowIso }); continue }', replace: '    if (e === undefined) { byHash.set(h, { hash: h, runs: [ctx.runId], firstSeen: nowIso, lastSeen: nowIso, line: key } as NoticeHashEntry); continue }' }] },
  // ⑧ 되돌림
  { name: '되돌림 — newest 에서 로그인 없는 창 사용', edits: [{ file: F.lane, find: "  if (input.selection === 'newest') return { listPage: accountPage, accountPage }\n", replace: '' }] },
  { name: '되돌림 — newest 주소에 size=50', edits: [{ file: F.table, find: "      pageSize: null, listContext: 'account', listOnAccount: true,", replace: "      pageSize: EARLY_LIST_PAGE_SIZE, listContext: 'account', listOnAccount: true," }] },
  { name: '되돌림 — newest 도 회원 확인을 목록 뒤로', edits: [{ file: F.lane, find: "  if (d.selection === 'newest') {\n    await d.memberCheck()\n    const mark = d.markOf(newest)\n", replace: "  if (d.selection === 'newest') {\n    const mark = d.markOf(newest)\n" }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
/** 🔴 강제 종료 대비 백업 — 앞 실행이 남긴 백업이 있으면 그것으로 먼저 되돌린 뒤 시작한다 */
const BACKUP = join(tmpdir(), `crawl2-mutation-backup-${createHash('sha256').update(ROOT).digest('hex').slice(0, 12)}`)
if (existsSync(BACKUP)) {
  for (const f of files) {
    const b = join(BACKUP, f.replace(/\//g, '__'))
    if (existsSync(b)) writeFileSync(join(ROOT, f), readFileSync(b, 'utf-8'), 'utf-8')
  }
  console.log(`  ⚠️ 앞 실행이 남긴 백업으로 원본을 되돌렸다 — ${BACKUP}`)
}
mkdirSync(BACKUP, { recursive: true })
for (const f of files) writeFileSync(join(BACKUP, f.replace(/\//g, '__')), readFileSync(join(ROOT, f), 'utf-8'), 'utf-8')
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
if (restored) rmSync(BACKUP, { recursive: true, force: true })
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 해시 복원 ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
