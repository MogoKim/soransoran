#!/usr/bin/env tsx
/**
 * 🔴 늦은 첫 댓글 검사 — 첫 댓글을 받을 수 있는 기간 = 대화 마감 8시간 (2026-12-10)
 *
 *   npm run check:first-comment-deadline
 *
 * 순수 함수 + 조회 조건을 따르는 가짜 조회만 돈다 — DB 0 · provider 0 · write 0.
 * 실제 DB 쪽(어제 22:30 글 · 지금 00:20)은 격리 DB 검사(`persona:followup-db-check`)가 본다.
 * 변이 시험(`first-comment-deadline-mutation.mts`)이 `*_MODULE` env 로 변이 모듈을 하나씩 주입한다.
 *
 * 왜(12-08 실측): 하루 상한 500 이 18:45 에 찼고, 그 뒤 공개된 6편은 60분이 지나 무인 레인이 **영원히** 막았다 —
 *    60분은 「60분 안 첫 댓글」을 **재는** 목표 수인데 발행 · 후보 · 예산 조회 · 시도 기억을 **막는** 데에도 쓰였다.
 *    막는 다섯 자리를 대화 마감(`THREAD_DEADLINE_MS`)으로 바꾸고, 재는 60분(`AUTO_FIRST_COMMENT_WINDOW_MS`)은 그대로 둔다.
 *
 * 잡는 것
 *   ① 발행 판정(`judgeAutoLane`) — 61분 통과 · 8시간 안 통과 · 8시간+1분 막음 · 첫 댓글 있으면 막음
 *   ② 생성 전 후보(`isAutoLaneCandidatePost`) — 같은 경계
 *   ③ 예산 조회(`countManagedPostsToday`) — 00:20 조회가 어제 22:30 글을 읽고 그 글을 기다리는 글로 센다
 *   ④ 시도 기억(`FIRST_COMMENT_ATTEMPT_LANE`) — 61분째 시도 줄 SCHEMA OK · 8시간+1 줄 SCHEMA_MISMATCH · TTL · 손상 복구 시각
 *   ⑤ 새 글 먼저(planner 나이 해상도 시간) — 어제 22:30 글과 지금 00:20 글이 둘 다 댓글 0 이면 00:20 글이 먼저
 *   ⑥ 재는 60분은 그대로 — 막는 자리만 바꿨다
 *   ⑦ 추가 댓글 양보(`followup-run` 의 `pendingFirstComments`)는 재는 60분으로 자른다 — 받는 기간(8시간)이 아니다.
 *      8시간이면 첫 댓글이 막힌 글 하나가 추가 댓글을 8시간 굶긴다(12-10 메인 판정 · 변경 0). 원문을 읽어 그 줄이
 *      양보 판정 안 · `isAutoLaneCandidatePost` 앞에 있는지 본다(만든 것과 연결된 것은 다르다).
 *      파일 경로는 `FOLLOWUP_RUN_FILE` env 로 바꿀 수 있다(변이용)
 */
import { presenceParamsOf } from '../src/lib/persona-presence'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as AutoLaneModule from '../src/lib/persona-comment-auto-lane'
import type * as SourceModule from '../src/lib/persona-comment-bootstrap-source'
import type * as PolicyModule from '../src/lib/persona-comment-attempt-policy'
import type * as PlannerModule from '../src/lib/persona-comment-planner'
import type * as TargetsModule from './lib/persona-comment-targets'
import { THREAD_DEADLINE_MS } from '../src/lib/persona-thread-target'

const here = dirname(fileURLToPath(import.meta.url))
const lib = (f: string): string => join(here, '../src/lib', f)
const L = (await import(process.env.AUTO_LANE_MODULE ?? lib('persona-comment-auto-lane.ts'))) as typeof AutoLaneModule
const S = (await import(process.env.BOOTSTRAP_SOURCE_MODULE ?? lib('persona-comment-bootstrap-source.ts'))) as typeof SourceModule
const P = (await import(process.env.ATTEMPT_POLICY_MODULE ?? lib('persona-comment-attempt-policy.ts'))) as typeof PolicyModule
const N = (await import(process.env.PLANNER_MODULE ?? lib('persona-comment-planner.ts'))) as typeof PlannerModule
const TG = (await import(process.env.TARGETS_MODULE ?? join(here, 'lib/persona-comment-targets.ts'))) as typeof TargetsModule

