#!/usr/bin/env tsx
/**
 * 댓글 ② — **변이 검사** (2026-12-05) · 🔴 worktree 를 고치지 않는다(임시 디렉터리 사본만)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/comment2-mutation.mts
 *
 * 고친 자리 하나를 되돌리거나 비튼 사본으로 `comment2-check.mts` 를 다시 돌려 반드시 FAIL 하는지 본다.
 * 🔴 먼저 변이 없는 원본이 PASS 하는지 본다 — 늘 FAIL 하는 검사로는 변이가 아무것도 증명하지 않는다.
 * 🔴 변이 지점 문자열이 원본에 정확히 한 번 있어야 한다 — 0번이면 죽은 방어라 이 검사가 FAIL 한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const FILES = {
  context: join(here, '../src/lib/persona-comment-context.ts'),
  bridge: join(here, 'lib/persona-comment-bridge.ts'),
  run: join(here, 'lib/persona-comment-followup-run.mts'),
  plan: join(here, '../src/lib/persona-thread-plan.ts'),
  roles: join(here, '../src/lib/persona-reaction-roles.ts'),
  followup: join(here, '../src/lib/persona-comment-followup.ts'),
  cost: join(here, '../src/lib/persona-comment-cost.ts'),
  loop: join(here, 'persona-comment-loop.mts'),
  targets: join(here, 'lib/persona-comment-targets.ts'),
} as const
type Key = keyof typeof FILES
const ENV: Record<Key, string> = {
  context: 'COMMENT2_CONTEXT_MODULE', bridge: 'COMMENT2_BRIDGE_MODULE', run: 'COMMENT2_RUN_MODULE', plan: 'COMMENT2_PLAN_MODULE',
  roles: 'COMMENT2_ROLES_MODULE', followup: 'COMMENT2_FOLLOWUP_MODULE', cost: 'COMMENT2_COST_MODULE', loop: 'COMMENT2_LOOP_FILE',
  targets: 'COMMENT2_TARGETS_FILE',
}
type Mutation = { name: string; file: Key; from: string; to: string }

const MUTATIONS: Mutation[] = [
  // ── ① 지금 한 줄 ──
  { name: '점심이 13시를 품는다(경계)', file: 'context', from: "if (hour < 13) return '점심'", to: "if (hour <= 13) return '점심'" },
  { name: '저녁이 21시를 품는다(경계)', file: 'context', from: "if (hour < 21) return '저녁'", to: "if (hour < 22) return '저녁'" },
  { name: '🔴 한국 시각이 아니라 UTC 로', file: 'context', from: 'const KST_OFFSET_MS = 9 * 3_600_000', to: 'const KST_OFFSET_MS = 0' },
  // ── ② [지금] 줄 · 회차의 now ──
  { name: '🔴 글 칸에서 [지금] 줄을 뺀다', file: 'bridge', from: '    ...(nowMs === undefined ? [] : [kstNowLine(nowMs)]),\n', to: '' },
  { name: '🔴 [지금] 지시를 뺀다', file: 'bridge', from: 'now: opts.nowMs !== undefined', to: 'now: false' },
  { name: '🔴 운영 회차가 now 를 넘기지 않는다', file: 'loop', from: ', nowMs: now.getTime() })', to: ' })' },
  // ── ③ 바이트 동일 ──
  { name: '🔴 앞 댓글 0개에도 앞 댓글 지시', file: 'bridge', from: 'priorComments: input.post.existingCommentDigests.length > 0', to: 'priorComments: true' },
  // ── ④ 앞 댓글 ──
  { name: '🔴 발췌를 60자로', file: 'context', from: 'export const PRIOR_COMMENT_DIGEST_CHARS = 120', to: 'export const PRIOR_COMMENT_DIGEST_CHARS = 60' },
  { name: '🔴 전부가 아니라 최근 6개로 되돌림', file: 'context',
    from: 'return commentsOldestFirst.map((c) =>', to: 'return commentsOldestFirst.slice(-6).map((c) =>' },
  { name: '🔴 글쓴이 답글도 120자로 자른다', file: 'context',
    from: '(c.byAuthor ? c.text : c.text.slice(0, chars))', to: 'c.text.slice(0, chars)' },
  { name: '🔴 추가 댓글 회차가 옛 60자 · 전부로', file: 'run',
    from: "existingCommentDigests: priorCommentDigestsOf(liveComments.map((c) => ({ text: contentOf.get(c.id) ?? '', byAuthor: byWriter(c) }))),",
    to: "existingCommentDigests: liveComments.map((c) => (contentOf.get(c.id) ?? '').slice(0, 60))," },
  { name: '🔴 추가 댓글 회차가 글쓴이를 못 알아본다', file: 'run',
    from: 'byAuthor: byWriter(c)', to: 'byAuthor: false' },
  { name: '🔴 첫 댓글 materializer 가 글쓴이를 못 알아본다', file: 'targets',
    from: 'byAuthor: c.personaCode !== null && c.personaCode === pr.authorPersonaCode', to: 'byAuthor: false' },
  { name: '🔴 첫 댓글 materializer 가 최근 6개로 되돌림', file: 'targets',
    from: 'priorCommentDigestsOf(pr.comments.map(', to: 'priorCommentDigestsOf(pr.comments.slice(-6).map(' },
  // ── ⑤ 물음 답 자리 ──
  { name: '🔴 물음표 없는 묻는 말끝을 못 본다', file: 'context', from: ' || QUESTION_ENDINGS.some((e) => t.endsWith(e))', to: '' },
  { name: '🔴 모든 "글에 답" 자리에 답 줄', file: 'run',
    from: "seatGo.target.kind === 'post' && seatGo.ordinal === f.firstPostOrdinal", to: "seatGo.target.kind === 'post'" },
  // 🔴 댓글 ③(2026-12-06) — 첫 댓글 자리에도 답 줄이 붙는 것이 정본이다. 변이는 반대쪽 둘로 바꿨다
  { name: '🔴 답글 · 글쓴이 · 둘째 자리에도 답 줄', file: 'bridge',
    from: 'seatOnPost && asksQuestion(', to: 'asksQuestion(' },
  { name: '🔴 첫 댓글 자리에서 답 줄을 뺀다', file: 'bridge',
    from: 'input.post.threadSeat === undefined || input.post.threadSeat.firstPostSeat === true', to: 'input.post.threadSeat?.firstPostSeat === true' },
  { name: '🔴 첫 "글에 답" 순번을 다른 자리로', file: 'plan',
    from: "plan.slots.find((s) => s.kind === 'post')?.ordinal", to: "plan.slots.find((s) => s.kind !== 'post')?.ordinal" },
  // ── ⑥ 첫 댓글 반박 0 ──
  { name: '🔴 첫 댓글 역할 목록에 반박', file: 'roles',
    from: "  'other', 'empathy', 'question', 'experience',\n]\n", to: "  'other', 'empathy', 'question', 'experience', 'rebuttal',\n]\n" },
  // ── ⑦ 추가 댓글 반박 ──
  { name: '🔴 글쓴이 자리에 반박', file: 'plan',
    from: "  author: ['other', 'experience', 'question'],\n", to: "  author: ['other', 'experience', 'question', 'rebuttal'],\n" },
  { name: '답글 자리에서 반박을 뺀다', file: 'plan',
    from: "  reply: ['other', 'empathy', 'question', 'rebuttal'],\n", to: "  reply: ['other', 'empathy', 'question'],\n" },
  { name: '🔴 반박 몫을 실제보다 10배', file: 'roles', from: 'rebuttal: 7 / 879', to: 'rebuttal: 70 / 879' },
  { name: '🔴 추가 댓글 자리가 반박을 거른다(옛 목록)', file: 'followup',
    from: '.filter((r) => FOLLOWUP_REACTION_ROLES.includes(r))', to: ".filter((r) => (['other', 'empathy', 'question', 'experience'] as string[]).includes(r))" },
  { name: '🔴 도장이 반박 모양을 막는다', file: 'followup',
    from: '!FOLLOWUP_REACTION_ROLES.includes(s.hook as ReactionType)', to: "!(['other', 'empathy', 'question', 'experience'] as string[]).includes(s.hook as string)" },
  { name: '🔴 대체 순서에 반박', file: 'followup',
    from: "(['other', 'question', 'empathy', 'experience'] as const)", to: "(['other', 'question', 'empathy', 'experience', 'rebuttal'] as const)" },
  // ── ⑧ 계획 소급 0 ──
  { name: '🔴 크기 식을 바꾼다(열린 글 소급)', file: 'plan',
    from: '  const size = threadSizeOf(postId, sourceComments)\n', to: '  const size = threadSizeOf(postId, sourceComments === null ? null : sourceComments + 1)\n' },
  { name: '🔴 자리 시각 씨앗을 바꾼다(열린 글 소급)', file: 'plan', from: "unitOf('plan-at', postId, String(i + 2))", to: "unitOf('plan-at-c2', postId, String(i + 2))" },
  { name: '🔴 자리 순서 씨앗을 바꾼다', file: 'plan', from: "unitOf('plan-order', postId, k, String(n))", to: "unitOf('plan-order-c2', postId, k, String(n))" },
  // ── ⑨ 비용 모양 ──
  { name: '🔴 호출 모양을 옛 1,400 으로', file: 'cost', from: 'inputTokens: 1_510', to: 'inputTokens: 1_400' },
  // ── ⑩ P5 [글] 줄(12-12) ──
  { name: '🔴 시간을 내림 대신 올림', file: 'context', from: '`${Math.floor(min / 60)}시간 전`', to: '`${Math.ceil(min / 60)}시간 전`' },
  { name: '🔴 미래 공개 시각도 싣는다', file: 'context', from: 'if (!Number.isFinite(agoMs) || agoMs < 0) return null', to: 'if (!Number.isFinite(agoMs)) return null' },
  { name: '0분을 0분 전으로(최소 1분 뺌)', file: 'context', from: '`${Math.max(1, min)}분 전`', to: '`${min}분 전`' },
  { name: '🔴 글 칸에서 [글] 줄을 뺀다', file: 'bridge', from: '    ...(posted === null ? [] : [posted]),\n', to: '' },
  { name: '🔴 한쪽만 있어도 싣는다(now 없으면 공개 1시간 뒤로 꾸밈)', file: 'bridge',
    from: 'nowMs === undefined || input.post.publishedAtMs === undefined ? null : kstPostedLine(input.post.publishedAtMs, nowMs)',
    to: 'input.post.publishedAtMs === undefined ? null : kstPostedLine(input.post.publishedAtMs, nowMs ?? input.post.publishedAtMs + 3_600_000)' },
  { name: '🔴 하루 넘은 글에도 요일 괄호', file: 'context',
    from: 'if (min >= 24 * 60) return `[글] 이 글은 ${Math.floor(min / (24 * 60))}일 전에 올라왔습니다`',
    to: 'if (min >= 24 * 60) return `[글] 이 글은 ${Math.floor(min / (24 * 60))}일 전(${kstWeekdayClockOf(publishedAtMs)})에 올라왔습니다`' },
  { name: '🔴 첫 댓글 materializer 가 공개 시각을 안 넘긴다', file: 'targets',
    from: '      ...(pr.publishAtMs === null ? {} : { publishedAtMs: pr.publishAtMs }),\n', to: '' },
  { name: '🔴 추가 댓글 회차가 공개 시각을 안 넘긴다', file: 'run',
    from: 'boardType: src.boardType, publishedAtMs: facts.publishedAtMs }', to: 'boardType: src.boardType }' },
  { name: '🔴 추가 댓글 입력 함수가 공개 시각을 버린다', file: 'run',
    from: '    ...(post.publishedAtMs === null ? {} : { publishedAtMs: post.publishedAtMs }),\n', to: '' },
]

const hashAll = (): string => createHash('sha256').update(Object.values(FILES).map((f) => readFileSync(f, 'utf-8')).join('\u0000')).digest('hex')
const before = hashAll()
const dir = mkdtempSync(join(tmpdir(), 'comment2-mut-'))
const copyOf = (key: Key, src: string, tag: string): string => {
  const base = dirname(FILES[key])
  // 🔴 상대 import 를 원래 자리의 절대 경로로 — 사본만 바뀌고 나머지는 저장소 파일 그대로다
  const code = src.replace(/from '(\.\.?\/[^']+)'/g, (_m, p: string) => `from '${join(base, p)}'`)
  const out = join(dir, `${key}-${tag}${FILES[key].endsWith('.mts') ? '.mts' : '.ts'}`)
  writeFileSync(out, code)
  return out
}
const run = (env: Record<string, string>): number => spawnSync('npx', ['tsx', '--tsconfig', join(here, '../tsconfig.ops.json'), join(here, 'comment2-check.mts')], {
  env: { ...process.env, ...env }, encoding: 'utf-8',
}).status ?? 99

let bad = 0
try {
  const baseCode = run({})
  console.log(`${baseCode === 0 ? '✅' : '❌'} 원본 — 검사 exit ${baseCode}`)
  if (baseCode !== 0) bad += 1
  for (const [i, m] of MUTATIONS.entries()) {
    const src = readFileSync(FILES[m.file], 'utf-8')
    const n = src.split(m.from).length - 1
    if (n !== 1) { bad += 1; console.log(`❌ [${m.name}] 변이 지점 ${n}곳 — 정확히 1곳이어야 한다(죽은 방어)`); continue }
    const code = run({ [ENV[m.file]]: copyOf(m.file, src.replace(m.from, m.to), String(i)) })
    if (code === 0) { bad += 1; console.log(`❌ [${m.name}] → 검사가 통과했다(살아남음)`) } else console.log(`✅ [${m.name}] → 검사가 잡았다 (exit ${code})`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const unchanged = hashAll() === before
if (!unchanged) bad += 1
console.log(`\n${bad === 0 ? '✅ PASS' : '❌ FAIL'} — 변이 ${MUTATIONS.length}개 · worktree 변경 ${unchanged ? 0 : '있음'}`)
if (bad > 0) process.exit(1)
