/**
 * Content Core v2 파이프라인 정본 — 🔴 **한 곳에서만 정한다**
 *
 * 🔴 **왜 `src/lib` 인가.** 봉투 profile(`micro-seed-supply-autofill`)과 발행 profile
 *    (`original-post-auto-publish`)이 이 값을 읽어야 하는데, 그쪽은 `src/lib` 다.
 *    `scripts/` 를 import 할 수 없으므로 정본이 여기 있어야 한다.
 *    러너·프롬프트 쪽(`scripts/lib/content-core-*.mts`)은 여기서 가져다 쓴다.
 *
 * 🔴 **모델이 단계마다 다르다.** 한 칸에 하나만 적으면 거짓이 된다 —
 *    2026-09-20 전환 전 봉투는 `model: 'claude-haiku-4.5'` 한 칸이었고,
 *    그대로 두면 Gemini 가 쓴 글을 Haiku 가 썼다고 기록하게 된다.
 */

/**
 * 🔴 파이프라인 판 — 경로 자체가 바뀌면 올린다.
 *    v2.2 (2026-10-13) — 세 단계가 함께 읽는 원문 근거 묶음이 `evidence-v2` 다(이어 붙은 두 번째 벌을 걷어낸다).
 *    입력이 바뀌었으므로 옛 판독·초안·검수 artifact 와 캐시를 새 계약으로 재사용하지 않는다.
 *    v2.3 (2026-10-14) — 짧은 구조 판독인 speakerPlan 만 Gemini thinking 을 `low` 로 고정한다.
 *    기본 dynamic thinking 이 1,200-token 상한을 소진해 JSON 이 잘린 운영 손실을 줄인다.
 *    v2.4 (2026-11-22 · quality-v31) — 세 단계가 읽는 본문이 수집 때 잘린 끝을 걷은 본문이다(`closedCutBody`).
 *    입력이 바뀌었으므로 옛 판독·초안·검수 artifact 와 캐시를 새 계약으로 재사용하지 않는다.
 *    v2.5 (2026-11-22 · quality-v32) — draftGen 도 thinking 을 `low` 로 고정한다. 11-21 운영 42건에서 출력 토큰의 약 84% 가
 *    생각이었고 12건이 2,000 상한을 생각으로 다 써 잘렸다(초안 지출의 35%).
 *    v2.6 (2026-11-22 · quality-v33) — 질문 없는 하소연 보류(`thinVentDraft`)를 지웠다. 그 사유로 끝난 옛 HOLD 를
 *    지금 계약의 결론으로 재사용하지 않는다.
 *    v2.7 (2026-12-06 · quality-v35 보정) — 두 벌 걷기(`collapseRepeatedBody`)가 「상한에서 잘렸다」를 원래 길이로 본다.
 *    전문의 끝 줄이 첫 줄을 되풀이해도 끝을 걷지 않는다(421 → 379 이던 것). 입력이 바뀌었으므로 옛 artifact 와 캐시를 재사용하지 않는다.
 *    v2.8 (2026-12-06 · quality-v36) — 근거 묶음이 사진 물음(`needsImage`)을 묻지 않고(evidence-v4) · 지킬 말이 띄어 쓴 이름을 받고 ·
 *    1인칭이 아닌 자리의 화자가 처지 선호로 정해진다(speaker-plan-v9). 옛 artifact 와 캐시를 재사용하지 않는다.
 */
export const CONTENT_CORE_PIPELINE_VERSION = 'content-core-v2.8'

/**
 * 🔴 **p5 (2026-09-23)** — 계획 요청의 출력 계약이 바뀌었다.
 *    · 화자 상대 사실마다 `materiality` 를 **반드시** 적어야 한다 (누락은 모양 오류)
 *    · `loadBearing` 이면 조건을 만족하는 후보를 고르거나 자리를 바꿔야 한다
 *    · 요청 입력에 `지난실패`·`금지` 칸이 생겼다
 *    🔴 올리지 않으면 **옛 응답으로 만든 artifact 와 캐시가 새 계약으로 재사용된다.**
 */
