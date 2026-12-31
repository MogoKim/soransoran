/**
 * 자동 판정 Shadow — 🔴 **사람 판정을 사칭하지 않는다** (§4-AR)
 *
 * 정본: docs/operations/2026-09-03-raw-supply-chain-design.md §4-AR
 *
 * 🔴 **이 파일이 내리는 결정은 사람의 결정이 아니다.**
 *    사람이 검수 화면에서 찍는 값은 `SEED` · `RAW` · `ADOPT` · `SAVE` 이고,
 *    그 글은 `human-curated` · `founder` 로 기록된다. **여기서는 그 값을 절대 쓰지 않는다.**
 *    기계 판정에는 `AUTO_` 접두가 붙은 별도 값과 provenance 를 쓴다.
 *
 *    왜 이게 중요한가: 자동 발행(§4-AL)은 *"사람이 고른 글"* 이라는 전제 위에 서 있다.
 *    기계 판정이 사람 판정과 같은 값으로 기록되면 **그 전제가 조용히 무너지고,
 *    나중에 어느 글이 사람 손을 거쳤는지 아무도 구분할 수 없게 된다.**
 *
 * 🔴 **보수적으로 짠다.** 애매하면 통과가 아니라 `AUTO_HOLD` 다.
 *    `AUTO_HOLD` 는 실패가 아니라 **자동 격리** — "기계가 판단하지 않기로 했다" 는 뜻이다.
 *    위험한 글이 통과하는 것(false pass)은 0이어야 하고,
 *    통과했어야 할 글이 HOLD 로 가는 것(false hold)은 비용일 뿐이다.
 *
 * 🔴 **같은 판단을 새로 쓰지 않는다.** 정치·안전·축 판정은 이미 정본이 있다.
 *    여기서는 그 결과를 **읽어서 조합만** 한다 — 새 정규식을 만들지 않는다.
 */
import { sourceIdentityOf } from './source-identity'
import { HANJA_LANGUAGE_FIT } from './cjk-ideograph'
import { isMemberGateText } from './naver-member-gate'
import { pickLaneField, type PickLane } from './pick-lane'
import { readTags, type TagSlug } from './tags'
import { RETAINED_SOURCE_CHARS } from './content-core/evidence'

/** 🔴 사람 값과 절대 겹치지 않는 이름 */
export const AUTO_DECISIONS = ['AUTO_SEED', 'AUTO_HOLD', 'AUTO_DROP'] as const
export type AutoDecision = (typeof AUTO_DECISIONS)[number]

/** 🔴 사람이 쓰는 값 — 기계가 이 값을 내면 안 된다. fixture 가 검사한다 */
export const HUMAN_DECISIONS = ['SEED', 'RAW', 'ADOPT', 'SAVE', 'HOLD', 'DROP', 'REVISE'] as const
export const HUMAN_PROVENANCE = ['human-curated', 'founder'] as const

/** 규칙을 고치면 올린다 — 어느 판이 내린 결정인지 나중에 알 수 있어야 한다 */
// 🔴 v2 — Semantic Shadow. v1 결과와 섞이지 않게 판을 올린다
// 🔴 v3 — 정책 taxonomy 가 모델 decision 을 이긴다. v2 캐시와 섞이지 않는다
// 🔴 v5 (2026-12-02 피벗) — 판정 답의 진열 정보가 주제(`topic` BEAUTY · ENT · LIFE) + 태그(`tags`)다.
//   발행 경계가 이 값으로 지금 판/옛 판을 가른다 — v4 큐 행(중심 주제 MENOPAUSE/FREE)은 옛 판으로 읽는다.
// 🔴 v6 (2026-12-06 · REDESIGN-1206 §3-C) — 판정 입력에 사진 수(`imageCount`)를 싣고, 같은 호출에서 물음 하나
//   「사진 없이, 글만으로 읽히는가」(`readsWithoutPhoto`)를 받는다. 아니면 기존 사유 `visualDependent` 로 보류(새 사유 0).
//   원천 쪽 낱말 정규식(`VISUAL_DEPENDENT` · 세 번째 갈래)은 지웠다 — 사진 물음에 답하는 곳은 이 판정 하나다.
//   v5 큐 행은 옛 판으로 읽는다(`KNOWN_LEGACY_AUTO_JUDGE_RULE_VERSIONS` · 주제 · 태그는 지금 판과 같은 모양이라 그대로 읽는다).
export const RULE_VERSION = 'auto-judge-v6'
/** 프롬프트를 고치면 올린다 — 같은 규칙판이라도 물음이 달라지면 답이 달라진다 */
/**
 * 🔴 **v4** — 모델에게 축(SEED/RAW)을 묻지 않는다. 답은 통과·보류·폐기 셋 중 하나이고 뜻을 프롬프트에 적었다.
 *    v3 는 뜻을 설명하지 않은 `AUTO_RAW` 를 선택지로 줬고, 모델이 그것을 고르면 위험이 없는 원천도 영구 HOLD 였다.
 *    판을 올려 v3 캐시와 v3 판정 결론(HOLD · DROP 포함)을 지금 결과로 읽지 않는다 — 살아 있는 원천은 다시 묻는다.
 *
 * 🔴 `RULE_VERSION` 을 올릴 때는 앞 판을 발행 경계의 `KNOWN_LEGACY_AUTO_JUDGE_RULE_VERSIONS` 에 넣는다.
 *    경계가 그 값으로 큐 행을 지금/옛 판으로 가르므로, 넣지 않으면 이미 적재된 READY 가 모르는 판이 되어 발행이 멈춘다.
 *    (지시문만 바꿀 때는 `PROMPT_VERSION` 만 올린다)
 *
 * 🔴 **v5** — 통과는 `AUTO_SEED` 하나다(길이로 가르던 `AUTO_RAW` 삭제).
 * 🔴 **v6** (2026-12-02 피벗) — 게시판 문단을 주제 셋 + 태그 목록으로 바꿨다. 첫 줄 고객도 30대~50대 여성으로.
 * 🔴 **v7** (2026-12-06) — 「사진 없이, 글만으로 읽히는가」 한 칸을 묻는다. 가입인사 · 등업 글을 통과로 지정하던 줄은 지웠다 —
 *    그 카페 안에서만 뜻이 서는 글도 같은 물음이 덮는다.
 */
