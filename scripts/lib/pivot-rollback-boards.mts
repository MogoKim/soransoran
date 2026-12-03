/**
 * R3 게시판 되돌림(설계 11절) — 🔴 순수 계획. DB · 파일 · 시계 없음.
 *
 *   대상 = boardType 이 피벗 새 다섯(PIVOT_NEW_BOARD_TYPES)인 글 → FREE.
 *   되살림 = 장부가 적은 앞 게시판으로(FREE 에 있는 글만).
 * 쓰기는 movePostBoardForPivotRollbackTx(board-move-tx.ts — 어드민 이동과 같은 트랜잭션 본문 · Post 잠금) 하나다.
 */
import type { BoardType, Prisma } from '@prisma/client'

import { PIVOT_NEW_BOARD_TYPES, PIVOT_ROLLBACK_BOARD } from '../../src/lib/board-move'
import { POST_ID_SHAPE } from './pivot-write-guard.mjs'

export const R3_TOOL = 'pivot-rollback-boards'

/** 게이트 대상 — 새 다섯 게시판의 글 전부(상태 무관: 숨김 글도 옛 화면 기준으로 돌려 둔다) */
export const R3_TARGET_WHERE = { boardType: { in: [...PIVOT_NEW_BOARD_TYPES] } } as const satisfies Prisma.PostWhereInput

const isNewBoard = (v: unknown): v is BoardType => typeof v === 'string' && (PIVOT_NEW_BOARD_TYPES as readonly string[]).includes(v)

export type CurrentBoardRow = { id: string; boardType: BoardType }

export type ExecutePlan = {
  /** 옮길 것 — 지금 새 다섯 중 하나 */
  move: { id: string; from: BoardType }[]
  /** 이미 FREE — 건너뛴다(두 번 실행 안전) */
  already: string[]
  notFound: string[]
  /** 새 다섯도 FREE 도 아님(옛 갱년기톡 · 매거진) — 건드리지 않는다 */
  notTarget: { id: string; boardType: BoardType }[]
}

export function planExecute(ids: readonly string[], rows: readonly CurrentBoardRow[]): ExecutePlan {
  const byId = new Map(rows.map((r) => [r.id, r.boardType]))
  const plan: ExecutePlan = { move: [], already: [], notFound: [], notTarget: [] }
  for (const id of ids) {
    const b = byId.get(id)
    if (b === undefined) plan.notFound.push(id)
    else if (isNewBoard(b)) plan.move.push({ id, from: b })
    else if (b === PIVOT_ROLLBACK_BOARD) plan.already.push(id)
    else plan.notTarget.push({ id, boardType: b })
  }
  return plan
}

export type R3LedgerKind = 'intent' | 'moved' | 'refused'
export type R3LedgerEntry = {
  v: 1; tool: typeof R3_TOOL; kind: R3LedgerKind; id: string; from: BoardType; to: typeof PIVOT_ROLLBACK_BOARD; at: string; code?: string
}

/** 장부 한 줄 — 쓰기 **직전**(intent)에 앞 게시판을 먼저 적는다. 커밋 뒤 프로세스가 죽어도 앞 값이 남는다 */
export function r3Entry(kind: R3LedgerKind, id: string, from: BoardType, at: Date, code?: string): R3LedgerEntry {
  return { v: 1, tool: R3_TOOL, kind, id, from, to: PIVOT_ROLLBACK_BOARD, at: at.toISOString(), ...(code ? { code } : {}) }
}

/**
 * 장부 읽기 — id → 앞 게시판. intent · moved 줄 모두 앞 값을 적는다(같은 id 의 줄은 같은 값이어야 한다).
 * 🔴 모양이 틀린 줄 · 다른 도구 줄 · 앞 값이 새 다섯이 아닌 줄 · 한 id 에 다른 앞 값 → problems(그 id 는 빼고 보고).
 */
export function parseR3Ledger(rows: readonly unknown[]): { fromById: Map<string, BoardType>; problems: string[] } {
  const fromById = new Map<string, BoardType>()
  const conflicted = new Set<string>()
  const problems: string[] = []
  rows.forEach((r, i) => {
    const e = r as Partial<R3LedgerEntry> | null
    const at = `${i + 1}번째 장부 줄`
    if (e === null || typeof e !== 'object' || e.v !== 1 || e.tool !== R3_TOOL) { problems.push(`${at}: 이 도구의 장부 줄이 아니다`); return }
    if (typeof e.id !== 'string' || !POST_ID_SHAPE.test(e.id)) { problems.push(`${at}: 글 id 모양이 아니다`); return }
    if (!isNewBoard(e.from)) { problems.push(`${at}: 앞 게시판(${String(e.from)})이 새 다섯이 아니다`); return }
    if (e.to !== PIVOT_ROLLBACK_BOARD) { problems.push(`${at}: 보낸 곳이 ${PIVOT_ROLLBACK_BOARD} 가 아니다`); return }
    if (e.kind !== 'intent' && e.kind !== 'moved' && e.kind !== 'refused') { problems.push(`${at}: kind 를 모른다`); return }
    const prev = fromById.get(e.id)
    if (prev !== undefined && prev !== e.from) conflicted.add(e.id)
    else fromById.set(e.id, e.from)
  })
  for (const id of conflicted) {
    fromById.delete(id)
    problems.push(`글 ${id}: 장부에 앞 게시판이 둘 이상이다 — 되살리지 않는다`)
  }
  return { fromById, problems }
}

export type RestorePlan = {
  restore: { id: string; to: BoardType }[]
  /** 이미 앞 게시판 — 건너뛴다(두 번 실행 안전) */
  already: string[]
  notFound: string[]
  /** FREE 도 앞 게시판도 아님 — 그 사이 누가 옮겼다. 건드리지 않는다 */
  elsewhere: { id: string; boardType: BoardType }[]
}

export function planRestore(fromById: ReadonlyMap<string, BoardType>, rows: readonly CurrentBoardRow[]): RestorePlan {
  const byId = new Map(rows.map((r) => [r.id, r.boardType]))
  const plan: RestorePlan = { restore: [], already: [], notFound: [], elsewhere: [] }
  for (const [id, from] of [...fromById.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const b = byId.get(id)
    if (b === undefined) plan.notFound.push(id)
    else if (b === from) plan.already.push(id)
    else if (b === PIVOT_ROLLBACK_BOARD) plan.restore.push({ id, to: from })
    else plan.elsewhere.push({ id, boardType: b })
  }
  return plan
}

/** 기본 장부 경로 — id 목록 파일 옆. 같은 목록으로 다시 돌리면 같은 장부에 이어 쓴다 */
export function defaultLedgerPath(idsPath: string): string {
  return `${idsPath.replace(/\.txt$/, '')}.ledger.jsonl`
}
