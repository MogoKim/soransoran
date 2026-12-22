#!/usr/bin/env tsx
/**
 * 리듬 **재생** — 🔴 DB · 네트워크 · provider 0 · 순수 재생 (리듬 3판 W3 · 3판 §6 조건 2)
 *
 *   npm run ops:rhythm-replay -- --input=<json> [--deploy-at=<KST ISO>] [--deploy-compare=<YYYY-MM-DD>] [--tick-cap=N] [--json]
 *
 * 입력 JSON 은 메인이 운영에서 읽기 전용으로 뽑아 준다(모양은 아래 · `--help`). 모르는 모양이면 멈춘다.
 * 글마다 새 계획(`threadSizeOf` · `threadPlanOf`)을 세우고 러너를 흉내 내(`scripts/lib/rhythm-replay`) 관측 명령(`ops:rhythm`)과
 * 같은 집계(`rhythmMetricsOf`)로 「실제(입력의 댓글)」와 「재생(새 계획)」을 나란히 낸다.
 *
 *   --deploy-at=2026-12-19T22:44       전환 밤 — 그 시각 전 공개 글은 그때까지의 실제 Persona 댓글을 두고 그 시각부터 새 계획으로 잇는다.
 *                                     그 밤 23시~05시의 시간대별 댓글 · 새벽(01:00~04:59) 수 · 「지난 자리」 수
 *   --deploy-compare=2026-12-19        같은 밤을 배포 22:44 · 23:20 · 23:50 으로 한 번에 비교
 *   --tick-cap=10                      회차 전체 상한(운영 profile 의 runMax · 기본 10)
 *
 * 🔴 넣지 않은 것: 사람 제약(카드 하루 · 주간 상한 · 같은 사람 반복 · 활동 시간) · 관문 막힘 · 생성 실패 · 실회원에게 답하는 자리 · 회차 소요.
 * 🔴 시계: 입력의 시각만 쓴다(`Date.now()` 0). 같은 입력 → 같은 출력.
 *
 * 입력 모양:
 * {
 *   "posts": [
 *     {
 *       "id": "<글 id>",
 *       "publishedAtMs": <공개 시각 UTC ms — 운영은 publishAt ?? createdAt>,
 *       "sourceComments": <원천 댓글 수(0 이상 정수) | null(모름)>,
 *       "authorKind": "persona" | "member" | "operator",
 *       "comments": [
 *         { "atMs": <UTC ms>, "origin": "PERSONA" | "MEMBER" | "GUEST", "seat": "<자리 이름 — 없어도 된다>" }
 *       ]
 *     }
 *   ]
 * }
 * (정본 문자열은 `REPLAY_INPUT_SHAPE` — `--help` 가 그것을 찍는다)
 */
import { readFileSync } from 'node:fs'

import { HOUR_MS, MIN_MS, kstDayRangeOf, kstStampOf, metricsLines, rhythmMetricsOf } from '../lib/rhythm-metrics.mjs'
import {
  DEPLOY_COMPARE_KST, REPLAY_INPUT_SHAPE, REPLAY_TICK_CAP_DEFAULT, ReplayInputError, actualRhythmInputOf, actualSeatTally,
  nightStartOf, nightSummaryLines, nightSummaryOf, parseKstIso, parseReplayInput, replayOf, replayRhythmInputOf,
  replayRunnerOf, replaySeatTally, type NightSummary, type ReplayInput,
} from '../lib/rhythm-replay.mjs'

const HELP = `사용: npm run ops:rhythm-replay -- --input=<json> [--deploy-at=<KST ISO>] [--deploy-compare=<YYYY-MM-DD>] [--tick-cap=N] [--json]
  DB · 네트워크 0. 입력의 글에 새 계획을 세우고 러너를 흉내 내 「실제」와 「재생」을 나란히 낸다.
  --deploy-at       전환 밤(그 시각 전 실제 댓글 보존 · 그 시각부터 새 계획) · 예 2026-12-19T22:44 (KST)
  --deploy-compare  그 날짜 밤을 배포 ${DEPLOY_COMPARE_KST.join(' · ')} 로 비교
  --tick-cap        회차 전체 상한(기본 ${REPLAY_TICK_CAP_DEFAULT})
  넣지 않은 것: 사람 제약(카드 상한 · 같은 사람 반복 · 활동 시간) · 관문 막힘 · 생성 실패 · 실회원에게 답하는 자리.

입력 모양:
${REPLAY_INPUT_SHAPE}`

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0) }
const valueOf = (k: string): string | undefined => argv.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1)
const KNOWN = ['--input', '--deploy-at', '--deploy-compare', '--tick-cap']
const bad = argv.filter((a) => a !== '--json' && !KNOWN.some((k) => a.startsWith(`${k}=`)))
const stop = (msg: string): never => { console.error(`🔴 ${msg}\n\n${HELP}`); process.exit(2) }
if (bad.length > 0) stop(`모르는 인자 ${bad.join(' ')}`)
const inputPath = valueOf('--input') ?? stop('--input=<json> 이 필요하다')
const deployAtRaw = valueOf('--deploy-at')
const deployAtMs = deployAtRaw === undefined ? null : (parseKstIso(deployAtRaw) ?? stop(`--deploy-at 모양이 틀렸다(KST YYYY-MM-DDTHH:MM) — "${deployAtRaw}"`))
const compareRaw = valueOf('--deploy-compare')
const compareDay = compareRaw === undefined ? null : (kstDayRangeOf(compareRaw) ?? stop(`--deploy-compare 모양이 틀렸다(YYYY-MM-DD) — "${compareRaw}"`))
const capRaw = valueOf('--tick-cap')
const tickCap = capRaw === undefined ? REPLAY_TICK_CAP_DEFAULT : (/^[1-9]\d*$/.test(capRaw) ? Number(capRaw) : stop(`--tick-cap 은 1 이상 정수다 — "${capRaw}"`))
const JSON_OUT = argv.includes('--json')

