#!/usr/bin/env tsx
/**
 * 회원 로그인 저장 · 실회원 조건 — **실제 Postgres** 에서 확인한다.
 *
 *   ① 앱의 실제 로그인 처리(src/lib/auth.ts handlers)로 카카오 가입 · 재로그인을 끝까지 돌린다.
 *      카카오 서버만 가짜다(fetch 대역 · 외부 호출 0). Account 연결은 그대로이고 토큰 칸은 비어야 한다.
 *      앱에서 온 로그인은 확인값(state)이 맞아야만 끝나고, 브라우저 로그인은 그대로인지도 본다.
 *   ② 실회원 조건 — 애플 회원이 없으면 카카오만 보던 때와 결과가 같고, 있으면 실회원으로 센다.
 *      조건을 읽는 실제 함수(베스트 · 홈 인기 · 고객 구성)와 신고 화면을 그대로 부른다.
 *
 * 🔴 운영 DB 에 절대 붙이지 않는다. 아래 가드가 주소를 보고 아니면 즉시 멈춘다.
 *    DB 를 비우므로 일회용 DB 에서만 돈다.
 */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { ReactElement, ReactNode } from 'react'
import type { Prisma } from '@prisma/client'

const DB_URL = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]+@127\.0\.0\.1:\d+\/soran_test$/.test(DB_URL) || process.env.SORAN_ISOLATED_DB !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다. 멈춘다.')
  process.exit(2)
}

// 앱 모듈을 읽기 전에 시험값을 고정한다 — provider 가 모듈을 읽을 때 env 를 집는다.
const ORIGIN = 'http://localhost:3000'
process.env.KAKAO_CLIENT_ID = 'check-client'
process.env.KAKAO_CLIENT_SECRET = 'check-secret'
process.env.AUTH_SECRET = 'check-only-secret'
delete process.env.AUTH_URL
delete process.env.NEXTAUTH_URL
delete process.env.SIGNUP_ALLOWLIST
delete process.env.SORAN_ADMIN_EMAILS

const require = createRequire(import.meta.url)
// 🔴 auth 와 next/server 는 `typeof import` 로 타입을 끌어오지 않는다. Next 전역 타입이 따라 들어와
//    scripts 전체의 ProcessEnv 모양이 바뀌고 다른 검사 파일의 typecheck:ops 가 깨진다.
type Handler = (req: Request) => Promise<Response>
const handlers = require('../src/app/api/auth/[...nextauth]/route') as { GET: Handler; POST: Handler }
const { NextRequest } = require('next/server') as { NextRequest: new (url: string, init: RequestInit) => Request }
// 화면 파일은 JSX 를 React.createElement 로 부른다(앱 빌드는 Next 가 대신 넣는다).
Object.assign(globalThis, { React: require('react') })
const { prisma } = require('../src/lib/prisma') as typeof import('../src/lib/prisma')
const { REAL_MEMBER_WHERE, isRealMember } = require('../src/lib/admin-format') as typeof import('../src/lib/admin-format')
const { countRealReactions } = require('../src/lib/best-ranking-db') as typeof import('../src/lib/best-ranking-db')
const { withRealReactions } = require('../src/lib/popularity-db') as typeof import('../src/lib/popularity-db')
const { femaleCustomerWhere } = require('../src/lib/queries/customer-composition') as typeof import('../src/lib/queries/customer-composition')

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  if (ok) pass += 1
  else fail += 1
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

// ─────────── 가짜 카카오 ───────────

type KakaoUser = { id: number; nickname: string; email: string; gender: 'female' | 'male' }
let kakaoUser: KakaoUser
let calls: string[] = []
let idToken: string | undefined
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input)
  calls.push(url)
  if (url === 'https://kauth.kakao.com/oauth/token') {
    return Response.json({
      access_token: 'AT-check', refresh_token: 'RT-check', token_type: 'bearer',
      expires_in: 21599, refresh_token_expires_in: 5183999, scope: 'account_email gender', session_state: 'SS-check', ...(idToken && { id_token: idToken }),
    })
  }
  if (url === 'https://kapi.kakao.com/v2/user/me') {
    return Response.json({
      id: kakaoUser.id,
      kakao_account: {
        email: kakaoUser.email, gender: kakaoUser.gender, birthyear: '1985',
        profile: { nickname: kakaoUser.nickname },
      },
    })
  }
  throw new Error(`예상하지 못한 외부 호출: ${url}`)
}

