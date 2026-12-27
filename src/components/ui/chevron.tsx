/**
 * 꺾쇠 — 「여기를 누르면 다른 곳으로 간다 · 돌아간다」 표시.
 *
 * 크기는 글자를 따라간다(1.1em) — 글자 크기 3단계에서 아이콘만 따로 놀지 않게.
 * 장식이다(aria-hidden). 뜻은 옆의 글자가 말한다.
 */
export function Chevron({ direction = 'right' }: { direction?: 'left' | 'right' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1.1em"
      height="1.1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden
    >
      <path d={direction === 'left' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} />
    </svg>
  )
}
