/**
 * 🔴 **운영 재고 조립은 한 곳이다** (2026-09-24 마스터 지적)
 *
 *   앞판 `stage:probe` 는 APPROVED·미발행 223건을 **전부 `profile:'human'` 으로
 *   하드코딩**해 재고로 넣었다. 그래서 d5 지속 READY 가 나왔다.
 *   같은 시각 배포된 발행 러너의 실제 결과는 **최종 발행 가능 0건** 이었다:
 *   ```
 *   대기열 223 → profile 불일치 214 · 사람 미검토 기계 후보 5 · gate 탈락 3 → 적격 1
 *   남은 1건은 TTL 만료 → 발행 가능 0
 *   ```
 *   축약 조립은 실제보다 강했고, 그 위에서 만든 판정은 거짓이었다.
 *
 * 🔴 **그래서 러너와 probe 가 이 함수 하나를 쓴다.** select · AutoRow 조립 ·
 *    `selectAutoTargets` · 안전 재판정 · QueueCandidate 조립 · TTL · Persona 배정이
 *    전부 여기 있다. 호출부에서 다시 조립하지 않는다.
 *
 * 🔴 읽기만 한다 — DB write 0.
 */
import type { PrismaClient } from '@prisma/client'

import {
  selectAutoTargets, voiceInputOf, profileOf, machineReviewedByHuman, pickPublishTarget,
  type AutoRow, type Reject, type RejectCode,
} from '../../src/lib/original-post-auto-publish'
import { authoritativeGate } from '../../src/lib/auto-ready-repo'
import { prepareCandidates } from '../../src/lib/supply-candidates'
import { judgeVoiceMatch, voiceOfGateResults } from '../../src/lib/original-post-voice-match'
import {
  judgeSlotRelease, matchOpportunitiesToSlots, ELIGIBILITY_WINDOW_MS, SOURCE_CLOCK_SKEW_MS,
  type ReleaseReason, type SlotOpportunity,
} from '../../src/lib/source-slot-release'
import { CYCLES, cycleIndexAt, cyclePublishWindow } from '../../src/lib/cycle-schedule'
import { slotTimesOn } from '../../src/lib/stage-ladder-generic'
import { kstDateString } from '../../src/lib/release-canary'
import { availablePersonasAt } from '../../src/lib/supply-capacity-forecast'
import { draftSpeakerOf } from '../../src/lib/content-core/speaker-load-file'
import { releaseCapsOf, kstMidnight, type ScaleProfile } from '../../src/lib/scale-profile'
import {
  HEARTBEAT_INTERVAL_MINUTES, PER_RUN_MAX, PUBLISH_WINDOW_END_MINUTE, PUBLISH_WINDOW_START_MINUTE,
} from '../../src/lib/publish-slot-catchup'
// 🔴 `installFromEnv` 를 쓰지 않는다 — 그것은 module-global 을 바꾼다(아래 주석)
import { resolveScale } from '../../src/lib/scale-runtime'
import { safetyFilter } from './micro-seed-safety-filter.mjs'
import {
  PERSONA_FOR_MATCH_SELECT, personaForMatchOf, judgeAutoAssignment, TIME_BOUND_ASSIGN_CODES,
} from '../../src/lib/persona-for-match'
import type { PersonaForMatch, BatchAssignment } from '../../src/lib/original-post-persona-match'
import { AUTO_DECIDER, eligibilityOf } from '../../src/lib/auto-ready-v2'
import { UNATTENDED_PUBLISH_DECIDED_BY } from '../../src/lib/original-post-publish-tx'
import { qualityContractReleasable } from '../../src/lib/quality-contract'
import type { QueueCandidate } from '../../src/lib/supply-candidates'

export type PublishLane = 'auto' | 'human'
/** 🔴 발행 lane — 자동 도장 행(`auto-ready:v1`)은 auto, 그 밖(사람 결정)은 human */
export const laneOf = (decidedBy: string | null): PublishLane =>
  (decidedBy ?? '').trim() === AUTO_DECIDER ? 'auto' : 'human'

export type LoadedStock = {
  /** 대기열 (APPROVED·EDITED · 미발행 · 🔴 읽기 범위 `queueReadFromOf` 안 — 그 밖은 어느 슬롯에서도 만료다) */
  queueTotal: number
  /**
   * 🔴 (2026-09-29) 오늘(KST) 자동 target 발행 수 — 자동 READY(`AUTO_DECIDER`) 행이 **무인 표식**으로 나간 것만.
   *    단계 증명일의 "N 슬롯을 자동이 먼저" 가 이 값으로 남은 자리를 센다. fixture 가 주지 않으면 0.
   */
  autoTargetsToday?: number
  /** 🔴 `selectAutoTargets` 를 통과한 자동 발행 후보 */
  targets: AutoRow[]
  /** 🔴 정본 `selectAutoTargets` 가 낸 제외 목록 그대로 — 러너가 그대로 소비한다 */
  rejected: Reject[]
  /** 제외 사유별 개수 — 값이다 */
  rejectedByCode: { code: string; count: number; ids: string[] }[]
  /** 정본과 같은 모양의 후보 — 여기서 profile 을 하드코딩하지 않는다 */
  queueCandidates: QueueCandidate[]
  /**
   * 🔴 **실제로 기계가 만든 행 수** — `decidedBy` 가 `machine:` 으로 시작한다.
   *    이것이 "기계가 만든 후보" 다.
   */
  machineDecided: number
  /**
   * 🔴 **machine profile 로 유효하게 분류된 행 수** — `profileOf(row) === 'machine'`.
   *    promptVersion·model·출처·gateResults 가 기계 계약에 맞는다는 뜻이지,
   *    그 행을 기계가 만들었다는 뜻이 **아니다**. 사람이 손으로 넣어도 여기 들어온다.
   *
   * 🔴 앞판은 이 값 하나를 `machineCandidates` 라 부르며 "기계가 만든 후보" 로
   *    보고했다(2026-09-24 마스터 지적). 두 수는 같지 않다 — 따로 낸다.
   */
  machineProfiled: number
  /** 🔴 사람이 검토를 마친 행 수 */
  humanReviewed: number
  personas: Record<string, unknown>[]
  history: { code: string; matchedAts: Date[] }[]
  publishedToday: number
  /** 🔴 이미 배정된 행을 code 로 바꾸는 표 — 러너가 쓰던 것과 같다 */
  codeOfPersonaId: Map<string, string>
  /**
   * 🔴 **셀렉터가 거른 행까지 포함한 전체 행** (2026-09-25 · auto-ready-v2).
   *    자동 READY 그림자 판정은 `HUMAN_REVIEW_REQUIRED` 로 거른 기계 후보를 봐야 한다.
   *    다시 읽으면 두 번째 조립이 생기므로 여기서 같이 돌려준다. 러너는 쓰지 않는다.
   */
  allRows: AutoRow[]
  /**
   * 🔴 **기존 배정 자동 행 → 그 Persona 의 지금 상태(자기 배정 제외)** (2026-09-25 마스터 P0).
   *    발행 트랜잭션과 같은 조립(`personaForMatchOf(…, { excludeQueueId })`)이다.
   *    Persona 가 없으면 `null`. 상한은 여기서 모른다(규모가 이 재고로 정해진다) —
   *    판정은 상한을 받는 `planPublishBatch` 가 `judgeAutoAssignment` 로 한다.
   */
  pinnedAutoPersona: Map<string, PersonaForMatch | null>
}

/**
 * 🔴 **한 행 → 계획 입력 — 매핑은 여기 하나다** (2026-09-25).
 *    실제 재고(`queueCandidates`)와 자동 READY 그림자 재고가 **같은 함수**로 만들어진다.
 *    둘이 따로 조립하면 그림자 판정이 실제보다 강해진다.
 */
