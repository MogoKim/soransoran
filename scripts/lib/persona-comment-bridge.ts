/**
 * `CommentInput` → 기존 생성·Gate 경로 **어댑터** — 🔴 순수 함수
 *
 * 🔴 **왜 어댑터인가.**
 *
 *    새 생성기를 하나 더 만들지 않는다. 프롬프트 정본은 `buildPrompt` 이고
 *    안전 판정 정본은 `checkCommentCandidate`(댓글 관문)다. 둘 다 이미 있고,
 *    둘 다 오래 다듬어진 것들이다. 새로 쓰면 그 다듬음이 통째로 사라진다.
 *
 *    끊겨 있던 것은 생성기가 아니라 **연결**이었다. `persona-comment-input` 이
 *    만든 입력을 실제 생성기가 import 하지 않아, 새 계약이 어디에도 닿지 않았다.
 *    이 파일이 그 자리를 잇는다.
 *
 * 🔴 여기서 새 판정을 만들지 않는다. 모양만 바꾼다 —
 *    판정을 여기 두면 `buildPrompt` 와 이중이 되고, 언젠가 둘이 갈린다.
 */
import type { VoiceReferenceBundle } from '../../src/lib/persona-voice-reference'
import { groundingTextOf } from '../../src/lib/persona-experience-grounding'
import { authorReplyEndingOf, pickCommentForm, type CommentForm } from '../../src/lib/persona-comment-form'
import {
  buildPrompt, extractVoiceMarks,
  type PromptPersona, type PromptPlan, type PromptTargetPost, type RecentVoiceMarks,
} from './persona-prompt'

import { selfFactsOf, type CommentInput } from '../../src/lib/persona-comment-input'
import { hasMenopauseExperience, hasSpouseStrain } from '../../src/lib/persona-life-facts'
import { BOARD_REGISTRY } from '../../src/lib/board-registry'
import { asksQuestion, kstNowLine, kstPostedLine } from '../../src/lib/persona-comment-context'
import type { CandidateInput } from './persona-comment-candidate.mjs'
import type { judgeGateInputs } from '../../src/lib/persona-comment-gate-report'

/** `CommentInput.persona` → `buildPrompt` 가 받는 모양. 🔴 값을 만들지 않는다 */
export function toPromptPersona(input: CommentInput): PromptPersona {
  const p = input.persona
  return {
    code: p.code,
    ageBand: p.ageBand,
    region: p.region,
    lifeStage: p.lifeStage,
    identity: p.identity,
    noGoTopics: p.noGoTopics,
    noGoExpressions: p.noGoExpressions,
    forbiddenReactionRoles: p.forbiddenReactionRoles,
  }
}

/**
 * 🔴 **답하는 댓글을 누가 썼나** (2026-11-29 ③) — 답글 머리에 붙인다. 모르면(`unknown`) 아무것도 붙이지 않는다 —
 *    그래서 `replyToWriter` 가 없는 입력은 옛 판과 바이트가 같다.
 */
const REPLY_WRITER_NOTE: Readonly<Record<'author' | 'other' | 'unknown', string>> = {
  author: ' — 이 글의 글쓴이가 단 댓글입니다',
  other: ' — 글쓴이가 아닌 다른 회원이 단 댓글입니다',
  unknown: '',
}

/**
 * 🔴 **게시판을 사람 말로** (댓글 ③ · 2026-12-06) — 모델은 「게시판: THIRTIES」 가 아니라 「게시판: 30대」 를 받는다.
 *    이름은 게시판 정본 표(`board-registry`)의 것 하나다. 🔴 `CommentInputPost.boardLabel` 값(= boardType)은 바꾸지 않는다 —
 *    발행 재확인(`expectedBoardType`)이 그 값을 boardType 으로 대조한다. 바꾸는 것은 프롬프트에 싣는 글자뿐이다.
 *    표에 없는 값은 그대로 싣는다(지어내지 않는다).
 */
export function boardLabelOf(boardType: string): string {
  return BOARD_REGISTRY.find((b) => b.type === boardType)?.label ?? boardType
}

/**
 * 🔴 **사진 사실 한 줄** (댓글 ③ · 2026-12-06) — 수집해 옮긴 글은 원문 사진을 옮기지 않아 사진이 없다.
 *    이 사실이 입력에 없어서, 모델이 본 것처럼 말하거나(「보기만 해도 신기해요」) 글쓴이가 사진 변명을 지어냈다(W1 감사 (d)).
 *    예약 글처럼 실사진이 든 글(`CommentInputPost.hasPhoto` — 본문 전체를 `hasPostPhoto` 로 잰 값)은 「있지만 보이지 않는다」로 말한다.
 *    규칙이 아니라 사실이다.
 */