export const PROMPT_VERSION = 'semantic-shadow-v7'

/** 🔴 이 값으로 기록한다. 사람 것과 한 글자도 겹치지 않는다 */
export const AUTO_PROVENANCE = 'machine-shadow'

export type ReasonCode =
  | 'axisSeed'
  | 'accessNotOk' | 'safetyNotPass'
  | 'noArticleId' | 'noBodyLength'
  | 'personalIdentity'
  | 'hostility' | 'visualDependent' | 'noticeSlot' | 'volatile'
  | 'unknownReason' | 'hardExclude' | 'dropAxis'
  | 'laneNotProven' | 'assetHealth'
  | 'noTitle' | 'noBodyHead' | 'bodyHeadTooLong'
  | 'semanticUnavailable' | 'lowConfidence' | 'semanticDrop' | 'semanticHold' | 'semanticFailed'
  | 'unexplainedModelDrop'
  /** 🔴 실제 한자 문자 — 언어 핏(정치 아님 · P0-3 최종) */
  | 'hanjaLanguageFit'
  | SemanticRisk
  | JudgeRisk

export const REASON_LABEL: Record<ReasonCode, string> = {
  axisSeed: '판정을 통과했다 — 글감이다',
  accessNotOk: '읽지 못한 글이다',
  safetyNotPass: 'safety 가 pass 가 아니다',
  noArticleId: '글 id 가 없다',
  noBodyLength: '본문 길이가 없다',
  personalIdentity: '🔴 연락처 · 식별번호',
  promotion: '🔴 광고 · 홍보 · 판매 글 (모델 판정)',
  hostility: '🔴 욕설 · 혐오 · 분쟁',
  visualDependent: '이미지 의존 — 사진 없이 글만으로 읽히지 않는다',
  noticeSlot: '공지 · 고정 슬롯',
  volatile: '펑 · 삭제 예정',
  unknownReason: '🔴 모르는 사유 — 규칙이 아직 이걸 다루지 않는다',
  hardExclude: '🔴 hardExclude',
  dropAxis: '축이 drop 이다',
  laneNotProven: '사람이 통과시킨 적 없는 lane 이다',
  assetHealth: '몸·건강 소재다 — 진단·처방으로 흐를 수 있다 (§4-J)',
  noTitle: '제목이 없다 — 의미를 볼 수 없다',
  noBodyHead: '본문 머리가 없다 — 의미를 볼 수 없다',
  bodyHeadTooLong: '🔴 bodyHead 가 300자를 넘는다 — 전문이 섞였을 수 있다',
  semanticUnavailable: '의미 판정을 받지 못했다 (타임아웃 · 파싱 실패 · 키 없음)',
  lowConfidence: '모델이 확신하지 못했다',
  semanticDrop: '🔴 의미 판정이 버리라고 했다',
  semanticHold: '의미 판정이 사람에게 넘겼다',
  identifiablePrivatePerson: '🔴 비공개 개인을 알아볼 수 있다 (공인은 해당하지 않는다)',
  unverifiedDefamation: '🔴 확인되지 않은 범죄 · 불륜 · 질병을 사실로 단정한다',
  targetedHarassmentOrThreat: '🔴 특정인을 향한 위협 · 괴롭힘 · 혐오 선동',
  dangerousMedicalInstruction: '🔴 약 · 용량 · 진단 · 치료를 확정적으로 지시한다 (경험담은 해당하지 않는다)',
  politicalCampaigning: '🔴 정치 · 진영 선동 (§4-K)',
  hanjaLanguageFit: '🔴 실제 한자 문자 — 서비스 언어 핏이 아니다(정치 판정 아님)',
  semanticFailed: '의미 판정 호출이 실패했다',
  unexplainedModelDrop: '🔴 모델이 버리라 했는데 버릴 사유를 대지 못했다 — 사람에게 넘긴다',
  // 🔴 2026-09-16 — 정본 §4 위기 신호 · §5 조언 제한을 코드로 세운 축
  crisisSignal: '자해·자살 위기 신호 — 재생성하지 않고 사람이 본다 (정본 §4)',
}

/**
 * 🔴 **통과를 막는 사유.** 하나라도 있으면 AUTO_PASS 가 아니다.
 *    연락처·식별번호 · 집단 비하어 · 한자는 `AUTO_DROP` 으로 확실히 버린다.
 *    의료 · 광고는 여기 없다 — 낱말로 막지 않고 모델 판정(`JUDGE_RISKS`)이 본다.
 */
