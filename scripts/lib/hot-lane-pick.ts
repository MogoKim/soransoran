/**
 * 🔴 **화제 레인 — 화제 후보 · 몫 · 그림자 한 줄 (순수 함수)** (2026-12-23 PR-A 그림자 · 2026-12-24 PR-B 켜는 길)
 *
 * 왜 있나: 수집 순서는 「게시 최신 → 글 번호」 하나다(2026-12-12 A). 그 순서는 시간대 충실도를 지키지만, 회차마다 몫이
 *   2~4편이라 방금 올라온 글만 열린다 — 댓글이 붙은 지 몇 시간 된 화제 글은 구조적으로 몫 밖이다(`OVER_MAX` · 영구 손실).
 *   화제 레인은 그 몫 가운데 작은 자리를 떼어 「댓글이 많이 붙은 글」 을 먼저 연다. 화제 자리가 그 손실의 유일한 구제 길이다.
 *
 * 🔴 **모드**(`SORAN_HOT_LANE` · 기본 shadow) — 끄는 길은 env 하나다.
 *    · shadow: 수집기가 지금 고르기(`planAutoFetch`)를 **끝낸 뒤** `hotLaneShadowLine` 으로 그림자 파일에 한 줄 남길 뿐이다 —
 *      요청 0 · 고른 글 0 · 기록 모양 0 변경(동등성: `hot-lane-pick-check` P-8 500벌).
 *    · on(PR-B): **화제 몫은 바퀴가 정한다**(🟣 P-1). 실행기가 H = ⌈R × h⌉(R = 이 바퀴 읽는 수)를 env `SORAN_COLLECT_HOT_LEFT` 로
 *      넘기고 카페가 연 화제 본문(회차 기록 `hotDetailRequests`)만큼 줄인다 — 카페 사이 정보 공유 없이 바퀴 합이 H 를 넘지 않는다.
 *      카페 안 몫 = min(남은 H, 그 카페 화제 후보 수, 카페 몫 q.quota). 수집기는 `hotLaneCandidates` 순서 그대로 id 목록을
 *      `planAutoFetch(rows, { max: q.quota, hot })` 에 넘기고, `planAutoFetch` 가 이미 연 글 · 자동 제외를 거른 뒤 그 몫까지 먼저 담는다.
 *      **요청 총량은 그대로다** — 화제 자리는 카페 몫 `max` 안에서 나뉜다. 연 글에는 `pickLane`('hot' | 'fresh' · `src/lib/pick-lane.ts`)
 *      표식이 붙어 큐 증거까지 간다(8홉 · `hot-lane-wire-check`). 공급은 덮기 자리에서 화제 몫 바닥을 예약한다(`supply-workset` · 🟣 P-2).
 *    · off: 그림자도 화제 자리도 없다.
 * 🔴 화제 정렬(댓글 내림차순)은 **여기에만** 있다 — 수집 순위 정본(`sortBySourceRank`) · `planAutoFetch` 의 정본 루프는 안 바뀐다.
 *    「댓글 순」 은 **카페 안**에서만이다. 카페 사이는 먼저 도는 카페가 먼저 쓴다(카페 순서는 바퀴마다 씨앗으로 섞인다).
 * 🔴 DB · 네트워크 · 파일 · 시계 없음. 시각은 부르는 쪽이 넘긴다.
 */
import { pickCandidateOf, READ_SEAT_STAGE, type ListRowTiming } from '../../src/lib/collect-sources'
import { CYCLES, cycleIndexAt, cyclePublishWindow, SUPPLY_CYCLE_MINUTES } from '../../src/lib/cycle-schedule'
import { kstMidnight, profileOf, type RuntimeStage } from '../../src/lib/scale-profile'
import { HOT_LANE_SHARE } from '../../src/lib/pick-lane'
import { withinEligibilityWindow } from '../../src/lib/source-slot-release'

export { HOT_LANE_SHARE }

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MINUTES = 24 * 60
const KST_OFFSET_MS = 9 * HOUR_MS

