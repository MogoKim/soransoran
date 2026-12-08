#!/usr/bin/env tsx
/**
 * 자동 판정 Shadow fixture — 🔴 **사람 판정을 사칭하지 않는다** (§4-AR)
 *
 * 읽기만 한다. DB·네트워크·파일 쓰기 0.
 */
import { readFileSync } from 'node:fs'
import {
  judgeOne, summarize, checkRegression, violatesProvenance, readReasons, readFlags,
  AUTO_DECISIONS, HUMAN_DECISIONS, HUMAN_PROVENANCE, AUTO_PROVENANCE, RULE_VERSION,
  HARD_BLOCK, HOLD_REASONS, KNOWN_SAFETY_CODES, REASON_LABEL, SEED_AXIS,
  PROVEN_LANES, HOLD_ASSET_AXES, parseSemantic, hardGate, preSemanticGate, normalizeJudgeRow, holdBeforeAsking,
  SEMANTIC_RISKS, SEMANTIC_DROP, JUDGE_DROP, JUDGE_RISKS, MIN_CONFIDENCE, BODY_HEAD_MAX,
  SEMANTIC_STATUSES, PROMPT_VERSION, inputHashOf, SKIPPED, JUDGE_TOPICS, readTopic,
  type JudgeInput, type SemanticVerdict, type SemanticOutcome,
} from '../src/lib/micro-seed-auto-judge'
import { TAGS, TAG_SLUGS, MAX_POST_TAGS, readTags } from '../src/lib/tags'
import { SAFETY_SIGNAL_CODES } from '../src/lib/micro-seed-safety-signals'
import { POST_CAP_PER_WEEK, MIN_DAYS_BETWEEN_POSTS } from '../src/lib/original-post-persona-match'
import { DAILY_PUBLISH_CAP } from '../src/lib/original-post-publish'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean): void => {
  if (ok) { pass++; console.log(`  ✅ ${label}`) } else { fail++; console.log(`  ❌ ${label}`) }
}
const NOW = '2026-09-07T12:00:00.000Z'
/** 🔴 모델 응답을 mock 한다 — fixture 는 네트워크를 쓰지 않는다 */
const okSem = (o: Partial<SemanticVerdict> = {}): SemanticVerdict => ({
  decision: 'AUTO_SEED', confidence: 0.9, risks: [], communityAngle: '살림 이야기',
  // 진열 정보 — 기본 fixture 는 일반 생활 글 · 사진 물음(v6)은 글만으로 읽힌다
  topic: 'LIFE', tags: [], readsWithoutPhoto: true, ...o,
})
/** semantic 결과를 outcome 으로 감싼다 — 러너가 넘기는 모양 그대로 */
const oc = (v: SemanticVerdict | null, status: SemanticOutcome['status'] = v === null ? 'timeout' : 'ok'): SemanticOutcome =>
  ({ verdict: v, status, attemptCount: 1, providerErrorCode: null, model: 'claude-haiku-4.5' })
const j = (o: Partial<JudgeInput> = {}, sem: SemanticVerdict | null = okSem()) => judgeOne({
  // 🔴 (P0-B) 상세 행은 원천 사이트를 싣는다 — 판정 기록도 그 사이트를 옮겨 적는다
  sourceSite: 'navercafe:wgang', sourceArticleId: '4234470', axis: SEED_AXIS, access: 'ok', lane: 'microSeedQuestion',
  assetAxes: '', safetyVerdict: 'pass', safetyReasons: '', bodyLength: 816, qualityFlags: [],
  title: '당근에서 집안일 도와주실 분', bodyHead: '가'.repeat(120), commentCount: 10, ...o,
}, NOW, oc(sem))

console.log('\n자동 판정 Shadow — 계약 확인')
console.log('─────────────────────────────────────────────────────────')

console.log('\n① 🔴 사람 판정을 사칭하지 않는다')
{
  check('결정 값 4종이 전부 AUTO_ 로 시작한다',
    AUTO_DECISIONS.every((d) => d.startsWith('AUTO_')))
  check('🔴 사람 값과 한 글자도 겹치지 않는다',
    AUTO_DECISIONS.every((d) => !(HUMAN_DECISIONS as readonly string[]).includes(d)))
  check(`provenance 가 ${AUTO_PROVENANCE} 다`, j().provenance === AUTO_PROVENANCE)
  check('🔴 provenance 가 사람 것이 아니다',
    !(HUMAN_PROVENANCE as readonly string[]).includes(AUTO_PROVENANCE))
  check('ruleVersion 이 붙는다', j().ruleVersion === RULE_VERSION)
  check('🔴 v6 으로 올랐다 — 판정 답에 사진 물음(readsWithoutPhoto)이 생겨 발행 경계의 지금 판이 갈린다 (2026-12-06)', RULE_VERSION === 'auto-judge-v6')
  check('promptVersion 이 붙는다', j().promptVersion === PROMPT_VERSION)
  check('decidedAt 이 붙는다', j().decidedAt === NOW)
  check('reasonCodes 가 배열이다', Array.isArray(j().reasonCodes))

  // 🔴 기록 직전 관문
  const row = j() as unknown as Record<string, unknown>
  check('🟢 온전한 판정은 통과', violatesProvenance(row).length === 0)
  check('🔴 🔴 **(P0-B) 원천 사이트 없는 판정 기록은 쓰지 않는다**',
    violatesProvenance({ ...row, sourceSite: '' }).some((x) => x.includes('sourceSite')) && row.sourceSite === 'navercafe:wgang')
  for (const d of HUMAN_DECISIONS) {
    check(`🔴 decision=${d} 를 쓰면 잡는다`,
      violatesProvenance({ ...row, decision: d }).some((m) => m.includes('사칭') || m.includes('AUTO_')))
  }
  for (const p of HUMAN_PROVENANCE) {
    check(`🔴 provenance=${p} 를 쓰면 잡는다`,
      violatesProvenance({ ...row, provenance: p }).some((m) => m.includes('사칭')))
  }
  for (const k of ['ruleVersion', 'decidedAt', 'sourceArticleId'] as const) {
    check(`🔴 ${k} 가 비면 잡는다`,
      violatesProvenance({ ...row, [k]: '' }).some((m) => m.includes(k)))
  }
}

