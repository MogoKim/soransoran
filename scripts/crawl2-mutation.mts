#!/usr/bin/env tsx
/**
 * 🔴 **수집 재설계 변이 하네스**(12-05 · 지시서 2판 §3 · 2026-12-12 A 고르는 한 줄) — 방어 하나를 지운 판마다 `crawl2-check` 가 FAIL 해야 한다.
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
  // ① 후보 창 · 쪽 규칙(2026-12-12 A — 「지금 − N」 하나)
  { name: '창 — N 비교를 지운다(시각만 알면 창 안)', edits: [{ file: F.table, find: '  return span !== null && withinEligibilityWindow(span.youngestMs, listedAtMs)', replace: '  return span !== null' }] },
  { name: '창 — 날짜만 줄을 이른 끝(그날 00:00)으로 잰다', edits: [{ file: F.table, find: 'withinEligibilityWindow(span.youngestMs, listedAtMs)', replace: 'withinEligibilityWindow(span.oldestMs, listedAtMs)' }] },
  { name: '창 — 끝을 닫는다(쓴 지 정확히 N 도 안)', edits: [{ file: F.table, find: 'withinEligibilityWindow(span.youngestMs, listedAtMs)', replace: 'listedAtMs - span.youngestMs <= 3 * 3_600_000' }] },
  { name: '창 — 날짜만 줄의 구간을 버린다', edits: [{ file: F.table, find: '    window: r.sourcePostedDay === null ? null : postedWindowOfKstDay(r.sourcePostedDay),', replace: '    window: null,' }] },
  { name: '창 — 날짜만 줄의 어린 끝을 목록 시각에서 닫지 않는다', edits: [{ file: F.table, find: '    seenAtMs: listedAtMs,', replace: '    seenAtMs: Number.POSITIVE_INFINITY,' }] },
  { name: '창 — 고정 글을 창 안으로', edits: [{ file: F.table, find: '  if (r.sourcePinned === true) return false\n', replace: '' }] },
  { name: '쪽 — 한 줄이라도 창 안이면 다음 쪽(every → some)', edits: [{ file: F.table, find: '  return rows.every((r) => inCandidateWindow(r, input.listedAtMs))', replace: '  return rows.some((r) => inCandidateWindow(r, input.listedAtMs))' }] },
  { name: '쪽 — 고정 글도 쪽 판정에 넣는다', edits: [{ file: F.table, find: '  const rows = input.pageRows.filter((r) => r.sourcePinned !== true)', replace: '  const rows = input.pageRows' }] },
  { name: '쪽 — 쪽 상한을 보지 않는다', edits: [{ file: F.table, find: '  if (input.page >= input.maxPages) return false\n', replace: '' }] },
  { name: '쪽 — 목록 단계가 쪽 규칙을 부르지 않는다(늘 1쪽)', edits: [{ file: F.lane, find: '      if (!readNextPage({ pageRows: read.items.map(d.timingOf), page: p, maxPages: lane.maxListPages, listedAtMs: d.now().getTime() })) break', replace: '      break' }] },
  // ② 고르는 한 줄
  { name: '고르기 — 댓글 0 도 후보', edits: [{ file: F.table, find: '!(r.commentCount >= 1)', replace: '!(r.commentCount >= 0)' }] },
  { name: '고르기 — 댓글 못 읽음(null)을 후보로', edits: [{ file: F.table, find: 'if (r.commentCount === null || !(r.commentCount >= 1)', replace: 'if (r.commentCount !== null && !(r.commentCount >= 1)' }] },
  { name: '앞 목록 — 조건을 지운다(N 안 전부를 바퀴마다 다시 훑는다)', edits: [{ file: F.table, find: '  if (beforePreviousList(r, listedAtMs, previousListedAtMs)) return null\n', replace: '' }] },
  { name: '앞 목록 — 같은 분에 올라온 글을 버린다(같거나 뒤 → 뒤)', edits: [{ file: F.table, find: 'span.youngestMs < Math.floor(previousListedAtMs / MINUTE_MS) * MINUTE_MS', replace: 'span.youngestMs <= Math.floor(previousListedAtMs / MINUTE_MS) * MINUTE_MS' }] },
  { name: '앞 목록 — 분으로 내리지 않는다(같은 분 글을 놓친다)', edits: [{ file: F.table, find: 'Math.floor(previousListedAtMs / MINUTE_MS) * MINUTE_MS', replace: 'previousListedAtMs' }] },
  { name: '앞 목록 — 날짜만 줄을 이른 끝으로 견준다', edits: [{ file: F.table, find: 'span.youngestMs < Math.floor(', replace: 'span.oldestMs < Math.floor(' }] },
  { name: '앞 목록 — 정기 회차가 늘 null 을 넘긴다', edits: [{ file: F.collector, find: '      }, listedAtMs, previousListedAtMs)\n', replace: '      }, listedAtMs, null)\n' }] },
  { name: '고르기 — 순서 점을 구간 가운데가 아니라 어린 끝으로', edits: [{ file: F.table, find: '  return listRowSpanOf(r, listedAtMs)!.orderMs', replace: '  return listRowSpanOf(r, listedAtMs)!.youngestMs' }] },
  { name: '고르기 — 목록에 온 순서 그대로(정본 정렬을 안 봄)', edits: [{ file: F.supply, find: '  const ordered = sortBySourceRank(rows, (r) => ({ reaction: r.reaction, latestAtMs: postedMsOf(r), tieBreak: r.sourceArticleId }))', replace: '  const ordered = [...rows]' }] },
  { name: '고르기 — 정렬 입력에서 반응 자리를 빼먹는다(게시 최신순으로 되돌아감)', edits: [{ file: F.supply, find: '({ reaction: r.reaction, latestAtMs:', replace: '({ latestAtMs:' }] },
  { name: '고르기 — 수집기가 반응 자리를 넘기지 않는다', edits: [{ file: F.collector, find: '        reaction: reactionOf(r),\n', replace: '' }] },
  { name: '고르기 — 게시 시각을 보지 않는다(자리 · 글 번호만)', edits: [{ file: F.supply, find: 'latestAtMs: postedMsOf(r), tieBreak: r.sourceArticleId', replace: 'latestAtMs: null, tieBreak: r.sourceArticleId' }] },
  { name: '고르기 — 수집기가 본문을 역순으로 연다', edits: [{ file: F.collector, find: 'for (const [idx, id] of plan.picked.entries())', replace: 'for (const [idx, id] of [...plan.picked].reverse().entries())' }] },
  { name: '고르기 — 수집기가 못 읽은 댓글 수를 그대로 넘긴다(0 으로 읽힘)', edits: [{ file: F.collector, find: 'commentCount: r.sourceCommentCountRead ? r.sourceCommentCount : null,', replace: 'commentCount: r.sourceCommentCount,' }] },
  { name: '확인 실행 — 실패를 수집기 catch(알림)로 던진다', edits: [{ file: F.collector, find: "    process.exitCode = 1\n  } finally {\n    await browser.close().catch(() => {})", replace: "    throw e\n  } finally {\n    await browser.close().catch(() => {})" }] },
  // ③ 몫
  { name: '몫 — 목록을 계정에 다시 셈', edits: [{ file: F.table, find: "  return s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0\n}", replace: "  return (s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0) + (s as { maxListPages: number }).maxListPages\n}" }] },
  { name: '몫 — 목록 장부를 계정 합에 넣음', edits: [{ file: F.store, find: '  for (const id of SOURCE_IDS) {', replace: "  for (const id of [...SOURCE_IDS, ...SOURCE_IDS.map((x) => x.replace('navercafe:', 'navercafe-list:'))] as SourceId[]) {" }] },
  { name: '몫 — 수집기가 회차 기록에 고르는 방식을 다시 남긴다', edits: [{ file: F.collector, find: 'markRun({ listFallback: phase.listFallback, listPages: phase.pagesRead })', replace: "markRun({ selection: 'early-comments', listFallback: phase.listFallback, listPages: phase.pagesRead })" }] },
  // ④ 로그인 없는 창 · 막힌 회차 대체
  { name: '창 — 목록을 계정 창으로', edits: [{ file: F.lane, find: '  return { listPage: await openAnonymousPage(browser), accountPage }', replace: '  return { listPage: accountPage, accountPage }' }] },
  { name: '창 — 로그인 없는 창에 세션을 넘김', edits: [{ file: F.lane, find: "  const anon = await browser.newContext({ locale: 'ko-KR' })", replace: "  const anon = await browser.newContext({ storageState: 'session.json', locale: 'ko-KR' })" }] },
  { name: '창 — 차단기 묶음 끔', edits: [{ file: F.guard, find: "export const SHARED_BREAKERS: readonly FailureClass[] = ['FORBIDDEN', 'RATE_LIMIT']", replace: 'export const SHARED_BREAKERS: readonly FailureClass[] = []' }] },
  { name: '창 — 다른 창 상태를 넘기지 않음', edits: [{ file: F.store, find: '      sibling,\n', replace: '' }] },
  { name: '창 — 목록 막힘 대체 끔', edits: [{ file: F.lane, find: '    blocked = anonymousBlockOf(e)', replace: '    blocked = null' }] },
  { name: '창 — 보내기 전 거절(열린 차단기)도 대체', edits: [{ file: F.lane, find: "e.phase === 'response' && (e.blockedBy === 'FORBIDDEN'", replace: "(e.blockedBy === 'FORBIDDEN'" }] },
  { name: '창 — 목록 장부를 계정 장부로', edits: [{ file: F.lane, find: '    anon = await readPages(d.listPage, lane, listSourceIdOf(d.cafe.id))', replace: '    anon = await readPages(d.listPage, lane, sourceIdOf(d.cafe.id))' }] },
  { name: '창 — 목록 창이 계정 합을 본다(계정 300 이면 목록도 막힘)', edits: [{ file: F.store, find: '      ...(isSourceId(source) ? { accountUsedToday: accountUsedToday(now, { [source]: state }) } : {}),', replace: '      accountUsedToday: accountUsedToday(now, { [source]: state }),' }] },
  { name: '표의 길 — 목록을 계정 창 · 계정 장부로', edits: [{ file: F.table, find: "    pageSize: LIST_PAGE_SIZE, listContext: 'anonymous', listOnAccount: false,", replace: "    pageSize: LIST_PAGE_SIZE, listContext: 'account', listOnAccount: true," }] },
  { name: '표의 길 — 50줄 쪽을 옛 15줄로', edits: [{ file: F.table, find: 'export const LIST_PAGE_SIZE = 50', replace: 'export const LIST_PAGE_SIZE = 15' }] },
  { name: '대체 — 쪽 상한을 표 그대로(여러 쪽)', edits: [{ file: F.table, find: "  return { ...laneOf(s), maxListPages: 1, listContext: 'account', listOnAccount: true }", replace: "  return { ...laneOf(s), listContext: 'account', listOnAccount: true }" }] },
  { name: '대체 — 옛 전체글 게시판(0)으로', edits: [{ file: F.table, find: "  return { ...laneOf(s), maxListPages: 1, listContext: 'account', listOnAccount: true }", replace: "  return { ...laneOf(s), menuId: '0', maxListPages: 1, listContext: 'account', listOnAccount: true }" }] },
  { name: '대체 — 막힌 로그인 없는 창으로 다시 읽는다', edits: [{ file: F.lane, find: '  const r = await readPages(d.accountPage, fallback, sourceIdOf(d.cafe.id))', replace: '  const r = await readPages(d.listPage, fallback, listSourceIdOf(d.cafe.id))' }] },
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
