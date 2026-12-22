/**
 * `TargetSource` 의 **실제 DB 구현** — 🔴 read-only. write 0
 *
 * 🔴 **왜 나눠 두는가.**
 *    판정(`materializeTargets`)은 순수하게 두고, DB·외부 코퍼스 접근만 여기에 모은다.
 *    fixture 는 이 파일을 쓰지 않고 가짜 source 를 넣어 **행동으로** 시험한다.
 *
 * 🔴 못 읽은 것은 `undefined`·`null` 로 돌려준다. 0·`[]` 로 보정하지 않는다 —
 *    "조회했는데 없었다" 와 "조회하지 못했다" 는 다른 사실이고,
 *    뒤엣것은 유료 호출을 막아야 하는 사실이다.
 */
import type { Prisma, PrismaClient } from '@prisma/client'

import { pickPostVisibility, POST_VISIBILITY_SELECT } from '../../src/lib/post-visibility'
import { OPEN_STATUSES } from '../../src/lib/persona-comment-queue'
import { RECENT_WINDOW_DAYS, roleHistoryOf } from '../../src/lib/persona-reserve'
import type { TargetSource } from './persona-comment-targets'
import { referenceSeedShareCount, stableAssignment } from './persona-reference-store.mjs'
import type { VoiceReferenceBundle } from '../../src/lib/persona-voice-reference'
import { countCapUsage, type PersonaCapState } from '../../src/lib/persona-cap-usage'
import { loadMemberNames, loadPersonaDisplayNames } from './persona-name-collision-sets.mjs'
import { readMemberBlockedPersonas } from '../../src/lib/persona-member-block'
import { activeHoursOf } from '../../src/lib/persona-activity-rhythm'
import { THREAD_DEADLINE_MS } from '../../src/lib/persona-thread-target'

/**
 * 🔴 **댓글 러너 읽기 창** (2026-12-22 · DB 전송량 2차). 러너가 판정하는 글은 두 무리뿐이다 —
 *    대화 마감(`THREAD_DEADLINE_MS`) 안 글(첫 댓글 · 추가 댓글)과 실회원 말이 온 옛 글(추가 댓글의 답 자리 · C-1).
 *    공개 글 전부를 회차마다 읽던 것을 이 두 무리로 줄인다. 창은 판정이 보는 글의 **상위 집합**이다 — 판정은 그대로다.
 */
/** 막는 사고: 마감 직전 글이 회차 시각 · 첫 댓글 대기(최대 9분) 차이로 창 경계에서 빠져 마지막 자리를 잃는 것 */
export const RUNNER_READ_MARGIN_MS = 2 * 3_600_000
/** 막는 사고: 마감이 지난 글에 온 실회원 말에 답이 가지 않는 것(C-1 무응답 0) — 답 마감(그 말 시각에서 8시간)보다 넉넉히 하루 */
export const RUNNER_MEMBER_COMMENT_LOOKBACK_MS = 24 * 3_600_000

/** 러너가 읽는 공개 글 — 공개 시각(`publishAt ?? createdAt` · 아래 `publishAtMs` 와 같은 식)이 창 안이거나, 최근 실회원 댓글이 온 글 */
export function runnerPostsWhere(now: Date): Prisma.PostWhereInput {
  const since = new Date(now.getTime() - (THREAD_DEADLINE_MS + RUNNER_READ_MARGIN_MS))
  return {
    status: 'PUBLISHED',
    OR: [
      { publishAt: { gte: since } },
      { publishAt: null, createdAt: { gte: since } },
      // 🔴 실회원 댓글 = `personaId` 없음(스키마 `Comment.personaId` — 실회원 댓글은 null). 비회원 · 운영 댓글도 들어 읽기만 조금 넓다
      { comments: { some: { personaId: null, isDeleted: false, createdAt: { gte: new Date(now.getTime() - RUNNER_MEMBER_COMMENT_LOOKBACK_MS) } } } },
    ],
  }
}

