#!/usr/bin/env tsx
/**
 * 🔴 **초안 게이트 → 적재 실제 경로** (2026-09-26 · 격리 Postgres 전용)
 *
 *   운영 기계 초안 4편은 semanticReview `clean` · machineOutcome `adopt` 뒤에도 옛 후단 판정이
 *   품질을 다시 해석했다. 이 검사는 같은 원문·계획·초안·카드로
 *   **적재까지 실제로 돌린다**:
 *
 *     runContentCore(가짜 provider · 운영 답 그대로) → pickV2(러너가 넘기는 칸 그대로)
 *       → 후보 봉투(`candidateEnvelope` · 러너와 같은 함수) → **실제 `micro-seed-supply-autofill --apply`**
 *       → 격리 DB 의 `OriginalPostApprovalQueue`
 *
 *   기대: 반례 4편은 큐 행 0 · 대조 2편(P13 · P19)만 APPROVED 로 들어간다.
 *   재검토 반례(2026-09-26): 남의 집안 3편 · `돼서 요즘` 1편은 들어가고, 맨 `남편이` · `되면` 2편은 막힌다.
 *
 *   🔴 임시 cwd(`.microseed-data` · 보류 목록)와 임시 HOME 에서 돈다. 저장소 · 운영 장부 · 운영 자산 0.
 *   🔴 운영 DB 에 절대 붙이지 않는다 — sentinel · localhost · 고정 DB 이름을 요구하고 주소를 찍지 않는다.
 *   🔴 provider 0 — `runContentCore` 는 주입한 가짜 ask 만 부른다.
 */
import { spawnSync } from 'node:child_process'
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const REPO = process.cwd()
const { PrismaClient } = await import('@prisma/client')
const fxMod = await import('./lib/draft-gate-fixtures.mjs')
const { runFixturePath, FIXTURE_NOW } = fxMod
/** 🔴 운영 실측 6 + 마스터 재검토 반례 6(남의 집안 3 · 맨 남편 · 돼서 지금 · 되면 미래) */
const lifeMod = await import('./lib/life-gate-fixtures.mjs')
/** 🔴 생활 일관성 — 운영 회귀 4 · 대조 8 · 과거 검토군 2 */
const LIFE = lifeMod.LIFE_FIXTURES
const FIXTURES = [...fxMod.FIXTURES, ...fxMod.REVIEW_FIXTURES]
const { DRAFT_LIFE_REVIEW_HOLD } = await import('../src/lib/semantic-summary-codes')
const { candidateEnvelope } = await import('./lib/candidate-envelope.mjs')
const { STAGE_MODEL } = await import('./lib/content-core-run.mjs')
const { DRAFT_RULE_VERSION, DRAFT_PROVENANCE } = await import('../src/lib/micro-seed-auto-draft')
const { RULE_VERSION: AUTO_JUDGE_RULE_VERSION } = await import('../src/lib/micro-seed-auto-judge')
const { copiesSourceTitle, SOURCE_TITLE_CHECK_VERSION } = await import('../src/lib/draft-originality')
const { MACHINE_DECIDED_BY } = await import('../src/lib/micro-seed-supply-autofill')

