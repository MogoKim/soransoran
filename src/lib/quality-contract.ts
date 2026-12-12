/**
 * 🔴 **품질 계약 — 기계 후보가 어떤 생성·검수·게이트 계약으로 만들어졌는가** (2026-09-27)
 *
 * 왜 있나 — 2026-09-26 초안 게이트 3종(d750b72)은 판 값을 하나도 올리지 않았다.
 * 그래서 DB 에 저장된 어떤 칸으로도 "수정 전 세대" 와 "수정 후 세대" 를 가를 수 없었고,
 * 옛 세대의 실패(중대 결함)가 새 세대의 자동 READY 판정을 영원히 닫았다.
 *
 * 🔴 **값은 코드 상수에서만 온다.** env · 호출자 · 후보 파일 · 요청 본문이 이 값을 정하지 못한다.
 *    · 적재기(`buildQueuePayload`)가 `gateResults.qualityContract` 에 **이 파일의 값**을 적는다
 *    · 후보 파일의 digest 는 저장원이 아니라 **대조 대상**이다 — 다르면 적재하지 않는다(SkipCode CONTRACT)
 *    · 판정(증거 cohort · 도장 · 발행 재검증)은 **그 시점의 이 상수**와 다시 견준다
 * 🔴 **말투 자산·Persona 풀 지문은 넣지 않는다.** Persona 를 고칠 때마다 cohort 가 새로 시작하면
 *    30건 표본이 영영 차지 않는다. 결과를 바꾸는 **규칙**만 넣는다.
 * 🔴 **값을 모듈 로드 때 계산하지 않는다.** 이 파일은 `micro-seed-supply-autofill` ↔ `auto-ready-v2`
 *    순환 안에 있다. 부를 때 계산하고 한 번만 기억한다.
 * 🔴 판을 올리는 규율 — 게이트·검수 소스가 바뀌면 `QUALITY_CONTRACT_VERSION` 을 올리거나,
 *    행동 불변을 `quality-contract.fingerprint.json` 의 확인으로 갱신해야 CI 가 통과한다.
 *
 * 🔴 **마스터 확정 (2026-09-27)** — 기준 30건 · 무수정 27건 이상 · 유효 중대 결함 0 은 낮추지 않는다.
 *    Q1 legacy(표식 없음) 행은 열림 판정 · 자동 도장 · 자동 발행 재검증에서 빠진다. legacy 기록은 지우거나 고치지 않는다
 *    Q2 cohort 수열은 자동 적격(경고 0) 행이다
 *    Q3 digest 에 말투 자산 · Persona 풀 지문을 넣지 않고, 생성 캐시 key 에도 넣지 않는다
 *    Q4 cohort 어디서든(창 밖 포함) 사람 결함 yes 가 있으면 그 계약은 실패다
 *    Q5 수정 · 폐기도 표본이다(무수정만 27건에 센다)
 *    Q6 봉투 digest 가 없거나 다른 후보 파일은 적재하지 않는다(SkipCode CONTRACT)
 *    Q7 CI 지문 가드 — 판정 소스가 바뀌면 판을 올리거나 행동 불변을 명시해야 통과한다
 *    🔴 후보는 날짜나 수동 ID 목록으로 고르지 않는다 — createdAt → id 순서의 처음 30건뿐이다
 */
import { createHash } from 'node:crypto'

import {
  CONTENT_CORE_PIPELINE_VERSION, CONTENT_CORE_PROMPT_VERSION, STAGE_MODEL, STAGE_MAX_OUTPUT_LABEL,
  STAGE_THINKING_LABEL,
} from './content-core/pipeline'
import { REVIEW_VERSION, DETERMINISTIC_CODES } from './content-core/review'
import { ARTIFACT_VERSION } from './content-core/artifact'
import { SPEAKER_PLAN_VERSION } from './content-core/speaker'
import { MATERIAL_CONTRACT_LINES, MATERIAL_CONTRACT_VERSION } from './content-core/material-contract'
import {
  DRAFT_GATE_CODES, DRAFT_GATE_VERSION, DRAFT_LIFE_REVIEW_CODES, FAMILY_HEALTH_TITLE_SUBJECT_MARKERS,
} from './content-core/draft-life-gates'
import { DRAFT_RULE_VERSION } from './micro-seed-auto-draft'
import { SOURCE_TITLE_CHECK_VERSION } from './draft-originality'
import {
  DRAFT_LIFE_ADVISORIES_KEY, DRAFT_LIFE_ADVISORY_CODES, DRAFT_LIFE_REVIEW_HOLD,
  DRAFT_LIFE_REVIEW_UNREAD, SEMANTIC_HOLD_CODES,
} from './semantic-summary-codes'
import { JUDGE_CONTRACT_DIGEST } from './auto-ready-v2'
import { FOUNDER_GOLD_VERSION, FOUNDER_GOLD_PINNED_DIGEST, FOUNDER_GOLD_SHAPE } from './founder-gold'
import {
  DEFECT_RESOLUTION_KEY, DEFECT_RESOLUTION_RECORD_VERSION, SEMANTIC_DEFECT_RESOLUTION_RECORD_VERSION,
  SEMANTIC_DEFECT_SUCCESSION_VERSION,
} from './auto-ready-defect-resolution'
import {
  SEMANTIC_AUDIT_CONTRACT_VERSION, SEMANTIC_AUDIT_MODEL, SEMANTIC_AUDIT_PROMPT_VERSION,
} from './auto-ready-semantic-audit'

