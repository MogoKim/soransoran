/**
 * 수집 **회차 기록** — 🔴 순수 판정. 파일을 읽지도 쓰지도 않는다
 *
 * 🔴 **왜 이 파일이 생겼나** (2026-09-10).
 *
 *    관제가 append-only stderr 의 **글자**로 현재 상태를 판정했다(`logHintOf`).
 *    그 파일에는 옛 `SESSION_FILE_MISSING` 이 남아 있어서, 세션을 고친 뒤에도
 *    `세션` 이라는 낱말이 걸려 **`SOURCE_SESSION_EXPIRED`** 가 계속 나왔다.
 *    쿠키(NID_AUT·NID_SES)는 3주 뒤까지 유효한데도 "만료" 라고 말한 것이다.
 *
 *    게다가 **경로가 없다**(`SESSION_FILE_MISSING`)와 **인증이 만료됐다**(`AUTH_EXPIRED`)는
 *    조치가 전혀 다른데 한 코드로 뭉개졌다 — 앞엣것은 env 를 고치는 일이고
 *    뒤엣것은 사람이 다시 로그인하는 일이다.
 *
 *    로그를 지우거나 잘라서 통과시키는 것은 답이 아니다(그것도 거짓말이다).
 *    회차마다 **구조적 종료 기록**을 남기고, 그 기록의 **최신 것**으로 판정한다.
 *
 * 🔴 이 파일은 쿠키 값을 다루지 않는다. 이름과 만료 시각만 본다.
 */

/** 🔴 서로 다른 조치를 요구하는 것은 서로 다른 코드다 */
export type CollectFailureCode =
  /** env 가 가리키는 경로에 파일이 없다 — 설정 문제 */
  | 'SESSION_FILE_MISSING'
  /** 파일은 있는데 인증 쿠키가 없다 */
  | 'AUTH_MISSING'
  /** 인증 쿠키가 있는데 만료됐다 — 사람이 다시 로그인한다 */
  | 'AUTH_EXPIRED'
  /**
   * 🔴 **로그인은 됐는데 카페가 회원으로 인정하지 않는다** (2026-10-04~07 실측).
   *    본문 자리에 가입 안내가 나온다. 쿠키 검사는 통과한다 — 회원 계정으로 다시 발급한다.
   */
  | 'MEMBER_GATE'
  /** 🔴 카페 홈에서 회원·비회원 신호를 모두 못 찾았다 — 성공으로 진행하지 않는다 */
  | 'MEMBER_STATUS_UNKNOWN'
  /**
   * 🔴 **상세를 열었는데 본문 0건** (2026-10-07 15:30 실측 — 로그아웃 세션, 상세 16 · 본문 0 이 ok 였다).
   *    원인을 인증으로 단정하지 않는다 — 로그아웃 · 셀렉터 · 접근 제한 모두 이 모양이다.
   */
  | 'BODY_EMPTY'
  /** 목록·본문 셀렉터가 맞지 않는다 */
  | 'SELECTOR'
  /** 다른 실행이 락을 쥐고 있다 — 일시적이다. 다음 회차에 저절로 풀린다 */
  | 'LOCK_BUSY'
  /**
   * 🔴 **죽은 것으로 보이는 락이 남아 있다.**
   *    자동으로 회수하지 않는다(뺏으면 두 회차가 같이 들어간다) —
   *    사람이 확인하고 치울 때까지 이 source 는 멈춘다.
   */
  | 'LOCK_STALE'
  /** 브라우저(Safari · safaridriver)·모듈 등 실행 의존성을 못 갖췄다 */
  | 'RUNTIME_DEPENDENCY'
  /** 🔴 카페가 403(또는 그 꼴의 화면 · 계정 보호조치)으로 막았다. 차단기가 40분 닫히고 다음 바퀴에 한 편으로 스스로 시험한다 */
  | 'HTTP_403'
  /** 🔴 카페가 429 를 줬다 — 속도 제한. 차단기가 1시간 닫힌다 */
  | 'HTTP_429'
  /** 🔴 이동한 화면이 네이버 로그인 화면이었다(nid.naver.com) — 세션이 풀렸다 */
  | 'LOGIN_WALL'
  /** 연결이 안 됐다 · 응답이 늦었다(TCP · timeout) */
  | 'NETWORK'
  /** 그 밖의 실패 — 🔴 바퀴 마감으로 본문 0편에 멈춘 회차도 여기다(`failureCodeOf` 의 `cycleDeadline` · `NETWORK` 와 섞지 않는다) */
  | 'OTHER'

