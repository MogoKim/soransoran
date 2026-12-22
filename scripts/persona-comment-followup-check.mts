#!/usr/bin/env tsx
/**
 * 글당 Persona 추가 댓글(첫 댓글 뒤 0~9건) 검사 — 🔴 DB · provider · 네트워크 · env 파일 · launchd 없음
 *
 *   npx tsx scripts/persona-comment-followup-check.mts
 *
 * 무엇을 잠그나
 *   ① 스위치 기본 OFF · 오타로 켜지지 않는다
 *   ② fixture 시나리오(scripts/fixtures/persona-comment-followup) — GO · WAIT · STOP · BLOCK
 *   ③ 회차 판정 — kill switch · 첫 댓글 양보 · 공유 장부의 첫 댓글 몫 · 상한 · 모르면 0
 *   ④ 24시간 시뮬레이션 불변식 — 글당 ≤10 · 일반 Persona 반복 0 · 글쓴이 답글 ≤3 · 시간차 · 실회원 댓글 수로 줄지 않음 ·
 *      추가 댓글마다 그때 미해결이던 hook 하나를 소비 · 근거 없는 글은 0 · 글 id 무관 · 같은 입력 같은 결과
 *   ③ profile — 주입 없음·후보·손상·단계 불일치 → 0 · D100 profile 은 40건에 묶이지 않는다
 *   ⑤ 실제 소비자 접점 — #707 정본(`personaCommentProvenanceOf` · `FOLLOWUP_LANE_*` · `judgeConversationAudit`)을
 *      그대로 쓰는가 · 대화 감사 FAIL/판독 불가 → 추가 댓글 0 · 첫 댓글 경로는 이 모듈을 보지 않는다
 *      깨진 출처로도 보지 않는다 · bootstrap-auto 상한 1 이 활성화 선행조건임을 실행으로 드러낸다
 *   ⑥ 본문 중복 · Queue 도장
 *   ⑫-2 활동 시간 — 새 사람 자리만 카드 activeHours(KST [시작, 끝))로 거른다 · null 통과 · 글쓴이 자리 무시 · 씨앗 불변
 *   ⑱ 실회원 대화(C-1) — Persona 에게 온 말에는 그 Persona · 글에 바로 단 말에는 글쓴 Persona 가 답 · 마감은 그 댓글 시각 · 차단 · 실회원끼리 · 감사 · 정체 물음 ·
 *      답 간격은 그 말 시각에서도 · 위기 신호 말에는 답하지 않음(유료 호출 전 · 알림 한 번) · 관측 줄
 *
 * 🔴 변이 시험(`persona-comment-followup-mutation.mts`)이 `FOLLOWUP_MODULE` 로 변이 모듈을 주입한다.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as FollowupModule from '../src/lib/persona-comment-followup'
import { REAL_REACTION_SHARE, type ReactionType } from '../src/lib/persona-reaction-roles'
import { runPaidCountOf } from '../src/lib/llm-ledger'
import type { AttemptEntry } from '../src/lib/persona-comment-attempt-policy'
import { PLAN_MIN_GAP_MS, planSlotAt, slotDueAtMs, threadPlanOf, threadSizeOf, unitOf, type ThreadPlan } from '../src/lib/persona-thread-plan'
import {
  MEMBER_POST_SOURCE, PLAN_RUNNER_TICK_MS, THREAD_DEADLINE_MS, THREAD_PLAN_MAX, THREAD_SIZE_CAP, type ThreadSource,
} from '../src/lib/persona-thread-target'
import {
  FOLLOWUP_LANE_ACTIVITY_DECIDED_BY, FOLLOWUP_LANE_DECIDED_BY, commentProvenanceOf, judgeConversationAudit,
  personaCommentProvenanceOf, type CommentLinkFacts, type EvidencePost,
} from '../src/lib/stage-evidence'
import { AUTO_LANE_ACTIVITY_DECIDED_BY, AUTO_LANE_DECIDED_BY } from '../src/lib/persona-comment-auto-lane'
import { toGateInput, toPromptPost } from './lib/persona-comment-bridge'
import { IDENTITY_QUESTION_LINE, buildPrompt } from './lib/persona-prompt'
import { checkCommentCandidate } from './lib/persona-comment-candidate.mjs'
import { judgeExperienceGrounding } from '../src/lib/persona-experience-grounding'
import { hasSpouseStrain } from '../src/lib/persona-life-facts'
import { selfFactsOf } from '../src/lib/persona-comment-input'
import { sourceTextsOf } from './lib/persona-comment-targets'
import type { CommentInput } from '../src/lib/persona-comment-input'
import { decisionStageEnv } from '../src/lib/scale-runtime'
import { kstDateString } from '../src/lib/release-canary'
import { conversationAuditDatesOf, followupEligibleFor } from './lib/persona-comment-followup-run.mjs'
import { COMMENT_CONSUMER_BY, COMMENT_RUNNER_MAX_GAP_MINUTES, renderCommentRunnerPlist } from './lib/persona-comment-runner-template'
import { DECISION_CONSUMERS } from '../src/lib/stage-decision-store'
import { PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX, PERSONA_COMMENTS_PER_POST_MAX } from '../src/lib/persona-target-rules'
import { activeHoursOf, measureActiveHours, validateRhythm } from './persona-voice-profile.mjs'
import { makeCrisisNotify } from './lib/crisis-alert.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const modulePath = process.env.FOLLOWUP_MODULE ?? join(here, '../src/lib/persona-comment-followup.ts')
const M = (await import(modulePath)) as typeof FollowupModule

let failures = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const MIN = 60_000
const T0 = Date.parse('2026-10-13T00:00:00Z')

// 🔴 글 id 가 그 글의 대화 계획을 정한다. 시나리오는 계획이 큰 고정 id 하나로 돈다(원천 10 · 공개 T0) —
//    계획 10건 · 2번 글쓴이 답글 · 3~5번 글에 답(3번 모양 = 부드러운 다른 의견) · 6번 글쓴이 답글 · 7~8번 글에 답 · 9~10번 다른 사람 답글 ·
//    자리 목표 시각은 모두 공개 뒤 5시간 안 (⑭ 가 이 모양을 잠근다 — 크기를 분포에서 뽑게 된 뒤(리듬 3판) 이 모양인 id 로 바꿨다)
const FX_POST = 'post-fx-18427710'

type FxComment = {
  id: string; atMin: number; parent?: string; origin: 'PERSONA' | 'MEMBER' | 'GUEST'
  persona?: string; member?: string
  provenance?: 'auto' | 'followup' | 'none' | 'broken'; reported?: boolean; deleted?: boolean
}
type FxScenario = {
  name: string; nowMin: number
  post: { externalSend?: boolean; hasOpenQueue?: boolean; author?: string | null; writer?: string; blocks?: Record<string, string[]> }
  comments: FxComment[]
  expect: { verdict: string; ordinal?: number; targetKind?: 'post' | 'reply'; targetId?: string; reasonIncludes?: string }
}

const rowOf = (postId: string, c: FxComment): FollowupModule.FollowupCommentRow => ({
  id: c.id, postId, parentId: c.parent ?? null, createdAt: new Date(T0 + c.atMin * MIN),
  isDeleted: c.deleted === true,
  authorId: c.origin === 'MEMBER' ? (c.member ?? 'u-x') : null,
  commentOrigin: c.origin, personaId: c.origin === 'PERSONA' ? (c.persona ?? null) : null, operatorWriterId: null,
  reported: c.reported ?? false,
  provenance: c.origin === 'PERSONA' ? (c.provenance ?? null) : null,
})

/**
 * 🔴 시나리오 글의 원천 댓글 수 — 10(시나리오 글 `FX_POST` 의 계획 크기 10 · 시나리오 파일이 그 크기를 전제한다).
 *    계획 크기는 이것 하나로 정해진다(`threadSizeOf`). 다른 크기가 필요한 시나리오는 셋째 인자로 준다
 */
const FX_SOURCE_COMMENTS = 10
const factsOf = (postId: string, s: Pick<FxScenario, 'post' | 'comments'>, sourceComments: ThreadSource = FX_SOURCE_COMMENTS): FollowupModule.FollowupPostFacts => ({
  postId, publishedAtMs: T0, postStatus: 'PUBLISHED',
  // author: null = 실회원 글(C-2) · writer = 글쓴 회원(실회원 글이면 그 회원 · 아니면 Persona 의 사용자)
  authorPersonaId: s.post.author === undefined ? 'pA' : s.post.author,
  postAuthorId: s.post.writer ?? 'u-writer',
  externalSendAllowed: s.post.externalSend ?? true,
  memberBlocks: new Map(Object.entries(s.post.blocks ?? {}).map(([m, ps]) => [m, new Set(ps)])),
  comments: s.comments.map((c) => rowOf(postId, c)),
  hasOpenQueue: s.post.hasOpenQueue ?? false,
  sourceComments,
})

// ═════════ ① 스위치 ═════════
check('① 미설정 → OFF', M.readFollowupSwitch({}).enabled === false)
for (const v of ['1', 'true', 'ON', 'On', 'yes', 'enabled', ' on2']) {
  check(`① ${JSON.stringify(v)} → OFF`, M.readFollowupSwitch({ [M.FOLLOWUP_SWITCH_ENV]: v }).enabled === false)
}
check('① 정확히 on → ON', M.readFollowupSwitch({ [M.FOLLOWUP_SWITCH_ENV]: 'on' }).enabled === true)
check('① 🔴 구조 상한(20 · 실회원 답 자리 · 감사)과 계획 최대(12)는 다른 값 — 원천이 아무리 커도 계획은 원천을 따르지 않는다(분포 1~12)',
  M.FOLLOWUP_TOTAL_PER_POST_MAX === PERSONA_COMMENTS_PER_POST_MAX && PERSONA_COMMENTS_PER_POST_MAX === THREAD_SIZE_CAP && THREAD_SIZE_CAP === 20
  && THREAD_PLAN_MAX === 12 && threadSizeOf('cap-post', Number.MAX_SAFE_INTEGER) === threadSizeOf('cap-post', 0)
  && threadSizeOf('cap-post', Number.MAX_SAFE_INTEGER) <= THREAD_PLAN_MAX, `구조 상한 ${THREAD_SIZE_CAP} · 계획 최대 ${THREAD_PLAN_MAX}`)
check('① 🔴 대화 마감 = 계획 마감 하나(생성 · 발행) · 시도 기억에는 글 공개 뒤 상한이 없다(답 자리 마감은 그 댓글 시각에서)',
  M.FOLLOWUP_POST_AGE_MAX_MS === THREAD_DEADLINE_MS && M.FOLLOWUP_ATTEMPT_LANE.attemptWindowMs === Number.POSITIVE_INFINITY)
{
  const p = M.partitionFollowupSourceContexts([
    { postId: 'good-1', operational: true, reason: '운영 문맥' },
    { postId: 'unknown-1', operational: null, reason: '원문 판독 불가' },
    { postId: 'good-2', operational: false, reason: '일반 문맥' },
  ])
  check('① 한 글의 출처 문맥 null은 그 글만 막고 정상 글 2건은 계속',
    p.blocked.length === 1 && p.blocked[0]?.postId === 'unknown-1'
    && p.runnablePostIds.join(',') === 'good-1,good-2')
}

// ═════════ ② fixture 시나리오 ═════════
type FxProfiles = {
  approved: Record<string, unknown>; approvedD100: Record<string, unknown>
  broken: { name: string; runtimeStage: string | null; profile?: unknown; patch?: Record<string, unknown> }[]
}
const fx = JSON.parse(readFileSync(join(here, 'fixtures/persona-comment-followup/scenarios.json'), 'utf-8')) as { scenarios: FxScenario[]; profiles: FxProfiles; firstCommentPrompt: { sha256: string } }
check('② fixture 시나리오가 있다', fx.scenarios.length >= 20, `${fx.scenarios.length}건`)
for (const s of fx.scenarios) {
  const postId = FX_POST
  const v = M.judgeFollowupPost(factsOf(postId, s), T0 + s.nowMin * MIN)
  const e = s.expect
  let ok = v.verdict === e.verdict
  if (ok && e.reasonIncludes !== undefined) ok = v.reason.includes(e.reasonIncludes)
  if (ok && v.verdict === 'GO') {
    if (e.ordinal !== undefined) ok = v.ordinal === e.ordinal
    if (ok && e.targetKind !== undefined) ok = v.target.kind === e.targetKind
    if (ok && e.targetId !== undefined) ok = v.target.kind === 'reply' && v.target.commentId === e.targetId
    if (ok) ok = v.key === M.followupKeyOf(postId, v.ordinal)
    // 🔴 GO 의 제외 목록에는 글쓴이와 이미 단 Persona 가 전부 있다
    if (ok) {
      const must = new Set([s.post.author ?? 'pA', ...s.comments.filter((c) => c.origin === 'PERSONA' && c.persona).map((c) => c.persona as string)])
      ok = [...must].every((p) => v.excludePersonaIds.includes(p))
    }
  }
  check(`② ${s.name}`, ok, `${v.verdict} · ${v.reason}`)
}

/** 🔴 삭제 뒤 live 수가 줄어도 followup 멱등 순번은 재사용하지 않는다. */
{
  const base = factsOf(FX_POST, fx.scenarios[0]!)
  const first = base.comments[0]!
  const deletedSecond: FollowupModule.FollowupCommentRow = {
    ...first, id: 'deleted-f2', parentId: first.id, personaId: 'pDeleted',
    createdAt: new Date(T0 + 60 * MIN), isDeleted: true, provenance: 'followup',
  }
  const liveThird: FollowupModule.FollowupCommentRow = {
    ...first, id: 'live-f3', parentId: first.id, personaId: 'pLive',
    createdAt: new Date(T0 + 100 * MIN), isDeleted: false, provenance: 'followup',
  }
  const v = M.judgeFollowupPost({ ...base, comments: [first, deletedSecond, liveThird] }, T0 + 200 * MIN)
  check('② 🔴 삭제 이력을 포함한 다음 순번은 4 — live 순번 3 재사용 금지',
    v.verdict === 'GO' && v.ordinal === 4 && v.key === M.followupKeyOf(FX_POST, 4),
    v.verdict === 'GO' ? `ordinal=${v.ordinal}` : `${v.verdict} · ${v.reason}`)
  const beyond = M.FOLLOWUP_TOTAL_PER_POST_MAX + 1
  check(`② 🔴 사건 순번 ${beyond}도 유효 — 구조 상한과 멱등 순번을 섞지 않는다`,
    M.verifyStamp(
      { v: M.FOLLOWUP_STAMP_VERSION, postId: FX_POST, ordinal: beyond, parentCommentId: first.id, hook: 'question' },
      { postId: FX_POST, dedupKey: M.followupKeyOf(FX_POST, beyond) },
    ).ok)
}

// ═════════ ③ 회차 판정 ═════════
const baseTick: FollowupModule.FollowupTickFacts = {
  switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', killSwitchOff: true,
  pendingFirstComments: 0, profile: fx.profiles.approved, runtimeStage: 'd10',
  followupsToday: 0, followupUsdToday: 0, commentLedgerRemainingUsd: 0.2, firstCommentReserveUsd: 0.02,
  perCallReserveUsd: 0.001, conversationAudit: { verdict: 'PASS', codes: [], counts: {} },
}
const tick = (over: Partial<FollowupModule.FollowupTickFacts>) => M.judgeFollowupTick({ ...baseTick, ...over })
check('③ 승인 profile(d10) → 회차 상한 3', tick({}).allowed === 3)
check('③ 스위치 OFF → 0', tick({ switch: M.readFollowupSwitch({}) }).allowed === 0)
check('③ 댓글 단계 shadow → 0', tick({ commentStage: 'shadow' }).allowed === 0)
check('③ 댓글 단계 organic → 0 (이 판은 무인 레인 위에서만)', tick({ commentStage: 'organic' }).allowed === 0)
check('③ kill switch 켜짐 → 0', tick({ killSwitchOff: false }).allowed === 0)
check('③ kill switch 모름 → 0', tick({ killSwitchOff: null }).allowed === 0)
check('③ 첫 댓글 대기 1편 → 0 (첫 댓글에 양보)', tick({ pendingFirstComments: 1 }).allowed === 0)
check('③ 첫 댓글 대기 수 모름 → 0', tick({ pendingFirstComments: null }).allowed === 0)
check('③ 오늘 수 모름 → 0', tick({ followupsToday: null }).allowed === 0)
check('③ 하루 건수 소진 → 0', tick({ followupsToday: 40 }).allowed === 0)
check('③ 하루 건수 잔량 1 → 1', tick({ followupsToday: 39 }).allowed === 1)
check('③ 자기 USD 몫 소진 → 0', tick({ followupUsdToday: 0.08 }).allowed === 0)
check('③ 🔴 공유 장부 잔량이 첫 댓글 몫뿐 → 0',
  tick({ commentLedgerRemainingUsd: 0.02, firstCommentReserveUsd: 0.02 }).allowed === 0)
check('③ 공유 장부에서 첫 댓글 몫을 뺀 잔량 0.0025 → 2',
  tick({ commentLedgerRemainingUsd: 0.0225, firstCommentReserveUsd: 0.02 }).allowed === 2)
// 🔴 하루 건수 상한(500)은 없다(2026-12-10) — 회차는 profile · 돈만 본다. 첫 댓글 돈 몫을 모르면 추가 댓글 0(첫 댓글은 그대로)
check('③ 🔴 첫 댓글 돈 몫 모름 → 0', tick({ firstCommentReserveUsd: null }).allowed === 0)
check('③ 🔴 하루 건수 상한 줄이 판정 문장에 없다(회차 · 건수 잔량 · 비용만)',
  !tick({}).detail.includes('하루 잔량') && !tick({}).detail.includes('추가 상한'), tick({}).detail)
check('③ 비용 값 NaN → 0', tick({ commentLedgerRemainingUsd: Number.NaN }).allowed === 0)
check('③ 예약액 0 → 0', tick({ perCallReserveUsd: 0 }).allowed === 0)
// ── profile 주입 · 손상 ──
for (const b of fx.profiles.broken) {
  const profile = b.patch !== undefined ? { ...fx.profiles.approved, ...b.patch } : b.profile
  const v = M.validateFollowupProfile(profile, b.runtimeStage)
  check(`③ 🔴 profile ${b.name} → 0건`, !v.ok && tick({ profile, runtimeStage: b.runtimeStage }).allowed === 0, v.ok ? '통과해 버렸다' : v.reason)
}
{
  const common = { ...fx.profiles.approved, stage: M.FOLLOWUP_PROFILE_ALL_STAGES }
  check('③ 운영 공통 profile 은 d5·d10·d20 모두 같은 관문을 통과',
    ['d5', 'd10', 'd20'].every((stage) => M.validateFollowupProfile(common, stage).ok))
  check('③ 단계 전용 D10 profile 은 d5에서 계속 차단', !M.validateFollowupProfile(fx.profiles.approved, 'd5').ok)
}
{
  // 🔴 D100 은 40건·$0.08 에 묶이지 않는다 — 승인된 D100 profile 이 정한다
  const d100 = (over: Partial<FollowupModule.FollowupTickFacts>) => tick({
    profile: fx.profiles.approvedD100, runtimeStage: 'd100', commentLedgerRemainingUsd: 2, firstCommentReserveUsd: 0.1, ...over,
  })
  check('③ D100 승인 profile → 회차 20', d100({}).allowed === 20, d100({}).detail)
  check('③ D100 승인 profile → 오늘 41번째도 허용(40 고정 아님)', d100({ followupsToday: 40, followupUsdToday: 0.04 }).allowed === 20)
  check('③ D100 profile 을 D10 날에 주입 → 0', tick({ profile: fx.profiles.approvedD100, runtimeStage: 'd10' }).allowed === 0)
  check('③ 🔴 D100 이어도 첫 댓글 대기 → 0', d100({ pendingFirstComments: 2 }).allowed === 0)
  check('③ 🔴 D100 이어도 공유 장부 잔량 = 첫 댓글 몫 → 0', d100({ commentLedgerRemainingUsd: 0.1 }).allowed === 0)
  check('③ D100 하루 건수 300 소진 → 0', d100({ followupsToday: 300 }).allowed === 0)
}

// ═════════ ④ 24시간 시뮬레이션 ═════════
const PERSONAS = Array.from({ length: 30 }, (_, i) => `p${String(i).padStart(2, '0')}`)
type SimResult = { perPost: Map<string, FollowupModule.FollowupCommentRow[]>; violations: string[]; trace: string }

function simulate(opts: {
  posts: number; salt: string; members?: (postId: string) => number; profile?: Record<string, unknown>; stage?: string
  /** 공개 시각 — 기본 T0 */
  at?: number
  /** 글의 원천 댓글 수 — 기본 2~10(글 id 씨앗 · 글마다 다르다) */
  source?: (postId: string) => number | null
}): SimResult {
  // 🔴 이 시뮬레이션의 모든 시각은 공개 시각 P0 기준이다 — 계획은 글의 원천 댓글 수로 센다(판정과 같은 값)
  const P0 = opts.at ?? T0
  const sourceOf = (postId: string): number | null => opts.source?.(postId) ?? 2 + Math.floor(M.unitOf('sim-source', postId) * 9)
  const profile = opts.profile ?? fx.profiles.approved
  const stage = opts.stage ?? 'd10'
  const perPersonaMax = profile.perPersonaDailyMax as number
  const runMax = profile.runMax as number
  const violations: string[] = []
  const perPost = new Map<string, FollowupModule.FollowupCommentRow[]>()
  const author = new Map<string, string>()
  const trace: string[] = []
  for (let i = 0; i < opts.posts; i++) {
    const postId = `sim-${opts.salt}-${i}`
    const a = PERSONAS[Math.floor(M.unitOf('sim-author', postId) * PERSONAS.length)]!
    author.set(postId, a)
    const rows: FollowupModule.FollowupCommentRow[] = []
    const members = opts.members?.(postId) ?? 0
    for (let m = 0; m < members; m++) {
      rows.push({
        id: `${postId}-m${m}`, postId, parentId: null, createdAt: new Date(P0 + (2 + m) * MIN), isDeleted: false,
        authorId: `u${m}`, commentOrigin: 'MEMBER', personaId: null, operatorWriterId: null,
        reported: false, provenance: null,
      })
    }
    // 첫 댓글 — 자동 레인이 10~50분에 단다
    const first = PERSONAS.find((p) => p !== a && M.unitOf('sim-first', postId, p) < 0.2) ?? PERSONAS.find((p) => p !== a)!
    rows.push({
      id: `${postId}-c1`, postId, parentId: null, createdAt: new Date(P0 + (10 + Math.floor(M.unitOf('sim-first-at', postId) * 40)) * MIN),
      isDeleted: false, authorId: null, commentOrigin: 'PERSONA', personaId: first, operatorWriterId: null,
      reported: false, provenance: 'auto',
    })
    perPost.set(postId, rows)
  }
  const followupsByPersona = new Map<string, number>()
  let followupsToday = 0
  for (let t = 60; t <= 26 * 60; t += 15) {
    const nowMs = P0 + t * MIN
    const allowed = M.judgeFollowupTick({
      ...baseTick, profile, runtimeStage: stage, followupsToday, followupUsdToday: followupsToday * 0.001,
      commentLedgerRemainingUsd: 5, firstCommentReserveUsd: 0.02,
    }).allowed
    let used = 0
    const goPosts = new Set<string>()
    const ready: { postId: string; go: Extract<FollowupModule.FollowupPostVerdict, { verdict: 'GO' }> }[] = []
    for (const [postId, rows] of perPost) {
      const v = M.judgeFollowupPost({
        postId, publishedAtMs: P0, postStatus: 'PUBLISHED', authorPersonaId: author.get(postId)!, postAuthorId: `u-${author.get(postId)!}`, externalSendAllowed: true, memberBlocks: new Map(),
        comments: rows, hasOpenQueue: false, sourceComments: sourceOf(postId),
      }, nowMs)
      if (v.verdict === 'GO') ready.push({ postId, go: v })
    }
    for (const { postId, go: v } of M.orderFollowupGo(ready)) {
      if (used >= allowed) break
      const rows = perPost.get(postId)!
      if (goPosts.has(postId)) violations.push(`${postId} 한 회차 두 건`)
      // 🔴 자리 · 사람은 운영과 같은 함수로 고른다 — 계획이 먼저 서 보라고 한 자리부터
      const picked = M.pickFollowupSeat({
        go: v, postId, perPersonaDailyMax: perPersonaMax,
        candidates: PERSONAS.map((p) => ({ personaId: p, eligible: true, followupsToday: followupsByPersona.get(p) ?? 0 })),
        prepare: (seatGo) => ({ ok: true as const, value: seatGo }),
      })
      if (!picked.ok) continue
      const seat = picked.value
      const pick = { personaId: picked.personaId }
      if (seat.target.kind === 'reply') {
        const tid = seat.target.commentId
        if (!rows.some((x) => x.id === tid)) violations.push(`${postId} 없는 대상`)
        if (rows.some((x) => x.parentId === tid)) violations.push(`${postId} 이미 답한 대상 재소비`)
      }
      goPosts.add(postId)
      used++
      followupsToday++
      followupsByPersona.set(pick.personaId, (followupsByPersona.get(pick.personaId) ?? 0) + 1)
      const id = `${postId}-c${v.ordinal}`
      if (v.key !== M.followupKeyOf(postId, v.ordinal)) violations.push(`${postId} 멱등 열쇠 불일치`)
      rows.push({
        id, postId, parentId: seat.target.kind === 'reply' ? seat.target.commentId : null, createdAt: new Date(nowMs),
        isDeleted: false, authorId: null, commentOrigin: 'PERSONA', personaId: pick.personaId, operatorWriterId: null,
        reported: false, provenance: 'followup',
      })
      if (seat.speaker.kind !== 'other' && pick.personaId !== seat.speaker.personaId) violations.push(`${postId} 정해진 사람의 자리에 다른 Persona`)
      trace.push(`${t}:${id}:${pick.personaId}`)
    }
    if (used > runMax) violations.push(`회차 ${t} 에 ${used}건`)
  }
  // 불변식
  for (const [postId, rows] of perPost) {
    const persona = rows.filter((r) => r.commentOrigin === 'PERSONA').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    if (persona.length > M.FOLLOWUP_TOTAL_PER_POST_MAX) violations.push(`${postId} Persona ${persona.length}건`)
    // 실사용자에게 단 답은 계획이 닫혀도 선다(답 자리는 계획 밖 · C-1) — 계획 상한은 답이 아닌 Persona 댓글로 잰다
    const planned = persona.filter((r) => {
      const parent = r.parentId === null ? undefined : rows.find((x) => x.id === r.parentId)
      return !(parent !== undefined && (parent.commentOrigin === 'MEMBER' || parent.commentOrigin === 'GUEST'))
    })
    if (planned.length > threadSizeOf(postId, sourceOf(postId))) violations.push(`${postId} 계획 ${threadSizeOf(postId, sourceOf(postId))}건을 넘겼다`)
    // 🔴 글쓴이 아닌 사람은 두 번까지 — 두 번째는 답글이다(새 댓글을 또 달지 않는다)
    for (const who of new Set(persona.filter((r) => r.personaId !== author.get(postId)).map((r) => r.personaId))) {
      const mine = persona.filter((r) => r.personaId === who)
      if (mine.length > 2 || mine.filter((r) => r.parentId === null).length > 1) violations.push(`${postId} ${who} 반복`)
    }
    // 🔴 글쓴이만 서로 다른 대화 대상에 답글로 최대 세 번까지 반복할 수 있다.
    const own = persona.filter((r) => r.personaId === author.get(postId))
    if (own.length > PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX
      || own.some((r) => r.parentId === null || r.provenance !== 'followup')) violations.push(`${postId} 자기 글 댓글`)
    for (let k = 1; k < persona.length; k++) {
      if (persona[k]!.createdAt.getTime() - persona[k - 1]!.createdAt.getTime() < M.FOLLOWUP_MIN_GAP_MS) violations.push(`${postId} 시간차 미달`)
      if (persona[k]!.createdAt.getTime() - P0 > M.FOLLOWUP_POST_AGE_MAX_MS) violations.push(`${postId} 식은 글에 이음`)
    }
    for (const r of persona) {
      if (r.parentId === null) continue
      const parent = rows.find((x) => x.id === r.parentId)
      const grand = parent?.parentId == null ? undefined : rows.find((x) => x.id === parent.parentId)
      if (parent === undefined) violations.push(`${postId} 고아 답글`)
      // 🔴 실사용자 댓글에 답했다면 그 댓글은 이 Persona 에게 온 말이어야 한다(C-1) —
      //    Persona 댓글에 단 말이면 그 Persona, 글에 바로 단 말(최상위)이면 글쓴 Persona(2026-12-16)
      else if (parent.commentOrigin !== 'PERSONA'
        && grand?.personaId !== r.personaId
        && !(parent.parentId == null && r.personaId === author.get(postId))) violations.push(`${postId} Persona 에게 오지 않은 실회원 댓글에 답함`)
      else if (parent.personaId === r.personaId) violations.push(`${postId} 자기 댓글에 답함`)
    }
  }
  for (const [p, n] of followupsByPersona) if (n > perPersonaMax) violations.push(`${p} 하루 ${n}건`)
  return { perPost, violations, trace: trace.join('|') }
}

