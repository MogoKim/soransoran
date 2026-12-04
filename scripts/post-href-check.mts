#!/usr/bin/env tsx
/**
 * 글 주소 함수 하나(postHref) · 상세 라우트 규칙(resolvePostRoute) 검사 + 변이 — 설계 4판 2절 B.
 *
 *   1. 옛 글(옛 게시판) 주소 = 지금 운영 주소와 **문자열 동일**(진짜 표 · 글자 그대로 적은 기대값).
 *   2. 새 글 주소 = `/post/글번호` · 수정 = `/post/글번호/edit`.
 *   3. 라우트 규칙 표(200 · 307 · 308 · 404) — 들어온 길 × 글의 게시판.
 *   4. 주소를 조립하는 자리가 src 에 남지 않았다 · 두 라우트가 같은 화면 · 같은 입구를 쓴다.
 *   5. 변이 — 원본을 임시 디렉터리에 복사해 한 곳씩 망가뜨리고 1~3 이 **하나 이상 실패**하는지 본다.
 *
 * 🔴 새 게시판 글은 표에 가짜 게시판 한 줄(`writable: true`)을 더한 **임시 사본**에서 시험한다.
 *    진짜 표의 새 게시판 줄은 03 이 더한다 — 그 뒤에는 진짜 표의 새 게시판도 같이 돈다(2-b).
 *    repo 파일에는 쓰지 않는다.
 * 🔴 변이 지점(needle)이 원본에 없으면 그 자체로 FAIL — 지점 0곳은 아무것도 시험하지 않는다.
 *
 * 사용법: npm run check:post-href
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = new URL('..', import.meta.url)
const read = (rel: string) => readFileSync(new URL(rel, ROOT), 'utf8')
const REGISTRY = 'src/lib/board-registry.ts'
const HREF = 'src/lib/post-href.ts'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

type BoardRow = { type: string; slug: string; href: string; isCommunity: boolean; writable?: boolean }
type Decision = { kind: 'render'; board: { type: string } } | { kind: 'redirect'; to: string; permanent: boolean } | { kind: 'notFound' }
type HrefModule = {
  postHref: (p: { id: string; boardType: string }) => string
  postEditHref: (p: { id: string; boardType: string }) => string
  resolvePostRoute: (r: { boardSlug: string | null }, p: { id: string; boardType: string } | null, suffix?: '' | '/edit') => Decision
}
type RegistryModule = { BOARD_REGISTRY: readonly BoardRow[] }

/** 표에 더할 가짜 새 게시판 — 진짜 표에 같은 type · slug 가 생겨도 겹치지 않는 이름 */
const FAKE = { type: 'PVB_FAKE_NEW', slug: 'pvb-fake-new', href: '/community/pvb-fake-new' }
const FAKE_ROW = `  { type: '${FAKE.type}', slug: '${FAKE.slug}', label: '가짜', href: '${FAKE.href}', showInMenu: false, icon: 'chat',
    iconBgVar: '--x', iconStrokeVar: '--x', iconTextVar: '--x', isCommunity: true, writable: true,
    legacy: { writable: false, showInMenu: false }, emptyTitle: '', emptyBody: '', emptyCta: '' },\n`

/** 원본(또는 변이본) post-href 와 가짜 줄을 더한 표를 임시 디렉터리에 두고 읽는다 */
async function loadCopy(hrefSource: string, tag: string): Promise<{ href: HrefModule; registry: RegistryModule; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), `pvb-post-href-${tag}-`))
  const reg = read(REGISTRY)
  const anchor = 'export const BOARD_REGISTRY = [\n'
  if (!reg.includes(anchor)) throw new Error(`표 사본을 만들 수 없다 — '${anchor.trim()}' 없음`)
  writeFileSync(join(dir, 'board-registry.ts'), reg.replace(anchor, anchor + FAKE_ROW))
  writeFileSync(join(dir, 'post-href.ts'), hrefSource.replace("from '@/lib/board-registry'", "from './board-registry'"))
  const stamp = `?t=${Date.now()}-${tag}`
  const href = (await import(pathToFileURL(join(dir, 'post-href.ts')).href + stamp)) as HrefModule
  const registry = (await import(pathToFileURL(join(dir, 'board-registry.ts')).href + stamp)) as RegistryModule
  return { href, registry, dir }
}

