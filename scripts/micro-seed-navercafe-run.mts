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
 *    실패는 숨기지 않는다: 하나라도 실패하면 exit 1 이다.
 * 🔴 **읽는 수 = 이 바퀴 공개 자리 × k**(S2 ① · `collect-sources.cycleReadTarget`). 실행기가 이 바퀴 R 을 정해
 *    남은 R 과 아직 안 돈 카페를 env 로 넘기고, 카페가 끝날 때마다 그 카페가 실제로 연 본문(회차 기록 `detailRequests`)만큼 줄인다.
 *    카페 몫과 후보 · 하루 상한으로 자르는 것은 수집기가 목록을 본 뒤 한다.
 * 🔴 **화제 몫도 바퀴가 정한다**(2026-12-24 · HOT-LANE PR-B · 🟣 P-1) — 화제 레인이 켜져 있으면(`SORAN_HOT_LANE=on`) H = ⌈R × h⌉ 를
 *    env 로 넘기고 카페가 연 화제 본문(회차 기록 `hotDetailRequests`)만큼 줄인다 — 읽는 수와 같은 길이다. 화제 자리는 R 안에서 나뉘므로
 *    요청 총량은 그대로다. 꺼져 있거나 그림자면 env 를 넘기지 않는다(수집기가 화제 자리를 쓰지 않는다).
 * 🔴 **사람의 바퀴**(12-14) — 카페 순서와 시작 지연(0~2분)을 KST 날짜 · 시각 씨앗으로 정한다(`lib/navercafe-pacing.mts`).
 *    같은 날 같은 바퀴는 같은 값이라 기록으로 되짚을 수 있다. 바퀴 시작 시각 · 순번을 env 로 넘겨 수집기가
 *    읽기 예산(공급 +15분 앞)을 카페마다 나눈다. Safari 는 세션이 하나라 카페는 한 번에 하나다(앞 카페가 닫은 뒤 다음).
 *
 * 사용법
 *   npx tsx scripts/micro-seed-navercafe-run.mts          계획만
 *   npx tsx scripts/micro-seed-navercafe-run.mts --live   🔴 실제 수집
 */
import { spawnSync } from 'node:child_process'

import {
  COLLECT_SOURCES, overheadPerCycle, detailCeilingPerDay, ACCOUNT_DAILY_REQUESTS, laneOf, listDailyRequestsOf,
  cycleReadTarget, cycleSeatsOf, detailRequestsSince, kstMinuteOf, READ_SEAT_STAGE, READS_PER_SEAT, sourceIdOf,
} from '../src/lib/collect-sources'
import { collapseByRunId, cycleDependencyDown, DEPENDENCY_DOWN_ALERT } from '../src/lib/collect-run-record'
import { CYCLES, cycleIndexAt, cycleLabel } from '../src/lib/cycle-schedule'
import { notifyOncePerDay } from './lib/collect-alert.mjs'
import { HOT_LEFT_ENV, hotLaneModeOf, hotLaneQuota } from './lib/hot-lane-pick'
import { loadEnvLocal } from './lib/micro-seed-time.mjs'
import { readRunRecords } from './lib/collect-run-store.mjs'
import {
  CAFE_COUNT_ENV, CAFE_INDEX_ENV, CAFES_AFTER_ENV, CYCLE_STARTED_AT_ENV, cycleSeedOf, READ_LEFT_ENV, seededRandom, shuffledBy, startOffsetMs,
} from './lib/navercafe-pacing.mjs'

const LIVE = process.argv.slice(2).includes('--live')

console.log(`\n══ 네이버 카페 수집 바퀴 (${LIVE ? '🔴 실제 수집' : 'dry-run · 네트워크 0'}) ══\n`)
console.log(`  바퀴     하루 ${CYCLES.length}회 — ${CYCLES.map((c) => cycleLabel(c.minute)).join(' ')} (cycle-schedule)`)
console.log(`  계정     하루 요청 상한 ${ACCOUNT_DAILY_REQUESTS}건(모든 카페 합)`)
for (const s of COLLECT_SOURCES) {
  const lane = laneOf(s)
  console.log(`  ${s.id.padEnd(13)} ${s.label} · ${lane.boardLabel} · 목록 최대 ${lane.maxListPages}쪽`
    + ` · 계정 하루 ${s.dailyRequests}건(바퀴당 회원 확인 최대 ${overheadPerCycle(s)} · 본문 상한 ${detailCeilingPerDay(s)}/day)`
    + ` · 로그인 없는 창 목록 하루 ${listDailyRequestsOf(s)}건`)
}
console.log(`  읽는 수  바퀴마다 공개 자리 × ${READS_PER_SEAT}(자리 단계 ${READ_SEAT_STAGE}) — `
  + `${CYCLES.map((c, i) => `${cycleLabel(c.minute)} ${cycleSeatsOf(i)}→${cycleReadTarget(i)}`).join(' · ')}`
  + ` · 하루 ${CYCLES.reduce((n, _c, i) => n + cycleReadTarget(i), 0)}편`)