{
  const a = simulate({ posts: 10, salt: 'd10' })
  check('④ D10 24시간 불변식 위반 0', a.violations.length === 0, a.violations.slice(0, 3).join(' · '))
  const b = simulate({ posts: 10, salt: 'd10' })
  check('④ 같은 입력 → 같은 결과(멱등 · 결정적)', a.trace === b.trace && a.trace.length > 0)
  const counts = [...a.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA').length)
  check(`④ D10 글마다 Persona 1~${THREAD_PLAN_MAX}건(계획 최대)`, counts.every((n) => n >= 1 && n <= THREAD_PLAN_MAX), counts.join(','))
  check('④ D10 모든 글을 같은 수로 맞추지 않는다', new Set(counts).size > 1, counts.join(','))

  // 🔴 상한이 묶이지 않으면 글마다 계획을 다 채운다 — 막다른 길이 없다
  const sizes = [...a.perPost.keys()].map((id) => threadSizeOf(id, 2 + Math.floor(M.unitOf('sim-source', id) * 9)))
  const planned = sizes.reduce((x, n) => x + n - 1, 0)
  const got = counts.reduce((x, n) => x + n - 1, 0)
  check('④ 🔴 D10 — 계획을 넘지 않고, 하루 상한(40)이 닿는 데까지 채운다',
    counts.every((n, i) => n <= sizes[i]!) && got === Math.min(planned, fx.profiles.approved.dailyCount as number), `실제 ${counts.join(',')} · 계획 ${sizes.join(',')}`)
  const roomy = simulate({ posts: 10, salt: 'd10', profile: fx.profiles.approvedD100, stage: 'd100' })
  const roomyCounts = [...roomy.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA').length)
  check('④ 🔴 상한이 남으면 모든 글이 자기 계획을 다 채운다 — 막다른 길이 없다',
    roomy.violations.length === 0 && roomyCounts.every((n, i) => n === sizes[i]), `실제 ${roomyCounts.join(',')} · 계획 ${sizes.join(',')}`)
  const others = [...roomy.perPost.entries()].map(([id, rows]) => new Set(rows.filter((r) => r.commentOrigin === 'PERSONA').map((r) => r.personaId)).size
    - (rows.some((r) => r.personaId === PERSONAS[Math.floor(M.unitOf('sim-author', id) * PERSONAS.length)]) ? 1 : 0))
  check('④ 🔴 계획을 다 채운 글 — 4건 이상이면 글쓴이 아닌 사람이 3명 이상', others.every((n, i) => sizes[i]! < 4 || n >= 3), others.join(','))

  const big = simulate({ posts: 100, salt: 'd100', profile: fx.profiles.approvedD100, stage: 'd100' })
  check('④ D100(승인 profile) 24시간 불변식 위반 0', big.violations.length === 0, big.violations.slice(0, 3).join(' · '))
  const bc = [...big.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA').length)
  const extrasTotal = bc.reduce((s, n) => s + n - 1, 0)
  check('④ D100 하루 추가 ≤ 그 profile 의 하루 건수', extrasTotal <= (fx.profiles.approvedD100.dailyCount as number), `${extrasTotal}건`)
  check('④ 🔴 D100 은 40건에 묶이지 않는다', extrasTotal > 40, `${extrasTotal}건`)

  // 🔴 상한이 묶일 때 앞 글이 독차지하지 않는다 — d10 profile(40건)로 100편
  const tight = simulate({ posts: 100, salt: 'tight', profile: { ...fx.profiles.approved, stage: 'd10' } })
  const tc = [...tight.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA').length)
  const spread = tc.filter((n) => n >= 2).length
  check('④ 🔴 상한이 묶여도 앞 글이 독차지하지 않는다(추가 받은 글 ≥ 30)', tight.violations.length === 0 && spread >= 30, `${spread}/100`)

  // 🔴 회차 자리 순서 — 진척률(추가 ÷ (계획 크기 − 1))이 낮은 글이 먼저다(해시 순서만으로는 이 계약을 증명할 수 없다)
  //    추가 수 순서와 갈리게 짠다: c(추가 2 · 계획 3 → 1.0)와 a(추가 3 · 계획 20 → 0.16)는 추가 수로는 c 가 먼저, 진척률로는 a 가 먼저다
  {
    const g = (postId: string, extras: number, planSize: number) => ({
      postId,
      go: { verdict: 'GO' as const, ordinal: extras + 2, extrasSoFar: extras, planSize, openHooks: 1, key: M.followupKeyOf(postId, extras + 2),
        target: { kind: 'post' as const, hook: 'question' as const }, speaker: { kind: 'other' as const }, excludePersonaIds: [], roles: ['other' as const], seats: [], answersPeople: false, reason: '' },
    })
    let allOk = true
    let detail = ''
    for (let i = 0; i < 50; i++) {
      const items = [g(`o-${i}-a`, 3, 20), g(`o-${i}-b`, 0, 5), g(`o-${i}-c`, 2, 3), g(`o-${i}-d`, 1, 12), g(`o-${i}-e`, 0, 12)]
      const order = M.orderFollowupGo(items).map((x) => x.postId.slice(-1)).join('')
      if (order !== 'bedac') { allOk = false; detail = order }
    }
    check('④ 🔴 회차 자리는 진척률이 낮은 글부터(추가 수가 아니다) · 진척 0 끼리는 글 id 순', allOk, detail)
    // 🔴 진척률이 같으면(1/3 = 2/6) 최신 공개 글 먼저 — 비율 동률이 추가 수로 갈리지 않는다
    const tie = M.orderFollowupGo([
      { ...g('t-old', 1, 4), publishedAtMs: T0 }, { ...g('t-new', 2, 7), publishedAtMs: T0 + MIN },
    ]).map((x) => x.postId)
    // (옛 추가 수 순서라면 추가 1 인 t-old 가 먼저다)
    check('④ 🔴 진척률 동률(1/3 = 2/6)은 최신 공개 글 먼저', tie.join(',') === 't-new,t-old', tie.join(','))
    // 🔴 실사용자에게 답할 자리가 선 글이 먼저다(C-1) — 계획을 다 채운 글(진척률 최대)이어도
    const people = M.orderFollowupGo([g('q-plan', 0, 12), { ...g('q-people', 9, 10), go: { ...g('q-people', 9, 10).go, answersPeople: true } }]).map((x) => x.postId)
    check('④ 🔴 실사용자에게 답할 자리가 선 글이 진척률보다 먼저', people.join(',') === 'q-people,q-plan', people.join(','))
  }
  // 🔴 같은 extrasSoFar 에서 최신 공개 글이 먼저다(hash 아님 — 오래된 글이 예산을 선점하지 않는다)
  // 방법: hash 순서로 먼저 줄 세운 뒤 publishedAtMs 를 역순으로 붙인다
  //       시각 정렬 → hash 역순 / hash 정렬 → hash 순서 — 두 결과가 반드시 다르다
  {
    const g3 = (postId: string, extras: number, publishedAtMs: number) => ({
      postId, publishedAtMs,
      go: { verdict: 'GO' as const, ordinal: extras + 2, extrasSoFar: extras, planSize: 7, openHooks: 1,
        key: M.followupKeyOf(postId, extras + 2), target: { kind: 'post' as const, hook: 'question' as const },
        speaker: { kind: 'other' as const }, excludePersonaIds: [], roles: ['other' as const], seats: [], answersPeople: false, reason: '' },
    })
    const hIds = ['p-h1', 'p-h2', 'p-h3', 'p-h4', 'p-h5']
    // hash 오름차순으로 줄 세우기
    const byHash = [...hIds].sort((a, b) => M.unitOf('followup-order', a, '2') - M.unitOf('followup-order', b, '2'))
    // hash 순으로 시각 배정(hash 최소 = 시각 최소/가장 오래됨) → 시각 최신 먼저 = hash 역순
    const items3 = byHash.map((id, i) => g3(id, 0, T0 + (i + 1) * MIN))
    const sorted3 = M.orderFollowupGo(items3).map((x) => x.postId)
    // 시각 내림차순(최신 먼저) = byHash 역순(hash 최대가 시각 최대)
    const expectedByTime = [...byHash].reverse()
    check('④ 🔴 같은 진척률(추가 0)에서 최신 공개 글 먼저(hash 아님)',
      sorted3.join(',') === expectedByTime.join(','),
      `결과: ${sorted3.join(',')} | 기대: ${expectedByTime.join(',')}`)
    // publishedAtMs 없으면 postId 사전순 fallback — 결정적
    const mkNoTime = (id: string) => ({ postId: id, go: g3(id, 0, 0).go })
    const sorted4 = M.orderFollowupGo([mkNoTime('z-0'), mkNoTime('a-0')]).map((x) => x.postId)
    check('④ publishedAtMs 없으면 postId 사전순 fallback(결정적)', sorted4[0] === 'a-0' && sorted4[1] === 'z-0', sorted4.join(','))
  }

  // 🔴 큰 계획 글(분포에서 뽑은 크기 8~12) — 상한이 남으면 큰 글도 자기 계획을 다 채운다(리듬 3판 S2).
  //    판정이 계획 크기와 다른 크기에서 멈추면 이 검사가 잡는다. 원천 24 · 4 를 섞어도 계획은 원천 수의 크기를 따르지 않는다
  {
    const big = (id: string): boolean => Number(id.split('-').at(-1)) % 3 === 0
    const srcOf = (id: string): number => (big(id) ? 24 : 4)
    const roomyBig = { ...fx.profiles.approvedD100, perPersonaDailyMax: 20 }
    const hs = simulate({ posts: 24, salt: 'big', profile: roomyBig, stage: 'd100', source: srcOf })
    const ids = [...hs.perPost.keys()]
    const got = ids.map((id) => hs.perPost.get(id)!.filter((r) => r.commentOrigin === 'PERSONA').length)
    const plan = ids.map((id) => threadSizeOf(id, srcOf(id)))
    check('④ 🔴 큰 계획 글 — 불변식 위반 0 · 모든 글이 자기 계획(분포에서 뽑은 크기 · 계획 최대 12)을 다 채운다',
      hs.violations.length === 0 && got.every((n, i) => n === plan[i]) && plan.filter((n) => n >= 8).length >= 2 && plan.includes(THREAD_PLAN_MAX),
      `실제 ${got.join(',')} · 계획 ${plan.join(',')} · ${hs.violations.slice(0, 2).join(' · ')}`)
    const firstAt = 10
    // 계획 12 인 글 id — 크기는 글 id 로 뽑으므로 id 로 고른다(원천 수를 바꿔 크기를 만들지 않는다)
    const bigId = Array.from({ length: 2000 }, (_, i) => `big-go-${i}`).find((id) => threadSizeOf(id, 24) === THREAD_PLAN_MAX)!
    const goBig = M.judgeFollowupPost(factsOf(bigId, { post: {}, comments: [{ id: 'c1', atMin: firstAt, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }] }, 24), T0 + 3 * 3_600_000)
    const goBig4 = M.judgeFollowupPost(factsOf(bigId, { post: {}, comments: [{ id: 'c1', atMin: firstAt, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }] }, 4), T0 + 3 * 3_600_000)
    // 🔴 자리(시각 · 종류)도 같은 계획에서 온다 — 판정이 다른 계획의 자리를 쓰면 자리 시각이 어긋난다
    const gapId = Array.from({ length: 200 }, (_, i) => `big-gap-${i}`).find((id) => threadPlanOf(id, 24, T0).slots.length >= 2)!
    const seatFacts = (src: number): FollowupModule.FollowupPostFacts => factsOf(gapId, { post: {}, comments: [{ id: 'c1', atMin: firstAt, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }] }, src)
    check('④ 🔴 자리 시각도 그 글의 계획에서 온다(생성 · 발행 트랜잭션이 같은 함수 · 공개 시각 기준) · 원천 24 와 4 는 같은 계획',
      M.followupSeatsOf(seatFacts(24), 2).atMs === threadPlanOf(gapId, 24, T0).slots[0]!.atMs
      && M.followupSeatsOf(seatFacts(4), 2).atMs === threadPlanOf(gapId, 24, T0).slots[0]!.atMs
      && JSON.stringify(threadPlanOf(gapId, 4, T0)) === JSON.stringify(threadPlanOf(gapId, 24, T0)),
      gapId)
    // 🔴 실회원 글은 크기 3 계획의 자리다 — 판정이 원천 판독(실회원 표지)을 자리 계획에 넘기지 않으면 다른 크기 계획의 자리가 선다
    const memberGapId = Array.from({ length: 500 }, (_, i) => `member-gap-${i}`)
      .find((id) => threadPlanOf(id, MEMBER_POST_SOURCE, T0).slots[0]!.atMs !== threadPlanOf(id, 6, T0).slots[0]?.atMs)!
    const memberSeat = M.followupSeatsOf(factsOf(memberGapId, { post: { author: null, writer: 'uW' },
      comments: [{ id: 'c1', atMin: firstAt, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }] }, MEMBER_POST_SOURCE), 2)
    check('④ 🔴 실회원 글의 자리 시각은 크기 3 계획에서 온다(판정이 원천 판독을 자리 계획에 넘긴다)',
      memberSeat.atMs === threadPlanOf(memberGapId, MEMBER_POST_SOURCE, T0).slots[0]!.atMs, `${memberGapId} · ${memberSeat.atMs}`)
    check('④ 🔴 판정의 계획 크기 = 그 글의 계획(진척률 분모) · 원천 24 든 4 든 같은 12(원천 수의 크기를 따르지 않는다)',
      goBig.verdict === 'GO' && goBig.planSize === threadSizeOf(bigId, 24) && goBig.planSize === THREAD_PLAN_MAX
      && goBig4.verdict === 'GO' && goBig4.planSize === THREAD_PLAN_MAX,
      goBig.verdict === 'GO' ? String(goBig.planSize) : `${goBig.verdict} · ${goBig.reason}`)
    const none = M.judgeFollowupPost(factsOf(bigId, { post: {}, comments: [{ id: 'c1', atMin: firstAt, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }] }, null), T0 + 3 * 3_600_000)
    check('④ 🔴 원천 수 모름(null · 큐 행 없는 글) → 계획 1 — 첫 댓글 뒤 추가 댓글 0(STOP · 계획 1건)',
      none.verdict === 'STOP' && none.reason.includes('대화 계획 1건'), `${none.verdict} · ${none.verdict === 'GO' ? '' : none.reason}`)
  }

  const withMembers = simulate({ posts: 30, salt: 'mem', members: (id) => (M.unitOf('m', id) < 0.5 ? 1 : 3) })
  check('④ 실회원 글 불변식 위반 0', withMembers.violations.length === 0, withMembers.violations.slice(0, 3).join(' · '))
  // 🔴 실회원 댓글 수로 추가를 줄이거나 끊지 않는다(C-1) — 실회원 댓글이 1~3건 있어도 상한이 남으면 계획을 다 채운다
  const roomyMembers = simulate({ posts: 10, salt: 'd10', profile: fx.profiles.approvedD100, stage: 'd100', members: () => 3 })
  // 실사용자에게 단 답(글에 바로 단 말에 글쓴 Persona 가 답한 것 · 2026-12-16)은 계획 자리 밖이다 — 계획 자리만 센다
  const isPeopleAnswer = (rows: readonly FollowupModule.FollowupCommentRow[], r: FollowupModule.FollowupCommentRow): boolean => {
    const parent = r.parentId === null ? undefined : rows.find((x) => x.id === r.parentId)
    return parent !== undefined && (parent.commentOrigin === 'MEMBER' || parent.commentOrigin === 'GUEST')
  }
  // 답도 Persona 댓글이라 계획 순번을 쓴다 — 전체는 계획에 닿고(줄지 않는다), 답이 아닌 댓글은 계획을 넘지 않는다
  const roomyMemberCounts = [...roomyMembers.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA').length)
  const roomyAnswers = [...roomyMembers.perPost.values()].map((rows) => rows.filter((r) => r.commentOrigin === 'PERSONA' && isPeopleAnswer(rows, r)).length)
  check('④ 🔴 실회원 댓글 3건 글도 자기 계획을 다 채운다(실회원 수로 줄지 않는다)',
    roomyMembers.violations.length === 0
      && roomyMemberCounts.every((n, i) => n >= sizes[i]! && n - roomyAnswers[i]! <= sizes[i]!),
    `실제 ${roomyMemberCounts.join(',')} · 계획 ${sizes.join(',')} · 답 ${roomyAnswers.join(',')} · ${roomyMembers.violations.slice(0, 2).join(' · ')}`)
  check('④ 🔴 Persona 글에 바로 단 실회원 말 3건 — 글쓴 Persona 가 답한다(글쓴이 상한 안에서만)',
    roomyAnswers.some((n) => n > 0) && roomyAnswers.every((n) => n <= PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX), roomyAnswers.join(','))

}

// ═════════ ⑤ 실제 소비자 접점 — #707 정본 · 대화 감사 브레이크 ═════════
{
  const link = (queueBy: string | null, logBy: string | null, over: Partial<CommentLinkFacts['comment']> = {}): CommentLinkFacts => ({
    comment: { postId: 'P', personaId: 'pX', createdAtMs: T0 + 200 * MIN, topLevel: false, ...over },
    queues: queueBy === null ? [] : [{ targetPostId: 'P', personaId: 'pX', status: 'PUBLISHED', decidedBy: queueBy, decidedAtMs: T0 + 200 * MIN }],
    logs: logBy === null ? [] : [{ personaId: 'pX', decidedBy: logBy, publishedAtMs: T0 + 200 * MIN }],
  })
  // 🔴 모듈이 자체 표식·분류기를 더는 갖지 않는다 — 정본이 하나다
  const exported = Object.keys(M)
  check('⑤ 🔴 자체 표식 상수·분류기 없음(정본 단일화)',
    !['FOLLOWUP_DECIDED_BY', 'FOLLOWUP_ACTIVITY_DECIDED_BY', 'followupProvenanceOf'].some((k) => exported.includes(k)))
  const src = readFileSync(join(here, '../src/lib/persona-comment-followup.ts'), 'utf-8')
  check('⑤ 🔴 모듈 소스에 표식 문자열 리터럴이 다시 생기지 않았다',
    !src.includes("'machine:persona-comment-followup'") && !src.includes("'auto-followup'"))
  check('⑤ 정본 표식이 첫 댓글 표식과 다르다',
    (FOLLOWUP_LANE_DECIDED_BY as string) !== AUTO_LANE_DECIDED_BY
    && (FOLLOWUP_LANE_ACTIVITY_DECIDED_BY as string) !== AUTO_LANE_ACTIVITY_DECIDED_BY)
  const fu = link(FOLLOWUP_LANE_DECIDED_BY, FOLLOWUP_LANE_ACTIVITY_DECIDED_BY)
  check('⑤ 정본 분류: 추가 댓글 → followup · 첫 댓글 축(commentProvenanceOf)은 none',
    personaCommentProvenanceOf(fu) === 'followup' && commentProvenanceOf(fu) === 'none')
  check('⑤ 정본 분류: 표식 섞임 → broken(첫 댓글 축 FAIL)',
    personaCommentProvenanceOf(link(FOLLOWUP_LANE_DECIDED_BY, AUTO_LANE_ACTIVITY_DECIDED_BY)) === 'broken')
  check('⑤ 정본 분류: 추가 댓글 로그 누락 → followup-broken',
    personaCommentProvenanceOf(link(FOLLOWUP_LANE_DECIDED_BY, null)) === 'followup-broken')

  // ── 정본 분류 결과를 모듈 입력으로 — followup-broken 이 있는 글은 BLOCK ──
  {
    const base = fx.scenarios[0]!
    const rows = factsOf(FX_POST, base)
    const withBroken: FollowupModule.FollowupPostFacts = {
      ...rows,
      comments: [...rows.comments, { ...rows.comments[0]!, id: 'fb', parentId: 'c1', personaId: 'pQ', createdAt: new Date(T0 + 90 * MIN), provenance: 'followup-broken' }],
    }
    check('⑤ 🔴 출처가 깨진 추가 댓글(followup-broken)이 있는 글 → BLOCK', M.judgeFollowupPost(withBroken, T0 + 200 * MIN).verdict === 'BLOCK')
  }

  // ── 대화 감사 브레이크 — 실제 judgeConversationAudit 출력을 그대로 넣는다 ──
  type ThreadComment = EvidencePost['personaComments'][number] & { id: string; parentId: string | null }
  const ep = (personaComments: readonly ThreadComment[], author: string | null = 'pA'): EvidencePost => ({
    postId: 'P', queueId: 'Q', publishedAtMs: T0, unattended: true, queueRows: 1, publishLogs: 1,
    authorPersonaId: author, decider: 'auto', personaComments, sourceComments: null,
    conversationComments: personaComments.map((c) => ({
      id: c.id, personaId: c.personaId, parentId: c.parentId, commentOrigin: 'PERSONA', isDeleted: false,
      createdAtMs: c.createdAtMs, reportedAtMs: null, provenance: c.provenance,
    })),
    release: 'STAMPED_ELIGIBLE',
  })
  const first: ThreadComment = {
    id: 'first', personaId: 'pB', parentId: null,
    createdAtMs: T0 + 10 * MIN, topLevel: true, provenance: 'auto' as const,
  }
  const follow = (id: string, personaId: string, parentId: string | null, atMin: number, topLevel = parentId === null): ThreadComment => ({
    id, personaId, parentId, createdAtMs: T0 + atMin * MIN, topLevel, provenance: 'followup' as const,
  })
  const good = judgeConversationAudit([ep([first, follow('good', 'pC', first.id, 90)])])
  const none = judgeConversationAudit([ep([first])])
  check('⑤ 실제 감사 PASS(추가 댓글 정상) → 회차 허용', good.verdict === 'PASS' && tick({ conversationAudit: good }).allowed === 3)
  check('⑤ 실제 감사 PASS(추가 댓글 0 — 아직 켠 적 없음) → 회차 허용', none.verdict === 'PASS' && tick({ conversationAudit: none }).allowed === 3)
  const authorTargets = [1, 2, 3].map((n) => follow(`target-${n}`, `speaker-${n}`, null, 40 + n * 10))
  const authorReplies = [1, 2, 3].map((n) => follow(`author-${n}`, 'pA', `target-${n}`, 100 + n * 40))
  const authorThree = judgeConversationAudit([ep([first, ...authorTargets, ...authorReplies])])
  check('⑤ 🟢 실제 감사 — 글쓴이 답글 세 번까지 자기 글 결함이 아니다 → PASS · 회차 허용',
    authorThree.verdict === 'PASS' && tick({ conversationAudit: authorThree }).allowed === 3, authorThree.codes.join(','))
  // 🔴 글쓴이 아닌 사람은 두 번까지 — 자기 댓글에 달린 답에 답글로 한 번 더 온다
  const backAndForth = judgeConversationAudit([ep([first, follow('a1', 'pA', first.id, 60), follow('b2', 'pB', 'a1', 100)])])
  check('⑤ 🟢 실제 감사 — 댓글 쓴 사람이 글쓴이 답에 한 번 더 답한다 → PASS', backAndForth.verdict === 'PASS', backAndForth.codes.join(','))
  const failCases: [string, EvidencePost][] = [
    ['같은 사람 세 번', ep([first, follow('a1', 'pA', first.id, 60), follow('b2', 'pB', 'a1', 100), follow('a2', 'pA', 'b2', 140), follow('b3', 'pB', 'a2', 180)])],
    ['같은 사람의 새 댓글 두 번', ep([first, follow('again', 'pB', null, 90)])],
    ['출처 깨짐', ep([first, { ...follow('broken', 'pC', first.id, 90), provenance: 'followup-broken' }])],
    ['첫 댓글 없음', ep([follow('no-first', 'pC', null, 90)])],
    ['같은 Persona', ep([first, follow('same', 'pB', first.id, 90)])],
    ['자기 글(글쓴이 최상위 추가 댓글)', ep([first, follow('author-top', 'pA', null, 90)])],
    ['자기 글(글쓴이 답글 네 번)', ep([first,
      ...[1, 2, 3, 4].map((n) => follow(`four-target-${n}`, `four-speaker-${n}`, null, 30 + n * 10)),
      ...[1, 2, 3, 4].map((n) => follow(`four-author-${n}`, 'pA', `four-target-${n}`, 100 + n * 40))])],
    ['총 11건', ep([first, ...Array.from({ length: 10 }, (_, i) =>
      follow(`over-${i + 1}`, `p${i + 1}`, i === 0 ? first.id : `over-${i}`, 90 + i * 40))])],
  ]
  for (const [name, post] of failCases) {
    const a = judgeConversationAudit([post])
    const t = tick({ conversationAudit: a })
    check(`⑤ 🔴 실제 감사 FAIL(${name}) → 추가 댓글 0`, a.verdict === 'FAIL' && t.allowed === 0 && t.blockers.some((b) => b.includes('대화 감사 FAIL')), a.codes.join(','))
  }
  const unreadable: [string, unknown][] = [
    ['없음(undefined)', undefined], ['null', null], ['문자열 PASS', 'PASS'], ['소문자 pass', { verdict: 'pass', codes: [] }],
    ['codes 없음', { verdict: 'PASS' }], ['PASS 인데 코드 있음', { verdict: 'PASS', codes: ['FOLLOWUP_SELF'] }],
    ['모르는 코드', { verdict: 'FAIL', codes: ['COMMENT_MISSING'] }], ['verdict UNKNOWN', { verdict: 'UNKNOWN', codes: [] }],
  ]
  for (const [name, raw] of unreadable) {
    check(`⑤ 🔴 대화 감사 판독 불가(${name}) → 추가 댓글 0`, tick({ conversationAudit: raw }).allowed === 0)
  }
  // 🔴 첫 댓글 경로는 대화 감사를 보지 않는다 — 브레이크가 첫 댓글을 멈출 수 없다
  //    (러너는 추가 댓글 단계를 부르기 위해 이 모듈을 import 한다 — 금지할 것은 import 가 아니라 순서·참조다)
  const autoLane = readFileSync(join(here, '../src/lib/persona-comment-auto-lane.ts'), 'utf-8')
  const loop = readFileSync(join(here, 'lib/persona-comment-loop.mts'), 'utf-8')
  check('⑤ 🔴 첫 댓글 레인 규칙(auto-lane)은 추가 댓글 모듈·대화 감사를 import 하지 않는다',
    !autoLane.includes('persona-comment-followup') && !autoLane.includes('ConversationAudit'))
  check('⑤ 🔴 러너는 대화 감사를 직접 참조하지 않고, 추가 댓글 단계는 첫 댓글 sweep 뒤에서만 부른다',
    !loop.includes('judgeConversationAudit') && !loop.includes('conversationAudit')
    && loop.indexOf('const sweepAfter = await sweepAutoLane') > 0
    && loop.indexOf('await deps.followupPhase()') > loop.indexOf('const sweepAfter = await sweepAutoLane'))
}

// ═════════ ⑥ 본문 · 도장 · Persona 고르기 ═════════
const normalizeDiffers = (a: string, b: string): boolean => {
  const x = M.normalizeForDup(a)
  const y = M.normalizeForDup(b)
  return x !== y && x.slice(0, M.FOLLOWUP_SAME_OPENING_CHARS) !== y.slice(0, M.FOLLOWUP_SAME_OPENING_CHARS)
}
{
  const ex = [{ text: '저도 그랬어요. 밤에 잠이 안 와서 고생했네요', persona: true }, { text: '병원은 어디 다니세요?', persona: false }]
  check('⑥ 같은 말 → 막음', !M.judgeFollowupText({ text: '저도 그랬어요!! 밤에 잠이 안 와서 고생했네요~', existing: ex }).ok)
  check('⑥ 같은 도입 → 막음', !M.judgeFollowupText({ text: '저도 그랬어요 근데 저는 운동으로 좀 나아졌어요', existing: ex }).ok)
  check('⑥ 다른 말 → 통과', M.judgeFollowupText({ text: '어머 그 약은 처음 들어 보네요 효과 있으셨어요?', existing: ex }).ok)
  // 🔴 완전 일치도 아니고 도입도 다른데 거의 같은 말 — 실회원 말을 Persona 가 되풀이하는 자리(도입 규칙은 Persona 끼리만)
  const member = [{ text: '밤에 잠이 안 와서 정말 고생했네요 저도 그랬어요', persona: false }]
  const near = '정말 밤에 잠이 안 와서 고생했네요 저도 그랬어요'
  check('⑥ 🔴 거의 같은 말(완전 일치·같은 도입 아님) → 막음',
    M.bigramJaccard(member[0]!.text, near) >= M.FOLLOWUP_DUP_JACCARD_MAX
    && normalizeDiffers(member[0]!.text, near) && !M.judgeFollowupText({ text: near, existing: member }).ok)
  check('⑥ 빈 말 → 막음', !M.judgeFollowupText({ text: 'ㅋㅋㅋ!!', existing: [] }).ok)

  const postId = FX_POST
  const go = M.judgeFollowupPost(factsOf(postId, fx.scenarios[0]!), T0 + 140 * MIN)
  if (go.verdict !== 'GO') check('⑥ 도장 시나리오 GO', false, go.reason)
  else {
    const stamp = M.stampOf(postId, go)
    check('⑥ 도장 왕복', M.verifyStamp(JSON.parse(JSON.stringify(stamp)), { postId, dedupKey: go.key }).ok)
    check('⑥ 다른 글 도장 → 거부', !M.verifyStamp(stamp, { postId: 'other', dedupKey: go.key }).ok)
    check('⑥ 순번·열쇠 불일치 → 거부', !M.verifyStamp({ ...stamp, ordinal: 3 }, { postId, dedupKey: go.key }).ok)
    check('⑥ 옛 판 도장 → 거부', !M.verifyStamp({ ...stamp, v: 'followup-v0' }, { postId, dedupKey: go.key }).ok)
    check('⑥ 도장 없음 → 거부', !M.verifyStamp(null, { postId, dedupKey: go.key }).ok)
    // 🔴 이 GO 는 글쓴이 답글 자리다(⑪) — 아래 고르기 규칙은 글쓴이 자리가 아닌 일반 자리(`other`)에서 잰다
    check('⑥ 시나리오 0 은 글쓴이 답글 자리', go.speaker.kind === 'author' && go.speaker.personaId === 'pA')
    const goOther = { ...go, speaker: { kind: 'other' as const } }
    const pick = M.pickFollowupPersona(goOther, postId, [
      { personaId: 'pA', eligible: true, followupsToday: 0 },
      { personaId: 'pB', eligible: true, followupsToday: 0 },
      { personaId: 'pQ', eligible: false, followupsToday: 0 },
      { personaId: 'pR', eligible: true, followupsToday: 3 },
      { personaId: 'pS', eligible: true, followupsToday: null },
    ], 3)
    check('⑥ 글쓴이·이미 단 Persona·자격 없음·하루 상한·모름 → 고를 사람 없음', pick.personaId === null)
    const ok = M.pickFollowupPersona(goOther, postId, [{ personaId: 'pT', eligible: true, followupsToday: 2 }], 3)
    check('⑥ 남은 사람 → 고른다', ok.personaId === 'pT')
    check('⑥ 🔴 Persona 하루 상한은 profile 값이다(6이면 4건째 허용 · 3이면 막음)',
      M.pickFollowupPersona(goOther, postId, [{ personaId: 'pT', eligible: true, followupsToday: 4 }], 6).personaId === 'pT'
      && M.pickFollowupPersona(goOther, postId, [{ personaId: 'pT', eligible: true, followupsToday: 4 }], 3).personaId === null)
    check('⑥ 🔴 Persona 상한 손상(0·NaN) → 고르지 않는다',
      M.pickFollowupPersona(goOther, postId, [{ personaId: 'pT', eligible: true, followupsToday: 0 }], 0).personaId === null
      && M.pickFollowupPersona(goOther, postId, [{ personaId: 'pT', eligible: true, followupsToday: 0 }], Number.NaN).personaId === null)
    check('⑥ 역할은 생성기 어휘 안', go.roles.length > 0 && go.roles.every((r) => ['other', 'empathy', 'question', 'experience'].includes(r)))
  }
}

// ═════════ ⑦ 발행 트랜잭션 판정(judgeFollowupPublish) — 트랜잭션이 다시 읽은 사실로 막는다 ═════════
{
  const base = fx.scenarios[0]!
  const post = factsOf(FX_POST, base)
  const st = { v: M.FOLLOWUP_STAMP_VERSION, postId: FX_POST, ordinal: 2, parentCommentId: 'c1', hook: 'question' }
  const ok: FollowupModule.FollowupPublishFacts = {
    switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING',
    dedupKey: M.followupKeyOf(FX_POST, 2), editDiff: M.followupEditDiffOf(st as FollowupModule.FollowupStamp),
    // 🔴 (2026-10-24) c1 은 pB 의 질문이고 글쓴이 pA 는 아직 이 글에 쓰지 않았다 — 글쓴이 답글 자리다
    post, candidatePersonaId: 'pA', otherOpenQueue: false, profile: fx.profiles.approved, runtimeStage: 'd10',
    followupsTodayInTx: 0, personaFollowupsTodayInTx: 0, nowMs: T0 + 200 * MIN,
  }
  const pub = (over: Partial<FollowupModule.FollowupPublishFacts>) => M.judgeFollowupPublish({ ...ok, ...over })
  const baselinePublish = pub({})
  check('⑦ 기준선 — 글쓴이 답글(다른 Persona 질문에 한 번) · 온전한 도장 → 발행', baselinePublish.ok, baselinePublish.blockers.join(' | '))
  check('⑦ 추가 댓글 하루 잔량은 승인 profile에서만 나온다', baselinePublish.profileDailyRemaining === 40)
  check('⑦ 추가 댓글 39건 사용 → profile 잔량 1건', pub({ followupsTodayInTx: 39 }).profileDailyRemaining === 1)
  check('⑦ 운영 공통 profile — d5에서도 같은 트랜잭션 관문으로 발행', pub({
    profile: { ...fx.profiles.approved, stage: M.FOLLOWUP_PROFILE_ALL_STAGES }, runtimeStage: 'd5',
  }).ok)
  const no = (name: string, over: Partial<FollowupModule.FollowupPublishFacts>, expect: string) => {
    const v = pub(over)
    check(`⑦ 🔴 ${name} → 막음`, !v.ok && v.blockers.some((b) => b.includes(expect)), v.blockers.join(' | '))
  }
  no('스위치 OFF(트랜잭션 재판독)', { switch: M.readFollowupSwitch({}) }, '미설정')
  no('댓글 단계 shadow', { commentStage: 'shadow' }, '댓글 단계')
  no('사람이 누른 발행', { actor: 'manual-admin' }, '사람이 누른')
  no('Queue 가 PENDING 아님', { queueStatus: 'APPROVED' }, 'PENDING 만')
  no('추가 댓글 열쇠 아님', { dedupKey: 'comment:post-fx:pZ:other' }, '열쇠가 아니다')
  no('profile 없음', { profile: null }, 'profile')
  no('profile 단계 불일치', { runtimeStage: 'd100' }, '단계')
  no('오늘 추가 댓글 profile 상한', { followupsTodayInTx: 40 }, '하루 상한')
  no('오늘 추가 수 모름', { followupsTodayInTx: null }, '세지 못했다')
  no('Persona 하루 상한', { personaFollowupsTodayInTx: 3 }, 'Persona 오늘')
  no('다른 열린 후보', { otherOpenQueue: true }, '다른 열린 후보')
  no('다른 열린 후보 모름', { otherOpenQueue: null }, '읽지 못했다')
  no('도장 없음', { editDiff: {} }, '도장이 없다')
  no('도장 순번이 지금 자리와 다름', {
    dedupKey: M.followupKeyOf(FX_POST, 3), editDiff: M.followupEditDiffOf({ ...st, ordinal: 3 } as FollowupModule.FollowupStamp),
  }, '도장 순번')
  no('직전 Persona 댓글과 간격 짧음(최소 간격 5분)', { nowMs: T0 + 12 * MIN }, '간격')
  {
    // 🔴 발행 재확인도 생성 판정과 같은 식(`slotDueAtMs`) — 최소 간격은 지났어도 자리 목표 시각 전이면 계획 자리가 아니다
    const lateId = Array.from({ length: 5000 }, (_, i) => `pub-due-${i}`).find((id) => {
      const s = planSlotAt(threadPlanOf(id, FX_SOURCE_COMMENTS, T0), 2)
      return s !== null && s.kind === 'author' && s.atMs >= T0 + 40 * MIN
    })!
    const lPost = factsOf(lateId, base)
    const lStamp = { ...st, postId: lateId }
    const due = slotDueAtMs(planSlotAt(threadPlanOf(lateId, FX_SOURCE_COMMENTS, T0), 2)!.atMs, T0 + 10 * MIN)
    const lPub = (nowMs: number) => pub({ post: lPost, dedupKey: M.followupKeyOf(lateId, 2), nowMs,
      editDiff: M.followupEditDiffOf(lStamp as FollowupModule.FollowupStamp) })
    const early = lPub(T0 + 20 * MIN)
    check('⑦ 🔴 자리 목표 시각 전(최소 간격은 지남) → 막음 · 목표 시각이 되면 발행',
      lateId !== undefined && !early.ok && early.blockers.some((b) => b.includes('자리가 아니다')) && lPub(due).ok,
      `${lateId} · ${early.blockers.join(' | ')} · due=${(due - T0) / MIN}분 · ${lPub(due).blockers.join(' | ')}`)
  }
  {
    const blockedAuthor = pub({ switch: M.readFollowupSwitch({}) })
    check(
      '⑦ 🔴 글쓴이 반복 예외는 다른 blocker가 하나라도 있으면 전달하지 않는다',
      !blockedAuthor.ok && blockedAuthor.personaRepeatAllowed === false && blockedAuthor.profileDailyRemaining === null,
      blockedAuthor.blockers.join(' | '),
    )
  }
  check('⑦ 같은 댓글에 이 글에 없던 사람이 답한다(다른 사람 답글 자리) → 발행', pub({ candidatePersonaId: 'pZ' }).ok, pub({ candidatePersonaId: 'pZ' }).blockers.join(' | '))
  no('🔴 그 댓글을 쓴 본인이 자기 댓글에 답글', { candidatePersonaId: 'pB' }, '이미 썼거나 글쓴이')
  no('답글 대상이 이 글에 없음(고아)', {
    editDiff: M.followupEditDiffOf({ ...st, parentCommentId: 'gone' } as FollowupModule.FollowupStamp),
  }, '자리가 아니다')
  {
    // 🔴 글쓴이가 이미 한 번 답했다(a1 → c1) — 이제 글쓴이 자리가 아니다. a1 에 대한 답글은 이 글에 없던 Persona 만
    const answeredByAuthor: FollowupModule.FollowupPostFacts = {
      ...post,
      comments: [...post.comments, { ...post.comments[0]!, id: 'a1', parentId: 'c1', personaId: 'pA', createdAt: new Date(T0 + 60 * MIN), provenance: 'followup' as const }],
    }
    const onA1 = { ...st, ordinal: 3, parentCommentId: 'a1', hook: 'question' }
    const base2: Partial<FollowupModule.FollowupPublishFacts> = {
      post: answeredByAuthor, dedupKey: M.followupKeyOf(FX_POST, 3), editDiff: M.followupEditDiffOf(onA1 as FollowupModule.FollowupStamp),
    }
    const back = pub({ ...base2, candidatePersonaId: 'pB' })
    check('⑦ 🟢 글쓴이 답(a1)에는 그 댓글을 쓴 사람(pB)이 한 번 더 답한다 → 발행 · 반복 허용', back.ok && back.personaRepeatAllowed, back.blockers.join(' | '))
    const stranger = pub({ ...base2, candidatePersonaId: 'pZ' })
    check('⑦ 🔴 정해진 사람의 자리에 다른 Persona → 막음', !stranger.ok && stranger.blockers.some((b) => b.includes('정해진 사람의 자리')), stranger.blockers.join(' | '))
    const self = pub({ ...base2, candidatePersonaId: 'pA' })
    check('⑦ 🔴 글쓴이가 자기 댓글에 답글(자기 답글) → 막음', !self.ok, self.blockers.join(' | '))
    const consumed = pub({ ...base2, candidatePersonaId: 'pA', editDiff: M.followupEditDiffOf({ ...onA1, parentCommentId: 'c1' } as FollowupModule.FollowupStamp) })
    check('⑦ 🔴 글쓴이라도 이미 답한 같은 대상을 재소비하지 못한다', !consumed.ok && consumed.blockers.some((b) => b.includes('자리가 아니다')), consumed.blockers.join(' | '))
    const freshForAuthor: FollowupModule.FollowupPostFacts = {
      ...answeredByAuthor,
      comments: [...answeredByAuthor.comments, { ...post.comments[0]!, id: 'c2', parentId: null, personaId: 'pC', createdAt: new Date(T0 + 100 * MIN), provenance: 'followup' as const }],
    }
    const secondStamp = { ...st, ordinal: 4, parentCommentId: 'c2', hook: 'question' }
    const second = pub({ post: freshForAuthor, candidatePersonaId: 'pA', dedupKey: M.followupKeyOf(FX_POST, 4),
      editDiff: M.followupEditDiffOf(secondStamp as FollowupModule.FollowupStamp) })
    check('⑦ 🔴 계획이 글쓴이 자리가 아닌 순번(4번 = 글에 답)에 글쓴이 답글 행 → 막음(글쓴이는 대신 서지 않는다)',
      M.followupSeatsOf(freshForAuthor, 4).seats.every((x) => x.speaker.kind !== 'author') && !second.ok, second.blockers.join(' | '))
  }
  {
    // 🔴 글에 바로 단 실회원 말(최상위)은 글쓴이에게 온 말 — 글쓴 Persona 의 답만 서고, 다른 Persona 는 대신 답하지 않는다(2026-12-16)
    const withMember: FollowupModule.FollowupPostFacts = {
      ...post,
      comments: [...post.comments, { ...post.comments[0]!, id: 'm1', parentId: null, commentOrigin: 'MEMBER', personaId: null, authorId: 'u1', createdAt: new Date(T0 + 5 * MIN), provenance: null }],
    }
    const v = pub({ post: withMember, editDiff: M.followupEditDiffOf({ ...st, parentCommentId: 'm1' } as FollowupModule.FollowupStamp) })
    check('⑦ 🟢 글에 바로 단 실회원 말에 글쓴 Persona 답글 → 발행', v.ok, v.blockers.join(' | '))
    const other = pub({ post: withMember, candidatePersonaId: 'pC', editDiff: M.followupEditDiffOf({ ...st, parentCommentId: 'm1' } as FollowupModule.FollowupStamp) })
    check('⑦ 🔴 글에 바로 단 실회원 말에 글쓴이 아닌 Persona 답글 → 막음', !other.ok, other.blockers.join(' | '))
  }
  {
    // 🔴 글에 답(새 최상위 댓글) — 이 글에 아직 없는 사람만
    const onPost = M.followupEditDiffOf({ ...st, parentCommentId: null } as FollowupModule.FollowupStamp)
    check('⑦ 글에 새 댓글 — 이 글에 없던 Persona → 발행', pub({ candidatePersonaId: 'pZ', editDiff: onPost }).ok, pub({ candidatePersonaId: 'pZ', editDiff: onPost }).blockers.join(' | '))
    check('⑦ 🔴 글에 새 댓글 자리에 글쓴이 → 막음(자기 글 최상위)', !pub({ candidatePersonaId: 'pA', editDiff: onPost }).ok)
    check('⑦ 🔴 글에 새 댓글 자리에 이미 단 Persona → 막음', !pub({ candidatePersonaId: 'pB', editDiff: onPost }).ok)
  }
  const answered = {
    ...post,
    comments: [...post.comments, { ...post.comments[0]!, id: 'm9', parentId: 'c1', commentOrigin: 'MEMBER', personaId: null, authorId: 'u9', isDeleted: true, createdAt: new Date(T0 + 30 * MIN), provenance: null }],
  }
  no('대상에 이미 답이 있음(지워진 실회원 답 포함)', { post: answered }, '자리가 아니다')
}

// ═════════ ⑧ 첫 댓글 프롬프트 바이트 동일 · 답글 대상 줄 ═════════
{
  const input = {
    personaCode: 'P01', reactionRole: 'other',
    persona: { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, voiceCore: {}, voiceVariations: {}, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] },
    post: { id: 'p', title: '요즘 밤마다 잠이 안 와요', bodyDigest: '새벽 세 시만 되면 눈이 떠져요. 다들 어떻게 보내세요?', boardLabel: 'FREE', existingCommentDigests: ['저도 그래요', '어머 공감돼요'] },
    voice: {}, memory: { has: false, note: '' }, fingerprint: 'x',
  } as unknown as CommentInput
  const empty = { ...input, post: { ...input.post, existingCommentDigests: [] } } as CommentInput
  const sha = createHash('sha256').update(JSON.stringify([toPromptPost(input), toPromptPost(empty)])).digest('hex')
  check('⑧ 🔴 첫 댓글 프롬프트(답글 대상 없음)가 main 과 바이트 동일', sha === fx.firstCommentPrompt.sha256, sha)
  const reply = { ...input, post: { ...input.post, replyToDigest: '그럴 땐 뭐 하세요?' } } as CommentInput
  const rc = toPromptPost(reply).content
  check('⑧ 추가 댓글만 — 답글 대상 줄이 붙는다', rc.startsWith(toPromptPost(input).content) && rc.includes('[이 댓글에 이어서 답합니다]') && rc.endsWith('- 그럴 땐 뭐 하세요?'))
  check('⑧ 🔴 답글 대상 요약도 ① 유출 대조 목록에 들어간다', sourceTextsOf(reply).includes('그럴 땐 뭐 하세요?') && !sourceTextsOf(input).includes('그럴 땐 뭐 하세요?'))
}

// ═════════ ⑨ E6 — 그날 결정은 consumer 가 넣은 오늘 결정만 · 정기 회차만 · plist 는 consumer 를 지난다 ═════════
{
  const NOW = new Date('2026-10-14T03:00:00Z')
  const today = kstDateString(NOW)
  const env = (mark: string | undefined, release: string | undefined, capacity: string | undefined) => decisionStageEnv({
    ...(mark === undefined ? {} : { SORAN_STAGE_DECISION_DATE: mark }),
    ...(release === undefined ? {} : { SORAN_RELEASE_STAGE: release }),
    ...(capacity === undefined ? {} : { SORAN_CAPACITY_STAGE: capacity }),
  })
  const ok = M.followupStageOf(env(today, 'd5', 'd10'), NOW)
  check('⑨ 오늘 결정(공개 d5 · 천장 d10) → d5', ok.stage === 'd5', ok.reason)
  // 🔴 (2026-11-22) 그날 결정 전 — consumer 가 넣은 전날 결정 표식(두 칸 = 전날 공개 단계)을 받는다
  const head = M.followupStageOf(env('2026-10-13', 'd20', 'd20'), NOW)
  check('⑨ 🔴 그날 결정 전 · 어제 날짜 표식(consumer 가 넣은 전날 결정 d20) → d20', head.stage === 'd20', head.reason)
  const AFTER_MIDNIGHT = new Date('2026-10-13T15:10:00Z') // 10-14 00:10 KST
  const night = M.followupStageOf(env('2026-10-13', 'd20', 'd20'), AFTER_MIDNIGHT)
  check('⑨ 🔴 자정 직후(00:10 KST) 전날 표식 → 그 단계', night.stage === 'd20', night.reason)
  const bad: [string, ReturnType<typeof env>][] = [
    ['결정 표식 없음(consumer 미경유)', env(undefined, 'd5', 'd10')],
    ['이틀 전 날짜 표식(낡은 결정)', env('2026-10-12', 'd5', 'd10')],
    ['다른 날짜 표식(미래)', env('2026-10-15', 'd5', 'd10')],
    ['표식 모양이 아님', env('today', 'd5', 'd10')],
    ['정본에 없는 공개 단계(위조)', env(today, 'd7', 'd10')],
    ['천장 없음', env(today, 'd5', undefined)],
    ['공개 > 천장(consumer 가 낼 수 없는 모양)', env(today, 'd20', 'd10')],
  ]
  for (const [name, e] of bad) {
    const v = M.followupStageOf(e, NOW)
    check(`⑨ 🔴 ${name} → 단계 없음(추가 댓글 0)`, v.stage === null, v.reason)
  }
  // 🔴 (2026-11-22) 대화 감사 날짜 — 자정 뒤 마감(8시간) 동안은 어제 글도 같은 감사 안에 둔다
  const auditAt = (iso: string) => conversationAuditDatesOf(new Date(iso)).join(',')
  check('⑨ 🔴 대화 감사 — 00:10 KST 는 어제·오늘 글을 함께 읽는다', auditAt('2026-10-13T15:10:00Z') === '2026-10-13,2026-10-14', auditAt('2026-10-13T15:10:00Z'))
  check('⑨ 🔴 대화 감사 — 07:59 KST 까지 어제 글을 읽는다', auditAt('2026-10-13T22:59:00Z') === '2026-10-13,2026-10-14', auditAt('2026-10-13T22:59:00Z'))
  check('⑨ 대화 감사 — 08:00 KST 부터는 오늘 글만(어제 글의 대화는 마감이 지났다)', auditAt('2026-10-13T23:00:00Z') === '2026-10-14', auditAt('2026-10-13T23:00:00Z'))
  check('⑨ 🔴 회차 준비 읽기가 그 날짜 전부의 증거 사실을 합쳐 감사한다(오늘 하나로 줄이지 않는다)', (() => {
    const run = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
    return /const openDates = conversationAuditDatesOf\(i\.now\)/.test(run)
      && /await Promise\.all\(openDates\.map\(\(kstDate\) => readStageEvidenceFacts\(/.test(run)
      && /judgeConversationAudit\(fs\.flatMap\(\(f\) => f\.posts\)\)/.test(run)
  })())
  // 🔴 회차 자격 — 정기 · --live · 스위치 on 만
  const on = { SORAN_PERSONA_COMMENT_FOLLOWUP: 'on' }
  check('⑨ 정기 회차 · --live · 스위치 on → 추가 댓글 단계', followupEligibleFor({ live: true, trigger: 'scheduled', env: on }).ok)
  for (const t of ['event', 'recovery', 'manual', 'unknown']) {
    check(`⑨ 🔴 ${t} 회차 → 첫 댓글만`, !followupEligibleFor({ live: true, trigger: t, env: on }).ok)
  }
  check('⑨ 🔴 dry-run → 단계 없음', !followupEligibleFor({ live: false, trigger: 'scheduled', env: on }).ok)
  check('⑨ 🔴 스위치 OFF → 단계 없음', !followupEligibleFor({ live: true, trigger: 'scheduled', env: {} }).ok)
  // 🔴 plist — consumer 를 지나 같은 러너를 부른다
  const xml = renderCommentRunnerPlist({ npxPath: '/n/npx', runtimeRoot: '/rt', logDir: '/log', nodeBinDir: '/n' })
  const args = [...(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1])
  check('⑨ 🔴 댓글 러너 plist 가 consumer(--by=comment)를 지나 persona-comment-loop --live 를 부른다',
    JSON.stringify(args) === JSON.stringify(['/n/npx', 'tsx', '/rt/scripts/stage-consume-exec.mts', '--by=comment', '--',
      '/n/npx', 'tsx', '/rt/scripts/persona-comment-loop.mts', '--live']), JSON.stringify(args))
  check('⑨ 댓글 consumer 종류가 정본 목록에 있다', (DECISION_CONSUMERS as readonly string[]).includes(COMMENT_CONSUMER_BY))
  check('⑨ 🔴 plist 가 단계 env 를 직접 적지 않는다', !/SORAN_(RELEASE_STAGE|CAPACITY_STAGE|STAGE_DECISION_DATE)/.test(xml))
}

// ═════════ ⑩ 추가 효율 보정 — dedupKey 선제 제거 · 최신 글 우선 구조 ═════════
{
  const runSrc = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  check('⑩ 🔴 run 파일에 dedupKey 선제 제거 쿼리가 있다(provider 전에 기존 키 확인)',
    runSrc.includes('existingDedupKeys') && runSrc.includes('dedupKey: { in:'))
  // 🔴 (2026-11-14 H1) 대상은 하나씩 — 시도 한 번 = 호출 1 · 적재 1. 회차 호출 상한은 min(호출 예산, 계획 상한)
  check('⑩ 🔴 run 파일이 대상 하나씩 부른다(providerCallLimit 1 · limit 1) — 다음 대상은 이 결과를 분류한 뒤 고른다',
    runSrc.includes('targets: [target],') && runSrc.includes('providerCallLimit: 1, limit: 1, oneCreatedPerPost: true, beforeProvider'))
  check('⑩ 🔴 run 파일 회차 호출 상한이 min(회차 판정 호출 예산, followupPlanCap(allowed)) 다',
    runSrc.includes('providerCallBudget: Math.min(tick.providerCallBudget, followupPlanCap(allowed))'))
  check('⑩ 🔴 dedupKey 선제 제거가 글 순서 정하기보다 앞이다(이미 있는 열쇠는 후보에 없다)',
    runSrc.indexOf('existingDedupKeys.has(r.go.key)') > 0
    && runSrc.indexOf('existingDedupKeys.has(r.go.key)') < runSrc.indexOf('const ordered = orderFollowupGo(eligibleReady)'))
  check('⑩ 🔴 run 파일 orderFollowupGo 호출에 publishedAtMs 가 있다(최신 글 우선)',
    runSrc.includes('publishedAtMs'))
  check('⑩ 🔴 run 이 글쓴이 자리 입력에 authorReply 를 싣는다', runSrc.includes("...(seatGo.speaker.kind === 'author' ? { authorReply: true as const } : {})"))
}

// ═════════ ⑪ 2026-10-24 D10 근본 보정 — 글쓴이 답글 · 첫 댓글의 대화 기능 · 총량 ═════════
{
  const at = T0 + 200 * MIN
  const fxFacts = (comments: FxComment[]) => factsOf(FX_POST, { post: {}, comments })
  const goOf = (f: FollowupModule.FollowupPostFacts) => { const v = M.judgeFollowupPost(f, at); return v.verdict === 'GO' ? v : null }
  const cands = (ids: string[], capped: string[] = []): FollowupModule.FollowupPersonaCandidate[] =>
    ids.map((personaId) => ({ personaId, eligible: true, followupsToday: capped.includes(personaId) ? 3 : 0 }))
  const first: FxComment = { id: 'c1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }

  // 1 · 글쓴이가 다른 Persona 의 질문에 답한다 — 화자는 서버가 고정한다
  const g1 = goOf(fxFacts([first]))
  check('⑪ 🔴 다른 Persona 질문 → 글쓴이 답글 자리(화자 고정 pA)',
    g1 !== null && g1.target.kind === 'reply' && g1.target.commentId === 'c1' && g1.speaker.kind === 'author' && g1.speaker.personaId === 'pA',
    JSON.stringify(g1?.speaker))
  check('⑪ 🔴 글쓴이 답글 자리 → 다른 후보가 많아도 글쓴이를 고른다',
    g1 !== null && M.pickFollowupPersona(g1, FX_POST, cands(['pZ', 'pA', 'pY']), 3).personaId === 'pA')
  check('⑪ 🔴 글쓴이가 하루 상한이면 비운다 — 다른 Persona 로 바꾸지 않는다',
    g1 !== null && M.pickFollowupPersona(g1, FX_POST, cands(['pZ', 'pA'], ['pA']), 3).personaId === null)
  check('⑪ 🔴 글쓴이가 후보에 없으면(이번 회차 사용 · 자격) 비운다',
    g1 !== null && M.pickFollowupPersona(g1, FX_POST, cands(['pZ', 'pY']), 3).personaId === null)
  const promptInput = {
    personaCode: 'P01', reactionRole: 'experience',
    persona: { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, voiceCore: {}, voiceVariations: {}, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] },
    post: { id: 'p', title: '요즘 밤마다 잠이 안 와요', bodyDigest: '새벽 세 시만 되면 눈이 떠져요.', boardLabel: 'FREE', existingCommentDigests: ['그럴 땐 뭐 하세요?'], replyToDigest: '그럴 땐 뭐 하세요?' },
    voice: {}, memory: { has: false, note: '' }, fingerprint: 'x',
  } as unknown as CommentInput
  const authorPrompt = toPromptPost({ ...promptInput, post: { ...promptInput.post, authorReply: true } } as CommentInput).content
  check('⑪ 글쓴이 답글 입력에만 "당신이 쓴 글" 줄이 붙는다',
    authorPrompt.includes('[이 글은 당신이 쓴 글입니다') && !toPromptPost(promptInput).content.includes('당신이 쓴 글'))
  // 🔴 글쓴이 답글의 관문 입력 — 자기 글이 ⑦ 근거가 된다. 남의 글에 다는 댓글은 그 글을 자기 근거로 삼지 않는다
  const authorInput = { ...promptInput, post: { ...promptInput.post, authorReply: true } } as CommentInput
  const gateSrc = [authorInput.post.title, authorInput.post.bodyDigest, ...authorInput.post.existingCommentDigests]
  const authorGate = toGateInput({ input: authorInput, text: '새벽 세 시만 되면 눈이 떠져서 그냥 일어나 있어요', sourceTexts: gateSrc })
  const otherGate = toGateInput({ input: promptInput, text: '저도 그래요', sourceTexts: gateSrc })
  check('⑪ 🔴 글쓴이 답글 — ① 유출 대조(sourceTexts)는 줄지 않는다', authorGate.sourceTexts.length === gateSrc.length)
  check('⑪ 🔴 글쓴이 답글 — 자기 글이 자기 말의 근거에 실린다',
    (authorGate.personaGrounding ?? '').includes(authorInput.post.bodyDigest) && (authorGate.personaGrounding ?? '').includes(authorInput.post.title))
  check('⑪ 🔴 남의 글에 다는 댓글 — 그 글(제목·본문)을 자기 근거로 삼지 않는다',
    !(otherGate.personaGrounding ?? '').includes(promptInput.post.bodyDigest) && !(otherGate.personaGrounding ?? '').includes(promptInput.post.title))

  // 2 · 자리 — 계획이 정한 종류가 먼저, 나머지 종류가 뒤다(한 자리가 막혀도 넘어갈 곳이 있다)
  const seatsAt = (f: FollowupModule.FollowupPostFacts, ordinal: number) => M.followupSeatsOf(f, ordinal).seats
  const shown = (f: FollowupModule.FollowupPostFacts, ordinal: number) =>
    seatsAt(f, ordinal).map((x) => `${x.target.kind === 'reply' ? x.target.commentId : 'post'}/${x.speaker.kind}`).join(',')
  check('⑪ 🔴 2번 자리(계획: 글쓴이 답글) — 글쓴이 답글 · 글에 답 · 새 사람의 답글 순', shown(fxFacts([first]), 2) === 'c1/author,post/other,c1/other', shown(fxFacts([first]), 2))
  const withMember = fxFacts([{ id: 'm1', atMin: 5, origin: 'MEMBER', member: 'u1' }, first])
  check('⑪ 🔴 Persona 에게 오지 않은 실회원 댓글(최상위)은 어떤 자리의 답글 대상도 아니다(글쓴이 포함)',
    seatsAt(withMember, 2).length > 0 && seatsAt(withMember, 2).every((x) => x.target.kind === 'post' || x.target.commentId === 'c1'), shown(withMember, 2))
  const a1: FxComment = { id: 'a1', atMin: 60, parent: 'c1', origin: 'PERSONA', persona: 'pA', provenance: 'followup' }
  const authorAnswered = fxFacts([first, a1])
  check('⑪ 🔴 글쓴이가 답하면 그 댓글을 쓴 사람이 답에 한 번 더 올 수 있다 — 3번 자리(계획: 글에 답)는 글이 먼저',
    shown(authorAnswered, 3) === 'post/other,a1/returning', shown(authorAnswered, 3))
  const back = seatsAt(authorAnswered, 3).find((x) => x.speaker.kind === 'returning')
  const g3 = goOf(authorAnswered)
  check('⑪ 🔴 돌아오는 자리는 그 사람(pB) 하나뿐이다 — 이미 단 사람이어도 고르고, 없으면 비운다',
    back !== undefined && back.speaker.kind === 'returning' && back.speaker.personaId === 'pB' && g3 !== null
    && M.pickFollowupPersona({ ...g3, speaker: back.speaker }, FX_POST, cands(['pZ', 'pB']), 3).personaId === 'pB'
    && M.pickFollowupPersona({ ...g3, speaker: back.speaker }, FX_POST, cands(['pZ']), 3).personaId === null)
  check('⑪ 🔴 글에 답하는 자리는 글쓴이·이미 단 Persona 를 빼고 고른다',
    g3 !== null && g3.target.kind === 'post' && M.pickFollowupPersona(g3, FX_POST, cands(['pA', 'pB', 'pZ']), 3).personaId === 'pZ')
  const repliedToAuthor = fxFacts([first, a1, { id: 'c2', atMin: 100, parent: 'a1', origin: 'PERSONA', persona: 'pC', provenance: 'followup' }])
  check('⑪ 🔴 글쓴이 댓글에 달린 답 — 글쓴이를 "돌아온 사람"으로 세우지 않고, 계획이 글에 답인 4번 자리를 글쓴이가 대신 서지도 않는다',
    shown(repliedToAuthor, 4) === 'post/other,c2/other', shown(repliedToAuthor, 4))
  const twice = fxFacts([first, a1,
    { id: 'b2', atMin: 100, parent: 'a1', origin: 'PERSONA', persona: 'pB', provenance: 'followup' },
    { id: 'a2', atMin: 140, parent: 'b2', origin: 'PERSONA', persona: 'pA', provenance: 'followup' }])
  check('⑪ 🔴 한 사람은 한 글에 두 번까지 — 세 번째로 돌아오는 자리는 없다', shown(twice, 5) === 'post/other', shown(twice, 5))
  const later = fxFacts([first, a1, { id: 'c2', atMin: 100, origin: 'PERSONA', persona: 'pC', provenance: 'followup' }])
  check('⑪ 🔴 막힌 자리의 대체는 새 사람·돌아온 사람뿐이다 — 답할 댓글이 열려 있어도 글쓴이는 계획 밖 자리에 서지 않는다',
    shown(later, 4) === 'post/other,a1/returning', shown(later, 4))
  const authorAtMax = fxFacts([first, a1,
    { id: 'c2', atMin: 100, origin: 'PERSONA', persona: 'pC', provenance: 'followup' },
    { id: 'a2', atMin: 140, parent: 'c2', origin: 'PERSONA', persona: 'pA', provenance: 'followup' },
    { id: 'c3', atMin: 180, parent: 'a2', origin: 'PERSONA', persona: 'pD', provenance: 'followup' },
    { id: 'a3', atMin: 220, parent: 'c3', origin: 'PERSONA', persona: 'pA', provenance: 'followup' },
    { id: 'c4', atMin: 260, origin: 'PERSONA', persona: 'pE', provenance: 'followup' },
  ])
  check('⑪ 🔴 글쓴이가 세 번 답한 뒤에는 글쓴이 자리가 없다(계획이 글쓴이 답글이어도 다른 자리로)',
    seatsAt(authorAtMax, 8).length > 0 && !seatsAt(authorAtMax, 8).some((x) => x.speaker.kind === 'author'), shown(authorAtMax, 8))
  const third = seatsAt(fxFacts([first]), 3)[0]!
  // 🔴 댓글 ②(12-05) — 모양 표에 부드러운 다른 의견이 들어와 이 자리(같은 씨앗)의 모양이 경험 → 반박으로 옮겼다(크기 · 종류 · 간격은 그대로)
  check('⑪ 역할 — 계획의 모양(3번: 부드러운 다른 의견)이 맨 앞이고, 입력이 안 서면 넘어갈 역할(반박 없이 넷)이 뒤에 있다',
    third.target.kind === 'post' && third.roles[0] === 'rebuttal' && new Set(third.roles).size === 5 && !third.roles.slice(1).includes('rebuttal'), third.roles.join(','))

  // 6 · 총량 상한 — 글쓴이 답글도 글당 10건에 센다
  const full = fxFacts([
    first,
    { id: 'a1', atMin: 60, parent: 'c1', origin: 'PERSONA', persona: 'pA', provenance: 'followup' },
    { id: 'c2', atMin: 100, parent: 'a1', origin: 'PERSONA', persona: 'pC', provenance: 'followup' },
    { id: 'c3', atMin: 140, origin: 'PERSONA', persona: 'pD', provenance: 'followup' },
    { id: 'c4', atMin: 180, parent: 'c3', origin: 'PERSONA', persona: 'pE', provenance: 'followup' },
    { id: 'c5', atMin: 220, parent: 'c4', origin: 'PERSONA', persona: 'pF', provenance: 'followup' },
    { id: 'c6', atMin: 260, parent: 'c5', origin: 'PERSONA', persona: 'pG', provenance: 'followup' },
    { id: 'c7', atMin: 300, parent: 'c2', origin: 'PERSONA', persona: 'pH', provenance: 'followup' },
    { id: 'c8', atMin: 340, parent: 'c7', origin: 'PERSONA', persona: 'pI', provenance: 'followup' },
    { id: 'c9', atMin: 380, parent: 'c8', origin: 'PERSONA', persona: 'pJ', provenance: 'followup' },
  ])
  const v6 = M.judgeFollowupPost(full, T0 + 500 * MIN)
  check('⑪ 🔴 글쓴이 답글 포함 Persona 10건 → STOP(이 글의 계획 10건)', v6.verdict === 'STOP' && v6.reason.includes('대화 계획 10건'), `${v6.verdict} · ${v6.reason}`)
}

// ═════════ ⑫ H1 — 실패 분류 · 최소 범위 격리 · KST 자정 · 같은 회차 재선정 후보 ═════════
{
  const C = M.classifyFollowupFailure
  const cases: [string, Parameters<typeof C>[0], ReturnType<typeof C>][] = [
    ['⑧ regenerate → Persona', { step: 'ENQUEUE_BLOCKED', failedGates: ['⑧:regenerate'] }, 'FU_PERSONA_DAY'],
    ['⑦ 설정 모순 · 근거 없는 경험 → 글 × Persona(본문 탓 — 그 사람을 하루 빼지 않는다)', { step: 'ENQUEUE_BLOCKED', failedGates: ['⑦:regenerate'] }, 'FU_COMBO_DAY'],
    ['⑦:notRun 은 Persona 실패가 아니다 → 글 × Persona', { step: 'ENQUEUE_BLOCKED', failedGates: ['⑦:notRun', '③:regenerate'] }, 'FU_COMBO_DAY'],
    ['⑧:notRun 은 Persona 실패가 아니다 → 글 × Persona', { step: 'ENQUEUE_BLOCKED', failedGates: ['⑧:notRun', '③:reject'] }, 'FU_COMBO_DAY'],
    ['🔴 신규 Persona 의 ③ 탈락(⑧ 미실행 꼬리표) → 글 × Persona — 꼬리표가 아니라 막은 관문이 정한다',
      { step: 'ENQUEUE_BLOCKED', failedGates: ['③:regenerate', '⑧:notRun'], blockCodes: ['BOOTSTRAP_CLAIM_INVALID'] }, 'FU_COMBO_DAY'],
    ['🔴 신규 Persona 의 ⑦ 탈락(⑧ 미실행 꼬리표) → 글 × Persona',
      { step: 'ENQUEUE_BLOCKED', failedGates: ['⑦:regenerate', '⑧:notRun'], blockCodes: ['BOOTSTRAP_CLAIM_INVALID'] }, 'FU_COMBO_DAY'],
    ['BOOTSTRAP_NEEDS_HUMAN 꼬리표 + 글 쪽 실패 → 글', { step: 'ENQUEUE_BLOCKED', blockCodes: ['BOOTSTRAP_NEEDS_HUMAN', 'POST_NOT_PUBLISHED'] }, 'FU_POST_DAY'],
    ['⑧ 가 실제로 막았으면 꼬리표가 있어도 Persona', { step: 'ENQUEUE_BLOCKED', failedGates: ['⑧:regenerate'], blockCodes: ['BOOTSTRAP_CLAIM_INVALID'] }, 'FU_PERSONA_DAY'],
    ['PERSONA_REAL_MEMBER → Persona', { step: 'ENQUEUE_BLOCKED', blockCodes: ['PERSONA_REAL_MEMBER'] }, 'FU_PERSONA_DAY'],
    ['PROMPT_BLOCKED → Persona', { step: 'PROVIDER_FAILED', errorCode: 'PROMPT_BLOCKED' }, 'FU_PERSONA_DAY'],
    ['POST_PERSONA_COMMENTS_FULL → 글', { step: 'ENQUEUE_BLOCKED', blockCodes: ['POST_PERSONA_COMMENTS_FULL'] }, 'FU_POST_DAY'],
    ['writer POST_GONE → 글', { step: 'WRITE_FAILED', writeCode: 'POST_GONE' }, 'FU_POST_DAY'],
    ['writer BOARD_CHANGED → 글', { step: 'WRITE_FAILED', writeCode: 'BOARD_CHANGED' }, 'FU_POST_DAY'],
    ['FOLLOWUP_TEXT_DUP → 글 × Persona', { step: 'PROVIDER_FAILED', errorCode: 'FOLLOWUP_TEXT_DUP' }, 'FU_COMBO_DAY'],
    ['PARSE_FAILED → 글 × Persona', { step: 'PARSE_FAILED' }, 'FU_COMBO_DAY'],
    ['writer DUPLICATE → 글 × Persona', { step: 'WRITE_FAILED', writeCode: 'DUPLICATE' }, 'FU_COMBO_DAY'],
    ['미완 STARTED → 글 × Persona(넓히지 않는다)', { step: 'STARTED' }, 'FU_COMBO_DAY'],
    ['HTTP_429 → 일시', { step: 'PROVIDER_FAILED', errorCode: 'HTTP_429' }, 'FU_TRANSIENT'],
    ['HTTP_503 → 일시', { step: 'PROVIDER_FAILED', errorCode: 'HTTP_503' }, 'FU_TRANSIENT'],
    ['NETWORK → 일시', { step: 'PROVIDER_FAILED', errorCode: 'NETWORK' }, 'FU_TRANSIENT'],
    ['TIMEOUT → 일시', { step: 'PROVIDER_FAILED', errorCode: 'TIMEOUT' }, 'FU_TRANSIENT'],
    ['LEDGER_BLOCKED_CAP → 일시', { step: 'PROVIDER_FAILED', errorCode: 'LEDGER_BLOCKED_CAP' }, 'FU_TRANSIENT'],
    ['writer ERROR(DB · IO) → 일시', { step: 'WRITE_FAILED', writeCode: 'ERROR' }, 'FU_TRANSIENT'],
    ['HTTP_400(요청 모양 거부) → 멈춤', { step: 'PROVIDER_FAILED', errorCode: 'HTTP_400' }, 'FU_HALT'],
    ['모르는 provider 코드 → 멈춤', { step: 'PROVIDER_FAILED', errorCode: 'WHAT_IS_THIS' }, 'FU_HALT'],
    ['모르는 writer 코드 → 멈춤', { step: 'WRITE_FAILED', writeCode: 'WHAT_IS_THIS' }, 'FU_HALT'],
    ['내부 TEXT_EMPTY → 멈춤', { step: 'ENQUEUE_BLOCKED', blockCodes: ['TEXT_EMPTY'] }, 'FU_HALT'],
    ['적재 ENQUEUED → 실패 아님', { step: 'ENQUEUED' }, null],
    ['dry-run WRITE_SKIPPED → 실패 아님', { step: 'WRITE_SKIPPED' }, null],
  ]
  for (const [name, input, want] of cases) {
    const got = C(input)
    check(`⑫ 분류 — ${name}`, got === want, got === want ? '' : `${String(got)} ≠ ${String(want)}`)
  }
  check('⑫ 🔴 일시 · 멈춤만 회차를 멈춘다(Persona · 글 · 쌍 실패는 같은 회차에서 다음 후보로 간다)',
    M.followupFailureHaltsRound('FU_TRANSIENT') && M.followupFailureHaltsRound('FU_HALT')
    && !M.followupFailureHaltsRound('FU_PERSONA_DAY') && !M.followupFailureHaltsRound('FU_POST_DAY') && !M.followupFailureHaltsRound('FU_COMBO_DAY'))

  // 격리 범위 — 분류마다 정확히 한 집합 · 일시 실패는 어디에도 없다
  const at = { postId: 'post-1', personaCode: 'pc-a' }
  const isoOf = (code: Parameters<typeof M.addFollowupIsolation>[2]) => {
    const iso = M.emptyFollowupIsolation()
    M.addFollowupIsolation(iso, at, code)
    return iso
  }
  const sizes = (iso: ReturnType<typeof isoOf>) => `${iso.personaCodes.size}/${iso.postIds.size}/${iso.postPersonaKeys.size}`
  const pIso = isoOf('FU_PERSONA_DAY')
  check('⑫ 🔴 Persona 실패 → 그 Persona 만(글 전체를 막지 않는다)',
    sizes(pIso) === '1/0/0' && M.followupIsolationReason(pIso, { postId: 'post-1', personaCode: 'pc-b' }) === null
    && M.followupIsolationReason(pIso, { postId: 'post-2', personaCode: 'pc-a' }) !== null, sizes(pIso))
  const gIso = isoOf('FU_POST_DAY')
  check('⑫ 🔴 글 실패 → 그 글만(그 Persona 는 다른 글에서 산다)',
    sizes(gIso) === '0/1/0' && M.followupIsolationReason(gIso, { postId: 'post-2', personaCode: 'pc-a' }) === null
    && M.followupIsolationReason(gIso, { postId: 'post-1', personaCode: 'pc-b' }) !== null, sizes(gIso))
  for (const code of ['FU_COMBO_DAY', 'FU_HALT'] as const) {
    const cIso = isoOf(code)
    check(`⑫ 🔴 ${code} → 그 글 × Persona 쌍만`,
      sizes(cIso) === '0/0/1' && M.followupIsolationReason(cIso, at) !== null
      && M.followupIsolationReason(cIso, { postId: 'post-1', personaCode: 'pc-b' }) === null
      && M.followupIsolationReason(cIso, { postId: 'post-2', personaCode: 'pc-a' }) === null, sizes(cIso))
  }
  check('⑫ 🔴 일시 실패 · 적재 → 아무것도 격리하지 않는다',
    sizes(isoOf('FU_TRANSIENT')) === '0/0/0' && sizes(isoOf(null)) === '0/0/0')

  // KST 자정 — 시도한 날 23:59:59.999 KST 까지 · 다음 날 00:00 KST 에 풀린다(영구 차단 목록 없음)
  const pub = Date.parse('2026-11-13T22:00:00+09:00')
  const tried = Date.parse('2026-11-13T23:10:00+09:00')
  const entry = (o: Partial<AttemptEntry>): AttemptEntry => ({
    postId: 'post-1', personaCode: 'pc-a', reactionRole: 'experience', postPublishedAtMs: pub, attemptedAtMs: tried,
    step: 'ENQUEUE_BLOCKED', failedGates: ['⑧:regenerate'], blockCodes: ['FU_PERSONA_DAY'], ...o,
  })
  check('⑫ KST 자정 — kstDayEndMs 는 그날 23:59:59.999 KST',
    M.kstDayEndMs(tried) === Date.parse('2026-11-14T00:00:00+09:00') - 1, new Date(M.kstDayEndMs(tried)).toISOString())
  const before = M.followupIsolationOf([entry({})], Date.parse('2026-11-13T23:59:59.999+09:00'))
  const after = M.followupIsolationOf([entry({})], Date.parse('2026-11-14T00:00:00+09:00'))
  check('⑫ 🔴 KST 23:59:59.999 에는 격리 · 00:00 에는 풀린다',
    before.personaCodes.has('pc-a') && after.personaCodes.size === 0, `${sizes(before)} → ${sizes(after)}`)
  check('⑫ 🔴 파일에 적힌 FU 코드가 다시 판정보다 먼저다(글 실패로 적었으면 Persona 로 넓히지 않는다)',
    M.followupFailureCodeOf(entry({ blockCodes: ['FU_POST_DAY'] })) === 'FU_POST_DAY'
    && M.followupFailureCodeOf(entry({ blockCodes: [] })) === 'FU_PERSONA_DAY')

  // lane — 일시 · 적재만 다시 시작할 수 있다 · 마지막 방어선
  const L = M.FOLLOWUP_ATTEMPT_LANE
  check('⑫ 🔴 lane 재시작 — 일시 실패 · 적재는 새 시작으로 바꾼다',
    L.replaceableOnRestart(entry({ step: 'PROVIDER_FAILED', failedGates: [], blockCodes: ['FU_TRANSIENT'] }))
    && L.replaceableOnRestart(entry({ step: 'ENQUEUED', failedGates: [], blockCodes: [] })))
  check('⑫ 🔴 lane 재시작 — Persona · 글 · 쌍 · 멈춤 · 미완은 바꾸지 않는다',
    (['FU_PERSONA_DAY', 'FU_POST_DAY', 'FU_COMBO_DAY', 'FU_HALT'] as const)
      .every((c) => !L.replaceableOnRestart(entry({ blockCodes: [c] })))
    && !L.replaceableOnRestart(entry({ step: 'STARTED', failedGates: [], blockCodes: [] })))
  const live = [entry({})]
  check('⑫ 🔴 lane 마지막 방어선 — 오늘 격리된 Persona 의 다른 글 시작을 거절 · 다른 Persona 는 받는다',
    L.startBlockedBy(live, entry({ postId: 'post-2', step: 'STARTED', failedGates: [], blockCodes: [] })) !== null
    && L.startBlockedBy(live, entry({ personaCode: 'pc-b', step: 'STARTED', failedGates: [], blockCodes: [] })) === null)
  check('⑫ 🔴 lane 마지막 방어선 — 일시 실패 기억은 아무 시작도 막지 않는다',
    L.startBlockedBy([entry({ step: 'PROVIDER_FAILED', failedGates: [], blockCodes: ['FU_TRANSIENT'] })],
      entry({ postId: 'post-2', step: 'STARTED', failedGates: [], blockCodes: [] })) === null)

  // 후보 — 자격 · 격리 · 이번 회차 사용 · 이 글에서 시도함
  const facts = (code: string, o: Partial<Parameters<typeof M.followupPersonaCandidates>[0]['personas'][number]> = {}) => ({
    code, personaId: `id-${code}`, active: true, realMember: false, profileComplete: true, voiceCapable: true, followupsToday: 0, capBlocked: null,
    activeHours: null, ...o,
  })
  const iso = M.emptyFollowupIsolation()
  M.addFollowupIsolation(iso, { postId: 'post-1', personaCode: 'pc-iso' }, 'FU_PERSONA_DAY')
  M.addFollowupIsolation(iso, { postId: 'post-1', personaCode: 'pc-pair' }, 'FU_COMBO_DAY')
  const cands = M.followupPersonaCandidates({
    postId: 'post-1',
    personas: [
      facts('pc-ok'), facts('pc-real', { realMember: true }), facts('pc-off', { active: false }),
      facts('pc-noprof', { profileComplete: false }), facts('pc-novoice', { voiceCapable: false }),
      facts('pc-noid', { personaId: null }), facts('pc-iso'), facts('pc-pair'), facts('pc-used'),
      facts('pc-cap', { capBlocked: '오늘 2건 발행 — dailyCap 2 초과' }),
    ],
    isolation: iso, usedPersonaIds: new Set(['id-pc-used']), nowMs: T0,
  }).map((c) => c.personaId)
  check('⑫ 🔴 후보 — 실회원 · 비활성 · 프로필 · 말투 · 카드 상한 · 격리 · 쌍 · 이번 회차 사용을 전부 빼고 정상 Persona 만 남는다',
    cands.length === 1 && cands[0] === 'id-pc-ok', cands.join(','))
  const otherPost = M.followupPersonaCandidates({
    postId: 'post-2', personas: [facts('pc-pair')], isolation: iso, usedPersonaIds: new Set(), nowMs: T0,
  })
  check('⑫ 🔴 쌍 격리는 다른 글의 그 Persona 를 막지 않는다', otherPost.length === 1)

  {
    // 🔴 첫 댓글 몫과 추가 댓글 몫 분리 — 첫 댓글이 회차 유료 요청을 다 써도 추가 댓글의 회차 상한은 줄지 않는다
    const firstRun = 'comment-loop-20261119080700'
    const fuRun = M.followupLedgerRunIdOf(firstRun)
    const paid = (runId: string, n: number) => Array.from({ length: n }, (_, k) => ({
      id: `${runId}-${k}`, runId, at: new Date(T0).toISOString(), stage: 'commentGen', model: 'm', status: 'settled', reservedUsd: 0.002, settledUsd: 0.0016,
    })) as unknown as Parameters<typeof runPaidCountOf>[0]
    const ledger = [...paid(firstRun, 6)]
    const PROFILE = fx.profiles.approved as FollowupModule.FollowupProfile
    const cap = M.followupRunRequestCap(PROFILE, 'd10')
    const tickFull = tick({})
    check('⑫ 🔴 추가 댓글은 자기 장부 회차를 쓴다 — 첫 댓글이 6건을 쓴 회차에도 추가 댓글 회차 사용량은 0 에서 시작한다',
      fuRun !== firstRun && runPaidCountOf(ledger, firstRun) === 6 && runPaidCountOf(ledger, fuRun) === 0)
    check('⑫ 🔴 추가 댓글 장부 회차 상한 = profile 회차 상한의 호출 몫 — 회차 판정이 허락한 호출을 장부가 RUN_CAP 으로 막지 않는다',
      cap === M.followupPlanCap(PROFILE.runMax) && tickFull.providerCallBudget <= cap && tickFull.allowed === PROFILE.runMax, `${cap} · ${tickFull.detail}`)
    check('⑫ 🔴 profile 이 없거나 단계가 다르면 추가 댓글 장부 회차 상한 0', M.followupRunRequestCap(null, 'd10') === 0 && M.followupRunRequestCap(PROFILE, null) === 0)
  }
  check('⑫ 호출 상한 — followupPlanCap(allowed) = allowed × 2 · 글당 회차 시도 2',
    M.followupPlanCap(0) === 0 && M.followupPlanCap(3) === 6 && M.FOLLOWUP_ATTEMPTS_PER_POST_PER_TICK === 2)
}

// ═════════ ⑫-2 활동 시간 — 새 사람 자리는 지금(KST)이 카드 activeHours 안인 사람만. 글쓴이 자리 · 사실 없음은 묻지 않는다 ═════════
{
  const at = T0 + 200 * MIN
  const first: FxComment = { id: 'c1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }
  const v = M.judgeFollowupPost(factsOf(FX_POST, { post: {}, comments: [first] }), at)
  const g = v.verdict === 'GO' ? v : null
  check('⑫-2 준비 — 글쓴이 답글 자리 GO(화자 pA)', g !== null && g.speaker.kind === 'author' && g.speaker.personaId === 'pA', v.reason)
  if (g !== null) {
    const goOther = { ...g, speaker: { kind: 'other' as const } }
    const ord = String(goOther.ordinal)
    // 🔴 03:10 KST = 전날 18:10 UTC — UTC 시로 재면 새벽 Persona 가 빠지고 낮 Persona 가 남는다
    const DAWN = Date.parse('2026-10-13T03:10:00+09:00')
    const fact = (personaId: string, activeHours: FollowupModule.FollowupPersonaFacts['activeHours']): FollowupModule.FollowupPersonaFacts => ({
      code: `c-${personaId}`, personaId, active: true, realMember: false, profileComplete: true, voiceCapable: true,
      followupsToday: 0, capBlocked: null, activeHours,
    })
    const candsAt = (nowMs: number, ps: FollowupModule.FollowupPersonaFacts[]) => M.followupPersonaCandidates({
      postId: FX_POST, personas: ps, isolation: M.emptyFollowupIsolation(), usedPersonaIds: new Set(), nowMs,
    })
    // 🔴 씨앗 순서로는 낮 Persona 가 먼저인 이름을 고른다 — 필터가 없으면 낮 Persona 가 뽑혀 이 반례가 빨개진다
    let k = 0
    const rank = (id: string) => unitOf('followup-persona', FX_POST, ord, id)
    while (!(rank(`pDay${k}`) < rank(`pDawn${k}`))) k += 1
    const day = fact(`pDay${k}`, [[10, 13], [21, 23]])
    const dawn = fact(`pDawn${k}`, [[2, 5]])
    const c1 = candsAt(DAWN, [day, dawn])
    const p1 = M.pickFollowupPersona(goOther, FX_POST, c1, 3)
    check('⑫-2 🔴 ① 새벽 03시 — 활동 시간 밖(10~13·21~23) Persona 는 새 사람 자리 pool 에서 빠지고 안(02~05)인 Persona 가 뽑힌다',
      c1.find((c) => c.personaId === day.personaId)?.activeNow === false && c1.find((c) => c.personaId === dawn.personaId)?.activeNow === true
      && p1.personaId === dawn.personaId && rank(day.personaId!) < rank(dawn.personaId!), JSON.stringify({ p1, c1 }))
    check('⑫-2 🔴 ① 시각 경계는 [시작, 끝) KST — 02:00 안 · 05:00 밖 · 12:30 낮 Persona 안',
      M.inActiveHoursKst([[2, 5]], Date.parse('2026-10-13T02:00:00+09:00'))
      && !M.inActiveHoursKst([[2, 5]], Date.parse('2026-10-13T05:00:00+09:00'))
      && !M.inActiveHoursKst([[2, 5]], Date.parse('2026-10-13T01:59:59+09:00'))
      && M.inActiveHoursKst([[10, 13], [21, 23]], Date.parse('2026-10-13T12:30:00+09:00'))
      && M.pickFollowupPersona(goOther, FX_POST, candsAt(Date.parse('2026-10-13T12:30:00+09:00'), [day, dawn]), 3).personaId === day.personaId)
    const p2 = M.pickFollowupPersona(goOther, FX_POST, candsAt(DAWN, [day, fact('pNoon', [[12, 14]])]), 3)
    check('⑫-2 🔴 ② 전부 활동 시간 밖이면 고를 사람 없음 — 사유에 「활동 시간」(🟣 12-12 A4 · dry-run 이 빈 pool 건너뜀을 따로 센다)',
      p2.personaId === null && 'reason' in p2 && p2.reason.startsWith('이을 수 있는 Persona 가 없다') && p2.reason.includes('활동 시간'), JSON.stringify(p2))
    // 🔴 🟣 12-12 A7 반례 — 23시 시작 3시간 구간은 `[[0, 2], [23, 24]]` 로 적힌다. 00시 · 01시 pool 에 들어야 한다
    const MIDNIGHT: [number, number][] = [[0, 2], [23, 24]]
    const late = fact(`pLate${k}`, MIDNIGHT)
    const atKst = (hhmm: string) => Date.parse(`2026-10-13T${hhmm}:00+09:00`)
    check('⑫-2 🔴 ⑤ 자정 넘김(23시 시작 3h) — 23:30 · 00:30 · 01:30 안 · 02:00 밖 · 22:59 밖 · 그 Persona 가 00시 · 01시 pool 에서 뽑힌다',
      M.inActiveHoursKst(MIDNIGHT, atKst('23:30')) && M.inActiveHoursKst(MIDNIGHT, atKst('00:30')) && M.inActiveHoursKst(MIDNIGHT, atKst('01:30'))
      && !M.inActiveHoursKst(MIDNIGHT, atKst('02:00')) && !M.inActiveHoursKst(MIDNIGHT, atKst('22:59'))
      && M.pickFollowupPersona(goOther, FX_POST, candsAt(atKst('00:30'), [day, late]), 3).personaId === late.personaId
      && M.pickFollowupPersona(goOther, FX_POST, candsAt(atKst('01:30'), [day, late]), 3).personaId === late.personaId)
    check('⑫-2 🔴 ⑤ 판독 함수는 하나 — 필터와 측정(24칸)이 같은 시를 센다(A7)',
      [0, 1, 2, 22, 23].every((h) => M.hourInActiveHours(MIDNIGHT, h) === (measureActiveHours([MIDNIGHT]).perHour[h] === 1))
      && measureActiveHours([MIDNIGHT]).perHour.reduce((a, b) => a + b, 0) === 3
      && validateRhythm({ activeHours: MIDNIGHT, weekdayBias: 0.5, burstiness: 0.3 }) === null)
    const none = fact('pNone', null)
    const c3 = candsAt(DAWN, [day, none])
    check('⑫-2 🔴 ③ activeHours null(카드 없음 · 깨짐) 은 통과한다 — 사실 부재는 배제가 아니다',
      c3.find((c) => c.personaId === 'pNone')?.activeNow === true && M.pickFollowupPersona(goOther, FX_POST, c3, 3).personaId === 'pNone',
      JSON.stringify(c3))
    check('⑫-2 🔴 ③ DB Json 판독 — 모양이 맞고 validateRhythm 을 통과한 값만 · 깨지면 null',
      JSON.stringify(activeHoursOf({ activeHours: [[10, 13], [21, 23]], weekdayBias: 0.5, burstiness: 0.3 })) === '[[10,13],[21,23]]'
      && activeHoursOf(null) === null && activeHoursOf('x') === null && activeHoursOf({ activeHours: 'x', weekdayBias: 0.5, burstiness: 0.3 }) === null
      && activeHoursOf({ activeHours: [[9, 13], [12, 15]], weekdayBias: 0.5, burstiness: 0.3 }) === null
      && activeHoursOf({ activeHours: [[22, 25]], weekdayBias: 0.5, burstiness: 0.3 }) === null
      && activeHoursOf({ activeHours: [[10, 13]] }) === null)
    // ④ 글쓴이 답글 자리 — 글쓴이(pA)가 활동 시간 밖이어도 선다(그 글을 쓴 사람이다)
    const author = fact('pA', [[10, 13]])
    const c4 = candsAt(DAWN, [author, dawn])
    const seat = M.pickFollowupSeat({
      go: g, postId: FX_POST, candidates: c4, perPersonaDailyMax: 3,
      prepare: (seatGo, id) => ({ ok: true as const, value: `${seatGo.speaker.kind}:${id}` }),
    })
    check('⑫-2 🔴 ④ 글쓴이 답글 자리는 활동 시간을 묻지 않는다 — 03시 · 글쓴이 활동 시간 밖이어도 글쓴이가 선다',
      c4.find((c) => c.personaId === 'pA')?.activeNow === false && M.pickFollowupPersona(g, FX_POST, c4, 3).personaId === 'pA'
      && seat.ok && seat.value === 'author:pA', JSON.stringify(seat))
    // ⑤ 씨앗 불변 — 같은 (글, 순번)은 같은 사람 · 후보 순서와 활동 시간 밖 후보의 있고 없음이 안쪽 순서를 바꾸지 않는다
    const inside = [dawn, none, fact('pDawn2', [[1, 4], [20, 22]]), fact('pDawn3', [[0, 3]])]
    const pick = (ps: FollowupModule.FollowupPersonaFacts[]) => M.pickFollowupPersona(goOther, FX_POST, candsAt(DAWN, ps), 3).personaId
    const base = pick(inside)
    check('⑫-2 🔴 ⑤ 같은 (글, 순번) 같은 사람 — 순서를 뒤집어도 · 밖 후보를 더해도 · 다시 불러도 같다',
      base !== null && pick([...inside].reverse()) === base && pick([day, ...inside, fact('pNoon', [[12, 14]])]) === base && pick(inside) === base
      && [...inside].sort((a, b) => rank(a.personaId!) - rank(b.personaId!))[0]!.personaId === base, String(base))
  }
  // 🔴 운영 소비자 연결 — 러너가 DB 행의 activityRhythm 을 이 사실로 넘기고 회차 시각으로 후보를 만든다(실행 확인은 persona:followup-db-check ⑬)
  const runSrcAh = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  check('⑫-2 🔴 러너 연결 — select activityRhythm · activeHoursOf 판독 · 사실 칸 · 후보에 회차 nowMs',
    runSrcAh.includes('select: { id: true, code: true, activityRhythm: true }') && runSrcAh.includes('activeHoursOf(p.activityRhythm)')
    && runSrcAh.includes('activeHours: activeHoursByCode.get(pe.code) ?? null') && runSrcAh.includes('usedPersonaIds: ex.usedPersonaIds, nowMs })'))
}

// ═════════ ⑬ 한 후보의 실패가 글을 멈추지 않는다 — 자리 넘기기 · 글쓴이 재시도 · 닫힌 행 열쇠 ═════════
{
  const at = T0 + 200 * MIN
  const fxFacts = (comments: FxComment[]) => factsOf(FX_POST, { post: {}, comments })
  const first: FxComment = { id: 'c1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }
  const v = M.judgeFollowupPost(fxFacts([first]), at)
  const go = v.verdict === 'GO' ? v : null
  check('⑬ GO 는 지금 설 수 있는 자리를 전부 준다 — 글쓴이 답글(계획) · 글에 답 · 새 사람 답글',
    go !== null && go.seats.length === 3 && go.seats[0]?.speaker.kind === 'author' && go.seats[0]?.target.kind === 'reply'
    && go.seats[1]?.target.kind === 'post' && go.seats[1]?.speaker.kind === 'other'
    && go.seats[2]?.target.kind === 'reply' && go.seats[2]?.speaker.kind === 'other' && go.target === go.seats[0]?.target,
    JSON.stringify(go?.seats.map((x) => `${x.target.kind}/${x.speaker.kind}`)))
  if (go !== null) {
    const cand = (ids: string[]): FollowupModule.FollowupPersonaCandidate[] => ids.map((personaId) => ({ personaId, eligible: true, followupsToday: 0 }))
    const ok = (seatGo: typeof go, personaId: string) => ({ ok: true as const, value: `${seatGo.target.kind}:${personaId}` })
    // (a) 글쓴이가 오늘 격리돼 후보에 없다 → 그 자리를 건너뛰고 글 자리에 다른 사람이 선다
    const skip = M.pickFollowupSeat({ go, postId: FX_POST, candidates: cand(['pX', 'pY']), perPersonaDailyMax: 3, prepare: ok })
    check('⑬ 🔴 (a) 글쓴이가 못 서도 글이 멈추지 않는다 — 다음 자리에 다른 Persona', skip.ok && skip.personaId !== 'pA', JSON.stringify(skip))
    const authorSeat = M.pickFollowupSeat({ go, postId: FX_POST, candidates: cand(['pX', 'pA']), perPersonaDailyMax: 3, prepare: ok })
    check('⑬ 글쓴이가 설 수 있으면 글쓴이 답글 자리가 먼저다', authorSeat.ok && authorSeat.value === 'reply:pA')
    // (a) 글쓴이의 입력이 서지 않는다 → 같은 자리를 다른 사람으로 바꾸지 않고 다음 자리로
    const authorFail = M.pickFollowupSeat({
      go, postId: FX_POST, candidates: cand(['pX', 'pA']), perPersonaDailyMax: 3,
      prepare: (seatGo, id) => (id === 'pA' ? { ok: false as const, reason: 'pA 입력을 만들지 못했다' } : ok(seatGo, id)),
    })
    check('⑬ 🔴 (a) 글쓴이가 준비에서 막히면 다음 자리로 간다', authorFail.ok && authorFail.personaId === 'pX', JSON.stringify(authorFail))
    // (b) 고른 사람의 입력이 서지 않는다 → 같은 자리의 다음 사람
    const postOnly = { ...go, seats: go.seats.filter((x) => x.target.kind === 'post') }
    const order: string[] = []
    const next = M.pickFollowupSeat({
      go: postOnly, postId: FX_POST, candidates: cand(['pX', 'pY', 'pZ']), perPersonaDailyMax: 3,
      prepare: (seatGo, id) => { order.push(id); return order.length === 1 ? { ok: false as const, reason: `${id} 입력을 만들지 못했다` } : ok(seatGo, id) },
    })
    check('⑬ 🔴 (b) 입력을 못 만든 사람에서 멈추지 않는다 — 같은 자리의 다음 사람이 선다',
      next.ok && order.length === 2 && order[0] !== order[1] && next.personaId === order[1], order.join(','))
    // 끝까지 없으면 실제 사유를 돌려준다
    const none = M.pickFollowupSeat({
      go, postId: FX_POST, candidates: cand(['pX']), perPersonaDailyMax: 3,
      prepare: (_g, id) => ({ ok: false as const, reason: `${id} 는 이 글과 생활사·No-Go 가 충돌한다` }),
      authorWhy: () => '이 글에서 pA 는 오늘(KST) 이미 실패했다',
    })
    check('⑬ 🔴 (a) 설 사람이 없으면 실제 사유를 찍는다(자격·하루 상한 같은 뭉뚱그린 말이 아니다)',
      !none.ok && none.reason.includes('오늘(KST) 이미 실패했다') && none.reason.includes('생활사·No-Go') && !none.reason.includes('자격·하루 상한'),
      none.ok ? '' : none.reason)
  }
  // 글쓴이 사유 — 거르는 순서대로 실제 원인 하나
  const author = { code: 'pc-a', personaId: 'id-a', active: true, realMember: false, profileComplete: true, voiceCapable: true, followupsToday: 0, capBlocked: null, activeHours: null }
  const iso = M.emptyFollowupIsolation()
  M.addFollowupIsolation(iso, { postId: 'post-1', personaCode: 'pc-a' }, 'FU_COMBO_DAY')
  const whyOf = (o: Partial<Parameters<typeof M.followupAuthorUnavailableReason>[0]>) => M.followupAuthorUnavailableReason({
    postId: 'post-1', author, isolation: M.emptyFollowupIsolation(), usedPersonaIds: new Set(), perPersonaDailyMax: 3, ...o,
  })
  check('⑬ 글쓴이 사유 — 격리 · 이번 회차 사용 · 하루 상한 · 카드 상한을 가른다 · 설 수 있으면 null',
    whyOf({}) === null && (whyOf({ isolation: iso }) ?? '').includes('이미 실패')
    && (whyOf({ usedPersonaIds: new Set(['id-a']) }) ?? '').includes('이번 회차')
    && (whyOf({ author: { ...author, followupsToday: 3 } }) ?? '').includes('하루 상한 3')
    && (whyOf({ author: { ...author, capBlocked: '최근 7일 8건 발행 — weeklyCap 8 초과' } }) ?? '').includes('weeklyCap 8 초과'))
  // 글쓴이는 자기 글에서 글 × Persona 하루 격리를 받지 않는다 — 남의 글 · Persona 격리는 그대로
  M.addFollowupIsolation(iso, { postId: 'post-2', personaCode: 'pc-a' }, 'FU_COMBO_DAY')
  M.addFollowupIsolation(iso, { postId: 'post-1', personaCode: 'pc-b' }, 'FU_COMBO_DAY')
  M.addFollowupIsolation(iso, { postId: 'post-9', personaCode: 'pc-v' }, 'FU_PERSONA_DAY')
  const free = M.withoutAuthorOwnPost(iso, [{ postId: 'post-1', personaCode: 'pc-a' }, { postId: 'post-9', personaCode: 'pc-v' }])
  check('⑬ 🔴 (a) 글쓴이는 자기 글에서 하루 격리되지 않는다 — 남의 글 · 다른 사람 · Persona 격리는 그대로',
    M.followupIsolationReason(free, { postId: 'post-1', personaCode: 'pc-a' }) === null
    && M.followupIsolationReason(free, { postId: 'post-2', personaCode: 'pc-a' }) !== null
    && M.followupIsolationReason(free, { postId: 'post-1', personaCode: 'pc-b' }) !== null
    && M.followupIsolationReason(free, { postId: 'post-9', personaCode: 'pc-v' }) !== null
    && iso.postPersonaKeys.size === 3)
  // 같은 (글 · Persona · 역할)은 다시 보내지 않는다 — 적재 · 일시 실패로 끝난 조합은 다시 보낼 수 있다
  const pub = Date.parse('2026-11-13T10:00:00+09:00')
  const tried = Date.parse('2026-11-13T11:00:00+09:00')
  const e = (reactionRole: string, step: AttemptEntry['step'], blockCodes: string[]): AttemptEntry => ({
    postId: 'post-1', personaCode: 'pc-a', reactionRole, postPublishedAtMs: pub, attemptedAtMs: tried, step, failedGates: [], blockCodes,
  })
  const journal = [e('experience', 'ENQUEUE_BLOCKED', ['FU_COMBO_DAY']), e('other', 'ENQUEUED', []), e('question', 'PROVIDER_FAILED', ['FU_TRANSIENT'])]
  const spent = M.followupSpentRoleKeys(journal, tried + MIN)
  check('⑬ 🔴 (a) 글쓴이 재시도 — 실패한 역할만 빠지고 남은 역할로 다시 선다 · 자정 뒤에는 비워진다',
    spent.size === 1 && [...spent][0]!.endsWith(':pc-a:experience')
    && M.followupSpentRoleKeys(journal, Date.parse('2026-11-14T00:00:00+09:00')).size === 0, [...spent].join(','))
  check('⑬ 🔴 (a) 시작 기록 방어선이 글쓴이의 다른 역할 재시도를 막지 않는다 — Persona · 글 격리는 그대로 막는다',
    M.FOLLOWUP_ATTEMPT_LANE.startBlockedBy([journal[0]!], e('other', 'STARTED', [])) === null
    && M.FOLLOWUP_ATTEMPT_LANE.startBlockedBy([e('experience', 'ENQUEUE_BLOCKED', ['FU_PERSONA_DAY'])], { ...e('other', 'STARTED', []), postId: 'post-2' }) !== null
    && M.FOLLOWUP_ATTEMPT_LANE.startBlockedBy([e('experience', 'WRITE_FAILED', ['FU_POST_DAY'])], { ...e('other', 'STARTED', []), personaCode: 'pc-b' }) !== null)
  // (d) 닫힌 행은 자리 열쇠를 내놓는다
  const key = M.followupKeyOf('post-1', 3)
  const closed = M.closedFollowupKeyOf(key, 'row-1')
  check('⑬ 🔴 (d) 닫힌 행의 열쇠는 자리 열쇠가 아니다 — 같은 (글 · 순번)을 다시 쓸 수 있고 행마다 다르다',
    !M.isFollowupKey(closed) && closed !== key && closed.includes('post-1:3') && closed !== M.closedFollowupKeyOf(key, 'row-2'), closed)
  const runSrc13 = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  check('⑬ 🔴 (d) run — sweep 이 닫으면서 열쇠를 바꾼다 · 생활사·No-Go 를 유료 호출 전에 발행 트랜잭션과 같은 함수로 본다',
    runSrc13.includes('dedupKey: closedFollowupKeyOf(r.dedupKey, r.id)')
    && /prepare: \(seatGo, personaId\) => \{[\s\S]{0,400}commentLifeBlocksOf\(/.test(runSrc13)
    && readFileSync(join(here, '../src/lib/persona-publish-tx.ts'), 'utf-8').includes('const lifeBlocks = post === null ? [] : commentLifeBlocksOf('))
  check('⑬ 🔴 (a)(b) run — 자리 · 사람 넘기기를 정본 함수로 하고 글쓴이 자기 글 격리를 푼다',
    runSrc13.includes('pickFollowupSeat<Planned>({') && runSrc13.includes('withoutAuthorOwnPost(isolation,')
    && runSrc13.includes('!spentRoleKeys.has(attemptKeyOf({ postId, personaCode: pe.code, reactionRole: role }))'))
}

// ═════════ ⑭ 대화 계획 — 글 id · 원천 수 · 공개 시각으로 크기 · 자리 · 모양 · 시각이 정해진다(길이는 꼴이 정한다) ═════════
{
  const ids = Array.from({ length: 3000 }, (_, i) => `plan-post-${i}`)
  // 🔴 글마다 원천 댓글 수(0~24 · 글 id 씨앗) — 크기는 분포에서 뽑은 값(원천 수의 크기를 따르지 않는다 · 계획 최대 12)
  const srcOf = (id: string): number => Math.floor(M.unitOf('plan-source', id) * 25)
  const plans = ids.map((id) => threadPlanOf(id, srcOf(id), T0))
  check('⑭ 🔴 크기 — `threadSizeOf`(분포 · 1~12) · 자리 = 크기 − 1 · 양 끝(1 · 12)까지 실제로 나온다',
    plans.every((p, i) => p.size === threadSizeOf(ids[i]!, srcOf(ids[i]!)) && p.size >= 1 && p.size <= THREAD_PLAN_MAX && p.slots.length === p.size - 1)
    && plans.some((p) => p.size === 1) && plans.some((p) => p.size === THREAD_PLAN_MAX),
    `최소 ${Math.min(...plans.map((p) => p.size))} · 최대 ${Math.max(...plans.map((p) => p.size))}`)
  check('⑭ 🔴 계획의 틱 여유가 실제 댓글 러너 간격과 같다', PLAN_RUNNER_TICK_MS === COMMENT_RUNNER_MAX_GAP_MINUTES * MIN,
    `${PLAN_RUNNER_TICK_MS / MIN} · ${COMMENT_RUNNER_MAX_GAP_MINUTES}`)
  // 🔴 마감 안 — 자리 목표 시각은 공개 + 마감 − 틱 2개 안에 놓인다(`slotTimesOf`). 그 자리가 목표 시각 뒤 첫 정기 틱에
  //    회차 처리(1분)를 더해 서도 마감 안이다 — 앞 자리가 제때 섰다면 어느 자리도 마감에 걸려 닫히지 않는다.
  //    처리 시간 1분 = 댓글 장부 11-24~25 회차 104개의 실측 최댓값 0.6분(p50 0.2 · p90 0.3)을 올린 값(2026-11-25 메인 호스트 읽기 전용 측정).
  const PLAN_PROCESS_MS = 1 * MIN
  const hours = [0, 3, 9, 13, 18, 22, 23]
  const kstAt = (h: number): number => T0 - 9 * 3_600_000 + h * 3_600_000
  const everyLine = hours.flatMap((h) => Array.from({ length: THREAD_PLAN_MAX }, (_, k) => k + 1)
    .flatMap((n) => ids.slice(0, 300).map((id) => ({ t0: kstAt(h), plan: threadPlanOf(id, n, kstAt(h)) }))))
  const lastStand = (t0: number, p: ThreadPlan): number => Math.max(0, ...p.slots.map((x) => x.atMs - t0 + PLAN_RUNNER_TICK_MS + PLAN_PROCESS_MS))
  check('⑭ 🔴 자리 시각 — 어느 크기(1~12) · 어느 공개 시각 · 어느 글이든 목표 시각 + 틱 하나 + 처리가 마감 안이다',
    everyLine.every(({ t0, plan }) => lastStand(t0, plan) <= THREAD_DEADLINE_MS && plan.slots.every((x) => x.atMs >= t0))
    && everyLine.some(({ plan }) => plan.size === THREAD_PLAN_MAX),
    `가장 늦은 자리 ${Math.round(Math.max(...everyLine.map(({ t0, plan }) => lastStand(t0, plan))) / MIN)}분 · 마감 ${THREAD_DEADLINE_MS / MIN}분`)
  // 🔴 실제로 다 서는가 — 가장 나쁜 경우(첫 댓글 +9분 · 자리마다 `slotDueAtMs`(목표 시각 · 앞 댓글 + 최소 간격) 뒤 틱 하나를 통째로
  //    기다리고 처리 1분)로 이어 서도 마감에 걸려 못 서는 자리의 몫을 잰다(몰린 자리의 최소 간격 사슬)
  const chainEnd = (t0: number, p: ThreadPlan): number => {
    let t = t0 + 9 * MIN
    for (const x of p.slots) t = slotDueAtMs(x.atMs, t) + PLAN_RUNNER_TICK_MS + PLAN_PROCESS_MS
    return t - t0
  }
  const sized = hours.flatMap((h) => ids.slice(0, 1000).map((id) => ({ t0: kstAt(h), plan: threadPlanOf(id, 0, kstAt(h)) })))
  const missed = sized.reduce((a, { t0, plan }) => a + plan.slots.filter((_, i) => chainEnd(t0, { ...plan, slots: plan.slots.slice(0, i + 1) }) > THREAD_DEADLINE_MS).length, 0)
  const slotsAll = sized.reduce((a, { plan }) => a + plan.slots.length, 0)
  check('⑭ 🔴 10분 틱 · 최소 간격 5분 · 가장 나쁜 대기로 서도 마감에 걸려 못 서는 자리 ≤ 0.5%(실제 분포 크기 · 하루 일곱 시각 공개)',
    missed / slotsAll <= 0.005, `${missed}/${slotsAll} (${((missed / slotsAll) * 100).toFixed(2)}%)`)
  const avgGap = (n: number) => {
    const xs = plans.filter((p) => p.size === n).flatMap((p) => p.slots.map((x, i) => x.atMs - (i === 0 ? T0 : p.slots[i - 1]!.atMs)))
    return xs.reduce((a, b) => a + b, 0) / xs.length
  }
  check('⑭ 🔴 큰 대화일수록 촘촘하다 — 자리 사이 평균 간격이 크기와 함께 줄어든다(같은 곡선에 자리가 더 많다)',
    avgGap(4) > avgGap(6) && avgGap(6) > avgGap(8) && avgGap(8) > avgGap(10),
    [4, 6, 8, 10].map((n) => `${n}개 ${Math.round(avgGap(n) / MIN)}분`).join(' · '))
  {
    const fxPlan = threadPlanOf(FX_POST, FX_SOURCE_COMMENTS, T0)
    check('⑭ 🔴 시나리오 글의 계획 모양(크기 10 · 글쓴이 2·6 · 글에 답 3~5·7~8 · 3번 반박 · 답글 9~10 · 자리 모두 5시간 안)',
      fxPlan.size === 10 && fxPlan.slots.map((x) => x.kind[0]).join('') === 'apppapprr' && fxPlan.slots[1]!.shape === 'rebuttal'
      && fxPlan.slots.every((x) => x.atMs <= T0 + 300 * MIN),
      `${fxPlan.size} · ${fxPlan.slots.map((x) => `${x.ordinal}${x.kind[0]}@${Math.round((x.atMs - T0) / MIN)}`).join(' ')}`)
  }
  check('⑭ 결정적 — 같은 글은 언제 세워도 같은 계획', JSON.stringify(threadPlanOf('plan-post-7', srcOf('plan-post-7'), T0)) === JSON.stringify(plans[7]))
  const count = (p: ThreadPlan, k: string) => p.slots.filter((x) => x.kind === k).length
  check('⑭ 🔴 4개 이상인 글은 새 사람의 댓글이 2개 이상(글쓴이 아닌 사람 3명 이상) · 글쓴이 답글은 1~3',
    plans.every((p) => (p.size < 4 || count(p, 'post') >= 2) && (p.size < 2 || count(p, 'author') >= 1) && count(p, 'author') <= 3))
  check('⑭ 🔴 3개 이상인 글은 세 번째 댓글 안에 "글에 답"이 있다',
    plans.every((p) => p.size < 3 || p.slots.slice(0, 2).some((x) => x.kind === 'post')))
  const all = plans.flatMap((p) => p.slots)
  // 🔴 모양 — 자리 종류가 허용하는 역할 안에서 실제 몫(`REAL_REACTION_SHARE`)으로 뽑는다. 첫 "글에 답"을 경험으로 몰지 않는다
  // 🔴 부드러운 다른 의견은 글에 답 · 답글 자리에만(댓글 ② · 글쓴이 자리 제외)
  const allowed: Record<string, readonly ReactionType[]> = { post: ['other', 'empathy', 'question', 'experience', 'rebuttal'], author: ['other', 'experience', 'question'], reply: ['other', 'empathy', 'question', 'rebuttal'] }
  const shapeOff = Object.entries(allowed).flatMap(([kind, roles]) => {
    const xs = all.filter((x) => x.kind === kind)
    const total = roles.reduce((a, r) => a + (REAL_REACTION_SHARE[r] ?? 0), 0)
    return roles.flatMap((r) => {
      const got = xs.filter((x) => x.shape === r).length / xs.length
      const want = (REAL_REACTION_SHARE[r] ?? 0) / total
      return Math.abs(got - want) < 0.02 ? [] : [`${kind}/${r} ${(got * 100).toFixed(1)}% · 몫 ${(want * 100).toFixed(1)}%`]
    })
  })
  check('⑭ 🔴 모양 — 자리 종류마다 실제 몫 ±2%p(고르게 돌리지 않는다)', shapeOff.length === 0, shapeOff.join(' / '))
  const firstPostExp = plans.filter((p) => p.slots.find((x) => x.kind === 'post')?.shape === 'experience').length / plans.filter((p) => p.slots.some((x) => x.kind === 'post')).length
  check('⑭ 🔴 첫 "글에 답"을 경험으로 몰지 않는다 — 다른 자리와 같은 몫', firstPostExp < 0.03, `${(firstPostExp * 100).toFixed(1)}%`)
  check('⑭ 🔴 자리에 길이 칸이 없다 — 길이는 꼴(뽑은 실제 댓글의 길이)이 정한다', all.every((x) => !('length' in x)))
  check('⑭ 모양은 추가 댓글이 설 수 있는 역할뿐(FOLLOWUP_REACTION_ROLES) · 자리 종류는 셋뿐',
    all.every((x) => ['other', 'empathy', 'question', 'experience', 'rebuttal'].includes(x.shape) && ['post', 'author', 'reply'].includes(x.kind)))
  // 🔴 이미 댓글이 달린 글 — 살아 있는 Persona 댓글을 채운 자리로 세어 남은 자리만 잇는다(배포 전 글에도 같다)
  // 🔴 계획 2건인 글(원천 2 · 분포에서 뽑은 값도 2 이하)
  const small = ids.find((id) => threadSizeOf(id, 2) === 2)!
  const old = (n: number): FxComment[] => Array.from({ length: n }, (_, i): FxComment => (i === 0
    ? { id: 'o1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }
    : { id: `o${i + 1}`, atMin: 10 + i * 60, parent: 'o1', origin: 'PERSONA', persona: 'pA', provenance: 'followup' }))
  const left = M.judgeFollowupPost(factsOf(small, { post: {}, comments: old(1) }, 2), T0 + 300 * MIN)
  const done = M.judgeFollowupPost(factsOf(small, { post: {}, comments: old(2) }, 2), T0 + 300 * MIN)
  check('⑭ 🔴 계획 2건인 글 — 댓글 1건이면 남은 한 자리만 열리고, 2건이면 끝난다(더 달지 않는다)',
    left.verdict === 'GO' && left.ordinal === 2 && done.verdict === 'STOP' && done.reason.includes('대화 계획 2건'), `${left.verdict} · ${done.verdict} ${done.reason}`)
  const justPosted = M.judgeFollowupPost(factsOf(small, { post: {}, comments: old(1) }, 2), T0 + 12 * MIN)
  check('⑭ 🔴 계획이 있어도 한꺼번에 달지 않는다 — 앞 Persona 댓글에서 최소 간격(5분)이 지나야 선다',
    PLAN_MIN_GAP_MS === 5 * MIN && justPosted.verdict === 'WAIT', justPosted.verdict)
  // 🔴 자리 목표 시각 전이면 앞 댓글이 오래됐어도 서지 않는다 — 기다릴 시각 = 그 자리 목표 시각(`slotDueAtMs`)
  const lateId = ids.find((id) => threadSizeOf(id, 2) === 2 && threadPlanOf(id, 2, T0).slots[0]!.atMs > T0 + 90 * MIN)!
  const lateAt = threadPlanOf(lateId, 2, T0).slots[0]!.atMs
  const early = M.judgeFollowupPost(factsOf(lateId, { post: {}, comments: old(1) }, 2), T0 + 60 * MIN)
  const due = M.judgeFollowupPost(factsOf(lateId, { post: {}, comments: old(1) }, 2), lateAt)
  check('⑭ 🔴 자리 목표 시각 전이면 WAIT(기다릴 시각 = 목표 시각) · 그 시각이면 GO',
    early.verdict === 'WAIT' && early.notBeforeMs === lateAt && due.verdict === 'GO' && due.ordinal === 2,
    `${early.verdict}${early.verdict === 'WAIT' ? ` ${early.notBeforeMs === null ? 'null' : Math.round((early.notBeforeMs - T0) / MIN)}분` : ''} · ${due.verdict} · 목표 ${Math.round((lateAt - T0) / MIN)}분`)
  const big = plans.find((p) => p.size === 5)!
  check('⑭ 순번이 계획을 넘으면(지운 댓글) 마지막 자리 · 1번 자리는 계획 밖',
    planSlotAt(big, 1) === null && planSlotAt(big, 2) === big.slots[0] && planSlotAt(big, 99) === big.slots[3])
}

// ═════════ ⑭-2 계획이 넘어서지 못하는 구조 선 — 사슬 깊이 · 글쓴이 답글 3회 ═════════
{
  const P = (id: string, atMin: number, persona: string, parent?: string, deleted?: boolean): FxComment =>
    ({ id, atMin, origin: 'PERSONA', persona, provenance: id === 'c1' ? 'auto' : 'followup', ...(parent === undefined ? {} : { parent }), ...(deleted ? { deleted } : {}) })
  // 7번 자리가 글쓴이 답글인 글(시나리오 원천 수 · 글 id 를 찾는다). 답할 수 있는 댓글은 사슬 6단 끝(c6)뿐
  const deepId = Array.from({ length: 2000 }, (_, i) => `plan-x-${i}`)
    .find((id) => threadPlanOf(id, FX_SOURCE_COMMENTS, T0).slots[5]?.kind === 'author' && threadPlanOf(id, FX_SOURCE_COMMENTS, T0).slots[5]!.atMs <= T0 + 300 * MIN)!
  const chain = ['pB', 'pC', 'pD', 'pE', 'pF', 'pG'].map((p, i) => P(`c${i + 1}`, 10 + i * 30, p, i === 0 ? undefined : `c${i}`))
  const deep = M.judgeFollowupPost(factsOf(deepId, { post: {}, comments: chain }), T0 + 300 * MIN)
  check('⑭-2 🔴 글쓴이 자리라도 사슬 6단 끝에는 답하지 않는다 → 새 사람의 글에 답',
    threadPlanOf(deepId, FX_SOURCE_COMMENTS, T0).slots[5]?.kind === 'author' && deep.verdict === 'GO' && deep.ordinal === 7 && deep.target.kind === 'post',
    deep.verdict === 'GO' ? `${deep.ordinal} ${deep.target.kind}` : `${deep.verdict} · ${deep.reason}`)
  // 계획 11건(원천 11) · 마지막 자리가 글쓴이인 글. 글쓴이가 이미 세 번 답했고 지운 댓글로 순번(12)이 계획을 넘었다
  const lastAuthorId = Array.from({ length: 2000 }, (_, i) => `plan-x-${i}`)
    .find((id) => threadPlanOf(id, 11, T0).size === 11 && threadPlanOf(id, 11, T0).slots[9]?.kind === 'author' && threadPlanOf(id, 11, T0).slots[9]!.atMs <= T0 + 300 * MIN)!
  const author3 = [
    P('c1', 10, 'pB'), P('c2', 30, 'pC', 'c1'), P('a1', 50, 'pA', 'c2'), P('c3', 70, 'pD'), P('a2', 90, 'pA', 'c3'),
    P('c4', 110, 'pE'), P('a3', 130, 'pA', 'c4'), P('c5', 150, 'pF'), P('c6', 170, 'pG', undefined, true), P('c7', 190, 'pH'), P('c8', 210, 'pI'),
  ]
  const fourth = M.judgeFollowupPost(factsOf(lastAuthorId, { post: {}, comments: author3 }, 11), T0 + 300 * MIN)
  check('⑭-2 🔴 순번이 계획을 넘어 마지막(글쓴이) 자리를 다시 써도 네 번째 글쓴이 답글은 없다 → 새 사람',
    threadPlanOf(lastAuthorId, 11, T0).size === 11 && threadPlanOf(lastAuthorId, 11, T0).slots[9]?.kind === 'author'
    && fourth.verdict === 'GO' && fourth.ordinal === 12 && fourth.speaker.kind === 'other',
    fourth.verdict === 'GO' ? `${fourth.ordinal} ${fourth.speaker.kind}` : `${fourth.verdict} · ${fourth.reason}`)
}

// ═════════ ⑮ 자리의 입력 — 순번 · 앞 Persona 댓글 표지 · 자기 사실 · 일상 경험. 첫 댓글 프롬프트 지문은 고정한다 ═════════
{
  const persona = { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, noGoTopics: ['정치'], noGoExpressions: [], forbiddenReactionRoles: [] }
  const post = { title: '요즘 밤마다 잠이 안 와요', content: '새벽 세 시만 되면 눈이 떠져요.', boardLabel: 'FREE' }
  // 🔴 지어낸 꼴 값 — 실제 댓글을 저장소에 두지 않는다
  const form = { 글자수: 12, 줄: '한 줄', 말끝: '요', 끝부호: '없음', 물음표수: 0, 말줄임수: 0, 이모티콘: false }
  const built = (o: Record<string, unknown>) => buildPrompt({ persona, post, requireReference: false, form, ...o } as never)
  const shaOf = (o: Record<string, unknown>) => createHash('sha256').update(JSON.stringify(built(o))).digest('hex').slice(0, 12)
  // 🔴 자리 칸이 없는 입력(첫 댓글)의 프롬프트 지문 — 2026-11-21 꼴 판(꼴 값만 · 말끝 종류 · 한 줄/여러 줄 · 말투 카드 · 길이 절 · 질문 권유 삭제)에
  //    2026-11-22 문장부호 줄(끝부호는 댓글 맨 끝 한 곳 — 줄마다 붙이지 않는다)을 바꿔 쓴 판에서 고정한 값이다.
  //    이 값이 바뀌면 첫 댓글 지시문이 바뀐 것이다 — 자리 칸만 고치려다 첫 댓글을 건드리지 않았는지 본다
  //    🔴 2026-11-29 다시 고정 — 꼴 절 말끝 줄에 "니다"면 "…니다/…습니다" 한 구절을 더했다(합쇼체 꼴이 반말 지시로 가던 것).
  //       그 한 줄 밖은 바이트 그대로다(persona-prompt.ts diff 1줄)
  //    🔴 2026-12-06 다시 고정(댓글 ③) — 35세 이상 · other 지침 · 꼴 줄 · 조언 한계 두 줄 · 「사람이 한 말처럼」 두 줄. 줄마다 `comment3-check` 가 잠근다
  check('⑮ 🔴 자리 칸이 없으면(첫 댓글) 프롬프트가 꼴 판 고정 지문과 바이트 동일하다',
    shaOf({ reactionType: 'other' }) === 'bdc9d28f8616' && shaOf({ reactionType: 'experience' }) === '60a4aca8d29d'
    && shaOf({ reactionType: 'other', grounding: '작년에 무릎 수술을 받았다' }) === 'd9d55ab09f4d',
    `${shaOf({ reactionType: 'other' })} ${shaOf({ reactionType: 'experience' })} ${shaOf({ reactionType: 'other', grounding: '작년에 무릎 수술을 받았다' })}`)
  const seat = { ordinal: 3, postPersonaMarks: { openers: [], endings: [] }, selfFacts: ['자녀 2명 (고등학생)'], menopauseExperienced: false, spouseStrain: false, reply: true, ownPost: false }
  const text = JSON.stringify(built({ reactionType: 'experience', seat }))
  check('⑮ 🔴 자리 — 자기 사실과 가벼운 일상 경험을 말하게 한다("들려줄 이야기가 없다"가 아니다) · 길이 등급 · 경험담 권유가 없다',
    text.includes('- 자녀 2명 (고등학생)') && text.includes('가벼운 일상 경험')
    && !text.includes('들려줄 자기 이야기가 없습니다') && !text.includes('내 경우') && !text.includes('**한 줄**') && !text.includes('서너 문장'))
  // 🔴 댓글 ③(2026-12-06) — 제품 · 업체 이름 금지는 지웠다(질문 글의 답이 바로 그것). 의학 줄은 그대로다
  check('⑮ 🔴 자리 — 병명·약·시술·검사 수치는 그대로 막고(제품·업체 금지는 지웠다), 갱년기를 안 겪은 사람은 자기 일로 말하지 않는다',
    text.includes('병명 · 약 이름 · 시술 · 검사 수치') && !text.includes('특정 제품 · 업체') && text.includes('갱년기를 직접 겪은 것처럼 말하지 않습니다')
    && !JSON.stringify(built({ reactionType: 'experience', seat: { ...seat, menopauseExperienced: true } })).includes('갱년기를 직접 겪은 것처럼'))
  check('⑮ 🔴 답글 자리만 — 앞 댓글을 되받지 않게 한다(메아리 방지)',
    text.includes('되받아 쓰지 않습니다') && !JSON.stringify(built({ reactionType: 'other', seat: { ...seat, reply: false } })).includes('되받아 쓰지 않습니다'))
  // 🔴 글쓴이가 자기 글에 답하는 자리 — 관문이 자기 글을 근거로 보는 것과 같은 말을 프롬프트가 한다
  const own = JSON.stringify(built({ reactionType: 'experience', seat: { ...seat, ownPost: true } }))
  check('⑮ 🔴 글쓴이 답글 — 이 글이 자기 글이라고 알리고, "당신에 대한 사실"에 이 글을 넣고, 전해 듣는 말투를 막는다',
    own.includes('당신이 직접 쓴 글') && own.includes(`지금 답하는 이 글(「${post.title}」)은 내가 쓴 글이다`) && own.includes('남에게 들은 말투로 옮기지 않습니다'))
  check('⑮ 🔴 글쓴이 답글 — 남의 글에나 맞는 지시("한 조각도 그대로 쓰지 않는다" · "주변에서 봤다" · "윗글에 직접 반응")는 받지 않는다',
    !own.includes('한 조각도 그대로 쓰지 않습니다') && !own.includes('주변에서 봤다') && !own.includes('윗글에 직접 반응')
    && own.includes('이 글에 쓴 것 밖으로'))
  check('⑮ 🔴 남의 글에 다는 자리 — 자기 글 절이 붙지 않고, 글의 문장을 길게 옮기지 않기 지시가 있다(낱말을 받는 것은 막지 않는다)',
    !text.includes('당신이 직접 쓴 글') && !text.includes('내가 쓴 글이다') && text.includes('## 글의 문장을 길게 옮겨 적지 않습니다')
    && text.includes('글에 나온 낱말을 받아서 말하는 것은 괜찮습니다') && !text.includes('한 조각도 그대로 쓰지 않습니다') && !text.includes('주변에서 봤다'))
  const marked = JSON.stringify(built({ reactionType: 'other', seat: { ...seat, postPersonaMarks: { openers: ['어머'], endings: ['네요', '더라구'] } } }))
  check('⑮ 🔴 같은 글의 앞 Persona 댓글 표지 — 있을 때만 한 줄로 나가고, 없으면(첫 댓글 · 빈 표지) 그 줄이 없다',
    marked.includes('- 이 글의 앞 댓글은 이렇게 시작했습니다: 어머 / 이렇게 끝났습니다: 네요 · 더라구 — 같은 말로 열거나 닫지 않습니다.')
    && !text.includes('이 글의 앞 댓글은') && !JSON.stringify(built({ reactionType: 'other' })).includes('이 글의 앞 댓글은'))
  const facts = selfFactsOf({
    ageBand: '50대 초반', region: '경기', ownPostTitles: ['아침 산책', '', '둘째 도시락', '셋', '넷'],
    identity: { maritalStatus: '기혼', spouseRelationship: '원만', childrenCount: 2, childrenAgeBands: ['고등학생'], workStatus: '전업', parentCare: '없음', menopauseStatus: '진행중', job: '합성', note: '시험' },
  })
  check('⑮ 🔴 자기 사실은 Persona 행에 이미 있는 칸만 — 모르는 칸은 적지 않고 설정 메모(job·note)는 싣지 않는다',
    facts.join('|') === '50대 초반 · 경기|혼인 — 기혼(원만)|자녀 2명 (고등학생)|일 — 전업|부모 돌봄 — 없음|갱년기 — 진행중|내가 쓴 글 — 아침 산책|내가 쓴 글 — 둘째 도시락'
    && selfFactsOf({ ageBand: null, region: null, identity: null, ownPostTitles: [] }).length === 0
    && selfFactsOf({ ageBand: null, region: null, identity: { childrenCount: 0 }, ownPostTitles: [] }).join() === '자녀 없음', facts.join('|'))
  const runSrc15 = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  check('⑮ 🔴 run 이 자리 순번 · 앞 Persona 댓글 표지(Persona 댓글만) · 자기 사실을 입력에 싣는다 · 첫 댓글 materializer 는 싣지 않는다',
    runSrc15.includes('ordinal: seatGo.ordinal,')
    && runSrc15.includes("postPersonaMarks: postPersonaMarksOf(liveComments.filter((c) => c.commentOrigin === 'PERSONA')")
    && runSrc15.includes('selfFacts: selfFactsOf({') && /authorReply: true as const \} : \{\}\),\n\s+threadSeat,/.test(runSrc15)
    && !readFileSync(join(here, 'lib/persona-comment-targets.ts'), 'utf-8').includes('threadSeat'))
}

// ═════════ ⑯ 경험담 — 가벼운 일상 경험은 허용, 의료 · 겪지 않은 갱년기는 막는다. 첫 댓글 판정은 그대로다 ═════════
{
  const J = (text: string, o: { grounding?: string; everyday?: { menopauseExperienced: boolean; spouseStrain: boolean } } = {}) =>
    judgeExperienceGrounding({ text, grounding: o.grounding ?? '', ...(o.everyday === undefined ? {} : { everyday: o.everyday }) }).ok
  const yes = { everyday: { menopauseExperienced: true, spouseStrain: false } }
  const no = { everyday: { menopauseExperienced: false, spouseStrain: false } }
  const daily = ['저도 그 드라마 봤어요 주말에 몰아서 봤네요', '저는 그럴 때 그냥 동네 한 바퀴 걸어요', '우리 나이엔 다 그런 것 같아요 무릎도 시리고', '저도 요즘 새벽에 자꾸 깨요']
  check('⑯ 🔴 첫 댓글 계약은 그대로 — 근거 없는 1인칭 내용은 막는다(자리 칸 없음)', daily.every((t) => !J(t)) && J('저도요') && J('많이 놀라셨겠어요'))
  check('⑯ 🔴 자리 — 가벼운 일상 경험(본 것 · 해 본 것 · 요즘 몸 상태)은 통과한다', daily.every((t) => J(t, no)), daily.filter((t) => !J(t, no)).join(' / '))
  const medical = ['저도 작년에 수술 받았어요', '저는 호르몬제 복용 중이에요', '저도 검사 수치가 높게 나왔어요', '저도 병원에서 약 타 왔어요']
  check('⑯ 🔴 자리 — 의료 사실을 자기 일로 말하면 막는다(근거 없음)', medical.every((t) => !J(t, yes)), medical.filter((t) => J(t, yes)).join(' / '))
  check('⑯ 🟢 자리 — 글쓴이가 자기 글에 쓴 의료 사실은 다시 말할 수 있다(근거와 이어짐)',
    J('저도 수술 받고 한동안 고생했어요', { ...yes, grounding: '지난달 무릎 수술 받았어요' }))
  check('⑯ 🔴 자리 — 갱년기를 겪지 않은 사람은 자기 일로 말하지 못하고, 겪은 사람은 말한다',
    !J('저도 갱년기라 밤마다 열이 올라요', no) && J('저도 갱년기라 밤마다 열이 올라요', yes)
    && J('갱년기 얘기 들으니 걱정되시겠어요', no))
  // 부부 불화 — 카드가 뒷받침할 때만 자기 일로 말한다. 부부의 일상은 막지 않는다
  const strained = { everyday: { menopauseExperienced: false, spouseStrain: true } }
  const strife = ['저희도 크게 싸우고 몇 달 말 안 섞어봤는데 진짜 피가 마르더라고요', '저도 작년에 이혼했어요', '우리도 각방 쓴 지 오래예요', '저희 집도 한바탕 엎어지고 한동안 투명인간 취급했거든요']
  check('⑯ 🔴 자리 — 부부 사이가 원만한 사람은 큰 싸움 · 각방 · 이혼을 자기 일로 말하지 못한다', strife.every((t) => !J(t, no)), strife.filter((t) => J(t, no)).join(' / '))
  check('⑯ 🟢 자리 — 카드가 뒷받침하면(갈등 · 소원 · 별거 · 이혼) 같은 말을 자기 일로 한다', strife.every((t) => J(t, strained)))
  const couple = ['저희도 주말마다 남편이랑 장 보러 가요', '저도 남편이랑 가끔 투닥거리긴 해요', '제 친구도 이혼하고 한동안 힘들어했어요', '많이 싸우셨나 봐요 속상하시겠어요',
    '저희 언니네도 딱 저러다 결국 각방 쓰더라구요', '우리 친정에서도 한바탕 하고 몇 달 말을 안 섞더라고요']
  check('⑯ 🟢 자리 — 부부의 일상 · 남의 집 이야기("주변에서 봤다") · 공감은 막지 않는다', couple.every((t) => J(t, no)), couple.filter((t) => !J(t, no)).join(' / '))
  check('⑯ 부부 불화의 근거 — 혼인 칸이 이혼 · 별거이거나 배우자 관계가 갈등 · 소원일 때만(관계 칸이 없으면 근거 없음)',
    hasSpouseStrain({ maritalStatus: '기혼', spouseRelationship: '갈등' }) && hasSpouseStrain({ maritalStatus: '기혼', spouseRelationship: '소원' })
    && hasSpouseStrain({ maritalStatus: '이혼' }) && hasSpouseStrain({ maritalStatus: '별거' })
    && !hasSpouseStrain({ maritalStatus: '기혼', spouseRelationship: '원만' }) && !hasSpouseStrain({ maritalStatus: '기혼' })
    && !hasSpouseStrain({ maritalStatus: '비혼' }) && !hasSpouseStrain(null))
  const calm = JSON.stringify(buildPrompt({
    persona: { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, noGoTopics: ['정치'], noGoExpressions: [], forbiddenReactionRoles: [] },
    post: { title: '요즘 밤마다 잠이 안 와요', content: '새벽 세 시만 되면 눈이 떠져요.', boardLabel: 'FREE' }, reactionType: 'experience', requireReference: false,
    seat: { ordinal: 2, postPersonaMarks: { openers: [], endings: [] }, selfFacts: ['혼인 — 기혼(원만)'], menopauseExperienced: true, spouseStrain: false, reply: false },
  } as never))
  check('⑯ 🔴 프롬프트 — 뒷받침이 없으면 부부 불화를 자기 일로 말하지 않는다(공감 · 질문 · "주변에서 봤다"를 권하지 않는다)',
    calm.includes('별거 · 이혼을 **자기 일로** 말하지 않습니다') && calm.includes('그런 글에는 자기 일로 말하지 않습니다.') && !calm.includes('주변에서 봤다')
    && !JSON.stringify(buildPrompt({
      persona: { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, noGoTopics: ['정치'], noGoExpressions: [], forbiddenReactionRoles: [] },
      post: { title: '요즘 밤마다 잠이 안 와요', content: '새벽 세 시만 되면 눈이 떠져요.', boardLabel: 'FREE' }, reactionType: 'experience', requireReference: false,
      seat: { ordinal: 2, postPersonaMarks: { openers: [], endings: [] }, selfFacts: ['혼인 — 기혼(갈등)'], menopauseExperienced: true, spouseStrain: true, reply: false },
    } as never)).includes('별거 · 이혼을 **자기 일로** 말하지 않습니다'))
  // 관문 입력 — 자리 칸이 있는 입력(추가 댓글)에만 실린다
  const base = {
    personaCode: 'P01', reactionRole: 'experience',
    persona: { code: 'P01', ageBand: '50대 초반', region: '경기', lifeStage: '갱년기', identity: {}, voiceCore: {}, voiceVariations: {}, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] },
    post: { id: 'p', title: '주말 드라마 뭐 보세요', bodyDigest: '요즘 볼 게 없어서요.', boardLabel: 'FREE', existingCommentDigests: [] },
    voice: {}, memory: { has: false, note: '' }, fingerprint: 'x',
  } as unknown as CommentInput
  const seated = { ...base, post: { ...base.post, threadSeat: { ordinal: 2, postPersonaMarks: { openers: [], endings: [] }, selfFacts: [], menopauseExperienced: false, spouseStrain: false } } } as CommentInput
  const text = '저도 그 드라마 봤어요 주말에 몰아서 봤네요'
  const sevenOf = (input: CommentInput) => checkCommentCandidate(toGateInput({ input, text, sourceTexts: [input.post.title, input.post.bodyDigest] }))
    .gates.find((g) => g.gate === '⑦')?.outcome
  // 🔴 댓글 ③(2026-12-06) — 첫 댓글에도 일상 경험 판정을 건다(`everydaySeatOf`). 의학 사실은 첫 댓글에서도 근거가 있어야 한다
  const medicalClaim = '저도 작년에 무릎 수술 받고 한동안 약 먹었어요'
  const sevenMed = (input: CommentInput) => checkCommentCandidate(toGateInput({ input, text: medicalClaim, sourceTexts: [input.post.title, input.post.bodyDigest] }))
    .gates.find((g) => g.gate === '⑦')?.outcome
  check('⑯ 🔴 관문 ⑦ — 가벼운 일상 경험은 첫 댓글 · 자리 입력 모두 통과한다(댓글 ③ 배선 확인)',
    sevenOf(base) === 'pass' && sevenOf(seated) === 'pass', `첫 댓글 ${sevenOf(base)} · 자리 ${sevenOf(seated)}`)
  check('⑯ 🔴 관문 ⑦ — 근거 없는 의료 자기 주장은 첫 댓글 · 자리 입력 모두 막는다',
    sevenMed(base) === 'regenerate' && sevenMed(seated) === 'regenerate', `첫 댓글 ${sevenMed(base)} · 자리 ${sevenMed(seated)}`)
}

// ═════════ ⑰ 원천 댓글 수 판독기는 고객 번들 사슬 밖이다 (밤 4 · 12-11 리듬 P1 이름 바꿈) ═════════
{
  // 🔴 `import 'server-only'` 대신 — 러너는 `npx tsx` 로 돌아 그 표식 패키지를 풀지 못한다. 그래서 import 한 곳이 없음을 직접 잰다.
  //    지점 0곳이면(경로가 바뀌어 읽은 파일 0) 죽은 검사다 — 읽은 파일 수가 0 이 아닌지도 본다
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.(ts|tsx|mts|js|jsx)$/.test(e.name) ? [p] : []
  })
  const files = ['../src/app', '../src/components'].flatMap((d) => walk(join(here, d)))
  const importers = files.filter((f) => /persona-thread-source/.test(readFileSync(f, 'utf-8')))
  check('⑰ 🔴 src/app · src/components 의 어떤 파일도 원천 댓글 수 판독기(`persona-thread-source`)를 import 하지 않는다',
    files.length > 50 && importers.length === 0, `읽은 파일 ${files.length} · import ${importers.map((f) => f.split('/src/')[1]).join(', ') || '0'}`)
}

// ═════════ ⑱ 실회원 대화(C-1 · 2026-12-12) — Persona 에게 온 말에는 그 Persona · 글에 바로 단 말에는 글쓴 Persona 가 답한다 ═════════
{
  const first: FxComment = { id: 'c1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }
  const f = (comments: FxComment[], post: FxScenario['post'] = {}) => factsOf(FX_POST, { post, comments })
  const at = (min: number) => T0 + min * MIN
  const toM1: FxComment = { id: 'm1', atMin: 60, parent: 'c1', origin: 'MEMBER', member: 'u1' }
  const seatsOf = (x: FollowupModule.FollowupPostFacts, min: number) => M.peopleSeatsOf(x, at(min))
    .map((s) => `${s.target.kind === 'reply' ? s.target.commentId : 'post'}/${s.speaker.kind}${s.speaker.kind === 'other' ? '' : `:${s.speaker.personaId}`}`).join(',')

  // 1 · 답 자리 — 그 댓글의 부모가 Persona 댓글이면 그 Persona 가 답한다 · 회차 순서가 먼저다
  const v1 = M.judgeFollowupPost(f([first, toM1]), at(80))
  check('⑱ 🔴 Persona 댓글에 단 실회원 답 → 말을 들은 그 Persona(pB)가 답하는 자리가 먼저 선다',
    v1.verdict === 'GO' && v1.answersPeople && v1.target.kind === 'reply' && v1.target.commentId === 'm1'
    && v1.speaker.kind === 'returning' && v1.speaker.personaId === 'pB', v1.verdict === 'GO' ? `${v1.reason}` : `${v1.verdict} · ${v1.reason}`)
  check('⑱ 🔴 정해진 사람의 자리 — 다른 Persona 로 바꾸지 않는다',
    v1.verdict === 'GO' && M.pickFollowupPersona(v1, FX_POST, [{ personaId: 'pZ', eligible: true, followupsToday: 0 }], 3).personaId === null
    && M.pickFollowupPersona(v1, FX_POST, [{ personaId: 'pZ', eligible: true, followupsToday: 0 }, { personaId: 'pB', eligible: true, followupsToday: 0 }], 3).personaId === 'pB')
  check('⑱ 비회원이 Persona 댓글에 단 답에도 그 Persona 가 답한다',
    seatsOf(f([first, { id: 'g1', atMin: 60, parent: 'c1', origin: 'GUEST' }]), 80) === 'g1/returning:pB', seatsOf(f([first, { id: 'g1', atMin: 60, parent: 'c1', origin: 'GUEST' }]), 80))
  const a1: FxComment = { id: 'a1', atMin: 40, parent: 'c1', origin: 'PERSONA', persona: 'pA', provenance: 'followup' }
  check('⑱ 글쓴이 Persona 답글에 단 실회원 답 → 글쓴이가 답한다(글쓴이 자리)',
    seatsOf(f([first, a1, { id: 'm2', atMin: 60, parent: 'a1', origin: 'MEMBER', member: 'u2' }]), 80) === 'm2/author:pA')

  // 2 · 「마지막 말이 실회원이면 멈춤」 · 실회원 수로 줄이기를 지웠다 — 계획의 자리는 그대로 선다
  const top = (id: string, min: number): FxComment => ({ id, atMin: min, origin: 'MEMBER', member: `u-${id}` })
  const lastMember = M.judgeFollowupPost(f([first, top('m1', 30)]), at(200))
  check('⑱ 🔴 마지막 말이 실회원(최상위)이어도 계획의 자리는 선다(답 자리와 함께)',
    lastMember.verdict === 'GO' && lastMember.seats.some((s) => s.target.kind !== 'reply' || s.target.commentId !== 'm1'), `${lastMember.verdict} · ${lastMember.reason}`)
  const threeMembers = M.judgeFollowupPost(f([first, top('m1', 20), top('m2', 25), top('m3', 30)]), at(200))
  check('⑱ 🔴 실회원 댓글 3건 글에도 계획의 자리는 선다(실회원 수로 끊지 않는다)', threeMembers.verdict === 'GO', `${threeMembers.verdict} · ${threeMembers.reason}`)

  // 2-b · 🔴 Persona 글에 바로 단 말(최상위)은 글쓴이에게 온 말 — 글쓴 Persona 가 답한다(2026-12-16 · 운영 실측 4건 전부 최상위)
  check('⑱ 🔴 Persona 글에 바로 단 실회원 말 → 글쓴 Persona(pA)가 답하는 자리 · 먼저 선다',
    seatsOf(f([first, top('m1', 30)]), 200) === 'm1/author:pA'
    && lastMember.verdict === 'GO' && lastMember.answersPeople && lastMember.target.kind === 'reply' && lastMember.target.commentId === 'm1'
    && lastMember.speaker.kind === 'author' && lastMember.speaker.personaId === 'pA', seatsOf(f([first, top('m1', 30)]), 200))
  check('⑱ 글에 바로 단 비회원 말에도 글쓴 Persona 가 답한다', seatsOf(f([first, { id: 'g1', atMin: 30, origin: 'GUEST' }]), 200) === 'g1/author:pA')
  check('⑱ 🔴 글쓴이가 Persona 가 아닌 글(실회원 글)에는 최상위 답 자리가 없다',
    seatsOf({ ...f([first, top('m1', 30)]), authorPersonaId: null }, 200) === '')
  const authorFull: FxComment[] = Array.from({ length: PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX }, (_, i): FxComment =>
    ({ id: `aa${i}`, atMin: 11 + i, parent: 'c1', origin: 'PERSONA', persona: 'pA', provenance: 'followup' }))
  check('⑱ 🔴 글쓴이 횟수 상한이 찼으면 최상위 답 자리를 열지 않는다(다른 Persona 로 바꾸지 않는다)',
    seatsOf(f([first, ...authorFull, top('m1', 30)]), 200) === ''
    && seatsOf(f([first, ...authorFull.slice(1), top('m1', 30)]), 200) === 'm1/author:pA')
  check('⑱ 🔴 그 회원이 글쓴 Persona 를 차단했으면 최상위 답 자리가 없다',
    seatsOf(f([first, top('m1', 30)], { blocks: { 'u-m1': ['pA'] } }), 200) === ''
    && seatsOf(f([first, top('m1', 30)], { blocks: { 'u-m1': ['pB'] } }), 200) === 'm1/author:pA')
  const justNow = M.judgeFollowupPost(f([first, top('m1', 300)]), at(301))
  check('⑱ 최상위 말도 마감은 그 말 시각에서 · 최소 간격 — 방금 단 말에는 아직 답하지 않는다',
    !(justNow.verdict === 'GO' && justNow.target.kind === 'reply' && justNow.target.commentId === 'm1')
    && seatsOf(f([first, top('m1', 30)]), 30 + M.FOLLOWUP_POST_AGE_MAX_MS / MIN + 1) === '')
  {
    const topGo = M.judgeFollowupPost(f([first, top('m1', 30)]), at(200))
    if (topGo.verdict === 'GO') {
      const topPost = f([first, top('m1', 30)])
      const held = M.holdCrisisPeopleSeats(topGo, topPost.comments, (id) => (id === 'm1' ? '요즘은 정말 죽고 싶다는 생각만 들어요' : undefined))
      check('⑱ 🔴 최상위 말의 위기 신호도 같은 판정으로 걸린다(held · 관측 분모 1)',
        held.held.length === 1 && held.held[0]!.commentId === 'm1' && held.peopleSeats === 1
        && (held.go === null || held.go.seats.every((s) => s.target.kind !== 'reply' || s.target.commentId !== 'm1')))
      const tStamp = M.stampOf(FX_POST, topGo)
      const tFacts: FollowupModule.FollowupPublishFacts = {
        switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING',
        dedupKey: topGo.key, editDiff: M.followupEditDiffOf(tStamp), post: topPost, candidatePersonaId: 'pA', otherOpenQueue: false,
        profile: fx.profiles.approved, runtimeStage: 'd10', followupsTodayInTx: 0, personaFollowupsTodayInTx: 0, nowMs: at(210),
      }
      const tOk = M.judgeFollowupPublish(tFacts)
      check('⑱ 🔴 발행 — 최상위 말에 글쓴 Persona 의 답 → 같은 함수로 인정 · 발행', tOk.ok && tStamp.parentCommentId === 'm1', tOk.blockers.join(' | '))
      const tOther = M.judgeFollowupPublish({ ...tFacts, candidatePersonaId: 'pB' })
      check('⑱ 🔴 발행 — 최상위 말에 글쓴이 아닌 Persona 로 바꾼 행 → 막음', !tOther.ok, tOther.blockers.join(' | '))
    } else check('⑱ 🔴 최상위 답 자리 GO', false, `${topGo.verdict} · ${topGo.reason}`)
  }

  // 3 · 마감은 그 댓글 시각에서 — 글 공개 뒤 대화 마감이 지나도 답한다 · 그 댓글에서 마감이 지나면 끝
  const late = (min: number): FxComment => ({ id: 'mL', atMin: min, parent: 'c1', origin: 'MEMBER', member: 'u1' })
  const deadlineMin = M.FOLLOWUP_POST_AGE_MAX_MS / MIN
  const lateGo = M.judgeFollowupPost(f([first, late(deadlineMin + 120)]), at(deadlineMin + 140))
  check('⑱ 🔴 글 공개 뒤 마감이 지난 글 — Persona 에게 온 말에는 그 댓글 시각에서 답한다',
    lateGo.verdict === 'GO' && lateGo.answersPeople && lateGo.seats.every((s) => s.target.kind === 'reply' && s.target.commentId === 'mL'),
    lateGo.verdict === 'GO' ? lateGo.reason : `${lateGo.verdict} · ${lateGo.reason}`)
  const lateStop = M.judgeFollowupPost(f([first, late(deadlineMin + 120)]), at(2 * deadlineMin + 121))
  check('⑱ 🔴 그 댓글에서 대화 마감이 지나면 끝(STOP)', lateStop.verdict === 'STOP', `${lateStop.verdict} · ${lateStop.reason}`)
  const lateNoPeople = M.judgeFollowupPost(f([first]), at(deadlineMin + 140))
  check('⑱ 답할 말이 없으면 공개 뒤 마감이 그대로 닫는다', lateNoPeople.verdict === 'STOP' && lateNoPeople.reason.includes('대화 마감'), lateNoPeople.reason)
  check('⑱ 답 자리도 직전 Persona 댓글에서 최소 간격(5분)을 지킨다',
    M.judgeFollowupPost(f([first, { ...toM1, atMin: 11 }]), at(14)).verdict === 'WAIT')

  // 4 · 차단 — 그 회원이 차단한 Persona 는 답하지 않는다(다른 회원 · 다른 Persona 는 그대로)
  check('⑱ 🔴 실회원이 차단한 Persona 는 그 회원에게 답하지 않는다', seatsOf(f([first, toM1], { blocks: { u1: ['pB'] } }), 80) === '')
  check('⑱ 차단은 그 회원 · 그 Persona 에만 닿는다',
    seatsOf(f([first, toM1], { blocks: { u1: ['pZ'], u2: ['pB'] } }), 80) === 'm1/returning:pB')

  // 5 · 실회원끼리 — 답글 사슬에 끼지 않는다
  const m2ToM1: FxComment = { id: 'm2', atMin: 70, parent: 'm1', origin: 'MEMBER', member: 'u2' }
  check('⑱ 🔴 실회원 ↔ 실회원 답글 사슬에는 답글로 끼지 않는다', seatsOf(f([first, toM1, m2ToM1]), 90) === '')

  // 6 · 한 사람이 말하는 횟수 · 한 댓글 한 답 · 신고 — 계획의 자리와 같은 계약
  const b2: FxComment = { id: 'b2', atMin: 50, parent: 'a1', origin: 'PERSONA', persona: 'pB', provenance: 'followup' }
  check('⑱ 🔴 이미 두 번 말한 Persona 는 실회원 답에도 세 번째로 오지 않는다(대화 감사와 같은 계약)',
    seatsOf(f([first, a1, b2, { id: 'm3', atMin: 60, parent: 'b2', origin: 'MEMBER', member: 'u3' }]), 80) === '')
  const answered: FxComment = { id: 'b3', atMin: 70, parent: 'm1', origin: 'PERSONA', persona: 'pB', provenance: 'followup' }
  check('⑱ 이미 답한 실회원 말에는 다시 답하지 않는다', seatsOf(f([first, toM1, answered]), 100) === '')
  check('⑱ 신고된 실회원 말에는 답하지 않는다', seatsOf(f([first, { ...toM1, reported: true }]), 80) === '')
  check('⑱ 부모 Persona 댓글이 지워졌으면 답하지 않는다',
    seatsOf(f([{ ...first }, { id: 'c2', atMin: 20, origin: 'PERSONA', persona: 'pC', provenance: 'followup', deleted: true }, { id: 'm4', atMin: 60, parent: 'c2', origin: 'MEMBER', member: 'u4' }]), 80) === '')

  // 6-b · Persona 표지가 붙었어도 Persona 댓글이 아니면(원문 그대로 쓴 씨앗 댓글) 그 밑 말은 Persona 에게 온 말이 아니다
  const seeded = f([first, toM1])
  const seedRow = { ...seeded.comments[0]!, id: 's1', commentOrigin: 'MICRO_SEED_VERBATIM', provenance: null }
  check('⑱ 씨앗 댓글(Persona 표지 있음)에 단 실회원 말에는 답 자리가 없다',
    M.peopleSeatsOf({ ...seeded, comments: [seeded.comments[0]!, seedRow, { ...seeded.comments[1]!, id: 'm9', parentId: 's1' }] }, at(80))
      .every((x) => x.target.kind !== 'reply' || x.target.commentId !== 'm9'))
  // 6-c · 글당 구조 상한을 채운 글에는 답하러 오지 않는다(발행 재검사가 막을 자리에 돈을 쓰지 않는다)
  const full: FxComment[] = [first, ...Array.from({ length: M.FOLLOWUP_TOTAL_PER_POST_MAX - 1 }, (_, i): FxComment =>
    ({ id: `f${i}`, atMin: 11 + i, origin: 'PERSONA', persona: `pF${i}`, provenance: 'followup' }))]
  check('⑱ 글당 구조 상한을 채운 글 — 실회원 답에도 자리가 없다', seatsOf(f([...full, toM1]), 80) === ''
    && seatsOf(f([...full.slice(0, -1), toM1]), 80) === 'm1/returning:pB')
  // 🔴 계획 최대(12)와 구조 상한(20)은 다르다 — 계획을 다 채운 글(Persona 12)에도 실회원 말에 답할 자리가 열린다(리듬 3판 · 판정 B6)
  check(`⑱ 🔴 계획 최대(${THREAD_PLAN_MAX})까지 찬 글에도 실회원 답 자리는 열린다 — 구조 상한 ${M.FOLLOWUP_TOTAL_PER_POST_MAX} 에서만 닫는다`,
    seatsOf(f([...full.slice(0, THREAD_PLAN_MAX), toM1]), 80) === 'm1/returning:pB' && THREAD_PLAN_MAX < M.FOLLOWUP_TOTAL_PER_POST_MAX)

  // 7 · 발행 트랜잭션 — 같은 함수로 다시 본다
  const post = f([first, toM1])
  const go = M.judgeFollowupPost(post, at(80))
  if (go.verdict === 'GO') {
    const stamp = M.stampOf(FX_POST, go)
    const txFacts: FollowupModule.FollowupPublishFacts = {
      switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING',
      dedupKey: go.key, editDiff: M.followupEditDiffOf(stamp), post, candidatePersonaId: 'pB', otherOpenQueue: false,
      profile: fx.profiles.approved, runtimeStage: 'd10', followupsTodayInTx: 0, personaFollowupsTodayInTx: 0, nowMs: at(90),
    }
    const ok = M.judgeFollowupPublish(txFacts)
    check('⑱ 🔴 발행 — 말을 들은 Persona 의 답 → 발행 · 반복 허용', ok.ok && ok.personaRepeatAllowed && stamp.parentCommentId === 'm1', ok.blockers.join(' | '))
    const other = M.judgeFollowupPublish({ ...txFacts, candidatePersonaId: 'pZ' })
    check('⑱ 🔴 발행 — 다른 Persona 로 바꾼 행 → 막음', !other.ok && other.blockers.some((b) => b.includes('정해진 사람의 자리')), other.blockers.join(' | '))
    const blocked = M.judgeFollowupPublish({ ...txFacts, post: { ...post, memberBlocks: new Map([['u1', new Set(['pB'])]]) } })
    check('⑱ 🔴 발행 — 그 사이 회원이 그 Persona 를 차단했다 → 막음', !blocked.ok && blocked.blockers.some((b) => b.includes('자리가 아니다')), blocked.blockers.join(' | '))
    const expired = M.judgeFollowupPublish({ ...txFacts, nowMs: at(60) + M.FOLLOWUP_POST_AGE_MAX_MS + MIN })
    check('⑱ 🔴 발행 — 그 댓글에서 대화 마감이 지났다 → 막음', !expired.ok, expired.blockers.join(' | '))
  } else check('⑱ 🔴 발행 시험의 GO', false, `${go.verdict} · ${go.reason}`)

  // 8 · 대화 감사 — Persona 에게 온 실사용자 말에 그 Persona 가 단 답은 결함이 아니다 · 다른 Persona 의 답은 결함이다
  const hist = (who: string, origin = 'MEMBER') => ({
    postId: 'P', queueId: 'Q', publishedAtMs: T0, unattended: true, queueRows: 1, publishLogs: 1,
    authorPersonaId: 'pA', decider: 'auto' as const, release: 'STAMPED_ELIGIBLE' as const, sourceComments: null,
    personaComments: [
      { personaId: 'pB', createdAtMs: at(10), topLevel: true, provenance: 'auto' as const },
      { personaId: who, createdAtMs: at(80), topLevel: false, provenance: 'followup' as const },
    ],
    conversationComments: [
      { id: 'c1', personaId: 'pB', parentId: null, commentOrigin: 'PERSONA', isDeleted: false, createdAtMs: at(10), reportedAtMs: null, provenance: 'auto' as const },
      { id: 'm1', personaId: null, parentId: 'c1', commentOrigin: origin, isDeleted: false, createdAtMs: at(60), reportedAtMs: null, provenance: null },
      { id: 'r1', personaId: who, parentId: 'm1', commentOrigin: 'PERSONA', isDeleted: false, createdAtMs: at(80), reportedAtMs: null, provenance: 'followup' as const },
    ],
  }) as EvidencePost
  // 🔴 최상위 실사용자 말에 글쓴 Persona(pA)가 답했다 — 감사가 대상 무효로 보면 추가 댓글 전체가 멈춘다
  const topHist = (who: string) => ({
    ...hist(who),
    personaComments: [
      { personaId: 'pB', createdAtMs: at(10), topLevel: true, provenance: 'auto' as const },
      { personaId: who, createdAtMs: at(80), topLevel: false, provenance: 'followup' as const },
    ],
    conversationComments: [
      { id: 'c1', personaId: 'pB', parentId: null, commentOrigin: 'PERSONA', isDeleted: false, createdAtMs: at(10), reportedAtMs: null, provenance: 'auto' as const },
      { id: 'm1', personaId: null, parentId: null, commentOrigin: 'MEMBER', isDeleted: false, createdAtMs: at(60), reportedAtMs: null, provenance: null },
      { id: 'r1', personaId: who, parentId: 'm1', commentOrigin: 'PERSONA', isDeleted: false, createdAtMs: at(80), reportedAtMs: null, provenance: 'followup' as const },
    ],
  }) as EvidencePost
  const auditTop = judgeConversationAudit([topHist('pA')])
  const auditTopOther = judgeConversationAudit([topHist('pB')])
  const auditTopMemberPost = judgeConversationAudit([{ ...topHist('pB'), authorPersonaId: null }])
  check('⑱ 🔴 감사 — 최상위 실사용자 말에 글쓴 Persona 가 답했다 → PASS(FOLLOWUP_SELF · 대상 무효 0)', auditTop.verdict === 'PASS', auditTop.codes.join(','))
  check('⑱ 🔴 감사 — 최상위 말에 글쓴이 아닌 Persona 가 답했다 · 글쓴이가 Persona 가 아닌 글 → FAIL(대상 무효)',
    auditTopOther.codes.includes('FOLLOWUP_TARGET_INVALID') && auditTopMemberPost.codes.includes('FOLLOWUP_TARGET_INVALID'),
    `${auditTopOther.codes.join(',')} / ${auditTopMemberPost.codes.join(',')}`)
  const auditOk = judgeConversationAudit([hist('pB')])
  const auditGuest = judgeConversationAudit([hist('pB', 'GUEST')])
  const auditOther = judgeConversationAudit([hist('pC')])
  check('⑱ 🔴 감사 — 말을 들은 Persona 가 실회원·비회원 답에 답했다 → PASS', auditOk.verdict === 'PASS' && auditGuest.verdict === 'PASS', `${auditOk.codes.join(',')} / ${auditGuest.codes.join(',')}`)
  check('⑱ 🔴 감사 — 말을 듣지 않은 Persona 가 실회원 답에 답했다 → FAIL(대상 무효)',
    auditOther.verdict === 'FAIL' && auditOther.codes.includes('FOLLOWUP_TARGET_INVALID'), auditOther.codes.join(','))

  // 9 · 정체를 묻는 말 — 답글 자리 프롬프트에 한 줄 · 첫 댓글에는 없다
  const persona = { code: 'P01', ageBand: '40대 초반', region: '경기', lifeStage: '갱년기', identity: {}, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] }
  const ppost = { title: '요즘 밤마다 잠이 안 와요', content: '새벽 세 시만 되면 눈이 떠져요.', boardLabel: 'FREE' }
  const form = { 글자수: 12, 줄: '한 줄', 말끝: '요', 끝부호: '없음', 물음표수: 0, 말줄임수: 0, 이모티콘: false }
  const seatOf = (ownPost: boolean) => ({ ordinal: 3, postPersonaMarks: { openers: [], endings: [] }, selfFacts: [], menopauseExperienced: false, spouseStrain: false, reply: true, ownPost })
  const sys = (o: Record<string, unknown>) => (buildPrompt({ persona, post: ppost, requireReference: false, form, reactionType: 'other', ...o } as never) as { prompt?: { systemPrompt: string } }).prompt?.systemPrompt ?? ''
  check('⑱ 🔴 정체를 묻는 말에는 답하지 않는다 — 답글 자리(글쓴이 포함)에만 한 줄 · 첫 댓글 · 글에 답에는 없다',
    sys({ seat: seatOf(false) }).includes(IDENTITY_QUESTION_LINE) && sys({ seat: seatOf(true) }).includes(IDENTITY_QUESTION_LINE)
    && !sys({}).includes(IDENTITY_QUESTION_LINE) && !sys({ seat: { ...seatOf(false), reply: false } }).includes(IDENTITY_QUESTION_LINE))

  // 10 · 답 간격의 시계(2026-12-16 판정 조건 2) — 직전 Persona 댓글과 그 말 중 늦은 쪽에서 최소 간격을 잰다
  const gapMin = M.FOLLOWUP_MIN_GAP_MS / MIN
  const lateWord = f([first, toM1])
  const early = M.judgeFollowupPost(lateWord, at(60 + gapMin - 5))
  const due = M.judgeFollowupPost(lateWord, at(60 + gapMin))
  check('⑱ 🔴 한참 뒤에 온 실회원 말 — 그 말에서 최소 간격 전에는 답 자리가 서지 않는다(직전 Persona 댓글만 보면 곧바로 답한다)',
    !(early.verdict === 'GO' && early.answersPeople)
    && !(early.verdict === 'GO' && early.seats.some((s) => s.target.kind === 'reply' && s.target.commentId === 'm1')),
    early.verdict === 'GO' ? early.reason : `${early.verdict} · ${early.reason}`)
  check('⑱ 🔴 그 말에서 최소 간격이 지나면 답 자리가 먼저 선다', due.verdict === 'GO' && due.answersPeople && due.target.kind === 'reply' && due.target.commentId === 'm1',
    due.verdict === 'GO' ? due.reason : `${due.verdict} · ${due.reason}`)
  const onlyPeople = M.judgeFollowupPost(f([...full.slice(0, -1), { ...toM1, atMin: 200 }]), at(203))
  check('⑱ 계획이 닫힌 글 — 답 자리만 남으면 그 말 시각 + 최소 간격까지 기다린다(WAIT 의 다시 볼 시각)',
    onlyPeople.verdict === 'WAIT' && onlyPeople.notBeforeMs === at(200 + gapMin), `${onlyPeople.verdict} · ${onlyPeople.reason}`)

  // 11 · 위기 신호(2026-12-16 판정 조건 3) — 정본 `judgeCrisisSignal` 하나로 · 유료 호출 전 · 원문을 사유에 담지 않는다
  const crisisText = '요즘은 정말 죽고 싶다는 생각만 들어요'
  const textOf = (map: Record<string, string>) => (id: string): string | undefined => map[id]
  if (due.verdict === 'GO') {
    const held = M.holdCrisisPeopleSeats(due, lateWord.comments, textOf({ m1: crisisText }))
    check('⑱ 🔴 위기 신호가 든 실회원 말 → 그 답 자리를 열지 않는다 · 사유에 원문 없음 · 관측 분모 1',
      held.held.length === 1 && held.held[0]!.commentId === 'm1' && !held.held[0]!.note.includes('죽고') && held.peopleSeats === 1
      && (held.go === null || held.go.seats.every((s) => s.target.kind !== 'reply' || s.target.commentId !== 'm1'))
      && (held.go === null || !held.go.answersPeople), JSON.stringify(held.held))
    const calm = M.holdCrisisPeopleSeats(due, lateWord.comments, textOf({ m1: '저도 그 드라마 봤어요' }))
    check('⑱ 평범한 말 → 그대로(같은 판정 · 답 자리 남음)', calm.go === due && calm.held.length === 0 && calm.people.join() === 'm1')
    const unknown = M.holdCrisisPeopleSeats(due, lateWord.comments, textOf({}))
    check('⑱ 🔴 본문을 모르면 답하지 않는다(fail-closed)', unknown.held.length === 1 && unknown.people.length === 0)
  } else check('⑱ 🔴 위기 신호 시험의 GO', false, `${due.verdict} · ${due.reason}`)
  const planOnly = M.judgeFollowupPost(f([first]), at(200))
  if (planOnly.verdict === 'GO') {
    const p0 = M.holdCrisisPeopleSeats(planOnly, f([first]).comments, textOf({ c1: crisisText }))
    check('⑱ Persona 댓글(계획의 자리 대상)은 위기 판정 대상이 아니다 — 실사용자 말에만 건다', p0.go === planOnly && p0.peopleSeats === 0)
  } else check('⑱ 계획의 자리 GO', false, `${planOnly.verdict} · ${planOnly.reason}`)
  // 러너 — GO 판정마다 순서 정하기 · 유료 호출 전에 이 함수를 부르고 관측 줄을 늘 찍는다 · 정기 회차 진입점이 알림을 준다
  const runSrc18 = readFileSync(process.env.FOLLOWUP_RUN_SOURCE ?? join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  const holdAt = runSrc18.indexOf('const h = holdCrisisPeopleSeats(v, f.comments, (id) => contentOf.get(id))')
  check('⑱ 🔴 러너 — 판정 직후(순서 정하기 · 유료 호출 전) 위기 신호 자리를 빼고 남은 판정만 회차에 넣는다',
    holdAt > 0 && holdAt < runSrc18.indexOf('const ordered = orderFollowupGo(eligibleReady)')
    && runSrc18.includes('if (h.go === null) continue') && runSrc18.includes('go: h.go, facts: f })'))
  check('⑱ 🔴 러너 — 관측 줄은 분기 없이 늘 찍는다(답 자리 · 적재 · 위기로 안 엶)',
    runSrc18.includes('\n  lines.push(`실회원 답 자리 ${peopleSeatsSeen} · 적재 ${peopleEnqueued} · 위기로 안 엶 ${crisisHolds.length}`)')
    && runSrc18.includes('if (p.go.target.kind === \'reply\' && peopleTargetIds.has(p.go.target.commentId)) peopleEnqueued += 1'))
  // 🔴 실회원 글(C-2 · 2026-12-16) — 위기 신호 글은 판정 전에 통째로 뺀다 · 관측 줄 · 같은 알림 경로
  const crisisAt = runSrc18.indexOf('      const crisis = memberPostCrisisOf(src)\n')
  check('⑱ 🔴 러너 — 위기 신호가 든 실회원 글은 판정(`judgeFollowupPost`) 전에 빼고 넘어간다(추가 댓글 · 답 모두 0)',
    crisisAt > 0 && crisisAt < runSrc18.indexOf('    const v = judgeFollowupPost(f, nowMs)')
    && runSrc18.includes("        postCrisisHolds.push({ lane: 'member-post', postId: p.id, targetId: p.id, note: crisis })\n        continue\n"))
  check('⑱ 🔴 러너 — 실회원 글 관측 줄은 분기 없이 늘 찍는다 · 적재를 센다 · 알림은 답 자리와 같은 주입으로',
    runSrc18.includes('\n  lines.push(`추가 댓글 · 실회원 글 대상 ${memberPostsSeen} · 적재 ${memberPostEnqueued} · 위기로 안 엶 ${postCrisisHolds.length}`)')
    && runSrc18.includes('      if (memberPostIds.has(input.post.id)) memberPostEnqueued += 1\n')
    && runSrc18.includes('await deps.crisisNotify(allCrisisHolds)'))
  const loopLib = readFileSync(join(here, 'lib/persona-comment-loop.mts'), 'utf-8')
  check('⑱ 🔴 첫 댓글 회차 — 실회원 글 관측 줄을 늘 찍고 위기 글은 같은 알림 주입으로 보낸다',
    loopLib.includes('\n  lines.push(memberLine)\n') && loopLib.includes("lane: 'member-post' as const")
    && readFileSync(join(here, 'persona-comment-loop.mts'), 'utf-8').split('crisisNotify: makeCrisisNotify(join(commentLoopLedgerDir(), CRISIS_ALERT_STATE_FILE))').length - 1 === 2)
  check('⑱ 🔴 러너 후보 조회 — Persona 글에 바로 단 실사용자 말이 마감 안이면 글 마감이 지나도 다시 읽는다',
    runSrc18.includes("{ personaId: { not: null }, comments: { some: {\n          commentOrigin: { in: ['MEMBER', 'GUEST'] }, isDeleted: false, createdAt: { gte: since, lte: now }, parentId: null,"))
  check('⑱ 🔴 정기 회차 진입점이 위기 알림을 운영 회차에만 준다',
    readFileSync(join(here, 'persona-comment-loop.mts'), 'utf-8').includes('...(LIVE ? { crisisNotify: makeCrisisNotify(join(commentLoopLedgerDir(), CRISIS_ALERT_STATE_FILE)) } : {}),'))
  // 알림 — 같은 대상 한 번 · 원문 0
  const dir = mkdtempSync(join(tmpdir(), 'crisis-alert-'))
  try {
    const sent: string[] = []
    let clock = at(0)
    const notify = makeCrisisNotify(join(dir, 'state.json'), async (m) => { sent.push(`${m.title} ${m.reason} ${m.next}`) }, () => clock)
    const hold = { lane: 'member-reply' as const, postId: 'post-abcdef12345', targetId: 'm1', note: '위기 신호(명시 표현)' }
    const r1 = await notify([hold])
    clock += 20 * MIN
    const r2 = await notify([hold])
    const r3 = await notify([hold, { ...hold, targetId: 'm2' }])
    clock += 3 * 86_400_000
    const r4 = await notify([hold])
    check('⑱ 🔴 위기 알림 — 같은 대상은 한 번(회차마다 다시 보내지 않는다) · 새 대상만 · 이틀 지나면 기록을 지운다',
      r1.sent === 1 && r2.sent === 0 && r3.sent === 1 && r4.sent === 1 && sent.length === 3, JSON.stringify([r1, r2, r3, r4]))
    // 🔴 닿지 않은 전송은 「보냈다」로 적지 않는다 — 다음 회차가 다시 보낸다(전송 전에 적으면 알림 0 인데 이틀 조용하다)
    let reach: 'down' | 'throw' | 'ok' = 'down'
    let tries = 0
    const flaky = makeCrisisNotify(join(dir, 'state-flaky.json'), async () => {
      tries += 1
      if (reach === 'throw') throw new Error('network')
      return { sent: reach === 'ok' }
    }, () => clock)
    const f1 = await flaky([hold])
    reach = 'throw'
    const f2 = await flaky([hold])
    reach = 'ok'
    const f3 = await flaky([hold])
    const f4 = await flaky([hold])
    check('⑱ 🔴 위기 알림 — 닿지 않으면(미설정 · 타임아웃 · throw) 기록하지 않고 다음 회차가 다시 보낸다 · 닿은 뒤엔 한 번',
      f1.sent === 0 && f1.failed === 1 && f2.sent === 0 && f2.failed === 1 && f3.sent === 1 && f3.failed === 0 && f4.sent === 0 && f4.failed === 0 && tries === 3,
      JSON.stringify([f1, f2, f3, f4, tries]))
    check('⑱ 🔴 위기 알림 — 원문 0 · 「창업자가 지금 할 일」 한 줄', sent.every((x) => !x.includes('죽고') && x.includes('창업자가 지금 할 일')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ═════════ ⑲ 실회원 글(C-2 · 2026-12-14) — 같은 엔진이 실회원 글에도 잇는다 · 글쓴이가 차단한 Persona 는 그 글에 가지 않는다 ═════════
{
  const first: FxComment = { id: 'c1', atMin: 10, origin: 'PERSONA', persona: 'pB', provenance: 'auto' }
  // 🔴 실회원 글의 대화 크기 재료는 표지(크기 3) — 러너 · 발행 트랜잭션이 `threadSourceForPost` 로 만든다
  const memberPost = (comments: FxComment[], blocks: Record<string, string[]> = {}) =>
    factsOf(FX_POST, { post: { author: null, writer: 'uW', blocks }, comments }, MEMBER_POST_SOURCE)
  const at = (min: number) => T0 + min * MIN
  const label = (s: FollowupModule.FollowupSeat) =>
    `${s.target.kind === 'reply' ? s.target.commentId : 'post'}/${s.speaker.kind}${s.speaker.kind === 'other' ? '' : `:${s.speaker.personaId}`}`
  const go = M.judgeFollowupPost(memberPost([first]), at(200))
  check('⑲ 🔴 실회원 글에도 계획의 자리가 선다(Persona 글 한정을 지웠다)', go.verdict === 'GO', `${go.verdict} · ${go.reason}`)
  check('⑲ 실회원 글에는 글쓴이(author) 자리가 없다',
    go.verdict === 'GO' && go.seats.every((s) => s.speaker.kind !== 'author'), go.verdict === 'GO' ? go.seats.map(label).join(',') : go.verdict)
  const many = M.judgeFollowupPost(memberPost([first,
    ...['m1', 'm2', 'm3'].map((id, i): FxComment => ({ id, atMin: 20 + i, origin: 'MEMBER', member: `u-${id}` }))]), at(200))
  check('⑲ 🔴 실회원 댓글 3건 달린 실회원 글에도 계획의 자리는 선다', many.verdict === 'GO', `${many.verdict} · ${many.reason}`)
  // 🔴 실회원 글 크기 3(2026-12-16 창업자 결정) — Persona 댓글 2건이면 한 자리 더 · 3건이면 계획이 닫힌다
  const p2: FxComment = { id: 'c2', atMin: 30, origin: 'PERSONA', persona: 'pC', provenance: 'followup' }
  const p3: FxComment = { id: 'c3', atMin: 50, origin: 'PERSONA', persona: 'pD', provenance: 'followup' }
  const two = M.judgeFollowupPost(memberPost([first, p2]), at(470))
  const three = M.judgeFollowupPost(memberPost([first, p2, p3]), at(470))
  check('⑲ 🔴 실회원 글 대화 크기 3 — Persona 2건이면 자리가 서고 3건이면 더 열지 않는다',
    two.verdict === 'GO' && three.verdict !== 'GO', `${two.verdict} · ${two.reason} / ${three.verdict} · ${three.reason}`)

  const blocked = M.judgeFollowupPost(memberPost([first], { uW: ['pB'] }), at(200))
  check('⑲ 🔴 글쓴 회원이 차단한 Persona 는 제외 목록에 든다',
    blocked.verdict === 'GO' && blocked.excludePersonaIds.includes('pB'), blocked.verdict === 'GO' ? blocked.excludePersonaIds.join(',') : blocked.verdict)
  // 다시 답글 자리 — pC 가 pB 의 첫 댓글에 답했다 → 계획의 답글 자리는 pB 가 다시 답하는 자리다
  const c1Reply: FxComment = { id: 'a1', atMin: 40, parent: 'c1', origin: 'PERSONA', persona: 'pC', provenance: 'followup' }
  const backSeats = (blocks: Record<string, string[]>) => M.followupSeatsOf(memberPost([first, c1Reply], blocks), 3).seats.map(label).join(',')
  check('⑲ 대조 — 차단이 없으면 pB 가 다시 답하는 자리가 선다', backSeats({}).includes('a1/returning:pB'), backSeats({}))
  check('⑲ 🔴 글쓴 회원이 차단한 Persona 는 다시 답글 자리에도 서지 않는다',
    !backSeats({ uW: ['pB'] }).includes('returning:pB'), backSeats({ uW: ['pB'] }))
  const toFirst: FxComment = { id: 'm1', atMin: 60, parent: 'c1', origin: 'MEMBER', member: 'uW' }
  const seats = (blocks: Record<string, string[]>) => M.peopleSeatsOf(memberPost([first, toFirst], blocks), at(80)).map(label).join(',')
  check('⑲ 글쓴 회원이 Persona 댓글에 단 답 → 그 Persona 가 답한다', seats({}) === 'm1/returning:pB', seats({}))
  check('⑲ 🔴 글쓴 회원이 그 Persona 를 차단했다 → 답하지 않는다', seats({ uW: ['pB'] }) === '', seats({ uW: ['pB'] }))
  const otherToFirst: FxComment = { id: 'm2', atMin: 60, parent: 'c1', origin: 'MEMBER', member: 'uOther' }
  const otherSeats = (blocks: Record<string, string[]>) => M.peopleSeatsOf(memberPost([first, otherToFirst], blocks), at(80)).map(label).join(',')
  check('⑲ 🔴 글쓴 회원이 차단한 Persona 는 다른 회원의 말에도 그 글에서 답하지 않는다',
    otherSeats({}) === 'm2/returning:pB' && otherSeats({ uW: ['pB'] }) === '', `${otherSeats({})} / ${otherSeats({ uW: ['pB'] })}`)
  check('⑲ 차단은 글쓴 회원 · 그 Persona 에만 닿는다', seats({ uW: ['pZ'], uOther: ['pB'] }) === 'm1/returning:pB', seats({ uW: ['pZ'], uOther: ['pB'] }))

  // 발행 트랜잭션 — 같은 함수로 다시 본다 · 그 사이 글쓴이가 차단했으면 막는다
  const pick = go.verdict === 'GO' ? go.seats.find((s) => s.speaker.kind === 'other') : undefined
  if (go.verdict === 'GO' && pick !== undefined) {
    const seatGo = M.followupGoForSeat(go, pick)
    const post = memberPost([first])
    const txFacts: FollowupModule.FollowupPublishFacts = {
      switch: { enabled: true, reason: 'on' }, commentStage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING',
      dedupKey: seatGo.key, editDiff: M.followupEditDiffOf(M.stampOf(FX_POST, seatGo)), post, candidatePersonaId: 'pC', otherOpenQueue: false,
      profile: fx.profiles.approved, runtimeStage: 'd10', followupsTodayInTx: 0, personaFollowupsTodayInTx: 0, nowMs: at(210),
    }
    const ok = M.judgeFollowupPublish(txFacts)
    check('⑲ 🔴 발행 — 실회원 글의 추가 댓글(다른 사람 자리) → 발행', ok.ok, ok.blockers.join(' | '))
    const late = M.judgeFollowupPublish({ ...txFacts, post: { ...post, memberBlocks: new Map([['uW', new Set(['pC'])]]) } })
    check('⑲ 🔴 발행 — 그 사이 글쓴 회원이 그 Persona 를 차단했다 → 막음', !late.ok && late.blockers.some((b) => b.includes('글쓴이가 차단')), late.blockers.join(' | '))
    const ext = M.judgeFollowupPublish({ ...txFacts, post: { ...post, externalSendAllowed: false } })
    check('⑲ 🔴 발행 — 외부로 보내지 않는 글이면 막음', !ext.ok, ext.blockers.join(' | '))
  } else check('⑲ 🔴 발행 시험의 GO(다른 사람 자리)', false, go.verdict === 'GO' ? go.seats.map(label).join(',') : `${go.verdict} · ${go.reason}`)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — ${lines.length}개 검사 · DB 0 · provider 0 · write 0`)
process.exit(failures === 0 ? 0 : 1)
