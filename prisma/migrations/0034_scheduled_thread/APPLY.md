# 0034 운영 예약 글 표 더하기 — 적용·확인·복구

운영 수동 레인의 「예약 글」 그릇만 더한다: enum `ScheduledThreadStatus`(`SCHEDULED` · `DONE` · `CANCELLED` · `FAILED`) ·
표 `ScheduledThread` 1개(색인 3 · FK 3). 기존 표 · enum · 칸은 바꾸지 않는다. seed · backfill 없음.
정책 정본: `docs/operations/OPERATOR-LANE-POLICY.md`(O1 · S1~S4). 창업자 승인 D6(2026-12-03).

## 한 파일인 이유

새 enum 을 만들고 같은 파일에서 그 enum 을 칸 형식 · 기본값으로 쓴다. `CREATE TYPE` 으로 **새로 만든** 타입은
같은 트랜잭션에서 쓸 수 있다(`ALTER TYPE … ADD VALUE` 와 다르다). 둘로 나누면 둘째 파일이 실패했을 때 enum 만
들어간 반쪽 상태가 장부에 남는다.

## 배포 순서

1. 이 migration 을 담은 PR 을 main 에 합친다(표를 **쓰는** 코드 — 실행기 끝점 · 저장 액션 — 와 같은 PR 묶음).
2. 운영 DB 에서 미완료·rollback 0, 0034 미적용, `ScheduledThread` 표 · `ScheduledThreadStatus` 부재를 읽기 전용으로 확인한다.
3. 승인된 창에 main 에서 `npx prisma migrate deploy` 를 정확히 한 번 실행한다.
4. 0034 완료 · 표 · enum 값 4 · 색인 3(`requestKey` unique · `postId` unique · `(status, nextStepAt)`) · FK 3, 행 0 을 읽기 전용으로 확인한다.
5. 표를 쓰는 웹 빌드(끝점 · 화면)는 그 뒤에만 나간다. 표가 없는 DB 에서 끝점이 돌면 조회가 실패해 500 을 돌려줄 뿐 쓰기는 없다.

`prisma db push`, `migrate dev`, `migrate resolve`, 직접 SQL 적용과 migration 장부 수정은 금지한다.

## 적용 후 기대 구조

- enum `ScheduledThreadStatus`: `SCHEDULED` · `DONE` · `CANCELLED` · `FAILED`
- 표 `ScheduledThread`: `tagSlugs` 는 `TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`(기존 `Persona.noGoTopics` 와 같은 모양)
- FK `authorPersonaId → Persona` Restrict · `postId → Post` SetNull · `createdById → User` Restrict
- 기존 표 행 수 · 칸 불변

## 복구

- 적용 전이면 앱 영향이 없다.
- 적용 뒤 행이 없으면 옛 빌드도 그대로 돈다(옛 빌드는 이 표를 모른다). 표는 지우지 않고 남긴다.
- 예약을 멈추려면 표를 지우지 않는다 — `vercel.json` 의 cron 줄을 빼고 배포하거나 행을 `CANCELLED` 로 바꾼다(화면의 취소).
- 표를 없애야 하면 별도 migration 으로 한다. 적용 뒤 이 migration SQL 은 수정하지 않는다.
