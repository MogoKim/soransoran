# 디자인 시스템 — 부품과 조립법

> **as-of 2026-12-28 (B)**: 글 상세 · 댓글 · 글쓰기 · 마이 · 로그인 · 온보딩 · 안내와 약관 · 오류 화면이 부품으로 조립돼 있다. **홈과 목록은 창업자 결정으로 색이 있는 자기 모양을 지킨다** — 아래 「남은 자리」.

이 문서는 **모양 층**의 정본이다 — 「이 자리는 어떤 부품인가」를 정한다.
색 · 글자 크기의 **값**은 [`soransoran-brand-design-spec.md`](./soransoran-brand-design-spec.md) 가 정하고, 값이 어긋나면 그쪽이 맞다.
운영 콘솔(`.admin-shell`)은 다루지 않는다.

## 원칙 6

1. **바탕은 흰색 하나.** 테두리 카드를 쓰지 않는다.
2. **선은 한 종류.** 옅은 선 1px 을 **사이**에만 긋는다. 둘레에 두르는 것은 실제 입력칸 · 떠 있는 것 · 위험 버튼뿐이다.
3. **면은 조용한 회색 하나**(`surface-page`). 옅은 주황 면(`surface-soft`)은 켜진 상태와 되돌릴 수 없는 일의 확인에 쓴다(홈 · 목록의 배지 · 인사 · 가입 카드는 4 의 결정대로).
4. **주황은 행동에 먼저.** 대표 버튼 · 눌린 공감 · 문장 속 링크 · 로고. **홈 · 목록은 색을 쓴다** — 주황 순번 · 게시판 색 배지 · 구역 색 아이콘(창업자 결정 2026-12-28: 색을 빼면 밋밋하다). 차분함은 색을 빼서가 아니라 면 · 버튼 · 선을 줄여서 만든다.
5. **위계는 굵기와 크기로 먼저.** 읽고 쓰는 화면에서는 아이콘 · 배지 · 기울임으로 만들지 않는다. 홈 · 목록의 순번 · 배지 · 아이콘은 4 의 결정대로 둔다.
6. **반경은 셋 중 하나.** 누르는 것과 면 `rounded-lg`(12) · 알약 `rounded-full` · 떠 있는 것 `rounded-2xl`. 칩만 작아서 `rounded-sm`(8)이다.

## 부품 10 — `src/components/ui/`

| 파일 | 컴포넌트 | 갈래 | 언제 |
|---|---|---|---|
| `button.tsx` | `Button` | `primary` · `quiet` · `selected` · `danger` · `text` + `block` | 누르는 것. `href` 를 주면 링크가 된다(`text` 제외). `text` 는 조용한 행동 — 면 없이 글자색만 반응하고 켜짐은 글자색 · 굵기다. 폼 제출은 `ActionButton` |
| `text-link.tsx` | `TextLink` | `inline` · `standalone` | 문장 속 링크. 혼자 서면 `standalone`(52px) |
| `nav-row.tsx` | `NavRow` | `plain` · `twoLine` · `back` | 다른 곳으로 가는 한 줄 · 돌아가기 |
| `section-header.tsx` | `SectionHeader` | `count` · `sub` · `more` · `action` | 구역 제목 `<h2>`. `more` 는 목록이 한 화면보다 길 때만. `action` 은 그 구역을 보는 방식(정렬) — `Button text` 를 오른쪽 끝에 |
| `list.tsx` | `List` · `ListRow` | `excerpt` · `thumb` · `note` · `titleAs` | 이어읽기 · 연관 매거진 · 내 글 목록. 홈 · 게시판 목록은 자기 줄(`PostListItem` · `PostCard` · `MagazineCard`)을 쓴다 |
| `meta-line.tsx` | `MetaLine` | `lead` | 「40대 · 댓글 17 · 조회 357」. 숫자 계산과 0 을 뺄지는 호출부 몫 |
| `quiet-box.tsx` | `QuietBox` | `flag` · `media` · `notice` · `empty` · `confirm` | 따로 떼어 보일 묶음. `confirm` 은 삭제 · 신고 확인만 |
| `chip.tsx` | `Chip` | `static` · `link` · `selectable` | 태그 · 고르는 칩. 더 고를 수 없으면 `disabled` |
| `field.tsx` | `Field` · `FieldInput` · `FieldTextarea` · `FieldSelect` · `FieldPrompt` | `box` · `underline` | 입력. `underline` 은 글 제목(쓰기 · 고치기). 오류는 `aria-invalid` 만 주면 선이 붉어진다. `FieldPrompt` 는 입력처럼 생긴 **누르는 것** |
| `choice.tsx` | `ChoiceCheck` · `ChoiceSwitch` | — | 동의 체크 · 바로 바뀌는 설정 |

- 모양은 부품이 정한다. `className` 은 **바깥 여백(`mt-*`)** 에만 쓴다 — 겹치는 클래스를 넘겨도 부품 쪽이 이긴다.
- 이 층보다 먼저 있던 공용 부품 둘도 같은 대우다: `ActionButton.tsx`(폼 제출) · `list-header.tsx`(목록 화면 `<h1>`).
- 꺾쇠는 `chevron.tsx` 하나를 쓴다. 제목 역할 상수는 `src/lib/typography.ts` 의 `TITLE_ROW` · `TITLE_SECTION` 이다(홈 · 목록 줄은 `TITLE_RANKED` · `TITLE_CARD`).

## 조립법 8

