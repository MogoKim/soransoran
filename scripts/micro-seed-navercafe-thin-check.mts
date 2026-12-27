/**
 * 네이버 카페 얇은 저장 fixture (§4-AV)
 *
 * 🔴 네트워크 0 · LLM 0 · DB 0 · 파일 write 0.
 */

import { readFileSync } from 'node:fs'

import {
  SKIP_LABEL, CAFE_BODY_HEAD_CHARS, planCafeThin, keepAfterClassify, outPathOf,
  isNaverCafeRow, statsOf, verifyThinRun, dedupKeyOf, uniqueSourceCount, sourceTimesOf, type CafeRow,
} from '../src/lib/micro-seed-navercafe-thin'
import { THIN_COLUMNS, FORBIDDEN_COLUMNS, toThinRow, violatesStorage } from '../src/lib/micro-seed-82cook-thin'
import { RETAINED_SOURCE_CHARS } from '../src/lib/content-core/evidence'
import { BODY_HEAD_CHARS } from './lib/micro-seed-raw-originality.mjs'
import { classifyDetail } from './lib/micro-seed-detail-classify.mjs'

let pass = 0
let failN = 0
const check = (name: string, ok: boolean): void => {
  if (ok) { pass += 1 } else { failN += 1; console.log(`  🔴 FAIL  ${name}`) }
}

const row = (over: Partial<CafeRow> = {}): CafeRow => ({
  sourceArticleId: '447520', sourceSite: 'navercafe:remonterrace',
  sourceUrl: 'https://cafe.naver.com/x/447520', originalTitle: '오늘 저녁 뭐 드세요',
  rawBody: '가',  // 🔴 fixture 는 길이만 본다. 실제 본문을 넣지 않는다
  sourceCommentCount: 7, sourceBoardName: '자유게시판',
  ...over,
})
const NONE = new Set<string>()

console.log('\n══ 네이버 카페 얇은 저장 fixture ══\n')

// ── ① 소스 판별 ──
check('🟢 navercafe: 접두를 알아본다', isNaverCafeRow(row()))
check('🔴 82cook 행은 이 레인이 아니다', !isNaverCafeRow(row({ sourceSite: '82cook' })))
check('🔴 빈 sourceSite 는 받지 않는다', !isNaverCafeRow(row({ sourceSite: '' })))

// ── ② 계획 ──
check('🟢 정상 행은 대상이다', planCafeThin({ rows: [row()], seen: NONE }).targets.length === 1)
check('🔴 id 가 없으면 뺀다', (() => {
  const p = planCafeThin({ rows: [row({ sourceArticleId: '' })], seen: NONE })
  return p.targets.length === 0 && p.skipped[0].code === 'NO_ID'
})())
check('🔴 본문이 비면 뺀다 — 목록 행(.list.jsonl)이 섞여 들어온 경우다', (() => {
  const p = planCafeThin({ rows: [row({ rawBody: '' })], seen: NONE })
  return p.skipped[0].code === 'NO_BODY'
})())
check('🔴 82cook 행이 섞이면 뺀다', (() => {
  const p = planCafeThin({ rows: [row({ sourceSite: '82cook' })], seen: NONE })
  return p.skipped[0].code === 'NOT_NAVERCAFE'
})())
check('🔴 이미 얇게 저장한 것은 다시 하지 않는다 — 재탕 방지', (() => {
  // 🔴 키는 sourceSite 까지 붙인 것이다. id 만 담으면 막히지 않는다(그게 정상이다)
  const p = planCafeThin({
    rows: [row()], seen: new Set([dedupKeyOf('navercafe:remonterrace', '447520')]),
  })
  return p.targets.length === 0 && p.skipped[0].code === 'ALREADY'
})())
check('🔴 id 만 담은 옛 키로는 막히지 않는다 — 정본 키를 쓰지 않으면 여기서 드러난다',
  planCafeThin({ rows: [row()], seen: new Set(['447520']) }).targets.length === 1)
