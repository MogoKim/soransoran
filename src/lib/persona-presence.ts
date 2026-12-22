/**
 * Persona **존재 곡선** — 「이 사람이 지금 여기 와 있을 정도」와 그것으로 줄 세우기 · 🔴 순수 함수. DB · 시계 · 네트워크 없음
 *
 * 🔴 켜짐/꺼짐 창이 아니다 — 아무도 거르지 않는다. 모든 댓글 자리(첫 댓글 · 추가 댓글 새 사람 · 운영 수동 레인 댓글러)가
 *    같은 정렬 키 `presenceRankKey(u, p(지금))` 오름차순으로 후보를 세운다(가중 추첨을 순서로 쓴 것 · 지수 시계 경주).
 *    p 가 큰 사람이 앞에 설 확률이 p 에 비례하고, p 가 작은 사람(새벽의 대부분)도 드물게 앞에 선다.
 *    부르는 쪽은 그 순서대로 서 보고 만들 수 없는 조합만 건너뛴다 — 순서가 있어서 「고를 사람 없음」이 생기지 않는다.
 *
 * 표(원형 × 24칸 · 바닥값 · 분포)는 `persona-presence-table` 하나다. 카드 `activityRhythm` 은 읽지 않는다(2026-12-22 Q-1 · 열은 둔다).
 */
import { kstHourOf, unitOf } from './persona-thread-plan'
import {
  AMP_RANGE, INSOMNIA_FACTOR, OWL_SHARE, OWL_SHIFT, PRESENCE_DAWN_HOURS, PRESENCE_SHIFTS, PRESENCE_TABLE,
  type PresenceArchetype,
} from './persona-presence-table'

export type PresenceParams = {
  archetype: PresenceArchetype
  /** 원형 곡선을 옮기는 시(−1 · 0 · +1) */
  shift: number
  /** 올빼미 — 곡선이 `OWL_SHIFT` 시 더 늦다 */
  owl: boolean
  /** 진폭(0.8~1.2) */
  amp: number
  /** 불면 변형 — 새벽 칸 × `INSOMNIA_FACTOR` */
  insomnia: boolean
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * 🔴 **원형 — 카드 `identity` 의 구조 칸으로 한 번 가른다**(2026-12-19 209장 분류 열쇠 그대로 · 앞 줄이 이긴다).
 *    영유아 자녀 → 육아 · 부모 돌봄 상시 → 돌봄 · 직장* → 직장인 · 파트타임 · 자영업 · 전업(옛 카드 「주부」 포함) ·
 *    그 밖(구직 · 은퇴 · 비었음) → 시간여유. 자유 텍스트를 읽지 않는다.
 */
export function archetypeOf(identity: unknown): PresenceArchetype {
  const id = identity !== null && typeof identity === 'object' && !Array.isArray(identity) ? identity as Record<string, unknown> : {}
  const bands = Array.isArray(id.childrenAgeBands) ? id.childrenAgeBands : []
  if (bands.includes('영유아')) return '육아'
  if (str(id.parentCare) === '상시') return '돌봄'
  const work = str(id.workStatus)
  if (work.startsWith('직장')) return '직장인'
  if (work.startsWith('파트타임')) return '파트타임'
  if (work.startsWith('자영업')) return '자영업'
  if (work.startsWith('전업') || work.startsWith('주부')) return '전업'
  return '시간여유'
}

/**
 * 🔴 **한 사람의 존재 변수** — 같은 카드 · 같은 코드면 언제 불러도 같다(결정적 · 저장 0).
 *    원형은 `archetypeOf` · 불면은 카드 `identity.menopauseStatus` 가 「진행중」 · 이동 · 올빼미 · 진폭은 코드 해시.
 */
export function presenceParamsOf(identity: unknown, code: string): PresenceParams {
  const id = identity !== null && typeof identity === 'object' && !Array.isArray(identity) ? identity as Record<string, unknown> : {}
  const shift = PRESENCE_SHIFTS[Math.min(PRESENCE_SHIFTS.length - 1, Math.floor(unitOf('presence-shift', code) * PRESENCE_SHIFTS.length))]!
  return {
    archetype: archetypeOf(identity),
    shift,
    owl: unitOf('presence-owl', code) < OWL_SHARE,
    amp: AMP_RANGE[0] + (AMP_RANGE[1] - AMP_RANGE[0]) * unitOf('presence-amp', code),
    insomnia: str(id.menopauseStatus) === '진행중',
  }
}

/** 🔴 **이 사람의 KST 그 시 존재** — 0 < p ≤ 1. 표 칸(이동 · 올빼미만큼 옮긴) × 진폭 × (새벽이고 불면이면 배수) */
export function presenceOf(persona: PresenceParams, hourKst: number): number {
  const h = ((Math.floor(hourKst) % 24) + 24) % 24
  const from = (((h - persona.shift - (persona.owl ? OWL_SHIFT : 0)) % 24) + 24) % 24
  const dawn = persona.insomnia && PRESENCE_DAWN_HOURS.includes(h) ? INSOMNIA_FACTOR : 1
  return Math.min(1, PRESENCE_TABLE[persona.archetype][from]! * persona.amp * dawn)
}

/** 이 시각(UTC ms)의 존재 — KST 시로 본다 */
export function presenceAtMs(persona: PresenceParams, nowMs: number): number {
  return presenceOf(persona, kstHourOf(nowMs))
}

/**
 * 🔴 **정렬 키 −ln(1−u)/p** — 오름차순으로 세우면 맨 앞이 p 가중 추첨 한 번과 같은 분포다(지수 시계 경주).
 *    u ∈ [0, 1) 는 부르는 쪽의 씨앗(`unitOf(글 · 순번 · 사람)`)이다. p 가 0 이하 · 수가 아니면 맨 뒤(∞)다 — 거르지 않는다.
 *    p 가 모두 같으면 순서는 u 오름차순 그대로다.
 */
export function presenceRankKey(u: number, p: number): number {
  return p > 0 ? -Math.log(1 - u) / p : Number.POSITIVE_INFINITY
}