export function queueCandidateOf(
  t: AutoRow, order: number,
  codeOfPersonaId: ReadonlyMap<string, string>,
): QueueCandidate {
  return {
    queueId: t.id, title: t.title, body: t.body, gateVerdict: t.gateVerdict, createdAt: order,
    assignedPersonaCode: t.matchedPersonaId === null
      ? null
      : (codeOfPersonaId.get(t.matchedPersonaId) ?? `__unknown:${t.matchedPersonaId}`),
    ...voiceInputOf(t),
    /**
     * 🔴 **원문 증거는 그 행에 저장된 기록에서 읽는다** (2026-09-30 · source-slot-v1).
     *    앞판은 `MicroSeedRawContent.sourceCapturedAt`(적재기가 쓴 **초안 시각**)을 원문 나이로 넘겼다(A1 ⑨).
     */
    gateResults: t.gateResults,
  }
}

const kstDayStart = (now: Date): Date => {
  const kst = new Date(now.getTime() + 9 * 3600_000)
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - 9 * 3600_000)
}

const DAY_MS = 86_400_000

/**
 * 🔴 **큐 읽기 범위 — 고르는 창 N + 시계 오차** (2026-11-25 밤 4 · 11-19 승인 "큐 읽기 범위" · 2026-12-12 A).
 *    한도는 고르는 창 하나(`ELIGIBILITY_WINDOW_MS`)를 읽는다.
 *    큐 행은 원천을 수집한 뒤에 생기고 수집은 게시 뒤다(`createdAt` ≥ 게시 시각 − 시계 오차). 그래서 이보다 먼저 생긴 행은
 *    어느 슬롯(지금 이후)에서도 게시 뒤 N 을 넘겼다(`SOURCE_TOO_OLD_AT_SLOT`) — 읽지 않는다.
 *    판정을 새로 하지 않는다: 읽힌 행은 전부 그대로 정본 `judgeSlotRelease` 를 지난다(N 안에 생겼어도 게시가
 *    더 이르면 만료다). 상태를 고치지 않는다(DB write 0) — 만료 판정을 받지 못한 채 APPROVED 로 남은 죽은 행이
 *    매 틱 다시 읽히던 것만 멈춘다.
 */
export const queueReadFromOf = (now: Date): Date =>
  new Date(now.getTime() - ELIGIBILITY_WINDOW_MS - SOURCE_CLOCK_SKEW_MS)

/**
 * 🔴 **발행 이력 읽기 범위 — 8일** (2026-11-25 밤 4). 소비자는 `availablePersonasAt`(주간 상한 7일 · 최소 간격) 하나다.
 *    지평이 닿는 가장 먼 자리는 다음 날이다(다음 창 첫 자리) — 그 자리에서 7일을 거슬러도 8일 안이다.
 *    최소 간격은 7일보다 짧다(가장 긴 d1 이 5일) — 8일보다 오래된 발행은 어느 판정도 바꾸지 않는다.
 */
export const HISTORY_LOOKBACK_DAYS = 8

/**
 * 🔴 **발행 러너와 똑같이 읽고 똑같이 조립한다.**
 *    바꾸려면 이 한 곳을 바꾼다 — 그러면 러너와 probe 가 함께 바뀐다.
 */
export async function loadPublishableStock(
  prisma: PrismaClient, now: Date,
  /** 🔴 자동 READY 가 열려 있는가 — 부르는 쪽이 판정해 넘긴다. **기본 닫힘** */
  opts: { autoReadyOpen?: boolean } = {},
): Promise<LoadedStock> {
  const raw = await prisma.originalPostApprovalQueue.findMany({
    where: { status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null, createdAt: { gte: queueReadFromOf(now) } },
    select: {
      id: true, status: true, createdPostId: true, gateVerdict: true,
      promptVersion: true, model: true, matchedPersonaId: true,
      draftTitle: true, draftBody: true, editedTitle: true, editedBody: true,
      gateResults: true, decidedBy: true, decidedAt: true, createdAt: true, editDiff: true, updatedAt: true,
      // 🔴 `sourceCapturedAt` 을 읽지 않는다 — 초안 시각이다(판정 입력이 아니다)
      rawContent: { select: { sourceSite: true } },
    },
    orderBy: { createdAt: 'asc' },
  })
  const rows: AutoRow[] = raw.map((r) => ({
    id: r.id, status: r.status, createdPostId: r.createdPostId, gateVerdict: r.gateVerdict,
    promptVersion: r.promptVersion, model: r.model, matchedPersonaId: r.matchedPersonaId,
    gateResults: r.gateResults,
    title: r.editedTitle ?? r.draftTitle,
    body: r.editedBody ?? r.draftBody,
    sourceSite: r.rawContent.sourceSite,
    draftTitle: r.draftTitle, editedTitle: r.editedTitle,
    decidedBy: r.decidedBy, decidedAt: r.decidedAt, createdAt: r.createdAt, editDiff: r.editDiff, updatedAt: r.updatedAt,
  }))

  // 🔴 안전 재판정 — 저장된 값을 믿지 않는다. 러너와 **같은 함수**다
  const { targets, rejected } = selectAutoTargets(
    rows, (t, b) => safetyFilter({ title: t, body: b }).verdict,
    { autoReadyOpen: opts.autoReadyOpen === true },
  )
  const byCode = new Map<string, string[]>()
  for (const r of rejected) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r.id])
  const rejectedByCode = [...byCode]
    .map(([code, ids]) => ({ code, count: ids.length, ids }))
    .sort((a, b) => b.count - a.count)

  const personaRows = await prisma.persona.findMany({
    where: { status: 'active' }, select: PERSONA_FOR_MATCH_SELECT,
  })
  const codeOfPersonaId = new Map(personaRows.map((r) => [r.id, r.code]))
  /**
   * 🔴 **조립은 `personaForMatchOf` 하나다** (2026-09-25). 발행 트랜잭션도 자동 행 배정 때
   *    같은 함수로 Persona 를 다시 조립한다 — 계획할 때와 쓸 때의 판정이 갈리지 않는다.
   */
  const personas: Record<string, unknown>[] = []
  for (const r of personaRows) personas.push(await personaForMatchOf(prisma, r, now) as unknown as Record<string, unknown>)

  /**
   * 🔴 **기존 배정 자동 행은 그 Persona 를 자기 배정을 빼고 다시 조립한다** (2026-09-25 마스터 P0).
   *    위 `personas` 는 Persona 당 한 번 조립한 값이라 **자기 배정도 센다** — 그대로 판정하면
   *    정상 행이 자기 `matchedAt` 으로 WEEKLY_CAP·TOO_SOON 이 된다. 비활성 Persona 도 읽는다.
   */
  const pinnedAutoPersona = new Map<string, PersonaForMatch | null>()
  for (const t of targets) {
    if ((t.decidedBy ?? '').trim() !== AUTO_DECIDER || t.matchedPersonaId === null) continue
    const pr = await prisma.persona.findUnique({ where: { id: t.matchedPersonaId }, select: PERSONA_FOR_MATCH_SELECT })
    pinnedAutoPersona.set(t.id, pr === null ? null : await personaForMatchOf(prisma, pr, now, { excludeQueueId: t.id }))
  }

  /** 🔴 말투·profile 은 정본 `voiceInputOf` 가 만든다 — 여기서 하드코딩하지 않는다 */
  const queueCandidates: QueueCandidate[] = targets.map((t, i) => queueCandidateOf(t, i, codeOfPersonaId))

  const historyRows = await prisma.personaActivityLog.findMany({
    where: { kind: 'post', createdAt: { gte: new Date(now.getTime() - HISTORY_LOOKBACK_DAYS * DAY_MS) } },
    select: { createdAt: true, persona: { select: { code: true } } },
  })
  const history = personas.map((p) => ({
    code: String(p.code),
    matchedAts: historyRows.filter((l) => l.persona?.code === p.code).map((l) => l.createdAt),
  }))
  const publishedToday = await prisma.personaActivityLog.count({
    where: { kind: 'post', createdAt: { gte: kstDayStart(now) } },
  })
  /** 🔴 오늘 자동 target — 무인 표식 발행 기록 × 자동 READY Queue. 증거 판정(`stage-evidence-repo`)과 같은 두 표식이다 */
  const unattendedToday = await prisma.personaActivityLog.findMany({
    where: { kind: 'post', createdAt: { gte: kstDayStart(now) }, decidedBy: UNATTENDED_PUBLISH_DECIDED_BY },
    select: { targetId: true },
  })
  const unattendedPostIds = [...new Set(unattendedToday.map((l) => l.targetId).filter((t): t is string => t !== null && t !== ''))]
  const autoTargetsToday = unattendedPostIds.length === 0 ? 0 : await prisma.originalPostApprovalQueue.count({
    where: { createdPostId: { in: unattendedPostIds }, status: 'PUBLISHED', decidedBy: AUTO_DECIDER },
  })

  /**
   * 🔴 **사람 검토는 정본 계약으로 센다** (2026-09-24 마스터 지적).
   *    임의의 non-machine 문자열을 사람 검토로 세면 `null`·모르는 값까지 사람이 본 것이 된다.
   */
  const machineDecided = rows.filter((r) => (r.decidedBy ?? '').startsWith('machine:')).length
  const machineProfiled = rows.filter((r) => profileOf(r) === 'machine').length
  const humanReviewed = rows.filter((r) => machineReviewedByHuman(r.decidedBy)).length

  return {
    queueTotal: rows.length, targets, rejected, rejectedByCode, queueCandidates,
    machineDecided, machineProfiled, humanReviewed, personas, history, publishedToday,
    codeOfPersonaId, allRows: rows, pinnedAutoPersona, autoTargetsToday,
  }
}

