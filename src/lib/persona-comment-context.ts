/**
 * 댓글 프롬프트에 싣는 **자리의 사실 셋** — 🔴 순수 함수. DB · 시계 · 네트워크 없음 (댓글 ② · 2026-12-05)
 *
 *   · 지금 시각 한 줄(`kstNowLine`) — 낮에 "애들 재우고" · "야식" 같은 밤말이 나오던 것(12-04 불금 글 4/248)은
 *     모델이 지금이 언제인지 몰라서였다. 시각은 부르는 쪽이 회차의 `now` 를 넘긴다(여기서 시계를 읽지 않는다).
 *   · 앞 댓글 발췌(`priorCommentDigestsOf`) — 60자 발췌만 넘기니 무슨 말이 오갔는지 몰라 같은 말을 되풀이했다.
 *     최근 6개까지 각 120자(실제 댓글 중앙 약 50자라 대부분 전문)를 넘긴다. 첫 댓글 · 추가 댓글이 이 상수 하나를 쓴다.
 *   · 글이 묻는가(`asksQuestion`) — 묻는 글에 아무도 답하지 않던 것(11-26 · 27 읽기). 결정론 · 문장 끝만 본다.
 *
 * 🔴 막는 규칙이 아니다. 사실만 만든다 — 무엇을 말하라는 지시는 `scripts/lib/persona-prompt.ts` 가 정본이다.
 */

/** 앞 댓글 한 개의 발췌 길이 — 답글 대상 댓글(`FOLLOWUP_REPLY_DIGEST_CHARS`)과 같은 120자 */
export const PRIOR_COMMENT_DIGEST_CHARS = 120
/** 넘기는 앞 댓글 수 — 최근 것부터 이만큼(오래된 것부터 자른다) */
export const PRIOR_COMMENT_DIGEST_MAX = 6

/**
 * 앞 댓글 발췌 — 🔴 부르는 쪽이 **오래된 것부터 시각순**으로 넘긴다. 최근 `PRIOR_COMMENT_DIGEST_MAX` 개만 남기고 각 120자로 자른다.
 */
export function priorCommentDigestsOf(textsOldestFirst: readonly string[]): string[] {
  return textsOldestFirst.slice(-PRIOR_COMMENT_DIGEST_MAX).map((t) => t.slice(0, PRIOR_COMMENT_DIGEST_CHARS))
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

/**
 * 「[지금] 12월 4일 금요일 오후 2시쯤」 — 한국 시각(Asia/Seoul · 서머타임 없음 · UTC+9 고정). 분은 버리고 "쯤"을 붙인다.
 *    시는 12시간제다(14시 → 오후 2시 · 0시 → 새벽 12시 · 12시 → 점심 12시).
 */
export function kstNowLine(nowMs: number): string {
  const d = new Date(nowMs + KST_OFFSET_MS)
  const h = d.getUTCHours()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `[지금] ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${WEEKDAYS[d.getUTCDay()]} ${kstDayPartOf(h)} ${h12}시쯤`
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