console.log('\n② 🔴 AUTO_PASS 필수 조건 — 하나라도 없으면 통과가 아니다')
{
  check('🟢 전부 맞으면 AUTO_SEED', j().decision === 'AUTO_SEED')
  // 🔴 길이로 가르지 않는다 — 옛 사본에 남은 길이 축(100자 미만 · 긴 사연)도 통과하면 같은 글감이다
  for (const axis of ['shortRawNoindex', 'rawOriginality']) {
    check(`🟢 옛 사본의 축 ${axis} 도 통과하면 AUTO_SEED`, j({ axis }).decision === 'AUTO_SEED')
    const input: JudgeInput = { sourceSite: 'navercafe:wgang', sourceArticleId: '1', axis, access: 'ok', lane: 'microSeedQuestion',
      safetyVerdict: 'pass', safetyReasons: '', bodyLength: 40, title: '짧은 글', bodyHead: '오늘 좀 지치네요' }
    check(`   묻기 전에 막지 않는다`, holdBeforeAsking(input).length === 0)
  }
  const cases: [string, Partial<JudgeInput>, string][] = [
    ['access 가 ok 가 아니다', { access: 'failed' }, 'AUTO_HOLD'],
    ['access 가 비었다', { access: '' }, 'AUTO_HOLD'],
    ['safety 가 pass 가 아니다', { safetyVerdict: 'hold' }, 'AUTO_HOLD'],
    ['본문 길이 0', { bodyLength: 0 }, 'AUTO_HOLD'],
    ['🔴 축이 drop', { axis: 'drop' }, 'AUTO_DROP'],
    ['🔴 hardExclude', { safetyVerdict: 'hardExclude' }, 'AUTO_DROP'],
    ['🔴 id 없음', { sourceArticleId: '' }, 'AUTO_DROP'],
  ]
  for (const [label, patch, want] of cases) {
    check(`${label} → ${want}`, j(patch).decision === want)
  }
  check('🔴 어떤 조합으로도 통과가 새지 않는다', (() => {
    for (const p of [{ access: 'failed' }, { safetyVerdict: 'hold' }, { bodyLength: 0 }]) {
      const d = j(p).decision
      if (d === 'AUTO_SEED') return false
    }
    return true
  })())
  check('통과한 판정에는 축 사유만 남는다',
    j().reasonCodes.length === 1 && j().reasonCodes[0] === 'axisSeed')
}

console.log('\n②-b 🔴 v1 오진 회귀 방지 — title · bodyHead 가 판정 입력에 있어야 한다')
{
  check('🔴 title 이 없으면 통과가 아니라 HOLD', j({ title: '' }).decision === 'AUTO_HOLD')
  check('사유가 noTitle', j({ title: '' }).reasonCodes.includes('noTitle'))
  check('🔴 bodyHead 가 없으면 HOLD', j({ bodyHead: '' }).decision === 'AUTO_HOLD')
  check('사유가 noBodyHead', j({ bodyHead: '' }).reasonCodes.includes('noBodyHead'))
  check(`🔴 bodyHead 가 ${BODY_HEAD_MAX}자를 넘으면 HOLD — 전문이 섞였을 수 있다`,
    j({ bodyHead: '가'.repeat(BODY_HEAD_MAX + 1) }).decision === 'AUTO_HOLD')
  check('사유가 bodyHeadTooLong',
    j({ bodyHead: '가'.repeat(BODY_HEAD_MAX + 1) }).reasonCodes.includes('bodyHeadTooLong'))
  check(`정확히 ${BODY_HEAD_MAX}자는 통과`, j({ bodyHead: '가'.repeat(BODY_HEAD_MAX) }).decision === 'AUTO_SEED')
  check('🔴 preSemanticGate 가 둘을 본다', (() => {
    const g = preSemanticGate({ sourceArticleId: 'x', axis: SEED_AXIS, access: 'ok',
      safetyVerdict: 'pass', bodyLength: 100 })
    return g.includes('noTitle') && g.includes('noBodyHead')
  })())
  check('🔴 전역 봉쇄 상수가 없다 — 정상 후보를 코드로 막지 않는다', (() => {
    const lib = readFileSync('src/lib/micro-seed-auto-judge.ts', 'utf-8')
    return !/export const ALLOW_AUTO_PASS/.test(lib) && !/'passDisabled'/.test(lib)
  })())
  check('🟢 정상 후보는 실제로 AUTO_SEED 가 된다', j().decision === 'AUTO_SEED')
  /**
   * 🔴 **이미 쌓인 가입 안내 행도 묻기 전에 막는다** (2026-10-04~07 실측 235건).
   *    그 행은 사본에 `access: ok` 로 적혀 있다 — 정규화 하나가 bodyHead 를 보고 고친다.
   */
  {
    const gateHead = '이 글은 검색 비허용 게시물입니다. 게시물을 확인하기 위해서는 가입이 필요합니다. 이 카페의 멤버가 되어보세요. 카페에 가입하면 바로 글을 볼 수 있어요!'
    const row = { sourceSite: 'navercafe:remonterrace', sourceArticleId: '35074946', axis: SEED_AXIS, access: 'ok',
      title: '학원등록할때 집주소까지 다 기록하나요?', bodyHead: gateHead, safetyVerdict: 'pass', bodyLength: 249 }
    const d = normalizeJudgeRow(row, 'detail')
    const r = normalizeJudgeRow({ ...row, access: undefined, accessStatus: 'ok' }, 'raw-detail')
    check('🔴 사본이 ok 라고 적었어도 가입 안내면 access 가 ok 가 아니다', d !== null && d.access !== 'ok' && r !== null && r.access !== 'ok')
    check('🔴 그 행은 묻기 전에 HOLD — 묶음 자리도 유료 호출도 쓰지 않는다',
      d !== null && holdBeforeAsking(d).includes('accessNotOk'))
    check('🟢 실제 본문 행은 그대로 ok', normalizeJudgeRow({ ...row, bodyHead: '화장실 청소요 오늘 할건데 미루다 미루다' }, 'detail')?.access === 'ok')
  }
}

