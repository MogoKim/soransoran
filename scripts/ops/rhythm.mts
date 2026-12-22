#!/usr/bin/env tsx
/**
 * 하루 글 · 댓글 **리듬 관측** — 🔴 읽기 전용: Prisma `findMany` 만 · Raw SQL 0 · write 0 · provider 0 (리듬 3판 S6 · W3)
 *
 *   npm run ops:rhythm -- --date=YYYY-MM-DD [--json]
 *
 * 무엇을 내나(그 KST 하루 00:00~24:00 · 사람이 읽는 시각은 전부 KST):
 *   ① 시간대별 공개 자동 글 수(Persona 가 쓴 공개 글 · 매거진 밖) · Persona 댓글 수(그날 달린 것 전부 — 어느 글이든)
 *   ② 새벽 비중(01:00~05:59 · 표 파일 기대치와 나란히) · 6~8시 비중 · 가장 바쁜 한 시간
 *   ③ 그날 자동 글의 공개 뒤 시차 누적(30분 · 1 · 2 · 3 · 4 · 6 · 8시간)
 *   ④ 글당 Persona 댓글 수 분포 · 중앙 · 평균 · 1개짜리
 *   ⑤ 계획 대비 — 글마다 `threadSizeOf(글 id, 원천 수)` 로 계획 크기를 다시 세운 합 · 달성률(러너 · 단계 증거와 같은 판독)
 *   ⑥ 자리 종류별 수(그날 Persona 댓글) — 구조 칸만 읽는다(`seatKindsOf`). 못 읽는 자리는 「판독 불가」와 이유로 센다
 *   ⑦ 첫 댓글까지 — 10분 안 편수 / 전체 · 중앙
 *   ⑧ 이웃한 공개 글의 5분 간격 쌍 · 60분 넘는 공백
 *   ⑨ 호스트 파일이 있을 때만 — 러너 로그의 글별 `ENQUEUE_BLOCKED` 줄 상위 5 · 그날 댓글 장부의 유료 요청 수 · 비용. 없으면 「미관측」
 *   ⑩ 존재 곡선 §6 — 그날까지 30일(KST) Persona 댓글의 사람별 시간대 수 · 상위 3시간 · 새벽 비중 · 새벽 인원/일 · 새벽 몫 상위 31명
 *   끝에 3판 §7 · 존재 곡선 §6 통과선과 나란히 한 표. 🔴 이 명령은 아무것도 막지 않는다 — 종료 코드는 조회 · 인자 실패 때만 0 이 아니다.
 *
 * 🔴 출력하지 않는 것: 글 · 댓글 본문 · 제목 · 닉네임 · 실회원 원문. 글 id 는 앞 8자만.
 * 🔴 자동 출처(첫 댓글 · 추가 댓글 레인 표식)는 읽지 않는다 — 살아 있는 Persona 댓글 전부를 센다. 단계 증거(출처 축)와 수가 다를 수 있다.
 * 접속은 다른 운영 읽기 도구와 같은 길(`loadEnvLocal` → `fillDbConnection`)이다. 집계는 `scripts/lib/rhythm-metrics` 의 순수 함수다.
 */
import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { PrismaClient } from '@prisma/client'

import {
  THREAD_SOURCE_QUEUE_SELECT, sourceCommentCountOf, threadSourceByPost, threadSourceQueueWhereOf,
} from '../../src/lib/persona-thread-source'
import { threadSourceForPost } from '../../src/lib/persona-thread-target'
import { ledgerPathOf, readLedgerDay } from '../lib/llm-ledger-store.mjs'
import { loadEnvLocal } from '../lib/micro-seed-time.mjs'
import { LOG_DIR, fillDbConnection } from '../lib/ops-signals.mjs'
import { commentLoopLedgerDir } from '../lib/persona-comment-loop.mjs'
import {
  PRESENCE_WINDOW_DAYS, SEAT_KINDS, SEAT_LABEL, blockedCountsOf, isDawnHour, kstDayRangeOf, kstHourOf, kstStampOf, ledgerSummaryOf,
  metricsLines, passTableLines, passTableOf, presenceMetricsOf, presencePassTableOf, rhythmMetricsOf, seatKindsOf,
  type SeatKind, type SeatRow,
} from '../lib/rhythm-metrics.mjs'

