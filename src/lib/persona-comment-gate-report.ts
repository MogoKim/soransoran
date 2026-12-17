/**
 * 댓글 관문 **완전성 판정** — 🔴 순수 함수. DB · 네트워크 없음
 *
 * 🔴 **"관문마다 결과가 있다" 와 "관문이 실제로 돌았다" 는 다르다.**
 *
 *    `checkCommentCandidate` 는 입력과 무관하게 항상 관문마다 1개를 돌려준다.
 *    그래서 결과 개수는 아무것도 보장하지 않는다 — identity 가 없으면 ⑦ 이 `notRun` 인 채로
 *    개수가 채워진다. 그 상태에서 `status` 만 보면 **"관문 통과"** 로 읽힌다.
 *
 *    실제로 첫 shadow 판이 그랬다. `toGateInput` 이 `knownNames` · `identity` · `noGoTopics` ·
 *    `priorTexts` 를 하나도 넘기지 않아 여러 관문이 돌지 않은 채 `pass` 로 집계됐다.
 *
 * 🔴 그래서 **돌지 않은 관문을 세는 것**이 이 파일의 일이다.
 *    공개 Queue 에 갈 수 있는 후보는 필수 관문 `notRun` 이 0 이어야 한다.
 */

import {
  DEFAULT_FINGERPRINT_THRESHOLDS, gateEightCanRun, REQUIRED_PRIOR_TEXTS,
} from './persona-fingerprint-thresholds'

/** 번호는 저장된 판정·로그와 이어지게 그대로 둔다 — ②·④는 없는 번호다(`RETIRED_GATE_CODES`) */
export const GATE_CODES = ['①', '③', '⑤', '⑥', '⑦', '⑧', '⑨'] as const
/**
 * 🔴 지운 관문(② 고유 표현 · ④ 전개 순서). 지우기 전에 적재된 Queue 행의 `gateResults` 에는 이 줄이 남아 있다 —
 *    읽을 때 버린다. 안 버리면 배포를 걸친 PENDING 행이 "형식 깨짐"으로 닫혀 그 글의 댓글 한 건을 잃는다.
 */
const RETIRED_GATE_CODES: ReadonlySet<string> = new Set(['②', '④'])
export type GateCode = (typeof GATE_CODES)[number]

export type GateOutcome = 'pass' | 'review' | 'regenerate' | 'reject' | 'notRun'

export type GateLine = { gate: string; outcome: string; detail?: string }

/**
 * 🔴 **공개 Queue 적재에 반드시 돌아야 하는 관문.**
 *
 *    ⑨(카페 운영 문맥)는 출처가 카페일 때만 의미가 있으므로 여기 넣지 않는다 —
 *    다만 그 값을 **명시적으로 넘겼는지**는 호출부가 책임진다.
 *    나머지는 입력만 갖추면 항상 돌 수 있고, 돌지 않았다면 입력이 빠진 것이다.
 */
export const REQUIRED_GATES: readonly GateCode[] = ['①', '③', '⑤', '⑥', '⑦', '⑧']

/**
 * 🔴 **관문 이름** — 번호만 찍으면 무엇이 막았는지 사람이 알 수 없다.
 *    판정에 쓰지 않는다. 화면에만 쓴다.
 */
export const GATE_NAMES: Readonly<Record<GateCode, string>> = Object.freeze({
  '①': '원문 연속 유출',
  '③': '식별 디테일 결합',
  '⑤': '금지 호칭 · 조언 제한',
  '⑥': '닉네임 혼입',
  '⑦': 'Persona 설정 모순 · 금지 역할',
  '⑧': 'Voice Fingerprint',
  '⑨': '출처 커뮤니티 marker',
})

