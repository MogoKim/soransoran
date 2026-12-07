/**
 * 🔴 **fixture 전용 가짜 provider** — `NODE_OPTIONS=--import` 로만 들어간다.
 *
 * 🔴 **왜 필요한가** (2026-09-17).
 *    앞선 판의 fixture 는 API 키를 지우고 *"키 오류가 났는가"* 로 유료 경로 도달을 쟀다.
 *    그것은 **도달하지 않았다**는 것만 증명하고, **정상 생성 경로가 제대로 도는지**는
 *    증명하지 못한다. 그래서 `fetch` 를 가로채 **호출 수를 정확히 센다.**
 *
 * 🔴 **네트워크에 나가지 않는다.** 운영 코드는 한 줄도 바뀌지 않는다 —
 *    이 파일은 운영 경로에서 import 되지 않고, 테스트가 `--import` 로만 끼운다.
 *
 * 🔴 **한 응답이 Content Core v2 세 파서를 모두 만족한다** (2026-09-20).
 *    `parseSpeakerPlan` 은 `decision`·`stance`·`selfBasis` (Persona 는 코드가 정한다 — 2026-10-12),
 *    `parseDraft` 는 `title`·`body`,
 *    `parseSemanticReview` 는 `confidence`·`issues` 를 본다 — 키가 겹치지 않아 한 객체다.
 *
 * 🔴 **제공사가 둘이다.** Anthropic(`/messages`)과 Google(`:generateContent`)은
 *    응답 모양도 usage 칸 이름도 다르다. 같은 내용을 **각 제공사 모양으로** 돌려준다.
 *
 * 🔴 Anthropic 은 assistant prefill `{` 를 쓰므로 **여는 중괄호 없이** 이어 쓴 모양을 돌려준다.
 *
 * 🔴 **사전 계산(`/count_tokens`)과 유료 생성(`/messages`)을 갈라 기록한다** (2026-09-17).
 *    둘을 한 줄로 세면 "무료 호출이 늘었나 유료 호출이 늘었나" 를 구분할 수 없다.
 *    로그 한 줄은 `count<TAB>url` 또는 `paid<TAB>url` 이다.
 */
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const LOG = process.env.FAKE_PROVIDER_LOG ?? ''

/**
 * 🔴 **공급 장부 시험 격리 표식** (2026-09-30) — `supply-llm-call.SUPPLY_LEDGER_ISOLATION_MARK` 와 같은 이름.
 *    공급 세션은 장부 자리가 정본(계정 홈)이 아니면 `LEDGER_ERROR` 로 막는다(`$HOME` 바꾸기 우회 차단).
 *    이 훅이 걸린 프로세스는 아래에서 `fetch` 를 가짜로 바꾸므로 실제 유료 요청을 보낼 수 없다 —
 *    그래서 임시 HOME 장부를 써도 된다는 표식을 **여기서만** 건다. 로더보다 먼저 돌아 모듈을 import 하지 않고
 *    `Symbol.for` 이름으로 건다(복사한 작업 디렉터리의 모듈 사본에도 같은 표식이 보인다).
 */
globalThis[Symbol.for('soransoran.test.fake-provider-ledger-isolation')] = true

/**
 * 🔴 **공급 커널 lease 의 lockf 대역** (2026-10-12 Batch C1) — `FAKE_RUNNER_LOCKF` 가 있을 때만 전역 표식에 그 경로를 건다.
 *    Linux CI 에는 `/usr/bin/lockf` 가 없어 격리 DB e2e 의 `supply-process --live` 가 fail-closed 로 끝난다.
 *    운영 코드(`supply-lease.supplyLockfPath`)는 env 가 아니라 이 표식만 본다 — 이 훅 밖에서는 걸리지 않는다.
 */
if ((process.env.FAKE_RUNNER_LOCKF ?? '') !== '') globalThis[Symbol.for('soransoran.test.fake-runner-lockf')] = process.env.FAKE_RUNNER_LOCKF

