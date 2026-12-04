/**
 * 보드 정본 (SSoT) — 게시판을 더하거나 닫을 때 고칠 곳은 이 표 한 줄이다.
 *
 * IA 정본 (35+ 피벗 · 2026-12-01 · 설계 4판 A)
 *   30대 · 40대 · 50대+ · 뷰티/시술 · 연예/뉴스 = 게시판 (지금 글을 쓰는 곳 — writable)
 *   갱년기톡 · 자유게시판                       = 옛 게시판 (옛 글이 주소 그대로 산다 · 쓰기 닫힘 · 메뉴 없음)
 *   전체글 · 베스트                             = 모아보기 영역 (게시판 아님)
 *   매거진                                      = 콘텐츠 영역 (게시판 아님)
 *
 * 🔴 두 축을 섞지 않는다.
 *    isCommunity = 커뮤니티 글이 **사는** 곳(sitemap · 목록 쿼리 · 베스트 · 홈 후보 · 상세 라우트가 읽는다)
 *    writable    = 지금 글을 **쓸** 수 있는 곳(글쓰기 · FAB · 글쓰기 계측 · 운영 직접 작성 · 게시판 이동이 읽는다)
 *
 * 🔴 전환 스위치 `PIVOT_IA` 는 이 파일에만 있다. 다른 파일은 스위치를 읽지 않고 여기서 파생한 값만 쓴다.
 *    꺼짐 = 옛 메뉴(베스트 · 갱년기톡 · 자유게시판 · 매거진) · 옛 글쓰기 게시판(옛 둘) — 지금 운영 화면 그대로.
 *    켬   = 새 메뉴 · 새 글쓰기 게시판 다섯.
 *    전환 일주일 뒤 스위치 · 각 줄의 `legacy` 칸 · 아래 분기를 함께 지운다(설계 15절).
 */
import type { BoardSort } from '@/lib/list-query'

export type BoardType =
  | 'MENOPAUSE'
  | 'FREE'
  | 'MAGAZINE'
  | 'BEST'
  | 'ALL'
  | 'THIRTIES'
  | 'FORTIES'
  | 'FIFTIES_PLUS'
  | 'BEAUTY'
  | 'ENT'

/** 상단 메뉴 아이콘 종류 — 새 게시판의 아이콘 모양은 화면 작업(08)이 정한다. 그 전에는 있는 모양을 쓴다 · home 은 「홈」 칸 */
export type MenuIconName = 'heart' | 'chat' | 'book' | 'star' | 'home'

/**
 * 🔴 피벗 전환 스위치 — 빌드 시점 값이다(`NEXT_PUBLIC_*`). Preview 는 켬 · 운영은 전환 밤에 켠다.
 *    이 파일 밖에서 `NEXT_PUBLIC_PIVOT_IA` 를 읽지 않는다(check:board-registry 가 막는다).
 */
export const PIVOT_IA = process.env.NEXT_PUBLIC_PIVOT_IA === 'on'

export interface BoardMeta {
  type: BoardType
  slug: string
  label: string
  href: string
  /** 커뮤니티 글이 사는 곳인가 — 새 게시판 다섯 + 옛 게시판 둘 */
  isCommunity: boolean
  /** 전환 뒤(스위치 켬) 회원이 글을 쓰는 게시판인가 */
  writable: boolean
  /** 전환 뒤 상단 메뉴에 노출하는가 — 준비 중인 면을 내릴 때 여기서만 끈다 */
  showInMenu: boolean
  /** 🔴 전환 전(스위치 꺼짐) 값 — 지금 운영 화면. 전환 일주일 뒤 이 칸을 지운다 */
  legacy: { writable: boolean; showInMenu: boolean }
  icon: MenuIconName
  /** 보드 색 토큰명. 실제 hex 는 globals.css 에만 있다 (값 정본: brand spec §5) */
  iconBgVar: string
  iconStrokeVar: string
  /** 글자용. stroke 를 그대로 글자에 쓰면 배경 위 대비가 모자란다 */
  iconTextVar: string
  /** empty state 문구 */
  emptyTitle: string
  emptyBody: string
  emptyCta: string
}

/** 새 게시판의 빈 화면 문구 — 창업자 확정 문구를 받기 전의 꼴(지시서 03) */
const NEW_BOARD_EMPTY = {
  emptyTitle: '아직 글이 없어요',
  emptyBody: '첫 이야기를 남겨 보세요.',
  emptyCta: '글쓰기',
} as const

