#!/usr/bin/env tsx
/**
 * check:pivot-rollback-boards — R3 게시판 되돌림 도구 · 공용 쓰기 가드의 순수 검사(DB · 네트워크 0).
 *
 *   ① 인자 — 세 모드 · 모르는 플래그 · 빈 값 · 모드와 안 맞는 짝 거절
 *   ② 운영 env 거절 — 격리 셋(sentinel · localhost · soran_test)이 아니면 운영 · 쓰기는 --production + 지문 일치일 때만
 *   ③ 대상 선택 — 새 다섯(정본 표 writable) → FREE · 이미 FREE 는 건너뜀 · 옛 게시판 · 매거진은 건드리지 않음
 *   ④ 장부 — 줄 쓰기 · 읽기 · 깨진 줄 · 한 id 에 앞 값 둘 · 되살림 계획(두 번 실행 0건)
 *   ⑤ 판정 — judgePivotRollbackMove 짝 둘뿐 · 어드민 이동 판정(judgeBoardMove)은 그대로
 *   ⑥ 연결 — CLI 가 정본 트랜잭션(movePostBoardForPivotRollbackTx)만 부르고 · 쓰기 판정이 DB 접속보다 먼저
 *
 * 변이: scripts/pivot-tools-mutation.mts 가 막는 줄을 지워 이 검사가 FAIL 하는지 본다.
 */
import { readFileSync } from 'node:fs'

import { BOARD_REGISTRY } from '../src/lib/board-registry'
import {
  PIVOT_NEW_BOARD_TYPES, PIVOT_ROLLBACK_BOARD, judgeBoardMove, judgePivotRollbackMove, type BoardMoveFacts,
} from '../src/lib/board-move'
import {
  classifyDbEnv, digestOf, judgeWrite, parseIdsFile, parseJsonl, parseToolArgs,
} from './lib/pivot-write-guard.mjs'
import {
  R3_TARGET_WHERE, defaultLedgerPath, parseR3Ledger, planExecute, planRestore, r3Entry,
} from './lib/pivot-rollback-boards.mjs'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) pass += 1
  else fail += 1
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const code = (f: string): string =>
  readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

// 글 id(cuid 모양) 만들기
const id = (n: number): string => `c${String(n).padStart(24, '0')}`

console.log('\n■ ① 인자')
{
  const g = parseToolArgs([])
  check('인자 없음 = 게이트', g.ok && g.args.mode === 'gate')
  const e = parseToolArgs(['--execute', '--ids=/x/ids.txt'])
  check('--execute --ids = 쓰기 모드 · ids 경로', e.ok && e.args.mode === 'execute' && e.args.ids === '/x/ids.txt' && !e.args.production)
  const r = parseToolArgs(['--restore', '--ledger=/x/l.jsonl', '--production', '--confirm=abc'])
  check('--restore --ledger --production --confirm', r.ok && r.args.mode === 'restore' && r.args.production && r.args.confirm === 'abc')
  check('--execute 에 --ids 없음 → 거절', !parseToolArgs(['--execute']).ok)
  check('--restore 에 --ledger 없음 → 거절', !parseToolArgs(['--restore']).ok)
  check('--execute + --restore → 거절', !parseToolArgs(['--execute', '--restore', '--ids=a', '--ledger=b']).ok)
  check('모르는 플래그(오타 --exeucte · --confirm-production) → 거절(조용히 게이트로 가지 않는다)', !parseToolArgs(['--exeucte']).ok && !parseToolArgs(['--confirm-production=x']).ok)
  check('빈 값 --ids= → 거절', !parseToolArgs(['--execute', '--ids=']).ok)
  check('게이트에 --production → 거절', !parseToolArgs(['--production']).ok)
  check('게이트에 --ids → 거절', !parseToolArgs(['--ids=a']).ok)
  check('--restore 에 --ids → 거절', !parseToolArgs(['--restore', '--ledger=b', '--ids=a']).ok)
}

