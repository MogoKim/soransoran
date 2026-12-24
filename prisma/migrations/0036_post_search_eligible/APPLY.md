# 0036 자동 글 검색 자격 칸 더하기 — 적용·채움·확인·복구

검색 절벽 B-중(2026-12-23 창업자 결정 ①)의 그릇만 더한다: 칸 `Post.searchEligibleAt` 1개(`TIMESTAMPTZ(3)` · nullable).
기존 표 · enum · 칸 · 색인은 바꾸지 않는다. 색인을 더하지 않는다 — 기존 `[status, isMicroSeed, permanentNoindex]` 와 접두가 겹치고,
검색 자격의 OR 두 분기(`personaId null` ∨ `searchEligibleAt not null`)에는 쓰이지 않으며, 채움 후보 조회는 `[personaId]` 색인을 탄다.
seed 없음. 초기 채움은 아래 2단계의 별도 스크립트(운영 write · 별도 승인)다.

## 순서(합침보다 둘 다 먼저)

🔴 합침 뒤에 채우면 합침~채움 사이에 자동 글 전부가 noindex 인 sitemap 이 나간다. 그래서 순서는 **0036 → 초기 채움 → 합침** 이다.
옛 빌드는 이 칸을 모르므로 1 · 2 단계는 화면 · sitemap 변화 0 이다.

1. 운영 DB 에서 미완료·rollback 0, 0036 미적용, `Post.searchEligibleAt` 칸 부재를 읽기 전용으로 확인한다.
2. 창업자가 허용한 뒤 `npx prisma migrate deploy` 를 정확히 한 번 실행한다(이 PR 가지의 `prisma/`).
3. 0036 완료 · 칸 nullable · 기존 `Post` 행 수 불변 · `searchEligibleAt` 전부 NULL 을 읽기 전용으로 확인한다.
4. 셈만(쓰기 0): `npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-backfill.mts` — 후보 수 · 자격 수(write 기대 수)를 출력한다.
5. 창업자가 허용한 뒤 `npx tsx --tsconfig tsconfig.ops.json scripts/search-eligible-backfill.mts --execute` 를 한 번 실행한다.
   같은 함수(`src/lib/search-eligible.ts fillSearchEligible`)를 batch 반복으로 끝까지 돈다. 겹쳐 돌아도 `searchEligibleAt: null` 조건이라 두 번 쓰지 않는다.
6. 읽기 전용 확인: `count(personaId not null ∧ searchEligibleAt not null)` 이 4 의 자격 수와 같다.
7. 그 뒤 웹 PR 을 합친다. 합친 빌드부터 1시간마다 cron(`/api/internal/search-eligible`)이 새로 500 을 넘은 글을 채운다.

`prisma db push`, `migrate dev`, `migrate resolve`, 직접 SQL 적용과 migration 장부 수정은 금지한다.

## 적용 후 기대 구조

- 칸 `Post.searchEligibleAt`(`TIMESTAMPTZ(3)` · nullable · 기존 행 전부 NULL)
- 기존 표 행 수 · 칸 · 색인 불변

## 복구

- 적용 전이면 앱 영향이 없다.
- 적용 뒤에도 옛 빌드는 그대로 돈다(옛 빌드는 이 칸을 모른다). 칸은 지우지 않고 남긴다.
- 채움을 되돌려야 하면 웹 PR 을 되돌린다 — 판정이 이 칸을 읽지 않으면 자동 글은 예전처럼 기본 3축으로만 색인된다. 칸 값은 지우지 않는다.
- 칸을 없애야 하면 별도 migration 으로 한다. 적용 뒤 이 migration SQL 은 수정하지 않는다.