export const BOARD_REGISTRY = [
  {
    type: 'ALL',
    slug: 'all',
    label: '전체글',
    href: '/community/all',
    isCommunity: false,
    writable: false,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'star',
    iconBgVar: '--icon-all-bg',
    iconStrokeVar: '--icon-all-stroke',
    iconTextVar: '--icon-all-text',
    emptyTitle: '아직 모인 글이 없습니다',
    emptyBody: '글이 올라오면 여기에 모입니다.',
    emptyCta: '',
  },
  {
    type: 'THIRTIES',
    slug: '30s',
    label: '30대',
    href: '/community/30s',
    isCommunity: true,
    writable: true,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'chat',
    iconBgVar: '--icon-30s-bg',
    iconStrokeVar: '--icon-30s-stroke',
    iconTextVar: '--icon-30s-text',
    ...NEW_BOARD_EMPTY,
  },
  {
    type: 'FORTIES',
    slug: '40s',
    label: '40대',
    href: '/community/40s',
    isCommunity: true,
    writable: true,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'chat',
    iconBgVar: '--icon-40s-bg',
    iconStrokeVar: '--icon-40s-stroke',
    iconTextVar: '--icon-40s-text',
    ...NEW_BOARD_EMPTY,
  },
  {
    type: 'FIFTIES_PLUS',
    slug: '50plus',
    label: '50대+',
    href: '/community/50plus',
    isCommunity: true,
    writable: true,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'chat',
    iconBgVar: '--icon-50plus-bg',
    iconStrokeVar: '--icon-50plus-stroke',
    iconTextVar: '--icon-50plus-text',
    ...NEW_BOARD_EMPTY,
  },
  {
    type: 'BEAUTY',
    slug: 'beauty',
    label: '뷰티/시술',
    href: '/community/beauty',
    isCommunity: true,
    writable: true,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'heart',
    iconBgVar: '--icon-beauty-bg',
    iconStrokeVar: '--icon-beauty-stroke',
    iconTextVar: '--icon-beauty-text',
    ...NEW_BOARD_EMPTY,
  },
  {
    type: 'ENT',
    slug: 'ent',
    label: '연예/뉴스',
    href: '/community/ent',
    isCommunity: true,
    writable: true,
    showInMenu: true,
    legacy: { writable: false, showInMenu: false },
    icon: 'chat',
    iconBgVar: '--icon-ent-bg',
    iconStrokeVar: '--icon-ent-stroke',
    iconTextVar: '--icon-ent-text',
    ...NEW_BOARD_EMPTY,
  },
  {
    type: 'MENOPAUSE',
    slug: 'menopause',
    label: '갱년기톡',
    href: '/community/menopause',
    isCommunity: true,
    writable: false,
    showInMenu: false,
    legacy: { writable: true, showInMenu: true },
    icon: 'heart',
    iconBgVar: '--icon-meno-bg',
    iconStrokeVar: '--icon-meno-stroke',
    iconTextVar: '--icon-meno-text',
    emptyTitle: '여기서는 갱년기 이야기를 해도 됩니다',
    emptyBody: '증상도, 기분도, 사소한 것도 괜찮아요.',
    emptyCta: '이야기 남기기',
  },
  {
    type: 'FREE',
    slug: 'free',
    label: '자유게시판',
    href: '/community/free',
    isCommunity: true,
    writable: false,
    showInMenu: false,
    legacy: { writable: true, showInMenu: true },
    icon: 'chat',
    iconBgVar: '--icon-free-bg',
    iconStrokeVar: '--icon-free-stroke',
    iconTextVar: '--icon-free-text',
    emptyTitle: '무슨 이야기든 괜찮습니다',
    emptyBody: '잘 쓰지 않아도 됩니다.',
    emptyCta: '글쓰기',
  },
  {
    type: 'MAGAZINE',
    slug: 'magazine',
    label: '매거진',
    href: '/magazine',
    isCommunity: false,
    writable: false,
    showInMenu: true,
    legacy: { writable: false, showInMenu: true },
    icon: 'book',
    iconBgVar: '--icon-magazine-bg',
    iconStrokeVar: '--icon-magazine-stroke',
    iconTextVar: '--icon-magazine-text',
    emptyTitle: '아직 발행된 글이 없습니다',
    emptyBody: '차분히 읽을 만한 글을 준비하고 있습니다.',
    emptyCta: '',
  },
  {
    type: 'BEST',
    slug: 'best',
    label: '베스트',
    href: '/best',
    isCommunity: false,
    writable: false,
    // 전환 뒤에는 메뉴에서 빠지고 홈 「더보기」의 목적지로 남는다
    showInMenu: false,
    legacy: { writable: false, showInMenu: true },
    icon: 'star',
    iconBgVar: '--icon-best-bg',
    iconStrokeVar: '--icon-best-stroke',
    iconTextVar: '--icon-best-text',
    emptyTitle: '아직 모인 글이 없습니다',
    emptyBody: '글과 댓글이 쌓이면 여기에 모입니다.',
    emptyCta: '',
  },
] as const satisfies readonly BoardMeta[]

