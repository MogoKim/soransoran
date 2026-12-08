/**
 * Persona cohort — 🔴 **버전이 붙은 대상 목록이 정본이다** (2026-09-08)
 *
 * 🔴 왜 cohort 인가.
 *    Wave 2 는 세 명을 스크립트에 못박아 처리했다. 그 방식은 안전했지만,
 *    남은 11명을 켜려면 스크립트를 또 만들어야 한다 — 회차마다 파일이 늘어난다.
 *    대신 **manifest 를 버전으로 관리**하고 도구는 하나만 둔다.
 *
 * 🔴 그래도 `--code` 인자는 받지 않는다. 대상은 manifest 에 있고,
 *    manifest 를 고치는 것은 커밋으로 남는다 — CLI 한 줄로 아무나 켜지 않는다.
 *
 * 🔴 순수 함수·상수만. DB 도 파일도 읽지 않는다.
 */

import { isPersonaCode, PERSONA_CODE_MAX, sortPersonaCodes } from './persona-code'

export type CohortId =
  | 'wave1-mvp' | 'wave2' | 'wave3-scale' | 'wave4-depth' | 'wave5-d10' | 'wave6-d20-canary' | 'wave7-d30' | 'wave8-d50' | 'wave9-pivot' | 'wave10-d100'

export type CohortManifest = {
  id: CohortId
  /** 사람이 읽을 한 줄 */
  purpose: string
  /** 🔴 이 회차의 대상. 순서는 코드순으로 고정한다 */
  codes: readonly string[]
  /** 이미 켜져 있어야 하는 선행 cohort */
  requires: readonly CohortId[]
}

/**
 * 🔴 **cohort 정본.** 새 회차는 여기에 추가한다 — 스크립트를 새로 만들지 않는다.
 *
 *    `wave3-scale` 은 Pool 20장 중 아직 없는 유효 카드 전부다.
 *    `P09` 는 빠져 있다 — Pool §7-1 의 어느 길이 목록에도 없고 카드에도 표현이 없어
 *    `readLengthBand` 가 읽지 못한다. 근거 없는 값을 사람이 채우면 그 카드는 추정값 위에 선다.
 */
