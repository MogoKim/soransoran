#!/usr/bin/env tsx
/**
 * 🔴 **「고르는 한 줄」 모으기(M2 · M3) 행동 0 증명 — 옛 코드 · 새 코드를 같은 입력으로 돌려 결과 diff 0 을 본다** (2026-12-12)
 *
 *   npx tsx scripts/pick-line-m-parity.mts [--base=origin/main] [--seed=1212]
 *
 *   무엇을 모았나:
 *     M2 자격 시계 하나(`ELIGIBILITY_WINDOW_MS` · `withinEligibilityWindow`) — 판정 · 이월 셈 · 이월 기한 · 큐 읽기 범위
 *     M3 정렬 하나(`sortBySourceRank` · `rankSignalOf`) — 발행 계획 · 공급 묶음(JIT · 옛 판) · v1 관측 · replay 참고 줄
 *
 *   어떻게 보나:
 *     ① `--base` 의 `src` · `scripts` 를 OS 임시 폴더에 풀고(`git archive`) 이 파일을 그 안에 넣는다.
 *     ② 같은 씨앗으로 **같은 입력**을 두 트리에서 만든다 — 이 파일의 `--probe` 모드가 그 트리의 코드를 상대 경로로 부른다.
 *        두 트리에 다 있는 함수만 부른다(새 이름 0). 별칭(`@/`)이 새 트리로 새지 않게 프로세스를 나눠 cwd 를 그 트리로 둔다.
 *     ③ 두 출력(JSON)을 줄마다 견준다. 한 줄이라도 다르면 exit 1.
 *
 *   입력 모양(최근 운영과 같은 꼴 · 원문 0): 원천 4곳 · 게시 0~80h 전(대부분 6h 안) · 날짜만 아는 원문 20% · 수집 = 게시 뒤 3분~3h ·
 *   반응 관측 90% · 정규화 표본 85% · 참여 동력 95% · 한도 경계(정확히 6h · 72h ± 1ms) · KST 하루 20분 틱 72개.
 *
 *   🔴 DB · 네트워크 · provider · env 0. 파일 write 는 OS 임시 폴더뿐이다(끝나면 지운다).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (k: string): string | null => {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`))
  return a === undefined ? null : a.slice(k.length + 3)
}
const SEED = Number(arg('seed') ?? '1212')
const H = 3_600_000

/** 결정적 의사 난수 — 같은 seed 면 같은 벌 */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

// ─────────────────────────────────────────────────────────
// probe — 그 트리의 코드를 부른다 (cwd = 그 트리)
// ─────────────────────────────────────────────────────────