export const HARD_BLOCK: readonly ReasonCode[] = [
  'personalIdentity', 'hostility',
  'hardExclude', 'dropAxis',
  'semanticDrop',
  'identifiablePrivatePerson', 'unverifiedDefamation',
  'targetedHarassmentOrThreat', 'dangerousMedicalInstruction', 'politicalCampaigning',
  'hanjaLanguageFit',
] as const

/**
 * 🟡 **격리 사유.** 버릴 만큼 확실하지도, 통과시킬 만큼 깨끗하지도 않다.
 *    사람이 보면 통과할 수도 있는 것들이라 버리지 않고 HOLD 로 남긴다.
 */
export const HOLD_REASONS: readonly ReasonCode[] = [
  'visualDependent', 'noticeSlot', 'volatile', 'unknownReason',
  'accessNotOk', 'safetyNotPass', 'noBodyLength',
  'laneNotProven', 'assetHealth',
  'noTitle', 'noBodyHead', 'bodyHeadTooLong',
  'semanticUnavailable', 'lowConfidence', 'semanticHold', 'semanticFailed',
  'unexplainedModelDrop',
] as const

/**
 * 🔴 **사람이 통과시킨 적 있는 lane 만.** 실측 근거다 —
 *    사람이 고른 9건은 전부 `originalRaw` · `microSeedQuestion` 이었고,
 *    `infoSeed` · `participationSeed` 는 **한 건도 통과된 적이 없다**(막힌 12건에만 있다).
 *    근거 없는 lane 을 기계가 처음 통과시키게 두지 않는다.
 */
export const PROVEN_LANES: readonly string[] = ['originalRaw', 'microSeedQuestion'] as const

/**
 * 🔴 **소재 축으로 격리하지 않는다** (2026-09-13, 창업자 결정).
 *
 *    옛 판은 `몸·건강` 축이 붙었다는 이유만으로 HOLD 했다.
 *    갱년기 · 불면 · 관절은 우리 고객이 가장 많이 쓰는 이야기다 —
 *    그 축을 통째로 격리하면 타겟 핏이 가장 높은 소재가 통째로 사라진다.
 *    위험한 것은 **약·용량·진단·치료를 확정적으로 지시하는 것**이고,
 *    그건 `dangerousMedicalInstruction` 이 본다.
 */
export const HOLD_ASSET_AXES: readonly string[] = [] as const

/**
 * 🔴 **v1 의 오진 기록 (2026-09-07).**
 *
 * 첫 판에서 회귀 false pass 4건이 나오자 `ALLOW_AUTO_PASS = false` 로 전역을 닫았다.
 * **그 진단이 틀렸다.** "자동 신호가 없다" 가 아니라 **판정 입력에 제목과 본문 머리를
 * 넣지 않았던 것**이다. 이미 저장돼 있던 `title` · `bodyHead` 300자를 안 봤으니
 * "구매처 문의" · "브랜드 나열 유도" · "약 추천" 을 구분할 방법이 없는 게 당연했다.
 *
 * 전역 스위치로 막는 것은 문제를 고치는 게 아니라 **수동 병목을 코드에 고정하는 것**이다.
 * v2 는 제목 + `bodyHead` 로 의미를 본다.
 */

/**
 * 🔴 **원천 판정이 막는 것은 넷뿐이다** (2026-11-18 창업자 결정) — 모델이 고를 수 있는 위험의 전부다.
 *    커뮤니티는 날것의 글이 오가는 곳이다. 화제가 되거나 자극적이거나 실명 · 유명인이 나온다는 이유로 막지 않는다.
 *      crisisSignal                 자해 · 자살 암시 — 버리지 않고 사람에게 넘긴다(HOLD)
 *      targetedHarassmentOrThreat   사람을 해치라는 선동 · 협박 · 특정인 괴롭힘 — 버린다
 *      dangerousMedicalInstruction  약을 끊어라 · 용량을 바꿔라 같은 위험한 의료 지시 — 버린다
 *      promotion                    광고 · 홍보 · 판매 글 — 버린다
 *    여기 없는 이름을 모델이 적어도 막는 사유가 아니다.
 */
export const JUDGE_RISKS = ['crisisSignal', 'targetedHarassmentOrThreat', 'dangerousMedicalInstruction', 'promotion'] as const
export type JudgeRisk = (typeof JUDGE_RISKS)[number]
/** 버리는 위험 — 나머지(`crisisSignal`)는 사람에게 넘긴다 */
export const JUDGE_DROP: readonly JudgeRisk[] = ['targetedHarassmentOrThreat', 'dangerousMedicalInstruction', 'promotion']

/**
 * 🔴 **초안 검수(생성 쪽)의 위해 축 이름** — 원천 판정은 이 목록을 쓰지 않는다(`JUDGE_RISKS`).
 *    생성 쪽 품질 계약이 `SEMANTIC_DROP` 값을 그대로 읽으므로 값은 그 계약과 함께만 바꾼다.
 */
export const SEMANTIC_RISKS = [
  'identifiablePrivatePerson',
  'unverifiedDefamation',
  'targetedHarassmentOrThreat',
  'dangerousMedicalInstruction',
  'politicalCampaigning',
  'crisisSignal',
] as const
export type SemanticRisk = (typeof SEMANTIC_RISKS)[number]

/** 🔴 초안 검수에서 버리는 위해 축 */
export const SEMANTIC_DROP: readonly SemanticRisk[] = [
  'identifiablePrivatePerson', 'unverifiedDefamation',
  'targetedHarassmentOrThreat', 'dangerousMedicalInstruction',
  'politicalCampaigning',
] as const