export const NO_PHOTO_LINE = '[이 글에는 사진이 없습니다]'
export const PHOTO_UNSEEN_LINE = '[이 글에는 사진이 있습니다 — 당신에게는 사진이 보이지 않습니다]'

/**
 * `CommentInput.post` → `buildPrompt` 가 받는 모양.
 *
 * 🔴 본문 자리에 **요약과 기존 댓글 문맥**을 함께 싣는다. 원문 전문은 싣지 않는다 —
 *    `CommentInputPost.bodyDigest` 가 이미 요약이고, 이 파일은 그것을 늘리지 않는다.
 * 🔴 `[기억]` 줄은 지웠다(댓글 ③ · 2026-12-06). "과거의 일을 지어내지 마세요"가 system 의 "가벼운 일상 경험은 자기 이야기로 말해도 됩니다"와
 *    한 프롬프트 안에서 부딪쳤다. 자기 이야기의 범위는 system 「내 이야기를 할 수 있는 범위」 절 하나가 말한다 — 기억 요약이 있으면 거기 근거(`groundingTextOf`)로 실린다.
 * 🔴 `nowMs` — 회차의 지금 시각(댓글 ②). 있으면 글 칸 맨 위에 「[지금] 12월 4일 금요일 오후 2시쯤」 한 줄. 여기서 시계를 읽지 않는다 —
 *    없으면 옛 판과 바이트가 같다(발행 없는 도구 · 시험).
 * 🔴 P5(2026-12-12) — `nowMs` 와 `CommentInputPost.publishedAtMs` 가 **둘 다** 있으면 그 바로 아래에
 *    「[글] 이 글은 3시간 전(토요일 새벽 1시쯤)에 올라왔습니다」 한 줄(`kstPostedLine`). 하나라도 없으면 옛 판과 바이트가 같다.
 */
export function toPromptPost(input: CommentInput, nowMs?: number): PromptTargetPost {
  const ctx = input.post.existingCommentDigests
  const posted = nowMs === undefined || input.post.publishedAtMs === undefined ? null : kstPostedLine(input.post.publishedAtMs, nowMs)
  const lines = [
    ...(nowMs === undefined ? [] : [kstNowLine(nowMs)]),
    ...(posted === null ? [] : [posted]),
    input.post.bodyDigest,
    '',
    input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE,
    '',
    ctx.length === 0
      ? '[이 글에는 아직 댓글이 없습니다]'
      : `[이미 달린 댓글 ${ctx.length}건의 문맥]\n${ctx.map((c) => `- ${c}`).join('\n')}`,
    // 🔴 추가 댓글만 — 첫 댓글 입력에는 이 칸이 없어 위 줄들과 바이트가 같다
    ...(input.post.replyToDigest === undefined
      ? []
      : ['', `[이 댓글에 이어서 답합니다${REPLY_WRITER_NOTE[input.post.replyToWriter ?? 'unknown']}]\n- ${input.post.replyToDigest}`]),
    // 🔴 글쓴이 답글 자리만 — 본문 바로 곁에서도 한 번 더 말한다(지시는 system 쪽 `seat.ownPost` 절이 정본이다)
    ...(input.post.authorReply === true
      ? ['', '[이 글은 당신이 쓴 글입니다 — 글쓴이로서 위 댓글에 답합니다]']
      // 🔴 글쓴이가 아닌 사람의 답글 자리 — 이 글을 쓴 사람이 따로 있다는 사실(2026-11-29 ③ · 규칙이 아니라 사실)
      : input.post.replyToWriter === undefined ? []
      : ['', '[이 글은 다른 회원(글쓴이)이 쓴 글입니다 — 당신은 글쓴이가 아닙니다]']),
  ]
  return {
    title: input.post.title,
    content: lines.join('\n'),
    boardLabel: boardLabelOf(input.post.boardLabel),
  }
}

/** 프롬프트 「내 이야기를 할 수 있는 범위」 절과 관문 ⑦ 의 일상 경험 판정이 함께 보는 화자 사실 */
export type EverydaySeat = {
  selfFacts: readonly string[]
  menopauseExperienced: boolean
  spouseStrain: boolean
  postPersonaMarks: { openers: readonly string[]; endings: readonly string[] }
}

