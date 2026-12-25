#!/usr/bin/env tsx
/**
 * 🔴 **화제 레인 그림자 검사** (2026-12-23 · HOT-LANE 설계 3판 PR-A) — DB · 네트워크 · 운영 파일 0
 *
 *   npm run check:hot-lane                      기준 = origin/main
 *   npx tsx scripts/hot-lane-pick-check.mts --base=<ref>
 *
 * ① 고르는 규칙(P-4) — 정확 시각 줄만 · 댓글 수를 읽은 줄 · 댓글 ≥ T · 목록 시각 기준 ≤ 4h · 6h 창 · 고정 글 ·
 *    댓글 내림차순 → 최신 → 글 번호 · 몫 ≤ ⌈R × h⌉ · H = 0 이면 빈 배열 · 무작위 500벌 대조
 * ② 모드 env — off | shadow 두 값만(기본 shadow)
 * ③ 공급 시각 · 자리(P-5) — 다음 공급 시각 · 공급 수요 지평이 `upcomingSlots`(제때 나간 날)와 같다 ·
 *    6h 안 자리 판정이 공급 슬롯 자격(`preGenerationRelease`)과 같다
 * ④ 그림자 한 줄 모양 — 칸 목록 고정 · 제목 · 본문 칸 없음 · KST 표기
 * ⑤ 🔴 동등성(P-8) — 무작위 500벌: 그림자를 붙인 수집기 경로의 `planAutoFetch` 결과(picked · skipped · 요청 수)가
 *    기준 ref 코드와 같고, 그림자 호출 전후로 계획 · 입력이 바뀌지 않는다
 * ⑥ 🔴 정본 함수 본문 불변 — 7개 함수 본문이 기준 ref 와 글자 단위로 같다
 * ⑦ 정적 — 수집기의 그림자 호출 자리 · 읽기만 · 실패 삼킴 · 공급 쪽 파일에 화제 코드 없음
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  HOT_LANE_ENV, HOT_LANE_MAX_AGE_MS, HOT_LANE_MIN_COMMENTS, HOT_LANE_SHARE,
  hotLaneModeOf, hotLaneQuota, hotLaneShadowFileName, hotLaneShadowLine, kstIsoOf, linkableSlotsOf, nextSupplyAtMs, pickHotLane,
  supplyHorizonSlotsMs, type HotLaneRow,
} from './lib/hot-lane-pick'
import { planAutoFetch, AUTO_SKIP_LIST_FLAGS, type AutoFetchInput, type AutoFetchPlan } from './lib/micro-seed-supply.mjs'
import { upcomingSlots } from './lib/publishable-stock.mjs'
import { pickCandidateOf, READ_SEAT_STAGE } from '../src/lib/collect-sources'
import { profileOf } from '../src/lib/scale-profile'
import { buildSourceEvidence } from '../src/lib/source-slot-release'
import { preGenerationRelease, type WorksetRow } from '../src/lib/supply-workset'
import type { JudgeInput } from '../src/lib/micro-seed-auto-judge'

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
console.log('\n② 모드 env — off | shadow')
// ─────────────────────────────────────────────────────────
check('기본 shadow · off 만 끈다 · 그 밖의 값(on 포함)은 shadow',
  hotLaneModeOf({}) === 'shadow' && hotLaneModeOf({ [HOT_LANE_ENV]: 'off' }) === 'off' && hotLaneModeOf({ [HOT_LANE_ENV]: ' off ' }) === 'off'
    && hotLaneModeOf({ [HOT_LANE_ENV]: 'on' }) === 'shadow' && hotLaneModeOf({ [HOT_LANE_ENV]: 'shadow' }) === 'shadow')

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
  check(`기준 ${BASE} 의 원본을 읽었다`, supplySrc !== null && releaseSrc !== null, '기준 ref 가 없다 — git fetch 뒤 다시')
  if (supplySrc !== null && releaseSrc !== null) {
    const dir = mkdtempSync(join(tmpdir(), 'hot-lane-base-'))
    try {
      writeFileSync(join(dir, 'source-slot-release.ts'), releaseSrc)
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
  const frozen: [string, string][] = [
    ['scripts/lib/micro-seed-supply.mts', 'planAutoFetch'],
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
console.log('\n⑦ 정적 — 수집기 그림자 자리 · 공급 쪽 파일')
// ─────────────────────────────────────────────────────────
{
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const collector = strip(readFileSync(join(ROOT, 'scripts/micro-seed-collect-navercafe.mts'), 'utf-8'))
  const planAt = collector.indexOf('const plan = planAutoFetch(')
  const shadowAt = collector.indexOf("if (hotLaneModeOf(process.env) === 'shadow') {")
  const detailAt = collector.indexOf('let detailRequests = 0')
  const block = shadowAt < 0 ? '' : collector.slice(shadowAt, detailAt)
  check('🔴 그림자는 고르기 뒤 · 본문 열기 앞에서 한 번 · shadow 일 때만', planAt > 0 && shadowAt > planAt && detailAt > shadowAt
    && collector.split('hotLaneShadowLine(').length === 2)
  check('🔴 그림자는 계획을 읽기만 한다(고른 글 · 계획을 바꾸는 손 없음)',
    block.length > 0 && !/plan\s*=[^=]|plan\.picked\s*=[^=]|plan\.(picked|skipped)\.(push|splice|pop|shift|unshift|sort|reverse|fill|copyWithin)\(|detailRequests|markRun\(/.test(block))
  check('🔴 쓰기 실패를 삼킨다(try/catch · stderr 한 줄)', /try \{[\s\S]*appendFileSync\([\s\S]*\} catch \(e\) \{\s*console\.error\(/.test(block))
  check('🔴 그림자 줄에 제목 · 본문이 들어갈 길이 없다', !/originalTitle|rawBody|bodyHead|title/.test(block))
  const supply = readFileSync(join(ROOT, 'scripts/lib/micro-seed-supply.mts'), 'utf-8')
  check('🔴 수집 순서 파일(micro-seed-supply)에 화제 코드가 없다', !/hot-lane|hotLane|HOT_LANE/.test(supply))
  const workset = readFileSync(join(ROOT, 'src/lib/supply-workset.ts'), 'utf-8')
  check('🔴 공급 선정(supply-workset)에 화제 코드가 없다 — 예약 자리는 PR-B', !/hot-lane|hotLane|HOT_LANE|hotSlots|pickLane/.test(workset))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패`)
if (fail > 0) process.exit(1)
