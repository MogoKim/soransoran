/**
 * check:member-write 변이 — 검사가 진짜 잡는가. 변이마다 원본 글자를 한 곳 바꾸고 검사를 돌려 실패해야 통과다.
 * 🔴 원본은 메모리에 들고 있다가 finally 에서 되돌린다(셸 변수 백업을 쓰지 않는다). 끝나면 원본과 바이트가 같은지 본다.
 * 🔴 이 하네스가 도는 동안 같은 worktree 의 다른 검사를 돌리지 않는다 — 변이 코드가 섞인다.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
type Mutation = { name: string; file: string; from: string; to: string }

const MUTATIONS: Mutation[] = [
  {
    name: '태그 수 거절을 빼면',
    file: 'src/lib/actions/posts.ts',
    from: '  if (!picked.ok) return { error: picked.error }\n',
    to: '',
  },
  {
    name: '상한을 4로 올리면',
    file: 'src/lib/member-post-tags.ts',
    from: 'export const MAX_MEMBER_POST_TAGS = 3',
    to: 'export const MAX_MEMBER_POST_TAGS = 4',
  },
  {
    name: '표에 없는 태그를 조용히 건너뛰면',
    file: 'src/lib/member-post-tags.ts',
    from: '    if (!id) return { ok: false, error: MEMBER_TAG_UNKNOWN }',
    to: '    if (!id) continue',
  },
  {
    name: '꺼 둔 태그까지 읽으면',
    file: 'src/lib/actions/posts.ts',
    from: 'where: { slug: { in: picked.slugs }, active: true }',
    to: 'where: { slug: { in: picked.slugs } }',
  },
  {
    name: '옛 게시판 slug 를 통과시키면(쓸 수 있는 게시판 판정을 빼면)',
    file: 'src/lib/actions/posts.ts',
    from: 'const board = isWritableBoardSlug(boardSlug) ? getBoardBySlug(boardSlug) : undefined',
    to: 'const board = getBoardBySlug(boardSlug)',
  },
  {
    name: '켬에서 첫 게시판을 미리 고르면',
    file: 'src/lib/board-registry.ts',
    from: 'PIVOT_IA ? null : (WRITABLE_BOARDS[0]?.slug ?? null)',
    to: '(WRITABLE_BOARDS[0]?.slug ?? null)',
  },
  {
    name: '게시판 안 고름을 사진 올리는 중 뒤로 미루면',
    file: 'src/lib/post-policy.ts',
    from: "  if (input.boardMissing) return 'BOARD'\n  if (input.uploading) return 'UPLOADING'",
    to: "  if (input.uploading) return 'UPLOADING'\n  if (input.boardMissing) return 'BOARD'",
  },
  {
    name: '꺼짐에서도 태그를 그리면',
    file: 'src/lib/board-registry.ts',
    from: 'export const SHOW_TAGS: boolean = PIVOT_IA',
    to: 'export const SHOW_TAGS: boolean = true',
  },
  {
    name: '꺼짐에서도 새 이웃 더보기를 열면',
    file: 'src/lib/board-registry.ts',
    from: ": { take: 6, moreHref: null }",
    to: ": { take: 6, moreHref: '/neighbors' }",
  },
  {
    name: '꺼짐에서도 전체글을 열면',
    file: 'src/lib/board-registry.ts',
    from: "export const ALL_POSTS_OPEN: boolean = MENU_BOARDS.some((b) => b.type === 'ALL')",
    to: 'export const ALL_POSTS_OPEN: boolean = true',
  },
  {
    name: '태그 페이지의 꺼짐 404 를 빼면',
    file: 'src/app/tag/[slug]/page.tsx',
    from: '  if (!SHOW_TAGS) notFound()\n',
    to: '',
  },
  {
    name: '/neighbors 의 꺼짐 404 를 빼면',
    file: 'src/app/neighbors/page.tsx',
    from: '  if (!HOME_NEWCOMERS.moreHref) notFound()\n',
    to: '',
  },
  {
    name: '전체글이 꺼짐 판정을 무시하면',
    file: 'src/app/community/all/page.tsx',
    from: "return ALL_POSTS_OPEN ? getBoardBySlug('all') : undefined",
    to: "return getBoardBySlug('all')",
  },
]

function runCheck(): boolean {
  try {
    execFileSync('npx', ['tsx', 'scripts/member-write-check.mts'], { cwd: ROOT, stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

let caught = 0
let missed = 0
const originals = new Map<string, string>()
try {
  if (!runCheck()) {
    console.error('❌ 변이 전 검사가 이미 실패한다 — 멈춘다')
    process.exit(2)
  }
  for (const m of MUTATIONS) {
    const abs = join(ROOT, m.file)
    const original = originals.get(m.file) ?? readFileSync(abs, 'utf8')
    originals.set(m.file, original)
    if (original.split(m.from).length !== 2) {
      console.error(`  ❌ 변이 지점이 한 곳이 아니다 — ${m.name} (${m.file})`)
      missed += 1
      continue
    }
    writeFileSync(abs, original.replace(m.from, m.to))
    const stillPasses = runCheck()
    writeFileSync(abs, original)
    if (stillPasses) {
      missed += 1
      console.error(`  ❌ 못 잡음 — ${m.name}`)
    } else {
      caught += 1
      console.log(`  ✅ 잡음 — ${m.name}`)
    }
  }
} finally {
  for (const [file, original] of originals) writeFileSync(join(ROOT, file), original)
}
for (const [file, original] of originals) {
  if (readFileSync(join(ROOT, file), 'utf8') !== original) {
    console.error(`❌ 원복 실패 — ${file}`)
    process.exit(3)
  }
}
console.log(`\n${missed === 0 ? '✅' : '❌'} 변이 ${caught}/${MUTATIONS.length} 잡음 · 원복 확인`)
process.exit(missed === 0 ? 0 : 1)