/**
 * 🔴 **재고를 단계로 나눈다** (2026-09-24 마스터 지적).
 *    `targets.length` 를 "실제 발행 가능 재고" 라고 부르지 않는다 —
 *    TTL·배정을 거쳐야 그날 낼 수 있는 수가 나온다.
 */
/**
 * 🔴 **발행 상한도 한 곳에서 만든다.** 러너와 probe 가 각자 계산하면
 *    같은 단계인데 다른 배정이 나온다 — 그것이 이 파일의 목적을 깬다.
 *    정본은 `src/lib/scale-profile.ts` 다 — 발행 트랜잭션도 같은 함수를 쓴다(2026-09-25).
 */
export { releaseCapsOf }

/**
 * 🔴 **publisher 의 실제 계약대로 센다** (2026-09-24 마스터 지적).
 *
 *    앞판은 `prepared.auto` 를 "publishable" 이라 불렀다. 그것은 **신선도 통과 목록**이지
 *    최종 발행 가능 목록이 아니다. 그리고 `batch.assignments` 에는 `assigned === null`
 *    행도 들어 있다 — 그것을 배정 성공으로 세면 재고가 부풀어 오른다.
 *
 * 🔴 publisher 가 실제로 하는 일:
 *    ```
 *    prepared.auto 로 freshOrdered 를 세우고
 *    brokenRecovery(=recoveryProblem !== null)가 하나라도 있으면 **전체 중단**
 *    pickPublishTarget(freshOrdered, assignedOf, isRecovery) → 이번에 나갈 한 건
 *    ```
 */
export type StockStages = {
  /** ① 전체 미발행 queue */
  queueTotal: number
  /** ② `selectAutoTargets` 통과 */
  selectorTargets: { count: number; ids: string[] }
  /** ③ 🔴 정본 슬롯 판정(`judgeSlotRelease`) eligible — `prepared.auto` 에서 **직접** 가져온다 */
  releaseEligible: { count: number; ids: string[] }
  /** ④ 🔴 배정 **성공** — `assigned !== null` 이고 `recoveryProblem === null` 인 행만 */
  successfullyAssigned: { count: number; ids: string[] }
  /**
   * ⑤ 🔴 **배정까지 끝난 재고.** broken recovery 가 하나라도 있으면 publisher 는
   *    전체를 중단하므로 0 이다 — 배정이 아무리 많아도 그렇다.
   *
   * 🔴 **`runnableNow` 가 아니다** (2026-09-24 마스터 지적). 이 값은
   *    슬롯 · 일 상한 · kill switch · day guard · `--apply` 를 **하나도 보지 않는다.**
   *    그것들을 통과해야 실제로 실행된다 — 여기서 "지금 실행 가능" 이라 부르면
   *    단계 결정이 있지도 않은 실행 허가를 근거로 오른다.
   */
  assignmentReady: { count: number; ids: string[] }
  /**
   * 🔴 **재고 기준으로** 이번 회차에 집히는 한 건 — `pickPublishTarget` 결과다.
   *    🔴 이것도 실행 허가가 아니다. 실행 게이트는 러너의 `judgeApply` 가 따로 본다.
   */
  nextPickedId: string | null
  /** 🔴 전체 중단 사유 — 있으면 `runnableNow` 는 0 이다 */
  brokenRecovery: { id: string; problem: string }[]
  /** 판정 제외 사유별 — 🔴 닫힌 enum(`ReleaseReason`) 값 그대로다 */
  holdsByReason: { reason: ReleaseReason; count: number; ids: string[] }[]
}

export function stageStock(input: {
  loaded: LoadedStock
  caps: Parameters<typeof prepareCandidates>[0]['caps']
  at: Date
}): StockStages {
  const { loaded } = input
  /** 🔴 러너와 **같은 `planPublishBatch`** 를 부른다 — 여기서 다시 판정하지 않는다 */
  const plan = planPublishBatch({ loaded, caps: input.caps, at: input.at })

  /** 🔴 `ReleaseReason` 은 닫힌 enum 이다 — 정규식으로 분류하지 않는다 */
  const holdIds = new Map<ReleaseReason, string[]>()
  for (const h of plan.prepared.held) {
    holdIds.set(h.hold, [...(holdIds.get(h.hold) ?? []), h.queueId])
  }
  const selectorIds = loaded.targets.map((t) => t.id)
  /** 🔴 슬롯 판정 통과는 `prepared.auto` 가 정본이다 */
  const eligibleIds = plan.prepared.auto.map((c) => c.queueId)
  const readyIds = plan.brokenRecovery.length > 0
    ? []
    : plan.freshOrdered.filter((t) => (plan.assignOf.get(t.id)?.assigned ?? null) !== null)
      .map((t) => t.id)

  return {
    queueTotal: loaded.queueTotal,
    selectorTargets: { count: selectorIds.length, ids: selectorIds },
    releaseEligible: { count: eligibleIds.length, ids: eligibleIds },
    successfullyAssigned: { count: plan.assignmentReady.length, ids: plan.assignmentReady },
    assignmentReady: { count: readyIds.length, ids: readyIds },
    nextPickedId: plan.nextPickedId,
    brokenRecovery: plan.brokenRecovery,
    holdsByReason: [...holdIds]
      .map(([reason, ids]) => ({ reason, count: ids.length, ids }))
      .sort((a, b) => b.count - a.count),
  }
}

