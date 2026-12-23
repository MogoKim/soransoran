#!/usr/bin/env tsx
/**
 * 알림 2단계(웹 푸시) — **실제 Postgres** 에서 5분 cron 이 누구에게 몇 건을 보내고 무엇을 빼는지 확인한다.
 *
 * 🔴 격리 DB 사슬(scripts/ci-d100-db-check.sh · work/pg/run-chain.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 cron 이 부르는 함수(runPushCron)와 구독 끝점이 부르는 함수(upsertPushSubscription · removePushSubscription)를
 *    그대로 부른다. 바꾸는 것은 전송기 하나(가짜 — 실제 푸시 서비스에 요청 0)와 시계다.
 * 🔴 VAPID 키 · CRON_SECRET 은 이 검사 안에서만 쓰는 가짜 값이다(꼴만 맞춘다 · 실제 키 0).
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run push:db-check
 *
 * `--mutation` — 자기 변이(현재 worktree 를 고치지 않고 OS 임시 사본에서 불변 조건을 하나씩 깨뜨린다 ·
 * comment-daily-cap-mutation 과 같은 방식). 변이마다 이 검사가 판정 FAIL 을 남겨야 통과다.
 * 🔴 변이 자리가 정확히 1곳이 아니면(0곳 = 문장이 옮겨졌다) FAIL 이다 — 지점 0곳은 죽은 방어다.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrismaClient } from '@prisma/client'

import { runPushCron } from '../src/lib/push-cron'
import {
  parsePushSubscriptionInput,
  removePushSubscription,
  upsertPushSubscription,
  type PushPayload,
  type SendPushResult,
} from '../src/lib/push'
import { markNotificationsSeen } from '../src/lib/queries/notifications'
import { BRAND_NAME } from '../src/lib/brand-name'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

const SUMMARY_LABEL = 'push 격리 DB 검사'

// ─────────── 자기 변이 ───────────

const CRON = 'src/lib/push-cron.ts'
const NOTIFY = 'src/lib/queries/notifications.ts'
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
]

function runMutations(): never {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const self = 'scripts/push-notify-db-check.mts'
  const FAIL_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=\\d+ fail=([1-9]\\d*)`)
  const PASS_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=[1-9]\\d* fail=0`)
  const dir = mkdtempSync(join(tmpdir(), 'push-notify-mut-'))
  const run = (): { code: number; stdout: string; tail: string } => {
    const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.ops.json', self], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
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

    console.log('\n══ 웹 푸시 cron 변이 시험 (worktree 변경 0) ══')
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

async function tick(now: Date, env: Record<string, string> = ENV, authorization = `Bearer ${SECRET}`) {
  sent = []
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
    log: (line) => logs.push(line),
  })
  return { result, sent: [...sent], logs }
}

const lastPushAt = async (userId: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { lastPushAt: true } })).lastPushAt?.getTime() ?? null
const subRow = (ep: string) => prisma.pushSubscription.findUnique({ where: { endpoint: ep }, select: { userId: true, failCount: true } })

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