/**
 * 🔴 **가벼운 일상 경험 허용을 첫 댓글에도** (댓글 ③ · 2026-12-06) — 추가 댓글은 대화 계획의 자리(`threadSeat`)가 사실을 들고 온다.
 *    첫 댓글은 자리가 없어 옛 판은 "들려줄 자기 이야기가 없습니다"였고, 관문 ⑦ 은 1인칭 문장을 모두 근거 없는 경험으로 버렸다(첫 댓글 1인칭 1% · W1 감사).
 *    이제 첫 댓글도 같은 카드 칸에서 같은 사실을 읽는다 — 의학 · 갱년기 · 부부 불화는 그대로 근거가 있어야 한다(`judgeEverydayExperience`).
 *    🔴 프롬프트(`buildPromptFromInput`)와 관문(`toGateInput`)이 이 함수 하나를 본다 — 둘이 갈리면 프롬프트가 허용한 말을 관문이 버린다.
 */
export function everydaySeatOf(input: CommentInput): EverydaySeat {
  const seat = input.post.threadSeat
  if (seat !== undefined) {
    return {
      selfFacts: seat.selfFacts, menopauseExperienced: seat.menopauseExperienced,
      spouseStrain: seat.spouseStrain, postPersonaMarks: seat.postPersonaMarks,
    }
  }
  const p = input.persona
  const id = p.identity !== null && typeof p.identity === 'object' ? (p.identity as { menopauseStatus?: string | null }) : null
  return {
    // 첫 댓글 회차는 자기 글 제목을 읽지 않는다 — 카드 칸만(지어내지 않는다)
    selfFacts: selfFactsOf({ ageBand: p.ageBand, region: p.region, identity: p.identity, ownPostTitles: [] }),
    menopauseExperienced: hasMenopauseExperience(id?.menopauseStatus),
    spouseStrain: hasSpouseStrain(p.identity),
    // 첫 댓글 자리는 Persona 댓글이 0 인 글에만 선다 — 앞 Persona 댓글 표지가 없다
    postPersonaMarks: { openers: [], endings: [] },
  }
}

/**
 * 자기 발화 → `RecentVoiceMarks`. 규칙은 Gate ⑧ 과 같은 `extractVoiceMarks` 하나다.
 *
 * 🔴 **자기 발화가 없으면 빈 표지다** (2026-11-21). 옛 판은 말투 카드의 말버릇을 "최근에 이렇게 시작했습니다" 로 넘겼다 —
 *    쓴 적 없는 말을 썼다고 말하는 것이다. 자기 발화가 없으면 ⑧ 반복 축도 돌지 않으니 막힐 패턴도 없다.
 */
export function toRecentMarks(recentTexts: readonly string[] = []): RecentVoiceMarks {
  if (recentTexts.length > 0) return extractVoiceMarks(recentTexts)
  return { openers: [], endings: [], openerInitials: [], dominant: { endings: [], hooks: [], grams: [] } }
}

/**
 * 🔴 **이 자리의 꼴** — 자리(글 · 순번 — 첫 댓글은 1)마다 꼴 풀에서 하나를 결정적으로 뽑는다(본문은 넘기지 않는다).
 *    프롬프트(`buildPromptFromInput`)와 발행 없는 재생성 도구(`scripts/persona-comment-replay.mts`)가 같은 함수를 쓴다.
 */
export function formForInput(input: CommentInput, formPool: readonly string[]): CommentForm | null {
  const drawn = pickCommentForm({
    pool: formPool,
    postId: input.post.id,
    ordinal: input.post.threadSeat?.ordinal ?? 1,
    experience: input.reactionRole === 'experience',
  })
  // 🔴 글쓴이 답글 자리 — 말투(존댓말 · 반말)는 뽑지 않고 자기 글(본문)에서 가져온다(2026-11-29 ③ · 창업자 11-20 "글 말투는 원문에서").
  //    길이 · 줄 · 끝부호 · 끊김/명사 모양은 그대로 뽑은 꼴이다. 존댓말 글의 글쓴이가 반말로 답하던 것이 여기서 끝난다
  if (drawn === null || input.post.authorReply !== true) return drawn
  return { ...drawn, 말끝: authorReplyEndingOf(drawn.말끝, input.post.bodyDigest) }
}

