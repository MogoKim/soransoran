#!/usr/bin/env tsx
/**
 * 광고성 정보 수신 켜기/끄기 검사 — 상태(User.marketingConsentAt)와 동의 기록(Agreement)이 같이 움직이는가.
 *
 *   tsx --tsconfig tsconfig.ops.json scripts/marketing-consent-check.mts                 소스 연결 (DB 0)
 *   SORAN_ISOLATED_DB=yes-throwaway DATABASE_URL=postgresql://…@127.0.0.1:…/soran_… \
 *   tsx --tsconfig tsconfig.ops.json scripts/marketing-consent-check.mts --isolated-db   + 격리 Postgres
 *
 * 🔴 --isolated-db 는 로컬 주소와 soran_ DB 이름, SORAN_ISOLATED_DB=yes-throwaway 가 모두 맞을 때만 연결한다.
 */
import { readFileSync } from 'node:fs'
import type { Prisma } from '@prisma/client'
import { join } from 'node:path'

import { AGREEMENT_TYPE, AGREEMENT_VERSION, MARKETING_WITHDRAWAL_TYPE } from '../src/lib/agreement-policy'
import { commitMarketingConsent } from '../src/lib/marketing-consent'

const ROOT = process.cwd()
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const code = (s: string) => s.replace(/^\s*(\*|\/\/|\/\*\*|\{\/\*).*$/gm, '')

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

console.log('\n■ 1. 연결 — 허브 한 줄 · 서버 액션 · 방침 문장')
const hub = code(read('src/app/my/page.tsx'))
const row = code(read('src/components/features/my/MarketingConsentRow.tsx'))
const action = code(read('src/lib/actions/profile.ts'))
const privacy = read('src/app/privacy/page.tsx')
check('허브가 켜기/끄기 줄을 그린다(지금 값을 넘긴다)', /<MarketingConsentRow initialOn=\{profile\.marketingConsentAt !== null\}/.test(hub))
check('줄이 서버 액션을 부른다', row.includes('setMarketingConsent(next)'))
check('서버 액션이 transaction 함수를 부른다', action.includes('commitMarketingConsent(prisma, { userId, on, at })'))
check('끄기는 온보딩·차단 가드를 지나지 않는다(켜기만)', /if \(on\) \{\s*const blocked = await requireOnboarded\(userId\)/.test(action))
check('방침에서 "그 동의를 받고 있지 않습니다" 문장이 사라졌다', !/받고\s+있지\s+않습니다/.test(privacy))
check('방침이 끄는 곳(내 정보 · 「광고성 정보 받기」)을 적는다', privacy.includes('「광고성 정보 받기」') && privacy.includes('href="/my"'))
check('줄 라벨과 방침이 같은 이름을 쓴다', row.includes('광고성 정보 받기'))

if (process.argv.includes('--isolated-db')) {
  console.log('\n■ 2. 격리 Postgres — 끄기 · 다시 켜기 · 처음 켜기 · 동시 요청')
  const url = process.env.DATABASE_URL ?? ''
  const guard = process.env.SORAN_ISOLATED_DB === 'yes-throwaway'
    && /^postgresql:\/\/[^@/]+@(127\.0\.0\.1|localhost|\[::1\]):\d+\/soran_[a-z0-9_]+$/.test(url)
  check('격리 DB 가드(로컬 주소 · soran_ DB · 명시 플래그)', guard)
  if (guard) {
    const { PrismaClient } = await import('@prisma/client')
    const prisma = new PrismaClient()
    const version = AGREEMENT_VERSION[AGREEMENT_TYPE.marketing]
    const T0 = new Date('2026-08-30T00:00:00Z')
    const T1 = new Date('2026-12-02T03:00:00Z')
    const T2 = new Date('2026-12-02T04:00:00Z')
    const T3 = new Date('2026-12-02T05:00:00Z')
    const rowsOf = (userId: string) => prisma.agreement.findMany({
      where: { userId, type: { in: [AGREEMENT_TYPE.marketing, MARKETING_WITHDRAWAL_TYPE] } },
      select: { type: true, version: true, agreedAt: true },
    })
    const stateOf = async (userId: string) =>
      (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { marketingConsentAt: true } })).marketingConsentAt
    try {
      // 가입 때 동의한 회원(온보딩이 남기는 모양 그대로)
      const user = await prisma.user.create({ data: { isOnboarded: true, marketingConsentAt: T0 } })
      await prisma.agreement.create({ data: { userId: user.id, type: AGREEMENT_TYPE.marketing, version, agreedAt: T0 } })

      const off = await commitMarketingConsent(prisma, { userId: user.id, on: false, at: T1 })
      const afterOff = await rowsOf(user.id)
      const withdrawal = afterOff.filter((r) => r.type === MARKETING_WITHDRAWAL_TYPE)
      check('끄기 → changed · marketingConsentAt null', off === 'changed' && (await stateOf(user.id)) === null)
      check('끄기 → 철회 기록 1(판본 = 동의 판본 · 시각 = 끈 시각)', withdrawal.length === 1
        && withdrawal[0]!.version === version && withdrawal[0]!.agreedAt.getTime() === T1.getTime(), JSON.stringify(afterOff))
      check('끄기 → 동의 기록은 지우지 않는다(사실 기록)', afterOff.some((r) => r.type === AGREEMENT_TYPE.marketing && r.agreedAt.getTime() === T0.getTime()))

      const offAgain = await commitMarketingConsent(prisma, { userId: user.id, on: false, at: T2 })
      const afterOffAgain = await rowsOf(user.id)
      check('이미 꺼진 것을 또 끄기 → unchanged · 기록 변화 0', offAgain === 'unchanged'
        && JSON.stringify(afterOffAgain) === JSON.stringify(afterOff))

      const on = await commitMarketingConsent(prisma, { userId: user.id, on: true, at: T3 })
      const afterOn = await rowsOf(user.id)
      const consent = afterOn.filter((r) => r.type === AGREEMENT_TYPE.marketing)
      check('다시 켜기 → changed · marketingConsentAt = 켠 시각', on === 'changed' && (await stateOf(user.id))?.getTime() === T3.getTime())
      check('다시 켜기 → 동의 기록 1(시각 = 다시 켠 시각)', consent.length === 1 && consent[0]!.agreedAt.getTime() === T3.getTime(), JSON.stringify(afterOn))
      check('다시 켜기 → 철회 기록은 그대로(마지막 철회 시각)', afterOn.filter((r) => r.type === MARKETING_WITHDRAWAL_TYPE)
        .every((r) => r.agreedAt.getTime() === T1.getTime()))

      // 가입 때 동의하지 않은 회원이 처음 켠다
      const fresh = await prisma.user.create({ data: { isOnboarded: true } })
      const first = await commitMarketingConsent(prisma, { userId: fresh.id, on: true, at: T1 })
      const freshRows = await rowsOf(fresh.id)
      check('처음 켜기 → 동의 기록 1 새로 · 철회 0', first === 'changed' && freshRows.length === 1
        && freshRows[0]!.type === AGREEMENT_TYPE.marketing && (await stateOf(fresh.id))?.getTime() === T1.getTime())

      // 두 번 눌러 동시에 와도 상태를 바꾼 요청 하나만 기록한다
      const N = 8
      const outcomes = await Promise.all(Array.from({ length: N }, (_, i) =>
        commitMarketingConsent(prisma, { userId: fresh.id, on: false, at: new Date(T2.getTime() + i) }).catch(() => 'error' as const)))
      const winners = outcomes.filter((o) => o === 'changed').length
      const raceRows = (await rowsOf(fresh.id)).filter((r) => r.type === MARKETING_WITHDRAWAL_TYPE)
      check(`동시 끄기 ${N}건 → changed 정확히 1 · 나머지 unchanged · 오류 0`, winners === 1
        && outcomes.filter((o) => o === 'unchanged').length === N - 1, outcomes.join(','))
      check('동시 끄기 → 철회 기록 1 · 승자 시각', raceRows.length === 1
        && raceRows[0]!.agreedAt.getTime() === T2.getTime() + outcomes.indexOf('changed'))

      // 기록이 실패하면 상태도 되돌린다(기록 없는 철회 0)
      const victim = await prisma.user.create({ data: { isOnboarded: true, marketingConsentAt: T0 } })
      let threw = false
      try {
        const failingRecord = {
          $transaction: (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
            prisma.$transaction(async (tx) => fn(Object.assign(Object.create(tx) as Prisma.TransactionClient, {
              agreement: { upsert: async () => { throw new Error('강제 실패') } },
            }))),
        } as unknown as Parameters<typeof commitMarketingConsent>[0]
        await commitMarketingConsent(failingRecord, { userId: victim.id, on: false, at: T1 })
      } catch {
        threw = true
      }
      check('기록 실패 → 상태 그대로(동의 시각 유지) · 철회 기록 0', threw
        && (await stateOf(victim.id))?.getTime() === T0.getTime() && (await rowsOf(victim.id)).length === 0)

      // 없는 회원
      check('없는 회원 → unchanged · 기록 0', (await commitMarketingConsent(prisma, { userId: 'missing-user', on: false, at: T1 })) === 'unchanged'
        && (await rowsOf('missing-user')).length === 0)
    } finally {
      await prisma.$disconnect()
    }
  }
}

console.log(`\n광고성 정보 수신 검사: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