export type GateReport = {
  /** 관문마다 결과가 빠짐없이 왔는가 — 반환값의 형식 계약 */
  shaped: boolean
  /** 실제로 돌아간 관문 수 (notRun 이 아닌 것) */
  ran: number
  /** 돌지 않은 관문 코드 */
  notRun: GateCode[]
  /** 필수인데 돌지 않은 것 */
  missingRequired: GateCode[]
  /** 통과한 관문 수 — 🔴 notRun 은 세지 않는다 */
  passed: number
  /**
   * 🔴 **돌아간 관문만 봤을 때** 최악 상태가 pass 인가.
   *
   *    `checkCommentCandidate.status` 가 말하는 것이 이것이다.
   *    돌지 않은 관문은 이 판정에 들어가지 않으므로, 이것만 보고
   *    "관문 통과" 라고 부르면 **보지 않은 것을 통과로 세는 것**이 된다.
   */
  statusPass: boolean
  /**
   * 🔴 **필수 관문이 하나도 빠짐없이 돌았고, 그 전부가 pass 인가.**
   *    "관문 통과" 라고 부를 수 있는 것은 이것뿐이다.
   */
  fullGatePass: boolean
  /** 공개 Queue 에 적재해도 되는가 — `fullGatePass` 여야 한다 */
  queueEligible: boolean
  reason: string
}

/**
 * 🔴 `notRun` 을 `pass` 로 세지 않는다.
 *
 *    돌지 않은 검사는 "문제가 없었다" 가 아니라 **"보지 않았다"** 다.
 *    그 둘을 같이 세면 통과율이 거짓이 되고, 거짓 통과율 위에서 공개를 켠다.
 *
 * 🔴 `statusPass` 와 `fullGatePass` 를 **다른 필드로** 돌려준다.
 *    이름 하나(`gatePass`)로 두었더니 호출부가 `status === 'pass'` 만 보고
 *    ⑧ 이 notRun 인 20표본을 전부 "Gate pass" 로 셌다(2026-09-09 실측).
 */
export function judgeGateReport(input: {
  gates: readonly GateLine[]
  /** 가장 엄격한 **실행된** 관문 결과 — `checkCommentCandidate.status` */
  status?: string
  required?: readonly GateCode[]
}): GateReport {
  const required = input.required ?? REQUIRED_GATES
  const empty = (reason: string): GateReport => ({
    shaped: false, ran: 0, notRun: [], missingRequired: [...required], passed: 0,
    statusPass: false, fullGatePass: false, queueEligible: false, reason,
  })
  const byCode = new Map<string, string>()
  for (const g of input.gates) {
    if (RETIRED_GATE_CODES.has(g.gate)) continue
    // 🔴 같은 관문이 두 번 오면 더 엄격한 쪽이 아니라 **형식 위반**으로 본다
    if (byCode.has(g.gate)) return empty(`관문 ${g.gate} 이 두 번 왔다 — 반환값 형식이 깨졌다(fail-closed)`)
    byCode.set(g.gate, g.outcome)
  }
  const shaped = GATE_CODES.every((c) => byCode.has(c)) && byCode.size === GATE_CODES.length
  if (!shaped) {
    const missing = GATE_CODES.filter((c) => !byCode.has(c))
    return { ...empty(`관문 ${GATE_CODES.length}개 결과가 오지 않았다 — 빠진 관문 ${missing.join('')}(fail-closed)`), notRun: [...missing] }
  }

  const notRun = GATE_CODES.filter((c) => byCode.get(c) === 'notRun')
  const ran = GATE_CODES.length - notRun.length
  const passed = GATE_CODES.filter((c) => byCode.get(c) === 'pass').length
  const missingRequired = required.filter((c) => byCode.get(c) === 'notRun')
  const statusPass = input.status === 'pass'
  // 🔴 "관문 통과" 는 **필수 관문이 다 돌았을 때만** 말할 수 있다
  const fullGatePass = missingRequired.length === 0
    && required.every((c) => byCode.get(c) === 'pass')
  const queueEligible = fullGatePass && statusPass

  return {
    shaped: true, ran, notRun: [...notRun], missingRequired: [...missingRequired], passed,
    statusPass, fullGatePass, queueEligible,
    reason: missingRequired.length > 0
      ? `필수 관문 ${missingRequired.join('')} 이 돌지 않았다 — 관문 통과가 아니다`
      : fullGatePass
        ? `필수 관문 ${required.length}개가 모두 돌았고 전부 pass 다`
        : '필수 관문은 다 돌았지만 pass 가 아닌 것이 있다',
  }
}

