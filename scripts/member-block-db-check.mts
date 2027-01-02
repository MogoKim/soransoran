#!/usr/bin/env tsx
/**
 * 이 회원 글 안 보기 — **실제 Postgres** 에서 누르기 · 되돌리기와 그 뒤의 모든 읽기 자리를 확인한다.
 *
 * 🔴 격리 DB 사슬(scripts/ci-d100-db-check.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 화면이 부르는 함수와 서버 액션(blockMember · unblockMember)을 그대로 부른다. 대역은 세션 하나다
 *    (scripts/lib/viewer-session-shim.ts). 차단 줄을 여기서 직접 넣지 않는다 — 누르는 길까지 이어져야 통과다.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run member-block:db-check
 *
 * `--mutation` — 자기 변이(worktree 를 고치지 않고 OS 임시 사본에서 막는 줄을 하나씩 뺀다 · push-notify-db-check 와 같은 방식).
 * 🔴 변이 자리가 정확히 1곳이 아니면 FAIL 이다 — 지점 0곳은 죽은 방어다.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BoardType } from '@prisma/client'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

const SUMMARY_LABEL = '이 회원 글 안 보기 격리 DB 검사'
const TSCONFIG = 'scripts/tsconfig.viewer.json'

// ─────────── 자기 변이 ───────────

const ACTION = 'src/lib/actions/blocks.ts'
const POSTS = 'src/lib/queries/posts.ts'
const MY = 'src/lib/queries/my.ts'
const NOTIFY = 'src/lib/queries/notifications.ts'
type Mutation = { name: string; file: string; from: string; to: string }
const FILTER = '...(blockedIds.length ? { authorId: { notIn: blockedIds } } : {})'
const MUTATIONS: readonly Mutation[] = [
  { name: '① 게시판 · 태그 목록 필터', file: POSTS, from: `    ${FILTER},\n    ...(tagSlug`, to: '    ...(tagSlug' },
  { name: '② 최신 이어읽기 필터', file: POSTS, from: `      ...DISCOVERY_ELIGIBLE_WHERE,\n      ${FILTER},\n`, to: '      ...DISCOVERY_ELIGIBLE_WHERE,\n' },
  { name: '③ 글 상세 필터', file: POSTS, from: `      ...COMMUNITY_VISIBLE_WHERE,\n      ${FILTER},\n`, to: '      ...COMMUNITY_VISIBLE_WHERE,\n' },
  { name: '④ 상세의 댓글 필터', file: POSTS, from: 'blockedAuthorIds: blockedIds,', to: 'blockedAuthorIds: [],' },
  { name: '⑤ 홈 인기 필터', file: POSTS, from: 'loadHomePopularInputs(prisma, blockedIds, now)', to: 'loadHomePopularInputs(prisma, [], now)' },
  { name: '⑥ 스크랩 필터', file: MY, from: `      userId,\n      post: { ...COMMUNITY_VISIBLE_WHERE, ${FILTER} },`, to: '      userId,\n      post: { ...COMMUNITY_VISIBLE_WHERE },' },
  { name: '⑦ 내가 쓴 댓글 필터', file: MY, from: `      isDeleted: false,\n      post: { ...COMMUNITY_VISIBLE_WHERE, ${FILTER} },`, to: '      isDeleted: false,\n      post: { ...COMMUNITY_VISIBLE_WHERE },' },
  { name: '⑧ 알림 — 차단한 사람의 글', file: NOTIFY, from: 'blockedPostAuthorIds: blocks.map((b) => b.blockedUserId),', to: 'blockedPostAuthorIds: [],' },
  { name: '⑨ 알림 — 차단한 사람의 댓글', file: NOTIFY, from: 'excludedAuthorIds: [userId, ...blocks.map((b) => b.blockedUserId)],', to: 'excludedAuthorIds: [userId],' },
  { name: '⑩ 새 이웃 필터', file: 'src/lib/queries/greeting.ts', from: '    ...(blockedIds.length ? { authorId: { notIn: [...blockedIds] } } : {}),\n', to: '' },
  { name: '⑪ 베스트 필터', file: 'src/lib/queries/best.ts', from: '        ...(blockedIds.length ? { authorId: { notIn: [...blockedIds] } } : {}),\n', to: '' },
  { name: '⑫ 자기 자신 거절', file: ACTION, from: '  if (authorId === userId) return { error: BLOCK_SELF }\n', to: '' },
  { name: '⑬ 두 번 눌러도 한 줄', file: ACTION, from: 'skipDuplicates: true,', to: 'skipDuplicates: false,' },
  { name: '⑭ 내 줄만 푼다', file: ACTION, from: ', blockerId: member.userId } })', to: ' } })' },
  { name: '⑮ 가입 · 이용 제한 관문', file: ACTION, from: '  if (stopped) return { state: stopped }\n', to: '  void stopped\n' },
  { name: '⑯ 지운 댓글로는 못 막는다', file: ACTION, from: 'id: commentId, isDeleted: false,', to: 'id: commentId,' },
  { name: '⑰ 내려간 글로는 못 막는다', file: ACTION, from: 'where: { id: postId, ...COMMUNITY_VISIBLE_WHERE },', to: 'where: { id: postId },' },
]

function runMutations(): never {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const self = 'scripts/member-block-db-check.mts'
  const FAIL_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=\\d+ fail=([1-9]\\d*)`)
  const PASS_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=[1-9]\\d* fail=0`)
  const dir = mkdtempSync(join(tmpdir(), 'member-block-mut-'))
  const run = (): { code: number; stdout: string; tail: string } => {
    const r = spawnSync('npx', ['tsx', '--tsconfig', TSCONFIG, self], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
    const stdout = r.stdout ?? ''
    return { code: r.status ?? 99, stdout, tail: `${stdout}${r.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? '' }
  }
  let failed = 0
  try {
    // 🔴 tsconfig 는 복사한다 — 심볼릭 링크면 `@/*` 가 원본 src 로 풀려 변이가 닿지 않을 수 있다
    for (const entry of readdirSync(root)) {
      if (['src', 'scripts', '.git', '.next', 'tsconfig.json', 'tsconfig.ops.json'].includes(entry)) continue
      symlinkSync(join(root, entry), join(dir, entry))
    }
    copyFileSync(join(root, 'tsconfig.json'), join(dir, 'tsconfig.json'))
    copyFileSync(join(root, 'tsconfig.ops.json'), join(dir, 'tsconfig.ops.json'))
    cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
    cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true })

    console.log('\n══ 이 회원 글 안 보기 변이 시험 (worktree 변경 0) ══')
    const base = run()
    console.log(`  ${base.code === 0 && PASS_SUMMARY.test(base.stdout) ? '✅' : '🔴'} 기준선 — exit ${base.code} (${base.tail})`)
    if (base.code !== 0 || !PASS_SUMMARY.test(base.stdout)) throw new Error('기준선이 FAIL이다')

    for (const mutation of MUTATIONS) {
      const path = join(dir, mutation.file)
      const original = readFileSync(path, 'utf-8')
      const matches = original.split(mutation.from).length - 1
      if (matches !== 1) {
        failed += 1
        console.log(`  🔴 변이 자리 ${matches}곳(정확히 1곳이어야 함) — ${mutation.name}`)
        continue
      }
      writeFileSync(path, original.replace(mutation.from, mutation.to))
      try {
        const result = run()
        if (result.code === 0) {
          failed += 1
          console.log(`  🔴 살아남음 — ${mutation.name}`)
        } else if (!FAIL_SUMMARY.test(result.stdout)) {
          failed += 1
          console.log(`  🔴 로드 실패(검출 아님) — ${mutation.name} · ${result.tail}`)
        } else {
          const caught = result.stdout.split('\n').filter((line) => line.startsWith('  🔴 ')).map((line) => line.trim())
          console.log(`  ✅ 검출 — ${mutation.name}\n       ${caught.slice(0, 2).join('\n       ')}`)
        }
      } finally {
        writeFileSync(path, original)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(`\n${failed === 0 ? '✅ PASS' : `🔴 FAIL ${failed}건`} — 변이 ${MUTATIONS.length}개`)
  process.exit(failed === 0 ? 0 : 1)
}

if (process.argv.includes('--mutation')) runMutations()

// ─────────── 검사 ───────────

const { prisma } = await import('../src/lib/prisma')
const { setViewer } = await import('./lib/viewer-session-shim')
const { getGreetingsPage, getRecentGreetings } = await import('../src/lib/queries/greeting')
const { getHubSiblings } = await import('../src/lib/queries/tags')
const { loadBestPage } = await import('../src/lib/queries/best')
const { countNewReactions, getReactionList, hasUnreadReactions } = await import('../src/lib/queries/notifications')
const { readMemberBlockedPersonas } = await import('../src/lib/persona-member-block')
const { BEST_POLICY_VERSION } = await import('../src/lib/best-ranking')
const { GREETING_CATEGORY } = await import('../src/lib/greeting-policy')
const { MEMBER_BLOCKED, MEMBER_NOT_FOUND, ONBOARDING_REQUIRED } = await import('../src/lib/onboarding-guard')
const { POST_NOT_FOUND } = await import('../src/lib/post-policy')
const { COMMENT_NOT_FOUND } = await import('../src/lib/comment-policy')

// 🔴 아래 셋은 로그인 모듈을 읽는다. `import` · `typeof import` 로 타입을 끌어오면 Next 전역 타입이 따라 들어와
//    scripts 전체의 ProcessEnv 모양이 바뀌고 다른 검사 파일의 typecheck:ops 가 깨진다. 쓰는 칸만 적는다.
const require = createRequire(import.meta.url)
type Row = { id: string }
type ThreadComment = Row & { state: string }
type BlockResult = { error?: string; done?: boolean; redirectTo?: string; needsOnboarding?: boolean }
const { blockMember, unblockMember } = require('../src/lib/actions/blocks') as {
  blockMember: (prev: BlockResult, formData: FormData) => Promise<BlockResult>
  unblockMember: (blockId: string) => Promise<BlockResult>
}
const { getBlockedUserIds, getHomePopularViews, getPostDetail, getPostsByBoard, getRecentDiscoveryPosts } = require('../src/lib/queries/posts') as {
  getBlockedUserIds: () => Promise<string[]>
  getHomePopularViews: () => Promise<{ mobile: Row[] }>
  getPostDetail: (id: string) => Promise<{ threads: { root: ThreadComment; replies: ThreadComment[] }[] } | null>
  getPostsByBoard: (boards: BoardType[], sort?: 'latest', page?: number, tagSlug?: string) => Promise<{ posts: Row[]; total: number }>
  getRecentDiscoveryPosts: (take: number) => Promise<Row[]>
}
const { getMyBlockedMembers, getMyComments, getMyScraps } = require('../src/lib/queries/my') as {
  getMyBlockedMembers: (userId: string) => Promise<{ blockId: string; name: string }[]>
  getMyComments: (userId: string) => Promise<{ post: Row }[]>
  getMyScraps: (userId: string) => Promise<{ post: Row }[]>
}

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

async function wipe(): Promise<void> {
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.bestSelection.deleteMany({})
  await prisma.scrap.deleteMany({})
  await prisma.postTag.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

const TAG = 'member-block-check'
const BOARD = 'THIRTIES' as const
const joined = new Date(Date.now() - 24 * 3_600_000)
let seq = 0
const user = (name: string, data: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { nickname: name, isOnboarded: true, createdAt: joined, ...data }, select: { id: true } }).then((u) => u.id)
const post = (authorId: string, title: string, data: Record<string, unknown> = {}) =>
  prisma.post.create({ data: { boardType: BOARD, title, content: '본문', authorId, ...data }, select: { id: true } }).then((p) => p.id)
const comment = (postId: string, authorId: string | null, content: string, data: Record<string, unknown> = {}) =>
  prisma.comment
    .create({
      data: { postId, authorId, content, commentOrigin: authorId ? 'MEMBER' : 'GUEST', ...(authorId ? {} : { guestNickname: '지나가는이' }), ...data },
      select: { id: true },
    })
    .then((c) => c.id)

const form = (fields: Record<string, string>): FormData => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}
const press = (fields: Record<string, string>) => blockMember({}, form(fields))

type World = {
  me: string
  /** 막을 사람 B 와 그대로 보여야 할 사람 C 의 글 · 인사 · 댓글 */
  who: Record<'B' | 'C', { id: string; post: string; greeting: string; comment: string }>
  myPost: string
}

