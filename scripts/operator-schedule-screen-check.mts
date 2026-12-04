#!/usr/bin/env tsx
/**
 * 예약 글 — 화면 · 서버 액션 검사 (`src/lib/operator-schedule-compose.ts` · 입구 `actions/operator-compose.ts`)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-screen-check.mts
 *
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (S1 · O2).
 * 🔴 DB · 네트워크를 켜지 않는다. 액션의 몸을 가짜 읽기 · 쓰기로 돌린다 —
 *    관리자 아님 → 거절(읽기 · 쓰기 0) · 미리보기 없이 저장 거절 · 고정값 그대로 저장 · 취소 전이.
 * 🔴 입구 · 화면은 소스 계약으로 본다(입구 갈래 · 첫 문장 관리자 확인 · 클라이언트는 핵심 모듈을 import type 만).
 * 🔴 `OPERATOR_SCHEDULE_COMPOSE_MODULE` · `OPERATOR_COMPOSE_ACTION_FILE` · `OPERATOR_SCHEDULE_FORM_FILE` 로 사본을 바꿔 끼운다
 *    (operator-schedule-screen-mutation 이 쓴다 — worktree 를 고치지 않는다).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as ComposeModule from '../src/lib/operator-schedule-compose'
import type { PlannedLine, ScheduleCandidate, SchedulePlan, ScheduleStatus } from '../src/lib/operator-schedule'
import { AUTHOR_ROSTER } from '../src/lib/persona-cohort'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const modulePath = process.env.OPERATOR_SCHEDULE_COMPOSE_MODULE ?? join(ROOT, 'src/lib/operator-schedule-compose.ts')
const actionFile = process.env.OPERATOR_COMPOSE_ACTION_FILE ?? join(ROOT, 'src/lib/actions/operator-compose.ts')
const C = (await import(modulePath)) as typeof ComposeModule
const { WRITABLE_BOARD_TYPES } = await import('../src/lib/board-registry')
const AGE_BOARDS = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS']
const BASE_BOARD = WRITABLE_BOARD_TYPES.find((t) => !AGE_BOARDS.includes(t))!

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — 실제 ${JSON.stringify(actual)} · 기대 ${JSON.stringify(want)}`}`)
}

/**
 * 🔴 한 덩어리가 던져도(사본이 깨져 TypeError 등) 그 자리를 FAIL 로 세고 다음 덩어리로 간다 —
 *    변이 시험이 「실행 오류로 죽음」 이 아니라 「검사가 잡음」 으로 셀 수 있게.
 */
async function block(fn: () => Promise<void>): Promise<void> {
  try { await fn() } catch (e) {
    fail += 1
    console.log(`  🔴 덩어리가 던짐 — ${e instanceof Error ? e.message : String(e)}`)
  }
}

const MIN = 60_000
/** 2026-12-04 12:00 KST */
const NOW = new Date(Date.UTC(2026, 11, 4, 3, 0))
const SECRET = 'test-secret-0123456789abcdef'
const ACTOR = { actorUserId: 'admin-1' }

const cand = (code: string, over: Partial<ScheduleCandidate> = {}): ScheduleCandidate => ({
  personaId: `id-${code}`, code, userId: `u-${code}`, nickname: `닉-${code}`,
  status: 'active', ageBand: '40대 초반', identity: { childrenCount: 1, workStatus: '직장' },
  accountCount: 0, providerId: null, pendingReports: 0,
  ...over,
})
const CANDIDATES = AUTHOR_ROSTER.slice(0, 8).map((c) => cand(c))

