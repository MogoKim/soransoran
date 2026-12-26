/**
 * 82cook thin → 검수 화면 어댑터 판정 — 🔴 **순수 변환만. 파일도 네트워크도 DB 도 없다** (§4-AQ)
 *
 * 정본: docs/operations/2026-09-03-raw-supply-chain-design.md §4-AQ
 *
 * 🔴 **왜 필요한가.** `thin-detail` 로 82cook 50건을 읽었는데
 *    **하류가 그 파일을 보지 못했다.**
 *
 *    ```
 *    만든 것    ….thin-detail.jsonl
 *    검수 화면  .detail.jsonl · .raw-detail.jsonl 만 읽는다
 *    '….thin-detail.jsonl'.endsWith('.detail.jsonl')  →  false   ← 'n-detail' 이지 '.detail' 이 아니다
 *    ```
 *
 *    새 접미를 만들면서 **하류가 그걸 모른다는 것을 놓쳤다.** 데이터는 온전한데 안 보였다.
 *
 * 🔴 **접미를 `.detail.jsonl` 로 바꾸지 않는 이유.** 그러면 하류가 바로 읽지만,
 *    **저장 정책이 다른 두 종류가 같은 접미를 갖게 된다.**
 *    `raw-detail` 이 굳이 접미를 나눈 이유가 그것이다 —
 *    *"어느 줄이 어떤 규칙으로 저장됐는지 파일만 보고는 알 수 없다"*.
 *    그래서 원본은 그대로 두고 **읽을 수 있는 사본**을 따로 낸다.
 *
 * 🔴 **화면 둘이 요구하는 키가 다르다.**
 *    소스·SRN 검수는 `access`, raw-review 는 `accessStatus` 를 본다.
 *    한 파일로는 둘 다 만족시킬 수 없어 **두 벌**을 낸다.
 */
import { isMemberGateText } from './naver-member-gate'
import { pickLaneField } from './pick-lane'

/**
 * 🔴 **정본 데이터 디렉터리** — 한 곳에서만 정의한다.
 *
 *    러너와 어댑터가 각자 문자열을 들고 있으면 한쪽만 바뀐다. 실제로 그렇게 됐다:
 *    러너는 `readdirSync(DATA_DIR)` 로 얻은 **파일 이름만** 넘겼고,
 *    어댑터는 `--input` 을 받으면 그 문자열을 **그대로** 열었다.
 *    cwd 에는 그런 파일이 없으니 ENOENT 가 났고, 그 실패가 빈 배열로 삼켜졌다.
 */
export const DATA_DIR_NAME = '.microseed-data'

/** thin 입력 한 개를 정본 디렉터리 기준으로 푼 결과 */
export type ThinInputResolution =
  | { ok: true; path: string }
  | { ok: false; reason: string }

/**
 * `--input` 한 항목을 **읽을 수 있는 경로**로 바꾼다.
 *
 * 🔴 **맨 이름과 `.microseed-data/…` 를 둘 다 받는다.** 러너는 맨 이름을 넘기고
 *    사람은 경로째 붙여 넣는다. 한쪽만 받으면 나머지 한쪽이 조용히 0행이 된다.
 * 🔴 **이미 디렉터리로 시작하면 다시 붙이지 않는다** — `.microseed-data/.microseed-data/…`
 *    는 없는 경로이고, 없는 경로는 또 0행이 된다.
 * 🔴 **디렉터리 밖은 거부한다.** 절대경로·`..` 는 받지 않는다 — 이 도구가 읽어도 되는 것은
 *    수집물뿐이고, 입력 문자열이 그 경계를 넓히면 안 된다.
 */
export function resolveThinInput(raw: string, dataDir: string = DATA_DIR_NAME): ThinInputResolution {
  const t = raw.trim()
  if (t === '') return { ok: false, reason: '빈 경로다' }
  if (t.includes('\u0000')) return { ok: false, reason: 'NUL 이 들어 있다' }
  if (t.startsWith('/')) return { ok: false, reason: `절대경로는 받지 않는다 — ${dataDir}/ 아래만 읽는다` }
  const segs: string[] = []
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue
    // 🔴 `..` 은 한 칸도 허용하지 않는다 — 경계를 계산으로 판단하지 않는다
    if (seg === '..') return { ok: false, reason: `${dataDir}/ 밖이다 — 거부한다` }
    segs.push(seg)
  }
  if (segs.length === 0) return { ok: false, reason: `${dataDir}/ 아래 파일이 아니다` }
  const full = segs[0] === dataDir ? segs : [dataDir, ...segs]
  if (full.length < 2) return { ok: false, reason: `${dataDir}/ 아래 파일이 아니다` }
  return { ok: true, path: full.join('/') }
}