/**
 * 🔴 **품질 계약 판** — 게이트·검수의 판정이 바뀌면 올린다.
 *    `quality-v1` = 초안 게이트 3종(사진 의존 · 1인칭 허가 없는 생활사 · 카드의 지금 삶과 시제)을 포함한 첫 계약.
 *    `quality-v2` (2026-09-28) = 생활 일관성 게이트 4종(혼인 · 돌봄·한집 · 자녀 삶의 단계 · 정신건강·질병) —
 *      확정 모순은 적재 전 AUTO_HOLD, 모호하면 `DRAFT_LIFE_REVIEW:<코드>` 경고로 사람 검토.
 *      v1 cohort 30건 중 중대 결함 4건이 게이트를 전부 지나갔다. v1 행은 digest 가 달라 legacy 가 된다
 *      — 🔴 v1 행을 고치거나 지우지 않는다.
 *    `quality-v3` (2026-09-28) = 원천·시점 대조 게이트 4종(끝난 명절·실시간 현장 · 다른 커뮤니티 움직임 ·
 *      사진 없이 봐 달라 · 잘린 원문 뒤 없는 결말) + `noLifeFactNeeded` 계획의 자기 가족사 사람 검토.
 *      v1 cohort 가 사람 손이 필요하다고 권고된 13건 중 v2 가 막지 못한 모양이다. 원천(시각 · 사이트 · 사진 수)을
 *      게이트 입력으로 받는다 — 새 생성 · 캐시 채택이 같은 값을 넘긴다. v2 는 운영 행이 없는 채로 대체된다
 *      (배포 전 판). 🔴 v1 행을 고치거나 지우지 않는다.
 *    `quality-v4` (2026-09-28 창업자 결정) = **후속 계약**. v3 는 첫 30건 사람 검토에서 실패했다(무수정 22 · 중대 결함 3) —
 *      그 기록은 그대로 둔다. v4 는 ① 초안 게이트 보정(카드 자녀 수·결혼 햇수·출생 경과·성인 자녀 학령기 학습 확정 ·
 *      다가오는 명절 · 1인칭 금융 행동 · 결혼 전 연애 단계 · 받아칠 거리 없는 하소연 사람 검토) ② **열림 근거를 창업자 gold
 *      재생으로** 바꾼다(`QUALITY_EVIDENCE_BASIS`) — 새 30건 사람 검토를 요구하지 않는다. 감사 결함 · 재시도 가능 실패 ·
 *      판정 대기 시한 · 글 유실 · 사람 중대 결함은 그대로 닫는다. 🔴 v3 행을 고치거나 지우지 않는다.
 */
/**
 * 🔴 `quality-v5` (2026-10-01 · Phase 2C) = **글 No-Go 를 댓글과 같은 판정 하나로**. 초안 확정 게이트 `personaNoGo`
 *    (`draft-gates-v5`) · 초안 프롬프트 `v2-draft-p8` · 발행 배정 `hardFilter` 의 NOGO_EXPRESSION · NOGO_COMMON 이 전부
 *    `persona-no-go` 를 부른다(따옴표 · `류` 표기 무관 · 전원 공통 금지 Pool §7-2). 열림 근거는 그대로 창업자 gold 재생이다.
 *    🔴 v4 행을 고치거나 지우거나 v5 로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 *    새 READY 는 최근 원천 → 다음 슬롯 → 새 계약 생성(JIT)으로만 생긴다.
 */
/**
 * 🔴 `quality-v6` (2026-10-01) = **1인칭 만남·대화·들음도 생활사 주장이다**. 운영 자동 READY 감사 결함 yes 1건 —
 *    P04 · 자리 QUESTION · `selfBasis=null` 초안이 원문 글쓴이의 만남(`어제 60대 만났는데`)을 자기 만남
 *    (`어제 60대 분과 이야기를 나누다 들었는데요`)으로 옮겼고, 초안 게이트(B 는 가족·일 축만 셌다) · 의미 검수 · 도장이 모두 지나갔다.
 *    초안 게이트 `draft-gates-v6.1`(`unwarrantedSelfClaim` 의 만남 축 — 원문에 만남이 있어도 Persona 경험이 아니다.
 *    모든 자리에서 확정이고 `lifeFacts` 의 검증된 근거 문장이 그 만남을 직접 담을 때만 통과 · 관형어를 임자로 읽지 않는다) ·
 *    초안 프롬프트 `v2-draft-p10`. 열림 근거는 그대로 창업자 gold 재생이다.
 *    🔴 v6 보정(같은 날)은 판 이름을 올리지 않고 digest 만 `--revise` 로 기록했다 — 운영 v6 행 0.
 *    🔴 v5 이하 행을 고치거나 지우거나 v6 으로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 */
/**
 * 🔴 `quality-v7` (2026-10-12 · Batch B · canon §4.1) = **Persona 를 판독이 아니라 코드가 정한다.** 첫 유료 판독은 Persona
 *    중립(`speaker-plan-p6` · 후보 줄 없음 · 자격 값 어휘만)이고, 유료 초안 전에 `decidePersona` 가 정본 카드로 자격을 대조해
 *    원문 순서의 첫 자격자를 확정한다(`speaker-plan-v7`). 초안이 다른 화자를 내밀면 실패다. 일시적 기술 실패(timeout · 잘림 ·
 *    네트워크 · 429 · 5xx)만 원천당 1회 다시 묻는다. 초안 게이트 · 의미 검수 · 결정적 판정은 그대로다. 열림 근거는 그대로 창업자 gold 재생이다.
 *    🔴 v6 이하 행을 고치거나 지우거나 v7 으로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 */