/** 🔴 모드 env — `off | shadow | on`. 기본은 shadow(로그만) · 모르는 값도 shadow 다(켜는 것은 정확히 `on` 하나) */
export const HOT_LANE_ENV = 'SORAN_HOT_LANE'
export type HotLaneMode = 'off' | 'shadow' | 'on'
export function hotLaneModeOf(env: Readonly<Record<string, string | undefined>>): HotLaneMode {
  const v = (env[HOT_LANE_ENV] ?? '').trim()
  return v === 'off' ? 'off' : v === 'on' ? 'on' : 'shadow'
}

/**
 * 🔴 실행기 → 수집기 env(🟣 P-1) — 이 바퀴 **남은 화제 몫**(⌈R × h⌉ 에서 앞 카페가 연 화제 본문을 뺀 값).
 *    `READ_LEFT_ENV` 와 같은 길이다. 숫자가 아니면 null — 수집기는 손 실행으로 보고 지금 바퀴 R 로 ⌈R × h⌉ 를 쓴다.
 */
export const HOT_LEFT_ENV = 'SORAN_COLLECT_HOT_LEFT'
export function hotLeftOf(env: Readonly<Record<string, string | undefined>>): number | null {
  const v = env[HOT_LEFT_ENV]
  return v !== undefined && /^\d+$/.test(v) ? Number(v) : null
}
/**
 * 🔴 **화제 문턱 T** — 목록에서 본 댓글 수 ≥ 10. 옛 반응 많음 문턱(5)을 옮기지 않고 다시 쟀다:
 *    12-22 실측 6h 안 댓글 10+ 가 A 325 · B 37 · C 28 · D 3 편 — 하루 화제 읽기 약 30편을 넉넉히 덮는다.
 */
export const HOT_LANE_MIN_COMMENTS = 10
/**
 * 🔴 **화제 나이 상한 4h**(목록 시각 기준) — 공개 자격 창 6h(`ELIGIBILITY_WINDOW_MS`) 안에 공개되려면
 *    공급(+15분) · 큐 대기를 지나도 남는 여유 2h 가 필요하다. 창 자체(6h)는 `pickCandidateOf` 가 먼저 본다.
 */
export const HOT_LANE_MAX_AGE_MS = 4 * HOUR_MS

/** 목록 한 줄 — 후보 판정(`pickCandidateOf`) 입력에 댓글 수 · 읽었는가를 더한 모양(수집기 목록 행이 그대로 맞는다) */
export type HotLaneRow = ListRowTiming & { sourceCommentCount: number | null; sourceCommentCountRead: boolean }
export type HotLanePick = { id: string; comments: number; ageH: number }
export type HotLaneResult = { H: number; hotCandidates: number; wouldPick: HotLanePick[] }

/** ⌈R × h⌉ — R · h 가 0 이하이거나 수가 아니면 0 */
export function hotLaneQuota(R: number, h: number = HOT_LANE_SHARE): number {
  const r = Number.isFinite(R) ? Math.max(0, Math.floor(R)) : 0
  const share = Number.isFinite(h) ? Math.min(1, Math.max(0, h)) : 0
  return r === 0 || share === 0 ? 0 : Math.ceil(r * share)
}

/**
 * 🔴 **화제 후보 — 화제 자리에서 열 순서 그대로** — 한 카페 목록(부르는 쪽이 이미 연 글 · 자동 제외 플래그를 뺀 줄)에서.
 *    후보 = 지금 후보(`pickCandidateOf` — 댓글 ≥1 · 6h 창 · 고정 글 아님) ∩ **정확한 게시 시각 줄**(날짜만 아는 줄은 나이를 모른다)
 *           ∩ 댓글 수를 읽은 줄 ∩ 댓글 ≥ T ∩ 목록 시각 기준 나이 ≤ 4h.
 *    순서 = 댓글 내림차순 → 게시 최신 → 글 번호(코드 포인트 — 정본 정렬의 결정적 열쇠와 같은 방향). 몫으로 자르지 않는다.
 */