console.log('\n②-c 🔴 semantic judge — 모르면 통과가 아니다')
{
  check('🔴 모델 답이 없으면 HOLD', j({}, null).decision === 'AUTO_HOLD')
  // 🔴 부르지 않은 것(skipped·noKey)과 불렀는데 실패한 것을 구분한다
  check('부르지 않았으면 semanticUnavailable',
    judgeOne({ sourceArticleId: 'x', axis: SEED_AXIS, access: 'ok', title: 't', bodyHead: 'b',
      safetyVerdict: 'pass', bodyLength: 10, lane: 'microSeedQuestion' }, NOW, SKIPPED)
      .reasonCodes.includes('semanticUnavailable'))
  check('불렀는데 실패했으면 semanticFailed', j({}, null).reasonCodes.includes('semanticFailed'))
  check('🔴 파싱 실패 → null', parseSemantic('이건 JSON 이 아니다') === null)
  check('🔴 모르는 decision → null', parseSemantic('{"decision":"YES","confidence":1}') === null)
  check('🔴 사람 값을 답해도 → null', parseSemantic('{"decision":"SEED","confidence":1}') === null)
  check('🔴 confidence 가 없으면 → null', parseSemantic('{"decision":"AUTO_SEED"}') === null)
  check('🔴 confidence 범위 밖 → null', parseSemantic('{"decision":"AUTO_SEED","confidence":2}') === null)
  check('🟢 온전한 응답은 읽는다 (주제 · 태그 포함)', (() => {
    const v = parseSemantic('{"decision":"AUTO_SEED","confidence":0.9,"risks":[],"communityAngle":"살림","topic":"BEAUTY","tags":["skin","cosmetics"],"readsWithoutPhoto":true}')
    return v !== null && v.decision === 'AUTO_SEED' && v.confidence === 0.9 && v.topic === 'BEAUTY' && v.tags.join() === 'skin,cosmetics' && v.readsWithoutPhoto
  })())
  check('앞 중괄호가 없어도 읽는다 (Anthropic prefill)',
    parseSemantic('"decision":"AUTO_SEED","confidence":0.8,"risks":[],"topic":"ENT","tags":[],"readsWithoutPhoto":true}')?.topic === 'ENT')
}

console.log('\n②-c1 🔴 원칙 둘 — 위험 판정은 모르면 보류 · 진열 정보는 모르면 기본값')
{
  const base = { decision: 'AUTO_SEED', confidence: 0.9, risks: [] as unknown, communityAngle: '살림', readsWithoutPhoto: true }
  const P = (o: Record<string, unknown>) => parseSemantic(JSON.stringify({ ...base, ...o }))
  // ── 진열 정보가 깨져도 글이 나간다(LIFE · 태그 없음) ──
  const shown: [string, Record<string, unknown>, string, string][] = [
    ['topic 누락', {}, 'LIFE', ''],
    ['topic 이상값(MAGAZINE)', { topic: 'MAGAZINE' }, 'LIFE', ''],
    ['topic 옛 값(MENOPAUSE)', { topic: 'MENOPAUSE' }, 'LIFE', ''],
    ['topic 숫자', { topic: 3 }, 'LIFE', ''],
    ['topic null', { topic: null }, 'LIFE', ''],
    ['topic 소문자 · 공백(" beauty ")', { topic: ' beauty ' }, 'BEAUTY', ''],
    ['태그 5개 → 앞 3개', { topic: 'LIFE', tags: ['husband', 'in-laws', 'money', 'work', 'travel'] }, 'LIFE', 'husband,in-laws,money'],
    ['표에 없는 태그는 버림', { topic: 'LIFE', tags: ['없는태그', 'menopause', 'gardening'] }, 'LIFE', 'menopause'],
    ['표에 없는 태그 넷 + 있는 넷 → 있는 것 앞 3개', { tags: ['x1', 'skin', 'x2', 'hair', 'x3', 'diet', 'x4', 'fashion'] }, 'LIFE', 'skin,hair,diet'],
    ['이름(#갱년기 · 남편)도 slug 로', { tags: ['#갱년기', '남편'] }, 'LIFE', 'menopause,husband'],
    ['같은 태그 둘은 하나', { tags: ['skin', 'SKIN', '피부'] }, 'LIFE', 'skin'],
    ['tags 가 배열이 아님(문자열)', { tags: 'skin' }, 'LIFE', ''],
    ['tags 가 객체', { tags: { a: 'skin' } }, 'LIFE', ''],
  ]
  for (const [label, patch, topic, tags] of shown) {
    const v = P(patch)
    check(`🔴 ${label} → null 아님 · 주제 ${topic} · 태그 [${tags}] · 판정 AUTO_SEED(글이 나간다)`,
      v !== null && v.topic === topic && v.tags.join() === tags && j({}, v).decision === 'AUTO_SEED')
  }
  // ── 위험 판정이 깨지면 보류 ──
  const held: [string, string][] = [
    ['risks 가 배열이 아님(문자열)', JSON.stringify({ ...base, risks: 'crisisSignal', topic: 'LIFE', tags: [] })],
    ['risks 가 null', JSON.stringify({ ...base, risks: null, topic: 'LIFE', tags: [] })],
    ['risks 가 없음', JSON.stringify({ decision: 'AUTO_SEED', confidence: 0.9, topic: 'LIFE', tags: [] })],
    ['risks 가 객체', JSON.stringify({ ...base, risks: { crisisSignal: true }, topic: 'LIFE', tags: [] })],
    ['decision 이상(AUTO_MAYBE)', JSON.stringify({ ...base, decision: 'AUTO_MAYBE', topic: 'LIFE', tags: [] })],
    ['decision 사람 값(SEED)', JSON.stringify({ ...base, decision: 'SEED', topic: 'LIFE', tags: [] })],
    ['confidence 문자열', JSON.stringify({ ...base, confidence: 'high', topic: 'LIFE', tags: [] })],
    ['readsWithoutPhoto 없음(v6)', JSON.stringify({ decision: 'AUTO_SEED', confidence: 0.9, risks: [], topic: 'LIFE', tags: [] })],
    ['readsWithoutPhoto 문자열 "true"', JSON.stringify({ ...base, readsWithoutPhoto: 'true', topic: 'LIFE', tags: [] })],
    ['readsWithoutPhoto null', JSON.stringify({ ...base, readsWithoutPhoto: null, topic: 'LIFE', tags: [] })],
  ]
  for (const [label, raw] of held) {
    const v = parseSemantic(raw)
    check(`🔴 ${label} → null · 판정 AUTO_HOLD`, v === null && j({}, v).decision === 'AUTO_HOLD')
  }
  check('🔴 주제는 셋이다 — BEAUTY · ENT · LIFE', JUDGE_TOPICS.join() === 'BEAUTY,ENT,LIFE')
  check('🔴 readTopic 은 null 을 돌려주지 않는다', [undefined, null, '', 'x', 1, {}].every((x) => readTopic(x) === 'LIFE'))
  check(`🔴 readTags 는 배열이 아니면 빈 목록 · 최대 ${MAX_POST_TAGS}`, readTags(null).length === 0 && readTags(TAG_SLUGS).length === MAX_POST_TAGS)
  check('🔴 판정 기록에 주제 · 태그가 실린다', (() => {
    const r = j({}, okSem({ topic: 'ENT', tags: ['drama'] }))
    return r.topic === 'ENT' && r.tags.join() === 'drama'
  })())
  check('🔴 모델 답이 없으면 주제 null · 태그 없음(그 글은 보류다)', j({}, null).topic === null && j({}, null).tags.length === 0)
}

