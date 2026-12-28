import type { BoardMeta } from '@/lib/board-registry'

/**
 * 목록 화면의 <h1> — /magazine · /community/[boardSlug] · /best 가 같이 쓴다.
 *
 * 🔴 세 곳이 각자 <h1> 을 들고 있으면 한 곳만 고쳐지고 나머지가 남는다.
 * 🔴 이름은 board-registry 가 정한다. 색 아이콘은 상단 메뉴(IconMenu)만 그린다.
 */
type ListHeaderProps = {
  board: BoardMeta
  /**
   * 제목을 눈에서만 감춘다 (기본 false).
   *
   * 🔴 감추는 것이지 지우는 것이 아니다.
   *    <h1> 과 그 텍스트는 그대로 남아 문서 구조와 스크린리더 낭독이 유지된다.
   *
   * 🔴 왜 필요한가 — 조작 줄이 있는 화면에서 제목이 중복이다.
   *    상단 아이콘 메뉴가 이미 어느 방인지 색·라벨·활성 표시로 말하고 있는데,
   *    바로 아래에 같은 이름을 다시 크게 쓰면 첫 글이 그만큼 아래로 밀린다.
   *
   *    갈리는 기준은 "조작 줄이 있느냐" 다 — 있으면 제목까지 두 겹이 된다.
   *      베스트  조작 줄 없음              → 제목을 보인다 (visuallyHidden 기본값)
   *      매거진  클러스터 필터 칩 68px      → 감춘다
   *      게시판  정렬 nav 52px             → 감춘다
   *
   * 🔴 전역으로 감추지 않는 이유가 이것이다.
   *    이 컴포넌트를 세 화면이 같이 쓰므로, 감출지는 부르는 쪽이 정한다.
   */
  visuallyHidden?: boolean
}

export default function ListHeader({ board, visuallyHidden = false }: ListHeaderProps) {
  return (
    <h1 className={visuallyHidden ? 'sr-only' : 'break-keep py-6 text-xl font-bold text-content-primary'}>
      {board.label}
    </h1>
  )
}
