/**
 * 밤 배포 도구 — 🔴 **읽기 전용 DB 도우미 하나**: 첫 댓글 대기(2026-12-10 · 옛 묶음 `first-comment-pending.mts` 를 저장소로 옮김)
 *
 * 방금 공개된 Persona 글 중 아직 댓글이 0 인 글의 수와 나이(분). findMany 만 · write 0 · 🔴 글자 · id 를 찍지 않는다.
 * 쓰는 곳: `deploy:night` 의 틈 판정(배포 · 설치 직전 「첫 댓글 대기 0」 — BACKLOG 0절 「24시간 뒤 배포 창은 조용하지 않다」 · REVIEW R14).
 *   배포기 · 설치기는 댓글 러너를 내렸다 올린다 — 그 사이 회차 · 깨움이 사라지면 그 글은 그날 판정의 첫 댓글 비율을 깎는다.
 * 🔴 게이트 창 = 그날 판정이 첫 댓글을 세는 창 — **그 트리**의 정본 `LADDER_RULE.firstCommentWindowMs`(ladder-table.ts).
 *    창이 지난 글은 기다려도 판정이 바뀌지 않는다 — count 에 넣지 않고 within<N>(재는 60분 창 · 받는 기간이 아니다 · #978)으로만 적는다.
 * 🔴 정본 모듈을 **STAGE_ROOT 트리에서** 읽는다(이 파일이 놓인 트리가 아니라) — 판정 창은 배포할 코드의 값이다.
 * 실행: STAGE_ROOT=<트리> npx tsx scripts/lib/night-deploy-readonly.mts   (cwd = 그 트리)
 *   출력 한 줄: PENDING count=<창 안 대기> oldestMin=… windowMin=… within<N>=<시한 안 대기>
 */
const ROOT = process.env.STAGE_ROOT ?? ''
if (ROOT === '') { console.error('STAGE_ROOT 가 없다'); process.exit(2) }
type TimeMod = { loadEnvLocal: () => Promise<void> }
type SignalsMod = { fillDbConnection: () => boolean }
type LadderMod = { LADDER_RULE?: { firstCommentWindowMs?: unknown } }
type LaneMod = { AUTO_FIRST_COMMENT_WINDOW_MINUTES?: unknown }
type PostRow = { createdAt: Date }
type PrismaLike = {
  post: { findMany: (q: object) => Promise<PostRow[]> }
  $disconnect: () => Promise<void>
}
type PrismaMod = { PrismaClient: new () => PrismaLike }

const { loadEnvLocal } = (await import(`${ROOT}/scripts/lib/micro-seed-time.mjs`)) as TimeMod
const { fillDbConnection } = (await import(`${ROOT}/scripts/lib/ops-signals.mjs`)) as SignalsMod
const ladder = (await import(`${ROOT}/src/lib/ladder-table.ts`)) as LadderMod
const lane = (await import(`${ROOT}/src/lib/persona-comment-auto-lane.ts`)) as LaneMod
const GATE_MS = Number(ladder.LADDER_RULE?.firstCommentWindowMs)
const LANE_MIN = Number(lane.AUTO_FIRST_COMMENT_WINDOW_MINUTES)
if (!Number.isFinite(GATE_MS) || GATE_MS <= 0 || !Number.isInteger(LANE_MIN) || LANE_MIN <= 0) {
  console.error('첫 댓글 창을 읽지 못했다'); process.exit(2)
}
await loadEnvLocal()
if (!fillDbConnection()) { console.error('no canonical DB env'); process.exit(2) }
const { PrismaClient } = (await import(`${ROOT}/node_modules/@prisma/client/index.js`)) as PrismaMod
const prisma = new PrismaClient()
try {
  const now = new Date()
  const since = new Date(now.getTime() - LANE_MIN * 60_000)
  const rows = await prisma.post.findMany({
    where: { status: 'PUBLISHED', personaId: { not: null }, createdAt: { gte: since, lte: now }, comments: { none: {} } },
    select: { createdAt: true },
  })
  const ageMs = rows.map((r) => now.getTime() - r.createdAt.getTime())
  const inGate = ageMs.filter((a) => a <= GATE_MS)
  const oldest = inGate.length > 0 ? Math.floor(Math.max(...inGate) / 60_000) : '-'
  console.log(`PENDING count=${inGate.length} oldestMin=${oldest} windowMin=${Math.round(GATE_MS / 60_000)} within${LANE_MIN}=${rows.length}`)
} finally {
  await prisma.$disconnect()
}
