#!/usr/bin/env tsx
/**
 * 🔴 R3 게시판 되돌림 — 피벗 새 게시판 다섯의 글을 자유게시판(FREE)으로 (설계 11절 · 지시서 13 「만들 것 2」)
 *
 *   npx tsx scripts/pivot-rollback-boards.mts [--out=<파일>]                 게이트(기본) — DB 쓰기 0 · 대상 수 · id 목록 파일
 *   npx tsx scripts/pivot-rollback-boards.mts --execute --ids=<파일> [--ledger=<파일>]
 *                                                                           그 id 들만 FREE 로 · 장부(JSONL) · 이미 FREE 면 건너뜀
 *   npx tsx scripts/pivot-rollback-boards.mts --restore --ledger=<파일>      장부의 앞 게시판으로 되살림
 *   운영 DB 에서 쓰기: 위 쓰기 명령에 `--production --confirm=<지문>` — 지문은 거절 메시지 · 게이트가 찍는다.
 *
 * 🔴 R1(웹 스위치 끔) → R2(러너 revert 배포) 뒤에만 쓴다. 러너가 아직 새 게시판으로 내고 있으면 되돌린 뒤에도 새 글이 생긴다.
 * 🔴 바꾸는 값은 Post.boardType 하나다 — movePostBoardForPivotRollbackTx(어드민 게시판 이동과 같은 트랜잭션 본문 ·
 *    같은 Post 잠금 · 조건부 update · /best 동기화). 태그(PostTag) · 댓글 · 주소 칸 · 자동 운영 기록은 쓰지 않는다.
 *    (Prisma @updatedAt 이 updatedAt 을 함께 올린다 — 어드민 이동과 같다)
 * 🔴 DATABASE_URL 은 부르는 셸이 준다(.env.local 을 읽지 않는다). DB 주소를 찍지 않는다.
 * 🔴 순수 판정 · 계획은 scripts/lib/pivot-rollback-boards.mts · pivot-write-guard.mts — check:pivot-rollback-boards 가 잰다.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { PrismaClient, type BoardType } from '@prisma/client'

import { movePostBoardForPivotRollbackTx } from '../src/lib/board-move-tx'
import { OPEN_PERSONA_CANDIDATE_STATUSES, PIVOT_NEW_BOARD_TYPES, PIVOT_ROLLBACK_BOARD } from '../src/lib/board-move'
import {
  appendLedger, classifyDbEnv, digestOf, fileStamp, formatIdsFile, judgeWrite, parseIdsFile, parseJsonl, parseToolArgs,
} from './lib/pivot-write-guard.mjs'
import {
  R3_TARGET_WHERE, R3_TOOL, defaultLedgerPath, parseR3Ledger, planExecute, planRestore, r3Entry,
} from './lib/pivot-rollback-boards.mjs'

const say = (s: string): void => console.log(s)
const stop = (lines: readonly string[], code = 2): number => {
  for (const l of lines) console.error(`🔴 ${l}`)
  return code
}

async function gate(prisma: PrismaClient, out: string | null): Promise<number> {
  const rows = await prisma.post.findMany({
    where: R3_TARGET_WHERE,
    select: { id: true, boardType: true, status: true, personaId: true, operatorWriterId: true },
    orderBy: { createdAt: 'asc' },
  })
  const ids = rows.map((r) => r.id)
  const openCandidates = ids.length === 0 ? 0 : await prisma.personaApprovalQueue.count({
    where: { targetPostId: { in: ids }, status: { in: [...OPEN_PERSONA_CANDIDATE_STATUSES] } },
  })
  const tally = <K extends string>(f: (r: (typeof rows)[number]) => K): string => {
    const m = new Map<K, number>()
    for (const r of rows) m.set(f(r), (m.get(f(r)) ?? 0) + 1)
    return [...m.entries()].map(([k, n]) => `${k} ${n}`).join(' · ') || '없음'
  }
  const digest = digestOf(ids)
  const path = out ?? `pivot-r3-ids-${fileStamp(new Date())}.txt`
  writeFileSync(path, formatIdsFile(ids, [
    `${R3_TOOL} 게이트 · ${new Date().toISOString()}`,
    `대상 = boardType ∈ ${PIVOT_NEW_BOARD_TYPES.join(',')} → ${PIVOT_ROLLBACK_BOARD}`,
    `글 ${ids.length} · 지문 ${digest}`,
  ]), { encoding: 'utf8', flag: 'wx' })
  say(`R3_GATE total=${ids.length} digest=${digest} writes=0`)
  say(`  게시판별: ${tally((r) => r.boardType)}`)
  say(`  상태별: ${tally((r) => r.status)}`)
  say(`  누가 썼나: ${tally((r) => (r.personaId ? 'persona' : r.operatorWriterId ? 'operator' : 'member'))}`)
  say(`  열린 Persona 댓글 후보(이 글들을 가리킴): ${openCandidates} — 막지 않는다(참고)`)
  say(`  id 목록: ${path}`)
  say(`  다음: --execute --ids=${path}  (운영이면 --production --confirm=${digest})`)
  return 0
}

async function execute(prisma: PrismaClient, ids: string[], ledger: string): Promise<number> {
  const current = await prisma.post.findMany({ where: { id: { in: ids } }, select: { id: true, boardType: true } })
  const plan = planExecute(ids, current)
  say(`R3_EXECUTE_PLAN move=${plan.move.length} already=${plan.already.length} notFound=${plan.notFound.length} notTarget=${plan.notTarget.length}`)
  for (const n of plan.notTarget) say(`  건드리지 않음 ${n.id} (${n.boardType})`)
  let moved = 0
  let refused = 0
  for (const m of plan.move) {
    // 🔴 앞 게시판을 쓰기 전에 장부에 먼저 — 커밋 뒤 죽어도 되살릴 값이 남는다
    appendLedger(ledger, r3Entry('intent', m.id, m.from, new Date()))
    const r = await movePostBoardForPivotRollbackTx(prisma, { postId: m.id, from: m.from, to: PIVOT_ROLLBACK_BOARD })
    if (r.ok) { moved += 1; appendLedger(ledger, r3Entry('moved', m.id, m.from, new Date())) }
    else { refused += 1; appendLedger(ledger, r3Entry('refused', m.id, m.from, new Date(), r.code)); say(`  막힘 ${m.id} ${r.code}`) }
  }
  say(`R3_EXECUTE moved=${moved} refused=${refused} skippedAlreadyFree=${plan.already.length} notFound=${plan.notFound.length} notTarget=${plan.notTarget.length} ledger=${ledger}`)
  return refused === 0 && plan.notFound.length === 0 && plan.notTarget.length === 0 ? 0 : 1
}

async function restore(prisma: PrismaClient, fromById: Map<string, BoardType>, ledger: string): Promise<number> {
  const current = await prisma.post.findMany({ where: { id: { in: [...fromById.keys()] } }, select: { id: true, boardType: true } })
  const plan = planRestore(fromById, current)
  say(`R3_RESTORE_PLAN restore=${plan.restore.length} already=${plan.already.length} notFound=${plan.notFound.length} elsewhere=${plan.elsewhere.length}`)
  for (const e of plan.elsewhere) say(`  건드리지 않음 ${e.id} (지금 ${e.boardType})`)
  const log = `${ledger.replace(/\.jsonl$/, '')}.restore.jsonl`
  let restored = 0
  let refused = 0
  for (const r of plan.restore) {
    const res = await movePostBoardForPivotRollbackTx(prisma, { postId: r.id, from: PIVOT_ROLLBACK_BOARD, to: r.to })
    appendLedger(log, { v: 1, tool: R3_TOOL, kind: res.ok ? 'restored' : 'refused', id: r.id, from: PIVOT_ROLLBACK_BOARD, to: r.to, at: new Date().toISOString(), ...(res.ok ? {} : { code: res.code }) })
    if (res.ok) restored += 1
    else { refused += 1; say(`  막힘 ${r.id} ${res.code}`) }
  }
  say(`R3_RESTORE restored=${restored} refused=${refused} skippedAlready=${plan.already.length} notFound=${plan.notFound.length} elsewhere=${plan.elsewhere.length} log=${log}`)
  return refused === 0 && plan.notFound.length === 0 && plan.elsewhere.length === 0 ? 0 : 1
}

async function main(): Promise<number> {
  const parsed = parseToolArgs(process.argv.slice(2))
  if (!parsed.ok) return stop(parsed.problems)
  const args = parsed.args
  const env = classifyDbEnv(process.env)
  if (env.kind === 'missing') return stop(['DATABASE_URL 이 없다 — 부르는 셸에서 넘긴다(.env.local 을 읽지 않는다)'])
  if (env.kind === 'contradiction') return stop([env.reason])
  say(`══ R3 게시판 되돌림 · 모드 ${args.mode} · DB ${env.kind === 'isolated' ? '격리' : '🔴 운영(격리 셋이 아님)'} ══`)

  // ── 쓰기 모드: 대상 집합 · 지문을 파일에서 먼저 정하고, DB 에 붙기 전에 쓰기 여부를 판정한다 ──
  let ids: string[] = []
  let fromById = new Map<string, BoardType>()
  let ledger = ''
  if (args.mode === 'execute') {
    if (!existsSync(args.ids!)) return stop([`id 목록 파일이 없다: ${args.ids}`])
    const p = parseIdsFile(readFileSync(args.ids!, 'utf8'))
    if (p.problems.length > 0) return stop(p.problems)
    if (p.ids.length === 0) return stop(['id 목록이 비었다'], 1)
    ids = p.ids
    ledger = args.ledger ?? defaultLedgerPath(args.ids!)
  }
  if (args.mode === 'restore') {
    ledger = args.ledger!
    if (!existsSync(ledger)) return stop([`장부 파일이 없다: ${ledger}`])
    const j = parseJsonl(readFileSync(ledger, 'utf8'))
    const l = parseR3Ledger(j.rows)
    const problems = [...j.problems, ...l.problems]
    if (problems.length > 0) return stop(['장부가 깨끗하지 않다 — 되살리지 않는다(write 0)', ...problems])
    if (l.fromById.size === 0) return stop(['장부에 되살릴 글이 없다'], 1)
    fromById = l.fromById
  }
  if (args.mode !== 'gate') {
    const digest = digestOf(args.mode === 'execute' ? ids : [...fromById.entries()].map(([id, from]) => `${id}:${from}`))
    const w = judgeWrite({ env, production: args.production, confirm: args.confirm, digest })
    if (!w.ok) return stop(['쓰지 않는다(write 0 · DB 접속 0)', ...w.problems])
    say(`  쓰기 열림 · 지문 ${digest} · 대상 ${args.mode === 'execute' ? ids.length : fromById.size}`)
  }

  const prisma = new PrismaClient()
  try {
    if (args.mode === 'gate') return await gate(prisma, args.out)
    if (args.mode === 'execute') return await execute(prisma, ids, ledger)
    return await restore(prisma, fromById, ledger)
  } finally {
    await prisma.$disconnect()
  }
}

process.exitCode = await main()