export const COHORTS: Readonly<Record<CohortId, CohortManifest>> = {
  'wave1-mvp': {
    id: 'wave1-mvp',
    purpose: 'MVP 5명 — 최초 운영',
    codes: ['P05', 'P07', 'P10', 'P15', 'P17'],
    requires: [],
  },
  'wave2': {
    id: 'wave2',
    purpose: '1/day 안정화 — planner 364조합 전수 근거',
    codes: ['P01', 'P02', 'P11'],
    requires: ['wave1-mvp'],
  },
  'wave3-scale': {
    id: 'wave3-scale',
    purpose: '10/day 확장 — Pool 20장 중 남은 유효 카드 전부 (P09 제외)',
    codes: ['P03', 'P04', 'P06', 'P08', 'P12', 'P13', 'P14', 'P16', 'P18', 'P19', 'P20'],
    requires: ['wave1-mvp', 'wave2'],
  },
  /**
   * 🔴 **얇은 축 보강 회차** (2026-09-08).
   *    19명으로는 d10 이 139/140 이었다 — 여유가 없다. 그런데 인원을 아무나 늘리면
   *    이미 두터운 축만 더 두터워진다. 그래서 `persona-axis-coverage` 가 **측정한**
   *    얇은 축(별거 1 · 이혼 2 · 사별 2 · 비혼 2 · 자녀 초등 2 · 자녀 대학·취준 2 · 일:직장 2)을
   *    메우도록 P21~P25 를 설계했다 (Pool §5-0).
   */
  'wave4-depth': {
    id: 'wave4-depth',
    purpose: '얇은 축 보강 — 총 24명. 별거·이혼·사별·비혼·초등·대학취준·직장 축을 두텁게',
    codes: ['P21', 'P22', 'P23', 'P24', 'P25'],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale'],
  },
  /**
   * 🔴 **D10 최소 contract-valid 30명 회차** (2026-10-08).
   *    `persona-autogen` 이 결정론 생활사 · 말투 근거와 승인 creative(`persona30-creative-20261008-final.json`,
   *    sha256 273bd6b7…7fde83fa)로 만든 카드 6장 — quality PASS · canonical valid 6/6.
   *    🔴 P31 · P33 은 `VOICE_TOO_CLOSE` 로 카드도 cohort 도 없다. 구제하지 않는다.
   */
  'wave5-d10': {
    id: 'wave5-d10',
    purpose: 'D10 최소 contract-valid 30명 확보 — autogen 카드 6장 (P31·P33 VOICE_TOO_CLOSE 제외)',
    codes: ['P26', 'P27', 'P28', 'P29', 'P30', 'P32'],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth'],
  },
  /**
   * 🔴 **D20 canary 최소 contract-valid 40명 회차** (2026-10-15).
   *    승인 fixture의 생활사·creative와 동결 말투 스냅샷을 운영 검증기에 함께 통과시킨 카드 10장이다.
   *    이 manifest 승격만으로 DB 행을 만들거나 활성화하지 않는다.
   */
  'wave6-d20-canary': {
    id: 'wave6-d20-canary',
    purpose: 'D20 canary 최소 contract-valid 40명 확보 — 검증된 카드 10장',
    codes: ['P34', 'P35', 'P36', 'P37', 'P38', 'P39', 'P40', 'P41', 'P42', 'P43'],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10'],
  },
  /**
   * 🔴 **D30 계약 유효 60명 회차** (2026-11-14 · H3).
   *    D30 은 contract-valid ≥ 60 · stage-active ≥ 60 을 요구한다(`PERSONA_CANARY_FLOOR.d30`).
   *    기존 40명(P01~P43, P09·P31·P33 없음)은 배정 · 말투 · 코드 · 공개 범위를 그대로 두고,
   *    사람이 설계한 카드 20장(P44~P63, 30대 0)을 append-only 로 더한다 — 여유 3명(60 − 40 − 17).
   *    fixture `scripts/__fixtures__/persona-expansion-d30.json` 이 생활사 · creative · 표시명의 정본이다.
   *    🔴 이 manifest 만으로 DB 행을 만들거나 활성화하지 않는다. create → seed →
   *       check → activate 는 각각 20명 전원을 하나의 Serializable 트랜잭션으로 처리하고,
   *       같은 비증명일에 연속 수행한다. 중간 검증이 실패하면 활성화하지 않는다.
   */
  'wave7-d30': {
    id: 'wave7-d30',
    purpose: 'D30 계약 유효 60 확보 — 30대 제외 신규 20장',
    codes: [
      'P44', 'P45', 'P46', 'P47', 'P48', 'P49', 'P50', 'P51', 'P52', 'P53',
      'P54', 'P55', 'P56', 'P57', 'P58', 'P59', 'P60', 'P61', 'P62', 'P63',
    ],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10', 'wave6-d20-canary'],
  },
  /**
   * 🔴 **D50 계약 유효 100명 회차** (2026-11-23 · 창업자 11-19 #3·#6 · 11-22).
   *    D50 은 contract-valid ≥ 100 · stage-active ≥ 100 을 요구한다(`PERSONA_CANARY_FLOOR.d50`).
   *    기존 60명(P01~P63, P09·P31·P33 없음)은 배정 · 말투 · 코드 · 공개 범위를 그대로 두고, 사람이 설계한 카드 43장
   *    (P64~P106 = 승인 40 + 예비 3)을 append-only 로 더한다.
   *    fixture `scripts/__fixtures__/persona-expansion-d50.json` 이 생활사 · creative · 표시명의 정본이고,
   *    말투 묶음은 보충 v3 스냅샷(증거 시각 상한 고정)이 정본이다.
   *    🔴 이 manifest 만으로 DB 행을 만들거나 활성화하지 않는다. create → seed → check → activate 는 각각 43명 전원을
   *       하나의 Serializable 트랜잭션으로 처리하고, 같은 배포 창에서 이어서 한다.
   */
  'wave8-d50': {
    id: 'wave8-d50',
    purpose: 'D50 계약 유효 100 확보 — 신규 43장(30대 10 · 예비 3)',
    codes: [
      'P64', 'P65', 'P66', 'P67', 'P68', 'P69', 'P70', 'P71', 'P72', 'P73',
      'P74', 'P75', 'P76', 'P77', 'P78', 'P79', 'P80', 'P81', 'P82', 'P83',
      'P84', 'P85', 'P86', 'P87', 'P88', 'P89', 'P90', 'P91', 'P92', 'P93',
      'P94', 'P95', 'P96', 'P97', 'P98', 'P99', 'P100', 'P101', 'P102', 'P103',
      'P104', 'P105', 'P106',
    ],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10', 'wave6-d20-canary', 'wave7-d30'],
  },
  /**
   * 🔴 **35+ 피벗 회차** (2026-12-01 창업자 · 설계서 4판 2절 D). 사람이 설계한 카드를 append-only 로 더한다.
   *    66장 초안(P107~P172) 중 호스트 측정(운영 DB read-only)에서 ready 인 사람만 싣는다 — 막힌 번호는 비워 두고
   *    다시 쓰지 않는다(P31 · P33 선례). 대상은 승인 fixture `scripts/__fixtures__/persona-expansion-pivot.json` 의 코드와 같아야 한다.
   *    fixture 가 생활사 · creative · 표시명의 정본이고, 말투 묶음은 보충 v4 스냅샷이 정본이다.
   *    🔴 이 manifest 만으로 DB 행을 만들거나 활성화하지 않는다 — create → seed → check → activate 는 각각 회차 전원을
   *       한 Serializable 트랜잭션으로, 같은 배포 창에서 이어서 한다.
   */
  'wave9-pivot': {
    id: 'wave9-pivot',
    purpose: '35+ 피벗 — 35~44 중심 신규 카드',
    codes: [
      'P107', 'P108', 'P109', 'P110', 'P111', 'P112', 'P113', 'P114', 'P115', 'P116',
      'P117', 'P118', 'P119', 'P120', 'P121', 'P122', 'P123', 'P124', 'P125', 'P126',
      'P127', 'P128', 'P129', 'P130', 'P131', 'P132', 'P133', 'P134', 'P135', 'P136',
      'P137', 'P138', 'P139', 'P140', 'P141', 'P142', 'P143', 'P144', 'P145', 'P146',
      'P147', 'P148', 'P149', 'P150', 'P151', 'P152', 'P153', 'P154', 'P155', 'P156',
      'P157', 'P158', 'P159', 'P160', 'P161', 'P162', 'P163', 'P164', 'P165', 'P166',
      'P167', 'P168', 'P169', 'P170', 'P171', 'P172',
    ],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10', 'wave6-d20-canary', 'wave7-d30', 'wave8-d50'],
  },
  /**
   * 🔴 **D100 보충 회차** (2026-12-05 메인 · canary 하한 180 · 글 쓰는 명단 140). 사람이 설계한 카드를 append-only 로 더한다.
   *    40장 초안(P173~P212 · 12-07 만 나이 30~34 4 · 35~39 16 · 40~44 20) 중 호스트 측정(운영 DB read-only)에서 ready 인 사람만 싣는다 —
   *    막힌 번호는 비워 두고 다시 쓰지 않는다(P31 · P33 선례). 대상은 승인 fixture `scripts/__fixtures__/persona-expansion-d100.json` 의 코드와 같아야 한다.
   *    fixture 가 생활사 · creative · 표시명의 정본이고, 말투 묶음은 보충 v5 스냅샷이 정본이다.
   *    🔴 이 manifest 만으로 DB 행을 만들거나 활성화하지 않는다 — create → seed → check → activate 는 각각 회차 전원을
   *       한 Serializable 트랜잭션으로, 같은 배포 창에서 이어서 한다.
   */
  'wave10-d100': {
    id: 'wave10-d100',
    purpose: 'D100 보충 — 35~44 중심 신규 카드 · 명단 140',
    codes: [
      'P173', 'P174', 'P175', 'P176', 'P177', 'P178', 'P179', 'P180', 'P181', 'P182',
      'P183', 'P184', 'P185', 'P186', 'P187', 'P188', 'P189', 'P190', 'P191', 'P192',
      'P193', 'P194', 'P195', 'P196', 'P197', 'P198', 'P199', 'P200', 'P201', 'P202',
      'P203', 'P204', 'P205', 'P206', 'P207', 'P208', 'P209', 'P210', 'P211', 'P212',
    ],
    requires: ['wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10', 'wave6-d20-canary', 'wave7-d30', 'wave8-d50', 'wave9-pivot'],
  },
}

