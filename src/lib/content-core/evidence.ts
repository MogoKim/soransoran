/**
 * SourceEvidencePacket — 🔴 **원문에서 들고 오는 것의 전부이자 상한**
 *
 * 🔴 **입력은 이미 마스킹된 title·body 다.** 여기서 마스킹하지 않는다 —
 *    마스킹 정본은 수집기(`maskSensitive`)이고, 두 곳에서 하면 한쪽이 낡는다.
 *
 * 🔴 **저장 상한은 기존 `bodyHead` 예산과 같은 300자다.** 늘리지 않는다.
 *    짧은 글은 흐름을 통째로 남기고, 긴 글은 겹치지 않는 머리·꼬리만 남긴다.
 *    잘라 낸 가운데는 **위치 비율로만** 남긴다 — 전문을 보관하지 않기 위해서다.
 *    (quality-v35 · FP2) 생성이 읽는 작업 묶음은 같은 함수를 `WORKING_SOURCE_CHARS` 예산으로 부른다 — 그 묶음은 저장하지 않는다.
 *
 * 🔴 **반응 신호(댓글·조회·신선도)는 여기 들어오지 않는다.** 그것은 어디에 먼저
 *    돈을 쓸지 정하는 값이지 이 글이 무슨 이야기인지와 무관하다.
 */

const S = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * 🔴 **보관 상수 하나 — 남의 글을 얼마나 남기나** (quality-v35 · 2026-12-05).
 *    얇은 행의 `bodyHead`(`BODY_HEAD_CHARS` · `CAFE_BODY_HEAD_CHARS`) · 판정 입력 상한(`BODY_HEAD_MAX`) ·
 *    산출물에 남는 근거 묶음(`EVIDENCE_CHAR_BUDGET`)이 전부 이 값을 읽는다. 이름은 겨냥하는 검사가 많아 그대로 두고 값의 출처만 하나다.
 *    🔴 「AI 가 원문을 얼마나 읽나」는 이 값이 아니다 — 그것은 `WORKING_SOURCE_CHARS` 다(보관과 작업을 가른다).
 */
export const RETAINED_SOURCE_CHARS = 300

/**
 * 🔴 **작업 묶음의 본문 예산** (quality-v35) — 계획 · 초안 · 검수 · 복제 검사가 읽는 원문 본문의 상한(원문 길이 p99 위).
 *    작업 본문(마스킹본 · 수집 뒤 6시간 · `scripts/lib/working-source.mts`)이 있을 때만 쓴다. 넘는 글은 머리+꼬리 논리가 그대로 자른다.
 *    🔴 저장하는 양이 아니다 — 산출물 · 큐 · DB 에는 `RETAINED_SOURCE_CHARS` 기록 묶음만 남는다.
 */
export const WORKING_SOURCE_CHARS = 1500

/** 🔴 이 산출물의 초안이 원문을 어디까지 읽었나 — `full` 은 작업 본문(전문) · `head` 는 저장된 머리(앞판 그대로) */
export type WorkingScope = 'full' | 'head'

/**
 * 🔴 **전문을 읽은 산출물을 저장된 머리로 다시 판정할 때 넘길 원래 길이** (quality-v35).
 *    캐시 채택(`pickV2`) · 결함 재검증은 저장된 300자 머리로 초안 게이트를 다시 건다. 그 머리를 「수집 때 잘린 원문」으로 읽으면
 *    (`isCutAtCollection`) 초안이 원문 뒤쪽에서 가져온 말을 「없는 결말을 지었다」(`truncatedSourceCompletion`)로 오판한다.
 *    `full` 이면 넘겨준 본문 길이를 원래 길이로 넘긴다 — 잘리지 않은 것으로 본다. `head` 면 지금 값 그대로다.
 */
export function gateBodyLengthOf(scope: WorkingScope | null | undefined, gateBody: string, bodyLength: number | null): number | null {
  return scope === 'full' ? S(gateBody).length : bodyLength
}

/**
 * 🔴 **제목을 포함한 저장 원문 총량의 상한**이다 (기존 bodyHead 예산과 같은 300자).
 *
 *    앞판은 본문만 세어서 **제목 100자 + 본문 300자 = 400자**가 조용히 통과했다.
 *    상한은 "우리가 원문에서 들고 있는 글자 수" 전체에 걸린다.
 */
