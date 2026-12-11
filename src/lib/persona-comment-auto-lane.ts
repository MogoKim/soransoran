/**
 * 무인 댓글 루프 **bootstrap-auto 레인 규칙** — 🔴 순수 함수. DB · 시계 · 네트워크 없음
 *
 * 🔴 **왜 따로 두는가** (2026-09-28 · Track B).
 *
 *    댓글 경로에는 대상 선정 · 생성 · 댓글 관문 · PENDING 적재 · 발행 트랜잭션이 전부 있었지만
 *    **하나로 이어 주는 예약 진입점**이 없었다. runner 는 사람이 승인한 행만 발행했고,
 *    후보는 아무도 만들지 않았다 — 그래서 공개 Persona 댓글은 0/day 였다.
 *
 *    무인으로 잇는 순간 새로 생기는 축은 넷뿐이다. 그 넷을 여기 한 곳에 둔다.
 *      ① 글이 공개된 뒤 **대화 마감(`THREAD_DEADLINE_MS` 8시간) 안**에만 단다 — 추가 댓글 레인과 같은 마감이다
 *      ② bootstrap-auto 에서는 **글당 1건**이다 — 선택적 추가 대화는 별도 followup 레인이 맡는다
 *      ③ 글을 쓴 Persona 는 **자기 글에** 달지 않는다 — 대화가 아니라 연출이다
 *      ④ 사람이 누르지 않은 발행은 **이 단계 · 자동 주체 · PENDING** 에서만 연다
 *
 * 🔴 **기존 규칙을 대신하지 않는다.** 댓글 관문 · 실회원 댓글 3건 · 같은 Persona 두 번 ·
 *    kill switch · 레인별 총 상한 · provenance · 생활사는 `recheckBeforePublish` · `planPublish` 가
 *    **같은 트랜잭션 안에서** 그대로 본다. 이 파일은 그 위에 넷을 더할 뿐 하나도 빼지 않는다.
 */

import type { BudgetLimits } from './llm-ledger'
import type { CommentStage } from './persona-comment-stage'
import type { RuntimeStage } from './scale-profile'
import { MEMBER_COMMENT_LIMIT_ON_PUBLISH } from './persona-comment-queue'
import type { SupportedThinkingLevel } from './provider-thinking-contract'
import { THREAD_DEADLINE_MS } from './persona-thread-target'

/** 🔴 이 레인이 열리는 유일한 단계 — 창업자가 env 로 올린 자리다 */
export const AUTO_LANE_STAGE: CommentStage = 'bootstrap-auto'

/**
 * 🔴 **첫 댓글을 재는 창(분)** — 「60분 안 첫 댓글」 목표 수다(운영 정본 CURRENT-MILESTONE P0-B ①).
 *    단계 증거(`stage-evidence`) · 퍼널(`d100-loop-funnel`) · 슬롯 계약(`stage-ladder-generic`) ·
 *    schedule 템플릿(`FIRST_COMMENT_MAX_MINUTES`)이 이 값으로 **잰다** — 두 곳에 적지 않는다.
 * 🔴 **막는 값이 아니다** (2026-12-10). 첫 댓글을 받을 수 있는 기간은 대화 마감 `THREAD_DEADLINE_MS`(8시간)다 —
 *    옛 판은 이 60분으로 발행 · 후보 · 예산 조회 · 시도 기억을 막아, 하루 상한이 저녁에 찬 날의 글이 영원히 댓글 0 으로 남았다.
 */
export const AUTO_FIRST_COMMENT_WINDOW_MINUTES = 60
export const AUTO_FIRST_COMMENT_WINDOW_MS = AUTO_FIRST_COMMENT_WINDOW_MINUTES * 60_000

/** 🔴 bootstrap-auto 에서 한 글에 붙는 Persona 댓글 상한 (P0-B ②) */
export const AUTO_PERSONA_COMMENTS_PER_POST_MAX = 1