type Row = (typeof BOARD_REGISTRY)[number]

/**
 * 레지스트리에 실재하는 slug 만.
 *
 * 🔴 BoardMeta.slug 는 string 이라 그 타입으로는 아무 문자열이나 통과한다.
 *    주소·form·localStorage 에서 온 값이 응답이나 계측에 그대로 실리는 것을 막으려면
 *    "레지스트리에 있는 것" 이 타입이어야 한다. 여기서 파생시켜 두면
 *    보드를 추가·삭제할 때 이 타입이 따라 움직인다 — 손으로 적은 목록은 언젠가 어긋난다.
 */
export type BoardSlug = Row['slug']

/** 커뮤니티 글이 사는 보드의 메타 — 매거진 · 베스트 · 전체글은 여기 들어오지 않는다 */
type CommunityBoardMeta = Extract<Row, { isCommunity: true }>

/**
 * 🔴 술어(predicate)로 거른다. 그냥 filter 하면 결과 타입이 여전히 보드 전체의 합집합이라
 *    COMMUNITY_BOARDS[0].slug 가 'magazine' 일 수도 있는 타입이 된다.
 *
 * 글이 **사는** 곳이다 — 스위치와 무관하게 새 다섯 + 옛 둘. 쓰는 곳은 WRITABLE_BOARDS 다.
 */
export const COMMUNITY_BOARDS = BOARD_REGISTRY.filter(
  (b): b is CommunityBoardMeta => b.isCommunity,
)

/** 커뮤니티 글이 가질 수 있는 게시판 값 — 러너 · 발행 허용 목록 · 운영 검사가 읽는다(스위치와 무관) */
export type CommunityBoardType = CommunityBoardMeta['type']
export const COMMUNITY_BOARD_TYPES: readonly CommunityBoardType[] = COMMUNITY_BOARDS.map((b) => b.type)

/**
 * 커뮤니티 글이 사는 게시판인가 — 매거진(콘텐츠) · 베스트 · 전체글(모아보기)은 false. 스위치와 무관(새 다섯 + 옛 둘).
 * 🔴 「매거진 제외」 판정은 이 함수 하나로 한다 — 운영 댓글 · 운영 작성 게시판 · Persona 목소리가 같은 답을 낸다
 *    (게시판이 늘어도 세 곳이 갈라지지 않게).
 */
export function isCommunityBoardType(type: string): type is CommunityBoardType {
  return (COMMUNITY_BOARD_TYPES as readonly string[]).includes(type)
}

/** 스위치 어느 쪽에서든 글을 쓸 수 있는 보드의 메타 — 쓰는 자리의 좁은 타입 */
type WritableBoardMeta = Extract<Row, { writable: true } | { legacy: { writable: true } }>

/** 이 보드가 **지금**(스위치 상태에서) 글을 쓸 수 있는가 */
function isWritableNow(b: Row): b is WritableBoardMeta {
  return PIVOT_IA ? b.writable : b.legacy.writable
}

/**
 * 지금 글을 쓸 수 있는 게시판 — 스위치 꺼짐 = 갱년기톡 · 자유게시판 / 켬 = 새 다섯.
 * 글쓰기 select · FAB · 글쓰기 서버 검증 · 운영 직접 작성 · 게시판 이동이 이것 하나를 읽는다.
 */
export const WRITABLE_BOARDS = BOARD_REGISTRY.filter(isWritableNow)

/**
 * 글을 쓸 수 있는 게시판의 slug.
 *
 * 🔴 BoardSlug 를 쓰지 않는다. 그쪽은 magazine·best·all 까지 포함하는데,
 *    그 셋은 글쓰기 화면도 임시저장도 없어 write_* 계측에 올 수가 없다.
 *    넓은 타입을 그대로 쓰면 "올 수 없는 값" 이 타입상 통과해, 나중에 잘못 넘겨도
 *    컴파일이 잡아 주지 못한다. 좁은 자리에는 좁은 타입을 둔다.
 *    (타입은 스위치 양쪽의 합집합이다 — 스위치는 실행 값이라 타입이 갈라질 수 없다)
 */
export type WritableBoardSlug = WritableBoardMeta['slug']
export type WritableBoardType = WritableBoardMeta['type']

