/**
 * 댓글 **대상 materializer** — 🔴 shadow planner 와 Queue CLI 가 **이것 하나를 쓴다**
 *
 * 🔴 **왜 이 파일이 생겼나** (2026-09-09).
 *
 *    같은 일을 두 스크립트가 각자 적어 두고 있었다. 대상 선정·입력 구성·
 *    Gate 입력 수집이 `persona-comment-plan.mts` 와 `persona-comment-queue.mts`
 *    양쪽에 있었고, **두 벌이 갈렸다.**
 *
 *      · plan 쪽은 생활사 축 8개를 identity 에서 읽어 넘겼고,
 *        queue 쪽은 `noGoTopics` 하나만 넘겼다 — 같은 planner 를 부르는데
 *        입력이 달라서 **다른 대상**이 나왔다.
 *      · plan 쪽은 회원 표시명을 실제로 읽었고,
 *        queue 쪽은 `knownNames: []`·`seedUseCount: 1` 을 **손으로 적어** 넘겼다.
 *        그래서 Queue 경로의 ⑥·⑧ 은 돌지 않은 채로 관문 개수만 채워졌다.
 *      · plan 쪽은 열린 Queue 를 `targetPostId` 로, queue 쪽은 `dedupKey` 로 봤다.
 *
 *    한 벌로 만들면 이런 어긋남이 생길 자리가 없다. 고칠 곳도 한 곳이다.
 *
 * 🔴 **DB 를 직접 잡지 않는다.** 읽기는 `TargetSource` 로 주입받는다 —
 *    그래야 fixture 가 진짜 함수 합성을 시험할 수 있다(소스 문자열 검사가 아니라).
 *
 * 🔴 **이 파일은 provider 를 부르지 않고 DB 에 쓰지도 않는다.** 판정 재료만 만든다.
 */
import type { RoleHistory } from '../../src/lib/persona-reserve'
import {
  buildCommentInput, voiceEvidenceFromAssets, type CommentInput,
} from '../../src/lib/persona-comment-input'
import {
  planCommentDistribution, type PlannerPersona, type PlannerPost,
} from '../../src/lib/persona-comment-planner'
import { COMMENT_REACTION_ROLES, isAdviceForbidden } from '../../src/lib/persona-reaction-roles'
import { PRIOR_COMMENT_DIGEST_CHARS, priorCommentDigestsOf } from '../../src/lib/persona-comment-context'
import { hasPostPhoto } from '../../src/lib/post-content-format'
import { postContentToText } from '../../src/lib/post-text'
import { judgeSourceContext } from '../../src/lib/persona-comment-source-context'
import { dedupKeyOf } from '../../src/lib/persona-comment-queue'
import { judgeRealMember } from '../../src/lib/real-member-gate'
import { judgeGateInputs } from '../../src/lib/persona-comment-gate-report'
import { postPersonaKeyOf } from '../../src/lib/persona-comment-attempt-policy'
import { judgeStaticVoiceCapability } from '../../src/lib/persona-voice-repeat'
import { capBlocksForOneMore, type PersonaCapState } from '../../src/lib/persona-cap-usage'
import { judgePostAuthor, type PostAuthorFacts } from '../../src/lib/persona-comment-release'
import { judgeCrisisSignal } from '../../src/lib/micro-seed-safety-signals'
import { inActiveHoursKst } from '../../src/lib/persona-comment-followup'
import { describeGateInput, toGateInput } from './persona-comment-bridge'
import type { PipelineTarget } from './persona-comment-pipeline'
import type { CandidateInput } from './persona-comment-candidate.mjs'

type BuildPersona = Parameters<typeof buildCommentInput>[0]['persona']

/** 대상 글 실측 — 🔴 3축 가시성은 정본 select 로 읽어 그대로 넘긴다 */
export type SourcePost = {
  id: string
  source: string | null
  title: string
  content: string
  boardType: string
  publishAtMs: number | null
  category: string | null
  /** 🔴 어느 공동체에서 왔는가 — ⑨ 출처 문맥 판정 재료다. 자체 글이면 null */
  sourceSite: string | null
  authorPersonaCode: string | null
  /**
   * 🔴 창업자가 운영용 이름으로 직접 쓴 글인가 (OperatorWriter.id · 아니면 null).
   *    자동 배정 대상에서 빠지는 근거이자, `judgePostAuthor` 의 입력이다.
   */
  authorOperatorWriterId: string | null
  author: { providerId: string | null; isAdmin: boolean | null; accountCount: number | null } | null
  /** 🔴 3축은 정본 select 로 읽어 그대로 넘긴다 — 여기서 축을 비교하지 않는다 */
  visibility: NonNullable<PostAuthorFacts['visibility']>
  /** 🔴 `personaCode` 는 "누가 달았나" 다 — 같은 사람이 두 번 달지 않게 하는 근거다 */
  comments: readonly { origin: string; content: string; personaCode: string | null }[]
  /**
   * 🔴 삭제 이력을 포함해 이 글에서 한 번이라도 말한 Persona 코드다.
   * 삭제는 화면의 빈자리는 돌려주지만 같은 Persona의 발화 자격은 돌려주지 않는다.
   */
  personaCodesEverOnPost: readonly string[]
  /** 🔴 이 글을 쓴 계정이 차단한 Persona 코드(`readMemberBlockedPersonas`) — 그 Persona 는 이 글에 가지 않는다(C-2) */
  authorBlockedPersonaCodes: readonly string[]
}

