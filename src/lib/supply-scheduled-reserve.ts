/**
 * 정기 공급 회차 몫 보호 — 🔴 **순수 판정. 파일·네트워크·env 읽기 0**
 *
 * 막는 사고 (2026-09-28 실측):
 *   손으로 돌린 공급 회차 17번이 하루 예산을 먼저 다 썼고, 그 뒤 정기 회차는 요청마다 `DAILY_EXHAUSTED`
 *   로 막혀 초안이 0건이었다. 장부는 "누가 먼저 왔는가"만 봤고, 하루 생산의 근거인 정기 회차의 몫을
 *   아무도 지키지 않았다.
 *
 * 규칙 하나 — **남은 회차의 몫은 그 회차의 7일 실측이다** (`allocateScheduledReserve` · 2026-12-11):
 *   오늘 아직 끝나지 않은 정기 회차(바퀴마다 하나 · `SUPPLY_RUN_SLOTS_KST`)가 남은 하루 예산을 나눠 갖는다.
 *   · 몫 = 같은 시각 회차가 지난 7일 하루에 쓴 금액의 평균 × `SLOT_SHARE_HEADROOM`. 쓴 날이 `SLOT_SHARE_MIN_SAMPLES`
 *     보다 적으면 미측정 — 미측정 회차의 몫은 옛 균등 몫(남은 예산 ÷ 남은 회차)이다(새 회차 시각은 저절로 미측정이다).
 *   · 몫 합이 남은 예산을 넘으면 비례로 줄인다 — 어느 회차에서 봐도 다른 회차 몫이 남은 예산을 넘지 않는다.
 *   · 정기 회차는 다른 회차의 남은 몫만 남긴다. 몫 밖에 남는 예산은 먼저 온 정기 회차가 쓴다.
 *   · 손 실행(수동 · 창 밖 kickstart · 잠에서 깬 회차)은 남은 회차 전부의 몫을 남긴 나머지만 쓴다.
 *   · 마지막 회차의 창이 끝나면 남은 예산이 풀린다.
 *   하루 총액은 여기서 정하지 않는다 — `min(env 하루 예산, 날짜별 계약 천장)` 이다.
 *   🔴 막는 사고(2026-12-10 KST 01:15 실측): 옛 규칙(남은 예산 ÷ 남은 회차 — 똑같이)은 새벽 회차에 $1.80 ÷ 13 만 주어
 *      그 회차 초안 요청 22번부터 `SCHEDULED_RESERVE` 9건이 막혔다. 그날 공급 장부 지출은 $1.12(천장의 62%)였다 —
 *      낮 회차들은 똑같이 나눈 몫만큼 쓰지 않는다.
 *
 * 🔴 **정기 회차를 무엇으로 아는가 — 호출자가 넘기는 인자가 아니다.**
 *    launchd 는 자기가 띄운 프로세스에 `XPC_SERVICE_NAME=<job label>` 을 넣는다.
 *    공급 job 은 `stage-consume-exec` → `supply-process` → 판정·초안 자식으로 env 를 그대로 물려준다.
 *    · `--trigger=...` 같은 **인자**나 `SORAN_*` env 는 보지 않는다 — 손으로 넣을 수 있는 칸이다.
 *    · 라벨은 **정확히 공급 job 하나**여야 한다. 다른 soransoran job(댓글 러너 등)은 정기 공급이 아니다.
 *    · 라벨이 맞아도 **회차 창 밖이면 수동**이다 — 아무 때나 kickstart 로 띄운 회차나
 *      잠에서 깬 뒤 늦게 뜬 회차가 정기 몫을 쓰지 못하게 한다. 요청 시각은 **벽시계**다.
 *    · 요청 시각뿐 아니라 **회차 시작 시각**도 같은 창이어야 한다(`supplyRunKindOf`).
 *    · 표식이 없거나 모르면 **수동**이다(fail-closed — 떼어 둔 몫을 지키는 쪽).
 *    🔴 남는 빈틈: 사람이 일부러 `XPC_SERVICE_NAME=com.soransoran.supply-process` 를 적고
 *       회차 창 안에서 손으로 돌리면 정기로 보인다. 실수로는 생기지 않는 경로다 — 숨기지 않고 적는다.
 */

