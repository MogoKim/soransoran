#!/usr/bin/env tsx
/**
 * 🔴 **계획 held 만료 전이 — 실행 검사 (격리 Postgres 전용)** (2026-11-29 · 11-28 판정 F)
 *
 *   발행 러너가 계획 때 `held` 로 뺀 행 중 만료 사유(`EXPIRING_REASONS`)를 낸 행을 **그 틱에** EXPIRED 로 옮기는지,
 *   그리고 그 전이가 생기면서 뜻이 바뀌는 공급 회차 정합(함정 1)이 거짓 실패를 내지 않는지를 **러너 프로세스**와
 *   정본 함수로 본다. 판정을 복제하지 않는다 — 러너(`original-post-auto-publish.mts --apply`) · `expireHeldRows` ·
 *   공급 러너 `snapshot` · `runVerifyInputOf` 를 그대로 부른다.
 *
 *     ① 러너 프로세스 — 만료 사유 행이 그 틱에 EXPIRED + `RELEASE_EXPIRED:<사유>` + 도장(ineligible/unknown) · dry-run 은 쓰기 0
 *     ② 안 건드림 — eligible 행 · 선택기 밖(legacy) 행 · 만료가 아닌 사유(Persona `NO_PERSONA_AT_SLOT` · `HARD_GATE`)
 *     ③ CAS — 같은 스냅샷으로 두 번(순차 · 동시) 옮겨도 한 번 · 그 사이 바뀐 행(편집 · 철회 · 발행)은 덮지 않음 ·
 *        결속 값 없으면 쓰지 않음 · 러너 두 프로세스 동시
 *     ④ 함정 1 — 공급 회차 사이 러너의 만료 전이는 정합 실패가 아니다 · 진짜 재고 감소는 여전히 실패
 *   (함정 2 — 도장 전 기계 행 EXPIRED 가 lost 로 남는지 — 는 `stage:db-check` ⑪ 이 cohort 판독기로 본다)
 *
 * 🔴 운영 DB 에 절대 붙이지 않는다(sentinel · localhost · soran_test). 모델 호출 0 · launchctl 0 · 발행 0.
 *    러너 자식에는 격리 DB 주소 · 단계 키 · 주입 시각만 담은 새 env 를 넘긴다(부모 env 상속 없음 · 임시 HOME).
 * 🔴 회차 시각은 벽시계보다 **이틀 뒤**로 주입한다 — 다른 검사가 남긴 행(생성 = 벽시계)이 러너 읽기 범위(3h10m) 밖이 된다.
 *
 *   npm run publish:release-expire-db-check
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PrismaClient } from '@prisma/client'

import {
  AUTOFILL_PROMPT_VERSION, AUTOFILL_MODEL, AUTOFILL_SITE_PREFIX,
  MACHINE_PROMPT_VERSION, MACHINE_MODEL, MACHINE_SITE_PREFIX, MACHINE_PROFILE,
} from '../src/lib/micro-seed-supply-autofill'
import { MACHINE_REVIEWED_BY } from '../src/lib/original-post-auto-publish'
import { currentQualityContract, QUALITY_CONTRACT_KEY } from '../src/lib/quality-contract'
import { judgeSlotRelease, RELEASE_STAMP_KEY, type SlotReleaseVerdict } from '../src/lib/source-slot-release'
import { expireHeldRows, RELEASE_EXPIRED_PREFIX } from '../src/lib/release-expire'
import { runVerifyInputOf, verifyRun } from '../src/lib/supply-process'
import { snapshot } from './supply-process.mjs'
import { fakeEvidenceGate } from './lib/fake-source-evidence.mjs'
import { markedStageEnv } from './lib/stage-decision-fixture'
import { RUN_AT_ENV } from './lib/run-clock.mjs'
import { EVENT_WAKE_ENV } from './lib/runner-wake.mjs'

// ── 🔴 격리 가드 — 주소를 찍지 않는다 ──
const URL = process.env.DATABASE_URL ?? ''
const problems: string[] = []
if ((process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') problems.push('SORAN_ISOLATED_DB=yes-throwaway 가 없다')
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\//.test(URL)) problems.push('DATABASE_URL 이 localhost 주소가 아니다')
if (!/\/soran_test(\?|$)/.test(URL)) problems.push('DATABASE_URL 의 DB 이름이 soran_test 가 아니다')
if (problems.length > 0) {
  console.error('🔴 격리 DB 가 아니다. 멈춘다.')
  for (const p of problems) console.error(`   · ${p}`)
  process.exit(2)
}

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`) }
}

const prisma = new PrismaClient()
const H = 3_600_000
const KST = 9 * H
/** 🔴 회차 시각 — 벽시계 이틀 뒤 그날 13:00 KST(다른 검사가 남긴 행이 읽기 범위 밖이 된다) */
const RUN_AT = new Date(Math.floor((Date.now() + 2 * 864e5 + KST) / 864e5) * 864e5 - KST + 13 * H)
const kstDate = (d: Date): string => new Date(d.getTime() + KST).toISOString().slice(0, 10)
const STAGE_ENV = markedStageEnv({ SORAN_CAPACITY_STAGE: 'd5', SORAN_RELEASE_STAGE: 'd1' }, kstDate(RUN_AT))
const TAG = `rx${Date.now().toString(36)}`