/** 🔴 회차 읽기 크기 — 다음 날 「작동했는가」 숫자(회차 로그 `COMMENT_READ`). 바이트는 읽은 행 JSON 의 UTF-8 길이라 실제 전송의 근사다 */
export type RunnerReadStats = {
  postsReads: number; postsRows: number; postsBytes: number
  personasFull: number; personasDelta: number; personasBytes: number
}
export const emptyRunnerReadStats = (): RunnerReadStats => ({
  postsReads: 0, postsRows: 0, postsBytes: 0, personasFull: 0, personasDelta: 0, personasBytes: 0,
})
/** 읽은 행의 크기 — JSON 을 UTF-8 로 잰 바이트(한글 한 자 = 3바이트 · 글자 수로 재면 전송을 작게 본다) */
const jsonBytesOf = (rows: unknown): number => Buffer.byteLength(JSON.stringify(rows), 'utf8')
export const runnerReadLineOf = (s: RunnerReadStats): string =>
  `COMMENT_READ posts=${s.postsReads}x rows=${s.postsRows} bytes~${s.postsBytes}`
  + ` | personas full=${s.personasFull} delta=${s.personasDelta} bytes~${s.personasBytes}`

/**
 * 🔴 **고른 Persona 가 쓴 지난 글 제목**(추가 댓글 입력 「내가 쓴 글」 · `selfFactsOf` 가 앞 3개를 쓴다).
 *    러너 글 읽기는 창 안만이라 옛 글이 없다 — 공개된 Persona 글의 제목만 따로 읽는다. 순서는 만든 순(옛 읽기의 실제 순서).
 *    🔴 고르는 함수(`pickFollowupSeat` 의 `prepare`)가 동기라 유료 호출 전에 한 번 읽어 두고, 고른 사람 것만 꺼낸다.
 */