/** 저장 함수에 넘어간 값 — 운영 경로는 B 의 saveScheduledThread(plan, opts) 가 그대로 표에 넣는다 */
type SavedCall = { plan: SchedulePlan; requestKey: string; createdById: string; now: Date }
/** 가짜 DB — 부른 횟수를 센다(관리자 아님이면 0 이어야 한다) */
type Fake = {
  deps: ComposeModule.ScheduleComposeDeps
  calls: Record<string, number>
  rows: SavedCall[]
  status: Map<string, ScheduleStatus>
}
/** 저장 함수가 돌려주는 말 — 화면 말(SCHEDULE_PUBLISH_PASSED)과 일부러 다르게 둔다(옮겨 말했는지 가린다) */
const PASSED_MESSAGE_FROM_TX = '저장 함수의 지난 시각 거절'
function fake(over: Partial<ComposeModule.ScheduleComposeDeps> = {}, opts: { now?: Date; candidates?: ScheduleCandidate[]; casWins?: boolean } = {}): Fake {
  const calls: Record<string, number> = {}
  const hit = (k: string): void => { calls[k] = (calls[k] ?? 0) + 1 }
  const rows: SavedCall[] = []
  const status = new Map<string, ScheduleStatus>()
  const deps: ComposeModule.ScheduleComposeDeps = {
    now: () => opts.now ?? NOW,
    secret: SECRET,
    readCandidates: async () => { hit('readCandidates'); return opts.candidates ?? CANDIDATES },
    readAutoPostedOn: async () => { hit('readAutoPostedOn'); return new Set<string>() },
    readBlocksByUser: async () => { hit('readBlocksByUser'); return new Map() },
    readActiveTagSlugs: async () => { hit('readActiveTagSlugs'); return new Set(['menopause', 'sleep']) },
    // 🔴 B 의 saveScheduledThread 와 같은 순서 — 지난 글 시각이면 같은 키 행이 먼저(duplicate), 없으면 PUBLISH_AT_PASSED
    insertSchedule: async (plan, o) => {
      hit('insertSchedule')
      const prev = rows.find((r) => r.requestKey === o.requestKey)
      if (!(Date.parse(plan.publishAt) > o.now.getTime())) {
        if (prev) return { kind: 'duplicate', id: null }
        return { kind: 'error', message: PASSED_MESSAGE_FROM_TX, code: 'PUBLISH_AT_PASSED' }
      }
      if (prev) return { kind: 'duplicate', id: null }
      rows.push({ plan, ...o })
      return { kind: 'created', id: `st-${rows.length}` }
    },
    readScheduleStatus: async (id) => { hit('readScheduleStatus'); return status.get(id) ?? null },
    markCancelled: async (id) => {
      hit('markCancelled')
      if (opts.casWins === false || status.get(id) !== 'SCHEDULED') return false
      status.set(id, 'CANCELLED')
      return true
    },
    ...over,
  }
  return { deps, calls, rows, status }
}

const form = (fields: Record<string, string | string[]>): FormData => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x)
  return fd
}
const SCRIPT = [
  { body: '저희는 김치찌개요', replyTo: null, byAuthor: false },
  { body: '김치찌개 좋네요 ㅎㅎ', replyTo: 0, byAuthor: true },
  { body: '저는 그냥 라면이요', replyTo: null, byAuthor: false },
]
const previewForm = (over: Record<string, string | string[]> = {}): FormData => form({
  mode: 'schedule', intent: 'preview', seed: 'seed-aaaaaaaa', fingerprint: 'fp-1',
  boardType: BASE_BOARD, title: '저녁 메뉴 고민', content: '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p>',
  children: 'any', work: 'any', date: '2026-12-05', timeBand: 'evening', script: JSON.stringify(SCRIPT),
  ...over,
})

type OkPreview = Extract<ComposeModule.SchedulePreviewView, { ok: true }>
async function okPreview(f: Fake, fd: FormData = previewForm(), actor = ACTOR): Promise<OkPreview> {
  const r = await C.previewScheduleAction(f.deps, actor, fd)
  if (!r.ok || r.view.step !== 'preview' || !r.view.preview.ok) throw new Error(`미리보기 실패: ${JSON.stringify(r)}`)
  return r.view.preview
}
const saveForm = (p: { planJson: string; issuedAt: string; token: string }, requestKey = 'rk-1'): FormData =>
  form({ mode: 'schedule', intent: 'save', requestKey, planJson: p.planJson, issuedAt: p.issuedAt, token: p.token })

