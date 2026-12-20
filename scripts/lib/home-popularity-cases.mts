/**
 * 화면 인기(댓글 단 사람 수) · 홈 편성 — 순수 사례 묶음 (check:home-popularity · check:home-popularity-mutation 이 함께 쓴다)
 *
 * 🔴 규칙을 여기 다시 적지 않는다 — 검사할 함수를 **인자로 받는다**(`mod`).
 *    일반 검사는 실제 모듈을, 변이 검사는 한 군데를 바꾼 사본을 넣는다. 같은 사례가 둘 다를 판정해야
 *    "변이를 잡는 시험" 이 실제 시험과 같은 것이 된다.
 * 🔴 결과는 실패 라벨 목록이다. 빈 배열 = 전부 통과.
 * 🔴 편성 배선(composeHomePopularViews 가 이 함수들을 이렇게 잇는지)은 check:home-popularity ⑦ 과
 *    아래 loaderProblems 가 정적으로 본다. 여기서는 같은 배선(rankByPopularity → applyHomeExposure)을 그대로 재현한다.
 * 🔴 2026-12-12 D — 게시판마다 최소 · 끼워 넣기 · 그 진단이 없다. 한 게시판이 점수로 독식해도 그대로다(T-P18).
 */
import type { BoardType } from '@prisma/client'

type Post = { id: string; boardType: BoardType; createdAt: Date; commenters: number }
type Override = {
  id: string
  createdAt: Date
  postId: string
  action: 'PIN' | 'HIDE'
  position: number | null
  isActive: boolean
  expiresAt: Date | null
}
type Seat = { posts: Post[]; pinned: Post[] }
type KeyRow = { postId: string; personaId: string | null; operatorWriterId: string | null; authorId: string | null; guestNickname?: string | null }

/** 검사 대상 — popularity.ts · home-exposure-rules.ts 의 export 와 같은 모양 */
export type QuotaModule = {
  popularityScore: (p: Post, now: Date) => number
  rankByPopularity: (posts: readonly Post[], now: Date) => Post[]
  personKeyOf: (row: Omit<KeyRow, 'postId'>) => string | null
  countCommenters: (authorKeys: ReadonlyMap<string, string | null>, rows: readonly KeyRow[]) => Map<string, number>
  applyHomeExposure: (a: {
    candidates: readonly Post[]
    pinnedPosts?: readonly Post[]
    overrides: readonly Override[]
    take: number
    now?: Date
  }) => Seat
  orderPinOverrides: (a: Pick<Override, 'position' | 'createdAt' | 'id'>, b: Pick<Override, 'position' | 'createdAt' | 'id'>) => number
}

/** 사례 상수 — 정본 상수(home-exposure.ts HOME_POPULAR_COUNT)와 같은 값이어야 한다. check:home-popularity 가 둘을 대조한다 */
export const CASE_TAKE = 30
/** 다섯 게시판 — 스위치 켬과 같은 모양 */
const FIVE: readonly BoardType[] = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS', 'BEAUTY', 'ENT']

const NOW = new Date('2026-11-16T03:00:00Z')
const H = 3_600_000
const post = (id: string, ageH: number, commenters: number, boardType: BoardType): Post => ({
  id,
  boardType,
  createdAt: new Date(NOW.getTime() - ageH * H),
  commenters,
})
let rowSeq = 0
const pin = (postId: string, position: number | null, extra: Partial<Override> = {}): Override => ({
  id: `row-${String((rowSeq += 1)).padStart(4, '0')}`,
  createdAt: new Date(NOW.getTime() - 10 * H),
  postId,
  action: 'PIN',
  position,
  isActive: true,
  expiresAt: null,
  ...extra,
})
const hide = (postId: string, extra: Partial<Override> = {}): Override => ({
  id: `row-${String((rowSeq += 1)).padStart(4, '0')}`,
  createdAt: new Date(NOW.getTime() - 10 * H),
  postId,
  action: 'HIDE',
  position: null,
  isActive: true,
  expiresAt: null,
  ...extra,
})
const ids = (l: readonly { id: string }[]) => l.map((p) => p.id)
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** 댓글 한 줄 — 사람 열쇠 재료만 */
const row = (postId: string, who: Partial<Omit<KeyRow, 'postId'>>): KeyRow =>
  ({ postId, personaId: null, operatorWriterId: null, authorId: null, guestNickname: null, ...who })

