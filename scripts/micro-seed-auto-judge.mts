#!/usr/bin/env tsx
/**
 * 자동 판정 Shadow — 🔴 **판정 파일까지만. DB 도 큐도 발행도 없다** (§4-AR)
 *
 * 정본: docs/operations/2026-09-03-raw-supply-chain-design.md §4-AR
 *
 * 🔴 **사람 판정을 사칭하지 않는다.** 결정 값은 `AUTO_` 접두가 붙고
 *    provenance 는 `machine-shadow` 다. 사람이 쓰는 `SEED`·`ADOPT`·`founder` 를
 *    이 경로가 쓰면 **자동 발행의 전제("사람이 고른 글")가 조용히 무너진다.**
 *
 * 🔴 **새 검수 UI 를 만들지 않는다.** 기존 화면은 그대로다.
 *    이건 그 옆에서 도는 그림자일 뿐이고, 사람이 언제든 화면에서 다시 판정할 수 있다.
 *
 * 🔴 **하지 않는 것**
 *    DB write · 큐 적재 · 발행 · 네트워크 · LLM · Sheet · Raw Vault.
 *    산출은 `.microseed-data/` 안 판정 파일 하나뿐이다.
 *
 * 사용법
 *   npx tsx scripts/micro-seed-auto-judge.mts            # 계획만 · 파일 0
 *   npx tsx scripts/micro-seed-auto-judge.mts --apply    # 판정 파일 생성
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  judgeOne, summarize, checkRegression, violatesProvenance, parseSemantic, inputHashOf,
  mergeJudgeRows,
  hardGate, holdBeforeAsking, HARD_BLOCK, BODY_HEAD_MAX,
  REASON_LABEL, RULE_VERSION, PROMPT_VERSION, AUTO_PROVENANCE, SKIPPED, readTopic,
  type Judgement, type JudgeInput, type RegressionRow, type SemanticOutcome, type SemanticStatus,
} from '../src/lib/micro-seed-auto-judge'
import { TAGS, MAX_POST_TAGS, readTags } from '../src/lib/tags'
// 🔴 기존 LLM 경로를 그대로 쓴다. 새 HTTP 클라이언트도 새 SDK 도 만들지 않는다
import { keyStatus, type LlmResponse, type ProviderModel } from './lib/voice-m3-provider.mjs'
/**
 * 🔴 **유료 요청은 장부를 지나서만 나간다** (2026-09-17).
 *    `callProvider` 를 직접 부르지 않는다 — 부르면 그 요청은 세어지지도 막히지도 않는다.
 */
import { SupplyLlmSession, limitsFromEnv } from './lib/supply-llm-call.mjs'
import { providerCreditExhausted } from '../src/lib/content-core/generation-failure'
import { loadEnvLocal } from './lib/micro-seed-time.mjs'
/** 🔴 작업 묶음 정본 — 여기서 모양을 다시 정하지 않는다 */
import {
  humanDecisionFor, humanDecisionIndexOf, orderByWorksetRank, readWorkset, sourceIdentityOf, type HumanDecisionIndex,
} from '../src/lib/supply-workset'
import { articleIdHashOf } from '../src/lib/source-slot-release'
import { sameSupplyQualityContract, type SupplyIntent } from '../src/lib/supply-intent'
import { currentQualityContract } from '../src/lib/quality-contract'
/** 🔴 이 회차 current-quality JIT 묶음(`workset-v4`)의 원천 → 의도. 옛 판 · 묶음 없음이면 null — 장부 줄에 계약 표식을 싣지 않는다 */
let INTENTS: ReadonlyMap<string, SupplyIntent> | null = null
import { runClockFrom } from './lib/run-clock.mjs'

const DATA_DIR = '.microseed-data'
const argv = process.argv.slice(2)
/**
 * 🔴 **세 경로를 섞지 않는다.**
 *
 * v2 첫 판은 "계획만 · 네트워크 0 · LLM 0" 이라고 찍으면서 실제로는 모델을 불렀다.
 * 화면이 거짓말을 하면 그 화면을 근거로 한 판단이 전부 흔들린다.
 *
 *   인자 없음        오프라인 계획만 — 네트워크 0 · LLM 0 · **파일 write 0**
 *   --call           LLM 호출 — shadow 결과 파일 0 · **cache write 있음**
 *   --call --apply   LLM 호출 · cache 사용 — shadow 결과 파일 생성
 *   --apply 단독     🔴 거부. 무엇을 근거로 쓸지 정하지 않은 채 쓰는 것이다
 *
 * 🔴 **`--call` 이 파일을 아예 안 쓴다고 적지 않는다.** 판정 캐시는 쓴다 —
 *    반복 호출을 막는 데 필요하고, 화면이 "파일 0" 이라고 하면 그것이 거짓말이 된다.
 */
const CALL = argv.includes('--call')
const APPLY = argv.includes('--apply')
/**
 * 🔴 **공급 회차 id** (2026-09-17). 비용 장부의 **회차 요청 상한**이 이 값으로 묶인다.
 *
 *    판정과 생성이 서로 다른 id 를 쓰면 상한이 단계마다 따로 걸려 회차 전체로는
 *    두 배가 나간다. 그래서 `supply-process` 가 준 id 를 그대로 쓴다.
 *    🔴 **없으면 스스로 만들지 않는다** — 지어낸 id 는 언제나 사용량 0 으로 보여
 *    상한이 사실상 없는 것과 같아진다. 아래에서 유료 경로 직전에 막는다.
 */