import { SUPPLY_RUN_SLOTS_KST, SUPPLY_RUN_WINDOW_MS, type SupplyRunSlot } from './supply-schedule-contract'
import type { LedgerEntry, SpendProtect } from './llm-ledger'
import { supplyApprovedDailyUsdOf } from './supply-cost-envelope'

export type { SpendProtect }

/** 🔴 launchd 가 넣는 env 이름 — 이 값을 호출자가 정하지 않는다 */
export const LAUNCHD_LABEL_ENV = 'XPC_SERVICE_NAME'

/** 🔴 정기 공급 job 의 label — `com.soransoran.supply-process.plist.template` 의 `Label` 과 같아야 한다(검사가 대조) */
export const SUPPLY_PROCESS_LAUNCHD_LABEL = 'com.soransoran.supply-process'

/** 회차 하나의 창 — 정본은 `SUPPLY_RUN_WINDOW_MS`. 창이 끝나면 회차가 돌았든 안 돌았든 그 몫을 푼다 */
export const SCHEDULED_RUN_WINDOW_MS = SUPPLY_RUN_WINDOW_MS

/**
 * 지난 장부를 보는 기간(일) — 두 곳이 같은 값을 쓴다.
 *   · `missingTodayLedgerVerdict` ① — 오늘 장부 파일이 없을 때 "최근 장부가 있었는가"
 *   · 회차 몫 실측 — 같은 시각 회차가 지난 며칠 하루에 쓴 금액(`slotHistoryFrom` · 호출부가 세션 시작 때 한 번 읽는다)
 */
export const SCHEDULED_COST_LOOKBACK_DAYS = 7

/**
 * 🔴 측정 회차 몫 = 지난 날 평균 × 이 배수 — 실측보다 큰 날을 받아 줄 여유(숫자 1/2).
 *    🟣 Q9 설계는 1.5 였다. 12-03~12-10 장부 재생에서 1.5 는 다른 회차 12개의 몫이 하루 천장의 대부분을 묶어
 *    새벽 회차가 다시 막혔다(12-07 01:15 보류 14 → 10 · 12-10 04:15 보류 6 → 8). 1.2 는 같은 재생에서 보류 0
 *    (1.3 도 0 · 1.4 는 3). 하루 회차 실측 합이 천장에 가까워지면 ③ 비례 축소가 몫을 줄인다.
 */
export const SLOT_SHARE_HEADROOM = 1.2

/** 🔴 같은 시각 회차가 쓴 날이 이보다 적으면 미측정이다 — 하루 이틀 값으로 몫을 정하지 않는다(숫자 2/2) */
export const SLOT_SHARE_MIN_SAMPLES = 3

export type SlotKst = SupplyRunSlot

export type SupplyRunKind = 'scheduled' | 'manual'

const DAY_MS = 86_400_000
const KST_OFFSET_MS = 9 * 3_600_000

/** 그 순간이 속한 KST 날짜의 00:00 (UTC ms) */
function kstMidnightMs(now: Date): number {
  const shifted = now.getTime() + KST_OFFSET_MS
  return shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) - KST_OFFSET_MS
}

export type SlotWindow = {
  /** 사람이 읽는 이름 — `2026-09-28 14:15` · 🔴 장부 `runSlot` 에 이 값이 그대로 적힌다 */
  label: string
  startMs: number
  endMs: number
}