// ─────────────────────────────────────────────────────────
console.log('\n① 관리자 아님 → 거절 · 읽기 · 쓰기 0')
await block(async () => {
  const f = fake()
  const pv = await C.previewScheduleAction(f.deps, null, previewForm())
  expect('미리보기 — 거절 문구', pv.ok ? null : pv.error, C.SCHEDULE_DENIED)
  const good = await okPreview(fake())
  const sv = await C.saveScheduleAction(f.deps, null, saveForm(good))
  expect('저장 — 거절 문구', sv.ok ? null : sv.error, C.SCHEDULE_DENIED)
  f.status.set('st-9', 'SCHEDULED')
  const cv = await C.cancelScheduleAction(f.deps, null, form({ mode: 'schedule-cancel', id: 'st-9' }))
  expect('취소 — 거절 문구', cv.ok ? null : cv.error, C.SCHEDULE_DENIED)
  expect('🔴 관리자 아님 — 후보 · 태그 · 상태 읽기도, 저장 · 취소도 0번', f.calls, {})
  expect('🔴 관리자 아님 — 예약은 그대로 예정', f.status.get('st-9'), 'SCHEDULED')
})

// ─────────────────────────────────────────────────────────
console.log('\n② 미리보기 — 서버가 고르고 서명한다')
await block(async () => {
  const f = fake()
  const p = await okPreview(f)
  const plan = JSON.parse(p.planJson) as SchedulePlan
  expect('글쓴이 = plan 의 글쓴이(닉네임 · 코드)', [p.authorName, p.authorCode], [plan.author.nickname, plan.author.code])
  expect('🔴 O8 — 글쓴이는 명단 안', AUTHOR_ROSTER.includes(plan.author.code), true)
  expect('줄 수 · 글쓴이 답글 줄은 글쓴이', [p.lines.length, p.lines[1]!.nickname === p.authorName, p.lines[1]!.byAuthor], [3, true, true])
  expect('답글 대상은 1부터(화면 번호)', p.lines.map((l) => l.replyToN), [null, 1, null])
  expect('지문 · 씨앗을 되돌려 준다', [p.fingerprint, p.seed], ['fp-1', 'seed-aaaaaaaa'])
  expect('서명 = 용도 이름 붙인 HMAC(조작자 · 발급 시각 · plan)', p.token, C.signSchedulePlan(SECRET, ACTOR.actorUserId, p.issuedAt, p.planJson))
  expect('발급 시각 = 서버 시계', p.issuedAt, NOW.toISOString())
  const again = await okPreview(fake())
  expect('🔴 S1 — 같은 입력 · 같은 씨앗 · 같은 시각 → 같은 plan', again.planJson, p.planJson)
  const other = await okPreview(fake(), previewForm({ seed: 'seed-bbbbbbbb' }))
  const otherPlan = JSON.parse(other.planJson) as SchedulePlan
  expect('다시 고르기(씨앗 바꿈) → 씨앗이 plan 에 실린다', otherPlan.seed, 'seed-bbbbbbbb')
  const bad = await okPreview(fake(), previewForm({ seed: '../x' }))
  expect('씨앗 형식이 틀리면 서버가 새로 만든다', /^[0-9a-f-]{36}$/.test(bad.seed), true)
  expect('후보 · 그날 자동 글 · 차단 · 태그를 한 번씩 읽는다', f.calls, { readCandidates: 1, readAutoPostedOn: 1, readActiveTagSlugs: 1, readBlocksByUser: 1 })
})
await block(async () => {
  const r = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ title: '레몬테라스에서 본 얘기' }))
  const v = r.ok && r.view.step === 'preview' && !r.view.preview.ok ? r.view.preview : null
  expect('🔴 출처 카페 이름 — 막고 위치를 보여 준다(바꿔 쓰지 않음)', v && v.issues.map((i) => [i.where, i.snippet?.hit, i.names]), [['제목', '레몬테라스', ['레몬테라스']]])
  expect('걸리면 서명 · plan 을 내주지 않는다', v !== null && !('token' in v), true)
})
await block(async () => {
  const r = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ script: JSON.stringify([{ body: '궁금하면 010-1234-5678 로 연락 주세요', replyTo: null, byAuthor: false }]) }))
  const v = r.ok && r.view.step === 'preview' && !r.view.preview.ok ? r.view.preview : null
  const i = v?.issues[0]
  // 🔴 전화번호는 검사 정본이 위치를 싣지 않는다(지우라면서 다시 보이지 않게) — 화면도 줄 번호만
  expect('대본 줄 전화번호 — 줄 번호만(번호를 다시 보이지 않음)', i && [i.where, i.snippet], ['댓글 대본 1번 줄', null])
})
await block(async () => {
  const r = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ script: JSON.stringify([{ body: `좋아요 ${'ㅋ'.repeat(25)} 정말`, replyTo: null, byAuthor: false }]) }))
  const v = r.ok && r.view.step === 'preview' && !r.view.preview.ok ? r.view.preview : null
  const i = v?.issues[0]
  expect('대본 줄 도배 — 줄 번호 · 걸린 자리 앞뒤', i && [i.where, i.snippet], ['댓글 대본 1번 줄', { before: '좋아요 ', hit: 'ㅋ'.repeat(25), after: ' 정말' }])
})
await block(async () => {
  const r = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ tags: ['menopause', 'not-a-tag'] }))
  const v = r.ok && r.view.step === 'preview' && !r.view.preview.ok ? r.view.preview : null
  expect('🔴 켜 둔 표에 없는 태그 → 막는다(회원 글쓰기와 같은 거절)', v && v.issues.map((i) => [i.where, i.names]), [['태그', ['not-a-tag']]])
})
await block(async () => {
  const r = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ script: '{"a":1}' }))
  expect('대본 모양이 틀리면 읽지 않는다', r.ok, false)
  expect('대본 줄 replyTo 가 정수가 아님 → 모양 거절', C.parseScriptJson('[{"body":"a","replyTo":"0"}]'), null)
  expect('빈 대본 = 줄 0', C.parseScriptJson(''), [])
})
await block(async () => {
  const r = await C.previewScheduleAction(fake({}, { candidates: [] }).deps, ACTOR, previewForm())
  const v = r.ok && r.view.step === 'preview' && !r.view.preview.ok ? r.view.preview : null
  expect('후보 0 → 사유를 보이고 저장할 plan 이 없다', v && v.authorReasons.map((x) => x.code), ['NO_CANDIDATES'])
})
await block(async () => {
  const r = await C.previewScheduleAction(fake({ secret: null }).deps, ACTOR, previewForm())
  expect('서명 키가 없으면 미리보기도 멈춘다', r.ok ? null : r.error, C.SCHEDULE_NO_SECRET)
})

