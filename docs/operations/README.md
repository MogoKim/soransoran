# 운영 문서 지도

🔴 **이 README 가 권위 인덱스 하나다.** 전사 공통으로 현재 정책이나 현재 상태를 말할 수 있는 문서는 아래
「전사 공통 권위 문서」 셋뿐이다. 별도 영역의 프로젝트 정본은 「영역 프로젝트 정본」 절에 두며, 자기 영역
안에서만 권위를 갖고 공통 세 문서를 덮지 못한다.
새 에이전트는 이 README 와 공통 세 문서, 그리고 자신이 담당하는 영역의 프로젝트 정본을 함께 읽는다.
공통 세 문서만으로도 목적·North Star·Dn 의미·현재 단계·D3~D100 PASS·신선도·Persona 용량·답글·다음 실행에
답할 수 있어야 한다. 기술 지도와 역사는 필요할 때만 연다 — 기본 필독이 아니다.

전체 D100 문서의 `AUTHORITY`·`REFERENCE`·`EXECUTABLE_INPUT`·`RUNBOOK`·`HISTORY`·`ADJACENT` 분류는
[`D100-DOCUMENT-INVENTORY.md`](./D100-DOCUMENT-INVENTORY.md)에 있다. 그 파일은 목록이지 네 번째
권위 문서가 아니다.

## 권위 문서 — 전사 공통

| 순서 | 문서 | 정하는 것 | 정하지 않는 것 |
|---|---|---|---|
| 1 | `NORTH-STAR.md` | 고객 · 제품 본질 · 장기 North Star · 영구 안전장치 | 단계 숫자 · 현재 상태 |
| 2 | `2026-09-21-d100-goal-canon.md` | D3~D100 정책 — Dn 의미 · source-to-slot 판정 · 원천 순위 · JIT 공급 · 실행 구조 · Persona · 대화 · 단계 PASS · 마일스톤 | 현재 상태 · 실측 보충량 |
| 3 | `CURRENT-MILESTONE.md` | as-of 시각이 붙은 main/runtime/stage/blocker · code/deployed/operating PASS · 다음 critical path · 코드와 정본의 충돌 | 정책과 정책 숫자 |

## 기술 지도와 역사 — 필요할 때만 연다 (정책·현재 상태 권위 아님)

| 문서 | 여는 때 | 정하지 않는 것 |
|---|---|---|
| `MASTER-OPERATING-SYSTEM.md` | 전체 기술 구조 · 어떤 AI 를 쓰는가 · 과거 사고 근거가 필요할 때 | 현재 운영 상태 · 현재 정책 · 기본 필독 |

- 저장소 밖 handoff · 감사 보고서 · 외부 agent memory 는 정본이 아니다. 근거와 입력일 뿐이며, 채택된 결론만
  위 세 문서와 `master:doc-check` 를 같은 변경에서 고쳐 반영한다.
- `AGENTS.md` · `CLAUDE.md` 는 이 README 로 안내하는 얇은 진입점이다. 정책·상태를 복제하지 않는다.

## 영역 프로젝트 정본 — 자기 영역 안에서만 권위

| 영역 | 문서 | 정하는 것 | 정하지 않는 것 |
|---|---|---|---|
| 회원가입 전환 | `MEMBER-CONVERSION-CANON.md` | 콘텐츠 끝 도달 → 가입 완료 → 첫 참여의 목적·정책·디자인·최소 측정·회원 어드민 구조·전환 단계(`MC-M0`~`MC-M7`) · 고객 구성 기준선(`CB-*`) | North Star 정의와 D100 공급·Persona·대화·발행 정책 |
| 수익화 | `MONETIZATION-CANON.md` | AdSense·쿠팡 파트너스 광고의 목적·우선순위·화면별 상한·기술 경계·개인정보 원칙·수익화 단계(`MON-0`~`MON-6`) | North Star 정의 · D100 공급·Persona·stage·runtime · 회원가입 전환 측정 · M-GRAPH·M-AUTO 정책 |
| 디자인 시스템 | `design-system.md` | 고객 화면의 모양 층 — 원칙 · 부품 · 조립법 · 예외 묶음 | 색 · 글자 크기 값(`soransoran-brand-design-spec.md`) · 운영 콘솔 |
| 운영 수동 레인 | `OPERATOR-LANE-POLICY.md` | 창업자가 관리 화면에서 손으로 쓰는 글 · 댓글 · 답글과 「예약 글」의 규칙(`O1`~`O8` · `S1`~`S4`) · 고르는 순서 · 지운 규칙과 이유 | D100 자동 레인의 공급 · Persona · 대화 · 발행 · 단계 증거 정책 |

