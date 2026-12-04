#!/usr/bin/env tsx
/**
 * 예약 글 화면 · 서버 액션 — **변이 시험** (가드 한 줄을 바꾸면 operator-schedule-screen-check 가 반드시 FAIL 해야 한다)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-screen-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 겨냥 파일의 사본을 OS 임시 디렉터리에 쓰고 환경 변수로 주입한다
 *    (몸 `OPERATOR_SCHEDULE_COMPOSE_MODULE` · 입구 `OPERATOR_COMPOSE_ACTION_FILE` · 입력 화면 `OPERATOR_SCHEDULE_FORM_FILE`).
 *    시작 · 끝에 원본 sha256 을 대조한다 — 다르면 FAIL.
 * 🔴 결과 줄이 찍히고 FAIL 이 1 이상일 때만 "잡았다" 로 센다 — 실행 오류로 죽은 것은 잡은 것이 아니다.
 * 🔴 바꿀 문자열은 원본에 정확히 1곳 있어야 한다(0곳 = 죽은 방어 · 겨냥 파일을 고치면 이 목록도 같이 고친다).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const TARGETS = {
  body: { file: join(root, 'src/lib/operator-schedule-compose.ts'), env: 'OPERATOR_SCHEDULE_COMPOSE_MODULE' },
  action: { file: join(root, 'src/lib/actions/operator-compose.ts'), env: 'OPERATOR_COMPOSE_ACTION_FILE' },
  form: { file: join(root, 'src/components/admin/OperatorScheduleForm.tsx'), env: 'OPERATOR_SCHEDULE_FORM_FILE' },
} as const
type Target = keyof typeof TARGETS
const sha = (t: Target): string => createHash('sha256').update(readFileSync(TARGETS[t].file)).digest('hex')
const startHash = Object.fromEntries((Object.keys(TARGETS) as Target[]).map((t) => [t, sha(t)])) as Record<Target, string>
const source = Object.fromEntries((Object.keys(TARGETS) as Target[]).map((t) => [t, readFileSync(TARGETS[t].file, 'utf-8')])) as Record<Target, string>

type Mutation = { id: string; name: string; target: Target; from: string; to: string }
const DENY = '  if (actor === null) return { ok: false, error: SCHEDULE_DENIED }\n'
const MUTATIONS: Mutation[] = [
  // 관리자 확인 — 몸
  { id: 'G1', target: 'body', name: '미리보기 관리자 확인 제거', from: `Promise<ScheduleActionResult> {\n${DENY}  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }\n  const parsed`, to: 'Promise<ScheduleActionResult> {\n  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }\n  const parsed' },
  { id: 'G2', target: 'body', name: '저장 관리자 확인 제거', from: `${DENY}  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }\n  const requestKey`, to: '  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }\n  const requestKey' },
  { id: 'G3', target: 'body', name: '취소 관리자 확인 제거', from: `${DENY}  const id = str(fd, 'id')`, to: "  const id = str(fd, 'id')" },
  { id: 'G4', target: 'body', name: '저장 서명 키 없음 확인 제거', from: '  if (deps.secret === null) return { ok: false, error: SCHEDULE_NO_SECRET }\n  const requestKey', to: '  const requestKey' },
  // S1 — 미리보기에서 나온 값만
  { id: 'V1', target: 'body', name: '🔴 서명 대조 제거(미리보기 없이 · 고친 plan 저장)', from: '  if (!sameToken(signSchedulePlan(secret, actorUserId, issuedAt, planJson), token)) return { error: SCHEDULE_NEED_PREVIEW }\n', to: '' },
  { id: 'V2', target: 'body', name: '서명이 조작자에 안 묶임', from: '\\u0000${actorUserId}\\u0000${issuedAt}', to: '\\u0000${issuedAt}' },
  { id: 'V3', target: 'body', name: '서명이 발급 시각에 안 묶임', from: '\\u0000${actorUserId}\\u0000${issuedAt}\\u0000${planJson}', to: '\\u0000${actorUserId}\\u0000${planJson}' },
  { id: 'V4', target: 'body', name: '30분 수명 제거', from: 'nowMs - issuedMs > SCHEDULE_PREVIEW_TTL_MS', to: 'false' },
  { id: 'V5', target: 'body', name: '앞날 발급 시각 통과', from: 'issuedMs > nowMs || ', to: '' },
  { id: 'V6', target: 'body', name: '지난 글 시각 저장', from: '  if (!(Date.parse(plan.publishAt) > nowMs)) return { error: SCHEDULE_PUBLISH_PASSED }\n', to: '' },
  { id: 'V7', target: 'body', name: '저장 때 꺼진 태그 통과', from: '  if (v.plan.input.tagSlugs.some((t) => !activeTags.has(t))) return { ok: false, error: SCHEDULE_TAG_UNKNOWN }\n', to: '' },
  { id: 'V8', target: 'body', name: '미리보기 때 없는 태그 통과', from: 'const unknownTags = input.tagSlugs.filter((t) => !activeTags.has(t))', to: 'const unknownTags: string[] = []' },
  { id: 'V9', target: 'body', name: '요청 키 없이 저장', from: "  if (requestKey === '') return { ok: false, error: '다시 시도해 주세요.' }\n", to: '' },
  // S1 — 옮겨 담기만
  { id: 'S1a', target: 'body', name: '저장 때 후보를 다시 읽음', from: '  const activeTags = await deps.readActiveTagSlugs()\n  if (v.plan', to: '  await deps.readCandidates()\n  const activeTags = await deps.readActiveTagSlugs()\n  if (v.plan' },
  { id: 'S1b', target: 'body', name: '글쓴이를 첫 댓글러로', from: '    authorPersonaId: plan.author.personaId,', to: '    authorPersonaId: plan.lines[0]?.personaId ?? plan.author.personaId,' },
  { id: 'S1c', target: 'body', name: '대본 시각을 글 시각으로', from: '    script: plan.lines,\n', to: '    script: plan.lines.map((l) => ({ ...l, at: plan.publishAt })),\n' },
  { id: 'S1d', target: 'body', name: '다음 걸음 시각 비움', from: "    nextStepAt: nextStepAtOf({ status: 'SCHEDULED', publishAt, postId: null, script: plan.lines }),\n", to: '    nextStepAt: null,\n' },
  { id: 'S1e', target: 'body', name: '사진 없어도 권리 시각', from: 'photoRightsConfirmedAt: plan.input.hasImage ? now : null', to: 'photoRightsConfirmedAt: now' },
  { id: 'S1f', target: 'body', name: '만든 사람을 글쓴이로', from: '    requestKey,\n    createdById,\n', to: '    requestKey,\n    createdById: plan.author.userId,\n' },
  { id: 'S1g', target: 'body', name: '씨앗을 늘 새로(다시 고르기 아닌데 사람이 바뀜)', from: 'const seed = SEED_RE.test(askedSeed) ? askedSeed : randomUUID()', to: 'const seed = randomUUID()' },
  // 취소 전이
  { id: 'C1', target: 'body', name: '끝난 예약도 취소 시도', from: "  if (!canTransitionSchedule(status, 'CANCELLED')) return { ok: false, error: '이미 끝났거나 취소된 예약입니다.' }\n", to: '' },
  { id: 'C2', target: 'body', name: '🔴 비교 후 바꾸기 결과 무시', from: "  if (!(await deps.markCancelled(id))) return { ok: false, error: '이미 끝났거나 취소된 예약입니다.' }", to: '  await deps.markCancelled(id)' },
  // 입구
  { id: 'A1', target: 'action', name: '예약 입구 관리자 확인 제거', from: "  if (actor === null) return { ...DENIED, kind: 'schedule' }\n", to: '' },
  { id: 'A2', target: 'action', name: '취소 입구 관리자 확인 제거', from: "  if (actor === null) return { ...DENIED, kind: 'schedule-cancel' }\n", to: '' },
  { id: 'A3', target: 'action', name: '조작자를 폼 값에서', from: "previewScheduleAction(scheduleDeps(), actor, formData)", to: "previewScheduleAction(scheduleDeps(), { actorUserId: String(formData.get('actorUserId')) }, formData)" },
  { id: 'A4', target: 'action', name: '모르는 intent 도 저장', from: "  if (intent === 'save') return scheduleState(", to: '  return scheduleState(' },
  { id: 'A5', target: 'action', name: '입구에서 mode=schedule 갈래 빠짐', from: "  if (mode === 'schedule') return scheduleOperatorThread(prev, formData)\n", to: '' },
  // 화면 — 저장 폼 문
  { id: 'F1', target: 'form', name: '🔴 입력이 바뀐 뒤에도 저장 폼', from: '{preview.ok && !stale ? (', to: '{preview.ok ? (' },
]

const check = join(here, 'operator-schedule-screen-check.mts')
const run = (target: Target | null, code: string | null): number | null => {
  const dir = mkdtempSync(join(tmpdir(), 'operator-schedule-screen-mut-'))
  try {
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (target !== null && code !== null) {
      const file = join(dir, basename(TARGETS[target].file))
      writeFileSync(file, code)
      env[TARGETS[target].env] = file
    }
    const r = spawnSync('npx', ['tsx', '--tsconfig', join(root, 'tsconfig.ops.json'), check], { cwd: root, env, encoding: 'utf8' })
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
for (const t of Object.keys(TARGETS) as Target[]) {
  const base = run(t, source[t])
  report(base === 0, `${t} 원본 사본 → FAIL ${base ?? 'crash'}`)
}

console.log('\n② 변이 — 시험이 FAIL 해야 한다')
for (const mu of MUTATIONS) {
  const hits = source[mu.target].split(mu.from).length - 1
  if (hits !== 1) {
    report(false, `${mu.id} ${mu.name} — 바꿀 문자열이 ${hits}곳(정확히 1곳이어야 한다)`)
    continue
  }
  const failed = run(mu.target, source[mu.target].replace(mu.from, mu.to))
  report(failed !== null && failed > 0, `${mu.id} ${mu.name} → ${failed === null ? 'crash — 🔴 시험이 아니라 실행 오류' : `FAIL ${failed}`}`)
}

console.log('\n③ 원본 그대로')
for (const t of Object.keys(TARGETS) as Target[]) {
  report(sha(t) === startHash[t], `${basename(TARGETS[t].file)} sha256 시작 = 끝 (${startHash[t].slice(0, 12)})`)
}

console.log(`\n결과: PASS ${pass} · FAIL ${fail} · 변이 ${MUTATIONS.length} · 살아남음 ${fail}`)
if (fail > 0) process.exit(1)