/** 🔴 러너 자식 HOME — 사건 깨움 꺼짐 표식만 있다(운영 HOME 을 읽지 않는다) */
const CHILD_HOME = realpathSync(mkdtempSync(join(tmpdir(), 'soran-release-expire-home-')))
mkdirSync(join(CHILD_HOME, 'Library', 'Application Support', 'soransoran'), { recursive: true, mode: 0o700 })
const CHILD_ENV_FILE = join(CHILD_HOME, 'Library', 'Application Support', 'soransoran', 'env.local')
writeFileSync(CHILD_ENV_FILE, `${EVENT_WAKE_ENV}=off\n`, { mode: 0o600 })
chmodSync(CHILD_ENV_FILE, 0o600)
const runnerEnv = (at: Date): Record<string, string> => ({
  PATH: process.env.PATH ?? '', HOME: CHILD_HOME,
  DATABASE_URL: URL, DIRECT_URL: URL, SORAN_ISOLATED_DB: 'yes-throwaway',
  [RUN_AT_ENV]: at.toISOString(), ...STAGE_ENV,
})
const RUNNER = ['tsx', 'scripts/original-post-auto-publish.mts']
function runRunner(at: Date, args: readonly string[]): { code: number; out: string } {
  const r = spawnSync('npx', [...RUNNER, ...args], { env: runnerEnv(at), encoding: 'utf-8', timeout: 300_000 })
  return { code: r.status ?? -1, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` }
}
function runRunnerAsync(at: Date, args: readonly string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const c = spawn('npx', [...RUNNER, ...args], { env: runnerEnv(at) })
    let out = ''
    c.stdout.on('data', (d: Buffer) => { out += d.toString() })
    c.stderr.on('data', (d: Buffer) => { out += d.toString() })
    c.on('close', (code) => resolve({ code: code ?? -1, out }))
  })
}
const APPLY_MANUAL = ['--apply', '--limit=1', '--trigger=manual'] as const
const APPLY_LOCAL = ['--apply', '--limit=1', '--trigger=local'] as const
/** 러너 줄 `⌛→ 만료 전이 N건` 의 N(없으면 null) */
const transitionsOf = (out: string): number | null => {
  const m = /⌛→ 만료 전이 (\d+)건/.exec(out)
  return m === null ? null : Number(m[1])
}
const racedOf = (out: string): number => Number(/경쟁 skip (\d+)건/.exec(out)?.[1] ?? 0)

// ─────────────────────────────────────────────────────────
// 시드 — 사람이 고른 글(형식 human · founder) · 기계 글(founder 확인) · legacy
// ─────────────────────────────────────────────────────────
let seq = 0
type Kind = 'human' | 'machine' | 'legacy'
async function row(o: {
  kind?: Kind; gate: Record<string, unknown>; createdAt: Date; decidedBy?: string; matchedPersonaId?: string
}): Promise<string> {
  seq += 1
  const kind = o.kind ?? 'human'
  const site = kind === 'machine' ? `${MACHINE_SITE_PREFIX}navercafe:${TAG}` : kind === 'human' ? `${AUTOFILL_SITE_PREFIX}${TAG}` : `legacy:${TAG}`
  const raw = await prisma.microSeedRawContent.create({
    data: {
      origin: 'live', sourceSite: site, sourceUrl: `https://example.invalid/${TAG}/${seq}`, sourceArticleId: `${TAG}-${seq}`,
      sourceCapturedAt: o.createdAt, rawTitle: `원문 ${seq}`, rawBody: `원문 본문 ${seq}`,
    },
    select: { id: true },
  })
  const q = await prisma.originalPostApprovalQueue.create({
    data: {
      sourceRawContentId: raw.id, status: 'APPROVED', draftTitle: `베란다 화분 이야기 ${seq}`,
      draftBody: `베란다에 화분을 들였더니 아침이 달라졌어요 ${seq}. 다들 키우는 식물 있으세요?`,
      gateVerdict: 'PASS', gateResults: o.gate as never,
      promptVersion: kind === 'machine' ? MACHINE_PROMPT_VERSION : kind === 'human' ? AUTOFILL_PROMPT_VERSION : '13~14판',
      model: kind === 'machine' ? MACHINE_MODEL : kind === 'human' ? AUTOFILL_MODEL : 'old',
      decidedBy: o.decidedBy ?? (kind === 'machine' ? MACHINE_REVIEWED_BY : 'founder'),
      dedupKey: `${TAG}-${seq}`, createdAt: o.createdAt,
      ...(o.matchedPersonaId === undefined ? {} : { matchedPersonaId: o.matchedPersonaId, matchedAt: new Date(o.createdAt.getTime() - H) }),
    },
    select: { id: true },
  })
  return q.id
}
/**
 * 🔴 기준 시각 `at` 에서 게시 `postedAgoH` 시간 전의 증거 (2026-12-12 A · 자격은 게시 뒤 N).
 *    수집은 늘 최근(at − min(1h, 게시 나이 − 0.05h) · 게시 뒤) — 옛 「수집 뒤 6시간」 이었다면 eligible 이었을 행이 만료로 닫히는지 본다.
 *    🔴 수집이 0.3h 보다 가까우면 초안(수집 + 0.3h)이 판정 시각보다 미래가 되어 EVIDENCE_INVALID 로 닫힌다 — 그 모양은 실제에 없다.
 */