/**
 * 🔴 `quality-v8` (2026-10-13 · 의미 손실 감사) = **생성 입력을 고친다. 검수·게이트는 그대로다.** v7 운영 08:15·12:15 의
 *    의미 경고 5건(SEMANTIC_DROPPED_FROM_SOURCE 2 · SEMANTIC_UNSUPPORTED_ADDITION 3)이 실제 생성 누락이 아니라
 *    ① 수집기가 두 번 이어 붙인 본문을 근거 묶음이 다시 잘라 **끝나지 않은 문장을 꼬리로 보낸 것**과
 *    ② 전하는 말에 생성이 `어디서 봤는데` 같은 **보고 들은 경로**를 지어 붙인 것에서 나왔다.
 *    근거 묶음 `evidence-v2`(이어 붙은 두 번째 벌을 걷어낸다 · 파이프라인 `content-core-v2.2`) ·
 *    초안 프롬프트 `v2-draft-p11`(구조화된 `보존` · 경로를 지어 붙이지 않는다). 의미 검수 프롬프트 `v2-review-p7` · 검수 판 ·
 *    초안 게이트 · 결정적 판정 · 의미 경고 코드 · 자동 READY 판정은 한 글자도 같다. 열림 근거는 그대로 창업자 gold 재생이다.
 *    🔴 v7 이하 행을 고치거나 지우거나 v8 로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 */
/**
 * 🔴 `quality-v8` 보정 (2026-10-13 14:40 감사 결함 yes · 운영 v8 행 0 · 판 이름 그대로 digest `--revise`) =
 *    **1인칭 구체 가족 사실은 정본 카드의 정확한 근거가 있어야 한다.** P02(자녀 1명 · 초등)가 원문의 `아들 둘 데리고` 를
 *    자기 일로 옮겼고 v7 계획(`children=있음`만 대조) · 초안 게이트(⑦ 복수 낱말만) · 의미 검수(모순 0 · 신뢰 0.95)가 모두 지나 자동 발행됐다.
 *    세 자리에서 막는다 — 화자 계획 `speaker-plan-v8`(근거 줄의 자녀 수 · 자기 자녀 성별 · 나이대가 카드와 정확히 맞지 않으면
 *    `requiredValueUnmet`) · 초안 게이트 `draft-gates-v8`(1인칭 자녀 수 > 카드 · 자기 자녀 성별 · 카드에 없는 나이대 → 확정 차단) ·
 *    의미 검수 `v2-review-p8`(같은 범위를 생활사 모순으로). 판독 정본은 `family-specifics.ts` 하나다. 창업자 gold 재생 그대로(147/147).
 */
/**
 * `quality-v9` (2026-10-14) = speakerPlan 에만 Gemini thinking `low` 를 적용한다.
 * 1,200-token 안에서 dynamic thinking 이 JSON 자리를 소진한 운영 잘림을 줄이는 생성 계약 변경이다.
 * 초안·의미 검수·게이트·Persona 자격 판정은 그대로다.
 */
/**
 * `quality-v10` (2026-10-15) = p11의 구조화된 `보존` 입력은 유지하되 문장 복제를 줄이는
 * 초안 프롬프트 `v2-draft-p12`를 쓴다. 최근 자연 회차에서 p10의 복제 차단은 3/33이었으나
 * p11은 8/18이었고, 2026-10-15 08:15 KST에는 초안 3/3이 연속 어절 복제로 차단됐다.
 * 복제 게이트·임계값·의미 검수·Persona 자격·예산 계약은 바꾸지 않는다.
 */
/**
 * `quality-v11` (2026-10-16) = `자녀` No-Go의 구체 생활 표현을 원천 배정과 초안 게이트에서 함께 막는다.
 * quality-v10 운영 첫 D5 글에서 무자녀 P29가 `태아보험` 질문을 맡아 감사 결함이 됐다.
 * 일반 소재 분류를 만들지 않고 확인된 생활 경계만 정본 `persona-no-go`에 추가한다.
 */
/**
 * `quality-v12` (2026-10-18) = **bounded creativity** — 과도한 요약형 보수성 제거.
 * 생성 `v2-draft-p13`과 의미 검수 `v2-review-p9`가 감상·질문·비유·일반 관찰·재구성을 허용하고,
 * `draft-gates-v10`은 저위험 직장 결 및 구체 사실 없는 가족 유사 연결 표현만 허용한다.
 * 부모·배우자·자녀·돌봄·건강·갱년기·자산과 제3자 사건·결말 왜곡·핵심 누락·자료 의존·잘림 완성은 그대로 막는다.
 * CREATIVITY_BLOCK_CLASS 로 8-클래스 분류 기준을 코드에 명시한다.
 * 🔴 v11 이하 행을 고치거나 지우거나 v12 로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 */
/**
 * `quality-v13` (2026-10-20) = **가족 주장의 뜻을 하나로 모은다.** 운영 D5 결함 — 성인 자녀(`[성인]`)만 둔 P16이
 * `2살 아이 보험… 아이 거니까…` 를 자기 일로 써 v12 게이트 · 의미 검수가 모두 지나갔다(큐 cmvfr8glb0001xm4r2n7abt2z).
 * `family-specifics`(`family-specifics-v2`)가 숫자 나이(0~18살 · `N개월`)를 기존 나이대로 보수적으로 읽고(경계 나이는 이웃 나이대 둘 허용 ·
 * `성인` 은 추측하지 않는다) 소유 표지(`우리 아이` · `아이 거니까`)를 자기 가족 증거로 읽는다. 초안 게이트 `draft-gates-v11` 은
 * 그 뜻을 쓰고, 묻는 어미 · 물음표가 1인칭 소유를 지우던 우회를 닫는다(증거 없는 일반·제3자 물음과 카드가 허가하는 어린 자녀는 그대로 통과).
 * 화자 계획(`speaker.ts`)도 같은 판독을 불러 근거 줄의 숫자 나이가 카드와 어긋나면 1인칭을 허가하지 않는다. 기존 게이트는 약화하지 않았다.
 * 🔴 v12 이하 행을 고치거나 지우거나 v13 로 옮기지 않는다 — legacy 로 남고 자동 READY · 자동 발행에서 빠진다.
 *    v12 행의 확정 결함은 지금 계약의 재검증(`auto-ready-defect-resolution`)으로만 해소된다 — 수동 PASS 로 만들지 않는다.
 */
