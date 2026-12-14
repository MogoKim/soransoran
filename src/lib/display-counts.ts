/**
 * 보이는 숫자 — 글의 조회 · 공감, 댓글의 공감에 "글의 나이와 댓글 수에 맞춰 자연스럽게 늘어나는 값"을 더한다.
 * 정본: NORTH-STAR 「보이는 생동감」(2026-11-18 창업자 결정) · 설계 4판 2절 F · 9절.
 *
 * 🔴 순수 함수다. DB 에 쓰지 않는다 — `viewCount` · `likeCount` 는 언제나 실제 값이고, 이 파일은 화면에 그릴 값만 만든다.
 * 🔴 부르는 곳은 화면뿐이다(글 카드 · 목록 한 줄 · 글 상세 · 댓글 영역 · 운영 콘솔 상세의 나란히 보기).
 *    글 순위 · 조회순 정렬 · North Star · 단계 판정 · 구조화 데이터 · sitemap · RSS · 운영 판정은 이 파일을 읽지 않는다.
 *    광고 · 제휴에 내는 숫자도 실제 값이다. `check:display-counts` 가 허용된 화면 밖의 import 를 막는다.
 * 🔴 화면 안의 댓글 공감순 · 「많이 공감한 댓글」 문턱은 보이는 숫자와 **같은 값**으로 선다(CommentSection 이 한 번 계산해 나눠 준다).
 *    숫자와 순서가 어긋나면 그것이 먼저 가짜로 보인다(NORTH-STAR 「보이는 생동감」 · 2026-12-12 D9).
 * 🔴 늘 켜져 있다(아래 `LIVE_SWITCH` 상수). 전환 스위치(`PIVOT_IA`)와 떼어 두었다 — 스위치를 청소할 때 같이 꺼지지 않게.
 *    끄는 때는 `OFF_AT` 하나다.
 *
 * 식(숫자는 아래 설정 한 곳):
 *   그릇   = 글 번호 해시로 정해지는 크기 — 중앙값 BOWL_MEDIAN · 범위 BOWL_MIN ~ BOWL_MAX
 *   차오름 = 1 − e^(−시간/FILL_HOURS) + TAIL_WEIGHT × ln(1 + 날수/TAIL_DAYS)   ← 다 찬 뒤에도 날마다 조금
 *   더한 조회 = max(그릇 × 차오름, 공개 댓글 수 × 글마다 VIEWS_PER_COMMENT)
 *   보이는 조회 = max(실제 조회 + 그릇 × 차오름, 공개 댓글 수 × 글마다 VIEWS_PER_COMMENT)
 *   보이는 공감 = 실제 공감 + 더한 조회 × 글마다 LIKE_RATIO
 *   댓글 공감 = 실제 + 댓글마다 정해지는 몫 × 댓글 나이의 차오름(1 에서 멈춤)
 *     몫 = min(COMMENT_LIKES_CAP, ⌊(1 − u)^(−1/COMMENT_LIKES_TAIL_ALPHA)⌋ − 1) · u = 댓글 번호 해시
 *       → P(몫 ≥ k) = (k + 1)^(−α) — 대부분 0 · 몇 개만 크고 · 꼬리가 길다(이산 파레토)
 *
 * 🔴 값은 시간이 가도 · 댓글이 늘어도 · 실제 값이 올라도 줄지 않는다.
 *    그래서 공감에 더하는 몫은 "보이는 조회 − 실제 조회"가 아니라 실제와 무관한 "더한 조회"로 잰다 —
 *    전자로 재면 댓글 하한이 걸린 글에서 실제 조회가 오를 때 공감이 줄어든다.
 * 🔴 OFF_AT(끄는 때 · 회원 약 1만 명): 그 뒤에 쓴 글 · 댓글은 더하는 값 0 · 그 전 것은 OFF_AT 시점 값에서 멈춘다.
 *    댓글 하한은 지금의 공개 댓글 수를 읽는다 — 댓글은 실제 반응이라 끈 뒤에도 실제로 달린 만큼만 오른다.
 */
