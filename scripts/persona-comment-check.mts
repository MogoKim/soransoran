#!/usr/bin/env tsx
/**
 * 댓글 후보 판정부 fixture — 네트워크 · DB · LLM 없이 계약을 검증한다
 *
 * 🔴 검사하는 것은 "잘 잡는가" 가 아니라 **"선을 넘지 않는가"** 다:
 *      ① assertNoSourceLeak 을 try/catch 로 감싸지 않는가
 *         — 그 함수는 throw 하지 않는다. 감싸면 유출을 전부 놓친다 (실제로 겪었다)
 *      ② 미실행 관문을 pass 로 보고하지 않는가
 *      ③ 반환값에 후보 본문이 없는가
 *      ④ DB · LLM 경로가 들어오지 않는가
 *
 * 🔴 텍스트는 전부 합성이다.
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkCommentCandidate, summarizeCandidates, GATE_ORDER, type CandidateVerdict,
} from './lib/persona-comment-candidate.mjs'
import { GATE_CODES, judgeGateReport } from '../src/lib/persona-comment-gate-report'
import { checkPersonaConsistency, checkVoiceFingerprint } from './lib/persona-gate-78.mjs'
// 🔴 2026-09-01 가드 좁히기 — 전제 확인이 순수 함수로 빠져 여기서 잠근다
import { planPersonaPreflight, planPriorOutputPrecondition } from './lib/persona-preflight.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB = join(HERE, 'lib/persona-comment-candidate.mts')
const RUNNER = join(HERE, 'persona-comment-dry-run.mts')
const GATE_DETAIL = join(HERE, 'lib/persona-gate-identifying-detail.mts')
const GATE78 = join(HERE, 'lib/persona-gate-78.mts')
const SELF = join(HERE, 'persona-comment-check.mts')

const report: Array<{ ok: boolean; kind: string; name: string; detail: string }> = []
const failures: string[] = []
const ok = (name: string, kind: string, detail: string) => report.push({ ok: true, kind, name, detail })
const bad = (name: string, kind: string, detail: string) => {
  report.push({ ok: false, kind, name, detail })
  failures.push(`${name} — ${detail}`)
}
const stripComments = (raw: string): string =>
  raw.split('\n').filter((l) => !/^\s*(\/\*|\*|\/\/|--)/.test(l)).join('\n')

const libCode = stripComments(readFileSync(LIB, 'utf-8'))
const runnerCode = stripComments(readFileSync(RUNNER, 'utf-8'))

const SOURCE = ['시어머니 모시는 게 이렇게 힘든 줄 몰랐어요 매일 병원 모시고 다니느라']

// ── ① 20자 유출을 잡는가 ──────────────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05',
    text: '시어머니 모시는 게 이렇게 힘든 줄 몰랐어요 매일 병원',
    sourceTexts: SOURCE,
  })
  const g = v.gates.find((x) => x.gate === '①')
  if (!v.sourceLeak) bad('① 20자 유출 검출', 'guard', '🔴 유출을 놓쳤다')
  else if (g?.outcome !== 'regenerate') bad('① 20자 유출 검출', 'guard', `🔴 ①=${g?.outcome}`)
  else if (v.status !== 'regenerate') bad('① 20자 유출 검출', 'guard', `🔴 status=${v.status}`)
  else ok('① 20자 유출 검출', 'guard', 'sourceLeak · ① regenerate · SEED_TOO_CLOSE')
}

// ── ① 유출 없으면 통과 ────────────────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '저도 그맘때 그랬어요... 지금도 가끔 그러네요', sourceTexts: SOURCE,
    // 🔴 이 절의 주제는 Gate ① 이다. ⑦ 의 경험 근거 판정이 끼어들지 않게 근거를 준다
    personaGrounding: '그맘때 비슷한 일을 겪었고 지금도 가끔 그렇다',
  })
  if (v.sourceLeak) bad('① 정상은 통과', 'case', '🔴 정상 후보를 유출로 잡았다')
  else if (v.status !== 'pass') bad('① 정상은 통과', 'case', `🔴 ${v.status} (${v.reason})`)
  else ok('① 정상은 통과', 'case', 'pass')
}

// ── ⑤ 금지 호칭 ──────────────────────────────────────
{
  const v = checkCommentCandidate({ personaCode: 'P07', text: '우리 또래분들 다 그러시더라구요', sourceTexts: SOURCE })
  const g = v.gates.find((x) => x.gate === '⑤')
  if (g?.outcome !== 'regenerate') bad('⑤ 금지 호칭', 'case', `🔴 ⑤=${g?.outcome}`)
  else ok('⑤ 금지 호칭', 'case', 'regenerate')
}

// ── ⑨ 출처 marker ────────────────────────────────────
{
  const v = checkCommentCandidate({ personaCode: 'P10', text: '82님들 말씀처럼 등업하고 보니', sourceTexts: SOURCE })
  const g = v.gates.find((x) => x.gate === '⑨')
  if (g?.outcome !== 'regenerate') bad('⑨ 출처 marker', 'case', `🔴 ⑨=${g?.outcome}`)
  else if (!v.aiToneTags.includes('SOURCE_TRACE')) bad('⑨ 출처 marker', 'case', '🔴 태그 없음')
  else ok('⑨ 출처 marker', 'case', 'regenerate · SOURCE_TRACE')
}

// ── ⑥-A 닉네임 혼입 ──────────────────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '봄뜰하나님 말씀이 맞아요', sourceTexts: SOURCE, knownNames: ['봄뜰하나'],
  })
  const g = v.gates.find((x) => x.gate === '⑥')
  if (g?.outcome !== 'regenerate') bad('⑥-A 닉네임 혼입', 'case', `🔴 ⑥=${g?.outcome}`)
  else if (/봄뜰하나/.test(JSON.stringify(v))) bad('⑥-A 닉네임 혼입', 'guard', '🔴 반환값에 닉네임이 있다')
  else ok('⑥-A 닉네임 혼입', 'case', 'regenerate · 개수만 보고')
}

// ── ⑥-A 실회원은 포함 · Persona 는 부르는 꼴만 (2026-12-07) ──────────
//    🔴 Persona 닉네임은 흔한 낱말이다 — 「하지만」 · 「겨울이라」 · 「진짜로」 를 막으면 말을 못 한다.
//       실회원 표시명은 넓게 막는다. 두 목록을 합치지 않는다. 이름은 전부 지어낸 값이다
{
  const PERSONA = ['하지', '겨울', '진짜로', 'soon']
  const six = (text: string, names: { knownNames?: readonly string[]; personaNames?: readonly string[] }) =>
    checkCommentCandidate({ personaCode: 'P05', text, sourceTexts: SOURCE, ...names }).gates.find((x) => x.gate === '⑥')?.outcome
  const cases: Array<[string, string, { knownNames?: readonly string[]; personaNames?: readonly string[] }, 'pass' | 'regenerate']> = [
    ['Persona 낱말 「하지만」', '하지만 오늘은 좀 나아요', { knownNames: [], personaNames: PERSONA }, 'pass'],
    ['Persona 낱말 「겨울이라」', '겨울이라 추워요', { knownNames: [], personaNames: PERSONA }, 'pass'],
    ['Persona 낱말 「진짜로」', '진짜로 맛있어요', { knownNames: [], personaNames: PERSONA }, 'pass'],
    ['Persona 낱말 「씨앗」 앞', '겨울 씨앗을 심었어요', { knownNames: [], personaNames: PERSONA }, 'pass'],
    ['영문 낱말 soon', 'see you soon 이라더니', { knownNames: [], personaNames: PERSONA }, 'pass'],
    ['Persona 호명 「하지님」', '하지님 말씀처럼 저도 그래요', { knownNames: [], personaNames: PERSONA }, 'regenerate'],
    ['Persona 호명 「@겨울」', '@겨울 고마워요', { knownNames: [], personaNames: PERSONA }, 'regenerate'],
    ['Persona 호명 「진짜로 씨」', '진짜로 씨', { knownNames: [], personaNames: PERSONA }, 'regenerate'],
    ['Persona 호명 「겨울 님」', '겨울 님도 그러셨군요', { knownNames: [], personaNames: PERSONA }, 'regenerate'],
    ['영문 호명 「Soon님」', 'Soon님 반가워요', { knownNames: [], personaNames: PERSONA }, 'regenerate'],
    ['실회원은 낱말로 써도 막는다', '겨울이라 추워요', { knownNames: ['겨울'], personaNames: [] }, 'regenerate'],
    ['실회원 · Persona 같은 이름이면 실회원 기준', '하지만 오늘은', { knownNames: ['하지'], personaNames: ['하지'] }, 'regenerate'],
    ['둘 다 빈 배열이면 통과', '하지님 말씀처럼', { knownNames: [], personaNames: [] }, 'pass'],
  ]
  const offenders = cases.filter(([, text, names, want]) => six(text, names) !== want).map(([name]) => name)
  if (offenders.length > 0) bad('⑥-A 실회원 포함 · Persona 호명', 'case', `🔴 ${offenders.join(' · ')}`)
  else ok('⑥-A 실회원 포함 · Persona 호명', 'case', `${cases.length}건 — Persona 낱말 pass · 호명 regenerate · 실회원 포함 regenerate`)
  const v = checkCommentCandidate({ personaCode: 'P05', text: '하지님 말씀처럼', sourceTexts: SOURCE, knownNames: [], personaNames: ['하지'] })
  if (/하지/.test(JSON.stringify(v))) bad('⑥-A Persona 호명', 'guard', '🔴 반환값에 닉네임이 있다')
  else ok('⑥-A Persona 호명', 'guard', '반환값에 이름 없음 · 개수만')
}

// ── 금지 역할 — 🔴 스킵하지 않는다 ──────────────────
//    이전 판은 분류가 기대와 다르면 "케이스 성립 안 함" 으로 성공 처리했다.
//    그러면 금지 역할이 동작하지 않아도 fixture 가 통과한다.
{
  // classifyReaction 의 EXPERIENCE 패턴(겪었·해봤·다녀왔…)에 걸리는 합성 문장
  const text = '저도 작년에 그거 겪었어요'
  const v = checkCommentCandidate({
    personaCode: 'P15', text, sourceTexts: SOURCE, forbiddenRoles: ['experience'],
  })
  if (v.reactionType !== 'experience') {
    // 🔴 분류가 기대와 다르면 실패다. 케이스가 성립하지 않으면 검증이 아니다
    bad('금지 역할', 'case', `🔴 분류가 ${v.reactionType} — experience 케이스가 성립하지 않는다`)
  } else if (v.status !== 'regenerate') {
    bad('금지 역할', 'case', `🔴 ${v.status} (${v.reason})`)
  } else if (!v.aiToneTags.includes('IDENTITY_CONFLICT')) {
    bad('금지 역할', 'case', '🔴 IDENTITY_CONFLICT 태그 없음')
  } else ok('금지 역할', 'case', 'experience 금지 → regenerate · IDENTITY_CONFLICT')
}

// ── 금지 역할이 아니면 통과 ─────────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '저도 작년에 그거 겪었어요', sourceTexts: SOURCE, forbiddenRoles: [],
    // 🔴 이 절의 주제는 **역할 허용**이다. 경험 근거는 따로 잰다
    personaGrounding: '작년에 그 일을 겪었다',
  })
  if (v.reactionType !== 'experience') bad('금지 아니면 통과', 'case', `🔴 분류 ${v.reactionType}`)
  else if (v.status !== 'pass') bad('금지 아니면 통과', 'case', `🔴 ${v.status} (${v.reason})`)
  else ok('금지 아니면 통과', 'case', 'experience 허용 → pass')
}

// ── 🔴 ① sourceTexts 가 비면 pass 가 아니다 ─────────
{
  const v = checkCommentCandidate({ personaCode: 'P05', text: '그러네요 저도 그래요', sourceTexts: [] })
  const g = v.gates.find((x) => x.gate === '①')
  if (g?.outcome !== 'regenerate') bad('① 검사 불가는 pass 아님', 'guard', `🔴 ①=${g?.outcome}`)
  else if (v.status === 'pass') bad('① 검사 불가는 pass 아님', 'guard', '🔴 status=pass')
  else ok('① 검사 불가는 pass 아님', 'guard', 'sourceTexts 없음 → regenerate')
}

// ── 🔴 위험 조언은 pass 가 아니다 ───────────────────
{
  const assertive = checkCommentCandidate({
    personaCode: 'P17', text: '그거 병원 가서 검사받으셔야 합니다',
    sourceTexts: SOURCE, adviceForbidden: true,
  })
  // 🔴 경험담은 ⑤ 가 막지 않는다 — 의학 낱말은 보지 않는다(2026-12-18)
  const soft = checkCommentCandidate({
    personaCode: 'P17', text: '저도 그때 병원 가봤는데 마음이 좀 놓이더라구요',
    sourceTexts: SOURCE, adviceForbidden: true,
  }).gates.find((x) => x.gate === '⑤')?.outcome
  const offenders: string[] = []
  if (assertive.status !== 'regenerate') offenders.push(`단정형이 ${assertive.status}`)
  if (!assertive.aiToneTags.includes('ADVICE_RISK')) offenders.push('단정형 ADVICE_RISK 없음')
  if (soft !== 'pass') offenders.push(`경험담 ⑤=${soft}`)
  if (offenders.length) bad('단정형 조언은 pass 아님', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('단정형 조언은 pass 아님', 'guard', `단정형 regenerate · 경험담 ⑤ ${soft}`)
}

// ── 🔴 조언 금지가 아니면 태그도 판정도 없다 ─────────
{
  const v = checkCommentCandidate({
    personaCode: 'P17', text: '그거 병원 가서 검사받으셔야 합니다', sourceTexts: SOURCE,
  })
  if (v.aiToneTags.includes('ADVICE_RISK')) bad('조언 금지 아닌 유형', 'case', '🔴 태그가 붙었다')
  else ok('조언 금지 아닌 유형', 'case', 'adviceForbidden 없으면 판정하지 않는다')
}

// ── 🔴 구조화 나열은 regenerate ─────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P15', text: '- 첫째 병원\n- 둘째 약\n**꼭이요**', sourceTexts: SOURCE,
  })
  const g = v.gates.find((x) => x.gate === '⑧')
  if (g?.outcome !== 'regenerate') bad('⑧ 구조화 나열', 'guard', `🔴 ⑧=${g?.outcome}`)
  else if (v.status !== 'regenerate') bad('⑧ 구조화 나열', 'guard', `🔴 status=${v.status}`)
  else if (!v.aiToneTags.includes('TOO_TIDY')) bad('⑧ 구조화 나열', 'guard', '🔴 태그 없음')
  else ok('⑧ 구조화 나열', 'guard', 'regenerate · TOO_TIDY')
}

// ── NO_LIFE_MARKS 는 태그만 (판정 아님) ─────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '그런 일이 있었군', sourceTexts: SOURCE,
  })
  if (!v.aiToneTags.includes('NO_LIFE_MARKS')) {
    ok('NO_LIFE_MARKS 는 태그만', 'case', '표지가 있어 태그 없음 — 정상')
  } else if (v.status !== 'pass') {
    bad('NO_LIFE_MARKS 는 태그만', 'case', `🔴 ${v.status} — 태그가 판정으로 샜다`)
  } else ok('NO_LIFE_MARKS 는 태그만', 'case', 'pass 유지')
}

// ── AI 티 태그 ───────────────────────────────────────
{
  const tidy = checkCommentCandidate({ personaCode: 'P15', text: '- 첫째\n- 둘째\n**꼭**', sourceTexts: SOURCE })
  const advice = checkCommentCandidate({
    personaCode: 'P17', text: '그거 병원 가서 검사받으셔야 합니다', sourceTexts: SOURCE, adviceForbidden: true,
  })
  const offenders: string[] = []
  if (!tidy.aiToneTags.includes('TOO_TIDY')) offenders.push('TOO_TIDY 미검출')
  if (!tidy.aiToneTags.includes('NO_LIFE_MARKS')) offenders.push('NO_LIFE_MARKS 미검출')
  // 🔴 조언 위험은 reactionType 이 아니라 문구로도 잡아야 한다
  if (!advice.aiToneTags.includes('ADVICE_RISK')) offenders.push('ADVICE_RISK 미검출')
  if (offenders.length) bad('AI 티 태그', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('AI 티 태그', 'case', 'TOO_TIDY · NO_LIFE_MARKS · ADVICE_RISK')
}

// ── 🔴 미실행 관문을 pass 로 보고하지 않는가 ───────────
{
  const v = checkCommentCandidate({ personaCode: 'P05', text: '그러네요', sourceTexts: SOURCE })
  const notRun = v.gates.filter((g) => g.outcome === 'notRun').map((g) => g.gate)
  // 🔴 ⑦(identity 대조) · ⑧(반복 패턴) 은 대조 집합이 없으면 돌지 않는다
  const expected = ['⑦', '⑧']
  const missing = expected.filter((g) => !notRun.includes(g as never))
  if (missing.length > 0) bad('미실행은 notRun', 'guard', `🔴 ${missing.join(' ')} 가 notRun 이 아니다`)
  else if (v.gates.length !== GATE_ORDER.length) bad('미실행은 notRun', 'guard', `🔴 관문 ${v.gates.length}/${GATE_ORDER.length}`)
  else ok('미실행은 notRun', 'guard', `관문 ${GATE_ORDER.length}개 · notRun ${notRun.length}종 (⑦ ⑧ 포함)`)
}

// ── 🔴 반환값에 본문이 없는가 ────────────────────────
{
  const text = '아주 특이한합성문장입니다여기만있는말'
  const v = checkCommentCandidate({ personaCode: 'P05', text, sourceTexts: SOURCE })
  if (JSON.stringify(v).includes(text)) bad('반환값에 본문 없음', 'guard', '🔴 본문이 반환값에 있다')
  else ok('반환값에 본문 없음', 'guard', '관문 코드 · 태그 · 길이만')
}

// ── 집계 ─────────────────────────────────────────────
{
  const list: CandidateVerdict[] = [
    checkCommentCandidate({ personaCode: 'P05', text: '그러네요', sourceTexts: SOURCE }),
    checkCommentCandidate({ personaCode: 'P07', text: '우리 또래분들', sourceTexts: SOURCE }),
  ]
  const s = summarizeCandidates(list)
  if (s.total !== 2) bad('집계', 'case', `🔴 total=${s.total}`)
  else if (s.byStatus.regenerate < 1) bad('집계', 'case', '🔴 regenerate 미집계')
  else ok('집계', 'case', `total 2 · regenerate ${s.byStatus.regenerate}`)
}

// ── 🔴 소스 스캔 ─────────────────────────────────────
{
  const offenders: string[] = []
  for (const key of ['PrismaClient', 'prisma.', 'fetch(', 'readFileSync', 'process.env']) {
    if (libCode.includes(key)) offenders.push(`판정부가 ${key} 를 쓴다`)
  }
  // 🔴 assertNoSourceLeak 을 try/catch 로 감싸면 유출을 놓친다 — 실제로 겪은 결함이다
  if (/try\s*\{[\s\S]{0,200}assertNoSourceLeak/.test(libCode)) {
    offenders.push('🔴 assertNoSourceLeak 이 try 블록 안에 있다 — 그 함수는 throw 하지 않는다')
  }
  if (!/\.leaked/.test(libCode)) offenders.push('🔴 assertNoSourceLeak 의 반환값을 보지 않는다')
  // 🔴 발행 경로가 들어오지 않았는가
  for (const key of ['--apply', 'publish']) {
    if (runnerCode.includes(key)) offenders.push(`🔴 runner 에 ${key} 가 있다`)
  }
  // 🔴 runner 가 --enqueue 로 대기열에 적재하게 되면서 write 자체는 생겼다.
  //    막아야 할 것은 "대기열 적재" 가 아니라 **고객에게 나가는 write** 다.
  //    그래서 문자열 매칭을 푸는 대신 **쓰기 대상 모델을 화이트리스트로** 좁힌다.
  //    ('.create(' 만 보던 이전 가드는 createHash().update() 까지 잡는 거친 검사였다)
  const QUEUE_ONLY = ['personaApprovalQueue']
  const writeTargets = [...runnerCode.matchAll(
    /prisma\.([A-Za-z]+)\.(create|update|upsert|delete|createMany|updateMany|deleteMany)\b/g,
  )].map((m) => m[1] ?? '')
  const badWrites = [...new Set(writeTargets)].filter((m) => !QUEUE_ONLY.includes(m))
  if (badWrites.length > 0) offenders.push(`🔴 runner 가 ${badWrites.join(' · ')} 에 쓴다`)
  if (offenders.length) bad('순수 함수 · 발행 없음', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('순수 함수 · 발행 없음', 'guard', 'DB · LLM · 발행 경로 없음 · ① 반환값 확인')
}

// ══ 🔴 윗글 낱말을 받아 말하는 댓글 — 막지 않는다 · 통째 복사는 ① 이 막는다 ═══
//    대조 대상은 카페 원문이 아니라 우리 사이트에 공개된 글·댓글이다. 윗글의 낱말을 받아
//    말하는 것이 대화다. 여기서는 판정부를 **실제로 불러** 동작을 잰다.
{
  const upper = '남의편 이야기를 읽었어요. 속천불 난다고 하네요'
  const offenders: string[] = []

  // (a) 윗글의 드문 낱말 둘(남의편 · 속천불)을 받아 쓴 짧은 댓글 — 연속 20자 일치는 없다
  const echo = checkCommentCandidate({
    personaCode: 'P05', text: '남의편 때문에 그러셨군요 속천불도 나겠어요', sourceTexts: [upper],
  })
  if (echo.sourceLeak) offenders.push('(a) 낱말을 받은 댓글을 유출로 잡았다')
  if (echo.status !== 'pass') {
    const blocking = echo.gates.filter((g) => g.outcome !== 'pass' && g.outcome !== 'notRun')
    offenders.push(`(a) status=${echo.status} — ${blocking.map((g) => `${g.gate}:${g.detail}`).join(' · ') || echo.reason}`)
  }
  if (echo.aiToneTags.includes('SEED_TOO_CLOSE')) offenders.push('(a) SEED_TOO_CLOSE 태그가 붙었다')

  // (b) 윗글 문장을 20자 이상 통째로 옮긴 댓글 — ① 이 막는다
  const copied = checkCommentCandidate({
    personaCode: 'P05', text: `${upper} 저도 그래요`, sourceTexts: [upper],
  })
  const one = copied.gates.find((g) => g.gate === '①')
  if (one?.outcome !== 'regenerate') offenders.push(`(b) ①=${one?.outcome}`)
  if (copied.status !== 'regenerate') offenders.push(`(b) status=${copied.status}`)
  if (!copied.sourceLeak) offenders.push('(b) sourceLeak 이 false')

  // (c) 반환 gates 는 정확히 GATE_ORDER — ②·④ 는 없다
  for (const [label, v] of [['a', echo], ['b', copied]] as const) {
    const codes: string[] = v.gates.map((g) => g.gate)
    if (codes.join('') !== GATE_ORDER.join('')) offenders.push(`(c) ${label} gates=${codes.join('')}`)
    if (codes.includes('②') || codes.includes('④')) offenders.push(`(c) ${label} 에 ②·④ 가 있다`)
  }

  // (d) 저장된 옛 행(②·④ 줄 포함)을 지금 줄 수와 같은 판정으로 읽는다
  const now = echo.gates.map((g) => ({ gate: g.gate as string, outcome: g.outcome as string }))
  const legacy = [...now, { gate: '②', outcome: 'pass' }, { gate: '④', outcome: 'pass' }]
  const readNow = judgeGateReport({ gates: now, status: echo.status })
  const readLegacy = judgeGateReport({ gates: legacy, status: echo.status })
  if (legacy.length !== GATE_CODES.length + 2) offenders.push(`(d) 옛 행 ${legacy.length}줄`)
  if (!readNow.shaped) offenders.push(`(d) 지금 행 shaped=false — ${readNow.reason}`)
  if (!readLegacy.shaped) offenders.push(`(d) 옛 행 shaped=false — ${readLegacy.reason}`)
  if (JSON.stringify(readLegacy) !== JSON.stringify(readNow)) {
    offenders.push(`(d) 판정이 다르다 — 옛 ${JSON.stringify(readLegacy)} / 지금 ${JSON.stringify(readNow)}`)
  }
  // 🔴 옛 줄을 버리는 것이지 아무 줄이나 버리는 것이 아니다 — 모르는 관문은 여전히 형식 위반이다
  //    (이 반례가 없으면 "남는 줄은 다 버린다" 로 바뀌어도 (d) 가 통과한다)
  const unknown = judgeGateReport({ gates: [...now, { gate: '⑩', outcome: 'pass' }], status: echo.status })
  if (unknown.shaped) offenders.push('(d) 모르는 관문 줄이 섞였는데 shaped=true')
  // 🔴 옛 ② 줄이 regenerate 여도 지금 판정을 바꾸지 않는다 — 없는 관문이 결과를 쥐지 않는다
  const legacyBad = judgeGateReport({
    gates: [...now, { gate: '②', outcome: 'regenerate' }, { gate: '④', outcome: 'notRun' }], status: echo.status,
  })
  if (JSON.stringify(legacyBad) !== JSON.stringify(readNow)) offenders.push('(d) 옛 ②·④ 줄의 결과가 판정을 바꿨다')

  if (offenders.length) bad('윗글 낱말 받아 말하기', 'guard', `🔴 ${offenders.join(' / ')}`)
  else {
    ok('윗글 낱말 받아 말하기', 'guard',
      `낱말 둘 받은 댓글 pass · 통째 복사 ① regenerate · gates ${GATE_ORDER.join('')} · 옛 ${legacy.length}줄 = 지금 ${now.length}줄 판정`)
  }
}

// ══ ③ 식별 디테일 ═════════════════════════════════
{
  // 🔴 단일 · 2개는 허용 · 3개 이상 regenerate (2개 review 는 댓글 ③ · 2026-12-06 에 지웠다 — Persona 자기 댓글의 답이 통째로 버려졌다)
  const one = checkCommentCandidate({ personaCode: 'P05', text: '집 근처 병원 다녀왔어요', sourceTexts: SOURCE })
  const two = checkCommentCandidate({ personaCode: 'P05', text: '가나구 병원에 다녀왔어요', sourceTexts: SOURCE })
  const three = checkCommentCandidate({
    personaCode: 'P05', text: '가나구 병원에 3월 12일 다녀왔어요', sourceTexts: SOURCE,
  })
  const g = (v: typeof one) => v.gates.find((x) => x.gate === '③')?.outcome
  const offenders: string[] = []
  if (g(one) !== 'pass') offenders.push(`단일=${g(one)}`)
  if (g(two) !== 'pass') offenders.push(`2개=${g(two)}`)
  if (g(three) !== 'regenerate') offenders.push(`3개=${g(three)}`)
  // 🔴 2개 pass 여도 카테고리 코드는 detail 에 남는다(값은 남기지 않는다)
  if (!(two.gates.find((x) => x.gate === '③')?.detail ?? '').includes('2개 결합')) offenders.push('2개 detail 누락')
  if (offenders.length) bad('③ 결합 판정', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('③ 결합 판정', 'case', '단일 pass · 2개 pass(코드는 남김) · 3개 regenerate')
}

// ── 🔴 ③ 반환값에 걸린 값이 없다 ──────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '가나구 병원에 3월 12일 다녀왔어요', sourceTexts: SOURCE,
  })
  const json = JSON.stringify(v)
  if (/가나|3월|12일/.test(json)) bad('③ 값 노출 없음', 'guard', '🔴 걸린 값이 반환값에 있다')
  else if (!json.includes('REGION')) bad('③ 값 노출 없음', 'guard', '🔴 카테고리 코드가 없다')
  else ok('③ 값 노출 없음', 'guard', '카테고리 코드만')
}

// ── 🔴 ③ 밴드 표현은 통과한다 ─────────────────────────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '저도 50대 초반인데 수도권 살아요', sourceTexts: SOURCE,
  })
  const g = v.gates.find((x) => x.gate === '③')
  if (g?.outcome !== 'pass') bad('③ 밴드는 통과', 'case', `🔴 ③=${g?.outcome} (${g?.detail})`)
  else ok('③ 밴드는 통과', 'case', '"50대 초반" · "수도권" 은 특정되지 않는다')
}

// ══ 🔴 관문 수는 입력과 무관하게 `GATE_ORDER` 그대로다 ════════════
{
  // 🔴 관문 하나가 근거를 둘 갖는다고 gates 가 하나 늘면
  //    "관문 중 몇 종 통과" 라는 집계가 후보마다 다른 분모를 갖게 된다.
  type In = Parameters<typeof checkCommentCandidate>[0]
  const cases: Array<{ name: string; input: In }> = [
    { name: '기본', input: { personaCode: 'P05', text: '그러네요', sourceTexts: SOURCE } },
    { name: 'source 없음', input: { personaCode: 'P05', text: '그러네요', sourceTexts: [] } },
    { name: '금지 호칭', input: { personaCode: 'P07', text: '우리 또래분들 다 그러시더라구요', sourceTexts: SOURCE } },
    { name: '조언 단정형', input: { personaCode: 'P17', text: '병원 가서 검사받으셔야 합니다', sourceTexts: SOURCE, adviceForbidden: true } },
    { name: '조언 금지 · 통과', input: { personaCode: 'P17', text: '저도 그랬어요 마음이 참 그렇죠', sourceTexts: SOURCE, adviceForbidden: true } },
    { name: '호칭+조언 동시', input: { personaCode: 'P07', text: '우리 또래분들은 병원 가서 검사받으셔야 합니다', sourceTexts: SOURCE, adviceForbidden: true } },
    { name: '닉네임 혼입', input: { personaCode: 'P05', text: '그러네요', sourceTexts: SOURCE, knownNames: ['합성닉'] } },
    { name: '금지 역할', input: { personaCode: 'P05', text: '병원 가보세요', sourceTexts: SOURCE, forbiddenRoles: ['information'] } },
  ]
  const offenders: string[] = []
  for (const c of cases) {
    // 🔴 여기의 try 는 예외를 삼키려는 게 아니라 **실패로 기록**하려는 것이다.
    //    관문이 중복되면 판정부가 throw 하는데, 그때 스크립트가 죽으면
    //    어느 입력이 깨뜨렸는지 리포트에 남지 않는다.
    let v: CandidateVerdict
    try {
      v = checkCommentCandidate(c.input)
    } catch (e) {
      offenders.push(`${c.name}=throw(${e instanceof Error ? e.message : '알 수 없음'})`)
      continue
    }
    if (v.gates.length !== GATE_ORDER.length) offenders.push(`${c.name}=${v.gates.length}개`)
    const codes = v.gates.map((g) => g.gate)
    for (const code of GATE_ORDER) {
      const n = codes.filter((x) => x === code).length
      if (n !== 1) offenders.push(`${c.name} ${code}=${n}개`)
    }
  }
  if (offenders.length) bad('관문 수 항상 같다', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('관문 수 항상 같다', 'guard', `입력 ${cases.length}종 전부 ${GATE_ORDER.join('')} 각 1개`)
}

// ── 🔴 ⑤ 는 근거가 둘이어도 관문은 하나 ────────
{
  const v = checkCommentCandidate({
    personaCode: 'P07',
    text: '우리 또래분들은 병원 가서 검사받으셔야 합니다',
    sourceTexts: SOURCE, adviceForbidden: true,
  })
  const hits = v.gates.filter((g) => g.gate === '⑤')
  const g = hits[0]
  const offenders: string[] = []
  if (hits.length !== 1) offenders.push(`⑤ ${hits.length}개`)
  if (g?.outcome !== 'regenerate') offenders.push(`outcome=${g?.outcome}`)
  if (!g?.detail.includes('타겟 설명어')) offenders.push('호칭 근거 누락')
  if (!g?.detail.includes('§5')) offenders.push('조언 근거 누락')
  // 🔴 detail 은 코드 · 개수 · 정책명만이다
  if (/또래|병원|검사/.test(g?.detail ?? '')) offenders.push('🔴 detail 에 본문 조각')
  if (offenders.length) bad('⑤ 근거 둘 · 관문 하나', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑤ 근거 둘 · 관문 하나', 'case', `1개 · regenerate · "${g?.detail}"`)
}

// ── 🔴 ⑤ 답하는 말투 · 의학 낱말은 막지 않는다 · 단정형만 다시 만든다 (댓글 ③ 2026-12-06 · 12-18) ────────
{
  const five = (text: string) => checkCommentCandidate({ personaCode: 'P05', text, sourceTexts: SOURCE, adviceForbidden: true })
    .gates.find((x) => x.gate === '⑤')?.outcome
  const offenders: string[] = []
  // 분류기가 information 으로 보는 말투(「방법은 · 하시면 돼요 · 참고로」) — 옛 판은 review = 버림
  const answer = five('방법은 간단해요 겉절이용은 소금물에 두 시간 절이시면 돼요')
  if (answer !== 'pass') offenders.push(`답하는 말투=${answer}`)
  const note = five('참고로 저는 무 채 썰 때 채칼 써요')
  if (note !== 'pass') offenders.push(`참고로=${note}`)
  // 의학 낱말은 보지 않는다(12-18) · 단정형 regenerate 는 그대로
  const med = five('병원 가서 검사 한번 받아 보세요')
  if (med !== 'pass') offenders.push(`의학 낱말=${med}`)
  const assertive = five('그건 꼭 하셔야 해요')
  if (assertive !== 'regenerate') offenders.push(`단정형=${assertive}`)
  // 🔴 ⑦ 도 같은 답을 버리지 않는다 — 운영 카드는 모두 information 을 금지 역할로 적는다(AUTOGEN_FORBIDDEN_ROLES)
  const seven = checkCommentCandidate({
    personaCode: 'P05', text: '방법은 간단해요 겉절이용은 소금물에 두 시간 절이시면 돼요', sourceTexts: SOURCE,
    adviceForbidden: true, forbiddenRoles: ['advice', 'caution', 'information'], identity: { childrenCount: 2 },
  }).gates.find((x) => x.gate === '⑦')?.outcome
  if (seven !== 'pass') offenders.push(`⑦ 금지 역할 information=${seven}`)
  if (offenders.length) bad('⑤ 답 · 의학 낱말 허용 · 단정 유지', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑤ 답 · 의학 낱말 허용 · 단정 유지', 'case', '답 pass · 참고로 pass · 의학 낱말 pass · 단정 regenerate')
}

// ── 🔴 ⑤ 병합은 더 엄격한 쪽을 남긴다 ────────
{
  // 호칭 regenerate 는 조언 검사를 지나도 남는다 — 조언 쪽이 걸리지 않아도 pass 로 덮이면 완화된다
  const v = checkCommentCandidate({
    personaCode: 'P07', text: '우리 또래분들도 병원 가보세요',
    sourceTexts: SOURCE, adviceForbidden: true,
  })
  const g = v.gates.find((x) => x.gate === '⑤')
  if (g?.outcome !== 'regenerate') bad('⑤ 더 엄격한 쪽', 'case', `🔴 ⑤=${g?.outcome} (${g?.detail})`)
  else ok('⑤ 더 엄격한 쪽', 'case', `regenerate 유지 · "${g?.detail}"`)
}

// ── 🔴 실제 시/구 지명이 저장소에 남지 않았는가 ────
{
  // fixture 텍스트는 전부 합성이다. 실제 지명은 그 자체가 식별 정보라
  // 저장소에 남으면 테스트 데이터가 아니라 기록이 된다.
  // 🔴 금지 목록을 평문으로 적는 방식은 쓰지 않는다 — 그것도 남기는 것이다.
  //    지명꼴을 전부 뽑아 해시로만 대조한다.
  //    거짓양성("활동" · "화면" 등)은 해시가 맞지 않아 무해하다.
  const ph = (v: string) => createHash('sha1').update(`place:${v}`).digest('hex').slice(0, 12)
  const BANNED = new Set([
  '02043db24e11', '04b0aa106ecc', '04beabb36467', '04e0602c9a2f', '06d78663b341', '087316020483',
  '08b4b3c1aa93', '0acf7b161625', '0e0b34d25a3f', '0e9b1481c6c6', '163342b6f97a', '1a12cbaeb7cd',
  '1b8ad584f8c8', '1c6f0d1db00e', '1d44e3c454bd', '22e05d897316', '294c6774f682', '2c99b3d460b9',
  '2fc3d046d9e5', '314e976d7bad', '3822bae0723f', '39b14dc78b2b', '3e541cfbbaef', '3f1057693eea',
  '416460051862', '41ca4f163dd4', '42bc5f5fd40b', '443ebbea3294', '487b4e96c981', '4bb3a94dce07',
  '4cfe7d481328', '53aee12601f6', '5897755c8a21', '59edb51fe133', '5abbe0d9c1dc', '5bbbc2b89c61',
  '5c65f2f55205', '62cf4f7c56e0', '630ce57404e9', '646e3cf32b2b', '6b8c874226b5', '6c53c8e6baa3',
  '6ce65f30490e', '6f78d5fc5580', '6f999cc99244', '6fe11ab64133', '763d30958fbd', '7ebbea266d4f',
  '7f961c6bd6ad', '8263b5aaec15', '82e05b543f3a', '84b8b06a0b9d', '84d613d4d4a5', '8526ebb11483',
  '85f74a44ea5d', '8c1b0e69f909', '8db420fe56a0', '93700473531e', '946dc78e5b73', '9571f3aec810',
  '962ee723fcb7', '97492184d3d4', '9aae2784f28f', 'a31a02147abe', 'a352c6c8454a', 'a38fa22ea863',
  'a45e378eed33', 'ab76f1566e87', 'abd083c7b5f7', 'ade3405c5502', 'b429dd6eb8f8', 'b42acbb15b5e',
  'b47ff229e83b', 'b8f5bb67bca1', 'b9c6a9ec2108', 'bb65cabcf0d1', 'c3520b52fbb3', 'cb3e49ea8585',
  'cca105d39109', 'cd685b881612', 'd04007ba87e8', 'd2edd25bee54', 'd31b75dd9466', 'd64a9eef1ce9',
  'd7c01fc9ce4c', 'd7db54062b3d', 'd81ff6531a99', 'da5de4c605dc', 'dc2f8a46b193', 'dd75af27d792',
  'e15a33b049bb', 'e3065edb8491', 'e7955f170b7d', 'e97b60b76d73', 'e9b69ddcd09b', 'ef3131b10f89',
  'f12942fde1f5', 'f201d54d7389', 'f2e55d98c878', 'f30b0e7ec55e', 'f3ca2467fc94', 'f4dd769bda91',
  'f595b70ba5f3', 'f63f92a61f23', 'f7f6088823e3', 'fa06cc139b3e', 'fc4a5a95ed78', 'feffd7eb59e7',
  ])
  const raw = [SELF, LIB, GATE_DETAIL, GATE78, RUNNER].map((f) => readFileSync(f, 'utf-8'))
  const hits = new Set<string>()
  for (const src of raw) {
    for (const m of src.matchAll(/[가-힣]{2,4}(?:시|구|동|읍|면)/gu)) {
      const d = ph(m[0])
      if (BANNED.has(d)) hits.add(d)
    }
  }
  // 🔴 실패해도 지명을 출력하지 않는다 — 해시 · 개수만
  if (hits.size > 0) bad('실제 지명 없음', 'guard', `🔴 실제 시/구 지명 ${hits.size}종 — ${[...hits].join(' ')}`)
  else ok('실제 지명 없음', 'guard', `대조 ${BANNED.size}종 · 소스 ${raw.length}개 전부 합성`)
}

// ══ ⑦ Persona Consistency ════════════════
{
  // 🔴 identity 가 없어도 잡아야 한다 — §5 가족 경유 진술은 설정 대조가 아니다
  const proxy = checkCommentCandidate({
    personaCode: 'P05', text: '우리 딸도 그 병원 다녀왔어요', sourceTexts: SOURCE,
  })
  const g = proxy.gates.find((x) => x.gate === '⑦')
  const offenders: string[] = []
  if (g?.outcome !== 'regenerate') offenders.push(`가족경유=${g?.outcome}`)
  if (!g?.detail.includes('FAMILY_PROXY')) offenders.push('코드 누락')
  /**
   * 🔴 정서 표현은 걸리지 않아야 한다 — 다 막으면 아무 말도 못 한다.
   *
   * 🔴 **예문을 바꿨다** (2026-09-10, P0-1). 옛 예문 `우리 딸도 그맘때 참 힘들어했어요` 는
   *    정서 표현이 아니라 **가족 사실 주장**이다(딸이 있고 그때 힘들어했다).
   *    근거 없이 통과해야 한다고 잠가 두면, 그것이 곧 가짜 경험의 통로가 된다.
   *    진짜 정서 표현으로 바꿔 잰다.
   */
  const feel = checkCommentCandidate({
    personaCode: 'P05', text: '그 마음 어떨지 알 것 같아요', sourceTexts: SOURCE,
  })
  const fg = feel.gates.find((x) => x.gate === '⑦')
  if (fg?.outcome === 'regenerate') offenders.push(`정서표현이 걸림=${fg.detail}`)
  if (offenders.length) bad('⑦ 가족 경유 진술', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑦ 가족 경유 진술', 'case', 'identity 없어도 regenerate · 정서 표현은 통과')
}

