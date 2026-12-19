/**
 * **그 글 원천의 댓글 수 판독** — 🔴 순수 함수와 조회 모양 상수뿐. DB · 시계 · 네트워크 0 (2026-12-11 리듬 P1 · 옛 `persona-thread-hot`)
 *
 * 글당 Persona 댓글 수는 실제 최종 댓글 수 분포에서 뽑은 값이다(`threadSizeOf` · `persona-thread-plan`). 크기는 원천 수의 크기를 따르지 않는다 —
 * 원천 수를 모르는 글만 1 이다. 이 파일은 "원천에서 몇 개 달렸나" 하나만 읽는다.
 * 값은 큐 행에 **적재 때 이미 저장된** 원문 증거(`gateResults.sourceEvidence` · `source-slot-release` 의 `parseEvidence` 가 검증)다 —
 * 새 칸을 더하지 않는다. 원천 상대 위치(`commentsPct`) 문턱은 두지 않는다.
 *
 * 🔴 **고객 번들에 들어가지 않는 파일이다.** 원천 판독기(`source-slot-release`)가 `node:crypto` 를 쓰므로
 *    고객·운영 화면이 읽는 숫자 파일(`persona-thread-target` · import 0)에 두지 않았다.
 *    `import 'server-only'` 는 쓰지 않는다 — 댓글 러너는 `npx tsx` 로 돌고 그 표식 패키지를 풀지 못한다(러너가 import 에서 죽는다).
 *    대신 `persona-comment-followup-check` 가 `src/app` · `src/components` 의 어떤 파일도 이 파일을 import 하지 않는지 잰다.
 *
 * 🔴 **세 곳이 같은 조회 · 같은 판독을 쓴다** — 추가 댓글 러너(생성 판정) · 발행 트랜잭션(재판정) · 단계 증거(재기만).
 *    러너와 트랜잭션이 다르게 읽으면 트랜잭션이 다른 크기에서 STOP 해 이미 돈을 쓴 댓글이 닫힌다(`persona-thread-source-check` ④).
 */
import { readSourceEvidence } from './source-slot-release'

/**
 * 🔴 **조회 모양 — 그 글을 낸 원글 큐 행(공개됨)의 원천 증거.** 러너와 발행 트랜잭션이 이 두 상수로 같은 행을 읽는다
 *    (단계 증거는 같은 칸을 넓은 조회에 펼쳐 PUBLISHED 행만 쓴다). `createdPostId` 는 unique 라 글당 많아야 한 행이다.
 *    큐 행이 없는 글(사람이 직접 쓴 Persona 글)은 원천 수를 모른다 → 첫 댓글만.
 */
export const THREAD_SOURCE_QUEUE_SELECT = { createdPostId: true, gateResults: true } as const
export const threadSourceQueueWhereOf = (postIds: readonly string[]) => ({ createdPostId: { in: [...postIds] }, status: 'PUBLISHED' as const })

/**
 * 🔴 **그 글 원천의 댓글 수 — 적재 때까지 본 가장 큰 값.** 모르면 null(지어내지 않는다).
 *    · 반복 관측(`observations[].comments`) 중 null 이 아닌 값의 최댓값
 *    · 없으면 목록 회차 관측(`response.comments`)
 *    · 둘 다 null(관측 실패 · `sourceCommentCountRead=false`) · 증거 없음 · 손상된 기록 → null
 *    🔴 조회수(`views`)나 상대 위치(`commentsPct`)로 대신하지 않는다 — 이 판독은 원천 댓글 수만 본다.
 */
export function sourceCommentCountOf(gateResults: unknown): number | null {
  const read = readSourceEvidence(gateResults)
  if (!read.ok) return null
  const seen = read.record.observations.map((o) => o.comments).filter((c): c is number => c !== null)
  if (seen.length > 0) return Math.max(...seen)
  return read.record.response?.comments ?? null
}

/** 조회한 큐 행 → 글 id 별 원천 기록(gateResults). 같은 글에 행이 둘 이상이면(unique 가 깨진 모양) 그 글은 모름 → 원천 수 null */
export function threadSourceByPost(rows: readonly { createdPostId: string | null; gateResults: unknown }[]): ReadonlyMap<string, unknown> {
  const seen = new Map<string, unknown>()
  const dup = new Set<string>()
  for (const r of rows) {
    if (r.createdPostId === null) continue
    if (seen.has(r.createdPostId)) dup.add(r.createdPostId)
    seen.set(r.createdPostId, r.gateResults)
  }
  for (const id of dup) seen.set(id, null)
  return seen
}