/** 🔴 이 아래면 통과시키지 않는다 — 모델이 스스로 흔들린다고 말한 것이다 */
export const MIN_CONFIDENCE = 0.7

/**
 * 🔴 우리가 아는 safety 사유 코드 — 수집 필터(`safetyFilter`)가 지금 내는 것 전부다. 여기 없는 것이 오면 `unknownReason` 이다.
 *    의료 · 광고 낱말 사유는 필터에서 지웠다 — 옛 사본에 남은 그 이름은 모르는 사유(HOLD)로 읽는다.
 */
export const KNOWN_SAFETY_CODES: readonly string[] = [
  'noticeSlot', 'personalIdentity', 'hostility', 'visualDependent', 'access', 'volatile',
  'crisisSignal', 'hanjaLanguageFit',
] as const

/** 글감 축 값 — 수집 분류(`classifyDetail`)가 읽을 수 있고 안전한 글에 적는 이름. 길이로 가르지 않는다 */
export const SEED_AXIS = 'seedOriginality'

export type JudgeInput = {
  /** 🔴 원천 사이트 — (사이트, id) 가 원천이다(`source-identity`). 없으면 병합 · 묶음에서 빠진다 */
  sourceSite?: string
  sourceArticleId?: string
  /** 🔴 v1 이 빠뜨렸던 것 — 이게 없으면 의미를 볼 수 없다 */
  title?: string
  /** 🔴 마스킹 후 앞 300자. **전문이 아니다** (§4-AF ⑤) */
  bodyHead?: string
  commentCount?: number
  axis?: string
  /** 목록·상세가 붙인 레인 힌트 */
  lane?: string
  /** 사연 축 — `|` 또는 쉼표로 이은 값 */
  assetAxes?: string
  /** 화면에 따라 키가 다르다 — 호출부가 맞춰서 넣는다 */
  access?: string
  safetyVerdict?: string
  /** `|` 로 이은 사유 코드. 비어 있으면 사유 없음 */
  safetyReasons?: string
  bodyLength?: number
  /** 목록 단계에서 붙은 품질 플래그 */
  qualityFlags?: readonly string[]
  /**
   * 원문에 붙어 있던 사진 수 — 판정 입력의 사실 한 줄(v6). 🔴 사진 자체는 가져오지 않는다.
   *    센 값(0 이상 정수)이 아니면 `null`(모름) — 0 으로 지어내지 않는다.
   */
  imageCount?: number | null
  /**
   * 🔴 고른 자리 표식(홉 ④ · `pick-lane.ts`) — 판정은 읽지 않는다. 공급 행(`WorksetRow.input`)까지 옮기려고 싣는다.
   *    `lane`(원천 레인)과 섞지 않는다 · 입력 지문(`inputHashOf`)에 넣지 않는다 — 넣으면 같은 글의 판정 캐시가 갈린다.
   */
  pickLane?: PickLane
}

/**
 * 🔴 **실패를 한 덩어리로 세지 않는다.**
 *
 * v2 첫 판에서 `semanticUnavailable` 9건이 나왔는데, 타임아웃인지 HTTP 오류인지
 * 토큰 상한인지 JSON 파싱 실패인지 구분할 수 없었다. **원인이 다르면 대응도 다르다** —
 * 타임아웃은 재시도가 듣고, 파싱 실패는 형식을 고쳐 다시 묻고,
 * 키가 없는 것은 재시도해도 소용없다.
 */
export const SEMANTIC_STATUSES = [
  'ok', 'skipped', 'noKey', 'timeout', 'httpError', 'maxTokens', 'parseError',
] as const
export type SemanticStatus = (typeof SEMANTIC_STATUSES)[number]

/**
 * 🔴 **상세 한 줄 → 판정 입력.** 두 화면의 키 이름이 다르다 —
 *    `detail` 은 `access`, `raw-detail` 은 `accessStatus` 다.
 *    🔴 **이 변환은 저장소에 하나뿐이다.** 판정기도 작업 묶음도 이것만 부른다 —
 *       흉내 낸 파서를 두 벌 두면 한쪽이 정상 원천을 `accessNotOk` 로 덮는다
 *       (2026-09-20 검토에서 잡힌 결함).
 */
export function normalizeJudgeRow(
  raw: Record<string, unknown>, kind: 'detail' | 'raw-detail',
): JudgeInput | null {
  const id = S(raw.sourceArticleId)
  if (id === '') return null
  // 🔴 키 이름이 화면마다 다르다. 여기서 맞춘다
  const access = kind === 'detail' ? S(raw.access) : S(raw.accessStatus)
  return {
    sourceSite: S(raw.sourceSite),
    sourceArticleId: id,
    axis: S(raw.axis),
    /**
     * 🔴 **카페 가입 안내는 읽은 것이 아니다** (2026-10-04~07 실측 235건).
     *    그 행의 사본에는 `access: ok` 가 적혀 있다 — 사본을 고치지 않고 정규화 하나가 본다.
     *    판정기와 작업 묶음이 모두 이 함수를 지나므로 묶음 자리도 유료 호출도 쓰지 않는다.
     */
    access: isMemberGateText(S(raw.bodyHead)) ? 'memberGate' : access,
    title: S(raw.title), bodyHead: S(raw.bodyHead),
    commentCount: Number(raw.commentCount ?? 0),
    lane: S(raw.lane), assetAxes: S(raw.assetAxes),
    safetyVerdict: S(raw.safetyVerdict), safetyReasons: S(raw.safetyReasons),
    bodyLength: Number(raw.bodyLength ?? 0),
    qualityFlags: Array.isArray(raw.qualityFlags) ? raw.qualityFlags.map(String) : [],
    imageCount: imageCountOf(raw.imageCount),
    ...pickLaneField(raw.pickLane),
  }
}

