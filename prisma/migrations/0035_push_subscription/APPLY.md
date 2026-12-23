# 0035 웹 푸시 구독 표 더하기 — 적용·확인·복구

알림 2단계(웹 푸시)의 그릇만 더한다: 표 `PushSubscription` 1개(unique 1 · 색인 1 · FK 1) · 칸 `User.lastPushAt` 1개.
기존 표 · enum · 칸은 바꾸지 않는다. seed · backfill 없음. 창업자 DB 표 승인 2026-12-18 12:59.

## 한 파일인 이유

표와 칸은 서로 기대지 않지만 같은 기능의 그릇이다. 둘로 나누면 둘째 파일이 실패했을 때 표만(또는 칸만) 들어간
반쪽 상태가 장부에 남고, 그 상태에서는 cron 이 표는 읽는데 칸 쓰기에서 실패한다. enum 을 더하지 않으므로
한 트랜잭션 제약도 없다.

## 배포 순서

1. 이 migration 을 담은 PR 을 main 에 합친다(표를 **쓰는** 코드 — 구독 끝점 · 5분 cron — 와 같은 PR).
2. 운영 DB 에서 미완료·rollback 0, 0035 미적용, `PushSubscription` 표 · `User.lastPushAt` 칸 부재를 읽기 전용으로 확인한다.
3. 창업자가 허용한 뒤 `npx prisma migrate deploy` 를 정확히 한 번 실행한다.
   ✅ 적용 2026-12-23 13:25 KST(창업자 허용 · 호스트 runtime env · PR #1031 가지의 `prisma/` · 합침보다 먼저 — 표를 쓰는 빌드는 합침 뒤에 나가므로 순서는 안전).
   적용 뒤 읽기 전용 확인 13:4x: 0035 finished · `lastPushAt` nullable · 색인 3(pkey · endpoint unique · userId) · FK Cascade · `PushSubscription` 0행 · `User` 311행 · `lastPushAt` 전부 NULL.
4. 0035 완료 · 표 · 칸 · 색인 2(`endpoint` unique · `userId`) · FK 1(Cascade) · 행 0 · 기존 `User` 행 수 불변 · `lastPushAt` 전부 NULL 을 읽기 전용으로 확인한다.
5. 표를 쓰는 웹 빌드는 그 뒤에만 나간다. VAPID env 둘(`NEXT_PUBLIC_PUSH_VAPID_PUBLIC` · `PUSH_VAPID_PRIVATE`)이 비어 있으면
   cron 은 「구성 없음」 한 줄만 남기고 구독 줄도 숨는다 — 표가 있어도 아무것도 쓰지 않는다.

`prisma db push`, `migrate dev`, `migrate resolve`, 직접 SQL 적용과 migration 장부 수정은 금지한다.

## 적용 후 기대 구조

- 칸 `User.lastPushAt`(`TIMESTAMP(3)` · nullable · 기존 행 전부 NULL)
- 표 `PushSubscription`: `id` PK · `userId` · `endpoint` · `p256dh` · `auth`(전부 `TEXT NOT NULL`) · `userAgent TEXT` ·
  `createdAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` · `lastOkAt TIMESTAMP(3)` · `failCount INTEGER NOT NULL DEFAULT 0`
- 색인 `PushSubscription_endpoint_key`(unique) · `PushSubscription_userId_idx`
- FK `PushSubscription_userId_fkey` → `User` · ON DELETE CASCADE
- 기존 표 행 수 · 칸 불변

## 복구

- 적용 전이면 앱 영향이 없다.
- 적용 뒤 행이 없으면 옛 빌드도 그대로 돈다(옛 빌드는 이 표 · 칸을 모른다). 표 · 칸은 지우지 않고 남긴다.
- 푸시를 멈추려면 표를 지우지 않는다 — VAPID env 둘을 비운다(발송 0 · 구독 줄 숨김 · 코드 되돌림 없이).
- 표 · 칸을 없애야 하면 별도 migration 으로 한다. 적용 뒤 이 migration SQL 은 수정하지 않는다.
