/**
 * 하루 14바퀴 — 🔴 **유일한 시간표. 순수 함수 · 네트워크·DB·파일 0** (2026-11-19 창업자 결정 · 23:50 바퀴 2026-12-07 Fable 판정 3)
 *
 * 왜 이 파일이 있는가:
 *   커뮤니티 글에는 시간대의 감성이 있다. 새벽 글은 새벽에, 아침 글은 아침에 나가야 한다.
 *   2026-11-19 이전에는 수집 · 글 만들기 · 공개 · 댓글이 각자 시간표를 갖고 따로 돌았고,
 *   수집 10회 중 6회가 06:15 전이어서 한밤중 글("잠이 안 와서…")이 아침 08:00 에 나갔다.
 *
 *   그래서 **바퀴 시각 하나**가 뒤의 단계를 전부 끌고 간다.
 *   수집 job · 공급(글 만들기) job 과 그 정기 회차 창 · 예산 배분 · 공개 몫이 이 표에서 계산된다.
 *   시각을 바꿀 때 고칠 곳은 이 표 하나다 — 다른 파일에 시각을 다시 적지 않는다.
 *
 * 🔴 `weight` 는 **원천 카페에 실제로 쓰인 글 수**다(손으로 정한 비율이 아니다) — 아래 표 주석에 기간 · 표본 · 도구가 있다.
 *    하루 목표는 이 비율로 나눈다(`cycleQuotas`). 그래서 공개 몫이 원천의 시간대 분포를 따른다 — 새벽 글은 새벽에 적다.
 *    D20 이상의 공개 자리(`cycleSlots`)도 이 몫을 그 바퀴의 공개 창 안에 고르게 편 것이다 — 새벽 글은 새벽에 나간다.
 *
 * 🔴 23:50 바퀴는 **어제 수집 · 오늘 공급 · 오늘 공개**다 — 수집 23:50 · 공급 00:05(`SUPPLY_CYCLE_MINUTES` 가 접는다) ·
 *    공개 00:10~01:15. 공급 비용과 공개 자리는 새 달력일 장부에 들어가고, 하루 회차 수(14)는 그대로다.
 *
 * 🔴 import 0 이다 — `scale-profile`(러너 프로필)이 모듈을 읽는 순간 자리를 계산하므로, 이 파일이 무엇을 import 하면 순환이 된다.
 */

export type Cycle = {
  /** KST 자정에서 센 분 — 이 시각에 수집이 시작된다 */
  readonly minute: number
  /** 이 바퀴의 원천 글 수(하루 평균) — 앞 바퀴 목록 뒤에 새로 쓰인 글. 몫은 이 수의 비율이다(`cycleQuotas`) */
  readonly weight: number
}

const at = (h: number, m: number): number => h * 60 + m

/**
 * 🔴 **weight = 그 바퀴가 받는 원천 글 수(네 카페 하루 평균)** — 손값이 아니라 스크립트 산출값이다(2026-12-07 Fable 판정 3 조건 1).
 *    도구: `scripts/ops/cycle-weights.mts`(읽기 전용 · 목록 파일만). 출력의 `weight:` 줄을 그대로 옮긴다 — 비율로 다듬지 않는다.
 *    자료: 호스트 `.microseed-data/navercafe-*.list.jsonl` 168개(`--since 20261215` · 12-15 10:01 ~ 12-18 08:24 KST · 출처 A~D) —
 *          14바퀴 · 바퀴당 표본 12(카페 넷 × 사흘 · 10:00 만 8) · 하루 합 2460 · 추정 칸 0. 앞 바퀴 목록 뒤 ~ 이 바퀴 목록까지
 *          정확 시각으로 쓰인 글 수(고정 글 뺌). 23:50 목록이 있는 14바퀴 자료라 23:50 · 01:00 도 실측이다.
 *    대조: 같은 두 목록 사이 최대 글 번호 차로 낸 몫과 바퀴마다 ±2%p 안이다(최대 차 23:50 −0.7%p).
 *    🔴 23:50 칸은 조금 작다 — 출처 A 의 23:50 목록은 자정 뒤(00:00~00:01)에 읽혀 줄이 전부 날짜만이라 그 칸 목록 수가 0 이다
 *       (⚑ 아님 · 0 으로 평균에 들어간다 · 번호 차로는 72). 보정 규칙을 더하지 않는다 — d50 몫에는 영향이 없다.
 *    옛 값(12-06 · 12-07 목록 80개 · 13바퀴 자료 · 23:50 · 01:00 추정 · 합 2025)은 22:20 이 크고(300) 오후가 작았다.
 *    다시 뽑을 때도 같은 도구 · 출력 그대로다(표 교체는 그날 도래 자리 수를 다시 계산하는 배포 사건이다).
 */