/**
 * ══ 🔴 **발행 상한 — 러너 · 관제 · 공급이 같은 함수를 부른다** ══
 *
 * 🔴 **단계 입력은 StageDecision 하나다** (2026-09-30 · source-slot-v1). consumer(`stage-consume-exec`)가 결정의
 *    `release` · `capacity` 를 env 로 넣는다. 앞판은 여기서 14일 준비도(`stageVerdicts`) · 하루 시뮬레이션
 *    (`judgeOneDayCanary`) · canary/window 허가(`canaryAuthorization` · `windowAuthorization`)를 다시 계산해
 *    결정을 깎거나 올렸다 — 09-29 TRIAL d3 가 러너에서 d1 로 떨어진 길이다. 전부 지웠다.
 * 🔴 **계산만 한다 — 설치하지 않는다.** 설치는 publisher 만 한다(`applyScale`).
 */
export type ResolvedScale = {
  scale: ReturnType<typeof resolveScale>
  caps: { postsPerWeek: number; minDaysBetween: number }
  dailyCap: number
}

export function resolvePublishScale(input: {
  env: Readonly<Record<string, string | undefined>>
  loaded: LoadedStock
  now: Date
}): ResolvedScale {
  const scale = resolveScale(input.env as never)
  return { scale, caps: releaseCapsOf(scale.releaseProfile), dailyCap: scale.releaseProfile.dailyTarget }
}

/**
 * 🔴 **READY 기회 — 슬롯마다 정본 판정으로 eligible 인가** (2026-09-30).
 *    JIT 공급 수요와 다음 단계 preflight 가 **같은 함수**로 센다(`matchOpportunitiesToSlots` 입력).
 *    · 원천 가치 — `judgeSlotRelease`(그 슬롯 시각 · 이미 hard gate 를 지난 `targets` 만)
 *    · Persona — 기존 배정 Persona 또는 **그 글을 쓴 말투 Persona** 가 그 슬롯에 풀려 있는가
 *      (`availablePersonasAt` · 주간 상한 · 최소 간격). 🔴 `assignmentDeferred` 를 통째로 세지 않는다 —
 *      슬롯 전에 실제로 풀리는 것만 그 슬롯의 기회다. 말투 · 배정을 모르는 사람 행은 배정기가 정한다(통과)
 *    🔴 `autoOnly` — 단계 증명은 자동 READY 만 센다(사람 승인 행은 물량이 아니다).
 */
export function readyOpportunitiesOf(loaded: LoadedStock, opts: {
  caps: { postsPerWeek: number; minDaysBetween: number }
  now: Date
  autoOnly: boolean
}): SlotOpportunity[] {
  const out: SlotOpportunity[] = []
  for (const t of loaded.targets) {
    if (opts.autoOnly && laneOf(t.decidedBy) !== 'auto') continue
    const code = t.matchedPersonaId !== null
      ? (loaded.codeOfPersonaId.get(t.matchedPersonaId) ?? null)
      : draftSpeakerOf(t.gateResults)
    out.push({
      key: t.id,
      personaCode: code,
      validAt: (slotAt) => {
        const free = code === null || availablePersonasAt(loaded.history, slotAt, opts.caps).includes(code)
        return judgeSlotRelease({
          gateResults: t.gateResults, slotAt, now: opts.now, hardGates: { ok: true, codes: [] },
          assignment: free ? { ok: true } : { ok: false, route: 'defer', codes: ['PERSONA_NOT_FREE_AT_SLOT'] },
          tieBreak: t.id,
        }).verdict === 'eligible'
      },
    })
  }
  return out
}

const DAY_MINUTES = 24 * 60

/**
 * 🔴 **지금 공개 창의 끝** — 오늘 KST 자정에서 센 분 · 열린 끝(`[start, end)`). 지금 진행 중인 바퀴(`cycleIndexAt`)의
 *    공개 창(`cyclePublishWindow`) 끝이다. 00:00~00:59 는 전날 23:50 바퀴라 그 창 끝(전날 자정 기준 1520)을
 *    오늘 자정 기준(80)으로 옮긴다 — 옮기지 않으면 지평이 다시 하루 끝까지 열린다(검토 R1).
 *    바퀴를 모르면 null — 추정하지 않는다. 🔴 바퀴 표는 고치지 않는다(`cycle-schedule` 은 읽기만 한다).
 */
function currentWindowEndMinute(nowMinute: number): number | null {
  const idx = cycleIndexAt(nowMinute)
  const w = idx === null ? null : cyclePublishWindow(idx)
  if (w === null) return null
  return nowMinute < CYCLES[0]!.minute ? w.end - DAY_MINUTES : w.end
}

/**
 * 🔴 **가까운 수요 지평 — 지금 창 끝까지 + 다음 창 첫 자리 1칸** (2026-11-25 밤 4 · 판정서 §2.1)
 *    · 지금 창 끝 전 — 발행 heartbeat 가 실제로 낼 수 있는 기회(정규 자리 + 놓친 자리 catch-up). 시뮬레이션은 발행기와 같다:
 *      같은 heartbeat 격자 · 운영 창(마지막 틱 23:55 까지) · 회차 상한 · `도래 슬롯 − 오늘 발행 수` backlog. 밀린 몫은 지금 창의
 *      빈 틱이 받고, 창 끝 틱부터는 다음 창 몫이다.
 *    · 자정을 넘는 창(23:50 바퀴 · 창 다음 날 00:10~01:20) — 23:50~23:59 에는 내일 자리 중 창 끝 전 것(23:50 바퀴 몫 00:10~)도
 *      지금 창 몫이다(2026-12-07 판정 3 · `cycleSlots` 가 그 자리를 달력일 앞자리로 감는다). 22:20 바퀴의 창 끝은 다음 날 00:10 이고,
 *      창 안에 고르게 펴면(2026-12-17 리듬 3판 §S1) 그 바퀴 마지막 자리가 00:00 · 00:05 로 감길 수 있다 — 22:20~23:49 의 지평에는
 *      그 감긴 자리(내일 00:00~00:05)가 지금 창 몫으로 들고, 다음 창 첫 자리(23:50 바퀴의 첫 자리) 1칸이 붙는다. 같은 길이다.
 *    · 다음 창 첫 자리 1칸 — 창 끝 이후 가장 이른 정규 자리(오늘에 없으면 내일). 앞 회차가 그 한 칸을 사 둔다 — 밀림이 다음 창으로
 *      번지지 않는다. 그 자리에서도 게시 뒤 N 안인가는 정본 판정이 본다.
 *      (2026-12-07 근거 재확인 · 밤 4 판정서 §2.1 R3) 이 1칸은 **창 첫 자리가 그 바퀴 공급 회차 직후**라 이번 회차가 그 자리 전에
 *      READY 를 못 낸다는 데서 왔다. 🔴 (2026-12-17 리듬 3판 §S1) 창 안에 고르게 놓으면 그 근거가 좁아진다 — 첫 자리가 창 시작(공급 + 5분)인
 *      것은 몫이 큰 바퀴뿐이고(예: D100 10:00 바퀴 10:20), 몫 1 인 새벽 바퀴의 첫 자리는 창 가운데다(D50 04:00 바퀴 05:35 ·
 *      06:30 바퀴 07:45). 선매는 남긴다(바꾸는 것은 S1 범위 밖 · 12-21 아침 숫자 뒤에 본다). 대신 대기가 길어진다 — 01:15 회차가
 *      05:35 자리를 사 두면 23:50~01:00 에 쓰인 글이 05:35 에 나간다(약 4.5시간 · 앞에서부터일 때 가장 긴 경우 01:00 수집 → 04:20 자리 3.3시간).
 *    · 바퀴를 모르면 빈 지평 — 추정하지 않는다.
 * 🔴 **지운 길 (2026-11-25 밤 4)** — "오늘 운영 창 끝(23:50)까지 전부 + 내일 첫 자리 1칸". 아침 회차가 하루치를 미리 사고,
 *    그 옛 재고가 수요 계산에서 오후 자리를 덮어 오후 회차가 새 글을 덜 샀다(수집→공개 중앙값 3.32h). 그때의 수집 뒤 6시간
 *    만료(2026-12-12 A 에서 게시 뒤 N 으로 바뀜)와 같이 넣었다 — 지평만 길면 먼 자리용 글을 사서 버린다.
 * 🔴 **지운 길 (2026-10-11)** — "오늘 남은 release 슬롯 + 내일 capacity(다음에 증명할 단계) 전체 슬롯".
 *    다음 단계 증명일 전체를 감당하는가는 controller preflight(`judgeNextPreflight` · 증명일 전체 슬롯)가 따로 본다 —
 *    증명 준비도와 오늘 생산량을 섞지 않는다.
 */