/** 🔴 P09 를 뺀 이유 — 코드에 적어 둔다. 다음 사람이 "왜 없지" 하고 채우지 않게 */
export const EXCLUDED_CODES: Readonly<Record<string, string>> = {
  P09: 'Pool §7-1 길이 목록 어디에도 없고 카드 voiceCore 에도 길이 표현이 없다 — readLengthBand 가 읽지 못한다. 근거 없이 채우지 않는다',
}

/**
 * 🔴 승인된 확장 원자료 — 경로와 digest 를 함께 커밋한다.
 *    실행 도구는 이 표에 있는 회차만 fixture 에서 표시명·creative 를 읽는다.
 *    파일 내용이 한 바이트라도 바뀌면 create·seed 전에 중단한다.
 */
export const COHORT_EXPANSION_FIXTURES: Readonly<Partial<Record<CohortId, { path: string; sha256: string }>>> = {
  'wave7-d30': {
    path: 'scripts/__fixtures__/persona-expansion-d30.json',
    sha256: '2320a3c97ea8560847bc7222ac129ad161d222b4805074292607a063cf752ee0',
  },
  'wave8-d50': {
    path: 'scripts/__fixtures__/persona-expansion-d50.json',
    sha256: '492f2dad1d54901ccef732bed3bfa0e355b71a70fb9dcff55f6ccff1e78bbca0',
  },
  'wave9-pivot': {
    path: 'scripts/__fixtures__/persona-expansion-pivot.json',
    sha256: '9e868dc2f2cda1efafea93617a6816342bf2b639acac2e42610475e8fd6b1932',
  },
  'wave10-d100': {
    path: 'scripts/__fixtures__/persona-expansion-d100.json',
    sha256: '60118a2d6052d33fabc204106cfadcfd10261ecb8d609a96227784d53654b20a',
  },
}

