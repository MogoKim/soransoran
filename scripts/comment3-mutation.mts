#!/usr/bin/env tsx
/**
 * 댓글 ③ — **변이 검사** (2026-12-06) · 🔴 worktree 를 고치지 않는다(임시 디렉터리의 저장소 사본만)
 *
 *   npx tsx --tsconfig tsconfig.ops.json scripts/comment3-mutation.mts
 *
 * 지운 지시 · 합친 줄 · 사실 줄 · 관문 완화 하나를 옛 판으로 되살리거나 비튼 사본에서 `comment3-check.mts` 를 다시 돌려
 * 반드시 FAIL 하는지 본다. 사본은 `src` · `scripts` · tsconfig 를 복사하고 `node_modules` 는 링크한다 — 파일끼리의 import 가
 * 사본 안에서 그대로 이어져, 프롬프트 파일만 바꿔도 다리(bridge)가 바뀐 프롬프트를 쓴다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 늘 FAIL 하는 검사로는 변이가 아무것도 증명하지 않는다.
 * 🔴 변이 지점 문자열이 원본에 정확히 한 번 있어야 한다 — 0번이면 죽은 방어라 이 검사가 FAIL 한다.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILES = {
  prompt: 'scripts/lib/persona-prompt.ts',
  bridge: 'scripts/lib/persona-comment-bridge.ts',
  candidate: 'scripts/lib/persona-comment-candidate.mts',
  ident: 'scripts/lib/persona-gate-identifying-detail.mts',
  photo: 'src/lib/post-content-format.ts',
  targets: 'scripts/lib/persona-comment-targets.ts',
  followupRun: 'scripts/lib/persona-comment-followup-run.mts',
  sched: 'src/lib/operator-schedule.ts',
  postText: 'src/lib/post-text.ts',
} as const
type Key = keyof typeof FILES
type Mutation = { name: string; file: Key; from: string; to: string }

const MUTATIONS: Mutation[] = [
  // ── 지움 — 옛 지시를 되살린다 ──
  { name: '🔴 other 옛 지침(한 줄로 · 공감으로도 질문으로도)', file: 'prompt',
    from: "  other: '읽고 든 생각을 말한다.',", to: "  other: '그냥 한마디. 읽고 든 생각을 한 줄로 남긴다. 공감으로도 질문으로도 만들지 않는다.'," },
  { name: '🔴 꼴 줄 「2~4줄로」', file: 'prompt',
    from: '"여러 줄"이면 문장이 끝난 자리에서만 줄을 바꿉니다.', to: '"여러 줄"이면 2~4줄로, 말이 끊기는 자리에서만 줄을 바꿉니다.' },
  { name: '🔴 첫 줄 「40~60대」', file: 'prompt',
    from: "'당신은 한국의 35세 이상 여성 커뮤니티에서", to: "'당신은 한국의 40~60대 여성 커뮤니티에서" },
  { name: '🔴 조언 한계에 방법 · 판단 금지를 되살린다', file: 'prompt',
    from: "export const ADVICE_LIMIT_LINES: readonly string[] = [\n",
    to: "export const ADVICE_LIMIT_LINES: readonly string[] = [\n  '- 방법을 알려주지 않습니다. 무엇이 좋다 나쁘다 판단하지 않습니다.',\n" },
  { name: '🔴 조언 한계에 제품 · 업체 이름 금지를 되살린다', file: 'prompt',
    from: "export const ADVICE_LIMIT_LINES: readonly string[] = [\n",
    to: "export const ADVICE_LIMIT_LINES: readonly string[] = [\n  '- 특정 제품 · 업체 · 가게 이름을 권하지 않습니다.',\n" },
  { name: '🔴 「완성된 문장이 아니어도 괜찮습니다」', file: 'prompt',
    from: "    '말끝을 다듬지 말고 평소 말하듯 씁니다.',\n", to: "    '말끝을 다듬지 말고 평소 말하듯 씁니다. 완성된 문장이 아니어도 괜찮습니다.',\n" },
  { name: '🔴 information 지침 없음 판정을 끈다', file: 'prompt',
    from: 'Object.hasOwn(REACTION_GUIDE, v)', to: 'true' },
  // ── 합침 — 글쓴이 세 줄 ──
  { name: '🔴 글쓴이 — 「글에 없는 사실을 새로 더하지 않습니다」', file: 'prompt',
    from: "'글에 쓴 낱말을 다시 써도 됩니다. 다만 글의 문장을 길게 다시 옮겨 적지는 않습니다.',",
    to: "'글에 쓴 낱말을 다시 써도 됩니다. 다만 글의 문장을 길게 다시 옮겨 적지는 않고, 글에 없는 사실을 새로 더하지 않습니다.'," },
  { name: '🔴 글쓴이에게도 「새로 보탤 한 가지」', file: 'prompt',
    from: '...(input.seat?.reply === true && !input.seat.ownPost', to: '...(input.seat?.reply === true' },
  { name: '🔴 글쓴이 — 「댓글에 직접 답하면 됩니다」', file: 'prompt',
    from: "...(input.seat?.ownPost === true ? [] : ['🔴 쓸 상황이 없으면",
    to: "...(input.seat?.ownPost === true ? ['🔴 쓸 상황이 없으면 만들지 말고, **댓글에 직접 답하면 됩니다.**', ''] : ['🔴 쓸 상황이 없으면" },
  { name: '🔴 글쓴이 한 줄을 뺀다', file: 'prompt', from: '        AUTHOR_REPLY_LINE,\n', to: '' },
  // ── 지움 — 글쓴이 답글 두 구절(판정 0 B1 · 2026-12-07) ──
  { name: '🔴 글쓴이 — 「그 뒤 소식」을 되살린다', file: 'prompt',
    from: "'글쓴이로서 고마움 · 되묻기 가운데 하나로 답합니다.", to: "'글쓴이로서 고마움 · 그 뒤 소식 · 되묻기 가운데 하나로 답합니다." },
  { name: '🔴 글쓴이 — 새 사실 금지를 「큰 사실(병 · 가족 · 사건)」로 좁힌다', file: 'prompt',
    from: '글에 없던 사실은 새로 만들지 않습니다.', to: '글에 없던 큰 사실(병 · 가족 · 사건)은 새로 만들지 않습니다.' },
  { name: '🔴 글쓴이 user 칸 — 새 사실 금지 구절', file: 'bridge',
    from: "'[이 글은 당신이 쓴 글입니다 — 글쓴이로서 위 댓글에 답합니다]'", to: "'[이 글은 당신이 쓴 글입니다 — 글쓴이로서 위 댓글에 답합니다. 글에 없는 사실을 새로 더하지 않습니다]'" },
  // ── 합침 — 첫 댓글 ──
  { name: '🔴 물음 답 줄을 첫 댓글에서 뺀다', file: 'bridge',
    from: 'input.post.threadSeat === undefined || input.post.threadSeat.firstPostSeat === true', to: 'input.post.threadSeat?.firstPostSeat === true' },
  { name: '🔴 첫 댓글 프롬프트에 화자 사실(일상 경험 절)을 안 준다', file: 'bridge',
    from: '    seat: { ...everydaySeatOf(input), reply: input.post.replyToDigest !== undefined, ownPost: input.post.authorReply === true },',
    to: '    ...(input.post.threadSeat === undefined ? {} : { seat: { ...everydaySeatOf(input), reply: input.post.replyToDigest !== undefined, ownPost: input.post.authorReply === true } }),' },
  { name: '🔴 첫 댓글 관문에 일상 경험 사실을 안 준다', file: 'bridge',
    from: '    everydayExperience: { menopauseExperienced: everyday.menopauseExperienced, spouseStrain: everyday.spouseStrain },',
    to: '    ...(post.threadSeat === undefined ? {} : { everydayExperience: { menopauseExperienced: everyday.menopauseExperienced, spouseStrain: everyday.spouseStrain } }),' },
  { name: '🔴 첫 댓글 화자 사실 — 갱년기를 늘 겪은 것으로', file: 'bridge',
    from: 'menopauseExperienced: hasMenopauseExperience(id?.menopauseStatus),', to: 'menopauseExperienced: true,' },
  // ── 사실 ──
  { name: '🔴 사진 없음 줄을 뺀다', file: 'bridge', from: "    input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE,\n    '',\n", to: '' },
  // ── 사실 — 사진 (메인 검토 후 고침) ──
  { name: '🔴 사진 줄 조건을 뒤집는다', file: 'bridge',
    from: 'input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE', to: 'input.post.hasPhoto === true ? NO_PHOTO_LINE : PHOTO_UNSEEN_LINE' },
  { name: '🔴 사진 든 글에도 늘 「사진이 없습니다」(옛 판)', file: 'bridge',
    from: 'input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE', to: 'NO_PHOTO_LINE' },
  { name: '🔴 첫 댓글 입력이 잘라 낸 요약으로 사진을 잰다', file: 'targets',
    from: 'hasPostPhoto(pr.content)', to: 'hasPostPhoto(pr.content.slice(0, digestChars))' },
  { name: '🔴 추가 댓글 입력이 잘라 낸 요약으로 사진을 잰다', file: 'followupRun',
    from: 'hasPostPhoto(post.content)', to: 'hasPostPhoto(post.content.slice(0, DIGEST_CHARS))' },
  // ── 사실 — 요약은 글자만 (12-06) ──
  { name: '🔴 첫 댓글 입력 요약이 HTML 그대로(옛 판)', file: 'targets',
    from: 'bodyDigest: postContentToText(pr.content).slice(0, digestChars),', to: 'bodyDigest: pr.content.slice(0, digestChars),' },
  { name: '🔴 추가 댓글 입력 요약이 HTML 그대로(옛 판)', file: 'followupRun',
    from: 'bodyDigest: postContentToText(post.content).slice(0, DIGEST_CHARS),', to: 'bodyDigest: post.content.slice(0, DIGEST_CHARS),' },
  { name: '🔴 첫 댓글 입력이 server-only 모듈(post-html)에서 글자 함수를 부른다', file: 'targets',
    from: "import { postContentToText } from '../../src/lib/post-text'", to: "import { postContentToText } from '../../src/lib/post-html'" },
  { name: '🔴 추가 댓글 입력이 server-only 모듈(post-html)에서 글자 함수를 부른다', file: 'followupRun',
    from: "import { postContentToText } from '../../src/lib/post-text'", to: "import { postContentToText } from '../../src/lib/post-html'" },
  { name: '🔴 글자 함수가 평문도 손댄다(평문 바이트가 바뀐다)', file: 'postText',
    from: '  if (!isHtmlContent(content)) return content\n', to: "  if (!isHtmlContent(content)) return content.replace(/</g, '')\n" },
  { name: '🔴 평문 안의 `<img` 글자도 사진으로 본다', file: 'photo',
    from: 'return isHtmlContent(content) && /<img\\b/i.test(content)', to: 'return /<img\\b/i.test(content)' },
  { name: '🔴 예약 글 사진 확인이 판정식을 따로 베낀다(두 벌)', file: 'sched',
    from: 'const hasImage = hasPostPhoto(content)', to: 'const hasImage = isHtmlContent(content) && /<img\\b/i.test(content)' },
  { name: '🔴 [기억] 줄을 되살린다', file: 'bridge',
    from: '    input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE,\n', to: "    input.post.hasPhoto === true ? PHOTO_UNSEEN_LINE : NO_PHOTO_LINE,\n    '[기억] 이 사람에 대해 저장된 기억이 없습니다. 과거의 일을 지어내지 마세요.',\n" },
  { name: '🔴 게시판을 영문 값 그대로', file: 'bridge',
    from: 'boardLabel: boardLabelOf(input.post.boardLabel),', to: 'boardLabel: input.post.boardLabel,' },
  // ── 관문 ──
  { name: '🔴 ⑤ information → review 를 되살린다', file: 'candidate',
    from: 'if (assertive || ADVICE_MARKS.test(text)) {', to: "if (assertive || ADVICE_MARKS.test(text) || reactionType === 'information') {" },
  { name: '🔴 ⑤ 의학 표지를 지운다(그대로 둘 것)', file: 'candidate',
    from: 'if (assertive || ADVICE_MARKS.test(text)) {', to: 'if (assertive) {' },
  { name: '🔴 ⑦ information 금지 역할로 답을 버린다', file: 'candidate',
    from: "const roleHit = reactionType !== 'information' && ", to: 'const roleHit = ' },
  { name: '🔴 ③ 2개 결합 review 를 되살린다', file: 'ident',
    from: "n >= 3 ? 'regenerate' : 'pass'", to: "n >= 3 ? 'regenerate' : n === 2 ? ('review' as IdentStatus) : 'pass'" },
  { name: '🔴 ③ 3개 결합도 통과(그대로 둘 것)', file: 'ident',
    from: "n >= 3 ? 'regenerate' : 'pass'", to: "n >= 4 ? 'regenerate' : 'pass'" },
]

const hashAll = (): string => createHash('sha256')
  .update(Object.values(FILES).map((f) => readFileSync(join(root, f), 'utf-8')).join('\u0000')).digest('hex')
const before = hashAll()
const dir = mkdtempSync(join(tmpdir(), 'comment3-mut-'))
for (const d of ['src', 'scripts']) cpSync(join(root, d), join(dir, d), { recursive: true })
for (const f of ['tsconfig.json', 'tsconfig.ops.json', 'package.json']) cpSync(join(root, f), join(dir, f))
symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
const run = (): number => spawnSync('npx', ['tsx', '--tsconfig', join(dir, 'tsconfig.ops.json'), join(dir, 'scripts/comment3-check.mts')], {
  cwd: dir, env: process.env, encoding: 'utf-8',
}).status ?? 99

let bad = 0
try {
  const baseCode = run()
  console.log(`${baseCode === 0 ? '✅' : '❌'} 원본 사본 — 검사 exit ${baseCode}`)
  if (baseCode !== 0) bad += 1
  for (const m of MUTATIONS) {
    const path = join(dir, FILES[m.file])
    const src = readFileSync(path, 'utf-8')
    const n = src.split(m.from).length - 1
    if (n !== 1) { bad += 1; console.log(`❌ [${m.name}] 변이 지점 ${n}곳 — 정확히 1곳이어야 한다(죽은 방어)`); continue }
    writeFileSync(path, src.replace(m.from, m.to))
    try {
      const code = run()
      if (code === 0) { bad += 1; console.log(`❌ [${m.name}] → 검사가 통과했다(살아남음)`) } else console.log(`✅ [${m.name}] → 검사가 잡았다 (exit ${code})`)
    } finally {
      writeFileSync(path, src)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const unchanged = hashAll() === before
if (!unchanged) bad += 1
console.log(`\n${bad === 0 ? '✅ PASS' : '❌ FAIL'} — 변이 ${MUTATIONS.length}개 · worktree 변경 ${unchanged ? 0 : '있음'}`)
if (bad > 0) process.exit(1)