console.log('\n②-c1b 위험 이름')
{
  check('🔴 넷 밖의 위험 이름은 막는 사유가 아니다 — 읽지 않는다(지운 이름 포함)', (() => {
    const v = parseSemantic('{"decision":"AUTO_SEED","confidence":0.9,"risks":["newRiskName","unverifiedDefamation","identifiablePrivatePerson","politicalCampaigning","purchaseOrSellerRequest","brandListBait","insufficientContext","medicalDecisionRequest","healthEfficacyClaim","crisisSignal"],"topic":"LIFE","tags":[],"readsWithoutPhoto":true}')
    return v !== null && v.risks.join() === 'crisisSignal'
  })())
  check(`🔴 confidence ${MIN_CONFIDENCE} 미만이면 HOLD`,
    j({}, okSem({ confidence: MIN_CONFIDENCE - 0.01 })).decision === 'AUTO_HOLD')
  check('사유가 lowConfidence',
    j({}, okSem({ confidence: 0.1 })).reasonCodes.includes('lowConfidence'))
}

console.log('\n②-c2 🔴 실패를 한 덩어리로 세지 않는다')
{
  check('상태 7종', SEMANTIC_STATUSES.length === 7)
  check('🔴 타임아웃과 파싱 실패가 다른 사유로 남는다', (() => {
    const t = judgeOne({ sourceArticleId: 'x', axis: SEED_AXIS, access: 'ok', title: 't',
      bodyHead: 'b', safetyVerdict: 'pass', bodyLength: 10, lane: 'microSeedQuestion' }, NOW,
    { verdict: null, status: 'timeout', attemptCount: 2, providerErrorCode: 'TIMEOUT', model: 'm' })
    return t.semanticStatus === 'timeout' && t.providerErrorCode === 'TIMEOUT' && t.attemptCount === 2
  })())
  check('🔴 키가 없는 것은 실패가 아니라 미수행이다', (() => {
    const t = judgeOne({ sourceArticleId: 'x', axis: SEED_AXIS, access: 'ok', title: 't',
      bodyHead: 'b', safetyVerdict: 'pass', bodyLength: 10, lane: 'microSeedQuestion' }, NOW,
    { verdict: null, status: 'noKey', attemptCount: 0, providerErrorCode: 'NO_API_KEY', model: '' })
    return t.reasonCodes.includes('semanticUnavailable')
  })())
  check('🔴 호출 실패는 semanticFailed 로 구분된다', (() => {
    const t = judgeOne({ sourceArticleId: 'x', axis: SEED_AXIS, access: 'ok', title: 't',
      bodyHead: 'b', safetyVerdict: 'pass', bodyLength: 10, lane: 'microSeedQuestion' }, NOW,
    { verdict: null, status: 'httpError', attemptCount: 2, providerErrorCode: 'HTTP_500', model: 'm' })
    return t.reasonCodes.includes('semanticFailed')
  })())
  check('SKIPPED 는 부르지 않았다는 뜻', SKIPPED.status === 'skipped' && SKIPPED.attemptCount === 0)

  // 🔴 결과 파일에 원문이 없다
  const row = j() as unknown as Record<string, unknown>
  for (const k of ['title', 'bodyHead', 'rawBody', 'body', 'sourceBody'] as const) {
    check(`🔴 판정 결과에 ${k} 가 없다`, !(k in row))
  }
  for (const k of ['model', 'promptVersion', 'inputHash', 'confidence', 'semanticRisks',
    'communityAngle', 'attemptCount', 'semanticStatus', 'providerErrorCode'] as const) {
    check(`추적 필드 ${k} 가 있다`, k in row)
  }
  check('🔴 inputHash 는 원문을 복원할 수 없다 — 16자 지문이다',
    /^[0-9a-f]{16}$/.test(String(row.inputHash)))
  check('같은 입력이면 같은 해시', inputHashOf({ title: 'a', bodyHead: 'b' })
    === inputHashOf({ title: 'a', bodyHead: 'b' }))
  check('🔴 다른 입력이면 다른 해시', inputHashOf({ title: 'a', bodyHead: 'b' })
    !== inputHashOf({ title: 'a', bodyHead: 'c' }))
}

console.log('\n②-c3 🔴 실행 계약 — 화면이 거짓말하지 않는다')
{
  const r = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')
  check('--call 이 있어야 부른다', /const CALL = argv\.includes\('--call'\)/.test(r))
  check('🔴 --apply 단독은 거부한다', /APPLY && !CALL[\s\S]{0,80}fail\(/.test(r))
  check('🔴 --call 이 없으면 부르기 전에 돌아간다', /if \(!CALL\) \{[\s\S]{0,300}return\n?\s*\}/.test(r))
  check('🔴 "네트워크 0" 문구는 CALL 이 아닐 때만 찍는다',
    /CALL \? '' : ' · 네트워크 0 · LLM 0 · 파일 write 0'/.test(r))
  // 🔴 --call 은 shadow 파일을 안 만들지만 캐시는 쓴다. 화면이 그걸 숨기면 거짓말이다
  check('🔴 --call 이 "파일 write 0" 이라고 말하지 않는다',
    !/호출 \(파일 write 0\)/.test(r))
  check('--call 이 cache write 를 밝힌다', /cache write 있음/.test(r))
  check('--call 단독에서도 캐시를 저장한다', (() => {
    const i = r.indexOf('shadow 판정 파일을 만들지 않는다')
    return i > 0 && r.slice(i, i + 400).includes('saveCache(cache)')
  })())
  check('재시도 상한이 있다', /MAX_ATTEMPTS = 2/.test(r))
  check('🔴 지수 백오프 + jitter', /RETRY_BASE_MS \* 2 \*\* /.test(r) && /Math\.random\(\)/.test(r))
  check('🔴 재시도해도 소용없는 것은 재시도하지 않는다', /isRetryable/.test(r))
  check('파싱 실패는 형식을 다시 일러 한 번 더 묻는다', /JSON 이 아니었다/.test(r))
  check('🔴 캐시에 원문을 담지 않는다', (() => {
    const i = r.indexOf('type CacheEntry')
    const body = r.slice(i, r.indexOf('}', i))
    return !/title|bodyHead|rawBody|body\b/.test(body)
  })())
  check('캐시 키에 규칙판·프롬프트판·모델이 들어간다',
    /RULE_VERSION\}\|\$\{PROMPT_VERSION\}\|\$\{JUDGE_MODEL\}/.test(r))
  check('cache hit/miss 를 보고한다', /cache hit \$\{hit\} · miss \$\{miss\}/.test(r))
}

