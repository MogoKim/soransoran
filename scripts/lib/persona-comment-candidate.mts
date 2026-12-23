/**
 * 페르소나 댓글 후보 — Gate 파이프라인 (판정부)
 *
 * 정본: docs/operations/2026-08-30-persona-safety-originality-gate-design.md
 *       docs/operations/2026-08-30-m3-reaction-map-design.md §4-8 AI 티 태그
 *
 * 🔴 이 파일은 **생성하지 않는다.** 이미 만들어진 후보 텍스트를 받아 판정만 한다.
 *    생성(LLM 호출)은 별도이고, 이 단계에서는 연결하지 않는다 —
 *    Gate 설계 §1 이 "생성기보다 가드를 먼저 만든다" 고 정한 순서다.
 *
 * 🔴 순수 함수다. DB · LLM · 파일 IO · 네트워크 없음.
 *    대조 집합과 source 텍스트는 인자로 받는다.
 *
 * 🔴 반환값에 원문 조각을 담지 않는다.
 *    후보 텍스트 자체는 호출부가 이미 갖고 있고, 판정 결과에는 코드·개수만 남는다.
 *
 * 🔴 반환 gates 는 입력과 무관하게 **항상 `GATE_ORDER` 의 관문 각 1개씩 7개**다.
 *    관문 하나가 근거를 여럿 가질 수는 있어도 관문 수는 늘지 않는다 —
 *    분모가 후보마다 달라지면 통과율 집계가 성립하지 않는다. orderGates 가 강제한다.
 *    번호는 저장된 판정·로그와 이어지게 그대로 둔다(②·④는 없는 번호다 — 아래).
 *      ① 20자 유출        assertNoSourceLeak 재사용
 *      ③ 식별 디테일      checkIdentifyingDetail — 단일 허용 · 결합이 위험
 *      ⑤ 금지 호칭 + §5 단정형 조언  🔴 근거는 둘이지만 관문은 하나다 · 의학 낱말은 보지 않는다
 *      ⑥-A 닉네임 혼입    실회원 표시명은 본문에 들어 있으면 · Persona 닉네임은 이름으로 불렸을 때만(`calledByName`)
 *      ⑦ Persona Consistency  checkPersonaConsistency + 금지 역할 — 근거 둘, 관문 하나
 *      ⑧ Voice Fingerprint    checkVoiceFingerprint — 구조 · 반복 · seed 재사용
 *      ⑨ 출처 marker      checkSourceMarker
 *    🔴 ②(고유 표현)·④(전개 순서)는 두지 않는다. 대조 대상이 카페 원문이 아니라 **우리 사이트에 이미 공개된
 *       글·댓글**이라, 윗글의 낱말을 받아 말하는 대화를 막았다. 통째 복사는 ① 이, 스레드 안 같은 말은
 *       `judgeFollowupText` 가 본다.
 *    🔴 대조 집합이 없으면 돌지 않는 관문이 있다 —
 *       ⑦ 은 identity·No-Go 가, ⑧ 은 대조 발화·seedRef 가 있어야 본다.
 *       (§5 가족 경유 진술과 구조화 나열은 대조 집합 없이도 확정적으로 잡힌다)
 *    🔴 "돌지 않았다" 를 pass 로 보고하지 않는다 — notRun 으로 분리한다.
 */
import { assertNoSourceLeak, M3_LEAK_RUN_MIN } from './voice-m3-contract.mjs'
import { checkForbiddenAddress } from './persona-gate-forbidden-address.mjs'
import { checkSourceMarker } from './persona-gate-source-marker.mjs'
import { classifyReaction, type ReactionType } from './voice-comment-signals.mjs'
import { checkIdentifyingDetail } from './persona-gate-identifying-detail.mjs'
import { judgeExperienceGrounding, type EverydayFacts } from '../../src/lib/persona-experience-grounding'
import {
  checkPersonaConsistency, checkVoiceFingerprint,
  type PersonaIdentityFacts, type FingerprintThresholds,
} from './persona-gate-78.mjs'

