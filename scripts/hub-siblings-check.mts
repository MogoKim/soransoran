#!/usr/bin/env tsx
/**
 * 허브 형제(글 상세 「같은 고민 이야기」) — **실제 Postgres** 에서 고르는 글을 확인한다.
 *
 *   ① 차단한 작성자의 글은 형제에 안 뜬다(차단 없이 부르면 뜬다 — 반례가 살아 있다는 증거)
 *   ② 현재 글은 빠진다
 *   ③ 가입 인사는 빠진다
 *   ④ 태그 없는 글 · 허브 아닌 태그 · 형제 0편 → 형제 없음(호출부가 최신 이어읽기로 돌아간다)
 *   ⑤ 최근 30일 댓글 많은 1 + 최신 2(그 1 제외) 순서 · 30일 밖 글은 「댓글 많은」 자리에 못 온다
 *   ⑥ Micro Seed · 승격 차단 글은 형제로 안 나온다(목록에는 보여도 추천 표면이 아니다)
 *   ⑦ 커뮤니티 화면 나이 0 — 허브 28 의 제목 · 설명에 나이가 없고, 대표 매거진 링크 글자(magazineLinkLabel)에도 없다(DB 없이 상수만 본다)
 *
 * 🔴 격리 DB 에서만 돈다(work/pg/run-chain.sh 의 ONLY=…). 운영 DB 에 절대 붙이지 않는다 —
 *    주소 가드 + SORAN_ISOLATED_DB=yes-throwaway 둘 다 있어야 한 줄이라도 쓴다.
 * 🔴 HUB_SIBLINGS_MODULE 을 주면 그 사본의 getHubSiblings 를 쓴다 — 변이 시험(hub-siblings-mutation.mts) 전용.
 *    HUBS_MODULE 도 같다(hubs.ts 사본 · ⑦ 나이 가드 변이).
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run check:hub-siblings
 */
import { PrismaClient } from '@prisma/client'

const URL = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}

type TagsModule = typeof import('../src/lib/queries/tags')
const T = (await import(process.env.HUB_SIBLINGS_MODULE || '../src/lib/queries/tags')) as TagsModule
type HubsModule = typeof import('../src/content/hubs')
const { hubOfTags, HUBS, magazineLinkLabel, MAGAZINE_LINK_NEUTRAL_LABEL } = (await import(process.env.HUBS_MODULE || '../src/content/hubs')) as HubsModule
const { getMagazineArticleBySlug } = await import('../src/lib/magazine')

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const D = 24 * 3_600_000
const now = new Date()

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