export type RunTrigger = 'schedule' | 'manual'
export type RunMode = 'scout' | 'detail'
export type RunStatus = 'started' | 'ok' | 'failed'

export type CollectRunRecord = {
  runId: string
  source: string
  trigger: RunTrigger
  mode: RunMode
  status: RunStatus
  /** ISO */
  startedAt: string
  endedAt: string | null
  code: CollectFailureCode | null
  /** 목록에서 읽은 행 수 */
  listRows: number
  /** 🔴 **상세를 실제로 몇 번 열었는가.** scout 는 0 이다 */
  detailRequests: number
  /**
   * 🔴 **본문을 실제로 읽어 낸 수.**
   *
   *    상세를 10번 열고도 셀렉터가 다 터지면 `bodyRows` 는 0 이다.
   *    요청 수만 보면 그것이 성공으로 읽힌다 — 열었다는 것과 읽었다는 것은 다르다.
   */
  bodyRows: number
  /** 상세를 읽어 만든 thin 산출 행 수 (반복분 포함) */
  thinRows: number
  /** 🔴 이미 본 글이라 상세를 열지 않고 건너뛴 수 */
  skippedSeen: number
  /** 🔴 상세까지 열었는데 이미 있던 글이었던 수 */
  repeatedRows: number
  /**
   * 🔴 **신규 고유 산출 행 수 — 공급량은 이것이다.**
   *
   *    같은 글을 네 회차가 반복해 담으면 `thinRows` 합은 4 지만
   *    새로 들어온 공급은 1 건이다. 재고를 이 값으로 센다.
   */
  newUniqueThinRows: number
  /**
   * 🔴 **이 바퀴의 후보 수** — 고르는 한 줄(`pickCandidateOf`)을 지난 아직 안 연 글(2026-12-12 A).
   *    관측 칸이다 — 몫 계산은 읽지 않는다(카페 사이 몫은 고르게 · `collect-sources.cafeReadShare`). 옛 기록에는 없다 — 모르면 없는 것이다.
   *    🔴 A 전 판의 `newSincePrevious`(앞 바퀴 뒤 새 글)와 단위가 다르다 — 그 칸을 읽지 않는다(섞으면 바꾼 첫날 몫이 한 바퀴로 쏠린다).
   */
  candidateCount?: number | null
  /** 🔴 카페 홈 회원 확인 — `ok` 확인 성공 · `skipped` 오늘 이미 확인해 건너뜀(`needsMemberCheck`). 옛 기록에는 없다 */
  memberCheck?: 'ok' | 'skipped' | null
  /** 🔴 로그인 없는 창 목록이 막혀 그 회차만 계정 창 대체 길(`accountFallbackLaneOf`)로 돌았다. 세션 실패가 아니다 — 세션 재발급 알림을 내지 않는다 */
  listFallback?: ListFallbackCode | null
  /** 읽은 목록 쪽 수 */
  listPages?: number | null
  /**
   * 🔴 **바퀴 마감으로 열지 못한 고른 글 수**(S2 ⑤ · 관측 칸). 본문을 한 편이라도 읽었으면 그 회차는 `ok` 다 —
   *    남은 글은 다음 바퀴가 다시 본다. 마감에 안 걸린 회차 · 옛 기록에는 없다.
   */
  deadlineLeft?: number | null
  /**
   * 🔴 **화제 자리로 연 본문 수**(2026-12-24 · HOT-LANE PR-B · 🟣 P-1) — `detailRequests` 가운데 화제 자리 몫. 실행기가 이 바퀴
   *    남은 화제 몫을 이 값만큼 줄인다(`collect-sources.detailRequestsSince` · 읽는 수와 같은 길). 화제 레인이 켜진(on) 회차에만 있다 —
   *    옛 기록 · 그림자 · off 에는 없다(없으면 0 으로 센다). 판독기는 키 집합을 세지 않는다 — 칸 추가다.
   */
  hotDetailRequests?: number | null
}

