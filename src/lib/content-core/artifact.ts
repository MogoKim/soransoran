/**
 * HumanReviewArtifact — 🔴 **사람이 근거를 보고 판단하는 한 장**
 *
 * 🔴 **담지 않는 것**: 원문 전문 · 프롬프트 원문 · 응답 원문 · API 키 · 개인정보 ·
 *    작성자 · URL · 댓글 본문. 근거는 `SourceEvidencePacket` 이 이미 300자로 묶었다.
 *
 * 🔴 `machineOutcome` 은 **READY 가 아니다.** `humanDecision` 이 비어 있으면
 *    아직 아무도 이 글을 받아들이지 않은 것이다.
 */
import { EVIDENCE_CHAR_BUDGET, type SourceEvidencePacket, type WorkingScope } from './evidence'
import type { ClosingIntent, ContentRole, DropReason, ProtectedFact } from './source-facts'
import type { PersonaDecision, SelfBasis, SpeakerWarrant, Stance, WarrantRejection } from './speaker'
import type { GenerationContract } from './pipeline'
import { isSpeakerSetKey, type CallOutcome, type GenerationFailure } from './generation-failure'
import type { VoiceProvenance } from './voice-evidence'
import type {
  DeterministicResult, DroppedFromSource, LifeContradiction, MachineOutcome, ReviewCompletion,
  SemanticVerdict, UnsupportedAddition,
} from './review'

/**
 * 🔴 **human-review-v10 (quality-v35)** — 근거 칸이 기록 묶음(300자 · 머리+꼬리)이고, 초안이 원문을 어디까지 읽었나
 *    (`workingScope` · `workingChars`)를 함께 싣는다. 머리로 만든 옛 결과를 전문 회차가 재사용하지 않게 판을 올린다.
 */
export const ARTIFACT_VERSION = 'human-review-v10'

/** 🔴 사람만 적을 수 있다 — 기계가 채우면 사칭이다 */
export const HUMAN_VERDICTS = ['READY', 'EDIT_REQUIRED', 'HOLD'] as const
export type HumanVerdict = (typeof HUMAN_VERDICTS)[number]

/**
 * 🔴 **`ageCheck` 를 없앴다** (2026-09-19). 나이·가족 나이 모순은 통합 의미 검수의
 *    `lifeContradictions` 가 **같은 근거(초안 속 문장)** 로 받는다 — 카드의 나이대와
 *    자녀 나이대가 이미 그 프롬프트에 들어가 있고, 확정 가능한 자기 나이 모순은
 *    deterministic 이 계속 본다. 정상 경로 4회 → 3회.
 *    🔴 **동등성이 증명된 것은 아니다.** 계약이 같다는 것까지만 확인됐고,
 *       실제 모델이 같은 판정을 내는지는 유료 실측으로만 안다.
 */
export type CallMeta = {
  stage: 'speakerPlan' | 'draftGen' | 'semanticReview'
  /**
   * 🔴 **어느 모델이 이 단계를 맡았는가** (2026-09-19). 단계마다 모델이 다를 수 있어
   *    회차 비용을 합쳐 놓으면 **무엇이 얼마를 썼는지 알 수 없다.**
   */
  model: string | null
  count: number
  inputTokens: number | null
  /** 🔴 과금 기준 출력 — Gemini 는 `candidates + thoughts` 합이다 */
  outputTokens: number | null
  /**
   * 🔴 **그 중 thinking 이 몇인가.** `outputTokens` 에 이미 포함돼 있고,
   *    이 칸은 **포함됐음을 사람이 확인하는 값**이다. 모르면 null 이다 —
   *    thinking 을 쓰지 않는 모델은 null, 썼는데 못 읽었으면 그 건은 미정산이다.
   */
  thoughtsTokens: number | null
  usd: number | null
  /**
   * 🔴 **같은 단계의 몇 번째 시도인가** (2026-10-12 Batch B). 1 이 첫 시도, 2 가 일시 실패 뒤 재시도다.
   *    재시도도 **자기 줄**을 갖는다 — 두 시도의 비용을 한 줄에 합치면 이중 정산·누락을 볼 수 없다.
   *    이 판 전 artifact 에는 없다(=1).
   */
  attempt?: 1 | 2
  /** 🔴 이 요청의 결과 — 재시도 자격은 이 값으로만 정한다(`generation-failure`) */
  outcome?: CallOutcome
}

