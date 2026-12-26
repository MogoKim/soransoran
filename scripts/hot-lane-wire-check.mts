#!/usr/bin/env tsx
/**
 * 🔴 **화제 레인 표식 배선 검사** (2026-12-24 · HOT-LANE 설계 3판 PR-B · 🟣 P-3) — DB · 네트워크 · 운영 파일 0
 *
 *   npm run check:hot-lane-wire
 *
 * 수집기가 화제 자리로 연 글의 `pickLane` 이 **8홉을 실제 함수로 지나** 큐 증거(`gateResults.sourceEvidence.pickLane`)까지 가는지 본다.
 * 각 홉은 받은 칸만 옮기는 화이트리스트라 한 홉만 빠져도 칸이 조용히 사라진다 — 그래서 끝에서 단언한다(`d100-freshness-check` ⑨ 모양).
 *   ① 수집 행 → `thinRowFromCollected` · 저장 계약(`violatesStorage`)이 칸을 받는다
 *   ② `toThinRow` → `ThinRow.pickLane`
 *   ③ `toDetailRecord` · `toRawDetailRecord` → detail · raw-detail 파일(원천 레인 `lane` 칸과 다른 칸)
 *   ④ `mergeJudgeRows`(`normalizeJudgeRow`) → `JudgeInput.pickLane` · 입력 지문(`inputHashOf`)은 그대로
 *   ⑤ 공급 러너 `worksetRows` → `WorksetRow.input.pickLane` · 생성 전 증거(`evidence.pickLane`)
 *   ⑥ 생성 러너 `loadMeta` → 봉투 `candidateEnvelope` 의 후보 칸
 *   ⑦ 적재 후보(`Candidate`) → `buildQueuePayload` / `sourceEvidenceOf`
 *   ⑧ `buildSourceEvidence` → 큐 `gateResults.sourceEvidence.pickLane` · 모양 확인(`parseEvidence`) 통과
 * 🔴 모르는 값(칸 없음 · 그림자 · 이 레인이 없는 원천)은 어느 홉에서도 칸이 생기지 않는다 — shadow · off 의 파일 · 큐 기록은 그대로다.
 * 🔴 격리 임시 폴더에서만 읽고 쓴다(HOME 도 임시로 고정한다). 출처 이름 · 원문 없음 — 합성 행이다.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const TMP = mkdtempSync(join(tmpdir(), 'hot-lane-wire-'))
process.env.HOME = TMP

let pass = 0
let fail = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}`) } else { fail += 1; console.log(`  🔴 ${label}${detail ? ` — ${detail}` : ''}`) }
}

const { thinRowFromCollected } = await import('../src/lib/micro-seed-navercafe-thin')
const { violatesStorage } = await import('../src/lib/micro-seed-82cook-thin')
const { toDetailRecord, toRawDetailRecord, violatesAdapt, DETAIL_KEYS, RAW_DETAIL_KEYS } = await import('../src/lib/micro-seed-82cook-thin-adapt')
const { mergeJudgeRows, inputHashOf, RULE_VERSION: AUTO_JUDGE_RULE_VERSION, AUTO_PROVENANCE } = await import('../src/lib/micro-seed-auto-judge')
const { worksetRows } = await import('./supply-process.mjs')
const { loadMeta } = await import('./micro-seed-auto-draft.mjs')
const { candidateEnvelope } = await import('./lib/candidate-envelope.mjs')
const { STAGE_MODEL } = await import('./lib/content-core-run.mjs')
const { DRAFT_RULE_VERSION, DRAFT_PROVENANCE } = await import('../src/lib/micro-seed-auto-draft')
const { buildQueuePayload, sourceEvidenceOf } = await import('../src/lib/micro-seed-supply-autofill')
const { parseEvidence, SOURCE_EVIDENCE_KEY, buildSourceEvidence } = await import('../src/lib/source-slot-release')
const { pickLaneOf } = await import('../src/lib/pick-lane')
const { measureOriginality } = await import('../src/lib/draft-originality')

const SITE = 'navercafe:fixture'
const RUN = '20261224-120000'
const listed = '2026-12-24T03:00:00.000Z'
const captured = '2026-12-24T03:02:00.000Z'
const posted = '2026-12-24T00:10:00.000Z'
const collected = (id: string) => ({
  sourceArticleId: id, sourceSite: SITE, sourceUrl: `https://cafe.example.invalid/fixture/${id}`, originalTitle: `우리 집 이야기 ${id}`,
  sourceCommentCount: 24, sourcePostedAt: posted, sourceListedAt: listed, sourceCapturedAt: captured,
})
const thinOf = (id: string, pickLane?: unknown) => thinRowFromCollected({
  collected: collected(id),
  maskedBody: '합성 본문입니다. 시험용으로 지은 집안 이야기입니다. 다들 어떠세요? 충분히 길게 적어 둡니다.',
  bodyHeadChars: 300, axis: 'seedOriginality', safetyVerdict: 'pass', safetyReasons: [], reason: 'ok',
  runId: RUN, fetchedAt: captured, imageCount: 0,
  ...(pickLane === undefined ? {} : { pickLane }),
})

try {
  // ─────────────────────────────────────────────────────────
  console.log('\n① ② 수집 행 → 얇은 행 — 저장 계약이 칸을 받는다')
  // ─────────────────────────────────────────────────────────
  const thins = [thinOf('9001', 'hot'), thinOf('9002', 'fresh'), thinOf('9003'), thinOf('9004', 'warm')]
  check('🔴 화제 · 최신 표식이 얇은 행에 실린다', thins[0]!.pickLane === 'hot' && thins[1]!.pickLane === 'fresh', JSON.stringify(thins.map((t) => t.pickLane)))
  check('🔴 모르는 값 · 없는 값은 칸 자체가 없다(그림자 · off · 이 레인이 없는 원천의 파일은 그대로)',
    !('pickLane' in thins[2]!) && !('pickLane' in thins[3]!))
  check('🔴 저장 계약(violatesStorage)이 표식 칸을 받는다 — 막히면 수집기가 멈춘다',
    thins.every((t) => violatesStorage(t as unknown as Record<string, unknown>, 300).length === 0),
    thins.map((t) => violatesStorage(t as unknown as Record<string, unknown>, 300).join('|')).join(' / '))

  // ─────────────────────────────────────────────────────────
  console.log('\n③ adapt → detail · raw-detail 파일')
  // ─────────────────────────────────────────────────────────
  const DATA = join(TMP, '.microseed-data')
  mkdirSync(DATA, { recursive: true })
  const detail = thins.map((t) => toDetailRecord(t))
  const raw = thins.map((t) => toRawDetailRecord(t))
  check('🔴 detail · raw-detail 둘 다 표식을 옮긴다 · 원천 레인(lane) 칸은 그대로',
    detail[0]!.pickLane === 'hot' && raw[0]!.pickLane === 'hot' && detail[1]!.pickLane === 'fresh' && raw[1]!.pickLane === 'fresh'
      && detail[0]!.lane === 'originalRaw' && !('pickLane' in detail[2]!) && !('pickLane' in raw[2]!),
    JSON.stringify({ d: detail.map((d) => d.pickLane), r: raw.map((d) => d.pickLane) }))
  // 🔴 (12-26 사고) 실제 adapt 스크립트는 파일을 쓰기 직전 violatesAdapt 관문을 지난다. 이 하네스는 파일을 직접 써서 그 관문을
  //    건너뛰었고, 허용 목록에 pickLane 이 빠진 채 on 이 되자 공급 4곳이 전부 멈췄다. 같은 관문을 같은 목록으로 지난다(fixture 가 실제보다 강하지 않게)
  const asRow = (d: unknown): Record<string, unknown> => d as Record<string, unknown>
  check('🔴 adapt 관문(violatesAdapt · DETAIL_KEYS)을 표식 실은 detail 행이 지난다',
    detail.every((d) => violatesAdapt(asRow(d), DETAIL_KEYS, 300).length === 0),
    detail.map((d) => violatesAdapt(asRow(d), DETAIL_KEYS, 300).join('|')).join(' / '))
  check('🔴 adapt 관문(RAW_DETAIL_KEYS)을 표식 실은 raw-detail 행이 지난다',
    raw.every((d) => violatesAdapt(asRow(d), RAW_DETAIL_KEYS, 300).length === 0),
    raw.map((d) => violatesAdapt(asRow(d), RAW_DETAIL_KEYS, 300).join('|')).join(' / '))
  const detailPath = join(DATA, `adapt-fixture-${RUN}.detail.jsonl`)
  const rawPath = join(DATA, `adapt-fixture-${RUN}.raw-detail.jsonl`)
  writeFileSync(detailPath, `${detail.map((d) => JSON.stringify(d)).join('\n')}\n`)
  writeFileSync(rawPath, `${raw.map((d) => JSON.stringify(d)).join('\n')}\n`)

  // ─────────────────────────────────────────────────────────
  console.log('\n④ 판정 입력 — 표식은 실리고 입력 지문은 그대로')
  // ─────────────────────────────────────────────────────────
  const judged = mergeJudgeRows([
    ...detail.map((row) => ({ kind: 'detail' as const, row })),
    ...raw.map((row) => ({ kind: 'raw-detail' as const, row })),
  ])
  const byId = new Map(judged.map((j) => [j.sourceArticleId, j]))
  check('🔴 JudgeInput.pickLane — hot · fresh · 없음', byId.get('9001')?.pickLane === 'hot' && byId.get('9002')?.pickLane === 'fresh'
    && byId.get('9003') !== undefined && !('pickLane' in byId.get('9003')!), JSON.stringify(judged.map((j) => j.pickLane)))
  const j1 = byId.get('9001')!
  check('🔴 입력 지문(inputHashOf)은 표식과 무관하다 — 같은 글의 판정 캐시가 갈리지 않는다',
    inputHashOf(j1) === inputHashOf({ ...j1, pickLane: undefined }) && inputHashOf(j1) === inputHashOf({ ...j1, pickLane: 'fresh' }))

  // ─────────────────────────────────────────────────────────
  console.log('\n⑤ 공급 러너 — 공급 행 · 생성 전 증거')
  // ─────────────────────────────────────────────────────────
  const ws = worksetRows([detailPath, rawPath], null, new Date('2026-12-24T03:15:00.000Z')) ?? []
  const w = new Map(ws.map((r) => [r.sourceArticleId, r]))
  check('🔴 WorksetRow.input.pickLane — 공급 예약이 읽는 자리', w.get('9001')?.input.pickLane === 'hot' && w.get('9002')?.input.pickLane === 'fresh'
    && w.get('9003')?.input.pickLane === undefined, JSON.stringify(ws.map((r) => r.input.pickLane)))
  check('🔴 생성 전 증거에도 표식 · 모양 확인 통과 · 모르면 칸 없음',
    w.get('9001')?.evidence?.pickLane === 'hot' && parseEvidence(w.get('9001')!.evidence).ok
      && w.get('9003')?.evidence !== null && !('pickLane' in (w.get('9003')!.evidence ?? {})) && parseEvidence(w.get('9003')!.evidence).ok,
    JSON.stringify(ws.map((r) => r.evidence?.pickLane)))

  // ─────────────────────────────────────────────────────────
  console.log('\n⑥ 생성 러너 meta → 봉투')
  // ─────────────────────────────────────────────────────────
  const cwd = process.cwd()
  process.chdir(TMP)
  let metas: ReturnType<typeof loadMeta>
  try { metas = loadMeta() } finally { process.chdir(cwd) }
  const metaOf = (id: string) => [...metas.entries()].find(([k]) => k.endsWith(id))?.[1]
  check('🔴 생성 meta 가 상세 파일의 표식을 읽는다(모르면 null)',
    metaOf('9001')?.pickLane === 'hot' && metaOf('9002')?.pickLane === 'fresh' && metaOf('9003')?.pickLane === null,
    JSON.stringify([...metas.values()].map((m) => m.pickLane)))
  const nowIso = '2026-12-24T03:40:00.000Z'
  const artifactOf = (id: string) => ({
    artifactId: `art-${id}`,
    // 🔴 기계 후보 모양(말투 근거 · 독창성 측정)이 맞아야 적재기가 기계 행을 만든다 — 합성 값
    voice: { provenance: { personaCode: 'P01', sampleCount: 3, bundleDigest: 'b'.repeat(64), sourceDigest: 's'.repeat(64) } },
    review: { machineOutcome: 'adopt', semanticCompletion: { complete: true }, deterministic: { pass: true, failures: [] } },
  })
  const envOf = (id: string) => candidateEnvelope({
    generatedAt: nowIso, ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, stageModels: STAGE_MODEL,
    items: [{
      artifact: artifactOf(id) as never, sourceArticleId: id,
      // 🔴 생성 러너(`micro-seed-auto-draft` 봉투 조립)와 같은 칸 — meta 의 표식을 `pickLaneField` 로 옮긴다
      meta: {
        site: metaOf(id)!.site, sourcePostedAt: metaOf(id)!.sourcePostedAt, sourceListedAt: metaOf(id)!.sourceListedAt,
        sourceCapturedAt: metaOf(id)!.sourceCapturedAt, participationDriver: '',
        ...(metaOf(id)!.pickLane === null ? {} : { pickLane: metaOf(id)!.pickLane! }),
      },
      draft: {
        title: '오늘 저녁 반찬 고민', body: '냉장고를 열어 보니 두부랑 애호박이 남아 있어서 된장찌개를 끓였어요.', safetyVerdict: 'pass',
        originality: measureOriginality('오늘 저녁 반찬 고민\n냉장고를 열어 보니 두부랑 애호박이 남아 있어서 된장찌개를 끓였어요.', '우리 집 이야기\n시험용으로 지은 집안 이야기입니다.'),
        generatedAt: nowIso,
      },
      sourceTitleCopied: false, sourceTitleCheckVersion: 'fixture',
      autoJudge: { ruleVersion: AUTO_JUDGE_RULE_VERSION, promptVersion: 'fixture', model: 'fixture', inputHash: `h-${id}`, provenance: AUTO_PROVENANCE, topic: 'LIFE', tags: [] },
      ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, reviewedAt: nowIso, lifeReview: [],
    }],
  }) as Record<string, unknown>
  const candOf = (id: string) => ((envOf(id).candidates as Record<string, unknown>[])[0])!
  // 🔴 위 봉투 조립은 생성 러너의 그 자리와 같은 칸이어야 한다 — 러너가 표식을 빠뜨리면 여기서 잡는다(검사가 러너보다 강하지 않게)
  const draftSrc = readFileSync(join(ROOT, 'scripts/micro-seed-auto-draft.mts'), 'utf-8')
  check('🔴 생성 러너 봉투 meta 가 표식을 싣는다(`...pickLaneField(a.meta.pickLane)`) · loadMeta 가 상세 행에서 읽는다',
    /participationDriver: a\.meta\.angle,[\s\S]{0,120}\.\.\.pickLaneField\(a\.meta\.pickLane\),\s*\},/.test(draftSrc)
      && /pickLane: pickLaneOf\(r\.pickLane\) \?\? was\?\.pickLane \?\? null,/.test(draftSrc))
  check('🔴 봉투 후보 칸에 표식 · 모르면 칸 없음', candOf('9001').pickLane === 'hot' && candOf('9002').pickLane === 'fresh' && !('pickLane' in candOf('9003')))

  // ─────────────────────────────────────────────────────────
  console.log('\n⑦ ⑧ 적재 후보 → 큐 증거')
  // ─────────────────────────────────────────────────────────
  const profiles: string[] = []
  const queueEvidence = (id: string): Record<string, unknown> | null => {
    const env = envOf(id)
    const c = (env.candidates as Record<string, unknown>[])[0]!
    const pl = buildQueuePayload({
      envelope: env as never, candidate: c as never, autoJudge: c.autoJudge as never,
      review: { semantic: {}, deterministic: { pass: true }, semanticCompletion: { complete: true } }, now: nowIso,
    })
    profiles.push(pl?.profile ?? 'null')
    const gr = (pl?.gateResults ?? null) as Record<string, unknown> | null
    return gr === null ? null : (gr[SOURCE_EVIDENCE_KEY] as Record<string, unknown>)
  }
  const q1 = queueEvidence('9001')
  const q2 = queueEvidence('9002')
  const q3 = queueEvidence('9003')
  check('🔴 기계 큐 행이 만들어진다(적재기 실제 함수 buildQueuePayload · 운영 자동 공급과 같은 profile)',
    q1 !== null && q2 !== null && q3 !== null && profiles.join() === 'machine,machine,machine', profiles.join())
  check('🔴🔴 **화제로 연 글의 큐 gateResults.sourceEvidence.pickLane === "hot"**', q1?.pickLane === 'hot', JSON.stringify(q1?.pickLane))
  check('🔴 최신 순으로 연 글은 fresh · 표식 없는 글은 칸 없음(옛 기록과 같은 모양)',
    q2?.pickLane === 'fresh' && q3 !== null && !('pickLane' in q3), JSON.stringify([q2?.pickLane, q3 === null ? '(없음)' : 'pickLane' in q3]))
  check('🔴 큐 증거가 모양 확인(parseEvidence)을 지난다 — 판 올림 없음', [q1, q2, q3].every((q) => q !== null && parseEvidence(q).ok),
    [q1, q2, q3].map((q) => (q === null ? 'null' : JSON.stringify(parseEvidence(q)))).join(' / '))
  check('적재기 함수(sourceEvidenceOf)도 같은 값', (sourceEvidenceOf(candOf('9001') as never, null) as Record<string, unknown>).pickLane === 'hot')

  // ─────────────────────────────────────────────────────────
  console.log('\n⑨ 증거 칸 모양 — 옛 기록 · 손상')
  // ─────────────────────────────────────────────────────────
  const base = buildSourceEvidence({ postedAt: posted, listedAt: listed, capturedAt: captured, sourceSite: SITE, sourceArticleId: '9001' })
  check('옛 기록(칸 없음) · null · 글자는 통과 · 글자 아닌 값은 손상', parseEvidence(base).ok && parseEvidence({ ...base, pickLane: null }).ok
    && parseEvidence({ ...base, pickLane: 'hot' }).ok && !parseEvidence({ ...base, pickLane: 3 }).ok)
  check('읽는 쪽 — 아는 값만 hot · fresh · 그 밖은 모른다(null)',
    pickLaneOf('hot') === 'hot' && pickLaneOf('fresh') === 'fresh' && pickLaneOf('HOT') === null && pickLaneOf(undefined) === null && pickLaneOf(1) === null)
} finally {
  rmSync(TMP, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} 통과 · ${fail} 실패 (${ROOT === process.cwd() ? '저장소 루트' : process.cwd()})`)
if (fail > 0) process.exit(1)