// ─────────────────────────────────────────────────────────
// 🔴 Gate ⑧ cold-start
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **"⑧ 만 못 돈 정확한 모양" 인가 — 판정은 여기 하나다.**
 *
 *    적재(`planEnqueue`)와 발행(`recheckBeforePublish`)이 각자 이 모양을 세고 있었고,
 *    두 판정이 **달랐다.** 적재 쪽은 "⑧ 을 뺀 나머지가 전부 pass" 까지 봤고,
 *    발행 쪽은 `missingRequired` 만 봤다 — 즉 ① 유출이 `reject` 여도 발행 쪽 재검사에서는
 *    cold-start 로 보였다. 예외는 좁아야 하고, 좁은 예외는 한 곳에만 있어야 한다.
 *
 * 🔴 **`notRun` 인 필수 관문은 ⑧ 하나**여야 하고, **나머지 필수 관문은 전부 `pass`** 여야 한다.
 *    하나라도 review·regenerate·reject 면 그것은 cold-start 가 아니라 **Gate 실패**다.
 *
 * 🔴 **선택 관문(⑨)에 `pass` 를 요구하지 않는다** (2026-09-15 정정).
 *
 *    옛 판은 `GATE_CODES` 에서 ⑧ 만 빼고 **⑨ 까지 `pass`** 를 요구했다.
 *    그런데 ⑨ 는 정본에서 필수가 아니다 —
 *      · `REQUIRED_GATES` 에 ⑨ 가 없다(이 파일 위쪽)
 *      · 운영 정본: "⑨(카페 운영 문맥)만 필수에서 뺀다 — 출처가 카페일 때만 의미가 있다.
 *        다만 `sourceIsCafeOperational` 을 명시하지 않으면 ⑨ 도 `notRun` 이 된다"
 *    그래서 ⑨ 가 정상적으로 `notRun` 인 회차가 cold-start 로 인정되지 못했다.
 *    같은 파일의 `fullGatePass` 는 이미 `required` 만 본다 — 두 판정이 어긋나 있었다.
 *
 * 🔴 **느슨해지지 않는다.** 선택 관문도 **돌아서 실패했으면 실패다** —
 *    허용하는 것은 `notRun`(보지 않았다) 하나뿐이다.
 */
export function isGateEightColdStart(
  gates: readonly GateLine[], report: GateReport,
): boolean {
  if (!report.shaped) return false
  if (!(report.missingRequired.length === 1 && report.missingRequired[0] === '⑧')) return false
  const byCode = new Map(gates.map((g) => [g.gate, g.outcome]))
  // 🔴 필수 관문 중 ⑧ 을 뺀 나머지는 **전부 pass** 여야 한다
  if (!REQUIRED_GATES.filter((c) => c !== '⑧').every((c) => byCode.get(c) === 'pass')) return false
  /**
   * 🔴 선택 관문은 **돌지 않았을 수 있다**(정본). 다만 돌아서 실패했으면 그것은 실패다 —
   *    `review` · `regenerate` · `reject` 는 여기서도 막힌다.
   */
  return GATE_CODES
    .filter((c) => !REQUIRED_GATES.includes(c))
    .every((c) => { const o = byCode.get(c); return o === 'pass' || o === 'notRun' })
}

/**
 * 🔴 **첫 댓글을 영원히 시작할 수 없는 자리가 있다.**
 *
 *    ⑧ 은 "같은 Persona 의 이전 발화와 얼마나 닮았나" 를 본다. 그러려면 이전 발화가
 *    있어야 한다. 그런데 발화는 Queue 를 거쳐야 생기고, Queue 는 ⑧ 이 돌아야 통과한다 —
 *    닭과 달걀이다. 실측: 24명 중 자기 댓글이 있는 Persona 는 1명뿐이고,
 *    나머지 23명은 이대로면 **첫 댓글을 영원히 만들 수 없다.**
 *
 * 🔴 그렇다고 자동으로 통과시키지 않는다. 통과시키면 ⑧ 은 있으나 마나 한 관문이 된다.
 *    **별도 상태**로 뺀다 — 자동 공개는 불가하고, 사람 승인 Queue 로만 갈 수 있다.
 *
 * 🔴 bootstrap 은 **한시적**이다. 표본이 쌓이면 끝내고 ⑧ 완전 판정으로 돌아간다.
 */