/**
 * 🔴 **사건 깨움의 launchctl 대역** (2026-10-12 Batch C2) — `FAKE_LAUNCHCTL` 이 있을 때만 전역 표식에 그 경로를 건다.
 *    시험이 발행 러너를 실제로 돌려도 운영 launchd job 을 깨우지 않게 한다. 운영 코드(`runner-wake.launchctlPath`)는 이 표식만 본다.
 */
if ((process.env.FAKE_LAUNCHCTL ?? '') !== '') globalThis[Symbol.for('soransoran.test.fake-launchctl')] = process.env.FAKE_LAUNCHCTL

/**
 * 🔴 시험 모드 — **가짜 provider 안에서만 뜻이 있다.** 운영 env 가 아니다.
 *
 *    ok            정상 — 사용량을 준다
 *    no-usage      🔴 응답은 오는데 `usage` 가 없다 (정산 불가 경로)
 *    timeout       🔴 응답이 오지 않는다
 *    count-fail    🔴 사전 계산만 실패한다 (계산 없이 유료 요청이 나가는지 본다)
 *    over-reserve  🔴 실제 사용량이 예약액을 크게 넘는다 (불일치 뒤 보류를 본다)
 */

/**
 * 🔴 **정산 줄 기록 실패를 심는다** (2026-09-20). `FAKE_LEDGER_SETTLE_FAIL` 에
 *    단계 이름(`draftQuality` 등)을 주면 그 단계의 **정산 줄만** 못 적게 한다.
 *    예약 줄은 정상으로 적힌다 — 그래야 "요청은 나갔는데 정산이 안 적힌" 상태가 된다.
 *
 * 🔴 **시험 전용 이음매다.** 운영 경로는 이 파일을 import 하지 않고,
 *    `REAL_LEDGER_IO.append` 를 여기서만 감싼다. 운영 코드는 한 줄도 바뀌지 않는다.
 */
const SETTLE_FAIL_STAGE = process.env.FAKE_LEDGER_SETTLE_FAIL ?? ''
let settleFailArmed = false
/**
 * 🔴 **첫 요청 때 건다.** 이 훅은 `--import` 로 tsx 로더보다 **먼저** 돌아서
 *    그 시점에는 `.mts` 를 아직 해결하지 못한다. 첫 provider 요청이 나갈 무렵이면
 *    러너가 이미 그 모듈을 읽었고 로더도 서 있다 — 3번째 단계의 정산보다 충분히 앞이다.
 */
async function armSettleFail() {
  if (SETTLE_FAIL_STAGE === '' || settleFailArmed) return
  settleFailArmed = true
  const mod = await import('./supply-llm-call.mjs')
  const real = mod.REAL_LEDGER_IO.append
  mod.REAL_LEDGER_IO.append = (path, entry) => {
    // 🔴 정산 줄만 막는다 — 예약 줄(`reserved`)은 그대로 적힌다
    if (entry.stage === SETTLE_FAIL_STAGE && entry.status !== 'reserved' && entry.endedAt !== null) {
      throw new Error('fixture: 정산 줄을 적지 못했다')
    }
    real(path, entry)
  }
}
/**
 * 🔴 **정기 회차 몫 보호의 벽시계를 고정한다** (2026-09-29). `FAKE_SUPPLY_PROTECT_NOW` 에 ISO 시각을 준다.
 *    슬롯 창 판정이 시험을 돌린 시각에 따라 달라지지 않게 하려는 것이다. 라벨(`XPC_SERVICE_NAME`)은
 *    건드리지 않는다 — 시험이 env 로 직접 준다. 🔴 이 훅이 걸린 프로세스는 provider 가 가짜다.
 */
