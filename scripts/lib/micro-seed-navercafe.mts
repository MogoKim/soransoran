/**
 * 네이버 카페 수집 — 순수 함수 · 정책 상수 (PR-S2-b-2)
 *
 * 정본: docs/operations/2026-09-03-raw-supply-chain-design.md §4-A · §5 · §5-A~D
 *       docs/constitution/MICRO_SEED_LANE_CONSTITUTION.md §6-9-F (공급 cron 개방)
 *
 * 🔴 **이 파일은 네트워크를 타지 않는다.** Playwright 도 fetch 도 없다.
 *    문자열을 받아 문자열·객체를 돌려줄 뿐이라 fixture 가 네트워크 없이 전부 검증한다.
 *    브라우저를 여는 것은 collector 하나뿐이다.
 *
 * 🔴 **82cook 과 결정적으로 다른 두 가지**
 *
 *      82cook      fetch() HTTP · 정직한 봇 UA · DELAY_MS 2000 **고정**
 *      네이버      🔴 실제 로그인 세션 · **사람 속도** · randomDelay(base, 0.8, 1.5)
 *
 *    82cook 은 우리가 봇임을 밝히고 읽는다. 그게 맞다.
 *    네이버는 **로그인한 사람으로** 읽는다 — 그러면 pacing 도 사람이어야 한다.
 *
 *    🔴 이것은 **자연화이지 우회가 아니다.**
 *       UA 위장 · IP 로테이션 · 캡차 우회 · robots 무시는 하지 않는다.
 *       하는 것은 "사람이 실제로 읽는 속도" 뿐이다.
 *
 * 🔴 **막히면 계정이다.** 되돌릴 수 없다 — 그래서 하루 요청 상한(`collect-sources`)과 사람 속도를 지킨다.
 * 🔴 카페 · 게시판 · 하루 요청 수는 `src/lib/collect-sources.ts` 한 곳에 있다. 여기 다시 적지 않는다.
 */
import {
  isTooOpen, judgeSessionLocation, NAVER_SESSION_FILE, SESSION_FILE_MODE,
  type SessionLocationCode, type SessionShape,
} from '../../src/lib/naver-session-canon'
import { createHash } from 'node:crypto'
import { assessCandidate, type QualityAssessment } from './micro-seed-quality.mjs'
import { NAVERCAFE_PREFIX, isNaverCafeSource } from './micro-seed-supply.mjs'
import type { CollectSourceRow } from '../../src/lib/collect-sources'

// ─────────────────────────────────────────────────────────
// sourceSite · URL · articleId
// ─────────────────────────────────────────────────────────

/** `remonterrace` → `navercafe:remonterrace` (PR-S2-b-1 계약) */
export function sourceSiteOf(cafeId: string): string {
  return `${NAVERCAFE_PREFIX}${cafeId}`
}

export const ARTICLE_URL = (cafeId: string, articleId: string) =>
  `https://cafe.naver.com/${cafeId}/${articleId}`

/**
 * 카페 글 URL 에서 articleId 를 뽑는다.
 *
 * 🔴 네이버는 URL 형태가 여러 가지다. 하나만 처리하면 나머지에서 조용히 null 이 되고,
 *    그러면 그 글이 수집에서 사라진다.
 *
 *      https://cafe.naver.com/remonterrace/34783204
 *      https://cafe.naver.com/f-e/cafes/10298136/articles/34783204
 *      /ArticleRead.nhn?clubid=10298136&articleid=34783204
 *      ?articleid=34783204&page=2
 */