/**
 * 🔴 **숫자를 여기 다시 적지 않는다.** Gate ⑧ 의 정본에서 파생한다.
 *
 *    옛 판은 종료 기준을 `2` 라고 손으로 적었는데 ⑧ 의 실제 기준은 `minSamples: 5` 였다.
 *    그래서 prior 가 1·2·3 건인 Persona 는 **bootstrap 도 막히고 ⑧ 도 돌지 않는**
 *    사각지대에 빠졌다 — 첫 댓글을 하나 만들고 나면 두 번째부터 아무 데로도 갈 수 없었다.
 */
export const BOOTSTRAP_EXIT_PRIOR_TEXTS = REQUIRED_PRIOR_TEXTS
/**
 * 🔴 총 상한도 파생한다. 이보다 작으면 Persona 가 필요한 prior 수에 **영영 닿지 못한다** —
 *    상한이 곧 새로운 사각지대가 된다.
 */
export const BOOTSTRAP_MAX_PER_PERSONA = REQUIRED_PRIOR_TEXTS

/**
 * 🔴 **Persona 하루 1건 제한은 없앴다** (2026-09-11).
 *
 *    `BOOTSTRAP_MAX_PER_DAY_PER_PERSONA = 1` 이 있었다. 취지는 편중 방지였는데,
 *    실제로 만든 것은 **전체 운영의 천장**이었다 — 말투 근거 묶음이 서는 Persona 가
 *    18명이므로 cold-start 상한이 하루 **18건**으로 굳었다(실측).
 *    글 100편 × 자리 5개(=500)는 그 규칙 아래에서 산술적으로 도달할 수 없다.
 *
 *    편중은 **누가 몇 번 나왔나**의 문제이고, 그것은 대상을 고르는 자리
 *    (`planCommentDistribution` 의 soft balancing)가 다룰 일이다.
 *    발행 관문에 하드 상한을 두면 편중은 조금 줄고 운영은 통째로 멈춘다.
 *
 * 🔴 `BOOTSTRAP_MAX_PER_PERSONA`(총량)는 **남긴다.** 그 수는 Gate ⑧ 이 실제로
 *    돌기 시작하는 지점(`REQUIRED_PRIOR_TEXTS`)과 **같은 수**라서 영구 병목이 아니다 —
 *    그만큼 쌓이면 cold-start 를 벗어나 정상 판정으로 넘어간다.
 */

export type BootstrapFacts = {
  report: GateReport
  /** 이 Persona 의 기존 발화 수 (승인·발행된 것) */
  priorTextCount: number
  /** 이 Persona 가 지금까지 쓴 bootstrap 건수 */
  bootstrapUsedTotal: number
  /** Persona 가 active 인가 */
  personaActive: boolean
  /** 🔴 실회원이 아닌가 — `judgeRealMember` 결과를 그대로 받는다 */
  realMember: boolean
  /** seed·voice 가 완전한가 */
  seedComplete: boolean
  /** 생활사 충돌이 있는가 */
  lifeConflict: boolean
  /** ratio·일 cap·kill switch 가 정상인가 */
  governorOk: boolean
}

export type BootstrapVerdict = {
  /** 🔴 사람 승인 Queue 로 보낼 수 있는가 */
  bootstrapReviewEligible: boolean
  /** 🔴 언제나 false — bootstrap 은 자동 공개하지 않는다 */
  autoPublishAllowed: false
  blockers: string[]
  reason: string
}