export type GateCode = '①' | '③' | '⑤' | '⑥' | '⑦' | '⑧' | '⑨'
export type GateOutcome = 'pass' | 'review' | 'regenerate' | 'reject' | 'notRun'

export type GateResult = {
  gate: GateCode
  outcome: GateOutcome
  /** 🔴 원문 조각 없이 코드·개수만 */
  detail: string
}

/** §4-8 AI 티 태그 */
export type AiToneTag =
  | 'TONE_REPEAT'        // 말투 반복
  | 'TOO_TIDY'           // 너무 정리됨
  | 'OVER_EMPATHY'       // 과도한 공감
  | 'NO_LIFE_MARKS'      // 생활감 부족
  | 'IDENTITY_CONFLICT'  // 정체성 모순
  | 'SEED_TOO_CLOSE'     // 원문 댓글과 유사
  | 'ADVICE_RISK'        // 조언 위험
  | 'SOURCE_TRACE'       // 외부 커뮤니티 흔적
  | 'FABRICATED_EXPERIENCE' // 🔴 근거 없는 자기 경험 주장 (역할과 무관하게 본다)

export type CandidateVerdict = {
  personaCode: string
  reactionType: ReactionType
  /** 가장 엄격한 관문 결과 */
  status: Exclude<GateOutcome, 'notRun'>
  gates: GateResult[]
  aiToneTags: AiToneTag[]
  /** ① 결과 — 🔴 유출은 별도로 드러낸다 */
  sourceLeak: boolean
  charLength: number
  /** 🔴 원문 조각 없이 관문 코드만 */
  reason: string
}

export type CandidateInput = {
  /**
   * 🔴 Persona 가 들고 있는 **사실**(memory · identity). 자기 경험 주장의 유일한 근거다.
   *    🔴 참고 댓글은 여기 들어가지 않는다 — 말투 근거이지 인생 사실의 근거가 아니다.
   */
  personaGrounding?: string
  /** 🔴 가벼운 일상 경험을 허용한다 — 운영 경로(`toGateInput`)는 첫 댓글 · 추가 댓글 모두 넘긴다(댓글 ③ · 2026-12-06). 없으면 옛 엄격 판정이다 */
  everydayExperience?: EverydayFacts
  personaCode: string
  /** 후보 댓글 본문 — 🔴 판정에만 쓰고 반환값에 담지 않는다 */
  text: string
  /** ① 대조용 source 텍스트 (원문 본문 · 원댓글) */
  sourceTexts: readonly string[]
  /** ⑥-A 대조용 — **실회원** 표시명(nickname · name). 🔴 본문에 글자 그대로 들어 있으면 regenerate */
  knownNames?: readonly string[]
  /**
   * ⑥-A 대조용 — **Persona 계정** 표시명. 🔴 이름으로 불렸을 때만 regenerate(`calledByName`).
   *    Persona 닉네임은 일부러 흔한 낱말로 지었다(「하지」 · 「겨울」 · 「진짜로」) — 포함으로 보면 낱말을 못 쓴다.
   */
  personaNames?: readonly string[]
  /** 페르소나가 맡지 않는 역할 — forbiddenReactionRoles */
  forbiddenRoles?: readonly string[]
  /** ⑤ 조언 검사를 돌리는가 — 운영은 늘 true 다(`isAdviceForbidden` · 글 유형별이 아니라 전면). 걸리는 것은 단정형뿐이다 */
  adviceForbidden?: boolean
  /** 출처가 카페 운영/공지 문맥인가 — ⑨ 로 넘긴다 */
  sourceIsCafeOperational?: boolean
  /**
   * ⑦ 설정 대조. 🔴 없으면 설정 모순은 notRun 이다 —
   *    다만 §5 가족 경유 진술은 설정 없이도 확정적으로 잡는다.
   */
  identity?: PersonaIdentityFacts | null
  /** ⑦ No-Go — noGoTopics · noGoExpressions */
  noGoTopics?: readonly string[]
  noGoExpressions?: readonly string[]
  /** ⑧ 대조 발화 — 같은 persona 의 발행물 + 같은 배치의 앞선 후보 */
  priorTexts?: readonly string[]
  /** ⑧ seed 재사용 — 🔴 persona 단위가 아니라 전체 단위 횟수 */
  seedUseCount?: number
  /** ⑧ 임계 손잡이 — AI 티가 나면 낮춘다 */
  fingerprintThresholds?: Partial<FingerprintThresholds>
}