let failures = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const MIN = 60_000
const HOUR = 60 * MIN
/** 2026-12-09 00:20 KST — 어제 저녁 상한이 찬 뒤 자정을 넘긴 첫 회차 */
const NOW = Date.parse('2026-12-09T00:20:00+09:00')
const DAY_START = Date.parse('2026-12-09T00:00:00+09:00')
const Y2230 = Date.parse('2026-12-08T22:30:00+09:00')

check('⑥ 대화 마감은 8시간이다(정본 `THREAD_DEADLINE_MS`)', THREAD_DEADLINE_MS === 8 * HOUR)
check('⑥ 🔴 재는 60분은 그대로다(단계 증거 · 퍼널 · 슬롯 계약 · schedule 템플릿)',
  L.AUTO_FIRST_COMMENT_WINDOW_MINUTES === 60 && L.AUTO_FIRST_COMMENT_WINDOW_MS === HOUR)

// ═════════ ① 발행 판정 ═════════
{
  const base: AutoLaneModule.AutoLaneFacts = {
    stage: 'bootstrap-auto', actor: 'automation', queueStatus: 'PENDING', nowMs: NOW,
    postPublishedAtMs: NOW - 10 * MIN, personaCommentsOnPost: 0,
    postAuthorPersonaId: 'persona-author', candidatePersonaId: 'persona-commenter',
  }
  const lane = (o: Partial<AutoLaneModule.AutoLaneFacts>) => L.judgeAutoLane({ ...base, ...o })
  check('① 🟢 61분 된 글 · 첫 댓글 0 → 통과', lane({ postPublishedAtMs: NOW - 61 * MIN }).ok, lane({ postPublishedAtMs: NOW - 61 * MIN }).blockers.join(' / '))
  check('① 🟢 어제 22:30 글을 00:20 에(110분) → 통과', lane({ postPublishedAtMs: Y2230 }).ok)
  check('① 🟢 7시간 59분 → 통과', lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS + MIN }).ok)
  check('① 🟢 경계 — 정확히 8시간 → 통과', lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS }).ok)
  const late = lane({ postPublishedAtMs: NOW - THREAD_DEADLINE_MS - MIN })
  check('① 🔴 8시간 1분 → 막는다 · 사유는 대화 마감', !late.ok && late.blockers.some((b) => b.includes('대화 마감 8시간')), late.blockers.join(' / '))
  check('① 🔴 첫 댓글이 이미 있으면 61분이어도 막는다', !lane({ postPublishedAtMs: NOW - 61 * MIN, personaCommentsOnPost: 1 }).ok)
}

// ═════════ ② 생성 전 후보 ═════════
{
  const id = 'cm-deadline-check-post'
  const cand = (publishedAtMs: number, personaComments = 0) =>
    L.isAutoLaneCandidatePost({ id, publishedAtMs, personaComments, hasOpenQueue: false }, NOW)
  check('② 🟢 61분 · 첫 댓글 0 → 후보', cand(NOW - 61 * MIN))
  check('② 🟢 어제 22:30 글 → 00:20 후보', cand(Y2230))
  check('② 🟢 7시간 59분 → 후보', cand(NOW - THREAD_DEADLINE_MS + MIN))
  check('② 🔴 8시간 1분 → 후보 아님(돈을 쓰지 않는다)', !cand(NOW - THREAD_DEADLINE_MS - MIN))
  check('② 🔴 첫 댓글 있음 → 후보 아님', !cand(NOW - 61 * MIN, 1))
}