/**
 * `quality-v14` (2026-10-20) = **bounded creativity 판정을 자동 READY 끝단까지 잇는다.** Content Core는
 * `unsupportedAdditions`·`droppedFromSource`만 있는 초안을 경고와 근거를 남긴 채 ADOPT했지만, auto-READY가
 * 모든 holds를 다시 차단해 14:15 자연 v13 후보 3건 중 2건을 품질 격리했다. 두 경고 전용 축만 비차단으로 읽고,
 * 구조 오류·검수 미완료·생활사 모순·안전·복제·핵심 누락·자료 의존 차단은 그대로 유지한다.
 * 🔴 v13 이하 행은 고치거나 지우거나 v14로 옮기지 않는다. 새 계약 생성만 새 판정을 받는다.
 */
/**
 * `quality-v15` (2026-10-21) = **Content Core와 발행 뒤 의미 감사의 품질 기준을 하나로 묶는다.**
 * v14 글을 사후 감사자가 옛 요약 기준으로 다시 읽어, 원문의 핵심을 바꾸지 않은 자연스러운 강조를
 * `sourceDistortions`로 확정한 운영 오탐이 발생했다. 의미 감사도 bounded creativity를 따르고,
 * 감사 계약·프롬프트·모델 판을 품질 계약 digest에 포함해 두 결정자가 다시 조용히 갈라질 수 없게 한다.
 * 기존 감사 yes는 수정·삭제하지 않고, 새 감사 계약으로 같은 글·원문·Persona 결속을 재검증한 기록으로만 해소한다.
 */
/**
 * `quality-v16` (2026-10-21) = **의미 감사 no의 출력 모양을 한 가지로 고정한다.**
 * 허용 표현은 finding에 설명하지 않고, defect=no이면 세 finding 배열을 모두 비운다.
 * parser의 자기모순 fail-closed와 실제 결함 차단 기준은 그대로다.
 */
/**
 * `quality-v17` (2026-10-21) = **같은 주체·같은 행동의 부사 강조를 새 사실과 구분한다.**
 * 원문에 이미 주체와 행동이 있으면 직접·바로·정말 같은 부사만으로 새 사건이나 새 행위자가 되지 않는다.
 * 숫자·장소·관계·새 사건 등 구체 사실과 주체·행동·원인·결과 왜곡 차단은 그대로다.
 */
/**
 * `quality-v18` (2026-10-21) = **Content Core를 유일한 발행 전 품질 결정자로 고정한다.**
 * auto-READY와 규칙 감사가 `확실히`·`방금`·`논란`과 같은 단어로 Content Core ADOPT를
 * 다시 뒤집지 않는다. 구조 오류·검수 미완료·holds 불일치·생활사 모순·안전·복제·
 * 자료 의존·시점 왜곡은 Content Core의 구조화 차단으로 계속 막는다.
 * 배포 전 보정: 의미 감사 계약·모델·프롬프트와 글·원문·Persona·도장 결속이 모두 같으면,
 * 직전 계약의 공식 semanticCleared를 provider 재호출 없이 새 계약 기록으로 승계한다.
 * 결속이나 감사 판이 하나라도 다르면 승계하지 않고 기존 의미 재감사를 그대로 요구한다.
 */
