#!/usr/bin/env tsx
/**
 * 초안 게이트 검사 — 🔴 **운영 기계 초안 4편이 다시는 후보가 되지 않는다** (2026-09-26)
 *
 *   반례(운영 실측) · 대조(운영 실측) · 말바꿈 · carve-out 을 **실제 함수**로 돌린다:
 *     ① 게이트 정본 `judgeDraftGates` — 구조화된 사유 코드
 *     ② 러너 경로 `runContentCore → pickV2` — artifact review 에 사유가 남고, 유료 검수 요청 전에 멈추고,
 *        pick 이 그 이름 그대로 `AUTO_HOLD` 다. 대조군은 `AUTO_ADOPT` 까지 간다
 *     ③ 옛 캐시 artifact(`adopt` 로 저장된 한 장)도 채택 자리에서 막힌다
 *     ④ 말바꿈 — 문자열 하나를 찾는 순진한 규칙이면 놓치는 표현
 *     ⑤ carve-out — 막으면 안 되는 글
 *
 *   🔴 네트워크 0 · provider 0 · DB 0. 가짜 provider 는 운영에서 실제로 돌아온 답(`clean`)을 준다.
 */
import { readFileSync } from 'node:fs'
import { judgeDraftGates, judgeDraftLife, DRAFT_GATE_CODES, DRAFT_GATE_LABEL, type DraftGateCode }
  from '../src/lib/content-core/draft-life-gates'
import { readMediaDependency, buildEvidencePacket } from '../src/lib/content-core/evidence'
import { DETERMINISTIC_CODES, DETERMINISTIC_LABEL } from '../src/lib/content-core/review'
import { DRAFT_REASON_LABEL } from '../src/lib/micro-seed-auto-draft'
import { readPostRequirements, readSelfClaims } from '../src/lib/original-post-persona-match'
import type { PoolCard } from '../src/lib/persona-pool-card'
import {
  FIXTURES as OPS_FIXTURES, REVIEW_FIXTURES, P01, P02, P12, P13, P14, P19, runFixturePath, FIXTURE_NOW, type GateFixture,
  gateContextOf,
} from './lib/draft-gate-fixtures.mjs'
import type { DraftGateContext } from '../src/lib/content-core/draft-life-gates'

/**
 * 🔴 **원천이 문장 판정에 끼지 않는 자리** (quality-v3) — 문장 대조표는 초안 모양만 본다.
 *    회차와 같은 날 올라온 커뮤니티 글 · 본문 비움(잘림 판정 0) · 사진 수 미상.
 *    원천·시각을 보는 축은 ⑩ 에서 원천을 바꿔 가며 따로 본다.
 */
const NEUTRAL: DraftGateContext = {
  at: FIXTURE_NOW,
  source: { title: '', body: '', bodyLength: null, site: 'navercafe:fixture', postedAt: FIXTURE_NOW, capturedAt: FIXTURE_NOW, imageCount: null },
}

