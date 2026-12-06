/**
 * check:board-registry — 게시판 정본 표(board-registry.ts)가 스위치 양쪽에서 기대한 메뉴 · 글쓰기 게시판을 내는가.
 *
 *   ① 스위치 꺼짐(지금 운영) — 메뉴 = 베스트 · 갱년기톡 · 자유게시판 · 매거진 · 글쓰기 = 갱년기톡 · 자유게시판
 *   ② 스위치 켬(전환 뒤)     — 메뉴 = 전체글 · 30대 · 40대 · 50대+ · 뷰티/패션 · 연예/뉴스 · 매거진 · 글쓰기 = 새 다섯
 *      · 메뉴 칸 = 맨 앞 「홈」 + 그 일곱(8칸 · 꺼짐은 메뉴 그대로) · 목록 정렬 = 최신순만(꺼짐 = 최신순 · 조회순)
 *      · 정렬 탭 줄 = 켬 0칸(그리지 않는다) · 꺼짐 2칸 — 목록 화면이 그 값으로 탭 줄을 거는가까지 본다
 *   ③ 글이 사는 곳(isCommunity)은 스위치와 무관하게 일곱(새 다섯 + 옛 둘)
 *   ④ slug · href · type 중복 0 · 옛 게시판은 writable: false · 모아보기 · 매거진은 isCommunity: false
 *   ⑤ 표에 가짜 게시판 한 줄을 더한 사본 → COMMUNITY_BOARDS · WRITABLE_BOARDS(켬) · 메뉴가 따라온다 ·
 *      sitemap · 목록 쿼리 · 베스트 · 홈 후보가 표에서 파생한다(손 목록이 아니다)
 *   ⑥ 스위치(`NEXT_PUBLIC_PIVOT_IA`)를 읽는 곳은 board-registry.ts 하나
 *   ⑦ 색 토큰 — 표 · 메뉴 칸(「홈」 포함)이 가리키는 색 토큰이 globals.css 에 전부 있다
 *
 * 스위치는 모듈을 읽을 때 정해지는 값이라, 상태마다 자식 프로세스로 표를 읽는다.
 * 🔴 다른 검사가 스위치 한쪽의 표를 볼 때는 `--dump-as on|off` 로 이 파일에 묻는다 —
 *    스위치를 켜고 끄는 일(env 이름을 아는 일)을 이 파일 밖에 두지 않는다(⑥).
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sortTabKeys, type BoardSort } from '../src/lib/list-query'

const REG = 'src/lib/board-registry.ts'

if (process.argv.includes('--dump')) {
  const target = process.argv[process.argv.indexOf('--dump') + 1] ?? join(process.cwd(), REG)
  const m = await import(pathToFileURL(target).href)
  console.log(JSON.stringify({
    pivot: m.PIVOT_IA,
    menu: m.MENU_BOARDS.map((b: { label: string }) => b.label),
    writable: m.WRITABLE_BOARDS.map((b: { slug: string }) => b.slug),
    writableTypes: m.WRITABLE_BOARD_TYPES,
    community: m.COMMUNITY_BOARDS.map((b: { type: string }) => b.type),
    rows: m.BOARD_REGISTRY,
    // 화면이 쓰는 스위치 파생값(08) — 다른 검사가 --dump-as 로 읽는다
    isWritable: Object.fromEntries(m.BOARD_REGISTRY.map((b: { slug: string }) => [b.slug, m.isWritableBoardSlug(b.slug)])),
    preselected: m.WRITE_PRESELECTED_BOARD_SLUG ?? null,
    browse: m.BROWSE_HREF ?? null,
    showTags: m.SHOW_TAGS ?? null,
    newcomers: m.HOME_NEWCOMERS ?? null,
    allOpen: m.ALL_POSTS_OPEN ?? null,
    menuCells: m.MENU_CELLS.map((c: { label: string }) => c.label),
    menuCellHrefs: m.MENU_CELLS.map((c: { href: string }) => c.href),
    sorts: m.OPEN_BOARD_SORTS,
    menuCellVars: m.MENU_CELLS.flatMap((c: { iconBgVar: string; iconStrokeVar: string; iconTextVar: string }) =>
      [c.iconBgVar, c.iconStrokeVar, c.iconTextVar]),
  }))
  process.exit(0)
}

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`) }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type Dump = {
  pivot: boolean; menu: string[]; writable: string[]; writableTypes: string[]; community: string[]
  menuCells: string[]; menuCellHrefs: string[]; sorts: string[]; menuCellVars: string[]
  rows: { type: string; slug: string; href: string; isCommunity: boolean; writable: boolean; showInMenu: boolean
    legacy: { writable: boolean; showInMenu: boolean }; iconBgVar: string; iconStrokeVar: string; iconTextVar: string }[]
}
function dump(pivot: 'on' | 'off', file?: string): Dump {
  const env = { ...process.env, NEXT_PUBLIC_PIVOT_IA: pivot === 'on' ? 'on' : '' }
  const out = execFileSync(process.execPath, [...process.execArgv, process.argv[1]!, '--dump', ...(file ? [file] : [])],
    { env, encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').at(-1)!) as Dump
}

if (process.argv.includes('--dump-as')) {
  const state = process.argv[process.argv.indexOf('--dump-as') + 1]
  if (state !== 'on' && state !== 'off') { console.error('--dump-as on|off'); process.exit(2) }
  console.log(JSON.stringify(dump(state)))
  process.exit(0)
}

console.log('══ 게시판 정본 표 · 전환 스위치 ══')
const off = dump('off')
const on = dump('on')

console.log('① 스위치 꺼짐 = 지금 운영')
check('PIVOT_IA = false', off.pivot === false)
check('메뉴 = 베스트 · 갱년기톡 · 자유게시판 · 매거진', same(off.menu, ['베스트', '갱년기톡', '자유게시판', '매거진']), off.menu.join(','))
check('글쓰기 = menopause · free', same(off.writable, ['menopause', 'free']), off.writable.join(','))
check('메뉴 칸 = 메뉴 그대로(「홈」 칸 없음)', same(off.menuCells, off.menu), off.menuCells.join(','))
check('정렬 = 최신순 · 조회순', same(off.sorts, ['latest', 'views']), off.sorts.join(','))
check('정렬 탭 줄 = 2칸', sortTabKeys(off.sorts as BoardSort[]).length === 2)

console.log('② 스위치 켬 = 전환 뒤')
check('PIVOT_IA = true', on.pivot === true)
check('메뉴 = 전체글 · 30대 · 40대 · 50대+ · 뷰티/패션 · 연예/뉴스 · 매거진',
  same(on.menu, ['전체글', '30대', '40대', '50대+', '뷰티/패션', '연예/뉴스', '매거진']), on.menu.join(','))
check('글쓰기 = 30s · 40s · 50plus · beauty · ent', same(on.writable, ['30s', '40s', '50plus', 'beauty', 'ent']), on.writable.join(','))
check('켬에서 옛 게시판 · 베스트는 메뉴에 없다', !on.menu.some((l) => ['갱년기톡', '자유게시판', '베스트'].includes(l)))
check('메뉴 칸 = 홈 + 메뉴 일곱(8칸 · 홈은 /)',
  same(on.menuCells, ['홈', ...on.menu]) && on.menuCellHrefs[0] === '/', on.menuCells.join(','))
check('정렬 = 최신순만(조회순 숨김)', same(on.sorts, ['latest']), on.sorts.join(','))
check('정렬 탭 줄 = 0칸(누를 것이 하나인 탭은 그리지 않는다)', sortTabKeys(on.sorts as BoardSort[]).length === 0)
{
  // 목록 화면이 그 값으로 탭 줄을 거는가 — 함수가 맞아도 화면이 안 쓰면 탭 줄은 그대로 그려진다
  const screen = readFileSync('src/components/features/BoardListScreen.tsx', 'utf8')
  check('BoardListScreen 이 sortTabKeys(OPEN_BOARD_SORTS) 로 탭을 고르고 빈 목록이면 탭 줄을 그리지 않는다',
    /sortTabKeys\(OPEN_BOARD_SORTS\)/.test(screen) && /SORT_TABS\.length > 0 \? \(\s*<nav aria-label="정렬"/.test(screen))
}

console.log('③ 글이 사는 곳은 스위치와 무관')
const seven = ['THIRTIES', 'FORTIES', 'FIFTIES_PLUS', 'BEAUTY', 'ENT', 'MENOPAUSE', 'FREE']
check('isCommunity = 새 다섯 + 옛 둘(꺼짐)', same([...off.community].sort(), [...seven].sort()), off.community.join(','))
check('isCommunity = 꺼짐과 켬이 같다', same(off.community, on.community))

console.log('④ 표 자체')
const rows = on.rows
const dup = (k: 'slug' | 'href' | 'type') => rows.length !== new Set(rows.map((r) => r[k])).size
check('slug 중복 0', !dup('slug'))
check('href 중복 0', !dup('href'))
check('type 중복 0', !dup('type'))
for (const t of ['MENOPAUSE', 'FREE']) {
  const r = rows.find((x) => x.type === t)
  check(`옛 게시판 ${t}: isCommunity · writable: false · showInMenu: false · 꺼짐에서는 쓰기 · 메뉴`,
    !!r && r.isCommunity && !r.writable && !r.showInMenu && r.legacy.writable && r.legacy.showInMenu)
}
for (const t of ['ALL', 'BEST', 'MAGAZINE']) {
  const r = rows.find((x) => x.type === t)
  check(`${t} 는 게시판이 아니다(isCommunity · writable 양쪽 false)`, !!r && !r.isCommunity && !r.writable && !r.legacy.writable)
}
check('writable 인 줄은 전부 isCommunity', rows.every((r) => (!r.writable && !r.legacy.writable) || r.isCommunity))
check('글쓰기 게시판 값 = Prisma BoardType 안(새 다섯은 0033 이 더한 값)',
  [...on.writableTypes, ...off.writableTypes].every((t) => readFileSync('prisma/schema.prisma', 'utf8')
    .split('enum BoardType {')[1]!.split('}')[0]!.split(/\s+/).includes(t)))

console.log('⑤ 표에 가짜 게시판 한 줄을 더하면 파생 목록이 따라온다')
{
  const dir = mkdtempSync(join(tmpdir(), 'board-registry-'))
  try {
    const src = readFileSync(REG, 'utf8')
    const anchor = '] as const satisfies readonly BoardMeta[]'
    if (!src.includes(anchor)) throw new Error('표 끝 표지를 찾지 못했다')
    const fake = `  {
    type: 'FAKE', slug: 'fake', label: '가짜', href: '/community/fake', isCommunity: true, writable: true, showInMenu: true,
    legacy: { writable: false, showInMenu: false }, icon: 'chat', iconBgVar: '--icon-30s-bg', iconStrokeVar: '--icon-30s-stroke',
    iconTextVar: '--icon-30s-text', emptyTitle: '', emptyBody: '', emptyCta: '',
  },
`
    const copy = join(dir, 'board-registry.ts')
    writeFileSync(copy, src.replace(anchor, `${fake}${anchor}`).replace('  MAGAZINE: 9,', '  MAGAZINE: 9,\n  FAKE: 10,'))
    const fOn = dump('on', copy)
    const fOff = dump('off', copy)
    check('COMMUNITY_BOARDS 에 가짜가 따라온다', fOn.community.includes('FAKE'))
    check('켬 — 글쓰기 · 메뉴에 가짜가 따라온다', fOn.writable.includes('fake') && fOn.menu.includes('가짜'))
    check('꺼짐 — 글쓰기 · 메뉴는 그대로(legacy 가 false)', same(fOff.writable, off.writable) && same(fOff.menu, off.menu))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // 글이 사는 곳을 읽는 자리 — 표에서 파생하는가(손 목록이면 가짜가 따라오지 못한다)
  const derives: [string, RegExp][] = [
    ['src/lib/search-targets.ts', /COMMUNITY_BOARDS|COMMUNITY_BOARD_TYPES/], // sitemap · RSS · IndexNow 의 글 범위
    ['src/lib/queries/posts.ts', /COMMUNITY_BOARDS|COMMUNITY_BOARD_TYPES/],
    ['src/lib/best-ranking-db.ts', /COMMUNITY_BOARDS|COMMUNITY_BOARD_TYPES/],
    ['src/lib/home-popular-views.ts', /COMMUNITY_BOARD_TYPES/],
  ]
  for (const [f, re] of derives) {
    const body = readFileSync(f, 'utf8')
    check(`${f} 가 표에서 파생한다 · 'MENOPAUSE' 'FREE' 손 목록 0`, re.test(body) && !/\[\s*'(MENOPAUSE|FREE)',\s*'(MENOPAUSE|FREE)'\s*\]/.test(body))
  }
}

console.log('⑥ 스위치를 읽는 곳은 한 곳')
{
  // 검사 셋은 읽는 곳이 아니라 스위치를 **넣는** 곳이다(꺼짐 · 켬 상태를 만들어 본다). 그 밖의 파일은 0 이어야 한다.
  // sitemap-db-check 는 표가 아니라 sitemap 모듈의 켬 · 꺼짐 동작을 재야 해서 --dump-as 로 대신할 수 없다(#937 · 격리 DB 전용).
  const setters = new Set([REG, 'scripts/board-registry-check.mts', 'scripts/display-counts-check.mts', 'scripts/sitemap-db-check.mts'])
  const hits = execFileSync('git', ['grep', '-l', 'NEXT_PUBLIC_PIVOT_IA', '--', 'src', 'scripts'], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).filter((f) => !setters.has(f))
  check('board-registry.ts 밖에서 NEXT_PUBLIC_PIVOT_IA 를 읽지 않는다', hits.length === 0, hits.join(','))
}

console.log('⑦ 색 토큰')
{
  const css = readFileSync('src/app/globals.css', 'utf8')
  // 「홈」 칸은 표 밖이라 켬의 메뉴 칸 토큰까지 같이 본다
  const vars = [...rows.flatMap((r) => [r.iconBgVar, r.iconStrokeVar, r.iconTextVar]), ...on.menuCellVars]
  const missing = vars.filter((v) => !new RegExp(`^\\s*${v}:\\s*#[0-9a-fA-F]{6};`, 'm').test(css))
  check('표 · 메뉴 칸이 가리키는 색 토큰이 globals.css 에 전부 있다', missing.length === 0, missing.join(','))
}

console.log(`\n게시판 정본 검사: ${pass} pass, ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