/**
 * `quality-v22` (2026-10-25) = **발행 전 의미 검수의 단발 오판을 차단 finding으로 확정하지 않는다.**
 * 첫 검수가 차단 finding을 냈을 때만 같은 요청을 한 번 더 보내고, 확인도 차단일 때만 HOLD한다.
 * 확인에서 재현되지 않으면 ADOPT하고 1차 finding은 artifact에 보존한다. 확인을 측정하지 못하면 fail-closed HOLD다.
 * 공급 회차 상한도 judge 1 + 생성 최대 4로 맞춰 확인 호출이 바깥 예산에 잘리지 않게 한다.
 * 위해·개인정보·복제·가족 사실 모순·자료 의존 등 결정적 차단은 완화하지 않는다.
 *
 * `quality-v23` (2026-10-26) = **원문보다 넓고 약한 일반화를 새 사실·왜곡과 구분한다.**
 * 원문의 `회사를 그만두고`를 `일을 쉬고`로 줄인 글을 발행 전 Content Core는 ADOPT했지만,
 * 발행 뒤 의미 감사가 새 사실로 오판해 D10 자동 READY를 닫았다. 공유 실질 변경 계약(`material-contract-v2`)에
 * 비모순 일반화·완화 허용과 반대 경계를 함께 명시하고, 발행 전 검수(`v2-review-p11`)와 발행 뒤 감사
 * (`semantic-audit-prompt-v7`)가 같은 줄을 그대로 읽는다. 더 구체적인 사실 추가·반대 상태·핵심 결과 변경은 계속 막는다.
 *
 * `quality-v24` (2026-10-26) = **Content Core를 의미 품질의 단일 결정 권위로 둔다.**
 * 발행된 바이트·도장·artifact 원문·Persona 결속이 유효하면 사후 의미 모델의 발견·실패는 참고 note로만 남고
 * 자동 READY를 다시 닫지 않는다. 결속 실패와 기존 규칙 감사의 개인정보·복제·자료 의존·생활사 하드게이트는
 * 계속 확정 결함이며, 같은 모델·같은 요청의 확인 호출은 제거해 요청을 최대 1회로 줄인다.
 * 옛 의미 감사 `measured yes`도 사후 모델을 다시 부르지 않고, 정확한 글·도장·artifact·Persona 결속과
 * 당시 Content Core 승인을 묶은 append-only 계획으로만 해소한다. 결속은 적용 직전 다시 대조한다.
 *
 * `quality-v26` (2026-11-14) = **결론을 바꿀 수 없는 의미 검수 구매를 차단한다.**
 * 결정적 게이트를 통과한 초안도 채택 정본이 `adopt` 최선 결과에서 막는다면 의미 검수를 호출하지 않는다.
 * 이 지배 판정은 기존 `pickV2` 정본을 재사용하고, 채택 가능성이 남은 초안의 검수·확인 계약은 바꾸지 않는다.
 * 공식 usage token과 공급비용은 실제 호출 단계만 계상하며, 검수 전 지배 차단은 완주·캐시로 위장하지 않는다.
 *
 * `quality-v25` (2026-10-26) = **Content Core 단일 권위를 생활 게이트에도 완성한다.**
 * 기존 `lifeReview`의 차단 분류는 Content Core failure로 승격해 Queue로 보내지 않는다.
 * 남편·자녀 건강 이야기에서 생략된 주어를 작성자 질병으로 오판한 경우는 ADOPT 후
 * `draftLifeAdvisories` 참고 기록만 남기고 자동 READY가 다시 막지 않는다. 정보 누락·모양 오류는
 * `DRAFT_LIFE_REVIEW:unread`로 fail-closed하며 사진 의존·시점 왜곡·가족 모순·고위험 건강 허구는 계속 차단한다.
 *
 * `quality-v20` (2026-10-23~24) = **미배포 Draft v19의 bounded creativity·차단 finding과 발행 뒤 감사를 하나의 실질 변경 계약으로 묶는다.**
 * p10 검수는 감상·질문·비유·일반 관찰·재구성과 사소한 생략을 finding에 적지 않는다.
 * `unsupportedAdditions`는 확인된 위험 허구, `droppedFromSource`는 핵심 뜻·결론·질문 손실만
 * 뜻하며 Content Core에서 HOLD한다. 원문에 없는 시간대·상대 시점과 새 전달자·전언 경로도 위험 허구로 명시한다.
 * auto-READY의 옛 비차단 예외를 제거해 같은 구조화 결론을 다시 뒤집지 않는다.
 * Content Core 검수(`v2-review-p10`)와 의미 감사(`semantic-audit-prompt-v6`)는 같은 `material-contract-v1` 줄을 싣는다.
 * 의미 감사(`auto-ready-semantic-audit-v3`)는 1차 측정 yes 를 같은 요청으로 한 번 더 확인하고, 확인도 yes 일 때만
 * 결함으로 확정한다. 확인 no 는 결함 아님, 확인 측정 실패는 재시도 가능 실패다(no 로 읽지 않는다).
 * 무결성·결속·장부·예산·usageUnknown·재시도 가능 실패·확정 결함의 전역 정지는 그대로다.
 * 🔴 의미 감사 판이 바뀌었으므로 v18 의 semanticCleared 는 승계되지 않는다 — 기존 의미 재감사 경로를 그대로 탄다.
 * 🔴 v18 이하 행은 고치거나 지우거나 v19 로 옮기지 않는다.
 *
 * `quality-v27` (2026-11-18) = **잘린 원문 게이트가 실제로 잘린 원문만 본다.**
 * `truncatedSourceCompletion` 은 원문이 수집 상한(300자)에 닿았을 때만 묻고, 끝맺는 말 뒤의 표정(자모 · 물결 · 이모지)은
 * 걷고 판정한다(`draft-gates-v13` · `evidence-v3`). 11-10~11-17 이 게이트에 걸린 89건 중 50건이 상한에 닿지 않은,
 * 글쓴이가 끝낸 글이었다. 상한에서 잘린 원문 뒤에 결말을 이어 쓴 초안은 계속 막는다.
 * 갱년기 경험 판정(화자 자격 · 초안 게이트 · 발행 배정)은 `persona-life-facts` 한 곳으로 모았다 — 카드 값 `진행중` 이
 * 화자 자격에서만 경험으로 읽히지 않던 어긋남을 없앤다.
 *
 * `quality-v28` (2026-11-18) = **의미 검수 항목 하나가 곧 탈락이던 구조를 등급으로 바꾼다.**
 * 검수가 항목마다 막음(`block`)/참고(`note`)를 답하고 막음만 HOLD 다(`review-v11` · `v2-review-p13`) — 참고는 기록만 한다.
 * 코드가 원문 나이를 Persona 나이로 바꾼 자리는 검수에 알리고 모순으로 세지 않는다. 초안 지시의 상반된 전달자 두 줄은
 * 하나로 — 전달자를 세우지 않고 그 주제에 대한 자기 질문·생각으로 쓴다(`v2-draft-p15`).
 *
 * `quality-v29` (2026-11-19) = **제목의 검색어와 원문의 시간 감성을 살린다.**
 * 초안 지시에 제목 문장이 없어 채택 글의 25%는 제목에 원문 제목 낱말이 하나도 없었다 — 코드가 원문 제목의 낱말을
 * 생성 요청에 싣고, 그 가운데 검색어를 새 제목에 남기게 한다(`v2-draft-p16`). 원문에 있는 시간·상황 표현은 살린다.
 * 가입인사 양식 글은 계획 단계에서 멈추지 않는다(`speaker-plan-p7`). 막는 검사는 더하지 않았다.
 * 수집 쪽 의료·광고 낱말 보류와 길이 두 칸을 지워, 같은 필터가 걸리던 발행 뒤 규칙 감사도 그 낱말로 결함을 적지 않는다.
 *
 * `quality-v30` (2026-11-20) = **낱말은 새로, 꼴은 원문 그대로.** 내용과 꼴은 원문에서, 자격은 Persona 에서.
 * 운영 글이 원문보다 두 배 긴 줄 · 마침표 끝 · 같은 맺음말로 수렴한 원인은 지시문이었다 — 초안 지시의 "새로 · 감상 · 질문"
 * 과 Persona 말투 절을 지우고 코드가 잰 원문의 꼴(`source-form.ts`)을 요청에 싣는다(`v2-draft-p17`). 꼴을 막던 규칙을 지웠다:
 * 의미 검수의 Persona 말투 어긋남(`v2-review-p14`) · 원천 점수의 짧은 글 감점.
 * 원문 복제 기준(연속 6어절 · 25자 · 덮임 35%)은 그대로다. 막는 검사는 더하지 않았다.
 *
 * `quality-v31` (2026-11-22) = **수집 때 잘린 원문은 끝맺은 자리까지 걷고 건넨다.** 원문 800자 글이 앞 300자만 보고
 * "말을 꺼냈더니" 로 끝난 채 채택·공개됐다 — 지시문대로 원문이 끝나는 곳에서 멈췄다. 원래 길이(`bodyLength`)를 초안 단계까지
 * 싣고, 근거 묶음을 만들기 전에 마지막으로 끝맺은 자리까지 자른다(`closedCutBody` · `content-core-v2.4`). 잘린 원문 게이트는
 * 걷을 자리가 없던 본문만 보고, 잘림을 원래 길이로 판정한다(`draft-gates-v14`). 막는 검사는 더하지 않았다.
 *
 * `quality-v32` (2026-11-22) = **초안 생성도 생각 수준 `low`.** 출력 상한 2,000 을 생각이 다 써 초안이 잘리던 손실을 줄인다
 * (`STAGE_THINKING_LEVEL.draftGen` · `content-core-v2.5`). 지시문 · 게이트 · 검수는 그대로다.
 *
 * `quality-v33` (2026-11-22 창업자 결정) = **질문 없는 하소연도 게시판 글이다.** 초안 게이트 `thinVentDraft` 를 지웠다
 * (`draft-gates-v15` · `content-core-v2.6`). 그 규칙 하나로 막히던 창업자 gold #1 은 v1 기록(폐기 · 사유)을 남긴 채 기대만
 * 통과로 다시 분류했다(`founder-gold-v2`). 나머지 29건의 기대는 그대로다. 막는 검사는 더하지 않았다.
 *
 * `quality-v34` (2026-12-03 지문 밤) = **판은 기록이다 · 글 지시문 넷.** ① 판이 올라도 이미 만든 글은 나간다(11-19 승인 #10) —
 * 자동 도장 · 발행 선택 · 발행 재검증 · 재고 셈이 신뢰 경계 넷(`qualityContractStateOf`)을 부르고, 지금 판 · 알려진 옛 판만 낸다
 * (칸 없음 · 모르는 · 깨진 표식은 막는다 — 칸 없음은 앞판 그대로).
 * 표본(cohort) · 결함 재해소는 그대로 지금 판에 묶인다. ② 커뮤니티 대상 한 줄 "30대부터 50대까지"(화자 계획 `speaker-plan-p8` ·
 * 초안 `v2-draft-p19` · 검수 `v2-review-p15` · 사후 감사 `semantic-audit-prompt-v9`). ③ 초안: 병원 · 의원 · 의사 이름은 일반 표현으로 한 문장 ·
 * 줄 수를 원문에 맞추라던 지시를 "한 문단 1~3문장" 한 줄로 바꿨다. ④ 발행 배정의 "자기 말투 우선"(운영 결과 영향 0)을 지웠다.
 * 막는 검사는 더하지 않았다.
 *
 * `quality-v35` (2026-12-06 지문 밤 2) = **보관은 300 · 작업은 전문 · 제목 한 줄.** ① 수집기가 마스킹 · 공지 줄 걷기 뒤의 본문을
 * 수집 뒤 6시간만 작업 본문으로 둔다(`scripts/lib/working-source.mts` · 수명은 `CAPTURE_AGE_LIMIT_HOURS`). 있으면 계획 · 초안 · 검수 ·
 * 복제 검사 · 초안 게이트가 작업 묶음(본문 `WORKING_SOURCE_CHARS` 1,500)을 읽고, 산출물에는 300자 기록 묶음(머리+진짜 꼬리)만 남는다
 * (`human-review-v10` · `workingScope` · `workingChars`). 없으면 앞판 그대로다. ② 흩어진 300 넷이 보관 상수 하나(`RETAINED_SOURCE_CHARS`)를 읽는다.
 * ③ 전문을 읽은 초안을 저장된 머리로 다시 판정할 때 그 머리를 「잘린 원문」으로 읽지 않는다(`gateBodyLengthOf`).
 * ④ 초안 제목 줄: 드러내지 못하는 제목만 본문의 이름 · 물음 하나 · 30자까지(`v2-draft-p20`). 막는 검사는 더하지 않았다.
 * 🔴 v35 보정(12-06 · 운영 v35 행 0 · 배포 전 · 판 이름 그대로 digest `--revise`) — 두 벌 걷기가 「상한에서 잘렸다」를 원래 길이로 본다
 * (`content-core-v2.7`). 작업 본문(전문)의 끝 줄이 첫 줄을 되풀이하면 그 끝이 잘리던 것을 고쳤다. 새 규칙은 없다.
 *
 * `quality-v36` (2026-12-08 단독 밤 예정 · REDESIGN-1206 §3-E) = **초안 다시 쓰기 + 화자.** 지움 9 · 합침 3 · 입력 사실 1 · 막는 규칙 더함 0.
 * ① 화자: 1인칭이 아닌 자리도 같은 자격 대조를 선호로(맞는 사람 먼저 · 없으면 순서상 첫 사람 · HOLD 0 증가 · `speaker-plan-v9`) ·
 * 계획이 쓸 법한 사람의 처지를 `speakerWarrants` 에 적는다(`speaker-plan-p9`) · OBSERVATION 자리 지움. ② 가족 사전 한 벌
 * (`family-specifics-v3` — 발행 배정이 신생아 · 아기 · 조리원 · 애가를 읽는다). ③ 지킬 말: 문장부호 · 줄바꿈 · 4어절 넘음만 절.
 * ④ 초안 지시(`v2-draft-p21`): 「처음 이야기하듯 다시 말한다 · 이름 · 숫자 · 검색될 낱말은 원문 글자 그대로」 한 줄로 합침 ·
 * 줄끝모양 · 가입인사 변환 · 비1인칭 「일반적인 말까지만」 지움. 복제 게이트(6어절 · 25자 · 0.35)는 그대로다.
 * ⑤ 초안 쪽 사진 정규식 두 벌(`mediaDependentDraft` · `draft-gates-v16`)과 원천 `needsImage`(`evidence-v4`)를 지웠다 —
 * 사진 물음은 판정 한 곳(`micro-seed-auto-judge` v6)이 답한다. ⑥ 실질 변경 계약 v3(이름 · 숫자 예외 · 사진 구절 지움) —
 * 검수 `v2-review-p16` · 사후 감사 `semantic-audit-prompt-v10` 이 같이 올랐다. ⑦ 죽은 것: `HARM_BANS` · `relationAxisOf` · 낡은 주석.
 */
