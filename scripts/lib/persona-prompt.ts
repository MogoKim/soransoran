/**
 * 페르소나 댓글 생성 프롬프트 — 🔴 순수 함수. LLM · DB · 파일 IO · 네트워크 없음
 *
 * 정본: docs/operations/2026-08-30-persona-architecture-design.md §1~§10
 *       docs/operations/2026-08-30-persona-safety-originality-gate-design.md
 *
 * 🔴 이 파일은 **부르지 않는다.** 프롬프트 문자열을 만들고, 응답을 파싱하고,
 *    저장 레코드를 만드는 것까지다. 호출은 persona-comment-generate.mts 가 하고,
 *    실제 API 는 voice-m3-provider.mts 하나만 부른다(이 저장소의 단일 유료 경로).
 *
 * 🔴 **원문 저장 금지 계약**
 *    대상 글 본문(post.content)은 프롬프트에 실려 나가지만 **어디에도 저장되지 않는다.**
 *      · toCandidateRecord 가 만드는 레코드에는 personaCode · text 뿐이다.
 *        sourceTexts 를 담을 자리가 **타입에 없다** — 실수로 넣을 수 없다.
 *      · assertNoStoredSource 가 저장 직전에 실측으로 한 번 더 막는다.
 *    이유: Gate ① 이 20자 유출을 잡지만, 그건 후보 본문 대 원문의 대조다.
 *    레코드에 원문을 통째로 얹으면 Gate 가 볼 일도 없이 DB 에 남는다.
 *
 * 🔴 프롬프트 금칙어는 Gate ⑤ 와 **같은 상수**를 쓴다.
 *    Gate 파일이 직접 적어 뒀다 — *"갈래 1 실패 → 프롬프트에서 호칭 지침을 고친다 /
 *    갈래 2 실패 → 프롬프트에서 어휘를 막는다"*. 두 곳에 각각 적으면
 *    한쪽만 바뀌는 날이 오고, 그날부터 Gate 는 자기가 막는 것을 프롬프트가 시킨다.
 */
import { BRAND_BANNED_WORDS } from '../../src/lib/content-guard'
import { promptNoGoExpressions } from '../../src/lib/persona-no-go'
import { TARGET_DESCRIPTOR_TERMS } from './voice-style-signals.mjs'
import { M3_LEAK_RUN_MIN } from './voice-m3-contract.mjs'
import { MIN_COMMENT_LENGTH, MAX_COMMENT_LENGTH } from '../../src/lib/comment-policy'
import type { VoiceReferenceBundle } from '../../src/lib/persona-voice-reference'
import type { CommentForm } from '../../src/lib/persona-comment-form'

/** 반응 유형 — voice-comment-signals 의 ReactionType 과 같은 값이다 */
/**
 * 🔴 어휘 정본은 `src/lib/persona-reaction-roles.ts` 로 올렸다 (2026-09-09).
 *
 *    댓글 분산 planner 가 `share` 를 배정하고 생성기가 그것을 거부하는 일이 있었다 —
 *    계획과 생성이 다른 낱말을 쓰고 있었다. 어휘가 두 곳에 있으면 언젠가 갈린다.
 *    여기서는 다시 내보내기만 한다. 값을 여기 다시 적지 않는다.
 */
export { REACTION_TYPES, isReactionType, type ReactionType } from '../../src/lib/persona-reaction-roles'
import { isReactionType, type ReactionType } from '../../src/lib/persona-reaction-roles'
import {
  dominantRepeatMarks, endingOf, hookOf, type DominantRepeatMarks,
} from '../../src/lib/persona-voice-repeat'

/**
 * 사람 말로 옮긴 반응 지침. 🔴 모델에게 코드값을 그대로 주지 않는다
 *
 * 🔴 `information` 은 지침이 없다(댓글 ③ · 2026-12-06). 첫 댓글 · 추가 댓글 어느 계획도 그 역할을 배정하지 않는다
 *    (`COMMENT_REACTION_ROLES` · `FOLLOWUP_REACTION_ROLES`). 지침이 없는 역할로 부르면 `buildPrompt` 가 `REACTION_TYPE_INVALID` 로 돌려준다.
 */
export type GuidedReactionType = Exclude<ReactionType, 'information'>
const REACTION_GUIDE: Record<GuidedReactionType, string> = {
  /**
   * 🔴 **"나도 비슷했다" 를 지웠다** (2026-09-10, 창업자 판정 A).
   *    그 한 줄이 **자기 경험을 요구**했다. 겪은 일이 없는 Persona 는
   *    시키는 대로 하려고 없는 경험을 만들었다(7/18).
   *    공감은 상대의 일에 마음을 두는 것이지 내 일을 꺼내는 것이 아니다.
   */
  empathy: '공감. 그 마음이 어떨지에 머문다. 내 이야기를 꺼내지 않아도 된다. 해결책을 주지 않는다.',
  /** 🔴 정말 물을 것이 있을 때만 쓴다 — 없으면 질문을 지어내지 않는다 */
  question: '되묻기. **정말 궁금한 것이 있을 때만** 하나 묻는다.'
    + ' 물을 것이 없으면 묻지 말고 한마디만 남긴다. 취조하듯 여러 개 묻지 않는다.',
  rebuttal: '조심스러운 다른 생각. 상대를 가르치지 않고 "저는 이랬어요" 로 둔다.',
  experience: '경험 공유. 내 이야기 한 토막만. 교훈으로 끝내지 않는다.',
  /**
   * 🔴 **기본 역할이다** (실측: 실제 댓글의 81.3%).
   *    `other` 는 분류기(`classifyReaction`)에 아무것도 안 걸린 **나머지**다 — "한마디"가 아니다. 실제 other 댓글에는
   *    답 · 경험 · 의견이 다 들어 있다(1인칭 22% · 숫자 12% · 여러 줄 28%). 길이 · 줄은 꼴이 정한다(댓글 ③ · 2026-12-06).
   */
  other: '읽고 든 생각을 말한다.',
}
const isGuidedReaction = (v: string): v is GuidedReactionType => Object.hasOwn(REACTION_GUIDE, v)

