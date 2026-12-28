'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Chevron } from '@/components/ui/chevron'
import { FieldInput } from '@/components/ui/field'
import { TOUCH_MIN } from '@/lib/spacing'
import { buildListHref, type ListKeepParams } from '@/lib/list-query'

type PaginationProps = {
  currentPage: number
  totalPages: number
  /** 목록 주소. 예: '/community/free' · '/magazine' */
  basePath: string
  /**
   * 쪽을 옮겨도 따라가는 축. 게시판은 정렬, 매거진은 분류다.
   *
   * 🔴 함수가 아니라 **문자열 지도**를 받는다. 목록 화면은 서버 컴포넌트이고 이쪽은
   *    client 라 주소를 만드는 함수를 prop 으로 넘길 수 없다. 값만 넘기고 주소는
   *    여기서 `buildListHref` 로 만든다 — 규칙이 한 곳에 남는다.
   *
   * 🔴 무엇이 기본값인지는 이 컴포넌트가 모른다.
   *    `boardListKeep` · `magazineListKeep` 이 기본값 축을 이미 `undefined` 로 지워서 준다.
   */
  keep?: ListKeepParams
}

/**
 * 현재 페이지 둘레의 번호. 현재±1 로 **3개**, `[1, total]` 안으로 민다.
 *
 * 🔴 현재 페이지를 먼저 범위 안으로 클램프한다.
 *    우나어는 이것을 하지 않아 `/best?page=50`(총 6페이지)에서 창이 4·5·6 으로 잡히고
 *    현재 페이지가 그 안에 없어 **강조 표시가 통째로 사라졌다**(2026-09-21 실측).
 *    소란소란은 범위를 넘긴 요청을 404 로 막지만, 이 함수가 혼자서도 맞아야 한다 —
 *    호출부가 하나 늘어날 때 같은 구멍이 다시 열린다.
 */
function nearbyPages(current: number, total: number): number[] {
  const safeCurrent = Math.min(Math.max(current, 1), total)
  const start = Math.min(Math.max(safeCurrent - 1, 1), Math.max(1, total - 2))
  const pages: number[] = []
  for (let i = 0; i < 3 && start + i <= total; i += 1) pages.push(start + i)
  return pages
}

/** 묶음 이동 폭. 번호 3개를 건너뛰어 창이 겹치지 않고 다음 묶음으로 넘어간다. */
const BUNCH = 3

const ROW = 'flex flex-wrap items-center justify-center gap-[6px]'

/**
 * 게시판 목록 페이지 이동.
 *
 *   1줄  (이전) (맨앞) (다음)
 *   2줄  ‹묶음  현재±1 번호 3개  묶음›
 *   3줄  [현재 쪽 입력] 이동
 *
 * 🔴 불가능한 동작은 **숨긴다**. 흐린 버튼을 남기면 누를 수 있는 것처럼 보이고,
 *    눌러도 아무 일이 없으면 고장으로 읽힌다.
 *
 * 🔴 "맨뒤" 는 없다. 끝으로 가려면 쪽 번호를 직접 넣는다 —
 *    마지막 페이지를 찾는 일 자체가 드물다.
 *
 * 🔴 현재 페이지는 **링크가 아니다**(`<span>`). 지금 있는 자리로 가는 링크는
 *    스크린리더에서 "링크, 4 페이지" 로 읽혀 이동할 수 있는 것처럼 들린다.
 *
 * 🔴 `aria-current="page"` 는 **이 nav 안에 정확히 하나**다. 여기가 "쪽의 집합" 이라
 *    그 값을 쓸 자리다. 다른 nav(상단 메뉴·정렬 탭)가 자기 집합의 현재 항목을
 *    따로 표시하는 것은 충돌이 아니다 — 보조기술은 묶음 단위로 읽는다.
 *    검사: `npm run check:pagination` 이 이 파일에서 그 개수를 센다.
 *
 * ⚠️ 알려진 겹침 — FAB 과 오른쪽 끝 버튼.
 *    화면을 굴리다 이 줄이 뷰포트 맨 아래에 걸리는 순간, 고정 FAB(`bottom-6 right-5`·56px)이
 *    맨 오른쪽 버튼(보통 `›`)을 덮는다. 390px 실측: FAB x 314–370 · `›` x 293–345.
 *    쪽 이동 쪽에서는 풀 수 없다 — 가운데 정렬을 깨거나 FAB 동작을 바꿔야 하고,
 *    `FAB.tsx` 는 모든 화면 공유다. **이번 범위 밖의 별도 UX 과제로 남긴다.**
 *
 * 🔴 간격은 고정 px 다. rem 이면 글자를 키울 때 간격까지 함께 커져 줄이 넘친다.
 *    그래도 넘칠 수 있으므로 줄마다 `flex-wrap` 을 연다 —
 *    우나어는 `shrink-0` 고정이라 가장 큰 글자·360px 에서 실제로 4px 넘쳤다
 *    (2026-09-21 실측). 소란소란의 "크게"(24px)가 우나어의 가장 큰 단계와 같은 값이라
 *    한 단계만 올려도 같은 일이 난다.
 */