/** 런타임에서 지금 쓸 수 있는 게시판 slug 목록을 확인할 때 쓴다 (가드 스크립트 등) */
export const WRITABLE_BOARD_SLUGS: readonly WritableBoardSlug[] = WRITABLE_BOARDS.map((b) => b.slug)
export const WRITABLE_BOARD_TYPES: readonly WritableBoardType[] = WRITABLE_BOARDS.map((b) => b.type)

/** 지금 글을 쓸 수 있는 게시판의 slug 인가 — 옛 게시판 · 모아보기 · 매거진은 false */
export function isWritableBoardSlug(slug: string): slug is WritableBoardSlug {
  return (WRITABLE_BOARD_SLUGS as readonly string[]).includes(slug)
}

/** 지금 글을 쓸 수 있는 게시판 값인가 */
export function isWritableBoardType(type: string): type is WritableBoardType {
  return (WRITABLE_BOARD_TYPES as readonly string[]).includes(type)
}

/**
 * 상단 메뉴 표시 순서 — 등록 순서와 분리한다.
 *
 * 🔴 BOARD_REGISTRY 를 재정렬하지 않는다. 그 배열은 보드 정본이라
 *    getBoardByType·getBoardBySlug·COMMUNITY_BOARDS 가 함께 읽는다.
 *
 * 🔴 Record<BoardType, number> 로 둔다. 배열이면 새 보드를 넣고 여기 빠뜨려도
 *    조용히 맨 앞으로 가지만, Record 는 컴파일이 깨져 알려준다.
 *    한 줄로 두 스위치 상태를 다 맞춘다 — 꺼짐: 베스트 · 갱년기톡 · 자유게시판 · 매거진 /
 *    켬: 전체글 · 30대 · 40대 · 50대+ · 뷰티/시술 · 연예/뉴스 · 매거진.
 */
const MENU_ORDER: Record<BoardType, number> = {
  BEST: 0,
  ALL: 1,
  MENOPAUSE: 2,
  FREE: 3,
  THIRTIES: 4,
  FORTIES: 5,
  FIFTIES_PLUS: 6,
  BEAUTY: 7,
  ENT: 8,
  MAGAZINE: 9,
}

/**
 * 글쓰기에 게시판 없이 들어왔을 때(`/write` · `?board=` 가 쓸 수 없는 값) 미리 골라 둘 게시판.
 *
 * 🔴 켬 = 없음(사람이 고른다). 첫 게시판을 미리 고르면 30대 게시판에 40대 글이 쌓인다 —
 *    나이대 게시판은 고르는 일이 곧 "나는 이 또래다" 라는 말이라 화면이 대신 말하지 않는다.
 *    꺼짐 = 옛 첫 게시판(갱년기톡) — 지금 운영 화면 그대로. 전환 일주일 뒤 꺼짐 갈래를 지운다.
 */
export const WRITE_PRESELECTED_BOARD_SLUG: WritableBoardSlug | null = PIVOT_IA ? null : (WRITABLE_BOARDS[0]?.slug ?? null)

/**
 * 태그를 화면에 그리는가 — 목록 위 칩 · 카드 · 글 상세 · 글쓰기 칸. 켬만 그린다.
 * 🔴 꺼짐이면 태그 표 · 글 태그 행이 DB 에 먼저 들어와 있어도(05 의 넣기 · 옛 갱년기톡 #갱년기) 지금 운영 화면 그대로다.
 *    전환 일주일 뒤 이 값과 부르는 곳의 갈래를 지운다.
 */
export const SHOW_TAGS: boolean = PIVOT_IA

/**
 * 홈 「최근 새로 온 이웃」 — 거는 인사 수와 「더보기」 목적지(/neighbors).
 * 켬 = 5명 + 더보기(나머지는 /neighbors 가 받는다) / 꺼짐 = 6명 · 더보기 없음(지금 운영 화면).
 * 🔴 /neighbors 는 moreHref 가 있을 때만 열린다(꺼짐이면 404 — 메뉴에 없어도 주소로 열리면 색인될 수 있다).
 *    더 실으면 인사 목록이 홈의 주인공이 된다. 전환 일주일 뒤 꺼짐 갈래를 지운다.
 */
export const HOME_NEWCOMERS: { take: number; moreHref: string | null } = PIVOT_IA
  ? { take: 5, moreHref: '/neighbors' }
  : { take: 6, moreHref: null }

/**
 * "글 보러 가기" 처럼 게시판 하나를 고르지 않고 글을 둘러보게 보낼 곳(빈 화면의 버튼).
 * 켬 = 전체글 / 꺼짐 = 자유게시판(지금 운영 화면). 전환 일주일 뒤 꺼짐 갈래를 지운다.
 */