async function main(): Promise<void> {
  console.log('\n══ 초안 게이트 → 적재 실제 경로 (격리 DB · 임시 cwd · provider 0) ══\n')
  const prisma = new PrismaClient()
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "AutoReadyAudit","PersonaActivityLog","OriginalPostApprovalQueue",'
    + '"MicroSeedRawContent","Post","Persona","User" CASCADE',
  )

  console.log('① runContentCore → pickV2 — 러너 채택 루프와 같은 칸')
  const nowIso = FIXTURE_NOW.toISOString()
  const adopted: { fx: (typeof FIXTURES)[number]; r: Awaited<ReturnType<typeof runFixturePath>> }[] = []
  for (const fx of FIXTURES) {
    const r = await runFixturePath(fx)
    console.log(`   · ${fx.card.code} → ${r.pick?.decision ?? '(초안 없음)'} · ${r.pick?.reason ?? r.art.review.machineReason}`)
    if (r.pick?.decision === 'AUTO_ADOPT') adopted.push({ fx, r })
    /**
     * 🔴 **큐에 없다는 것만으로는 부족하다** — 게이트 하나가 빠져도 다른 게이트가 막으면 큐는 같다.
     *    기대한 사유가 **전부** pick 에 남았는지 본다(재검토 2차: C 가 빠지고 B 만 남은 경우).
     */
    if (fx.expect.length > 0) {
      const got = (r.pick?.rejected ?? []).map((x) => x.reason as string)
      check(`🔴 ${fx.label} — pick AUTO_HOLD · 사유 ${fx.expect.join('+')} 전부`,
        r.pick?.decision === 'AUTO_HOLD' && fx.expect.every((c) => got.includes(c)), `${r.pick?.decision} · ${got.join(',')}`)
    }
  }

  // ── 임시 cwd — 러너가 쓰는 자리 그대로(.microseed-data) ──
  const T = realpathSync(mkdtempSync(join(tmpdir(), 'soran-draftgate-cwd-')))
  const H = realpathSync(mkdtempSync(join(tmpdir(), 'soran-draftgate-home-')))
  for (const x of ['scripts', 'src', 'package.json', 'tsconfig.json']) cpSync(join(REPO, x), join(T, x), { recursive: true })
  symlinkSync(realpathSync(join(REPO, 'node_modules')), join(T, 'node_modules'))
  const DATA = join(T, '.microseed-data')
  mkdirSync(DATA, { recursive: true })
  // 🔴 "없다" 와 "비었다" 는 다르다 — 적재기는 보류 목록 파일이 없으면 멈춘다
  writeFileSync(join(DATA, 'held-candidates.json'), JSON.stringify({ held: [] }))
  const rid = '20260926-draftgate'
  // 🔴 봉투는 러너와 **같은 함수**가 조립한다 — 손으로 축약하지 않는다
  writeFileSync(join(DATA, `auto-draft-${rid}.candidates.json`), JSON.stringify(candidateEnvelope({
    generatedAt: nowIso, ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, stageModels: STAGE_MODEL,
    items: adopted.map(({ fx, r }) => ({
      artifact: r.art,
      sourceArticleId: fx.source.id,
      meta: { site: 'navercafe:fixture', sourcePostedAt: '', sourceListedAt: '', sourceCapturedAt: '' },
      // 🔴 채택 판정이 본 후보 그대로 — 안전·독창성을 여기서 지어내지 않는다
      draft: {
        title: r.cand!.title, body: r.cand!.body, safetyVerdict: r.cand!.safetyVerdict,
        originality: r.cand!.originality, generatedAt: r.cand!.generatedAt,
      },
      sourceTitleCopied: copiesSourceTitle(fx.source.title, r.art.draft!.title),
      sourceTitleCheckVersion: SOURCE_TITLE_CHECK_VERSION,
      autoJudge: { ruleVersion: AUTO_JUDGE_RULE_VERSION, promptVersion: 'fixture', model: 'fixture', inputHash: `h-${fx.source.id}`, provenance: 'machine-shadow', topic: 'LIFE', tags: [] },
      ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, reviewedAt: nowIso,
      // 🔴 러너와 같다 — 채택 판정이 낸 모호 축
      lifeReview: r.pick!.lifeReview ?? null,
    })),
  }), null, 2))

  console.log('\n② 실제 supply-autofill --apply — 임시 cwd · 격리 DB')
  const res = spawnSync(process.execPath, [join(T, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    join(T, 'scripts', 'micro-seed-supply-autofill.mts'), '--apply', '--up-to=10'], {
    cwd: T, encoding: 'utf-8',
    env: { ...process.env, HOME: H, DATABASE_URL: URL, DIRECT_URL: URL },
  })
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`
  check('적재기가 정상 종료한다 (exit 0)', res.status === 0, `exit ${String(res.status)} · ${out.split('\n').filter((l) => /🔴|Error/.test(l)).slice(0, 3).join(' | ')}`)
  check('🔴 적재기가 실제로 돌았다 (보충 머리말이 찍혔다)', out.includes('실제 보충 (--apply)'), `출력 ${out.length}자`)

  console.log('\n③ 격리 DB 의 큐 — 반례 0 · 대조만')
  const rows = await prisma.originalPostApprovalQueue.findMany({
    select: { draftTitle: true, status: true, decidedBy: true, gateResults: true },
  })
  const titles = rows.map((x) => x.draftTitle)
  for (const fx of FIXTURES) {
    const inQueue = titles.includes(fx.draft.title)
    if (fx.expect.length === 0) {
      check(`🟢 ${fx.label} — 큐 행이 된다 (APPROVED · ${MACHINE_DECIDED_BY})`,
        inQueue && rows.some((x) => x.draftTitle === fx.draft.title && x.status === 'APPROVED' && x.decidedBy === MACHINE_DECIDED_BY))
    } else {
      check(`🔴 🔴 **${fx.label} — 큐 행이 되지 않는다**`, !inQueue, inQueue ? '큐에 들어갔다' : '')
    }
  }
  check(`큐 행 수 = 대조군 수 (${FIXTURES.filter((f) => f.expect.length === 0).length})`, rows.length === FIXTURES.filter((f) => f.expect.length === 0).length, `${rows.length}행`)
  check('🔴 공급은 발행하지 않는다 — Post 0', (await prisma.post.count()) === 0)

  /**
   * 🔴 **생활 일관성 — 같은 실제 적재기 경로를 한 번 더 돈다**.
   *    차단 반례는 큐 행 0, 대조군은 깨끗한 행이어야 한다. 비차단 advisory가 생기면
   *    `draftLifeAdvisories`에 기록하되 자동 READY를 막지 않는다. 새 생성과 **캐시 채택 경로** 둘 다 싣는다.
   *    적재 상한이 있어 앞 회차 행을 격리 DB 에서 비우고(Prisma deleteMany) 새 파일 하나로 돈다.
   */
  for (const cachedAdopt of [false, true]) {
    const tag = cachedAdopt ? '캐시 채택' : '새 생성'
    console.log(`\n④ (quality-v25) 생활 일관성 · ${tag} 경로 → 실제 적재기 — 차단은 큐 0 · advisory는 비차단 기록`)
    await prisma.originalPostApprovalQueue.deleteMany({})
    const lifeAdopted: { fx: (typeof LIFE)[number]; r: Awaited<ReturnType<typeof runFixturePath>> }[] = []
    for (const fx0 of LIFE) {
      // 🔴 두 번째 회차는 원천 id 만 달리한다 — 앞 회차가 만든 원천 행과 겹치지 않게(초안·계획·카드는 같다)
      const fx = cachedAdopt ? { ...fx0, source: { ...fx0.source, id: `${fx0.source.id}-cache` } } : fx0
      const r = await runFixturePath(fx, { cachedAdopt })
      if (fx.planHold === true) {
        // 🔴 (quality-v8 보정) 계획이 1인칭을 허가하지 않아 초안 · pick 이 없다 — 후보 봉투에 들 수 없다
        check(`🔴 ${tag} · ${fx.label} — 계획 단계 requiredValueUnmet · 초안 0 · pick 0`,
          r.art.draft === null && r.pick === null && r.art.plan.rejection === 'requiredValueUnmet', `${r.art.plan.rejection} · ${r.pick?.decision}`)
      } else if (fx.expect.length > 0) {
        check(`🔴 ${tag} · ${fx.label} — pick AUTO_HOLD · ${fx.expect[0]}`,
          r.pick?.decision === 'AUTO_HOLD' && r.pick.reason === fx.expect[0], `${r.pick?.decision} · ${r.pick?.reason}`)
      }
      if (r.pick?.decision === 'AUTO_ADOPT') lifeAdopted.push({ fx, r })
    }
    for (const f of readdirSync(DATA).filter((x) => x.endsWith('.candidates.json'))) rmSync(join(DATA, f))
    writeFileSync(join(DATA, `auto-draft-20260928-life${cachedAdopt ? 'c' : 'f'}.candidates.json`), JSON.stringify(candidateEnvelope({
      generatedAt: nowIso, ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, stageModels: STAGE_MODEL,
      items: lifeAdopted.map(({ fx, r }) => ({
        artifact: r.art, sourceArticleId: fx.source.id,
        meta: { site: 'navercafe:fixture', sourcePostedAt: '', sourceListedAt: '', sourceCapturedAt: '' },
        draft: {
          title: r.cand!.title, body: r.cand!.body, safetyVerdict: r.cand!.safetyVerdict,
          originality: r.cand!.originality, generatedAt: r.cand!.generatedAt,
        },
        sourceTitleCopied: copiesSourceTitle(fx.source.title, r.art.draft!.title),
        sourceTitleCheckVersion: SOURCE_TITLE_CHECK_VERSION,
        autoJudge: { ruleVersion: AUTO_JUDGE_RULE_VERSION, promptVersion: 'fixture', model: 'fixture', inputHash: `h-v2-${fx.source.id}`, provenance: 'machine-shadow', topic: 'LIFE', tags: [] },
        ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, reviewedAt: nowIso,
        lifeReview: r.pick!.lifeReview ?? null,
      })),
    }), null, 2))
    const res2 = spawnSync(process.execPath, [join(T, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      join(T, 'scripts', 'micro-seed-supply-autofill.mts'), '--apply', `--up-to=${LIFE.length}`], {
      cwd: T, encoding: 'utf-8', env: { ...process.env, HOME: H, DATABASE_URL: URL, DIRECT_URL: URL },
    })
    const out2 = `${res2.stdout ?? ''}${res2.stderr ?? ''}`
    check(`${tag} · 적재기가 정상 종료한다 (exit 0)`, res2.status === 0, `exit ${String(res2.status)} · ${out2.split('\n').filter((l) => /중단|Error|❌/.test(l)).slice(0, 4).join(' | ')}`)
    const rows2 = await prisma.originalPostApprovalQueue.findMany({ select: { draftTitle: true, status: true, gateResults: true } })
    const holdsOf = (title: string): string[] | null => {
      const row = rows2.find((x) => x.draftTitle === title)
      if (row === undefined) return null
      const g = row.gateResults
      const h = g !== null && typeof g === 'object' && !Array.isArray(g) ? (g as Record<string, unknown>).holds : null
      return Array.isArray(h) ? h.map(String) : []
    }
    for (const fx of LIFE) {
      const holds = holdsOf(fx.draft.title)
      if (fx.expect.length > 0) {
        check(`🔴 🔴 **${tag} · ${fx.label} — 큐 행이 되지 않는다**`, holds === null, holds === null ? '' : '큐에 들어갔다')
        continue
      }
      const life = (holds ?? []).filter((h) => h.startsWith(DRAFT_LIFE_REVIEW_HOLD)).sort()
      const want = fx.expectReview.map((c) => `${DRAFT_LIFE_REVIEW_HOLD}:${c}`).sort()
      check(`${fx.expectReview.length > 0 ? '🟡 🟡 **' : '🟢 '}${tag} · ${fx.label} — 큐 행 · holds ${want.join(',') || '생활 경고 없음'}${fx.expectReview.length > 0 ? '**' : ''}`,
        holds !== null && life.join('|') === want.join('|'), holds === null ? '큐에 없다' : JSON.stringify(life))
    }
    check(`${tag} · 큐 행 수 = 채택 수 (${lifeAdopted.length})`, rows2.length === lifeAdopted.length, `${rows2.length}행`)
    /**
     * 🔴 (quality-v3) **같은 원천 큐 중복 0** — 같은 파일로 적재기를 한 번 더 돌려도 행이 늘지 않고,
     *    원천(raw content)마다 큐 행은 하나다. 게이트가 바뀌어도 적재의 멱등은 그대로여야 한다.
     */
    const res3 = spawnSync(process.execPath, [join(T, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      join(T, 'scripts', 'micro-seed-supply-autofill.mts'), '--apply', `--up-to=${LIFE.length}`], {
      cwd: T, encoding: 'utf-8', env: { ...process.env, HOME: H, DATABASE_URL: URL, DIRECT_URL: URL },
    })
    const rows3 = await prisma.originalPostApprovalQueue.findMany({ select: { sourceRawContentId: true } })
    check(`🔴 ${tag} · 다시 적재해도 큐 행이 늘지 않고 원천마다 한 행 (중복 0)`,
      res3.status === 0 && rows3.length === rows2.length && new Set(rows3.map((x) => x.sourceRawContentId)).size === rows3.length,
      `exit ${String(res3.status)} · ${rows3.length}행 · 원천 ${new Set(rows3.map((x) => x.sourceRawContentId)).size}`)
  }
  await prisma.originalPostApprovalQueue.deleteMany({})

  /**
   * 🔴 **(quality-v4) 창업자 gold 30건 → 실제 적재기** — 새 생성 · 캐시 채택 두 경로.
   *    통과 22건은 경고 없는 큐 행(자동 READY 후보) · 중대 결함 3건은 큐 행 0 · 수정·폐기 5건은 큐 행이 없거나
   *    fail-closed 경고가 붙은 행이다(자동 READY 0). 같은 원천 중복 0.
   */
  {
    const { GOLD_FIXTURES } = await import('./lib/founder-gold-fixtures.mjs')
    const { goldWant, FOUNDER_GOLD_RECLASSIFIED } = await import('../src/lib/founder-gold')
    for (const cachedAdopt of [false, true]) {
      const tag = cachedAdopt ? '캐시 채택' : '새 생성'
      console.log(`\n⑤ (quality-v4) 창업자 gold 30 · ${tag} 경로 → 실제 적재기`)
      await prisma.originalPostApprovalQueue.deleteMany({})
      const adopted: { fx: (typeof GOLD_FIXTURES)[number]['fx']; r: Awaited<ReturnType<typeof runFixturePath>> }[] = []
      for (const { fx: fx0 } of GOLD_FIXTURES) {
        const fx = { ...fx0, source: { ...fx0.source, id: `${fx0.source.id}-${cachedAdopt ? 'c' : 'f'}` } }
        const r = await runFixturePath(fx, { cachedAdopt })
        if (r.pick?.decision === 'AUTO_ADOPT') adopted.push({ fx, r })
      }
      for (const f of readdirSync(DATA).filter((x) => x.endsWith('.candidates.json'))) rmSync(join(DATA, f))
      writeFileSync(join(DATA, `auto-draft-20260928-gold${cachedAdopt ? 'c' : 'f'}.candidates.json`), JSON.stringify(candidateEnvelope({
        generatedAt: nowIso, ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, stageModels: STAGE_MODEL,
        items: adopted.map(({ fx, r }) => ({
          artifact: r.art, sourceArticleId: fx.source.id,
          meta: { site: 'navercafe:fixture', sourcePostedAt: '', sourceListedAt: '', sourceCapturedAt: '' },
          draft: {
            title: r.cand!.title, body: r.cand!.body, safetyVerdict: r.cand!.safetyVerdict,
            originality: r.cand!.originality, generatedAt: r.cand!.generatedAt,
          },
          sourceTitleCopied: copiesSourceTitle(fx.source.title, r.art.draft!.title),
          sourceTitleCheckVersion: SOURCE_TITLE_CHECK_VERSION,
          autoJudge: { ruleVersion: AUTO_JUDGE_RULE_VERSION, promptVersion: 'fixture', model: 'fixture', inputHash: `h-gold-${fx.source.id}`, provenance: 'machine-shadow', topic: 'LIFE', tags: [] },
          ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, reviewedAt: nowIso,
          lifeReview: r.pick!.lifeReview ?? null,
        })),
      }), null, 2))
      const res = spawnSync(process.execPath, [join(T, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        join(T, 'scripts', 'micro-seed-supply-autofill.mts'), '--apply', `--up-to=${GOLD_FIXTURES.length}`], {
        cwd: T, encoding: 'utf-8', env: { ...process.env, HOME: H, DATABASE_URL: URL, DIRECT_URL: URL },
      })
      check(`${tag} · gold 적재기 정상 종료`, res.status === 0, `exit ${String(res.status)}`)
      const rows = await prisma.originalPostApprovalQueue.findMany({ select: { draftTitle: true, gateResults: true, sourceRawContentId: true } })
      const holdsOf = (title: string): string[] | null => {
        const row = rows.find((x) => x.draftTitle === title)
        if (row === undefined) return null
        const g = row.gateResults as Record<string, unknown> | null
        return Array.isArray(g?.holds) ? (g!.holds as unknown[]).map(String) : []
      }
      const counts = { pass: 0, hold: 0, notAuto: 0 }
      const reclassifiedPassed: number[] = []
      for (const { row, fx } of GOLD_FIXTURES) {
        const want = goldWant(row)
        const h = holdsOf(fx.draft.title)
        const ok = want === 'pass' ? h !== null && h.length === 0
          : want === 'hold' ? h === null
            : h === null || h.some((x) => x.startsWith(DRAFT_LIFE_REVIEW_HOLD))
        if (ok) counts[want] += 1
        if (ok && want === 'pass' && row.verdict !== 'pass') reclassifiedPassed.push(row.n)
        check(`${tag} · gold #${row.n} ${want} → ${h === null ? '큐 행 없음' : `holds ${JSON.stringify(h)}`}`, ok)
      }
      // 🔴 (founder-gold-v2) 통과 23 = 창업자 통과 22 + 정책이 바뀌어 다시 분류한 #1 하나. 남은 수정·폐기 4편은 여전히 자동 READY 0
      check(`🔴 🔴 **${tag} · gold 적재 결과 — 통과 23(창업자 통과 22 + 재분류 #1) 경고 없음 · 결함 3 큐 0 · 수정·폐기 4 자동 READY 0**`,
        counts.pass === 23 && counts.hold === 3 && counts.notAuto === 4
        && JSON.stringify(reclassifiedPassed) === '[1]' && JSON.stringify(FOUNDER_GOLD_RECLASSIFIED.map((x) => x.n)) === '[1]',
        JSON.stringify({ ...counts, reclassifiedPassed }))
      check(`${tag} · 같은 원천 큐 중복 0`, new Set(rows.map((x) => x.sourceRawContentId)).size === rows.length)
    }
    await prisma.originalPostApprovalQueue.deleteMany({})
  }

  /**
   * 🔴 **적재 재시도 · 이월** (2026-09-27) — 같은 실제 적재기 경로다. 새 npm 명령 · 새 step 없이 여기서 함께 돈다.
   *    DB 끊김 → 재시도 → 정확히 한 번 · 다시 돌려도 중복 0 · 이월 상한 · 옛 계약 파일 0행.
   *    같은 격리 DB 를 스스로 비우고 쓴다(Prisma deleteMany).
   */
  const { runFillRetryDbScenarios } = await import('./supply-fill-retry-db-check.mjs')
  await runFillRetryDbScenarios(check, prisma)

  await prisma.$disconnect()
  rmSync(T, { recursive: true, force: true })
  rmSync(H, { recursive: true, force: true })
  console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
  console.log('🔴 격리 DB · 임시 cwd · 임시 HOME · 가짜 provider · 운영 장부 0\n')
  if (fail > 0) process.exit(1)
}

await main()
