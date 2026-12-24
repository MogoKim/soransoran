#!/usr/bin/env tsx
/**
 * 검색 성장 S4 — RSS(`/rss.xml`) · llms.txt · IndexNow 를 DB 없이 확인한다(소스 읽기 + 순수 함수 · 가짜 DB · 가짜 fetch).
 *
 *   1. sitemap · RSS · IndexNow 가 같은 글 범위(search-targets.ts SEARCH_TARGET_POST_WHERE)를 import 한다
 *   2. RSS 에 본문 전문이 없다(요약 120자 · content:encoded 0) · 색인 스위치 꺼짐 = 빈 채널(DB 0)
 *   3. llms.txt 금지 표현 0 · sitemap · RSS · 매거진 주소
 *   4. IndexNow — 키 없음 · 색인 꺼짐 · 0개 → 요청 0 / CRON_SECRET 없음 · 틀림 → 401
 *      새 글 1회 알림: 12분 창 경계 · 오래된 글에 새 댓글 0 · 수정 시각만 바뀐 글 0 · 예약(미래) 0
 *      자동(Persona) 글: 검색 자격 전 RSS · IndexNow 0 · 자격이 생긴 때가 창 안이면 1회(2026-12-23 🟣 A2 · A4)
 *   5. 배선 — vercel.json cron · 레이아웃 alternate · 라우트가 lib 를 부른다
 *      sitemap: `/sitemap.xml` = renderSitemapRoot(파일 1개면 urlset) · 파일 1개일 때 `/sitemap/0.xml` 301 → `/sitemap.xml`(SITE.url) ·
 *      robots 가 파일 수를 읽는다(2개 이상이면 파일마다 Sitemap 줄) — 2026-12-18 · 반례: 301 분기를 지우면 FAIL
 *
 * 사용법: npm run check:seo-s4
 */
import { readFileSync } from 'node:fs'
import { BRAND_BANNED_WORDS } from '../src/lib/content-guard'
import { SEARCH_INDEXABLE_WHERE } from '../src/lib/post-visibility'
import { COMMUNITY_BOARD_TYPES } from '../src/lib/board-registry'
import { SITE } from '../src/lib/brand'
import { RSS_PATH, SEARCH_TARGET_POST_WHERE } from '../src/lib/search-targets'
import { RSS_ITEM_LIMIT, loadRssItems, renderRss, toRssItem } from '../src/lib/rss'
import { renderLlmsTxt } from '../src/lib/llms-txt'
import {
  INDEXNOW_ENDPOINTS,
  INDEXNOW_MAX_URLS,
  INDEXNOW_WINDOW_MS,
  indexNowKey,
  newlyPublishedWhere,
  runIndexNowCron,
} from '../src/lib/indexnow'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const read = (f: string): string => readFileSync(f, 'utf8')
/** 주석을 뺀 코드 — 설명 주석이 이름을 말하는 것은 괜찮다 */
const code = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

