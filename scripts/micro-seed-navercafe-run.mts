#!/usr/bin/env tsx
/**
 * 네이버 카페 수집 바퀴 — 🔴 **원천 목록을 차례로 돈다. 기본은 dry-run**
 *
 * 왜 이 파일이 있는가:
 *   카페마다 launchd job 이 따로 있었고 수집기 잠금은 하나라, 두 카페를 같은 시각에 올리면 뒤쪽이
 *   `LOCK_BUSY` 로 실패했다. 그래서 job 하나(`com.soransoran.navercafe-collect`)가 바퀴 시각
 *   (`cycle-schedule.ts` 의 `CYCLES`)에 떠서 `collect-sources.ts` 의 카페를 **차례로** 부른다.
 *
 * 🔴 카페마다 수집기 프로세스를 새로 띄운다 — 한 카페가 실패(세션 · 차단 · 오류)해도 다음 카페는 돈다.
 *    실패는 숨기지 않는다: 하나라도 실패하면 exit 1 이다. 이 바퀴의 본문 수는 수집기가 목록을 본 뒤 정한다.
 * 🔴 **사람의 바퀴**(12-14) — 카페 순서와 시작 지연(0~2분)을 KST 날짜 · 시각 씨앗으로 정한다(`lib/navercafe-pacing.mts`).
 *    같은 날 같은 바퀴는 같은 값이라 기록으로 되짚을 수 있다. 바퀴 시작 시각 · 순번을 env 로 넘겨 수집기가
 *    읽기 예산(공급 +15분 앞)을 카페마다 나눈다. Safari 는 세션이 하나라 카페는 한 번에 하나다(앞 카페가 닫은 뒤 다음).
 *
 * 사용법
 *   npx tsx scripts/micro-seed-navercafe-run.mts          계획만
 *   npx tsx scripts/micro-seed-navercafe-run.mts --live   🔴 실제 수집
 */
import { spawnSync } from 'node:child_process'

import { COLLECT_SOURCES, overheadPerCycle, detailCeilingPerDay, ACCOUNT_DAILY_REQUESTS, laneOf, listDailyRequestsOf } from '../src/lib/collect-sources'
import { CYCLES, cycleLabel } from '../src/lib/cycle-schedule'
import {
  CAFE_COUNT_ENV, CAFE_INDEX_ENV, CYCLE_STARTED_AT_ENV, cycleSeedOf, seededRandom, shuffledBy, startOffsetMs,
} from './lib/navercafe-pacing.mjs'

const LIVE = process.argv.slice(2).includes('--live')

console.log(`\n══ 네이버 카페 수집 바퀴 (${LIVE ? '🔴 실제 수집' : 'dry-run · 네트워크 0'}) ══\n`)
console.log(`  바퀴     하루 ${CYCLES.length}회 — ${CYCLES.map((c) => cycleLabel(c.minute)).join(' ')} (cycle-schedule)`)
console.log(`  계정     하루 요청 상한 ${ACCOUNT_DAILY_REQUESTS}건(모든 카페 합)`)
for (const s of COLLECT_SOURCES) {
  const lane = laneOf(s)
  console.log(`  ${s.id.padEnd(13)} ${s.label} · ${lane.boardLabel} · ${lane.selection} · 목록 최대 ${lane.maxListPages}쪽`
    + ` · 계정 하루 ${s.dailyRequests}건(바퀴당 회원 확인${lane.listOnAccount ? '·목록' : ''} 최대 ${overheadPerCycle(s)} · 본문 상한 ${detailCeilingPerDay(s)}/day)`
    + `${lane.listOnAccount ? '' : ` · 로그인 없는 창 목록 하루 ${listDailyRequestsOf(s)}건`}`)
}

if (!LIVE) {
  console.log('\n🟡 dry-run 이다 — 네트워크 0 · DB 0 · 파일 write 0 · 실제로 돌리려면 --live\n')
  process.exit(0)
}

const cycleStartedAt = Date.now()
const seed = cycleSeedOf(new Date(cycleStartedAt))
const rand = seededRandom(seed)
const order = shuffledBy(COLLECT_SOURCES, rand)
const offset = startOffsetMs(rand)
console.log(`\n  씨앗 ${seed} (KST) · 순서 ${order.map((s) => s.id).join(' → ')} · 시작 지연 ${Math.round(offset / 1000)}초`)
await new Promise((r) => setTimeout(r, offset))

const failed: string[] = []
for (const [i, s] of order.entries()) {
  const args = ['tsx', 'scripts/micro-seed-collect-navercafe.mts', `--source=${s.id}`, '--live']
  console.log(`\n── ${s.id} 시작 — npx ${args.join(' ')}`)
  const r = spawnSync('npx', args, {
    stdio: 'inherit',
    env: { ...process.env, [CYCLE_STARTED_AT_ENV]: String(cycleStartedAt), [CAFE_INDEX_ENV]: String(i), [CAFE_COUNT_ENV]: String(order.length) },
  })
  if (r.status !== 0) {
    failed.push(s.id)
    console.log(`\n🟡 ${s.id} 실패 (exit ${String(r.status)}) — 다음 카페는 계속한다`)
  }
}

console.log(`\n▸ 바퀴 끝 — 카페 ${COLLECT_SOURCES.length}곳 중 실패 ${failed.length}곳${failed.length > 0 ? ` (${failed.join(' · ')})` : ''}\n`)
process.exit(failed.length === 0 ? 0 : 1)