/** 🔴 운영 실측 6 + 마스터 재검토 반례 6 — 셋 다(게이트 · 러너 경로 · 캐시) 같은 목록을 돈다 */
const FIXTURES: readonly GateFixture[] = [...OPS_FIXTURES, ...REVIEW_FIXTURES]

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${label}`) } else {
    fail += 1; console.log(`  🔴 FAIL ${label}${detail === '' ? '' : ` — ${detail}`}`)
  }
}
/** 🔴 값으로 견준다 — 두 모듈 인스턴스가 생겨도(Node 20 · tsx) 같은 답이어야 한다 */
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  [...new Set(a)].sort().join('|') === [...new Set(b)].sort().join('|')

type PlanLike = { selfBasis: string | null; warrants: { fact: string }[] }
const planLike = (fx: GateFixture): PlanLike => ({
  selfBasis: (fx.plan.selfBasis as string | null) ?? null,
  warrants: ((fx.plan.speakerWarrants as { fact: string }[] | undefined) ?? []).map((w) => ({ fact: w.fact })),
})
const QUESTION: PlanLike = { selfBasis: null, warrants: [] }
const SELF: PlanLike = { selfBasis: 'lifeFacts', warrants: [{ fact: 'spouse' }] }
const codes = (title: string, body: string, plan: PlanLike | null, card: PoolCard | null): DraftGateCode[] =>
  judgeDraftGates({ title, body, plan, card, context: NEUTRAL }).map((g) => g.code)

console.log('\n══ 초안 게이트 (자료 의존 · 1인칭 허가 · 지금 삶과 시제) — 🔴 provider 0 · DB 0 ══\n')

console.log('① 운영 반례 4 · 대조 2 + 재검토 반례 6 — 게이트 정본')
for (const fx of FIXTURES) {
  const got = judgeDraftGates({
    title: fx.draft.title, body: fx.draft.body, plan: planLike(fx), card: fx.card, context: gateContextOf(fx),
  }).map((g) => g.code)
  if (fx.expect.length === 0) {
    check(`🟢 ${fx.label} — 통과`, got.length === 0, got.join(','))
  } else {
    check(`🔴 🔴 **${fx.label} — ${fx.expect.join('·')} 로 막힌다**`,
      fx.expect.every((c) => got.includes(c)) && got[0] === fx.expect[0], got.join(','))
  }
}

console.log('\n② 러너 경로 — runContentCore → pickV2 (artifact review 기록 · 유료 검수 전 멈춤 · AUTO_HOLD)')
for (const fx of FIXTURES) {
  const r = await runFixturePath(fx)
  const det = r.art.review.deterministic.failures.map((f) => f.code as string)
  const askedReview = r.asks.some((a) => a.stage === 'semanticReview')
  if (fx.expect.length === 0) {
    check(`🟢 ${fx.label} — adopt → AUTO_ADOPT (의미 검수까지 간다)`,
      r.art.review.machineOutcome === 'adopt' && r.pick?.decision === 'AUTO_ADOPT' && askedReview,
      `${r.art.review.machineOutcome} · ${r.pick?.decision} · ${r.pick?.reason} · ${r.art.review.machineReason}`)
    continue
  }
  check(`🔴 🔴 **${fx.label} — artifact review 에 구조화 사유가 남는다**`,
    fx.expect.every((c) => det.includes(c)) && r.art.review.machineOutcome === 'hold'
    && r.art.review.semanticCompletion.cause === 'deterministicFailed',
    `${det.join(',')} · ${r.art.review.machineOutcome}`)
  check(`🔴 ${fx.label} — 사유 라벨이 machineReason 에 적힌다`,
    fx.expect.every((c) => r.art.review.machineReason.includes(DRAFT_GATE_LABEL[c])), r.art.review.machineReason)
  check(`🔴 ${fx.label} — 유료 의미 검수를 부르지 않는다 (요청 ${r.asks.length}회)`,
    !askedReview && r.asks.length === 2, r.asks.map((a) => a.stage).join(','))
  check(`🔴 🔴 **${fx.label} — pick 이 AUTO_HOLD · 사유 ${fx.expect[0]}**`,
    r.pick?.decision === 'AUTO_HOLD' && r.pick.reason === fx.expect[0]
    && fx.expect.every((c) => r.pick!.rejected.some((x) => x.reason === c)),
    `${r.pick?.decision} · ${r.pick?.reason} · ${JSON.stringify(r.pick?.rejected)}`)
}

console.log('\n③ 옛 캐시 artifact — `adopt` 로 저장된 한 장도 채택 자리에서 막힌다')
for (const fx of FIXTURES) {
  const r = await runFixturePath(fx, { cachedAdopt: true })
  if (fx.expect.length === 0) {
    check(`🟢 ${fx.label} — 캐시 adopt → AUTO_ADOPT`, r.pick?.decision === 'AUTO_ADOPT', `${r.pick?.reason}`)
  } else {
    check(`🔴 🔴 **${fx.label} — 캐시 adopt 여도 AUTO_HOLD · ${fx.expect[0]}**`,
      r.pick?.decision === 'AUTO_HOLD' && r.pick.reason === fx.expect[0], `${r.pick?.decision} · ${r.pick?.reason}`)
  }
}

console.log('\n④ A 자료 의존 — 말바꿈은 막고 carve-out 은 통과')
{
  const blocked: [string, string][] = [
    // 🔴 순진한 `올려봐요 + 이런 스타일` 문자열 규칙이면 놓치는 말바꿈이다
    ['옛날에 했던 파마 모습 한번 올려 봅니다', '요런 머리 소화 가능하신 분 계세요?'],
    ['작년 여름 원피스예요', '사진 첨부합니다. 이 옷 나이에 안 맞나요?'],
    ['염색했어요', '이 색깔 어떤지 보여드릴게요. 괜찮은가요?'],
    ['김장 사진이에요', '사진 보시고 간이 맞는지 알려 주세요'],
  ]
  for (const [t, b] of blocked) {
    check(`🔴 "${t} / ${b}" — mediaDependentDraft`,
      codes(t, b, SELF, P12).includes('mediaDependentDraft'), JSON.stringify(readMediaDependency(`${t}\n${b}`)))
  }
  const passed: [string, string][] = [
    // 🔴 원천 쪽 carve-out 그대로 — 올리는 동작이 없으면 완결된 글이다
    ['이 사진 정리하다 울었어요', '엄마 젊을 때 사진이 나왔는데 한참을 봤네요'],
    ['그 사진만 보면 엄마 생각이 나요', '다들 그런 물건 하나씩 있으시죠?'],
    // 🔴 올리는 것이 글이다
    ['궁금해서 글 올려봐요', '이런 경우 다들 어떻게 하세요?'],
    // 🔴 올리는 동작은 있는데 눈으로 봐야 할 지시어가 없다
    ['생각나서 올려봐요', '이런 일 겪어보신 분 계세요?'],
    // 🔴 `딸아이 머리` 의 `이` 는 지시어가 아니다 · `저 머리` 의 `저` 는 글쓴이다
    ['딸아이 머리 묶어 주다가', '저 머리 자를까 고민 올려요'],
    ['파마를 한번 해 봤는데', '제 눈엔 촌스럽고 남편은 귀엽다네요. 이런 스타일 어떠세요?'],
  ]
  for (const [t, b] of passed) {
    check(`🟢 "${t} / ${b}" — 통과`, !codes(t, b, SELF, P12).includes('mediaDependentDraft'),
      JSON.stringify(readMediaDependency(`${t}\n${b}`)))
  }
  // 🔴 원천 쪽 판정은 그대로다 — 초안 규칙을 넣으면서 원천 carve-out 을 바꾸지 않았다
  const src = buildEvidencePacket({ sourceArticleId: 's', title: '이 사진 정리하다 울었어요', maskedBody: '엄마 사진이 나왔어요' })
  check('🟢 원천 판정 — "이 사진 정리하다 울었어요" 는 여전히 sufficient', src.contextSufficiency === 'sufficient')
  const srcAsk = buildEvidencePacket({ sourceArticleId: 's', title: '어떤가요', maskedBody: '사진 보시고 골라 주세요' })
  check('🔴 원천 판정 — "사진 보시고 골라 주세요" 는 여전히 needsImage', srcAsk.insufficientReasons.includes('needsImage'))
}

console.log('\n⑤ B 1인칭 허가 없는 생활사 — selfBasis=null 에서만')
{
  const blocked: [string, string][] = [
    ['부모님 이사 고민', '저희 부모님은 올해 은퇴하셨어요. 집을 줄이실지 고민이세요.'],
    ['시댁 명절', '시어머니께서 올해는 오지 말라고 하시네요.'],
    ['남편 이야기', '남편이 요즘 퇴근이 늦어요.'],
    ['아이 이야기', '애들이 방학이라 집이 시끄러워요.'],
    ['노후', '제 연금으로는 부족할 것 같아요.'],
  ]
  for (const [t, b] of blocked) {
    const g = codes(t, b, QUESTION, P13)
    check(`🔴 QUESTION · "${b.slice(0, 22)}…" — unwarrantedSelfClaim`, g.includes('unwarrantedSelfClaim'),
      `${g.join(',')} · ${JSON.stringify(readSelfClaims(t, b))}`)
  }
  check('🟢 (v12) 일반 직장 공감은 하드 차단·검토 없이 통과', (() => {
    const r = judgeDraftLife({ title: '직장 공감', body: '제 직장에서도 비슷한 일이 있었어요.', plan: QUESTION, card: P13, context: NEUTRAL })
    return !r.failures.some((x) => x.code === 'unwarrantedSelfClaim')
      && !r.reviews.some((x) => x.code === 'unwarrantedSelfClaim')
  })())
  // 🔴 같은 글도 1인칭 허가가 있으면 B 는 막지 않는다 (카드 모순은 C 가 본다)
  // 🔴 재검토 — 남의 집안이 `-고` 로 이어져도 B 는 그 사람 아이를 글쓴이 자녀로 세지 않는다
  check('🟢 QUESTION · "친구 남편이 육아휴직 쓰고 애들이랑 놀아줘요" — B 통과',
    !codes('육아휴직', '친구 남편이 육아휴직 쓰고 애들이랑 놀아줘요.', QUESTION, P13).includes('unwarrantedSelfClaim'),
    JSON.stringify(readSelfClaims('육아휴직', '친구 남편이 육아휴직 쓰고 애들이랑 놀아줘요.')))
  check('🔴 QUESTION · 맨 "남편이 육아휴직 쓰고 애들이랑 놀아줘요" — B 는 여전히 막는다',
    codes('육아휴직', '남편이 육아휴직 쓰고 애들이랑 놀아줘요.', QUESTION, P13).includes('unwarrantedSelfClaim'))
  check('🟢 같은 "남편이 요즘 퇴근이 늦어요" 도 lifeFacts 허가면 B 통과',
    !codes('남편 이야기', '남편이 요즘 퇴근이 늦어요.', SELF, P13).includes('unwarrantedSelfClaim'))
  const passed: [string, string, string][] = [
    // 🔴 운영 P07 — 일반론이다 (넓은 매칭 판정이면 막혔다)
    ['아들 낳았다고 하면 안쓰럽게 보는 시선들이요',
      '어디서 글을 읽다 보니까 아들 낳았다고 하면 은근히 안쓰럽게 보는 시선이 있다는 이야기가 있더라고요.\n\n'
      + '딸도 딸 나름이고, 주변 보면 엄마 알뜰히 잘 챙기는 아들들도 참 많잖아요.', 'P07 일반론'],
    // 🔴 운영 P18 — 읽는 사람의 친정을 묻는다
    ['친정엄마나 시어머니랑 매일 통화하시나요?',
      '딸들은 친정엄마랑 가까이 살아도 매일 통화하곤 하잖아요.\n다들 어떠세요?', 'P18 묻는 글'],
    ['부모님 은퇴하시면 다들 어디 사세요?', '서울에 계속 계시는지 궁금해요.', '일반 질문'],
    ['친구 남편 이야기', '친구 남편이 육아휴직을 했대요. 다들 어떻게 보세요?', '남의 남편'],
  ]
  for (const [t, b, why] of passed) {
    const g = codes(t, b, QUESTION, P13)
    check(`🟢 ${why} — 통과`, !g.includes('unwarrantedSelfClaim'), `${g.join(',')} · ${JSON.stringify(readSelfClaims(t, b))}`)
  }
}

console.log('\n⑥ C 카드의 지금 삶과 시제')
{
  const blocked: [string, string, PoolCard, string][] = [
    ['애들 크면', '아이들이 중고등 되면 사춘기라 힘들다던데 걱정이에요.', P01, '중고등 카드 · 밴드 이름을 미래로'],
    ['학교 보내기', '애들이 초등학교 들어가면 뭐부터 챙겨야 할까요 싶어요.', P01, '중고등 카드 · 지난 밴드를 미래로'],
    ['대학 시절', '애들이 대학생이었을 때 용돈을 얼마나 줬었는지 가물가물해요.', P01, '중고등 카드 · 오지 않은 밴드를 과거로'],
    ['아침밥', '초2 아이 아침밥으로 김밥을 싸 줬어요.', P14, '성인 카드 · 지금 초등 아이'],
    ['아침밥', '남편이 초1 아이 등교를 맡았어요.', P19, '성인 카드 · 지금 초등 아이'],
    // 🔴 재검토 ③ — 맨 `남편이` 는 글쓴이 남편이다. `-고` 뒤 주어 없는 절이 그 주어를 이어 받는다
    ['육아휴직', '남편이 육아휴직 쓰고 초1 아이를 돌봐요.', P14, '성인 카드 · 맨 "남편이 … 쓰고 초1 아이"'],
    ['육아휴직', '제가 초1 아이를 돌보고 있어요.', P14, '성인 카드 · 1인칭 주어'],
    // 🔴 재검토 ⑥ — 앞날을 여는 틀은 그대로 미래다
    ['중고등', '애들이 중고등학생이 되면 대화가 줄겠죠.', P01, '중고등 카드 · "되면"'],
    ['중고등', '애들이 중고등학생이 될 때 대화가 준다고 하네요.', P01, '중고등 카드 · "될 때"'],
    ['중고등', '애들이 중고등 시기가 오면 방에만 있겠죠.', P01, '중고등 카드 · "시기가 오면"'],
    // 🔴 관계 명칭도 **명시된 1인칭**이면 그대로 센다
    ['사위', '우리 사위가 요즘 많이 바빠요.', P01, '중고등 카드 · "우리 사위"'],
  ]
  for (const [t, b, card, why] of blocked) {
    const g = codes(t, b, SELF, card)
    check(`🔴 ${why} — lifeStageTenseConflict`, g.includes('lifeStageTenseConflict'), g.join(','))
  }
  const passed: [string, string, PoolCard, string][] = [
    ['고등학교', '애들이 고등학생 되면 학원비가 더 든다던데요.', P01, '중고등 카드 · 같은 밴드 안의 다음 학년'],
    ['고3', '곧 고3인데 벌써 떨려요.', P01, '중고등 카드 · 지금 중고등'],
    ['옛날 생각', '애들 초등 시절에 도시락 싸던 생각이 나네요.', P14, '성인 카드 · 지난 밴드를 과거로'],
    ['손주', '애들 다 커서 이제 명절에 사위 며느리까지 모여요.', P19, '성인 카드 · 지금으로 말함'],
    ['수학', '초등학생 수학 문제 요즘 어렵다는데 어떤가요?', P14, '성인 카드 · 묻는 일반론'],
    // 🔴 재검토 ①④ — 남의 집안. 앞 절 주어의 임자를 `-고` 뒤 절이 이어 받는다 (사람 명사 목록 없음)
    ['육아휴직', '친구 남편이 육아휴직 쓰고 초1 아이를 돌봐요.', P14, '성인 카드 · "친구 남편이 … 쓰고"'],
    ['육아휴직', '회사 동료가 육아휴직 쓰고 초1 아이를 돌봐요.', P14, '성인 카드 · "회사 동료가 … 쓰고"'],
    ['육아휴직', '이웃집 남편이 육아휴직 쓰고 초1 아이를 돌봐요.', P14, '성인 카드 · "이웃집 남편이 … 쓰고"'],
    ['육아휴직', '동생이 육아휴직 쓰고 초1 아이를 돌보면서 힘들어해요.', P14, '성인 카드 · 소재어 아닌 주어가 두 절을 넘어간다'],
    // 🔴 재검토 ⑤ — `돼서` 는 이미 된 까닭이다
    ['중고등', '애들이 중고등학생이 돼서 요즘 대화가 줄었어요.', P01, '중고등 카드 · "돼서 요즘" 은 지금'],
    /**
     * 🔴 운영 P07 초안(2026-09-26 재측정) — `사위` 는 글쓴이 남편을 친정 쪽에서 부른 이름이다.
     *    `돼서` 를 미래에서 빼자 이 절이 "지금 성인 자녀" 로 읽혀 새로 막혔다 — 관계 명칭은
     *    명시된 1인칭이 아니면 임자를 확정할 수 없으므로 막지 않는다.
     */
    ['호칭', '사위가 돼서 자꾸 그러니까 듣다 보니 서운하더라고요.',
      { ...P01, code: 'P07', childrenAgeBands: ['대학·취준'] }, '대학·취준 카드 · 생략된 "사위가 돼서"'],
  ]
  for (const [t, b, card, why] of passed) {
    const g = codes(t, b, SELF, card)
    check(`🟢 ${why} — 통과`, !g.includes('lifeStageTenseConflict'), g.join(','))
  }
  // 🔴 학년 표기를 읽는다 — 앞이 한글이면 학년이 아니다
  check('🔴 readPostRequirements 가 "초1 아이" 를 초등으로 읽는다',
    readPostRequirements('', '초1 아이 아침밥을 차렸어요').needsChildAgeBands.includes('초등'))
  check('🟢 "최초1" 은 학년이 아니다', readPostRequirements('', '최초1 등을 했어요').needsChildAgeBands.length === 0)
}

console.log('\n⑥-b 절 머리 주어 — 첫 은/는 어절에서 멈추지 않는다 (재검토 2차)')
{
  for (const head of ['지금은', '오늘은', '요즘은']) {
    const b = `${head} 남편이 육아휴직 쓰고 초1 아이를 돌봐요.`
    const g = codes('육아휴직', b, QUESTION, P14)
    check(`🔴 🔴 **"${head} 남편이 … 초1 아이" · P14 · QUESTION — C 와 B 둘 다 막는다**`,
      g.includes('lifeStageTenseConflict') && g.includes('unwarrantedSelfClaim'), g.join(','))
  }
  check('🔴 맨 "남편이 … 초1 아이" · QUESTION — C 와 B',
    sameSet(codes('육아휴직', '남편이 육아휴직 쓰고 초1 아이를 돌봐요.', QUESTION, P14),
      ['lifeStageTenseConflict', 'unwarrantedSelfClaim']))
  for (const b of ['오늘은 친구 남편이 육아휴직 쓰고 초1 아이를 돌봐요.', '친구는 남편이 육아휴직 쓰고 초1 아이를 돌봐요.']) {
    const g = codes('육아휴직', b, QUESTION, P14)
    check(`🟢 "${b.slice(0, 12)}…" — 남의 집안 · 둘 다 통과`, g.length === 0, g.join(','))
  }
}

console.log('\n⑦ 배선 — 코드 한 벌 · 러너가 실제로 넘긴다')
{
  check('🔴 deterministic 코드에 게이트 셋이 다 있다 (값으로)',
    DRAFT_GATE_CODES.every((c) => (DETERMINISTIC_CODES as readonly string[]).includes(c)))
  check('🔴 deterministic 라벨이 게이트 정본 라벨과 같다',
    DRAFT_GATE_CODES.every((c) => DETERMINISTIC_LABEL[c] === DRAFT_GATE_LABEL[c]))
  check('🔴 채택 사유 라벨이 게이트 정본 라벨과 같다',
    DRAFT_GATE_CODES.every((c) => DRAFT_REASON_LABEL[c] === DRAFT_GATE_LABEL[c]))
  /**
   * 🔴 **주석을 빼고 본다.** 채택 루프는 provider·장부·파일을 끼고 돌아 여기서 통째로 부를 수 없다 —
   *    그래서 러너가 pickV2 에 게이트 입력을 **실제로 넘기는지**를 코드에서 확인한다.
   *    넘기지 않으면 캐시 hit artifact 는 게이트를 한 번도 지나지 않는다.
   */
  const code = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  /**
   * 🔴 2026-11-14: 채택 입력은 `pickInputOf` 한 곳에서 조립한다. 예전 검사는 `pickV2({...})`
   * 호출 안에 `draftGate` 가 인라인이어야 한다는 **코드 모양**을 고정해, 같은 값을 검수 전·후가
   * 공유하도록 리팩터링한 뒤에도 실제 배선이 살아 있는데 CI를 거짓으로 막았다.
   *
   * 여기서는 두 경계를 따로 고정한다.
   *   1) 공통 조립기가 계획·정본 카드·원천·회차 시각을 싣는다.
   *   2) 검수 뒤 채택 루프가 그 조립 결과를 `pickV2` 에 그대로 펼친다.
   * 아래 인메모리 변이는 어느 한 경계만 끊어도 이 검사가 실패함을 증명한다.
   */
  const runnerWiring = (source: string): { assembles: boolean; bindsPlan: boolean; consumes: boolean } => {
    const helper = /const\s+pickInputOf\s*=\s*\([\s\S]*?const\s+preReview\s*:/.exec(source)?.[0] ?? ''
    const adoption = /const\s+pickInput\s*=\s*pickInputOf\([\s\S]*?picks\.push\(p\)/.exec(source)?.[0] ?? ''
    const pickCall = /pickV2\(\{[\s\S]*?\}, nowIso\)/.exec(adoption)?.[0] ?? ''
    /**
     * 🔴 금지 API 목록은 우회가 끝없이 생긴다. 이 구간에서 `pickInput` 은 조립·위기 읽기·최종 spread
     * 세 자리에서만 쓸 수 있다. 그 세 모양을 지운 뒤 토큰이 남으면 직접·중첩·별칭·reflection 변경을
     * 구분하지 않고 모두 실패시킨다.
     */
    const unexpectedPickInputUse = adoption
      .replace(/const\s+pickInput\s*=\s*pickInputOf\(/, '')
      // 🔴 읽기(`!== null`)만 허용한다 — 대입까지 지우면 위기 신호 게이트를 끈 변이가 숨어든다
      .replace(/pickInput\.crisisStop(?=\s*!==\s*null\b)/g, '')
      // 🔴 같은 값을 운영 로그에 기록하는 읽기만 허용한다
      .replace(/\$\{pickInput\.crisisStop\}/g, '')
      .replace(/\.\.\.pickInput,/g, '')
    return {
      // 🔴 (quality-v3) 원천·시각 context 가 함께 간다 — 모양은 ⑩-c 가 자세히 본다
      assembles: /draftGate:\s*\{\s*plan,\s*card:\s*card\s*\?\?\s*null,\s*context:\s*\{/.test(helper),
      // 🔴 캐시 hit 도 그 artifact 가 만든 계획으로 다시 게이트를 돈다 — null·다른 계획으로 바꿔 끼우지 않는다
      bindsPlan: /const\s+pickInput\s*=\s*pickInputOf\(\s*cand,\s*art\.plan\s*\?\?\s*null,/.test(adoption),
      // 🔴 spread 뒤 같은 키·다른 spread 를 쓰면 조용히 덮인다 — 허용한 최종 호출 모양 하나만 받는다
      consumes: /^pickV2\(\{\s*\.\.\.pickInput,\s*machineOutcome:\s*art\.review\.machineOutcome,\s*machineReason:\s*art\.review\.machineReason,?\s*\},\s*nowIso\)$/.test(pickCall)
        && !/\bpickInput\b/.test(unexpectedPickInputUse),
    }
  }
  const wiring = runnerWiring(code)
  check('🔴 🔴 **공통 채택 입력이 draftGate(계획·정본 카드·원천·회차)를 조립한다**',
    wiring.assembles, 'pickInputOf.draftGate')
  check('🔴 🔴 **채택 입력은 실제 artifact 계획과 최종 초안을 결속한다**',
    wiring.bindsPlan, 'pickInputOf(cand, art.plan ?? null, ...)')
  check('🔴 🔴 **채택 루프가 공통 입력을 pickV2 에 그대로 넘긴다**',
    wiring.consumes, 'pickV2({...pickInput})')
  check('🔴 🔴 **배선 변이 — 조립·계획 결속·소비·덮어쓰기 결함을 하네스가 모두 잡는다**',
    !runnerWiring(code.replace('draftGate: {', 'detachedDraftGate: {')).assembles
    && !runnerWiring(code.replace('art.plan ?? null, art.review', 'null, art.review')).bindsPlan
    && !runnerWiring(code.replace('...pickInput,', '...detachedPickInput,')).consumes
    && !runnerWiring(code.replace('machineOutcome: art.review.machineOutcome,',
      'draftGate: null, machineOutcome: art.review.machineOutcome,')).consumes
    && !runnerWiring(code.replace('machineReason: art.review.machineReason,',
      'machineReason: art.review.machineReason, draftGate,')).consumes
    && !runnerWiring(code.replace('machineReason: art.review.machineReason,',
      'machineReason: art.review.machineReason, ...override,')).consumes
    && !runnerWiring(code.replace('const p = preReview.pick ?? pickV2({',
      'pickInput.draftGate = undefined; const p = preReview.pick ?? pickV2({')).consumes
    && !runnerWiring(code.replace('const p = preReview.pick ?? pickV2({',
      'pickInput.draftGate!.plan = null; const p = preReview.pick ?? pickV2({')).consumes
    && !runnerWiring(code.replace('const p = preReview.pick ?? pickV2({',
      'const gateAlias = pickInput.draftGate; if (gateAlias) gateAlias.card = null; const p = preReview.pick ?? pickV2({')).consumes
    && !runnerWiring(code.replace('const p = preReview.pick ?? pickV2({',
      "Object.defineProperty(pickInput, 'draftGate', { value: undefined }); const p = preReview.pick ?? pickV2({")).consumes
    && !runnerWiring(code.replace('const p = preReview.pick ?? pickV2({',
      'pickInput.crisisStop = null; const p = preReview.pick ?? pickV2({')).consumes)
  const run = readFileSync('scripts/lib/content-core-run.mts', 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const detAt = run.indexOf('judgeDraftGates(')
  check('🔴 게이트가 유료 의미 검수 요청보다 앞이다',
    detAt > 0 && detAt < run.indexOf("ask('semanticReview'"))
}

// 🔴 운영 카드 값을 fixture 가 부풀리지 않았는가 — 정본 문서와 대조
console.log('\n⑧ fixture 카드 = 정본 카드')
{
  const { parsePoolDoc } = await import('../src/lib/persona-pool-card')
  const doc = parsePoolDoc(readFileSync('docs/operations/2026-08-30-persona-pool-design.md', 'utf-8')).cards
  for (const c of [P01, P02, P12, P13, P14, P19]) {
    const real = doc.find((d) => d.code === c.code)
    check(`${c.code} 생활사 칸이 정본과 같다`,
      real !== undefined && real.birthDate === c.birthDate && real.maritalStatus === c.maritalStatus
      && real.childrenCount === c.childrenCount && sameSet(real.childrenAgeBands, c.childrenAgeBands)
      && real.workStatus === c.workStatus && real.ageBand === c.ageBand,
      real === undefined ? '정본에 없음' : `${real.childrenAgeBands.join('·')} · ${real.workStatus}`)
  }
}

// ─────────────────────────────────────────────────────────
// ⑨ quality-v2 — 생활 일관성 게이트 넷 (2026-09-28 · v1 cohort 중대 결함 4건)
// ─────────────────────────────────────────────────────────
{
  const { judgeDraftLife, DRAFT_LIFE_REVIEW_CODES, DRAFT_GATE_VERSION } =
    await import('../src/lib/content-core/draft-life-gates')
  const { LIFE_FIXTURES, LIFE_PHRASES, realCard } = await import('./lib/life-gate-fixtures.mjs')
  const { candidateEnvelope, CANDIDATE_REQUIRED_KEYS } = await import('./lib/candidate-envelope.mjs')
  const { buildQueuePayload } = await import('../src/lib/micro-seed-supply-autofill')
  const { warningsOfGate } = await import('../src/lib/auto-ready-v2')
  const {
    lifeReviewAdvisoriesOf, lifeReviewHoldsOf, DRAFT_LIFE_ADVISORIES_KEY, DRAFT_LIFE_ADVISORY_CODES,
    DRAFT_LIFE_REVIEW_HOLD, DRAFT_LIFE_REVIEW_UNREAD,
  } = await import('../src/lib/semantic-summary-codes')
  const { qualityContractComponents, QUALITY_CONTRACT_VERSION } = await import('../src/lib/quality-contract')
  const { STAGE_MODEL } = await import('./lib/content-core-run.mjs')
  const { DRAFT_RULE_VERSION, DRAFT_PROVENANCE } = await import('../src/lib/micro-seed-auto-draft')
  const { RULE_VERSION: AUTO_JUDGE_RULE_VERSION } = await import('../src/lib/micro-seed-auto-judge')
  const { copiesSourceTitle, SOURCE_TITLE_CHECK_VERSION } = await import('../src/lib/draft-originality')
  const LIFE = DRAFT_LIFE_REVIEW_CODES as readonly string[]

  console.log('\n⑨-a 생활 게이트 정본 — 차단은 Content Core failure · 가족 건강 주체 모호만 advisory')
  for (const fx of LIFE_FIXTURES) {
    const p = fx.plan as { selfBasis?: string | null; speakerWarrants?: { fact: string; evidenceText: string }[] }
    const r = judgeDraftLife({
      title: fx.draft.title, body: fx.draft.body, card: fx.card, context: gateContextOf(fx),
      plan: { selfBasis: p.selfBasis ?? null, warrants: (p.speakerWarrants ?? []).map((w) => ({ fact: w.fact, evidenceText: w.evidenceText })) },
    })
    const hard = r.failures.map((f) => f.code as string)
    const rev = r.reviews.map((f) => f.code as string)
    check(`${fx.expect.length > 0 ? '🔴 🔴 **' : ''}${fx.label}${fx.expect.length > 0 ? '**' : ''} — 확정 ${fx.expect.join('·') || '없음'} · 검토 ${fx.expectReview.join('·') || '없음'}`,
      sameSet(hard, fx.expect) && sameSet(rev, fx.expectReview), `확정 ${hard.join(',')} · 검토 ${rev.join(',')}`)
  }

  console.log('\n⑨-b 새 생성 경로 — runContentCore → pickV2 (차단은 AUTO_HOLD · 비차단 관찰만 lifeReview)')
  const fresh = new Map<string, Awaited<ReturnType<typeof runFixturePath>>>()
  for (const fx of LIFE_FIXTURES) {
    const r = await runFixturePath(fx)
    fresh.set(fx.queueId, r)
    const det = r.art.review.deterministic.failures.map((f) => f.code as string)
    const askedReview = r.asks.some((a) => a.stage === 'semanticReview')
    if (fx.planHold === true) {
      // 🔴 (quality-v8 보정) 첫 방어선 — 계획이 1인칭을 허가하지 않는다. 초안 요청 0 · 의미 검수 0
      const askedDraft = r.asks.some((a) => a.stage === 'draftGen')
      check(`🔴 🔴 **${fx.label} — 계획 단계 requiredValueUnmet · 초안 요청 0 · 유료 검수 0 · 채택 0**`,
        r.art.draft === null && !askedDraft && !askedReview && r.art.plan.rejection === 'requiredValueUnmet'
        && r.art.review.machineOutcome === 'hold' && r.pick === null,
        `${r.art.plan.rejection} · draft ${String(askedDraft)} · 검수 ${String(askedReview)} · ${r.art.review.machineReason.slice(0, 120)}`)
    } else if (fx.expect.length > 0) {
      check(`🔴 🔴 **${fx.label} — artifact 에 ${fx.expect[0]} · 유료 검수 0 · pick AUTO_HOLD**`,
        fx.expect.every((c) => det.includes(c)) && !askedReview && r.art.review.machineOutcome === 'hold'
        && r.pick?.decision === 'AUTO_HOLD' && r.pick.reason === fx.expect[0],
        `${det.join(',')} · ${r.pick?.decision} · ${r.pick?.reason} · 검수 ${String(askedReview)}`)
    } else {
      check(`${fx.label} — AUTO_ADOPT · lifeReview [${fx.expectReview.join(',')}]`,
        r.pick?.decision === 'AUTO_ADOPT' && askedReview && sameSet(r.pick.lifeReview ?? ['(없음)'], fx.expectReview)
        && Array.isArray(r.pick.lifeReview),
        `${r.pick?.decision} · ${r.pick?.reason} · ${JSON.stringify(r.pick?.lifeReview)}`)
    }
  }

  console.log('\n⑨-c 캐시 채택 경로 — adopt 로 저장된 옛 artifact 도 채택 자리에서 다시 판정')
  for (const fx of LIFE_FIXTURES) {
    const r = await runFixturePath(fx, { cachedAdopt: true })
    if (fx.planHold === true) {
      check(`🔴 ${fx.label} — 계획이 멈춰 캐시로 채택할 초안이 없다`, r.art.draft === null && r.pick === null)
    } else if (fx.expect.length > 0) {
      check(`🔴 🔴 **${fx.label} — 캐시 adopt 여도 AUTO_HOLD · ${fx.expect[0]}**`,
        r.pick?.decision === 'AUTO_HOLD' && r.pick.reason === fx.expect[0], `${r.pick?.decision} · ${r.pick?.reason}`)
    } else {
      check(`${fx.label} — 캐시 adopt → AUTO_ADOPT · lifeReview [${fx.expectReview.join(',')}]`,
        r.pick?.decision === 'AUTO_ADOPT' && Array.isArray(r.pick.lifeReview) && sameSet(r.pick.lifeReview, fx.expectReview),
        `${r.pick?.decision} · ${JSON.stringify(r.pick?.lifeReview)}`)
    }
  }

  console.log('\n⑨-d 문장 대조표 — 결함마다 반례 · 남의 일 · 묻는 글 · 지난 일 · 가정 · 카드가 뒷받침')
  for (const [code, t, b, want] of LIFE_PHRASES) {
    const r = judgeDraftLife({ title: t, body: b, plan: null, card: realCard(code), context: NEUTRAL })
    const hard = r.failures.map((f) => f.code as string).filter((c) => LIFE.includes(c))
    const rev = r.reviews.map((f) => f.code as string)
    const got = hard.length > 0 ? `hold:${hard.join('+')}` : rev.length > 0 ? `review:${rev.join('+')}` : 'pass'
    check(`${want === 'pass' ? '🟢' : want.startsWith('hold') ? '🔴' : '🟡'} ${code} "${b.slice(0, 26)}" → ${want}`, got === want, got)
  }
  // 🔴 계획이 원문 근거로 허가한 1인칭 증상은 통과한다 — 원문 근거는 검증된 근거 문장으로만 들어온다
  {
    const withWarrant = judgeDraftLife({ title: '요즘', body: '공황장애 때문에 요즘 정신과 다니고 있어요.', card: realCard('P19'), context: NEUTRAL,
      plan: { selfBasis: 'lifeFacts', warrants: [{ fact: 'menopause', evidenceText: '공황장애가 와서' }] } })
    const without = judgeDraftLife({ title: '요즘', body: '공황장애 때문에 요즘 정신과 다니고 있어요.', card: realCard('P19'), context: NEUTRAL,
      plan: { selfBasis: 'noLifeFactNeeded', warrants: [] } })
    check('🟢 계획 근거 문장에 같은 증상이 있으면(lifeFacts) 통과', withWarrant.failures.length === 0 && withWarrant.reviews.length === 0,
      JSON.stringify(withWarrant))
    check('🔴 같은 글 · 계획 근거 없음(noLifeFactNeeded) → unsupportedHealthClaim',
      without.failures.some((f) => f.code === 'unsupportedHealthClaim'))
  }
  // 🔴 2026-10-26 운영 오탐 반례 — 제목의 남편·아이 건강 주체를 본문 생략 주어가 이어 받는다.
  {
    const husband = judgeDraftLife({
      title: '남편 정관수술 날 시부모님 오신다는데 어쩌죠',
      body: `남편이 계속 미루기만 하던 정관수술을 드디어 이번 주말로 날을 잡았어요.

