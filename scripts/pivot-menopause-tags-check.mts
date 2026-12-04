#!/usr/bin/env tsx
/**
 * check:pivot-menopause-tags — 옛 갱년기톡 #갱년기 태그 도구의 순수 검사(DB · 네트워크 0).
 *
 *   ① 태그 정본 · Tag 행 판정(없음 → tag:sync 먼저 · 이름 다름 · 꺼짐)
 *   ② 대상 선택 — 갱년기톡 공개 글만 · 이미 붙은 글 건너뜀(두 번 실행 0건)
 *   ③ 장부 — created 줄(createdAt) · intent 만 남은 글 · 깨진 줄
 *   ④ 되돌림 — 이 도구가 만든 그 행만(source OPERATOR · createdAt 같음) · 다시 붙은 행은 지우지 않음 · 재실행 0건
 *   ⑤ 연결 — 쓰는 표는 PostTag 하나(createMany · deleteMany) · Tag · Post 쓰기 0 · 쓰기 판정이 DB 접속보다 먼저
 * 운영 env 거절 판정은 공용 가드(pivot-write-guard)라 check:pivot-rollback-boards 가 잰다 — 여기서는 이 CLI 가 그 가드를 부르는지 본다.
 * 변이: scripts/pivot-tools-mutation.mts.
 */
import { existsSync, readFileSync } from 'node:fs'

import { parseJsonl } from './lib/pivot-write-guard.mjs'
import {
  MENOPAUSE_TAG, TAG_SOURCE, TAG_TARGET_WHERE, judgeTagRow, parseTagLedger, planTagExecute, planTagRestore, tagEntry,
} from './lib/pivot-menopause-tags.mjs'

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
const id = (n: number): string => `c${String(n).padStart(24, '0')}`

console.log('\n■ ① 태그 정본 · Tag 행')
{
  check('slug menopause · 이름 갱년기', same(MENOPAUSE_TAG, { slug: 'menopause', label: '갱년기' }))
  const tagsTs = 'src/lib/tags.ts'
  if (existsSync(tagsTs)) {
    check(`${tagsTs} 정본에 ['menopause', '갱년기'] 줄이 있다`, /\['menopause',\s*'갱년기'\]/.test(readFileSync(tagsTs, 'utf8')))
  } else {
    console.log(`  ⏸ ${tagsTs} 가 이 브랜치에 아직 없다(#930) — 합친 뒤 이 줄이 정본 대조로 바뀐다`)
  }
  const missing = judgeTagRow(null)
  check('Tag 행 없음 → 멈춤 · 「tag:sync 먼저」', !missing.ok && missing.problem.includes('tag:sync 먼저'))
  check('이름 다름 → 멈춤', !judgeTagRow({ id: 't1', slug: 'menopause', label: '폐경', active: true }).ok)
  check('꺼진 행 → 멈춤', !judgeTagRow({ id: 't1', slug: 'menopause', label: '갱년기', active: false }).ok)
  const ok = judgeTagRow({ id: 't1', slug: 'menopause', label: '갱년기', active: true })
  check('정상 → tagId', ok.ok && ok.tagId === 't1')
  check('source = OPERATOR(운영자가 붙임)', TAG_SOURCE === 'OPERATOR')
}

console.log('\n■ ② 대상 선택')
{
  check('대상 where = 갱년기톡 · 공개', same(TAG_TARGET_WHERE, { boardType: 'MENOPAUSE', status: 'PUBLISHED' }))
  const plan = planTagExecute([id(1), id(2), id(3), id(4), id(5)], [
    { id: id(1), boardType: 'MENOPAUSE', status: 'PUBLISHED' },
    { id: id(2), boardType: 'MENOPAUSE', status: 'PUBLISHED' },
    { id: id(3), boardType: 'MENOPAUSE', status: 'HIDDEN' },
    { id: id(4), boardType: 'FREE', status: 'PUBLISHED' },
  ], new Set([id(2)]))
  check('붙일 것 = 공개 갱년기톡 글 중 태그 없는 글', same(plan.add, [id(1)]))
  check('이미 붙음 = 건너뜀', same(plan.already, [id(2)]))
  check('🔴 숨김 · 다른 게시판 = 붙이지 않음', same(plan.notTarget.map((n) => n.id), [id(3), id(4)]))
  check('없는 글 = notFound', same(plan.notFound, [id(5)]))
  const rerun = planTagExecute([id(1)], [{ id: id(1), boardType: 'MENOPAUSE', status: 'PUBLISHED' }], new Set([id(1)]))
  check('재실행 → 0건', rerun.add.length === 0 && rerun.already.length === 1)
}