check('🔴 제목이 안전 기준에 걸리면 가져오지 않는다', (() => {
  const p = planCafeThin({
    rows: [row()], seen: NONE,
    judge: { isBlocked: () => true },
  })
  return p.skipped[0].code === 'TITLE_SAFETY'
})())
check('🟢 순서가 결정적이다 — 같은 입력이면 같은 것을 고른다', (() => {
  const rows = [row({ sourceArticleId: 'c' }), row({ sourceArticleId: 'a' }), row({ sourceArticleId: 'b' })]
  const p = planCafeThin({ rows, seen: NONE })
  return p.targets.map((r) => String(r.sourceArticleId)).join('') === 'abc'
})())
check('🟢 cap 을 지킨다', planCafeThin({
  rows: [row({ sourceArticleId: 'a' }), row({ sourceArticleId: 'b' })], seen: NONE, cap: 1,
}).targets.length === 1)

// ── ③ 분류 후 채택 ──
check('🟢 seedOriginality 는 저장한다',
  keepAfterClassify({ axis: 'seedOriginality', safetyVerdict: 'pass' }).keep)
check('🔴 drop 은 파일에 남기지 않는다', (() => {
  const k = keepAfterClassify({ axis: 'drop', safetyVerdict: 'pass' })
  return !k.keep && k.code === 'DROP'
})())
check('🔴 hardExclude 는 축과 무관하게 남기지 않는다', (() => {
  const k = keepAfterClassify({ axis: 'seedOriginality', safetyVerdict: 'hardExclude' })
  return !k.keep && k.code === 'HARD_EXCLUDE'
})())

// ── ④ 저장 계약 — 🔴 전문이 나가지 않는다 ──
const mkRow = (body: string): Record<string, unknown> => toThinRow({
  id: '447520', url: 'https://cafe.naver.com/x/447520', title: '제목',
  commentCount: 7, maskedBody: body, bodyHeadChars: CAFE_BODY_HEAD_CHARS,
  axis: 'seedOriginality', safetyVerdict: 'pass', safetyReasons: [],
  reason: '', runId: 'R', fetchedAt: '2026-09-07T00:00:00.000Z',
  sourceSite: 'navercafe:remonterrace',
}) as unknown as Record<string, unknown>

check('🔴 sourceSite 가 navercafe 로 남는다 — 82cook 으로 둔갑하지 않는다',
  mkRow('가').sourceSite === 'navercafe:remonterrace')
check('🔴 기본값은 82cook 이다 — 기존 호출부가 바뀌지 않는다', (() => {
  const r = toThinRow({
    id: '1', url: '', title: 't', commentCount: 0, maskedBody: '가',
    bodyHeadChars: 300, axis: 'a', safetyVerdict: 'pass', safetyReasons: [],
    reason: '', runId: 'R', fetchedAt: '',
  })
  return r.sourceSite === '82cook'
})())
check('🔴 bodyHead 가 300자를 넘지 않는다', (() => {
  const long = '가'.repeat(5000)
  const r = mkRow(long)
  return String(r.bodyHead).length === CAFE_BODY_HEAD_CHARS
})())
check('🔴 bodyLength 는 자르기 전 길이다 — 얼마나 긴 글이었는지는 판단에 쓰인다', (() => {
  const r = mkRow('가'.repeat(5000))
  return r.bodyLength === 5000
})())
check('🔴 전문 컬럼이 하나도 없다', (() => {
  const r = mkRow('가'.repeat(1000))
  return FORBIDDEN_COLUMNS.every((k) => !(k in r))
})())
check('🔴 rawBody 가 결과에 남지 않는다 — 수집물의 그 키가 새어나가면 안 된다',
  !('rawBody' in mkRow('가')))
