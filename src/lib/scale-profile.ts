/**
 * 발행 규모 프로필 — 🔴 **capacity 와 공개 release 를 나눈다** (2026-09-08)
 *
 * 🔴 왜 나누는가.
 *    "몇 명을 준비했는가"(capacity)와 "실제로 몇 건을 공개하는가"(release)는 다른 결정이다.
 *    19명을 켜 두고도 공개는 1/day 로 두는 것이 정상이고, 그 반대는 사고다.
 *    한 값으로 묶으면 사람을 늘리는 순간 발행량이 따라 올라간다.
 *
 * 🔴 **운영 설정은 env 로 읽는다.** 예전 판은 `ACTIVE_PROFILE` 이 코드 리터럴이라
 *    규모를 바꿀 때마다 fixture 를 함께 고쳐야 했다 — 그 계약을 없앴다.
 *    설정을 읽지 못하면 **가장 안전한 단계로 떨어진다**(fail-closed).
 *
 * 🔴 이 파일은 계산만 한다. DB 도 네트워크도 없다. env 는 주입받는다.
 *    import 는 하루 시간표(`cycle-schedule` — import 0) 하나다. D20 이상 슬롯이 그 바퀴 표에서 나온다.
 */
import { cycleSlots } from './cycle-schedule'

/** 🔴 재고를 며칠치로 잡는가 */
export const HORIZON_DAYS = 14

/** 🔴 이 구조가 답하는 상한 */
export const MAX_DAILY_TARGET = 100

// ─────────────────────────────────────────────────────────
// 🔴 rolling 7일 경계 — P1-4
// ─────────────────────────────────────────────────────────

/**
 * 🔴 최소 간격 `g` 일 때 **rolling 7일 창에 최대 몇 건**인가.
 *
 *    0일차에 쓰고 `g` 일마다 쓰면 7일 창에 `floor(6/g)+1` 건이 들어간다.
 *    예: g=3 → 0·3·6 일 = **3건**. 옛 판정 `g × w > 7` 은 이것을 9로 보고 거부했다 —
 *    가능한 조합을 막고 있었다.
 */
export function maxPostsPerWeek(minDaysBetween: number): number {
  if (!Number.isInteger(minDaysBetween) || minDaysBetween < 0) return 0
  if (minDaysBetween === 0) return Number.POSITIVE_INFINITY
  return Math.floor(6 / minDaysBetween) + 1
}

/** 🔴 실제로 쓸 수 있는 주간 상한 — 선언한 cap 과 간격이 허용하는 값 중 작은 쪽 */
export function effectiveWeeklyCap(postsPerWeek: number, minDaysBetween: number): number {
  return Math.min(postsPerWeek, maxPostsPerWeek(minDaysBetween))
}

// ─────────────────────────────────────────────────────────
// 🔴 슬롯 — P1-6
// ─────────────────────────────────────────────────────────

/** 🔴 분 단위다. 정시 배열로는 `00:05 KST` 를 표현할 수 없었다 */
export type Slot = { hour: number; minute: number; count: number }

/** `{hour, minute}` → 하루 중 분 */
export function minuteOfDay(s: { hour: number; minute: number }): number {
  return s.hour * 60 + s.minute
}

/** `HH:MM` */
export function slotLabel(s: { hour: number; minute: number }): string {
  return `${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`
}

/** cron 표현 — 🔴 GitHub Actions 는 UTC 다. KST 는 +9 */
export function slotCronUtc(s: { hour: number; minute: number }): string {
  const utcHour = (s.hour - 9 + 24) % 24
  return `${s.minute} ${utcHour} * * *`
}

// ─────────────────────────────────────────────────────────

export type ScaleProfile = {
  /** 하루 몇 건 */
  dailyTarget: number
  /** persona 한 명이 주에 몇 건까지 (선언값) */
  postsPerWeek: number
  /** 같은 persona 가 다시 쓰기까지 최소 며칠 */
  minDaysBetween: number
  /** 🔴 분 단위 슬롯. 합이 `dailyTarget` 이어야 한다 */
  slots: readonly Slot[]
}

/**
 * 🔴 **공개 release 단계 allowlist.**
 *    운영 설정이 이 중 하나를 고른다. 임의 숫자를 받지 않는다 —
 *    슬롯·간격·인원이 함께 검증된 조합만 연다.
 */
