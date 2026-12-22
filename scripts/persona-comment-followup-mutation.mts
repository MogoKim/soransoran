#!/usr/bin/env tsx
/**
 * 추가 댓글 판정 **변이 시험** — 막는 줄 하나를 지우면 검사가 반드시 FAIL 해야 한다
 *
 *   npx tsx scripts/persona-comment-followup-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 모듈 사본을 OS 임시 디렉터리에 쓰고(상대 import 는 절대 경로로 바꾼다)
 *    검사에 `FOLLOWUP_MODULE` 로 주입한다. 변이 원복 사고(백업 0개 · 누적)가 구조적으로 생기지 않는다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libDir = join(here, '../src/lib')
const source = readFileSync(join(libDir, 'persona-comment-followup.ts'), 'utf-8')
  .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)

type Mutation = { name: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  { name: '스위치 아무 값이나 켬', from: 'if (raw === FOLLOWUP_SWITCH_ON) return', to: 'if (raw !== \'\') return' },
  { name: '첫 댓글 양보 제거', from: 'else if (f.pendingFirstComments > 0)', to: 'else if (false)' },
  { name: 'kill switch 모름을 통과', from: 'if (f.killSwitchOff !== true)', to: 'if (f.killSwitchOff === false)' },
  { name: '공유 장부 첫 댓글 몫 무시', from: '- (f.firstCommentReserveUsd as number))', to: '- 0)' },
  { name: '회차 상한 제거', from: 'Math.min(P.runMax, countLeft, byMoney)', to: 'Math.min(countLeft, byMoney)' },
  // ── 첫 댓글 돈 몫(2026-12-08 · 12-10 하루 건수 상한 500 삭제 뒤 남은 하루 브레이크) ──
  { name: '🔴 회차가 돈 잔량을 무시', from: 'Math.min(P.runMax, countLeft, byMoney)', to: 'Math.min(P.runMax, countLeft)' },
  { name: '🔴 첫 댓글 돈 몫 모름을 통과', from: '[f.followupUsdToday, f.commentLedgerRemainingUsd, f.firstCommentReserveUsd, f.perCallReserveUsd]', to: '[f.followupUsdToday, f.commentLedgerRemainingUsd, f.perCallReserveUsd]' },
  { name: '삭제 뒤 live 순번 재사용', from: 'ordinal: historicalPersonaCount + 1', to: 'ordinal: personaCount + 1' },
  { name: '자동 첫 댓글 요구 제거', from: "if (!livePersona.some((c) => c.provenance === 'auto')) {", to: 'if (false) {' },
  { name: '깨진 출처(broken) BLOCK 제거', from: "c.provenance === 'broken' || ", to: '' },
  { name: '출처 모름(null) BLOCK 제거', from: " || c.provenance === null)) {", to: ')) {' },
  { name: '시간차 제거(계획의 자리)', from: '...(nowMs >= planAt ? plan.seats : [])', to: '...plan.seats' },
  { name: '🔴 시간차 제거(답 자리 — 최소 간격)', from: 'const duePeople = people.filter((s) => nowMs >= peopleAtOf(s))', to: 'const duePeople = people' },
  { name: '🔴 답 간격을 직전 Persona 댓글에서만 잰다(옛 시계 · 조건 2)', from: 'Math.max(b.lastPersonaMs, heardMsOf(s)) + FOLLOWUP_MIN_GAP_MS', to: 'b.lastPersonaMs + FOLLOWUP_MIN_GAP_MS' },
  { name: '🔴 위기 신호 판정을 부르지 않는다(조건 3)', from: "judgeCrisisSignal({ title: '', body: text })?.note ?? null", to: 'null' },
  { name: '🔴 본문 모름을 통과(위기 판정 fail-open)', from: "text === undefined ? '본문을 읽지 못했다(fail-closed)' :", to: "text === undefined ? null :" },
  { name: '식은 글 허용', from: ': nowMs - f.publishedAtMs > FOLLOWUP_POST_AGE_MAX_MS', to: ': false' },
  { name: '열린 후보 무시', from: 'if (f.hasOpenQueue) return', to: 'if (false) return' },
  { name: '계획의 자리가 실회원 댓글에 답함', from: "      if (c.commentOrigin !== 'PERSONA') return []", to: '' },
  // ── 실회원 대화(C-1 · 2026-12-12) — Persona 에게 온 말에만 · 들은 그 Persona 가 · 그 댓글 시각에서 · 차단은 안 간다 ──
  { name: '🔴 실회원끼리 사슬에도 답함', from: 'if (parent === undefined || parent.isDeleted || parent.personaId === null) return []', to: 'if (parent === undefined || parent.isDeleted) return []' },
  { name: '🔴 지운 Persona 댓글에 온 말에도 답함', from: 'if (parent === undefined || parent.isDeleted || parent.personaId === null) return []', to: 'if (parent === undefined || parent.personaId === null) return []' },
  { name: '🔴 차단한 Persona 가 답함', from: ' || (c.authorId !== null && f.memberBlocks.get(c.authorId)?.has(who) === true)', to: '' },
  // ── 실회원 글(C-2 · 2026-12-14) — 같은 엔진 · 글쓴이가 차단한 Persona 는 그 글에 가지 않는다 ──
  { name: '🔴 C-2 외부로 보내지 않는 글도 잇는다', from: 'if (f.externalSendAllowed !== true) {', to: 'if (f.externalSendAllowed === null) {' },
  { name: '🔴 C-2 글쓴이가 차단한 Persona 를 제외 목록에 안 넣음', from: 'const onPost = new Set<string>(authorBlockedOf(f))', to: 'const onPost = new Set<string>()' },
  { name: '🔴 C-2 글쓴이가 차단한 Persona 가 다시 답글 자리에 섬', from: ' && !blocked.has(who)', to: '' },
  { name: '🔴 C-2 글쓴이가 차단한 Persona 가 답 자리에 섬', from: 'if (authorBlocked.has(who) || ', to: 'if (' },
  { name: '🔴 답 자리 마감 제거', from: 'if (nowMs - c.createdAt.getTime() > FOLLOWUP_POST_AGE_MAX_MS) return []', to: '' },
  { name: '🔴 답 자리 마감을 글 공개 시각에서', from: 'if (nowMs - c.createdAt.getTime() > FOLLOWUP_POST_AGE_MAX_MS) return []', to: 'if (nowMs - (f.publishedAtMs ?? 0) > FOLLOWUP_POST_AGE_MAX_MS) return []' },
  { name: '🔴 답 자리가 말하는 횟수를 무시', from: "if (turnsOf(who) >= (who === author ? PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX : PERSONA_OTHER_TURNS_PER_POST_MAX)) return []", to: '' },
  { name: '🔴 답 자리가 이미 답한 말에 또 답함', from: '      const o = replyTargetOpen(f, c, consumed)\n      if (!o.ok) return []\n      const speaker', to: "      const o = { threadRootId: c.id }\n      const speaker" },
  { name: '🔴 답 자리를 아무 Persona 에게', from: "const speaker: FollowupSpeaker = { kind: who === author ? 'author' : 'returning', personaId: who }", to: "const speaker: FollowupSpeaker = { kind: 'other' }" },
  { name: '🔴 실회원 말을 회차 맨 뒤로(답 자리 우선 제거)', from: 'Number(b.go.answersPeople) - Number(a.go.answersPeople)\n', to: '0\n' },
  { name: '🔴 계획을 다 채운 글은 답하지 않음(옛 STOP)', from: "if (b.planClosed !== null && people.length === 0) return", to: 'if (b.planClosed !== null) return' },
  { name: '🔴 발행 재판정이 답 자리를 안 봄', from: 'const here = [...peopleSeatsOf(f.post, f.nowMs), ', to: 'const here = [' },
  { name: '🔴 답 자리가 총 상한을 무시', from: "  if (f.comments.filter((c) => !c.isDeleted && c.commentOrigin === 'PERSONA').length >= FOLLOWUP_TOTAL_PER_POST_MAX) return []\n", to: '' },
  { name: '🔴 답 자리를 계획 최대(12)에서 닫는다(구조 상한 20 이 아니다)', from: "  if (f.comments.filter((c) => !c.isDeleted && c.commentOrigin === 'PERSONA').length >= FOLLOWUP_TOTAL_PER_POST_MAX) return []\n", to: "  if (f.comments.filter((c) => !c.isDeleted && c.commentOrigin === 'PERSONA').length >= 12) return []\n" },
  { name: '신고 댓글에 답함', from: 'if (c.reported !== false) return', to: 'if (false) return' },
  { name: '이미 답한 댓글에 또 답함(같은 대상 재소비)', from: 'if (consumed.has(c.id)) return', to: 'if (false) return' },
  { name: '실회원·지운 답을 소비로 안 봄', from: 'f.comments.filter((c) => c.parentId !== null)', to: "f.comments.filter((c) => c.commentOrigin === 'PERSONA' && !c.isDeleted && c.parentId !== null)" },
  { name: 'profile 판 검사 제거', from: 'if (p.v !== FOLLOWUP_PROFILE_VERSION) return', to: 'if (false) return' },
  { name: 'profile 단계 대조 제거', from: 'if (p.stage !== FOLLOWUP_PROFILE_ALL_STAGES && p.stage !== runtimeStage) {', to: 'if (false) {' },
  { name: '운영 공통 profile 지원 제거', from: 'p.stage !== FOLLOWUP_PROFILE_ALL_STAGES && p.stage !== runtimeStage', to: 'p.stage !== runtimeStage' },
  { name: 'profile 하루 건수 검사 제거', from: 'if (!isPosInt(p.dailyCount)) return', to: 'if (false) return' },
  { name: 'profile USD 검사 제거', from: "if (typeof p.dailyUsd !== 'number' || !Number.isFinite(p.dailyUsd) || p.dailyUsd <= 0) {", to: 'if (false) {' },
  { name: 'profile 회차>하루 허용', from: ' || p.runMax > p.dailyCount', to: '' },
  { name: 'profile 사람 승인 검사 제거', from: "if (typeof p.approvedBy !== 'string' || p.approvedBy.trim() === '' || p.approvedBy.trim().startsWith('machine:')) {", to: 'if (false) {' },
  { name: 'profile 기계 승인 허용', from: " || p.approvedBy.trim().startsWith('machine:')", to: '' },
  { name: 'profile 승인 시각 검사 제거', from: "if (typeof p.approvedAt !== 'string' || !Number.isFinite(Date.parse(p.approvedAt))) {", to: 'if (false) {' },
  { name: 'profile 무시하고 40건 고정', from: 'const countLeft = Math.max(0, P.dailyCount -', to: 'const countLeft = Math.max(0, 40 -' },
  { name: 'Persona 상한을 profile 대신 고정 3', from: 'c.followupsToday < perPersonaDailyMax)', to: 'c.followupsToday < 3)' },
  { name: '사슬 깊이 제거', from: 'if (ctx.chain.length + 1 > FOLLOWUP_CHAIN_MAX) return', to: 'if (false) return' },
  { name: '같은 Persona 반복 허용', from: '&& !excluded.has(c.personaId)', to: '' },
  { name: 'Persona 하루 상한 제거', from: '&& c.followupsToday < perPersonaDailyMax', to: '' },
  { name: '카드 상한 찬 후보 허용', from: '    if (p.capBlocked !== null) return []\n', to: '' },
  { name: '글쓴이 카드 상한 사유 제거', from: '  if (a.capBlocked !== null) return', to: '  if (false) return' },
  { name: '글쓴이 제외 제거', from: 'if (f.authorPersonaId !== null) onPost.add(f.authorPersonaId)', to: '' },
  { name: '중복 문장 허용', from: '>= FOLLOWUP_DUP_JACCARD_MAX)', to: '>= 2)' },
  { name: '같은 도입 허용', from: "blockers.push('🔴 다른 Persona 댓글과 도입이 같다'); break", to: 'continue' },
  { name: '자체 표식 상수 부활', from: 'import type { PersonaCommentProvenance } from', to: "export const FOLLOWUP_DECIDED_BY = 'machine:persona-comment-followup'\nimport type { PersonaCommentProvenance } from" },
  { name: '깨진 추가 댓글(followup-broken) BLOCK 제거', from: " || c.provenance === 'followup-broken'", to: '' },
  { name: '🔴 대화 감사 브레이크 제거', from: '  if (!audit.ok) blockers.push(audit.reason)', to: '' },
  { name: '대화 감사 FAIL 사유 누락', from: "if (a.verdict === 'FAIL') {", to: 'if (false) {' },
  { name: '대화 감사 PASS 인데 코드 있음 허용', from: ' || a.codes.length > 0', to: '' },
  { name: '대화 감사 없음을 PASS 로', from: "if (raw === null || raw === undefined || typeof raw !== 'object') {", to: "if (raw === null || raw === undefined) return { ok: true }\n  if (typeof raw !== 'object') {" },
  { name: '도장 열쇠 대조 제거', from: 'if (followupKeyOf(expect.postId, s.ordinal) !== expect.dedupKey)', to: 'if (false)' },
  { name: '사건 순번을 live 구조 상한으로 오인', from: 'if (!isCount(s.ordinal) || s.ordinal < 2)', to: 'if (!isCount(s.ordinal) || s.ordinal < 2 || s.ordinal > FOLLOWUP_TOTAL_PER_POST_MAX)' },
  // ── 회차 순서 — 진척률(추가 ÷ (계획 크기 − 1)) 낮은 글부터 (2026-11-25 밤 4) ──
  { name: '🔴 진척률 정렬 제거', from: 'a.go.extrasSoFar * (b.go.planSize - 1) - b.go.extrasSoFar * (a.go.planSize - 1)\n    ||', to: '0 ||' },
  { name: '🔴 진척률 → 옛 추가 수 정렬(큰 계획 글이 뒤로 밀린다)', from: 'a.go.extrasSoFar * (b.go.planSize - 1) - b.go.extrasSoFar * (a.go.planSize - 1)\n    ||', to: 'a.go.extrasSoFar - b.go.extrasSoFar\n    ||' },
  // ── 원천 댓글 수 — 판정이 그 글의 원천 수를 계획에 넘긴다(리듬 P1 · 옛 뜨거운 글 자리) ──
  { name: '🔴 원천 수 무시(계획 크기를 고정 원천으로)', from: 'const planSize = threadSizeOf(f.postId, f.sourceComments)', to: 'const planSize = threadSizeOf(f.postId, 6)' },
  { name: '🔴 원천 판독 무시(자리를 다른 크기 계획으로 — 실회원 글이 크기 3 계획의 자리를 잃는다)', from: 'planSlotAt(threadPlanOf(f.postId, f.sourceComments, f.publishedAtMs), ordinal)', to: 'planSlotAt(threadPlanOf(f.postId, 6, f.publishedAtMs), ordinal)' },
  { name: '🔴 자리 시각을 공개 시각이 아닌 시각에서 잰다', from: 'planSlotAt(threadPlanOf(f.postId, f.sourceComments, f.publishedAtMs), ordinal)', to: 'planSlotAt(threadPlanOf(f.postId, f.sourceComments, f.publishedAtMs - 3_600_000), ordinal)' },
  { name: '🔴 원천 수 모름을 큰 계획으로 지어낸다', from: 'const planSize = threadSizeOf(f.postId, f.sourceComments)', to: 'const planSize = threadSizeOf(f.postId, f.sourceComments ?? 20)' },
  { name: '🔴 출처 문맥 null 글 격리 제거', from: 'if (f.operational === null) blocked.push', to: 'if (false) blocked.push' },
  { name: '🔴 최신 글 우선 제거(hash-only 정렬 복원)',
    from: "(b.publishedAtMs ?? 0) - (a.publishedAtMs ?? 0)\n    || (a.postId < b.postId ? -1 : a.postId > b.postId ? 1 : 0)",
    to: "unitOf('followup-order', a.postId, String(a.go.ordinal)) - unitOf('followup-order', b.postId, String(b.go.ordinal))" },
  { name: '관계 이상 BLOCK 제거', from: "blockedAuthorIds: new Set() }).anomalies.length > 0)", to: "blockedAuthorIds: new Set() }).anomalies.length > 99)" },
  // ── H1 실패 분류 · 최소 범위 격리 · KST 자정 · 같은 회차 재선정 후보 ──
  { name: '🔴 H1 Persona 실패 격리 제거(실패 Persona 반복)', from: "if (code === 'FU_PERSONA_DAY') iso.personaCodes.add(e.personaCode)", to: "if (code === 'FU_PERSONA_DAY') { /* 변이 */ }" },
  { name: '🔴 H1 Persona 실패를 글 전체 격리로 넓힘', from: "if (code === 'FU_PERSONA_DAY') iso.personaCodes.add(e.personaCode)", to: "if (code === 'FU_PERSONA_DAY') { iso.personaCodes.add(e.personaCode); iso.postIds.add(e.postId) }" },
  { name: '🔴 H1 글 실패를 Persona 격리로 오인', from: "else if (code === 'FU_POST_DAY') iso.postIds.add(e.postId)", to: "else if (code === 'FU_POST_DAY') iso.personaCodes.add(e.personaCode)" },
  { name: '🔴 H1 쌍 실패를 Persona 격리로 넓힘', from: "else if (code === 'FU_COMBO_DAY' || code === 'FU_HALT') iso.postPersonaKeys.add(postPersonaKeyOf(e))", to: "else if (code === 'FU_COMBO_DAY' || code === 'FU_HALT') iso.personaCodes.add(e.personaCode)" },
  { name: '🔴 H1 일시 실패도 격리', from: "else if (code === 'FU_COMBO_DAY' || code === 'FU_HALT') iso.postPersonaKeys.add(postPersonaKeyOf(e))", to: "else if (code !== null) iso.postPersonaKeys.add(postPersonaKeyOf(e))" },
  { name: '🔴 H1 일시 provider 를 쌍 실패로 오분류', from: "if (transientProviderError(c) || TRANSIENT_PROVIDER_CODES.has(c) || c.startsWith('LEDGER_BLOCKED')) return 'FU_TRANSIENT'", to: "if (transientProviderError(c) || TRANSIENT_PROVIDER_CODES.has(c) || c.startsWith('LEDGER_BLOCKED')) return 'FU_COMBO_DAY'" },
  { name: 'H1 장부 차단 일시 분류 제거', from: " || c.startsWith('LEDGER_BLOCKED')) return 'FU_TRANSIENT'", to: ") return 'FU_TRANSIENT'" },
  { name: '🔴 H1 400 요청 거부를 일시로(같은 모양 재전송)', from: "if (requestShapeRejected(c)) return 'FU_HALT'", to: "if (requestShapeRejected(c)) return 'FU_TRANSIENT'" },
  { name: '🔴 H1 Persona 근거 실패를 쌍으로 축소', from: "if (PERSONA_PROVIDER_CODES.has(c)) return 'FU_PERSONA_DAY'", to: '' },
  { name: '🔴 H1 ⑧ 말투 실패 Persona 분류 제거', from: 'if (isVoiceFailure({ failedGates: gates }) || ', to: 'if (' },
  { name: 'H1 글 쪽 적재 실패 분류 제거', from: "if (codes.some((c) => POST_BLOCK_CODES.has(c))) return 'FU_POST_DAY'", to: '' },
  { name: 'H1 writer 글 실패 분류 제거', from: "if (POST_WRITE_CODES.has(c)) return 'FU_POST_DAY'", to: '' },
  { name: '🔴 H1 writer IO 오류를 멈춤 · 격리로', from: "if (c === 'ERROR') return 'FU_TRANSIENT'", to: '' },
  { name: 'H1 일시가 회차를 안 멈춤', from: "followupFailureHaltsRound = (c: FollowupFailureCode): boolean => c === 'FU_TRANSIENT' || c === 'FU_HALT'", to: "followupFailureHaltsRound = (c: FollowupFailureCode): boolean => c === 'FU_HALT'" },
  { name: '🔴 H1 일시 실패 재시작 불가(오격리)', from: "prev.step === 'ENQUEUED' || followupFailureCodeOf(prev) === 'FU_TRANSIENT'", to: "prev.step === 'ENQUEUED'" },
  { name: '🔴 H1 KST 자정 대신 영구 격리', from: 'kstDayStart(new Date(t)).getTime() + DAY_MS - 1', to: 'Number.MAX_SAFE_INTEGER' },
  { name: '🔴 H1 적힌 FU 코드 무시', from: 'const written = e.blockCodes.find(isFailureCode)', to: 'const written = undefined as FollowupFailureCode | undefined' },
  { name: '🔴 H1 후보 실회원 필터 제거', from: '|| p.realMember || ', to: '|| ' },
  { name: 'H1 후보 말투 능력 필터 제거', from: ' || !p.voiceCapable) return []', to: ') return []' },
  { name: '🔴 H1 후보 격리 필터 제거', from: 'if (followupIsolationReason(i.isolation, { postId: i.postId, personaCode: p.code }) !== null) return []', to: '' },
  { name: '🔴 막힌 자리를 글쓴이가 대신 섬(글쓴이 답글 두세 번)', from: "(['post', 'reply'] as const)", to: "(['author', 'post', 'reply'] as const)" },
  { name: '🔴 H1 후보 이번 회차 사용 Persona 재선택', from: 'if (i.usedPersonaIds.has(p.personaId)) return []', to: '' },
  { name: '🔴 H1 예비 호출 무제한', from: 'return allowed * (1 + FOLLOWUP_SPARE_PER_SLOT)', to: 'return allowed * 100' },
  // ── 활동 시간(2026-12-11 리듬 P4) — 새 사람 자리는 카드 activeHours 안인 사람만 · null 통과 · 글쓴이 자리 무시 ──
  { name: '🔴 활동 시간 밖 사람도 새 사람 자리에 선다(필터 제거)', from: '    && c.activeNow !== false\n', to: '' },
  { name: '🔴 판독이 끝 시를 포함([s,e])', from: 'return activeHours.some(([start, end]) => hour >= start && hour < end)', to: 'return activeHours.some(([start, end]) => hour >= start && hour <= end)' },
  { name: '🔴 빈 pool 사유에서 「활동 시간」을 뺀다(A4)', from: '하루 상한·자격·활동 시간)', to: '하루 상한·자격)' },
  { name: '🔴 activeHours null 을 배제(사실 부재를 fail-closed 로)', from: 'activeNow: p.activeHours === null || inActiveHoursKst', to: 'activeNow: p.activeHours !== null && inActiveHoursKst' },
  { name: '🔴 활동 시간을 KST 대신 UTC 시로 잼', from: 'Math.floor((nowMs - kstDayStart(new Date(nowMs)).getTime()) / 3_600_000)', to: 'new Date(nowMs).getUTCHours()' },
  { name: '🔴 활동 시간 끝 시각 포함([시작, 끝])', from: 'hour >= start && hour < end', to: 'hour >= start && hour <= end' },
  { name: '🔴 글쓴이 답글 자리도 활동 시간을 묻는다', from: 'return a !== undefined && a.eligible && isCount(a.followupsToday)', to: 'return a !== undefined && a.eligible && a.activeNow !== false && isCount(a.followupsToday)' },
  // ── 한 후보의 실패가 글을 멈추지 않는다 ──
  { name: '🔴 ⑧ 미실행 꼬리표로 Persona 하루 격리 재도입', from: "new Set(['PERSONA_NOT_ACTIVE', 'PERSONA_REAL_MEMBER'])", to: "new Set(['BOOTSTRAP_CLAIM_INVALID', 'PERSONA_NOT_ACTIVE', 'PERSONA_REAL_MEMBER'])" },
  { name: '🔴 첫 자리가 막히면 글이 멈춤(다음 자리로 안 감)', from: '  for (const seat of i.go.seats) {', to: '  for (const seat of i.go.seats.slice(0, 1)) {' },
  { name: '🔴 준비에 실패한 사람에서 멈춤(다음 사람으로 안 감)', from: '      why.push(r.reason)\n', to: '      why.push(r.reason)\n      break\n' },
  { name: '🔴 글쓴이 자기 글 하루 격리 유지', from: '.filter((k) => !own.has(k))', to: '' },
  { name: '🔴 오늘 실패한 역할 조합을 다시 고름', from: '.filter((e) => !FOLLOWUP_ATTEMPT_LANE.replaceableOnRestart(e)).map(attemptKeyOf))', to: '.filter(() => false).map(attemptKeyOf))' },
  { name: '🔴 시작 기록 방어선이 글쓴이의 다른 역할 재시도를 막음', from: 'followupIsolationReason({ ...iso, postPersonaKeys: new Set() }, e)', to: 'followupIsolationReason(iso, e)' },
  { name: '🔴 닫힌 행 열쇠가 자리 열쇠 모양 그대로', from: 'return `${FOLLOWUP_CLOSED_KEY_PREFIX}${dedupKey', to: 'return `${FOLLOWUP_KEY_PREFIX}${dedupKey' },
  { name: '설 사람이 없을 때 글쓴이 실제 사유 누락', from: 'why.push(authorWhy === null ? pick.reason : `${pick.reason} — ${authorWhy}`)', to: 'why.push(pick.reason)' },
  // ── 대화 계획 — 자리 · 사람 · 간격 ──
  { name: '🔴 계획 크기를 넘겨도 잇기', from: 'const planClosed = personaCount >= planSize ?', to: 'const planClosed = false ?' },
  { name: '🔴 계획의 자리 목표 시각 무시(최소 간격만)', from: 'const planAt = slotDueAtMs(plan.atMs, b.lastPersonaMs)', to: 'const planAt = b.lastPersonaMs + FOLLOWUP_MIN_GAP_MS' },
  { name: '🔴 계획의 자리가 최소 간격을 무시(목표 시각만)', from: 'const planAt = slotDueAtMs(plan.atMs, b.lastPersonaMs)', to: 'const planAt = plan.atMs' },
  { name: '🔴 발행 재판정이 자리 목표 시각을 안 본다(생성 판정과 다른 식)', from: 'const planDue = plan !== null && f.nowMs >= slotDueAtMs(plan.atMs, b.lastPersonaMs)', to: 'const planDue = plan !== null' },
  { name: '🔴 계획이 정한 자리 종류를 먼저 서 보지 않음', from: "[slot.kind, ...(['post', 'reply'] as const).filter((k) => k !== slot.kind)]", to: "['post', 'reply', slot.kind]" },
  { name: '글쓴이 답글 3회 상한 제거', from: 'turnsOf(author) >= PERSONA_AUTHOR_FOLLOWUPS_PER_POST_MAX', to: 'false' },
  { name: '🔴 한 사람 두 번 상한 제거(세 번째로 돌아옴)', from: 'turnsOf(who) < PERSONA_OTHER_TURNS_PER_POST_MAX', to: 'true' },
  { name: '🔴 글쓴이가 자기 댓글에 답하러 돌아옴', from: 'who !== null && who !== author && who !== x.c.personaId', to: 'who !== null && who !== x.c.personaId' },
  { name: '🔴 정해진 사람의 자리를 아무나', from: "  if (speaker.kind !== 'other') {\n    // 🔴 정해진 사람의 자리", to: "  if (false) {\n    // 🔴 정해진 사람의 자리" },
  // ── 발행 트랜잭션 판정 ──
  { name: '🔴 트랜잭션 — 지금 자리가 아닌 대상(고아 · 닫힌 대상) 허용', from: 'if (here.length === 0) blockers.push(', to: 'if (false) blockers.push(' },
  { name: '🔴 트랜잭션 — 정해진 사람의 자리에 다른 Persona 허용', from: "} else if (!here.some((s) => s.speaker.kind === 'other')) blockers.push(", to: '} else if (false) blockers.push(' },
  { name: '🔴 트랜잭션 일반 Persona 반복 허용', from: '  else if (b.onPost.has(f.candidatePersonaId)) blockers.push', to: '  else if (false) blockers.push' },
  { name: '🔴 트랜잭션 스위치 재판독 제거', from: '  if (!f.switch.enabled) blockers.push(f.switch.reason)\n  if (f.commentStage', to: '  if (f.commentStage' },
  { name: '트랜잭션 사람 발행 허용', from: "if (f.actor !== 'automation') blockers.push", to: 'if (false) blockers.push' },
  { name: '트랜잭션 PENDING 외 허용', from: "if (f.queueStatus !== 'PENDING') blockers.push", to: 'if (false) blockers.push' },
  { name: '트랜잭션 열쇠 모양 무시', from: 'if (!isFollowupKey(f.dedupKey)) blockers.push', to: 'if (false) blockers.push' },
  { name: '🔴 트랜잭션 profile 하루 상한 무시', from: 'else if (f.followupsTodayInTx >= prof.profile.dailyCount)', to: 'else if (false)' },
  { name: '트랜잭션 Persona 하루 상한 무시', from: 'else if (f.personaFollowupsTodayInTx >= prof.profile.perPersonaDailyMax)', to: 'else if (false)' },
  { name: '트랜잭션 다른 열린 후보 허용', from: 'if (f.otherOpenQueue !== false) blockers.push', to: 'if (false) blockers.push' },
  { name: '🔴 트랜잭션 순번 대조 제거', from: 'if (st.stamp.ordinal !== b.ordinal) blockers.push', to: 'if (false) blockers.push' },
  { name: '트랜잭션 최소 간격 제거', from: 'if (f.nowMs - b.lastPersonaMs < FOLLOWUP_MIN_GAP_MS) blockers.push', to: 'if (false) blockers.push' },
  { name: '🔴 글쓴이 반복 예외를 blocker가 있어도 전달', from: 'personaRepeatAllowed: ok && personaRepeatAllowed', to: 'personaRepeatAllowed' },
  // ── E6 그날 결정 ──
  { name: '🔴 표식 없음·오늘·어제가 아닌 표식 허용(이틀 낡음·다른 날짜)', from: 'if (d.markDate !== today && d.markDate !== yesterday) {', to: 'if (false) {' },
  { name: '🔴 그날 결정 전 전날 표식 거절(자정 뒤 추가 댓글 0 으로 되돌림)', from: 'if (d.markDate !== today && d.markDate !== yesterday) {', to: 'if (d.markDate !== today) {' },
  { name: '🔴 이틀 전 표식을 어제로 받음', from: 'const yesterday = kstDateString(new Date(now.getTime() - 864e5))', to: 'const yesterday = kstDateString(new Date(now.getTime() - 2 * 864e5))' },
  { name: '정본 밖 단계 허용', from: 'if (!isRuntimeStage(d.release) || !isRuntimeStage(d.capacity)) return', to: 'if (false) return' },
  { name: '🔴 공개 > 천장 허용', from: 'if (RUNTIME_STAGES.indexOf(d.release) > RUNTIME_STAGES.indexOf(d.capacity)) {', to: 'if (false) {' },
  // 🔴 2026-12-16 — Persona 글에 바로 단 실사용자 말(최상위)에는 글쓴 Persona 가 답한다
  { name: '🔴 최상위 실사용자 말에 답 자리를 열지 않는다(옛 식)', from: '        if (author === null) return []\n        who = author\n', to: '        return []\n' },
  { name: '🔴 글쓴이가 Persona 가 아닌 글에도 최상위 답 자리를 연다', from: '        if (author === null) return []\n        who = author\n', to: '        who = author as string\n' },
]

