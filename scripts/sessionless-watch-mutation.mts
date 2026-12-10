#!/usr/bin/env tsx
/**
 * 세션 없이 도는 확인 **변이 시험** — 막는 줄 하나를 바꾸면 `sessionless-watch-check` 가 반드시 FAIL 해야 한다
 *
 *   npx tsx scripts/sessionless-watch-mutation.mts
 *
 * 🔴 worktree 를 고치지 않는다. 판정 · IO · runner-recover 의 사본을 OS 임시 디렉터리에 쓰고(IO 사본의 판정 import 는 판정 사본으로 ·
 *    나머지 상대 import 는 절대 경로로) 검사에 `WATCH_JUDGE_MODULE` · `WATCH_RUN_MODULE` · `WATCH_RECOVER_FILE` 로 주입한다.
 * 🔴 먼저 변이 없는 사본이 PASS 하는지 본다 — 하네스가 늘 FAIL 이면 변이 시험은 아무것도 증명하지 않는다.
 * 🔴 변이 자리(from)는 정확히 1곳이어야 한다 — 0곳이면 하네스가 낡은 것이다(죽은 방어).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
type Mod = 'judge' | 'run' | 'recover'
const SRC: Record<Mod, string> = {
  judge: join(here, '../src/lib/sessionless-watch.ts'),
  run: join(here, 'lib/sessionless-watch-run.mts'),
  recover: join(here, 'runner-recover.mts'),
}
const OUT: Record<Mod, string> = { judge: 'sessionless-watch', run: 'sessionless-watch-run', recover: 'runner-recover' }
const EXT: Record<Mod, string> = { judge: '.ts', run: '.mts', recover: '.mts' }

type Mutation = { name: string; mod: Mod; from: string; to: string }
const NOTE_X = "{ title: 'x', reason: 'x', next: 'x' }"
const MUTATIONS: Mutation[] = [
  // ── 판정: 시각 창 ──
  { name: '🔴 저녁 창을 배포 뒤까지 넓힘', mod: 'judge', from: 'W1_PRE: [20 * 60 + 15, 22 * 60 + 30],', to: 'W1_PRE: [20 * 60 + 15, 23 * 60 + 30],' },
  { name: '아침 창을 늘림', mod: 'judge', from: 'W1_AM: [8 * 60 + 30, 10 * 60],', to: 'W1_AM: [8 * 60 + 30, 11 * 60],' },
  { name: '🔴 배포 창을 자정부터(배포 · post-check 중 헛알림)', mod: 'judge', from: 'W2_DEPLOY: [1 * 60 + 15, 7 * 60],', to: 'W2_DEPLOY: [0, 7 * 60],' },
  { name: '🔴 발행 창을 하루 종일(밤 공백 헛알림)', mod: 'judge', from: 'W3_PUBLISH: [9 * 60, 23 * 60],', to: 'W3_PUBLISH: [0, 24 * 60],' },
  // ── 판정: 하루 한 번 ──
  { name: '🔴 하루 한 번 표식 무시', mod: 'judge', from: "    if (f.files.has(marker)) { notes.push(`${code} 오늘 이미 알렸다`); return }\n", to: '' },
  { name: '🔴 W2 표식을 배포 밤이 아닌 오늘 날짜로', mod: 'judge', from: "    else once(night, 'W2_DEPLOY', {", to: "    else once(today, 'W2_DEPLOY', {" },
  // ── 판정: W1 ──
  { name: '🔴 어제 · 다른 회차 신호로 오늘을 채움', mod: 'judge',
    from: '    if (f.files.has(beatFileOf(today, slot)))', to: "    if ([...f.files].some((n) => n.startsWith('beat-')))" },
  { name: '설치 전 회차도 봄', mod: 'judge', from: '    if (f.watchSinceMs === null || f.watchSinceMs > slotAt)', to: '    if (false)' },
  // ── 판정: W2 ──
  { name: '🔴 git 을 못 읽음(모름)을 「다름」으로 읽음', mod: 'judge',
    from: "    else if (f.deploy === null) notes.push('W2 git 을 읽지 못했다 — 모름(알림 아님)')",
    to: `    else if (f.deploy === null) once(night, 'W2_DEPLOY', ${NOTE_X})` },
  { name: '🔴 22:30 뒤 합친 것도 놓침으로', mod: 'judge', from: '    else if (f.deploy.mainCommittedAtMs >= cutoff)', to: '    else if (false)' },
  { name: '🔴 보류 표식을 오늘 날짜로 읽음', mod: 'judge', from: '    else if (f.files.has(holdFileOf(night)))', to: '    else if (f.files.has(holdFileOf(today)))' },
  // ── 판정: W3 ──
  { name: '3시간 경계 포함', mod: 'judge', from: '<= PUBLISH_STALL_MS', to: '< PUBLISH_STALL_MS' },
  { name: '🔴 공개 시각 모름을 멈춤으로', mod: 'judge',
    from: "    if (f.lastPersonaPostAtMs === null) notes.push('W3 마지막 공개 시각을 읽지 못했다 — 모름(알림 아님)')",
    to: `    if (f.lastPersonaPostAtMs === null) once(today, 'W3_PUBLISH', ${NOTE_X})` },
  // ── IO ──
  { name: '🔴 dry-run 에도 설치 표식을 씀', mod: 'run', from: '  if (watchSinceMs === null && apply) {', to: '  if (watchSinceMs === null) {' },
  { name: '🔴 dry-run 에 진짜 전송', mod: 'run', from: '    const r = await sendAlert(a, !apply)', to: '    const r = await sendAlert(a, false)' },
  { name: '🔴 전송 실패에도 하루 한 번 표식(다음 회차가 다시 안 보냄)', mod: 'run', from: '    if (r.sent && apply) writeFileAtomic', to: '    if (apply) writeFileAtomic' },
  { name: '🔴 git 실패를 「다름」 재료로', mod: 'run',
    from: '  } catch { return null }\n}\n\n/** W3',
    to: "  } catch { return { runtimeHead: 'a'.repeat(40), mainHead: 'b'.repeat(40), mainCommittedAtMs: 1 } }\n}\n\n/** W3" },
  { name: '🔴 배포 잠금 무시(배포 중 fetch)', mod: 'run', from: "inWindow('W2_DEPLOY', nowMs) && !locked ?", to: "inWindow('W2_DEPLOY', nowMs) ?" },
  { name: '🔴 창 밖에서도 DB 를 읽음', mod: 'run', from: "const lastPersonaPostAtMs = inWindow('W3_PUBLISH', nowMs) ? await", to: 'const lastPersonaPostAtMs = true ? await' },
  // ── runner-recover 연결 ──
  { name: '🔴 확인 실패가 복구 종료 코드를 바꿈', mod: 'recover',
    from: '} catch (e) {\n  console.log(`   🔴 세션 없이 도는 확인 실패', to: '} catch (e) {\n  failed += 1\n  console.log(`   🔴 세션 없이 도는 확인 실패' },
  { name: '🔴 확인 단계가 늘 apply', mod: 'recover', from: 'runSessionlessWatch({ apply: APPLY, now: NOW })', to: 'runSessionlessWatch({ apply: true, now: NOW })' },
]

const dir = mkdtempSync(join(tmpdir(), 'sessionless-watch-mut-'))
const pathOf = (m: Mod, tag: string): string => join(dir, `${OUT[m]}-${tag}${EXT[m]}`)
const sources: Record<Mod, string> = { judge: readFileSync(SRC.judge, 'utf-8'), run: readFileSync(SRC.run, 'utf-8'), recover: readFileSync(SRC.recover, 'utf-8') }
const run = (code: Record<Mod, string>, tag: string): number => {
  const libDir = join(here, 'lib')
  const runCode = code.run
    .replace("from '../../src/lib/sessionless-watch'", `from '${pathOf('judge', tag)}'`)
    .replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${join(libDir, p)}'`)
  writeFileSync(pathOf('judge', tag), code.judge)
  writeFileSync(pathOf('run', tag), runCode)
  writeFileSync(pathOf('recover', tag), code.recover)
  const env = { WATCH_JUDGE_MODULE: pathOf('judge', tag), WATCH_RUN_MODULE: pathOf('run', tag), WATCH_RECOVER_FILE: pathOf('recover', tag) }
  const r = spawnSync('npx', ['tsx', join(here, 'sessionless-watch-check.mts')], { env: { ...process.env, ...env }, encoding: 'utf-8' })
  return r.status ?? 99
}

let bad = 0
try {
  if (sources.run.split("from '../../src/lib/sessionless-watch'").length - 1 !== 1) {
    bad++
    console.log('❌ IO 모듈의 판정 import 자리가 1곳이 아니다 — 하네스가 낡았다')
  }
  const base = run(sources, 'base')
  console.log(`${base === 0 ? '✅' : '❌'} 변이 없는 사본 → PASS (exit ${base})`)
  if (base !== 0) bad++
  MUTATIONS.forEach((m, i) => {
    const n = sources[m.mod].split(m.from).length - 1
    if (n !== 1) {
      bad++
      console.log(`❌ [${m.name}] 변이 자리가 ${n}곳이다(1곳이어야 한다) — 하네스가 낡았다`)
      return
    }
    const code = run({ ...sources, [m.mod]: sources[m.mod].replace(m.from, m.to) }, String(i))
    const killed = code !== 0
    if (!killed) bad++
    console.log(`${killed ? '✅' : '❌'} [${m.name}] → ${killed ? '검사가 잡았다' : '🔴 살아남았다(죽은 게이트)'} (exit ${code})`)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${bad === 0 ? '✅ PASS' : `❌ FAIL ${bad}건`} — 변이 ${MUTATIONS.length}개 · worktree 변경 0`)
process.exit(bad === 0 ? 0 : 1)