export const RELEASE_STAGES = ['d1', 'd3', 'd5', 'd10'] as const
export type ReleaseStage = (typeof RELEASE_STAGES)[number]

/** 🔴 가장 안전한 단계 — 설정을 읽지 못하면 여기로 떨어진다 */
export const SAFEST_STAGE: ReleaseStage = 'd1'

/**
 * 🔴 단계별 프로필. `d10` 의 `postsPerWeek: 5` 는 **실측**이다 —
 *    Pool 19명·주 4건에서 14일 135/140 이었고, 주 5건에서 140/140 이 됐다.
 *    산술 하한(`ceil(70/4)=18명`)은 생활사 hardFilter 를 반영하지 못한다.
 */
/**
 * 🔴 **모든 슬롯은 발행 창 안에 있고, 발행 뒤 60분 안에 댓글 회차가 돈다** (2026-09-12 · 2026-11-23).
 *
 *    옛 판은 네 단계 전부 `00:05 KST` 를 포함했다. 그때 댓글 runner 는 08:07~22:00 에만 돌아
 *    00:05 에 올린 글은 첫 댓글까지 **8시간 이상** 기다렸다 — "첫 댓글은 60분 안" 계약 위반이었다.
 *    (2026-11-22) 댓글 runner 가 24시간 20분 간격으로 돌고, (2026-11-23) 발행 창도 하루 전체가 됐다.
 *    밤 자리가 막혔던 이유(밤에는 첫 댓글이 없다)가 사라졌다 — 새벽 글은 새벽에 나간다.
 *
 * 🔴 **지켜야 할 계약은 넷이다** — 포함 관계는 여기 없다.
 *      ① 단계별 슬롯 수 = `dailyTarget`
 *      ② 모든 슬롯이 발행 창(`PUBLISH_WINDOW_*`) 안
 *      ③ 댓글 runner 가동 전제에서 다음 댓글 회차까지 60분 이하
 *      ④ 워크플로우가 `allStageCronLines()` 를 빠짐없이 예약
 *
 * 🟢 **[현재값]** 지금 배치에서는 d1·d3·d5 가 마침 d10 의 부분집합이고 합집합이 10개다.
 *    🔴 이것은 **관측이지 계약이 아니다.** 창 안이고 댓글 간격을 지키고 슬롯 수가 맞는
 *    유효한 시간 조정이라면, 포함 관계가 깨져도 막지 않는다 — yml 만 함께 갱신하면 된다.
 *
 * 🔴 **첫 댓글 대기 실측**(`planCommentLoopSchedule(500)` 의 72개 슬롯과 대조):
 *    최대 **20분 이하** · 60분 초과 **0건**. fixture 가 이것을 본다.
 *    🔴 **예약표상 값이다** — 댓글 runner 가 등록·loaded 되고 그 stage 가 가동된다는 전제다.
 *    현재 댓글 runner 는 **미등록**이므로 운영 SLA 달성 실적이 아니다.
 */
export const PROFILES: Readonly<Record<ReleaseStage, ScaleProfile>> = {
  // 🔴 지금 운영 중 — 오전 한 편. 댓글 회차 09:46 가 16분 뒤에 받는다
  d1: { dailyTarget: 1, postsPerWeek: 1, minDaysBetween: 5, slots: [{ hour: 9, minute: 30, count: 1 }] },
  d3: {
    dailyTarget: 3, postsPerWeek: 3, minDaysBetween: 2,
    slots: [{ hour: 9, minute: 30, count: 1 }, { hour: 13, minute: 30, count: 1 }, { hour: 19, minute: 0, count: 1 }],
  },
  d5: {
    dailyTarget: 5, postsPerWeek: 4, minDaysBetween: 1,
    slots: [
      { hour: 8, minute: 10, count: 1 }, { hour: 10, minute: 50, count: 1 }, { hour: 13, minute: 30, count: 1 },
      { hour: 16, minute: 10, count: 1 }, { hour: 19, minute: 0, count: 1 },
    ],
  },
  // 🔴 80~90분 간격 — 하루가 고르게 채워져야 "계속 사람이 있다" 로 보인다
  d10: {
    dailyTarget: 10, postsPerWeek: 5, minDaysBetween: 1,
    slots: [
      { hour: 8, minute: 10, count: 1 }, { hour: 9, minute: 30, count: 1 }, { hour: 10, minute: 50, count: 1 },
      { hour: 12, minute: 10, count: 1 }, { hour: 13, minute: 30, count: 1 }, { hour: 14, minute: 50, count: 1 },
      { hour: 16, minute: 10, count: 1 }, { hour: 17, minute: 30, count: 1 }, { hour: 19, minute: 0, count: 1 },
      { hour: 20, minute: 30, count: 1 },
    ],
  },
}