// ═════════ ③ 예산 조회 — 조회 조건을 따르는 가짜 조회 ═════════
{
  type Row = {
    source: string; publishAt: Date | null; createdAt: Date; status: string
    isMicroSeed: boolean; permanentNoindex: boolean; indexPromotionBlocked: boolean
    persona: { code: string } | null; operatorWriterId: string | null; author: null
    comments: { personaId: string | null }[]
  }
  const row = (atMs: number, personaIds: (string | null)[] = []): Row => ({
    source: 'SYSTEM', publishAt: new Date(atMs), createdAt: new Date(atMs), status: 'PUBLISHED',
    isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false,
    persona: { code: 'P02' }, operatorWriterId: null, author: null,
    comments: personaIds.map((personaId) => ({ personaId })),
  })
  const table = [row(Y2230), row(NOW - THREAD_DEADLINE_MS - MIN)]
  // 🔴 가짜 조회는 실제 조회처럼 where(상태 · createdAt 범위)를 따른다 — 실제보다 많이 돌려주지 않는다
  const db = {
    post: {
      findMany: async (args: { where: { status: string; createdAt: { gte: Date; lte: Date } } }): Promise<Row[]> =>
        table.filter((r) => r.status === args.where.status
          && r.createdAt.getTime() >= args.where.createdAt.gte.getTime() && r.createdAt.getTime() <= args.where.createdAt.lte.getTime()),
    },
  } as unknown as SourceModule.PostReader
  const m = await S.countManagedPostsToday(db, new Date(DAY_START), new Date(NOW))
  check('③ 🔴 00:20 조회가 어제 22:30 글을 읽고 기다리는 글로 센다(오늘 글 0편 · 8시간 지난 글은 안 센다)',
    m !== null && m.awaitingFirstComment === 1 && m.eligible === 1 && m.personaPostsToday === 0, JSON.stringify(m))
  const noon = await S.countManagedPostsToday(db, new Date(DAY_START), new Date(DAY_START + 12 * HOUR))
  check('③ 한낮(12:00) 조회 하한은 자정 그대로 — 어제 글을 끌어오지 않는다',
    noon !== null && noon.eligible === 0 && noon.awaitingFirstComment === 0, JSON.stringify(noon))
}

// ═════════ ④ 시도 기억 ═════════
{
  const lane = P.FIRST_COMMENT_ATTEMPT_LANE
  const pub = Y2230
  const entry = (attemptedAtMs: number): PolicyModule.AttemptEntry => ({
    postId: 'cm-deadline-check-post', personaCode: 'P14', reactionRole: 'empathy', postPublishedAtMs: pub,
    attemptedAtMs, step: 'STARTED', failedGates: [], blockCodes: [],
  })
  const parse = (attemptedAtMs: number) => P.parseAttemptJournal(P.serializeAttemptJournal([entry(attemptedAtMs)]))
  check('④ 🟢 61분째 시도 줄 → SCHEMA OK', parse(pub + 61 * MIN).ok)
  check('④ 🟢 8시간 정각 시도 줄 → SCHEMA OK', parse(pub + THREAD_DEADLINE_MS).ok)
  const over = parse(pub + THREAD_DEADLINE_MS + 1)
  check('④ 🔴 8시간+1ms 시도 줄 → SCHEMA_MISMATCH · 사유에 8시간 window', !over.ok && over.code === 'SCHEMA_MISMATCH' && over.reason.includes('8시간 window'),
    over.ok ? 'ok' : over.reason)
  check('④ 🟢 61분째 시작 기록을 받는다', P.withAttemptStarted([], entry(pub + 61 * MIN), pub + 61 * MIN).ok)
  check('④ 🔴 TTL — 발행 + 8시간까지(포함) 기억하고 1ms 뒤 잊는다',
    P.isAttemptActive(entry(pub + 61 * MIN), pub + THREAD_DEADLINE_MS) && !P.isAttemptActive(entry(pub + 61 * MIN), pub + THREAD_DEADLINE_MS + 1))
  check('④ 🔴 61분째에도 같은 조합을 다시 보내지 않는다(기억이 살아 있다)',
    !P.withAttemptStarted([entry(pub + 10 * MIN)], entry(pub + 61 * MIN), pub + 61 * MIN).ok)
  check('④ 🔴 손상본 자동 복구는 마지막 쓰기 + 8시간 뒤 — 그 안의 시도를 모르면 fail-closed',
    lane.allExpiredAtMs(NOW) === NOW + THREAD_DEADLINE_MS && lane.attemptWindowMs === THREAD_DEADLINE_MS)
  check('④ lane 이름표 = 8시간 window', lane.windowLabel === '8시간 window')
}

