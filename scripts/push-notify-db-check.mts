#!/usr/bin/env tsx
/**
 * 밖으로 보내는 알림(웹 푸시 · 앱) — **실제 Postgres** 에서 5분 cron 이 누구에게 몇 건을 보내고 무엇을 빼는지 확인한다.
 *
 * 🔴 격리 DB 사슬(scripts/ci-d100-db-check.sh · work/pg/run-chain.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 cron 이 부르는 함수(runPushCron)와 구독 끝점이 부르는 함수(upsertPushSubscription · removePushSubscription)를
 *    그대로 부른다. 앱 기기는 등록 · 해제 route 도 그대로 부른다(대역은 세션 하나 — scripts/lib/viewer-session-shim.ts).
 *    바꾸는 것은 전송기(가짜 — 실제 푸시 서비스 · Firebase 에 요청 0)와 시계다.
 * 🔴 VAPID 키 · CRON_SECRET · 서비스 계정 키는 이 검사 안에서만 쓰는 가짜 값이다(그때 만든다 · 실제 키 0).
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run push:db-check
 *
 * `--mutation` — 자기 변이(현재 worktree 를 고치지 않고 OS 임시 사본에서 불변 조건을 하나씩 깨뜨린다 ·
 * comment-daily-cap-mutation 과 같은 방식). 변이마다 이 검사가 판정 FAIL 을 남겨야 통과다.
 * 🔴 변이 자리가 정확히 1곳이 아니면(0곳 = 문장이 옮겨졌다) FAIL 이다 — 지점 0곳은 죽은 방어다.
 */
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, verify } from 'node:crypto'
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrismaClient } from '@prisma/client'

import { createAppPushSender, isAppPushConfigured } from '../src/lib/fcm'
import { runPushCron } from '../src/lib/push-cron'
import {
  parseAppPushDeviceInput,
  parsePushSubscriptionInput,
  removeAppPushDevice,
  removePushSubscription,
  upsertAppPushDevice,
  upsertPushSubscription,
  type PushPayload,
  type SendPushResult,
} from '../src/lib/push'
import { markNotificationsSeen } from '../src/lib/queries/notifications'
import { BRAND_NAME } from '../src/lib/brand-name'
import { setViewer } from './lib/viewer-session-shim'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

const SUMMARY_LABEL = 'push 격리 DB 검사'
const TSCONFIG = 'scripts/tsconfig.viewer.json'

// ─────────── 자기 변이 ───────────

