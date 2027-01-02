/**
 * 알림 cron(5분마다 · vercel.json · `/api/internal/notify-push`) — 종 1단계가 세는 반응을 밖으로 한 번 알린다.
 *
 * 🔴 길은 둘이다 — 앱 기기가 있으면 앱으로, 앱 성공이 0이면 같은 회차에 웹으로. 웹을 남기는 이유: PC 와 앱을 안 까는 사람의
 *    길이고, 앱을 지운 사람이 알림을 잃지 않는다. 구성(env)은 길마다 따로 보고, 둘 다 없을 때만 「구성 없음」이다.
 * 🔴 새 정의 0 — 세는 것은 종의 점 · 목록과 같은 함수(countNewReactions = loadScope + reactionsWhere)다.
 *    지운 댓글 · 내가 쓴 것 · 차단한 사람 제외 · Persona · 운영자 · 비회원 댓글 포함이 저절로 같다.
 * 🔴 거꾸로 돈다(🟣 N-7): 지난 틱 이후(now − 5분 − 여유 60초) 생긴 댓글 → 그 글의 주인 · 부모 댓글의 주인 →
 *    그중 웹 구독 또는 앱 기기가 있는 회원만 센다. 쿼리 수가 새 댓글 수에 비례하고 구독자 수와 무관하다.
 *    여유 60초로 겹쳐 보는 댓글은 since(lastPushAt)가 걸러 두 번 보내지 않는다.
 * 🔴 since = max(lastPushAt, notificationsSeenAt, now − 30일)(🟣 N-2) — 종을 이미 열어 본 반응은 다시 밀지 않는다.
 * 🔴 저장하는 lastPushAt = 센 반응의 max(createdAt)(🟣 N-3) — 발송 시각(now)을 적으면 시계가 늦은 삽입
 *    (createdAt < now 인데 틱 뒤에 커밋된 댓글)을 영영 놓친다. 경계는 gt 다.
 * 🔴 회원마다 1건(「새 댓글 N개」) · 기기마다 1번. 밤 규칙 · 하루 상한은 없다(사건이 한 달 한 자릿수).
 * 🔴 사고 선(🟣 N-5): 보낸 회원마다 로그 한 줄 `push user=<id 끝 4자> n=<수> at=<KST ISO>` — 그 밖 개인정보 0.
 *    아침 점검이 Vercel 함수 로그에서 「같은 회원 하루 3건 넘음」을 읽으면 env 를 비운다. 발송 표는 만들지 않는다.
 * 🔴 db · send · sendApp · log 를 인자로 받는다. 격리 DB 검사(scripts/push-notify-db-check.mts)가 그대로 부른다.
 */
import type { PrismaClient } from '@prisma/client'
import { validCleanupAuthorization } from '@/lib/post-exposure-cleanup'
import { NOTIFICATION_WINDOW_MS, countNewReactions } from '@/lib/queries/notifications'
import { createAppPushSender, isAppPushConfigured, type SendAppPush } from '@/lib/fcm'
import { isPushConfigured, reactionPushPayload, sendPush, type SendPush, type SendPushResult } from '@/lib/push'

type Db = Pick<PrismaClient, 'user' | 'post' | 'comment' | 'userBlock' | 'pushSubscription' | 'appPushDevice'>
type Env = Readonly<Record<string, string | undefined>>

/** cron 간격 */
export const PUSH_CRON_INTERVAL_MS = 5 * 60 * 1000
/** 겹쳐 보는 여유 — 틱이 조금 늦거나 커밋이 늦은 댓글을 다음 틱이 다시 본다 */
export const PUSH_SCAN_SLACK_MS = 60 * 1000
/** 연달아 이만큼 실패하면 구독 · 기기를 지운다 */
export const PUSH_MAX_FAILS = 3

export function pushScanFrom(now: Date): Date {
  return new Date(now.getTime() - PUSH_CRON_INTERVAL_MS - PUSH_SCAN_SLACK_MS)
}