/**
 * 댓글은 짧은 본문 한 건이다. Gemini 기본 dynamic thinking이 800-token
 * 출력 상한을 소진해 본문 없이 끝난 운영 실패를 막기 위해 **지원되는 가장 낮은 추론**으로 고정한다.
 * 🔴 gemini-3.7-flash 는 `minimal` 을 받지 않는다(HTTP_400 · 2026-10-24 D10) — 최저값은 `low` 다.
 *    타입이 계약 표(`provider-thinking-contract`)를 따르므로 지원하지 않는 값은 tsc 가 막는다.
 */
export const AUTO_COMMENT_THINKING_LEVEL: SupportedThinkingLevel<'gemini-3.7-flash'> = 'low'

/**
 * 🔴 **기계 결정 표식.** 사람 승인과 구분되는 유일한 근거다 —
 *    "READY 는 status 가 아니라 decidedBy 로 센다" 는 운영 규칙과 같은 모양(`machine:` 접두)이다.
 */
export const AUTO_LANE_DECIDED_BY = 'machine:persona-comment-auto'
/** PersonaActivityLog.decidedBy — 스키마 주석의 `auto | operator` 중 `auto` */
export const AUTO_LANE_ACTIVITY_DECIDED_BY = 'auto'
/** 🔴 발행이 막힌 자동 후보를 닫을 때 남기는 코드 — 자유 텍스트가 아니다 */
export const AUTO_LANE_EXPIRE_REASON = 'AUTO_LANE_BLOCKED'

export type AutoLaneFacts = {
  stage: CommentStage
  /** 🔴 사람이 누른 발행은 이 레인이 아니다 */
  actor: 'automation' | 'manual-admin'
  /** Queue 행의 지금 상태 — 🔴 PENDING 만 이 레인에 들어온다 */
  queueStatus: string
  nowMs: number
  /** 글이 공개된 시각(`publishAt ?? createdAt`). 모르면 null */
  postPublishedAtMs: number | null
  /** 그 글의 살아 있는 Persona 댓글 수. 모르면 null */
  personaCommentsOnPost: number | null
  /** 글을 쓴 Persona 의 id. 사람이 쓴 글이면 null. 🔴 못 읽었으면 undefined */
  postAuthorPersonaId: string | null | undefined
  /** 댓글을 쓸 Persona 의 id */
  candidatePersonaId: string
  /** 그 글의 살아 있는 실사용자 댓글 수. 모르면 null */
  memberCommentsOnPost: number | null
}

export type AutoLaneVerdict = { ok: boolean; blockers: string[] }

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/**
 * 🔴 **하나라도 어긋나면 이 레인으로 발행하지 않는다.** 전부 모아 돌려준다.
 *    모르는 값은 막는다 — 시각·수·작성자를 못 읽었으면 "괜찮다" 가 아니라 "모른다" 다.
 */