console.log('\n■ ② 운영 env 거절')
{
  const ISO = 'postgresql://postgres@127.0.0.1:54331/soran_test'
  const PROD = 'postgresql://u:p@db.example.supabase.co:5432/postgres'
  check('격리 셋 = isolated', classifyDbEnv({ DATABASE_URL: ISO, SORAN_ISOLATED_DB: 'yes-throwaway' }).kind === 'isolated')
  check('sentinel 없는 localhost soran_test = 운영으로 본다', classifyDbEnv({ DATABASE_URL: ISO }).kind === 'production')
  check('운영 주소 = production', classifyDbEnv({ DATABASE_URL: PROD }).kind === 'production')
  check('운영 주소 + sentinel = 모순(전부 거절)', classifyDbEnv({ DATABASE_URL: PROD, SORAN_ISOLATED_DB: 'yes-throwaway' }).kind === 'contradiction')
  check('localhost 다른 DB 이름 + sentinel = 모순', classifyDbEnv({ DATABASE_URL: 'postgresql://postgres@127.0.0.1:5432/postgres', SORAN_ISOLATED_DB: 'yes-throwaway' }).kind === 'contradiction')
  check('DATABASE_URL 없음 = missing', classifyDbEnv({}).kind === 'missing')

  const digest = digestOf([id(1), id(2)])
  const prod = classifyDbEnv({ DATABASE_URL: PROD })
  const iso = classifyDbEnv({ DATABASE_URL: ISO, SORAN_ISOLATED_DB: 'yes-throwaway' })
  check('🔴 운영 · 플래그 없음 → 거절', !judgeWrite({ env: prod, production: false, confirm: null, digest }).ok)
  check('🔴 운영 · --production 만 → 거절', !judgeWrite({ env: prod, production: true, confirm: null, digest }).ok)
  check('🔴 운영 · --confirm 만(지문 맞음) → 거절', !judgeWrite({ env: prod, production: false, confirm: digest, digest }).ok)
  check('🔴 운영 · 지문 다름 → 거절', !judgeWrite({ env: prod, production: true, confirm: digestOf([id(1)]), digest }).ok)
  check('운영 · --production + 지문 맞음 → 열림', judgeWrite({ env: prod, production: true, confirm: digest, digest }).ok)
  check('격리 · 플래그 없음 → 열림', judgeWrite({ env: iso, production: false, confirm: null, digest }).ok)
  check('격리 · --production → 거절(어느 DB 인지 다시 본다)', !judgeWrite({ env: iso, production: true, confirm: digest, digest }).ok)
  check('모순 · missing → 거절', !judgeWrite({ env: classifyDbEnv({ DATABASE_URL: PROD, SORAN_ISOLATED_DB: 'yes-throwaway' }), production: true, confirm: digest, digest }).ok
    && !judgeWrite({ env: { kind: 'missing' }, production: false, confirm: null, digest }).ok)
  const refused = judgeWrite({ env: prod, production: true, confirm: null, digest })
  check('거절 메시지가 이 실행의 지문을 알려 준다', !refused.ok && refused.problems.some((p) => p.includes(digest)))
  check('지문 — 순서 · 중복과 무관 · 집합이 다르면 다름',
    digestOf([id(2), id(1), id(1)]) === digest && digestOf([id(1), id(3)]) !== digest && /^[0-9a-f]{16}$/.test(digest))
}