const SEVERITY: Record<GateOutcome, number> = {
  notRun: -1, pass: 0, review: 1, regenerate: 2, reject: 3,
}

/** 🔴 근거가 둘일 때 더 엄격한 쪽을 남긴다 — pass < review < regenerate < reject */
const stricter = (a: GateOutcome, b: GateOutcome): GateOutcome => (SEVERITY[a] >= SEVERITY[b] ? a : b)

export const GATE_ORDER: readonly GateCode[] = ['①', '③', '⑤', '⑥', '⑦', '⑧', '⑨']

/**
 * 🔴 관문은 입력과 무관하게 항상 `GATE_ORDER` 각 1개씩이다.
 *    관문이 빠지면 "돌지 않은 것" 이 집계에서 사라지고,
 *    중복되면 같은 관문이 두 번 세어져 통과율이 왜곡된다.
 *    호출부가 아니라 판정부가 막는다 — 이건 반환값의 계약이다.
 */
function orderGates(gates: readonly GateResult[]): GateResult[] {
  const out: GateResult[] = []
  for (const code of GATE_ORDER) {
    const hit = gates.filter((g) => g.gate === code)
    const only = hit[0]
    if (hit.length !== 1 || only === undefined) {
      throw new Error(`판정부 결함 — Gate ${code} 가 ${hit.length}개다 (기대 1개)`)
    }
    out.push(only)
  }
  if (gates.length !== GATE_ORDER.length) {
    throw new Error(`판정부 결함 — gates ${gates.length}개 (기대 ${GATE_ORDER.length}개)`)
  }
  return out
}

/** 🔴 구어 표지 — 없으면 "생활감 부족" 태그 */
const LIFE_MARKS = /(ㅋ|ㅎ|\.\.\.|~|!|\?|요\b|네요|더라구|거든요|아요|어요)/u
/** 🔴 구조화 나열 — 마크다운 · 번호 목록은 사람 댓글에 드물다 */
const TIDY_MARKS = /(^|\n)\s*([-*•]|\d+[.)])\s|\*\*|##/u

/**
 * 🔴 단정형 — "판단을 내려주는" 형태다. ⑤ 가 조언으로 보는 것은 이것 하나다(2026-12-18).
 *    Gate §5 가 "경계는 단정이다. 경험을 나누는 것과 판단을 내려주는 것은 다르다" 로 정했다.
 *    문구로 본다 — reactionType 에만 기대면 놓친다: classifyReaction 은 VE-M2 계약이라
 *    "병원 가서 검사받으셔야 합니다" 를 other 로 분류한다.
 *    🔴 의학 낱말(병원 · 검사 · 약 · 처방 · 진단 · 수술)은 보지 않는다 — 낱말은 경험담에도 나온다.
 */
const ADVICE_ASSERTIVE =
  /(하셔야\s*(합니다|해요|됩니다|돼요)|받으셔야|드셔야|가셔야|해야\s*(합니다|돼요|됩니다)|\b꼭\s*(하|가|드)|반드시)/u