export const EVIDENCE_CHAR_BUDGET = RETAINED_SOURCE_CHARS
/**
 * 🔴 **evidence-v2 (2026-10-13)** — 묶기 전에 수집기가 두 번 이어 붙인 본문을 걷어낸다(`collapseRepeatedBody`).
 *    옛 판은 같은 글이 두 번 든 300자를 다시 머리·꼬리로 잘라, 끝나지 않은 문장을 꼬리로 보냈다.
 * **evidence-v3** — 꼬리가 마무리를 보여 주는지를 `closesSentence` 로 본다. 끝맺는 말 뒤의 표정(`ㅠㅠ` · `~` · 이모지)은 걷는다.
 * **evidence-v4** (quality-v36 · 2026-12-06) — 사진 물음(`needsImage`)을 원천 사유에서 지웠다. 사진 없이 읽히는가는
 *    판정 한 곳(`micro-seed-auto-judge` v6)이 답한다 — 정규식 두 벌(원천 · 초안)이 같은 물음을 따로 묻던 것을 걷었다.
 */
export const EVIDENCE_PACKET_VERSION = 'evidence-v4'

/**
 * 🔴 **본문이 통째로 한 번 더 이어 붙은 것으로 볼 최소 길이** — 공백 뺀 글자 수.
 *    짧은 되풀이(`보고싶다 보고싶다`)는 사람이 쓴 강조일 수 있어 건드리지 않는다.
 */
export const REPEAT_MIN_CHARS = 20

/**
 * 🔴 **수집 상한에 닿았다고 볼 여유** — 수집기는 300자를 자른 뒤 끝 공백을 다듬는다.
 *    실측(2026-10-13 보조 Mac 3,124건): 상한에서 잘린 두 벌 본문의 길이는 296~300자였다.
 */
export const COLLECTION_TRIM_SLACK = 10

/**
 * 본문이 수집 때 잘렸는가 — 상한에 닿았고, 원래 길이(`bodyLength` · 수집기가 자르기 전)를 알면 그것이 남긴 본문보다 길다.
 * 원래 길이를 모르면(`null`) 상한에 닿았는지만 본다.
 * 🔴 잘림을 묻는 자리는 전부 이 함수를 쓴다. 상한에 닿지 않았거나 원래 길이만큼 다 남은 글의 끝은 글쓴이가 끝낸 자리다.
 */
export function isCutAtCollection(body: string, originalLength: number | null = null): boolean {
  const n = body.trim().length
  if (n <= EVIDENCE_CHAR_BUDGET - COLLECTION_TRIM_SLACK) return false
  return originalLength === null || !(originalLength > 0) || originalLength > n
}

/**
 * 🔴 **수집기가 본문을 두 번 이어 붙였으면 앞의 한 벌만 남긴다** (2026-10-13 의미 손실 감사).
 *
 *    네이버 카페 본문 선택자는 감싸는 칸과 안쪽 칸을 함께 잡는다. 둘의 글자를 이으면 같은 글이
 *    두 번 든다 — 보조 Mac 수집 본문 386건 중 227건, 9/7 첫 수집부터 같은 비율이다.
 *    수집 상한(300자) 안에서 두 번째 벌은 첫 벌의 **앞부분**으로 잘린다.
 *    그 300자를 다시 머리·꼬리로 자르면 꼬리는 원문의 끝이 아니라 **두 번째 벌의 중간**이다 —
 *    생성은 끝나지 않은 문장을 마무리로 읽고, 검수는 그 잘린 문장이 초안에서 "사라졌다" 고 적었다.
 *
 * 🔴 **구조로만 판정한다** — 낱말 사전이 아니다. 공백·줄바꿈만 지우고 견줘, 둘 중 하나일 때만 걷어낸다:
 *    · 본문이 **같은 글 두 벌**이다
 *    · 두 번째 벌이 첫 벌의 첫머리와 글자 그대로 같고, 본문이 **수집 상한에 닿아** 거기서 잘렸다
 *    글 끝에 첫 줄을 다시 쓴 짧은 글 · 가운데 한 줄 되풀이 · 뒤가 달라지는 글 · `REPEAT_MIN_CHARS` 미만은 그대로 둔다.
 * 🔴 원문을 고치지 않는다 — 남기는 것은 수집된 첫 벌의 글자 그대로다.
 * 🔴 (quality-v35) 「상한에 닿아 잘렸다」도 `isCutAtCollection(본문, 원래 길이)` 하나로 본다. 원래 길이를 모르면(`null`) 앞판 그대로
 *    상한에 닿았는지만 본다. 전문(원래 길이 = 본문 길이)은 잘리지 않았으므로 끝 줄이 첫 줄을 되풀이해도 그 끝을 걷지 않는다.
 */
