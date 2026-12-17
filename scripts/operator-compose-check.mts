#!/usr/bin/env tsx
/**
 * 운영자 직접 작성 fixture — 🔴 **DB · 세션 · 네트워크 · provider 0**
 *
 * 🔴 **이 파일이 답하는 질문은 하나다.**
 *    *창업자가 직접 쓰는 것이 자동 운영을 건드리는가.*
 *    §⑥ 이 그 답을 **수동 활동 전후의 값을 비교해서** 낸다 — 선언이 아니라 계산이다.
 *
 * 실행: npx tsx scripts/operator-compose-check.mts
 * 종료 코드: 실패가 있으면 1
 */
import {
  assertOperatorCommentData,
  assertOperatorPostData,
  assertOperatorReplyData,
  buildOperatorCommentData,
  buildOperatorReplyData,
  judgeOperatorReplyPost,
  OPERATOR_REPLY_BLOCK_LABEL,
  type OperatorReplyPostFacts,
  buildOperatorPostData,
  isOperatorBoard,
  judgeOperatorOwnership,
  judgeOperatorTitle,
  judgeOperatorWriter,
  OPERATOR_BOARDS,
  OPERATOR_POST_BOARDS,
  OPERATOR_COMMENT_CONTEXT_POLICY,
  type OperatorWriterFacts,
} from '../src/lib/operator-writer'
import { judgePostAuthor, type PostAuthorFacts } from '../src/lib/persona-comment-release'
import {
  countManagedPosts,
  judgeBootstrapBudget,
  type ManagedPostFacts,
} from '../src/lib/persona-comment-bootstrap-budget'
import { classifyComment, windowFromRows, judgeRatio } from '../src/lib/persona-comment-governor'
import { planCommentDistribution, type PlannerPersona, type PlannerPost } from '../src/lib/persona-comment-planner'
import { COMMENT_REACTION_ROLES } from '../src/lib/persona-reaction-roles'
import { isRealMember } from '../src/lib/admin-format'
import { COMMUNITY_BOARD_TYPES, WRITABLE_BOARD_TYPES, isCommunityBoardType } from '../src/lib/board-registry'
import { displayName } from '../src/lib/display-name'
import { targetCommentCounts } from '../src/lib/persona-target-tx'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  materializeTargets, sourceTextsOf,
  type SourcePersona, type SourcePost, type TargetSource,
} from './lib/persona-comment-targets'