/**
 * JSONL 본문을 판다 — 🔴 **정상 0행과 읽기 실패를 섞지 않는다.**
 *
 *    빈 배열은 "없다" 와 "못 읽었다" 를 구분하지 못한다. 그 구분이 사라지면
 *    끊긴 파이프라인이 조용한 날처럼 보이고, 실제로 하루를 그렇게 보냈다.
 */
export type JsonlParse =
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; line: number; reason: string }

export function parseJsonl(text: string): JsonlParse {
  const rows: Record<string, unknown>[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const t = (lines[i] ?? '').trim()
    if (t === '') continue
    let v: unknown
    try { v = JSON.parse(t) } catch { return { ok: false, line: i + 1, reason: 'JSON 이 아니다' } }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      return { ok: false, line: i + 1, reason: '객체가 아니다' }
    }
    rows.push(v as Record<string, unknown>)
  }
  return { ok: true, rows }
}

/** 사본 이름 규칙 — 🔴 두 벌이 한 짝이다 */
export const ADAPT_PREFIX = '82cook-adapt-'
export const DETAIL_SUFFIX = '.detail.jsonl'
export const RAW_DETAIL_SUFFIX = '.raw-detail.jsonl'

export type AdaptArtifacts = { detail: boolean; rawDetail: boolean }

/** 디렉터리에 있는 이름들에서 회차별로 어떤 사본이 있는지 모은다 */
export function adaptArtifactsOf(names: readonly string[]): Map<string, AdaptArtifacts> {
  const out = new Map<string, AdaptArtifacts>()
  const touch = (k: string): AdaptArtifacts => {
    const had = out.get(k)
    if (had !== undefined) return had
    const made: AdaptArtifacts = { detail: false, rawDetail: false }
    out.set(k, made)
    return made
  }
  for (const n of names) {
    if (!n.startsWith(ADAPT_PREFIX)) continue
    // 🔴 raw-detail 을 먼저 본다 — `.raw-detail.jsonl` 은 `.detail.jsonl` 로 끝나지 않지만
    //    순서를 명시해 두어야 접미를 바꿀 때 한쪽으로 쏠리지 않는다
    if (n.endsWith(RAW_DETAIL_SUFFIX)) {
      touch(n.slice(ADAPT_PREFIX.length, n.length - RAW_DETAIL_SUFFIX.length)).rawDetail = true
    } else if (n.endsWith(DETAIL_SUFFIX)) {
      touch(n.slice(ADAPT_PREFIX.length, n.length - DETAIL_SUFFIX.length)).detail = true
    }
  }
  return out
}

/**
 * 🔴 **두 벌이 다 있어야 완료다.** 한쪽만 있으면 완료로 세지 않는다 —
 *    detail 만 있고 raw-detail 이 없으면 raw-review 화면이 그 회차를 영영 못 본다.
 *    다음 회차가 다시 만들게 두는 편이 낫다. 별도 checkpoint 를 만들지 않는 이유이기도 하다:
 *    **산출물 자체가 진행 상태다.**
 */
export function completedAdaptKeys(names: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const [k, a] of adaptArtifactsOf(names)) if (a.detail && a.rawDetail) out.add(k)
  return out
}

/** 한쪽만 난 회차 — 다음 회차가 다시 처리한다 */
export function partialAdaptKeys(names: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const [k, a] of adaptArtifactsOf(names)) if (a.detail !== a.rawDetail) out.add(k)
  return out
}

/** 🔴 전문 키 — 어느 출력에도 만들지 않는다 (thin 계약 그대로) */
export const FORBIDDEN_KEYS: readonly string[] = [
  'rawBody', 'body', 'sourceBody', 'bodyText', 'content', 'rawComments', 'html', 'bodyHtml',
] as const

/**
 * 소스·SRN 검수 화면(`.detail.jsonl`)이 읽는 키
 *
 * 🔴 **세 시각을 더한다** (2026-09-17). 얇은 행이 들고 온 시각을 여기서 다시 버리면
 *    생성·적재가 영영 보지 못한다 — 한 군데만 뚫어서는 길이 나지 않는다.
 */
export const DETAIL_KEYS: readonly string[] = [
  'runId', 'axis', 'access', 'sourceSite', 'sourceArticleId', 'url', 'lane',
  'bodyLength', 'lengthBasis', 'imageCount', 'commentCount',
  'safetyVerdict', 'safetyReasons', 'assetAxes', 'reason', 'title', 'bodyHead',
  // 🔴 반응(조회 · 자리)은 싣지 않는다 — 정본은 목록 artifact 다(`sourceListedAt` 으로 잇는다 · 2026-09-30 Lane B)
  'sourcePostedAt', 'sourceListedAt', 'sourceCapturedAt',
  // 🔴 고른 자리 표식(12-24 PR-B · 12-26 사고): toDetailRecord 가 싣는 칸은 이 허용 목록에도 있어야 adapt 관문을 지난다.
  //    12-25 밤 on 첫 바퀴부터 공급 4곳 전부 「계약에 없는 키 pickLane」 으로 멈췄다 — 그림자는 칸을 안 만들어 못 잡았다
  'pickLane',
] as const