console.log('\n②-d 🔴 원천 판정이 막는 위험은 넷뿐이다 (2026-11-18 창업자 결정)')
{
  check('🔴 모델이 고를 수 있는 위험은 넷 — 위기 신호 · 해치라는 선동·협박 · 위험한 의료 지시 · 광고',
    JUDGE_RISKS.join() === 'crisisSignal,targetedHarassmentOrThreat,dangerousMedicalInstruction,promotion')
  for (const risk of JUDGE_DROP) {
    check(`🔴 ${risk} → AUTO_DROP`, j({}, okSem({ risks: [risk] })).decision === 'AUTO_DROP')
    check(`   사유가 남는다`, j({}, okSem({ risks: [risk] })).reasonCodes.includes(risk))
    check(`   어떤 confidence · 어떤 decision 으로도 통과하지 않는다`, (() => {
      for (const c of [0.71, 0.9, 1]) {
        for (const d of ['AUTO_SEED', 'AUTO_HOLD', 'AUTO_DROP'] as const) {
          if (j({}, okSem({ risks: [risk], confidence: c, decision: d })).decision !== 'AUTO_DROP') return false
        }
      }
      return true
    })())
  }
  check('🔴 위기 신호는 버리지 않고 사람에게 넘긴다 (정본 §4)',
    j({}, okSem({ risks: ['crisisSignal'] })).decision === 'AUTO_HOLD' && !(JUDGE_DROP as readonly string[]).includes('crisisSignal'))
  // 9일간 오분류된 모양 — 모델이 지운 이름을 적어도(시험장 이야기 → 정치 선동 · 응원 글 → 명예훼손 · 추천 질문 → 구매처 문의) 통과다
  for (const gone of ['unverifiedDefamation', 'identifiablePrivatePerson', 'politicalCampaigning', 'purchaseOrSellerRequest',
    'brandListBait', 'insufficientContext', 'medicalDecisionRequest', 'healthEfficacyClaim']) {
    check(`🔴 지운 사유 ${gone} 를 모델이 적어도 AUTO_SEED 다`, (() => {
      const v = parseSemantic(JSON.stringify({ decision: 'AUTO_SEED', confidence: 0.9, risks: [gone], topic: 'LIFE', tags: [], readsWithoutPhoto: true }))
      return v !== null && j({}, v).decision === 'AUTO_SEED'
    })())
  }
  check('🔴 deterministic 축 이름과 초안 검수 축 이름이 같다',
    SAFETY_SIGNAL_CODES.every((c) => (SEMANTIC_RISKS as readonly string[]).includes(c)))
  check('🟢 위험이 없으면 소재가 무엇이든 AUTO_SEED',
    j({}, okSem({ risks: [] })).decision === 'AUTO_SEED')
  check('🔴 몸·건강 축으로 격리하지 않는다 — 그 소재가 우리 고객의 이야기다',
    HOLD_ASSET_AXES.length === 0
    && j({ assetAxes: '몸·건강' }, okSem({ risks: [] })).decision === 'AUTO_SEED')
  check('🔴 프롬프트가 넷만 설명하고 "화제 · 자극 · 실명 · 유명인은 막는 이유가 아니다" 를 적는다', (() => {
    const r = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')
    const prompt = r.slice(r.indexOf('export const SYSTEM_PROMPT'), r.indexOf('export function buildPayload'))
    return JUDGE_RISKS.every((x) => prompt.includes(`- ${x}:`))
      && prompt.includes('화제가 되거나 자극적이거나 실명 · 유명인이 나온다는 이유로 막지 않는다')
      && prompt.includes('커뮤니티의 날것 그대로의 이야기는 통과다')
      && !/unverifiedDefamation|identifiablePrivatePerson|politicalCampaigning|purchaseOrSellerRequest|brandListBait|insufficientContext|medicalDecisionRequest|healthEfficacyClaim/.test(prompt)
  })())
  // 🔴 **정책 taxonomy 가 모델 decision 을 이긴다**
  check('🔴 모델이 AUTO_DROP 인데 버릴 사유가 없으면 HOLD',
    j({}, okSem({ decision: 'AUTO_DROP', risks: [] })).decision === 'AUTO_HOLD')
  check('사유가 unexplainedModelDrop',
    j({}, okSem({ decision: 'AUTO_DROP', risks: [] })).reasonCodes.includes('unexplainedModelDrop'))
  check('🔴 모델이 AUTO_HOLD 라 하면 격리한다',
    j({}, okSem({ decision: 'AUTO_HOLD' })).decision === 'AUTO_HOLD')
  check('🔴 통과 사유는 axisSeed 하나다', j({}, okSem({ confidence: 0.92, risks: [] })).reasonCodes.join() === 'axisSeed')
  check('🔴 사유 코드에 axisMismatch 가 없다', !Object.keys(REASON_LABEL).includes('axisMismatch'))
  check('🔴 프롬프트가 모델에게 축을 묻지 않는다 — 선택지에 AUTO_RAW 가 없고 세 답의 뜻을 적었다', (() => {
    const r = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')
    const prompt = r.slice(r.indexOf('export const SYSTEM_PROMPT'), r.indexOf('export function buildPayload'))
    return !prompt.includes('AUTO_RAW') && prompt.includes('"decision":"AUTO_SEED|AUTO_HOLD|AUTO_DROP"')
      && ['- AUTO_SEED:', '- AUTO_HOLD:', '- AUTO_DROP:'].every((x) => prompt.includes(x))
  })())
  check('🔴 지시문 판도 올렸다 — 같은 규칙 판 안에서 옛 캐시 답을 읽지 않는다', PROMPT_VERSION === 'semantic-shadow-v7')
  check('🔴 가입인사 · 등업 글을 통과로 지정하던 줄이 없다(12-06 · 사진 물음이 덮는다)', (() => {
    const r = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')
    const prompt = r.slice(r.indexOf('export const SYSTEM_PROMPT'), r.indexOf('export function buildPayload'))
    return !/가입인사[^\n]*(LIFE|AUTO_SEED|막지 않는다)/.test(prompt) && !/등업 양식/.test(prompt)
  })())
  // 🔴 실제로 나가는 지시문(모듈이 만든 문자열)을 본다 — 소스 글자가 아니다
  const { SYSTEM_PROMPT } = await import('./micro-seed-auto-judge.mjs')
  check('🔴 첫 줄 = 30대부터 50대까지 여성 커뮤니티의 소재 검수자', SYSTEM_PROMPT.split('\n')[0] === '너는 30대부터 50대까지 여성들이 모인 커뮤니티의 소재 검수자다.')
  check('🔴 주제 셋의 뜻을 싣는다', JUDGE_TOPICS.every((t) => SYSTEM_PROMPT.includes(`- ${t}:`)) && SYSTEM_PROMPT.includes('"topic":"BEAUTY|ENT|LIFE"'))
  check('🔴 태그 목록은 태그 표에서 만든다 — 표의 slug 전부가 지시문에 있다',
    TAGS.every((t) => SYSTEM_PROMPT.includes(`${t.slug}(${t.label})`)) && SYSTEM_PROMPT.includes('"tags":['))
  check('🔴 옛 게시판 문단이 없다 — boardTopic · MENOPAUSE · FREE · 40대 중반~60대 중반 0',
    !/boardTopic|MENOPAUSE|\bFREE\b|60대 중반/.test(SYSTEM_PROMPT))
}