/**
 * 🔴 **production Persona 정본 universe** (2026-09-10).
 *
 *    cohort 의 codes 를 합친 것이다. **여기서 파생시킨다** —
 *    30명 목록을 어딘가에 다시 적으면 한쪽만 고쳐지는 날이 온다.
 *    `P09` 는 `EXCLUDED_CODES` 에 이유와 함께 빠져 있다.
 *
 * 🔴 순서를 **코드순으로 고정**한다. reference 배정이 이 순서에 의존하므로
 *    순서가 흔들리면 같은 Persona 가 다른 묶음을 받는다.
 */
export const PRODUCTION_PERSONA_CODES: readonly string[] = Object.freeze(
  // 🔴 숫자순(`persona-code`) — 두 자리끼리는 사전순과 같아 지금 순서 그대로다. P100 이 P10 · P11 사이에 끼지 않는다
  sortPersonaCodes(new Set(Object.values(COHORTS).flatMap((c) => c.codes))),
)

/** 🔴 이 코드가 정본 universe 에 있는가. 밖이면 임의로 채우지 않는다 */
export function isProductionPersonaCode(code: string): boolean {
  return PRODUCTION_PERSONA_CODES.includes(code)
}

export function cohortOf(id: string): CohortManifest | null {
  return (COHORTS as Record<string, CohortManifest>)[id] ?? null
}

/** 🔴 manifest 자체가 성립하는가 */
export function verifyManifest(m: CohortManifest): string[] {
  const out: string[] = []
  if (m.codes.length === 0) out.push('codes 가 비었다')
  // 🔴 형식 · 상한은 `persona-code` 하나가 정한다(2026-10-13 — 옛 P50 정규식 대체).
  //    범위를 넓혀도 안전한 이유: 실행 도구가 **정본 Pool 문서에 카드가 없는 코드를 거부**한다.
  const bad = m.codes.filter((c) => !isPersonaCode(c))
  if (bad.length > 0) out.push(`정본 형식(P01~P${PERSONA_CODE_MAX})이 아닌 코드: ${bad.join(', ')}`)
  const dupes = [...new Set(m.codes.filter((c, i) => m.codes.indexOf(c) !== i))]
  if (dupes.length > 0) out.push(`중복 코드: ${dupes.join(', ')}`)
  const sorted = sortPersonaCodes(m.codes)
  if (sorted.join(',') !== m.codes.join(',')) out.push('codes 가 코드순이 아니다 — 순서를 고정해야 dry-run 이 재현된다')
  const excluded = m.codes.filter((c) => EXCLUDED_CODES[c] !== undefined)
  if (excluded.length > 0) out.push(`제외 대상이 들어 있다: ${excluded.map((c) => `${c}(${EXCLUDED_CODES[c]})`).join(' / ')}`)
  return out
}