export const CYCLES: readonly Cycle[] = Object.freeze([
  { minute: at(1, 0), weight: 82 },
  { minute: at(4, 0), weight: 70 },
  { minute: at(6, 30), weight: 51 },
  { minute: at(8, 20), weight: 100 },
  { minute: at(10, 0), weight: 250 },
  { minute: at(11, 20), weight: 227 },
  { minute: at(12, 20), weight: 146 },
  { minute: at(13, 20), weight: 147 },
  { minute: at(15, 20), weight: 320 },
  { minute: at(17, 20), weight: 297 },
  { minute: at(18, 20), weight: 129 },
  { minute: at(20, 20), weight: 211 },
  { minute: at(22, 20), weight: 243 },
  { minute: at(23, 50), weight: 187 },
] as const)

export const CYCLE_MINUTES: readonly number[] = Object.freeze(CYCLES.map((c) => c.minute))

/**
 * 공급(글 만들기) 회차는 **바퀴마다 한 번, 수집이 시작되고 이만큼 뒤에** 뜬다.
 *
 * 막는 사고: 공급이 수집보다 먼저(또는 같은 분에) 뜨면 그 바퀴의 글이 아직 파일에 없어 다음 회차까지
 *   몇 시간을 기다린다(옛 08:15 공급은 08:20 수집보다 5분 먼저 떴다).
 * 값의 근거: 두 카페를 차례로 도는 수집 한 바퀴의 예상 소요가 7~10분이다. 수집이 이보다 늦게 끝난 바퀴의 글은
 *   잃지 않는다 — 수집기는 결과 파일을 한 번에 내놓고(원자적 rename), 못 본 파일은 다음 공급 회차가 받는다.
 * 🔴 공급 job 시각 · 정기 회차 창 · 예산 배분 · 비용 증거가 전부 이 값과 `CYCLES` 에서 계산된다.
 */
export const SUPPLY_AFTER_COLLECT_MINUTES = 15

/**
 * 공급 회차가 뜨는 분(KST 자정 기준 · 0~1439) — 🔴 **바퀴 순서 그대로**(공급 i = 바퀴 i) · 오름차순이 아니다.
 *   23:50 바퀴의 공급은 23:50 + 15 = 24:05 라 하루를 넘는다 → 00:05 로 접는다(launchd 에 24시가 없다).
 *   그래서 마지막 원소(00:05)가 가장 작다 — 「마지막 회차 = 최댓값」 · 「정렬돼 있다」 를 가정하지 않는다.
 *   그 회차는 새 달력일의 첫 회차로 뜨고 비용도 새 날 장부에 들어간다(하루 14회차 수는 같다).
 */
export const SUPPLY_CYCLE_MINUTES: readonly number[] = Object.freeze(
  CYCLES.map((c) => (c.minute + SUPPLY_AFTER_COLLECT_MINUTES) % (24 * 60)),
)

/**
 * 🔴 **발행 heartbeat 간격(분)** — 발행 러너가 깨는 격자 · 한 틱에 한 건(`PER_RUN_MAX`).
 *    공개 자리 · 발행 창 끝 · 공급 수요 지평 · launchd 깨우는 시각이 이 한 값을 쓴다.
 *    공급이 다른 간격을 가정하면 만들 수 없는 시각의 글을 준비하거나, 실제로 남은 기회를 놓친다.
 *    (`publish-slot-catchup` 이 그대로 다시 내보낸다 — 정의는 여기 하나다)
 *    5분인 이유(2026-12-07 판정 4): 한 틱 한 건이라 바퀴 몫은 그 바퀴 공개 창의 틱 수를 넘지 못한다. 10분이면
 *    창 틱이 18·15·11·10·8·6·6·12·12·6·12·12·16 이라 옛 13바퀴 D100 몫(7·3·7·10·10·10·10·7·10·7·7·6·6)이 네 바퀴에서 넘쳤다.
 *    5분이면 14바퀴 창 틱이 36·30·22·20·16·12·12·24·24·12·24·24·18·14 — 14바퀴 D100 몫이 전부 담긴다(`cycle-schedule-check`).
 *    격자는 단계와 무관하게 하나다.
 *    🔴 전제: 발행 한 회가 한 틱 안에 끝난다(판정 4 — 예행에서 소요 p95 < 150초를 잰다).
 */
