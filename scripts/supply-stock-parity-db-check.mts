#!/usr/bin/env tsx
/**
 * 🔴 **공급 capacity 준비 · 발행 release 제한 · 재고 분류 일치 — 실행 검사 (격리 Postgres 전용)** (2026-09-26)
 *
 *   반례 ①  release=d1 · capacity=d5 · 자동 품질 격리 기계 초안 8건
 *           → 앞판은 공급 화자 여력을 **release d1** 지평(7일 7자리)으로 셌다. 8건이 그 자리를 차지해
 *             여력 있는 화자가 1명만 남았다(실측 2026-09-26). 공급은 capacity 로, 발행은 release 로 잰다.
 *   반례 ②  같은 DB 에서 공급 `readStock` = 9 · 발행 러너 = 0
 *           → 공급과 발행이 **같은 분류**를 쓴다. 격리 행은 발행 가능 재고도 WIP 도 아니다.
 *
 *   발행 쪽 계산은 러너가 부르는 순서 그대로 부른다(`original-post-auto-publish.mts`):
 *     authoritativeGate → loadPublishableStock → resolvePublishScale → planPublishBatch
 *   (러너가 이 셋을 실제로 부르는지는 `original-post:auto-publish-check` 가 잠근다.)
 *   공급 쪽은 **공급 러너의 export 함수** `snapshot` · `buildSpeakerLoad` 를 직접 부른다 — 사본이 아니다.
 *
 * 🔴 **운영 DB 에 절대 붙이지 않는다.** sentinel · localhost · 고정 DB 이름을 모두 요구하고,
 *    주소를 한 글자도 찍지 않는다. 격리 DB 세우는 법은 `auto-ready-db-check.mts` 머리말과 같다.
 */
import { PrismaClient } from '@prisma/client'

import {
  AUTOFILL_PROMPT_VERSION, AUTOFILL_MODEL, AUTOFILL_SITE_PREFIX,
  MACHINE_PROMPT_VERSION, MACHINE_MODEL, MACHINE_SITE_PREFIX, MACHINE_PROFILE,
  readStock,
} from '../src/lib/micro-seed-supply-autofill'
import { PROFILES, RUNTIME_PROFILES, releaseCapsOf, CAPACITY_ENV, RELEASE_ENV, type ReleaseStage } from '../src/lib/scale-profile'
import { resolveScale } from '../src/lib/scale-runtime'
import { authoritativeGate } from '../src/lib/auto-ready-repo'
import {
  loadPublishableStock, resolvePublishScale, planPublishBatch, classifyStock, loadStockClassification, upcomingSlots,
  STOCK_BUCKETS, HISTORY_LOOKBACK_DAYS,
} from './lib/publishable-stock.mjs'
import { queueReadFromOf } from '../src/lib/source-slot-release'
import { snapshot, buildSpeakerLoad } from './supply-process.mjs'
import { planSpeakerAvailability, remainingCapacity } from '../src/lib/content-core/speaker-availability'
import { MACHINE_REVIEWED_BY } from '../src/lib/original-post-auto-publish'
import { readPostRequirements } from '../src/lib/original-post-persona-match'
import { currentQualityContract, QUALITY_CONTRACT_KEY } from '../src/lib/quality-contract'
import { fakeEvidenceGate } from './lib/fake-source-evidence.mjs'
import { markedStageEnv } from './lib/stage-decision-fixture'
import { kstDateString } from '../src/lib/release-canary'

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
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else {
    fail += 1; console.log(`  ❌ ${label}${detail === '' ? '' : ` — ${detail}`}`)
  }
}
const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|')

const NOW = new Date()
const DAY = 864e5
/** 🔴 단계 env 는 **값으로** 넘긴다 — 프로세스 env 를 바꾸지 않는다 */
const envOf = (release: ReleaseStage, capacity: ReleaseStage): Record<string, string> =>
  markedStageEnv({ [RELEASE_ENV]: release, [CAPACITY_ENV]: capacity })

/**
 * 🔴 기계 profile 이 **통째로** 맞는 gate 기록 — 적재기가 남기는 모양 그대로.
 *    🔴 적재기는 **지금 품질 계약** 표식을 함께 적는다(`buildQueuePayload`).
 *       옛 계약 행은 WIP 가 아니다 — `supply:wip-contract-db-check` 가 본다(2026-09-28).
 */
