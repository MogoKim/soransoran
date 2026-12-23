import { unstable_cache } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { COMMUNITY_VISIBLE_WHERE } from '@/lib/post-visibility'
import { COMMUNITY_BOARD_TYPES } from '@/lib/board-registry'
import { EXCLUDE_GREETING } from '@/lib/greeting-policy'

/** 이야기 수를 다시 세는 간격(초) — 하루 ≈50편이 붙는 수라 10분 묵어도 사실이 어긋나지 않는다 */
export const STORY_COUNT_REVALIDATE_SECONDS = 600

/**
 * 「이야기 N편」의 N — 커뮤니티 게시판에 공개된 글 수(가입 인사 제외).
 *
 * 🔴 목록에 보이는 글과 같은 조건이다(COMMUNITY_VISIBLE_WHERE · 커뮤니티 게시판 · 가입 인사 제외) —
 *    누구나 목록을 넘겨 확인할 수 있는 수만 말한다. 조회 · 공감 · 접속자 같은 보이는 값은 쓰지 않는다.
 * 🔴 보는 사람과 무관한 사이트 전체 수라 UserBlock 필터를 걸지 않는다. 그래서 모두가 한 값을 나눠 쓰고,
 *    unstable_cache 로 10분에 한 번만 센다 — 글 상세를 열 때마다 count 하지 않는다.
 */
export const getCommunityStoryCount = unstable_cache(
  () =>
    prisma.post.count({
      where: { boardType: { in: [...COMMUNITY_BOARD_TYPES] }, ...COMMUNITY_VISIBLE_WHERE, AND: [EXCLUDE_GREETING] },
    }),
  ['community-story-count'],
  { revalidate: STORY_COUNT_REVALIDATE_SECONDS },
)
