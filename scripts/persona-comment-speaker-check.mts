#!/usr/bin/env tsx
/**
 * 댓글 ③ 말하는 사람 검사 (2026-11-29) — 🔴 DB · provider · 네트워크 · env 파일 0
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-speaker-check.mts
 *
 * 무엇을 잠그나 — 11-26 · 27 읽기 검수 · 감사가 짚은 ③ 꼴의 생기는 자리
 *   A 본문의 말끝 종류(`bodyEndingOf`) — 존댓말 글은 요(…니다 도 요) · 반말 글은 다 · 요/다가 없으면 끊김 · 명사
 *   B 글쓴이 답글 자리의 꼴 말끝은 해시 추첨이 아니라 본문 말끝이다(`formForInput`). 길이 · 줄 · 끝부호는 그대로 뽑은 꼴 ·
 *     글쓴이가 아닌 자리 · 첫 댓글 자리의 꼴은 한 글자도 바뀌지 않는다
 *   C 답글 입력에 "답하는 댓글을 누가 썼나 · 이 글의 글쓴이는 따로 있다"가 실린다(`toPromptPost`) · 그 사실이 없는 입력은 옛 판과 바이트가 같다
 *   D 회차 입력 조립(`followupInputPostOf`)이 대상 댓글의 Persona 로 글쓴이 · 다른 사람을 가른다
 *   E 끝까지 — `buildPromptFromInput` 이 글쓴이 자리 요청의 [꼴] 에 본문 말끝을 싣는다
 *
 * 🔴 변이(`persona-comment-speaker-mutation.mts`)가 이 검사를 모듈 경로 env 로 다시 부른다 — 기본은 저장소 파일이다.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CommentInput, CommentInputPost } from '../src/lib/persona-comment-input'

const here = dirname(fileURLToPath(import.meta.url))
const FORM = process.env.SPEAKER_FORM_MODULE ?? join(here, '../src/lib/persona-comment-form.ts')
const BRIDGE = process.env.SPEAKER_BRIDGE_MODULE ?? join(here, 'lib/persona-comment-bridge.ts')
const RUN = process.env.SPEAKER_RUN_MODULE ?? join(here, 'lib/persona-comment-followup-run.mts')

const F = await import(FORM) as typeof import('../src/lib/persona-comment-form')
const B = await import(BRIDGE) as typeof import('./lib/persona-comment-bridge')
const R = await import(RUN) as typeof import('./lib/persona-comment-followup-run.mjs')

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  ❌ ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

// ─────────────────────────────────────────────────────────
console.log('\nA 본문의 말끝 종류')
// ─────────────────────────────────────────────────────────
{
  const cases: [string, string, string][] = [
    ['존댓말 글', '오늘 장 보고 왔어요\n날이 많이 춥네요', '요'],
    ['🔴 합쇼체가 많은 글(…니다)은 존댓말 니다 — 반말 다가 아니다', '아버지께서 계속하십니다. 걱정이 됩니다. 이런 경우 보신 분 계실까요?', '니다'],
    ['🔴 합쇼체만 있는 글은 니다', '감사합니다. 잘 다녀왔습니다.', '니다'],
    ['해요체가 많으면 요(니다가 섞여도)', '오늘 다녀왔어요. 정말 감사합니다. 또 갈 거예요', '요'],
    ['🔴 반말 하나에 존댓말(요 + 니다) 둘이면 존댓말', '그냥 쉬었다. 감사합니다. 고마워요', '요'],
    ['반말 글', '오늘은 그냥 쉬었다\n내일은 나가야겠다', '다'],
    ['요 · 다가 같으면 요', '오늘은 그냥 쉬었다\n내일은 나갈 거예요', '요'],
    ['줄을 나눠 쓴 존댓말 글(끊김 줄은 말투로 세지 않는다)', '머리 쪽은 열이 올라서\n머리카락 빠지는 게 속상한데\n\n다른 데는 다 시려워요', '요'],
    ['요 · 다가 없고 끊김이 많으면 끊김', '머리가 아파서\n누워 있었는데', '끊김'],
    ['요 · 다가 없으면 명사', 'ㅋㅋㅋ', '명사'],
  ]
  for (const [name, body, want] of cases) {
    const got = F.bodyEndingOf(body)
    check(`${name} → ${want}`, got === want, `지금 ${got}`)
  }
  check('같은 글이면 같은 값(순수)', F.bodyEndingOf('잘 지내요. 고마워요.') === F.bodyEndingOf('잘 지내요. 고마워요.'))
  // 글쓴이 답글 말끝 — 말투는 본문에서 · 모양(끊김 · 명사)은 뽑은 그대로
  const polite = '오늘 장 보고 왔어요\n날이 많이 춥네요'
  const banmal = '오늘은 그냥 쉬었다\n내일은 나가야겠다'
  const cases2: [string, Parameters<typeof F.authorReplyEndingOf>[0], string, string][] = [
    ['🔴 존댓말 글 · 뽑은 다 → 요', '다', polite, '요'],
    ['존댓말 글 · 뽑은 요 → 요', '요', polite, '요'],
    ['🔴 존댓말 글 · 뽑은 명사 → 명사(요로 몰지 않는다)', '명사', polite, '명사'],
    ['🔴 존댓말 글 · 뽑은 끊김 → 끊김', '끊김', polite, '끊김'],
    ['🔴 반말 글 · 뽑은 요 → 다', '요', banmal, '다'],
    ['반말 글 · 뽑은 명사 → 명사', '명사', banmal, '명사'],
    ['말투 없는 글 · 뽑은 다 → 다', '다', '머리가 아파서\n누워 있었는데', '다'],
    ['🔴 합쇼체 글 · 뽑은 다 → 니다', '다', '감사합니다. 잘 다녀왔습니다.', '니다'],
    ['🔴 반말 글 · 뽑은 니다 → 다', '니다', banmal, '다'],
    ['🔴 해요체 글 · 뽑은 니다 → 요(본문보다 딱딱하게 답하지 않는다)', '니다', polite, '요'],
    ['🔴 합쇼체 글 · 뽑은 요 → 니다', '요', '감사합니다. 잘 다녀왔습니다.', '니다'],
  ]
  for (const [name, drawn, body, want] of cases2) {
    const got = F.authorReplyEndingOf(drawn, body)
    check(name, got === want, `지금 ${got}`)
  }
}

// 반말 '-다' 꼴만 있는 풀 — 해시가 어느 줄을 집어도 말끝이 "다"다(행운에 기대지 않는다)
const DA_POOL = ['그냥 집에서 쉬었다', '오늘은 좀 걸었다', '밥 먹고 바로 잤다', '나도 그거 사 봤다 괜찮더라', '날이 추워서 안 나갔다']
const postOf = (over: Partial<CommentInputPost>): CommentInputPost => ({
  id: 'post-speaker-1', title: '회사 겨울엔 검정 옷만 입는데', bodyDigest: '동료가 칙칙해 보인다고 하네요\n다들 이렇게 안 입으시나요?',
  boardLabel: 'FREE', existingCommentDigests: ['겨울엔 다들 블랙 입지 않나요'],
  threadSeat: { ordinal: 3, postPersonaMarks: { openers: [], endings: [] }, selfFacts: [], menopauseExperienced: false, spouseStrain: false },
  ...over,
})
const inputOf = (post: CommentInputPost, role = 'other'): CommentInput => ({
  personaCode: 'P40', reactionRole: role as CommentInput['reactionRole'], post,
  persona: { code: 'P40', ageBand: '50대', region: null, lifeStage: null, identity: null, noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [] },
  memory: { has: false, note: '' },
} as unknown as CommentInput)

// ─────────────────────────────────────────────────────────
console.log('\nB 글쓴이 답글 자리의 꼴 말끝')
// ─────────────────────────────────────────────────────────
{
  const reply = { replyToDigest: '겨울엔 다들 블랙 입지 않나요', replyToWriter: 'other' as const }
  const other = B.formForInput(inputOf(postOf(reply)), DA_POOL)
  const author = B.formForInput(inputOf(postOf({ ...reply, authorReply: true })), DA_POOL)
  const drawn = F.pickCommentForm({ pool: DA_POOL, postId: 'post-speaker-1', ordinal: 3, experience: false })
  check('(대조) 이 풀에서 뽑힌 꼴의 말끝은 다', drawn?.말끝 === '다', `뽑힌 ${drawn?.말끝}`)
  check('글쓴이가 아닌 자리의 꼴은 뽑은 꼴 그대로(한 칸도 안 바뀐다)', JSON.stringify(other) === JSON.stringify(drawn))
  check('🔴 글쓴이 답글 자리 · 존댓말 글 → 꼴 말끝 요(해시로 뽑힌 다를 쓰지 않는다)', author?.말끝 === '요', `지금 ${author?.말끝}`)
  check('글쓴이 답글 자리 — 말끝 밖의 칸(길이 · 줄 · 끝부호 · 물음표 · 말줄임 · 이모티콘)은 뽑은 꼴 그대로',
    author !== null && drawn !== null && JSON.stringify({ ...author, 말끝: '-' }) === JSON.stringify({ ...drawn, 말끝: '-' }))
  const banmal = B.formForInput(inputOf(postOf({ ...reply, authorReply: true, bodyDigest: '오늘은 그냥 쉬었다\n내일은 나가야겠다' })), ['오늘 장 봤어요', '날이 춥네요', '그래도 다녀왔어요'])
  check('글쓴이 답글 자리 · 반말 글 → 꼴 말끝 다(말투를 본문에 맞춘다 · 존댓말로 고치는 규칙이 아니다)', banmal?.말끝 === '다', `지금 ${banmal?.말끝}`)
  // 🔴 모양(끊김 · 명사)은 말투를 정하지 않는다 — 뽑은 그대로 둬야 글쓴이 답글이 전부 "…요"로 몰리지 않는다
  const nounPool = ['완전 최고', '진짜 대박', '오늘 날씨 최고']
  const noun = B.formForInput(inputOf(postOf({ ...reply, authorReply: true })), nounPool)
  check('🔴 글쓴이 답글 자리 · 뽑은 말끝이 명사면 그대로 명사(요로 몰지 않는다)', noun?.말끝 === '명사', `지금 ${noun?.말끝}`)
  const cut = B.formForInput(inputOf(postOf({ ...reply, authorReply: true })), ['먹고 싶은데', '비가 와서', '좋긴 한데..'])
  check('🔴 글쓴이 답글 자리 · 뽑은 말끝이 끊김이면 그대로 끊김', cut?.말끝 === '끊김', `지금 ${cut?.말끝}`)
  const noTone = B.formForInput(inputOf(postOf({ ...reply, authorReply: true, bodyDigest: '머리가 아파서\n누워 있었는데' })), DA_POOL)
  check('본문에 말투가 없으면(끊김뿐) 뽑은 말끝 그대로', noTone?.말끝 === '다', `지금 ${noTone?.말끝}`)
  const first = B.formForInput(inputOf(postOf({ threadSeat: undefined, existingCommentDigests: [] })), DA_POOL)
  const firstDrawn = F.pickCommentForm({ pool: DA_POOL, postId: 'post-speaker-1', ordinal: 1, experience: false })
  check('첫 댓글 자리의 꼴은 그대로', JSON.stringify(first) === JSON.stringify(firstDrawn))
  check('풀이 비면 글쓴이 자리도 꼴 없음(null) — 지어내지 않는다', B.formForInput(inputOf(postOf({ ...reply, authorReply: true })), []) === null)
}

// ─────────────────────────────────────────────────────────
console.log('\nC 답글 입력 — 답하는 댓글을 누가 썼나 · 글쓴이는 따로 있다')
// ─────────────────────────────────────────────────────────
{
  const content = (p: CommentInputPost): string => B.toPromptPost(inputOf(p)).content
  const toAuthor = content(postOf({ replyToDigest: '저도 블랙만 입어요', replyToWriter: 'author' }))
  const toOther = content(postOf({ replyToDigest: '겨울엔 다들 블랙 입지 않나요', replyToWriter: 'other' }))
  const asAuthor = content(postOf({ replyToDigest: '겨울엔 다들 블랙 입지 않나요', replyToWriter: 'other', authorReply: true }))
  check('🔴 글쓴이 답글에 단 답 — 머리에 "이 글의 글쓴이가 단 댓글"', toAuthor.includes('[이 댓글에 이어서 답합니다 — 이 글의 글쓴이가 단 댓글입니다]'))
  check('🔴 다른 회원 댓글에 단 답 — 머리에 "글쓴이가 아닌 다른 회원이 단 댓글"', toOther.includes('[이 댓글에 이어서 답합니다 — 글쓴이가 아닌 다른 회원이 단 댓글입니다]'))
  check('🔴 글쓴이가 아닌 사람의 답글 — "당신은 글쓴이가 아닙니다"', toAuthor.includes('당신은 글쓴이가 아닙니다') && toOther.includes('당신은 글쓴이가 아닙니다'))
  check('글쓴이 답글 — "당신이 쓴 글" 이고 "글쓴이가 아닙니다" 는 없다',
    asAuthor.includes('[이 글은 당신이 쓴 글입니다') && !asAuthor.includes('당신은 글쓴이가 아닙니다') && asAuthor.includes('다른 회원이 단 댓글'))
  const legacy = content(postOf({ replyToDigest: '겨울엔 다들 블랙 입지 않나요' }))
  check('누가 썼는지 모르는 답글 입력은 옛 판 그대로(머리 뒤에 아무것도 없다 · 글쓴이 줄 없음)',
    legacy.includes('[이 댓글에 이어서 답합니다]\n- 겨울엔') && !legacy.includes('글쓴이가 아닙니다'))
  const top = content(postOf({}))
  check('새 최상위 댓글 · 첫 댓글 입력에는 답글 칸도 글쓴이 줄도 없다', !top.includes('이어서 답합니다') && !top.includes('글쓴이'))
}

// ─────────────────────────────────────────────────────────
console.log('\nD 회차 입력 조립이 대상 댓글을 쓴 사람을 가른다')
// ─────────────────────────────────────────────────────────
{
  const live = [
    { id: 'c1', commentOrigin: 'PERSONA', personaId: 'pB', authorId: 'uB' },
    { id: 'c2', commentOrigin: 'PERSONA', personaId: 'pAuthor', authorId: 'uAuthor' },
    { id: 'c3', commentOrigin: 'PERSONA', personaId: 'pB', authorId: 'uB' },
  ]
  const contentOf = new Map([['c1', '저도 블랙만 입어요'], ['c2', '그냥 편해서 입는 건데요'], ['c3', '편한 게 최고죠']])
  const base = {
    post: { id: 'p1', title: '검정 옷', content: '동료가 칙칙하다고 하네요', boardType: 'FREE', publishedAtMs: Date.parse('2026-12-04T05:00:00Z') },
    liveComments: live, contentOf, persona: { ageBand: null, region: null, identity: null }, authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [],
    firstPostOrdinal: null,
  }
  const toAuthor = R.followupInputPostOf({ ...base, seat: { ordinal: 4, target: { kind: 'reply', commentId: 'c2', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'returning', personaId: 'pB' } } })
  const toOther = R.followupInputPostOf({ ...base, seat: { ordinal: 4, target: { kind: 'reply', commentId: 'c3', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'other' } } })
  const asAuthor = R.followupInputPostOf({ ...base, seat: { ordinal: 4, target: { kind: 'reply', commentId: 'c1', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'author', personaId: 'pAuthor' } } })
  const top = R.followupInputPostOf({ ...base, seat: { ordinal: 4, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } } })
  check('🔴 글쓴이 댓글에 단 답 → replyToWriter author', toAuthor.replyToWriter === 'author', String(toAuthor.replyToWriter))
  check('🔴 다른 사람 댓글에 단 답 → replyToWriter other', toOther.replyToWriter === 'other', String(toOther.replyToWriter))
  check('글쓴이 답글 → authorReply · 대상은 other', asAuthor.authorReply === true && asAuthor.replyToWriter === 'other')
  check('새 최상위 댓글 → 답글 칸 없음', top.replyToWriter === undefined && top.replyToDigest === undefined)
  const gone = R.followupInputPostOf({ ...base, liveComments: live.filter((c) => c.id !== 'c2'), seat: { ordinal: 4, target: { kind: 'reply', commentId: 'c2', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'other' } } })
  check('대상 댓글을 못 찾으면 쓴 사람을 지어내지 않는다(칸 없음)', gone.replyToWriter === undefined)
  const human = R.followupInputPostOf({ ...base, authorPersonaId: null, seat: { ordinal: 4, target: { kind: 'reply', commentId: 'c2', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'other' } } })
  check('사람 글(글쓴이 Persona 없음)이면 Persona 댓글 대상은 other', human.replyToWriter === 'other')
  // 🔴 실회원 글(C-2) — 글쓴 회원이 단 회원 댓글은 글쓴이 댓글이다(「다른 회원」으로 적지 않는다) · 다른 회원 댓글은 other
  const LONG_WRITER = '저는 그냥 편해서 입는 거예요 '.repeat(8)
  const LONG_OTHER = '저도 그게 늘 궁금했어요 정말로요 '.repeat(8)
  const memberLive = [
    { id: 'c1', commentOrigin: 'PERSONA', personaId: 'pB', authorId: 'uB' },
    { id: 'm1', commentOrigin: 'MEMBER', personaId: null, authorId: 'uWriter' },
    { id: 'm2', commentOrigin: 'MEMBER', personaId: null, authorId: 'uOther' },
  ]
  const memberBase = { ...base, liveComments: memberLive, authorPersonaId: null, postAuthorId: 'uWriter',
    contentOf: new Map([['c1', '저도 블랙만 입어요'], ['m1', LONG_WRITER], ['m2', LONG_OTHER]]) }
  const toWriter = R.followupInputPostOf({ ...memberBase, seat: { ordinal: 3, target: { kind: 'reply', commentId: 'm1', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'returning', personaId: 'pB' } } })
  const toMember = R.followupInputPostOf({ ...memberBase, seat: { ordinal: 3, target: { kind: 'reply', commentId: 'm2', hook: 'other', threadRootId: 'c1' }, speaker: { kind: 'returning', personaId: 'pB' } } })
  check('🔴 실회원 글 — 글쓴 회원의 댓글에 단 답 → replyToWriter author', toWriter.replyToWriter === 'author', String(toWriter.replyToWriter))
  check('🔴 실회원 글 — 다른 회원의 댓글에 단 답 → replyToWriter other', toMember.replyToWriter === 'other', String(toMember.replyToWriter))
  check('🔴 실회원 글 — 앞 댓글 발췌에서 글쓴 회원의 댓글은 전문 · 다른 회원은 줄임(Persona 글의 글쓴이 답글과 같은 함수)',
    toWriter.existingCommentDigests.includes(LONG_WRITER) && !toWriter.existingCommentDigests.includes(LONG_OTHER))
}

// ─────────────────────────────────────────────────────────
console.log('\nE 끝까지 — 요청의 [꼴] 에 본문 말끝')
// ─────────────────────────────────────────────────────────
{
  const plan = B.buildPromptFromInput(inputOf(postOf({ replyToDigest: '겨울엔 다들 블랙 입지 않나요', replyToWriter: 'other', authorReply: true })), [], undefined,
    { requireReference: false, formPool: DA_POOL })
  check('🔴 글쓴이 답글 요청의 [꼴] 말끝이 요', plan.ok && plan.prompt.userPayload.includes('"말끝":"요"'), plan.ok ? '' : plan.blocks.map((b) => b.code).join(','))
  const planOther = B.buildPromptFromInput(inputOf(postOf({ replyToDigest: '겨울엔 다들 블랙 입지 않나요', replyToWriter: 'other' })), [], undefined,
    { requireReference: false, formPool: DA_POOL })
  check('글쓴이가 아닌 답글 요청의 [꼴] 은 뽑은 꼴(다) 그대로', planOther.ok && planOther.prompt.userPayload.includes('"말끝":"다"'))
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — DB 0 · provider 0 · env 0`)
if (fail > 0) process.exit(1)