/**
 * 🔴 **로그인 없는 목록이 막힌 회차**(12-05) — 로그인 화면 · 빈 목록 · 403/429 응답. 실패 코드(`CollectFailureCode`)가 아니다:
 *    그 회차는 계정 창 대체 길(`accountFallbackLaneOf`)로 계속 돈다. `LOGIN_WALL`(세션 실패 묶음 · 세션 재발급 알림)에 넣지 않는다 — 계정 세션은 멀쩡하다.
 */
export type ListFallbackCode = 'LIST_ANON_BLOCKED'

/**
 * 🔴 **수집이 끝난 사유를 값으로 정한다** — 예외 글자를 다시 읽지 않는다.
 *    `blockedBy` 는 보호장치가 분류한 값(`GuardedNavigationError`)이다. 로그인 화면은 수집기가 주소로 판정한다.
 *    🔴 캡차는 판정하지 않는다 — 네이버 캡차 화면의 표식을 실측한 적이 없다. 그 화면은 회원 확인 불가 ·
 *       목록 0건 · 본문 0건 중 하나로 잡힌다(추정으로 코드를 붙이지 않는다).
 */
export function failureCodeOf(input: {
  blockedBy?: string | null; loginWall?: boolean; message: string
  /** 🔴 바퀴 마감으로 본문 0편에 멈췄다(`navercafe-pacing.CycleDeadlineStop`) — 연결 실패가 아니다 */
  cycleDeadline?: boolean
}): CollectFailureCode {
  if (input.loginWall === true) return 'LOGIN_WALL'
  if (input.blockedBy === 'FORBIDDEN') return 'HTTP_403'
  if (input.blockedBy === 'RATE_LIMIT') return 'HTTP_429'
  if (input.blockedBy === 'NETWORK') return 'NETWORK'
  // 🔴 마감 멈춤 글자(「실행 timeout — 바퀴 마감 …」)가 아래 /timeout/ 에 걸려 NETWORK 로 적히지 않게 먼저 가른다(12-16 판정 결함 4)
  if (input.cycleDeadline === true) return 'OTHER'
  if (/셀렉터|selector|목록이 비었다/i.test(input.message)) return 'SELECTOR'
  if (/net::|ECONN|timeout|타임아웃|네트워크/i.test(input.message)) return 'NETWORK'
  return 'OTHER'
}

/** 🔴 사람을 바로 불러야 하는 실패 — 차단 · 로그인 화면. 같은 알림은 하루 한 번이다 */
export const BLOCK_ALERT: Readonly<Partial<Record<CollectFailureCode, { title: string; why: string }>>> = {
  HTTP_403: { title: '네이버 카페 수집 차단 — 403', why: '카페가 403(또는 그 꼴의 화면)으로 막았다. 차단기가 40분 닫히고 다음 바퀴에 한 편으로 스스로 시험한다 — 하루 넘게 이어지면 원인을 본다' },
  HTTP_429: { title: '네이버 카페 수집 속도 제한 — 429', why: '카페가 429 를 줬다. 차단기가 1시간 닫힌다 — 계속되면 하루 요청 수를 줄인다' },
  LOGIN_WALL: { title: '네이버 카페 수집 중단 — 로그인 화면', why: '글 대신 네이버 로그인 화면이 열렸다 — 세션을 다시 발급한다' },
}

/**
 * 🔴 **네이버 계정 보호조치 · 본인 확인 화면**(12-14 Safari) — 카페 하나가 아니라 계정이 멈췄다. 회차 코드는 `HTTP_403` 이다
 *    (모든 카페의 403 차단기가 함께 열린다). 창업자 할 일이 있는 알림이다 — 본인 확인은 사람만 한다. 계정은 바꾸지 않는다.
 */
