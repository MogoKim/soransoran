#!/usr/bin/env tsx
/**
 * 🔴 **품질 계약 CI 가드** (2026-09-27 마스터 Q7) — DB 0 · 네트워크 0 · LLM 0
 *
 * 왜 있나 — 2026-09-26 초안 게이트 3종(d750b72)은 게이트 판정을 바꿨는데 판 값을 하나도 올리지 않았다.
 * 그래서 저장값으로 수정 전·후 세대를 가를 수 없었다. 판을 올리는 것은 사람의 기억에 기대면 또 빠진다.
 *
 * 🔴 **규칙** — 게이트·검수·판정 소스(`FINGERPRINT_FILES`)의 지문이 기록과 다르면 실패한다.
 *    통과하려면 기록을 새로 써야 하고, 새로 쓰려면 둘 중 하나를 **명시**해야 한다:
 *      · `--bump`                         `QUALITY_CONTRACT_VERSION` 을 올렸다(기록의 판과 달라야 한다)
 *      · `--behavior-unchanged="사유"`     판정 행동이 바뀌지 않았다(주석·이름 정리 등) — 사유가 기록에 남는다
 *    기록의 판·digest 가 지금 코드와 다르면(digest 구성을 바꾸고 판을 안 올림) 역시 실패한다.
 *
 *   npm run check:quality-contract                         검사(CI)
 *   npm run check:quality-contract -- --bump               판을 올린 뒤 기록 갱신
 *   npm run check:quality-contract -- --behavior-unchanged="주석 정리"   행동 불변 확인 후 기록 갱신
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS, QUALITY_CONTRACT_VERSION, qualityContractDigest } from '../src/lib/quality-contract'

/** 🔴 판정 행동을 정하는 소스 — 하나라도 바뀌면 판을 올리거나 행동 불변을 확인해야 한다 */
export const FINGERPRINT_FILES = [
  'src/lib/quality-contract.ts',
  'src/lib/semantic-summary-codes.ts',
  'src/lib/content-core/draft-life-gates.ts',
  'src/lib/content-core/review.ts',
  'src/lib/content-core/pipeline.ts',
  'src/lib/content-core/evidence.ts',
  'src/lib/content-core/load-bearing.ts',
  'src/lib/micro-seed-auto-draft.ts',
  'src/lib/auto-ready-v2.ts',
  'src/lib/supply-schedule-contract.ts',
  'src/lib/draft-originality.ts',
  'src/lib/persona-self-age.ts',
  'src/lib/original-post-persona-match.ts',
  'scripts/lib/content-core-run.mts',
  'scripts/lib/content-core-prompts.mts',
  // 🔴 표본·cohort 판정 (2026-09-27 P1) — 첫 30건 연속 · 순서 · 선행 미검토 닫힘 · 현재 계약 필터 ·
  //    사람별 최신 판정 · 사람 출처 인정. 게이트만 보고 이 판정을 빼면 30건 기준을 조용히 바꿀 수 있다
  'src/lib/auto-ready-quality-cohort.ts',
  'src/lib/auto-ready-repo.ts',
  'src/lib/auto-ready-evidence.ts',
  'src/lib/review-provenance.ts',
  // 🔴 (quality-v2) 초안 게이트가 읽는 카드 집안 구성(`household`)의 파서 — 바뀌면 게이트 판정이 바뀐다
  'src/lib/persona-pool-card.ts',
  // 🔴 (quality-v3) 초안 게이트의 시점 축이 읽는 KST 하루 경계 — 바뀌면 "원문이 같은 날인가" 판정이 바뀐다
  'src/lib/persona-cap.ts',
  // 🔴 (quality-v4) 창업자 gold 재생과 데이터 — 열림 근거 자체다
  'src/lib/founder-gold.ts',
  'src/lib/founder-gold-v1.data.ts',
  // 🔴 (quality-v5) 초안 게이트 personaNoGo · 발행 배정 NOGO_EXPRESSION/COMMON · 초안 프롬프트의 판정 정본 —
  //    이 파일만 바꿔 글 게이트 행동을 조용히 바꾸지 못하게 지문에 넣는다
  'src/lib/persona-no-go.ts',
  // 🔴 (v6 보정 2026-10-01) 결함 축 정본 — 해소 판정과 그 기록을 쓰는 유일한 길(재검증). 이 둘만 바꿔
  //    끈적한 결함을 조용히 풀지 못하게 지문에 넣는다
  'src/lib/auto-ready-defect-resolution.ts',
  'src/lib/auto-ready-defect-resolution-store.ts',
  // 🔴 (quality-v15~v18 · 2026-10-21) 발행 뒤 감사도 Content Core와 같은 품질 계약을 따른다.
  //    프롬프트·판정 함수를 판본 상수만 올리지 않고 조용히 바꾸지 못하게 파일 자체를 지문에 넣는다.
  'src/lib/auto-ready-semantic-audit.ts',
  'scripts/lib/auto-ready-rule-judge.mts',
  // 🔴 (quality-v20 · 2026-10-24) 발행 전 검수와 발행 뒤 감사가 함께 싣는 실질 변경 계약 — 이 파일만 바꿔
  //    두 결정자의 창작 경계를 조용히 바꾸지 못하게 지문에 넣는다
  'src/lib/content-core/material-contract.ts',
  // 🔴 (quality-v7 · 2026-10-12) Persona 결정 정본 — 판독 답을 읽고 정본 카드로 자격을 대조해 화자를 확정한다.
  //    이 파일만 바꿔 누가 1인칭을 허가받는지 조용히 바꾸지 못하게 지문에 넣는다
  'src/lib/content-core/speaker.ts',
  // 🔴 (quality-v8 보정 · 2026-10-13) 구체적 가족 사실 판독 — 화자 계획 · 초안 게이트가 함께 부른다.
  //    이 파일만 바꿔 1인칭 자녀 수 · 성별 · 나이대 허가를 조용히 바꾸지 못하게 지문에 넣는다
  'src/lib/content-core/family-specifics.ts',
  // 🔴 (quality-v30 · 2026-11-20) 초안 요청에 싣는 원문의 꼴 — 이 파일만 바꿔 생성이 따르는 길이·줄 끝을 조용히 바꾸지 못하게
  'src/lib/content-core/source-form.ts',
] as const

