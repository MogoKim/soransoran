/**
 * 목록 화면의 검색 색인 — 전체글 · 글 쓰는 게시판 · 태그 페이지는 **1쪽만** 색인한다(지시서 11 · 설계 4판 3절 · 13절).
 *
 * 🔴 1쪽 = 기본 정렬(최신순) · 태그 거르기 없음 · 1쪽. 그 밖(2쪽부터 · 조회순 · `?tag=`)은 noindex, follow —
 *    같은 글 묶음의 다른 순서 · 깊은 쪽은 검색에 낼 쪽이 아니고, follow 로 글까지 가는 길은 남긴다.
 * 🔴 옛 두 게시판(갱년기톡 · 자유게시판) 목록은 지금처럼 모든 쪽이 noindex — 쓰기가 닫힌 게시판이다.
 *    그래서 「쓰는 게시판」은 스위치로 갈리는 목록(WRITABLE_BOARDS)과 표의 속성(writable)을 **둘 다** 본다 —
 *    스위치 꺼짐이면 WRITABLE_BOARDS 가 옛 둘이라 그것만 보면 옛 목록이 색인된다.
 * 🔴 Micro Seed 원문 발췌는 목록 카드의 미리보기를 그리지 않는 것으로 막는다(post-visibility withListPreview).
 * 🔴 sitemap 의 목록 줄과 목록 화면의 robots 가 이 파일 하나를 읽는다 — 둘이 갈리면 sitemap 에 noindex 쪽이 실린다.
 */
import { WRITABLE_BOARDS, type BoardMeta } from '@/lib/board-registry'
import type { BoardSort } from '@/lib/list-query'

/** 1쪽을 색인하는 게시판 — 지금 글을 쓰는 새 게시판(스위치 켬일 때만 · 꺼짐이면 0) */
export const INDEXABLE_LIST_BOARDS: readonly BoardMeta[] = WRITABLE_BOARDS.filter((b) => b.writable)

export function isIndexableListBoard(board: BoardMeta): boolean {
  return INDEXABLE_LIST_BOARDS.some((b) => b.slug === board.slug)
}

/** 목록 한 쪽의 robots — `listIndexable` 은 이 목록(게시판 · 전체글 · 태그)이 색인 대상인가 */
export function listRobots(
  listIndexable: boolean,
  view: { page: number; sort: BoardSort; tag?: string },
): { index: boolean; follow: true } {
  const firstPage = view.page === 1 && view.sort === 'latest' && !view.tag
  return { index: listIndexable && firstPage, follow: true }
}