// ─────────────────────────────────────────────────────────
// 🔴 러너 단계 — D20·D30·D50 (2026-09-29 generic scheduler 배선) · D100 (2026-12-07 배선)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **러너가 돌릴 수 있는 단계 — `RELEASE_STAGES` 위에 D20·D30·D50·D100 을 얹는다.**
 *
 *    `RELEASE_STAGES`·`PROFILES` 는 **d1~d10 그대로 둔다.** 발행 예약 합집합
 *    (`allStageSlots` → launchd 발행 러너 plist)이 정본으로 쓴다 — 예약 10회를 늘리지 않는다.
 *    🔴 (2026-09-30) GitHub `auto-publish.yml` 예약은 지웠다 — 두 번째 schedule owner 였다.
 *    D100 용량표(`d100-capacity.schedulerSupportOf`)는 이 러너 프로필을 읽는다.
 *    D20 이상은 **로컬 heartbeat 격자** 로만 돈다. 슬롯이 전부 그 격자 위에 있어서
 *    정시판 예약 없이도 catch-up 이 도래한 슬롯을 낸다(`stage-scheduler-check` 가 격자·창·첫 댓글 3회를 본다).
 *
 * 🔴 **D100 (2026-12-07 · FABLE-1207 판정 4 ②).** 목록에 없으면 d100 을 받은 모든 문이 d1(하루 1건)로 떨어졌다
 *    (`resolveRuntimeStage`). 이제 d100 은 러너 단계다 — 프로필 · 댓글 한도 칸 · Persona 간격 칸을 갖는다.
 *    자리는 D20 이상과 같은 바퀴 비중(`cycleSlotsOf(100)`)이고, 지금 격자(한 틱 한 건)로는 네 바퀴에 몫이 담기지 않아
 *    **자리가 비어 있다** — 프로필 계약(`verifyProfile`)이 막고 그 단계 관문은 `SLOTS_INFEASIBLE` 로 닫힌다.
 *    자리는 격자 작업(`cycle-schedule`)이 담기게 하면 저절로 채워진다 — 여기 손으로 적지 않는다.
 *
 * 🔴 **이 목록에 있다고 열리는 것이 아니다.** 목록은 scheduler/profile 지원일 뿐이다.
 *    사다리가 스스로 오르는 맨 위 칸은 `LADDER_TOP_STAGE`(stage-decision-contract · 지금 d50)다 — d100 열림은 그 한 줄을 바꾸는 PR 이다.
 *    그 아래 칸의 시험은 preflight 의 hard gate(남은 슬롯의 물리 발행 용량 · Persona · 비용 · runner 등)가 연다.
 *    `SORAN_CAPACITY_STAGE` 는 사람이 정하는 천장이 아니라 controller 가 결정의 준비 단계(`capacity`)를 consumer 에 넘기는 env 다.
 */
export const RUNTIME_STAGES = ['d1', 'd3', 'd5', 'd10', 'd20', 'd30', 'd50', 'd100'] as const
export type RuntimeStage = (typeof RUNTIME_STAGES)[number]

/** 🔴 D20 이상 Persona 발행 간격 — 새 숫자가 아니라 d10 운영값 그대로다 */
const EXTENDED_CAPS = { postsPerWeek: PROFILES.d10.postsPerWeek, minDaysBetween: PROFILES.d10.minDaysBetween }

