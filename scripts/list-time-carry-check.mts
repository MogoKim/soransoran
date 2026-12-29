#!/usr/bin/env tsx
/**
 * 🔴 **앞 목록 시각 이어 받기 검사** (12-07 · Fable 판정 3 조건 11) — `scripts/lib/navercafe-list-carry.mts` 와 수집기 배선.
 *    자정 전 목록에 정확한 시각으로 보인 글이 자정 뒤 목록에 날짜만으로 와도, 같은 글 번호면 그 시각으로 후보 창 · 순서를 잰다
 *    (2026-12-12 A — 날짜만이면 그날 구간의 가운데로 밀리고, 어린 끝으로 창을 재 너무 넓게 들어온다).
 *    실제 함수(`buildCollected` · `pickCandidateOf` · `readNextPage` · `assertNaverCandidate` ·
 *    `thinRowFromCollected` · `postedOfListRow`)를 그대로 부른다. 네트워크 0 · 파일 0 · DB 0.
 *    ⑥ 은 같은 파일이 갖는 후보의 앞 목록(`candidateMarkOf` · 2026-12-29)이다 — 시각 이어 받기와 쓰임이 다르다.
 *    변이 하네스: `scripts/list-time-carry-mutation.mts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CollectRunRecord } from '../src/lib/collect-run-record'
import { inCandidateWindow, pickCandidateOf, readNextPage } from '../src/lib/collect-sources'
import { judgeCollectTerminal } from '../src/lib/naver-member-gate'
import { thinRowFromCollected } from '../src/lib/micro-seed-navercafe-thin'
import { ARTICLE_URL, assertNaverCandidate, buildCollected, type NaverListItem } from './lib/micro-seed-navercafe.mjs'
import { candidateMarkOf, carriedTimeOf, previousListOf, withCarriedTime, type PreviousList } from './lib/navercafe-list-carry.mjs'
import { postedOfListRow } from './lib/source-list-observations.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  🔴 FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const H = 3_600_000
/** KST 날짜 · 시각 → ISO */
const kst = (day: string, hm: string): string => new Date(`${day}T${hm}:00+09:00`).toISOString()
const CAFE = 'remonterrace'
const MENU = '23'

/** 목록 한 줄(원문 라벨 그대로) — 수집기 `readList` 가 내는 모양 */
const item = (id: string, label: string, o: Partial<NaverListItem> = {}): NaverListItem => ({
  sourceArticleId: id, sourceUrl: ARTICLE_URL(CAFE, id), originalTitle: `제목 ${id}`, sourceCommentCount: 3,
  sourcePostedLabel: label, sourceMenuId: MENU, sourceBoardKey: `${CAFE}:${MENU}`, sourcePinned: false, ...o,
})
/** 그 목록 시각에 수집기가 파일에 쓰는 줄 — 🔴 `buildCollected` 를 그대로 지난다 */
const listRow = (i: NaverListItem, listedAt: string, prev: PreviousList | null = null) =>
  withCarriedTime(buildCollected(CAFE, i, '', listedAt, listedAt), prev)
const asRecords = (rows: readonly object[]): Record<string, unknown>[] => JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[]

// ── 앞 목록: 12-07 23:50 KST — 898 은 18:30 · 899 는 22:55 · 900 은 23:10 · 901 은 23:40 ──
const L2350 = kst('2026-12-07', '23:50')
const L0100 = kst('2026-12-08', '01:00')
const L0100_MS = Date.parse(L0100)
/** 고르는 한 줄 — 목록 줄의 댓글은 3(`item` 기본) */
const pickAt = (r: { sourceArticleId: string; sourcePinned?: boolean; sourcePostedAt: string | null; sourcePostedDay: string | null }, atMs = L0100_MS): number | null =>
  pickCandidateOf({ sourceArticleId: r.sourceArticleId, sourcePinned: r.sourcePinned, sourcePostedAt: r.sourcePostedAt, sourcePostedDay: r.sourcePostedDay, commentCount: 3 }, atMs, null)
const prevRows = asRecords([
  listRow(item('898', '18:30'), L2350),
  listRow(item('899', '22:55'), L2350),
  listRow(item('900', '23:10'), L2350),
  listRow(item('901', '23:40'), L2350),
  listRow(item('120', '23:00', { sourcePinned: true, sourceRowLabel: '공지' }), L2350),
])
const prev = previousListOf(prevRows, MENU)
const prev900 = prevRows.find((r) => r.sourceArticleId === '900')!
const pinnedPrev = prevRows.find((r) => r.sourcePinned === true)!

