#!/usr/bin/env tsx
/**
 * 🔴 옛 갱년기톡 공개 글에 `#갱년기` 태그 붙이기 — 더하기만(설계 3절 · 약 75행)
 *
 *   npx tsx scripts/pivot-menopause-tags.mts [--out=<파일>]                  게이트(기본) — DB 쓰기 0 · 대상 · 이미 붙은 수 · id 목록 파일
 *   npx tsx scripts/pivot-menopause-tags.mts --execute --ids=<파일> [--ledger=<파일>]
 *                                                                          PostTag createMany(skipDuplicates) · source OPERATOR · 장부
 *   npx tsx scripts/pivot-menopause-tags.mts --restore --ledger=<파일>       이 도구가 만든 행만 지운다
 *   운영 DB 에서 쓰기: 위 쓰기 명령에 `--production --confirm=<지문>` (R3 도구와 같은 방식 · pivot-write-guard.mts)
 *
 * 🔴 Tag 행은 만들지 않는다 — `tag:sync`(#930 scripts/tag-table-sync.mts) 가 태그 표 정본에서 만든다. 없으면 멈춘다.
 * 🔴 쓰는 표는 PostTag 하나 · 갱년기 tagId 하나다. Post 행(updatedAt 포함) · 주소 · 다른 태그 · 댓글은 쓰지 않는다.
 * 🔴 execute 는 한 트랜잭션 — 읽은 뒤 만든 수가 계획과 다르면(그 사이 누가 붙였다) 전부 되돌리고 멈춘다.
 *    그래서 장부의 created 줄은 이 도구가 실제로 만든 행과 정확히 같다(되돌림이 남의 행을 지우지 않는다).
 * 🔴 DATABASE_URL 은 부르는 셸이 준다(.env.local 을 읽지 않는다). DB 주소를 찍지 않는다.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { PrismaClient } from '@prisma/client'

import {
  appendLedger, classifyDbEnv, digestOf, fileStamp, formatIdsFile, judgeWrite, parseIdsFile, parseJsonl, parseToolArgs,
} from './lib/pivot-write-guard.mjs'
import {
  MENOPAUSE_TAG, TAGS_TOOL, TAG_SOURCE, TAG_TARGET_WHERE, defaultTagLedgerPath, judgeTagRow, parseTagLedger,
  planTagExecute, planTagRestore, tagEntry, type CreatedRow,
} from './lib/pivot-menopause-tags.mjs'

const say = (s: string): void => console.log(s)
const stop = (lines: readonly string[], code = 2): number => {
  for (const l of lines) console.error(`🔴 ${l}`)
  return code
}
const RACE = 'pivot-menopause-tags: 계획과 실제 쓰기 수가 다르다(그 사이 다른 쓰기)'

async function readTag(prisma: PrismaClient): Promise<ReturnType<typeof judgeTagRow>> {
  const row = await prisma.tag.findUnique({ where: { slug: MENOPAUSE_TAG.slug }, select: { id: true, slug: true, label: true, active: true } })
  return judgeTagRow(row)
}

async function gate(prisma: PrismaClient, out: string | null): Promise<number> {
  const tag = await readTag(prisma)
  const targets = await prisma.post.findMany({ where: TAG_TARGET_WHERE, select: { id: true }, orderBy: { createdAt: 'asc' } })
  const menopauseAll = await prisma.post.count({ where: { boardType: TAG_TARGET_WHERE.boardType } })
  if (!tag.ok) {
    say(`TAGS_GATE targets=${targets.length} menopauseAllStatuses=${menopauseAll} tagRow=missing writes=0`)
    return stop([tag.problem], 3)
  }
  const tagged = new Set((await prisma.postTag.findMany({
    where: { tagId: tag.tagId, postId: { in: targets.map((t) => t.id) } }, select: { postId: true },
  })).map((r) => r.postId))
  const add = targets.map((t) => t.id).filter((id) => !tagged.has(id))
  const digest = digestOf(add)
  const path = out ?? `pivot-tags-ids-${fileStamp(new Date())}.txt`
  writeFileSync(path, formatIdsFile(add, [
    `${TAGS_TOOL} 게이트 · ${new Date().toISOString()}`,
    `대상 = 갱년기톡(MENOPAUSE) 공개 글 중 #${MENOPAUSE_TAG.label} 이 없는 글 · source ${TAG_SOURCE}`,
    `글 ${add.length} · 지문 ${digest}`,
  ]), { encoding: 'utf8', flag: 'wx' })
  say(`TAGS_GATE targets=${targets.length} alreadyTagged=${tagged.size} toAdd=${add.length} menopauseAllStatuses=${menopauseAll} tagRow=ok digest=${digest} writes=0`)
  say(`  id 목록: ${path}`)
  say(`  다음: --execute --ids=${path}  (운영이면 --production --confirm=${digest})`)
  return 0
}

async function execute(prisma: PrismaClient, ids: string[], ledger: string): Promise<number> {
  const tag = await readTag(prisma)
  if (!tag.ok) return stop([tag.problem], 3)
  const tagId = tag.tagId
  // 계획을 먼저 읽고 intent 를 남긴 뒤 트랜잭션 안에서 다시 읽어 같은 계획인지 본다
  const pre = planTagExecute(ids,
    await prisma.post.findMany({ where: { id: { in: ids } }, select: { id: true, boardType: true, status: true } }),
    new Set((await prisma.postTag.findMany({ where: { tagId, postId: { in: ids } }, select: { postId: true } })).map((r) => r.postId)))
  say(`TAGS_EXECUTE_PLAN add=${pre.add.length} already=${pre.already.length} notFound=${pre.notFound.length} notTarget=${pre.notTarget.length}`)
  for (const n of pre.notTarget) say(`  붙이지 않음 ${n.id} (${n.boardType} · ${n.status})`)
  if (pre.add.length === 0) {
    say(`TAGS_EXECUTE created=0 skippedAlready=${pre.already.length} ledger=${ledger}`)
    return pre.notFound.length === 0 && pre.notTarget.length === 0 ? 0 : 1
  }
  for (const postId of pre.add) appendLedger(ledger, tagEntry('intent', postId, tagId, new Date()))

  let created: { postId: string; createdAt: Date }[]
  try {
    created = await prisma.$transaction(async (tx) => {
      const plan = planTagExecute(pre.add,
        await tx.post.findMany({ where: { id: { in: pre.add } }, select: { id: true, boardType: true, status: true } }),
        new Set((await tx.postTag.findMany({ where: { tagId, postId: { in: pre.add } }, select: { postId: true } })).map((r) => r.postId)))
      if (plan.add.length !== pre.add.length) throw new Error(RACE)
      const made = await tx.postTag.createMany({
        data: plan.add.map((postId) => ({ postId, tagId, source: TAG_SOURCE })),
        skipDuplicates: true,
      })
      if (made.count !== plan.add.length) throw new Error(RACE)
      return tx.postTag.findMany({ where: { tagId, postId: { in: plan.add } }, select: { postId: true, createdAt: true } })
    }, { maxWait: 10_000, timeout: 30_000 })
  } catch (err) {
    if (err instanceof Error && err.message === RACE) return stop([`${RACE} — 전부 되돌렸다(write 0). 게이트부터 다시 돈다`], 1)
    throw err
  }
  for (const c of created) appendLedger(ledger, tagEntry('created', c.postId, tagId, new Date(), c.createdAt))
  say(`TAGS_EXECUTE created=${created.length} skippedAlready=${pre.already.length} notFound=${pre.notFound.length} notTarget=${pre.notTarget.length} ledger=${ledger}`)
  return pre.notFound.length === 0 && pre.notTarget.length === 0 ? 0 : 1
}

async function restore(prisma: PrismaClient, created: CreatedRow[], ledger: string): Promise<number> {
  const log = `${ledger.replace(/\.jsonl$/, '')}.restore.jsonl`
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.postTag.findMany({
      where: { OR: created.map((c) => ({ postId: c.postId, tagId: c.tagId })) },
      select: { postId: true, tagId: true, source: true, createdAt: true },
    })
    const plan = planTagRestore(created, current)
    for (const r of plan.remove) {
      // 🔴 행 하나씩 · 장부와 같은 행일 때만(source · createdAt) — 하나라도 어긋나면 전부 되돌린다
      const d = await tx.postTag.deleteMany({ where: { postId: r.postId, tagId: r.tagId, source: TAG_SOURCE, createdAt: new Date(r.createdAt) } })
      if (d.count !== 1) throw new Error(RACE)
    }
    return plan
  }, { maxWait: 10_000, timeout: 30_000 })
  for (const r of result.remove) appendLedger(log, { v: 1, tool: TAGS_TOOL, kind: 'deleted', postId: r.postId, tagId: r.tagId, createdAt: r.createdAt, at: new Date().toISOString() })
  for (const c of result.changed) say(`  지우지 않음 ${c.postId} (지금 행이 장부와 다르다)`)
  say(`TAGS_RESTORE deleted=${result.remove.length} skippedGone=${result.gone.length} changed=${result.changed.length} log=${log}`)
  return result.changed.length === 0 ? 0 : 1
}

async function main(): Promise<number> {
  const parsed = parseToolArgs(process.argv.slice(2))
  if (!parsed.ok) return stop(parsed.problems)
  const args = parsed.args
  const env = classifyDbEnv(process.env)
  if (env.kind === 'missing') return stop(['DATABASE_URL 이 없다 — 부르는 셸에서 넘긴다(.env.local 을 읽지 않는다)'])
  if (env.kind === 'contradiction') return stop([env.reason])
  say(`══ #${MENOPAUSE_TAG.label} 태그 붙이기 · 모드 ${args.mode} · DB ${env.kind === 'isolated' ? '격리' : '🔴 운영(격리 셋이 아님)'} ══`)

  let ids: string[] = []
  let created: CreatedRow[] = []
  let ledger = ''
  if (args.mode === 'execute') {
    if (!existsSync(args.ids!)) return stop([`id 목록 파일이 없다: ${args.ids}`])
    const p = parseIdsFile(readFileSync(args.ids!, 'utf8'))
    if (p.problems.length > 0) return stop(p.problems)
    if (p.ids.length === 0) return stop(['id 목록이 비었다'], 1)
    ids = p.ids
    ledger = args.ledger ?? defaultTagLedgerPath(args.ids!)
  }
  if (args.mode === 'restore') {
    ledger = args.ledger!
    if (!existsSync(ledger)) return stop([`장부 파일이 없다: ${ledger}`])
    const j = parseJsonl(readFileSync(ledger, 'utf8'))
    const l = parseTagLedger(j.rows)
    const problems = [...j.problems, ...l.problems]
    if (problems.length > 0) return stop(['장부가 깨끗하지 않다 — 지우지 않는다(write 0)', ...problems])
    if (l.intentOnly.length > 0) say(`  ⚠ intent 만 있고 created 가 없는 글 ${l.intentOnly.length} — 커밋됐는지 모른다 · 지우지 않는다(게이트로 따로 본다)`)
    if (l.created.length === 0) return stop(['장부에 지울 행이 없다'], 1)
    created = l.created
  }
  if (args.mode !== 'gate') {
    const digest = digestOf(args.mode === 'execute' ? ids : created.map((c) => `${c.postId}:${c.tagId}:${c.createdAt}`))
    const w = judgeWrite({ env, production: args.production, confirm: args.confirm, digest })
    if (!w.ok) return stop(['쓰지 않는다(write 0 · DB 접속 0)', ...w.problems])
    say(`  쓰기 열림 · 지문 ${digest} · 대상 ${args.mode === 'execute' ? ids.length : created.length}`)
  }

  const prisma = new PrismaClient()
  try {
    if (args.mode === 'gate') return await gate(prisma, args.out)
    if (args.mode === 'execute') return await execute(prisma, ids, ledger)
    return await restore(prisma, created, ledger)
  } finally {
    await prisma.$disconnect()
  }
}

process.exitCode = await main()
