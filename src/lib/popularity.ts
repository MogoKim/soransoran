import type { BoardType } from '@prisma/client'

/**
 * 화면 인기 — 홈 「지금 뜨는 이야기」와 /best 가 같은 점수 하나로 줄을 선다(2026-12-12 창업자 승인 D).
 * DB 를 모르는 순수 함수로 둔다 — 표본 데이터만으로 확인할 수 있어야 한다.
 * 🔴 값 import 를 두지 않는다(`import type` 만) — 변이 하네스가 이 파일을 임시 디렉터리에서 그대로 import 한다.
 *
 * 🔴 이것은 **화면 편성**이지 성과가 아니다. Persona 가 올린 인기는 North Star · 단계 증거에서
 *    실사용자 반응을 대신하지 않는다 — 실회원 반응은 따로 센다(popularity-db.ts withRealMemberReactions).
 */

/**
 * 점수 계산에 필요한 최소 입력. 목록 렌더용 필드까지 요구하지 않는다.
 *
 * 🔴 반응은 `commenters` 다 — 그 글에 댓글을 단 **사람 수**(글쓴이 제외 · Persona 포함 · 한 사람 = 1 · 가중 0).
 *    화면 표시용 `_count.comments` 를 받지 않는다 — 그 숫자는 한 사람의 연속 댓글을 여러 번 센다.
 */
export type ScorablePost = {
  id: string
  boardType: BoardType
  createdAt: Date
  /** 댓글 단 사람 수 — popularity-db.ts withCommenters 가 붙인다(countCommenters) */
  commenters: number
}

/**
 * 점수 = (댓글 단 사람 수 + 1) / (경과시간h + 4)^0.8
 *
 *   +1    댓글 0 인 글도 최신성으로 겨루게 한다. 없으면 전부 0 이 되어 정렬이 죽는다.
 *   +4h   방금 올라온 글의 점수가 치솟는 것을 막는다.
 *   0.8   하루 지난 글은 살아남고, 한 달 전 글은 댓글이 많아도 내려가는 기울기다.
 *
 * 조회수 · 공감은 넣지 않는다 — 조회수는 쿠키만 지우면 오르고, 보이는 숫자는 더한 값이다.
 * 🔴 게시판 보너스 · 게시판마다 최소가 없다. 한 게시판이 점수로 독식해도 그대로다.
 */
const DECAY_OFFSET_HOURS = 4
const DECAY_EXPONENT = 0.8
const HOUR_MS = 3_600_000

export function popularityScore(post: ScorablePost, now: Date): number {
  const ageHours = Math.max(0, (now.getTime() - post.createdAt.getTime()) / HOUR_MS)
  return (post.commenters + 1) / Math.pow(ageHours + DECAY_OFFSET_HOURS, DECAY_EXPONENT)
}

type Scored<T> = { post: T; score: number }

function byScore<T extends ScorablePost>(a: Scored<T>, b: Scored<T>): number {
  // 점수가 같으면 최신 글을 위로 둔다. 순서가 매 요청마다 흔들리지 않게 하는 장치이기도 하다.
  // 🔴 시각까지 같으면 id 내림차순 — 일괄 발행은 같은 시각 글을 실제로 만든다. 입력 순서를 따르면
  //    같은 데이터에 요청마다 다른 순서가 나온다(게시판 목록이 `id desc` 를 두는 것과 같은 이유).
  return (
    b.score - a.score ||
    b.post.createdAt.getTime() - a.post.createdAt.getTime() ||
    (a.post.id < b.post.id ? 1 : a.post.id > b.post.id ? -1 : 0)
  )
}

/** 점수순으로 세운다 — 홈과 /best 가 같이 쓴다. 같은 글이 두 번 들어와도 한 번만 싣는다 */
export function rankByPopularity<T extends ScorablePost>(posts: readonly T[], now: Date): T[] {
  const seen = new Set<string>()
  const all: Scored<T>[] = []
  for (const post of posts) {
    if (seen.has(post.id)) continue
    seen.add(post.id)
    all.push({ post, score: popularityScore(post, now) })
  }
  return all.sort(byScore).map((e) => e.post)
}

/**
 * 댓글 한 줄의 「사람」 열쇠 — personaId ?? operatorWriterId ?? authorId ?? 비회원 닉네임.
 *
 * 🔴 Persona 댓글도 authorId(Persona 계정)를 갖는다 — personaId 를 먼저 봐야 Persona 하나가 한 사람이다.
 * 🔴 운영 댓글은 운영 이름(operatorWriterId)이 한 사람이다.
 * 🔴 비회원은 영속 식별자가 없다 — 화면에 보이는 닉네임이 한 사람이다.
 * 넷 다 없으면 열쇠가 없다(세지 않는다).
 */
export type PersonKeySource = {
  personaId: string | null
  operatorWriterId: string | null
  authorId: string | null
  guestNickname?: string | null
}

export function personKeyOf(row: PersonKeySource): string | null {
  if (row.personaId) return `persona:${row.personaId}`
  if (row.operatorWriterId) return `operator:${row.operatorWriterId}`
  if (row.authorId) return `user:${row.authorId}`
  if (row.guestNickname) return `guest:${row.guestNickname}`
  return null
}

/**
 * 글마다 댓글 단 사람 수 — 같은 열쇠는 한 번 · 글쓴이 열쇠(`authorKeys`)와 같으면 뺀다.
 * 🔴 삭제 댓글 거르기는 부르는 쪽(where)의 일이다. 여기는 받은 줄을 센다.
 * 🔴 관리자 차단 회원의 댓글도 센다 — 화면에 보이는 댓글이면 말을 건 사람이다.
 */
export function countCommenters(
  authorKeys: ReadonlyMap<string, string | null>,
  rows: readonly (PersonKeySource & { postId: string })[],
): Map<string, number> {
  const seen = new Map<string, Set<string>>()
  for (const row of rows) {
    const key = personKeyOf(row)
    if (key === null || key === authorKeys.get(row.postId)) continue
    const people = seen.get(row.postId) ?? new Set<string>()
    people.add(key)
    seen.set(row.postId, people)
  }
  return new Map([...seen].map(([postId, people]) => [postId, people.size]))
}