export function upcomingSlots(input: {
  now: Date; publishedToday: number; release: ScaleProfile
}): Date[] {
  const dayStart = kstMidnight(input.now)
  const nowMinute = Math.floor((input.now.getTime() - dayStart.getTime()) / 60_000)
  const end = currentWindowEndMinute(nowMinute)
  if (end === null) return []
  const firstHeartbeat = Math.max(
    PUBLISH_WINDOW_START_MINUTE,
    Math.ceil(nowMinute / HEARTBEAT_INTERVAL_MINUTES) * HEARTBEAT_INTERVAL_MINUTES,
  )
  let simulatedPublished = Math.min(input.release.dailyTarget, Math.max(0, input.publishedToday))
  const todayOpportunities: Date[] = []

  for (let minute = firstHeartbeat;
    minute <= PUBLISH_WINDOW_END_MINUTE && minute < end && simulatedPublished < input.release.dailyTarget;
    minute += HEARTBEAT_INTERVAL_MINUTES) {
    const due = input.release.slots
      .filter((slot) => slot.hour * 60 + slot.minute <= minute)
      .reduce((count, slot) => count + slot.count, 0)
    const allowed = Math.min(PER_RUN_MAX, due - simulatedPublished)
    if (allowed <= 0) continue
    const at = new Date(dayStart.getTime() + minute * 60_000)
    for (let i = 0; i < allowed; i += 1) todayOpportunities.push(at)
    simulatedPublished += allowed
  }

  /** 🔴 오늘 자정에서 센 분 — 내일 자리는 1440 이상이다 */
  const minuteOf = (d: Date): number => Math.round((d.getTime() - dayStart.getTime()) / 60_000)
  const today = slotTimesOn(kstDateString(dayStart), input.release)
  const tomorrow = slotTimesOn(kstDateString(new Date(dayStart.getTime() + DAY_MS)), input.release)
  const crossing = tomorrow.filter((d) => minuteOf(d) < end)
  const nextWindowFirst = [...today, ...tomorrow].find((d) => minuteOf(d) >= end)
  return [...todayOpportunities, ...crossing, ...(nextWindowFirst === undefined ? [] : [nextWindowFirst])]
}

/**
 * 🔴 **JIT 수요 재료 — 공급 러너 · 관제가 같은 함수를 부른다** (2026-09-30).
 *    다가오는 슬롯마다 READY 가 **그 슬롯 시각에** eligible 인지 정본으로 판정해 짝짓는다.
 *    🔴 Persona 여력은 **같은 지평 · 같은 눈금(release)** 상한으로 본다 (2026-10-11 Batch A2) —
 *       지평이 지금 공개 단계의 슬롯이므로 준비 단계(capacity) 상한을 섞지 않는다.
 */
export function jitCoverageOf(
  view: { loaded: LoadedStock; resolved: ResolvedScale }, now: Date,
): { slots: number; readyFilled: number; matched: string[]; horizon: Date[]; unfilled: Date[] } {
  const scale = view.resolved.scale
  const slots = upcomingSlots({ now, publishedToday: view.loaded.publishedToday, release: scale.releaseProfile })
  /**
   * 🔴 **자동 READY 만 센다** (2026-10-04 P0-2 보정). 사람 승인 READY 는 정상 발행 후보지만
   *    자동 단계 증명 물량이 아니다(canon §6) — 사람 글이 슬롯을 덮었다고 자동 공급을 닫지 않는다.
   */
  const ready = readyOpportunitiesOf(view.loaded, { caps: releaseCapsOf(scale.releaseProfile), now, autoOnly: true })
  const m = matchOpportunitiesToSlots(slots, ready)
  // 🔴 짝지은 READY 열쇠 · 다가오는 슬롯 · 미충족 슬롯 — 대기 결말 분류와 원천 배정이 **같은 짝짓기**를 쓴다
  return {
    slots: slots.length, readyFilled: m.filled, matched: m.bySlot.filter((k): k is string => k !== null), horizon: slots,
    unfilled: slots.filter((_, i) => m.bySlot[i] === null),
  }
}

/**
 * 🔴 **배정 계획 — 러너의 ③ ~ ③-b 를 그대로 옮긴 순수 함수.**
 *    러너 · `stageStock`/probe · 실행 검사 셋이 **이 함수를 부른다.**
 *    러너에서 이 호출을 떼면 검사가 빨개진다(사본 비교가 아니라 실제 소비다).
 */
export type PublishPlan = {
  prepared: ReturnType<typeof prepareCandidates>
  assignOf: Map<string, ReturnType<typeof prepareCandidates>['batch']['assignments'][number]>
  /** 🔴 `prepared.auto` 순서로 세운 발행 줄 — DB 질의 순서가 아니다 */
  freshOrdered: AutoRow[]
  /** 🔴 하나라도 있으면 러너는 **전체 중단**한다 */
  brokenRecovery: { id: string; problem: string }[]
  /** 배정 성공 — `assigned !== null` 이고 `recoveryProblem === null` */
  assignmentReady: string[]
  /** 🔴 **재고 기준으로** 이번에 집히는 한 건. 실행 허가가 아니다 */
  nextPickedId: string | null
  picked: AutoRow | null
  recovered: boolean
  skipped: AutoRow[]
  waiting: AutoRow[]
  /**
   * 🔴 **기존 배정 자동 행 중 이번 회차에서 뺀 것** (2026-09-25 마스터 P0) — 발행 트랜잭션과
   *    같은 `judgeAutoAssignment` 가 막는 행이다. 🔴 재배정하지 않는다 · 큐 상태도 바꾸지 않는다.
   *    · `autoDeferred`   시간 상한(WEEKLY_CAP·TOO_SOON) — 풀리면 다음 회차에 다시 선두다
   *    · `autoExceptions` 말투·생활사·비활성·실회원·Persona 없음 — 자동 발행에서 빠진 예외다
   */
  autoDeferred: { id: string; codes: string[] }[]
  autoExceptions: { id: string; codes: string[] }[]
  /** 🔴 슬롯 자격은 있는데 배정이 안 된 행과 그 실제 사유 — 러너 로그 · `SLOT_UNFILLED.held` 가 읽는다 */
  unassigned: { id: string; author: string | null; codes: string[]; detail: string }[]
}

/**
 * 🔴 **자격은 있는데 배정이 안 된 글의 실제 사유.** 기계 글은 쓴 사람 본인만 낼 수 있으므로 사유는 그 사람의
 *    막힘이다 — 오늘 이미 씀(TOO_SOON) · 주간 상한(WEEKLY_CAP) · 생활사. 한 문구로 뭉치면 원인이 가려진다.
 *    코드는 정본 `hardFilter` 가 낸 값 그대로다(새 코드 없음).
 *    · 후보는 있는데 자리가 없다 → 같은 사람의 앞 글이 이 배치에서 주간 자리를 다 썼다(WEEKLY_CAP)
 *    · 쓴 사람이 활성 Persona 에 없거나 말투 근거가 없다 → VOICE_MISMATCH
 *    · 쓴 사람이 정해지지 않은 사람 글 → 전원의 막힘 코드를 모은다
 */