console.log('\n── ① 23:50 에 23:10 으로 보인 글 → 01:00 에 날짜만으로 와도 그 시각으로 후보 창 · 순서를 잰다 ──')
{
  check('앞 목록 = 그 목록을 본 시각 + 고정 글을 뺀 짝', prev !== null && prev.listedAt === L2350 && prev.carry.size === 4, JSON.stringify(prev))
  check('🔴 고정 글은 짝에서 빠진다', prev !== null && !prev.carry.has('120'))
  const raw = buildCollected(CAFE, item('900', '2026.12.07.'), '', L0100, L0100)
  check('전제 — 01:00 목록 줄은 날짜만 안다', raw.sourcePostedAt === null && raw.sourcePostedDay === '2026-12-07')
  check('전제 — 이어 받지 않으면 순서 점이 그날 구간 가운데(12-07 12:00)로 밀린다', pickAt(raw) === Date.parse(kst('2026-12-07', '12:00')), String(pickAt(raw)))
  const row = withCarriedTime(raw, prev)
  check('🔴 이어 받은 시각 = 앞 목록이 23:10 으로 본 그 시각', row.sourcePostedAt === kst('2026-12-07', '23:10'), String(row.sourcePostedAt))
  check('🔴 출처 칸 = 그 시각을 본 목록의 시각(23:50)', row.sourcePostedAtCarriedFrom === L2350, String(row.sourcePostedAtCarriedFrom))
  check('이어 받은 줄은 날짜 칸을 비운다(정확한 시각을 아는 줄) · 원문 라벨은 그대로', row.sourcePostedDay === null && row.sourcePostedLabel === '2026.12.07.')
  check('🔴 후보 · 순서 점 = 이어 받은 시각(구간 가운데가 아니다)', pickAt(row) === Date.parse(kst('2026-12-07', '23:10')), String(pickAt(row)))
  check('「새 글」 하한 칸은 없다(옛 표식 갈래)', !('sourcePostedAfter' in row) && !('sourcePostedAfter' in raw))
  // 🔴 이어 받은 시각이 창도 정한다 — 날짜만이면 어린 끝(00:00)으로 재 1h 라 들어오지만, 실제로는 18:30 글이라 6.5h 다
  const rawOld = buildCollected(CAFE, item('898', '2026.12.07.'), '', L0100, L0100)
  const old = withCarriedTime(rawOld, prev)
  check('🔴 23:50 에 18:30 으로 보인 글은 01:00 에 쓴 지 6.5h → 후보 아님(날짜만이면 후보로 잘못 들어온다)',
    old.sourcePostedAt === kst('2026-12-07', '18:30') && pickAt(old) === null && pickAt(rawOld) !== null, `${old.sourcePostedAt} · ${pickAt(rawOld)}`)
  check('🔴 쪽 규칙도 같은 시각으로 본다 — 이어 받은 18:30 줄이 있는 쪽은 멈추고 · 날짜만 줄이면 다음 쪽 · 23:10 줄은 다음 쪽',
    !readNextPage({ pageRows: [old], page: 1, maxPages: 3, listedAtMs: L0100_MS })
      && readNextPage({ pageRows: [rawOld], page: 1, maxPages: 3, listedAtMs: L0100_MS })
      && readNextPage({ pageRows: [row], page: 1, maxPages: 3, listedAtMs: L0100_MS }))
  const other = withCarriedTime(buildCollected(CAFE, item('899', '2026.12.07.'), '', L0100, L0100), prev)
  check('🔴 짝은 글 번호 — 899 는 899 의 시각(22:55)을 받는다', other.sourcePostedAt === kst('2026-12-07', '22:55'), String(other.sourcePostedAt))
  const young = withCarriedTime(buildCollected(CAFE, item('901', '2026.12.07.'), '', L0100, L0100), prev)
  check('23:40 글은 01:00 에 1h 20m — 후보 · 순서 점 23:40', pickAt(young) === Date.parse(kst('2026-12-07', '23:40')), String(pickAt(young)))

  // 소비자 끝까지 — 본문 행 계약 · 얇은 행 · 목록 관측
  const body = withCarriedTime(buildCollected(CAFE, item('900', '2026.12.07.'), '본문'.repeat(60), kst('2026-12-08', '01:03'), L0100), prev)
  check('🔴 이어 받은 본문 행이 수집 계약(assertNaverCandidate)을 지난다',
    (() => { try { assertNaverCandidate(body); return true } catch (e) { console.log(`     ${String(e)}`); return false } })())
  const thin = thinRowFromCollected({
    collected: body, maskedBody: '본문', bodyHeadChars: 2, axis: 'life', safetyVerdict: 'pass', safetyReasons: [],
    reason: 'test', runId: '20261207-160000', fetchedAt: kst('2026-12-08', '01:03'),
  }) as unknown as Record<string, unknown>
  check('🔴 얇은 행(공급 입력)의 게시 시각 = 이어 받은 시각', thin.sourcePostedAt === kst('2026-12-07', '23:10'), String(thin.sourcePostedAt))
  const obs = postedOfListRow(asRecords([row])[0]!, 'navercafe-run', L0100)
  check('목록 관측은 그 목록이 본 그대로(날짜만) — 이어 받은 시각을 관측으로 바꾸지 않는다',
    obs.postedAt === null && obs.postedWindow !== null, JSON.stringify(obs))
}