export function hotLaneCandidates(input: {
  rows: readonly HotLaneRow[]
  nowMs: number
  T?: number
  maxAgeMs?: number
}): { id: string; comments: number; postedMs: number }[] {
  const T = input.T ?? HOT_LANE_MIN_COMMENTS
  const maxAgeMs = input.maxAgeMs ?? HOT_LANE_MAX_AGE_MS
  const cands: { id: string; comments: number; postedMs: number }[] = []
  for (const r of input.rows) {
    if (r.sourcePostedAt === null || r.sourceCommentCountRead !== true) continue
    const comments = r.sourceCommentCount
    if (comments === null || !(comments >= T)) continue
    const postedMs = Date.parse(r.sourcePostedAt)
    if (!Number.isFinite(postedMs)) continue
    // 🔴 6h 창 · 고정 글 · 댓글 ≥1 은 지금 후보 판정을 **불러서** 본다 — 같은 규칙을 두 벌 두지 않는다
    if (pickCandidateOf({ ...r, commentCount: comments }, input.nowMs) === null) continue
    if (input.nowMs - postedMs > maxAgeMs) continue
    cands.push({ id: r.sourceArticleId, comments, postedMs })
  }
  cands.sort((a, b) => b.comments - a.comments || b.postedMs - a.postedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return cands
}

/** 🔴 **골랐을 글**(그림자) — 화제 후보 앞에서 H = ⌈R × h⌉ 편 */
export function pickHotLane(input: {
  rows: readonly HotLaneRow[]
  nowMs: number
  R: number
  h?: number
  T?: number
  maxAgeMs?: number
}): HotLaneResult {
  const H = hotLaneQuota(input.R, input.h ?? HOT_LANE_SHARE)
  const cands = hotLaneCandidates(input)
  return {
    H,
    hotCandidates: cands.length,
    wouldPick: cands.slice(0, H).map((c) => ({
      id: c.id, comments: c.comments, ageH: Math.round(Math.max(0, input.nowMs - c.postedMs) / HOUR_MS * 100) / 100,
    })),
  }
}

/**
 * 🔴 **켜진 화제 자리(on) — 이 카페가 `planAutoFetch` 에 넘길 값**(🟣 P-1).
 *    몫 = min(남은 바퀴 화제 몫, 이 카페 화제 후보 수, 카페 몫). id 는 화제 순서 그대로 전부 넘긴다 —
 *    이미 연 글 · 자동 제외가 섞여 있어도 `planAutoFetch` 가 거르고 다음 후보로 몫을 채운다.
 */
export function hotLanePlan(input: { rows: readonly HotLaneRow[]; nowMs: number; hotLeft: number; quota: number }): { ids: string[]; max: number } {
  const ids = hotLaneCandidates(input).map((c) => c.id)
  const n = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0)
  return { ids, max: Math.min(n(input.hotLeft), ids.length, n(input.quota)) }
}

/**
 * 🔴 **이 목록을 받는 공급 시각** — 목록 시각 뒤 첫 공급 회차(`SUPPLY_CYCLE_MINUTES` = 수집 바퀴 + `SUPPLY_AFTER_COLLECT_MINUTES`).
 *    정상 바퀴면 「그 바퀴 시작 + 15분」 이고, 카페를 늦게 읽어 그 공급이 지나갔으면 다음 공급이다(그 공급은 이 파일을 못 본다).
 */
export function nextSupplyAtMs(listedAtMs: number): number {
  const dayStart = kstMidnight(new Date(listedAtMs)).getTime()
  let best = Number.POSITIVE_INFINITY
  for (const dayOffset of [0, 1]) {
    for (const m of SUPPLY_CYCLE_MINUTES) {
      const t = dayStart + (m + dayOffset * DAY_MINUTES) * MINUTE_MS
      if (t > listedAtMs && t < best) best = t
    }
  }
  return best
}

/**
 * 🔴 **그 공급 회차가 사는 자리** — 공급 수요 지평(`publishable-stock.upcomingSlots`)의 달력 모양:
 *    지금 공개 창 끝까지의 자리 + 다음 창 첫 자리 1칸. 자리표는 수집기가 쓰는 단계(`READ_SEAT_STAGE`) 하나다.
 *    🔴 지평 함수는 DB(오늘 발행 수)를 읽어 수집기에서 부를 수 없다 — 「제때 나간 날」 의 지평과 같은지 검사가 잰다.
 */
