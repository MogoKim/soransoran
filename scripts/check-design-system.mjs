#!/usr/bin/env node
/**
 * 디자인 시스템 검사 — 부품을 두고 손으로 조립한 자리를 센다
 *
 * 색 토큰 검사(check:tokens · check:contrast)는 「무슨 색인가」를 본다. 이 검사는 그 위층,
 * 「이 모양을 부품이 정했는가, 화면이 직접 정했는가」를 본다. 규칙: docs/operations/design-system.md
 *
 * 세는 단위는 JSX 요소 하나다. 줄 grep 이 아니라 파서로 푼 className 을 본다 —
 * 상수 · 템플릿 · cn() · 삼항을 거친 모양은 grep 에 안 잡힌다.
 *
 * 지금 있는 자리는 `design-system-baseline.json` 이 파일별로 잠근다.
 *   늘면 빨강 · 새 파일에 생기면 빨강 · 줄어도 빨강(기준을 같이 낮춘다 — 안 낮추면 그만큼 다시 늘 수 있다)
 * 🔴 통과시키려고 기준을 올리지 않는다. 부품을 쓰거나, 한 곳뿐인 모양이면 EXCEPTIONS 에 이유를 적는다.
 *
 *   node scripts/check-design-system.mjs                    검사
 *   node scripts/check-design-system.mjs --write-baseline   기준 다시 쓰기(줄였을 때만 — 늘어난 파일이 있으면 거절한다)
 *   node scripts/check-design-system.mjs --verbose          파일별 자리 · 못 푼 자리 줄 번호
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { collectConsts, parse, resolveClasses, toUnits } from './lib/class-resolve.mjs'

const ROOT = process.cwd()
const BASELINE_PATH = 'scripts/design-system-baseline.json'
const ROOTS = ['src/app', 'src/components']
/** 운영 콘솔은 다른 축이고(정본 §12-2), api 는 화면이 아니다 */
const OUT_OF_SCOPE = ['src/app/admin/', 'src/components/admin/', 'src/app/api/']

/** 부품 — 파일과 그 파일이 내보내는 컴포넌트. 부품 안에서는 모양을 정하는 것이 일이라 세지 않는다. */
const PARTS = {
  'src/components/ui/button.tsx': ['Button'],
  'src/components/ui/text-link.tsx': ['TextLink'],
  'src/components/ui/nav-row.tsx': ['NavRow'],
  'src/components/ui/section-header.tsx': ['SectionHeader'],
  'src/components/ui/list.tsx': ['List', 'ListRow'],
  'src/components/ui/meta-line.tsx': ['MetaLine'],
  'src/components/ui/quiet-box.tsx': ['QuietBox'],
  'src/components/ui/chip.tsx': ['Chip'],
  'src/components/ui/field.tsx': ['Field', 'FieldInput', 'FieldTextarea', 'FieldSelect', 'FieldPrompt'],
  'src/components/ui/choice.tsx': ['ChoiceCheck', 'ChoiceSwitch'],
  'src/components/ui/chevron.tsx': ['Chevron'],
  // 이 층보다 먼저 있던 공용 부품 — 폼 제출 버튼 · 목록 화면 머리(h1)
  'src/components/ui/ActionButton.tsx': ['ActionButton'],
  'src/components/ui/list-header.tsx': ['ListHeader'],
}
const PART_FILES = Object.keys(PARTS)
const PART_COMPONENTS = new Set(Object.values(PARTS).flat())

/**
 * 예외 — 부품으로 만들지 않고 파일 단위로 남기는 것. **이 배열이 단일 원천이다.**
 * 🔴 파일 이름으로만 적는다. 폴더 · 패턴으로 열면 그 안의 새 파일까지 조용히 빠진다.
 * 🔴 파일 하나를 통째로 연다 — 그 안의 다른 자리까지 안 세어진다. 부품으로 갈 것과 섞인 파일은
 *    예외로 열지 말고 남길 조각을 다른 파일로 떼어 그 파일만 적는다(예: PostActionBar 의 더보기 메뉴).
 * 🔴 자리가 0 인 파일은 적지 않는다 — 필요 없는 예외는 아래에서 빨강이다.
 */
