/**
 * 수집 원천 목록 — 🔴 **카페마다 한 줄. 순수 함수 · 네트워크·DB·파일 0**
 *
 * 왜 이 파일이 있는가:
 *   카페 번호 · 게시판 · 하루 요청 수 · 호칭 낱말이 열 곳 넘게 흩어져 있어서 카페 하나를 더하려면
 *   코드 18곳을 고쳐야 했다. 카페를 더하는 일은 **이 배열에 한 줄 + 수집 계정 가입**이다.
 *   언제 도는가는 `cycle-schedule.ts` 의 `CYCLES` 가 정한다 — 여기에 시각을 적지 않는다.
 *   공급 원천 목록(`supply-process` 의 `SUPPLY_SOURCES` · `CAFE_OF`)과 출처 이름 가리기(`source-profile` ·
 *   `maskSensitive`)도 이 표에서 파생한다 — 카페를 더하면 그 이름이 저절로 가려지고 확인된다.
 */
import { CYCLES, cyclePublishWindow } from './cycle-schedule'
import { HIGHEST_RUNTIME_STAGE, profileOf, type RuntimeStage } from './scale-profile'
import { postedSpanOf, postedWindowOfKstDay, withinEligibilityWindow, type PostedSpan } from './source-slot-release'

export type CollectSourceRow = {
  /** 네이버 카페 주소의 영문 id — `cafe.naver.com/{id}` */
  readonly id: string
  readonly label: string
  /** 신형 주소가 쓰는 숫자 카페 번호 */
  readonly cafeNo: string
  /** 읽는 게시판 — `0` 은 전체글보기 */
  readonly menuId: string
  readonly boardLabel: string
  /**
   * 한 바퀴 목록 쪽 상한(50줄 쪽 · 로그인 없는 창). 1쪽부터 읽고, 그 쪽에 후보 창(지금 − N) 밖 일반 글이 있으면 멈춘다(`readNextPage`).
   *    🔴 숫자는 가장 바쁜 3시간 실측(12-05 08:3x · 50줄 쪽)이다 — 레몬 6 · 나머지 2. 한가하면 1쪽에서 저절로 멈춘다.
   *    로그인 없는 창의 하루 목록 요청 상한 = 바퀴 수 × 이 값(`listDailyRequestsOf`).
   */
  readonly maxListPages: number
  /**
   * 🔴 하루 요청 상한 — **계정 창**(`navercafe:<cafe>`)으로 나가는 요청의 천장: 본문 · 회원 확인(목록이 막힌 회차는 대체 목록 1쪽까지).
   *    로그인 없는 창의 목록은 따로 센다(`navercafe-list:<cafe>` · `listDailyRequestsOf`) — 계정 300 에 들어가지 않는다.
   */
  readonly dailyRequests: number
  /** 원출처 커뮤니티 호칭 — 소란소란 글에 그대로 남으면 옮겨 온 티가 난다(치환 대상) */
  readonly addressTerms: readonly string[]
  /**
   * 🔴 **출처 카페 이름 · 줄임말 — 우리 글에 절대 나오지 않는다**(창업자 12-02).
   *    모델 입력에서 「다른 곳」으로 바꾸고(`maskSensitive`) 마지막 적재에서 다시 본다(`originTraceHitsIn`).
   */
  readonly traceNames: readonly string[]
  /**
   * 카페 홈 회원 확인을 언제 하나 — `daily` 는 그날 첫 회차(와 세션 · 가입 화면 실패 뒤)에만,
   * `everyCycle` 은 매 회차. 🔴 `daily` 는 본문 감지기(`isMemberGateText`)가 그 카페의 가입 화면 문구를
   *    알 때만 쓴다 — 모르는 화면이면 건너뛴 회차가 가입 안내를 본문으로 저장한다(10-04 사고).
   */
  readonly memberCheck: MemberCheckMode
}

export type MemberCheckMode = 'daily' | 'everyCycle'

