#!/usr/bin/env tsx
/**
 * 발행 규칙 fixture — 🔴 DB · 네트워크 · LLM 없음
 *
 * 실행: npx tsx scripts/original-post-publish-check.mts
 * 종료 코드: 실패가 있으면 1
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ORIGINAL_POST_FLAGS, FORBIDDEN_POST_KEYS, REQUIRED_POST_KEYS,
  PUBLISHABLE_STATUSES, FIRST_PUBLISH_VERDICT, DAILY_PUBLISH_CAP,
  PUBLISH_BLOCK_CODES, PUBLISH_BLOCK_LABEL,
  AUTO_POST_BOARD_TYPES, AGE_UNKNOWN_BOARD, routeBoard, personaAgeAt, readAutoJudgeFromGateResults, readPostDisplay,
  KNOWN_LEGACY_AUTO_JUDGE_RULE_VERSIONS, SAME_DISPLAY_LEGACY_RULE_VERSIONS,
  buildOriginalPostData, assertOriginalPostData, judgePublish, kstDayStart,
  type PublishCandidate, type PublishBlockCode,
} from '../src/lib/original-post-publish'
import { RULE_VERSION as CURRENT_AUTO_JUDGE_RULE_VERSION, AUTO_PROVENANCE, JUDGE_TOPICS } from '../src/lib/micro-seed-auto-judge'
import { judgeRealMember } from '../src/lib/real-member-gate'
import {
  ORIGINAL_POST_VISIBILITY_FLAGS, MICRO_SEED_POST_VISIBILITY_FLAGS,
} from '../src/lib/post-visibility'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUILD = join(HERE, '..', 'src', 'lib', 'original-post-publish.ts')
const TX = join(HERE, '..', 'src', 'lib', 'original-post-publish-tx.ts')
const CLI = join(HERE, 'original-post-publish-live.mts')

let passed = 0
let failed = 0
const ok = (n: string, d: string): void => { passed += 1; console.log(`  ✅ ${n} — ${d}`) }
const bad = (n: string, d: string): void => { failed += 1; console.log(`  🔴 ${n} — ${d}`) }

const IN = { title: '제목입니다', content: '본문입니다. 두 문장쯤 됩니다.', authorId: 'u_1', personaId: 'p_1', boardType: 'FORTIES' as const }
const C = (o: Partial<PublishCandidate> = {}): PublishCandidate => ({
  status: 'APPROVED', createdPostId: null, gateVerdict: 'PASS',
  matchedPersonaCode: 'P10', personaStatus: 'active', personaProviderId: null,
  // 🔴 기본은 "Account 0" — 운영 persona 의 정상 상태다. 누락(null)은 별도 fixture 가 본다
  personaAccountCount: 0, ...o,
})
// 🔴 `dailyCap` 은 러너가 주입한다 — fixture 도 명시한다.
//    안 주면 judgePublish 가 가장 안전한 상수로 떨어뜨린다(그 동작도 아래에서 검사한다)
const CTX = { killSwitchEnabled: false, publishedToday: 0, dailyCap: DAILY_PUBLISH_CAP }

console.log('\n══ 발행 규칙 fixture ══\n')

// ── ① 🔴 3축이 전부 false — 이 레인만 색인된다 ──
{
  const offenders: string[] = []
  const f = ORIGINAL_POST_VISIBILITY_FLAGS
  if (f.isMicroSeed !== false) offenders.push('🔴 isMicroSeed 가 true')
  if (f.permanentNoindex !== false) offenders.push('🔴 permanentNoindex 가 true — 색인되지 않는다')
  if (f.indexPromotionBlocked !== false) offenders.push('🔴 indexPromotionBlocked 가 true')
  // 🔴 micro-seed 와 정반대여야 한다. 같으면 레인이 하나로 합쳐진 것이다
  // 🔴 리터럴 타입끼리 비교하면 tsc 가 "겹치지 않는다" 로 막는다 — boolean 으로 넓혀서 실측한다
  const m: Record<string, boolean> = { ...MICRO_SEED_POST_VISIBILITY_FLAGS }
  const o: Record<string, boolean> = { ...f }
  if (m.permanentNoindex === o.permanentNoindex) offenders.push('🔴 micro-seed 와 noindex 가 같다')
  if (m.isMicroSeed === o.isMicroSeed) offenders.push('🔴 micro-seed 와 isMicroSeed 가 같다')
  if (offenders.length) bad('🔴 3축 (색인 레인)', offenders.join(' / '))
  else ok('🔴 3축 (색인 레인)', '전부 false · micro-seed 와 정반대')
}

// ── 🔴 ①-b 게시판 확정 — 주제 · 쓴 사람의 그날 나이 (설계 4판 C) ──
{
  const offenders: string[] = []
  // 자동 글이 갈 수 있는 게시판 = 게시판 표의 writable 줄(새 다섯) — 손 목록이 아니다
  if (JSON.stringify([...AUTO_POST_BOARD_TYPES].sort()) !== JSON.stringify(['BEAUTY', 'ENT', 'FIFTIES_PLUS', 'FORTIES', 'THIRTIES'])) {
    offenders.push(`🔴 AUTO_POST_BOARD_TYPES=${JSON.stringify(AUTO_POST_BOARD_TYPES)}`)
  }
  // ─── routeBoard — 경계 39/40 · 49/50 · 나이 없음 ───
  const R: [Parameters<typeof routeBoard>[0], number | null, string][] = [
    ['BEAUTY', 35, 'BEAUTY'], ['BEAUTY', 55, 'BEAUTY'], ['BEAUTY', null, 'BEAUTY'],
    ['ENT', 41, 'ENT'], ['ENT', null, 'ENT'],
    ['LIFE', 30, 'THIRTIES'], ['LIFE', 39, 'THIRTIES'], ['LIFE', 40, 'FORTIES'], ['LIFE', 49, 'FORTIES'],
    ['LIFE', 50, 'FIFTIES_PLUS'], ['LIFE', 66, 'FIFTIES_PLUS'],
    ['LIFE', null, 'FORTIES'], ['LIFE', Number.NaN, 'FORTIES'],
  ]
  for (const [topic, age, want] of R) {
    const got = routeBoard(topic, age)
    if (got !== want) offenders.push(`🔴 routeBoard(${topic}, ${age}) = ${got} (기대 ${want})`)
  }
  if (AGE_UNKNOWN_BOARD !== 'FORTIES') offenders.push('🔴 나이 미상 게시판이 FORTIES 가 아니다')
  for (const t of JUDGE_TOPICS) for (const a of [null, 20, 39, 40, 49, 50, 80]) {
    if (!(AUTO_POST_BOARD_TYPES as readonly string[]).includes(routeBoard(t, a))) offenders.push(`🔴 routeBoard(${t}, ${a}) 가 표 밖이다`)
  }
  // ─── 그날 나이 — 정본 materializePersonaAt · KST 생일 경계 ───
  const at = (iso: string, bd: string | null | undefined) => personaAgeAt({ code: 'PX', birthDate: bd, now: new Date(iso) }).age
  if (at('2026-12-01T15:00:00Z', '1986-12-02') !== 40) offenders.push('🔴 KST 12-02 00:00 에 생일(1986-12-02) → 40 이 아니다')
  if (at('2026-12-01T14:59:00Z', '1986-12-02') !== 39) offenders.push('🔴 KST 12-01 23:59 → 39 가 아니다')
  if (routeBoard('LIFE', at('2026-12-01T14:59:00Z', '1986-12-02')) !== 'THIRTIES') offenders.push('🔴 생일 전날 39 → THIRTIES 아님')
  if (routeBoard('LIFE', at('2026-12-01T15:00:00Z', '1986-12-02')) !== 'FORTIES') offenders.push('🔴 생일 당일 40 → FORTIES 아님')
  if (routeBoard('LIFE', at('2026-12-01T15:00:00Z', '1976-12-02')) !== 'FIFTIES_PLUS') offenders.push('🔴 생일 당일 50 → FIFTIES_PLUS 아님')
  if (routeBoard('LIFE', at('2026-12-01T14:59:00Z', '1976-12-02')) !== 'FORTIES') offenders.push('🔴 생일 전날 49 → FORTIES 아님')
  for (const bd of [null, undefined, '', '1986/12/02', '생일']) {
    const v = personaAgeAt({ code: 'PX', birthDate: bd, now: new Date('2026-12-02T03:00:00Z') })
    if (v.age !== null || v.reason === null || !v.reason.includes('PX')) offenders.push(`🔴 생일 ${JSON.stringify(bd)} → 나이 미상 + 사유가 아니다`)
    if (routeBoard('LIFE', v.age) !== 'FORTIES') offenders.push(`🔴 생일 ${JSON.stringify(bd)} → FORTIES 가 아니다`)
  }
  // ─── 신뢰 경계 — 추출 상태 ───
  const CUR = CURRENT_AUTO_JUDGE_RULE_VERSION
  const ex = (gateResults: unknown) => readAutoJudgeFromGateResults(gateResults, { currentRuleVersion: CUR })
  if (CUR !== 'auto-judge-v6') offenders.push(`🔴 지금 판이 v6 이 아니다 (${CUR})`)
  // 🔴 v6 전환(12-06) — v5 를 옛 판에 넣지 않으면 이미 적재된 v5 READY 재고가 모르는 판이 되어 발행 0 이다
  if (JSON.stringify(KNOWN_LEGACY_AUTO_JUDGE_RULE_VERSIONS) !== JSON.stringify(['auto-judge-v3', 'auto-judge-v4', 'auto-judge-v5'])) offenders.push('🔴 옛 판은 v3 · v4 · v5 셋이다')
  if (JSON.stringify(SAME_DISPLAY_LEGACY_RULE_VERSIONS) !== JSON.stringify(['auto-judge-v5'])) offenders.push('🔴 진열 모양이 같은 옛 판은 v5 하나다')
  if (ex({ autoJudge: { ruleVersion: 'auto-judge-v5', provenance: AUTO_PROVENANCE, topic: 'BEAUTY' } }).state !== 'known-legacy') offenders.push('🔴 v5 는 known-legacy')
  if (ex(null).state !== 'absent') offenders.push('🔴 null gateResults 는 absent')
  if (ex({}).state !== 'absent') offenders.push('🔴 autoJudge 칸 없음 → absent')
  if (ex({ autoJudge: null }).state !== 'unknown') offenders.push('🔴 autoJudge=null 은 malformed unknown')
  if (ex({ autoJudge: { ruleVersion: CUR } }).state !== 'current') offenders.push('🔴 current state 미인식')
  if (ex({ autoJudge: { ruleVersion: 'auto-judge-v3' } }).state !== 'known-legacy') offenders.push('🔴 v3 는 known-legacy')
  if (ex({ autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: 'MENOPAUSE' } }).state !== 'known-legacy') offenders.push('🔴 v4 는 known-legacy')
  for (const rv of ['auto-judge-v1', 'auto-judge-v2c', 'auto-judge-v7', 'random-string', '']) {
    if (ex({ autoJudge: { ruleVersion: rv } }).state !== 'unknown') offenders.push(`🔴 ${JSON.stringify(rv)} 는 unknown (fail-closed)`)
  }
  if (ex({ autoJudge: {} }).state !== 'unknown') offenders.push('🔴 ruleVersion 결여는 unknown (fail-closed)')
  if (ex({ autoJudge: [] }).state !== 'unknown') offenders.push('🔴 autoJudge 가 배열이면 malformed → unknown')
  // ─── 신뢰 경계 넷 × 옛 판 MENOPAUSE — readPostDisplay 하나로 ───
  const D = (gateResults: unknown) => readPostDisplay(ex(gateResults))
  const show = (d: ReturnType<typeof readPostDisplay>) => (d === null ? 'null' : `${d.topic}[${d.tags.join(',')}]`)
  const cur = (o: Record<string, unknown>) => ({ autoJudge: { ruleVersion: CUR, provenance: AUTO_PROVENANCE, ...o } })
  const B: [string, unknown, string][] = [
    // ① 칸 없음
    ['absent(gateResults null)', null, 'LIFE[]'],
    ['absent(autoJudge 칸 없음)', { other: 1 }, 'LIFE[]'],
    ['absent + 다른 칸에 boardTopic MENOPAUSE — 읽지 않는다', { boardTopic: 'MENOPAUSE' }, 'LIFE[]'],
    // ② 알려진 옛 판
    ['v3', { autoJudge: { ruleVersion: 'auto-judge-v3' } }, 'LIFE[]'],
    ['v3 + MENOPAUSE — v3 은 이 칸이 없던 판이라 읽지 않는다', { autoJudge: { ruleVersion: 'auto-judge-v3', boardTopic: 'MENOPAUSE' } }, 'LIFE[]'],
    ['v4 + FREE', { autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: 'FREE' } }, 'LIFE[]'],
    ['v4 + MENOPAUSE → LIFE + menopause 태그', { autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: 'MENOPAUSE' } }, 'LIFE[menopause]'],
    // 🔴 v4 코드가 발행 0 으로 막던 행은 판이 바뀌어도 막는다
    ['v4 + 깨진 boardTopic(공백)', { autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: ' MENOPAUSE ' } }, 'null'],
    ['v4 + boardTopic 이상값(MAGAZINE)', { autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: 'MAGAZINE' } }, 'null'],
    ['v4 + boardTopic 없음', { autoJudge: { ruleVersion: 'auto-judge-v4' } }, 'null'],
    ['v4 + boardTopic null', { autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: null } }, 'null'],
    // ②-b 🔴 v5 — 진열 모양이 지금 판과 같다. 뷰티 · 연예 재고가 LIFE 로 새지 않고, 판정 출처 표식은 지금 판처럼 본다
    ['v5 BEAUTY + 태그(옛 판 READY 재고)', { autoJudge: { ruleVersion: 'auto-judge-v5', provenance: AUTO_PROVENANCE, topic: 'BEAUTY', tags: ['skin'] } }, 'BEAUTY[skin]'],
    ['v5 ENT', { autoJudge: { ruleVersion: 'auto-judge-v5', provenance: AUTO_PROVENANCE, topic: 'ENT', tags: [] } }, 'ENT[]'],
    ['v5 topic 누락', { autoJudge: { ruleVersion: 'auto-judge-v5', provenance: AUTO_PROVENANCE } }, 'LIFE[]'],
    ['v5 provenance 없음', { autoJudge: { ruleVersion: 'auto-judge-v5', topic: 'BEAUTY' } }, 'null'],
    ['v5 provenance 사람 값(founder)', { autoJudge: { ruleVersion: 'auto-judge-v5', provenance: 'founder', topic: 'LIFE' } }, 'null'],
    ['v5 + 옛 칸 boardTopic MENOPAUSE — v4 처럼 읽지 않는다', { autoJudge: { ruleVersion: 'auto-judge-v5', provenance: AUTO_PROVENANCE, boardTopic: 'MENOPAUSE' } }, 'LIFE[]'],
    // ③ 지금 판 — 읽은 값 · 진열 정보는 모르면 기본값
    ['current BEAUTY + 태그', cur({ topic: 'BEAUTY', tags: ['skin', 'lifting'] }), 'BEAUTY[skin,lifting]'],
    ['current ENT', cur({ topic: 'ENT', tags: [] }), 'ENT[]'],
    ['current topic 누락', cur({}), 'LIFE[]'],
    ['current topic 옛 값 MENOPAUSE', cur({ topic: 'MENOPAUSE', tags: ['menopause'] }), 'LIFE[menopause]'],
    ['current + 옛 칸 boardTopic MENOPAUSE — 지금 판은 읽지 않는다', cur({ boardTopic: 'MENOPAUSE' }), 'LIFE[]'],
    ['current 태그 5개 · 표 밖 섞임', cur({ topic: 'LIFE', tags: ['x', 'husband', 'money', 'work', 'travel'] }), 'LIFE[husband,money,work]'],
    // ③-b 지금 판인데 위험 판정 기록이 깨짐 → 발행 0
    ['current provenance 없음', { autoJudge: { ruleVersion: CUR, topic: 'LIFE' } }, 'null'],
    ['current provenance 빈 값', cur({ provenance: '' }), 'null'],
    ['current provenance 공백 섞임', cur({ provenance: ` ${AUTO_PROVENANCE} ` }), 'null'],
    ['current provenance 사람 값(founder)', cur({ provenance: 'founder' }), 'null'],
    // ④ 모르는 판
    ['unknown v7(미래 판)', { autoJudge: { ruleVersion: 'auto-judge-v7', provenance: AUTO_PROVENANCE, topic: 'LIFE' } }, 'null'],
    ['unknown + MENOPAUSE', { autoJudge: { ruleVersion: 'random', boardTopic: 'MENOPAUSE' } }, 'null'],
    ['unknown malformed []', { autoJudge: [] }, 'null'],
    ['unknown null', { autoJudge: null }, 'null'],
  ]
  for (const [label, g, want] of B) {
    const got = show(D(g))
    if (got !== want) offenders.push(`🔴 ${label} → ${got} (기대 ${want})`)
  }
  // 옛 판 MENOPAUSE 글은 그날 나이로 간다(갱년기톡으로 가지 않는다)
  const legacyMeno = D({ autoJudge: { ruleVersion: 'auto-judge-v4', boardTopic: 'MENOPAUSE' } })
  if (legacyMeno === null || routeBoard(legacyMeno.topic, 52) !== 'FIFTIES_PLUS' || routeBoard(legacyMeno.topic, 44) !== 'FORTIES') {
    offenders.push('🔴 옛 판 MENOPAUSE 가 나이 게시판으로 가지 않는다')
  }
  // buildOriginalPostData — 게시판은 트랜잭션이 정한 값만 · 기본값 없음 · 표 밖은 거부
  for (const b of AUTO_POST_BOARD_TYPES) {
    const d = buildOriginalPostData({ ...IN, boardType: b }) as Record<string, unknown>
    if (d.boardType !== b) offenders.push(`🔴 boardType=${b} 가 그대로 실리지 않는다`)
    try { assertOriginalPostData(d) } catch (e) { offenders.push(`🔴 ${b} assert 거부 — ${e instanceof Error ? e.message : String(e)}`) }
  }
  for (const b of ['MENOPAUSE', 'FREE', 'MAGAZINE', 'BEST', 'ALL', '']) {
    let built = true
    try { buildOriginalPostData({ ...IN, boardType: b as never }) } catch { built = false }
    if (built) offenders.push(`🔴 buildOriginalPostData 가 ${JSON.stringify(b)} 를 받았다`)
    let asserted = true
    try { assertOriginalPostData({ ...buildOriginalPostData(IN), boardType: b } as Record<string, unknown>) } catch { asserted = false }
    if (asserted) offenders.push(`🔴 assert 가 ${JSON.stringify(b)} 를 통과시켰다`)
  }
  // ─── 발행 트랜잭션 순서 — 신뢰 경계는 모든 write 앞 · 게시판은 Post 앞 · 태그는 같은 트랜잭션 ───
  const txCode = readFileSync(TX, 'utf-8')
  if (!/readAutoJudgeFromGateResults\(row\.gateResults/.test(txCode)) offenders.push('🔴 tx 가 저장된 gateResults 만 읽지 않는다')
  if (!/CURRENT_AUTO_JUDGE_RULE_VERSION/.test(txCode)) offenders.push('🔴 tx 가 current ruleVersion 상수를 참조하지 않는다')
  const boundaryAt = txCode.indexOf('const display = readPostDisplay(aj)')
  const assignAt = txCode.indexOf('matchedPersonaId: persona.id, matchedAt: txNow')
  const expireAt = txCode.indexOf('releaseExpireCasOf(row, release)')
  const routeAt = txCode.indexOf('const boardType = routeBoard(display.topic, age.age)')
  const postAt = txCode.indexOf('const post = await tx.post.create')
  const tagAt = txCode.indexOf('await tx.postTag.createMany(')
  const queueAt = txCode.indexOf("data: { status: 'PUBLISHED', createdPostId: post.id")
  if (!(boundaryAt >= 0 && assignAt > boundaryAt && expireAt > boundaryAt && postAt > boundaryAt)) {
    offenders.push('🔴 판정 신뢰 경계가 배정 · 만료 · Post write 보다 앞이 아니다')
  }
  if (!(routeAt > boundaryAt && routeAt < expireAt && routeAt < assignAt && routeAt < postAt)) offenders.push('🔴 게시판 확정이 모든 write 앞이 아니다')
  if (!(tagAt > postAt && tagAt < queueAt)) offenders.push('🔴 PostTag 가 Post 와 같은 트랜잭션(Post 뒤 · Queue 앞)에 없다')
  if (!/source: 'AUTO'/.test(txCode)) offenders.push('🔴 자동 태그의 source 가 AUTO 가 아니다')
  if (/routeBoardType|ORIGINAL_POST_BOARD|ALLOWED_BOARD_TYPES/.test(txCode)) offenders.push('🔴 옛 라우팅 이름이 남았다')
  if (offenders.length) bad('🔴 ①-b 게시판 확정 (주제 · 그날 나이 · 신뢰 경계 넷)', offenders.join(' / '))
  else ok('🔴 ①-b 게시판 확정', '새 다섯만 · 39/40 · 49/50 · 나이 미상 FORTIES · 경계 넷 × 옛 MENOPAUSE · 기본값 없음 · 경계→게시판→Post→태그 순서')
}

// ── ② 발행 데이터 조립 ──
{
  const d = buildOriginalPostData(IN) as Record<string, unknown>
  const offenders: string[] = []
  if (d.boardType !== 'FORTIES') offenders.push(`boardType=${String(d.boardType)}`)
  if (d.source !== 'SYSTEM') offenders.push(`source=${String(d.source)}`)
  if (d.status !== 'PUBLISHED') offenders.push(`status=${String(d.status)}`)
  if (d.publishAt !== null) offenders.push('publishAt 이 null 이 아니다')
  // 🔴 작성자는 페르소나의 User 다
  if (d.authorId !== 'u_1' || d.personaId !== 'p_1') offenders.push('작성자/페르소나 미반영')
  // 🔴 출처 필드가 **없어야** 한다 — 타입에 자리가 없는 것이 첫 방어다
  for (const k of FORBIDDEN_POST_KEYS) if (k in d) offenders.push(`🔴 ${k} 가 있다`)
  for (const k of REQUIRED_POST_KEYS) if (!(k in d)) offenders.push(`${k} 가 없다`)
  // 🔴 플래그가 마지막이라 입력이 덮어쓸 수 없다
  // 🔴 타입에 자리가 없는 값을 억지로 넣어 본다 — 플래그가 마지막이라 이겨야 한다
  const hijackInput = { ...IN, permanentNoindex: true, source: 'USER' } as unknown as typeof IN
  const hijack = buildOriginalPostData(hijackInput) as Record<string, unknown>
  if (hijack.permanentNoindex !== false || hijack.source !== 'SYSTEM') offenders.push('🔴 입력이 플래그를 덮어썼다')
  if (offenders.length) bad('발행 데이터 조립', offenders.join(' / '))
  else ok('발행 데이터 조립', `받은 게시판 그대로 · SYSTEM · PUBLISHED · publishAt null · 출처 ${FORBIDDEN_POST_KEYS.length}종 0 · 입력이 덮어쓰지 못함`)
}

// ── ③ 🔴 assertOriginalPostData ──
{
  const offenders: string[] = []
  let t = false
  try { assertOriginalPostData(buildOriginalPostData(IN) as Record<string, unknown>) } catch { t = true }
  if (t) offenders.push('정상 data 에서 던짐')
  // 🔴 출처가 섞이면 던진다
  for (const k of FORBIDDEN_POST_KEYS) {
    let x = false
    try { assertOriginalPostData({ ...buildOriginalPostData(IN), [k]: 'v' } as Record<string, unknown>) } catch { x = true }
    if (!x) offenders.push(`🔴 ${k} 가 통과`)
  }
  // 🔴 3축이 어긋나면 던진다
  for (const k of Object.keys(ORIGINAL_POST_VISIBILITY_FLAGS)) {
    let x = false
    try { assertOriginalPostData({ ...buildOriginalPostData(IN), [k]: true } as Record<string, unknown>) } catch { x = true }
    if (!x) offenders.push(`🔴 ${k}=true 가 통과`)
  }
  // 🔴 작성자·본문이 비면 던진다
  for (const k of ['authorId', 'personaId', 'title', 'content']) {
    for (const v of ['', '   ']) {
      let x = false
      try { assertOriginalPostData({ ...buildOriginalPostData(IN), [k]: v } as Record<string, unknown>) } catch { x = true }
      if (!x) offenders.push(`🔴 ${k}="${v}" 가 통과`)
    }
  }
  // 🔴 필수 키가 빠지면 던진다
  for (const k of REQUIRED_POST_KEYS) {
    const d = { ...buildOriginalPostData(IN) } as Record<string, unknown>
    delete d[k]
    let x = false
    try { assertOriginalPostData(d) } catch { x = true }
    if (!x) offenders.push(`🔴 ${k} 누락이 통과`)
  }
  if (offenders.length) bad('🔴 assertOriginalPostData', offenders.slice(0, 6).join(' / '))
  else ok('🔴 assertOriginalPostData', `출처 ${FORBIDDEN_POST_KEYS.length}종 · 3축 · 빈 작성자/본문 · 필수 ${REQUIRED_POST_KEYS.length}키 누락 전부 차단`)
}

// ── ④ 🔴 발행 자격 (전수) ──
{
  const offenders: string[] = []
  if (judgePublish(C(), CTX).ok !== true) offenders.push('정상 후보가 거부됨')
  const cases: [string, Partial<PublishCandidate>, PublishBlockCode][] = [
    ['이미 발행', { createdPostId: 'post_1' }, 'ALREADY_PUBLISHED'],
    ['PUBLISHED', { status: 'PUBLISHED' }, 'ALREADY_PUBLISHED'],
    ['PENDING', { status: 'PENDING' }, 'NOT_PUBLISHABLE'],
    ['DECLINED', { status: 'DECLINED' }, 'NOT_PUBLISHABLE'],
    ['EXPIRED', { status: 'EXPIRED' }, 'NOT_PUBLISHABLE'],
    ['미배정', { matchedPersonaCode: null }, 'NO_MATCH'],
    ['빈 배정', { matchedPersonaCode: '  ' }, 'NO_MATCH'],
    ['draft 페르소나', { personaStatus: 'draft' }, 'PERSONA_NOT_ACTIVE'],
    ['paused 페르소나', { personaStatus: 'paused' }, 'PERSONA_NOT_ACTIVE'],
    ['실회원', { personaProviderId: 'kakao_1' }, 'REAL_MEMBER'],
    ['HOLD', { gateVerdict: 'HOLD' }, 'GATE_NOT_PASS'],
    ['BLOCK', { gateVerdict: 'BLOCK' }, 'GATE_NOT_PASS'],
  ]
  for (const [label, patch, code] of cases) {
    const v = judgePublish(C(patch), CTX)
    if (v.ok) offenders.push(`🔴 ${label} 통과`)
    else if (v.code !== code) offenders.push(`${label} → ${v.code} (기대 ${code})`)
  }
  // EDITED 는 발행 가능
  if (!judgePublish(C({ status: 'EDITED' }), CTX).ok) offenders.push('EDITED 가 막힘')
  // 🔴 kill switch · cap
  const ks = judgePublish(C(), { ...CTX, killSwitchEnabled: true })
  if (ks.ok || ks.code !== 'KILL_SWITCH') offenders.push('🔴 kill switch 가 막지 않음')
  const cap = judgePublish(C(), { ...CTX, publishedToday: DAILY_PUBLISH_CAP })
  if (cap.ok || cap.code !== 'DAILY_CAP') offenders.push('🔴 cap 이 막지 않음')
  // 🔴 이미 발행된 것은 kill switch 보다 먼저 잡힌다 — 순서가 규칙이다
  const both = judgePublish(C({ createdPostId: 'p' }), { ...CTX, killSwitchEnabled: true })
  if (both.ok || both.code !== 'ALREADY_PUBLISHED') offenders.push('🔴 발행 여부를 먼저 보지 않는다')

  // 🔴 **상한은 주입값을 쓴다** (2026-09-08). 모듈 상수를 읽으면 설정이 쓰기 경로에 닿지 않는다
  if (!judgePublish(C(), { ...CTX, publishedToday: 3, dailyCap: 10 }).ok) {
    offenders.push('🔴 주입한 상한 10 이 반영되지 않는다')
  }
  const injected = judgePublish(C(), { ...CTX, publishedToday: 10, dailyCap: 10 })
  if (injected.ok || injected.code !== 'DAILY_CAP') offenders.push('🔴 주입한 상한에서 cap 이 막지 않는다')
  if (!injected.ok && !injected.detail.includes('10/10')) offenders.push('🔴 막힌 사유에 주입값이 적히지 않는다')
  // 🔴 이상한 주입값은 **가장 안전한 상수로 떨어진다** (fail-closed)
  for (const bad2 of [0, -1, 1.5, Number.NaN]) {
    const r = judgePublish(C(), { ...CTX, publishedToday: DAILY_PUBLISH_CAP, dailyCap: bad2 })
    if (r.ok) offenders.push(`🔴 잘못된 주입값 ${bad2} 에서 열렸다 — fail-closed 여야 한다`)
  }
  if (offenders.length) bad('🔴 발행 자격', offenders.join(' / '))
  else ok('🔴 발행 자격', `${cases.length}종 차단 · EDITED 허용 · kill switch · 주입 cap 반영 · 잘못된 주입값 fail-closed · 순서 보장`)
}

// ── ⑤ 상수 · 라벨 · cap ──
{
  const offenders: string[] = []
  if (DAILY_PUBLISH_CAP !== 1) offenders.push(`🔴 cap ${DAILY_PUBLISH_CAP} (기대 1)`)
  if (FIRST_PUBLISH_VERDICT !== 'PASS') offenders.push(`첫 발행 판정 ${FIRST_PUBLISH_VERDICT}`)
  if (PUBLISHABLE_STATUSES.join(',') !== 'APPROVED,EDITED') offenders.push(`발행 가능 상태 ${PUBLISHABLE_STATUSES.join(',')}`)
  for (const c of PUBLISH_BLOCK_CODES) if (!PUBLISH_BLOCK_LABEL[c]) offenders.push(`${c} 라벨 없음`)
  if (ORIGINAL_POST_FLAGS.status !== 'PUBLISHED') offenders.push('status 고정값이 다르다')
  // KST 자정
  const d = kstDayStart(new Date('2026-09-02T15:30:00Z')) // KST 2026-09-03 00:30
  if (d.toISOString() !== '2026-09-02T15:00:00.000Z') offenders.push(`KST 자정 계산 오류: ${d.toISOString()}`)
  if (offenders.length) bad('상수 · 라벨 · cap', offenders.join(' / '))
  else ok('상수 · 라벨 · cap', `cap ${DAILY_PUBLISH_CAP} · PASS 만 · 차단 ${PUBLISH_BLOCK_CODES.length}종 라벨 · KST 자정 정확`)
}

// ── ⑥ 🔴 3축을 게이트 밖에서 쓰지 않는다 (C-2) ──
{
  const offenders: string[] = []
  for (const [label, path] of [['builder', BUILD], ['tx', TX]] as const) {
    const code = readFileSync(path, 'utf-8').split('\n')
      .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/**')).join('\n')
    for (const t of ['isMicroSeed', 'permanentNoindex', 'indexPromotionBlocked']) {
      // 🔴 게이트에서 가져오는 import · spread 는 정상이다. **리터럴 대입**만 막는다
      if (new RegExp(`${t}\\s*:\\s*(true|false)`).test(code)) offenders.push(`🔴 ${label}이 ${t} 를 리터럴로 쓴다`)
    }
  }
  // 🔴 경유 경로가 다르다 — builder 는 게이트를 직접 읽고, tx 는 builder 를 통해 간접 경유한다.
  //    tx 가 게이트를 직접 import 하면 3축을 만질 수 있게 되므로 오히려 그쪽이 나쁘다.
  const buildCode = readFileSync(BUILD, 'utf-8')
  const txCode = readFileSync(TX, 'utf-8')
  if (!buildCode.includes('ORIGINAL_POST_VISIBILITY_FLAGS')) offenders.push('builder 가 게이트를 읽지 않는다')
  if (!txCode.includes('buildOriginalPostData')) offenders.push('tx 가 builder 를 경유하지 않는다')
  if (txCode.includes('ORIGINAL_POST_VISIBILITY_FLAGS')) offenders.push('🔴 tx 가 3축을 직접 만질 수 있다')
  if (offenders.length) bad('🔴 3축은 게이트에서만', offenders.join(' / '))
  else ok('🔴 3축은 게이트에서만', 'builder · tx 리터럴 대입 0 · builder→게이트 · tx→builder 간접 경유')
}

// ── ⑦ 🔴 소스 스캔 — 트랜잭션 경계 ──
{
  const code = readFileSync(TX, 'utf-8').split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/**')).join('\n')
  const offenders: string[] = []
  // 🔴 세 write 가 한 트랜잭션 안에 있다
  if (!code.includes('$transaction')) offenders.push('🔴 트랜잭션이 없다')
  for (const w of ['tx.post.create', 'tx.originalPostApprovalQueue.updateMany', 'tx.personaActivityLog.create']) {
    if (!code.includes(w)) offenders.push(`🔴 ${w} 가 없다`)
  }
  // 🔴 createdPostId 와 status 는 같은 data 에 있다
  const publishUpdate = /updateMany\(\{[\s\S]*?data:\s*\{\s*status:\s*'PUBLISHED',\s*createdPostId:\s*post\.id,[\s\S]*?\}\s*,?\s*\}\)/.exec(code)?.[0] ?? ''
  if (publishUpdate === '') {
    offenders.push('🔴 status 와 createdPostId 가 같은 update 에 없다')
  }
  // 🔴 조건부 UPDATE + 롤백
  if (!/createdPostId:\s*null/.test(publishUpdate)) offenders.push('🔴 WHERE 에 createdPostId null 이 없다')
  if (!code.includes('QUEUE_RACE')) offenders.push('🔴 count 0 에서 롤백하지 않는다')
  // 🔴 트랜잭션 안에서 재검증
  if (!code.includes('judgePublish(')) offenders.push('🔴 트랜잭션 안에서 재판정하지 않는다')
  if (!code.includes('personaGlobalSwitch')) offenders.push('🔴 kill switch 를 보지 않는다')
  if (!code.includes('assertOriginalPostData(')) offenders.push('🔴 create 직전 방어가 없다')
  // 🔴 kill switch 를 조작하지 않는다
  if (/personaGlobalSwitch\.(create|update|upsert|delete)/.test(code)) offenders.push('🔴 kill switch 를 조작한다')
  // 🔴 예외 원문을 흘리지 않는다
  if (/message:\s*(err|e)\./.test(code)) offenders.push('🔴 예외 원문을 흘린다')
  if (offenders.length) bad('트랜잭션 경계', offenders.join(' / '))
  else ok('트랜잭션 경계', 'Post+Queue+ActivityLog 한 트랜잭션 · 조건부 UPDATE · 롤백 · 재판정 · kill switch 읽기만')
}

// ── ⑧ 🔴 CLI 경계 ──
{
  const code = readFileSync(CLI, 'utf-8').split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/**')).join('\n')
  const offenders: string[] = []
  // 🔴 CLI 는 직접 쓰지 않는다. 트랜잭션 함수를 부른다
  const writes = [...code.matchAll(/prisma\.([A-Za-z]+)\.(create|update|updateMany|upsert|delete|deleteMany)\b/g)]
  if (writes.length > 0) offenders.push(`🔴 CLI 가 직접 쓴다: ${writes.map((m) => m[0]).join(' · ')}`)
  if (!code.includes('publishOriginalPostTx(')) offenders.push('🔴 트랜잭션 함수를 부르지 않는다')
  if (!code.includes('judgePublish(')) offenders.push('🔴 자격 판정을 부르지 않는다')
  // 🔴 이중 스위치 + cap 상한
  if (!code.includes("argv.includes('--apply')")) offenders.push('🔴 --apply 스위치가 없다')
  if (!/LIMIT\s*!==\s*take\.length/.test(code)) offenders.push('🔴 --limit 대조가 없다')
  if (!/judgeManualLimit\(LIMIT\)/.test(code) || !/if \(!manual\.ok\)/.test(code)) {
    offenders.push('🔴 --limit 을 수동 발행 cap 정본으로 검증하지 않는다')
  }
  if (!code.includes('--check')) offenders.push('🔴 --check 가 없다')
  // 🔴 본문 전문을 찍지 않는다
  if (/console\.log\([^)]*draftBody|console\.log\([^)]*editedBody/.test(code)) offenders.push('🔴 본문을 출력한다')
  for (const k of ['fetch(', 'anthropic', 'openai']) {
    if (code.toLowerCase().includes(k.toLowerCase())) offenders.push(`🔴 ${k} 가 있다`)
  }
  if (offenders.length) bad('CLI 경계', offenders.join(' / '))
  else ok('CLI 경계', 'CLI 직접 write 0 · tx 경유 · 이중 스위치 · cap 상한 · --check · 본문 출력 0')
}

// ── 🔴 발행 직전 실회원 게이트 — 정본은 Account 다 (2026-09-08) ──
//    발행은 되돌릴 수 없다. 배정 때 통과했더라도 여기서 다시 본다.
{
  const offenders: string[] = []
  const v = (o: Partial<PublishCandidate>): ReturnType<typeof judgePublish> => judgePublish(C(o), CTX)
  const blocked = (o: Partial<PublishCandidate>): boolean => {
    const r = v(o)
    return !r.ok && r.code === 'REAL_MEMBER'
  }
  if (!v({}).ok) offenders.push('🟢 Account 0 · providerId null 인데 막혔다')
  if (!blocked({ personaAccountCount: 1 })) offenders.push('🔴 Account 1건인데 통과했다')
  if (!blocked({ personaAccountCount: 3 })) offenders.push('🔴 Account 3건인데 통과했다')
  // 🔴 fail-closed — 모르면 막는다
  if (!blocked({ personaAccountCount: null })) offenders.push('🔴 Account 를 모르는데 통과했다 (fail-closed 실패)')
  // 🔴 providerId 방어는 남는다
  if (!blocked({ personaProviderId: 'kakao:1' })) offenders.push('🔴 providerId 가 있는데 통과했다')
  // 🔴 실회원 User 에 persona 가 잘못 연결된 사고 상황
  if (!blocked({ personaAccountCount: 1, personaProviderId: 'kakao:9' })) offenders.push('🔴 실회원 연결 persona 가 통과했다')
  // 🔴 DB count 가 될 수 없는 값 — `NaN > 0` 은 false 라 검사 없이 두면 조용히 통과한다
  for (const [label, v] of [
    ['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY], ['음수', -1], ['소수', 0.5],
  ] as const) {
    if (!blocked({ personaAccountCount: v })) offenders.push(`🔴 ${label} 이 통과했다`)
  }
  // 🔴 providerId 미조회도 막는다
  if (!blocked({ personaProviderId: undefined as never })) offenders.push('🔴 providerId 미조회가 통과했다')
  // 🔴 판정을 여기서 다시 쓰지 않는다 — 정본과 같은 답이어야 한다
  for (const [label, acc] of [['0', 0], ['1', 1], ['null', null], ['NaN', Number.NaN], ['소수', 0.5]] as const) {
    const gate = !v({ personaAccountCount: acc as never }).ok
    const canon = judgeRealMember({ accountCount: acc as never, providerId: null }).real
    if (gate !== canon) offenders.push(`🔴 ${label}: 발행 게이트(${gate}) 와 정본(${canon}) 이 다르다`)
  }
  // 🔴 사유가 무엇인지 말한다 — 사람이 어느 쪽인지 알아야 한다
  const r = v({ personaAccountCount: 2 })
  if (r.ok || !r.detail.includes('Account')) offenders.push('차단 사유에 Account 가 없다')
  const u = v({ personaAccountCount: null })
  if (u.ok || !u.detail.includes('fail-closed')) offenders.push('모름 차단 사유에 fail-closed 가 없다')
  // 🔴 REAL_MEMBER 코드는 유지된다 — 사유만 정본에서 온다
  if (!blocked({ personaAccountCount: 1 })) offenders.push('REAL_MEMBER 코드가 유지되지 않았다')

  if (offenders.length) bad('🔴 발행 게이트 실회원 판별', offenders.join(' / '))
  else ok('🔴 발행 게이트 실회원 판별', 'Account 0 통과 · 1건 이상 차단 · 모름 fail-closed · providerId 방어 · 사유 표기')
}


console.log(`\n${failed === 0 ? '✅' : '🔴'} ${passed} PASS · ${failed} FAIL\n`)
process.exit(failed === 0 ? 0 : 1)