console.log('\n■ ③ 대상 선택')
{
  const regWritable = BOARD_REGISTRY.filter((b) => b.writable).map((b) => b.type)
  check('새 다섯 = 정본 표 writable 칸(스위치 무관) = THIRTIES · FORTIES · FIFTIES_PLUS · BEAUTY · ENT',
    same([...PIVOT_NEW_BOARD_TYPES], regWritable) && same([...PIVOT_NEW_BOARD_TYPES].sort(), ['BEAUTY', 'ENT', 'FIFTIES_PLUS', 'FORTIES', 'THIRTIES']))
  check('게이트 where = boardType ∈ 새 다섯(옛 둘 · 매거진 없음)',
    same(R3_TARGET_WHERE, { boardType: { in: [...PIVOT_NEW_BOARD_TYPES] } }) && !R3_TARGET_WHERE.boardType.in.some((b) => ['FREE', 'MENOPAUSE', 'MAGAZINE'].includes(b)))
  check('되돌림 목적지 = FREE', PIVOT_ROLLBACK_BOARD === 'FREE')
  const plan = planExecute([id(1), id(2), id(3), id(4), id(5)], [
    { id: id(1), boardType: 'THIRTIES' }, { id: id(2), boardType: 'FREE' }, { id: id(3), boardType: 'MENOPAUSE' },
    { id: id(4), boardType: 'ENT' },
  ])
  check('옮길 것 = 새 다섯 글만 · 앞 값 함께', same(plan.move, [{ id: id(1), from: 'THIRTIES' }, { id: id(4), from: 'ENT' }]))
  check('이미 FREE = 건너뜀(두 번 실행 안전)', same(plan.already, [id(2)]))
  check('옛 갱년기톡 = 건드리지 않음', same(plan.notTarget, [{ id: id(3), boardType: 'MENOPAUSE' }]))
  check('없는 글 = notFound', same(plan.notFound, [id(5)]))
  const rerun = planExecute([id(1), id(4)], [{ id: id(1), boardType: 'FREE' }, { id: id(4), boardType: 'FREE' }])
  check('재실행(전부 FREE) → 옮길 것 0', rerun.move.length === 0 && rerun.already.length === 2)
  const ids = parseIdsFile(`# 머리\n${id(1)}\n\n${id(2)}\n${id(1)}\n`)
  check('id 파일 — # 줄 · 빈 줄 건너뜀 · 중복 하나로', same(ids, { ids: [id(1), id(2)], problems: [] }))
  check('id 파일 — 모양이 아닌 줄은 problems(경로 · 따옴표 · SQL 조각)',
    parseIdsFile("../etc/passwd\n'x' OR 1=1\n").problems.length === 2)
}

console.log('\n■ ④ 장부')
{
  const at = new Date('2026-12-03T14:00:00.000Z')
  const e = r3Entry('intent', id(1), 'FORTIES', at)
  check('장부 줄 = v · tool · kind · id · 앞 boardType · to FREE · 시각',
    same(e, { v: 1, tool: 'pivot-rollback-boards', kind: 'intent', id: id(1), from: 'FORTIES', to: 'FREE', at: at.toISOString() }))
  const text = [e, r3Entry('moved', id(1), 'FORTIES', at), r3Entry('intent', id(2), 'BEAUTY', at), r3Entry('refused', id(3), 'ENT', at, 'STALE')]
    .map((x) => JSON.stringify(x)).join('\n')
  const j = parseJsonl(text)
  const l = parseR3Ledger(j.rows)
  check('장부 읽기 → id → 앞 게시판', j.problems.length === 0 && l.problems.length === 0
    && same([...l.fromById.entries()], [[id(1), 'FORTIES'], [id(2), 'BEAUTY'], [id(3), 'ENT']]))
  check('깨진 JSON 줄 → problems', parseJsonl('{"a":1}\nnot-json\n').problems.length === 1)
  const bad = parseR3Ledger([
    { ...e, tool: 'other' },
    { ...e, from: 'MENOPAUSE' },
    { ...e, to: 'MENOPAUSE' },
    { ...e, id: 'x y' },
  ])
  check('다른 도구 · 앞 값이 새 다섯 아님 · 목적지 FREE 아님 · id 모양 아님 → problems 4', bad.problems.length === 4 && bad.fromById.size === 0)
  const conflict = parseR3Ledger([r3Entry('intent', id(1), 'FORTIES', at), r3Entry('intent', id(1), 'THIRTIES', at)])
  check('🔴 한 id 에 앞 값 둘 → 그 id 는 되살리지 않고 problems', conflict.fromById.size === 0 && conflict.problems.length === 1)

  const plan = planRestore(l.fromById, [
    { id: id(1), boardType: 'FREE' }, { id: id(2), boardType: 'BEAUTY' }, { id: id(3), boardType: 'MENOPAUSE' },
  ])
  check('되살림 = FREE 인 글을 장부의 앞 게시판으로', same(plan.restore, [{ id: id(1), to: 'FORTIES' }]))
  check('이미 앞 게시판 = 건너뜀', same(plan.already, [id(2)]))
  check('그 사이 다른 곳 = 건드리지 않음', same(plan.elsewhere, [{ id: id(3), boardType: 'MENOPAUSE' }]))
  const again = planRestore(l.fromById, [{ id: id(1), boardType: 'FORTIES' }, { id: id(2), boardType: 'BEAUTY' }, { id: id(3), boardType: 'ENT' }])
  check('되살림 재실행 → 0건', again.restore.length === 0 && again.already.length === 3)
  check('기본 장부 경로 = id 파일 옆', defaultLedgerPath('/w/pivot-r3-ids-x.txt') === '/w/pivot-r3-ids-x.ledger.jsonl')
}