console.log('\n■ ③ 장부')
{
  const at = new Date('2026-12-03T14:00:00.000Z')
  const made = new Date('2026-12-03T14:00:01.234Z')
  const intent = tagEntry('intent', id(1), 't1', at)
  check('intent 줄 = v · tool · kind · postId · tagId · source · 시각(createdAt 없음)',
    same(intent, { v: 1, tool: 'pivot-menopause-tags', kind: 'intent', postId: id(1), tagId: 't1', source: 'OPERATOR', at: at.toISOString() }))
  const rows = [intent, tagEntry('created', id(1), 't1', at, made), tagEntry('intent', id(2), 't1', at)]
  const l = parseTagLedger(parseJsonl(rows.map((r) => JSON.stringify(r)).join('\n')).rows)
  check('created 줄 → 지울 행(createdAt 포함)', l.problems.length === 0 && same(l.created, [{ postId: id(1), tagId: 't1', createdAt: made.toISOString() }]))
  check('intent 만 있는 글 → 따로 보인다(지우지 않는다)', same(l.intentOnly, [id(2)]))
  const bad = parseTagLedger([
    { ...intent, tool: 'pivot-rollback-boards' },
    { ...intent, source: 'AUTO' },
    { ...intent, kind: 'created' },
    { ...intent, postId: '../x' },
  ])
  check('다른 도구 · source AUTO · createdAt 없는 created · id 모양 아님 → problems 4', bad.problems.length === 4 && bad.created.length === 0)
}

console.log('\n■ ④ 되돌림 — 이 도구가 만든 그 행만')
{
  const t = '2026-12-03T14:00:01.234Z'
  const created = [
    { postId: id(1), tagId: 't1', createdAt: t },
    { postId: id(2), tagId: 't1', createdAt: t },
    { postId: id(3), tagId: 't1', createdAt: t },
    { postId: id(4), tagId: 't1', createdAt: t },
  ]
  const plan = planTagRestore(created, [
    { postId: id(1), tagId: 't1', source: 'OPERATOR', createdAt: new Date(t) },
    { postId: id(3), tagId: 't1', source: 'OPERATOR', createdAt: new Date('2026-12-04T00:00:00.000Z') },
    { postId: id(4), tagId: 't1', source: 'MEMBER', createdAt: new Date(t) },
  ])
  check('지울 것 = source · createdAt 이 장부와 같은 행', same(plan.remove.map((r) => r.postId), [id(1)]))
  check('이미 없음 = 건너뜀', same(plan.gone.map((r) => r.postId), [id(2)]))
  check('🔴 다시 붙은 행(createdAt 다름) · 다른 손(source 다름) = 지우지 않음', same(plan.changed.map((r) => r.postId), [id(3), id(4)]))
  const again = planTagRestore(created, [])
  check('되돌림 재실행 → 0건', again.remove.length === 0 && again.gone.length === 4)
}

console.log('\n■ ⑤ 연결')
{
  const cli = code('scripts/pivot-menopause-tags.mts')
  const writes = cli.match(/\.(\w+)\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\(/g) ?? []
  check('🔴 쓰기 호출 = postTag.createMany 1 · postTag.deleteMany 1 뿐(Tag · Post · 다른 표 쓰기 0)',
    same([...writes].sort(), ['.postTag.createMany(', '.postTag.deleteMany(']), writes.join(','))
  check('createMany 는 skipDuplicates · source TAG_SOURCE · 만든 수가 계획과 다르면 되돌림',
    /skipDuplicates: true/.test(cli) && /source: TAG_SOURCE/.test(cli) && /if \(made\.count !== plan\.add\.length\) throw new Error\(RACE\)/.test(cli))
  check('deleteMany 는 장부 행 하나씩 · source · createdAt 조건 · 1건이 아니면 되돌림',
    /deleteMany\(\{ where: \{ postId: r\.postId, tagId: r\.tagId, source: TAG_SOURCE, createdAt: new Date\(r\.createdAt\) \} \}\)/.test(cli)
    && /if \(d\.count !== 1\) throw new Error\(RACE\)/.test(cli))
  check('raw SQL 0', !/\$executeRaw|\$queryRaw/.test(cli))
  const judgeAt = cli.indexOf('const w = judgeWrite(')
  const refuseAt = cli.indexOf('if (!w.ok) return stop(')
  const connectAt = cli.indexOf('new PrismaClient()')
  check('🔴 공용 가드 judgeWrite → 거절 return → 그 뒤에 DB 접속', judgeAt > 0 && refuseAt > judgeAt && connectAt > refuseAt)
  check('env 판정은 process.env 만', /classifyDbEnv\(process\.env\)/.test(cli) && !/fillDbConnection|dotenv|readEnvKeys|readFileSync\([^)]*\.env/.test(cli))
  check('Tag 행이 없으면 게이트 · execute 모두 멈춘다(readTag → judgeTagRow)', (cli.match(/const tag = await readTag\(prisma\)/g) ?? []).length === 2
    && (cli.match(/if \(!tag\.ok\)/g) ?? []).length === 2)
  check('intent 줄이 트랜잭션보다 먼저 · created 줄은 커밋 뒤', cli.indexOf("tagEntry('intent'") < cli.indexOf('prisma.$transaction(')
    && cli.indexOf("tagEntry('created'") > cli.indexOf('prisma.$transaction('))
}

console.log(`\n${fail === 0 ? '✅' : '🔴'} pivot-menopause-tags-check: ${pass} 통과 · ${fail} 실패`)
process.exitCode = fail === 0 ? 0 : 1