/**
 * 한 벌을 만든다 — B 와 C 는 모든 자리에 똑같이 있다.
 * 알림은 셋이다: 내 글에 그 사람이 단 댓글 · 그 사람의 글에서 내 댓글에 제삼자가 단 답글.
 */
async function build(kind: 'member' | 'linkedA' | 'linkedB'): Promise<World> {
  await wipe()
  const tag = await prisma.tag.upsert({ where: { slug: TAG }, create: { slug: TAG, label: '검사' }, update: { active: true }, select: { id: true } })
  const me = await user('나')
  const d = await user('제삼자')
  const myPost = await post(me, '내 글')
  const one = async (key: 'B' | 'C') => {
    const id = await user(`이웃${key}`)
    if (kind === 'linkedA') await prisma.persona.create({ data: { code: `MB${key}`, userId: id, status: 'active' } })
    if (kind === 'linkedB') await prisma.operatorWriter.create({ data: { code: `MB${key}`, userId: id } })
    const p = await post(id, `글${key}`, { tags: { create: { tagId: tag.id, source: 'MEMBER' } } })
    const greeting = await post(id, `인사${key}`, { boardType: 'FREE', category: GREETING_CATEGORY, indexPromotionBlocked: true })
    await prisma.bestSelection.create({ data: { postId: p, policyVersion: BEST_POLICY_VERSION, recordedBy: 'event', scoreAtEntry: 0, peakRank: 0 } })
    await prisma.scrap.create({ data: { postId: p, userId: me } })
    const mine = await comment(p, me, `${key}의 글에 쓴 내 댓글`)
    await comment(p, d, `${key}의 글에서 온 답글`, { parentId: mine })
    return { id, post: p, greeting, comment: await comment(myPost, id, `${key}의 댓글`) }
  }
  return { me, who: { B: await one('B'), C: await one('C') }, myPost }
}