/**
 * 🔴 하루 요청 합 = 계정 상한(300). 숫자는 표의 값이다 — 주 1회 카페별 수율을 보고 사람이 고친다.
 * 🔴 미즈넷 · 파우더룸은 가입 화면 문구를 아직 못 받아 `everyCycle` 이다 — 받는 날 문구를
 *    `MEMBER_GATE_MARKERS` 에 넣고 이 칸만 `daily` 로 바꾼다.
 * 🔴 미즈넷은 수다♡일상(771)을 읽는다 — 전체글(0)은 핫딜 · 사진 게시판이 섞여 반응이 약하다
 *    (12-05 실측 · 나중 댓글 평균 2.6 · 사진 59%).
 */
export const COLLECT_SOURCES = [
  {
    id: 'remonterrace', label: '레몬테라스', cafeNo: '10298136',
    menuId: '23', boardLabel: '쫑알쫑알 게시판', maxListPages: 6,
    dailyRequests: 110, addressTerms: ['레테님들', '레테님'],
    traceNames: ['레몬테라스', '레테'], memberCheck: 'daily',
  },
  {
    id: 'miznett', label: '미즈넷', cafeNo: '15724392',
    menuId: '771', boardLabel: '수다♡일상', maxListPages: 2,
    dailyRequests: 80, addressTerms: [],
    traceNames: ['미즈넷'], memberCheck: 'everyCycle',
  },
  {
    id: 'cosmania', label: '파우더룸', cafeNo: '10050813',
    menuId: '3', boardLabel: '자유 톡', maxListPages: 2,
    dailyRequests: 70, addressTerms: [],
    traceNames: ['파우더룸', '파룸'], memberCheck: 'everyCycle',
  },
  {
    id: 'wgang', label: '우아한 갱년기', cafeNo: '29349320',
    menuId: '0', boardLabel: '전체글보기', maxListPages: 2,
    dailyRequests: 40, addressTerms: ['우갱님들', '우갱님'],
    traceNames: ['우아한 갱년기', '우아한갱년기', '우갱'], memberCheck: 'daily',
  },
] as const satisfies readonly CollectSourceRow[]

/**
 * 🔴 **수집을 끈 출처** — 더는 읽지 않지만 옛 원문 · 옛 재고에 이름이 남아 있다. 이름은 계속 가린다.
 *    수집 표(`COLLECT_SOURCES`)에 두면 모든 소비자가 수집 대상으로 읽으므로 따로 둔다.
 */
export const RETIRED_SOURCES: readonly Pick<CollectSourceRow, 'label' | 'addressTerms' | 'traceNames'>[] = [
  { label: '82쿡', addressTerms: ['82쿡님들', '82쿡님', '82님들', '82님'], traceNames: ['82쿡', '82cook'] },
]

const ALL_SOURCE_ROWS: readonly Pick<CollectSourceRow, 'addressTerms' | 'traceNames'>[] = [...COLLECT_SOURCES, ...RETIRED_SOURCES]

/** 🔴 출처 카페 이름 전부 — 긴 것부터(「레몬테라스」가 「레테」보다 먼저 바뀐다) */
export const SOURCE_TRACE_NAMES: readonly string[] = [...new Set(ALL_SOURCE_ROWS.flatMap((s) => s.traceNames))]
  .sort((a, b) => [...b].length - [...a].length)

/** 🔴 출처 카페 호칭 전부 — 긴 것부터(「레테님들」이 「레테님」보다 먼저) */
export const SOURCE_ADDRESS_TERMS: readonly string[] = [...new Set(ALL_SOURCE_ROWS.flatMap((s) => s.addressTerms))]
  .sort((a, b) => [...b].length - [...a].length)

/**
 * 🔴 **이름 경계** — 두 글자 이름(레테 · 우갱 · 파룸)은 다른 낱말 속에 들어 있을 수 있다(스파룸 · 레테르).
 *    앞에 글자가 붙어 있으면 이름이 아니다. 이름으로 시작하는 다른 낱말은 `NOT_SOURCE_WORDS` 에 적는다.
 *    세 글자 이상 이름은 붙여 써도 이름이다(어제레몬테라스에).
 */