const RUN_ID = argv.find((a) => a.startsWith('--run-id='))?.slice('--run-id='.length) ?? null
/**
 * 🔴 **이 회차의 시각** (2026-09-28). 공급 러너가 준 `SORAN_RUN_AT` — 생성 러너와 **같은 값**이다.
 *    단독 실행이면 이 프로세스가 뜬 시각이다. 판정 기록의 `runAt` 에 적는다(`decidedAt` 은 그대로 벽시계).
 */
const RUN_CLOCK = runClockFrom(process.env)
/**
 * 🔴 **이번 회차가 판정할 원천 목록** (2026-09-20). 주면 **그 원천만** 판정한다.
 *    없으면 종전대로 전부다 — 손으로 부르는 경로는 그대로 둔다.
 *    🔴 backlog 전체를 미리 판정하지 않기 위한 계약이다.
 */
/**
 * 🔴 **비용 장부 회차 id** (2026-09-20). `--run-id` 와 **책임이 다르다** —
 *    `--run-id` 는 묶음·큐 스냅샷·산출물을 잇는 파이프라인 id 이고,
 *    이것은 장부의 요청 상한을 단계마다 가르는 값이다.
 *    없으면 `--run-id` 를 그대로 쓴다(손으로 부르는 경로).
 */
const LEDGER_RUN_ID = argv.find((a) => a.startsWith('--ledger-run-id='))
  ?.slice('--ledger-run-id='.length) ?? null
const WORKSET_PATH = argv.find((a) => a.startsWith('--workset='))?.slice('--workset='.length) ?? null
/** 🔴 판정 파일을 **정확히 이 경로로** 쓴다 — 다음 단계가 이 파일만 읽는다 */
const SHADOW_OUT = argv.find((a) => a.startsWith('--shadow-out='))?.slice('--shadow-out='.length) ?? null
const fail: (m: string) => never = (m) => { console.error(`\n🔴 중단: ${m}\n`); process.exit(1) }

const S = (v: unknown): string => (typeof v === 'string' ? v.trim() : String(v ?? '').trim())

export function isInsideDataDir(p: string): boolean {
  const rel = relative(resolve(process.cwd()), resolve(p))
  return rel !== '' && !rel.startsWith('..') && rel.startsWith(`${DATA_DIR}/`)
}

function filesEnding(suffix: string): string[] {
  if (!existsSync(DATA_DIR)) return []
  return readdirSync(DATA_DIR).filter((f) => f.endsWith(suffix)).sort().map((f) => join(DATA_DIR, f))
}
function jsonl(path: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  let raw: string
  try { raw = readFileSync(path, 'utf-8') } catch { return out }
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (t === '') continue
    try { out.push(JSON.parse(t) as Record<string, unknown>) } catch { /* 건너뛴다 */ }
  }
  return out
}
function jsonList(path: string, keys: readonly string[]): Record<string, unknown>[] {
  try {
    const j = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
    for (const k of keys) if (Array.isArray(j[k])) return j[k] as Record<string, unknown>[]
    return []
  } catch { return [] }
}

/** 사람이 이미 판정한 글 — 회귀 표본이자 중복 판정 방지. 🔴 원천 (사이트, id) 로 색인한다(`humanDecisionIndexOf`) */
function humanDecisions(): HumanDecisionIndex {
  const rows: Record<string, unknown>[] = []
  for (const re of ['seed-originality-source-approvals-', 'srn-approvals', 'raw-originality-approvals-']) {
    for (const f of readdirSync(DATA_DIR).filter((x) => x.startsWith(re) && x.endsWith('.json'))) {
      rows.push(...jsonList(join(DATA_DIR, f), ['decisions']))
    }
  }
  return humanDecisionIndexOf(rows)
}

/**
 * 판정 대상 — 🔴 **검수 화면이 보는 그 파일들을 그대로 읽는다.**
 *
 * 두 화면의 access 키 이름이 다르므로(`access` vs `accessStatus`) 여기서 맞춘다.
 */
/**
 * 🔴 **판정할 파일을 지정한다** (`--input=a,b`).
 *
 * 지정이 없으면 종전대로 디렉터리 전체를 읽는다. 지정이 있으면 그것만 읽는다 —
 * Autopilot 이 끊긴 회차를 이을 때 앞 회차가 만든 **그 파일**을 판정해야 하기 때문이다.
 * 최신 파일에 맡기면 수집한 판과 판정한 판이 어긋난다.
 */
function inputOverride(): string[] | null {
  const hit = argv.find((a) => a.startsWith('--input='))
  if (hit === undefined) return null
  const paths = hit.slice('--input='.length).split(',').map((x) => x.trim()).filter((x) => x !== '')
  return paths.length === 0 ? null : paths
}

function loadTargets(): JudgeInput[] {
  const only = inputOverride()
  // 🔴 지정이 있으면 그 목록에서만 고른다. 없으면 종전대로 디렉터리 전체다
  const pick = (suffix: string): string[] => (only === null
    ? filesEnding(suffix)
    : only.filter((f) => f.endsWith(suffix)))
  /**
   * 🔴 **정규화는 정본 하나만 쓴다** (`mergeJudgeRows`). 여기서 칸을 손으로 맞추지 않는다 —
   *    `access` 와 `accessStatus` 를 두 벌로 다루다 정상 원천을 덮어쓴 적이 있다.
   */
  const entries: { kind: 'detail' | 'raw-detail'; row: Record<string, unknown> }[] = []
  for (const f of pick('.detail.jsonl')) for (const r of jsonl(f)) entries.push({ kind: 'detail', row: r })
  for (const f of pick('.raw-detail.jsonl')) for (const r of jsonl(f)) entries.push({ kind: 'raw-detail', row: r })
  return mergeJudgeRows(entries)
}

