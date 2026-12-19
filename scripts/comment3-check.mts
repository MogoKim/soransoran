#!/usr/bin/env tsx
/**
 * 댓글 ③ 검사 (2026-12-06) — 답할 수 있게: 지움 8 · 합침 4 · 사실 3 · 더함 0. 🔴 DB · provider · 네트워크 · env 파일 0
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/comment3-check.mts
 *
 * 🔴 지운 지시가 **운영 경로가 조립한 프롬프트 문자열**(`buildPromptFromInput`)에서 실제로 사라졌는지 본다 — 소스 grep 이 아니다.
 *    첫 댓글 · 추가 댓글(글에 답) · 남의 댓글에 답글 · 글쓴이 답글 네 자리에서 조립한다.
 *   ① 지움 — 방법 · 판단 · 곁에 있는 자리 · 제품 이름 · other 한 줄 · 2~4줄 · 반 토막 허용 · [기억] · 40~60대 · 글쓴이 세 줄
 *   ② 합침 — 조언 한계 두 줄이 네 자리 모두 같다 · 물음 답 줄이 첫 댓글에도 · 일상 경험 허용이 첫 댓글에도 · 글쓴이 한 줄
 *   ③ 사실 — 사진 없음 한 줄 · 35세 이상 · 게시판 사람 말(발행 재확인 값은 그대로)
 *   ④ 관문 — ⑤ 답하는 말투 통과(의학 review · 단정 regenerate 그대로) · ⑦ information 금지 역할로 답을 버리지 않는다 ·
 *            ③ 2개 통과 3개 regenerate · 첫 댓글 ⑦ 일상 경험 통과 · 의료 자기 주장은 막음
 *   ⑤ 그대로 두는 것 — 진단 · 처방 · 약 · 용량 줄 · 출처 이름 · 브랜드 금지어 · 원문 옮겨 적기 금지
 *   ⑥ 사진 사실 — 실사진이 든 글은 「있지만 보이지 않는다」 · 판정은 본문 전체 · 평문 `<img` 글자는 사진 아님
 *   ⑦ 요약은 글자만 — 에디터 HTML 글의 태그 · 사진 주소 0 · 평문 바이트 그대로 · 러너 조건 import(12-06)
 *
 * 🔴 변이(`comment3-mutation.mts`)가 저장소 사본에서 옛 문구를 되살려 이 검사가 FAIL 하는지 본다.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildCommentInput, voiceEvidenceFromAssets, NO_MEMORY_NOTE, type CommentInput } from '../src/lib/persona-comment-input'
import { BOARD_REGISTRY } from '../src/lib/board-registry'
import { BRAND_BANNED_WORDS } from '../src/lib/content-guard'
import {
  ADVICE_LIMIT_LINES, ANSWER_QUESTION_CUE_LINE, AUTHOR_REPLY_LINE, buildPrompt,
} from './lib/persona-prompt'
import { boardLabelOf, buildPromptFromInput, NO_PHOTO_LINE, PHOTO_UNSEEN_LINE, toGateInput } from './lib/persona-comment-bridge'
import { materializeTargets, type SourcePersona, type SourcePost } from './lib/persona-comment-targets'
import { hasPostPhoto } from '../src/lib/post-content-format'
import { followupInputPostOf } from './lib/persona-comment-followup-run.mjs'
import { checkCommentCandidate } from './lib/persona-comment-candidate.mjs'
import { checkIdentifyingDetail } from './lib/persona-gate-identifying-detail.mjs'
import { M3_LEAK_RUN_MIN } from './lib/voice-m3-contract.mjs'

const here = dirname(fileURLToPath(import.meta.url))
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  ❌ ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const count = (hay: string, needle: string): number => hay.split(needle).length - 1

// ── fixture — 합성 · 실제 댓글 꼴 안 ──
const PERSONA = {
  code: 'P93', ageBand: '40대', region: '경기', lifeStage: '자녀 학령기',
  identity: { maritalStatus: '기혼', spouseRelationship: '원만', childrenCount: 2, menopauseStatus: '전' },
  voiceCore: { ending: '요', register: '존댓말' }, voiceVariations: ['짧게 맞장구'],
  noGoTopics: [] as string[], noGoExpressions: [] as string[], forbiddenReactionRoles: ['advice', 'caution', 'information'],
}
const VOICE = voiceEvidenceFromAssets({ voiceCore: PERSONA.voiceCore, voiceVariations: PERSONA.voiceVariations, recentTexts: [] })
const POOL = ['저도 오늘 김장했어요', '배추 절이는 게 제일 힘들죠ㅎㅎ\n허리 조심하세요', '무 채는 채칼이 편해요']
const Q_TITLE = '김장 배추 몇 시간 절이세요?'
const Q_BODY = '올해 처음 혼자 김장해요. 배추 절이는 시간을 몇 시간으로 해야 할지 모르겠어요. 다들 어떻게 하세요?'
const PLAIN_TITLE = '오늘 김장 끝냈어요'
const PLAIN_BODY = '아침부터 시작해서 이제 끝났어요. 허리가 뻐근하네요.'
/** 추가 댓글 입력의 필수 칸(P5) — 이 파일의 프롬프트는 nowMs 없이 짜서 [글] 줄이 실리지 않는다 */
const FIXTURE_PUBLISHED_AT = Date.parse('2026-12-04T05:00:00Z')
const COMMENTS: readonly [string, string][] = [['k1', '고생 많으셨어요'], ['k2', '저는 내일 해요']]