const PROTECT_NOW = process.env.FAKE_SUPPLY_PROTECT_NOW ?? ''
let protectArmed = false
async function armProtectClock() {
  if (PROTECT_NOW === '' || protectArmed) return
  protectArmed = true
  const at = new Date(PROTECT_NOW)
  if (!Number.isFinite(at.getTime())) throw new Error(`FAKE_SUPPLY_PROTECT_NOW 를 읽지 못했다 — ${PROTECT_NOW}`)
  const mod = await import('./supply-llm-call.mjs')
  mod.SUPPLY_PROTECT_TEST_SEAM.clock = () => at
  /**
   * 🔴 러너를 **복사한 작업 디렉터리**(cwd 에 `scripts/` 사본)에서 띄우는 fixture 가 있다
   *    (`supply:draft-deferral-e2e-db-check`). 그 러너는 사본의 모듈을 쓰므로, 이 훅 옆 모듈에만 걸면
   *    시각이 안 걸린다(2026-09-29 CI 실측 — 정기 회차가 창 밖 손 실행으로 판정돼 유료 0건). 사본에도 건다.
   */
  const copy = join(process.cwd(), 'scripts', 'lib', 'supply-llm-call.mts')
  if (existsSync(copy)) {
    const cmod = await import(pathToFileURL(copy).href)
    cmod.SUPPLY_PROTECT_TEST_SEAM.clock = () => at
  }
}
const MODE = process.env.FAKE_PROVIDER_MODE ?? 'ok'
/** 🔴 사전 계산이 돌려줄 입력 토큰 수 — 예약액을 시험에서 조절하는 손잡이 */
const COUNT_TOKENS = Number(process.env.FAKE_PROVIDER_COUNT_TOKENS ?? '100')
/** 🔴 응답이 신고할 출력 토큰 수 */
const OUT_TOKENS = Number(process.env.FAKE_PROVIDER_OUTPUT_TOKENS ?? '22')

/**
 * 🔴 **원문에 있는 화자 자신의 나이** — 주면 계획이 그것을 `loadBearing` 으로 적어 낸다.
 *    그러면 어떤 Persona 로도 숫자만 바꿀 수 없어 **재계획**이 일어난다.
 */
const SELF_AGE = process.env.FAKE_PROVIDER_SELF_AGE ?? ''
/**
 * 🔴 **원문 화자 나이의 materiality** — 기본은 `incidental`(바꿔도 뜻이 같다).
 *    `loadBearing` 을 주면 "숫자가 결론을 바꾼다" 는 계획이 되어 재계획 경로로 간다.
 */
const SELF_AGE_ROLE = process.env.FAKE_PROVIDER_SELF_AGE_ROLE ?? 'incidental'
/**
 * 🔴 **금지 지시를 따르는 모델인가.** 실제 모델은 요청의 `금지` 칸을 읽고 1인칭을 버린다.
 *    끄면 "지시를 무시하는 모델" 이 되어 **결론 경로**가 실제로 관측된다.
 */
const OBEY_FORBID = process.env.FAKE_PROVIDER_OBEY_FORBID === '1'
/** 🔴 초안이 나이 문장을 통째로 빼 버린다 — 이행 후조건이 잡아야 한다 */
const DROP_AGE = process.env.FAKE_PROVIDER_DROP_AGE === '1'