const FRAME = '뼈대 · 고정 바'
const FLOATING = '떠 있는 것'
const EXTERNAL = '바깥 규칙이 정한 것'
const ONE_OFF = '고유 화면 조각'
const EXCEPTIONS = [
  { file: 'src/components/layouts/Header.tsx', group: FRAME, why: '화면 위에 붙는 바 — 경계 선이 필요하다' },
  { file: 'src/components/layouts/HeaderAuth.tsx', group: FRAME, why: '헤더 안 로그인 자리' },
  { file: 'src/components/layouts/HeaderBell.tsx', group: FRAME, why: '헤더 안 알림 종' },
  { file: 'src/components/layouts/IconMenu.tsx', group: FRAME, why: '게시판 색 아이콘 메뉴 행' },
  { file: 'src/components/layouts/Footer.tsx', group: FRAME, why: '화면 아래 바닥 — 경계 선이 필요하다' },
  { file: 'src/components/layouts/FAB.tsx', group: FRAME, why: '떠 있는 글쓰기 버튼' },
  { file: 'src/components/layouts/FontSizeToggle.tsx', group: FRAME, why: '글자 크기 3단계 토글' },
  { file: 'src/components/features/WriteTopBar.tsx', group: FRAME, why: '글쓰기 위 고정 바' },
  { file: 'src/components/features/WriteFooter.tsx', group: FRAME, why: '글쓰기 아래 고정 바' },
  { file: 'src/components/features/CommentDock.tsx', group: FRAME, why: '모바일 하단 댓글 진입 띠' },

  { file: 'src/components/ui/BottomSheet.tsx', group: FLOATING, why: '아래에서 올라오는 시트' },
  { file: 'src/components/ui/toast/toast-item.tsx', group: FLOATING, why: '토스트' },
  { file: 'src/components/features/signup-funnel/SignupPromptDialog.tsx', group: FLOATING, why: '가입 안내 대화상자' },
  { file: 'src/components/features/WriteLoginPrompt.tsx', group: FLOATING, why: '글쓰기 로그인 대화상자' },
  { file: 'src/components/features/ThreadNavProvider.tsx', group: FLOATING, why: '대화로 돌아가는 알약' },
  { file: 'src/components/features/PostActionMenus.tsx', group: FLOATING, why: '글 아래 공유 · 더보기 메뉴' },

  { file: 'src/components/features/KakaoSignInButton.tsx', group: EXTERNAL, why: '카카오 버튼 규정' },

  { file: 'src/components/features/login/LoginOnboarding.tsx', group: ONE_OFF, why: '로그인 소개 슬라이드' },
  { file: 'src/components/features/PostEditor.tsx', group: ONE_OFF, why: '편집기 툴바 · 본문 상자 · 유튜브 대화상자' },
  { file: 'src/components/features/MagazineBody.tsx', group: ONE_OFF, why: '본문 블록 — 소제목이 글의 일부다' },
  { file: 'src/app/privacy/page.tsx', group: ONE_OFF, why: '방침 표 3개' },
  { file: 'src/app/global-error.tsx', group: ONE_OFF, why: 'layout 이 실패한 화면 — globals.css 가 없을 수 있어 부품을 못 쓴다' },
]
const EXCEPTION_FILES = EXCEPTIONS.map((e) => e.file)

/** ⓐ 부품이 대신하는 맨 요소 */
const RAW_TAGS = new Set(['button', 'textarea', 'select', 'h2', 'input'])
/** 화면에 그려지지 않거나 브라우저가 그리는 입력 */
const INVISIBLE_INPUT = new Set(['hidden', 'file'])
/** ⓑ 모양 클래스 — 면 · 선 · 반경 · 링크색 · 그림자 */
const SHAPE = /^(bg-surface-.+|bg-cta|border(-.+)?|divide-.+|rounded(-.+)?|text-link|shadow(-.+)?)$/
/**
 * ⓓ 손으로 조립한 누르는 링크 — 면 · 선 없이 52px 만 건 `<a>` · `<Link>`.
 *    글자뿐인 「더 보기」 · 돌아가기 · 목록 한 줄이 여기 걸린다(NavRow · ListRow · TextLink standalone 자리).
 */