/**
 * 🔴 **단일 흐름의 이음매.** planner 가 고른 것을 기존 프롬프트 정본으로 넘긴다.
 *
 *    `buildPrompt` 가 막으면 그대로 막힌 채 돌려준다 — 여기서 우회하지 않는다.
 */
export function buildPromptFromInput(
  input: CommentInput,
  recentTexts: readonly string[] = [],
  /**
   * 🔴 **말투 근거** (2026-09-10, Wave E). 없으면 `buildPrompt` 가 막는다 —
   *    여기서 우회하지 않는다. 설정만 보고 창작하는 옛 경로로 돌아가지 않기 위해서다.
   */
  reference?: VoiceReferenceBundle,
  /**
   * 🔴 `formPool` — 꼴 풀(`bundlesForPersonas().formPool`). 자리(글 · 순번 — 첫 댓글은 1)마다 꼴 하나를 결정적으로 뽑는다(본문은 넘기지 않는다).
   *    풀이 비면 꼴이 없고, 근거를 강제하는 경로에서는 `buildPrompt` 가 `FORM_MISSING` 으로 막는다.
   *
   * 🔴 `nowMs` — 회차의 `now`(댓글 ②). 운영 회차(`scripts/persona-comment-loop.mts`)는 첫 댓글 · 추가 댓글 모두 넘긴다.
   *    없으면 [지금] 줄과 그 지시가 없다(옛 판 바이트 그대로).
   */
  opts: { requireReference?: boolean; formPool?: readonly string[]; nowMs?: number } = {},
): PromptPlan {
  const form = formForInput(input, opts.formPool ?? [])
  // 🔴 자리의 사실 — 있는 것만 지시 한 줄씩(`buildPrompt` 의 cues). 물음 답 자리는 첫 댓글(threadSeat 없음) 또는 계획의 첫 "글에 답" 자리(댓글 ③ · 첫 댓글에도)
  const seatOnPost = input.post.threadSeat === undefined || input.post.threadSeat.firstPostSeat === true
  const answerQuestion = seatOnPost && asksQuestion(input.post.title, input.post.bodyDigest)
  const cues = { now: opts.nowMs !== undefined, priorComments: input.post.existingCommentDigests.length > 0, answerQuestion }
  return buildPrompt({
    persona: toPromptPersona(input),
    post: toPromptPost(input, opts.nowMs),
    reactionType: input.reactionRole,
    recentMarks: toRecentMarks(recentTexts),
    reference,
    requireReference: opts.requireReference,
    ...(form === null ? {} : { form }),
    // 🔴 생성과 검증이 **같은 grounding** 을 본다 (P0-1)
    grounding: groundingTextOf({ identity: input.persona.identity, memory: input.memory }),
    // 🔴 화자 사실 — 첫 댓글 · 추가 댓글 모두(댓글 ③). 관문 ⑦ 이 같은 함수(`everydaySeatOf`)를 본다
    seat: { ...everydaySeatOf(input), reply: input.post.replyToDigest !== undefined, ownPost: input.post.authorReply === true },
    ...(cues.now || cues.priorComments || cues.answerQuestion ? { cues } : {}),
  })
}

/**
 * 생성 결과 → 관문 입력.
 *
 * 🔴 **입력을 빠뜨리면 관문이 돌지 않는다.** 그런데 `checkCommentCandidate` 는
 *    입력과 무관하게 관문마다 1개를 돌려주므로, 빠뜨린 쪽은 `notRun` 인 채로
 *    개수가 채워지고 겉보기에는 "관문 통과" 가 된다.
 *    첫 판이 정확히 그랬다 — `knownNames` · `identity` · `noGoTopics` · `priorTexts` 를 하나도 넘기지 않았다.
 *
 * 🔴 그래서 여기서 **CommentInput 이 이미 들고 있는 것은 자동으로 잇는다** —
 *    identity · No-Go · forbiddenRoles 는 호출부가 다시 넘길 필요가 없다.
 *    호출부가 넘겨야 하는 것은 그 밖에서 오는 것들뿐이다(회원 · Persona 표시명 · 이전 발화).
 *
 * 🔴 `sourceTexts` 는 **파일에 저장하지 않고 런타임에 다시 읽는다**(기존 계약).
 * 🔴 `knownNames` · `personaNames` 는 `undefined` 와 `[]` 를 구별해 넘긴다 —
 *    빈 배열은 "조회했는데 없었다", `undefined` 는 "조회하지 않았다" 다.
 */
