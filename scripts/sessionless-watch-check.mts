#!/usr/bin/env tsx
/**
 * **세션 없이 도는 확인** 검사 — 순수 판정(W1 · W2 · W3 · 하루 한 번) + IO(쓰기 · 전송 경계) + runner-recover 연결
 *
 *   npx tsx scripts/sessionless-watch-check.mts
 *
 * 🔴 DB · 네트워크 · launchctl 0 — IO 는 임시 디렉터리와 가짜 읽기 · 가짜 전송으로 잰다(git 실패 경로만 진짜 git 을 부른다).
 * 🔴 변이 하네스(`sessionless-watch-mutation`)가 `WATCH_JUDGE_MODULE` · `WATCH_RUN_MODULE` · `WATCH_RECOVER_FILE` 로 사본을 주입한다.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const J = (await import(process.env.WATCH_JUDGE_MODULE ?? '../src/lib/sessionless-watch')) as typeof import('../src/lib/sessionless-watch')
const R = (await import(process.env.WATCH_RUN_MODULE ?? './lib/sessionless-watch-run.mjs')) as typeof import('./lib/sessionless-watch-run.mjs')

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok || detail === '' ? '' : ` — ${detail}`}`)
}

const at = (day: string, hm: string): number => Date.parse(`${day}T${hm}:00+09:00`)
const D = '2026-12-12'
const PREV = '2026-12-11'
const SINCE = at('2026-12-01', '00:00')
const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)
type Facts = Parameters<typeof J.judgeSessionlessWatch>[0]
const facts = (o: Partial<Facts> & { nowMs: number }): Facts => ({
  watchSinceMs: SINCE, files: new Set<string>(), deploy: null, lastPersonaPostAtMs: null, ...o,
})
const codes = (f: Facts): string[] => J.judgeSessionlessWatch(f).alerts.map((a) => a.code)
const has = (f: Facts, code: string): boolean => codes(f).includes(code)

// ── 0. 시각 계산
console.log('\n── 0. KST 날짜 · 분')
check('UTC 15:30(12-11) 은 KST 12-12 00:30', J.kstDayOf(Date.parse('2026-12-11T15:30:00Z')) === D && J.kstMinuteOf(Date.parse('2026-12-11T15:30:00Z')) === 30)
check('kstAtMs 는 KST 자정 + 분', J.kstAtMs(D, 19 * 60 + 43) === at(D, '19:43'))

// ── 1. W1 세션 점검 놓침
console.log('\n── 1. W1 저녁 사전 점검 · 아침 보고')
check('20:15 · 신호 없음 → W1_PRE', has(facts({ nowMs: at(D, '20:15') }), 'W1_PRE'))
check('22:29 · 신호 없음 → W1_PRE', has(facts({ nowMs: at(D, '22:29') }), 'W1_PRE'))
check('20:14 → 아직 안 본다', !has(facts({ nowMs: at(D, '20:14') }), 'W1_PRE'))
check('22:30 → 창 밖(배포 직전에 헛알림 0)', !has(facts({ nowMs: at(D, '22:30') }), 'W1_PRE'))
check('오늘 beat-pre 있음 → 알림 0', !has(facts({ nowMs: at(D, '21:00'), files: new Set([J.beatFileOf(D, 'pre')]) }), 'W1_PRE'))
check('🔴 어제 beat-pre 는 오늘을 채우지 않는다', has(facts({ nowMs: at(D, '21:00'), files: new Set([J.beatFileOf(PREV, 'pre')]) }), 'W1_PRE'))
check('🔴 beat-am 은 저녁 신호가 아니다', has(facts({ nowMs: at(D, '21:00'), files: new Set([J.beatFileOf(D, 'am')]) }), 'W1_PRE'))
check('08:30 · 신호 없음 → W1_AM', has(facts({ nowMs: at(D, '08:30') }), 'W1_AM'))
check('10:00 → 창 밖', !has(facts({ nowMs: at(D, '10:00') }), 'W1_AM'))
check('오늘 beat-am 있음 → 알림 0', !has(facts({ nowMs: at(D, '09:00'), files: new Set([J.beatFileOf(D, 'am')]) }), 'W1_AM'))
check('감시 설치가 19:43 뒤 → 그 회차는 안 본다', !has(facts({ nowMs: at(D, '21:00'), watchSinceMs: at(D, '19:44') }), 'W1_PRE'))
check('감시 설치가 19:43 그 시각 → 본다', has(facts({ nowMs: at(D, '21:00'), watchSinceMs: at(D, '19:43') }), 'W1_PRE'))
check('설치 시각 모름 → 안 본다', !has(facts({ nowMs: at(D, '21:00'), watchSinceMs: null }), 'W1_PRE'))
check('🔴 하루 한 번 — 오늘 표식 있으면 0', !has(facts({ nowMs: at(D, '21:30'), files: new Set([J.alertedFileOf(D, 'W1_PRE')]) }), 'W1_PRE'))
check('🔴 어제 표식은 오늘을 막지 않는다', has(facts({ nowMs: at(D, '21:30'), files: new Set([J.alertedFileOf(PREV, 'W1_PRE')]) }), 'W1_PRE'))
{
  const a = J.judgeSessionlessWatch(facts({ nowMs: at(D, '21:00') })).alerts.find((x) => x.code === 'W1_PRE')
  check('알림 표식 이름 = alerted-<오늘>-W1_PRE', a?.marker === `alerted-${D}-W1_PRE`)
  check('알림에 창업자가 할 일 한 줄', (a?.next ?? '').includes('메인 세션을 새로 열고'))
}

// ── 2. W2 배포 놓침
console.log('\n── 2. W2 배포 놓침(배포 밤 = 어제)')
const miss = { runtimeHead: HEAD_A, mainHead: HEAD_B, mainCommittedAtMs: at(PREV, '21:00') }
check('01:15 · main 21:00 합침 · runtime 다름 → W2', has(facts({ nowMs: at(D, '01:15'), deploy: miss }), 'W2_DEPLOY'))
check('06:59 → W2', has(facts({ nowMs: at(D, '06:59'), deploy: miss }), 'W2_DEPLOY'))
check('01:14 → 배포 · post-check 중 · 안 본다', !has(facts({ nowMs: at(D, '01:14'), deploy: miss }), 'W2_DEPLOY'))
check('07:00 → 창 밖', !has(facts({ nowMs: at(D, '07:00'), deploy: miss }), 'W2_DEPLOY'))
check('🔴 git 을 못 읽음(null) → 알림 0(모름은 다름이 아니다)', !has(facts({ nowMs: at(D, '02:00'), deploy: null }), 'W2_DEPLOY'))
check('runtime = main 끝 → 0', !has(facts({ nowMs: at(D, '02:00'), deploy: { ...miss, runtimeHead: HEAD_B } }), 'W2_DEPLOY'))
check('main 끝이 22:30 에 합쳐짐 → 다음 밤 대상 · 0', !has(facts({ nowMs: at(D, '02:00'), deploy: { ...miss, mainCommittedAtMs: at(PREV, '22:30') } }), 'W2_DEPLOY'))
check('main 끝이 22:29 → W2', has(facts({ nowMs: at(D, '02:00'), deploy: { ...miss, mainCommittedAtMs: at(PREV, '22:29') } }), 'W2_DEPLOY'))
check('보류 표식 hold-<어젯밤> → 0', !has(facts({ nowMs: at(D, '02:00'), deploy: miss, files: new Set([J.holdFileOf(PREV)]) }), 'W2_DEPLOY'))
check('🔴 hold-<오늘> 은 어젯밤을 막지 않는다', has(facts({ nowMs: at(D, '02:00'), deploy: miss, files: new Set([J.holdFileOf(D)]) }), 'W2_DEPLOY'))
check('감시 설치가 어젯밤 22:30 뒤 → 안 본다', !has(facts({ nowMs: at(D, '02:00'), deploy: miss, watchSinceMs: at(PREV, '23:00') }), 'W2_DEPLOY'))
{
  const a = J.judgeSessionlessWatch(facts({ nowMs: at(D, '02:00'), deploy: miss })).alerts[0]
  check('🔴 W2 표식은 배포 밤 날짜로(alerted-<어젯밤>-W2_DEPLOY)', a?.marker === `alerted-${PREV}-W2_DEPLOY`)
  check('하루 한 번 — 같은 밤 표식 있으면 0', !has(facts({ nowMs: at(D, '03:00'), deploy: miss, files: new Set([`alerted-${PREV}-W2_DEPLOY`]) }), 'W2_DEPLOY'))
}

// ── 3. W3 발행 멈춤
console.log('\n── 3. W3 발행 멈춤(3시간)')
const H3 = 3 * 60 * 60_000
check('09:00 · 마지막 공개 3시간 1분 전 → W3', has(facts({ nowMs: at(D, '09:00'), lastPersonaPostAtMs: at(D, '09:00') - H3 - 60_000 }), 'W3_PUBLISH'))
check('정확히 3시간 → 0', !has(facts({ nowMs: at(D, '15:00'), lastPersonaPostAtMs: at(D, '15:00') - H3 }), 'W3_PUBLISH'))
check('🔴 마지막 공개 모름(null) → 0', !has(facts({ nowMs: at(D, '15:00'), lastPersonaPostAtMs: null }), 'W3_PUBLISH'))
check('08:59 → 창 밖(밤 공백은 정상)', !has(facts({ nowMs: at(D, '08:59'), lastPersonaPostAtMs: at(PREV, '23:00') }), 'W3_PUBLISH'))
check('23:00 → 창 밖', !has(facts({ nowMs: at(D, '23:00'), lastPersonaPostAtMs: at(D, '12:00') }), 'W3_PUBLISH'))
check('하루 한 번', !has(facts({ nowMs: at(D, '15:00'), lastPersonaPostAtMs: at(D, '10:00'), files: new Set([J.alertedFileOf(D, 'W3_PUBLISH')]) }), 'W3_PUBLISH'))
check('🔴 W3 는 설치 표식과 무관(DB 사실만)', has(facts({ nowMs: at(D, '15:00'), lastPersonaPostAtMs: at(D, '10:00'), watchSinceMs: null }), 'W3_PUBLISH'))

// ── 4. IO — 쓰기 · 전송 경계
console.log('\n── 4. IO(임시 디렉터리 · 가짜 읽기 · 가짜 전송)')
const tmp = mkdtempSync(join(tmpdir(), 'sessionless-watch-'))
try {
  type Sent = { code: string; dryRun: boolean }
  const mk = (sub: string): string => join(tmp, sub)
  const io = (sent: Sent[], ok: boolean, calls: { deploy: number; post: number }, extra: { locked?: boolean; last?: number | null; deploy?: Facts['deploy'] } = {}) => ({
    readDeploy: () => { calls.deploy++; return extra.deploy ?? null },
    readLastPost: async () => { calls.post++; return extra.last ?? null },
    sendAlert: async (a: { code: string }, dryRun: boolean) => { sent.push({ code: a.code, dryRun }); return { sent: ok && !dryRun, reason: ok ? 'ok' : 'HTTP 500' } },
    deployLocked: () => extra.locked ?? false,
  })

  {
    const dir = mk('dry')
    const sent: Sent[] = []; const calls = { deploy: 0, post: 0 }
    await R.runSessionlessWatch({ apply: false, now: new Date(at(D, '15:00')), dir, io: io(sent, true, calls, { last: at(D, '10:00') }) })
    let files: string[] = []
    try { files = readdirSync(dir) } catch { files = [] }
    check('🔴 dry-run → 파일 쓰기 0(설치 표식도 없음)', files.length === 0, files.join(','))
    check('🔴 dry-run → 전송은 dryRun:true 로만', sent.length === 1 && sent[0]!.dryRun === true, JSON.stringify(sent))
  }
  {
    const dir = mk('apply')
    const calls = { deploy: 0, post: 0 }
    const s1: Sent[] = []
    const r1 = await R.runSessionlessWatch({ apply: true, now: new Date(at(D, '15:00')), dir, io: io(s1, true, calls, { last: at(D, '10:00') }) })
    check('apply 첫 회차 → watch-since 를 남긴다', readdirSync(dir).includes('watch-since'))
    check('apply · 전송 성공 → alerted 표식', readdirSync(dir).includes(`alerted-${D}-W3_PUBLISH`), readdirSync(dir).join(','))
    check('전송은 dryRun:false', s1.length === 1 && s1[0]!.dryRun === false)
    check('결과 줄에 🔔', r1.lines.some((l) => l.includes('🔔') && l.includes('W3_PUBLISH')))
    const s2: Sent[] = []
    await R.runSessionlessWatch({ apply: true, now: new Date(at(D, '15:30')), dir, io: io(s2, true, calls, { last: at(D, '10:00') }) })
    check('🔴 같은 날 다음 회차 → 전송 0', s2.length === 0, JSON.stringify(s2))
  }
  {
    const dir = mk('fail')
    const calls = { deploy: 0, post: 0 }
    const s1: Sent[] = []
    const r1 = await R.runSessionlessWatch({ apply: true, now: new Date(at(D, '15:00')), dir, io: io(s1, false, calls, { last: at(D, '10:00') }) })
    check('🔴 전송 실패 → alerted 표식 0', !readdirSync(dir).some((f) => f.startsWith('alerted-')))
    check('전송 실패 줄은 🔴', r1.lines.some((l) => l.includes('🔴') && l.includes('전송 실패')))
    const s2: Sent[] = []
    await R.runSessionlessWatch({ apply: true, now: new Date(at(D, '15:30')), dir, io: io(s2, true, calls, { last: at(D, '10:00') }) })
    check('🔴 전송 실패 다음 회차 → 다시 보낸다', s2.length === 1)
  }
  {
    const calls = { deploy: 0, post: 0 }
    await R.runSessionlessWatch({ apply: false, now: new Date(at(D, '15:00')), dir: mk('w'), io: io([], true, calls) })
    check('🔴 W2 창 밖 → git 을 부르지 않는다', calls.deploy === 0)
    check('W3 창 안 → DB 를 읽는다', calls.post === 1)
    const c2 = { deploy: 0, post: 0 }
    await R.runSessionlessWatch({ apply: false, now: new Date(at(D, '02:00')), dir: mk('w2'), io: io([], true, c2) })
    check('W2 창 안 → git 을 읽는다', c2.deploy === 1)
    check('🔴 W3 창 밖 → DB 를 읽지 않는다', c2.post === 0)
    const c3 = { deploy: 0, post: 0 }
    const r3 = await R.runSessionlessWatch({ apply: false, now: new Date(at(D, '02:00')), dir: mk('w3'), io: io([], true, c3, { locked: true }) })
    check('🔴 배포 잠금 중 → git 을 부르지 않는다', c3.deploy === 0 && r3.lines.some((l) => l.includes('배포 잠금')))
  }
  {
    // 🔴 진짜 git 실패 경로 — 저장소가 아닌 디렉터리에서 읽으면 모름(null)이어야 한다(「다름」으로 읽지 않는다)
    const dir = mk('git')
    const sent: Sent[] = []
    const fakeOnlySend = { sendAlert: async (a: { code: string }, dryRun: boolean) => { sent.push({ code: a.code, dryRun }); return { sent: false, reason: 'dry-run' } }, deployLocked: () => false, readLastPost: async () => null }
    const cwd = mkdtempSync(join(tmpdir(), 'not-a-repo-'))
    try {
      // 설치 표식이 어젯밤 전이어야 W2 를 본다 — 직접 쓴다
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'watch-since'), `${new Date(SINCE).toISOString()}\n`)
      const r = await R.runSessionlessWatch({ apply: false, now: new Date(at(D, '02:00')), dir, cwd, io: fakeOnlySend })
      check('🔴 진짜 git 실패(저장소 아님) → W2 알림 0 · 모름 메모', sent.length === 0 && r.lines.some((l) => l.includes('git 을 읽지 못했다')), r.lines.join(' | '))
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

// ── 5. runner-recover 연결(본 동작과 섞지 않는다)
console.log('\n── 5. runner-recover 연결')
const rec = readFileSync(process.env.WATCH_RECOVER_FILE ?? join(here, 'runner-recover.mts'), 'utf-8')
const watchAt = rec.indexOf("await import('./lib/sessionless-watch-run.mjs')")
const loopEnd = rec.lastIndexOf('for (const label of RECOVERABLE_LABELS)')
const exitAt = rec.indexOf('process.exit(failed > 0 ? 1 : 0)')
check('runner-recover 가 확인 단계를 부른다(1곳)', rec.split("await import('./lib/sessionless-watch-run.mjs')").length - 1 === 1)
check('확인 단계는 복구 반복 뒤 · 종료 전', loopEnd >= 0 && watchAt > loopEnd && exitAt > watchAt)
{
  const block = rec.slice(rec.lastIndexOf('try {', watchAt), exitAt)
  check('🔴 확인 단계는 failed 를 올리지 않는다(종료 코드 불변)', !/failed\s*\+=/.test(block), block)
  check('🔴 확인 단계는 apply 를 그대로 넘긴다(dry-run 이면 전송 0)', /runSessionlessWatch\(\{ apply: APPLY, now: NOW \}\)/.test(block))
}
const run = readFileSync(process.env.WATCH_RUN_MODULE ?? join(here, 'lib', 'sessionless-watch-run.mts'), 'utf-8')
check('🔴 IO 모듈은 launchctl 을 부르지 않는다', !/LAUNCHCTL_PATH|runner-wake|'launchctl'|\/bin\/launchctl|kickstart'/.test(run))
check('🔴 IO 모듈 DB 는 읽기만(findFirst)', !/\.(create|update|upsert|delete)(Many)?\(|\$executeRaw|\$queryRaw/.test(run))
check('전송 심각도는 BLOCKED 하나', (run.match(/severity: '([A-Z]+)'/g) ?? []).every((s) => s.includes('BLOCKED')) && run.includes("severity: 'BLOCKED'"))

console.log(`\n${fail === 0 ? '✅ PASS' : '❌ FAIL'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
