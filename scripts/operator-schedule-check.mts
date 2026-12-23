#!/usr/bin/env tsx
/**
 * 예약 글 순수 핵심 — 검사 (`src/lib/operator-schedule.ts` · 정책 docs/operations/OPERATOR-LANE-POLICY.md)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-check.mts
 *
 * 🔴 DB · 네트워크를 켜지 않는다. 고르기(O4 · O5 · O8 · 고르는 순서) · 시각(S1 · S3) · 입력 검사(S2 의 같은 정본) ·
 *    때가 된 걸음 · 상태 전이를 순수 함수로 본다.
 * 🔴 실행기 끝점 갈래(비밀 없음 · preview 무동작 · production 정상)는 이 묶음(B1)의 범위 밖이다 — 끝점과 함께 B2 가 더한다.
 * 🔴 `OPERATOR_SCHEDULE_MODULE` 로 시험할 모듈 사본을 바꿔 끼운다(operator-schedule-mutation 이 쓴다).
 *    시각 기대값은 사본이 아니라 **D100 정본 함수**(firstCommentDelayMs · slotTimesOf · slotDueAtMs)에서 직접 계산한다 — 사본이 함수를 바꿔 끼우면 잡힌다.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as ScheduleModule from '../src/lib/operator-schedule'
import { AUTHOR_ROSTER } from '../src/lib/persona-cohort'
import { firstCommentDelayMs } from '../src/lib/persona-comment-auto-lane'
import { slotDueAtMs, slotTimesOf } from '../src/lib/persona-thread-plan'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const modulePath = process.env.OPERATOR_SCHEDULE_MODULE ?? join(ROOT, 'src/lib/operator-schedule.ts')
const S = (await import(modulePath)) as typeof ScheduleModule
type Candidate = ScheduleModule.ScheduleCandidate
type Input = ScheduleModule.ScheduleInput
type Line = ScheduleModule.PlannedLine
const { WRITABLE_BOARD_TYPES } = await import('../src/lib/board-registry')

/**
 * 🔴 기준 게시판 = 지금 쓸 수 있는 게시판 중 나이 게시판이 아닌 첫 칸. 전환 스위치 상태(꺼짐 · 켬)와 무관하게 같은 시험이 돈다.
 *    나이 게시판의 「나이대는 게시판에서」는 쓰기 가능 여부와 무관한 판정(나이대 검사 · pickAuthor)으로 본다.
 */
const AGE_BOARDS = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS']
const BASE_BOARD = WRITABLE_BOARD_TYPES.find((t) => !AGE_BOARDS.includes(t))!

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — 실제 ${JSON.stringify(actual)} · 기대 ${JSON.stringify(want)}`}`)
}

const MIN = 60_000
const HOUR = 60 * MIN
/** 2026-12-04 12:00 KST */
const NOW = Date.UTC(2026, 11, 4, 3, 0)
const OWN_IMG = 'https://img.soransoran.com/posts/u1/a.webp'

const baseInput = (over: Partial<Input> = {}): Input => ({
  boardType: BASE_BOARD,
  title: '저녁 메뉴 고민',
  content: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p>',
  tagSlugs: [],
  criteria: { ageBands: [], children: 'any', work: 'any' },
  date: '2026-12-05',
  timeBand: 'evening',
  script: [
    { body: '저희는 김치찌개요', replyTo: null, byAuthor: false },
    { body: '김치찌개 좋네요 ㅎㅎ', replyTo: 0, byAuthor: true },
    { body: '저는 그냥 라면이요', replyTo: null, byAuthor: false },
  ],
  photoRightsConfirmed: false,
  ...over,
})

const rosterCode = (i: number): string => AUTHOR_ROSTER[i]!
const cand = (code: string, over: Partial<Candidate> = {}): Candidate => ({
  personaId: `id-${code}`, code, userId: `u-${code}`, nickname: `닉-${code}`,
  status: 'active', ageBand: '40대 초반', identity: { childrenCount: 1, workStatus: '직장' },
  accountCount: 0, providerId: null, pendingReports: 0,
  ...over,
})
const codes = (xs: readonly { code: string }[]): string[] => xs.map((x) => x.code)

