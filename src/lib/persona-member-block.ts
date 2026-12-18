/**
 * 🔴 **실회원이 차단한 Persona** (2026-12-12 창업자 결정 · C-1) — 차단한 Persona 는 그 회원의 글 · 댓글에 가지 않는다.
 *
 *    Persona 는 User 행 하나(`Persona.userId`)를 갖고, 회원의 차단(`UserBlock`)은 그 User 를 향한다.
 *    추가 댓글 생성 판정(러너)과 발행 트랜잭션이 **이 조회 하나**를 쓴다 — 두 곳이 따로 읽으면 언젠가 갈린다.
 *    🔴 러너가 tsconfig 없이 읽는 파일이다 — `server-only` · `@/` 별칭을 import 하지 않는다.
 */
import type { Prisma } from '@prisma/client'

type Db = { userBlock: Prisma.TransactionClient['userBlock'] }

/** 실회원 id → 그 회원이 차단한 Persona id. 차단이 없는 회원은 키가 없다 */
export async function readMemberBlockedPersonas(db: Db, memberIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>()
  const ids = [...new Set(memberIds)]
  if (ids.length === 0) return out
  const rows = await db.userBlock.findMany({
    where: { blockerId: { in: ids } },
    select: { blockerId: true, blockedUser: { select: { persona: { select: { id: true } } } } },
  })
  for (const r of rows) {
    const personaId = r.blockedUser.persona?.id
    if (personaId !== undefined) out.set(r.blockerId, (out.get(r.blockerId) ?? new Set<string>()).add(personaId))
  }
  return out
}
