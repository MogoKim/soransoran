'use client'

import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { List } from '@/components/ui/list'

type Sort = 'oldest' | 'likes'

const SORTS: { value: Sort; label: string }[] = [
  { value: 'oldest', label: '등록순' },
  { value: 'likes', label: '공감순' },
]

const SortContext = createContext<{ sort: Sort; setSort: (sort: Sort) => void } | null>(null)

function useCommentSort() {
  const ctx = useContext(SortContext)
  if (!ctx) throw new Error('CommentSortProvider 안에서만 쓸 수 있다')
  return ctx
}

/** 고르는 버튼은 제목 줄에, 바뀌는 목록은 그 아래에 있다 — 둘이 같은 정렬을 보게 묶는다. 감싸는 DOM 은 없다. */
export function CommentSortProvider({ children }: { children: ReactNode }) {
  const [sort, setSort] = useState<Sort>('oldest')
  const value = useMemo(() => ({ sort, setSort }), [sort])
  return <SortContext.Provider value={value}>{children}</SortContext.Provider>
}

/** 정렬 고르기 — 보는 방식이라 면 없는 글자다. 자리는 구역 제목 오른쪽 끝(`SectionHeader action`). */
export function CommentSortTabs() {
  const { sort, setSort } = useCommentSort()
  return SORTS.map(({ value, label }) => (
    <Button key={value} variant="text" onClick={() => setSort(value)} aria-pressed={sort === value}>
      {label}
    </Button>
  ))
}

export type SortableCommentItem = {
  id: string
  /** 보이는 공감 — 화면에 그린 숫자와 같은 값(CommentSection 이 계산). 공감순은 이 값으로 선다 */
  shownLikes: number
  /** 서버가 이미 그려 놓은 댓글 한 줄. 여기서는 순서만 바꾼다. */
  node: ReactNode
}

/**
 * 🔴 서버가 그린 댓글을 받아 순서만 바꾼다. 여기서 다시 그리지 않는다 —
 *    CommentItem 을 client 로 끌어오면 이름·시간·배지까지 브라우저로 따라온다.
 *    정렬은 이미 받아 둔 배열 안에서 끝나므로 DB 를 다시 읽지 않는다.
 */
export default function SortableCommentList({ items }: { items: SortableCommentItem[] }) {
  const { sort } = useCommentSort()

  const sorted = useMemo(() => {
    if (sort === 'oldest') return items
    // sort 는 안정 정렬이라 공감 수가 같으면 등록순이 그대로 남는다
    return [...items].sort((a, b) => b.shownLikes - a.shownLikes)
  }, [items, sort])

  // CommentThread 가 <li> 를 그린다 — Fragment 로 감싸 <li> 가 목록의 직계로 남게 한다.
  // 한 겹이라도 끼면 목록이 사이에 긋는 구분선이 걸리지 않는다.
  return (
    <List>
      {sorted.map((item) => (
        <Fragment key={item.id}>{item.node}</Fragment>
      ))}
    </List>
  )
}