/** 1~3 — 실패한 사례 이름 목록을 돌려준다(출력하지 않는다). 원본은 0 이어야 하고 변이본은 1 이상이어야 한다 */
function runCases(m: HrefModule, registry: RegistryModule): string[] {
  const failed: string[] = []
  const eq = (name: string, actual: unknown, want: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(want)) failed.push(`${name} (기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)})`)
  }
  const id = 'cm9abc123def456ghi789jkl'

  // 1. 옛 글 — 지금 운영 주소 글자 그대로(기대값을 표에서 만들지 않는다 · 표가 바뀌어도 이 문자열은 안 바뀐다)
  eq('옛 갱년기톡 글 주소', m.postHref({ id, boardType: 'MENOPAUSE' }), `/community/menopause/${id}`)
  eq('옛 자유게시판 글 주소', m.postHref({ id, boardType: 'FREE' }), `/community/free/${id}`)
  eq('옛 갱년기톡 수정 주소', m.postEditHref({ id, boardType: 'MENOPAUSE' }), `/community/menopause/${id}/edit`)
  eq('옛 자유게시판 수정 주소', m.postEditHref({ id, boardType: 'FREE' }), `/community/free/${id}/edit`)

  // 2-a. 새 글(가짜 줄) — 게시판 없는 주소
  eq('새 게시판 글 주소', m.postHref({ id, boardType: FAKE.type }), `/post/${id}`)
  eq('새 게시판 수정 주소', m.postEditHref({ id, boardType: FAKE.type }), `/post/${id}/edit`)
  // 2-b. 진짜 표의 새 게시판(03 뒤) — writable 인 커뮤니티 게시판은 전부 /post
  for (const b of registry.BOARD_REGISTRY.filter((r) => r.isCommunity && r.writable === true)) {
    eq(`표의 새 게시판 ${b.type} 글 주소`, m.postHref({ id, boardType: b.type }), `/post/${id}`)
  }

  // 3. 라우트 규칙 표
  const R = (boardSlug: string | null, boardType: string | null, suffix: '' | '/edit' = '') =>
    m.resolvePostRoute({ boardSlug }, boardType === null ? null : { id, boardType }, suffix)
  const render = (type: string) => ({ kind: 'render', type })
  const shape = (d: Decision) => (d.kind === 'render' ? { kind: 'render', type: d.board.type } : d)
  eq('옛 글을 그 게시판 주소로 → 200', shape(R('free', 'FREE')), render('FREE'))
  eq('옛 글(갱년기톡)을 그 게시판 주소로 → 200', shape(R('menopause', 'MENOPAUSE')), render('MENOPAUSE'))
  eq('옛 글을 다른 옛 게시판 주소로 → 307 그 글의 주소', R('menopause', 'FREE'), { kind: 'redirect', to: `/community/free/${id}`, permanent: false })
  eq('옛 글을 /post 로 → 307 옛 주소', R(null, 'MENOPAUSE'), { kind: 'redirect', to: `/community/menopause/${id}`, permanent: false })
  eq('새 글을 /post 로 → 200', shape(R(null, FAKE.type)), render(FAKE.type))
  eq('새 글을 옛 게시판 주소로 → 308 /post', R('free', FAKE.type), { kind: 'redirect', to: `/post/${id}`, permanent: true })
  eq('새 글을 그 새 게시판 주소로 → 308 /post', R(FAKE.slug, FAKE.type), { kind: 'redirect', to: `/post/${id}`, permanent: true })
  eq('새 글 수정을 게시판 주소로 → 308 /post/…/edit', R('menopause', FAKE.type, '/edit'), { kind: 'redirect', to: `/post/${id}/edit`, permanent: true })
  eq('옛 글 수정을 /post 로 → 307 옛 수정 주소', R(null, 'FREE', '/edit'), { kind: 'redirect', to: `/community/free/${id}/edit`, permanent: false })
  eq('없는 글 → 404(게시판 주소)', R('free', null), { kind: 'notFound' })
  eq('없는 글 → 404(/post)', R(null, null), { kind: 'notFound' })
  eq('모르는 게시판 slug → 404', R('nope', 'FREE'), { kind: 'notFound' })
  eq('매거진 slug → 404', R('magazine', 'FREE'), { kind: 'notFound' })
  eq('베스트 slug → 404', R('best', FAKE.type), { kind: 'notFound' })
  eq('매거진 글을 /post 로 → 404', R(null, 'MAGAZINE'), { kind: 'notFound' })
  eq('매거진 글을 게시판 주소로 → 404', R('free', 'MAGAZINE'), { kind: 'notFound' })
  return failed
}

