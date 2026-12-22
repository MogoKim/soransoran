#!/usr/bin/env tsx
/**
 * 댓글 ② 검사 (2026-12-05) — 지금 시각 · 앞 댓글 · 물음 답 자리 · 부드러운 다른 의견. 🔴 DB · provider · 네트워크 · env 파일 0
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/comment2-check.mts
 *
 *   ① `kstNowLine` — 시간대 경계 8개 · 요일 · UTC 15시 = KST 자정 넘김
 *   ② 첫 댓글 · 추가 댓글 프롬프트에 [지금] 줄과 그 지시 · 운영 회차가 회차의 now 를 넘긴다
 *   ③ 앞 댓글 0개 · 물음 없는 글 → [지금] 줄(글 칸 한 줄 + 지시 한 줄)을 뺀 나머지가 origin/main 프롬프트와 바이트 같다
 *   ④ 앞 댓글 8개 → 전부 · 각 ≤120자 · 글쓴이 답글은 전문(첫 댓글 · 추가 댓글 같은 함수 · 12-10)
 *   ⑤ `asksQuestion` 표본 10(물음 6 · 아님 4) · 답 줄은 계획의 첫 "글에 답" 자리에만
 *   ⑥ 첫 댓글 planner(글 1,000개 모의)에 반박 0
 *   ⑦ 추가 댓글 모양 중 반박 0.3~1.5%(글 2,000개 모의) · 글쓴이 자리 0 · 추가 댓글 자리 · 도장이 반박을 받는다
 *   ⑧ 글 id 500개의 계획 크기 · 간격 · 자리 종류 순서가 origin/main 과 같다(보통 · 뜨거운 글)
 *   ⑨ fixture 댓글은 실제 댓글 꼴(중앙 약 50자 · 최대 500자)을 넘지 않는다 · 호출 모양(입력 토큰)이 늘어난 만큼 올라갔다
 *   ⑩ P5(12-12) `kstPostedLine` — 분 · 시간 · 일 · 미래 null · 자정 넘김 · [지금] 바로 아래 · 둘 중 하나 없으면 바이트 동일 · 두 경로가 공개 시각을 넘긴다
 *
 * 🔴 변이(`comment2-mutation.mts`)가 이 검사를 모듈 경로 env 로 다시 부른다 — 기본은 저장소 파일이다.
 */
import { presenceParamsOf } from '../src/lib/persona-presence'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildCommentInput, voiceEvidenceFromAssets, type CommentInput } from '../src/lib/persona-comment-input'
import { planCommentDistribution, type PlannerPersona, type PlannerPost } from '../src/lib/persona-comment-planner'
import { ANSWER_QUESTION_CUE_LINE, NOW_CUE_LINE, PRIOR_COMMENTS_CUE_LINE } from './lib/persona-prompt'

const here = dirname(fileURLToPath(import.meta.url))
const MOD = {
  context: process.env.COMMENT2_CONTEXT_MODULE ?? join(here, '../src/lib/persona-comment-context.ts'),
  bridge: process.env.COMMENT2_BRIDGE_MODULE ?? join(here, 'lib/persona-comment-bridge.ts'),
  run: process.env.COMMENT2_RUN_MODULE ?? join(here, 'lib/persona-comment-followup-run.mts'),
  plan: process.env.COMMENT2_PLAN_MODULE ?? join(here, '../src/lib/persona-thread-plan.ts'),
  roles: process.env.COMMENT2_ROLES_MODULE ?? join(here, '../src/lib/persona-reaction-roles.ts'),
  followup: process.env.COMMENT2_FOLLOWUP_MODULE ?? join(here, '../src/lib/persona-comment-followup.ts'),
  cost: process.env.COMMENT2_COST_MODULE ?? join(here, '../src/lib/persona-comment-cost.ts'),
}
const LOOP_SRC = process.env.COMMENT2_LOOP_FILE ?? join(here, 'persona-comment-loop.mts')
const TARGETS_SRC = process.env.COMMENT2_TARGETS_FILE ?? join(here, 'lib/persona-comment-targets.ts')

const C = await import(MOD.context) as typeof import('../src/lib/persona-comment-context')
const B = await import(MOD.bridge) as typeof import('./lib/persona-comment-bridge')
const R = await import(MOD.run) as typeof import('./lib/persona-comment-followup-run.mjs')
const P = await import(MOD.plan) as typeof import('../src/lib/persona-thread-plan')
const RO = await import(MOD.roles) as typeof import('../src/lib/persona-reaction-roles')
const F = await import(MOD.followup) as typeof import('../src/lib/persona-comment-followup')
const CO = await import(MOD.cost) as typeof import('../src/lib/persona-comment-cost')

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  ❌ ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')

/**
 * 🔴 **origin/main 3d80dc2a 기준값** — 같은 fixture 를 바꾸기 전 코드로 만든 해시(2026-12-05 · 작업자 실측).
 *    계획(크기 · 자리 종류 · 간격)이나 [지금] 줄을 뺀 프롬프트가 한 바이트라도 바뀌면 여기서 FAIL 한다.
 * 🔴 프롬프트 두 값은 댓글 ③(2026-12-06)에서 다시 고정했다 — 6dfda5a2 와 다른 줄은 지움 · 합침 · 사실 줄뿐이고,
 *    그 줄 하나하나는 `comment3-check.mts` 가 조립한 문자열로 잠근다(계획 두 값은 그대로).
 */
