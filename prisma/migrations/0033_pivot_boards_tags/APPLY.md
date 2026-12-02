# 0033 피벗 DB 더하기 — 적용·확인·복구

35+ 피벗의 그릇만 더한다: `BoardType` 값 5(`THIRTIES` · `FORTIES` · `FIFTIES_PLUS` · `BEAUTY` · `ENT`) ·
`Tag` · `PostTag` 표(+ enum `PostTagSource`) · `User.notificationsSeenAt` 칸 · `Comment(parentId)` 색인.
옛 글 행 · 옛 enum 값 · 옛 칸은 바꾸지 않는다. seed · backfill 없음(초기 태그는 코드 쪽 표가 넣는다).

## 한 파일인 이유

Postgres 는 `ALTER TYPE … ADD VALUE` 로 더한 값을 **같은 트랜잭션 안에서 쓰지** 못한다(PG 12+ 는 더하기 자체는 트랜잭션 안에서 된다).
이 파일은 새 값을 쓰지 않는다(기본값 · 데이터 · 제약 0). 그래서 파일을 둘로 나누지 않고 한 번에 적용한다 —
둘로 나누면 둘째 파일이 실패했을 때 값만 들어간 반쪽 상태가 장부에 남는다.

## 배포 순서

1. 이 migration 을 담은 PR 을 `feat/pivot` 에 합친다(밤 6 이 끝나기 전에는 main 에 합치지 않는다 — 게이트 G3 가 `prisma/` 변경 0 을 본다).
2. 운영 DB 에서 미완료·rollback 0, 0033 미적용, 새 enum 값 · 표 · 칸 부재를 읽기 전용으로 확인한다.
3. 승인된 창(12-02 아침 07:47 확인 뒤)에 main 에서 `npx prisma migrate deploy` 를 정확히 한 번 실행한다.
4. 0033 완료 · `BoardType` 값 8 · 표 둘 · 칸 · 색인 · FK, `Tag` · `PostTag` 행 0, 옛 글 `boardType` 별 수 불변을 읽기 전용으로 확인한다.
5. 새 값을 **쓰는** 코드(게시판 표 · 판정 v5)는 그 뒤에만 나간다. 값을 아는 웹 빌드가 먼저 나가야 새 값으로 글이 나간다.

`prisma db push`, `migrate dev`, `migrate resolve`, 직접 SQL 적용과 migration 장부 수정은 금지한다.

## 적용 후 기대 구조

- enum `BoardType`: `MENOPAUSE` · `FREE` · `MAGAZINE` · `THIRTIES` · `FORTIES` · `FIFTIES_PLUS` · `BEAUTY` · `ENT`
- enum `PostTagSource`: `AUTO` · `MEMBER` · `OPERATOR`
- 표 `Tag`(unique `slug`) · `PostTag`(PK `(postId, tagId)` · index `(tagId, postId)` · FK post Cascade · FK tag Restrict)
- 칸 `User.notificationsSeenAt`(nullable · 기존 행 전부 null)
- 색인 `Comment_parentId_idx`

## 복구

- 적용 전이면 앱 영향이 없다(옛 빌드는 새 값 · 표를 모른 채 그대로 돈다).
- 적용 뒤 새 값으로 쓴 글이 없으면 옛 빌드도 그대로 돈다. 값 · 표 · 칸은 지우지 않고 남긴다.
- 🔴 새 값으로 글이 나간 뒤에는 그 값을 모르는 옛 빌드로 되돌리지 않는다(새 값을 가진 글을 읽다 죽는다) — 되돌림 대상은 "값을 아는 빌드"까지다.
- Postgres 는 enum 값을 지우는 문장이 없다. 표 · 칸을 없애야 하면 별도 migration 으로 한다.
- 적용 뒤 이 migration SQL 은 수정하지 않는다.