async function probe(): Promise<void> {
  const rel = await import('../src/lib/source-slot-release')
  const fill = await import('../src/lib/supply-fill-retry')
  const cand = await import('../src/lib/supply-candidates')
  const ws = await import('../src/lib/supply-workset')
  const v1 = await import('../src/lib/supply-selection-trace-v1')
  const stock = await import('./lib/publishable-stock.mjs')
  const fake = await import('./lib/fake-source-evidence.mjs')
  const { mergeJudgeRows, PROVEN_LANES, SEED_AXIS } = await import('../src/lib/micro-seed-auto-judge')
  const RAW_AXIS = ws.STORED_RAW_AXIS
  const { currentQualityContract } = await import('../src/lib/quality-contract')

  const r = rng(SEED)
  const out: Record<string, unknown> = {}
  const BASE = Date.parse('2026-12-10T15:00:00.000Z') // 2026-12-11 00:00 KST
  const ticks = Array.from({ length: 72 }, (_, k) => new Date(BASE + k * 20 * 60_000))
  const SITES = ['navercafe:pa', 'navercafe:pb', 'navercafe:pc', 'navercafe:pd']
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  /** 대부분 6h 안 · 꼬리는 80h 까지 */
  const postedAgeH = (): number => (r() < 0.75 ? r() * 6 : r() < 0.8 ? 6 + r() * 24 : 30 + r() * 50)
  const kstDay = (ms: number): string => new Date(ms + 9 * H).toISOString().slice(0, 10)

  /** 운영 모양 원문 증거 하나 — 날짜만 아는 원문 20% · 반응 · 표본 · 동력 결손 섞음 */
  const evidenceAt = (now: number, id: string, site: string) => {
    const posted = now - postedAgeH() * H
    const captured = Math.min(now - 60_000, posted + (0.05 + r() * 2.95) * H)
    const dayOnly = r() < 0.2
    const base = fake.fakeSourceEvidence(new Date(now), {
      site, id, commentsPct: Math.round(r() * 100) / 100, postedAt: new Date(posted), capturedAt: new Date(Math.max(captured, posted)),
    })
    let ev = base
    if (dayOnly) {
      const w = rel.postedWindowOfKstDay(kstDay(posted))!
      ev = {
        ...ev, postedAt: null, postedWindow: w,
        sourceStats: {
          ...ev.sourceStats!, method: rel.SOURCE_STATS_METHOD_DAY, bucket: rel.SAME_DAY_RUN_BUCKET,
          postedDay: kstDay(posted), observedAt: ev.response!.observedAt!,
        },
      }
    }
    if (r() < 0.1) ev = { ...ev, response: null }
    if (r() < 0.15) ev = { ...ev, sourceStats: { ...ev.sourceStats!, n: 0 } }
    if (r() < 0.05) ev = { ...ev, participationDriver: null }
    return ev
  }

  // ① 슬롯 판정 — 무작위 + 한도 경계
  {
    const rows: unknown[] = []
    for (let k = 0; k < 1500; k += 1) {
      const now = pick(ticks).getTime()
      const ev = evidenceAt(now, `j${k}`, pick(SITES))
      for (const dh of [0, 0.5, 1, 2, 4, 6, 8]) {
        const slotAt = new Date(now + dh * H)
        rows.push(rel.judgeSlotRelease({ evidence: ev, slotAt, now: new Date(now), hardGates: { ok: true, codes: [] }, assignment: 'pending', tieBreak: `j${k}` }))
        rows.push(rel.judgeSlotRelease({ evidence: ev, slotAt, now: new Date(now), hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: `j${k}` }))
      }
    }
    // 정확한 경계 — 수집 뒤 6h ± 1ms · 게시 72h ± 1ms
    const t0 = BASE + 30 * H
    for (const capAgo of [6 * H - 1, 6 * H, 6 * H + 1]) {
      for (const postAgo of [capAgo + 60_000, 72 * H - 1, 72 * H, 72 * H + 1]) {
        const ev = fake.fakeSourceEvidence(new Date(t0), { postedAt: new Date(t0 - postAgo), capturedAt: new Date(t0 - capAgo) })
        rows.push(rel.judgeSlotRelease({ evidence: ev, slotAt: new Date(t0), now: new Date(t0), hardGates: { ok: true, codes: [] }, assignment: { ok: true }, tieBreak: 'edge' }))
      }
    }
    out.judge = rows
  }

  // ② 이월 — 셈 · 고르기 · 기한
  {
    const files = []
    const runs = []
    const now = BASE + 20 * H
    for (let k = 0; k < 40; k += 1) {
      const t = now - r() * 9 * H
      const runId = new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
      const name = `auto-draft-${runId}.candidates.json`
      const sources = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => ({
        sourceSite: pick(SITES), sourceArticleId: `c${k}-${i}`,
        capturedAt: r() < 0.1 ? null : new Date(t - r() * 3 * H).toISOString(),
      }))
      files.push({ name, envelope: { provenance: 'x' }, candidateCount: sources.length, sources })
      runs.push({
        runId, stages: [{ stage: 'draft', status: r() < 0.9 ? 'ok' : 'failed' }],
        fill: r() < 0.6 ? { report: { files: [{ name, cut: Math.floor(r() * 4) }] } } : undefined,
      })
    }
    const sel = fill.selectCarryOver({ files: files as never, runs: runs as never, currentRunId: 'none', nowMs: now })
    out.carrySelect = { picked: sel.picked, rejected: sel.rejected.map((x) => ({ name: x.name, code: x.code === 'CONTRACT' ? 'CONTRACT' : x.code })) }
    const loadable: number[] = []
    for (const f of files) {
      for (const dh of [0, 1, 3, 5.99, 6, 6.01, 8]) {
        loadable.push(fill.carryLoadableAt({ cut: Math.floor(r() * 4), sources: f.sources }, now, now + dh * H))
      }
    }
    out.carryLoadable = loadable
    out.carriedForSlots = Array.from({ length: 50 }, () => fill.carriedForSlots(
      sel.picked, Array.from({ length: Math.floor(r() * 5) }, () => new Date(now + r() * 7 * H)), now))
    out.carryLookbackMs = fill.CARRY_OVER_LOOKBACK_MS
    out.queueReadFrom = ticks.map((t) => stock.queueReadFromOf(t).toISOString())
  }

  // ③ 발행 계획 순서 — prepareCandidates (판정 → 정본 정렬 → 매칭)
  {
    const plans: unknown[] = []
    for (const at of ticks.filter((_, i) => i % 3 === 0)) {
      const cands = Array.from({ length: 30 }, (_, k) => {
        const id = `q${at.getTime()}-${k}`
        const ev = evidenceAt(at.getTime() - r() * 0.5 * H, id, pick(SITES))
        // 수집 시각 동률을 일부러 만든다 — 결정적 열쇠가 가른다
        const tie = r() < 0.2 ? { ...ev, capturedAt: new Date(at.getTime() - 2 * H).toISOString() } : ev
        return {
          queueId: id, title: 't', body: 'b', gateVerdict: 'PASS', createdAt: k, assignedPersonaCode: null,
          gateResults: { [rel.SOURCE_EVIDENCE_KEY]: tie }, voice: null, profile: 'machine' as const,
        }
      })
      const p = cand.prepareCandidates({ candidates: cands as never, personas: [], at })
      plans.push({ auto: p.auto.map((d) => d.queueId), held: p.held, verdicts: [...p.verdicts.entries()] })
    }
    out.prepare = plans
  }

  // ④ 공급 묶음 — JIT(운영) · 옛 판(v2) 둘 다
  {
    const QUALITY = currentQualityContract()
    const ROW = (id: string, site: string, now: number) => {
      const [input] = mergeJudgeRows([{
        kind: 'detail',
        row: {
          sourceSite: site, sourceArticleId: id, title: '오늘 있었던 우리 집 이야기',
          bodyHead: '본문 머리 일부입니다. 사람들이 반응한 이야기입니다.',
          commentCount: 10, axis: r() < 0.8 ? SEED_AXIS : RAW_AXIS, access: 'ok', safetyVerdict: 'pass',
          lane: PROVEN_LANES[0] ?? '', assetAxes: '', safetyReasons: '', bodyLength: 300, qualityFlags: [],
        },
      }])
      const ev = evidenceAt(now, id, site)
      const tie = r() < 0.2 ? { ...ev, capturedAt: new Date(now - 2 * H).toISOString() } : ev
      return { sourceArticleId: id, sourceSite: site, commentCount: 10, sourcePostedAt: '', sourceListedAt: '', input: input!, evidence: tie }
    }
    const runs: unknown[] = []
    for (const at of ticks.filter((_, i) => i % 6 === 0)) {
      const now = at.getTime()
      const rows = Array.from({ length: 40 }, (_, k) => ROW(`w${now}-${k}`, pick(SITES), now))
      const slots = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, k) => new Date(now + (k + 1) * 20 * 60_000))
      const releaseOf = (row: (typeof rows)[number]) => {
        const d = slots.find((x) => ws.preGenerationRelease(row as never, x, at).verdict === 'eligible')
        return ws.preGenerationRelease(row as never, d ?? slots[0]!, at)
      }
      const attempted = new Map(rows.filter(() => r() < 0.2).map((row) => {
        const key = ws.sourceIdentityOf(row.sourceSite, row.sourceArticleId)!
        return [key, { sourceKey: key, sourceArticleId: row.sourceArticleId, atMs: now - r() * 5 * H, stage: 'judge' as const, state: 'retryable' as const }]
      }))
      const common = {
        rows: rows as never, humanDecided: ws.EMPTY_HUMAN_DECISIONS, queuePending: new Set<string>(), queuedSources: ws.EMPTY_SOURCE_KEYS,
        carriedOver: ws.EMPTY_SOURCE_KEYS, concluded: new Set<string>(), attempted, releaseOf: releaseOf as never,
        limit: 1 + Math.floor(r() * 8), runId: 'parity', takenAt: at,
      }
      const cap = 1 + Math.floor(r() * 8)
      const jit = ws.selectWorkset({ ...common, jit: { slots, now: at, cap, qualityContract: QUALITY, retryMode: 'normal' } })
      const old = ws.selectWorkset(common)
      runs.push({
        jit: { workset: jit.workset, picked: jit.picked.map((x) => x.sourceArticleId), dropped: jit.dropped, deferred: jit.deferred },
        v2: { workset: old.workset, picked: old.picked.map((x) => x.sourceArticleId), dropped: old.dropped, deferred: old.deferred },
      })
    }
    out.workset = runs
  }

  // ⑤ 정본 정렬 · v1 관측 그림자
  {
    const sigs = Array.from({ length: 300 }, (_, i) => ({ latestAtMs: r() < 0.1 ? null : BASE + Math.floor(r() * 30) * 60_000, tieBreak: `k${Math.floor(r() * 50)}-${i}` }))
    out.sort = rel.sortBySourceRank(sigs, (x) => x).map((x) => x.tieBreak)
    const v1c = Array.from({ length: 200 }, (_, i) => ({
      sourceHash: `${Math.floor(r() * 1e6)}`.padStart(6, '0'), source: pick(SITES), axis: 'seed', retry: false, retryTier: null, retryWaitedH: null,
      slotAgesH: null, lastValidSlot: null, assignedSlot: null, edfRound: null, edf: r() < 0.1 ? 'NOT_REACHED' : 'ASSIGNED', selectStep: null,
      rank: { commentsPct: pick([0.1, 0.5, 0.9, null]), viewsPct: pick([0.2, 0.6]), ageAtSlotH: r() * 10, velocity: null },
      sourceAgeH: r() * 10, freshnessBand: pick(['<3h', '3-6h', null]), selected: false, position: null, reason: 'SELECTED',
      menopauseCore: r() < 0.3, wgangSource: r() < 0.3, i,
    }))
    out.v1Shadow = v1.shadowOfV1(v1c as never)
  }

  process.stdout.write(JSON.stringify(out))
}

