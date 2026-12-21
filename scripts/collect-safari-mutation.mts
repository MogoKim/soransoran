#!/usr/bin/env tsx
/**
 * 🔴 **Safari 수집 변이 하네스**(12-14 S1 · 12-15 S2 세션 되쓰기 · 바퀴 마감) — 방어 하나를 지운 판마다 `collect-safari-check` 가 FAIL 해야 한다.
 *    살아남는 변이는 죽은 방어다. 지점을 못 찾은 변이(무효)도 실패다 — 겨냥 문자열이 0곳이면 그 방어는 아무도 지키지 않는다.
 *    파일을 제자리에서 바꾸므로 🔴 이 하네스가 도는 동안 같은 worktree 에서 다른 검사를 돌리지 않는다. 끝나면 원본 해시를 복원 · 확인한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const F = {
  adapter: 'scripts/lib/safari-browser.mts',
  pacing: 'scripts/lib/navercafe-pacing.mts',
  guard: 'src/lib/collect-guard.ts',
  store: 'scripts/lib/collect-guard-store.mts',
  collector: 'scripts/micro-seed-collect-navercafe.mts',
  runner: 'scripts/micro-seed-navercafe-run.mts',
  lib: 'scripts/lib/micro-seed-navercafe.mts',
  record: 'src/lib/collect-run-record.ts',
  lane: 'scripts/lib/navercafe-list-lane.mts',
  alert: 'scripts/lib/collect-alert.mts',
}
const CHECK = 'scripts/collect-safari-check.mts'
type Edit = { file: string; find: string; replace: string }
const MUTATIONS: { name: string; edits: Edit[] }[] = [
  // ① 화면 판정
  { name: '판정 — 카페 글 안에서도 보호조치 문구를 본다', edits: [{ file: F.adapter, find: "  if (host !== 'cafe.naver.com' && isNaverHost(host) && PROTECTION_RE.test(all)) return 'protection'", replace: "  if (PROTECTION_RE.test(all)) return 'protection'" }] },
  { name: '판정 — 보호조치를 보호장치에 넘기지 않음', edits: [{ file: F.adapter, find: '  if (block === null) return null', replace: "  if (block === null || block === 'protection') return null" }] },
  { name: '판정 — 429 를 403 으로', edits: [{ file: F.adapter, find: "  const status = block === 'rate-limit' ? 429 : 403", replace: '  const status = 403' }] },
  // ② 쿠키 단계
  { name: '쿠키 — 도메인 끝만 보고 남의 도메인에도 넣음', edits: [{ file: F.adapter, find: "    if (d.startsWith('.')) return host === d.slice(1) || host.endsWith(d)", replace: "    if (d.startsWith('.')) return host.endsWith(d.slice(1))" }] },
  { name: '쿠키 — 로그인 없는 이동 뒤 확인 끔', edits: [{ file: F.adapter, find: "        if (pageMode === 'anon') {", replace: '        if (false) {' }] },
  { name: '쿠키 — 계정 쿠키 빠져도 진행', edits: [{ file: F.adapter, find: '    if (missing.length > 0) throw', replace: '    if (missing.length < 0) throw' }] },
  // ③ 리듬
  { name: '리듬 — 하한 8초 없이 0 까지 줄임', edits: [{ file: F.pacing, find: '  return Math.max(DWELL_FLOOR_MS, Math.min(natural, Math.floor(share)))', replace: '  return Math.max(0, Math.min(natural, Math.floor(share)))' }] },
  { name: '리듬 — 예산을 보지 않음', edits: [{ file: F.pacing, find: '  return Math.max(DWELL_FLOOR_MS, Math.min(natural, Math.floor(share)))', replace: '  return Math.max(DWELL_FLOOR_MS, natural)' }] },
  { name: '리듬 — 남은 카페 수로 나누지 않음', edits: [{ file: F.pacing, find: '  return input.nowMs + Math.max(0, end - input.nowMs) / left', replace: '  return input.nowMs + Math.max(0, end - input.nowMs)' }] },
  { name: '리듬 — 예산이 공급 시각을 넘김', edits: [{ file: F.pacing, find: 'export const CYCLE_READ_BUDGET_MS = 12.5 * 60_000', replace: 'export const CYCLE_READ_BUDGET_MS = 20 * 60_000' }] },
  { name: '리듬 — 씨앗 무시(늘 같은 순서)', edits: [{ file: F.pacing, find: '    const j = Math.floor(rand() * (i + 1))', replace: '    const j = i' }] },
  { name: '리듬 — 수집기가 머물지 않음', edits: [{ file: F.collector, find: '      if (dwell > 0) await sleep(dwell)', replace: '' }] },
  { name: '리듬 — 마지막 글 뒤에도 머묾', edits: [{ file: F.collector, find: '      const dwell = remaining === 0 ? 0\n', replace: '      const dwell = false ? 0\n' }] },
  { name: '리듬 — 실행기가 순서를 섞지 않음', edits: [{ file: F.runner, find: 'for (const [i, s] of order.entries()) {', replace: 'for (const [i, s] of COLLECT_SOURCES.entries()) {' }] },
  { name: '리듬 — 실행기가 바퀴 시각을 넘기지 않음', edits: [{ file: F.runner, find: '[CYCLE_STARTED_AT_ENV]: String(cycleStartedAt), ', replace: '' }] },
  // ④ 차단기
  { name: '차단기 — 403 사람 해제로 되돌림', edits: [{ file: F.guard, find: '  FORBIDDEN: { threshold: 1, cooldownMs: 40 * 60_000, requiresHuman: false },', replace: '  FORBIDDEN: { threshold: 1, cooldownMs: 40 * 60_000, requiresHuman: true },' }] },
  { name: '차단기 — 403 쿨다운 24h', edits: [{ file: F.guard, find: '  FORBIDDEN: { threshold: 1, cooldownMs: 40 * 60_000, requiresHuman: false },', replace: '  FORBIDDEN: { threshold: 1, cooldownMs: 24 * 3600_000, requiresHuman: false },' }] },
  { name: '차단기 — 403 쿨다운 50분(다음 바퀴를 놓친다)', edits: [{ file: F.guard, find: '  FORBIDDEN: { threshold: 1, cooldownMs: 40 * 60_000, requiresHuman: false },', replace: '  FORBIDDEN: { threshold: 1, cooldownMs: 50 * 60_000, requiresHuman: false },' }] },
  { name: '판정 — 긴 글도 제목만으로 막힘', edits: [{ file: F.adapter, find: '  if (all.trim().length >= SHORT_PAGE_CHARS) return null\n', replace: '' }] },
  { name: '판정 — 네이버 경계 없이 끝 글자만', edits: [{ file: F.adapter, find: "  return host === 'naver.com' || host.endsWith('.naver.com')", replace: "  return host.endsWith('naver.com')" }] },
  { name: '분류 — 숫자 code 를 글자로 바꾸지 않음', edits: [{ file: F.store, find: "    const raw = String(e.code ?? e.cause?.code ?? e.message ?? '')", replace: "    const raw = (e.code ?? e.cause?.code ?? e.message ?? '') as string" }] },
  { name: '분류 — fetch 시간 초과를 NETWORK 로 안 셈', edits: [{ file: F.store, find: "    if (/timeout/i.test(raw) || e.name === 'TimeoutError') return 'NETWORK'", replace: "    if (/timeout/i.test(raw)) return 'NETWORK'" }] },
  { name: '드라이버 — 끊긴 요청을 시간 초과로 바꾸지 않음', edits: [{ file: F.adapter, find: "      if (name === 'TimeoutError' || name === 'AbortError') throw new WebDriverError", replace: "      if (name === 'never') throw new WebDriverError" }] },
  // ⑤ 수집기 멈춤
  { name: '멈춤 — 본문 연달아 빔에도 계속', edits: [{ file: F.collector, find: '        if (emptyInRow >= EMPTY_BODY_STOP) {', replace: '        if (false) {' }] },
  { name: '멈춤 — 빈 본문 수를 되돌리지 않음(띄엄띄엄도 멈춤)', edits: [{ file: F.collector, find: '\n      emptyInRow = 0\n', replace: '\n' }] },
  { name: '멈춤 — 본문 단계 막힘을 그 자리에서 던짐(읽은 글 버림)', edits: [{ file: F.collector, find: '          detailStop = e\n', replace: '          throw e\n' }] },
  { name: '멈춤 — 막힘 사유를 끝에 던지지 않음', edits: [{ file: F.collector, find: '  if (detailStop !== null) throw detailStop\n', replace: '' }] },
  { name: '멈춤 — 보호조치에 다른 카페를 열지 않음', edits: [{ file: F.collector, find: "        if (sourceIdOf(s.id) !== source) await settleRequest(sourceIdOf(s.id), at, { ok: false, cls: 'FORBIDDEN' })", replace: '        void s' }] },
  { name: '알림 — 이미 열린 차단기 회차도 알림', edits: [{ file: F.collector, find: "      const alert = e instanceof GuardedNavigationError && e.phase === 'reserve' ? undefined : BLOCK_ALERT[code]", replace: '      const alert = BLOCK_ALERT[code]' }] },
  // ⑦ 세션 정본 되쓰기(S2 ④)
  { name: '되쓰기 — 이번 쿠키에 인증 쿠키가 없어도 덮음', edits: [{ file: F.adapter, find: '  if (missing.length > 0) return { ok: false, reason: `인증 — 이번에 읽은 쿠키에', replace: '  if (false) return { ok: false, reason: `인증 — 이번에 읽은 쿠키에' }] },
  { name: '되쓰기 — 합친 결과의 인증(만료)을 안 봄', edits: [{ file: F.adapter, find: '  if (!auth.ok) return { ok: false, reason: `인증 — ${auth.reason}` }', replace: '  if (false) return { ok: false, reason: `인증 — ${auth.reason}` }' }] },
  { name: '되쓰기 — 만료가 당겨져도 덮음', edits: [{ file: F.adapter, find: 'expiryRank(next.expires) < expiryRank(c.expires)', replace: 'false' }] },
  { name: '되쓰기 — 세션 쿠키를 끝 없음으로 보지 않음', edits: [{ file: F.adapter, find: "const expiryRank = (e: number | undefined): number => (typeof e === 'number' && e > 0 ? Math.floor(e) : Number.POSITIVE_INFINITY)", replace: "const expiryRank = (e: number | undefined): number => (typeof e === 'number' && e > 0 ? Math.floor(e) : 0)" }] },
  { name: '되쓰기 — 지금 정본 모양을 안 봄', edits: [{ file: F.adapter, find: "  if (judgeStorageStateShape(oldText) !== 'ok') return", replace: '  if (false) return' }] },
  { name: '되쓰기 — 600 을 맞추지 않음', edits: [{ file: F.adapter, find: '    writeFileSync(tmp, data, { mode: SESSION_FILE_MODE })\n    chmodSync(tmp, SESSION_FILE_MODE)\n', replace: '    writeFileSync(tmp, data, { mode: 0o644 })\n    chmodSync(tmp, 0o644)\n' }] },
  { name: '되쓰기 — 직전 사본 없이 덮음', edits: [{ file: F.adapter, find: '  writeFile600Atomic(sessionBackupPathOf(path), oldBytes)\n', replace: '' }] },
  { name: '되쓰기 — 바뀐 것이 없어도 덮음(사본이 매번 바뀜)', edits: [{ file: F.adapter, find: '  if (!plan.changed) return { written: false, reason: `바뀐 쿠키가 없다${kept}` }\n', replace: '' }] },
  { name: '되쓰기 — 로그인 없는 단계 쿠키도 읽음', edits: [{ file: F.adapter, find: "      if (mode !== 'account') return null\n", replace: '' }] },
  { name: '되쓰기 — 하루 지난 사본을 지우지 않음', edits: [{ file: F.adapter, find: "  if (now.getTime() - mtimeMs <= SESSION_BACKUP_KEEP_MS) return 'kept'", replace: "  return 'kept'" }] },
  { name: '되쓰기 — 비정상 종료 회차도 되씀(닫을 때 바로 씀)', edits: [{ file: F.collector, find: '      freshAccountCookies = await browser.accountCookies().catch(() => null)\n', replace: '      freshAccountCookies = await browser.accountCookies().catch(() => null)\n      if (freshAccountCookies !== null && sessionPath !== null) writeBackSession(sessionPath, freshAccountCookies, new Date())\n' }] },
  { name: '되쓰기 ③-가 — 날짜 있는 인증 쿠키를 만료 없는 새 쿠키로 덮음(예고가 꺼짐)', edits: [{ file: F.adapter, find: "  const keptDated = freshStorage.filter((c) => datedAuthKeys.has(cookieKeyOf(c)) && !(typeof c.expires === 'number' && c.expires > 0))", replace: '  const keptDated: StorageCookie[] = []' }] },
  { name: '되쓰기 — 실패 회차(본문 0)에도 사본을 지움', edits: [{ file: F.adapter, find: '  return input.loggedIn && input.bodyRows >= 1', replace: '  return input.loggedIn' }] },
  { name: '되쓰기 — 수집기가 사본 정리 조건 없이 지움', edits: [{ file: F.collector, find: '\n    && sessionBackupPurgeAllowed({ loggedIn: freshAccountCookies !== null, bodyRows: runRecord?.bodyRows ?? 0 })) {', replace: ') {' }] },
  { name: '되쓰기 — 수집기가 사본 정리를 부르지 않음', edits: [{ file: F.collector, find: "      if (purgeSessionBackup(sessionPath, new Date()) === 'removed')", replace: '      if ((false as boolean))' }] },
  // ⑧ 바퀴 마감 하나(S2 ⑤)
  { name: '마감 — 상세 단계가 바퀴 마감을 안 봄', edits: [{ file: F.collector, find: '      if (Date.now() > readUntilMs) {', replace: '      if ((false as boolean)) {' }] },
  { name: '마감 — 마감에 그 자리에서 던짐(읽은 글 버림)', edits: [{ file: F.collector, find: '        deadlineLeft = plan.picked.length - idx\n', replace: "        throw new Error('실행 timeout')\n" }] },
  { name: '마감 (e) — 본문을 읽고 마감에 멈춰도 실패로', edits: [{ file: F.pacing, find: '  return input.deadlineLeft !== null && input.bodyRows === 0', replace: '  return input.deadlineLeft !== null' }] },
  { name: '마감 (e) — 마감 멈춤을 막힘 변수로 다시 묶음(끝에서 던짐)', edits: [{ file: F.collector, find: '        markRun({ deadlineLeft })\n', replace: "        markRun({ deadlineLeft })\n        detailStop = new Error('실행 timeout')\n" }] },
  { name: '마감 (e) — 관측 칸을 남기지 않음', edits: [{ file: F.collector, find: '        markRun({ deadlineLeft })\n', replace: '' }] },
  { name: '마감 (f) — 본문 0편 마감도 정상 종료', edits: [{ file: F.pacing, find: '  return input.deadlineLeft !== null && input.bodyRows === 0', replace: '  return input.deadlineLeft !== null && input.bodyRows < 0' }] },
  { name: '마감 (f) — 본문 0편 마감에 던지지 않음', edits: [{ file: F.collector, find: '    throw new CycleDeadlineStop(`실행 timeout — 바퀴 마감을 넘겼다(본문 0편', replace: '    console.log(`실행 timeout — 바퀴 마감을 넘겼다(본문 0편' }] },
  { name: '마감 (f) — 본문 0편 마감을 NETWORK 로 적음', edits: [{ file: F.record, find: "  if (input.cycleDeadline === true) return 'OTHER'\n", replace: '' }] },
  { name: '마감 (f) — 수집기가 마감 예외를 실패 코드에 넘기지 않음', edits: [{ file: F.collector, find: '      cycleDeadline: e instanceof CycleDeadlineStop,\n', replace: '' }] },
  { name: '마감 (f) — 목록 단계 마감이 보통 예외(NETWORK)', edits: [{ file: F.lane, find: "throw new CycleDeadlineStop('실행 timeout — 바퀴 마감 뒤라", replace: "throw new Error('실행 timeout — 바퀴 마감 뒤라" }] },
  { name: '마감 — 끝나지 않은 회차 나이가 옛 15분 리터럴', edits: [{ file: F.record, find: 'export const RUN_STARTED_STALE_MS = 12.5 * 60_000 + 5 * 60_000', replace: 'export const RUN_STARTED_STALE_MS = 15 * 60_000' }] },
  { name: '마감 (g) — 403 막힘을 마감처럼 정상 종료로', edits: [{ file: F.collector, find: '          detailStop = e\n', replace: '          deadlineLeft = 1\n' }] },
  { name: '마감 — 카페마다 지금부터 새 시계(옛 카페당 timeout)', edits: [{ file: F.collector, find: 'const readUntilMs = cycleDeadlineMs({ nowMs: Date.now(), cycleStartedAtMs: slot.cycleStartedAtMs })', replace: 'const readUntilMs = cycleDeadlineMs({ nowMs: Date.now(), cycleStartedAtMs: null })' }] },
  { name: '마감 — 목록 단계가 다른 시계를 봄', edits: [{ file: F.collector, find: 'timedOut: () => Date.now() > readUntilMs,', replace: 'timedOut: () => Date.now() > readUntilMs + 150_000,' }] },
  { name: '마감 — 헬퍼가 바퀴 시작을 무시', edits: [{ file: F.pacing, find: '  return (input.cycleStartedAtMs ?? input.nowMs) + CYCLE_READ_BUDGET_MS', replace: '  return input.nowMs + CYCLE_READ_BUDGET_MS' }] },
  { name: '마감 — 락 TTL 이 마무리 여유를 잃음', edits: [{ file: F.lib, find: 'export const LOCK_MAX_AGE_MS = 2 * CYCLE_READ_BUDGET_MS + 5 * 60_000', replace: 'export const LOCK_MAX_AGE_MS = 2 * CYCLE_READ_BUDGET_MS' }] },
  // ⑨ 답하지 않는 Safari(12-21)
  { name: '다시 열기 — 끄고 다시 열지 않음', edits: [{ file: F.adapter, find: 'if (opts.quitStaleSafari === undefined || !isStaleSafariError(cause)) throw e', replace: 'if (e !== undefined) throw e' }] },
  { name: '다시 열기 — 아무 실패에나 Safari 를 끔', edits: [{ file: F.adapter, find: 'if (opts.quitStaleSafari === undefined || !isStaleSafariError(cause)) throw e', replace: 'if (opts.quitStaleSafari === undefined) throw e' }] },
  { name: '다시 열기 — 오류 코드를 안 봄', edits: [{ file: F.adapter, find: "  && e.code === 'session not created' && ", replace: '  && ' }] },
  { name: '다시 열기 — 못 껐는데도 다시 엶', edits: [{ file: F.adapter, find: '    if (!(await opts.quitStaleSafari())) throw e', replace: '    await opts.quitStaleSafari()' }] },
  { name: '다시 열기 — 원래 까닭을 잃음(판정이 늘 거짓)', edits: [{ file: F.adapter, find: ", { cause: e })\n  }\n  const S = ", replace: ')\n  }\n  const S = ' }] },
  { name: '다시 열기 — 손 실행에서도 Safari 를 끔', edits: [{ file: F.collector, find: 'quitStaleSafari: slot.cycleStartedAtMs === null ? undefined : quitSafari,', replace: 'quitStaleSafari: quitSafari,' }] },
  { name: '바퀴 알림 — 한 곳만 실패해도 참', edits: [{ file: F.record, find: 'runsBySource.length > 0 && runsBySource.every((runs) => {', replace: 'runsBySource.length > 0 && runsBySource.some((runs) => {' }] },
  { name: '바퀴 알림 — 앞 바퀴 회차까지 봄', edits: [{ file: F.record, find: '    const mine = runs.filter((r) => Date.parse(r.startedAt) >= sinceMs)', replace: '    const mine = runs' }] },
  { name: '바퀴 알림 — 실패 코드를 안 봄', edits: [{ file: F.record, find: "mine.every((r) => r.status === 'failed' && r.code === 'RUNTIME_DEPENDENCY')", replace: "mine.every((r) => r.status === 'failed')" }] },
  { name: '바퀴 알림 — 실행기가 보내지 않음', edits: [{ file: F.runner, find: '  await notifyOncePerDay(key, alert)\n', replace: '' }] },
  { name: '알림 — 하루 한 번을 안 지킴', edits: [{ file: F.alert, find: '    if (!alertDueToday(sent, key, today)) {', replace: '    if ((false as boolean)) {' }] },
  { name: '알림 — 못 보냈는데 보냈다고 적음', edits: [{ file: F.alert, find: '    if (!r.sent) return\n', replace: '' }] },
]

const sha = (f: string): string => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const files = [...new Set(MUTATIONS.flatMap((m) => m.edits.map((e) => e.file)))]
/** 🔴 강제 종료 대비 백업 — 앞 실행이 남긴 백업이 있으면 그것으로 먼저 되돌린 뒤 시작한다 */
const BACKUP = join(tmpdir(), `collect-safari-mutation-backup-${createHash('sha256').update(ROOT).digest('hex').slice(0, 12)}`)
if (existsSync(BACKUP)) {
  for (const f of files) {
    const b = join(BACKUP, f.replace(/\//g, '__'))
    if (existsSync(b)) writeFileSync(join(ROOT, f), readFileSync(b, 'utf-8'), 'utf-8')
  }
  console.log(`  ⚠️ 앞 실행이 남긴 백업으로 원본을 되돌렸다 — ${BACKUP}`)
}
mkdirSync(BACKUP, { recursive: true })
for (const f of files) writeFileSync(join(BACKUP, f.replace(/\//g, '__')), readFileSync(join(ROOT, f), 'utf-8'), 'utf-8')
const original = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf-8')]))
const hashes = new Map(files.map((f) => [f, sha(f)]))
let caught = 0
let survived = 0
let invalid = 0
try {
  for (const m of MUTATIONS) {
    const next = new Map(original)
    let ok = true
    for (const e of m.edits) {
      const t = next.get(e.file)!
      if (t.split(e.find).length !== 2) { ok = false; break }
      next.set(e.file, t.replace(e.find, e.replace))
    }
    if (!ok) { invalid += 1; console.log(`  ⚠️ 무효 — 지점을 찾지 못했다(0곳 또는 여러 곳): ${m.name}`); continue }
    for (const [f, t] of next) writeFileSync(join(ROOT, f), t, 'utf-8')
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, CHECK)], { cwd: ROOT, encoding: 'utf-8' })
    for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
    if (r.status !== 0) { caught += 1; console.log(`  ✅ 잡음 — ${m.name}`) } else { survived += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
  }
} finally {
  for (const [f, t] of original) writeFileSync(join(ROOT, f), t, 'utf-8')
}
const restored = files.every((f) => sha(f) === hashes.get(f))
if (restored) rmSync(BACKUP, { recursive: true, force: true })
console.log(`\n${survived === 0 && invalid === 0 && restored ? '✅' : '🔴'} 변이 ${MUTATIONS.length}개 — 잡음 ${caught} · 살아남음 ${survived} · 무효 ${invalid} · 원본 해시 복원 ${restored ? '확인' : '실패'}`)
process.exit(survived === 0 && invalid === 0 && restored ? 0 : 1)