/**
 * 🔴 **판정 함수 → 정의 파일** (2026-09-27 P1). 함수를 지문 밖 파일로 옮기면 가드가 그 행동을 못 본다.
 *    `auto-ready:quality-check` 가 실제 소스에서 정의 위치를 찾아 이 표와 대조한다.
 */
export const JUDGE_DEFINITIONS: Readonly<Record<string, string>> = {
  qualityCohortOf: 'src/lib/auto-ready-quality-cohort.ts',
  humanDefectOf: 'src/lib/auto-ready-quality-cohort.ts',
  evidenceFromDb: 'src/lib/auto-ready-repo.ts',
  authoritativeGate: 'src/lib/auto-ready-repo.ts',
  humanSampleOf: 'src/lib/auto-ready-evidence.ts',
  effectiveHumanReviews: 'src/lib/auto-ready-evidence.ts',
  readEvidenceReviews: 'src/lib/auto-ready-evidence.ts',
  bindingHolds: 'src/lib/auto-ready-evidence.ts',
  isHumanReviewer: 'src/lib/review-provenance.ts',
  semanticSummaryOf: 'src/lib/semantic-summary-codes.ts',
  semanticHoldsOf: 'src/lib/semantic-summary-codes.ts',
  // 🔴 (quality-v2) 생활 일관성 — 모호 경고 파서 · 게이트 정본
  lifeReviewHoldsOf: 'src/lib/semantic-summary-codes.ts',
  lifeReviewAdvisoriesOf: 'src/lib/semantic-summary-codes.ts',
  judgeDraftLife: 'src/lib/content-core/draft-life-gates.ts',
  eligibilityOf: 'src/lib/auto-ready-v2.ts',
  isCurrentQualityContract: 'src/lib/quality-contract.ts',
  // 🔴 (quality-v34) 발행 여부의 신뢰 경계 넷 — 판은 기록이다(승인 #10)
  qualityContractStateOf: 'src/lib/quality-contract.ts',
  qualityContractReleasable: 'src/lib/quality-contract.ts',
  // 🔴 (quality-v5) 글 No-Go 판정 정본
  noGoHits: 'src/lib/persona-no-go.ts',
  // 🔴 (v6 보정) 결함 축 정본
  unresolvedDefectCount: 'src/lib/auto-ready-repo.ts',
  judgeDefectResolution: 'src/lib/auto-ready-defect-resolution.ts',
  judgeSemantic: 'src/lib/auto-ready-semantic-audit.ts',
}

