#!/usr/bin/env tsx
/**
 * 회원 탈퇴 격리 DB 검사 — 🔴 운영 DB 에 붙지 않는다. 카카오 · 사진 저장소도 부르지 않는다(가짜를 끼운다).
 *
 *   npm run member:withdrawal-db-check      (SORAN_ISOLATED_DB=yes-throwaway · localhost · soran_test)
 *
 * 실제 함수를 부른다: withdrawMember · cleanUpAfterWithdrawal · deleteMemberPhotos · unlinkKakao ·
 * requireOnboarded · writeComment · syncBestEligibility. 「탈퇴 중」은 연결 둘 이상으로 실제로 겹쳐서 만든다.
 *
 * 🔴 RELATIONS · CONTENT_RELATIONS 표가 정본이다. schema 에서 회원 · 글 · 댓글을 가리키는 관계가 늘면 표에 줄을 더하기 전까지 실패한다.
 * `--mutation` — OS 임시 사본에서 막는 줄을 하나씩 깨뜨린다(이 폴더는 고치지 않는다). 변이마다 FAIL 이 나와야 통과다.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Prisma, PrismaClient } from '@prisma/client'
import { syncBestEligibility } from '../src/lib/best-ranking-db'
import { writeComment } from '../src/lib/comment-write'
import {
  RESTORABLE_COMMENT_WHERE,
  cleanUpAfterWithdrawal,
  editableCommentWhere,
  unlinkKakao,
  withdrawMember as withdrawWith,
} from '../src/lib/member-withdrawal'
import { MEMBER_NOT_FOUND, requireOnboarded } from '../src/lib/onboarding-guard'
import { deleteMemberPhotos } from '../src/lib/r2'

const URL_ = process.env.DATABASE_URL ?? ''
if (!/^postgresql:\/\/[^@/]*@(127\.0\.0\.1|localhost):\d+\/soran_test(\?|$)/.test(URL_) || (process.env.SORAN_ISOLATED_DB ?? '').trim() !== 'yes-throwaway') {
  console.error('🔴 격리 DB 가 아니다(주소 · SORAN_ISOLATED_DB=yes-throwaway). 멈춘다.')
  process.exit(2)
}
const SUMMARY_LABEL = '회원 탈퇴 격리 DB 검사'

// 진짜 관리자 판정을 쓴다. 경로를 변수로 두는 것은 로그인 모듈의 전역 타입이 scripts 타입 검사에 섞이지 않게 하려는 것이다
const ADMIN_MODULE: string = '../src/lib/admin'
const { checkAdminForUser } = (await import(ADMIN_MODULE)) as { checkAdminForUser: (id: string) => Promise<{ ok: boolean }> }
const withdrawMember = (db: PrismaClient, userId: string) => withdrawWith(db, userId, checkAdminForUser)

// ─────────── 자기 변이 ───────────

const LIB = 'src/lib/member-withdrawal.ts'
const R2 = 'src/lib/r2.ts'
type Mutation = { name: string; file: string; from: string; to: string }
const MUTATIONS: readonly Mutation[] = [
  { name: '잠금을 이메일 비우기로', file: LIB, from: 'data: { email: `withdrawn:${userId}` }', to: 'data: { email: null }' },
  { name: '공감 수 어긋남 확인 빼기', file: LIB, from: 'if (removedLikes.count !== likes.length || removedCommentLikes.count !== commentLikes.length) throw new LikesMoved()', to: '' },
  { name: '글 공감 수를 빼지 않기', file: LIB, from: 'where: { id: { in: likedPostIds }, likeCount: { gt: 0 } }', to: 'where: { id: { in: [] }, likeCount: { gt: 0 } }' },
  { name: '댓글 공감 수를 빼지 않기', file: LIB, from: 'where: { id: { in: commentLikes.map((l) => l.commentId) }, likeCount: { gt: 0 } }', to: 'where: { id: { in: [] }, likeCount: { gt: 0 } }' },
  { name: '댓글 내용을 비우지 않기', file: LIB, from: "data: { content: '', isDeleted: true, authorId: null }", to: 'data: { isDeleted: true, authorId: null }' },
  { name: '홈 고정 기록을 먼저 지우지 않기', file: LIB, from: 'await tx.homeExposureOverride.deleteMany({ where: { post: { authorId: userId } } })', to: '' },
  { name: '낸 신고를 지우지 않기', file: LIB, from: 'await tx.report.deleteMany({ where: { reporterId: userId } })', to: '' },
  { name: '베스트 자격을 다시 세지 않기', file: LIB, from: 'for (const postId of recountPostIds) await syncBestEligibility(tx, postId)', to: '' },
  { name: '관리자 거절 빼기', file: LIB, from: "if ((await checkAdmin(userId)).ok) return { ok: false, reason: 'refused' }", to: '' },
  { name: '운영용 계정 거절 빼기', file: LIB, from: "if (member.persona || member.operatorWriter || member.scheduledThreadsCreated.length > 0) throw new Stop('refused')", to: '' },
  { name: '부딪혀도 다시 하지 않기', file: LIB, from: 'if (!isRetryable(error)) {', to: 'if (error) {' },
  { name: '모든 실패를 다시 하기', file: LIB, from: 'if (!isRetryable(error)) {', to: 'if (!error) {' },
  { name: '사진 다시 하기 빼기', file: LIB, from: 'const PHOTO_ATTEMPTS = 3', to: 'const PHOTO_ATTEMPTS = 1' },
  { name: '탈퇴한 회원의 댓글 복구 허용', file: LIB, from: "NOT: { commentOrigin: 'MEMBER', authorId: null },", to: "NOT: { id: '__none__' }," },
  { name: '댓글 고치기를 번호만으로 저장', file: LIB, from: '({ id: commentId, authorId: userId, isDeleted: false })', to: '({ id: commentId })' },
  { name: '회원 번호 모양 확인 빼기', file: R2, from: "if (typeof memberId !== 'string' || !MEMBER_ID.test(memberId)) throw new Error('회원 번호 모양이 아니다')", to: '' },
  { name: '접두사 끝 빗금 빼기', file: R2, from: 'const prefix = `posts/${memberId}/`', to: 'const prefix = `posts/${memberId}`' },
  { name: '일부 실패(Errors) 무시', file: R2, from: 'if (result.Errors && result.Errors.length > 0)', to: 'if (false as boolean)' },
  { name: '다음 쪽을 읽지 않기', file: R2, from: 'token = page.IsTruncated ? page.NextContinuationToken : undefined', to: 'token = undefined' },
]

function runMutations(): never {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const FAIL_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=\\d+ fail=([1-9]\\d*)`)
  const PASS_SUMMARY = new RegExp(`${SUMMARY_LABEL} — pass=[1-9]\\d* fail=0`)
  const dir = mkdtempSync(join(tmpdir(), 'member-withdrawal-mut-'))
  const run = () => {
    const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.ops.json', 'scripts/member-withdrawal-db-check.mts', '--no-volume'], { cwd: dir, encoding: 'utf-8', env: process.env, timeout: 300_000 })
    const stdout = r.stdout ?? ''
    return { code: r.status ?? 99, stdout, tail: `${stdout}${r.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? '' }
  }
  let failed = 0
  try {
    // 🔴 tsconfig 는 복사한다 — 심볼릭 링크면 `@/*` 가 원본 src 로 풀려 변이가 닿지 않을 수 있다
    for (const entry of readdirSync(root)) {
      if (['src', 'scripts', '.git', '.next', 'tsconfig.json', 'tsconfig.ops.json'].includes(entry) || entry.startsWith('.env')) continue
      symlinkSync(join(root, entry), join(dir, entry))
    }
    for (const f of ['tsconfig.json', 'tsconfig.ops.json']) copyFileSync(join(root, f), join(dir, f))
    for (const d of ['src', 'scripts']) cpSync(join(root, d), join(dir, d), { recursive: true })

    const base = run()
    console.log(`  ${base.code === 0 && PASS_SUMMARY.test(base.stdout) ? '✅' : '🔴'} 기준선 — exit ${base.code} (${base.tail})`)
    if (base.code !== 0 || !PASS_SUMMARY.test(base.stdout)) throw new Error('기준선이 FAIL이다')
    for (const m of MUTATIONS) {
      const path = join(dir, m.file)
      const original = readFileSync(path, 'utf-8')
      const spots = original.split(m.from).length - 1
      if (spots !== 1) { failed += 1; console.log(`  🔴 변이 자리 ${spots}곳(정확히 1곳이어야 함) — ${m.name}`); continue }
      writeFileSync(path, original.replace(m.from, () => m.to))
      try {
        const r = run()
        if (r.code === 0) { failed += 1; console.log(`  🔴 살아남음 — ${m.name}`) }
        else if (!FAIL_SUMMARY.test(r.stdout)) { failed += 1; console.log(`  🔴 로드 실패(검출 아님) — ${m.name} · ${r.tail}`) }
        else console.log(`  ✅ 검출 — ${m.name}\n       ${r.stdout.split('\n').filter((l) => l.startsWith('  🔴 ')).map((l) => l.trim()).slice(0, 2).join('\n       ')}`)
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

// ─────────── 표 — User 를 가리키는 관계 전부 ───────────

/** 탈퇴 때 그 행에 일어나는 일. 지움 = 행이 사라진다 · 비움 = 행은 남고 사람만 빠진다 · 거절 = 이 행이 있으면 탈퇴를 받지 않는다 · 관리자 = 관리자 번호만 들어가는 칸 */
type Effect = '지움' | '비움' | '거절' | '관리자'
const RELATIONS: Record<string, { onDelete: 'Cascade' | 'SetNull' | 'Restrict'; effect: Effect }> = {
  'Account.userId': { onDelete: 'Cascade', effect: '지움' },
  'Session.userId': { onDelete: 'Cascade', effect: '지움' },
  'Agreement.userId': { onDelete: 'Cascade', effect: '지움' },
  'Post.authorId': { onDelete: 'Restrict', effect: '지움' },
  'Comment.authorId': { onDelete: 'SetNull', effect: '비움' },
  'Like.userId': { onDelete: 'Cascade', effect: '지움' },
  'CommentLike.userId': { onDelete: 'Cascade', effect: '지움' },
  'Scrap.userId': { onDelete: 'Cascade', effect: '지움' },
  'Report.reporterId': { onDelete: 'Restrict', effect: '지움' },
  'UserBlock.blockerId': { onDelete: 'Cascade', effect: '지움' },
  'UserBlock.blockedUserId': { onDelete: 'Cascade', effect: '지움' },
  'PushSubscription.userId': { onDelete: 'Cascade', effect: '지움' },
  'PersonaUserRelationship.userId': { onDelete: 'Cascade', effect: '지움' },
  'Persona.userId': { onDelete: 'Restrict', effect: '거절' },
  'OperatorWriter.userId': { onDelete: 'Restrict', effect: '거절' },
  'ScheduledThread.createdById': { onDelete: 'Restrict', effect: '거절' },
  'HomeExposureOverride.createdByUserId': { onDelete: 'SetNull', effect: '관리자' },
  'HeroBanner.createdByUserId': { onDelete: 'SetNull', effect: '관리자' },
  'HeroBanner.updatedByUserId': { onDelete: 'SetNull', effect: '관리자' },
  'OperatorWriteLog.actorUserId': { onDelete: 'SetNull', effect: '관리자' },
}