/**
 * 🔴 **p6 (2026-10-12 Batch B · canon §4.1)** — 판독이 **Persona 를 보지 않는다.** 후보 줄·`personaCode` 출력 칸을
 *    없애고 자격 값 어휘만 싣는다. Persona 는 코드가 유료 초안 전에 정한다(`decidePersona`).
 *    🔴 올리지 않으면 Persona 를 고르던 옛 판독 artifact·캐시가 새 계약으로 재사용된다.
 */
/**
 * 🔴 **p7 (quality-v29)** — 가입인사 · 자기소개 양식 글을 `hold` 로 멈추지 않는다. 인사 글로 옮길 수 있는 글이다.
 */
/**
 * 🔴 **p8 (quality-v34)** — 첫 줄의 커뮤니티 대상을 "30대부터 50대까지 여성들이 모인 커뮤니티" 로 바꿨다(타겟 35+ 피벗).
 */
/**
 * 🔴 **p9 (quality-v36)** — 가입인사 변환 줄을 지웠다(hold 줄은 그대로) · OBSERVATION 자리를 지웠다 ·
 *    1인칭이 아닌 자리도 쓸 법한 사람의 처지를 `speakerWarrants` 에 적는다(입력 사실 한 줄 · 코드가 선호로 쓴다).
 */
export const SPEAKER_PLAN_PROMPT_VERSION = 'speaker-plan-p9'
/**
 * 🔴 **v2-draft-p8 (2026-10-01 · quality-v5)** — 생활 계약 줄의 말버릇 금지가 `persona-no-go` 열쇠 + 전원 공통 금지로 바뀌었다
 *    (개인 목록이 비어도 공통 금지 · 정리된 문서 모양 금지를 싣는다). 옛 프롬프트 artifact 를 재사용하지 않는다.
 */
/**
 * 🔴 **v2-draft-p9 (2026-10-01 · quality-v6)** — 겪었다고 말하지 않는 자리에 "원문 글쓴이의 만남·대화·들음도 경험이다" 를 적었다
 *    (운영 감사 결함 yes · P04 `어제 60대 분과 이야기를 나누다 들었는데요`). 옛 프롬프트 artifact 를 재사용하지 않는다.
 */
/**
 * 🔴 **v2-draft-p10 (같은 날 · quality-v6 보정)** — 만남·들음 줄을 겪지 않는 자리 칸에서 "새로 쓰는 것"(모든 자리)으로 옮기고
 *    "그 사람을 주어로 전한다" 를 적었다. 운영 v6 행 0 — 판 이름은 그대로 두고 digest 를 `--revise` 로 기록한다.
 */
/**
 * 🔴 **v2-draft-p11 (2026-10-13 · quality-v8 의미 손실 감사)** — 생성 요청이 원문에서 살릴 것을 **구조로** 받는다
 *    (`보존`: 그대로쓸말 · 원문의물음 · 원문범위)와, 전하는 말에 보고·읽고·들은 경로를 지어 붙이지 않는다.
 *    (같은 날 보정) 의미 검수 프롬프트는 `v2-review-p8` — 가족 사실 줄만 더했다.
 */
/**
 * 🔴 **v2-draft-p12 (2026-10-15 · quality-v10)** — p11 자연 회차에서 생성된 초안의 원문 복제 차단이
 *    3/33(9.1%) → 8/18(44.4%)로 뛰었다. `보존`은 뜻을 살리는 계약이지 문장을 옮기는 허가가 아니다.
 *    그대로 쓸 원자적 사실만 남기고, 원문의 물음·주변 문장은 초안의 문장으로 다시 쓰도록 요청한다.
 *    복제 게이트·임계값·의미 검수는 그대로다.
 */
/**
 * 🔴 **v2-draft-p14 (2026-10-23 · quality-v20)** — bounded creativity는 유지하고, 원문에 없는
 * 시간대·상대 시점과 원문 화자를 새 전달자로 바꾸는 전언 경로만 명시적으로 금지한다.
 */