export function toGateInput(args: {
  input: CommentInput
  text: string
  /** 대상 글 원문·기존 댓글 — 🔴 유출 대조용. 저장하지 않는다 */
  sourceTexts: readonly string[]
  /** ⑥-A 실회원 표시명. 🔴 조회하지 않았으면 넘기지 않는다(빈 배열과 다르다) */
  knownNames?: readonly string[]
  /** ⑥-A Persona 계정 표시명. 🔴 같은 계약 — 조회하지 않았으면 넘기지 않는다 */
  personaNames?: readonly string[]
  /** ⑧ 같은 persona 의 이전 발화 — 운영은 삭제되지 않은 공개 댓글 전체(반복 축은 후보 귀속 판정이라 영구 잠금이 없다) */
  priorTexts?: readonly string[]
  /** ⑧ seed 재사용 횟수 — 전체 단위 */
  seedUseCount?: number
  /** 조언이 금지된 글 유형인가 */
  adviceForbidden?: boolean
  /** 출처가 카페 운영/공지 문맥인가 — 🔴 아니면 false 를 명시한다. 없으면 ⑨ 가 notRun 이다 */
  sourceIsCafeOperational?: boolean
}): CandidateInput {
  const p = args.input.persona
  const post = args.input.post
  /**
   * 🔴 **글쓴이가 자기 글에 답하는 자리** — 그 글은 남의 글이 아니라 이 사람이 한 말이다.
   *    · ⑦ 자기 경험 근거: 자기 글에 쓴 사실은 다시 말할 수 있다
   *    ① 유출 대조(`sourceTexts`)는 줄이지 않는다 — 자기 글이라도 문장을 통째로 옮기면 걸린다.
   */
  const ownPost = post.authorReply === true
  const everyday = everydaySeatOf(args.input)
  const baseGrounding = groundingTextOf({ identity: p.identity, memory: args.input.memory })
  return {
    personaCode: args.input.personaCode,
    text: args.text,
    sourceTexts: args.sourceTexts,
    ...(args.knownNames === undefined ? {} : { knownNames: args.knownNames }),
    ...(args.personaNames === undefined ? {} : { personaNames: args.personaNames }),
    // 🔴 CommentInput 이 들고 있는 것은 자동으로 잇는다 — 호출부가 잊을 자리를 없앤다
    forbiddenRoles: p.forbiddenReactionRoles,
    identity: (p.identity ?? null) as CandidateInput['identity'],
    /**
     * 🔴 **생성 계획과 후보 검증이 같은 grounding 을 본다** (2026-09-10, P0-1).
     *    호출부가 따로 넘기지 않아도 이어지게 한다 — 잊을 자리를 없앤다.
     */
    personaGrounding: ownPost ? [baseGrounding, post.title, post.bodyDigest].filter((t) => t.trim() !== '').join(' ') : baseGrounding,
    // 🔴 첫 댓글 · 추가 댓글 모두 일상 경험 판정(댓글 ③) — 프롬프트와 같은 화자 사실(`everydaySeatOf`)
    everydayExperience: { menopauseExperienced: everyday.menopauseExperienced, spouseStrain: everyday.spouseStrain },
    noGoTopics: p.noGoTopics,
    noGoExpressions: p.noGoExpressions,
    ...(args.priorTexts === undefined ? {} : { priorTexts: args.priorTexts }),
    ...(args.seedUseCount === undefined ? {} : { seedUseCount: args.seedUseCount }),
    ...(args.adviceForbidden === undefined ? {} : { adviceForbidden: args.adviceForbidden }),
    ...(args.sourceIsCafeOperational === undefined
      ? {}
      : { sourceIsCafeOperational: args.sourceIsCafeOperational }),
  }
}

/** 🔴 `toGateInput` 이 실제로 무엇을 채웠는지 — `judgeGateInputs` 에 그대로 넘긴다 */
export function describeGateInput(gi: CandidateInput): Parameters<typeof judgeGateInputs>[0] {
  return {
    knownNames: gi.knownNames,
    personaNames: gi.personaNames,
    identity: gi.identity,
    noGoTopics: gi.noGoTopics,
    noGoExpressions: gi.noGoExpressions,
    priorTexts: gi.priorTexts,
    sourceTexts: gi.sourceTexts,
    forbiddenRoles: gi.forbiddenRoles,
    adviceForbidden: gi.adviceForbidden,
    sourceIsCafeOperational: gi.sourceIsCafeOperational,
  }
}
