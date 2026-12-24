#!/usr/bin/env tsx
/**
 * 검색 절벽 B-중 — **실제 Postgres** 에서 자동(Persona) 글의 검색 자격 채우기와 그 판정을 읽는 표면을 확인한다(2026-12-23 결정 ①).
 *
 *   ① 경계 499 · 500 · 501(태그 뺀 글자 · 글 + 공개 댓글) · `<img>` 주소 100자+ 는 0자 · 지운 댓글은 세지 않는다
 *   ② 실회원 글은 칸이 비어 있어도 검색 자격 · cron 후보가 아니다
 *   ③ 채운 뒤 댓글이 지워져 500 아래로 내려가도 유지(자격 잃기 0)
 *   ④ 겹친 두 틱 — write 1 · 먼저 채운 시각 유지
 *   ⑤ batch 상한 — 한 번에 500편만 읽고, 한 틱이 후보 전부를 끝까지 훑는다(얇은 옛 글 500편이 새 글을 막지 않는다)
 *   ⑥ 허브 8편 셈은 검색 자격과 무관(기본 3축)
 *   ⑦ 상세 metadata — 비자격 자동 글 = description · canonical · OG 있음 + robots noindex,follow · JSON-LD 없음 / 자격 글 = index
 *      (표본 10: 자격 5 · 비자격 5 를 표로 찍는다)
 *   ⑧ 초기 채움 셈만(write: false) = 쓰기 0
 *
 * 🔴 격리 DB 사슬(scripts/ci-d100-db-check.sh · work/pg/run-chain.sh)에서 돈다. 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 cron 이 부르는 함수(fillSearchEligible) · 상세가 부르는 함수(loadPostDetail · postDetailMetadataOf) ·
 *    허브가 부르는 함수(countIndexableTagPosts)를 그대로 부른다. 바꾸는 것은 시계와(④) 쓰기 순서뿐이다.
 *    상세 두 함수는 auth · Next 를 끌고 와 ops 타입검사를 깨뜨리므로 JS 자식(scripts/lib/search-eligible-detail-probe.mjs)이 부른다.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run search-eligible:db-check
 *
 * `--mutation` — 자기 변이(현재 worktree 를 고치지 않고 OS 임시 사본에서 불변 조건을 하나씩 깨뜨린다 ·
 * push-notify-db-check 와 같은 방식). 변이마다 이 검사가 판정 FAIL 을 남겨야 통과다.
 * 🔴 변이 자리가 정확히 1곳이 아니면(0곳 = 문장이 옮겨졌다) FAIL 이다 — 지점 0곳은 죽은 방어다.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrismaClient } from '@prisma/client'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

const SUMMARY_LABEL = 'search-eligible 격리 DB 검사'

// ─────────── 자기 변이 ───────────

const GATE = 'src/lib/post-visibility.ts'
const FILL = 'src/lib/search-eligible.ts'
type Mutation = { name: string; file: string; from: string; to: string }
const MUTATIONS: readonly Mutation[] = [
  {
    name: '① 검색 자격 where 의 OR 를 AND 로(→ ② 실회원 글이 sitemap · RSS 에서 빠짐)',
    file: GATE,
    from: '  OR: [{ personaId: null }, { searchEligibleAt: { not: null } }],',
    to: '  AND: [{ personaId: null }, { searchEligibleAt: { not: null } }],',
  },
  {
    name: '② 검색 자격 술어의 || 를 && 로(→ ② 실회원 글 noindex · ⑦ 자격 글 noindex)',
    file: GATE,
    from: "return isSearchBaseIndexable(p) && (p.personaId === null || p.searchEligibleAt !== null)",
    to: "return isSearchBaseIndexable(p) && (p.personaId === null && p.searchEligibleAt !== null)",
  },
  {
    name: '③ 글자 하한 500 → 0(→ ① 499 도 채움)',
    file: FILL,
    from: 'export const SEARCH_ELIGIBLE_MIN_CHARS = 500',
    to: 'export const SEARCH_ELIGIBLE_MIN_CHARS = 0',
  },
  {
    name: '④ 글자를 HTML 길이(content.length)로(→ ① 이미지 주소 글이 자격)',
    file: FILL,
    from: "return postContentToText(content).replace(/\\s+/g, ' ').trim().length",
    to: 'return content.length',
  },
  {
    name: '⑤ 허브 셈 where 를 검색 자격(SEARCH_INDEXABLE_WHERE)으로(→ ⑥ 비자격 8편 허브가 0)',
    file: 'src/lib/queries/tags.ts',
    from: "import { COMMUNITY_VISIBLE_WHERE, DISCOVERY_ELIGIBLE_WHERE, SEARCH_BASE_WHERE } from '@/lib/post-visibility'",
    to: "import { COMMUNITY_VISIBLE_WHERE, DISCOVERY_ELIGIBLE_WHERE, SEARCH_INDEXABLE_WHERE as SEARCH_BASE_WHERE } from '@/lib/post-visibility'",
  },
  {
    name: '⑥ 상세 본문 노출(description · canonical · OG)을 검색 자격(isSearchIndexable)으로(→ ⑦ 비자격 글 공유 카드 · description 사라짐)',
    file: 'src/lib/post-detail-route.ts',
    from: "import { isSearchBaseIndexable, robotsMetaFor } from '@/lib/post-visibility'",
    to: "import { isSearchIndexable as isSearchBaseIndexable, robotsMetaFor } from '@/lib/post-visibility'",
  },
  {
    name: '⑦ 채움 where 에서 「비어 있는 행만」 빼기(→ ④ 겹친 틱이 먼저 채운 시각을 덮음)',
    file: FILL,
    from: 'where: { id: { in: ids }, searchEligibleAt: null },',
    to: 'where: { id: { in: ids } },',
  },
  {
    name: '⑧ 한 틱이 첫 batch 만 보기(→ ⑤ 얇은 옛 글 500편 뒤의 새 글을 영영 안 읽음)',
    file: FILL,
    from: '    if (posts.length < SEARCH_ELIGIBLE_BATCH) break',
    to: '    break',
  },
]

function runMutations(): never {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const self = 'scripts/search-eligible-db-check.mts'
  const FAIL_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=\\d+ fail=([1-9]\\d*)`)
  const PASS_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=[1-9]\\d* fail=0`)
  const dir = mkdtempSync(join(tmpdir(), 'search-eligible-mut-'))
  const run = (): { code: number; stdout: string; tail: string } => {
    const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.ops.json', self], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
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

    console.log('\n══ 검색 자격 변이 시험 (worktree 변경 0) ══')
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
          // 판정 FAIL 줄만(expect 의 실패 표시는 줄 머리 `  🔴 `) — 이름에 🔴 가 든 통과 줄과 섞지 않는다
          const caught = result.stdout.split('\n').filter((line) => line.startsWith('  🔴 ')).map((line) => line.trim())
          console.log(`  ✅ 검출 — ${mutation.name}\n       ${caught.slice(0, 3).join('\n       ')}`)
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

const { SEARCH_ELIGIBLE_BATCH, SEARCH_ELIGIBLE_MIN_CHARS, charsOf, fillSearchEligible } = await import('../src/lib/search-eligible')
const { SEARCH_INDEXABLE_WHERE } = await import('../src/lib/post-visibility')
const { countIndexableTagPosts } = await import('../src/lib/queries/tags')
const { prisma: appPrisma } = await import('../src/lib/prisma')

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const H = 3_600_000
const D = 24 * H
const T0 = new Date('2026-12-24T03:00:00.000Z')

async function wipe(): Promise<void> {
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } })
  await prisma.comment.deleteMany({})
  await prisma.postTag.deleteMany({})
  await prisma.tag.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.userBlock.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

let seq = 0
type Ids = { authorId: string; personaId: string | null }
const mkPost = (by: Ids, content: string, data: Record<string, unknown> = {}) =>
  prisma.post
    .create({
      data: {
        boardType: 'THIRTIES',
        title: `글${(seq += 1)}`,
        content,
        authorId: by.authorId,
        ...(by.personaId ? { personaId: by.personaId, source: 'SYSTEM' as const } : {}),
        createdAt: new Date(T0.getTime() - 10 * D),
        ...data,
      },
      select: { id: true },
    })
    .then((p) => p.id)
const mkComment = (postId: string, authorId: string, content: string, data: Record<string, unknown> = {}) =>
  prisma.comment.create({ data: { postId, authorId, content, ...data }, select: { id: true } }).then((c) => c.id)
const filledAt = async (id: string) => (await prisma.post.findUniqueOrThrow({ where: { id }, select: { searchEligibleAt: true } })).searchEligibleAt?.toISOString() ?? null
/** 검색 자격 where 로 잡히는가 — sitemap · RSS · IndexNow 가 같이 읽는 조각 */
const inSearchWhere = async (id: string) => (await prisma.post.count({ where: { id, ...SEARCH_INDEXABLE_WHERE } })) === 1