// ─── 가짜 DB — where 를 실제로 행에 적용한다(모르는 조건이 오면 던진다 · 조용히 통과시키지 않는다) ───
type Row = {
  id: string
  boardType: string
  title: string
  content: string
  status: string
  isMicroSeed: boolean
  permanentNoindex: boolean
  createdAt: Date
  publishAt: Date | null
  /** 자동 글이면 Persona id · 실회원 글은 null */
  personaId: string | null
  /** 자동 글이 검색 자격(글+공개 댓글 ≥500자)을 얻은 때 */
  searchEligibleAt: Date | null
  /** 가짜 DB 에만 있는 칸 — where 가 이 칸을 보면 evaluator 가 던진다 */
  updatedAt: Date
  lastCommentAt: Date | null
}
type Where = Record<string, unknown>
const KNOWN = new Set(['status', 'isMicroSeed', 'permanentNoindex', 'boardType', 'createdAt', 'publishAt', 'id', 'personaId', 'searchEligibleAt'])
function matches(row: Row, where: Where): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'AND') {
      if (!(cond as Where[]).every((w) => matches(row, w))) return false
      continue
    }
    if (k === 'OR') {
      if (!(cond as Where[]).some((w) => matches(row, w))) return false
      continue
    }
    if (!KNOWN.has(k)) throw new Error(`가짜 DB 가 모르는 조건: ${k}`)
    const v = (row as unknown as Record<string, unknown>)[k]
    if (cond === null) {
      if (v !== null) return false
    } else if (cond instanceof Date || typeof cond !== 'object') {
      if (cond instanceof Date ? !(v instanceof Date && v.getTime() === cond.getTime()) : v !== cond) return false
    } else {
      const c = cond as { in?: unknown[]; gte?: Date; lte?: Date; not?: unknown }
      // 이 가짜 DB 가 아는 연산자는 in · gte · lte · not(null) 뿐이다 — 모르는 연산자도 던진다
      const unknownOp = Object.keys(c).find((op) => !['in', 'gte', 'lte', 'not'].includes(op))
      if (unknownOp) throw new Error(`가짜 DB 가 모르는 연산자: ${k}.${unknownOp}`)
      if ('not' in c && c.not !== null) throw new Error(`가짜 DB 는 not: null 만 안다: ${k}`)
      if ('not' in c && v === null) return false
      if (c.in && !c.in.includes(v)) return false
      if (c.gte && !(v instanceof Date && v >= c.gte)) return false
      if (c.lte && !(v instanceof Date && v <= c.lte)) return false
    }
  }
  return true
}
type FindArgs = { where: Where; select: Record<string, boolean>; take?: number }
function fakeDb(rows: Row[]) {
  const calls: FindArgs[] = []
  const db = {
    post: {
      findMany: async (args: FindArgs) => {
        calls.push(args)
        return rows
          .filter((r) => matches(r, args.where))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, args.take ?? rows.length)
          .map((r) => Object.fromEntries(Object.keys(args.select).map((k) => [k, (r as unknown as Record<string, unknown>)[k]])))
      },
    },
  }
  return { db: db as unknown as Parameters<typeof loadRssItems>[0], calls }
}
const NOW = new Date('2026-12-04T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const MIN = 60 * 1000
let seq = 0
const row = (over: Partial<Row>): Row => ({
  id: `p${(seq += 1)}`,
  boardType: 'THIRTIES',
  title: '제목',
  content: '본문',
  status: 'PUBLISHED',
  isMicroSeed: false,
  permanentNoindex: false,
  createdAt: ago(60 * MIN),
  publishAt: null,
  personaId: null,
  searchEligibleAt: null,
  updatedAt: ago(60 * MIN),
  lastCommentAt: null,
  ...over,
})

const SECRET = 'cron-secret-0123456789abcdef0123456789'
const KEY = 'abcdefghijklmnopqrstuvwxyz012345'
const AUTH = `Bearer ${SECRET}`
const ENV_ON = { CRON_SECRET: SECRET, INDEXNOW_KEY: KEY, SORAN_ALLOW_INDEXING: 'true' }
function fakeFetch(mode: 'ok' | 'throw' = 'ok') {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (mode === 'throw') throw new Error('network')
    return { status: 200 }
  }
  return { fn, calls }
}
const silent = () => {}

console.log('1. 세 소비자가 같은 글 범위')
{
  const expected = { ...SEARCH_INDEXABLE_WHERE, boardType: { in: [...COMMUNITY_BOARD_TYPES] } }
  check('SEARCH_TARGET_POST_WHERE = 색인 대상(SEARCH_INDEXABLE_WHERE) + 커뮤니티 게시판', JSON.stringify(SEARCH_TARGET_POST_WHERE) === JSON.stringify(expected))
  const IMPORT = /import \{[^}]*\bSEARCH_TARGET_POST_WHERE\b[^}]*\} from '@\/lib\/search-targets'/
  for (const f of ['src/lib/sitemap-files.ts', 'src/lib/rss.ts', 'src/lib/indexnow.ts']) {
    const body = read(f)
    check(`${f} 가 search-targets 의 SEARCH_TARGET_POST_WHERE 를 import`, IMPORT.test(body))
    check(`${f} 에 판정 조각 직접 조립 0(SEARCH_INDEXABLE_WHERE · COMMUNITY_BOARD_TYPES · 주석 밖)`, !/\bSEARCH_INDEXABLE_WHERE\b|\bCOMMUNITY_BOARD_TYPES\b/.test(code(f)))
  }
  const { db, calls } = fakeDb([])
  await loadRssItems(db, { SORAN_ALLOW_INDEXING: 'true' })
  // 🔴 값으로 대조한다 — CI 의 tsx 는 `@/lib` 와 `../src/lib` 를 다른 모듈 인스턴스로 읽을 수 있다(같은 객체 비교는 로컬에서만 참)
  const same = (a: unknown) => JSON.stringify(a) === JSON.stringify(SEARCH_TARGET_POST_WHERE)
  check('RSS 조회 where 가 SEARCH_TARGET_POST_WHERE 그대로', same(calls[0]?.where))
  const w = newlyPublishedWhere(NOW) as { AND: unknown[] }
  check('IndexNow 조회 where 가 SEARCH_TARGET_POST_WHERE 를 AND 로 품는다', Array.isArray(w.AND) && same(w.AND[0]))
}