/** 응답 상한. 500자 댓글 + JSON 껍데기에 넉넉한 값 */
export const MAX_OUTPUT_TOKENS = 800

/**
 * 🔴 **길이 · 줄 · 말끝 종류는 자리마다 뽑은 실제 댓글 하나의 꼴이 정한다** (2026-11-21).
 *
 *    옛 판은 길이를 말로 시켰다 — 고정 120자, 그다음 참고 댓글 분포, 그다음 "한 줄 · 한두 문장 · 서너 문장" 셋.
 *    끝 모양 · 문장부호는 모델 기본값(반듯한 "~요.")으로 갔다. 실제 댓글 879개와 운영 댓글 219개를 대 보면
 *    20자 이하 15% 대 6% · 마침표 끝 18% 대 35% 였다. 이제 `persona-comment-form` 이 잰 꼴 값만 건넨다(그 댓글 본문은 건네지 않는다).
 *    `MAX_COMMENT_LENGTH` 는 운영 절대 상한일 뿐 목표가 아니다(`parseCandidate`).
 */

/**
 * 🔴 상투적 위로 — 프롬프트에서 이름을 대고 막는다 (2026-09-01).
 *
 * 이 목록은 Gate 가 잡는 것이 아니라 **AI 티 태그(OVER_EMPATHY·TONE_REPEAT)가
 * 반복해서 가리킨 자리**다.
 *
 * 🔴 **이것만 남긴 이유** (2026-09-10 재검증). 다른 금지는 실제 댓글과 어긋나 지웠지만,
 *    이 여덟은 실측 사용률이 0~0.70% 다 — 사람도 거의 쓰지 않는다.
 *    막아도 사람의 분포를 깎지 않는다. **근거가 있는 금지만 남긴다.**
 */
export const CLICHE_COMFORT_PHRASES: readonly string[] = [
  '힘내세요',
  '고생 많으셨어요',
  '고생하셨어요',
  '토닥토닥',
  '응원할게요',
  '다 지나갑니다',
  '건강 챙기세요',
  '푹 쉬세요',
]

/**
 * 🔴 **첫 어절·첫 글자 회피 규칙을 없앴다** (2026-09-10, Wave E 정정).
 *
 *    옛 판은 `저도 · 맞아요 · 그러게요 · 어머 · 아이고 · 와` 로 시작하지 못하게 했고,
 *    나중에는 **첫 글자**(`저 맞 그 어 아 와`)까지 막았다.
 *    실측: 실제 사람 댓글의 **19.2%가 그 글자로 시작한다**(`저도` 만 3.51%).
 *    사람이 가장 많이 쓰는 자리를 막으니 모델은 **남은 자리**로 밀려났고,
 *    그 자리가 하필 아래의 "생활 장면" 이었다.
 *
 *    🔴 **금지를 다른 금지로 바꾸지 않는다.** 자리를 비우고 참고 댓글로 채운다.
 *
 * 🔴 `OPENER_STYLE_EXAMPLES`(`설거지하다 말고` · `창밖 보다가` · `커피 식는 줄도 모르고`)도
 *    함께 지웠다. 실측: 그런 식으로 여는 실제 댓글은 1,566건 중 **0건**이다.
 *    존재하지 않는 패턴을 예시로 주고 있었다 —
 *    창업자 채점 메모의 *"빨래 개다 말고 문득 생각나서 ← 이딴 거 왜 있는 거야"* 가 그 결과다.
 */

/**
 * 🔴 최근 발화에서 뽑은 말투 표지 (2026-09-01, A안).
 *
 * ⑧ 은 이 페르소나의 **이전 발화와 비교**해 말끝·시작어절 반복을 잡는다.
 * 그런데 모델은 자기가 예전에 뭘 썼는지 모른다 — "다르게 써라" 만으로는
 * 하필 같은 말끝을 고르면 그대로 걸린다(#10 시작어절 50%, 임계 35%).
 *
 * 🔴 **본문을 넣지 않는다.** 첫 어절과 말끝 3글자만 넣는다.
 *    본문을 넣으면 그것이 곧 이전 생성물의 재유입이고, 모델이 그걸 참고해
 *    비슷하게 쓰기 시작한다 — 막으려던 것을 부추기게 된다.
 */
export type RecentVoiceMarks = {
  /** 첫 어절 */
  openers: readonly string[]
  /** 말끝 3글자 */
  endings: readonly string[]
  /**
   * 🔴 첫 **글자**별 등장 횟수, 많은 순 (2026-09-01).
   *
   * openers 는 중복을 지우고 최근 것만 잘라 낸다 — 그 과정에서 "몇 번 썼는가" 가
   * 사라진다. 네 번 반복한 글자와 한 번 쓴 글자가 목록에서 나란히 서면
   * 모델에게는 둘이 같아 보인다. Gate ⑧ 이 세는 것은 최빈값이므로,
   * **빈도는 지우기 전에 따로 남긴다.**
   */
  openerInitials: readonly OpenerInitialCount[]
  /**
   * 🔴 **다시 쓰면 Gate ⑧ 이 막는 패턴** (2026-11-07) — `dominantRepeatMarks` 그대로다(같은 추출 · 같은 임계 · 같은 표본).
   *    최근 목록(`openers` · `endings`)은 중복을 지우고 뒤에서 자르므로 오래된 우세 패턴이 빠질 수 있고,
   *    3-gram 은 아예 실리지 않았다. 그래서 막히는 것만 따로 정확히 넘긴다. 표본이 모자라면 비어 있다.
   */
  dominant: DominantRepeatMarks
}

export type OpenerInitialCount = { initial: string; count: number }

/**
 * 🔴 추출 규칙은 Gate ⑧ 과 **같은 함수**다(`src/lib/persona-voice-repeat`).
 *    두 규칙이 갈리면 "피하라고 준 말"과 "잡히는 말"이 달라져 아무 효과가 없다 — 그래서 사본을 두지 않는다.
 */

/** 프롬프트에 실을 최대 개수 — 너무 많으면 지시가 아니라 목록이 된다 */
export const MAX_RECENT_MARKS = 6

