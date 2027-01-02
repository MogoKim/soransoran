#!/usr/bin/env bash
set -euo pipefail

# CI 전용 격리 DB 사슬. 운영 주소를 받지 않고 이 프로세스가 띄운 Postgres만 쓴다.
pg_user=soran
pg_host=127.0.0.1
pg_port=54329
pg_db=soran_test
container=soran-stage-pg

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

DATABASE_URL="postgresql://${pg_user}@${pg_host}:${pg_port}/${pg_db}"
echo "::add-mask::$DATABASE_URL"
export DATABASE_URL
export DIRECT_URL="$DATABASE_URL"
export SORAN_ISOLATED_DB=yes-throwaway

cleanup
docker run -d --name "$container" -p "${pg_host}:${pg_port}:5432" \
  -e POSTGRES_USER="$pg_user" -e POSTGRES_DB="$pg_db" \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17 >/dev/null

ready=0
for _ in $(seq 1 60); do
  if docker exec "$container" pg_isready -U "$pg_user" -d "$pg_db" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" != 1 ]; then
  echo 'isolated Postgres did not become ready'
  exit 1
fi

if ! npx prisma migrate deploy >/tmp/d100-ci-migrate.log 2>&1; then
  echo 'isolated DB migration failed (log omitted because it contains the address)'
  exit 1
fi

npm run persona:comment-cap-db-check
npm run stage:db-check
npm run stage:active-recovery-check
npm run stage:preflight-window-check
npm run stage:preflight-window-mutation
npm run supply:cost-envelope-mutation
npm run ops:loop-db-check
npm run stage:evidence-db-check
npm run stage:auto-count-db-check
npm run auto-ready:db-check
npm run auto-ready:evidence-db-check
npm run auto-ready:quality-db-check
npm run publish:slot-db-check
npm run publish:heartbeat-db-check
# 계획 held 만료 전이 — 러너 프로세스 · CAS · 공급 회차 정합이 만료를 재고 감소로 세지 않는다(2026-11-29)
npm run publish:release-expire-db-check
npm run supply:stock-parity-db-check
npm run publish:lane-fairness-db-check
npm run supply:wip-contract-db-check
# 그 글이 나갈 날에 쓸 수 있는 사람에게만 초안 — 수요 · 여력 파일 · 발행 러너 로그(2026-11-19)
npm run supply:seat-writers-db-check
# ops shadow S1/S2 — 실제 CLI · 모든 모델 행 수 불변 · 감사 장부만 · 과거 주입 시각 · writer fail-closed(2026-11-11)
npm run ops:shadow-plan-db-check
npm run supply:draft-deferral-e2e-db-check
npm run supply:auto-ready-finalize-db-check
npm run check:draft-life-gates-db
npm run auto-ready:audit-db-check
npm run auto-ready:audit-day-db-check
npm run auto-ready:defect-resolution-db-check
npm run check:comment-thread-db
# 회원 탈퇴 — 전 표 대조 · 연결 둘로 겹친 쓰기 · 실제 교착 · 도중 실패 되돌림 · 가짜 사진 저장소/카카오 + 자기 변이 19(2027-01-02)
npm run member:withdrawal-db-check
# 운영 직접 작성 · 작성자 대댓글 — 원글 작성자 고정 · 원자성 · 중복 · 집계 불변을 실제 트랜잭션으로 잰다(2026-10-21)
npm run operator:compose-db-check
# 답 기다리는 글 — 실회원 글 조회 조건 · 실제 운영 댓글 저장과의 연결 · 7일·200편 경계(2026-11-16)
npm run member-response:db-check
# 종 알림 — 내 글의 댓글 · 내 댓글의 답글 · 본인/차단/삭제 제외 · 본 뒤 0 · parentId/authorId 색인(2026-12-03)
npm run notifications:db-check
# 밖으로 보내는 알림(웹 푸시 · 앱) — 5분 cron 거꾸로 돌기 · 두 번 안 보냄 · 차단/삭제 제외 · 사라진 기기/3회 실패 삭제 · 소유자 교체 ·
# 앱 먼저, 앱 성공 0이면 웹 · 등록/해제 route · 가짜 Firebase + 자기 변이 28(2027-01-02)
npm run push:db-check
# 이 회원 글 안 보기 — 누르기 · 되돌리기와 홈 · 게시판 · 태그 · 베스트 · 이웃 · 상세 · 댓글 · 스크랩 · 알림 + 자기 변이 17(2027-01-02)
npm run member-block:db-check
# sitemap — 수정일(글 · 마지막 공개 댓글) · 목록 1쪽 줄 · 5,000 편마다 파일 나눔(2026-12-03)
npm run sitemap:db-check
npm run persona:comment-loop-db-check
npm run persona:followup-db-check
npm run persona:autogen-db-check
npm run persona:creative-db-check
npm run persona:remediation-db-check
npm run persona:p15-remediation-db-check
npm run check:post-exposure-db
# 어드민 게시판 변경 — 자동 운영 글(Persona · Micro Seed · 오리지널 큐) · 열린 Persona 후보 차단과
# 자동 운영 기록 write 0 을 실제 트랜잭션으로 잰다. 판정표는 DB 없이 먼저 본다.
npm run check:board-move
npm run board-move:db-check