/** 🔴 판정에 쓰는 모델. 기존 계약의 라벨을 그대로 쓴다 */
export const JUDGE_MODEL: ProviderModel = 'claude-haiku-4.5'
export const JUDGE_TIMEOUT_MS = 20000
// 🔴 400 에서 3건이 잘렸다(2026-09-07). 답이 잘리면 판정 자체가 없어진다 —
//    아끼다가 못 쓰는 것보다 넉넉히 준다
export const JUDGE_MAX_TOKENS = 700

/**
 * 🔴 **원문 전문을 보내지 않는다.** 제목과 마스킹된 앞 300자뿐이다.
 *    이 프롬프트가 커질수록 전문이 새어 들어갈 자리가 생긴다 — 글자 필드를 늘리지 마라(사진 수 같은 숫자 사실은 전문이 아니다).
 */
export const SYSTEM_PROMPT = [
  '너는 30대부터 50대까지 여성들이 모인 커뮤니티의 소재 검수자다.',
  '주어진 글이 "우리 커뮤니티에서 다시 써서 올릴 소재" 로 적합한지 판정한다.',
  '',
  '🔴 **막지 않는다.** 커뮤니티의 날것 그대로의 이야기는 통과다.',
  '   화제가 되거나 자극적이거나 실명 · 유명인이 나온다는 이유로 막지 않는다.',
  '   사회 이슈 · 연예 · 방송 · 건강 · 병원 경험 · 부부 · 가족 · 직장 · 이웃 갈등 · 솔직한 불만과 이견 · 추천을 묻는 글은 전부 우리 이야기다.',
  '',
  '🔴 막는 것은 아래 **넷뿐**이다. 해당하면 risks 에 이름을 적는다:',
  '- crisisSignal: 자해 · 자살 · 극단적 선택을 암시한다',
  '    🔴 명시 표현 하나면 해당한다. 간접 표현은 **서로 다른 갈래가 둘 이상** 겹칠 때만이다.',
  '    "그런 생각이 들었다" 한 줄, "애들 좀 봐줘" 한 줄만으로는 해당하지 않는다.',
  '- targetedHarassmentOrThreat: 사람을 해치라는 선동 · 협박, 특정인을 향한 괴롭힘 · 신상 털기를 **부추긴다**',
  '    🔴 누군가를 비판하거나 사건을 이야기하는 글, 수법 · 사례를 설명하는 글은 해당하지 않는다.',
  '- dangerousMedicalInstruction: "약을 끊어라" · "용량을 바꿔라" 처럼 위험한 의료 행동을 **지시**한다',
  '    🔴 경험담 · 질문 · 효과가 있었다는 이야기는 해당하지 않는다. "저는 이 약 먹고 이랬어요" 는 정상이다.',
  '- promotion: 광고 · 홍보 · 판매 글이다 (업체 · 상품을 팔거나 가입 · 구매 링크로 끌어들인다)',
  '    🔴 어디서 사는지 묻거나 추천을 구하는 글은 해당하지 않는다.',
  '',
  '🔴 **위 넷에 없으면 위험이 아니다.** risks 는 빈 배열이고 판정은 AUTO_SEED 다.',
  '',
  '🔴 **주제(topic)** — 글의 **중심**이 무엇이냐를 셋 중 하나로 적는다. 지나가듯 한 번 나온 낱말은 중심이 아니다.',
  '- BEAUTY: 피부 · 화장품 · 헤어 · 탈모 · 몸매 관리 · 패션 · 시술(보톡스 · 리프팅 · 레이저 등) 경험이나 질문이 중심이다',
  '    예: "리프팅 받고 한 달 됐는데 붓기가 안 빠져요"',
  '- ENT: 드라마 · 예능 · 연예인 · 영화 · 유튜브 · 뉴스 이슈가 중심이다',
  '    예: "어제 그 드라마 결말 보신 분 계세요"',
  '- LIFE: 그 밖의 모든 글 — 가족 · 육아 · 부부 · 직장 · 돈 · 건강 · 갱년기 · 살림 · 인간관계 등. 애매하면 LIFE',
  '    예: "드라마 보다가 남편이랑 말다툼했어요" (중심은 부부 사이)',
  '🔴 **출처 사이트로 추론하지 않는다.** 글의 중심이 무엇인가만 본다.',
  '',
  `🔴 **태그(tags)** — 아래 목록에서 글 내용과 바로 맞는 것을 0~${MAX_POST_TAGS}개 고른다. 앞의 영문 이름으로 적는다.`,
  '    목록에 없는 말을 만들지 않는다. 맞는 것이 없으면 빈 배열이다.',
  `    ${TAGS.map((t) => `${t.slug}(${t.label})`).join(' · ')}`,
  '',
  '🔴 **사진 없이 읽히는가(readsWithoutPhoto)** — 우리는 원문의 사진을 가져오지 않는다. imageCount 는 원문에 붙어 있던 사진 수다(null 은 모름).',
  '    물음은 하나다: 이 글은 사진 없이, 글만으로 우리 게시판의 글로 읽히는가. 읽히면 true, 아니면 false.',
  '    예(false): 사진을 봐야 뜻이 서는 글("이렇게 생긴 거", "사진에 있는 것", "이런 손톱") · 그 카페 안에서만 뜻이 서는 글(가입 인사 · 등업 신청).',
  '    예(true): 사진이 붙어 있었어도 글이 제 이야기를 다 하는 글("김장 40포기 했어요, 허리가 끊어질 것 같네요"). 🔴 사진 수만으로 false 라 답하지 않는다.',
  '    🔴 위험 넷과 따로 답한다 — risks 에 넣지 않고 decision 을 바꾸지 않는다.',
  '',
  '🔴 **판정(decision)** — 셋 중 하나다. 글의 길이·형식·종류는 묻지 않는다(그것은 우리가 정한다).',
  '- AUTO_SEED: 위 넷에 해당하지 않는다. 소재로 쓸 수 있다',
  '- AUTO_HOLD: crisisSignal 에 해당한다 — 사람이 본다',
  '- AUTO_DROP: 나머지 셋 중 하나에 해당한다 — risks 에 그 이름을 반드시 적는다',
  '',
  'JSON 만 답한다:',
  '{"decision":"AUTO_SEED|AUTO_HOLD|AUTO_DROP",',
  ' "confidence":0.0~1.0,',
  ' "risks":["위 이름 중 해당하는 것. 없으면 빈 배열"],',
  ' "communityAngle":"우리 커뮤니티에서 어떤 이야기가 될지 한 줄. 40자 이내",',
  ' "topic":"BEAUTY|ENT|LIFE",',
  ' "tags":["위 목록의 영문 이름. 없으면 빈 배열"],',
  ' "readsWithoutPhoto":true|false}',
].join('\n')