// ─────────────────────────────────────────────────────────
console.log('\n③ 미리보기 없이 저장 → 거절 · 쓰기 0')
await block(async () => {
  const good = await okPreview(fake())
  const goodPlan = JSON.parse(good.planJson) as SchedulePlan
  const attempts: [string, FormData, string][] = [
    ['plan · 서명 없음', form({ mode: 'schedule', intent: 'save', requestKey: 'rk-x' }), C.SCHEDULE_NEED_PREVIEW],
    ['서명만 없음', saveForm({ ...good, token: '' }), C.SCHEDULE_NEED_PREVIEW],
    ['🔴 plan 을 고침(글쓴이 바꿔치기)', saveForm({ ...good, planJson: JSON.stringify({ ...goodPlan, author: { ...goodPlan.author, personaId: 'id-other' } }) }), C.SCHEDULE_NEED_PREVIEW],
    ['🔴 plan 을 고침(댓글 시각 당김)', saveForm({ ...good, planJson: JSON.stringify({ ...goodPlan, lines: goodPlan.lines.map((l) => ({ ...l, at: goodPlan.publishAt })) }) }), C.SCHEDULE_NEED_PREVIEW],
    ['발급 시각을 고침', saveForm({ ...good, issuedAt: new Date(NOW.getTime() - MIN).toISOString() }), C.SCHEDULE_NEED_PREVIEW],
  ]
  for (const [label, fd, want] of attempts) {
    const f = fake()
    const r = await C.saveScheduleAction(f.deps, ACTOR, fd)
    expect(`${label} → 거절`, r.ok ? null : r.error, want)
    expect(`${label} → 저장 0`, f.rows.length, 0)
  }
  {
    const f = fake()
    const r = await C.saveScheduleAction(f.deps, { actorUserId: 'admin-2' }, saveForm(good))
    expect('🔴 다른 관리자의 미리보기 서명 → 거절(서명이 조작자에 묶인다)', r.ok ? null : r.error, C.SCHEDULE_NEED_PREVIEW)
  }
  {
    const f = fake({}, { now: new Date(NOW.getTime() + C.SCHEDULE_PREVIEW_TTL_MS + MIN) })
    const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(good))
    expect('30분 지난 미리보기 → 다시 미리보기', r.ok ? null : r.error, C.SCHEDULE_PREVIEW_STALE)
  }
  {
    const future = new Date(NOW.getTime() + 10 * MIN).toISOString()
    const forged = { ...good, issuedAt: future, token: C.signSchedulePlan(SECRET, ACTOR.actorUserId, future, good.planJson) }
    const r = await C.saveScheduleAction(fake().deps, ACTOR, saveForm(forged))
    expect('발급 시각이 앞날 → 다시 미리보기', r.ok ? null : r.error, C.SCHEDULE_PREVIEW_STALE)
  }
  {
    // 글 시각이 지난 뒤 저장 — 서명 · 발급 시각은 맞게 만들어 「글 시각」 하나만 걸리게 한다
    const later = new Date(Date.parse(goodPlan.publishAt) + MIN)
    const issuedAt = new Date(later.getTime() - MIN).toISOString()
    const forged = { planJson: good.planJson, issuedAt, token: C.signSchedulePlan(SECRET, ACTOR.actorUserId, issuedAt, good.planJson) }
    const f = fake({}, { now: later })
    const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(forged))
    expect('글 시각이 이미 지남(저장 함수 PUBLISH_AT_PASSED) → 화면 말 「다시 미리보기」 · 저장 0', [r.ok ? null : r.error, f.rows.length], [C.SCHEDULE_PUBLISH_PASSED, 0])
    expect('화면 말이 고칠 길(다시 미리보기)을 말한다', /다시 미리보기/.test(C.SCHEDULE_PUBLISH_PASSED), true)
    // 🔴 같은 요청 키로 이미 저장된 뒤 시각이 지나 다시 온 재전송 — 「지났다」 가 아니라 이미 저장된 그 요청(성공)
    const g = fake({}, { now: later })
    const early = new Date(Date.parse(goodPlan.publishAt) - 10 * MIN).toISOString()
    g.rows.push({ plan: goodPlan, requestKey: 'rk-late', createdById: ACTOR.actorUserId, now: new Date(early) })
    const again = await C.saveScheduleAction(g.deps, ACTOR, saveForm(forged, 'rk-late'))
    expect('🔴 저장된 뒤 시각이 지난 재전송 → 성공(이미 저장됨) · 행 하나', [again.ok, g.rows.length], [true, 1])
  }
  {
    const f = fake({ readActiveTagSlugs: async () => new Set<string>() })
    const withTag = await okPreview(fake(), previewForm({ tags: ['menopause'] }))
    const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(withTag))
    expect('미리보기 뒤 태그가 꺼짐 → 저장 거절', r.ok ? null : r.error, C.SCHEDULE_TAG_UNKNOWN)
  }
  {
    const r = await C.saveScheduleAction(fake().deps, ACTOR, form({ mode: 'schedule', intent: 'save', planJson: good.planJson, issuedAt: good.issuedAt, token: good.token }))
    expect('요청 키 없음 → 거절', r.ok, false)
  }
  {
    const f = fake({ secret: null })
    const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(good))
    expect('서명 키가 없으면 저장도 멈춘다 · 쓰기 0', [r.ok ? null : r.error, f.rows.length], [C.SCHEDULE_NO_SECRET, 0])
  }
})