/** 🔴 작성자 유형 판정 재료 — 첫 댓글 대상 · 추가 댓글 러너가 같은 모양으로 `judgePostAuthor` 에 넘긴다 */
export function postAuthorFactsOf(p: SourcePost): PostAuthorFacts {
  return {
    authorPersonaCode: p.authorPersonaCode,
    authorOperatorWriterId: p.authorOperatorWriterId,
    source: p.source,
    authorRealMember: p.author === null ? null : { accountCount: p.author.accountCount, providerId: p.author.providerId },
    authorIsAdmin: p.author?.isAdmin ?? null,
    visibility: p.visibility,
  }
}

/**
 * 🔴 **실회원 글의 위기 신호** (2026-12-16 창업자 결정 · C-2) — 실회원 글(`judgePostAuthor` 의 member)만 제목·본문을
 *    정본 `judgeCrisisSignal` 에 넣는다. 걸리면 갈래 메모, 아니면 null. 첫 댓글(planner `POST_MEMBER_CRISIS`)과
 *    추가 댓글 러너가 같은 함수로 유료 호출 전에 뺀다. 자동 · Persona · 운영자 글은 이 판정 밖이다(기존 그대로).
 */
export function memberPostCrisisOf(p: SourcePost): string | null {
  if (judgePostAuthor(postAuthorFactsOf(p)).kind !== 'member') return null
  return judgeCrisisSignal({ title: p.title, body: postContentToText(p.content) })?.note ?? null
}

/**
 * 🔴 **planner 가 보는 글 하나** — 첫 댓글 대상(`materializeTargets`)과 추가 댓글 러너의 첫 댓글 양보 수
 *    (`pendingFirstComments`)가 같은 함수로 만든다. 두 벌이면 planner 가 빼는 글을 양보 수가 세어 추가 댓글을 굶긴다.
 */
export function plannerPostOf(p: SourcePost, openQueuePersonaCodes: readonly string[]): PlannerPost {
  const memberPost = judgePostAuthor(postAuthorFactsOf(p)).kind === 'member'
  return {
    id: p.id,
    status: p.visibility.status,
    authorPersonaCode: p.authorPersonaCode,
    memberComments: p.comments.filter((c) => c.origin === 'MEMBER' || c.origin === 'GUEST').length,
    personaComments: p.comments.filter((c) => c.origin === 'PERSONA').length,
    personaCodesOnPost: p.personaCodesEverOnPost,
    openQueuePersonaCodes,
    authorBlockedPersonaCodes: p.authorBlockedPersonaCodes,
    publishedAtMs: p.publishAtMs,
    // 🔴 가입인사는 대화를 여는 자리가 아니다 — 실회원의 가입인사는 연다(2026-12-16 창업자 결정 · 첫 인사가 무응답으로 끝나지 않게)
    onHold: p.category === '가입인사' && !memberPost,
    // 🔴 운영자 직접 글은 다른 레인이다 — 자동 배정이 이 글을 보지 않는다
    operatorWritten: p.authorOperatorWriterId !== null,
    memberCrisis: memberPostCrisisOf(p),
    title: p.title,
    body: p.content,
  }
}

export type SourcePersona = BuildPersona & {
  status: string
  user: { providerId: string | null; accountCount: number | null } | null
  /** 🔴 이 persona 의 이전 발화. ⑧ 표본이자 voice 근거다 */
  comments: readonly { content: string; createdAtMs: number }[]
  /**
   * 🔴 최근 역할 이력 — 정본 `roleHistoryOf`(계약과 같은 재료). **못 읽으면 `null`** →
   *    planner 가 이번 회차에서 이 사람을 뺀다(fail-closed). 실제 0건과 조회 실패는 다른 사실이다.
   */
  recentRoles: RoleHistory | null
  /**
   * 🔴 카드 활동 시간(`activityRhythm.activeHours` · `activeHoursOf`) — 첫 댓글 사람 순서에만 쓴다(2026-12-17 · 거르지 않는다).
   *    깨졌거나 없으면 null · 생략은 사실 없음 — 둘 다 활동 시간 안으로 읽는다(추가 댓글 `followupPersonaCandidates` 와 같은 판독)
   */
  activeHours?: readonly (readonly [number, number])[] | null
}

/**
 * 🔴 **읽기를 주입받는다.** 각 메서드는 "못 읽었다" 를 값으로 돌려준다 —
 *    throw 로 흘리지 않는다. 못 읽은 것을 0·[] 로 보정하지도 않는다.
 */