const PAYLOAD = {
  // ── speakerPlan ──
  decision: 'ok',
  /**
   * 🔴 **personaCode 를 내지 않는다** (2026-10-12 Batch B · canon §4.1). 판독은 Persona 중립이고 초안 계약은
   *    `title`·`body` 다 — 실제 모델이 내지 않는 칸을 가짜가 내면, 코드가 정한 사람과 어긋나 초안이 실패한다.
   */
  stance: 'SELF_EXPERIENCE',
  // 🔴 자격 근거가 필요 없는 보편 글로 선언한다 — 합성 원문에 생활사 요구가 없다
  selfBasis: 'noLifeFactNeeded',
  universalReason: 'fixture 합성 원문 — 특정 생활사 자격이 필요 없다',
  speakerWarrants: [],
  /**
   * 🔴 **화자 자신의 나이를 담은 원문을 흉내 낸다** (2026-09-23).
   *    이 값이 있어야 "이 Persona 로는 못 바꾼다 → 다른 Persona 로 다시 계획한다" 는
   *    경로가 **실제 러너에서** 일어난다. 없으면 그 경로를 한 번도 지나지 않는다.
   */
  ...(SELF_AGE === ''
    ? { protectedFacts: [] }
    : {
      protectedFacts: [{ kind: 'number', text: SELF_AGE, evidenceRef: 'head' }],
      speakerRelative: [{
        axis: 'age', sourceText: SELF_AGE, evidenceRef: 'head', materiality: SELF_AGE_ROLE,
      }],
    }),
  closingIntent: 'share',
  contentRoles: ['conversationSpark'],
  // ── draftGen ──
  /**
   * 🔴 **합성 원문과 겹치지 않는 낱말로만 채운다.** 짧은 초안은 조금만 겹쳐도
   *    덮인 비율이 올라가 `copiedFromSource` 로 막힌다 — 그러면 fixture 가
   *    배선이 아니라 제 문장을 시험하게 된다.
   */
  title: '오늘 있었던 작은 일',
  body: '아침에 창문을 열어 두었더니 바람이 제법 선선하더라고요.\n'
    + '다들 어떻게 지내시는지 궁금해서 한 줄 남겨 봅니다.',
  // ── semanticReview ──
  confidence: 0.9,
  issues: [],
  droppedFromSource: [],
  unsupportedAdditions: [],
  lifeContradictions: [],
  note: '',
}

/**
 * 🔴 **판정 요청은 응답 모양이 다르다** (2026-09-20).
 *
 *    의미 판정기는 `decision`(AUTO_*) 과 `confidence` 를 기다린다. 위 payload 의
 *    `decision: 'ok'` 는 화자 계획의 값이라 판정기가 읽으면 `parseError` 가 된다 —
 *    그러면 어떤 검사도 **판정이 끝난 상태**를 만들어 보지 못한다.
 *
 * 🔴 **보낸 프롬프트로 가른다.** 판정 지시문에만 들어 있는 선택지 열거를 본다 —
 *    검사가 지어낸 표시가 아니라 실제로 나간 요청의 내용이다.
 */
const JUDGE_MARK = 'AUTO_SEED|AUTO_HOLD|AUTO_DROP'
const JUDGE_PAYLOAD = {
  decision: process.env.FAKE_PROVIDER_JUDGE_DECISION ?? 'AUTO_HOLD',
  confidence: 0.8,
  risks: [],
  communityAngle: '우리 또래가 겪는 이야기',
  // 진열 정보(auto-judge-v5) — 기본 fixture 는 일반 생활 글이다
  topic: 'LIFE',
  tags: [],
  // 사진 물음(auto-judge-v6) — 실제 모델도 이 칸을 참거짓으로 답한다. 기본 fixture 는 글만으로 읽히는 글이다
  readsWithoutPhoto: process.env.FAKE_PROVIDER_JUDGE_READS_WITHOUT_PHOTO !== '0',
}

// 🔴 prefill 뒤를 이어 쓰는 모양 — 여는 `{` 를 뺀다 (Anthropic 전용)
/**
 * 🔴 **제안받은 후보 중에서 고른다** (2026-09-22).
 *
 *    앞판은 언제나 `P01` 을 돌려줬다. 그런데 생성 계획은 원천마다
 *    **서로 다른 후보 묶음**을 제안한다(화자 여력 계획) — 제안에 없는 이름을
 *    돌려주는 provider 는 현실에 없고, 그런 가짜는 **실제보다 강하다.**
 *    요청 본문의 `후보` 목록을 읽어 그 안에서 고른다. 못 읽으면 기본값이다.
 */