/** 🔴 cohort 사이에 같은 사람이 두 번 들어가면 어느 회차 것인지 말할 수 없다 */
export function verifyAllCohorts(): string[] {
  const out: string[] = []
  const seen = new Map<string, CohortId>()
  for (const m of Object.values(COHORTS)) {
    out.push(...verifyManifest(m).map((x) => `${m.id}: ${x}`))
    for (const c of m.codes) {
      const prev = seen.get(c)
      if (prev !== undefined) out.push(`${c} 가 ${prev} 와 ${m.id} 에 모두 있다`)
      else seen.set(c, m.id)
    }
  }
  return out
}

export type CohortStage = 'absent' | 'draft-no-seed' | 'draft-seeded' | 'active'

export type CohortMemberState = {
  code: string
  exists: boolean
  status: string | null
  hasNickname: boolean
  seeded: boolean
  accountCount: number | null
  providerId: string | null
}

export function stageOf(s: CohortMemberState): CohortStage {
  if (!s.exists) return 'absent'
  if (s.status === 'active') return 'active'
  return s.seeded && s.hasNickname ? 'draft-seeded' : 'draft-no-seed'
}

/**
 * 🔴 **선행 cohort 가 전부 active 여야 한다.**
 *    앞 회차가 반쯤 켜진 채로 다음 회차를 켜면, 어느 회차가 실패했는지 뒤엉킨다.
 */
export function judgePrerequisites(
  m: CohortManifest,
  activeCodesByCohort: ReadonlyMap<CohortId, readonly string[]>,
): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  for (const req of m.requires) {
    const want = COHORTS[req].codes
    const have = activeCodesByCohort.get(req) ?? []
    const missing = want.filter((c) => !have.includes(c))
    if (missing.length > 0) problems.push(`선행 cohort ${req} 미완: ${missing.join(', ')} 가 active 가 아니다`)
  }
  return { ok: problems.length === 0, problems }
}

/** 🔴 단계별 게이트 — Wave 2 와 같은 계약이다 */
export function judgeCreate(states: readonly CohortMemberState[], m: CohortManifest): { ok: boolean; problems: string[] } {
  const problems = states.filter((s) => s.exists).map((s) => `${s.code}: 이미 있다 (status=${s.status ?? '—'})`)
  const missing = m.codes.filter((c) => !states.some((s) => s.code === c))
  if (missing.length > 0) problems.push(`대상이 빠졌다: ${missing.join(', ')}`)
  return { ok: problems.length === 0, problems }
}

export function judgeSeed(states: readonly CohortMemberState[], m: CohortManifest): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  for (const s of states) {
    if (!s.exists) { problems.push(`${s.code}: 아직 만들지 않았다 — 생성이 먼저다`); continue }
    if (s.status !== 'draft') problems.push(`${s.code}: status=${s.status ?? '—'} — seed 는 draft 에만 적용한다`)
  }
  const missing = m.codes.filter((c) => !states.some((s) => s.code === c))
  if (missing.length > 0) problems.push(`대상이 빠졌다: ${missing.join(', ')}`)
  return { ok: problems.length === 0, problems }
}

export function judgeActivate(states: readonly CohortMemberState[], m: CohortManifest): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  for (const s of states) {
    const st = stageOf(s)
    if (st === 'absent') { problems.push(`${s.code}: 없다 — 생성이 먼저다`); continue }
    if (st === 'active') { problems.push(`${s.code}: 이미 active 다`); continue }
    if (s.status !== 'draft') { problems.push(`${s.code}: status=${s.status ?? '—'} — draft 에서만 켠다`); continue }
    if (!s.hasNickname) problems.push(`${s.code}: 닉네임이 없다`)
    if (!s.seeded) problems.push(`${s.code}: seed 가 비었다`)
  }
  const missing = m.codes.filter((c) => !states.some((s) => s.code === c))
  if (missing.length > 0) problems.push(`대상이 빠졌다: ${missing.join(', ')}`)
  return { ok: problems.length === 0, problems }
}