export const FINGERPRINT_PATH = 'src/lib/quality-contract.fingerprint.json'

type Record_ = {
  version: string
  digest: string
  files: Record<string, string>
  acknowledgement: { kind: 'bump' | 'revise' | 'behaviorUnchanged' | 'initial'; reason: string; changedFiles: string[] }
}

const ROOT = process.cwd()
const hashOf = (p: string): string => createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex')

function currentFiles(): Record<string, string> {
  return Object.fromEntries(FINGERPRINT_FILES.map((f) => [f, existsSync(join(ROOT, f)) ? hashOf(f) : 'missing']))
}

function readRecord(): Record_ | null {
  const p = join(ROOT, FINGERPRINT_PATH)
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, 'utf8')) as Record_ } catch { return null }
}

/** 🔴 판정 — 순수. 검사 스크립트(auto-ready:quality-check)가 같은 함수를 부른다 */
export function judgeFingerprint(rec: Record_ | null, now: { version: string; digest: string; files: Record<string, string> }): string[] {
  if (rec === null) return [`${FINGERPRINT_PATH} 가 없거나 읽을 수 없다`]
  const bad: string[] = []
  if (rec.version !== now.version) bad.push(`기록의 판 ${rec.version} ≠ 코드 ${now.version} — 기록을 --bump 로 갱신한다`)
  if (rec.digest !== now.digest) {
    bad.push(`기록의 digest ${rec.digest.slice(0, 12)}… ≠ 코드 ${now.digest.slice(0, 12)}… — digest 구성이 바뀌었으면 판을 올린다(--bump)`)
  }
  const changed = Object.keys(now.files).filter((f) => rec.files?.[f] !== now.files[f])
  const extra = Object.keys(rec.files ?? {}).filter((f) => !(f in now.files))
  if (changed.length > 0) {
    bad.push(`게이트·검수 소스 지문이 바뀌었다 — ${changed.join(', ')} · QUALITY_CONTRACT_VERSION 을 올리고 --bump, 또는 행동 불변이면 --behavior-unchanged="사유"`)
  }
  if (extra.length > 0) bad.push(`기록에만 있는 파일 ${extra.join(', ')}`)
  return bad
}