export function extractVoiceMarks(texts: readonly string[]): RecentVoiceMarks {
  const openers: string[] = []
  const endings: string[] = []
  /** 🔴 중복을 지우기 **전에** 센다. 지운 뒤에 세면 전부 1 이 된다 */
  const initialCount = new Map<string, number>()
  for (const raw of texts) {
    const t = (raw ?? '').trim()
    if (t === '') continue
    const h = hookOf(t)
    const e = endingOf(t)
    if (h !== '') {
      if (!openers.includes(h)) openers.push(h)
      const first = [...h][0]
      if (first !== undefined) initialCount.set(first, (initialCount.get(first) ?? 0) + 1)
    }
    if (e !== '' && !endings.includes(e)) endings.push(e)
  }
  // 🔴 최근 것이 뒤에 오므로 뒤에서 잘라 낸다 — 오래된 말투보다 최근 말투가 중요하다
  return {
    openers: openers.slice(-MAX_RECENT_MARKS),
    endings: endings.slice(-MAX_RECENT_MARKS),
    dominant: dominantRepeatMarks(texts),
    // 🔴 빈도는 자르지 않는다. 잘라 내면 최빈값이 목록 밖으로 밀려날 수 있고,
    //    그러면 Gate ⑧ 이 잡는 바로 그 글자를 프롬프트가 말하지 못한다.
    //    많은 순 · 같으면 글자순 — 순서를 고정해야 fixture 가 잠글 수 있다
    openerInitials: [...initialCount.entries()]
      .map(([initial, count]) => ({ initial, count }))
      .sort((a, b) => b.count - a.count || a.initial.localeCompare(b.initial)),
  }
}

/**
 * Persona 행에서 프롬프트에 필요한 것만. 🔴 userId · nickname 을 받지 않는다
 * 🔴 말투 카드(voiceCore · voiceVariations)는 받지 않는다 — 말버릇은 그 사람에게 배정된 실제 댓글(reference)이 전한다.
 *    카드가 비었는지는 입력 단계(`buildCommentInput` 의 PERSONA_VOICE_MISSING)가 본다.
 */
export type PromptPersona = {
  code: string
  ageBand: string | null
  region: string | null
  lifeStage: string | null
  /** Json — 7층 구조 §1. 있는 그대로 요약해 넣는다 */
  identity: unknown
  noGoTopics: readonly string[]
  noGoExpressions: readonly string[]
  forbiddenReactionRoles: readonly string[]
}

/** 대상 글 — 🔴 저장되지 않는다. 프롬프트에만 실린다 */
export type PromptTargetPost = {
  title: string
  content: string
  boardLabel: string
}

export type PromptBlockCode =
  | 'REACTION_TYPE_INVALID'
  | 'REACTION_ROLE_FORBIDDEN'
  | 'POST_TITLE_EMPTY'
  | 'POST_CONTENT_EMPTY'
  | 'REFERENCE_MISSING'
  | 'FORM_MISSING'

export type PromptBlock = { code: PromptBlockCode; message: string }

export type BuiltPrompt = {
  systemPrompt: string
  userPayload: string
  maxOutputTokens: number
}

export type PromptPlan =
  | { ok: true; prompt: BuiltPrompt; blocks: [] }
  | { ok: false; blocks: PromptBlock[] }

/** Json 을 프롬프트에 넣을 수 있는 짧은 문자열로. 🔴 없으면 '(없음)' 이지 빈 문자열이 아니다 */
function jsonBrief(v: unknown): string {
  if (v === null || v === undefined) return '(없음)'
  if (typeof v === 'string') return v.trim() === '' ? '(없음)' : v
  try {
    const s = JSON.stringify(v)
    return s === '{}' || s === '[]' || s === 'null' ? '(없음)' : s
  } catch {
    return '(읽을 수 없음)'
  }
}

const listOr = (xs: readonly string[], fallback: string): string =>
  xs.length === 0 ? fallback : xs.join(' · ')

/**
 * 🔴 꼴 절 — 값은 userPayload 의 JSON(`꼴`)에 실린다. 규칙보다 먼저, 말버릇 절 바로 아래에 둔다.
 *    🔴 꼴은 글자가 아니라 종류다(말끝 넷 · 한 줄/여러 줄) — 끝 3글자 · 줄 수를 글자 그대로 맞추게 하자 어색한 문장이 나왔다(11-21 실측).
 */
export const COMMENT_FORM_LINES: readonly string[] = [
  '## 🔴 이번 댓글의 꼴',
  '아래 [꼴]은 실제 댓글 하나에서 잰 값입니다. 이번 댓글은 그 꼴로 씁니다.',
  '- 길이: [꼴].글자수 안팎(±20%)으로 씁니다. 줄이지도 늘리지도 않습니다.',
  '- 줄: [꼴].줄 이 "한 줄"이면 줄을 바꾸지 않습니다. "여러 줄"이면 문장이 끝난 자리에서만 줄을 바꿉니다.',
  '- 말끝: [꼴].말끝 이 "요"면 "…요/…죠"로, "니다"면 "…니다/…습니다"로, "다"면 "…네/…다/…음/…지" 가운데 자연스러운 것으로, "명사"면 낱말로 끝냅니다.',
  '  "끊김"이면 **할 말은 다 하고** 끝만 흐립니다("…는데.." · "…싶어서요" 처럼). 할 말이 빠진 반 토막 문장으로 끝내지 않습니다.',
  '  뜻이 어색해지면 말끝은 따르지 않아도 됩니다.',
  '- 문장부호: [꼴].끝부호 는 **댓글 맨 끝 한 곳**의 모양입니다 — 줄마다 붙이지 않습니다. 물음표는 정말 묻는 문장에만 씁니다. 마침표가 없으면 찍지 않습니다.',
  '- ㅋㅋ · ㅎㅎ · ^^ 는 [꼴].이모티콘이 있고 **글이 가벼운 이야기일 때만** 씁니다. 아프거나 속상한 글에는 쓰지 않습니다(ㅠㅠ 는 됩니다). 없는 오타를 일부러 만들지 않습니다.',
]