export function supplyHorizonSlotsMs(supplyAtMs: number, stage: RuntimeStage = READ_SEAT_STAGE): number[] {
  const dayStart = kstMidnight(new Date(supplyAtMs)).getTime()
  const nowMinute = Math.floor((supplyAtMs - dayStart) / MINUTE_MS)
  const idx = cycleIndexAt(nowMinute)
  const w = idx === null ? null : cyclePublishWindow(idx)
  if (w === null) return []
  const end = nowMinute < CYCLES[0]!.minute ? w.end - DAY_MINUTES : w.end
  const minutes = [...new Set(profileOf(stage).slots.map((s) => s.hour * 60 + s.minute))].sort((a, b) => a - b)
  const all = [...minutes, ...minutes.map((m) => m + DAY_MINUTES)]
  const inWindow = all.filter((m) => m >= nowMinute && m < end)
  const next = all.find((m) => m >= end)
  return [...inWindow, ...(next === undefined ? [] : [next])].map((m) => dayStart + m * MINUTE_MS)
}

/**
 * 🔴 **그 자리 가운데 6h 안에 드는 자리** — 공급의 슬롯 자격(`supply-workset` `valid` = 정본 `judgeSlotRelease` ③)과
 *    같은 함수(`withinEligibilityWindow` · 정확 시각이면 게시 시각이 곧 어린 끝이다)로 잰다.
 */
export function linkableSlotsOf(postedMs: number, slotsMs: readonly number[]): number[] {
  return slotsMs.filter((s) => withinEligibilityWindow(postedMs, s))
}

/** KST 표기 ISO(`…+09:00`) — 사람이 읽는 기록은 KST 로 쓴다 */
export function kstIsoOf(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().replace('Z', '+09:00')
}

/** 그림자 파일 이름 — `hot-lane-shadow-<KST YYYY-MM-DD>.jsonl` */
export function hotLaneShadowFileName(atMs: number): string {
  return `hot-lane-shadow-${kstIsoOf(atMs).slice(0, 10)}.jsonl`
}

export type HotLaneShadowLine = {
  at: string
  sourceKey: string
  R: number
  H: number
  hotCandidates: number
  /** 🔴 골랐을 글 — 글 번호 · 댓글 수 · 나이 · 그 글이 다음 공급 시각에 들 자리 수. 제목 · 본문 조각은 싣지 않는다 */
  wouldPick: (HotLanePick & { linkableSlots: number })[]
  /** 골랐을 글 가운데 지금 고르기(최신 순)도 이미 고른 수 */
  alreadyPicked: number
  nextSupplyAt: string
  /** 골랐을 글 가운데 하나라도 들 수 있는 그 공급 회차의 자리 수(합집합) */
  linkableSlots: number
  mode: HotLaneMode
}

/**
 * 🔴 **그림자 한 줄** — 지금 고르기 결과(`picked`)는 읽기만 한다(바꾸지 않는다).
 *    R = 이 카페가 이번 바퀴에 여는 몫(`planAutoFetch` 의 `max`).
 */
export function hotLaneShadowLine(input: {
  sourceKey: string
  rows: readonly HotLaneRow[]
  listedAtMs: number
  R: number
  picked: readonly string[]
  mode: HotLaneMode
  stage?: RuntimeStage
}): HotLaneShadowLine {
  const res = pickHotLane({ rows: input.rows, nowMs: input.listedAtMs, R: input.R })
  const supplyAt = nextSupplyAtMs(input.listedAtMs)
  const horizon = supplyHorizonSlotsMs(supplyAt, input.stage)
  const picked = new Set(input.picked)
  // 🔴 골랐을 글은 전부 정확한 게시 시각 줄이다(`pickHotLane`) — 그 시각으로 잰다
  const postedById = new Map(input.rows.map((r) => [r.sourceArticleId, r.sourcePostedAt === null ? Number.NaN : Date.parse(r.sourcePostedAt)]))
  const union = new Set<number>()
  const wouldPick = res.wouldPick.map((p) => {
    const linkable = linkableSlotsOf(postedById.get(p.id) ?? Number.NaN, horizon)
    for (const s of linkable) union.add(s)
    return { ...p, linkableSlots: linkable.length }
  })
  return {
    at: kstIsoOf(input.listedAtMs),
    sourceKey: input.sourceKey,
    R: Math.max(0, Math.floor(input.R)),
    H: res.H,
    hotCandidates: res.hotCandidates,
    wouldPick,
    alreadyPicked: res.wouldPick.filter((p) => picked.has(p.id)).length,
    nextSupplyAt: kstIsoOf(supplyAt),
    linkableSlots: union.size,
    mode: input.mode,
  }
}