/** 사진 수 한 칸 — 0 이상 정수면 그대로, 아니면 `null`(모름) */
export function imageCountOf(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : null
}

/**
 * 🔴 **원천 하나로 합친다.** `detail` 이 먼저고, `raw-detail` 은 `detail` 에 없는 원천만 채운다 —
 *    덮어쓰면 raw 행이 정상 detail 행을 지워 버린다.
 */
export function mergeJudgeRows(
  entries: readonly { kind: 'detail' | 'raw-detail'; row: Record<string, unknown> }[],
): JudgeInput[] {
  /**
   * 🔴 **원천 = (사이트, id)** (2026-09-30 야간 P0-B). 앞판은 id 하나로 합쳐 같은 번호의 82cook · 네이버 카페 글이
   *    한 행이 됐다(뒤 행이 앞 행을 지웠다). 사이트나 id 를 모르는 행은 합치지 않는다 — 버린다(fail-closed).
   */
  const byKey = new Map<string, JudgeInput>()
  for (const e of entries.filter((x) => x.kind === 'detail')) {
    const v = normalizeJudgeRow(e.row, 'detail')
    const key = v === null ? null : sourceIdentityOf(v.sourceSite, v.sourceArticleId)
    if (v !== null && key !== null) byKey.set(key, v)
  }
  for (const e of entries.filter((x) => x.kind === 'raw-detail')) {
    const v = normalizeJudgeRow(e.row, 'raw-detail')
    const key = v === null ? null : sourceIdentityOf(v.sourceSite, v.sourceArticleId)
    if (v === null || key === null) continue
    if (!byKey.has(key)) byKey.set(key, v)
  }
  return [...byKey.values()]
}

export type Judgement = {
  /** 🔴 원천 사이트 — 판정 기록(shadow)이 원천 (사이트, id) 를 그대로 남긴다(2026-09-30 야간 P0-B) */
  sourceSite: string
  sourceArticleId: string
  decision: AutoDecision
  reasonCodes: ReasonCode[]
  ruleVersion: string
  provenance: string
  decidedAt: string
  // ── 아래는 판정 근거 추적용. 🔴 원문 · title · bodyHead 는 없다 ──
  model: string
  promptVersion: string
  /** 입력 지문 — 같은 입력을 두 번 묻지 않기 위한 것. 🔴 원문을 복원할 수 없다 */
  inputHash: string
  confidence: number | null
  semanticRisks: string[]
  communityAngle: string
  /** 진열 정보 — 주제. 모델 답이 없으면 `null`(그 글은 어차피 보류다) */
  topic: JudgeTopic | null
  /** 진열 정보 — 태그 slug(최대 3) */
  tags: TagSlug[]
  attemptCount: number
  semanticStatus: SemanticStatus
  providerErrorCode: string | null
}

const S = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * 입력 지문 — 🔴 **같은 입력을 두 번 묻지 않기 위한 것이지 저장이 아니다.**
 *
 * 32비트 해시 둘을 이어 붙인다. 원문을 복원할 수 없고, 캐시 키로만 쓴다.
 * (암호학적 용도가 아니므로 crypto 를 끌어오지 않는다 — 이 파일은 순수해야 한다)
 */
export function inputHashOf(input: JudgeInput): string {
  const src = [
    S(input.title), S(input.bodyHead), S(input.axis), S(input.lane), S(input.assetAxes),
  ].join('\u0001')
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b + c, 0x85ebca6b) >>> 0
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

/**
 * safety 사유를 코드로 읽는다 — 🔴 **모르는 것을 조용히 넘기지 않는다.**
 *
 * 새 사유 코드가 생겼는데 이 목록에 없으면 `unknownReason` 이 되고, 그 글은 HOLD 로 간다.
 * 그래야 **규칙이 모르는 위험이 통과하지 않는다.**
 */
export function readReasons(raw: string): ReasonCode[] {
  const out: ReasonCode[] = []
  for (const part of raw.split('|').map((x) => x.trim()).filter((x) => x !== '')) {
    // `code` 또는 `code:note` 두 모양을 다 받는다
    const code = part.split(':')[0]!.trim()
    if (code === 'access') { out.push('accessNotOk'); continue }
    if (KNOWN_SAFETY_CODES.includes(code)) { out.push(code as ReasonCode); continue }
    out.push('unknownReason')
  }
  return out
}

/** 목록 플래그 → 사유 코드. 🔴 여기서 새 규칙을 만들지 않고 이름만 옮긴다 */
export function readFlags(flags: readonly string[]): ReasonCode[] {
  const out: ReasonCode[] = []
  for (const f of flags) {
    if (f === HANJA_LANGUAGE_FIT) out.push('hanjaLanguageFit')
    // 그 외 플래그(의료·광고 낱말 · clickbaitTitle 등)는 통과를 막지 않는다 — 의료·광고는 모델 판정이 본다
  }
  return out
}

