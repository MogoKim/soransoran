#!/usr/bin/env tsx
/**
 * 🔴 **보관 300 · 작업은 전문 검사** (quality-v35 · 설계 FP2 2판 · 지시서 §6) — DB 0 · 네트워크 0 · LLM 0 · 임시 디렉터리만
 *
 *   npx tsx scripts/working-source-check.mts
 *
 *   ① 수명 — 한도+1분 파일은 지운 뒤 없고 한도-1분은 남는다. 한도는 정본(`CAPTURE_AGE_LIMIT_HOURS`)에서 잰다
 *   ② 파일 없음 · 깨진 줄 · 다른 머리 → `null` → 산출물이 앞판 길(저장 머리 · `closedCutBody` · 묶음 하나)과 같다 · `workingScope: 'head'`
 *   ③ 원문 400~500자 구간 문장을 그대로 옮긴 초안 → `copiedFromSource`
 *   ④ 원문 가운데 사실을 쓴 초안 → 계획 · 결정적 검사가 「원문에 없는 추가」로 세지 않는다
 *   ⑤ 기록 묶음 — 총량 ≤ 300 · 머리와 꼬리가 겹치지 않음 · 꼬리가 진짜 원문 끝
 *   ⑥ 수집기가 쓰는 본문에 출처 카페 이름 0 (`masked` 를 쓴다)
 *   ⑦ 얇은 행에 전문 칸 0 · `bodyHead ≤ 300`
 *   ⑧ `workingScope: 'full'` 산출물을 300자 머리로 재판정 → `truncatedSourceCompletion` 0
 *   ⑨ fixture 는 실제 수집 행의 꼴(칸 · 길이 분포)을 넘지 않는다
 *   ⑩ 끝 잘림 — 전문의 끝 줄이 첫 줄을 되풀이해도 끝을 걷지 않는다(원래 길이를 두 벌 걷기까지 넘긴다) · 완전 두 벌 · 얇은 행 · 재판정은 앞판 그대로
 *
 * 각 축을 끊는 변이는 `scripts/working-source-mutation.mts` 가 돌린다 — 이 검사가 FAIL 해야 한다.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  WORKING_SOURCE_ROW_MAX_CHARS, WORKING_SOURCE_TTL_MS, loadWorkingBody, purgeWorkingSource,
  workingSourceDirOf, workingSourcePathOf, writeWorkingSource, type WorkingSourceRow,
} from './lib/working-source.mjs'
import { CAPTURE_AGE_LIMIT_HOURS } from '../src/lib/source-slot-release'
import {
  EVIDENCE_CHAR_BUDGET, RETAINED_SOURCE_CHARS, WORKING_SOURCE_CHARS,
  buildEvidencePacket, closedCutBody, collapseRepeatedBody, gateBodyLengthOf, violatesEvidenceBudget,
} from '../src/lib/content-core/evidence'
import { runContentCore, personaInputOf, STAGE_MODEL, type Ask, type AskResult, type PersonaInput } from './lib/content-core-run.mjs'
import { sourceBlock } from './lib/content-core-prompts.mjs'
import {
  CONTENT_CORE_PIPELINE_VERSION, CONTENT_CORE_PROMPT_VERSION, STAGE_MAX_OUTPUT_LABEL,
} from '../src/lib/content-core/pipeline'
import { SPEAKER_PLAN_VERSION } from '../src/lib/content-core/speaker'
import { REVIEW_VERSION } from '../src/lib/content-core/review'
import { judgeDraftLife } from '../src/lib/content-core/draft-life-gates'
import type { HumanReviewArtifact } from '../src/lib/content-core/artifact'
import { sourceEvidenceOf, type ReviewArtifact } from '../src/lib/original-post-machine-review'
import { maskSensitive, BODY_HEAD_CHARS } from './lib/micro-seed-raw-originality.mjs'
import { stripCafeNoticeLines } from './lib/cafe-notice-lines.mjs'
import { sourceNameHitsIn } from '../src/lib/collect-sources'
import { FORBIDDEN_COLUMNS, THIN_COLUMNS, violatesStorage } from '../src/lib/micro-seed-82cook-thin'
import { CAFE_BODY_HEAD_CHARS, thinRowFromCollected } from '../src/lib/micro-seed-navercafe-thin'
import type { PoolCard } from '../src/lib/persona-pool-card'

let pass = 0
let fail = 0
const check = (n: string, ok: boolean, extra = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${n}`) } else { fail += 1; console.log(`  🔴 FAIL ${n}${extra === '' ? '' : ` — ${extra}`}`) }
}
const MIN = 60_000
const NOW = new Date('2026-12-06T13:40:00.000Z')
const SITE = 'navercafe:wgang'
const DIR = mkdtempSync(join(tmpdir(), 'working-source-check-'))
const iso = (ms: number): string => new Date(ms).toISOString()

// ─────────────────────────────────────────────────────────
// fixture — 🔴 실제 수집 행의 꼴을 넘지 않는다(⑨). 칸은 작업 본문 네 칸 그대로 · 본문은 공지 줄 걷기 → 마스킹을 지난 것
//   원문 길이 실측(2026-12-04 호스트 얇은 파일 235행): 중앙 191 · p90 461 · p99 1,232
// ─────────────────────────────────────────────────────────
const lines = (xs: readonly string[]): string => xs.join('\n')
/** 중앙값 근처 — 짧은 글은 작업 본문이 있어도 머리와 같다 */
const B191 = lines([
  '요즘 밤에 자다가 땀이 나서 깨는 일이 잦아요.',
  '이불을 걷어차고 나면 또 춥고 다시 덮으면 덥고 그러다 보면 새벽 네 시예요.',
  '남편은 에어컨을 켜면 춥다고 하고 저는 너무 더워서 매일 밤 실랑이예요.',
  '다들 이럴 때 어떻게 하세요?',
  '선풍기를 틀어 놓고 자 봤는데 목이 칼칼해서 그것도 못 하겠더라고요.',
  '수면 양말이라도 벗고 자야 하나 싶네요.',
])
/** 🔴 600자 남짓 — 가운데 사실(48만원)과 400~500자 구간 문장이 있다. 머리 300자로는 둘 다 못 본다 */
const COPY_SENTENCE = '병원에서는 6개월은 먹어 봐야 효과를 제대로 안다고 하던데 그 돈이면 차라리 운동을 등록할까 싶기도 하고요.'
const B600 = lines([
  '요즘 밤마다 열이 확 올라서 자다가 두세 번은 깨요.',
  '처음엔 그냥 날씨 탓인 줄 알았는데 한 달 넘게 이러니까 몸이 너무 지치네요.',
  '낮에는 머리가 멍하고 집중이 안 돼서 장 보러 가서도 뭘 사러 왔는지 까먹고 그냥 돌아온 적도 있어요.',
  '식구들은 제가 예민해졌다고만 하고 아무도 진지하게 들어 주지 않아서 서운하기도 했고요.',
  '',
  '동네 산부인과에 갔더니 호르몬 검사부터 하자고 해서 피를 뽑았고 일주일 뒤에 결과를 들으러 다시 갔어요.',
  '선생님이 호르몬 치료를 권하셨는데 한 달 약값이 48만원이라고 하셔서 그 자리에서 바로 대답을 못 했어요.',
  '실비가 되는지도 잘 모르겠고 집에 말하기도 좀 그렇고요.',
  '',
  '친구는 석류즙이랑 달맞이꽃 종자유를 먹고 많이 좋아졌다고 하던데 그걸로 버틸 수 있을지 모르겠어요.',
  '저는 원래 약 먹는 걸 싫어해서 더 고민이 돼요.',
  COPY_SENTENCE,
  '한 번에 큰돈 쓰기가 겁나는 것도 사실이네요.',
  '',
  '호르몬 치료 해 보신 분들 실제로 효과 있으셨어요?',
  '부작용은 없었는지 비용은 얼마나 드셨는지 솔직하게 듣고 싶어요.',
  '댓글 하나하나 다 읽어 볼게요. 미리 고맙습니다.',
])
const T600 = '호르몬 치료 해 보신 분 계세요'
const MIDDLE_FACT = '48만원'
/** p99 근처 — 작업 묶음 예산(1,500) 안이라 통째로 읽힌다 */
const B1232 = `${B600}\n\n${B600}\n\n${B191}`.slice(0, 1232).trimEnd()
/** 🔴 p99 위(드물게 있다) — 작업 묶음도 머리+꼬리로 자른다 */
const B1700 = `${B600}\n\n${B600}\n\n${B191}\n\n${B191}\n\n${B191}`.slice(0, 1700).trimEnd()
/**
 * 🔴 **마침표 없이 이어 쓴 하소연** — 앞 300자 안에 끝맺은 자리가 없다(카페 글에 흔한 꼴). 끝도 끝맺지 않는다.
 *    머리로 다시 판정하면 「잘린 원문」 · 기록 묶음으로 다시 판정하면 「끝맺지 못한 원문」 으로 읽힌다(⑧).
 */