console.log('\n■ ⑤ 판정')
{
  for (const b of PIVOT_NEW_BOARD_TYPES) {
    const r = judgePivotRollbackMove(b, 'FREE')
    const back = judgePivotRollbackMove('FREE', b)
    check(`${b} → FREE (rollback) · FREE → ${b} (restore)`, r.ok && r.direction === 'rollback' && back.ok && back.direction === 'restore' && back.to === b)
  }
  check('🔴 옛 갱년기톡 → FREE 거절(되돌림이 옛 글을 옮기지 않는다)', !judgePivotRollbackMove('MENOPAUSE', 'FREE').ok)
  check('🔴 FREE → MENOPAUSE · MAGAZINE 거절', !judgePivotRollbackMove('FREE', 'MENOPAUSE').ok && !judgePivotRollbackMove('FREE', 'MAGAZINE').ok)
  check('🔴 새 → 새(THIRTIES → FORTIES) 거절', !judgePivotRollbackMove('THIRTIES', 'FORTIES').ok)
  check('🔴 FREE → FREE · 이상한 값 거절', !judgePivotRollbackMove('FREE', 'FREE').ok && !judgePivotRollbackMove('THIRTIES', 'free').ok && !judgePivotRollbackMove('THIRTIES', null).ok)
  // 어드민 이동 판정은 그대로 — Persona 글은 여전히 막힌다(되돌림 판정이 어드민 화면으로 새지 않는다)
  const persona: BoardMoveFacts = {
    boardType: 'FREE', status: 'PUBLISHED', personaId: 'p1', microSeedLane: false, originalQueueLinked: true, greeting: false, openPersonaCandidates: 0,
  }
  const v = judgeBoardMove(persona, 'MENOPAUSE')
  check('어드민 이동(judgeBoardMove) — Persona · 오리지널 큐 글은 여전히 막힘', !v.ok)
}

console.log('\n■ ⑥ 연결 — 정본 트랜잭션만 · 쓰기 판정이 DB 접속보다 먼저')
{
  const cli = code('scripts/pivot-rollback-boards.mts')
  const calls = cli.match(/movePostBoardForPivotRollbackTx\(prisma,/g) ?? []
  check('CLI 쓰기 = movePostBoardForPivotRollbackTx 두 곳(execute · restore)', calls.length === 2)
  check('🔴 CLI 가 직접 쓰지 않는다 — post/postTag/comment update · create · delete · $transaction · executeRaw 0',
    !/\.(post|postTag|comment|tag)\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\(/.test(cli)
    && !/\$transaction\(|\$executeRaw|\$queryRaw/.test(cli))
  const judgeAt = cli.indexOf('const w = judgeWrite(')
  const refuseAt = cli.indexOf('if (!w.ok) return stop(')
  const connectAt = cli.indexOf('new PrismaClient()')
  check('🔴 쓰기 판정(judgeWrite) → 거절 return → 그 뒤에 DB 접속', judgeAt > 0 && refuseAt > judgeAt && connectAt > refuseAt)
  check('env 판정은 process.env 의 DATABASE_URL 만 — .env 파일 · canonical env 를 읽지 않는다',
    /classifyDbEnv\(process\.env\)/.test(cli) && !/fillDbConnection|dotenv|readEnvKeys|readFileSync\([^)]*\.env/.test(cli))
  check('장부 intent 가 쓰기보다 먼저', cli.indexOf("r3Entry('intent'") > 0 && cli.indexOf("r3Entry('intent'") < cli.indexOf('movePostBoardForPivotRollbackTx(prisma'))
  check('게이트 id 파일은 덮어쓰지 않는다(flag wx)', /flag: 'wx'/.test(cli))
  check('🔴 DB 주소를 찍지 않는다', !/console\.\w+\([^)]*DATABASE_URL/.test(cli) && !/say\([^)]*DATABASE_URL/.test(cli))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} pivot-rollback-boards-check: ${pass} 통과 · ${fail} 실패`)
process.exitCode = fail === 0 ? 0 : 1
