#!/usr/bin/env tsx
/**
 * 댓글 ③ 말하는 사람 — **변이 검사** (2026-11-29) · 🔴 worktree 를 고치지 않는다(임시 디렉터리 사본만)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/persona-comment-speaker-mutation.mts
 *
 * 고친 자리를 되돌린 사본으로 `persona-comment-speaker-check.mts` 를 다시 돌려 반드시 FAIL 하는지 본다.
 * 변이 지점 문자열이 원본에 정확히 한 번 있어야 한다 — 0번이면 죽은 방어라 이 검사가 FAIL 한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const FILES = {
  form: join(here, '../src/lib/persona-comment-form.ts'),
  bridge: join(here, 'lib/persona-comment-bridge.ts'),
  run: join(here, 'lib/persona-comment-followup-run.mts'),
} as const
const ENV = { form: 'SPEAKER_FORM_MODULE', bridge: 'SPEAKER_BRIDGE_MODULE', run: 'SPEAKER_RUN_MODULE' } as const
type Key = keyof typeof FILES
type Mutation = { name: string; file: Key; from: string; to: string }

const MUTATIONS: Mutation[] = [
  { name: '🔴 글쓴이 자리 말끝 덮기 제거 — 해시 추첨이 되살아난다', file: 'bridge',
    from: "  if (drawn === null || input.post.authorReply !== true) return drawn\n", to: '  return drawn\n' },
  { name: '🔴 글쓴이 자리 말끝을 뽑은 꼴 말끝으로', file: 'bridge',
    from: '  return { ...drawn, 말끝: authorReplyEndingOf(drawn.말끝, input.post.bodyDigest) }', to: '  return { ...drawn, 말끝: drawn.말끝 }' },
  { name: '🔴 끊김 · 명사 모양도 본문 말끝으로 덮는다(글쓴이 답글이 전부 요로 몰림)', file: 'form',
    from: "  if (drawn === '끊김' || drawn === '명사') return drawn\n", to: '' },
  { name: '🔴 글쓴이 자리 말끝을 다시 뽑은 꼴로(본문 말투를 버린다)', file: 'form',
    from: "  return level === '끊김' || level === '명사' ? drawn : level", to: '  return drawn' },
  { name: '🔴 말투 없는 본문에서 본문 종류(끊김 · 명사)를 쓴다', file: 'form',
    from: "  return level === '끊김' || level === '명사' ? drawn : level", to: '  return level' },
  { name: '🔴 답하는 댓글 쓴 사람 표시를 뺀다', file: 'bridge',
    from: "  author: ' — 이 글의 글쓴이가 단 댓글입니다',\n  other: ' — 글쓴이가 아닌 다른 회원이 단 댓글입니다',", to: "  author: '',\n  other: '',"},
  { name: '🔴 "당신은 글쓴이가 아닙니다" 줄을 뺀다', file: 'bridge',
    from: "      : ['', '[이 글은 다른 회원(글쓴이)이 쓴 글입니다 — 당신은 글쓴이가 아닙니다]']),", to: '      : []),' },
  { name: '🔴 회차 입력이 대상 댓글 쓴 사람을 싣지 않는다', file: 'run',
    from: '    ...(replyToWriter === undefined ? {} : { replyToWriter }),\n', to: '' },
  { name: '🔴 글쓴이 · 다른 사람 판별을 뒤집는다', file: 'run',
    from: "byWriter(replyTarget) ? 'author' as const : 'other' as const", to: "byWriter(replyTarget) ? 'other' as const : 'author' as const" },
  { name: '🔴 C-2 실회원 글쓴이가 단 댓글을 「다른 회원」으로 적는다', file: 'run',
    from: "\n    || (f.authorPersonaId === null && c.commentOrigin === 'MEMBER' && c.authorId === f.postAuthorId)", to: '' },
  { name: '🔴 본문 말끝에서 …니다 를 존댓말로 세지 않는다', file: 'form',
    from: '  const polite = n.요 + n.니다', to: '  const polite = n.요' },
  { name: '🔴 …니다 를 다시 반말 다로 잰다', file: 'form',
    from: "  if (word.endsWith('니다')) return '니다'\n", to: '' },
  { name: '본문 말끝 동률을 반말로', file: 'form',
    from: 'return polite >= n.다 ?', to: 'return polite > n.다 ?' },
]

const hashAll = (): string => createHash('sha256').update(Object.values(FILES).map((f) => readFileSync(f, 'utf-8')).join('\u0000')).digest('hex')
const before = hashAll()
const dir = mkdtempSync(join(tmpdir(), 'speaker-mut-'))
const copyOf = (key: Key, src: string, tag: string): string => {
  const base = dirname(FILES[key])
  // 🔴 상대 import 를 원래 자리의 절대 경로로 — 사본만 바뀌고 나머지는 저장소 파일 그대로다
  const code = src.replace(/from '(\.\.?\/[^']+)'/g, (_m, p: string) => `from '${join(base, p)}'`)
  const out = join(dir, `${key}-${tag}${FILES[key].endsWith('.mts') ? '.mts' : '.ts'}`)
  writeFileSync(out, code)
  return out
}
const run = (env: Record<string, string>): number => spawnSync('npx', ['tsx', '--tsconfig', join(here, '../tsconfig.ops.json'), join(here, 'persona-comment-speaker-check.mts')], {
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