const RUN_ON = '오늘 아침에 일어나서 거울을 보는데 얼굴이 또 빨갛게 올라와 있고 목이랑 가슴까지 열이 확 퍼지는 느낌이라 창문을 다 열어 놓고 '
  + '한참 앉아 있었는데 남편은 춥다고 문 닫으라 하고 딸은 엄마 또 왜 그러냐고 쳐다보고 아무도 이게 얼마나 힘든지 모르는 것 같아서 괜히 서러워지고 '
  + '출근 준비하면서도 땀이 줄줄 나서 화장이 다 무너지고 회사 가서도 회의 중에 갑자기 열이 올라와서 부채질을 하다가 팀장님이 쳐다보는데 너무 민망하고 '
  + '점심 먹고 나서는 또 오한이 들어서 가디건을 걸치고 앉아 있는데 이게 하루에도 몇 번씩 반복되니까 일에 집중도 안 되고 밤에는 밤대로 잠을 못 자서 '
  + '아침마다 몸이 천근만근인데 병원을 가 봐야 하는 건지 아니면 다들 이렇게 참고 지나가는 건지 다들 어떻게 하시는지'
const T_SHORT = '질문이요'
/**
 * 🔴 **끝 줄이 첫 줄을 되풀이하는 전문 421자** (⑩ · REDESIGN-1206 §4 ⑤) — 글쓴이가 하소연 끝에 첫 줄을 다시 적었다.
 *    두 벌 걷기가 원래 길이 없이 「300자 넘으면 상한에서 잘림」으로 읽으면 끝 줄(첫 줄 되풀이)을 두 번째 벌로 보고 걷는다(421 → 392).
 */
const FIRST_LINE = '갱년기 오고 나서 남편이랑 말다툼이 부쩍 늘었어요.'
const B421 = lines([
  FIRST_LINE,
  '예전 같으면 그냥 넘어갔을 일인데 요즘은 말 한마디에도 서운하고 화가 확 올라와요.',
  '어제도 저녁 먹다가 반찬 투정 한마디에 제가 숟가락을 내려놓고 방에 들어가 버렸어요.',
  '',
  '남편은 제가 왜 그러는지 모르겠다고 하고 저도 제 마음을 설명을 못 하겠어요.',
  '병원에서는 호르몬 때문일 수 있다고 하던데 그렇다고 남편한테 매번 이해해 달라고 하기도 미안하고요.',
  '주말에 둘이 산책이라도 나가 보자고 했더니 남편은 피곤하다고 소파에서 꼼짝을 안 하네요.',
  '그 모습에 또 혼자 서운했어요ㅠㅠ',
  '딸아이는 엄마가 요즘 너무 예민하다고 아빠 편만 들어서 더 속상했어요.',
  '',
  '다들 이 시기에 부부 사이는 어떻게 지나가셨어요?',
  '대화로 풀었는지 그냥 시간이 해결해 줬는지 궁금해요.',
  FIRST_LINE,
])
const T421 = '갱년기 부부싸움 다들 어떻게 지나가셨어요'

const row = (o: Partial<WorkingSourceRow> & { body: string }): WorkingSourceRow => ({
  sourceSite: SITE, sourceArticleId: '35102233', capturedAt: iso(NOW.getTime() - 30 * MIN), ...o,
})
const writeFile = (name: string, text: string): string => {
  const p = join(workingSourceDirOf(DIR), name)
  writeFileSync(p, text, { encoding: 'utf-8', mode: 0o600 })
  return p
}
const filesNow = (): string[] => readdirSync(workingSourceDirOf(DIR)).filter((f) => f.endsWith('.jsonl')).sort()

