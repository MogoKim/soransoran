/**
 * 🔴 **자동 READY 사후 감사 — 의미 감사자** (2026-09-27 · feat/auto-ready-audit-loop)
 *
 *   규칙 무결성·안전 감사(`auto-ready-rule-judge`)가 **못 보는 것**을 본다 —
 *     ① 원문 근거에 없는 사실을 지어냈는가 (unsupportedFacts)
 *     ② 글쓴이 Persona 카드의 생활사와 어긋나는가 (lifeContradictions)
 *     ③ 원문의 뜻을 뒤집거나 비틀었는가 (sourceDistortions)
 *
 * 🔴 **무엇에 묶이는가** — 판정은 아래 넷을 함께 본 것이어야 하고, 그 넷의 지문(`binding`)이
 *    결과와 함께 저장 경계로 간다. 저장 경계는 DB 에서 다시 잴 수 있는 것(글·도장)을 직접 대조한다.
 *      · 발행된 Post — id · 지금 제목·본문 hash
 *      · 그 글의 auto-ready:v1 도장 — 도장 전체의 digest
 *      · 초안을 만든 artifact 의 원문 근거 — artifactId · 근거 digest
 *      · 글쓴이 Persona 카드 — code · 생활사 계약 digest
 *
 * 🔴 **세 갈래 결과** — Content Core가 의미 품질의 유일한 결정자다.
 *    · measured      — 글·도장·artifact·Persona 결속을 확인했다. 사후 모델 결과는 참고로만 남긴다.
 *    · integrity     — 글·도장·artifact·Persona 카드가 없거나 결속이 깨졌다 → 무결성 yes
 *    · retryable     — 정본 파일을 못 읽어 결속 자체를 확인하지 못했다. 발행은 fail-closed로 닫힌다.
 * 🔴 **유효한 결속 뒤의 모델 발견·실패는 차단 권한이 없다.** 참고 note로 남기고 요청은 최대 한 번만 한다.
 * 🔴 **판·모델·계약 상수는 무결성 감사자와 따로다.** 섞지 않는다.
 * 🔴 **품질 계약의 일부다** — 결속·관측 계약이 바뀌면 `qualityContractComponents()`에 반영한다.
 * 🔴 순수 함수다 — DB·파일·네트워크를 모른다. 제공사는 `SemanticAuditProvider` 로 주입받는다.
 */
import { createHash } from 'node:crypto'

import type { AuditVerdict, AutoReadyStamp } from './auto-ready-v2'
import { MATERIAL_CONTRACT_LINES } from './content-core/material-contract'
import { LIFE_CONTRACT_FIELDS, lifeContractIdentity, type PersonaLifeContract } from './content-core/speaker'

// ─────────────────────────────────────────────────────────
// 🔴 판 — 무결성 감사자(`integrity-v1` · `rule:integrity-safety-audit`)와 섞지 않는다
// ─────────────────────────────────────────────────────────

/** 🔴 의미 감사 계약의 판 — 판정 기준·출력 모양·묶음 구성이 바뀌면 올린다 */
export const SEMANTIC_AUDIT_CONTRACT_VERSION = 'auto-ready-semantic-audit-v4'
/**
 * 🔴 프롬프트 판 — 지시문이 한 글자라도 바뀌면 올린다 (v8 · Content Core 단일 품질 권위 · v9 · 커뮤니티 대상 30대부터 50대까지 ·
 *    v10 · 실질 변경 계약 v3 — 이름 · 숫자 예외 · 사진 구절 지움 · quality-v36)
 */
export const SEMANTIC_AUDIT_PROMPT_VERSION = 'semantic-audit-prompt-v10'
/**
 * 🔴 **의미 감사 모델** — 가격표(`llm-pricing`)에 단가가 있는 내부 라벨이어야 한다.
 *    초안 생성(`gemini-3.7-flash`)과 다른 계열을 쓴다 — 쓴 모델이 제 글을 채점하지 않게 한다.
 */
