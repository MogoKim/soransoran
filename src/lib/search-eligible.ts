/**
 * 자동(Persona) 글의 검색 자격 채우기 — 글 + 공개 댓글의 글자가 500 이상이 되면 Post.searchEligibleAt 을 그때로 채운다.
 *
 * 정본: 2026-12-23 검색 절벽 B-중(창업자 결정 ①) · 판정은 post-visibility.ts(isSearchIndexable · SEARCH_INDEXABLE_WHERE)가 한다.
 * 이 파일은 그 판정이 읽는 칸을 **채우기만** 한다 — 1시간 cron(`/api/internal/search-eligible`)과 초기 채움
 * (`scripts/search-eligible-backfill.mts`)이 같은 함수 하나를 부른다.
 *
 * 🔴 글자 = 태그 · 이미지 주소를 뺀 글자(postContentToText) · 공백 묶음은 한 칸. HTML 길이(content.length)로 세지 않는다 —
 *    이미지 주소 하나가 100자를 넘어 사진 글이 글 없이 자격을 얻는다(🟣 B1).
 * 🔴 한 번 채우면 지우지 않는다 — 댓글이 지워져 500 아래로 내려가도 유지한다(색인됐다 빠지는 깜빡임 0 · 「자격 잃기」 경로 0).
 * 🔴 기간 제한(lookback)이 없다 — 늦게 달린 댓글로 500 을 넘은 오래된 글도 자격을 얻는다(🟣 B2). 그래서 한 틱이 아직 비어 있는
 *    후보 **전부**를 BATCH 씩 끝까지 훑는다(오래된 것부터 · 키셋). 한 batch 만 보면 영영 얇은 옛 글 500편이 매 틱 자리를 차지해
 *    새 글이 영영 안 읽힌다.
 * 🔴 순수 모듈이다 — db · now 를 인자로 받는다. post-html(server-only) 을 import 하지 않는다(초기 채움 스크립트가 tsx 로 읽는다).
 * 🔴 숫자 500 은 코드 상수다(env 로 빼지 않는다 · 재조정은 12-30 · 1-15 실측 뒤 PR 로).
 */
import type { PrismaClient } from '@prisma/client'
import { postContentToText } from '@/lib/post-text'
import { SEARCH_BASE_WHERE } from '@/lib/post-visibility'

/** 검색 자격 글자 하한 — 글 + 공개 댓글(태그 뺀 글자) */
export const SEARCH_ELIGIBLE_MIN_CHARS = 500
/** 한 번에 읽는 후보 글 수 — 그 글들의 공개 댓글을 한 번에 읽는다 */
export const SEARCH_ELIGIBLE_BATCH = 500

type Db = Pick<PrismaClient, 'post' | 'comment'>

/** 사람이 읽는 글자 수 — 태그 · 이미지 주소를 빼고 공백 묶음을 한 칸으로 */
export function charsOf(content: string): number {
  return postContentToText(content).replace(/\s+/g, ' ').trim().length
}

export type SearchEligibleResult = {
  /** 읽은 후보 글 수(Persona · 기본 자격 · 아직 비어 있음) */
  scanned: number
  /** 그중 글자 하한을 넘은 글 수 */
  eligible: number
  /** 실제로 채운 행 수(write 꺼짐이면 0 · 겹친 틱이 먼저 채운 행은 세지 않는다) */
  filled: number
  /** 읽은 본문 글자의 UTF-8 바이트 합(글 + 댓글) — 전송량 어림 */
  readBytes: number
}

/**
 * 아직 비어 있는 자동 글 전부를 훑어 글자 하한을 넘은 글을 now 로 채운다.
 * `write: false` 면 셈만 한다(초기 채움 스크립트의 기본 · DB 쓰기 0).
 */
export async function fillSearchEligible(db: Db, now: Date, opts: { write: boolean } = { write: true }): Promise<SearchEligibleResult> {
  const out: SearchEligibleResult = { scanned: 0, eligible: 0, filled: 0, readBytes: 0 }
  let after: { createdAt: Date; id: string } | null = null
  for (;;) {
    const posts: { id: string; content: string; createdAt: Date }[] = await db.post.findMany({
      where: {
        ...SEARCH_BASE_WHERE,
        personaId: { not: null },
        searchEligibleAt: null,
        // 키셋 — (createdAt, id) 가 지난 batch 의 끝보다 뒤인 글. 채운 행은 위 조건에서 빠지므로 끝까지 한 번씩만 읽는다
        ...(after ? { AND: [{ OR: [{ createdAt: { gt: after.createdAt } }, { createdAt: after.createdAt, id: { gt: after.id } }] }] } : {}),
      },
      select: { id: true, content: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: SEARCH_ELIGIBLE_BATCH,
    })
    if (posts.length === 0) break

    const chars = new Map<string, number>()
    for (const p of posts) {
      chars.set(p.id, charsOf(p.content))
      out.readBytes += Buffer.byteLength(p.content)
    }
    const comments = await db.comment.findMany({
      where: { postId: { in: posts.map((p) => p.id) }, isDeleted: false },
      select: { postId: true, content: true },
    })
    for (const c of comments) {
      chars.set(c.postId, (chars.get(c.postId) ?? 0) + charsOf(c.content))
      out.readBytes += Buffer.byteLength(c.content)
    }

    const ids = posts.filter((p) => (chars.get(p.id) ?? 0) >= SEARCH_ELIGIBLE_MIN_CHARS).map((p) => p.id)
    out.scanned += posts.length
    out.eligible += ids.length
    if (opts.write && ids.length > 0) {
      // 🔴 비어 있는 행만 — 겹친 틱 · 초기 채움과 겹쳐도 먼저 채운 시각을 덮지 않는다(되돌리기 0)
      const { count } = await db.post.updateMany({ where: { id: { in: ids }, searchEligibleAt: null }, data: { searchEligibleAt: now } })
      out.filled += count
    }
    if (posts.length < SEARCH_ELIGIBLE_BATCH) break
    const last = posts[posts.length - 1]
    after = { createdAt: last.createdAt, id: last.id }
  }
  return out
}

/** 로그 한 줄의 시각 — KST ISO(`2026-12-24T11:00:00+09:00`) */
export function kstIso(at: Date): string {
  return `${at.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(' ', 'T')}+09:00`
}