const LINK_TAGS = new Set(['a', 'Link'])
const HIT_AREA = 'min-h-[52px]'
/** ⓒ 부품에 넘기면 안 되는 것 — 부품의 className 은 바깥 여백 보정용이다 */
const PART_OVERRIDE = /^(text-(xs|sm|base|lg|xl|2xl|meta)|text-(content|brand|state)(-.+)?|bg-.+)$/

/** `md:hover:bg-cta` → `bg-cta`. 대괄호 안의 `:` 는 변형 구분이 아니다(`[&>li:first-child]:border-t`) */
export function stripVariants(cls) {
  let depth = 0
  let start = 0
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] === '[') depth++
    else if (cls[i] === ']') depth--
    else if (cls[i] === ':' && depth === 0) start = i + 1
  }
  return cls.slice(start).replace(/^!/, '')
}

function attribute(element, name) {
  return element.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === name)
}

function literalValue(attr) {
  const v = attr?.initializer
  if (!v) return null
  if (ts.isStringLiteral(v)) return v.text
  return ts.isJsxExpression(v) && v.expression && ts.isStringLiteralLike(v.expression) ? v.expression.text : null
}

/**
 * 파일 하나에서 손 조립 자리를 센다 — 순수 함수(파일을 읽지 않는다).
 *
 * spots       자리가 있는 줄 번호. 한 요소는 여러 이유에 걸려도 하나다
 * unresolved  className 을 끝까지 못 풀었고 자리로도 안 센 요소의 줄 번호 — 「없다」가 아니라 「못 읽었다」
 * shared      다른 파일에서 import 하는 역할 상수(TOUCH_MIN · TITLE_*) 사전
 */
