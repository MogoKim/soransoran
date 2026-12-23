# 운영 수동 레인 정책 (OPERATOR-LANE-POLICY)

> 영역 정본 — 창업자가 관리 화면에서 손으로 쓰는 글 · 댓글 · 답글과 「예약 글」의 규칙.
> 공통 세 문서(NORTH-STAR · D100 canon · CURRENT-MILESTONE)를 덮지 못한다. 충돌하면 공통 문서가 이기고 이 문서를 고친다.
> 코드 머리 주석은 이 문서의 번호(O1~O8 · S1~S4)만 가리킨다. 규칙 문장을 주석에 다시 적지 않는다.
> 결정 근거: 창업자 12-02(D안) · 12-03 D1~D8 · Fable 판정 12-03(`soransoran-work/2026-12-03/reserved/FABLE-REVIEW.md`).

## 이 레인이 하는 일

창업자가 운영용 이름 또는 Persona 이름으로 글 · 댓글 · 답글을 쓴다. 즉시 쓰기로 바로 쓰거나, 예약으로 지금 바로(기본) 또는 날 · 시간대로 글과 댓글 대본이 차례로 나가게 한다.
D100 자동 레인(공급 → 자동 READY → 발행 러너 → 자동 댓글)과 **섞이지 않는다** — 단계 증거 · 자동 상한 · 자동 예산을 움직이지 않는다.
게시판은 커뮤니티 게시판만이다 — 매거진 제외 판정은 한 함수(`src/lib/board-registry.ts:272` `isCommunityBoardType`)를 운영 이름 · Persona 이름 · 댓글 세 자리가 같이 쓴다.

## 규칙 (규칙마다 막는 사고)

| 번호 | 규칙 | 막는 사고 · 근거 | 코드 위치 |
|---|---|---|---|
| O1 | 운영 쓰기는 **운영 작성자 행(OP 또는 PV) + 출처 OPERATOR + personaId 없음**으로만 저장한다. PersonaActivityLog · 자동 큐를 쓰지 않는다 | 단계 증거가 깨진다(DUP_QUEUE · PUBLISH_LOG_ORPHAN · PUBLISH_OVER) · personaId 와 운영 작성자가 같이 채워지면 30% 비율 집계가 멈춘다 | `src/lib/operator-writer.ts:165` · `:223` · `:283` · `:294` · `:331`(저장 모양 · personaId 자리 없음) · `src/lib/operator-compose-tx.ts:126`(운영 글 저장 한 곳) · `src/lib/operator-schedule-tx.ts:325`(예약도 같은 tx) |
| O2 | 같은 요청은 한 번만 쓴다 — `requestKey` unique | 이중 클릭 · 재전송 중복(실측 결함) | `prisma/schema.prisma:2039` · `:2211`(예약 저장) · `src/lib/operator-compose-tx.ts:48` · `src/lib/operator-schedule-tx.ts:225`(`sched:<행>:post` · `:c<줄>`) · `:342` · `:379`(이미 쓴 줄은 기록에서 이어 감) |
| O3 | 운영 글에는 자동 댓글이 붙지 않는다 | 자동 상한 · 예산을 운영 글이 깎는다. 섞기는 별도 결정 전까지 하지 않는다(12-03 D3) | `src/lib/persona-comment-planner.ts:244` |
| O4 | Persona 이름 쓰기는 **활성 · 실회원 아님 · 신고 대기 없음**인 Persona 만 | 실회원 이름 도용 · 검토 중인 계정의 노출을 키우지 않는다 | `src/lib/operator-persona-voice.ts:96` · `src/lib/operator-schedule.ts:470` · `src/lib/operator-persona-voice-tx.ts:66`(PV 작성자 판정 · Persona 연결은 실제 값) |
| O5 | 댓글은 글쓴이가 그 Persona 를 차단했으면 쓰지 않는다 | 글쓴이에게 안 보이는 댓글은 대화가 아니다 | `src/lib/operator-persona-voice-tx.ts:151` · `src/lib/operator-schedule.ts:561` |
| O6 | Persona 자동 글에 운영 댓글은 공개 25시간 뒤부터 | 자동 레인의 첫 댓글 · 추가 댓글 창과 증명일이 닫힌 뒤에만 | `src/lib/operator-persona-voice.ts:22` |
| O7 | **Persona 이름 글을 쓸 수 있다** — 작성자 행은 그 Persona 의 PV 행 | 창업자 12-02 D안 · 12-03 D1. 증명 경계는 O1 이 지킨다 | `src/lib/operator-schedule.ts:475`(PV 행) · `src/lib/operator-persona-voice-tx.ts:224`(Persona 이름 글) |
| O8 | 글쓴이 Persona 는 **글 명단(`AUTHOR_ROSTER`)** 안에서만 | 「명단 밖(45세 이상 다수)은 댓글만」 피벗 결정을 손으로 쓴 글에도 지킨다(12-03 D2) | `src/lib/persona-cohort.ts:411` · `src/lib/operator-schedule.ts:483` · `src/lib/operator-persona-voice-tx.ts:246`(쓰기 직전) |

**고르는 순서(규칙 아님 · 막지 않는다)**: 글쓴이 후보 중 **오늘 자동 글이 없는 사람을 먼저** 고른다. 다 있으면 그중에서 고른다.
(하루 50편 · 명단 100명이라 누구를 골라도 절반쯤 겹치고, 저장 때는 다음 날 배정을 알 수 없다. 하루 글 둘은 실제 커뮤니티에서도 흔하다.)