console.log('\n── ② 앞 목록 없음 · 다른 게시판 · 깨진 파일 → 이어 받기 0(옛 동작) ──')
{
  const raw = buildCollected(CAFE, item('900', '2026.12.07.'), '', L0100, L0100)
  const none = withCarriedTime(raw, null)
  check('앞 목록 없음 → 줄 그대로 · 출처 칸 null', none.sourcePostedAt === null && none.sourcePostedDay === '2026-12-07' && none.sourcePostedAtCarriedFrom === null)
  check('앞 목록 없음 → 날짜 구간으로 잰다 — 후보(어린 끝 00:00 에서 1h) · 순서 점은 구간 가운데', pickAt(none) === Date.parse(kst('2026-12-07', '12:00')))
  check('🔴 일반 글이 없는(고정 글뿐인) 파일 → 앞 목록 없음', previousListOf(asRecords([pinnedPrev]), MENU) === null && pinnedPrev.sourcePinned === true)
  check('🔴 다른 게시판 파일 → 앞 목록 없음', previousListOf(prevRows, '99') === null)
  const mixed = asRecords([listRow(item('900', '23:10', { sourceMenuId: '99' }), L2350), listRow(item('880', '22:00'), L2350)])
  const pm = previousListOf(mixed, MENU)
  check('🔴 같은 파일의 다른 게시판 줄은 짝이 아니다', pm !== null && !pm.carry.has('900') && withCarriedTime(raw, pm).sourcePostedAt === null)
  check('빈 파일 → 앞 목록 없음', previousListOf([], MENU) === null)
  // 대조군 — 같은 한 줄 파일이 멀쩡하면 이어 받는다(아래 「안 받는다」 검사가 빈 짝 때문에 참이 되지 않는다)
  check('대조 — 900 한 줄 파일이 멀쩡하면 23:10 을 이어 받는다', withCarriedTime(raw, previousListOf(asRecords([prev900]), MENU)).sourcePostedAt === kst('2026-12-07', '23:10'))
  const broken = asRecords([{ ...prev900, sourcePostedAt: '어제 밤' }])
  check('깨진 시각 칸 → 이어 받지 않는다', withCarriedTime(raw, previousListOf(broken, MENU)).sourcePostedAt === null)
  const noListed = asRecords([{ ...prev900, sourceListedAt: 'x' }])
  check('목록 시각이 깨진 파일 → 앞 목록 없음', previousListOf(noListed, MENU) === null)
  // 옛 수집기(10-13 전)는 날짜 라벨을 그날 00:00 으로 지어 넣었다 — 그 값은 앞 목록이 본 시각이 아니다
  const legacy = asRecords([{ ...prev900, sourcePostedLabel: '2026.12.07.', sourcePostedAt: kst('2026-12-07', '00:00'), sourcePostedDay: null }])
  check('🔴 날짜 라벨에 지어 넣은 00:00(옛 수집기)은 이어 받지 않는다', withCarriedTime(raw, previousListOf(legacy, MENU)).sourcePostedAt === null)
}

