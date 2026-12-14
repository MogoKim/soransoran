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
import { CYCLES } from './cycle-schedule'

export type CollectSourceRow = {
  /** 네이버 카페 주소의 영문 id — `cafe.naver.com/{id}` */
  readonly id: string
  readonly label: string
  /** 신형 주소가 쓰는 숫자 카페 번호 */
  readonly cafeNo: string
  /**
   * 🔴 **고르는 방식 — 되돌림 한 칸** (12-04 창업자 승인 · 12-05 배포).
   *    `early-comments` = 로그인 없는 창으로 목록(50줄 · 후보 창이 덮일 때까지 쪽) → 쓴 지 1h 넘은 앞 바퀴 뒤 글을 시간당 댓글 순으로.
   *    `newest` = 옛 동작 그대로(계정 창 목록 · 1쪽 15줄 · 새 글 비율 몫 · 게시 시각 최신순 · `newest` 칸의 게시판).
   *    되돌릴 때는 이 칸만 `newest` 로 바꾼다.
   */
  readonly selection: CollectSelection
  /** `early-comments` 가 읽는 게시판 — `0` 은 전체글보기 */
  readonly menuId: string
  readonly boardLabel: string
  /**
   * `early-comments` 의 한 바퀴 목록 쪽 상한(50줄 쪽). 1쪽부터 읽고, 그 쪽의 가장 오래된 일반 글이 후보 창보다 오래되면 멈춘다(`readNextPage`).
   *    🔴 숫자는 가장 바쁜 3시간 실측(12-05 08:3x · 50줄 쪽)이다 — 레몬 6 · 나머지 2. 한가하면 1쪽에서 저절로 멈춘다.
   *    로그인 없는 창의 하루 목록 요청 상한 = 바퀴 수 × 이 값(`listDailyRequestsOf`).
   */
  readonly maxListPages: number
  /** 🔴 `newest`(옛 동작)가 읽는 게시판 · 쪽 — 되돌린 날 옛 값 그대로 돈다 */
  readonly newest: { readonly menuId: string; readonly boardLabel: string; readonly maxListPages: number }
  /**
   * 🔴 하루 요청 상한 — **계정 창**(`navercafe:<cafe>`)으로 나가는 요청의 천장: 본문 · 회원 확인(`newest` 면 목록까지).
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

/** 고르는 방식 — `CollectSourceRow.selection` */
export type CollectSelection = 'newest' | 'early-comments'
export const COLLECT_SELECTIONS: readonly CollectSelection[] = ['newest', 'early-comments']

export type MemberCheckMode = 'daily' | 'everyCycle'

/**
 * 🔴 하루 요청 합 = 계정 상한(300). 숫자는 표의 값이다 — 주 1회 카페별 수율을 보고 사람이 고친다.
 * 🔴 미즈넷 · 파우더룸은 가입 화면 문구를 아직 못 받아 `everyCycle` 이다 — 받는 날 문구를
 *    `MEMBER_GATE_MARKERS` 에 넣고 이 칸만 `daily` 로 바꾼다.
 * 🔴 미즈넷은 `early-comments` 에서 수다♡일상(771)을 읽는다 — 전체글(0)은 핫딜 · 사진 게시판이 섞여 반응이 약하다
 *    (12-05 실측 · 나중 댓글 평균 2.6 · 사진 59%). `newest` 로 되돌리면 옛 전체글(0)로 돌아간다.
 */
export const COLLECT_SOURCES = [
  {
    id: 'remonterrace', label: '레몬테라스', cafeNo: '10298136', selection: 'early-comments',
    menuId: '23', boardLabel: '쫑알쫑알 게시판', maxListPages: 6,
    newest: { menuId: '23', boardLabel: '쫑알쫑알 게시판', maxListPages: 1 },
    dailyRequests: 110, addressTerms: ['레테님들', '레테님'],
    traceNames: ['레몬테라스', '레테'], memberCheck: 'daily',
  },
  {
    id: 'miznett', label: '미즈넷', cafeNo: '15724392', selection: 'early-comments',
    menuId: '771', boardLabel: '수다♡일상', maxListPages: 2,
    newest: { menuId: '0', boardLabel: '전체글보기', maxListPages: 1 },
    dailyRequests: 80, addressTerms: [],
    traceNames: ['미즈넷'], memberCheck: 'everyCycle',
  },
  {
    id: 'cosmania', label: '파우더룸', cafeNo: '10050813', selection: 'early-comments',
    menuId: '3', boardLabel: '자유 톡', maxListPages: 2,
    newest: { menuId: '3', boardLabel: '자유 톡', maxListPages: 1 },
    dailyRequests: 70, addressTerms: [],
    traceNames: ['파우더룸', '파룸'], memberCheck: 'everyCycle',
  },
  {
    id: 'wgang', label: '우아한 갱년기', cafeNo: '29349320', selection: 'early-comments',
    menuId: '0', boardLabel: '전체글보기', maxListPages: 2,
    newest: { menuId: '0', boardLabel: '전체글보기', maxListPages: 1 },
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
/** 계정 창 요청의 보호장치 source — 본문 · 회원 확인(`newest` 면 목록까지). 계정 하루 합(`accountUsedToday`)에 들어간다 */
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

/** 목록 한 쪽의 줄 수 — `early-comments` 는 주소에 `size=50` 을 붙인다. `newest` 는 옛 주소 그대로(15줄) */
export const EARLY_LIST_PAGE_SIZE = 50

/**
 * 한 회차가 실제로 도는 길 — 고르는 방식 하나가 게시판 · 쪽 · 창 · 장부를 같이 정한다.
 * 🔴 `selection` 을 넘기면 그 길이다(회차 자동 대체가 `newest` 를 넘긴다). 넘기지 않으면 표의 칸이다.
 */
export type CollectLane = {
  selection: CollectSelection
  menuId: string
  boardLabel: string
  maxListPages: number
  /** 목록 주소의 `size` — null 이면 붙이지 않는다(옛 주소) */
  pageSize: number | null
  /** 목록을 여는 창 — `anonymous` 는 storageState 없는 browser context */
  listContext: 'anonymous' | 'account'
  /** 🔴 목록 요청이 계정 장부(`navercafe:<cafe>`)에 들어가는가 */
  listOnAccount: boolean
}

export function laneOf(
  s: Pick<CollectSourceRow, 'selection' | 'menuId' | 'boardLabel' | 'maxListPages' | 'newest'>,
  selection: CollectSelection = s.selection,
): CollectLane {
  if (selection === 'newest') {
    return {
      selection, menuId: s.newest.menuId, boardLabel: s.newest.boardLabel, maxListPages: s.newest.maxListPages,
      pageSize: null, listContext: 'account', listOnAccount: true,
    }
  }
  return {
    selection, menuId: s.menuId, boardLabel: s.boardLabel, maxListPages: s.maxListPages,
    pageSize: EARLY_LIST_PAGE_SIZE, listContext: 'anonymous', listOnAccount: false,
  }
}

type QuotaRow = Pick<CollectSourceRow, 'selection' | 'menuId' | 'boardLabel' | 'maxListPages' | 'newest' | 'memberCheck'>

/**
 * 한 바퀴에서 본문 말고 **계정 창으로** 늘 쓰는 요청의 최대 — `newest` 면 목록 쪽 전부, `everyCycle` 이면 회원 확인.
 * 🔴 `early-comments` 의 목록은 로그인 없는 창이라 계정 몫이 아니다(12-05) — 그만큼 본문이 는다.
 * 🔴 `daily` 의 회원 확인은 하루 1번이라 바퀴 몫이 아니다(`memberChecksPerDay`). 실패 뒤 다시 하는 확인은
 *    예외라 식에 넣지 않는다 — 회차 시작의 최소 예산 검사가 그 1건을 더해 보고, 보호장치가 요청마다 하루 합을 본다.
 */
export function overheadPerCycle(s: QuotaRow, selection: CollectSelection = s.selection): number {
  const lane = laneOf(s, selection)
  return (lane.listOnAccount ? lane.maxListPages : 0) + (s.memberCheck === 'everyCycle' ? MEMBER_CHECK_REQUESTS : 0)
}

/** 하루에 바퀴 몫 밖에서 쓰는 회원 확인 수 — `daily` 는 그날 첫 회차 1번 */
export function memberChecksPerDay(s: Pick<CollectSourceRow, 'memberCheck'>): number {
  return s.memberCheck === 'daily' ? MEMBER_CHECK_REQUESTS : 0
}

/** 하루 본문 상한(설정) — 하루 바퀴(`CYCLES.length`)가 계정 창 몫을 다 써도 남는 몫. 관측 산출이 아니다 */
export function detailCeilingPerDay(s: QuotaRow & Pick<CollectSourceRow, 'dailyRequests'>, selection: CollectSelection = s.selection): number {
  return Math.max(0, s.dailyRequests - CYCLES.length * overheadPerCycle(s, selection) - memberChecksPerDay(s))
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
// 목록 — 앞 바퀴 뒤 새 글
// ─────────────────────────────────────────────────────────

/**
 * 앞 바퀴의 목록 표식 — 그 목록에서 가장 큰 글 번호와 목록을 읽은 시각.
 * 🔴 카페 글 번호는 카페 전체 일련번호라, 표식보다 큰 번호는 **그 목록을 읽은 뒤에 쓴 글**이다.
 *    번호로 게시 순서를 매기지는 않는다(그건 게시 시각이 한다) — 표식과의 대소만 본다.
 */
export type ListMark = { maxArticleId: number; listedAt: string }

export type ListRowLite = { sourceArticleId: string; sourcePinned?: boolean }

const idNum = (id: string): number => (/^\d+$/.test(id) ? Number(id) : Number.NaN)

/** 앞 바퀴 뒤에 올라온 글인가. 표식이 없으면 알 수 없다(false) */
export function isNewSince(row: ListRowLite, mark: ListMark | null): boolean {
  if (mark === null || row.sourcePinned === true) return false
  const n = idNum(row.sourceArticleId)
  return Number.isFinite(n) && n > mark.maxArticleId
}

/** 목록 줄들에서 표식을 만든다 — 고정 글은 오래된 공지라 빼고 센다 */
export function listMarkOf(rows: readonly ListRowLite[], listedAt: string): ListMark | null {
  const ids = rows.filter((r) => r.sourcePinned !== true).map((r) => idNum(r.sourceArticleId)).filter(Number.isFinite)
  return ids.length === 0 || Number.isNaN(Date.parse(listedAt)) ? null : { maxArticleId: Math.max(...ids), listedAt }
}

/** 목록 줄의 게시 시각 — 정확한 시각(`HH:MM` · 「n분 전」) 또는 날짜만(어제 이전 글) */
export type ListRowTiming = ListRowLite & { sourcePostedAt: string | null; sourcePostedDay: string | null }

const H_MS = 3_600_000
/** 🔴 주 레인 후보는 쓴 지 1h 이상 — 1h 안의 글은 댓글 신호가 아직 없다(12-04 실측 · 1~3h 댓글 상위 20% 적중 62~75%) */
export const EARLY_MIN_AGE_MS = H_MS
/** 후보 창은 앞 바퀴 목록 시각보다 이만큼 앞에서 연다 — 앞 바퀴에서 1h 가 안 돼 못 고른 글을 이번 바퀴가 받는다 */
export const EARLY_MARK_OVERLAP_MS = H_MS
/** 표식(앞 바퀴 목록)이 없을 때의 창 — 쓴 지 3h 안 */
export const EARLY_WINDOW_NO_MARK_MS = 3 * H_MS

/** 가장 긴 바퀴 사이 간격(분) — 자정을 넘는 간격(23:50 → 01:00)까지 바퀴 표에서 잰다 */
export function maxCycleGapMinutes(): number {
  const m = CYCLES.map((c) => c.minute)
  return Math.max(...m.map((x, i) => (i === 0 ? x + 1440 - m[m.length - 1]! : x - m[i - 1]!)))
}

/**
 * 🔴 **후보 창의 가장 이른 끝 = 가장 긴 바퀴 간격 + 1h**(01:00 → 04:00 이 3h 라 4h). 앞 바퀴 목록이 오래됐어도
 *    (호스트가 멈췄던 날) 창이 하루로 늘어나지 않는다 — 바퀴 표가 바뀌면 저절로 따라간다.
 */
export const EARLY_WINDOW_MAX_MS = maxCycleGapMinutes() * 60_000 + EARLY_MARK_OVERLAP_MS

/** 이 바퀴의 후보 창 — `fromMs` 뒤에 쓴 글만 후보다 */
export type CandidateWindow = { nowMs: number; fromMs: number; mark: ListMark | null }

/**
 * 🔴 **후보 창** = (앞 바퀴 목록 시각 − 1h) 뒤. 낮 바퀴(간격 1~2h)에선 쓴 지 1~3h 와 같고, 간격이 2h 넘는
 *    01:00 · 04:00 · 06:30 에서만 최대 4h 다 — 바퀴 사이에 아무도 고르지 않는 구멍이 생기지 않는다.
 *    표식이 없으면(첫 회차) 쓴 지 3h 안.
 */
export function candidateWindowOf(now: Date, mark: ListMark | null): CandidateWindow {
  const nowMs = now.getTime()
  const listed = mark === null ? Number.NaN : Date.parse(mark.listedAt)
  const fromMs = Number.isFinite(listed)
    ? Math.max(listed - EARLY_MARK_OVERLAP_MS, nowMs - EARLY_WINDOW_MAX_MS)
    : nowMs - EARLY_WINDOW_NO_MARK_MS
  return { nowMs, fromMs, mark: Number.isFinite(listed) ? mark : null }
}

/** KST 날짜(`YYYY-MM-DD`)의 다음 날 00:00 KST(ms) — 날짜만 아는 글이 쓰였을 수 있는 가장 늦은 끝 */
function kstDayEndMs(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (m === null) return null
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1) - 9 * H_MS
}

/** 이 줄은 창보다 오래되지 않았는가 — 쪽 규칙(`readNextPage`)이 쓴다. 정확한 시각은 창 시작과, 날짜만 알면 표식과 견준다 */
function notOlderThanWindow(r: ListRowTiming, w: CandidateWindow): boolean {
  const posted = r.sourcePostedAt === null ? Number.NaN : Date.parse(r.sourcePostedAt)
  if (Number.isFinite(posted)) return posted >= w.fromMs
  // 🔴 날짜만 아는 줄(목록은 어제 글에 날짜만 준다) — 앞 바퀴 표식보다 새 글이면 창 안이다(옛 규칙). 표식이 없으면 모른다 → 멈춤
  if (r.sourcePostedDay !== null) return isNewSince(r, w.mark)
  return false
}

/**
 * 다음 쪽을 읽을까 — 고르는 방식마다 하나.
 *   `early-comments`: 🔴 이 쪽의 **가장 오래된 일반 글까지 전부 후보 창 안**이면 그 뒤에도 창 안 글이 있다 → 다음 쪽.
 *                     한 줄이라도 창보다 오래되면 멈춘다(12-05 · 「전부 새 글이면」을 바꿈).
 *   `newest`(옛 동작): 이 쪽의 일반 글이 **전부** 앞 바퀴 뒤 새 글이면 다음 쪽. 표식이 없으면(첫 회차) 최대 쪽까지 읽는다.
 * 둘 다 빈 쪽 · 쪽 상한에서 멈춘다.
 */
export function readNextPage(input: {
  pageRows: readonly ListRowTiming[]; mark: ListMark | null; page: number; maxPages: number
  selection: CollectSelection; window: CandidateWindow | null
}): boolean {
  if (input.page >= input.maxPages) return false
  const rows = input.pageRows.filter((r) => r.sourcePinned !== true)
  if (rows.length === 0) return false
  if (input.selection === 'early-comments') {
    return input.window !== null && rows.every((r) => notOlderThanWindow(r, input.window!))
  }
  if (input.mark === null) return true
  return rows.every((r) => isNewSince(r, input.mark))
}

/** 주 레인 후보 하나 — 순위의 재료. `ageHours` 는 날짜만 아는 줄이면 가능한 구간의 가운데다 */
export type EarlyCandidate = { ageHours: number; postedMs: number }

/**
 * 🔴 **주 레인 후보인가** (12-04 창업자 승인) — 쓴 지 1h 이상 · 후보 창 안 · 고정 글 아님.
 *    날짜만 아는 줄은 앞 바퀴 뒤 새 글(`isNewSince`)이고 그 표식이 창 안일 때만 후보다 —
 *    나이는 [지금 − 그날 24:00, 지금 − 표식 시각]의 가운데(지어낸 시각이 아니라 관측 구간의 가운데).
 *    이미 연 글은 부르는 쪽이 뺀다(`planAutoFetch` 의 `ALREADY_IN_VAULT`).
 */
export function earlyCandidateOf(r: ListRowTiming, w: CandidateWindow): EarlyCandidate | null {
  if (r.sourcePinned === true) return null
  const posted = r.sourcePostedAt === null ? Number.NaN : Date.parse(r.sourcePostedAt)
  if (Number.isFinite(posted)) {
    const age = w.nowMs - posted
    if (age < EARLY_MIN_AGE_MS || posted < w.fromMs) return null
    return { ageHours: age / H_MS, postedMs: posted }
  }
  if (r.sourcePostedDay === null || w.mark === null || !isNewSince(r, w.mark)) return null
  const listed = Date.parse(w.mark.listedAt)
  const dayEnd = kstDayEndMs(r.sourcePostedDay)
  if (dayEnd === null || listed < w.fromMs) return null
  const minAge = w.nowMs - dayEnd
  const maxAge = w.nowMs - listed
  if (minAge < EARLY_MIN_AGE_MS || maxAge < minAge) return null
  const age = (minAge + maxAge) / 2
  return { ageHours: age / H_MS, postedMs: w.nowMs - age }
}

/**
 * 🔴 **게시 시각을 모르는 글의 하한** — 네이버는 어제 글에 날짜만 준다. 01:00 바퀴가 전날 23:50 뒤의 글을
 *    "어제 00:00 글"로 읽으면 최신순 맨 뒤로 밀리고 나이가 25시간이 된다. 앞 바퀴 뒤에 쓴 글이면
 *    앞 목록을 읽은 시각이 하한이다(지어낸 시각이 아니라 관측의 경계다). 날짜만 아는 글에만 붙인다.
 */
export function postedAfterOf(row: ListRowLite & { sourcePostedDay: string | null }, mark: ListMark | null): string | null {
  return row.sourcePostedDay !== null && isNewSince(row, mark) ? mark!.listedAt : null
}

// ─────────────────────────────────────────────────────────
// 바퀴 몫 — 하루 예산 안에서 새 글 수에 비례
// ─────────────────────────────────────────────────────────

/**
 * 오늘 남은 바퀴들이 볼 새 글의 예상 — **어제 같은 바퀴들이 실제로 본 새 글**.
 * 🔴 손으로 적은 시간대 표 대신 관측을 쓴다. 기록이 빠진 바퀴는 있는 바퀴 평균으로 채운다. 하나도 없으면 null.
 */
export function expectedLaterNew(history: readonly { minute: number; newSincePrevious: number }[], nowMinute: number): number | null {
  const later = CYCLES.filter((c) => c.minute > nowMinute)
  if (later.length === 0) return 0
  const seen = later.map((c) => history.find((h) => cycleOfMinute(h.minute) === c.minute)?.newSincePrevious)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
  if (seen.length === 0) return null
  return (seen.reduce((a, b) => a + b, 0) * later.length) / seen.length
}

/** 회차 기록 가운데 몫 예상이 읽는 칸 — `collect-run-record` 의 `CollectRunRecord` 와 같은 모양 */
export type CycleRunLite = {
  trigger: string; status: string; startedAt: string
  newSincePrevious?: number | null
  /** 🔴 그 회차가 실제로 돈 고르는 방식. 옛 기록에는 없다 — 옛 기록은 전부 `newest` 였다 */
  selection?: CollectSelection | null
}

/**
 * 🔴 **어제(KST) 예약 바퀴들이 본 새 글 — 지금과 같은 고르는 방식의 기록만.**
 *    `newest` 의 「새 글 15」와 `early-comments` 의 「후보 수」는 단위가 다르다. 섞으면 바꾼 첫날 01:00 에 몫의 절반이
 *    한 바퀴로 쏠리고, 되돌린 날 본문이 반 토막 난다. 같은 방식 기록이 없으면 빈 배열 → `expectedLaterNew` 가 null(고르게).
 */
export function cycleHistoryOf(runs: readonly CycleRunLite[], at: Date, selection: CollectSelection): { minute: number; newSincePrevious: number }[] {
  const day = (d: Date): string => new Date(d.getTime() + 9 * H_MS).toISOString().slice(0, 10)
  const yesterday = day(new Date(at.getTime() - 86_400_000))
  return runs
    .filter((r) => r.trigger === 'schedule' && r.status === 'ok' && typeof r.newSincePrevious === 'number'
      && (r.selection ?? 'newest') === selection && day(new Date(r.startedAt)) === yesterday)
    .map((r) => ({ minute: kstMinuteOf(new Date(r.startedAt)), newSincePrevious: r.newSincePrevious as number }))
}

/** 그 분에 시작한 회차가 속한 바퀴의 시작 분 — 01:00 전(00:00~00:59)은 전날 마지막 바퀴(23:50) · 23:50~23:59 도 23:50 바퀴 */
function cycleOfMinute(minute: number): number {
  let hit = CYCLES[CYCLES.length - 1]!.minute
  for (const c of CYCLES) if (c.minute <= minute) hit = c.minute
  return hit
}

export type CycleQuotaInput = {
  dailyLimit: number
  /** 보호장치가 센 오늘 계정 창 사용량 — 이 바퀴의 회원 확인(`newest` 면 목록)까지 들어 있다 */
  usedToday: number
  accountLimit: number
  accountUsedToday: number
  /** 오늘 이 바퀴 뒤에 남은 바퀴 수 */
  cyclesAfter: number
  /** 남은 바퀴마다 계정 창으로 쓰는 목록(`newest` 만) · 매 회차 회원 확인 요청의 최대(`overheadPerCycle`) */
  overheadPerCycle: number
  /** 이 바퀴에서 고를 수 있는 글 — `newest` 는 앞 바퀴 뒤 새 글, `early-comments` 는 아직 안 연 주 레인 후보 수 */
  newCount: number
  /** 오늘 남은 바퀴들이 볼 새 글의 예상(`expectedLaterNew`). 모르면 null — 지금 바퀴만큼씩 본다고 본다 */
  expectedLater: number | null
}

export type CycleQuota = { quota: number; detailLeft: number; reserve: number; reason: string }

/**
 * 🔴 **이 바퀴에서 열 본문 수.** 남은 본문 예산(하루 상한 − 오늘 사용 − 남은 바퀴 몫)을
 *    "지금 새 글 : 남은 바퀴들이 볼 새 글" 비율로 나눈다. 새 글 수를 넘지 않는다.
 *    한 바퀴가 덜 쓰면 남은 몫은 다음 바퀴의 계산에 그대로 돌아간다.
 *    🔴 남은 바퀴마다 목록(최대 · `everyCycle` 이면 회원 확인까지) · 본문 1건을 먼저 떼어 둔다 — 앞 바퀴가 몫을 다 써도
 *       마지막 바퀴까지 새 글을 보고 하나는 열 수 있고, 하루 바퀴가 어떻게 돌아도 하루 상한을 넘지 않는다.
 */
export function cycleDetailQuota(i: CycleQuotaInput): CycleQuota {
  const budgetLeft = Math.max(0, Math.min(i.dailyLimit - i.usedToday, i.accountLimit - i.accountUsedToday))
  const reserve = Math.max(0, i.cyclesAfter) * (Math.max(0, i.overheadPerCycle) + 1)
  const detailLeft = Math.max(0, budgetLeft - reserve)
  const newCount = Math.max(0, Math.floor(i.newCount))
  const out = (quota: number, reason: string): CycleQuota => ({ quota, detailLeft, reserve, reason })
  if (newCount === 0) return out(0, '앞 바퀴 뒤 새 글 0')
  if (detailLeft === 0) return out(0, `남은 본문 예산 0 (남은 ${budgetLeft} · 남은 바퀴 몫 ${reserve})`)
  if (i.cyclesAfter <= 0) return out(Math.min(newCount, detailLeft), '오늘 마지막 바퀴 — 남은 예산을 다 쓴다')
  const later = i.expectedLater ?? newCount * i.cyclesAfter
  const share = Math.floor((detailLeft * newCount) / (newCount + Math.max(0, later)))
  return out(Math.min(newCount, detailLeft, Math.max(1, share)),
    `새 글 ${newCount} : 남은 바퀴 예상 ${Math.round(later)}${i.expectedLater === null ? '(어제 기록 없음 — 고르게)' : ''} · 남은 본문 ${detailLeft}`)
}