const NOT_SOURCE_WORDS: readonly string[] = ['레테르']
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function sourceNameRe(name: string): RegExp {
  const before = [...name].length <= 2 ? '(?<![가-힣A-Za-z0-9])' : ''
  const notWords = NOT_SOURCE_WORDS.filter((w) => w.startsWith(name) && w !== name)
    .map((w) => `(?!${escapeRe(w.slice(name.length))})`).join('')
  return new RegExp(`${before}${escapeRe(name)}${notWords}`, 'g')
}
const SOURCE_NAME_RES: readonly { name: string; re: RegExp }[] = SOURCE_TRACE_NAMES.map((name) => ({ name, re: sourceNameRe(name) }))

/** 글에 든 출처 카페 이름 */
export function sourceNameHitsIn(text: string): string[] {
  return SOURCE_NAME_RES.filter(({ re }) => { re.lastIndex = 0; return re.test(text) }).map(({ name }) => name)
}

/**
 * 출처 카페 이름 → 「다른 곳」 · 호칭 → 「다들」. 🔴 대괄호 표식을 쓰지 않는다 — 모델이 표식을 따라 쓴다.
 * 🔴 「다른 카페」가 아니다 — 「다른 카페에 올렸는데」는 출처 흔적 행동 패턴(「카페에 … 올렸」)에 걸려 살리려던 글이 건너뛰어진다.
 */
export function replaceSourceNames(text: string): string {
  let out = text
  for (const t of SOURCE_ADDRESS_TERMS) out = out.split(t).join('다들')
  for (const { re } of SOURCE_NAME_RES) out = out.replace(re, '다른 곳')
  return out
}

export type CafeId = (typeof COLLECT_SOURCES)[number]['id']
/** 계정 창 요청의 보호장치 source — 본문 · 회원 확인(목록이 막힌 회차는 대체 목록까지). 계정 하루 합(`accountUsedToday`)에 들어간다 */
export type SourceId = `navercafe:${CafeId}`
/**
 * 🔴 **로그인 없는 창 목록의 보호장치 source** — `SOURCE_IDS` 밖이다. 계정 하루 합에 들어가지 않고 공급 원천 목록에도 없다.
 *    카페마다 하루 상한(`listDailyRequestsOf`)과 403 · 429 · TCP 차단기는 따로 있다.
 */
export type ListSourceId = `navercafe-list:${CafeId}`
/** 보호장치가 상태를 따로 드는 단위 — 계정 창 · 로그인 없는 창 */
export type GuardSourceId = SourceId | ListSourceId
export type CollectSource = (typeof COLLECT_SOURCES)[number]

/**
 * 🔴 **수집 계정 하나의 하루 요청 상한 — 모든 카페 합.** 카페별 상한만 있으면 카페가 늘 때마다
 *    한 계정에서 나가는 양이 저절로 커진다(5곳이면 750). 보호장치가 요청마다 이 합도 본다.
 *    로그인 없는 창의 목록은 여기 들어가지 않는다(12-05 · `ListSourceId`).
 */
export const ACCOUNT_DAILY_REQUESTS = 300

/** 수집 job 하나 — 바퀴마다 원천 목록을 차례로 돈다 */
export const COLLECT_JOB_LABEL = 'com.soransoran.navercafe-collect'

/** 카페 홈 회원 확인 — 요청 1 */
export const MEMBER_CHECK_REQUESTS = 1

export const SOURCE_IDS: readonly SourceId[] = COLLECT_SOURCES.map((s) => sourceIdOf(s.id))

export function sourceIdOf(cafeId: CafeId): SourceId {
  return `navercafe:${cafeId}`
}

export function listSourceIdOf(cafeId: CafeId): ListSourceId {
  return `navercafe-list:${cafeId}`
}