/** 댓글 러너 launchd 의 표준 출력 파일 이름(`persona-comment-runner-template` 의 StandardOutPath) */
const RUNNER_LOG_FILE = 'persona-comment-runner.log'
const BLOCKED_TOP = 5

const argv = process.argv.slice(2)
const HELP = `사용: npm run ops:rhythm -- --date=YYYY-MM-DD [--json]
  읽기 전용(findMany 만). 그 KST 하루의 글 · 댓글 리듬과 3판 §7 통과선 · 그날까지 30일 존재 곡선 §6 을 나란히 낸다. 아무것도 막지 않는다.`
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0) }
const known = (a: string): boolean => a === '--json' || a.startsWith('--date=')
const unknownArgs = argv.filter((a) => !known(a))
if (unknownArgs.length > 0) { console.error(`🔴 모르는 인자 ${unknownArgs.join(' ')}\n${HELP}`); process.exit(2) }
const DATE = argv.find((a) => a.startsWith('--date='))?.slice('--date='.length) ?? ''
const JSON_OUT = argv.includes('--json')
const range = kstDayRangeOf(DATE)
if (range === null) { console.error(`🔴 --date=YYYY-MM-DD 가 필요하다(받은 값 "${DATE}")\n${HELP}`); process.exit(2) }

const isNight = (ms: number): boolean => isDawnHour(kstHourOf(ms))

async function readBlocked(id8s: ReadonlySet<string>): Promise<Map<string, number> | null> {
  const path = join(LOG_DIR, RUNNER_LOG_FILE)
  if (!existsSync(path)) return null
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf-8' }), crlfDelay: Number.POSITIVE_INFINITY })
  const collected: string[] = []
  for await (const line of lines) if (line.includes('ENQUEUE_BLOCKED')) collected.push(line)
  return blockedCountsOf(collected, id8s)
}

function readLedger(date: string): ReturnType<typeof ledgerSummaryOf> | { error: string } | null {
  const path = ledgerPathOf(commentLoopLedgerDir(), date)
  if (!existsSync(path)) return null
  const r = readLedgerDay(path)
  return r.ok ? ledgerSummaryOf(r.entries) : { error: r.reason }
}