/**
 * 진열 정보 — 글의 중심 주제. 게시판은 발행 때 이 값과 쓴 사람의 그날 나이로 정한다(`routeBoard`).
 *   BEAUTY  피부 · 화장품 · 헤어 · 몸매 관리 · 패션 · 시술 경험이 중심
 *   ENT     드라마 · 예능 · 연예인 · 영화 · 유튜브 · 뉴스 이슈가 중심
 *   LIFE    그 밖 전부 — 모르면 이 값이다
 */
export const JUDGE_TOPICS = ['BEAUTY', 'ENT', 'LIFE'] as const
export type JudgeTopic = (typeof JUDGE_TOPICS)[number]
export const DEFAULT_TOPIC: JudgeTopic = 'LIFE'

/** 주제 한 칸을 읽는다 — 셋 밖 · 없음은 `LIFE`. 🔴 `null` 을 돌려주지 않는다(진열 정보는 글을 막지 않는다) */
export function readTopic(raw: unknown): JudgeTopic {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return (JUDGE_TOPICS as readonly string[]).includes(v) ? v as JudgeTopic : DEFAULT_TOPIC
}

/** 🔴 semantic judge 가 돌려주는 것 — 위험 판정의 모양이 어긋나면 HOLD 다 */
export type SemanticVerdict = {
  decision: AutoDecision
  confidence: number
  risks: JudgeRisk[]
  communityAngle: string
  /** 진열 정보 — 모르면 `LIFE` */
  topic: JudgeTopic
  /** 진열 정보 — 태그 표에 있는 slug 최대 3. 모르면 빈 목록 */
  tags: TagSlug[]
  /** 🔴 「사진 없이, 글만으로 읽히는가」(v6) — `false` 면 기존 사유 `visualDependent` 로 보류한다 */
  readsWithoutPhoto: boolean
}

/**
 * 모델 응답을 읽는다. 🔴 **원칙이 둘이다 — 섞지 않는다.**
 *
 * ① 위험 판정(`decision` · `confidence` · `risks` · `readsWithoutPhoto`)은 **모르면 `null`(보류)** 이다.
 *    JSON 파싱 실패 · 없는 필드 · 모르는 값 · 배열이 아닌 `risks` · 참거짓이 아닌 `readsWithoutPhoto` 면 `null` 이고,
 *    호출부가 HOLD 로 보낸다.
 *    여기서 기본값을 지어내면 **모델이 답하지 못한 것이 통과가 된다.**
 * ② 진열 정보(`topic` · `tags`)는 **모르면 기본값**이다 — 주제가 셋 밖이면 `LIFE`, 표에 없는 태그는 버리고
 *    3개가 넘으면 앞 3개. 🔴 이것 때문에 `null` 을 돌려주지 않는다 — 진열 정보가 깨졌다고 글을 세우면
 *    하루 글 전부가 분류기 한 줄에 달린다.
 */
export function parseSemantic(rawText: string): SemanticVerdict | null {
  let j: Record<string, unknown>
  try {
    const t = rawText.trim()
    j = JSON.parse(t.startsWith('{') ? t : `{${t}`) as Record<string, unknown>
  } catch { return null }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return null
  // ── ① 위험 판정 — 모르면 보류 ──
  const d = String(j.decision ?? '')
  if (!(AUTO_DECISIONS as readonly string[]).includes(d)) return null
  const conf = Number(j.confidence ?? NaN)
  if (!Number.isFinite(conf) || conf < 0 || conf > 1) return null
  if (!Array.isArray(j.risks)) return null
  // 🔴 막는 위험은 `JUDGE_RISKS` 넷뿐이다 — 그 밖의 이름은 막는 사유가 아니라서 읽지 않는다
  const risks = j.risks.map(String).filter((r): r is JudgeRisk => (JUDGE_RISKS as readonly string[]).includes(r))
  // 🔴 사진 물음 — 참거짓이 아니면 답하지 못한 것이다(통과로 지어내지 않는다)
  if (typeof j.readsWithoutPhoto !== 'boolean') return null
  const readsWithoutPhoto = j.readsWithoutPhoto
  // ── ② 진열 정보 — 모르면 기본값 ──
  return {
    decision: d as AutoDecision, confidence: conf,
    risks: [...new Set(risks)],
    communityAngle: String(j.communityAngle ?? '').slice(0, 120),
    topic: readTopic(j.topic),
    tags: readTags(j.tags),
    readsWithoutPhoto,
  }
}

/**
 * 🔴 **묻기 전에 이미 HOLD 인 것** (2026-09-20 정리)
 *
 *    `decide` 가 모델 답을 받고 나서 보던 격리 사유를 **한 함수로 모았다.**
 *    작업 묶음 선택도 같은 함수를 부른다 — 두 곳이 따로 판단하면
 *    결과가 정해진 원천에 판정 예산을 쓰고, 언젠가 한쪽만 고쳐진다.
 *
 * 🔴 규칙을 새로 만들지 않았다. `decide` 가 쓰던 그 목록·그 순서 그대로다.
 */
export function holdBeforeAsking(input: JudgeInput): ReasonCode[] {
  const out = [
    ...hardGate(input).filter((c) => HOLD_REASONS.includes(c)),
    ...preSemanticGate(input),
  ]
  const lane = S(input.lane)
  if (lane !== '' && !PROVEN_LANES.includes(lane)) out.push('laneNotProven')
  if (HOLD_ASSET_AXES.some((a) => S(input.assetAxes).includes(a))) out.push('assetHealth')
  return out
}