export function collapseRepeatedBody(body: string, originalLength: number | null = null): { text: string; collapsed: boolean } {
  const t = body.trim()
  const flat = t.replace(/\s+/g, '')
  const keep = { text: t, collapsed: false }
  if (flat.length < REPEAT_MIN_CHARS * 2) return keep
  // 🔴 수집 상한은 근거 예산과 같은 300자다(`bodyHead`) — 두 값이 같은지는 생성 손실 검사가 본다
  const cutAtCollection = isCutAtCollection(t, originalLength)
  const key = flat.slice(0, REPEAT_MIN_CHARS)
  for (let at = flat.indexOf(key, REPEAT_MIN_CHARS); at > 0; at = flat.indexOf(key, at + 1)) {
    const first = flat.slice(0, at)
    const rest = flat.slice(at)
    // 🔴 `rest` 는 `key` 로 시작하므로 이미 `REPEAT_MIN_CHARS` 이상이다
    if (rest !== first && !(cutAtCollection && first.startsWith(rest))) continue
    // 🔴 공백 뺀 위치 `at` → 원문 위치. 공백이 아닌 글자를 그만큼 센 자리에서 자른다
    let seen = 0
    let cut = 0
    while (cut < t.length && seen < at) {
      if (!/\s/.test(t[cut]!)) seen += 1
      cut += 1
    }
    return { text: t.slice(0, cut).trim(), collapsed: true }
  }
  return keep
}

/**
 * 🔴 가운데를 이만큼 넘게 버렸는데 꼬리가 마무리를 보여 주지 못하면
 *    **무슨 이야기인지 확인하지 못한 것**이다. 지어내지 않고 insufficient 로 둔다.
 */
export const OMITTED_CORE_RATIO = 0.5

export type EvidenceSpanKind = 'title' | 'head' | 'tail'

export type EvidenceSpan = {
  kind: EvidenceSpanKind
  text: string
  /** 원문 본문에서의 위치 — 0~1. 🔴 전문을 담지 않으므로 비율로만 남긴다 */
  fromRatio: number
  toRatio: number
}

export type ContextSufficiency = 'sufficient' | 'insufficient'

export type InsufficientReason =
  | 'emptyBody'
  | 'needsLink'
  | 'needsPriorThread'
  | 'middleUnverified'

export const INSUFFICIENT_REASON_LABEL: Readonly<Record<InsufficientReason, string>> = {
  emptyBody: '본문이 없다',
  needsLink: '링크를 열어야 알 수 있다',
  needsPriorThread: '앞 글·앞 대화를 알아야 이어진다',
  middleUnverified: '가운데를 확인하지 못했고 꼬리도 마무리를 보여 주지 않는다',
}

export type SourceEvidencePacket = {
  sourceArticleId: string
  title: string
  spans: EvidenceSpan[]
  /** 실제로 담은 본문 글자 수 (제목 제외) */
  bodyEvidenceChars: number
  /** 🔴 **제목까지 합친 저장 원문 총량** — 예산이 걸리는 값은 이것이다 */
  totalEvidenceChars: number
  /** 마스킹된 원문 본문의 길이 — 🔴 길이만이다. 본문을 담지 않는다 */
  bodyLength: number
  truncated: boolean
  /** 버린 가운데의 비율 */
  omittedRatio: number
  contextSufficiency: ContextSufficiency
  insufficientReasons: InsufficientReason[]
  packetVersion: string
}

/**
 * 🔴 **외부 자료 없이는 수행할 수 없음이 명백할 때만** 막는다 — 링크를 열어야 · 앞 글을 알아야 하는 글.
 *
 * 🔴 **애매한 의존은 여기서 막지 않는다.** 소재 판정(`coreMoment` 가 안 나오면 HOLD)과
 *    Content Core 의미 검수가 맡는다. deterministic 은 확정 가능한 것만 본다.
 * 🔴 (evidence-v4 · quality-v36) 사진 · 영상 물음은 여기서 묻지 않는다 — 판정 한 곳(`micro-seed-auto-judge` v6)이 답한다.
 *    앞판은 같은 사전(`VISUAL` · `ASK_TO_SEE_RE`)으로 원천(`needsImage`)과 초안(`readMediaDependency`)을 따로 물었다.
 */
const NEEDS_LINK_RE = /\[링크\][^.!?\n]{0,12}?(?:보시고|보세요|확인|참고)|링크\s*(?:참고|참조|보세요|확인)|여기\s*클릭/
/** 🔴 앞 글을 **명시적으로 가리킬 때만** — `이어서` 같은 흔한 말은 세지 않는다 */
const NEEDS_PRIOR_RE = /지난\s*(?:글|번\s*글)|앞\s*글|이전\s*글|전에\s*쓴\s*글|앞\s*글에\s*이어/