check('🔴 계약에 없는 컬럼이 없다', (() => {
  const r = mkRow('가')
  return Object.keys(r).every((k) => THIN_COLUMNS.includes(k))
})())
check('🟢 저장 직전 관문을 통과한다', violatesStorage(mkRow('가'.repeat(400)), CAFE_BODY_HEAD_CHARS).length === 0)
check('🔴 전문을 끼워 넣으면 관문이 잡는다', (() => {
  const r = { ...mkRow('가'), rawBody: '전문' }
  return violatesStorage(r, CAFE_BODY_HEAD_CHARS).length > 0
})())

// ── ⑤ 본문 길이 계약이 82cook 과 같다 ──
// 🔴 (quality-v35) 둘 다 보관 상수 하나(`RETAINED_SOURCE_CHARS`)를 읽는다 — 값과 출처를 함께 본다
check('🔴 CAFE_BODY_HEAD_CHARS 가 정본과 같다 — 한쪽만 늘어나면 여기서 걸린다', (() => {
  const src = readFileSync('scripts/lib/micro-seed-raw-originality.mts', 'utf-8')
  const lib = readFileSync('src/lib/micro-seed-navercafe-thin.ts', 'utf-8')
  return BODY_HEAD_CHARS === CAFE_BODY_HEAD_CHARS && CAFE_BODY_HEAD_CHARS === RETAINED_SOURCE_CHARS
    && /export const BODY_HEAD_CHARS = RETAINED_SOURCE_CHARS\b/.test(src)
    && /export const CAFE_BODY_HEAD_CHARS = RETAINED_SOURCE_CHARS\b/.test(lib)
})())

// ── ⑥ 산출 경로 — 기존 adapt 가 집는 접미여야 한다 ──
check('🔴 산출물이 .thin-detail.jsonl 이다 — 아니면 82cook-thin-adapt 가 집지 않는다',
  outPathOf('.microseed-data', 'wgang', 'R1').endsWith('.thin-detail.jsonl'))
check('🔴 산출물이 .microseed-data 아래다',
  outPathOf('.microseed-data', 'wgang', 'R1').startsWith('.microseed-data/'))
check('🟢 카페별로 파일이 갈린다', (() => (
  outPathOf('.', 'wgang', 'R') !== outPathOf('.', 'remonterrace', 'R')
))())

// ── ⑦ 정합 ──
check('🟢 네트워크 0 · DB 0 이면 통과',
  verifyThinRun({ planned: 5, written: 4, networkRequests: 0, dbWrites: 0 }).ok)
check('🔴 네트워크 요청이 있으면 잡는다 — 이 레인은 파일만 읽는다', (() => {
  const v = verifyThinRun({ planned: 5, written: 4, networkRequests: 1, dbWrites: 0 })
  return !v.ok && v.problems.some((p) => p.includes('네트워크'))
})())
check('🔴 DB write 가 있으면 잡는다 — 적재는 importer 의 일이다', (() => {
  const v = verifyThinRun({ planned: 5, written: 4, networkRequests: 0, dbWrites: 1 })
  return !v.ok && v.problems.some((p) => p.includes('DB'))
})())
check('🔴 계획보다 많이 쓰면 잡는다',
  !verifyThinRun({ planned: 2, written: 3, networkRequests: 0, dbWrites: 0 }).ok)
check('🟢 축별 집계가 맞는다', (() => {
  const st = statsOf([{ axis: 'seedOriginality' }, { axis: 'seedOriginality' }, { axis: 'hold' }])
  return st.total === 3 && st.byAxis.seedOriginality === 2 && st.byAxis.hold === 1
})())

// ══════════════════════════════════════════════════════════════════
// 🔴 소스까지 붙인 중복 키 — id 단독으로 막으면 다른 카페의 글이 유실된다
// ══════════════════════════════════════════════════════════════════
const R = 'navercafe:remonterrace'
const W = 'navercafe:wgang'
const E = '82cook'

check('🟢 키가 sourceSite 와 articleId 를 함께 담는다', dedupKeyOf(R, '447520') === `${R}|447520`)
check('🔴 소스가 다르면 키가 다르다', dedupKeyOf(R, '447520') !== dedupKeyOf(W, '447520'))
check('🔴 82cook 과 카페도 키가 다르다', dedupKeyOf(E, '447520') !== dedupKeyOf(R, '447520'))
check('🟢 같은 소스·같은 번호면 같은 키다', dedupKeyOf(R, '447520') === dedupKeyOf(R, '447520'))