// ─────────────────────────────────────────────────────────
console.log('\n① 입력 검사 — 즉시 운영 글과 같은 정본(S2)')
{
  const v = S.validateScheduleInput(baseInput(), NOW)
  expect('정상 입력 → 통과', v.ok, true)
  const issueCodes = (over: Partial<Input>): string[] => {
    const r = S.validateScheduleInput(baseInput(over), NOW)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  expect('쓸 수 없는 게시판(매거진) → BOARD', issueCodes({ boardType: 'MAGAZINE' }), ['BOARD'])
  expect('제목 한 글자 → TITLE_LENGTH', issueCodes({ title: '가' }), ['TITLE_LENGTH'])
  expect('본문 짧음 → CONTENT_LENGTH', issueCodes({ content: '짧아요' }), ['CONTENT_LENGTH'])
  expect('본문 전화번호 → 회원 글과 같은 금지(CONTACT_PHONE)', issueCodes({ content: '<p>궁금하면 010-1234-5678 로 연락 주세요 다들</p>' }), ['CONTACT_PHONE'])
  {
    const r = S.validateScheduleInput(baseInput({ title: '레몬테라스에서 본 얘기' }), NOW)
    const i = r.ok ? null : r.issues[0]!
    expect('🔴 제목 출처 카페 이름 → SOURCE_NAME · 이름 · 위치(바꿔 쓰지 않음)', i && [i.field, i.code, i.names, i.start], ['title', 'SOURCE_NAME', ['레몬테라스'], 0])
  }
  expect('🔴 본문 출처 카페 이름 → SOURCE_NAME', issueCodes({ content: '<p>어제 82cook 에서 본 이야기인데 다들 어떠세요</p>' }), ['SOURCE_NAME'])
  {
    const r = S.validateScheduleInput(baseInput({ script: [{ body: '파우더룸에도 올라왔더라고요', replyTo: null, byAuthor: false }] }), NOW)
    const i = r.ok ? null : r.issues[0]!
    expect('🔴 대본 줄 출처 카페 이름 → 줄 번호와 함께', i && [i.field, i.line, i.code, i.names], ['script', 0, 'SOURCE_NAME', ['파우더룸']])
  }
  {
    const r = S.validateScheduleInput(baseInput({ script: [{ body: '010-1234-5678 로 연락 주세요', replyTo: null, byAuthor: false }] }), NOW)
    expect('대본 줄 전화번호 → 댓글과 같은 금지', r.ok ? [] : r.issues.map((i) => [i.line, i.code]), [[0, 'CONTACT_PHONE']])
  }
  expect('대본 줄 한 글자 → LINE_LENGTH', issueCodes({ script: [{ body: 'ㅎ', replyTo: null, byAuthor: false }] }), ['LINE_LENGTH'])
  expect('🔴 답글이 뒤 줄을 가리킴 → REPLY_TARGET', issueCodes({ script: [{ body: '첫 줄입니다', replyTo: 1, byAuthor: false }, { body: '둘째 줄입니다', replyTo: null, byAuthor: false }] }), ['REPLY_TARGET'])
  expect('🔴 답글이 자기 줄을 가리킴 → REPLY_TARGET', issueCodes({ script: [{ body: '첫 줄입니다', replyTo: 0, byAuthor: false }] }), ['REPLY_TARGET'])
  expect('답글 대상이 정수가 아님 → REPLY_TARGET', issueCodes({ script: [{ body: '첫 줄입니다', replyTo: null, byAuthor: false }, { body: '둘째 줄입니다', replyTo: 0.5, byAuthor: false }] }), ['REPLY_TARGET'])
  expect('🔴 글쓴이 답글이 답글에 답함 → AUTHOR_REPLY(최상위 댓글에만)', issueCodes({
    script: [
      { body: '첫 줄입니다', replyTo: null, byAuthor: false },
      { body: '둘째 줄입니다', replyTo: 0, byAuthor: false },
      { body: '글쓴이 답입니다', replyTo: 1, byAuthor: true },
    ],
  }), ['AUTHOR_REPLY'])
  expect('🔴 글쓴이 줄이 최상위(답 대상 없음) → AUTHOR_REPLY', issueCodes({ script: [{ body: '글쓴이 혼잣말', replyTo: null, byAuthor: true }] }), ['AUTHOR_REPLY'])
  expect('다른 사람의 답글은 답글에도 답할 수 있다(깊이 막지 않음)', issueCodes({
    script: [
      { body: '첫 줄입니다', replyTo: null, byAuthor: false },
      { body: '둘째 줄입니다', replyTo: 0, byAuthor: false },
      { body: '셋째 줄입니다', replyTo: 1, byAuthor: false },
    ],
  }), [])
  expect('대본 0줄(글만) → 통과', issueCodes({ script: [] }), [])
  expect('없는 날짜(2월 30일) → DATE', issueCodes({ date: '2026-02-30' }), ['DATE'])
  expect('날짜 형식 틀림 → DATE', issueCodes({ date: '2026-12-5' }), ['DATE'])
  expect('모르는 시간대 → TIME_BAND', issueCodes({ timeBand: 'brunch' }), ['TIME_BAND'])
  expect('🔴 어제 → PAST', issueCodes({ date: '2026-12-03' }), ['PAST'])
  expect('🔴 오늘 지난 시간대(아침) → PAST', issueCodes({ date: '2026-12-04', timeBand: 'morning' }), ['PAST'])
  {
    // 지금 12:00 KST — 오늘 점심(11-14)은 12:05 부터 남아 있다
    const r = S.validateScheduleInput(baseInput({ date: '2026-12-04', timeBand: 'lunch' }), NOW)
    expect('오늘 지금 시간대 → 남은 창(지금 + 5분 ~ 14:00)', r.ok && [r.value.window.startMs - NOW, r.value.window.endMs - NOW], [5 * MIN, 2 * HOUR])
  }
  {
    const r = S.validateScheduleInput(baseInput({ date: '2026-12-04', timeBand: 'lunch' }), Date.UTC(2026, 11, 4, 4, 56))
    expect('🔴 창 끝 5분 안(13:56) → PAST', r.ok ? [] : r.issues.map((i) => i.code), ['PAST'])
    const edge = S.validateScheduleInput(baseInput({ date: '2026-12-04', timeBand: 'lunch' }), Date.UTC(2026, 11, 4, 4, 55))
    expect('🔴 경계 — 13:55 면 고를 수 있는 첫 분 = 끝(14:00) → PAST(빈 창)', edge.ok ? [] : edge.issues.map((i) => i.code), ['PAST'])
  }
  {
    // 「지금 바로」 — 창 = [지금 + 2분(분 올림), +1분) · 날은 읽지 않는다 · 언제나 미래라 PAST 가 없다
    type NowWin = { start: number; end: number; date: string } | { codes: string[] }
    const nowWin = (nowMs: number, over: Partial<Input> = {}): NowWin => {
      const r = S.validateScheduleInput(baseInput({ timeBand: 'now', ...over }), nowMs)
      return r.ok ? { start: r.value.window.startMs, end: r.value.window.endMs, date: r.value.date } : { codes: r.issues.map((i) => i.code) }
    }
    /** 창이 나와야 하는 경우 — 안 나오면 그 자체가 실패라 바로 던진다(배열 안에서는 타입이 좁혀지지 않는다) */
    const winOf = (w: NowWin) => {
      if (!('start' in w)) throw new Error(`지금 바로 창이 없다: ${w.codes.join(',')}`)
      return w
    }
    const at = winOf(nowWin(NOW))
    expect('🔴 지금 바로 = 시간대 맨 앞(폼 기본값) · 창 시작 = 지금 + 2분 · 미래', [S.TIME_BANDS[0]!.id, at.start - NOW, at.start > NOW], ['now', 2 * MIN, true])
    const sec = winOf(nowWin(NOW + 30_000))
    expect('🔴 지금 바로 창 폭 = 1분 · 시작은 분 올림(12:00:30 → 12:03)', [new Date(sec.start).toISOString(), sec.end - sec.start], ['2026-12-04T03:03:00.000Z', MIN])
    const late = winOf(nowWin(Date.UTC(2026, 11, 4, 14, 59, 30), { date: '2026-12-04' }))
    expect('🔴 지금 바로 23:59:30 KST → PAST 없음 · 창 = 다음 날 00:02 · 날 = 창 시작 날', [new Date(late.start).toISOString(), late.date], ['2026-12-04T15:02:00.000Z', '2026-12-05'])
    expect('🔴 지금 바로면 날을 읽지 않는다(없는 날 · 어제여도 DATE · PAST 없음 · 날 = 오늘)',
      [nowWin(NOW, { date: '2026-02-30' }), nowWin(NOW, { date: '2026-12-03' })].map((w) => ('date' in w ? w.date : w.codes)), ['2026-12-04', '2026-12-04'])
  }
  {
    const r = S.validateScheduleInput(baseInput(), NOW)
    expect('내일 저녁 창 = 12-05 18:00~21:00 KST', r.ok && [new Date(r.value.window.startMs).toISOString(), new Date(r.value.window.endMs).toISOString()],
      ['2026-12-05T09:00:00.000Z', '2026-12-05T12:00:00.000Z'])
  }
  expect('태그 4개 → TAG_MAX', issueCodes({ tagSlugs: ['a', 'b', 'c', 'd'] }), ['TAG_MAX'])
  expect('같은 태그 두 번 → TAG_DUP', issueCodes({ tagSlugs: ['a', 'a'] }), ['TAG_DUP'])
  expect('태그 3개 → 통과', issueCodes({ tagSlugs: ['a', 'b', 'c'] }), [])
  {
    const withImg = `<p>오늘 저녁에 된장찌개를 끓였어요 다들 뭐 드세요</p><p><img src="${OWN_IMG}"></p>`
    expect('🔴 사진 있음 · 권리 확인 없음 → PHOTO_RIGHTS', issueCodes({ content: withImg }), ['PHOTO_RIGHTS'])
    const r = S.validateScheduleInput(baseInput({ content: withImg, photoRightsConfirmed: true }), NOW)
    expect('사진 있음 · 권리 확인 → 통과 · hasImage', r.ok && r.value.hasImage, true)
    expect('사진 없음 · 권리 확인 없음 → 통과', issueCodes({ photoRightsConfirmed: false }), [])
  }
  {
    const r = S.validateScheduleInput(baseInput({ content: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p><script>alert(1)</script>' }), NOW)
    expect('🔴 본문은 정리(sanitize)된 값으로 돌려준다', r.ok && r.value.content.includes('<script'), false)
  }
  expect('기준 게시판이 있다(시험 전제)', typeof BASE_BOARD === 'string' && !AGE_BOARDS.includes(BASE_BOARD), true)
  expect('모르는 나이대 값 → AGE_BAND', issueCodes({ criteria: { ageBands: ['20대'], children: 'any', work: 'any' } }), ['AGE_BAND'])
  expect('🔴 나이 게시판이면 입력 나이대를 버리고 게시판 나이대로 본다(모르는 값도 걸리지 않음)',
    issueCodes({ boardType: 'THIRTIES', criteria: { ageBands: ['20대'], children: 'any', work: 'any' } }).includes('AGE_BAND'), false)
  expect('🔴 나이 게시판 → 나이대 = 게시판(입력 무시 · 어긋남 0)',
    AGE_BOARDS.map((b) => S.effectiveCriteria(b, { ageBands: ['50대+', '40대'], children: 'any', work: 'any' }).ageBands), [['30대'], ['40대'], ['50대+']])
  expect('나이 게시판이 아니면 입력 나이대 그대로', S.effectiveCriteria(BASE_BOARD, { ageBands: ['40대'], children: 'yes', work: 'no' }), { ageBands: ['40대'], children: 'yes', work: 'no' })
  {
    const r = S.validateScheduleInput(baseInput({ title: '가', content: '짧아요', date: '2026-12-03' }), NOW)
    expect('걸린 것을 전부 돌려준다(하나에서 멈추지 않음)', r.ok ? [] : r.issues.map((i) => i.code).sort(), ['CONTENT_LENGTH', 'PAST', 'TITLE_LENGTH'])
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n② 글쓴이 고르기 — O8 · O4 · 조건 · 고르는 순서')
{
  const anyC = { ageBands: [], children: 'any', work: 'any' } as const
  const none = new Set<string>()
  const pickCode = (cs: Candidate[], criteria: ScheduleModule.AuthorCriteria = { ...anyC, ageBands: [] }, board = 'FREE', auto = none, seed = 's1') => {
    const r = S.pickAuthor(cs, criteria, board, auto, seed)
    return r.ok ? r.author.code : r.reasons.map((x) => `${x.code}:${x.count}`)
  }
  const outside = 'P09'
  expect('명단 밖 코드가 정말 명단 밖이다(시험 전제)', AUTHOR_ROSTER.includes(outside), false)
  expect('🔴 O8 — 명단 밖 → NOT_IN_ROSTER', pickCode([cand(outside)]), ['NOT_IN_ROSTER:1'])
  expect('O8 — 명단 안 → 고름', pickCode([cand(rosterCode(0))]), rosterCode(0))
  expect('🔴 O4 — 활동 중 아님 → NOT_ACTIVE', pickCode([cand(rosterCode(0), { status: 'paused' })]), ['NOT_ACTIVE:1'])
  expect('🔴 O4 — 처리 대기 신고 → PENDING_REPORT', pickCode([cand(rosterCode(0), { pendingReports: 1 })]), ['PENDING_REPORT:1'])
  expect('🔴 O4 — 신고 수 모름 → 막음', pickCode([cand(rosterCode(0), { pendingReports: null })]), ['PENDING_REPORT:1'])
  expect('🔴 O4 — 실회원 계정(Account 1) → REAL_MEMBER', pickCode([cand(rosterCode(0), { accountCount: 1, providerId: 'kakao' })]), ['REAL_MEMBER:1'])
  expect('🔴 O4 — 계정 수 모름 → 막음', pickCode([cand(rosterCode(0), { accountCount: null })]), ['REAL_MEMBER:1'])
  expect('O4 — 코드 형식 틀림 → 명단에서 먼저 빠진다', pickCode([cand('X1')]), ['NOT_IN_ROSTER:1'])
  expect('후보 0명 → NO_CANDIDATES', pickCode([]), ['NO_CANDIDATES:0'])

  const c40 = cand(rosterCode(0), { ageBand: '40대 후반' })
  const c30 = cand(rosterCode(1), { ageBand: '30대 중반' })
  const c50 = cand(rosterCode(2), { ageBand: '50대' })
  const c60 = cand(rosterCode(3), { ageBand: '60대 초반' })
  const cNull = cand(rosterCode(4), { ageBand: null })
  expect('나이대 조건 40대 → 40대만', pickCode([c30, c50, c40], { ...anyC, ageBands: ['40대'] }), c40.code)
  expect('나이대 50대+ → 50대 · 60대 둘 다 들어간다', [pickCode([c30, c50], { ...anyC, ageBands: ['50대+'] }), pickCode([c30, c60], { ...anyC, ageBands: ['50대+'] })], [c50.code, c60.code])
  expect('🔴 나이대 모름 → 나이대 조건이 있으면 막음', pickCode([cNull], { ...anyC, ageBands: ['40대'] }), ['AGE_BAND:1'])
  expect('나이대 모름 → 상관없음이면 통과', pickCode([cNull]), cNull.code)
  expect('🔴 나이 게시판(30대)은 입력 조건을 덮는다', pickCode([c40, c30], { ...anyC, ageBands: ['40대'] }, 'THIRTIES'), c30.code)
  const c20 = cand(rosterCode(9), { ageBand: '20대 후반' })
  expect('🔴 routeBoard 와 같은 칸 — 20대 후반은 30대 게시판 후보', pickCode([c40, c20], { ...anyC, ageBands: [] }, 'THIRTIES'), c20.code)
  expect('routeBoard 와 같은 칸 — 20대 · 30대 · 40대 · 50대 · 60대', ['20대 후반', '30대 초반', '40대 중반', '50대', '60대 초반', '나이 모름', null].map((b) => S.ageBandKeyOf(b)),
    ['30대', '30대', '40대', '50대+', '50대+', null, null])

  const kidsYes = cand(rosterCode(5), { identity: { childrenCount: 2, workStatus: '직장' } })
  const kidsNo = cand(rosterCode(6), { identity: { childrenCount: 0, workStatus: '전업' } })
  const kidsUnknown = cand(rosterCode(7), { identity: { workStatus: '파트타임' } })
  expect('자녀 있음 → 있는 사람만', pickCode([kidsNo, kidsYes], { ...anyC, ageBands: [], children: 'yes' }), kidsYes.code)
  expect('자녀 없음 → 없는 사람만', pickCode([kidsYes, kidsNo], { ...anyC, ageBands: [], children: 'no' }), kidsNo.code)
  expect('🔴 자녀 모름 → 있음/없음 조건이면 막음', [pickCode([kidsUnknown], { ...anyC, ageBands: [], children: 'yes' }), pickCode([kidsUnknown], { ...anyC, ageBands: [], children: 'no' })], [['CHILDREN:1'], ['CHILDREN:1']])
  expect('직장 있음 → 직장 · 자영업 · 파트타임', ['직장', '직장(정규)', '자영업', '파트타임'].map((w) => S.hasWorkOf({ workStatus: w })), [true, true, true, true])
  expect('직장 없음 → 전업 · 구직 · 은퇴 · 주부', ['전업', '구직', '은퇴', '주부'].map((w) => S.hasWorkOf({ workStatus: w })), [false, false, false, false])
  expect('직장 모름 → 빈 값 · 목록 밖 · 칸 없음', [S.hasWorkOf({ workStatus: '' }), S.hasWorkOf({ workStatus: '프리랜서' }), S.hasWorkOf(null), S.hasWorkOf({})], [null, null, null, null])
  expect('직장 있음 조건 → 있는 사람만', pickCode([kidsNo, kidsYes], { ...anyC, ageBands: [], work: 'yes' }), kidsYes.code)
  expect('🔴 직장 모름 → 조건이면 막음', pickCode([cand(rosterCode(8), { identity: { childrenCount: 1 } })], { ...anyC, ageBands: [], work: 'no' }), ['WORK:1'])
  expect('자녀 수가 정수가 아님 → 모름', [S.hasChildrenOf({ childrenCount: 1.5 }), S.hasChildrenOf({ childrenCount: '2' }), S.hasChildrenOf({ childrenCount: -1 })], [null, null, null])

  {
    const r = S.pickAuthor([cand(outside), cand(rosterCode(0), { status: 'paused' }), cand(rosterCode(1), { ageBand: '30대 후반' })], { ...anyC, ageBands: ['40대'] }, 'FREE', none, 's')
    expect('후보 0 → 사유별 사람 수(저장 막음)', r.ok ? null : r.reasons.map((x) => [x.code, x.count]), [['NOT_IN_ROSTER', 1], ['NOT_ACTIVE', 1], ['AGE_BAND', 1]])
    expect('사유 문장이 붙는다', r.ok ? null : r.reasons.every((x) => x.label.length > 0), true)
  }

  // 🔴 고르는 순서 — 오늘 자동 글이 없는 사람 먼저 · 막지 않는다
  const pool = Array.from({ length: 10 }, (_, i) => cand(rosterCode(i)))
  const autoAllButOne = new Set(pool.slice(1).map((c) => c.personaId))
  const firsts = Array.from({ length: 30 }, (_, i) => S.pickAuthor(pool, { ...anyC, ageBands: [] }, 'FREE', autoAllButOne, `seed-${i}`))
  expect('🔴 고르는 순서 — 오늘 자동 글 없는 한 명이 씨앗과 무관하게 늘 먼저', firsts.every((r) => r.ok && r.author.code === pool[0]!.code && !r.autoPostedToday), true)
  const allAuto = new Set(pool.map((c) => c.personaId))
  const r2 = S.pickAuthor(pool, { ...anyC, ageBands: [] }, 'FREE', allAuto, 'seed-x')
  expect('🔴 막지 않음 — 모두 오늘 자동 글이 있어도 고른다(표시만)', r2.ok && [r2.autoPostedToday, r2.eligibleCount], [true, 10])
  const spread = new Set(Array.from({ length: 40 }, (_, i) => { const r = S.pickAuthor(pool, { ...anyC, ageBands: [] }, 'FREE', none, `seed-${i}`); return r.ok ? r.author.code : '' }))
  expect('씨앗을 바꾸면 다른 사람도 나온다(「다시 고르기」)', spread.size > 3, true)
  const again = [S.pickAuthor(pool, { ...anyC, ageBands: [] }, 'FREE', none, 'fixed'), S.pickAuthor([...pool].reverse(), { ...anyC, ageBands: [] }, 'FREE', none, 'fixed')]
  expect('🔴 S1 — 같은 씨앗이면 후보 순서와 무관하게 같은 사람', again.map((r) => r.ok && r.author.code).every((x, _, a) => x === a[0]), true)
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 댓글러 고르기 — O4 · O5 · 글쓴이 아님 · 서로 겹침 0')
{
  const author = { personaId: 'id-A', code: 'P01', pvCode: 'PV01', userId: 'u-A', nickname: '글쓴이' }
  const script = baseInput().script
  const pool = ['P09', 'P13', 'P14', 'P15', 'P16'].map((c) => cand(c))
  // 줄마다 예정 시각(KST 14:10 · 14:40 · 15:20) — 줄의 시각으로 존재를 잰다
  const T = ['14:10', '14:40', '15:20'].map((hm) => new Date(`2026-12-05T${hm}:00+09:00`))
  const r = S.pickCommenters(pool, script, author, 'seed', T)
  expect('글쓴이 답글 줄 = 글쓴이', r.ok && r.lines[1]!.personaId, 'id-A')
  expect('🔴 나머지 줄은 서로 다른 사람', r.ok && new Set([r.lines[0]!.personaId, r.lines[2]!.personaId]).size, 2)
  expect('댓글러는 글 명단과 무관(명단 밖도 고른다)', r.ok && r.lines.filter((l) => !l.byAuthor).every((l) => !AUTHOR_ROSTER.includes(l.code)), true)
  expect('줄 번호 · 글쓴이 표시가 대본과 같다', r.ok && r.lines.map((l) => [l.line, l.byAuthor]), [[0, false], [1, true], [2, false]])
  const withAuthor = S.pickCommenters([cand('P01', { personaId: 'id-A', userId: 'u-A' }), cand('P13')], [script[0]!, script[2]!], author, 'seed', T)
  expect('🔴 글쓴이는 댓글러가 되지 않는다 → 모자람', withAuthor.ok ? null : [withAuthor.needed, withAuthor.available, withAuthor.reasons.map((x) => x.code)], [2, 1, ['IS_AUTHOR', 'TOO_FEW']])
  const bad = S.pickCommenters([cand('P13', { status: 'retired' }), cand('P14', { pendingReports: 2 }), cand('P15', { accountCount: 1 }), cand('P16')], [script[0]!], author, 'seed', T)
  expect('🔴 O4 — 활동 중 아님 · 신고 대기 · 실회원은 빠진다', bad.ok && bad.lines[0]!.code, 'P16')
  const blocked = S.pickCommenters([cand('P13'), cand('P14')], [script[0]!, script[2]!], author, 'seed', T, new Set(['u-P13']))
  expect('🔴 O5 — 글쓴이가 차단한 사람은 빠진다', blocked.ok ? null : blocked.reasons.map((x) => [x.code, x.count]), [['BLOCKED_BY_AUTHOR', 1], ['TOO_FEW', 1]])
  const onlyAuthorLines = S.pickCommenters([], [script[0]!, { body: '글쓴이 답', replyTo: 0, byAuthor: true }], author, 'seed', T)
  expect('필요한 사람 수 = 글쓴이 줄 뺀 줄 수', onlyAuthorLines.ok ? null : [onlyAuthorLines.needed, onlyAuthorLines.available], [1, 0])
  expect('🔴 O7 — 댓글러도 그 Persona 의 PV 행(코드 P13 → PV13)', r.ok && r.lines.map((l) => l.pvCode === `PV${l.code.slice(1)}`), [true, true, true])
  const spreadC = new Set(Array.from({ length: 30 }, (_, i) => { const x = S.pickCommenters(pool, [script[0]!], author, `c-${i}`, T); return x.ok ? x.lines[0]!.code : '' }))
  expect('씨앗을 바꾸면 다른 댓글러도 나온다', spreadC.size > 2, true)
  const same = [S.pickCommenters(pool, script, author, 'k', T), S.pickCommenters([...pool].reverse(), script, author, 'k', T)]
  expect('🔴 S1 — 같은 씨앗이면 후보 순서와 무관하게 같은 사람들', same.map((x) => x.ok && x.lines.map((l) => l.code).join()).every((x, _, a) => x === a[0]), true)
  // 🔴 존재 곡선(🟣 P-10) — 자동 댓글과 같은 정렬 키 · 줄의 KST 시 · 거르지 않는다
  const home = cand('P20', { identity: { workStatus: '전업' } })
  const office = cand('P21', { identity: { workStatus: '직장인' } })
  const at = (hm: string): Date => new Date(`2026-12-05T${hm}:00+09:00`)
  const shareOf = (hm: string): number => Array.from({ length: 300 }, (_, i) => S.pickCommenters([office, home], [script[0]!], author, `p-${i}`, [at(hm)]))
    .filter((x) => x.ok && x.lines[0]!.code === 'P20').length / 300
  const ten = shareOf('10:10')
  expect(`🔴 10시 줄 — 전업(p 0.85)이 직장인(p 0.15)보다 자주 선다(300 씨앗 중 75~95% · 실제 ${(ten * 100).toFixed(1)}%)`, ten >= 0.75 && ten <= 0.95, true)
  const noon = shareOf('12:10')
  expect(`🔴 줄 시각이 바뀌면 몫이 바뀐다 — 12시(직장인 점심 0.60 · 전업 0.70) 35~65% · 실제 ${(noon * 100).toFixed(1)}%`, noon >= 0.35 && noon <= 0.65, true)
  const dawn = S.pickCommenters([office, home], [script[0]!, script[2]!], author, 'dawn', [at('03:10'), at('03:40')])
  expect('🔴 새벽 줄이어도 아무도 거르지 않는다(두 줄 · 두 사람)', dawn.ok && dawn.lines.map((l) => l.code).sort().join(), 'P20,P21')
  const utc = new Date('2026-12-05T10:10:00Z') // = 19:10 KST
  const kstShare = Array.from({ length: 300 }, (_, i) => S.pickCommenters([office, home], [script[0]!], author, `p-${i}`, [utc]))
    .filter((x) => x.ok && x.lines[0]!.code === 'P20').length / 300
  expect(`🔴 시각은 KST 로 본다 — 10:10Z(= 19:10 KST · 직장인 0.45 · 전업 0.45) 는 10시 KST 몫과 다르다(실제 ${(kstShare * 100).toFixed(1)}%)`, kstShare < 0.7, true)
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 시각 — S3(자동 댓글과 같은 함수) · S1(씨앗 고정)')
{
  const publishAt = new Date(Date.UTC(2026, 11, 5, 10, 17))
  const script = baseInput().script
  const t = S.planTimes('seed-a', publishAt, script)
  // 🔴 기대값 = 정본 함수 — 첫 줄 = 글 + 첫 댓글 지연 · 다음 줄 = slotDueAtMs(자리 목표 시각(slotTimesOf), 앞 줄)
  const expectTimes = (seed: string, at: Date, n: number): number[] => {
    const slots = slotTimesOf(seed, n - 1, at.getTime())
    const out = [at.getTime() + firstCommentDelayMs(seed)]
    for (let i = 1; i < n; i++) out.push(slotDueAtMs(slots[i - 1]!, out[i - 1]!))
    return out
  }
  expect('🔴 S3 — 첫 줄 = 글 시각 + firstCommentDelayMs(씨앗)', t[0]!.getTime() - publishAt.getTime(), firstCommentDelayMs('seed-a'))
  expect('S3 — 첫 줄 지연은 3~9분', t[0]!.getTime() - publishAt.getTime() >= 3 * MIN && t[0]!.getTime() - publishAt.getTime() <= 9 * MIN, true)
  expect('🔴 S3 — 다음 줄 = slotDueAtMs(자동 추가 댓글 자리 시각(씨앗 · 글 시각), 앞 줄)', t.map((d) => d.getTime()), expectTimes('seed-a', publishAt, script.length))
  expect('S3 — 다음 줄은 앞 줄에서 최소 간격(5분) 이상 · 글 시각 + 대화 마감(8시간) 안',
    t.every((x, i) => i === 0 || x.getTime() - t[i - 1]!.getTime() >= 5 * MIN) && t.every((x) => x.getTime() - publishAt.getTime() <= 8 * 60 * MIN), true)
  expect('줄 순서 = 시각 순서(답글은 원댓글 뒤)', t.every((x, i) => i === 0 || x.getTime() > t[i - 1]!.getTime()), true)
  expect('🔴 S1 — 같은 씨앗 → 같은 시각', S.planTimes('seed-a', publishAt, script).map((d) => d.getTime()), t.map((d) => d.getTime()))
  expect('씨앗이 다르면 시각이 달라진다', S.planTimes('seed-b', publishAt, script).map((d) => d.getTime()).join() !== t.map((d) => d.getTime()).join(), true)
  expect('대본 0줄 → 시각 없음', S.planTimes('s', publishAt, []), [])
  expect('대본 1줄 → 첫 줄만', S.planTimes('s', publishAt, [script[0]!]).map((d) => d.getTime() - publishAt.getTime()), [firstCommentDelayMs('s')])
  const long = Array.from({ length: 12 }, (_, i) => ({ body: `줄 ${i} 입니다`, replyTo: null, byAuthor: false }))
  const tl = S.planTimes('long', publishAt, long)
  expect('긴 대본(12줄)도 자동 대화 시각 그대로', tl.map((d) => d.getTime()), expectTimes('long', publishAt, 12))
  // 🔴 시계 — 자동 댓글과 같은 시각 함수라 새벽(KST 1~5시)에는 줄이 거의 놓이지 않는다(23시 글 · 씨앗 200 개)
  const lateAt = new Date(Date.UTC(2026, 11, 5, 14, 0)) // KST 23:00
  const lateLines = Array.from({ length: 200 }, (_, i) => S.planTimes(`late-${i}`, lateAt, long).slice(1)).flat()
  const nightShare = lateLines.filter((d) => { const h = new Date(d.getTime() + 9 * 60 * MIN).getUTCHours(); return h >= 1 && h < 5 }).length / lateLines.length
  expect('S3 — 23시 예약 글의 다음 줄 중 새벽(KST 1~5시) 비중 ≤ 12%', nightShare <= 0.12, true)

  const win = { startMs: Date.UTC(2026, 11, 5, 9, 0), endMs: Date.UTC(2026, 11, 5, 12, 0) }
  const ps = Array.from({ length: 50 }, (_, i) => S.pickPublishAt(`p-${i}`, win).getTime())
  expect('글 시각은 창 안 · 분 단위', ps.every((x) => x >= win.startMs && x < win.endMs && x % MIN === 0), true)
  expect('🔴 S1 — 같은 씨앗 → 같은 글 시각', S.pickPublishAt('p-1', win).getTime(), ps[1])
  expect('씨앗마다 흩어진다', new Set(ps).size > 10, true)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 미리보기 — 저장할 고정값(S1)')
{
  const pool = [
    ...Array.from({ length: 6 }, (_, i) => cand(rosterCode(i))),
    ...['P09', 'P13', 'P14'].map((c) => cand(c)),
  ]
  const opts = { candidates: pool, autoPostedToday: new Set<string>(), seed: 'pv-1', nowMs: NOW }
  const p = S.previewSchedule(baseInput(), opts)
  expect('미리보기 성공', p.ok, true)
  if (p.ok) {
    const plan = p.plan
    expect('글쓴이는 명단 안', AUTHOR_ROSTER.includes(plan.author.code), true)
    expect('🔴 O7 — 글쓴이는 Persona 이름 글 = 그 Persona 의 PV 행', plan.author.pvCode, `PV${plan.author.code.slice(1)}`)
    expect('O7 — 줄마다 말하는 사람의 PV 행이 실린다(글쓴이 줄 = 글쓴이 PV)',
      plan.lines.map((l) => [l.pvCode === `PV${l.personaId.replace(/^id-P/, '')}`, !l.byAuthor || l.pvCode === plan.author.pvCode]), [[true, true], [true, true], [true, true]])
    expect('🔴 글 시각은 고른 날 · 시간대 창 안', Date.parse(plan.publishAt) >= plan.input.window.startMs && Date.parse(plan.publishAt) < plan.input.window.endMs, true)
    expect('줄 시각 = planTimes(같은 씨앗 · 글 시각)', plan.lines.map((l) => l.at), S.planTimes('pv-1', new Date(plan.publishAt), plan.input.script).map((d) => d.toISOString()))
    expect('글쓴이 답글 줄은 글쓴이 · 나머지는 글쓴이 아님', plan.lines.map((l) => (l.byAuthor ? l.personaId === plan.author.personaId : l.personaId !== plan.author.personaId)), [true, true, true])
    expect('저장 전 줄은 쓴 결과 없음', plan.lines.every((l) => l.commentId === null && l.skipped === null), true)
    expect('🔴 S1 — 같은 입력 · 같은 씨앗 · 같은 지금 → 같은 계획', JSON.stringify(S.previewSchedule(baseInput(), opts)), JSON.stringify(p))
  }
  const blockedAll = S.previewSchedule(baseInput(), {
    ...opts,
    candidates: [cand(rosterCode(0)), cand('P13')],
    blocksByUser: new Map([[`u-${rosterCode(0)}`, new Set(['u-P13'])]]),
  })
  expect('🔴 O5 — 글쓴이가 차단한 댓글러는 미리보기에서 빠진다', blockedAll.ok ? null : blockedAll.commenterReasons.map((x) => x.code), ['IS_AUTHOR', 'BLOCKED_BY_AUTHOR', 'TOO_FEW'])
  const bad = S.previewSchedule(baseInput({ title: '가' }), opts)
  expect('검사에 걸리면 고르지 않는다(걸린 것만)', bad.ok ? null : [bad.issues.length, bad.authorReasons.length, bad.commenterReasons.length], [1, 0, 0])
  const noAuthor = S.previewSchedule(baseInput(), { ...opts, candidates: [cand('P09')] })
  expect('글쓴이 후보 0 → 사유', noAuthor.ok ? null : noAuthor.authorReasons.map((x) => x.code), ['NOT_IN_ROSTER'])
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 때가 된 걸음 · 다음 걸음 시각 · 진행')
{
  const pub = new Date(Date.UTC(2026, 11, 5, 10, 0))
  const L = (at: number, over: Partial<Line> = {}): Line => ({
    body: '줄입니다', replyTo: null, byAuthor: false, personaId: 'p', pvCode: 'PV01', userId: 'u', nickname: 'n',
    at: new Date(pub.getTime() + at * MIN).toISOString(), commentId: null, skipped: null, ...over,
  })
  const row = (over: Partial<ScheduleModule.ScheduleRowFacts> = {}): ScheduleModule.ScheduleRowFacts => ({
    status: 'SCHEDULED', publishAt: pub, postId: null, script: [L(5), L(100, { replyTo: 0 }), L(200)], ...over,
  })
  const at = (m: number): number => pub.getTime() + m * MIN
  expect('글 시각 전 → 없음', S.dueSteps(row(), at(-1)), [])
  expect('🔴 글 시각 = 지금 → 글(경계 포함)', S.dueSteps(row(), at(0)), [{ kind: 'post' }])
  expect('🔴 글 먼저 · 그다음 때가 된 줄', S.dueSteps(row(), at(5)), [{ kind: 'post' }, { kind: 'comment', line: 0, parentLine: null }])
  expect('글을 쓴 뒤 → 줄만', S.dueSteps(row({ postId: 'post-1' }), at(150)), [{ kind: 'comment', line: 0, parentLine: null }, { kind: 'comment', line: 1, parentLine: 0 }])
  expect('쓴 줄 · 건너뛴 줄은 다시 안 나온다', S.dueSteps(row({ postId: 'x', script: [L(5, { commentId: 'c0' }), L(100, { replyTo: 0 }), L(200, { skipped: 'NOT_ACTIVE' })] }), at(300)),
    [{ kind: 'comment', line: 1, parentLine: 0 }])
  expect('🔴 때가 안 된 줄에서 멈춘다(뒤 줄이 앞지르지 않음)', S.dueSteps(row({ postId: 'x', script: [L(5), L(500), L(50)] }), at(100)), [{ kind: 'comment', line: 0, parentLine: null }])
  expect('🔴 원댓글이 건너뛰어진 답글 → skip(PARENT_SKIPPED)', S.dueSteps(row({ postId: 'x', script: [L(5, { skipped: 'NOT_ACTIVE' }), L(100, { replyTo: 0 }), L(200, { replyTo: 1 })] }), at(300)),
    [{ kind: 'skip', line: 1, reason: 'PARENT_SKIPPED' }, { kind: 'skip', line: 2, reason: 'PARENT_SKIPPED' }])
  for (const status of ['DONE', 'CANCELLED', 'FAILED'] as const) {
    expect(`🔴 ${status} → 걸음 없음`, S.dueSteps(row({ status }), at(1000)), [])
  }
  expect('다음 걸음 = 글 시각(글 전)', S.nextStepAtOf(row())?.toISOString(), pub.toISOString())
  expect('다음 걸음 = 안 쓴 첫 줄', S.nextStepAtOf(row({ postId: 'x', script: [L(5, { commentId: 'c' }), L(100, { skipped: 'x' }), L(200)] }))?.toISOString(), new Date(at(200)).toISOString())
  expect('남은 걸음 없음 → null(DONE 으로)', S.nextStepAtOf(row({ postId: 'x', script: [L(5, { commentId: 'c' })] })), null)
  expect('끝난 행 → null', S.nextStepAtOf(row({ status: 'CANCELLED' })), null)
  expect('진행 = 쓴 줄 · 건너뛴 줄 · 전체', S.scheduleProgress([L(1, { commentId: 'a' }), L(2, { skipped: 'x' }), L(3)]), { written: 1, skipped: 1, total: 3 })
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 상태 전이')
{
  const all = S.SCHEDULE_STATUSES
  expect('상태 넷', [...all], ['SCHEDULED', 'DONE', 'CANCELLED', 'FAILED'])
  const allowed = all.flatMap((from) => all.filter((to) => S.canTransitionSchedule(from, to)).map((to) => `${from}>${to}`))
  expect('🔴 SCHEDULED 에서만 움직인다 · 끝난 행은 다시 열지 않는다', allowed, ['SCHEDULED>DONE', 'SCHEDULED>CANCELLED', 'SCHEDULED>FAILED'])
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 소스 계약 — 실제 저장소 파일')
{
  const raw = readFileSync(join(ROOT, 'src/lib/operator-schedule.ts'), 'utf8')
  const imports = [...raw.matchAll(/^import\s[^'"]*from\s+'([^']+)'/gm)].map((m) => m[1]).sort()
  expect('🔴 import 목록이 정해진 것뿐(D100 은 글 명단 · 첫 댓글 지연 · 자리 시각 · DB 0)', imports, [
    './board-registry', './collect-sources', './comment-policy', './content-guard', './operator-persona-voice', './operator-writer',
    './persona-cohort', './persona-comment-auto-lane', './persona-presence', './persona-thread-plan', './post-guard-check', './post-html', './post-policy',
    './real-member-gate', 'node:crypto',
  ])
  const persona = [...raw.matchAll(/^import\s+\{([^}]*)\}\s+from\s+'\.\/(persona-[^']+)'/gm)].map((m) => `${m[2]}:${m[1]!.trim()}`).sort()
  expect('🔴 D100 에서 가져오는 이름 = AUTHOR_ROSTER · firstCommentDelayMs · 존재 곡선(자동 댓글과 같은 키) · 자리 시각', persona,
    ['persona-cohort:AUTHOR_ROSTER', 'persona-comment-auto-lane:firstCommentDelayMs', 'persona-presence:presenceOf, presenceParamsOf, presenceRankKey',
      'persona-thread-plan:kstHourOf, slotDueAtMs, slotTimesOf'])
  expect('Math.random · Date.now · new Date() 없음(시계 · 난수 0 — S1)', /Math\.random|Date\.now|new Date\(\)/.test(raw.replace(/\/\*[\s\S]*?\*\//g, '')), false)
  const plan = readFileSync(join(ROOT, 'src/lib/persona-thread-plan.ts'), 'utf8')
  expect('slotTimesOf · slotDueAtMs 는 export 만 — 정본에 한 번 정의',
    [(plan.match(/export function slotTimesOf\(postId: string, count: number, startMs: number\): number\[\] \{/g) ?? []).length,
      (plan.match(/export function slotDueAtMs\(slotAtMs: number, lastPersonaMs: number\): number \{/g) ?? []).length], [1, 1])
  const bodyOf = (name: string): string => plan.slice(plan.indexOf(`export function ${name}(`), plan.indexOf('\n}\n', plan.indexOf(`export function ${name}(`)))
  const hash = createHash('sha256').update(bodyOf('slotTimesOf') + bodyOf('slotDueAtMs')).digest('hex').slice(0, 12)
  expect('🔴 slotTimesOf · slotDueAtMs 몸이 그대로(바꾸면 자동 댓글 시각도 바뀐다 — 이 해시를 같이 고친다)', hash, 'fd4b5548eeb9')
}

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
