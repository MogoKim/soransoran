/**
 * 네이버 카페 목록 — 🔴 **앞 목록이 본 정확한 시각을 이어 받는다** (12-07 · Fable 판정 3 조건 11)
 *
 * 왜 이 파일이 있는가:
 *   카페 목록은 오늘 쓴 글에 `HH:MM` 을, 어제 쓴 글에 날짜만 보인다. 날짜만 보이는 줄은 그날 구간 전체로만 알 수 있어
 *   순서에서 구간 가운데로 밀린다(`postedSpanOf`). 12-07 실측(읽기 전용): 12-06 22:20 목록에 정확한 시각으로 보인 글
 *   가운데 01:00 목록에 날짜만으로 다시 보인 줄이 한 카페에만 34편 — 하루 중 가장 붐비는 한 시간의 시각이 사라졌다.
 *
 * 무엇을 하나:
 *   날짜만 보이는 줄이 **바로 앞 목록(표식을 만든 그 파일)에 정확한 시각으로 있었으면** 그 시각을 이 줄의 게시 시각으로 쓴다.
 *   · 짝은 **글 번호**로만 짓는다 — 카페 글 번호는 카페 전체 일련번호라 같은 번호는 같은 글이다.
 *   · 지어내는 값 0 — 앞 목록의 원문 라벨이 보인 시각 그대로다. 출처 칸(`sourcePostedAtCarriedFrom`)에
 *     그 시각을 처음 본 목록의 시각을 남긴다(줄을 거쳐 다시 이어 받아도 처음 본 목록을 가리킨다).
 *   · 이어 받은 줄은 정확한 시각을 아는 줄이다 — `sourcePostedDay` 는 비운다(둘이 함께면 `assertNaverCandidate` 가
 *     「날짜만 아는 시각을 지어냈다」로 막는다). 이 목록이 날짜만 보였다는 사실은 원문 라벨(`sourcePostedLabel`)에 그대로 남는다.
 *   · 앞 목록이 없거나 · 다른 게시판 줄이거나 · 깨졌거나 · 날짜가 어긋나면 이어 받기 0 — 옛 동작 그대로다. 막는 규칙이 아니다.
 *
 * 🔴 **앞 목록의 쓰임은 둘이고 함수도 둘이다**(2026-12-29):
 *   · 시각 이어 받기(`previousListOf`) — 가장 최근 목록 파일이면 된다. 멈춘 회차의 목록도 본 시각은 맞다.
 *   · 후보의 시작점(`candidateMarkOf`) — 본문 단계를 정상으로 끝낸 정기 회차의 목록만. 멈춘 회차를 쓰면 못 연 글이 사라진다.
 *
 * 🔴 파일 · 네트워크 · DB 를 하지 않는다 — 파일은 수집기(`readListRows`)가 읽어 줄을 넘긴다.
 */
import { collapseByRunId, type CollectRunRecord } from '../../src/lib/collect-run-record'
import { ELIGIBILITY_WINDOW_MS } from '../../src/lib/source-slot-release'
import { postedDayOfLabel } from './micro-seed-navercafe.mjs'

const KST_OFFSET_MS = 9 * 3_600_000

/** 앞 목록에서 이어 받을 수 있는 시각 — `from` 은 그 시각을 라벨로 처음 본 목록의 시각(ISO) */
export type CarriedTime = { postedAt: string; from: string }

/** 앞 목록 하나 — 그 목록을 본 시각과 이어 받을 시각(글 번호 → 시각). 같은 파일 · 같은 게시판 줄에서 만든다 */
export type PreviousList = { listedAt: string; carry: ReadonlyMap<string, CarriedTime> }

/** 정규 ISO 문자열만(`new Date(s).toISOString() === s`) — 모양이 다른 값은 이어 받지 않는다 */
const canonicalIso = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) && new Date(ms).toISOString() === v ? v : null
}

const kstDayOf = (iso: string): string => new Date(Date.parse(iso) + KST_OFFSET_MS).toISOString().slice(0, 10)

/**
 * 🔴 **앞 목록 줄 하나에서 이어 받을 시각** — 없으면 null.
 *    · 이미 이어 받은 줄이면 처음 본 목록(`sourcePostedAtCarriedFrom`)을 그대로 넘긴다
 *    · 아니면 그 줄의 라벨이 **정확한 시각을 보인 줄**만(라벨이 날짜면 null) — 옛 수집기가 날짜 라벨을 00:00 으로
 *      지어 넣은 `sourcePostedAt` 을 이어 받지 않는다
 */
function carriedTimeOfPreviousRow(r: Record<string, unknown>): CarriedTime | null {
  const postedAt = canonicalIso(r.sourcePostedAt)
  if (postedAt === null) return null
  const carriedFrom = canonicalIso(r.sourcePostedAtCarriedFrom)
  if (carriedFrom !== null) return { postedAt, from: carriedFrom }
  const listedAt = canonicalIso(r.sourceListedAt)
  if (listedAt === null || typeof r.sourcePostedLabel !== 'string') return null
  if (postedDayOfLabel(r.sourcePostedLabel, new Date(listedAt)) !== null) return null
  return { postedAt, from: listedAt }
}

/**
 * 🔴 **앞 목록 파일의 줄들 → 이어 받을 시각.** 이 게시판(`menuId`) 줄만 센다 — 다른 게시판 줄은 짝에 쓰지 않는다.
 *    일반 글(숫자 번호 · 고정 아님)이 하나도 없거나 목록 시각을 모르면 null — 부르는 쪽이 다음 파일을 본다.
 */
