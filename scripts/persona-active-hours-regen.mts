#!/usr/bin/env tsx
/**
 * Persona 활동 시간(`activityRhythm.activeHours`) 재생성 — 🔴 데이터 1회 스크립트 · dry-run 기본 (2026-12-11 리듬 2판 §4)
 *
 * 🔴 왜 다시 만드나.
 *    카드 activeHours 는 209명 거의 전부가 같은 두 구간(10~13 · 21~23)이었고 읽는 곳이 없었다. 추가 댓글의 새 사람 자리가
 *    이 값을 읽게 되면서(`persona-comment-followup.ts` `activeNow`) 사람마다 다른 시간을 갖게 한다 — 원천 글이 쓰인 시각의
 *    모양 그대로.
 *
 * 식(2판 §4 그대로 · 숫자를 새로 짓지 않는다)
 *    · Persona 마다 구간 2개(70%) 또는 3개(30%) · 구간 길이 2h 또는 3h(반반)
 *    · 구간 시작 시각 = 원천 글 시각 24칸 가중치(`SOURCE_POST_HOUR_WEIGHTS`)에서 가중 추첨
 *    · 씨앗 = `unitOf('active-hours', personaCode, …)` — 같은 코드는 언제 돌려도 같은 구간(되돌림 · 재실행이 같은 값)
 *    · 겹치거나 맞닿으면 합친다 · 자정을 넘으면 `[시작, 24)` + `[0, 끝−24)` 로 나눈다(`validateRhythm` 은 자정 넘김을 받지 않는다)
 *
 * 🔴 측정만 한다 — 막지 않고 다시 뽑지 않는다(기각 표본추출 = 규칙이다).
 *    ① 구간 시작이 01~04 시인 Persona 비율(기댓값 ≈ 8%) ② 24칸마다 활동 Persona 수(최솟값 기댓값 ≈ 11 · ≥ 5) — `measureActiveHours`.
 *    처지 텍스트와의 자동 대조는 하지 않는다 — 표본 10장을 사람이 읽는다.
 *
 * 🔴 쓰는 것: `Persona.activityRhythm` 의 `activeHours` 한 칸뿐(weekdayBias · burstiness · 다른 키 · 다른 열 그대로).
 *    실회원 계정 Persona 는 건드리지 않는다(`judgeRealMember`). activityRhythm 을 읽을 수 없는 행(null · 깨짐)은
 *    값을 지어내지 않고 건너뛴다(표에 적는다 — 소비처는 null 을 「사실 없음 = 통과」로 쓴다).
 * 🔴 `--apply` 는 `--limit=N`(대상 수와 정확히 같음) · `--backup-dir=<폴더>` 가 다 있어야 한다. 적용 전 대상 행의
 *    activityRhythm 을 `activeHours-before-<KST 날짜>.json` 으로 남기고(있으면 덮어쓰지 않고 멈춘다), 한 트랜잭션으로 쓴다.
 *    읽은 뒤 값이 바뀐 행이 하나라도 있으면 전부 되돌린다.
 * 🔴 되돌림 = 같은 스크립트 `--restore=<백업>` 1회(dry-run 기본 · `--apply --limit=N` 으로 반영).
 * 🔴 migration 아님 · Raw SQL 0 · 운영 DB 반영은 창업자 확인 뒤 메인이 한다(2026-12-16 밤) — 작업자는 격리 DB 에서만 돈다.
 *
 * 사용법
 *   npx tsx scripts/persona-active-hours-regen.mts                                              dry-run(DB write 0 · 파일 write 0)
 *   npx tsx scripts/persona-active-hours-regen.mts --apply --limit=N --backup-dir=<폴더>          🔴 반영
 *   npx tsx scripts/persona-active-hours-regen.mts --restore=<백업 파일>                          되돌림 dry-run
 *   npx tsx scripts/persona-active-hours-regen.mts --restore=<백업 파일> --apply --limit=N        🔴 되돌림 반영
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Prisma, PrismaClient } from '@prisma/client'
import { judgeRealMember } from '../src/lib/real-member-gate'
import { kstDateString } from '../src/lib/release-canary'
import { unitOf } from '../src/lib/persona-thread-plan'
import { comparePersonaCodes } from '../src/lib/persona-code'
import { activeHoursOf, measureActiveHours, validateRhythm, type ActivityRhythm } from './persona-voice-profile.mjs'
import { loadEnvLocal } from './lib/micro-seed-time.mjs'

// ─────────────────────────────────────────────────────────
// 식 — 순수 함수(DB 0)
// ─────────────────────────────────────────────────────────

/**
 * 🔴 **원천 글 시각 분포 12-11 실측**(16,567편 · 11-25 뒤 목록 관측) — KST 시(0~23)마다 몫(%) · 합 100.
 *    실측 묶음(01~05 4.6 · 09~11 20 · 14~18 31 · 19~20 10 · 21~23+00 12 · 나머지 06~08 · 12~13 22.4)을 묶음 안 칸에 고르게 나눴다.
 *    23시 0% 는 라벨 판독 한계로 00시에 섞였을 공산이라 21~00 네 칸에 고르게 둔다.
 */