/**
 * 🔴 **자리의 사실에 붙는 지시 셋** (댓글 ② · 2026-12-05) — 사실이 있을 때만 싣는다. 없으면 프롬프트가 한 글자도 바뀌지 않는다.
 *    사실은 부르는 쪽(`buildPromptFromInput`)이 만든다 — 지금 시각(`kstNowLine`) · 앞 댓글 · 글의 물음(`asksQuestion` · 계획의 첫 "글에 답" 자리).
 *    막는 규칙이 아니라 무엇을 말할지에 대한 지시다(관문 · 차단 코드 추가 0).
 */
export const NOW_CUE_LINE = '[지금]과 맞지 않는 시간 말(낮인데 밤 인사 · 새벽인데 점심 이야기)은 쓰지 않습니다. 글 속 시간은 글쓴이의 시간이라 그대로 받아도 됩니다.'
export const PRIOR_COMMENTS_CUE_LINE = '앞 댓글과 같은 말을 되풀이하지 않고, 다른 점 하나(내 경험 · 다른 각도 · 덧붙임)를 더합니다.'
export const ANSWER_QUESTION_CUE_LINE = '글쓴이가 묻고 있습니다. 아는 만큼 · 겪은 만큼 그 물음에 직접 답합니다(모르면 겪은 비슷한 일).'

/**
 * 🔴 **조언 한계 — 첫 댓글 · 추가 댓글이 같은 두 줄** (댓글 ③ · 2026-12-06).
 *    옛 판은 첫 댓글에 "방법을 알려주지 않습니다 · 판단하지 않습니다 · 묻지 않은 정보… 곁에 있는 자리",
 *    추가 댓글에 "특정 제품 · 업체 · 가게 이름을 권하지 않습니다"를 따로 두었다. 노출이 가장 많은 첫 댓글이 가장 엄했고,
 *    질문 글에 답할 길이 "구체를 빼는 것" 하나만 남았다(12-05 표본 · W1 감사). 의학 줄과 단정 줄만 남긴다.
 */
export const ADVICE_LIMIT_LINES: readonly string[] = [
  '- 진단·처방·약 이름·용량·시술·검사 수치를 말하지 않습니다. 병원에 가라 마라도 정하지 않습니다.',
  '- 지시하거나 단정하지 않습니다("~하셔야 해요" · "~하는 게 낫습니다"). 아픈 몸을 어떻게 하라고 말하지 않습니다.',
]

/**
 * 🔴 **글쓴이 답글 — 한 줄** (댓글 ③ · 2026-12-06). 옛 판은 세 줄이 서로 막았다 — "글에 없는 사실을 새로 더하지 않습니다" ·
 *    "새로 보탤 한 가지만 적습니다" · "답하는 댓글의 낱말을 되받아 쓰지 않습니다". 남는 것이 감정 되풀이뿐이었고,
 *    정보가 모자라면 지어냈다(W1 감사 (e) · (d)).
 *    🔴 2026-12-07(판정 0 B1) — 「그 뒤 소식」 허용과 「큰 사실(병 · 가족 · 사건)」 한정을 지웠다. 그 두 구절 안에서
 *    사진 속 간식(「편의점 롤케이크」)과 원문에 없던 정정(「단위를 잘못 적었다」)이 나왔다. 할 수 있는 것 둘과 「글에 없던 사실은 만들지 않는다」만 남긴다.
 */
export const AUTHOR_REPLY_LINE = '글쓴이로서 고마움 · 되묻기 가운데 하나로 답합니다. 글에 없던 사실은 새로 만들지 않습니다.'

/**
 * 🔴 **정체를 묻는 말에는 답하지 않는다** (2026-12-12 창업자 결정 · C-1) — 답글 자리에만 붙는다.
 *    지어낸 부인을 만들지 않는다. 빈 댓글은 길이 하한(`parseCandidate` TOO_SHORT)에 걸려 적재 0 이다 — 답 자리를 쓰지 않고 넘어간다.
 */
export const IDENTITY_QUESTION_LINE = '🔴 답하는 댓글이 당신이 AI 인지 · 사람인지 묻는 말이면 그 말에는 답하지 않습니다 — {"comment": ""} 만 출력합니다.'

/**
 * 프롬프트를 만든다.
 *
 * 🔴 막을 것은 여기서 막는다 — 금지 역할로 생성을 요청하면 Gate ⑦ 이 뒤에서 잡지만,
 *    돈을 쓰고 나서 잡는 것과 쓰기 전에 막는 것은 다르다.
 */
