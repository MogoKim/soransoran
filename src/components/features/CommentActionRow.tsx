import type { ReactNode } from 'react'

/**
 * 댓글 하나 아래의 행동 한 줄 — 왼쪽은 누구나 하는 것(공감 · 답글), 오른쪽 끝은 이 댓글을 다루는 것(수정 · 삭제 · 신고 · 안 보기).
 *
 * 🔴 읽는 것이 주인공이라 버튼은 전부 면 없는 `Button text` 다.
 * 🔴 글자를 키워 한 줄에 안 들어가면 오른쪽 묶음이 통째로 다음 줄 오른쪽으로 간다.
 * 양 끝 버튼의 글자가 본문 좌우 선에 맞도록 버튼 안 여백(8px)만큼 바깥으로 뺀다 — 여기 한 곳에서만.
 * 버튼이 폼으로 펴지면(신고 · 안 보기 · 삭제 확인 · 비회원 댓글 수정) 그 묶음은 본문 폭을 다 쓴다.
 */
export default function CommentActionRow({ children, manage }: { children: ReactNode; manage?: ReactNode }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-1 [&>:first-child]:-ml-2">
      {children}
      {manage ? (
        <div className="-mr-2 ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1 has-[form]:mr-0 has-[form]:w-full">
          {manage}
        </div>
      ) : null}
    </div>
  )
}
