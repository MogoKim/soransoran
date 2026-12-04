/**
 * Original Post 발행 트랜잭션 — 🔴 write 가 일어나는 유일한 지점
 *
 * 정본: docs/operations/2026-09-02-original-post-lane-strategy.md §4
 *
 * 🔴 **세 write 가 한 트랜잭션이다.**
 *      ① Post          글이 생긴다 — 게시판(`routeBoard`)과 태그(`PostTag`, source AUTO)도 여기서 함께 쓴다
 *      ② Queue         status=PUBLISHED · createdPostId  — 🔴 ①과 반드시 같은 트랜잭션
 *      ③ ActivityLog   kind=post — 🔴 cap 의 정본. 빠지면 다음 발행에서 상한이 조용히 열린다
 *
 *    createdPostId 와 status 를 따로 쓰면 "PUBLISHED 인데 글이 없는" 행이 생기고,
 *    그게 이중 발행의 입구다. persona-publish-tx.ts 가 같은 이유로 셋을 묶는다.
 *
 * 🔴 **트랜잭션 안에서 다시 본다.** 배정과 발행 사이에 시간이 흐른다 —
 *    페르소나가 paused 됐을 수도, 다른 세션이 먼저 발행했을 수도 있다.
 *
 * 🔴 **조건부 UPDATE 다.** count 0 이면 throw 해서 Post 까지 롤백한다.
 *    글만 생기고 대기열은 그대로인 상태를 만들지 않는다.
 *
 * 🔴 **하루 상한은 트랜잭션 **안에서** 다시 센다** (2026-09-14 정정).
 *
 *    옛 판은 호출부가 밖에서 센 `publishedToday` 를 그대로 판정에 썼고, 격리 수준도
 *    기본값(Read Committed)이었다. 그러면 **서로 다른 후보의 두 트랜잭션이 같은 스냅샷을
 *    읽는다** — 둘 다 `publishedToday=0` 을 보고 둘 다 통과한다. 상한이 1인데 2건이 나간다.
 *    조건부 `updateMany` 는 **같은 후보**의 경쟁만 막는다. 다른 후보끼리는 막을 것이 없었다.
 *
 *    댓글 레인(`persona-publish-tx`)이 2026-09-09 에 같은 결함을 고쳤다. 이쪽은 남아 있었고,
 *    catch-up 도입으로 **여러 run 이 동시에 "밀린 1건" 을 보게 되면서** 실제 위험이 됐다.
 *    그래서 같은 처방을 쓴다 — Serializable + 트랜잭션 안 재counting.
 *
 * 🔴 예외 원문을 호출부로 흘리지 않는다.
 *
 * 🔴 **발행 직전 공개 가치를 다시 판정한다 — 자동 · 사람 레인 모두** (2026-09-30 · source-slot-v1).
 *    선택기와 **같은 정본 함수**(`judgeSlotRelease`)를 **이 트랜잭션의 시계**로 부른다(슬롯 = 지금 공개 시각).
 *    · eligible → 발행 · 같은 트랜잭션에서 Queue `gateResults.release` 도장(`source-slot-v1`)을 쓴다(단계 증거 조항 ⑦)
 *    · 원천 가치가 사라졌거나 모른다 → **그 행을 EXPIRED 로 옮긴다**(기존 enum · 사유 코드 + 도장) — Post 0 · ActivityLog 0.
 *      같은 CAS 로 쓴다(상태 · 미발행 · 결정자 · updatedAt). 부르는 쪽은 **같은 회차에서 다음 후보**로 교체한다.
 *    🔴 이미 비용을 쓴 초안이라는 이유로 살리지 않는다(sunk-cost 구제 없음).
 */
import { PERSONA_FOR_MATCH_SELECT, personaForMatchOf, judgeAutoAssignment } from './persona-for-match'
import { profileOf, releaseCapsOf, type RuntimeStage } from './scale-profile'
import { boundedReleaseStage } from './scale-runtime'
import { judgeCatchUp, kstMinuteOfDay, PUBLISH_WINDOW_END_MINUTE } from './publish-slot-catchup'
import { AUTO_DECIDER } from './auto-ready-v2'
import { recheckAutoReadyInTx } from './auto-ready-repo'
import { auditBlockInTx } from './auto-ready-audit-store'
import {
  judgeSlotRelease, releaseStampOf, RELEASE_STAMP_KEY, type ReleaseReason,
} from './source-slot-release'
import { releaseExpireCasOf } from './release-expire'
import type { Prisma, PrismaClient } from '@prisma/client'
import { RULE_VERSION as CURRENT_AUTO_JUDGE_RULE_VERSION } from './micro-seed-auto-judge'
import { personaAgeAt, readAutoJudgeFromGateResults, readPostDisplay, routeBoard } from './original-post-publish'
import {
  buildOriginalPostData, assertOriginalPostData, judgePublish, kstDayStart,
  type PublishBlockCode,
} from './original-post-publish'

const QUEUE_RACE = 'ORIGINAL_POST_QUEUE_RACE'

/**
 * 🔴 Serializable 트랜잭션의 시간 손잡이 — `persona-publish-tx` 와 같은 값이다.
 *    `maxWait` 는 잠금을 기다리는 시간, `timeout` 은 트랜잭션 자체의 상한이다.
 *    이 트랜잭션은 판정 쿼리가 여럿이라 기본 5초로는 부하가 있을 때 판정 도중 잘린다.
 */
export const TX_MAX_WAIT_MS = 20_000
export const TX_TIMEOUT_MS = 30_000

/**
 * 🔴 직렬화 충돌인가. Prisma 는 `P2034` 로 준다.
 *    코드가 없는 드라이버 오류도 있으므로 메시지도 함께 본다 — 모르면 충돌로 보지 않는다.
 */
