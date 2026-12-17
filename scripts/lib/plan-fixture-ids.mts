/**
 * 검사 fixture 용 글 id — 대화 계획 크기가 원천 댓글 수와 같은 글을 찾는다.
 *
 * 계획 크기 = `threadSizeOf(글 id, 원천 수)` = max(원천 수, 글 id 로 뽑은 분포 값) · 상한 12 라, 같은 원천 수라도
 * 글 id 에 따라 계획이 커진다. 계획 대비 달성률의 경계를 재는 fixture 는 분포 뽑기가 원천 수를 넘지 않는 첫 id 를 써서
 * 분모를 원천 수로 고정한다. 계획을 손으로 만들지 않고 운영 함수로 찾는다(id 만 고른다).
 */
import { THREAD_PLAN_MAX } from '../../src/lib/persona-thread-target'
import { threadSizeOf } from '../../src/lib/persona-thread-plan'

/** `base` 가 맞으면 그대로, 아니면 `base-1`, `base-2` … 중 계획 = 원천 수(모름이면 1)인 첫 id */
export function postIdWithSourcePlan(base: string, source: number | null): string {
  const want = source === null || !Number.isFinite(source)
    ? 1
    : Math.min(THREAD_PLAN_MAX, Math.max(1, Math.round(source)))
  for (let j = 0; j < 100_000; j += 1) {
    const id = j === 0 ? base : `${base}-${j}`
    if (threadSizeOf(id, source) === want) return id
  }
  throw new Error(`계획 = 원천 수(${String(source)})인 글 id 를 찾지 못했다 — ${base}`)
}
