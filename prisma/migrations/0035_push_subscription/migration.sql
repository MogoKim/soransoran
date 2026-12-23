-- 0035 — 알림 2단계(웹 푸시) 그릇: 표 PushSubscription 1개 · 칸 User.lastPushAt 1개 · 더하기만
-- 기존 표 · enum · 칸 변경 0 · seed · backfill 0. 창업자 DB 표 승인 2026-12-18 12:59. 적용은 APPLY.md · migrate deploy 한 번.

-- 웹 푸시로 마지막에 알린 반응의 시각(그때 센 반응의 max(createdAt)) · 기존 행 전부 NULL
ALTER TABLE "User" ADD COLUMN "lastPushAt" TIMESTAMP(3);

-- 기기 한 대의 웹 푸시 구독(endpoint unique) · 회원이 지워지면 같이 지운다(Cascade)
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastOkAt" TIMESTAMP(3),
    "failCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