export function unassignedReasonOf(
  a: BatchAssignment | undefined, author: string | null,
): { codes: string[]; detail: string } {
  if (a === undefined) return { codes: ['VOICE_MISMATCH'], detail: '배정 계획에 없는 행이다' }
  if (a.eligible.length > 0) {
    return { codes: ['WEEKLY_CAP'], detail: `후보 ${a.eligible.length}명의 주간 자리를 이 배치의 앞 글이 다 썼다` }
  }
  const reasons = author === null
    ? a.blocked.flatMap((b) => b.reasons)
    : a.blocked.find((b) => b.code === author)?.reasons ?? []
  const own = reasons.filter((r) => r.code !== 'VOICE_MISMATCH')
  if (own.length === 0) {
    return { codes: ['VOICE_MISMATCH'], detail: author === null ? '낼 수 있는 Persona 가 없다' : `쓴 사람 ${author} 이(가) 활성 Persona 에 없거나 말투 근거가 없다` }
  }
  const codes = [...new Set(own.map((r) => r.code as string))].sort()
  return {
    codes,
    detail: author === null
      ? `낼 수 있는 Persona 가 없다 (${codes.join(' · ')})`
      : `쓴 사람 ${author} — ${own.map((r) => `${r.code}(${r.detail})`).join(' · ')}`,
  }
}

export function planPublishBatch(input: {
  loaded: LoadedStock
  caps: Parameters<typeof prepareCandidates>[0]['caps']
  at: Date
}): PublishPlan {
  const { loaded } = input
  /**
   * 🔴 **기존 배정 자동 행을 발행 트랜잭션과 같은 판정으로 먼저 본다** (2026-09-25 마스터 P0).
   *    막히는 행을 줄에 두면 신선도 순위에서 앞선 행이 매 회차 다시 선택될 수 있다 —
   *    트랜잭션은 막고, 러너는 멈추고, 뒤의 정상 행이 나가지 못한다.
   *    그래서 그 행만 이번 줄에서 뺀다. 배정은 그대로 두고 다른 Persona 로 바꾸지 않는다.
   */
  const autoDeferred: { id: string; codes: string[] }[] = []
  const autoExceptions: { id: string; codes: string[] }[] = []
  for (const t of loaded.targets) {
    if (!loaded.pinnedAutoPersona.has(t.id)) continue
    const v = judgeAutoAssignment({
      persona: loaded.pinnedAutoPersona.get(t.id) ?? null, gateResults: t.gateResults,
      title: t.title, body: t.body, caps: input.caps ?? {},
    })
    if (!v.ok) (v.route === 'defer' ? autoDeferred : autoExceptions).push({ id: t.id, codes: v.codes })
  }
  const blocked = new Set([...autoDeferred, ...autoExceptions].map((x) => x.id))
  const targets = loaded.targets.filter((t) => !blocked.has(t.id))
  const prepared = prepareCandidates({
    candidates: loaded.queueCandidates.filter((c) => !blocked.has(c.queueId)), personas: loaded.personas as never,
    caps: input.caps, at: input.at,
  })
  const assignOf = new Map(prepared.batch.assignments.map((a) => [a.queueId, a]))
  const orderById = new Map(prepared.auto.map((c, i) => [c.queueId, i]))
  const freshOrdered = targets
    .filter((t) => orderById.has(t.id))
    .sort((a, b) => orderById.get(a.id)! - orderById.get(b.id)!)
  const brokenRecovery = targets
    .map((t) => ({ id: t.id, problem: assignOf.get(t.id)?.recoveryProblem ?? null }))
    .filter((x): x is { id: string; problem: string } => x.problem !== null)
  const assignmentReady = prepared.batch.assignments
    .filter((a) => a.assigned !== null && (a.recoveryProblem ?? null) === null)
    .map((a) => a.queueId)

  /** 🔴 배정이 깨졌으면 아무것도 집지 않는다 — 러너가 여기서 멈추기 때문이다 */
  const r = brokenRecovery.length > 0
    ? { picked: null, recovered: false, skipped: [] as AutoRow[], waiting: [] as AutoRow[] }
    : pickPublishTarget({
      ordered: freshOrdered,
      assignedOf: (id) => assignOf.get(id)?.assigned ?? null,
      /** 복구 여부는 보고용일 뿐 선택 순서를 바꾸지 않는다. */
      isRecovery: (id) => assignOf.get(id)?.recovery === true,
    })
  const unassigned = freshOrdered
    .filter((t) => (assignOf.get(t.id)?.assigned ?? null) === null)
    .map((t) => {
      const author = voiceOfGateResults(t.gateResults)?.personaCode ?? null
      return { id: t.id, author, ...unassignedReasonOf(assignOf.get(t.id), author) }
    })
  return {
    prepared, assignOf, freshOrdered, brokenRecovery, assignmentReady,
    nextPickedId: r.picked?.id ?? null,
    picked: r.picked, recovered: r.recovered, skipped: r.skipped, waiting: r.waiting,
    autoDeferred, autoExceptions, unassigned,
  }
}

/**
 * ══ 🔴 **재고 분류 — 공급과 발행이 같은 답을 쓴다** (2026-09-26) ══
 *
 * 🔴 **무엇이 틀렸나.** 공급 러너(`snapshot`)와 보충기(autofill)는 `readStock` 으로
 *    **형식(profile)만** 셌다. 같은 DB 에서 공급은 "러너가 먹을 수 있는 것 9건",
 *    발행 러너는 "자동 발행 후보 1건 → TTL 만료 → 0건" 이었다(실측 2026-09-26).
 *    9 중 8건은 사람 검토를 기다리는 기계 초안이었다 — 발행 가능 재고가 아니다.
 *
 * 🔴 **그래서 판정을 새로 적지 않는다.** 아래는 이미 계산된 정본 결과를 **나누기만** 한다.
 *    · profile · gate · 검토 — `selectAutoTargets` 가 낸 `rejected` 코드
 *    · 기존 배정 — `planPublishBatch` 의 `autoDeferred`(route defer) · `autoExceptions`(route exception)
 *    · 원천 가치 — `prepareCandidates` 의 `held`(정본 `judgeSlotRelease` 의 닫힌 enum `ReleaseReason`)
 *    · 새 배정 — `batch.assignments` 의 `deferredBy` · `blocked` 사유 · `recoveryProblem` · `brokenRecovery`
 *    시간성 판정은 정본 `TIME_BOUND_ASSIGN_CODES`(WEEKLY_CAP · TOO_SOON) 하나다 — 새 숫자·새 상한이 없다.
 *
 * 🔴 **칸마다 WIP 여부와 복구 주체가 정해져 있다** (2026-09-26 2차 · 마스터 지적).
 *    Persona WIP 는 "그 화자가 곧 낼 글" 이다. 사람 손이 닿거나 시간이 지나면 나갈 글만 WIP 다 —
 *    원천 가치 없음 · 영구 예외 · 깨진 복구가 WIP 를 **영구 점유**하면
 *    그 화자에게는 새 글이 영영 배정되지 않는다(앞판이 그랬다).
 *
 * 🔴 **칸은 겹치지 않고 빠지지 않는다** — 합이 `queueTotal` 이다. 검사가 그것을 단정한다.
 *
 * 🔴 **판은 기록이다 — 옛 판 기계 초안도 WIP 다** (11-19 승인 #10 · `qualityContractMismatch` 는 믿을 수 없는 표식만).
 *    앞판(2026-09-28)은 지금 판이 아닌 행을 전부 이 칸으로 보냈다 — 판을 올린 순간 그때 재고가 영영 나가지 못했다.
 *    이제 자동 도장(`stampRowInTx`) · 발행 선택 · 발행 재검증(`recheckAutoReadyInTx`)이 같은 판정
 *    `qualityContractReleasable`(신뢰 경계 넷)을 부른다 — 지금 판 · 표식이 있는 알려진 옛 판은 나가고,
 *    칸 없음(품질 계약 이전 행 · 앞판 그대로) · 모르는 · 깨진 표식은 영영 자동으로 나가지 않는다 → 그 행만 이 칸(WIP 아님)이다.
 *    · 큐에 그대로 둔다(삭제 0) · 계약 표식을 고쳐 쓰지 않는다 · 사람 검토로는 여전히 나간다
 *    · 🔴 사람이 검토한 행(`founder` → selector 대상)은 이 칸에 오지 않는다 — 기존 뜻 그대로다
 *    · 🔴 자동 적격 행만 `autoReadyPending`(WIP), 경고 행은 `qualityQuarantine`(WIP 아님)이다
 *    판정은 새로 적지 않는다 — selector 가 낸 코드와 정본 `qualityContractReleasable` 을 나누기만 한다.
 */