export const HEARTBEAT_INTERVAL_MINUTES = 5

/**
 * 🔴 **그날 단계 결정의 기준 시각**(KST 자정에서 센 분) — controller 는 이 분부터 다섯 번 깬다(`ops-loop-templates`).
 *    공개는 자정에도 이어지고(그날 결정 전 회차는 전날 결정이 지킨 단계로) 올리는 판정은 전날이 닫힌 뒤 한다.
 *    02:50 인 이유(2026-12-07 Fable 판정 3 · 옛 02:20 · 그 전 01:50) — 바퀴 표 · 감사 회차가 바뀌면 이 값부터 다시 본다(검사가 관계를 잰다):
 *      ① 전날 마지막 바퀴(23:50)의 공개 창이 닫힌 뒤다(00:10~01:15 · 01:20 에 01:00 바퀴 창이 연다) — 자정을 넘는 전날 몫이 다 나갔다
 *      ② 결정 전에 나간 새벽 자리의 감사가 한 번 다시 돌 시간이 지났다 — 01:00 바퀴는 창이 이 기준 시각을 품어서 자리를 펴는 끝을
 *         잘라 둔다(`placeCycleSlots` · 마지막 자리 ≤ 이 기준 − 45 = 02:05). 감사(:10 · :40)는 그 뒤 첫 회 · 재시도 한 번이다:
 *         마지막 자리 02:05 → 감사 02:10 · 재시도 02:40 + 한 틱 = 02:45 ≤ 02:50. 자른 창은 10틱이라 01:00 몫 10편까지 담고
 *         11편부터는 자리를 만들지 않는다(`ok: false`). `supply-cycle-check` 가 d20 · d30 · d50 · d100 몫과 01:00 몫 10편으로
 *         이 관계를 잰다(지금 표의 d100 01:00 몫은 3).
 *         재시도 가능 감사 실패 한 건은 품질 신호를 나쁨으로 만든다 — 제공사 일시 오류 한 번이 그날 단계를 굳히지 않는다
 *      ③ 최종 판정(기준 + 55분 = 03:45)이 04:00 바퀴 수집 전이다 — 그날 첫 공급 회차들(00:05 · 01:15)의 유료 창이 끝난 뒤
 *         미룰 수 있는 예약이 남는다
 */
export const STAGE_DECISION_BASE_MINUTE = at(2, 50)

const DAY_MINUTES = 24 * 60

/** `HH:MM` — 로그 · launchd 템플릿 · 문서가 같은 표기를 쓴다 */
export function cycleLabel(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

/**
 * 그 분에 **진행 중인 바퀴**의 순번(0~13). 01:00 전(00:00~00:59)은 전날 23:50 바퀴(13)다 — 23:50~23:59 도 13 이다.
 * 🔴 범위 밖 · 정수가 아닌 입력은 `null` — 가까운 바퀴로 추정하지 않는다.
 */
export function cycleIndexAt(minuteOfDay: number): number | null {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= DAY_MINUTES) return null
  let idx = CYCLES.length - 1
  for (let i = 0; i < CYCLES.length; i += 1) if (CYCLES[i]!.minute <= minuteOfDay) idx = i
  return minuteOfDay < CYCLES[0]!.minute ? CYCLES.length - 1 : idx
}

/** 순번 `i` 바퀴의 길이(분) — 다음 바퀴 시작까지. 마지막 바퀴는 자정을 넘어 첫 바퀴까지다 */
export function cycleLengthMinutes(i: number): number | null {
  const cur = CYCLES[i]
  if (cur === undefined) return null
  const next = CYCLES[(i + 1) % CYCLES.length]!
  return (next.minute - cur.minute + DAY_MINUTES) % DAY_MINUTES
}

/**
 * 하루 목표를 바퀴에 나눈다 — 최대 나머지 방식(합이 정확히 `dailyTarget`). 모든 바퀴가 공개에 참여한다(하루 전체 창).
 * 🔴 `dailyTarget` 이 0 · 음수 · 정수가 아니면 전부 0 을 돌려준다(몫을 지어내지 않는다).
 */
