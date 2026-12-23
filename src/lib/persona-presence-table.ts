/**
 * Persona **존재 곡선 표** — 원형 7개 × 24칸 p(h) · 🔴 데이터와 산수뿐. import 0 · DB · 시계 · 네트워크 없음
 *
 * 🔴 **수면 바닥 p(`SLEEP_FLOOR` · 0.02~0.05 · 0 금지)가 새벽 비중을 거의 전부 정한다.**
 *    01:00~05:59 의 칸은 대부분 바닥값이다 — 이 표로 계산하면 바닥 0 → 1.1% · 0.02 → 2.6% · 0.03 → 3.3% · 0.04 → 4.0% · 0.05 → 4.7%
 *    (2026-12-22 계산 · 값은 `check:persona-presence` ② 가 이 파일에서 Σp(h)/N 으로 다시 계산해 출력한다 — 이 줄과 어긋나면 출력이 맞다).
 *    0 이면 「드물게 새벽에 말한다」가 사라지고 추첨 분모가 0 이 된다 — 그래서 0 보다 크다.
 *    7일 관측(`ops:rhythm` §6)이 3~5% 밖이면 고칠 값은 이 바닥 한 값이다(규칙 더함 0 · 고친 날부터 7일을 다시 센다).
 *
 * 무엇인가: Persona 한 사람이 KST 그 시에 「여기 와 있을」 정도(0 < p ≤ 1). 켜짐/꺼짐 창이 아니다 — 모든 댓글 자리가
 *    이 값으로 줄을 세우고(`persona-presence` · 정렬 키 −ln(1−u)/p) 아무도 거르지 않는다.
 *    대화 시계(`persona-thread-plan` `activityRateAt`)도 이 표의 커뮤니티 평균(`communityPresenceAt`)을 낮 평균 1 로 맞춰 읽는다 —
 *    새벽이 한 곳(이 표)에서 저절로 나온다.
 *
 * 원형은 카드 `identity` 의 구조 칸으로 한 번 가른다(`persona-presence` `archetypeOf` · 2026-12-19 209장 실측).
 *    교대 · 야간 원형은 없다 — 209장에 0명이다(데이터에 없는 원형을 만들지 않는다).
 * 개인 변형(시간 이동 · 올빼미 · 진폭 · 불면)은 코드 해시와 카드 칸에서 계산한다 — 저장하지 않는다(DB write 0).
 */

export const PRESENCE_ARCHETYPES = ['직장인', '육아', '돌봄', '자영업', '시간여유', '파트타임', '전업'] as const
export type PresenceArchetype = (typeof PRESENCE_ARCHETYPES)[number]

/** 🔴 수면 바닥 — 위 머리 주석. 이 값 하나가 새벽 비중을 정한다 */
export const SLEEP_FLOOR = 0.03
const F = SLEEP_FLOOR

/**
 * 원형별 p(h) — 칸 순서는 KST 0시 … 23시. 값은 원형의 하루(출근 · 점심 · 퇴근 · 아이 · 돌봄 · 가게)를 옮긴 것이고
 *    낮(09~16시)이 저녁보다 조금 두껍다 — 원천 글이 쓰인 시각 분포(`cycle-schedule` weight · 낮 바퀴가 가장 크다)와 같은 모양이다.
 */
export const PRESENCE_TABLE: Readonly<Record<PresenceArchetype, readonly number[]>> = {
  //        0    1      2      3      4      5    6    7    8    9   10   11   12   13   14   15   16   17   18   19   20   21   22   23
  직장인: [0.07, F, F, F, F, F, 0.10, 0.45, 0.35, 0.15, 0.15, 0.20, 0.60, 0.25, 0.15, 0.15, 0.20, 0.25, 0.40, 0.45, 0.60, 0.70, 0.55, 0.20],
  // 영유아 — 밤중에 한 번씩 깬다(바닥의 1.5배)
  육아: [0.07, F * 1.5, F * 1.5, F * 1.5, F * 1.5, F, 0.10, 0.25, 0.30, 0.55, 0.70, 0.60, 0.45, 0.65, 0.65, 0.50, 0.35, 0.25, 0.20, 0.25, 0.35, 0.55, 0.55, 0.20],
  돌봄: [0.07, F, F, F, F, F, 0.15, 0.30, 0.40, 0.50, 0.55, 0.50, 0.40, 0.55, 0.60, 0.50, 0.35, 0.25, 0.25, 0.30, 0.40, 0.55, 0.45, 0.20],
  // 가게 문을 늦게 닫는다 — 자정 앞뒤가 다른 원형보다 두껍다
  자영업: [0.10, F, F, F, F, F, 0.05, 0.15, 0.30, 0.35, 0.30, 0.25, 0.40, 0.50, 0.55, 0.40, 0.30, 0.25, 0.25, 0.30, 0.40, 0.55, 0.65, 0.30],
  시간여유: [0.07, F, F, F, F, F, 0.10, 0.30, 0.45, 0.70, 0.80, 0.65, 0.50, 0.65, 0.75, 0.70, 0.50, 0.35, 0.30, 0.35, 0.45, 0.55, 0.45, 0.20],
  파트타임: [0.07, F, F, F, F, F, 0.10, 0.30, 0.40, 0.30, 0.30, 0.40, 0.60, 0.50, 0.65, 0.65, 0.50, 0.35, 0.30, 0.35, 0.50, 0.60, 0.50, 0.20],
  전업: [0.07, F, F, F, F, F, 0.10, 0.30, 0.45, 0.75, 0.85, 0.70, 0.50, 0.70, 0.80, 0.70, 0.45, 0.30, 0.25, 0.35, 0.45, 0.60, 0.45, 0.20],
}

