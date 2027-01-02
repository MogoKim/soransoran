# 0037 앱 알림 기기 표 더하기 — 적용·확인·복구

앱 알림의 그릇만 더한다: 표 `AppPushDevice` 1개(unique 1 · 색인 1 · FK 1).
기존 표 · enum · 칸은 바꾸지 않는다. seed · backfill 없음. 마지막 발송 시각은 웹 푸시의 `User.lastPushAt` 을 같이 쓴다.

## 순서(합침보다 먼저)

🔴 이 표를 읽는 코드가 표보다 먼저 나가면 5분 cron 의 후보 조회가 실패해 **지금의 웹 푸시까지 멈춘다.**
그래서 순서는 **0037 적용 → 합침** 이다. 옛 빌드는 이 표를 모르므로 먼저 적용해도 화면 · 발송 변화 0 이다.

1. 이 PR 가지의 `prisma/` 로 `npx prisma migrate status` 를 읽어 밀린 것이 `0037_app_push_device` **1개뿐**인지 본다.
   2개 이상이면 적용하지 않는다 — `migrate deploy` 는 밀린 것을 전부 적용한다.
2. 운영 DB 에서 미완료·rollback 0, `AppPushDevice` 표 부재를 읽기 전용으로 확인한다.
3. 창업자가 허용한 뒤 `npx prisma migrate deploy` 를 정확히 한 번 실행한다.
4. 0037 완료 · 표 · 색인 2(`token` unique · `userId`) · FK 1(Cascade) · 행 0 · 기존 `User` · `PushSubscription` 행 수 불변을 읽기 전용으로 확인한다.
5. 그 뒤 PR 을 합친다. `FCM_SERVICE_ACCOUNT_JSON` 이 비어 있으면 앱 기기를 받지도 보내지도 않는다 — 웹 푸시는 그대로다.

`prisma db push`, `migrate dev`, `migrate resolve`, 직접 SQL 적용과 migration 장부 수정은 금지한다.

## 적용 후 기대 구조

- 표 `AppPushDevice`: `id` PK · `userId` · `token` · `platform`(전부 `TEXT NOT NULL`) ·
  `createdAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` · `lastOkAt TIMESTAMP(3)` · `failCount INTEGER NOT NULL DEFAULT 0`
- 색인 `AppPushDevice_token_key`(unique) · `AppPushDevice_userId_idx`
- FK `AppPushDevice_userId_fkey` → `User` · ON DELETE CASCADE
- 기존 표 행 수 · 칸 불변

## 복구

- 적용 전이면 앱 영향이 없다.
- 적용 뒤에도 옛 빌드는 그대로 돈다(옛 빌드는 이 표를 모른다). 코드를 되돌려도 표는 지우지 않고 남긴다.
- 앱 알림만 멈추려면 표를 지우지 않는다 — `FCM_SERVICE_ACCOUNT_JSON` 을 비운다(앱 발송 0 · 웹 구독이 있는 회원은 웹으로 받는다).
- 표를 없애야 하면 별도 migration 으로 한다. 적용 뒤 이 migration SQL 은 수정하지 않는다.