/**
 * 🔴 **bootstrap 은 "⑧ 만 못 돈 경우" 에만 열린다.**
 *
 *    다른 관문이 하나라도 안 돌았으면 그것은 cold-start 가 아니라 **입력 누락**이다.
 *    그 둘을 섞으면 코퍼스를 못 읽은 회차까지 bootstrap 으로 새어 나간다.
 */
export function judgeBootstrapEligible(f: BootstrapFacts): BootstrapVerdict {
  const blockers: string[] = []
  const r = f.report

  if (!r.shaped) blockers.push('관문 결과 형식이 깨졌다')
  // 🔴 ⑧ 하나만 빠진 경우가 아니면 bootstrap 이 아니다
  if (!(r.missingRequired.length === 1 && r.missingRequired[0] === '⑧')) {
    blockers.push(
      r.missingRequired.length === 0
        ? '⑧ 이 돌았다 — bootstrap 이 필요 없다(정상 판정 대상)'
        : `⑧ 외에도 돌지 않은 필수 관문이 있다 (${r.missingRequired.join('')}) — 입력 누락이지 cold-start 가 아니다`,
    )
  }
  // 🔴 ⑧ 을 뺀 나머지 필수가 전부 pass 여야 한다
  const othersPass = REQUIRED_GATES.filter((c) => c !== '⑧')
    .every((c) => r.notRun.includes(c) === false)
  if (!othersPass || !r.statusPass) {
    blockers.push('⑧ 을 뺀 나머지 필수 관문이 전부 pass 가 아니다')
  }
  /**
   * 🔴 **prior 가 있다고 bootstrap 이 끝나는 것이 아니다.**
   *    ⑧ 은 후보를 포함해 `minSamples` 건이 되어야 돈다 — 그 전까지는 여전히 cold-start 다.
   *    "1건이라도 있으면 막는다" 로 두었더니 1·2·3 건이 사각지대가 됐다.
   */
  if (bootstrapPhaseOver(f.priorTextCount)) {
    blockers.push(
      `이전 발화가 ${f.priorTextCount}건 있다 — ⑧ 을 정상 판정할 수 있다`
      + `(필요 ${REQUIRED_PRIOR_TEXTS}건)`,
    )
  }
  if (!f.personaActive) blockers.push('Persona 가 active 가 아니다')
  if (f.realMember) blockers.push('🔴 실회원 계정이 붙어 있다(또는 판별 불가)')
  if (!f.seedComplete) blockers.push('seed·voice 가 불완전하다')
  if (f.lifeConflict) blockers.push('생활사가 충돌한다')
  if (!f.governorOk) blockers.push('ratio·일 cap·kill switch 가 정상이 아니다')
  if (f.bootstrapUsedTotal >= BOOTSTRAP_MAX_PER_PERSONA) {
    blockers.push(`bootstrap 을 이미 ${f.bootstrapUsedTotal}건 썼다 — Persona 당 ${BOOTSTRAP_MAX_PER_PERSONA}건까지다`)
  }

  return {
    bootstrapReviewEligible: blockers.length === 0,
    // 🔴 값이 아니라 타입으로 못박는다 — 어떤 분기로도 true 가 되지 않는다
    autoPublishAllowed: false,
    blockers,
    reason: blockers.length === 0
      ? '⑧ 만 대조 표본이 없다 — 🔴 자동 공개는 불가하고 사람 승인 Queue 로만 간다'
      : blockers[0]!,
  }
}

/**
 * 🔴 표본이 쌓이면 bootstrap 을 끝낸다 — 예외가 영구 규칙이 되지 않게.
 *
 *    기준은 Gate ⑧ 이 실제로 돌 수 있는 시점과 **정확히 같다**.
 *    `gateEightCanRun` 과 어긋나면 사각지대가 다시 생긴다.
 */
export function bootstrapPhaseOver(priorTextCount: number): boolean {
  return gateEightCanRun(priorTextCount)
}