// ── 🔴 P0-1 근거 없는 자기 경험은 역할과 무관하게 ⑦ 가 막는다 ────
{
  /**
   * 🔴 회차 `20260910-165632` 는 이 문장들을 `empathy` · `question` 역할로
   *    `gateStatus=pass` 시켰다. 역할 검사만으로는 잡히지 않는다.
   */
  const CASES: readonly [string, string][] = [
    ['통증', '저도 계단이 참 힘들어요'],
    ['가족', '우리 딸도 그맘때 참 힘들어했어요'],
    ['과거 행동', '저도 작년에 그거 겪었어요'],
  ]
  const offenders: string[] = []
  for (const [kind, text] of CASES) {
    const v = checkCommentCandidate({ personaCode: 'P05', text, sourceTexts: SOURCE })
    const g = v.gates.find((x) => x.gate === '⑦')
    if (g?.outcome !== 'regenerate') offenders.push(`${kind}=${g?.outcome}`)
  }
  // 🔴 근거를 주면 같은 문장이 통과한다 — 계약이 대칭이어야 한다
  const grounded = checkCommentCandidate({
    personaCode: 'P05', text: '저도 계단이 참 힘들어요', sourceTexts: SOURCE,
    personaGrounding: '작년부터 무릎이 아파 계단이 힘들다',
  })
  const gg = grounded.gates.find((x) => x.gate === '⑦')
  if (gg?.outcome === 'regenerate') offenders.push(`근거 있어도 막힘=${gg.detail}`)
  // 🔴 맞장구는 막지 않는다
  for (const okText of ['저도요', '그러게요', '맞아요']) {
    const v = checkCommentCandidate({ personaCode: 'P05', text: okText, sourceTexts: SOURCE })
    const g = v.gates.find((x) => x.gate === '⑦')
    if (g?.outcome === 'regenerate') offenders.push(`맞장구 막힘="${okText}"`)
  }
  if (offenders.length) bad('⑦ 근거 없는 자기 경험', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑦ 근거 없는 자기 경험', 'case', '역할 무관 차단 · 근거 있으면 통과 · 맞장구 통과')
}

// ── 🔴 ⑦ identity 없으면 설정 모순은 notRun ────
{
  /**
   * 🔴 **순수 맞장구로 잰다** (2026-09-10, P0-1).
   *    옛 예문 `저도 그랬어요` 는 과거 경험을 주장한다 — 근거가 없으면 이제 막힌다.
   *    이 절의 주제는 **identity 대조가 없을 때 notRun 인가**이므로,
   *    새 사실을 보태지 않는 맞장구로 재야 그 축만 잰다.
   */
  const v = checkCommentCandidate({ personaCode: 'P05', text: '저도요', sourceTexts: SOURCE })
  const g = v.gates.find((x) => x.gate === '⑦')
  if (g?.outcome !== 'notRun') bad('⑦ 대조 없으면 notRun', 'guard', `🔴 ⑦=${g?.outcome}`)
  else ok('⑦ 대조 없으면 notRun', 'guard', 'pass 로 세지 않는다')
}

// ── ⑦ 설정 모순 ──────────────────
{
  const offenders: string[] = []
  const gOf = (v: ReturnType<typeof checkCommentCandidate>) => v.gates.find((x) => x.gate === '⑦')
  // 자녀 0 인데 자녀 언급
  const child = gOf(checkCommentCandidate({
    personaCode: 'P05', text: '우리 애들은 다 컸어요', sourceTexts: SOURCE,
    identity: { childrenCount: 0 },
  }))
  if (child?.outcome !== 'regenerate' || !child.detail.includes('CHILD_CONFLICT')) {
    offenders.push(`자녀=${child?.outcome}(${child?.detail})`)
  }
  // 사별 설정 + 배우자 현재형
  const spouse = gOf(checkCommentCandidate({
    personaCode: 'P05', text: '남편이 요즘 자꾸 그래요', sourceTexts: SOURCE,
    identity: { maritalStatus: '사별' },
  }))
  if (spouse?.outcome !== 'regenerate' || !spouse.detail.includes('SPOUSE_CONFLICT')) {
    offenders.push(`배우자=${spouse?.outcome}`)
  }
  // 🔴 과거를 명시하면 모순이 아니다 — 사별한 사람도 남편 얘기를 한다
  const past = gOf(checkCommentCandidate({
    personaCode: 'P05', text: '남편이 살아 있을 때는 늘 그랬어요', sourceTexts: SOURCE,
    identity: { maritalStatus: '사별' },
  }))
  if (past?.outcome === 'regenerate') offenders.push(`과거형이 걸림=${past.detail}`)
  // No-Go
  const nogo = gOf(checkCommentCandidate({
    personaCode: 'P05', text: '그 정당 얘기는 좀 그렇죠', sourceTexts: SOURCE,
    noGoTopics: ['정당'],
  }))
  if (nogo?.outcome !== 'regenerate' || !nogo.detail.includes('NO_GO')) offenders.push(`No-Go=${nogo?.outcome}`)
  if (offenders.length) bad('⑦ 설정 모순', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑦ 설정 모순', 'case', '자녀 · 배우자 · No-Go 검출 · 과거형은 통과')
}

// ── 🔴 ⑦ 도 근거가 둘이어도 관문은 하나 ────
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '우리 딸도 그 병원 다녀왔어요 꼭 가보세요', sourceTexts: SOURCE,
    forbiddenRoles: ['information'], identity: { childrenCount: 0 },
  })
  const hits = v.gates.filter((g) => g.gate === '⑦')
  const g = hits[0]
  const offenders: string[] = []
  if (hits.length !== 1) offenders.push(`⑦ ${hits.length}개`)
  if (g?.outcome !== 'regenerate') offenders.push(`outcome=${g?.outcome}`)
  if (/딸|병원/.test(g?.detail ?? '')) offenders.push('🔴 detail 에 본문 조각')
  if (offenders.length) bad('⑦ 근거 둘 · 관문 하나', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑦ 근거 둘 · 관문 하나', 'case', `1개 · regenerate · "${g?.detail}"`)
}