// ─────────────────────────────────────────────────────────
// main — 두 트리를 돌리고 견준다
// ─────────────────────────────────────────────────────────

function main(): void {
  const base = arg('base') ?? 'origin/main'
  const here = join(dirname(fileURLToPath(import.meta.url)), '..')
  const self = fileURLToPath(import.meta.url)
  const tmp = mkdtempSync(join(tmpdir(), 'pick-line-m-parity-'))
  try {
    const sha = execFileSync('git', ['rev-parse', base], { cwd: here, encoding: 'utf-8' }).trim()
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: here, encoding: 'utf-8' }).trim()
    execFileSync('sh', ['-c', `git archive --format=tar ${sha} src scripts package.json tsconfig.json | tar -x -C "${tmp}"`], { cwd: here })
    symlinkSync(join(here, 'node_modules'), join(tmp, 'node_modules'))
    mkdirSync(join(tmp, 'scripts'), { recursive: true })
    copyFileSync(self, join(tmp, 'scripts', 'pick-line-m-parity.mts'))
    const runIn = (cwd: string): string => {
      const r = spawnSync('npx', ['tsx', 'scripts/pick-line-m-parity.mts', '--probe', `--seed=${SEED}`], {
        cwd, encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, TSX_TSCONFIG_PATH: '' },
      })
      if (r.status !== 0) throw new Error(`probe 실패 (${cwd}): ${(r.stderr ?? '').slice(0, 2000)}`)
      return r.stdout
    }
    console.log(`\n「고르는 한 줄」 모으기 행동 0 — 옛 ${sha.slice(0, 8)} · 새 ${head.slice(0, 8)}(작업 트리) · seed ${SEED}`)
    const oldOut = JSON.parse(runIn(tmp)) as Record<string, unknown>
    const newOut = JSON.parse(runIn(here)) as Record<string, unknown>
    let diffs = 0
    for (const k of Object.keys({ ...oldOut, ...newOut })) {
      const a = JSON.stringify(oldOut[k])
      const b = JSON.stringify(newOut[k])
      const n = Array.isArray(oldOut[k]) ? (oldOut[k] as unknown[]).length : 1
      if (a === b) console.log(`  ✅ ${k.padEnd(16)} 같다 (${n}건 · ${a.length}자)`)
      else {
        diffs += 1
        let i = 0
        while (i < a.length && a[i] === b[i]) i += 1
        console.log(`  🔴 ${k.padEnd(16)} 다르다 — @${i}: 옛 「${a.slice(i, i + 120)}」 · 새 「${b.slice(i, i + 120)}」`)
      }
    }
    console.log(diffs === 0 ? '\n✅ diff 0 — 모으기는 행동을 바꾸지 않았다' : `\n🔴 diff ${diffs}칸`)
    process.exitCode = diffs === 0 ? 0 : 1
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (process.argv.includes('--probe')) await probe()
else main()