/**
 * 🔴 **v2-draft-p15 (quality-v28)** — 상반된 두 지시를 하나로. "새 전달자로 바꾸지 않는다" 와 "어떤 분이 … 그러셨대요 로 전한다" 가
 * 함께 있어, 1인칭이 아닌 자리의 초안이 전달자를 세웠다가 검수(②-4)에 막혔다. 전달자를 세우는 길을 없애고,
 * 자기 경험으로 쓸 수 없으면 그 주제에 대한 자기 질문·생각으로 쓰게 한다. 원문에 이미 나오는 사람만 그 사람을 주어로 둔다.
 */
/**
 * 🔴 **v2-draft-p16 (quality-v29)** — 제목에 원문 제목의 검색어를 남기고(요청의 [보존].제목낱말), 원문에 있는 시간·상황 표현을 살린다.
 * "언제 발행될지 이 글이 모른다" 는 전제를 지웠다 — 글은 쓰인 시간대에 나간다. 원문에 없는 시간대를 지어 붙이지 않는 것은 그대로다.
 */
/**
 * 🔴 **v2-draft-p17 (quality-v30)** — 낱말은 새로, 꼴은 원문 그대로. "새로 · 감상 · 질문 · 요약하지 않기" 와 Persona 말투 절을 지우고,
 * 코드가 잰 원문의 꼴(`sourceFormOf` — 글자 수 · 줄 수 · 줄 끝 · 맺음)과 원문 제목 글자 수를 요청에 싣는다. 원문 복제 기준은 그대로다.
 */
/**
 * 🔴 **v2-draft-p18 (quality-v34)** — 커뮤니티 대상 한 줄(30대부터 50대까지) · 병원 · 의원 · 의사 이름은 일반 표현으로 한 문장 ·
 * 줄 수를 원문에 맞추라던 지시를 "원문의 줄바꿈을 따라 하지 말고 한 문단 1~3문장(문단 사이만 빈 줄)" 한 줄로 바꿨다.
 * 막는 검사는 더하지 않았다.
 *
 * 🔴 **v2-draft-p19 (quality-v34 · 배포 전 같은 판 고침)** — 병원 문장의 예시가 '강남 쪽 피부과'였다. 지역 · 진료과가 박힌 예시를
 * 모델이 그대로 옮기면 원문에 없는 더 구체적인 사실이 된다(실질 변경 계약 · Fable 12-04). 예시를 '다니던 병원'으로 바꾸고
 * "원문에 나온 만큼만" 을 붙였다. 다른 문장은 p18 그대로다. 막는 검사는 더하지 않았다.
 *
 * 🔴 **v2-draft-p20 (quality-v35)** — 제목 길이 줄을 바꿨다(더하지 않았다): 제목이 무슨 이야기인지 드러내면 지금처럼(0.7~1.3배) ·
 * 드러내지 못하면 본문의 구체 이름(사람 · 프로그램 · 상품 · 제도 · 지명)이나 물음 하나를 넣고 30자까지. 같은 판에서 작업 묶음이
 * 전문을 싣는다(보관 300 · 작업은 전문) — 「일부/전체」 문구는 그대로이고 묶음의 `truncated` 를 따른다. 막는 검사는 더하지 않았다.
 */
/**
 * 🔴 **v2-draft-p21 (quality-v36)** — 「낱말은 새로」와 끝의 자기점검(어절 · 글자 견주기)을 한 줄로 합쳤다:
 * 「원문을 보며 줄마다 고치지 말고 처음 이야기하듯 다시 말한다 · 이름 · 숫자 · 검색될 낱말은 원문 글자 그대로」.
 * 줄마다 끝 모양(`줄끝모양`) 대신 글 전체 비율 · 비1인칭 「일반적인 말까지만」 지움. 복제 게이트(6어절 · 25자 · 0.35)는 그대로다.
 * 🔴 p12 의 9% → 44% 가 다시 날 수 있다 — 배포 전 재생성 20편으로 `copiedFromSource` 비율을 잰다(REDESIGN-1206 §3-E 위험 가).
 */
export const V2_DRAFT_PROMPT_VERSION = 'v2-draft-p21'
/**
 * 🔴 **v2-review-p8 (2026-10-13 · quality-v8 보정)** — 생활사 모순에 구체적 가족 사실(자녀 수 · 자기 자녀 성별 · 나이대) 줄을 더했다
 *    (`REVIEW_FAMILY_SPECIFICS_LINES`). 다른 축 기준은 그대로다.
 */