/**
 * 🔴 **D100 Persona 발행 간격 — d100 칸에만 둔다** (2026-12-07 창업자 승인 · Fable 판정 4 ④ · 140×7÷7=140 여유 40%).
 *    글 쓰는 사람 140명 × 주 5편 ÷ 7 = 정확히 100 이라 D20~D50 값이면 여유가 0 이다 → 한 사람 하루 간격 0 · 주 상한 7.
 *    D1~D50 값은 그대로다(`EXTENDED_CAPS`). 발행 트랜잭션 · 러너 · 관문이 `releaseCapsOf(profileOf('d100'))` 하나로
 *    이 칸을 읽는다 — 다른 파일에 다시 적지 않는다. 명단(`AUTHOR_ROSTER`)을 줄이면 여유를 다시 잰다(`author-roster-check` ③).
 */
const D100_CAPS = {
  // 2026-12-07 창업자 승인 · Fable 판정 4 ④ · 140×7÷7=140 여유 40%
  postsPerWeek: 7,
  // 2026-12-07 창업자 승인 · Fable 판정 4 ④ · 한 사람 하루 간격 0
  minDaysBetween: 0,
}

export type SlotDerivation =
  | { ok: true; slots: Slot[] }
  | { ok: false; problems: readonly string[] }

/**
 * 🔴 **하루 n 건의 바퀴 비중 슬롯** — 정본 `cycleSlots`(바퀴 몫을 그 바퀴의 공개 창에 편 분)를 슬롯 모양으로만 바꾼다.
 *    한 분에 한 건(count 1). 담기지 않으면(바퀴 몫 > 그 창의 틱 수) 만들지 않는다 — 늦은 자리로 메우지 않는다.
 */
export function cycleSlotsOf(n: number): SlotDerivation {
  const d = cycleSlots(n)
  return d.ok
    ? { ok: true, slots: d.minutes.map((m) => ({ hour: Math.floor(m / 60), minute: m % 60, count: 1 })) }
    : { ok: false, problems: d.problems }
}

/** 담기지 않으면 빈 슬롯 — 프로필 계약(`verifyProfile`)이 막고, 그 단계 관문은 `SLOTS_INFEASIBLE` 로 닫힌다 */
const derivedSlots = (n: number): Slot[] => {
  const d = cycleSlotsOf(n)
  return d.ok ? d.slots : []
}

/**
 * 🔴 **러너 프로필 — d1~d10 은 `PROFILES` 그대로, D20 이상은 바퀴 비중 슬롯(`cycleSlotsOf`)을 계산한다.**
 *    숫자는 바퀴 표(`cycle-schedule`) 한 곳이다 — 손으로 옮긴 슬롯 표가 없다.
 *    `stage-scheduler-check` 가 창 · heartbeat 격자 · 발행 뒤 60분 안 댓글 회차 3번 · 바퀴별 몫을 대조한다.
 */
export const RUNTIME_PROFILES: Readonly<Record<RuntimeStage, ScaleProfile>> = {
  ...PROFILES,
  d20: { dailyTarget: 20, ...EXTENDED_CAPS, slots: derivedSlots(20) },
  d30: { dailyTarget: 30, ...EXTENDED_CAPS, slots: derivedSlots(30) },
  d50: { dailyTarget: 50, ...EXTENDED_CAPS, slots: derivedSlots(50) },
  d100: { dailyTarget: 100, ...D100_CAPS, slots: derivedSlots(100) },
}

export const isRuntimeStage = (v: unknown): v is RuntimeStage =>
  typeof v === 'string' && (RUNTIME_STAGES as readonly string[]).includes(v)

/** 🔴 러너 단계의 프로필 — 정본은 `RUNTIME_PROFILES` 하나다 */
export function profileOf(s: RuntimeStage): ScaleProfile {
  return RUNTIME_PROFILES[s]
}

/** 🔴 러너 단계 중 가장 높은 것 — d100. 🔴 사다리가 스스로 오르는 천장이 아니다(`LADDER_TOP_STAGE`) */
export const HIGHEST_RUNTIME_STAGE: RuntimeStage = RUNTIME_STAGES[RUNTIME_STAGES.length - 1]!

// ─────────────────────────────────────────────────────────
// 🔴 운영 설정 — env 주입. 코드 리터럴이 아니다
// ─────────────────────────────────────────────────────────

