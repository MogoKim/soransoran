/**
 * 🔴 **검사용 원천 증거 기록** (2026-09-30 · source-slot-v1) — 격리 DB · 순수 검사가 같은 모양을 쓴다.
 *
 *   발행 선택기 · 발행 트랜잭션은 이제 `gateResults.sourceEvidence` 가 없으면 행을 eligible 로 보지 않는다
 *   (EVIDENCE_MISSING → 만료 사유). 옛 fixture 는 이 칸이 없어 전부 만료된다 — 그래서 **정상 행 fixture 는
 *   기준 시각 `at` 에 eligible 인 기록**을 이 함수로 싣는다.
 *
 * 🔴 **fixture 가 실제보다 강하지 않게** — 게시 · 목록 · 수집 · 초안 시각을 서로 다른 값으로 둔다
 *    (게시 < 목록 < 수집 < 초안). 게시 시각이 수집 · 초안 시각과 겹치면 적재 시각이 게시 시각으로 새는 회귀를 못 잡는다.
 * 🔴 원문 URL · 제목 · 본문 · 닉네임 없음.
 */
import {
  buildSourceEvidence, ELIGIBILITY_WINDOW_MS, judgeSlotRelease, releaseStampOf, RELEASE_STAMP_KEY, SOURCE_EVIDENCE_KEY, SOURCE_STATS_METHOD,
  type ReleaseStamp, type SourceEvidenceRecord,
} from '../../src/lib/source-slot-release'

const H = 3_600_000

/** 🔴 기본 기록이 기준 시각 뒤에 더 eligible 인 시간 — 가까운 자리 하나를 덮는다. 기본 나이는 N − 이 값이다(N 을 다시 적지 않는다) */
const DEFAULT_LEFT_MS = 1.1 * H
/** 게시 → 수집 — 2026-12-15~28 공개 644편의 읽을 때 나이 중앙 10분 */
const CAPTURE_AFTER_POST_MS = H / 6
/** 목록 → 수집(본문을 연 때) */
const LIST_BEFORE_CAPTURE_MS = 0.1 * H
/** 수집 → 초안 — 공급은 수집 바퀴 시작 +15분에 돈다 */
const DRAFT_AFTER_CAPTURE_MS = 0.3 * H

/**
 * 🔴 기준 시각 `at` 에서 **ageH 시간 전** 게시된 원문 · 반응 관측 · 원천 상대 표본 · 참여 동력이 있는 기록.
 *    기본 나이 = N − 1.1h(`ELIGIBILITY_WINDOW_MS` 에서 센다) · 수집 = 게시 + 10분 · 목록 = 수집 − 6분 · 초안 = 수집 + 18분.
 *    🔴 게시 뒤 N 만료 — 기본 기록은 **기준 시각 뒤 1.1시간까지만** eligible 이다(그 뒤 자리는 `SOURCE_TOO_OLD_AT_SLOT`).
 *       하루 여러 자리를 한 기록이 덮는 모양은 실제에 없다 — fixture 도 만들지 않는다.
 *       오래된 원문을 최근에 수집한 모양은 `capturedAt` 으로 준다(원문 나이 · 수집 나이를 따로 시험할 때).
 */