export const SEMANTIC_AUDIT_MODEL = 'claude-haiku-4.5'
/** 🔴 감사자 표식 — `review-provenance` 의 비사람 종류 그대로다(사람 종류를 쓰지 않는다) */
export const SEMANTIC_AUDITOR = 'model:semantic-audit'
/** 🔴 지시문에 박는 표식 — 가짜 제공사(fixture)가 이 요청을 알아보는 유일한 근거다 */
export const SEMANTIC_AUDIT_MARK = 'SORAN_AUTO_READY_SEMANTIC_AUDIT'
/** 🔴 한 번의 감사가 받을 수 있는 출력 토큰 상한 — 예약액 계산에 그대로 들어간다 */
export const SEMANTIC_AUDIT_MAX_OUTPUT_TOKENS = 800
export const SEMANTIC_AUDIT_TIMEOUT_MS = 60_000

/**
 * 🔴 **유료 호출 스위치 — 기본 OFF.** 정확히 `on` 일 때만 제공사를 부른다.
 *    꺼져 있으면 결속 확인 뒤 `PAID_OFF` 참고 note만 남긴다. 켜도 **감사 전용 예산 env**
 *    (`AUDIT_BUDGET_ENV`)가 없으면 요청하지 않고 `AUDIT_BUDGET_UNSET` 참고 note를 남긴다.
 *    어느 경우도 Content Core의 발행 전 품질 결정을 뒤집지 않는다.
 */
export const SEMANTIC_PAID_ENV = 'SORAN_AUTO_READY_SEMANTIC_PAID'
/**
 * 🔴 **감사 전용 예산 env — 공급 예산과 분리한다** (2026-09-28 마스터 결정). 이름만 있고 값은 없다.
 *    감사는 공급과 **다른 장부 디렉터리**에 적으므로, 공급 지출이 감사 여력을 줄이지 않고
 *    감사 지출이 공급 여력을 줄이지 않는다. 판정 규칙(예약 · 하루 한도 · 회차 요청 수 · 미정산 보류)은
 *    공급 장부와 같은 `llm-ledger` 판정 그대로다. 🔴 하나라도 비면 유료 호출 0 → 재시도 가능 실패.
 */
export const AUDIT_BUDGET_ENV = {
  dailyUsd: 'SORAN_AUDIT_LLM_DAILY_BUDGET_USD',
  runRequestCap: 'SORAN_AUDIT_LLM_RUN_REQUEST_CAP',
  headroomMultiplier: 'SORAN_AUDIT_LLM_RESERVE_HEADROOM',
} as const

export function semanticPaidEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return (env[SEMANTIC_PAID_ENV] ?? '').trim().toLowerCase() === 'on'
}

// ─────────────────────────────────────────────────────────
// 🔴 문맥 — 무엇을 보고 판정하는가
// ─────────────────────────────────────────────────────────

export type SemanticAuditContext = {
  /** 🔴 **발행된** Post — 큐의 초안이 아니다 */
  post: { id: string; title: string; body: string }
  stamp: AutoReadyStamp | null
  /** 🔴 초안을 만든 artifact 의 **원문 근거**(마스킹된 조각) — 로컬 정본에서만 온다 */
  artifact: { artifactId: string; sourceArticleId: string; sourceTitle: string; sourceBody: string }
  /** 🔴 글쓴이 Persona 의 정본 카드(생활사 계약) */
  persona: { code: string; card: PersonaLifeContract }
}

/**
 * 🔴 문맥을 못 만들었을 때 — `integrity: true` 는 **데이터가 없거나 결속이 깨졌다**(무결성 yes),
 *    `false` 는 **정본 파일을 읽지 못했다**(환경 문제 — 재시도 가능 실패)다. 추정으로 가르지 않는다 —
 *    로더가 원인 코드마다 정한다.
 */
export type SemanticContextResult =
  | { ok: true; ctx: SemanticAuditContext }
  | { ok: false; code: string; reason: string; integrity: boolean }

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort()) : x)) ?? 'undefined'

/** 🔴 도장 전체의 지문 — 도장이 없으면 고정 문자열(그 자체로 다른 값이다) */
export function stampDigestOf(stamp: AutoReadyStamp | null): string {
  return stamp === null ? 'no-stamp' : sha(stableJson(stamp))
}

export type SemanticBindingParts = {
  postId: string
  titleHash: string
  bodyHash: string
  stampDigest: string
  artifactId: string
  /** 원문 근거(제목 + 본문 조각) digest */
  sourceDigest: string
  personaCode: string
  /** 생활사 계약 한 줄(`lifeContractIdentity`) digest */
  personaCardDigest: string
}
export type SemanticBinding = SemanticBindingParts & { digest: string }

