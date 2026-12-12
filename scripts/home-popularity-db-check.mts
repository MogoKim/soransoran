#!/usr/bin/env tsx
/**
 * 화면 인기(댓글 단 사람 수)와 실회원 반응(성과 지표) — **실제 Postgres** 에서 무엇을 세는지 확인한다 (2026-12-12 D).
 *
 * 🔴 CI 에 넣지 않는다. Postgres 가 필요하다. 순수 규칙은 `npm run check:home-popularity` 가 본다.
 * 🔴 운영 DB 에 절대 붙이지 않는다. 아래 가드가 주소를 보고 아니면 즉시 멈춘다.
 *
 * 격리 Postgres 는 scripts/operator-compose-db-check.mts 머리 주석의 절차 그대로다
 * (DB 이름 soran_test · `npx prisma migrate deploy` 로 올린 뒤 실행).
 *
 * 홈이 부르는 것과 같은 함수를 부른다 — withCommenters · rankByPopularity · withRealMemberReactions(어드민 칸) ·
 * POST_LIST_ITEM_SELECT · DISCOVERY_ELIGIBLE_WHERE. getHomePopularViews 자체는 auth() 를 불러
 * 세션 없이 돌릴 수 없어, 그 안의 두 단계(loadHomePopularInputs → composeHomePopularViews)를
 * 차단 목록과 now 를 넘겨 그대로 부른다(④). 손님 관점(어드민)은 차단 목록 [] 로 같은 두 단계다.
 */
import { PrismaClient, type BoardType, type Prisma } from '@prisma/client'

import { withCommenters, withRealMemberReactions } from '../src/lib/popularity-db'
import { rankByPopularity } from '../src/lib/popularity'
import { DISCOVERY_ELIGIBLE_WHERE } from '../src/lib/post-visibility'
import { POST_LIST_ITEM_SELECT } from '../src/lib/queries/post-list-item-select'
import { composeHomePopularViews, loadHomePopularInputs } from '../src/lib/home-popular-views'
import { GREETING_CATEGORY } from '../src/lib/greeting-policy'
import { HOME_POPULAR_COUNT } from '../src/lib/home-exposure'
import { COMMUNITY_BOARD_TYPES } from '../src/lib/board-registry'

const URL = process.env.DATABASE_URL ?? ''
if (!/127\.0\.0\.1:\d+\/soran_test/.test(URL)) {
  console.error('🔴 격리 DB 가 아니다. 멈춘다. DATABASE_URL=' + URL)
  process.exit(2)
}

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}

const prisma = new PrismaClient()
const H = 3600_000
const NOW = new Date('2026-10-13T03:00:00Z')

async function reset(): Promise<void> {
  await prisma.like.deleteMany({})
  await prisma.comment.deleteMany({})
  await prisma.homeExposureOverride.deleteMany({})
  await prisma.post.deleteMany({})
  await prisma.persona.deleteMany({})
  await prisma.operatorWriter.deleteMany({})
  await prisma.account.deleteMany({})
  await prisma.user.deleteMany({})
}

let seq = 0
async function member(name: string, { kakao = true, isBlocked = false } = {}) {
  const u = await prisma.user.create({ data: { nickname: name, isBlocked }, select: { id: true } })
  seq += 1
  if (kakao) {
    await prisma.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `k${seq}` } })
  }
  return u.id
}
async function post(authorId: string, ageH: number, boardType: BoardType = 'FREE') {
  const p = await prisma.post.create({
    data: { boardType, title: `t${seq++}`, content: 'c', authorId, createdAt: new Date(NOW.getTime() - ageH * H) },
    select: { id: true },
  })
  return p.id
}
const comment = (postId: string, data: Partial<Prisma.CommentUncheckedCreateInput> = {}) =>
  prisma.comment.create({ data: { postId, content: 'x', ...data }, select: { id: true } })

/** queries/posts.ts pickPopularByScore 의 후보 조회와 같은 모양 */
const candidatesFor = (boardType: BoardType) =>
  prisma.post.findMany({
    where: { boardType, ...DISCOVERY_ELIGIBLE_WHERE },
    select: POST_LIST_ITEM_SELECT,
    orderBy: { createdAt: 'desc' },
    take: 60,
  })