const CRON = 'src/lib/push-cron.ts'
const NOTIFY = 'src/lib/queries/notifications.ts'
const PUSH = 'src/lib/push.ts'
const FCM = 'src/lib/fcm.ts'
const ROUTE = 'src/app/api/app/push/route.ts'
type Mutation = { name: string; file: string; from: string; to: string }
const MUTATIONS: readonly Mutation[] = [
  {
    name: '① lastPushAt 갱신 빼기(→ ② 같은 반응 두 번)',
    file: CRON,
    from: 'where: { id: userId, OR: [{ lastPushAt: null }, { lastPushAt: { lt: latestAt } }] },',
    to: "where: { id: '__mutant_none__' },",
  },
  {
    name: '② since 를 windowStart 로 고정(→ ⑦ 종을 연 뒤에도 보냄)',
    file: CRON,
    from: 'const since = latest(user.lastPushAt, user.notificationsSeenAt, windowStart)',
    to: 'const since = windowStart',
  },
  {
    name: '③ 차단 제외 빼기(→ ③ 차단한 사람 댓글로 보냄)',
    file: NOTIFY,
    from: 'excludedAuthorIds: [userId, ...blocks.map((b) => b.blockedUserId)],',
    to: 'excludedAuthorIds: [userId],',
  },
  {
    name: '④ 거꾸로 돌기의 주인 집합에서 부모 댓글 주인 빼기(→ ⑥ 답글 놓침)',
    file: CRON,
    from: '[...new Set([...posts, ...parents].flatMap(',
    to: '[...new Set([...posts].flatMap(',
  },
  {
    name: '⑤ since 에서 notificationsSeenAt 빼기(→ ⑦ · N-2)',
    file: CRON,
    from: 'const since = latest(user.lastPushAt, user.notificationsSeenAt, windowStart)',
    to: 'const since = latest(user.lastPushAt, windowStart)',
  },
  {
    name: '⑥ lastPushAt 에 센 반응의 max 대신 발송 시각(now) 저장(→ ⑧ 늦은 삽입 놓침 · N-3)',
    file: CRON,
    from: 'data: { lastPushAt: latestAt },',
    to: 'data: { lastPushAt: now },',
  },
  { name: '⑦ 후보에서 앱 기기 빼기(→ 앱만 있는 회원 놓침)', file: CRON, from: 'OR: [{ pushSubscriptions: { some: {} } }, { appPushDevices: { some: {} } }]', to: 'OR: [{ pushSubscriptions: { some: {} } }]' },
  { name: '⑧ 웹 구성이 없으면 앱도 멈춤', file: CRON, from: 'if (!webReady && !appReady) {', to: 'if (!webReady) {' },
  { name: '⑨ 앱 성공 뒤에도 웹으로 보냄(→ 두 번)', file: CRON, from: 'if (delivered === 0) {', to: 'if (delivered >= 0) {' },
  { name: '⑩ 앱이 실패해도 웹으로 안 보냄', file: CRON, from: 'if (delivered === 0) {', to: 'if (delivered < 0) {' },
  { name: '⑪ 앱 구성을 보지 않고 앱으로 보냄', file: CRON, from: 'const devices = appReady ? user.appPushDevices : []', to: 'const devices = user.appPushDevices' },
  { name: '⑫ 웹 구성을 보지 않고 웹으로 보냄', file: CRON, from: 'const subs = webReady ? user.pushSubscriptions : []', to: 'const subs = user.pushSubscriptions' },
  { name: '⑬ 사라진 앱 기기를 지우지 않음', file: CRON, from: 'remove: (id) => db.appPushDevice.deleteMany({ where: { id } }),', to: 'remove: async () => undefined,' },
  { name: '⑭ 앱 기기의 실패를 세지 않음', file: CRON, from: 'fail: (id) => db.appPushDevice.update({ where: { id }, data: { failCount: { increment: 1 } } }),', to: 'fail: async () => undefined,' },
  {
    name: '⑮ 앱 기기 등록 때 lastPushAt 을 맞추지 않음(→ 지난 알림)',
    file: PUSH,
    from: 'token: input.token, createdAt: now } }),\n    db.user.update({ where: { id: userId }, data: { lastPushAt: now } }),',
    to: 'token: input.token, createdAt: now } }),',
  },
  { name: '⑯ 앱 기기의 주인을 바꾸지 않음', file: PUSH, from: 'db.appPushDevice.update({ where: { id: existing.id }, data: { ...data, userId, createdAt: now, lastOkAt: null } })', to: 'db.appPushDevice.update({ where: { id: existing.id }, data: { ...data, createdAt: now, lastOkAt: null } })' },
  { name: '⑰ 다시 등록할 때도 lastPushAt 을 now 로', file: PUSH, from: 'await db.appPushDevice.update({ where: { id: existing.id }, data })\n', to: 'await db.appPushDevice.update({ where: { id: existing.id }, data })\n    await db.user.update({ where: { id: userId }, data: { lastPushAt: now } })\n' },
  { name: '⑱ 남의 앱 기기도 해제', file: PUSH, from: 'db.appPushDevice.deleteMany({ where: { token, userId } })', to: 'db.appPushDevice.deleteMany({ where: { token } })' },
  { name: '⑲ 안드로이드 · 아이폰이 아닌 값도 받음', file: PUSH, from: 'return token && platform ? { token, platform } : null', to: "return token ? { token, platform: platform ?? 'android' } : null" },
  { name: '⑳ 토큰 길이 상한 빼기', file: PUSH, from: 'token.length <= APP_TOKEN_MAX && ', to: '' },
  { name: '㉑ 404 면 모두 사라진 기기로 봄', file: FCM, from: "if (code === 'UNREGISTERED') return", to: 'if (response.status === 404) return' },
  { name: '㉒ INVALID_ARGUMENT 도 사라진 기기로 봄', file: FCM, from: "if (code === 'UNREGISTERED') return", to: "if (code === 'UNREGISTERED' || code === 'INVALID_ARGUMENT') return" },
  { name: '㉓ 보내기 시간 제한 빼기', file: FCM, from: "        }),\n        signal: AbortSignal.timeout(TIMEOUT_MS),\n", to: '        }),\n' },
  { name: '㉔ OAuth 시간 제한 빼기', file: FCM, from: "assertion }).toString(),\n    signal: AbortSignal.timeout(TIMEOUT_MS),\n", to: 'assertion }).toString(),\n' },
  { name: '㉕ OAuth 토큰을 기기마다 다시 받음', file: FCM, from: 'accessToken ??= ', to: 'accessToken = ' },
  { name: '㉖ 오류 문장을 그대로 싣기(→ 토큰이 샘)', file: FCM, from: "return { error: error instanceof Error ? error.name : 'unknown' }", to: 'return { error: String(error) }' },
  { name: '㉗ 등록 route 의 가입 · 이용 제한 관문 빼기', file: ROUTE, from: '  if (blocked) return bad(blocked.error, 403)\n', to: '  void blocked\n' },
  { name: '㉘ 등록 route 의 구성 확인 빼기', file: ROUTE, from: "  if (!isAppPushConfigured()) return bad('지금은 알림을 켤 수 없어요.', 503)\n", to: '' },
]