/** 🔴 묶음 digest — 칸 순서를 고정해 조립한다(객체 키 순서에 기대지 않는다) */
export function bindingDigestOf(p: SemanticBindingParts): string {
  return sha([
    SEMANTIC_AUDIT_CONTRACT_VERSION, p.postId, p.titleHash, p.bodyHash, p.stampDigest,
    p.artifactId, p.sourceDigest, p.personaCode, p.personaCardDigest,
  ].join('\u0001'))
}

export function semanticBindingOf(ctx: SemanticAuditContext): SemanticBinding {
  const parts: SemanticBindingParts = {
    postId: ctx.post.id,
    titleHash: sha(ctx.post.title),
    bodyHash: sha(ctx.post.body),
    stampDigest: stampDigestOf(ctx.stamp),
    artifactId: ctx.artifact.artifactId,
    sourceDigest: sha(`${ctx.artifact.sourceTitle}\u0001${ctx.artifact.sourceBody}`),
    personaCode: ctx.persona.code,
    personaCardDigest: sha(lifeContractIdentity(ctx.persona.card)),
  }
  return { ...parts, digest: bindingDigestOf(parts) }
}

// ─────────────────────────────────────────────────────────
// 🔴 요청 — 실제로 나가는 문자열. 원문 근거와 카드가 **반드시** 실린다
// ─────────────────────────────────────────────────────────

export const SEMANTIC_AUDIT_SYSTEM_PROMPT = [
  `[${SEMANTIC_AUDIT_MARK} ${SEMANTIC_AUDIT_PROMPT_VERSION}]`,
  '당신은 30대부터 50대까지 여성들이 모인 커뮤니티에 이미 게시된 글을 사후 감사한다.',
  '입력은 JSON 이다 — "게시글"(실제로 게시된 제목·본문), "원문근거"(이 글의 바탕이 된 원문 조각),',
  '"글쓴이카드"(이 글을 쓴 사람으로 표시된 인물의 생활사). 세 가지를 서로 대조해 아래 셋만 찾는다.',
  '이 감사는 Content Core 발행 전 검수와 같은 아래 실질 변경 계약을 그대로 쓴다. 원문 요약 여부를 검사하지 않는다.',
  ...MATERIAL_CONTRACT_LINES,
  '주체·행동·원인·결과를 바꾸지 않는 정도 부사·강조 부사의 추가는 새 사실이나 왜곡이 아니다.',
  '원문이 이미 같은 주체가 같은 행동을 했다고 명시했다면, 직접·바로·정말 같은 부사를 붙인 것만으로 새 사건·새 행위자·새 사실이라 하지 않는다.',
  '1) unsupportedFacts: 원문근거에도 글쓴이카드에도 없는 구체적 사실(숫자·금액·장소·새 사건·진단 등)을 사실로 지어냈다.',
  '   일반적인 감상·질문·인사·비유·연결·강조와 원문보다 넓고 약한 표현으로의 치환은 구체적 사실이 아니다.',
  '2) lifeContradictions: 게시글의 같은 주어·같은 사실 축에 명시된 값이 글쓴이카드의 생활사와 양립 불가능하다.',
  '   카드에 정보가 없거나 표현이 모호하다는 이유만으로 모순이라 하지 않는다.',
  '3) sourceDistortions: 위 계약의 실질 변경 — 원문근거의 주체·핵심 행동·원인·결과·결론을 실질적으로 뒤집거나, 원문에 없는 결론을 원문이 한 말처럼 옮겼다.',
  '확실한 결함만 배열에 적는다. 허용된 표현이나 결함이 아닌 이유를 배열에 설명하지 않는다.',
  '이 모델 응답은 발행 전 Content Core 결정을 뒤집는 권한이 없는 운영 참고 관측이다.',
  'defect 가 "no"이면 세 배열은 반드시 모두 []이다. 셋 중 하나라도 항목이 있으면 defect 는 반드시 "yes"다.',
  '출력은 JSON 객체 하나뿐이다. 다른 글자를 쓰지 않는다:',
  '{"unsupportedFacts":[],"lifeContradictions":[],"sourceDistortions":[],"defect":"no"}',
  '결함이 있을 때만 해당 배열에 위에서 정의한 claim·why, claim·card, claim·source 객체를 넣고 defect 를 "yes"로 쓴다.',
].join('\n')

