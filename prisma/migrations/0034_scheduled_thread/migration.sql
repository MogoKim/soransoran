-- 0034 — 운영 예약 글(ScheduledThread) 표 1개 · 더하기만 (🟣 Fable 판정 12-03 18:2x 반영 — 칸 넷 · 색인 바꿈 · 창업자 승인 D6 2026-12-03)
-- 기존 표 · enum · 칸 변경 0 · seed · backfill 0. 적용은 APPLY.md(작업자 B 가 0033 APPLY.md 모양으로) · migrate deploy.
CREATE TYPE "ScheduledThreadStatus" AS ENUM ('SCHEDULED', 'DONE', 'CANCELLED', 'FAILED');

CREATE TABLE "ScheduledThread" (
    "id" TEXT NOT NULL,
    "status" "ScheduledThreadStatus" NOT NULL DEFAULT 'SCHEDULED',
    "boardType" "BoardType" NOT NULL,
    "title" TEXT NOT NULL,
    "contentHtml" TEXT NOT NULL,
    -- 글쓴이 조건(입력 그대로 · 감사용): { ageBands: string[], children: 'any'|'yes'|'no', work: 'any'|'yes'|'no' }
    "authorCriteria" JSONB NOT NULL,
    -- 저장 때 고정한 글쓴이(S1). Post.personaId 가 아니다 — 이 표는 운영 레인 표다(O1)
    "authorPersonaId" TEXT NOT NULL,
    "publishAt" TIMESTAMP(3) NOT NULL,
    -- 대본(PlannedLine[]): [{ body, replyTo: 앞 줄 번호|null, byAuthor: bool, personaId, pvCode, userId, nickname, at: ISO, commentId: id|null, skipped: 이유|null }]
    "script" JSONB NOT NULL,
    -- 🟣 다음에 쓸 줄의 시각(글 전이면 publishAt) — 실행기는 이 칸만 본다. 끝나면 NULL
    "nextStepAt" TIMESTAMP(3),
    -- 🟣 태그 slug(최대 3 · 회원 글쓰기와 같은 목록) — 글과 같은 트랜잭션에서 PostTag(source OPERATOR)
    "tagSlugs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    -- 🟣 사진 권리 확인을 누른 시각(사진 없으면 NULL)
    "photoRightsConfirmedAt" TIMESTAMP(3),
    -- 🟣 저장 이중 클릭 방지(화면이 저장 1회당 하나)
    "requestKey" TEXT NOT NULL,
    "postId" TEXT,
    "error" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ScheduledThread_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ScheduledThread_postId_key" ON "ScheduledThread"("postId");
CREATE UNIQUE INDEX "ScheduledThread_requestKey_key" ON "ScheduledThread"("requestKey");
CREATE INDEX "ScheduledThread_status_nextStepAt_idx" ON "ScheduledThread"("status", "nextStepAt");
ALTER TABLE "ScheduledThread" ADD CONSTRAINT "ScheduledThread_authorPersonaId_fkey" FOREIGN KEY ("authorPersonaId") REFERENCES "Persona"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScheduledThread" ADD CONSTRAINT "ScheduledThread_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ScheduledThread" ADD CONSTRAINT "ScheduledThread_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