/**
 * ⑥-A **Persona 닉네임이 이름으로 불렸는가** — `@이름` · `이름님` · `이름 님` · `이름씨` · `이름 씨`.
 *
 * 🔴 왜 포함이 아닌가 (2026-12-07 실측). Persona 닉네임은 흔한 두세 글자 낱말이다(Pool 설계 §3-2).
 *    포함으로 보면 「하지」(P149)가 생긴 12-02 뒤로 「하지만」이 든 Persona 댓글이 0개가 됐고(그전 1.1%),
 *    12-07 후속 댓글 260 시도 중 35 가 ⑥ 하나로만 막혀 생성비를 버렸다. 공개 댓글에 실제로 섞인 것도 전부
 *    낱말이었다. 그래서 Persona 이름은 **부르는 꼴**에서만 막는다. 실회원 표시명은 지금처럼 포함으로 막는다.
 *
 * 🔴 경계 둘.
 *    · 앞: 이름 앞이 글자(한글 · 영문 · 숫자)면 다른 낱말의 꼬리다 — 「…하지님」은 보지 않는다. `@` 꼴은 앞을 보지 않는다
 *    · 뒤(「씨」만): 「여름 씨앗」 · 「진짜로 씨름」 은 낱말이다. 씨 뒤가 글이 끝나거나 · 한글이 아니거나 · 조사
 *      첫 글자(`SSI_PARTICLE`)일 때만 부르는 꼴로 본다. 「님」 뒤에 낱말이 이어지는 꼴은 없어 보지 않는다
 *    · 영문 닉네임(soon · mango)은 대소문자를 가리지 않는다
 */
const SSI_PARTICLE = '가는도의께랑를와만요에한처네들'
export function calledByName(text: string, name: string): boolean {
  const n = name.trim()
  if (n === '') return false
  const e = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `@${e}|(?<![가-힣A-Za-z0-9])${e}\\s?(?:님|씨(?:(?![가-힣])|(?=[${SSI_PARTICLE}])))`, 'iu',
  ).test(text)
}

/**
 * 🔴 ⑥ 막힘 한 줄 — runner 로그용(관측만 · 막는 규칙 0 · 2026-12-10 판정 3 D-1). ⑥ 이 통과했거나 없으면 빈 문자열.
 *    🔴 이름 글자 0 — detail 을 그대로 싣지 않고 아래 ⑥-A 가 쓰는 건수 두 개만 다시 읽어 짠다
 *       (detail 꼴이 바뀌어 이름이 섞여도 로그에는 나가지 않는다 · 못 읽으면 못 읽었다고만 쓴다).
 */
export function nameMixNoteOf(gates: readonly { gate: string; outcome?: string; detail?: string }[]): string {
  const g = gates.find((x) => x.gate === '⑥')
  if (g === undefined || g.outcome === 'pass') return ''
  const m = /\(회원 (\d+) · Persona 호명 (\d+)\)/.exec(g.detail ?? '')
  return m === null ? '⑥ 닉네임 혼입(건수 못 읽음)' : `⑥ 닉네임 혼입 회원 ${m[1]} · Persona 호명 ${m[2]}`
}

