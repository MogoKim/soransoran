/**
 * 검사 fixture 용 글 id — 대화 계획 크기가 n 인 글을 찾는다.
 *
 * 계획 크기 = `threadSizeOf(글 id, 원천 수)` 는 글 id 로 분포에서 뽑은 값이라(원천 수의 크기를 따르지 않는다 · 모르면 1) 같은 원천 수라도
 * 글 id 마다 계획이 다르다. 계획 대비 달성률의 경계를 재는 fixture 는 계획 크기가 n 인 첫 id 를 써서 분모를 n 으로 고정한다.
 * 계획을 손으로 만들지 않고 운영 함수로 찾는다(id 만 고른다).
 */
import { THREAD_PLAN_MAX } from '../../src/lib/persona-thread-target'
import { threadSizeOf } from '../../src/lib/persona-thread-plan'

/**
 * `base` 가 맞으면 그대로, 아니면 `base-1`, `base-2` … 중 계획 크기가 `size`(1~12 로 자름 · null 이면 1)인 첫 id.
 * 원천 수는 `size` 를 그대로 넘긴다 — fixture 의 원천 관측과 계획 크기가 같은 수로 보이게 둔다(크기는 원천 수를 따르지 않는다).
 */
export function postIdWithPlanSize(base: string, size: number | null): string {
  const want = size === null || !Number.isFinite(size)
    ? 1
    : Math.min(THREAD_PLAN_MAX, Math.max(1, Math.round(size)))
  for (let j = 0; j < 100_000; j += 1) {
    const id = j === 0 ? base : `${base}-${j}`
    if (threadSizeOf(id, size) === want) return id
  }
  throw new Error(`계획 크기 ${String(size)} 인 글 id 를 찾지 못했다 — ${base}`)
}