/** 상세 표면 — robots · description · og:title · canonical · JSON-LD(PostStructuredData 와 같은 술어) · 자식 탐침이 실제 함수로 잰다 */
type Surface = { robots: string; description: boolean; ogTitle: boolean; canonical: boolean; jsonLd: boolean }
const PROBE = join(dirname(fileURLToPath(import.meta.url)), 'lib', 'search-eligible-detail-probe.mjs')
function surfacesOf(ids: readonly string[]): (Surface | null)[] {
  const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.ops.json', PROBE, ...ids], { cwd: join(dirname(PROBE), '..', '..'), encoding: 'utf-8', env: process.env, timeout: 120_000 })
  const last = (r.stdout ?? '').trim().split('\n').at(-1) ?? ''
  if (r.status !== 0 || !last.startsWith('{')) throw new Error(`상세 탐침 실패 exit ${r.status} · ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`)
  const parsed: Record<string, Surface | null> = JSON.parse(last)
  return ids.map((id) => parsed[id] ?? null)
}
const surfaceOf = (id: string): Surface | null => surfacesOf([id])[0]

async function main(): Promise<void> {
  await wipe()
  const memberId = (await prisma.user.create({ data: { nickname: '회원', isOnboarded: true }, select: { id: true } })).id
  const pu = (await prisma.user.create({ data: { nickname: '자동', isOnboarded: true }, select: { id: true } })).id
  const personaId = (await prisma.persona.create({ data: { code: 'PSE1', userId: pu, status: 'active' }, select: { id: true } })).id
  const AUTO: Ids = { authorId: pu, personaId }
  const MEMBER: Ids = { authorId: memberId, personaId: null }

  console.log('\n① 경계 — 글 + 공개 댓글의 태그 뺀 글자')
  const IMG = `<p><img src="https://example.com/${'x'.repeat(150)}.jpg"></p>`
  const body400 = `<p>${'가'.repeat(400)}</p>${IMG}`
  expect('전제: 본문 400자(사진 주소 0자 · 태그 0자) · HTML 길이는 500 이상', [charsOf(body400), body400.length >= SEARCH_ELIGIBLE_MIN_CHARS], [400, true])
  expect('전제: 하한 = 500', SEARCH_ELIGIBLE_MIN_CHARS, 500)
  const p499 = await mkPost(AUTO, body400)
  await mkComment(p499, memberId, '나'.repeat(99))
  await mkComment(p499, memberId, '다'.repeat(1000), { isDeleted: true })
  const p500 = await mkPost(AUTO, body400)
  await mkComment(p500, memberId, `  ${'나'.repeat(50)}   \n\n  `)
  await mkComment(p500, pu, '나'.repeat(50), { personaId })
  const p501 = await mkPost(AUTO, body400)
  await mkComment(p501, memberId, '나'.repeat(101))
  const pImg = await mkPost(AUTO, `${IMG}${IMG}${IMG}`)
  await mkComment(pImg, memberId, '라'.repeat(100))
  const t1 = new Date(T0.getTime())
  const r1 = await fillSearchEligible(prisma, t1)
  expect('499자 → 비어 있음(지운 댓글 1000자는 세지 않는다)', await filledAt(p499), null)
  expect('500자 → 채움(공백 묶음은 한 칸 · Persona 댓글도 공개 댓글)', await filledAt(p500), t1.toISOString())
  expect('501자 → 채움', await filledAt(p501), t1.toISOString())
  expect('사진 주소 3개(HTML 600자+) + 댓글 100자 → 비어 있음', await filledAt(pImg), null)
  expect('틱 결과 — scanned 4 · eligible 2 · filled 2', [r1.scanned, r1.eligible, r1.filled], [4, 2, 2])
  expect('검색 자격 where · 술어 — 499 ✕ · 500 ✓', [await inSearchWhere(p499), await inSearchWhere(p500)], [false, true])

  console.log('\n② 실회원 글 — 칸이 비어 있어도 검색 자격 · cron 후보 아님')
  const pMember = await mkPost(MEMBER, '<p>짧은 회원 글</p>')
  const r2 = await fillSearchEligible(prisma, new Date(t1.getTime() + H))
  expect('후보는 자동 글만(이미 채운 2편 제외 → 499 · 사진 2편)', r2.scanned, 2)
  expect('실회원 글 칸은 그대로 비어 있다(cron 이 쓰지 않는다)', await filledAt(pMember), null)
  expect('실회원 글은 검색 자격 where 에 잡힌다', await inSearchWhere(pMember), true)
  expect('실회원 글 상세 robots = index,follow', surfaceOf(pMember)?.robots, 'index,follow')

  console.log('\n③ 한 번 채우면 유지 — 댓글이 지워져 500 아래로 내려가도')
  await prisma.comment.updateMany({ where: { postId: p501 }, data: { isDeleted: true } })
  await fillSearchEligible(prisma, new Date(t1.getTime() + 2 * H))
  expect('지운 뒤 다음 틱에도 그 시각 그대로 · 검색 자격 그대로', [await filledAt(p501), await inSearchWhere(p501)], [t1.toISOString(), true])

  console.log('\n④ 겹친 두 틱 — write 1 · 먼저 채운 시각 유지')
  const pRace = await mkPost(AUTO, `<p>${'마'.repeat(600)}</p>`)
  const tA = new Date(t1.getTime() + 3 * H)
  const tB = new Date(t1.getTime() + 3 * H + 30_000)
  let reachedWrite: () => void = () => {}
  const reached = new Promise<void>((resolve) => { reachedWrite = resolve })
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  // 틱 B — 읽기는 다 끝내고 쓰기 직전에 멈춘다. 그 사이 틱 A 가 읽고 쓴다
  const lateWriter = new Proxy(prisma.post, {
    get: (target, key) =>
      key === 'updateMany'
        ? async (args: Parameters<typeof prisma.post.updateMany>[0]) => {
            reachedWrite()
            await gate
            return prisma.post.updateMany(args)
          }
        : Reflect.get(target, key),
  })
  const tickB = fillSearchEligible({ post: lateWriter, comment: prisma.comment }, tB)
  await reached
  const rA = await fillSearchEligible(prisma, tA)
  release()
  const rB = await tickB
  expect('A filled 1 · B filled 0(같은 글을 둘 다 자격으로 읽었어도)', [rA.filled, rB.eligible >= 1, rB.filled], [1, true, 0])
  expect('채운 시각 = 먼저 쓴 틱 A', await filledAt(pRace), tA.toISOString())

  console.log('\n⑤ batch 상한 — 한 번에 500편 · 한 틱이 후보 전부를 끝까지')
  const old = new Date(T0.getTime() - 300 * D)
  await prisma.post.createMany({
    data: Array.from({ length: SEARCH_ELIGIBLE_BATCH * 2 + 1 }, (_, i) => ({
      boardType: 'FORTIES' as const,
      title: `얇은 옛 글${i}`,
      content: '<p>짧다</p>',
      authorId: pu,
      personaId,
      source: 'SYSTEM' as const,
      createdAt: new Date(old.getTime() + i * 60_000),
    })),
  })
  const pNewest = await mkPost(AUTO, `<p>${'바'.repeat(520)}</p>`, { createdAt: T0 })
  const candidates = await prisma.post.count({ where: { status: 'PUBLISHED', personaId: { not: null }, searchEligibleAt: null } })
  const takes: number[] = []
  const counting = new Proxy(prisma.post, {
    get: (target, key) =>
      key === 'findMany'
        ? (args: Parameters<typeof prisma.post.findMany>[0]) => {
            takes.push(args?.take ?? -1)
            return prisma.post.findMany(args)
          }
        : Reflect.get(target, key),
  })
  const r5 = await fillSearchEligible({ post: counting, comment: prisma.comment }, new Date(t1.getTime() + 4 * H))
  expect(`글 조회마다 take = ${SEARCH_ELIGIBLE_BATCH} · 후보 ${candidates}편(1,001 이상)을 ${Math.floor(candidates / SEARCH_ELIGIBLE_BATCH) + 1}번에 나눠 전부`,
    [candidates > SEARCH_ELIGIBLE_BATCH * 2, takes.every((t) => t === SEARCH_ELIGIBLE_BATCH), takes.length, r5.scanned],
    [true, true, Math.floor(candidates / SEARCH_ELIGIBLE_BATCH) + 1, candidates])
  expect('🔴 얇은 옛 글 1,001편 뒤의 새 글도 같은 틱에 채움', await filledAt(pNewest), new Date(t1.getTime() + 4 * H).toISOString())
  await prisma.post.deleteMany({ where: { title: { startsWith: '얇은 옛 글' } } })

  console.log('\n⑥ 허브 8편 셈 — 검색 자격과 무관(기본 3축)')
  const hub = await prisma.tag.create({ data: { slug: 'se-hub', label: '자격허브' }, select: { id: true } })
  for (let i = 0; i < 8; i += 1) {
    const p = await mkPost(AUTO, '<p>얇은 자동 글</p>')
    await prisma.postTag.create({ data: { postId: p, tagId: hub.id, source: 'AUTO' } })
  }
  const hidden = await mkPost(AUTO, '<p>숨김</p>', { status: 'HIDDEN' })
  await prisma.postTag.create({ data: { postId: hidden, tagId: hub.id, source: 'AUTO' } })
  expect('비자격 자동 글 8편 → 허브 셈 8(숨김 글은 빠진다)', await countIndexableTagPosts('se-hub'), 8)

  console.log('\n⑦ 상세 metadata — 본문 노출(3축)과 검색 가부(글자 자격)를 가른다 · 표본 10')
  const eligible: string[] = []
  const thin: string[] = []
  for (let i = 0; i < 5; i += 1) {
    eligible.push(await mkPost(AUTO, `<p>${'사'.repeat(300)}</p>`, { searchEligibleAt: t1 }))
    const t = await mkPost(AUTO, `<p>${'아'.repeat(120 + i)}</p>`)
    await mkComment(t, memberId, '짧은 댓글')
    thin.push(t)
  }
  await fillSearchEligible(prisma, new Date(t1.getTime() + 5 * H))
  const micro = await mkPost(MEMBER, '<p>원문</p>', { isMicroSeed: true, permanentNoindex: true, indexPromotionBlocked: true })
  const surfaces = surfacesOf([...eligible, ...thin, micro])
  const table = [...eligible, ...thin].map((id, i) => {
    const s = surfaces[i]
    return `| ${i < eligible.length ? '자격' : '비자격'} | ${id} | ${s?.robots} | ${s?.description ? '있음' : '없음'} | ${s?.ogTitle ? '글 제목' : '없음'} | ${s?.canonical ? '있음' : '없음'} | ${s?.jsonLd ? '있음' : '없음'} |`
  })
  const want = (index: boolean): Surface => ({ robots: index ? 'index,follow' : 'noindex,follow', description: true, ogTitle: true, canonical: true, jsonLd: index })
  expect('자격 5편 — index,follow · description · og:title · canonical · JSON-LD 있음',
    surfaces.slice(0, eligible.length), eligible.map(() => want(true)))
  expect('🔴 비자격 5편 — noindex,follow · description · og:title · canonical 있음 · JSON-LD 없음',
    surfaces.slice(eligible.length, eligible.length + thin.length), thin.map(() => want(false)))
  expect('대조: Micro Seed — noindex · description · og · canonical · JSON-LD 전부 없음(원문 유출 방지 결합 그대로)',
    surfaces.at(-1), { robots: 'noindex,follow', description: false, ogTitle: false, canonical: false, jsonLd: false })
  console.log('\n  | 구분 | 글 | robots | description | og:title | canonical | JSON-LD |\n  |---|---|---|---|---|---|---|')
  for (const line of table) console.log(`  ${line}`)

  console.log('\n⑧ 초기 채움 셈만(write: false) — 쓰기 0')
  const pDry = await mkPost(AUTO, `<p>${'자'.repeat(700)}</p>`)
  const dry = await fillSearchEligible(prisma, new Date(t1.getTime() + 6 * H), { write: false })
  expect('자격 1 이상을 세지만 filled 0 · 칸은 비어 있다', [dry.eligible >= 1, dry.filled, await filledAt(pDry)], [true, 0, null])

  await wipe()
  console.log(`\n${SUMMARY_LABEL} — pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
    await appPrisma.$disconnect()
  })