const CLOSING_RE = /[?？]|(?:요|다|죠|네요|까요|세요|군요|네|음)\s*$/
/**
 * 문장 끝에 붙는 장식 — 우는 자모(`ㅠㅠ` · `T`) · 웃는 자모(`ㅎㅎ`) · 물결 · 문장부호 · 이모지.
 * 뜻을 끝맺는 말이 아니라 그 뒤에 얹는 표정이다.
 */
const TAIL_DECORATION_RE = /[\sㄱ-ㅎㅏ-ㅣTt~^*;:()<>'"`,._=+\-|/\\!…♡♥★☆♪\p{Extended_Pictographic}‍️]+$/u

/**
 * 마무리를 보여 주는가 — 물음표 · 종결 어미 중 하나라도. 끝의 장식은 걷고 본다.
 * 🔴 "끝맺었는가"를 묻는 자리(근거 묶음의 꼬리 · 초안 게이트의 잘린 원문)는 전부 이 판정 하나다.
 */
export function closesSentence(text: string): boolean {
  return CLOSING_RE.test(text.replace(TAIL_DECORATION_RE, ''))
}

/** 공백 하나만으로 문장 끝으로 보는 낱말 끝 — 두 글자 이상이고 `요` · `죠` · `니다` 로 끝난다 */
const WORD_CLOSING_RE = /[가-힣](?:요|죠|니다)$/

/**
 * 🔴 **수집 때 잘린 본문은 마지막으로 끝맺은 자리까지만 남긴다** (2026-11-22 — 초안이 "말을 꺼냈더니" 로 끝난 채 공개됐다).
 *    수집기는 앞 300자만 남긴다(`bodyHead`). 잘린 조각을 받은 생성은 "원문이 끝나는 곳에서 끝냅니다" 를 따라 그 자리에서 멈췄다.
 *    근거 묶음을 만들기 **전에** 자른다 — 계획 · 생성 · 검수는 끊긴 조각을 보지 않고, 꼴(`sourceFormOf`)도 자른 본문으로 잰다.
 *    · 잘렸는가는 `isCutAtCollection(본문, 원래 길이)` 하나로 본다. 잘리지 않은 본문은 한 글자도 바꾸지 않는다
 *    · 두 벌 이어 붙은 본문은 앞 벌이 온전한 글이다 — 그대로 둔다(근거 묶음이 걷는다)
 *    · 끝맺은 자리 = 줄바꿈 · 문장부호 앞에서 `closesSentence` 인 낱말, 또는 공백 앞 낱말이 `요` · `죠` · `니다` 로 끝난 곳.
 *      `다` · `네` · `음` 끝은 문장 안에도 흔해(`다 먹고` · `네 번` · `처음`) 공백만으로는 끝으로 보지 않는다
 *    · 본문의 마지막 조각은 잘린 자리다 — 끝맺어 보여도 쓰지 않는다(낱말 가운데서 잘렸을 수 있다)
 *    · 끝맺은 자리가 하나도 없으면 그대로 둔다 — 초안 게이트 `truncatedSourceCompletion` 이 그 본문만 본다
 *    🔴 저장 원문(300자)을 늘리지 않는다 — 그 안에서 줄이기만 한다.
 */
export function closedCutBody(body: string, originalLength: number | null): string {
  const t = S(body)
  if (!isCutAtCollection(t, originalLength) || collapseRepeatedBody(t, originalLength).collapsed) return t
  let end = 0
  for (const m of t.matchAll(/\s+/g)) {
    const at = m.index ?? 0
    const word = t.slice(0, at).match(/\S+$/)?.[0] ?? ''
    const bare = word.replace(TAIL_DECORATION_RE, '')
    const marked = m[0].includes('\n') || /[.!?？。…]/.test(word.slice(bare.length)) || /[?？]$/.test(bare)
    if ((marked && closesSentence(word)) || WORD_CLOSING_RE.test(bare)) end = at
  }
  return end > 0 ? t.slice(0, end).trim() : t
}

/**
 * 🔴 **머리와 꼬리를 겹치지 않게 자른다.**
 *    짧은 글은 머리 하나로 통째로 남는다 — 억지로 둘로 나누지 않는다.
 */
export function buildEvidencePacket(input: {
  sourceArticleId: string
  /** 🔴 이미 마스킹된 제목 */
  title: string
  /** 🔴 이미 마스킹된 본문 */
  maskedBody: string
  budget?: number
  /** 🔴 (quality-v35) 수집기가 자르기 전 길이 — 두 벌 걷기의 「상한에서 잘렸다」를 이것으로 본다. 모르면 `null` · 생략(앞판 그대로) */
  originalLength?: number | null
}): SourceEvidencePacket {
  const budget = input.budget ?? EVIDENCE_CHAR_BUDGET
  const title = S(input.title)
  // 🔴 (evidence-v2) 자르기 **전에** 이어 붙은 두 번째 벌을 걷어낸다 — 길이·머리·꼬리가 전부 한 벌 기준이다
  const body = collapseRepeatedBody(S(input.maskedBody), input.originalLength ?? null).text
  const spans: EvidenceSpan[] = []
  if (title !== '') spans.push({ kind: 'title', text: title, fromRatio: 0, toRatio: 0 })

  const whole = `${title}\n${body}`
  const reasons: InsufficientReason[] = []
  if (body === '') reasons.push('emptyBody')
  if (NEEDS_LINK_RE.test(whole)) reasons.push('needsLink')
  if (NEEDS_PRIOR_RE.test(whole)) reasons.push('needsPriorThread')

  const len = body.length
  // 🔴 **제목이 먼저 예산을 쓴다.** 남은 만큼만 본문에서 들고 온다
  const bodyBudget = Math.max(0, budget - title.length)
  let omitted = 0
  if (len > 0 && len <= bodyBudget) {
    // 🔴 짧은 글 — 흐름을 통째로 남긴다
    spans.push({ kind: 'head', text: body, fromRatio: 0, toRatio: 1 })
  } else if (len > bodyBudget) {
    /**
     * 🔴 머리를 넉넉히, 꼬리를 짧게 — 사람이 쓴 글은 **마무리에 묻는 말**이 온다.
     *    그래서 꼬리를 버리면 참여 지점이 통째로 사라진다.
     */
    const tailChars = Math.min(Math.floor(bodyBudget * 0.4), len)
    const headChars = bodyBudget - tailChars
    const head = body.slice(0, headChars)
    const tail = body.slice(len - tailChars)
    spans.push({ kind: 'head', text: head, fromRatio: 0, toRatio: headChars / len })
    spans.push({ kind: 'tail', text: tail, fromRatio: (len - tailChars) / len, toRatio: 1 })
    omitted = (len - headChars - tailChars) / len
    /**
     * 🔴 가운데를 절반 넘게 버렸는데 꼬리가 마무리를 보여 주지 않으면
     *    무슨 이야기인지 **확인하지 못한 것**이다.
     */
    if (omitted > OMITTED_CORE_RATIO && !closesSentence(tail)) reasons.push('middleUnverified')
  }

  const bodyEvidenceChars = spans
    .filter((s) => s.kind !== 'title')
    .reduce((n, s) => n + s.text.length, 0)

  return {
    sourceArticleId: S(input.sourceArticleId),
    title,
    spans,
    bodyEvidenceChars,
    totalEvidenceChars: bodyEvidenceChars + title.length,
    bodyLength: len,
    truncated: len > bodyBudget,
    omittedRatio: omitted,
    contextSufficiency: reasons.length > 0 ? 'insufficient' : 'sufficient',
    insufficientReasons: [...new Set(reasons)],
    packetVersion: EVIDENCE_PACKET_VERSION,
  }
}

/** 근거로 담은 글 전체 — 🔴 대조 검사가 "원문에 있던 말인가" 를 이걸로 본다 */
export function evidenceText(p: SourceEvidencePacket): string {
  return p.spans.map((s) => s.text).join('\n')
}

/** 🔴 예산을 넘겼는가 — 러너가 저장 전에 스스로 본다 */
export function violatesEvidenceBudget(p: SourceEvidencePacket, budget = EVIDENCE_CHAR_BUDGET): string[] {
  const bad: string[] = []
  // 🔴 제목까지 합친 총량이 예산이다 — 앞판은 본문만 세어 제목이 공짜였다
  if (p.totalEvidenceChars > budget) {
    bad.push(`저장 원문 총량 ${p.totalEvidenceChars}자 (제목 ${p.title.length} + 본문 ${p.bodyEvidenceChars}) — 예산 ${budget}자를 넘었다`)
  }
  const head = p.spans.find((s) => s.kind === 'head')
  const tail = p.spans.find((s) => s.kind === 'tail')
  if (head !== undefined && tail !== undefined && head.toRatio > tail.fromRatio) {
    bad.push('머리와 꼬리가 겹친다')
  }
  return bad
}
