#!/usr/bin/env tsx
/**
 * 화면 인기(홈 · /best 순서) — 댓글 단 사람 수와 현재성 하나로 줄을 서는가 (2026-12-12 창업자 승인 D).
 *
 * 🔴 DB 를 켜지 않는다. 점수 · 사람 세기 · 편성은 순수 함수라 표본으로 확인한다.
 *    groupBy 와 where 가 실제로 무엇을 세는지는 격리 DB 검사(home-popularity-db-check.mts)가 본다.
 * 🔴 규칙을 여기 다시 적지 않는다 — 원본을 import 한다.
 *
 * 지키는 것
 *   ① 점수 = (댓글 단 사람 수 + 1) / (나이h + 4)^0.8 — Persona 대화가 붙은 글이 오른다 · 화면 숫자(_count)는 모른다
 *   ② 사람 세기 · 편성 사례(scripts/lib/home-popularity-cases.mts — 변이 하네스와 공유)
 *   ③ 실회원 반응(성과 지표) — 실회원 사람 수 + min(비회원, 3) · where 는 MEMBER(실회원 relation · 차단 아님)·GUEST 만
 *   ④ 배선 — 후보 · 고정 글에 사람 수를 붙이고 · 성과 지표는 어드민 칸에만 · /best 도 같은 점수
 *   ⑤ 화면 표시 숫자(POST_LIST_ITEM_SELECT)는 출처로 거르지 않는다 — 실제 개수 그대로
 *   ⑥ 홈 인기 편성 — 섞은 30 · 게시판마다 최소 없음 · PIN/HIDE · 매거진 격리 · 하나의 now · 조회수 무관
 *   ⑦ 편성 배선 — 한 now · 한 벌 후보 · 어드민은 손님 관점 · /best 는 홈 예외를 모른다 · 지운 이름 0
 *   ⑧ 고리 없음 — Persona 댓글 대상 고르기는 홈 노출 · 인기 · /best 를 읽지 않는다
 *
 * 사용법: npm run check:home-popularity
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as popularity from '../src/lib/popularity'
import { popularityScore, type ScorablePost } from '../src/lib/popularity'
import {
  GUEST_COMMENT_CAP,
  REAL_GUEST_COMMENT_WHERE,
  REAL_MEMBER_COMMENT_WHERE,
  REAL_MEMBER_REACTION_WHERE,
  realMemberReactionOf,
} from '../src/lib/popularity-db'
import { REAL_MEMBER_WHERE } from '../src/lib/admin-format'
import { POST_LIST_ITEM_SELECT } from '../src/lib/queries/post-list-item-select'
import * as exposureRules from '../src/lib/home-exposure-rules'
import { type OverrideRow } from '../src/lib/home-exposure-rules'
import { composeHomePopularViews, type HomePopularInputs } from '../src/lib/home-popular-views'
import { HOME_POPULAR_CANDIDATES_PER_BOARD, HOME_POPULAR_COUNT } from '../src/lib/home-exposure'
import { CASE_TAKE, loaderProblems, runQuotaCases, type QuotaModule } from './lib/home-popularity-cases.mjs'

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
const post = (id: string, ageH: number, commenters: number, shown: number, boardType: P['boardType'] = 'FREE'): P => ({
  id,
  boardType,
  createdAt: new Date(NOW.getTime() - ageH * H),
  commenters,
  _count: { comments: shown },
})

console.log('\n① 점수는 댓글 단 사람 수를 본다(Persona 포함) · 화면 숫자는 모른다')
{
  const talked = post('talked', 2, 5, 9) // 사람 5 · 화면 댓글 9(한 사람이 여러 번)
  const quiet = post('quiet', 2, 0, 0)
  expect('사람 5 가 사람 0 을 이긴다', popularityScore(talked, NOW) > popularityScore(quiet, NOW), true)
  expect('화면 댓글 수가 달라도 사람 수가 같으면 같은 점수', popularityScore(post('a', 2, 3, 3), NOW), popularityScore(post('b', 2, 3, 30), NOW))
  expect('식 — 사람 0 · 0시간 = 1 / 4^0.8', popularityScore(post('z', 0, 0, 0), NOW), 1 / Math.pow(4, 0.8))
}

console.log('\n② 사람 세기 · 편성 사례 (scripts/lib/home-popularity-cases.mts)')
{
  expect('사례 상수 = 정본 상수(HOME_POPULAR_COUNT)', CASE_TAKE, HOME_POPULAR_COUNT)
  const mod: QuotaModule = { ...popularity, ...exposureRules } as unknown as QuotaModule
  expect('사례 T-C1~T-C5 · T-S1 · T-P11~T-P19 · T-P15', runQuotaCases(mod), [])
}

console.log('\n③ 실회원 반응(성과 지표) — 순서에 쓰지 않는 숫자')
{
  expect('같은 회원 10건은 호출부가 1명으로 접어 넘긴다 → 1', realMemberReactionOf({ memberCommenters: 1, guestComments: 0 }), 1)
  expect('비회원 100건 = 상한 3', realMemberReactionOf({ memberCommenters: 0, guestComments: 100 }), GUEST_COMMENT_CAP)
  expect('비회원 상한 = 3', GUEST_COMMENT_CAP, 3)
  expect('실회원 2 + 비회원 5 = 5', realMemberReactionOf({ memberCommenters: 2, guestComments: 5 }), 5)
  expect('음수·NaN 은 0', realMemberReactionOf({ memberCommenters: -1, guestComments: Number.NaN }), 0)
  for (const [name, w] of [['MEMBER', REAL_MEMBER_COMMENT_WHERE], ['GUEST', REAL_GUEST_COMMENT_WHERE]] as const) {
    // 🔴 키가 있는지부터 본다 — JSON.stringify 는 배열 안 undefined 를 null 로 바꿔 "키 없음" 을 놓친다
    const axes = (['isDeleted', 'personaId', 'operatorWriterId'] as const).map((k) => (k in w ? (w as Record<string, unknown>)[k] : 'MISSING'))
    expect(`${name} — 삭제 제외 · Persona 축 · 운영 축 차단`, axes, [false, null, null])
  }
  expect('레인은 MEMBER 와 GUEST 하나씩', [REAL_MEMBER_COMMENT_WHERE.commentOrigin, REAL_GUEST_COMMENT_WHERE.commentOrigin], ['MEMBER', 'GUEST'])
  expect('MEMBER 는 작성자 relation 으로 실회원을 확인한다', REAL_MEMBER_COMMENT_WHERE.author, { is: REAL_MEMBER_REACTION_WHERE })
  expect('실회원 = 어드민 정본 REAL_MEMBER_WHERE + 운영 차단 아님', REAL_MEMBER_REACTION_WHERE, { ...REAL_MEMBER_WHERE, isBlocked: false })
}

/** 주석을 지운 소스 — 주석에 적힌 이름을 배선으로 오인하지 않게 한다 */
const code = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