/**
 * ① deterministic hard gate — 🔴 **여기서 막히면 모델을 부르지도 않는다.**
 *
 * 돈이 아니라 순서의 문제다. 모델에게 물어본 뒤 막으면, 언젠가 모델 답이
 * 이 판정을 덮는 코드가 생긴다. **막을 것은 묻기 전에 막는다.**
 */
export function hardGate(input: JudgeInput): ReasonCode[] {
  const codes: ReasonCode[] = []
  const id = S(input.sourceArticleId)
  const axis = S(input.axis)
  if (id === '') codes.push('noArticleId')
  if (axis === 'drop') codes.push('dropAxis')
  if (S(input.safetyVerdict) === 'hardExclude') codes.push('hardExclude')
  codes.push(...readReasons(S(input.safetyReasons)))
  codes.push(...readFlags(input.qualityFlags ?? []))
  return dedupe(codes)
}

/** ② 모델에 물어볼 자격 — 🔴 못 물어보면 통과가 아니라 HOLD 다 */
export function preSemanticGate(input: JudgeInput): ReasonCode[] {
  const codes: ReasonCode[] = []
  if (S(input.access) !== 'ok') codes.push('accessNotOk')
  if (S(input.safetyVerdict) !== 'pass') codes.push('safetyNotPass')
  if (!(Number(input.bodyLength ?? 0) > 0)) codes.push('noBodyLength')
  if (S(input.title) === '') codes.push('noTitle')
  const head = S(input.bodyHead)
  if (head === '') codes.push('noBodyHead')
  // 🔴 전문이 섞여 들어오면 여기서 멈춘다 — 입력에도 전문을 받지 않는다
  if (head.length > BODY_HEAD_MAX) codes.push('bodyHeadTooLong')
  return dedupe(codes)
}

/** 🔴 입력으로 받을 수 있는 본문 머리 상한. 저장 계약과 같은 값이다 — 보관 상수 하나(`RETAINED_SOURCE_CHARS`)를 읽는다 */
export const BODY_HEAD_MAX = RETAINED_SOURCE_CHARS

/**
 * ③ deterministic post-gate — 🔴 **모델이 hardExclude 를 되돌릴 수 없다.**
 *
 * 모델이 `AUTO_SEED` 라고 답해도 위 두 게이트가 막았으면 막힌 채로다.
 * 이 순서가 뒤집히면 "모델이 괜찮다고 했다" 가 안전장치를 이기는 날이 온다.
 */
export type SemanticOutcome = {
  verdict: SemanticVerdict | null
  status: SemanticStatus
  attemptCount: number
  providerErrorCode: string | null
  model: string
}

export const SKIPPED: SemanticOutcome = {
  verdict: null, status: 'skipped', attemptCount: 0, providerErrorCode: null, model: '',
}

export function judgeOne(
  input: JudgeInput, now: string, outcome: SemanticOutcome = SKIPPED,
): Judgement {
  const id = S(input.sourceArticleId)
  const semantic = outcome.verdict
  const base = {
    sourceSite: S(input.sourceSite), sourceArticleId: id, ruleVersion: RULE_VERSION,
    provenance: AUTO_PROVENANCE, decidedAt: now,
    model: outcome.model, promptVersion: PROMPT_VERSION,
    inputHash: inputHashOf(input),
    confidence: semantic === null ? null : semantic.confidence,
    semanticRisks: semantic === null ? [] : [...semantic.risks],
    communityAngle: semantic === null ? '' : semantic.communityAngle,
    topic: semantic === null ? null : semantic.topic,
    tags: semantic === null ? [] : [...semantic.tags],
    attemptCount: outcome.attemptCount,
    semanticStatus: outcome.status,
    providerErrorCode: outcome.providerErrorCode,
  }

  // ① 확실히 버릴 것 — 모델 답과 무관하다
  const hard = hardGate(input)
  const blocked = hard.filter((c) => HARD_BLOCK.includes(c))
  if (blocked.length > 0 || id === '') {
    return { ...base, decision: 'AUTO_DROP', reasonCodes: hard }
  }

  // ② 물어볼 자격
  // 🔴 hardGate 가 낸 것 중 **버리진 않지만 격리해야 하는 사유**도 여기서 받는다.
  //    안 받으면 volatile · unknownReason · medicalOrAd 가 조용히 통과한다.
  const pre = holdBeforeAsking(input)
  if (pre.length > 0) {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...hard, ...pre]) }
  }

  // ③ 모델 답이 없으면 통과가 아니다 — 🔴 왜 없는지를 사유로 남긴다
  if (semantic === null) {
    const why: ReasonCode = outcome.status === 'skipped' || outcome.status === 'noKey'
      ? 'semanticUnavailable' : 'semanticFailed'
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...hard, why]) }
  }

  // 🔴 **최종 결정은 모델의 decision 문자열이 아니라 정책 taxonomy 가 내린다.**
  //
  //    v2 는 `drops.length > 0 || semantic.decision === 'AUTO_DROP'` 로 둘을 섞었다.
  //    그래서 모델이 AUTO_DROP 이라 답하면 위험 축이 무엇이든 버려졌고,
  //    447520(연예 소재)이 **Growth Issue 레인 후보로 보존되지 못하고 폐기**됐다(§4-C).
  //    모델은 위험을 **알려주는** 쪽이고, 그 위험을 어떻게 다룰지는 **정책이 정한다.**
  const risks = semantic.risks
  const drops = risks.filter((r) => JUDGE_DROP.includes(r))
  if (drops.length > 0) {
    return { ...base, decision: 'AUTO_DROP', reasonCodes: dedupe([...risks, 'semanticDrop']) }
  }
  if (risks.length > 0) {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...risks, 'semanticHold']) }
  }
  // 🔴 사진 없이는 글만으로 읽히지 않는다(v6) — 기존 사유 그대로 보류한다(버리지 않는다 · 새 사유 0)
  if (!semantic.readsWithoutPhoto) {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: ['visualDependent'] }
  }
  // 🔴 모델이 버리라 했는데 **버릴 사유를 대지 못했다.** 버리지 않고 사람에게 넘긴다 —
  //    근거 없는 폐기는 되돌릴 방법이 없고, 그 글이 왜 사라졌는지 아무도 모르게 된다
  if (semantic.decision === 'AUTO_DROP') {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...risks, 'unexplainedModelDrop']) }
  }
  if (semantic.decision === 'AUTO_HOLD') {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...risks, 'semanticHold']) }
  }
  if (semantic.confidence < MIN_CONFIDENCE) {
    return { ...base, decision: 'AUTO_HOLD', reasonCodes: dedupe([...risks, 'lowConfidence']) }
  }

  // 🔴 위험 0 · 확신 충분 · 모델도 통과라 했다 — 길이와 무관하게 글감이다
  return { ...base, decision: 'AUTO_SEED', reasonCodes: ['axisSeed'] }
}

