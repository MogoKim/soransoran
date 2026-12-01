#!/usr/bin/env tsx
/**
 * 홈 인기 점수 — Persona 댓글이 순위를 부풀리지 않는가.
 *
 * 🔴 DB 를 켜지 않는다. 점수·배분은 순수 함수라 표본으로 확인한다.
 *    where 조건이 실제로 무엇을 세는지는 격리 DB 검사(home-popularity-db-check.mts)가 본다.
 * 🔴 규칙을 여기 다시 적지 않는다 — 원본을 import 한다.
 *
 * 지키는 것
 *   ① 점수는 실반응 신호(realReactions)만 본다 — Persona 댓글이 많아도 점수가 같다
 *   ② 홈 배분(fillBoardMinimum)도 같은 축으로 고른다
 *   ③ 신호 = 실회원 사람 수 + min(비회원, /best GUEST_COMMENT_CAP) · where 는 MEMBER(실회원 relation)·GUEST 만 연다
 *   ④ 배선 — 점수 함수가 화면 숫자(_count)를 모르고, 홈 후보가 실반응 수를 붙인 뒤 점수를 매긴다
 *   ⑤ 화면 표시 숫자(POST_LIST_ITEM_SELECT)는 출처로 거르지 않는다 — 실제 개수 그대로
 *   ⑥ 홈 인기 편성 — 섞은 30 에서 글 쓰는 게시판마다 최소 3 을 **최종 목록**에서 지킨다(끼워 넣는 글은 최근 14일).
 *      게시판별 열은 없다. 배분 사례는 scripts/lib/home-popularity-cases.mts 가 정본(변이 하네스와 공유)
 *   ⑦ 편성 배선 — 한 now · 한 벌 후보 · 어드민은 손님 관점 · 게시판마다 진단 · /best 는 홈 경로를 모른다
 *
 * 사용법: npm run check:home-popularity
 */
import { readFileSync } from 'node:fs'
import * as popularity from '../src/lib/popularity'
import { fillBoardMinimum, popularityScore, type ScorablePost } from '../src/lib/popularity'
import { HOME_GUEST_COMMENT_WHERE, HOME_MEMBER_COMMENT_WHERE, homeReactionSignal } from '../src/lib/popularity-db'
import { BEST_REAL_MEMBER_WHERE } from '../src/lib/best-ranking-db'
import { GUEST_COMMENT_CAP } from '../src/lib/best-ranking'
import { POST_LIST_ITEM_SELECT } from '../src/lib/queries/post-list-item-select'
import * as exposureRules from '../src/lib/home-exposure-rules'
import { type OverrideRow } from '../src/lib/home-exposure-rules'
import { composeHomePopularViews, type HomePopularInputs } from '../src/lib/home-popular-views'
import { WRITABLE_BOARD_TYPES } from '../src/lib/board-registry'
import {
  HOME_POPULAR_CANDIDATES_PER_BOARD,
  HOME_POPULAR_COUNT,
  HOME_POPULAR_FRESH_HOURS,
  HOME_POPULAR_MIN_PER_BOARD,
} from '../src/lib/home-exposure'
import { CASE_FRESH_HOURS, CASE_MIN, CASE_TAKE, loaderProblems, runQuotaCases, type QuotaModule } from './lib/home-popularity-cases.mjs'