if (!LIVE) {
  console.log('\n🟡 dry-run 이다 — 네트워크 0 · DB 0 · 파일 write 0 · 실제로 돌리려면 --live\n')
  process.exit(0)
}

const cycleStartedAt = Date.now()
const seed = cycleSeedOf(new Date(cycleStartedAt))
const rand = seededRandom(seed)
const order = shuffledBy(COLLECT_SOURCES, rand)
const offset = startOffsetMs(rand)
const cycleIdx = cycleIndexAt(kstMinuteOf(new Date(cycleStartedAt)))
let readLeft = cycleIdx === null ? 0 : cycleReadTarget(cycleIdx)
// 🔴 화제 몫(on 일 때만) — 이 바퀴 R 의 ⌈R × h⌉. 그림자 · off 는 null(env 를 넘기지 않는다)
// 🔴 .env.local 을 실행기도 읽는다(수집기와 같은 로더 · 있는 값은 덮지 않는다) — launchd 는 PATH 만 주므로
//    화제 레인 스위치(SORAN_HOT_LANE)가 여기 닿아야 「몫은 바퀴가 정한다」(P-1)가 성립한다. 자식 수집기는 ...process.env 로 물려받는다.
await loadEnvLocal()
const hotOn = hotLaneModeOf(process.env) === 'on'
let hotLeft = hotOn ? hotLaneQuota(readLeft) : null
console.log(`\n  씨앗 ${seed} (KST) · 순서 ${order.map((s) => s.id).join(' → ')} · 시작 지연 ${Math.round(offset / 1000)}초`
  + ` · 이 바퀴 읽는 수 ${readLeft}(자리 ${cycleIdx === null ? 0 : cycleSeatsOf(cycleIdx)} × ${READS_PER_SEAT})`
  + `${hotLeft === null ? '' : ` · 그 가운데 화제 몫 ${hotLeft}`}`)
await new Promise((r) => setTimeout(r, offset))

const failed: string[] = []
for (const [i, s] of order.entries()) {
  const args = ['tsx', 'scripts/micro-seed-collect-navercafe.mts', `--source=${s.id}`, '--live']
  console.log(`\n── ${s.id} 시작 — npx ${args.join(' ')}`)
  const r = spawnSync('npx', args, {
    stdio: 'inherit',
    env: {
      ...process.env, [CYCLE_STARTED_AT_ENV]: String(cycleStartedAt), [CAFE_INDEX_ENV]: String(i), [CAFE_COUNT_ENV]: String(order.length),
      [READ_LEFT_ENV]: String(readLeft), [CAFES_AFTER_ENV]: order.slice(i + 1).map((x) => x.id).join(','),
      ...(hotLeft === null ? {} : { [HOT_LEFT_ENV]: String(hotLeft) }),
    },
  })
  // 🔴 남은 읽는 수는 그 카페가 **실제로 연** 본문만큼 준다 — 덜 읽은 카페의 몫은 뒤 카페에게 간다(실패한 카페도 연 만큼 뺀다).
  //    카페 순서가 바퀴마다 씨앗으로 섞이므로 그 몫이 한 카페에 쏠리지 않는다. 화제 몫도 같은 길이다(연 화제 본문만큼)
  const spent = detailRequestsSince(collapseByRunId(readRunRecords(sourceIdOf(s.id))), cycleStartedAt)
  readLeft = Math.max(0, readLeft - spent)
  const hotSpent = hotLeft === null ? 0 : detailRequestsSince(collapseByRunId(readRunRecords(sourceIdOf(s.id))), cycleStartedAt, 'hotDetailRequests')
  if (hotLeft !== null) hotLeft = Math.max(0, hotLeft - hotSpent)
  console.log(`  ▸ ${s.id} 본문 ${spent}편 — 이 바퀴 남은 읽는 수 ${readLeft}${hotLeft === null ? '' : ` · 화제 ${hotSpent}편 — 남은 화제 몫 ${hotLeft}`}`)
  if (r.status !== 0) {
    failed.push(s.id)
    console.log(`\n🟡 ${s.id} 실패 (exit ${String(r.status)}) — 다음 카페는 계속한다`)
  }
}

// 🔴 모든 카페가 브라우저를 못 연 바퀴만 알린다(하루 한 번) — 한 곳 실패는 다음 바퀴가 덮는다. 알림은 종료 코드를 바꾸지 않는다
if (failed.length === order.length
  && cycleDependencyDown(order.map((s) => collapseByRunId(readRunRecords(sourceIdOf(s.id)))), cycleStartedAt)) {
  const { key, ...alert } = DEPENDENCY_DOWN_ALERT
  await notifyOncePerDay(key, alert)
}

console.log(`\n▸ 바퀴 끝 — 카페 ${COLLECT_SOURCES.length}곳 중 실패 ${failed.length}곳${failed.length > 0 ? ` (${failed.join(' · ')})` : ''}\n`)
process.exit(failed.length === 0 ? 0 : 1)