export function previousListOf(rows: readonly Record<string, unknown>[], menuId: string): PreviousList | null {
  const mine = rows.filter((r) => r.sourceMenuId === menuId && typeof r.sourceArticleId === 'string')
  const listedAt = typeof mine[0]?.sourceListedAt === 'string' ? mine[0].sourceListedAt : ''
  const general = mine.some((r) => r.sourcePinned !== true && /^\d+$/.test(r.sourceArticleId as string))
  if (!general || Number.isNaN(Date.parse(listedAt))) return null
  const carry = new Map<string, CarriedTime>()
  // 고정 글은 오래된 공지라 짝에서 빠진다
  for (const r of mine) {
    if (r.sourcePinned === true) continue
    const t = carriedTimeOfPreviousRow(r)
    if (t !== null) carry.set(r.sourceArticleId as string, t)
  }
  return { listedAt, carry }
}

/** 이어 받기를 볼 줄의 최소 모양 — 목록 시각 줄(`ListRowTiming`)과 수집 행(`CollectedCandidate`) 둘 다 맞는다 */
type TimedRow = { sourceArticleId: string; sourcePostedAt: string | null; sourcePostedDay: string | null }

/**
 * 🔴 **이 줄이 이어 받을 시각** — 날짜만 보이는 줄이고 · 앞 목록에 **같은 글 번호**가 정확한 시각으로 있었고 ·
 *    그 시각의 KST 날짜가 이 줄의 날짜와 같을 때만. 이미 정확한 시각인 줄은 덮어쓰지 않는다(null).
 */
export function carriedTimeOf(row: TimedRow, prev: PreviousList | null): CarriedTime | null {
  if (prev === null || row.sourcePostedAt !== null || row.sourcePostedDay === null) return null
  const t = prev.carry.get(row.sourceArticleId)
  if (t === undefined || kstDayOf(t.postedAt) !== row.sourcePostedDay) return null
  return t
}

/**
 * 🔴 **줄에 이어 받은 시각을 싣는다** — 이어 받으면 `sourcePostedAt` = 앞 목록의 시각 · `sourcePostedDay` = null ·
 *    `sourcePostedAtCarriedFrom` = 처음 본 목록의 시각. 아니면 줄 그대로에 출처 칸 null.
 *    고르는 줄(`pickCandidateOf`) · 쪽 규칙(`readNextPage`) · 순서(`postedSpanOf`) · 얇은 행(`sourceTimesOf`)이
 *    정확한 시각과 같은 칸(`sourcePostedAt`)을 읽는다 — 따로 갈래를 두지 않는다.
 */
export function withCarriedTime<T extends TimedRow>(row: T, prev: PreviousList | null): T & { sourcePostedAtCarriedFrom: string | null } {
  const t = carriedTimeOf(row, prev)
  if (t === null) return { ...row, sourcePostedAtCarriedFrom: null }
  return { ...row, sourcePostedAt: t.postedAt, sourcePostedDay: null, sourcePostedAtCarriedFrom: t.from }
}

/**
 * 🔴 **본문 단계를 정상으로 끝낸 정기 회차인가** — 회차 기록만 읽는다(새 칸 0). 아래 하나라도 어긋나면 고르기를 마치지 못한 회차다:
 *    · `ok` 가 아님 — 403 · 429 · 로그인 화면 · 가입 안내 · 마감에 본문 0편(전부 `failed`) · 도는 중(`started`)
 *    · 손 실행(`manual`) · 목록만 본 회차(`scout`) — 정기 고르기가 아니다
 *    · 로그인 없는 목록이 막혀 계정 창 1쪽만 본 회차(`listFallback`) — 그 쪽 밖의 글을 못 봤다
 *    · 바퀴 마감으로 고른 글을 남긴 회차(`deadlineLeft` > 0)
 *    · 본문이 연달아 비어 멈췄을 수 있는 회차 — 멈춤 칸은 없지만, 못 읽은 수가 멈춤 선(`emptyBodyStop`)보다 적으면 멈췄을 수 없다
 *    몫이 0 이었거나 몫 밖 글이 남은 회차는 정상 종료다 — 고르기의 결과다.
 */
export function finishedPicking(r: CollectRunRecord, emptyBodyStop: number): boolean {
  return r.status === 'ok' && r.trigger === 'schedule' && r.mode === 'detail'
    && (r.listFallback ?? null) === null && !((r.deadlineLeft ?? 0) > 0)
    && r.detailRequests - r.bodyRows < emptyBodyStop
}

/**
 * 🔴 **후보의 앞 목록 시각**(ms) — 본문 단계를 정상으로 끝낸 가장 최근 정기 회차(`finishedPicking`)가 이 게시판 목록을 본 시각.
 *    그런 회차가 N 안에 없으면 null — 후보는 N 만 본다. 목록 파일이 없거나 깨진 회차는 건너뛰고 그 앞 회차를 본다.
 *    `readRows` 는 그 회차의 목록 파일 줄(없으면 null)이다. 정기 회차와 `--list-probe` 가 같은 함수를 부른다.
 */
export function candidateMarkOf(i: {
  runs: readonly CollectRunRecord[]; menuId: string; nowMs: number; emptyBodyStop: number
  readRows: (runId: string) => readonly Record<string, unknown>[] | null
}): number | null {
  for (const r of collapseByRunId(i.runs).reverse()) {
    if (!(i.nowMs - Date.parse(r.startedAt) < ELIGIBILITY_WINDOW_MS)) return null
    if (!finishedPicking(r, i.emptyBodyStop)) continue
    const rows = i.readRows(r.runId)
    const list = rows === null ? null : previousListOf(rows, i.menuId)
    if (list !== null) return Date.parse(list.listedAt)
  }
  return null
}