console.log('\n2. RSS — 요약만 · 색인 꺼짐 = 빈 채널')
{
  const tail = '끝자락표식'
  const long = `<p>${'가나다라마바사 '.repeat(60)}${tail}</p><p><img src="https://example.com/a.jpg"></p>`
  const item = toRssItem({ id: 'x1', boardType: 'THIRTIES', title: 'A & <B>', content: long, createdAt: NOW, publishAt: null })
  const xml = renderRss([item], NOW)
  check('description 120자 이하', item.description.length <= 120, String(item.description.length))
  check('본문 끝 글자가 피드에 없다(전문 아님)', !xml.includes(tail))
  check('content:encoded 0 · 본문 태그 0', !/content:encoded/.test(xml) && !/&lt;p&gt;|<p>/.test(xml))
  check('rss.ts 에 content:encoded 0(주석 밖)', !/content:encoded/.test(code('src/lib/rss.ts')))
  check('제목 XML 이스케이프', xml.includes('<title>A &amp; &lt;B&gt;</title>'))
  check('링크 = canonical 주소(SITE.url + postHref)', xml.includes(`<link>${SITE.url}/post/x1</link>`) || xml.includes(`<link>${SITE.url}/community/`))
  check('pubDate RFC 822', xml.includes(`<pubDate>${NOW.toUTCString()}</pubDate>`))
  check('self 링크 = /rss.xml', xml.includes(`${SITE.url}${RSS_PATH}`) && RSS_PATH === '/rss.xml')

  const rows = Array.from({ length: 60 }, (_, i) => row({ createdAt: ago(i * MIN) }))
  rows.push(row({ isMicroSeed: true, createdAt: NOW }), row({ permanentNoindex: true, createdAt: NOW }), row({ status: 'HIDDEN', createdAt: NOW }), row({ boardType: 'MAGAZINE', createdAt: NOW }))
  const on = fakeDb(rows)
  const items = await loadRssItems(on.db, { SORAN_ALLOW_INDEXING: 'true' })
  check(`최신 ${RSS_ITEM_LIMIT}편 · 색인 대상 밖 0`, items.length === RSS_ITEM_LIMIT && on.calls[0]?.take === RSS_ITEM_LIMIT, String(items.length))
  check('select 에 본문 외 개인 칸 0', JSON.stringify(Object.keys(on.calls[0]?.select ?? {}).sort()) === JSON.stringify(['boardType', 'content', 'createdAt', 'id', 'publishAt', 'title']))
  // 자동(Persona) 글 — 검색 자격(searchEligibleAt) 전에는 RSS 0 · 뒤에는 1(2026-12-23 🟣 A2)
  const thin = row({ personaId: 'persona-a', createdAt: NOW })
  const thick = row({ personaId: 'persona-b', createdAt: NOW, searchEligibleAt: ago(5 * MIN) })
  const member = row({ createdAt: NOW })
  const pick = async (rs: Row[]) => new Set((await loadRssItems(fakeDb(rs).db, { SORAN_ALLOW_INDEXING: 'true' })).map((i) => i.link.split('/').at(-1)))
  const persona = await pick([thin, thick, member])
  check('🔴 반례: 자격 전 자동 글은 RSS 0편', !persona.has(thin.id))
  check('자격을 얻은 자동 글은 RSS 1편 · 실회원 글은 칸 없이도 1편', persona.has(thick.id) && persona.has(member.id) && persona.size === 2, [...persona].join(','))
  const off = fakeDb(rows)
  const none = await loadRssItems(off.db, {})
  check('색인 스위치 꺼짐 → 0편 · DB 0', none.length === 0 && off.calls.length === 0)
  check('빈 채널도 유효한 RSS(item 0)', /<channel>[\s\S]*<\/channel>/.test(renderRss([], NOW)) && !renderRss([], NOW).includes('<item>'))
  check('/rss.xml 라우트가 loadRssItems · renderRss', /loadRssItems\(prisma\)/.test(read('src/app/rss.xml/route.ts')) && /renderRss\(/.test(read('src/app/rss.xml/route.ts')))
  check('상세 meta description 과 같은 함수(postMetaDescription)', /postMetaDescription\(post\.content\)/.test(read('src/lib/post-detail-route.ts')) && /postMetaDescription/.test(read('src/lib/rss.ts')))
}

console.log('\n3. llms.txt')
{
  const txt = renderLlmsTxt()
  const banned = BRAND_BANNED_WORDS.filter((w) => txt.includes(w))
  check('금지 표현 0', banned.length === 0, banned.join(','))
  check('소개 = SITE.description', txt.includes(SITE.description))
  check('sitemap · RSS · 매거진 주소', txt.includes(`${SITE.url}/sitemap.xml`) && txt.includes(`${SITE.url}/rss.xml`) && txt.includes(`${SITE.url}/magazine`))
  check('/llms.txt 라우트가 renderLlmsTxt', /renderLlmsTxt\(\)/.test(read('src/app/llms.txt/route.ts')))
  const routeFiles = ['src/lib/llms-txt.ts', 'src/app/llms.txt/route.ts', 'src/lib/rss.ts', 'src/lib/indexnow.ts', 'src/lib/search-targets.ts']
  const bannedSrc = routeFiles.filter((f) => BRAND_BANNED_WORDS.some((w) => read(f).includes(w)))
  check('새 파일 소스(주석 포함) 금지 표현 0', bannedSrc.length === 0, bannedSrc.join(','))
}

console.log('\n4. IndexNow')
{
  const base = [row({ createdAt: ago(1 * MIN) })]
  const run = async (opts: { env?: Record<string, string>; auth?: string | null; rows?: Row[]; fetchMode?: 'ok' | 'throw' }) => {
    const f = fakeFetch(opts.fetchMode)
    const d = fakeDb(opts.rows ?? base)
    const r = await runIndexNowCron({ authorization: opts.auth === undefined ? AUTH : opts.auth, env: opts.env ?? ENV_ON, db: d.db, now: NOW, fetch: f.fn, log: silent })
    return { r, fetches: f.calls, dbCalls: d.calls }
  }

  {
    const { r, fetches, dbCalls } = await run({ env: { CRON_SECRET: SECRET, SORAN_ALLOW_INDEXING: 'true' } })
    check('INDEXNOW_KEY 없음 → 요청 0 · DB 0 · 200', fetches.length === 0 && dbCalls.length === 0 && r.status === 200)
  }
  {
    const { fetches } = await run({ env: { ...ENV_ON, INDEXNOW_KEY: 'short' } })
    check('꼴이 틀린 키 → 요청 0', fetches.length === 0 && indexNowKey({ INDEXNOW_KEY: 'short' }) === null && indexNowKey({ INDEXNOW_KEY: 'bad key with space 1234' }) === null)
  }
  {
    const { r, fetches } = await run({ env: { INDEXNOW_KEY: KEY, SORAN_ALLOW_INDEXING: 'true' } })
    check('CRON_SECRET 없음 → 401 · 요청 0', r.status === 401 && fetches.length === 0)
  }
  {
    const { r, fetches } = await run({ auth: 'Bearer wrong' })
    const { r: r2 } = await run({ auth: null })
    check('인증 틀림 · 없음 → 401', r.status === 401 && r2.status === 401 && fetches.length === 0)
  }
  {
    const { r, fetches, dbCalls } = await run({ env: { CRON_SECRET: SECRET, INDEXNOW_KEY: KEY } })
    check('색인 스위치 꺼짐 → 요청 0 · DB 0', r.status === 200 && fetches.length === 0 && dbCalls.length === 0)
  }
  {
    const { r, fetches } = await run({ rows: [row({ createdAt: ago(2 * 60 * MIN) })] })
    check('창 안 새 글 0개 → 요청 0', r.status === 200 && fetches.length === 0 && 'urls' in r.body && r.body.urls === 0)
  }
  {
    check('창 = 12분', INDEXNOW_WINDOW_MS === 12 * MIN)
    const edge = row({ createdAt: ago(12 * MIN) })
    const past = row({ createdAt: ago(12 * MIN + 1) })
    const now = row({ createdAt: NOW })
    const future = row({ createdAt: ago(1 * MIN), publishAt: new Date(NOW.getTime() + 1) })
    const scheduledIn = row({ createdAt: ago(5 * 60 * MIN), publishAt: ago(3 * MIN) })
    const scheduledOld = row({ createdAt: ago(1 * MIN), publishAt: ago(13 * MIN) })
    const commented = row({ createdAt: ago(3 * 24 * 60 * MIN), lastCommentAt: ago(1 * MIN) })
    const touched = row({ createdAt: ago(3 * 24 * 60 * MIN), updatedAt: ago(1 * MIN) })
    const micro = row({ createdAt: ago(1 * MIN), isMicroSeed: true })
    const noindex = row({ createdAt: ago(1 * MIN), permanentNoindex: true })
    const hidden = row({ createdAt: ago(1 * MIN), status: 'HIDDEN' })
    const { fetches } = await run({ rows: [edge, past, now, future, scheduledIn, scheduledOld, commented, touched, micro, noindex, hidden] })
    const urls = new Set<string>(fetches[0] ? (JSON.parse(String(fetches[0].init.body)) as { urlList: string[] }).urlList : [])
    const has = (r: Row) => [...urls].some((u) => u.endsWith(`/${r.id}`))
    check('경계: 정확히 12분 전 공개 = 대상', has(edge))
    check('경계: 12분 + 1ms 전 = 대상 아님', !has(past))
    check('지금 공개 = 대상', has(now))
    check('미래 공개 시각(예약) = 대상 아님', !has(future))
    check('공개 시각(publishAt)이 창 안이면 대상 · createdAt 이 오래돼도', has(scheduledIn))
    check('공개 시각(publishAt)이 창 밖이면 대상 아님 · createdAt 이 새것이어도', !has(scheduledOld))
    check('🔴 오래된 글에 새 댓글 → 대상 아님(갱신은 sitemap lastmod)', !has(commented))
    check('🔴 수정 시각만 바뀐 글 → 대상 아님', !has(touched))
    check('Micro Seed · 영구 noindex · 숨김 → 대상 아님', !has(micro) && !has(noindex) && !has(hidden))
    check('대상 정확히 3개', urls.size === 3, String(urls.size))
    const w = JSON.stringify(newlyPublishedWhere(NOW))
    check('where 에 댓글 · 수정 시각 조건 0', !/comments|updatedAt|lastComment/.test(w))
  }
  {
    // 자동(Persona) 글 — 자격이 생긴 때(searchEligibleAt)가 검색에 처음 알리는 때다(2026-12-23 🟣 A4)
    const filledIn = row({ createdAt: ago(3 * 24 * 60 * MIN), personaId: 'persona-a', searchEligibleAt: ago(5 * MIN) })
    const filledOut = row({ createdAt: ago(3 * 24 * 60 * MIN), personaId: 'persona-b', searchEligibleAt: ago(12 * MIN + 1) })
    const thinNew = row({ createdAt: ago(1 * MIN), personaId: 'persona-c' })
    const { fetches } = await run({ rows: [filledIn, filledOut, thinNew] })
    const urls = new Set<string>(fetches[0] ? (JSON.parse(String(fetches[0].init.body)) as { urlList: string[] }).urlList : [])
    const has = (r: Row) => [...urls].some((u) => u.endsWith(`/${r.id}`))
    check('자동 글 — 자격이 생긴 때가 창 안이면 대상(공개는 사흘 전이어도) · URL 1', has(filledIn) && urls.size === 1, String(urls.size))
    check('🔴 반례: 자격이 생긴 때가 창 밖이면 대상 아님 · 자격 전 새 자동 글도 대상 아님', !has(filledOut) && !has(thinNew))
  }
  {
    const { r, fetches, dbCalls } = await run({})
    const body = fetches[0] ? (JSON.parse(String(fetches[0].init.body)) as Record<string, unknown>) : {}
    check('두 곳에 POST(api.indexnow.org · searchadvisor.naver.com)', fetches.length === 2 && JSON.stringify(fetches.map((f) => f.url)) === JSON.stringify([...INDEXNOW_ENDPOINTS]) && fetches.every((f) => f.init.method === 'POST'))
    check('JSON 본문 host · key · keyLocation · urlList', body.host === new URL(SITE.url).host && body.key === KEY && body.keyLocation === `${SITE.url}/indexnow-key.txt` && Array.isArray(body.urlList) && (body.urlList as unknown[]).length === 1)
    check('타임아웃 signal', fetches.every((f) => f.init.signal instanceof AbortSignal))
    check('읽기 칸 최소(id · boardType) · 상한 1000', JSON.stringify(Object.keys(dbCalls[0]?.select ?? {}).sort()) === JSON.stringify(['boardType', 'id']) && dbCalls[0]?.take === INDEXNOW_MAX_URLS && INDEXNOW_MAX_URLS === 1000)
    check('성공 응답 200', r.status === 200)
  }
  {
    const { r } = await run({ fetchMode: 'throw' })
    check('보내기 실패는 막지 않는다(200 · status null)', r.status === 200 && 'results' in r.body && r.body.results.every((x) => x.status === null))
  }
  {
    const lib = code('src/lib/indexnow.ts')
    check('indexnow.ts 에 updatedAt · postLastModified 사용 0(주석 밖)', !/\bupdatedAt\b/.test(lib) && !/\bpostLastModified\b/.test(lib))
    check('인증 = post-exposure-cleanup 과 같은 validCleanupAuthorization', /validCleanupAuthorization\(input\.authorization, input\.env\.CRON_SECRET\)/.test(lib))
    check('DB 쓰기 0(create · update · delete · upsert · $executeRaw · $queryRaw)', !/\.(create|update|delete|upsert|createMany|updateMany|deleteMany)\(|\$executeRaw|\$queryRaw/.test(lib))
  }
}

console.log('\n5. 배선')
{
  const vercel = JSON.parse(read('vercel.json')) as { crons: { path: string; schedule: string }[] }
  check('vercel.json cron /api/internal/indexnow · */10', vercel.crons.some((c) => c.path === '/api/internal/indexnow' && c.schedule === '*/10 * * * *'))
  const route = read('src/app/api/internal/indexnow/route.ts')
  check('cron 라우트가 authorization 헤더 · process.env · prisma 를 넘긴다', /authorization: request\.headers\.get\('authorization'\)/.test(route) && /env: process\.env/.test(route) && /db: prisma/.test(route))
  check('키 파일 라우트 — 키 없으면 404', /if \(!key\) return new Response\('Not Found', \{ status: 404 \}\)/.test(read('src/app/indexnow-key.txt/route.ts')))
  check('레이아웃 RSS alternate', /<link rel="alternate" type="application\/rss\+xml"[^>]*href=\{RSS_PATH\}/.test(read('src/app/layout.tsx')))
  check('robots 가 같은 색인 스위치(isIndexingAllowed)', /isIndexingAllowed\(\)/.test(read('src/app/robots.ts')))

  // sitemap — 파일 1개면 목차 층이 없다(2026-12-18 · seo-index-policy 문서 sitemap 절)
  const ROOT_ROUTE = 'src/app/sitemap.xml/route.ts'
  const FILE_ROUTE = 'src/app/sitemap/[file]/route.ts'
  check('/sitemap.xml 라우트가 renderSitemapRoot(prisma) 하나 · 목차를 직접 내지 않는다',
    /renderSitemapRoot\(prisma\)/.test(code(ROOT_ROUTE)) && !/renderSitemapIndex/.test(code(ROOT_ROUTE)))
  const REDIRECT_301 = /if \(id === 0 && files === 1\) \{\s*return Response\.redirect\(new URL\('\/sitemap\.xml', SITE\.url\), 301\)/
  const fileRoute = code(FILE_ROUTE)
  check('파일 1개일 때 /sitemap/0.xml → 301 /sitemap.xml(SITE.url 기준 절대 주소)', REDIRECT_301.test(fileRoute))
  // 반례 — 301 분기를 지운 라우트는 위 단언이 FAIL 이어야 한다(죽은 검사가 아니다)
  const without301 = fileRoute.replace(/\s*if \(id === 0 && files === 1\) \{[^}]*\}/, '')
  check('반례: 301 분기를 지우면 위 단언 FAIL', without301 !== fileRoute && !REDIRECT_301.test(without301) && !/Response\.redirect|status: 301/.test(without301))
  const robotsCode = code('src/app/robots.ts')
  check('robots 가 sitemap 파일 수를 읽는다(countSitemapFiles · 2개 이상이면 sitemapFileUrl 줄) · 요청마다(force-dynamic)',
    /countSitemapFiles\(prisma\)/.test(robotsCode) && /sitemapFileUrl\(id\)/.test(robotsCode) && /export const dynamic = 'force-dynamic'/.test(robotsCode))
}

console.log(`\n${fail === 0 ? '✅ PASS' : '🔴 FAIL'} — ${pass} 통과 · ${fail} 실패`)
if (fail > 0) process.exit(1)
