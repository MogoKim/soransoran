import 'server-only'

import type { PrismaClient } from '@prisma/client'
import { AGREEMENT_TYPE, AGREEMENT_VERSION, MARKETING_WITHDRAWAL_TYPE } from '@/lib/agreement-policy'

/**
 * 광고성 정보 수신 켜기/끄기 — 마이 페이지 한 줄이 부른다.
 *
 * 🔴 'use server' 파일에 두지 않는다. 회원 id 를 받는 함수가 그곳에 있으면 브라우저가 남의 id 로 부를 수 있다.
 *    DB 를 주입받아 격리 DB 로 시험한다(scripts/marketing-consent-check.mts).
 * 🔴 바꿨는지의 근거는 지금 값을 조건으로 건 updateMany 의 count 하나다. 두 번 눌러 동시에 와도
 *    상태가 실제로 바뀐 요청 하나만 기록을 남긴다 — 이미 꺼진 사람을 또 끄면 기록 0.
 * 🔴 상태와 기록은 같은 transaction 이다. 기록이 실패하면 상태도 되돌린다(동의 없이 켜짐 · 기록 없는 철회 0).
 */
export type MarketingConsentResult = 'changed' | 'unchanged'

export async function commitMarketingConsent(
  db: Pick<PrismaClient, '$transaction'>,
  input: { userId: string; on: boolean; at: Date },
): Promise<MarketingConsentResult> {
  const { userId, on, at } = input
  const version = AGREEMENT_VERSION[AGREEMENT_TYPE.marketing]
  const type = on ? AGREEMENT_TYPE.marketing : MARKETING_WITHDRAWAL_TYPE

  return db.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: userId, marketingConsentAt: on ? null : { not: null } },
      data: { marketingConsentAt: on ? at : null },
    })
    if (updated.count !== 1) return 'unchanged'

    await tx.agreement.upsert({
      where: { userId_type_version: { userId, type, version } },
      create: { userId, type, version, agreedAt: at },
      update: { agreedAt: at },
    })
    return 'changed'
  })
}