function main(): void {
  const argv = process.argv.slice(2)
  const bump = argv.includes('--bump')
  const unchangedArg = argv.find((a) => a.startsWith('--behavior-unchanged='))
  /**
   * 🔴 **`--revise="사유"`** (2026-09-28) — 판 이름은 그대로 두고 **digest 가 바뀐 것**을 기록한다.
   *    쓸 수 있는 때는 하나다: 그 판으로 만든 운영 행이 아직 없어(배포 전) 판 이름으로 cohort 를 가를 일이 없을 때.
   *    판 이름이 같아도 cohort·도장은 digest 까지 견준다(`isCurrentQualityContract`) — 옛 digest 행은 섞이지 않는다.
   *    digest 가 그대로면 거절한다(행동 변경인데 digest 가 안 바뀐 것은 구성 누락이다).
   */
  const reviseArg = argv.find((a) => a.startsWith('--revise='))
  const reason = unchangedArg !== undefined ? unchangedArg.slice('--behavior-unchanged='.length).trim()
    : reviseArg !== undefined ? reviseArg.slice('--revise='.length).trim() : ''
  const now = { version: QUALITY_CONTRACT_VERSION, digest: qualityContractDigest(), files: currentFiles() }
  const rec = readRecord()
  if (!bump && unchangedArg === undefined && reviseArg === undefined) {
    const bad = judgeFingerprint(rec, now)
    console.log('\n══ 품질 계약 CI 가드 (DB 0 · 네트워크 0) ══')
    console.log(`   판 ${now.version} · digest ${now.digest.slice(0, 16)}… · 지문 파일 ${FINGERPRINT_FILES.length}개`)
    if (bad.length > 0) {
      for (const b of bad) console.log(`  ❌ ${b}`)
      process.exit(1)
    }
    console.log('  ✅ 기록과 코드가 같다\n')
    return
  }
  if ([bump, unchangedArg !== undefined, reviseArg !== undefined].filter(Boolean).length > 1) {
    console.error('🔴 --bump · --revise · --behavior-unchanged 는 하나만 준다'); process.exit(2)
  }
  const changedFiles = Object.keys(now.files).filter((f) => rec?.files?.[f] !== now.files[f])
  if (bump) {
    if (rec !== null && rec.version === now.version) {
      console.error(`🔴 --bump 인데 QUALITY_CONTRACT_VERSION 이 기록(${rec.version})과 같다 — 코드의 판을 먼저 올린다`)
      process.exit(2)
    }
    /**
     * 🔴 (quality-v34 · 승인 #10) 직전 판은 **알려진 옛 판**이어야 한다 — 빠뜨리면 그 판으로 만든 재고가 신뢰 경계에서
     *    `unknown` 이 되어 판을 올린 순간 묶인다(앞판의 그 사고). `KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS` 에 먼저 더한다.
     */
    if (rec !== null && !KNOWN_LEGACY_QUALITY_CONTRACT_VERSIONS.includes(rec.version)) {
      console.error(`🔴 --bump 인데 직전 판 ${rec.version} 이 알려진 옛 판 목록에 없다 — quality-contract.ts 의 목록에 먼저 더한다`)
      process.exit(2)
    }
  } else if (reviseArg !== undefined) {
    if (reason === '') { console.error('🔴 --revise 에는 사유가 필요하다'); process.exit(2) }
    if (rec === null || rec.version !== now.version) { console.error('🔴 --revise 는 판 이름이 같을 때만 — 판이 바뀌었으면 --bump'); process.exit(2) }
    if (rec.digest === now.digest) { console.error('🔴 --revise 인데 digest 가 그대로다 — 행동이 바뀌었으면 digest 구성(판 값)을 바꾼다'); process.exit(2) }
  } else {
    if (reason === '') { console.error('🔴 --behavior-unchanged 에는 사유가 필요하다'); process.exit(2) }
    if (rec !== null && (rec.version !== now.version || rec.digest !== now.digest)) {
      console.error('🔴 판 또는 digest 가 바뀌었다 — 행동 불변 확인이 아니라 --bump 다')
      process.exit(2)
    }
  }
  const next: Record_ = {
    version: now.version, digest: now.digest, files: now.files,
    acknowledgement: rec === null
      ? { kind: 'initial', reason: `첫 기록 — ${now.version}`, changedFiles }
      : bump
      ? { kind: 'bump', reason: `판 ${rec.version} → ${now.version}`, changedFiles }
      : reviseArg !== undefined
      ? { kind: 'revise', reason: `${now.version} digest ${rec.digest.slice(0, 12)}… → ${now.digest.slice(0, 12)}… · ${reason}`, changedFiles }
      : { kind: 'behaviorUnchanged', reason, changedFiles },
  }
  writeFileSync(join(ROOT, FINGERPRINT_PATH), `${JSON.stringify(next, null, 2)}\n`)
  console.log(`✅ ${FINGERPRINT_PATH} 갱신 — ${next.acknowledgement.kind} · 바뀐 파일 ${changedFiles.length}개`)
}

if (process.argv[1]?.endsWith('quality-contract-check.mts')) main()