/** 보는 사람에게 이 사람의 것이 보이는 자리 — 화면이 부르는 함수를 그대로 부른다 */
async function seen(w: World, key: 'B' | 'C'): Promise<Record<string, boolean>> {
  const t = w.who[key]
  const blockedIds = await getBlockedUserIds() // 홈 · 이웃 · 베스트 · 이어읽기 화면이 넘기는 값
  const has = (rows: readonly { id: string }[], id: string) => rows.some((r) => r.id === id)
  const board = await getPostsByBoard([BOARD])
  const best = await loadBestPage(prisma, { page: 1, blockedIds })
  const detail = await getPostDetail(w.myPost)
  const comments = (detail?.threads ?? []).flatMap((x) => [x.root, ...x.replies])
  const reactions = await getReactionList(prisma, w.me)
  const other = await post(w.me, `이어읽기 기준${(seq += 1)}`)
  const siblings = await getHubSiblings(prisma, { currentPostId: other, tagSlugs: [TAG], blockedIds })
  const latest = await getRecentDiscoveryPosts(50)
  await prisma.post.delete({ where: { id: other } })
  return {
    '홈 인기': has((await getHomePopularViews()).mobile, t.post),
    '홈 새 이웃': has(await getRecentGreetings(10, blockedIds), t.greeting),
    게시판: has(board.posts, t.post),
    태그: has((await getPostsByBoard([BOARD], 'latest', 1, TAG)).posts, t.post),
    베스트: !best.outOfRange && has(best.posts, t.post),
    '이웃 화면': has((await getGreetingsPage(1, blockedIds)).greetings, t.greeting),
    상세: (await getPostDetail(t.post)) !== null,
    댓글: comments.some((c) => c.id === t.comment && c.state === 'live'),
    '댓글 글자': JSON.stringify(detail?.threads ?? []).includes(`${key}의 댓글`),
    이어읽기: has(latest, t.post),
    '같은 주제': has(siblings, t.post),
    스크랩: (await getMyScraps(w.me)).some((s) => s.post.id === t.post),
    '내가 쓴 댓글': (await getMyComments(w.me)).some((c) => c.post.id === t.post),
    '알림 — 그 사람 댓글': reactions.some((r) => r.href.endsWith(`#comment-${t.comment}`)),
    '알림 — 그 사람 글': reactions.some((r) => r.href.includes(t.post)),
  }
}
const all = (value: boolean, of: Record<string, boolean>) => Object.fromEntries(Object.keys(of).map((k) => [k, value]))