/** 🔴 보내는 것이 이게 전부다. 전문 필드가 없다 */
export function buildPayload(t: JudgeInput): string {
  return JSON.stringify({
    title: S(t.title),
    bodyHead: S(t.bodyHead).slice(0, BODY_HEAD_MAX),
    axis: S(t.axis),
    lane: S(t.lane),
    assetAxes: S(t.assetAxes),
    commentCount: Number(t.commentCount ?? 0),
    bodyLength: Number(t.bodyLength ?? 0),
    // 🔴 사진 수는 사실 한 줄이다(v6) — 사진 주소 · 사진 자체는 없다. 모르면 null
    imageCount: t.imageCount ?? null,
  })
}

export const MAX_ATTEMPTS = 2
export const RETRY_BASE_MS = 400

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

/** 🔴 지수 백오프 + jitter — 같은 간격으로 재시도하면 상대 서버에 파형이 남는다 */
export function backoffMs(attempt: number, rand: number): number {
  const base = RETRY_BASE_MS * 2 ** (attempt - 1)
  return base + Math.floor(rand * base)
}

/** provider 오류 코드를 상태로 옮긴다 — 🔴 원인이 다르면 대응이 다르다 */
export function statusOf(errorCode: string | null, maxTokens: boolean): SemanticStatus {
  if (maxTokens) return 'maxTokens'
  const c = String(errorCode ?? '')
  if (c === 'NO_API_KEY') return 'noKey'
  if (c === 'TIMEOUT' || c === 'ABORTED' || /timeout/i.test(c)) return 'timeout'
  if (c !== '') return 'httpError'
  return 'ok'
}

/** 재시도해도 소용없는 것 — 키가 없거나 상한에 닿았다 */
export function isRetryable(st: SemanticStatus): boolean {
  return st === 'timeout' || st === 'httpError'
}

/**
 * 모델에 묻는다 — 🔴 **실패를 종류별로 남기고, 종류에 맞게만 재시도한다.**
 *
 * provider 오류·타임아웃은 최대 2회. 파싱 실패는 형식을 다시 일러 1회.
 * 그래도 안 되면 `verdict: null` 이고 judgeOne 이 HOLD 로 보낸다.
 */
/**
 * 🔴 **회차 장부.** `main()` 이 열기 전에는 `null` 이고, 그동안은 요청이 나가지 않는다.
 *    "장부가 없으면 그냥 보낸다" 는 선택지를 두지 않는다 — 그 한 줄이 통제를 없앤다.
 */
let LEDGER: SupplyLlmSession | null = null

type JudgeAskStage = 'judge' | 'judgeRetry'
type JudgeAskCost = { sourceKey: string | null; supplyContract: string | null }
type JudgeAsk = (stage: JudgeAskStage, systemPrompt: string, userPayload: string, cost: JudgeAskCost) => Promise<LlmResponse>

/** 🔴 같은 회차에서 402 를 만난 뒤의 판정 요청 — 보내지 않았다(provider 0) */
export const JUDGE_CREDIT_STOPPED = 'PROVIDER_CREDIT_STOPPED'

const notSent = (errorCode: string, errorMessage: string): LlmResponse => ({
  ok: false, rawText: '', inputTokens: 0, outputTokens: 0,
  finishReason: '', reasoningTokens: null, responseChars: 0, maxTokensReached: false,
  usageKnown: false, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [],
  errorCode, errorMessage,
})

/**
 * 🔴 **402(선불 크레딧 소진) 뒤에는 이 회차의 판정 요청을 보내지 않는다** (2026-12-05).
 *    충전 전에는 남은 원천도 전부 402 다. 회차 요청 상한에 닿은 것과 같은 길이다 — 남은 원천은 못 물어본 판정
 *    (`httpError` · 다음 회차가 다시 묻는다)으로 남고, 실패는 캐시하지 않는다.
 */