export type TargetSource = {
  posts: () => Promise<readonly SourcePost[]>
  personas: () => Promise<readonly SourcePersona[]>
  /** 열린 Queue 의 **dedupKey** 목록 — 🔴 `(글·persona·역할)` 계약 그대로다 */
  openDedupKeys: () => Promise<readonly string[]>
  /**
   * 최근 역할 사용량 — 🔴 **못 읽으면 `null`**.
   *
   *    앞선 판은 실패를 `{}` 로 삼켰다. 호출부는 "최근 아무 역할도 안 썼다" 로 읽고
   *    편중 방지가 꺼진 채 대상을 뽑았다 — 그리고 그 대상으로 유료 호출까지 갔다.
   *    조회 실패와 실제 0건은 다른 사실이다.
   */
  recentRoleCounts: () => Promise<Record<string, number> | null>
  /** ⑥-A **실회원** 표시명 — 🔴 못 읽으면 `undefined`. `[]` 는 "없었다" 라 다른 뜻이다 */
  knownNames: () => Promise<readonly string[] | undefined>
  /** ⑥-A **Persona 계정** 표시명 — 🔴 `knownNames` 와 같은 계약(못 읽으면 `undefined`). 합쳐 넘기지 않는다 */
  personaNames: () => Promise<readonly string[] | undefined>
  /** ⑧ seed 재사용 횟수 — 🔴 못 세면 `null` */
  seedUseCount: (personaCode: string) => Promise<number | null>
  /**
   * 🔴 **카드 상한 사실** — Persona code 마다 상한(dailyCap · weeklyCap)과 사용량(발행 트랜잭션과 같은 셈법 + 열린 대기).
   *    **못 읽으면 `null`** — 그 회차 유료 호출을 막는다(seedUseCount 와 같은 fail-closed).
   */
  capStates: () => Promise<ReadonlyMap<string, PersonaCapState> | null>
}

/**
 * 🔴 **provider 로 나가는 조각과 ① 대조 목록을 같은 곳에서 만든다.**
 *
 *    프롬프트에 실리는 것은 제목 · 본문 요약 · 기존 댓글 요약이다
 *    (`toPromptPost` 참조). ① 유출 대조가 그중 하나라도 못 보면,
 *    모델이 그 조각을 그대로 베껴도 잡히지 않는다.
 *    그래서 목록을 **입력 객체에서 파생**시킨다 — 손으로 적지 않는다.
 */
export function sourceTextsOf(input: CommentInput): string[] {
  return [
    input.post.title, input.post.bodyDigest, ...input.post.existingCommentDigests,
    // 🔴 추가 댓글 답글 대상도 provider 로 나가는 조각이다 — ① 유출 대조가 같이 본다
    ...(input.post.replyToDigest === undefined ? [] : [input.post.replyToDigest]),
  ]
}

export type GateContext = {
  sourceTexts: readonly string[]
  knownNames: readonly string[] | undefined
  personaNames: readonly string[] | undefined
  priorTexts: readonly string[]
  seedUseCount: number | null
  /** 🔴 반응 역할 정본에서 파생한다 — 고정 false 를 적어 넣지 않는다 */
  adviceForbidden: boolean
  /** 🔴 `null` 은 **판정 불가**다. `false` 로 보정하지 않는다 */
  sourceIsCafeOperational: boolean | null
  /** 판정 근거 한 줄 — 상수와 게시판 이름만 담는다 */
  sourceContextReason: string
}


/** 🔴 후보 텍스트가 생기면 이 함수로 Gate 입력을 만든다 — 호출부가 손으로 채우지 않는다 */
export function gateInputOf(ctx: GateContext, input: CommentInput, text: string): CandidateInput {
  return toGateInput({
    input,
    text,
    sourceTexts: ctx.sourceTexts,
    ...(ctx.knownNames === undefined ? {} : { knownNames: ctx.knownNames }),
    ...(ctx.personaNames === undefined ? {} : { personaNames: ctx.personaNames }),
    priorTexts: ctx.priorTexts,
    ...(ctx.seedUseCount === null ? {} : { seedUseCount: ctx.seedUseCount }),
    adviceForbidden: ctx.adviceForbidden,
    // 🔴 모르면 넘기지 않는다 — 그래야 ⑨ 가 notRun 으로 남고, 그 사실이 보인다
    ...(ctx.sourceIsCafeOperational === null
      ? {}
      : { sourceIsCafeOperational: ctx.sourceIsCafeOperational }),
  })
}

export type MaterializedTarget = {
  target: PipelineTarget
  gate: GateContext
  /** voice 근거로 쓰는 이 persona 의 실제 발화 */
  recentTexts: readonly string[]
  /** 🔴 글이 공개된 시각 — 첫 댓글 시도 기억의 TTL 기준이다. 모르면 null */
  postPublishedAtMs: number | null
  /**
   * 🔴 **필드를 다 넘겼는가.** 유료 호출을 막는 것은 **이것**이다 —
   *    못 읽은 입력으로 부르면 돈을 쓰고도 잴 수 없다.
   */
  fieldsComplete: boolean
  /**
   * 🔴 **그 입력으로 필수 관문이 실제로 도는가.** 이것은 호출을 막지 않는다 —
   *    ⑧ 은 이전 발화가 쌓이기 전에는 정의상 돌지 않는다(cold-start).
   *    그것까지 막으면 첫 후보를 영원히 만들 수 없다(bootstrap dead-end).
   */
  gateReady: boolean
  gateMissing: readonly string[]
  willNotRun: readonly string[]
}