export function buildPrompt(input: {
  persona: PromptPersona
  post: PromptTargetPost
  reactionType: string
  /** 🔴 최근 발화의 첫 어절·말끝만. 본문은 받지 않는다 (A안) */
  recentMarks?: RecentVoiceMarks
  /**
   * 🔴 **말투 근거 — 규칙보다 이것이 먼저다** (2026-09-10, Wave E).
   *    없으면 옛 방식(설정만 보고 창작)으로 돌아간다. 그래서 없으면 막는다.
   */
  reference?: VoiceReferenceBundle
  /** 🔴 기본은 강제다. 끄는 쪽이 명시해야 한다 */
  requireReference?: boolean
  /**
   * 🔴 **Persona 가 실제로 들고 있는 사실** (memory · identity) — P0-1.
   *    비어 있으면 프롬프트가 "자기 이야기를 지어내지 마라" 로 바뀐다.
   *    🔴 참고 댓글은 여기 들어가지 않는다.
   */
  grounding?: string
  /**
   * 🔴 **이번 자리의 꼴** — 실제 댓글 하나에서 잰 값(`pickCommentForm`). 그 댓글 본문은 받지 않는다. 첫 댓글에도 있다.
   *    `requireReference` 가 꺼지지 않았는데 없으면 막는다 — 꼴 없이 쓰면 다시 반듯한 "~요." 로 돌아간다.
   */
  form?: CommentForm
  /**
   * 🔴 **이 자리의 화자 사실** — 운영 경로(`buildPromptFromInput`)는 첫 댓글 · 추가 댓글 모두 넘긴다(댓글 ③ · 2026-12-06 부터 첫 댓글도).
   *    가벼운 일상 경험을 자기 이야기로 말하게 하고, 이 글의 앞 Persona 댓글 표지를 건넨다. 무거운 사실은 그대로 막는다.
   *    관문 ⑦ 의 `everydayExperience` 와 같은 사실이다(`everydaySeatOf`) — 프롬프트가 허용한 것을 관문이 버리지 않게.
   */
  seat?: {
    selfFacts: readonly string[]; menopauseExperienced: boolean; spouseStrain: boolean; reply: boolean
    /** 이 글의 앞 Persona 댓글 첫 어절 · 말끝 3자 — 표지만(`postPersonaMarksOf`) */
    postPersonaMarks: { openers: readonly string[]; endings: readonly string[] }
    /**
     * 🔴 글쓴이가 **자기 글**에 답하는 자리. 관문은 자기 글을 그 사람의 근거로 본다(`toGateInput`) — 프롬프트도 같은 것을 말해야 한다.
     *    안 그러면 모델이 자기 글을 남의 글("윗글")로 읽고 자기 일을 "…대요" 같은 전해 듣는 말로 옮긴다.
     */
    ownPost: boolean
  }
  /**
   * 🔴 **자리의 사실** (댓글 ②) — 있는 것만 지시 한 줄씩. 칸이 없거나 셋 다 false 면 옛 프롬프트와 바이트가 같다.
   *    now: 글 칸 맨 위에 [지금] 줄이 있다 · priorComments: 앞 댓글이 하나 이상 있다 · answerQuestion: 글이 묻고 이 자리가 계획의 첫 "글에 답" 자리다
   */
  cues?: { now: boolean; priorComments: boolean; answerQuestion: boolean }
}): PromptPlan {
  const blocks: PromptBlock[] = []
  const { persona, post } = input

  if (!isReactionType(input.reactionType) || !isGuidedReaction(input.reactionType)) {
    blocks.push({
      code: 'REACTION_TYPE_INVALID',
      message: `알 수 없는 반응 유형: ${input.reactionType} (${Object.keys(REACTION_GUIDE).join(' · ')})`,
    })
  } else if (persona.forbiddenReactionRoles.includes(input.reactionType)) {
    // 🔴 이 페르소나가 맡지 않기로 한 역할이다. 만들지 않는다
    blocks.push({
      code: 'REACTION_ROLE_FORBIDDEN',
      message: `${persona.code} 는 ${input.reactionType} 역할을 맡지 않습니다`,
    })
  }

  if (post.title.trim() === '') {
    blocks.push({ code: 'POST_TITLE_EMPTY', message: '대상 글 제목이 비어 있습니다' })
  }
  if (post.content.trim() === '') {
    blocks.push({ code: 'POST_CONTENT_EMPTY', message: '대상 글 본문이 비어 있습니다' })
  }
  /**
   * 🔴 **말투 근거 없이 만들지 않는다** (2026-09-10).
   *    근거를 빼면 모델은 추상적인 설정만 보고 그럴듯한 문장을 창작한다 —
   *    그것이 `20260909-181515` 회차에서 20건이 서로 비슷했던 이유다.
   *    `requireReference: false` 는 근거 자산이 없는 곳(단위 시험)에서만 쓴다.
   */
  if (input.requireReference !== false
    && (input.reference === undefined || input.reference.comments.length === 0)) {
    blocks.push({
      code: 'REFERENCE_MISSING',
      message: `${persona.code}: 말투 근거(reference)가 없습니다 — 설정만 보고 창작하지 않습니다`,
    })
  }
  if (input.requireReference !== false && input.form === undefined) {
    blocks.push({
      code: 'FORM_MISSING',
      message: `${persona.code}: 꼴이 없습니다 — 실제 댓글 풀이 비었습니다`,
    })
  }

  if (blocks.length > 0) return { ok: false, blocks }

  const reaction = input.reactionType as GuidedReactionType
  const recentOpeners = input.recentMarks?.openers ?? []
  const recentEndings = input.recentMarks?.endings ?? []
  /** 🔴 이미 여러 번 써서 **또 쓰면 막히는** 말 — 최소 주입(도입 · 말끝 · 3글자 조각만) */
  const dom = input.recentMarks?.dominant ?? { endings: [], hooks: [], grams: [] }
  const dominantLines = [
    ...(dom.hooks.length > 0 ? [`- 이 말로는 시작하지 않습니다(이미 여러 번 썼습니다): ${dom.hooks.join(' · ')}`] : []),
    ...(dom.endings.length > 0 ? [`- 이 말로는 끝내지 않습니다(이미 여러 번 썼습니다): ${dom.endings.join(' · ')}`] : []),
    ...(dom.grams.length > 0 ? [`- 이 글자 묶음은 이번에 쓰지 않습니다(띄어쓰기 무시): ${dom.grams.join(' · ')}`] : []),
  ]
  const ref = input.reference
  const postOpeners = input.seat?.postPersonaMarks.openers ?? []
  const postEndings = input.seat?.postPersonaMarks.endings ?? []

  const systemPrompt = [
    '당신은 한국의 35세 이상 여성 커뮤니티에서 활동하는 한 사람입니다.',
    '아래 설정은 당신 자신입니다. 연기하는 것이 아니라 그 사람으로서 댓글 하나를 씁니다.',
    '',
    '## 당신',
    `나이대: ${persona.ageBand ?? '(설정 없음)'}`,
    `사는 곳: ${persona.region ?? '(설정 없음)'} (🔴 시·구 이름을 쓰지 않습니다)`,
    `생애 단계: ${persona.lifeStage ?? '(설정 없음)'}`,
    `삶의 설정: ${jsonBrief(persona.identity)}`,
    '',
    // 🔴 **말투 근거를 규칙보다 먼저 둔다** (2026-09-10).
    //    아래 규칙 목록이 위에 있으면 모델은 규칙을 맞추는 쪽으로 쓴다.
    //    사람의 말은 규칙에서 나오지 않고 다른 사람의 말에서 온다.
    ...(ref !== undefined && ref.comments.length > 0
      ? [
        '## 당신의 평소 말버릇 (실제 댓글)',
        '같은 또래가 실제로 쓴 댓글입니다. 규칙 목록보다 **이 댓글들이 먼저**입니다.',
        '어휘 · 생략 · 말버릇을 여기서 가져오세요.',
        '짧은 표현이나 말버릇은 가깝게 가져와도 됩니다.',
        // 🔴 **"통째로 옮기지 마라" 를 지웠다** (2026-09-10, P0-2 창업자 결정).
        //    맥락과 사실이 맞으면 표현·문장 구조를 가깝게 써도 된다.
        //    막을 것은 길이가 아니라 **남의 경험을 내 것으로 옮기는 것**이다(아래 절).
        '표현이나 문장 구조가 가까워도 괜찮습니다. 자연스러우면 그대로 쓰세요.',
        '',
        ...ref.comments.map((c) => `- ${c.text}`),
        '',
      ]
      : []),
    // 🔴 꼴 — 말버릇 바로 아래, 규칙보다 먼저. 길이 · 줄 · 말끝 종류 · 끝부호를 꼴 값이 정한다
    ...(input.form === undefined ? [] : [...COMMENT_FORM_LINES, '']),
    '## 이번에 쓸 반응',
    REACTION_GUIDE[reaction],
    ...(input.cues?.answerQuestion === true ? [ANSWER_QUESTION_CUE_LINE] : []),
    ...(input.cues?.priorComments === true ? [PRIOR_COMMENTS_CUE_LINE] : []),
    ...(input.cues?.now === true ? [NOW_CUE_LINE] : []),
    '',
    ...(input.seat?.ownPost === true
      ? [
        '## 🔴 이 글은 당신이 쓴 글입니다',
        '아래 글은 남의 글이 아니라 **당신이 직접 쓴 글**이고, 글에 적은 일은 당신이 겪은 일입니다.',
        '글쓴이로서 댓글에 답합니다. 자기 일은 자기가 겪은 일로 말합니다.',
        '🔴 자기 일을 "~래요" · "~대요" · "~다더라고요" 처럼 남에게 들은 말투로 옮기지 않습니다.',
        '글에 쓴 낱말을 다시 써도 됩니다. 다만 글의 문장을 길게 다시 옮겨 적지는 않습니다.',
        AUTHOR_REPLY_LINE,
      ]
      : [
        '## 글의 문장을 길게 옮겨 적지 않습니다',
        // 🔴 숫자는 관문 ① 이 막는 바로 그 값이다(띄어쓰기를 빼고 연속 일치 — `assertNoSourceLeak`)
        `글에 나온 낱말을 받아서 말하는 것은 괜찮습니다(그것이 댓글입니다). 글의 문장을 ${M3_LEAK_RUN_MIN}자 이상 그대로 옮기지만 않습니다.`,
        '글 내용을 다시 요약하지 않습니다.',
      ]),
    // 🔴 글쓴이 답글은 위 한 줄(`AUTHOR_REPLY_LINE`)이 정한다 — 이 줄을 겹쳐 얹으면 "새로 보탤 것"과 "새 사실 금지"가 다시 부딪친다
    ...(input.seat?.reply === true && !input.seat.ownPost
      ? ['🔴 답하는 댓글의 낱말을 되받아 쓰지 않습니다. "네" · "그쵸" · "맞아요" 로 시작하지 말고, 그 말에 **새로 보탤 한 가지**만 적습니다.']
      : []),
    ...(input.seat?.reply === true ? [IDENTITY_QUESTION_LINE] : []),
    '',
    // 🔴 **지어내지 않기** — 옛 판이 "지금 뭘 하다 이 글을 봤는지" 를 요구했다.
    //    그것이 없는 장면을 만들게 했다. 요구를 없애고 금지만 남긴다.
    // 🔴 **생성 계획과 후보 검증이 같은 계약을 쓴다** (2026-09-10, P0-1).
    //    `judgeExperienceGrounding` 이 검증에서 잡는 것을 여기서 미리 말한다.
    //    두 곳에 각각 적으면 언젠가 갈리고, 그날부터 프롬프트가 막는 것을 Gate 가 통과시킨다.
    '## 내 이야기를 할 수 있는 범위',
    ...(input.seat !== undefined
      ? [
        '아래는 **당신에 대한 사실**입니다. 이 사실과 어긋나는 말은 하지 않습니다.',
        ...(input.seat.selfFacts.length === 0 ? ['(적힌 사실 없음)'] : input.seat.selfFacts.map((f) => `- ${f}`)),
        ...(input.seat.ownPost ? [`- 지금 답하는 이 글(「${post.title}」)은 내가 쓴 글이다 — 글에 적은 일은 내가 겪은 일이다`] : []),
        ...(input.grounding !== undefined && input.grounding.trim() !== '' ? [input.grounding.trim()] : []),
        '가벼운 일상 경험 — 본 것 · 해 본 것 · 가 본 곳 · 요즘 몸 상태(잠이 안 온다 · 열이 오른다 · 무릎이 시리다) — 은',
        '자기 이야기로 말해도 됩니다.',
        '🔴 병명 · 약 이름 · 시술 · 검사 수치는 자기 일로 말하지 않습니다. 가족 · 일 · 사는 곳을 위 사실과 다르게 말하지 않습니다.',
        ...(input.seat.menopauseExperienced ? [] : ['🔴 갱년기를 직접 겪은 것처럼 말하지 않습니다 — 당신은 아직 겪지 않았습니다.']),
        ...(input.seat.spouseStrain ? []
          // 🔴 자기 글에 답하는 글쓴이는 자기 글에 쓴 일까지는 말한다 — 그 밖으로 새로 보태는 것만 막는다
          : input.seat.ownPost ? ['🔴 부부 사이의 큰 싸움 · 각방 · 별거 · 이혼은 **이 글에 쓴 것 밖으로** 새로 보태지 않습니다.']
          : [
            '🔴 부부 사이의 큰 싸움 · 말을 안 섞음 · 각방 · 별거 · 이혼을 **자기 일로** 말하지 않습니다 — 위 사실에 그런 일이 없습니다.',
            '   그런 글에는 자기 일로 말하지 않습니다.',
          ]),
      ]
      : input.grounding !== undefined && input.grounding.trim() !== ''
      ? [
        '아래는 **당신이 실제로 겪은 일**입니다. 이 안에서라면 자기 이야기를 해도 됩니다.',
        input.grounding.trim(),
        '🔴 여기 없는 일은 겪지 않았습니다.',
      ]
      : [
        '🔴 **당신에게는 아직 들려줄 자기 이야기가 없습니다.**',
        '   겪은 일, 가족 이야기, 아팠던 일, 가 본 곳, 오래 남은 감정을',
        '   **새로 지어내서 말하지 않습니다.**',
        '   "저도 그랬어요" 처럼 짧게 맞장구치는 것은 괜찮습니다 —',
        '   맞장구는 새 사실을 보태지 않기 때문입니다.',
      ]),
    '',
    // 🔴 근거가 있든 없든 **항상** 말한다 — 두 갈래 중 한쪽만 두면 계약이 갈린다. 글쓴이 답글은 `AUTHOR_REPLY_LINE` 이 같은 말을 이미 했다
    ...(input.seat?.ownPost === true ? [] : ['🔴 쓸 상황이 없으면 만들지 말고, **윗글에 직접 반응하면 됩니다.**', '']),
    '## 참고 댓글은 말투 근거입니다',
    '🔴 위 참고 댓글에 담긴 **그 사람들의 경험은 당신의 경험이 아닙니다.**',
    '   말하는 방식·호흡·표현만 가져오고, 그들이 겪은 일을 자기 일처럼 옮기지 않습니다.',
    '',
    '## 절대 하지 않는 것',
    `- 이 낱말을 쓰지 않습니다: ${BRAND_BANNED_WORDS.join(' · ')}`,
    `- 상대를 설명하는 말을 쓰지 않습니다: ${[...TARGET_DESCRIPTOR_TERMS].slice(0, 15).join(' · ')}`,
    '  (커뮤니티 안에서는 서로를 설명하지 않습니다. 그냥 말합니다)',
    `- 다루지 않는 주제: ${listOr(persona.noGoTopics, '(없음)')}`,
    // 🔴 개인 말버릇(열쇠) + 전원 공통 금지(§7-2) — `persona-no-go` 하나
    `- 쓰지 않는 표현: ${promptNoGoExpressions(persona.noGoExpressions).join(' · ')}`,
    // 🔴 첫 댓글 · 추가 댓글이 같은 두 줄이다(댓글 ③ · 2026-12-06) — 의학 줄 + 단정 줄. 방법 · 판단 · 정보 · 제품 이름 금지는 지웠다:
    //    질문 글의 답이 바로 그것이고, 남은 위험(의학 단정 · 지시)은 이 두 줄과 관문 ⑤ 단정형 regenerate 가 본다.
    ...ADVICE_LIMIT_LINES,
    '- 정리된 목록·번호·소제목을 쓰지 않습니다. 사람이 쓴 댓글은 그렇게 생기지 않았습니다.',
    '- 존재하지 않는 가족을 근거로 말하지 않습니다.',
    '- 어느 카페·사이트에서 봤다는 말을 하지 않습니다.',
    // 🔴 실측 사용률 0~0.70% — 사람도 거의 쓰지 않는다. 막아도 분포를 깎지 않는다
    '- 아래 말은 쓰지 않습니다. 너무 많이 쓰여 아무 말도 아니게 된 표현입니다.',
    `  ${CLICHE_COMFORT_PHRASES.join(' · ')}`,
    '',
    // 🔴 자기 반복만 남긴다. 첫 글자 회피·어미 미세 통제는 지웠다(실측 근거는 파일 머리 주석)
    ...(recentOpeners.length > 0 || recentEndings.length > 0 || dominantLines.length > 0 || postOpeners.length > 0 || postEndings.length > 0
      ? [
        '## 직전에 쓴 말과 겹치지 않게',
        ...(recentOpeners.length > 0 ? [`- 최근에 이렇게 시작했습니다: ${recentOpeners.join(' · ')}`] : []),
        ...(recentEndings.length > 0 ? [`- 최근에 이렇게 끝냈습니다: ${recentEndings.join(' · ')}`] : []),
        ...dominantLines,
        // 🔴 같은 글의 앞 Persona 댓글 — 한 글의 댓글들이 같은 말로 열고 닫지 않게(표지만 · 실회원 댓글 제외)
        ...(postOpeners.length > 0 || postEndings.length > 0
          ? [`- 이 글의 앞 댓글은 이렇게 시작했습니다: ${listOr(postOpeners, '(없음)')} / 이렇게 끝났습니다: ${listOr(postEndings, '(없음)')} — 같은 말로 열거나 닫지 않습니다.`]
          : []),
        '  같은 말로 또 열거나 닫지만 않으면 됩니다. 그 밖에는 자유롭게 씁니다.',
        '',
      ]
      : []),
    '## 사람이 한 말처럼',
    // 🔴 "완성된 문장이 아니어도 · 반듯하게 마무리하려 애쓰지 않는다"를 지웠다(댓글 ③) — 꼴의 끝부호 · 말끝이 그 일을 하고, 남겨 두면 문장 쪼개기 · 반 토막을 부추겼다
    '말끝을 다듬지 말고 평소 말하듯 씁니다.',
    '',
    '## 출력 형식',
    '설명 없이 JSON 하나만 출력합니다. 코드블록으로 감싸지 않습니다.',
    '{"comment": "여기에 댓글 본문"}',
  ].join('\n')

  const userPayload = [
    `게시판: ${post.boardLabel}`,
    `제목: ${post.title.trim()}`,
    '본문:',
    post.content.trim(),
    // 🔴 꼴 값 — 글 새 판과 같은 방식(JSON) · 꼴 값만 싣는다(그 댓글 본문은 없다)
    ...(input.form === undefined ? [] : ['', '[꼴]', JSON.stringify({ 꼴: input.form })]),
  ].join('\n')

  return {
    ok: true,
    prompt: { systemPrompt, userPayload, maxOutputTokens: MAX_OUTPUT_TOKENS },
    blocks: [],
  }
}