export function judgeAutoLane(f: AutoLaneFacts): AutoLaneVerdict {
  const blockers: string[] = []
  if (f.stage !== AUTO_LANE_STAGE) {
    blockers.push(`${f.stage} 단계다 — 무인 발행은 ${AUTO_LANE_STAGE} 에서만 연다`)
  }
  if (f.actor !== 'automation') blockers.push('사람이 누른 발행은 무인 레인이 아니다')
  if (f.queueStatus !== 'PENDING') {
    blockers.push(`Queue 상태가 ${f.queueStatus} 다 — 무인 레인은 PENDING 만 발행한다`)
  }

  // ① 대화 마감(8시간) — 재는 60분(`AUTO_FIRST_COMMENT_WINDOW_MS`)이 아니다
  if (f.postPublishedAtMs === null || !Number.isFinite(f.postPublishedAtMs)) {
    blockers.push('글의 공개 시각을 읽지 못했다(fail-closed)')
  } else if (f.postPublishedAtMs > f.nowMs) {
    blockers.push('아직 공개되지 않은 글이다(공개 시각이 미래다)')
  } else if (f.nowMs - f.postPublishedAtMs > THREAD_DEADLINE_MS) {
    blockers.push(
      `공개된 지 ${Math.floor((f.nowMs - f.postPublishedAtMs) / 60_000)}분 — `
      + `대화 마감 ${THREAD_DEADLINE_MS / 3_600_000}시간을 넘겼다`,
    )
  }

  // ② 글당 1건
  if (!isCount(f.personaCommentsOnPost)) {
    blockers.push('그 글의 Persona 댓글 수를 읽지 못했다(fail-closed)')
  } else if (f.personaCommentsOnPost >= AUTO_PERSONA_COMMENTS_PER_POST_MAX) {
    blockers.push(
      `그 글에 Persona 댓글이 이미 ${f.personaCommentsOnPost}건이다 — `
      + `${AUTO_LANE_STAGE} 는 글당 ${AUTO_PERSONA_COMMENTS_PER_POST_MAX}건이다`,
    )
  }

  // ③ 자기 글
  if (f.postAuthorPersonaId === undefined) {
    blockers.push('글 작성 Persona 를 읽지 못했다(fail-closed)')
  } else if (f.postAuthorPersonaId !== null && f.postAuthorPersonaId === f.candidatePersonaId) {
    blockers.push('🔴 글을 쓴 Persona 가 자기 글에 댓글을 달려 한다')
  }

  // 실사용자 대화 — 트랜잭션 재검사도 보지만, 이 레인의 계약으로도 못박는다
  if (!isCount(f.memberCommentsOnPost)) {
    blockers.push('실사용자 댓글 수를 읽지 못했다(fail-closed)')
  } else if (f.memberCommentsOnPost >= MEMBER_COMMENT_LIMIT_ON_PUBLISH) {
    blockers.push(`실사용자 댓글이 ${f.memberCommentsOnPost}건이다 — 끼어들지 않는다`)
  }
  return { ok: blockers.length === 0, blockers }
}

// ─────────────────────────────────────────────────────────
// 🔴 생성 전에 고르는 규칙 — 트랜잭션 규칙과 **같은 축**을 먼저 본다
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **첫 댓글은 글을 읽을 시간이 지난 뒤에 단다** — 글마다 3~9분, 글 id 로 정해지는 값이다(같은 글은 언제 물어도 같다).
 *    발행 직후 깨움이 곧바로 댓글을 만들면 모든 글에 "올라온 그 분의 댓글"이 붙는다. 사람은 읽고 나서 쓴다.
 *    상한 9분은 재는 60분(`AUTO_FIRST_COMMENT_WINDOW_MINUTES` · 하루 판정의 「60분 안 첫 댓글」) 안에 정기 회차가 두 번 이상 더 남는 값이다.
 *    🔴 이것은 생성 전 고르는 규칙이다. 발행 트랜잭션(`judgeAutoLane`)은 이 값을 보지 않는다.
 *    하루 판정의 첫 댓글 창은 이 상한에서 나온다(`ladder-table.ts` `firstCommentWindowMs` = 상한 + 처리 여유 1분) —
 *    상한을 바꾸면 판정 창이 같이 움직인다.
 */