export const DISPLAY_COUNTS_SETTINGS = {
  /** 글 그릇 — 다 찼을 때 더해지는 조회의 중앙값과 범위 */
  BOWL_MEDIAN: 180,
  BOWL_MIN: 60,
  BOWL_MAX: 900,
  /** 차오름 시간(시간) — 8시간이면 약 63% · 하루면 약 95% */
  FILL_HOURS: 8,
  /** 다 찬 뒤의 느린 증가 — 30일 약 +17% · 90일 약 +27% */
  TAIL_WEIGHT: 0.1,
  TAIL_DAYS: 7,
  /** 더한 조회 대비 더할 공감 비율(글마다) */
  LIKE_RATIO_MIN: 0.005,
  LIKE_RATIO_MAX: 0.03,
  /** 댓글 하나당 조회 하한(글마다 정수) */
  VIEWS_PER_COMMENT_MIN: 12,
  VIEWS_PER_COMMENT_MAX: 30,
  /**
   * 댓글 공감 몫의 꼬리 — P(몫 ≥ k) = (k + 1)^(−α). 2 이면 0 이 75% · 3 이상 약 6% · 10 이상 약 0.8%.
   * 🔴 원천에서 잴 수 없다 — `VoiceCommentSignal.likeCount` 는 59,252건 전부 0 이다(수집이 댓글 공감을 받지 않는다 ·
   *    2026-12-14 운영 DB 읽기). 그래서 글의 보이는 공감(그릇 중앙 180 × 0.5~3% ≈ 3)보다 댓글이 커 보이지 않게
   *    가파르게 둔다. 몫은 α 를 내리거나 상한을 올리는 쪽으로만 커지므로, 나중에 올려도 보이는 숫자가 줄지 않는다.
   */
  COMMENT_LIKES_TAIL_ALPHA: 2,
  /** 댓글 공감 몫의 상한 — 꼬리가 한 댓글에서 터지지 않게. 글 공감 중앙(≈3)의 몇 배 안에 둔다 */
  COMMENT_LIKES_CAP: 12,
} as const

/** 끄는 때 — 아직 없음. 정하면 `new Date('YYYY-MM-DDTHH:mm:ss+09:00')` 한 줄로 넣는다 */
export const OFF_AT: Date | null = null

export type DisplayCountsSwitch = { on: boolean; offAt: Date | null }

/** 화면이 쓰는 스위치 — 늘 켬 · 끄는 때는 OFF_AT 하나. 🔴 전환 스위치(PIVOT_IA)를 다시 읽지 않는다 */
const LIVE_SWITCH: DisplayCountsSwitch = { on: true, offAt: OFF_AT }

export type PostCountsInput = {
  id: string
  createdAt: Date
  /** 공개 댓글 수(지운 댓글 제외) */
  commentCount: number
  realViews: number
  realLikes: number
}

export type PostCounts = { views: number; likes: number }

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** id 와 용도로 정해지는 [0, 1) 값 — FNV-1a 32bit. 브라우저 · 서버 어디서나 같은 값 */
function unit(id: string, salt: string): number {
  let h = 0x811c9dc5
  const s = `${salt}:${id}`
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) / 4294967296
}

/** 글 그릇 — 두 해시의 합(삼각 분포 · 가운데가 두텁다)을 중앙값 기준 로그 눈금에 얹는다. 중앙값은 정확히 BOWL_MEDIAN */
function bowlOf(id: string): number {
  const s = DISPLAY_COUNTS_SETTINGS
  const t = unit(id, 'bowl-a') + unit(id, 'bowl-b') - 1
  return t < 0
    ? s.BOWL_MEDIAN * Math.pow(s.BOWL_MIN / s.BOWL_MEDIAN, -t)
    : s.BOWL_MEDIAN * Math.pow(s.BOWL_MAX / s.BOWL_MEDIAN, t)
}