// ── provider 가짜 — 보낸 것을 값으로 본다 ──
type Sent = { stage: string; payload: string }
let SENT: Sent[] = []
const okRes = (text: string): AskResult => ({
  ok: true, rawText: text, truncated: false, usageKnown: true,
  inputTokens: 100, outputTokens: 20, thoughtsTokens: null, usd: 0.0001, blocked: false,
})
const CLEAN_REVIEW = { droppedFromSource: [], unsupportedAdditions: [], lifeContradictions: [], issues: [], confidence: 0.9, note: '' }
const fakeAsk = (plan: unknown, draft: unknown): Ask => async (stage, _system, payload) => {
  SENT.push({ stage, payload })
  return okRes(JSON.stringify(stage === 'speakerPlan' ? plan : stage === 'draftGen' ? draft : CLEAN_REVIEW))
}
const CARD: PoolCard = {
  code: 'P07', birthDate: '1977-03-11', title: '카드 P07', ageBand: '40대 후반', region: '수도권', maritalStatus: '기혼',
  spouseRelationship: null, childrenCount: 1, childrenAgeBands: ['중고등'], workStatus: '직장(정규)', economicStatus: '보통',
  housing: '자가', menopauseStatus: '갱년기', parentCare: '없음', personality: ['조심스러움'], noGoTopics: [], noGoExpressions: [],
  forbiddenReactionRoles: [], voiceTokens: ['짧은 문장', '~해요 기본'], voiceLength: '짧게', variationCount: 3,
  household: { childrenLiving: null, careSide: null, careCohabit: null },
}
const PERSONA: PersonaInput = personaInputOf(CARD, {
  samples: ['그러게요 저도 비슷하게 느꼈어요', '맞아요 저도 같은 생각이에요'], bundleDigest: 'bundle0000000000',
})
// 🔴 계약도 정본 모양 그대로다(content-core-v2-check 와 같은 칸)
const CONTRACT = {
  sourceInputHash: 'fixturehash00000', pipelineVersion: CONTENT_CORE_PIPELINE_VERSION, promptVersion: CONTENT_CORE_PROMPT_VERSION,
  speakerPlanVersion: SPEAKER_PLAN_VERSION, reviewVersion: REVIEW_VERSION, planPromptDigest: 'plan000000000000',
  stageModels: STAGE_MODEL, stageMaxOutputLabel: STAGE_MAX_OUTPUT_LABEL,
  voiceAssetDigest: 'asset000000000', personaPoolDigest: 'pool0000000000',
}
const PLAN = (facts: readonly { kind: string; text: string; evidenceRef: string }[] = []): unknown => ({
  decision: 'ok', personaCode: 'P07', stance: 'QUESTION', selfBasis: 'noLifeFactNeeded',
  universalReason: '비용과 효과를 묻는 질문은 누구나 할 수 있다', speakerWarrants: [],
  protectedFacts: facts, closingIntent: 'ask', contentRoles: ['conversationSpark'],
})
const core = (o: { title: string; head: string; bodyLength: number | null; workingBody: string | null; plan: unknown; draft: unknown }): Promise<HumanReviewArtifact> => {
  SENT = []
  return runContentCore({
    artifactId: randomUUID().replace(/-/g, ''), sourceSite: SITE, sourceArticleId: '35102233',
    title: o.title, maskedBody: o.head, workingBody: o.workingBody,
    sourceMeta: { site: SITE, postedAt: NOW, capturedAt: NOW, imageCount: null, bodyLength: o.bodyLength },
    personas: [PERSONA], personaPoolSize: 1, voiceSourceDigest: 'asset000000000',
    contract: CONTRACT, ask: fakeAsk(o.plan, o.draft), now: NOW, callCap: 6,
  })
}
const failCodes = (a: HumanReviewArtifact): string[] => a.review.deterministic.failures.map((f) => f.code)
const originalOf = (payload: string): unknown => (JSON.parse(payload) as Record<string, unknown>).원문