export const FIRST_COMMENT_DELAY_MIN_MS = 3 * 60_000
export const FIRST_COMMENT_DELAY_MAX_MS = 9 * 60_000
export function firstCommentDelayMs(postId: string): number {
  // FNV-1a — 난수가 아니라 글 id 의 결정적 흩뿌림이다
  let h = 0x811c9dc5
  for (let i = 0; i < postId.length; i++) { h ^= postId.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return FIRST_COMMENT_DELAY_MIN_MS + (h % (FIRST_COMMENT_DELAY_MAX_MS - FIRST_COMMENT_DELAY_MIN_MS + 1))
}

/**
 * 🔴 **아직 읽는 중인 글이 있으면 그 글이 열릴 때까지 남은 시간** — 없으면 0.
 *    러너는 이만큼 기다렸다가 회차를 돈다. 이미 Persona 댓글이 있거나 열린 후보가 있는 글은 기다릴 이유가 없다.
 */
export function firstCommentWaitMs(posts: readonly AutoLanePostFacts[], nowMs: number): number {
  let wait = 0
  for (const p of posts) {
    if (p.publishedAtMs === null || !Number.isFinite(p.publishedAtMs) || p.publishedAtMs > nowMs) continue
    if (p.personaComments >= AUTO_PERSONA_COMMENTS_PER_POST_MAX || p.hasOpenQueue) continue
    const left = p.publishedAtMs + firstCommentDelayMs(p.id) - nowMs
    if (left > 0 && (wait === 0 || left < wait)) wait = left
  }
  return Math.min(wait, FIRST_COMMENT_DELAY_MAX_MS)
}

export type AutoLanePostFacts = {
  id: string
  publishedAtMs: number | null
  /** 살아 있는 Persona 댓글 수 */
  personaComments: number
  /** 이 글을 대상으로 열려 있는 Queue 가 있는가 */
  hasOpenQueue: boolean
}

/**
 * 🔴 **유료 호출 전에** 대화 마감(8시간)이 지난 글 · 아직 읽는 중인 글 · 이미 댓글이 있는 글 · 열린 후보가 있는 글을 뺀다.
 *    트랜잭션이 어차피 막을 글에 돈을 쓰지 않기 위해서다 — 막는 권한은 여전히 트랜잭션에 있다.
 */
export function isAutoLaneCandidatePost(p: AutoLanePostFacts, nowMs: number): boolean {
  if (p.publishedAtMs === null || !Number.isFinite(p.publishedAtMs)) return false
  if (p.publishedAtMs > nowMs) return false
  if (nowMs - p.publishedAtMs > THREAD_DEADLINE_MS) return false
  if (nowMs - p.publishedAtMs < firstCommentDelayMs(p.id)) return false
  if (p.personaComments >= AUTO_PERSONA_COMMENTS_PER_POST_MAX) return false
  return !p.hasOpenQueue
}

/**
 * 🔴 **글마다 첫 대상 하나만 남긴다.** planner 는 라운드로빈으로 한 글에 둘째 자리를
 *    채울 수 있다(구조 상한 `PERSONA_COMMENTS_PER_POST_MAX`). 이 레인은 글당 1건이므로 둘째부터는 만들지도 부르지도 않는다.
 */
export function firstPerPost<T>(items: readonly T[], postIdOf: (t: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const t of items) {
    const id = postIdOf(t)
    if (seen.has(id)) continue
    seen.add(id)
    out.push(t)
  }
  return out
}

// ─────────────────────────────────────────────────────────
// 🔴 비용 — 댓글 전용 장부 · 하루 상한
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **댓글 루프 예산 env.** 공급(`SORAN_LLM_*`) · 감사(`SORAN_AUDIT_LLM_*`)와 이름을 나눈다 —
 *    같은 값을 읽으면 한 레인의 지출이 다른 레인의 여력을 먹는다(감사 전용 장부와 같은 결정).
 */
export const COMMENT_LOOP_BUDGET_ENV = {
  dailyUsd: 'SORAN_PERSONA_COMMENT_DAILY_BUDGET_USD',
  runRequestCap: 'SORAN_PERSONA_COMMENT_RUN_REQUEST_CAP',
  headroomMultiplier: 'SORAN_PERSONA_COMMENT_RESERVE_HEADROOM',
} as const

/**
 * 🔴 **하루 절대 상한(USD) — 코드 천장 · 그날 단계별.** env 가 이보다 크면 이 값으로 내린다 — env 로는 낮추기만 한다.
 *    운영 하루 상한은 env(`SORAN_PERSONA_COMMENT_DAILY_BUDGET_USD`)가 정한다. 이 값은 소비 목표가 아니다.
 *    🔴 단계별로 값이 다른 비용 칸은 **댓글 하나뿐**이다 — 공급은 날짜표(`supply-cost-envelope`)가 유일한 정본이고
 *       감사는 env 하나다. 세 레인을 한 표로 묶지 않는다(밤 4 판정 2026-11-24 · 이중 정본을 다시 만들지 않는다).
 *    · `base` $0.90 — D50 이 아닌 날과 단계를 모르는 날. 근거(2026-11-23 · D50 준비 · 댓글 장부 실측): 유료 호출 1회 정산 $0.00176 ·
 *      적재율 0.93(11-22 호출 182 → 댓글 170) — D30(11-22) 장부 하루 $0.32. D50(글 50편)은 `deriveCommentScale` 장부 기대값이
 *      평균 6 에서 $0.57~0.61 · 평균 7 에서 $0.66~0.72 다. 상한 근처에서는 진행 중 호출의 예약금이 먼저 잡혀 그만큼 일찍 막힌다.
 *      창업자 11-19 승인 D30 총비용 $3.00 안 — 공급 승인 천장 $1.80 + 댓글 $0.90 + 감사 $0.30 = $3.00.
 *    · `d50` $2.50 — 그날 결정이 D50 인 날만. 🔴 **하루 건수 상한(500)을 지운 뒤 두 댓글 레인의 유일한 하루 브레이크다**
 *      (2026-12-10 · 창업자 「500 삭제 · 공격적으로」 · 메인 추천 막는 선 $2.5). 근거: 댓글 장부 실측 하루 $1.118(12-07) ·
 *      $1.232(12-08) · $1.008(12-09) — 그날 500건(옛 건수 상한)이 건당 약 $0.0022 다. 정상 날의 2배라 정상 날은 닿지 않고
 *      생성 폭주 같은 사고만 멈춘다(새 생성만 · 이미 적재된 후보 발행은 유료 호출이 없어 그대로 돈다).
 *      옛 값 $1.50(11-24 승인)은 500 이 건수를 먼저 막던 때의 값이다. 운영 막는 선은 env 로 정한다(이 천장 이하로만).
 *      공급 100(D100 단계)이 생기면 그 단계 칸($5)을 이 표에 더한다 — 지금 `RuntimeStage` 에는 d100 이 없다.
 */
export const COMMENT_DAILY_USD_CAP = { base: 0.9, d50: 2.5 } as const

/**
 * 🔴 **댓글 지출 알림 선(USD) — 막지 않는다** (2026-12-10). 넘으면 `ops:status` 댓글 줄에 한 줄 — 아침 보고가 옮겨 적는다.
 *    큰 장애 알림이 아니다 — 막는 선(`COMMENT_DAILY_USD_CAP`)에 닿기 전에 사람이 원인을 볼 기회다.
 *    정상 날 최대 $1.232(12-08) 위 · D50 막는 선 $2.50 아래.
 */
export const COMMENT_DAILY_USD_NOTICE = 1.8

/** 🔴 알림 선을 넘은 날의 한 줄 — 넘지 않았거나 쓴 금액을 모르면 null(지어내지 않는다) */
export function commentSpendNoticeOf(spentUsd: number | null): string | null {
  if (spentUsd === null || !Number.isFinite(spentUsd) || spentUsd < COMMENT_DAILY_USD_NOTICE) return null
  return `🟡 댓글 지출 $${spentUsd.toFixed(2)} ≥ 알림 선 $${COMMENT_DAILY_USD_NOTICE.toFixed(2)} — 막지 않음 · 원인 확인(아침 보고 한 줄)`
}

/**
 * 🔴 **그날 단계의 댓글 천장.** `d50` 이면 d50 칸, 그 밖(d1~d30 · 모름 = null)은 base — 🔴 null 을 내지 않는다.
 *    모름을 null 로 닫으면 오늘 그대로 도는 첫 댓글까지 멈추고(`missingBudgetEnvNames`), 비용 신호는 `NO_BUDGET` →
 *    `COST_UNKNOWN` 이라 하루 증거가 PASS 가 되지 못한다. 단계는 부르는 쪽이 넘긴다 — 러너는 그날 결정 판독(`followupStageOf`),
 *    컨트롤러는 **판정하는 그날**의 결정 단계다(지난 날을 오늘 단계로 다시 재지 않는다).
 */
export const commentDailyCapOf = (stage: RuntimeStage | null): number =>
  stage === 'd50' ? COMMENT_DAILY_USD_CAP.d50 : COMMENT_DAILY_USD_CAP.base
/** env 가 없을 때의 기본값 — 🔴 D10까지 쓰던 $0.20을 유지한다. D20은 실측 뒤 env를 명시해야 한다 */
export const COMMENT_LOOP_DAILY_USD_DEFAULT = 0.2
/**
 * **첫 댓글** 한 회차 유료 요청 상한 기본값. 추가 댓글은 자기 장부 회차와 자기 상한(profile)을 쓴다(`followupRunRequestCap`).
 * 근거(2026-11-25 · D50 첫 댓글 10분): 한 글 후보 한 벌(`PLANNER_SLOTS_PER_POST` 5) + 같은 회차 재시도 한 벌(5) = 10.
 * 하루 지출은 이 값이 아니라 하루 상한(`commentDailyCapOf`)이 막는다.
 */
export const COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT = 10
/** 예약 여유 배수 기본값 — 공급·감사 운영값과 같다 */
export const COMMENT_LOOP_HEADROOM_DEFAULT = 1.5

export type CommentLoopLimits = {
  limits: BudgetLimits
  /** 사람이 읽는 한 줄씩 — 기본값을 썼는지 · 내렸는지 · 못 읽었는지 */
  notes: string[]
}

/**
 * 🔴 **env 가 없으면 기본값, 있는데 못 읽으면 null(보류), 그날 단계의 상한을 넘으면 상한으로 내린다** — 하루 = min(env, `commentDailyCapOf(stage)`).
 *
 *    "없음" 과 "잘못 씀" 을 같이 기본값으로 읽지 않는다 — `0.2O` 같은 오타가 조용히
 *    기본값이 되면, 사람이 낮춰 두었다고 믿는 값이 실제로는 적용되지 않는다.
 *    🔴 `stage` 는 기본값 없는 필수 인자다 — 부르는 곳마다 "그날 단계"를 스스로 정해 넘긴다(한 곳만 고친 상태가 컴파일되지 않게).
 */
export function commentLoopLimitsFromEnv(
  env: Readonly<Record<string, string | undefined>>, stage: RuntimeStage | null,
): CommentLoopLimits {
  const notes: string[] = []
  const read = (name: string, dflt: number, opts: { integer?: boolean; min?: number } = {}): number | null => {
    const raw = (env[name] ?? '').trim()
    if (raw === '') { notes.push(`${name} 미설정 — 기본값 ${dflt}`); return dflt }
    const n = Number(raw)
    const min = opts.min ?? 0
    if (!Number.isFinite(n) || n <= min || (opts.integer === true && !Number.isInteger(n))) {
      notes.push(`🔴 ${name}=${raw} 를 읽지 못했다 — 유료 요청 보류(fail-closed)`)
      return null
    }
    return n
  }
  const cap = commentDailyCapOf(stage)
  let daily = read(COMMENT_LOOP_BUDGET_ENV.dailyUsd, COMMENT_LOOP_DAILY_USD_DEFAULT)
  if (daily !== null && daily > cap) {
    notes.push(`🔴 ${COMMENT_LOOP_BUDGET_ENV.dailyUsd}=${daily} 는 그날 단계(${stage ?? '모름'}) 상한 $${cap} 를 넘는다 — 상한으로 내린다`)
    daily = cap
  }
  const runCap = read(COMMENT_LOOP_BUDGET_ENV.runRequestCap, COMMENT_LOOP_RUN_REQUEST_CAP_DEFAULT, { integer: true })
  // 🔴 여유 배수는 1 이상이어야 예약이 추정 오차를 덮는다(`reserveOf` 계약)
  const headroom = read(COMMENT_LOOP_BUDGET_ENV.headroomMultiplier, COMMENT_LOOP_HEADROOM_DEFAULT, { min: 0.999_999 })
  return { limits: { dailyUsd: daily, runRequestCap: runCap, headroomMultiplier: headroom }, notes }
}