export type StockBucket =
  | 'publishableNow' | 'haltedByBrokenRecovery'
  | 'autoReadyPending' | 'qualityQuarantine' | 'autoReadyClosed' | 'autoReadyStale'
  | 'assignmentDeferred'
  | 'releaseIneligible' | 'releaseUnknown' | 'recoveryBroken' | 'assignmentException'
  | 'qualityContractMismatch'
  | 'profileMismatch' | 'gateBlocked'

/**
 * 🔴 **누가 풀 수 있는가.**
 *    `none`           풀 것이 없다(지금 나간다) — 또는 영영 나가지 않는다(profile · 없거나 믿을 수 없는 계약 표식)
 *    `time`           시간이 지나면 저절로 풀린다(주간 상한 · 최소 간격)
 *    `human`          운영 장애를 사람이 복구해야 풀린다. 기계 초안 품질 검토에는 쓰지 않는다
 *    `autoReadyGate`  자동 READY 문(스위치 · 증거 · 결함) 또는 다음 자동 도장 회차가 풀어 준다
 */
export type RecoveryOwner = 'none' | 'time' | 'human' | 'autoReadyGate'

export const STOCK_BUCKET_META: Record<StockBucket, { wip: boolean; owner: RecoveryOwner; label: string }> = {
  publishableNow: { wip: true, owner: 'none', label: '지금 발행 가능 (배정까지 끝남)' },
  haltedByBrokenRecovery: { wip: true, owner: 'human', label: '배정은 됐지만 다른 행의 깨진 복구로 러너 전체가 멈췄다' },
  autoReadyPending: { wip: true, owner: 'autoReadyGate', label: '자동 READY 도장 대기 (자동 적격 기계 초안)' },
  qualityQuarantine: { wip: false, owner: 'none', label: '자동 품질 격리 — 발행하지 않고 Persona 자리도 점유하지 않는다' },
  autoReadyClosed: { wip: true, owner: 'autoReadyGate', label: '자동 도장 행 · 자동 READY 문이 닫혔다' },
  autoReadyStale: { wip: false, owner: 'none', label: '자동 도장 뒤 글이 바뀌었다 — 도장 무효 · 자동 격리' },
  assignmentDeferred: { wip: true, owner: 'time', label: '배정 유예 — 주간 상한 · 최소 간격 (시간이 풀면 나간다)' },
  /**
   * 🔴 **원천 가치 없음 — 사람이 살리는 칸이 아니다** (2026-09-30 · source-slot-v1). 앞판의 `ttlExpired`("사람이 버릴지
   *    살릴지") · `freshnessHeld`("사람 검수로") 는 sunk-cost 구제 레인이었다. 이제 발행 러너가 계획 때(그 틱) · 발행 트랜잭션이
   *    고른 순간 EXPIRED 로 옮긴다(2026-11-29 · `release-expire`). 선택기 밖 레거시 행 일괄 만료는 **계획만** 있다(운영 write 승인 필요).
   */
  releaseIneligible: { wip: false, owner: 'none', label: '원천 가치 없음 — 예정 슬롯에서 게시 뒤 ≥ N (만료 예정 · 사람이 살리지 않는다)' },
  releaseUnknown: { wip: false, owner: 'none', label: '원천 증거 모름 — 게시 시각 · 동력 없음 (만료 예정 · backfill 없음)' },
  recoveryBroken: { wip: false, owner: 'human', label: '깨진 복구 — 기존 배정이 쓸 수 없는 Persona' },
  assignmentException: { wip: false, owner: 'human', label: '배정 예외 — 말투 · 생활사 · 비활성 (시간이 풀지 않는다)' },
  qualityContractMismatch: {
    wip: false, owner: 'none',
    label: '품질 계약 표식이 없거나(계약 이전 행) 믿을 수 없는 기계 초안(깨진 모양 · 모르는 판) — 자동 READY · 자동 발행 영구 제외 (큐 보존)',
  },
  profileMismatch: { wip: false, owner: 'none', label: 'profile 불일치 (legacy · 영영 나가지 않는다)' },
  gateBlocked: { wip: false, owner: 'none', label: 'gate · 안전 · 제목 복제 · 빈 글 — 자동 격리' },
}

export const STOCK_BUCKETS: readonly StockBucket[] = Object.keys(STOCK_BUCKET_META) as StockBucket[]

/**
 * 🔴 정본 거절 코드 → 칸. `switch` 라서 코드가 늘면 컴파일이 깨진다.
 * 🔴 `gateResults` 는 **그 행에 저장된 값**이다(`loaded.allRows`). 고치지 않고 읽기만 한다.
 */
function bucketOfReject(code: RejectCode, row: AutoRow | undefined): StockBucket {
  switch (code) {
    case 'PROFILE': case 'PROMPT_VERSION': case 'MODEL': case 'SITE':
      return 'profileMismatch'
    /**
     * 🔴 사람이 검토하지 않은 기계 초안 — 판이 믿을 만하면(지금 판 · 표식이 있는 알려진 옛 판) 자동 적격성을 다시 읽는다.
     *    자동 적격 행만 다음 도장 회차까지 WIP, 경고 행은 자동 품질 격리라 WIP 가 아니다.
     *    칸 없음(계약 이전 행) · 모르는 · 깨진 표식은 자동 경로가 영영 없다 → WIP 아님.
     */
    case 'HUMAN_REVIEW_REQUIRED':
      if (row === undefined || !qualityContractReleasable(row.gateResults)) return 'qualityContractMismatch'
      return eligibilityOf({
        gateVerdict: row.gateVerdict,
        gateResults: row.gateResults,
        title: row.title,
        body: row.body,
      }).auto ? 'autoReadyPending' : 'qualityQuarantine'
    case 'QUALITY_CONTRACT_MISMATCH': return 'qualityContractMismatch'
    // 🔴 한 칸에 합치지 않는다 — 푸는 주체가 다르다
    case 'AUTO_READY_CLOSED': return 'autoReadyClosed'
    case 'AUTO_READY_STALE': return 'autoReadyStale'
    case 'GATE': case 'SAFETY': case 'EMPTY': case 'TITLE_COPIES_SOURCE':
    case 'STATUS': case 'ALREADY_PUBLISHED':
      return 'gateBlocked'
    default: {
      const never: never = code
      return never
    }
  }
}

