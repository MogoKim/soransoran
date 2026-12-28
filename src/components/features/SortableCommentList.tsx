'use client'

import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { List } from '@/components/ui/list'

type Sort = 'oldest' | 'likes'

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
export default function SortableCommentList({
  items,
  showTabs,
}: {
  items: SortableCommentItem[]
  showTabs: boolean
}) {
  const [sort, setSort] = useState<Sort>('oldest')

  const sorted = useMemo(() => {
    if (sort === 'oldest') return items
    // sort 는 안정 정렬이라 공감 수가 같으면 등록순이 그대로 남는다
    return [...items].sort((a, b) => b.shownLikes - a.shownLikes)
  }, [items, sort])

  return (
    <>
      {showTabs ? (
        <div className="mt-3.5 flex items-center gap-2">
          <Button
            variant={sort === 'oldest' ? 'selected' : 'quiet'}
            onClick={() => setSort('oldest')}
            aria-pressed={sort === 'oldest'}
          >
            등록순
          </Button>
          <Button
            variant={sort === 'likes' ? 'selected' : 'quiet'}
            onClick={() => setSort('likes')}
            aria-pressed={sort === 'likes'}
          >
            공감순
          </Button>
        </div>
      ) : null}

      {/* CommentThread 가 <li> 를 그린다 — Fragment 로 감싸 <li> 가 목록의 직계로 남게 한다.
          한 겹이라도 끼면 목록이 사이에 긋는 구분선이 걸리지 않는다. */}
      <List>
        {sorted.map((item) => (
          <Fragment key={item.id}>{item.node}</Fragment>
        ))}
      </List>
    </>
  )
}