// ═════════ ⑤ 새 글 먼저 — planner 나이 해상도(시간) ═════════
{
  type Post = PlannerModule.PlannerPost
  const mkPost = (o: Partial<Post> & { id: string }): Post => ({
    status: 'PUBLISHED', authorPersonaCode: null, memberComments: 0, personaComments: 0,
    personaCodesOnPost: [], openQueuePersonaCodes: [], authorBlockedPersonaCodes: [],
    publishedAtMs: NOW - HOUR, onHold: false, operatorWritten: false, memberCrisis: null,
    title: '요즘 잠이 잘 안 와요', body: '새벽에 자꾸 깹니다', ...o,
  })
  const mkPersona = (code: string): PlannerModule.PlannerPersona => ({
    code, status: 'active', realMember: { accountCount: 0, providerId: null },
    seedComplete: true, forbiddenReactionRoles: [], recentFailures: 0, presence: presenceParamsOf(null, 'fixture'), recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    life: { noGoTopics: [], noGoExpressions: [] },
  })
  // 🔴 id 순으로는 늦은 글이 앞이다 — 나이가 같은 점수로 묶이면 늦은 글이 먼저 뽑힌다
  const late = mkPost({ id: 'a-yesterday-2230', publishedAtMs: Y2230 })
  const fresh = mkPost({ id: 'z-today-0020', publishedAtMs: NOW })
  check('⑤ 🔴 우선순위 수 — 지금 00:20 글 < 어제 22:30 글(둘 다 댓글 0)',
    N.priorityOf(fresh, NOW) < N.priorityOf(late, NOW), `${N.priorityOf(fresh, NOW)} / ${N.priorityOf(late, NOW)}`)
  const r = N.planCommentDistribution({
    posts: [late, fresh], personas: [mkPersona('P01'), mkPersona('P02')], limit: 1, nowMs: NOW, recentRoleCounts: {},
  })
  check('⑤ 🔴 상한 1 — 어제 22:30 글 · 지금 00:20 글 · 둘 다 댓글 0 → 00:20 글이 먼저',
    r.items.length === 1 && r.items[0]!.postId === fresh.id, r.items.map((i) => i.postId).join(','))
  check('⑤ 댓글 수가 먼저다 — 아주 오래된 0개 글도 댓글 1개 새 글보다 앞(나이 상한 720시간 < 댓글 한 칸 1000)',
    N.priorityOf(mkPost({ id: 'old', publishedAtMs: NOW - 400 * 24 * HOUR }), NOW)
    < N.priorityOf(mkPost({ id: 'new1', memberComments: 1, publishedAtMs: NOW }), NOW))
  check('⑤ 일 사이 순서는 그대로 — 1일 된 글 < 10일 된 글',
    N.priorityOf(mkPost({ id: 'd1', publishedAtMs: NOW - 24 * HOUR }), NOW) < N.priorityOf(mkPost({ id: 'd10', publishedAtMs: NOW - 240 * HOUR }), NOW))
}