/** 공개 release 단계를 정하는 env 이름 */
export const RELEASE_ENV = 'SORAN_RELEASE_STAGE'
/** 준비된 capacity 단계 — 사람을 몇 단계까지 켜 뒀는가 */
export const CAPACITY_ENV = 'SORAN_CAPACITY_STAGE'

/**
 * 🔴 **`resolveStage`(d1~d10 만 받는 env 해석)를 지웠다** (2026-09-30). `resolveRuntimeStage` 와 허용 목록이 달라
 *    release 가 d20 이 되면 d1 로 떨어뜨려 읽었다(A2 C9). 러너 단계 해석은 `resolveRuntimeStage` 하나다.
 */
export type RuntimeStageResolution = {
  stage: RuntimeStage
  fromEnv: boolean
  fallbackReason: string | null
}

/**
 * 🔴 **env → 러너 단계** (2026-09-29). 허용 목록은 `RUNTIME_STAGES` 다.
 *    모르는 값은 **가장 안전한 단계**로 떨어진다. d100 은 (2026-12-07) 목록에 들어 그대로 읽힌다.
 */
export function resolveRuntimeStage(raw: string | undefined, label = 'release'): RuntimeStageResolution {
  const v = (raw ?? '').trim()
  if (v === '') return { stage: SAFEST_STAGE, fromEnv: false, fallbackReason: `${label} 설정이 없다 — 가장 안전한 ${SAFEST_STAGE} 로 둔다` }
  if (!isRuntimeStage(v)) {
    return { stage: SAFEST_STAGE, fromEnv: false, fallbackReason: `${label} 설정 "${v}" 는 러너 단계가 아니다 (${RUNTIME_STAGES.join('·')}) — ${SAFEST_STAGE} 로 둔다` }
  }
  return { stage: v, fromEnv: true, fallbackReason: null }
}

/**
 * 단계 순서 비교 — 공개량이 준비량을 넘지 못하게 한다.
 * 🔴 러너 단계 전체(`RUNTIME_STAGES`) 위의 순서다 — d1~d10 의 순서는 예전과 같다(0·1·2·3).
 */
export function stageRank(s: RuntimeStage): number {
  return RUNTIME_STAGES.indexOf(s)
}

export type ProfileProblem = string

/** 🔴 프로필이 자기모순이 아닌가 — rolling 경계로 본다 */
export function verifyProfile(p: ScaleProfile): ProfileProblem[] {
  const out: ProfileProblem[] = []
  if (!Number.isInteger(p.dailyTarget) || p.dailyTarget < 1 || p.dailyTarget > MAX_DAILY_TARGET) {
    out.push(`dailyTarget ${p.dailyTarget} — 1~${MAX_DAILY_TARGET} 정수여야 한다`)
  }
  if (!Number.isInteger(p.postsPerWeek) || p.postsPerWeek < 1) out.push(`postsPerWeek ${p.postsPerWeek} — 1 이상 정수`)
  if (!Number.isInteger(p.minDaysBetween) || p.minDaysBetween < 0) out.push(`minDaysBetween ${p.minDaysBetween} — 0 이상 정수`)
  // 🔴 rolling 7일 경계 — `g × w > 7` 이 아니다
  const max = maxPostsPerWeek(p.minDaysBetween)
  if (Number.isFinite(max) && p.postsPerWeek > max) {
    out.push(`주 ${p.postsPerWeek}건인데 간격 ${p.minDaysBetween}일로는 7일에 최대 ${max}건 — 도달할 수 없다`)
  }
  if (p.slots.length === 0) out.push('slots 가 비었다')
  for (const s of p.slots) {
    if (!Number.isInteger(s.hour) || s.hour < 0 || s.hour > 23) out.push(`슬롯 시각 ${s.hour} — 0~23`)
    if (!Number.isInteger(s.minute) || s.minute < 0 || s.minute > 59) out.push(`슬롯 분 ${s.minute} — 0~59`)
    if (!Number.isInteger(s.count) || s.count < 1) out.push(`슬롯 ${slotLabel(s)} count ${s.count} — 1 이상`)
  }
  const mins = p.slots.map(minuteOfDay)
  if (new Set(mins).size !== mins.length) out.push('같은 시각 슬롯이 두 번 있다')
  const total = p.slots.reduce((n, s) => n + s.count, 0)
  if (total !== p.dailyTarget) out.push(`슬롯 합 ${total} ≠ 목표 ${p.dailyTarget}`)
  return out
}