/** 🔴 있어도 되고 없어도 되는 칸 — `pickLaneField` 는 모르는 값이면 칸을 만들지 않는다(그림자 · off · 옛 파일). 계약 검사는 「필수 칸 ⊆ 행 ⊆ 계약」 으로 잰다 */
export const OPTIONAL_DETAIL_KEYS: readonly string[] = ['pickLane'] as const

/** raw-review 화면(`.raw-detail.jsonl`)이 읽는 키 */
export const RAW_DETAIL_KEYS: readonly string[] = [
  'sourceArticleId', 'sourceSite', 'url', 'title', 'lane',
  'accessStatus', 'bodyLength', 'bodyHead', 'axis',
  'safetyVerdict', 'safetyReasons', 'imageCount', 'commentCount', 'runId', 'fetchedAt',
  'sourcePostedAt', 'sourceListedAt', 'sourceCapturedAt',
  'pickLane',
] as const

/** 글감 축 — 분류는 길이로 가르지 않아 읽을 수 있고 안전한 글은 전부 이 축이다 */
export const SOURCE_AXIS = 'seedOriginality'

/**
 * 🔴 **없는 값을 지어내지 않는다.** thin 이 안 재는 것은 정직하게 기본값을 둔다.
 *    `access` 는 예외다 — thin 은 읽기에 성공한 것만 본문 길이가 0 보다 크므로,
 *    그 사실로부터 유도한다(아래 `accessOf`).
 */
export const DEFAULT_IMAGE_COUNT = 0

/** 🔴 얇은 행의 사진 수 — 센 값(0 이상 정수)이면 그대로, 없으면 기본값. 여기서 지어내지 않는다 */
export function imageCountOf(r: ThinRow): number {
  const n = r.imageCount
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_IMAGE_COUNT
}
export const DEFAULT_LENGTH_BASIS = 'body'
export const DEFAULT_LANE = 'originalRaw'

export type ThinRow = {
  sourceArticleId?: string
  sourceSite?: string
  url?: string
  title?: string
  commentCount?: number
  bodyLength?: number
  bodyHead?: string
  axis?: string
  safetyVerdict?: string
  safetyReasons?: string
  reason?: string
  runId?: string
  fetchedAt?: string
  /**
   * 🔴 **파일에서 읽은 행이라 전부 `?` 다** — 옛 얇은 파일에는 이 세 키가 없다.
   *    `micro-seed-82cook-thin.ThinRow` 와 이름이 같지만 **여기는 입력 쪽 모양**이고,
   *    그쪽은 산출 쪽 모양이다. 없으면 `undefined` 이고 `S()` 가 빈 문자열로 읽는다.
   */
  sourcePostedAt?: string
  sourceListedAt?: string
  sourceCapturedAt?: string
  /** 🔴 (12-03) 수집기가 본문 칸에서 센 사진 수 — 옛 얇은 파일 · 세지 않은 소스는 없거나 null */
  imageCount?: number | null
  /** 🔴 (12-24 · HOT-LANE PR-B) 고른 자리 표식 — 파일에서 읽은 값이라 모양을 믿지 않는다(`pickLaneField` 가 아는 값만 옮긴다) */
  pickLane?: unknown
}

const S = (v: unknown): string => (typeof v === 'string' ? v : String(v ?? ''))
const N = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/**
 * 🔴 **읽기 성공 여부를 지어내지 않는다.**
 *
 * thin 러너는 404 를 만나면 `bodyLength = 0` 으로 남긴다.
 * 그걸 전부 `ok` 로 적으면 **읽지 못한 글이 판단 대상이 된다**(§4-S 위반).
 * 그래서 길이로부터 유도한다 — 0 이면 읽지 못한 것이다.
 */
export function accessOf(r: ThinRow): 'ok' | 'failed' {
  // 🔴 카페 가입 안내는 길이가 있어도 읽은 것이 아니다 (2026-10-04~07 실측 — 244~275자 안내가 ok 로 적혔다)
  if (isMemberGateText(S(r.bodyHead))) return 'failed'
  return N(r.bodyLength) > 0 ? 'ok' : 'failed'
}