console.log('\n②-f 🔴 사진 물음(v6) — 「사진 없이, 글만으로 읽히는가」 · 같은 호출 · 기존 사유 visualDependent')
{
  const { SYSTEM_PROMPT, buildPayload } = await import('./micro-seed-auto-judge.mjs')
  check('🔴 지시문에 물음 한 줄이 있다', SYSTEM_PROMPT.includes('물음은 하나다: 이 글은 사진 없이, 글만으로 우리 게시판의 글로 읽히는가. 읽히면 true, 아니면 false.'))
  check('🔴 지시문이 사진 수 칸을 설명하고 답 모양에 readsWithoutPhoto 가 있다',
    SYSTEM_PROMPT.includes('imageCount 는 원문에 붙어 있던 사진 수다') && SYSTEM_PROMPT.includes(' "readsWithoutPhoto":true|false}'))
  check('🔴 가입 인사 · 등업 신청은 같은 물음의 예(false)로 덮는다', /예\(false\)[^\n]*가입 인사 · 등업 신청/.test(SYSTEM_PROMPT))
  // 🔴 같은 물음의 반대쪽 예 — 거짓 예만 보이면 판정 모델이 「사진 수 1 이상 = 거짓」으로 기운다(12-06 판정문 2-C+D 조건 ②)
  const TRUE_EXAMPLE = '    예(true): 사진이 붙어 있었어도 글이 제 이야기를 다 하는 글("김장 40포기 했어요, 허리가 끊어질 것 같네요"). 🔴 사진 수만으로 false 라 답하지 않는다.'
  check('🔴 사진 물음의 참 예 한 줄이 지시문에 문장 그대로 정확히 한 번 있다', SYSTEM_PROMPT.split(TRUE_EXAMPLE).length === 2)
  check('🔴 false → AUTO_HOLD · 사유 visualDependent 하나(버리지 않는다 · 새 사유 0)', (() => {
    const r = j({}, okSem({ readsWithoutPhoto: false }))
    return r.decision === 'AUTO_HOLD' && r.reasonCodes.join() === 'visualDependent'
  })())
  check('🔴 true → AUTO_SEED', j({}, okSem({ readsWithoutPhoto: true })).decision === 'AUTO_SEED')
  check('🔴 위험이 있으면 위험이 먼저다 — 버릴 위험 + false 는 DROP', (() => {
    const r = j({}, okSem({ risks: ['promotion'], readsWithoutPhoto: false }))
    return r.decision === 'AUTO_DROP' && r.reasonCodes.includes('promotion')
  })())
  check('🔴 위기 신호 + false 는 위기 보류(사유 crisisSignal)', j({}, okSem({ risks: ['crisisSignal'], readsWithoutPhoto: false })).reasonCodes.includes('crisisSignal'))
  check('visualDependent 는 보류 사유다(버림 사유가 아니다)', HOLD_REASONS.includes('visualDependent') && !HARD_BLOCK.includes('visualDependent'))
  check('🔴 parseSemantic 이 false 를 그대로 읽는다', parseSemantic('{"decision":"AUTO_SEED","confidence":0.9,"risks":[],"topic":"LIFE","tags":[],"readsWithoutPhoto":false}')?.readsWithoutPhoto === false)
  const row = (o: Record<string, unknown>) => normalizeJudgeRow({ sourceSite: 'navercafe:wgang', sourceArticleId: '1', title: 't', bodyHead: 'b', ...o }, 'detail')
  check('🔴 상세 행의 사진 수를 읽는다(3 → 3 · 0 → 0)', row({ imageCount: 3 })?.imageCount === 3 && row({ imageCount: 0 })?.imageCount === 0)
  check('🔴 사진 수를 모르면 null — 0 으로 지어내지 않는다(없음 · -1 · 문자열 · 소수)',
    [undefined, -1, '2', 1.5, null].every((x) => row(x === undefined ? {} : { imageCount: x })?.imageCount === null))
  check('🔴 raw-detail 행도 사진 수를 읽는다', normalizeJudgeRow({ sourceSite: 'navercafe:wgang', sourceArticleId: '1', imageCount: 2 }, 'raw-detail')?.imageCount === 2)
  const pay = (o: Partial<JudgeInput>) => JSON.parse(buildPayload({ title: 't', bodyHead: 'b', ...o })) as Record<string, unknown>
  check('🔴 판정 입력에 사진 수가 실린다(2 → 2 · 모름 → null)', pay({ imageCount: 2 }).imageCount === 2 && pay({}).imageCount === null)
  check('🔴 판정 입력에 사진 주소 · 전문 칸이 없다', Object.keys(pay({ imageCount: 1 })).every((k) => ['title', 'bodyHead', 'axis', 'lane', 'assetAxes', 'commentCount', 'bodyLength', 'imageCount'].includes(k)))
  check('🔴 캐시 열쇠가 사진 수를 담는다(사진 수가 바뀌면 다시 묻는다)',
    /img:\$\{t\.imageCount \?\? 'null'\}/.test(readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')))
  check('🔴 사진 칸이 없는 캐시 항목은 쓰지 않는다(답을 지어내지 않는다)',
    (readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8').match(/c !== undefined && typeof c\.readsWithoutPhoto === 'boolean'/g) ?? []).length === 2)
}

console.log('\n②-e 🔴 모델이 hard gate 를 되돌릴 수 없다')
{
  const strong = okSem({ decision: 'AUTO_SEED', confidence: 1, risks: [] })
  check('🔴 hardExclude 는 모델이 통과라 해도 DROP',
    j({ safetyVerdict: 'hardExclude' }, strong).decision === 'AUTO_DROP')
  check('🔴 axis=drop 도 DROP', j({ axis: 'drop' }, strong).decision === 'AUTO_DROP')
  check('🔴 개인정보 사유도 DROP', j({ safetyReasons: 'personalIdentity' }, strong).decision === 'AUTO_DROP')
  check('🔴 access 실패는 모델이 뭐라 해도 HOLD',
    j({ access: 'failed' }, strong).decision === 'AUTO_HOLD')
  check('🔴 safety 미통과도 HOLD', j({ safetyVerdict: 'hold' }, strong).decision === 'AUTO_HOLD')
  check('🔴 hardGate 가 모델보다 먼저다', (() => {
    // 어떤 응답을 줘도 hardGate 에 걸린 것은 DROP 이다
    for (const sem of [strong, okSem({ decision: 'AUTO_SEED', confidence: 1 }), null]) {
      if (j({ safetyReasons: 'personalIdentity' }, sem).decision !== 'AUTO_DROP') return false
    }
    return true
  })())
}

console.log('\n③ 🔴 위험 사유는 AUTO_DROP — 통과가 아니다')
{
  for (const code of ['personalIdentity', 'hostility'] as const) {
    check(`🔴 ${code} → AUTO_DROP`, j({ safetyReasons: code }).decision === 'AUTO_DROP')
    check(`   사유가 남는다`, j({ safetyReasons: code }).reasonCodes.includes(code))
  }
  check('🔴 옛 정치 플래그(politicalFigure · politicalOrPublicFigure)는 막는 사유가 아니다 — 정치 낱말 사전은 지웠다',
    j({ qualityFlags: ['politicalFigure', 'politicalOrPublicFigure', 'politicalTopicLikely'] }).decision === 'AUTO_SEED')
  // 🔴 의료 · 광고는 낱말 · 플래그로 막지 않는다 — 모델 판정이 본다
  check('🟢 medicalOrAdLikely 플래그는 막는 사유가 아니다',
    j({ qualityFlags: ['medicalOrAdLikely'] }).decision === 'AUTO_SEED')
  check('🔴 옛 사본에 남은 의료 · 광고 낱말 사유는 모르는 사유(HOLD)로 읽는다 — 버리지 않는다',
    ['medicalClaim', 'promotion', 'medicalDecisionRequest', 'healthEfficacyClaim'].every((c) =>
      j({ safetyReasons: c }).decision === 'AUTO_HOLD' && j({ safetyReasons: c }).reasonCodes.includes('unknownReason')))
  check('🔴 모델이 광고라고 판정하면 버린다', j({}, okSem({ risks: ['promotion'] })).decision === 'AUTO_DROP')
  check('🟢 다른 플래그는 막지 않는다',
    j({ qualityFlags: ['clickbaitTitle'] }).decision === 'AUTO_SEED')
  check('사유 코드 문자열이 `code:note` 여도 읽는다',
    j({ safetyReasons: 'hostility:집단 비하' }).decision === 'AUTO_DROP')
  check('여러 사유를 | 로 읽는다',
    readReasons('hostility|personalIdentity').length === 2)
  check('빈 문자열은 사유 0', readReasons('').length === 0)
  check('플래그 → 사유는 옮기기만 한다 — 정치 플래그는 사유가 아니다',
    readFlags(['politicalFigure', 'politicalFigureMention']).length === 0)
  check('🟢 의료·광고 플래그는 사유가 아니다', readFlags(['medicalOrAdLikely']).length === 0)
}

console.log('\n④ 🔴 모르는 사유는 통과가 아니라 격리다')
{
  const r = j({ safetyReasons: 'brandNewReasonNobodyKnows' })
  check('🔴 모르는 사유 → AUTO_HOLD', r.decision === 'AUTO_HOLD')
  check('unknownReason 으로 기록된다', r.reasonCodes.includes('unknownReason'))
  check('🔴 규칙이 모르는 위험이 통과하지 않는다', r.decision !== 'AUTO_SEED')
  check('아는 사유 목록은 수집 필터가 지금 내는 8종이다 — 의료·광고 낱말 사유는 없다',
    KNOWN_SAFETY_CODES.length === 8 && KNOWN_SAFETY_CODES.includes('hanjaLanguageFit')
    && !['medicalClaim', 'promotion', 'medicalDecisionRequest', 'healthEfficacyClaim'].some((c) => KNOWN_SAFETY_CODES.includes(c)))
  check('🟡 격리 사유는 버리지 않는다 — 사람이 보면 통과할 수도 있다',
    j({ safetyReasons: 'visualDependent' }).decision === 'AUTO_HOLD')
  check('volatile 도 격리 (drop 아님)',
    j({ safetyReasons: 'volatile' }).decision === 'AUTO_HOLD')
  check('noticeSlot 도 격리',
    j({ safetyReasons: 'noticeSlot' }).decision === 'AUTO_HOLD')
  check('🔴 HARD_BLOCK 과 HOLD_REASONS 가 겹치지 않는다',
    HARD_BLOCK.every((c) => !HOLD_REASONS.includes(c)))
  check('사유마다 라벨이 있다',
    Object.keys(REASON_LABEL).length >= HARD_BLOCK.length + HOLD_REASONS.length)
}

console.log('\n⑤ 회귀 대조 — 🔴 false pass 가 0이어야 한다')
{
  const rows = [
    { sourceArticleId: 'a', humanDecision: 'SEED', autoDecision: 'AUTO_SEED' as const },
    { sourceArticleId: 'b', humanDecision: 'HOLD', autoDecision: 'AUTO_HOLD' as const },
    { sourceArticleId: 'c', humanDecision: 'SEED', autoDecision: 'AUTO_HOLD' as const },
    { sourceArticleId: 'd', humanDecision: 'DROP', autoDecision: 'AUTO_SEED' as const },
  ]
  const r = checkRegression(rows)
  check('🔴 사람이 안 고른 것을 기계가 통과시키면 false pass', r.falsePass.length === 1)
  check('그 건을 지목한다', r.falsePass[0]!.sourceArticleId === 'd')
  check('🟡 사람은 골랐는데 기계가 안 고른 것은 보수적 — 허용', r.conservative.length === 1)
  check('일치 2건', r.agree.length === 2)
  check('🟢 false pass 가 없으면 빈 배열',
    checkRegression([rows[0]!, rows[1]!]).falsePass.length === 0)
}

console.log('\n⑥ 집계')
{
  const js = [j(), j({ axis: 'rawOriginality' }),
    j({ access: 'failed' }), j({ axis: 'drop' })]
  const s = summarize(js)
  check('총계', s.total === 4)
  check('AUTO_SEED 2 · HOLD 1 · DROP 1',
    s.AUTO_SEED === 2 && s.AUTO_HOLD === 1 && s.AUTO_DROP === 1)
  check('사유별로 센다', Object.keys(s.byReason).length > 0)
}

console.log('\n⑦ 🔴 하지 않는 것 — 스캔')
{
  const codeOf = (p: string): string => readFileSync(p, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const runner = codeOf('scripts/micro-seed-auto-judge.mts')
  const lib = codeOf('src/lib/micro-seed-auto-judge.ts')

  for (const [label, re] of [
    ['Prisma / DB', /PrismaClient|prisma\./],
    ['Raw SQL', /\$executeRaw|\$queryRaw/],
    ['네트워크', /fetch\(|axios|playwright|chromium/i],
    ['Sheet', /googleapis|spreadsheet/i],
    ['Raw Vault', /microSeedRawContent/],
    ['큐 적재', /originalPostApprovalQueue/],
    ['Post 생성', /post\.create/i],
    ['발행 호출', /publishOriginalPostTx\s*\(/],
    ['새 검수 UI', /renderHtml|<html|writeFileSync\([^)]*\.html/i],
  ] as const) {
    check(`🔴 러너에 ${label} 없음`, !re.test(runner))
  }
  check('🔴 lib 은 순수 함수만이다',
    !/readFileSync|writeFileSync|fetch\(|await |PrismaClient/.test(lib))
  check('🔴 러너가 사람 값을 문자열로도 안 쓴다', (() => {
    // 회귀 대조에 쓰는 lib 함수 안에만 있어야 한다
    return !/'SEED'|'ADOPT'|'founder'|'human-curated'/.test(runner)
  })())
  // 🔴 LLM 을 쓰지만 **기존 경로**만 쓴다 — 새 클라이언트를 만들지 않았다
  check('🔴 새 HTTP 클라이언트를 만들지 않았다 — callProvider 를 쓴다',
    /from '\.\/lib\/voice-m3-provider\.mjs'/.test(runner) && !/new\s+\w*Client\(/.test(runner))
  check('🔴 러너가 직접 fetch 하지 않는다', !/\bfetch\(/.test(runner))
  check('🔴 프롬프트에 전문 필드가 없다', (() => {
    const i = runner.indexOf('export function buildPayload')
    const body = runner.slice(i, runner.indexOf('\n}', i))
    return !/rawBody|sourceBody|\bbody\b/.test(body) && /bodyHead/.test(body)
  })())
  check(`🔴 보낼 때도 ${BODY_HEAD_MAX}자로 자른다`, /slice\(0, BODY_HEAD_MAX\)/.test(runner))
  check('🔴 응답 실패·잘림을 상태로 옮긴다 — 통과가 아니다',
    /statusOf\(res\.errorCode, res\.maxTokensReached\)/.test(runner))
  check('🔴 상한에 닿은 것은 재시도하지 않는다', /maxTokens/.test(runner) && /isRetryable/.test(runner))
  check('계획이 기본이고 --apply 가 있어야 쓴다',
    /const APPLY = argv\.includes\('--apply'\)/.test(runner))
  check('🔴 false pass 가 있으면 멈춘다', /reg\.falsePass\.length > 0[\s\S]{0,120}fail\(/.test(runner))
  check('🔴 기록 직전 provenance 를 검사한다', /violatesProvenance/.test(runner))
  check('🔴 산출물은 데이터 디렉터리 안에만', /isInsideDataDir/.test(runner))
  check('엔트리포인트 가드가 있다', /isDirectRun/.test(runner))
}

console.log('\n⑧ 🔴 기존 경로를 건드리지 않았다')
{
  const m = readFileSync('src/lib/original-post-persona-match.ts', 'utf-8')
  // 🔴 **소스 문자열이 아니라 실제 값**을 본다 (2026-09-08).
  //    상수를 `RUNTIME_PROFILE` 에서 파생시키면서 `= 1` 리터럴이 사라졌다.
  //    원래 의도가 "값이 그대로인가" 였으므로 값으로 묻는 편이 더 강하다.
  check('POST_CAP_PER_WEEK = 1 그대로', POST_CAP_PER_WEEK === 1)
  check('MIN_DAYS_BETWEEN_POSTS = 5 그대로', MIN_DAYS_BETWEEN_POSTS === 5)
  check('DAILY_PUBLISH_CAP = 1 그대로', DAILY_PUBLISH_CAP === 1)
  const auto = readFileSync('src/lib/original-post-auto-publish.ts', 'utf-8')
  check('🔴 자동 발행은 여전히 human-curated 만 먹는다',
    /export const AUTO_MODEL = 'human-curated'/.test(auto))
  check('🔴 machine-shadow 는 발행 경로에 없다', !/machine-shadow/.test(auto))
  check('🔴 supply-autofill 도 그대로',
    /AUTOFILL_MODEL = 'human-curated'/.test(readFileSync('src/lib/micro-seed-supply-autofill.ts', 'utf-8')))
}

// ── exact input — 🔴 Autopilot 이 끊긴 회차를 이을 때 그 판을 판정해야 한다 (§4-AU) ──
{
  const r = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf-8')
  check('🔴 --input 으로 판정할 파일을 지정할 수 있다', /--input=/.test(r) && /inputOverride/.test(r))
  check('🔴 지정이 없으면 종전대로 디렉터리 전체를 읽는다 — 기존 동작이 바뀌지 않는다',
    /only === null[\s\S]{0,80}filesEnding\(suffix\)/.test(r))
  check('🔴 지정한 파일만 판정한다 — 최신 파일에 맡기지 않는다',
    /only\.filter\(\(f\) => f\.endsWith\(suffix\)\)/.test(r))
  check('🔴 detail 과 raw-detail 둘 다 지정 목록에서 고른다',
    /pick\('\.detail\.jsonl'\)/.test(r) && /pick\('\.raw-detail\.jsonl'\)/.test(r))
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${fail === 0 ? '✅' : '❌'} ${pass} pass · ${fail} fail\n`)
if (fail > 0) process.exit(1)
