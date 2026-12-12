#!/usr/bin/env tsx
/**
 * /best 「주간 베스트」 — 순수 검사 · 쪽 계산 · 옛 입성 정책 재유입 가드 (2026-12-12 창업자 승인 D).
 *
 * 창은 src/lib/best-ranking.ts, 점수는 src/lib/popularity.ts(홈과 같은 하나), 읽기는 src/lib/queries/best.ts 다.
 * 여기 숫자를 다시 적지 않는다 — 기대값은 "제품 계약"(7일 · 경계 포함 · 12개씩 · 순번 없음)으로 쓴다.
 *
 * DB 가 필요한 계약(창 · 차단 · 숨김 · 점수순 · 쪽 · 개수)은 `npm run best:db-check`(격리 DB 전용)가 본다.
 */
import { BEST_WINDOW_DAYS, bestWindowStart } from '../src/lib/best-ranking'
import {
  BEST_PAGE_SIZE,
  buildListHref,
  isPageOutOfRange,
  lastPageOf,
  parsePageParam,
} from '../src/lib/list-query'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

console.log('\n■ 1. 창 — 쓴 지 7일 안(경계 포함)')
{
  const now = new Date('2026-12-15T12:00:00Z')
  check('창 = 7일', BEST_WINDOW_DAYS === 7)
  check('창 시작 = now − 7×24h 정각', bestWindowStart(now).toISOString() === '2026-12-08T12:00:00.000Z')
  check('now 를 그대로 쓴다(시계를 직접 읽지 않는다)', bestWindowStart(new Date(0)).getTime() === -7 * 24 * 3_600_000)
}

console.log('\n■ 2. 쪽 — 12는 쪽 크기다. 전체 상한이 없다')
check('쪽 크기 = 12', BEST_PAGE_SIZE === 12)
const pageOf = (nth: number) => Math.floor((nth - 1) / BEST_PAGE_SIZE) + 1
check('1·12번째 글 → 1쪽 · 13번째 → 2쪽 · 24번째 → 2쪽 · 25번째 → 3쪽',
  [pageOf(1), pageOf(12), pageOf(13), pageOf(24), pageOf(25)].join() === '1,1,2,2,3')
check('글 0 → 마지막 쪽 1 (빈 1쪽은 200, 2쪽은 404)',
  lastPageOf(0, BEST_PAGE_SIZE) === 1 && !isPageOutOfRange(1, 0, BEST_PAGE_SIZE) && isPageOutOfRange(2, 0, BEST_PAGE_SIZE))
check('글 12·13·24·25 → 마지막 쪽 1·2·2·3',
  [12, 13, 24, 25].map((n) => lastPageOf(n, BEST_PAGE_SIZE)).join() === '1,2,2,3')
check('거대한 page 는 안전 정수로 눌려 범위 밖 → 404',
  isPageOutOfRange(parsePageParam('999999999999999999999999'), 1_000_000, BEST_PAGE_SIZE))
const odd = ['0', '-1', '3.9', 'abc', '7abc', ' 7 ', '', undefined, ['2', '5']]
check('0·음수·소수·문자 섞임은 1쪽, 배열은 첫 값 (게시판과 같은 정규화)',
  odd.map((v) => parsePageParam(v as string | string[] | undefined)).join(',') === '1,1,1,1,1,1,1,1,2')
check("1쪽 주소는 '/best' — ?page=1 을 만들지 않는다", buildListHref('/best', { page: 1 }) === '/best')
check("2쪽 주소는 '/best?page=2'", buildListHref('/best', { page: 2 }) === '/best?page=2')

// ── 소스 검사 ───────────────────────────────────────────────────────
const files: string[] = []
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const f = join(d, n)
    if (statSync(f).isDirectory()) walk(f)
    else if (/\.(ts|tsx)$/.test(n)) files.push(f)
  }
}
walk('src')
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const code = (f: string) => strip(readFileSync(f, 'utf-8'))