/**
 * 🔴 러너 배선 변이 — 러너 원문을 바꾼 사본을 `FOLLOWUP_RUN_SOURCE` 로 주입한다(검사는 그 원문을 읽어 배선을 잰다).
 *    모듈은 그대로다 — 원문 배선 검사가 살아 있는지만 본다.
 */
const runSource = readFileSync(join(here, 'lib/persona-comment-followup-run.mts'), 'utf-8')
const RUN_MUTATIONS: Mutation[] = [
  { name: '🔴 러너가 위기 신호 자리를 빼지 않는다(호출 제거 · 조건 3)', from: '      const h = holdCrisisPeopleSeats(v, f.comments, (id) => contentOf.get(id))\n', to: '      const h = { go: v, peopleSeats: 0, people: [] as string[], held: [] as { commentId: string; note: string }[] }\n' },
  { name: '🔴 러너가 관측 줄을 0 일 때 안 찍는다(조건 4)', from: '  lines.push(`실회원 답 자리 ${peopleSeatsSeen}', to: '  if (peopleSeatsSeen > 0) lines.push(`실회원 답 자리 ${peopleSeatsSeen}' },
  { name: '🔴 러너가 답 적재를 안 센다(조건 4)', from: 'peopleTargetIds.has(p.go.target.commentId)) peopleEnqueued += 1', to: 'peopleTargetIds.has(p.go.target.commentId)) peopleEnqueued += 0' },
  { name: '🔴 러너가 위기 신호 실회원 글을 건너뛰지 않는다(C-2 결정 c)', from: "        postCrisisHolds.push({ lane: 'member-post', postId: p.id, targetId: p.id, note: crisis })\n        continue\n", to: "        postCrisisHolds.push({ lane: 'member-post', postId: p.id, targetId: p.id, note: crisis })\n" },
  { name: '🔴 러너가 실회원 글 관측 줄을 0 일 때 안 찍는다(C-2 조건 g)', from: '  lines.push(`추가 댓글 · 실회원 글 대상 ${memberPostsSeen}', to: '  if (memberPostsSeen > 0) lines.push(`추가 댓글 · 실회원 글 대상 ${memberPostsSeen}' },
  { name: '🔴 러너가 실회원 글 적재를 안 센다(C-2 조건 g)', from: '      if (memberPostIds.has(input.post.id)) memberPostEnqueued += 1\n', to: '' },
  { name: '🔴 러너가 실회원 글 위기를 알리지 않는다', from: 'await deps.crisisNotify(allCrisisHolds)', to: 'await deps.crisisNotify(crisisHolds)' },
  { name: '🔴 러너 후보 조회가 최상위 실사용자 말이 온 Persona 글을 다시 읽지 않는다', from: '        { personaId: { not: null }, comments: { some: {\n', to: '        { personaId: { equals: \'__none__\' }, comments: { some: {\n' },
]