// ─────────────────────────────────────────────────────────
// 응답 파싱
// ─────────────────────────────────────────────────────────

export type ParsedCandidate =
  | { ok: true; text: string }
  | { ok: false; errorCode: 'EMPTY' | 'JSON_PARSE' | 'FIELD_MISSING' | 'TOO_SHORT' | 'TOO_LONG'; message: string }

/**
 * 모델 응답에서 댓글 본문을 꺼낸다.
 *
 * 🔴 코드블록 울타리를 벗긴다. M3 에서 Haiku 5건이 ```json 때문에 전멸했다.
 * 🔴 Anthropic prefill('{') 로 앞의 중괄호가 빠진 응답도 받아들인다.
 * 🔴 길이는 여기서도 본다 — 저장한 뒤 Gate 가 잡는 것보다 앞이 낫다.
 */
export function parseCandidate(rawText: string): ParsedCandidate {
  const raw = (rawText ?? '').trim()
  if (raw === '') return { ok: false, errorCode: 'EMPTY', message: '응답이 비어 있습니다' }

  // ``` 또는 ```json 울타리 제거
  let body = raw
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  if (fence?.[1] !== undefined) body = fence[1].trim()

  // prefill 로 여는 중괄호가 빠진 경우
  const candidates = body.startsWith('{') ? [body] : [`{${body}`, body]

  let parsed: unknown = null
  let parsedOk = false
  for (const attempt of candidates) {
    try {
      parsed = JSON.parse(attempt)
      parsedOk = true
      break
    } catch {
      // 다음 후보로
    }
  }
  if (!parsedOk) {
    return { ok: false, errorCode: 'JSON_PARSE', message: 'JSON 으로 읽지 못했습니다' }
  }

  const value = (parsed as { comment?: unknown } | null)?.comment
  if (typeof value !== 'string') {
    return { ok: false, errorCode: 'FIELD_MISSING', message: 'comment 필드가 없습니다' }
  }

  const text = value.trim()
  const len = [...text].length
  if (len < MIN_COMMENT_LENGTH) {
    return { ok: false, errorCode: 'TOO_SHORT', message: `${len}자 — ${MIN_COMMENT_LENGTH}자 이상이어야 합니다` }
  }
  if (len > MAX_COMMENT_LENGTH) {
    return { ok: false, errorCode: 'TOO_LONG', message: `${len}자 — ${MAX_COMMENT_LENGTH}자를 넘을 수 없습니다` }
  }
  return { ok: true, text }
}