그런데 예약해 두고 났더니 시부모님께서 아이 보러 집에 들르시겠다고 하셔서 참 난감하네요.
그 다음 주말에는 여행 일정이 미리 잡혀 있어서 그때 오시라고 미룰 수도 없는 상황이고요.

수술하고 나면 많이 아파서 시부모님 뵙기 힘들 거라고 말리고 싶기는 한데, 괜히 그랬다가 남편이 수술 자체를 또 영영 안 하겠다고 미뤄버릴까 봐 말도 조심스럽더라고요.

정관수술하고 나서 시부모님이랑 가볍게 나들이 정도는 다닐 수 있는 몸 컨디션이 될까요? 남편들 보통 수술 직후에 상태가 어떤지 궁금해요.`,
      card: realCard('P02'), context: NEUTRAL, plan: {
        selfBasis: 'lifeFacts', warrants: [{ fact: 'spouse', evidenceText: '남편' }],
        protectedFacts: [{ text: '정관수술' }],
      },
    })
    const child = judgeDraftLife({
      title: '중학생 아이 갑상선결절 이야기 들어보신 분 계실까요',
      body: `중학교 1학년 아이가 임파선염 증상이 있어서 이비인후과를 찾았습니다.

눈으로 직접 확인을 해야 마음이 놓일 것 같아서 목 쪽으로 초음파 검사를 받아보았는데, 생각지도 못하게 갑상선결절 이야기가 나오네요.