export type Derived = {
  dailyPublishCap: number
  stockTarget: number
  stockMin: number
  stockWarn: number
  /** 🔴 산술 최소 인원 — 실제 검증치가 아니다 */
  personasNeededArithmetic: number
  /** 간격까지 반영한 실효 주간 상한 */
  effectiveWeeklyCap: number
  postsInHorizon: number
  slotCount: number
}

export function derive(p: ScaleProfile): Derived {
  const eff = effectiveWeeklyCap(p.postsPerWeek, p.minDaysBetween)
  return {
    dailyPublishCap: p.dailyTarget,
    stockTarget: p.dailyTarget * HORIZON_DAYS,
    stockMin: Math.max(1, Math.ceil(p.dailyTarget * 5)),
    stockWarn: Math.max(1, Math.ceil(p.dailyTarget * 3)),
    // 🔴 **산술값이다.** 생활사 hardFilter 를 반영하지 않는다 —
    //    READY 판정에 이 값만 쓰면 안 된다 (`scale-readiness` 가 시뮬레이션으로 판정한다)
    personasNeededArithmetic: Math.ceil((p.dailyTarget * 7) / eff),
    effectiveWeeklyCap: eff,
    postsInHorizon: p.dailyTarget * HORIZON_DAYS,
    slotCount: p.slots.length,
  }
}

/** 🔴 슬롯을 시각순으로 펴서 하나씩 — 중복 실행에도 전역 cap 이 지켜지는지 계산에 쓴다 */
export function expandSlots(p: ScaleProfile): { minuteOfDay: number; label: string; index: number }[] {
  const out: { minuteOfDay: number; label: string; index: number }[] = []
  let i = 0
  for (const s of [...p.slots].sort((a, b) => minuteOfDay(a) - minuteOfDay(b))) {
    for (let k = 0; k < s.count; k += 1) { out.push({ minuteOfDay: minuteOfDay(s), label: slotLabel(s), index: i }); i += 1 }
  }
  return out
}

export function describeProfile(p: ScaleProfile): string {
  const d = derive(p)
  return `${p.dailyTarget}/day · 주 ${p.postsPerWeek}건(실효 ${d.effectiveWeeklyCap}) · 최소 ${p.minDaysBetween}일`
    + ` · 재고 ${d.stockTarget}건 · 슬롯 ${p.slots.map(slotLabel).join(' ')}`
}

// ─────────────────────────────────────────────────────────
// 🔴 단계 감속(`safeStageFor` · `StageVerdict`)을 지웠다 (2026-09-30 · source-slot-v1)
//
//    14일 준비도 판정으로 공개 단계를 깎던 규칙이다 — 러너(`resolveScale`)와 controller 가 함께 썼다.
//    정본: 14일 완성 글 재고는 지속 준비도가 아니다. 단계는 StageDecision 하나가 정하고,
//    그 결정은 운영 증거 PASS + `judgeNextPreflight` 로 오른다 · 운영 신호 브레이크로만 내려간다.
// ─────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────
// 🔴 시간축 — **두 개다. 섞으면 준비도가 부풀거나 깎인다** (2026-09-08)
//
//    ① `nextSlotAnchor`   그 단계의 **다음 실제 발행 슬롯**. 러너·화면이 "다음에 언제
//       나가는가" 를 말할 때 쓴다. 오늘 몫이 남았으면 오늘, 다 채웠으면 내일이다.
//
//    ② `horizonStart`     **준비도 14일 지평의 시작점.** 언제나 다음 KST 운영일 0시다.
//
//    🔴 왜 나눠야 하는가 — ②에 ①을 쓰면 두 가지가 동시에 깨진다.
//       · **오늘 몫이 한 번 더 계산된다.** d10 에서 오늘 3건을 내고 13:25 를 시작점으로
//         잡으면, 예측기는 그 지점부터 하루를 세어 **오늘 하루에 10건을 다시 배정**한다
//         (= 오늘 13건). 재고·인원이 실제보다 넉넉해 보인다.
//       · **단계 비교가 성립하지 않는다.** d1 은 내일 00:05, d10 은 오늘 13:25 가 되어
//         서로 다른 창(그것도 반나절짜리 조각 하루가 섞인 창)을 비교하게 된다.
//
//    🔴 그래서 지평은 **모든 단계가 같은, 완전한 KST 운영일 14일**이다.
//       오늘(이미 일부가 지나갔고 이미 일부를 낸 날)은 지평에 넣지 않는다.
// ─────────────────────────────────────────────────────────