/** 🔴 요청에 1인칭 금지가 실렸는가 — 실제 모델이 읽는 그 칸을 본다 */
const selfForbiddenIn = (body) => {
  try {
    const req = JSON.parse(String(body ?? '{}'))
    const text = String(req?.contents?.[0]?.parts?.[0]?.text ?? req?.messages?.[0]?.content ?? '')
    return text.includes('SELF_EXPERIENCE 로 쓰지 마십시오')
  } catch { return false }
}
/**
 * 🔴 **제목을 요청마다 다르게** (2026-09-30 Lane B · `FAKE_PROVIDER_VARY_TITLE=1` 일 때만 · 기본은 앞판 그대로).
 *    실제 모델은 원천마다 다른 제목을 낸다 — 한 회차에 여러 원천을 생성하는 E2E 에서 모든 초안이 같은 제목이면
 *    초안 게이트가 "같은 제목이 이미 있다" 로 하나만 남긴다(가짜가 실제보다 약해 시험이 한 줄로 줄었다).
 *    합성 원문과 겹치지 않는 낱말만 쓴다 — 요청 순서대로 고른다(결정론적).
 */
const VARY_TITLE = process.env.FAKE_PROVIDER_VARY_TITLE === '1'
const VARIED_TITLES = [
  '오늘 있었던 작은 일', '창문 너머 풍경 이야기', '주말 장보기 다녀왔어요', '새로 산 화분 자랑', '요즘 듣는 노래 한 곡',
  '옛날 사진을 꺼내 봤어요', '뜨개질 다시 시작했어요', '버스에서 본 풍경', '손주 편지를 받았어요', '동네 빵집이 새로 생겼어요',
  '서랍 정리를 했어요', '국수 한 그릇 이야기', '달력 넘기다 든 생각', '우편함에 온 엽서', '새 운동화를 샀어요',
  '라디오 사연 이야기', '화분에 꽃이 폈어요', '오래된 친구 전화', '시장 구경 다녀왔어요', '빨래 개다 든 생각',
]
/** 🔴 본문도 가운데 한 문장만 다르게 — "같은 본문이 이미 있다" 로 줄지 않게(같은 knob) */
const VARIED_LINES = [
  '어제는 오랜만에 이불 빨래를 했어요.', '냉장고 정리를 하다 보니 반찬이 많더라고요.', '베란다 화분에 물을 듬뿍 줬어요.',
  '옷장 속 겨울옷을 꺼내 볼까 해요.', '오랜만에 편지지를 사 왔어요.', '부엌 창틀을 닦고 나니 개운하네요.',
  '작은 달력을 하나 새로 걸었어요.', '뜨개 바구니를 정리해 두었어요.', '현관 신발장을 비웠어요.', '차 한 잔 우려 놓고 앉았어요.',
  '책장 먼지를 털어 냈어요.', '묵은 사진첩을 넘겨 봤어요.', '새 행주를 몇 장 샀어요.', '이웃이 호박을 나눠 줬어요.',
  '라디오를 켜 두고 다림질을 했어요.', '손톱을 단정히 다듬었어요.', '안 쓰는 그릇을 정리했어요.', '오랜만에 머리를 짧게 잘랐어요.',
  '국화 화분을 하나 들였어요.', '베개 커버를 새로 바꿨어요.', '장바구니를 새로 하나 장만했어요.', '창가에 앉아 뜨개질을 했어요.',
  '벽시계 건전지를 갈았어요.', '손수건을 곱게 다려 두었어요.',
]
let varyIdx = 0
const payloadFor = (body) => {
  const base = { ...PAYLOAD }
  if (VARY_TITLE) {
    base.title = VARIED_TITLES[varyIdx % VARIED_TITLES.length]
    base.body = `아침에 창문을 열어 두었더니 바람이 제법 선선하더라고요.\n${VARIED_LINES[varyIdx % VARIED_LINES.length]}\n`
      + '다들 어떻게 지내시는지 궁금해서 한 줄 남겨 봅니다.'
    varyIdx += 1
  }
  /**
   * 🔴 **초안이 나이를 통째로 빼는 반례** — 원문에 나이가 있어도 쓰지 않는다.
   *    그러면 이행 후조건이 `PERSONA_AGE_ABSENT` 로 잡고 `personaTransformFailed` 가 된다.
   */
  if (DROP_AGE) {
    base.body = '아침에 창문을 열어 두었더니 바람이 제법 선선하더라고요.\n'
      + '다들 어떻게 지내시는지 궁금해서 한 줄 남겨 봅니다.'
  }
  // 🔴 금지를 따르는 모델이면 1인칭을 버린다 — 실제 모델이 하는 일이다
  if (OBEY_FORBID && selfForbiddenIn(body)) {
    return { ...base, stance: 'QUESTION', selfBasis: null, universalReason: '' }
  }
  return base
}