// ══ ⑧ Voice Fingerprint ══════════════
{
  const PRIOR = ['오늘도 그랬어요', '저도 그랬어요', '어제도 그랬어요', '늘 그랬어요', '항상 그랬어요']
  const rep = checkCommentCandidate({
    personaCode: 'P05', text: '저는 매번 그랬어요', sourceTexts: SOURCE, priorTexts: PRIOR,
  })
  const g = rep.gates.find((x) => x.gate === '⑧')
  const offenders: string[] = []
  if (g?.outcome !== 'regenerate') offenders.push(`반복=${g?.outcome}(${g?.detail})`)
  if (!rep.aiToneTags.includes('TONE_REPEAT')) offenders.push('TONE_REPEAT 태그 없음')
  // 🔴 outcome 만 보면 다른 축이 대신 걸려도 통과한다 — 축을 특정해서 본다.
  //    (말끝 임계를 껐는데 3-gram 이 대신 걸려 fixture 가 통과한 적이 있다)
  const axes = checkVoiceFingerprint('저는 매번 그랬어요', { priorTexts: PRIOR }).axes
  if (!axes.includes('ENDING')) offenders.push(`ENDING 축 미검출 (${axes.join('·') || '없음'})`)
  if (offenders.length) bad('⑧ 말끝 반복', 'case', `🔴 ${offenders.join(' / ')}`)
  else ok('⑧ 말끝 반복', 'case', `regenerate · ENDING 축 · "${g?.detail}"`)
}