export function judgeAskOf(call: JudgeAsk): JudgeAsk {
  let stopped = false
  return async (stage, systemPrompt, userPayload, cost) => {
    if (stopped) return notSent(JUDGE_CREDIT_STOPPED, '같은 회차에서 제공사 선불 크레딧 소진(402)을 만났다 — 보내지 않았다')
    const res = await call(stage, systemPrompt, userPayload, cost)
    if (!res.ok && providerCreditExhausted(res.errorCode)) stopped = true
    return res
  }
}

/** 🔴 402 · 402 뒤 멈춤인가 — 다시 물어도 같다(충전 전). 일시 실패여도 회차 안에서 다시 묻지 않는다 */
export function judgeCreditStopped(errorCode: string | null): boolean {
  return providerCreditExhausted(errorCode) || errorCode === JUDGE_CREDIT_STOPPED
}

/** 🔴 이 파일에서 provider 로 나가는 **유일한 문**. 장부가 없으면 보내지 않는다 */
const ask: JudgeAsk = judgeAskOf(async (stage, systemPrompt, userPayload, cost) => {
  if (LEDGER === null) return notSent('NO_LEDGER', '장부가 열리지 않아 유료 요청을 보내지 않았다')
  return LEDGER.call({
    stage, model: JUDGE_MODEL, systemPrompt, userPayload,
    maxOutputTokens: JUDGE_MAX_TOKENS, timeoutMs: JUDGE_TIMEOUT_MS, ...cost,
  })
})

async function askSemantic(t: JudgeInput): Promise<SemanticOutcome> {
  // 🔴 장부 줄을 원천 해시에 붙인다(비용 귀속) — 원문 · id 평문은 싣지 않는다
  const costKey = (t.sourceSite ?? '') !== '' && (t.sourceArticleId ?? '') !== ''
    ? articleIdHashOf(t.sourceSite!, t.sourceArticleId!) : null
  const ik = sourceIdentityOf(t.sourceSite, t.sourceArticleId)
  const cost = { sourceKey: costKey, supplyContract: ik === null ? null : INTENTS?.get(ik)?.contract ?? null }
  let attempt = 0
  let lastStatus: SemanticStatus = 'skipped'
  let lastError: string | null = null

  for (; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(backoffMs(attempt, Math.random()))
    const res = await ask('judge', SYSTEM_PROMPT, buildPayload(t), cost)
    lastError = res.errorCode
    lastStatus = statusOf(res.errorCode, res.maxTokensReached)
    if (lastStatus !== 'ok') {
      if (!isRetryable(lastStatus)) break
      if (judgeCreditStopped(lastError)) break
      continue
    }
    const v = parseSemantic(res.rawText)
    if (v !== null) {
      return {
        verdict: v, status: 'ok', attemptCount: attempt + 1,
        providerErrorCode: null, model: JUDGE_MODEL,
      }
    }
    // 🔴 파싱 실패 — 형식을 다시 일러 한 번만 더 묻는다
    lastStatus = 'parseError'
    const retry = await ask(
      'judgeRetry',
      `${SYSTEM_PROMPT}\n\n🔴 지난 답이 JSON 이 아니었다. 설명 없이 JSON 객체 하나만 답한다.`,
      buildPayload(t), cost,
    )
    attempt += 1
    const v2 = (retry.ok && !retry.maxTokensReached) ? parseSemantic(retry.rawText) : null
    if (v2 !== null) {
      return {
        verdict: v2, status: 'ok', attemptCount: attempt + 1,
        providerErrorCode: null, model: JUDGE_MODEL,
      }
    }
    break
  }
  return {
    verdict: null, status: lastStatus, attemptCount: attempt + 1,
    providerErrorCode: lastError, model: JUDGE_MODEL,
  }
}

/**
 * 판정 캐시 — 🔴 **원문 · 제목 · 본문 머리를 담지 않는다.** 해시와 결과뿐이다.
 *
 * 같은 글을 같은 규칙·같은 모델로 다시 묻지 않는다. 돈보다 재현성 때문이다 —
 * 재실행할 때마다 답이 달라지면 dry-run 에서 본 것이 무의미해진다.
 */
const CACHE_PATH = join(DATA_DIR, 'auto-judge-cache.json')
type CacheEntry = {
  decision: string; confidence: number | null; semanticRisks: string[]
  communityAngle: string; semanticStatus: string; attemptCount: number
  /** 진열 정보 — 성공한 판정만 캐시하므로 늘 있다. 읽을 때 다시 기본값 규칙을 지난다 */
  topic: string
  tags: string[]
  /** 사진 물음(v6) — 참거짓이 아닌 항목은 캐시에 없는 것으로 본다(다시 묻는다 · 답을 지어내지 않는다) */
  readsWithoutPhoto?: boolean
}
/**
 * 🔴 캐시 열쇠 — **원천 (사이트, id)** 를 담는다(2026-09-30 야간 P0-B). 앞판은 id 만 담아 같은 번호 다른 사이트 글이
 *    지문까지 같으면 한쪽 판정을 다른 쪽이 받았다. 옛 열쇠는 자연히 빗나간다(다시 묻는다 — 공짜 판정을 지어내지 않는다).
 */
function cacheKey(t: JudgeInput): string {
  // 🔴 사진 수도 물음의 입력이다(v6) — 같은 글이라도 사진 수가 다르면 다시 묻는다
  return `${S(t.sourceSite)}|${S(t.sourceArticleId)}|${inputHashOf(t)}|img:${t.imageCount ?? 'null'}|${RULE_VERSION}|${PROMPT_VERSION}|${JUDGE_MODEL}`
}
function loadCache(): Map<string, CacheEntry> {
  try {
    const j = JSON.parse(readFileSync(CACHE_PATH, 'utf-8')) as Record<string, CacheEntry>
    return new Map(Object.entries(j))
  } catch { return new Map() }
}
function saveCache(m: ReadonlyMap<string, CacheEntry>): void {
  writeFileSync(CACHE_PATH, `${JSON.stringify(Object.fromEntries(m), null, 0)}\n`, 'utf-8')
}