export async function readOwnPostTitles(prisma: PrismaClient): Promise<(personaCode: string, exceptPostId: string) => string[]> {
  const rows = await prisma.post.findMany({
    where: { status: 'PUBLISHED', personaId: { not: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, persona: { select: { code: true } } },
  })
  const byCode = new Map<string, { id: string; title: string }[]>()
  for (const r of rows) {
    if (r.persona === null) continue
    byCode.set(r.persona.code, [...(byCode.get(r.persona.code) ?? []), { id: r.id, title: r.title }])
  }
  return (personaCode, exceptPostId) => (byCode.get(personaCode) ?? []).filter((x) => x.id !== exceptPostId).map((x) => x.title)
}

export function makeDbTargetSource(args: {
  prisma: PrismaClient
  windowStart: Date
  /** 🔴 역할 이력 창의 기준 시각 — 생략하면 지금. 창 길이는 계약과 같은 `RECENT_WINDOW_DAYS` 다 */
  now?: Date
  /**
   * ⑧ seed 재사용을 셀 고정 배정 — 🔴 시험용 주입. 운영은 생성 경로와 **같은** `stableAssignment` 를 읽는다
   *    (묶음을 다시 나누지 않는다 — 나누면 생성과 판정이 다른 묶음을 본다).
   */
  referenceByCode?: () => ReadonlyMap<string, VoiceReferenceBundle>
  /**
   * 🔴 **댓글 러너 회차 읽기**(2026-12-22 · 전송량 2차) — 주면 ① 글은 `runnerPostsWhere` 창 안만 ② Persona 카드는 이 source 에서
   *    **한 번만** 전체로 읽고, 다음 부름은 그 뒤 달린 Persona 댓글만 더한다. 러너는 회차마다 source 를 새로 만든다.
   *    🔴 글은 부를 때마다 다시 읽는다 — 회차 안 발행(sweep) 뒤 판정이 낡은 댓글 수를 보면 첫 댓글을 또 만들거나
   *       추가 댓글이 「첫 댓글 대기」에 양보한다(`persona-comment-followup-run.mts` 의 `pendingFirstComments`). 창 안 글은 작다.
   *    생략하면 옛 동작 그대로 — 공개 글 전부 · 부를 때마다 전체(손 CLI `persona-comment-plan` · `-queue` · 검사).
   */
  runnerRound?: { stats: RunnerReadStats }
}): TargetSource {
  const { prisma } = args
  const round = args.runnerRound ?? null
  /** 이 source 의 첫 Persona 전체 읽기(행 · 역할 · 시각) — `runnerRound` 일 때만 둔다 */
  let personaShare: { rows: PersonaRow[]; roleOf: Map<string, string> | null; readAtMs: number } | null = null
  let assignment: ReadonlyMap<string, VoiceReferenceBundle> | null = null
  const referenceByCode = args.referenceByCode
    ?? (() => (assignment ??= stableAssignment({ repoRoot: process.cwd() }).byCode))
  return {
    posts: async () => {
      const rows = await prisma.post.findMany({
        where: round === null ? { status: 'PUBLISHED' } : runnerPostsWhere(args.now ?? new Date()),
        select: {
          id: true, source: true, title: true, content: true, boardType: true,
          publishAt: true, createdAt: true, category: true,
          // 🔴 ⑨ 출처 문맥 판정 재료 — 어느 공동체에서 온 글인가
          sourceSite: true,
          // 🔴 3축은 정본 select 를 쓴다 — 손으로 고르면 판정 입력이 갈라진다
          ...POST_VISIBILITY_SELECT,
          persona: { select: { code: true } },
          // 🔴 운영자 직접 글 — 자동 배정 대상에서 뺀다
          operatorWriterId: true,
          // 🔴 글쓴이 계정 — 그 계정이 차단한 Persona 를 읽는다(C-2)
          authorId: true,
          author: { select: { providerId: true, isAdmin: true, _count: { select: { accounts: true } } } },
          comments: {
            // 🔴 시각순 — 앞 댓글 발췌가 이 순서 그대로 실린다(댓글 ②)
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            // 🔴 `persona.code` 까지 읽는다 — "누가 달았나" 를 모르면
            //    같은 Persona 가 같은 글에 두 번 다는 것을 막을 수 없다
            select: { isDeleted: true, commentOrigin: true, content: true, persona: { select: { code: true } } },
          },
        },
      })
      if (round !== null) {
        round.stats.postsReads += 1
        round.stats.postsRows += rows.length
        round.stats.postsBytes += jsonBytesOf(rows)
      }
      // 🔴 글쓴이가 차단한 Persona — 추가 댓글 · 발행 트랜잭션과 같은 조회(`readMemberBlockedPersonas`)
      const blocks = await readMemberBlockedPersonas(prisma, rows.map((p) => p.authorId), 'code')
      return rows.map((p) => ({
        id: p.id,
        source: p.source,
        title: p.title,
        content: p.content,
        boardType: String(p.boardType),
        publishAtMs: (p.publishAt ?? p.createdAt)?.getTime() ?? null,
        category: p.category,
        sourceSite: p.sourceSite,
        authorPersonaCode: p.persona?.code ?? null,
        authorOperatorWriterId: p.operatorWriterId,
        author: p.author === null ? null : {
          providerId: p.author.providerId,
          isAdmin: p.author.isAdmin,
          accountCount: p.author._count.accounts,
        },
        // 🔴 축 이름은 정본만 안다 — 같은 추출 함수를 쓴다(C-2)
        visibility: pickPostVisibility(p),
        // 공개 맥락과 구조 상한은 살아 있는 댓글만 본다.
        comments: p.comments.filter((c) => !c.isDeleted).map((c) => ({
          origin: String(c.commentOrigin), content: c.content, personaCode: c.persona?.code ?? null,
        })),
        // 삭제해도 같은 Persona가 다시 말할 자격은 복원되지 않는다.
        personaCodesEverOnPost: p.comments
          .filter((c) => c.commentOrigin === 'PERSONA' && c.persona?.code !== undefined)
          .map((c) => c.persona!.code),
        authorBlockedPersonaCodes: [...(blocks.get(p.authorId) ?? [])],
      }))
    },

    personas: async () => {
      const now = args.now ?? new Date()
      const readStartMs = Date.now()
      const since = now.getTime() - RECENT_WINDOW_DAYS * 86_400_000
      const recentIdsOf = (rs: readonly PersonaRow[]) => rs.flatMap((p) => p.comments.filter((c) => c.createdAt.getTime() >= since).map((c) => c.id))
      let rows: PersonaRow[]
      let roleOf: Map<string, string> | null
      if (round === null || personaShare === null) {
        rows = await readPersonaRows(prisma)
        /**
         * 🔴 **역할 이력 — 계약과 같은 원천 · 같은 함수**(`roleHistoryOf`). 발행된 Queue 행의 `reactionType` 이 역할이다.
         *    못 읽으면 전원 `null` — planner 가 이번 회차에서 뺀다(fail-closed). `{}` 로 삼키지 않는다.
         */
        roleOf = await readRoleOf(prisma, recentIdsOf(rows))
        if (round !== null) {
          round.stats.personasFull += 1
          round.stats.personasBytes += jsonBytesOf(rows)
        }
      } else {
        /**
         * 🔴 **회차 두 번째부터 — 새로 달린 Persona 댓글만 더한다.** 회차 안 발행(sweep)으로 막 달린 자기 댓글을 모른 채
         *    다음 댓글을 만들지 않게(앞 댓글 표본 · ⑧ 반복 판정 재료 · 역할 이력). 시각 경계는 발행 트랜잭션 시각 차이를 덮게
         *    읽기 창 여유(`RUNNER_READ_MARGIN_MS`)만큼 겹쳐 읽고 id 로 거른다. 그 사이 지운 댓글은 남는다(더 조심하는 쪽).
         */
        const share = personaShare
        const known = new Set(share.rows.flatMap((p) => p.comments.map((c) => c.id)))
        const fresh = (await prisma.comment.findMany({
          where: { personaId: { not: null }, isDeleted: false, createdAt: { gte: new Date(share.readAtMs - RUNNER_READ_MARGIN_MS) } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, content: true, createdAt: true, persona: { select: { code: true } } },
        })).filter((c) => !known.has(c.id))
        rows = share.rows.map((p) => {
          const add = fresh.filter((c) => c.persona?.code === p.code).map((c) => ({ id: c.id, content: c.content, createdAt: c.createdAt }))
          return add.length === 0 ? p : { ...p, comments: [...p.comments, ...add] }
        })
        // 앞 읽기가 역할을 못 읽었으면 처음처럼 전부 다시 읽는다 — 한 번 실패를 회차 끝까지 끌고 가지 않는다
        const freshRoles = await readRoleOf(prisma, share.roleOf === null ? recentIdsOf(rows) : fresh.map((c) => c.id))
        roleOf = freshRoles === null ? null : share.roleOf === null ? freshRoles : new Map([...share.roleOf, ...freshRoles])
        round.stats.personasDelta += 1
        round.stats.personasBytes += jsonBytesOf(fresh)
      }
      if (round !== null) personaShare = { rows, roleOf, readAtMs: readStartMs }
      return rows.map((p) => ({
        code: p.code,
        status: String(p.status),
        identity: p.identity,
        voiceCore: p.voiceCore,
        voiceVariations: p.voiceVariations,
        ageBand: p.ageBand,
        region: p.region,
        lifeStage: p.lifeStage,
        noGoTopics: p.noGoTopics,
        noGoExpressions: p.noGoExpressions,
        forbiddenReactionRoles: p.forbiddenReactionRoles,
        user: p.user === null ? null : {
          providerId: p.user.providerId, accountCount: p.user._count.accounts,
        },
        comments: p.comments.map((c) => ({ content: c.content, createdAtMs: c.createdAt.getTime() })),
        recentRoles: roleOf === null ? null
          : roleHistoryOf({ comments: p.comments.map((c) => ({ id: c.id, at: c.createdAt })), roleOf, now }),
        activeHours: activeHoursOf(p.activityRhythm),
      }))
    },

    openDedupKeys: async () => (await prisma.personaApprovalQueue.findMany({
      where: { status: { in: [...OPEN_STATUSES] } },
      select: { dedupKey: true },
    })).map((q) => q.dedupKey),

    /**
     * 🔴 **못 읽으면 `null` 이다.** 앞선 판은 실패를 `{}` 로 삼켰다 —
     *    호출부는 "최근 아무 역할도 안 썼다" 로 읽었고, 편중 방지가 꺼진 채로
     *    유료 호출까지 갔다. 실제 0건과 조회 실패는 다른 사실이다.
     */
    recentRoleCounts: async () => {
      try {
        const counts: Record<string, number> = {}
        for (const q of await prisma.personaApprovalQueue.findMany({
          where: { createdAt: { gte: args.windowStart } }, select: { reactionType: true },
        })) counts[q.reactionType] = (counts[q.reactionType] ?? 0) + 1
        return counts
      } catch { return null }
    },

    /**
     * ⑥-A 두 집합 — 🔴 ⑥-B 작명 충돌과 **같은 읽기**(`persona-name-collision-sets`)다. 실회원(Persona 계정 제외)과
     *    Persona 계정 표시명을 거기서 가른다 — 막는 기준이 다르다(실회원은 포함 · Persona 는 부르는 꼴, `calledByName`).
     *    못 읽으면 각각 `undefined`(빈 배열과 다르다). 값은 찍지 않는다
     */
    knownNames: async () => {
      try { return await loadMemberNames(prisma) } catch { return undefined }
    },
    personaNames: async () => {
      try { return await loadPersonaDisplayNames(prisma) } catch { return undefined }
    },

    /**
     * ⑧ seed 재사용 횟수 — 🔴 이 persona 의 voice seed 가 몇 번 쓰였나.
     *    발화(Comment)와 적재된 후보(Queue)를 함께 센다. 못 세면 `null` 이다.
     */
    seedUseCount: async (personaCode) => {
      // 🔴 ⑧ seed 재사용 = 같은 seed 를 받은 Persona 수(전체 단위 · 계약 §3-⑧). 이력 수가 아니다
      try { return referenceSeedShareCount(referenceByCode(), personaCode) } catch { return null }
    },

    /**
     * 🔴 **카드 상한 사실** — 발행 트랜잭션과 같은 셈법(`countCapUsage`)에 열린 대기를 더한다. 못 읽으면 `null`.
     *    시각은 `now`(생략하면 부르는 순간)다 — 발행 트랜잭션도 자기 순간의 KST 오늘 · 7일로 센다.
     */
    capStates: async () => {
      try {
        const rows = await prisma.persona.findMany({ select: { id: true, code: true, dailyCap: true, weeklyCap: true } })
        const used = await countCapUsage(prisma, rows.map((r) => r.id), args.now ?? new Date(), { withOpenQueue: true })
        return new Map<string, PersonaCapState>(rows.map((r) => [r.code, {
          limits: { dailyCap: r.dailyCap, weeklyCap: r.weeklyCap }, used: used.get(r.id)!,
        }]))
      } catch { return null }
    },
  }
}

/** Persona 카드 전체 읽기 — 손 CLI 와 러너 회차 첫 부름이 같은 모양을 읽는다 */
const readPersonaRows = (prisma: PrismaClient) => prisma.persona.findMany({
  select: {
    code: true, status: true, identity: true, voiceCore: true, voiceVariations: true,
    ageBand: true, region: true, lifeStage: true, noGoTopics: true, noGoExpressions: true,
    forbiddenReactionRoles: true,
    // 🔴 카드 활동 시간 — 첫 댓글 사람 순서(활동 시간인 사람 먼저)에만 쓴다
    activityRhythm: true,
    // 🔴 실회원 판별 정본에 **두 값 다** 필요하다. 하나라도 빠지면 unknown 으로 막힌다
    user: { select: { providerId: true, _count: { select: { accounts: true } } } },
    comments: { where: { isDeleted: false }, select: { id: true, content: true, createdAt: true } },
  },
})
type PersonaRow = Awaited<ReturnType<typeof readPersonaRows>>[number]

/** 발행된 Queue 행의 역할(댓글 id → `reactionType`) — 못 읽으면 null(호출부가 fail-closed) */
async function readRoleOf(prisma: PrismaClient, commentIds: readonly string[]): Promise<Map<string, string> | null> {
  try {
    const q = commentIds.length === 0 ? [] : await prisma.personaApprovalQueue.findMany({
      where: { publishedCommentId: { in: [...commentIds] } }, select: { publishedCommentId: true, reactionType: true },
    })
    return new Map(q.flatMap((r) => (r.publishedCommentId === null ? [] : [[r.publishedCommentId, r.reactionType] as const])))
  } catch { return null }
}