check('🔴 [충돌] 82cook 447520 을 먹었어도 remonterrace 447520 은 막히지 않는다', (() => {
  const seen = new Set([dedupKeyOf(E, '447520')])
  const p = planCafeThin({ rows: [row({ sourceSite: R, sourceArticleId: '447520' })], seen })
  return p.targets.length === 1
})())
check('🔴 [충돌] remonterrace 447520 을 먹었어도 wgang 447520 은 막히지 않는다', (() => {
  const seen = new Set([dedupKeyOf(R, '447520')])
  const p = planCafeThin({ rows: [row({ sourceSite: W, sourceArticleId: '447520' })], seen })
  return p.targets.length === 1
})())
check('🔴 [충돌] 세 소스에 같은 번호가 있어도 셋 다 살아남는다', (() => {
  const rows = [
    row({ sourceSite: R, sourceArticleId: '447520' }),
    row({ sourceSite: W, sourceArticleId: '447520' }),
  ]
  const p = planCafeThin({ rows, seen: new Set([dedupKeyOf(E, '447520')]) })
  return p.targets.length === 2
})())
check('🟢 같은 sourceSite+articleId 만 중복으로 막는다', (() => {
  const seen = new Set([dedupKeyOf(R, '447520')])
  const p = planCafeThin({ rows: [row({ sourceSite: R, sourceArticleId: '447520' })], seen })
  return p.targets.length === 0 && p.skipped[0].code === 'ALREADY'
})())

// ── 두 카페가 각각 통과한다 (wgang 은 fixture 실증) ──
for (const [cafe, site] of [['remonterrace', R], ['wgang', W]] as const) {
  check(`🟢 [${cafe}] 행을 알아본다`, isNaverCafeRow(row({ sourceSite: site })))
  check(`🟢 [${cafe}] 대상이 된다`,
    planCafeThin({ rows: [row({ sourceSite: site })], seen: NONE }).targets.length === 1)
  check(`🟢 [${cafe}] 얇은 행의 sourceSite 가 그대로 남는다`, (() => {
    const r = toThinRow({
      id: '1', url: '', title: 't', commentCount: 0, maskedBody: '가',
      bodyHeadChars: CAFE_BODY_HEAD_CHARS, axis: 'seedOriginality', safetyVerdict: 'pass',
      safetyReasons: [], reason: '', runId: 'R', fetchedAt: '', sourceSite: site,
    })
    return r.sourceSite === site
  })())
  check(`🟢 [${cafe}] 산출 경로가 카페 이름을 담는다`,
    outPathOf('.microseed-data', cafe, 'R1').includes(cafe))
}