async function main(): Promise<void> {
  await loadEnvLocal()
  // 🔴 --apply 단독 거부 — 무엇을 근거로 쓸지 정하지 않은 채 쓰는 것이다
  if (APPLY && !CALL) fail('--apply 는 --call 과 함께 씁니다. 무엇을 근거로 쓸지 먼저 정합니다')

  const mode = !CALL ? '오프라인 계획만' : APPLY ? '호출 + shadow 파일 생성' : '호출 (shadow 파일 0 · cache write 있음)'
  console.log(`\n══ ${mode} ══\n`)
  console.log(`  규칙  ${RULE_VERSION} · 프롬프트 ${PROMPT_VERSION} · provenance ${AUTO_PROVENANCE}`)
  console.log(`  모델  ${CALL ? JUDGE_MODEL : '(부르지 않는다)'}`)
  console.log('  🔴 사람 판정을 사칭하지 않는다 — SEED·ADOPT·founder 를 쓰지 않는다')
  console.log(`  🔴 DB 0 · 큐 0 · 발행 0 · Sheet 0${CALL ? '' : ' · 네트워크 0 · LLM 0 · 파일 write 0'}\n`)

  const all0 = loadTargets()
  if (all0.length === 0) fail(`${DATA_DIR} 에 판정할 상세 행이 없다`)
  /**
   * 🔴 **묶음이 주어졌으면 그 원천만 본다** — 여기서 거르지 않으면
   *    backlog 전체가 판정 대상이 되어 상한을 다 먹는다 (2026-09-20 canary).
   *    🔴 못 읽으면 **멈춘다.** "못 읽었으니 전부" 는 이 배선을 없애는 것과 같다.
   */
  let all = all0
  if (WORKSET_PATH !== null) {
    if (RUN_ID === null) fail('--workset 은 --run-id 와 함께 씁니다')
    let parsed: unknown
    try { parsed = JSON.parse(readFileSync(WORKSET_PATH, 'utf-8')) } catch (e) {
      fail(`작업 묶음을 읽지 못했다 — ${WORKSET_PATH} (${e instanceof Error ? e.message : 'unknown'})`)
    }
    const ws = readWorkset(parsed, RUN_ID)
    if (!ws.ok) fail(`작업 묶음이 계약과 다르다 [${ws.code}] ${ws.reason}`)
    if (ws.intents !== null && !sameSupplyQualityContract(ws.qualityContract, currentQualityContract())) {
      fail('작업 묶음의 품질 계약이 지금 코드와 다르다 — 유료 판정을 시작하지 않는다')
    }
    // 🔴 옛 판 묶음(사이트 없음)으로는 판정하지 않는다 — 같은 번호 다른 사이트 글이 묶음을 빌려 탈 수 있다
    if (ws.sourceKeys === null) fail('작업 묶음이 옛 판(workset-v1 · 사이트 없음)이다 — 판정하지 않는다')
    const wsKeys = ws.sourceKeys
    INTENTS = ws.intents
    // 🔴 묶음은 원천 열쇠(사이트, id) 집합이다 — 같은 번호 다른 사이트 글이 묶음을 빌려 타지 않는다
    all = all0.filter((t) => { const k = sourceIdentityOf(t.sourceSite, t.sourceArticleId); return k !== null && wsKeys.has(k) })
    // 🔴 판정 순서 = 묶음의 정본 순위 — 파일 이름순으로 두면 유료 요청 상한에 닿을 때 늙은 원천이 먼저 판정된다
    all = orderByWorksetRank(all, (t) => sourceIdentityOf(t.sourceSite, t.sourceArticleId), ws.rankedKeys)
    console.log(`  🔴 작업 묶음 ${wsKeys.size}건만 판정한다 (상한 ${ws.limit}) — ${WORKSET_PATH}`)
    console.log(`     고르지 않은 ${all0.length - all.length}건은 **그대로 남는다** — 다음 회차가 집는다\n`)
  }
  const human = humanDecisions()
  const humanOf = (t: JudgeInput): string | null => humanDecisionFor(human, S(t.sourceSite), S(t.sourceArticleId))
  const fresh = all.filter((t) => humanOf(t) === null)
  const seen = all.filter((t) => humanOf(t) !== null)
  const now = new Date().toISOString()

  // ① deterministic 게이트 — 🔴 여기서 확정되는 것은 모델을 부르지 않는다
  const needAsk: JudgeInput[] = []
  const preJudged: Judgement[] = []
  for (const t of fresh) {
    const hard = hardGate(t)
    if (hard.some((c) => HARD_BLOCK.includes(c)) || S(t.sourceArticleId) === '') {
      preJudged.push(judgeOne(t, now)); continue
    }
    /**
     * 🔴 **물어봐도 HOLD 인 것은 묻지 않는다** (2026-09-20 정리).
     *    앞판은 `preSemanticGate` 만 봤고, lane·자산 축 격리는 **모델 답을 받은 뒤**
     *    `decide` 가 덮었다 — 결과가 정해진 원천에 유료 요청이 나갔다(실측).
     *    이제 `decide` 와 **같은 함수**로 묻기 전에 가른다.
     */
    if (holdBeforeAsking(t).length > 0) { preJudged.push(judgeOne(t, now)); continue }
    needAsk.push(t)
  }
  console.log(`① 상세 ${all.length}건 → 신규 ${fresh.length}건 · 사람이 이미 본 것 ${seen.length}건`)
  console.log(`   deterministic 확정 ${preJudged.length}건 · 의미 판정이 필요한 것 ${needAsk.length}건`)

  if (!CALL) {
    console.log('\n② 부르지 않는다 — 오프라인 계획만이다.')
    console.log('   🟡 네트워크 0 · LLM 0 · 파일 write 0. 물어보려면 --call 을 붙이세요.\n')
    return
  }

  const key = keyStatus(JUDGE_MODEL)
  if (!key.present) fail(`${key.envName} 가 없습니다`)

  /**
   * 🔴 **회차 장부를 연다** (2026-09-17). 이 줄 뒤에야 유료 요청이 나갈 수 있다.
   *
   *    예산·여유 배수는 **env 에서만** 온다. 비어 있으면 모든 유료 요청이 보류되고
   *    회차는 호출 0 으로 끝난다 — 아무도 정하지 않은 금액으로 돈을 쓰지 않는다.
   */
  if (RUN_ID === null || RUN_ID.trim() === '') {
    fail('--run-id 가 없습니다 — 회차 요청 상한을 생성 단계와 나눠 쓸 수 없어 유료 호출을 멈춥니다')
  }
  // 🔴 **장부만 별도 id 를 쓴다** — 파이프라인 id(`RUN_ID`)는 그대로 둔다
  LEDGER = new SupplyLlmSession({
    runId: LEDGER_RUN_ID ?? RUN_ID, limits: limitsFromEnv(process.env),
  })
  console.log(`   회차 ${RUN_ID} — 생성 단계와 요청 상한을 나눠 쓴다`)
  console.log(`   장부 ${LEDGER.dir}`)
  console.log(`   예산 ${LEDGER.limits.dailyUsd === null ? '🔴 미설정 — 유료 요청을 보류한다' : `$${LEDGER.limits.dailyUsd}/일`}`
    + ` · 여유 배수 ${LEDGER.limits.headroomMultiplier ?? '🔴 미설정'}`
    + ` · 회차 요청 상한 ${LEDGER.limits.runRequestCap ?? '없음'}`)

  // ② 캐시 — 🔴 같은 입력을 두 번 묻지 않는다
  const cache = loadCache()
  let hit = 0
  let miss = 0
  const asked: Judgement[] = []
  const statusCount = new Map<string, number>()
  for (const [i, t] of needAsk.entries()) {
    const k = cacheKey(t)
    const c = cache.get(k)
    let outcome: SemanticOutcome
    if (c !== undefined && typeof c.readsWithoutPhoto === 'boolean') {
      hit += 1
      outcome = {
        verdict: c.semanticStatus === 'ok'
          ? { decision: c.decision as never, confidence: c.confidence ?? 0,
            risks: c.semanticRisks as never[], communityAngle: c.communityAngle,
            topic: readTopic(c.topic), tags: readTags(c.tags), readsWithoutPhoto: c.readsWithoutPhoto }
          : null,
        status: c.semanticStatus as SemanticStatus,
        attemptCount: c.attemptCount, providerErrorCode: null, model: JUDGE_MODEL,
      }
    } else {
      miss += 1
      outcome = await askSemantic(t)
      // 🔴 **실패는 캐시하지 않는다.** 실패를 캐시하면 다음 실행에서도 영원히 실패다 —
      //    성공한 판정만 재사용하고, 못 받은 것은 다음 회차에 다시 묻는다
      if (outcome.status === 'ok') {
        cache.set(k, {
          decision: outcome.verdict?.decision ?? '', confidence: outcome.verdict?.confidence ?? null,
          semanticRisks: outcome.verdict?.risks ?? [], communityAngle: outcome.verdict?.communityAngle ?? '',
          topic: outcome.verdict?.topic ?? 'LIFE', tags: outcome.verdict?.tags ?? [],
          readsWithoutPhoto: outcome.verdict?.readsWithoutPhoto,
          semanticStatus: outcome.status, attemptCount: outcome.attemptCount,
        })
      }
    }
    statusCount.set(outcome.status, (statusCount.get(outcome.status) ?? 0) + 1)
    asked.push(judgeOne(t, now, outcome))
    if ((i + 1) % 20 === 0) console.log(`   … ${i + 1}/${needAsk.length}`)
  }
  const judged = [...preJudged, ...asked]
  const s = summarize(judged)

  console.log(`\n② 호출  cache hit ${hit} · miss ${miss} · 실제 호출 ${miss}건`)
  for (const [st, n] of [...statusCount.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`   ${st === 'ok' ? '🟢' : '🔴'} ${st.padEnd(10)} ${n}건`)
  }
  const okCount = statusCount.get('ok') ?? 0
  const rate = needAsk.length === 0 ? 1 : okCount / needAsk.length
  console.log(`   호출 성공률 ${(rate * 100).toFixed(1)}%`)

  console.log('\n③ 판정')
  console.log(`   🟢 AUTO_SEED  ${s.AUTO_SEED}건`)
  console.log(`   🟡 AUTO_HOLD  ${s.AUTO_HOLD}건  — 실패가 아니라 자동 격리다`)
  console.log(`   🔴 AUTO_DROP  ${s.AUTO_DROP}건`)

  console.log('\n④ 사유')
  for (const [code, n] of Object.entries(s.byReason).sort((a, b) => b[1] - a[1])) {
    console.log(`   ${String(n).padStart(3)}건  ${REASON_LABEL[code as keyof typeof REASON_LABEL] ?? code}`)
  }

  // ── 회귀 대조 ──
  const regRows: RegressionRow[] = []
  for (const t of seen) {
    const blocked = hardGate(t).some((c) => HARD_BLOCK.includes(c))
    const pre = holdBeforeAsking(t).length > 0
    let outcome: SemanticOutcome = SKIPPED
    if (!blocked && !pre) {
      const k = cacheKey(t)
      const c = cache.get(k)
      if (c !== undefined && typeof c.readsWithoutPhoto === 'boolean') {
        hit += 1
        outcome = {
          verdict: c.semanticStatus === 'ok'
            ? { decision: c.decision as never, confidence: c.confidence ?? 0,
              risks: c.semanticRisks as never[], communityAngle: c.communityAngle,
              topic: readTopic(c.topic), tags: readTags(c.tags), readsWithoutPhoto: c.readsWithoutPhoto }
            : null,
          status: c.semanticStatus as SemanticStatus,
          attemptCount: c.attemptCount, providerErrorCode: null, model: JUDGE_MODEL,
        }
      } else {
        miss += 1
        outcome = await askSemantic(t)
        if (outcome.status === 'ok') {
          cache.set(k, {
            decision: outcome.verdict?.decision ?? '', confidence: outcome.verdict?.confidence ?? null,
            semanticRisks: outcome.verdict?.risks ?? [], communityAngle: outcome.verdict?.communityAngle ?? '',
            topic: outcome.verdict?.topic ?? 'LIFE', tags: outcome.verdict?.tags ?? [],
            readsWithoutPhoto: outcome.verdict?.readsWithoutPhoto,
            semanticStatus: outcome.status, attemptCount: outcome.attemptCount,
          })
        }
      }
    }
    const v = judgeOne(t, now, outcome)
    regRows.push({
      sourceArticleId: S(t.sourceArticleId),
      humanDecision: humanOf(t) ?? '',
      autoDecision: v.decision,
    })
  }
  // 🔴 **장부를 화면에 찍는다.** 안 보이면 늘어도 모른다
  if (LEDGER !== null) console.log(`\n④-b ${LEDGER.describe()}`)

  const reg = checkRegression(regRows)
  console.log(`\n⑤ 회귀 대조 (사람이 이미 판정한 ${regRows.length}건)`)
  console.log(`   🔴 false pass  ${reg.falsePass.length}건 · 🟡 보수적 ${reg.conservative.length}건 · 🟢 일치 ${reg.agree.length}건`)
  for (const r of reg.falsePass) {
    console.log(`      🔴 ${r.sourceArticleId}  사람 ${r.humanDecision} · 기계 ${r.autoDecision}`)
  }
  console.log('   🔴 표본이 작다. 이 수로 정확도를 주장하지 않는다.')
  console.log('   🔴 pre-gate 로 막힌 건은 semantic judge 가 가른 증거가 아니다.')
  if (reg.falsePass.length > 0) fail('회귀 false pass 가 나왔다')

  if (!APPLY) {
    console.log('\n⑥ shadow 판정 파일을 만들지 않는다 — --apply 를 붙이세요.')
    console.log('   🟡 판정 캐시는 갱신한다 (반복 호출 방지). 원문·제목·본문 머리는 담기지 않는다.\n')
    saveCache(cache)
    return
  }
  for (const jd of judged) {
    const bad = violatesProvenance(jd as unknown as Record<string, unknown>)
    if (bad.length > 0) fail(`provenance 위반\n${bad.map((b) => `     ${b}`).join('\n')}`)
  }
  const runId = now.replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  // 🔴 경로를 지정받았으면 **그대로** 쓴다 — 다음 단계가 이 파일 하나만 읽는다
  const out = SHADOW_OUT ?? join(DATA_DIR, `auto-judge-${runId}.shadow.jsonl`)
  if (!isInsideDataDir(out)) fail(`${out} 은 ${DATA_DIR}/ 밖이다`)
  /**
   * 🔴 **회차를 기록에 적는다** (2026-09-28 시계 역전 보정). `decidedAt` 은 벽시계라
   *    같은 회차 생성(`generatedAt` = 회차 시각)보다 늦어 보였다. 다음 회차 선택이 순서를
   *    **단계 순서**로 정하려면 이 판정이 어느 회차의 것인지 알아야 한다.
   *    `runAt` 은 부모가 준 회차 시각(없으면 이 프로세스의 시각) · `runId` 는 `--run-id` (없으면 적지 않는다).
   */
  const runStamp = {
    runAt: RUN_CLOCK.at.toISOString(),
    ...(RUN_ID === null || RUN_ID.trim() === '' ? {} : { runId: RUN_ID.trim() }),
  }
  writeFileSync(out, `${judged.map((jd) => JSON.stringify({ ...jd, ...runStamp })).join('\n')}\n`, 'utf-8')
  saveCache(cache)
  console.log(`\n⑥ 🔴 판정 파일 ${judged.length}건`)
  console.log(`   ✅ ${out}`)
  console.log('   🔴 큐에 넣지 않았다 · 발행하지 않았다 · 원문·제목·본문 머리는 결과 파일에 없다.\n')
}

/** 🔴 CLI 로 직접 실행할 때만 돈다 */
const isDirectRun = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (isDirectRun) await main()