const ev = (at: Date, postedAgoH: number): Record<string, unknown> => {
  const posted = new Date(at.getTime() - postedAgoH * H)
  const captured = new Date(at.getTime() - Math.min(1, postedAgoH - 0.05) * H)
  return { holds: [], blocks: [], ...fakeEvidenceGate(at, { id: `${TAG}-ev-${seq + 1}`, capturedAt: captured, postedAt: posted }) }
}
const machineGate = (at: Date, postedAgoH: number): Record<string, unknown> => ({
  ...ev(at, postedAgoH), [QUALITY_CONTRACT_KEY]: currentQualityContract(),
  autoDraft: {
    provenance: MACHINE_PROFILE.envelopeProvenance, sourceDecision: MACHINE_PROFILE.sourceDecision,
    draftRuleVersion: MACHINE_PROFILE.envelopeRuleVersion,
    voice: { personaCode: `X${TAG}`, bundleDigest: `bd-${TAG}`, comments: 3 },
  },
})
type QRow = {
  id: string; status: string; declineReason: string | null; updatedAt: Date; gateResults: unknown
  decidedBy: string | null; matchedPersonaId: string | null; matchedAt: Date | null; editedTitle: string | null; createdPostId: string | null
}
const q = (id: string): Promise<QRow> => prisma.originalPostApprovalQueue.findUniqueOrThrow({
  where: { id },
  select: { id: true, status: true, declineReason: true, updatedAt: true, gateResults: true, decidedBy: true, matchedPersonaId: true, matchedAt: true, editedTitle: true, createdPostId: true },
})
const stampOf = (r: QRow): Record<string, unknown> | undefined =>
  (r.gateResults as Record<string, unknown> | null)?.[RELEASE_STAMP_KEY] as Record<string, unknown> | undefined
const untouched = (a: QRow, b: QRow): boolean =>
  a.status === b.status && a.updatedAt.getTime() === b.updatedAt.getTime() && a.declineReason === b.declineReason
const posts = (): Promise<number> => prisma.post.count()
/** 🔴 `expireHeldRows` 입력 — 러너가 넘기는 것과 같은 모양(정본 판정 결과 · 읽은 그때의 행) */
const verdictAt = (gate: unknown, at: Date, extra: Partial<Parameters<typeof judgeSlotRelease>[0]> = {}): SlotReleaseVerdict => judgeSlotRelease({
  gateResults: gate, slotAt: at, now: at, hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: 'x', ...extra,
})
const heldInput = async (id: string, v: SlotReleaseVerdict, snap?: QRow) => {
  const s = snap ?? await q(id)
  return {
    held: [{ queueId: id, expires: v.expires }],
    verdicts: new Map([[id, v]]),
    rows: [{ id: s.id, decidedBy: s.decidedBy, updatedAt: s.updatedAt, gateResults: s.gateResults }],
  }
}

