/**
 * Persona 카드 **활동 리듬** — 🔴 순수 함수. DB · 시계 · 네트워크 없음
 *
 * 🔴 카드 `activityRhythm` 의 타입 · 판정 · DB 판독(Json → activeHours)이 여기 하나다(2026-12-17 · `scripts/persona-voice-profile.mts` 에서 옮김).
 *    읽는 곳: 추가 댓글 새 사람 자리(`persona-comment-followup-run`) · 첫 댓글 사람 순서(`persona-comment-source-db`) · 카드 생성 스크립트.
 *    「활동 시간」은 하루 평균 약 5시간인 「주로 쓰는 시간」이지 잠이 아니다(리듬 3판 S4).
 */

export type ActivityRhythm = {
  /** [시작시, 끝시) 구간들 */
  activeHours: [number, number][]
  weekdayBias: number
  burstiness: number
}

/** 🔴 활동 시간대가 말이 되는가 */
export function validateRhythm(r: ActivityRhythm): string | null {
  if (r.activeHours.length === 0) return 'activeHours 가 비어 있다'
  for (const [a, b] of r.activeHours) {
    if (!Number.isInteger(a) || !Number.isInteger(b)) return `시각이 정수가 아니다: [${a},${b}]`
    if (a < 0 || b > 24) return `0~24 범위를 벗어난다: [${a},${b}]`
    if (a >= b) return `시작이 끝보다 크거나 같다: [${a},${b}]`
  }
  // 🔴 구간이 겹치면 "언제 활동하나" 에 두 답이 생긴다
  const sorted = [...r.activeHours].sort((x, y) => x[0] - y[0])
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]![0] < sorted[i - 1]![1]) return `구간이 겹친다: ${JSON.stringify(sorted)}`
  }
  for (const [k, v] of [['weekdayBias', r.weekdayBias], ['burstiness', r.burstiness]] as const) {
    if (typeof v !== 'number' || Number.isNaN(v) || v < 0 || v > 1) return `${k} 는 0~1 이어야 한다: ${v}`
  }
  return null
}

/**
 * 🔴 **DB `Persona.activityRhythm`(Json) → activeHours.** 모양이 맞고 `validateRhythm` 을 통과한 값만 돌려준다.
 *    깨졌거나 비었으면 null — 소비처(추가 댓글 새 사람 자리 · 첫 댓글 사람 순서)는 null 을 「사실 없음 = 활동 시간 안」으로 쓴다.
 */
export function activeHoursOf(json: unknown): [number, number][] | null {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return null
  const r = json as Record<string, unknown>
  if (!Array.isArray(r.activeHours)) return null
  const hours: [number, number][] = []
  for (const x of r.activeHours) {
    if (!Array.isArray(x) || x.length !== 2 || typeof x[0] !== 'number' || typeof x[1] !== 'number') return null
    hours.push([x[0], x[1]])
  }
  if (typeof r.weekdayBias !== 'number' || typeof r.burstiness !== 'number') return null
  return validateRhythm({ activeHours: hours, weekdayBias: r.weekdayBias, burstiness: r.burstiness }) === null ? hours : null
}