export function findSource(cafeId: string): CollectSource | null {
  return COLLECT_SOURCES.find((s) => s.id === cafeId) ?? null
}

export function sourceOfId(source: string): CollectSource | null {
  return COLLECT_SOURCES.find((s) => sourceIdOf(s.id) === source) ?? null
}

/** 로그인 없는 창 source 의 카페 */
export function sourceOfListId(source: string): CollectSource | null {
  return COLLECT_SOURCES.find((s) => listSourceIdOf(s.id) === source) ?? null
}

export function isSourceId(v: string): v is SourceId {
  return sourceOfId(v) !== null
}

/** 🔴 같은 카페의 다른 창 source — 한쪽 403 · 429 차단기가 열리면 다른 쪽도 요청하지 않는다(`canRequest`) */
export function siblingSourceOf(source: GuardSourceId): GuardSourceId | null {
  const acc = sourceOfId(source)
  if (acc !== null) return listSourceIdOf(acc.id)
  const list = sourceOfListId(source)
  return list === null ? null : sourceIdOf(list.id)
}

/** 그 source 의 하루 요청 상한. 모르는 원천은 0 — 열지 않는다 */
export function dailyRequestsOf(source: string): number {
  const acc = sourceOfId(source)
  if (acc !== null) return acc.dailyRequests
  const list = sourceOfListId(source)
  return list === null ? 0 : listDailyRequestsOf(list)
}

/** 🔴 로그인 없는 창의 하루 목록 요청 상한 = 바퀴 수 × 쪽 상한(레몬 78 · 나머지 26) */
export function listDailyRequestsOf(s: Pick<CollectSourceRow, 'maxListPages'>): number {
  return CYCLES.length * s.maxListPages
}

/** 목록 한 쪽의 줄 수 — 주소에 `size=50` 을 붙인다 */
export const LIST_PAGE_SIZE = 50

/**
 * 한 회차가 실제로 도는 목록 길 — 게시판 · 쪽 · 창 · 장부를 같이 정한다. 고르는 줄은 길과 무관하게 하나다(`pickCandidateOf`).
 */
export type CollectLane = {
  menuId: string
  boardLabel: string
  maxListPages: number
  pageSize: number
  /** 목록을 여는 창 — `anonymous` 는 storageState 없는 browser context */
  listContext: 'anonymous' | 'account'
  /** 🔴 목록 요청이 계정 장부(`navercafe:<cafe>`)에 들어가는가 */
  listOnAccount: boolean
}

type LaneRow = Pick<CollectSourceRow, 'menuId' | 'boardLabel' | 'maxListPages'>

/** 표의 길 — 로그인 없는 창 · 표의 게시판 · 쪽 상한 */
export function laneOf(s: LaneRow): CollectLane {
  return {
    menuId: s.menuId, boardLabel: s.boardLabel, maxListPages: s.maxListPages,
    pageSize: LIST_PAGE_SIZE, listContext: 'anonymous', listOnAccount: false,
  }
}

/**
 * 🔴 **회차 자동 대체 길**(`LIST_ANON_BLOCKED`) — 로그인 없는 목록이 막힌 회차만 같은 게시판을 **계정 창으로 1쪽** 읽는다.
 *    고르는 방식이 아니다 — 같은 고르는 줄(`pickCandidateOf`)을 지난다. 1쪽은 옛 대체 길(12-05)의 쪽 수 그대로다.
 *    목록 1건이 계정 장부에 들어간다 — 바퀴 몫(`overheadPerCycle`)에 넣지 않는다(막힌 회차의 예외다 · 보호장치가 요청마다 하루 합을 본다).
 */
export function accountFallbackLaneOf(s: LaneRow): CollectLane {
  return { ...laneOf(s), maxListPages: 1, listContext: 'account', listOnAccount: true }
}