const DAY_MS = 86_400_000
const KST_OFFSET_MS = 9 * 3600_000

/** KST 자정 (UTC Date) — 하루 경계는 러너와 같아야 한다 */
export function kstMidnight(now: Date): Date {
  const k = new Date(now.getTime() + KST_OFFSET_MS)
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - KST_OFFSET_MS)
}

/**
 * 🔴 그 단계의 **다음 실제 발행 슬롯**.
 *
 *    · 오늘 이미 그 단계의 하루 상한을 채웠으면 → 내일 첫 슬롯
 *    · 아니면 오늘 남은 슬롯 중 `now` 이후 첫 번째, 없으면 내일 첫 슬롯
 *
 *    🔴 슬롯이 여러 건을 내는 경우(`count > 1`)도 슬롯 단위로 본다 —
 *       한 슬롯이 3건을 내면 그 슬롯 하나가 3건을 담당한다.
 */
export function nextSlotAnchor(p: ScaleProfile, input: { now: Date; publishedToday: number }): Date {
  const midnight = kstMidnight(input.now)
  const minutes = [...p.slots].map(minuteOfDay).sort((a, b) => a - b)
  const first = minutes[0] ?? 0
  if (minutes.length === 0) return new Date(midnight.getTime() + DAY_MS)
  // 🔴 오늘 상한을 채웠으면 오늘 남은 슬롯은 의미가 없다
  if (input.publishedToday >= p.dailyTarget) {
    return new Date(midnight.getTime() + DAY_MS + first * 60_000)
  }
  const elapsed = Math.floor((input.now.getTime() - midnight.getTime()) / 60_000)
  const next = minutes.find((m) => m > elapsed)
  return next === undefined
    ? new Date(midnight.getTime() + DAY_MS + first * 60_000)
    : new Date(midnight.getTime() + next * 60_000)
}

/**
 * 🔴 **준비도 지평의 시작점 — 다음 KST 운영일 0시.**
 *
 *    · 단계에 의존하지 않는다. d1·d3·d5·d10 이 **같은 창**을 본다
 *    · 오늘은 지평에 들어가지 않는다 — 이미 일부가 지나갔고 이미 일부를 냈다.
 *      조각 하루를 하루로 세면 그날 상한이 두 번 계산된다
 *    · 그래서 `publishedToday` 를 보지 않는다. 오늘 몫은 지평 밖이라 뺄 것도 더할 것도 없다
 *
 *    🔴 이 값이 `nextSlotAnchor` 와 같아지면 위 두 성질이 깨진다. fixture 가 그것을 본다.
 */
export function horizonStart(now: Date): Date {
  return new Date(kstMidnight(now).getTime() + DAY_MS)
}

/** 🔴 지평이 덮는 KST 운영일 수 — 재고 지평과 같은 값이어야 한다 */
export const HORIZON_ANCHOR_DAYS = HORIZON_DAYS

/** 🔴 주입을 잊었을 때 쓰이는 값. 지금 운영값과 정확히 같다 */
export const SAFEST_PROFILE: ScaleProfile = PROFILES[SAFEST_STAGE]

/**
 * 🔴 **단계 → Persona 발행 상한 — 정본은 여기 하나다** (2026-09-25 자리 이동).
 *    공용 로더에 있던 것을 발행 트랜잭션도 쓰도록 `src/lib` 로 옮겼다. 러너·probe·발행
 *    트랜잭션이 **같은 단계에서 같은 상한**을 얻는다. 숫자를 따로 받지 않는다.
 */
export const releaseCapsOf = (p: ScaleProfile): { postsPerWeek: number; minDaysBetween: number } => ({
  postsPerWeek: effectiveWeeklyCap(p.postsPerWeek, p.minDaysBetween),
  minDaysBetween: p.minDaysBetween,
})