/**
 * 🔴 Gate 입력이 갖춰졌는가 — **돌리기 전에** 본다.
 *
 *    돌린 뒤 `notRun` 을 세는 것과, 돌리기 전에 "이건 못 돈다" 를 아는 것은 다르다.
 *    후자를 알면 코퍼스를 못 읽은 회차를 아예 후보로 만들지 않을 수 있다.
 *
 * 🔴 `knownNames`(실회원) · `personaNames`(Persona 계정)는 **없는 것과 빈 배열이 다르다.**
 *    빈 배열은 "그 표시명이 하나도 없다(조회했다)" 이고,
 *    `undefined` 는 "조회하지 않았다" 다 — 후자에서 ⑥-A 는 그 집합을 아무것도 막지 못한다.
 */
export function judgeGateInputs(input: {
  knownNames: readonly string[] | undefined
  personaNames: readonly string[] | undefined
  identity: unknown
  noGoTopics: readonly string[] | undefined
  noGoExpressions: readonly string[] | undefined
  priorTexts: readonly string[] | undefined
  sourceTexts: readonly string[]
  forbiddenRoles: readonly string[] | undefined
  adviceForbidden: boolean | undefined
  sourceIsCafeOperational: boolean | undefined
}): {
  /** 🔴 **필드를 다 넘겼는가** — 관문이 실제로 도는가와 다른 질문이다 */
  fieldsComplete: boolean
  /** 🔴 채운 입력으로 필수 관문이 **실제로 돌 수 있는가** */
  ok: boolean
  missing: string[]
  willNotRun: GateCode[]
} {
  const missing: string[] = []
  const willNotRun: GateCode[] = []
  /** 🔴 필드는 왔지만 양이 모자라 관문이 못 도는 경우 — 위와 나눠 센다 */
  const shortOfSample: string[] = []

  if (input.sourceTexts.every((t) => t.trim() === '')) {
    missing.push('sourceTexts (① 유출 대조가 성립하지 않는다)')
    willNotRun.push('①')
  }
  // 🔴 `undefined` 만 잡는다. `[]` 는 "조회했는데 없었다" 라 정상이다
  if (input.knownNames === undefined) {
    missing.push('knownNames (⑥-A 회원 표시명 대조 — 빈 배열과 구별한다)')
    willNotRun.push('⑥')
  }
  if (input.personaNames === undefined) {
    missing.push('personaNames (⑥-A Persona 표시명 대조 — 빈 배열과 구별한다)')
    if (!willNotRun.includes('⑥')) willNotRun.push('⑥')
  }
  if (input.identity === undefined || input.identity === null) {
    missing.push('identity (⑦ 설정 모순)')
    willNotRun.push('⑦')
  }
  if (input.noGoTopics === undefined || input.noGoExpressions === undefined) {
    missing.push('noGoTopics·noGoExpressions (⑦ No-Go)')
    if (!willNotRun.includes('⑦')) willNotRun.push('⑦')
  }
  if (input.priorTexts === undefined) {
    missing.push('priorTexts (⑧ 이전 발화·같은 배치 앞선 후보)')
    willNotRun.push('⑧')
  } else if (!gateEightCanRun(input.priorTexts.length)) {
    /**
     * 🔴 **필드가 왔다고 관문이 도는 것이 아니다.**
     *    ⑧ 은 후보를 포함해 `minSamples` 건이 되어야 돈다.
     *    `priorTexts: []` 를 "완비" 로 보면, 실제로는 notRun 인 것을 통과로 세게 된다.
     */
    shortOfSample.push(
      `priorTexts 가 ${input.priorTexts.length}건뿐이다 —`
      + ` 후보 포함 ${input.priorTexts.length + 1} < ${DEFAULT_FINGERPRINT_THRESHOLDS.minSamples} 라 ⑧ 이 돌지 않는다`,
    )
    willNotRun.push('⑧')
  }
  if (input.forbiddenRoles === undefined) {
    missing.push('forbiddenRoles (⑦ 역할 위반)')
  }
  // 🔴 ⑨ 는 값이 없으면 판단할 수 없다. "카페가 아니다" 를 명시해야 돈다
  if (input.sourceIsCafeOperational === undefined) {
    missing.push('sourceIsCafeOperational (⑨ 카페 운영 문맥 — 아니면 false 를 명시한다)')
    willNotRun.push('⑨')
  }
  if (input.adviceForbidden === undefined) {
    missing.push('adviceForbidden (조언 금지 글 유형인지 명시한다)')
  }

  return {
    fieldsComplete: missing.length === 0,
    // 🔴 필드가 다 와도 표본이 모자라면 관문은 돌지 않는다
    ok: missing.length === 0 && shortOfSample.length === 0,
    missing: [...missing, ...shortOfSample],
    willNotRun,
  }
}