console.log('\n══ 글 주소 함수 · 상세 라우트 규칙 ══\n')

const hrefSource = read(HREF)

console.log('1~3. 원본 — 옛 글 문자열 동일 · 새 글 /post · 라우트 규칙 표')
{
  const { href, registry, dir } = await loadCopy(hrefSource, 'orig')
  try {
    const failed = runCases(href, registry)
    check(`원본 사례 실패 0`, failed.length === 0, failed.join(' / '))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('\n1-b. 진짜 표(사본 아님)로 옛 글 주소')
{
  const real = (await import(pathToFileURL(join(ROOT.pathname, HREF)).href)) as HrefModule
  const id = 'cm0real0legacy0sample01'
  check('진짜 표 — 갱년기톡 글 주소 문자열 동일', real.postHref({ id, boardType: 'MENOPAUSE' }) === `/community/menopause/${id}`)
  check('진짜 표 — 자유게시판 글 주소 문자열 동일', real.postHref({ id, boardType: 'FREE' }) === `/community/free/${id}`)
}

console.log('\n4. 정적 — 조립 자리 0 · 두 라우트가 같은 입구 · 같은 화면')
{
  // 🔴 git grep 이 아니라 파일을 읽는다 — 아직 커밋 안 된 새 파일도 본다
  const srcFiles = (readdirSync(new URL('src', ROOT), { recursive: true }) as string[])
    .filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => `src/${f.split('\\').join('/')}`)
  const assembled = srcFiles.filter((f) => /\.href\}\/\$\{/.test(read(f)))
  check('src 에 `${….href}/${…}` 조립 0(목록 주소 board.href 단독은 남는다)', assembled.length === 0, assembled.join(', '))
  const boardHrefCards = read('src/components/features/PostCard.tsx')
  check('게시판 목록 카드가 postHref 를 쓴다(boardHref prop 0)', /href=\{postHref\(post\)\}/.test(boardHrefCards) && !/boardHref/.test(boardHrefCards))
  check('검색 글 주소(sitemap · RSS · IndexNow)가 postHref', /\$\{SITE\.url\}\$\{postHref\(post\)\}/.test(read('src/lib/search-targets.ts')))
  check('sitemap 글 주소가 searchTargetPostUrl', /url: searchTargetPostUrl\(post\)/.test(read('src/lib/sitemap-files.ts')))

  const routes = {
    detailOld: read('src/app/community/[boardSlug]/[postId]/page.tsx'),
    detailNew: read('src/app/post/[postId]/page.tsx'),
    editOld: read('src/app/community/[boardSlug]/[postId]/edit/page.tsx'),
    editNew: read('src/app/post/[postId]/edit/page.tsx'),
    ogOld: read('src/app/community/[boardSlug]/[postId]/opengraph-image.tsx'),
    ogNew: read('src/app/post/[postId]/opengraph-image.tsx'),
  }
  check('상세 두 라우트 — openPostRoute · postDetailMetadata · PostDetailScreen',
    [routes.detailOld, routes.detailNew].every((s) => /openPostRoute\(/.test(s) && /postDetailMetadata\(/.test(s) && /<PostDetailScreen detail=\{detail\} board=\{board\} \/>/.test(s)))
  check('수정 두 라우트 — openPostRoute(…, \'/edit\') · PostEditScreen',
    [routes.editOld, routes.editNew].every((s) => /openPostRoute\([^)]*'\/edit'\)/.test(s) && /<PostEditScreen detail=\{detail\} board=\{board\} \/>/.test(s)))
  check('공유 카드 두 라우트 — renderPostOgImage', [routes.ogOld, routes.ogNew].every((s) => /renderPostOgImage\(/.test(s)))
  check('옛 꼴 라우트는 boardSlug 를 · /post 라우트는 null 을 넘긴다',
    [routes.detailOld, routes.editOld, routes.ogOld].every((s) => /\{ boardSlug: params\.boardSlug \}/.test(s))
    && [routes.detailNew, routes.editNew, routes.ogNew].every((s) => /\{ boardSlug: null \}/.test(s)))
  const allRoutes = Object.values(routes).join('\n')
  check('라우트 파일이 이동 · 404 를 직접 고르지 않는다(규칙은 resolvePostRoute 하나)', !/\b(redirect|permanentRedirect|notFound)\(/.test(allRoutes))
  const entry = read('src/lib/post-detail-route.ts')
  check('입구 — resolvePostRoute 답대로 404 → 308/307', /resolvePostRoute\(request, detail\?\.post \?\? null, suffix\)/.test(entry)
    && /if \(decision\.permanent\) permanentRedirect\(decision\.to\)/.test(entry) && /redirect\(decision\.to\)/.test(entry))
  check('canonical · OG 주소 = postHref', /const path = postHref\(post\)/.test(entry) && /canonical: path/.test(entry))
  const permanent = srcFiles.filter((f) => /permanentRedirect/.test(read(f)))
  check('🔴 permanentRedirect 는 입구 한 곳뿐', JSON.stringify(permanent) === JSON.stringify(['src/lib/post-detail-route.ts']), permanent.join(', '))
  const nextConfig = read('next.config.js')
  check('공유 카드 로고 — /post 라우트도 서버 번들에 싣는다', nextConfig.includes("'/post/[postId]/opengraph-image': ['./public/brand/soransoran-logo.png']"))
}

console.log('\n5. 변이 — 하나 이상 실패해야 한다')
type Mutation = { id: string; what: string; needle: string; replace: string }
const MUTATIONS: Mutation[] = [
  { id: 'M1', what: '🔴 옛 글을 /post 로(옛 게시판 판정을 끈다)',
    needle: '  if (home && keepsBoardPath(home)) {', replace: '  if (false) {' },
  { id: 'M2', what: '🔴 옛 글을 /post 로(옛 게시판 = 아무것도 아님)',
    needle: "  return board.isCommunity && board.writable === false", replace: '  return false' },
  { id: 'M3', what: '🔴 새 글에 게시판 slug 를',
    needle: '  return `${POST_PATH_PREFIX}/${post.id}`', replace: '  return `${home?.href ?? \'\'}/${post.id}`' },
  { id: 'M4', what: '🔴 새 글에 게시판 slug 를(옛 게시판 판정이 새 게시판까지 덮는다)',
    needle: "  return board.isCommunity && board.writable === false", replace: '  return board.isCommunity' },
  { id: 'M5', what: '308 · 307 을 뒤집는다',
    needle: 'permanent: !keepsBoard }', replace: 'permanent: keepsBoard }' },
  { id: 'M6', what: '들어온 게시판을 보지 않는다(다른 옛 게시판 주소도 200)',
    needle: 'request.boardSlug === home.slug', replace: 'request.boardSlug !== null' },
  { id: 'M7', what: '수정 주소에 /edit 를 붙이지 않는다',
    needle: '  return `${postHref(post)}/edit`', replace: '  return postHref(post)' },
  { id: 'M8', what: '커뮤니티 아닌 게시판 slug 를 받는다',
    needle: '!getBoardBySlug(request.boardSlug)?.isCommunity', replace: '!getBoardBySlug(request.boardSlug)' },
]
for (const mu of MUTATIONS) {
  const count = hrefSource.split(mu.needle).length - 1
  if (count !== 1) {
    check(`${mu.id} ${mu.what} — 변이 지점이 정확히 1곳`, false, `${count}곳`)
    continue
  }
  const { href, registry, dir } = await loadCopy(hrefSource.replace(mu.needle, mu.replace), mu.id)
  try {
    const failed = runCases(href, registry)
    check(`${mu.id} ${mu.what} — 잡힌다(${failed.length}건 실패)`, failed.length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} post-href-check: ${pass} 통과 · ${fail} 실패\n`)
if (fail > 0) process.exit(1)