/**
 * 🔴 **멈추기는 비상 조치다** (2026-09-08, Codex P1-1).
 *
 *    pause 는 "위험한 사람을 지금 유통에서 빼는" 동작이다. 그러므로
 *    **Account 가 붙었다거나 seed 가 불완전하다는 이유로 막히면 안 된다** —
 *    막히는 순간, 정확히 그 위험한 사람을 멈출 수 없게 된다.
 *
 *    pause 가 요구하는 것은 넷뿐이다: 대상이 있고 · status=active 이고 ·
 *    actor 와 reason 이 있고 · 조건부 write 로 감사 기록이 남는 것.
 *    create · seed · activate 의 실회원 차단은 **그대로 유지**한다.
 */
export function judgePause(states: readonly CohortMemberState[]): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  for (const s of states) {
    if (!s.exists) problems.push(`${s.code}: 없다`)
    else if (s.status !== 'active') problems.push(`${s.code}: status=${s.status ?? '—'} — active 만 멈춘다`)
  }
  return { ok: problems.length === 0, problems }
}

/**
 * 🔴 실행 게이트 — 의도(`--apply`)와 범위(`--limit`)를 **둘 다** 요구한다.
 *    `--limit` 은 cohort 인원과 정확히 같아야 한다 — 일부만 켜지 않는다.
 */
export function judgeArgs(input: {
  apply: boolean
  limit: number | null
  actorUserId: string | null
  reason: string | null
  cohortSize: number
  /** 활성화·pause 는 actor 와 reason 을 요구한다. 생성·seed 는 아니다 */
  requireActor: boolean
}): { ok: boolean; reason: string } {
  if (!input.apply) return { ok: false, reason: 'dry-run — --apply 가 없다' }
  if (input.limit !== input.cohortSize) {
    return { ok: false, reason: `--limit 은 ${input.cohortSize} 이어야 한다 (받은 값 ${input.limit ?? '없음'}) — 일부만 처리하지 않는다` }
  }
  if (input.requireActor) {
    if ((input.actorUserId ?? '').trim() === '') return { ok: false, reason: 'ACTOR_USER_ID 가 없다' }
    if ((input.reason ?? '').trim() === '') return { ok: false, reason: '--reason 이 없다' }
  }
  return { ok: true, reason: '' }
}

// ─────────────────────────────────────────────────────────
// 🔴 실행 도구 계약 (2026-09-08) — 도구는 하나, 대상은 manifest 가 정한다
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **CLI 가 열 수 있는 cohort 는 이 목록뿐이다.**
 *
 *    `--cohort` 를 자유 문자열로 받으면 manifest 에 있는 **끝난 회차까지** 다시 만질 수 있다.
 *    이미 켜진 wave1·wave2 를 대상으로 `--apply` 를 돌리는 실수를 막으려면
 *    "지금 열려 있는 회차" 를 코드로 좁혀야 한다. 다음 회차는 여기에 추가한다 — 커밋으로 남는다.
 */
export const RUNNABLE_COHORTS: readonly CohortId[] = ['wave10-d100']

/**
 * 🔴 이미 끝난 회차 — 도구가 다시 만지지 않는다.
 *    wave1~wave9 169명은 운영 active 다(12-02 wave9 활성화 · universe 169).
 *    wave9 를 닫는 것은 이 커밋의 코드 경계일 뿐 — 운영 상태를 새로 바꾸지 않는다.
 */
export const CLOSED_COHORTS: readonly CohortId[] = [
  'wave1-mvp', 'wave2', 'wave3-scale', 'wave4-depth', 'wave5-d10', 'wave6-d20-canary', 'wave7-d30', 'wave8-d50', 'wave9-pivot',
]

/**
 * 🔴 **목표 인원 = 회차 코드 합(정본 universe)** — 운영 169(wave1~wave9) + wave10-d100 40 = 209 (2026-12-05 메인 결정).
 *    숫자를 손으로 적지 않는다: 측정에서 막힌 사람을 회차에서 빼면 이 값이 따라 바뀐다.
 *    🔴 그래서 "회차 합 = 목표" 는 검사가 아니다(자기 자신과 같다). 검사는 다른 원천과 대조한다 —
 *       정본 Pool 문서 파서의 카드 수 − `EXCLUDED_CODES`(P09) · 승인 fixture 길이 · 운영 DB active 수(호스트).
 *    🔴 코드상 준비 인원이다 — 운영 active 는 wave10 활성화가 성공하기 전까지 169명이다.
 */