export const SOURCE_POST_HOUR_WEIGHTS: readonly number[] = [
  3, // 00
  0.92, 0.92, 0.92, 0.92, 0.92, // 01~05
  4.48, 4.48, 4.48, // 06~08
  20 / 3, 20 / 3, 20 / 3, // 09~11
  4.48, 4.48, // 12~13
  6.2, 6.2, 6.2, 6.2, 6.2, // 14~18
  5, 5, // 19~20
  3, 3, 3, // 21~23
]
/** 구간 2개 몫(나머지는 3개) · 길이 2h 몫(나머지는 3h) — 2판 §4 */
export const TWO_INTERVAL_SHARE = 0.7
export const TWO_HOUR_SHARE = 0.5

/** u ∈ [0, 1) → 가중치 칸 하나 */
export function weightedHourOf(u: number, weights: readonly number[] = SOURCE_POST_HOUR_WEIGHTS): number {
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let h = 0; h < weights.length; h += 1) {
    acc += weights[h]!
    if (u * total < acc) return h
  }
  return weights.length - 1
}

/** 겹치거나 맞닿은 `[시작, 끝)` 구간을 합친다 — 시작 순 */
export function mergeIntervals(xs: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...xs].map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0] || x[1] - y[1])
  const out: [number, number][] = []
  for (const [a, b] of sorted) {
    const last = out[out.length - 1]
    if (last !== undefined && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/** 🔴 한 Persona 의 activeHours — 코드 하나가 값을 정한다(결정적) */
export function drawActiveHours(personaCode: string): [number, number][] {
  const n = unitOf('active-hours', personaCode, 'count') < TWO_INTERVAL_SHARE ? 2 : 3
  const pieces: [number, number][] = []
  for (let k = 0; k < n; k += 1) {
    const start = weightedHourOf(unitOf('active-hours', personaCode, 'start', String(k)))
    const len = unitOf('active-hours', personaCode, 'len', String(k)) < TWO_HOUR_SHARE ? 2 : 3
    const end = start + len
    if (end <= 24) pieces.push([start, end])
    else pieces.push([start, 24], [0, end - 24])
  }
  return mergeIntervals(pieces)
}

export type RegenRow = {
  code: string
  activityRhythm: unknown
  realMember: boolean
  lifeStage: string | null
}
export type RegenPlan = {
  apply: { code: string; before: Prisma.JsonObject; after: Prisma.JsonObject; activeHours: [number, number][] }[]
  skipped: { code: string; reason: string }[]
  issues: { code: string; reason: string }[]
}

/**
 * 🔴 계획 — 쓸 행 · 건너뛸 행 · 문제(하나라도 있으면 부르는 쪽이 아무것도 쓰지 않는다).
 *    after = before 그대로 + activeHours 만 새 값(다른 키를 지우지 않는다).
 */
export function planRegen(rows: readonly RegenRow[]): RegenPlan {
  const plan: RegenPlan = { apply: [], skipped: [], issues: [] }
  for (const r of rows) {
    if (r.realMember) { plan.skipped.push({ code: r.code, reason: '실회원 계정 — 건드리지 않는다' }); continue }
    if (activeHoursOf(r.activityRhythm) === null) {
      plan.skipped.push({ code: r.code, reason: 'activityRhythm 을 읽을 수 없다(null · 깨짐) — 값을 지어내지 않는다' }); continue
    }
    const before = r.activityRhythm as Prisma.JsonObject
    const activeHours = drawActiveHours(r.code)
    const after: Prisma.JsonObject = { ...before, activeHours }
    const err = validateRhythm(after as unknown as ActivityRhythm)
    if (err !== null) { plan.issues.push({ code: r.code, reason: `새 값이 검증을 통과하지 못했다: ${err}` }); continue }
    plan.apply.push({ code: r.code, before, after, activeHours })
  }
  return plan
}

export const BACKUP_VERSION = 'active-hours-backup-v1'
export type Backup = { v: typeof BACKUP_VERSION; takenAt: string; kstDate: string; rows: { code: string; activityRhythm: Prisma.JsonValue | null }[] }

export function backupOf(plan: RegenPlan, now: Date): Backup {
  return { v: BACKUP_VERSION, takenAt: now.toISOString(), kstDate: kstDateString(now), rows: plan.apply.map((a) => ({ code: a.code, activityRhythm: a.before })) }
}
export function backupFileName(now: Date): string {
  return `activeHours-before-${kstDateString(now)}.json`
}

/** 🔴 백업 판독 — 모양이 틀리면 null(되돌림 0) */
export function parseBackup(json: unknown): Backup | null {
  if (json === null || typeof json !== 'object') return null
  const b = json as Record<string, unknown>
  if (b.v !== BACKUP_VERSION || typeof b.takenAt !== 'string' || typeof b.kstDate !== 'string' || !Array.isArray(b.rows)) return null
  const seen = new Set<string>()
  for (const r of b.rows as unknown[]) {
    if (r === null || typeof r !== 'object') return null
    const x = r as Record<string, unknown>
    if (typeof x.code !== 'string' || seen.has(x.code) || !('activityRhythm' in x)) return null
    seen.add(x.code)
  }
  return json as Backup
}

export type RestorePlan = { apply: { code: string; to: Prisma.JsonValue | null }[]; issues: { code: string; reason: string }[] }
export function planRestore(dbCodes: ReadonlySet<string>, backup: Backup): RestorePlan {
  const plan: RestorePlan = { apply: [], issues: [] }
  for (const r of backup.rows) {
    if (!dbCodes.has(r.code)) plan.issues.push({ code: r.code, reason: 'DB 에서 찾지 못했다' })
    else plan.apply.push({ code: r.code, to: r.activityRhythm })
  }
  return plan
}

const jsonInputOf = (v: Prisma.JsonValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue)
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const hoursText = (h: readonly (readonly [number, number])[] | null): string =>
  h === null ? '—' : h.map(([a, b]) => `${String(a).padStart(2, '0')}~${String(b).padStart(2, '0')}`).join(' · ')

/** 🔴 측정 두 줄 + 24칸 — 막지 않는다 */
export function measureLines(label: string, list: readonly (readonly (readonly [number, number])[])[]): string[] {
  const m = measureActiveHours(list)
  return [
    `  ${label} — ${m.total}명`,
    `    ① 구간 시작 01~04 Persona 비율  ${(m.dawnStartShare * 100).toFixed(1)}% (${m.dawnStartCount}/${m.total} · 기댓값 ≈ 8% · 측정만)`,
    `    ② 24칸 활동 Persona 수 최솟값     ${m.minCount}명 (${String(m.minHour).padStart(2, '0')}시 · 기댓값 ≈ 11 · ≥ 5 · 측정만)`,
    `       칸별 ${m.perHour.map((n, h) => `${String(h).padStart(2, '0')}:${n}`).join(' ')}`,
  ]
}

// ─────────────────────────────────────────────────────────
// 실행부 — 🔴 직접 부를 때만 돈다(검사가 import 해도 DB 를 열지 않는다)
// ─────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const APPLY = argv.includes('--apply')
  const arg = (k: string): string | undefined => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
  const limitRaw = arg('limit')
  const restorePath = arg('restore')
  const backupDir = arg('backup-dir')
  const fail: (m: string) => never = (m) => { console.error(`\n🔴 중단: ${m}\n`); process.exit(1) }

  await loadEnvLocal()
  const db = (() => { try { const u = new URL(process.env.DATABASE_URL ?? ''); return `${u.hostname}:${u.port || '-'}${u.pathname}` } catch { return '(DATABASE_URL 판독 불가)' } })()
  console.log(`\n══ Persona activeHours ${restorePath === undefined ? '재생성' : '되돌림'} — ${APPLY ? '🔴 반영' : 'dry-run(write 0)'} · DB ${db} ══\n`)

  const prisma = new PrismaClient()
  // 🔴 코드 순서는 숫자순 정본(`comparePersonaCodes`) — 문자열 정렬은 P10 < P100 < P11 이다
  const readRows = async () => (await prisma.persona.findMany({
    select: { code: true, status: true, lifeStage: true, activityRhythm: true, user: { select: { providerId: true, _count: { select: { accounts: true } } } } },
  })).sort((a, b) => comparePersonaCodes(a.code, b.code))
  const rows = await readRows()
  const limitOk = (n: number): void => {
    const LIMIT = limitRaw === undefined ? null : Number.parseInt(limitRaw, 10)
    if (LIMIT === null || !Number.isInteger(LIMIT) || LIMIT < 1) fail('--apply 에는 --limit=N (1 이상) 이 함께 있어야 합니다')
    if (LIMIT !== n) fail(`--limit ${LIMIT} 이 대상 ${n} 과 다릅니다. 잘라내지 않고 멈춥니다.`)
  }

  // ── 되돌림 ──
  if (restorePath !== undefined) {
    const backup = parseBackup(JSON.parse(readFileSync(restorePath, 'utf-8')))
    if (backup === null) { await prisma.$disconnect(); fail(`백업 모양이 틀렸다: ${restorePath}`) }
    const plan = planRestore(new Set(rows.map((r) => r.code)), backup)
    const byCode = new Map(rows.map((r) => [r.code, r]))
    const changes = plan.apply.filter((a) => !sameJson(byCode.get(a.code)?.activityRhythm ?? null, a.to)).length
    console.log(`  백업 ${restorePath} · ${backup.kstDate} · ${backup.rows.length}행 · 지금과 다른 행 ${changes}`)
    if (plan.issues.length > 0) {
      for (const i of plan.issues) console.log(`  🔴 ${i.code}  ${i.reason}`)
      await prisma.$disconnect(); fail(`문제 ${plan.issues.length}건 — 아무것도 쓰지 않았습니다.`)
    }
    if (!APPLY) { await prisma.$disconnect(); console.log('\n🟡 되돌림 dry-run 입니다. DB write 0 · 반영하려면 --apply --limit=N.\n'); return }
    limitOk(plan.apply.length)
    await prisma.$transaction(async (tx) => {
      for (const a of plan.apply) await tx.persona.update({ where: { code: a.code }, data: { activityRhythm: jsonInputOf(a.to) } })
    }, { timeout: 120_000, maxWait: 30_000 })
    const after = new Map((await readRows()).map((r) => [r.code, r.activityRhythm]))
    const bad = plan.apply.filter((a) => !sameJson(after.get(a.code) ?? null, a.to)).map((a) => a.code)
    await prisma.$disconnect()
    if (bad.length > 0) fail(`되돌린 뒤 다시 읽은 값이 백업과 다르다: ${bad.slice(0, 10).join(' · ')}`)
    console.log(`\n  ✅ 되돌림 ${plan.apply.length}행 — 다시 읽은 값이 백업과 같다\n`)
    return
  }

  // ── 재생성 ──
  const regenRows: RegenRow[] = rows.map((r) => ({
    code: r.code, activityRhythm: r.activityRhythm, lifeStage: r.lifeStage,
    realMember: judgeRealMember({ accountCount: r.user?._count.accounts ?? null, providerId: r.user?.providerId ?? null }).real,
  }))
  const plan = planRegen(regenRows)
  const lifeOf = new Map(rows.map((r) => [r.code, (r.lifeStage ?? '').replace(/\s+/g, ' ').trim()]))
  console.log('  code    지금 → 새 activeHours                     처지')
  for (const a of plan.apply) {
    console.log(`  ${a.code.padEnd(6)}  ${hoursText(activeHoursOf(a.before)).padEnd(18)} → ${hoursText(a.activeHours).padEnd(24)}  ${(lifeOf.get(a.code) ?? '').slice(0, 40)}`)
  }
  for (const s of plan.skipped) console.log(`  ${s.code.padEnd(6)}  건너뜀 — ${s.reason}`)
  console.log('\n  표본 10(고르게 · 사람이 처지와 함께 읽는다)')
  const n = plan.apply.length
  for (let i = 0; i < Math.min(10, n); i += 1) {
    const a = plan.apply[Math.floor((i * n) / Math.min(10, n))]!
    console.log(`    ${a.code.padEnd(6)}  ${hoursText(a.activeHours).padEnd(24)}  ${(lifeOf.get(a.code) ?? '(처지 없음)').slice(0, 60)}`)
  }
  console.log('')
  for (const l of measureLines('지금', plan.apply.map((a) => activeHoursOf(a.before) ?? []))) console.log(l)
  for (const l of measureLines('새 값', plan.apply.map((a) => a.activeHours))) console.log(l)
  console.log(`\n  쓸 행 ${plan.apply.length} · 건너뜀 ${plan.skipped.length} · 문제 ${plan.issues.length} · 전체 ${rows.length}`)

  if (plan.issues.length > 0) {
    for (const i of plan.issues) console.log(`  🔴 ${i.code}  ${i.reason}`)
    await prisma.$disconnect(); fail(`문제 ${plan.issues.length}건 — 아무것도 쓰지 않았습니다.`)
  }
  if (!APPLY) {
    await prisma.$disconnect()
    console.log('\n🟡 dry-run 입니다. DB write 0 · 파일 write 0 · 반영하려면 --apply --limit=N --backup-dir=<폴더>.\n')
    return
  }
  limitOk(plan.apply.length)
  if (backupDir === undefined || !existsSync(backupDir)) { await prisma.$disconnect(); fail('--apply 에는 있는 폴더 --backup-dir=<폴더> 가 필요합니다') }

  const now = new Date()
  const backupPath = join(backupDir, backupFileName(now))
  // 🔴 덮어쓰지 않는다 — 같은 날 두 번째 반영이 첫 백업(진짜 「전」)을 지우면 되돌릴 길이 사라진다
  try { writeFileSync(backupPath, `${JSON.stringify(backupOf(plan, now), null, 2)}\n`, { flag: 'wx' }) } catch (e) {
    await prisma.$disconnect(); fail(`백업을 쓰지 못했다(이미 있으면 덮어쓰지 않는다): ${backupPath} — ${(e as Error).message}`)
  }
  console.log(`\n  백업 ${backupPath} (${plan.apply.length}행)`)

  await prisma.$transaction(async (tx) => {
    for (const a of plan.apply) {
      // 🔴 읽은 뒤 바뀐 행이 있으면 전부 되돌린다 — 계획이 본 값 위에서만 쓴다
      const cur = await tx.persona.findUniqueOrThrow({ where: { code: a.code }, select: { activityRhythm: true } })
      if (!sameJson(cur.activityRhythm, a.before)) throw new Error(`${a.code} 의 activityRhythm 이 계획 뒤 바뀌었다 — 전부 되돌린다`)
      await tx.persona.update({ where: { code: a.code }, data: { activityRhythm: a.after } })
    }
  }, { timeout: 120_000, maxWait: 30_000 })

  // 🔴 다시 읽기 — 새 값 · 다른 칸(status · weekdayBias · burstiness) 그대로
  const back = new Map((await readRows()).map((r) => [r.code, r]))
  const problems: string[] = []
  for (const a of plan.apply) {
    const r = back.get(a.code)
    if (r === undefined || !sameJson(r.activityRhythm, a.after)) problems.push(`${a.code} 값 불일치`)
    const before = rows.find((x) => x.code === a.code)!
    if (r !== undefined && r.status !== before.status) problems.push(`🔴 ${a.code} status 변함`)
  }
  await prisma.$disconnect()
  if (problems.length > 0) fail(`다시 읽은 값이 다르다: ${problems.slice(0, 10).join(' · ')}`)
  for (const l of measureLines('반영 뒤 다시 읽음', plan.apply.map((a) => activeHoursOf(back.get(a.code)!.activityRhythm) ?? []))) console.log(l)
  console.log(`\n  ✅ 반영 ${plan.apply.length}행 · 되돌림: --restore=${backupPath} --apply --limit=${plan.apply.length}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