let pass = 0
let fail = 0
function expect(label: string, actual: unknown, want: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${ok ? '' : ` — got ${JSON.stringify(actual)} want ${JSON.stringify(want)}`}`)
  ok ? (pass += 1) : (fail += 1)
}

const NOW = new Date('2026-10-13T12:00:00Z')
const H = 3_600_000
type P = ScorablePost & { _count: { comments: number } }
const post = (id: string, ageH: number, real: number, shown: number, boardType: P['boardType'] = 'FREE'): P => ({
  id,
  boardType,
  createdAt: new Date(NOW.getTime() - ageH * H),
  realReactions: real,
  _count: { comments: shown },
})

console.log('\n① 점수는 실반응 댓글만 본다')
{
  const personaHeavy = post('persona', 2, 0, 30) // 화면 댓글 30 · 전부 Persona
  const quiet = post('quiet', 2, 0, 0)
  const realOne = post('real', 2, 1, 1)
  expect('Persona 댓글 30 = 댓글 0 과 같은 점수', popularityScore(personaHeavy, NOW), popularityScore(quiet, NOW))
  expect('실반응 1 이 Persona 30 을 이긴다', popularityScore(realOne, NOW) > popularityScore(personaHeavy, NOW), true)
  const mixed = post('mixed', 2, 2, 12) // 실반응 2 + Persona 10
  expect('섞인 글은 실반응 2 만큼만 센다', popularityScore(mixed, NOW), popularityScore(post('x', 2, 2, 2), NOW))
}

console.log('\n② 홈 배분도 같은 축이다')
{
  // 옛 축(화면 댓글 수)이면 persona-a 가 1위였다
  const free = [post('persona-a', 1, 0, 20), post('real-b', 3, 2, 2), post('quiet-c', 0.5, 0, 0)]
  const menopause = [post('persona-m', 1.2, 0, 15, 'MENOPAUSE'), post('real-m', 5, 3, 4, 'MENOPAUSE')]
  const picked = fillBoardMinimum([...menopause, ...free], { slots: 5, pinned: [], boards: ['MENOPAUSE', 'FREE'], minimum: 0, freshHours: HOME_POPULAR_FRESH_HOURS, now: NOW }).map((p) => p.id)
  // real-m 4/9^0.8=0.690 · real-b 3/7^0.8=0.633 · quiet-c 1/4.5^0.8=0.300 · persona-a 1/5^0.8=0.276 · persona-m 1/5.2^0.8=0.268
  expect('실반응 글이 위 · Persona 댓글 글은 최신성만으로 겨룬다', picked, ['real-m', 'real-b', 'quiet-c', 'persona-a', 'persona-m'])
  const old = [...free, ...menopause]
    .sort((a, b) => popularityScore({ ...b, realReactions: b._count.comments }, NOW) - popularityScore({ ...a, realReactions: a._count.comments }, NOW))
    .map((p) => p.id)
  expect('대조 — 화면 숫자로 매기면 Persona 글이 1·2위였다(이 검사가 둘을 가른다)', old.slice(0, 2), ['persona-a', 'persona-m'])
}

console.log('\n③ 신호와 where')
{
  expect('같은 회원 10건은 호출부가 1명으로 접어 넘긴다 → 1', homeReactionSignal({ memberCommenters: 1, guestComments: 0 }), 1)
  expect('서로 다른 실회원 2명 = 2', homeReactionSignal({ memberCommenters: 2, guestComments: 0 }), 2)
  expect('비회원 100건 = 상한 3', homeReactionSignal({ memberCommenters: 0, guestComments: 100 }), 3)
  expect('비회원 상한은 /best 정본(GUEST_COMMENT_CAP)과 같다', GUEST_COMMENT_CAP, 3)
  expect('실회원 2 + 비회원 5 = 5', homeReactionSignal({ memberCommenters: 2, guestComments: 5 }), 5)
  expect('음수·NaN 은 0', homeReactionSignal({ memberCommenters: -1, guestComments: Number.NaN }), 0)
  for (const [name, w] of [['MEMBER', HOME_MEMBER_COMMENT_WHERE], ['GUEST', HOME_GUEST_COMMENT_WHERE]] as const) {
    // 🔴 키가 있는지부터 본다 — JSON.stringify 는 배열 안 undefined 를 null 로 바꿔 "키 없음" 을 놓친다
    const axes = (['isDeleted', 'personaId', 'operatorWriterId'] as const).map((k) => (k in w ? (w as Record<string, unknown>)[k] : 'MISSING'))
    expect(`${name} — 삭제 제외 · Persona 축 · 운영 축 차단`, axes, [false, null, null])
  }
  expect('레인은 MEMBER 와 GUEST 하나씩', [HOME_MEMBER_COMMENT_WHERE.commentOrigin, HOME_GUEST_COMMENT_WHERE.commentOrigin], ['MEMBER', 'GUEST'])
  expect('MEMBER 는 작성자 relation 으로 실회원을 확인한다(/best 와 같은 기준)', HOME_MEMBER_COMMENT_WHERE.author, { is: BEST_REAL_MEMBER_WHERE })
}

/** 주석을 지운 소스 — 주석에 적힌 이름을 배선으로 오인하지 않게 한다 */
const code = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

console.log('\n④ 배선')
{
  const pop = code('src/lib/popularity.ts')
  expect('popularity.ts 가 화면 숫자(_count)를 읽지 않는다', /_count/.test(pop), false)
  const mod = code('src/lib/home-popular-views.ts')
  const body = mod.slice(mod.indexOf('export async function loadHomePopularInputs'), mod.indexOf('export function composeHomePopularViews'))
  const compose = mod.slice(mod.indexOf('export function composeHomePopularViews'))
  expect('홈 후보가 게시판마다 실반응 신호를 붙인다', /withRealReactions\(db,\s*await candidatesFor\(boardType\)\)/.test(body), true)
  const db = code('src/lib/popularity-db.ts')
  expect('비회원 상한을 따로 적지 않고 /best 정본을 가져온다', /import \{ GUEST_COMMENT_CAP \} from '@\/lib\/best-ranking'/.test(db) && !/Math\.min\([^)]*,\s*\d+\)/.test(db), true)
  expect('MEMBER 는 (글, 작성자) 짝으로 접는다', /by:\s*\['postId',\s*'authorId'\]/.test(db), true)
  expect('글쓴이 답글을 뺀다', /authorId === authorOf\.get\(postId\)/.test(db), true)
  expect('점수에는 붙인 묶음이 들어간다(원본 행이 아니다)',
    /return \{ byBoard: new Map\(perBoard\), pinnedPosts, overrides \}/.test(body) && /\[\.\.\.byBoard\.values\(\)\]\.flat\(\)/.test(compose), true)
  const admin = code('src/app/admin/(ops)/home/page.tsx')
  expect('어드민 홈 노출이 실반응 수를 함께 보여준다', /post\.realReactions/.test(admin), true)
}

console.log('\n⑤ 화면 숫자는 거짓으로 바꾸지 않는다')
{
  expect('POST_LIST_ITEM_SELECT 댓글 수 = 삭제만 뺀 실제 개수', POST_LIST_ITEM_SELECT._count, { select: { comments: { where: { isDeleted: false } } } })
}

// ── ⑥ 홈 인기 편성 ─────────────────────────────────────────────
type V = ScorablePost & { viewCount: number; tag?: string }
const vpost = (id: string, ageH: number, real: number, boardType: V['boardType'], extra: Partial<V> = {}): V => ({
  id, boardType, createdAt: new Date(NOW.getTime() - ageH * H), realReactions: real, viewCount: 0, ...extra,
})
let rowSeq = 0
const pin = (postId: string, position: number | null, extra: Partial<OverrideRow> = {}): OverrideRow =>
  ({ id: `row-${String((rowSeq += 1)).padStart(4, '0')}`, createdAt: new Date(NOW.getTime() - H), postId, action: 'PIN', position, isActive: true, expiresAt: null, ...extra })
const hide = (postId: string, extra: Partial<OverrideRow> = {}): OverrideRow =>
  ({ id: `row-${String((rowSeq += 1)).padStart(4, '0')}`, createdAt: new Date(NOW.getTime() - H), postId, action: 'HIDE', position: null, isActive: true, expiresAt: null, ...extra })
const ids = (l: readonly { id: string }[]) => l.map((p) => p.id)
const menoCount = (l: readonly V[]) => l.filter((p) => p.boardType === 'MENOPAUSE').length
/** 후보 묶음 — 로더와 같은 모양(게시판 → 후보). 글의 게시판으로 나눈다 */
const inputs = (posts: readonly V[], pinnedPosts: readonly V[] = [], overrides: readonly OverrideRow[] = []): HomePopularInputs<V> => {
  const byBoard = new Map<V['boardType'], V[]>()
  for (const p of posts) byBoard.set(p.boardType, [...(byBoard.get(p.boardType) ?? []), p])
  return { byBoard, pinnedPosts, overrides }
}

console.log('\n⑥ 홈 인기 편성 — 섞은 30 · 글 쓰는 게시판마다 최소 3(최종 목록 · 끼워 넣는 글은 최근 14일) · 게시판별 열 없음')
{
  expect('개수 정본 — 30 · 게시판마다 최소 3 · 신선 336h · 후보 60',
    [HOME_POPULAR_COUNT, HOME_POPULAR_MIN_PER_BOARD, HOME_POPULAR_FRESH_HOURS, HOME_POPULAR_CANDIDATES_PER_BOARD], [30, 3, 336, 60])
  expect('사례 묶음 상수 = 정본 상수(사례가 다른 규칙을 시험하지 않는다)', [CASE_TAKE, CASE_MIN, CASE_FRESH_HOURS], [HOME_POPULAR_COUNT, HOME_POPULAR_MIN_PER_BOARD, HOME_POPULAR_FRESH_HOURS])
  const mod: QuotaModule = { ...popularity, ...exposureRules } as unknown as QuotaModule
  expect('배분 사례 T-P1~T-P20 (scripts/lib/home-popularity-cases.mts)', runQuotaCases(mod), [])

  // 편성 수준 — 실제 composeHomePopularViews 로 같은 결론이 나는가(이 검사는 스위치 꺼짐 = 글 쓰는 게시판 갱년기톡 · 자유게시판)
  const v0 = composeHomePopularViews(inputs([]), NOW)
  expect('진단 줄 = 글 쓰는 게시판(WRITABLE_BOARD_TYPES) 순서', v0.boardQuotas.map((q) => q.boardType), [...WRITABLE_BOARD_TYPES])
  const strongFree = Array.from({ length: 40 }, (_, i) => vpost(`sf${i}`, 1 + i * 0.1, 5, 'FREE'))
  const weakFreshMeno = Array.from({ length: 12 }, (_, i) => vpost(`wm${i}`, 100 + i, 0, 'MENOPAUSE'))
  const quotaOf = (v: { boardQuotas: { boardType: string; deficit: number; allocationDefect: boolean; reasons: string[]; pinned: number }[] }, b: string) =>
    v.boardQuotas.find((q) => q.boardType === b)!
  const v1 = composeHomePopularViews(inputs([...weakFreshMeno, ...strongFree]), NOW)
  expect('최종 30 에 갱년기톡 3 (점수 약해도 · 최근 글이면 끼워 넣는다)', [v1.mobile.length, menoCount(v1.mobile)], [30, 3])
  expect('  └ 진단 — 두 게시판 모두 부족 0 · 결함 0', v1.boardQuotas.map((q) => [q.deficit, q.allocationDefect]), [[0, false], [0, false]])

  const staleMeno = Array.from({ length: 12 }, (_, i) => vpost(`st${i}`, 26 * 24 + i, 0, 'MENOPAUSE'))
  const vs = composeHomePopularViews(inputs([...staleMeno, ...strongFree]), NOW)
  expect('오래된 갱년기톡만 → 0 · 원인 신선한 글 부족', [menoCount(vs.mobile), quotaOf(vs, 'MENOPAUSE').reasons], [0, ['fresh-short']])
  const hide25 = strongFree.slice(0, 25).map((p) => hide(p.id))
  const vh = composeHomePopularViews(inputs([...weakFreshMeno, ...strongFree], [], hide25), NOW)
  expect('자유 상위 25 HIDE 여도 갱년기톡 3 · HIDE 0 · 있는 만큼(15 + 12 = 27)',
    [vh.mobile.length, menoCount(vh.mobile), vh.mobile.some((p) => hide25.some((o) => o.postId === p.id))], [27, 12, false])

  const strongMeno = Array.from({ length: 35 }, (_, i) => vpost(`sm${i}`, 1 + i * 0.1, 5, 'MENOPAUSE'))
  const weakFree = Array.from({ length: 12 }, (_, i) => vpost(`wf${i}`, 100 + i, 0, 'FREE'))
  const v2 = composeHomePopularViews(inputs([...strongMeno, ...weakFree]), NOW)
  expect('반대 — 갱년기톡이 점수로 독식해도 자유게시판 3 이 들어간다(게시판 이름이 아니라 규칙이 같다)',
    [v2.mobile.length - menoCount(v2.mobile), quotaOf(v2, 'FREE').deficit], [3, 0])

  // 부족분 — 있는 만큼만, 다른 게시판·최신 글로 채우지 않는다
  const few = [vpost('m1', 2, 1, 'MENOPAUSE'), vpost('m2', 5, 0, 'MENOPAUSE')]
  const v3 = composeHomePopularViews(inputs([...few, ...strongFree]), NOW)
  expect('갱년기톡 적격 2 → 2 · 원인 노출 가능 부족', [menoCount(v3.mobile), quotaOf(v3, 'MENOPAUSE').reasons], [2, ['eligible-short']])
  const v4 = composeHomePopularViews(inputs([]), NOW)
  expect('후보 0 → 빈 배열', v4.mobile.length, 0)
  const mag = vpost('mag', 1, 50, 'MAGAZINE')
  const vm = composeHomePopularViews(inputs([mag, ...strongFree], [mag], [pin('mag', 0)]), NOW)
  expect('T-P10 매거진 글은 후보·고정으로 들어와도 어디에도 없다', ids(vm.mobile).includes('mag'), false)
  // 묶음 열쇠가 글의 게시판과 달라도 글의 boardType 을 믿는다(매거진이 커뮤니티 열쇠 밑에 섞여 와도 빠진다)
  const vk = composeHomePopularViews({ byBoard: new Map([['FREE', [mag, ...strongFree.slice(0, 3)]]]), pinnedPosts: [], overrides: [] }, NOW)
  expect('  └ 열쇠 밑에 섞여 온 매거진 글도 빠진다', ids(vk.mobile).includes('mag'), false)
  // 옛 게시판도 새 게시판도 아닌 값(가상의 다른 게시판)은 후보가 될 수 없다 — 후보 게시판 = 커뮤니티 표
  const stray = { ...vpost('stray', 1, 9, 'FREE'), boardType: 'BEST' as unknown as V['boardType'] }
  const vb = composeHomePopularViews(inputs([stray, ...strongFree.slice(0, 3)]), NOW)
  expect('  └ 커뮤니티 표 밖 게시판 값은 빠진다', ids(vb.mobile).includes('stray'), false)

  // PIN — 맨 위 · PIN 순서 · 후보 밖 고정 글도 뜬다 · 고정 글도 최소에 센다
  const outFree = vpost('pin-out-free', 300, 0, 'FREE')
  const pins = [pin('sf9', 2), pin('wm11', 1), pin('pin-out-free', 0), pin('sf3', 5)]
  const v6 = composeHomePopularViews(inputs([...weakFreshMeno, ...strongFree], [outFree, strongFree[9], weakFreshMeno[11], strongFree[3]], pins), NOW)
  expect('PIN position 순으로 맨 위', ids(v6.mobile).slice(0, 4), ['pin-out-free', 'wm11', 'sf9', 'sf3'])
  expect('  └ 고정 갱년기톡 1 을 포함해 3 (4 가 아니다)', [menoCount(v6.mobile), quotaOf(v6, 'MENOPAUSE').pinned], [3, 1])

  // HIDE — 빠진다 · PIN 과 겹치면 빠진다 · 비적격 PIN 은 어디에도 없다
  const v7 = composeHomePopularViews(inputs([...weakFreshMeno, ...strongFree], [strongFree[5]],
    [hide('sf0'), hide('wm0'), pin('sf5', 0), hide('sf5'), pin('micro-seed-or-blocked', 0)]), NOW)
  expect('HIDE 글(sf0 · wm0)은 없다', ids(v7.mobile).filter((id) => id === 'sf0' || id === 'wm0'), [])
  expect('PIN+HIDE 겹친 글은 빠진다', ids(v7.mobile).includes('sf5'), false)
  expect('비적격 PIN(로더가 돌려주지 않은 글)은 통과 0', ids(v7.mobile).includes('micro-seed-or-blocked'), false)
  expect('HIDE 뒤에도 30 을 채운다(자르지 않고 전부 넘긴다)', v7.mobile.length, 30)

  // 하나의 now — 점수 순서 · 만료 · 신선도가 모두 넘겨받은 now 를 따른다(T-P14 포함)
  const PAST = new Date('2026-01-01T00:00:00Z')
  const at = (id: string, ageH: number, real: number, b: V['boardType']): V => ({ id, boardType: b, createdAt: new Date(PAST.getTime() - ageH * H), realReactions: real, viewCount: 0 })
  const timeInput = inputs(
    [at('m-young', 1, 0, 'MENOPAUSE'), at('m-old', 30, 3, 'MENOPAUSE'), at('m-hid', 2, 0, 'MENOPAUSE'),
      at('f-young', 1, 0, 'FREE'), at('f-old', 30, 3, 'FREE'), at('f-hid', 2, 0, 'FREE')],
    [],
    [hide('m-hid', { expiresAt: new Date(PAST.getTime() + H) }), hide('f-hid', { expiresAt: PAST })],
  )
  const vt = composeHomePopularViews(timeInput, PAST)
  expect('같은 now — NOW 기준 순서 · 만료 전 HIDE 적용 · expiresAt = now 는 이미 만료',
    // 같은 점수·같은 시각은 id 내림차순('m-…' > 'f-…')
    ids(vt.mobile), ['m-young', 'f-young', 'f-hid', 'm-old', 'f-old'])
  const later = composeHomePopularViews(timeInput, new Date(PAST.getTime() + 30 * 24 * H))
  expect('  └ 대조 — now 를 한 달 뒤로 주면 순서가 뒤집히고 HIDE 가 풀린다(이 검사가 시계를 가른다)',
    [ids(later.mobile).slice(0, 2).sort(), ids(later.mobile).includes('m-hid')], [['f-old', 'm-old'], true])

  // 조회수는 점수에 들어가지 않는다
  const a = vpost('views-0', 5, 1, 'FREE', { viewCount: 0 })
  const b = vpost('views-9999', 5, 1, 'FREE', { viewCount: 9999 })
  expect('조회수 0 과 9999 의 점수가 같다', popularityScore(a, NOW), popularityScore(b, NOW))
  const older = vpost('older-viral', 6, 1, 'FREE', { viewCount: 100000 })
  const vv = composeHomePopularViews(inputs([older, a, b]), NOW)
  expect('조회수 10만 글도 실반응·나이가 같으면 뒤 — 순서는 조회수를 모른다', ids(vv.mobile).at(-1), 'older-viral')
}

console.log('\n⑦ 편성 배선 — 한 now · 한 벌 후보 · 손님 관점 · 게시판마다 진단 · /best 격리')
{
  const posts = code('src/lib/queries/posts.ts')
  const mod = code('src/lib/home-popular-views.ts')
  const loader = mod.slice(mod.indexOf('export async function loadHomePopularInputs'), mod.indexOf('export function composeHomePopularViews'))
  const compose = mod.slice(mod.indexOf('export function composeHomePopularViews'))
  const views = posts.slice(posts.indexOf('export async function getHomePopularViews'), posts.indexOf('export async function getGuestHomePopularViews'))
  const guest = posts.slice(posts.indexOf('export async function getGuestHomePopularViews'), posts.indexOf('export async function getPostDetail'))
  expect('ViewModel 이 같은 now 를 로더와 편성에 넘긴다(고객 — 세션 차단)',
    /loadHomePopularInputs\(prisma,\s*blockedIds,\s*now\)/.test(views) && /composeHomePopularViews\(inputs,\s*now\)/.test(views), true)
  expect('손님 관점 ViewModel — 차단 [] · 같은 로더·편성 · 세션·isAdmin 을 읽지 않는다',
    /loadHomePopularInputs\(prisma,\s*\[\],\s*now\)/.test(guest) && /composeHomePopularViews\(inputs,\s*now\)/.test(guest) && !/getBlockedUserIds|auth\(|isAdmin/.test(guest), true)
  expect('옛 래퍼 getHomePopularPosts 가 없다', /getHomePopularPosts/.test(posts) || /getHomePopularPosts/.test(code('src/app/page.tsx')), false)
  expect('로더·편성은 시계를 직접 읽지 않는다(new Date 0)', [/new Date\(/.test(loader), /new Date\(/.test(compose)], [false, false])
  expect('로더의 만료 판정은 넘겨받은 now 로', /isOverrideActive\(o,\s*now\)/.test(loader), true)
  expect('로더 정적 점검(discovery 2 · 가입인사 제외 2 · id 2차 키 · HEADROOM 0)', loaderProblems(readFileSync(new URL('../src/lib/home-popular-views.ts', import.meta.url), 'utf8')), [])
  // 괄호 짝으로 각 호출의 인자만 떼어 낸다 — 안쪽 호출의 인자는 지우고 본다(바깥이 now 를 빠뜨려도 안쪽 now 에 가려지지 않게)
  const argsOf = (src: string, at: number) => {
    let depth = 0
    for (let i = src.indexOf('(', at); i < src.length; i += 1) {
      if (src[i] === '(') depth += 1
      if (src[i] === ')' && (depth -= 1) === 0) return src.slice(src.indexOf('(', at) + 1, i)
    }
    return ''
  }
  const callArgs = [...compose.matchAll(/\b(applyHomeExposure|fillBoardMinimum|diagnoseBoardMinimum)\(/g)].map((m) => {
    const own = argsOf(compose, m.index)
    return { name: m[1], own: own.replace(/\b(fillBoardMinimum)\([\s\S]*?\}\)/g, '') }
  })
  expect('편성의 배분·예외 호출(apply 1 · fill 1 · diagnose 1) 각자 now 를 넘긴다',
    callArgs.map((c) => `${c.name}:${/\bnow\b/.test(c.own)}`).sort(),
    ['applyHomeExposure:true', 'diagnoseBoardMinimum:true', 'fillBoardMinimum:true'])
  expect('최소를 받는 게시판 = 표의 WRITABLE_BOARD_TYPES · 후보 게시판 = COMMUNITY_BOARD_TYPES(손 목록 0)',
    [/MINIMUM_BOARDS = WRITABLE_BOARD_TYPES/.test(mod), /CANDIDATE_BOARDS = COMMUNITY_BOARD_TYPES/.test(mod), /'(MENOPAUSE|FREE)'/.test(mod)], [true, true, false])
  expect('편성 파일에서 applyHomeExposure 계열 호출은 compose 안에만(접미사 변형 포함)',
    [...mod.matchAll(/\bapplyHomeExposure\w*\(/g)].every((m) => m.index >= mod.indexOf('export function composeHomePopularViews')), true)
  expect('후보 조회는 게시판별 한 번씩(후보 findMany 1벌 + PIN 1) — 표의 게시판을 돌고 · 연결 파일에서 다시 조회하지 않는다',
    [(loader.match(/db\.post\.findMany\(/g) ?? []).length, /CANDIDATE_BOARDS\.map\(async \(boardType\)/.test(loader), (mod.match(/candidatesFor\(/g) ?? []).length, /homeExposureOverride|withRealReactions/.test(posts)],
    [2, true, 1, false])

  const admin = code('src/app/admin/(ops)/home/page.tsx')
  expect('어드민이 화면 now 로 손님 관점 ViewModel 을 부른다(운영자 본인 차단 목록 0)',
    [/getGuestHomePopularViews\(now\)/.test(admin), /getHomePopularViews\(/.test(admin), /getBlockedUserIds/.test(admin)], [true, false, false])
  expect('어드민 고정 번호 = 홈과 같은 orderPinOverrides', /\.sort\(orderPinOverrides\)/.test(admin), true)
  expect('어드민이 게시판마다 진단(boardQuotas)을 돌며 보여 준다', /views\.boardQuotas/.test(admin) && /quotas\.map\(/.test(admin) && /allocationDefect/.test(admin), true)
  expect('조작 폼은 기존 두 자리(홈 표 · 찾기 결과)만', (admin.match(/<AdminHomeOverrideForm\b/g) ?? []).length, 2)
  expect('어드민에 게시판 두 값 손 목록 · 데스크톱 열 0', [/\['MENOPAUSE',\s*'FREE'\]/.test(admin), /views\.desktop/.test(admin)], [false, false])

  const homeOnly = /getHomePopularViews|getGuestHomePopularViews|composeHomePopularViews|loadHomePopularInputs|applyHomeExposure|fillBoardMinimum|diagnoseBoardMinimum|orderPinOverrides|home-exposure|home-popular-views|['/]popularity['"]/
  expect('/best (page · queries/best · best-ranking) 는 홈 편성 경로를 모른다',
    ['src/app/best/page.tsx', 'src/lib/queries/best.ts', 'src/lib/best-ranking.ts', 'src/lib/best-ranking-db.ts'].filter((f) => homeOnly.test(code(f))), [])
}

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