async function main(): Promise<void> {
  await reset()
  const author = await member('글쓴이')
  const m1 = await member('회원1')
  const noKakao = await member('카카오없음', { kakao: false })
  const blocked = await member('운영차단', { isBlocked: true })
  const personaUser = await prisma.user.create({ data: { nickname: '페르소나' }, select: { id: true } })
  // 🔴 Persona 계정에 카카오 계정이 붙어 있어도 실회원이 아니다 — relation 이 막아야 한다
  await prisma.account.create({ data: { userId: personaUser.id, type: 'oauth', provider: 'kakao', providerAccountId: 'kp' } })
  const persona = await prisma.persona.create({ data: { code: 'P99', userId: personaUser.id }, select: { id: true } })
  const opUser = await prisma.user.create({ data: { nickname: '운영' }, select: { id: true } })
  const op = await prisma.operatorWriter.create({ data: { code: 'OP9', userId: opUser.id }, select: { id: true } })

  const m2 = await member('회원2')
  const shownOf = async (id: string) =>
    (await prisma.post.findUniqueOrThrow({ where: { id }, select: POST_LIST_ITEM_SELECT }))._count.comments
  const peopleOf = async (id: string) => {
    const [r] = await withCommenters(prisma, [{ id }])
    return r.commenters
  }
  const realOf = async (id: string) => {
    const [r] = await withRealMemberReactions(prisma, [{ id }])
    return r.realMemberReactions
  }
  const persona10 = (postId: string) =>
    Array.from({ length: 10 }, () => comment(postId, { authorId: personaUser.id, source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: persona.id }))

  console.log('\n① 필수 반례 — 사람을 센다(화면 인기 · 실회원 반응 둘 다) · 화면 숫자는 그대로')
  const cases: { label: string; people: number; real: number; shown: number; make: (postId: string) => Promise<unknown>[] }[] = [
    { label: '같은 회원 댓글 10건', people: 1, real: 1, shown: 10, make: (id) => Array.from({ length: 10 }, () => comment(id, { authorId: m1 })) },
    { label: '글쓴이 답글 10건', people: 0, real: 0, shown: 10, make: (id) => Array.from({ length: 10 }, () => comment(id, { authorId: author })) },
    { label: '서로 다른 실회원 2명', people: 2, real: 2, shown: 2, make: (id) => [comment(id, { authorId: m1 }), comment(id, { authorId: m2 })] },
    { label: '서로 다른 비회원 닉네임 100건', people: 100, real: 3, shown: 100, make: (id) => Array.from({ length: 100 }, (_, i) => comment(id, { commentOrigin: 'GUEST', guestNickname: `손님${i}` })) },
    { label: '같은 비회원 닉네임 5건', people: 1, real: 3, shown: 5, make: (id) => Array.from({ length: 5 }, () => comment(id, { commentOrigin: 'GUEST', guestNickname: '같은손님' })) },
    { label: '한 Persona 댓글 10건', people: 1, real: 0, shown: 10, make: persona10 },
  ]
  for (const c of cases) {
    const id = await post(author, 1)
    await Promise.all(c.make(id))
    expect(`${c.label} — 사람 ${c.people} · 실회원 반응 ${c.real}`, [await peopleOf(id), await realOf(id)], [c.people, c.real])
    expect(`  └ 화면 댓글 수는 실제 개수 ${c.shown} 그대로`, await shownOf(id), c.shown)
  }

  console.log('\n② 제외 축 — 한 글에 섞어 둔다')
  const P = await post(author, 1)
  await comment(P, { authorId: m1 }) //                                     ✔ 실회원 m1
  await comment(P, { authorId: m1 }) //                                     ✔ m1 두 번째 — 같은 사람
  await comment(P, { authorId: author }) //                                 ✘ 글쓴이 답글
  await comment(P, { commentOrigin: 'GUEST', guestNickname: '손님' }) //    ✔ 비회원 1
  await Promise.all(persona10(P).slice(0, 2))
  await comment(P, { authorId: personaUser.id }) //                         ✘ MEMBER 표기지만 작성자가 Persona
  await comment(P, { authorId: m2, personaId: persona.id }) //              ✘ MEMBER 표기 · personaId 가 붙은 모순 행
  await comment(P, { authorId: m2, source: 'SYSTEM', commentOrigin: 'PERSONA' }) // ✘ PERSONA 표기 · personaId 없는 모순 행
  await comment(P, { authorId: opUser.id, commentOrigin: 'OPERATOR', operatorWriterId: op.id })
  await comment(P, { authorId: m2, operatorWriterId: op.id }) //            ✘ MEMBER 표기 · 운영 작성 축
  await comment(P, { commentOrigin: 'GUEST', guestNickname: '운영', operatorWriterId: op.id }) // ✘ GUEST 표기 · 운영 작성 축
  await comment(P, { commentOrigin: 'MICRO_SEED_VERBATIM' })
  await comment(P, { authorId: m2, isDeleted: true }) //                    ✘ 삭제
  await comment(P, { commentOrigin: 'GUEST', guestNickname: '지움', isDeleted: true })
  await comment(P, { authorId: noKakao }) //                                ✘ 카카오 계정 없음
  await comment(P, { authorId: blocked }) //                                ✘ 운영 차단 회원
  expect('실회원 반응 = 실회원 m1 1명 + 비회원 1 = 2 (m2 는 모순·삭제 행뿐 · 카카오 없음 · 운영 차단 제외)', await realOf(P), 2)
  // 화면 인기 = 사람 열쇠(personaId ?? operatorWriterId ?? authorId ?? 닉네임) — 글쓴이 · 삭제 · 열쇠 없는 줄만 뺀다
  //   m1 · 손님 · persona:P99(m2+personaId 포함) · user:페르소나계정(personaId 없는 MEMBER 행) · user:m2(PERSONA 표기 모순 행) ·
  //   operator:OP9(운영 3행 — 회원·비회원 표기 포함) · 카카오 없음 · 운영 차단 = 8
  expect('화면 인기 = 8명 (운영 차단 · 카카오 없음 회원도 화면에 보이면 센다 · MICRO_SEED 열쇠 없음 0)', await peopleOf(P), 8)
  expect('화면 댓글 수 = 17행 중 삭제 2건만 뺀 15 (Persona 포함, 그대로)', await shownOf(P), 15)
  expect('댓글 없는 글은 0 · 0', [await peopleOf(await post(author, 1)), await realOf(await post(author, 1))], [0, 0])
  expect('빈 입력은 쿼리 없이 빈 배열', [await withCommenters(prisma, []), await withRealMemberReactions(prisma, [])], [[], []])
  // Persona 글 — 그 Persona 의 답글은 글쓴이다
  const PP = await post(personaUser.id, 1)
  await prisma.post.update({ where: { id: PP }, data: { personaId: persona.id } })
  await Promise.all(persona10(PP).slice(0, 3))
  await comment(PP, { authorId: m1 })
  expect('Persona 글 — 같은 Persona 답글 3건 제외 · 회원 1 = 1', await peopleOf(PP), 1)
  // replay 전용 asOf — 그 시각 뒤에 달린 댓글은 세지 않는다
  const T = await post(author, 1)
  await comment(T, { authorId: m1, createdAt: new Date(NOW.getTime() - 0.5 * H) })
  await comment(T, { authorId: m2, createdAt: new Date(NOW.getTime() + 1 * H) })
  const [asOfNow] = await withCommenters(prisma, [{ id: T }], { asOf: NOW })
  expect('asOf = 그 시각까지 단 사람만(m1 1명 · 뒤에 단 m2 제외)', asOfNow.commenters, 1)
  expect('asOf 없음 = 전부(m1 · m2 2명)', await peopleOf(T), 2)
  expect('입력 객체의 다른 필드를 보존한다', [(await withCommenters(prisma, [{ id: P, tag: 'keep' }]))[0].tag, (await withRealMemberReactions(prisma, [{ id: P, tag: 'keep' }]))[0].tag], ['keep', 'keep'])

  console.log('\n③ 홈 순서 — 말을 건 사람 수 · 한 사람이 여러 번 달아도 1명')
  await reset()
  const a2 = await member('글쓴이2')
  const r1 = await member('회원A')
  const pu = await prisma.user.create({ data: { nickname: '페르소나2' }, select: { id: true } })
  const pz = await prisma.persona.create({ data: { code: 'P98', userId: pu.id }, select: { id: true } })
  const personaOnly = await post(a2, 1) //                  Persona 10
  const realOnly = await post(a2, 1.5) //                   실회원 1
  const quiet = await post(a2, 0.5) //                      댓글 0
  const meno = await post(a2, 1, 'MENOPAUSE') //            Persona 5 + 비회원 1
  for (let i = 0; i < 10; i += 1) await comment(personaOnly, { authorId: pu.id, source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: pz.id })
  await comment(realOnly, { authorId: r1 })
  for (let i = 0; i < 5; i += 1) await comment(meno, { authorId: pu.id, source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: pz.id })
  await comment(meno, { commentOrigin: 'GUEST', guestNickname: '손님' })

  const [menoRows, freeRows] = await Promise.all([candidatesFor('MENOPAUSE'), candidatesFor('FREE')])
  const picked = rankByPopularity([...(await withCommenters(prisma, menoRows)), ...(await withCommenters(prisma, freeRows))], NOW)
  // meno 사람 2 → 3/5^0.8=0.828 · personaOnly 사람 1 → 2/5^0.8=0.552 · realOnly 사람 1 → 2/5.5^0.8=0.509 · quiet 1/4.5^0.8=0.300
  expect('순서 = 사람 수 · 나이 순(한 Persona 10건 = 1명)', picked.map((p) => p.id), [meno, personaOnly, realOnly, quiet])
  expect('화면 댓글 수는 그대로 실린다', picked.map((p) => p._count.comments), [6, 10, 1, 0])

  console.log('\n④ 홈 편성 — 실제 Postgres 에서 최종 30 · 게시판마다 최소 없음 · 조회 수 그대로')
  await reset()
  const writer = await member('글쓴이3')
  const blockedWriter = await member('차단된글쓴이') // 보는 사람이 차단한 작성자 — blockedIds 로 넘긴다
  const fans = await Promise.all(['팬1', '팬2', '팬3', '팬4'].map((n) => member(n)))
  const pu4 = await prisma.user.create({ data: { nickname: '페르소나4' }, select: { id: true } })
  const pz4 = await prisma.persona.create({ data: { code: 'P97', userId: pu4.id }, select: { id: true } })
  const make = (ageH: number, boardType: BoardType, data: Partial<Prisma.PostUncheckedCreateInput> = {}) =>
    prisma.post
      .create({ data: { boardType, title: `t${seq++}`, content: 'c', authorId: writer, createdAt: new Date(NOW.getTime() - ageH * H), ...data }, select: { id: true } })
      .then((p) => p.id)
  const realComments = async (postId: string, n: number) => {
    for (let i = 0; i < n; i += 1) await comment(postId, { authorId: fans[i % fans.length] })
  }
  // 갱년기톡 14 · 자유게시판 62(최신 60 만 후보) — 실반응을 섞어 점수가 나이순과 다르게 한다
  const menoIds: string[] = []
  for (let i = 0; i < 14; i += 1) menoIds.push(await make(1 + i * 3, 'MENOPAUSE'))
  const freeIds: string[] = []
  for (let i = 0; i < 61; i += 1) freeIds.push(await make(0.5 + i * 2, 'FREE'))
  const oldestFree = await make(900, 'FREE') //  후보 60 밖 — PIN 으로만 뜬다
  for (const [id, n] of [[menoIds[5], 4], [menoIds[9], 3], [freeIds[7], 4], [freeIds[20], 2], [freeIds[33], 3]] as const) await realComments(id, n)
  // 한 Persona 댓글 30 — 한 사람이라 1명으로만 센다
  for (let i = 0; i < 30; i += 1) await comment(freeIds[50], { authorId: pu4.id, source: 'SYSTEM', commentOrigin: 'PERSONA', personaId: pz4.id })
  // 비적격 — 실반응이 가장 많아 새면 1위로 뜬다
  const micro = await make(0.2, 'MENOPAUSE', { isMicroSeed: true })
  const hiddenPost = await make(0.2, 'FREE', { status: 'HIDDEN' })
  const promoBlocked = await make(0.2, 'FREE', { indexPromotionBlocked: true })
  const byBlocked = await make(0.2, 'MENOPAUSE', { authorId: blockedWriter })
  for (const id of [micro, hiddenPost, promoBlocked, byBlocked]) await realComments(id, 4)

  // 🔴 가입인사 — 손으로 고친 행처럼 indexPromotionBlocked=false 로 넣는다. 글 종류(category)로 빠져야 한다(T-D3)
  const greeting = await make(0.1, 'FREE', { category: GREETING_CATEGORY, indexPromotionBlocked: false })
  await realComments(greeting, 4)
  const ov = (postId: string, action: 'PIN' | 'HIDE', position: number | null = null, expiresAt: Date | null = null, createdAt?: Date) =>
    prisma.homeExposureOverride.create({ data: { surface: 'HOME_POPULAR', postId, action, position, expiresAt, ...(createdAt ? { createdAt } : {}) } })
  await ov(oldestFree, 'PIN', 0) //                         후보 밖 자유게시판 고정
  await ov(menoIds[10], 'PIN', 1) //                           갱년기톡 고정
  await ov(freeIds[30], 'PIN', 2) //                           자유게시판 고정
  await ov(menoIds[0], 'HIDE') //                              갱년기톡 숨김
  await ov(freeIds[0], 'HIDE') //                              자유게시판 숨김
  await ov(freeIds[2], 'PIN', 3)
  await ov(freeIds[2], 'HIDE') //                              PIN + HIDE → 빠진다
  await ov(freeIds[40], 'PIN', 0, new Date(NOW.getTime() - H)) // 만료된 PIN → 효과 0
  await ov(freeIds[1], 'HIDE', null, new Date(NOW.getTime() - H)) // 만료된 HIDE → 다시 보인다
  for (const id of [micro, hiddenPost, promoBlocked, byBlocked, greeting]) await ov(id, 'PIN', 0) // 비적격 PIN
  const blockedIds = [blockedWriter]

  const counted = () => {
    const log: string[] = []
    const db = prisma.$extends({
      query: { $allOperations({ model, operation, args, query }) { log.push(`${model}.${operation}`); return query(args) } },
    }) as unknown as Prisma.TransactionClient
    return { db, log }
  }
  const histogram = (log: string[]) => Object.fromEntries([...new Set(log)].sort().map((k) => [k, log.filter((x) => x === k).length]))

  const next = counted()
  const views = composeHomePopularViews(await loadHomePopularInputs(next.db, blockedIds, NOW), NOW)

  const idsOf = (l: { id: string }[]) => l.map((p) => p.id)
  expect(`섞은 한 줄 ${HOME_POPULAR_COUNT}`, views.mobile.length, HOME_POPULAR_COUNT)
  // 후보 조회 = 커뮤니티 게시판마다 1(빈 게시판 포함) · 글쓴이는 글이 있는 게시판만(갱년기톡 · 자유게시판 2) · PIN 1 · PIN 글쓴이 1
  expect(`  └ 후보 조회 모양 = post.findMany ${COMMUNITY_BOARD_TYPES.length + 4}(후보 ${COMMUNITY_BOARD_TYPES.length} · 글쓴이 2 · PIN 1 · PIN 글쓴이 1) · comment.groupBy 3 · override 1 (T-D6)`, histogram(next.log),
    { 'Comment.groupBy': 3, 'HomeExposureOverride.findMany': 1, 'Post.findMany': COMMUNITY_BOARD_TYPES.length + 4 })

  const boardOf = new Map((await prisma.post.findMany({ select: { id: true, boardType: true } })).map((p) => [p.id, p.boardType]))
  expect('PIN — 전 게시판 position 순으로 맨 위(0 · 1 · 2)', idsOf(views.mobile).slice(0, 3), [oldestFree, menoIds[10], freeIds[30]])
  const shown = idsOf(views.mobile)
  expect('HIDE(menoIds[0] · freeIds[0]) · PIN+HIDE(freeIds[2]) — 어디에도 없다', shown.filter((id) => [menoIds[0], freeIds[0], freeIds[2]].includes(id)), [])
  expect('만료된 HIDE(freeIds[1]) 는 풀린다 · 만료된 PIN(freeIds[40]) 은 맨 위에 서지 않는다', [shown.includes(freeIds[1]), shown.indexOf(freeIds[40]) === 0], [true, false])
  expect('비적격 PIN(Micro Seed · 비공개 · indexPromotionBlocked · 차단 작성자) 통과 0', shown.filter((id) => [micro, hiddenPost, promoBlocked, byBlocked].includes(id)), [])
  expect('한 Persona 30건 글(freeIds[50] · 100시간)은 1명으로만 세어 상위 10 밖', shown.slice(0, 10).includes(freeIds[50]), false)
  const countIn = (b: string) => views.mobile.filter((p) => boardOf.get(p.id) === b).length
  expect('게시판 몫을 꾸미지 않는다 — 두 게시판 합 = 30', countIn('MENOPAUSE') + countIn('FREE'), HOME_POPULAR_COUNT)
  // T-D3 — 가입인사는 indexPromotionBlocked=false 여도(PIN 이어도) 어디에도 없다
  expect('T-D3 가입인사(category) — 한 줄 · PIN 경로 0편', shown.includes(greeting), false)
  // T-D4 — 손님 관점(차단 목록 [])에는 보는 사람이 차단한 작성자 글이 있다 · 차단 목록 경로에는 없다
  const guest = composeHomePopularViews(await loadHomePopularInputs(prisma, [], NOW), NOW)
  expect('T-D4 손님 관점에는 차단된 작성자 글이 뜬다 · 차단 경로에는 없다', [idsOf(guest.mobile).includes(byBlocked), shown.includes(byBlocked)], [true, false])

  // 적격 글이 줄면 있는 만큼만 — 비적격 글로 채우지 않는다
  await prisma.post.updateMany({ where: { id: { in: menoIds.slice(2) } }, data: { status: 'HIDDEN' } })
  await prisma.homeExposureOverride.deleteMany({ where: { postId: { in: menoIds } } })
  const few = composeHomePopularViews(await loadHomePopularInputs(prisma, blockedIds, NOW), NOW)
  expect('갱년기톡 적격 2 → 많아야 2 · 숨긴 글 0',
    idsOf(few.mobile).filter((id) => boardOf.get(id) === 'MENOPAUSE').every((id) => menoIds.slice(0, 2).includes(id)), true)

  // T-D5 — 같은 position PIN 두 행: 먼저 고정한 글이 앞(행 순서 무관)
  await reset()
  const w5 = await member('글쓴이5')
  const later5 = await prisma.post.create({ data: { boardType: 'FREE', title: 'late', content: 'c', authorId: w5, createdAt: new Date(NOW.getTime() - 2 * H) }, select: { id: true } })
  const early5 = await prisma.post.create({ data: { boardType: 'FREE', title: 'early', content: 'c', authorId: w5, createdAt: new Date(NOW.getTime() - 3 * H) }, select: { id: true } })
  await ov(later5.id, 'PIN', 1, null, new Date(NOW.getTime() - 1 * H))
  await ov(early5.id, 'PIN', 1, null, new Date(NOW.getTime() - 5 * H))
  const v5 = composeHomePopularViews(await loadHomePopularInputs(prisma, [], NOW), NOW)
  expect('T-D5 같은 position — 먼저 고정한 글이 1위', idsOf(v5.mobile).slice(0, 2), [early5.id, later5.id])

  // T-D2 — 같은 createdAt 61편: 60 경계가 두 번 호출에서 같다(id 2차 키)
  await reset()
  const w2 = await member('글쓴이2')
  const same = new Date(NOW.getTime() - 4 * H)
  for (let i = 0; i < 61; i += 1) await prisma.post.create({ data: { boardType: 'FREE', title: `s${i}`, content: 'c', authorId: w2, createdAt: same } })
  const first = await loadHomePopularInputs(prisma, [], NOW)
  const second = await loadHomePopularInputs(prisma, [], NOW)
  const all61 = (await prisma.post.findMany({ select: { id: true } })).map((p) => p.id).sort().reverse()
  const freeOf = (x: typeof first) => idsOf([...(x.byBoard.get('FREE') ?? [])])
  expect('T-D2 후보 60 경계 — 두 번 호출 같음 · id 내림차순 앞 60', [freeOf(first), freeOf(second).join() === freeOf(first).join()], [all61.slice(0, 60), true])

  await reset()
  console.log(`\n결과: PASS ${pass} · FAIL ${fail}`)
}

main()
  .catch((e) => {
    console.error(e)
    fail += 1
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