export function fakeSourceEvidence(at: Date, opts: {
  ageH?: number; site?: string; id?: string
  /** 🔴 원천 상대 댓글 백분위 — 순서를 시험할 때만 준다(기본 0.7). 반응 자리는 두 백분위 중 큰 쪽이다 */
  commentsPct?: number
  /** 🔴 원천 상대 조회 백분위(기본 0.6) */
  viewsPct?: number
  /** 🔴 게시 시각을 직접 준다(주면 `ageH` 를 무시한다) · `null` 이면 게시 시각 모름 */
  postedAt?: Date | null
  /**
   * 🔴 수집 시각을 직접 준다 — 주면 목록 = 수집 − 6분 · 초안 = 수집 + 18분(기본 기록과 같은 간격)이다.
   *    게시 시각은 목록보다 앞이어야 한다(부르는 쪽이 지킨다 — 어기면 판정이 POSTED_AFTER_CAPTURE 로 막는다).
   */
  capturedAt?: Date
  /** 🔴 목록 관측 댓글 수 — 원천 판독(모름이면 대화 크기 1)을 시험할 때 준다(기본 8 · `null` 이면 모름) */
  responseComments?: number | null
} = {}): SourceEvidenceRecord {
  const ageMs = opts.ageH === undefined ? ELIGIBILITY_WINDOW_MS - DEFAULT_LEFT_MS : opts.ageH * H
  const posted = opts.postedAt instanceof Date ? opts.postedAt : new Date(at.getTime() - ageMs)
  const captured = opts.capturedAt ?? new Date(posted.getTime() + CAPTURE_AFTER_POST_MS)
  const listed = new Date(captured.getTime() - LIST_BEFORE_CAPTURE_MS)
  const drafted = new Date(captured.getTime() + DRAFT_AFTER_CAPTURE_MS)
  const site = opts.site ?? 'navercafe:fixture'
  return buildSourceEvidence({
    postedAt: opts.postedAt === null ? null : posted.toISOString(), listedAt: listed.toISOString(), capturedAt: captured.toISOString(),
    sourceSite: site, sourceArticleId: opts.id ?? 'fixture', dedupKey: `${site}|${opts.id ?? 'fixture'}`,
    response: { views: 200, comments: opts.responseComments === undefined ? 8 : opts.responseComments, listRank: 2, listPage: 1, observedAt: listed.toISOString() },
    observations: [],
    sourceStats: {
      basis: 'list-artifacts', method: SOURCE_STATS_METHOD, sourceKey: site, bucket: '<3h', n: 10, commentsPct: opts.commentsPct ?? 0.7, viewsPct: opts.viewsPct ?? 0.6,
      // 🔴 (Lane B) 스냅샷은 적재 때(초안 시각) 뜬다 — 판정 시각보다 미래일 수 없다. 앞판은 기준 시각 `at` 을 창 끝으로
      //    써서, `at` 보다 이른 시각에 판정하는 검사가 "미래 표본" 을 들고 있었다(이제 판정이 `windowTo:future` 로 닫는다)
      windowFrom: new Date(drafted.getTime() - 72 * H).toISOString(), windowTo: drafted.toISOString(),
    },
    participationDriver: '검사용 참여 동력',
    draftedAt: drafted.toISOString(),
  })
}

/** 🔴 `gateResults` 에 섞어 넣을 한 칸 — `{ ...gate, ...fakeEvidenceGate(at) }` */
export function fakeEvidenceGate(at: Date, opts: Parameters<typeof fakeSourceEvidence>[1] = {}): Record<string, unknown> {
  return { [SOURCE_EVIDENCE_KEY]: fakeSourceEvidence(at, opts) }
}

/**
 * 🔴 **검사용 release 도장 — 발행 트랜잭션과 같은 길로 만든다.** 트랜잭션은 `judgeSlotRelease({slotAt: txNow, now: txNow})`
 *    결과를 `releaseStampOf` 로 싣는다 — 여기서도 똑같이 부른다. 손으로 칸을 적은 도장(`slotAt:'x'`)은 쓰지 않는다.
 *    `gate` 의 원문 증거가 `publishEventAt` 에 eligible 이 아니면 던진다 — fixture 가 실제보다 강할 수 없다.
 */
export function fakeReleaseStamp(gate: Record<string, unknown>, publishEventAt: Date): ReleaseStamp {
  const v = judgeSlotRelease({
    gateResults: gate, slotAt: publishEventAt, now: publishEventAt,
    hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: 'fixture',
  })
  if (v.verdict !== 'eligible') throw new Error(`fixture 원문 증거가 발행 시각에 eligible 이 아니다: ${v.reasons.join(',')}`)
  return releaseStampOf(v)
}

/** 🔴 `{ ...gate, ...fakeReleaseStampGate(gate, at) }` — 발행 트랜잭션이 남기는 도장 한 칸 */
export function fakeReleaseStampGate(gate: Record<string, unknown>, publishEventAt: Date): Record<string, unknown> {
  return { [RELEASE_STAMP_KEY]: fakeReleaseStamp(gate, publishEventAt) }
}