export const QUALITY_CONTRACT_VERSION = 'quality-v36'

/**
 * 🔴 **열림 근거** (quality-v4) — `founderGold`: 창업자 gold 재생(`founder-gold.ts`)이 30/30 이고 지금 계약 행에
 *    사람 중대 결함이 없어야 연다. `humanCohort`: v1~v3 의 첫 30건 사람 표본. 판정 정본은 `evidenceFromDb` 하나다.
 */
export const QUALITY_EVIDENCE_BASIS: 'humanCohort' | 'founderGold' = 'founderGold'

/** 🔴 `gateResults` 안의 칸 이름 */
export const QUALITY_CONTRACT_KEY = 'qualityContract'

export type QualityContractMark = { version: string; digest: string }

const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort()) : x))

/** 🔴 digest 에 들어가는 것 — 전부 코드 상수다. 부를 때마다 새로 조립한다(값은 같다) */
export function qualityContractComponents(): Record<string, unknown> {
  return {
    version: QUALITY_CONTRACT_VERSION,
    pipelineVersion: CONTENT_CORE_PIPELINE_VERSION,
    promptVersion: CONTENT_CORE_PROMPT_VERSION,
    speakerPlanVersion: SPEAKER_PLAN_VERSION,
    stageModels: STAGE_MODEL,
    stageMaxOutput: STAGE_MAX_OUTPUT_LABEL,
    stageThinking: STAGE_THINKING_LABEL,
    reviewVersion: REVIEW_VERSION,
    deterministicCodes: DETERMINISTIC_CODES,
    artifactVersion: ARTIFACT_VERSION,
    draftRuleVersion: DRAFT_RULE_VERSION,
    draftGateVersion: DRAFT_GATE_VERSION,
    draftGateCodes: DRAFT_GATE_CODES,
    // legacy review 코드 목록과 현재 비차단 advisory 계약. 판정 누락·모양 오류만 fail-closed 한다.
    draftLifeReviewCodes: DRAFT_LIFE_REVIEW_CODES,
    draftLifeReview: {
      advisoryKey: DRAFT_LIFE_ADVISORIES_KEY,
      advisoryCodes: DRAFT_LIFE_ADVISORY_CODES,
      familyHealthTitleSubjectMarkers: FAMILY_HEALTH_TITLE_SUBJECT_MARKERS,
      invalidHold: { prefix: DRAFT_LIFE_REVIEW_HOLD, unread: DRAFT_LIFE_REVIEW_UNREAD },
    },
    // 🔴 (v4) 열림 근거와 창업자 gold — gold 를 한 글자라도 바꾸면 이 digest 가 바뀌어 판을 올려야 한다
    evidenceBasis: QUALITY_EVIDENCE_BASIS,
    founderGold: { version: FOUNDER_GOLD_VERSION, digest: FOUNDER_GOLD_PINNED_DIGEST, shape: FOUNDER_GOLD_SHAPE },
    sourceTitleCheckVersion: SOURCE_TITLE_CHECK_VERSION,
    semanticHoldCodes: SEMANTIC_HOLD_CODES,
    judgeContractDigest: JUDGE_CONTRACT_DIGEST,
    semanticAudit: {
      contractVersion: SEMANTIC_AUDIT_CONTRACT_VERSION,
      promptVersion: SEMANTIC_AUDIT_PROMPT_VERSION,
      model: SEMANTIC_AUDIT_MODEL,
    },
    // 🔴 (v19) 발행 전 검수와 발행 뒤 감사가 함께 싣는 실질 변경 계약 — 줄 자체를 넣는다(판 이름만 믿지 않는다)
    materialContract: { version: MATERIAL_CONTRACT_VERSION, lines: MATERIAL_CONTRACT_LINES },
    // 🔴 (v6 보정 2026-10-01) 결함 축 정본 — "지금 계약에서 해소되지 않은 확정 결함" 의 기록 판.
    //    해소 기록은 이 digest 에 묶인다 — 판정 규칙(기록 판)이 바뀌면 digest 가 바뀌어 옛 기록은 아무것도 해소하지 못한다
    // 🔴 (quality-v34) 발행 여부의 신뢰 경계 — 판은 기록이다(승인 #10). 나가는 상태 · 알려진 옛 판을 조용히 넓히지 못하게
    releaseBoundary: QUALITY_CONTRACT_RELEASE_BOUNDARY,
    defectResolution: {
      recordVersion: DEFECT_RESOLUTION_RECORD_VERSION,
      semanticRecordVersion: SEMANTIC_DEFECT_RESOLUTION_RECORD_VERSION,
      semanticSuccessionVersion: SEMANTIC_DEFECT_SUCCESSION_VERSION,
      key: DEFECT_RESOLUTION_KEY,
    },
  }
}