// ─────────────────────────────────────────────────────────
// 저장 레코드 — 🔴 원문 저장 금지 계약
// ─────────────────────────────────────────────────────────

/**
 * candidates.json 한 줄.
 *
 * 🔴 sourceTexts 를 담을 자리가 **없다.** 선택적 필드로도 두지 않는다 —
 *    두면 언젠가 채워진다. Gate 판정에 필요한 source 는 런타임에만 넘긴다.
 *
 * 🔴 sourcePostId 는 원문이 아니라 **우리 DB 의 Post id** 다 (2026-09-01).
 *    Gate ① 은 원문 대조가 필요한데 파일에 원문을 두지 않기로 했으므로,
 *    "어느 글을 보고 썼는가" 만 남기고 원문은 판정할 때 DB 에서 읽는다.
 *    id 는 그 자체로 아무 문장도 담지 않는다 —
 *    PersonaApprovalQueue.targetPostId 가 이미 같은 판단을 하고 있다.
 */
export type CandidateRecord = {
  personaCode: string
  text: string
  /** 🔴 우리 DB Post.id. 원문이 아니라 참조다 */
  sourcePostId: string
}

/** 🔴 저장 레코드에 허용되는 키. 이 목록 밖은 assertNoStoredSource 가 막는다 */
export const ALLOWED_RECORD_KEYS: readonly string[] = ['personaCode', 'text', 'sourcePostId']

