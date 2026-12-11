#!/usr/bin/env tsx
/**
 * Persona activeHours 재생성 — **격리 DB 왕복** 검사(🔴 운영 DB 에 붙지 않는다 · 2026-12-11 리듬 P4)
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:<port>/soran_test SORAN_ISOLATED_DB=yes-throwaway \
 *     npx tsx scripts/persona-active-hours-regen-db-check.mts
 *
 * 운영 모양 그대로 Persona 209명(195명 `[[10,13],[21,23]]` · 14명 다른 구간) + 실회원 1명 + 카드 없음 1명을 넣고
 * **실제 스크립트 프로세스**(`persona-active-hours-regen.mts`)를 돌린다.
 *   ① dry-run → DB write 0 · 파일 write 0 · 표 · 표본 10 · 측정 두 줄
 *   ② --apply 에 --limit 없음 · 틀린 --limit · --backup-dir 없음 → 멈춤 · write 0
 *   ③ --apply --limit=209 --backup-dir → 백업 209행 · 새 값 = 식 · weekdayBias·burstiness·status 그대로 · 실회원·카드 없음 그대로
 *   ④ 같은 날 두 번째 --apply → 백업을 덮어쓰지 않고 멈춤 · write 0
 *   ⑤ --restore dry-run → write 0 · --restore --apply --limit=209 → 처음 스냅숏과 바이트까지 같다(211행 전부)
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const URL_ = process.env.DATABASE_URL ?? ''
{
  const problems: string[] = []
  if ((process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') problems.push('SORAN_ISOLATED_DB=yes-throwaway 가 없다')
  if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\//.test(URL_)) problems.push('DATABASE_URL 이 localhost 주소가 아니다')
  if (!/\/soran_test(\?|$)/.test(URL_)) problems.push('DATABASE_URL 의 DB 이름이 soran_test 가 아니다')
  if (problems.length > 0) {
    console.error('🔴 격리 DB 가 아니다. 멈춘다.')
    for (const p of problems) console.error(`   · ${p}`)
    process.exit(2)
  }
}

const { PrismaClient } = await import('@prisma/client')
const { personaCodeOf } = await import('../src/lib/persona-code')
const { drawActiveHours, backupFileName } = await import('./persona-active-hours-regen.mjs')

const here = dirname(fileURLToPath(import.meta.url))
const prisma = new PrismaClient()
let failures = 0
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures += 1
  console.log(`${cond ? '✅' : '❌'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
}
const run = (...args: string[]): { status: number; out: string } => {
  const r = spawnSync('npx', ['tsx', join(here, 'persona-active-hours-regen.mts'), ...args], { encoding: 'utf-8', env: process.env })
  return { status: r.status ?? 99, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
const snapshot = async (): Promise<string> => JSON.stringify(await prisma.persona.findMany({
  orderBy: { code: 'asc' },
  select: { code: true, status: true, lifeStage: true, activityRhythm: true, voiceCore: true, dailyCap: true, weeklyCap: true, userId: true },
}))

async function wipe(): Promise<void> {
  await prisma.report.deleteMany({})
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.personaApprovalQueue.deleteMany({})
  await prisma.personaActivityLog.deleteMany({})
  await prisma.scheduledThread.deleteMany({})
  await prisma.originalPostApprovalQueue.updateMany({ data: { matchedPersonaId: null } })
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
}

async function main(): Promise<void> {
  console.log('\n══ Persona activeHours 재생성 — 격리 DB 왕복 (운영 DB 0 · 네트워크 0) ══\n')
  await wipe()
  const OLD = { activeHours: [[10, 13], [21, 23]], weekdayBias: 0.5, burstiness: 0.3 }
  const VARIED = [[[9, 12]], [[7, 9], [21, 23]], [[13, 17], [22, 24]], [[8, 11], [14, 17]]] as const
  for (let i = 1; i <= 209; i += 1) {
    const u = await prisma.user.create({ data: { nickname: `ahr${i}zz${Date.now() % 100000}` }, select: { id: true } })
    const rhythm = i <= 195 ? OLD : { activeHours: VARIED[i % VARIED.length], weekdayBias: 0.6, burstiness: 0.2, note: 'card' }
    await prisma.persona.create({ data: {
      code: personaCodeOf(i), userId: u.id, status: i % 17 === 0 ? 'paused' : 'active', lifeStage: `처지 표본 ${i}`,
      voiceCore: { ending: '요' }, dailyCap: 3, weeklyCap: 12, activityRhythm: rhythm,
    } })
  }
  // 실회원 계정 1명 · 카드 없음 1명 — 둘 다 건드리지 않는다
  const real = await prisma.user.create({ data: { nickname: `ahrreal${Date.now() % 100000}` }, select: { id: true } })
  await prisma.account.create({ data: { userId: real.id, type: 'oauth', provider: 'kakao', providerAccountId: `ahr-real-${Date.now()}` } })
  await prisma.persona.create({ data: { code: 'P210', userId: real.id, status: 'active', activityRhythm: OLD } })
  const nu = await prisma.user.create({ data: { nickname: `ahrnull${Date.now() % 100000}` }, select: { id: true } })
  await prisma.persona.create({ data: { code: 'P211', userId: nu.id, status: 'active' } })
  const original = await snapshot()
  check('준비 — Persona 211행(대상 209 · 실회원 1 · 카드 없음 1)', (await prisma.persona.count()) === 211)

  const dir = mkdtempSync(join(tmpdir(), 'ahr-backup-'))
  const dry = run()
  check('① dry-run rc 0 · DB write 0 · 파일 write 0', dry.status === 0 && (await snapshot()) === original && readdirSync(dir).length === 0, dry.out.split('\n').slice(-3).join(' | '))
  check('① dry-run 표 — 쓸 행 209 · 건너뜀 2(실회원 · 읽을 수 없음) · 표본 10 · 측정 두 줄',
    dry.out.includes('쓸 행 209 · 건너뜀 2 · 문제 0 · 전체 211') && dry.out.includes('표본 10') && dry.out.includes('구간 시작 01~04 Persona 비율')
    && dry.out.includes('24칸 활동 Persona 수 최솟값') && dry.out.includes('P210    건너뜀 — 실회원') && dry.out.includes('P211    건너뜀 — activityRhythm'))
  console.log(dry.out.split('\n').filter((l) => /^ {2}표본 10\(|^ {4}P\d+ |구간 시작|최솟값|칸별/.test(l)).map((l) => `     ${l}`).join('\n'))

  const noLimit = run('--apply', `--backup-dir=${dir}`)
  const badLimit = run('--apply', '--limit=208', `--backup-dir=${dir}`)
  const noDir = run('--apply', '--limit=209')
  check('② --limit 없음 · 틀린 --limit · --backup-dir 없음 → 멈춤 · DB write 0 · 백업 0',
    noLimit.status !== 0 && badLimit.status !== 0 && noDir.status !== 0 && (await snapshot()) === original && readdirSync(dir).length === 0,
    `${noLimit.status} ${badLimit.status} ${noDir.status}`)

  const apply = run('--apply', '--limit=209', `--backup-dir=${dir}`)
  const backupPath = join(dir, backupFileName(new Date()))
  check('③ --apply --limit=209 rc 0 · 백업 파일', apply.status === 0 && existsSync(backupPath), apply.out.split('\n').slice(-4).join(' | '))
  const backup = existsSync(backupPath) ? JSON.parse(readFileSync(backupPath, 'utf-8')) as { rows: { code: string; activityRhythm: unknown }[] } : { rows: [] }
  check('③ 백업 = 적용 전 209행 값 그대로', backup.rows.length === 209
    && backup.rows.every((r) => JSON.stringify(r.activityRhythm) === JSON.stringify(JSON.parse(original).find((o: { code: string }) => o.code === r.code)?.activityRhythm)))
  const after = await prisma.persona.findMany({ orderBy: { code: 'asc' }, select: { code: true, status: true, activityRhythm: true } })
  const origRows = JSON.parse(original) as { code: string; status: string; activityRhythm: Record<string, unknown> | null }[]
  const wrong = after.filter((r) => {
    const o = origRows.find((x) => x.code === r.code)!
    if (r.code === 'P210' || r.code === 'P211') return JSON.stringify(r.activityRhythm) !== JSON.stringify(o.activityRhythm)
    const a = r.activityRhythm as Record<string, unknown>
    return JSON.stringify(a.activeHours) !== JSON.stringify(drawActiveHours(r.code)) || a.weekdayBias !== o.activityRhythm!.weekdayBias
      || a.burstiness !== o.activityRhythm!.burstiness || a.note !== o.activityRhythm!.note || r.status !== o.status
  }).map((r) => r.code)
  check('③ 새 값 = 식(코드 씨앗) · weekdayBias · burstiness · 다른 키 · status 그대로 · 실회원 · 카드 없음 그대로', wrong.length === 0, wrong.slice(0, 5).join(','))
  check('③ 반영 뒤 다시 읽은 측정 두 줄을 찍는다', apply.out.includes('반영 뒤 다시 읽음') && apply.out.includes('구간 시작 01~04'))
  const applied = await snapshot()

  const again = run('--apply', '--limit=209', `--backup-dir=${dir}`)
  check('④ 같은 날 두 번째 --apply → 백업을 덮어쓰지 않고 멈춤 · DB write 0 · 백업 그대로',
    again.status !== 0 && (await snapshot()) === applied && JSON.stringify(JSON.parse(readFileSync(backupPath, 'utf-8')).rows) === JSON.stringify(backup.rows),
    again.out.split('\n').filter((l) => l.includes('중단')).join(' '))

  const rdry = run(`--restore=${backupPath}`)
  // 새 값이 우연히 옛 값과 같은 행은 다른 행으로 세지 않는다 — 기댓값을 식으로 다시 센다
  const diffRows = origRows.filter((o) => o.code !== 'P210' && o.code !== 'P211'
    && JSON.stringify(drawActiveHours(o.code)) !== JSON.stringify(o.activityRhythm!.activeHours)).length
  check('⑤ --restore dry-run → write 0 · 지금과 다른 행 수를 찍는다', rdry.status === 0 && (await snapshot()) === applied && rdry.out.includes(`지금과 다른 행 ${diffRows}\n`),
    `기댓값 ${diffRows} · ${rdry.out.split('\n').find((l) => l.includes('지금과 다른 행')) ?? ''}`)
  const rbad = run(`--restore=${backupPath}`, '--apply', '--limit=1')
  check('⑤ --restore 에 틀린 --limit → 멈춤 · write 0', rbad.status !== 0 && (await snapshot()) === applied)
  const restore = run(`--restore=${backupPath}`, '--apply', '--limit=209')
  check('⑤ 🔴 --restore --apply --limit=209 → 211행 전부 처음 스냅숏과 같다(왕복 1회)', restore.status === 0 && (await snapshot()) === original, restore.out.split('\n').slice(-3).join(' | '))

  await wipe()
  await prisma.$disconnect()
  console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — 격리 DB · 실제 스크립트 프로세스 · 운영 DB 0`)
  process.exit(failures === 0 ? 0 : 1)
}

await main()