/**
 * 한 바퀴에서 본문 말고 **계정 창으로** 늘 쓰는 요청의 최대 — `everyCycle` 이면 회원 확인.
 * 🔴 목록은 로그인 없는 창이라 계정 몫이 아니다(12-05) — 그만큼 본문이 는다.
 * 🔴 `daily` 의 회원 확인은 하루 1번이라 바퀴 몫이 아니다(`memberChecksPerDay`). 실패 뒤 다시 하는 확인은
 *    예외라 식에 넣지 않는다 — 회차 시작의 최소 예산 검사가 그 1건을 더해 보고, 보호장치가 요청마다 하루 합을 본다.
 */
export function overheadPerCycle(s: Pick<CollectSourceRow, 'memberCheck'>): number {
  return s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0
}

/** 하루에 바퀴 몫 밖에서 쓰는 회원 확인 수 — `daily` 는 그날 첫 회차 1번 */
export function memberChecksPerDay(s: Pick<CollectSourceRow, 'memberCheck'>): number {
  return s.memberCheck === 'daily' ? MEMBER_CHECK_REQUESTS : 0
}

/** 하루 본문 상한(설정) — 하루 바퀴(`CYCLES.length`)가 계정 창 몫을 다 써도 남는 몫. 관측 산출이 아니다 */
export function detailCeilingPerDay(s: Pick<CollectSourceRow, 'memberCheck' | 'dailyRequests'>): number {
  return Math.max(0, s.dailyRequests - CYCLES.length * overheadPerCycle(s) - memberChecksPerDay(s))
}

/** 수집 job 의 예약 시각 — 바퀴 표 그대로(`{hour, minute}` 모양을 읽는 관제 · 준비도용) */
export const COLLECT_SLOTS: readonly { hour: number; minute: number }[] =
  CYCLES.map((c) => ({ hour: Math.floor(c.minute / 60), minute: c.minute % 60 }))

/** KST 자정에서 센 분 */
export function kstMinuteOf(at: Date): number {
  const k = new Date(at.getTime() + 9 * 3_600_000)
  return k.getUTCHours() * 60 + k.getUTCMinutes()
}

/** 오늘(KST 날짜) 이 시각 뒤에 남은 바퀴 수 — 예산은 KST 자정에 돌아온다 */
export function cyclesAfterMinute(minute: number): number {
  return CYCLES.filter((c) => c.minute > minute).length
}

// ─────────────────────────────────────────────────────────
// 목록 — 고르는 한 줄(수집 쪽)
// ─────────────────────────────────────────────────────────

/** 목록 줄의 게시 시각 — 정확한 시각(`HH:MM` · 「n분 전」 · 앞 목록에서 이어 받은 시각) 또는 날짜만(어제 이전 글) */
export type ListRowTiming = { sourceArticleId: string; sourcePinned?: boolean; sourcePostedAt: string | null; sourcePostedDay: string | null }

/**
 * 🔴 **목록 줄의 게시 구간** — 공개 쪽 판정과 **같은 함수**(`postedSpanOf`)다. 본 시각은 목록을 본 시각이다
 *    (날짜만 아는 줄의 어린 끝을 거기서 닫는다). 시각 · 날짜를 모르면 null.
 */
export function listRowSpanOf(r: ListRowTiming, listedAtMs: number): PostedSpan | null {
  const exact = r.sourcePostedAt === null ? Number.NaN : Date.parse(r.sourcePostedAt)
  return postedSpanOf({
    exactMs: Number.isFinite(exact) ? exact : null,
    window: r.sourcePostedDay === null ? null : postedWindowOfKstDay(r.sourcePostedDay),
    seenAtMs: listedAtMs,
  })
}

/**
 * 🔴 **후보 창 — 「지금 − N ~ 지금」 하나**(2026-12-12 A). 게시 시각의 어린 끝이 N 안인 줄 —
 *    공개 자격과 같은 함수(`withinEligibilityWindow`) · 같은 N 이다. 고정 글 · 시각 모름은 창 밖이다.
 */