async function main(): Promise<void> {
  console.log('\n══ 계획 held 만료 전이 (격리 DB 전용 · 운영 DB 0 · 발행 0) ══')
  console.log(`   격리 확인됨 · 회차 시각 ${RUN_AT.toISOString()} (벽시계 +2일) · 표식 ${TAG}\n`)
  const postsAtStart = await posts()

  console.log('① 러너 프로세스 — 만료 사유 행이 그 틱에 EXPIRED · 사유 · 도장 (dry-run 은 쓰기 0)')
  const T1 = RUN_AT
  const created = new Date(T1.getTime() - 5 * 60_000)
  const A = await row({ gate: ev(T1, 7), createdAt: created })                          // 게시 7h 전(수집 1h 전) → SOURCE_TOO_OLD_AT_SLOT
  const B = await row({ gate: { holds: [], blocks: [] }, createdAt: created })          // 증거 없음 → EVIDENCE_MISSING
  const C = await row({ gate: ev(T1, 1), createdAt: created })                          // 게시 1h 전 → eligible
  const L = await row({ kind: 'legacy', gate: ev(T1, 30), createdAt: created })         // 선택기 PROFILE 거절 — 이 경로로 안 닿는다
  const M = await row({ kind: 'machine', gate: machineGate(T1, 8), createdAt: created }) // 기계 형식(founder 확인) · 게시 8h 전
  const before0 = await Promise.all([A, B, C, L, M].map(q))

  const dry = runRunner(T1, ['--trigger=manual'])
  const afterDry = await Promise.all([A, B, C, L, M].map(q))
  check('dry-run — 만료 예정 줄은 찍되 쓰기 0(다섯 행 updatedAt · 상태 그대로)',
    dry.code === 0 && dry.out.includes('⌛→ dry-run — 만료 전이 0') && afterDry.every((r, i) => untouched(r, before0[i]!)),
    `${dry.code} ${dry.out.slice(-800)}`)

  /** 🔴 함정 1 — 공급 회차 사진 사이에 발행 러너가 만료를 옮긴다(실제 프로세스) */
  const supBefore = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
  const run1 = runRunner(T1, APPLY_MANUAL)
  const supAfter = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
  const [a1, b1, c1, l1, m1] = await Promise.all([A, B, C, L, M].map(q))
  check('🔴 🔴 **--apply 한 틱 — 게시 7h(수집 1h) 행 EXPIRED · RELEASE_EXPIRED:SOURCE_TOO_OLD_AT_SLOT · 도장(ineligible · 회차 시각)**',
    run1.code === 0 && a1.status === 'EXPIRED' && a1.declineReason === `${RELEASE_EXPIRED_PREFIX}SOURCE_TOO_OLD_AT_SLOT`
    && stampOf(a1)?.verdict === 'ineligible' && JSON.stringify(stampOf(a1)?.reasons) === '["SOURCE_TOO_OLD_AT_SLOT"]'
    && stampOf(a1)?.slotAt === T1.toISOString() && a1.createdPostId === null,
    `${run1.code} ${JSON.stringify({ s: a1.status, r: a1.declineReason, st: stampOf(a1) })}\n${run1.out.slice(-1200)}`)
  check('🔴 🔴 **증거 없는 사람 승인 행 EXPIRED · RELEASE_EXPIRED:EVIDENCE_MISSING · 도장(unknown)**',
    b1.status === 'EXPIRED' && b1.declineReason === `${RELEASE_EXPIRED_PREFIX}EVIDENCE_MISSING` && stampOf(b1)?.verdict === 'unknown',
    JSON.stringify({ s: b1.status, r: b1.declineReason }))
  check('🔴 기계 형식(founder 확인) 행도 같은 길 — EXPIRED · SOURCE_TOO_OLD_AT_SLOT · 결정자 그대로',
    m1.status === 'EXPIRED' && m1.declineReason === `${RELEASE_EXPIRED_PREFIX}SOURCE_TOO_OLD_AT_SLOT` && m1.decidedBy === MACHINE_REVIEWED_BY,
    JSON.stringify({ s: m1.status, r: m1.declineReason, by: m1.decidedBy }))
  check('러너 줄 — 이 틱 만료 전이 3건 · 기존 ⌛ 만료 예정 줄 유지', transitionsOf(run1.out) === 3 && run1.out.includes('만료 예정(사람이 살리는 칸이 아니다)'),
    run1.out.split('\n').filter((l) => l.includes('⌛')).join(' | '))
  console.log('\n② 안 건드림 — eligible · 선택기 밖 · 만료가 아닌 사유')
  check('🔴 🔴 **eligible 행(게시 1h) — APPROVED · updatedAt 그대로**', untouched(c1, before0[2]!) && c1.status === 'APPROVED')
  check('🔴 선택기 PROFILE 거절 행(legacy · 게시 30h) — 이 경로로 안 닿는다(그대로)', untouched(l1, before0[3]!) && l1.status === 'APPROVED')
  check('🔴 발행 0 — Post 수 그대로(수동 트리거 · 쓰기는 큐 상태뿐)', (await posts()) === postsAtStart)
  {
    // 🔴 Persona 배정 사유 · hard gate — 정본 판정에서 만료 사유가 아니다(`expires=false`). held 로 넘겨도 쓰지 않는다
    const P = await row({ gate: ev(T1, 1), createdAt: created })
    const p0 = await q(P)
    const vPersona = verdictAt(p0.gateResults, T1, { assignment: { ok: false, route: 'defer', codes: ['WEEKLY_CAP'] } })
    const vHard = verdictAt(p0.gateResults, T1, { hardGates: { ok: false, codes: ['SAFETY'] } })
    const tP = await expireHeldRows(prisma, await heldInput(P, vPersona, p0))
    const tH = await expireHeldRows(prisma, await heldInput(P, vHard, p0))
    // 🔴 계약이 어긋난 입력(held 는 만료라 적었는데 판정은 아니다)도 쓰지 않는다 — 둘 다 만료여야 한다
    const tMix = await expireHeldRows(prisma, { ...(await heldInput(P, vPersona, p0)), held: [{ queueId: P, expires: true }] })
    const p1 = await q(P)
    check('🔴 🔴 **Persona 사유(NO_PERSONA_AT_SLOT · expires=false) · HARD_GATE held 는 안 건드림 — 쓰기 0**',
      vPersona.reasons[0] === 'NO_PERSONA_AT_SLOT' && !vPersona.expires && vHard.reasons[0] === 'HARD_GATE' && !vHard.expires
      && [tP, tH, tMix].every((t) => t.expired.length + t.raced.length + t.unbound.length + t.errors.length === 0) && untouched(p1, p0),
      JSON.stringify({ vPersona: vPersona.reasons, vHard: vHard.reasons, tP, tH, tMix }))
    await prisma.originalPostApprovalQueue.update({ where: { id: P }, data: { status: 'DECLINED', declineReason: 'TEST_CLEANUP' } })
  }

  console.log('\n④ 함정 1 — 공급 회차 사진 사이의 만료 전이 · 진짜 재고 감소')
  {
    const vin = runVerifyInputOf(supBefore, supAfter)
    const v = verifyRun(vin)
    check('🔴 🔴 **공급 회차 중 러너가 형식 행 3건(사람 2 · 기계 1)을 만료로 옮겨도 정합 통과 — 재고 감소가 아니다**',
      v.ok && vin.expiredDuring.profiled === 3 && vin.expiredDuring.machine === 1 && supAfter.profiled === supBefore.profiled - 3,
      JSON.stringify({ problems: v.problems, ex: vin.expiredDuring, before: supBefore.profiled, after: supAfter.profiled }))
    check('🔴 (반례) 만료 수를 빼지 않은 앞판 판정이면 같은 회차가 "재고가 줄었다" 로 실패 — 함정이 실제다',
      !verifyRun({ ...vin, expiredDuring: { profiled: 0, machine: 0 } }).ok)
    check('정합용 id 칸 크기 = 형식 행 수(readStock 과 같은 두 조건)',
      supBefore.openProfiled.size === supBefore.profiled && supAfter.openProfiled.size === supAfter.profiled)
    // 🔴 진짜 감소 — 만료 사유 없이 열린 형식 행이 빠진다(철회)
    const W = await row({ gate: ev(T1, 1), createdAt: created })
    const s0 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    await prisma.originalPostApprovalQueue.update({ where: { id: W }, data: { status: 'DECLINED', declineReason: 'WITHDRAWN_FIXTURE' } })
    const s1 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    const vLoss = verifyRun(runVerifyInputOf(s0, s1))
    check('🔴 🔴 **진짜 재고 감소(철회 1 · 만료 사유 없음)는 여전히 실패 — "재고가 줄었다"**',
      !vLoss.ok && vLoss.problems.some((p) => p.includes('재고가 줄었다')) && runVerifyInputOf(s0, s1).expiredDuring.profiled === 0,
      JSON.stringify(vLoss.problems))
    // 🔴 섞임 — 만료 1 + 철회 1 → 만료는 자기 몫만 뺀다
    const X = await row({ gate: ev(T1, 7), createdAt: created })
    const Y = await row({ gate: ev(T1, 1), createdAt: created })
    const s2 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    const tX = await expireHeldRows(prisma, await heldInput(X, verdictAt((await q(X)).gateResults, T1)))
    await prisma.originalPostApprovalQueue.update({ where: { id: Y }, data: { status: 'DECLINED', declineReason: 'WITHDRAWN_FIXTURE' } })
    const s3 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    const vMix = verifyRun(runVerifyInputOf(s2, s3))
    check('🔴 만료 1 + 철회 1 이 섞이면 실패 — 만료 1건만 뺀다', tX.expired.length === 1 && !vMix.ok && runVerifyInputOf(s2, s3).expiredDuring.profiled === 1,
      JSON.stringify(vMix.problems))
    // 🔴 만료 사유 접두 없는 EXPIRED — 만료 전이가 아니다(이 경로가 쓰는 값이 아니다) → 진짜 감소로 센다
    const N = await row({ gate: ev(T1, 1), createdAt: created })
    const s4 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    await prisma.originalPostApprovalQueue.update({ where: { id: N }, data: { status: 'EXPIRED', declineReason: 'FIXTURE_OTHER' } })
    const s5 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    check('🔴 만료 사유 접두(RELEASE_EXPIRED:)가 없는 EXPIRED 는 만료 전이로 세지 않는다 — 실패',
      !verifyRun(runVerifyInputOf(s4, s5)).ok && runVerifyInputOf(s4, s5).expiredDuring.profiled === 0)
    // 🔴 선택기 밖 legacy 열린 행의 만료(트랜잭션 · 일회 정리 모양)는 형식 행이 아니다 — 같은 회차의 진짜 감소를 가리지 않는다
    const LG = await row({ kind: 'legacy', gate: ev(T1, 30), createdAt: created })
    const Z = await row({ gate: ev(T1, 1), createdAt: created })
    const s6 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    const tLg = await expireHeldRows(prisma, await heldInput(LG, verdictAt((await q(LG)).gateResults, T1)))
    await prisma.originalPostApprovalQueue.update({ where: { id: Z }, data: { status: 'DECLINED', declineReason: 'WITHDRAWN_FIXTURE' } })
    const s7 = await snapshot(prisma, { env: STAGE_ENV, now: T1 })
    check('🔴 legacy 행 만료 1 + 형식 행 철회 1 — 만료는 형식 행이 아니라 빼지 않는다 → 실패',
      tLg.expired.length === 1 && !verifyRun(runVerifyInputOf(s6, s7)).ok && runVerifyInputOf(s6, s7).expiredDuring.profiled === 0,
      JSON.stringify(runVerifyInputOf(s6, s7).expiredDuring))
  }

  console.log('\n③ CAS — 한 번만 옮긴다 · 그 사이 바뀐 행은 덮지 않는다')
  {
    // ⓐ 같은 스냅샷 두 번(순차) — 다른 회차가 먼저 옮긴 모양
    const S = await row({ gate: ev(T1, 7), createdAt: created })
    const s0 = await q(S)
    const v = verdictAt(s0.gateResults, T1)
    const first = await expireHeldRows(prisma, await heldInput(S, v, s0))
    const s1 = await q(S)
    const second = await expireHeldRows(prisma, await heldInput(S, v, s0))
    const s2 = await q(S)
    check('🔴 🔴 **같은 스냅샷으로 두 번 — 첫 번째만 옮기고 두 번째는 경쟁 skip · 두 번째가 다시 쓰지 않는다(updatedAt 불변)**',
      first.expired.length === 1 && second.expired.length === 0 && second.raced.length === 1
      && s1.status === 'EXPIRED' && s2.updatedAt.getTime() === s1.updatedAt.getTime() && s2.declineReason === s1.declineReason,
      JSON.stringify({ first, second }))
    // ⓑ 동시 두 호출 — 정확히 하나
    const D = await row({ gate: ev(T1, 7), createdAt: created })
    const d0 = await q(D)
    const vd = verdictAt(d0.gateResults, T1)
    const both = await Promise.all([expireHeldRows(prisma, await heldInput(D, vd, d0)), expireHeldRows(prisma, await heldInput(D, vd, d0))])
    check('🔴 🔴 **같은 행을 두 호출이 동시에 — 옮긴 쪽 정확히 1 · 다른 쪽 경쟁 skip**',
      both.reduce((n, t) => n + t.expired.length, 0) === 1 && both.reduce((n, t) => n + t.raced.length, 0) === 1 && (await q(D)).status === 'EXPIRED',
      JSON.stringify(both))
    // ⓒ 그 사이 편집 — APPROVED 그대로지만 updatedAt 이 바뀌었다
    const E = await row({ gate: ev(T1, 7), createdAt: created })
    const e0 = await q(E)
    await prisma.originalPostApprovalQueue.update({ where: { id: E }, data: { status: 'EDITED', editedTitle: '사람이 고친 제목' } })
    const te = await expireHeldRows(prisma, await heldInput(E, verdictAt(e0.gateResults, T1), e0))
    const e1 = await q(E)
    check('🔴 🔴 **읽은 뒤 사람이 고친 행 — 덮지 않는다(EDITED · 고친 제목 그대로 · 경쟁 skip)**',
      te.raced.length === 1 && te.expired.length === 0 && e1.status === 'EDITED' && e1.editedTitle === '사람이 고친 제목' && e1.declineReason === null,
      JSON.stringify({ te, s: e1.status }))
    // ⓓ 그 사이 철회 · 발행
    const R = await row({ gate: ev(T1, 7), createdAt: created })
    const r0 = await q(R)
    await prisma.originalPostApprovalQueue.update({ where: { id: R }, data: { status: 'DECLINED', declineReason: 'WITHDRAWN_FIXTURE' } })
    const tr = await expireHeldRows(prisma, await heldInput(R, verdictAt(r0.gateResults, T1), r0))
    const r1 = await q(R)
    check('🔴 읽은 뒤 철회된 행 — DECLINED · 철회 사유 그대로', tr.raced.length === 1 && r1.status === 'DECLINED' && r1.declineReason === 'WITHDRAWN_FIXTURE')
    // ⓔ 결속 값(updatedAt) 없음 — 쓰지 않는다
    const U = await row({ gate: ev(T1, 7), createdAt: created })
    const u0 = await q(U)
    const tu = await expireHeldRows(prisma, {
      held: [{ queueId: U, expires: true }], verdicts: new Map([[U, verdictAt(u0.gateResults, T1)]]),
      rows: [{ id: U, decidedBy: u0.decidedBy, gateResults: u0.gateResults }],
    })
    check('🔴 읽은 그때의 updatedAt 이 없으면 결속 불가 — 쓰지 않는다', tu.unbound.length === 1 && untouched(await q(U), u0))
    // 🔴 gateResults 가 없는 스냅샷 — 도장을 얹으며 기존 칸(원천 증거 · 의도)을 지우는 길이다 → 쓰지 않는다
    const tg = await expireHeldRows(prisma, {
      held: [{ queueId: U, expires: true }], verdicts: new Map([[U, verdictAt(u0.gateResults, T1)]]),
      rows: [{ id: U, decidedBy: u0.decidedBy, updatedAt: u0.updatedAt }],
    })
    check('🔴 읽은 그때의 gateResults 가 없으면 결속 불가 — 쓰지 않는다(기존 칸을 지우지 않는다)', tg.unbound.length === 1 && untouched(await q(U), u0))
    // ⓕ 배정을 쥔 행 — 배정을 풀어 준다(발행 트랜잭션과 같은 값)
    const user = await prisma.user.create({ data: { nickname: `rx배정${TAG}` }, select: { id: true } })
    const persona = await prisma.persona.create({ data: { code: `RX${TAG}`.slice(0, 20), userId: user.id, status: 'paused' }, select: { id: true } })
    const G = await row({ gate: ev(T1, 7), createdAt: created, matchedPersonaId: persona.id })
    const g0 = await q(G)
    await expireHeldRows(prisma, await heldInput(G, verdictAt(g0.gateResults, T1), g0))
    const g1 = await q(G)
    check('🔴 배정을 쥔 행이 만료되면 배정을 푼다(matchedPersonaId · matchedAt null) — Persona 주간 자리를 먹지 않는다',
      g0.matchedPersonaId === persona.id && g1.status === 'EXPIRED' && g1.matchedPersonaId === null && g1.matchedAt === null)
  }

  console.log('\n③-b 러너 두 프로세스 동시 · 운영 트리거(local) · 다음 틱에 만료된 행')
  {
    // 🔴 ① 의 eligible 행 C(T1 에 게시 1h)는 이 틱에도 N 안이다(게시 2h) — 만료는 아래 T4 가 본다
    const T3 = new Date(RUN_AT.getTime() + 1 * H)
    const c3 = new Date(T3.getTime() - 5 * 60_000)
    const X1 = await row({ gate: ev(T3, 7), createdAt: c3 })
    const X2 = await row({ gate: ev(T3, 6.5), createdAt: c3 })
    /** 🔴 이 검사 행 중 EXPIRED 수 — 러너가 말한 전이 합이 실제 전이 수와 같아야 한다(두 번 옮기면 합이 커진다) */
    const expiredMine = (): Promise<number> => prisma.originalPostApprovalQueue.count({ where: { dedupKey: { startsWith: `${TAG}-` }, status: 'EXPIRED' } })
    const e0 = await expiredMine()
    const [r1, r2] = await Promise.all([runRunnerAsync(T3, APPLY_MANUAL), runRunnerAsync(T3, APPLY_MANUAL)])
    const [x1, x2] = await Promise.all([X1, X2].map(q))
    const actual = (await expiredMine()) - e0
    const moved = (transitionsOf(r1.out) ?? 0) + (transitionsOf(r2.out) ?? 0)
    check('🔴 🔴 **러너 두 프로세스가 같은 틱에 동시 — 새 행 둘 다 EXPIRED · 두 러너가 말한 전이 합 = 실제 전이 수(같은 행을 두 번 옮기지 않는다)**',
      r1.code === 0 && r2.code === 0 && x1.status === 'EXPIRED' && x2.status === 'EXPIRED' && actual >= 2 && moved === actual,
      `${r1.code}/${r2.code} 실제 ${actual} · 옮김 ${transitionsOf(r1.out)}+${transitionsOf(r2.out)} · 경쟁 ${racedOf(r1.out)}+${racedOf(r2.out)}`)
    console.log(`     (관측: 실제 전이 ${actual} · 옮김 ${transitionsOf(r1.out)}+${transitionsOf(r2.out)} · 경쟁 skip ${racedOf(r1.out)}+${racedOf(r2.out)})`)
    // 🔴 운영 트리거(local) — 같은 ③-e 를 지난다. ① 의 eligible 행 C 는 게시 뒤 4h(T1 + 3h)에 만료 사유가 된다
    const T4 = new Date(RUN_AT.getTime() + 3 * H)
    const c4before = await q(C)
    const run4 = runRunner(T4, APPLY_LOCAL)
    const c4 = await q(C)
    check('🔴 🔴 **운영 트리거(--trigger=local) — 앞 틱에 eligible 이던 행이 게시 뒤 N 을 넘긴 틱에 EXPIRED**',
      run4.code === 0 && c4before.status === 'APPROVED' && c4.status === 'EXPIRED'
      && c4.declineReason === `${RELEASE_EXPIRED_PREFIX}SOURCE_TOO_OLD_AT_SLOT` && stampOf(c4)?.slotAt === T4.toISOString(),
      `${run4.code} ${JSON.stringify({ s: c4.status, r: c4.declineReason })}\n${run4.out.slice(-1200)}`)
    const run5 = runRunner(T4, APPLY_LOCAL)
    check('🔴 다음 틱 — 이미 옮긴 행은 다시 읽히지 않는다(⌛ 되풀이 0 · 전이 0)',
      run5.code === 0 && !run5.out.includes(C) && transitionsOf(run5.out) === null,
      run5.out.split('\n').filter((l) => l.includes('⌛')).join(' | '))
    check('🔴 발행 0 — 검사 전 구간 Post 수 그대로', (await posts()) === postsAtStart)
  }

  {
    const src = readFileSync('scripts/original-post-auto-publish.mts', 'utf-8')
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
    check('🔴 러너가 계획의 held · verdicts · 같은 회차 행으로 정본 expireHeldRows 를 부른다(--apply 일 때만)',
      /if \(APPLY\) \{\s*const ex = await expireHeldRows\(prisma, \{ held: prepared\.held, verdicts: prepared\.verdicts, rows: view\.targets \}\)/.test(code))
  }

  await prisma.$disconnect()
  console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
  console.log('🔴 격리 DB 에서만 돌았다 — 운영 DB write 0 · 모델 호출 0 · launchctl 0 · 발행 0\n')
  if (fail > 0) process.exit(1)
}

await main()