console.log('\n■ 3. 읽기 — 창 안 글 전부를 같은 점수로 세운 뒤 쪽을 자른다')
{
  const q = code('src/lib/queries/best.ts')
  check('창 · 공개 자격 · 차단 필터가 한 where', /\.\.\.BEST_PUBLIC_WHERE,\s*createdAt:\s*\{\s*gte:\s*bestWindowStart\(now\)\s*\}/.test(q) && /authorId:\s*\{\s*notIn:/.test(q))
  check('점수 = 홈과 같은 rankByPopularity · 사람 수 = withCommenters', /rankByPopularity\(await withCommenters\(db,\s*candidates\),\s*now\)/.test(q))
  check('개수 = 같은 후보 길이 · 범위 밖은 점수 세기 전에 404', /const total = candidates\.length/.test(q) && q.indexOf('isPageOutOfRange(') < q.indexOf('withCommenters('))
  check('쪽 자르기 = (page − 1) × 12 부터 12개', /const start = \(page - 1\) \* BEST_PAGE_SIZE/.test(q) && /ranked\.slice\(start,\s*start \+ BEST_PAGE_SIZE\)/.test(q))
  check('읽기는 시계를 직접 읽지 않는다 · 쓰기 0', !/new Date\(/.test(q) && !/\.(create|update|upsert|delete)\w*\(/.test(q))
  const page = code('src/app/best/page.tsx')
  check('/best 화면: 순위 숫자(rank=) 0 · <ol> 0 · noindex 유지', !/\brank=/.test(page) && !/<ol\b/.test(page) && /robots:\s*\{\s*index:\s*false/.test(page))
  check('/best 화면이 now 를 한 번 만들어 넘긴다', /loadBestPage\(prisma,\s*\{\s*page,\s*blockedIds,\s*now:\s*new Date\(\)\s*\}\)/.test(page))
}

console.log('\n■ 4. 옛 입성 정책(best-v1 · best-v2)이 돌아오지 않는다')
{
  const all = files.map((f) => ({ f, c: code(f) }))
  const hit = (re: RegExp) => all.filter((x) => re.test(x.c)).map((x) => x.f)
  const legacy = /\b(syncBestEligibility|applyMemberBlock|recordBestEntry|countRealReactions|reactionWeight|meetsBestEntry|isBestPublic|lockPost|BEST_ENTRY_WEIGHT|BEST_POLICY_VERSION|BEST_RECORDED_BY|BEST_V2_UNUSED_COLUMNS|BEST_REAL_MEMBER_WHERE|LIKE_WEIGHT|MEMBER_COMMENTER_WEIGHT|GUEST_COMMENT_WEIGHT|recordBestEntries|recomputePostRanking|syncBestRanking|BEST_RANK_ORDER|BEST_CURRENT_SIZE|BEST_GLOBAL_WHERE|hasValidReaction|reactionBoostSeconds|bestLastPage)\b/
  check('옛 입성 · 순위 심볼 0', hit(legacy).length === 0, hit(legacy).join(', '))
  check('옛 입성 기록 표(bestSelection)를 읽거나 쓰는 src 코드 0', hit(/\bbestSelection\b/).length === 0, hit(/\bbestSelection\b/).join(', '))
  const weight = hit(/\bbestReactionWeight\b/)
  check('bestReactionWeight 는 행 잠금(+0) 한 곳에서만', weight.join() === 'src/lib/post-row-lock.ts' &&
    /bestReactionWeight:\s*\{\s*increment:\s*0\s*\}/.test(code('src/lib/post-row-lock.ts')), weight.join(', '))
  check('Post.bestRankScore 를 읽거나 쓰는 src 코드 0 (deprecated)', hit(/\bbestRankScore\b/).length === 0, hit(/\bbestRankScore\b/).join(', '))
  check('가중치 · 문턱 파일이 /best 정본에 없다 — best-ranking.ts 는 창만', !/WEIGHT|ENTRY|GUEST_COMMENT_CAP/.test(code('src/lib/best-ranking.ts')))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} best-ranking-check: ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