export function isSerializationConflict(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false
  const e = err as { code?: unknown; message?: unknown }
  if (e.code === 'P2034') return true
  return typeof e.message === 'string'
    && /could not serialize|serialization failure|write conflict|deadlock detected/i.test(e.message)
}

export type PublishResult =
  | {
      kind: 'published'; postId: string; personaCode: string; boardType: string
      /** 🔴 트랜잭션 안에서 다시 센 오늘 발행 수 — 밖의 값과 다르면 경쟁이 있었다 */
      publishedTodayInTx?: number
      /** 같은 트랜잭션에서 쓴 태그 slug */
      tags?: string[]
      /** 진열 정보를 기본값으로 정한 사유(나이 미상 · DB 태그 표에 없는 slug) — 러너가 로그에 남긴다 · 막지 않는다 */
      displayNote?: string | null
    }
  | { kind: 'blocked'; code: PublishBlockCode; detail: string; publishedTodayInTx?: number }
  /**
   * 🔴 **원천 가치가 사라져 만료했다** — 그 행만 EXPIRED 로 옮겼다(Post 0 · ActivityLog 0). 슬롯은 소비되지 않았다.
   *    부르는 쪽은 같은 회차에서 다음 후보로 교체한다.
   */
  | { kind: 'expired'; queueId: string; reasons: ReleaseReason[]; publishedTodayInTx?: number }
  | { kind: 'error'; message: string }

/**
 * 🔴 **계획 스냅샷 — 선택기가 고른 그 순간의 큐 행** (2026-09-26 마스터).
 *    기존 CAS 칸 그대로다(queueId · status · createdPostId · updatedAt · decidedBy). 같은 후보 경합의
 *    패배를 인정하려면 "계획 때는 미발행·발행 가능이던 **이 행**이 계획 뒤 발행으로 바뀌었다" 가
 *    DB 로 확인돼야 한다. 전체 발행 수 증가만으로는 증명이 아니다 — 무관한 다른 글 때문일 수 있다.
 */
export type PlannedTarget = {
  queueId: string; status: string; createdPostId: string | null; updatedAt: Date; decidedBy: string | null
}

/**
 * 🔴 **무인 러너 발행 표식** (2026-09-29 P0 · 단계 승격 운영 증거).
 *    `PersonaActivityLog.decidedBy` 에 남는다. 단계 controller 는 "그날 예약 발행 = 하루 목표" 를
 *    **이 표식이 있는 발행만으로** 센다. 앞판은 예약·수동 단건이 모두 `operator` 여서
 *    무인 러너가 낸 글과 사람이 부른 글을 가를 수 없었다(증명 없음 = 승격 없음).
 *    🔴 이 값을 읽는 판정은 `stage-evidence-repo` 하나다 — 일일 상한 계산은 decidedBy 를 보지 않는다.
 */
export const UNATTENDED_PUBLISH_DECIDED_BY = 'runner:unattended'

/**
 * 🔴 `scheduled.unattended` — 예약(launchd · GitHub 예약)이 부른 회차인가. 러너의 `--trigger` 가 정한다.
 *    **필수** 다(판별 유니온 규칙 — optional boolean 게이트를 두지 않는다). 참일 때만 무인 표식을 남긴다.
 */
export type PublishMode =
  | { kind: 'scheduled'; releaseStage: unknown; planned: PlannedTarget; unattended: boolean }
  | { kind: 'manual-live'; dailyCap: number; releaseStage?: RuntimeStage }

/**
 * 🔴 **시계 주입점 — 검사 전용이다.** 운영 호출자(러너 · publish-live)는 이 인자를 넘기지 않는다
 *    (소스 검사가 막는다). 트랜잭션 시도마다 **한 번** 읽는다 — 그 값이 txNow 다.
 */
export type PublishTxDeps = {
  now?: () => Date
  /**
   * 🔴 **결함 주입점 — 검사 전용이다** (2026-10-01 · 두 번 연속 충돌 반례). 운영 호출자는 넘기지 않는다(소스 검사가 막는다).
   *    write 시도(1 · 2번째) 트랜잭션 **안에서** 불린다 — `begin` 첫 읽기 전 · `written` 세 write 뒤 커밋 전.
   *    던지면 실제 예외와 같은 분류(직렬화 충돌 · 그 밖의 오류)를 거친다. 충돌 뒤 다시 읽기에서는 부르지 않는다.
   */
  fault?: (at: { attempt: 1 | 2; point: 'begin' | 'written' }) => Promise<void>
  /**
   * 🔴 **대기 주입점 — 검사 전용이다** (2026-11-08 · PR #835 CI ⑧). 운영 호출자는 넘기지 않는다(소스 검사가 막는다) —
   *    운영 기본은 실제 대기(`setTimeout`)다. 두 번째 충돌 뒤 다시 읽기 사이의 대기(`RECHECK_DELAYS_MS`)에만 쓴다.
   */
  sleep?: (ms: number) => Promise<void>
}

/**
 * 🔴 **두 번째 충돌 뒤 다시 읽기의 대기 일정 — 고정 · 유한** (2026-11-08 · PR #835 CI D100 ⑧).
 *    충돌 상대는 아직 commit 하지 않았을 수 있다 — Serializable(SSI)은 진행 중인 상대 때문에도 한쪽을 무르고,
 *    양쪽이 함께 실패한 뒤 상대가 다시 시도하는 중일 수도 있다. 다시 읽기는 새 스냅샷이라 **그 순간 commit 된 것**만 본다.
 *    앞판은 한 번만 읽어 상대의 commit 직전을 "아직 낼 수 있다" 로 보고 실패(exit 1)했다 — 승자는 정확히 1건을 냈다.
 *    누적 대기 31.75초 — 트랜잭션 timeout(`TX_TIMEOUT_MS` 30초) 한 창 이상을 관측한다. 상대의 commit 을 **보장하는 값은 아니다**
 *    (잠금 대기 `TX_MAX_WAIT_MS` · 상대의 재시작이 더 늦출 수 있다). 소비 증거가 나오면 그 즉시 끝나고,
 *    일정이 끝나도 없으면 실패다(fail-closed 그대로 — 모르는 것을 정상 무발행으로 바꾸지 않는다).
 */