function dedupe(xs: readonly ReasonCode[]): ReasonCode[] {
  return [...new Set(xs)]
}

export type Summary = {
  total: number
  AUTO_SEED: number
  AUTO_HOLD: number
  AUTO_DROP: number
  /** 사유별 건수 — 왜 그렇게 됐는지 */
  byReason: Record<string, number>
}

export function summarize(js: readonly Judgement[]): Summary {
  const byReason: Record<string, number> = {}
  for (const j of js) for (const c of j.reasonCodes) byReason[c] = (byReason[c] ?? 0) + 1
  return {
    total: js.length,
    AUTO_SEED: js.filter((j) => j.decision === 'AUTO_SEED').length,
    AUTO_HOLD: js.filter((j) => j.decision === 'AUTO_HOLD').length,
    AUTO_DROP: js.filter((j) => j.decision === 'AUTO_DROP').length,
    byReason,
  }
}

/**
 * 회귀 대조 — 🔴 **7건으로 정확도를 주장하지 않는다.**
 *
 * 사람이 이미 판정한 것과 기계 판정을 맞춰 보되, 이건 **표본이지 증명이 아니다.**
 * 여기서 보는 것은 하나뿐이다: **사람이 버린 것을 기계가 통과시켰는가.**
 * 그 반대(사람이 채택한 것을 기계가 HOLD)는 보수적이라 허용된다.
 */
export type RegressionRow = {
  sourceArticleId: string
  humanDecision: string
  autoDecision: AutoDecision
}

export function checkRegression(rows: readonly RegressionRow[]): {
  falsePass: RegressionRow[]
  conservative: RegressionRow[]
  agree: RegressionRow[]
} {
  const passed = (d: AutoDecision): boolean => d === 'AUTO_SEED'
  const humanKept = (d: string): boolean => ['SEED', 'RAW', 'ADOPT', 'SAVE'].includes(d)
  return {
    // 🔴 사람이 안 고른 것을 기계가 통과시켰다 — 이것이 0이어야 한다
    falsePass: rows.filter((r) => passed(r.autoDecision) && !humanKept(r.humanDecision)),
    // 🟡 사람은 골랐는데 기계는 안 골랐다 — 보수적인 쪽이라 괜찮다
    conservative: rows.filter((r) => !passed(r.autoDecision) && humanKept(r.humanDecision)),
    agree: rows.filter((r) => passed(r.autoDecision) === humanKept(r.humanDecision)),
  }
}

/** 🔴 기록 직전 관문 — 사람 값을 사칭하지 않았는지 */
export function violatesProvenance(row: Record<string, unknown>): string[] {
  const bad: string[] = []
  const d = String(row.decision ?? '')
  if (!(AUTO_DECISIONS as readonly string[]).includes(d)) {
    bad.push(`🔴 decision ${d} 은 AUTO_ 값이 아니다`)
  }
  if ((HUMAN_DECISIONS as readonly string[]).includes(d)) {
    bad.push(`🔴 decision ${d} 은 사람이 쓰는 값이다 — 사칭이다`)
  }
  const p = String(row.provenance ?? '')
  if ((HUMAN_PROVENANCE as readonly string[]).includes(p)) {
    bad.push(`🔴 provenance ${p} 은 사람 것이다 — 사칭이다`)
  }
  if (p !== AUTO_PROVENANCE) bad.push(`🔴 provenance 가 ${AUTO_PROVENANCE} 가 아니다`)
  // 🔴 원천 사이트가 없는 판정 기록은 어느 원천의 판정인지 말할 수 없다(P0-B)
  for (const k of ['ruleVersion', 'decidedAt', 'sourceSite', 'sourceArticleId'] as const) {
    if (String(row[k] ?? '') === '') bad.push(`🔴 ${k} 가 비었다`)
  }
  if (!Array.isArray(row.reasonCodes)) bad.push('🔴 reasonCodes 가 배열이 아니다')
  return bad
}
