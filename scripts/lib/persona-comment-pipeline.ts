/**
 * 댓글 후보 **생성·적재 파이프라인** — 🔴 provider 와 DB 를 **주입받는다**
 *
 * 🔴 **왜 주입인가.**
 *
 *    앞선 판의 Queue CLI 는 `void planEnqueue` 로 끝나는 stub 이었다.
 *    실제 경로를 만들되 진짜 provider·DB 를 붙들고 있으면
 *    "모델 미확정이면 부르지 않는다" · "중복이면 지고 만다" 같은 것을
 *    **행동으로** 시험할 수 없다. 그래서 둘 다 인터페이스로 뺀다.
 *
 * 🔴 흐름은 하나다.
 *    확정 모델 확인 → 대상 선정 → Persona-first 입력 → 개인정보 판정
 *    → provider → 기존 댓글 관문 Gate → `planEnqueue` → `PENDING` create
 *
 *    어느 단계든 막히면 **그 자리에서 멈춘다.** 다음 단계로 넘어가지 않는다.
 */
import type { CommentInput } from '../../src/lib/persona-comment-input'
import {
  judgeModelGate, judgePostAuthor,
  type ModelSelection, type PostAuthorFacts,
} from '../../src/lib/persona-comment-release'
import {
  planEnqueue, type EnqueueFacts, type EnqueuePlan,
} from '../../src/lib/persona-comment-queue'
import { gateBlockNoteOf, type GateLine } from '../../src/lib/persona-comment-gate-report'
import type { CandidateProvenance, ModelCanon } from '../../src/lib/persona-comment-provenance'
import { provenanceOf } from '../../src/lib/persona-comment-provenance'
import { providerCreditExhausted, requestShapeRejected } from '../../src/lib/content-core/generation-failure'

/** 🔴 주입되는 provider. CI 는 가짜, 운영은 `callProvider` 를 감싼 것 */
export type PipelineProvider = (args: {
  model: string
  input: CommentInput
}) => Promise<{ ok: boolean; text: string | null; errorCode: string | null }>

/** 🔴 주입되는 Gate. 운영은 기존 `checkCommentCandidate` 정본을 감싼다 */
export type PipelineGate = (args: {
  input: CommentInput
  text: string
}) => { gates: GateLine[]; gateStatus: string; isBootstrap: boolean }

/** 🔴 주입되는 적재. `--apply` 가 없으면 호출부가 아예 넘기지 않는다 */
export type PipelineWriter = (args: {
  input: CommentInput
  text: string
  dedupKey: string
  gates: readonly GateLine[]
  gateStatus: string
  provenance: CandidateProvenance
}) => Promise<{ created: boolean; reason: string }>

export type PipelineTarget = {
  input: CommentInput
  author: PostAuthorFacts | null
  /** `planEnqueue` 가 요구하는 DB 실측 */
  facts: Omit<EnqueueFacts, 'text' | 'gates' | 'gateStatus' | 'isBootstrap' | 'modelConfirmed'>
}

export type PipelineStep =
  | 'MODEL_NOT_CONFIRMED'
  | 'AUTHOR_BLOCKED'
  /** 🔴 `beforeProvider` 가 보내지 말라고 했다(시도 기록을 못 남겼거나 같은 조합이 이미 기록에 있다) — provider 0 */
  | 'ATTEMPT_BLOCKED'
  | 'PROVIDER_FAILED'
  | 'PARSE_FAILED'
  | 'ENQUEUE_BLOCKED'
  | 'WRITE_SKIPPED'
  | 'WRITE_FAILED'
  | 'ENQUEUED'

export type PipelineOutcome = {
  postId: string
  personaCode: string
  /** 🔴 정확한 조합의 마지막 칸 — 시도 기록의 열쇠(`post × Persona × role`)에 필요하다 */
  reactionRole: string
  step: PipelineStep
  reason: string
  plan: EnqueuePlan | null
}

