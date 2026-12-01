-- 0033 — 35+ 피벗: 새 게시판 값 5 · 태그 표 2 · 회원 「알림 본 때」 칸 1 · 답글 색인 1 (더하기만)
-- 적용 순서와 복구는 같은 폴더의 APPLY.md 를 따른다.
-- 옛 글 행 · 옛 enum 값 · 옛 칸은 건드리지 않는다. seed · backfill 없음(초기 태그는 코드 쪽 표가 넣는다).
-- 새 enum 값은 이 파일 안에서 쓰지 않는다(기본값 · 데이터 0) — 그래서 값 더하기를 다른 파일로 나누지 않는다.

-- CreateEnum
CREATE TYPE "PostTagSource" AS ENUM ('AUTO', 'MEMBER', 'OPERATOR');

-- AlterEnum
ALTER TYPE "BoardType" ADD VALUE 'THIRTIES';
ALTER TYPE "BoardType" ADD VALUE 'FORTIES';
ALTER TYPE "BoardType" ADD VALUE 'FIFTIES_PLUS';
ALTER TYPE "BoardType" ADD VALUE 'BEAUTY';
ALTER TYPE "BoardType" ADD VALUE 'ENT';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "notificationsSeenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostTag" (
    "postId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "source" "PostTagSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostTag_pkey" PRIMARY KEY ("postId","tagId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tag_slug_key" ON "Tag"("slug");

-- CreateIndex
CREATE INDEX "PostTag_tagId_postId_idx" ON "PostTag"("tagId", "postId");

-- CreateIndex
CREATE INDEX "Comment_parentId_idx" ON "Comment"("parentId");

-- AddForeignKey
ALTER TABLE "PostTag" ADD CONSTRAINT "PostTag_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostTag" ADD CONSTRAINT "PostTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