// 🔴 옛 `REAL_POST_EXTERNAL_CALL_ALLOWED`(실회원 글로 외부 모델을 부르지 않는다) 자리 — 2026-12-16 창업자 승인 · 처리방침 5항으로 풀었다(C-2).
//    범위는 제목 + 본문 앞 600자다. 판정은 작성자 유형 정본(`judgePostAuthor`) 하나다.

// ─────────────────────────────────────────────────────────
// 🔴 막힘 사유 한 줄 — 러너 로그용 (2026-12-17 · 리듬 3판 S5)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 detail 에 실을 수 있는 정책 낱말. 관문 판정부(`persona-comment-candidate` · `persona-gate-78`)가 detail 을 짜는 고정 문구다 —
 *    이 낱말을 걷어 낸 뒤 한글이 한 글자라도 남으면 후보 문장 · 원문이 섞인 것으로 보고 싣지 않는다.
 */
const GATE_NOTE_WORDS: readonly string[] = [
  '근거 없는 자기 경험', '금지 호칭 위반', '타겟 설명어', '브랜드 금지어', '단정형 조언', '조언 신호',
  '검사 불가', '연속 일치', '금지 역할', '개 결합', '가족 경유 진술', '공통 금지만 확인', '개인',
  '이상', '모순', '없음', '건', '자',
]
/** ⑨ 는 detail 에 걸린 낱말(출처 이름일 수 있다)을 그대로 싣는다 — 갈래 이름만 고른다 */
const SOURCE_MARKER_LABELS: readonly string[] = ['출처 호칭', '출처 맥락', '카페 표현', '출처가 카페 운영/공지/광고 문맥']
/** ⑥ · ⑧ 은 러너 줄이 따로 건수 · 원인 축을 붙인다(`nameMixNoteOf` · `voiceCauseNote`) — 여기서 되풀이하지 않는다 */
const GATES_WITH_OWN_NOTE: ReadonlySet<string> = new Set(['⑥', '⑧'])
const NOTE_MAX = 120

/**
 * 🔴 **막힌 관문 하나를 `관문:결과(사유)` 로** — 사유는 코드 · 개수 · 정책명만이다. 원문 문장은 싣지 않는다.
 *    모양이 어긋난 detail(정책 낱말 밖 한글 · 너무 긺)은 `(사유 모양 밖)` 으로 바꾼다 — 조용히 원문을 흘리지 않는다.
 *    detail 이 없거나 ⑥ · ⑧ 이면 `관문:결과` 그대로다(옛 줄 모양).
 */
export function gateBlockNoteOf(g: GateLine): string {
  const head = `${g.gate}:${g.outcome}`
  const detail = (g.detail ?? '').trim()
  if (detail === '' || GATES_WITH_OWN_NOTE.has(g.gate)) return head
  if (g.gate === '⑨') {
    const labels = SOURCE_MARKER_LABELS.filter((l) => detail.includes(l))
    return `${head}(${labels.length > 0 ? labels.join(' · ') : '사유 모양 밖'})`
  }
  const rest = GATE_NOTE_WORDS.reduce((s, w) => s.split(w).join(''), detail)
  const safe = detail.length <= NOTE_MAX && !/[가-힣ㄱ-ㅎㅏ-ㅣ]/u.test(rest) && !/["'“”‘’「」『』]/u.test(detail)
  return `${head}(${safe ? detail : '사유 모양 밖'})`
}