const inputOf = (post: CommentInput['post'], role = 'other'): CommentInput => {
  const b = buildCommentInput({ persona: PERSONA, post, reactionRole: role, voice: VOICE, memory: { has: false, note: '' } })
  if (!b.ok) throw new Error(`fixture 입력이 막혔다: ${b.blocks.map((x) => x.code).join(',')}`)
  return b.input
}
const promptOf = (input: CommentInput): { system: string; user: string } => {
  const p = buildPromptFromInput(input, [], undefined, { requireReference: false, formPool: POOL })
  if (!p.ok) throw new Error(`fixture 프롬프트가 막혔다: ${p.blocks.map((x) => x.code).join(',')}`)
  return { system: p.prompt.systemPrompt, user: p.prompt.userPayload }
}
const firstPost = (title: string, body: string): CommentInput['post'] =>
  ({ id: 'c3-first', title, bodyDigest: body, boardLabel: 'THIRTIES', existingCommentDigests: [] })
const followup = (seat: Parameters<typeof followupInputPostOf>[0]['seat'], firstPostOrdinal: number | null): CommentInput['post'] =>
  followupInputPostOf({
    post: { id: 'c3-fu', title: Q_TITLE, content: Q_BODY, boardType: 'THIRTIES', publishedAtMs: FIXTURE_PUBLISHED_AT },
    liveComments: COMMENTS.map(([id], i) => ({ id, commentOrigin: 'PERSONA', personaId: i === 0 ? 'pOther' : 'pAuthor', authorId: null })),
    contentOf: new Map(COMMENTS), seat,
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity },
    authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [], firstPostOrdinal,
  })

const SEATS = {
  first: promptOf(inputOf(firstPost(Q_TITLE, Q_BODY))),
  firstPlain: promptOf(inputOf(firstPost(PLAIN_TITLE, PLAIN_BODY))),
  onPost: promptOf(inputOf(followup({ ordinal: 3, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } }, 3))),
  onPostSecond: promptOf(inputOf(followup({ ordinal: 5, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } }, 3))),
  reply: promptOf(inputOf(followup({ ordinal: 4, target: { kind: 'reply', commentId: 'k1', hook: 'other', threadRootId: 'k1' }, speaker: { kind: 'other' } }, 3))),
  author: promptOf(inputOf(followup({ ordinal: 6, target: { kind: 'reply', commentId: 'k1', hook: 'other', threadRootId: 'k1' }, speaker: { kind: 'author', personaId: 'pAuthor' } }, 3))),
} as const
const ALL = Object.entries(SEATS) as [string, { system: string; user: string }][]
const whole = (p: { system: string; user: string }): string => `${p.system}\n${p.user}`