let memo: string | null = null
/** 🔴 **지금 코드의 품질 계약 digest** (sha256 hex 64). 인자가 없다 — 바꿀 수 있는 입력이 없다 */
export function qualityContractDigest(): string {
  if (memo === null) memo = createHash('sha256').update(stableJson(qualityContractComponents()), 'utf8').digest('hex')
  return memo
}

/** 🔴 적재기가 저장할 표식 — 지금 코드의 값 그대로다 */
export function currentQualityContract(): QualityContractMark {
  return { version: QUALITY_CONTRACT_VERSION, digest: qualityContractDigest() }
}

const HEX64 = /^[0-9a-f]{64}$/

/** 🔴 저장된 표식을 읽는다 — 모양이 하나라도 어긋나면 `null`(표식 없음 = legacy) */
export function readQualityContract(gateResults: unknown): QualityContractMark | null {
  if (gateResults === null || typeof gateResults !== 'object' || Array.isArray(gateResults)) return null
  const m = (gateResults as Record<string, unknown>)[QUALITY_CONTRACT_KEY]
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return null
  const r = m as Record<string, unknown>
  if (typeof r.version !== 'string' || r.version === '' || typeof r.digest !== 'string' || !HEX64.test(r.digest)) return null
  return { version: r.version, digest: r.digest }
}

