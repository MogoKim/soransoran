/**
 * 🔴 **원천 순위 정본 하나 — 검사** (canon §2.3 · 2026-12-28 반응 자리 1순위)
 *
 *    계약: 자격 gate 뒤 **게시 시각을 아는가 → 반응 자리(두 백분위 중 큰 쪽 · 모르거나 날짜만 알면 0.5) → 게시 최신(날짜만 알면 구간 가운데)
 *    → 결정적 열쇠(코드 포인트)**. 수집 시각 · 나이 · velocity 는 순서에 들어오지 않는다. `sourceAge`(기준 시각 − 원문 게시 시각의 이른 끝)는 관측값이다.
 *
 *    ① 생산 경로에 두 번째 비교 구현이 없다 (정적)
 *    ② 정본 정렬이 독립 oracle 과 같다 (무작위)
 *    ③ 결정적 열쇠는 locale 이 아니라 코드 포인트다
 *    ④ 판정이 적는 나이와 정본 나이 계산이 같다 · 판정 rank 의 게시 시각은 증거의 게시 시각(날짜만이면 구간 가운데)이다
 *    ⑤ 발행 후보 줄도 정본 정렬이다 · 게시 시각은 판정과 같은 엄격 판독기로 읽는다 · 묶음 선택과 같은 순서를 낸다
 *    ⑥ workset 이 쓴 순위 순서를 읽기에서 잃지 않는다
 *    ⑦ 11-06 반례 재생 — 판정·생성이 workset 순위를 지키면 영수증 원천이 화자 자리를 얻고 queue 결속이 남는다
 *    ⑧ 판정·생성 러너가 그 순서를 실제로 쓴다 (배선)
 *
 *    🔴 DB · 네트워크 · provider · 파일 write 0. 순수 함수와 소스 텍스트만 본다.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  compareReleaseRank, rankSignalOf, reactionPlaceOf, SAME_DAY_RUN_BUCKET, SOURCE_STATS_METHOD, SOURCE_STATS_METHOD_DAY, sortBySourceRank, sourceRankSignalOf, sourceAgeHoursAt, judgeSlotRelease,
  buildSourceEvidence, postedLowerBoundOf, postedWindowOfKstDay, articleIdHashOf, type ReleaseRank, type SourceRankSignal,
} from '../src/lib/source-slot-release'
import { readWorkset, readRunWorkset, orderByWorksetRank, WORKSET_KIND, WORKSET_VERSION } from '../src/lib/supply-workset'
import { SUPPLY_JIT_CONTRACT, WORKSET_VERSION_JIT } from '../src/lib/supply-intent'
import { sourceIdentityOf } from '../src/lib/source-identity'
import { createAttemptPool } from '../src/lib/content-core/speaker-availability'
import type { AutoRow } from '../src/lib/original-post-auto-publish'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${!ok && detail !== '' ? ` — ${detail}` : ''}`)
}
const H = 3_600_000

/** 결정적 의사 난수 — 같은 seed 면 같은 벌 */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n① 생산 경로의 원천 비교 구현은 정본 하나다')
// ─────────────────────────────────────────────────────────
{
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const files = [
    ...readdirSync('src/lib').filter((f) => f.endsWith('.ts')).map((f) => join('src/lib', f)),
    ...readdirSync('scripts').filter((f) => f.endsWith('.mts')).map((f) => join('scripts', f)),
    ...readdirSync('scripts/lib').filter((f) => f.endsWith('.mts')).map((f) => join('scripts/lib', f)),
  ].filter((f) => !/-(check|mutation)\.mts$/.test(f))
  const defs: string[] = []
  for (const f of files) {
    const body = strip(readFileSync(f, 'utf8'))
    for (const m of body.matchAll(/export function (compare\w*(?:Rank|Row|First)\w*)\s*\(/g)) defs.push(`${f}:${m[1]}`)
  }
  const allowed = new Set(['src/lib/source-slot-release.ts:compareReleaseRank'])
  const extra = defs.filter((d) => !allowed.has(d))
  check('🔴 정본(`compareReleaseRank`) 밖에 원천 비교 함수가 없다', extra.length === 0, extra.join(', '))
  // 🔴 (2026-12-12 M3) 정렬도 하나다 — 생산 경로가 `compareReleaseRank` 로 직접 `.sort` 하지 않는다(정본 정렬 `sortBySourceRank` 만)
  const inlineSorts = files.filter((f) => f !== 'src/lib/source-slot-release.ts')
    .filter((f) => /\.sort\([^)]*compareReleaseRank/.test(strip(readFileSync(f, 'utf8'))))
  check('🔴 생산 경로에 `compareReleaseRank` 로 직접 세우는 정렬이 없다 — 정본 정렬 `sortBySourceRank` 하나', inlineSorts.length === 0, inlineSorts.join(', '))
  const workset = strip(readFileSync('src/lib/supply-workset.ts', 'utf8'))
  check('🔴 공급 묶음 순위는 정본 정렬에 판정 rank 와 원천 열쇠만 넘긴다',
    workset.includes("sortBySourceRank(pool.filter((c) => laneOf(c) !== 'excluded'), (c) => rankSignalOf(c.sk.rank, c.sk.key))"))
  const publish = strip(readFileSync('src/lib/original-post-auto-publish.ts', 'utf8'))
  check('🔴 발행 줄이 시각을 따로 파싱하지 않는다 (`autoRowSourceSignalOf` · `compareAutoRow` 없음)',
    !publish.includes('autoRowSourceSignalOf') && !publish.includes('compareAutoRow'))
  const supply = strip(readFileSync('scripts/lib/micro-seed-supply.mts', 'utf8'))
  check('🔴 수집 목록도 정본 정렬을 쓴다 (`compareFreshFirst` 없음)',
    !supply.includes('compareFreshFirst') && supply.includes('sortBySourceRank('))
  const release = strip(readFileSync('src/lib/source-slot-release.ts', 'utf8'))
  const bodyOf = (head: string): string => {
    const at = release.indexOf(head)
    return at < 0 ? '' : release.slice(at, release.indexOf('\n}', at))
  }
  const canon = bodyOf('function compareSignal')
  check('🔴 판정 순위 비교도 같은 비교 하나로 간다', bodyOf('export function compareReleaseRank').includes('return compareSignal(rankSignalOf(a), rankSignalOf(b))'))
  check('🔴 정본 비교는 locale 비교를 쓰지 않는다', canon.length > 0 && !canon.includes('localeCompare'))
  check('🔴 정본 비교의 성분은 반응 자리 · 게시 시각 · 열쇠 셋뿐이다 — 수집 · 나이 · velocity 성분이 비교에 없다',
    [...new Set([...canon.matchAll(/\b[ab]\.(\w+)/g)].map((m) => m[1]))].sort().join() === 'latestAtMs,reaction,tieBreak', canon)
  const placeDefs = files.filter((f) => /Math\.max\([^)]*(commentsPct|viewsPct)/.test(strip(readFileSync(f, 'utf8'))))
  check('🔴 자리 계산(두 백분위 중 큰 쪽)은 정본 파일 하나에만 있다', placeDefs.join() === 'src/lib/source-slot-release.ts', placeDefs.join())
}

// ─────────────────────────────────────────────────────────
console.log('\n② 정본 정렬 = 독립 oracle (무작위 400벌)')
// ─────────────────────────────────────────────────────────
{
  /** 독립 oracle — 정본 코드를 부르지 않는다: 모르는 시각은 뒤 → 자리 큰 쪽(없으면 0.5) → 시각 최신 → 코드 포인트 */
  const oracle = (a: SourceRankSignal, b: SourceRankSignal): number =>
    (a.latestAtMs === null ? 1 : 0) - (b.latestAtMs === null ? 1 : 0)
    || (b.reaction === undefined ? 0.5 : b.reaction) - (a.reaction === undefined ? 0.5 : a.reaction)
    || (a.latestAtMs === null || b.latestAtMs === null ? 0 : b.latestAtMs - a.latestAtMs)
    || (a.tieBreak < b.tieBreak ? -1 : a.tieBreak > b.tieBreak ? 1 : 0)
  const r = rng(1106)
  let same = 0
  const N = 400
  const base = Date.UTC(2026, 10, 5, 0, 0, 0)
  for (let k = 0; k < N; k += 1) {
    const rows: SourceRankSignal[] = Array.from({ length: 2 + Math.floor(r() * 25) }, (_, i) => ({
      // 자리 — 일부 동률(0.5 포함) · 일부 칸 없음
      ...(r() < 0.3 ? {} : { reaction: Math.floor(r() * 5) / 4 }),
      // 분 단위 시각 · 일부 동률 · 일부 모름
      latestAtMs: r() < 0.15 ? null : base + Math.floor(r() * 6) * 60 * 60_000 + Math.floor(r() * 3) * 60_000,
      tieBreak: `${String.fromCharCode(65 + Math.floor(r() * 3))}${String.fromCharCode(97 + Math.floor(r() * 3))}${i}`,
    }))
    const got = sortBySourceRank(rows, (x) => x).map((x) => x.tieBreak).join()
    const want = [...rows].sort(oracle).map((x) => x.tieBreak).join()
    if (got === want) same += 1
  }
  check('🔴 `sortBySourceRank` 순서가 독립 oracle 과 모든 벌에서 같다', same === N, `${same}/${N}`)
  const reversed = sortBySourceRank([...[1, 2, 3].map((i) => ({ latestAtMs: base + i * H, tieBreak: `t${i}` }))].reverse(), (x) => x)
    .map((x) => x.tieBreak).join()
  check('자리가 없으면 입력 순서와 무관하게 최신이 먼저다', reversed === 't3,t2,t1', reversed)
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 비교 순서 — 시각을 아는가 → 반응 자리 → 게시 최신 → 코드 포인트')
// ─────────────────────────────────────────────────────────
{
  const rank = (tieBreak: string, o: Partial<ReleaseRank> = {}): ReleaseRank =>
    ({ postedAtMs: 1000, ageAtSlotH: 1, commentsPct: 0.5, viewsPct: 0.5, velocity: null, tieBreak, ...o })
  // 'B'(66) < 'a'(97) — locale 비교는 'a' 를 앞에 둔다
  check('🔴 반응 자리 · 게시 시각이 같으면 코드 포인트 순 (`B` < `a`)', compareReleaseRank(rank('B'), rank('a')) < 0)
  check('같은 열쇠면 0', compareReleaseRank(rank('x'), rank('x')) === 0)
  check('🔴 반응 자리가 큰 글이 먼저다 — 더 먼저 게시됐어도 · 열쇠가 뒤여도',
    compareReleaseRank(rank('z', { postedAtMs: 1000, commentsPct: 0.9 }), rank('a', { postedAtMs: 2000, commentsPct: 0.6 })) < 0)
  check('🔴 자리는 두 백분위 중 큰 쪽이다 — 조회만 높아도 댓글만 높은 글과 같은 자리(그다음은 게시 최신)',
    compareReleaseRank(rank('z', { postedAtMs: 2000, commentsPct: 0, viewsPct: 0.9 }), rank('a', { postedAtMs: 1000, commentsPct: 0.9, viewsPct: 0 })) < 0
    && compareReleaseRank(rank('z', { postedAtMs: 1000, commentsPct: 0, viewsPct: 0.9 }), rank('a', { postedAtMs: 2000, commentsPct: 0.8, viewsPct: 0.8 })) < 0)
  check('🔴 자리가 같으면 더 늦게 게시된 글이 먼저다 — 열쇠가 뒤여도', compareReleaseRank(rank('z', { postedAtMs: 2000 }), rank('a')) < 0)
  check('🔴 둘 다 모르면 0.5 — 0.6 뒤 · 0.4 앞 · 0.5 와 같다', (() => {
    const none = rank('m', { commentsPct: null, viewsPct: null })
    return compareReleaseRank(none, rank('m', { commentsPct: 0.6, viewsPct: null })) > 0
      && compareReleaseRank(none, rank('m', { commentsPct: 0.4, viewsPct: null })) < 0
      && compareReleaseRank(none, rank('m')) === 0
  })())
  check('🔴 나이 · velocity 는 순서를 바꾸지 못한다 — 열쇠만 가른다',
    compareReleaseRank(rank('a', { ageAtSlotH: 60 }), rank('b', { ageAtSlotH: 1, velocity: 9 })) < 0)
  check('🔴 게시 시각을 모르면 언제나 뒤다 — 반응 자리가 1 이어도', compareReleaseRank(rank('a', { postedAtMs: null, commentsPct: 1 }), rank('z', { commentsPct: 0, viewsPct: 0 })) > 0)
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 판정이 적는 나이 = 정본 나이 계산 · rank 의 게시 시각 = 증거의 게시 시각')
// ─────────────────────────────────────────────────────────
{
  const postedAt = '2026-11-05T21:22:00.000Z'
  const slot = new Date('2026-11-06T00:00:00.000Z')
  const ev = buildSourceEvidence({
    sourceSite: 'navercafe:fixture', sourceArticleId: 'n1', postedAt,
    capturedAt: '2026-11-05T22:00:00.000Z',
  })
  const v = judgeSlotRelease({
    evidence: ev, slotAt: slot, now: slot, hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: 'n1',
  })
  const lb = postedLowerBoundOf(ev)
  check('🔴 판정 rank 의 ageAtSlotH 는 `sourceAgeHoursAt(게시 이른 끝, 슬롯)` 이다',
    lb !== null && v.rank.ageAtSlotH === sourceAgeHoursAt(lb.getTime(), slot.getTime()),
    `${String(v.rank.ageAtSlotH)} vs ${lb === null ? 'null' : sourceAgeHoursAt(lb.getTime(), slot.getTime())}`)
  check('🔴 판정 rank 의 postedAtMs 는 증거의 정확한 게시 시각이다(수집 시각이 아니다) · rank 에 수집 칸이 없다',
    v.rank.postedAtMs === Date.parse(postedAt) && !Object.keys(v.rank).some((k) => /captur/i.test(k)), JSON.stringify(v.rank))
  // 🔴 날짜만 아는 글 — 순서 점은 [그날 00:00 KST, min(그날 끝, 수집 시각)] 의 가운데
  const w = postedWindowOfKstDay('2026-11-05')!
  const dayIn = judgeSlotRelease({
    evidence: buildSourceEvidence({ sourceSite: 'navercafe:fixture', sourceArticleId: 'd1', postedAt: null, postedWindow: w, capturedAt: '2026-11-05T03:00:00.000Z' }),
    slotAt: slot, now: slot, hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: 'd1',
  })
  const dayAfter = judgeSlotRelease({
    evidence: buildSourceEvidence({ sourceSite: 'navercafe:fixture', sourceArticleId: 'd2', postedAt: null, postedWindow: w, capturedAt: '2026-11-05T20:00:00.000Z' }),
    slotAt: slot, now: slot, hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: 'd2',
  })
  check('🔴 날짜만 · 그날 안 수집 → 순서 점 = (그날 00:00 + 수집 시각) / 2',
    dayIn.rank.postedAtMs === (Date.parse(w.from) + Date.parse('2026-11-05T03:00:00.000Z')) / 2, String(dayIn.rank.postedAtMs))
  check('🔴 날짜만 · 그날 뒤 수집 → 순서 점 = 그날 구간 가운데(수집 시각으로 늘리지 않는다)',
    dayAfter.rank.postedAtMs === (Date.parse(w.from) + Date.parse(w.to)) / 2, String(dayAfter.rank.postedAtMs))
  check('나이는 시간 단위 · 0.001h 반올림 · 음수 없음',
    sourceAgeHoursAt(0, 2.6334 * H) === 2.633 && sourceAgeHoursAt(10 * H, 0) === 0)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 발행 후보 줄 — 정본 정렬 · 엄격 판독')
// ─────────────────────────────────────────────────────────
{
  const evOf = (id: string, capturedAt: unknown, posted: Record<string, unknown>): unknown =>
    buildSourceEvidence({ sourceSite: 'navercafe:fixture', sourceArticleId: id, capturedAt, ...posted })
  const gate = (id: string, capturedAt: unknown, posted: Record<string, unknown> = { postedAt: '2026-11-05T00:30:00.000Z' }): Record<string, unknown> =>
    ({ sourceEvidence: evOf(id, capturedAt, posted) })
  const sig = sourceRankSignalOf(gate('a', '2026-11-05T10:00:00.000Z'), 'a')
  check('🔴 큐 행 신호는 증거의 게시 시각이다(수집 시각이 아니다)', sig.latestAtMs === Date.parse('2026-11-05T00:30:00.000Z') && sig.tieBreak === 'a', String(sig.latestAtMs))
  check('🔴 evidence 를 못 읽으면 게시 시각을 모른다(뒤로 간다) — 느슨한 파싱으로 known 을 만들지 않는다',
    sourceRankSignalOf({ sourceEvidence: { version: 'nope' } }, 'z').latestAtMs === null
    && sourceRankSignalOf(null, 'z').latestAtMs === null)
  const row = (id: string, gateResults: Record<string, unknown>): AutoRow => ({
    id, status: 'APPROVED', createdPostId: null, gateVerdict: 'PASS', title: `t-${id}`, body: `b-${id}`,
    gateResults, decidedAt: null, createdAt: new Date('2026-11-05T00:00:00Z'),
  } as unknown as AutoRow)
  // 한 fixture — 🔴 수집이 늦을수록 게시는 더 이르다(수집 순서와 게시 순서가 정반대). `day` 는 날짜만 아는 글(전날 · 가장 늦게 수집 →
  //    순서 점은 전날 구간 가운데), `tieA`·`tieB` 는 게시 시각이 같다(수집은 tieB 가 더 늦다 — 열쇠가 가른다)
  const fx: { id: string; capturedAt: string; posted: Record<string, unknown> }[] = [
    { id: 'early', capturedAt: '2026-11-05T02:00:00.000Z', posted: { postedAt: '2026-11-05T01:50:00.000Z' } },
    { id: 'tieB', capturedAt: '2026-11-05T09:30:00.000Z', posted: { postedAt: '2026-11-05T01:00:00.000Z' } },
    { id: 'tieA', capturedAt: '2026-11-05T05:00:00.000Z', posted: { postedAt: '2026-11-05T01:00:00.000Z' } },
    { id: 'late', capturedAt: '2026-11-05T09:00:00.000Z', posted: { postedAt: '2026-11-04T20:00:00.000Z' } },
    { id: 'day', capturedAt: '2026-11-05T10:00:00.000Z', posted: { postedAt: null, postedWindow: postedWindowOfKstDay('2026-11-04') } },
  ]
  const rows = [...fx.map((f) => row(f.id, gate(f.id, f.capturedAt, f.posted))), row('unk', { sourceEvidence: { version: 'nope' } })]
  const want = sortBySourceRank(rows, (r) => sourceRankSignalOf(r.gateResults, r.id)).map((r) => r.id)
  check('🔴 발행 줄(자리가 같을 때) — 게시가 늦은 글이 먼저(수집이 더 이르더라도) · 같은 게시 시각은 열쇠 · 날짜만은 구간 가운데 · 모름은 맨 뒤',
    want.join() === 'early,tieA,tieB,late,day,unk', want.join())
  const byCapture = [...fx].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)).map((f) => f.id).join()
  check('🔴 반례 고정 — 옛 순서(수집 최신순)였다면 정반대 줄이다(이 fixture 가 두 계약을 가른다)',
    byCapture === 'day,tieB,late,tieA,early' && byCapture !== want.filter((id) => id !== 'unk').join(), byCapture)
  const daySig = sourceRankSignalOf(gate('day', '2026-11-05T10:00:00.000Z', { postedAt: null, postedWindow: postedWindowOfKstDay('2026-11-04') }), 'day')
  check('🔴 큐 행 신호 — 날짜만 아는 글은 그날 구간 가운데다(수집 시각이 그날 뒤라 어린 끝은 그날 끝)',
    daySig.latestAtMs === Date.parse('2026-11-04T03:00:00.000Z'), String(daySig.latestAtMs))
  // 묶음 선택(`selectJitWorkset`)이 세우는 방식 그대로 — 판정 rank 와 원천 열쇠를 정본 정렬로
  const slot = new Date('2026-11-05T12:00:00.000Z')
  const picked = sortBySourceRank(fx.map((f) => ({
    key: f.id,
    rank: judgeSlotRelease({
      evidence: evOf(f.id, f.capturedAt, f.posted), slotAt: slot, now: slot, hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: f.id,
    }).rank,
  })), (x) => rankSignalOf(x.rank, x.key)).map((x) => x.key)
  // 🔴 반응 자리 — 게시 순서와 어긋나게 싣는다(전부 +12:00 자리에 N 안). `rDay` 는 하루 판 백분위 1 을 들고 있어도 0.5 다
  const site = 'navercafe:fixture'
  const win = { windowFrom: '2026-11-03T00:00:00.000Z', windowTo: '2026-11-05T11:00:00.000Z' }
  const stats = (commentsPct: number, viewsPct: number) =>
    ({ basis: 'list-artifacts' as const, method: SOURCE_STATS_METHOD, sourceKey: site, bucket: '<3h', n: 10, commentsPct, viewsPct, ...win })
  const rx: { id: string; posted: Record<string, unknown> }[] = [
    { id: 'rNew', posted: { postedAt: '2026-11-05T10:00:00.000Z', sourceStats: stats(0.4, 0.3) } },
    { id: 'rPlain', posted: { postedAt: '2026-11-05T09:30:00.000Z' } },
    { id: 'rHot', posted: { postedAt: '2026-11-05T09:10:00.000Z', sourceStats: stats(0.2, 0.9) } },
    { id: 'rDay', posted: { postedAt: null, postedWindow: postedWindowOfKstDay('2026-11-05'), sourceStats: {
      ...stats(1, 1), method: SOURCE_STATS_METHOD_DAY, bucket: SAME_DAY_RUN_BUCKET, postedDay: '2026-11-05', observedAt: '2026-11-05T10:50:00.000Z' } } },
  ]
  const rGate = (id: string, posted: Record<string, unknown>): Record<string, unknown> => gate(id, '2026-11-05T11:00:00.000Z', posted)
  const rLine = sortBySourceRank(rx, (x) => sourceRankSignalOf(rGate(x.id, x.posted), x.id)).map((x) => x.id).join()
  check('🔴 발행 줄 — 반응 자리 0.9 가 먼저 · 모름과 날짜만(0.5)이 그다음 · 0.4 는 가장 최신이어도 뒤',
    rLine === 'rHot,rPlain,rDay,rNew', rLine)
  const rJudged = rx.map((x) => ({ x, v: judgeSlotRelease({
    gateResults: rGate(x.id, x.posted), slotAt: slot, now: slot, hardGates: { ok: true, codes: [] }, assignment: 'pending', driver: 'pending', tieBreak: x.id,
  }) }))
  check('🔴 묶음 선택(판정 rank)도 같은 줄이다 · 넷 다 eligible',
    rJudged.every((j) => j.v.verdict === 'eligible')
    && sortBySourceRank(rJudged, (j) => rankSignalOf(j.v.rank, j.x.id)).map((j) => j.x.id).join() === rLine,
    rJudged.map((j) => `${j.x.id}:${j.v.reasons.join()}`).join(' '))
  const dayStats = rx[3]!.posted.sourceStats as Parameters<typeof reactionPlaceOf>[0]['sourceStats']
  check('🔴 날짜만 아는 글의 자리는 0.5 — 게시 시각이 없거나 하루 판 스냅샷이면 백분위를 쓰지 않는다',
    reactionPlaceOf({ postedAt: null, sourceStats: stats(1, 1) }) === 0.5
    && reactionPlaceOf({ postedAt: '2026-11-05T07:00:00.000Z', sourceStats: dayStats }) === 0.5
    && reactionPlaceOf({ postedAt: '2026-11-05T07:00:00.000Z', sourceStats: null }) === 0.5
    && reactionPlaceOf({ postedAt: '2026-11-05T07:00:00.000Z', sourceStats: stats(0.2, 0.9) }) === 0.9)
  check('🔴 묶음 선택 순서(정본 정렬 · 판정 rank)가 발행 줄 순서와 같다',
    picked.join() === want.filter((id) => id !== 'unk').join(), `${picked.join()} vs ${want.join()}`)
  check('🔴 `selectAutoTargets` 는 순서를 따로 정하지 않고 정본 정렬 결과를 낸다 (정적)',
    /targets:\s*sortBySourceRank\(targets,\s*\(r\)\s*=>\s*sourceRankSignalOf\(r\.gateResults,\s*r\.id\)\)/
      .test(readFileSync('src/lib/original-post-auto-publish.ts', 'utf8')))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ workset 순위 순서를 읽기에서 잃지 않는다')
// ─────────────────────────────────────────────────────────
const QC = { version: 'fixture-quality', digest: 'a'.repeat(64) }
const jitFile = (runId: string, sources: { site: string; id: string; age: number }[]): unknown => ({
  kind: WORKSET_KIND, version: WORKSET_VERSION_JIT, runId, takenAt: '2026-11-05T22:02:20.000Z', limit: 20,
  contract: SUPPLY_JIT_CONTRACT, qualityContract: QC,
  sources: sources.map((s) => ({
    sourceSite: s.site, sourceArticleId: s.id, slotAt: '2026-11-06T00:00:00.000Z', ageAtSlotH: s.age,
  })),
})
{
  const src = [{ site: 'navercafe:b', id: '2', age: 1 }, { site: 'navercafe:a', id: '9', age: 2 }, { site: 'navercafe:c', id: '1', age: 3 }]
  const r = readWorkset(jitFile('r1', src), 'r1')
  check('🔴 JIT 묶음의 `rankedKeys` 는 파일에 쓴 순위 순서 그대로다',
    r.ok && r.rankedKeys !== null && r.rankedKeys.join('|') === src.map((s) => sourceIdentityOf(s.site, s.id)).join('|'))
  const v2 = readWorkset({
    kind: WORKSET_KIND, version: WORKSET_VERSION, runId: 'r2', takenAt: '2026-11-05T22:02:20.000Z', limit: 5,
    sources: src.map((s) => ({ sourceSite: s.site, sourceArticleId: s.id })),
  }, 'r2')
  check('v2 묶음도 순위 순서를 준다', v2.ok && v2.rankedKeys?.length === 3 && v2.rankedKeys[0] === sourceIdentityOf('navercafe:b', '2'))
  const legacy = readWorkset({
    kind: WORKSET_KIND, version: 'workset-v1', runId: 'r3', takenAt: '2026-11-05T22:02:20.000Z', limit: 5, sourceIds: ['1', '2'],
  }, 'r3')
  check('🔴 옛 판(v1 · 사이트 없음)은 순위를 지어내지 않는다 (`rankedKeys: null`)', legacy.ok && legacy.rankedKeys === null)
  const keep = orderByWorksetRank([{ k: 'x' }, { k: 'b' }, { k: 'y' }, { k: 'a' }], (o) => o.k, ['a', 'b'])
  check('🔴 묶음 밖 행은 뒤에 원래 순서대로 남는다 (지우지 않는다)', keep.map((o) => o.k).join() === 'a,b,x,y', keep.map((o) => o.k).join())
  check('순위가 없으면 원래 순서 그대로', orderByWorksetRank([{ k: 'b' }, { k: 'a' }], (o) => o.k, null).map((o) => o.k).join() === 'b,a')
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 11-06 반례 재생 — 화자 자리 1 · 이름순 판정 파일 · 영수증 원천 6 + 영수증 밖 늙은 원천 1')
// ─────────────────────────────────────────────────────────
{
  // 모양만 재생한다(합성 id): 07:00 복구 수집 영수증 = wgang 6건, 묶음 7건 = 신선도 순 2.633h … 7.95h,
  // 가장 늙은 1건은 영수증 밖 레몬테라스. 판정 결과 파일은 이름순(`navercafe-remonterrace…` < `navercafe-wgang…`).
  const W = 'navercafe:wgang'
  const R = 'navercafe:remonterrace'
  const ranked = [
    { site: W, id: '900001', age: 2.633 }, { site: W, id: '900002', age: 3.2 }, { site: W, id: '900003', age: 4.1 },
    { site: W, id: '900004', age: 5.0 }, { site: W, id: '900005', age: 6.4 }, { site: W, id: '900006', age: 7.3 },
    { site: R, id: '35000001', age: 7.95 },
  ]
  const ws = readWorkset(jitFile('20261105-220220', ranked), '20261105-220220')
  const receipt = new Set(ranked.filter((s) => s.site === W).map((s) => articleIdHashOf(s.site, s.id)))
  // 판정 파일 순서 = 파일 이름순 — 레몬테라스가 먼저다
  const fileOrder = [...ranked].sort((a, b) => (a.site < b.site ? -1 : a.site > b.site ? 1 : 0))
  const keyOf = (s: { site: string; id: string }): string | null => sourceIdentityOf(s.site, s.id)
  const draftFirst = (seeds: typeof ranked): typeof ranked[number] | null => {
    const pool = createAttemptPool({ attemptCapacity: [{ code: 'P15', attemptCapacity: 1 }], attemptDemand: seeds.length })
    for (const s of seeds) {
      const left = pool.take()
      if (left.length === 0) continue
      pool.markChosen(left[0]!)
      return s
    }
    return null
  }
  const before = draftFirst(fileOrder)
  check('반례 고정: 파일 순서로는 영수증 밖 7.95h 원천이 유일한 화자 자리를 가져간다',
    before?.id === '35000001' && !receipt.has(articleIdHashOf(before.site, before.id)))
  const ordered = ws.ok ? orderByWorksetRank(fileOrder, keyOf, ws.rankedKeys) : []
  const after = draftFirst(ordered)
  check('🔴 workset 순위를 지키면 가장 신선한 2.633h 원천이 그 자리를 얻는다', after?.id === '900001', String(after?.id))
  const intent = ws.ok && after !== null ? ws.intents?.get(keyOf(after)!) ?? null : null
  check('🔴 그 원천의 queue 결속(`supplyIntent.sourceHash`)이 복구 영수증 hash 와 같은 함수로 맞물린다',
    intent !== null && after !== null && intent.sourceHash === articleIdHashOf(after.site, after.id) && receipt.has(intent.sourceHash))
  check('묶음 7건 모두 판정 순서에 남는다 (거르지 않는다)', ordered.length === 7)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 배선 — 판정·생성 러너가 묶음 순위를 실제로 쓴다')
// ─────────────────────────────────────────────────────────
{
  const judge = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf8')
  check('🔴 판정 러너가 묶음 필터 뒤 `orderByWorksetRank(…, ws.rankedKeys)` 로 판정 순서를 세운다',
    /all = orderByWorksetRank\([\s\S]{0,200}ws\.rankedKeys\)/.test(judge))
  const draft = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf8')
  const iPool = draft.indexOf('createAttemptPool({')
  const iOrder = draft.indexOf('seeds = orderByWorksetRank(')
  check('🔴 생성 러너가 화자 시도 풀을 만들기 전에 묶음 순위로 원천을 세운다', iOrder > 0 && iPool > iOrder)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ 생성 러너의 묶음 판독 — 품질 계약 불일치는 "묶음 없음" 으로 삼켜지지 않는다')
// ─────────────────────────────────────────────────────────
{
  const src3 = [{ site: 'navercafe:a', id: '1', age: 1 }, { site: 'navercafe:b', id: '2', age: 2 }]
  const raw = JSON.stringify(jitFile('rq', src3))
  const ok = readRunWorkset(raw, 'rq', QC)
  check('같은 품질 계약이면 의도·순위를 준다',
    ok.kind === 'ok' && ok.intents?.size === 2 && ok.rankedKeys?.join('|') === src3.map((s) => sourceIdentityOf(s.site, s.id)).join('|'))
  check('🔴 품질 계약이 다르면 `qualityMismatch` 다 — "묶음 없음" 이 아니다',
    readRunWorkset(raw, 'rq', { version: 'other-quality', digest: 'b'.repeat(64) }).kind === 'qualityMismatch')
  const m = readRunWorkset(null, 'rq', QC)
  const u = readRunWorkset('{not json', 'rq', QC)
  const i = readRunWorkset(JSON.stringify({ kind: 'other' }), 'rq', QC)
  check('파일 없음 · 깨진 JSON · 계약 밖 모양은 각자 사유가 있는 `none` 이다',
    m.kind === 'none' && m.reason === 'MISSING' && u.kind === 'none' && u.reason === 'UNREADABLE'
    && i.kind === 'none' && i.reason === 'INVALID')
  const v2 = readRunWorkset(JSON.stringify({
    kind: WORKSET_KIND, version: WORKSET_VERSION, runId: 'rv', takenAt: '2026-11-05T22:02:20.000Z', limit: 5,
    sources: src3.map((s) => ({ sourceSite: s.site, sourceArticleId: s.id })),
  }), 'rv', { version: 'other-quality', digest: 'b'.repeat(64) })
  check('품질 계약 표식이 없는 v2 묶음은 대조 대상이 아니다(종전과 같다)', v2.kind === 'ok' && v2.intents === null)
  // 🔴 배선 — 판독 실패만 try 안에서 잡고, 불일치 중단은 try 밖에서 한다
  const draft = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf8')
  const fn = draft.slice(draft.indexOf('function runWorkset('), draft.indexOf('\n}\n', draft.indexOf('function runWorkset(')))
  const tryBlock = fn.includes('try {') ? fn.slice(fn.indexOf('try {'), fn.indexOf('} catch')) : ''
  check('🔴 생성 러너가 `readRunWorkset` 결과의 `qualityMismatch` 에서 중단한다',
    fn.includes('readRunWorkset(') && /if \(r\.kind === 'qualityMismatch'\) fail\(/.test(fn), fn.slice(0, 300))
  check('🔴 그 중단과 판독은 파일 읽기 try 블록 밖에 있다 (catch 가 안전 중단을 삼키지 않는다)',
    tryBlock !== '' && !tryBlock.includes('fail(') && !tryBlock.includes('readRunWorkset(') && !tryBlock.includes('JSON.parse'), tryBlock)
}

console.log(`\n원천 순위 정본 검사: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