/** 소스·SRN 검수용 행 — 🔴 전문 키 없음 */
export function toDetailRecord(r: ThinRow): Record<string, unknown> {
  return {
    runId: S(r.runId),
    axis: S(r.axis),
    access: accessOf(r),
    sourceSite: S(r.sourceSite),
    sourceArticleId: S(r.sourceArticleId),
    url: S(r.url),
    lane: DEFAULT_LANE,
    bodyLength: N(r.bodyLength),
    lengthBasis: DEFAULT_LENGTH_BASIS,
    imageCount: imageCountOf(r),
    commentCount: N(r.commentCount),
    safetyVerdict: S(r.safetyVerdict),
    safetyReasons: S(r.safetyReasons),
    // 🔴 thin 은 사연 축을 재지 않았다. 빈 값이 "없다" 가 아니라 "안 쟀다" 임을 reason 이 말한다
    assetAxes: '',
    reason: S(r.reason),
    title: S(r.title),
    bodyHead: S(r.bodyHead),
    // 🔴 얇은 행이 들고 온 세 시각을 그대로 옮긴다. 여기서 재지도 메우지도 않는다
    ...sourceTimesOf(r),
    // 🔴 고른 자리 표식(홉 ③) — `lane`(원천 레인 'originalRaw')과 다른 칸이다. 아는 값만 옮긴다
    ...pickLaneField(r.pickLane),
  }
}

/** raw-review 용 행 — 🔴 키 이름이 `accessStatus` 다 */
export function toRawDetailRecord(r: ThinRow): Record<string, unknown> {
  return {
    sourceArticleId: S(r.sourceArticleId),
    sourceSite: S(r.sourceSite),
    url: S(r.url),
    title: S(r.title),
    lane: DEFAULT_LANE,
    accessStatus: accessOf(r),
    bodyLength: N(r.bodyLength),
    bodyHead: S(r.bodyHead),
    axis: S(r.axis),
    safetyVerdict: S(r.safetyVerdict),
    safetyReasons: S(r.safetyReasons),
    imageCount: imageCountOf(r),
    commentCount: N(r.commentCount),
    runId: S(r.runId),
    fetchedAt: S(r.fetchedAt),
    ...sourceTimesOf(r),
    ...pickLaneField(r.pickLane),
  }
}

/**
 * 🔴 얇은 행의 세 시각 — **없으면 빈 문자열(모른다)** 이다.
 *
 *    옛 얇은 행에는 이 키가 없다. 그때 `undefined` 를 그대로 흘리면 JSON 에서 키가
 *    사라지고, 다음 단계는 "키가 없다" 와 "모른다" 를 구분하지 못한다.
 *    그래서 **항상 세 키를 채운다** — 값이 빈 문자열일 뿐이다.
 */
function sourceTimesOf(r: ThinRow): {
  sourcePostedAt: string; sourceListedAt: string; sourceCapturedAt: string
} {
  return {
    sourcePostedAt: S(r.sourcePostedAt),
    sourceListedAt: S(r.sourceListedAt),
    sourceCapturedAt: S(r.sourceCapturedAt),
  }
}

export type AdaptStats = {
  total: number
  /** 글감 후보 */
  sourceCandidates: number
  /** 🔴 어느 화면에도 안 뜨는 것 */
  dropped: number
  /** 읽지 못한 것 */
  unreadable: number
}

/**
 * 화면에 무엇이 뜰지 미리 센다 — 🔴 **화면의 조건과 같은 식으로 센다.**
 *
 * 두 화면 모두 `축 + access=ok + safety=pass` 를 요구한다.
 * `drop` · `hardExclude` 는 어느 쪽에도 오르지 않는다.
 */
export function statsOf(rows: readonly ThinRow[]): AdaptStats {
  const eligible = (r: ThinRow, axis: string): boolean =>
    S(r.axis) === axis && accessOf(r) === 'ok' && S(r.safetyVerdict) === 'pass'
  return {
    total: rows.length,
    sourceCandidates: rows.filter((r) => eligible(r, SOURCE_AXIS)).length,
    dropped: rows.filter((r) =>
      S(r.axis) === 'drop' || S(r.safetyVerdict) === 'hardExclude').length,
    unreadable: rows.filter((r) => accessOf(r) !== 'ok').length,
  }
}

/**
 * 출력 직전 마지막 관문 — 🔴 **전문 키와 계약 밖 키를 둘 다 막는다.**
 */
export function violatesAdapt(
  row: Record<string, unknown>, allowed: readonly string[], bodyHeadChars: number,
): string[] {
  const bad: string[] = []
  for (const k of FORBIDDEN_KEYS) {
    if (k in row) bad.push(`🔴 전문 키 ${k} 가 있다`)
  }
  for (const k of Object.keys(row)) {
    if (!allowed.includes(k)) bad.push(`🔴 계약에 없는 키 ${k}`)
  }
  const head = row.bodyHead
  if (typeof head === 'string' && head.length > bodyHeadChars) {
    bad.push(`🔴 bodyHead ${head.length}자 — ${bodyHeadChars}자를 넘는다`)
  }
  return bad
}