/** 브라우저 한 대 — 쿠키를 모아 csrf → 카카오로 보내기 → 돌아오기를 그대로 밟는다 */
const APP_UA = 'Mozilla/5.0 (Linux; Android 12; wv) Chrome/140 Mobile SoranApp/1.0.0'
type LoginOptions = { ua?: string; callbackUa?: string; tamper?: (state: string | null) => string | null }
async function kakaoLogin(
  user: KakaoUser,
  { ua = 'Mozilla/5.0 Chrome/140', callbackUa = ua, tamper = (s) => s }: LoginOptions = {},
): Promise<{ location: string; uid: string | null; state: string | null; challenge: boolean }> {
  kakaoUser = user
  calls = []
  const jar = new Map<string, string>()
  let agent = ua
  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers)
    headers.set('user-agent', agent)
    headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const req = new NextRequest(`${ORIGIN}/api/auth${path}`, { method: init.method, body: init.body, headers })
    const res = await (init.method === 'POST' ? handlers.POST(req) : handlers.GET(req))
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair!.indexOf('=')
      jar.set(pair!.slice(0, at), pair!.slice(at + 1))
    }
    return res
  }
  const { csrfToken } = (await (await send('/csrf')).json()) as { csrfToken: string }
  const start = await send('/signin/kakao', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrfToken, callbackUrl: `${ORIGIN}/onboarding` }).toString(),
  })
  const authorize = new URL(start.headers.get('location') ?? 'http://none/')
  if (authorize.origin + authorize.pathname !== 'https://kauth.kakao.com/oauth/authorize') {
    throw new Error(`카카오로 보내지 않았다: ${authorize.origin}${authorize.pathname}`)
  }
  const back = new URLSearchParams({ code: 'check-code' })
  const state = authorize.searchParams.get('state')
  const returned = tamper(state)
  if (returned) back.set('state', returned)
  agent = callbackUa
  const done = await send(`/callback/kakao?${back}`)
  const session = (await (await send('/session')).json()) as { user?: { id?: string } } | null
  return { location: done.headers.get('location') ?? '', uid: session?.user?.id ?? null, state, challenge: authorize.searchParams.has('code_challenge') }
}

const TOKEN_COLUMNS = ['access_token', 'refresh_token', 'id_token', 'expires_at', 'token_type', 'scope', 'session_state'] as const
const EMPTY_TOKENS = Object.fromEntries(TOKEN_COLUMNS.map((c) => [c, null]))
const tokensOf = (row: Record<string, unknown>) => Object.fromEntries(TOKEN_COLUMNS.map((c) => [c, row[c]]))

async function reset(): Promise<void> {
  await prisma.report.deleteMany({})
  await prisma.like.deleteMany({})
  await prisma.comment.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

// ─────────── 신고 화면 ───────────

type CardReport = { id: string; comment: { author: Parameters<typeof isRealMember>[0] | null } | null }

/** 신고 화면이 카드에 넘긴 값 — 화면 함수를 그대로 부르고 관리자 확인만 통과시킨다 */
async function reportCards(): Promise<CardReport[]> {
  const adminPath = require.resolve('../src/lib/admin')
  require(adminPath)
  const cached = require.cache[adminPath]!
  const original = cached.exports
  cached.exports = { ...original, requireAdmin: async () => ({ ok: true }) }
  try {
    const pagePath = resolve(process.cwd(), 'src/app/admin/(ops)/reports/page.tsx')
    const page = require(pagePath) as { default: () => Promise<ReactNode> }
    const found: CardReport[] = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object' || !('props' in node)) return
      const props = (node as ReactElement<{ report?: CardReport; children?: unknown }>).props
      if (props.report) found.push(props.report)
      walk(props.children)
    }
    walk(await page.default())
    return found
  } finally {
    cached.exports = original
  }
}