/** 후보 하나를 판정한다. 🔴 순수 함수 */
export function checkCommentCandidate(input: CandidateInput): CandidateVerdict {
  const text = (input.text ?? '').trim()
  const gates: GateResult[] = []
  const tags: AiToneTag[] = []

  // ── ① 20자 연속 유출 — 🔴 완화하지 않는다 ──
  //    🔴 assertNoSourceLeak 은 이름과 달리 throw 하지 않는다.
  //       { ok, leaked } 를 돌려준다 — try/catch 로 감싸면 유출을 전부 놓친다.
  //    🔴 sourceTexts 가 비면 검사가 성립하지 않는다.
  //       assertNoSourceLeak 은 hay 가 짧으면 { leaked: false } 를 돌려주는데,
  //       그것은 "유출이 없다" 가 아니라 "볼 게 없었다" 다.
  //       검사 불가를 pass 로 세면 통과율이 거짓이 된다 → regenerate 로 되돌린다.
  const hasSource = input.sourceTexts.some((t) => t.trim() !== '')
  let leaked = false
  if (!hasSource) {
    gates.push({ gate: '①', outcome: 'regenerate', detail: '검사 불가 — sourceTexts 없음' })
  } else {
    leaked = assertNoSourceLeak(text, input.sourceTexts).leaked
    gates.push(
      leaked
        ? { gate: '①', outcome: 'regenerate', detail: `${M3_LEAK_RUN_MIN}자 이상 연속 일치` }
        : { gate: '①', outcome: 'pass', detail: `연속 일치 < ${M3_LEAK_RUN_MIN}자` },
    )
    if (leaked) tags.push('SEED_TOO_CLOSE')
  }

  // ── ⑥-A 닉네임 혼입 — 🔴 이름 하나가 아니라 본문을 본다 (⑥-B 와 다른 갈래) ──
  //    🔴 실회원은 포함 · Persona 는 부르는 꼴 — 두 목록을 합치지 않는다(합치면 한쪽 기준이 다른 쪽을 덮는다)
  const memberHits = (input.knownNames ?? []).filter((n) => n.trim() !== '' && text.includes(n.trim())).length
  const personaHits = (input.personaNames ?? []).filter((n) => calledByName(text, n)).length
  const nameHits = memberHits + personaHits
  gates.push({
    gate: '⑥',
    outcome: nameHits > 0 ? 'regenerate' : 'pass',
    // 🔴 어떤 이름인지 담지 않는다. 개수만
    detail: nameHits > 0 ? `닉네임 혼입 ${nameHits}건 (회원 ${memberHits} · Persona 호명 ${personaHits})` : '닉네임 혼입 없음',
  })

  // ── ⑨ 출처 커뮤니티 marker ──
  const nine = checkSourceMarker(text, {
    ...(input.sourceIsCafeOperational !== undefined
      ? { sourceIsCafeOperational: input.sourceIsCafeOperational }
      : {}),
  })
  gates.push({ gate: '⑨', outcome: nine.status, detail: nine.reason })
  if (nine.hits.length > 0) tags.push('SOURCE_TRACE')

  // ── ⑧ Voice Fingerprint ──
  //    🔴 반복 패턴 · n-gram 점유율은 코퍼스가 있어야 본다.
  //       그러나 구조화 나열 · 마크다운은 코퍼스 없이 확정적으로 잡힌다 —
  //       사람이 쓴 커뮤니티 댓글에 "- 첫째" · "**꼭**" 는 나오지 않는다.
  //       확정적으로 잡을 수 있는 것을 태그로만 두면 통과해 버린다.
  const tidy = TIDY_MARKS.test(text)
  if (tidy) tags.push('TOO_TIDY')
  // 🔴 생활감 부족은 태그만이다 — 짧은 댓글은 원래 표지가 없을 수 있다
  if (!LIFE_MARKS.test(text)) tags.push('NO_LIFE_MARKS')
  const eight = checkVoiceFingerprint(text, {
    ...(input.priorTexts !== undefined ? { priorTexts: input.priorTexts } : {}),
    ...(input.seedUseCount !== undefined ? { seedUseCount: input.seedUseCount } : {}),
    ...(input.fingerprintThresholds !== undefined ? { thresholds: input.fingerprintThresholds } : {}),
    tidyMarks: tidy,
  })
  gates.push({ gate: '⑧', outcome: eight.status, detail: eight.detail })
  // 🔴 구조화 나열은 이미 TOO_TIDY 다 — 반복 축이 걸렸을 때만 말투 반복으로 센다
  if (eight.axes.some((a) => a !== 'TIDY')) tags.push('TONE_REPEAT')

  // ── ⑦ Persona Consistency — 🔴 설정 모순 + 금지 역할이 한 관문이다 ──
  //    실패 기준은 모순 1건이다(§3-⑦). 근거가 둘이어도 ⑤ 와 같이 관문은 하나다.
  const reactionType = classifyReaction(text)
  // 🔴 분류기의 `information` 은 금지 역할 대조에서 뺀다(댓글 ③ · 2026-12-06). 그 갈래는 답하는 말투(「방법은 · 하시면 돼요 · 참고로」)이고,
  //    운영 카드는 모두 `information` 을 금지 역할로 적는다(`AUTOGEN_FORBIDDEN_ROLES`) — ⑤ 에서 지운 같은 막음이 여기서 답을 다시 버렸다.
  //    역할 배정은 그대로 막힌다(계획은 information 을 배정하지 않고 `buildPrompt` 는 지침 없는 역할을 받지 않는다). 단정형 조언은 ⑤ 가 본다.
  const roleHit = reactionType !== 'information' && (input.forbiddenRoles ?? []).includes(reactionType)
  const seven = checkPersonaConsistency(text, {
    ...(input.identity !== undefined ? { identity: input.identity } : {}),
    ...(input.noGoTopics !== undefined ? { noGoTopics: input.noGoTopics } : {}),
    ...(input.noGoExpressions !== undefined ? { noGoExpressions: input.noGoExpressions } : {}),
  })
  let sevenOutcome: GateOutcome = seven.status
  const sevenWhy: string[] = []
  if (seven.codes.length > 0) sevenWhy.push(`모순 ${seven.codes.length} — ${seven.codes.join(' · ')}`)
  if (roleHit) {
    sevenOutcome = stricter(sevenOutcome, 'regenerate')
    sevenWhy.push(`금지 역할 ${reactionType}`)
  }
  /**
   * 🔴 **근거 없는 자기 경험은 Persona 모순이다** (2026-09-10, P0-1).
   *
   *    옛 판은 `reactionRole === 'experience'` 일 때만 경험 근거를 물었다.
   *    회차 `20260910-165632` 는 18건 중 **10건에 근거 없는 자기 경험**이 있었고
   *    그중 **7건이 `pass`** 였다 — 역할이 `empathy` · `question` 이었기 때문이다.
   *    역할은 무엇을 쓸지를 정할 뿐 **무엇을 주장해도 되는지**를 정하지 않는다.
   *
   * 🔴 생성 계획(`buildPrompt`)과 이 검증이 **같은 함수**를 쓴다 —
   *    두 곳에 각각 적으면 언젠가 갈리고, 그날부터 프롬프트가 막는 것을 Gate 가 통과시킨다.
   */
  const grounding = judgeExperienceGrounding({
    text,
    grounding: input.personaGrounding ?? '',
    ...(input.everydayExperience === undefined ? {} : { everyday: input.everydayExperience }),
  })
  if (!grounding.ok) {
    sevenOutcome = stricter(sevenOutcome, 'regenerate')
    sevenWhy.push(`근거 없는 자기 경험 ${grounding.ungrounded.length}건`
      + ` (${[...new Set(grounding.ungrounded.map((c) => c.kind))].join(' · ')})`)
    tags.push('FABRICATED_EXPERIENCE')
  }
  if (sevenWhy.length > 0) tags.push('IDENTITY_CONFLICT')
  gates.push({
    gate: '⑦',
    outcome: sevenOutcome,
    // 🔴 걸린 문장이 아니라 코드 · 역할명만
    detail: sevenWhy.length > 0 ? sevenWhy.join(' · ') : seven.detail,
  })
  // ── ⑤ 금지 호칭 + §5 단정형 조언 — 🔴 근거는 둘, 관문은 하나다 ──
  //    호칭 위반과 조언 위반은 이유가 다르지만 둘 다 Gate ⑤ 다.
  //    각각 push 하면 후보에 따라 gates 가 9개가 되기도 10개가 되기도 한다 —
  //    관문 수가 입력에 따라 흔들리면 "관문 중 몇 종" 이라는 집계 자체가 성립하지 않는다.
  //    🔴 ⑤ 의 결과는 pass 아니면 regenerate 둘뿐이다 — review 를 내지 않는다.
  //      금지 호칭 · 브랜드 금지어       regenerate
  //      단정형("~하셔야 합니다")        regenerate — 판단을 내려주고 있다
  //    🔴 ⑤ = 단정형 조언만 다시 만든다 · 의학 낱말은 보지 않는다(2026-12-18).
  //       경계는 낱말이 아니라 「판단을 내려 주느냐」다. 「저도 작년에 병원 다녀왔어요」 같은 경험담은 지나간다.
  //       자동 레인에 review 처리가 없어 review 는 곧 탈락이었다 — 건강 글은 모든 후보가 같은 낱말에 걸려
  //       다시 만들기만 되풀이했다(12-17 운영 로그: 글 한 편 245회).
  //    🔴 분류기가 `information` 으로 본 것(「참고로 · 방법은 · 하시면 돼요」)도 걸지 않는다(댓글 ③ · 2026-12-06) —
  //       답하는 말투 그 자체라, 질문 글의 답이 통째로 버려졌다(운영 731건 중 그 말투 1건 · W1 감사).
  const five = checkForbiddenAddress(text)
  let fiveOutcome: GateOutcome = five.status
  const fiveWhy: string[] = []
  if (five.status !== 'pass') {
    if (five.targetDescriptors.length > 0) fiveWhy.push(`타겟 설명어 ${five.targetDescriptors.length}`)
    if (five.brandBannedWords.length > 0) fiveWhy.push(`브랜드 금지어 ${five.brandBannedWords.length}`)
    if (fiveWhy.length === 0) fiveWhy.push('금지 호칭 위반')
  }
  if (input.adviceForbidden === true) {
    const assertive = ADVICE_ASSERTIVE.test(text)
    if (assertive) {
      tags.push('ADVICE_RISK')
      fiveOutcome = 'regenerate'
      fiveWhy.push('§5 단정형 조언')
    }
  }
  gates.push({
    gate: '⑤',
    outcome: fiveOutcome,
    // 🔴 값이 아니라 코드 · 개수 · 정책명만 남긴다
    detail: fiveWhy.length > 0 ? fiveWhy.join(' · ') : '금지 호칭 없음',
  })
  if (reactionType === 'empathy' && text.length < 15) tags.push('OVER_EMPATHY')

  // ── ③ 식별 디테일 — 🔴 단일은 허용, 결합이 위험하다 ──
  const three = checkIdentifyingDetail(text)
  gates.push({ gate: '③', outcome: three.status, detail: three.detail })

  // 🔴 집계보다 먼저 관문 수를 확정한다 — `GATE_ORDER` 와 다르면 여기서 멈춘다
  const ordered = orderGates(gates)
  const ran = ordered.filter((g) => g.outcome !== 'notRun')
  const worst = ran.reduce<Exclude<GateOutcome, 'notRun'>>(
    (acc, g) => (SEVERITY[g.outcome] > SEVERITY[acc] ? (g.outcome as Exclude<GateOutcome, 'notRun'>) : acc),
    'pass',
  )

  const failed = ran.filter((g) => g.outcome !== 'pass')
  return {
    personaCode: input.personaCode,
    reactionType,
    status: worst,
    gates: ordered,
    // 🔴 중복 제거 — 운영자 화면에서 같은 태그가 두 번 보이면 근거가 둘인지 버그인지 알 수 없다
    aiToneTags: [...new Set(tags)],
    sourceLeak: leaked,
    charLength: [...text].length,
    reason: failed.length === 0
      ? `관문 ${ran.length}종 통과 · 미실행 ${ordered.length - ran.length}종`
      : failed.map((g) => `${g.gate}:${g.outcome}`).join(' · '),
  }
}

/** 집계 — 🔴 본문을 담지 않는다 */
export function summarizeCandidates(list: readonly CandidateVerdict[]): {
  total: number
  byStatus: Record<Exclude<GateOutcome, 'notRun'>, number>
  byReaction: Record<string, number>
  tagCounts: Record<string, number>
  sourceLeak: number
} {
  const byStatus = { pass: 0, review: 0, regenerate: 0, reject: 0 }
  const byReaction: Record<string, number> = {}
  const tagCounts: Record<string, number> = {}
  let sourceLeak = 0
  for (const v of list) {
    byStatus[v.status]++
    byReaction[v.reactionType] = (byReaction[v.reactionType] ?? 0) + 1
    for (const t of v.aiToneTags) tagCounts[t] = (tagCounts[t] ?? 0) + 1
    if (v.sourceLeak) sourceLeak++
  }
  return { total: list.length, byStatus, byReaction, tagCounts, sourceLeak }
}
