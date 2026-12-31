/**
 * 🔴 **고른 자리 표식 `pickLane`** (2026-12-24 · HOT-LANE 설계 3판 PR-B · 🟣 P-3) — 수집기가 그 글의 본문을 **왜** 열었나 하나.
 *
 *    'hot'   = 화제 자리로 열었다(정확 시각 · 목록 댓글 ≥ T · 목록 시각 기준 ≤ 4h — `scripts/lib/hot-lane-pick.ts`)
 *    'fresh' = 정본 순서(게시 최신 → 글 번호)로 열었다
 *    칸 없음 = 모른다 — 옛 기록 · 화제 레인이 꺼져 있거나 그림자일 때(`SORAN_HOT_LANE` ≠ on) · 이 레인이 없는 원천
 *
 * 🔴 **순위 성분이 아니라 표식이다.** 정본 정렬(`sortBySourceRank` · `compareReleaseRank`) · 발행 판정(`judgeSlotRelease`)은
 *    이 칸을 읽지 않는다. 읽는 곳은 공급 덮기 자리의 예약 바닥(`supply-workset` `selectJitWorkset`) 하나뿐이다.
 * 🔴 **8홉 화이트리스트**(🟣 P-3) — 얇은 행 → detail · raw-detail → 판정 입력 → 공급 행 → 생성 meta → 봉투 → 적재 후보 → 큐 증거.
 *    각 홉은 받은 칸만 옮기므로 홉마다 이 파일의 두 함수로 **그대로 옮기기만** 한다(모르는 값은 칸을 만들지 않는다 —
 *    shadow · off 의 파일 · 큐 기록은 한 글자도 안 바뀐다). 끝까지 간 것을 `hot-lane-wire-check` 가 실제 함수로 잠근다.
 */
export const PICK_LANES = ['hot', 'fresh'] as const
export type PickLane = (typeof PICK_LANES)[number]

/** 아는 값('hot' | 'fresh')만 그대로 — 그 밖은 null(모른다) */
export function pickLaneOf(v: unknown): PickLane | null {
  return v === 'hot' || v === 'fresh' ? v : null
}

/** 🔴 홉마다 쓰는 한 줄 — 아는 값이면 `{ pickLane }`, 모르면 칸을 만들지 않는다(`{}`) */
export function pickLaneField(v: unknown): { pickLane?: PickLane } {
  const lane = pickLaneOf(v)
  return lane === null ? {} : { pickLane: lane }
}

/**
 * 🔴 **화제 몫 h** — 읽는 수 R 가운데 화제 자리 비율. 수집은 H = ⌈R × h⌉(바퀴 수준 · 천장),
 *    공급은 덮기 자리 ⌈min(cap, n) × h⌉(바닥 · CAP 에서 안 잘리게)에 같은 값을 쓴다 — 두 벌 두지 않는다.
 *    근거: 하루 공개 50편 중 화제 6~10편(12~20%)이 목표다(설계 §1). 상수다 — env 로 벌리지 않는다(12-01 「장치를 붙이지 않는다」).
 */
export const HOT_LANE_SHARE = 0.25