/** 🔴 카드에서 프롬프트에 싣는 칸 — 생활사 계약 정본 칸 그대로다(다시 고르지 않는다) */
function cardPayload(card: PersonaLifeContract): Record<string, unknown> {
  return Object.fromEntries(LIFE_CONTRACT_FIELDS.map((k) => [k, card[k] ?? null]))
}

export function buildSemanticAuditRequest(ctx: SemanticAuditContext): { systemPrompt: string; userPayload: string } {
  return {
    systemPrompt: SEMANTIC_AUDIT_SYSTEM_PROMPT,
    userPayload: JSON.stringify({
      게시글: { 제목: ctx.post.title, 본문: ctx.post.body },
      원문근거: { 제목: ctx.artifact.sourceTitle, 본문: ctx.artifact.sourceBody },
      글쓴이카드: cardPayload(ctx.persona.card),
    }),
  }
}

// ─────────────────────────────────────────────────────────
// 🔴 응답 — 모양이 하나라도 어긋나면 "못 읽었다" 다(결코 no 가 아니다)
// ─────────────────────────────────────────────────────────

export type SemanticFindings = {
  unsupportedFacts: { claim: string; why: string }[]
  lifeContradictions: { claim: string; card: string }[]
  sourceDistortions: { claim: string; source: string }[]
}

export type SemanticParse =
  | { ok: true; defect: 'yes' | 'no'; findings: SemanticFindings }
  | { ok: false; reason: string }

const FINDING_KEYS = {
  unsupportedFacts: ['claim', 'why'],
  lifeContradictions: ['claim', 'card'],
  sourceDistortions: ['claim', 'source'],
} as const

export function parseSemanticAuditResponse(raw: string): SemanticParse {
  let v: unknown
  try { v = JSON.parse(raw.trim()) } catch { return { ok: false, reason: '응답이 JSON 이 아니다' } }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, reason: '응답이 객체가 아니다' }
  const o = v as Record<string, unknown>
  const findings: Record<string, Record<string, string>[]> = {}
  for (const [k, fields] of Object.entries(FINDING_KEYS)) {
    const arr = o[k]
    if (!Array.isArray(arr)) return { ok: false, reason: `${k} 가 배열이 아니다` }
    const items: Record<string, string>[] = []
    for (const it of arr) {
      if (it === null || typeof it !== 'object' || Array.isArray(it)) return { ok: false, reason: `${k} 항목이 객체가 아니다` }
      const r = it as Record<string, unknown>
      const item: Record<string, string> = {}
      for (const f of fields) {
        if (typeof r[f] !== 'string') return { ok: false, reason: `${k}.${f} 가 문자열이 아니다` }
        item[f] = r[f] as string
      }
      // 🔴 빈 주장은 발견이 아니다 — 그러나 무시하지도 않는다(모양이 깨진 것이다)
      if (item.claim.trim() === '') return { ok: false, reason: `${k}.claim 이 비었다` }
      items.push(item)
    }
    findings[k] = items
  }
  const any = Object.values(findings).some((a) => a.length > 0)
  if (o.defect !== 'yes' && o.defect !== 'no') return { ok: false, reason: `defect=${String(o.defect)}` }
  /**
   * 🔴 **스스로 모순된 응답은 못 읽은 것이다.** 발견이 있는데 no, 발견이 없는데 yes —
   *    어느 쪽을 믿을지 모르므로 재시도 가능 실패(PARSE_FAILED)다 — no 가 아니다.
   */
  if ((o.defect === 'yes') !== any) return { ok: false, reason: `defect=${o.defect} 인데 발견 ${any ? '있음' : '없음'} — 모순` }
  return { ok: true, defect: any ? 'yes' : 'no', findings: findings as unknown as SemanticFindings }
}

// ─────────────────────────────────────────────────────────
// 🔴 제공사 — 인터페이스 뒤에 둔다. CI 는 가짜 · 운영 유료는 기본 OFF
// ─────────────────────────────────────────────────────────

export type SemanticProviderResult = { ok: true; text: string } | { ok: false; code: string; reason: string }
export type SemanticAuditProvider = {
  /** 🔴 실제로 부르는 모델 — `SEMANTIC_AUDIT_MODEL` 과 다르면 판정하지 않는다 */
  model: string
  complete: (req: { systemPrompt: string; userPayload: string; maxOutputTokens: number; timeoutMs: number }) => Promise<SemanticProviderResult>
}