export function runQuotaCases(mod: QuotaModule): string[] {
  const failures: string[] = []
  const check = (label: string, ok: boolean) => {
    if (!ok) failures.push(label)
  }
  /** 편성과 같은 배선 — 점수순으로 세운 뒤 예외를 얹는다 */
  const mobile = (candidates: Post[], overrides: Override[] = [], pinnedPosts: Post[] = []) =>
    mod.applyHomeExposure({ candidates: mod.rankByPopularity(candidates, NOW), pinnedPosts, overrides, take: CASE_TAKE, now: NOW })
  const scoreOrder = (l: readonly Post[]) => {
    const s = l.map((p) => mod.popularityScore(p, NOW))
    return s.every((v, i) => i === 0 || s[i - 1] >= v)
  }
  const countOf = (l: readonly Post[], b: BoardType) => l.filter((p) => p.boardType === b).length

  // ── 사람 열쇠 · 사람 수 ────────────────────────────────────
  // T-C1 — 한 사람 = 1 · Persona · 운영 이름 · 실회원 · 비회원 닉네임이 각자 한 사람 · 글쓴이 제외
  {
    const authorKeys = new Map<string, string | null>([['p1', 'user:writer']])
    const rows = [
      row('p1', { personaId: 'pa', authorId: 'persona-user-a' }),
      row('p1', { personaId: 'pa', authorId: 'persona-user-a' }), // 같은 Persona 두 번 = 1
      row('p1', { personaId: 'pb', authorId: 'persona-user-b' }),
      row('p1', { authorId: 'member-1' }),
      row('p1', { authorId: 'member-1' }), // 같은 회원 두 번 = 1
      row('p1', { guestNickname: '지나가던이' }),
      row('p1', { guestNickname: '지나가던이' }), // 같은 닉네임 = 1
      row('p1', { guestNickname: '다른손님' }),
      row('p1', { operatorWriterId: 'ow-1', authorId: 'admin-1' }),
      row('p1', { authorId: 'writer' }), // 글쓴이 본인 답글 = 0
    ]
    const got = mod.countCommenters(authorKeys, rows).get('p1')
    check(`T-C1 Persona 2 · 회원 1 · 비회원 닉네임 2 · 운영 1 = 6 (got ${got})`, got === 6)
  }
  // T-C2 — Persona 글: 그 Persona 가 단 답글은 글쓴이다(Persona 계정 authorId 가 아니라 personaId 로 본다)
  {
    const authorKeys = new Map<string, string | null>([['p2', 'persona:pa']])
    const rows = [row('p2', { personaId: 'pa', authorId: 'persona-user-a' }), row('p2', { personaId: 'pb', authorId: 'persona-user-b' })]
    check('T-C2 Persona 글쓴이의 답글 제외 → 1', mod.countCommenters(authorKeys, rows).get('p2') === 1)
    check('T-C2 Persona 열쇠는 personaId 가 먼저', mod.personKeyOf({ personaId: 'pa', operatorWriterId: null, authorId: 'persona-user-a' }) === 'persona:pa')
  }
  // T-C3 — 운영 글: 같은 운영 이름의 답글은 글쓴이다 · 운영 이름 둘은 같은 관리자 계정이어도 두 사람이다
  {
    const authorKeys = new Map<string, string | null>([['p3', 'operator:ow-1']])
    const rows = [
      row('p3', { operatorWriterId: 'ow-1', authorId: 'admin-1' }),
      row('p3', { operatorWriterId: 'ow-2', authorId: 'admin-1' }),
      row('p3', { operatorWriterId: 'ow-3', authorId: 'admin-1' }),
    ]
    check('T-C3 운영 글쓴이 제외 · 다른 운영 이름 2 → 2', mod.countCommenters(authorKeys, rows).get('p3') === 2)
  }
  // T-C4 — 열쇠가 없는 줄은 세지 않는다 · 비회원 열쇠는 닉네임
  {
    const out = mod.countCommenters(new Map([['p4', 'user:w']]), [row('p4', {})])
    check('T-C4 열쇠 없는 줄 0', (out.get('p4') ?? 0) === 0)
    check('T-C4 비회원 열쇠 = 닉네임', mod.personKeyOf({ personaId: null, operatorWriterId: null, authorId: null, guestNickname: 'n' }) === 'guest:n')
  }
  // T-C5 — 글마다 따로 센다(같은 사람이 두 글에 달면 각 글에 1)
  {
    const out = mod.countCommenters(new Map([['a', 'user:x'], ['b', 'user:y']]), [row('a', { authorId: 'm' }), row('b', { authorId: 'm' })])
    check('T-C5 같은 사람 두 글 → 각 1', out.get('a') === 1 && out.get('b') === 1)
  }

  // ── 점수 ─────────────────────────────────────────────────
  // T-S1 — 식 = (사람 + 1) / (나이h + 4)^0.8 · 사람 수가 늘면 오른다 · 미래 시각은 나이 0
  {
    const s = mod.popularityScore(post('s', 6, 2, 'FREE'), NOW)
    check('T-S1 사람 2 · 6시간 = 3 / 10^0.8', Math.abs(s - 3 / Math.pow(10, 0.8)) < 1e-12)
    check('T-S1 사람 5 가 사람 0 을 이긴다(같은 나이)', mod.popularityScore(post('a', 3, 5, 'FREE'), NOW) > mod.popularityScore(post('b', 3, 0, 'FREE'), NOW))
    check('T-S1 미래 시각 글은 나이 0 으로 본다', mod.popularityScore({ ...post('f', 0, 0, 'FREE'), createdAt: new Date(NOW.getTime() + H) }, NOW) === 1 / Math.pow(4, 0.8))
  }

  // ── 편성 ─────────────────────────────────────────────────
  // T-P11 — 70편 중 상위 35 HIDE 여도 30 을 채운다(헤드룸 없음 · 후보를 자르지 않는다)
  {
    const free = range(70).map((i) => post(`h${String(i).padStart(2, '0')}`, 1 + i * 0.1, 5, 'FREE'))
    const r = mobile(free, free.slice(0, 35).map((p) => hide(p.id)))
    check('T-P11 HIDE 35 뒤에도 30', r.posts.length === CASE_TAKE)
    check('T-P11 숨긴 글 0', !r.posts.some((p) => free.slice(0, 35).some((q) => q.id === p.id)))
  }
  // T-P12 — 같은 시각·같은 사람 수 3편: 입력 순서와 무관하게 id 내림차순 · 같은 글 두 번은 한 번
  {
    const base = new Date(NOW.getTime() - 5 * H)
    const trio = ['a', 'b', 'c'].map((id) => ({ id, boardType: 'FREE' as BoardType, createdAt: base, commenters: 2 }))
    const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    const outs = new Set(perms.map((p) => JSON.stringify(ids(mod.rankByPopularity(p.map((i) => trio[i]), NOW)))))
    check('T-P12 출력 하나', outs.size === 1)
    check('T-P12 id 내림차순', [...outs][0] === '["c","b","a"]')
    check('T-P12 같은 글 두 번 → 한 번', same(ids(mod.rankByPopularity([trio[0], trio[0], trio[1]], NOW)), ['b', 'a']))
  }
  // T-P13 — 같은 position PIN 두 행: 행 순서를 뒤집어도 같은 출력(먼저 고정한 글이 앞)
  {
    const a = post('pa', 3, 0, 'FREE')
    const b = post('pb', 4, 0, 'FREE')
    const ra = pin('pa', 1, { id: 'row-a', createdAt: new Date(NOW.getTime() - 5 * H) })
    const rb = pin('pb', 1, { id: 'row-b', createdAt: new Date(NOW.getTime() - 2 * H) })
    const one = mobile([a, b], [ra, rb], [a, b])
    const two = mobile([a, b], [rb, ra], [a, b])
    check('T-P13 행 순서 무관', same(ids(one.posts), ids(two.posts)))
    check('T-P13 먼저 고정한 글이 앞', ids(one.posts)[0] === 'pa')
    const tie = pin('x', 1, { id: 'row-z', createdAt: ra.createdAt })
    check('T-P13 시각까지 같으면 행 id 오름차순', mod.orderPinOverrides(ra, tie) < 0 && mod.orderPinOverrides(tie, ra) > 0)
    check('T-P13 position 없는 행은 맨 뒤', mod.orderPinOverrides(pin('y', null), pin('z', 99)) > 0)
  }
  // T-P16 — HIDE · PIN+HIDE 겹침 · 후보 밖 PIN · 조회되지 않은 PIN · 중복 후보를 거르고 자리 수만큼
  {
    const free = range(10).map((i) => post(`f${i}`, 1 + i, 1, 'FREE'))
    const outsidePin = post('outside-pin', 500, 0, 'FREE')
    const seat = mod.applyHomeExposure({
      candidates: [free[0], free[1], free[2], free[2], free[3], free[4], free[5]],
      pinnedPosts: [outsidePin, free[1]],
      overrides: [hide(free[0].id), pin(outsidePin.id, 0), pin(free[1].id, 1), hide(free[1].id), pin('not-loaded', 2)],
      take: 5,
      now: NOW,
    })
    check('T-P16 PIN 맨 앞 · HIDE·겹침·미조회 PIN·중복 거름 · 자리 수만큼',
      same(ids(seat.posts), ['outside-pin', free[2].id, free[3].id, free[4].id, free[5].id]))
    check('T-P16 pinned = 실제로 선 고정 글', same(ids(seat.pinned), ['outside-pin']))
  }
  // T-P18 — 다섯 게시판: 한 게시판이 점수로 독식하면 그대로다(최소 · 끼워 넣기 없음)
  {
    const flood = range(60).map((i) => post(`t${String(i).padStart(2, '0')}`, 1 + i * 0.1, 5, 'THIRTIES'))
    const low = (b: BoardType, p: string) => range(5).map((i) => post(`${p}${i}`, 100 + i, 0, b))
    const r = mobile([...flood, ...low('FORTIES', 'fo'), ...low('FIFTIES_PLUS', 'fi'), ...low('BEAUTY', 'be'), ...low('ENT', 'en')])
    check('T-P18 독식 게시판 30 · 나머지 0', countOf(r.posts, 'THIRTIES') === CASE_TAKE && FIVE.slice(1).every((b) => countOf(r.posts, b) === 0))
    check('T-P18 최종 목록 점수순', scoreOrder(r.posts))
  }
  // T-P19 — 사람 수가 순서를 가른다: 대화가 붙은 글이 더 새 조용한 글보다 위
  {
    const talked = post('talked', 10, 6, 'FORTIES')
    const quiet = range(20).map((i) => post(`q${String(i).padStart(2, '0')}`, 2 + i * 0.1, 0, 'THIRTIES'))
    // talked 7/14^0.8 ≈ 0.85 · 가장 새 조용한 글 1/6^0.8 ≈ 0.24
    check('T-P19 사람 6 · 10시간 글이 1위', ids(mobile([...quiet, talked]).posts)[0] === 'talked')
  }
  // T-P15 — 무작위 1000회 불변식 (seed 고정)
  {
    let seed = 20261212
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const int = (n: number) => Math.floor(rnd() * n)
    const broken: string[] = []
    for (let run = 0; run < 1000 && broken.length < 3; run += 1) {
      const pool = FIVE.flatMap((b) => range(int(14)).map((i) => post(`${b}${run}-${i}`, rnd() * 900, int(4) === 0 ? int(9) : 0, b)))
      const overrides: Override[] = []
      for (let k = int(6); k > 0 && pool.length; k -= 1) {
        const t = pool[int(pool.length)]
        overrides.push(int(3) === 0 ? hide(t.id) : pin(t.id, int(4) === 0 ? null : int(5)))
      }
      const pinIds = new Set(overrides.filter((o) => o.action === 'PIN').map((o) => o.postId))
      const r = mobile(pool, overrides, pool.filter((p) => pinIds.has(p.id)))
      const hidden = new Set(overrides.filter((o) => o.action === 'HIDE').map((o) => o.postId))
      const out = r.posts
      const auto = out.slice(r.pinned.length)
      const pinnedIds = new Set(ids(r.pinned))
      const open = pool.filter((p) => !hidden.has(p.id) && !pinnedIds.has(p.id))
      // 정답은 손으로 세운 점수순(사본의 rankByPopularity 를 믿지 않는다)
      const natural = [...open]
        .sort((a, b) => mod.popularityScore(b, NOW) - mod.popularityScore(a, NOW) || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .slice(0, CASE_TAKE - r.pinned.length)
      if (out.length !== Math.min(CASE_TAKE, r.pinned.length + open.length)) broken.push(`run${run} 길이`)
      if (new Set(ids(out)).size !== out.length) broken.push(`run${run} 중복`)
      if (out.some((p) => hidden.has(p.id))) broken.push(`run${run} HIDE 노출`)
      if (!same(ids(out.slice(0, r.pinned.length)), ids(r.pinned))) broken.push(`run${run} PIN 접두`)
      if (!scoreOrder(auto)) broken.push(`run${run} 자동부 점수순`)
      if (!same(ids(auto), ids(natural))) broken.push(`run${run} 자동부 = 점수 상위`)
    }
    check(`T-P15 무작위 불변식${broken.length ? ` (${broken.join(', ')})` : ''}`, broken.length === 0)
  }
  return failures
}

/**
 * 편성 파일 정적 점검 — home-popular-views.ts 원문을 받아 문제 목록을 돌려준다(주석을 지우고 본다).
 * 🔴 check:visibility 1-d 와 겹치는 항목이 있다. 그쪽은 CI 의 가드이고, 이쪽은 변이 하네스가 문자열 변이를 판정하는 기준이다.
 */
export function loaderProblems(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const start = code.indexOf('export async function loadHomePopularInputs')
  const end = code.indexOf('export type HomePopularViews')
  const loader = start >= 0 && end > start ? code.slice(start, end) : ''
  const compose = code.slice(Math.max(0, code.indexOf('export function composeHomePopularViews')))
  const count = (needle: string) => loader.split(needle).length - 1
  const problems: string[] = []
  if (loader === '') problems.push('로더를 찾지 못했다')
  if (count('...DISCOVERY_ELIGIBLE_WHERE') < 2) problems.push('discovery 조건 2곳 미만')
  if (count('AND: [EXCLUDE_GREETING]') < 2) problems.push('가입인사 제외 2곳 미만')
  if (!/\{\s*id:\s*['"]desc['"]\s*\}/.test(loader)) problems.push('후보 정렬에 id 2차 키 없음')
  if (!/withCommenters\(db,\s*await candidatesFor\(boardType\)\)/.test(loader)) problems.push('후보에 댓글 단 사람 수를 붙이지 않는다')
  if (!/withCommenters\(db,\s*await db\.post\.findMany\(/.test(loader)) problems.push('고정 글에 댓글 단 사람 수를 붙이지 않는다')
  if (!/const candidates = rankByPopularity\(/.test(compose)) problems.push('편성이 점수순으로 세우지 않는다')
  if (/HEADROOM/.test(code)) problems.push('HEADROOM 이 남아 있다')
  return problems
}
