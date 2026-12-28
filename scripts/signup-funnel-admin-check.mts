#!/usr/bin/env tsx
/**
 * 가입 전환 어드민 검사 — reader gate · 누계 조건 · 0 채움 · 비율 표시 · 회원 공통 하위 탭 · 레거시 링크 제거.
 * 정책: 회원가입 전환 영역 정본(docs/operations/MEMBER-CONVERSION-CANON.md) §8-6 · §8-7 · §8-10 · §10.
 *
 *   tsx --tsconfig tsconfig.ops.json scripts/signup-funnel-admin-check.mts
 *
 * 🔴 DB 에 연결하지 않는다. reader 에는 호출을 세는(gate 가 닫히면 부르는 순간 실패로 남는) 대역을 넣는다.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SIGNUP_FUNNEL_RATIOS } from '../src/lib/signup-funnel'
import {
  CONVERSION_SCOPES,
  SIGNUP_FUNNEL_STEP_LABELS,
  buildConversionCounts,
  conversionGateNotice,
  formatRatio,
  ratioValue,
} from '../src/lib/signup-funnel-admin'
import { signupFunnelGate } from '../src/lib/signup-funnel-gate'
import { loadSignupConversion } from '../src/lib/queries/signup-funnel'

const ROOT = process.cwd()
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const code = (s: string) => s.replace(/^\s*(\*|\/\/|\/\*\*|\{\/\*).*$/gm, '')
const BASE = 'ddf1006ba1efc8f8442029fbc4b94e886095de26' // 이 단계 직전
const gitShow = (p: string) => execFileSync('git', ['show', `${BASE}:${p}`], { encoding: 'utf8' })

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const P = {
  admin: 'src/lib/signup-funnel-admin.ts',
  reader: 'src/lib/queries/signup-funnel.ts',
  tabs: 'src/components/admin/MemberAdminTabs.tsx',
  conversion: 'src/app/admin/(ops)/members/conversion/page.tsx',
  members: 'src/app/admin/(ops)/members/page.tsx',
  composition: 'src/app/admin/(ops)/members/composition/page.tsx',
  detail: 'src/app/admin/(ops)/members/[id]/page.tsx',
  nav: 'src/components/admin/AdminOpsNav.tsx',
}

// ─────────── 1. reader ───────────
console.log('\n■ 1. reader — gate 닫히면 DB 0 · 열리면 groupBy 한 번')
type Rows = Array<{ step: string; contentType: string; _sum: { count: number | null } }>
function fakeDb(rows: Rows) {
  const calls: unknown[] = []
  const db = { signupFunnelDaily: { groupBy: async (args: unknown) => { calls.push(args); return rows } } }
  return { db: db as unknown as Parameters<typeof loadSignupConversion>[0], calls }
}
const NOW = new Date('2026-10-06T15:30:00.000Z') // KST 2026-10-07 00:30
for (const env of [{}, { VERCEL_ENV: 'preview', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-01' }, { VERCEL_ENV: 'development', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-01' },
  { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: 'garbage' },
  { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-08' }]) {
  const f = fakeDb([])
  const r = await loadSignupConversion(f.db, env, NOW)
  check(`gate 닫힘 ${JSON.stringify(env)}: 집계 read 0 · counts 없음`, f.calls.length === 0 && r.counts === null && !r.gate.active)
}
{
  const f = fakeDb([
    { step: 'logged_out_view', contentType: 'community', _sum: { count: 30 } },
    { step: 'prompt_reach', contentType: 'community', _sum: { count: 12 } },
    { step: 'logged_out_view', contentType: 'magazine', _sum: { count: 10 } },
    { step: 'signup_complete', contentType: 'magazine', _sum: { count: 2 } },
    { step: 'prompt_impression', contentType: 'magazine', _sum: { count: null } },
  ])
  const r = await loadSignupConversion(f.db, { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-01' }, NOW)
  check('gate 열림: groupBy 정확히 1회', f.calls.length === 1)
  check('누계 조건: 시작일 이상 · 오늘(KST) 이하 · content_end · 허용 다섯 단계 · 두 유형 · count 합만',
    JSON.stringify(f.calls[0]) === JSON.stringify({
      by: ['step', 'contentType'],
      where: {
        day: { gte: '2026-10-01', lte: '2026-10-07' },
        entryPoint: 'content_end',
        step: { in: ['logged_out_view', 'prompt_reach', 'prompt_impression', 'auth_start', 'signup_complete'] },
        contentType: { in: ['community', 'magazine'] },
      },
      _sum: { count: true },
    }), JSON.stringify(f.calls[0]))
  const c = r.counts
  check('누락 조합 0 채움 · null 합은 0', c !== null && c.auth_start.community === 0 && c.auth_start.magazine === 0 && c.prompt_impression.magazine === 0)
  check('전체 = 커뮤니티 + 매거진', c !== null && c.logged_out_view.all === 40 && c.prompt_reach.all === 12 && c.signup_complete.all === 2)
  check('반환은 gate · 설정 시작일 · 숫자뿐', JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['configuredStartDay', 'counts', 'gate'])
    && Object.values(c ?? {}).every((v) => Object.values(v).every((n) => typeof n === 'number')))
}
{
  const counts = buildConversionCounts([
    { step: 'prompt_reach', contentType: 'community', count: 3 }, { step: 'page_view', contentType: 'community', count: 99 },
    { step: 'prompt_reach', contentType: 'board', count: 99 }, { step: 'prompt_reach', contentType: 'community', count: 2 },
  ])
  check('허용값 밖 줄은 버리고 같은 칸은 더한다', counts.prompt_reach.community === 5 && counts.prompt_reach.all === 5 && counts.prompt_reach.magazine === 0)
}

// ─────────── 1-1. 설정된 수집 시작일 ───────────
console.log('\n■ 1-1. 설정된 수집 시작일 — gate 와 무관하게 보이고 read 는 그대로')
for (const [name, env, status, start] of [
  ['미래 시작일 + Production', { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-08' }, '수집 전', '2026-10-08'],
  ['미래 시작일 + Preview', { VERCEL_ENV: 'preview', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-08' }, '비활성', '2026-10-08'],
  ['지난 시작일 + Preview', { VERCEL_ENV: 'preview', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-01' }, '비활성', '2026-10-01'],
  ['시작일 없음 + Production', { VERCEL_ENV: 'production' }, '수집 전', null],
  ['손상 시작일 + Production', { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-02-30' }, '수집 전', null],
  ['모양만 날짜인 값 + Production', { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: ' 2026-10-01' }, '수집 전', null],
] as const) {
  const f = fakeDb([])
  const r = await loadSignupConversion(f.db, env, NOW)
  check(`${name}: 상태 ${status} · 시작일 ${start ?? '—'} · read 0 · 표 없음`,
    conversionGateNotice(r.gate).status === status && r.configuredStartDay === start && f.calls.length === 0 && r.counts === null)
}
{
  const f = fakeDb([])
  const r = await loadSignupConversion(f.db, { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-01' }, NOW)
  check('활성: 설정 시작일 = gate 시작일 · groupBy 1회', r.gate.active && r.configuredStartDay === r.gate.startDay && f.calls.length === 1)
}
check('시작일 판정은 기존 isSignupFunnelDay 재사용 · 새 정규식 0', /const configuredStartDay = isSignupFunnelDay\(start\) \? start : null/.test(read(P.reader))
  && !/\\d\{4\}|new Date\(/.test(code(read(P.reader))))

// ─────────── 2. 비율 ───────────
console.log('\n■ 2. 비율 — 정의 재사용 · 분자/분모 · 산정 불가 · 자르지 않음')
check("표시 예: '12 / 30 · 40.0%'", formatRatio(12, 30) === '12 / 30 · 40.0%')
check("분모 0: '0 / 0 · 산정 불가'", formatRatio(0, 0) === '0 / 0 · 산정 불가' && formatRatio(5, 0) === '5 / 0 · 산정 불가')
check('100% 로 자르지 않는다', formatRatio(45, 30) === '45 / 30 · 150.0%')
{
  const counts = buildConversionCounts([
    { step: 'logged_out_view', contentType: 'community', count: 30 }, { step: 'prompt_reach', contentType: 'community', count: 12 },
    { step: 'logged_out_view', contentType: 'magazine', count: 10 }, { step: 'prompt_reach', contentType: 'magazine', count: 4 },
  ])
  const endReach = SIGNUP_FUNNEL_RATIOS[0]
  check('비율은 정의의 분자·분모로 계산 — 전체 16/40', ratioValue(endReach, counts, 'all') === '16 / 40 · 40.0%'
    && ratioValue(endReach, counts, 'community') === '12 / 30 · 40.0%' && ratioValue(endReach, counts, 'magazine') === '4 / 10 · 40.0%')
}
check('비율은 정의된 세 개 · signup_complete 비율 0', SIGNUP_FUNNEL_RATIOS.length === 3 && SIGNUP_FUNNEL_RATIOS.every((r) => !JSON.stringify(r).includes('signup_complete')))
const page = read(P.conversion)
const pageCode = code(page)
check('화면은 SIGNUP_FUNNEL_RATIOS 를 그대로 돌린다 · 화면 안 비율 계산·정의 0',
  /\{SIGNUP_FUNNEL_RATIOS\.map\(\(ratio\) =>/.test(page) && /ratioValue\(ratio, counts, scope\)/.test(page)
  && !/numerator:|denominator:|\* 100|toFixed/.test(pageCode))
check('가입 완료는 건수로만(signup_complete 비율 문구 0)', !/signup_complete/.test(pageCode) && !/가입 완료율|전환율/.test(pageCode))

// ─────────── 3. 화면 ───────────
console.log('\n■ 3. 가입 전환 화면 — 권한 먼저 · 상태 · 표 · 한계')
check('requireAdmin 확인 뒤에만 reader', page.indexOf('if (!ok) return null') > 0 && page.indexOf('if (!ok) return null') < page.indexOf('loadSignupConversion(')
  && page.indexOf('await requireAdmin()') < page.indexOf('if (!ok) return null'))
check('force-dynamic · env 는 gate 두 값만', page.includes("export const dynamic = 'force-dynamic'")
  && (pageCode.match(/process\.env\.[A-Z_]+/g) ?? []).sort().join() === 'process.env.SIGNUP_FUNNEL_COLLECTION_START,process.env.VERCEL_ENV')
check('수집 상태 · 설정 시작일 · 종료일 · 측정 시각', /notice\.status/.test(page) && /\{configuredStartDay \?\? '—'\}/.test(page)
  && /gate\.active \? gate\.today : '—'/.test(page) && /측정 시각 \$\{formatKst\(now\)\}/.test(page))
check('gate 닫힘이면 표 없음(시작 전을 0 으로 보이지 않음)', /\{counts \? \(/.test(page))
check('다섯 단계 이름', JSON.stringify(Object.values(SIGNUP_FUNNEL_STEP_LABELS)) === JSON.stringify(['콘텐츠 열람', '가입 제안 기준 도달', '가입 제안 노출', '카카오 시작', '확인된 가입 완료']))
check('범위: 전체 · 커뮤니티 · 매거진', JSON.stringify(CONVERSION_SCOPES) === JSON.stringify(['all', 'community', 'magazine']))
for (const [reason, env, status] of [['not_production', {}, '비활성'], ['start_invalid', { VERCEL_ENV: 'production' }, '수집 전'],
  ['before_start', { VERCEL_ENV: 'production', SIGNUP_FUNNEL_COLLECTION_START: '2026-10-08' }, '수집 전']] as const) {
  const n = conversionGateNotice(signupFunnelGate(env, NOW))
  check(`상태 ${reason}: ${status}${status === '수집 전' ? ' · UNKNOWN 안내' : ''}`, n.status === status && (status !== '수집 전' || n.description.includes('UNKNOWN')))
}
for (const phrase of ['고유 사람 수가 아니라', '다시 로그인한 경우', '로그아웃 상태의 운영자', '날짜 경계', '감사·과금급 증거가 아닙니다', '서버가 직접 증명한 값은 아닙니다', 'UNKNOWN'])
  check(`해석 한계: ${phrase}`, page.includes(phrase))
check('고객 구성 탭 안내(숫자 중복 0)', page.includes('「고객 구성」 탭이 셉니다'))
check('개인정보·회원/콘텐츠 목록·차트·기간 선택 0',
  !/prisma\.(user|post|comment|account)|nickname|email|phone|birth|<svg|chart|<select|<input|searchParams/i.test(pageCode))
check('client 조각 0', !/^'use client'/m.test(page) && !/^'use client'/m.test(read(P.tabs)))
const reader = read(P.reader)
check('reader: server-only · signupFunnelDaily groupBy 하나 · raw SQL 0 · 회원 값 0', /^import 'server-only'/m.test(reader)
  && (code(reader).match(/db\.signupFunnelDaily\.groupBy\(/g) ?? []).length === 1 && !/\$queryRaw|\$executeRaw|findMany|user|email/.test(code(reader)))
check('reader: writer 와 같은 gate 를 먼저 · 닫히면 read 전에 끝', /const gate = signupFunnelGate\(env, now\)[\s\S]{0,200}?if \(!gate\.active\) return \{ gate, configuredStartDay, counts: null \}\n\n\s*const groups = await db\.signupFunnelDaily\.groupBy/.test(reader))

// ─────────── 4. 공통 하위 탭 ───────────
console.log('\n■ 4. 회원 공통 하위 탭 · 레거시 링크 제거')
const tabs = read(P.tabs)
check('탭 셋 · 경로 · 이름', /\{ key: 'members', href: '\/admin\/members', label: '회원 관리' \}/.test(tabs)
  && /\{ key: 'composition', href: '\/admin\/members\/composition', label: '고객 구성' \}/.test(tabs)
  && /\{ key: 'conversion', href: '\/admin\/members\/conversion', label: '가입 전환' \}/.test(tabs))
check("현재 탭 aria-current='page' · 터치 52px", /aria-current=\{active \? 'page' : undefined\}/.test(tabs) && /min-h-\[52px\]/.test(tabs))
for (const [p, current] of [[P.members, 'members'], [P.composition, 'composition'], [P.conversion, 'conversion']] as const) {
  const s = read(p)
  check(`${current}: 같은 탭 컴포넌트 한 번`, (s.match(/<MemberAdminTabs current="([a-z]+)" \/>/g) ?? []).join() === `<MemberAdminTabs current="${current}" />`
    && s.includes("import MemberAdminTabs from '@/components/admin/MemberAdminTabs'"))
}
check('회원 상세에는 탭 없음', !read(P.detail).includes('MemberAdminTabs'))
const tabUsers = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[]).map((f) => f.split('\\').join('/'))
  .filter((f) => /\.(ts|tsx)$/.test(f) && read(join('src', f)).includes('<MemberAdminTabs')).sort()
check('탭을 그리는 곳은 세 화면뿐', JSON.stringify(tabUsers) === JSON.stringify([
  'app/admin/(ops)/members/composition/page.tsx', 'app/admin/(ops)/members/conversion/page.tsx', 'app/admin/(ops)/members/page.tsx',
]), tabUsers.join(', '))
const members = read(P.members)
const composition = read(P.composition)
check('회원 목록: 「고객 구성 보기 →」 링크 0 · 제목 「회원 관리」 · 미사용 Link import 0',
  !members.includes('고객 구성 보기') && /title="회원 관리"/.test(members) && !members.includes("import Link from 'next/link'"))
check('고객 구성: 「← 회원」 back 링크 0', !/backHref|backLabel|← 회원/.test(composition))
check('고객 구성: 낡은 정본 절 번호(v2.1 §7) 0', !composition.includes('v2.1 §7'))
// 🔴 Admin Golden Master(2026-10-22)가 AdminUi · AdminOpsNav 의 겉모습과 주석을 바꿨다. 두 파일 전체를
//    바이트로 고정하던 단언을, 그 고정이 지키려던 실제 계약 단언으로 바꾼다 — 메뉴 항목 · 탭 · 조회 · 고객 화면.
const GM_BASE = '7ad654fc2b4b5fcf4cfc367c4567ca62e0eb22c1' // Golden Master 직전 main
const DESIGN_B = 'ee6f9387fbcf0eb3670736cca08010b518d1ffdc' // 고객이 안 쓰는 --surface-app 삭제 · 주석 정리(값 변경 0)
const showAt = (rev: string, p: string) => execFileSync('git', ['show', `${rev}:${p}`], { encoding: 'utf8' })
const navNow = read(P.nav)
const navBase = showAt(GM_BASE, P.nav)
const opsItems = (s: string) => [...code(s).matchAll(/\{ href: '([^']+)', label: '([^']+)' \}/g)].map((m) => `${m[1]}=${m[2]}`)
// 🔴 과거 SHA 와의 바이트 동일 대신 지키려던 계약(목록 고정)을 리터럴로 직접 쓴다 — 정당한 확장은 이 목록을 고친다.
//    2026-11-16 창업자 결정 ④: 「답 기다리는 글」 추가로 7 → 8.
const OPS_EXPECTED = [
  '/admin=운영 홈', '/admin/reports=신고', '/admin/responses=답 기다리는 글', '/admin/content=게시글',
  '/admin/members=회원', '/admin/home=홈 노출', '/admin/banners=배너 관리', '/admin/compose=직접 작성',
]
check('운영 항목 8개 · 주소 · 이름 고정(새 상위 메뉴 0)', JSON.stringify(opsItems(navNow)) === JSON.stringify(OPS_EXPECTED), opsItems(navNow).join(', '))
const fromIsCurrent = (s: string) => code(s).slice(code(s).indexOf('export function isCurrent'))
check('현재 위치 판정(isCurrent) 그대로', fromIsCurrent(navNow).length > 0 && fromIsCurrent(navNow) === fromIsCurrent(navBase))
const sidebar = read('src/components/admin/AdminNav.tsx')
check('사이드바 「회원」 하위 메뉴는 탭 목록을 그대로 쓴다 · 하위 경로를 따로 적지 않는다',
  sidebar.includes("import { TABS as MEMBER_TABS } from '@/components/admin/MemberAdminTabs'") && /MEMBER_TABS\.map\(/.test(sidebar)
  && !/\/admin\/members\/(composition|conversion)/.test(code(sidebar)))
const ariaAll = sidebar.match(/aria-current=/g) ?? []
check("사이드바 현재 화면 표시는 모두 aria-current='page'(지금 화면 한 곳)", ariaAll.length > 0
  && ariaAll.length === (sidebar.match(/aria-current=\{on \? 'page' : undefined\}/g) ?? []).length)
check('탭 현재 표시: aria-current + 코랄 밑줄 + 굵은 글자', tabs.includes("? 'border-brand font-bold"))
check('탭 터치 크기: 모바일 52 · 데스크탑 44', /min-h-\[52px\]/.test(tabs) && /lg:min-h-\[44px\]/.test(tabs))
// 조회 블록 = 권한 확인부터 렌더 직전까지. 겉모습 보정이 조회 · 정렬 · 상한을 건드리지 않았는지 본다
const queryBlock = (s: string) => {
  const c = code(s)
  const a = c.indexOf('await requireAdmin()')
  const b = c.indexOf('\n  return (', a)
  return a > 0 && b > a ? c.slice(a, b) : ''
}
for (const p of [P.members, P.detail, P.composition, P.conversion]) {
  check(`${p}: 조회 블록(권한 확인 ~ 렌더 직전) 그대로`, queryBlock(read(p)) !== '' && queryBlock(read(p)) === queryBlock(showAt(GM_BASE, p)))
}
const importLines = (p: string) => [...read(p).matchAll(/^import .*$/gm)].map((m) => m[0])
check('회원 화면 · 탭 · 메뉴 import 에 D100 모듈 0',
  [P.members, P.detail, P.composition, P.conversion, P.tabs, P.nav, 'src/components/admin/AdminNav.tsx']
    .every((p) => importLines(p).every((l) => !/persona|d100|auto-ready|original-post|operator-reply|magazine/i.test(l))))
// 고객 화면 비개입 — globals.css 에서 운영 콘솔 구역 밖은 한 글자도 같다
const outsideAdmin = (css: string) => {
  const a = css.indexOf('운영 콘솔 전용 스코프')
  const b = css.indexOf('글 본문 — 쓰는 화면')
  return a > 0 && b > a ? css.slice(0, css.lastIndexOf('/*', a)) + css.slice(css.lastIndexOf('/*', b)) : ''
}
check('globals.css 운영 콘솔 구역 밖(고객 토큰 · 선택자) 그대로', outsideAdmin(read('src/app/globals.css')) !== ''
  && outsideAdmin(read('src/app/globals.css')) === outsideAdmin(showAt(DESIGN_B, 'src/app/globals.css')))

// ─────────── 5. 경계 ───────────
console.log('\n■ 5. 경계 — 공개 화면·인증·온보딩 변경 0 · import 고정')
// 이 단계 뒤 승인된 후속 보정 — 그 파일만 보정 commit 을 기준으로 고정하고 나머지는 BASE 그대로 본다
const APPROVED_FOLLOW_UPS: Record<string, string> = {
  'src/components/features/signup-funnel/SignupFunnelTracker.tsx': 'c9b0c8e0ed01b4d23275ea3b1016732320fd90fa', // dialog 비동기 로드
  'src/app/community/[boardSlug]/[postId]/page.tsx': '0d3eaf4aac2bcb1c5950b491ec029cf1071d55ae', // 게시판 변경 · 옛 주소 307
  'src/app/magazine/[slug]/page.tsx': '6b85977615d172dbe912243c5c354793974d34f7', // 디자인 시스템 A2 — 모양만 바뀐 커밋. 계측 · 동작 줄은 그대로다
  'src/components/features/CommentSection.tsx': '8b56a46859a2a797c823cb104035d02279475371', // 디자인 시스템 A2 — 모양만 바뀐 커밋. 계측 · 동작 줄은 그대로다
  'src/app/login/page.tsx': '44ba5753ec3c9f6316c1058f2889604047e3e486', // 디자인 시스템 B — 모양만 바뀐 커밋. 계측 · 동작 줄은 그대로다
  'src/components/features/onboarding/onboarding-form.tsx': '44ba5753ec3c9f6316c1058f2889604047e3e486', // 디자인 시스템 B — 모양만 바뀐 커밋. 계측 · 동작 줄은 그대로다
  'prisma/schema.prisma': 'ec147fa851c427a3ae17486895523acd44aa093c', // 상세 실노출 기록
}
const isAncestor = (rev: string) => { try { execFileSync('git', ['merge-base', '--is-ancestor', rev, 'HEAD']); return true } catch { return false } }
check('승인된 후속 보정 기준은 현재 HEAD 의 조상 commit', Object.values(APPROVED_FOLLOW_UPS).every(isAncestor))
const pinned = (p: string) => execFileSync('git', ['show', `${APPROVED_FOLLOW_UPS[p] ?? BASE}:${p}`], { encoding: 'utf8' })
const publicUnchanged = ['src/app/community/[boardSlug]/[postId]/page.tsx', 'src/app/magazine/[slug]/page.tsx', 'src/app/login/page.tsx',
  'src/lib/actions/onboarding.ts', 'src/components/features/onboarding/onboarding-form.tsx', 'src/components/features/CommentSection.tsx',
  'src/components/features/KakaoSignInButton.tsx', 'src/components/features/signup-funnel/SignupFunnelTracker.tsx', 'prisma/schema.prisma',
].filter((p) => read(p) !== pinned(p))
check('공개 화면·팝업·인증·온보딩·schema 변경 0', publicUnchanged.length === 0, publicUnchanged.join(', '))
const imports = (p: string) => [...read(p).matchAll(/^import .*$/gm)].map((m) => m[0])
check('reader import 고정(D100 0)', JSON.stringify(imports(P.reader)) === JSON.stringify([
  "import 'server-only'",
  "import type { PrismaClient } from '@prisma/client'",
  "import { SIGNUP_FUNNEL_CONTENT_TYPES, SIGNUP_FUNNEL_STEPS, isSignupFunnelDay } from '@/lib/signup-funnel'",
  "import { buildConversionCounts, type ConversionCounts } from '@/lib/signup-funnel-admin'",
  "import { signupFunnelGate, type SignupFunnelEnv, type SignupFunnelGate } from '@/lib/signup-funnel-gate'",
]))
check('계산 모듈 import 고정(D100 0)', JSON.stringify(imports(P.admin)) === JSON.stringify(['import {', "import type { SignupFunnelGate } from '@/lib/signup-funnel-gate'"]))
check('탭 import 는 Link 하나', JSON.stringify(imports(P.tabs)) === JSON.stringify(["import Link from 'next/link'"]))

// ─────────── 6. 정본 참조 ───────────
console.log('\n■ 6. 고객 구성 정본 참조 — 현재 절(§11) · 동작 diff 0')
const BEFORE_FIX = '8d2129e5c2bfed293fa12f71b706fbdd2330c4dc'
const COMPOSITION_FILES = ['scripts/customer-composition-db-check.mts', 'scripts/customer-composition-check.mts', 'src/lib/customer-composition.ts', 'src/lib/queries/customer-composition.ts']
const allText = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[]).map((f) => f.split('\\').join('/')).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => read(join('src', f)))
  .concat((readdirSync(join(ROOT, 'scripts')) as string[]).filter((f) => /\.(mts|ts|mjs)$/.test(f)).map((f) => read(join('scripts', f))))
check('낡은 정본 버전 번호 참조(v2.1 · v2.3 형태) 0', allText.every((s) => !/MEMBER-CONVERSION-CANON\.md v\d/.test(s)))
for (const p of COMPOSITION_FILES) {
  const now2 = read(p)
  const before = execFileSync('git', ['show', `${BEFORE_FIX}:${p}`], { encoding: 'utf8' })
  // 🔴 예외는 한 줄 — customer-composition-check 의 운영 메뉴 개수 단언(7 → 8, 2026-11-16 답 기다리는 글).
  //    메뉴 확장은 고객 구성 동작이 아니다. 그 줄만 양쪽에서 빼고 나머지는 그대로 바이트 대조한다.
  const withoutNavCount = (s: string) => code(s).split('\n').filter((l) => !l.includes("check('운영 메뉴는")).join('\n')
  check(`${p}: §11 참조 · 주석 밖 코드 diff 0`, now2.includes('회원가입 전환 영역 정본(docs/operations/MEMBER-CONVERSION-CANON.md) §11') && withoutNavCount(now2) === withoutNavCount(before))
}

console.log(`\n결과: ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
