#!/usr/bin/env tsx
/**
 * 🔴 **앞 목록 시각 이어 받기 검사** (12-07 · Fable 판정 3 조건 11) — `scripts/lib/navercafe-list-carry.mts` 와 수집기 배선.
 *    자정 전 목록에 정확한 시각으로 보인 글이 자정 뒤 목록에 날짜만으로 와도, 같은 글 번호면 그 시각으로 후보 · 나이를 잰다.
 *    실제 함수(`buildCollected` · `earlyCandidateOf` · `candidateWindowOf` · `readNextPage` · `assertNaverCandidate` ·
 *    `thinRowFromCollected` · `postedOfListRow`)를 그대로 부른다. 네트워크 0 · 파일 0 · DB 0.
 *    변이 하네스: `scripts/list-time-carry-mutation.mts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { candidateWindowOf, earlyCandidateOf, postedAfterOf, readNextPage } from '../src/lib/collect-sources'
import { thinRowFromCollected } from '../src/lib/micro-seed-navercafe-thin'
import { ARTICLE_URL, assertNaverCandidate, buildCollected, type NaverListItem } from './lib/micro-seed-navercafe.mjs'
import { carriedTimeOf, previousListOf, withCarriedTime, type PreviousList } from './lib/navercafe-list-carry.mjs'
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

// ── 앞 목록: 12-07 23:50 KST — 899 는 22:55 · 900 은 23:10 · 901 은 23:40(쓴 지 1h 미만이라 그때 후보가 아니었다) ──
const L2350 = kst('2026-12-07', '23:50')
const L0100 = kst('2026-12-08', '01:00')
const prevRows = asRecords([
  listRow(item('899', '22:55'), L2350),
  listRow(item('900', '23:10'), L2350),
  listRow(item('901', '23:40'), L2350),
  listRow(item('120', '2026.01.02.', { sourcePinned: true, sourceRowLabel: '공지' }), L2350),
])
const prev = previousListOf(prevRows, MENU)

console.log('\n── ① 23:50 에 23:10 으로 보인 글 → 01:00 에 날짜만으로 와도 후보 · 나이 1h 50m ──')
{
  check('앞 목록 표식은 고정 글을 뺀 가장 큰 번호 · 그 목록 시각(옛 표식과 같다)',
    prev !== null && prev.mark.maxArticleId === 901 && prev.mark.listedAt === L2350, JSON.stringify(prev?.mark))
  check('🔴 고정 글은 짝에서 빠진다', prev !== null && !prev.carry.has('120'))
  const raw = buildCollected(CAFE, item('900', '2026.12.07.'), '', L0100, L0100)
  check('전제 — 01:00 목록 줄은 날짜만 안다', raw.sourcePostedAt === null && raw.sourcePostedDay === '2026-12-07')
  const w = candidateWindowOf(new Date(L0100), prev!.mark)
  check('전제 — 이어 받지 않으면 후보가 아니다(옛 동작 · 12-07 실측 「후보 0」)', earlyCandidateOf(raw, w) === null)
  const row = withCarriedTime(raw, prev)
  check('🔴 이어 받은 시각 = 앞 목록이 23:10 으로 본 그 시각', row.sourcePostedAt === kst('2026-12-07', '23:10'), String(row.sourcePostedAt))
  check('🔴 출처 칸 = 그 시각을 본 목록의 시각(23:50)', row.sourcePostedAtCarriedFrom === L2350, String(row.sourcePostedAtCarriedFrom))
  check('이어 받은 줄은 날짜 칸을 비운다(정확한 시각을 아는 줄) · 원문 라벨은 그대로', row.sourcePostedDay === null && row.sourcePostedLabel === '2026.12.07.')
  const c = earlyCandidateOf(row, w)
  check('🔴 후보다', c !== null)
  check('🔴 나이 1h 50m(정확한 시각과 같은 식 — 구간 가운데가 아니다)', c !== null && Math.abs(c.ageHours - (110 / 60)) < 1e-9, String(c?.ageHours))
  check('🔴 순위 시각(postedMs) = 이어 받은 시각', c !== null && c.postedMs === Date.parse(kst('2026-12-07', '23:10')))
  check('「새 글」 하한은 붙지 않는다(앞 목록에 있던 글)', postedAfterOf(row, prev!.mark) === null)
  check('🔴 쪽 규칙도 같은 시각으로 본다 — 이어 받은 줄만 있는 쪽은 다음 쪽을 읽는다',
    readNextPage({ pageRows: [row], mark: prev!.mark, page: 1, maxPages: 3, selection: 'early-comments', window: w })
      && !readNextPage({ pageRows: [raw], mark: prev!.mark, page: 1, maxPages: 3, selection: 'early-comments', window: w }))
  const other = withCarriedTime(buildCollected(CAFE, item('899', '2026.12.07.'), '', L0100, L0100), prev)
  check('🔴 짝은 글 번호 — 899 는 899 의 시각(22:55)을 받는다', other.sourcePostedAt === kst('2026-12-07', '22:55'), String(other.sourcePostedAt))
  const young = withCarriedTime(buildCollected(CAFE, item('901', '2026.12.07.'), '', L0100, L0100), prev)
  const cy = earlyCandidateOf(young, w)
  check('23:40 글은 01:00 에 1h 20m — 후보', cy !== null && Math.abs(cy.ageHours - (80 / 60)) < 1e-9, String(cy?.ageHours))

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
  check('앞 목록 없음 → 후보 아님(옛 동작)', earlyCandidateOf(none, candidateWindowOf(new Date(L0100), null)) === null)
  check('🔴 다른 게시판 파일 → 앞 목록 없음', previousListOf(prevRows, '99') === null)
  const mixed = asRecords([listRow(item('900', '23:10', { sourceMenuId: '99' }), L2350), listRow(item('880', '22:00'), L2350)])
  const pm = previousListOf(mixed, MENU)
  check('🔴 같은 파일의 다른 게시판 줄은 짝이 아니다', pm !== null && !pm.carry.has('900') && withCarriedTime(raw, pm).sourcePostedAt === null)
  check('빈 파일 → 앞 목록 없음', previousListOf([], MENU) === null)
  const broken = asRecords([{ ...prevRows[1], sourcePostedAt: '어제 밤' }])
  check('깨진 시각 칸 → 이어 받지 않는다', withCarriedTime(raw, previousListOf(broken, MENU)).sourcePostedAt === null)
  const noListed = asRecords([{ ...prevRows[1], sourceListedAt: 'x' }])
  check('목록 시각이 깨진 파일 → 앞 목록 없음(표식도 없다)', previousListOf(noListed, MENU) === null)
  // 옛 수집기(10-13 전)는 날짜 라벨을 그날 00:00 으로 지어 넣었다 — 그 값은 앞 목록이 본 시각이 아니다
  const legacy = asRecords([{ ...prevRows[1], sourcePostedLabel: '2026.12.07.', sourcePostedAt: kst('2026-12-07', '00:00'), sourcePostedDay: null }])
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
      && count("const rawRows = bounded.map((i) => rowOf(i, '', listedAtIso))") === 1
      && count('const row = rowOf(known.get(id)!, body, new Date().toISOString())') === 1
      && count("postedAfterOf(rowOf(i, '', listedAtIso), prevMark)") === 1
      && count('buildCollected(CAFE_ID') === 1)
  check('🔴 쪽 규칙(timingOf)도 이어 받는다 · 표식은 같은 앞 목록에서',
    count('const timingOf = (i: NaverListItem): ListRowTiming => withCarriedTime({') === 1
      && count('}, previousListFor(i.sourceMenuId))') === 1
      && count('markOf: (lane) => previousListFor(lane.menuId)?.mark ?? null') === 1)
  check('🔴 확인 실행(--list-probe)도 같은 이어 받기로 센다', count('const timed = items.map((i) => withCarriedTime({') === 1 && count('}, prev))') === 1)
  check('🔴 앞 목록은 표식과 같은 파일에서 · 회차마다 한 번', count('const prev = previousListOf(rows, menuId)') === 1
    && count('if (!previousLists.has(menuId)) previousLists.set(menuId, readPreviousList(menuId))') === 1)
  check('옛 표식 함수(readPreviousMark)는 남지 않았다', count('readPreviousMark') === 0)
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} 앞 목록 시각 이어 받기 — ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