/**
 * 🔴 **v2-review-p10 (2026-10-23 · quality-v20)** — 안전한 창작은 빈 배열로 통과시키고,
 * 핵심 뜻·결론 손실과 고위험 허구만 차단 finding 배열에 남긴다.
 */
/**
 * 🔴 **v2-review-p11 (2026-10-26 · quality-v23)** — 안전한 창작은 빈 배열로 통과시키고,
 * 핵심 뜻·결론 손실과 고위험 허구만 차단 finding에 남긴다. 발행 뒤 의미 감사와 같은 실질 변경 계약
 * (`material-contract.ts` · 약한 일반화 · 시간 바꿔쓰기 · 커뮤니티식 1인칭 다시 말하기 · 사소한 생략)을 그대로 싣는다.
 */
/**
 * 🔴 **v2-review-p12 (quality-v28)** — 항목마다 등급(`block` 막음 / `note` 참고)을 답하게 한다. 막음만 HOLD 다.
 * 코드가 원문 화자의 사실을 Persona 값으로 바꿔 쓰게 한 자리는 검수 지시에 싣는다 — 그 값은 지어낸 사실도 모순도 아니다.
 */
/**
 * 🔴 **v2-review-p13 (quality-v28)** — p12 실측(53건)에서 흔들린 네 곳을 좁힌다: 코드가 넣은 나이는 어느 칸에도 적지 않는다 ·
 * 피로의 일상 표현은 참고, 병명·진단·약·시술은 막음 · 새 전달자는 자리와 무관하게 막음 · 생활사 모순은 카드가 명시한 값과 양립할 수 없을 때만.
 */
/**
 * 🔴 **v2-review-p14 (quality-v30)** — Persona 말투 어긋남 축(`voiceMismatch`)과 그 말투 기준 줄을 지웠다. 다른 축 기준은 그대로다.
 */
/**
 * 🔴 **v2-review-p15 (quality-v34)** — 첫 줄의 커뮤니티 대상만 "30대부터 50대까지" 로 바꿨다. 검수 축 · 기준은 그대로다.
 */
/**
 * 🔴 **v2-review-p16 (quality-v36)** — 실질 변경 계약 v3(이름 · 숫자 예외 · 사진 구절 지움)를 싣는다. 검수 축은 그대로다.
 */
export const V2_REVIEW_PROMPT_VERSION = 'v2-review-p16'

export const CONTENT_CORE_STAGES = ['speakerPlan', 'draftGen', 'semanticReview'] as const
export type ContentCoreStage = (typeof CONTENT_CORE_STAGES)[number]

/**
 * 🔴 **단계마다 어느 모델을 쓰는가.** 부르는 쪽이 임의로 고르지 않게 한 곳에 둔다.
 *    검수를 생성과 같은 모델에 맡기면 자기 글을 자기가 채점한다.
 *    🔴 값이 provider 가 아는 이름인지는 `scripts/lib/content-core-run.mts` 가
 *       `ProviderModel` 타입으로 강제한다 — 여기서 `as` 로 우기지 않는다.
 */
export const STAGE_MODEL = Object.freeze({
  speakerPlan: 'gemini-3.7-flash',
  draftGen: 'gemini-3.7-flash',
  semanticReview: 'claude-haiku-4.5',
} as const) satisfies Readonly<Record<ContentCoreStage, string>>

/** Gemini 단계의 reasoning 깊이. null 은 provider 기본값을 그대로 쓴다. */
export const STAGE_THINKING_LEVEL = Object.freeze({
  speakerPlan: 'low',
  draftGen: 'low',
  semanticReview: null,
} as const) satisfies Readonly<Record<ContentCoreStage, 'low' | null>>

export const STAGE_THINKING_LABEL =
  CONTENT_CORE_STAGES.map((s) => `${s}=${STAGE_THINKING_LEVEL[s] ?? 'default'}`).join(',')