export const BROWSE_HREF: string = (
  PIVOT_IA ? BOARD_REGISTRY.find((b) => b.type === 'ALL') : BOARD_REGISTRY.find((b) => b.type === 'FREE')
)!.href

/** 노출 여부는 showInMenu(스위치 꺼짐이면 legacy.showInMenu)가, 순서는 MENU_ORDER 가 정한다. */
export const MENU_BOARDS = BOARD_REGISTRY.filter((b) => (PIVOT_IA ? b.showInMenu : b.legacy.showInMenu)).sort(
  (a, b) => MENU_ORDER[a.type] - MENU_ORDER[b.type],
)

/** 상단 메뉴 한 칸이 그리는 것 — 게시판 칸과 「홈」 칸이 같은 꼴이다 */
export type MenuCell = Pick<BoardMeta, 'label' | 'href' | 'icon' | 'iconBgVar' | 'iconStrokeVar' | 'iconTextVar'> & {
  key: string
}

/**
 * 🔴 켬에서 상단 메뉴 맨 앞에 「홈」 칸을 두는가(8칸) — 창업자 12-02 결정.
 *    창업자 폰 확인 뒤 7칸(로고 = 홈)으로 되돌릴 때는 이 값 하나만 false 로 바꾼다.
 *    꺼짐에는 닿지 않는다(옛 메뉴는 지금 운영 화면 그대로).
 */
const MENU_HOME_ON_PIVOT = true

/**
 * 「홈」 칸 — 게시판이 아니라 BOARD_REGISTRY 에 넣지 않는다(넣으면 getBoardBySlug · sitemap · 메뉴 판정이 홈을 게시판으로 읽는다).
 * 색은 보드 색이 아니라 브랜드 토큰이다 — 어느 방에도 속하지 않는 첫 화면이라 방 색을 빌리지 않는다.
 */
const HOME_MENU_CELL: MenuCell = {
  key: 'HOME',
  label: '홈',
  href: '/',
  icon: 'home',
  iconBgVar: '--surface-soft',
  iconStrokeVar: '--brand-strong',
  iconTextVar: '--brand-strong',
}

/** 상단 메뉴가 그리는 칸 — 켬: 홈 · 전체글 · 30대 · 40대 · 50대+ · 뷰티/시술 · 연예/뉴스 · 매거진 / 꺼짐: MENU_BOARDS 그대로 */
export const MENU_CELLS: readonly MenuCell[] = [
  ...(PIVOT_IA && MENU_HOME_ON_PIVOT ? [HOME_MENU_CELL] : []),
  ...MENU_BOARDS.map(({ type, label, href, icon, iconBgVar, iconStrokeVar, iconTextVar }) => ({
    key: type,
    label,
    href,
    icon,
    iconBgVar,
    iconStrokeVar,
    iconTextVar,
  })),
]

/**
 * 목록 정렬에서 고를 수 있는 것 — 켬 = 최신순만(「조회순」을 숨기고 탭 줄도 없다 · 창업자 12-02) / 꺼짐 = 최신순 · 조회순(지금 운영 화면).
 * 🔴 탭만 숨기지 않는다. `?sort=views` 로 들어와도 parseBoardSort 가 이 목록 밖 값을 최신순으로 읽는다 —
 *    탭이 없는 정렬이 주소로만 살아 있으면 canonical · 쪽 링크가 숨긴 정렬을 계속 퍼뜨린다.
 *    전환 일주일 뒤 꺼짐 갈래를 지운다.
 */
export const OPEN_BOARD_SORTS: readonly BoardSort[] = PIVOT_IA ? ['latest'] : ['latest', 'views']

/**
 * 전체글(/community/all)을 여는가 — 메뉴에 전체글 칸이 있을 때만(켬). 꺼짐이면 404.
 * 🔴 메뉴에 없는 모아보기를 주소로만 열어 두면 색인될 수 있다 — 여는 조건을 메뉴와 한 값에 묶는다.
 */
export const ALL_POSTS_OPEN: boolean = MENU_BOARDS.some((b) => b.type === 'ALL')

/** 보드 타입 → 메타. 홈처럼 여러 보드 글을 섞어 보여줄 때 쓴다. */
export function getBoardByType(type: BoardType): BoardMeta | undefined {
  return BOARD_REGISTRY.find((b) => b.type === type)
}

export function getBoardBySlug(slug: string): BoardMeta | undefined {
  return BOARD_REGISTRY.find((b) => b.slug === slug)
}