export const RECHECK_DELAYS_MS: readonly number[] = Object.freeze([0, 250, 500, 1000, 2000, 4000, 8000, 16000])
const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** 🔴 다시 읽기 한 번의 결과 — `recheck-open` 은 "write 직전까지 왔다(아직 낼 수 있다)" 다. 문자열로 흐름을 정하지 않는다 */
export type RecheckResult = PublishResult | { kind: 'conflict' } | { kind: 'recheck-open' }

/**
 * 🔴 **두 번째 충돌 뒤의 결론** — 다시 읽기를 일정대로 되풀이한다. write 는 없다(다시 읽기는 write 직전에 멈춘다).
 *    · `SLOT_CONSUMED` · `TARGET_RACE_LOST`              → 그 즉시 정상 무발행(소비 증거)
 *    · `recheck-open`(아직 낼 수 있다) · 다시 읽기의 충돌 → 다음 대기 뒤 다시 읽는다
 *    · 그 밖의 차단(ALREADY_PUBLISHED · AUTO_READY_RECHECK …) · 직렬화가 아닌 오류 → 그 즉시 실패
 *    · 일정이 끝나도 소비 증거가 없다                      → 실패
 */
export async function settleAfterConflicts(
  recheck: () => Promise<RecheckResult>, sleep: (ms: number) => Promise<void>,
): Promise<PublishResult> {
  let seen = '다시 읽기 0회'
  for (const delay of RECHECK_DELAYS_MS) {
    if (delay > 0) await sleep(delay)
    const r = await recheck()
    if (r.kind === 'blocked' && (CONSUMED_AFTER_CONFLICT as readonly string[]).includes(r.code)) {
      return { ...r, detail: `충돌 2회 뒤 다시 읽음 — ${r.detail}` }
    }
    if (r.kind === 'recheck-open' || r.kind === 'conflict') {
      seen = r.kind === 'recheck-open' ? '다시 읽으니 아직 낼 수 있다 — 소비 증거 없음' : '다시 읽기도 충돌'
      continue
    }
    const why = r.kind === 'blocked' ? r.code : r.kind === 'error' ? r.message : r.kind
    return {
      kind: 'error',
      message: `다른 발행과 두 번 연속 부딪혔고, 다시 읽어도 소비 증거가 없다(${why}) — 이 회차는 실패다. 공개 write 는 남지 않았다.`,
    }
  }
  return {
    kind: 'error',
    message: `다른 발행과 두 번 연속 부딪혔고, 다시 읽어도 소비 증거가 없다(${seen} · 다시 읽기 ${RECHECK_DELAYS_MS.length}회 · 대기 일정 종료) — 이 회차는 실패다. 공개 write 는 남지 않았다.`,
  }
}

/**
 * 🔴 **두 번 연속 충돌 뒤 다시 읽어 정상 무발행으로 인정하는 코드 — 소비 증거만이다** (2026-10-01).
 *    · `SLOT_CONSUMED`     도래한 슬롯을 이미 다 냈다(트랜잭션 안 재counting · 정본 `judgeCatchUp`)
 *    · `TARGET_RACE_LOST`  이 후보를 계획 뒤 다른 러너가 오늘 냈다(정본 경합 판정 넷 다 참)
 *    🔴 `SLOT_CLOSED` 는 넣지 않는다 — 창 밖·도래 0 은 "누가 가져갔다" 는 증거가 아니다.
 *    그 밖의 차단(ALREADY_PUBLISHED 같은 선택기 결함 · 자동 재검증 등)과 "다시 읽으니 낼 수 있다" 는 실패다.
 */
const CONSUMED_AFTER_CONFLICT = ['SLOT_CONSUMED', 'TARGET_RACE_LOST'] as const satisfies readonly PublishBlockCode[]