let input: ReplayInput
try {
  input = parseReplayInput(JSON.parse(readFileSync(inputPath, 'utf-8')) as unknown)
} catch (e) {
  if (e instanceof ReplayInputError) stop(e.message)
  stop(`입력을 읽지 못했다 — ${e instanceof Error ? e.name : 'unknown'}`)
}
const runner = replayRunnerOf(tickCap)

const actual = rhythmMetricsOf(actualRhythmInputOf(input!))
const fresh = replayOf(input!, { deployAtMs: null, runner })
const replay = rhythmMetricsOf(replayRhythmInputOf(input!, fresh))

/** 전환 밤 — 실제 · 전부 새 계획 · 배포 시각마다 */
const nightRows = (nightStartMs: number, deployTimes: readonly number[]): NightSummary[] => {
  const actualMs = input!.posts.flatMap((p) => p.comments.filter((c) => c.origin === 'PERSONA').map((c) => c.atMs))
  return [
    nightSummaryOf('실제(입력)', actualMs, nightStartMs),
    nightSummaryOf('전부 새 계획(배포 없음)', fresh.emits, nightStartMs),
    ...deployTimes.map((d) => nightSummaryOf(`배포 ${kstStampOf(d).slice(11)}`, replayOf(input!, { deployAtMs: d, runner }).emits, nightStartMs)),
  ]
}
const transitions: { title: string; rows: NightSummary[] }[] = []
if (deployAtMs !== null) {
  transitions.push({ title: `전환 밤 — 배포 ${kstStampOf(deployAtMs)} KST`, rows: nightRows(nightStartOf(deployAtMs), [deployAtMs]) })
}
if (compareDay !== null) {
  const times = DEPLOY_COMPARE_KST.map((hm) => compareDay.fromMs + Number(hm.slice(0, 2)) * HOUR_MS + Number(hm.slice(3)) * MIN_MS)
  transitions.push({ title: `전환 밤 비교 — ${compareRaw} 밤`, rows: nightRows(compareDay.fromMs + 23 * HOUR_MS, times) })
}

const kinds = input!.posts.reduce((m, p) => m.set(p.authorKind, (m.get(p.authorKind) ?? 0) + 1), new Map<string, number>())
const unknownSource = input!.posts.filter((p) => p.authorKind === 'persona' && p.sourceComments === null).length
const notIncluded = '사람 제약(카드 하루 · 주간 상한 · 같은 사람 반복 · 활동 시간) · 관문 막힘 · 생성 실패 · 실회원에게 답하는 자리 · 회차 소요'

if (JSON_OUT) {
  console.log(JSON.stringify({
    runner: { tickMinutes: runner.tickMs / MIN_MS, phaseMinute: runner.phaseMs / MIN_MS, tickCap: runner.tickCap },
    notIncluded, posts: Object.fromEntries(kinds), personaSourceUnknown: unknownSource,
    actual, replay, replayTicks: fresh.ticks, replayCapHitTicks: fresh.capHitTicks,
    seats: { actual: actualSeatTally(input!), replay: replaySeatTally(fresh) },
    transitions,
  }, null, 2))
  process.exit(0)
}
const out: string[] = []
out.push(`== 리듬 재생 · 입력 글 ${input!.posts.length}편(${[...kinds].map(([k, n]) => `${k} ${n}`).join(' · ')}) · Persona 글 중 원천 수 모름 ${unknownSource}편(계획 1)`)
out.push(`   러너 흉내 — 회차 매시 :${String(runner.phaseMs / MIN_MS).padStart(2, '0')} 부터 ${runner.tickMs / MIN_MS}분마다 · 회차 상한 ${runner.tickCap} · 글당 회차 1건 · 첫 댓글은 공개 뒤 3~9분(글 id 씨앗 · 회차 밖)`)
out.push(`   🔴 넣지 않았다: ${notIncluded}`)
out.push(`   재생 회차 ${fresh.ticks}번 · 상한에 걸린 회차 ${fresh.capHitTicks}번`)
out.push('   글 단위 지표는 Persona 글만 · 시간대 지표는 입력 글 전부의 Persona 댓글(날짜를 가르지 않는다) · 모든 글을 닫힌 글로 잰다')
const a = metricsLines(actual, '실제')
const r = metricsLines(replay, '재생')
a.forEach((line, i) => { out.push(line, r[i]!) })
out.push(`자리 [실제 · 입력 seat 칸] ${actualSeatTally(input!).map((x) => `${x.seat} ${x.count}`).join(' · ') || '—'}`)
out.push(`자리 [재생 · 새 계획]      ${replaySeatTally(fresh).map((x) => `${x.seat} ${x.count}`).join(' · ') || '—'}`)
for (const t of transitions) out.push('', `${t.title} (23:00 부터 일곱 시간 · 「지난 자리」 = 목표 시각이 배포 전인데 배포 뒤에 나간 자리)`, ...nightSummaryLines(t.rows))
console.log(out.join('\n'))