let gateSeq = 0
const machineGate = (voiceCode: string) => ({
  holds: [], blocks: [], [QUALITY_CONTRACT_KEY]: currentQualityContract(),
  // 🔴 (2026-09-30) 원문 증거 — 없으면 정본 슬롯 판정이 releaseUnknown 으로 뺀다(적재기는 이제 늘 싣는다)
  ...fakeEvidenceGate(NOW, { id: `pp-${voiceCode}-${(gateSeq += 1)}` }),
  autoDraft: {
    provenance: MACHINE_PROFILE.envelopeProvenance, sourceDecision: MACHINE_PROFILE.sourceDecision,
    draftRuleVersion: MACHINE_PROFILE.envelopeRuleVersion,
    voice: { personaCode: voiceCode, bundleDigest: `bd-${voiceCode}`, comments: 3 },
  },
})

/**
 * 🔴 **발행 러너가 부르는 순서 그대로** — 사본 판정이 아니라 같은 함수를 같은 순서로 부른다.
 *    러너는 이 결과의 `plan.assignmentReady`(깨진 복구가 없을 때)만 낼 수 있다.
 */
async function publisherView(prisma: PrismaClient, env: Record<string, string>) {
  const autoOpen = await authoritativeGate(prisma, env)
  const loaded = await loadPublishableStock(prisma, NOW, { autoReadyOpen: autoOpen.open })
  const resolved = resolvePublishScale({ env, loaded, now: NOW })
  const plan = planPublishBatch({ loaded, caps: resolved.caps, at: NOW })
  const runnable = plan.brokenRecovery.length > 0 ? [] : plan.assignmentReady
  return { loaded, resolved, plan, runnable, classification: classifyStock({ loaded, plan }) }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient()
  console.log('\n══ 공급 capacity · 발행 release · 재고 분류 일치 (격리 DB 전용 · 운영 DB 0) ══')
  console.log('   격리 확인됨 (SORAN_ISOLATED_DB · localhost · soran_test)\n')

  // 🔴 검사 파일의 청소다 — 격리 DB 에서만 돈다
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "AutoReadyAudit","PersonaActivityLog","OriginalPostApprovalQueue",'
    + '"MicroSeedRawContent","Post","Persona","User" CASCADE',
  )

  let seq = 0
  const raw = async (site: string, capturedAt: Date) => {
    seq += 1
    return prisma.microSeedRawContent.create({
      data: {
        origin: 'live', sourceSite: site, sourceUrl: `https://example.invalid/p${seq}`,
        sourceArticleId: `${7000 + seq}-pp`, sourceCapturedAt: capturedAt, rawTitle: `원문 ${seq}`, rawBody: `원문 본문 ${seq}`,
      },
      select: { id: true },
    })
  }
  /**
   * ── 시드 — 운영 모양 그대로: active Persona 24 · 전원 **이틀 전에 한 편씩 발행**했다 ──
   *    🔴 배정기(`personaForMatchOf`)와 공급 여력은 큐의 `matchedAt` 을 이력으로 본다 —
   *       실제로 발행된 행(Post · PUBLISHED · matchedAt)을 만든다. ActivityLog 도 같이 남긴다.
   */
  const personas: { id: string; code: string }[] = []
  const TWO_DAYS_AGO = new Date(NOW.getTime() - 2 * DAY)
  for (let i = 1; i <= 24; i += 1) {
    const u = await prisma.user.create({ data: { nickname: `패리티${i}` }, select: { id: true } })
    const code = `P${String(i).padStart(2, '0')}`
    const p = await prisma.persona.create({ data: { code, userId: u.id, status: 'active' }, select: { id: true, code: true } })
    personas.push(p)
    const post = await prisma.post.create({
      data: { boardType: 'FREE', title: `지난 글 ${code}`, content: `지난 본문 ${code}`, authorId: u.id },
      select: { id: true },
    })
    const r = await raw(`${AUTOFILL_SITE_PREFIX}fixture`, new Date(NOW.getTime() - 3 * DAY))
    await prisma.originalPostApprovalQueue.create({
      data: {
        sourceRawContentId: r.id, status: 'PUBLISHED', draftTitle: `지난 글 ${code}`, draftBody: `지난 본문 ${code}`,
        gateVerdict: 'PASS', gateResults: {} as never, promptVersion: AUTOFILL_PROMPT_VERSION, model: AUTOFILL_MODEL,
        decidedBy: 'founder', dedupKey: `pp-pub-${code}`, createdPostId: post.id,
        matchedPersonaId: p.id, matchedAt: TWO_DAYS_AGO,
      },
    })
    await prisma.personaActivityLog.create({
      data: { personaId: p.id, kind: 'post', targetId: post.id, gateStatus: 'PASS', decidedBy: 'operator', createdAt: TWO_DAYS_AGO },
    })
  }
  /** 🔴 자동 READY 경고로 격리되는 기계 초안 — 운영의 검토 대기 8건과 같은 모양 */
  const REVIEW_SPEAKERS = ['P01', 'P02', 'P04', 'P07', 'P12', 'P13', 'P14', 'P15'] as const
  const reviewIds: string[] = []
  for (const code of REVIEW_SPEAKERS) {
    const r = await raw(`${MACHINE_SITE_PREFIX}navercafe:t`, new Date(NOW.getTime() - 3 * DAY))
    reviewIds.push((await prisma.originalPostApprovalQueue.create({
      data: {
        sourceRawContentId: r.id, status: 'APPROVED', draftTitle: `아침 산책 이야기 ${seq}`,
        draftBody: `아침에 동네를 한 바퀴 걸었어요 ${seq}. 다들 요즘 어떻게 지내세요?`,
        gateVerdict: 'PASS', gateResults: machineGate(code) as never,
        promptVersion: MACHINE_PROMPT_VERSION, model: MACHINE_MODEL,
        decidedBy: 'machine:auto-draft-v5', dedupKey: `pp-${seq}`,
      },
      select: { id: true },
    })).id)
  }
  /**
   * 🔴 사람이 고른 글 — 원문 게시 시각은 `postedAt`(증거 기록). 40일 전 원문은 예정 슬롯에서 고르는 창 N 을 넘겼다
   *    (2026-09-30 · 옛 TTL 28일 → 2026-12-12 A 정본 `ELIGIBILITY_WINDOW_MS`).
   */
  const humanRow = async (postedAt: Date, title: string, body: string, capturedAt?: Date) => {
    const r = await raw(`${AUTOFILL_SITE_PREFIX}fixture`, postedAt)
    return (await prisma.originalPostApprovalQueue.create({
      data: {
        sourceRawContentId: r.id, status: 'APPROVED', draftTitle: title, draftBody: body,
        gateVerdict: 'PASS',
        gateResults: fakeEvidenceGate(NOW, { postedAt, id: `pp-h-${seq}`, ...(capturedAt === undefined ? {} : { capturedAt }) }) as never,
        promptVersion: AUTOFILL_PROMPT_VERSION, model: AUTOFILL_MODEL,
        decidedBy: 'founder', dedupKey: `pp-${seq}`,
      },
      select: { id: true },
    })).id
  }
  const ttlId = await humanRow(new Date(NOW.getTime() - 40 * DAY), '베란다 화분 이야기', '베란다에 화분을 들였더니 아침이 달라졌어요. 다들 키우는 식물 있으세요?')
  /** legacy — profile 불일치(영영 나가지 않는다) · gate 탈락 */
  const legacyRaw = await raw('legacy:site', new Date(NOW.getTime() - 3 * DAY))
  const legacyId = (await prisma.originalPostApprovalQueue.create({
    data: {
      sourceRawContentId: legacyRaw.id, status: 'APPROVED', draftTitle: '옛 판 글', draftBody: '옛 판 본문입니다.',
      gateVerdict: 'PASS', gateResults: {} as never, promptVersion: '13~14판', model: 'old', decidedBy: 'founder', dedupKey: 'pp-legacy',
    },
    select: { id: true },
  })).id
  const gateRaw = await raw(`${AUTOFILL_SITE_PREFIX}fixture`, new Date(NOW.getTime() - 3 * DAY))
  const gateId = (await prisma.originalPostApprovalQueue.create({
    data: {
      sourceRawContentId: gateRaw.id, status: 'APPROVED', draftTitle: '게이트 탈락 글', draftBody: '게이트를 넘지 못한 본문입니다.',
      // 🔴 운영의 gate 탈락 3건처럼 형식도 옛 판이다 — readStock 은 세지 않고, 분류는 GATE 로 먼저 가른다
      gateVerdict: 'FAIL', gateResults: {} as never, promptVersion: '13~14판', model: 'old',
      decidedBy: 'founder', dedupKey: 'pp-gate',
    },
    select: { id: true },
  })).id

  const E15 = envOf('d1', 'd5')

  console.log('① 🔴 반례 ② — 같은 DB · 공급 readStock 9 · 발행 러너 0')
  {
    const rows = await prisma.originalPostApprovalQueue.findMany({
      select: { status: true, createdPostId: true, promptVersion: true, model: true, gateResults: true, rawContent: { select: { sourceSite: true } } },
    })
    const profiled = readStock(rows.map((r) => ({
      status: r.status, createdPostId: r.createdPostId, promptVersion: r.promptVersion, model: r.model,
      sourceSite: r.rawContent?.sourceSite ?? '', gateResults: r.gateResults,
    })))
    check('형식 행(readStock) = 9 — 운영 반례와 같은 모양 (사람 1 · 기계 8)',
      profiled.usable === 9 && profiled.human === 1 && profiled.machine === 8, JSON.stringify(profiled))
    const pub = await publisherView(prisma, E15)
    check('🔴 발행 러너가 낼 수 있는 것 = 0', pub.runnable.length === 0, pub.runnable.join(','))

    const sup = await snapshot(prisma, { env: E15, now: NOW })
    check('공급 snapshot 이 분류를 읽었다', sup.classification !== null, sup.classifyError ?? '')
    const c = sup.classification!
    check('🔴 🔴 **공급의 발행 가능 재고 = 발행 러너 = 0** (앞판: 공급 9)',
      c.counts.publishableNow === 0 && same(c.ids.publishableNow, pub.runnable),
      `공급 ${c.counts.publishableNow} · 러너 ${pub.runnable.length}`)
    check('🔴 공급 snapshot 의 형식 행은 9 로 남는다 — 표시용 (발행 가능이 아니다)', sup.profiled === 9)
    check('🔴 품질 경고 8건은 publishable 이 아니라 qualityQuarantine 이다',
      same(c.ids.qualityQuarantine, reviewIds) && !c.ids.publishableNow.some((id) => reviewIds.includes(id)))
    check('🔴 슬롯에서 72h 넘은 원문 1건은 releaseIneligible — 발행 재고로 합치지 않는다',
      same(c.ids.releaseIneligible, [ttlId]) && !c.ids.publishableNow.includes(ttlId))
    check('🔴 원천 가치 없는 행과 자동 품질 격리 행은 WIP 를 점유하지 않는다',
      !c.personaWipIds.includes(ttlId) && reviewIds.every((id) => !c.personaWipIds.includes(id)))
    check('profile 불일치 1건 · gate 탈락 1건',
      same(c.ids.profileMismatch, [legacyId]) && same(c.ids.gateBlocked, [gateId]))
    const total = STOCK_BUCKETS.reduce((n, b) => n + c.counts[b], 0)
    check('🔴 칸은 겹치지 않고 빠지지 않는다 — 합 = 대기열 전체', total === c.queueTotal && c.queueTotal === 11,
      `합 ${total} · 대기열 ${c.queueTotal}`)
    const allIds = STOCK_BUCKETS.flatMap((b) => c.ids[b])
    check('🔴 한 행이 두 칸에 들어가지 않는다', new Set(allIds).size === allIds.length)
    check('🔴 🔴 **공급 분류 = 발행 러너 경로로 만든 분류** (칸마다 같은 id)',
      STOCK_BUCKETS.every((b) => same(c.ids[b], pub.classification.ids[b])))
    const shared = await loadStockClassification(prisma, E15, NOW)
    check('공용 로더도 같은 답이다', STOCK_BUCKETS.every((b) => same(shared.classification.ids[b], pub.classification.ids[b])))
  }

  console.log('\n② 🔴 반례 ① — release d1 · capacity d5 · 자동 품질 격리 8건 → Persona 자리를 막지 않는다')
  {
    const scale = resolveScale(E15)
    check('정본이 release d1 · capacity d5 로 읽는다', scale.releaseStage === 'd1' && scale.capacityStage === 'd5')
    const load = await buildSpeakerLoad(prisma, 'parity-run', { env: E15, now: NOW, scale })
    const totalOpen = Object.values(load.byCode).reduce((n, r) => n + r.openDays, 0)
    // 🔴 (2026-10-11 Batch A2) 화자 지평 = JIT 수요 지평 — release 의 오늘 남은 슬롯 + 다음 첫 기회. 고정 7일 · capacity 눈금 없음
    const shared15 = await loadStockClassification(prisma, E15, NOW)
    const horizon = upcomingSlots({ now: NOW, publishedToday: shared15.loaded.publishedToday, release: scale.releaseProfile })
    check('🔴 🔴 **반례⑦ 화자 지평의 자리 ≤ JIT 수요 지평 칸 수** (옛 capacity d5 × 7 = 35) — d1 cap(주 1 · 최소 5일)으로 그 칸에 풀리는 화자만',
      totalOpen <= horizon.length && totalOpen <= PROFILES.d1.dailyTarget + 1 && horizon.length >= 1, `열린 자리 ${totalOpen} · 지평 ${horizon.length}`)
    check('지평 날 수 = 수요 지평의 KST 날짜 수 · 전부 release d1 로 적힌다',
      load.horizonDays === new Set(horizon.map((d) => kstDateString(d))).size && load.stageByDate.every((d) => d.stage === 'd1'),
      `${load.horizonDays} ${JSON.stringify(load.stageByDate)}`)
    check('파일 눈금 — 공급 지평도 발행도 release(d1)', load.releaseStage === 'd1' && load.planningStage === 'd1')
    check('🔴 자동 품질 격리 8건은 화자 WIP 를 점유하지 않는다',
      REVIEW_SPEAKERS.every((code) => load.byCode[code]?.readyCount === 0)
      && load.wip.qualityQuarantine === 8 && load.wip.autoReadyPending === 0,
      REVIEW_SPEAKERS.map((c) => `${c}:${load.byCode[c]?.readyCount}`).join(' '))
    const caps = Object.entries(load.byCode).map(([code, r]) => ({ code, ...r }))
    const eligible = caps.filter((c) => remainingCapacity(c) > 0)
    /**
     * 🔴 (2026-10-11 Batch A2) 옛 판(09-26)은 "SEED 6건이 전부 화자를 받는다" 를 지켰다 — 공급을 capacity d5 × 7일로
     *    준비해 발행 d1 이 못 내는 날의 자리까지 미리 썼다. 이제 화자 여력은 JIT 수요와 **같은 지평**이다 —
     *    지평 칸보다 많은 원천에 화자를 주지 않는다(남는 원천은 여력 대기 · 초안 실패가 아니다).
     *    다음 단계를 감당하는가는 controller preflight(증명일 전체 슬롯 · 실측 cohort)가 따로 본다.
     */
    check('🔴 🔴 **반례⑦ 여력 있는 화자 수 ≤ 지평 칸 수** — 수요 밖 자리로 화자를 앞당겨 쓰지 않는다',
      eligible.length <= horizon.length, `${eligible.length}명 · 지평 ${horizon.length}`)
    const plan = planSpeakerAvailability({ sourceKeys: ['s1', 's2', 's3', 's4', 's5', 's6'], capacities: caps })
    check('반례⑦ SEED 6건 중 화자를 받는 원천 ≤ 지평 칸 수 · 나머지는 여력 대기(과잉 생산 0)',
      plan.slots.filter((x) => x.codes.length > 0).length <= horizon.length,
      plan.slots.map((x) => `${x.sourceKey}:${x.codes.length}`).join(' '))

    /** 🔴 발행은 여전히 d1 이다 — 공급 눈금이 발행 상한으로 새지 않는다 */
    const pub = await publisherView(prisma, E15)
    check('🔴 🔴 **발행 상한은 release d1 그대로** (일 1 · 주 1 · 최소 5일)',
      pub.resolved.scale.releaseStage === 'd1' && pub.resolved.dailyCap === 1
      && pub.resolved.caps.postsPerWeek === releaseCapsOf(PROFILES.d1).postsPerWeek
      && pub.resolved.caps.minDaysBetween === PROFILES.d1.minDaysBetween,
      JSON.stringify({ stage: pub.resolved.scale.releaseStage, cap: pub.resolved.dailyCap, caps: pub.resolved.caps }))
  }

  console.log('\n③ 🔴 새 사람 글 — 발행 러너가 d1 로 못 내면 공급도 발행 가능으로 세지 않는다')
  {
    // 🔴 (2026-11-25 밤 4) 새 글 = 게시 3시간 전 · 수집 1.9시간 전 — 옛 값(게시 하루 전)은 수집 뒤 6시간이 지나 만료다
    const freshId = await humanRow(new Date(NOW.getTime() - 3 * 3_600_000), '가을 옷장 정리', '가을 옷을 꺼내다가 작년에 산 니트를 찾았어요. 다들 옷장 정리 하셨어요?')
    const pub = await publisherView(prisma, envOf('d1', 'd5'))
    const sup = (await snapshot(prisma, { env: envOf('d1', 'd5'), now: NOW })).classification!
    check('🔴 d1(최소 5일) — 이틀 전에 쓴 Persona 뿐이라 배정 유예(시간성) → 러너 0 · 공급 0',
      pub.runnable.length === 0 && sup.counts.publishableNow === 0 && sup.ids.assignmentDeferred.includes(freshId),
      `러너 ${pub.runnable.length} · 공급 ${sup.counts.publishableNow}`)
    /**
     * 🔴 **최근에 쓰지 않은 Persona 가 들어오면** 러너가 d1 로도 낸다 — 공급도 같은 한 건을 센다.
     *    (release 는 env 의 d1 그대로다 — 준비도 감속은 지웠다(2026-09-30). 그래서 사람을 늘린다.)
     */
    const u = await prisma.user.create({ data: { nickname: '패리티25' }, select: { id: true } })
    await prisma.persona.create({ data: { code: 'P25', userId: u.id, status: 'active' } })
    const pub5 = await publisherView(prisma, envOf('d1', 'd5'))
    const sup5 = (await snapshot(prisma, { env: envOf('d1', 'd5'), now: NOW })).classification!
    check('🔴 쉰 Persona 가 생기면 — 같은 글이 러너에서 나가고 공급도 같은 한 건을 센다',
      pub5.runnable.length === 1 && same(sup5.ids.publishableNow, pub5.runnable) && sup5.ids.publishableNow[0] === freshId,
      `러너 ${pub5.runnable.join(',')} · 공급 ${sup5.ids.publishableNow.join(',')}`)
    check('🔴 시간성 유예 글은 WIP 에 남는다 (d1 에서 밀린 그 글)', sup.personaWipIds.includes(freshId))
    check('🔴 발행 가능 글도 그 화자 WIP 다', sup5.personaWipIds.includes(freshId))
    check('🔴 legacy · gate 탈락은 WIP 가 아니다', !sup5.personaWipIds.includes(legacyId) && !sup5.personaWipIds.includes(gateId))
  }

  console.log('\n④ 기존 d1 · d3 · d5 — 공급 지평도 발행도 release (2026-10-11 Batch A2 · capacity 는 다음 증명 눈금일 뿐)')
  {
    const combos: [ReleaseStage, ReleaseStage][] = [['d1', 'd1'], ['d1', 'd3'], ['d3', 'd3'], ['d3', 'd5'], ['d5', 'd5']]
    for (const [rel, cap] of combos) {
      const env = envOf(rel, cap)
      const scale = resolveScale(env)
      const load = await buildSpeakerLoad(prisma, `parity-${rel}-${cap}`, { env, now: NOW, scale })
      const pub = await publisherView(prisma, env)
      const open = Object.values(load.byCode).reduce((n, r) => n + r.openDays, 0)
      /** 🔴 발행은 결정된 release 그대로다 — 공급 눈금으로 올라가지 않는다(준비도 감속 · canary 는 지웠다) */
      check(`release ${rel} · capacity ${cap} — 공급 ${load.planningStage} · 발행 ${pub.resolved.scale.releaseStage}`,
        load.planningStage === pub.resolved.scale.releaseStage
        && pub.resolved.caps.minDaysBetween === releaseCapsOf(pub.resolved.scale.releaseProfile).minDaysBetween
        && pub.resolved.dailyCap === pub.resolved.scale.releaseProfile.dailyTarget
        && pub.resolved.scale.releaseStage === (PROFILES[rel].dailyTarget <= PROFILES[cap].dailyTarget ? rel : cap)
        && RUNTIME_PROFILES[pub.resolved.scale.releaseStage].dailyTarget <= PROFILES[rel].dailyTarget
        && open <= pub.resolved.scale.releaseProfile.dailyTarget + 1,
        `열린 자리 ${open} · 발행 일 ${pub.resolved.dailyCap}`)
    }
  }

  console.log('\n⑤ 🔴 마스터 반례 — 배정기(planBatch) → classifyStock 실제 경로 · 말투를 보지 않고 유예를 추정하지 않는다')
  {
    /**
     * voice=P03 · 성인 딸 글 · P03 무자녀(NO_CHILDREN) · P01·P02 는 자녀(성인)가 있지만 이틀 전에 썼다
     * → d1(주 1 · 최소 5일)에서 WEEKLY_CAP + TOO_SOON · 말투는 P03 뿐이라 deferredBy 없음.
     * 🔴 기계 글은 사람 검토를 마친 모양(`MACHINE_REVIEWED_BY`)이어야 배정기에 들어간다 — 격리 DB fixture 다.
     */
    const TITLE = '성인 된 딸이 독립해서 나갔어요'
    const BODY = '우리 딸이 올해 서른이 되어 따로 나가 살아요. 다 큰 딸 독립, 다들 어떻게 받아들이셨어요?'
    const req = readPostRequirements(TITLE, BODY)
    check('fixture 글이 자녀 요구를 가진다 (정본 판정)', req.needsChildren, JSON.stringify(req.needsChildAgeBands))
    const bands = req.needsChildAgeBands.length > 0 ? req.needsChildAgeBands : ['성인']
    for (const code of ['P01', 'P02']) {
      await prisma.persona.update({ where: { code }, data: { identity: { childrenCount: 1, childrenAgeBands: bands } as never } })
    }
    await prisma.persona.update({ where: { code: 'P03' }, data: { identity: { childrenCount: 0 } as never } })
    const machineReviewed = async (voice: string): Promise<string> => {
      const r = await raw(`${MACHINE_SITE_PREFIX}navercafe:t`, new Date(NOW.getTime() - 1 * DAY))
      return (await prisma.originalPostApprovalQueue.create({
        data: {
          sourceRawContentId: r.id, status: 'APPROVED', draftTitle: TITLE, draftBody: `${BODY} (${seq})`,
          gateVerdict: 'PASS', gateResults: machineGate(voice) as never,
          promptVersion: MACHINE_PROMPT_VERSION, model: MACHINE_MODEL,
          decidedBy: MACHINE_REVIEWED_BY, dedupKey: `pp-v-${seq}`,
        },
        select: { id: true },
      })).id
    }
    const negId = await machineReviewed('P03')
    const posId = await machineReviewed('P01')
    const pub = await publisherView(prisma, envOf('d1', 'd5'))
    const neg = pub.plan.assignOf.get(negId)
    const blockedOf = (a: typeof neg, code: string): string[] =>
      (a?.blocked.find((b) => b.code === code)?.reasons ?? []).map((r) => r.code).sort()
    check('반례 모양이 실제로 나온다 — 배정 없음 · deferredBy 없음',
      neg !== undefined && neg.assigned === null && neg.deferredBy.length === 0, JSON.stringify(neg?.deferredBy))
    check('반례 모양 — P03 은 NO_CHILDREN · P01·P02 는 TOO_SOON + WEEKLY_CAP 뿐 (배정기는 그들의 말투를 보지 않았다)',
      blockedOf(neg, 'P03').includes('NO_CHILDREN')
      && blockedOf(neg, 'P01').join(',') === 'TOO_SOON,WEEKLY_CAP' && blockedOf(neg, 'P02').join(',') === 'TOO_SOON,WEEKLY_CAP',
      `P01 ${blockedOf(neg, 'P01')} · P02 ${blockedOf(neg, 'P02')} · P03 ${blockedOf(neg, 'P03')}`)
    const c = pub.classification
    check('🔴 🔴 **voice=P03 글은 assignmentException · WIP 아님** (앞판: 유예 · WIP)',
      c.ids.assignmentException.includes(negId) && !c.personaWipIds.includes(negId))
    const pos = pub.plan.assignOf.get(posId)
    check('양성 모양 — voice=P01 · 배정 없음 · deferredBy 없음 · P01 은 리듬 사유뿐',
      pos !== undefined && pos.assigned === null && pos.deferredBy.length === 0
      && blockedOf(pos, 'P01').join(',') === 'TOO_SOON,WEEKLY_CAP')
    check('🔴 🔴 **voice=P01 글(글쓴이 본인 리듬만) → assignmentDeferred · WIP**',
      c.ids.assignmentDeferred.includes(posId) && c.personaWipIds.includes(posId))
    const sup = (await snapshot(prisma, { env: envOf('d1', 'd5'), now: NOW })).classification!
    check('🔴 공급 분류도 같은 답이다', sup.ids.assignmentException.includes(negId) && sup.ids.assignmentDeferred.includes(posId))
    const load = await buildSpeakerLoad(prisma, 'parity-voice', { env: envOf('d1', 'd5'), now: NOW, scale: resolveScale(envOf('d1', 'd5')) })
    const load0 = { P01: 0, P03: 0 }
    check('🔴 화자 WIP — P01 은 그 글을 든다 · P03 은 예외 글로 점유되지 않는다',
      (load.byCode.P01?.readyCount ?? -1) === load0.P01 + 1 && (load.byCode.P03?.readyCount ?? -1) === load0.P03,
      `P01 ${load.byCode.P01?.readyCount} · P03 ${load.byCode.P03?.readyCount}`)
  }

  console.log('\n⑥ 🔴 🔴 큐 읽기 범위 · 발행 이력 범위 — 실제 DB 의 where 로 잰다 (2026-11-25 밤 4 · 가짜 prisma 는 where 를 무시한다)')
  {
    const H = 3_600_000
    const from = queueReadFromOf(NOW)
    check('🔴 큐 읽기 범위 = 지금 − 6h − 시계 오차 10분', NOW.getTime() - from.getTime() === 6 * H + 10 * 60_000,
      String(NOW.getTime() - from.getTime()))
    const queued = async (tag: string, createdAt: Date): Promise<string> => {
      const r = await raw(`${AUTOFILL_SITE_PREFIX}fixture`, createdAt)
      return (await prisma.originalPostApprovalQueue.create({
        data: {
          sourceRawContentId: r.id, status: 'APPROVED', draftTitle: `범위 ${tag}`, draftBody: `범위 본문 ${tag} ${seq}`,
          gateVerdict: 'PASS', gateResults: fakeEvidenceGate(NOW, { id: `pp-range-${tag}` }) as never,
          promptVersion: AUTOFILL_PROMPT_VERSION, model: AUTOFILL_MODEL, decidedBy: 'founder', dedupKey: `pp-range-${tag}`,
          createdAt,
        },
        select: { id: true },
      })).id
    }
    const outsideId = await queued('out', new Date(from.getTime() - 60_000))
    const insideId = await queued('in', new Date(from.getTime() + 60_000))
    const loaded = await loadPublishableStock(prisma, NOW)
    const read = new Set(loaded.allRows.map((r) => r.id))
    check('🔴 🔴 **경계 1분 밖에 생긴 APPROVED 행은 읽지 않는다(죽은 행 재조회 0)**', !read.has(outsideId))
    check('🔴 🔴 **경계 1분 안에 생긴 행은 읽는다 — 시계 오차만큼 넉넉히 읽는다**', read.has(insideId))
    check('대기열 수 = 읽은 행 수 — 읽기 범위가 셈에도 같다', loaded.queueTotal === loaded.allRows.length)
    // 🔴 범위 안에 생겼어도 게시 뒤 N(6h)을 넘겼으면 만료다 — 수집이 최근이어도 · 사람 승인 행에도 같다(창업자 결정 11-24 ② · 2026-12-12 A)
    const lateHumanId = await humanRow(new Date(NOW.getTime() - 6.5 * H), '늦게 고른 사람 글', '새벽 이야기를 아침에 골랐어요. 다들 어떠세요?',
      new Date(NOW.getTime() - 1 * H))  // 🔴 수집 1h 전 — 초안(수집 + 0.9h)이 판정 시각보다 미래가 아니다
    const pub = await publisherView(prisma, envOf('d1', 'd5'))
    const held = pub.plan.prepared.held.find((h) => h.queueId === lateHumanId)
    check('🔴 🔴 **사람 승인 행 · 게시 6.5시간 · 수집 1시간 전 → 읽히지만 held(SOURCE_TOO_OLD_AT_SLOT) · releaseIneligible · WIP 아님**',
      held?.hold === 'SOURCE_TOO_OLD_AT_SLOT' && pub.classification.ids.releaseIneligible.includes(lateHumanId)
      && !pub.classification.personaWipIds.includes(lateHumanId), JSON.stringify(held))
    // 발행 이력 — 8일 경계
    const p05 = personas.find((p) => p.code === 'P05')!
    const logAt = async (tag: string, createdAt: Date): Promise<void> => {
      await prisma.personaActivityLog.create({
        data: { personaId: p05.id, kind: 'post', targetId: `pp-hist-${tag}`, gateStatus: 'PASS', decidedBy: 'operator', createdAt },
      })
    }
    const edge = NOW.getTime() - HISTORY_LOOKBACK_DAYS * DAY
    await logAt('out', new Date(edge - 60_000))
    await logAt('in', new Date(edge + 60_000))
    const hist = (await loadPublishableStock(prisma, NOW)).history.find((h) => h.code === 'P05')?.matchedAts.map((d) => d.getTime()) ?? []
    check('🔴 발행 이력 범위 = 8일', HISTORY_LOOKBACK_DAYS === 8)
    check('🔴 🔴 **8일 1분 밖 발행 기록은 읽지 않고 · 1분 안 기록과 이틀 전 기록은 읽는다**',
      !hist.includes(edge - 60_000) && hist.includes(edge + 60_000) && hist.includes(TWO_DAYS_AGO.getTime()), JSON.stringify(hist))
  }

  await prisma.$disconnect()
  console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
  console.log('🔴 격리 DB 전용 · 운영 DB 0 · 네트워크 0 · LLM 0\n')
  if (fail > 0) process.exit(1)
}

await main()
