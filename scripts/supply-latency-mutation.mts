#!/usr/bin/env tsx
/**
 * 🔴 **밤 4 지연 묶음(2026-11-25) — 변이 시험 · 격리 Postgres 필요**
 *
 *   npm run supply:latency-mutation   (`supply:stock-parity-db-check` 뒤에 이어 돈다 — D100 격리 DB 사슬)
 *
 *   지점 넷을 하나씩 되돌리거나 바꾸면 그 계약을 재는 검사가 반드시 FAIL 해야 한다. 한 변이라도 살아남으면 exit 1.
 *     ① 지평 끝   — 지금 창 끝까지 + 다음 창 첫 자리 1칸(`upcomingSlots`) · 판정서 §2.1 반례 표
 *     ② 게시 뒤 N — 고르는 창 N(3h · 게시 시각의 어린 끝 · `judgeSlotRelease`) · 대기 결말 lost(`pendingFateOf`) · 칸 ·
 *                   이월 셈 · 이월 기한 · 순서 점(2026-12-12 A 「고르는 한 줄」 — 옛 「수집 뒤 6시간」 지점을 옮겼다)
 *     ③ 반응 자리 — 정본 비교의 첫 열쇠(`compareSignal`) · 큐 행 신호의 자리 칸(`sourceRankSignalOf`)
 *     ④ 읽기 범위 — 큐 `createdAt ≥ 지금 − N − 시계 오차`(`loadPublishableStock` · 도장 회차 `stampTargetWhere`) · 발행 이력 8일
 *        🔴 가짜 prisma 는 where 를 무시한다 — 이 지점은 **실제 DB 검사**(`supply-stock-parity-db-check` ⑥)만 잡을 수 있다.
 *
 * 🔴 worktree 를 고치지 않는다. `src` · `scripts` 를 OS 임시 디렉터리에 복사하고 나머지는 symlink 로 잇는다.
 * 🔴 변이 지점은 정확히 한 곳이어야 한다 — 0 · 2 이상이면 멈춘다(지점이 사라진 죽은 변이를 통과로 세지 않는다).
 * 🔴 먼저 변이 없는 사본에서 쓰는 검사가 전부 PASS 하는지 본다 — 기준선이 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 격리 DB 가드는 DB 검사 자신이 한다(sentinel · localhost · soran_test) — 운영 DB 에 붙지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const STOCK = 'scripts/lib/publishable-stock.mts'
const RELEASE = 'src/lib/source-slot-release.ts'
const FATE = 'src/lib/ready-fate.ts'
const FILL = 'src/lib/supply-fill-retry.ts'
const REPO = 'src/lib/auto-ready-repo.ts'

/** 검사 실행 인자 — npm 스크립트와 같은 길로 돈다 */
const CHECKS = {
  parity: ['tsx', 'scripts/supply-stock-parity-check.mts'],
  release: ['tsx', 'scripts/source-slot-release-check.mts'],
  jit: ['tsx', 'scripts/supply-jit-contract-check.mts'],
  fill: ['tsx', 'scripts/supply-fill-retry-check.mts'],
  rank: ['tsx', 'scripts/source-rank-canon-check.mts'],
  db: ['tsx', 'scripts/supply-stock-parity-db-check.mts'],
  stamp: ['tsx', 'scripts/auto-ready-db-check.mts'],
} as const
type CheckName = keyof typeof CHECKS

type Mutation = { point: '지평 끝' | '게시 뒤 N' | '반응 자리' | '읽기 범위'; name: string; file: string; from: string; to: string; caughtBy: CheckName }
const M = (point: Mutation['point'], name: string, file: string, from: string, to: string, caughtBy: CheckName): Mutation =>
  ({ point, name, file, from, to, caughtBy })