async function main(): Promise<number> {
  const { fromMs, toMs } = range!
  await loadEnvLocal()
  if (!fillDbConnection()) { console.error('🔴 DATABASE_URL 을 읽지 못했다 — 조회 0'); return 2 }
  const prisma = new PrismaClient()
  try {
    const readAtMs = Date.now()
    const from = new Date(fromMs)
    const to = new Date(toMs)
    // 자동 글 — Persona 가 쓴 공개 글 · 매거진 밖 · 공개 시각(publishAt ?? createdAt — 러너와 같은 판독)이 그날
    const dayPosts = await prisma.post.findMany({
      where: {
        personaId: { not: null }, status: 'PUBLISHED', boardType: { not: 'MAGAZINE' },
        OR: [{ publishAt: { gte: from, lt: to } }, { publishAt: null, createdAt: { gte: from, lt: to } }],
      },
      select: { id: true, personaId: true, publishAt: true, createdAt: true },
    })
    // 그날 달린 살아 있는 Persona 댓글 — 어느 글이든
    const dayComments = await prisma.comment.findMany({
      where: { commentOrigin: 'PERSONA', isDeleted: false, createdAt: { gte: from, lt: to } },
      select: { id: true, postId: true, createdAt: true },
    })
    const dayPostIds = dayPosts.map((p) => p.id)
    const relatedIds = [...new Set([...dayPostIds, ...dayComments.map((c) => c.postId)])]
    const relatedPosts = relatedIds.length === 0 ? [] : await prisma.post.findMany({
      where: { id: { in: relatedIds } }, select: { id: true, personaId: true },
    })
    // 자리 종류 · 글당 수의 재료 — 그 글들의 댓글 전부(지운 것 · 모든 출처 포함 · 본문 없음)
    const rows = relatedIds.length === 0 ? [] : await prisma.comment.findMany({
      where: { postId: { in: relatedIds } },
      select: { id: true, postId: true, parentId: true, personaId: true, commentOrigin: true, isDeleted: true, createdAt: true },
    })
    const queue = dayPostIds.length === 0 ? [] : await prisma.originalPostApprovalQueue.findMany({
      where: threadSourceQueueWhereOf(dayPostIds), select: THREAD_SOURCE_QUEUE_SELECT,
    })
    // ⑩ 존재 곡선 §6 — 그날 끝까지 30일(KST) 살아 있는 Persona 댓글 · 사람 id · 시각만
    const windowFromMs = toMs - PRESENCE_WINDOW_DAYS * 24 * 3_600_000
    const windowComments = await prisma.comment.findMany({
      where: { commentOrigin: 'PERSONA', isDeleted: false, createdAt: { gte: new Date(windowFromMs), lt: to } },
      select: { personaId: true, createdAt: true },
    })
    await prisma.$disconnect()

    const sourceByPost = threadSourceByPost(queue)
    const posts = dayPosts.map((p) => ({
      id: p.id,
      publishedAtMs: (p.publishAt ?? p.createdAt).getTime(),
      // 🔴 Persona 글이라 실회원 표지가 서지 않는다 — 원천 수 그대로(큐 행 없으면 null → 계획 1)
      source: threadSourceForPost('persona', sourceByPost.has(p.id) ? sourceCommentCountOf(sourceByPost.get(p.id)) : null),
      authorPersonaId: p.personaId,
    }))
    const dayPostSet = new Set(dayPostIds)
    const postComments = rows
      .filter((r) => dayPostSet.has(r.postId) && r.commentOrigin === 'PERSONA' && !r.isDeleted)
      .map((r) => ({ postId: r.postId, atMs: r.createdAt.getTime(), personaId: r.personaId }))
    const metrics = rhythmMetricsOf({ posts, postComments, hourCommentMs: dayComments.map((c) => c.createdAt.getTime()), readAtMs })

    // ⑥ 자리 종류 — 그날 달린 Persona 댓글
    const seatRows: SeatRow[] = rows.map((r) => ({
      id: r.id, postId: r.postId, parentId: r.parentId, personaId: r.personaId, origin: r.commentOrigin, isDeleted: r.isDeleted, atMs: r.createdAt.getTime(),
    }))
    const authorOf = new Map(relatedPosts.map((p) => [p.id, p.personaId]))
    const kinds = seatKindsOf(seatRows, authorOf)
    const seatTally = { all: new Map<SeatKind, number>(), night: new Map<SeatKind, number>(), other: new Map<SeatKind, number>() }
    const unknownReasons = new Map<string, number>()
    for (const c of dayComments) {
      const k = kinds.get(c.id) ?? { kind: 'unknown' as const, reason: '그 글의 댓글 조회에 없다' }
      const bump = (m: Map<SeatKind, number>): void => { m.set(k.kind, (m.get(k.kind) ?? 0) + 1) }
      bump(seatTally.all)
      bump(isNight(c.createdAt.getTime()) ? seatTally.night : seatTally.other)
      if (k.kind === 'unknown') unknownReasons.set(k.reason ?? '(이유 없음)', (unknownReasons.get(k.reason ?? '(이유 없음)') ?? 0) + 1)
    }

    // ⑨ 호스트 파일 — 있을 때만
    const id8s = new Set(dayPostIds.map((id) => id.slice(0, 8)))
    const blocked = await readBlocked(id8s)
    const blockedTop = blocked === null ? null : [...blocked].sort((a, b) => b[1] - a[1]).slice(0, BLOCKED_TOP)
    const ledger = readLedger(DATE)
    const costUsd = ledger === null || 'error' in ledger ? null : ledger.settledUsd + ledger.openReservedUsd
    const pass = passTableOf(metrics, {
      dayComplete: readAtMs >= toMs,
      blockedTop: blockedTop === null ? null : (blockedTop[0]?.[1] ?? 0),
      costUsd,
    })
    const presence = presenceMetricsOf(
      windowComments.map((c) => ({ postId: '', atMs: c.createdAt.getTime(), personaId: c.personaId })), windowFromMs, PRESENCE_WINDOW_DAYS)
    const presencePass = presencePassTableOf(presence, readAtMs >= toMs)

    if (JSON_OUT) {
      console.log(JSON.stringify({
        date: DATE, readAt: kstStampOf(readAtMs), dayComplete: readAtMs >= toMs, metrics,
        seats: Object.fromEntries(SEAT_KINDS.map((k) => [k, { all: seatTally.all.get(k) ?? 0, night: seatTally.night.get(k) ?? 0, other: seatTally.other.get(k) ?? 0 }])),
        unknownReasons: Object.fromEntries(unknownReasons),
        blockedTop: blockedTop === null ? null : blockedTop.map(([id8, n]) => ({ post: id8, lines: n })),
        ledger: ledger === null ? null : ledger,
        pass,
        presence: { from: kstStampOf(windowFromMs), ...presence, pass: presencePass },
      }, null, 2))
      return 0
    }
    const out: string[] = []
    out.push(`== 리듬 관측 ${DATE} (KST 00:00~24:00) · 읽은 시각 ${kstStampOf(readAtMs)} KST${readAtMs >= toMs ? '' : ' · 🟡 하루 진행 중'}`)
    out.push(`   자동 글 ${posts.length}편 · 그날 Persona 댓글 ${dayComments.length}개 · 🔴 읽기 전용(findMany) · 본문 · 이름 출력 0`)
    out.push(...metricsLines(metrics))
    const seatLine = (m: Map<SeatKind, number>): string => SEAT_KINDS.map((k) => `${SEAT_LABEL[k]} ${m.get(k) ?? 0}`).join(' · ')
    out.push(`⑥ 자리 종류(그날 Persona 댓글) ${seatLine(seatTally.all)}`)
    out.push(`   새벽(01:00~05:59) ${seatLine(seatTally.night)}`)
    out.push(`   그 밖           ${seatLine(seatTally.other)}`)
    if (unknownReasons.size > 0) out.push(`   판독 불가 이유 ${[...unknownReasons].map(([r, n]) => `${r} ${n}`).join(' · ')}`)
    out.push(blockedTop === null
      ? `⑨ 막힌 글 — 미관측(러너 로그 ${join(LOG_DIR, RUNNER_LOG_FILE)} 없음)`
      : `⑨ 막힌 글(ENQUEUE_BLOCKED 줄 · 로그 전체에서 그날 글 id 앞 8자) 상위 ${BLOCKED_TOP} ${blockedTop.length === 0 ? '없음(0)' : blockedTop.map(([id8, n]) => `${id8} ${n}`).join(' · ')}`)
    out.push(ledger === null
      ? `⑨ 댓글 장부 — 미관측(${DATE}.jsonl 없음)`
      : 'error' in ledger ? `⑨ 댓글 장부 — 미관측(읽지 못함: ${ledger.error})`
        : `⑨ 댓글 장부 ${DATE} 유료 요청 ${ledger.paidRequests}회 · 정산 $${ledger.settledUsd.toFixed(4)} · 열린 예약 $${ledger.openReservedUsd.toFixed(4)}`)
    out.push('', '3판 §7 통과선과 나란히(막지 않는다 · 미관측은 미관측):', ...passTableLines(pass))
    out.push('', `⑩ 존재 곡선 §6 — ${kstStampOf(windowFromMs)} ~ ${DATE} 끝 KST (${PRESENCE_WINDOW_DAYS}일 · Persona 댓글 ${presence.comments}개):`,
      ...passTableLines(presencePass))
    out.push('', '· 자동 출처 표식은 읽지 않는다 — 살아 있는 Persona 댓글 전부를 센다(단계 증거의 출처 축과 수가 다를 수 있다).')
    console.log(out.join('\n'))
    return 0
  } catch (e) {
    console.error(`🔴 조회 실패 — ${e instanceof Error ? e.name : 'unknown'}`)
    await prisma.$disconnect().catch(() => undefined)
    return 1
  }
}

process.exit(await main())