export function inCandidateWindow(r: ListRowTiming, listedAtMs: number): boolean {
  if (r.sourcePinned === true) return false
  const span = listRowSpanOf(r, listedAtMs)
  return span !== null && withinEligibilityWindow(span.youngestMs, listedAtMs)
}

/**
 * 🔴 **고르는 한 줄 — 수집 쪽** (2026-12-12 A · 창업자 승인): 원천에서 이미 대화가 시작된(댓글 ≥1) 글 가운데 ·
 *    원문이 쓰인 지 N 안(`inCandidateWindow`)인 줄. 후보면 순서 점(게시 시각 · 날짜만 알면 구간 가운데 · ms)을,
 *    아니면 null 을 낸다. 순서는 `sortBySourceRank`(게시 최신 → 글 번호) 하나다 — 공개 쪽과 같은 정렬이다.
 *    🔴 댓글 0 인 글은 이번 바퀴에 열지 않을 뿐이다 — 다음 바퀴에도 N 안이면 다시 본다(이미 연 글은 부르는 쪽이 뺀다).
 *    댓글 수를 못 읽었으면(null) 대화가 시작됐는지 모른다 — 후보가 아니다.
 */
export function pickCandidateOf(r: ListRowTiming & { commentCount: number | null }, listedAtMs: number): number | null {
  if (r.commentCount === null || !(r.commentCount >= 1) || !inCandidateWindow(r, listedAtMs)) return null
  return listRowSpanOf(r, listedAtMs)!.orderMs
}

/**
 * 다음 쪽을 읽을까 — 🔴 이 쪽의 **일반 글이 전부 후보 창 안**이면 그 뒤에도 창 안 글이 있다 → 다음 쪽.
 *    한 줄이라도 창 밖이면 멈춘다. 빈 쪽 · 쪽 상한에서 멈춘다.
 */
export function readNextPage(input: { pageRows: readonly ListRowTiming[]; page: number; maxPages: number; listedAtMs: number }): boolean {
  if (input.page >= input.maxPages) return false
  const rows = input.pageRows.filter((r) => r.sourcePinned !== true)
  if (rows.length === 0) return false
  return rows.every((r) => inCandidateWindow(r, input.listedAtMs))
}

// ─────────────────────────────────────────────────────────
// 바퀴 몫 — 읽는 수 = 이 바퀴 공개 자리 × k (S2 ① · 2026-12-15)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **공개 자리 하나에 읽는 본문 수(k)** — 상수 하나다(S2 ① · 메인 결정 2026-12-15 D2).
 *    근거: 12-06~15 실측에서 공개 1자리를 채우는 데 읽은 글이 평균 1.8편 · 한계 2.3편 들었다 — 그 위에 여유를 둔 값이다.
 *    목적은 더 읽기가 아니라 덜 읽기다 — 읽은 글의 대부분이 살 자격이 있었는데 수요가 없어 버려졌다.
 *    d50 이면 하루 128편이다(옛 판은 하루 본문 상한 합 270 가까이 읽었다). d100 이면 약 250 으로 그 상한 합 안이다.
 */
export const READS_PER_SEAT = 2.5

/**
 * 🔴 **자리를 세는 단계 — 코드 천장(`RUNTIME_STAGES` 의 가장 높은 단계)** (메인 결정 D1 = D′).
 *    수집기는 DB 를 읽지 않아 그날 단계를 모른다. 그날 단계가 낮으면 더 읽을 뿐이다(네이버 요청만 · 계정 300 천장 안 ·
 *    공급은 수요만큼만 사므로 모델 비용은 늘지 않는다). 천장 단계가 오르는 날 저절로 따라간다.
 */
export const READ_SEAT_STAGE: RuntimeStage = HIGHEST_RUNTIME_STAGE

const DAY_MINUTES = 24 * 60