console.log('\n── ③ 번호 불일치 · 날짜 어긋남 · 이미 정확한 시각 ──')
{
  const only901 = previousListOf(asRecords([listRow(item('901', '23:10'), L2350)]), MENU)
  const r900 = buildCollected(CAFE, item('900', '2026.12.07.'), '', L0100, L0100)
  check('🔴 번호가 다르면 이어 받지 않는다(제목 · 자리 · 순서로 짝짓지 않는다)',
    carriedTimeOf(r900, only901) === null && withCarriedTime(r900, only901).sourcePostedAt === null)
  const sameTitle = previousListOf(asRecords([listRow(item('777', '23:10', { originalTitle: '제목 900' }), L2350)]), MENU)
  check('🔴 같은 제목이어도 번호가 다르면 이어 받지 않는다', withCarriedTime(r900, sameTitle).sourcePostedAt === null)
  const wrongDay = buildCollected(CAFE, item('900', '2026.12.06.'), '', L0100, L0100)
  check('🔴 앞 목록 시각의 날짜(12-07)와 이 줄의 날짜(12-06)가 다르면 이어 받지 않는다', withCarriedTime(wrongDay, prev).sourcePostedAt === null)
  const exact = buildCollected(CAFE, item('900', '00:30'), '', L0100, L0100)
  const kept = withCarriedTime(exact, prev)
  check('🔴 이미 정확한 시각인 줄은 덮어쓰지 않는다', kept.sourcePostedAt === kst('2026-12-08', '00:30') && kept.sourcePostedAtCarriedFrom === null, String(kept.sourcePostedAt))
}

console.log('\n── ④ 다음 바퀴로 이어진다 — 처음 본 목록을 가리킨다 ──')
{
  const L0400 = kst('2026-12-08', '04:00')
  const rows0100 = asRecords([listRow(item('900', '2026.12.07.'), L0100, prev), listRow(item('950', '00:20'), L0100, prev)])
  const p0100 = previousListOf(rows0100, MENU)
  const r = withCarriedTime(buildCollected(CAFE, item('900', '2026.12.07.'), '', L0400, L0400), p0100)
  check('🔴 01:00 에 이어 받은 시각을 04:00 이 다시 받는다 · 출처는 처음 본 23:50 목록',
    r.sourcePostedAt === kst('2026-12-07', '23:10') && r.sourcePostedAtCarriedFrom === L2350, `${r.sourcePostedAt} · ${r.sourcePostedAtCarriedFrom}`)
  const r950 = withCarriedTime(buildCollected(CAFE, item('950', '2026.12.08.'), '', kst('2026-12-09', '01:00'), kst('2026-12-09', '01:00')), p0100)
  check('라벨이 정확한 시각이던 줄의 출처는 그 목록(01:00)', r950.sourcePostedAt === kst('2026-12-08', '00:20') && r950.sourcePostedAtCarriedFrom === L0100)
}