/**
 * 🔴 **단계마다 받아 올 수 있는 출력 토큰 상한** (2026-09-20 실측 보정).
 *
 *    앞판은 세 단계가 `DRAFT_MAX_TOKENS = 1200` **하나를 같이 썼다.** 그런데
 *    Gemini 는 thinking 과 본문을 **같은 한도**로 센다. SHADOW5 449787 에서
 *    thinking 이 1,027 을 먹고 1,196 에서 잘려 **초안이 통째로 사라졌다** —
 *    돈은 썼는데 글이 없다.
 *
 * 🔴 **단계마다 필요한 양이 다르다.** 계획과 검수는 짧은 JSON 하나면 되고,
 *    초안만 본문을 담아야 한다. 그래서 초안에만 자리를 더 준다.
 *    🔴 전체를 4000 으로 올리지 않는다 — 안 쓰는 자리는 예약액만 키운다.
 * 🔴 이 값은 **장부 예약과 provider 요청에 그대로 들어간다.** 화면용 숫자가 아니다.
 */
export const STAGE_MAX_OUTPUT_TOKENS = Object.freeze({
  speakerPlan: 1200,
  draftGen: 2000,
  semanticReview: 1200,
} as const) satisfies Readonly<Record<ContentCoreStage, number>>

/**
 * 🔴 **생성 캐시 key 에 실리는 한 줄.** 단계 상한이 바뀌면 옛 항목은 저절로 miss 된다 —
 *    1200 으로 잘린 결과를 2000 짜리 계약이 재사용하면 안 된다.
 */
export const STAGE_MAX_OUTPUT_LABEL =
  CONTENT_CORE_STAGES.map((s) => `${s}=${STAGE_MAX_OUTPUT_TOKENS[s]}`).join(',')

/** 🔴 봉투 한 칸에 담는 프롬프트 판 — 셋을 합쳐 하나로 적는다 */
export const CONTENT_CORE_PROMPT_VERSION =
  `${SPEAKER_PLAN_PROMPT_VERSION}|${V2_DRAFT_PROMPT_VERSION}|${V2_REVIEW_PROMPT_VERSION}`

/**
 * 🔴 **사람이 읽는 한 줄.** 큐·발행이 "무엇이 이 글을 썼나" 를 적을 때 쓴다.
 *    한 모델 이름을 쓰지 않는다 — 그건 거짓이다.
 */
export const CONTENT_CORE_MODEL_LABEL =
  `${CONTENT_CORE_PIPELINE_VERSION}:`
  + CONTENT_CORE_STAGES.map((s) => `${s}=${STAGE_MODEL[s]}`).join(',')

/**
 * 🔴 **이 글이 어떤 계약으로 만들어졌는가** (2026-09-20)
 *
 *    `artifactVersion` 하나로는 판단할 수 없다 — 그건 **스키마 판**이고,
 *    같은 스키마에서 프롬프트·모델·말투 자산이 바뀔 수 있다. 그러면 지난 HOLD 를
 *    지금 계약의 결론으로 쓰게 된다.
 *
 * 🔴 **생성 결과를 바꾸는 값은 전부 여기 있다.** 캐시 key 와 artifact 계약이
 *    따로 조립되던 것을 하나로 합쳤다 — 출력 상한·검수판·화자 계획판·계획 프롬프트가
 *    캐시에만 있어서, 그것들이 바뀌면 캐시는 miss 되는데 지난 HOLD 는 여전히
 *    "지금 계약의 결론" 으로 남았다 (2026-09-20 실측).
 *
 * 🔴 **원문을 담지 않는다.** 입력은 해시 하나로만 적는다.
 */