// ══════════════════════════════════════════════════════════════════
// 🔴 수집기 자체가 전문을 디스크에 남기지 않는다 (§4-AV ②)
// ══════════════════════════════════════════════════════════════════
{
  const collector = ((): string => {
    const raw = readFileSync('scripts/micro-seed-collect-navercafe.mts', 'utf-8')
    return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  })()
  // 🔴 전문 상세 JSONL 경로는 지웠다(2026-11-19) — 수집기는 언제나 얇은 행만 쓴다
  check('🔴 전문 JSONL 을 쓰는 길이 없다 — 지우는 것이 아니라 쓰지 않는다',
    !/writeJsonl\(OUT, collected\)/.test(collector) && !/--thin/.test(collector.replace(/^\s*(\*|\/\/).*$/gm, ''))
    && /if \(collected\.length > 0\) \{/.test(collector))
  check('🔴 --thin 경로가 마스킹 → 자르기 순서를 지킨다', (() => {
    const i = collector.indexOf('maskSensitive')
    const j = collector.indexOf('bodyHeadChars: BODY_HEAD_CHARS')
    return i !== -1 && j !== -1 && i < j
  })())
  check('🔴 --thin 경로도 저장 직전 관문을 지난다', /violatesStorage\(row, BODY_HEAD_CHARS\)/.test(collector))
  check('🔴 --thin 경로가 drop·hardExclude 를 저장하지 않는다', /keepAfterClassify/.test(collector))
  // 🔴 파일 write 가 루프 밖 한 곳뿐이어야 crash 시 전문이 남지 않는다
  check('🔴 수집 루프 안에서 파일을 쓰지 않는다 — crash 해도 전문 파일이 생기지 않는 근거다', (() => {
    const loop = /for \(const \[idx, id\] of plan\.picked\.entries\(\)\) \{([\s\S]*?)\n    \}/.exec(collector)
    return loop !== null && !/writeJsonl|writeFileSync|appendFileSync/.test(loop[1])
  })())
}

// 🔴 실제 산출물 — 신규 thin 파일에 전문 키가 하나도 없어야 한다
{
  const { existsSync: ex, readdirSync: rd } = await import('node:fs')
  const DIR = '.microseed-data'
  const files = ex(DIR)
    ? rd(DIR).filter((f) => /^navercafe-thin-.*\.thin-detail\.jsonl$/.test(f))
    : []
  const FORBIDDEN = ['rawBody', 'body', 'content', 'html', 'rawHtml', 'text']
  let bad = 0
  let rows = 0
  for (const f of files) {
    for (const line of readFileSync(`${DIR}/${f}`, 'utf-8').split('\n')) {
      if (line.trim() === '') continue
      rows += 1
      const r = JSON.parse(line) as Record<string, unknown>
      if (FORBIDDEN.some((k) => k in r)) bad += 1
      if (String(r.bodyHead ?? '').length > CAFE_BODY_HEAD_CHARS) bad += 1
    }
  }
  check(`🔴 [실파일] navercafe thin ${rows}행에 전문 키 0 · bodyHead 초과 0`, bad === 0)
}

// ── ⑧ 러너가 넘지 말아야 할 선 ──
const code = ((): string => {
  const raw = readFileSync('scripts/micro-seed-navercafe-thin.mts', 'utf-8')
  // 🔴 주석을 지우고 본다 — 설명 문구가 자기 자신을 잡는 일이 반복됐다
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
})()
check('🔴 네트워크로 나가지 않는다', !/\bfetch\(|https?:\/\/|playwright|chromium/i.test(code))
check('🔴 DB 를 건드리지 않는다', !/PrismaClient|prisma\./.test(code))
check('🔴 Sheet 로 보내지 않는다 — 네이버 원문이 시트로 가면 되돌릴 수 없다',
  !/sheets|googleapis|appendRow|SHEET_ID/i.test(code))
check('🔴 발행하지 않는다', !/\bpost\.(create|update)|publish|persona/i.test(code))
/**
 * 🔴 조립 정본이 `thinRowFromCollected` 로 바뀌었다 (2026-09-17) — 성질은 그대로다.
 *    러너가 스스로 분류·조립을 만들지 않는다는 것을 본다.
 */
check('🔴 판정·분류를 새로 만들지 않는다 — 기존 함수를 쓴다',
  /classifyDetail/.test(code) && /thinRowFromCollected/.test(code)
  && !/function classify/.test(code) && !/(await\s+)?toThinRow\s*\(/.test(code))
/**
 * 🔴 러너가 부르는 분류는 **길이로 가르지 않는다** — 짧은 글도 긴 사연도 글감이다.
 *    글자 수 기준이 되살아나면 짧은 글이 수집 단계에서 조용히 사라진다.
 *    (러너와 같은 모양으로 부른다: 댓글 0 · 사진 0 · access ok)
 */
{
  const D = (title: string, body: string) => classifyDetail({
    title, body, comments: [], imageCount: 0, boardName: '자유게시판', qualityFlags: [], access: 'ok',
  })
  const short = D('전기세 얼마 나와요', '40만원 넘은거 실환가요 에어컨 거실만 트는데')
  const long = D('남편 때문에 답답해요', '남편이 서운하다고 해서 며칠째 답답합니다 '.repeat(20))
  check('🔴 100자 미만 글도 글감이다 — 길이로 버리지 않는다',
    short.measuredLength < 100 && short.axis === 'seedOriginality'
    && keepAfterClassify({ axis: String(short.axis), safetyVerdict: String(short.safety.verdict) }).keep)
  check('🔴 400자 넘는 사연도 같은 축이다 — 길이로 가르지 않는다',
    long.measuredLength >= 400 && long.axis === short.axis)
}
check('🔴 마스킹을 자르기 전에 한다', (() => {
  const i = code.indexOf('maskSensitive')
  const j = code.indexOf('bodyHeadChars: BODY_HEAD_CHARS')
  return i !== -1 && j !== -1 && i < j
})())
check('🔴 저장 직전 관문을 부른다', /violatesStorage/.test(code))
check('🔴 .microseed-data 밖으로 쓰지 않는다', /isInsideDataDir/.test(code))
check('🔴 기본 실행은 쓰지 않는다', /APPLY = argv\.includes\('--apply'\)/.test(code))
check('🔴 목록 파일(.list.jsonl)을 상세로 착각하지 않는다',
  /navercafe-\[a-z0-9\]\+-\[0-9-\]\+\\\.jsonl/.test(code) || /\.list\.jsonl/.test(code))

/**
 * 🔴 **"제외" 를 네 갈래로 나눈다** (2026-09-13).
 *
 *    관측(2026-09-11~12)에서 후보 1,479건 중 95건만 열렸고 나머지 1,384건이
 *    "제외" 로 보였다. 대부분은 버린 것이 아니라 **회차 상한 때문에 미룬 것**이었다.
 *    섞여 있으면 "왜 이렇게 많이 거르나" 라는 틀린 물음을 하게 된다.
 */
console.log('\n⑨ 🔴 제외를 네 갈래로 나눈다')
{
  const rows = [
    row({ sourceArticleId: '1' }),
    row({ sourceArticleId: '2' }),
    row({ sourceArticleId: '3' }),
    row({ sourceArticleId: '4', rawBody: '' }),          // 🔴 안 가져옴
    row({ sourceArticleId: '5' }),                        // ⚪ 이미 읽음
  ]
  const p = planCafeThin({
    rows, cap: 2,
    seen: new Set([dedupKeyOf('navercafe:remonterrace', '5')]),
  })
  check('🟢 이번 회차 처리는 상한만큼이다', p.targets.length === 2)
  check('🟡 상한에 밀린 것은 **이월**이다 — 제외가 아니다', p.deferred.length === 1)
  check('⚪ 이미 읽은 것은 따로 센다', p.alreadyRead.length === 1 && p.alreadyRead[0]!.code === 'ALREADY')
  check('🔴 안 가져오는 것도 따로 센다', p.rejected.length === 1 && p.rejected[0]!.code === 'NO_BODY')
  check('🔴 이월은 skipped 에 들어가지 않는다 — 옛 이름으로 세도 부풀지 않는다',
    p.skipped.length === 2 && !p.skipped.some((x) => x.id === '3'))
  check('🔴 네 갈래의 합이 입력과 같다 — 조용히 사라지는 행이 없다',
    p.targets.length + p.deferred.length + p.alreadyRead.length + p.rejected.length === rows.length)
  check('🔴 이월된 것은 다음 회차에 다시 후보가 된다', (() => {
    const again = planCafeThin({ rows: p.deferred, seen: NONE, cap: 10 })
    return again.targets.length === 1
  })())
}

console.log('\n⑩ 🔴 후보 수를 고유 원천 수로 오해하지 않는다')
{
  // 같은 글이 페이지를 걸쳐 두 번 나오는 것은 흔하다 — 행 수는 원천 수가 아니다
  const dup = [row({ sourceArticleId: '9' }), row({ sourceArticleId: '9' }), row({ sourceArticleId: '8' })]
  check('🔴 행 3건이지만 고유 원천은 2건이다', dup.length === 3 && uniqueSourceCount(dup) === 2)
  check('🔴 같은 번호라도 카페가 다르면 다른 글이다',
    uniqueSourceCount([row({ sourceArticleId: '9' }), row({ sourceArticleId: '9', sourceSite: 'navercafe:wgang' })]) === 2)
}

// ─────────────────────────────────────────────────────────
// [ST] 원문 시각 전달 — 🔴 **수집기는 뽑고 있었는데 여기서 버려졌다** (2026-09-17)
//
//   실측: `sourcePostedAt` 채움률 remonterrace 222/222 · wgang 82/82.
//   그런데 `CafeRow` 타입에도 `THIN_COLUMNS` 에도 자리가 없어 첫 변환에서 사라졌고,
//   하류 신선도가 `sourceCapturedAt`(= 우리가 본 시각)으로 떨어졌다.
//   그래서 2020년 글이 "0일차" 로 잡혔다.
// ─────────────────────────────────────────────────────────
{
  const POSTED = '2020-12-13T15:00:00.000Z'
  const LISTED = '2026-09-16T12:33:31.020Z'
  const row: CafeRow = {
    sourceArticleId: '1', sourceSite: 'navercafe:remonterrace',
    sourcePostedAt: POSTED, sourceListedAt: LISTED, sourceCapturedAt: LISTED,
  }

  // ── ① 읽기: 세 시각을 구분해 읽는다 ──
  const t = sourceTimesOf(row)
  check('🔴 [ST] 게시 시각을 읽는다', t.sourcePostedAt === POSTED)
  check('🔴 [ST] 목록에서 본 시각을 읽는다', t.sourceListedAt === LISTED)
  check('🔴 [ST] 가져온 시각을 읽는다', t.sourceCapturedAt === LISTED)
  check('🔴 [ST] 셋은 서로 다른 칸이다 — 하나로 뭉치지 않는다',
    t.sourcePostedAt !== t.sourceListedAt)

  // ── ② 🔴 모르는 것을 지어내지 않는다 ──
  const noPost = sourceTimesOf({ sourceListedAt: LISTED, sourceCapturedAt: LISTED })
  check('🔴 [ST] 게시 시각이 없으면 빈 문자열이다 (모른다)', noPost.sourcePostedAt === '')
  check('🔴 [ST] 🔴 가져온 시각으로 게시 시각을 **메우지 않는다** — 그러면 옛 글이 새 글이 된다',
    noPost.sourcePostedAt !== noPost.sourceCapturedAt)
  const bad = sourceTimesOf({ sourcePostedAt: '어제쯤', sourceListedAt: LISTED })
  check('🔴 [ST] 읽을 수 없는 시각은 버린다 (모른다)', bad.sourcePostedAt === '')
  check('🔴 [ST] 잘못된 값을 지금 시각으로 바꾸지 않는다', bad.sourcePostedAt === '')

  // ── ③ 저장 계약: 세 칸이 파일로 나갈 수 있다 ──
  for (const k of ['sourcePostedAt', 'sourceListedAt', 'sourceCapturedAt']) {
    check(`🔴 [ST] 저장 계약에 ${k} 가 있다`, THIN_COLUMNS.includes(k))
  }

  // ── ④ 실제 행: toThinRow 가 세 칸을 싣고, 저장 관문을 통과한다 ──
  const thin = toThinRow({
    id: '1', url: 'https://x/1', title: '제목', commentCount: 0,
    maskedBody: '본문', bodyHeadChars: CAFE_BODY_HEAD_CHARS,
    axis: 'sourceCandidate', safetyVerdict: 'pass', safetyReasons: [],
    reason: 'r', runId: 'run', fetchedAt: LISTED,
    sourceSite: 'navercafe:remonterrace', times: t,
  })
  check('🔴 [ST] 얇은 행이 게시 시각을 싣는다', thin.sourcePostedAt === POSTED)
  check('🔴 [ST] 얇은 행이 목록 시각을 싣는다', thin.sourceListedAt === LISTED)
  check('🔴 [ST] 세 칸이 있어도 저장 관문을 통과한다',
    violatesStorage(thin as unknown as Record<string, unknown>, CAFE_BODY_HEAD_CHARS).length === 0)
  check('🔴 [ST] 전문은 여전히 나가지 않는다',
    !('rawBody' in (thin as unknown as Record<string, unknown>)))

  // ── ⑤ 🔴 times 를 안 주면 세 칸이 빈 문자열이다 — 82cook 이 그 경우다 ──
  const noTimes = toThinRow({
    id: '2', url: 'u', title: 't', commentCount: 0,
    maskedBody: 'b', bodyHeadChars: CAFE_BODY_HEAD_CHARS,
    axis: 'sourceCandidate', safetyVerdict: 'pass', safetyReasons: [],
    reason: 'r', runId: 'run', fetchedAt: LISTED,
  })
  check('🔴 [ST] times 가 없으면 게시 시각은 빈 문자열이다', noTimes.sourcePostedAt === '')
  check('🔴 [ST] 키 자체는 있다 — "키 없음" 과 "모른다" 를 구분하지 않아도 되게',
    'sourcePostedAt' in (noTimes as unknown as Record<string, unknown>))

  // ── ⑥ 🔴 배선이 실제로 이어져 있는가 ──
  {
    const src = readFileSync('scripts/micro-seed-navercafe-thin.mts', 'utf-8')
    /**
     * 🔴 **성질은 같고 자리만 옮겼다** (2026-09-17).
     *    조립이 `thinRowFromCollected` 로 모였다 — 운영 수집기가 같은 함수를 쓰게 하려고다.
     *    그래서 **러너가 그 함수를 부르는가** 와 **그 함수가 시각을 넘기는가** 를 둘 다 본다.
     *    한쪽만 보면 함수는 맞는데 안에서 시각을 버려도 통과한다.
     */
    check('🔴 [ST] 얇은 변환 러너가 정본 조립 함수를 쓴다', /thinRowFromCollected\(\{/.test(src))
    check('🔴 [ST] 그 정본 조립 함수가 수집물의 시각을 넘긴다',
      /times: sourceTimesOf\(c\)/.test(readFileSync('src/lib/micro-seed-navercafe-thin.ts', 'utf-8')))
  }

  // ── ⑦ 🔴 게시 시각을 **사건 시각**이라고 적지 않는다 ──
  {
    const src = readFileSync('src/lib/micro-seed-navercafe-thin.ts', 'utf-8')
      + readFileSync('src/lib/micro-seed-82cook-thin.ts', 'utf-8')
    /**
     * 🔴 **부정문을 위반으로 읽지 않는다** (2026-09-17 오탐 보정).
     *    옛 판은 "`sourcePostedAt` 은 사건 시각이 **아니다**" 라고 바르게 적은 주석까지
     *    위반으로 잡았다. 검사가 옳은 문장을 막으면 사람이 주석을 지우게 된다.
     *    🔴 **주장하는 문장만** 잡는다 — 뒤에 부정이 오면 위반이 아니다.
     */
    check('🔴 [ST] "사건 시각" 이라고 표시하지 않는다',
      !/sourcePostedAt[^\n]{0,40}(은|는|=)\s*[^\n]{0,20}사건[^\n]{0,12}시각(?![^\n]{0,10}(이 아니|가 아니|아니다))/.test(src))
    check('🔴 [ST] 사건 시각이 아니라는 말이 주석에 남아 있다', src.includes('사건 시각이 아니다'))
  }
}

console.log('\n─────────────────────────────────────────────────────────')
console.log(`  ${failN === 0 ? '✅' : '🔴'} ${pass} pass · ${failN} fail\n`)
process.exit(failN === 0 ? 0 : 1)