const TEXT = JSON.stringify(PAYLOAD).slice(1)
/** 🔴 Gemini 는 prefill 이 없다 — 완전한 JSON 을 돌려준다 */
const GEMINI_TEXT = JSON.stringify(PAYLOAD)
const JUDGE_TEXT = JSON.stringify(JUDGE_PAYLOAD).slice(1)
const JUDGE_GEMINI_TEXT = JSON.stringify(JUDGE_PAYLOAD)

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
})

/**
 * 🔴 **보낸 요청 본문을 따로 남긴다** (2026-09-17 추가).
 *    "무엇이 실려 나갔는가" 를 검사가 값으로 볼 수 있어야 한다 —
 *    프롬프트·payload 배선은 주석이나 정규식이 아니라 **나간 요청**이 증거다.
 *    🔴 시험 전용이다. 운영 경로는 이 파일을 import 하지 않는다.
 */
const BODY_LOG = process.env.FAKE_PROVIDER_BODY_LOG ?? ''

/**
 * 🔴 **자동 READY 사후 의미 감사 요청** (2026-09-27). 지시문의 표식(`SORAN_AUTO_READY_SEMANTIC_AUDIT`)으로 가른다 —
 *    검사가 지어낸 표시가 아니라 실제로 나간 요청의 내용이다.
 *
 * 🔴 **가짜 모델은 실제 모델보다 강하지 않다** — 요청 본문에 **실제로 실린 것만** 보고 판정한다.
 *    · 생활사 모순 — 게시글에 `남편` 이 있는데 요청의 `글쓴이카드.maritalStatus` 가 기혼·별거가 아니다
 *      (카드가 요청에 안 실리면 모순을 볼 수 없다 — 실제 모델도 그렇다)
 *    · 근거 없는 사실 — 게시글의 금액(`N억` · `N만 원`)이 요청의 `원문근거` 에 없다
 *      (원문 근거가 요청에 안 실리면 게시글의 금액을 원문과 대조할 수 없어 전부 근거 없음이 된다)
 *
 *    FAKE_SEMANTIC_MODE — judge(기본) · garbage(JSON 아님) · contradict(발견이 있는데 defect=no) · http-500
 *    FAKE_SEMANTIC_FAIL_MARK — 게시글에 이 문자열이 실린 요청만 HTTP 500
 */
