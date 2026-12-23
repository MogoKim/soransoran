#!/usr/bin/env tsx
/**
 * 예약 글 순수 핵심 — **변이 시험** (막는 줄 하나를 바꾸면 operator-schedule-check 가 반드시 FAIL 해야 한다)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/operator-schedule-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    `OPERATOR_SCHEDULE_MODULE` 로 주입한다. 시작 · 끝에 원본 sha256 을 대조한다 — 다르면 FAIL(원본이 바뀐 채 끝나지 않는다).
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
const target = join(libDir, 'operator-schedule.ts')
const sha = (): string => createHash('sha256').update(readFileSync(target)).digest('hex')
const startHash = sha()
const source = readFileSync(target, 'utf-8')
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

type Mutation = { id: string; name: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  // O8 — 글 명단
  { id: 'O8a', name: '명단 확인 제거', from: "    if (!inAuthorRoster(c.code)) { bump(counts, 'NOT_IN_ROSTER'); continue }\n", to: '' },
  { id: 'O8b', name: '명단 판정 늘 참', from: '  return AUTHOR_ROSTER.includes(code)', to: '  return code.length > 0' },
  // O4 — 활성 · 신고 대기 · 실회원
  { id: 'O4a', name: '활성 · 신고 · 코드 판정 결과 무시', from: '  if (!speaker.ok) return { ok: false, code: speaker.code }\n', to: '' },
  { id: 'O4b', name: '실회원 모름을 통과', from: "  if (real.real) return { ok: false, code: 'REAL_MEMBER' }", to: "  if (real.real && !real.unknown) return { ok: false, code: 'REAL_MEMBER' }" },
  { id: 'O4c', name: '실회원 확인 제거', from: "  if (real.real) return { ok: false, code: 'REAL_MEMBER' }\n", to: '' },
  { id: 'O4d', name: '글쓴이 자격 판정 건너뜀', from: '    const s = judgeScheduleSpeaker(c)\n    if (!s.ok) { bump(counts, s.code); continue }\n    const miss', to: "    const s = { ok: true as const, pvCode: 'PV' + c.code.slice(1) }\n    const miss" },
  { id: 'O4e', name: '댓글러 자격 판정 건너뜀', from: "    const s = judgeScheduleSpeaker(c)\n    if (!s.ok) { bump(counts, s.code); continue }\n    if (blockedByAuthor", to: "    const s = { ok: true as const, pvCode: 'PV' + c.code.slice(1) }\n    if (blockedByAuthor" },
  // O5 · 글쓴이 아님 · 겹침 0
  { id: 'O5', name: '글쓴이가 차단한 댓글러 통과', from: "    if (blockedByAuthor.has(c.userId)) { bump(counts, 'BLOCKED_BY_AUTHOR'); continue }\n", to: '' },
  { id: 'C1', name: '글쓴이가 댓글러가 됨', from: "    if (c.personaId === author.personaId) { bump(counts, 'IS_AUTHOR'); continue }\n", to: '' },
  { id: 'C2', name: '댓글러 겹침(한 사람이 줄마다)', from: '    const [who] = remaining.splice(best, 1)\n', to: '    const who = remaining[best]\n' },
  { id: 'P1', name: '🔴 줄 시각의 존재를 무시(씨앗 순서만)', from: 'presenceRankKey(e.u, presenceOf(e.params, hour))', to: 'presenceRankKey(e.u, 1)' },
  { id: 'P2', name: '🔴 줄 시각을 UTC 시로 잼', from: 'const hour = kstHourOf(times[line]!.getTime())', to: 'const hour = times[line]!.getUTCHours()' },
  { id: 'P3', name: '🔴 카드 identity 대신 빈 카드로 존재를 잼(모두 같은 원형)', from: 'params: presenceParamsOf(e.c.identity, e.c.code)', to: 'params: presenceParamsOf(null, e.c.code)' },
  { id: 'C3', name: '글쓴이 답글 줄을 남이 씀', from: '    if (l.byAuthor) return { ...author, line, byAuthor: true }\n', to: '' },
  // O7 — Persona 이름 글 = PV 행
  { id: 'O7', name: '고른 사람의 행을 운영자 이름 칸(OP)으로', from: '  return { ok: true, pvCode: speaker.pvCode }', to: "  return { ok: true, pvCode: speaker.pvCode.replace('PV', 'OP') }" },
  // 고르는 순서(막지 않음)
  { id: 'R1', name: '오늘 자동 글 있는 사람을 뒤로 보내지 않음', from: '.sort((a, b) => a.late - b.late || a.u - b.u)', to: '.sort((a, b) => a.u - b.u)' },
  { id: 'R2', name: '🔴 순서를 막는 규칙으로 바꿈(오늘 자동 글 있으면 제외)', from: '    eligible.push({ c, pvCode: s.pvCode })', to: '    if (autoPostedToday.has(c.personaId)) continue\n    eligible.push({ c, pvCode: s.pvCode })' },
  // 조건
  { id: 'K1', name: '나이대 모름을 통과', from: "    if (key === null || !criteria.ageBands.includes(key)) return 'AGE_BAND'", to: "    if (key !== null && !criteria.ageBands.includes(key)) return 'AGE_BAND'" },
  { id: 'K2', name: '자녀 · 직장 모름을 통과', from: "want === 'any' || (has !== null && has === (want === 'yes'))", to: "want === 'any' || has === null || has === (want === 'yes')" },
  { id: 'K3', name: '나이 게시판 나이대를 입력으로', from: '  return board ? { ...criteria, ageBands: [board] }', to: '  return board && false ? { ...criteria, ageBands: [board] }' },
  { id: 'K4', name: '50대 이상을 한 칸으로 묶지 않음', from: "  if (decade === 4) return '40대'\n  return '50대+'", to: "  if (decade === 4) return '40대'\n  return decade === 5 ? '50대+' : `${decade}0대`" },
  { id: 'K5', name: '🔴 20대를 30대 칸에서 뺌(routeBoard 와 어긋남)', from: "  if (decade <= 3) return '30대'", to: "  if (decade === 3) return '30대'" },
  // S1 — 씨앗 고정
  { id: 'S1a', name: '글쓴이 흩기가 씨앗을 안 봄', from: "unitOf('sched-author', seed, e.c.personaId)", to: "unitOf('sched-author', e.c.personaId)" },
  { id: 'S1b', name: '글쓴이를 후보 순서대로', from: '.sort((a, b) => a.late - b.late || a.u - b.u)', to: '.sort((a, b) => a.late - b.late)' },
  { id: 'S1c', name: '댓글러 흩기가 씨앗을 안 봄', from: "unitOf('sched-commenter', seed, e.picked.personaId)", to: "unitOf('sched-commenter', e.picked.personaId)" },
  { id: 'S1d', name: '글 시각이 씨앗을 안 봄', from: "unitOf('sched-publish', seed)", to: "unitOf('sched-publish')" },
  { id: 'S1e', name: '자리 시각 씨앗을 고정 문자열로', from: 'slotTimesOf(seed, script.length - 1, publishAt.getTime())', to: "slotTimesOf('fixed', script.length - 1, publishAt.getTime())" },
  // S3 — 자동 댓글과 같은 함수
  { id: 'S3a', name: '첫 줄 지연을 고정 5분으로', from: 'let t = publishAt.getTime() + firstCommentDelayMs(seed)', to: 'let t = publishAt.getTime() + 5 * 60_000' },
  { id: 'S3b', name: '다음 줄 간격을 고정 10분으로', from: '    if (i > 0) t = slotDueAtMs(slots[i - 1]!, t)', to: '    if (i > 0) t += 10 * 60_000' },
  { id: 'S3c', name: '🔴 다음 줄이 자동 댓글 자리 시각을 안 본다(앞 줄 + 최소 간격만)', from: '    if (i > 0) t = slotDueAtMs(slots[i - 1]!, t)', to: '    if (i > 0) t = slotDueAtMs(0, t)' },
  { id: 'S3d', name: '🔴 다음 줄 시각을 글 시각이 아닌 첫 줄 시각에서 잰다', from: 'slotTimesOf(seed, script.length - 1, publishAt.getTime())', to: 'slotTimesOf(seed, script.length - 1, publishAt.getTime() + firstCommentDelayMs(seed))' },
  // 검사 지점(S2 의 같은 정본)
  { id: 'V1', name: '본문 정리(sanitize) 제거', from: '  const content = isHtmlContent(raw) ? sanitizePostHtml(raw) : raw', to: '  const content = raw' },
  { id: 'V2', name: '글 금지어 검사 제거', from: '  const guard = checkPostContent({ title, text })', to: '  const guard = null as ReturnType<typeof checkPostContent>' },
  { id: 'V3', name: '제목 · 본문 출처 이름 검사 제거', from: '    const names = sourceNameHitsIn(where)', to: '    const names: string[] = []' },
  { id: 'V4', name: '대본 줄 출처 이름 검사 제거', from: '    const names = sourceNameHitsIn(l.body)', to: '    const names: string[] = []' },
  { id: 'V5', name: '대본 줄 금지어 검사 제거', from: "    const g = checkContent(l.body, { audience: 'user' })", to: '    const g = { ok: true } as ReturnType<typeof checkContent>' },
  { id: 'V6', name: '답글이 자기 줄을 가리켜도 통과', from: 'l.replyTo >= i)', to: 'l.replyTo > i)' },
  { id: 'V7', name: '글쓴이 답글이 답글에 답해도 통과', from: 'script[l.replyTo]!.replyTo !== null', to: 'false' },
  { id: 'V8', name: '지난 시간대 통과', from: '    if (startMs >= endMs) add(', to: '    if (startMs > endMs) add(' },
  { id: 'V9', name: '지금 직후도 글 시각(여유 0)', from: 'ceilToMinute(nowMs + SCHEDULE_MIN_LEAD_MS)', to: 'ceilToMinute(nowMs)' },
  { id: 'V9n', name: '🔴 「지금 바로」 여유 0(지금 그 분이 글 시각 — 저장 전에 지난다)', from: 'export const NOW_LEAD_MS = 2 * MINUTE_MS', to: 'export const NOW_LEAD_MS = 0' },
  { id: 'V10', name: '사진 권리 확인 제거', from: '  if (hasImage && !input.photoRightsConfirmed) {', to: '  if (false) {' },
  { id: 'V11', name: '태그 상한 제거', from: '  if (tagSlugs.length > SCHEDULE_MAX_TAGS) add(', to: '  if (tagSlugs.length > 99) add(' },
  { id: 'V12', name: '없는 날짜 통과(달력 대조 제거)', from: '  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null\n', to: '' },
  // 실행 · 상태
  { id: 'D1', name: '글 시각 경계 제외', from: '    if (row.publishAt.getTime() > nowMs) return []', to: '    if (row.publishAt.getTime() >= nowMs) return []' },
  { id: 'D2', name: '때가 안 된 줄을 건너 뒤 줄을 씀', from: '    if (Date.parse(l.at) > nowMs) break', to: '    if (Date.parse(l.at) > nowMs) continue' },
  { id: 'D3', name: '원댓글이 건너뛰어진 답글을 씀', from: '(parent === null || parent.skipped !== null || skippedNow.has(l.replyTo))', to: '(parent === null)' },
  { id: 'D4', name: '끝난 행도 걸음을 냄', from: "  if (row.status !== 'SCHEDULED') return []\n  const steps", to: '  const steps' },
  { id: 'D5', name: '끝난 행을 다시 엶', from: '  DONE: [],', to: "  DONE: ['SCHEDULED']," },
]

const check = join(here, 'operator-schedule-check.mts')
const run = (code: string): number | null => {
  const dir = mkdtempSync(join(tmpdir(), 'operator-schedule-mut-'))
  try {
    const file = join(dir, 'operator-schedule.ts')
    writeFileSync(file, code)
    const r = spawnSync('npx', ['tsx', '--tsconfig', join(root, 'tsconfig.ops.json'), check], {
      cwd: root, env: { ...process.env, OPERATOR_SCHEDULE_MODULE: file }, encoding: 'utf8',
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
report(sha() === startHash, `operator-schedule.ts sha256 시작 = 끝 (${startHash.slice(0, 12)})`)

console.log(`\n결과: PASS ${pass} · FAIL ${fail} · 변이 ${MUTATIONS.length} · 살아남음 ${fail}`)
process.exit(fail ? 1 : 0)