const BASE = {
  /**
   * 🔴 계획 해시는 리듬 3판(2026-12-17 · 크기 = 최종 댓글 수 분포에서 한 번 · 원천 수의 크기는 따르지 않는다 · 시각 = 시차 곡선 × 시계)에서 다시 고정했다 —
   *    크기 식과 간격이 자리 목표 시각으로 바뀌어 리듬 P1 값(`5b660e60…`)은 근거를 잃었다. 글 500개 × 원천 0~24 · 공개 `C2_AT` 로 센다.
   *    자리 종류 · 모양 씨앗은 그대로다
   *    🔴 2026-12-22 존재 곡선 — 대화 시계가 상수(새벽 0.1 · 그 밖 1)에서 존재 곡선 24칸(낮 평균 1)으로 바뀌어 자리 **시각**만 다시 고정했다
   *    (옛 값 `5a252948…`). 크기 · 자리 종류 · 모양은 시계를 읽지 않는다 — 바뀐 것은 시각뿐이다. 열린 글은 배포 뒤 남은 자리 시각이 새 시계로 다시 놓인다
   */
  planBySource: '2673aa153c6c0f0faf1fce8d83fdd9de80cb8ab091b7266c6566f0585e7175df',
  firstPrompt: 'ca771776335a1aaed3902cb064a4000b655e21f6622ddc2c72505a85089f4507',
  followupPrompt: '797b0877dbaeda79f342e13520516c465c40f448b3b4876d69d2be550b89e2bc',
}

// ── fixture — 실제 댓글 꼴(중앙 약 50자 · 최대 500자) 안 ──
const PERSONA = {
  code: 'P90', ageBand: '50대', region: '경기', lifeStage: '자녀 독립기',
  identity: { job: '회사원', family: '남편 · 대학생 딸' }, voiceCore: { ending: '요', register: '존댓말' }, voiceVariations: ['짧게 맞장구'],
  noGoTopics: [] as string[], noGoExpressions: [] as string[], forbiddenReactionRoles: [] as string[],
}
const VOICE = voiceEvidenceFromAssets({ voiceCore: PERSONA.voiceCore, voiceVariations: PERSONA.voiceVariations, recentTexts: [] })
const POOL = ['저도 오늘 걸었어요', '날 풀리니 좋네요ㅎㅎ', '다리 뻐근한 거 공감해요']
const TITLE = '오늘 동네 한 바퀴 걸었어요'
const BODY = '날이 풀려서 저녁 먹고 동네 한 바퀴 걸었어요. 오랜만에 걸으니 다리가 뻐근하네요.'
const SHORT_COMMENTS: readonly [string, string][] = [['k1', '저도 저녁에 걷는데 좋더라고요'], ['k2', '다리 뻐근한 거 며칠 가요ㅎㅎ']]
const FRI_2PM = Date.parse('2026-12-04T14:20:00+09:00')

const inputOf = (post: CommentInput['post'], role = 'other'): CommentInput => {
  const b = buildCommentInput({ persona: PERSONA, post, reactionRole: role, voice: VOICE, memory: { has: false, note: '' } })
  if (!b.ok) throw new Error(`fixture 입력이 막혔다: ${b.blocks.map((x) => x.code).join(',')}`)
  return b.input
}
const promptOf = (input: CommentInput, nowMs?: number): { system: string; user: string } => {
  const p = B.buildPromptFromInput(input, [], undefined, { requireReference: false, formPool: POOL, ...(nowMs === undefined ? {} : { nowMs }) })
  if (!p.ok) throw new Error(`fixture 프롬프트가 막혔다: ${p.blocks.map((x) => x.code).join(',')}`)
  return { system: p.prompt.systemPrompt, user: p.prompt.userPayload }
}
const without = (text: string, lines: readonly string[]): string => text.split('\n').filter((l) => !lines.includes(l)).join('\n')
const shaOf = (p: { system: string; user: string }): string => sha(`${p.system}\u0000${p.user}`)
/** 🔴 이 검사의 글은 원천 댓글 10개 — 계획 크기는 글 id 로 뽑는다(1~12 · 원천 수의 크기를 따르지 않는다) */
const C2_SOURCE = 10
/** 이 검사의 글 공개 시각 — 자리 종류 · 모양은 시각과 무관하다(시각은 자리 목표 시각만 정한다) */
const C2_AT = Date.parse('2026-12-17T03:00:00Z')
const firstPostOf = (postId: string): number | null => P.firstPostOrdinalOf(P.threadPlanOf(postId, C2_SOURCE, C2_AT))

type Live = { id: string; commentOrigin: string; personaId: string | null; authorId: string | null }
const followupPost = (a: {
  postId: string; title?: string; body?: string; comments?: readonly [string, string][]
  seat: Parameters<typeof R.followupInputPostOf>[0]['seat']; firstPostOrdinal?: number | null
  /** 이 순번의 댓글은 글쓴이(`pAuthor`)가 단 답글이다 */
  authorAt?: readonly number[]
  /** 글이 올라온 시각(P5 · 필수 칸) — 주지 않으면 FRI_2PM 2시간 전 */
  publishedAtMs?: number
}): CommentInput['post'] => {
  const comments = a.comments ?? SHORT_COMMENTS
  const live: Live[] = comments.map(([id], i) => ({ id, commentOrigin: 'PERSONA', personaId: a.authorAt?.includes(i) === true ? 'pAuthor' : `pc${i}`, authorId: null }))
  return R.followupInputPostOf({
    post: { id: a.postId, title: a.title ?? TITLE, content: a.body ?? BODY, boardType: 'FREE', publishedAtMs: a.publishedAtMs ?? FRI_2PM - 2 * 3_600_000 },
    liveComments: live, contentOf: new Map(comments), seat: a.seat,
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity }, authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [],
    firstPostOrdinal: a.firstPostOrdinal === undefined ? firstPostOf(a.postId) : a.firstPostOrdinal,
  })
}
const postSeat = (ordinal: number) => ({ ordinal, target: { kind: 'post' as const, hook: 'other' as const }, speaker: { kind: 'other' as const } })