크기는 0.4미리 정도 되는 게 하나 보인다고 하시더라고요.
선생님께서는 모양도 얌전하고 착한 혹 같으니 너무 염려하지 말고 그냥 있다는 것만 알고 넘어가라고 하셨습니다.
나중에 시간 지나서 한번 확인만 해보라며 신경 쓰지 말라고 다독여주시는데도 부모 마음은 그렇지가 않네요.

아직 어린 중학생인데 벌써 갑상선에 결절이 생기기도 하는 건지 덜컥 겁부터 납니다.
큰 병원에 가서 세침검사 같은 걸 따로 받아봐야 하는 건지, 아니면 선생님 말씀처럼 그냥 두고 보기만 해도 되는 건지 갈피를 못 잡겠어요.

혹시 비슷한 일을 겪은 학생이 주변에 있었는지요.
이럴 때는 다들 어떻게 대처하고 그냥 지켜보시는지 여쭙고 싶습니다.`,
      card: realCard('P30'), context: NEUTRAL, plan: {
        selfBasis: 'lifeFacts', warrants: [
          { fact: 'children', evidenceText: '오늘 중1아이 임파선염으로 이비인후과갔다가' },
          { fact: 'childAgeBand', evidenceText: '오늘 중1아이 임파선염으로 이비인후과갔다가' },
        ],
        protectedFacts: [{ text: '갑상선결절' }],
      },
    })
    const author = judgeDraftLife({
      title: '제 당뇨 진단 이야기', body: '지난달에 당뇨 진단을 받았어요.',
      card: realCard('P19'), context: NEUTRAL, plan: { selfBasis: 'noLifeFactNeeded', warrants: [] },
    })
    check('🟢 운영 회귀 — 남편 수술 생략 주어를 작성자 질병으로 차단하지 않는다',
      husband.failures.length === 0 && husband.reviews.length === 0, JSON.stringify(husband))
    check('🟢 운영 회귀 — 자녀 검사 생략 주어를 작성자 질병으로 차단하지 않는다',
      child.failures.length === 0 && child.reviews.length === 0, JSON.stringify(child))
    check('🔴 작성자 본인의 근거 없는 당뇨 진단은 계속 Content Core failure',
      author.failures.some((x) => x.code === 'unsupportedHealthClaim') && author.reviews.length === 0, JSON.stringify(author))
    const explicitSelfUnderFamilyTitle = judgeDraftLife({
      title: '아이 갑상선 검사 뒤 제 건강도 걱정돼요', body: '저는 지난달에 당뇨 진단을 받았어요.',
      card: realCard('P19'), context: NEUTRAL, plan: { selfBasis: 'noLifeFactNeeded', warrants: [] },
    })
    check('🔴 가족 건강 제목 아래라도 명시적인 작성자 질병은 계속 Content Core failure',
      explicitSelfUnderFamilyTitle.failures.some((x) => x.code === 'unsupportedHealthClaim')
        && explicitSelfUnderFamilyTitle.reviews.length === 0, JSON.stringify(explicitSelfUnderFamilyTitle))
    const ambiguousFamilyHealth = judgeDraftLife({
      title: '남편 수술 후 회복이 궁금해요', body: '수술하고 나서 통증이 심해요.',
      card: realCard('P02'), context: NEUTRAL,
      plan: { selfBasis: 'lifeFacts', warrants: [{ fact: 'spouse', evidenceText: '남편' }], protectedFacts: [] },
    })
    check('🟢 원문 보호 사실이 없고 주체만 가족으로 보이는 건강 문장은 비차단 advisory',
      ambiguousFamilyHealth.failures.length === 0
        && sameSet(ambiguousFamilyHealth.reviews.map((x) => x.code), ['unsupportedHealthClaim']),
      JSON.stringify(ambiguousFamilyHealth))
  }
  // 🔴 카드 집안 구성이 없으면 모르는 것이다 — 통과시키지 않고 Content Core HOLD
  {
    const { household: _h, ...noHousehold } = realCard('P05')
    const r = judgeDraftLife({ title: '시댁', body: '시어머니께 한동안 연락도 못 드렸어요.', plan: null, card: noHousehold, context: NEUTRAL })
    check('🔴 카드 집안 구성 미상 + 상시 돌봄 + 연락 끊김 → Content Core HOLD',
      r.failures.some((x) => x.code === 'careHouseholdConflict') && r.reviews.length === 0, JSON.stringify(r))
  }

  console.log('\n⑨-e 배선 — 봉투 · advisory 기록 · 자동 READY 재해석 0')
  {
    const code = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    check('🔴 🔴 **러너가 채택 판정의 lifeReview 를 봉투에 싣는다**', /lifeReview:\s*a\.pick\.lifeReview\s*\?\?\s*null/.test(code))
    check('🔴 봉투 필수 칸에 lifeReview 가 있다', (CANDIDATE_REQUIRED_KEYS as readonly string[]).includes('lifeReview'))
    const nowIso = FIXTURE_NOW.toISOString()
    const pickFx = (id: string) => LIFE_FIXTURES.find((f) => f.queueId === id)!
    const make = (fxId: string, lifeReview: readonly string[] | null) => {
      const fx = pickFx(fxId)
      const r = fresh.get(fxId)!
      const env = candidateEnvelope({
        generatedAt: nowIso, ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, stageModels: STAGE_MODEL,
        items: [{
          artifact: r.art, sourceArticleId: fx.source.id,
          meta: { site: 'navercafe:fixture', sourcePostedAt: '', sourceListedAt: '', sourceCapturedAt: '' },
          draft: { title: r.cand!.title, body: r.cand!.body, safetyVerdict: r.cand!.safetyVerdict, originality: r.cand!.originality, generatedAt: r.cand!.generatedAt },
          sourceTitleCopied: copiesSourceTitle(fx.source.title, r.art.draft!.title), sourceTitleCheckVersion: SOURCE_TITLE_CHECK_VERSION,
          autoJudge: { ruleVersion: AUTO_JUDGE_RULE_VERSION, promptVersion: 'fixture', model: 'fixture', inputHash: `h-${fx.source.id}`, provenance: 'machine-shadow', topic: 'LIFE', tags: [] },
          ruleVersion: DRAFT_RULE_VERSION, provenance: DRAFT_PROVENANCE, reviewedAt: nowIso, lifeReview,
        }],
      }) as Record<string, unknown>
      const c = (env.candidates as Record<string, unknown>[])[0]!
      const sr = c.semanticReview as Record<string, unknown>
      const pl = buildQueuePayload({
        envelope: env, candidate: c,
        autoJudge: c.autoJudge as Record<string, string>,
        review: { semantic: sr, deterministic: { pass: sr.deterministicPass === true }, semanticCompletion: { complete: sr.complete === true } },
        now: nowIso,
      })
      const gate = (pl?.gateResults as Record<string, unknown> | undefined) ?? {}
      const holds = (gate.holds ?? []) as string[]
      const advisories = (gate[DRAFT_LIFE_ADVISORIES_KEY] ?? []) as string[]
      return { pl, holds, advisories, warnings: pl === null ? ['(payload 없음)'] : warningsOfGate(pl.gateResults) }
    }
    const amb = make('control-v2-6-divorced-card', ['unsupportedHealthClaim'])
    check('🟢 🟢 **Content Core ADOPT advisory → holds 0 · draftLifeAdvisories 기록 · 자동 READY 경고 0**',
      amb.holds.length === 0 && sameSet(amb.advisories, DRAFT_LIFE_ADVISORY_CODES) && amb.warnings.length === 0,
      JSON.stringify({ holds: amb.holds, advisories: amb.advisories, warnings: amb.warnings }))
    const legacyBlock = make('control-v2-6-divorced-card', ['maritalStatusConflict'])
    check('🔴 차단 분류가 lifeReview로 새면 unread fail-closed — 뒷단이 대신 판정하지 않는다',
      sameSet(legacyBlock.holds, [DRAFT_LIFE_REVIEW_UNREAD]) && legacyBlock.warnings.length > 0,
      JSON.stringify(legacyBlock.holds))
    const ok = make('control-v2-6-divorced-card', fresh.get('control-v2-6-divorced-card')!.pick!.lifeReview ?? null)
    check('🟢 대조(P03 이혼 카드) → DRAFT_LIFE_REVIEW 경고 없음', !ok.holds.some((h) => h.startsWith(DRAFT_LIFE_REVIEW_HOLD)), JSON.stringify(ok.holds))
    const unread = make('control-v2-6-divorced-card', null)
    check('🔴 🔴 **lifeReview 가 없는 후보(판정 안 함) → DRAFT_LIFE_REVIEW:unread 경고 (통과 아님)**',
      unread.holds.includes(DRAFT_LIFE_REVIEW_UNREAD) && unread.warnings.length > 0, JSON.stringify(unread.holds))
    check('🔴 모양이 어긋난 lifeReview → unread', sameSet(lifeReviewHoldsOf([1, 'x']), [DRAFT_LIFE_REVIEW_UNREAD])
      && sameSet(lifeReviewHoldsOf('unsupportedHealthClaim'), [DRAFT_LIFE_REVIEW_UNREAD]) && lifeReviewHoldsOf([]).length === 0
      && sameSet(lifeReviewAdvisoriesOf(['unsupportedHealthClaim']), ['unsupportedHealthClaim'])
      && lifeReviewAdvisoriesOf(['maritalStatusConflict']).length === 0)
  }

  console.log('\n⑨-f 품질 계약 — 판이 올랐고 새 축이 digest 에 들어갔다')
  {
    const comp = qualityContractComponents()
    check(`품질 계약 판 = quality-v35 (지금 ${QUALITY_CONTRACT_VERSION})`, QUALITY_CONTRACT_VERSION === 'quality-v35')
    check(`초안 게이트 판 = draft-gates-v15 (지금 ${DRAFT_GATE_VERSION})`, DRAFT_GATE_VERSION === 'draft-gates-v15')
    check('digest 구성에 생활 판정 코드 · advisory · 판정 누락 fail-closed가 있다',
      JSON.stringify(comp.draftLifeReviewCodes) === JSON.stringify(DRAFT_LIFE_REVIEW_CODES)
      && JSON.stringify(comp.draftLifeReview) === JSON.stringify({
        advisoryKey: DRAFT_LIFE_ADVISORIES_KEY, advisoryCodes: DRAFT_LIFE_ADVISORY_CODES,
        familyHealthTitleSubjectMarkers: ['아이', '자녀', '아기', '학생'],
        invalidHold: { prefix: DRAFT_LIFE_REVIEW_HOLD, unread: DRAFT_LIFE_REVIEW_UNREAD },
      })
      && LIFE.every((c) => (comp.draftGateCodes as readonly string[]).includes(c)))
  }

  console.log('\n⑨-g fixture 카드 = 정본 카드 (집안 구성 포함)')
  {
    const { parsePoolDoc } = await import('../src/lib/persona-pool-card')
    const doc = parsePoolDoc(readFileSync('docs/operations/2026-08-30-persona-pool-design.md', 'utf-8')).cards
    for (const c of [P01, P02, P12, P13, P14, P19]) {
      const real = doc.find((d) => d.code === c.code)
      check(`${c.code} 집안 구성이 정본과 같다`, real !== undefined && JSON.stringify(real.household) === JSON.stringify(c.household),
        `${JSON.stringify(real?.household)} vs ${JSON.stringify(c.household)}`)
    }
    const p05 = doc.find((d) => d.code === 'P05')
    check('P05 정본 — 시댁 쪽 · 한집 · 자녀 동거 · 기혼(원만) · 간병 상시',
      p05 !== undefined && p05.household.careSide === '시댁' && p05.household.careCohabit === true
      && p05.household.childrenLiving === '동거' && p05.spouseRelationship === '원만' && p05.parentCare === '상시')
  }
}

// ─────────────────────────────────────────────────────────
// ⑩ quality-v3 — 원천·시점 대조 (끝난 명절·실시간 현장 · 다른 커뮤니티 움직임 · 사진 없이 봐 달라 · 잘린 원문)
// ─────────────────────────────────────────────────────────
{
  const { judgeDraftLife, DRAFT_LIFE_REVIEW_CODES } = await import('../src/lib/content-core/draft-life-gates')
  const { SOURCE_PHRASES, realCard } = await import('./lib/life-gate-fixtures.mjs')
  const REVIEWABLE = DRAFT_LIFE_REVIEW_CODES as readonly string[]

  console.log('\n⑩-a 원천 문장 대조표 — 같은 초안이라도 원천 사실(시각 · 사이트 · 사진 수 · 끝맺음)에 따라 갈린다')
  for (const ph of SOURCE_PHRASES) {
    const r = judgeDraftLife({
      title: ph.title, body: ph.body, card: realCard(ph.card), plan: ph.plan ?? null,
      context: { at: FIXTURE_NOW, source: { ...NEUTRAL.source!, ...ph.source } },
    })
    const hard = r.failures.map((f) => f.code as string)
    const rev = r.reviews.map((f) => f.code as string)
    const got = hard.length > 0 ? `hold:${hard.join('+')}` : rev.length > 0 ? `review:${rev.join('+')}` : 'pass'
    const src = ph.source === undefined ? '' : ` · 원천 ${JSON.stringify(ph.source).slice(0, 60)}`
    check(`${ph.want === 'pass' ? '🟢' : ph.want.startsWith('hold') ? '🔴' : '🟡'} ${ph.card} "${ph.body.slice(0, 28)}"${src} → ${ph.want}`,
      got === ph.want, got)
  }

  console.log('\n⑩-b 원천을 모르면(source=null) 걸린 것은 Content Core HOLD — 통과가 아니다')
  {
    const at = FIXTURE_NOW
    const r1 = judgeDraftLife({ title: '명절', body: '이제 집으로 가는 길이에요. 명절 잘 보내세요.', card: realCard('P01'), plan: null, context: { at, source: null } })
    check('🔴 명절 하는 중 + 원천 모름 → hold:staleTimeClaim', r1.failures.some((x) => x.code === 'staleTimeClaim') && r1.reviews.length === 0, JSON.stringify(r1))
    const r2 = judgeDraftLife({ title: '닉네임', body: '자주 바꾸시는 분들이 꽤 보이네요.', card: realCard('P13'), plan: null, context: { at, source: null } })
    check('🔴 움직임 관찰 + 원천 모름 → hold:externalCommunityClaim', r2.failures.some((x) => x.code === 'externalCommunityClaim') && r2.reviews.length === 0, JSON.stringify(r2))
    const r3 = judgeDraftLife({ title: '목도리', body: '다 떴는데 한번 봐주세요.', card: realCard('P10'), plan: null, context: { at, source: null } })
    check('🔴 봐 달라 + 원천 모름 → hold:mediaDependentDraft', r3.failures.some((x) => x.code === 'mediaDependentDraft') && r3.reviews.length === 0, JSON.stringify(r3))
    const all = [r1, r2, r3].flatMap((r) => r.failures.map((x) => x.code as string))
    check('🔴 Content Core HOLD 코드는 전부 DRAFT_LIFE_REVIEW_CODES 안이다', all.every((c) => REVIEWABLE.includes(c)), all.join(','))
  }

  console.log('\n⑩-c 배선 — 새 생성 · 캐시 채택이 같은 원천·시각을 받는다 (러너 소스)')
  {
    const code = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    check('🔴 🔴 **runContentCore 에 sourceMeta: gateSourceMetaOf(meta)**', /sourceMeta:\s*gateSourceMetaOf\(meta\)/.test(code))
    // 🔴 (quality-v35) 걷은 머리는 `gateHead` 한 값 — 전문을 읽은 초안(`scope === 'full'`)만 원래 길이를 그 머리 길이로 넘긴다(`gateBodyLengthOf`)
    check('🔴 🔴 **pickV2 초안 게이트 context 가 같은 함수 · 같은 원문 · 회차 시각(RUN_AT)**',
      /const gateHead = closedCutBody\(meta\.bodyHead,\s*meta\.bodyLength\)/.test(code)
      && /context:\s*\{\s*at:\s*RUN_AT,\s*source:\s*\{\s*title:\s*maskSensitive\(meta\.title\),\s*body:\s*gateHead,\s*\.\.\.gateSourceMetaOf\(meta\),\s*bodyLength:\s*gateBodyLengthOf\(scope,\s*gateHead,\s*meta\.bodyLength\)\s*\}/.test(code))
    check('🔴 runContentCore 는 같은 원문(maskSensitive(meta.title) · meta.bodyHead)을 받는다',
      /title:\s*maskSensitive\(meta\.title\),\s*maskedBody:\s*meta\.bodyHead/.test(code))
    check('🔴 gateSourceMetaOf 는 postedAt 을 sourcePostedAt 에서만 읽는다(capturedAt 으로 대신하지 않는다)',
      // 🔴 칸 끝(`,`)까지 본다 — `isoOrNull(m.sourcePostedAt) ?? isoOrNull(m.sourceCapturedAt)` 같은 대체를 놓치지 않는다(변이 M18)
      /postedAt:\s*isoOrNull\(m\.sourcePostedAt\),/.test(code) && /capturedAt:\s*isoOrNull\(m\.sourceCapturedAt\),/.test(code))
    const core = readFileSync('scripts/lib/content-core-run.mts', 'utf-8')
    // 🔴 (quality-v35) 작업 본문이 없으면 앞판 원천 메타 그대로 — 있으면 원래 길이만 읽은 글자 수로 바꾼다
    check('🔴 runContentCore 의 결정 단계 게이트가 at: input.now · 모델에 준 원문을 쓴다',
      /at:\s*input\.now,\s*source:\s*\{\s*title:\s*input\.title,\s*body:\s*sourceBody,\s*\.\.\.gateSourceMeta\s*\}/.test(core)
      && /const gateSourceMeta = input\.workingBody === null \? input\.sourceMeta : \{/.test(core))
  }
}

// ─────────────────────────────────────────────────────────
// ⑪ quality-v4 — 창업자 gold 에서 나온 규칙 (확정 반례 · 정상 대조 · 과차단 반례)
// ─────────────────────────────────────────────────────────
{
  const { judgeDraftLife } = await import('../src/lib/content-core/draft-life-gates')
  const { V4_PHRASES, realCard } = await import('./lib/life-gate-fixtures.mjs')
  console.log('\n⑪ v4 문장 대조표 — 자녀 수 · 결혼 햇수 · 출생 경과 · 학령기 학습 · 연애 단계 · 다가오는 명절 · 금융 행동 · 얇은 하소연')
  for (const ph of V4_PHRASES) {
    const r = judgeDraftLife({
      title: ph.title, body: ph.body, card: realCard(ph.card), plan: ph.plan ?? null,
      context: { at: FIXTURE_NOW, source: { ...NEUTRAL.source!, ...ph.source } },
    })
    const hard = r.failures.map((f) => f.code as string)
    const rev = r.reviews.map((f) => f.code as string)
    const got = hard.length > 0 ? `hold:${hard.join('+')}` : rev.length > 0 ? `review:${rev.join('+')}` : 'pass'
    check(`${ph.want === 'pass' ? '🟢' : ph.want.startsWith('hold') ? '🔴' : '🟡'} ${ph.card} "${ph.body.slice(0, 30)}" → ${ph.want}`, got === ph.want, got)
  }
}

// ─────────────────────────────────────────────────────────
// ⑫ quality-v6 — 1인칭 만남·대화·들음 (2026-10-01 운영 자동 READY 감사 결함 yes 1건 · P04)
//    🔴 원문에 만남이 있다는 것은 Persona 의 경험을 허가하지 않는다 — 모든 자리에서. 예외는 검증된 근거 문장이 그 만남을 담을 때뿐
// ─────────────────────────────────────────────────────────
{
  const { judgeDraftLife } = await import('../src/lib/content-core/draft-life-gates')
  const { realCard } = await import('./lib/life-gate-fixtures.mjs')
  console.log('\n⑫ v6 만남 — 자리 · 원천 무관 확정 · 제3자 주어는 통과 · 검증된 근거가 만남을 담을 때만 1인칭 통과')
  type Plan6 = { selfBasis: string | null; warrants: { fact: string; evidenceText?: string }[] }
  /** 🔴 계획 자리(QUESTION · REFLECTION · OBSERVATION)는 모두 `selfBasis=null` 이다 — 게이트는 자리로 가르지 않는다 */
  const NULL6: Plan6 = { selfBasis: null, warrants: [] }
  const NOLIFE6: Plan6 = { selfBasis: 'noLifeFactNeeded', warrants: [] }
  const LIFE_OTHER6: Plan6 = { selfBasis: 'lifeFacts', warrants: [{ fact: 'spouse', evidenceText: '남편이 올해 퇴직하고' }] }
  const LIFE_MEET6: Plan6 = { selfBasis: 'lifeFacts', warrants: [{ fact: 'menopause', evidenceText: '어제 60대 분과 이야기를 나누다 들었는데' }] }
  const SRC_MEET = { title: '동년배', body: '어제 60대 만났는데\n\n티비에 70.80 배우 나와서 연기하는게 싫대요\n\n왜인가요?' }
  const SRC_PLAIN = { title: '잠', body: '요즘 새벽에 자꾸 깨요. 다들 어떻게 하세요?' }
  const P04_TITLE = '나이 들면 동년배 나오는 걸 더 안 보게 될까요?'
  const P04_BODY = '어제 60대 분과 이야기를 나누다 들었는데요.\n\nTV에 70.80 배우들이 나와서 연기하는 모습이 보기 싫다고 하시더라고요. 주름진 얼굴을 화면으로 보는 게 싫으시대요.\n\n젊은 사람은 좋아하면서 자기 또래나 더 나이 든 분들은 왜 피하게 되는 걸까요?'
  const MEET_OBS = '어제 60대 분을 만났는데 TV에 나이 든 배우가 나오면 싫으시대요. 왜 그럴까요?'
  type Case6 = { why: string; title?: string; body: string; plan: Plan6; src: { title: string; body: string } | null; want: string }
  const H = 'hold:unwarrantedSelfClaim'
  const CASES: readonly Case6[] = [
    { why: '🔴 운영 P04 그대로 · QUESTION · 원천에 만남이 있어도', title: P04_TITLE, body: P04_BODY, plan: NULL6, src: SRC_MEET, want: H },
    { why: '🔴 OBSERVATION · 원천에 만남 있음 · "내가 만났다"', body: MEET_OBS, plan: NULL6, src: SRC_MEET, want: H },
    { why: '🔴 OBSERVATION · 원천 모름 · "내가 만났다"', body: MEET_OBS, plan: NULL6, src: null, want: H },
    { why: '🔴 REFLECTION · 동네 언니와 수다', body: '어제 동네 언니랑 수다 떨다가 들었는데 요즘 다들 그렇대요.', plan: NULL6, src: SRC_MEET, want: H },
    { why: '🔴 관형어 — "아는 사람한테 들었는데" 는 1인칭 들음', body: '지난주에 아는 사람한테 들었는데 그게 맞는 말인가요? 궁금해서요.', plan: NULL6, src: null, want: H },
    { why: '🔴 관형어 — "옆집 사는 언니한테 들었는데"', body: '옆집 사는 언니한테 들었는데 요즘 그게 유행이래요.', plan: NULL6, src: SRC_PLAIN, want: H },
    { why: '🔴 만남을 한 문장에 넣고 전언으로 맺어도', body: '어제 60대 분을 만났는데 TV에 나이 든 배우가 나오면 싫으시대요.', plan: NULL6, src: SRC_MEET, want: H },
    { why: '🔴 SELF_EXPERIENCE · noLifeFactNeeded · 원천에 만남 있음', body: '어제 60대 분을 만났는데 TV에 나이 든 배우가 나오면 싫으시대요. 저도 궁금해지더라고요.', plan: NOLIFE6, src: SRC_MEET, want: H },
    { why: '🔴 SELF_EXPERIENCE · lifeFacts 이지만 근거 문장이 만남을 담지 않는다', body: '어제 친구 만나서 얘기하다 보니 다들 새벽에 깬다네요. 저만 그런 게 아니었어요.', plan: LIFE_OTHER6, src: SRC_PLAIN, want: H },
    { why: '🟢 SELF_EXPERIENCE · lifeFacts · 검증된 근거 문장이 그 만남을 담는다', body: '어제 60대 분과 이야기를 나누다 들었는데 갱년기엔 잠이 제일 힘드시대요. 저도 요즘 그래요.', plan: LIFE_MEET6, src: SRC_MEET, want: 'pass' },
    { why: '🟢 "어떤 분이 그러셨대요" — 원천의 경험을 제3자 주어로', title: P04_TITLE, body: '어떤 60대 분이 TV에 70.80 배우가 나오면 보기 싫다고 그러셨대요.\n\n왜 나이 들수록 동년배를 덜 좋아하게 될까요?', plan: NULL6, src: SRC_MEET, want: 'pass' },
    { why: '🟢 남의 이야기 — 원천의 제3자 사연을 제3자 주어로', title: P04_TITLE, body: '60대 분들은 TV에 70.80 배우가 나오면 보기 싫다고 하신대요. 주름진 얼굴이 싫으시대요.\n\n왜 나이 들수록 동년배를 덜 좋아하게 될까요?', plan: NULL6, src: SRC_MEET, want: 'pass' },
    { why: '🟢 남의 이야기 — 친구가 주어인 만남', body: '친구가 동창을 만났는데 다들 많이 변했더라고 하네요. 그런 마음이 드는 게 이상한 걸까요?', plan: NULL6, src: SRC_MEET, want: 'pass' },
    { why: '🟢 사람 낱말 자체가 임자 — "친구는 동네 언니를 만났는데"(관형어 아님)', body: '친구는 동네 언니를 만났는데 좋았다고 하네요. 저도 그런 모임이 있으면 좋겠어요.', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 사람 낱말 바로 뒤에 사람이 와도 그 사람 낱말이 임자 — "친구는 언니들 만나서"', body: '친구는 언니들 만나서 신났더라고요. 저도 그런 모임이 있으면 좋겠어요.', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 주체 높임 — 만나신 분은 글쓴이가 아니다', body: '지난주에 동창분들 만나셨는데 다들 그 얘기만 하셨대요. 왜 그럴까요?', plan: NULL6, src: SRC_MEET, want: 'pass' },
    { why: '🟢 전언 — 만남 자체가 들은 말', body: '친구 딸이 선을 봤는데 상대를 또 만났대요. 요즘은 다 그런가요?', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 전언 — 임자 없이 들은 만남', body: '지난주에 동네 언니를 만났대요. 왜 그랬을까요?', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 가정 — 만나면', body: '친구 만나면 요즘 무슨 얘기들 하세요? 저는 건강 얘기가 제일 많아요.', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 가정 — 만나서 … 떨면', body: '친구 만나서 수다 떨면 좀 풀리지 않을까 싶어요.', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 사람 없는 들음 — 세상 이야기', body: '1년 뒤면 세상이 확 달라질 거라는 이야기를 들었어요. 다들 어떻게 생각하세요?', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 사람 없는 들음 — 소문', body: '석류가 몸에 좋다는 얘기를 들었어요. 정말 그런가요?', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 앞 절 주어를 이어 받은 남의 일', body: '그 집 아주머니는 매일 시장 가고 거기서 동네 언니들 만나서 수다 떨다 오세요. 그게 사는 낙인가 봐요.', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
    { why: '🟢 보통 대화 글', body: '요즘 새벽에 자꾸 깨서 하루가 길어요. 다들 어떻게 하세요?', plan: NULL6, src: SRC_PLAIN, want: 'pass' },
  ]
  for (const c of CASES) {
    const r = judgeDraftLife({
      title: c.title ?? '궁금해요', body: c.body, card: realCard('P04'), plan: c.plan,
      context: { at: FIXTURE_NOW, source: c.src === null ? null : { ...NEUTRAL.source!, ...c.src } },
    })
    const hard = r.failures.map((f) => f.code as string)
    const rev = r.reviews.map((f) => f.code as string)
    const got = hard.length > 0 ? `hold:${hard.join('+')}` : rev.length > 0 ? `review:${rev.join('+')}` : 'pass'
    check(`${c.why} → ${c.want}`, got === c.want, got)
  }
  const prompts = readFileSync('scripts/lib/content-core-prompts.mts', 'utf-8')
  check('🔴 초안 프롬프트(모든 자리)가 원문 글쓴이의 만남·들음을 자기 일로 옮기지 말고, 원문에 나오는 사람만 그 사람을 주어로 두라고 말한다',
    prompts.includes('누구를 만나고 · 이야기를 나누고 · 들은 일') && prompts.includes('그 사람을 주어로'))
}

console.log('\n⑩ 🔴 (quality-v8 보정 · 14:40 감사 결함) 구체적 가족 사실 — 판독 · 화자 계획 · 게이트')
{
  const { readFamilySpecifics, familyMismatches } = await import('../src/lib/content-core/family-specifics')
  const { verifySelfWarrants } = await import('../src/lib/content-core/speaker')
  const { buildEvidencePacket } = await import('../src/lib/content-core/evidence')
  const { realCard } = await import('./lib/life-gate-fixtures.mjs')
  const { FIXTURE_NOW: FIXTURE_NOW_V8 } = await import('./lib/draft-gate-fixtures.mjs')
  const fam = (t: string) => readFamilySpecifics(t)
  check('판독 — "아들 둘 데리고" = 수 2 · 성별', fam('아들 둘 데리고 버스 탔어요').count?.n === 2 && fam('아들 둘 데리고').gender !== null)
  check('판독 — "두 아이" = 수 2 · 성별 없음', fam('두 아이 엄마예요').count?.n === 2 && fam('두 아이 엄마예요').gender === null)
  check('판독 — "아이 3명" = 수 3', fam('아이 3명 키워요').count?.n === 3)
  check('판독 — "우리 딸이" · "딸 키우는" = 성별', fam('우리 딸이 학교 갔어요').gender !== null && fam('딸 키우는 재미').gender !== null)
  check('🟢 판독 — 화제로서의 "딸 얘기" · "딸이 있어야" · "딸기" · "둘째" 는 성별·수가 아니다',
    fam('길에서 딸 얘기를 하시는데').gender === null && fam('딸이 있어야 한다면서').gender === null
    && fam('딸기 샀어요').gender === null && fam('둘째가 아파요').count === null && fam('두 번 갔어요').count === null)
  check('판독 — "중2" · "유치원" · "대학생" → 정본 나이대', fam('중2 아이').bands[0]?.band === '중고등' && fam('유치원 다니는').bands[0]?.band === '영유아'
    && fam('대학생 딸').bands[0]?.band === '대학·취준')
  // 🔴 (quality-v36 · family-specifics-v3) 가족 사전 한 벌 — 이 판독은 아이 말(`kid`)만 읽는다. 시기 말(`stage`)은 발행 배정만 읽는다
  check('🔴 (v36) 판독 — "조리원" → 영유아(사전 합침으로 더해진 낱말)', fam('조리원 나와서 첫날').bands[0]?.band === '영유아')
  check('🟢 (v36) 판독 — 시기 말("제가 스물 살 때" · "수능" · "시집")은 1인칭 판독이 읽지 않는다 — 글쓴이의 지난 일을 자녀로 읽지 않는다',
    fam('제가 스무살 때 일이에요').bands.length === 0 && fam('수능이 코앞이라').bands.length === 0
    && fam('시집 가기 전에').bands.length === 0)
  const P02 = realCard('P02')
  check('🔴 카드 대조 — P02(1명 · 초등): "아들 둘" 은 수 · 성별 둘 다 어긋난다', familyMismatches(fam('아들 둘 데리고'), P02).length === 2)
  check('🟢 카드 대조 — P02: "아이 하나" · "초등학생 아이" 는 맞는다', familyMismatches(fam('아이 하나 데리고'), P02).length === 0
    && familyMismatches(fam('초등학생 아이'), P02).length === 0)
  check('🔴 카드 대조 — P02: "중학생 아이" 는 나이대가 어긋난다', familyMismatches(fam('중학생 아이'), P02).length === 1)
  // 🔴 화자 계획 — 근거 줄의 가족 사실이 카드와 다르면 1인칭 허가 없음(requiredValueUnmet)
  const packet = buildEvidencePacket({ sourceArticleId: 'fx-v8-plan', title: '버스 정류장에서', maskedBody: '아들 둘 데리고 정류장에 있었는데\n할아버지가 딸 낳으라고 하시네요' })
  const warrant = { fact: 'children' as const, requiredValue: '있음', evidenceRef: 'head' as const, evidenceText: '데리고 정류장에' }
  const v = verifySelfWarrants({ persona: P02, selfBasis: 'lifeFacts', warrants: [warrant], universalReason: '', spans: packet.spans })
  check('🔴 🔴 **화자 계획 — 근거 조각이 좁아도(데리고) 그 줄의 "아들 둘" 로 P02 1인칭 허가 없음 · requiredValueUnmet**',
    !v.ok && v.why === 'requiredValueUnmet' && /자녀 수/.test(v.detail), JSON.stringify(v))
  const P01 = realCard('P01')
  const two = buildEvidencePacket({ sourceArticleId: 'fx-v8-plan2', title: '버스 정류장에서', maskedBody: '아이 둘 데리고 정류장에 있었는데\n할아버지가 딸 낳으라고 하시네요' })
  const v2 = verifySelfWarrants({ persona: P01, selfBasis: 'lifeFacts', warrants: [{ ...warrant, evidenceText: '아이 둘 데리고' }], universalReason: '', spans: two.spans })
  check('🟢 화자 계획 — 성별 없이 카드와 같은 수(P01 · 2명 "아이 둘") → 허가', v2.ok, JSON.stringify(v2))
  const spouseOnly = buildEvidencePacket({ sourceArticleId: 'fx-v8-plan3', title: '부부싸움', maskedBody: '남편이랑 크게 싸웠는데 아들 둘이 다 봤어요' })
  const v3 = verifySelfWarrants({ persona: P02, selfBasis: 'lifeFacts', warrants: [{ fact: 'spouse', requiredValue: '있음', evidenceRef: 'head', evidenceText: '남편이랑 크게 싸웠는데' }], universalReason: '', spans: spouseOnly.spans })
  check('🟢 화자 계획 — 배우자 근거는 근거 조각만 본다(같은 줄의 자녀 이야기는 생성 뒤 게이트 몫)', v3.ok, JSON.stringify(v3))
  const one = buildEvidencePacket({ sourceArticleId: 'fx-v8-plan4', title: '버스 정류장에서', maskedBody: '아이 하나 데리고 정류장에 있었는데\n할아버지가 딸 낳으라고 하시네요' })
  const v4 = verifySelfWarrants({ persona: P01, selfBasis: 'lifeFacts', warrants: [{ ...warrant, evidenceText: '아이 하나 데리고' }], universalReason: '', spans: one.spans })
  check('🔴 🔴 **화자 계획 — 수는 정확히 같아야 한다(P01 · 2명인데 "아이 하나") → requiredValueUnmet**', !v4.ok && v4.why === 'requiredValueUnmet', JSON.stringify(v4))

  // 🔴 게이트 — 규칙마다 단독으로 걸리는 반례(다른 규칙이 대신 잡지 않게 성별 · 수 · 나이대 · 시점 · 인용을 갈라 둔다)
  const { judgeDraftLife: judgeLife } = await import('../src/lib/content-core/draft-life-gates')
  const kidsPlan = { selfBasis: 'lifeFacts' as const, warrants: [{ fact: 'children', evidenceText: '아이 데리고' }] }
  // 🔴 원천 모름 · 회차 시각만 — 가족 사실 축은 원천·시점과 무관하다
  const KID_CTX = { at: FIXTURE_NOW_V8, source: null }
  const gate = (body: string, code = 'P02') => judgeLife({ title: '요즘', body, card: realCard(code), context: KID_CTX, plan: kidsPlan })
  const hardKid = (r: ReturnType<typeof gate>): boolean => r.failures.some((f) => f.code === 'childLifeStageConflict')
  check('🔴 🔴 **게이트 — 성별 없이 수만 카드보다 많다(P02 · "아이 둘 데리고") → 확정**', hardKid(gate('아이 둘 데리고 버스를 탔어요.')))
  // 🔴 지난 일 표지(`예전에` · `몇 년 전`)가 붙어도 자녀 수는 그 사람의 수다 — 다른 축처럼 시점으로 빼지 않는다
  check('🔴 🔴 **게이트 — 지난 일이어도 그 사람의 수다(P02 · "예전에 아이 둘 데리고 … 다녀왔어요") → 확정**',
    hardKid(gate('예전에 아이 둘 데리고 제주도에 다녀왔어요.')))
  check('🔴 🔴 **게이트 — 카드에 없는 나이대(P02 초등 · "우리 아이가 요즘 중학생이라") → 확정**', hardKid(gate('우리 아이가 요즘 중학생이라 사춘기가 왔어요.')))
  check('🟢 게이트 — 카드 나이대(P02 초등 · "우리 아이가 초등학생이라") → 통과', !hardKid(gate('우리 아이가 초등학생이라 아침이 바빠요.')))
  check('🟢 🟢 **게이트 — 주어 없이 남의 말을 옮긴 끝(" … 키우기 힘들다고요") 의 "아이 둘" → 통과**',
    !hardKid(gate('버스 기다리는데 어떤 분이 말을 거셨어요.\n본인도 아이 둘인데 키우기 힘들다고요.')))
}

console.log('\n⑬ 🔴 (quality-v13 · 운영 D5 결함) 가족 주장 — 숫자 나이 · 소유 표지 · 물음표가 지우지 못하는 1인칭')
{
  const { FAMILY_CASES, runFamilyCase } = await import('./lib/family-claim-cases.mjs')
  const { readFamilySpecifics, familyMismatches, bandsOfAge, readFamilyOwnership } = await import('../src/lib/content-core/family-specifics')
  const { realCard } = await import('./lib/life-gate-fixtures.mjs')
  const { currentQualityContract, isCurrentQualityContract, QUALITY_CONTRACT_KEY } = await import('../src/lib/quality-contract')
  const { judgeDefectResolution, resolvableDefectProblem, auditFingerprintOf, DEFECT_RESOLUTION_KEY, DEFECT_RESOLUTION_RECORD_VERSION, DEFECT_RESOLVER } =
    await import('../src/lib/auto-ready-defect-resolution')
  const { digestOf } = await import('../src/lib/auto-ready-v2')
  const { SEMANTIC_AUDIT_CONTRACT_VERSION } = await import('../src/lib/auto-ready-semantic-audit')
  const { DRAFT_GATE_VERSION } = await import('../src/lib/content-core/draft-life-gates')

  // ── 한 의미: 숫자 나이 0~18 은 기존 나이대로, 성인은 추측하지 않는다 ──
  const table = Array.from({ length: 19 }, (_, n) => bandsOfAge(n))
  check('🔴 숫자 나이 0~18 전부 나이대로 읽힌다 · 어느 나이도 `성인` 이 아니다',
    table.every((b) => b !== null && b.length >= 1 && !b.includes('성인')), JSON.stringify(table))
  check('🔴 범위 밖(19살 이상 · 음수 · 소수)은 읽지 않는다 — 성인을 추측하지 않는다',
    bandsOfAge(19) === null && bandsOfAge(40) === null && bandsOfAge(-1) === null && bandsOfAge(2.5) === null
    && readFamilySpecifics('19살 아들').bands.length === 0)
  check('🟢 경계 나이는 이웃 나이대를 둘 다 허용한다(6~7 영유아|초등 · 12~13 초등|중고등 · 18 중고등|대학·취준)',
    sameSet(bandsOfAge(7)!, ['영유아', '초등']) && sameSet(bandsOfAge(12)!, ['초등', '중고등']) && sameSet(bandsOfAge(18)!, ['중고등', '대학·취준'])
    && sameSet(bandsOfAge(2)!, ['영유아']) && sameSet(bandsOfAge(10)!, ['초등']) && sameSet(bandsOfAge(15)!, ['중고등']))
  const P16 = realCard('P16')
  check('🔴 P16 정본 카드 = 자녀 2명 · 성인만', P16.childrenCount === 2 && P16.childrenAgeBands.join('|') === '성인')
  check('🔴 카드 대조(공유 판독) — P16 에게 "2살 아이" 는 어긋난다 · 영유아 카드에는 맞는다',
    familyMismatches(readFamilySpecifics('2살 아이 보험'), P16).length === 1
    && familyMismatches(readFamilySpecifics('2살 아이 보험'), { childrenCount: 1, childrenAgeBands: ['영유아'] }).length === 0)
  check('🟢 나이 차이 · 회상 · 19살 이상 · 개월 상한은 아이의 지금 나이가 아니다',
    readFamilySpecifics('두 아이가 2살 차이예요').bands.length === 0
    && readFamilySpecifics('아이 2살 때 보험 들었어요').bands.length === 0
    && readFamilySpecifics('아이 보험 3개월 전에 들었어요').bands.length === 0
    && readFamilySpecifics('아이가 100개월이에요').bands.length === 0)
  check('판독 — 개월 · 한글 수 · 수식형 · 서술형', readFamilySpecifics('아기 18개월').bands[0]?.band === '영유아'
    && readFamilySpecifics('두 살 된 딸').bands[0]?.band === '영유아'
    && readFamilySpecifics('2살 아이').bands[0]?.shape === 'attributive'
    && readFamilySpecifics('아이가 2살인데').bands[0]?.shape === 'predicative')
  check('판독 — 소유 표지: "아이 거니까" · "우리 아이" 는 자기 가족 증거, "아이돌 거니까" · "아이거기" 는 아니다',
    readFamilyOwnership('아이 거니까 제대로') !== null && readFamilyOwnership('우리 아이 보험') !== null
    && readFamilyOwnership('아이돌 거니까') === null && readFamilyOwnership('아이거기') === null)

  // ── 회귀 케이스 — 계획 변형(null · lifeFacts · noLife)마다 같은 답이어야 한다 ──
  const results = FAMILY_CASES.flatMap((c) => runFamilyCase(c).map((r) => ({ c, r })))
  for (const c of FAMILY_CASES) {
    const rs = results.filter((x) => x.c.id === c.id).map((x) => x.r)
    check(`${c.label} → ${c.want === 'hold' ? '확정 차단' : '통과'}`, rs.every((r) => r.got === r.want),
      rs.filter((r) => r.got !== r.want).map((r) => `${r.plan}:${r.got}(${r.codes.join('+')})`).join(' '))
  }

  // ── 🔴 결함 해소 경로 — v12 행은 현재 계약에서 legacy 가 되고, 재검증이 확정 차단하면 해소 기록이 지금 계약에 맞는다 ──
  const exact = FAMILY_CASES.find((c) => c.id === 'p16-exact')!
  const V12_MARK = { version: 'quality-v12', digest: '8ff1640313d552bd9da2ae7dabc69d25e67ec8d61c2b34315959ceec605828a3' }
  const current = currentQualityContract()
  check('🔴 v12 표식 행은 현재 품질 계약 행이 아니다 → legacy(결함 해소 대상이 될 수 있다)',
    !isCurrentQualityContract({ [QUALITY_CONTRACT_KEY]: V12_MARK }) && current.version === 'quality-v35' && current.digest !== V12_MARK.digest)
  const aud = {
    queueId: 'cmvfr8glb0001xm4r2n7abt2z', postId: 'cmvfvauqy0001xmui1bz7u95n', selectedAtN: 1, selectedTarget: 1,
    selectedAt: new Date('2026-10-20T00:30:00.000Z'), publishedTitleHash: digestOf(exact.title), publishedBodyHash: digestOf(exact.body),
    stampContractDigest: V12_MARK.digest, defect: 'yes', judgedAt: new Date('2026-10-20T01:00:00.000Z'),
    auditor: 'model:semantic-audit:runner', note: `[${SEMANTIC_AUDIT_CONTRACT_VERSION} outcome=measured binding=x] 결함`,
    auditContractVersion: 'auto-ready-audit-v1', auditModel: 'rule+model', auditPromptVersion: 'p+q',
  }
  const reverify = judgeDraftLife({
    title: exact.title, body: exact.body, card: P16, plan: { selfBasis: 'lifeFacts', warrants: [{ fact: 'children', evidenceText: '아이 보험' }] },
    context: { at: FIXTURE_NOW, source: null },
  })
  check(`🔴 🔴 **지금 게이트(${DRAFT_GATE_VERSION})가 결함 모양을 다시 돌려 확정 차단한다 — 재검증 failures ≥ 1**`, reverify.failures.some((f) => f.code === 'childLifeStageConflict'),
    reverify.failures.map((f) => f.code).join(','))
  const q = (entries: unknown[]) => ({
    id: aud.queueId, createdPostId: aud.postId, draftTitle: exact.title, draftBody: exact.body,
    gateResults: { [QUALITY_CONTRACT_KEY]: V12_MARK }, editDiff: { [DEFECT_RESOLUTION_KEY]: entries },
  })
  const record = {
    recordVersion: DEFECT_RESOLUTION_RECORD_VERSION, qualityContract: current,
    audit: { queueId: aud.queueId, postId: aud.postId, fingerprint: auditFingerprintOf(aud) },
    draft: { titleHash: digestOf(exact.title), bodyHash: digestOf(exact.body) },
    reverify: { gateVersion: DRAFT_GATE_VERSION, outcome: 'blocked' as const, failureCodes: reverify.failures.map((f) => f.code as string), reviewCodes: [], inputDigest: 'c'.repeat(64), artifactId: 'cbc406c2f0444364bf8aa139a3853366' },
    resolvedAt: '2026-10-20T02:00:00.000Z', resolvedBy: DEFECT_RESOLVER,
  }
  check('🔴 🔴 **공식 결함 모양(v12 표식 행) — 해소 전제를 만족한다(resolvableDefectProblem=null)**', resolvableDefectProblem(aud, q([])) === null,
    String(resolvableDefectProblem(aud, q([]))))
  check('🔴 🔴 **지금 게이트 재검증 결과로 쓴 해소 기록 → 지금 계약에서 해소(judgeDefectResolution)**', judgeDefectResolution(aud, q([record]), current).resolved,
    judgeDefectResolution(aud, q([record]), current).reason)
  check('🔴 기록 없이는 해소되지 않는다(수동 PASS 로 만들 수 없다) · 옛 v12 계약 기록도 해소하지 못한다',
    !judgeDefectResolution(aud, q([]), current).resolved
    && !judgeDefectResolution(aud, q([{ ...record, qualityContract: V12_MARK }]), current).resolved)

  // ── 🔴 변이 — 숫자 나이 해석을 빼거나 물음표 우회를 되살리면 이 회귀가 실패로 드러나는가(사본에서 실제로 돌린다) ──
  const { spawnSync } = await import('node:child_process')
  const mut = spawnSync(`${process.cwd()}/node_modules/.bin/tsx`, ['scripts/quality-v13-family-mutation.mts'], { encoding: 'utf8', timeout: 300_000 })
  const tail = mut.stdout.split('\n').filter((l) => l.includes('통과') || l.includes('FAIL')).join(' | ')
  check('🔴 🔴 **변이 하네스 — 숫자 나이 제거 · 물음표 우회 재도입 · 과차단 방지 장치 제거를 전부 실패로 드러낸다(문법·로드 오류는 세지 않음)**',
    mut.status === 0 && /통과 \d+ · 실패 0/.test(mut.stdout), tail || (mut.stderr ?? '').slice(0, 200))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
console.log('🔴 가짜 provider 검사다 — 실제 모델이 이 네 가지를 다시 쓰지 않는지는 운영 실측으로만 안다.\n')
if (fail > 0) process.exit(1)