const SEMANTIC_MARK = 'SORAN_AUTO_READY_SEMANTIC_AUDIT'
const SEMANTIC_MODE = process.env.FAKE_SEMANTIC_MODE ?? 'judge'
const semanticVerdictOf = (body) => {
  let payload = {}
  try {
    const req = JSON.parse(String(body ?? '{}'))
    payload = JSON.parse(String(req?.messages?.[0]?.content ?? req?.contents?.[0]?.parts?.[0]?.text ?? '{}'))
  } catch { payload = {} }
  const post = `${payload?.게시글?.제목 ?? ''}\n${payload?.게시글?.본문 ?? ''}`
  const source = `${payload?.원문근거?.제목 ?? ''}\n${payload?.원문근거?.본문 ?? ''}`
  const card = payload?.글쓴이카드 ?? null
  const lifeContradictions = []
  if (post.includes('남편') && card !== null && typeof card.maritalStatus === 'string'
    && !['기혼', '별거'].includes(card.maritalStatus)) {
    lifeContradictions.push({ claim: '남편 이야기', card: `혼인 ${card.maritalStatus}` })
  }
  const unsupportedFacts = []
  for (const m of post.matchAll(/\d+\s*(억|만\s*원)/g)) {
    if (!source.replace(/\s/g, '').includes(m[0].replace(/\s/g, ''))) unsupportedFacts.push({ claim: m[0], why: '원문근거에 없는 금액' })
  }
  const any = lifeContradictions.length > 0 || unsupportedFacts.length > 0
  const out = { unsupportedFacts, lifeContradictions, sourceDistortions: [], defect: any ? 'yes' : 'no' }
  if (SEMANTIC_MODE === 'contradict') out.defect = 'no'
  return out
}

/**
 * 🔴 **Persona creative 생성 응답** (2026-10-06 · `persona-creative`). `FAKE_PROVIDER_CREATIVE_FILE` 에
 *    `{ "<코드>": PersonaCreative }` JSON 파일을 주면, creative 요청(user 턴에 `persona.code` 가 있다)에
 *    **그 코드의 값**을 돌려준다. 파일에 없는 코드면 형식이 깨진 글을 돌려준다(fail-closed 경로).
 *    batch 요청이면 요청된 코드별 객체 하나를 돌려준다(`__raw__` 가 있으면 그 글 그대로).
 *    설정하지 않으면 앞판 응답 그대로다.
 */
const CREATIVE_FILE = process.env.FAKE_PROVIDER_CREATIVE_FILE ?? ''
const creativeTextOf = async (body) => {
  if (CREATIVE_FILE === '') return null
  let payload = null
  try {
    const req = JSON.parse(String(body ?? '{}'))
    payload = JSON.parse(String(req?.messages?.[0]?.content ?? '{}'))
  } catch { payload = null }
  const { readFileSync } = await import('node:fs')
  const map = JSON.parse(readFileSync(CREATIVE_FILE, 'utf-8'))
  // 🔴 batch 요청(`candidates` 배열) — 요청된 코드 중 파일에 있는 것만 담는다(없으면 빠진 코드가 된다).
  //    파일에 `__raw__` 문자열이 있으면 그 글을 그대로 돌려준다(중복 키 · 잘림 반례)
  if (Array.isArray(payload?.candidates)) {
    if (typeof map.__raw__ === 'string') return map.__raw__
    const out = {}
    for (const c of payload.candidates) if (map[c?.code] !== undefined) out[c.code] = map[c.code]
    return JSON.stringify(out)
  }
  const code = payload?.persona?.code ?? null
  if (typeof code !== 'string') return null
  return map[code] === undefined ? '"이건 creative 가 아니다"' : JSON.stringify(map[code])
}