console.log('\n── ⑤ 수집기 배선 — 목록 행 · 본문 행 · 쪽 규칙 · 확인 실행이 같은 이어 받기를 지난다 ──')
{
  const C = readFileSync(join(import.meta.dirname, 'micro-seed-collect-navercafe.mts'), 'utf-8')
  const count = (s: string): number => C.split(s).length - 1
  check('🔴 목록 행 · 본문 행은 `rowOf` 하나를 지난다 — rowOf 가 이어 받는다',
    count('withCarriedTime(buildCollected(CAFE_ID, i, body, capturedAtIso, listedAtIso), previousListFor(i.sourceMenuId))') === 1
      && count("const rawRows = items.map((i) => rowOf(i, '', listedAtIso))") === 1
      && count('const row = rowOf(known.get(id)!, body, new Date().toISOString())') === 1
      && count('buildCollected(CAFE_ID') === 1)
  // 앞 목록 시각은 2026-12-29 부터 후보의 시작점이다(⑥). 2026-12-12 에 지운 숫자 넷은 그대로 지운 채다 — 이름과 동작을 둘 다 본다.
  const SOURCES = readFileSync(join(import.meta.dirname, '../src/lib/collect-sources.ts'), 'utf-8')
  const CARRY = readFileSync(join(import.meta.dirname, 'lib/navercafe-list-carry.mts'), 'utf-8')
  check('🔴 12-12 에 지운 숫자 넷(겹침 1h · 최소 나이 · 최대 창 · 글 번호 표식)의 이름이 수집기 · 판정 · 앞 목록 파일에 없다',
    [C, SOURCES, CARRY].every((t) => !/EARLY_MARK_OVERLAP_MS|EARLY_MIN_AGE_MS|EARLY_WINDOW_\w+|maxCycleGapMinutes|maxArticleId|ListMark|listMarkOf|isNewSince|candidateWindowOf|earlyCandidateOf|postedAfterOf|sourcePostedAfter|prevMark|\.mark\b/.test(t)))
  const nowMs = Date.parse(kst('2026-12-08', '14:00'))
  const at = (id: string, hm: string, prevHm: string | null): boolean => pickCandidateOf(
    { sourceArticleId: id, sourcePostedAt: kst('2026-12-08', hm), sourcePostedDay: null, commentCount: 1 }, nowMs,
    prevHm === null ? null : Date.parse(kst('2026-12-08', prevHm))) !== null
  check('🔴 그 넷이 동작으로도 없다 — 앞 목록 1분 전 글은 밖(겹침 0) · 쓴 지 1분 글은 안(최소 나이 0) · 앞 목록이 없으면 N 끝까지(따로 둔 최대 창 0) · 번호가 작아도 뒤에 쓴 글은 안(번호를 안 본다)',
    !at('9', '12:59', '13:00') && at('9', '13:59', '13:00') && at('9', '11:01', null) && at('1', '13:00', '13:00'))
  check('🔴 쪽 규칙(timingOf)도 이어 받는다',
    count('const timingOf = (i: NaverListItem): ListRowTiming => withCarriedTime({') === 1
      && count('}, previousListFor(i.sourceMenuId))') === 1
      && count('      timingOf, memberCheck,') === 1)
  check('🔴 확인 실행(--list-probe)도 같은 이어 받기로 센다', count('const timed = items.map((i) => withCarriedTime({') === 1 && count('}, prev))') === 1)
  check('🔴 이어 받을 앞 목록은 파일 하나에서 · 회차마다 한 번', count('const prev = rows === null ? null : previousListOf(rows, menuId)') === 1
    && count('if (!previousLists.has(menuId)) previousLists.set(menuId, readPreviousList(menuId))') === 1)
  check('옛 표식 함수(readPreviousMark)는 남지 않았다', count('readPreviousMark') === 0)
}