/** 디렉터리 아래 .ts/.tsx/.mts 파일(저장소 기준 상대 경로) */
function walk(dir: string): string[] {
  const out: string[] = []
  const root = new URL('../', import.meta.url).pathname
  const go = (rel: string) => {
    for (const n of readdirSync(join(root, rel))) {
      const r = join(rel, n)
      if (n === 'node_modules' || n.startsWith('.')) continue
      if (statSync(join(root, r)).isDirectory()) go(r)
      else if (/\.(ts|tsx|mts)$/.test(n)) out.push(r)
    }
  }
  go(dir)
  return out
}

console.log('\n④ 배선')
{
  const pop = code('src/lib/popularity.ts')
  expect('popularity.ts 가 화면 숫자(_count) · 조회수 · 공감을 읽지 않는다', /_count|viewCount|likeCount/.test(pop), false)
  const db = code('src/lib/popularity-db.ts')
  expect('사람 세기는 (글, Persona, 운영 이름, 작성자, 비회원 닉네임) 묶음 한 번 · 삭제만 뺀다',
    /by:\s*\['postId',\s*'personaId',\s*'operatorWriterId',\s*'authorId',\s*'guestNickname'\]/.test(db)
      && /where:\s*\{\s*postId:\s*\{\s*in:\s*ids\s*\},\s*isDeleted:\s*false,/.test(db), true)
  const counter = db.slice(db.indexOf('export async function withCommenters'), db.indexOf('export const GUEST_COMMENT_CAP'))
  expect('사람 세기는 출처 · 차단으로 거르지 않는다(화면에 보이는 댓글이면 센다)', [counter.length > 0, /commentOrigin|isBlocked|REAL_MEMBER/.test(counter)], [true, false])
  expect('글쓴이 열쇠는 사람 열쇠와 같은 함수(personKeyOf)', /new Map\(authors\.map\(\(a\) => \[a\.id, personKeyOf\(a\)\]\)\)/.test(db), true)
  expect('실회원 반응: MEMBER 는 (글, 작성자) 짝으로 접고 글쓴이 답글을 뺀다',
    /by:\s*\['postId',\s*'authorId'\]/.test(db) && /authorId === authorOf\.get\(postId\)/.test(db), true)
  const views = code('src/lib/home-popular-views.ts')
  expect('홈 편성은 성과 지표를 읽지 않는다(withRealMemberReactions 0)', /withRealMemberReactions|realMemberReactions/.test(views), false)
  const admin = code('src/app/admin/(ops)/home/page.tsx')
  expect('어드민 홈 노출이 사람 수와 실회원 반응을 함께 보여준다',
    /withRealMemberReactions\(prisma,\s*views\.mobile\)/.test(admin) && /post\.commenters/.test(admin) && /post\.realMemberReactions/.test(admin), true)
  const users = walk('src').filter((f) => /\bwithRealMemberReactions\(/.test(code(f)) && !f.endsWith('popularity-db.ts'))
  expect('성과 지표를 부르는 화면 = 어드민 홈 노출 하나', users.sort(), ['src/app/admin/(ops)/home/page.tsx'])
  const best = code('src/lib/queries/best.ts')
  expect('/best 도 같은 점수 — 창 안 글 전부에 사람 수를 붙여 점수순으로 세운 뒤 쪽을 자른다',
    /rankByPopularity\(await withCommenters\(db,\s*candidates\),\s*now\)/.test(best) && /ranked\.slice\(start,\s*start \+ BEST_PAGE_SIZE\)/.test(best), true)
}

console.log('\n⑤ 화면 숫자는 거짓으로 바꾸지 않는다')
{
  expect('POST_LIST_ITEM_SELECT 댓글 수 = 삭제만 뺀 실제 개수', POST_LIST_ITEM_SELECT._count, { select: { comments: { where: { isDeleted: false } } } })
}

// ── ⑥ 홈 인기 편성 ─────────────────────────────────────────────
type V = ScorablePost & { viewCount: number }
const vpost = (id: string, ageH: number, commenters: number, boardType: V['boardType'], extra: Partial<V> = {}): V => ({
  id, boardType, createdAt: new Date(NOW.getTime() - ageH * H), commenters, viewCount: 0, ...extra,
})
let rowSeq = 0
const pin = (postId: string, position: number | null, extra: Partial<OverrideRow> = {}): OverrideRow =>
  ({ id: `row-${String((rowSeq += 1)).padStart(4, '0')}`, createdAt: new Date(NOW.getTime() - H), postId, action: 'PIN', position, isActive: true, expiresAt: null, ...extra })
const hide = (postId: string, extra: Partial<OverrideRow> = {}): OverrideRow =>
  ({ id: `row-${String((rowSeq += 1)).padStart(4, '0')}`, createdAt: new Date(NOW.getTime() - H), postId, action: 'HIDE', position: null, isActive: true, expiresAt: null, ...extra })
const ids = (l: readonly { id: string }[]) => l.map((p) => p.id)
const countOf = (l: readonly V[], b: V['boardType']) => l.filter((p) => p.boardType === b).length
/** 후보 묶음 — 로더와 같은 모양(게시판 → 후보). 글의 게시판으로 나눈다 */
const inputs = (posts: readonly V[], pinnedPosts: readonly V[] = [], overrides: readonly OverrideRow[] = []): HomePopularInputs<V> => {
  const byBoard = new Map<V['boardType'], V[]>()
  for (const p of posts) byBoard.set(p.boardType, [...(byBoard.get(p.boardType) ?? []), p])
  return { byBoard, pinnedPosts, overrides }
}

console.log('\n⑥ 홈 인기 편성 — 섞은 30 · 게시판마다 최소 없음 · 게시판별 열 없음')
{
  expect('개수 정본 — 30 · 후보 60', [HOME_POPULAR_COUNT, HOME_POPULAR_CANDIDATES_PER_BOARD], [30, 60])
  const strongFree = Array.from({ length: 40 }, (_, i) => vpost(`sf${i}`, 1 + i * 0.1, 5, 'FREE'))
  const weakMeno = Array.from({ length: 12 }, (_, i) => vpost(`wm${i}`, 100 + i, 0, 'MENOPAUSE'))
  const v1 = composeHomePopularViews(inputs([...weakMeno, ...strongFree]), NOW)
  expect('점수로 독식한 게시판이 30 을 다 가져간다 — 갱년기톡 끼워 넣기 0', [v1.mobile.length, countOf(v1.mobile, 'MENOPAUSE')], [30, 0])
  expect('결과 모양 = 섞은 한 줄 하나(mobile)', Object.keys(v1), ['mobile'])

  const hide25 = strongFree.slice(0, 25).map((p) => hide(p.id))
  const vh = composeHomePopularViews(inputs([...weakMeno, ...strongFree], [], hide25), NOW)
  expect('자유 상위 25 HIDE → 남은 자유 15 + 갱년기톡 12 = 27 · HIDE 0',
    [vh.mobile.length, countOf(vh.mobile, 'MENOPAUSE'), vh.mobile.some((p) => hide25.some((o) => o.postId === p.id))], [27, 12, false])

  const v4 = composeHomePopularViews(inputs([]), NOW)
  expect('후보 0 → 빈 배열', v4.mobile.length, 0)
  const mag = vpost('mag', 1, 50, 'MAGAZINE')
  const vm = composeHomePopularViews(inputs([mag, ...strongFree], [mag], [pin('mag', 0)]), NOW)
  expect('매거진 글은 후보·고정으로 들어와도 어디에도 없다', ids(vm.mobile).includes('mag'), false)
  const vk = composeHomePopularViews({ byBoard: new Map([['FREE', [mag, ...strongFree.slice(0, 3)]]]), pinnedPosts: [], overrides: [] }, NOW)
  expect('  └ 열쇠 밑에 섞여 온 매거진 글도 빠진다', ids(vk.mobile).includes('mag'), false)
  const stray = { ...vpost('stray', 1, 9, 'FREE'), boardType: 'BEST' as unknown as V['boardType'] }
  const vb = composeHomePopularViews(inputs([stray, ...strongFree.slice(0, 3)]), NOW)
  expect('  └ 커뮤니티 표 밖 게시판 값은 빠진다', ids(vb.mobile).includes('stray'), false)

  // PIN — 맨 위 · PIN 순서 · 후보 밖 고정 글도 뜬다
  const outFree = vpost('pin-out-free', 300, 0, 'FREE')
  const pins = [pin('sf9', 2), pin('wm11', 1), pin('pin-out-free', 0), pin('sf3', 5)]
  const v6 = composeHomePopularViews(inputs([...weakMeno, ...strongFree], [outFree, strongFree[9], weakMeno[11], strongFree[3]], pins), NOW)
  expect('PIN position 순으로 맨 위', ids(v6.mobile).slice(0, 4), ['pin-out-free', 'wm11', 'sf9', 'sf3'])
  expect('  └ 나머지는 점수순 · 30', [v6.mobile.length, ids(v6.mobile)[4]], [30, 'sf0'])

  // HIDE — 빠진다 · PIN 과 겹치면 빠진다 · 비적격 PIN 은 어디에도 없다
  const v7 = composeHomePopularViews(inputs([...weakMeno, ...strongFree], [strongFree[5]],
    [hide('sf0'), hide('wm0'), pin('sf5', 0), hide('sf5'), pin('micro-seed-or-blocked', 0)]), NOW)
  expect('HIDE 글(sf0 · wm0)은 없다', ids(v7.mobile).filter((id) => id === 'sf0' || id === 'wm0'), [])
  expect('PIN+HIDE 겹친 글은 빠진다', ids(v7.mobile).includes('sf5'), false)
  expect('비적격 PIN(로더가 돌려주지 않은 글)은 통과 0', ids(v7.mobile).includes('micro-seed-or-blocked'), false)
  expect('HIDE 뒤에도 30 을 채운다(자르지 않고 전부 넘긴다)', v7.mobile.length, 30)

  // 하나의 now — 점수 순서 · 만료가 모두 넘겨받은 now 를 따른다
  const PAST = new Date('2026-01-01T00:00:00Z')
  const at = (id: string, ageH: number, commenters: number, b: V['boardType']): V => ({ id, boardType: b, createdAt: new Date(PAST.getTime() - ageH * H), commenters, viewCount: 0 })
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
  expect('조회수 10만 글도 사람 수·나이가 같으면 뒤 — 순서는 조회수를 모른다', ids(vv.mobile).at(-1), 'older-viral')
}

console.log('\n⑦ 편성 배선 — 한 now · 한 벌 후보 · 손님 관점 · /best 는 홈 예외를 모른다 · 지운 이름 0')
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
  expect('로더·편성은 시계를 직접 읽지 않는다(new Date 0)', [/new Date\(/.test(loader), /new Date\(/.test(compose)], [false, false])
  expect('로더의 만료 판정은 넘겨받은 now 로', /isOverrideActive\(o,\s*now\)/.test(loader), true)
  expect('편성 파일 정적 점검(discovery 2 · 가입인사 제외 2 · id 2차 키 · 사람 수 2곳 · 점수순 · HEADROOM 0)',
    loaderProblems(readFileSync(new URL('../src/lib/home-popular-views.ts', import.meta.url), 'utf8')), [])
  expect('편성이 점수순 · 예외 둘 다에 now 를 넘긴다',
    [/rankByPopularity\([\s\S]*?\),\s*now\)/.test(compose), /applyHomeExposure\(\{[\s\S]*?\bnow,?\s*\}\)/.test(compose)], [true, true])
  expect('후보 게시판 = COMMUNITY_BOARD_TYPES(손 목록 0)', [/CANDIDATE_BOARDS = COMMUNITY_BOARD_TYPES/.test(mod), /'(MENOPAUSE|FREE)'/.test(mod)], [true, false])
  expect('편성 파일에서 applyHomeExposure 계열 호출은 compose 안에만(접미사 변형 포함)',
    [...mod.matchAll(/\bapplyHomeExposure\w*\(/g)].every((m) => m.index >= mod.indexOf('export function composeHomePopularViews')), true)
  expect('후보 조회는 게시판별 한 번씩(후보 findMany 1벌 + PIN 1) — 연결 파일에서 다시 조회하지 않는다',
    [(loader.match(/db\.post\.findMany\(/g) ?? []).length, /CANDIDATE_BOARDS\.map\(async \(boardType\)/.test(loader), (mod.match(/candidatesFor\(/g) ?? []).length, /homeExposureOverride|withCommenters/.test(posts)],
    [2, true, 1, false])

  const admin = code('src/app/admin/(ops)/home/page.tsx')
  expect('어드민이 화면 now 로 손님 관점 ViewModel 을 부른다(운영자 본인 차단 목록 0)',
    [/getGuestHomePopularViews\(now\)/.test(admin), /getHomePopularViews\(/.test(admin), /getBlockedUserIds/.test(admin)], [true, false, false])
  expect('어드민 고정 번호 = 홈과 같은 orderPinOverrides', /\.sort\(orderPinOverrides\)/.test(admin), true)
  expect('조작 폼은 기존 두 자리(홈 표 · 찾기 결과)만', (admin.match(/<AdminHomeOverrideForm\b/g) ?? []).length, 2)
  expect('어드민에 게시판 두 값 손 목록 · 데스크톱 열 · 게시판 진단 0',
    [/\['MENOPAUSE',\s*'FREE'\]/.test(admin), /views\.desktop/.test(admin), /quota/i.test(admin)], [false, false, false])

  const homeOnly = /getHomePopularViews|getGuestHomePopularViews|composeHomePopularViews|loadHomePopularInputs|applyHomeExposure|orderPinOverrides|homeExposureOverride|home-exposure|home-popular-views/
  expect('/best (page · queries/best · best-ranking) 는 홈 노출 예외 · 홈 편성 경로를 모른다',
    ['src/app/best/page.tsx', 'src/lib/queries/best.ts', 'src/lib/best-ranking.ts', 'src/lib/best-ranking-db.ts'].filter((f) => homeOnly.test(code(f))), [])

  // 🔴 2026-12-12 D 로 지운 이름 — 소스에 다시 나타나면 신구 공존이다(주석 포함 전체 원문으로 본다)
  const GONE = /\b(fillBoardMinimum|diagnoseBoardMinimum|BoardQuota|BoardShortReason|isWithinFreshWindow|HOME_POPULAR_MIN_PER_BOARD|HOME_POPULAR_FRESH_HOURS|withRealReactions|realReactions|homeReactionSignal|HOME_MEMBER_COMMENT_WHERE|HOME_GUEST_COMMENT_WHERE|BEST_REAL_MEMBER_WHERE|syncBestEligibility|applyMemberBlock|countRealReactions|reactionWeight|meetsBestEntry|BEST_POLICY_VERSION|BEST_ENTRY_WEIGHT|boardQuotas)\b/
  const raw = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  expect('src/ 에 지운 이름 0', walk('src').filter((f) => GONE.test(raw(f))), [])
}

console.log('\n⑧ 고리 없음 — Persona 댓글 대상 고르기는 홈 노출 · 인기 · /best 를 읽지 않는다')
{
  // 「우리 인기 → 우리 댓글」 길이 생기면 Persona 가 고른 글이 Persona 댓글로 더 뜬다. 고르는 쪽이 이 모듈들을 읽으면 FAIL
  const pickers = [...walk('src/lib'), ...walk('scripts/lib')].filter((f) => /persona-comment|persona-thread|followup/.test(f))
  const reads = /from ['"][^'"]*(popularity|home-exposure|home-popular-views|best-ranking|queries\/best)['"]|withCommenters|rankByPopularity|popularityScore/
  expect(`Persona 댓글 파일 ${pickers.length}개 중 인기 · 홈 노출 · /best 를 읽는 파일 0`, [pickers.length > 10, pickers.filter((f) => reads.test(code(f)))], [true, []])
  const planner = code('src/lib/persona-comment-planner.ts')
  const at = planner.indexOf('function priorityOf')
  const prio = at < 0 ? '' : planner.slice(at, planner.indexOf('\n}\n', at))
  expect('priorityOf 는 댓글 수 · 나이만 본다(인기 · 노출 · 점수 0)', [prio.length > 0, /popular|score|exposure|best|pin|hide/i.test(prio)], [true, false])
}

console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
process.exit(fail ? 1 : 0)
