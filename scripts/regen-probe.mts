#!/usr/bin/env tsx
/**
 * 배포 전 재생성 실측 — REDESIGN-1206 §3-F. 🔴 운영 장부 · 그날 판정 · 단계 증거와 분리된 길(정본 설명은 `lib/regen-probe.mts`)
 *
 *   계획만(기본 · 호출 0 · 장부 0 · 파일 0)
 *     npx tsx scripts/regen-probe.mts --ids=<원문 목록.jsonl> --thin=<얇은 행.jsonl,…> --stages=judge,draft --label=after
 *   실제 호출 — 🔴 `--execute` 와 `--budget-usd`(하루 천장 0.30 이하)가 **둘 다** 있어야 한다
 *     npx tsx scripts/regen-probe.mts … --label=after --at=<ISO> --out=<저장소 밖 폴더> --execute --budget-usd=0.30 [--env-from=<env 파일>]
 *   나란히 읽기(호출 0)
 *     npx tsx scripts/regen-probe.mts --compare=<전 판.regen.json>,<새 판.regen.json> --md=<나란히.md>
 *
 *   전 판은 기준 체크아웃(origin/main)에서, 새 판은 바꾼 브랜치에서 **같은 목록 · 같은 `--at`** 으로 돌린다.
 *   두 실행은 같은 실측 장부(계정 홈 아래 한 자리)를 쓰므로 하루 천장 $0.30 은 둘을 합친 값이다.
 *
 * 🔴 화면에는 원천 열쇠 · 수 · 금액만 찍는다 — 원문은 `--out` 의 결과 파일(0600)에만 남는다.
 * 🔴 키는 `--execute` 일 때만 읽는다 — 두 provider 키 이름만(`readEnvKeys`) · 값은 찍지 않는다 · 이미 있으면 덮지 않는다.
 *    예산 env(`SORAN_LLM_*` · `SORAN_AUDIT_LLM_*`)는 읽지 않는다 — 예산은 `--budget-usd` 하나다.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  PRIVATE_NOTE, REGEN_PROBE_DAILY_CEILING_USD, buildProbePlan, canonicalProbeLedgerDir, describePlan, outDirError,
  parseIdsFile, parseProbeArgs, readProbeResult, readThinEntries, readWorkingBody, renderComparisonMd, renderRunMd,
  repoRootOf, runProbe, writePrivate, type RunArgs,
} from './lib/regen-probe.mjs'
import { keyStatus, type ProviderModel } from './lib/voice-m3-provider.mjs'
import { CANONICAL_ENV_FILE, readEnvKeys } from './lib/ops-signals.mjs'
import { JUDGE_MODEL } from './micro-seed-auto-judge.mjs'
import { STAGE_MODEL } from '../src/lib/content-core/pipeline'
import { sourceIdentityOf } from '../src/lib/source-identity'

const stop = (code: number, m: string): never => { console.error(`\n🔴 중단: ${m}\n`); process.exit(code) }

function planOf(a: RunArgs): ReturnType<typeof buildProbePlan> {
  let idsText: string
  try { idsText = readFileSync(a.ids, 'utf-8') } catch { return stop(2, `원문 목록을 읽지 못했다 — ${a.ids}`) }
  const ids = parseIdsFile(idsText)
  if (!ids.ok) return stop(2, `원문 목록 — ${ids.reason}`)
  const wanted = new Set(ids.refs.map((r) => sourceIdentityOf(r.site, r.id)!))
  const thin = readThinEntries(a.thin, wanted)
  if (thin.unreadable.length > 0) return stop(2, `얇은 행 파일을 읽지 못했다 — ${thin.unreadable.join(', ')}`)
  const workingBodies = new Map(ids.refs.flatMap((r) => (r.workingBodyPath === null ? []
    : [[sourceIdentityOf(r.site, r.id)!, readWorkingBody(r.workingBodyPath, r.site, r.id)] as const])))
  return buildProbePlan({ refs: ids.refs, entries: thin.entries, workingBodies, stages: a.stages })
}

async function main(): Promise<void> {
  const args = parseProbeArgs(process.argv.slice(2), new Date())
  if (args.mode === 'refuse') return stop(2, args.reason)

  if (args.mode === 'compare') {
    const before = readProbeResult(args.before)
    const after = readProbeResult(args.after)
    const err = outDirError(resolve(args.md, '..'), repoRootOf())
    if (err !== null) return stop(2, err)
    writePrivate(resolve(args.md), renderComparisonMd(before, after))
    if (args.json !== null) writePrivate(resolve(args.json), `${JSON.stringify({ before, after }, null, 1)}\n`)
    console.log(`\n✅ 나란히 ${before.label} → ${after.label} · 원문 ${new Set([...before.sources, ...after.sources].map((s) => s.key)).size}편`)
    console.log(`   ${resolve(args.md)}  (0600)`)
    console.log(`   ${PRIVATE_NOTE}\n`)
    return
  }

  const plan = planOf(args)
  console.log(`\n══ 재생성 실측 ${args.mode === 'dry' ? '계획만 — 호출 0 · 장부 0 · 파일 0' : '실행'} · ${args.label} ══\n`)
  for (const l of describePlan(plan)) console.log(`  ${l}`)
  console.log(`  기준 시각 ${args.at.toISOString()} · 하루 천장 $${REGEN_PROBE_DAILY_CEILING_USD}`)
  if (args.mode === 'dry') {
    if (args.note !== null) console.log(`  🟡 ${args.note}`)
    console.log('\n  🟡 실제로 부르려면 --execute --budget-usd=<0.30 이하> --out=<저장소 밖 폴더> 를 함께 준다.\n')
    return
  }

  // ── 🔴 여기부터 유료 실행 — 결과 폴더 · 키를 먼저 확인한다(장부를 열기 전) ──
  const outDir = resolve(args.out!)
  const outErr = outDirError(outDir, repoRootOf())
  if (outErr !== null) return stop(2, outErr)
  const models = new Set<ProviderModel>([
    ...(args.stages.includes('judge') ? [JUDGE_MODEL] : []),
    ...(args.stages.includes('draft') ? Object.values(STAGE_MODEL) : []),
  ])
  const keyNames = [...new Set([...models].map((m) => keyStatus(m).envName))]
  if (keyNames.some((k) => (process.env[k] ?? '') === '')) {
    const r = readEnvKeys(keyNames, args.envFrom ?? CANONICAL_ENV_FILE)
    if (!r.ok) return stop(2, `provider 키를 읽지 못했다 — ${args.envFrom === null ? '정본 env 경로' : '--env-from 경로'}`)
    for (const k of keyNames) if ((process.env[k] ?? '') === '' && (r.values[k] ?? '') !== '') process.env[k] = r.values[k]
  }
  for (const m of models) {
    const k = keyStatus(m)
    if (!k.present) return stop(2, `${k.envName} 가 없다 (${m}) — 호출 0`)
  }
  // 🔴 장부 자리는 계정 홈 아래 한 자리다 — 인자로 받지 않는다
  const ledgerDir = canonicalProbeLedgerDir()
  console.log(`  장부 ${ledgerDir} · 예산 $${args.budgetUsd} (오늘 이 장부 합)\n`)
  const result = await runProbe({ plan, label: args.label, at: args.at, ledgerDir, budgetUsd: args.budgetUsd! })
  const jsonPath = join(outDir, `${args.label}.regen.json`)
  writePrivate(jsonPath, `${JSON.stringify(result, null, 1)}\n`)
  writePrivate(join(outDir, `${args.label}.regen.md`), renderRunMd(result))
  console.log(result.ledger.describe)
  console.log(`\n✅ ${jsonPath} (0600)`)
  console.log(`   ${PRIVATE_NOTE}`)
  console.log(`   나란히: npx tsx scripts/regen-probe.mts --compare=<전 판>.regen.json,${jsonPath} --md=${join(outDir, 'compare.md')}\n`)
}

await main()