export const ACCOUNT_PROTECTION_ALERT = {
  key: 'ACCOUNT_PROTECTION',
  title: '네이버 수집 계정 보호조치 — 본인 확인 필요',
  why: '창업자: 수집 계정으로 Safari 에서 네이버에 로그인해 본인 확인을 마친다. 모든 카페 수집이 멈췄고, 확인이 끝나면 다음 바퀴(40분 뒤 시험)부터 저절로 다시 돈다',
} as const

/**
 * 🔴 **예약 회차인가 손으로 돌린 회차인가.**
 *
 *    launchd 가 띄운 프로세스는 `XPC_SERVICE_NAME` 이 job label 이다.
 *    사람이 터미널에서 돌리면 그 값이 없거나 다른 것이다.
 *    이 구별이 없으면 **수동 preflight 가 예약 슬롯 증거를 채운다** —
 *    "예약이 돌았다" 를 손으로 만든 증거가 대신하게 된다.
 */
export function judgeTrigger(env: Record<string, string | undefined>): RunTrigger {
  const label = env.XPC_SERVICE_NAME ?? ''
  return label.startsWith('com.soransoran.') ? 'schedule' : 'manual'
}

/**
 * 🔴 **상세를 연 회차만 예약 경로의 성공이다.**
 *
 *    `--scout` 는 목록만 읽고 상세 요청이 0 이다. 그것을 성공으로 세면
 *    "예약 수집이 돈다" 는 증거가 되지 못한다 — 예약 job 은 상세를 연다.
 */
export function isDetailSuccess(r: CollectRunRecord): boolean {
  // 🔴 열었다는 것과 읽었다는 것은 다르다 — 본문이 0이면 성공이 아니다
  // 🔴 옛 형식 기록(bodyRows 없음)은 **모른다** — 성공으로 세지 않는다(fail-closed)
  return r.status === 'ok' && r.mode === 'detail'
    && r.detailRequests > 0 && typeof r.bodyRows === 'number' && r.bodyRows > 0
}

/**
 * 🔴 **신규 후보가 없어 상세 요청이 0인 회차는 고장이 아니다.**
 *
 *    예약이 돌았고, 목록을 읽었고, 볼 만한 새 글이 없었다 —
 *    그것을 `BROKEN` 으로 세면 잘 도는 레인을 고치려 들게 된다.
 *    다만 **공급은 0** 이므로 yield 와는 분명히 나눈다.
 */
export function isNoNewRun(r: CollectRunRecord): boolean {
  return r.status === 'ok' && r.mode === 'detail'
    && r.detailRequests === 0 && r.listRows > 0
}

/** 🔴 예약이 돌았다는 증거 — 상세 성공이거나 NO_NEW 다 */
export function isScheduledAlive(r: CollectRunRecord): boolean {
  return isDetailSuccess(r) || isNoNewRun(r)
}

export type DetailHealth = 'OK' | 'NO_NEW' | 'BODY_EMPTY' | 'NOT_RUN' | 'UNKNOWN_LEGACY'

/**
 * 🔴 상세 경로가 사는가 — liveness·yield 와 **다른 질문**이다.
 *
 * 🔴 **옛 형식 기록을 실패로 읽지 않는다.** `bodyRows` 필드가 생기기 전 회차는
 *    본문을 읽었는지 **알 수 없다** — 그것을 `BODY_EMPTY`(셀렉터가 터졌다)로 말하면
 *    멀쩡한 회차를 고장으로 보고하는 셈이다. 모르는 것은 모른다고 한다.
 */
export function judgeDetailHealth(r: CollectRunRecord | null): DetailHealth {
  if (r === null || r.status !== 'ok' || r.mode !== 'detail') return 'NOT_RUN'
  if (typeof r.bodyRows !== 'number') return 'UNKNOWN_LEGACY'
  if (r.detailRequests === 0) return r.listRows > 0 ? 'NO_NEW' : 'NOT_RUN'
  return r.bodyRows > 0 ? 'OK' : 'BODY_EMPTY'
}