export type MaterializeResult = {
  plan: ReturnType<typeof planCommentDistribution>
  targets: readonly MaterializedTarget[]
  openDedupKeys: ReadonlySet<string>
  openPostIds: ReadonlySet<string>
  /** 입력 구성에서 막힌 것들 (`buildCommentInput` 차단 코드) */
  blockedInputs: readonly string[]
  /**
   * 🔴 **유료 호출 앞에서 읽는 값.**
   *    Gate 입력을 **못 읽은** 대상이 하나라도 있으면 `false` 다 —
   *    "일부만 부른다" 는 선택지를 두지 않는다. 부르고 나서 못 잰다는 것을
   *    알게 되면 돈은 이미 나갔다.
   *
   * 🔴 표본이 모자라 ⑧ 이 돌지 않는 것은 **여기서 막지 않는다.**
   *    그것은 읽기 실패가 아니라 cold-start 이고, 막으면 첫 후보를 만들 수 없다.
   *    대신 `gateReady: false` 로 남아 사람 승인 경로(bootstrap)로 간다.
   */
  gateInputsComplete: boolean
  gaps: readonly string[]
  /**
   * 🔴 **유료 호출을 막는 사유 전부.** Gate 입력 결손 + 분산 신뢰 실패 +
   *    출처 문맥 판정 불가를 한자리에 모은다 — 부르기 전에 읽는 목록이다.
   */
  providerBlockers: readonly string[]
  /** 🔴 이것이 false 면 provider 를 한 번도 부르지 않는다 */
  providerAllowed: boolean
  /** 🔴 편중 방지 근거 — **못 읽었으면 `null`**. `{}` 로 위장하지 않는다 */
  recentRoleCounts: Readonly<Record<string, number>> | null
  /**
   * 🔴 실회원 글(2026-12-16 판정 C-2 조건 g · 0 이어도 센다) — 이번 원천에 든 실회원 글 id ·
   *    그중 위기 신호로 첫 댓글을 열지 않은 글(`memberPostCrisisOf` · planner `POST_MEMBER_CRISIS`)
   */
  memberPosts: { ids: readonly string[]; crisis: readonly { postId: string; note: string }[] }
  counts: {
    posts: number
    postsWithNoComments: number
    personas: number
    personasActive: number
    personasSeedComplete: number
    planned: number
    built: number
    /** 🔴 `attemptedCombos` 로 제외된 조합 수 — 0 이 아니면 "이미 보낸 것 때문에 줄었다" 를 말할 수 있다 */
    attemptExcluded: number
    /** 🔴 ⑧ 로 막혀 그 글에서 뺀 글 × Persona 수(역할 무관) — `attemptExcluded` 에도 들어간다 */
    voiceAttemptExcluded: number
  }
  /**
   * 🔴 **후보와 무관하게 ⑧ 이 막는 Persona** — 유료 호출 전에 planner 가 뺐다(`VOICE_STATIC_LOCKED`).
   *    지금 축은 seed 공유 하나다. 반복 이력만으로는 빼지 않는다(후보 귀속 판정이라 영구 잠금이 없다).
   */
  voiceStaticLocked: readonly { code: string; codes: readonly string[] }[]
  /**
   * 🔴 **한 건 더 달면 카드 상한을 넘어 고르지 않은 Persona** — 발행 트랜잭션과 같은 `planCap` 블록 코드(오늘 · 7일 · 미설정).
   *    그 글이 다른 사람으로 채워져도 사유가 사라지지 않게 따로 모은다.
   */
  capExcluded: readonly { code: string; codes: readonly string[] }[]
}

