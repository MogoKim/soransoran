#!/usr/bin/env tsx
/**
 * 제공사 선불 크레딧(HTTP 402) 알림 · 원천 보존 검사 (2026-12-05)
 *
 *   npx tsx scripts/alert402-check.mts      (npm run check:alert402)
 *
 * 🔴 12-03 13:36 부터 Gemini 생성 호출이 전부 402 였는데 3시간 반 동안 알림이 0 이었고, 402 를 맞은 원천은 `terminal` 로 사라졌다.
 *    정책 둘만 본다 — ① 402 면 Slack 하루 한 번 · 그날 뒤 첫 성공에 「풀림」 한 번 ② 402 는 원천 · 대상을 소모하지 않고 회차 안 남은 생성 호출을 멈춘다.
 *
 *   ① 하루 한 번 — 402 → 1 · 같은 날 두 번째 → 0 · 다음 날 → 1 · 그날 402 뒤 첫 성공 → 「풀림」 1 · 402 없던 날 성공 → 0
 *   ② 알림 내용 — 금액 · 키 꼴(AIza) · 응답 본문 0 · next 에 「충전」
 *   ③ 시험은 보내지 않는다 — 주입 없는 임시 장부 세션의 실제 send 0 · 시험 모드 + 운영 상태 경로 → throw · 기본 켜짐은 운영 장부만
 *   ④ 재시도 권위 — 402 → unattempted · 400 · 401 · 403 · 404 → terminal · 429 · 5xx → transient
 *   ⑤ 공급 회차 모의 — 원천 5 · 첫 호출 402 → 생성 호출 1 · 원천 5 모두 다음 회차 신규 자리(상한 미사용) · 판정 회차도 멈춘다
 *   ⑥ 댓글 회차 모의 — 첫 402 → 호출 중단 · 시도 기억 「시도함」 0 · 다음 회차가 같은 조합을 처음처럼 고른다 · 추가 댓글 격리 0
 *   ⑦ 알림이 throw 해도 장부 줄 · 회차 결과 그대로
 *
 * 🔴 네트워크 0 · 운영 DB 0 · 운영 파일 0 · Slack 0 — `fetch` 를 가짜로 바꾸고, HOME 을 임시 자리로 고정한 **뒤에** 모듈을 읽는다
 *    (`slack-notify` 는 import 때 HOME 으로 webhook 자리를 정한다). 임시 HOME 에는 가짜 webhook 을 두어,
 *    누가 실제 send 를 부르면 가짜 fetch 가 그 요청을 센다(③).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'

import type { SourcePersona, SourcePost, TargetSource } from './lib/persona-comment-targets'
import type { AskResult, PersonaInput } from './lib/content-core-run.mjs'
import type { SupplyCallResult, ProviderCreditAlert } from './lib/supply-llm-call.mjs'
import type { LedgerEntry } from '../src/lib/llm-ledger'
import type { PoolCard } from '../src/lib/persona-pool-card'
import type { PriorOutcome } from '../src/lib/supply-workset'

let pass = 0
let fail = 0
const check = (n: string, ok: boolean, extra = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${n}`) } else { fail += 1; console.log(`  🔴 FAIL ${n}${extra === '' ? '' : ` — ${extra}`}`) }
}

// ─────────────────────────────────────────────────────────
// 격리 — HOME · 가짜 webhook · 가짜 fetch · 가짜 키. 이 블록이 끝난 뒤에만 운영 모듈을 읽는다
// ─────────────────────────────────────────────────────────
const ROOT = mkdtempSync(join(tmpdir(), 'alert402-check-'))
const HOME = join(ROOT, 'home')
mkdirSync(join(HOME, '.config', 'soransoran'), { recursive: true })
const FAKE_HOOK = 'https://hooks.alert402.invalid/never'
writeFileSync(join(HOME, '.config', 'soransoran', 'slack.env'), `SLACK_WEBHOOK_URL=${FAKE_HOOK}\n`, { mode: 0o600 })
process.env.HOME = HOME
for (const k of ['SORAN_RUN_AT', 'SORAN_STAGE_ACTIVE_RECOVERY_DATE', 'XPC_SERVICE_NAME']) delete process.env[k]
process.env.ANTHROPIC_API_KEY = 'fixture-fake-key'

/** 🔴 제공사 응답 본문 표식 · 키 꼴 — 알림에 하나라도 실리면 FAIL */
const BODY_MARK = 'RESOURCE_EXHAUSTED-BODY-MARK-7f3a'
const KEY_LIKE = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00'
const fetched = { count: 0, paid: 0, slack: 0 }
/** 유료 응답 차례 — 비면 ok */
let paidScript: ('402' | 'ok')[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string | URL | Request) => {
  const u = String(url)
  if (u.startsWith('https://hooks.')) { fetched.slack += 1; return new Response('ok', { status: 200 }) }
  if (u.includes('/count_tokens')) {
    fetched.count += 1
    return new Response(JSON.stringify({ input_tokens: 100 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  fetched.paid += 1
  const beat = paidScript.shift() ?? 'ok'
  if (beat === '402') {
    return new Response(JSON.stringify({ error: { code: 402, status: BODY_MARK, message: `credits depleted ${KEY_LIKE} $12.34` } }),
      { status: 402, headers: { 'content-type': 'application/json' } })
  }
  return new Response(JSON.stringify({
    content: [{ text: '"ok":true}' }], usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'end_turn',
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof globalThis.fetch

const S = await import('./lib/supply-llm-call.mjs')
const { buildMessage } = await import('./lib/slack-notify.mjs')
const { readLedgerDay, ledgerPathOf, canonicalLedgerDir } = await import('./lib/llm-ledger-store.mjs')
const GF = await import('../src/lib/content-core/generation-failure')
const { ledgerAskOf } = await import('./lib/content-core-ledger-ask.mjs')
const CCR = await import('./lib/content-core-run.mjs')
const { V2_CALL_CAP } = await import('./micro-seed-auto-draft.mjs')
const PIPE = await import('../src/lib/content-core/pipeline')
const { REVIEW_VERSION } = await import('../src/lib/content-core/review')
const { SPEAKER_PLAN_VERSION } = await import('../src/lib/content-core/speaker')
const WS = await import('../src/lib/supply-workset')
const { judgeAskOf, judgeCreditStopped, JUDGE_CREDIT_STOPPED } = await import('./micro-seed-auto-judge.mjs')
const LOOP = await import('./lib/persona-comment-loop.mjs')
const { createAttemptStore, ATTEMPT_JOURNAL_FILE, FOLLOWUP_ATTEMPT_JOURNAL_FILE } = await import('./lib/persona-comment-attempt-store.mjs')
const { commentLoopLimitsFromEnv } = await import('../src/lib/persona-comment-auto-lane')
const { classifyFollowupFailure } = await import('../src/lib/persona-comment-followup')
const { PROVIDER_CREDIT_EXHAUSTED } = await import('./lib/persona-comment-pipeline')
const { auditLedgerDir } = await import('./lib/auto-ready-semantic-provider.mjs')
const { kstDateString } = await import('../src/lib/release-canary')

const setMark = (on: boolean): void => {
  (globalThis as unknown as Record<symbol, unknown>)[S.SUPPLY_LEDGER_ISOLATION_MARK] = on
}
const LIMITS = { dailyUsd: 100, runRequestCap: 100, headroomMultiplier: 1.5 }
const ASK = {
  stage: 'draftGen' as const, model: 'claude-haiku-4.5' as const,
  systemPrompt: 'sys', userPayload: '{}', maxOutputTokens: 400, timeoutMs: 5_000,
}
const newDir = (tag: string): string => mkdtempSync(join(ROOT, `${tag}-`))
const at = (iso: string): Date => new Date(iso)
type Spy = { alerts: ProviderCreditAlert[]; notify: (a: ProviderCreditAlert) => Promise<{ sent: boolean }> }
const spy = (sent = true): Spy => {
  const alerts: ProviderCreditAlert[] = []
  return { alerts, notify: async (a) => { alerts.push(a); return { sent } } }
}
/** 🔴 시험 세션 — 임시 장부 · 주입한 알림 · 임시 상태 경로 · 고정 시계 */
const sessionOf = (o: { notify: Spy['notify'] | null | undefined; state?: string; clock: { now: Date }; dir?: string }) =>
  new S.SupplyLlmSession({
    runId: `alert402-${randomUUID().slice(0, 8)}`, dir: o.dir ?? newDir('ledger'), limits: LIMITS, now: () => o.clock.now,
    ...(o.notify === undefined ? {} : { creditNotify: o.notify }),
    ...(o.state === undefined ? {} : { creditAlertStatePath: o.state }),
  })
const callWith = async (s: InstanceType<typeof S.SupplyLlmSession>, beat: '402' | 'ok'): Promise<SupplyCallResult> => {
  paidScript = [beat]
  return s.call(ASK)
}

console.log('\n══ 402 알림 · 원천 보존 검사 (🔴 네트워크 0 · DB 0 · 운영 파일 0 · Slack 0) ══')
setMark(true)

try {
  // ─────────────────────────────────────────────────────────
  console.log('\n① 하루 한 번 — 소진 · 풀림')
  // ─────────────────────────────────────────────────────────
  {
    const state = join(newDir('state'), 'credit.json')
    const sp = spy()
    const clock = { now: at('2026-12-03T04:36:00.000Z') } // 13:36 KST
    const s = sessionOf({ notify: sp.notify, state, clock })
    const r1 = await callWith(s, '402')
    const ex = (): number => sp.alerts.filter((a) => a.kind === 'exhausted').length
    const rs = (): number => sp.alerts.filter((a) => a.kind === 'resolved').length
    check('402 → 소진 알림 1회 · 결과 errorCode HTTP_402', r1.errorCode === 'HTTP_402' && ex() === 1 && rs() === 0, JSON.stringify(sp.alerts))
    clock.now = at('2026-12-03T05:10:00.000Z')
    await callWith(s, '402')
    check('🔴 같은 날 두 번째 402 → 0회', ex() === 1)
    // 다른 세션(다른 프로세스 · 다른 레인)도 같은 상태 파일을 본다
    const s2 = sessionOf({ notify: sp.notify, state, clock })
    await callWith(s2, '402')
    check('🔴 같은 날 다른 세션의 402 → 0회(상태 파일 하나)', ex() === 1)
    clock.now = at('2026-12-03T07:00:00.000Z')
    const ok1 = await callWith(s, 'ok')
    check('그날 402 뒤 첫 성공 → 「풀림」 1회', ok1.ok && rs() === 1 && sp.alerts.at(-1)?.kind === 'resolved')
    clock.now = at('2026-12-03T08:00:00.000Z')
    await callWith(s, 'ok')
    check('🔴 같은 날 두 번째 성공 → 「풀림」 0회', rs() === 1)
    clock.now = at('2026-12-04T01:00:00.000Z') // 다음 날 10:00 KST
    await callWith(s, '402')
    check('다음 날 402 → 소진 알림 1회 더', ex() === 2)
    clock.now = at('2026-12-04T02:00:00.000Z')
    await callWith(s, 'ok')
    check('다음 날 402 뒤 성공 → 「풀림」 1회 더', rs() === 2)
    clock.now = at('2026-12-05T02:00:00.000Z')
    const before = sp.alerts.length
    await callWith(s, 'ok')
    check('🔴 402 없던 날 성공 → 0회', sp.alerts.length === before)
    const saved = JSON.parse(readFileSync(state, 'utf-8')) as Record<string, string>
    check('상태 파일 열쇠 — provider-402 · provider-402-resolved (KST 날짜)',
      saved['provider-402'] === '2026-12-04' && saved['provider-402-resolved'] === '2026-12-04', JSON.stringify(saved))
    // 못 보냈으면(설정 없음) 그날 보낸 것으로 적지 않는다 — 다음 402 가 다시 보낸다
    const st2 = join(newDir('state'), 'credit.json')
    const notSent = spy(false)
    const s3 = sessionOf({ notify: notSent.notify, state: st2, clock: { now: at('2026-12-03T04:36:00.000Z') } })
    await callWith(s3, '402')
    await callWith(s3, '402')
    check('못 보낸 알림은 적지 않는다 — 다음 402 가 다시 보낸다', notSent.alerts.length === 2 && !existsSync(st2))
    const a = sp.alerts[0]
    check('알림 칸 — 처음 본 시각 · 장부 단계 · 모델 이름', a !== undefined && a.stage === 'draftGen' && a.model !== ''
      && a.at.toISOString() === '2026-12-03T04:36:00.000Z' && Object.keys(a).sort().join(',') === 'at,kind,model,stage', JSON.stringify(a))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n② 알림 내용 — 금액 · 키 · 응답 본문 0 · next 에 「충전」')
  // ─────────────────────────────────────────────────────────
  {
    const sp = spy()
    const s = sessionOf({ notify: sp.notify, state: join(newDir('state'), 'c.json'), clock: { now: at('2026-12-03T04:36:00.000Z') } })
    const r = await callWith(s, '402')
    const a = sp.alerts[0]!
    const m = S.providerCreditAlertMessage(a)
    const text = buildMessage({ ...m, logPath: undefined }).text as string
    const all = `${JSON.stringify(a)}\n${JSON.stringify(m)}\n${text}`
    check('🔴 제공사 응답에는 본문 표식 · 키 꼴 · 금액이 있었다(시험 전제)', fetched.paid > 0 && r.errorCode === 'HTTP_402')
    check('🔴 알림에 응답 본문 0', !all.includes(BODY_MARK) && !all.includes('credits depleted'))
    check('🔴 알림에 키 꼴(AIza) 0', !/AIza/.test(all))
    check('🔴 알림에 금액 0 ($ · USD · 원)', !/\$|USD|\d+\s*원/.test(all), all)
    check('severity BLOCKED · 제목 정본 문구', m.severity === 'BLOCKED' && m.title === 'Gemini 선불 크레딧 소진 — 글 · 댓글 생성이 멈췄다')
    check('next 에 「충전」 · AI Studio 자리', m.next.includes('충전') && m.next.includes('ai.studio/projects'))
    check('reason — 처음 본 시각 · 단계 · 모델', m.reason.includes('처음 본 시각 2026-12-03 13:36') && m.reason.includes('단계 draftGen') && m.reason.includes(`모델 ${a.model}`), m.reason)
    const res = S.providerCreditAlertMessage({ ...a, kind: 'resolved' })
    check('「풀림」 — 창업자 할 일 없음 · 금액 0', res.title.includes('풀림') && !/\$|USD/.test(JSON.stringify(res)))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n③ 시험은 보내지 않는다 — 실제 send 0 · 시험 모드 + 운영 상태 경로 → throw · 기본 켜짐은 운영 장부만')
  // ─────────────────────────────────────────────────────────
  {
    check('🔴 시험 전제 — 임시 HOME 에 가짜 webhook 이 있다(누가 send 를 부르면 가짜 fetch 가 센다)',
      readFileSync(join(HOME, '.config', 'soransoran', 'slack.env'), 'utf-8').includes(FAKE_HOOK))
    const slack0 = fetched.slack
    for (const mark of [true, false]) {
      setMark(mark)
      const s = sessionOf({ notify: undefined, clock: { now: at('2026-12-03T04:36:00.000Z') } })
      await callWith(s, '402')
      await callWith(s, 'ok')
      check(`🔴 주입 없는 임시 장부 세션(격리 표식 ${mark ? '켬' : '끔'}) — 알림 꺼짐 · 실제 send 0`,
        s.creditAlert === 'off' && fetched.slack === slack0, `${s.creditAlert} slack=${fetched.slack - slack0}`)
    }
    setMark(true)
    const op = S.providerCreditAlertStatePath()
    check('운영 상태 경로는 정본 공급 장부 안이다(계정 홈 · $HOME 아님)', op !== null && op.startsWith(canonicalLedgerDir() ?? '\0') && !op.startsWith(HOME))
    const throwsWith = (state: string | undefined): boolean => {
      try { sessionOf({ notify: spy().notify, clock: { now: new Date() }, ...(state === undefined ? {} : { state }) }); return false } catch { return true }
    }
    check('🔴 🔴 시험 모드 + 알림 주입 + 상태 경로를 버림(→ 운영 자리) → throw', throwsWith(undefined))
    check('🔴 🔴 시험 모드 + 알림 주입 + 운영 상태 경로를 직접 줌 → throw', op !== null && throwsWith(op))
    check('시험 모드 + 임시 상태 경로 → 정상', !throwsWith(join(newDir('state'), 'c.json')))
    check('🔴 상태 경로 가드 — 시험 모드가 아니면 막지 않는다 · 모르는 경로(null)도 시험 모드면 막는다',
      (() => { try { S.assertCreditAlertStatePathAllowed(op, false); return true } catch { return false } })()
      && (() => { try { S.assertCreditAlertStatePathAllowed(null, true); return false } catch { return true } })())
    // 기본 켜짐 판정 — 가짜 정본 자리로 순수 함수를 본다(운영 경로 0)
    const fakeCanon = join(newDir('canon'), 'Library', 'Application Support', 'soransoran', 'llm-ledger')
    const sib = (n: string): string => join(fakeCanon, '..', n)
    check('🔴 기본 켜짐 — 정본 공급 장부 · 정본 댓글 장부만',
      S.creditAlertDefaultOn({ dir: fakeCanon, testMode: false, canonical: fakeCanon })
      && S.creditAlertDefaultOn({ dir: sib('persona-comment-ledger'), testMode: false, canonical: fakeCanon }))
    check('🔴 기본 꺼짐 — 감사 장부 · 임시 장부 · 정본 모름 · 시험 모드',
      !S.creditAlertDefaultOn({ dir: sib('auto-ready-audit-ledger'), testMode: false, canonical: fakeCanon })
      && !S.creditAlertDefaultOn({ dir: newDir('x'), testMode: false, canonical: fakeCanon })
      && !S.creditAlertDefaultOn({ dir: fakeCanon, testMode: false, canonical: null })
      && !S.creditAlertDefaultOn({ dir: fakeCanon, testMode: true, canonical: fakeCanon }))
    // 생성자 배선 — 운영 장부 자리로 세션을 **만들기만** 한다(요청 0 · 장부 읽기/쓰기 0 · .env.local 대신 없는 임시 경로)
    setMark(false)
    const home = userInfo().homedir
    const noEnv = join(ROOT, 'no-env-local')
    const mk = (dir: string | undefined) => new S.SupplyLlmSession({
      runId: 'alert402-wiring', limits: LIMITS, envLocalPath: noEnv, ...(dir === undefined ? {} : { dir }),
    })
    const canon = canonicalLedgerDir()
    check('🔴 운영 배선 — 공급 장부(정본) · 댓글 루프 장부 세션은 Slack · 감사 장부는 꺼짐',
      canon !== null && mk(canon).creditAlert === 'slack' && mk(LOOP.commentLoopLedgerDir(home)).creditAlert === 'slack'
      && mk(auditLedgerDir(home)).creditAlert === 'off',
      `${canon === null ? 'null' : mk(canon).creditAlert}/${mk(LOOP.commentLoopLedgerDir(home)).creditAlert}/${mk(auditLedgerDir(home)).creditAlert}`)
    check('댓글 루프 장부 이름이 공급 판정과 같은 상수에서 온다', LOOP.commentLoopLedgerDir('/h').endsWith('/persona-comment-ledger'))
    setMark(true)
    check('🔴 시험 격리 표식이 걸리면 운영 장부 자리여도 기본 알림 꺼짐', canon !== null && mk(canon).creditAlert === 'off')
    check('🔴 이 검사 전체에서 실제 send(가짜 webhook 요청) 0', fetched.slack === 0, String(fetched.slack))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n④ 재시도 권위 — retryClassOf(noResponse, <결과>)')
  // ─────────────────────────────────────────────────────────
  {
    const cls = (code: string): string => GF.retryClassOf('noResponse',
      GF.classifyCall({ ok: false, truncated: false, usageKnown: false, blocked: false, errorCode: code }))
    check('🔴 🔴 402 → unattempted(예산 막힘과 같은 반)', cls('HTTP_402') === 'unattempted', cls('HTTP_402'))
    check('🔴 400 · 401 · 403 · 404 → 그대로 terminal', ['HTTP_400', 'HTTP_401', 'HTTP_403', 'HTTP_404'].every((c) => cls(c) === 'terminal'),
      ['HTTP_400', 'HTTP_401', 'HTTP_403', 'HTTP_404'].map(cls).join(','))
    check('🔴 429 · 500 · 503 · TIMEOUT · NETWORK → 그대로 transient', ['HTTP_429', 'HTTP_500', 'HTTP_503', 'TIMEOUT', 'NETWORK'].every((c) => cls(c) === 'transient'))
    check('402 결과 이름 creditExhausted · 일시 실패가 아니다(회차 안 재시도 0)',
      GF.classifyCall({ ok: false, truncated: false, usageKnown: false, blocked: false, errorCode: 'HTTP_402' }) === 'creditExhausted'
      && !GF.isTransientCall('creditExhausted') && GF.CALL_OUTCOMES.includes('creditExhausted'))
    check('402 는 400 요청 모양 거부 · 일시 오류와 겹치지 않는다',
      GF.providerCreditExhausted('HTTP_402') && !GF.requestShapeRejected('HTTP_402') && !GF.transientProviderError('HTTP_402')
      && !['HTTP_400', 'HTTP_429', 'HTTP_500', '', null].some((c) => GF.providerCreditExhausted(c)))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑤ 공급 회차 모의 — 원천 5 · 첫 호출 402')
  // ─────────────────────────────────────────────────────────
  {
    const card = (code: string, workStatus: string): PoolCard => ({
      code, birthDate: '1976-05-05', title: `카드 ${code}`, ageBand: '40대 후반', region: '수도권', maritalStatus: '기혼',
      spouseRelationship: null, childrenCount: 0, childrenAgeBands: [], workStatus, economicStatus: '보통', housing: '자가',
      menopauseStatus: '전', parentCare: '없음', personality: ['조심스러움'], noGoTopics: [], noGoExpressions: [],
      forbiddenReactionRoles: [], voiceTokens: ['짧은 문장', '~해요 기본'], voiceLength: '짧게', variationCount: 3,
      household: { childrenLiving: null, careSide: null, careCohabit: null },
    })
    const personas: PersonaInput[] = [card('P01', '파트타임'), card('P02', '전업'), card('P04', '직장(정규)')]
      .map((c) => CCR.personaInputOf(c, { samples: ['그러게요 저도 비슷하게 느꼈어요', '맞아요 저도 같은 생각이에요'], bundleDigest: 'bundle0000000000' }))
    const NOW = at('2026-12-03T04:36:00.000Z')
    const contract = {
      sourceInputHash: 'fixturehash00000', pipelineVersion: PIPE.CONTENT_CORE_PIPELINE_VERSION, promptVersion: PIPE.CONTENT_CORE_PROMPT_VERSION,
      speakerPlanVersion: SPEAKER_PLAN_VERSION, reviewVersion: REVIEW_VERSION, planPromptDigest: 'plan000000000000',
      stageModels: CCR.STAGE_MODEL, stageMaxOutputLabel: PIPE.STAGE_MAX_OUTPUT_LABEL,
      voiceAssetDigest: 'asset000000000', personaPoolDigest: 'pool0000000000',
    }
    // 🔴 운영과 같은 변환(`ledgerAskOf`) · 장부 wrapper 자리만 가짜 — 첫 요청만 402, 그 뒤는 정상 답
    let providerCalls = 0
    let budget = 100
    const ok = (text: string): SupplyCallResult => ({
      ok: true, rawText: text, inputTokens: 100, outputTokens: 20, finishReason: 'STOP', reasoningTokens: 0, responseChars: text.length,
      maxTokensReached: false, usageKnown: true, cacheWriteTokens: null, cacheReadTokens: null, usageKeys: [],
      errorCode: null, errorMessage: null, settledUsd: 0.0001, settlementRecorded: true,
    } as unknown as SupplyCallResult)
    const ask = ledgerAskOf({
      take: () => (budget -= 1) >= 0,
      count: () => undefined,
      call: async () => {
        providerCalls += 1
        if (providerCalls === 1) {
          return { ...ok(''), ok: false, rawText: '', usageKnown: false, settledUsd: null, errorCode: 'HTTP_402', errorMessage: 'provider 가 402 로 응답했다' }
        }
        return ok('{}')
      },
    })
    const arts = []
    for (let i = 0; i < 5; i += 1) {
      arts.push(await CCR.runContentCore({
        artifactId: randomUUID().replace(/-/g, ''), sourceSite: 'navercafe:fixture', sourceArticleId: `3501164${i}`,
        title: '알바중 여행다녀오면 선물하나요..?', maskedBody: '3시간씩하는데, 직원은 9명정도되요,,,', workingBody: null,
        sourceMeta: { site: 'navercafe:fixture', postedAt: NOW, capturedAt: NOW, imageCount: null, bodyLength: null },
        personas, personaPoolSize: personas.length, voiceSourceDigest: 'asset000000000',
        contract, ask, now: NOW, callCap: V2_CALL_CAP, retryCap: 1,
      }))
    }
    check('🔴 🔴 첫 호출 402 → 이 회차의 생성 호출은 1회로 멈춘다(원천 5)', providerCalls === 1, String(providerCalls))
    const first = arts[0]!
    check('첫 원천 — 마지막 결과 creditExhausted · 회차 안 재시도 0',
      first.cost.calls.length === 1 && first.cost.calls[0]?.outcome === 'creditExhausted',
      first.cost.calls.map((c) => `${c.stage}:${c.outcome}`).join(' '))
    check('나머지 원천 4 — 보내지 않았다(blocked · 원인 budgetBlocked)',
      arts.slice(1).every((a) => a.cost.calls.every((c) => c.outcome === 'blocked') && a.review.semanticCompletion.cause === 'budgetBlocked'))
    const rows: PriorOutcome[] = arts.map((a, i) => WS.artifactOutcome({
      sourceSite: 'navercafe:fixture', sourceArticleId: `3501164${i}`, artifactVersion: a.artifactVersion, contract: a.contract,
      outcome: a.review.machineOutcome, retryClass: WS.artifactRetryClassOf(a.review, a.cost),
      lastCall: GF.lastCallOutcomeOf(a.cost), generatedAt: a.generatedAt,
      cause: a.review.semanticCompletion.cause ?? '', speakerSetKey: null,
    }, a.contract, a.artifactVersion)!)
    check('🔴 🔴 원천 5 모두 unattempted — 다음 회차 신규 자리(fresh)',
      rows.length === 5 && rows.every((r) => r !== null && r.retryClass === 'unattempted' && WS.selectionLaneOf(r) === 'fresh'),
      rows.map((r) => `${r?.retryClass}/${r === null ? '?' : WS.selectionLaneOf(r)}`).join(' '))
    check('🔴 🔴 결론 0 · 회차를 넘는 재시도 상한(CROSS_RUN_TRANSIENT_RETRY_MAX)을 쓰지 않는다',
      WS.concludedSourceKeys(rows).size === 0 && WS.unfinishedAttemptsBySource(rows).size === 0)
    // 판정 회차도 같은 꼴 — 402 뒤 요청은 보내지 않고, 402 는 다시 묻지 않는다
    let judgeCalls = 0
    const jask = judgeAskOf(async () => {
      judgeCalls += 1
      return { ...ok(''), ok: false, errorCode: 'HTTP_402' }
    })
    const cost = { sourceKey: null, supplyContract: null }
    const j1 = await jask('judge', 's', 'p', cost)
    const j2 = await jask('judge', 's', 'p', cost)
    const j3 = await jask('judgeRetry', 's', 'p', cost)
    check('🔴 판정 회차 — 첫 402 뒤 판정 요청 0(보내지 않은 실패로 남는다)',
      judgeCalls === 1 && j1.errorCode === 'HTTP_402' && j2.errorCode === JUDGE_CREDIT_STOPPED && j3.errorCode === JUDGE_CREDIT_STOPPED && !j2.ok)
    check('판정 재시도 — 402 · 402 뒤 멈춤은 다시 묻지 않는다 · 503 은 그대로 다시 묻는다',
      judgeCreditStopped('HTTP_402') && judgeCreditStopped(JUDGE_CREDIT_STOPPED)
      && !judgeCreditStopped('HTTP_503') && !judgeCreditStopped('TIMEOUT') && !judgeCreditStopped(null))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑥ 댓글 회차 모의 — 첫 402 → 호출 중단 · 시도 기억 「시도함」 0')
  // ─────────────────────────────────────────────────────────
  {
    const MIN = 60_000
    const PUBLISHED_MS = Date.parse('2026-12-03T04:20:00.000Z')
    const POOL = ['P14', 'P17', 'P24', 'P26', 'P28'] as const
    const BODY = '오늘 동네를 한 바퀴 걸었어요. 바람이 선선했어요.'
    const POST_ID = 'cmw402test0001xm0aaaaaaaa'
    const winner = 'gemini-3.7-flash'
    const canon = {
      selection: { status: 'confirmed' as const, winner },
      canon: { runId: 'r', artifactSha: { summary: 'a', samples: 'b', key: 'c' }, winner, decidedBy: 'x', decidedAt: 'y', scoredSamples: 9 },
      detail: 'ok',
    }
    const persona = (code: string): SourcePersona => ({
      code, status: 'active',
      identity: { job: '강사', maritalStatus: '기혼' },
      voiceCore: { ending: '~해요', register: '존댓말', emoji: '가끔', length: '짧은 문장' },
      voiceVariations: ['질문형'],
      ageBand: '50대', region: '경기', lifeStage: '자녀 대학생',
      noGoTopics: [], noGoExpressions: [], forbiddenReactionRoles: [],
      user: { providerId: null, accountCount: 0 },
      recentRoles: { roleCounts: {}, unresolvedRoleEvents: 0 },
      comments: ['저도 그런 날이 있었어요', '무릎이 시큰해서 병원에 갔어요', '햇살이 좋더라고요', '같이 걸으면 더 좋아요', '오늘은 좀 쉬려고요']
        .map((content, i) => ({ content, createdAtMs: PUBLISHED_MS - (i + 1) * 3_600_000 })),
    })
    const post: SourcePost = {
      id: POST_ID, source: 'SYSTEM', title: '동네 산책', content: BODY,
      boardType: 'FREE', publishAtMs: PUBLISHED_MS, category: null,
      sourceSite: null, authorPersonaCode: 'P02', authorOperatorWriterId: null, author: null,
      visibility: { status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false },
      comments: [], personaCodesEverOnPost: [], authorBlockedPersonaCodes: [],
    }
    const personas = POOL.map((c) => persona(c))
    const source: TargetSource = {
      posts: async () => [post], personas: async () => personas, openDedupKeys: async () => [],
      recentRoleCounts: async () => ({}), knownNames: async () => ['홍길동'], personaNames: async () => [], seedUseCount: async () => 1,
      capStates: async () => new Map(personas.map((p) => [p.code, { limits: { dailyCap: 99, weeklyCap: 999 }, used: { usedToday: 0, usedWeek: 0 } }])),
    }
    /** 🔴 DB 는 읽기 몇 개만 안다. create · $transaction 등 그 밖의 접근은 `bypass` 에 남는다 — 0 이어야 한다 */
    const bypass: string[] = []
    const known: Record<string, unknown> = {
      personaApprovalQueue: { findMany: async () => [] },
      comment: { findMany: async () => [], count: async () => 0 },
      personaGlobalSwitch: { findUnique: async () => null },
      post: { findMany: async () => Array.from({ length: 6 }, () => ({
        source: 'SYSTEM', status: 'PUBLISHED', isMicroSeed: false, permanentNoindex: false, indexPromotionBlocked: false,
        persona: { code: 'P02' }, operatorWriterId: null, author: null, comments: [],
      })) },
    }
    const prisma = new Proxy(known, {
      get: (t, k) => (k in t ? t[k as string] : (bypass.push(String(k)), async () => { throw new Error('우회') })),
    }) as unknown as PrismaClient
    const store = createAttemptStore({ dir: newDir('attempts') })
    const sent: string[] = []
    const round = async (nowMs: number, first402: boolean) => {
      let n = 0
      return LOOP.runCommentLoop({
        prisma, now: new Date(nowMs), env: { SORAN_PERSONA_COMMENT_STAGE: 'bootstrap-auto' }, live: true, source, canon,
        makeGenerate: () => async ({ input }) => {
          n += 1
          sent.push(`${input.personaCode}:${input.reactionRole}`)
          return first402 && n === 1 ? { ok: false, text: null, errorCode: 'HTTP_402' } : { ok: true, text: BODY, errorCode: null }
        },
        generation: { ok: true, reason: '' }, runRequestCap: commentLoopLimitsFromEnv({}, null).limits.runRequestCap ?? 0,
        attemptStore: store,
      })
    }
    const r1 = await round(PUBLISHED_MS + 15 * MIN, true)
    const mem1 = store.read(PUBLISHED_MS + 15 * MIN)
    check('🔴 🔴 첫 402 → 이 회차 provider 호출 1 · 멈춤 사유 PROVIDER_CREDIT_EXHAUSTED',
      r1.providerCalls === 1 && sent.length === 1 && r1.lines.some((l) => l.includes(PROVIDER_CREDIT_EXHAUSTED)),
      `calls=${r1.providerCalls} · ${r1.lines.filter((l) => l.includes('멈춤')).join(' | ')}`)
    check('🔴 🔴 시도 기억에 「시도함」 0 — 402 대상의 시작 기록을 지웠다',
      mem1.ok && mem1.entries.length === 0, mem1.ok ? mem1.entries.map((e) => `${e.personaCode}:${e.step}`).join(',') : mem1.reason)
    check('경고 0 · DB 우회 0 · 회차 안 재시도(라운드 2) 0',
      r1.attemptWarnings.length === 0 && bypass.length === 0 && !r1.lines.some((l) => l.startsWith('재시도 — ')),
      `${r1.attemptWarnings.join(' | ')} · ${bypass.join(',')}`)
    const r2 = await round(PUBLISHED_MS + 35 * MIN, false)
    // 🔴 다음 회차 첫 라운드의 후보 줄 — 회차 안 재시도(라운드 2)는 라운드 1 이 보낸 조합을 빼므로 그 앞만 본다
    const r2Round1 = r2.lines.slice(0, Math.max(0, r2.lines.findIndex((l) => l.startsWith('재시도'))) || r2.lines.length)
    check('🔴 🔴 다음 회차(충전 뒤)가 같은 조합을 처음처럼 다시 고른다(첫 라운드 제외 0)',
      r2.providerCalls >= 1 && sent[1] === sent[0] && !r2Round1.some((l) => l.startsWith('이미 보낸 조합')),
      `${sent.slice(0, 3).join(' · ')} · ${r2Round1.filter((l) => l.startsWith('이미 보낸 조합')).join(' | ')}`)
    // 추가 댓글 레인 — 402 는 격리 없는 일시 실패(회차만 멈춘다 · 같은 조합은 다음 회차에 새로 시작)
    check('🔴 추가 댓글 — 402 → FU_TRANSIENT(격리 0 · 회차 멈춤) · 400 은 그대로 FU_HALT',
      classifyFollowupFailure({ step: 'PROVIDER_FAILED', errorCode: 'HTTP_402' }) === 'FU_TRANSIENT'
      && classifyFollowupFailure({ step: 'PROVIDER_FAILED', errorCode: 'HTTP_400' }) === 'FU_HALT')
    check('추가 댓글 기억 파일은 첫 댓글 파일과 다르다(지우기는 첫 댓글 레인만)', String(FOLLOWUP_ATTEMPT_JOURNAL_FILE) !== String(ATTEMPT_JOURNAL_FILE))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑦ 알림이 throw 해도 장부 줄 · 회차 결과 그대로')
  // ─────────────────────────────────────────────────────────
  {
    const runOnce = async (notify: Spy['notify'] | null) => {
      const dir = newDir('ledger')
      const clock = { now: at('2026-12-03T04:36:00.000Z') }
      const s = sessionOf({ notify, state: join(newDir('state'), 'c.json'), clock, dir })
      const r402 = await callWith(s, '402')
      clock.now = at('2026-12-03T05:36:00.000Z')
      const rOk = await callWith(s, 'ok')
      const day = readLedgerDay(ledgerPathOf(dir, kstDateString(clock.now)))
      const lines = day.ok ? day.entries.map((e: LedgerEntry) => `${e.stage}:${e.status}:${e.errorCode ?? ''}`) : ['READ_FAIL']
      return { r402, rOk, lines, tally: s.tally }
    }
    let thrown = 0
    const boom = async (): Promise<{ sent: boolean }> => { thrown += 1; throw new Error('slack down') }
    const a = await runOnce(boom)
    const b = await runOnce(null)
    check('알림이 실제로 던졌다(시험 전제)', thrown >= 1)
    check('🔴 🔴 402 결과 · 성공 결과가 알림 없음과 같다',
      a.r402.ok === b.r402.ok && a.r402.errorCode === b.r402.errorCode && a.r402.settlementRecorded === b.r402.settlementRecorded
      && a.rOk.ok && b.rOk.ok && a.rOk.settlementRecorded && a.rOk.settledUsd === b.rOk.settledUsd)
    check('🔴 🔴 장부 줄이 알림 없음과 같다', a.lines.join('|') === b.lines.join('|') && a.lines.length >= 4, a.lines.join(' | '))
    check('회차 집계 — 유료 2 · 정산 보류 0', a.tally.paid === 2 && b.tally.paid === 2 && a.tally.settleHeld === 0)
  }
} finally {
  globalThis.fetch = realFetch
  setMark(false)
  rmSync(ROOT, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass + fail}개 중 ${pass} 통과 · ${fail} 실패`)
process.exit(fail === 0 ? 0 : 1)