const MUTATIONS: Mutation[] = [
  // ① 지평 끝
  M('지평 끝', '지평을 옛 "오늘 운영 창 끝까지"로 되돌린다(창 끝 조건을 뺀다)', STOCK,
    'minute <= PUBLISH_WINDOW_END_MINUTE && minute < end && simulatedPublished', 'minute <= PUBLISH_WINDOW_END_MINUTE && simulatedPublished', 'parity'),
  M('지평 끝', '창 끝 틱까지 지금 창 몫으로 센다(열린 끝 [start, end) 을 닫는다)', STOCK,
    'minute <= PUBLISH_WINDOW_END_MINUTE && minute < end && simulatedPublished', 'minute <= PUBLISH_WINDOW_END_MINUTE && minute <= end && simulatedPublished', 'parity'),
  M('지평 끝', '00:00~00:59 의 창 끝을 전날 자정 기준 그대로 쓴다(검토 R1 — 지평이 하루 끝까지 열린다)', STOCK,
    'return nowMinute < CYCLES[0]!.minute ? w.end - DAY_MINUTES : w.end', 'return w.end', 'parity'),
  M('지평 끝', '다음 창 첫 자리 1칸을 사지 않는다', STOCK,
    '...(nextWindowFirst === undefined ? [] : [nextWindowFirst])]', ']', 'parity'),
  // (2026-12-07 Fable 판정 3) 되살렸다 — 23:50 바퀴의 자리는 전부 다음 날 00:10~ 라 23:50~23:59 의 지평에 내일 몫이 실제로 있다
  //   (`supply-stock-parity-check` ②-b 23:52 · 23:57 사례). 이 변이가 잡히지 않으면 그 사례가 죽은 것이다.
  M('지평 끝', '자정을 넘는 창의 내일 몫(23:50 바퀴 00:10~00:25)을 빼먹는다', STOCK,
    'const crossing = tomorrow.filter((d) => minuteOf(d) < end)', 'const crossing: Date[] = []', 'parity'),
  // ② 게시 뒤 N (2026-12-12 A — 옛 「수집 뒤 6시간」 지점을 같은 뜻의 새 자리로 옮겼다)
  M('게시 뒤 N', 'N 판정을 지운다', RELEASE,
    "  if (!withinEligibilityWindow(span.youngestMs, i.slotAt.getTime())) return out('ineligible', 'SOURCE_TOO_OLD_AT_SLOT')\n", '', 'release'),
  M('게시 뒤 N', 'N 을 24시간으로 늘린다', RELEASE,
    'export const ELIGIBILITY_WINDOW_MS = 3 * HOUR_MS', 'export const ELIGIBILITY_WINDOW_MS = 24 * HOUR_MS', 'release'),
  M('게시 뒤 N', 'N 경계를 닫힌 쪽으로 바꾼다(정확히 3시간을 통과시킨다)', RELEASE,
    '  return atMs - clockMs < ELIGIBILITY_WINDOW_MS\n', '  return atMs - clockMs <= ELIGIBILITY_WINDOW_MS\n', 'release'),
  M('게시 뒤 N', '🔴 자격 시계를 수집 시각으로 되돌린다(옛 「수집 뒤 6시간」)', RELEASE,
    'if (!withinEligibilityWindow(span.youngestMs, i.slotAt.getTime()))', 'if (!withinEligibilityWindow(captured.getTime(), i.slotAt.getTime()))', 'release'),
  M('게시 뒤 N', '🔴 날짜만 아는 원문을 늙은 끝(그날 00:00)으로 잰다(어린 끝이 아니다)', RELEASE,
    'if (!withinEligibilityWindow(span.youngestMs, i.slotAt.getTime()))', 'if (!withinEligibilityWindow(span.oldestMs, i.slotAt.getTime()))', 'release'),
  M('게시 뒤 N', '🔴 날짜 구간의 어린 끝을 수집 시각에서 닫지 않는다(그날 끝까지 늘린다)', RELEASE,
    'const youngest = Math.max(from, Math.min(Date.parse(p.window.to), p.seenAtMs))', 'const youngest = Math.max(from, Date.parse(p.window.to))', 'release'),
  M('게시 뒤 N', 'N 사유를 만료 사유에서 뺀다(발행 트랜잭션 · 칸 해제가 그 행을 살린다)', RELEASE,
    "  'SOURCE_TOO_OLD_AT_SLOT', 'DRIVER_UNKNOWN',\n]", "  'DRIVER_UNKNOWN',\n]", 'release'),
  M('게시 뒤 N', '🔴 대기 결말이 N 사유를 lost 로 세지 않는다(수율이 부풀어 공급이 덜 산다 · 판정서 R12)', FATE,
    "export const AGE_LIMIT_LOSS_REASONS: readonly ReleaseReason[] = ['SOURCE_TOO_OLD_AT_SLOT']",
    'export const AGE_LIMIT_LOSS_REASONS: readonly ReleaseReason[] = []', 'jit'),
  M('게시 뒤 N', '재고 칸이 N 사유를 "모름" 칸으로 보낸다', STOCK,
    "hold === 'SOURCE_TOO_OLD_AT_SLOT' ? 'releaseIneligible'", "false ? 'releaseIneligible'", 'parity'),
  M('게시 뒤 N', '🔴 이월 셈이 게시 대신 수집 시각으로 만료를 잰다', FILL,
    'return c !== null && c <= nowMs && p !== null && withinEligibilityWindow(p, atMs)', 'return c !== null && c <= nowMs && withinEligibilityWindow(c, atMs)', 'fill'),
  M('게시 뒤 N', '🔴 이월 파일 순위가 게시 대신 수집 시각으로 선다', FILL,
    '    const t = isoMs(x.postedAt)\n', '    const t = isoMs(x.capturedAt)\n', 'fill'),
  M('게시 뒤 N', '이월 기한을 옛 24시간으로 되돌린다(값이 둘이 된다)', FILL,
    'export const CARRY_OVER_LOOKBACK_MS = ELIGIBILITY_WINDOW_MS', 'export const CARRY_OVER_LOOKBACK_MS = 24 * 3_600_000', 'fill'),
  M('게시 뒤 N', '🔴 날짜만 아는 원문의 순서 점을 구간 가운데가 아니라 그날 00:00 으로 세운다', RELEASE,
    'orderMs: from + (youngest - from) / 2', 'orderMs: from', 'release'),
  M('게시 뒤 N', '🔴 큐 행 순위 신호가 게시 대신 수집 시각을 읽는다(옛 「수집 최신순」)', RELEASE,
    '  return { reaction: reactionPlaceOf(read.record), latestAtMs: span === null ? null : span.orderMs, tieBreak }',
    '  return { reaction: reactionPlaceOf(read.record), latestAtMs: captured instanceof Date ? captured.getTime() : null, tieBreak }', 'rank'),
  // ③ 반응 자리
  M('반응 자리', '🔴 정본 비교에서 반응 자리(첫 열쇠)를 지운다(옛 「게시 최신순」으로 되돌아간다)', RELEASE,
    '    || (b.reaction ?? UNKNOWN_REACTION_PLACE) - (a.reaction ?? UNKNOWN_REACTION_PLACE)\n', '', 'rank'),
  M('반응 자리', '🔴 큐 행 순위 신호가 자리 칸을 빼먹는다(발행 줄만 옛 순서로 선다)', RELEASE,
    '  return { reaction: reactionPlaceOf(read.record), latestAtMs:', '  return { latestAtMs:', 'rank'),
  // ④ 읽기 범위 — 실제 DB 만 잡는다
  M('읽기 범위', '큐 읽기 범위를 지운다(죽은 행을 매 틱 다시 읽는다)', STOCK,
    "where: { status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null, createdAt: { gte: queueReadFromOf(now) } },",
    "where: { status: { in: ['APPROVED', 'EDITED'] }, createdPostId: null },", 'db'),
  M('읽기 범위', '큐 읽기 범위에서 시계 오차를 뺀다(경계 행을 놓친다)', RELEASE,
    '  new Date(now.getTime() - ELIGIBILITY_WINDOW_MS - SOURCE_CLOCK_SKEW_MS)',
    '  new Date(now.getTime() - ELIGIBILITY_WINDOW_MS)', 'db'),
  M('읽기 범위', '도장 회차가 범위 밖 죽은 행을 다시 본다(묶음마다 열림 근거를 다시 읽는다 · 2026-12-21)', REPO,
    "decidedBy: { startsWith: 'machine:' }, createdAt: { gte: queueReadFromOf(now) },",
    "decidedBy: { startsWith: 'machine:' },", 'stamp'),
  M('읽기 범위', '발행 이력 범위를 지운다(8일 밖 기록까지 읽는다)', STOCK,
    "where: { kind: 'post', createdAt: { gte: new Date(now.getTime() - HISTORY_LOOKBACK_DAYS * DAY_MS) } },",
    "where: { kind: 'post' },", 'db'),
]