// ═════════ ⑦ 추가 댓글 양보는 재는 60분 — followup-run 원문 ═════════
{
  const file = process.env.FOLLOWUP_RUN_FILE ?? join(here, 'lib/persona-comment-followup-run.mts')
  const src = readFileSync(file, 'utf-8')
  const start = src.indexOf('const pendingFirstComments = sourcePosts.filter((p) => {')
  const end = start < 0 ? -1 : src.indexOf('}).length', start)
  const block = start < 0 || end < 0 ? '' : src.slice(start, end)
  const cut = block.indexOf('    if (p.publishAtMs === null || nowMs - p.publishAtMs > AUTO_FIRST_COMMENT_WINDOW_MS) return false\n')
  const cand = block.indexOf('isAutoLaneCandidatePost(')
  check('⑦ 양보 판정(`pendingFirstComments`) 블록을 찾았다', block !== '')
  check('⑦ 🔴 양보는 재는 60분(`AUTO_FIRST_COMMENT_WINDOW_MS`) 밖 글을 `isAutoLaneCandidatePost` 앞에서 뺀다 — 8시간 양보 0',
    cut >= 0 && cand >= 0 && cut < cand, `자르는 줄 ${cut} · 후보 판정 ${cand}`)
  // 🔴 2026-12-16 판정 C-2 조건 f — 첫 댓글 planner 가 빼는 글은 양보 수에 세지 않는다(같은 함수 · 마지막 거름)
  check('⑦ 🔴 양보 수는 첫 댓글 planner 와 같은 함수로 거른다(`plannerPostOf` → `judgePlannerPost`)',
    block.includes('    return judgePlannerPost(plannerPostOf(p, []), nowMs).length === 0\n'))
}

// ═════════ ⑧ 실회원 글(2026-12-16 · C-2) — planner 가 보는 글 · 양보 수 ═════════
{
  const VIS: TargetsModule.SourcePost['visibility'] = { status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false }
  const src = (o: Partial<TargetsModule.SourcePost>): TargetsModule.SourcePost => ({
    id: 'x', source: 'USER', title: '오늘 하루', content: '그냥 이런저런 이야기를 적어 봐요', boardType: 'FREE',
    publishAtMs: NOW - 10 * MIN, category: null, sourceSite: null, authorPersonaCode: null, authorOperatorWriterId: null,
    author: { providerId: 'kakao', isAdmin: false, accountCount: 1 }, visibility: VIS,
    comments: [], personaCodesEverOnPost: [], authorBlockedPersonaCodes: [], ...o,
  })
  const persona = (o: Partial<TargetsModule.SourcePost>) => src({ source: 'SYSTEM', authorPersonaCode: 'P02', author: null, ...o })
  const CRISIS = '요즘은 정말 죽고 싶다는 생각만 들어요'
  const codesOf = (p: TargetsModule.SourcePost): string[] => N.judgePlannerPost(TG.plannerPostOf(p, []), NOW).map((b) => b.code)
  check('⑧ 🔴 실회원 가입인사는 연다 · Persona 가입인사는 그대로 뺀다',
    TG.plannerPostOf(src({ category: '가입인사' }), []).onHold === false && TG.plannerPostOf(persona({ category: '가입인사' }), []).onHold === true)
  check('⑧ 🔴 실회원 글의 위기 신호 — 본문 · 제목 둘 다 잰다 · Persona 글은 이 판정 밖',
    TG.memberPostCrisisOf(src({ content: CRISIS })) !== null && TG.memberPostCrisisOf(src({ title: '죽고 싶어요', content: '그냥요' })) !== null
    && TG.memberPostCrisisOf(src({})) === null && TG.memberPostCrisisOf(persona({ content: CRISIS })) === null)
  check('⑧ 🔴 위기 신호가 든 실회원 글은 planner 가 뺀다(POST_MEMBER_CRISIS)', codesOf(src({ content: CRISIS })).includes('POST_MEMBER_CRISIS'))
  // 양보 수 — 러너의 마지막 거름과 같은 식으로 센다: 평범한 실회원 글 · 실회원 가입인사만 남는다
  const waiting = [
    src({ id: 'm' }), src({ id: 'mg', category: '가입인사' }), src({ id: 'mc', content: CRISIS }),
    persona({ id: 'pg', category: '가입인사' }), src({ id: 'op', authorOperatorWriterId: 'op-1' }),
  ].filter((p) => N.judgePlannerPost(TG.plannerPostOf(p, []), NOW).length === 0).map((p) => p.id)
  check('⑧ 🔴 양보 수 — planner 가 빼는 글(위기 신호 실회원 글 · Persona 가입인사 · 운영자 글)은 세지 않는다',
    waiting.join() === 'm,mg', waiting.join())
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — ${lines.length}개 검사 · DB 0 · provider 0 · write 0`)
process.exit(failures === 0 ? 0 : 1)