export type HumanReviewArtifact = {
  artifactVersion: string
  /**
   * 🔴 **이 시도가 받은 화자 묶음 열쇠** (2026-11-10 retry-authority-v7) — `speakerSetKeyOf` 의 값(해시)이다.
   *    생성 캐시 key 의 꼬리와 같은 값이고, 같은 묶음으로 Persona 부적격을 다시 사지 않게 하는 열쇠다.
   *    옛 artifact 에는 없다 — 읽는 쪽이 `null` 로 본다(역사 판독 포맷 그대로).
   */
  speakerSetDigest?: string
  /**
   * 🔴 **불투명 id** (2026-09-20). 이 한 장을 정확히 가리키는 이름이다.
   *
   *    🔴 **원문 제목·본문·해시에서 만들지 않는다.** 그렇게 만들면 id 자체가
   *       원문의 지문이 되어 DB·큐에 원문이 새어 나간다. 회차마다 새로 만드는
   *       무작위 값이고, 같은 원천을 두 번 만들면 **서로 다른 id** 다.
   *    🔴 같은 값이 artifact → candidate → gateResults.autoDraft → 사람 검토까지 간다.
   */
  artifactId: string
  /**
   * 🔴 **원천 사이트** (2026-09-30 야간 P0-B) — 원천은 (사이트, id) 쌍이다. 이 판부터 생성기가 반드시 싣는다.
   *    옛 artifact 에는 없다(`undefined`) — 읽는 쪽(`artifactRecordOutcome`)이 호환 경계에서 지문으로만 원천을 정한다.
   */
  sourceSite?: string
  sourceArticleId: string
  generatedAt: string
  /**
   * 🔴 **어떤 계약으로 만들었는가** (2026-09-20). 다음 회차가 "지난 HOLD 가 지금도
   *    결론인가" 를 이 값으로 판단한다. `artifactVersion` 은 스키마 판일 뿐이다.
   */
  contract: GenerationContract

  evidence: {
    title: string
    spans: SourceEvidencePacket['spans']
    bodyEvidenceChars: number
    /** 🔴 제목까지 합친 저장 원문 총량 — 예산이 걸리는 값 */
    totalEvidenceChars: number
    bodyLength: number
    truncated: boolean
    omittedRatio: number
    contextSufficiency: SourceEvidencePacket['contextSufficiency']
    insufficientReasons: SourceEvidencePacket['insufficientReasons']
    packetVersion: string
    /**
     * 🔴 **이 초안이 원문을 어디까지 읽었나** (quality-v35 · human-review-v10) — `full` 은 작업 본문(수집 뒤 6시간 마스킹본)으로
     *    만든 초안이다. 위 칸은 그래도 300자 기록 묶음이다. 나중 재판정이 이 표식으로 저장된 머리를 「잘린 원문」으로 읽지 않는다.
     *    `workingChars` 는 작업 묶음에 담긴 본문 글자 수(길이만)다. 이 판 전 artifact 에는 없다 — 읽는 쪽이 `head` 로 본다.
     */
    workingChars?: number
    workingScope?: WorkingScope
  }

  /** 🔴 근거를 지목하지 못해 버린 것 — 조용히 사라지지 않게 남긴다 */
  dropped: { text: string; why: DropReason }[]

  /**
   * 🔴 **화자 계획 한 장** — 자격 사실을 표현하는 구조는 `warrants` 하나뿐이다
   *    (2026-09-19 대안 D: `essence.claimRequirements` 와 `speaker.unmetClaims` 두 벌을 없앴다).
   */
  plan: {
    personaCode: string | null
    stance: Stance | null
    /** 🔴 1인칭을 허가받은 방식 — 빈 배열과 구분되는 명시적 값 */
    selfBasis: SelfBasis | null
    /** 🔴 코드 검증을 통과한 허가 근거만 */
    warrants: SpeakerWarrant[]
    universalReason: string
    /** 🔴 1인칭이 거절된 이유 — 자리를 낮추거나 HOLD 한 근거 */
    rejection: WarrantRejection | null
    protectedFacts: ProtectedFact[]
    closingIntent: ClosingIntent | null
    contentRoles: ContentRole[]
    reason: string
    /**
     * 🔴 **다음 회차가 반드시 써야 하는 후보** (2026-09-23 마스터 P0-3).
     *    앞판은 `resolveLoadBearing` 의 추천이 **사람이 읽는 문구에만** 들어갔다 —
     *    그래서 다음 회차가 또 다른 불일치 Persona 를 고를 수 있었다.
     *    🔴 값으로 남겨야 다음 회차가 강제된다. 빈 배열은 "추천 없음" 이다.
     */
    suggestedPersonaCodes: string[]
    /**
     * 🔴 **누가 Persona 를 정했나** (2026-10-12 Batch B · canon §4.1). 언제나 코드다 — 유료 초안
     *    요청 **전에** 정해지고 초안·검수·발행이 바꾸지 않는다. 판독이 망가져 정하지 못했으면 `null`.
     *    이 판 전 artifact 에는 없다.
     */
    personaDecision?: PersonaDecision | null
  }

  voice: {
    provenance: VoiceProvenance | null
    blindCheckPoints: string[]
  }

  /** 🔴 만들지 않았으면 null — 빈 문자열로 있는 척하지 않는다 */
  draft: { title: string; body: string } | null

  review: {
    deterministic: DeterministicResult
    semantic: SemanticVerdict | null
    /** 이 판 전 artifact에는 없다. 1차 차단 finding과 확인 결과를 보존한다. */
    semanticConfirmation?: {
      status: 'notRequired' | 'confirmed' | 'unconfirmed' | 'failed'
      first: SemanticVerdict | null
    }
    semanticCompletion: ReviewCompletion
    /** 🔴 원문에 있었는데 초안에서 사라진 것 — **원문** 속 문장을 가리킨다 */
    droppedFromSource: DroppedFromSource[]
    /** 🔴 원문·카드에 없던 새 사건 — **초안** 속 문장을 가리킨다 */
    unsupportedAdditions: UnsupportedAddition[]
    /** 🔴 카드와 다른 생활사를 자기 일로 주장한 곳 (나이·자녀 나이 포함) */
    lifeContradictions: LifeContradiction[]
    /**
     * 🔴 말투 참고의 사건을 가져왔는가. Persona 말투와의 어긋남(`mismatch`)은 quality-v30 에서 지웠다 —
     *    글의 꼴은 원문을 따르므로 Persona 말투와 다른 것은 결함이 아니다. 앞판 artifact 에는 그 칸이 남아 있다.
     */
    voice: { contentLeak: boolean }
    /** 🔴 기계 값이다. READY 가 아니다 */
    machineOutcome: MachineOutcome
    machineReason: string
  }

  /** 🔴 사람이 채우는 칸 — 기계는 null 로 둔다 */
  humanDecision: {
    verdict: HumanVerdict | null
    reasons: string[]
    reviewedAt: string | null
  }

  cost: {
    calls: CallMeta[]
    totalCalls: number
    totalInputTokens: number | null
    totalOutputTokens: number | null
    totalUsd: number | null
  }

  /**
   * 🔴 **이 원천을 무엇 때문에 잃었나** (2026-10-12 Batch B). 채택이면 `null` 이다.
   *    `review.semanticCompletion.cause` 는 "다음 회차에 다시 볼까" 를 정하고, 이 칸은 손실 유형을 말한다
   *    (timeout · 잘림 · 파싱 · 제공사 · 사용량 미상 · Persona 자격 · 안전·품질 …).
   *    이 판 전 artifact 에는 없다.
   */
  failure?: GenerationFailure | null
}