async function main(): Promise<void> {
  const responses: unknown[] = []
  for (const kind of ['member', 'linkedA', 'linkedB'] as const) {
    console.log(`\n① 막기 전 · 막은 뒤 · 되돌린 뒤 — 계정 종류 ${kind}`)
    const w = await build(kind)
    setViewer(w.me)
    const before = await seen(w, 'B')
    expect('막기 전 B 는 모든 자리에 있다', before, all(true, before))
    const boardBefore = (await getPostsByBoard([BOARD])).total
    const alarmsBefore = (await countNewReactions(prisma, w.me, joined)).count

    const pressed = await press({ postId: w.who.B.post })
    const after = await seen(w, 'B')
    expect('막은 뒤 B 는 어느 자리에도 없다', after, all(false, after))
    const cAfter = await seen(w, 'C')
    expect('C 는 그대로다', cAfter, all(true, cAfter))
    expect('게시판 개수도 1 줄고 · 푸시가 세는 수는 2 준다',
      [boardBefore - (await getPostsByBoard([BOARD])).total, alarmsBefore - (await countNewReactions(prisma, w.me, joined)).count], [1, 2])
    expect('내 목록에 B 한 줄', (await getMyBlockedMembers(w.me)).map((m) => m.name), ['이웃B'])

    setViewer(w.who.C.id)
    expect('C 가 보는 화면에는 B 가 그대로다', [(await getPostDetail(w.who.B.post)) !== null, (await getPostsByBoard([BOARD])).posts.some((p) => p.id === w.who.B.post)], [true, true])
    setViewer(w.who.B.id)
    expect('B 가 보는 화면에는 내 글이 그대로다(한쪽만 안 보인다)', (await getPostDetail(w.myPost)) !== null, true)
    setViewer(null)
    expect('비로그인에게도 그대로다', (await getPostDetail(w.who.B.post)) !== null, true)

    setViewer(w.me)
    if (kind === 'linkedA') {
      expect('댓글 대상 판정도 같은 줄을 읽는다', [...(await readMemberBlockedPersonas(prisma, [w.me], 'code')).get(w.me) ?? []], ['MBB'])
    }
    const [row] = await getMyBlockedMembers(w.me)
    const undone = await unblockMember(row!.blockId)
    const back = await seen(w, 'B')
    expect('되돌리면 모든 자리에 돌아온다', back, all(true, back))

    // 댓글에서 눌러도 같다
    const viaComment = await press({ commentId: w.who.B.comment })
    expect('댓글에서 눌러도 B 가 사라진다', await seen(w, 'B'), after)
    responses.push([pressed, undone, viaComment, await press({ postId: w.who.B.post })])
  }
  expect('계정 종류가 달라도 응답이 같다', [responses[1], responses[2]], [responses[0], responses[0]])
  expect('글에서 누르면 그 글의 게시판으로 · 댓글에서는 그 자리', responses[0],
    [{ done: true, redirectTo: '/community/30s' }, { done: true }, { done: true }, { done: true, redirectTo: '/community/30s' }])

  console.log('\n② 누르기의 경계')
  const w = await build('member')
  const rows = () => prisma.userBlock.count()
  setViewer(w.me)
  const many = await Promise.all(Array.from({ length: 8 }, (_, i) => press(i % 2 ? { postId: w.who.B.post } : { commentId: w.who.B.comment })))
  expect('동시에 8번 눌러도 모두 성공 · 한 줄', [many.every((r) => r.done === true), await rows()], [true, 1])
  expect('내 글 · 내 댓글은 거절 · 줄이 늘지 않는다',
    [Boolean((await press({ postId: w.myPost })).error), Boolean((await press({ commentId: await comment(w.myPost, w.me, '내 것') })).error), await rows()], [true, true, 1])
  const guest = await comment(w.myPost, null, '비회원 댓글')
  const deleted = await comment(w.myPost, w.who.C.id, '지운 댓글', { isDeleted: true })
  const hidden = await post(w.who.C.id, '내려간 글', { status: 'HIDDEN' })
  const underHidden = await comment(hidden, w.who.C.id, '내려간 글의 댓글')
  expect('비회원 · 지운 · 없는 · 내려간 글의 댓글은 같은 문장',
    await Promise.all([guest, deleted, 'nope', underHidden].map(async (commentId) => (await press({ commentId })).error)), Array(4).fill(COMMENT_NOT_FOUND))
  expect('없는 글 · 내려간 글 · 빈 요청은 같은 문장',
    [(await press({ postId: 'nope' })).error, (await press({ postId: hidden })).error, (await press({})).error], Array(3).fill(POST_NOT_FOUND))
  expect('회원 번호를 직접 보내도 아무 일이 없다', [Boolean((await press({ userId: w.who.C.id, blockedUserId: w.who.C.id })).error), await rows()], [true, 1])

  console.log('\n③ 되돌리기의 경계')
  const mine = (await getMyBlockedMembers(w.me))[0]!.blockId
  setViewer(w.who.C.id)
  await unblockMember(mine)
  expect('남의 줄 번호로는 풀리지 않는다', await rows(), 1)
  setViewer(w.me)
  expect('두 번 되돌려도 성공 · 0줄', [await unblockMember(mine), await unblockMember(mine), await rows()], [{ done: true }, { done: true }, 0])

  console.log('\n④ 관문 — 기존 회원 쓰기와 같다')
  const fields = { postId: w.who.B.post }
  setViewer(null)
  expect('비로그인', [(await press(fields)).error, (await unblockMember(mine)).error], ['로그인이 필요합니다.', '로그인이 필요합니다.'])
  setViewer('no-such-member')
  expect('회원 행이 없는 로그인', (await press(fields)).error, MEMBER_NOT_FOUND)
  setViewer(await user('가입중', { isOnboarded: false }))
  expect('가입을 안 마친 사람', await press(fields), { error: ONBOARDING_REQUIRED, needsOnboarding: true })
  setViewer(await user('제한된이', { isBlocked: true }))
  expect('이용 제한', await press(fields), { error: MEMBER_BLOCKED })
  expect('관문에서 막힌 뒤 저장 0', await rows(), 0)
  const busy = await user('연타')
  setViewer(busy)
  let stoppedAt = 0
  for (let i = 1; i <= 31 && !stoppedAt; i += 1) if ((await press(fields)).error) stoppedAt = i
  expect('1분에 30번까지', stoppedAt, 31)

  console.log('\n⑤ 종의 점')
  const w2 = await build('member')
  setViewer(w2.me)
  await prisma.comment.deleteMany({ where: { id: w2.who.C.comment } })
  await prisma.comment.deleteMany({ where: { postId: w2.who.C.post, parentId: { not: null } } })
  expect('B 의 것만 남으면 점이 켜져 있다가', await hasUnreadReactions(prisma, w2.me), true)
  await press({ postId: w2.who.B.post })
  expect('막으면 꺼진다', await hasUnreadReactions(prisma, w2.me), false)

  await wipe()
  await prisma.tag.deleteMany({ where: { slug: TAG } })
}

try {
  await main()
} catch (error) {
  fail += 1
  console.error(`  🔴 검사가 멈췄다 — ${(error as Error).stack}`)
} finally {
  await prisma.$disconnect()
}
console.log(`\n${SUMMARY_LABEL} — pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