export type PipelineResult = {
  /** 실제로 provider 를 부른 횟수 — 🔴 0 이어야 하는 회차가 있다 */
  providerCalls: number
  /** 실제로 create 한 수 */
  created: number
  outcomes: PipelineOutcome[]
  stoppedReason: string | null
  /**
   * 🔴 회차를 멈춘 구조화 사유 — 요청 모양 거부면 `PROVIDER_REQUEST_REJECTED`, 선불 크레딧 소진(402)이면
   *    `PROVIDER_CREDIT_EXHAUSTED`, 아니면 null
   */
  stoppedCode: 'PROVIDER_REQUEST_REJECTED' | 'PROVIDER_CREDIT_EXHAUSTED' | null
}

/**
 * 🔴 **provider 를 부르기 직전 관문** (2026-11-01 · 첫 댓글 시도 기록). 생략하면 옛 동작 그대로다.
 *    `proceed:false` 면 이 대상은 부르지 않고(호출 수에 세지 않는다) `ATTEMPT_BLOCKED` 로 남는다.
 *    `stopRound:true` 면 이 회차의 남은 대상도 부르지 않는다 — 기록 저장소가 고장 난 것이라 다음 대상도 같다.
 */
export type PipelineBeforeProvider = (t: PipelineTarget) =>
  | { proceed: true }
  | { proceed: false; reason: string; stopRound: boolean }
  | Promise<{ proceed: true } | { proceed: false; reason: string; stopRound: boolean }>

/** 🔴 요청 모양 거부(400)로 회차의 provider 호출을 멈출 때의 코드 */
export const PROVIDER_REQUEST_REJECTED = 'PROVIDER_REQUEST_REJECTED'
/**
 * 🔴 선불 크레딧 소진(402)으로 회차의 provider 호출을 멈출 때의 코드 (2026-12-05). 돈이 나가지 않은 거절이다 —
 *    부르는 쪽은 이 대상의 시도 기억을 「시도함」으로 남기지 않는다(마지막 결과가 그 대상이다).
 */
export const PROVIDER_CREDIT_EXHAUSTED = 'PROVIDER_CREDIT_EXHAUSTED'

/**
 * 🔴 **모델이 확정되지 않으면 한 번도 부르지 않는다.**
 *    루프 안에서 후보마다 확인하지 않고 **들어오기 전에** 막는다 —
 *    안에서 막으면 "한 건은 불렀다" 가 생긴다.
 */
