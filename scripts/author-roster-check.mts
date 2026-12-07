#!/usr/bin/env tsx
/**
 * 글 쓰는 명단 — 구성 · 크기 · 배선 검사 (2026-12-01 35+ 피벗 · 설계서 4판 2절 D)
 *
 *   npx tsx scripts/author-roster-check.mts
 *
 * 🔴 정책은 "명단 구성이 곧 비율" 이다. 런타임은 나이를 보지 않는다 — 여기서 명단의 생일로 나이를 세어 잰다.
 *    ① 명단 = 목표 표 합 · 중복 0 · 전원 정본 카드가 있는 production Persona
 *    ② 나이 구성 = `AUTHOR_ROSTER_COMPOSITION`(44세 이하 칸은 상한 · 45세 이상 칸은 하한 —
 *       44세 이하 칸이 모자라면 그 나이의 production Persona 는 전원 명단에 있어야 하고, 모자란 만큼을 45세 이상이 채운다)
 *    ③ 명단 크기 ≥ 하루 편수 × 7 ÷ 주 상한(러너 단계 중 가장 큰 하루 편수)
 *    ④ 명단 밖 코드는 `authorEligibleOf` · `authorEligibleSet` 에 없다
 *    ⑤ 자리를 정하는 세 호출부가 `authorEligibleSet` 을 부른다
 * DB 0 · 네트워크 0 · 유료 호출 0.
 */
import { readFileSync } from 'node:fs'