/**
 * 🔴 **기술적 성공과 공급 산출 성공을 나눈다.**
 *    상세를 열었는데 전부 걸러져 thin 이 0건일 수 있다 —
 *    그건 실패가 아니지만 재고를 늘리지도 않는다. 둘을 한 숫자로 세지 않는다.
 */
export function isYieldSuccess(r: CollectRunRecord): boolean {
  // 🔴 공급은 **신규 고유 행**이다. 반복해 담은 같은 글은 공급이 아니다
  return isDetailSuccess(r) && r.newUniqueThinRows > 0
}

/**
 * 🔴 **이 바퀴에서 모든 카페가 브라우저를 못 열었는가**(2026-12-21) — 카페 하나의 실패가 아니라 상시 호스트가 멈춘 것이다.
 *    12-20 20:43 재부팅 뒤 5바퀴 20회가 전부 이 코드였는데 아무 알림이 없어 다음 날 07:31 까지 몰랐다.
 *    카페마다 이 바퀴(시작 `sinceMs` 이후) 회차를 본다. 한 곳이라도 회차가 없거나 다른 결과면 거짓이다.
 */
export function cycleDependencyDown(runsBySource: readonly (readonly CollectRunRecord[])[], sinceMs: number): boolean {
  return runsBySource.length > 0 && runsBySource.every((runs) => {
    const mine = runs.filter((r) => Date.parse(r.startedAt) >= sinceMs)
    return mine.length > 0 && mine.every((r) => r.status === 'failed' && r.code === 'RUNTIME_DEPENDENCY')
  })
}

/** 위 판정의 알림 — 수집기가 Safari 를 끄고 다시 여는 것까지 해 본 뒤에만 온다. 창업자 할 일이 있는 알림이다 */
export const DEPENDENCY_DOWN_ALERT = {
  key: 'RUNTIME_DEPENDENCY',
  severity: 'BLOCKED',
  title: '네이버 카페 수집 멈춤 — Safari 가 열리지 않는다',
  reason: '한 바퀴에서 모든 카페가 Safari 자동화 세션을 못 열었다. 이어지면 약 6시간 뒤 새 글 발행이 멈춘다',
  next: '창업자: 보조 Mac 화면에서 Safari 를 완전히 종료(⌘Q)하고, 떠 있는 안내 창이 있으면 닫는다. 다음 바퀴가 저절로 다시 연다 — 또 실패하면 Safari 설정의 「원격 자동화 허용」이 켜져 있는지 본다',
} as const

