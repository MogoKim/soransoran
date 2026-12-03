'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import MenuIcon from '@/components/icons/MenuIcon'
import { MENU_CELLS } from '@/lib/board-registry'

/**
 * 게시판 상세(/community/menopause/{id})에서도 그 게시판이 켜져 있어야 한다.
 * 「홈」 칸(`/`)은 첫 화면에서만 켠다 — 접두어로 재면 모든 주소가 홈이 된다.
 */
function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/'
  return pathname === href || pathname.startsWith(`${href}/`)
}

/**
 * @param activeHref 주소만으로는 어느 방인지 알 수 없는 화면이 알려 주는 방 — 새 글 상세(`/post/글번호`)는
 *   주소에 게시판이 없어, 글이 사는 게시판을 화면(PostDetailScreen)이 넘긴다. 없으면 주소로 판정한다.
 */

/**
 * 상단 메뉴 행 — 하단 탭바를 쓰지 않는다.
 * 그리는 칸은 board-registry 의 MENU_CELLS 가 정한다(게시판 칸은 showInMenu · 켬의 맨 앞 「홈」 칸).
 *
 * 색은 board-registry 가 정하고 이 파일은 읽기만 한다.
 * 보드가 늘어도 여기에 조건문이 붙지 않아야 한다.
 */
export default function IconMenu({ activeHref }: { activeHref?: string }) {
  const pathname = usePathname()
  const current = activeHref ?? pathname
  const scrollerRef = useRef<HTMLDivElement>(null)
  // 오른쪽에 가려진 칸이 남았는가 — 남았으면 끝을 흐려 "더 있다" 를 보인다
  const [moreRight, setMoreRight] = useState(false)

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const measure = () => setMoreRight(scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1)
    measure()
    scroller.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      scroller.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [])

  /* 🔴 지금 칸이 화면 밖이면 보이게 민다 — 뒤쪽 게시판에 들어왔는데 메뉴가 앞쪽에 멈춰 있으면
        어느 방인지 메뉴가 말하지 못한다. 세로로는 움직이지 않게 scrollLeft 만 바꾼다. */
  useEffect(() => {
    const scroller = scrollerRef.current
    const cell = scroller?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!scroller || !cell) return
    const left = cell.offsetLeft
    const right = left + cell.offsetWidth
    if (left < scroller.scrollLeft || right > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollLeft = left - (scroller.clientWidth - cell.offsetWidth) / 2
    }
  }, [current])

  return (
    /* 🔴 헤더와 함께 고정된다.
          이전에는 헤더만 sticky 라 스크롤을 조금만 내려도 게시판 네 칸이 화면 밖으로
          사라졌다. 목록을 읽다가 다른 방으로 건너가려면 맨 위까지 되올라가야 했다 —
          이 서비스에서 방 사이 이동은 부가 기능이 아니라 주 동선이다.

          top-16 = 헤더 h-16(64px). 헤더 높이를 바꾸면 이 값도 같이 바꾼다.

          🔴 z 는 헤더(z-50)보다 낮아야 한다.
             헤더 안의 글자크기 팝오버가 헤더 아래로 펼쳐지는데,
             메뉴가 헤더와 같거나 높으면 그 팝오버를 덮는다. */
    <nav
      aria-label="주요 메뉴"
      className="sticky top-16 z-40 border-b border-subtle bg-surface-card"
    >
      {/* 🔴 스크롤바를 숨긴다.
          항목이 좁은 화면을 넘기면(게시판이 많을 때 · "크게" 단계에서 아이콘 64px + 라벨 22px)
          스크롤바가 라벨 위에 겹쳐 글자를 가린다. 스크롤은 남기고 막대만 숨긴다.

          🔴 목록 폭은 "화면 폭과 내용 폭 중 큰 것"(w-max min-w-full)이다.
             들어가면 지금처럼 고르게 벌어지고(justify-around), 넘치면 왼쪽부터 붙어 스크롤된다.
             넘칠 때 justify-around 를 그대로 두면 첫 칸이 왼쪽 밖으로 밀려 스크롤로도 닿지 않는다. */}
      <div className="relative mx-auto max-w-3xl">
        <div ref={scrollerRef} className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <ul className="flex w-max min-w-full list-none justify-around gap-1.5 p-0 px-2">
            {MENU_CELLS.map((board) => {
              const active = isActive(current, board.href)
              return (
                <li key={board.key}>
                  <Link
                    href={board.href}
                    aria-current={active ? 'page' : undefined}
                    className="relative flex min-h-[72px] min-w-[76px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 pb-2 pt-1.5 no-underline transition duration-150 hover:bg-surface-page active:scale-95"
                  >
                    <span
                      className="flex items-center justify-center rounded-2xl"
                      style={{
                        width: 'var(--icon-box)',
                        height: 'var(--icon-box)',
                        backgroundColor: `var(${board.iconBgVar})`,
                        color: `var(${board.iconStrokeVar})`,
                        ...(active
                          ? { outline: `2px solid var(${board.iconStrokeVar})`, outlineOffset: '1px' }
                          : {}),
                      }}
                    >
                      <MenuIcon name={board.icon} />
                    </span>
                    {/* 🔴 라벨은 caption 축에 둔다. sm 축에 두면 "크게" 에서 22px 이 되어
                        76px 로 잡아둔 칸을 밀어내고, 카테고리 행만 유독 뚱뚱해진다. */}
                    <span
                      className={`break-keep text-center text-xs leading-tight ${active ? 'font-bold' : 'text-content-muted'}`}
                      style={active ? { color: `var(${board.iconTextVar})` } : undefined}
                    >
                      {board.label}
                    </span>
                    {/* 활성 표시는 그 보드의 색으로 한다 — 전 메뉴가 같은 브랜드색이면 어디 있는지가 흐려진다 */}
                    {active ? (
                      <span
                        aria-hidden
                        className="absolute bottom-0 h-0.5 w-6 rounded-full"
                        style={{ backgroundColor: `var(${board.iconStrokeVar})` }}
                      />
                    ) : null}
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
        {/* 오른쪽 끝 흐림 — 가려진 칸이 남았을 때만. 누름은 아래 칸으로 지나간다 */}
        {moreRight ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-surface-card to-transparent"
          />
        ) : null}
      </div>
    </nav>
  )
}
