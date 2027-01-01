#!/usr/bin/env tsx
/**
 * 🔴 **화제 레인 검사** (2026-12-23 PR-A 그림자 · 2026-12-24 PR-B 켜는 길) — DB · 네트워크 · 운영 파일 0
 *
 *   npm run check:hot-lane                      기준 = origin/main
 *   npx tsx scripts/hot-lane-pick-check.mts --base=<ref>
 *
 * ① 고르는 규칙(P-4) — 정확 시각 줄만 · 댓글 수를 읽은 줄 · 댓글 ≥ T · 목록 시각 기준 ≤ 4h · 6h 창 · 고정 글 ·
 *    댓글 내림차순 → 최신 → 글 번호 · 몫 ≤ ⌈R × h⌉ · H = 0 이면 빈 배열 · 무작위 500벌 대조
 * ② 모드 env — off | shadow | on(기본 shadow · 켜는 것은 정확히 on) · 남은 화제 몫 env
 * ③ 공급 시각 · 자리(P-5) — 다음 공급 시각 · 공급 수요 지평이 `upcomingSlots`(제때 나간 날)와 같다 ·
 *    6h 안 자리 판정이 공급 슬롯 자격(`preGenerationRelease`)과 같다
 * ④ 그림자 한 줄 모양 — 칸 목록 고정 · 제목 · 본문 칸 없음 · KST 표기
 * ⑤ 🔴 동등성(P-8) — 무작위 500벌: 그림자를 붙인 수집기 경로의 `planAutoFetch` 결과(picked · skipped · 요청 수)가
 *    기준 ref 코드와 같고, 그림자 호출 전후로 계획 · 입력이 바뀌지 않는다
 * ⑥ 🔴 정본 함수 본문 불변 — 6개 함수 본문이 기준 ref 와 글자 단위로 같다(`planAutoFetch` 는 PR-B 가 앞자리를 더했다 —
 *    앞자리 없는 결과는 ⑤ 500벌이 기준 ref 와 대조한다)
 * ⑦ 정적 — 수집기의 그림자 · 화제 자리 · 실행기 화제 몫 · 수집 순서 파일에 댓글 · 정렬 없음
 * ⑧ 🔴 켜진 화제 자리(PR-B · 🟣 P-1 · P-7) — 앞자리는 hot.max 까지 · 이미 연 글 · 자동 제외는 화제라도 건너뜀 · 앞자리가 없거나
 *    비면 결과가 그대로 · 카페 안 몫 = min(남은 바퀴 몫, 후보, 카페 몫) · 실행기가 연 화제만큼 줄인다(옛 기록 0)
 * ⑨ 🔴 공급 예약 바닥(PR-B · 🟣 P-2) — 덮기 자리에서만 ⌈min(cap, n) × h⌉ · 화제가 CAP 에서 안 잘린다 · n 이 작으면 덮기를 다 먹지 않는다 ·
 *    extra 는 정본 순서 · 화제 후보 0 이면 예약 없는 결과와 같다
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  HOT_LANE_ENV, HOT_LANE_MAX_AGE_MS, HOT_LANE_MIN_COMMENTS, HOT_LANE_SHARE, HOT_LEFT_ENV,
  hotLaneCandidates, hotLaneModeOf, hotLanePlan, hotLaneQuota, hotLaneShadowFileName, hotLaneShadowLine, hotLeftOf, kstIsoOf, linkableSlotsOf,
  nextSupplyAtMs, pickHotLane, supplyHorizonSlotsMs, type HotLaneRow,
} from './lib/hot-lane-pick'
import { planAutoFetch, AUTO_SKIP_LIST_FLAGS, type AutoFetchInput, type AutoFetchPlan } from './lib/micro-seed-supply.mjs'
import { upcomingSlots } from './lib/publishable-stock.mjs'
import { fakeSourceEvidence } from './lib/fake-source-evidence.mjs'
import { detailRequestsSince, pickCandidateOf, READ_SEAT_STAGE } from '../src/lib/collect-sources'
import { profileOf } from '../src/lib/scale-profile'
import { buildSourceEvidence } from '../src/lib/source-slot-release'
import {
  EMPTY_HUMAN_DECISIONS, EMPTY_SOURCE_KEYS, preGenerationRelease, selectWorkset, sourceIdentityOf, type JitSelectStep, type PriorOutcome, type WorksetRow,
} from '../src/lib/supply-workset'
import { mergeJudgeRows, PROVEN_LANES, SEED_AXIS, type JudgeInput } from '../src/lib/micro-seed-auto-judge'
import { currentQualityContract } from '../src/lib/quality-contract'

const ROOT = join(import.meta.dirname, '..')
const BASE = (process.argv.find((a) => a.startsWith('--base='))?.slice('--base='.length) ?? 'origin/main').trim()

let pass = 0
let fail = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  🔴 ${label}${detail ? ` — ${detail}` : ''}`) }
}
const rng = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
const H = 3_600_000
const MIN = 60_000
const kst = (ymd: string, hm: string): number => Date.parse(`${ymd}T${hm}:00+09:00`)
const DAY = '2026-12-23'
const NOW = kst(DAY, '13:22')
const row = (id: string, ageH: number | null, comments: number | null, over: Partial<HotLaneRow> = {}): HotLaneRow => ({
  sourceArticleId: id, sourcePinned: false,
  sourcePostedAt: ageH === null ? null : new Date(NOW - ageH * H).toISOString(),
  sourcePostedDay: ageH === null ? DAY : null,
  sourceCommentCount: comments, sourceCommentCountRead: comments !== null,
  ...over,
})
const ids = (xs: readonly { id: string }[]): string => xs.map((x) => x.id).join()

// ─────────────────────────────────────────────────────────
console.log('\n① 고르는 규칙 (P-4)')
// ─────────────────────────────────────────────────────────
{
  check('상수 — h 0.25 · T 10 · 나이 4h (재도출값을 리터럴로 못 박는다)',
    HOT_LANE_SHARE === 0.25 && HOT_LANE_MIN_COMMENTS === 10 && HOT_LANE_MAX_AGE_MS === 4 * H)
  check('몫 H = ⌈R × h⌉ — R 0·1·3·4·5·10 → 0·1·1·1·2·3',
    [0, 1, 3, 4, 5, 10].map((r) => hotLaneQuota(r)).join() === '0,1,1,1,2,3', [0, 1, 3, 4, 5, 10].map((r) => hotLaneQuota(r)).join())
  const base = [row('a', 1, 30), row('b', 2, 50), row('c', 3, 10), row('d', 0.5, 9)]
  const r = pickHotLane({ rows: base, nowMs: NOW, R: 10 })
  check('댓글 내림차순 · T 미만(9) 제외 · 몫 3', ids(r.wouldPick) === 'b,a,c' && r.H === 3 && r.hotCandidates === 3, JSON.stringify(r))
  check('🔴 날짜만 아는 줄은 화제가 아니다(댓글이 많아도)',
    pickHotLane({ rows: [row('x', null, 99), row('y', 1, 10)], nowMs: NOW, R: 10 }).wouldPick.map((p) => p.id).join() === 'y')
  check('🔴 댓글 수를 못 읽은 줄은 화제가 아니다',
    pickHotLane({ rows: [row('x', 1, 50, { sourceCommentCountRead: false }), row('y', 1, 10)], nowMs: NOW, R: 10 }).wouldPick.map((p) => p.id).join() === 'y')
  check('🔴 나이 4h 는 들고 4h+1분은 빠진다(목록 시각 기준)',
    ids(pickHotLane({ rows: [row('in', 4, 20), row('out', 4 + 1 / 60, 90)], nowMs: NOW, R: 10 }).wouldPick) === 'in')
  check('🔴 6h 창 · 고정 글은 지금 후보 판정(`pickCandidateOf`)이 뺀다 — 나이 상한을 풀어도',
    ids(pickHotLane({ rows: [row('old', 6.5, 90), row('pin', 1, 90, { sourcePinned: true }), row('ok', 5, 20)], nowMs: NOW, R: 10, maxAgeMs: 24 * H }).wouldPick) === 'ok')
  check('동률 — 댓글 같으면 최신 먼저 · 시각도 같으면 글 번호(코드 포인트)',
    ids(pickHotLane({ rows: [row('2', 2, 15), row('3', 1, 15), row('10', 2, 15)], nowMs: NOW, R: 12 }).wouldPick) === '3,10,2')
  const zero = pickHotLane({ rows: base, nowMs: NOW, R: 0 })
  check('H = 0 이면 빈 배열(후보는 센다)', zero.H === 0 && zero.wouldPick.length === 0 && zero.hotCandidates === 3, JSON.stringify(zero))
  check('몫 ≤ ⌈R × h⌉ — R 3 이면 1편', pickHotLane({ rows: base, nowMs: NOW, R: 3 }).wouldPick.length === 1)
  check('나이는 목록 시각 기준 소수 둘째 자리', pickHotLane({ rows: [row('a', 1.234, 20)], nowMs: NOW, R: 4 }).wouldPick[0]?.ageH === 1.23)

  // 무작위 대조 — 다른 손으로 짠 기대값과 같다
  const g = rng(20261223)
  let same = 0
  const N = 500
  for (let k = 0; k < N; k += 1) {
    const rows: HotLaneRow[] = Array.from({ length: 1 + Math.floor(g() * 40) }, (_, i) => {
      const exact = g() < 0.8
      const read = g() < 0.95
      return {
        sourceArticleId: String(1000 + Math.floor(g() * 9000) * 10 + i), sourcePinned: g() < 0.05,
        sourcePostedAt: exact ? new Date(NOW - g() * 8 * H).toISOString() : null,
        sourcePostedDay: exact ? null : DAY,
        sourceCommentCount: read ? Math.floor(g() * 40) : null, sourceCommentCountRead: read,
      }
    })
    const R = Math.floor(g() * 16)
    const got = pickHotLane({ rows, nowMs: NOW, R })
    const want = rows
      .filter((r) => r.sourcePinned !== true && r.sourcePostedAt !== null && r.sourceCommentCountRead && (r.sourceCommentCount ?? 0) >= 10)
      .map((r) => ({ id: r.sourceArticleId, c: r.sourceCommentCount!, p: Date.parse(r.sourcePostedAt!) }))
      .filter((x) => NOW - x.p <= 4 * H)
      .sort((a, b) => b.c - a.c || b.p - a.p || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const Hq = R === 0 ? 0 : Math.ceil(R / 4)
    if (ids(got.wouldPick) === want.slice(0, Hq).map((x) => x.id).join() && got.hotCandidates === want.length && got.H === Hq) same += 1
  }
  check(`무작위 ${N}벌 — 손으로 짠 기대값과 같다`, same === N, `${same}/${N}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n② 모드 env — off | shadow | on')
// ─────────────────────────────────────────────────────────
check('기본 shadow · off 는 끄고 on 은 켠다 · 그 밖의 값(대문자 · 오타 포함)은 shadow',
  hotLaneModeOf({}) === 'shadow' && hotLaneModeOf({ [HOT_LANE_ENV]: 'off' }) === 'off' && hotLaneModeOf({ [HOT_LANE_ENV]: ' off ' }) === 'off'
    && hotLaneModeOf({ [HOT_LANE_ENV]: 'on' }) === 'on' && hotLaneModeOf({ [HOT_LANE_ENV]: ' on ' }) === 'on'
    && hotLaneModeOf({ [HOT_LANE_ENV]: 'ON' }) === 'shadow' && hotLaneModeOf({ [HOT_LANE_ENV]: 'onn' }) === 'shadow'
    && hotLaneModeOf({ [HOT_LANE_ENV]: 'shadow' }) === 'shadow')
check('남은 화제 몫 env — 0 이상 정수만 · 없거나 숫자가 아니면 null(손 실행)',
  hotLeftOf({ [HOT_LEFT_ENV]: '3' }) === 3 && hotLeftOf({ [HOT_LEFT_ENV]: '0' }) === 0 && hotLeftOf({}) === null
    && hotLeftOf({ [HOT_LEFT_ENV]: '-1' }) === null && hotLeftOf({ [HOT_LEFT_ENV]: '2.5' }) === null && hotLeftOf({ [HOT_LEFT_ENV]: '' }) === null)

// ─────────────────────────────────────────────────────────
console.log('\n③ 공급 시각 · 자리 (P-5)')
// ─────────────────────────────────────────────────────────
{
  const at = (ms: number): string => kstIsoOf(ms).slice(11, 16)
  check('다음 공급 — 10:05 목록 → 10:15 · 10:16 → 11:35 · 23:55 → 다음 날 00:05 · 00:07 → 01:15',
    at(nextSupplyAtMs(kst(DAY, '10:05'))) === '10:15' && at(nextSupplyAtMs(kst(DAY, '10:16'))) === '11:35'
      && kstIsoOf(nextSupplyAtMs(kst(DAY, '23:55'))).slice(0, 16) === '2026-12-24T00:05' && at(nextSupplyAtMs(kst(DAY, '00:07'))) === '01:15')
  // 공급 수요 지평 — 「제때 나간 날」(그 시각까지 도래한 자리를 다 냄)의 `upcomingSlots` 와 같은 시각 집합
  const release = profileOf(READ_SEAT_STAGE)
  const supplyTimes = [...new Set(Array.from({ length: 24 * 12 }, (_, i) => nextSupplyAtMs(kst(DAY, '00:00') + i * 5 * MIN)))]
    .filter((t) => kstIsoOf(t).slice(0, 10) === DAY)
  let same = 0
  const diffs: string[] = []
  for (const t of supplyTimes) {
    const nowMinute = Math.round((t - kst(DAY, '00:00')) / MIN)
    const published = release.slots.filter((s) => s.hour * 60 + s.minute < nowMinute).reduce((n, s) => n + s.count, 0)
    const want = [...new Set(upcomingSlots({ now: new Date(t), publishedToday: published, release }).map((d) => d.getTime()))].sort((a, b) => a - b)
    const got = supplyHorizonSlotsMs(t)
    if (want.join() === got.join()) same += 1
    else diffs.push(`${at(t)}: want ${want.map(at).join(' ')} · got ${got.map(at).join(' ')}`)
  }
  check(`공급 수요 지평이 upcomingSlots(제때 나간 날)와 같다 — 공급 ${supplyTimes.length}회차`, same === supplyTimes.length && supplyTimes.length === 14,
    diffs.slice(0, 3).join(' | '))
  // 6h 안 자리 판정이 공급 슬롯 자격(정본 판정)과 같다
  const g = rng(7)
  let agree = 0
  let total = 0
  let eligibleSeen = 0
  for (let k = 0; k < 300; k += 1) {
    const listed = kst(DAY, '00:00') + Math.floor(g() * 24 * 60) * MIN
    const posted = listed - Math.floor(g() * 7 * 60) * MIN
    const supplyAt = nextSupplyAtMs(listed)
    const horizon = supplyHorizonSlotsMs(supplyAt)
    const ws: WorksetRow = {
      sourceArticleId: `p${k}`, sourceSite: 'navercafe:fixture', commentCount: 12,
      sourcePostedAt: new Date(posted).toISOString(), sourceListedAt: new Date(listed).toISOString(),
      input: { sourceArticleId: `p${k}` } as JudgeInput,
      evidence: buildSourceEvidence({
        postedAt: new Date(posted).toISOString(), listedAt: new Date(listed).toISOString(), capturedAt: new Date(listed).toISOString(),
        sourceSite: 'navercafe:fixture', sourceArticleId: `p${k}`,
      }),
    }
    const mine = new Set(linkableSlotsOf(posted, horizon))
    for (const s of horizon) {
      total += 1
      const eligible = preGenerationRelease(ws, new Date(s), new Date(supplyAt)).verdict === 'eligible'
      if (eligible) eligibleSeen += 1
      if (mine.has(s) === eligible) agree += 1
    }
  }
  check(`6h 안 자리 판정 = 공급 슬롯 자격(preGenerationRelease) — ${total}쌍(자격 ${eligibleSeen} · 밖 ${total - eligibleSeen})`,
    agree === total && eligibleSeen > 0 && eligibleSeen < total, `${agree}/${total}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 그림자 한 줄 모양')
// ─────────────────────────────────────────────────────────
{
  const rows = [row('a', 1, 30), row('b', 3.9, 50), row('c', 2, 12)]
  const line = hotLaneShadowLine({ sourceKey: 'A', rows, listedAtMs: NOW, R: 6, picked: ['a', 'z'], mode: 'shadow' })
  check('칸 목록이 정해진 그대로다',
    Object.keys(line).join() === 'at,sourceKey,R,H,hotCandidates,wouldPick,alreadyPicked,nextSupplyAt,linkableSlots,mode', Object.keys(line).join())
  check('🔴 골랐을 글 칸에 제목 · 본문 조각이 없다(글 번호 · 댓글 · 나이 · 자리 수만)',
    line.wouldPick.every((p) => Object.keys(p).join() === 'id,comments,ageH,linkableSlots'), JSON.stringify(line.wouldPick))
  check('KST 표기 — at · nextSupplyAt 이 +09:00 · 13:22 목록 → 13:35 공급',
    line.at === '2026-12-23T13:22:00.000+09:00' && line.nextSupplyAt === '2026-12-23T13:35:00.000+09:00', `${line.at} ${line.nextSupplyAt}`)
  check('R 6 → H 2 · 댓글 순 b,a · 이미 고른 글 1', line.H === 2 && ids(line.wouldPick) === 'b,a' && line.alreadyPicked === 1, JSON.stringify(line))
  check('3.9h 글(b)은 13:35 공급의 6h 안 자리가 a 보다 적다', line.wouldPick[0]!.linkableSlots < line.wouldPick[1]!.linkableSlots
    && line.linkableSlots === Math.max(...line.wouldPick.map((p) => p.linkableSlots)), JSON.stringify(line.wouldPick))
  check('파일 이름 — hot-lane-shadow-<KST 날짜>.jsonl (KST 00:30 은 그날)',
    hotLaneShadowFileName(kst(DAY, '00:30')) === `hot-lane-shadow-${DAY}.jsonl`)
}

// ─────────────────────────────────────────────────────────
console.log(`\n⑤ 🔴 동등성 (P-8) — 기준 ${BASE} 의 planAutoFetch 와 무작위 500벌`)
// ─────────────────────────────────────────────────────────
const gitShow = (path: string): string | null => {
  try { return execFileSync('git', ['show', `${BASE}:${path}`], { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
}
{
  const supplySrc = gitShow('scripts/lib/micro-seed-supply.mts')
  const releaseSrc = gitShow('src/lib/source-slot-release.ts')
  // 🔴 PR-B(#1058)부터 source-slot-release 가 ./pick-lane 을 import 한다 — 기준 ref 에 있으면 같이 옮긴다(없던 판이면 생략)
  const pickLaneSrc = gitShow('src/lib/pick-lane.ts')
  check(`기준 ${BASE} 의 원본을 읽었다`, supplySrc !== null && releaseSrc !== null, '기준 ref 가 없다 — git fetch 뒤 다시')
  if (supplySrc !== null && releaseSrc !== null) {
    const dir = mkdtempSync(join(tmpdir(), 'hot-lane-base-'))
    try {
      writeFileSync(join(dir, 'source-slot-release.ts'), releaseSrc)
      if (pickLaneSrc !== null) writeFileSync(join(dir, 'pick-lane.ts'), pickLaneSrc)
      check('기준 원본의 이웃 import(./pick-lane)가 사본에도 있다', !releaseSrc.includes("'./pick-lane'") || pickLaneSrc !== null)
      const importLine = "from '../../src/lib/source-slot-release'"
      check('기준 원본의 원천 순위 import 를 찾았다', supplySrc.split(importLine).length === 2)
      writeFileSync(join(dir, 'micro-seed-supply.mts'), supplySrc.replace(importLine, "from './source-slot-release'"))
      const base = await import(pathToFileURL(join(dir, 'micro-seed-supply.mts')).href) as { planAutoFetch: typeof planAutoFetch }
      const g = rng(1223)
      const N = 500
      let same = 0
      let untouched = 0
      let shadowRan = 0
      let pickedSome = 0
      let overMax = 0
      let hotSome = 0
      const listedAt = kst(DAY, '15:24')
      for (let k = 0; k < N; k += 1) {
        // 수집기 ② 고르기와 같은 길 — 목록 줄 → 지금 후보(`pickCandidateOf`) → planAutoFetch 입력
        const rows = Array.from({ length: Math.floor(g() * 45) }, (_, i) => {
          const exact = g() < 0.75
          const read = g() < 0.95
          return {
            sourceArticleId: String(4_000_000 + Math.floor(g() * 50_000) * 10 + i), sourcePinned: g() < 0.05,
            sourcePostedAt: exact ? new Date(listedAt - g() * 9 * H).toISOString() : null,
            sourcePostedDay: exact ? null : g() < 0.5 ? DAY : '2026-12-22',
            sourceCommentCount: Math.floor(g() * 60), sourceCommentCountRead: read,
            qualityFlags: g() < 0.06 ? [...AUTO_SKIP_LIST_FLAGS] : g() < 0.2 ? ['targetLikely'] : [],
          }
        })
        const done = new Set(rows.filter(() => g() < 0.15).map((r) => r.sourceArticleId))
        const eligible = rows.filter((r) => !r.sourcePinned)
        const orderAt = new Map<string, number>()
        for (const r of eligible) {
          const at = pickCandidateOf({ ...r, commentCount: r.sourceCommentCountRead ? r.sourceCommentCount : null }, listedAt)
          if (at !== null) orderAt.set(r.sourceArticleId, at)
        }
        const pool = eligible.filter((r) => orderAt.has(r.sourceArticleId))
        const inputs: AutoFetchInput[] = pool.map((r) => ({
          sourceArticleId: r.sourceArticleId, flags: r.qualityFlags,
          postedOrderAt: new Date(orderAt.get(r.sourceArticleId)!).toISOString(), alreadyInVault: done.has(r.sourceArticleId),
        }))
        const max = Math.floor(g() * 7)
        const inputsBefore = JSON.stringify(inputs)
        const rowsBefore = JSON.stringify(rows)
        const want: AutoFetchPlan = base.planAutoFetch(inputs, { max })
        const plan = planAutoFetch(inputs, { max })
        const planBefore = JSON.stringify(plan)
        // 그림자 — 수집기와 같은 인자(이미 연 글 · 자동 제외 플래그는 지금 고르기가 뺀 그대로)
        const blocked = new Set(plan.skipped.filter((x) => x.reason !== 'OVER_MAX').map((x) => x.sourceArticleId))
        const line = hotLaneShadowLine({ sourceKey: 'A', rows: pool.filter((r) => !blocked.has(r.sourceArticleId)), listedAtMs: listedAt, R: max, picked: plan.picked, mode: 'shadow' })
        if (line.H === hotLaneQuota(max)) shadowRan += 1
        if (plan.picked.length > 0) pickedSome += 1
        if (plan.skipped.some((x) => x.reason === 'OVER_MAX')) overMax += 1
        if (line.wouldPick.length > 0) hotSome += 1
        const after = planAutoFetch(inputs, { max })
        if (JSON.stringify(plan) === planBefore && JSON.stringify(plan) === JSON.stringify(want) && JSON.stringify(after) === planBefore
          && plan.picked.length === want.picked.length) same += 1
        if (JSON.stringify(inputs) === inputsBefore && JSON.stringify(rows) === rowsBefore) untouched += 1
      }
      check(`🔴 picked · skipped · 요청 수(picked 수)가 기준 코드와 같다 — ${N}벌`, same === N, `${same}/${N}`)
      check(`🔴 그림자 호출 전후 계획 · 입력 · 목록 줄이 그대로다 — ${N}벌`, untouched === N, `${untouched}/${N}`)
      check(`그림자가 매 벌 실제로 돌았다 — ${N}벌(고른 글 있음 ${pickedSome} · 몫 밖 있음 ${overMax} · 골랐을 글 있음 ${hotSome})`,
        shadowRan === N && pickedSome > N / 2 && overMax > N / 4 && hotSome > N / 4, `${shadowRan}/${N}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

// ─────────────────────────────────────────────────────────
console.log(`\n⑥ 🔴 정본 함수 본문 불변 — 기준 ${BASE}`)
// ─────────────────────────────────────────────────────────
{
  /** `export function NAME` 부터 그 함수를 닫는 첫 줄(`}` 하나)까지 */
  const bodyOf = (src: string, name: string): string | null => {
    const at = src.indexOf(`export function ${name}`)
    if (at < 0) return null
    const end = src.indexOf('\n}\n', at)
    return end < 0 ? null : src.slice(at, end + 2)
  }
  // 🔴 `planAutoFetch` 는 PR-B 가 앞자리(`hot`)를 더해 본문이 바뀐다 — 앞자리 없는 결과가 기준 ref 와 같음은 ⑤ 500벌이 잰다
  const frozen: [string, string][] = [
    ['src/lib/source-slot-release.ts', 'compareReleaseRank'],
    ['src/lib/source-slot-release.ts', 'sortBySourceRank'],
    ['src/lib/source-slot-release.ts', 'judgeSlotRelease'],
    ['src/lib/collect-sources.ts', 'pickCandidateOf'],
    ['src/lib/collect-sources.ts', 'cycleDetailQuota'],
    ['src/lib/content-core/generation-failure.ts', 'retrySlotsFor'],
  ]
  for (const [path, name] of frozen) {
    const was = gitShow(path)
    const now = readFileSync(join(ROOT, path), 'utf-8')
    const a = was === null ? null : bodyOf(was, name)
    const b = bodyOf(now, name)
    check(`${name} 본문이 ${BASE} 와 같다`, a !== null && b !== null && a === b, a === null ? '기준 본문을 못 찾음' : '본문이 다르다')
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 정적 — 수집기 그림자 · 화제 자리 · 실행기 · 수집 순서 파일')
// ─────────────────────────────────────────────────────────
{
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const collector = strip(readFileSync(join(ROOT, 'scripts/micro-seed-collect-navercafe.mts'), 'utf-8'))
  const hotAt = collector.indexOf('const hot = hotMode !== \'on\' ? undefined : hotLanePlan({')
  const planAt = collector.indexOf('const plan = planAutoFetch(')
  const shadowAt = collector.indexOf("if (hotMode !== 'off') {")
  const detailAt = collector.indexOf('let detailRequests = 0')
  const block = shadowAt < 0 ? '' : collector.slice(shadowAt, detailAt)
  check('🔴 그림자는 고르기 뒤 · 본문 열기 앞에서 한 번 · off 가 아닐 때만', planAt > 0 && shadowAt > planAt && detailAt > shadowAt
    && collector.split('hotLaneShadowLine(').length === 2)
  check('🔴 그림자는 계획을 읽기만 한다(고른 글 · 계획을 바꾸는 손 없음)',
    block.length > 0 && !/plan\s*=[^=]|plan\.picked\s*=[^=]|plan\.(picked|skipped)\.(push|splice|pop|shift|unshift|sort|reverse|fill|copyWithin)\(|detailRequests|markRun\(|pickLaneById/.test(block))
  check('🔴 쓰기 실패를 삼킨다(try/catch · stderr 한 줄)', /try \{[\s\S]*appendFileSync\([\s\S]*\} catch \(e\) \{\s*console\.error\(/.test(block))
  check('🔴 그림자 줄에 제목 · 본문이 들어갈 길이 없다', !/originalTitle|rawBody|bodyHead|title/.test(block))
  // 켜진 화제 자리 — on 일 때만 · 고르기 앞에서 몫을 정해 planAutoFetch 의 두 번째 키로만 넘긴다
  check('🔴 화제 자리는 on 일 때만 · 고르기 앞에서 · 바퀴 몫(env) · 손 실행은 ⌈R × h⌉ · 카페 몫 안',
    hotAt > 0 && hotAt < planAt && /hotLeft: hotLeftOf\(process\.env\) \?\? hotLaneQuota\(readLeft\), quota: q\.quota,/.test(collector)
      && /\{ max: q\.quota, hot \}/.test(collector) && collector.split('planAutoFetch(').length === 2)
  check('🔴 표식은 planAutoFetch 가 앞자리로 담은 글만 hot — 나머지 고른 글은 fresh · on 이 아니면 표식 0',
    /const hotSet = new Set\(plan\.hotPicked \?\? \[\]\)\s*for \(const id of plan\.picked\) pickLaneById\.set\(id, hotSet\.has\(id\) \? 'hot' : 'fresh'\)/.test(collector)
      && collector.split('pickLaneById.set(').length === 2 && /if \(hot !== undefined\) \{\s*const hotSet/.test(collector))
  check('🔴 화제로 연 본문은 연 순간 센다(회차 기록 hotDetailRequests) · 얇은 행에 표식을 싣는다',
    /detailRequests \+= 1\s*markRun\(\{ detailRequests \}\)\s*if \(pickLaneById\.get\(id\) === 'hot'\) \{\s*hotDetailRequests \+= 1\s*markRun\(\{ hotDetailRequests \}\)/.test(collector)
      && /pickLane: pickLaneById\.get\(String\(r\.sourceArticleId \?\? ''\)\),/.test(collector))
  // 실행기 — on 일 때만 env 를 넘기고 연 화제만큼 줄인다(읽는 수와 같은 길)
  const runner = strip(readFileSync(join(ROOT, 'scripts/micro-seed-navercafe-run.mts'), 'utf-8'))
  check('🔴 실행기 — .env.local 을 먼저 읽고(스위치가 실행기에 닿게) on 일 때만 ⌈R × h⌉ 를 env 로 · 카페가 연 화제(hotDetailRequests)만큼 줄인다',
    /await loadEnvLocal\(\)\s*const hotOn = hotLaneModeOf\(process\.env\) === 'on'\s*let hotLeft = hotOn \? hotLaneQuota\(readLeft\) : null/.test(runner)
      && runner.split('loadEnvLocal(').length === 2 && /import \{ loadEnvLocal \} from '\.\/lib\/micro-seed-time\.mjs'/.test(runner)
      && /\.\.\.\(hotLeft === null \? \{\} : \{ \[HOT_LEFT_ENV\]: String\(hotLeft\) \}\)/.test(runner)
      && /detailRequestsSince\(collapseByRunId\(readRunRecords\(sourceIdOf\(s\.id\)\)\), cycleStartedAt, 'hotDetailRequests'\)/.test(runner)
      && /if \(hotLeft !== null\) hotLeft = Math\.max\(0, hotLeft - hotSpent\)/.test(runner))
  // 🔴 P-7 — 수집 순서 파일은 받은 앞자리 순서를 담기만 한다: 댓글 수 · 정렬 · 화제 모듈 없음
  const supplyRaw = readFileSync(join(ROOT, 'scripts/lib/micro-seed-supply.mts'), 'utf-8')
  check('🔴 수집 순서 파일(micro-seed-supply)에 댓글 · 정렬 · 화제 모듈이 없다 — 화제 순서는 hot-lane-pick 하나',
    !/comment/i.test(supplyRaw) && !/\.sort\(/.test(supplyRaw) && !/from '[^']*hot-lane|hotLane|HOT_LANE/.test(supplyRaw))
  const workset = strip(readFileSync(join(ROOT, 'src/lib/supply-workset.ts'), 'utf-8'))
  check('🔴 공급 예약 — h 는 화제 레인과 같은 상수 하나 · 덮기 순서에만 · extra 는 정본 순서',
    /import \{ HOT_LANE_SHARE \} from '\.\/pick-lane'/.test(readFileSync(join(ROOT, 'src/lib/supply-workset.ts'), 'utf-8'))
      && /const hotFloor = Math\.ceil\(Math\.min\(cap, n\) \* HOT_LANE_SHARE\)/.test(workset)
      && /for \(const c of coverOrder\) \{/.test(workset) && /for \(const c of byRank\) \{\s*if \(cover\.length \+ extra\.length >= cap\) break/.test(workset)
      && /const picked = byRank\.filter\(\(c\) => taken\.has\(c\)\)/.test(workset))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 🔴 켜진 화제 자리 — planAutoFetch 앞자리 · 카페 안 몫 · 바퀴 몫 차감')
// ─────────────────────────────────────────────────────────
{
  const inp = (id: string, ageH: number, over: Partial<AutoFetchInput> = {}): AutoFetchInput => ({
    sourceArticleId: id, flags: [], postedOrderAt: new Date(NOW - ageH * H).toISOString(), ...over,
  })
  // 최신 순: f1(0.2h) f2 f3 f4 · 화제 순(부르는 쪽이 정함): h1 h2 h3 — 화제는 더 오래됐다
  const rows = [inp('f1', 0.2), inp('f2', 0.4), inp('f3', 0.6), inp('f4', 0.8), inp('h1', 3), inp('h2', 2), inp('h3', 3.5)]
  const p = planAutoFetch(rows, { max: 4, hot: { ids: ['h1', 'h2', 'h3'], max: 2 } })
  check('🔴 앞자리는 hot.max(2)까지 받은 순서대로 먼저 · 나머지는 정본 순서(최신) · 몫 4',
    p.picked.join() === 'h1,h2,f1,f2' && p.hotPicked?.join() === 'h1,h2', JSON.stringify(p))
  check('🔴 앞자리 글은 정본 루프에서 두 번 담기지 않고 OVER_MAX 로도 안 적힌다',
    new Set(p.picked).size === p.picked.length && !p.skipped.some((x) => p.picked.includes(x.sourceArticleId))
      && p.skipped.map((x) => `${x.sourceArticleId}:${x.reason}`).join() === 'f3:OVER_MAX,f4:OVER_MAX,h3:OVER_MAX', JSON.stringify(p.skipped))
  const vault = planAutoFetch([...rows.filter((r) => r.sourceArticleId !== 'h1'), inp('h1', 3, { alreadyInVault: true })], { max: 4, hot: { ids: ['h1', 'h2', 'h3'], max: 2 } })
  check('🔴 이미 연 글은 화제라도 건너뛴다 — 다음 화제로 몫을 채우고 사유는 한 번(ALREADY_IN_VAULT)',
    vault.hotPicked?.join() === 'h2,h3' && vault.picked.join() === 'h2,h3,f1,f2'
      && vault.skipped.filter((x) => x.sourceArticleId === 'h1').map((x) => x.reason).join() === 'ALREADY_IN_VAULT', JSON.stringify(vault))
  const flag = planAutoFetch([...rows.filter((r) => r.sourceArticleId !== 'h2'), inp('h2', 2, { flags: [...AUTO_SKIP_LIST_FLAGS] })], { max: 4, hot: { ids: ['h1', 'h2', 'h3'], max: 2 } })
  check('🔴 자동 제외 플래그도 화제라도 건너뛴다(사유 SKIP_FLAG 한 번)',
    flag.hotPicked?.join() === 'h1,h3' && flag.skipped.filter((x) => x.sourceArticleId === 'h2').map((x) => x.reason).join() === 'SKIP_FLAG', JSON.stringify(flag))
  check('🔴 앞자리는 카페 몫 max 를 넘지 않는다(hot.max 9 · max 2)',
    planAutoFetch(rows, { max: 2, hot: { ids: ['h1', 'h2', 'h3'], max: 9 } }).picked.join() === 'h1,h2')
  check('모르는 id · 같은 id 두 번은 앞자리에 안 든다',
    planAutoFetch(rows, { max: 4, hot: { ids: ['zz', 'h3', 'h3', 'h1'], max: 2 } }).hotPicked?.join() === 'h3,h1')
  const none = planAutoFetch(rows, { max: 4 })
  check('🔴 앞자리가 비면(목록 0 · 몫 0) 결과가 앞자리 없는 것과 같다 · 앞자리 칸은 빈 배열',
    JSON.stringify({ ...planAutoFetch(rows, { max: 4, hot: { ids: [], max: 3 } }), hotPicked: undefined }) === JSON.stringify({ ...none, hotPicked: undefined })
      && JSON.stringify({ ...planAutoFetch(rows, { max: 4, hot: { ids: ['h1'], max: 0 } }), hotPicked: undefined }) === JSON.stringify({ ...none, hotPicked: undefined })
      && planAutoFetch(rows, { max: 4, hot: { ids: ['h1'], max: 0 } }).hotPicked?.length === 0 && none.hotPicked === undefined)
  // 카페 안 몫(🟣 P-1) — min(남은 바퀴 몫, 화제 후보, 카페 몫) · id 는 화제 순서 전부
  const list = [row('a', 1, 30), row('b', 2, 50), row('c', 3, 10), row('d', 0.5, 9)]
  const hp = (hotLeft: number, quota: number) => hotLanePlan({ rows: list, nowMs: NOW, hotLeft, quota })
  check('카페 안 몫 = min(남은 화제 몫, 후보 수, 카페 몫) — (2,4)→2 · (5,4)→3 · (5,1)→1 · (0,4)→0',
    hp(2, 4).max === 2 && hp(5, 4).max === 3 && hp(5, 1).max === 1 && hp(0, 4).max === 0 && hp(2, 4).ids.join() === 'b,a,c'
      && hp(2, 4).ids.join() === hotLaneCandidates({ rows: list, nowMs: NOW }).map((c) => c.id).join(), JSON.stringify(hp(2, 4)))
  check('화제 후보는 그림자의 골랐을 글과 같은 순서다(몫 앞까지)',
    pickHotLane({ rows: list, nowMs: NOW, R: 10 }).wouldPick.map((x) => x.id).join() === hotLaneCandidates({ rows: list, nowMs: NOW }).slice(0, 3).map((c) => c.id).join())
  // 실행기 차감 — 연 화제만큼 · 옛 기록(칸 없음)은 0 · 바퀴 시작 전 기록은 안 센다
  const since = kst(DAY, '13:20')
  const runs = [
    { startedAt: new Date(since + 1 * MIN).toISOString(), detailRequests: 3, hotDetailRequests: 1 },
    { startedAt: new Date(since + 5 * MIN).toISOString(), detailRequests: 2 },
    { startedAt: new Date(since - 60 * MIN).toISOString(), detailRequests: 4, hotDetailRequests: 2 },
    { startedAt: new Date(since + 9 * MIN).toISOString(), detailRequests: 1, hotDetailRequests: null },
  ]
  check('🔴 실행기 차감 — 화제는 바퀴 안 기록의 hotDetailRequests 합(칸 없음 · null 은 0) · 읽는 수 차감은 그대로',
    detailRequestsSince(runs, since, 'hotDetailRequests') === 1 && detailRequestsSince(runs, since) === 6, `${detailRequestsSince(runs, since, 'hotDetailRequests')}/${detailRequestsSince(runs, since)}`)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ 🔴 공급 예약 바닥 — 덮기 자리에서만 ⌈min(cap, n) × h⌉ (🟣 P-2)')
// ─────────────────────────────────────────────────────────
{
  const BASE_AT = new Date('2026-12-24T03:00:00.000Z')
  const at = (h: number): Date => new Date(BASE_AT.getTime() + h * H)
  const QUALITY = currentQualityContract()
  const site = 'navercafe:fixture'
  // 🔴 정본 정규화(`mergeJudgeRows` · 홉 ④)를 지난 행 — 표식은 상세 행 칸으로 들어온다
  const ws = (id: string, ageH: number, hot: boolean): WorksetRow => {
    const [input] = mergeJudgeRows([{
      kind: 'detail',
      row: {
        sourceSite: site, sourceArticleId: id, title: '오늘 있었던 우리 집 이야기', bodyHead: '본문 머리 일부입니다. 사람들이 반응한 이야기입니다.',
        commentCount: 10, axis: SEED_AXIS, access: 'ok', safetyVerdict: 'pass', lane: PROVEN_LANES[0] ?? '', assetAxes: '', safetyReasons: '',
        bodyLength: 300, qualityFlags: [], ...(hot ? { pickLane: 'hot' } : { pickLane: 'fresh' }),
      },
    }])
    const posted = new Date(BASE_AT.getTime() - ageH * H)
    return {
      sourceArticleId: id, sourceSite: site, commentCount: 10, sourcePostedAt: '', sourceListedAt: '', input: input!,
      evidence: fakeSourceEvidence(BASE_AT, { site, id, postedAt: posted, capturedAt: new Date(Math.min(posted.getTime() + 0.2 * H, BASE_AT.getTime() - 0.9 * H)) }),
    }
  }
  const run = (rows: readonly WorksetRow[], slots: readonly Date[], cap: number, attempted: ReadonlyMap<string, PriorOutcome> = new Map()) => {
    const steps = new Map<string, JitSelectStep>()
    const plan = selectWorkset({
      rows, humanDecided: EMPTY_HUMAN_DECISIONS, queuePending: new Set(), queuedSources: EMPTY_SOURCE_KEYS,
      carriedOver: EMPTY_SOURCE_KEYS, concluded: new Set(), attempted,
      releaseOf: (r) => preGenerationRelease(r, slots.find((d) => preGenerationRelease(r, d, BASE_AT).verdict === 'eligible') ?? slots[0]!, BASE_AT),
      jit: { slots, now: BASE_AT, cap, qualityContract: QUALITY, retryMode: 'normal' },
      limit: Math.max(1, cap), runId: '20261224-120000', takenAt: BASE_AT,
      trace: { eligibility: () => undefined, jit: (e) => { steps.set(e.key, e.step) } },
    })
    const idOf = (k: string): string => idByKey.get(k) ?? `?${k}`
    const cover = [...steps].filter(([, s]) => s === 'SELECTED_COVER').map(([k]) => idOf(k)).sort().join()
    const picked = plan.picked.map((r) => r.sourceArticleId)
    return { plan, cover, picked }
  }
  // 최신 신규 f1~f6(1.2~2.2h) · 화제 h1~h3(3.5~3.9h · 더 오래됨) — 마지막 자리(+2h)에서도 6h 안
  const fresh = [1.2, 1.4, 1.6, 1.8, 2, 2.2].map((a, i) => ws(`f${i + 1}`, a, false))
  const hots = [3.5, 3.7, 3.9].map((a, i) => ws(`h${i + 1}`, a, true))
  const idByKey = new Map([...fresh, ...hots].map((r) => [sourceIdentityOf(r.sourceSite, r.sourceArticleId)!, r.sourceArticleId]))
  // ① n 4 · cap 4 → 바닥 ⌈4 × 0.25⌉ = 1 — 화제가 없으면 최신 넷이 덮고 화제는 CAP 에서 잘린다
  const s4 = [at(0.5), at(1), at(1.5), at(2)]
  const a = run([...fresh, ...hots], s4, 4)
  check('🔴 CAP 4 · 자리 4 — 화제 1편(바닥 ⌈4×h⌉=1)이 덮기에 앉는다 · 나머지는 최신 순 · 두 번째 화제는 잘린다',
    a.picked.includes('h1') && !a.picked.includes('h2') && !a.picked.includes('h3') && a.picked.length === 4
      && a.cover === 'f1,f2,f3,h1', JSON.stringify({ p: a.picked, c: a.cover }))
  check('고른 목록 순서는 정본 순서 그대로(최신 먼저 · 화제는 제 나이 자리)', a.picked.join() === 'f1,f2,f3,h1', a.picked.join())
  // ② n 2 · cap 8 → 바닥 ⌈min(8,2) × 0.25⌉ = 1 (⌈8×h⌉=2 면 자리 둘 다 화제 — 🟣 P-2 가 막은 모양)
  const s2 = [at(0.5), at(1)]
  const b = run([...fresh, ...hots], s2, 8)
  check('🔴 자리 2 · CAP 8 — 덮기 화제는 1편뿐(n 으로 묶는다) · 덮기 둘 = 화제 1 + 최신 1',
    b.cover === 'f1,h1', JSON.stringify({ c: b.cover, p: b.picked }))
  check('🔴 extra 는 정본 순서 — 덮기 뒤 최신 f2~f6 다음에야 화제 h2 가 들어온다(CAP 8)',
    b.picked.join() === 'f1,f2,f3,f4,f5,f6,h1,h2', b.picked.join())
  // ③ 화제 후보 0 → 예약 없는 결과와 같다(표식만 fresh)
  const c = run(fresh, s4, 4)
  const plain = run(fresh.map((r) => ({ ...r, input: { ...r.input, pickLane: undefined } })), s4, 4)
  check('🔴 화제 후보 0 이면 예약 없는 결과와 같다(빈 자리 0)', c.picked.join() === plain.picked.join() && c.cover === plain.cover && c.picked.length === 4,
    `${c.picked.join()} / ${plain.picked.join()}`)
  // ④ 화제만 있고 자리 많음 — 바닥은 바닥일 뿐 · 나머지 화제도 정본 순서로 든다
  const d = run(hots, s4, 4)
  check('화제 후보만 있으면 바닥과 무관하게 정본 순서로 다 든다', d.picked.join() === 'h1,h2,h3', d.picked.join())
  // ⑤ 재선정(유료 생성을 산 원천)은 화제 표식이 있어도 바닥에 안 든다 — 바닥은 신규 안의 화제만이다
  //    신규 f1 f2 · 재선정 r1(가장 최신 · hot) · 자리 2 · CAP 3 → 재선정 몫 1 · 덮기 2 는 신규 둘 · r1 은 extra
  const r1 = ws('r1', 1.0, true)
  const r1Key = sourceIdentityOf(r1.sourceSite, r1.sourceArticleId)!
  idByKey.set(r1Key, 'r1')
  const prior: PriorOutcome = { sourceKey: r1Key, sourceArticleId: 'r1', atMs: BASE_AT.getTime() - 2 * H, stage: 'draft', state: 'retryable', retryClass: 'transient' }
  const e = run([fresh[0]!, fresh[1]!, r1], s2, 3, new Map([[r1Key, prior]]))
  check('🔴 재선정 글은 화제 표식이 있어도 덮기 바닥에 안 든다 — 덮기는 신규 f1 · f2 · r1 은 재선정 몫(extra)으로만',
    e.cover === 'f1,f2' && e.picked.includes('r1'), JSON.stringify({ c: e.cover, p: e.picked }))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패`)
if (fail > 0) process.exit(1)