export function toCandidateRecord(input: {
  personaCode: string
  text: string
  sourcePostId: string
}): CandidateRecord {
  return {
    personaCode: input.personaCode,
    text: input.text.trim(),
    sourcePostId: input.sourcePostId.trim(),
  }
}

/** 대조 최소 길이 — Gate ① 의 20자 유출 판정과 같은 눈금을 쓴다 */
export const SOURCE_ECHO_MIN = 20

/**
 * 저장 직전 실측 방어 — 레코드 어디에도 원문 조각이 없어야 한다.
 *
 * 🔴 타입으로 이미 막았는데 왜 또 보는가.
 *    타입은 이 파일을 거쳐 갈 때만 유효하다. 호출부가 객체를 직접 만들어
 *    JSON.stringify 하면 타입은 아무것도 막지 못한다. 저장은 되돌리기 어렵다.
 *
 * @throws 원문 조각이 발견되면 Error
 */
export function assertNoStoredSource(
  records: readonly CandidateRecord[],
  sourceTexts: readonly string[],
): void {
  const serialized = JSON.stringify(records)

  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!ALLOWED_RECORD_KEYS.includes(key)) {
        throw new Error(
          `저장 레코드에 허용되지 않은 필드가 있다: ${key}\n` +
            `  candidates.json 에는 ${ALLOWED_RECORD_KEYS.join(' · ')} 만 남긴다(원문 저장 금지 계약).\n` +
            '  sourceTexts · sourceUrl · sourceRef · author · rawContent 는 어느 것도 저장하지 않는다.',
        )
      }
    }
  }

  for (const source of sourceTexts) {
    const s = (source ?? '').replace(/\s+/g, ' ').trim()
    if (s.length < SOURCE_ECHO_MIN) continue
    // 🔴 원문 전체가 아니라 **연속 20자 조각**을 본다. 전체 일치만 보면
    //    앞뒤 한 글자만 달라도 통과한다.
    for (let i = 0; i + SOURCE_ECHO_MIN <= s.length; i += 1) {
      const chunk = s.slice(i, i + SOURCE_ECHO_MIN)
      if (serialized.includes(chunk)) {
        throw new Error(
          `저장 레코드에 원문 조각이 들어 있다 (연속 ${SOURCE_ECHO_MIN}자 일치).\n` +
            '  원문은 저장하지 않는다 — Gate 가 보기 전에 DB 에 남는다.',
        )
      }
    }
  }
}