export default function Pagination({ currentPage, totalPages, basePath, keep }: PaginationProps) {
  const router = useRouter()
  const [jump, setJump] = useState(String(currentPage))

  // 페이지를 옮기면 입력칸도 지금 쪽을 가리켜야 한다.
  useEffect(() => {
    setJump(String(currentPage))
  }, [currentPage])

  if (totalPages <= 1) return null

  const hrefFor = (page: number) => buildListHref(basePath, { page, keep })

  const isFirst = currentPage <= 1
  const isLast = currentPage >= totalPages
  const pages = nearbyPages(currentPage, totalPages)
  const hasPrevBunch = pages[0] > 1
  const hasNextBunch = pages[pages.length - 1] < totalPages

  function handleJump(event: FormEvent) {
    event.preventDefault()
    const parsed = Number.parseInt(jump, 10)
    if (!Number.isFinite(parsed)) return
    router.push(hrefFor(Math.min(Math.max(parsed, 1), totalPages)))
  }

  return (
    <nav aria-label="페이지 이동" className="mt-12">
      <div className={ROW}>
        {!isFirst && (
          <Button variant="quiet" href={hrefFor(currentPage - 1)} rel="prev">
            이전
          </Button>
        )}

        {!isFirst && (
          <Button variant="quiet" href={hrefFor(1)} aria-label="맨 앞 페이지로">
            맨앞
          </Button>
        )}

        {!isLast && (
          <Button variant="quiet" href={hrefFor(currentPage + 1)} rel="next">
            다음
          </Button>
        )}
      </div>

      <div className={`mt-3.5 ${ROW}`}>
        {hasPrevBunch && (
          <Button variant="quiet" href={hrefFor(Math.max(1, currentPage - BUNCH))} aria-label="이전 페이지 묶음">
            <Chevron direction="left" />
          </Button>
        )}

        {pages.map((page) =>
          page === currentPage ? (
            /* 지금 쪽은 면이 아니라 글자로 — 누를 수 있는 번호만 면을 가진다 */
            <span
              key={page}
              aria-current="page"
              className={`inline-flex ${TOUCH_MIN} min-w-[52px] items-center justify-center px-2 font-bold text-brand-strong`}
            >
              {page}
            </span>
          ) : (
            <Button key={page} variant="quiet" href={hrefFor(page)} aria-label={`${page} 페이지`}>
              {page}
            </Button>
          ),
        )}

        {hasNextBunch && (
          <Button variant="quiet" href={hrefFor(Math.min(totalPages, currentPage + BUNCH))} aria-label="다음 페이지 묶음">
            <Chevron />
          </Button>
        )}
      </div>

      <form onSubmit={handleJump} className={`mt-3.5 ${ROW}`}>
        <div className="w-24">
          <FieldInput
            inputMode="numeric"
            pattern="[0-9]*"
            value={jump}
            onChange={(event) => setJump(event.target.value.replace(/[^0-9]/g, ''))}
            aria-label={`이동할 페이지 번호 (1부터 ${totalPages}). 현재 ${currentPage} 페이지`}
          />
        </div>
        <Button type="submit" variant="text">
          이동
        </Button>
      </form>
    </nav>
  )
}