// ─────────────────────────────────────────────────────────
console.log('\n④ 고정값 그대로 저장(S1)')
await block(async () => {
  const p = await okPreview(fake(), previewForm({ tags: ['menopause', 'sleep'], ageBands: ['40대'], children: 'yes', work: 'yes' }))
  const plan = JSON.parse(p.planJson) as SchedulePlan
  // 🔴 미리보기 뒤 후보가 바뀌어도(글쓴이가 빠짐) 저장은 다시 고르지 않는다 — 본 그대로
  const f = fake({}, { candidates: CANDIDATES.filter((c) => c.personaId !== plan.author.personaId) })
  const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(p))
  expect('저장 성공 · doneKey = 요청 키', r.ok ? [r.view.step, r.doneKey] : r.error, ['saved', 'rk-1'])
  const row = f.rows[0]!
  expect('🔴 S1 — 저장 때 후보를 다시 읽지 않는다', f.calls.readCandidates ?? 0, 0)
  expect('🔴 저장 함수에 넘긴 plan = 미리보기 plan 그대로(글쓴이 · 시각 · 대본 · 조건 · 태그 · 본문)', row.plan, plan)
  expect('🔴 글쓴이 = 미리보기 글쓴이 · 고른 뒤 후보에서 빠져도', row.plan.author.personaId, plan.author.personaId)
  expect('대본 줄은 아직 안 씀(commentId · skipped null)', row.plan.lines.map((l: PlannedLine) => [l.commentId, l.skipped]), plan.lines.map(() => [null, null]))
  expect('글쓴이 조건 = 검사를 지난 조건', row.plan.input.criteria, { ageBands: ['40대'], children: 'yes', work: 'yes' })
  expect('만든 사람 = 세션 조작자 · 요청 키 · 저장 시각 = 서버 시계', [row.createdById, row.requestKey, row.now.toISOString()], [ACTOR.actorUserId, 'rk-1', NOW.toISOString()])
  const dup = await C.saveScheduleAction(f.deps, ACTOR, saveForm(p))
  expect('🔴 O2 — 같은 요청 키로 다시 → 성공으로 답하고 행은 하나', [dup.ok, f.rows.length], [true, 1])
})
await block(async () => {
  const img = '<p>오늘 저녁에 된장찌개를 끓였는데 다들 뭐 드세요?</p><p><img src="https://img.soransoran.com/posts/u1/a.webp"></p>'
  const blocked = await C.previewScheduleAction(fake().deps, ACTOR, previewForm({ content: img }))
  const bv = blocked.ok && blocked.view.step === 'preview' && !blocked.view.preview.ok ? blocked.view.preview : null
  expect('사진 있는데 권리 확인 없음 → 미리보기에서 막힘', bv && bv.issues.map((i) => i.where), ['사진'])
  const p = await okPreview(fake(), previewForm({ content: img, photoRights: 'yes' }))
  const f = fake()
  await C.saveScheduleAction(f.deps, ACTOR, saveForm(p, 'rk-img'))
  expect('사진 있음 + 확인 → plan 에 사진 있음 표시 · 저장 시각 넘김(권리 시각은 저장 함수가 이 값으로)', [f.rows[0]?.plan.input.hasImage, f.rows[0]?.now.toISOString()], [true, NOW.toISOString()])
})
await block(async () => {
  const p = await okPreview(fake())
  const f = fake({ insertSchedule: async () => ({ kind: 'error', message: '예약을 저장하지 못했습니다.' }) })
  const r = await C.saveScheduleAction(f.deps, ACTOR, saveForm(p))
  expect('저장 함수가 실패를 돌려주면 성공이라 말하지 않는다', [r.ok, r.ok ? null : r.error, 'doneKey' in r], [false, '예약을 저장하지 못했습니다.', false])
})

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 취소 전이 — 예정에서만 · 비교 후 바꾸기')
await block(async () => {
  const f = fake()
  f.status.set('a', 'SCHEDULED')
  const r = await C.cancelScheduleAction(f.deps, ACTOR, form({ id: 'a' }))
  expect('예정 → 취소', [r.ok, f.status.get('a')], [true, 'CANCELLED'])
  for (const s of ['DONE', 'CANCELLED', 'FAILED'] as const) {
    const g = fake()
    g.status.set('b', s)
    const x = await C.cancelScheduleAction(g.deps, ACTOR, form({ id: 'b' }))
    expect(`🔴 ${s} → 거절 · 바꾸기 시도 0`, [x.ok, g.calls.markCancelled ?? 0, g.status.get('b')], [false, 0, s])
  }
  const raced = fake({}, { casWins: false })
  raced.status.set('c', 'SCHEDULED')
  const y = await C.cancelScheduleAction(raced.deps, ACTOR, form({ id: 'c' }))
  expect('🔴 실행기와 겹쳐 비교 후 바꾸기에서 짐 → 거절(성공이라 말하지 않음)', y.ok, false)
  const none = await C.cancelScheduleAction(fake().deps, ACTOR, form({ id: 'zz' }))
  expect('없는 예약 → 거절', none.ok, false)
  const empty = await C.cancelScheduleAction(fake().deps, ACTOR, form({}))
  expect('id 없음 → 거절', empty.ok, false)
})

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 입구 · 화면 소스 계약')
await block(async () => {
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const act = strip(readFileSync(actionFile, 'utf8'))
  expect('입구 — mode=schedule · schedule-cancel 갈래가 입구 안에',
    [/if \(mode === 'schedule'\) return scheduleOperatorThread\(prev, formData\)/.test(act), /if \(mode === 'schedule-cancel'\) return cancelOperatorSchedule\(prev, formData\)/.test(act)], [true, true])
  const body = (name: string): string => {
    const at = act.indexOf(`async function ${name}(`)
    return at < 0 ? '' : act.slice(at, act.indexOf('\n}\n', at))
  }
  for (const name of ['scheduleOperatorThread', 'cancelOperatorSchedule']) {
    expect(`🔴 ${name} — 첫 문장이 관리자 확인 · 없으면 거절`, /\{\s*const actor = await requireActor\(\)\s*if \(actor === null\) return \{ \.\.\.DENIED/.test(body(name)), true)
  }
  expect('🔴 몸에 넘기는 조작자 = 세션에서 얻은 actor(폼 값 아님)',
    (body('scheduleOperatorThread').match(/Action\(scheduleDeps\(\), actor, formData\)/g) ?? []).length + (body('cancelOperatorSchedule').match(/Action\(scheduleDeps\(\), actor, formData\)/g) ?? []).length, 3)
  expect('🔴 intent 는 preview · save 둘뿐 — 모르면 쓰지 않는다', /if \(intent === 'preview'\)[\s\S]*if \(intent === 'save'\)[\s\S]*return \{ error:/.test(body('scheduleOperatorThread')), true)
  expect('🔴 예약 몸은 export 를 늘리지 않는다(입구 하나 · L3)', [...act.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]).sort(),
    ['createOperatorContent', 'deleteOperatorComment', 'deleteOperatorPost', 'updateOperatorComment', 'updateOperatorPost'])

  const formSrc = strip(readFileSync(process.env.OPERATOR_SCHEDULE_FORM_FILE ?? join(ROOT, 'src/components/admin/OperatorScheduleForm.tsx'), 'utf8'))
  const listSrc = strip(readFileSync(join(ROOT, 'src/components/admin/OperatorScheduleList.tsx'), 'utf8'))
  for (const [name, src] of [['입력 화면', formSrc], ['목록 화면', listSrc]] as const) {
    const valueImports = [...src.matchAll(/import\s+(?!type\b)(?:[\w*\s,]*\{[^}]*\}|[\w*\s,]+?)\s*from '@\/lib\/(operator-schedule(?:-compose)?|queries\/operator-schedule)'/g)].map((m) => m[1])
    expect(`🔴 ${name} — 서버 전용 핵심 · 조회는 import type 만`, valueImports, [])
    expect(`${name} — 입구 하나(createOperatorContent)만 부른다`, [...src.matchAll(/from '@\/lib\/actions\/operator-compose'/g)].length, 1)
    expect(`${name} — hex 색 0`, /#[0-9a-fA-F]{3,8}\b/.test(src.replace(/#\{|`#\$\{|'#'/g, '')), false)
  }
  expect('🔴 저장 폼은 미리보기 통과 · 입력이 그대로일 때만 그린다(S1)', /\{preview\.ok && !stale \? \(\s*<form action=\{saveAction\}/.test(formSrc), true)
  expect('저장 폼이 보내는 값 = mode · intent · requestKey · planJson · issuedAt · token',
    [...(formSrc.slice(formSrc.indexOf('<form action={saveAction}'), formSrc.indexOf('<SaveSubmit')).matchAll(/name="(\w+)"/g))].map((m) => m[1]).sort(),
    ['intent', 'issuedAt', 'mode', 'planJson', 'requestKey', 'token'])
  expect('취소 폼 — 확인창 · mode=schedule-cancel', /window\.confirm\(/.test(listSrc) && /name="mode" value="schedule-cancel"/.test(listSrc), true)
  expect('취소 버튼 — 채우지 않은 위험 버튼(danger 외곽선)', /adminButtonClass\('danger'\)/.test(listSrc), true)
  const words = /시니어|어르신|노인|실버/
  expect('🔴 금지어(시니어 · 어르신 · 노인 · 실버) 0', [formSrc, listSrc, readFileSync(modulePath, 'utf8')].some((s) => words.test(s)), false)
})

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
if (fail > 0) process.exit(1)