/**
 * 🔴 **새벽 = KST 01:00~05:59**(1~5시 다섯 칸). 목표 3~5% 를 세운 원천 실측(12-19 목록 관측 · 01~05시 합 ÷ 24시간 = 3.3%)과 같은 창이다.
 *    불면 배수 · 새벽 비중 · 새벽 인원 · 관측(`ops:rhythm` §6)이 모두 이 창 하나를 읽는다.
 */
export const PRESENCE_DAWN_HOURS: readonly number[] = [1, 2, 3, 4, 5]
/** 낮 = KST 09:00~16:59 — 대화 시계를 이 여덟 칸의 평균이 1 이 되게 맞춘다 */
export const PRESENCE_DAY_HOURS: readonly number[] = [9, 10, 11, 12, 13, 14, 15, 16]

/** 불면 변형 — 갱년기 진행중 카드는 새벽 칸 p 에 이 배수(2026-12-22 창업자 동의 Q-2 · ×4 면 31명이 새벽의 ≈41% 를 가져간다) */
export const INSOMNIA_FACTOR = 2.5
/** 개인 시간 이동(시) — 코드 해시로 셋 중 하나 */
export const PRESENCE_SHIFTS: readonly number[] = [-1, 0, 1]
/** 올빼미 몫 · 올빼미는 곡선이 한 시간 더 늦다 */
export const OWL_SHARE = 0.1
export const OWL_SHIFT = 1
/** 진폭 — 코드 해시로 [하한, 상한) 에서 고르게 */
export const AMP_RANGE: readonly [number, number] = [0.8, 1.2]

/**
 * 🔴 **카드 209장 원형 분포**(2026-12-19 실측 · 운영 DB 읽기만 · 작업 폴더 `presence/archetype-209.json` 의 dist) — 표로 들고 간다.
 *    `insomnia` = 그 원형 중 갱년기 진행중(불면 변형) 수 · 합 31. 커뮤니티 평균은 이 표로 계산한다(DB 를 읽지 않는다).
 *    🔴 바꿀 때는 카드를 다시 잰다(손으로 몫을 옮기지 않는다).
 */
export const PERSONA_ARCHETYPE_DIST: Readonly<Record<PresenceArchetype, { total: number; insomnia: number }>> = {
  직장인: { total: 47, insomnia: 10 },
  육아: { total: 40, insomnia: 0 },
  돌봄: { total: 30, insomnia: 4 },
  자영업: { total: 27, insomnia: 8 },
  시간여유: { total: 26, insomnia: 2 },
  파트타임: { total: 26, insomnia: 5 },
  전업: { total: 13, insomnia: 2 },
}

const isDawn = (h: number): boolean => PRESENCE_DAWN_HOURS.includes(h)
const cell = (a: PresenceArchetype, h: number): number => PRESENCE_TABLE[a][((h % 24) + 24) % 24]!

/**
 * 🔴 **커뮤니티 평균 존재 Σp(h)/N** — 이 표 · 분포 · 변형 규칙의 기댓값(이동 셋 고르게 · 올빼미 몫 · 진폭 평균 1 · 불면 수).
 *    대화 시계(`activityRateAt`)와 검사의 새벽 비중이 이것 하나를 읽는다. 0 ≤ hourKst ≤ 23 밖은 24 로 감는다.
 */
export function communityPresenceAt(hourKst: number): number {
  const h = ((Math.floor(hourKst) % 24) + 24) % 24
  let sum = 0
  let n = 0
  for (const a of PRESENCE_ARCHETYPES) {
    const { total, insomnia } = PERSONA_ARCHETYPE_DIST[a]
    const meanAt = (extra: number): number =>
      PRESENCE_SHIFTS.reduce((s, sh) => s + cell(a, h - sh - extra), 0) / PRESENCE_SHIFTS.length
    const base = (1 - OWL_SHARE) * meanAt(0) + OWL_SHARE * meanAt(OWL_SHIFT)
    const dawnBoost = isDawn(h) && total > 0 ? 1 + ((INSOMNIA_FACTOR - 1) * insomnia) / total : 1
    sum += total * base * dawnBoost
    n += total
  }
  return n === 0 ? 0 : sum / n
}

/** 24칸 커뮤니티 평균 중 새벽(`PRESENCE_DAWN_HOURS`) 몫 — 🔴 표가 내는 새벽 비중 */
export function presenceDawnShare(): number {
  const all = Array.from({ length: 24 }, (_, h) => communityPresenceAt(h))
  const total = all.reduce((a, b) => a + b, 0)
  return total === 0 ? 0 : PRESENCE_DAWN_HOURS.reduce((a, h) => a + all[h]!, 0) / total
}