async function main(): Promise<void> {
  await reset()

  console.log('\n■ 1. 카카오 가입 · 재로그인 — 실제 로그인 처리')
  const A: KakaoUser = { id: 900001, nickname: '가입시험', email: 'Check-A@example.test', gender: 'female' }
  const first = await kakaoLogin(A)
  expect('카카오 token · 회원정보를 한 번씩 부른다', calls, ['https://kauth.kakao.com/oauth/token', 'https://kapi.kakao.com/v2/user/me'])
  const users = await prisma.user.findMany({ include: { accounts: true } })
  const user = users[0]
  const account = user?.accounts[0]
  expect('신규 가입 — 회원 1 · 연결 1', [users.length, user?.accounts.length], [1, 1])
  expect('회원 값 그대로(이름 · 이메일 · 성별 · 출생연도 · 동의 시각)',
    [user?.name, user?.email, user?.gender, user?.birthyear, Boolean(user?.profileConsentAt)], ['가입시험', 'check-a@example.test', 'female', '1985', true])
  expect('연결 값 그대로(provider · 회원번호 · type)', [account?.provider, account?.providerAccountId, account?.type], ['kakao', '900001', 'oauth'])
  expect('로그인됨 · 온보딩으로 돌아감', [first.uid, first.location], [user?.id, `${ORIGIN}/onboarding`])
  expect('🔴 새 연결의 토큰 칸이 전부 비었다', account ? tokensOf(account) : null, EMPTY_TOKENS)

  const again = await kakaoLogin(A)
  expect('재로그인 — 같은 회원 · 새 행 0', [again.uid, await prisma.user.count(), await prisma.account.count()], [user?.id, 1, 1])
  expect('🔴 재로그인 뒤에도 토큰 칸이 비었다', tokensOf((await prisma.account.findFirst())!), EMPTY_TOKENS)

  const old = { access_token: 'OLD-AT', refresh_token: 'OLD-RT', id_token: null, expires_at: 1, token_type: 'bearer', scope: 's', session_state: null }
  await prisma.account.updateMany({ data: old })
  const legacy = await kakaoLogin(A)
  expect('옛 토큰이 있는 회원도 그대로 로그인된다', legacy.uid, user?.id)
  expect('옛 토큰은 재로그인으로 바뀌지도 지워지지도 않는다', tokensOf((await prisma.account.findFirst())!), old)

  const blocked = await kakaoLogin({ id: 900002, nickname: '차단시험', email: 'check-b@example.test', gender: 'male' })
  expect('가입 자격 차단 그대로 — 안내 주소 · 행 0',
    [blocked.location.replace(ORIGIN, ''), blocked.uid, await prisma.user.count()], ['/login?error=female_only', null, 1])

  console.log('\n■ 1-2. 앱에서 온 로그인 — 확인값(state)')
  await prisma.account.updateMany({ data: EMPTY_TOKENS })
  expect('브라우저 로그인은 그대로 — state 없음 · PKCE 있음', [legacy.state, legacy.challenge], [null, true])
  const errors: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')) }
  const rows = async () => [await prisma.user.count(), await prisma.account.count()]
  const app = await kakaoLogin(A, { ua: APP_UA })
  expect('앱 — state · PKCE 둘 다 있고 같은 회원으로 로그인 · 새 행 0',
    [Boolean(app.state), app.challenge, app.uid, app.location, await rows()], [true, true, user?.id, `${ORIGIN}/onboarding`, [1, 1]])
  const other = await kakaoLogin(A, { ua: APP_UA })
  expect('앞의 정상 로그인은 실패 기록 0', errors, [])
  const rejected = async (label: string, options: LoginOptions) => {
    const r = await kakaoLogin(A, { ua: APP_UA, ...options })
    expect(`🔴 ${label} → 로그인 안 됨 · 카카오에 묻지도 않음`, [r.uid, calls, r.location.includes('error=')], [null, [], true])
  }
  await rejected('남의 state', { tamper: () => other.state })
  await rejected('state 없음', { tamper: () => null })
  await rejected('브라우저에서 시작하고 앱에서 끝냄', { ua: 'Mozilla/5.0', callbackUa: APP_UA })
  errors.length = 0
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  idToken = `${part({ alg: 'RS256' })}.${part({ iss: 'https://kauth.kakao.com', aud: 'check-client', sub: '900001', iat: now, exp: now + 600 })}.c2ln`
  const oidc = await kakaoLogin(A, { ua: APP_UA })
  expect('카카오 설정이 켜져 ID 토큰이 오면 실패하고 이유가 한 줄로 남는다', [oidc.uid, errors.length, /JWT "iss"/.test(errors[0] ?? '')], [null, 1, true])
  expect('🔴 그 줄에 code · 토큰 · state 0', [idToken, 'check-code', 'AT-check', oidc.state ?? 'x'].filter((v) => errors[0]?.includes(v)), [])
  idToken = undefined
  console.error = originalError

  console.log('\n■ 1-3. 앱의 로그인 시작')
  const { startKakaoAppLogin } = require('../src/lib/kakao-app-login') as typeof import('../src/lib/kakao-app-login')
  const { isAppShell } = require('../src/lib/app-shell') as typeof import('../src/lib/app-shell')
  expect('앱 판정', [APP_UA, 'Mozilla/5.0 Chrome/140', 'NotSoranApp/1', '', null].map(isAppShell), [true, false, false, false, false])
  const started: unknown[] = []
  const location = { href: '' }
  const kakaoSdk = (authorize: (o: unknown) => void) => Object.assign(globalThis, { window: { location, Kakao: { isInitialized: () => true, init() {}, Auth: { authorize } } } })
  const loginUrl = 'https://kauth.kakao.com/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fx.test%2Fcb&state=S1'
  kakaoSdk((o) => started.push(o))
  await startKakaoAppLogin(loginUrl)
  expect('SDK 에 서버가 만든 주소와 state 를 그대로 넘긴다', [started, location.href], [[{ redirectUri: 'https://x.test/cb', state: 'S1' }], ''])
  await startKakaoAppLogin(loginUrl.replace('&state=S1', ''))
  expect('🔴 state 가 없으면 SDK 로 시작하지 않는다', [started.length, location.href.includes('state=')], [1, false])
  kakaoSdk(() => { throw new Error('sdk') })
  await startKakaoAppLogin(loginUrl)
  expect('SDK 가 실패하면 카카오계정 로그인으로 간다', location.href, loginUrl)
  Reflect.deleteProperty(globalThis, 'window')

  console.log('\n■ 2. 실회원 조건')
  await reset()
  let seq = 0
  const make = async (name: string, provider: string | null): Promise<string> => {
    const u = await prisma.user.create({ data: { nickname: name, gender: 'female', isOnboarded: true } })
    if (provider) await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider, providerAccountId: `m-${(seq += 1)}` } })
    return u.id
  }
  const writer = await make('글쓴이', 'kakao')
  const people: Record<string, string> = {
    카카오: await make('카카오', 'kakao'),
    연결없음: await make('연결없음', null),
    다른수단: await make('다른수단', 'other'),
    운영용: await make('운영용', 'kakao'),
  }
  await prisma.operatorWriter.create({ data: { userId: people['운영용']!, code: 'OP99' } })
  const post = await prisma.post.create({ data: { boardType: 'FREE', title: 't', content: 'c', authorId: writer } })
  const act = async (userId: string): Promise<void> => {
    await prisma.like.create({ data: { postId: post.id, userId } })
    const c = await prisma.comment.create({ data: { postId: post.id, content: 'x', authorId: userId, commentOrigin: 'MEMBER' } })
    await prisma.report.create({ data: { commentId: c.id, reporterId: writer, reason: 'SPAM' } })
  }
  for (const id of Object.values(people)) await act(id)

  const nicknames = async (where: Prisma.UserWhereInput) =>
    (await prisma.user.findMany({ where, select: { nickname: true } })).map((u) => u.nickname).sort()
  const measure = async () => ({
    회원목록: await nicknames(REAL_MEMBER_WHERE),
    고객구성: await nicknames(femaleCustomerWhere({})),
    베스트: await countRealReactions(prisma, { id: post.id, authorId: writer }),
    홈인기: (await withRealReactions(prisma, [{ id: post.id }]))[0]!.realReactions,
    신고카드조치: (await reportCards()).map((r) => Boolean(r.comment?.author && isRealMember(r.comment.author))).filter(Boolean).length,
    신고카드전체: (await reportCards()).length,
  })

  // 카카오만 보던 때의 조건 — 비교 기준
  const kakaoOnly = { accounts: { some: { provider: 'kakao' } }, persona: { is: null }, operatorWriter: { is: null } } satisfies Prisma.UserWhereInput
  const before = await measure()
  expect('애플 회원 0 — 카카오만 보던 조건과 같은 사람', before.회원목록, await nicknames(kakaoOnly))
  expect('애플 회원 0 — 읽는 곳마다의 값', before, {
    회원목록: ['글쓴이', '카카오'], 고객구성: ['글쓴이', '카카오'],
    베스트: { likes: 1, memberCommenters: 1, guestComments: 0 }, 홈인기: 1, 신고카드조치: 1, 신고카드전체: 4,
  })

  await act(await make('애플', 'apple'))
  expect('🔴 애플 회원 1 — 모든 자리에서 실회원으로 센다', await measure(), {
    회원목록: ['글쓴이', '애플', '카카오'], 고객구성: ['글쓴이', '애플', '카카오'],
    베스트: { likes: 2, memberCommenters: 2, guestComments: 0 }, 홈인기: 2, 신고카드조치: 2, 신고카드전체: 5,
  })

  await reset()
}

main()
  .catch((error) => {
    fail += 1
    console.error(error)
  })
  .finally(async () => {
    await prisma.$disconnect()
    console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
    process.exit(fail === 0 ? 0 : 1)
  })
