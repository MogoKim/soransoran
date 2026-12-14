/**
 * 댓글 프롬프트에 싣는 **자리의 사실 셋** — 🔴 순수 함수. DB · 시계 · 네트워크 없음 (댓글 ② · 2026-12-05)
 *
 *   · 지금 시각 한 줄(`kstNowLine`) — 낮에 "애들 재우고" · "야식" 같은 밤말이 나오던 것(12-04 불금 글 4/248)은
 *     모델이 지금이 언제인지 몰라서였다. 시각은 부르는 쪽이 회차의 `now` 를 넘긴다(여기서 시계를 읽지 않는다).
 *   · 앞 댓글 발췌(`priorCommentDigestsOf`) — 60자 발췌만 넘기니 무슨 말이 오갔는지 몰라 같은 말을 되풀이했다.
 *     앞 댓글 **전부**를 각 120자(실제 댓글 중앙 약 50자라 대부분 전문)로 넘긴다. 글쓴이가 단 답글은 자르지 않는다.
 *     첫 댓글 · 추가 댓글이 이 함수 하나를 부른다. 글당 계획 상한(`THREAD_SIZE_CAP` 20 · 원천 댓글 수를 자르는 상한)이라 전부 넣어도 작다(12-10 · 12-11).
 *   · 글이 묻는가(`asksQuestion`) — 묻는 글에 아무도 답하지 않던 것(11-26 · 27 읽기). 결정론 · 문장 끝만 본다.
 *
 * 🔴 막는 규칙이 아니다. 사실만 만든다 — 무엇을 말하라는 지시는 `scripts/lib/persona-prompt.ts` 가 정본이다.
 */

/** 앞 댓글 한 개의 발췌 길이 — 답글 대상 댓글(`FOLLOWUP_REPLY_DIGEST_CHARS`)과 같은 120자 */
export const PRIOR_COMMENT_DIGEST_CHARS = 120

/** 앞 댓글 한 개 — `byAuthor` 는 이 글을 쓴 Persona 가 단 댓글인가(글쓴이 답글) */
export type PriorComment = { text: string; byAuthor: boolean }

/**
 * 앞 댓글 발췌 — 🔴 부르는 쪽이 **오래된 것부터 시각순**으로 넘긴다. 전부 넘긴다(개수로 자르지 않는다).
 *    다른 사람 댓글은 각 `chars`(기본 120자)로 자르고, 🔴 글쓴이 답글은 전문 그대로 둔다 —
 *    글쓴이가 앞에서 한 말을 모르면 다음 답이 그 말을 되풀이하거나 어긋난다(12-09 판정 2).
 *    첫 댓글 materializer 와 추가 댓글 회차가 이 함수 하나를 부른다.
 */
export function priorCommentDigestsOf(
  commentsOldestFirst: readonly PriorComment[],
  chars: number = PRIOR_COMMENT_DIGEST_CHARS,
): string[] {
  return commentsOldestFirst.map((c) => (c.byAuthor ? c.text : c.text.slice(0, chars)))
}

const KST_OFFSET_MS = 9 * 3_600_000
const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'] as const

/** 시간대 말 — 0~5 새벽 · 5~9 아침 · 9~12 오전 · 12~13 점심 · 13~18 오후 · 18~21 저녁 · 21~24 밤 */
export function kstDayPartOf(hour: number): string {
  if (hour < 5) return '새벽'
  if (hour < 9) return '아침'
  if (hour < 12) return '오전'
  if (hour < 13) return '점심'
  if (hour < 18) return '오후'
  if (hour < 21) return '저녁'
  return '밤'
}