export function countSpots(rel, text, { parts = PART_FILES, exceptions = EXCEPTION_FILES, shared = new Map() } = {}) {
  const result = { spots: [], unresolved: [] }
  if (parts.includes(rel) || exceptions.includes(rel)) return result
  const sf = parse(rel, text)
  const consts = new Map([...shared, ...collectConsts(sf)])

  const visit = (node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText()
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

      let missed = false
      const className = attribute(node, 'className')
      const classes = toUnits(resolveClasses(className?.initializer, consts, 0, () => { missed = true }))
        .join(' ')
        .split(/\s+/)
        .filter(Boolean)
        .map(stripVariants)

      const isRaw =
        RAW_TAGS.has(tag) && !(tag === 'input' && INVISIBLE_INPUT.has(literalValue(attribute(node, 'type'))))
      const isShaped = classes.some((c) => SHAPE.test(c))
      const isOverride = PART_COMPONENTS.has(tag) && classes.some((c) => PART_OVERRIDE.test(c))
      const isHandLink = LINK_TAGS.has(tag) && classes.includes(HIT_AREA)

      if (isRaw || isShaped || isOverride || isHandLink) result.spots.push(line)
      else if (missed) result.unresolved.push(line)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return result
}

/** 기준과 대조한다. 반환이 비면 통과 */
export function compareBaseline(actual, baseline) {
  const fail = []
  for (const [file, count] of actual) {
    const base = baseline[file]
    if (base === undefined) fail.push(`${file} — 기준에 없는 파일에 손 조립 자리 ${count}건`)
    else if (count > base) fail.push(`${file} — 손 조립 자리가 늘었다 (${base} → ${count})`)
    else if (count < base) fail.push(`${file} — 정리됐다 (${base} → ${count}). 기준을 낮추라: --write-baseline`)
  }
  for (const file of Object.keys(baseline)) {
    if (!actual.has(file)) fail.push(`${file} — 기준에 있는데 자리가 0 이거나 파일이 없다. 기준을 낮추라: --write-baseline`)
  }
  return fail
}

/** 검사기 자신을 먼저 확인한다 — 실제 소스를 읽지 않는 가짜 문자열만 쓴다 */
function selfTest() {
  const X = 'src/components/features/x.tsx'
  const n = (text, opts = {}, rel = X) => countSpots(rel, text, { parts: ['p.tsx'], exceptions: [], ...opts }).spots.length
  const jsx = (body, before = '') => `${before}\nexport const A = () => (${body})`

  const mustCatch = [
    ['맨 h2', jsx('<h2 className="text-lg font-bold">제목</h2>')],
    ['버튼 모양 링크', jsx('<Link className="inline-flex bg-cta text-cta-content" />')],
    ['부품에 면을 덮는 호출', jsx('<Button className="bg-surface-soft" />')],
    ['표준 밖 반경', jsx('<div className="rounded-xl p-4" />')],
    ['맨 button', jsx('<button className="bg-surface-page px-4" />')],
    ['색 없는 border 카드', jsx('<div className="border bg-surface-card" />')],
    ['상수를 거친 모양', jsx('<a className={X} />', "const X = 'bg-cta text-lg'")],
  ].map(([why, src]) => [`잡는다: ${why}`, n(src) >= 1])

  const card = jsx('<div className="rounded-xl border" />')
  mustCatch.push([
    '잡는다: 예외 목록에서 빠진 파일',
    n(card, { exceptions: [X] }) === 0 && n(card, { exceptions: [] }) === 1,
  ])

  const mustPass = [
    ['부품의 바깥 여백', n(jsx('<Button className="mt-4" />')) === 0],
    ['hidden 입력', n(jsx('<input type="hidden" name="a" />')) === 0],
    ['글자만 있는 문단', n(jsx('<p className="mt-2 text-sm text-content-muted" />')) === 0],
    ['부품 파일 자체', n(jsx('<button className="bg-cta" />'), {}, 'p.tsx') === 0],
  ].map(([why, ok]) => [`세지 않는다: ${why}`, ok])

  const extra = [
    ['손으로 조립한 누르는 링크를 센다(상수 경유 포함)',
      n(jsx('<Link className="inline-flex min-h-[52px] items-center text-sm" />')) === 1 &&
      n(jsx('<a className={`inline-flex ${T} text-sm`} />'), { shared: collectConsts(parse('t.ts', "export const T = 'min-h-[52px]'")) }) === 1 &&
      n(jsx('<div className="min-h-[52px]" />')) === 0],
    ['한 요소는 이유가 여럿이어도 하나', n(jsx('<button className="border rounded-lg bg-cta" />')) === 1],
    ['템플릿 · cn · 삼항 안의 모양을 센다',
      n(jsx("<><i className={`p-1 ${a ? 'border' : ''}`} /><b className={cn('p-1', on ? 'rounded-lg' : 'p-2')} /></>")) === 2],
    ['변형 접두를 뗀다',
      ['hover:bg-cta', 'md:enabled:rounded-lg', 'data-[a:b=true]:bg-surface-soft', '[&>li+li]:border-t', '!border']
        .every((c) => n(jsx(`<i className="${c}" />`)) === 1)],
    ['부품에 글자 크기 · 색을 덮는 호출을 센다', n(jsx('<><Chip className="text-lg" /><Field className="text-state-danger" /></>')) === 2],
    ['주석 속 className 은 세지 않는다', n('// <h2 className="border">\n/* <button> */') === 0],
    ['못 푼 className 을 숨기지 않는다',
      countSpots(X, jsx('<div className={className} />'), { exceptions: [] }).unresolved.length === 1],
    ['import 한 역할 상수는 못 푼 것이 아니다',
      countSpots(X, jsx('<a className={`p-1 ${T}`} />'), { shared: collectConsts(parse('t.ts', "export const T = 'min-h-0'")) }).unresolved.length === 0],
    ['기준 그대로면 통과', compareBaseline(new Map([['a', 2]]), { a: 2 }).length === 0],
    ['기준보다 늘면 실패', compareBaseline(new Map([['a', 3]]), { a: 2 }).length === 1],
    ['기준보다 줄어도 실패', compareBaseline(new Map([['a', 1]]), { a: 2 }).length === 1],
    ['기준에 없는 파일이면 실패', compareBaseline(new Map([['a', 2], ['b', 1]]), { a: 2 }).length === 1],
    ['기준에만 남은 파일이면 실패', compareBaseline(new Map(), { a: 2 }).length === 1],
  ]

  const checks = [...mustCatch, ...mustPass, ...extra]
  const failed = checks.filter(([, ok]) => !ok)
  if (failed.length) {
    console.error('🔴 디자인 시스템 검사 self-test 실패 — 검사기 자신이 고장났습니다:\n')
    for (const [why] of failed) console.error(`  ${why}`)
    process.exit(1)
  }
  return checks.length
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.tsx')) out.push(relative(ROOT, p))
  }
  return out
}

