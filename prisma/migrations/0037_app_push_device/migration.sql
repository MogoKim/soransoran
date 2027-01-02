-- 0037 — 앱 알림 그릇: 표 AppPushDevice 1개 · 더하기만
-- 기존 표 · enum · 칸 변경 0 · seed · backfill 0. 적용은 창업자 승인 뒤 APPLY.md · migrate deploy 한 번.

-- 앱이 깔린 기기 한 대(token unique) · 회원이 지워지면 같이 지운다(Cascade)
CREATE TABLE "AppPushDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastOkAt" TIMESTAMP(3),
    "failCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AppPushDevice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppPushDevice_token_key" ON "AppPushDevice"("token");

CREATE INDEX "AppPushDevice_userId_idx" ON "AppPushDevice"("userId");

ALTER TABLE "AppPushDevice" ADD CONSTRAINT "AppPushDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
