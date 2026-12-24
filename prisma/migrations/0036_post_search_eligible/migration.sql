-- 0036 — 검색 절벽 B-중: 자동 글의 검색 자격 시각 칸 Post.searchEligibleAt 1개 · 더하기만
-- 기존 표 · enum · 칸 · 색인 변경 0 · 기존 행 전부 NULL. 채움은 scripts/search-eligible-backfill.mts(별도 승인) · 적용은 APPLY.md · migrate deploy 한 번.

-- 글 + 공개 댓글의 글자(태그 · URL 뺀)가 500 이상이 된 첫 시각 · 한 번 차면 지우지 않는다 · Persona 글만 읽는다
ALTER TABLE "Post" ADD COLUMN "searchEligibleAt" TIMESTAMPTZ(3);