/**
 * 회원 글 · 댓글을 가리키는 관계 전부 — 글을 지울 때 DB 가 막는 것(Restrict)이 없어야 탈퇴가 끝난다.
 * 🔴 Restrict 를 더할 때는 둘 중 하나다: withdrawMember 가 먼저 지우거나, 회원 글에 붙지 않는 까닭을 여기 적는다.
 */
const CONTENT_RELATIONS: Record<'Post' | 'Comment', Record<string, 'Cascade' | 'SetNull' | 'Restrict'>> = {
  Post: {
    'PostExposureEvent.postId': 'Cascade',
    'PostTag.postId': 'Cascade',
    'Comment.postId': 'Cascade',
    'Like.postId': 'Cascade',
    'Scrap.postId': 'Cascade',
    'Report.postId': 'Cascade',
    'BestSelection.postId': 'Cascade',
    'ScheduledThread.postId': 'SetNull',
    // withdrawMember 가 글보다 먼저 지운다
    'HomeExposureOverride.postId': 'Restrict',
    // 회원 글에 붙지 않는다 — 이 칸을 쓰는 곳은 original-post-publish-tx.ts 하나이고, 그 글의 작성자는 탈퇴가 거절되는 계정(Persona.userId)이다
    'OriginalPostApprovalQueue.createdPostId': 'Restrict',
    // 위 칸이 가리키는 글만 고른다
    'AutoReadyAudit.postId': 'Restrict',
  },
  Comment: {
    'Comment.parentId': 'SetNull',
    'CommentLike.commentId': 'Cascade',
    'Report.commentId': 'Cascade',
  },
}

