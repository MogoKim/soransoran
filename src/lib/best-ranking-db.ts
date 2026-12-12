import type { BoardType, Prisma } from '@prisma/client'
import { COMMUNITY_BOARDS } from '@/lib/board-registry'
import { DISCOVERY_ELIGIBLE_WHERE } from '@/lib/post-visibility'

/**
 * /best 공개 자격 — 보는 사람과 무관하다. 읽기(queries/best.ts)가 창 · 차단 필터를 얹는다.
 * 순서는 best-ranking.ts(창) · popularity.ts(점수)가 정한다. 여기는 공개 자격 하나만 둔다.
 */

const COMMUNITY_BOARD_TYPES = COMMUNITY_BOARDS.map((b) => b.type) as BoardType[]

export const BEST_PUBLIC_WHERE = {
  boardType: { in: COMMUNITY_BOARD_TYPES },
  ...DISCOVERY_ELIGIBLE_WHERE,
} satisfies Prisma.PostWhereInput