async function main(): Promise<void> {
  await wipe()
  const author = await prisma.user.create({ data: { nickname: '쓴이' }, select: { id: true } })
  const blocked = await prisma.user.create({ data: { nickname: '차단됨' }, select: { id: true } })
  const hubTag = await prisma.tag.create({ data: { slug: 'parenting', label: '육아' }, select: { id: true } })
  const otherTag = await prisma.tag.create({ data: { slug: 'drama', label: '드라마' }, select: { id: true } })

  const ago = (days: number) => new Date(now.getTime() - days * D)
  const mk = async (data: Record<string, unknown>, tagId: string | null = hubTag.id, comments = 0): Promise<string> => {
    const p = await prisma.post.create({
      data: { title: '글', content: '본문', authorId: author.id, boardType: 'THIRTIES', ...data },
      select: { id: true },
    })
    if (tagId) await prisma.postTag.create({ data: { postId: p.id, tagId, source: 'AUTO' } })
    for (let i = 0; i < comments; i += 1) await prisma.comment.create({ data: { postId: p.id, authorId: author.id, content: '댓글' } })
    return p.id
  }
  const siblings = async (currentPostId: string, tagSlugs: string[], blockedIds: string[] = [blocked.id]) =>
    (await T.getHubSiblings(prisma, { currentPostId, tagSlugs, blockedIds, now })).map((p) => p.id)

  // 형제 후보(허브 태그) — 댓글 많은 1 은 30일 안의 topPost · 최신 2 는 newest · second
  const current = await mk({ createdAt: ago(0.1) }, hubTag.id, 20) // 가장 새롭고 댓글도 가장 많다 — 그래도 빠져야 한다
  const topPost = await mk({ createdAt: ago(20) }, hubTag.id, 5)
  const newest = await mk({ createdAt: ago(1) })
  const second = await mk({ createdAt: ago(2) }, hubTag.id, 1)
  const third = await mk({ createdAt: ago(3) })
  const oldHot = await mk({ createdAt: ago(40) }, hubTag.id, 9) // 30일 밖 — 댓글이 더 많아도 「댓글 많은」 자리에 못 온다
  // 빠져야 하는 글 — 모두 가장 새롭고 댓글이 많아 걸러지지 않으면 반드시 형제 자리에 오른다
  const byBlocked = await mk({ createdAt: ago(0.2), authorId: blocked.id }, hubTag.id, 12)
  const greeting = await mk({ createdAt: ago(0.3), category: '가입인사' }, hubTag.id, 12)
  const microSeed = await mk({ createdAt: ago(0.4), isMicroSeed: true }, hubTag.id, 12)
  const promoBlocked = await mk({ createdAt: ago(0.5), indexPromotionBlocked: true }, hubTag.id, 12)
  const hidden = await mk({ createdAt: ago(0.6), status: 'HIDDEN' }, hubTag.id, 12)
  const otherTagPost = await mk({ createdAt: ago(0.7) }, otherTag.id, 12)
  const tagless = await mk({ createdAt: ago(0.8) }, null, 12)

  const got = await siblings(current, ['parenting'])
  const name = new Map([
    [current, 'current'], [topPost, 'topPost'], [newest, 'newest'], [second, 'second'], [third, 'third'], [oldHot, 'oldHot'],
    [byBlocked, 'byBlocked'], [greeting, 'greeting'], [microSeed, 'microSeed'], [promoBlocked, 'promoBlocked'],
    [hidden, 'hidden'], [otherTagPost, 'otherTagPost'], [tagless, 'tagless'],
  ])
  const named = (ids: string[]) => ids.map((id) => name.get(id) ?? id)

  console.log('\n① 차단한 작성자')
  expect('차단 목록을 넘기면 차단한 작성자의 글이 없다', got.includes(byBlocked), false)
  expect('  반례 살아 있음 — 차단 목록이 비면 그 글이 형제 자리에 오른다', (await siblings(current, ['parenting'], [])).includes(byBlocked), true)

  console.log('\n② 현재 글')
  expect('현재 글(가장 새롭고 댓글 최다)은 빠진다', got.includes(current), false)

  console.log('\n③ 가입 인사')
  expect('가입 인사는 빠진다', got.includes(greeting), false)

  console.log('\n④ 태그 없는 글 · 허브 아닌 태그 → 폴백')
  expect('태그 없는 글은 허브가 없다(hubOfTags([]) = null)', hubOfTags([]), null)
  expect('허브 아닌 태그만이면 허브가 없다', hubOfTags(['drama']), null)
  expect('붙인 순서대로 첫 허브를 고른다', hubOfTags(['drama', 'parenting', 'menopause'])?.tagSlug ?? null, 'parenting')
  expect('태그 slug 가 비면 형제 0', await siblings(tagless, []), [])
  expect('형제가 없는 허브면 0 — 호출부가 최신 이어읽기로 돌아간다', await siblings(otherTagPost, ['menopause']), [])
  expect('태그 없는 글 · 다른 태그 글 · 숨김 글은 형제가 아니다', [tagless, otherTagPost, hidden].some((id) => got.includes(id)), false)

  console.log('\n⑤ 댓글 많은 1(최근 30일) + 최신 2')
  expect('순서 = topPost · newest · second', named(got), ['topPost', 'newest', 'second'])
  expect('30일 밖 글은 댓글이 더 많아도 첫 자리에 못 온다', got[0] === oldHot, false)
  expect('take=1 이면 댓글 많은 1 만', named((await T.getHubSiblings(prisma, { currentPostId: current, tagSlugs: ['parenting'], blockedIds: [blocked.id], take: 1, now })).map((p) => p.id)), ['topPost'])
  expect('select 는 목록 한 줄 모양(댓글 수 포함)', Object.keys((await T.getHubSiblings(prisma, { currentPostId: current, tagSlugs: ['parenting'], blockedIds: [], now }))[0] ?? {}).sort(), ['_count', 'boardType', 'createdAt', 'id', 'title', 'viewCount'])

  console.log('\n⑥ Micro Seed · 승격 차단')
  expect('Micro Seed 글은 형제로 안 나온다', got.includes(microSeed), false)
  expect('승격 차단 글은 형제로 안 나온다', got.includes(promoBlocked), false)
  // 형제 후보가 그 둘뿐이어도 빈자리를 그 글로 채우지 않는다
  await prisma.post.updateMany({ where: { id: { in: [topPost, newest, second, third, oldHot] } }, data: { status: 'HIDDEN' } })
  expect('  후보가 Micro Seed · 승격 차단뿐이면 형제 0', await siblings(current, ['parenting']), [])

  console.log('\n⑦ 커뮤니티 화면 나이 0')
  const AGE = /\d{2}\s*대|\d{2}\s*세|나이/
  expect('허브 28 제목 · 설명에 나이 표현 0', HUBS.filter((h) => AGE.test(h.title) || AGE.test(h.description)).map((h) => h.tagSlug), [])
  const linked = HUBS.filter((h) => h.magazineSlug !== null)
  expect('대표 매거진 slug 는 전부 공개 글이다', linked.filter((h) => !getMagazineArticleBySlug(h.magazineSlug ?? '')).map((h) => h.tagSlug), [])
  expect('대표 매거진 링크 글자에 나이 0(제목에 나이가 있으면 중립 글자)', linked.filter((h) => AGE.test(magazineLinkLabel(getMagazineArticleBySlug(h.magazineSlug ?? '')?.title ?? ''))).map((h) => h.tagSlug), [])
  expect('  반례 살아 있음 — 나이가 든 제목은 중립 글자로 바뀐다', magazineLinkLabel('50대에 친구가 줄어드는 이유'), MAGAZINE_LINK_NEUTRAL_LABEL)
  expect('  나이 없는 제목은 그대로', magazineLinkLabel('남편이 내 말을 못 알아들을 때'), '남편이 내 말을 못 알아들을 때')

  await wipe()
  console.log(`\n허브 형제 격리 DB 검사 — pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