### 예약에만 해당

| 번호 | 규칙 | 막는 사고 | 코드 위치 |
|---|---|---|---|
| S1 | 미리보기에 보인 글쓴이 · 댓글러 · 시각이 **저장 때 고정**되어 그대로 나간다 | 창업자가 본 것과 나간 것이 달라진다 | `src/lib/operator-schedule.ts:619`(미리보기 = 저장값) · `src/lib/operator-schedule-tx.ts:88`(그대로 저장) |
| S2 | 쓰기 직전 다시 본다(O4 · O5 · 금지어 · 출처 카페 이름 · 본문 정리). 글쓴이가 자격을 잃으면 그 예약은 멈춘다(FAILED · 아침 보고) — 다른 사람으로 몰래 바꾸지 않는다. 댓글러가 잃으면 그 줄만 건너뛰고 보고 | 저장~발행 사이 상태 변화 | `src/lib/operator-schedule-tx.ts:182` · `:202`(본문 재검사) · `:325`(글쓴이 → FAILED) · 댓글러 → 그 줄 skipped(같은 파일 `runCommentStep`) |
| S3 | 댓글 시각은 자동 댓글과 같은 함수(첫 줄 3~9분 · 다음 줄 `slotTimesOf` 자리 시각 · `slotDueAtMs` 최소 간격 · 답글은 원댓글 뒤). 새 간격 규칙을 만들지 않는다. 이미 저장된 예약 시각은 다시 계산하지 않는다 · 「지금 바로」 창 = now+2분 · 1분 폭 | 사람 손 글만 다른 리듬이 된다 | `src/lib/operator-schedule.ts:595` · `:667`(때가 된 걸음) · `:253`(지금 바로 창) |
| S4 | 실행은 production 에서만 | Preview 가 운영 DB 를 같이 쓴다 | `src/lib/operator-schedule-tx.ts:484` · `src/app/api/internal/operator-schedule/route.ts` · `vercel.json`(1분) |

## 지운 규칙과 이유

| 옛 규칙 | 지운 이유 |
|---|---|
| R9 「Persona 이름은 댓글만」 | 정책 결정이었고 막던 사고가 없다. 증명 경계는 O1 이 지킨다(12-03 D1) |
| R7 「Persona 목소리 06:30~08:30 쉼」 · 「운영자 이름 명단 06:00~09:00 쉼」 · 예약 실행기의 같은 쉼 | 근거가 하나 — Persona 투입 도구가 전역 글 · 댓글 · 회원 수를 앞뒤로 비교해 남의 쓰기에 깨졌다. 그 비교를 「그 cohort 의 행」 대조로 바꿔(`scripts/persona-cohort-run.mts` · 원문 표에 쓰는 호출 0) 창이 필요 없다(12-03 D5 · Fable). activate · pause 실행 중 그 cohort 로 쓰기가 일어나면 도구가 멈춘다 — 다시 돌리면 된다 |
| 「같은 날 자동 글 쓴 Persona 는 글쓴이 제외」(설계 2판 O9) | 위 「고르는 순서」로 바꿨다 — 막는 근거가 없다(Fable 12-03) |
| 번호 R1 · R2~R8 | 이 문서의 O 번호로 다시 매겼다. 옛 번호는 커밋 · 주석에만 남는다 |

## 예약이 쓰는 것

- 표 `ScheduledThread`(DB 0034 · 더하기만): 상태(SCHEDULED · DONE · CANCELLED · FAILED) · 게시판 · 제목 · 본문 · 태그(최대 3) · 글쓴이 조건 · 고정된 글쓴이 · 글 시각 · 대본(JSON) · 다음 걸음 시각 · 저장 requestKey · 사진 권리 확인 시각 · 글 id · 오류.
- 실행기: Vercel cron 1분(`/api/internal/operator-schedule` · `CRON_SECRET`) — 다음 걸음 시각이 된 행만 · 한 번에 20 걸음(`src/lib/operator-schedule-tx.ts:217` · `:412`). 대본 갱신은 비교 후 쓰기(`:390`). 걸음 때가 지난 지 60분이 넘도록 일시 오류면 그 예약은 FAILED(`:223` — 끝없는 재시도 · 시간대를 벗어난 늦은 글을 막는다). 글 시각이 지난 미리보기는 저장하지 않는다(`:88`). 취소하면 이미 나간 글 · 줄을 작성 기록에서 대본에 채운다(`:134`).
- 쓰기: 즉시 쓰기와 같은 트랜잭션 함수를 다시 쓴다. 쓰기와 대본 갱신이 한 트랜잭션이 아니므로, 이미 쓴 줄은 `OperatorWriteLog`(requestKey)에서 결과를 찾아 대본을 채우고 다음 줄로 간다.
- 보고: 아침 점검 한 줄 — 예정 · 다음 24시간 글 · 밀림(다음 걸음 때가 10분 넘게 지남 = 실행기가 안 돈다) · 지난 24시간 완료 · 실패 · 건너뜀 · 취소, 그 아래 실패 · 건너뜀 하나씩(`npm run operator:schedule-status` · `scripts/lib/operator-schedule-status.mts` · 읽기 전용). 알림이 아니다.

## 하지 않는 것

자동 댓글 섞기 · 원문 댓글 실제 시각 쓰기(수집기가 일부러 저장하지 않는 값) · 반복 예약 · 여러 글 한꺼번에 · 사진 자동 판독 · Micro Seed 발행기와 합치기(그 발행기는 따로 퇴역).