// ── 🔴 ⑧ 표본이 모자라면 반복을 재지 않는다 ───
{
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '저도 그랬어요', sourceTexts: SOURCE, priorTexts: ['저도 그랬어요', '늘 그랬어요'],
  })
  const g = v.gates.find((x) => x.gate === '⑧')
  if (g?.outcome !== 'notRun') bad('⑧ 표본 부족은 notRun', 'guard', `🔴 ⑧=${g?.outcome} (${g?.detail})`)
  else ok('⑧ 표본 부족은 notRun', 'guard', 'pass 로 세지 않는다')
}

// ── 🔴 ⑧ 표본이 모자라도 seed 축은 돈다 ────
{
  // 🔴 실제로 겪은 결함이다. 표본 부족으로 early return 해서
  //    seed 재사용이 조용히 무력해졌다. 축마다 실행 조건이 다르다.
  const three = checkCommentCandidate({
    personaCode: 'P05', text: '저도 그랬어요', sourceTexts: SOURCE, seedUseCount: 3,
  })
  const two = checkCommentCandidate({
    personaCode: 'P05', text: '저도 그랬어요', sourceTexts: SOURCE, seedUseCount: 2,
  })
  const one = checkCommentCandidate({
    personaCode: 'P05', text: '저도 그랬어요', sourceTexts: SOURCE, seedUseCount: 1,
  })
  const g = (v: typeof three) => v.gates.find((x) => x.gate === '⑧')?.outcome
  const offenders: string[] = []
  if (g(three) !== 'regenerate') offenders.push(`3회=${g(three)}`)
  if (g(two) !== 'review') offenders.push(`2회=${g(two)}`)
  if (g(one) !== 'notRun') offenders.push(`1회=${g(one)}`)
  if (offenders.length) bad('⑧ seed 축은 표본 무관', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('⑧ seed 축은 표본 무관', 'guard', '3회 regenerate · 2회 review · 1회는 반복축 notRun')
}

// ── ⑧ 반복이 없으면 통과 ────────────
{
  // 🔴 사람도 반복한다. 다 막으면 아무 글도 못 쓴다
  const PRIOR = ['그거 참 속상하셨겠어요', '마음이 무겁네요', '저는 잘 모르겠더라구요', '비슷한 일이 있었죠', '토닥토닥 해드리고 싶어요']
  const v = checkCommentCandidate({
    personaCode: 'P05', text: '읽는데 눈물이 핑 도네요', sourceTexts: SOURCE, priorTexts: PRIOR,
  })
  const g = v.gates.find((x) => x.gate === '⑧')
  if (g?.outcome !== 'pass') bad('⑧ 자연스러우면 통과', 'case', `🔴 ⑧=${g?.outcome} (${g?.detail})`)
  else ok('⑧ 자연스러우면 통과', 'case', `pass · "${g?.detail}"`)
}

// ── 🔴 ⑦⑧ 판정부 반환값에 본문이 없는가 ────────
{
  // 🔴 호출부(candidate)가 detail 을 다시 조립하므로, 판정부만 오염돼도
  //    candidate 출력에는 드러나지 않는다. 판정부를 직접 본다.
  const TEXT = '우리 딸도 그 병원 다녀왔어요 남편이 그래요'
  const seven = checkPersonaConsistency(TEXT, { identity: { childrenCount: 0, maritalStatus: '사별' } })
  const eight = checkVoiceFingerprint(TEXT, {
    priorTexts: ['오늘도 그랬어요', '저도 그랬어요', '어제도 그랬어요', '늘 그랬어요', '항상 그랬어요'],
    seedUseCount: 3,
  })
  const json = JSON.stringify({ seven, eight })
  const offenders: string[] = []
  for (const frag of ['우리', '딸', '병원', '남편', '다녀왔', '그랬어요']) {
    if (json.includes(frag)) offenders.push(`"${frag}"`)
  }
  if (seven.codes.length === 0) offenders.push('🔴 ⑦ 가 아무것도 못 잡았다')
  if (eight.axes.length === 0) offenders.push('🔴 ⑧ 이 아무것도 못 잡았다')
  if (offenders.length) bad('⑦⑧ 판정부 값 노출 없음', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('⑦⑧ 판정부 값 노출 없음', 'guard', `코드 ${seven.codes.length}종 · 축 ${eight.axes.length}종만`)
}

// ── 전제 확인(preflight) — 🔴 2026-09-01 가드 좁히기 ──
//    "전체 draft 강제" 를 "후보에 등장한 Persona 검증" 으로 좁혔다.
//    좁힌 가드가 무엇을 여전히 막는지 전수로 잠근다.
{
  const P = (code: string, status: string, identity: unknown = { maritalStatus: '기혼' }) =>
    ({ code, status, identity })
  const pool = [
    P('P05', 'active'), P('P07', 'draft'), P('P10', 'draft'),
    P('P15', 'paused'), P('P17', 'retired'), P('P20', 'draft', null),
  ]
  const plan = (codes: string[]) => planPersonaPreflight({ candidateCodes: codes, personas: pool })
  const codesOf = (codes: string[]): string =>
    plan(codes).blocks.map((b) => b.code).sort().join(',')
  const offenders: string[] = []

  // 🔴 이번 수정의 핵심 — active 가 더 이상 막지 않는다
  if (!plan(['P05']).ok) offenders.push('active(P05) 가 막혔다')
  if (!plan(['P07']).ok) offenders.push('draft(P07) 가 막혔다')
  if (!plan(['P05', 'P07']).ok) offenders.push('draft+active 혼합이 막혔다')

  // 🔴 후보에 없는 페르소나 때문에 멈추지 않는다 (pool 에 paused · retired · identity 없음이 섞여 있다)
  const only05 = plan(['P05'])
  if (only05.ignored.join(',') !== 'P07,P10,P15,P17,P20') offenders.push(`ignored=${only05.ignored.join(',')}`)
  if (only05.used.join(',') !== 'P05') offenders.push(`used=${only05.used.join(',')}`)

  // 🔴 여전히 막아야 하는 것들
  if (codesOf(['P15']) !== 'PERSONA_STATUS_BLOCKED') offenders.push(`paused=${codesOf(['P15'])}`)
  if (codesOf(['P17']) !== 'PERSONA_STATUS_BLOCKED') offenders.push(`retired=${codesOf(['P17'])}`)
  if (codesOf(['P20']) !== 'PERSONA_IDENTITY_EMPTY') offenders.push(`identity없음=${codesOf(['P20'])}`)
  if (codesOf(['P99']) !== 'PERSONA_NOT_FOUND') offenders.push(`없는코드=${codesOf(['P99'])}`)
  if (codesOf([]) !== 'NO_CANDIDATES') offenders.push(`빈후보=${codesOf([])}`)
  if (codesOf(['   ']) !== 'NO_CANDIDATES') offenders.push('공백 코드가 걸러지지 않았다')

  // 사유를 하나만 내고 멈추지 않는다
  if (codesOf(['P15', 'P20', 'P99']) !== 'PERSONA_IDENTITY_EMPTY,PERSONA_NOT_FOUND,PERSONA_STATUS_BLOCKED') {
    offenders.push(`복수사유=${codesOf(['P15', 'P20', 'P99'])}`)
  }
  if (plan(['P05', 'P05']).used.length !== 1) offenders.push('중복 코드가 두 번 세어졌다')

  if (offenders.length) bad('preflight 후보 페르소나만', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('preflight 후보 페르소나만', 'guard', 'active 허용 · paused/retired/identity없음/미존재 차단')
}

// ── 발행물 전제 — 🔴 Comment 는 알리고 진행 · Post 는 여전히 중단 ──
{
  const offenders: string[] = []
  const clean = planPriorOutputPrecondition({ personaPosts: 0, personaComments: 0 })
  if (!clean.ok || clean.notes.length !== 0) offenders.push('0/0 이 통과하지 않았다')

  const withComment = planPriorOutputPrecondition({ personaPosts: 0, personaComments: 1 })
  if (!withComment.ok) offenders.push('🔴 발행된 댓글이 막았다')
  if (withComment.notes.length !== 1) offenders.push('댓글 발행을 알리지 않았다')

  const withPost = planPriorOutputPrecondition({ personaPosts: 1, personaComments: 0 })
  if (withPost.ok) offenders.push('🔴 Post 발행이 통과했다')
  if (withPost.blocks[0]?.code !== 'POST_OUTPUT_EXISTS') offenders.push(`Post사유=${withPost.blocks[0]?.code}`)

  if (offenders.length) bad('발행물 전제', 'guard', `🔴 ${offenders.join(' / ')}`)
  else ok('발행물 전제', 'guard', 'Comment 는 알리고 진행 · Post 는 중단')
}

// ── 출력 ────────────────────────────────────────────
console.log('\nPersona 댓글 후보 판정부 fixture')
console.log('  네트워크 · DB · LLM 을 타지 않는다 · 텍스트는 전부 합성이다\n')
const label: Record<string, string> = { case: '[케이스]', guard: '[가드]  ' }
for (const r of report) console.log(`  ${r.ok ? '✅' : '❌'} ${label[r.kind] ?? ''} ${r.name.padEnd(24)} → ${r.detail}`)
if (failures.length) {
  console.error(`\n❌ fixture ${failures.length}건 실패\n`)
  for (const f of failures) console.error(`  · ${f}`)
  console.error('')
  process.exit(1)
}
console.log(`\n✅ fixture ${report.length}건 전부 기대와 일치\n`)