console.log('\n── ⑥ 후보의 앞 목록 — 본문 단계를 정상으로 끝낸 정기 회차의 목록 시각만 쓴다(2026-12-29) ──')
{
  const D = '2026-12-08'
  const NOW = Date.parse(kst(D, '14:00'))
  const run = (hm: string, o: Partial<CollectRunRecord> = {}): CollectRunRecord => ({
    runId: `R${hm}`, source: 'navercafe:x', trigger: 'schedule', mode: 'detail', status: 'ok',
    startedAt: kst(D, hm), endedAt: kst(D, hm), code: null, listRows: 50, detailRequests: 5, bodyRows: 5, thinRows: 4,
    skippedSeen: 0, repeatedRows: 0, newUniqueThinRows: 4, listFallback: null, ...o,
  })
  /** 회차 → 그 회차의 목록 파일 줄. 목록은 시작 2분 뒤에 봤다 */
  const listedOf = (hm: string): string => new Date(Date.parse(kst(D, hm)) + 2 * 60_000).toISOString()
  const readRows = (runId: string): Record<string, unknown>[] | null => asRecords([listRow(item('700', '09:00'), listedOf(runId.slice(1)))])
  const mark = (runs: CollectRunRecord[], o: Partial<Parameters<typeof candidateMarkOf>[0]> = {}): number | null =>
    candidateMarkOf({ runs, menuId: MENU, nowMs: NOW, emptyBodyStop: 2, readRows, ...o })
  const M12 = Date.parse(listedOf('12:00'))
  const M13 = Date.parse(listedOf('13:00'))
  check('가장 최근 정상 정기 회차의 목록 시각이다(회차 시작이 아니라 목록을 본 시각) · 기록 순서와 무관하다',
    mark([run('12:00'), run('13:00')]) === M13 && mark([run('13:00'), run('12:00')]) === M13)
  check('🔴 반례 ② 회차 기록이 없으면 null — 후보는 N 이다', mark([]) === null)
  check('🔴 반례 ③ N 보다 오래된 회차는 앞 목록이 아니다 — 11:00(정확히 N)은 null · 11:01 은 쓴다',
    mark([run('11:00')]) === null && mark([run('11:01')]) === Date.parse(listedOf('11:01')))
  check('🔴 반례 ⑥ 앞 회차가 마감에 걸렸으면 그 앞 정상 회차를 쓴다 · 남긴 글 0 은 정상이다',
    mark([run('12:00'), run('13:00', { deadlineLeft: 3 })]) === M12 && mark([run('12:00'), run('13:00', { deadlineLeft: 0 })]) === M13)
  check('🔴 반례 ⑥ 앞 회차가 막혔으면(403 · 429 · 로그인 화면 = 실패) 쓰지 않는다 · 도는 중인 회차(자기 자신)도 아니다',
    mark([run('12:00'), run('13:00', { status: 'failed', code: 'LOGIN_WALL' })]) === M12
      && mark([run('12:00'), run('13:00', { status: 'started', endedAt: null })]) === M12)
  check('🔴 반례 ⑥ 본문이 연달아 비어 멈췄을 수 있는 회차(못 읽음 2)는 쓰지 않는다 · 1편은 멈춤이 아니다',
    mark([run('12:00'), run('13:00', { bodyRows: 3 })]) === M12 && mark([run('12:00'), run('13:00', { bodyRows: 4 })]) === M13)
  check('🔴 반례 ⑦ 앞 회차가 계정 창 1쪽 대체였으면 쓰지 않는다', mark([run('12:00'), run('13:00', { listFallback: 'LIST_ANON_BLOCKED' })]) === M12)
  check('🔴 손 실행 · 목록만 본 회차는 앞 목록이 아니다',
    mark([run('12:00'), run('13:00', { trigger: 'manual' })]) === M12 && mark([run('12:00'), run('13:00', { mode: 'scout' })]) === M12)
  check('목록 파일이 없거나 다른 게시판이면 그 앞 회차를 본다',
    mark([run('12:00'), run('13:00')], { readRows: (id) => (id === 'R13:00' ? null : readRows(id)) }) === M12
      && mark([run('12:00')], { menuId: '999' }) === null)
  check('🔴 반례 ⑪ 후보가 0 인 바퀴는 정상 종료다 — 상세 0 · 본문 0 은 실패가 아니고, 그 목록이 다음 바퀴의 앞 목록이 된다',
    judgeCollectTerminal({ memberGateId: null, detailRequests: 0, bodyRows: 0 }) === null
      && mark([run('12:00'), run('13:00', { candidateCount: 0, detailRequests: 0, bodyRows: 0, thinRows: 0, newUniqueThinRows: 0 })]) === M13)

  // 반례 ⑩ — 확인 실행은 네트워크라 여기서 못 돈다. 두 자리가 같은 함수 · 같은 인자를 쓰는 것을 원문으로 못 박는다
  const C = readFileSync(join(import.meta.dirname, 'micro-seed-collect-navercafe.mts'), 'utf-8')
  const count = (s: string): number => C.split(s).length - 1
  check('🔴 반례 ⑩ 정기 회차와 --list-probe 가 같은 앞 목록 시각을 고르는 한 줄에 넘긴다(그래서 후보 수가 같다)',
    count('const previousListedAtMs = candidateMarkFor(lane.menuId, listedAtMs)') === 1
      && count('const previousListedAtMs = candidateMarkFor(lane.menuId, listedAt.getTime())') === 1
      && count('      }, listedAtMs, previousListedAtMs)\n') === 1
      && count('listedAt.getTime(), previousListedAtMs) !== null') === 1
      && count('pickCandidateOf(') === 2)
  check('🔴 회차 기록은 이 카페의 정기 장부에서 · 목록 파일은 그 회차의 이름으로 읽는다 · 이어 받기(`previousListFor`)와 섞지 않는다',
    count('runs: readRunRecords(GUARD_SOURCE), menuId, nowMs, emptyBodyStop: EMPTY_BODY_STOP,') === 1
      && count("readRows: (runId) => readListRows(runOutputPath(CAFE_ID, runId, 'list')),") === 1)
  check('🔴 쪽 넘김 · 후보의 바깥 창은 앞 목록을 받지 않는다(반례 ④)', readNextPage.length === 1 && inCandidateWindow.length === 2)
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} 앞 목록 시각 이어 받기 — ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