/** 「금요일 오후 2시쯤」 — 요일 · 시간대 · 12시간제 시 · 「쯤」. 지금 줄과 글 줄이 이 표기 하나를 쓴다 */
function kstWeekdayClockOf(ms: number): string {
  const d = new Date(ms + KST_OFFSET_MS)
  const h = d.getUTCHours()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${WEEKDAYS[d.getUTCDay()]} ${kstDayPartOf(h)} ${h12}시쯤`
}

/**
 * 「[지금] 12월 4일 금요일 오후 2시쯤」 — 한국 시각(Asia/Seoul · 서머타임 없음 · UTC+9 고정). 분은 버리고 "쯤"을 붙인다.
 *    시는 12시간제다(14시 → 오후 2시 · 0시 → 새벽 12시 · 12시 → 점심 12시).
 */
export function kstNowLine(nowMs: number): string {
  const d = new Date(nowMs + KST_OFFSET_MS)
  return `[지금] ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${kstWeekdayClockOf(nowMs)}`
}

/**
 * 🔴 **글이 언제 올라왔나** (P5 · 2026-12-12) — 「[글] 이 글은 3시간 전(토요일 새벽 1시쯤)에 올라왔습니다」.
 *    지금 줄만 있으면 모델은 글이 방금 올라온 줄 안다 — 몇 시간 지난 글의 꼬리 댓글이 시간 흐름을 거슬렀다
 *    (100편 회고 시간 흐름 어긋남 7 · 12-10). 규칙이 아니라 사실 한 줄이다 —
 *    지시는 그대로 `NOW_CUE_LINE`(「글 속 시간은 글쓴이의 시간」) 하나다.
 *    경과는 내림이다 — 60분 미만은 「N분 전」(최소 1분) · 24시간 미만은 「N시간 전」 · 그 위는 괄호 없이
 *    「[글] 이 글은 N일 전에 올라왔습니다」(요일만으로는 며칠 전 어느 날인지 특정하지 못한다 · 🟣 12-12 B6).
 *    🔴 공개 시각이 지금보다 뒤(시계가 어긋난 행)면 null — 지어내지 않는다.
 */
export function kstPostedLine(publishedAtMs: number, nowMs: number): string | null {
  const agoMs = nowMs - publishedAtMs
  if (!Number.isFinite(agoMs) || agoMs < 0) return null
  const min = Math.floor(agoMs / 60_000)
  if (min >= 24 * 60) return `[글] 이 글은 ${Math.floor(min / (24 * 60))}일 전에 올라왔습니다`
  const span = min < 60 ? `${Math.max(1, min)}분 전` : `${Math.floor(min / 60)}시간 전`
  return `[글] 이 글은 ${span}(${kstWeekdayClockOf(publishedAtMs)})에 올라왔습니다`
}

/** 문장 끝 물음꼴 — 물음표가 없어도 묻는 말끝 */
const QUESTION_ENDINGS: readonly string[] = [
  '까요', '나요', '는지요', '는지', '할지', '을지', '일지', '할까', '을까', '일까',
  '인가요', '건가요', '던가요', '신가요', '은가요', '는가요', '한가요',
]
/** 문장 끝에 붙는 웃음 · 울음 · 부호 — 떼고 본다 */
const TRAILING_NOISE = /[\s~^;:,.!…·ㅠㅜㅋㅎ)(]+$/u

/**
 * 🔴 **글이 묻는가** — 제목이나 본문 문장 하나라도 물음표로 끝나거나 묻는 말끝(`~까요` · `~나요` · `~는지요` · `~할지` 류)으로 끝나면 true.
 *    문장은 줄바꿈 · 마침표 · 느낌표 · 물음표로 나눈다. 결정론이고 모델을 부르지 않는다.
 */
export function asksQuestion(title: string, body: string): boolean {
  const sentences = `${title}\n${body}`.split(/[\n.!。]+|(?<=[?？])/)
  return sentences.some((s) => {
    const t = s.replace(TRAILING_NOISE, '')
    if (t === '') return false
    return t.endsWith('?') || t.endsWith('？') || QUESTION_ENDINGS.some((e) => t.endsWith(e))
  })
}