export async function runEnqueuePipeline(args: {
  selection: ModelSelection | null
  canon: ModelCanon | null
  targets: readonly PipelineTarget[]
  provider: PipelineProvider
  gate: PipelineGate
  /** 🔴 없으면 dry-run 이다. 있으면 `--apply` 다 */
  writer?: PipelineWriter
  /** 이번 회차에 만들 최대 수 */
  limit: number
  /**
   * 🔴 **provider 를 부를 최대 횟수.**
   *
   *    옛 판은 `limit` 하나로 둘을 다 뜻했다. `--call` 처럼 "부르되 쓰지는 않는다"
   *    회차에서 `limit: 0` 을 넘기면 루프가 첫 줄에서 끊겨 **한 번도 부르지 않았다** —
   *    provider 를 켠 회차가 조용히 아무것도 하지 않았다.
   *    호출 상한과 write 상한은 다른 것이므로 따로 받는다.
   */
  providerCallLimit: number
  /**
   * 같은 글의 첫 후보가 Gate 에서 막히면 다음 후보를 시도하되, 하나가 적재된 뒤에는
   * 그 글의 나머지 후보를 부르지 않는다. 무인 첫 댓글 레인만 이 값을 켠다.
   */
  oneCreatedPerPost?: boolean
  /**
   * 🔴 **유료 호출 앞의 마지막 관문.**
   *
   *    Gate 입력을 다 못 읽었거나, 분산 근거를 못 읽었거나,
   *    출처 문맥을 판정하지 못했으면 여기서 멈춘다 —
   *    부른 뒤에 "잴 수 없다" 를 알게 되면 돈은 이미 나갔고 표본도 못 쓴다.
   *
   *    이름이 `gateInputsComplete` 였을 때는 Gate 입력만 뜻하는 줄 알고
   *    분산 실패를 다른 데서 삼켰다. 막는 사유는 한 자리에 모은다.
   */
  preflightOk: boolean
  preflightBlockers?: readonly string[]
  /** 🔴 provider 호출 직전 관문 — 첫 댓글 · 추가 댓글 lane 의 시도 기록이 쓴다(lane 별 파일). 다른 호출자는 넘기지 않는다 */
  beforeProvider?: PipelineBeforeProvider
}): Promise<PipelineResult> {
  const outcomes: PipelineOutcome[] = []
  const modelGate = judgeModelGate({ selection: args.selection })

  if (!modelGate.canWriteQueue || args.canon === null) {
    return {
      providerCalls: 0, created: 0, outcomes, stoppedCode: null,
      stoppedReason: args.canon === null
        ? '확정 정본이 없다 — provider 호출 0 · Queue write 0'
        : `모델 미확정 — ${modelGate.reason}`,
    }
  }
  if (!args.preflightOk) {
    const why = args.preflightBlockers ?? []
    return {
      providerCalls: 0, created: 0, outcomes, stoppedCode: null,
      stoppedReason: 'Gate 입력이 갖춰지지 않았다 — provider 호출 0'
        + `${why.length === 0 ? '' : ` (${why.join(' · ')})`}`,
    }
  }
  const provenance = provenanceOf(args.canon)

  let providerCalls = 0
  let created = 0
  const createdPosts = new Set<string>()
  for (const t of args.targets) {
    if (args.oneCreatedPerPost === true && createdPosts.has(t.facts.postId)) continue
    // 🔴 두 상한을 각각 본다 — 호출 상한이 0 이면 부르지 않고, write 상한은 writer 가 있을 때만 센다
    if (providerCalls >= args.providerCallLimit) break
    if (args.writer !== undefined && created >= args.limit) break
    const at = (step: PipelineStep, reason: string, plan: EnqueuePlan | null = null): void => {
      outcomes.push({
        postId: t.facts.postId, personaCode: t.facts.personaCode, reactionRole: t.facts.reactionRole, step, reason, plan,
      })
    }

    /**
     * 🔴 **개인정보 판정을 provider 앞에 둔다.**
     *    뒤에 두면 이미 보낸 뒤에 "보내면 안 됐다" 를 알게 된다.
     */
    const author = judgePostAuthor(t.author)
    if (!author.externalSendAllowed) {
      at('AUTHOR_BLOCKED', `${author.kind} — ${author.reason}`)
      continue
    }

    // 🔴 보내기 전에 마지막으로 묻는다 — 거절되면 호출 수에 세지 않는다. 예외도 거절이다(보내지 않는다)
    if (args.beforeProvider !== undefined) {
      const permit = await Promise.resolve(args.beforeProvider(t)).catch(
        (): { proceed: false; reason: string; stopRound: boolean } =>
          ({ proceed: false, reason: 'beforeProvider 가 예외로 끝났다', stopRound: true }),
      )
      if (!permit.proceed) {
        at('ATTEMPT_BLOCKED', permit.reason)
        if (permit.stopRound) {
          return {
            providerCalls, created, outcomes, stoppedCode: null,
            stoppedReason: `시도 기록 관문이 회차를 멈췄다 — ${permit.reason} · 남은 대상 provider 0`,
          }
        }
        continue
      }
    }

    providerCalls += 1
    const res = await args.provider({ model: provenance.model, input: t.input })
    if (!res.ok && requestShapeRejected(res.errorCode)) {
      /**
       * 🔴 **요청 모양 거부(400)는 다시 보내도 같다** (2026-10-24 D10). 같은 회차의 다른 Persona · 다른 글은 같은 모양의
       *    요청이다 — 첫 호출에서 회차의 provider 호출을 멈추고 구조화 사유를 남긴다. 일시 오류는 아래처럼 다음 후보로 간다.
       */
      at('PROVIDER_FAILED', `${res.errorCode} — 요청 모양 거부 · 이 회차 provider 호출 중단`)
      return {
        providerCalls, created, outcomes, stoppedCode: PROVIDER_REQUEST_REJECTED,
        stoppedReason: `${PROVIDER_REQUEST_REJECTED} ${res.errorCode} — 요청 모양을 제공사가 받지 않았다 · 같은 회차 재시도 0`,
      }
    }
    if (!res.ok && providerCreditExhausted(res.errorCode)) {
      /**
       * 🔴 **선불 크레딧 소진(402)은 충전 전에는 다시 보내도 같다** (2026-12-05). 400 과 같은 꼴로 이 회차의 provider 호출을
       *    멈춘다. 돈이 나가지 않은 거절이라 대상 탓이 아니다 — 부르는 쪽이 시도 기억에서 이 대상을 지운다.
       */
      at('PROVIDER_FAILED', `${res.errorCode} — 선불 크레딧 소진 · 이 회차 provider 호출 중단`)
      return {
        providerCalls, created, outcomes, stoppedCode: PROVIDER_CREDIT_EXHAUSTED,
        stoppedReason: `${PROVIDER_CREDIT_EXHAUSTED} ${res.errorCode} — 제공사 선불 크레딧이 소진됐다 · 같은 회차 재시도 0`,
      }
    }
    if (!res.ok) { at('PROVIDER_FAILED', res.errorCode ?? 'UNKNOWN'); continue }
    const text = (res.text ?? '').trim()
    if (text === '') { at('PARSE_FAILED', '본문을 얻지 못했다'); continue }

    // 🔴 기존 댓글 관문 Gate 정본으로 넘긴다
    const g = args.gate({ input: t.input, text })
    const plan = planEnqueue({
      ...t.facts,
      text,
      gates: g.gates,
      gateStatus: g.gateStatus,
      isBootstrap: g.isBootstrap,
      modelConfirmed: true,
    })
    if (!plan.ok) {
      // 🔴 어느 관문이 왜 막았는지 **코드 · 개수 · 정책명으로만** 남긴다 — 댓글 본문 · 원문 문장은 싣지 않는다(`gateBlockNoteOf`).
      //    (2026-09-28) 요약 한 줄만 남아 무엇이 막았는지 아무 기록에도 없었다 · (2026-12-17) 갈래 사유가 없어 ⑤ · ⑦ 중 무엇이 막는지 몰랐다
      const failed = plan.gates.filter((x) => x.outcome !== 'pass').map(gateBlockNoteOf)
      const codes = plan.blocks.map((b) => b.code)
      at('ENQUEUE_BLOCKED', `${plan.summary} · 막힘 [${codes.join(',')}] · 관문 [${failed.join(',')}]`, plan)
      continue
    }

    if (args.writer === undefined) {
      // 🔴 dry-run — 여기까지 판정하고 멈춘다. DB write 0
      at('WRITE_SKIPPED', 'dry-run — create 하지 않는다', plan)
      continue
    }
    const w = await args.writer({
      input: t.input, text, dedupKey: plan.dedupKey,
      gates: g.gates, gateStatus: g.gateStatus, provenance,
    })
    if (!w.created) { at('WRITE_FAILED', w.reason, plan); continue }
    created += 1
    createdPosts.add(t.facts.postId)
    at('ENQUEUED', `${plan.status} 적재`, plan)
  }

  return { providerCalls, created, outcomes, stoppedReason: null, stoppedCode: null }
}