/**
 * 순번 `i` 바퀴의 **공개 자리 수** — 그 단계 프로필의 슬롯 가운데 이 바퀴 공개 창(`cyclePublishWindow`) 안에 든 것.
 *    d20 이상은 바퀴 몫(`cycleQuotas`) 그대로이고, 고정 슬롯 단계(d1~d10)도 같은 식으로 센다.
 *    창은 01:20 부터 다음 날 01:20 까지 빈틈없이 이어진다 — 01:20 전 슬롯은 하루를 더해 23:50 바퀴 창에서 센다.
 */
export function cycleSeatsOf(i: number, stage: RuntimeStage = READ_SEAT_STAGE): number {
  const w = cyclePublishWindow(i)
  if (w === null) return 0
  const first = cyclePublishWindow(0)!.start
  return profileOf(stage).slots.reduce((n, sl) => {
    const m = sl.hour * 60 + sl.minute
    const at = m < first ? m + DAY_MINUTES : m
    return at >= w.start && at < w.end ? n + sl.count : n
  }, 0)
}

/** 🔴 **이 바퀴 총 읽는 수 R** = ⌈자리 × k⌉ — 카페 넷이 나눠 읽는다(`cafeReadShare`). 모르는 바퀴는 0 */
export function cycleReadTarget(i: number, stage: RuntimeStage = READ_SEAT_STAGE): number {
  return Math.ceil(cycleSeatsOf(i, stage) * READS_PER_SEAT)
}

/** 회차 기록 가운데 몫 계산이 읽는 칸 — `collect-run-record` 의 `CollectRunRecord` 와 같은 모양 */
export type CycleRunLite = {
  trigger: string; status: string; startedAt: string
  candidateCount?: number | null
  detailRequests?: number
}

/**
 * 🔴 **어제(KST) 예약 바퀴들이 본 후보 수**(`candidateCount` — 고르는 한 줄을 지난 아직 안 연 글).
 *    옛 기록에는 이 칸이 없어 바뀐 첫날은 빈 배열 → 카페 사이 고르게 나뉜다(옛 `newSincePrevious` 는 단위가 달라 읽지 않는다).
 *    되돌린 날은 옛 코드가 `newSincePrevious` 만 읽으므로 이 판의 기록이 걸러져 그날도 고르게 나뉜다.
 */
export function cycleHistoryOf(runs: readonly CycleRunLite[], at: Date): { minute: number; candidateCount: number }[] {
  const day = (d: Date): string => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)
  const yesterday = day(new Date(at.getTime() - 86_400_000))
  return runs
    .filter((r) => r.trigger === 'schedule' && r.status === 'ok' && typeof r.candidateCount === 'number'
      && day(new Date(r.startedAt)) === yesterday)
    .map((r) => ({ minute: kstMinuteOf(new Date(r.startedAt)), candidateCount: r.candidateCount as number }))
}