const dir = mkdtempSync(join(tmpdir(), 'supply-latency-mut-'))
const run = (c: CheckName): { ok: boolean; tail: string } => {
  const r = spawnSync('npx', [...CHECKS[c]], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 600_000 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const firstFail = out.split('\n').find((l) => /FAIL|❌/.test(l))?.trim().slice(0, 160) ?? ''
  return { ok: r.status === 0, tail: firstFail || (out.trim().split('\n').slice(-1)[0] ?? '') }
}
let survived = 0
const caughtByPoint = new Map<Mutation['point'], number>()
try {
  for (const e of readdirSync(root)) {
    if (e === 'src' || e === 'scripts' || e === '.git' || e === '.next') continue
    symlinkSync(join(root, e), join(dir, e))
  }
  cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
  cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true })

  console.log('\n══ 밤 4 지연 묶음 변이 시험 (worktree 변경 0 · 격리 DB 검사 포함) ══')
  for (const c of new Set(MUTATIONS.map((m) => m.caughtBy))) {
    const base = run(c)
    console.log(`  ${base.ok ? '✅' : '🔴'} 변이 없는 사본 — ${c} ${base.ok ? 'PASS' : 'FAIL'} (${base.tail})`)
    if (!base.ok) throw new Error(`하네스 기준선 ${c} 가 FAIL 이다 — 변이 시험이 아무것도 증명하지 않는다`)
  }
  for (const m of MUTATIONS) {
    const path = join(dir, m.file)
    const orig = readFileSync(path, 'utf-8')
    const n = orig.split(m.from).length - 1
    if (n !== 1) throw new Error(`변이 대상이 정확히 한 곳이 아니다(${n}) — ${m.name}`)
    writeFileSync(path, orig.replace(m.from, m.to))
    try {
      const r = run(m.caughtBy)
      if (r.ok) { survived += 1; console.log(`  🔴 살아남음 [${m.point}] ${m.name} (${m.caughtBy})`) } else {
        caughtByPoint.set(m.point, (caughtByPoint.get(m.point) ?? 0) + 1)
        console.log(`  ✅ 잡힘 [${m.point}] ${m.name} (${m.caughtBy}) — ${r.tail}`)
      }
    } finally {
      writeFileSync(path, orig)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const points: Mutation['point'][] = ['지평 끝', '게시 뒤 N', '반응 자리', '읽기 범위']
const deadPoint = points.filter((p) => (caughtByPoint.get(p) ?? 0) === 0)
console.log(`\n  지점별 잡힘 — ${points.map((p) => `${p} ${caughtByPoint.get(p) ?? 0}/${MUTATIONS.filter((m) => m.point === p).length}`).join(' · ')}`)
const ok = survived === 0 && deadPoint.length === 0
console.log(`${ok ? '✅' : '🔴'} 변이 ${MUTATIONS.length - survived}/${MUTATIONS.length} 잡힘${deadPoint.length > 0 ? ` · 🔴 잡힌 변이 0 인 지점: ${deadPoint.join(', ')}` : ''}`)
process.exit(ok ? 0 : 1)