export function cycleQuotas(dailyTarget: number): number[] {
  const zero = CYCLES.map(() => 0)
  if (!Number.isInteger(dailyTarget) || dailyTarget <= 0) return zero
  const total = CYCLES.reduce((s, c) => s + c.weight, 0)
  if (total <= 0) return zero
  const exact = CYCLES.map((c) => (dailyTarget * c.weight) / total)
  const out = exact.map((x) => Math.floor(x))
  let left = dailyTarget - out.reduce((s, n) => s + n, 0)
  // 🔴 동률은 앞 바퀴가 먼저다 — 실행마다 같은 답
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (const { i } of order) { if (left <= 0) break; out[i] = (out[i] ?? 0) + 1; left -= 1 }
  return out
}

/**
 * 순번 `i` 바퀴의 **공개 창** `[start, end)`(KST 자정에서 센 분) — 그 바퀴 공급 회차가 뜬 뒤 첫 heartbeat 틱부터
 * 다음 바퀴의 창 시작 전까지. 시작 = (공급 + 한 틱)을 격자 위로 올린 분 — 새 숫자 없이 바퀴 표 · 공급 지연 · 격자에서 나온다.
 * 마지막 바퀴(23:50)는 창 전체가 자정 뒤다(1450~1520 · 다음 날 00:10~01:20) — 끝은 다음 날 첫 바퀴의 시작이다.
 */
export function cyclePublishWindow(i: number): { start: number; end: number } | null {
  if (CYCLES[i] === undefined) return null
  const startOf = (j: number): number =>
    Math.ceil((CYCLES[j]!.minute + SUPPLY_AFTER_COLLECT_MINUTES + HEARTBEAT_INTERVAL_MINUTES) / HEARTBEAT_INTERVAL_MINUTES)
    * HEARTBEAT_INTERVAL_MINUTES
  return { start: startOf(i), end: i + 1 < CYCLES.length ? startOf(i + 1) : startOf(0) + DAY_MINUTES }
}

export type CycleSlots =
  | { ok: true; minutes: readonly number[] }
  | { ok: false; problems: readonly string[] }

/**
 * 🔴 **하루 공개 자리 — 바퀴 몫을 그 바퀴의 공개 창 안에 고르게 한 틱에 한 건 놓는다** (2026-12-17 리듬 3판 §S1)
 *
 *    바퀴 i 의 몫 q = `cycleQuotas(n)[i]` · 창 틱 T · k 번째 자리(k = 0…q−1) = 창 시작 + 틱 × floor((2k+1)·T ÷ 2q).
 *    창이 그날 결정 기준 시각을 품는 바퀴(01:00 바퀴)만 T 를 자른 끝까지로 센다 — 이유와 값의 구성은 `placeCycleSlots` 안.
 *    어떻게 바뀌어 왔나:
 *      · 2026-11-23 「창 안에 고르게」(지금 식) → 2026-12-07 판정 3 이 「창 앞에서부터」(창 시작 + 틱 × k)로 바꿨다.
 *        그 이유: 고르게 놓으면 준비된 글을 자리 시각까지 세워 둔다 — 공급 회차 → 공개 중앙 0.9h · 원문 작성 → 공개 중앙 2.9h
 *        (12-06 40편). 앞에서부터면 catch-up(`도래 자리 − 오늘 발행`)이 준비되는 대로 한 틱에 한 편씩 낸다.
 *      · 2026-12-17 3판이 고르게로 되돌렸다. 앞에서부터는 d50 하루에 5분 간격 쌍 36 · 60분 넘는 공백 9 를 만들었다 —
 *        「한 사람이 한꺼번에 올린」 꼴이고, 댓글 러너가 같은 시각 글 여럿을 한꺼번에 받는다.
 *        고르게면(12-15~17 weight) d50 쌍 0 · 공백 3 · 01:00 바퀴 마지막 자리 01:55 다. 창이 짧고 몫이 큰 바퀴(17:20)는
 *        목표가 커지면 5분 간격이 남는다.
 *    잃는 것: 준비된 글이 자리 시각까지 기다린다 — 대기는 창 안에서 최대 한 창 길이다. 「글은 쓰인 시간대에 나간다」는 그대로다
 *    (자리는 그 바퀴의 창 안이다).
 *    한 틱에는 한 건이다 — 몫이 틱 수보다 큰 바퀴가 있으면 담을 수 없다(`ok: false` · 늦은 자리로 메우지 않는다).
 *    1440 이상인 자리는 1440 을 빼 그 달력일 앞자리로 감는다 — 00:10~01:15 자리는 전날 23:50 바퀴 몫이고,
 *    22:20 바퀴(창 22:40~00:10)도 고르게 펴면 마지막 자리가 00:00 · 00:05 로 감길 수 있다(다음 달력일 앞자리 · 같은 꼴).
 *    매일 같은 꼴이라 하루 합은 정확히 n 이다(하루 상한 · catch-up 은 달력일 그대로).
 *    23:50 바퀴의 자리는 전부 감긴다(창 1450~1520) — 감기가 없으면 그 바퀴 몫이 어느 달력일에도 도래하지 않는다.
 *    🔴 결과는 분 오름차순이다 — 첫 슬롯 문구와 검사 대조가 이 순서를 쓴다.
 */