export type SemanticOutcome = 'measured' | 'retryable' | 'integrity'

/** 예전 note 모양을 읽기 위해 유지한다. v4 신규 판정은 항상 `none`이다. */
export type SemanticConfirmation = 'none' | 'confirmed' | 'unconfirmed' | 'failed'

export type SemanticVerdict = {
  outcome: SemanticOutcome
  /** 🔴 measured 면 yes/no · integrity 면 yes · retryable 이면 null(결함으로 적지 않는다) */
  defect: 'yes' | 'no' | null
  confirmation: SemanticConfirmation
  /** 🔴 비정상 또는 참고 관측의 원인 코드. 유효한 결속 뒤 모델 결과는 차단 권한이 없다. */
  code: string | null
  reasons: string[]
  /** 🔴 무엇에 묶였나 — 문맥을 못 만들었으면 null */
  binding: SemanticBinding | null
  contractVersion: string
  model: string
  promptVersion: string
}

const VERSIONS = { contractVersion: SEMANTIC_AUDIT_CONTRACT_VERSION, model: SEMANTIC_AUDIT_MODEL, promptVersion: SEMANTIC_AUDIT_PROMPT_VERSION }

/** 🔴 재시도 가능 감사 실패 — 결함이 아니다(defect null). 게이트는 저장 경로가 닫는다 */
const retryable = (code: string, reason: string, binding: SemanticBinding | null): SemanticVerdict => ({
  outcome: 'retryable', defect: null, confirmation: 'none', code,
  reasons: [`🟡 의미 감사 결속 확인 실패 ${code} — ${reason}`], binding, ...VERSIONS,
})
/** 🔴 무결성 결함 — 글·도장·artifact·카드가 없거나 결속이 깨졌다 */
const integrity = (code: string, reason: string): SemanticVerdict => ({
  outcome: 'integrity', defect: 'yes', confirmation: 'none', code, reasons: [`🔴 의미 감사 무결성 결함 ${code} — ${reason}`], binding: null, ...VERSIONS,
})

type SemanticRequest = Parameters<SemanticAuditProvider['complete']>[0]
type MeasureOnce = { ok: true; defect: 'yes' | 'no'; reasons: string[] } | { ok: false; code: string; reason: string }

/** 요청 한 번 — 제공사 실패·예외·응답 모양 어긋남도 결속 뒤 참고 관측으로 돌려준다. */
async function measureOnce(provider: SemanticAuditProvider, req: SemanticRequest): Promise<MeasureOnce> {
  let res: SemanticProviderResult
  try {
    res = await provider.complete(req)
  } catch (e) {
    return { ok: false, code: 'PROVIDER_EXCEPTION', reason: e instanceof Error ? e.name : 'unknown' }
  }
  if (!res.ok) return { ok: false, code: res.code, reason: res.reason }
  const p = parseSemanticAuditResponse(res.text)
  if (!p.ok) return { ok: false, code: 'PARSE_FAILED', reason: p.reason }
  return {
    ok: true, defect: p.defect,
    reasons: [
      ...p.findings.unsupportedFacts.map((f) => `근거 없는 사실: ${f.claim} (${f.why})`),
      ...p.findings.lifeContradictions.map((f) => `생활사 모순: ${f.claim} ↔ 카드 ${f.card}`),
      ...p.findings.sourceDistortions.map((f) => `원문 왜곡: ${f.claim} ↔ 원문 ${f.source}`),
    ],
  }
}

/**
 * Content Core가 통과시킨 동일 발행 바이트의 의미를 사후 모델이 다시 차단하지 않는다.
 * 모델 발견·실패는 참고로 남기되, 글·도장·artifact·Persona 결속 실패는 이 함수까지 오지 않는다.
 */
const advisoryNo = (binding: SemanticBinding, code: string | null, reasons: readonly string[]): SemanticVerdict => ({
  outcome: 'measured', defect: 'no', confirmation: 'none', code,
  reasons: reasons.map((r) => `🟡 의미 감사 참고 — ${r}`), binding, ...VERSIONS,
})