// ─────────────────────────────────────────────────────────
console.log('\n① 지움 — 운영 경로가 조립한 프롬프트 문자열에 옛 지시가 없다(자리 6개)')
// ─────────────────────────────────────────────────────────
{
  const GONE: readonly [string, string][] = [
    ['첫 댓글 방법 금지', '방법을 알려주지 않습니다'],
    ['첫 댓글 판단 금지', '판단하지 않습니다'],
    ['첫 댓글 정보 금지', '묻지 않은 정보를 얹지 않습니다'],
    ['곁에 있는 자리', '곁에 있는 자리'],
    ['추가 댓글 제품 · 업체 · 가게 이름 금지', '특정 제품'],
    ['other 「한 줄로 남긴다」', '한 줄로 남긴다'],
    ['other 「공감으로도 질문으로도 만들지 않는다」', '공감으로도 질문으로도 만들지 않는다'],
    ['other 「그냥 한마디」', '그냥 한마디'],
    ['꼴 줄 「2~4줄」', '2~4줄'],
    ['꼴 줄 「말이 끊기는 자리에서만」', '말이 끊기는 자리에서만 줄을'],
    ['「완성된 문장이 아니어도 괜찮습니다」', '완성된 문장이 아니어도'],
    ['「반듯하게 마무리하려 애쓰지 않습니다」', '반듯하게 마무리하려'],
    ['[기억] 줄', '[기억]'],
    ['기억 없음 문장', NO_MEMORY_NOTE],
    ['「40~60대」', '40~60대'],
    ['영문 게시판 값', '게시판: THIRTIES'],
  ]
  for (const [name, s] of GONE) {
    const hit = ALL.filter(([, p]) => whole(p).includes(s)).map(([k]) => k)
    check(`🔴 ${name} — 0곳`, hit.length === 0, hit.join(','))
  }
  // 첫 댓글 — 들려줄 이야기 없음 절이 일상 경험 절로 바뀌었다
  check('🔴 첫 댓글 — 「들려줄 자기 이야기가 없습니다」 0', !SEATS.first.system.includes('들려줄 자기 이야기가 없습니다'))
  // 글쓴이 답글 — 세 줄이 서로 막던 것
  const au = whole(SEATS.author)
  check('🔴 글쓴이 답글 — 「글에 없는 사실을 새로 더하지 않습니다」 0', !au.includes('글에 없는 사실을 새로 더하지 않습니다'), String(count(au, '글에 없는 사실을 새로 더하지 않습니다')))
  check('🔴 글쓴이 답글 — 「새로 보탤 한 가지」 0', !au.includes('새로 보탤 한 가지'))
  check('🔴 글쓴이 답글 — 「댓글에 직접 답하면 됩니다」 0', !au.includes('댓글에 직접 답하면 됩니다'))
}