/**
 * 🔴 **이 행이 지금 품질 계약으로 만들어졌는가** — 판정할 때마다 **지금 코드 상수**와 다시 견준다.
 *    표식이 없거나(legacy) 다른 판이면 false 다. 🔴 **표본(cohort) · 결함 재해소의 축이다 — 발행 여부를 정하지 않는다.**
 *    발행 여부는 `qualityContractReleasable`(신뢰 경계 넷) 하나다.
 */
export function isCurrentQualityContract(gateResults: unknown): boolean {
  const m = readQualityContract(gateResults)
  return m !== null && m.version === QUALITY_CONTRACT_VERSION && m.digest === qualityContractDigest()
}

/**
 * 🔴 **운영에 실제로 돌았던 옛 판 이름** — 지문 기록(`quality-contract.fingerprint.json`)의 git 이력에 남은 판만이다
 *    (`quality-v2` · `quality-v21` 은 운영 행 없이 대체돼 기록이 없다). 과거 상수 기록이지 미래로 열지 않는다 —
 *    판을 올릴 때 직전 판 이름 하나를 여기에 더한다.
 */
export const KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS: readonly string[] = Object.freeze([
  'quality-v1', 'quality-v3', 'quality-v4', 'quality-v5', 'quality-v6', 'quality-v7', 'quality-v8', 'quality-v9',
  'quality-v10', 'quality-v11', 'quality-v12', 'quality-v13', 'quality-v14', 'quality-v15', 'quality-v16', 'quality-v17',
  'quality-v18', 'quality-v19', 'quality-v20', 'quality-v22', 'quality-v23', 'quality-v24', 'quality-v25', 'quality-v26',
  'quality-v27', 'quality-v28', 'quality-v29', 'quality-v30', 'quality-v31', 'quality-v32', 'quality-v33', 'quality-v34',
  'quality-v35',
])

/** 🔴 품질 계약 표식의 상태 — 호출부가 조건을 다시 쓰지 않게 넷으로 명시한다 */
export type QualityContractState = 'current' | 'known-legacy' | 'absent' | 'unknown'

/**
 * 🔴 **신뢰 경계 넷** (11-19 승인 #10 · 12-03 J5 가) — 판은 "어떤 규칙으로 만든 글인가" 의 **기록**이다.
 *    - `current`       지금 판 · 지금 digest
 *    - `known-legacy`  알려진 옛 판 이름 + 모양이 온전한 digest
 *    - `absent`        표식 칸 자체가 없다 — 품질 계약 이전 행이다. 그 계약의 증거를 거친 적이 없다 → 막는다(앞판 그대로)
 *    - `unknown`       칸은 있는데 모양이 깨졌다 · 모르는(미래) 판 · 지금 판 이름인데 digest 가 다르다
 *    🔴 "지금이 아니면 전부 옛 판" 이 아니다 — 신뢰 경계를 넘은 적 없는 표식은 `unknown` 이다.
 */
export function qualityContractStateOf(gateResults: unknown): QualityContractState {
  if (gateResults === null || typeof gateResults !== 'object' || Array.isArray(gateResults)) return 'absent'
  if (!Object.prototype.hasOwnProperty.call(gateResults, QUALITY_CONTRACT_KEY)) return 'absent'
  const m = readQualityContract(gateResults)
  if (m === null) return 'unknown'
  if (m.version === QUALITY_CONTRACT_VERSION) return m.digest === qualityContractDigest() ? 'current' : 'unknown'
  return KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS.includes(m.version) ? 'known-legacy' : 'unknown'
}

/**
 * 🔴 **판이 발행을 막는가** — 나가는 것은 지금 판(`current`)과 표식이 있는 알려진 옛 판(`known-legacy`) 둘뿐이다
 *    (승인 #10 "판이 올라도 이미 만든 글" = 표식이 있는 옛 판). 칸 없음(`absent` · 품질 계약 이전 행)과 `unknown` 은 막는다.
 *    자동 도장 · 발행 선택 · 발행 재검증 · 재고 셈이 이 함수 하나를 부른다.
 */
export function qualityContractReleasable(gateResults: unknown): boolean {
  const s = qualityContractStateOf(gateResults)
  return s === 'current' || s === 'known-legacy'
}

/** 🔴 digest 에 싣는 신뢰 경계 — 나가는 상태 · 알려진 옛 판 목록을 바꾸면 digest 가 바뀐다(`qualityContractComponents`) */
export const QUALITY_CONTRACT_RELEASE_BOUNDARY = Object.freeze({
  releasable: Object.freeze(['current', 'known-legacy'] as const),
  knownLegacy: KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS,
})
