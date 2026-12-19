#!/usr/bin/env tsx
/**
 * 글당 댓글 수 = 원천 댓글 수(리듬 P1 · 2026-12-11) 검사 — 🔴 DB · provider · 네트워크 · env 파일 없음 (옛 `persona-thread-hot-check`)
 *
 *   npx tsx scripts/persona-thread-source-check.mts
 *
 * 무엇을 잠그나
 *   ① 숫자 — 배율 K = 1 · 상한 20 · 숫자 파일 import 0 · 크기 식(모름 · 0 → 1 · 42 → 20 · 손상 → 1)
 *   ② 계획 — 계획 크기 = 크기 식 그대로(원천 수 하나로만 정해진다) · 자리 = 크기 − 1 · 결정적 · 간격 하한
 *   ③ 판독 — 반복 관측 최댓값 → 목록 관측 → 모름(null) · 조회수 · 상대 위치로 대신하지 않는다 · 손상 · 증거 없음 → null
 *   ④ 연결 — 러너 · 발행 트랜잭션 · 단계 증거가 같은 조회 · 같은 판독을 실제로 부른다(옛 `sameRead` 그대로 옮김)
 *   ⑤ 증거 — 글당 댓글 통과선 = 계획 달성률(Σ실제 ÷ Σ계획) ≥ countRatio · 미달은 큰 계획 글에서 보인다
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
import { judgeEvidenceForTarget, type EvidencePost, type StageEvidenceFacts } from '../src/lib/stage-evidence'
import { LADDER_RULE } from '../src/lib/ladder-table'
import { DECISION_WRITER } from '../src/lib/stage-decision-contract'
import { SOURCE_EVIDENCE_KEY } from '../src/lib/source-slot-release'
import { fakeSourceEvidence } from './lib/fake-source-evidence.mjs'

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
  check('① 🔴 배율 K = 1(원천 그대로 · 바꿀 때 Codex) · 상한 20(8시간 ÷ 20분 틱 − 첫 댓글·양보)',
    T.THREAD_SOURCE_K === 1 && T.THREAD_SIZE_CAP === 20, `K ${T.THREAD_SOURCE_K} · 상한 ${T.THREAD_SIZE_CAP}`)
  check('① 🔴 반례 ① 원천 수 모름(null) → 1(첫 댓글만 · 지어내지 않는다)', T.threadSizeOf(null) === 1)
  check('① 🔴 반례 ② 원천 42 → 20(상한에서 자른다) · 20 → 20 · 21 → 20',
    T.threadSizeOf(42) === 20 && T.threadSizeOf(20) === 20 && T.threadSizeOf(21) === 20)
  check('① 🔴 반례 ③ 원천 0 → 1(첫 댓글 하나는 남는다)', T.threadSizeOf(0) === 1)
  check('① 원천 그대로 — 1 → 1 · 4 → 4 · 13 → 13 · 19 → 19',
    T.threadSizeOf(1) === 1 && T.threadSizeOf(4) === 4 && T.threadSizeOf(13) === 13 && T.threadSizeOf(19) === 19)
  check('① 손상(NaN · 무한 · 음수) → 1',
    T.threadSizeOf(Number.NaN) === 1 && T.threadSizeOf(Number.POSITIVE_INFINITY) === 1 && T.threadSizeOf(-3) === 1)
  // 🔴 실회원 글(2026-12-16 창업자 결정 · C-2) — 크기 3 · 자동 · 운영자 · Persona 글의 크기는 그대로
  check('① 🔴 실회원 글 대화 크기 = 3(자동 글 평균 5~6 보다 적게 · 1 이면 방치로 보인다)',
    T.MEMBER_POST_THREAD_SIZE === 3 && T.threadSizeOf(T.MEMBER_POST_SOURCE) === 3, `${T.MEMBER_POST_THREAD_SIZE} · ${T.threadSizeOf(T.MEMBER_POST_SOURCE)}`)
  check('① 🔴 실회원만 표지를 받는다 — 원천 수가 있어도 실회원 글은 3 · 그 밖의 유형(자동 · 운영자 · Persona · 관리자 · 불명)은 원천 수 그대로',
    T.threadSourceForPost('member', null) === T.MEMBER_POST_SOURCE && T.threadSourceForPost('member', 12) === T.MEMBER_POST_SOURCE
    && (['automated', 'operator', 'persona', 'admin', 'unknown', null] as const).every((k) => T.threadSourceForPost(k, 7) === 7 && T.threadSourceForPost(k, null) === null))
}

// ═════════ ② 계획 ═════════
{
  const ids = Array.from({ length: 300 }, (_, i) => `src-plan-${i}`)
  const srcs: (number | null)[] = [null, ...Array.from({ length: 46 }, (_, k) => k)]
  const all = srcs.flatMap((s) => ids.slice(0, 40).map((id) => ({ s, id, plan: PL.threadPlanOf(id, s) })))
  check('② 🔴 계획 크기 = 크기 식(원천 수) 그대로 · 자리 = 크기 − 1 — 원천 0~45 · 모름',
    all.every(({ s, plan }) => plan.size === T.threadSizeOf(s) && plan.slots.length === plan.size - 1),
    `${all.length}개 계획`)
  check('② 🔴 크기는 글 id 와 무관하다 — 같은 원천 수면 어느 글이든 같은 크기(옛 이항 추첨 0)',
    srcs.every((s) => new Set(ids.map((id) => PL.threadPlanOf(id, s).size)).size === 1))
  check('② 결정적 — 같은 글 · 같은 원천 수는 언제 세워도 같은 계획',
    JSON.stringify(PL.threadPlanOf('src-plan-7', 13)) === JSON.stringify(PL.threadPlanOf('src-plan-7', 13)))
  check('② 간격 하한(10분) 이상 · 크기 20 계획은 간격이 전부 하한(마감에서 역산하면 4분 → 10분)',
    all.every(({ plan }) => plan.slots.every((x) => x.gapMs >= T.PLAN_MIN_GAP_MS))
    && ids.every((id) => PL.threadPlanOf(id, 42).slots.every((x) => x.gapMs === T.PLAN_MIN_GAP_MS)))
  check('② 🔴 실회원 글 계획 = 크기 3 · 자리 2 — 어느 글이든',
    ids.every((id) => PL.threadPlanOf(id, T.MEMBER_POST_SOURCE).size === 3 && PL.threadPlanOf(id, T.MEMBER_POST_SOURCE).slots.length === 2))
  check('② 원천 모름 · 0 · 1 → 자리 0(추가 댓글 없음 · 첫 댓글 레인만)',
    ids.every((id) => PL.threadPlanOf(id, null).slots.length === 0 && PL.threadPlanOf(id, 0).slots.length === 0 && PL.threadPlanOf(id, 1).slots.length === 0))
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
  check('④ 🔴 판정(생성 · 트랜잭션 공용)과 통과선이 같은 크기 식으로 계획을 센다',
    fu.split('threadPlanOf(f.postId, f.sourceComments)').length - 1 === 2 && ev.includes('threadSizeOf(p.sourceComments)'))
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
  const full = judge([post('a', 4, 4), post('b', 13, 13), post('c', null, 1), post('d', 0, 1), post('e', 42, 20)])
  check('⑤ 🔴 계획대로 다 채우면 달성률 1 · 계획 합 = Σ크기 식(모름 · 0 → 1 · 42 → 20)',
    full.counts.commentPlanned === 4 + 13 + 1 + 1 + 20 && full.counts.commentAttainment === 1 && !full.codes.includes('COMMENT_DEPTH_SHORT'),
    JSON.stringify({ planned: full.counts.commentPlanned, att: full.counts.commentAttainment, codes: full.codes }))
  // 계획 합 30 · 통과선 0.9 → 27 이 경계
  const edge = judge([post('a', 10, 9), post('b', 10, 9), post('c', 10, 9)])
  const under = judge([post('a', 10, 9), post('b', 10, 9), post('c', 10, 8)])
  check(`⑤ 🔴 통과선 = 달성률 ${LADDER_RULE.countRatio}(countRatio · 새 숫자 0) — 경계 27/30 통과 · 26/30 COMMENT_DEPTH_SHORT`,
    !edge.codes.includes('COMMENT_DEPTH_SHORT') && under.codes.includes('COMMENT_DEPTH_SHORT'),
    `${edge.counts.commentAttainment} · ${under.counts.commentAttainment}`)
  // 반례 — 크기 20 글은 8시간 안에 못 채울 수 있다. 작은 글이 다 차도 미달은 큰 계획 글에서 난다
  const hotShort = judge([post('a', 4, 4), post('b', 3, 3), post('c', 2, 2), post('d', 24, 12)])
  check('⑤ 🔴 큰 계획(20) 글이 12 에서 멈추면 작은 글이 다 차도 달성률이 떨어진다(21/29 → COMMENT_DEPTH_SHORT) — 미달이 어디서 나는지 보인다',
    hotShort.counts.commentPlanned === 29 && hotShort.counts.personaComments === 21 && hotShort.codes.includes('COMMENT_DEPTH_SHORT'),
    JSON.stringify({ planned: hotShort.counts.commentPlanned, actual: hotShort.counts.personaComments, att: hotShort.counts.commentAttainment }))
  check('⑤ 옛 칸(뜨거운 글 수 · 목표 평균 통과선)은 증거에 없다(신구 혼재 0)',
    full.counts.hotPosts === undefined && full.counts.hotReachedSizeMin === undefined && full.counts.commentDepthFloor === undefined)
}

for (const l of lines) console.log(l)
console.log(`\n${failures === 0 ? '✅ PASS' : `❌ FAIL ${failures}건`} — 원천 댓글 수 검사 ${lines.length}개`)
process.exit(failures === 0 ? 0 : 1)