export const TARGET_PERSONA_COUNT = PRODUCTION_PERSONA_CODES.length

// ─────────────────────────────────────────────────────────
// 🔴 글 쓰는 명단 (2026-12-01 35+ 피벗 · 설계서 4판 2절 D)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **명단의 나이 구성 목표 — 명단 구성이 곧 비율이다.** 런타임은 나이를 보지 않는다 —
 *    `author-roster-check` 가 명단의 생일로 나이를 세어 이 표와 대조한다.
 *    45세 이상 칸(`fill: true`)은 하한이다: 새 Persona 가 아직 자리를 받을 수 없는 밤에는 모자란 만큼을
 *    45세 이상 기존 Persona 로 채우고 다음 밤에 바꾼다(비율보다 하루 편수가 먼저다).
 */
export const AUTHOR_ROSTER_COMPOSITION: readonly { label: string; from: number; to: number; count: number; fill: boolean }[] = [
  { label: '30~34', from: 30, to: 34, count: 11, fill: false },
  { label: '35~39', from: 35, to: 39, count: 49, fill: false },
  { label: '40~44', from: 40, to: 44, count: 49, fill: false },
  { label: '45~50', from: 45, to: 50, count: 21, fill: true },
  { label: '51~55', from: 51, to: 55, count: 9, fill: true },
  { label: '56+', from: 56, to: 200, count: 1, fill: true },
]

/** 🔴 명단 나이를 세는 날(KST 만 나이 · `materializePersonaAt` 과 같은 계산). 명단을 바꿀 때 같이 고친다 */
export const AUTHOR_ROSTER_AS_OF = '2026-12-07'

/**
 * 🔴 **글 쓰는 명단 — 원문 글의 화자 자리를 받을 수 있는 Persona 140명.** 댓글은 이 명단과 무관하다.
 *    그 밤에 실제로 자리를 받을 수 있는 사람(정본 카드 · 말투 근거가 선 production Persona)으로만 채운다.
 *    지금 판(2026-12-07): 12-03 판 100명 그대로 + 44세 이하 칸은 wave10-d100 에서 목표까지 코드순 + 45세 이상 칸은 명단 밖에서 코드순.
 *    wave10-d100 중 명단에 들지 않은 사람은 명단 밖 여유다 — 44세 이하 칸이 생일로 비면 그 칸 코드순으로 바꿔 넣는다.
 *    구성이 표(`AUTHOR_ROSTER_COMPOSITION`)와 같다. 44세 이하 칸이 모자란 밤에는 모자란 만큼 45세 이상으로 채운다.
 */
export const AUTHOR_ROSTER: readonly string[] = [
  'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P10', 'P11',
  'P12', 'P21', 'P22', 'P24', 'P25', 'P26', 'P27', 'P28', 'P32', 'P34',
  'P35', 'P38', 'P39', 'P42', 'P44', 'P45', 'P50', 'P53', 'P56', 'P59',
  'P64', 'P65', 'P66', 'P94', 'P95', 'P96', 'P97', 'P98', 'P99', 'P100',
  'P101', 'P102', 'P103', 'P107', 'P108', 'P109', 'P110', 'P111', 'P112', 'P113',
  'P114', 'P115', 'P116', 'P117', 'P118', 'P119', 'P120', 'P121', 'P122', 'P123',
  'P124', 'P125', 'P126', 'P127', 'P128', 'P129', 'P130', 'P131', 'P132', 'P133',
  'P134', 'P135', 'P136', 'P137', 'P138', 'P139', 'P140', 'P141', 'P142', 'P143',
  'P144', 'P145', 'P146', 'P147', 'P148', 'P149', 'P150', 'P151', 'P152', 'P153',
  'P154', 'P155', 'P156', 'P157', 'P158', 'P159', 'P160', 'P161', 'P162', 'P163',
  'P164', 'P165', 'P166', 'P167', 'P168', 'P169', 'P170', 'P171', 'P172', 'P173',
  'P174', 'P175', 'P177', 'P178', 'P179', 'P180', 'P181', 'P182', 'P183', 'P184',
  'P185', 'P186', 'P187', 'P188', 'P189', 'P190', 'P193', 'P194', 'P195', 'P196',
  'P197', 'P198', 'P199', 'P200', 'P201', 'P202', 'P203', 'P204', 'P205', 'P206',
]