import { exactAgeOn } from '../src/lib/persona-birth-anchor'
import {
  AUTHOR_ROSTER, AUTHOR_ROSTER_AS_OF, AUTHOR_ROSTER_COMPOSITION, authorEligibleOf, PRODUCTION_PERSONA_CODES,
} from '../src/lib/persona-cohort'
import { parsePoolDoc } from '../src/lib/persona-pool-card'
import { RUNTIME_PROFILES } from '../src/lib/scale-profile'
import { LADDER_TOP_STAGE } from '../src/lib/stage-decision-contract'
import { PERSONA_POOL_DOC } from './lib/voice-runtime.mjs'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { fail += 1; console.log(`  🔴 FAIL  ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

console.log('\n══ 글 쓰는 명단 ══\n')

// ─────────────────────────────────────────────────────────
console.log('① 명단 — 목표 표 합 · 중복 0 · 정본 카드가 있는 production Persona')
// ─────────────────────────────────────────────────────────
const pool = parsePoolDoc(readFileSync(PERSONA_POOL_DOC, 'utf-8'))
const cardOf = new Map(pool.cards.map((c) => [c.code, c]))
const production = new Set(PRODUCTION_PERSONA_CODES)
// 🔴 크기는 목표 표(`AUTHOR_ROSTER_COMPOSITION`) 합과 대조한다 — 명단 목록과 표는 원천이 다르다(한쪽만 고치면 잡힌다)
const ROSTER_TARGET = AUTHOR_ROSTER_COMPOSITION.reduce((a, b) => a + b.count, 0)
check(`명단 ${AUTHOR_ROSTER.length}명 = 목표 표 합 ${ROSTER_TARGET}`, AUTHOR_ROSTER.length === ROSTER_TARGET, `${AUTHOR_ROSTER.length}명`)
check('중복 0', new Set(AUTHOR_ROSTER).size === AUTHOR_ROSTER.length)
const outside = AUTHOR_ROSTER.filter((c) => !production.has(c) || !cardOf.has(c))
check('전원 production universe 안 · 정본 카드 있음 — 자리를 받을 수 없는 코드 0', outside.length === 0, outside.join(','))

// ─────────────────────────────────────────────────────────
console.log(`② 나이 구성 — ${AUTHOR_ROSTER_AS_OF} 만 나이`)
// ─────────────────────────────────────────────────────────
const ageOf = (code: string): number | null => {
  const c = cardOf.get(code)
  return c === undefined ? null : exactAgeOn(c.birthDate, AUTHOR_ROSTER_AS_OF)
}
const bucketOf = (age: number): (typeof AUTHOR_ROSTER_COMPOSITION)[number] | undefined =>
  AUTHOR_ROSTER_COMPOSITION.find((b) => age >= b.from && age <= b.to)
const noAge = AUTHOR_ROSTER.filter((c) => { const a = ageOf(c); return a === null || bucketOf(a) === undefined })
check('명단 전원 나이를 읽고 표의 칸에 든다', noAge.length === 0, noAge.join(','))

/** 🔴 판정 — 표 · 명단 · 그날 production 나이를 받아 문제 목록을 낸다(반례가 같은 함수를 부른다) */
function judgeComposition(roster: readonly string[], comp: typeof AUTHOR_ROSTER_COMPOSITION): { problems: string[]; rows: string[]; short: number } {
  const problems: string[] = []
  const rows: string[] = []
  let short = 0
  for (const b of comp) {
    const inRoster = roster.filter((c) => { const a = ageOf(c); return a !== null && a >= b.from && a <= b.to })
    if (b.fill) {
      if (inRoster.length < b.count) problems.push(`${b.label} ${inRoster.length} < 하한 ${b.count}`)
    } else {
      if (inRoster.length > b.count) problems.push(`${b.label} ${inRoster.length} > 목표 ${b.count}`)
      if (inRoster.length < b.count) {
        short += b.count - inRoster.length
        // 🔴 모자란 칸은 그 나이의 production Persona 를 전원 넣은 뒤에만 45세 이상으로 채운다
        const left = PRODUCTION_PERSONA_CODES.filter((c) => {
          const a = ageOf(c)
          return a !== null && a >= b.from && a <= b.to && !roster.includes(c)
        })
        if (left.length > 0) problems.push(`${b.label} 모자란데 명단 밖에 같은 나이 Persona 가 있다: ${left.join(',')}`)
      }
    }
    rows.push(`${b.label} ${inRoster.length}/${b.count}${b.fill ? '(하한)' : ''}`)
  }
  return { problems, rows, short }
}
const real = judgeComposition(AUTHOR_ROSTER, AUTHOR_ROSTER_COMPOSITION)
console.log(`     구성 ${real.rows.join(' · ')}`)
console.log(`     ${real.short === 0 ? '목표 표와 같다' : `44세 이하 ${real.short}명 모자람 → 45세 이상으로 채움(다음 밤에 바꾼다)`}`)
check('구성이 표를 따른다(44세 이하 칸 ≤ 목표 · 45세 이상 칸 ≥ 하한 · 모자란 칸은 그 나이 전원)', real.problems.length === 0, real.problems.join(' / '))
{
  // 반례 — 같은 판정이 잡는가
  const thirty = AUTHOR_ROSTER.find((c) => { const a = ageOf(c); return a !== null && a <= 44 })
  check('반례 — 44세 이하 한 명을 명단에서 빼면 "명단 밖에 같은 나이" 로 잡힌다',
    thirty !== undefined && judgeComposition(AUTHOR_ROSTER.filter((c) => c !== thirty), AUTHOR_ROSTER_COMPOSITION).problems.length > 0)
  const tight = AUTHOR_ROSTER_COMPOSITION.map((b) => (b.label === '56+' ? { ...b, count: 90 } : b))
  check('반례 — 45세 이상 하한을 못 채우면 잡힌다', judgeComposition(AUTHOR_ROSTER, tight).problems.length > 0)
  const over = AUTHOR_ROSTER_COMPOSITION.map((b) => (b.label === '35~39' ? { ...b, count: 1 } : b))
  check('반례 — 44세 이하 칸이 목표를 넘으면 잡힌다', judgeComposition(AUTHOR_ROSTER, over).problems.length > 0)
}

// ─────────────────────────────────────────────────────────
console.log('③ 크기 — 하루 편수 × 7 ÷ 주 상한')
// ─────────────────────────────────────────────────────────
// 🔴 사다리가 스스로 열 수 있는 맨 위 칸(`LADDER_TOP_STAGE`)의 프로필이다 — d100 은 (2026-12-07) 러너 단계가 됐지만 천장 밖이다.
//    천장을 d100 으로 여는 PR 은 이 검사가 그 칸으로 다시 재므로, 명단 · 주 상한이 받쳐 주지 않으면 여기서 빨갛다.
const top = RUNTIME_PROFILES[LADDER_TOP_STAGE]
const floor = Math.ceil((top.dailyTarget * 7) / top.postsPerWeek)
console.log(`     하루 ${top.dailyTarget} × 7 ÷ 주 ${top.postsPerWeek} = ${floor}`)
const usable = AUTHOR_ROSTER.filter((c) => production.has(c) && cardOf.has(c)).length
check(`명단 중 자리를 받을 수 있는 사람 ${usable} ≥ ${floor}`, usable >= floor)

// ─────────────────────────────────────────────────────────
console.log('④ 명단 밖 코드는 자리를 받지 못한다')
// ─────────────────────────────────────────────────────────
const roster = new Set(AUTHOR_ROSTER)
const nonRoster = PRODUCTION_PERSONA_CODES.filter((c) => !roster.has(c))
const allVoice = new Set([...PRODUCTION_PERSONA_CODES, 'P999'])
const eAll = authorEligibleOf(allVoice)
check('말투 전원 + 명단 밖 → 결과 = 명단 그대로', eAll.size === AUTHOR_ROSTER.length && AUTHOR_ROSTER.every((c) => eAll.has(c)))
check(`명단 밖 production ${nonRoster.length}명 · 모르는 코드는 결과에 없다`, [...nonRoster, 'P999'].every((c) => !eAll.has(c)))
const some = new Set([...AUTHOR_ROSTER.slice(0, 5), ...nonRoster, 'P999'])
const eSome = authorEligibleOf(some)
check('말투 ∩ 명단 — 말투가 선 명단 5명만', eSome.size === 5 && AUTHOR_ROSTER.slice(0, 5).every((c) => eSome.has(c)))
const eNull = authorEligibleOf(null)
check('말투를 모르면 명단 그대로(전원으로 넓히지 않는다)', eNull.size === AUTHOR_ROSTER.length && nonRoster.every((c) => !eNull.has(c)))
{
  // 🔴 실제 입구 — 생성 러너와 같은 `loadVoice` 를 읽는다(이 기기에 말투 정본이 없으면 명단 그대로)
  const { authorEligibleSet } = await import('./supply-process.mjs')
  const live = authorEligibleSet(new Date())
  check(`authorEligibleSet(지금) ${live.size}명 ⊆ 명단`, [...live].every((c) => roster.has(c)) && live.size > 0)
}

// ─────────────────────────────────────────────────────────
console.log('⑤ 배선 — 자리를 정하는 세 호출부')
// ─────────────────────────────────────────────────────────
const src = (f: string): string => readFileSync(f, 'utf-8')
const sp = src('scripts/supply-process.mts')
const shadow = src('scripts/lib/ops-shadow-cycle.mts')
check('여력 파일(writeSpeakerLoad)이 authorEligibleSet 을 부른다', sp.includes('scale, slotEligible: authorEligibleSet(RUN_AT),'))
check('회차 수요(snapshot)가 authorEligibleSet 을 부른다', sp.includes('dataDir: DATA_DIR, slotEligible: authorEligibleSet(now) })'))
check('그림자 회차가 authorEligibleSet 을 부른다', shadow.includes('const snap = await snapshot(db, { env, now, dataDir, slotEligible: authorEligibleSet(now) })'))
check('authorEligibleSet 이 명단 함수(authorEligibleOf)를 거친다', /export function authorEligibleSet[\s\S]{0,200}return authorEligibleOf\(/.test(sp))
check('다른 slotEligible 생산자가 없다 — 옛 voiceEligibleSet 0',
  !sp.includes('voiceEligibleSet') && !shadow.includes('voiceEligibleSet')
  && (sp.match(/slotEligible: (?!authorEligibleSet\(|opts\.slotEligible)/g) ?? []).length === 0)

console.log(`\n${fail === 0 ? '✅' : '🔴'} ${pass} pass · ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