// ─────────────────────────────────────────────────────────
console.log('\n① 지금 한 줄 — 한국 시각 · 시간대 경계 · 요일 · 자정 넘김')
// ─────────────────────────────────────────────────────────
{
  const kst = (hm: string, date = '2026-12-04'): number => Date.parse(`${date}T${hm}:00+09:00`)
  const cases: [string, number, string][] = [
    ['04:59 새벽', kst('04:59'), '[지금] 12월 4일 금요일 새벽 4시쯤'],
    ['05:00 아침', kst('05:00'), '[지금] 12월 4일 금요일 아침 5시쯤'],
    ['08:59 아침', kst('08:59'), '[지금] 12월 4일 금요일 아침 8시쯤'],
    ['12:00 점심', kst('12:00'), '[지금] 12월 4일 금요일 점심 12시쯤'],
    ['12:59 점심', kst('12:59'), '[지금] 12월 4일 금요일 점심 12시쯤'],
    ['17:59 오후', kst('17:59'), '[지금] 12월 4일 금요일 오후 5시쯤'],
    ['20:59 저녁', kst('20:59'), '[지금] 12월 4일 금요일 저녁 8시쯤'],
    ['23:59 밤', kst('23:59'), '[지금] 12월 4일 금요일 밤 11시쯤'],
    ['09:00 오전(경계 다음)', kst('09:00'), '[지금] 12월 4일 금요일 오전 9시쯤'],
    ['13:00 오후(경계 다음)', kst('13:00'), '[지금] 12월 4일 금요일 오후 1시쯤'],
    ['18:00 저녁(경계 다음)', kst('18:00'), '[지금] 12월 4일 금요일 저녁 6시쯤'],
    ['21:00 밤(경계 다음)', kst('21:00'), '[지금] 12월 4일 금요일 밤 9시쯤'],
    ['설계 예시 — 금요일 오후 2시', FRI_2PM, '[지금] 12월 4일 금요일 오후 2시쯤'],
    ['🔴 UTC 15:00 = KST 다음 날 0시(날짜 · 요일 넘김)', Date.parse('2026-12-04T15:00:00Z'), '[지금] 12월 5일 토요일 새벽 12시쯤'],
    ['UTC 14:59 = KST 그날 밤', Date.parse('2026-12-04T14:59:00Z'), '[지금] 12월 4일 금요일 밤 11시쯤'],
    ['🔴 해 넘김(UTC 12-31 15:00 = KST 1월 1일)', Date.parse('2026-12-31T15:00:00Z'), '[지금] 1월 1일 금요일 새벽 12시쯤'],
    ['일요일', kst('10:30', '2026-12-06'), '[지금] 12월 6일 일요일 오전 10시쯤'],
  ]
  for (const [name, ms, want] of cases) {
    const got = C.kstNowLine(ms)
    check(`${name} → ${want}`, got === want, `지금 ${got}`)
  }
  check('같은 시각이면 같은 값(순수 · 시계를 읽지 않는다)', C.kstNowLine(FRI_2PM) === C.kstNowLine(FRI_2PM))
}

// ─────────────────────────────────────────────────────────
console.log('\n② 첫 댓글 · 추가 댓글 프롬프트에 [지금] 줄 — 회차의 now 로')
// ─────────────────────────────────────────────────────────
{
  const line = C.kstNowLine(FRI_2PM)
  const first = promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }), FRI_2PM)
  check('🔴 첫 댓글 — 글 칸 맨 위(본문: 바로 아래)에 [지금] 줄', first.user.includes(`본문:\n${line}\n${BODY}`), first.user.slice(0, 120))
  check('🔴 첫 댓글 — [지금] 지시 한 줄', first.system.split('\n').includes(NOW_CUE_LINE))
  const fu = promptOf(inputOf(followupPost({ postId: 'c2-fu', seat: postSeat(3) })), FRI_2PM)
  check('🔴 추가 댓글 — 글 칸 맨 위에 [지금] 줄(그 아래 [글] 줄 · P5)', fu.user.includes(`본문:\n${line}\n${C.kstPostedLine(FRI_2PM - 2 * 3_600_000, FRI_2PM)!}\n${BODY}`))
  check('🔴 추가 댓글 — [지금] 지시 한 줄', fu.system.split('\n').includes(NOW_CUE_LINE))
  const none = promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }))
  check('now 를 안 넘기면 [지금] 줄도 지시도 없다(지어내지 않는다)', !none.user.includes('[지금]') && !none.system.includes(NOW_CUE_LINE))
  // 🔴 운영 회차 — 첫 댓글 · 추가 댓글이 지나는 한 생성기(`makeGenerate`)가 회차의 now 를 넘긴다
  const loop = readFileSync(LOOP_SRC, 'utf-8')
  const calls = [...loop.matchAll(/buildPromptFromInput\(([\s\S]*?)\)\n/g)].map((m) => m[1] ?? '')
  check('🔴 운영 회차(`persona-comment-loop.mts`)의 생성기가 회차 now 를 넘긴다(nowMs: now.getTime())',
    calls.length === 1 && calls[0]!.includes('nowMs: now.getTime()'), `호출 ${calls.length}곳`)
  check('운영 회차 생성기는 runPass 의 now 를 쓴다(호출마다 시계를 새로 읽지 않는다)',
    /async function runPass\(prisma: PrismaClient, now: Date/.test(loop) && !/nowMs: Date\.now\(\)/.test(loop))
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 앞 댓글 0개 · 물음 없는 글 — [지금] 줄만 다르고 나머지는 origin/main 과 바이트 같다')
// ─────────────────────────────────────────────────────────
{
  const line = C.kstNowLine(FRI_2PM)
  const firstInput = inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] })
  const first = promptOf(firstInput, FRI_2PM)
  const stripped = { system: without(first.system, [NOW_CUE_LINE]), user: without(first.user, [line]) }
  check('🔴 첫 댓글 · 앞 댓글 0 · 물음 없음 — [지금] 두 줄을 빼면 기준값(댓글 ③ 고정) 해시', shaOf(stripped) === BASE.firstPrompt, shaOf(stripped))
  check('[지금] 두 줄 말고 다른 줄은 늘지 않았다(앞 댓글 · 물음 지시 0)',
    first.system.split('\n').length - stripped.system.split('\n').length === 1 && first.user.split('\n').length - stripped.user.split('\n').length === 1
      && !first.system.includes(PRIOR_COMMENTS_CUE_LINE) && !first.system.includes(ANSWER_QUESTION_CUE_LINE))
  check('now 없이 만들면 기준값(댓글 ③ 고정)과 바이트 그대로', shaOf(promptOf(firstInput)) === BASE.firstPrompt)
  // 추가 댓글 — 앞 댓글이 짧아(≤60자 · 2개) 발췌가 옛 판과 같다. [지금] 두 줄 · 앞 댓글 지시 한 줄만 다르다
  const fu = promptOf(inputOf(followupPost({ postId: 'c2-fu', seat: postSeat(3) })), FRI_2PM)
  const fuStripped = { system: without(fu.system, [NOW_CUE_LINE, PRIOR_COMMENTS_CUE_LINE]), user: without(fu.user, [line, C.kstPostedLine(FRI_2PM - 2 * 3_600_000, FRI_2PM)!]) }
  check('추가 댓글 · 물음 없음 · 짧은 앞 댓글 — [지금] · [글] 줄 · 앞 댓글 지시를 빼면 기준값(댓글 ③ 고정) 해시', shaOf(fuStripped) === BASE.followupPrompt, shaOf(fuStripped))
  check('🔴 앞 댓글이 있으면 앞 댓글 지시 한 줄', fu.system.split('\n').includes(PRIOR_COMMENTS_CUE_LINE) && !first.system.includes(PRIOR_COMMENTS_CUE_LINE))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 앞 댓글 — 전부 · 각 120자 · 글쓴이 답글은 전문(첫 댓글 · 추가 댓글 같은 함수 · 12-10)')