const dir = mkdtempSync(join(tmpdir(), 'followup-mut-'))
const run = (code: string, tag: string): number => {
  const file = join(dir, `followup-${tag}.ts`)
  writeFileSync(file, code)
  const r = spawnSync('npx', ['tsx', join(here, 'persona-comment-followup-check.mts')], {
    env: { ...process.env, FOLLOWUP_MODULE: file }, encoding: 'utf-8',
  })
  return r.status ?? 99
}
const runWithRunSource = (code: string, tag: string): number => {
  const file = join(dir, `run-${tag}.mts`)
  writeFileSync(file, code)
  const r = spawnSync('npx', ['tsx', join(here, 'persona-comment-followup-check.mts')], {
    env: { ...process.env, FOLLOWUP_RUN_SOURCE: file }, encoding: 'utf-8',
  })
  return r.status ?? 99
}

let bad = 0
try {
  const base = run(source, 'base')
  console.log(`${base === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base})`)
  if (base !== 0) bad++
  MUTATIONS.forEach((m, i) => {
    if (!source.includes(m.from)) {
      bad++
      console.log(`❌ [${m.name}] 변이 자리를 찾지 못했다 — 하네스가 낡았다`)
      return
    }
    const code = run(source.replace(m.from, m.to), String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
  RUN_MUTATIONS.forEach((m, i) => {
    if (!runSource.includes(m.from)) {
      bad++
      console.log(`❌ [${m.name}] 러너 변이 자리를 찾지 못했다 — 하네스가 낡았다`)
      return
    }
    const code = runWithRunSource(runSource.replace(m.from, m.to), String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length + RUN_MUTATIONS.length}개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