export type PublishTxInput = {
  queueId: string
  /**
   * 오늘(KST) 이미 발행된 수 — 부르는 쪽이 센 값이다.
   *
   * 🔴 **판정에 쓰지 않는다.** 이 값은 밖에서 센 그 순간의 사진이라, 그 사이 다른 run 이
   *    가져간 자리를 모른다. 판정은 트랜잭션 안에서 다시 센 값으로 한다 —
   *    이 필드는 **로그 대조용**으로만 남는다(밖과 안이 다르면 경쟁이 있었다는 뜻이다).
   */
  publishedToday: number
  /**
   * 🔴 **발행 방식 — 필수이고 둘 중 하나다** (2026-09-26 마스터 P0 · 예약 지연).
   *
   *    · `scheduled` — 예약 러너. **단계 이름만** 받는다. 하루 목표는 정본 `profileOf(stage).dailyTarget`,
   *      슬롯은 `judgeCatchUp`(기존 catch-up 계약)으로 **이 트랜잭션의 시계**로 다시 센다.
   *      발행은 `오늘 발행 수 < min(도래 슬롯 수, 하루 목표)` 일 때만이다. 호출자 숫자 상한은 없다.
   *      단계는 env 천장(`boundedReleaseStage` · `autoReadyEnv`)으로 누른다.
   *    · `manual-live` — 사람이 부르는 긴급 단건 경로(`original-post-publish-live`). 기존 동작 그대로 —
   *      주입된 `dailyCap` 을 쓰고 슬롯 게이트를 적용하지 않는다.
   *
   * 🔴 앞판은 `dailyCap` 숫자 하나를 두 경로가 같이 썼다. 러너 밖에서 센 "발행 0" 사진을 믿은 두 러너가
   *    순차로 들어오면, 도래 슬롯이 1건인데 2건이 나갔다(격리 DB 재현) — 트랜잭션은 상한만 다시 셌다.
   */
  mode: PublishMode
  /**
   * 🔴 **자동 READY env** (2026-09-25 · auto-ready-v2). 스위치는 여기서 읽고, 증거·결함은
   *    **이 트랜잭션 안에서 DB 로** 다시 판정한다 — 호출자가 "열림" 을 정하지 않는다.
   *    주지 않으면 `{}` = 꺼짐. 사람 결정 행에는 아무 영향이 없다.
   */
  autoReadyEnv?: Readonly<Record<string, string | undefined>>
  /**
   * Persona 코드 → 정본 카드 생일(`YYYY-MM-DD`). 게시판을 쓴 사람의 그날 나이로 정할 때 읽는다(`routeBoard`).
   * 🔴 생일은 DB 에 없다 — 부르는 쪽이 Pool 문서에서 읽어 넘긴다. 없거나 그 사람이 빠졌으면 나이 미상 → FORTIES(막지 않는다).
   */
  personaBirthDates?: ReadonlyMap<string, string>
  /**
   * 🔴 **자동 행의 Persona 배정 — 발행 트랜잭션 안에서 쓴다** (2026-09-25 마스터 지적).
   *    앞판은 러너가 트랜잭션 **밖에서 먼저** 배정을 쓰고, 그 뒤 재검증이 실패하면
   *    Post 는 0 인데 `matchedPersonaId`·`matchedAt` 만 바뀐 채 남았다.
   *    이제 자동 행은 재검증 → 발행 판정 → **배정 쓰기** → Post 가 한 트랜잭션이다.
   *    🔴 사람 결정 행에는 쓰지 않는다 — 그 경로의 기존 동작은 그대로다.
   */
  autoAssign?: {
    /**
     * 🔴 **권위값이 아니다.** "누구를 검토할지" 일 뿐이다. 트랜잭션 안에서 그 Persona 를
     *    다시 읽어 말투·생활사·실회원·주간 사용량·최소 간격을 정본 함수로 다시 판정한다.
     */
    personaId: string
    matchMeta: unknown
  }
}

/**
 * 🔴 발행한다. 되돌릴 수 없다.
 *    이 함수가 성공하면 글은 커뮤니티에 나가고 sitemap 에 실린다.
 */
export async function publishOriginalPostTx(
  prisma: PrismaClient,
  input: PublishTxInput,
  deps: PublishTxDeps = {},
): Promise<PublishResult> {
  /**
   * 🔴 **직렬화 충돌은 한 번만 다시 시도한다** (2026-09-26 마스터 P0).
   *    다시 시도해도 슬롯·오늘 발행 수·상태를 **처음부터 다시 센다** — 이미 소비됐으면
   *    `SLOT_CONSUMED`(정상 무발행)이다. 상한을 넘기려는 재시도가 아니다.
   *
   * 🔴 **두 번째도 충돌하면 write 없이 다시 읽는다** (2026-10-01 · PR #647 CI 동시 러너 ⑧ · 2026-11-08 PR #835 CI ⑧).
   *    두 러너가 같은 슬롯을 노리면 패자는 승자의 발행 트랜잭션과 · 이어지는 승자의 사후 write 와
   *    연달아 부딪힐 수 있다. 승자는 정확히 1건을 냈는데 패자가 "실패(exit 1)" 로 끝났다.
   *    재시도를 늘리지 않는다 — **세 번째 write 시도는 없다**. 매번 새 트랜잭션에서 같은 판정 경로
   *    (`publishAttempt` 의 `recheck` — 같은 행 읽기 · 같은 `judgeCatchUp` · 같은 경합 판정 · 같은 `judgePublish`)를
   *    write 직전까지만 돌리고, **소비 증거**(`CONSUMED_AFTER_CONFLICT`)가 나올 때만 정상 무발행이다.
   *    충돌 상대가 아직 commit 전일 수 있어 고정 일정(`RECHECK_DELAYS_MS`)으로 되풀이한다 — `settleAfterConflicts`.
   */
  const first = await publishAttempt(prisma, input, deps, 1)
  if (first.kind === 'recheck-open') return writePhaseOpen()
  if (first.kind !== 'conflict') return first
  const second = await publishAttempt(prisma, input, deps, 2)
  if (second.kind === 'recheck-open') return writePhaseOpen()
  if (second.kind !== 'conflict') return second
  return settleAfterConflicts(() => publishAttempt(prisma, input, deps, 'recheck'), deps.sleep ?? realSleep)
}

/** 🔴 write 시도는 `recheck-open` 을 낼 수 없다(그 멈춤은 recheck 단계에만 있다) — 나오면 판정부 결함으로 닫는다 */
const writePhaseOpen = (): PublishResult => ({ kind: 'error', message: '판정부 결함 — write 시도가 다시 읽기 멈춤을 돌려줬다 · 공개 write 는 남지 않았다' })

/** 🔴 write 시도 1 · 2 와 충돌 뒤 다시 읽기(`recheck` — 판정만 · write 0) */
type AttemptPhase = 1 | 2 | 'recheck'