export function cycleSlots(dailyTarget: number): CycleSlots {
  if (!Number.isInteger(dailyTarget) || dailyTarget < 1) return { ok: false, problems: [`목표 ${dailyTarget} — 1 이상 정수여야 한다`] }
  return placeCycleSlots(cycleQuotas(dailyTarget))
}

/** 바퀴별 몫을 자리로 놓는다 — `cycleSlots` 의 본체. 몫을 직접 받는 것은 검사가 자정을 넘는 몫을 재기 위해서다. */
export function placeCycleSlots(quotas: readonly number[]): CycleSlots {
  const minutes: number[] = []
  const problems: string[] = []
  for (let i = 0; i < CYCLES.length; i += 1) {
    const w = cyclePublishWindow(i)!
    /*
     * 창이 그날 결정 기준 시각을 품는 바퀴(지금 01:00 바퀴 · 창 01:20~04:20)만 자리를 펴는 끝을 자른다:
     *   주: 결정 전에 나간 새벽 자리가 감사 첫 회 + 재시도 한 번을 결정 전에 받는다 — 관계는 `supply-cycle-check` HEADROOM 이 잰다
     *       (자른 창의 틱 수 = 이 바퀴가 담는 최대 몫).
     *   부: 새벽 글은 새벽에 — 자른 끝 뒤 자리는 04:00 바퀴 몫과 섞인다.
     *   마지막 자리 ≤ 결정 기준 − 45 · 자른 끝(열린 끝) = 그 자리 + 한 틱. 45 는 상수에서 나온 값이 아니라 합성값이다:
     *   감사 간격 30(`AUDIT_INTERVAL_MINUTES` · scripts/lib/auto-ready-audit-template.ts — 이 파일은 import 0 이라 들여오지 못한다)
     *   + 한 틱 5 + 마지막 자리 → 첫 감사 위상 5 + 여유 5. 감사 위상 · 간격 · 결정 기준이 바뀌면 HEADROOM 검사가 빨개진다.
     */
    const holdsDecision = w.start <= STAGE_DECISION_BASE_MINUTE && STAGE_DECISION_BASE_MINUTE < w.end
    const end = holdsDecision ? Math.min(w.end, STAGE_DECISION_BASE_MINUTE - 45 + HEARTBEAT_INTERVAL_MINUTES) : w.end
    const ticks = (end - w.start) / HEARTBEAT_INTERVAL_MINUTES
    const q = quotas[i] ?? 0
    if (q > ticks) {
      problems.push(`${cycleLabel(CYCLES[i]!.minute)} 바퀴 몫 ${q}편 > 공개 창 ${cycleLabel(w.start)}~${cycleLabel(end % DAY_MINUTES)}`
        + ` 의 ${ticks}틱 — 한 틱 한 건으로 담을 수 없다`)
      continue
    }
    for (let k = 0; k < q; k += 1) {
      // 창 안에 고르게 — 몫 q 를 창 틱 T 에 펴서 k 번째 자리 = 창 시작 + 틱 × floor((2k+1)·T ÷ 2q)
      const m = w.start + HEARTBEAT_INTERVAL_MINUTES * Math.floor((2 * k + 1) * ticks / (2 * q))
      minutes.push(m >= DAY_MINUTES ? m - DAY_MINUTES : m)
    }
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, minutes: minutes.sort((a, b) => a - b) }
}
