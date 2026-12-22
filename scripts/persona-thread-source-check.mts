#!/usr/bin/env tsx
/**
 * 대화 계획의 크기 · 시각(리듬 3판 S2 · S3 · 2026-12-17) 검사 — 🔴 DB · provider · 네트워크 · env 파일 없음 (옛 `persona-thread-hot-check`)
 *
 *   npx tsx scripts/persona-thread-source-check.mts
 *
 * 무엇을 잠그나
 *   ① 숫자 · 크기 — 계획 최대 12 · 구조 상한 20(다른 값) · 숫자 파일 import 0 · 분포 표 합 1 · 크기 식
 *      (같은 글 id → 같은 크기 · 원천 수의 크기를 따르지 않는다 · 1만 글 id 분포 = 표 ±2%p · 평균 5~5.6 · 최대 12 · 실회원 3 · 모름 · 손상 1)
 *   ② 계획 — 계획 크기 = 크기 식 · 자리 = 크기 − 1 · 결정적(같은 글 → 같은 시각) · 자리 시각 ≤ 공개 + 8시간 − 틱 2개 ·
 *      23시 공개 글의 새벽(1~5시) 자리 ≤ 12% · 13시 공개 글의 2시간 안 자리 60~75% · 자리 시각 오름차순 ·
 *      시계 = 존재 곡선 표를 낮 평균 1 로 맞춘 24칸(새벽 평균 = 낮의 1/12~1/8)
 *   ③ 판독 — 반복 관측 최댓값 → 목록 관측 → 모름(null) · 조회수 · 상대 위치로 대신하지 않는다 · 손상 · 증거 없음 → null
 *   ④ 연결 — 러너 · 발행 트랜잭션 · 단계 증거가 같은 조회 · 같은 판독을 실제로 부른다(옛 `sameRead` 그대로 옮김)
 *   ⑤ 증거 — 글당 댓글 통과선 = 계획 달성률(Σ실제 ÷ Σ계획) ≥ countRatio · 미달은 큰 계획 글에서 보인다 ·
 *      구조 상한 20 을 읽는 감사(`FOLLOWUP_OVER_TOTAL`)는 12 로 바뀌지 않았다
 *
 * 🔴 변이 시험(`persona-thread-source-mutation.mts`)이 `THREAD_TARGET_MODULE` · `THREAD_PLAN_MODULE` · `THREAD_SOURCE_MODULE` 로
 *    변이 사본을 주입한다. 그래서 세 모듈은 동적으로 읽는다.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type * as TargetModule from '../src/lib/persona-thread-target'
import type * as PlanModule from '../src/lib/persona-thread-plan'
import type * as SourceModule from '../src/lib/persona-thread-source'
import { judgeConversationAudit, judgeEvidenceForTarget, type EvidencePost, type StageEvidenceFacts } from '../src/lib/stage-evidence'
import { LADDER_RULE } from '../src/lib/ladder-table'
import { DECISION_WRITER } from '../src/lib/stage-decision-contract'
import { SOURCE_EVIDENCE_KEY } from '../src/lib/source-slot-release'
import { fakeSourceEvidence } from './lib/fake-source-evidence.mjs'
import { PRESENCE_DAWN_HOURS, PRESENCE_DAY_HOURS, communityPresenceAt } from '../src/lib/persona-presence-table'

const here = dirname(fileURLToPath(import.meta.url))
const lib = join(here, '../src/lib')
const targetPath = process.env.THREAD_TARGET_MODULE ?? join(lib, 'persona-thread-target.ts')
const T = (await import(targetPath)) as typeof TargetModule
const PL = (await import(process.env.THREAD_PLAN_MODULE ?? join(lib, 'persona-thread-plan.ts'))) as typeof PlanModule
const S = (await import(process.env.THREAD_SOURCE_MODULE ?? join(lib, 'persona-thread-source.ts'))) as typeof SourceModule

let failures = 0
const lines: string[] = []
const check = (name: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  lines.push(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const MIN = 60_000

// ═════════ ① 숫자 · 크기 식 ═════════
{
  const src = readFileSync(targetPath, 'utf-8').split('\n')
  check('① 🔴 숫자 파일 import 0 — 고객·운영 화면 번들이 `persona-target-rules` 를 거쳐 읽는다',
    src.length > 10 && !src.some((l) => /^\s*import\s/.test(l) || /\brequire\(/.test(l)))
  check('① 🔴 계획 최대 12 · 구조 상한 20 — 다른 이름 · 다른 값(구조 상한은 실회원 답 자리 · 감사 · 사람 승인 발행이 읽는다)',
    T.THREAD_PLAN_MAX === 12 && T.THREAD_SIZE_CAP === 20, `계획 최대 ${T.THREAD_PLAN_MAX} · 구조 상한 ${T.THREAD_SIZE_CAP}`)
  const shares = T.THREAD_SIZE_SHARE
  check('① 🔴 분포 표 — 1~계획 최대 한 칸씩 · 몫 합 1',
    shares.length === T.THREAD_PLAN_MAX && shares.every(([n, w], i) => n === i + 1 && w > 0)
    && Math.abs(shares.reduce((a, [, w]) => a + w, 0) - 1) < 1e-9)
  const ids = Array.from({ length: 10_000 }, (_, i) => `size-${i}`)
  check('① 🔴 반례 ① 같은 글 id → 늘 같은 크기', ids.slice(0, 500).every((id) => PL.threadSizeOf(id, 0) === PL.threadSizeOf(id, 0)))
  // 원천 0 도 크기 = 분포에서 뽑은 값 그대로
  const drawn = ids.map((id) => PL.threadSizeOf(id, 0))
  const off = shares.flatMap(([n, w]) => {
    const got = drawn.filter((x) => x === n).length / drawn.length
    return Math.abs(got - w) <= 0.02 ? [] : [`${n}: ${(got * 100).toFixed(1)}% · 표 ${(w * 100).toFixed(0)}%`]
  })
  const mean = drawn.reduce((a, b) => a + b, 0) / drawn.length
  const sorted = [...drawn].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]!
  const oneShare = drawn.filter((x) => x === 1).length / drawn.length
  check('① 🔴 반례 ② 1만 글 id — 크기 분포가 표 ±2%p · 평균 5~5.6 · 최대 12',
    off.length === 0 && mean >= 5 && mean <= 5.6 && Math.max(...drawn) === T.THREAD_PLAN_MAX && Math.min(...drawn) === 1,
    `평균 ${mean.toFixed(2)} · 중앙 ${median} · 1개 몫 ${(oneShare * 100).toFixed(1)}% · 최대 ${Math.max(...drawn)}${off.length > 0 ? ` · ${off.join(' / ')}` : ''}`)
  // 🔴 크기는 원천 수의 크기를 따르지 않는다 — 원천 수는 「안다」는 사실만 쓴다(하루 양이 원천 큰 글로 부풀지 않는다)
  const SRC = [0, 1, 4, 9, 12, 30, 45] as const
  const moved = ids.slice(0, 2000).filter((id) => SRC.some((s) => PL.threadSizeOf(id, s) !== PL.threadSizeOf(id, 0)))
  check('① 🔴 반례 ③ 같은 글 id 면 원천 수가 0 · 1 · 4 · 9 · 12 · 30 · 45 어느 것이든 같은 크기(원천 수를 크기의 아래 끝으로 쓰지 않는다)',
    moved.length === 0, `다른 글 ${moved.length}편`)
  const big = ids.slice(0, 2000).map((id) => PL.threadSizeOf(id, 30))
  const bigMean = big.reduce((a, b) => a + b, 0) / big.length
  check('① 🔴 반례 ③ 원천 30 인 글 2,000편도 분포 그대로 — 평균 5~5.6 · 크기 1 인 글이 있다(계획 최대로 끌려가지 않는다)',
    bigMean >= 5 && bigMean <= 5.6 && big.includes(1), `평균 ${bigMean.toFixed(2)}`)
  check('① 🔴 반례 ④ 원천 수 모름(null) → 1(첫 댓글만 · 지어내지 않는다) · 손상(NaN · 무한 · 음수) → 1',
    ids.slice(0, 200).every((id) => PL.threadSizeOf(id, null) === 1 && PL.threadSizeOf(id, Number.NaN) === 1
      && PL.threadSizeOf(id, Number.POSITIVE_INFINITY) === 1 && PL.threadSizeOf(id, -3) === 1))
  check('① 원천 0 도 분포에서 뽑는다(최종 수를 6분째 값으로 정하지 않는다) — 0 이어도 크기 2 이상인 글이 있다',
    drawn.some((x) => x >= 2) && drawn.every((x) => x >= 1))
  // 🔴 실회원 글(2026-12-16 창업자 결정 · C-2) — 크기 3 · 분포에서 뽑지 않는다 · 자동 · 운영자 · Persona 글은 그대로
  check('① 🔴 반례 ④ 실회원 글 대화 크기 = 3(어느 글 id 든 · 분포에서 뽑지 않는다)',
    T.MEMBER_POST_THREAD_SIZE === 3 && ids.slice(0, 500).every((id) => PL.threadSizeOf(id, T.MEMBER_POST_SOURCE) === 3),
    `${T.MEMBER_POST_THREAD_SIZE}`)
  check('① 🔴 실회원만 표지를 받는다 — 원천 수가 있어도 실회원 글은 3 · 그 밖의 유형(자동 · 운영자 · Persona · 관리자 · 불명)은 원천 수 그대로',
    T.threadSourceForPost('member', null) === T.MEMBER_POST_SOURCE && T.threadSourceForPost('member', 12) === T.MEMBER_POST_SOURCE
    && (['automated', 'operator', 'persona', 'admin', 'unknown', null] as const).every((k) => T.threadSourceForPost(k, 7) === 7 && T.threadSourceForPost(k, null) === null))
}

// ═════════ ② 계획 — 크기 · 시각 ═════════
{
  const HOUR = 60 * MIN
  const kstAt = (h: number): number => Date.parse(`2026-12-17T${String(h).padStart(2, '0')}:00:00+09:00`)
  const kstHour = (ms: number): number => new Date(ms + 9 * HOUR).getUTCHours()
  const ids = Array.from({ length: 1000 }, (_, i) => `src-plan-${i}`)
  const srcs: (number | null)[] = [null, ...Array.from({ length: 46 }, (_, k) => k)]
  const start = kstAt(13)
  const all = srcs.flatMap((s) => ids.slice(0, 40).map((id) => ({ s, id, plan: PL.threadPlanOf(id, s, start) })))
  check('② 🔴 계획 크기 = 크기 식(`threadSizeOf`) 그대로 · 자리 = 크기 − 1 — 원천 0~45 · 모름',
    all.every(({ s, id, plan }) => plan.size === PL.threadSizeOf(id, s) && plan.slots.length === plan.size - 1),
    `${all.length}개 계획`)
  check('② 🔴 반례 ① 결정적 — 같은 글 · 같은 원천 수 · 같은 공개 시각은 언제 세워도 같은 크기 · 같은 시각',
    JSON.stringify(PL.threadPlanOf('src-plan-7', 13, start)) === JSON.stringify(PL.threadPlanOf('src-plan-7', 13, start)))
  const deadline = T.THREAD_DEADLINE_MS - 2 * T.PLAN_RUNNER_TICK_MS
  const hours = [0, 1, 3, 4, 6, 9, 13, 17, 20, 22, 23]
  const everyHour = hours.flatMap((h) => ids.slice(0, 200).map((id) => ({ t0: kstAt(h), plan: PL.threadPlanOf(id, 30, kstAt(h)) })))
  check('② 🔴 반례 ⑥ 모든 자리 시각 ∈ [공개, 공개 + 8시간 − 러너 틱 2개] · 오름차순(순번이 클수록 늦다)',
    everyHour.every(({ t0, plan }) => plan.slots.every((x, i) => x.atMs >= t0 && x.atMs <= t0 + deadline
      && (i === 0 || x.atMs >= plan.slots[i - 1]!.atMs))),
    `가장 늦은 자리 공개 뒤 ${(Math.max(...everyHour.flatMap(({ t0, plan }) => plan.slots.map((x) => x.atMs - t0))) / HOUR).toFixed(2)}시간`)
  const late = ids.flatMap((id) => PL.threadPlanOf(id, 30, kstAt(23)).slots)
  const night = late.filter((x) => kstHour(x.atMs) >= 1 && kstHour(x.atMs) < 5).length / late.length
  check('② 🔴 반례 ⑤ 23시 공개 글 1천 편 — 자리 중 새벽(KST 1~5시) 비중 ≤ 12%(시계가 새벽을 약 9분의 1 로 센다)',
    night <= 0.12, `${(night * 100).toFixed(1)}%`)
  const noon = ids.flatMap((id) => PL.threadPlanOf(id, 30, start).slots)
  const early = noon.filter((x) => x.atMs - start <= 2 * HOUR).length / noon.length
  // 13~15시는 표의 봉우리라 시계가 낮 평균보다 빨리 간다(벽시계 2시간 ≈ 활동 2.2시간) — 곡선의 2시간 몫 0.65 보다 조금 위
  const act2h = PL.activeMsBetween(start, start + 2 * HOUR) / HOUR
  check('② 🔴 반례 ⑦ 13시 공개 글 1천 편 — 2시간 안 자리 비중 60~75%(실제 시차 곡선 · 봉우리 시계)', early >= 0.6 && early <= 0.75,
    `${(early * 100).toFixed(1)}% · 벽시계 2시간 = 활동 ${act2h.toFixed(2)}시간`)
  // 🔴 시계를 실제로 거쳐 자리를 놓는가 — 03시 공개 글은 벽시계 2시간이 활동 약 0.2시간이라 2시간 안 자리가 적다(벽시계 그대로면 ≈ 65%)
  const dawnPub = kstAt(3)
  const dawnSlots = ids.flatMap((id) => PL.threadPlanOf(id, 30, dawnPub).slots)
  const dawnEarly = dawnSlots.filter((x) => x.atMs - dawnPub <= 2 * HOUR).length / dawnSlots.length
  check('② 🔴 03시 공개 글 1천 편 — 2시간 안 자리 ≤ 35%(시계가 새벽을 느리게 센다 · 벽시계 그대로면 60~70%)', dawnEarly <= 0.35,
    `${(dawnEarly * 100).toFixed(1)}% · 벽시계 2시간 = 활동 ${(PL.activeMsBetween(dawnPub, dawnPub + 2 * HOUR) / HOUR).toFixed(2)}시간`)
  // 시계 = 존재 곡선 Σp(h)/N 을 낮(09~16시) 평균 1 로 맞춘 값 — 손 숫자 0 · 새벽 상수 0
  const comm = Array.from({ length: 24 }, (_, h) => communityPresenceAt(h))
  const dayAvg = PRESENCE_DAY_HOURS.reduce((a, h) => a + comm[h]!, 0) / PRESENCE_DAY_HOURS.length
  const rates = Array.from({ length: 24 }, (_, h) => PL.activityRateAt(kstAt(h) + 30 * MIN))
  const dawnAvg = PRESENCE_DAWN_HOURS.reduce((a, h) => a + rates[h]!, 0) / PRESENCE_DAWN_HOURS.length
  const dayRate = PRESENCE_DAY_HOURS.reduce((a, h) => a + rates[h]!, 0) / PRESENCE_DAY_HOURS.length
  check('② 🔴 시계 = 표의 커뮤니티 존재 ÷ 낮 평균 — 24칸 전부 · 낮 09~16시 평균 1 · 한 시간 안은 같은 값',
    rates.every((r, h) => Math.abs(r - comm[h]! / dayAvg) < 1e-12) && Math.abs(dayRate - 1) < 1e-12
    && PL.activityRateAt(kstAt(13)) === PL.activityRateAt(kstAt(13) + 59 * MIN),
    rates.map((r) => r.toFixed(2)).join(' '))
  check('② 🔴 반례 ⑥(존재) 시계의 새벽 01~05시 평균 = 낮의 1/12~1/8 · 0 인 칸 없음',
    dawnAvg >= 1 / 12 && dawnAvg <= 1 / 8 && rates.every((r) => r > 0), `새벽 평균 ${dawnAvg.toFixed(3)} = 낮의 1/${(1 / dawnAvg).toFixed(1)}`)
  check('② 시계는 KST 로 본다(UTC ms + 9시간) — 03시 KST 는 새벽 · 03시 UTC(= 12시 KST)는 낮',
    PL.activityRateAt(kstAt(3)) < 0.2 && PL.activityRateAt(Date.parse('2026-12-17T03:00:00Z')) > 0.9)
  check('② 곡선의 역 — 몫 0.30 → 30분 · 0.65 → 2시간 · 0.92 → 6시간(구간 안 선형)',
    Math.abs(PL.lagOfShare(0.30) - 30 * MIN) < 1 && Math.abs(PL.lagOfShare(0.65) - 2 * HOUR) < 1 && Math.abs(PL.lagOfShare(0.92) - 6 * HOUR) < 1)
  check('② 🔴 다음 자리의 가장 이른 시각 = max(그 자리 목표 시각, 직전 Persona 댓글 + 최소 간격 5분)',
    T.PLAN_MIN_GAP_MS === 5 * MIN && PL.slotDueAtMs(start + HOUR, start) === start + HOUR && PL.slotDueAtMs(start, start + HOUR) === start + HOUR + 5 * MIN)
  check('② 🔴 실회원 글 계획 = 크기 3 · 자리 2 — 어느 글이든',
    ids.every((id) => PL.threadPlanOf(id, T.MEMBER_POST_SOURCE, start).size === 3 && PL.threadPlanOf(id, T.MEMBER_POST_SOURCE, start).slots.length === 2))
  check('② 원천 모름 → 자리 0(추가 댓글 없음 · 첫 댓글 레인만)', ids.every((id) => PL.threadPlanOf(id, null, start).slots.length === 0))
}

// ═════════ ③ 판독 ═════════
{
  const at = new Date(Date.parse('2026-12-16T12:00:00+09:00'))
  const rec = fakeSourceEvidence(at) as unknown as Record<string, unknown> & { response: Record<string, unknown>; listedAt: string; sourceStats: Record<string, unknown> }
  const gate = (over: Record<string, unknown>): Record<string, unknown> => ({ [SOURCE_EVIDENCE_KEY]: { ...rec, ...over } })
  const resp = (comments: number | null, views: number | null = 200) => ({ response: { ...rec.response, comments, views } })
  const obs = (...cs: (number | null)[]) => ({
    observations: cs.map((c, i) => ({ observedAt: new Date(Date.parse(rec.listedAt) - (i + 1) * 30 * MIN).toISOString(), views: 100, comments: c })),
  })
  check('③ 목록 관측만 있으면 그 수(fixture 기본 8)', S.sourceCommentCountOf(gate({})) === 8)
  check('③ 🔴 반복 관측이 있으면 그중 가장 큰 수(목록 관측보다 앞선다)',
    S.sourceCommentCountOf(gate({ ...resp(8), ...obs(3, 11, 5) })) === 11 && S.sourceCommentCountOf(gate({ ...resp(8), ...obs(2) })) === 2)
  check('③ 🔴 반복 관측이 전부 null 이면 목록 관측(0 과 「안 셌다」를 섞지 않는다)',
    S.sourceCommentCountOf(gate({ ...resp(8), ...obs(null, null) })) === 8 && S.sourceCommentCountOf(gate({ ...resp(8), ...obs(null, 4) })) === 4)
  check('③ 🔴 원천 0 은 0(모름이 아니다)', S.sourceCommentCountOf(gate(resp(0))) === 0)
  check('③ 🔴 둘 다 null(관측 실패) → null · 조회수가 있어도 대신하지 않는다',
    S.sourceCommentCountOf(gate({ ...resp(null, 999), ...obs(null) })) === null && S.sourceCommentCountOf(gate({ response: null })) === null)
  check('③ 🔴 상대 위치(commentsPct)로 대신하지 않는다 — 원천 수가 없으면 백분위 0.99 여도 null',
    S.sourceCommentCountOf(gate({ ...resp(null), sourceStats: { ...rec.sourceStats, commentsPct: 0.99 } })) === null)
  check('③ 🔴 증거 없음 · gateResults 없음 · 배열 → null',
    S.sourceCommentCountOf({}) === null && S.sourceCommentCountOf(null) === null && S.sourceCommentCountOf([]) === null)
  check('③ 🔴 손상된 기록(판이 다르다 · 관측 수가 수가 아니다) → null',
    S.sourceCommentCountOf(gate({ version: 'broken' })) === null && S.sourceCommentCountOf(gate(resp(-1))) === null
    && S.sourceCommentCountOf(gate(obs(2.5))) === null)
  const by = S.threadSourceByPost([
    { createdPostId: 'one', gateResults: gate(resp(13)) },
    { createdPostId: 'dup', gateResults: gate(resp(13)) }, { createdPostId: 'dup', gateResults: gate(resp(13)) },
    { createdPostId: null, gateResults: gate(resp(13)) },
  ])
  check('③ 큐 행 묶기 — 한 글 한 행만 · 같은 글에 두 행이면(유일성 깨짐) 모름 → null · 글 id 없는 행은 뺀다',
    S.sourceCommentCountOf(by.get('one') ?? null) === 13 && by.has('dup') && S.sourceCommentCountOf(by.get('dup') ?? null) === null && by.size === 2)
  check('③ 조회 모양 — PUBLISHED 큐 행 · 글 id 목록 그대로',
    JSON.stringify(S.threadSourceQueueWhereOf(['a', 'b'])) === JSON.stringify({ createdPostId: { in: ['a', 'b'] }, status: 'PUBLISHED' })
    && JSON.stringify(S.THREAD_SOURCE_QUEUE_SELECT) === JSON.stringify({ createdPostId: true, gateResults: true }))
}

// ═════════ ④ 연결 — 만든 것이 소비자에서 실제로 쓰이는가(반례 ④ 세 소비처 같은 조회 · 같은 판독) ═════════
{
  const run = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
  const tx = readFileSync(join(lib, 'persona-publish-tx.ts'), 'utf-8')
  const repo = readFileSync(join(lib, 'stage-evidence-repo.ts'), 'utf-8')
  const fu = readFileSync(join(lib, 'persona-comment-followup.ts'), 'utf-8')
  const ev = readFileSync(join(lib, 'stage-evidence.ts'), 'utf-8')
  const sameRead = (s: string) => s.includes('select: THREAD_SOURCE_QUEUE_SELECT') && s.includes('threadSourceQueueWhereOf(')
  check('④ 🔴 러너(생성 판정)와 발행 트랜잭션(재판정)이 같은 조회 모양 · 같은 판독을 부른다', sameRead(run) && sameRead(tx))
  // 🔴 실회원 글 크기 3 — 두 곳이 같은 함수에 `judgePostAuthor` 의 유형을 넘긴다(한쪽만 3 이면 트랜잭션이 다른 크기에서 닫는다)
  check('④ 🔴 러너 · 발행 트랜잭션이 같은 함수(`threadSourceForPost`)에 작성자 유형 정본과 원천 판독을 넘긴다',
    run.includes('const author = src === undefined ? null : judgePostAuthor(')
    && run.includes('sourceComments: threadSourceForPost(author?.kind ?? null, sourceCommentCountOf(threadSourceOf.get(p.id) ?? null)),')
    && tx.includes('const postAuthor = judgePostAuthor(')
    && tx.includes('sourceComments: threadSourceForPost(postAuthor.kind, sourceCommentCountOf(threadSourceByPost(sourceRows).get(post.id) ?? null)),'))
  check('④ 🔴 단계 증거도 같은 조회 칸 · 같은 판독(PUBLISHED 큐 행)으로 잰다',
    repo.includes('...THREAD_SOURCE_QUEUE_SELECT') && repo.includes("threadSourceByPost(queue.filter((q) => q.status === 'PUBLISHED'))")
    && repo.includes('sourceComments: sourceCommentCountOf('))
  check('④ 🔴 판정(생성 · 트랜잭션 공용)과 통과선이 같은 크기 함수 · 같은 자리 시각(공개 시각 기준)으로 계획을 센다',
    fu.includes('const planSize = threadSizeOf(f.postId, f.sourceComments)')
    && fu.includes('planSlotAt(threadPlanOf(f.postId, f.sourceComments, f.publishedAtMs), ordinal)')
    && ev.includes('threadSizeOf(p.postId, p.sourceComments)') && ev.includes('threadPlanOf(p.postId, p.sourceComments, p.publishedAtMs)')
    && run.includes('threadSizeOf(f.postId, f.sourceComments)'))
  // 🔴 생성 판정과 발행 재판정이 같은 시각 식(`slotDueAtMs`)을 쓴다 — 한쪽만 고치면 트랜잭션이 다른 시각에서 STOP 한다
  check('④ 🔴 생성 판정 · 발행 재판정이 같은 시각 식(`slotDueAtMs(자리 시각, 직전 Persona 댓글)`)을 부른다',
    fu.includes('const planAt = slotDueAtMs(plan.atMs, b.lastPersonaMs)') && fu.includes('f.nowMs >= slotDueAtMs(plan.atMs, b.lastPersonaMs)'))
  const legacy = [run, tx, repo, fu, ev].filter((s) => /THREAD_SOURCE_K|gapsOf\(|\.gapMs\b/.test(s)).length
  check('④ 🔴 옛 크기 · 간격(배율 K · 마감에서 역산한 간격)이 소비처에 남지 않았다(신구 혼재 0)', legacy === 0, `${legacy}곳`)
  const old = [run, tx, repo, fu, ev].filter((s) => /isHotThread|persona-thread-hot|threadMeanSizeAt|THREAD_TARGETS/.test(s)).length
  check('④ 🔴 옛 판독(뜨거운 글 · 목표 평균 줄)이 소비처에 남지 않았다(신구 혼재 0)', old === 0, `${old}곳`)
}

// ═════════ ⑤ 증거 — 통과선 = 계획 달성률 ═════════
{
  const day = '2026-12-17'
  const pubAt = Date.parse(`${day}T09:00:00+09:00`)
  const post = (id: string, src: number | null, actual: number): EvidencePost => ({
    postId: id, queueId: `q-${id}`, publishedAtMs: pubAt, postedAtMs: pubAt - 3_600_000, unattended: true, queueRows: 1, publishLogs: 1,
    authorPersonaId: 'pA', decider: 'auto', release: 'STAMPED_ELIGIBLE', sourceComments: src,
    personaComments: Array.from({ length: actual }, (_, i) => ({
      personaId: `p${i}`, createdAtMs: pubAt + (5 + i * 20) * MIN, topLevel: i === 0, provenance: i === 0 ? 'auto' as const : 'followup' as const,
    })),
  })
  const facts = (posts: EvidencePost[]): StageEvidenceFacts => ({
    kstDate: day, stage: 'd50', decision: { kstDate: day, release: 'd50', decidedBy: DECISION_WRITER },
    readAtMs: pubAt + 9 * 3_600_000, posts, orphanPublishLogs: 0, unloggedPublishes: 0, audits: { rows: [] },
  })
  const judge = (posts: EvidencePost[]) => judgeEvidenceForTarget(day, 'd50', posts.length, facts(posts), null)
  // 계획 = 러너와 같은 크기 함수(글 id · 원천 수를 아는지). 원천 모름 → 1
  const sizeOf = (id: string, src: number | null): number => PL.threadSizeOf(id, src)
  /** 계획 크기가 n 인 글 id(`tag-j` 가운데 첫 것) — 경계를 재는 글은 계획 크기를 id 로 고정한다 */
  const idOfSize = (n: number, tag: string): string => {
    for (let j = 0; j < 100_000; j += 1) if (sizeOf(`${tag}-${j}`, 0) === n) return `${tag}-${j}`
    return `${tag}-none`
  }
  const full = judge([post('a', 4, sizeOf('a', 4)), post('b', 13, sizeOf('b', 13)), post('c', null, 1), post('d', 0, sizeOf('d', 0)), post('e', 42, sizeOf('e', 42))])
  check('⑤ 🔴 계획대로 다 채우면 달성률 1 · 계획 합 = Σ크기 함수(모름 → 1)',
    full.counts.commentPlanned === sizeOf('a', 4) + sizeOf('b', 13) + 1 + sizeOf('d', 0) + sizeOf('e', 42)
    && full.counts.commentAttainment === 1 && !full.codes.includes('COMMENT_DEPTH_SHORT'),
    JSON.stringify({ planned: full.counts.commentPlanned, att: full.counts.commentAttainment, codes: full.codes }))
  // 계획 12 인 글 셋 · 계획 합 36 · 통과선 0.9 → 32.4 가 경계
  const [b1, b2, b3] = ['big1', 'big2', 'big3'].map((t) => idOfSize(T.THREAD_PLAN_MAX, t)) as [string, string, string]
  const edge = judge([post(b1, 30, 11), post(b2, 30, 11), post(b3, 30, 11)])
  const under = judge([post(b1, 30, 11), post(b2, 30, 11), post(b3, 30, 10)])
  check(`⑤ 🔴 통과선 = 달성률 ${LADDER_RULE.countRatio}(countRatio · 새 숫자 0) — 경계 33/36 통과 · 32/36 COMMENT_DEPTH_SHORT`,
    edge.counts.commentPlanned === 36 && !edge.codes.includes('COMMENT_DEPTH_SHORT') && under.codes.includes('COMMENT_DEPTH_SHORT'),
    `${edge.counts.commentAttainment} · ${under.counts.commentAttainment}`)
  // 반례 — 큰 계획 글이 반에서 멈추면 작은 글이 다 차도 미달은 큰 계획 글에서 난다
  const hotShort = judge([post('a', null, 1), post('b', null, 1), post('c', null, 1), post(idOfSize(T.THREAD_PLAN_MAX, 'hot'), 24, 6)])
  check('⑤ 🔴 큰 계획(12) 글이 6 에서 멈추면 작은 글이 다 차도 달성률이 떨어진다(9/15 → COMMENT_DEPTH_SHORT) — 미달이 어디서 나는지 보인다',
    hotShort.counts.commentPlanned === 15 && hotShort.counts.personaComments === 9 && hotShort.codes.includes('COMMENT_DEPTH_SHORT'),
    JSON.stringify({ planned: hotShort.counts.commentPlanned, actual: hotShort.counts.personaComments, att: hotShort.counts.commentAttainment }))
  // 🔴 반례 ⑧ 구조 상한 20 을 읽는 감사는 12 로 바뀌지 않았다 — 계획 최대(12)를 넘은 글(13~20)은 FOLLOWUP_OVER_TOTAL 이 아니다
  const over = (n: number): boolean => {
    const p = post('a', 30, n)
    const history = p.personaComments.map((c, i) => ({
      id: `h${i}`, personaId: c.personaId, parentId: null, commentOrigin: 'PERSONA', isDeleted: false,
      createdAtMs: c.createdAtMs, reportedAtMs: null, provenance: c.provenance,
    }))
    return judgeConversationAudit([{ ...p, conversationComments: history }]).codes.includes('FOLLOWUP_OVER_TOTAL')
  }
  check('⑤ 🔴 반례 ⑧ 대화 감사 `FOLLOWUP_OVER_TOTAL` 은 구조 상한 20 에서만 — 13 · 20 개짜리 글은 통과 · 21 개는 FAIL',
    !over(13) && !over(20) && over(21), `13 ${over(13)} · 20 ${over(20)} · 21 ${over(21)}`)
  check('⑤ 옛 칸(뜨거운 글 수 · 목표 평균 통과선)은 증거에 없다(신구 혼재 0)',
    full.counts.hotPosts === undefined && full.counts.hotReachedSizeMin === undefined && full.counts.commentDepthFloor === undefined)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — 대화 계획 크기 · 시각 · 원천 판독 검사 ${lines.length}개`)
process.exit(failures === 0 ? 0 : 1)