/** 차오름 — 쓴 때부터 잰다. OFF_AT 이 있으면 그 시점에서 멈춘다 */
function fillAt(createdAt: Date, now: Date, offAt: Date | null): number {
  const s = DISPLAY_COUNTS_SETTINGS
  const until = offAt ? Math.min(now.getTime(), offAt.getTime()) : now.getTime()
  const ageMs = Math.max(0, until - createdAt.getTime())
  return 1 - Math.exp(-ageMs / HOUR_MS / s.FILL_HOURS) + s.TAIL_WEIGHT * Math.log(1 + ageMs / DAY_MS / s.TAIL_DAYS)
}

/** OFF_AT 뒤에 생긴 것은 더하지 않는다 */
function bornAfterOff(createdAt: Date, offAt: Date | null): boolean {
  return offAt !== null && createdAt.getTime() >= offAt.getTime()
}

/** 스위치를 받는 본체 — 검사가 켬 · 꺼짐 · 끄는 때를 넣어 본다. 화면은 `displayPostCounts` 를 쓴다 */
export function computeDisplayPostCounts(input: PostCountsInput, now: Date, sw: DisplayCountsSwitch): PostCounts {
  const real = { views: input.realViews, likes: input.realLikes }
  if (!sw.on || bornAfterOff(input.createdAt, sw.offAt)) return real

  const s = DISPLAY_COUNTS_SETTINGS
  const grown = bowlOf(input.id) * fillAt(input.createdAt, now, sw.offAt)
  const perComment =
    s.VIEWS_PER_COMMENT_MIN +
    Math.floor(unit(input.id, 'per-comment') * (s.VIEWS_PER_COMMENT_MAX - s.VIEWS_PER_COMMENT_MIN + 1))
  const commentFloor = Math.max(0, input.commentCount) * perComment
  const likeRatio = s.LIKE_RATIO_MIN + unit(input.id, 'like-ratio') * (s.LIKE_RATIO_MAX - s.LIKE_RATIO_MIN)

  return {
    views: Math.max(input.realViews + Math.floor(grown), commentFloor),
    likes: input.realLikes + Math.floor(Math.max(grown, commentFloor) * likeRatio),
  }
}

export function computeDisplayCommentLikes(
  id: string,
  createdAt: Date,
  realLikes: number,
  now: Date,
  sw: DisplayCountsSwitch,
): number {
  if (!sw.on || bornAfterOff(createdAt, sw.offAt)) return realLikes
  const s = DISPLAY_COUNTS_SETTINGS
  const cap = Math.min(
    s.COMMENT_LIKES_CAP,
    Math.floor(Math.pow(1 - unit(id, 'comment-like'), -1 / s.COMMENT_LIKES_TAIL_ALPHA)) - 1,
  )
  // 차오름의 꼬리를 빼고 1 에서 멈춘다 — 댓글 공감 몫은 댓글마다 정해진 cap 을 넘지 않는다
  return realLikes + Math.floor(cap * Math.min(1, fillAt(createdAt, now, sw.offAt)))
}

/** 화면용 — 글의 보이는 조회 · 공감 */
export function displayPostCounts(input: PostCountsInput, now: Date): PostCounts {
  return computeDisplayPostCounts(input, now, LIVE_SWITCH)
}

/** 화면용 — 공감을 그리지 않는 목록(글 카드 · 목록 한 줄)의 보이는 조회. 조회는 공감과 무관하다 */
export function displayPostViews(input: Omit<PostCountsInput, 'realLikes'>, now: Date): number {
  return computeDisplayPostCounts({ ...input, realLikes: 0 }, now, LIVE_SWITCH).views
}

/** 화면용 — 댓글의 보이는 공감 */
export function displayCommentLikes(id: string, createdAt: Date, realLikes: number, now: Date): number {
  return computeDisplayCommentLikes(id, createdAt, realLikes, now, LIVE_SWITCH)
}