try {
  console.log('\n══ 보관 300 · 작업은 전문 (quality-v35) — 임시 디렉터리만 ══\n')

  // ─────────────────────────────────────────────────────────
  console.log('⑨ fixture 꼴 — 실제 수집 행을 넘지 않는다')
  {
    const ls = [B191, B600, B1232, B1700, RUN_ON].map((b) => b.length)
    check(`본문 길이 ${ls.join(' · ')} — 중앙(191) 근처 · p90(461)~700 · p99(1,232) 근처 · p99 위 하나(작업 예산 ${WORKING_SOURCE_CHARS} 초과) · 행 상한(${WORKING_SOURCE_ROW_MAX_CHARS}) 안`,
      ls[0]! >= 180 && ls[0]! <= 200 && ls[1]! > 461 && ls[1]! < 700 && ls[2]! >= 1200 && ls[2]! <= 1232
      && ls[3]! > WORKING_SOURCE_CHARS && ls[3]! <= 1700 && ls[4]! > RETAINED_SOURCE_CHARS && ls[4]! < 461
      && ls.every((n) => n <= WORKING_SOURCE_ROW_MAX_CHARS),
      ls.join(','))
    check('본문은 마스킹을 지난 글자 그대로다(마스킹이 바꿀 것이 없다)', [B191, B600, RUN_ON].every((b) => maskSensitive(b) === b))
    const w = writeWorkingSource([row({ body: B191 })], { cafeId: 'wgang', runId: 'R0' }, { dataDir: DIR })
    const written = JSON.parse(readFileSync(w.path!, 'utf-8').trim()) as Record<string, unknown>
    check('작업 본문 한 행은 네 칸뿐이다(sourceSite · sourceArticleId · capturedAt · body)',
      Object.keys(written).sort().join(',') === 'body,capturedAt,sourceArticleId,sourceSite', Object.keys(written).join(','))
    rmSync(w.path!)
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n① 수명 — 수집 뒤 한도(정본 CAPTURE_AGE_LIMIT_HOURS)')
  {
    const LIMIT = CAPTURE_AGE_LIMIT_HOURS * 3600_000
    const old = writeWorkingSource([row({ body: B191, capturedAt: iso(NOW.getTime() - LIMIT - MIN) })], { cafeId: 'wgang', runId: 'OLD' }, { dataDir: DIR })
    const young = writeWorkingSource([row({ body: B600, sourceArticleId: '35102234', capturedAt: iso(NOW.getTime() - LIMIT + MIN) })], { cafeId: 'wgang', runId: 'YOUNG' }, { dataDir: DIR })
    // 🔴 한 파일 안에 오래된 행과 새 행이 섞이면 가장 늦은 행으로 잰다 — 새 행이 있으면 남는다
    const mixed = writeWorkingSource([
      row({ body: B191, sourceArticleId: '35102235', capturedAt: iso(NOW.getTime() - LIMIT - 60 * MIN) }),
      row({ body: B191, sourceArticleId: '35102236', capturedAt: iso(NOW.getTime() - LIMIT + 2 * MIN) }),
    ], { cafeId: 'wgang', runId: 'MIXED' }, { dataDir: DIR })
    // 🔴 읽을 행이 없는 깨진 파일은 파일 시각으로 잰다
    const broken = writeFile('navercafe-work-wgang-BROKEN.jsonl', '{깨진 줄\n')
    utimesSync(broken, new Date(NOW.getTime() - LIMIT - MIN), new Date(NOW.getTime() - LIMIT - MIN))
    // 🔴 쓰는 중인 임시 파일은 건드리지 않는다
    writeFile('.navercafe-work-wgang-RUN.partial-1', '')
    check('한도-1분 행은 읽힌다', loadWorkingBody(SITE, '35102234', NOW, { dataDir: DIR }) === B600)
    check('한도+1분 행은 지우기 전에도 읽히지 않는다(null)', loadWorkingBody(SITE, '35102233', NOW, { dataDir: DIR }) === null)
    const p = purgeWorkingSource(NOW, { dataDir: DIR })
    const left = filesNow()
    check('🔴 한도+1분 파일은 지운 뒤 없다', !left.includes(old.path!.split('/').pop()!), left.join(','))
    check('🔴 한도-1분 파일은 남는다', left.includes(young.path!.split('/').pop()!), left.join(','))
    check('가장 늦은 capturedAt 이 한도 안인 섞인 파일은 남는다', left.includes(mixed.path!.split('/').pop()!))
    check('읽을 행 없는 오래된 깨진 파일은 지운다 · 임시 파일은 그대로', !left.includes('navercafe-work-wgang-BROKEN.jsonl')
      && readdirSync(workingSourceDirOf(DIR)).includes('.navercafe-work-wgang-RUN.partial-1'))
    check(`지움 ${p.removed} · 남김 ${p.kept}`, p.removed === 2 && p.kept === 2, JSON.stringify(p))
    check('🔴 수명이 정본 상수를 따른다(같은 값 · 숫자를 다시 적지 않는다)', WORKING_SOURCE_TTL_MS === LIMIT
      && /import \{ CAPTURE_AGE_LIMIT_HOURS \} from '\.\.\/\.\.\/src\/lib\/source-slot-release'/.test(readFileSync('scripts/lib/working-source.mts', 'utf-8'))
      && /WORKING_SOURCE_TTL_MS = CAPTURE_AGE_LIMIT_HOURS \* 3600_000/.test(readFileSync('scripts/lib/working-source.mts', 'utf-8')))
    rmSync(workingSourceDirOf(DIR), { recursive: true, force: true })
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n② 없음 · 깨짐 → null → 앞판 길 그대로')
  {
    check('폴더가 없으면 null', loadWorkingBody(SITE, '35102233', NOW, { dataDir: DIR }) === null)
    writeWorkingSource([row({ body: B600 })], { cafeId: 'wgang', runId: 'R1' }, { dataDir: DIR })
    check('같은 글 · 같은 머리면 전문을 읽는다', loadWorkingBody(SITE, '35102233', NOW, { dataDir: DIR, head: B600.slice(0, BODY_HEAD_CHARS) }) === B600)
    check('🔴 판정이 본 머리와 다른 본문은 짝짓지 않는다(null)',
      loadWorkingBody(SITE, '35102233', NOW, { dataDir: DIR, head: '다른 회차에 수집한 다른 머리' }) === null)
    check('다른 사이트 · 다른 글 · 네이버 카페 밖 원천은 null',
      loadWorkingBody('navercafe:cosmania', '35102233', NOW, { dataDir: DIR }) === null
      && loadWorkingBody(SITE, '99999999', NOW, { dataDir: DIR }) === null
      && loadWorkingBody('82cook', '35102233', NOW, { dataDir: DIR }) === null)
    rmSync(workingSourceDirOf(DIR), { recursive: true, force: true })
    writeWorkingSource([row({ body: B191, sourceArticleId: '1' })], { cafeId: 'wgang', runId: 'R2' }, { dataDir: DIR })
    writeFile('navercafe-work-wgang-R3.jsonl', `{깨진 줄\n${JSON.stringify({ ...row({ body: B600 }), body: '' })}\n${JSON.stringify({ sourceSite: SITE, sourceArticleId: '35102233' })}\n`)
    const loaded = loadWorkingBody(SITE, '35102233', NOW, { dataDir: DIR })
    check('🔴 깨진 줄 · 빈 본문 · 칸 모자란 줄 → null', loaded === null, String(loaded))
    rmSync(workingSourceDirOf(DIR), { recursive: true, force: true })

    // 🔴 null 이면 산출물이 앞판과 같다 — 앞판 식(저장 머리 · closedCutBody · 기본 예산)으로 따로 만든 묶음과 견준다
    const head = B600.slice(0, BODY_HEAD_CHARS)
    const draft = { title: '호르몬 치료 비용 다들 어떠셨어요', body: '밤에 열이 올라 자주 깨서 병원에 가 봤어요. 치료를 권하던데 해 보신 분들 효과는 어떠셨어요?' }
    const a = await core({ title: T600, head, bodyLength: B600.length, workingBody: loaded, plan: PLAN(), draft })
    const today = buildEvidencePacket({ sourceArticleId: '35102233', title: T600, maskedBody: closedCutBody(head, B600.length) })
    const { workingChars, workingScope, ...ev } = a.evidence
    const want = {
      title: today.title, spans: today.spans, bodyEvidenceChars: today.bodyEvidenceChars, totalEvidenceChars: today.totalEvidenceChars,
      bodyLength: today.bodyLength, truncated: today.truncated, omittedRatio: today.omittedRatio,
      contextSufficiency: today.contextSufficiency, insufficientReasons: today.insufficientReasons, packetVersion: today.packetVersion,
    }
    check('🔴 🔴 **산출물 근거가 앞판 식과 글자 하나 다르지 않다**', JSON.stringify(ev) === JSON.stringify(want))
    check('workingScope: head · workingChars = 근거 본문 글자 수', workingScope === 'head' && workingChars === today.bodyEvidenceChars)
    const draftPayload = SENT.find((s) => s.stage === 'draftGen')?.payload ?? '{}'
    const reviewPayload = SENT.find((s) => s.stage === 'semanticReview')?.payload ?? '{}'
    const planPayload = SENT.find((s) => s.stage === 'speakerPlan')?.payload ?? '{}'
    check('🔴 모델에 간 원문(계획 · 초안 · 검수)이 앞판 묶음 그대로다',
      originalOf(draftPayload) === sourceBlock(today) && originalOf(reviewPayload) === sourceBlock(today)
      && JSON.stringify((originalOf(planPayload) as { spans: unknown }).spans) === JSON.stringify(today.spans.map((x) => ({ kind: x.kind, text: x.text }))))
    check('판정은 채택 · 결정적 실패 0 (같은 fixture)', a.review.machineOutcome === 'adopt' && failCodes(a).length === 0,
      `${a.review.machineOutcome} ${failCodes(a).join(',')} ${a.review.machineReason}`)

    // 🔴 머리 300자 안에 끝맺은 자리가 없는 글 — 걷을 자리가 없어 머리가 본문 예산(300-제목)을 넘는다 → 지금은 머리+꼬리로 자른다
    const runHead = RUN_ON.slice(0, BODY_HEAD_CHARS)
    const b = await core({ title: T_SHORT, head: runHead, bodyLength: RUN_ON.length, workingBody: null, plan: PLAN(), draft })
    const today2 = buildEvidencePacket({ sourceArticleId: '35102233', title: T_SHORT, maskedBody: closedCutBody(runHead, RUN_ON.length) })
    const { workingChars: _c2, workingScope: scope2, ...ev2 } = b.evidence
    check('🔴 🔴 **끝맺음 없는 머리도 산출물 근거가 앞판 식(머리+꼬리 · 300)과 같다**', today2.truncated && scope2 === 'head'
      && JSON.stringify(ev2.spans) === JSON.stringify(today2.spans) && ev2.totalEvidenceChars === today2.totalEvidenceChars,
      `${ev2.totalEvidenceChars} vs ${today2.totalEvidenceChars}`)
    check('🔴 모델에 간 원문도 앞판 묶음 그대로다(끝맺음 없는 머리)',
      originalOf(SENT.find((s) => s.stage === 'draftGen')?.payload ?? '{}') === sourceBlock(today2))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n③ 400~500자 구간을 그대로 옮긴 초안 → 복제 검사')
  {
    const at = B600.indexOf(COPY_SENTENCE)
    const recTail = buildEvidencePacket({ sourceArticleId: 'x', title: T600, maskedBody: B600 }).spans.find((s) => s.kind === 'tail')!
    const tailFrom = B600.length - recTail.text.length
    check(`옮긴 문장이 원문 ${at}~${at + COPY_SENTENCE.length}자 — 머리 ${BODY_HEAD_CHARS}자 밖 · 기록 묶음 꼬리(${tailFrom}~) 밖`,
      at >= 400 && at + COPY_SENTENCE.length <= 500 && at + COPY_SENTENCE.length <= tailFrom && !recTail.text.includes(COPY_SENTENCE.slice(-10)))
    const draft = { title: '호르몬 치료 다들 얼마나 하셨어요', body: `열 때문에 병원에 갔다가 치료를 권유받았어요. ${COPY_SENTENCE} 해 보신 분들 어떠셨어요?` }
    const a = await core({ title: T600, head: B600.slice(0, BODY_HEAD_CHARS), bodyLength: B600.length, workingBody: B600, plan: PLAN(), draft })
    check('🔴 🔴 **copiedFromSource 로 막힌다**', failCodes(a).includes('copiedFromSource'), failCodes(a).join(',') || a.review.machineReason)
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n④ 원문 가운데 사실을 쓴 초안 → 「원문에 없는 추가」가 아니다')
  let fullArt: HumanReviewArtifact | null = null
  {
    const at = B600.indexOf(MIDDLE_FACT)
    check(`가운데 사실 "${MIDDLE_FACT}" 이 원문 ${at}자 — 머리 ${BODY_HEAD_CHARS}자 밖`, at > BODY_HEAD_CHARS - 40 && at < 400)
    const draft = { title: '호르몬 치료 한 달 48만원이면 하시겠어요',
      body: '밤마다 열 때문에 깨서 병원에 갔더니 호르몬 치료를 권하더라고요. 한 달 48만원이라는데 해 보신 분들 효과랑 부작용은 어떠셨어요?' }
    const a = await core({
      title: T600, head: B600.slice(0, BODY_HEAD_CHARS), bodyLength: B600.length, workingBody: B600,
      plan: PLAN([{ kind: 'number', text: MIDDLE_FACT, evidenceRef: 'head' }]), draft,
    })
    fullArt = a
    check('🔴 🔴 **계획이 가운데 사실을 원문 근거로 받는다(버림 0)**',
      a.dropped.length === 0 && a.plan.protectedFacts.some((f) => f.text === MIDDLE_FACT), JSON.stringify(a.dropped))
    check('🔴 결정적 검사 실패 0 · 채택', failCodes(a).length === 0 && a.review.machineOutcome === 'adopt',
      `${failCodes(a).join(',')} ${a.review.machineReason}`)
    const draftPayload = SENT.find((s) => s.stage === 'draftGen')?.payload ?? '{}'
    check('🔴 초안 요청의 원문이 전문이다(원문범위 전체)', String(originalOf(draftPayload)).includes(MIDDLE_FACT)
      && String(originalOf(draftPayload)).includes(COPY_SENTENCE)
      && (JSON.parse(draftPayload) as { 보존: { 원문범위: string } }).보존.원문범위 === '전체')
    check('workingScope: full · workingChars = 전문 길이', a.evidence.workingScope === 'full' && a.evidence.workingChars === B600.length,
      `${a.evidence.workingScope} ${a.evidence.workingChars}`)
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑤ 기록 묶음 — 300 · 겹치지 않음 · 진짜 꼬리')
  {
    const ev = fullArt!.evidence
    const head = ev.spans.find((s) => s.kind === 'head')
    const tail = ev.spans.find((s) => s.kind === 'tail')
    check(`🔴 총량 ${ev.totalEvidenceChars} ≤ ${EVIDENCE_CHAR_BUDGET}`, ev.totalEvidenceChars <= EVIDENCE_CHAR_BUDGET && EVIDENCE_CHAR_BUDGET === RETAINED_SOURCE_CHARS)
    check('예산 검사 통과', violatesEvidenceBudget({ ...ev, sourceArticleId: '35102233' }).length === 0)
    check('🔴 머리와 꼬리가 겹치지 않는다', head !== undefined && tail !== undefined && head.toRatio <= tail.fromRatio)
    check('🔴 🔴 **꼬리가 진짜 원문 끝이다**', tail !== undefined && B600.endsWith(tail.text) && tail.toRatio === 1, tail?.text)
    check('산출물에 가운데(전문)가 남지 않는다', !JSON.stringify(fullArt).includes(COPY_SENTENCE) && !JSON.stringify(fullArt).includes(MIDDLE_FACT + '이라고'))
    // 🔴 p99 는 작업 묶음에 통째로 · p99 위는 작업 묶음도 머리+꼬리(진짜 꼬리)
    const w1232 = buildEvidencePacket({ sourceArticleId: 'x', title: T600, maskedBody: B1232, budget: WORKING_SOURCE_CHARS + T600.length })
    const w1700 = buildEvidencePacket({ sourceArticleId: 'x', title: T600, maskedBody: B1700, budget: WORKING_SOURCE_CHARS + T600.length })
    const t1700 = w1700.spans.find((s) => s.kind === 'tail')
    check(`p99 근처(${B1232.length}자)는 작업 묶음에 통째로 든다`, !w1232.truncated && w1232.bodyEvidenceChars === B1232.length)
    check(`p99 위(${B1700.length}자)는 작업 묶음도 1,500자 머리+꼬리 · 꼬리가 진짜 끝`, w1700.truncated && w1700.bodyEvidenceChars === WORKING_SOURCE_CHARS
      && t1700 !== undefined && B1700.endsWith(t1700.text))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑥ 수집기가 쓰는 본문 — 출처 카페 이름 0')
  {
    // 🔴 실제 글처럼 출처 이름 · 호칭이 본문에 든다 — 수집기 순서(공지 줄 걷기 → maskSensitive) 그대로 지난다
    const raws = [
      { id: '35102233', body: `우갱님들 안녕하세요.\n${B600}\n우아한 갱년기에서 늘 도움 받아요.` },
      { id: '35102234', body: `${B191}\n우아한갱년기 처음 글 써 봐요.` },
    ]
    const strip = stripCafeNoticeLines(raws)
    const masked = strip.bodies.map((b) => maskSensitive(b))
    const w = writeWorkingSource(raws.map((r, i) => row({ sourceArticleId: r.id, body: masked[i]! })), { cafeId: 'wgang', runId: 'R6' }, { dataDir: DIR })
    const bodies = readFileSync(w.path!, 'utf-8').trim().split('\n').map((l) => (JSON.parse(l) as WorkingSourceRow).body)
    check('fixture 날것 본문에는 출처 이름이 있다', raws.every((r) => sourceNameHitsIn(r.body).length > 0))
    check('🔴 🔴 **작업 본문에 출처 이름 0**', bodies.length === 2 && bodies.every((b) => sourceNameHitsIn(b).length === 0),
      bodies.flatMap((b) => sourceNameHitsIn(b)).join(','))
    const src = readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf-8')
    const push = /workingRows\.push\(\{[\s\S]*?\}\)/.exec(src)?.[0] ?? ''
    check('🔴 🔴 **수집기가 마스킹 뒤 본문(`masked`)을 쓴다 — 날것 본문이 아니다**',
      /const masked = maskSensitive\(noticeStrip\.bodies\[at\] \?\? ''\)/.test(src)
      && /body:\s*masked,?\s*\}\)$/.test(push) && !/rawBody/.test(push), push)
    check('수집기가 얇은 행 저장 뒤에 쓰고(writeWorkingSource) · 시작에서 지운다(purgeWorkingSource)',
      src.indexOf('writeJsonl(thinPath, thinRows)') > 0 && src.indexOf('writeWorkingSource(workingRows') > src.indexOf('writeJsonl(thinPath, thinRows)')
      && src.indexOf('purgeWorkingSource(') > src.indexOf("console.log('\\n  🔍 dry-run 종료.")
      && src.indexOf('purgeWorkingSource(') < src.indexOf('writeJsonl(thinPath, thinRows)'))
    const sp = readFileSync('scripts/supply-process.mts', 'utf-8')
    check('공급 시작도 지운다(쓸 수 있는 실행 · lease 안)', /if \(canWrite && proof !== null\) \{\s*try \{\s*const p = purgeWorkingSource\(/.test(sp))
    rmSync(workingSourceDirOf(DIR), { recursive: true, force: true })
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑦ 얇은 행 — 전문 칸 0 · bodyHead ≤ 300')
  {
    const thin = thinRowFromCollected({
      collected: { sourceSite: SITE, sourceArticleId: '35102233', sourceUrl: '', originalTitle: T600, sourceCommentCount: 12,
        sourcePostedAt: iso(NOW.getTime() - 90 * MIN), sourceListedAt: iso(NOW.getTime() - 40 * MIN), sourceCapturedAt: iso(NOW.getTime() - 30 * MIN) } as never,
      maskedBody: B600, bodyHeadChars: BODY_HEAD_CHARS, imageCount: 0, axis: 'seedOriginality', safetyVerdict: 'pass', safetyReasons: [],
      reason: '', runId: 'R7', fetchedAt: iso(NOW.getTime() - 30 * MIN),
    }) as unknown as Record<string, unknown>
    check('🔴 저장 계약 위반 0 · 전문 칸 0', violatesStorage(thin, CAFE_BODY_HEAD_CHARS).length === 0
      && FORBIDDEN_COLUMNS.every((k) => !(k in thin)) && Object.keys(thin).every((k) => THIN_COLUMNS.includes(k)))
    check(`bodyHead ${String(thin.bodyHead).length}자 ≤ ${RETAINED_SOURCE_CHARS} · 원래 길이는 숫자만`,
      String(thin.bodyHead).length === RETAINED_SOURCE_CHARS && thin.bodyLength === B600.length && !JSON.stringify(thin).includes(COPY_SENTENCE))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑧ 전문을 읽은 산출물을 저장된 머리로 다시 판정 → 「없는 결말」 오판 0')
  {
    check('fixture 머리 300자 안에 끝맺은 자리가 없다(걷을 자리가 없다)', closedCutBody(RUN_ON.slice(0, BODY_HEAD_CHARS), RUN_ON.length) === RUN_ON.slice(0, BODY_HEAD_CHARS).trim())
    const ctx = (body: string, bodyLength: number | null) => ({
      at: NOW, source: { title: T_SHORT, body, bodyLength, site: SITE, postedAt: NOW, capturedAt: NOW, imageCount: null },
    })
    const codesOf = (title: string, body: string, c: ReturnType<typeof ctx>): string[] => {
      const r = judgeDraftLife({ title, body, plan: null, card: null, context: c })
      return [...r.failures, ...r.reviews].map((x) => x.code)
    }
    // (가) 캐시 채택 자리 — 저장된 머리(걷은 본문) + 원래 길이
    const gateHead = closedCutBody(RUN_ON.slice(0, BODY_HEAD_CHARS), RUN_ON.length)
    const draftA = { title: '얼굴 열 때문에 회사에서 민망해요', body: '하루에도 몇 번씩 반복되니까 일에 집중이 안 되고 밤에 잠도 설쳐서 아침이 힘들어요.' }
    const headFull = codesOf(draftA.title, draftA.body, ctx(gateHead, gateBodyLengthOf('full', gateHead, RUN_ON.length)))
    const headHead = codesOf(draftA.title, draftA.body, ctx(gateHead, gateBodyLengthOf('head', gateHead, RUN_ON.length)))
    check('대조 — 머리로 만든 초안(head)이면 지금처럼 「없는 결말」로 본다', headHead.includes('truncatedSourceCompletion'), headHead.join(','))
    check('🔴 🔴 **전문을 읽은 초안(full)은 저장된 머리로 다시 판정해도 「없는 결말」이 아니다**', !headFull.includes('truncatedSourceCompletion'), headFull.join(','))
    // (나) 결함 재검증 자리 — 산출물 근거(기록 묶음 · 머리+진짜 꼬리) · 원래 길이 모름
    const rec = buildEvidencePacket({ sourceArticleId: 'x', title: T_SHORT, maskedBody: RUN_ON })
    const art = { evidence: rec.spans.map((s) => ({ kind: s.kind, text: s.text })) } as unknown as ReviewArtifact
    const recBody = sourceEvidenceOf(art).rawBody
    const draftB = { title: '열 오르는 거 다들 어떻게 하세요', body: '병원을 가 봐야 하는 건지 다들 어떻게 하시는지 궁금해서 여쭤봐요.' }
    const recFull = codesOf(draftB.title, draftB.body, ctx(recBody, gateBodyLengthOf('full', recBody, null)))
    const recHead = codesOf(draftB.title, draftB.body, ctx(recBody, gateBodyLengthOf('head', recBody, null)))
    check('대조 — 표식 없는(옛) 산출물이면 지금처럼 본다', recHead.includes('truncatedSourceCompletion'), recHead.join(','))
    check('🔴 🔴 **표식 full 산출물은 결함 재검증에서 「없는 결말」이 아니다**', !recFull.includes('truncatedSourceCompletion'), recFull.join(','))
    // (다) 새 생성 자리 — 작업 본문은 마스킹본 그대로라 끝 공백이 남을 수 있다(얇은 행 `bodyLength` 는 그 길이) → 잘림으로 읽지 않는다
    const wb = `${RUN_ON}\n`
    const live = await core({ title: T_SHORT, head: RUN_ON.slice(0, BODY_HEAD_CHARS), bodyLength: wb.length, workingBody: wb, plan: PLAN(), draft: draftB })
    check('🔴 🔴 **전문으로 만든 초안의 생성 게이트가 끝 공백 하나로 「없는 결말」을 세지 않는다**',
      !failCodes(live).includes('truncatedSourceCompletion') && live.evidence.workingScope === 'full', `${failCodes(live).join(',')} ${live.review.machineReason}`)
    // 배선 — 두 재판정 자리가 산출물 표식을 넘긴다
    const draftSrc = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf-8')
    const loaderSrc = readFileSync('scripts/lib/defect-reverify-context.mts', 'utf-8')
    check('🔴 캐시 채택 자리가 산출물 표식을 넘긴다(검수 앞 · 뒤 같은 값)',
      /bodyLength: gateBodyLengthOf\(scope, gateHead, meta\.bodyLength\)/.test(draftSrc)
      && /pickInputOf\(cand, art\.plan \?\? null, [^\n]*, art\.evidence\.workingScope \?\? 'head'\)/.test(draftSrc)
      && /pickInputOf\(candOf\(d\), plan, false, workingBody !== null \? 'full' : 'head'\)/.test(draftSrc))
    check('🔴 결함 재검증 문맥이 산출물 표식을 넘긴다',
      /bodyLength: gateBodyLengthOf\(rec\(raw\.evidence\)\.workingScope === 'full' \? 'full' : 'head', src\.rawBody, null\)/.test(loaderSrc))
    check('러너가 작업 본문을 읽어 넘긴다(판정이 본 머리로 시작하는 것만)',
      /const workingBody = loadWorkingBody\(S\(j\.sourceSite\), j\.sourceArticleId, RUN_AT, \{ dataDir: DATA_DIR, head: meta\.bodyHead \}\)/.test(draftSrc)
      && /maskedBody: meta\.bodyHead,\s*\n(?:\s*\/\/[^\n]*\n)*\s*workingBody,/.test(draftSrc))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⑩ 끝 잘림 — 두 벌 걷기의 「상한에서 잘렸다」를 원래 길이로 본다')
  {
    const draft = { title: '갱년기 부부싸움 다들 어떠셨어요', body: '요즘 남편이랑 자꾸 부딪혀서 속상해요. 이 시기를 지나 보신 분들은 어떻게 푸셨어요?' }
    const WORK_BUDGET = WORKING_SOURCE_CHARS + T421.length
    check(`fixture — 전문 ${B421.length}자 · 마스킹이 바꿀 것이 없다 · 끝 줄이 첫 줄(공백 뺀 20자 이상) 그대로`,
      B421.length === 421 && maskSensitive(B421) === B421 && B421.endsWith(`\n${FIRST_LINE}`)
      && FIRST_LINE.replace(/\s+/g, '').length >= 20 && B421.length < 461)
    check('대조 — 원래 길이 없이(앞판 호출) 걷으면 끝 줄이 사라진다(421 → 392)',
      collapseRepeatedBody(B421).text.length === B421.length - FIRST_LINE.length - 1)

    // ① 전문 421자 · 끝 줄이 첫 줄 되풀이 → 그대로 421
    const w421 = buildEvidencePacket({ sourceArticleId: 'x', title: T421, maskedBody: B421, originalLength: B421.length, budget: WORK_BUDGET })
    check('🔴 🔴 **① 전문 421자 — 작업 묶음 본문이 그대로 421자(끝 줄을 걷지 않는다)**',
      w421.bodyLength === 421 && w421.spans.find((x) => x.kind === 'head')?.text === B421, String(w421.bodyLength))
    const a1 = await core({ title: T421, head: B421.slice(0, BODY_HEAD_CHARS), bodyLength: B421.length, workingBody: B421, plan: PLAN(), draft })
    const tail1 = a1.evidence.spans.find((x) => x.kind === 'tail')
    check('🔴 🔴 **① 러너 — workingChars 421 · 기록 묶음 꼬리가 진짜 끝(되풀이한 끝 줄까지)**',
      a1.evidence.workingScope === 'full' && a1.evidence.workingChars === 421 && a1.evidence.bodyLength === 421
      && tail1 !== undefined && B421.endsWith(tail1.text) && tail1.text.endsWith(FIRST_LINE),
      `${a1.evidence.workingChars} · ${a1.evidence.bodyLength} · ${tail1?.text.slice(-30)}`)
    check('① 모델에 간 원문(초안)에 끝 줄까지 든다',
      String(originalOf(SENT.find((x) => x.stage === 'draftGen')?.payload ?? '{}')).endsWith(FIRST_LINE))

    // ② 전문 완전 두 벌 → 한 벌 (수집 선택자가 본문을 두 번 잡는 버그는 전문에서도 난다)
    const twice = `${B191}\n${B191}`
    const a2 = await core({ title: T421, head: twice.slice(0, BODY_HEAD_CHARS), bodyLength: twice.length, workingBody: twice, plan: PLAN(), draft })
    check('🔴 🔴 **② 전문 완전 두 벌 → 한 벌**',
      collapseRepeatedBody(twice, twice.length).text === B191 && a2.evidence.workingChars === B191.length && a2.evidence.bodyLength === B191.length,
      `${a2.evidence.workingChars}`)

    // ③ 얇은 300자 + 원래 길이 800 + 두 번째 벌이 앞부분 → 걷어냄(앞판 그대로)
    const capped = twice.slice(0, BODY_HEAD_CHARS)
    const a3 = await core({ title: T421, head: capped, bodyLength: 800, workingBody: null, plan: PLAN(), draft })
    check('🔴 ③ 얇은 300자 · 원래 길이 800 · 두 번째 벌이 앞부분 → 첫 벌만(앞판 그대로)',
      capped.length === BODY_HEAD_CHARS && collapseRepeatedBody(capped, 800).text === B191
      && a3.evidence.workingScope === 'head' && a3.evidence.bodyLength === B191.length, `${a3.evidence.bodyLength}`)

    // ④ 얇은 300자 + 원래 길이 모름 → 앞판 그대로
    const a4 = await core({ title: T421, head: capped, bodyLength: null, workingBody: null, plan: PLAN(), draft })
    check('🔴 ④ 얇은 300자 · 원래 길이 모름 → 첫 벌만(앞판 그대로)',
      collapseRepeatedBody(capped, null).text === B191 && a4.evidence.bodyLength === B191.length
      && JSON.stringify(a4.evidence.spans) === JSON.stringify(a3.evidence.spans), `${a4.evidence.bodyLength}`)

    // ⑤ 결함 재판정 경로 — 원래 길이 null 을 넘긴다 · null 이면 바뀐 함수 전부가 앞판 호출(값 없이)과 글자 하나 다르지 않다
    const recBody = sourceEvidenceOf({ evidence: a3.evidence.spans.map((x) => ({ kind: x.kind, text: x.text })) } as unknown as ReviewArtifact).rawBody
    const same = [B421, twice, capped, recBody].every((b) =>
      JSON.stringify(collapseRepeatedBody(b, null)) === JSON.stringify(collapseRepeatedBody(b))
      && JSON.stringify(buildEvidencePacket({ sourceArticleId: 'x', title: T421, maskedBody: b, originalLength: null }))
        === JSON.stringify(buildEvidencePacket({ sourceArticleId: 'x', title: T421, maskedBody: b })))
    check('🔴 ⑤ 결함 재판정(원래 길이 null) — 걷기 · 묶음이 앞판 호출과 같다',
      gateBodyLengthOf('head', recBody, null) === null && same)
    check('⑤ 결함 재검증 문맥은 여전히 원래 길이를 null 로 넘긴다',
      /gateBodyLengthOf\([^\n]*, src\.rawBody, null\)/.test(readFileSync('scripts/lib/defect-reverify-context.mts', 'utf-8')))
  }

  // ─────────────────────────────────────────────────────────
  console.log('\n⓪ 쓰기 — 원자적 · 0600 · 행 상한 · 빈 회차는 파일 없음')
  {
    const empty = writeWorkingSource([], { cafeId: 'wgang', runId: 'E' }, { dataDir: DIR })
    check('쓸 행이 없으면 파일을 만들지 않는다', empty.path === null && empty.rows === 0)
    const big = writeWorkingSource([row({ body: B600.repeat(10) }), row({ sourceArticleId: '2', capturedAt: '' , body: B191 })], { cafeId: 'wgang', runId: 'BIG' }, { dataDir: DIR })
    const rows = readFileSync(big.path!, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as WorkingSourceRow)
    check(`한 행은 ${WORKING_SOURCE_ROW_MAX_CHARS}자에서 자르고 · 수집 시각 없는 행은 쓰지 않는다`, rows.length === 1 && rows[0]!.body.length === WORKING_SOURCE_ROW_MAX_CHARS)
    check('경로 · 권한', big.path === workingSourcePathOf(DIR, 'wgang', 'BIG')
      && (Number.parseInt((await import('node:fs')).statSync(big.path!).mode.toString(8).slice(-3), 10) === 600))
  }
} finally {
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail — DB 0 · 네트워크 0 · LLM 0\n`)
process.exit(fail === 0 ? 0 : 1)