/** 🔴 기록 직전 관문 — 담으면 안 되는 것이 들어갔는가 */
export function violatesArtifact(a: HumanReviewArtifact): string[] {
  const bad: string[] = []
  if (!/^[0-9a-f]{32}$/.test(a.artifactId)) bad.push('🔴 artifactId 가 불투명 id 모양이 아니다')
  if (a.humanDecision.verdict !== null) bad.push('🔴 기계가 사람 판정을 채웠다')
  if (a.humanDecision.reviewedAt !== null) bad.push('🔴 기계가 사람 검토 시각을 채웠다')
  const json = JSON.stringify(a)
  for (const [label, re] of [
    ['API 키', /sk-[A-Za-z0-9_-]{8,}/],
    ['연락처', /\b01[016-9][-.\s]?\d{3,4}[-.\s]?\d{4}\b/],
    ['메일', /[\w.+-]+@[\w-]+\.[\w.]+/],
    ['URL', /https?:\/\//],
  ] as const) {
    if (re.test(json)) bad.push(`🔴 ${label} 가 들어 있다`)
  }
  if (a.evidence.bodyEvidenceChars > a.evidence.bodyLength && a.evidence.bodyLength > 0) {
    bad.push('🔴 근거가 원문보다 길다 — 배선이 어긋났다')
  }
  // 🔴 제목까지 합친 총량이 예산 안인가 — 앞판은 제목이 공짜였다
  if (a.evidence.totalEvidenceChars > EVIDENCE_CHAR_BUDGET) {
    bad.push(`🔴 저장 원문 총량 ${a.evidence.totalEvidenceChars}자 — 예산 ${EVIDENCE_CHAR_BUDGET}자를 넘었다`)
  }
  // 🔴 화자 묶음 칸은 단일 형식만(`isSpeakerSetKey`) — 임의 문자열을 artifact 로 내보내지 않는다
  if (a.speakerSetDigest !== undefined && !isSpeakerSetKey(a.speakerSetDigest)) {
    bad.push('🔴 speakerSetDigest 가 화자 묶음 열쇠 모양이 아니다')
  }
  if (a.review.machineOutcome === 'adopt' && !a.review.semanticCompletion.complete) {
    bad.push('🔴 완주하지 못한 검수로 adopt 가 됐다')
  }
  return bad
}

/** 사람이 읽는 한 줄 — 🔴 판정이 아니라 요약이다 */
export function artifactSummary(a: HumanReviewArtifact): string {
  const s = a.plan
  return [
    `${a.sourceArticleId}`,
    `근거 ${a.evidence.bodyEvidenceChars}/${a.evidence.bodyLength}자${a.evidence.truncated ? ' (잘림)' : ''}`,
    `${s.personaCode ?? '화자 없음'} · ${s.stance ?? '자리 없음'}`
      + (s.selfBasis === null ? '' : `(${s.selfBasis})`),
    `기계 ${a.review.machineOutcome}`,
    `사람 ${a.humanDecision.verdict ?? '미판정'}`,
  ].join(' · ')
}
