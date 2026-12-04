/**
 * 태그 표 정본 — 태그를 더하거나 이름을 고칠 곳은 이 표 한 곳이다(설계 4판 C).
 *
 * 🔴 판정 지시문의 태그 목록 · 판정 답 해석 · DB `Tag` 행 넣기가 전부 이 표에서 파생한다.
 *    손으로 적은 목록을 따로 두지 않는다 — 두면 언젠가 어긋난다.
 * 🔴 slug 는 주소 · DB 열쇠다. 한 번 나간 slug 는 바꾸지 않는다(이름 `label` 만 고친다).
 *    지울 때는 줄을 지우지 않고 DB `Tag.active` 를 끈다 — 이미 붙은 글이 있다.
 * 1차 목록(12-01 설계 1판 4-2 표). 프로파일링(태그 0개 글 비율) 결과로 낱말을 고친다.
 */
export type TagMeta = {
  /** 영문 소문자 · 숫자 · `-` — 주소와 판정 답에 쓴다 */
  slug: string
  /** 화면에 보이는 이름(`#` 없이) */
  label: string
  /** 보이는 순서 — 작을수록 앞 */
  sortOrder: number
}

const ROWS = [
  // 아이 · 가족
  ['parenting', '육아'],
  ['pregnancy', '임신출산'],
  ['daycare', '어린이집유치원'],
  ['elementary-mom', '초등맘'],
  ['teen-mom', '중고등맘'],
  ['puberty', '사춘기'],
  ['college-entrance', '입시'],
  ['empty-nest', '자녀독립'],
  ['husband', '남편'],
  ['in-laws', '시댁'],
  ['maternal-family', '친정'],
  ['parents', '부모님'],
  ['relationships', '인간관계'],
  ['solo', '혼자'],
  // 일 · 돈
  ['working-mom', '워킹맘'],
  ['work', '직장'],
  ['job-return', '재취업'],
  ['money', '재테크'],
  ['home-buying', '내집마련'],
  ['retirement-plan', '노후준비'],
  // 몸 · 건강
  ['health', '건강'],
  ['menopause', '갱년기'],
  ['checkup', '건강검진'],
  ['exercise', '운동'],
  ['diet', '다이어트'],
  // 뷰티 · 시술
  ['skin', '피부'],
  ['cosmetics', '화장품'],
  ['hair', '헤어'],
  ['hair-loss', '탈모'],
  ['procedure-review', '시술후기'],
  ['lifting', '리프팅'],
  ['pigmentation', '기미잡티'],
  ['home-care', '홈케어'],
  ['fashion', '패션'],
  // 연예 · 뉴스
  ['drama', '드라마'],
  ['variety-show', '예능'],
  ['celebrity', '연예인'],
  ['movie', '영화'],
  ['youtube', '유튜브'],
  ['issue', '이슈'],
  // 어디서나
  ['hobby', '취미'],
  ['travel', '여행'],
  ['housekeeping', '살림'],
  ['cooking', '요리'],
  ['worry', '고민'],
  ['question', '질문'],
  ['recommendation', '추천해주세요'],
] as const

export type TagSlug = (typeof ROWS)[number][0]

export const TAGS: readonly (TagMeta & { slug: TagSlug })[] = ROWS.map(([slug, label], i) => ({
  slug, label, sortOrder: (i + 1) * 10,
}))

export const TAG_SLUGS: readonly TagSlug[] = TAGS.map((t) => t.slug)

/** 글 하나에 붙는 자동 태그 상한 */
export const MAX_POST_TAGS = 3

export function isTagSlug(v: string): v is TagSlug {
  return (TAG_SLUGS as readonly string[]).includes(v)
}

/**
 * 판정 답의 태그 한 개 → slug. slug 그대로 · 이름(`갱년기` · `#갱년기`)을 받는다. 표에 없으면 `null`.
 * 🔴 진열 정보다 — 못 읽은 것은 버릴 뿐 글을 막지 않는다.
 */
export function tagSlugOf(raw: unknown): TagSlug | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim().replace(/^#/, '').trim()
  if (v === '') return null
  const lower = v.toLowerCase()
  if (isTagSlug(lower)) return lower
  return TAGS.find((t) => t.label === v)?.slug ?? null
}

/** 태그 목록 → 표에 있는 slug 만 · 중복 없이 · 앞에서부터 최대 3개. 배열이 아니면 빈 목록 */
export function readTags(raw: unknown): TagSlug[] {
  if (!Array.isArray(raw)) return []
  const out: TagSlug[] = []
  for (const x of raw) {
    const s = tagSlugOf(x)
    if (s !== null && !out.includes(s)) out.push(s)
    if (out.length === MAX_POST_TAGS) break
  }
  return out
}