/**
 * 🔴 정본 슬롯 판정 제외 → 칸. 나이 초과(게시 뒤 N)만 ineligible · 나머지(증거 · 시각 · 동력 모름)는 unknown.
 *    계획의 첫 판정은 hard gate 를 이미 지난 행 · 배정 전(pending)이라 HARD_GATE · NO_PERSONA_AT_SLOT 은 여기 오지 않는다.
 */
function bucketOfHold(hold: ReleaseReason): StockBucket {
  return hold === 'SOURCE_TOO_OLD_AT_SLOT' ? 'releaseIneligible' : 'releaseUnknown'
}

/**
 * 🔴 **새 배정이 안 된 행 — 시간이 풀어 주는가.** 판정을 새로 하지 않는다:
 *    · 후보가 있었는데 자리가 없어 밀렸다(`deferredBy`) → 시간이 푼다
 *    · 그 밖에는 **시간이 풀리면 이 글을 쓸 수 있는 Persona** 가 있어야 유예다. 그 사람은 셋을 모두 만족한다:
 *        ① 말투가 맞다 — 정본 `judgeVoiceMatch`(기계 글은 **그 글을 쓴 voice Persona 한 사람**뿐이다)
 *        ② 비시간성 조건(생활사 · 활성 · 실회원)을 통과한다 — `hardFilter` 가 막은 사유가 없다
 *        ③ 남은 사유가 **시간성(`TIME_BOUND_ASSIGN_CODES`)뿐**이다
 *    · 아무도 없으면 예외다 — WIP 를 점유하지 않는다.
 *
 * 🔴 **왜 ①이 필요한가** (2026-09-26 3차 · 마스터 반례). 배정기는 `hardFilter` 가 막은 사람의 말투를
 *    **보지 않는다** — 막힌 사유 목록에 VOICE_MISMATCH 가 없다. 그래서 "시간 코드만 가진 사람이 있다" 로
 *    추정하면, voice=P03(무자녀 → NO_CHILDREN)인 성인 딸 글이 P01·P02(자녀 있음 · 주간 상한 · 최소 간격)
 *    때문에 유예로 잡혔다. 시간이 풀려도 P01·P02 는 남의 말투이고 P03 은 계속 무자녀다.
 */
function unassignedRoute(a: BatchAssignment | undefined, c: QueueCandidate | undefined): 'defer' | 'exception' {
  if (a === undefined || c === undefined) return 'exception'
  if (a.deferredBy.length > 0) return 'defer'
  const futureWriter = a.blocked.some((b) => b.reasons.length > 0
    && judgeVoiceMatch({ voice: c.voice, personaCode: b.code, profile: c.profile }).ok
    && b.reasons.every((r) => TIME_BOUND_ASSIGN_CODES.includes(r.code)))
  return futureWriter ? 'defer' : 'exception'
}

export type StockClassification = {
  queueTotal: number
  /** 칸별 행 id — 🔴 합이 `queueTotal` 이다 */
  ids: Record<StockBucket, string[]>
  counts: Record<StockBucket, number>
  /**
   * 🔴 **Persona 가 들고 있는 글(WIP)** — `STOCK_BUCKET_META[b].wip` 인 칸의 합이다.
   *    공급이 같은 화자로 또 만들지 않게 센다. 발행 가능 재고가 아니다.
   */
  personaWipIds: string[]
}

export function classifyStock(input: { loaded: LoadedStock; plan: PublishPlan }): StockClassification {
  const { loaded, plan } = input
  const ids = Object.fromEntries(STOCK_BUCKETS.map((b) => [b, [] as string[]])) as Record<StockBucket, string[]>
  /** 🔴 거절 행의 저장된 gateResults — `rejected` 는 `allRows` 에서 나온다(같은 조립) */
  const rowOf = new Map(loaded.allRows.map((r) => [r.id, r]))
  for (const r of loaded.rejected) ids[bucketOfReject(r.code, rowOf.get(r.id))].push(r.id)

  const deferredPinned = new Set(plan.autoDeferred.map((x) => x.id))
  const exceptionPinned = new Set(plan.autoExceptions.map((x) => x.id))
  const heldOf = new Map(plan.prepared.held.map((h) => [h.queueId, h.hold]))
  const brokenIds = new Set(plan.brokenRecovery.map((x) => x.id))
  const halted = plan.brokenRecovery.length > 0
  const ready = new Set(plan.assignmentReady)
  /** 🔴 말투 · profile 은 러너가 배정기에 넘긴 그 후보에서 읽는다(`voiceInputOf`) */
  const candidateOf = new Map(loaded.queueCandidates.map((c) => [c.queueId, c]))
  for (const t of loaded.targets) {
    // 🔴 기존 배정 자동 행 — 발행 트랜잭션과 같은 `judgeAutoAssignment` 의 route 그대로
    if (deferredPinned.has(t.id)) { ids.assignmentDeferred.push(t.id); continue }
    if (exceptionPinned.has(t.id)) { ids.assignmentException.push(t.id); continue }
    const hold = heldOf.get(t.id)
    if (hold !== undefined) { ids[bucketOfHold(hold)].push(t.id); continue }
    if (brokenIds.has(t.id)) { ids.recoveryBroken.push(t.id); continue }
    if (ready.has(t.id)) {
      // 🔴 깨진 복구가 하나라도 있으면 러너는 전체를 멈춘다 — 이 행 탓은 아니다
      (halted ? ids.haltedByBrokenRecovery : ids.publishableNow).push(t.id)
      continue
    }
    const route = unassignedRoute(plan.assignOf.get(t.id), candidateOf.get(t.id))
    ;(route === 'defer' ? ids.assignmentDeferred : ids.assignmentException).push(t.id)
  }
  const counts = Object.fromEntries(STOCK_BUCKETS.map((b) => [b, ids[b].length])) as Record<StockBucket, number>
  const personaWipIds = STOCK_BUCKETS.filter((b) => STOCK_BUCKET_META[b].wip).flatMap((b) => ids[b])
  return { queueTotal: loaded.queueTotal, ids, counts, personaWipIds }
}

/** 사람이 읽는 줄 — 공급 러너 · 보충기가 같은 줄을 찍는다 */
export function describeStockClassification(c: StockClassification): string[] {
  return STOCK_BUCKETS.map((b) => {
    const m = STOCK_BUCKET_META[b]
    return `${String(c.counts[b]).padStart(3)}건  ${b} — ${m.label} · WIP ${m.wip ? '유지' : '아님'} · 복구 ${m.owner}`
  })
}

/**
 * 🔴 **발행 러너가 보는 재고를 공급 쪽에서 똑같이 읽는다** — 조립 순서도 러너와 같다:
 *    `authoritativeGate` → `loadPublishableStock` → `resolvePublishScale` → `planPublishBatch`.
 *    🔴 발행 상한은 **release** 다(러너와 같다). 공급 준비의 capacity 눈금은 여기서 쓰지 않는다.
 *    🔴 읽기만 한다 — `applyScale` 을 부르지 않는다(module-global 불변) · DB write 0.
 */
export async function loadStockClassification(
  prisma: PrismaClient, env: Readonly<Record<string, string | undefined>>, now: Date,
): Promise<{ loaded: LoadedStock; resolved: ResolvedScale; plan: PublishPlan; classification: StockClassification }> {
  const autoOpen = await authoritativeGate(prisma, env as never)
  const loaded = await loadPublishableStock(prisma, now, { autoReadyOpen: autoOpen.open })
  // 🔴 발행 상한은 결정(env 로 들어온 release) 그대로다 — 준비도로 깎지 않는다
  const resolved = resolvePublishScale({ env, loaded, now })
  const plan = planPublishBatch({ loaded, caps: resolved.caps, at: now })
  return { loaded, resolved, plan, classification: classifyStock({ loaded, plan }) }
}