- 영역 정본은 공통 세 문서를 덮지 못한다. 충돌하면 공통 문서가 이기고, 영역 정본을 고친다.
- 회원가입 전환 단계는 `MC-*`, 완료된 고객 구성 하위 단계는 `CB-*`를 사용하며 D100 단계와 별개다.
- 그 영역을 담당하는 에이전트는 공통 세 문서와 함께 이 표의 정본을 읽는다.

## 충돌이 나면

- **목적·정책 충돌**: 위 순서의 앞 문서가 이긴다. 정책 숫자는 D100 canon 이 정본이고, 코드는 그
  구현이다. 코드가 canon 과 다르면 코드가 낡은 것이다 — 충돌로 보고하고 코드를 고친다.
  창업자가 승인한 정책 변경은 코드와 같은 변경에서 canon 을 고친다.
- **가변 상태 충돌**: runtime·DB·로그 실측이 낡은 상태 스냅샷을 이긴다. 실측은 제품 목표를 이기지 못한다.
- **새 정책**은 자기가 대체한 옛 경로를 canon 의 "제거·대체한 옛 경로" 표에 같은 변경으로 적는다.
  같은 결정을 내리는 정본이 둘이면 결함이다.
- 아래 상세·역사 문서는 현재 정책에 투표하지 않는다. **날짜가 붙은 문서라도 runtime이 구조화해 직접 읽는
  좁은 입력은 `D100-DOCUMENT-INVENTORY.md`의 `EXECUTABLE_INPUT`으로 명시한다.** 그 입력은 카드·필드 같은
  기술 범위에서만 유효하고 제품 정책·단계·현재 상태를 정하지 못한다. 목록에 없는 날짜 문서의 과거 숫자나
  제목의 `정본`·`단일 진실` 표현은 현재 권위로 해석하지 않는다.
- runbook은 승인된 현재 정책을 실행하는 절차만 정한다. 제품 목적·단계·콘텐츠 정책을 새로 정하지 않는다.

## 어디서 찾나

| 질문 | 문서 |
|---|---|
| 왜 하는가, 어떤 글이어야 하는가 | `NORTH-STAR.md` |
| Dn 은 매일 채우는 수인가 · 평상시와 증명일 | canon §1.1 |
| 원문이 슬롯 시점에도 지금의 이야기인가(신선도) · 원천 순위 | canon §2 source-to-slot 판정 · §2.3 |
| 무엇을 미리 준비하고 무엇을 그 시점에 만드나 · 준비도 · 실행 구조 | canon §3 · §3.3 |
| Persona 용량은 무엇으로 세나 · Persona 는 누가 정하나 | canon §4 · §4.1 |
| 첫 댓글 · 자동 댓글 증거 · 답글 · 대화 계속/멈춤 | canon §5 |
| 단계 PASS · 승격 · 재시험 | canon §6 |
| 오늘 단계는 누가 정하나 · 자동 일정 owner | canon §6 (`StageDecision` 하나 · launchd 하나) — 구현·배포 상태는 `CURRENT-MILESTONE.md` |
| D100 운영 Mac 이전·되돌리기 | `ALWAYS-ON-HOST.md` — 정책을 정하지 않는 현재 실행 runbook |
| 정치와 연예·방송·셀럽의 경계 | canon §7.1 — 정치 선동은 제외, 공개 인물 소재는 안전 gate 뒤 정상 경쟁 |
| 홈·베스트에서 실회원과 Persona 반응을 어떻게 보나 | canon §7.2 — 실회원 우선, 합성 활동 별도 관측 |
| 현재 마일스톤과 완료 증거 | canon §8 |
| 루프가 어디서 막히나(원문 게시 → 공개 지연 · 슬롯 채움 · 첫 댓글 · Persona 공백) | canon §9 측정 — 관측 화면 `npm run d100:readiness` ⓪ · `npm run ops:status` |
| 어디까지 왔고 다음에 무엇을 하나 | `CURRENT-MILESTONE.md` |
| 전체 구조 · 어떤 AI 를 쓰고 비용이 드나 · 과거 사고 | `MASTER-OPERATING-SYSTEM.md` (필요할 때만 · 권위 아님) |
| D100 문서 하나가 현재 권위인지·실행 입력인지·역사인지 | `D100-DOCUMENT-INVENTORY.md` |
| 매거진 (D100 과 별도 영역) | `M-GRAPH-PROJECT-CHARTER.md`(검색 주제망 전략) · `magazine-automation-runbook.md`(M-AUTO 실행·안전) |
| 콘텐츠 끝에 도달한 로그인되지 않은 방문자가 가입·첫 참여로 이어지는 흐름 (D100 과 별도 영역) | `MEMBER-CONVERSION-CANON.md` — 전환 목적·정책·디자인·MC 단계·회원 어드민 구조·고객 구성 기준선. 현재 상태와 다음 과제는 해당 정본 §14·§18 |