/** 어제 같은 바퀴(시작 분 `cycleMinute`)에 그 카페가 본 후보 수 — 기록이 없으면 null(카페 사이 고르게) */
export function candidatesOfCycle(history: readonly { minute: number; candidateCount: number }[], cycleMinute: number): number | null {
  const n = history.find((h) => cycleOfMinute(h.minute) === cycleMinute)?.candidateCount
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

/** 그 분에 시작한 회차가 속한 바퀴의 시작 분 — 01:00 전(00:00~00:59)은 전날 마지막 바퀴(23:50) · 23:50~23:59 도 23:50 바퀴 */
function cycleOfMinute(minute: number): number {
  let hit = CYCLES[CYCLES.length - 1]!.minute
  for (const c of CYCLES) if (c.minute <= minute) hit = c.minute
  return hit
}

/**
 * 🔴 **이 카페의 몫** = ⌈남은 R × 이 카페 w ÷ 남은 카페 w 합⌉. `weights[0]` 이 이 카페, 뒤가 아직 안 돈 카페들이다.
 *    w = 어제 같은 바퀴 그 카페 후보 수(`candidatesOfCycle`). 하나라도 모르면(null) · 합이 0 이면 고르게 나눈다.
 *    앞 카페가 덜 읽으면 실행기가 남은 R 을 덜 줄여 뒤 카페 몫이 커진다.
 */
export function cafeReadShare(input: { readLeft: number; weights: readonly (number | null)[] }): number {
  const left = Math.max(0, Math.floor(input.readLeft))
  const n = input.weights.length
  if (left === 0 || n === 0) return 0
  const known = input.weights.every((w) => typeof w === 'number' && Number.isFinite(w) && w >= 0)
  const sum = known ? (input.weights as number[]).reduce((a, b) => a + b, 0) : 0
  if (!known || sum <= 0) return Math.ceil(left / n)
  return Math.ceil((left * (input.weights[0] as number)) / sum)
}

/** 그 카페가 이 바퀴(시작 `sinceMs` 이후)에 실제로 연 본문 수 — 실행기가 남은 R 을 줄일 때 쓴다 */
export function detailRequestsSince(runs: readonly CycleRunLite[], sinceMs: number): number {
  return runs.reduce((n, r) => {
    const at = Date.parse(r.startedAt)
    const d = r.detailRequests
    return Number.isFinite(at) && at >= sinceMs && typeof d === 'number' && Number.isFinite(d) && d > 0 ? n + d : n
  }, 0)
}

export type CycleQuotaInput = {
  dailyLimit: number
  /** 보호장치가 센 오늘 계정 창 사용량 — 이 바퀴의 회원 확인(막힌 회차면 대체 목록)까지 들어 있다 */
  usedToday: number
  accountLimit: number
  accountUsedToday: number
  /** 오늘 이 바퀴 뒤에 남은 바퀴 수 */
  cyclesAfter: number
  /** 남은 바퀴마다 계정 창으로 쓰는 매 회차 회원 확인 요청의 최대(`overheadPerCycle`) */
  overheadPerCycle: number
  /** 이 바퀴에서 고를 수 있는 글 — 고르는 한 줄(`pickCandidateOf`)을 지난 아직 안 연 글 수 */
  newCount: number
  /** 이 카페의 몫(`cafeReadShare`) — 이 바퀴 R 가운데 이 카페가 읽을 수 */
  readShare: number
}

export type CycleQuota = { quota: number; detailLeft: number; reserve: number; reason: string }

/**
 * 🔴 **이 바퀴에서 열 본문 수** = min(후보 수, 이 카페 몫, 남은 본문 예산). 후보가 적으면 전부다.
 *    몫은 자리 × k 에서 온다(`cycleReadTarget` · `cafeReadShare`) — 하루 예산을 바퀴에 나누지 않는다.
 *    🔴 하루 상한은 천장으로만 남는다: 남은 예산(카페 하루 · 계정 하루)에서 남은 바퀴마다 회원 확인(`everyCycle`) · 본문 1건을
 *       먼저 떼어 둔다 — 하루 바퀴가 어떻게 돌아도 하루 상한을 넘지 않고, 마지막 바퀴까지 후보를 보고 하나는 열 수 있다.
 */
export function cycleDetailQuota(i: CycleQuotaInput): CycleQuota {
  const budgetLeft = Math.max(0, Math.min(i.dailyLimit - i.usedToday, i.accountLimit - i.accountUsedToday))
  const reserve = Math.max(0, i.cyclesAfter) * (Math.max(0, i.overheadPerCycle) + 1)
  const detailLeft = Math.max(0, budgetLeft - reserve)
  const newCount = Math.max(0, Math.floor(i.newCount))
  const share = Math.max(0, Math.floor(i.readShare))
  const out = (quota: number, reason: string): CycleQuota => ({ quota, detailLeft, reserve, reason })
  if (newCount === 0) return out(0, '후보 0')
  if (detailLeft === 0) return out(0, `남은 본문 예산 0 (남은 ${budgetLeft} · 남은 바퀴 몫 ${reserve})`)
  return out(Math.min(newCount, share, detailLeft), `이 카페 몫 ${share} · 후보 ${newCount} · 남은 본문 ${detailLeft}`)
}