// ─────────── 도구 ───────────

let pass = 0
let fail = 0
const expect = (label: string, actual: unknown, want: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(want)
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}`)
  if (!ok) console.log(`       기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(actual)}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const a = new PrismaClient({ log: [] })
const b = new PrismaClient({ log: [] })

/** 로그를 모아 둔다 — 무엇을 남겼는지도 검사 대상이다 */
const logs: string[] = []
console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }

const TABLES = Prisma.dmmf.datamodel.models.map((m) => m.dbName ?? m.name)
type Row = Record<string, unknown>
type Snapshot = Map<string, Map<string, Row>>
async function snapshot(): Promise<Snapshot> {
  const out: Snapshot = new Map()
  for (const t of TABLES) {
    const rows = await a.$queryRawUnsafe<{ row: Row }[]>(`SELECT to_jsonb(t) AS row FROM "${t}" t`)
    out.set(t, new Map(rows.map(({ row }) => [String(row.id ?? [row.postId, row.tagId].filter(Boolean).join('+')), row])))
  }
  return out
}
/** 달라진 것만: 표 → 행 → 'deleted' | 'added' | 바뀐 칸 이름 */
function diff(before: Snapshot, after: Snapshot): Record<string, string> {
  const out: Record<string, string> = {}
  for (const t of TABLES) {
    const x = before.get(t)!; const y = after.get(t)!
    for (const [id, row] of x) {
      const now = y.get(id)
      if (!now) { out[`${t}/${id}`] = 'deleted'; continue }
      const cols = Object.keys(row).filter((c) => JSON.stringify(row[c]) !== JSON.stringify(now[c])).sort()
      if (cols.length > 0) out[`${t}/${id}`] = cols.join(',')
    }
    for (const id of y.keys()) if (!x.has(id)) out[`${t}/${id}`] = 'added'
  }
  return Object.fromEntries(Object.entries(out).sort(([p], [q]) => (p < q ? -1 : 1)))
}
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([p], [q]) => (p < q ? -1 : 1)))

let seq = 0
const person = (data: Prisma.UserCreateInput = {}) => {
  seq += 1
  return a.user.create({ data: { isOnboarded: true, nickname: `w회원${seq}`, email: `w${seq}@example.test`, ...data } })
}
const post = (authorId: string, title = '글') =>
  a.post.create({ data: { boardType: 'FORTIES', title, content: '<p>본문</p>', authorId } })
const comment = (postId: string, authorId: string, content: string, parentId?: string) =>
  a.comment.create({ data: { postId, authorId, content, parentId } })
async function like(postId: string, userId: string) {
  await a.post.update({ where: { id: postId }, data: { likeCount: { increment: 1 } } })
  return a.like.create({ data: { postId, userId } })
}
async function likeComment(commentId: string, userId: string) {
  await a.comment.update({ where: { id: commentId }, data: { likeCount: { increment: 1 } } })
  return a.commentLike.create({ data: { commentId, userId } })
}

/** $transaction 을 지켜보거나 안에서 실패시키는 연결. 나머지는 그대로 통과한다 */
function watched(onWrite?: (n: number) => void, onEnd?: (attempt: number) => void) {
  const seen = { attempts: 0, writes: 0 }
  const db = new Proxy(a, {
    get(target, key) {
      if (key !== '$transaction') return Reflect.get(target, key)
      return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        seen.attempts += 1
        return target.$transaction(async (tx) => {
          const spy = new Proxy(tx, {
            get(t, model) {
              const delegate = Reflect.get(t, model) as Record<string, (arg: unknown) => unknown>
              if (typeof model !== 'string' || typeof delegate !== 'object' || delegate === null) return delegate
              return new Proxy(delegate, {
                get(d, op) {
                  const call = Reflect.get(d, op) as (arg: unknown) => unknown
                  if (typeof op !== 'string' || !/^(update|delete|create|upsert)/.test(op)) return call
                  return (arg: unknown) => { seen.writes += 1; onWrite?.(seen.writes); return call.call(d, arg) }
                },
              })
            },
          })
          const out = await fn(spy as Prisma.TransactionClient)
          onEnd?.(seen.attempts)
          return out
        }, options)
      }
    },
  })
  return { db: db as PrismaClient, seen }
}

/** 어떤 글 하나를 붙잡아 두는 세 번째 사람 — release() 할 때까지 그 행을 바꾸려는 쪽은 기다린다 */
async function holdPost(postId: string) {
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  let held = () => {}
  const ready = new Promise<void>((r) => { held = r })
  const done = b.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Post" WHERE id = ${postId} FOR UPDATE`
    held()
    await gate
  }, { timeout: 20_000 })
  await ready
  return { release: async () => { release(); await done } }
}
const outcome = <T,>(p: Promise<T>) => {
  const s = { state: 'pending' as 'pending' | 'done' | 'rejected', value: undefined as T | undefined, error: undefined as unknown }
  const settled = p.then((v) => { s.state = 'done'; s.value = v }, (e) => { s.state = 'rejected'; s.error = e })
  return { s, settled }
}