## 보고 규칙

- 설계 · main 구현 · 설정 · 가동 · 관찰을 분리해 보고한다. 완료는 `code PASS` · `deployed PASS` ·
  `operating PASS` 로 나눠 쓴다.
- 코드·DB·workflow 가 문서와 다르면 직접 확인한다. 추측으로 문서를 맞추지 않는다.
- 전략이 바뀌면 권위 문서와 문서 검사(`npm run master:doc-check`)를 같은 변경에서 갱신한다.

## 현재 실행 runbook — 정책 투표권 없음

| 문서 | 역할 |
|---|---|
| `ALWAYS-ON-HOST.md` | 상시 실행 호스트의 사전 점검·rehearsal·quiesce·cutover·rollback. 단계·콘텐츠·Persona 정책은 정하지 않고 위 권위 문서를 실행한다 |
| `launchd/README.md` | 보조 Mac의 템플릿·runtime 배포·스케줄 관측·진단 절차. 실제 loaded 상태는 `launchctl`이 정한다 |
| `2026-11-05-stage-bounded-active-recovery.md` | 🔴 **전환기 runbook** — canon이 2026-11-06에 대체한 제한 복구 경로가 코드·runtime에서 지워지기 전까지만, 이미 배포된 경로를 진단·quiesce·rollback하는 절차. 새 정책 근거가 아니며 복구를 넓히는 데 쓰지 않는다(canon §11 · §11.1) |

runbook의 명령은 현재 정본 정책과 현재 상태를 먼저 확인한 뒤 실행한다. 역사 문서에 남은 수동 stage env,
GitHub 예약, 완성 글 재고 절차를 runbook처럼 사용하지 않는다.

## 상세·역사 문서 — 정책 투표권 없음

아래 문서는 설계 근거·사고·과거 실측을 보존한다. 내용이 유용해도 현재 정책 문장으로 복사하지 않고,
필요한 결론만 권위 문서에 반영한다. 역사 문서를 현재화하려면 그 문서를 다시 정본으로 만들지 말고
권위 문서와 `master:doc-check`를 같은 변경에서 고친다.

아래 표는 자주 쓰는 대표 문서만 싣는다. 전수 목록과 좁은 실행 입력 예외는
`D100-DOCUMENT-INVENTORY.md`가 관리한다.

| 문서 | 역할 |
|---|---|
| `D100-DOCUMENT-INVENTORY.md` | D100 문서 전수 분류표. 정책·현재 상태 authority는 아님 |
| `../constitution/MICRO_SEED_LANE_CONSTITUTION.md` | Micro Seed 안전 헌법 |
| `M-GRAPH-PROJECT-CHARTER.md` | 매거진 검색 영토·주제망·시리즈·내부 연결·장기 발행 계획의 전략 정본 (매거진 영역 한정) |
| `magazine-automation-runbook.md` | 매거진 M-AUTO 설치·가동·병합·공개 감시 |
| `2026-09-03-controlled-activity-automation-strategy.md` | 자동화 속도·안전 전략의 역사 |
| `2026-09-02-original-post-lane-strategy.md` | Original Post Lane 구현 역사 |
| `2026-08-29-persona-network-strategy.md` | Persona와 댓글 비율 전략 상세 (역사) |
| `2026-08-30-persona-architecture-design.md` | Persona 생성·기억·매칭 설계 상세 |
| `2026-09-08-scale-foundation.md` | d1/d3/d5/d10 scale 계약 상세 (역사 — 완성 글 재고 목표와 옛 단계 절차는 대체됨) |
| `2026-09-08-d10-activation-prep.md` | d10 준비 기록 (역사 — capture 시각 proxy 와 완성 글 재고 관문은 대체됨) |
| `2026-09-03-raw-supply-chain-design.md` | 구현 역사와 사고 기록 |
| `2026-08-26-soransoran-milestones.md` | 과거 마일스톤 기록, 현재 상태 정본 아님 |
