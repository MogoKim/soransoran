#!/usr/bin/env tsx
/**
 * 예약 글 실행기 · 끝점 — **변이 시험** (막는 줄 하나를 바꾸면 operator-schedule-runner-check 가 반드시 FAIL 해야 한다)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-runner-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    `OPERATOR_SCHEDULE_TX_MODULE` 로 주입한다. 시작 · 끝에 원본 sha256 을 대조한다.
 * 🔴 결과 줄이 찍히고 FAIL 이 1 이상일 때만 "잡았다" 로 센다 — 사본이 깨져 실행 오류로 죽은 것은 잡은 것이 아니다.
 * 🔴 바꿀 문자열은 원본에 정확히 1곳 있어야 한다(0곳 = 죽은 방어 · 겨냥 파일을 고치면 이 목록도 같이 고친다).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const libDir = join(root, 'src/lib')
const target = join(libDir, 'operator-schedule-tx.ts')
const sha = (): string => createHash('sha256').update(readFileSync(target)).digest('hex')
const startHash = sha()
const source = readFileSync(target, 'utf-8')
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

type Mutation = { id: string; name: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  // S4 · 비밀
  { id: 'E1', name: '비밀 검사 제거', from: '  if (!validCleanupAuthorization(args.authorization, args.secret)) return { status: 401, body: null }\n', to: '' },
  { id: 'E2', name: '🔴 S4 — preview 에서도 실행', from: "  if (args.vercelEnv !== 'production') return", to: "  if (args.vercelEnv === 'development') return" },
  { id: 'E3', name: '환경 검사를 비밀 검사 앞으로', from: "  if (!validCleanupAuthorization(args.authorization, args.secret)) return { status: 401, body: null }\n  if (args.vercelEnv !== 'production') return { status: 200, body: { ok: true, ran: false, reason: 'NOT_PRODUCTION' } }", to: "  if (args.vercelEnv !== 'production') return { status: 200, body: { ok: true, ran: false, reason: 'NOT_PRODUCTION' } }\n  if (!validCleanupAuthorization(args.authorization, args.secret)) return { status: 401, body: null }" },
  // 조회 · 상한
  { id: 'Q1', name: '때 안 된 행까지 집음', from: "    where: { status: 'SCHEDULED', nextStepAt: { lte: now } },", to: "    where: { status: 'SCHEDULED', nextStepAt: { lte: new Date(now.getTime() + 3_600_000) } }," },
  { id: 'Q2', name: '한 번 상한 제거(행 안 루프)', from: "    while (row !== null && row.status === 'SCHEDULED' && steps < maxSteps) {", to: "    while (row !== null && row.status === 'SCHEDULED') {" },
  { id: 'Q3', name: '상한 값 늘림', from: 'export const SCHEDULE_RUN_MAX_STEPS = 20', to: 'export const SCHEDULE_RUN_MAX_STEPS = 200' },
  { id: 'Q4', name: '오래된 순 아님', from: "    orderBy: [{ nextStepAt: 'asc' }, { id: 'asc' }],", to: "    orderBy: [{ nextStepAt: 'desc' }, { id: 'asc' }]," },
  // O2 · requestKey
  { id: 'K1', name: '글 requestKey 에 행 id 없음', from: "  post: (id: string): string => `sched:${id}:post`,", to: "  post: (_id: string): string => 'sched:post'," },
  { id: 'K2', name: '줄 requestKey 에 줄 번호 없음', from: '  line: (id: string, line: number): string => `sched:${id}:c${line}`,', to: '  line: (id: string, _line: number): string => `sched:${id}:c`,' },
  // 유실 복구
  { id: 'L1', name: '🔴 글 duplicate 를 FAILED 로(복구 안 함)', from: '    const postId = await readLoggedTarget(db, requestKey)', to: '    const postId = null as string | null' },
  { id: 'L2', name: '🔴 줄 duplicate 를 건너뜀으로(복구 안 함)', from: '    const commentId = await readLoggedTarget(db, requestKey)', to: '    const commentId = null as string | null' },
  { id: 'L3', name: '지워진 글로 postId 를 채움', from: '    if (exists === null) return', to: '    if (exists === undefined) return' },
  // 비교 후 쓰기
  { id: 'W1', name: '🔴 updatedAt 비교 제거', from: "    where: { id: row.id, updatedAt: row.updatedAt, status: 'SCHEDULED' },", to: "    where: { id: row.id, status: 'SCHEDULED' }," },
  { id: 'W2', name: '🔴 SCHEDULED 조건 제거(취소 행에 씀)', from: "    where: { id: row.id, updatedAt: row.updatedAt, status: 'SCHEDULED' },", to: '    where: { id: row.id, updatedAt: row.updatedAt },' },
  { id: 'W3', name: '부딪쳐도 그 행을 계속 씀', from: "      if (saved === null) { report.conflicts += 1; break }", to: "      if (saved === null) { report.conflicts += 1; continue }" },
  // S2 — 자격 · 재검사
  { id: 'S1', name: '🔴 글쓴이 자격 상실을 일시 오류로(멈추지 않음)', from: "  if (r.kind === 'blocked') return { kind: 'change', change: { kind: 'fail', error: `글쓴이 자격(S2): ${r.message}` }, recovered: false }\n", to: '' },
  { id: 'S2', name: '🔴 댓글러 자격 상실을 일시 오류로(줄을 안 넘김)', from: "  if (r.kind === 'blocked') return { kind: 'change', change: { kind: 'skip', line: step.line, reason: r.message }, recovered: false }\n", to: '' },
  { id: 'S3', name: '글 재검사 제거', from: '  if (!re.ok) return { kind: \'change\', change: { kind: \'fail\', error: `S2 글 재검사: ${re.reason}` }, recovered: false }\n', to: "  if (!re.ok) return { kind: 'change', change: { kind: 'post', postId: 'x' }, recovered: false }\n" },
  { id: 'S4', name: '줄 재검사 제거', from: '  const bad = recheckScheduleLine(line.body)', to: '  const bad = null as string | null' },
  { id: 'S5', name: '본문 정리 제거', from: '  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw', to: '  const content = raw' },
  { id: 'S6', name: '게시판 확인 제거', from: '  if (!isWritableBoardType(row.boardType) || !isOperatorBoard(row.boardType)) {', to: '  if (false) {' },
  { id: 'S7', name: '출처 이름 재검사 제거(글)', from: '  const names = [...sourceNameHitsIn(row.title), ...sourceNameHitsIn(text)]', to: '  const names: string[] = []' },
  // 쉼 창 · 일시 오류 · 대본
  { id: 'Z1', name: '🔴 쉼 창에 줄을 건너뜀(미루지 않음)', from: "  if (!judgeKstQuietWindow(now, PERSONA_VOICE_QUIET_WINDOW).ok) return { kind: 'deferred' }", to: "  if (!judgeKstQuietWindow(now, PERSONA_VOICE_QUIET_WINDOW).ok) return { kind: 'change', change: { kind: 'skip', line: step.line, reason: 'QUIET' }, recovered: false }" },
  { id: 'Z2', name: '일시 오류를 FAILED 로', from: "  return { kind: 'retry' }\n}\n\nasync function runCommentStep", to: "  return { kind: 'change', change: { kind: 'fail', error: 'x' }, recovered: false }\n}\n\nasync function runCommentStep" },
  { id: 'Z3', name: '답글 부모 id 를 안 넘김', from: '    ...(parentId !== null ? { parentId } : {}),', to: '' },
  { id: 'Z4', name: '태그를 안 넘김', from: '    tagSlugs: row.tagSlugs,', to: '' },
  { id: 'Z5', name: '대본 모양 검사 제거(답글 대상)', from: '    if (!(replyTo === null || (typeof replyTo === \'number\' && Number.isInteger(replyTo) && replyTo >= 0 && replyTo < i))) return null\n', to: '' },
  // 오래 이어진 일시 오류 · 저장 시각 · 취소 뒤 복구
  { id: 'T1', name: '🔴 일시 오류 무한 재시도(오래돼도 FAILED 안 함)', from: '        if (now.getTime() - dueAt <= SCHEDULE_STEP_STALE_MS) { report.retried += 1; break }', to: '        if (true) { report.retried += 1; break }' },
  { id: 'T2', name: '오래됨 기준을 하루로', from: 'export const SCHEDULE_STEP_STALE_MS = 60 * 60_000', to: 'export const SCHEDULE_STEP_STALE_MS = 24 * 60 * 60_000' },
  { id: 'T3', name: '오래됨 기준을 걸음 때가 아닌 다른 시각으로', from: "const dueAt = step.kind === 'post' ? row.publishAt.getTime() : Date.parse(row.script[step.line]!.at)", to: 'const dueAt = Date.now()' },
  { id: 'P1', name: '🔴 지난 글 시각 저장 허용', from: '  if (!(publishAt.getTime() > opts.now.getTime())) {', to: '  if (false) {' },
  { id: 'P2', name: '글 시각 = 지금 허용(경계)', from: '  if (!(publishAt.getTime() > opts.now.getTime())) {', to: '  if (publishAt.getTime() < opts.now.getTime()) {' },
  { id: 'P3', name: '시각 지남 거절이 앞 행을 안 찾음', from: "    if (prev !== null) return { kind: 'duplicate', id: prev.id }\n    return { kind: 'error', message: SCHEDULE_SAVE_MESSAGE.publishAtPassed", to: "    return { kind: 'error', message: SCHEDULE_SAVE_MESSAGE.publishAtPassed" },
  { id: 'X1', name: '🔴 취소 뒤 복구 안 함', from: '  await backfillWrittenSteps(db, id)\n', to: '' },
  { id: 'X2', name: '취소 복구가 지워진 글로 postId 를 채움', from: "    if (logged !== null && (await db.post.findUnique({ where: { id: logged }, select: { id: true } })) !== null) {", to: '    if (logged !== null) {' },
  { id: 'Z6', name: '끝난 행을 DONE 으로 안 넘김', from: "  return { status: next === null ? 'DONE' : 'SCHEDULED', postId, script, nextStepAt: next, error: null }", to: "  return { status: 'SCHEDULED', postId, script, nextStepAt: next, error: null }" },
]

const check = join(here, 'operator-schedule-runner-check.mts')
const run = (code: string): number | null => {
  const dir = mkdtempSync(join(tmpdir(), 'operator-schedule-tx-mut-'))
  try {
    const file = join(dir, 'operator-schedule-tx.ts')
    writeFileSync(file, code)
    const r = spawnSync('npx', ['tsx', '--tsconfig', join(root, 'tsconfig.ops.json'), check], {
      cwd: root, env: { ...process.env, OPERATOR_SCHEDULE_TX_MODULE: file }, encoding: 'utf8',
    })
    const m = /결과: PASS (\d+) · FAIL (\d+)/.exec(r.stdout ?? '')
    return m ? Number(m[2]) : null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let pass = 0
let fail = 0
const report = (ok: boolean, line: string): void => {
  console.log(`  ${ok ? '✅' : '🔴'} ${line}`)
  ok ? (pass += 1) : (fail += 1)
}

console.log('\n① 무변이 사본 — PASS 해야 한다')
const base = run(source)
report(base === 0, `원본 사본 → FAIL ${base ?? 'crash'}`)

console.log('\n② 변이 — 시험이 FAIL 해야 한다')
for (const mu of MUTATIONS) {
  const hits = source.split(mu.from).length - 1
  if (hits !== 1) {
    report(false, `${mu.id} ${mu.name} — 바꿀 문자열이 ${hits}곳(정확히 1곳이어야 한다)`)
    continue
  }
  const failed = run(source.replace(mu.from, mu.to))
  report(failed !== null && failed > 0, `${mu.id} ${mu.name} → ${failed === null ? 'crash — 🔴 시험이 아니라 실행 오류' : `FAIL ${failed}`}`)
}

console.log('\n③ 원본 그대로')
report(sha() === startHash, `operator-schedule-tx.ts sha256 시작 = 끝 (${startHash.slice(0, 12)})`)

console.log(`\n결과: PASS ${pass} · FAIL ${fail} · 변이 ${MUTATIONS.length} · 살아남음 ${fail}`)
process.exit(fail ? 1 : 0)
