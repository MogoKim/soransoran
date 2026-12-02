/**
 * Persona 코드 → 정본 카드 생일 — 발행 트랜잭션이 게시판을 쓴 사람의 그날 나이로 정할 때 넘긴다(`routeBoard`).
 *
 * 🔴 생일의 정본은 Pool 문서 카드 한 곳이다(`persona-birth-anchor` · DB 에 없다). 여기서는 읽기만 한다.
 * 🔴 못 읽으면 빈 표와 사유를 돌려준다 — 발행을 막지 않는다(나이 미상 → FORTIES · 진열 정보).
 */
import { readFileSync } from 'node:fs'

import { parsePoolDoc } from '../../src/lib/persona-pool-card'
import { AUDIT_POOL_DOC } from './auto-ready-audit-context.mjs'

export function loadPersonaBirthDates(path: string = AUDIT_POOL_DOC): { map: ReadonlyMap<string, string>; note: string | null } {
  try {
    const { cards } = parsePoolDoc(readFileSync(path, 'utf-8'))
    const map = new Map(cards.filter((c) => c.birthDate !== '').map((c) => [c.code, c.birthDate] as const))
    return { map, note: map.size === 0 ? `Pool 문서에서 생일을 하나도 읽지 못했다 (${path})` : null }
  } catch (e) {
    return { map: new Map(), note: `Pool 문서를 읽지 못했다 (${path}) — ${e instanceof Error ? e.message : String(e)}` }
  }
}