/**
 * 🔴 **자리를 받을 수 있는 사람 = 말투 근거가 선 화자 ∩ 명단.** 고르는 로직은 손대지 않는다 — 집합만 좁힌다.
 *    말투 집합을 모르면(`null`) 명단 그대로다. 명단 밖 코드는 어떤 경우에도 들어오지 않는다.
 */
export function authorEligibleOf(voiceEligible: ReadonlySet<string> | null): ReadonlySet<string> {
  return new Set(AUTHOR_ROSTER.filter((code) => voiceEligible === null || voiceEligible.has(code)))
}

/** 🔴 회차 전용 입력 파일. gitignored 이며 다른 회차 파일을 덮어쓰지 않는다 */
export function displayNamePathOf(id: CohortId): string { return `tmp/persona-${id}-displayname.json` }
export function seedPathOf(id: CohortId): string { return `tmp/persona-${id}-seed.json` }

/**
 * 🔴 `--cohort` 인자 판정 — **allowlist 밖이면 fail-closed.**
 *    오타 · 끝난 회차 · 존재하지 않는 id 를 전부 여기서 막는다.
 */
export function judgeCohortArg(raw: string | null): { ok: boolean; id: CohortId | null; reason: string } {
  if (raw === null || raw.trim() === '') {
    return { ok: false, id: null, reason: `--cohort 가 없다 — 열려 있는 회차: ${RUNNABLE_COHORTS.join(', ')}` }
  }
  const v = raw.trim()
  if (cohortOf(v) === null) {
    return { ok: false, id: null, reason: `알 수 없는 cohort "${v}" — 열려 있는 회차: ${RUNNABLE_COHORTS.join(', ')}` }
  }
  const id = v as CohortId
  if (CLOSED_COHORTS.includes(id)) {
    return { ok: false, id: null, reason: `${id} 는 이미 끝난 회차다 — 이 도구로 다시 만지지 않는다` }
  }
  if (!RUNNABLE_COHORTS.includes(id)) {
    return { ok: false, id: null, reason: `${id} 는 아직 열려 있지 않다 — RUNNABLE_COHORTS 에 추가해야 한다(커밋으로 남는다)` }
  }
  return { ok: true, id, reason: '' }
}

/**
 * 🔴 입력 파일이 **정확히 이 회차 전원**인가.
 *    모자라면 일부만 만들게 되고, 넘치면 승인받지 않은 사람이 섞인다.
 */
export function checkCohortKeys(m: CohortManifest, keys: readonly string[]): string[] {
  const problems: string[] = []
  const missing = m.codes.filter((c) => !keys.includes(c))
  const extra = keys.filter((k) => !m.codes.includes(k))
  if (missing.length > 0) problems.push(`없는 코드: ${missing.join(', ')}`)
  if (extra.length > 0) problems.push(`대상 밖 코드: ${extra.join(', ')} — 이 회차는 ${m.codes.join('·')} 만 다룬다`)
  const dupes = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))]
  if (dupes.length > 0) problems.push(`중복 코드: ${dupes.join(', ')}`)
  return problems
}

/**
 * 🔴 단계 — 도구가 받는 명령. `check` 는 언제나 read-only 다.
 *    create · seed · activate 는 각각 회차 전원을 한 Serializable transaction 으로 처리한다.
 *    세 단계를 같은 배포 창에서 이어서 실행하며, 단계 사이에는 `check` 로 전원 상태를 검증한다.
 */
export const COHORT_STEPS = ['create', 'seed', 'activate', 'pause', 'check'] as const
export type CohortStep = (typeof COHORT_STEPS)[number]

export function judgeStepArg(raw: string | null): { ok: boolean; step: CohortStep | null; reason: string } {
  if (raw === null || raw.trim() === '') {
    return { ok: false, step: null, reason: `--step 이 없다 — ${COHORT_STEPS.join(' | ')}` }
  }
  const v = raw.trim()
  if (!(COHORT_STEPS as readonly string[]).includes(v)) {
    return { ok: false, step: null, reason: `알 수 없는 단계 "${v}" — ${COHORT_STEPS.join(' | ')}` }
  }
  return { ok: true, step: v as CohortStep, reason: '' }
}

/** 🔴 `activate` · `pause` 만 actor 와 reason 을 요구한다 */
export function requiresActor(step: CohortStep): boolean {
  return step === 'activate' || step === 'pause'
}
