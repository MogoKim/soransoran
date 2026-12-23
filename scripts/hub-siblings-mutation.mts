#!/usr/bin/env tsx
/**
 * 허브 형제 **변이 시험** — 차단 필터 줄을 지우면 hub-siblings-check 의 ① 이, 나이 가드를 지우면 ⑦ 이 FAIL 하는가.
 *
 *   DATABASE_URL=… DIRECT_URL=… SORAN_ISOLATED_DB=yes-throwaway npm run check:hub-siblings-mutation
 *
 * 🔴 worktree 를 고치지 않는다. tags.ts 사본을 OS 임시 디렉터리에 쓰고(`@/` import 는 절대 경로로 바꾼다)
 *    hub-siblings-check.mts 에 HUB_SIBLINGS_MODULE 로 주입한다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 변이가 「① 의 단언」으로 잡혀야 한다 — 다른 이유(오류 · 다른 단언)로 FAIL 하면 차단 필터를 지킨 증거가 아니다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '..', 'src')
const source = readFileSync(join(srcDir, 'lib', 'queries', 'tags.ts'), 'utf-8')
  .replace(/from '@\/([^']+)'/g, (_m, p: string) => `from '${join(srcDir, p)}'`)

const BLOCK_FILTER = '    ...(args.blockedIds.length ? { authorId: { notIn: [...args.blockedIds] } } : {}),\n'
const BLOCK_ASSERT = '차단 목록을 넘기면 차단한 작성자의 글이 없다'
const hubsSource = readFileSync(join(srcDir, 'content', 'hubs.ts'), 'utf-8')
const AGE_GUARD = '  return AGE_IN_TITLE.test(title) ? MAGAZINE_LINK_NEUTRAL_LABEL : title\n'
const AGE_ASSERT = '대표 매거진 링크 글자에 나이 0(제목에 나이가 있으면 중립 글자)'

const dir = mkdtempSync(join(tmpdir(), 'hub-siblings-mut-'))
const run = (code: string, tag: string, hubsCode?: string): { status: number; out: string } => {
  const file = join(dir, `tags-${tag}.ts`)
  writeFileSync(file, code)
  const env: NodeJS.ProcessEnv = { ...process.env, HUB_SIBLINGS_MODULE: file }
  if (hubsCode !== undefined) {
    const hubsFile = join(dir, `hubs-${tag}.ts`)
    writeFileSync(hubsFile, hubsCode)
    env.HUBS_MODULE = hubsFile
  }
  const r = spawnSync('npx', ['tsx', '--tsconfig', join(here, '../tsconfig.ops.json'), join(here, 'hub-siblings-check.mts')], {
    env,
    encoding: 'utf-8',
  })
  return { status: r.status ?? 99, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

let bad = 0
try {
  const base = run(source, 'base')
  console.log(`${base.status === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base.status})`)
  if (base.status !== 0) {
    bad += 1
    console.log(base.out)
  }
  if (!source.includes(BLOCK_FILTER)) {
    bad += 1
    console.log('❌ [차단 필터 줄 삭제] 변이 자리를 찾지 못했다 — 하네스가 낡았다')
  } else {
    const m = run(source.replace(BLOCK_FILTER, ''), 'no-block')
    const killedByAssert = m.status === 1 && m.out.includes(`🔴 ${BLOCK_ASSERT}`)
    if (!killedByAssert) bad += 1
    console.log(`${killedByAssert ? '✅' : '❌'} [차단 필터 줄 삭제] → ${killedByAssert ? '① 이 잡았다' : '🔴 살아남았거나 ① 이 아닌 이유로 멈췄다'} (exit ${m.status})`)
    if (!killedByAssert) console.log(m.out)
  }
  if (!hubsSource.includes(AGE_GUARD)) {
    bad += 1
    console.log('❌ [나이 가드 삭제] 변이 자리를 찾지 못했다 — 하네스가 낡았다')
  } else {
    const m = run(source, 'no-age-guard', hubsSource.replace(AGE_GUARD, '  return title\n'))
    const killedByAssert = m.status === 1 && m.out.includes(`🔴 ${AGE_ASSERT}`)
    if (!killedByAssert) bad += 1
    console.log(`${killedByAssert ? '✅' : '❌'} [나이 가드 삭제] → ${killedByAssert ? '⑦ 이 잡았다' : '🔴 살아남았거나 ⑦ 이 아닌 이유로 멈췄다'} (exit ${m.status})`)
    if (!killedByAssert) console.log(m.out)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 2개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
