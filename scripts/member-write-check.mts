/**
 * check:member-write — 회원 글쓰기 서버 액션(createPost)이 거절해야 할 요청을 거절하는가 (피벗 지시서 08)
 *
 *   ① 태그 4개 이상 → 거절 · 같은 값 · 빈 값은 하나로 · 문자열 아닌 값은 버림
 *   ② 표(켜 둔 Tag 행)에 없는 태그 → 거절 · 있는 것만이면 고른 순서대로 id
 *   ③ 액션 본문 순서 — 게시판(쓸 수 있는 것만) · 태그 두 판정이 글을 쓰기(prisma.post.create) 전에 있다 ·
 *      태그 표는 켜 둔 것만 읽는다 · 회원이 붙인 태그는 source MEMBER · 글과 같은 create 로 쓴다
 *   ④ 스위치 켬: 옛 게시판(free · menopause) slug 로는 못 쓴다 · 새 다섯은 쓴다 · 미리 고른 게시판 없음 ·
 *      스위치 꺼짐: 옛 둘을 쓴다 · 미리 고른 게시판 = 갱년기톡(지금 운영) — 화면 기본값이 운영과 같다 ·
 *      태그 칸 · 칩은 켬에서만 그린다 · 새 이웃 켬 5 + 더보기 / 꺼짐 6
 *   ⑥ 꺼짐이면 /community/all · /tag/[slug] · /neighbors 가 404(라우트 첫 줄의 판정)
 *   ⑤ 화면 제출 판정 — 게시판을 안 고르면 BOARD 로 멈춘다(다른 사유보다 먼저)
 *
 * 스위치는 모듈을 읽을 때 정해지는 값이라 상태마다 자식 프로세스로 표를 읽는다(check:board-registry 와 같은 꼴).
 * DB · 네트워크 0.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

if (process.argv.includes('--dump')) {
  const m = await import(pathToFileURL(join(ROOT, 'src/lib/board-registry.ts')).href)
  console.log(
    JSON.stringify({
      free: m.isWritableBoardSlug('free'),
      menopause: m.isWritableBoardSlug('menopause'),
      magazine: m.isWritableBoardSlug('magazine'),
      all: m.isWritableBoardSlug('all'),
      fresh: ['30s', '40s', '50plus', 'beauty', 'ent'].map((s: string) => m.isWritableBoardSlug(s)),
      preselected: m.WRITE_PRESELECTED_BOARD_SLUG,
      browse: m.BROWSE_HREF,
      showTags: m.SHOW_TAGS,
      newcomers: m.HOME_NEWCOMERS,
      allOpen: m.ALL_POSTS_OPEN,
    }),
  )
  process.exit(0)
}

const { normalizeMemberTagSlugs, resolveMemberTagIds, MAX_MEMBER_POST_TAGS, MEMBER_TAG_TOO_MANY, MEMBER_TAG_UNKNOWN } =
  await import('../src/lib/member-post-tags')
const { postSubmitBlock } = await import('../src/lib/post-policy')

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass += 1
    console.log(`  ✅ ${label}`)
  } else {
    fail += 1
    console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`)
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

console.log('══ 회원 글쓰기 — 서버가 거절할 것 ══')

console.log('① 태그 수')
check('상한은 3', MAX_MEMBER_POST_TAGS === 3)
const four = normalizeMemberTagSlugs(['a', 'b', 'c', 'd'])
check('4개 → 거절', !four.ok && four.error === MEMBER_TAG_TOO_MANY, JSON.stringify(four))
const many = normalizeMemberTagSlugs(Array.from({ length: 50 }, (_, i) => `t${i}`))
check('50개 → 거절(DB 를 묻기 전에)', !many.ok)
const dup = normalizeMemberTagSlugs(['a', ' a ', '', 'b', 'a', 'c'])
check('같은 값 · 빈 값은 하나로 — 3개는 통과', dup.ok && same(dup.slugs, ['a', 'b', 'c']), JSON.stringify(dup))
const odd = normalizeMemberTagSlugs(['a', 3, null, { slug: 'x' }])
check('문자열 아닌 값은 버림', odd.ok && same(odd.slugs, ['a']), JSON.stringify(odd))
const none = normalizeMemberTagSlugs([])
check('태그 0개는 통과(고르지 않아도 된다)', none.ok && none.slugs.length === 0)

console.log('② 표에 없는 태그')
const table = [
  { id: 'id-kid', slug: 'parenting' },
  { id: 'id-hus', slug: 'husband' },
]
const unknown = resolveMemberTagIds(['parenting', 'no-such-tag'], table)
check('표에 없는 것이 하나라도 → 거절', !unknown.ok && unknown.error === MEMBER_TAG_UNKNOWN, JSON.stringify(unknown))
const off = resolveMemberTagIds(['husband'], [])
check('꺼 둔 태그(읽은 표에 없음) → 거절', !off.ok)
const known = resolveMemberTagIds(['husband', 'parenting'], table)
check('있는 것만 → 고른 순서대로 id', known.ok && same(known.tagIds, ['id-hus', 'id-kid']), JSON.stringify(known))

console.log('③ 액션 본문 순서')
const action = readFileSync(join(ROOT, 'src/lib/actions/posts.ts'), 'utf8')
const createPostBody = (() => {
  const start = action.indexOf('export async function createPost(')
  const end = action.indexOf('\n}\n', start)
  return start >= 0 && end > start ? action.slice(start, end) : ''
})()
const at = (needle: string) => createPostBody.indexOf(needle)
const createAt = at('prisma.post.create(')
check('createPost 를 찾았다 · 글 쓰기 자리가 하나', createAt > 0 && createPostBody.split('prisma.post.create(').length === 2)
check('게시판 판정(isWritableBoardSlug)이 글 쓰기보다 먼저', at('isWritableBoardSlug(boardSlug)') > 0 && at('isWritableBoardSlug(boardSlug)') < createAt)
check(
  '태그 수 판정(normalizeMemberTagSlugs)이 글 쓰기보다 먼저 · 거절이면 돌아간다',
  at("normalizeMemberTagSlugs(formData.getAll('tags'))") > 0 &&
    at("normalizeMemberTagSlugs(formData.getAll('tags'))") < createAt &&
    /if \(!picked\.ok\) return \{ error: picked\.error \}/.test(createPostBody),
)
check(
  '표 판정(resolveMemberTagIds)이 글 쓰기보다 먼저 · 거절이면 돌아간다',
  at('resolveMemberTagIds(picked.slugs, tagRows)') > 0 &&
    at('resolveMemberTagIds(picked.slugs, tagRows)') < createAt &&
    /if \(!tags\.ok\) return \{ error: tags\.error \}/.test(createPostBody),
)
check('태그 표는 켜 둔 것만 읽는다', /prisma\.tag\.findMany\(\{ where: \{ slug: \{ in: picked\.slugs \}, active: true \}/.test(createPostBody))
check(
  '태그는 글과 같은 create 로 · source MEMBER',
  /tags: \{ create: tags\.tagIds\.map\(\(tagId\) => \(\{ tagId, source: 'MEMBER' as const \}\)\) \}/.test(
    createPostBody.slice(createAt),
  ),
)

console.log('④ 스위치 양쪽 — 옛 게시판 slug 로 글쓰기')
type Dump = {
  free: boolean
  menopause: boolean
  magazine: boolean
  all: boolean
  fresh: boolean[]
  preselected: string | null
  browse: string
  showTags: boolean
  newcomers: { take: number; moreHref: string | null }
  allOpen: boolean
}
function dump(pivot: 'on' | 'off'): Dump {
  const env = { ...process.env, NEXT_PUBLIC_PIVOT_IA: pivot === 'on' ? 'on' : '' }
  const out = execFileSync(process.execPath, [...process.execArgv, process.argv[1]!, '--dump'], { env, encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').at(-1)!) as Dump
}
const on = dump('on')
const offD = dump('off')
check('켬: free · menopause 로는 못 쓴다', !on.free && !on.menopause, JSON.stringify(on))
check('켬: 새 다섯은 쓴다', on.fresh.every(Boolean))
check('켬: 매거진 · 전체글로는 못 쓴다', !on.magazine && !on.all)
check('켬: 미리 고른 게시판 없음(고르게 한다)', on.preselected === null)
check('켬: 둘러보기 = 전체글', on.browse === '/community/all')
check('꺼짐: 옛 둘을 쓴다 · 새 다섯은 못 쓴다', offD.free && offD.menopause && offD.fresh.every((v) => !v), JSON.stringify(offD))
check('꺼짐: 미리 고른 게시판 = 갱년기톡(지금 운영)', offD.preselected === 'menopause')
check('꺼짐: 둘러보기 = 자유게시판(지금 운영)', offD.browse === '/community/free')
check('태그 화면: 켬만(꺼짐은 DB 에 태그가 있어도 지금 운영 화면)', on.showTags === true && offD.showTags === false)
check('새 이웃: 켬 5명 + 더보기 /neighbors', same(on.newcomers, { take: 5, moreHref: '/neighbors' }), JSON.stringify(on.newcomers))
check('새 이웃: 꺼짐 6명 · 더보기 없음(지금 운영)', same(offD.newcomers, { take: 6, moreHref: null }), JSON.stringify(offD.newcomers))
check('전체글: 켬만 연다', on.allOpen === true && offD.allOpen === false)

console.log('⑥ 꺼짐이면 404 — 메뉴에 없는 화면을 주소로 열어 두지 않는다')
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const allSrc = src('src/app/community/all/page.tsx')
check(
  '/community/all: ALL_POSTS_OPEN 이 아니면 표 줄이 없다 → 404',
  /return ALL_POSTS_OPEN \? getBoardBySlug\('all'\) : undefined/.test(allSrc) && /if \(!board\) notFound\(\)/.test(allSrc),
)
const tagSrc = src('src/app/tag/[slug]/page.tsx')
check(
  '/tag/[slug]: SHOW_TAGS 가 아니면 DB 를 묻기 전에 404',
  /if \(!SHOW_TAGS\) notFound\(\)\s*\n\s*const tag = await getActiveTag/.test(tagSrc),
)
const nbSrc = src('src/app/neighbors/page.tsx')
check(
  '/neighbors: HOME_NEWCOMERS.moreHref 가 없으면 DB 를 묻기 전에 404',
  /if \(!HOME_NEWCOMERS\.moreHref\) notFound\(\)\s*\n\s*const page/.test(nbSrc),
)
check('홈: 인사 수 · 더보기를 HOME_NEWCOMERS 에서 읽는다', /getRecentGreetings\(HOME_NEWCOMERS\.take,/.test(src('src/app/page.tsx')) && /moreHref=\{HOME_NEWCOMERS\.moreHref \?\? undefined\}/.test(src('src/app/page.tsx')))

console.log('⑤ 화면 제출 판정')
check(
  '게시판 안 고름 → BOARD(제목 · 내용이 비어도 먼저)',
  postSubmitBlock({ boardMissing: true, uploading: true, title: '', textLength: 0, hasImage: false }) === 'BOARD',
)
check(
  '게시판 고름 → 다음 사유로',
  postSubmitBlock({ boardMissing: false, uploading: false, title: '', textLength: 0, hasImage: false }) === 'TITLE',
)
check(
  '고치기(boardMissing 없음)는 그대로',
  postSubmitBlock({ uploading: false, title: '제목입니다', textLength: 100, hasImage: false }) === null,
)

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} PASS · ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