/** 로그의 시각 — 사람이 읽으므로 KST(+09:00) ISO */
const KST_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
function kstIso(at: Date): string {
  const p = Object.fromEntries(KST_PARTS.formatToParts(at).map((part) => [part.type, part.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+09:00`
}

const latest = (...dates: (Date | null)[]): Date =>
  dates.reduce<Date>((a, b) => (b && b > a ? b : a), new Date(0))

/**
 * 거꾸로 돌기 — 창 안에 생긴 댓글의 글 주인 · 부모 댓글 주인 중 웹 구독 또는 앱 기기가 있는 회원.
 * 🔴 여기서는 후보만 고른다. 차단 · 삭제 · 본인 · 숨김 글 판정은 countNewReactions 하나가 한다.
 */
export async function pushCandidateUserIds(db: Db, now: Date): Promise<string[]> {
  const recent = await db.comment.findMany({
    where: { createdAt: { gt: pushScanFrom(now) }, isDeleted: false },
    select: { postId: true, parentId: true },
  })
  if (recent.length === 0) return []
  const postIds = [...new Set(recent.map((c) => c.postId))]
  const parentIds = [...new Set(recent.flatMap((c) => (c.parentId ? [c.parentId] : [])))]
  const [posts, parents] = await Promise.all([
    db.post.findMany({ where: { id: { in: postIds } }, select: { authorId: true } }),
    parentIds.length > 0 ? db.comment.findMany({ where: { id: { in: parentIds } }, select: { authorId: true } }) : [],
  ])
  const owners = [...new Set([...posts, ...parents].flatMap((row) => (row.authorId ? [row.authorId] : [])))]
  if (owners.length === 0) return []
  const users = await db.user.findMany({
    where: { id: { in: owners }, OR: [{ pushSubscriptions: { some: {} } }, { appPushDevices: { some: {} } }] },
    select: { id: true },
  })
  return users.map((u) => u.id)
}

export type PushCronCounts = { scanned: number; pushed: number; removed: number; failed: number }

export type PushCronResult = {
  status: number
  body: { ok: false } | ({ ok: true; skipped?: 'not-configured' } & PushCronCounts)
}

/** 한 회원의 기기들에 한 길로 보낸다 — 결과를 행과 셈에 적고 성공 수를 돌려준다. 웹과 앱의 실패 규칙이 이것 하나다 */
async function deliver<Row extends { id: string; failCount: number }>(
  rows: readonly Row[],
  send: (row: Row) => Promise<SendPushResult>,
  store: Record<'ok' | 'fail' | 'remove', (id: string) => Promise<unknown>>,
  counts: PushCronCounts,
): Promise<number> {
  let delivered = 0
  for (const row of rows) {
    const result = await send(row)
    if ('ok' in result) {
      delivered += 1
      await store.ok(row.id)
    } else if ('gone' in result) {
      counts.removed += 1
      await store.remove(row.id)
    } else if (row.failCount + 1 >= PUSH_MAX_FAILS) {
      counts.failed += 1
      counts.removed += 1
      await store.remove(row.id)
    } else {
      counts.failed += 1
      await store.fail(row.id)
    }
  }
  return delivered
}

/**
 * cron 한 번 — 인증 → 구성 → 후보 → 회원마다 세기 → 기기마다 보내기.
 *  · scanned = 센 회원 수 · pushed = 성공한 발송(기기) 수
 *  · removed = 지운 구독 · 기기(사라졌다는 답 · 연달아 3번 실패) · failed = 실패한 발송(사라졌다는 답 제외)
 */
export async function runPushCron(input: {
  authorization: string | null
  env: Env
  db: Db
  now?: Date
  send?: SendPush
  sendApp?: SendAppPush
  log?: (line: string) => void
}): Promise<PushCronResult> {
  const log = input.log ?? ((line: string) => console.log(line))
  if (!validCleanupAuthorization(input.authorization, input.env.CRON_SECRET)) return { status: 401, body: { ok: false } }

  const counts: PushCronCounts = { scanned: 0, pushed: 0, removed: 0, failed: 0 }
  const webReady = isPushConfigured(input.env)
  const appReady = isAppPushConfigured(input.env)
  if (!webReady && !appReady) {
    log('push: 구성 없음')
    return { status: 200, body: { ok: true, skipped: 'not-configured', ...counts } }
  }

  const { db, env } = input
  const now = input.now ?? new Date()
  const send: SendPush = input.send ?? ((target, payload) => sendPush(target, payload, env))
  const sendApp: SendAppPush = input.sendApp ?? createAppPushSender(env)
  const windowStart = new Date(now.getTime() - NOTIFICATION_WINDOW_MS)

  let userIds: string[]
  try {
    userIds = await pushCandidateUserIds(db, now)
  } catch {
    log('push: 새 댓글을 읽지 못함 — 건너뜀')
    return { status: 500, body: { ok: false } }
  }

  for (const userId of userIds) {
    const tag = userId.slice(-4)
    try {
      const user = await db.user.findUnique({
        where: { id: userId },
        select: {
          lastPushAt: true,
          notificationsSeenAt: true,
          pushSubscriptions: { select: { id: true, endpoint: true, p256dh: true, auth: true, failCount: true } },
          appPushDevices: { select: { id: true, token: true, failCount: true } },
        },
      })
      if (!user) continue
      const devices = appReady ? user.appPushDevices : []
      const subs = webReady ? user.pushSubscriptions : []
      if (devices.length === 0 && subs.length === 0) continue
      counts.scanned += 1
      const since = latest(user.lastPushAt, user.notificationsSeenAt, windowStart)
      const { count, latestAt } = await countNewReactions(db, userId, since, now)
      if (count === 0 || latestAt === null) continue

      const payload = reactionPushPayload(count)
      const toApp = async (device: { token: string }) => {
        const result = await sendApp(device.token, payload)
        // 이유를 남긴다 — 키가 틀리면 모든 기기가 같은 이유로 실패하고, 3번이면 행이 지워진다
        if ('error' in result) log(`push: 앱 발송 실패 user=${tag} ${result.error}`)
        return result
      }
      let delivered = await deliver(devices, toApp, {
        ok: (id) => db.appPushDevice.update({ where: { id }, data: { lastOkAt: now, failCount: 0 } }),
        fail: (id) => db.appPushDevice.update({ where: { id }, data: { failCount: { increment: 1 } } }),
        remove: (id) => db.appPushDevice.deleteMany({ where: { id } }),
      }, counts)
      if (delivered === 0) {
        delivered = await deliver(subs, (sub) => send(sub, payload), {
          ok: (id) => db.pushSubscription.update({ where: { id }, data: { lastOkAt: now, failCount: 0 } }),
          fail: (id) => db.pushSubscription.update({ where: { id }, data: { failCount: { increment: 1 } } }),
          remove: (id) => db.pushSubscription.deleteMany({ where: { id } }),
        }, counts)
      }
      counts.pushed += delivered
      if (delivered > 0) {
        // 앞으로만 간다 — 겹친 틱이 더 이른 값으로 되돌리지 않는다
        await db.user.updateMany({
          where: { id: userId, OR: [{ lastPushAt: null }, { lastPushAt: { lt: latestAt } }] },
          data: { lastPushAt: latestAt },
        })
        log(`push user=${tag} n=${count} at=${kstIso(now)}`)
      }
    } catch {
      counts.failed += 1
      log(`push: user=${tag} 처리 실패 — 다음 회원으로`)
    }
  }
  return { status: 200, body: { ok: true, ...counts } }
}