async function publishAttempt(
  prisma: PrismaClient, input: PublishTxInput, deps: PublishTxDeps, phase: AttemptPhase,
): Promise<RecheckResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      if (phase !== 'recheck') await deps.fault?.({ attempt: phase, point: 'begin' })
      /**
       * 🔴 **이 트랜잭션의 시계는 하나다** (2026-09-25 마스터 지적). 배정 시각 · 주간 사용량 ·
       *    최소 간격 · 오늘 발행 수 · 단계 천장이 모두 이 값을 쓴다. 호출자 시각을 받지 않는다 —
       *    미래 `matchedAt` 을 넘겨 간격 계산을 틀어지게 하는 길을 없앤다.
       */
      const txNow = (deps.now ?? (() => new Date()))()
      const row = await tx.originalPostApprovalQueue.findUnique({
        where: { id: input.queueId },
        select: {
          id: true, status: true, createdPostId: true, gateVerdict: true, updatedAt: true,
          draftTitle: true, draftBody: true, editedTitle: true, editedBody: true,
          // 🔴 자동 도장 재검증용 — 누가 결정했고 무엇을 보고 찍었나
          decidedBy: true, editDiff: true, gateResults: true,
          matchedPersona: {
            select: {
              id: true, code: true, status: true, userId: true,
              // 🔴 실회원 판별 정본 — 카카오 로그인이 만드는 것은 Account 다.
              //    `providerId` 는 adapter 가 채우지 않는다 (src/lib/auth.ts §signIn)
              user: { select: { providerId: true, _count: { select: { accounts: true } } } },
            },
          },
        },
      })
      if (row === null) return { kind: 'error', message: '대상을 찾을 수 없습니다.' }

      /**
       * ── ⓪ 🔴 **자동 도장 행은 가장 먼저 다시 본다** (2026-09-25) ──
       *    배정·Post 어떤 쓰기보다 **앞**이다. 스위치 · 도장(실제로 발행할 제목·본문) ·
       *    경고 · **DB 증거 30/90%/결함 0** · 확정 결함을 이 트랜잭션 안에서 판정한다.
       *    여기서 막히면 이 트랜잭션은 아무것도 쓰지 않는다.
       */
      const isAuto = (row.decidedBy ?? '').trim() === AUTO_DECIDER
      /**
       * 🔴 **판정 신뢰 경계는 모든 write보다 먼저다.** 배정을 쓴 뒤 경계 손상을 알아차리면 Post는 0인데 배정만 남는다.
       *    저장된 gateResults만 읽는다(`readPostDisplay` — 경계 넷). null(모르는 판 · 지금 판인데 판정 출처가 깨짐)이면
       *    배정·Post·Queue·PostTag·ActivityLog 모두 0. 진열 정보(주제 · 태그)는 모르면 기본값이라 여기서 막지 않는다.
       */
      const aj = readAutoJudgeFromGateResults(row.gateResults, { currentRuleVersion: CURRENT_AUTO_JUDGE_RULE_VERSION })
      const display = readPostDisplay(aj)
      if (display === null) {
        return {
          kind: 'blocked', code: 'AUTO_READY_RECHECK',
          detail: `판정 신뢰 경계 fail-closed (state=${aj.state}·ruleVersion=${aj.ruleVersion ?? 'null'}·provenance=${JSON.stringify(aj.provenance)})`,
        }
      }
      if (isAuto) {
        const recheck = await recheckAutoReadyInTx(tx, {
          env: input.autoReadyEnv ?? {},
          title: row.editedTitle ?? row.draftTitle,
          body: row.editedBody ?? row.draftBody,
          editDiff: row.editDiff, gateVerdict: row.gateVerdict, gateResults: row.gateResults,
        })
        if (!recheck.ok) return { kind: 'blocked', code: 'AUTO_READY_RECHECK', detail: recheck.reason }
        /**
         * 🔴 **감사가 따라오지 못하면 닫는다** (2026-09-27 · 2026-09-28) — 같은 트랜잭션 안에서 센다.
         *    · 재시도 가능 감사 실패가 하나라도 있다(즉시) · 판정 없이 시한을 넘긴 감사가 있다
         *    감사가 성공하면 다시 열린다(끈적하지 않다 — 결함 yes 와 다르다).
         */
        const auditBlock = await auditBlockInTx(tx, input.autoReadyEnv ?? {}, txNow)
        if (auditBlock !== null) return { kind: 'blocked', code: 'AUTO_READY_RECHECK', detail: auditBlock }
      }

      /**
       * 🔴 **자동 행의 배정은 아직 쓰지 않는다.** 배정할 Persona 를 읽어 발행 판정에 쓰고,
       *    판정을 통과한 뒤에만 이 트랜잭션 안에서 쓴다.
       */
      const pinned = row.matchedPersona !== null
      const pendingAssign = isAuto && !pinned && input.autoAssign !== undefined
      let personaRow = row.matchedPersona
      if (isAuto && (pinned || pendingAssign)) {
        /**
         * 🔴 **자동 행의 Persona 를 트랜잭션 안에서 다시 판정한다** (2026-09-25 마스터 지적 ×2).
         *    · 계획한 Persona — 호출자가 넘긴 id 를 믿으면 상한이 찼거나 말투가 다르거나
         *      아무 active id 여도 그대로 나간다.
         *    · **이미 배정된 Persona 도 같다** — 배정 뒤 말투·생활사·상태·Account 가 바뀌었을 수 있다.
         *      🔴 재배정하지 않는다. 부적격이면 막고, 행은 큐에 그대로 남는다.
         *    로더와 **같은 조립**(`personaForMatchOf`)과 **같은 판정**(`judgeVoiceMatch` ·
         *    `readPostRequirements` · `hardFilter`)을 쓴다. 주간 사용량·최소 간격에서는
         *    **이 행 자신의 배정을 뺀다** — 넣으면 정상 행이 자기 `matchedAt` 으로 막힌다.
         */
        const personaId = pinned ? row.matchedPersona!.id : input.autoAssign!.personaId
        const pr = await tx.persona.findUnique({ where: { id: personaId }, select: PERSONA_FOR_MATCH_SELECT })
        const which = pinned ? '기존 배정' : '계획한 배정'
        if (pr === null) return { kind: 'blocked', code: 'AUTO_ASSIGN_STALE', detail: `${which} Persona 가 없다` }
        const forMatch = await personaForMatchOf(tx, pr, txNow, { excludeQueueId: row.id })
        const stage = boundedReleaseStage(input.mode.releaseStage, input.autoReadyEnv ?? {}, txNow)
        // 🔴 계획기(`planPublishBatch`)와 **같은 판정 함수**다 — 둘이 갈리면 막히는 행이 선두를 차지한다
        const v = judgeAutoAssignment({
          persona: forMatch, gateResults: row.gateResults,
          title: row.editedTitle ?? row.draftTitle, body: row.editedBody ?? row.draftBody,
          caps: releaseCapsOf(profileOf(stage)),
        })
        if (!v.ok) {
          return {
            kind: 'blocked', code: 'AUTO_ASSIGN_STALE',
            detail: `${which} ${pr.code} (${stage}) — ${v.route === 'defer' ? '유예' : '예외'}: ${v.codes.join(', ')}`,
          }
        }
        personaRow = { id: pr.id, code: pr.code, status: pr.status, userId: pr.userId, user: pr.user }
      }

      // 🔴 kill switch — 행이 없으면 "중지 꺼짐" 과 같다 (schema 주석)
      const sw = await tx.personaGlobalSwitch.findUnique({
        where: { id: 'global' },
        select: { enabled: true },
      })

      /**
       * 🔴 **오늘 발행 수를 이 트랜잭션 안에서 다시 센다** (2026-09-14).
       *
       *    밖에서 센 값(`input.publishedToday`)은 그 순간의 사진이다. catch-up 이 들어오면
       *    여러 run 이 같은 "밀린 1건" 을 동시에 보게 되고, 그때 밖의 사진을 믿으면
       *    둘 다 통과한다. cap 의 정본은 `PersonaActivityLog(kind='post')` 이고,
       *    러너·화면·이 트랜잭션이 **같은 표를 같은 경계(KST 자정)로** 세야 한다.
       */
      const publishedTodayInTx = await tx.personaActivityLog.count({
        where: { kind: 'post', createdAt: { gte: kstDayStart(txNow) } },
      })

      /**
       * ── 🔴 **예약 발행의 최종 권한은 여기다** (2026-09-26 마스터 P0 · 예약 지연) ──
       *    러너 밖의 `judgeCatchUp` 은 로그·사전 필터다. GitHub 예약은 110~408분 늦게 오고,
       *    두 러너가 같은 "발행 0" 사진을 볼 수 있다. 그래서 **같은 판정 함수**를 이 트랜잭션의
       *    시계와 이 트랜잭션이 다시 센 오늘 발행 수로 한 번 더 부른다.
       *    · 운영 창·KST 날짜·도래 슬롯은 `judgeCatchUp` 계약 그대로(시각이 근거 → `local`)
       *    · 하루 목표는 정본 `profileOf(stage).dailyTarget` — 호출자 숫자가 아니다
       *    · 허용: 오늘 발행 수 < min(도래 슬롯 수, 하루 목표)
       *    막히면 아무것도 쓰지 않는다(Post 0 · Queue 0 · ActivityLog 0) — 정상 무발행이다.
       */
      let dailyCap: number
      if (input.mode.kind === 'scheduled') {
        const stage = boundedReleaseStage(input.mode.releaseStage, input.autoReadyEnv ?? {}, txNow)
        const target = profileOf(stage).dailyTarget
        const slot = judgeCatchUp({ stage, now: txNow, trigger: 'local', cron: null, publishedToday: publishedTodayInTx })
        const limit = Math.min(slot.dueCount, target)
        if (!slot.run || !(publishedTodayInTx < limit)) {
          return {
            kind: 'blocked', publishedTodayInTx,
            // 🔴 창 밖이거나 아직 도래 슬롯이 없으면 CLOSED · 도래한 만큼 이미 냈으면 CONSUMED
            code: kstMinuteOfDay(txNow) > PUBLISH_WINDOW_END_MINUTE || slot.dueCount === 0 ? 'SLOT_CLOSED' : 'SLOT_CONSUMED',
            detail: `${stage} · 도래 ${slot.dueCount} · 하루 목표 ${target} · 오늘 발행 ${publishedTodayInTx} — ${slot.reason}`,
          }
        }
        /**
         * 🔴 **같은 후보 경합의 패자** (2026-09-26 마스터). 도래 슬롯이 2 이상이면 슬롯 게이트는
         *    열려 있는데, 이 러너가 고른 후보를 다른 러너가 계획 뒤 먼저 발행했을 수 있다.
         *    그 경우만 정상 무발행으로 가른다 — 넷 다 참이어야 한다:
         *      ① 계획 스냅샷이 **이 행**을 미발행·발행 가능으로 봤다(queueId · status · createdPostId · decidedBy)
         *      ② 지금 이 행이 발행 상태로 바뀌었고 updatedAt 이 계획 뒤다 — 대상 자신의 전환이다
         *      ③ 트랜잭션 안 오늘 발행 수가 러너가 밖에서 본 수보다 늘었다
         *      ④ 그 글의 발행 기록이 **오늘**(txNow 의 KST 날짜) 있다
         *    🔴 전체 발행 수 증가만으로 대상 경합을 증명하지 않는다 — 무관한 다른 글 때문일 수 있다(마스터 반례)
         *    하나라도 아니면(예: 전날 발행된 행을 고른 선택기 결함) 아래 judgePublish 가
         *    ALREADY_PUBLISHED 로 막고 러너는 실패한다.
         */
        const p = input.mode.planned
        const plannedPublishable = p.queueId === row.id && p.createdPostId === null
          && (p.status === 'APPROVED' || p.status === 'EDITED') && p.decidedBy === row.decidedBy
        const transitionedAfterPlan = row.createdPostId !== null && row.status === 'PUBLISHED'
          && row.updatedAt.getTime() > p.updatedAt.getTime()
        if (plannedPublishable && transitionedAfterPlan && publishedTodayInTx > input.publishedToday) {
          const mine = await tx.personaActivityLog.count({
            where: { kind: 'post', targetId: row.createdPostId!, createdAt: { gte: kstDayStart(txNow) } },
          })
          if (mine > 0) {
            return {
              kind: 'blocked', publishedTodayInTx, code: 'TARGET_RACE_LOST',
              detail: `계획 때 발행 ${input.publishedToday} → 지금 ${publishedTodayInTx} · 이 후보는 오늘 다른 러너가 먼저 냈다`,
            }
          }
        }
        dailyCap = target
      } else {
        dailyCap = input.mode.dailyCap
      }

      // 🔴 트랜잭션 안에서 다시 판정한다. 배정 시점의 판정을 믿지 않는다
      const verdict = judgePublish(
        {
          status: row.status,
          createdPostId: row.createdPostId,
          gateVerdict: row.gateVerdict,
          matchedPersonaCode: personaRow?.code ?? null,
          personaStatus: personaRow?.status ?? null,
          personaProviderId: personaRow?.user?.providerId ?? null,
          // 🔴 persona 가 없으면 `null` 이고, judgePublish 가 fail-closed 로 막는다.
          //    여기서 0 으로 눙치면 "없는 persona" 가 실회원 검사를 통과한 것처럼 된다
          personaAccountCount: personaRow?.user?._count.accounts ?? null,
        },
        {
          killSwitchEnabled: sw?.enabled === true,
          // 🔴 **트랜잭션 안에서 다시 센 값**이다. 밖에서 받은 사진을 쓰지 않는다
          publishedToday: publishedTodayInTx,
          // 🔴 예약이면 정본 단계 목표 · 수동 단건이면 주입값 — 위에서 mode 로 정했다
          dailyCap,
        },
      )
      if (!verdict.ok) {
        return { kind: 'blocked', code: verdict.code, detail: verdict.detail, publishedTodayInTx }
      }
      /**
       * 🔴 **충돌 뒤 다시 읽기는 여기서 멈춘다 — 이 아래는 전부 write 다**(만료 전환 · 배정 · Post · Queue · ActivityLog).
       *    여기까지 왔다 = 슬롯도 후보도 아직 소비되지 않았다(낼 수 있다) → 소비 증거 없음. 부르는 쪽이 실패로 만든다.
       */
      if (phase === 'recheck') return { kind: 'recheck-open' }

      const persona = personaRow!

      /**
       * ── ⓪-a 게시판 확정 — 쓴 사람이 정해진 뒤 · 모든 write 앞 ──
       *    정본 `routeBoard(주제, 쓴 사람의 그날 나이)`. 나이는 이 트랜잭션의 시계로 센다.
       *    🔴 나이를 못 읽어도 막지 않는다(진열 정보 — FORTIES) · 사유는 결과에 실어 러너가 로그에 남긴다.
       */
      const age = personaAgeAt({ code: persona.code, birthDate: input.personaBirthDates?.get(persona.code), now: txNow })
      const boardType = routeBoard(display.topic, age.age)
      const notes: string[] = display.topic === 'LIFE' && age.age === null ? [`나이 미상 → ${boardType} (${age.reason})`] : []

      /**
       * ── ⓪-c 🔴 **공개 가치 재판정 — 정본 `judgeSlotRelease` · 트랜잭션 시계** (2026-09-30 · source-slot-v1) ──
       *    hard gate(자동 행 재검증 · gate · 안전 · 중복 · 상한)와 배정은 위에서 이미 통과했다 — 그 결과를 넘긴다.
       *    남은 질문은 하나다: **이 원천이 지금 이 공개 시각에도 대화할 가치가 있는가.**
       *    아니거나 모르면 이 행을 EXPIRED 로 옮기고 끝낸다(Post · ActivityLog · 배정 쓰기 0). 부르는 쪽이 다음 후보로 교체한다.
       */
      const release = judgeSlotRelease({
        gateResults: row.gateResults, slotAt: txNow, now: txNow,
        hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: row.id,
      })
      const baseGate = row.gateResults !== null && typeof row.gateResults === 'object' && !Array.isArray(row.gateResults)
        ? row.gateResults as Record<string, unknown> : {}
      const stamped = { ...baseGate, [RELEASE_STAMP_KEY]: releaseStampOf(release) } as Prisma.InputJsonValue
      if (release.verdict !== 'eligible') {
        /**
         * 🔴 같은 CAS — 읽은 뒤 그 사이 누가 바꿨으면 0건이 되어 롤백한다(아무것도 남지 않는다).
         *    조건 · 값은 `releaseExpireCasOf` 하나다(2026-11-29) — 러너 계획이 `held` 로 뺀 만료 행을 옮길 때도 같은 함수다.
         *    🔴 그 값에 **배정 풀기**가 있다 — 나가지 않은 행이 Persona 의 주간 사용량 · 최소 간격(`matchedAt` 기준)을 먹으면
         *    그 Persona 가 며칠 동안 막힌다(러너가 사람 행 배정을 트랜잭션 앞에서 쓰므로 실제로 생긴다).
         *    🔴 손상 위치(경로 · 종류)도 사유에 남는다 — 감사가 "어느 칸이 깨져 만료됐는가" 를 도장 없이도 읽는다(값 · 원문 없음)
         */
        const expired = await tx.originalPostApprovalQueue.updateMany(releaseExpireCasOf(row, release))
        if (expired.count !== 1) throw new Error(QUEUE_RACE)
        return { kind: 'expired', queueId: row.id, reasons: release.reasons, publishedTodayInTx }
      }

      // ── ⓪-b 🔴 자동 행 배정 — 재검증·발행 판정을 모두 통과한 뒤, 같은 트랜잭션에서 ──
      if (pendingAssign) {
        const assigned = await tx.originalPostApprovalQueue.updateMany({
          where: {
            id: row.id, matchedPersonaId: null, decidedBy: AUTO_DECIDER,
            status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null,
          },
          data: {
            matchedPersonaId: persona.id, matchedAt: txNow,
            matchMeta: input.autoAssign!.matchMeta as Prisma.InputJsonValue,
          },
        })
        // 🔴 그 사이 누가 배정했으면 롤백한다 — 뒤의 쓰기와 함께 되돌아간다
        if (assigned.count !== 1) throw new Error(QUEUE_RACE)
      }

      // ── ① Post ──
      // 🔴 수정본이 있으면 그것이 발행될 글이다
      const data = buildOriginalPostData({
        title: row.editedTitle ?? row.draftTitle,
        content: row.editedBody ?? row.draftBody,
        authorId: persona.userId,
        personaId: persona.id,
        boardType,
      })
      // 🔴 create 직전. 함수가 있다는 것과 그 함수만 쓰인다는 것은 다르다
      assertOriginalPostData(data)
      const post = await tx.post.create({
        data: data as unknown as Prisma.PostUncheckedCreateInput,
        select: { id: true, boardType: true },
      })
      /**
       * ── ①-b 태그 — 글과 같은 트랜잭션(source AUTO) ──
       *    DB 태그 표(`Tag`, active)에 있는 slug 만 쓴다. 없는 slug 는 버리고 사유만 남긴다(막지 않는다).
       */
      const tagRows = display.tags.length === 0 ? [] : await tx.tag.findMany({
        where: { slug: { in: display.tags }, active: true }, select: { id: true, slug: true },
      })
      if (tagRows.length > 0) {
        await tx.postTag.createMany({ data: tagRows.map((t) => ({ postId: post.id, tagId: t.id, source: 'AUTO' as const })) })
      }
      const tagsWritten = display.tags.filter((slug) => tagRows.some((t) => t.slug === slug))
      const tagsMissing = display.tags.filter((slug) => !tagsWritten.includes(slug))
      if (tagsMissing.length > 0) notes.push(`DB 태그 표에 없는 slug ${tagsMissing.join(',')} — 버림`)

      // ── ② Queue ──
      // 🔴 조건부 UPDATE. 읽은 뒤 쓰는 사이에 누가 먼저 발행했으면 0건이 되어 롤백한다
      const updated = await tx.originalPostApprovalQueue.updateMany({
        // 🔴 결정자도 읽은 그대로여야 한다 — 그 사이 도장이 바뀌었으면 0건이 되어 롤백한다
        where: { id: row.id, status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null, decidedBy: row.decidedBy },
        // 🔴 release 도장 — 같은 트랜잭션에서 쓴다(단계 증거 조항 ⑦ 이 읽는다)
        data: { status: 'PUBLISHED', createdPostId: post.id, gateResults: stamped },
      })
      if (updated.count === 0) throw new Error(QUEUE_RACE)

      // ── ③ ActivityLog ──
      // 🔴 cap 의 정본이다. 이것이 빠지면 다음 발행에서 상한이 조용히 열린다
      await tx.personaActivityLog.create({
        data: {
          personaId: persona.id,
          kind: 'post',
          targetId: post.id,
          gateStatus: row.gateVerdict,
          // 🔴 무인 예약 회차만 표식을 남긴다 — 사람이 부른 회차·수동 단건은 그대로 `operator`
          decidedBy: input.mode.kind === 'scheduled' && input.mode.unattended === true
            ? UNATTENDED_PUBLISH_DECIDED_BY : 'operator',
          publishedAt: txNow,
          /**
           * 🔴 **슬롯 소비 기록의 시각도 트랜잭션 시계다** (2026-09-26). 오늘 발행 수는
           *    `createdAt >= kstDayStart(txNow)` 로 센다 — 이 칸을 DB 시계에 맡기면 판정과 기록이
           *    서로 다른 시계를 보게 된다. 운영에서는 두 시계가 같은 순간이다.
           */
          createdAt: txNow,
        },
      })
      // 🔴 검사 전용 — 세 write 뒤 커밋 전 실패를 넣는다(부분 write 가 남지 않는지 본다)
      await deps.fault?.({ attempt: phase, point: 'written' })

      return {
        kind: 'published', postId: post.id, personaCode: persona.code,
        boardType: post.boardType, publishedTodayInTx,
        tags: tagsWritten, displayNote: notes.length === 0 ? null : notes.join(' · '),
      }
    }, {
      /**
       * 🔴 **Serializable 이어야 하는 이유.**
       *    글로벌 일일 상한은 "이 후보가 몇 번째인가" 로 판정한다. 기본 격리에서는 서로 다른
       *    후보의 두 트랜잭션이 같은 스냅샷을 읽어 둘 다 통과한다. Serializable 에서
       *    두 번째 트랜잭션은 직렬화 실패(P2034)로 되돌아간다.
       */
      /**
       *    🔴 충돌 뒤 다시 읽기는 write 가 없다 — 매번 새 트랜잭션 · 한 스냅샷(RepeatableRead)이면 충분하다.
       *    드물게 그래도 충돌로 끝나면 `settleAfterConflicts` 가 다음 대기 뒤 다시 읽는다(세 번째 write 는 아니다).
       */
      isolationLevel: phase === 'recheck' ? 'RepeatableRead' : 'Serializable',
      maxWait: TX_MAX_WAIT_MS,
      timeout: TX_TIMEOUT_MS,
    })
  } catch (err) {
    if (err instanceof Error && err.message === QUEUE_RACE) {
      return { kind: 'error', message: '이미 발행된 후보입니다. 다시 확인해 주세요.' }
    }
    /**
     * 🔴 **직렬화 실패 — 부르는 쪽이 한 번만 다시 시도한다.** 공개 write 는 남지 않았다.
     *    다시 시도는 슬롯·오늘 발행 수를 처음부터 다시 세므로, 이미 소비됐으면 정상 무발행이 된다.
     *    두 번째도 충돌이면 write 없는 다시 읽기(`recheck`)를 일정대로 되풀이해 소비 증거를 찾는다 — 끝까지 없으면 실패다.
     */
    if (isSerializationConflict(err)) return { kind: 'conflict' }
    // 🔴 예외 원문을 호출부로 흘리지 않는다
    return { kind: 'error', message: '발행하지 못했습니다.' }
  }
}