// ─────────────────────────────────────────────────────────
console.log('\n② 합침 — 조언 한계 두 줄 · 물음 답 줄 · 일상 경험 · 글쓴이 한 줄')
// ─────────────────────────────────────────────────────────
{
  for (const [k, p] of ALL) {
    check(`조언 한계 두 줄이 정확히 한 번씩 — ${k}`, ADVICE_LIMIT_LINES.every((l) => p.system.split('\n').filter((x) => x === l).length === 1))
  }
  check('조언 한계는 두 줄뿐 — 의학 줄 + 단정 줄', ADVICE_LIMIT_LINES.length === 2
    && ADVICE_LIMIT_LINES[0]!.includes('진단·처방·약 이름·용량') && ADVICE_LIMIT_LINES[1]!.includes('지시하거나 단정하지 않습니다'))
  check('🔴 물음 답 줄 — 묻는 글의 첫 댓글에 붙는다(댓글 ③)', SEATS.first.system.split('\n').includes(ANSWER_QUESTION_CUE_LINE))
  check('물음 답 줄 — 묻지 않는 글의 첫 댓글에는 0', !SEATS.firstPlain.system.includes(ANSWER_QUESTION_CUE_LINE))
  check('물음 답 줄 — 계획의 첫 "글에 답" 자리에는 그대로', SEATS.onPost.system.split('\n').includes(ANSWER_QUESTION_CUE_LINE))
  check('물음 답 줄 — 둘째 "글에 답" · 답글 · 글쓴이 자리에는 0',
    ![SEATS.onPostSecond, SEATS.reply, SEATS.author].some((p) => p.system.includes(ANSWER_QUESTION_CUE_LINE)))
  check('🔴 일상 경험 허용 — 첫 댓글에도(댓글 ③)', SEATS.first.system.includes('가벼운 일상 경험') && SEATS.first.system.includes('자기 이야기로 말해도 됩니다.'))
  check('🔴 첫 댓글 — 카드 사실을 「당신에 대한 사실」로 건넨다', SEATS.first.system.includes('- 40대 · 경기') && SEATS.first.system.includes('- 자녀 2명'))
  check('🔴 첫 댓글 — 갱년기 전이면 자기 일로 말하지 않는다 · 부부 불화 뒷받침 없음', SEATS.first.system.includes('갱년기를 직접 겪은 것처럼 말하지 않습니다')
    && SEATS.first.system.includes('별거 · 이혼을 **자기 일로** 말하지 않습니다'))
  const au = SEATS.author.system
  check('🔴 글쓴이 답글 — 한 줄이 정확히 한 번', au.split('\n').filter((l) => l === AUTHOR_REPLY_LINE).length === 1)
  check('글쓴이 한 줄은 글쓴이 자리에만', ![SEATS.first, SEATS.onPost, SEATS.reply].some((p) => p.system.includes(AUTHOR_REPLY_LINE)))
  // 🔴 판정 0 B1(2026-12-07) — 「그 뒤 소식」 허용 · 「큰 사실」 한정 안에서 사진 속 간식 · 없던 정정을 지어냈다. 두 구절을 지웠다
  check('🔴 글쓴이 답글 — 「그 뒤 소식」을 허락하지 않는다', !au.includes('뒤 소식'))
  check('🔴 글쓴이 답글 — 새 사실 금지를 「큰」 사실로 좁히지 않는다', !au.includes('큰 사실') && au.includes('글에 없던 사실은 새로 만들지 않습니다.'))
  check('남의 댓글에 답글 — 「새로 보탤 한 가지」 줄은 그대로', SEATS.reply.system.includes('새로 보탤 한 가지'))
  check('글쓴이 답글 — user 칸 한 줄에서도 새 사실 금지 구절을 뺐다', SEATS.author.user.includes('[이 글은 당신이 쓴 글입니다 — 글쓴이로서 위 댓글에 답합니다]'))
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 사실 — 사진 없음 · 35세 이상 · 게시판 사람 말')
// ─────────────────────────────────────────────────────────
{
  for (const [k, p] of ALL) check(`사진 없음 한 줄 — ${k}`, p.user.split('\n').filter((l) => l === NO_PHOTO_LINE).length === 1)
  check('사진 줄은 user 칸 · system 칸에는 0', ALL.every(([, p]) => !p.system.includes(NO_PHOTO_LINE)))
  for (const [k, p] of ALL) check(`대상 표현 「35세 이상 여성」 — ${k}`, p.system.split('\n')[0] === '당신은 한국의 35세 이상 여성 커뮤니티에서 활동하는 한 사람입니다.')
  check('게시판 사람 말 — 「게시판: 30대」', ALL.every(([, p]) => p.user.startsWith('게시판: 30대\n')))
  const writable = BOARD_REGISTRY.filter((b) => b.isCommunity)
  check('커뮤니티 게시판 전부 — 사람 말 이름이 영문 값과 다르다', writable.length >= 5 && writable.every((b) => boardLabelOf(b.type) === b.label && (b.label as string) !== b.type),
    writable.map((b) => `${b.type}→${boardLabelOf(b.type)}`).join(' '))
  check('표에 없는 값은 그대로(지어내지 않는다)', boardLabelOf('UNKNOWN_BOARD') === 'UNKNOWN_BOARD')
  // 🔴 발행 재확인은 boardType 으로 대조한다 — 입력 값은 그대로 boardType 이어야 한다
  const fi = inputOf(firstPost(Q_TITLE, Q_BODY))
  check('🔴 입력의 boardLabel 은 boardType 그대로(발행 재확인 값)', fi.post.boardLabel === 'THIRTIES' && followup({ ordinal: 3, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } }, 3).boardLabel === 'THIRTIES')
  const src = (f: string): string => readFileSync(join(here, f), 'utf-8')
  check('🔴 발행 재확인 두 곳이 입력 값(boardType)을 그대로 쓴다',
    src('lib/persona-comment-loop.mts').includes('expectedBoardType: input.post.boardLabel,')
    && src('lib/persona-comment-followup-run.mts').includes('expectedBoardType: input.post.boardLabel,'))
  // 바이트 — 첫 댓글 user 칸 전체
  check('🔴 첫 댓글 user 칸 바이트 — 게시판 · 제목 · 본문 · 사진 줄 · 댓글 없음 · 꼴(기억 줄 없음)',
    SEATS.first.user.split('\n[꼴]\n')[0] === ['게시판: 30대', `제목: ${Q_TITLE}`, '본문:', Q_BODY, '', NO_PHOTO_LINE, '', '[이 글에는 아직 댓글이 없습니다]', ''].join('\n'),
    JSON.stringify(SEATS.first.user.split('\n[꼴]\n')[0]))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 관문 — 답을 버리지 않는다 · 의학 낱말은 보지 않는다 · 단정 · 결합 3개는 그대로')
// ─────────────────────────────────────────────────────────
{
  const fi = inputOf(firstPost(Q_TITLE, Q_BODY))
  const gate = (text: string, input: CommentInput = fi) =>
    checkCommentCandidate(toGateInput({ input, text, sourceTexts: [input.post.title, input.post.bodyDigest], adviceForbidden: true }))
  const out = (text: string, g: string, input?: CommentInput): string | undefined => gate(text, input).gates.find((x) => x.gate === g)?.outcome
  const ANSWER = '방법은 간단해요 소금물에 여덟 시간 정도 절이시면 돼요'
  check('🔴 ⑤ 답하는 말투(방법은 · 하시면 돼요) → pass', out(ANSWER, '⑤') === 'pass', String(out(ANSWER, '⑤')))
  check('🔴 ⑦ 운영 카드가 information 을 금지 역할로 적어도 답을 버리지 않는다', out(ANSWER, '⑦') === 'pass', String(out(ANSWER, '⑦')))
  check('🔴 ⑤ 의학 낱말(병원 가 · 검사 받) → pass(낱말은 보지 않는다 · 12-18)', out('병원 가서 검사 한번 받아 보세요', '⑤') === 'pass', String(out('병원 가서 검사 한번 받아 보세요', '⑤')))
  check('🔴 ⑤ 병원 경험담 → pass', out('저도 작년에 병원 다녀왔는데 괜찮았어요', '⑤') === 'pass', String(out('저도 작년에 병원 다녀왔는데 괜찮았어요', '⑤')))
  check('🔴 ⑤ 단정형(병원 가셔야 합니다) → regenerate', out('병원 가셔야 합니다', '⑤') === 'regenerate', String(out('병원 가셔야 합니다', '⑤')))
  check('⑤ 단정형(하셔야 해요) → regenerate 그대로', out('이건 꼭 하셔야 해요', '⑤') === 'regenerate')
  check('🔴 ③ 2개 결합(병원 · 금액) → pass', checkIdentifyingDetail('한의원에서 3만원 냈어요').status === 'pass')
  check('③ 3개 결합 → regenerate 그대로', checkIdentifyingDetail('가나구 한의원에서 3만원 냈어요').status === 'regenerate')
  check('③ 2개여도 카테고리 코드는 남긴다', checkIdentifyingDetail('한의원에서 3만원 냈어요').detail.includes('2개 결합'))
  const EVERYDAY = '저는 작년에 일곱 시간 절였는데 딱 좋았어요'
  check('🔴 ⑦ 첫 댓글 — 가벼운 일상 경험(1인칭) → pass', out(EVERYDAY, '⑦') === 'pass', String(out(EVERYDAY, '⑦')))
  check('⑦ 첫 댓글 — 근거 없는 의료 자기 주장 → regenerate 그대로', out('저도 작년에 무릎 수술 받고 약 먹었어요', '⑦') === 'regenerate')
  check('⑦ 첫 댓글 — 갱년기 전인 사람의 갱년기 자기 주장 → regenerate 그대로', out('저도 갱년기 와서 요즘 잠을 못 자요', '⑦') === 'regenerate')
  check('🔴 첫 댓글 관문 입력에 일상 경험 사실이 실린다(배선)', toGateInput({ input: fi, text: EVERYDAY, sourceTexts: [] }).everydayExperience?.menopauseExperienced === false)
  // information — 지침이 없다 · 계획이 배정하지 않는다
  const info = buildPrompt({ persona: { ...PERSONA, forbiddenReactionRoles: [] }, post: { title: Q_TITLE, content: Q_BODY, boardLabel: '30대' }, reactionType: 'information', requireReference: false })
  check('information 역할 → REACTION_TYPE_INVALID(지침 없음)', !info.ok && info.blocks.some((b) => b.code === 'REACTION_TYPE_INVALID'))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 그대로 두는 것')
// ─────────────────────────────────────────────────────────
{
  for (const [k, p] of ALL) {
    const s = p.system
    check(`진단 · 처방 · 약 · 용량 · 출처 이름 · 브랜드 금지어 · 원문 옮겨 적기 — ${k}`,
      s.includes('진단·처방·약 이름·용량') && s.includes('어느 카페·사이트에서 봤다는 말을 하지 않습니다.')
      && BRAND_BANNED_WORDS.every((w) => s.includes(w))
      && (k === 'author' ? s.includes('글의 문장을 길게 다시 옮겨 적지는 않습니다') : s.includes(`글의 문장을 ${M3_LEAK_RUN_MIN}자 이상 그대로 옮기지만 않습니다.`)))
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 사진 사실 — 실사진이 든 예약 글은 「있지만 보이지 않는다」 (메인 검토 후 고침)')
// ─────────────────────────────────────────────────────────
{
  const PHOTO_HTML = '<p>오늘 담근 김장이에요. 올해는 배추가 달아요.</p><img src="https://example.invalid/kimchi.jpg" alt="">'
  // 평문 본문 안의 `<img` 글자 — 화면에서 글자로 이스케이프된다. 사진이 아니다
  const IMG_TEXT = '사진은 <img 태그로 넣는다던데 저는 잘 모르겠어요.'
  // 긴 글 — 사진은 잘라 낸 요약(600자) 뒤에만 있다
  const LONG_HTML = `<p>${'배추를 절이고 헹구고 물을 빼는 데만 반나절이 걸렸어요. '.repeat(30)}</p><img src="https://example.invalid/late.jpg" alt="">`
  check('반례 준비 — 긴 글의 사진이 600자 요약 밖에 있다', LONG_HTML.indexOf('<img') > 600 && !LONG_HTML.slice(0, 600).includes('<img'))

  const photoOf = (post: CommentInput['post']): { system: string; user: string } => promptOf(inputOf(post))
  const lineCount = (u: string, line: string): number => u.split('\n').filter((l) => l === line).length

  // 첫 댓글 · 추가 댓글 입력 자리 둘 다 — 사진 든 글
  const first = photoOf({ ...firstPost(Q_TITLE, PHOTO_HTML), ...(hasPostPhoto(PHOTO_HTML) ? { hasPhoto: true as const } : {}) })
  const fu = followupInputPostOf({
    post: { id: 'c3-fu-photo', title: Q_TITLE, content: PHOTO_HTML, boardType: 'THIRTIES', publishedAtMs: FIXTURE_PUBLISHED_AT },
    liveComments: [], contentOf: new Map(), seat: { ordinal: 1, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } },
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity },
    authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [], firstPostOrdinal: 1,
  })
  check('추가 댓글 입력 — 사진 든 글이면 hasPhoto true', fu.hasPhoto === true)
  for (const [k, p] of [['first', first], ['followup', photoOf(fu)]] as const) {
    check(`🔴 사진 든 글 — 「사진이 없습니다」 0 · 「보이지 않습니다」 1 — ${k}`,
      !whole(p).includes('사진이 없습니다') && lineCount(p.user, PHOTO_UNSEEN_LINE) === 1 && count(whole(p), '보이지 않습니다') === 1)
  }

  // 평문 안의 `<img` 글자 — 사진 없음
  check('🔴 평문 안의 `<img` 글자는 사진이 아니다 — 판정 false', hasPostPhoto(IMG_TEXT) === false)
  const fuText = followupInputPostOf({
    post: { id: 'c3-fu-text', title: Q_TITLE, content: IMG_TEXT, boardType: 'THIRTIES', publishedAtMs: FIXTURE_PUBLISHED_AT },
    liveComments: [], contentOf: new Map(), seat: { ordinal: 1, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } },
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity },
    authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [], firstPostOrdinal: 1,
  })
  const pText = photoOf(fuText)
  check('🔴 평문 `<img` 글 — 사진 없음 줄 1 · 보이지 않음 줄 0', fuText.hasPhoto === undefined
    && lineCount(pText.user, NO_PHOTO_LINE) === 1 && !whole(pText).includes(PHOTO_UNSEEN_LINE))

  // 긴 글 — 사진이 요약 뒤에만 있어도 본문 전체로 잰다(추가 댓글 입력 자리)
  const fuLong = followupInputPostOf({
    post: { id: 'c3-fu-long', title: Q_TITLE, content: LONG_HTML, boardType: 'THIRTIES', publishedAtMs: FIXTURE_PUBLISHED_AT },
    liveComments: [], contentOf: new Map(), seat: { ordinal: 1, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } },
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity },
    authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [], firstPostOrdinal: 1,
  })
  check('🔴 긴 글(사진이 요약 뒤) — 추가 댓글 입력 hasPhoto true · 요약에는 <img 없음',
    fuLong.hasPhoto === true && !fuLong.bodyDigest.includes('<img'))

  // 첫 댓글 입력 자리(materializeTargets) — 실제 입력 함수로 같은 세 경우
  const NOW = Date.parse('2026-12-06T00:00:00Z')
  const DAY = 86_400_000
  const postOf = (id: string, content: string): SourcePost => ({
    id, source: 'SYSTEM', title: '오늘 김장 끝냈어요', content,
    boardType: 'THIRTIES', publishAtMs: NOW - DAY, category: 'THIRTIES', sourceSite: null,
    authorPersonaCode: 'P02', authorOperatorWriterId: null, author: null,
    visibility: { status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false },
    comments: [], personaCodesEverOnPost: [], authorBlockedPersonaCodes: [],
  })
  const persona: SourcePersona = {
    code: 'P93', status: 'active',
    identity: PERSONA.identity, voiceCore: PERSONA.voiceCore, voiceVariations: PERSONA.voiceVariations,
    ageBand: PERSONA.ageBand, region: PERSONA.region, lifeStage: PERSONA.lifeStage,
    noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [],
    user: { providerId: null, accountCount: 0 },
    recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
    comments: ['저도 그런 날이 있었어요', '햇살이 좋더라고요', '같이 하면 더 좋아요', '오늘은 좀 쉬려고요', '고생 많으셨어요']
      .map((content, i) => ({ content, createdAtMs: NOW - (i + 1) * 3_600_000 })),
  }
  const firstInputOf = async (content: string): Promise<CommentInput['post'] | undefined> => {
    const m = await materializeTargets({
      source: {
        posts: async () => [postOf('c3-m', content)], personas: async () => [persona],
        openDedupKeys: async () => [], recentRoleCounts: async () => ({}), knownNames: async () => [], personaNames: async () => [], seedUseCount: async () => 1,
        capStates: async () => new Map([[persona.code, { limits: { dailyCap: 99, weeklyCap: 999 }, used: { usedToday: 0, usedWeek: 0 } }]]),
      },
      limit: 5, nowMs: NOW, windowMs: 7 * DAY,
    })
    return m.targets[0]?.target.input.post
  }
  const mPhoto = await firstInputOf(PHOTO_HTML)
  const mText = await firstInputOf(IMG_TEXT)
  const mLong = await firstInputOf(LONG_HTML)
  check('첫 댓글 입력 — 세 글 모두 대상이 만들어진다', mPhoto !== undefined && mText !== undefined && mLong !== undefined)
  check('🔴 첫 댓글 입력 — 사진 든 글 hasPhoto true · 프롬프트 「보이지 않습니다」 1',
    mPhoto?.hasPhoto === true && mPhoto !== undefined && lineCount(photoOf(mPhoto).user, PHOTO_UNSEEN_LINE) === 1)
  check('🔴 첫 댓글 입력 — 평문 `<img` 글은 hasPhoto 없음', mText !== undefined && mText.hasPhoto === undefined)
  check('🔴 첫 댓글 입력 — 긴 글(사진이 요약 뒤)도 hasPhoto true',
    mLong?.hasPhoto === true && mLong !== undefined && !mLong.bodyDigest.includes('<img'))

  // 판정식은 한 벌 — 예약 글 사진 권리 확인도 같은 함수를 쓴다
  const schedSrc = readFileSync(join(here, '..', 'src', 'lib', 'operator-schedule.ts'), 'utf8')
  check('🔴 예약 글 사진 권리 확인이 같은 함수를 쓴다(판정식 두 벌 0)',
    schedSrc.includes('const hasImage = hasPostPhoto(content)') && !schedSrc.includes('/<img\\b/i'))

  // ─────────────────────────────────────────────────────────
  console.log('\n⑦ 본문 요약은 글자만 — 에디터 글(예약 글 · 회원 글)의 태그 · 사진 주소가 모델 입력에 실리지 않는다 (12-06)')
  // ─────────────────────────────────────────────────────────
  const ENT_HTML = '<p>김장 40포기 &amp; 깍두기</p><p><img src="https://example.invalid/a.jpg" alt="배추"></p><p>허리가 끊어질 것 같네요<br>내일은 쉬어요</p>'
  const mEnt = await firstInputOf(ENT_HTML)
  const fuEnt = followupInputPostOf({
    post: { id: 'c3-fu-ent', title: Q_TITLE, content: ENT_HTML, boardType: 'THIRTIES', publishedAtMs: FIXTURE_PUBLISHED_AT },
    liveComments: [], contentOf: new Map(), seat: { ordinal: 1, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } },
    persona: { ageBand: PERSONA.ageBand, region: PERSONA.region, identity: PERSONA.identity },
    authorPersonaId: 'pAuthor', postAuthorId: 'uAuthor', ownPostTitles: [], firstPostOrdinal: 1,
  })
  const tagFree = (s: string | undefined): boolean => s !== undefined && !/<\/?[a-z][^>]*>/i.test(s) && !s.includes('example.invalid')
  for (const [k, d] of [['first', mPhoto?.bodyDigest], ['followup', fu.bodyDigest], ['first-ent', mEnt?.bodyDigest], ['followup-ent', fuEnt.bodyDigest]] as const) {
    check(`🔴 HTML 글 요약에 태그 · 사진 주소 0 — ${k}`, tagFree(d), String(d).slice(0, 80))
  }
  check('🔴 HTML 글 요약 — 사람이 쓴 문장은 남는다 · 엔티티는 풀린다(첫 댓글 · 추가 댓글 같은 값)',
    mEnt?.bodyDigest === '김장 40포기 & 깍두기  허리가 끊어질 것 같네요 내일은 쉬어요' && fuEnt.bodyDigest === mEnt?.bodyDigest, String(mEnt?.bodyDigest))
  check('🔴 HTML 글 — 사진 사실은 그대로(요약을 글자로 바꿔도 hasPhoto 는 본문 전체로)', mEnt?.hasPhoto === true && fuEnt.hasPhoto === true)
  // 평문 글 — 바이트까지 예전과 같다(평문 안의 `<img` 글자도 그대로 남는다)
  check('🔴 평문 글 요약 바이트 그대로 — 첫 댓글 · 추가 댓글', mText?.bodyDigest === IMG_TEXT && fuText.bodyDigest === IMG_TEXT)
  const fuPlain = followup({ ordinal: 3, target: { kind: 'post', hook: 'other' }, speaker: { kind: 'other' } }, 3)
  check('🔴 평문 글 요약 바이트 그대로 — 기존 추가 댓글 fixture', fuPlain.bodyDigest === Q_BODY)

  // 🔴 운영 러너는 `npx tsx` 를 tsconfig 지정 없이 돌린다 — server-only 를 부르는 모듈이 섞이면 회차가 통째로 죽는다
  //    🔴 부모 tsx 는 `--tsconfig tsconfig.ops.json` 을 `TSX_TSCONFIG_PATH` 로 자식에게 물려준다 — 그대로 두면 자식도
  //       server-only shim 을 풀어 이 시험이 늘 통과한다(변이가 살아남아 잡은 죽은 방어 · 12-06). 러너처럼 그 변수 없이 띄운다
  const repo = join(here, '..')
  const runnerEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'TSX_TSCONFIG_PATH'))
  for (const f of ['scripts/lib/persona-comment-targets.ts', 'scripts/lib/persona-comment-followup-run.mts']) {
    const r = spawnSync('npx', ['tsx', '-e', `import('./${f}').then(() => process.exit(0), (e) => { console.error(String(e)); process.exit(3) })`], { cwd: repo, env: runnerEnv, encoding: 'utf-8' })
    check(`🔴 러너 조건(tsconfig 지정 없음)에서 import 된다 — ${f}`, r.status === 0, (r.stderr ?? '').split('\n').find((l) => l.includes('Error')) ?? '')
  }
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail — DB 0 · provider 0 · env 0`)
if (fail > 0) process.exit(1)