let failed = 0
let passed = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (passed += 1) : (failed += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}
const throws = (label: string, fn: () => unknown): void => {
  let threw = false
  try { fn() } catch { threw = true }
  expect(label, threw, true)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ① 작성자 자격 — 모르면 막는다')
// ─────────────────────────────────────────────────────────
{
  const good = (): OperatorWriterFacts => ({
    status: 'active', accountCount: 0, providerId: null, hasPersona: false,
  })
  expect('기준 입력은 통과한다', judgeOperatorWriter(good(), 'operator').ok, true)
  expect('없는 작성자', judgeOperatorWriter(null, 'operator'), { ok: false, code: 'NOT_FOUND', reason: '그 작성자를 찾을 수 없습니다.' })

  const code = (f: Partial<OperatorWriterFacts>, voice: 'operator' | 'persona' = 'operator'): string => {
    const v = judgeOperatorWriter({ ...good(), ...f }, voice)
    return v.ok ? 'OK' : v.code
  }
  expect('retired 는 못 쓴다', code({ status: 'retired' }), 'NOT_ACTIVE')
  expect('상태를 모르면 막는다', code({ status: null }), 'NOT_ACTIVE')
  expect('🔴 로그인 수단이 붙은 계정(실회원)은 막는다', code({ accountCount: 1 }), 'REAL_MEMBER')
  expect('🔴 providerId 가 있으면 막는다', code({ providerId: 'kakao:1' }), 'REAL_MEMBER')
  expect('🔴 Account 수를 못 세면 막는다', code({ accountCount: null }), 'UNKNOWN_ACCOUNT')
  expect('🔴 select 누락(undefined)도 막는다', code({ accountCount: undefined }), 'UNKNOWN_ACCOUNT')
  expect('🔴 NaN 은 조용히 통과하지 않는다', code({ accountCount: Number.NaN }), 'UNKNOWN_ACCOUNT')
  expect('🔴 (운영자 이름 모드) 자동 Persona 가 붙어 있으면 막는다', code({ hasPersona: true }), 'ALSO_PERSONA')
  expect('🔴 Persona 연결 여부를 모르면 막는다', code({ hasPersona: null }), 'UNKNOWN_ACCOUNT')
  // Persona 목소리 모드 — Persona 연결 조건만 반대이고 나머지 판정은 같은 정본이다
  expect('(Persona 목소리) Persona 계정은 통과한다', code({ hasPersona: true }, 'persona'), 'OK')
  expect('🔴 (Persona 목소리) Persona 가 아닌 계정은 막는다', code({ hasPersona: false }, 'persona'), 'NOT_PERSONA')
  expect('🔴 (Persona 목소리) 연결 여부를 모르면 막는다', [code({ hasPersona: null }, 'persona'), code({ hasPersona: undefined }, 'persona')], ['UNKNOWN_ACCOUNT', 'UNKNOWN_ACCOUNT'])
  expect('🔴 (Persona 목소리) 실회원 계정이 붙으면 막는다', code({ hasPersona: true, accountCount: 1 }, 'persona'), 'REAL_MEMBER')
  expect('🔴 (Persona 목소리) retired 작성자 행은 막는다', code({ hasPersona: true, status: 'retired' }, 'persona'), 'NOT_ACTIVE')
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ② 저장 직전 값 — 레인이 섞이지 않는다')
// ─────────────────────────────────────────────────────────
{
  const data = buildOperatorPostData({
    boardType: 'FREE', title: '요즘 잠이 안 와요', content: '새벽에 자꾸 깹니다',
    authorId: 'u1', operatorWriterId: 'ow1',
  })
  expect('🔴 personaId 가 아예 없다', 'personaId' in data, false)
  expect('source 는 USER 다 — 사람이 직접 썼다', data.source, 'USER')
  expect('3축은 평범한 커뮤니티 글과 같다',
    [data.isMicroSeed, data.permanentNoindex, data.indexPromotionBlocked], [false, false, false])
  expect('assert 통과', (() => { assertOperatorPostData(data); return true })(), true)

  throws('🔴 personaId 를 끼워 넣으면 저장 직전에 막힌다',
    () => assertOperatorPostData({ ...data, personaId: 'P01' }))
  throws('🔴 출처를 붙이면 막힌다',
    () => assertOperatorPostData({ ...data, sourceUrl: 'https://example.com' }))
  throws('🔴 3축을 덮어쓰면 막힌다',
    () => assertOperatorPostData({ ...data, isMicroSeed: true }))
  throws('🔴 게시판이 아닌 곳은 막힌다',
    () => assertOperatorPostData({ ...data, boardType: 'MAGAZINE' }))
  throws('🔴 작성자가 비면 막힌다',
    () => assertOperatorPostData({ ...data, operatorWriterId: '  ' }))

  const c = buildOperatorCommentData({
    postId: 'p1', content: '저도 그래요', authorId: 'u1', operatorWriterId: 'ow1',
  })
  expect('commentOrigin 은 OPERATOR 다', c.commentOrigin, 'OPERATOR')
  expect('🔴 personaId 가 아예 없다', 'personaId' in c, false)
  expect('🔴 parentId 가 아예 없다 — 답글은 범위 밖이다', 'parentId' in c, false)
  expect('assert 통과', (() => { assertOperatorCommentData(c); return true })(), true)
  throws('🔴 MEMBER 로 적재하려 하면 막힌다',
    () => assertOperatorCommentData({ ...c, commentOrigin: 'MEMBER' }))
  throws('🔴 personaId 를 붙이면 막힌다',
    () => assertOperatorCommentData({ ...c, personaId: 'P01' }))
  throws('🔴 답글을 만들려 하면 막힌다',
    () => assertOperatorCommentData({ ...c, parentId: 'c0' }))
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ③ 게시판 — 매거진·베스트는 게시판이 아니다')
// ─────────────────────────────────────────────────────────
{
  expect('댓글 대상 = 커뮤니티 글이 사는 게시판(표에서 파생 · 새 다섯 + 옛 둘)', [...OPERATOR_BOARDS], [...COMMUNITY_BOARD_TYPES])
  expect('새 글 = 지금 쓰는 게시판(표에서 파생 · 스위치 꺼짐 = 옛 둘)', OPERATOR_POST_BOARDS.map((b) => b.type), [...WRITABLE_BOARD_TYPES])
  expect('🔴 전체글은 아니다', isOperatorBoard('ALL'), false)
  expect('🔴 매거진은 아니다', isOperatorBoard('MAGAZINE'), false)
  expect('🔴 베스트는 아니다', isOperatorBoard('BEST'), false)
  expect('🔴 빈 값도 아니다', isOperatorBoard(''), false)
  // L4 — 「매거진 제외」 판정은 board-registry 의 한 함수. 세 자리(운영 댓글 · 운영 게시판 · Persona 목소리)가 같은 함수를 부른다
  expect('isCommunityBoardType = 커뮤니티 목록 그대로', ['MAGAZINE', 'BEST', 'ALL', '', ...COMMUNITY_BOARD_TYPES].map(isCommunityBoardType),
    [false, false, false, false, ...COMMUNITY_BOARD_TYPES.map(() => true)])
  const read = (f: string): string => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', f), 'utf8')
  const sites = ['src/lib/operator-compose-tx.ts', 'src/lib/operator-writer.ts', 'src/lib/operator-persona-voice.ts']
  expect('🔴 L4 — 세 자리가 isCommunityBoardType 을 부르고 손으로 적은 매거진 비교 · 따로 만든 게시판 집합이 없다',
    sites.map((f) => { const t = read(f); return [/isCommunityBoardType\(/.test(t), /=== 'MAGAZINE'|VOICE_BOARDS|new Set\(COMMUNITY_BOARD_TYPES\)/.test(t)] }),
    sites.map(() => [true, false]))
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ④ 수정·삭제 권한 — 회원 콘텐츠는 건드리지 않는다')
// ─────────────────────────────────────────────────────────
{
  expect('이 도구의 글은 고칠 수 있다',
    judgeOperatorOwnership({ operatorWriterId: 'ow1', personaId: null }),
    { ok: true, operatorWriterId: 'ow1' })
  expect('🔴 회원 글은 막힌다',
    judgeOperatorOwnership({ operatorWriterId: null, personaId: null }).ok, false)
  expect('🔴 자동 Persona 글은 막힌다',
    judgeOperatorOwnership({ operatorWriterId: null, personaId: 'P01' }).ok, false)
  expect('🔴 두 축이 섞인 행도 막힌다',
    judgeOperatorOwnership({ operatorWriterId: 'ow1', personaId: 'P01' }).ok, false)
  expect('🔴 select 누락이면 막힌다',
    judgeOperatorOwnership({ operatorWriterId: undefined }).ok, false)
  expect('🔴 없는 대상은 막힌다', judgeOperatorOwnership(null).ok, false)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑤ 작성자 유형 — operator 는 member 도 persona 도 아니다')
// ─────────────────────────────────────────────────────────
{
  const vis = {
    status: 'PUBLISHED' as const, isMicroSeed: false,
    permanentNoindex: false, indexPromotionBlocked: false,
  }
  const facts = (o: Partial<PostAuthorFacts>): PostAuthorFacts => ({
    authorPersonaCode: null, authorOperatorWriterId: null, source: 'USER',
    authorRealMember: { accountCount: 0, providerId: null },
    authorIsAdmin: false, visibility: vis, ...o,
  })
  expect('운영 직접 글은 operator 다',
    judgePostAuthor(facts({ authorOperatorWriterId: 'ow1' })).kind, 'operator')
  expect('🔴 본문을 외부 모델로 보내지 않는다 — 말투 학습에 섞이지 않는다',
    judgePostAuthor(facts({ authorOperatorWriterId: 'ow1' })).externalSendAllowed, false)
  expect('🔴 두 축이 섞이면 안전한 쪽(operator)으로 읽는다',
    judgePostAuthor(facts({ authorOperatorWriterId: 'ow1', authorPersonaCode: 'P01' })).kind, 'operator')
  expect('🔴 select 누락이면 unknown 이다',
    judgePostAuthor(facts({ authorOperatorWriterId: undefined as unknown as null })).kind, 'unknown')
  expect('회원 글은 그대로 member 다',
    judgePostAuthor(facts({ authorRealMember: { accountCount: 1, providerId: null } })).kind, 'member')
  expect('Persona 글은 그대로 persona 다',
    judgePostAuthor(facts({ authorPersonaCode: 'P01' })).kind, 'persona')
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑥ 🔴 회귀 — 수동 작성 전후 자동 여력과 배정이 그대로다')
// ─────────────────────────────────────────────────────────
{
  /**
   * 🔴 **"영향 없음" 을 선언하지 않는다. 같은 입력으로 두 번 계산해 값을 비교한다.**
   *    before = 자동 레인의 글만 있는 하루
   *    after  = 거기에 **창업자가 직접 쓴 글 3편**이 더해진 하루
   *    두 결과가 완전히 같아야 한다.
   */
  const personaPost = (): ManagedPostFacts => ({
    authorKind: 'persona', externalSourced: false, personaCommentCount: 0,
  })
  const operatorPost = (): ManagedPostFacts => ({
    authorKind: 'operator', externalSourced: false, personaCommentCount: 0,
  })

  const before = countManagedPosts([personaPost(), personaPost()])
  const after = countManagedPosts([
    personaPost(), operatorPost(), personaPost(), operatorPost(), operatorPost(),
  ])

  expect('열린 댓글 자리 수가 같다', after.openSlots, before.openSlots)
  expect('대상 글 수가 같다', after.eligible, before.eligible)
  expect('🔴 빠진 이유가 조용하지 않다', after.excluded['운영자 직접 글'], 3)

  const budgetBefore = judgeBootstrapBudget({
    openSlots: before.openSlots, publishedToday: 0, killSwitchOff: true,
  })
  const budgetAfter = judgeBootstrapBudget({
    openSlots: after.openSlots, publishedToday: 0, killSwitchOff: true,
  })
  expect('오늘 남은 발행 여력이 같다', budgetAfter.remaining, budgetBefore.remaining)
  expect('총 상한도 같다', budgetAfter.cap, budgetBefore.cap)
  expect('🔴 여력이 0 이 아니다 — "둘 다 0" 으로 같아진 것이 아니다', budgetBefore.remaining > 0, true)

  /**
   * 🔴 **후보 배정도 같아야 한다.** 예산이 같아도 planner 가 운영 글을 대상에 넣으면
   *    그날 누가 어디에 붙을지가 달라진다 — 그것도 "자동 운영을 건드린 것" 이다.
   */
  const NOW = Date.parse('2026-09-17T12:00:00+09:00')
  const post = (id: string, o: Partial<PlannerPost> = {}): PlannerPost => ({
    id, status: 'PUBLISHED', authorPersonaCode: 'P09', memberComments: 0, personaComments: 0,
    personaCodesOnPost: [], openQueuePersonaCodes: [], authorBlockedPersonaCodes: [], publishedAtMs: NOW - 3_600_000,
    onHold: false, operatorWritten: false, memberCrisis: null,
    title: '요즘 잠이 잘 안 와요', body: '새벽에 자꾸 깹니다', ...o,
  })
  const persona = (code: string): PlannerPersona => ({
    code, status: 'active', realMember: { accountCount: 0, providerId: null },
    seedComplete: true, forbiddenReactionRoles: [], recentComments: 0, recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    life: { noGoTopics: [], noGoExpressions: [] },
  })
  const personas = [persona('P01'), persona('P02')]
  const planArgs = {
    personas, reactionRoles: COMMENT_REACTION_ROLES, limit: 10, nowMs: NOW,
    recentRoleCounts: {},
  }

  const planBefore = planCommentDistribution({
    ...planArgs, posts: [post('a'), post('b')],
  })
  const planAfter = planCommentDistribution({
    ...planArgs,
    posts: [post('a'), post('op1', { operatorWritten: true }), post('b'), post('op2', { operatorWritten: true })],
  })
  const shape = (p: typeof planBefore): string =>
    JSON.stringify(p.items.map((i) => [i.postId, i.personaCode, i.reactionRole]))

  expect('🔴 배정 결과가 글자 하나까지 같다', shape(planAfter), shape(planBefore))
  expect('🔴 배정이 0건이라 같아진 것이 아니다', planBefore.items.length > 0, true)
  expect('운영 글은 한 건도 배정되지 않았다',
    planAfter.items.some((i) => i.postId.startsWith('op')), false)

  /**
   * 🔴 **30% 비율도 움직이지 않는다.** 운영 댓글이 실사용자 댓글로 세어지면
   *    분모가 부풀어 자동 댓글 상한이 **근거 없이 열린다** — 반대 방향의 오염이다.
   */
  const rows = [
    { commentOrigin: 'MEMBER', personaId: null },
    { commentOrigin: 'PERSONA', personaId: 'P01' },
  ]
  const opRows = [...rows, { commentOrigin: 'OPERATOR', personaId: null }]
  expect('운영 댓글은 어느 분자도 아니다',
    classifyComment({ commentOrigin: 'OPERATOR', personaId: null }), 'other')
  expect('창이 그대로다', windowFromRows(opRows, 7), windowFromRows(rows, 7))
  expect('🔴 자동 댓글 여유가 그대로다',
    judgeRatio(windowFromRows(opRows, 7)).headroom, judgeRatio(windowFromRows(rows, 7)).headroom)
  expect('🔴 OPERATOR 에 personaId 가 붙으면 모순으로 잡힌다',
    classifyComment({ commentOrigin: 'OPERATOR', personaId: 'P01' }), 'contradiction')
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑦ 🔴 대화 맥락은 참고하되, 말투·경험 자산에는 넣지 않는다')
// ─────────────────────────────────────────────────────────
{
  /**
   * 🔴 **계약이 바뀐 자리다** (2026-09-17 · 창업자 결정).
   *
   *    옛 계약: 운영 댓글을 프롬프트에서 통째로 뺀다.
   *    새 계약: **그 글의 대화 맥락으로는 참고**하되, **Persona 의 자산으로는 삼지 않는다.**
   *
   *    창업자가 남긴 말만 빼 놓으면 모델이 그 말을 못 본 채 같은 말을 다시 하거나
   *    대화를 끊는다. 그래서 맥락은 연다. 대신 경계가 어디인지 값으로 못박는다.
   *
   * 🔴 **자산 경로는 `personaId` 관계 하나다.** 운영 댓글은 그 값이 null 이라
   *    구조적으로 못 들어간다 — 막는 필터가 아니라 표의 모양이 답한다.
   *    이 절은 그 사실을 **실제 materializer 산출물**로 확인한다.
   */
  expect('경계가 계약 문장으로 남아 있다', OPERATOR_COMMENT_CONTEXT_POLICY.length > 0, true)

  const NOW = Date.parse('2026-09-17T00:00:00Z')
  const DAY = 86_400_000
  const OPERATOR_TEXT = '창업자가직접쓴댓글입니다맥락으로는보이고자산은아닙니다'
  const MEMBER_TEXT = '저도 어제 걸었어요 좋더라고요'

  const post = (comments: SourcePost['comments']): SourcePost => ({
    id: 'p1', source: 'SYSTEM', title: '동네 산책',
    content: '오늘 동네를 한 바퀴 걸었어요. 바람이 선선했어요.',
    boardType: '수다방', publishAtMs: NOW - DAY, category: null, sourceSite: null,
    // 🔴 **자동 Persona 가 쓴 글**이다 — 정상적인 자동 댓글 대상이다
    authorPersonaCode: 'P02', authorOperatorWriterId: null, author: null,
    visibility: {
      status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false,
    },
    comments,
    personaCodesEverOnPost: comments
      .map((c) => c.personaCode)
      .filter((code): code is string => code !== null),
    authorBlockedPersonaCodes: [],
  })

  /** 🔴 이 Persona 의 발화는 **자기 personaId 로 달린 것**뿐이다 (DB source 와 같은 모양) */
  const persona: SourcePersona = {
    code: 'P01', status: 'active',
    identity: { job: '강사', maritalStatus: '기혼' },
    voiceCore: { ending: '~해요', register: '존댓말', emoji: '가끔', length: '짧은 문장' },
    voiceVariations: ['질문형'],
    ageBand: '50대', region: '경기', lifeStage: '자녀 대학생',
    noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [],
    user: { providerId: null, accountCount: 0 },
    recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    comments: [
      '저도 그런 날이 있었어요', '무릎이 시큰해서 병원에 갔어요', '햇살이 좋더라고요',
      '같이 걸으면 더 좋아요', '오늘은 좀 쉬려고요',
    ].map((content, i) => ({ content, createdAtMs: NOW - (i + 1) * 3_600_000 })),
  }

  const sourceFor = (comments: SourcePost['comments']): TargetSource => ({
    posts: async () => [post(comments)],
    personas: async () => [persona],
    openDedupKeys: async () => [],
    recentRoleCounts: async () => ({}),
    knownNames: async () => ['홍길동'],
    personaNames: async () => [],
    // 🔴 seed 공유 1 = 아무와도 voice seed 를 공유하지 않는다(⑧ seed 축 통과 · 운영 실측값). 이 절은 대화 맥락 계약만 본다 —
    //    공유 2 이상은 후보와 무관하게 ⑧ 이 막는 고정 잠금이라 planner 가 유료 호출 전에 빼고(VOICE_STATIC_LOCKED) 대상이 0 이 된다
    seedUseCount: async () => 1,
    // 🔴 카드 상한 — 넉넉한 상한 · 사용 0(상한 판정은 아래 전용 검사가 본다)
    capStates: async () => new Map([persona].map((p) => [p.code, { limits: { dailyCap: 99, weeklyCap: 999 }, used: { usedToday: 0, usedWeek: 0 } }])),
  })

  const memberOnly = [{ origin: 'MEMBER', content: MEMBER_TEXT, personaCode: null }]
  const withOperator = [
    ...memberOnly,
    // 🔴 운영 댓글은 personaCode 가 null 이다 — 자산 관계에 들어갈 수 없는 모양
    { origin: 'OPERATOR', content: OPERATOR_TEXT, personaCode: null },
  ]

  const before = await materializeTargets({
    source: sourceFor(memberOnly), limit: 5, nowMs: NOW, windowMs: 7 * DAY,
  })
  const after = await materializeTargets({
    source: sourceFor(withOperator), limit: 5, nowMs: NOW, windowMs: 7 * DAY,
  })

  expect('🔴 대상이 실제로 만들어졌다 — 0건이라 같아진 것이 아니다', before.targets.length > 0, true)

  // ── ㉮ 맥락으로는 보인다 ──────────────────────────────
  const digestsOf = (m: typeof after): string[] =>
    m.targets.flatMap((t) => [...t.target.input.post.existingCommentDigests])
  expect('🟢 운영 댓글이 그 글의 대화 맥락으로 실린다', digestsOf(after).some((d) => d.includes(OPERATOR_TEXT)), true)
  expect('회원 댓글도 그대로 실린다', digestsOf(after).some((d) => d.includes(MEMBER_TEXT)), true)
  expect('🔴 옛 계약과 달라진 것이 맞다 — 입력이 실제로 바뀐다',
    JSON.stringify(digestsOf(after)) !== JSON.stringify(digestsOf(before)), true)

  // ── ㉯ 보호 기준은 그대로다 ───────────────────────────
  const LONG = '가'.repeat(500)
  const longOp = await materializeTargets({
    source: sourceFor([...memberOnly, { origin: 'OPERATOR', content: LONG, personaCode: null }]),
    limit: 5, nowMs: NOW, windowMs: 7 * DAY, commentDigestChars: 60,
  })
  const longMember = await materializeTargets({
    source: sourceFor([{ origin: 'MEMBER', content: LONG, personaCode: null }]),
    limit: 5, nowMs: NOW, windowMs: 7 * DAY, commentDigestChars: 60,
  })
  const maxLen = (m: typeof after): number =>
    Math.max(0, ...digestsOf(m).map((d) => d.length))
  expect('🔴 발췌 길이 기준이 회원 댓글과 같다 (전문이 아니라 발췌다)', maxLen(longOp), 60)
  expect('🔴 회원 댓글과 정확히 같은 상한이다', maxLen(longOp), maxLen(longMember))

  // ── ㉯-2 앞 댓글은 전부 · 글쓴이(이 글을 쓴 P02) 답글은 전문 (2026-12-10) ──
  const byAuthor = await materializeTargets({
    source: sourceFor([
      ...memberOnly,
      { origin: 'PERSONA', content: LONG, personaCode: 'P02' },
      { origin: 'PERSONA', content: '나'.repeat(500), personaCode: 'P03' },
    ]),
    limit: 5, nowMs: NOW, windowMs: 7 * DAY, commentDigestChars: 60,
  })
  expect('🔴 대상이 실제로 만들어졌다(글쓴이 답글 절)', byAuthor.targets.length > 0, true)
  expect('🔴 글쓴이 답글은 발췌 길이와 무관하게 전문이다', digestsOf(byAuthor).some((d) => d === LONG), true)
  expect('🔴 다른 Persona 댓글은 같은 발췌 길이(60)다', digestsOf(byAuthor).some((d) => d === '나'.repeat(60)), true)
  // 첫 댓글 예산은 회원 · Persona 댓글만 센다(회원 3건 이상이면 개입 0) — 운영 댓글은 세지 않아 9개 글도 대상이 된다
  const many = await materializeTargets({
    source: sourceFor(Array.from({ length: 9 }, (_, i) => ({
      origin: i < 2 ? 'MEMBER' : 'OPERATOR', content: `${i < 2 ? '회원' : '운영'} 댓글 ${i + 1}`, personaCode: null,
    }))),
    limit: 5, nowMs: NOW, windowMs: 7 * DAY,
  })
  expect('🔴 앞 댓글 9개가 9개 전부 실린다(개수로 자르지 않는다)',
    many.targets.length > 0 && many.targets.every((t) => t.target.input.post.existingCommentDigests.length === 9), true)
  expect('🔴 ① 유출 대조에도 함께 걸린다 — 베끼면 잡힌다',
    after.targets.every((t) => sourceTextsOf(t.target.input).some((x) => x.includes(OPERATOR_TEXT))), true)

  // ── ㉰ 🔴 자산에는 들어가지 않는다 (이 절의 핵심) ──────
  const assetTexts = (m: typeof after): string =>
    JSON.stringify(m.targets.map((t) => ({
      recent: t.recentTexts,        // voice 근거 — 말투
      prior: t.gate.priorTexts,     // ⑧ 표본 — 이전 발화
      voice: t.target.input.voice,  // 말투 근거 조립본
    })))
  expect('🔴 말투 근거(voice)에 운영 문장이 없다', assetTexts(after).includes(OPERATOR_TEXT), false)
  expect('🔴 ⑧ 이전 발화 표본에도 없다',
    after.targets.every((t) => !t.gate.priorTexts.some((x) => x.includes(OPERATOR_TEXT))), true)
  expect('🔴 자산 조각이 운영 댓글 전후로 완전히 같다', assetTexts(after), assetTexts(before))
  expect('🔴 Persona 자기 발화는 personaId 관계에서만 온다 (수가 그대로다)',
    after.targets.every((t) => t.recentTexts.length === persona.comments.length), true)

  // ── ㉱ 자동 상한·배정·사용량은 그대로다 ────────────────
  expect('대상 수가 같다 — 배정이 바뀌지 않았다', after.targets.length, before.targets.length)
  expect('배정 조합이 글자 하나까지 같다',
    JSON.stringify(after.plan.items.map((i) => [i.postId, i.personaCode, i.reactionRole])),
    JSON.stringify(before.plan.items.map((i) => [i.postId, i.personaCode, i.reactionRole])))
  expect('🔴 운영 댓글이 "그 글의 Persona 댓글 수" 로 세어지지 않는다',
    after.targets.every((t) => t.target.facts.personaCommentsOnPost === 0), true)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑧ 공개 표시 — 닉네임만 보이고 내부 축은 새지 않는다')
// ─────────────────────────────────────────────────────────
{
  /**
   * 🔴 **고객에게 보이는 이름은 닉네임 하나다.**
   *    내부 코드(OP01) · 운영 작성자 관계 · 실제 조작자(관리자) 는 나가지 않는다.
   *    이번 범위에서 운영자 배지도 붙이지 않는다 — 공개 표시 정책은 기존 정본을 따른다.
   *
   * 🔴 **주석으로 약속하지 않고 파일을 읽어 확인한다.** 고객 경로가 운영 축을
   *    한 글자라도 참조하면 그때부터 노출은 한 줄 거리다 — 그 한 줄을 여기서 막는다.
   */
  expect('공개 이름은 nickname 이다', displayName({ nickname: '봄날의정원', name: '카카오이름' }), '봄날의정원')
  expect('nickname 이 없으면 name 으로 떨어진다', displayName({ nickname: null, name: '카카오이름' }), '카카오이름')

  const CUSTOMER_PATHS = [
    'src/lib/queries/posts.ts',
    'src/lib/queries/my.ts',
    'src/components/features/CommentItem.tsx',
    'src/app/community/[boardSlug]/[postId]/page.tsx',
    'src/app/post/[postId]/page.tsx',
    'src/components/features/PostDetailScreen.tsx',
    'src/lib/post-detail-route.ts',
    'src/app/community/[boardSlug]/page.tsx',
    'src/app/community/all/page.tsx',
    'src/components/features/BoardListScreen.tsx',
    'src/app/page.tsx',
    'src/app/best/page.tsx',
  ]
  const here = dirname(fileURLToPath(import.meta.url))
  const offenders: string[] = []
  for (const rel of CUSTOMER_PATHS) {
    let body = ''
    try { body = readFileSync(join(here, '..', rel), 'utf-8') } catch { offenders.push(`${rel} (읽지 못했다)`); continue }
    // 🔴 운영 축 · 내부 코드 · 관리자 플래그 어느 것도 고객 경로에 없어야 한다
    if (/operatorWriter|OperatorWriter|OperatorWriteLog/.test(body)) offenders.push(`${rel}: 운영 작성자 축`)
    if (/\bisAdmin\b/.test(body)) offenders.push(`${rel}: isAdmin`)
  }
  expect('🔴 고객 경로가 운영 축·관리자 플래그를 읽지 않는다', offenders, [])

  /** 🔴 공개 프로필 화면이 없다 — 있으면 거기서 또 새기 때문에 존재 자체를 확인한다 */
  expect('공개 프로필 경로를 만들지 않았다',
    existsSync(join(here, '..', 'src/app/users')) || existsSync(join(here, '..', 'src/app/profile')), false)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑨ North Star — 운영 작성자는 실회원이 아니다')
// ─────────────────────────────────────────────────────────
{
  expect('카카오로 들어온 사람은 실회원이다',
    isRealMember({ accounts: [{ id: 'a' }], persona: null, operatorWriter: null }), true)
  expect('🔴 운영용 작성자는 실회원이 아니다',
    isRealMember({ accounts: [{ id: 'a' }], persona: null, operatorWriter: { id: 'ow1' } }), false)
  expect('🔴 자동 Persona 도 실회원이 아니다',
    isRealMember({ accounts: [{ id: 'a' }], persona: { id: 'p' }, operatorWriter: null }), false)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑩ 입력 규칙 — 회원 글쓰기와 같은 상수를 쓴다')
// ─────────────────────────────────────────────────────────
{
  expect('한 글자 제목은 막힌다', judgeOperatorTitle('아') !== null, true)
  expect('두 글자면 통과', judgeOperatorTitle('안녕'), null)
  expect('앞뒤 공백은 세지 않는다', judgeOperatorTitle('  안녕  '), null)
  expect('너무 긴 제목은 막힌다', judgeOperatorTitle('가'.repeat(200)) !== null, true)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑪ 작성자 대댓글 — 원글 작성자로 서버가 고정한다 · 최상위 댓글 계약과 분리')
// ─────────────────────────────────────────────────────────
{
  const reply = buildOperatorReplyData({ postId: 'p1', parentId: 'c1', content: '저도요', authorId: 'u-w', operatorWriterId: 'w1' })
  expect('대댓글 데이터 — parentId · OPERATOR · USER · personaId 자리 없음',
    [reply.parentId, reply.commentOrigin, reply.source, 'personaId' in reply], ['c1', 'OPERATOR', 'USER', false])
  assertOperatorReplyData(reply as unknown as Record<string, unknown>)
  expect('대댓글 assert 통과', true, true)
  throws('🔴 대댓글에 parentId 가 비면 막는다', () => assertOperatorReplyData({ ...reply, parentId: '' }))
  throws('🔴 대댓글에 personaId 가 붙으면 막는다', () => assertOperatorReplyData({ ...reply, personaId: 'x' }))
  throws('🔴 대댓글 commentOrigin 이 OPERATOR 가 아니면 막는다', () => assertOperatorReplyData({ ...reply, commentOrigin: 'MEMBER' }))
  throws('🔴 최상위 댓글 assert 는 그대로 — parentId 가 있으면 막는다(느슨해지지 않았다)',
    () => assertOperatorCommentData({ ...(buildOperatorCommentData({ postId: 'p1', content: 'x', authorId: 'u', operatorWriterId: 'w' }) as Record<string, unknown>), parentId: 'c1' }))
  expect('최상위 댓글 데이터에는 여전히 parentId 가 없다', 'parentId' in buildOperatorCommentData({ postId: 'p', content: 'x', authorId: 'u', operatorWriterId: 'w' }), false)

  const ok: OperatorReplyPostFacts = {
    status: 'PUBLISHED', boardType: 'FREE', personaId: null, microSeedLane: false, originalQueueLinked: false,
    operatorWriterId: 'w1', authorId: 'u-w', writerUserId: 'u-w',
    writer: { status: 'active', accountCount: 0, providerId: null, hasPersona: false },
  }
  const code = (f: Partial<OperatorReplyPostFacts>) => { const v = judgeOperatorReplyPost({ ...ok, ...f }); return v.ok ? `ok:${v.operatorWriterId}/${v.authorId}` : v.code }
  expect('운영 직접 작성 글 → ok · 작성자는 원글의 operatorWriterId · authorId', code({}), 'ok:w1/u-w')
  expect('회원 글(operatorWriterId 없음) → NOT_OPERATOR_POST', code({ operatorWriterId: null }), 'NOT_OPERATOR_POST')
  expect('Persona 글 → AUTOMATED', code({ personaId: 'p' }), 'AUTOMATED')
  expect('Micro Seed 글 → AUTOMATED', code({ microSeedLane: true }), 'AUTOMATED')
  expect('오리지널 큐 연결 글(D100 자동 글) → AUTOMATED', code({ originalQueueLinked: true }), 'AUTOMATED')
  expect('원글 authorId ≠ writer.userId → AUTHOR_MISMATCH', code({ authorId: 'u-other' }), 'AUTHOR_MISMATCH')
  expect('작성자 행이 없다 → AUTHOR_MISMATCH', code({ writerUserId: null, writer: null }), 'AUTHOR_MISMATCH')
  expect('retired 작성자 → WRITER_BLOCKED', code({ writer: { ...ok.writer!, status: 'retired' } }), 'WRITER_BLOCKED')
  expect('Persona 가 붙은 작성자 → WRITER_BLOCKED', code({ writer: { ...ok.writer!, hasPersona: true } }), 'WRITER_BLOCKED')
  expect('실회원 계정 작성자 → WRITER_BLOCKED', code({ writer: { ...ok.writer!, accountCount: 1, providerId: 'kakao' } }), 'WRITER_BLOCKED')
  expect('숨김 글 → NOT_PUBLISHED', code({ status: 'HIDDEN' }), 'NOT_PUBLISHED')
  expect('삭제 글 → NOT_PUBLISHED', code({ status: 'DELETED' }), 'NOT_PUBLISHED')
  expect('매거진 → NOT_COMMUNITY', code({ boardType: 'MAGAZINE' }), 'NOT_COMMUNITY')
  expect('자동 운영이 다른 사유보다 먼저', code({ personaId: 'p', status: 'HIDDEN', operatorWriterId: null }), 'AUTOMATED')
  expect('막힘 문구 — 회원 글', OPERATOR_REPLY_BLOCK_LABEL.NOT_OPERATOR_POST, '운영자가 직접 작성한 글만 작성자 대댓글을 달 수 있습니다.')

  // 🔴 소스 계약 — 작성자 값은 화면 → action → 트랜잭션 어디에서도 받지 않는다
  const src = (f: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const act = src('src/lib/actions/operator-compose.ts')
  const replyAct = act.slice(act.indexOf('async function createOperatorReply('), act.indexOf('export async function updateOperatorPost('))
  expect('action — mode=reply 는 createOperatorReply 로만 간다', /if \(mode === 'reply'\) return createOperatorReply\(prev, formData\)/.test(act), true)
  // 🔴 L3(예약 글 설계 2판) — 'use server' 의 export 는 하나하나가 끝점이다. 쓰기 입구는 createOperatorContent 하나
  expect('🔴 L3 — 액션 파일의 export 함수 = 입구 하나 + 수정 · 숨기기 넷(쓰기 하위 함수 export 0)',
    [...act.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]).sort(),
    ['createOperatorContent', 'deleteOperatorComment', 'deleteOperatorPost', 'updateOperatorComment', 'updateOperatorPost'])
  expect('🔴 L3 — 쓰기 하위 함수 넷은 그대로 있고 입구가 mode 로 부른다',
    ['createOperatorPost', 'createOperatorComment', 'createOperatorReply', 'createPersonaVoiceComment']
      .map((n) => new RegExp(`\\nasync function ${n}\\(`).test(act) && new RegExp(`return ${n}\\(prev, formData\\)`).test(act)),
    [true, true, true, true])
  expect('🔴 action — FormData 에서 읽는 값은 postId · parentId · content · requestKey 넷뿐(writerId · authorId 0)',
    [...replyAct.matchAll(/formData\.get\('(\w+)'\)/g)].map((m) => m[1]).sort().join(), 'content,parentId,postId,requestKey')
  expect('action — 첫 문장이 requireActor(관리자 · 세션 조작자)', /createOperatorReply\([^)]*\)[^{]*\{\s*const actor = await requireActor\(\)\s*if \(actor === null\) return DENIED/.test(replyAct), true)
  expect('action — 길이 · 금칙어는 같은 정본(MIN/MAX_COMMENT_LENGTH · checkContent user)',
    /MIN_COMMENT_LENGTH/.test(replyAct) && /MAX_COMMENT_LENGTH/.test(replyAct) && /checkContent\(content, \{ audience: 'user' \}\)/.test(replyAct), true)
  const tx = src('src/lib/operator-reply-tx.ts')
  expect('🔴 트랜잭션 입력 타입에 작성자 칸이 없다', /export type CreateReplyInput = \{\s*postId: string\s*parentId: string\s*content: string\s*actorUserId: string\s*requestKey: string\s*\}/.test(tx), true)
  expect('🔴 트랜잭션 — 작성자는 원글 판정 결과(verdict)에서만 온다',
    /authorId: verdict\.authorId/.test(tx) && /operatorWriterId: verdict\.operatorWriterId/.test(tx) && !/input\.(authorId|operatorWriterId|writerId)/.test(tx), true)
  expect('트랜잭션 — 부모는 resolveReplyTarget · holdReplyTarget(회원 답글과 같은 계약)',
    /resolveReplyTarget\(tx, input\.parentId, post\.id, null\)/.test(tx) && /holdReplyTarget\(tx, target, post\.id\)/.test(tx), true)
  expect('트랜잭션 — Serializable · P2034 재시도 상한(무한 0)',
    /TransactionIsolationLevel\.Serializable/.test(tx) && /attempt <= OPERATOR_REPLY_MAX_ATTEMPTS/.test(tx) && /OPERATOR_REPLY_MAX_ATTEMPTS = 3/.test(tx), true)
  expect('트랜잭션 — 댓글과 감사 기록이 한 $transaction 안(같은 tx)', /tx\.comment\.create\(/.test(tx) && /tx\.operatorWriteLog\.create\(/.test(tx) && (tx.match(/\$transaction\(/g) ?? []).length === 1, true)
  expect('🔴 최상위 댓글 트랜잭션은 그대로 — 화면이 고른 작성자(readWriter) · parentId 없음',
    /readWriter\(tx, input\.operatorWriterId\)/.test(src('src/lib/operator-compose-tx.ts')) && !/parentId/.test(src('src/lib/operator-compose-tx.ts')), true)
  const form = src('src/components/admin/OperatorComposeForm.tsx')
  expect('🔴 화면 — 대댓글 모드에는 writerId 입력이 없다', /\{mode !== 'reply' \? <input type="hidden" name="writerId"/.test(form), true)
  expect('화면 — 대댓글 모드에는 작성자 선택창이 없다(고정 표시)', /\{mode !== 'reply' \? \(\s*<OperatorWriterPicker\b/.test(form) && /이 작성자 이름으로 대댓글이 등록됩니다\./.test(form), true)
  const picker = src('src/components/admin/OperatorWriterPicker.tsx')
  expect('🔴 고르는 화면 — "누구 이름으로 쓸까요" · writerId 입력은 폼에만(피커는 값을 고르기만) · 이 글에 씀은 표시만',
    [/누구 이름으로 쓸까요/.test(picker), /name="writerId"/.test(picker), /이 글에 씀/.test(picker), /disabled/.test(picker)], [true, false, true, false])

  // 🔴 Persona 대상 지정 — 회원 댓글 = MEMBER · GUEST 이고 personaId · operatorWriterId 가 없는 것
  const counts = targetCommentCounts([
    { personaId: null, operatorWriterId: null, commentOrigin: 'MEMBER' },
    { personaId: null, operatorWriterId: null, commentOrigin: 'GUEST' },
    { personaId: null, operatorWriterId: 'w1', commentOrigin: 'OPERATOR' },
    { personaId: 'p1', operatorWriterId: null, commentOrigin: 'PERSONA' },
    { personaId: null, operatorWriterId: null, commentOrigin: 'MICRO_SEED_VERBATIM' },
  ])
  expect('🔴 Persona 대상 회원 댓글 수 — 운영 · Persona · Micro Seed 를 빼고 2 · Persona 1', counts, { personaComments: 1, memberComments: 2 })
  const list = src('src/lib/actions/persona-target.ts')
  const save = src('src/lib/persona-target-tx.ts')
  expect('목록과 저장 트랜잭션이 같은 함수로 센다(갈라지지 않는다)',
    /targetCommentCounts\(p\.comments\)/.test(list) && /targetCommentCounts\(post\.comments\)/.test(save)
    && /select: TARGET_COMMENT_SELECT/.test(list) && /select: TARGET_COMMENT_SELECT/.test(save)
    && !/personaId === null\)\.length/.test(list + save), true)
}

// ─────────────────────────────────────────────────────────
console.log('\n══════ ⑫ KST 쓰기 금지 창 — 지웠다(L5 · 12-03 D5)')
// ─────────────────────────────────────────────────────────
{
  const read = (f: string): string => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', f), 'utf8')
  expect('🔴 쉼 창 파일이 없다', existsSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src/lib/kst-write-quiet-window.ts')), false)
  expect('🔴 운영 레인 쓰기 경로 · 명단 도구가 쉼 창을 부르지 않는다',
    ['src/lib/operator-persona-voice-tx.ts', 'src/lib/operator-schedule-tx.ts', 'src/lib/operator-compose-tx.ts', 'scripts/lib/operator-writer-roster.mts', 'scripts/operator-writer-roster.mts']
      .map((f) => /kst-write-quiet-window|QUIET_WINDOW|judgeKstQuietWindow/.test(read(f))), [false, false, false, false, false])
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${failed === 0 ? '✅' : '🔴'} ${passed} pass · ${failed} fail`)
if (failed > 0) process.exit(1)