/** 슬롯 이름(`YYYY-MM-DD HH:MM`, KST) → 시작 시각(UTC ms). 모양이 틀리면 `null` */
export function slotStartMsOf(label: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/.exec(label)
  if (m === null) return null
  const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00.000+09:00`)
  return Number.isFinite(t) ? t : null
}

/**
 * 🔴 **어제·오늘 슬롯의 창.** 어제 것도 보는 이유 — 자정 가까운 슬롯의 창이 자정을 넘으면
 *    그 회차의 요청은 **오늘 장부**에 적힌다. 지금은 자정을 넘는 창이 없다 — 23:50 바퀴의 공급은
 *    24:05 가 아니라 **00:05 로 접혀**(`SUPPLY_CYCLE_MINUTES`) 새 날의 첫 회차로 뜨고 그 날 장부에 든다(하루 회차 수는 같다).
 *    바퀴 시각을 옮기는 날 조용히 틀리지 않게 둔다.
 */
export function slotWindowsAround(
  now: Date, slots: readonly SlotKst[] = SUPPLY_RUN_SLOTS_KST, windowMs: number = SCHEDULED_RUN_WINDOW_MS,
): SlotWindow[] {
  const today0 = kstMidnightMs(now)
  const out: SlotWindow[] = []
  for (const day0 of [today0 - DAY_MS, today0]) {
    const date = new Date(day0 + KST_OFFSET_MS).toISOString().slice(0, 10)
    for (const s of slots) {
      const startMs = day0 + (s.hour * 60 + s.minute) * 60_000
      out.push({
        label: `${date} ${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`,
        startMs, endMs: startMs + windowMs,
      })
    }
  }
  return out
}

/** 🔴 지금 그 창 안에 있는 슬롯 — 정기 회차로 인정하는 근거 */
export function activeSlotAt(
  now: Date, slots: readonly SlotKst[] = SUPPLY_RUN_SLOTS_KST, windowMs: number = SCHEDULED_RUN_WINDOW_MS,
): SlotWindow | null {
  const t = now.getTime()
  return slotWindowsAround(now, slots, windowMs).find((w) => w.startMs <= t && t < w.endMs) ?? null
}

/**
 * 🔴 **아직 끝나지 않은 슬롯** — 창 끝이 지금보다 뒤이고, 그 몫이 **오늘 장부**에 들어갈 것.
 *
 *    · 지금 도는 슬롯(창 안)도 포함한다 — 정기 회차가 도는 **동안** 손 실행이 그 몫을 먹으면 안 된다.
 *    · 끝난 슬롯은 뺀다 — 마지막 슬롯의 창이 끝나면 0 개다(몫이 풀린다).
 *    · 오늘 KST 날짜 기준이다. 자정이 지나면 새 날의 회차 전부가 다시 잡힌다(장부 파일도 새 날이다).
 */
export function pendingSlotsAt(
  now: Date, slots: readonly SlotKst[] = SUPPLY_RUN_SLOTS_KST, windowMs: number = SCHEDULED_RUN_WINDOW_MS,
): SlotWindow[] {
  const t = now.getTime()
  const today0 = kstMidnightMs(now)
  const tomorrow0 = today0 + DAY_MS
  return slotWindowsAround(now, slots, windowMs)
    // 🔴 창이 오늘 장부 날짜와 겹치고(어제 슬롯은 자정을 넘긴 것만), 아직 끝나지 않았다
    .filter((w) => w.endMs > t && w.endMs > today0 && w.startMs < tomorrow0)
}

/**
 * 🔴 **정기 회차인가.** 라벨이 공급 job **정확히 하나**이고, 요청 시각과 **회차 시작 시각**이
 *    **같은 슬롯 창 안**일 때만이다. 그 밖은 전부 수동이다 — 표식이 없음 · 다른 job · 창 밖 kickstart ·
 *    늦게 뜬 launchd 회차 · 창 안에서 시작했지만 잠들었다가 **다른 창에서 깨어난** 회차.
 *
 * 🔴 **잠·늦은 복귀 규칙** — 요청 시각만 보면 두 가지가 샌다(2026-09-29 실측 재현):
 *    ① 아침 회차가 시작 직후 잠들었다 점심 회차 창에서 깨면, 그 회차의 남은 요청이 **점심 회차 몫**으로
 *       정기 판정을 받았다 — 제 회차가 아닌 몫을 먹고, 점심 정기 회차가 굶는다.
 *    ② 회차 시각 몇 분 전에 kickstart 로 뜬 회차가 회차 시각을 넘기면 그 뒤 요청이 그 회차 몫을 받았다.
 *    그래서 `runStartedAt`(회차가 **실제로 시작한** 가장 이른 시각)도 같은 창이어야 한다.
 *    · 창이 다르거나 시작 시각이 창 밖 → 순수 예산 보호 계산에서는 **수동**이다. 다만 공급 launchd 라벨로
 *      시작한 운영 세션은 처음부터 창 밖이거나 자기 창이 끝난 뒤면 새 유료 요청을 시작하지 않는다
 *      (`SupplyLlmSession`) — 다음 자연 슬롯이 이어받는다. launchd 라벨이 없는 진짜 손 실행만 수동 몫 규칙을 쓴다.
 *    · `runStartedAt === null` = 시작 시각을 **모른다**(깨진 `SORAN_RUN_AT` 등) → 순수 예산 계산은 수동.
 *      운영 `SupplyLlmSession`은 부모 값이 있었는데 깨진 경우 호출 시작 전에 hard block 한다.
 *    · `undefined` = 이 호출이 시작 시각을 따로 주지 않았다 → 요청 시각과 같다고 본다(순수 계산·시험용).
 *      🔴 운영 경로(`supplyProtectFromEnv`)는 **언제나** 값을 준다 — 세션 검사가 그것을 본다.
 */
export function supplyRunKindOf(
  env: Readonly<Record<string, string | undefined>>, now: Date,
  slots: readonly SlotKst[] = SUPPLY_RUN_SLOTS_KST, windowMs: number = SCHEDULED_RUN_WINDOW_MS,
  runStartedAt?: Date | null,
): { kind: SupplyRunKind; why: string; slot: string | null } {
  const label = (env[LAUNCHD_LABEL_ENV] ?? '').trim()
  if (label !== SUPPLY_PROCESS_LAUNCHD_LABEL) {
    return {
      kind: 'manual', slot: null,
      why: label === '' ? `${LAUNCHD_LABEL_ENV} 없음 — 손 실행으로 본다` : `launchd 라벨이 공급 job 이 아니다 (${label})`,
    }
  }
  const slot = activeSlotAt(now, slots, windowMs)
  if (slot === null) {
    return { kind: 'manual', slot: null, why: '공급 job 라벨이지만 슬롯 창 밖이다 — kickstart · 늦게 뜬 회차로 본다' }
  }
  if (runStartedAt !== undefined) {
    if (runStartedAt === null || !Number.isFinite(runStartedAt.getTime())) {
      return { kind: 'manual', slot: null, why: '회차 시작 시각을 모른다 — 정기로 인정하지 않는다(fail-closed)' }
    }
    const startSlot = activeSlotAt(runStartedAt, slots, windowMs)
    if (startSlot === null || startSlot.label !== slot.label) {
      return {
        kind: 'manual', slot: null,
        why: `회차가 ${slot.label} 창 안에서 시작하지 않았다(시작 ${startSlot?.label ?? '창 밖'})`
          + ' — 잠에서 깬·창 밖에서 뜬 회차는 손 실행으로 본다',
      }
    }
  }
  return { kind: 'scheduled', slot: slot.label, why: `정기 슬롯 ${slot.label} 창 안` }
}

// ─────────────────────────────────────────────────────────
// 🔴 오늘 장부 파일이 없을 때 — "사용액 0" 으로 믿어도 되는가 (2026-09-30)
// ─────────────────────────────────────────────────────────

export type MissingTodayVerdict = { ok: true; why: string } | { ok: false; reason: string }

/**
 * 🔴 **공급 장부의 오늘 파일이 없다 — 그것을 "오늘 쓴 돈 0" 으로 읽어도 되는가.**
 *
 *    장부 저장소는 없는 파일을 빈 장부로 읽는다. 그래서 오늘 파일을 옮기거나 지우면
 *    그날 쓴 것이 0 으로 돌아가 **새 하루 예산**이 열렸다(A4 진단 §5 ②).
 *
 *    **오늘 파일이 없는 것이 정상인 경우** — 전부 허용한다:
 *      ① 최근 `SCHEDULED_COST_LOOKBACK_DAYS` 일 장부가 하나도 없다 — 새 장부이거나 오래 꺼져 있었다
 *      ② 오늘 첫 정기 회차 시각 전이다 — 자정 직후의 첫 호출
 *      ③ 이 요청이 **정기 회차**다 — 호스트가 앞 회차 동안 꺼져 있었던 날, 정기 회차가 그날 첫 줄을 연다
 *    그 밖(최근 장부가 있고 · 첫 회차 시각이 지났고 · 손 실행)은 **보류**다 — 호출부가 `LEDGER_ERROR` 로 막고
 *    오늘 파일을 만들지 않는다(만들면 다음 요청부터는 "있는 파일" 이 되어 규칙이 한 번만 걸린다).
 *
 *    🔴 **잃는 것** — 호스트가 꺼져 있다 켜진 날, 그날 첫 정기 회차가 돌기 전의 손 실행은 막힌다.
 *    🔴 **남는 빈틈** — 사람이 오늘 파일과 최근 7일 파일을 **모두** 옮기면 ① 로 허용된다. 오늘 파일만 지운 뒤
 *       다음 **정기** 회차가 새 파일을 열면 그 회차는 새 장부 기준으로 쓴다 — 실수로는 생기지 않는 경로라 적어 둔다.
 */
export function missingTodayLedgerVerdict(input: {
  now: Date
  todayExists: boolean
  /** 어제부터 `SCHEDULED_COST_LOOKBACK_DAYS` 일 중 하나라도 장부 파일이 있다 */
  recentDaysExist: boolean
  kind: SupplyRunKind
  slots?: readonly SlotKst[]
}): MissingTodayVerdict {
  if (input.todayExists) return { ok: true, why: '오늘 장부가 있다' }
  if (!input.recentDaysExist) {
    return { ok: true, why: `최근 ${SCHEDULED_COST_LOOKBACK_DAYS}일 장부가 없다 — 새 장부(또는 오래 꺼져 있었다)로 본다` }
  }
  const slots = input.slots ?? SUPPLY_RUN_SLOTS_KST
  const today0 = kstMidnightMs(input.now)
  const firstStart = Math.min(...slots.map((s) => today0 + (s.hour * 60 + s.minute) * 60_000))
  if (!Number.isFinite(firstStart) || input.now.getTime() < firstStart) {
    return { ok: true, why: '오늘 첫 정기 회차 전이다 — 오늘 첫 호출이 파일을 연다' }
  }
  if (input.kind === 'scheduled') {
    return { ok: true, why: '정기 회차가 오늘 첫 줄을 연다 — 앞 회차 동안 꺼져 있었던 날' }
  }
  return {
    ok: false,
    reason: '오늘 공급 장부 파일이 없다 — 최근 장부는 있고 오늘 첫 정기 회차 시각이 지났다.'
      + ' 🔴 파일이 옮겨졌거나 지워졌을 수 있어 "오늘 쓴 돈 0" 으로 읽지 않는다(손 실행 보류).'
      + ' 다음 정기 회차가 오늘 장부를 열면 풀린다',
  }
}

// ─────────────────────────────────────────────────────────
// 배분 — 🔴 남은 회차의 몫 = 그 회차의 7일 실측
// ─────────────────────────────────────────────────────────

/** 🔴 한 줄이 여력에서 차지하는 금액 — `tallyOf` 와 같은 규칙(정산이면 정산액 · 열린 예약이면 예약액) */
function spendOf(e: LedgerEntry): number {
  if (e.stage === 'countTokens' || e.status === 'blocked') return 0
  if (e.status === 'settled' && e.settledUsd !== null) return e.settledUsd
  return e.reservedUsd ?? 0
}

const isScheduledTag = (e: LedgerEntry): e is LedgerEntry & { runSlot: string } =>
  e.runKind === 'scheduled' && typeof e.runSlot === 'string' && e.runSlot !== ''

/**
 * 슬롯 이름(`YYYY-MM-DD HH:MM`) → 날을 넘어 같은 회차를 묶는 열쇠 `HH:MM`. 모양이 틀리면 `null`.
 * 🔴 열쇠는 회차 **시각**이다 — 바퀴 순번이 아니다. 바퀴가 늘거나(새 시각) 옮겨지면 그 시각은 표본 0 에서 시작한다.
 */
export function slotTimeOf(label: string): string | null {
  return slotStartMsOf(label) === null ? null : label.slice(11)
}

/** 회차 시각(`HH:MM`) → 지난 날마다 그 회차가 쓴 금액. 그 회차가 쓰지 않은 날은 들어 있지 않다 */
export type SlotHistory = ReadonlyMap<string, readonly number[]>

/**
 * 🔴 **지난 날 장부들 → 회차 시각별 하루 지출** — 순수 함수. 읽기는 호출부가 한다(세션 시작 1회).
 *
 *    하루 값 = 그날 장부에서 그 시각 정기 회차 표식이 붙은 줄의 지출 합(`spendOf` — 여력 규칙과 같은 금액).
 *    🔴 0 과 "안 셌다" 를 섞지 않는다 — 그 회차가 쓴 것이 없는 날(장부 파일이 없음 · 깨짐 · 회차가 안 돌았음 ·
 *       요청이 전부 막혔음)은 표본이 아니다. 0 을 넣으면 쉰 날이 몫을 깎는다.
 */
export function slotHistoryFrom(days: readonly (readonly LedgerEntry[])[]): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const entries of days) {
    const dayBySlot = new Map<string, number>()
    for (const e of entries) {
      if (!isScheduledTag(e)) continue
      const t = slotTimeOf(e.runSlot)
      if (t !== null) dayBySlot.set(t, (dayBySlot.get(t) ?? 0) + spendOf(e))
    }
    for (const [t, usd] of dayBySlot) {
      if (Number.isFinite(usd) && usd > 0) out.set(t, [...(out.get(t) ?? []), usd])
    }
  }
  return out
}

export type SlotAllocation = {
  label: string
  /** 이 회차의 몫 — 측정이면 7일 평균 × 배수, 미측정이면 남은 예산 ÷ 남은 회차. 합이 넘치면 비례 축소 뒤 */
  shareUsd: number
  /** 지난 날 표본이 `SLOT_SHARE_MIN_SAMPLES` 이상인가 */
  measured: boolean
  /** 그 회차가 오늘 이미 쓴 것(정산 + 열린 예약) */
  spentUsd: number
  /** 아직 지켜 줄 몫 = max(0, 몫 − 쓴 것) */
  claimUsd: number
}

export type ScheduledAllocation = {
  /** 남은 회차가 나눠 갖는 예산 = 천장 − 남은 회차 밖에서 쓴 것(끝난 회차 · 손 실행). 0 이상 */
  basisUsd: number
  /** 몫 합이 `basisUsd` 를 넘어 곱한 비율(넘지 않으면 1) */
  scale: number
  slots: SlotAllocation[]
  /** 🔴 이 요청이 건드릴 수 없는 몫 — 손 실행이면 전부, 정기 회차면 자기 회차를 뺀 나머지 */
  reservedForOthersUsd: number
}

/**
 * 🔴 **남은 예산을 남은 정기 회차에 그 회차의 7일 실측대로 나눈다.**
 *
 *    `capUsd` 는 `min(env 하루 예산, 계약 천장)` 이다. `todayEntries` 는 **오늘 장부 전체**(잠금 안에서 읽은 것).
 *    `ownSlot` 은 이 요청이 정기 회차면 그 회차 이름, 손 실행이면 `null`. `slotHistory` 는 `slotHistoryFrom` 의 값이다.
 *
 *    ① 나눌 예산 B = 천장 − (남은 회차 밖에서 쓴 것). 남은 회차가 이미 쓴 금액은 자기 몫에서만 빠진다.
 *    ② 측정 회차 몫 = 그 시각 회차의 지난 날 평균 × `SLOT_SHARE_HEADROOM`(표본 `SLOT_SHARE_MIN_SAMPLES` 이상).
 *       미측정 회차 몫 = B ÷ 남은 회차(옛 균등 몫). 표본이 하나도 없으면 전부 미측정 = 옛 식 그대로다.
 *       🔴 「측정 몫을 뺀 나머지 ÷ 미측정 수」(🟣 Q9 설계)는 재생에서 표본이 모이는 첫 며칠 미측정 회차를 새로 굶겼다
 *          (12-06 01:15 · 12-07 04:15) — 측정 몫이 큰 날 미측정 회차가 부스러기만 받는다.
 *    ③ 몫 합 > B 면 전부 같은 비율로 줄인다 — 어느 회차에서 봐도 다른 회차 몫 합 ≤ B(자기 여력이 음수가 되지 않는다).
 *    ④ 회차 j 의 남은 몫 = max(0, 몫 − 그 회차가 쓴 것). 몫 밖에 남는 예산(측정 몫 합 < B)은 먼저 온 정기 회차가 쓴다.
 *    회차 수가 바뀌어도(13 → 14) 이 식은 그대로다 — 회차 수를 여기 적지 않는다.
 */
export function allocateScheduledReserve(input: {
  pending: readonly SlotWindow[]
  capUsd: number
  todayEntries: readonly LedgerEntry[]
  ownSlot: string | null
  slotHistory: SlotHistory
}): ScheduledAllocation {
  let used = 0
  const spentBySlot = new Map<string, number>()
  for (const e of input.todayEntries) {
    const s = spendOf(e)
    used += s
    if (s !== 0 && isScheduledTag(e)) spentBySlot.set(e.runSlot, (spentBySlot.get(e.runSlot) ?? 0) + s)
  }
  const pendingSpent = input.pending.reduce((sum, w) => sum + (spentBySlot.get(w.label) ?? 0), 0)
  const cap = Number.isFinite(input.capUsd) ? Math.max(0, input.capUsd) : 0
  const basisUsd = Math.max(0, cap - (used - pendingSpent))
  // ② 측정 몫 — 표본이 모자라면 null(미측정)
  const measuredShares = input.pending.map((w): number | null => {
    const t = slotTimeOf(w.label)
    const days = (t === null ? undefined : input.slotHistory.get(t)) ?? []
    if (days.length < SLOT_SHARE_MIN_SAMPLES) return null
    return (days.reduce((sum, x) => sum + x, 0) / days.length) * SLOT_SHARE_HEADROOM
  })
  // 미측정 — 옛 균등 몫
  const equalShare = input.pending.length === 0 ? 0 : basisUsd / input.pending.length
  const rawShares = measuredShares.map((m) => m ?? equalShare)
  // ③ 비례 축소
  const rawSum = rawShares.reduce((sum, x) => sum + x, 0)
  const scale = rawSum > basisUsd ? basisUsd / rawSum : 1
  const slots = input.pending.map((w, i) => {
    const shareUsd = rawShares[i]! * scale
    const spentUsd = spentBySlot.get(w.label) ?? 0
    return { label: w.label, shareUsd, measured: measuredShares[i] !== null, spentUsd, claimUsd: Math.max(0, shareUsd - spentUsd) }
  })
  const reservedForOthersUsd = slots
    .filter((s) => s.label !== input.ownSlot)
    .reduce((sum, s) => sum + s.claimUsd, 0)
  return { basisUsd, scale, slots, reservedForOthersUsd }
}

/**
 * 🔴 **이 요청에 적용할 보호 조건.** 순수 함수 — env · 시각 · 장부 줄을 **받는다**.
 *
 *    손 실행:  남은 정기 회차 **전부**의 남은 몫을 떼어 두고, 천장은 계약 천장이다.
 *              계약 천장이 미승인(`null`)이면 0 이다 — 손 실행은 아무것도 못 쓴다(fail-closed).
 *    정기 회차: **자기 말고** 남은 회차들의 남은 몫을 떼어 둔다. 천장은 계약 천장(미승인이면 env 만).
 */
export function supplySpendProtectAt(input: {
  env: Readonly<Record<string, string | undefined>>
  now: Date
  /** 오늘 장부 줄 — 없으면 빈 장부 */
  todayEntries?: readonly LedgerEntry[]
  /** env 하루 예산 — `null`/없음이면 계약 천장만 본다(그때 장부 판정은 어차피 `NO_BUDGET`) */
  dailyUsd?: number | null
  slots?: readonly SlotKst[]
  windowMs?: number
  ceilingUsd?: number | null
  /**
   * 🔴 이 회차가 **실제로 시작한** 가장 이른 시각 — `supplyRunKindOf` 의 잠·늦은 복귀 규칙.
   *    `null` 은 모름(→ 수동). 없으면(`undefined`) 요청 시각과 같다고 본다(순수 계산·시험용).
   */
  runStartedAt?: Date | null
  /**
   * 회차 시각별 지난 날 지출(`slotHistoryFrom`). 없으면 빈 이력 — 전부 미측정이라 남은 예산 ÷ 남은 회차다(순수 계산·시험용).
   * 🔴 운영 경로(`supplyProtectFromEnv`)는 **언제나** 세션이 읽은 이력을 준다.
   */
  slotHistory?: SlotHistory
}): { kind: SupplyRunKind; why: string; slot: string | null; allocation: ScheduledAllocation; protect: SpendProtect } {
  const slots = input.slots ?? SUPPLY_RUN_SLOTS_KST
  const windowMs = input.windowMs ?? SCHEDULED_RUN_WINDOW_MS
  const k = supplyRunKindOf(input.env, input.now, slots, windowMs, input.runStartedAt)
  const pending = pendingSlotsAt(input.now, slots, windowMs)
  // 🔴 천장은 요청 시각의 KST 날짜 계약이 정한다(장부 기록 · preflight 와 같은 정본 `supplyApprovedDailyUsdOf`)
  const contract = input.ceilingUsd === undefined
    ? supplyApprovedDailyUsdOf(new Date(input.now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10))
    : input.ceilingUsd
  // 🔴 손 실행은 천장 미승인을 0 으로 읽는다. 정기 회차는 천장이 없으면 env 예산만 본다
  const ceiling: number | null = k.kind === 'manual' ? (contract ?? 0) : contract
  const daily = input.dailyUsd ?? null
  const capUsd = ceiling === null ? (daily ?? 0) : daily === null ? ceiling : Math.min(daily, ceiling)
  const allocation = allocateScheduledReserve({
    pending, capUsd, todayEntries: input.todayEntries ?? [], ownSlot: k.slot, slotHistory: input.slotHistory ?? new Map(),
  })
  const protectedOthers = allocation.slots.filter((s) => s.label !== k.slot && s.claimUsd > 0)
  const own = allocation.slots.find((s) => s.label === k.slot)
  const measuredN = allocation.slots.filter((s) => s.measured).length
  return {
    ...k, allocation,
    protect: {
      reservedForOthersUsd: allocation.reservedForOthersUsd,
      ceilingUsd: ceiling,
      // ▸ 사람이 읽는 한 줄 — 남은 예산을 남은 회차 몇 개가 어떻게 나누는가
      reason: `남은 예산 $${allocation.basisUsd.toFixed(4)} · 남은 회차 ${allocation.slots.length}개`
        + `(7일 실측 ${measuredN} · 미측정 ${allocation.slots.length - measuredN}`
        + `${allocation.scale < 1 ? ` · 비례 축소 ×${allocation.scale.toFixed(3)}` : ''})`
        + `${own === undefined ? '' : ` · 이 회차 몫 $${own.shareUsd.toFixed(4)}`}`
        + ` · ${k.kind === 'scheduled' ? '다른' : '남은'} 회차 ${protectedOthers.length}개 몫 $${allocation.reservedForOthersUsd.toFixed(4)} 를 남긴다`
        + ` · 천장 $${(ceiling ?? capUsd).toFixed(2)} · ${k.why}`,
    },
  }
}