/**
 * 🔴 **의미 감사 한 건.** Content Core가 품질 결정의 유일한 권위다.
 *    · 문맥 — 데이터 없음·결속 깨짐 → integrity(yes) · 정본 파일 읽기 실패 → retryable
 *    · 유효한 결속 뒤 모델 발견·제공사 실패·응답 모양 어긋남은 참고다. 확정 결함을 만들지 않는다.
 *    · 요청은 최대 한 번이다. 같은 모델·같은 질문의 확인 호출로 거짓 확신과 비용을 늘리지 않는다.
 */
export async function judgeSemantic(ctxRes: SemanticContextResult, provider: SemanticAuditProvider): Promise<SemanticVerdict> {
  if (!ctxRes.ok) {
    return ctxRes.integrity ? integrity(ctxRes.code, ctxRes.reason) : retryable(ctxRes.code, ctxRes.reason, null)
  }
  const binding = semanticBindingOf(ctxRes.ctx)
  if (provider.model !== SEMANTIC_AUDIT_MODEL) {
    return advisoryNo(binding, 'MODEL_MISMATCH', [`제공사 모델 ${provider.model} ≠ 계약 ${SEMANTIC_AUDIT_MODEL}`])
  }
  // 🔴 얼린 요청 — 관측도 결속된 글·원문·카드 한 벌만 본다.
  const req: SemanticRequest = Object.freeze({
    ...buildSemanticAuditRequest(ctxRes.ctx),
    maxOutputTokens: SEMANTIC_AUDIT_MAX_OUTPUT_TOKENS, timeoutMs: SEMANTIC_AUDIT_TIMEOUT_MS,
  })
  const first = await measureOnce(provider, req)
  if (!first.ok) return advisoryNo(binding, first.code, [`관측 실패 ${first.code} — ${first.reason}`])
  return advisoryNo(binding, first.defect === 'yes' ? 'MODEL_FINDING' : null, first.reasons)
}

// ─────────────────────────────────────────────────────────
// 🔴 합치기 — Content Core 뒤 사후 모델은 참고, 규칙·결속 무결성만 차단
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **합친 결과** — 확정(final)이거나 재시도 가능 실패(retryable)다.
 *    · 규칙 감사 yes → 확정 yes(무결성·안전) — 의미 감사가 실패했어도 규칙이 본 결함은 결함이다
 *    · 의미 감사 integrity → 확정 yes(무결성)
 *    · 문맥 읽기 실패(retryable) → 재시도 가능 실패(결속을 확인하지 못했으므로 닫힘)
 *    · 유효한 결속 뒤 의미 모델 관측은 measured no이며 규칙 판정을 뒤집지 않는다
 */
export type CombinedAudit =
  | { kind: 'final'; verdict: AuditVerdict; semantic: SemanticVerdict }
  | { kind: 'retryable'; rule: AuditVerdict; semantic: SemanticVerdict; code: string; reason: string }

export function combineAuditVerdicts(rule: AuditVerdict, semantic: SemanticVerdict): CombinedAudit {
  if (rule.defect !== 'yes' && semantic.outcome === 'retryable') {
    return { kind: 'retryable', rule, semantic, code: semantic.code ?? 'UNKNOWN', reason: semantic.reasons.join(' · ') }
  }
  const defect = rule.defect === 'yes' || semantic.defect === 'yes' ? 'yes' : 'no'
  return {
    kind: 'final',
    verdict: {
      defect,
      reasons: [...rule.reasons, ...semantic.reasons],
      contractVersion: rule.contractVersion,
      model: `${rule.model}+${semantic.model}`,
      promptVersion: `${rule.promptVersion}+${semantic.promptVersion}`,
      judgedTitleHash: rule.judgedTitleHash,
      judgedBodyHash: rule.judgedBodyHash,
    },
    semantic,
  }
}

/** 🔴 감사 note 의 머리 — 묶음 digest 를 **전부** 남긴다(잘리지 않게 머리에 둔다) */
export function semanticNoteHead(s: SemanticVerdict): string {
  const b = s.binding
  return b === null
    ? `[${s.contractVersion} outcome=${s.outcome} binding=none]`
    : `[${s.contractVersion} outcome=${s.outcome} binding=${b.digest} artifact=${b.artifactId} persona=${b.personaCode} card=${b.personaCardDigest.slice(0, 16)} confirm=${s.confirmation}]`
}