/** identity JSON 의 생활사 축 — 🔴 없으면 `undefined`. 0 으로 보정하지 않는다 */
function lifeOf(identity: unknown): PlannerPersona['life'] {
  const id = (identity ?? {}) as Record<string, unknown>
  const num = (v: unknown): number | null | undefined => (typeof v === 'number' ? v : undefined)
  const str = (v: unknown): string | null | undefined => (typeof v === 'string' ? v : undefined)
  const bands = Array.isArray(id.childrenAgeBands)
    ? (id.childrenAgeBands as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined
  return {
    maritalStatus: str(id.maritalStatus),
    childrenCount: num(id.childrenCount),
    childrenAgeBands: bands as PlannerPersona['life']['childrenAgeBands'],
    parentCare: str(id.parentCare),
    menopauseStatus: str(id.menopauseStatus),
    workStatus: str(id.workStatus),
    economicStatus: str(id.economicStatus),
    region: str(id.region),
    noGoTopics: [],
    // 🔴 댓글 대상은 남의 글이다 — 말버릇 판정은 댓글 Gate ⑦⑧ 가 **이 사람이 쓴 댓글**에 한다
    noGoExpressions: [],
    voiceLength: undefined,
  }
}

/**
 * 🔴 **한 흐름이다.** 실측 읽기 → planner → Persona-first 입력 → Gate 입력.
 *
 *    `limit` 만 호출부가 정한다 — shadow 는 `shadowLimit`, Queue CLI 는 자기 상한.
 *    그 밖의 판정은 전부 이 함수 안에서 같은 규칙으로 돈다.
 */
export async function materializeTargets(args: {
  source: TargetSource
  limit: number
  nowMs: number
  windowMs: number
  /** 본문 요약 길이 — 🔴 원문 전문은 나가지 않는다 */
  digestChars?: number
  /** 앞 댓글 발췌 길이 — 생략하면 추가 댓글과 같은 상수(`PRIOR_COMMENT_DIGEST_CHARS` · 120자 · 댓글 ②) */
  commentDigestChars?: number
  /**
   * 🔴 **이미 provider 로 보낸 정확한 조합**(`dedupKeyOf`) — 첫 댓글 lane 만 넘긴다. 생략하면 옛 동작 그대로다.
   *    planner 의 `feasible` 단계에서 제외한다 — 고른 뒤에 지우면 그 글의 호출 기회를 잃는다.
   *    🔴 ⑧ 밖의 실패(①~⑦ · ⑨)는 조합 범위다 — 같은 Persona 의 다른 역할은 다른 조합이라 남는다.
   *       ⑧ 이 막은 실패는 아래 `voiceFailedPostPersonas` 가 그 글에서 그 Persona 의 모든 역할을 뺀다.
   */
  attemptedCombos?: ReadonlySet<string>
  /**
   * 🔴 **이 첫 댓글 window(대화 마감 8시간) 안에 ⑧ 로 막힌 글 × Persona**(`postPersonaKeyOf`) — 첫 댓글 lane 만 넘긴다.
   *    ⑧ 의 원인은 역할이 아니라 말투라, 그 글에서는 그 Persona 의 다른 역할도 뺀다. 다른 글은 그대로다.
   */
  voiceFailedPostPersonas?: ReadonlySet<string>
  /** 🔴 방금 탈락한 시도 수(`failedAttemptCounts`) — 줄을 세울 때 차례를 쓴 것으로 센다. 탈락자가 다음 글의 1번이 되지 않게 */
  recentFailedAttempts?: ReadonlyMap<string, number>
}): Promise<MaterializeResult> {
  const digestChars = args.digestChars ?? 600
  const commentDigestChars = args.commentDigestChars ?? PRIOR_COMMENT_DIGEST_CHARS
  const windowStartMs = args.nowMs - args.windowMs

  const [posts, personas, openKeys, recentRoleCounts, knownNames, personaNames, capStates] = await Promise.all([
    args.source.posts(),
    args.source.personas(),
    args.source.openDedupKeys(),
    args.source.recentRoleCounts(),
    args.source.knownNames(),
    args.source.personaNames(),
    args.source.capStates(),
  ])

  const openDedupKeys = new Set(openKeys)
  /** 🔴 planner 는 "이 글에 열린 것이 있나" 를 묻는다 — 조합 열쇠에서 글 id 를 뽑는다 */
  const openPostIds = new Set(
    [...openDedupKeys].map((k) => k.split(':')[1] ?? '').filter((x) => x !== ''),
  )
  /**
   * 🔴 **열린 대기열의 Persona 를 글별로 모은다** (2026-09-11).
   *
   *    옛 판은 "열린 것이 하나라도 있으면 그 글을 통째로 뺀다" 였다 —
   *    글당 1건 계약의 잔재다. 지금 대기열은 그 글의 **자리를 차지**할 뿐이고,
   *    막아야 하는 것은 **같은 Persona 가 같은 글에** 또 들어가는 것이다.
   *    열쇠 모양은 `comment:<postId>:<personaCode>:<role>` 이다(`dedupKeyOf`).
   */
  const openQueueByPost = new Map<string, string[]>()
  for (const key of openDedupKeys) {
    const parts = key.split(':')
    const postId = parts[1] ?? ''
    const personaCode = parts[2] ?? ''
    if (postId === '' || personaCode === '') continue
    const list = openQueueByPost.get(postId) ?? []
    list.push(personaCode)
    openQueueByPost.set(postId, list)
  }

  const gaps: string[] = []
  if (knownNames === undefined) gaps.push('knownNames (⑥-A 회원 표시명을 읽지 못했다)')
  if (personaNames === undefined) gaps.push('personaNames (⑥-A Persona 표시명을 읽지 못했다)')
  // 🔴 상한 사용량을 못 읽으면 고르는 순간의 상한 확인이 꺼진다 — 계획은 보여 주되 그 회차 유료 호출은 하지 않는다
  if (capStates === null) gaps.push('capStates (카드 상한 사용량을 읽지 못했다)')
  /**
   * 🔴 **이번 계획에서 이미 고른 수** — 같은 회차에 같은 사람을 여러 글에 고르면 그만큼 상한을 먹는다.
   *    `feasible` 이 [] 를 돌려주는 순간이 planner 가 그 조합을 고르는 순간이다(그 자리에서 센다).
   */
  const pickedInPlan = new Map<string, number>()
  const capExcluded = new Map<string, Set<string>>()

  /**
   * 🔴 **조회 실패를 정상 0건으로 읽지 않는다.**
   *    분산을 못 믿는 회차는 대상을 계산해 보여 줄 수는 있어도,
   *    그 대상으로 돈을 쓰지는 않는다.
   */
  const distributionBlockers: string[] = []
  if (recentRoleCounts === null) {
    distributionBlockers.push(
      'recentRoleCounts (최근 역할 사용량을 읽지 못했다 — 편중 방지를 신뢰할 수 없다)',
    )
  }

  const plannerPosts: PlannerPost[] = posts.map((p) => plannerPostOf(p, openQueueByPost.get(p.id) ?? []))

  const plannerPersonas: PlannerPersona[] = personas.map((pe) => ({
    code: pe.code,
    status: pe.status,
    // 🔴 판정은 judgeRealMember 하나가 한다. 여기서 비교하지 않는다
    realMember: {
      accountCount: pe.user?.accountCount ?? null,
      providerId: pe.user?.providerId ?? null,
    },
    seedComplete: pe.identity !== null && pe.voiceCore !== null
      && pe.lifeStage !== null && pe.lifeStage.trim() !== '',
    forbiddenReactionRoles: pe.forbiddenReactionRoles,
    recentComments: pe.comments.filter((c) => c.createdAtMs >= windowStartMs).length
      + (args.recentFailedAttempts?.get(pe.code) ?? 0),
    // 🔴 역할 쏠림은 회차 조건 — planner 가 `roleRoundVerdict` 로 이 역할만 이번 회차에 빼고, 모르면 사람을 뺀다
    recentRoles: pe.recentRoles,
    // 🔴 지금 활동 시간인 사람을 먼저 본다 — 판독은 추가 댓글과 같은 정본(`inActiveHoursKst`) · 순서만 바꾼다
    activeNow: pe.activeHours === undefined || pe.activeHours === null || inActiveHoursKst(pe.activeHours, args.nowMs),
    // 🔴 **생활사 축을 전부 넘긴다.** 한 축만 넘기면 planner 의 다양성 판정이 죽는다
    life: { ...lifeOf(pe.identity), noGoTopics: pe.noGoTopics },
  }))

  const postById = new Map(posts.map((p) => [p.id, p]))
  const personaByCode = new Map(personas.map((p) => [p.code, p]))

  /**
   * 🔴 **seed 공유 수는 planner 전에 한 번 읽는다** (2026-11-07). 고정 배정의 Persona 단위 값이라 후보와 무관하다 —
   *    공유 2 이상이면 어떤 후보도 ⑧ 을 통과하지 못하므로(review 도 적재를 막는다) 고르는 순간에 뺀다.
   *    못 셌으면(`null`) 뺀다 — 아래 본 루프의 gap(유료 호출 차단)과 같은 fail-closed 다.
   */
  const seedShareByCode = new Map<string, number | null>()
  for (const pe of personas) seedShareByCode.set(pe.code, await args.source.seedUseCount(pe.code))
  // 🔴 못 셌으면 그 사람만 빼는 것으로 끝내지 않는다 — 회차 전체의 유료 호출을 막는다(부분 호출 없음 · 옛 계약 그대로)
  for (const pe of personas) {
    if (pe.status === 'active' && seedShareByCode.get(pe.code) === null) gaps.push(`seedUseCount (${pe.code} 의 ⑧ seed 재사용 횟수를 세지 못했다)`)
  }
  const staticVerdictOf = (code: string): ReturnType<typeof judgeStaticVoiceCapability> =>
    judgeStaticVoiceCapability({ seedShare: seedShareByCode.get(code) ?? null })
  const voiceStaticLocked = personas
    .filter((pe) => pe.status === 'active')
    .map((pe) => ({ code: pe.code, codes: staticVerdictOf(pe.code).codes }))
    .filter((x) => x.codes.length > 0)

  /**
   * 🔴 **입력 생성은 한 함수다** (2026-09-15).
   *    planner 의 "만들 수 있는가" 예판정과 아래 본 루프가 **같은 함수**를 쓴다.
   *    두 벌이면 한쪽만 낡아, 고를 때는 된다고 하고 만들 때는 안 되는 상태가 온다.
   */
  const buildFor = (
    pr: (typeof posts)[number], pe: (typeof personas)[number], reactionRole: string,
  ): ReturnType<typeof buildCommentInput> => buildCommentInput({
    persona: {
      code: pe.code, ageBand: pe.ageBand, region: pe.region, lifeStage: pe.lifeStage,
      identity: pe.identity, voiceCore: pe.voiceCore, voiceVariations: pe.voiceVariations,
      noGoTopics: pe.noGoTopics, noGoExpressions: pe.noGoExpressions,
      forbiddenReactionRoles: pe.forbiddenReactionRoles,
    },
    post: {
      id: pr.id,
      title: pr.title,
      // 🔴 원문 앞부분이다. 개인정보 판정을 통과한 글만 provider 로 간다
      // 🔴 글자만 자른다 — 에디터 글(예약 글 · 회원 글)은 HTML 이라 태그 · 사진 주소가 모델 입력에 실렸다(12-06). 평문은 그대로
      bodyDigest: postContentToText(pr.content).slice(0, digestChars),
      // 🔴 사진 사실은 잘라 낸 요약이 아니라 본문 전체로 잰다(댓글 ③ — 뒤쪽에만 사진이 있는 긴 글)
      ...(hasPostPhoto(pr.content) ? { hasPhoto: true as const } : {}),
      // 🔴 글이 올라온 시각(P5 · 12-12) — 원천이 이미 `publishAt ?? createdAt` 로 센 값. 모르면 싣지 않는다
      ...(pr.publishAtMs === null ? {} : { publishedAtMs: pr.publishAtMs }),
      boardLabel: pr.boardType,
      /**
       * 🔴 **운영 댓글도 기존 댓글과 똑같이 넘긴다** (2026-09-17 · 창업자 결정).
       *
       *    한때 운영 댓글만 빼 두었다. 그 판단을 철회한다 — 이 목록의 용도가
       *    **"이 글에서 무슨 이야기가 오갔나"** 이기 때문이다. 창업자가 남긴 말만
       *    빼 놓으면 모델은 그 말을 못 본 채 같은 말을 다시 하거나 대화를 끊는다.
       *    자연스럽게 이어 가는 것이 이 목록이 있는 이유다.
       *
       * 🔴 **보호 기준은 하나도 낮추지 않는다.** 발췌 길이(`commentDigestChars`)도,
       *    ① 유출 대조(`sourceTextsOf`)도 다른 댓글과 **같은 것**이 걸린다 —
       *    오히려 운영 문장을 베끼면 그 대조가 잡는다.
       *
       * 🔴 **맥락과 자산은 다른 축이다.** 여기 실리는 것은 "그 자리의 대화" 이고,
       *    Persona 의 말투·경험·⑧ 표본은 `pe.comments`(personaId 관계)에서만 온다.
       *    운영 댓글은 `personaId` 가 null 이라 그 관계에 **구조적으로 들어갈 수 없다** —
       *    막는 필터가 아니라 표의 모양이 답한다.
       */
      // 🔴 앞 댓글 전부 · 글쓴이 답글은 전문(추가 댓글과 같은 함수) — 원천이 시각순으로 읽는다(`persona-comment-source-db`)
      existingCommentDigests: priorCommentDigestsOf(pr.comments.map((c) => ({
        text: c.content, byAuthor: c.personaCode !== null && c.personaCode === pr.authorPersonaCode,
      })), commentDigestChars),
    },
    reactionRole,
    voice: voiceEvidenceFromAssets({
      voiceCore: pe.voiceCore, voiceVariations: pe.voiceVariations,
      recentTexts: pe.comments.map((c) => c.content),
    }),
    memory: { has: false, note: '' },
  })

  /** 🔴 이번 계획에서 `attemptedCombos` 때문에 빠진 조합 — 자격은 있었으나 이미 보낸 것만 센다 */
  const attemptExcluded = new Set<string>()
  /** 🔴 ⑧ 로 막혀 그 글에서 뺀 글 × Persona */
  const voiceAttemptExcluded = new Set<string>()
  const plan = planCommentDistribution({
    posts: plannerPosts,
    personas: plannerPersonas,
    reactionRoles: COMMENT_REACTION_ROLES,
    limit: args.limit,
    nowMs: args.nowMs,
    // 🔴 못 읽었으면 빈 값으로 계획은 세우되, 위에서 이미 유료 호출을 막아 두었다
    recentRoleCounts: recentRoleCounts ?? {},
    /**
     * 🔴 **고르는 순간에 "만들 수 있는가" 를 묻는다.**
     *    자격은 있는데 입력이 안 만들어지는 조합(예: 근거 없는 `experience`)을
     *    고르고 나서 버리면, 그 글에 가능한 다른 조합이 있어도 통째로 사라진다.
     *    🔴 provider 를 부르기 **전**이다 — 돈을 쓰기 전에 확정된다.
     */
    feasible: (combo) => {
      const pr = postById.get(combo.postId)
      const pe = personaByCode.get(combo.personaCode)
      // 🔴 모르면 "만들 수 있다" 고 하지 않는다 — 본 루프가 어차피 걸러낸다
      if (pr === undefined || pe === undefined) return []
      // 🔴 이미 보낸 조합은 입력을 만들기 전에 뺀다 — planner 가 같은 글의 다음 조합으로 이어 간다
      const comboKey = dedupKeyOf(combo.postId, combo.personaCode, combo.reactionRole)
      // 🔴 후보와 무관하게 ⑧ 이 막는 Persona — 입력을 만들기 전 · 돈을 쓰기 전에 뺀다
      const fixed = staticVerdictOf(combo.personaCode)
      if (!fixed.capable) {
        return [{ code: 'VOICE_STATIC_LOCKED', message: `${combo.personaCode} 는 후보와 무관하게 ⑧ 이 막는다 [${fixed.codes.join(',')}]` }]
      }
      // 🔴 이 글에서 ⑧ 로 막힌 Persona 는 역할만 바꿔 다시 보내지 않는다
      const ppKey = postPersonaKeyOf(combo)
      if (args.voiceFailedPostPersonas?.has(ppKey) === true) {
        voiceAttemptExcluded.add(ppKey)
        attemptExcluded.add(comboKey)
        return [{ code: 'PERSONA_VOICE_ATTEMPTED', message: `${combo.personaCode} 는 이 글의 60분 window 안에서 이미 ⑧ 로 막혔다 — 다른 역할로 다시 보내지 않는다` }]
      }
      if (args.attemptedCombos?.has(comboKey) === true) {
        attemptExcluded.add(comboKey)
        return [{ code: 'COMBO_ALREADY_ATTEMPTED', message: `${combo.personaCode}/${combo.reactionRole} 는 이 글의 60분 window 안에서 이미 보냈다` }]
      }
      /**
       * 🔴 **한 건 더 달면 카드 상한을 넘는 사람은 고르지 않는다** (2026-11-21 · 11-20 P18 사고).
       *    발행 트랜잭션과 같은 `planCap` · 같은 셈법(활동 로그 오늘/7일) + 열린 대기 + 이번 계획에서 이미 고른 수.
       *    못 읽었으면(null) 여기서는 거르지 않는다 — 위 gaps 가 그 회차 유료 호출을 막는다.
       */
      if (capStates !== null) {
        const st = capStates.get(combo.personaCode)
        const extra = pickedInPlan.get(combo.personaCode) ?? 0
        const capBlocks = capBlocksForOneMore(st === undefined ? null
          : { limits: st.limits, used: { usedToday: st.used.usedToday + extra, usedWeek: st.used.usedWeek + extra } })
        if (capBlocks.length > 0) {
          const seen = capExcluded.get(combo.personaCode) ?? new Set<string>()
          for (const b of capBlocks) seen.add(b.code)
          capExcluded.set(combo.personaCode, seen)
          return capBlocks.map((b) => ({ code: b.code, message: `${combo.personaCode} — ${b.message}` }))
        }
      }
      const probe = buildFor(pr, pe, combo.reactionRole)
      if (!probe.ok) return probe.blocks.map((b) => ({ code: b.code as never, message: b.message }))
      pickedInPlan.set(combo.personaCode, (pickedInPlan.get(combo.personaCode) ?? 0) + 1)
      return []
    },
  })
  const targets: MaterializedTarget[] = []
  const blockedInputs: string[] = []

  for (const item of plan.items) {
    const pr = postById.get(item.postId)
    const pe = personaByCode.get(item.personaCode)
    if (pr === undefined || pe === undefined) continue

    const recentTexts = pe.comments.map((c) => c.content)
    // 🔴 planner 예판정과 **같은 함수**다
    const built = buildFor(pr, pe, item.reactionRole)
    if (!built.ok) {
      for (const b of built.blocks) blockedInputs.push(b.code)
      continue
    }

    // 🔴 planner 전에 읽은 값을 그대로 쓴다 — 고를 때와 판정할 때 seed 공유 수가 같다
    const seedUseCount = seedShareByCode.get(pe.code) ?? null
    /**
     * 🔴 **출처 문맥을 실제로 판정한다.** 고정 false 를 적어 넣지 않는다 —
     *    그 값은 관측이 아니라 주장이었고, ⑨ 가 올릴 근거를 영영 못 받았다.
     */
    const ctx = judgeSourceContext({
      // 🔴 3축은 통째로 넘긴다 — 여기서 축을 꺼내 비교하지 않는다(헌법 §3 C-2)
      visibility: pr.visibility,
      sourceSite: pr.sourceSite,
      boardType: pr.boardType,
      title: pr.title,
      body: pr.content,
    })
    const gate: GateContext = {
      // 🔴 provider 로 나갈 조각 그대로다
      sourceTexts: sourceTextsOf(built.input),
      knownNames,
      personaNames,
      priorTexts: recentTexts,
      seedUseCount,
      // 🔴 반응 역할 정본에서 파생한다 — advice·caution 전면 금지가 지금 정본이다
      adviceForbidden: isAdviceForbidden(pe.forbiddenReactionRoles),
      sourceIsCafeOperational: ctx.operational,
      sourceContextReason: ctx.reason,
    }
    const readiness = judgeGateInputs(
      describeGateInput(gateInputOf(gate, built.input, '(입력 점검 — 생성물 없음)')),
    )

    targets.push({
      target: {
        input: built.input,
        author: postAuthorFactsOf(pr),
        facts: {
          postId: pr.id,
          personaCode: pe.code,
          reactionRole: item.reactionRole,
          // 🔴 **정확한 조합**으로 본다 — 같은 글이라도 역할이 다르면 다른 자리다
          hasOpenQueue: openDedupKeys.has(dedupKeyOf(pr.id, pe.code, item.reactionRole)),
          personaCommentsOnPost: pr.comments.filter((c) => c.origin === 'PERSONA').length,
          // 🔴 수가 아니라 "이 사람이 이미 달았나" — 적재 계약이 따로 묻는 축이다
          personaAlreadyOnPost: pr.personaCodesEverOnPost.some((code) => code === pe.code),
          postStatus: pr.visibility.status,
          personaActive: pe.status === 'active',
          personaRealMember: judgeRealMember({
            accountCount: pe.user?.accountCount ?? null,
            providerId: pe.user?.providerId ?? null,
          }).real,
        },
      },
      gate,
      recentTexts,
      postPublishedAtMs: pr.publishAtMs,
      fieldsComplete: readiness.fieldsComplete,
      gateReady: readiness.ok,
      gateMissing: readiness.missing,
      willNotRun: readiness.willNotRun,
    })
    if (ctx.operational === null) {
      // 🔴 판정 불가는 통과가 아니다 — 부르기 전에 막는다
      distributionBlockers.push(`sourceIsCafeOperational (${pr.id.slice(0, 8)} — ${ctx.reason})`)
    }
  }

  return {
    plan,
    targets,
    openDedupKeys,
    openPostIds,
    blockedInputs,
    // 🔴 하나라도 못 갖췄으면 전체가 미완이다 — 부분 호출을 허용하지 않는다
    gateInputsComplete: gaps.length === 0 && targets.every((t) => t.fieldsComplete),
    gaps,
    providerBlockers: [...gaps, ...distributionBlockers],
    providerAllowed: gaps.length === 0 && distributionBlockers.length === 0
      && targets.every((t) => t.fieldsComplete),
    recentRoleCounts,
    memberPosts: {
      ids: posts.filter((p) => judgePostAuthor(postAuthorFactsOf(p)).kind === 'member').map((p) => p.id),
      crisis: plannerPosts.flatMap((p) => (p.memberCrisis === null ? [] : [{ postId: p.id, note: p.memberCrisis }])),
    },
    counts: {
      posts: posts.length,
      postsWithNoComments: plannerPosts.filter((p) => p.memberComments + p.personaComments === 0).length,
      personas: personas.length,
      personasActive: plannerPersonas.filter((p) => p.status === 'active').length,
      personasSeedComplete: plannerPersonas.filter((p) => p.seedComplete).length,
      planned: plan.items.length,
      built: targets.length,
      attemptExcluded: attemptExcluded.size,
      voiceAttemptExcluded: voiceAttemptExcluded.size,
    },
    voiceStaticLocked,
    capExcluded: [...capExcluded].map(([code, codes]) => ({ code, codes: [...codes].sort() })),
  }
}