export type GenerationContract = {
  /** 🔴 원문 지문 — 판정기 정본 해시와 같은 값이다. 원문을 복원할 수 없다 */
  sourceInputHash: string
  pipelineVersion: string
  /** 세 프롬프트 판을 합친 한 줄 */
  promptVersion: string
  /** 화자 계획 **구조** 판 — 프롬프트 판과 다르다 */
  speakerPlanVersion: string
  /** 검수 규칙 판 */
  reviewVersion: string
  /** 🔴 계획 지시문 원문의 지문 — 판 번호를 안 올리고 문구만 바꿔도 결과가 바뀐다 */
  planPromptDigest: string
  stageModels: Readonly<Record<ContentCoreStage, string>>
  /** 🔴 단계별 출력 상한 — 1200 으로 잘린 결과를 2000 짜리 계약이 쓰면 안 된다 */
  stageMaxOutputLabel: string
  /** 말투 자산 판 — 댓글 정본 묶음의 지문 */
  voiceAssetDigest: string
  /**
   * 🔴 **실제로 쓸 수 있었던 Persona 후보 풀의 지문.**
   *    카드 문서 원문이 아니다 — 오타 한 자 고쳤다고 전량 다시 만들 이유가 없다.
   *    코드·말투 토큰·말투 묶음 지문처럼 **결과를 바꾸는 값**만 들어간다.
   */
  personaPoolDigest: string
}

/** 🔴 원천과 무관한 칸들 — 회차마다 한 번만 만든다 */
export type ContractBase = Omit<GenerationContract, 'sourceInputHash'>

/** 🔴 계약의 칸 순서 정본 — 여기 없는 칸은 identity 에 들어가지 않는다 */
const CONTRACT_FIELDS = [
  'sourceInputHash', 'pipelineVersion', 'promptVersion', 'speakerPlanVersion',
  'reviewVersion', 'planPromptDigest', 'stageMaxOutputLabel',
  'voiceAssetDigest', 'personaPoolDigest',
] as const satisfies readonly (keyof GenerationContract)[]

/**
 * 🔴 **계약을 한 줄로.** 생성 캐시 key 와 "지난 결과가 지금 계약인가" 판단이
 *    **이 함수 하나**를 쓴다. 두 곳에서 문자열을 따로 이으면 한쪽이 반드시 낡는다.
 */
export function generationIdentity(c: GenerationContract): string {
  return [
    ...CONTRACT_FIELDS.map((k) => `${k}=${c[k]}`),
    CONTENT_CORE_STAGES.map((st) => `${st}=${c.stageModels[st]}`).join(','),
  ].join('|')
}

/**
 * 🔴 **파일에서 읽은 값을 계약으로.** 한 칸이라도 없거나 모양이 다르면 `null` 이다 —
 *    빈 값을 채워 넣으면 모르는 것이 "같다" 로 통과한다.
 */
export function readGenerationContract(v: unknown): GenerationContract | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of CONTRACT_FIELDS) {
    if (typeof o[k] !== 'string' || o[k] === '') return null
    out[k] = o[k]
  }
  const models = o.stageModels
  if (typeof models !== 'object' || models === null) return null
  const m = models as Record<string, unknown>
  const stageModels: Record<string, string> = {}
  for (const st of CONTENT_CORE_STAGES) {
    if (typeof m[st] !== 'string' || m[st] === '') return null
    stageModels[st] = m[st] as string
  }
  return { ...out, stageModels } as unknown as GenerationContract
}

/** 🔴 두 계약이 같은가 — 한 칸이라도 다르면 다른 계약이다 */
export function sameGenerationContract(
  a: GenerationContract | null | undefined, b: GenerationContract,
): boolean {
  if (a === null || a === undefined) return false
  const norm = readGenerationContract(a)
  if (norm === null) return false
  return generationIdentity(norm) === generationIdentity(b)
}

/**
 * 🔴 봉투에 실린 `stageModels` 가 정본과 **한 칸도 빠짐없이** 같은가.
 *    빠진 칸을 통과시키면 "어느 모델이 썼는지 모르는 글" 이 큐에 올라간다.
 */
export function stageModelsMismatch(v: unknown): string[] {
  if (typeof v !== 'object' || v === null) return ['stageModels 가 없다']
  const got = v as Record<string, unknown>
  const bad: string[] = []
  for (const s of CONTENT_CORE_STAGES) {
    if (got[s] !== STAGE_MODEL[s]) {
      bad.push(`stageModels.${s}=${String(got[s] ?? '(없음)')} ≠ ${STAGE_MODEL[s]}`)
    }
  }
  for (const k of Object.keys(got)) {
    if (!(CONTENT_CORE_STAGES as readonly string[]).includes(k)) bad.push(`모르는 단계 ${k}`)
  }
  return bad
}