/** 모든 표를 비운다 */
const wipe = () => a.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`)

async function seedFull() {
  await wipe()
  const m = await person({ name: '떠날이름', phoneNumber: '010-0000-1234', providerId: 'kakao-42', gender: 'female', birthyear: '1980', image: 'https://img.example.test/me.jpg' })
  const other = await person()
  const third = await person()
  const aiUser = await person()
  const persona = await a.persona.create({ data: { code: 'W01', userId: aiUser.id } })

  await a.account.create({ data: { userId: m.id, type: 'oauth', provider: 'kakao', providerAccountId: '4242424242', access_token: 't' } })
  // 반응 무게는 카카오로 들어온 사람만 센다 — 남의 몫이 그대로인지 보려면 남도 실회원이어야 한다
  for (const [i, u] of [other, third].entries()) await a.account.create({ data: { userId: u.id, type: 'oauth', provider: 'kakao', providerAccountId: `900${i}` } })
  await a.session.create({ data: { userId: m.id, sessionToken: 'st-m', expires: new Date(Date.now() + 1e7) } })
  await a.agreement.create({ data: { userId: m.id, type: 'terms', version: 'v1' } })
  await a.agreement.create({ data: { userId: other.id, type: 'terms', version: 'v1' } })
  await a.pushSubscription.create({ data: { userId: m.id, endpoint: 'https://push.example.test/m', p256dh: 'k', auth: 'x' } })
  await a.userBlock.create({ data: { blockerId: m.id, blockedUserId: third.id } })
  await a.userBlock.create({ data: { blockerId: other.id, blockedUserId: m.id } })
  await a.userBlock.create({ data: { blockerId: other.id, blockedUserId: third.id } })
  await a.personaUserRelationship.create({ data: { personaId: persona.id, userId: m.id } })

  // 내 글 — 남의 댓글 · 공감 · 스크랩 · 신고 · 홈 고정 · 태그 · 베스트 · 노출이 모두 달렸다
  const mine = await post(m.id, '내 글')
  await post(m.id, '내 글 둘')
  const tag = await a.tag.create({ data: { slug: 'w-tag', label: '태그' } })
  await a.postTag.create({ data: { postId: mine.id, tagId: tag.id, source: 'OPERATOR' } })
  const onMine = await comment(mine.id, other.id, '남이 내 글에 쓴 댓글')
  await comment(mine.id, m.id, '내가 내 글에 쓴 댓글', onMine.id)
  await like(mine.id, other.id)
  await like(mine.id, third.id)
  await likeComment(onMine.id, m.id)
  await a.scrap.create({ data: { postId: mine.id, userId: other.id } })
  await a.report.create({ data: { reporterId: other.id, postId: mine.id, reason: '기타' } })
  await a.homeExposureOverride.create({ data: { surface: 'HOME_POPULAR', postId: mine.id, action: 'PIN' } })
  await a.postExposureEvent.create({ data: { postId: mine.id, kind: 'LIST_EXPOSURE', surface: 'HOME', viewerKeyHash: 'h', windowStart: new Date() } })
  await syncBestEligibility(a, mine.id)

  // 남의 글 — 내 댓글에 남의 답글 · 공감 · 신고가 달렸고, 나는 공감 · 스크랩 · 신고를 눌렀다
  const theirs = await post(other.id, '남의 글')
  const quiet = await post(other.id, '공감만 한 남의 글')
  const untouched = await post(other.id, '나와 상관없는 글')
  const theirComment = await comment(theirs.id, other.id, '남의 댓글')
  const myComment = await comment(theirs.id, m.id, '비밀스러운 내 댓글', theirComment.id)
  const reply = await comment(theirs.id, third.id, '내 댓글에 달린 답글', myComment.id)
  await likeComment(myComment.id, other.id)
  await likeComment(theirComment.id, m.id)
  await likeComment(theirComment.id, third.id)
  await like(theirs.id, m.id)
  await like(theirs.id, third.id)
  await like(quiet.id, m.id)
  await like(untouched.id, third.id)
  await a.scrap.create({ data: { postId: theirs.id, userId: m.id } })
  await a.scrap.create({ data: { postId: theirs.id, userId: third.id } })
  await a.report.create({ data: { reporterId: m.id, postId: theirs.id, reason: '기타', detail: '내가 쓴 신고' } })
  await a.report.create({ data: { reporterId: m.id, commentId: reply.id, reason: '기타' } })
  await a.report.create({ data: { reporterId: other.id, commentId: myComment.id, reason: '기타' } })
  for (const p of [theirs, quiet, untouched]) await syncBestEligibility(a, p.id)
  return { m, other, third, mine, theirs, quiet, untouched, theirComment, myComment, reply }
}

// ─────────── 검사 ───────────

try {
  console.log('\n■ 표 — schema 에서 회원 · 글 · 댓글을 가리키는 관계와 같다')
  const relationsTo = async (target: 'User' | 'Post' | 'Comment') => {
    const fromSchema: Record<string, string> = {}
    for (const model of Prisma.dmmf.datamodel.models)
      for (const f of model.fields)
        if (f.type === target && (f.relationFromFields ?? []).length > 0) fromSchema[`${model.name}.${f.relationFromFields![0]}`] = ''
    const rules = await a.$queryRaw<{ t: string; c: string; r: string }[]>`
      SELECT con.conrelid::regclass::text AS t, att.attname AS c, con.confdeltype::text AS r
      FROM pg_constraint con JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
      WHERE con.contype = 'f' AND con.confrelid = ${`"${target}"`}::regclass`
    const name = { c: 'Cascade', n: 'SetNull', r: 'Restrict', a: 'NoAction' } as Record<string, string>
    for (const r of rules) fromSchema[`${r.t.replaceAll('"', '')}.${r.c}`] = name[r.r] ?? r.r
    return sorted(fromSchema)
  }
  {
    expect('회원 — 관계 이름과 DB 의 onDelete 가 표와 같다', await relationsTo('User'), sorted(Object.fromEntries(Object.entries(RELATIONS).map(([k, v]) => [k, v.onDelete]))))
    for (const target of ['Post', 'Comment'] as const)
      expect(`${target === 'Post' ? '글' : '댓글'} — 관계 이름과 DB 의 onDelete 가 표와 같다`, await relationsTo(target), sorted(CONTENT_RELATIONS[target]))
  }

  console.log('\n■ (1) 자료가 다 있는 회원 — 미리 적은 변화와 같고 그 밖은 0')
  {
    const s = await seedFull()
    const before = await snapshot()
    const want: Record<string, string> = { [`User/${s.m.id}`]: 'deleted' }
    // 표에서 「지움」인 관계의 행 + 내 글에 딸린 행
    const myPosts = new Set([...before.get('Post')!].filter(([, r]) => r.authorId === s.m.id).map(([id]) => id))
    for (const [key, { effect }] of Object.entries(RELATIONS)) {
      const [table, column] = key.split('.') as [string, string]
      for (const [id, row] of before.get(table)!) {
        if (row[column] !== s.m.id) continue
        if (effect === '지움') want[`${table}/${id}`] = 'deleted'
        else if (effect === '비움') want[`${table}/${id}`] = 'authorId,content,isDeleted,updatedAt'
        else throw new Error(`이 회원에게 있으면 안 되는 행: ${key}`)
      }
      if (effect === '지움' || effect === '비움') expect(`자료에 ${key} 가 있다`, [...before.get(table)!.values()].some((r) => r[column] === s.m.id), true)
    }
    for (const t of ['Comment', 'Like', 'Scrap', 'Report', 'HomeExposureOverride', 'PostTag', 'BestSelection', 'PostExposureEvent']) {
      const rows = [...before.get(t)!].filter(([, r]) => myPosts.has(String(r.postId)))
      expect(`자료에 내 글에 딸린 ${t} 가 있다`, rows.length > 0, true)
      for (const [id] of rows) want[`${t}/${id}`] = 'deleted'
    }
    const goneComments = new Set([...before.get('Comment')!].filter(([, r]) => myPosts.has(String(r.postId))).map(([id]) => id))
    for (const [id, r] of before.get('CommentLike')!) if (goneComments.has(String(r.commentId))) want[`CommentLike/${id}`] = 'deleted'
    // 남의 글 — 공감 수와 반응 무게만. updatedAt 은 공감을 거둘 때와 똑같이 움직인다
    want[`Post/${s.theirs.id}`] = 'bestReactionWeight,likeCount,updatedAt'
    want[`Post/${s.quiet.id}`] = 'bestReactionWeight,likeCount,updatedAt'
    want[`Comment/${s.theirComment.id}`] = 'likeCount,updatedAt'

    const result = await withdrawMember(a, s.m.id)
    expect('탈퇴가 되고 카카오 번호를 돌려준다', result, { ok: true, kakaoIds: ['4242424242'] })
    const after = await snapshot()
    expect('모든 표의 변화 = 미리 적은 변화', diff(before, after), sorted(want))

    const c = after.get('Comment')!.get(s.myComment.id)
    expect('내 댓글: 자리만 남는다', [c?.content, c?.authorId, c?.isDeleted, c?.parentId], ['', null, true, s.theirComment.id])
    expect('내 댓글에 달린 답글은 그대로 · 같은 자리', after.get('Comment')!.get(s.reply.id)?.parentId, s.myComment.id)
    const posts = after.get('Post')!
    expect('남의 글 공감 수 = 남은 공감 행 수', [posts.get(s.theirs.id)?.likeCount, posts.get(s.quiet.id)?.likeCount], [1, 0])
    expect('남의 글 반응 무게 = 남은 사람 몫', [posts.get(s.theirs.id)?.bestReactionWeight, posts.get(s.quiet.id)?.bestReactionWeight], [3, 0])
    expect('남의 댓글 공감 수', after.get('Comment')!.get(s.theirComment.id)?.likeCount, 1)
    const text = JSON.stringify([...after].map(([t, rows]) => [t, [...rows.values()]]))
    const traces = [s.m.id, s.m.nickname!, s.m.email!, '떠날이름', '010-0000-1234', '4242424242', '비밀스러운 내 댓글', '내가 쓴 신고'].filter((w) => text.includes(w))
    expect('DB 전체 글자에서 이 회원의 흔적 0', traces, [])

    // 댓글 고치기: 화면이 읽을 때는 내 댓글이었고, 저장하기 전에 탈퇴가 끝났다
    const edited = await a.comment.updateMany({ where: editableCommentWhere(s.myComment.id, s.m.id), data: { content: '늦게 저장한 글자' } })
    expect('읽은 뒤 탈퇴 → 고치기 저장 0건 · 글자는 빈 채', [edited.count, (await a.comment.findUnique({ where: { id: s.myComment.id } }))?.content], [0, ''])
    const liveEdit = await a.comment.updateMany({ where: editableCommentWhere(s.reply.id, s.third.id), data: { content: '고친 답글' } })
    const othersEdit = await a.comment.updateMany({ where: editableCommentWhere(s.reply.id, s.other.id), data: { content: '남이 고침' } })
    expect('살아 있는 내 댓글은 1건 · 남의 댓글은 0건', [liveEdit.count, othersEdit.count], [1, 0])
    const editAction = readFileSync('src/lib/actions/comments.ts', 'utf-8')
    expect('댓글 고치기 액션이 이 조건으로만 저장한다', [/where: editableCommentWhere\(commentId, userId\)/.test(editAction), /comment\.update\(/.test(editAction), /if \(count === 0\) return \{ error: COMMENT_NOT_FOUND \}/.test(editAction)], [true, false, true])

    const restored = await a.comment.updateMany({ where: { id: s.myComment.id, ...RESTORABLE_COMMENT_WHERE }, data: { isDeleted: false } })
    const normal = await a.comment.updateMany({ where: { id: s.reply.id, ...RESTORABLE_COMMENT_WHERE }, data: { isDeleted: false } })
    expect('어드민 복구 조건: 탈퇴한 댓글 0 · 보통 댓글 1', [restored.count, normal.count], [0, 1])
    expect('어드민 복구가 이 조건을 쓴다', /hidden \? \{\} : RESTORABLE_COMMENT_WHERE/.test(readFileSync('src/lib/actions/admin.ts', 'utf-8')), true)

    // 운영자 댓글 고치기 — 같은 조건. 숨긴 댓글과 비회원 댓글은 지금처럼 고쳐지고 숨김은 그대로다
    const adminEdit = (id: string) => a.comment.updateMany({ where: { id, ...RESTORABLE_COMMENT_WHERE }, data: { content: '운영자가 고침' } })
    const read = async (id: string) => { const c = await a.comment.findUnique({ where: { id } }); return [c?.content, c?.isDeleted] }
    expect('운영자 고치기: 탈퇴한 댓글은 0건 · 글자는 빈 채', [(await adminEdit(s.myComment.id)).count, await read(s.myComment.id)], [0, ['', true]])
    await a.comment.update({ where: { id: s.reply.id }, data: { isDeleted: true } })
    const guest = await a.comment.create({ data: { postId: s.theirs.id, content: '비회원 댓글', commentOrigin: 'GUEST', guestNickname: '손님' } })
    expect('운영자 고치기: 숨긴 회원 댓글 · 비회원 댓글은 그대로 고쳐진다', [(await adminEdit(s.reply.id)).count, await read(s.reply.id), (await adminEdit(guest.id)).count, await read(guest.id)], [1, ['운영자가 고침', true], 1, ['운영자가 고침', false]])
    const adminAction = readFileSync('src/lib/actions/admin.ts', 'utf-8')
    expect('운영자 고치기 액션이 이 조건으로만 저장한다', [/where: \{ id: commentId, \.\.\.RESTORABLE_COMMENT_WHERE \}, data: \{ content \}/.test(adminAction), /comment\.update\(/.test(adminAction)], [true, false])

    expect('두 번째 탈퇴 = 이미 없음', await withdrawMember(a, s.m.id), { ok: false, reason: 'not-found' })
    expect('빈 회원 번호 = 없음', await withdrawMember(a, ''), { ok: false, reason: 'not-found' })

    console.log('\n■ (10) 지워진 회원의 다른 기기')
    expect('쓰기 관문이 다시 로그인하라고 한다', (await requireOnboarded(s.m.id))?.error, MEMBER_NOT_FOUND)
    const late = await outcomeOf(() => writeComment(a, { postId: s.theirs.id, rawParentId: '', content: '늦은 댓글', author: { kind: 'member', userId: s.m.id } }))
    expect('관문을 지나쳐도 저장되지 않는다', [late, await a.comment.count({ where: { content: '늦은 댓글' } })], ['실패', 0])
  }

  console.log('\n■ (2) 탈퇴와 글 · 댓글 · 공감이 겹칠 때 — 회원 두 종류 × 세 가지 × 먼저/나중')
  for (const kind of ['이메일·닉네임 있음', '둘 다 없음'] as const) {
    for (const what of ['글', '댓글', '공감'] as const) {
      for (const order of ['탈퇴가 먼저', '쓰기가 먼저'] as const) {
        await wipe()
        const m = await person(kind === '둘 다 없음' ? { nickname: null, email: null } : {})
        const o = await person()
        const liked = await post(o.id, '공감한 글')
        const target = await post(o.id, '쓸 글')
        await like(liked.id, m.id)
        const write = (db: PrismaClient | Prisma.TransactionClient): Promise<unknown> =>
          what === '글' ? db.post.create({ data: { boardType: 'FORTIES', title: '겹친 글', content: '겹침', authorId: m.id } })
          : what === '댓글' ? db.comment.create({ data: { postId: target.id, authorId: m.id, content: '겹침' } })
          : db.like.create({ data: { postId: target.id, userId: m.id } })
        let waited = false
        let result: unknown
        if (order === '탈퇴가 먼저') {
          const hold = await holdPost(liked.id) // 탈퇴는 회원을 잠근 뒤 이 글 앞에서 선다
          const w = outcome(withdrawMember(a, m.id))
          await sleep(250)
          const late = outcome(write(b))
          await sleep(250)
          waited = late.s.state === 'pending' && w.s.state === 'pending'
          await hold.release()
          await Promise.all([w.settled, late.settled])
          result = [w.s.value, late.s.state]
          expect(`${kind} · ${what} · ${order}: 쓰기가 기다렸다가 실패한다`, [waited, result], [true, [{ ok: true, kakaoIds: [] }, 'rejected']])
        } else {
          let commit = () => {}
          const gate = new Promise<void>((r) => { commit = r })
          const early = outcome(b.$transaction(async (tx) => { await write(tx); await gate }, { timeout: 20_000 }))
          await sleep(150)
          const w = outcome(withdrawMember(a, m.id))
          await sleep(250)
          waited = w.s.state === 'pending'
          commit()
          await Promise.all([w.settled, early.settled])
          expect(`${kind} · ${what} · ${order}: 탈퇴가 기다렸다가 그것까지 지운다`, [waited, early.s.state, w.s.value], [true, 'done', { ok: true, kakaoIds: [] }])
        }
        const left = [
          await a.user.count({ where: { id: m.id } }),
          await a.post.count({ where: { title: '겹친 글' } }),
          await a.comment.count({ where: { content: '겹침' } }),
          await a.comment.count({ where: { authorId: null, isDeleted: false } }),
          await a.like.count(),
          await a.post.count({ where: { likeCount: { not: 0 }, id: liked.id } }),
        ]
        expect(`${kind} · ${what} · ${order}: 남는 것 0`, left, [0, 0, 0, 0, 0, 0])
      }
    }
  }

  console.log('\n■ 공감을 다른 창에서 거두는 중 — 수를 두 번 빼지 않는다')
  for (const what of ['글', '댓글'] as const) {
    await wipe()
    const m = await person(); const o = await person(); const x = await person()
    const p = await post(o.id); const c = await comment(p.id, o.id, '댓글')
    for (const u of [m, x]) { await like(p.id, u.id); await likeComment(c.id, u.id) }
    let commit = () => {}
    const gate = new Promise<void>((r) => { commit = r })
    const undo = outcome(b.$transaction(async (tx) => {
      if (what === '글') { await tx.like.deleteMany({ where: { postId: p.id, userId: m.id } }); await tx.post.update({ where: { id: p.id }, data: { likeCount: { decrement: 1 } } }) }
      else { await tx.commentLike.deleteMany({ where: { commentId: c.id, userId: m.id } }); await tx.comment.update({ where: { id: c.id }, data: { likeCount: { decrement: 1 } } }) }
      await gate
    }, { timeout: 20_000 }))
    await sleep(150)
    const { db, seen } = watched()
    const w = outcome(withdrawMember(db, m.id))
    await sleep(300)
    commit()
    await Promise.all([undo.settled, w.settled])
    expect(`${what} 공감: 처음부터 다시 해서 끝난다`, [w.s.value, seen.attempts], [{ ok: true, kakaoIds: [] }, 2])
    expect(`${what} 공감: 남은 한 사람 몫이 그대로다`, [(await a.post.findUnique({ where: { id: p.id } }))?.likeCount, (await a.comment.findUnique({ where: { id: c.id } }))?.likeCount], [1, 1])
  }

  console.log('\n■ (3) 교착 — 실제로 만들고 다시 한다')
  {
    await wipe()
    const m = await person(); const o = await person()
    const p = await post(o.id)
    await like(p.id, m.id)
    // 상대: 글을 잡은 채 이 회원을 가리키는 행을 넣는다. 탈퇴: 회원을 잡은 채 글을 기다린다
    const rival = outcome(b.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Post" WHERE id = ${p.id} FOR UPDATE`
      await sleep(500)
      await tx.scrap.create({ data: { postId: p.id, userId: m.id } })
    }, { timeout: 20_000 }))
    await sleep(150)
    const { db, seen } = watched()
    const w = await withdrawMember(db, m.id)
    await rival.settled
    expect('탈퇴가 밀려났다가 다시 해서 끝난다', [w, seen.attempts, rival.s.state], [{ ok: true, kakaoIds: [] }, 2, 'done'])
    expect('남는 것 0', [await a.user.count({ where: { id: m.id } }), await a.scrap.count(), await a.like.count()], [0, 0, 0])
  }
  {
    const s = await seedFull()
    const before = await snapshot()
    const conflict = () => { throw new Prisma.PrismaClientKnownRequestError('write conflict', { code: 'P2034', clientVersion: 'x' }) }
    const stuck = watched(undefined, conflict)
    expect('계속 부딪히면 세 번 하고 멈춘다', [await withdrawMember(stuck.db, s.m.id), stuck.seen.attempts], [{ ok: false, reason: 'busy' }, 3])
    expect('세 번 부딪힌 뒤 바뀐 것 0', diff(before, await snapshot()), {})

    console.log('\n■ (4) 도중에 실패하면 아무것도 지워지지 않는다')
    const probe = watched(undefined, () => { throw new Error('probe') })
    await withdrawMember(probe.db, s.m.id)
    expect('그 밖의 실패는 한 번만 한다', probe.seen.attempts, 1)
    const total = probe.seen.writes
    const bad: string[] = []
    for (let n = 1; n <= total; n += 1) {
      const broken = watched((i) => { if (i === n) throw new Error('secret@example.test 가 든 오류 문장') })
      const r = await withdrawMember(broken.db, s.m.id)
      if (JSON.stringify(r) !== JSON.stringify({ ok: false, reason: 'failed' }) || broken.seen.attempts !== 1 || Object.keys(diff(before, await snapshot())).length > 0) bad.push(`${n}번째 쓰기`)
    }
    expect(`쓰기 ${total}곳 각각에서 끊어도 전 표 그대로`, [bad, total > 10], [[], true])
    expect('로그에 오류 문장이 없다', logs.some((l) => l.includes('secret@example.test')), false)

    // 화면에서는 다시 누를 수 있어야 한다 — 실패한 뒤의 자료로 실제로 끝난다
    expect('실패 뒤 다시 하면 된다', (await withdrawMember(a, s.m.id)).ok, true)
  }

  console.log('\n■ (5) 관리자 · 운영용 계정은 거절한다')
  {
    await wipe()
    process.env.SORAN_ADMIN_EMAILS = 'Boss@example.test'
    const flagged = await person({ isAdmin: true })
    const listed = await person({ email: 'boss@example.test' })
    const ai = await person(); await a.persona.create({ data: { code: 'W02', userId: ai.id } })
    const writer = await person(); await a.operatorWriter.create({ data: { code: 'W-OP', userId: writer.id } })
    const planner = await person()
    const aiRow = await a.persona.findFirstOrThrow()
    await a.scheduledThread.create({ data: { boardType: 'FORTIES', title: 't', contentHtml: 'c', authorCriteria: {}, authorPersonaId: aiRow.id, publishAt: new Date(), script: [], requestKey: 'w-key', createdById: planner.id } })
    const before = await snapshot()
    const results = []
    for (const u of [flagged, listed, ai, writer, planner]) results.push(await withdrawMember(a, u.id))
    expect('다섯 계정 모두 같은 거절', results, results.map(() => ({ ok: false, reason: 'refused' })))
    expect('바뀐 것 0', diff(before, await snapshot()), {})
    const action = readFileSync('src/lib/actions/withdrawal.ts', 'utf-8')
    expect('거절 문구에 계정 종류가 없다', /refused: '[^']*(관리|운영|직원|AI|봇|가상)/.test(action), false)
    expect('액션이 진짜 관리자 판정과 세션의 회원 번호를 넘긴다', /withdrawMember\(prisma, userId, checkAdminForUser\)/.test(action) && /const userId = session\?\.user\?\.id/.test(action), true)
    expect('액션이 폼에서 읽는 것은 확인란뿐', action.match(/formData\.\w+\([^)]*\)/g), ["formData.get('confirm')"])
    delete process.env.SORAN_ADMIN_EMAILS
  }

  console.log('\n■ (6) 이용 제한 · 가입 미완료 회원도 된다')
  {
    await wipe()
    const blocked = await person({ isBlocked: true })
    const half = await person({ isOnboarded: false, nickname: null, email: null })
    expect('둘 다 된다', [(await withdrawMember(a, blocked.id)).ok, (await withdrawMember(a, half.id)).ok, await a.user.count()], [true, true, 0])
  }

  console.log('\n■ (7)(8)(9) 커밋 뒤 정리 — 사진 · 카카오')
  {
    const ID = 'c' + 'a1'.repeat(12)
    type Call = { kind: string; input: Record<string, unknown> }
    const store = (keys: string[], opt: { errors?: boolean; foreign?: boolean } = {}) => {
      const live = new Set(keys); const calls: Call[] = []
      const client = {
        send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
          calls.push({ kind: command.constructor.name, input: command.input })
          if (command.constructor.name === 'ListObjectsV2Command') {
            const all = [...keys].sort().filter((k) => k.startsWith(String(command.input.Prefix)))
            const from = Number(command.input.ContinuationToken ?? 0)
            return { Contents: (opt.foreign ? ['posts/other/x.webp'] : all.slice(from, from + 1000)).map((Key) => ({ Key })), IsTruncated: from + 1000 < all.length, NextContinuationToken: from + 1000 < all.length ? String(from + 1000) : undefined }
          }
          const objects = (command.input.Delete as { Objects: { Key: string }[] }).Objects
          if (opt.errors) { for (const o of objects.slice(1)) live.delete(o.Key); return { Errors: [{ Key: objects[0]!.Key, Code: 'AccessDenied' }] } }
          for (const o of objects) live.delete(o.Key)
          return {}
        },
      }
      return { client: client as never, bucket: 'test', live, calls }
    }
    const mine = Array.from({ length: 2_300 }, (_, i) => `posts/${ID}/${String(i).padStart(5, '0')}.webp`)
    const others = [`posts/${ID}x/keep.webp`, 'posts/other/keep.webp', 'hero-banners/keep.webp']
    const big = store([...mine, ...others])
    expect('2,300장 = 세 쪽을 다 지운다', [await deleteMemberPhotos(ID, big), big.calls.length], [2_300, 6])
    expect('다른 폴더는 그대로 · 접두사는 끝 빗금까지', [[...big.live].sort(), big.calls[0]!.input.Prefix], [[...others].sort(), `posts/${ID}/`])
    expect('사진이 없는 회원은 지우기를 부르지 않는다', await (async () => { const s = store(others); return [await deleteMemberPhotos(ID, s), s.calls.length] })(), [0, 1])

    const wrong: string[] = []
    for (const id of ['', ' ', '/', '.', '..', ID.slice(1), `${ID}/`, `${ID}\n`, ID.toUpperCase(), 'undefined', undefined, null]) {
      const s = store([...mine, ...others])
      if ((await outcomeOf(() => deleteMemberPhotos(id as string, s))) !== '실패' || s.calls.length > 0) wrong.push(JSON.stringify(id) ?? 'undefined')
    }
    expect('(8) 회원 번호가 비었거나 이상하면 호출 0', wrong, [])
    expect('일부만 지워지면 실패로 안다', await outcomeOf(() => deleteMemberPhotos(ID, store(mine.slice(0, 3), { errors: true }))), '실패')
    const foreign = store(mine, { foreign: true })
    expect('목록에 다른 폴더가 섞이면 지우지 않는다', [await outcomeOf(() => deleteMemberPhotos(ID, foreign)), foreign.calls.length], ['실패', 1])

    // 카카오
    const sent: { url: string; init: RequestInit }[] = []
    const kakao = (status: number) => (async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response('{"id":4242,"msg":"응답본문"}', { status }) }) as unknown as typeof fetch
    logs.length = 0
    let tries = 0
    await cleanUpAfterWithdrawal({ memberId: ID, kakaoIds: ['4242424242'] }, { deletePhotos: async () => { tries += 1; return 0 }, fetchFn: kakao(200), kakaoAdminKey: 'KEY-비밀' })
    expect('(9) 맞는 번호로 한 번', [sent.length, sent[0]?.url, String(sent[0]?.init.body), (sent[0]?.init.headers as Record<string, string>).Authorization, sent[0]?.init.signal instanceof AbortSignal],
      [1, 'https://kapi.kakao.com/v1/user/unlink', 'target_id_type=user_id&target_id=4242424242', 'KakaoAK KEY-비밀', true])
    expect('다 되면 로그 0 · 사진은 한 번', [logs.length, tries], [0, 1])

    tries = 0; sent.length = 0
    await cleanUpAfterWithdrawal({ memberId: ID, kakaoIds: ['4242424242'] }, { deletePhotos: async () => { tries += 1; throw new Error('끊김') }, fetchFn: kakao(401), kakaoAdminKey: 'KEY-비밀' })
    expect('(7) 둘 다 실패해도 던지지 않는다 · 사진 세 번 · 카카오 한 번', [tries, sent.length], [3, 1])
    expect('사진 실패에는 회원 번호가 남는다', logs.filter((l) => l.includes(`PHOTO_CLEANUP_FAILED member=${ID}`)).length, 1)
    expect('로그에 키 · 응답 · 카카오 번호가 없다', logs.filter((l) => /KEY-비밀|응답본문|4242424242/.test(l)), [])

    tries = 0
    await cleanUpAfterWithdrawal({ memberId: ID, kakaoIds: [] }, { deletePhotos: async () => { tries += 1; if (tries < 3) throw new Error('끊김'); return 1 }, fetchFn: kakao(200), kakaoAdminKey: 'k' })
    expect('세 번째에 되면 된 것이다', [tries, logs.filter((l) => l.includes('PHOTO_CLEANUP_FAILED')).length], [3, 1])

    sent.length = 0; logs.length = 0; delete process.env.KAKAO_ADMIN_KEY
    await cleanUpAfterWithdrawal({ memberId: ID, kakaoIds: ['1'] }, { deletePhotos: async () => 0, fetchFn: kakao(200) })
    expect('키가 없으면 건너뛰고 로그를 남긴다', [sent.length, logs.filter((l) => l.includes('KAKAO_ADMIN_KEY')).length], [0, 1])
    expect('숫자가 아닌 번호는 보내지 않는다', [await outcomeOf(() => unlinkKakao('1&target_id=2', 'k', kakao(200))), sent.length], ['실패', 0])
  }

  if (!process.argv.includes('--no-volume')) {
    console.log('\n■ 많이 쓴 회원 — 글 200 · 댓글 1,000(서로 다른 글) · 공감 300')
    await wipe()
    const m = await person(); const o = await person()
    const mk = async (authorId: string, n: number, title: string) => {
      await a.post.createMany({ data: Array.from({ length: n }, (_, i) => ({ boardType: 'FORTIES' as const, title: `${title}${i}`, content: '본문', authorId })) })
      return (await a.post.findMany({ where: { authorId }, select: { id: true } })).map((p) => p.id)
    }
    const mine = await mk(m.id, 200, '내'); const theirs = await mk(o.id, 1_000, '남')
    await a.comment.createMany({ data: mine.flatMap((postId) => [0, 1, 2].map(() => ({ postId, authorId: o.id, content: '남의 댓글' }))) })
    await a.comment.createMany({ data: theirs.map((postId) => ({ postId, authorId: m.id, content: '내 댓글' })) })
    await a.like.createMany({ data: theirs.slice(0, 300).map((postId) => ({ postId, userId: m.id })) })
    await a.post.updateMany({ where: { id: { in: theirs.slice(0, 300) } }, data: { likeCount: 1 } })
    const counting = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
    let queries = 0
    counting.$on('query', () => { queries += 1 })
    await counting.$connect()
    const t0 = performance.now()
    const r = await withdrawMember(counting, m.id)
    const ms = Math.round(performance.now() - t0)
    await sleep(50)
    await counting.$disconnect()
    console.log(`     ${ms}ms · 쿼리 ${queries}번 → 왕복 1ms 마다 ${(queries / 1000).toFixed(1)}초가 더 걸린다(제한 15초)`)
    expect('제한 안에 끝난다 · 남는 것 0', [r.ok, ms < 15_000, await a.post.count({ where: { authorId: m.id } }), await a.comment.count({ where: { content: '내 댓글' } }), await a.post.count({ where: { likeCount: { gt: 0 } } })], [true, true, 0, 0, 0])
  }
} finally {
  await wipe().catch(() => {})
  await Promise.all([a.$disconnect(), b.$disconnect()])
}

async function outcomeOf(fn: () => Promise<unknown>): Promise<string> {
  try { await fn(); return '성공' } catch { return '실패' }
}

console.log(`\n${SUMMARY_LABEL} — pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
