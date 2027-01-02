import { BLOCK_MEMBER_LABEL } from '@/components/features/BlockMemberForm'
import { TOUCH_MIN } from '@/lib/spacing'

/**
 * 행동 줄에서 떠오르는 두 메뉴 — 공유 갈래 · 더보기 시트의 내용. 무엇을 할지는 PostActionBar 가 정한다.
 *
 * 🔴 바탕에서 떠야 하는 것이라 테두리와 그림자를 갖는다(디자인 시스템 예외 「떠 있는 것」).
 *    그 예외가 행동 줄 전체로 번지지 않게 이 조각만 파일을 나눴다.
 */
export function ShareMenu({
  webShareReady,
  onKakaoShare,
  onWebShare,
  onCopyLink,
}: {
  webShareReady: boolean
  onKakaoShare: () => void
  onWebShare: () => void
  onCopyLink: () => void
}) {
  return (
    /* 🔴 카카오 브랜드 노랑을 칠하지 않는다. 색은 토큰에만 산다 —
          여기 리터럴을 두면 나중에 색을 바꿀 때 이 파일부터 놓친다. */
    <div
      role="menu"
      aria-label="공유 방법"
      className="absolute right-0 top-full z-50 mt-1 min-w-[200px] rounded-2xl border border-subtle bg-surface-card p-1 shadow-lg"
    >
      <button
        type="button"
        role="menuitem"
        onClick={onKakaoShare}
        className={`flex w-full ${TOUCH_MIN} items-center gap-3 rounded-lg px-3 text-sm text-content-primary transition-colors duration-150 hover:bg-surface-soft`}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="h-[22px] w-[22px] shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 4.2c-4.5 0-8.2 2.8-8.2 6.3 0 2.2 1.5 4.2 3.8 5.3l-.9 3.3 3.7-2.2c.5.1 1.1.1 1.6.1 4.5 0 8.2-2.8 8.2-6.5S16.5 4.2 12 4.2Z" />
        </svg>
        <span>카카오톡으로 공유</span>
      </button>

      {webShareReady ? (
        <button
          type="button"
          role="menuitem"
          onClick={onWebShare}
          className={`flex w-full ${TOUCH_MIN} items-center gap-3 rounded-lg px-3 text-sm text-content-primary transition-colors duration-150 hover:bg-surface-soft`}
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="h-[22px] w-[22px] shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" />
            <path d="M12 15V3.8" />
            <path d="M8.2 7.6 12 3.8l3.8 3.8" />
          </svg>
          <span>다른 앱으로 공유</span>
        </button>
      ) : null}

      <button
        type="button"
        role="menuitem"
        onClick={onCopyLink}
        className={`flex w-full ${TOUCH_MIN} items-center gap-3 rounded-lg px-3 text-sm text-content-primary transition-colors duration-150 hover:bg-surface-soft`}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="h-[22px] w-[22px] shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1.2 1.2" />
          <path d="M13.5 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1.2-1.2" />
        </svg>
        <span>링크 복사</span>
      </button>
    </div>
  )
}

export function MoreMenu({
  scrapped,
  onScrap,
  onBlock,
  onReport,
}: {
  scrapped: boolean
  onScrap: () => void
  /** 내 글이면 없다 — 나를 안 볼 수는 없다 */
  onBlock?: () => void
  onReport: () => void
}) {
  return (
    <div className="flex flex-col [&>button+button]:border-t [&>button+button]:border-subtle">
      <button
        type="button"
        onClick={onScrap}
        aria-pressed={scrapped}
        className={`flex ${TOUCH_MIN} items-center gap-3 text-content-primary transition-colors duration-150 hover:text-brand-strong`}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="h-[22px] w-[22px] shrink-0"
          fill={scrapped ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6.5 4h11a1 1 0 0 1 1 1v15l-6.5-4-6.5 4V5a1 1 0 0 1 1-1Z" />
        </svg>
        <span>{scrapped ? '스크랩 해제' : '스크랩'}</span>
      </button>

      {onBlock ? (
        <button
          type="button"
          onClick={onBlock}
          className={`flex ${TOUCH_MIN} items-center gap-3 text-content-primary transition-colors duration-150 hover:text-brand-strong`}
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="h-[22px] w-[22px] shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3.5 12S6.6 6.5 12 6.5 20.5 12 20.5 12 17.4 17.5 12 17.5 3.5 12 3.5 12Z" />
            <path d="M5 19.5 19 4.5" />
          </svg>
          <span>{BLOCK_MEMBER_LABEL}</span>
        </button>
      ) : null}

      <button
        type="button"
        onClick={onReport}
        className={`flex ${TOUCH_MIN} items-center gap-3 text-state-danger transition-opacity duration-150 hover:opacity-80`}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="h-[22px] w-[22px] shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M5 21V4h9l-.8 3.2H19l-1 4.4H5" />
        </svg>
        <span>신고</span>
      </button>
    </div>
  )
}