/** 같은 runId 의 마지막 기록만 남긴다 — `started` 뒤에 terminal 이 온다 */
export function collapseByRunId(records: readonly CollectRunRecord[]): CollectRunRecord[] {
  const byId = new Map<string, CollectRunRecord>()
  for (const r of records) {
    const prev = byId.get(r.runId)
    // 🔴 terminal 이 started 를 이긴다. 같은 등급이면 나중 것이 이긴다
    if (prev === undefined) { byId.set(r.runId, r); continue }
    if (prev.status === 'started' && r.status !== 'started') { byId.set(r.runId, r); continue }
    if (prev.status !== 'started' && r.status === 'started') continue
    if (Date.parse(r.startedAt) >= Date.parse(prev.startedAt)) byId.set(r.runId, r)
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}

/** 🔴 끝난 회차 중 **가장 최근 것** — 이것이 현재 상태를 말한다 */
export function latestTerminal(records: readonly CollectRunRecord[]): CollectRunRecord | null {
  const done = collapseByRunId(records).filter((r) => r.status !== 'started')
  return done.length === 0 ? null : done[done.length - 1]!
}

export type RunHealth = {
  level: 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'INFO'
  code: string
  reason: string
  /** 판정 근거가 된 회차 */
  runId: string | null
}

/**
 * 🔴 **`started` 회차가 끝났어야 할 나이** — 바퀴 읽기 예산 12.5분(`navercafe-pacing.CYCLE_READ_BUDGET_MS` · 카페 넷이 바퀴 시작부터
 *    나눠 쓴다 · 카페 시작은 바퀴 시작 뒤라 카페 회차 나이는 이 예산을 넘지 않는다) + 마감 뒤 마무리 여유 5분(락 TTL 과 같은 여유).
 *    옛 값 15분은 지운 카페당 실행 timeout 이었다(S2 ⑤). src 는 scripts 를 읽지 않으므로 값을 적고,
 *    `CYCLE_READ_BUDGET_MS + 5분` 과 같은지는 `collect-safari-check` 가 본다 — 시계는 하나다.
 */
export const RUN_STARTED_STALE_MS = 12.5 * 60_000 + 5 * 60_000

/**
 * 🔴 **최신 종료 회차 하나가 현재 상태다.**
 *
 *    · 과거 실패 뒤 성공이 있으면 → 과거 오류로 내린다
 *    · 성공 뒤 실패가 있으면 → 최신 실패를 올린다
 *    · 실패 원인이 경로 없음이면 "세션 만료" 라고 말하지 않는다
 */
export function judgeRunHealth(
  records: readonly CollectRunRecord[],
  opts?: { nowMs?: number; runTimeoutMs?: number },
): RunHealth {
  const all = collapseByRunId(records)
  const latestAny = all.length === 0 ? null : all[all.length - 1]!
  /**
   * 🔴 **최신 `started` 가 있으면 옛 성공으로 되돌아가지 않는다** (2026-09-10).
   *
   *    terminal 저장에 실패했거나 아직 도는 중인데, 그 앞의 성공을 현재 상태로
   *    말하면 "지금 정상" 이 된다 — 실제로는 결말을 모르는 상태다.
   */
  if (latestAny !== null && latestAny.status === 'started') {
    const now = opts?.nowMs ?? Date.now()
    const timeout = opts?.runTimeoutMs ?? RUN_STARTED_STALE_MS
    const age = now - Date.parse(latestAny.startedAt)
    return age <= timeout
      ? {
        level: 'INFO',
        code: 'RUN_IN_PROGRESS',
        reason: `회차가 아직 돌고 있다 (${Math.round(age / 60_000)}분째)`,
        runId: latestAny.runId,
      }
      : {
        // 🔴 마감이 지났는데 결말이 없다 — 모르는 것을 정상으로 보지 않는다
        level: 'CRITICAL',
        code: 'RUN_STALE_STARTED',
        reason: `회차가 시작만 되고 끝나지 않았다 (${Math.round(age / 60_000)}분 경과)`
          + ' — 종료 기록을 남기지 못했거나 죽었다',
        runId: latestAny.runId,
      }
  }
  const latest = latestTerminal(records)
  if (latest === null) {
    return { level: 'INFO', code: 'RUN_NO_RECORD', reason: '끝난 회차 기록이 아직 없다', runId: null }
  }
  if (latest.status === 'ok') {
    const past = collapseByRunId(records).filter((r) => r.status === 'failed').length
    /** 🔴 없는 값을 `undefined` 로 찍지 않는다 — 모르면 "미상" 이라고 쓴다 */
    const n = (v: unknown): string => (typeof v === 'number' ? String(v) : '미상')
    const legacy = typeof latest.bodyRows !== 'number'
    const shape = `상세 ${n(latest.detailRequests)}건 · 본문 ${n(latest.bodyRows)}행`
      + ` · 신규 ${n(latest.newUniqueThinRows)}행`
    const who = latest.trigger === 'manual' ? '수동 회차' : '예약 회차'
    /**
     * 🔴 **legacy 기록을 `RUN_OK` 로 내지 않는다** (2026-09-10 Codex 지적).
     *    `bodyRows` 가 없는 회차는 본문을 읽었는지 **알 수 없다**.
     *    모르는 것을 성공이라고 말하면 관제가 거짓말을 한다.
     */
    if (legacy) {
      return {
        level: 'INFO',
        code: 'RUN_UNKNOWN_LEGACY',
        reason: `최신 ${who}가 옛 형식이다 — 본문 판독 수를 알 수 없다 (${shape})`,
        runId: latest.runId,
      }
    }
    return {
      level: 'HEALTHY',
      code: 'RUN_OK',
      reason: past === 0
        ? `최신 ${who} 성공 (${shape})`
        // 🔴 과거 실패는 사실로 남기되 현재 상태로 올리지 않는다
        : `최신 ${who} 성공 — 과거 실패 ${past}회는 지난 일이다 (${shape})`,
      runId: latest.runId,
    }
  }
  const code = latest.code ?? 'OTHER'
  const map: Record<CollectFailureCode, { level: RunHealth['level']; reason: string }> = {
    SESSION_FILE_MISSING: {
      level: 'CRITICAL',
      // 🔴 만료가 아니다. env 가 가리키는 자리에 파일이 없다는 뜻이다
      reason: '세션 파일을 찾지 못했다 — 경로 설정 문제다(재로그인이 아니라 env 를 고친다)',
    },
    AUTH_MISSING: { level: 'CRITICAL', reason: '세션에 인증 쿠키가 없다 — 사람이 headed 로 재발급한다' },
    AUTH_EXPIRED: { level: 'CRITICAL', reason: '인증 쿠키가 만료됐다 — 사람이 headed 로 재발급한다' },
    MEMBER_GATE: {
      level: 'CRITICAL',
      // 🔴 쿠키는 유효하다. 만료가 아니라 "이 계정이 카페 회원이 아니다" 다
      reason: '본문 대신 카페 가입 안내가 나왔다 — 카페 회원 계정으로 세션을 재발급한다(쿠키는 유효해도 회원이 아니다)',
    },
    MEMBER_STATUS_UNKNOWN: {
      level: 'CRITICAL',
      reason: '카페 홈에서 회원 상태를 확인하지 못해 상세를 열지 않았다 — 로그아웃·화면 변경·차단을 사람이 확인한다',
    },
    BODY_EMPTY: {
      level: 'CRITICAL',
      reason: '상세를 열었지만 본문을 하나도 읽지 못했다 — 로그아웃(비밀번호 변경 등)·셀렉터 변경·접근 제한을 확인한다',
    },
    LOCK_BUSY: { level: 'WARNING', reason: '다른 실행이 락을 쥐고 있어 건너뛰었다 — 겹침 방지가 동작했다(일시적)' },
    LOCK_STALE: {
      level: 'CRITICAL',
      // 🔴 "다음 회차가 치운다" 고 말하지 않는다. 치우는 것은 사람이다
      reason: '죽은 것으로 보이는 락이 남아 있다 — 🔴 자동 회수하지 않는다 · 사람 확인 필요'
        + ' (실행 중 프로세스가 없음을 확인한 뒤에만 지운다)',
    },
    RUNTIME_DEPENDENCY: {
      level: 'CRITICAL',
      reason: '실행 의존성을 갖추지 못했다(브라우저·모듈) — 배포·설치 문제다',
    },
    SELECTOR: { level: 'CRITICAL', reason: '목록·본문 셀렉터가 맞지 않는다 — 사이트 구조가 바뀌었을 수 있다' },
    HTTP_403: { level: 'CRITICAL', reason: '카페가 403(또는 그 꼴의 화면 · 계정 보호조치)으로 막았다 — 차단기가 40분 뒤 한 편으로 스스로 시험한다' },
    HTTP_429: { level: 'WARNING', reason: '카페가 429(속도 제한)를 줬다 — 차단기가 1시간 닫힌다' },
    LOGIN_WALL: { level: 'CRITICAL', reason: '글 대신 네이버 로그인 화면이 열렸다 — 세션을 다시 발급한다' },
    NETWORK: { level: 'WARNING', reason: '연결이 안 됐거나 응답이 늦었다(TCP · timeout)' },
    OTHER: { level: 'WARNING', reason: '최신 회차가 실패로 끝났다' },
  }
  const m = map[code as CollectFailureCode] ?? map.OTHER
  return { level: m.level, code: `RUN_${code}`, reason: m.reason, runId: latest.runId }
}

/**
 * 🔴 **예약 슬롯 증거는 예약 회차에서만 나온다.**
 *    수동 preflight 는 상세를 열어 성공해도 여기 들어오지 않는다.
 */
export function scheduledDetailRuns(
  records: readonly CollectRunRecord[],
): { runId: string; at: number }[] {
  // 🔴 예약이 **돌았다**는 증거다 — 신규가 없어 상세 0인 회차도 여기 들어온다
  return collapseByRunId(records)
    .filter((r) => r.trigger === 'schedule' && isScheduledAlive(r))
    .map((r) => ({ runId: r.runId, at: Date.parse(r.startedAt) }))
}

/**
 * 🔴 **수동 preflight 는 예약 증거가 아니다.**
 *    상세까지 성공해도 `MANUAL_PREFLIGHT_OK` 로만 표시하고 4/4 를 채우지 않는다.
 */
export function manualPreflightOk(records: readonly CollectRunRecord[]): {
  ok: boolean; runId: string | null; detail: string
} {
  const hits = collapseByRunId(records)
    .filter((r) => r.trigger === 'manual' && isDetailSuccess(r))
  if (hits.length === 0) return { ok: false, runId: null, detail: '수동 상세 성공 기록 없음' }
  const last = hits[hits.length - 1]!
  return {
    ok: true,
    runId: last.runId,
    detail: `MANUAL_PREFLIGHT_OK — 상세 ${last.detailRequests}건 · 본문 ${last.bodyRows}행`
      + ` · 신규 ${last.newUniqueThinRows}행 (🔴 예약 4/4 를 채우지 않는다)`,
  }
}

/**
 * 🔴 **관측 처리량은 실제 산출 행 수다.**
 *
 *    앞선 판은 `configured × 성공 회차 비율` 이었다 — 그것은 여전히 **설정값의 그림자**다.
 *    회차가 실제로 몇 행을 만들었는지는 그 회차의 기록에 있다.
 *
 * @param matchedRunIds 예약 슬롯에 붙은 회차 id (`judgeSlotEvidence` 가 고른 것)
 */
export function observedRows(
  records: readonly CollectRunRecord[],
  matchedRunIds: readonly string[],
): { rows: number; runs: number; repeated: number; skippedSeen: number } {
  const want = new Set(matchedRunIds)
  const hits = collapseByRunId(records).filter((r) => want.has(r.runId))
  return {
    // 🔴 **신규 고유 행**이다. thinRows 합이 아니다 —
    //    같은 글을 4회 반복해 담아도 새로 들어온 공급은 1건이다
    rows: hits.reduce((n, r) => n + r.newUniqueThinRows, 0),
    runs: hits.length,
    repeated: hits.reduce((n, r) => n + r.repeatedRows, 0),
    skippedSeen: hits.reduce((n, r) => n + r.skippedSeen, 0),
  }
}

/**
 * 🔴 **인증 쿠키 상태 — 이름과 시각만 본다.** 값은 어떤 반환에도 담지 않는다.
 */
export const AUTH_COOKIE_NAMES: readonly string[] = ['NID_AUT', 'NID_SES']

export type AuthVerdict =
  | { ok: true; reason: string }
  | { ok: false; code: 'AUTH_MISSING' | 'AUTH_EXPIRED'; reason: string }

export function judgeAuthCookies(
  cookies: readonly { name: string; expires?: number }[],
  nowMs: number,
): AuthVerdict {
  const missing = AUTH_COOKIE_NAMES.filter((n) => !cookies.some((c) => c.name === n))
  if (missing.length > 0) {
    return { ok: false, code: 'AUTH_MISSING', reason: `인증 쿠키 없음: ${missing.join(' · ')}` }
  }
  const nowSec = nowMs / 1000
  const expired = AUTH_COOKIE_NAMES.filter((n) => {
    const c = cookies.find((x) => x.name === n)!
    // 🔴 세션 쿠키(-1·없음)는 만료 시각이 없다 — 만료로 보지 않는다
    return typeof c.expires === 'number' && c.expires > 0 && c.expires <= nowSec
  })
  if (expired.length > 0) {
    return { ok: false, code: 'AUTH_EXPIRED', reason: `인증 쿠키 만료: ${expired.join(' · ')}` }
  }
  return { ok: true, reason: `인증 쿠키 ${AUTH_COOKIE_NAMES.length}종 유효 (값 미출력)` }
}