function runMutations(): never {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const self = 'scripts/push-notify-db-check.mts'
  const FAIL_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=\\d+ fail=([1-9]\\d*)`)
  const PASS_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=[1-9]\\d* fail=0`)
  const dir = mkdtempSync(join(tmpdir(), 'push-notify-mut-'))
  const run = (): { code: number; stdout: string; tail: string } => {
    const r = spawnSync('npx', ['tsx', '--tsconfig', TSCONFIG, self], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
    const stdout = r.stdout ?? ''
    return { code: r.status ?? 99, stdout, tail: `${stdout}${r.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? '' }
  }
  let failed = 0
  try {
    // 🔴 tsconfig 는 복사한다 — 심볼릭 링크면 `@/*` 가 원본 src 로 풀려 변이가 닿지 않을 수 있다
    for (const entry of readdirSync(root)) {
      if (['src', 'scripts', '.git', '.next', 'tsconfig.json', 'tsconfig.ops.json'].includes(entry)) continue
      symlinkSync(join(root, entry), join(dir, entry))
    }
    copyFileSync(join(root, 'tsconfig.json'), join(dir, 'tsconfig.json'))
    copyFileSync(join(root, 'tsconfig.ops.json'), join(dir, 'tsconfig.ops.json'))
    cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
    cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true })

    console.log('\n══ 알림 cron 변이 시험 (worktree 변경 0) ══')
    const base = run()
    console.log(`  ${base.code === 0 && PASS_SUMMARY.test(base.stdout) ? '✅' : '🔴'} 기준선 — exit ${base.code} (${base.tail})`)
    if (base.code !== 0 || !PASS_SUMMARY.test(base.stdout)) throw new Error('기준선이 FAIL이다')

    for (const mutation of MUTATIONS) {
      const path = join(dir, mutation.file)
      const original = readFileSync(path, 'utf-8')
      const matches = original.split(mutation.from).length - 1
      if (matches !== 1) {
        failed += 1
        console.log(`  🔴 변이 자리 ${matches}곳(정확히 1곳이어야 함) — ${mutation.name}`)
        continue
      }
      writeFileSync(path, original.replace(mutation.from, mutation.to))
      try {
        const result = run()
        if (result.code === 0) {
          failed += 1
          console.log(`  🔴 살아남음 — ${mutation.name}`)
        } else if (!FAIL_SUMMARY.test(result.stdout)) {
          failed += 1
          console.log(`  🔴 로드 실패(검출 아님) — ${mutation.name} · ${result.tail}`)
        } else {
          // 판정 FAIL 줄만(expect 의 실패 표시는 줄 머리 `  🔴 `) — 이름에 🔴 가 든 통과 줄과 섞지 않는다
          const caught = result.stdout.split('\n').filter((line) => line.startsWith('  🔴 ')).map((line) => line.trim())
          console.log(`  ✅ 검출 — ${mutation.name}\n       ${caught.slice(0, 3).join('\n       ')}`)
        }
      } finally {
        writeFileSync(path, original)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(`\n${failed === 0 ? '✅ PASS' : `🔴 FAIL ${failed}건`} — 변이 ${MUTATIONS.length}개`)
  process.exit(failed === 0 ? 0 : 1)
}

if (process.argv.includes('--mutation')) runMutations()

// ─────────── 검사 ───────────

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()

const H = 3_600_000
const MIN = 60_000
const SEC = 1_000

// 검사 전용 가짜 값 — 꼴만 맞춘다(실제 키 · 비밀 0)
const SECRET = 'push-db-check-cron-secret-0123456789abcdef'
const ENV = {
  CRON_SECRET: SECRET,
  NEXT_PUBLIC_PUSH_VAPID_PUBLIC: 'A'.repeat(87),
  PUSH_VAPID_PRIVATE: 'B'.repeat(43),
}
const ENV_NO_KEYS = { CRON_SECRET: SECRET }
const ENV_PUBLIC_ONLY = { CRON_SECRET: SECRET, NEXT_PUBLIC_PUSH_VAPID_PUBLIC: ENV.NEXT_PUBLIC_PUSH_VAPID_PUBLIC }

async function wipe(): Promise<void> {
  await prisma.pushSubscription.deleteMany({})
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.postTag.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

let seq = 0
const user = (name: string, createdAt: Date) =>
  prisma.user.create({ data: { nickname: `${name}${(seq += 1)}`, isOnboarded: true, createdAt }, select: { id: true } }).then((u) => u.id)
const post = (authorId: string) =>
  prisma.post
    .create({ data: { boardType: 'THIRTIES', title: `글${(seq += 1)}`, content: '본문', authorId }, select: { id: true } })
    .then((p) => p.id)
const comment = (postId: string, authorId: string | null, at: Date, data: Record<string, unknown> = {}) =>
  prisma.comment
    .create({
      data: {
        postId,
        authorId,
        content: '댓글',
        createdAt: at,
        commentOrigin: authorId ? 'MEMBER' : 'GUEST',
        ...(authorId ? {} : { guestNickname: '지나가는이' }),
        ...data,
      },
      select: { id: true, createdAt: true },
    })

const endpoint = (name: string) => `https://push.example.test/send/${name}`
const subscribe = (userId: string, ep: string, at: Date) =>
  upsertPushSubscription(prisma, userId, { endpoint: ep, p256dh: 'BKey' + 'x'.repeat(83), auth: 'authKey0123456789abcd', userAgent: '검사' }, at)

type Sent = { endpoint: string; payload: PushPayload }
let sent: Sent[] = []
let plan: (ep: string) => SendPushResult = () => ({ ok: true })
let sentApp: { token: string; payload: PushPayload }[] = []
let planApp: (token: string) => SendPushResult = () => ({ ok: true })

async function tick(now: Date, env: Record<string, string> = ENV, authorization = `Bearer ${SECRET}`) {
  sent = []
  sentApp = []
  const logs: string[] = []
  const result = await runPushCron({
    authorization,
    env,
    db: prisma,
    now,
    send: async (target, payload) => {
      sent.push({ endpoint: target.endpoint, payload })
      return plan(target.endpoint)
    },
    sendApp: async (token, payload) => {
      sentApp.push({ token, payload })
      return planApp(token)
    },
    log: (line) => logs.push(line),
  })
  return { result, sent: [...sent], app: [...sentApp], logs }
}

const lastPushAt = async (userId: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { lastPushAt: true } })).lastPushAt?.getTime() ?? null
const subRow = (ep: string) => prisma.pushSubscription.findUnique({ where: { endpoint: ep }, select: { userId: true, failCount: true } })

// ─────────── 앱 기기 ───────────

const KEYS = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = KEYS.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const ACCOUNT = JSON.stringify({ type: 'service_account', project_id: 'push-check-0', client_email: 'push@check.test', private_key: PEM })
const ENV_BOTH = { ...ENV, FCM_SERVICE_ACCOUNT_JSON: ACCOUNT }
const ENV_APP_ONLY = { ...ENV_NO_KEYS, FCM_SERVICE_ACCOUNT_JSON: ACCOUNT }

const appToken = (name: string) => `${name}:${'APA91b_-'.repeat(8)}`
const register = (userId: string, token: string, at: Date) => upsertAppPushDevice(prisma, userId, { token, platform: 'android' }, at)
const deviceRow = (token: string) => prisma.appPushDevice.findUnique({ where: { token }, select: { userId: true, failCount: true, lastOkAt: true } })
const counted = (scanned: number, pushed: number, removed = 0, failed = 0) => ({ ok: true, scanned, pushed, removed, failed })

/** 정해 둔 답을 차례로 주는 가짜 fetch — 무엇을 어디로 보냈는지 모은다 */
function fakeFetch(answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = []
  return {
    calls,
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, init })
      const answer = answers[calls.length - 1]
      if (!answer) throw new Error('더 부르지 않아야 한다')
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const granted = () => reply(200, { access_token: 'ya29.check', expires_in: 3600, token_type: 'Bearer' })
/** 공식 문서의 오류 모양 */
const fcmError = (status: number, errorCode: string) =>
  reply(status, { error: { code: status, message: 'm', status: 'S', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] } })

async function firebaseCases(): Promise<void> {
  console.log('\n⑭ Firebase 보내기 — 가짜 fetch')
  expect(
    '구성 — 없음 · JSON 아님 · 키가 깨짐 → false · 온전하면 true',
    [undefined, '{', JSON.stringify({ ...JSON.parse(ACCOUNT), private_key: 'x' }), ACCOUNT].map((v) => isAppPushConfigured({ FCM_SERVICE_ACCOUNT_JSON: v })),
    [false, false, false, true],
  )
  const payload: PushPayload = { title: BRAND_NAME, body: '새 댓글 2개가 달렸어요', href: '/my/notifications' }
  const T = appToken('fcm')

  const good = fakeFetch([granted(), reply(200, { name: 'projects/push-check-0/messages/1' }), reply(200, {})])
  const send = createAppPushSender(ENV_BOTH, good.fetch)
  expect('두 기기에 보냄 → 둘 다 ok', [await send(T, payload), await send(appToken('fcm2'), payload)], [{ ok: true }, { ok: true }])
  const sendUrl = 'https://fcm.googleapis.com/v1/projects/push-check-0/messages:send'
  expect('OAuth 는 한 번만 · 보내기는 기기마다', good.calls.map((c) => c.url), ['https://oauth2.googleapis.com/token', sendUrl, sendUrl])
  const form = new URLSearchParams(String(good.calls[0]?.init.body))
  const [head = '', claims = '', signature = ''] = (form.get('assertion') ?? '').split('.')
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>
  const { iat, exp, ...fixed } = decode(claims)
  expect('JWT — 문서의 grant_type · 머리 · 주장 · 1시간', [form.get('grant_type'), decode(head), fixed, Number(exp) - Number(iat)], [
    'urn:ietf:params:oauth:grant-type:jwt-bearer',
    { alg: 'RS256', typ: 'JWT' },
    { iss: 'push@check.test', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token' },
    3600,
  ])
  expect('JWT 서명이 그 키의 것이다', verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), KEYS.publicKey, Buffer.from(signature, 'base64url')), true)
  const sentBody = JSON.parse(String(good.calls[1]?.init.body)) as { message: Record<string, unknown> & { apns: { headers: Record<string, string> } } }
  const { apns, ...message } = sentBody.message
  expect('보낸 내용 — 기기 · 「새 댓글 N개」 · 알림 목록 주소 · 하루', message, {
    token: T,
    notification: { title: BRAND_NAME, body: '새 댓글 2개가 달렸어요' },
    data: { href: '/my/notifications' },
    android: { ttl: '86400s' },
  })
  expect('아이폰도 하루 뒤 만료', Math.abs(Number(apns.headers['apns-expiration']) - Date.now() / 1000 - 86400) < 60, true)
  expect('Bearer 로 보낸다', (good.calls[1]?.init.headers as Record<string, string>).authorization, 'Bearer ya29.check')
  expect('요청 셋 모두 시간 제한이 있다', good.calls.map((c) => c.init.signal instanceof AbortSignal), [true, true, true])

  const answer = async (second: Response | Error) => createAppPushSender(ENV_BOTH, fakeFetch([granted(), second]).fetch)(T, payload)
  expect('UNREGISTERED → 사라진 기기', await answer(fcmError(404, 'UNREGISTERED')), { gone: true })
  expect('FCM 오류 이름이 없는 404(프로젝트가 틀림) → 사라진 기기가 아니다', await answer(reply(404, { error: { code: 404, status: 'NOT_FOUND' } })), { error: 'status 404' })
  expect('INVALID_ARGUMENT(내용이 틀렸을 수도 있다) → 사라진 기기가 아니다', await answer(fcmError(400, 'INVALID_ARGUMENT')), { error: 'INVALID_ARGUMENT' })
  expect('JSON 이 아닌 503 → 상태 코드만', await answer(new Response('<html>', { status: 503 })), { error: 'status 503' })
  expect('연결 오류 → 이름만(문장에 든 토큰이 새지 않는다)', await answer(new TypeError(`fail ${T}`)), { error: 'TypeError' })
  const denied = fakeFetch([reply(400, { error: 'invalid_grant', error_description: 'push@check.test' })])
  const sendDenied = createAppPushSender(ENV_BOTH, denied.fetch)
  expect('OAuth 거절 → oauth · 기기가 둘이어도 한 번만 묻는다', [await sendDenied(T, payload), await sendDenied(T, payload), denied.calls.length], [{ error: 'oauth' }, { error: 'oauth' }, 1])
  const empty = fakeFetch([])
  expect('구성 없음 → 부르지 않는다', [await createAppPushSender(ENV, empty.fetch)(T, payload), empty.calls.length], [{ error: 'not-configured' }, 0])
}

async function appCases(other: string, blocked: string, start: Date): Promise<void> {
  await firebaseCases()
  const joined = new Date(start.getTime() - 30 * H)
  const member = async (name: string) => {
    const id = await user(name, joined)
    return { id, post: await post(id), token: appToken(name), ep: endpoint(`app-${seq}`) }
  }
  const at = (now: Date, seconds: number) => new Date(now.getTime() - seconds * SEC)
  let now = start
  const next = () => (now = new Date(now.getTime() + H))

  console.log('\n⑮ 입력 검사 · 앱만 있는 회원')
  const good = appToken('shape')
  expect('토큰 · android/ios → 받는다', [parseAppPushDeviceInput({ token: good, platform: 'android' }), parseAppPushDeviceInput({ token: good, platform: 'ios' })?.platform], [{ token: good, platform: 'android' }, 'ios'])
  expect(
    '다른 기기 종류 · 짧음 · 빈칸 · 2048 넘음 · 글자 아님 · 본문 없음 → 거절',
    [{ token: good, platform: 'web' }, { token: 'short', platform: 'ios' }, { token: `${good} x`, platform: 'ios' }, { token: 'a'.repeat(2049), platform: 'ios' }, { token: 1, platform: 'ios' }, null].map(parseAppPushDeviceInput),
    [null, null, null, null, null, null],
  )
  const a = await member('appOnly')
  await comment(a.post, other, at(now, 60))
  expect('처음 등록 → created · lastPushAt = 그때', [await register(a.id, a.token, at(now, 30)), await lastPushAt(a.id)], ['created', at(now, 30).getTime()])
  const t0 = await tick(now, ENV_BOTH)
  expect('🔴 등록 전에 달린 댓글은 알리지 않는다', [t0.app.length, t0.sent.length, t0.result.body], [0, 0, counted(1, 0)])
  next()
  const c = await comment(a.post, other, at(now, 30))
  const t1 = await tick(now, ENV_BOTH)
  expect('앱으로 1 · 웹 0 · 같은 내용', [t1.app, t1.sent.length, t1.result.body], [
    [{ token: a.token, payload: { title: BRAND_NAME, body: '새 댓글 1개가 달렸어요', href: '/my/notifications' } }],
    0,
    counted(1, 1),
  ])
  expect('lastPushAt = 그 댓글 시각 · lastOkAt = 보낸 때', [await lastPushAt(a.id), (await deviceRow(a.token))?.lastOkAt?.getTime()], [c.createdAt.getTime(), now.getTime()])
  expect('로그에 토큰 0', t1.logs.some((l) => l.includes(a.token)), false)
  expect('다시 돌려도 두 번 보내지 않는다', (await tick(new Date(now.getTime() + MIN), ENV_BOTH)).app.length, 0)
  next()
  await prisma.userBlock.create({ data: { blockerId: a.id, blockedUserId: blocked } })
  await comment(a.post, blocked, at(now, 30))
  expect('차단한 사람의 댓글 → 앱도 0', (await tick(now, ENV_BOTH)).app.length, 0)

  console.log('\n⑯ 웹만 · 둘 다 · 앱 실패')
  next()
  const w = await member('webOnly')
  await subscribe(w.id, w.ep, at(now, 600))
  await comment(w.post, other, at(now, 30))
  const t2 = await tick(now, ENV_BOTH)
  expect('웹만 있는 회원 → 웹 1 · 앱 0', [t2.sent.map((s) => s.endpoint), t2.app.length, t2.result.body], [[w.ep], 0, counted(1, 1)])
  next()
  const b = await member('both')
  await subscribe(b.id, b.ep, at(now, 600))
  await register(b.id, b.token, at(now, 600))
  await comment(b.post, other, at(now, 30))
  const t3 = await tick(now, ENV_BOTH)
  expect('둘 다 있으면 앱만', [t3.app.map((s) => s.token), t3.sent.length, t3.result.body], [[b.token], 0, counted(1, 1)])
  next()
  await comment(b.post, other, at(now, 30))
  planApp = () => ({ error: 'UNAVAILABLE' })
  const t4 = await tick(now, ENV_BOTH)
  expect('🔴 앱이 실패하면 같은 회차에 웹으로 · 실패 1', [t4.app.length, t4.sent.map((s) => s.endpoint), t4.result.body, (await deviceRow(b.token))?.failCount], [1, [b.ep], counted(1, 1, 0, 1), 1])
  expect('실패 이유가 로그에 남는다 · 토큰 0', [t4.logs.some((l) => l.includes('앱 발송 실패') && l.includes('UNAVAILABLE')), t4.logs.some((l) => l.includes(b.token))], [true, false])
  expect('웹으로 간 반응을 다음 회차에 앱으로 또 보내지 않는다', [(await tick(new Date(now.getTime() + MIN), ENV_BOTH)).app.length, sent.length], [0, 0])
  next()
  const second = appToken('both-second')
  await register(b.id, second, at(now, 600))
  await comment(b.post, other, at(now, 30))
  planApp = (token) => (token === second ? { ok: true } : { error: 'INTERNAL' })
  const t5 = await tick(now, ENV_BOTH)
  expect('앱 기기 둘 중 하나라도 닿으면 웹 0', [t5.app.length, t5.sent.length, t5.result.body], [2, 0, counted(1, 1, 0, 1)])
  next()
  await comment(b.post, other, at(now, 30))
  planApp = (token) => (token === second ? { gone: true } : { error: 'INTERNAL' })
  const t6 = await tick(now, ENV_BOTH)
  expect('사라진 기기 · 3번째 실패 → 두 행 지움 · 같은 회차에 웹 1', [t6.result.body, await deviceRow(second), await deviceRow(b.token), t6.sent.length], [counted(1, 1, 2, 1), null, null, 1])
  planApp = () => ({ ok: true })

  console.log('\n⑰ 다시 등록 · 주인 바꿈 · 해제')
  next()
  const before = await lastPushAt(a.id)
  await prisma.appPushDevice.update({ where: { token: a.token }, data: { failCount: 2 } })
  await comment(a.post, other, at(now, 60))
  expect('같은 회원이 다시 등록 → refreshed · lastPushAt 그대로 · 실패 0', [await register(a.id, a.token, at(now, 30)), await lastPushAt(a.id), (await deviceRow(a.token))?.failCount], ['refreshed', before, 0])
  expect('다시 등록하기 직전의 댓글도 알린다', (await tick(now, ENV_BOTH)).app.length, 1)
  next()
  const n = await member('newOwner')
  await comment(n.post, other, at(now, 60))
  expect('주인 바꿈 → transferred · 행 1 · 새 주인 lastPushAt = 그때', [await register(n.id, a.token, at(now, 50)), (await deviceRow(a.token))?.userId === n.id, await prisma.appPushDevice.count(), await lastPushAt(n.id)], ['transferred', true, 1, at(now, 50).getTime()])
  await comment(a.post, other, at(now, 40))
  const t7 = await tick(now, ENV_BOTH)
  expect('전 주인의 반응도 · 새 주인의 지난 반응도 이 기기로 가지 않는다', [t7.app.length, t7.result.body], [0, counted(1, 0)])
  expect('해제 — 남의 토큰 0 · 내 것 1 · 행 없음', [await removeAppPushDevice(prisma, a.id, a.token), await removeAppPushDevice(prisma, n.id, a.token), await deviceRow(a.token)], [0, 1, null])

  console.log('\n⑱ 구성은 길마다 따로')
  next()
  await register(b.id, b.token, at(now, 600))
  await register(a.id, a.token, at(now, 600))
  for (const m of [a, b, w]) await comment(m.post, other, at(now, 30))
  const none = await tick(now, ENV_NO_KEYS)
  expect('둘 다 없음 → 구성 없음 · 0', [none.logs, none.app.length, none.sent.length], [['push: 구성 없음'], 0, 0])
  const appOnly = await tick(now, ENV_APP_ONLY)
  expect('앱 설정만 → 앱 둘 · 웹 0 · 웹만 있는 회원은 세지 않는다', [appOnly.app.map((s) => s.token).sort(), appOnly.sent.length, appOnly.result.body], [[a.token, b.token].sort(), 0, counted(2, 2)])
  next()
  for (const m of [a, b, w]) await comment(m.post, other, at(now, 30))
  const webOnly = await tick(now, ENV)
  expect('웹 설정만 → 웹 둘 · 앱 0 · 앱만 있는 회원은 세지 않고 기기도 남긴다', [webOnly.sent.map((s) => s.endpoint).sort(), webOnly.app.length, webOnly.result.body, (await deviceRow(a.token))?.failCount], [[b.ep, w.ep].sort(), 0, counted(2, 2), 0])
  next()
  await comment(b.post, other, at(now, 30))
  planApp = () => ({ error: 'INTERNAL' })
  const t8 = await tick(now, ENV_APP_ONLY)
  expect('앱 설정만일 때 앱이 실패해도 웹을 부르지 않는다', [t8.sent.length, t8.result.body], [0, counted(1, 0, 0, 1)])
  planApp = () => ({ ok: true })

  console.log('\n⑲ 등록 · 해제 route')
  // 경로를 변수로 두는 것은 로그인 모듈의 전역 타입이 scripts 타입 검사에 섞이지 않게 하려는 것이다
  const routePath: string = '../src/app/api/app/push/route'
  const route = (await import(routePath)) as Record<'POST' | 'DELETE', (request: Request) => Promise<Response>>
  const call = async (method: 'POST' | 'DELETE', body: unknown) => {
    const response = await route[method](new Request('http://localhost/api/app/push', { method, body: JSON.stringify(body) }))
    const json = (await response.json()) as { outcome?: string; removed?: number }
    return [response.status, json.outcome ?? json.removed ?? null]
  }
  const r = await member('route')
  const mine = { token: r.token, platform: 'ios' }
  process.env.FCM_SERVICE_ACCOUNT_JSON = ACCOUNT
  setViewer(null)
  expect('로그인 전 → 등록 · 해제 401', [await call('POST', mine), await call('DELETE', mine)], [[401, null], [401, null]])
  setViewer(r.id)
  expect('본문의 회원 번호는 보지 않는다 → 세션의 회원으로 등록 201', [await call('POST', { ...mine, userId: other }), (await deviceRow(r.token))?.userId === r.id], [[201, 'created'], true])
  expect('다시 등록 200 · 틀린 본문 400', [await call('POST', mine), await call('POST', { token: r.token }), await call('DELETE', {})], [[200, 'refreshed'], [400, null], [400, null]])
  setViewer(other)
  expect('남의 기기 해제 → 0', await call('DELETE', mine), [200, 0])
  setViewer(r.id)
  await prisma.user.update({ where: { id: r.id }, data: { isOnboarded: false } })
  expect('가입을 마치지 않음 → 등록 403', await call('POST', mine), [403, null])
  await prisma.user.update({ where: { id: r.id }, data: { isOnboarded: true, isBlocked: true } })
  expect('이용 제한 → 등록 403 · 해제는 된다', [await call('POST', mine), await call('DELETE', mine), await deviceRow(r.token)], [[403, null], [200, 1], null])
  await prisma.user.update({ where: { id: r.id }, data: { isBlocked: false } })
  await call('POST', mine)
  delete process.env.FCM_SERVICE_ACCOUNT_JSON
  expect('구성 없음 → 등록 503 · 해제는 된다', [await call('POST', mine), await call('DELETE', mine)], [[503, null], [200, 1]])
  setViewer(null)
}

async function main(): Promise<void> {
  await wipe()
  const T0 = new Date()
  const joined = new Date(T0.getTime() - 10 * H)
  const me = await user('나', joined)
  const other = await user('이웃', joined)
  const blocked = await user('차단한이', joined)
  const myPost = await post(me)
  const otherPost = await post(other)
  const EP_ME = endpoint('me')

  console.log('\n⓪ 입력 검사 · 인증 · 구독 생성')
  expect('https endpoint · base64url 키 → 받는다', parsePushSubscriptionInput({ endpoint: EP_ME, keys: { p256dh: 'abc-_', auth: 'def' } })?.endpoint, EP_ME)
  expect('http endpoint → 거절', parsePushSubscriptionInput({ endpoint: 'http://push.example.test/x', keys: { p256dh: 'abc', auth: 'def' } }), null)
  expect('endpoint 길이 상한(2048) 넘음 → 거절', parsePushSubscriptionInput({ endpoint: `https://a.test/${'x'.repeat(2048)}`, keys: { p256dh: 'abc', auth: 'def' } }), null)
  expect('키 꼴이 아님 → 거절', parsePushSubscriptionInput({ endpoint: EP_ME, keys: { p256dh: 'a b', auth: 'def' } }), null)
  const C0 = new Date(T0.getTime() - 6 * H)
  expect('구독 생성 → created', await subscribe(me, EP_ME, C0), 'created')
  expect('🔴 구독 생성 때 lastPushAt = 그때(N-2 · 첫 푸시가 30일치가 아니다)', await lastPushAt(me), C0.getTime())
  expect('Bearer 가 틀리면 401 · 보냄 0', [(await tick(new Date(C0.getTime() + MIN), ENV, 'Bearer nope')).result.status, sent.length], [401, 0])

  console.log('\n① 내 글에 남의 댓글 1 → 발송 1 · n=1')
  const C1 = new Date(C0.getTime() + H)
  const c1 = await comment(myPost, other, new Date(C1.getTime() - 30 * SEC))
  const t1 = await tick(C1)
  expect('보냄 1(내 기기)', t1.sent.map((s) => s.endpoint), [EP_ME])
  expect('내용 = 사이트 이름 · 「새 댓글 1개가 달렸어요」 · 알림 목록(글 제목 · 댓글 본문 0)', t1.sent[0]?.payload, { title: BRAND_NAME, body: '새 댓글 1개가 달렸어요', href: '/my/notifications' })
  expect('결과 — scanned 1 · pushed 1', t1.result.body, { ok: true, scanned: 1, pushed: 1, removed: 0, failed: 0 })
  expect('🔴 저장한 lastPushAt = 센 반응의 max(createdAt)(N-3 · 발송 시각 아님)', await lastPushAt(me), c1.createdAt.getTime())
  expect('로그 한 줄 — `push user=<끝 4자> n=1 at=<KST ISO>`', t1.logs.length === 1 && /^push user=\w{4} n=1 at=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/.test(t1.logs[0] ?? ''), true)
  expect('로그에 회원 id 전체 · endpoint 0', t1.logs.some((l) => l.includes(me) || l.includes('push.example.test')), false)

  console.log('\n② 같은 상태로 다시 돌림(여유 60초로 같은 댓글을 다시 봄) → 0')
  const t2 = await tick(new Date(C1.getTime() + MIN))
  expect('두 번 보내지 않는다', [t2.sent.length, t2.result.body], [0, { ok: true, scanned: 1, pushed: 0, removed: 0, failed: 0 }])

  console.log('\n③ 차단한 사람 댓글 → 0')
  await prisma.userBlock.create({ data: { blockerId: me, blockedUserId: blocked } })
  const C3 = new Date(C1.getTime() + H)
  await comment(myPost, blocked, new Date(C3.getTime() - 30 * SEC))
  expect('차단한 사람의 댓글 → 보냄 0', (await tick(C3)).sent.length, 0)

  console.log('\n④ 지운 댓글 → 0')
  const C4 = new Date(C3.getTime() + H)
  await comment(myPost, other, new Date(C4.getTime() - 40 * SEC), { isDeleted: true })
  // 차단한 사람 댓글이 나를 후보로 올린다 — 그래도 지운 댓글은 세지 않는다
  await comment(myPost, blocked, new Date(C4.getTime() - 30 * SEC))
  expect('지운 댓글(+ 차단 댓글) → 보냄 0', (await tick(C4)).sent.length, 0)

  console.log('\n⑤ 비회원 댓글 → 1')
  const C5 = new Date(C4.getTime() + H)
  await comment(myPost, null, new Date(C5.getTime() - 30 * SEC))
  const t5 = await tick(C5)
  expect('비회원(authorId null) 댓글 → 보냄 1 · n=1', [t5.sent.length, t5.sent[0]?.payload.body], [1, '새 댓글 1개가 달렸어요'])

  console.log('\n⑥ 내 댓글의 답글(남의 글) → 1')
  const C6 = new Date(C5.getTime() + H)
  const mine = await comment(otherPost, me, new Date(C6.getTime() - 2 * MIN))
  await comment(otherPost, other, new Date(C6.getTime() - 30 * SEC), { parentId: mine.id })
  const t6 = await tick(C6)
  expect('부모 댓글 주인에게 보냄 1 · n=1(내가 쓴 댓글은 세지 않는다)', [t6.sent.map((s) => s.endpoint), t6.sent[0]?.payload.body], [[EP_ME], '새 댓글 1개가 달렸어요'])

  console.log('\n⑦ 종을 이미 연 뒤(notificationsSeenAt 이 더 늦음) → 0')
  const C7 = new Date(C6.getTime() + H)
  await comment(myPost, other, new Date(C7.getTime() - 2 * MIN))
  await markNotificationsSeen(prisma, me, new Date(C7.getTime() - MIN))
  expect('본 반응은 밖으로 다시 밀지 않는다(N-2)', (await tick(C7)).sent.length, 0)

  console.log('\n⑧ 시계 2초 느린 삽입 — 틱 뒤에 커밋된 now−2s 댓글을 다음 틱이 잡는다(N-3 반례)')
  const C8 = new Date(C7.getTime() + H)
  const early = await comment(myPost, other, new Date(C8.getTime() - 10 * SEC))
  const t8a = await tick(C8)
  expect('첫 틱 — 보냄 1 · lastPushAt = 그 댓글 시각', [t8a.sent.length, await lastPushAt(me)], [1, early.createdAt.getTime()])
  const late = await comment(myPost, other, new Date(C8.getTime() - 2 * SEC))
  expect('늦은 댓글의 createdAt 은 첫 틱 시각보다 앞이다(now 저장이면 영영 놓친다)', late.createdAt < C8, true)
  const t8b = await tick(new Date(C8.getTime() + 5 * MIN))
  expect('다음 틱 — 보냄 1 · n=1 · lastPushAt = 늦은 댓글 시각', [t8b.sent.length, t8b.sent[0]?.payload.body, await lastPushAt(me)], [1, '새 댓글 1개가 달렸어요', late.createdAt.getTime()])

  console.log('\n⑨ 푸시 서비스가 410 → 구독 행 삭제')
  const C9 = new Date(C8.getTime() + H)
  const u9 = await user('사라진기기', joined)
  const p9 = await post(u9)
  const EP9 = endpoint('gone')
  await subscribe(u9, EP9, new Date(C9.getTime() - H))
  const before9 = await lastPushAt(u9)
  await comment(p9, other, new Date(C9.getTime() - 30 * SEC))
  plan = (ep) => (ep === EP9 ? { gone: true } : { ok: true })
  const t9 = await tick(C9)
  expect('보냄 시도 1 · removed 1 · 행 없음 · lastPushAt 그대로', [t9.sent.length, t9.result.body, await subRow(EP9), await lastPushAt(u9)], [1, { ok: true, scanned: 1, pushed: 0, removed: 1, failed: 0 }, null, before9])

  console.log('\n⑩ 연달아 3번 실패 → 삭제')
  const C10 = new Date(C9.getTime() + H)
  const u10 = await user('안닿는기기', joined)
  const p10 = await post(u10)
  const EP10 = endpoint('flaky')
  await subscribe(u10, EP10, new Date(C10.getTime() - H))
  await comment(p10, other, new Date(C10.getTime() - 30 * SEC))
  plan = (ep) => (ep === EP10 ? { error: 'status 500' } : { ok: true })
  await tick(C10)
  const f1 = (await subRow(EP10))?.failCount
  await tick(new Date(C10.getTime() + MIN))
  const f2 = (await subRow(EP10))?.failCount
  const t10 = await tick(new Date(C10.getTime() + 2 * MIN))
  expect('실패 1 → 2 → 3번째에 삭제(removed 1 · failed 1)', [f1, f2, await subRow(EP10), t10.result.body], [1, 2, null, { ok: true, scanned: 1, pushed: 0, removed: 1, failed: 1 }])
  plan = () => ({ ok: true })

  console.log('\n⑪ 구성 없음(VAPID env 비움) → 0 건 + 로그')
  const C11 = new Date(C10.getTime() + H)
  await comment(myPost, other, new Date(C11.getTime() - 30 * SEC))
  const t11 = await tick(C11, ENV_NO_KEYS)
  expect('env 둘 다 없음 → 보냄 0 · 「push: 구성 없음」 · skipped', [t11.sent.length, t11.logs, t11.result.body], [0, ['push: 구성 없음'], { ok: true, skipped: 'not-configured', scanned: 0, pushed: 0, removed: 0, failed: 0 }])
  expect('공개 키만 있음 → 구성 없음', (await tick(C11, ENV_PUBLIC_ONLY)).logs, ['push: 구성 없음'])
  expect('같은 반응을 구성이 있는 틱은 보낸다(위 0 은 구성 때문)', (await tick(C11)).sent.length, 1)

  console.log('\n⑫ 소유자 교체(같은 endpoint 다른 회원) → 행 1 · 새 주인')
  const C12 = new Date(C11.getTime() + H)
  const ua = await user('전주인', joined)
  const ub = await user('새주인', joined)
  const pa = await post(ua)
  const pb = await post(ub)
  const EP12 = endpoint('family')
  await subscribe(ua, EP12, new Date(C12.getTime() - H))
  const outcome = await subscribe(ub, EP12, new Date(C12.getTime() - 30 * MIN))
  const rows12 = await prisma.pushSubscription.findMany({ where: { endpoint: EP12 }, select: { userId: true } })
  expect('transferred · 행 1 · 주인 = 새 회원 · 새 주인 lastPushAt = 그때', [outcome, rows12.map((r) => r.userId === ub), await lastPushAt(ub)], ['transferred', [true], C12.getTime() - 30 * MIN])
  await comment(pa, other, new Date(C12.getTime() - 40 * SEC))
  await comment(pb, other, new Date(C12.getTime() - 30 * SEC))
  const t12 = await tick(C12)
  expect('전 주인의 반응은 이 기기로 가지 않는다 · 새 주인 것만 1', [t12.sent.length, t12.result.body], [1, { ok: true, scanned: 1, pushed: 1, removed: 0, failed: 0 }])

  console.log('\n⑬ 끄기 — 본인 것만 지운다')
  expect('남의 endpoint 를 지우려 함 → 0', await removePushSubscription(prisma, me, EP12), 0)
  expect('내 것 → 1 · 행 없음', [await removePushSubscription(prisma, me, EP_ME), await subRow(EP_ME)], [1, null])
  expect('같은 기기 다시 켬 → refreshed 아님(created)', await subscribe(me, EP_ME, new Date(C12.getTime() + MIN)), 'created')
  expect('내 것 다시 보냄 → refreshed', await subscribe(me, EP_ME, new Date(C12.getTime() + 2 * MIN)), 'refreshed')

  await appCases(other, blocked, new Date(C12.getTime() + 2 * H))

  await wipe()
  console.log(`\n${SUMMARY_LABEL} — pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
