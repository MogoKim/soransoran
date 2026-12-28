/**
 * 타이포 역할 — S1 제목 체계 (정본 §12-3 · §12-9)
 *
 * 🔴 크기·굵기·행간을 한 이름으로 묶는다. 호출부는 값을 모른다.
 *    값을 바꿀 때는 이 파일만 고친다 — 화면마다 흩어진 클래스를 찾아다니지 않는다.
 *
 * 🔴 크기 클래스를 넣지 않는 것이 규칙의 일부다.
 *    본문(--text-body)을 그대로 상속해 글자 크기 3단계를 온전히 탄다(§12-4).
 *    text-lg 로 고정하면 그 제목만 축에서 한 칸 어긋난 채 커진다.
 *
 * 🔴 Tailwind fontSize alias 를 쓰지 않은 이유:
 *    fontSize alias 는 font-size + line-height 만 준다. 이 역할의 핵심은 **굵기**라
 *    `text-title-card font-semibold` 처럼 둘로 갈라져 역할이 절반만 이름을 갖는다.
 *    게다가 값이 text-base 와 같은 변수를 가리켜 토큰만 늘어난다.
 *    일반 유틸 문자열이므로 tailwind-merge 가 정상 인식해 cn() 안에서도 안전하다
 *    (text-meta 때와 달리 src/lib/utils.ts 등록이 필요 없다 — §12-7).
 */

/**
 * 목록 한 줄의 제목(`ui/list.tsx`) — 20px / w600 / lh1.5
 *
 * 🔴 w600 이다. w500 은 제목 아래 미리보기(w400)와 한 단계 차이뿐이라
 *    두 블록이 한 문단처럼 읽혔고(2026-09-04 시안 실측), w700 은 두 줄 제목에서 덩어리가 무거웠다.
 *    미리보기가 있는 목록과 없는 목록이 같은 값을 쓴다 — 화면마다 굵기를 가르지 않는다.
 */
export const TITLE_ROW = 'font-semibold leading-[1.5]'

/** 구역 제목(`ui/section-header.tsx`) */
export const TITLE_SECTION = 'font-bold'