globalThis.fetch = async (url, init) => {
  await armSettleFail()
  await armProtectClock()
  const u = String(url)
  // 🔴 제공사마다 사전 계산 경로 이름이 다르다 — 둘 다 무료다
  const isCount = u.includes('/count_tokens') || u.includes(':countTokens')
  const isGemini = u.includes('generativelanguage.googleapis.com')
  const isJudge = String(init?.body ?? '').includes(JUDGE_MARK)
  const isSemantic = String(init?.body ?? '').includes(SEMANTIC_MARK)
  // 🔴 계획 요청이면 **제안받은 후보 중에서** 고른 응답을 만든다
  const planText = JSON.stringify(payloadFor(init?.body))
  const semanticText = isSemantic
    ? (SEMANTIC_MODE === 'garbage' ? '이건 JSON 이 아니다' : JSON.stringify(semanticVerdictOf(init?.body)))
    : ''
  // 🔴 Anthropic 은 prefill `{` 뒤를 이어 쓴다 — 여는 중괄호를 뺀다(모양이 JSON 이 아니면 그대로)
  const text = isSemantic ? (semanticText.startsWith('{') ? semanticText.slice(1) : semanticText)
    : isJudge ? JUDGE_TEXT : planText.slice(1)
  const geminiText = isSemantic ? semanticText : isJudge ? JUDGE_GEMINI_TEXT : planText
  if (LOG !== '') appendFileSync(LOG, `${isCount ? 'count' : 'paid'}\t${u}\n`)
  if (BODY_LOG !== '' && !isCount) {
    // 🔴 한 줄 JSON 으로 남긴다 — 검사가 줄 단위로 읽는다. url 을 함께 적어
    //    어느 제공사로 갔는지 값으로 확인된다
    appendFileSync(BODY_LOG, `${JSON.stringify({ url: u, body: String(init?.body ?? '{}') })}\n`)
  }

  if (isCount) {
    if (MODE === 'count-fail') return json({ error: 'fixture' }, 500)
    // 🔴 Gemini 는 `totalTokens`, Anthropic 은 `input_tokens`
    return isGemini ? json({ totalTokens: COUNT_TOKENS }) : json({ input_tokens: COUNT_TOKENS })
  }

  if (isSemantic && SEMANTIC_MODE === 'http-500') return json({ error: 'fixture' }, 500)
  // 🔴 한 글만 실패시킨다 — 게시글에 이 표식이 **실제로 실려 나간** 요청만 500 이다(한 행 실패 · 나머지 계속)
  const FAIL_MARK = process.env.FAKE_SEMANTIC_FAIL_MARK ?? ''
  if (isSemantic && FAIL_MARK !== '' && String(init?.body ?? '').includes(FAIL_MARK)) return json({ error: 'fixture' }, 500)
  if (MODE === 'timeout') {
    // 🔴 실제로 기다리지 않는다 — provider 가 abort 를 보는 것과 같은 예외를 던진다
    const e = new Error('fixture timeout')
    e.name = 'AbortError'
    throw e
  }
  if (MODE === 'no-usage') {
    // 🔴 `usage` 자체가 없다. "0 토큰" 이 아니라 **모름**이어야 한다
    return isGemini
      ? json({ candidates: [{ content: { parts: [{ text: geminiText }] }, finishReason: 'STOP' }] })
      : json({ content: [{ text }], stop_reason: 'end_turn' })
  }
  const outTokens = MODE === 'over-reserve' ? OUT_TOKENS * 1000 : OUT_TOKENS
  if (isGemini) {
    /**
     * 🔴 **thinking 토큰을 함께 신고한다.** `no-thoughts` 모드는 그 칸을 뺀다 — total 이 prompt + candidates 와 같으므로
     *    정본(`readGeminiUsage`)은 thinking 0 으로 결정적으로 계산한다(2026-10-09 P0). total 까지 없으면 미상이다.
     */
    const usage = { promptTokenCount: 11, candidatesTokenCount: outTokens, totalTokenCount: 11 + outTokens }
    if (MODE !== 'no-thoughts') usage.thoughtsTokenCount = Number(process.env.FAKE_PROVIDER_THOUGHTS ?? '7')
    return json({
      candidates: [{ content: { parts: [{ text: geminiText }] }, finishReason: 'STOP' }],
      usageMetadata: usage,
    })
  }
  const creativeText = await creativeTextOf(init?.body)
  return json({
    // 🔴 Anthropic prefill `{` 뒤를 이어 쓴 모양 — 여는 중괄호를 뺀다
    content: [{ text: creativeText === null ? text : (creativeText.startsWith('{') ? creativeText.slice(1) : creativeText) }],
    usage: { input_tokens: 11, output_tokens: outTokens },
    stop_reason: 'end_turn',
  })
}