const selfTestCount = selfTest()

const stale = [...PART_FILES, ...EXCEPTION_FILES].filter((f) => !existsSync(join(ROOT, f)))
if (stale.length) {
  console.error('디자인 시스템 검사: PARTS · EXCEPTIONS 에 적힌 파일이 없습니다 (옮겼거나 지웠으면 목록도 고치세요):\n')
  for (const f of stale) console.error(`  ${f}`)
  process.exit(1)
}

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const shared = new Map(
  ['src/lib/spacing.ts', 'src/lib/typography.ts'].flatMap((f) => [...collectConsts(parse(f, read(f)))]),
)
const files = ROOTS.flatMap((r) => walk(join(ROOT, r)))
  .filter((rel) => !OUT_OF_SCOPE.some((p) => rel.startsWith(p)))
  .sort()

const idle = EXCEPTION_FILES.filter((rel) => countSpots(rel, read(rel), { shared, exceptions: [] }).spots.length === 0)
if (idle.length) {
  console.error('디자인 시스템 검사: 자리가 0 인 파일이 EXCEPTIONS 에 있습니다 — 필요 없는 예외는 지우세요:\n')
  for (const f of idle) console.error(`  ${f}`)
  process.exit(1)
}

const actual = new Map()
const unresolved = []
for (const rel of files) {
  const r = countSpots(rel, read(rel), { shared })
  if (r.spots.length) actual.set(rel, r.spots.length)
  unresolved.push(...r.unresolved.map((line) => `${rel}:${line}`))
  if (process.argv.includes('--verbose') && r.spots.length) console.log(`  ${rel}  ${r.spots.length}  (${r.spots.join(' · ')})`)
}
if (process.argv.includes('--verbose')) for (const u of unresolved) console.log(`  못 푼 className  ${u}`)

if (process.argv.includes('--write-baseline')) {
  // 🔴 이 명령은 낮출 때만 쓴다. 늘어난 자리를 기준에 받아 적으면 검사가 스스로를 끈다.
  const before = existsSync(join(ROOT, BASELINE_PATH)) ? JSON.parse(read(BASELINE_PATH)) : null
  const raised = before ? [...actual].filter(([file, count]) => count > (before[file] ?? 0)) : []
  if (raised.length) {
    console.error('기준을 올릴 수 없습니다 — 늘어난 자리는 부품으로 바꾸세요:\n')
    for (const [file, count] of raised) console.error(`  ${file}  ${before[file] ?? 0} → ${count}`)
    process.exit(1)
  }
  writeFileSync(join(ROOT, BASELINE_PATH), `${JSON.stringify(Object.fromEntries(actual), null, 2)}\n`)
  console.log(`기준을 다시 썼습니다 — ${BASELINE_PATH}`)
}

const fail = compareBaseline(actual, JSON.parse(read(BASELINE_PATH)))
const total = [...actual.values()].reduce((a, b) => a + b, 0)
const summary =
  `손 조립 자리 ${total} (파일 ${actual.size}) · 예외 파일 ${EXCEPTIONS.length} · 못 푼 className ${unresolved.length}`

if (fail.length) {
  console.error('손 조립 자리가 기준과 다릅니다:\n')
  for (const f of fail) console.error(`  ${f}`)
  console.error('\n🔴 늘었다면 기준을 올리지 말고 부품을 쓰세요 — docs/operations/design-system.md')
  console.error(summary)
  process.exit(1)
}
console.log(`디자인 시스템 검사 통과 (self-test ${selfTestCount}건)`)
console.log(summary)