| | 자리 | 순서 |
|---|---|---|
| A | 화면 뼈대 | `PageShell` → `<main>` `max-w-3xl` · 좌우 20px · 구역 사이 48px · 제목과 내용 사이 14px |
| B | 목록 + 꼬리 | `SectionHeader` → `List` → `NavRow` 하나 → (있으면) `QuietBox media` 하나. 긴 목록은 꼬리 대신 `more` |
| C | 글 상세 | `NavRow back` → `<h1>` → `MetaLine lead` → 본문 → `Chip` 줄 → 행동 줄(왼쪽 공감만 `quiet`/`selected`, 오른쪽 끝 공유 · 더보기는 `text`) → 댓글(D) → 이어읽기(B) → 끝맺음(E) |
| D | 댓글 | `SectionHeader count` + `action`(등록순 · 공감순) → `QuietBox flag` → 댓글(`MetaLine lead` + 본문 + `Button text` 한 줄: 왼쪽 공감 · 답글, 오른쪽 끝 수정 · 삭제 · 신고 · 이 회원 글 안 보기) → `FieldPrompt` → `FieldTextarea` + `ActionButton`. 삭제 · 신고 확인은 `QuietBox confirm` |
| E | 끝맺음 · 빈 상태 | 끝맺음은 캡션 한 줄 + `Button primary block`. 빈 상태는 `QuietBox empty` 안에 제목 · 한 줄 · `Button`. 내 화면은 `QuietBox notice` + `TextLink`. 대표 버튼은 되도록 한 화면에 하나 |
| F | 목록 화면 | 부품 조립 대상이 아니다. `BoardListScreen` · `MagazineList` · `Pagination` 이 정한 지금 모양을 지킨다. 비었을 때만 `EmptyState`(E) |
| G | 폼 | `Field`(라벨 · 입력 · 오류) → `Choice*` → 맨 아래 `ActionButton` |
| H | 읽는 문서 | `<h1>` → `SectionHeader` → 문단 → `TextLink` |

## 남은 자리 45

숫자의 단일 원천은 `scripts/design-system-baseline.json` 이다.

| 묶음 | 자리 | 왜 |
|---|---|---|
| 홈 · 목록 · 매거진 목록 · 새 이웃 · 쪽 번호 (13파일) | 41 | 창업자 결정(2026-12-28) — 순번 · 색 배지 · 아이콘 · 매거진 레일이 있는 지금 모양을 지킨다. 부품으로 바꾸려면 화면을 먼저 보이고 확인받는다 |
| `magazine/[slug]/page.tsx` | 1 | 대표 이미지의 모서리 |
| `CommentItem.tsx` | 1 | 이동해 온 댓글을 잠시 켜는 면 |
| `PostActionBar.tsx` | 1 | 글과 댓글 사이를 가르는 행동 줄의 위아래 선 |
| `ReplyTargetLink.tsx` | 1 | 폭을 재어 이름을 줄이는 답글 대상 버튼 |

## 예외 — 부품으로 만들지 않는 것

파일 목록은 **`scripts/check-design-system.mjs` 의 `EXCEPTIONS` 가 단일 원천**이다. 여기는 묶음과 이유만 적는다.

| 묶음 | 왜 |
|---|---|
| 뼈대 · 고정 바 | 화면에 붙어 있어 경계 선과 면이 필요하다 |
| 떠 있는 것 | 바탕에서 떠야 한다 — 테두리 · 그림자 |
| 바깥 규칙이 정한 것 | 카카오 · 광고 · 로고 |
| 고유 화면 조각 | 한 곳에만 있고 따라 쓸 화면이 없다 |

예외는 파일 이름으로만 더한다. 폴더나 패턴으로 열지 않는다. 예외는 파일을 통째로 여므로, 부품으로 갈 것과 섞인 파일은 남길 조각을 다른 파일로 떼어 그 파일만 적는다. 자리가 0 인 파일을 적으면 검사가 실패한다.

## 검사

- `npm run check:design-system` — 부품과 예외 밖에서 손으로 조립한 자리를 파일별로 센다(CI). 기준은 `scripts/design-system-baseline.json` 이다.
  - 늘면 실패한다 → 부품을 쓴다. 기준을 올리지 않는다.
  - 줄어도 실패한다 → `node scripts/check-design-system.mjs --write-baseline` 으로 낮춰 같이 커밋한다. 이 명령은 낮추기만 한다 — 늘어난 파일이 있으면 거절한다.
  - 세는 것: 맨 `<button>` · `<input>` · `<textarea>` · `<select>` · `<h2>` / 면 · 선 · 반경 · 그림자 · 링크색 클래스 / 52px 만 건 손 조립 링크 / 부품 `className` 으로 모양을 덮는 호출.
  - `--verbose` 는 줄 번호와, 파서가 못 푼 className 을 보여 준다.
- `npm run check:contrast` — `Button` 의 `primary`(흰 글씨는 `text-lg` + `font-bold` 와 한 몸) · `danger` · `text`(면 없음) 계약을 본다.

## 부품에 갈래를 더하기 전에

1. 지금 갈래와 조립법으로 정말 안 되는가 — 대개 바깥 여백이나 순서의 문제다.
2. 두 화면 이상이 쓰는가 — 한 곳뿐이면 갈래가 아니라 예외다.
3. 원칙 6줄을 지키는가 — 어긋나면 갈래가 아니라 원칙부터 다시 정한다.

더한 근거: `Button text`(2026-12-28) — 링크가 아닌 조용한 행동이다. `TextLink` 는 `href` 전용이라 덮지 못하고, 댓글마다 `quiet` 를 쌓으면 본문보다 버튼이 먼저 읽힌다. 쓰는 곳은 댓글 행동 줄 · 댓글 정렬 · 글 아래 공유와 더보기다.