// ─────────────────────────────────────────────────────────
{
  const eight = Array.from({ length: 8 }, (_, i) => `${i + 1}번째 댓글 ${'가나다라마바사아자차'.repeat(15)}`)
  const other = (t: string) => ({ text: t, byAuthor: false })
  const got = C.priorCommentDigestsOf(eight.map(other))
  check('🔴 8개 → 8개 전부(개수로 자르지 않는다 · 시각순 그대로)', got.length === 8 && got[0]!.startsWith('1번째') && got[7]!.startsWith('8번째'), got.map((g) => g.slice(0, 4)).join(','))
  check('🔴 각 120자(긴 댓글은 120자에서 자른다)', got.every((g) => g.length === 120), got.map((g) => g.length).join(','))
  check('짧은 댓글은 전문 그대로', C.priorCommentDigestsOf([other('짧은 댓글')])[0] === '짧은 댓글')
  const mixed = C.priorCommentDigestsOf([other(eight[0]!), { text: eight[1]!, byAuthor: true }, other(eight[2]!)])
  check('🔴 글쓴이 답글은 자르지 않는다(전문) · 다른 댓글은 120자', mixed[1] === eight[1] && mixed[1]!.length > 120
    && mixed[0]!.length === 120 && mixed[2]!.length === 120, mixed.map((d) => d.length).join(','))
  check('발췌 길이는 부르는 쪽이 넘길 수 있다(운영 조합 60자) — 글쓴이 답글은 그때도 전문',
    C.priorCommentDigestsOf([other(eight[0]!), { text: eight[1]!, byAuthor: true }], 60).map((d) => d.length).join(',') === `60,${eight[1]!.length}`)
  check('상수 — 120자 · 개수 상한 없음 · 답글 대상(FOLLOWUP_REPLY_DIGEST_CHARS)과 같은 길이',
    C.PRIOR_COMMENT_DIGEST_CHARS === 120 && !('PRIOR_COMMENT_DIGEST_MAX' in C) && R.FOLLOWUP_REPLY_DIGEST_CHARS === C.PRIOR_COMMENT_DIGEST_CHARS)
  const fu = followupPost({ postId: 'c2-fu', seat: postSeat(3), comments: eight.map((t, i) => [`e${i}`, t] as [string, string]), authorAt: [4] })
  check('🔴 추가 댓글 입력 — 8개 전부 · 글쓴이 답글(5번째)만 전문 · 나머지 120자',
    fu.existingCommentDigests.length === 8 && fu.existingCommentDigests[0]!.startsWith('1번째')
    && fu.existingCommentDigests.every((d, i) => (i === 4 ? d === eight[4] : d.length === 120)),
    fu.existingCommentDigests.map((d) => `${d.slice(0, 4)}:${d.length}`).join(','))
  // 첫 댓글 materializer 는 같은 함수를 부른다(겉 확인 — 행동은 `operator-compose-check` 의 발췌 절이 실제 materializer 로 본다)
  const targets = readFileSync(TARGETS_SRC, 'utf-8')
  check('첫 댓글 materializer 가 같은 함수(전부 · 120자 · 글쓴이 전문)를 부른다',
    targets.includes('args.commentDigestChars ?? PRIOR_COMMENT_DIGEST_CHARS')
    && targets.includes('existingCommentDigests: priorCommentDigestsOf(pr.comments.map((c) => ({')
    && targets.includes('text: c.content, byAuthor: c.personaCode !== null && c.personaCode === pr.authorPersonaCode,')
    && targets.includes('})), commentDigestChars),')
    && !targets.includes('pr.comments.slice('))
  const source = readFileSync(join(here, 'lib/persona-comment-source-db.ts'), 'utf-8')
  const runSrc = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  check('🔴 순서는 시각순 — 첫 댓글 원천 · 추가 댓글 회차 댓글 읽기가 createdAt 오름차순',
    source.includes("orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]") && runSrc.includes("orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]"))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 물음 — 표본 10 · 답 줄은 계획의 첫 "글에 답" 자리에만')
// ─────────────────────────────────────────────────────────
{
  const samples: [string, string, boolean][] = [
    ['신생아 방온도 보통 어떻게 맞추나요?', '아기 낳고 처음 맞는 겨울이라 감이 안 와요', true],
    ['갱년기 영양제 다들 뭐 드시는지요', '요즘 열이 자주 올라서요', true],
    ['남편이랑 주말 여행 어디로 갈까요', '1박 정도 생각하고 있어요ㅎㅎ', true],
    ['새벽에 자꾸 깨요', '세 시만 되면 눈이 떠지는데 다들 그러신가요ㅠㅠ', true],
    ['머리 염색 지금 해도 될까요ㅠㅠ', '흰머리가 너무 올라왔어요', true],
    ['김장 이야기', '올해 김장 다들 언제 하세요? 저는 다음 주에 하려고요.', true],
    ['불금불금인데', '오늘 저녁은 치킨 시켰어요ㅋㅋ', false],
    ['오늘 날씨 너무 좋네요', '점심 먹고 공원 한 바퀴 돌았어요.', false],
    ['딸이 취업했어요', '기분 좋은 하루예요ㅎㅎ 다들 좋은 일만 있으시길!', false],
    ['요즘 왜 이렇게 피곤한지 모르겠네요', '잠을 자도 개운하지가 않아요.', false],
  ]
  for (const [title, body, want] of samples) {
    check(`「${title}」 → ${want ? '물음' : '물음 아님'}`, C.asksQuestion(title, body) === want)
  }
  // 첫 "글에 답" 둘 · 글쓴이 · 답글이 다 있는 계획을 고른다
  const id = Array.from({ length: 400 }, (_, i) => `c2-q-${i}`).find((x) => {
    const kinds = P.threadPlanOf(x, C2_SOURCE, C2_AT).slots.map((s) => s.kind)
    return kinds.filter((k) => k === 'post').length >= 2 && kinds.includes('author') && kinds.includes('reply')
  })
  check('fixture — 글에 답 둘 · 글쓴이 · 답글 자리가 다 있는 계획을 찾았다', id !== undefined)
  if (id !== undefined) {
    const plan = P.threadPlanOf(id, C2_SOURCE, C2_AT)
    const firstPost = P.firstPostOrdinalOf(plan)
    const Q = { title: '신생아 방온도 보통 어떻게 맞추나요?', body: '아기 낳고 처음 맞는 겨울이라 감이 안 와요' }
    const has = (post: CommentInput['post']): boolean => promptOf(inputOf(post)).system.split('\n').includes(ANSWER_QUESTION_CUE_LINE)
    const seatOf = (s: (typeof plan.slots)[number]): Parameters<typeof R.followupInputPostOf>[0]['seat'] =>
      s.kind === 'post' ? postSeat(s.ordinal)
        : { ordinal: s.ordinal, target: { kind: 'reply', commentId: 'k1', hook: 'other', threadRootId: 'k1' },
          speaker: s.kind === 'author' ? { kind: 'author', personaId: 'pAuthor' } : { kind: 'other' } }
    const rows = plan.slots.map((s) => ({ s, on: has(followupPost({ postId: id, ...Q, seat: seatOf(s) })) }))
    check(`🔴 첫 "글에 답" 자리(${firstPost}번)에만 답 줄`, rows.filter((r) => r.on).map((r) => r.s.ordinal).join(',') === String(firstPost),
      rows.map((r) => `${r.s.ordinal}${r.s.kind}:${r.on ? 'O' : '-'}`).join(' '))
    check('🔴 둘째 "글에 답" 자리에는 0', rows.filter((r) => r.s.kind === 'post' && r.s.ordinal !== firstPost).every((r) => !r.on))
    check('🔴 글쓴이 · 답글 자리에는 0', rows.filter((r) => r.s.kind !== 'post').every((r) => !r.on))
    const sub = plan.slots.find((s) => s.kind === 'reply')!
    check('답글 자리를 "글에 답"이 대신 서도 0(계획의 자리가 아니다)', !has(followupPost({ postId: id, ...Q, seat: postSeat(sub.ordinal) })))
    check('물음 없는 글의 첫 "글에 답" 자리에는 0', !has(followupPost({ postId: id, seat: postSeat(firstPost!) })))
    // 🔴 댓글 ③(2026-12-06) — 첫 댓글(1번 자리)도 글이 물으면 답 줄이 붙는다. 묻지 않는 글에는 0
    check('🔴 첫 댓글 레인(1번 자리)은 물으면 답 줄(댓글 ③)', has({ id, title: Q.title, bodyDigest: Q.body, boardLabel: 'FREE', existingCommentDigests: [] }))
    check('첫 댓글 레인 — 묻지 않는 글에는 0', !has({ id, title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }))
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 첫 댓글 planner — 반박 0(글 1,000개 모의)')
// ─────────────────────────────────────────────────────────
{
  const NOW = Date.parse('2026-12-04T14:00:00+09:00')
  const posts: PlannerPost[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `c2-p${i}`, status: 'PUBLISHED', authorPersonaCode: null, memberComments: 0, personaComments: 0,
    personaCodesOnPost: [], openQueuePersonaCodes: [], authorBlockedPersonaCodes: [], publishedAtMs: NOW - 3_600_000 - i * 1000, onHold: false, operatorWritten: false, memberCrisis: null,
    title: '지어낸 글 제목', body: '지어낸 글 본문이에요',
  }))
  const personas: PlannerPersona[] = Array.from({ length: 12 }, (_, i) => ({
    code: `P${String(i + 1).padStart(2, '0')}`, status: 'active', realMember: { accountCount: 0, providerId: null }, seedComplete: true,
    forbiddenReactionRoles: [], recentFailures: 0, presence: presenceParamsOf(null, 'fixture'), recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    life: { noGoTopics: [], noGoExpressions: [] },
  }))
  // 첫 댓글 materializer 와 같은 역할 목록을 넘긴다(`persona-comment-targets` 의 reactionRoles)
  const plan = planCommentDistribution({ posts, personas, reactionRoles: RO.COMMENT_REACTION_ROLES, limit: 1000, nowMs: NOW, recentRoleCounts: {} })
  const roles = plan.items.map((x) => x.reactionRole)
  check(`글 1,000개 계획 ${roles.length}건이 섰다`, roles.length >= 900, String(roles.length))
  check('🔴 첫 댓글 planner 결과에 반박 0', !roles.includes('rebuttal'), `반박 ${roles.filter((r) => r === 'rebuttal').length}`)
  check('🔴 첫 댓글 역할 목록에 반박이 없다(창업자 결정 — 첫 댓글 제외)', !RO.COMMENT_REACTION_ROLES.includes('rebuttal'))
  const targets = readFileSync(join(here, 'lib/persona-comment-targets.ts'), 'utf-8')
  check('첫 댓글 materializer 는 그 목록을 넘긴다', targets.includes('reactionRoles: COMMENT_REACTION_ROLES,'))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑦ 추가 댓글 모양 — 반박은 실제 몫(7/879)만큼 · 글에 답 · 답글 자리만')
// ─────────────────────────────────────────────────────────
{
  const slots = Array.from({ length: 2000 }, (_, i) => P.threadPlanOf(`c2-share-${i}`, C2_SOURCE, C2_AT)).flatMap((p) => p.slots)
  const n = (kind: string | null): number => slots.filter((s) => (kind === null || s.kind === kind) && s.shape === 'rebuttal').length
  const share = n(null) / slots.length
  check(`🔴 반박 비율 0.3~1.5%(자리 ${slots.length}개 중 ${n(null)} = ${(share * 100).toFixed(2)}%)`, share >= 0.003 && share <= 0.015)
  check('🔴 글쓴이 자리에 반박 0(글쓴이가 자기 글에 반박하지 않는다)', n('author') === 0)
  check('글에 답 · 답글 자리 둘 다 반박이 나온다', n('post') > 0 && n('reply') > 0, `post ${n('post')} · reply ${n('reply')}`)
  check('몫 — 정본 자산 실측 7/879', RO.REAL_REACTION_SHARE.rebuttal === 7 / 879)
  // 추가 댓글 자리가 반박 모양을 받는다(대체 순서에는 없다)
  const reb = Array.from({ length: 2000 }, (_, i) => `c2-share-${i}`).flatMap((postId) =>
    P.threadPlanOf(postId, C2_SOURCE, C2_AT).slots.filter((s) => s.kind === 'post' && s.shape === 'rebuttal').map((s) => ({ postId, s })))[0]
  const facts = (postId: string) => ({
    postId, publishedAtMs: C2_AT, postStatus: 'PUBLISHED', authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', externalSendAllowed: true,
    comments: [], hasOpenQueue: false, sourceComments: C2_SOURCE, memberBlocks: new Map(),
  })
  check('fixture — 반박 모양의 "글에 답" 자리를 찾았다', reb !== undefined)
  if (reb !== undefined) {
    const seats = F.followupSeatsOf(facts(reb.postId), reb.s.ordinal).seats
    check('🔴 추가 댓글 자리 — 반박이 첫 역할(계획의 모양이 먼저)', seats[0]?.roles[0] === 'rebuttal', JSON.stringify(seats[0]?.roles))
    check('반박 다음 대체 순서는 한마디 · 되묻기 · 공감 · 경험(반박 한 번뿐)', JSON.stringify(seats[0]?.roles) === JSON.stringify(['rebuttal', 'other', 'question', 'empathy', 'experience']))
    check('🔴 발행 도장이 반박 모양을 받는다', F.verifyStamp({ v: F.FOLLOWUP_STAMP_VERSION, postId: reb.postId, ordinal: reb.s.ordinal, parentCommentId: null, hook: 'rebuttal' },
      { postId: reb.postId, dedupKey: F.followupKeyOf(reb.postId, reb.s.ordinal) }).ok)
    check('정본 밖 모양(information)은 도장이 막는다', !F.verifyStamp({ v: F.FOLLOWUP_STAMP_VERSION, postId: reb.postId, ordinal: reb.s.ordinal, parentCommentId: null, hook: 'information' },
      { postId: reb.postId, dedupKey: F.followupKeyOf(reb.postId, reb.s.ordinal) }).ok)
  }
  const other = Array.from({ length: 200 }, (_, i) => `c2-share-${i}`).flatMap((postId) =>
    P.threadPlanOf(postId, C2_SOURCE, C2_AT).slots.filter((s) => s.kind === 'post' && s.shape === 'other').map((s) => ({ postId, s })))[0]!
  check('🔴 대체 순서에 반박은 없다(계획이 뽑은 자리에서만)', !F.followupSeatsOf(facts(other.postId), other.s.ordinal).seats.some((x) => x.roles.includes('rebuttal')))
  // 반박을 맡지 않는 Persona — 입력이 서지 않아 다음 역할로 간다
  const forbids = buildCommentInput({ persona: { ...PERSONA, forbiddenReactionRoles: ['rebuttal'] }, post: followupPost({ postId: 'c2-fu', seat: postSeat(3) }), reactionRole: 'rebuttal', voice: VOICE, memory: { has: false, note: '' } })
  check('반박을 맡지 않는 Persona 는 반박 입력이 서지 않는다(다음 역할로)', !forbids.ok)
  const asked = promptOf(inputOf(followupPost({ postId: 'c2-fu', seat: postSeat(3) }), 'rebuttal'))
  check('반박 안내문은 있는 문장 그대로(조심스러운 다른 생각 · 가르치지 않고)', asked.system.includes('조심스러운 다른 생각. 상대를 가르치지 않고 "저는 이랬어요" 로 둔다.'))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑧ 계획의 크기 · 시각 · 자리 종류 순서 — 기준 해시와 같다(리듬 3판 · 열린 글 소급 0)')
// ─────────────────────────────────────────────────────────
{
  const shape = sha(JSON.stringify(Array.from({ length: 500 }, (_, i) => {
    const p = P.threadPlanOf(`c2-plan-${i}`, i % 25, C2_AT)
    return [p.size, p.slots.map((s) => [s.kind, s.atMs - C2_AT])]
  })))
  check('🔴 글 500개 × 원천 0~24 — 크기 · 자리 종류 · 자리 시각이 기준 해시(리듬 3판)', shape === BASE.planBySource, shape)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑨ fixture 는 실제 댓글 꼴 안 · 호출 모양(입력 토큰)')
// ─────────────────────────────────────────────────────────
{
  const lens = SHORT_COMMENTS.map(([, t]) => [...t].length)
  const median = [...lens].sort((a, b) => a - b)[Math.floor(lens.length / 2)]!
  check('fixture 앞 댓글 — 중앙 ≤ 60자 · 최대 ≤ 500자(실제 공개 댓글 1,114개 중앙 33 · 최대 184 · 11-25~27)', median <= 60 && Math.max(...lens) <= 500, `중앙 ${median} · 최대 ${Math.max(...lens)}`)
  /**
   * 🔴 **입력 토큰 환산 — 실측 계수.** 11-29 발행 없는 재생성(`persona-comment-replay` · 추가 댓글 350회 · Gemini usage)에서
   *    usage 를 글 칸 글자 · system 글자로 회귀한 값: 글 칸 0.671 토큰/자 · system 0.481 토큰/자(잔차 최대 252).
   *    늘어난 것은 [지금] 줄(글 칸) · 지시 셋(system)뿐이다. 🔴 P5 [글] 줄(+≈24 토큰)은 🟣 12-12 B7 로 이 추정에 넣지 않는다 —
   *    12-10 앞 댓글 확대분과 함께 표본 usage 로 한 번에 반영한다(아래 `postedChars` 를 빼고 재며 그 크기를 줄에 적는다). 앞 댓글 발췌는 같은 날 실제 댓글로 재면 평균 −11자(최근 6개로 줄어드는 몫이 더 크다).
   */
  // 글에 답 자리가 있는 글 id — 계획 크기는 글 id 로 뽑으므로 그 자리가 서는 id 를 고른다
  const askId = Array.from({ length: 500 }, (_, i) => (i === 0 ? 'c2-fu' : `c2-fu-${i}`)).find((id) => firstPostOf(id) !== null)!
  const q = followupPost({ postId: askId, title: '신생아 방온도 보통 어떻게 맞추나요?', seat: postSeat(firstPostOf(askId)!) })
  const input = inputOf(q)
  const before = promptOf(input)
  const after = promptOf(input, FRI_2PM)
  const postedChars = C.kstPostedLine(FRI_2PM - 2 * 3_600_000, FRI_2PM)!.length + 1
  const userDelta = after.user.length - before.user.length - postedChars
  const sysDelta = after.system.length - (without(before.system, [ANSWER_QUESTION_CUE_LINE, PRIOR_COMMENTS_CUE_LINE]).length)
  const tokens = Math.ceil(userDelta * 0.671 + sysDelta * 0.481)
  check(`fixture 이 셋 다 붙는 자리다(물음 답 · 앞 댓글 · 지금) · [글] 줄(${postedChars}자 · B7 로 추정 밖)도 실렸다`, after.system.includes(ANSWER_QUESTION_CUE_LINE) && after.system.includes(PRIOR_COMMENTS_CUE_LINE) && after.system.includes(NOW_CUE_LINE)
    && after.user.includes('[글] 이 글은 2시간 전'))
  check(`🔴 호출 모양 입력 토큰 ≥ 1,400 + 늘어난 만큼(글 칸 +${userDelta}자 · system +${sysDelta}자 ≈ +${tokens} 토큰)`,
    CO.COMMENT_CALL_SHAPE.inputTokens >= 1400 + tokens, `지금 ${CO.COMMENT_CALL_SHAPE.inputTokens}`)
  check('출력 모양은 그대로(220)', CO.COMMENT_CALL_SHAPE.outputTokens === 220)
}

// ─────────────────────────────────────────────────────────
console.log('\n⑩ P5 — 글이 언제 올라왔나(사실 한 줄) · [지금] 바로 아래 · 둘 다 있을 때만')
// ─────────────────────────────────────────────────────────
{
  const kst = (hm: string, date = '2026-12-04'): number => Date.parse(`${date}T${hm}:00+09:00`)
  const H = 3_600_000
  const cases: [string, number, number, string | null][] = [
    ['설계 예시 — 3시간 전(오전 11시)', kst('11:05'), FRI_2PM, '[글] 이 글은 3시간 전(금요일 오전 11시쯤)에 올라왔습니다'],
    ['0분 → 1분 전(최소 1분)', FRI_2PM, FRI_2PM, '[글] 이 글은 1분 전(금요일 오후 2시쯤)에 올라왔습니다'],
    ['59분 → 59분 전', FRI_2PM - 59 * 60_000, FRI_2PM, '[글] 이 글은 59분 전(금요일 오후 1시쯤)에 올라왔습니다'],
    ['60분 → 1시간 전(경계)', FRI_2PM - H, FRI_2PM, '[글] 이 글은 1시간 전(금요일 오후 1시쯤)에 올라왔습니다'],
    ['7시간 59분 → 7시간 전(내림)', FRI_2PM - 8 * H + 60_000, FRI_2PM, '[글] 이 글은 7시간 전(금요일 아침 6시쯤)에 올라왔습니다'],
    ['23시간 59분 → 23시간 전', FRI_2PM - 24 * H + 60_000, FRI_2PM, '[글] 이 글은 23시간 전(목요일 오후 2시쯤)에 올라왔습니다'],
    ['🔴 24시간 → 1일 전(경계 · 괄호 없음 — 🟣 B6)', FRI_2PM - 24 * H, FRI_2PM, '[글] 이 글은 1일 전에 올라왔습니다'],
    ['3일 반 → 3일 전', FRI_2PM - 84 * H, FRI_2PM, '[글] 이 글은 3일 전에 올라왔습니다'],
    ['🔴 자정 넘김 — 금 밤 11:30 글 · 토 새벽 2:10', kst('23:30'), kst('02:10', '2026-12-05'), '[글] 이 글은 2시간 전(금요일 밤 11시쯤)에 올라왔습니다'],
    ['🔴 한국 시각 — UTC 16:20 글 = 토요일 새벽 1시', Date.parse('2026-12-04T16:20:00Z'), Date.parse('2026-12-04T19:30:00Z'), '[글] 이 글은 3시간 전(토요일 새벽 1시쯤)에 올라왔습니다'],
    ['🔴 미래 공개 시각(시계 어긋남) → 싣지 않는다', FRI_2PM + 60_000, FRI_2PM, null],
    ['숫자가 아니면 싣지 않는다', Number.NaN, FRI_2PM, null],
  ]
  for (const [name, pub, now, want] of cases) {
    const got = C.kstPostedLine(pub, now)
    check(`${name} → ${want ?? 'null'}`, got === want, `지금 ${got}`)
  }
  check('같은 입력이면 같은 값(순수 · 시계를 읽지 않는다)', C.kstPostedLine(kst('11:05'), FRI_2PM) === C.kstPostedLine(kst('11:05'), FRI_2PM))

  const now = C.kstNowLine(FRI_2PM)
  const pub = kst('11:05')
  const posted = C.kstPostedLine(pub, FRI_2PM)!
  const firstWith = inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [], publishedAtMs: pub })
  const firstPrompt = promptOf(firstWith, FRI_2PM)
  check('🔴 첫 댓글 — [지금] 바로 아래 [글] 줄 · 그 아래 본문', firstPrompt.user.includes(`본문:\n${now}\n${posted}\n${BODY}`), firstPrompt.user.slice(0, 160))
  check('🔴 첫 댓글 — [글] 줄 하나 말고는 공개 시각 없는 판과 바이트 같다(지시 0)',
    without(firstPrompt.user, [posted]) === promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }), FRI_2PM).user
      && firstPrompt.system === promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }), FRI_2PM).system)
  check('🔴 공개 시각만 있고 now 가 없으면 기준값(댓글 ③ 고정)과 바이트 그대로', shaOf(promptOf(firstWith)) === BASE.firstPrompt, shaOf(promptOf(firstWith)))
  const future = promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [], publishedAtMs: FRI_2PM + 60_000 }), FRI_2PM)
  check('🔴 미래 공개 시각이면 [글] 줄이 없다(now 만 있는 판과 같다)', !future.user.includes('[글]')
    && future.user === promptOf(inputOf({ id: 'c2-first', title: TITLE, bodyDigest: BODY, boardLabel: 'FREE', existingCommentDigests: [] }), FRI_2PM).user)
  const fu = promptOf(inputOf(followupPost({ postId: 'c2-fu', seat: postSeat(3), publishedAtMs: pub })), FRI_2PM)
  check('🔴 추가 댓글 — [지금] 바로 아래 [글] 줄', fu.user.includes(`본문:\n${now}\n${posted}\n${BODY}`))
  check('🔴 추가 댓글 — [글] 줄은 user 에만 · system 바이트는 공개 시각이 달라도 같다(🟣 B5)',
    fu.system === promptOf(inputOf(followupPost({ postId: 'c2-fu', seat: postSeat(3), publishedAtMs: pub - 5 * H })), FRI_2PM).system)
  check('[글] 줄 말고 user 줄 수는 [지금] 만 있는 판보다 정확히 1 많다',
    fu.user.split('\n').length === without(fu.user, [posted]).split('\n').length + 1)
  const fuStripped = { system: without(fu.system, [NOW_CUE_LINE, PRIOR_COMMENTS_CUE_LINE]), user: without(fu.user, [now, posted]) }
  check('🔴 추가 댓글 — [지금] · [글] · 앞 댓글 지시를 빼면 기준값(댓글 ③ 고정) 해시', shaOf(fuStripped) === BASE.followupPrompt, shaOf(fuStripped))
  // 🔴 운영 두 경로가 공개 시각을 넘긴다 — 넘기지 않으면 [글] 줄이 운영에서 한 번도 안 실린다(죽은 사실)
  const targets = readFileSync(TARGETS_SRC, 'utf-8')
  check('🔴 첫 댓글 materializer 가 원천의 공개 시각을 넘긴다', targets.includes('...(pr.publishAtMs === null ? {} : { publishedAtMs: pr.publishAtMs }),'))
  const run = readFileSync(MOD.run, 'utf-8')
  check('🔴 추가 댓글 회차가 글의 공개 시각을 넘긴다', run.includes('boardType: src.boardType, publishedAtMs: facts.publishedAtMs }'))
  check('🔴 추가 댓글 입력 함수가 공개 시각을 옮긴다', run.includes('    ...(post.publishedAtMs === null ? {} : { publishedAtMs: post.publishedAtMs }),\n'))
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — DB 0 · provider 0 · env 0`)
if (fail > 0) process.exit(1)