export function parseArticleId(url: string): string | null {
  const patterns = [
    /\/articles\/(\d+)/,          // f-e 신형
    /[?&]articleid=(\d+)/i,       // 구형 쿼리
    /cafe\.naver\.com\/[^/?#]+\/(\d+)(?:[/?#]|$)/, // 표준 단축형
  ]
  for (const re of patterns) {
    const m = re.exec(url)
    if (m?.[1]) return m[1]
  }
  return null
}

/** 🔴 82cook 과 같은 함수식을 쓴다. sourceSite 에 cafeId 가 들어 있어 카페 간 충돌이 없다 */
export function computeDedupKey(sourceSite: string, sourceArticleId: string): string {
  const digest = createHash('sha256').update(`${sourceSite}::${sourceArticleId}`, 'utf8').digest('hex')
  return `sha256:${digest}`
}

// ─────────────────────────────────────────────────────────
// pacing — 🔴 사람 속도
// ─────────────────────────────────────────────────────────

/**
 * 우나어 `agents/cafe/crawler.ts` 의 산식을 그대로 쓴다.
 *
 * 🔴 82cook 의 `DELAY_MS = 2000` **고정**과 의도적으로 다르다.
 *    고정 간격은 "우리는 봇입니다" 를 정직하게 밝히는 것이고 82cook 에는 그게 맞다.
 *    네이버는 로그인한 사람으로 읽으므로 사람의 불규칙함이 있어야 한다.
 *
 * 🔴 `rand` 를 주입받는다 — fixture 가 난수 없이 경계를 검증할 수 있어야 한다.
 */
export function randomDelay(baseMs: number, minFactor = 0.8, maxFactor = 1.5, rand: () => number = Math.random): number {
  return Math.floor(baseMs * (minFactor + rand() * (maxFactor - minFactor)))
}

/** 목록 페이지 간 · 상세 글 간 기준 간격 (ms). 🔴 82cook(2000 고정)보다 느리다 */
export const DELAY_LIST_MS = 4000
export const DELAY_ARTICLE_MS = 3000

// ─────────────────────────────────────────────────────────
// 세션 · 락 판정 (🔴 순수 함수)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **소란소란 전용 세션만 쓴다.**
 *    우나어 `agents/cafe/storage-state.json` 을 재사용하지 않는다 —
 *    한쪽이 막히면 둘 다 멈추고, 우나어 운영 계정을 이 실험에 노출시키는 셈이다.
 *
 * 🔴 경로는 `.env.local` 의 `SORAN_NAVERCAFE_SESSION_PATH` 로 주입한다.
 *    코드에 계정도 비밀번호도 두지 않는다. 이 파일은 **경로 문자열만** 다룬다.
 */
export const SESSION_PATH_ENV = 'SORAN_NAVERCAFE_SESSION_PATH'
/** 🔴 정본 경로·검증은 `src/lib/naver-session-canon.ts` 하나가 정한다. 여기서 다시 적지 않는다 */
export { NAVER_SESSION_FILE, NAVER_SESSION_DIR, judgeStorageStateShape } from '../../src/lib/naver-session-canon'
export const KILL_SWITCH_ENV = 'SORAN_NAVERCAFE_COLLECT_ENABLED'

/** 🔴 우나어 세션 경로로 판정되는 형태. 재사용을 코드가 막는다 */
const UNAO_SESSION_HINT = /unao|agents\/cafe\/storage-state\.json/i

export type SessionInput = {
  /** env 로 받은 경로. 없으면 null */
  sessionPath: string | null
  /** 그 경로에 파일이 있는가 — 부르는 쪽이 실측해 넘긴다 */
  exists: boolean
  /** SESSION_HALTED 플래그가 있는가 */
  halted: boolean
  /**
   * 🔴 **일반 파일인가.** 디렉터리·symlink 깨짐을 파일 존재로 세지 않는다.
   *    넘기지 않으면 검사하지 않는다(옛 호출부 호환).
   */
  isFile?: boolean
  /** 🔴 파일 권한(8진수). 남이 읽을 수 있으면 세션이 아니다 */
  mode?: number | null
  /** 🔴 storageState 모양. provider 를 열기 **전에** 본다 */
  shape?: SessionShape | null
  /**
   * 🔴 **운영 회차인가.** 운영에서는 상대 경로·worktree 내부 경로를 막는다 —
   *    그 두 가지가 Wave B 다회 수집을 8회 연속 죽인 원인이다.
   *    기본값 `true` — 모르면 엄격한 쪽이다.
   */
  strict?: boolean
}

export type SessionBlockCode =
  | 'NO_SESSION_PATH'
  | 'SESSION_FILE_MISSING'
  | 'UNAO_SESSION_REUSE'
  | 'SESSION_HALTED'
  | SessionLocationCode
  | 'SESSION_NOT_REGULAR_FILE'
  | 'SESSION_BAD_PERMISSIONS'
  | 'SESSION_MALFORMED'
export type SessionVerdict = { ok: true } | { ok: false; code: SessionBlockCode; detail: string }

/**
 * 브라우저를 열어도 되는가.
 *
 * 🔴 순서가 규칙이다. **우나어 세션 재사용을 파일 존재보다 먼저** 본다 —
 *    그 파일은 실제로 존재하므로, 존재 검사를 먼저 하면 통과해 버린다.
 */
export function judgeSession(input: SessionInput): SessionVerdict {
  if (input.halted) {
    return { ok: false, code: 'SESSION_HALTED', detail: '🔴 SESSION_HALTED — 세션을 다시 발급한 뒤 플래그를 지운다' }
  }
  if (input.sessionPath === null || input.sessionPath.trim() === '') {
    return { ok: false, code: 'NO_SESSION_PATH', detail: `${SESSION_PATH_ENV} 가 없다 — 소란소란 전용 세션 경로를 넣는다` }
  }
  if (UNAO_SESSION_HINT.test(input.sessionPath)) {
    return {
      ok: false,
      code: 'UNAO_SESSION_REUSE',
      detail: '🔴 우나어 세션을 재사용하지 않는다 — 한쪽이 막히면 둘 다 멈춘다. 소란소란 전용 계정으로 따로 발급한다',
    }
  }
  /**
   * 🔴 **경로 계약을 파일 존재보다 먼저 본다** (2026-09-10).
   *
   *    옛 판은 존재만 봤다. 상대 경로는 실행 디렉터리에 따라 다른 파일을 가리키므로,
   *    개발 트리에서는 "있다" 가 되고 runtime 에서는 "없다" 가 된다 —
   *    같은 설정이 두 곳에서 다른 뜻이 되는 것이 사고의 씨앗이었다.
   */
  const loc = judgeSessionLocation(input.sessionPath, input.strict ?? true)
  if (!loc.ok) return { ok: false, code: loc.code, detail: loc.reason }

  if (!input.exists) {
    return { ok: false, code: 'SESSION_FILE_MISSING', detail: `세션 파일이 없다: ${input.sessionPath}` }
  }
  // 🔴 디렉터리나 끊긴 symlink 를 "있다" 로 세지 않는다
  if (input.isFile === false) {
    return {
      ok: false,
      code: 'SESSION_NOT_REGULAR_FILE',
      detail: `세션 경로가 일반 파일이 아니다: ${input.sessionPath}`,
    }
  }
  // 🔴 남이 읽을 수 있으면 세션이 아니다. 값은 찍지 않고 권한만 말한다
  if (typeof input.mode === 'number' && isTooOpen(input.mode)) {
    return {
      ok: false,
      code: 'SESSION_BAD_PERMISSIONS',
      detail: `세션 파일 권한이 느슨하다 (${(input.mode & 0o777).toString(8)}) — ${SESSION_FILE_MODE.toString(8)} 이어야 한다`,
    }
  }
  /**
   * 🔴 **모양이 아니면 열지 않는다.** 깨진 세션으로 브라우저를 열면
   *    로그인 화면을 긁어 오고, 그 회차가 "성공" 으로 기록된다.
   */
  if (input.shape === 'malformed' || input.shape === 'unreadable') {
    return {
      ok: false,
      code: 'SESSION_MALFORMED',
      detail: input.shape === 'unreadable'
        ? '세션 파일을 읽지 못했다 — 값은 찍지 않는다'
        : '세션 파일이 storageState 모양이 아니다 — 값은 찍지 않는다(사람이 headed 로 재발급한다)',
    }
  }
  return { ok: true }
}

/**
 * 락파일 판정.
 *
 * 🔴 우나어 실측 근거(2026-07-27): *"main crawl 이 45분을 넘기며 같은 회차가 재시도됐다."*
 *    **락 TTL 은 실행 timeout 보다 길어야 한다** — 짧으면 아직 도는 작업을 죽은 것으로 본다.
 */
export const LOCK_PATH = '/tmp/soransoran-navercafe.lock'
export const RUN_TIMEOUT_MS = 15 * 60 * 1000

export type CollectorTerminationSignal = 'SIGINT' | 'SIGTERM'

/**
 * 외부 supervisor가 collector를 끝내도 소유 중인 전역 수집 lock을 먼저 놓는다.
 * 종료 기록 실패가 lock 해제를 건너뛰지 않도록 두 동작을 finally로 묶는다.
 */
export function runCollectorTerminationCleanup(i: {
  signal: CollectorTerminationSignal
  finish: () => void
  release: () => void
  exit: (code: number) => void
}): void {
  try { i.finish() } finally {
    try { i.release() } finally { i.exit(i.signal === 'SIGTERM' ? 143 : 130) }
  }
}
export const LOCK_MAX_AGE_MS = 30 * 60 * 1000

export type LockVerdict = { ok: true; reason: 'FREE' | 'STALE' } | { ok: false; heldForMs: number; detail: string }

export function judgeLock(lockMtimeMs: number | null, nowMs: number): LockVerdict {
  if (lockMtimeMs === null) return { ok: true, reason: 'FREE' }
  const held = nowMs - lockMtimeMs
  if (held > LOCK_MAX_AGE_MS) return { ok: true, reason: 'STALE' }
  return {
    ok: false,
    heldForMs: held,
    detail: `다른 실행이 ${Math.round(held / 60_000)}분째 돌고 있다 (락 TTL ${LOCK_MAX_AGE_MS / 60_000}분)`,
  }
}

// ─────────────────────────────────────────────────────────
// 산출물 — 🔴 82cook 과 같은 스키마
// ─────────────────────────────────────────────────────────

/** 🔴 importer 가 두 소스를 같은 코드로 읽어야 하므로 필드가 같아야 한다 */
export type NaverListItem = {
  sourceArticleId: string
  sourceUrl: string
  originalTitle: string
  sourceCommentCount: number
  // ── 🔴 PR-S2-b-4 조사용 메타 — 없으면 넣지 않는다(추측하지 않는다) ──
  /** 게시판명. 목록에서 못 읽으면 생략 → 기본 '전체글보기' */
  sourceBoardName?: string | null
  /** 🔴 화면에 보이는 작성 시각 **문자열 그대로**. 해석은 parsePostedLabel 이 따로 한다 */
  sourcePostedLabel?: string | null
  sourceViewCount?: number | null
  /** 목록 몇 페이지에서 봤나 (1-base) */
  sourcePage?: number | null
  /** 그 페이지 안에서 몇 번째였나 (1-base) */
  sourceRankOnPage?: number | null
  /** 🔴 댓글 수를 실제로 읽었나. 생략하면 "읽었다" 로 본다(기존 호출부 호환) */
  sourceCommentCountRead?: boolean
  // ── PR-S2-b-7 ──
  /** 공지·필독·추천 라벨 텍스트 */
  sourceRowLabel?: string | null
  /** 🔴 고정 슬롯인가 — 자동 상세 fetch 에서 뺀다 */
  sourcePinned?: boolean
  /** 어느 게시판을 긁었나 (menuId). 🔴 sourceSite 계약은 건드리지 않는다 */
  sourceMenuId?: string | null
  /** 어느 원천 줄을 긁었나 — `<cafeId>:<menuId>` */
  sourceBoardKey?: string | null
  /** 🔴 날짜만 보이는 글이 앞 바퀴 뒤에 쓴 글이면 앞 목록을 읽은 시각(`postedAfterOf`) — 게시 시각의 하한이다 */
  sourcePostedAfter?: string | null
}

export type CollectedCandidate = {
  sourceSite: string
  sourceUrl: string
  sourceArticleId: string
  sourceBoardName: string
  sourceCommentCount: number
  originalTitle: string
  rawBody: string
  sourceCapturedAt: string
  dedupKey: string
  qualityFlags: QualityAssessment['flags']
  qualitySignals: QualityAssessment['signals'] & { stage: QualityAssessment['stage'] }
  // ── 🔴 PR-S2-b-4 — page depth · time lag · quota 조사용 ──
  //    importer 는 이 키들을 읽지 않는다. DB 컬럼도 만들지 않는다.
  /** 목록에서 이 글을 **본** 시각. 상세를 여는 시각(sourceCapturedAt)보다 앞선다 */
  sourceListedAt: string
  /** 화면 문자열 원형 (예: "15:32" · "2026.09.01.") — 🔴 해석 실패해도 여기는 남는다 */
  sourcePostedLabel: string | null
  /** 위 라벨을 ISO 로 해석한 값. 🔴 확실할 때만 채운다. 모르면 null — 🔴 날짜만 보이는 라벨이면 null 이다 */
  sourcePostedAt: string | null
  /**
   * 🔴 **날짜만 보이는 라벨의 KST 날짜**(`YYYY-MM-DD`) — 시각은 모른다 (2026-10-13 Batch D1 · canon §2.1).
   *    옛 판은 그날 00:00 을 `sourcePostedAt` 으로 지어냈다(72h 수집분 약 29% 가 정확히 자정). 이제 날짜만 남긴다.
   *    `sourcePostedAt` 과 함께 채워지지 않는다.
   */
  sourcePostedDay: string | null
  /**
   * 🔴 **게시 시각의 하한** — 날짜만 아는 글이 앞 바퀴 목록보다 큰 번호면 그 목록을 읽은 시각(`postedAfterOf`).
   *    시각을 지어내지 않는다: `sourcePostedAt` 은 그대로 null 이고, 이 칸은 관측의 경계일 뿐이다.
   */
  sourcePostedAfter: string | null
  sourcePage: number | null
  sourceRankOnPage: number | null
  sourceViewCount: number | null
  /**
   * 🔴 댓글 수를 **실제로 읽었는가**.
   *
   *    `sourceCommentCount` 는 `number` 여야 한다 — assessCandidate 와 importer 계약이 그렇다.
   *    그래서 못 읽으면 0 으로 떨어지는데, 그러면 "진짜 댓글 0개" 와 구분이 사라진다.
   *    lowEngagement 통계를 낼 때 **이 플래그가 false 인 행은 빼야 한다.**
   */
  sourceCommentCountRead: boolean
  /**
   * 🔴 어느 실행에서 나온 행인가 (PR-S2-b-6).
   *
   *    산출 JSONL 이 append 라 여러 실행이 한 파일에 섞인다. 실행 단위를 구분하지 못하면
   *    "22건 중 100% null" 같은 비율이 통째로 거짓이 된다 — 실제로 한 번 잘못 읽었다.
   */
  sourceRunId: string
  // ── PR-S2-b-7 — 목록 스카우팅 메타 ──
  sourceRowLabel: string | null
  /** 🔴 공지·필독·추천. 자동 상세 fetch 대상이 아니다 */
  sourcePinned: boolean
  sourceMenuId: string | null
  /** 어느 원천 줄을 긁었나 — `<cafeId>:<menuId>` */
  sourceBoardKey: string | null
  /** 🔴 자동 상세 fetch 후보에서 **왜** 빠졌는가 — 지금은 고정 슬롯(공지·필독·추천) 하나다 */
  sourceExcludeReason: ExcludeReason | null
}

/** `pinned` — 공지 · 필독 · 추천 고정 슬롯. 자동 경로에서만 뺀다 */
export type ExcludeReason = 'pinned'

// ─────────────────────────────────────────────────────────
// 목록 메타 정규화 (🔴 순수 함수 · PR-S2-b-4)
// ─────────────────────────────────────────────────────────

/** KST 는 DST 가 없다 — 고정 오프셋으로 계산해도 안전하다 */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * 숫자 정규화. `"1,234"` · `"조회 34"` · `"1.2만"` 을 받는다.
 *
 * 🔴 **모르면 0 이 아니라 `null` 이다.** 조사 목적상 "댓글 0개" 와 "댓글 수를 못 읽었다" 는
 *    완전히 다른 사실이다. 0 으로 뭉개면 lowEngagement 통계가 거짓말을 한다.
 */
export function normalizeCount(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null
  if (typeof raw !== 'string') return null
  const t = raw.replace(/,/g, '').trim()
  if (t === '') return null
  const unit = t.match(/(\d+(?:\.\d+)?)\s*(만|천)/)
  if (unit) {
    const mult = unit[2] === '만' ? 10_000 : 1_000
    return Math.floor(Number(unit[1]) * mult)
  }
  const m = t.match(/\d+/)
  return m ? Number(m[0]) : null
}

/**
 * 네이버 목록의 작성 시각 라벨을 ISO 로 해석한다.
 *
 * 🔴 **확실할 때만 값을 낸다. 애매하면 `null` 이다.**
 *    time lag 를 재려고 만든 필드인데 추측값이 섞이면 그 측정이 통째로 못 쓰게 된다.
 *    해석에 실패해도 원문 라벨(`sourcePostedLabel`)은 남으므로 잃는 것이 없다.
 *
 * 다루는 형태 (네이버 카페 목록 실측 기준)
 * ```
 *   15:32          오늘 그 시각 (KST)
 *   3시간 전 · 5분 전 · 방금 전
 *   2026.09.01. · 2026-09-01 · 09.01.   → 🔴 null — 날짜만 안다(`postedDayOfLabel`)
 * ```
 *
 * 🔴 (2026-10-13 Batch D1 · canon §2.1) 날짜만 보이는 라벨을 그날 00:00 으로 바꾸지 않는다. 옛 판은 바꿨고,
 *    원문 나이가 최대 24시간 늙게 잡혀 신선한 원천이 일찍 만료됐다. 날짜는 `postedDayOfLabel` 이 따로 낸다.
 */
export function parsePostedLabel(label: string | null | undefined, now: Date): string | null {
  if (typeof label !== 'string') return null
  const t = label.trim()
  if (t === '') return null

  const iso = (y: number, mo: number, d: number, h: number, mi: number): string =>
    new Date(Date.UTC(y, mo - 1, d, h, mi) - KST_OFFSET_MS).toISOString()

  // 상대 시각
  if (/방금/.test(t)) return now.toISOString()
  const rel = t.match(/^(\d+)\s*(분|시간|일)\s*전$/)
  if (rel) {
    const n = Number(rel[1])
    const ms = rel[2] === '분' ? 60_000 : rel[2] === '시간' ? 3_600_000 : 86_400_000
    return new Date(now.getTime() - n * ms).toISOString()
  }

  // 🔴 절대 날짜(연도 有 · 無)는 시각이 없다 — 여기서 값을 내지 않는다(`postedDayOfLabel`)
  if (postedDayOfLabel(t, now) !== null) return null

  // 오늘 HH:mm — 🔴 '오늘' 은 KST 기준이다
  const hm = t.match(/^(\d{1,2}):(\d{2})$/)
  if (hm) {
    const h = Number(hm[1]), mi = Number(hm[2])
    if (h > 23 || mi > 59) return null
    const kstNow = new Date(now.getTime() + KST_OFFSET_MS)
    return iso(kstNow.getUTCFullYear(), kstNow.getUTCMonth() + 1, kstNow.getUTCDate(), h, mi)
  }

  return null
}

/**
 * 🔴 **날짜만 보이는 라벨 → KST 날짜(`YYYY-MM-DD`)** (2026-10-13 Batch D1). 시각을 지어내지 않는다.
 * ```
 *   2026.09.01. · 2026-09-01   그 날짜
 *   09.01.                     올해 그 날짜 — 🔴 그날이 `now`(KST) 보다 뒤면 작년으로 본다(연말연시)
 *   15:32 · 3시간 전 · 그 밖    null (시각을 아는 라벨은 `parsePostedLabel` 몫이다)
 * ```
 *    달력에 없는 날(2026.02.30.)은 null 이다.
 */
export function postedDayOfLabel(label: string | null | undefined, now: Date): string | null {
  if (typeof label !== 'string') return null
  const t = label.trim()
  const day = (y: number, mo: number, d: number): string | null => {
    const ms = Date.UTC(y, mo - 1, d)
    const s = new Date(ms).toISOString().slice(0, 10)
    return s === `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? s : null
  }
  const ymd = t.match(/^(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?$/)
  if (ymd) return day(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]))
  const md = t.match(/^(\d{1,2})[.\-/]\s*(\d{1,2})\.?$/)
  if (md) {
    const today = new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10)
    const y = Number(today.slice(0, 4))
    const cand = day(y, Number(md[1]), Number(md[2]))
    if (cand === null) return null
    return cand > today ? day(y - 1, Number(md[1]), Number(md[2])) : cand
  }
  return null
}

/** 🔴 목록도 상세도 이 함수 하나를 지난다 — 정규화가 두 곳이면 필드가 갈라진다 */
export function buildCollected(
  cafeId: string,
  item: NaverListItem,
  rawBody: string,
  capturedAtIso: string,
  /** 🔴 목록에서 이 글을 본 시각. 생략하면 capturedAt 과 같다고 본다 */
  listedAtIso: string = capturedAtIso,
): CollectedCandidate {
  const sourceSite = sourceSiteOf(cafeId)
  const a = assessCandidate({
    originalTitle: item.originalTitle,
    rawBody,
    sourceCommentCount: item.sourceCommentCount,
  })
  const listedAt = new Date(listedAtIso)
  return {
    sourceSite,
    sourceUrl: item.sourceUrl,
    sourceArticleId: item.sourceArticleId,
    // 🔴 기본값을 조용히 씌우지 않는다 (PR-S2-b-8 실측 정정).
    //    개별 게시판 페이지에는 `a.board_name` 셀이 없어 빈 값이 오는데,
    //    앞 코드가 '전체글보기' 로 채워 **쫑알쫑알 225건이 전부 전체글보기로 기록됐다.**
    //    부르는 쪽이 board label 을 넘기면 그것을 쓴다.
    sourceBoardName: item.sourceBoardName?.trim() || '전체글보기',
    sourceCommentCount: item.sourceCommentCount,
    originalTitle: item.originalTitle,
    rawBody,
    sourceCapturedAt: capturedAtIso,
    dedupKey: computeDedupKey(sourceSite, item.sourceArticleId),
    qualityFlags: a.flags,
    qualitySignals: { ...a.signals, stage: a.stage },
    // ── PR-S2-b-4 조사용 메타 ──
    sourceListedAt: listedAtIso,
    sourcePostedLabel: item.sourcePostedLabel?.trim() || null,
    // 🔴 '지금' 이 아니라 **목록을 본 시각** 기준으로 해석한다.
    //    "15:32" 는 목록을 본 날의 15:32 이지 파일을 읽는 날의 15:32 가 아니다.
    sourcePostedAt: parsePostedLabel(item.sourcePostedLabel, Number.isNaN(listedAt.getTime()) ? new Date(capturedAtIso) : listedAt),
    // 🔴 날짜만 보이는 라벨 — 같은 기준 시각으로 날짜만 남긴다(시각을 지어내지 않는다)
    sourcePostedDay: postedDayOfLabel(item.sourcePostedLabel, Number.isNaN(listedAt.getTime()) ? new Date(capturedAtIso) : listedAt),
    sourcePostedAfter: item.sourcePostedAfter ?? null,
    sourcePage: item.sourcePage ?? null,
    sourceRankOnPage: item.sourceRankOnPage ?? null,
    sourceViewCount: item.sourceViewCount ?? null,
    sourceCommentCountRead: item.sourceCommentCountRead ?? true,
    sourceRunId: runIdOf(listedAtIso),
    sourceRowLabel: item.sourceRowLabel?.trim() || null,
    sourcePinned: item.sourcePinned ?? false,
    sourceMenuId: item.sourceMenuId ?? null,
    sourceBoardKey: item.sourceBoardKey ?? null,
    sourceExcludeReason: judgeExcludeReason({ pinned: item.sourcePinned ?? false }),
  }
}

/** 자동 상세 fetch 후보에서 빼는 **단일 판정** — 고정 슬롯만 뺀다. 글의 주제로는 빼지 않는다 */
export function judgeExcludeReason(input: { pinned: boolean }): ExcludeReason | null {
  return input.pinned ? 'pinned' : null
}

/** 🔴 산출물이 계약을 지키는지 — collector 가 파일에 쓰기 직전에 부른다 */
export function assertNaverCandidate(row: CollectedCandidate): void {
  if (!isNaverCafeSource(row.sourceSite)) {
    throw new Error(`sourceSite 가 navercafe 형태가 아니다: ${JSON.stringify(row.sourceSite)}`)
  }
  if (!/^\d+$/.test(row.sourceArticleId)) {
    throw new Error(`sourceArticleId 가 숫자가 아니다: ${JSON.stringify(row.sourceArticleId)}`)
  }
  const expect = computeDedupKey(row.sourceSite, row.sourceArticleId)
  if (row.dedupKey !== expect) throw new Error('dedupKey 가 재계산과 다르다')
  if (!row.sourceUrl.startsWith('https://cafe.naver.com/')) {
    throw new Error(`sourceUrl 이 카페 주소가 아니다: ${JSON.stringify(row.sourceUrl)}`)
  }
  // ── PR-S2-b-4 메타 계약 ──
  // 🔴 "값이 있어야 한다" 가 아니라 "추측값이 없어야 한다" 를 본다.
  //    못 읽은 것은 null 이어야 하고, 채워졌다면 해석 가능한 형태여야 한다.
  if (row.sourcePostedAt !== null && Number.isNaN(Date.parse(row.sourcePostedAt))) {
    throw new Error(`sourcePostedAt 이 ISO 가 아니다: ${JSON.stringify(row.sourcePostedAt)}`)
  }
  if (row.sourcePostedAt !== null && row.sourcePostedLabel === null) {
    throw new Error('sourcePostedAt 이 있는데 원문 라벨이 없다 — 근거 없는 시각이다')
  }
  // 🔴 날짜만 아는 라벨은 시각 칸을 채우지 않는다 — 둘이 함께 오면 어느 한쪽이 지어낸 값이다
  if (row.sourcePostedDay !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.sourcePostedDay)) throw new Error(`sourcePostedDay 형식이 아니다: ${JSON.stringify(row.sourcePostedDay)}`)
    if (row.sourcePostedAt !== null) throw new Error('sourcePostedDay 와 sourcePostedAt 이 함께 있다 — 날짜만 아는 시각을 지어냈다')
    if (row.sourcePostedLabel === null) throw new Error('sourcePostedDay 가 있는데 원문 라벨이 없다 — 근거 없는 날짜다')
  }
  // 🔴 하한은 날짜만 아는 글에만 — 시각을 아는 글에 붙으면 두 근거가 다툰다
  if (row.sourcePostedAfter !== null) {
    if (Number.isNaN(Date.parse(row.sourcePostedAfter))) throw new Error(`sourcePostedAfter 가 ISO 가 아니다: ${JSON.stringify(row.sourcePostedAfter)}`)
    if (row.sourcePostedDay === null) throw new Error('sourcePostedAfter 는 날짜만 아는 글에만 붙는다')
  }
  for (const [k, v] of [['sourcePage', row.sourcePage], ['sourceRankOnPage', row.sourceRankOnPage], ['sourceViewCount', row.sourceViewCount]] as const) {
    if (v !== null && (!Number.isFinite(v) || v < 0)) throw new Error(`${k} 가 음수이거나 숫자가 아니다: ${JSON.stringify(v)}`)
  }
  if (Number.isNaN(Date.parse(row.sourceListedAt))) {
    throw new Error(`sourceListedAt 이 ISO 가 아니다: ${JSON.stringify(row.sourceListedAt)}`)
  }
  if (!/^\d{8}-\d{6}$/.test(row.sourceRunId)) {
    throw new Error(`sourceRunId 형식이 아니다: ${JSON.stringify(row.sourceRunId)}`)
  }
}

// ─────────────────────────────────────────────────────────
// 세션 발급 · 브라우저 기동 (🔴 순수 함수 — PR-S2-b-3)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **권장 저장 경로.** repo 상대경로이고 `.gitignore` 가 막는다.
 *    경로에 `unao` 가 없어야 judgeSession 을 통과한다(설계상 그렇게 고른 이름이다).
 */
/**
 * 🔴 **정본 하나를 가리킨다** (2026-09-10 정정).
 *
 *    옛 기본값은 상대 경로(`.naver-session/...`)였다. launchd 의 WorkingDirectory 는
 *    runtime worktree 인데 파일은 개발 트리에만 있어, 다회 수집이 8회 연속 죽었다.
 *    운영과 setup 이 **같은 상수**를 보게 한다 — 두 곳에 적으면 언젠가 갈린다.
 */
export const DEFAULT_SESSION_PATH = NAVER_SESSION_FILE

/** 🔴 우나어 세션 경로인가. judgeSession 과 **같은 규칙**을 쓴다 */
export function isUnaoSessionPath(path: string): boolean {
  return UNAO_SESSION_HINT.test(path)
}

/**
 * Playwright 모듈 후보 — 🔴 앞에서부터 시도한다.
 *
 *    이 저장소에는 `playwright-core` 가 이미 devDependency 로 있다(package.json).
 *    `playwright` 만 찾던 코드는 설치돼 있는 것을 두고 "없다" 고 말했다 — PR-S2-b-3 에서 고쳤다.
 */
export const PLAYWRIGHT_SPECS = ['playwright', 'playwright-core'] as const

/**
 * 🔴 **기본은 설치된 Google Chrome 을 쓴다(`channel: 'chrome'`).**
 *
 *    근거(실측 2026-09-03): `playwright-core@1.62.1` 이 기대하는 번들 chromium 은 rev 1234 인데
 *    로컬 캐시에는 1208 · 1217 만 있다. 번들 브라우저를 받으려면 별도 다운로드가 필요하다.
 *    반면 `/Applications/Google Chrome.app` 은 이미 있다 — **다운로드 0바이트로 뜬다.**
 *
 *    `SORAN_BROWSER_CHANNEL=chromium` 을 주면 번들 브라우저를 쓴다(설치돼 있을 때).
 */
export const BROWSER_CHANNEL_ENV = 'SORAN_BROWSER_CHANNEL'
export const DEFAULT_BROWSER_CHANNEL = 'chrome'

export type LaunchOptions = { headless: boolean; channel?: string }

export function browserLaunchOptions(input: { channel?: string | null; headless: boolean }): LaunchOptions {
  const ch = (input.channel ?? '').trim() || DEFAULT_BROWSER_CHANNEL
  // 'chromium' 은 채널이 아니라 번들 브라우저를 뜻한다 — channel 을 넘기지 않는다
  return ch === 'chromium' ? { headless: input.headless } : { headless: input.headless, channel: ch }
}

// ─────────────────────────────────────────────────────────
// .gitignore 보호 판정 (🔴 순수 함수)
// ─────────────────────────────────────────────────────────

/**
 * 세션 파일 경로가 `.gitignore` 로 막혀 있는가.
 *
 * 🔴 **저장 전에 본다.** 저장하고 나서 확인하면 이미 워킹트리에 쿠키가 놓인 뒤다.
 *    full gitignore 문법을 구현하지 않는다 — 디렉터리 규칙과 단순 glob 만 본다.
 *    모르면 "막혀 있다" 가 아니라 **"모른다(false)"** 로 답한다(보수적).
 */
export function isSessionPathIgnored(relPath: string, gitignoreText: string): boolean {
  const path = relPath.replace(/^\.\//, '')
  const base = path.split('/').pop() ?? path
  const rules = gitignoreText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#') && !l.startsWith('!'))

  for (const raw of rules) {
    const rule = raw.replace(/^\//, '')
    if (rule.endsWith('/')) {
      const dir = rule.slice(0, -1)
      if (path === dir || path.startsWith(`${dir}/`)) return true
      continue
    }
    const re = new RegExp(`^${rule.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
    if (re.test(path) || re.test(base)) return true
  }
  return false
}

// ─────────────────────────────────────────────────────────
// 쿠키 요약 (🔴 값을 절대 다루지 않는다)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **`value` 필드가 이 타입에 없다.**
 *    타입에 없으면 실수로 출력할 수도 없다 — 이것이 이 타입의 존재 이유다.
 */
export type CookieMeta = { name: string; domain?: string; expires?: number }

export type CookieSummary = {
  total: number
  naverDomain: number
  /** 로그인 유지에 필요한 쿠키의 만료일 (🔴 값이 아니라 이름과 날짜만) */
  auth: { name: string; expiresAt: string | null }[]
  hasAuth: boolean
}

/** 로그인 유지 쿠키 — 이것들이 없으면 세션이 안 잡힌 것이다 */
export const AUTH_COOKIE_NAMES = ['NID_AUT', 'NID_SES'] as const

export function summarizeCookies(cookies: CookieMeta[]): CookieSummary {
  const naverDomain = cookies.filter((c) => (c.domain ?? '').includes('naver.com')).length
  const auth = cookies
    .filter((c) => (AUTH_COOKIE_NAMES as readonly string[]).includes(c.name))
    .map((c) => ({
      name: c.name,
      // -1 · 0 · undefined 는 세션 쿠키(브라우저 닫으면 사라짐)를 뜻한다
      expiresAt: c.expires !== undefined && c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null,
    }))
  return {
    total: cookies.length,
    naverDomain,
    auth,
    hasAuth: AUTH_COOKIE_NAMES.every((n) => auth.some((a) => a.name === n)),
  }
}

// ─────────────────────────────────────────────────────────
// 목록 수집 진단 (🔴 순수 함수 · PR-S2-b-5)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **왜 이 구조가 필요한가 (2026-09-03 실측 사고)**
 *
 *    readList 가 프레임마다 `catch {}` 로 예외를 통째로 삼켰다. 그 결과
 *    "이 프레임에는 목록이 없다" 와 "콜백이 터졌다" 가 **같은 0건**으로 보였고,
 *    22건 → 0건 회귀의 원인을 코드만 보고는 짚을 수 없었다.
 *
 *    실패를 삼키는 코드는 두 번째 실행에서도 같은 자리에서 막힌다.
 *    그래서 프레임마다 **무슨 일이 있었는지**를 남긴다.
 */
export type FrameProbe = {
  /** 🔴 쿼리·해시를 떼고 남긴다 — URL 에 세션 토큰이 실릴 수 있다 */
  frame: string
  /** 링크 셀렉터가 잡은 DOM 노드 수 */
  linkHits: number
  /** 그중 href·title 을 꺼낸 행 수 */
  rows: number
  /** articleId 파싱까지 통과한 최종 항목 수 */
  items: number
  /** 🔴 콜백 예외 메시지. HTML 전문이 아니라 message 만 */
  error: string | null
}

/** 🔴 URL 에서 쿼리·해시를 떼어낸다. 로그에 세션 토큰을 남기지 않는다 */
export function safeFrameLabel(url: string): string {
  const cut = url.split(/[?#]/)[0]
  return cut.length > 120 ? `${cut.slice(0, 117)}…` : cut
}

export type EmptyListCode = 'OK' | 'NO_FRAME' | 'CALLBACK_ERROR' | 'SELECTOR_ZERO' | 'PARSE_ZERO'

/**
 * 목록이 왜 비었는지 **구분해서** 답한다.
 *
 * 🔴 "세션 만료이거나 셀렉터가 바뀌었다" 는 진단이 아니다 — 둘 다일 수도, 둘 다 아닐 수도 있다.
 *    셋을 나눠야 다음에 무엇을 고칠지 정해진다.
 *
 * ```
 *   CALLBACK_ERROR   콜백이 터졌다        → 우리 코드 문제. 셀렉터 문법·DOM API 를 본다
 *   SELECTOR_ZERO    링크가 0개다          → 로그인이 안 됐거나 페이지 구조가 바뀌었다
 *   PARSE_ZERO       링크는 있는데 0건이다  → parseArticleId 가 URL 형태를 못 읽는다
 * ```
 */
export function diagnoseEmptyList(probes: readonly FrameProbe[]): { code: EmptyListCode; detail: string } {
  if (probes.some((p) => p.items > 0)) return { code: 'OK', detail: '' }
  if (probes.length === 0) {
    return { code: 'NO_FRAME', detail: '검사한 프레임이 없다 — 페이지가 뜨지 않았거나 iframe 구조가 바뀌었다' }
  }
  const errs = probes.filter((p) => p.error !== null)
  if (errs.length > 0) {
    return {
      code: 'CALLBACK_ERROR',
      detail: `콜백이 ${errs.length}/${probes.length} 프레임에서 터졌다 — 우리 코드 문제다: ${errs[0].error}`,
    }
  }
  if (probes.every((p) => p.linkHits === 0)) {
    return { code: 'SELECTOR_ZERO', detail: '링크 셀렉터가 0개를 잡았다 — 로그인이 안 됐거나 목록 DOM 이 바뀌었다' }
  }
  const hit = probes.reduce((a, p) => a + p.linkHits, 0)
  return {
    code: 'PARSE_ZERO',
    detail: `링크 ${hit}개를 찾았지만 articleId 를 하나도 못 읽었다 — parseArticleId 가 URL 형태를 놓친다`,
  }
}

/** 사람이 읽는 한 줄 요약 (🔴 HTML 을 담지 않는다) */
export function summarizeProbes(probes: readonly FrameProbe[]): string[] {
  return probes.map(
    (p) =>
      `${p.frame} · 링크 ${p.linkHits} · 행 ${p.rows} · 항목 ${p.items}` +
      (p.error === null ? '' : ` · 🔴 예외: ${p.error}`),
  )
}

/**
 * 락 해제 결과.
 *
 * 🔴 **해제 실패가 원래 에러를 가리면 안 된다.** 수집이 왜 실패했는지가 본론이고
 *    락을 못 지운 것은 곁가지다 — 경고만 내고 원래 예외를 그대로 올린다.
 */
export type LockReleaseVerdict = { released: boolean; warning: string | null }

export function judgeLockRelease(existed: boolean, unlinkError: unknown): LockReleaseVerdict {
  if (!existed) return { released: false, warning: null }
  if (unlinkError === undefined || unlinkError === null) return { released: true, warning: null }
  const msg = unlinkError instanceof Error ? unlinkError.message : String(unlinkError)
  return { released: false, warning: `락파일을 지우지 못했다 (${LOCK_PATH}) — ${msg}. TTL ${LOCK_MAX_AGE_MS / 60_000}분 뒤 자동 해제된다` }
}

// ─────────────────────────────────────────────────────────
// 목록 DOM 셀렉터 — 🔴 2026-09-03 실측으로 확정 (PR-S2-b-6)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **추정하지 않고 실측한 값이다.**
 *
 *    PR-S2-b-4 는 `.td_date` · `.td_view` · `.td_name` 을 **추정으로** 넣었고
 *    셋 다 존재하지 않았다 — 그 결과 메타가 22/22 전부 null 이었다.
 *    아래는 remonterrace 목록 1p 의 실제 DOM 을 읽어 확정한 값이다.
 *
 * ```
 *   tr
 *     td > a.board_name                          게시판명
 *     td > div.board-list > div.inner_list
 *            > a.article                         제목·링크
 *            > a.cmt                             댓글 수 — 🔴 0 이면 **엘리먼트가 없다**
 *     td > div.ArticleBoardWriterInfo ...         작성자 (🔴 수집하지 않는다)
 *     td.td_normal.type_date                     작성시각 "HH:mm" 또는 "YYYY.MM.DD"
 *     td.td_normal.type_readCount                조회수 "1,133"
 * ```
 */
/**
 * 🔴 **상세 본문 칸 — 우선순위 순서다** (2026-10-13 · Claude [12] 인계 · 본문 두 벌 결함).
 *    `.article_viewer`(바깥 칸)가 `.se-main-container`(안쪽 칸)를 감싼다. 앞판은 셋을 한 번에 잡아 innerText 를
 *    이어 붙였고, 같은 글이 **두 번** 저장됐다(보조 Mac 실측 네이버 bodyHead 3,124건 중 1,791건 · 300자 상한의
 *    절반을 같은 글이 차지 · 잘린 꼬리가 의미 검수에서 "원문에서 사라짐" 으로 읽힘). 82cook 은 0건.
 *    이제 **가장 안쪽 · 앞 순위 칸 하나**의 글만 쓴다 — 본문이 있는 첫 순위에서 멈춘다.
 */
export const ARTICLE_BODY_SELECTORS = ['.se-main-container', '#postViewArea', '.article_viewer'] as const

/**
 * 잡힌 본문 칸 하나 — `[가장 앞 순위 번호, innerText, 그 칸 안의 사진 수]`(문서 순서). 사진 수를 못 읽은 칸은 셋째 값이 없다.
 */
export type ArticleBodyHit = readonly [number, string, number?]

/** 본문이 비지 않은 가장 앞 순위 — 본문 · 사진 수가 **같은 칸**을 보게 한 곳에서 정한다 */
function articleRankOf(hits: readonly ArticleBodyHit[]): number | null {
  for (let rank = 0; rank < ARTICLE_BODY_SELECTORS.length; rank += 1) {
    if (hits.some(([r, t]) => r === rank && t.trim() !== '')) return rank
  }
  return null
}

/**
 * 🔴 **본문 고르기 — 순수 함수.** 입력은 잡힌 요소마다 `[가장 앞 순위 번호, innerText, 사진 수]`(문서 순서)다.
 *    본문이 비지 않은 **가장 앞 순위** 칸들의 글만 잇는다(같은 순위 칸이 여럿이면 문서 순서로 — 바깥 · 안쪽 칸을 섞지 않는다).
 *    순위 번호가 모양 밖이면 버린다. 아무 칸도 글이 없으면 null.
 */
export function pickArticleBody(hits: readonly ArticleBodyHit[]): string | null {
  const rank = articleRankOf(hits)
  if (rank === null) return null
  return hits.filter(([r]) => r === rank).map(([, t]) => t).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 🔴 **본문 칸의 사진 수 — 본문을 고른 그 칸들에서만 센다** (12-03 지문 밤 · 앞판은 수집기가 0 으로 고정해 넘겼다).
 *    바깥 칸(`.article_viewer`)은 안쪽 칸의 사진을 한 번 더 담으므로 다른 순위 칸은 세지 않는다.
 *    본문이 없거나 그 칸들 중 하나라도 사진 수를 못 읽었으면 `null`(모른다) — 0 으로 메우지 않는다.
 */
export function pickArticleImageCount(hits: readonly ArticleBodyHit[]): number | null {
  const rank = articleRankOf(hits)
  if (rank === null) return null
  const counts = hits.filter(([r]) => r === rank).map(([, , n]) => n)
  if (counts.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 0)) return null
  return (counts as number[]).reduce((a, n) => a + n, 0)
}

/**
 * 🔴 **사진으로 세는 것** — 본문 칸 안의 `img` 가운데 스티커(`.se-sticker` 안 · `se-sticker-image`)는 뺀다.
 *    브라우저 안(`$$eval`)에서 쓰는 선택자라 문자열로 둔다.
 */
export const ARTICLE_IMAGE_SELECTOR = 'img:not(.se-sticker-image)'
export const ARTICLE_STICKER_SCOPE = '.se-sticker'

export const LIST_SELECTORS = {
  link: 'a.article, a[href*="articleid"], a[href*="/articles/"]',
  row: 'tr, li, .article-board-item',
  date: 'td.type_date, .td_normal.type_date, td[class*="type_date"]',
  view: 'td.type_readCount, .td_normal.type_readCount, td[class*="type_readCount"]',
  comment: 'a.cmt',
  board: 'a.board_name',
  /** 🔴 공지·필독·추천 라벨 (PR-S2-b-7 실측: em.board-tag > strong.board-tag-txt) */
  label: 'em.board-tag, .board-tag-txt, .board-tag',
} as const

/**
 * 실행 단위 식별자.
 *
 * 🔴 **왜 필요한가**: 산출 JSONL 이 append 라 첫 live(22건)와 두 번째 live(22건)가
 *    한 파일에 44행으로 섞였고, null 비율을 재다가 실제로 한 번 잘못 읽었다.
 *    행마다 어느 실행에서 나온 것인지 알 수 있어야 분석이 성립한다.
 */
export function runIdOf(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) throw new Error(`runIdOf: ISO 가 아니다 — ${iso}`)
  const k = new Date(d.getTime() + KST_OFFSET_MS)
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return `${k.getUTCFullYear()}${p2(k.getUTCMonth() + 1)}${p2(k.getUTCDate())}-${p2(k.getUTCHours())}${p2(k.getUTCMinutes())}${p2(k.getUTCSeconds())}`
}

/** 실행별 산출물 경로 — 🔴 덮어쓰지도 섞이지도 않는다 */
export function runOutputPath(cafeId: string, runId: string, kind: 'detail' | 'list'): string {
  const suffix = kind === 'list' ? '.list' : ''
  return `./.microseed-data/navercafe-${cafeId}-${runId}${suffix}.jsonl`
}

/**
 * 🔴 **로그인 화면인가** — 글 · 목록을 열었는데 네이버 로그인(nid.naver.com)으로 넘어갔다.
 *    세션이 풀린 것이고 그 뒤 요청은 전부 같은 화면이다. 주소 말고 화면 글자로 짐작하지 않는다.
 */
export function isLoginWallUrl(url: string): boolean {
  try { return new URL(url).hostname === 'nid.naver.com' } catch { return false }
}

// ─────────────────────────────────────────────────────────
// 게시판 목록 주소
// ─────────────────────────────────────────────────────────

/**
 * 🔴 신형 URL — menuId 를 경로로 받는다. 카페 · 게시판은 `collect-sources` 의 한 줄이다(길은 `laneOf`).
 *    `pageSize` 를 주면 같은 목록 화면에 `&size=` 를 붙인다(`early-comments` 50줄 · 12-04 실측). 없으면 옛 주소 그대로(15줄).
 */
export function boardListUrl(t: Pick<CollectSourceRow, 'cafeNo' | 'menuId'> & { pageSize?: number | null }, page: number): string {
  const size = typeof t.pageSize === 'number' && t.pageSize > 0 ? `&size=${t.pageSize}` : ''
  return `https://cafe.naver.com/f-e/cafes/${t.cafeNo}/menus/${t.menuId}?viewType=L&page=${page}${size}`
}

// ─────────────────────────────────────────────────────────
// 공지 · 필독 · 추천 라벨 (🔴 순수 함수 · PR-S2-b-7)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **라벨 붙은 행은 자동 상세 fetch 대상이 아니다.**
 *
 *    2026-09-03 실측: 레몬테라스 1p 상단에 2020년 공지 2건(조회 100만대)과
 *    인기글 5건(댓글 109~267)이 고정 슬롯으로 박혀 있었다. 이것들이 섞이면
 *    time lag 평균이 6년으로 튀고 page depth 비교가 통째로 무의미해진다.
 *
 * 🔴 **목록 기록은 남긴다.** 지우는 것이 아니라 자동 경로에서만 뺀다 — 정책 Q-1 과 같다.
 */
export const ROW_LABELS = ['공지', '필독', '추천'] as const
export type RowLabel = (typeof ROW_LABELS)[number]

export type RowLabelVerdict = {
  /** 감지된 라벨. 없으면 null */
  label: RowLabel | null
  /** 🔴 자동 상세 fetch 에서 뺄 것인가 */
  pinned: boolean
  /** 라벨 텍스트는 있는데 아는 라벨이 아니다 — 조용히 넘기지 않는다 */
  unknown: string | null
}

/**
 * 행이 고정 슬롯인지 판정한다.
 *
 * 두 근거를 쓴다. 하나만 보면 놓친다:
 * ```
 *   labelText  em.board-tag 의 텍스트 ("공지" · "필독" · "추천")
 *   rowClass   tr 의 class ("board-notice" 등)
 * ```
 */
export function detectRowLabel(labelText: string | null | undefined, rowClass: string | null | undefined): RowLabelVerdict {
  const t = (labelText ?? '').trim()
  const cls = (rowClass ?? '').trim()
  const byClass = /board-notice|notice|type_required/i.test(cls)

  for (const l of ROW_LABELS) {
    if (t.includes(l)) return { label: l, pinned: true, unknown: null }
  }
  if (byClass) return { label: '공지', pinned: true, unknown: null }
  // 🔴 텍스트가 있는데 아는 라벨이 아니면 그대로 보고한다.
  //    조용히 통과시키면 네이버가 라벨 문구를 바꿨을 때 아무도 모른다.
  if (t !== '') return { label: null, pinned: false, unknown: t }
  return { label: null, pinned: false, unknown: null }
}

// ─────────────────────────────────────────────────────────
// 목록 중복 제거 (🔴 순수 함수 · PR-S2-b-8)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **크롤 중에 새 글이 올라오면 같은 글이 두 페이지에 걸린다.**
 *
 *    2026-09-03 실측: `34998995` 가 page 3 rank 15 와 page 4 rank 1 에 나왔다.
 *    225건 중 1건이라 작아 보이지만, threshold 를 백분율로 계산하는 순간
 *    분모가 오염된다. 페이지를 깊게 볼수록 이 확률은 올라간다.
 *
 * 🔴 **먼저 본 것을 남긴다.** 나중 것이 아니라 첫 발견을 남기는 이유:
 *    밀려 내려간 위치(page 4 rank 1)는 크롤 타이밍의 산물이고,
 *    처음 본 위치(page 3 rank 15)가 그 시점의 실제 목록 위치다.
 *
 * 🔴 **버리지 않고 세어서 보고한다.** 조용히 사라지면 중복이 늘어나도 아무도 모른다.
 */
export type DedupeResult<T> = { rows: T[]; duplicates: number; duplicateIds: string[] }

export function dedupeListRows<T extends { sourceSite: string; sourceArticleId: string }>(
  rows: readonly T[],
): DedupeResult<T> {
  const seen = new Map<string, T>()
  const dupes: string[] = []
  for (const r of rows) {
    const key = `${r.sourceSite}|${r.sourceArticleId}`
    if (seen.has(key)) {
      dupes.push(r.sourceArticleId)
      continue
    }
    seen.set(key, r)
  }
  return { rows: [...seen.values()], duplicates: dupes.length, duplicateIds: [...new Set(dupes)] }
}
