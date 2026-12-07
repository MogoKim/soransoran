#!/usr/bin/env tsx
/**
 * 배포 전 재생성 실측(`regen-probe`) 검사 — REDESIGN-1206 §3-F
 *
 *   A 장부 자리 — 공급 · 감사 · 댓글 장부 · 운영 앱 폴더와 겹치면 던지고, 요청 0 · 쓰기 0
 *   B 예산 — 하루 천장 $0.30 · `--execute` 와 `--budget-usd` 둘 다 · 예산을 넘으면 유료 요청 0
 *   C 계획만 — CLI 를 띄워도 fetch 0(사전 계산 포함) · 장부 0
 *   D 가짜 provider 로 원문 20편 전 판 · 새 판 → 결과 파일 · 나란히 md · 같은 장부 하루 합
 *   E 결과 파일 — 저장소 안 거부 · 0600
 *
 * 🔴 운영 장부 · 운영 env · 실제 provider 0. 모듈을 읽기 **전에** HOME 을 임시 폴더로 바꾸고, 가짜 provider 훅으로 fetch 를 가로챈다.
 * 🔴 운영 장부 자리를 stat · read 하지 않는다 — 겹침 판정은 임시 폴더에 만든 「가짜 운영 HOME」 으로 본다.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
let pass = 0
let failCount = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`) } else { failCount += 1; console.log(`  🔴 ${name}${detail === '' ? '' : `\n     ${detail}`}`) }
}

// ── 🔴 import 전에 HOME · 키 · 가짜 provider 로그를 고정한다 ──
const tmp = mkdtempSync(join(tmpdir(), 'regen-probe-check-'))
const fakeHome = join(tmp, 'home')
const opHome = join(tmp, 'op-home')
mkdirSync(fakeHome, { recursive: true })
mkdirSync(opHome, { recursive: true })
const REAL_PASSWD_HOME = userInfo().homedir
const FETCH_LOG = join(tmp, 'fetch.log')
process.env.HOME = fakeHome
process.env.ANTHROPIC_API_KEY = 'fixture-fake-key'
process.env.GEMINI_API_KEY = 'fixture-fake-gemini-key'
process.env.FAKE_PROVIDER_LOG = FETCH_LOG
process.env.FAKE_PROVIDER_JUDGE_DECISION = 'AUTO_SEED'
delete process.env.SORAN_RUN_AT
const { writeFakePersonaAsset } = await import('./lib/fake-persona-asset.mjs')
writeFakePersonaAsset({ home: fakeHome })
await import('./lib/fake-provider-hook.mjs')
const P = await import('./lib/regen-probe.mjs')
const { ledgerDirForHome } = await import('./lib/llm-ledger-store.mjs')

const fetchLines = (): string[] => (existsSync(FETCH_LOG) ? readFileSync(FETCH_LOG, 'utf-8').split('\n').filter((l) => l !== '') : [])
const paidLines = (): number => fetchLines().filter((l) => l.startsWith('paid\t')).length
const threw = async (f: () => unknown): Promise<string | null> => {
  try { await f(); return null } catch (e) { return e instanceof Error ? e.message : String(e) }
}
const homes = [fakeHome, opHome]

console.log('\n⓪ 격리 — 임시 HOME · 정본 실측 자리는 계정 홈')
check('정본 실측 장부 자리는 계정 홈(passwd) 아래다 — $HOME(임시)을 따르지 않는다',
  P.canonicalProbeLedgerDir() === join(REAL_PASSWD_HOME, 'Library', 'Application Support', 'soransoran', P.REGEN_PROBE_LEDGER_DIR_NAME)
  && !P.canonicalProbeLedgerDir().startsWith(tmp))
check('운영 HOME 목록에 계정 홈과 $HOME 이 둘 다 든다', P.operatingHomes().includes(REAL_PASSWD_HOME) && P.operatingHomes().includes(fakeHome))

// ─────────────────────────────────────────────────────────
console.log('\nA 장부 자리 — 운영 장부와 겹치면 던진다')
// ─────────────────────────────────────────────────────────
const opApp = P.appDirOf(opHome)
const blocked = (dir: string): boolean => {
  try { P.assertProbeLedgerDir(dir, homes); return false } catch (e) {
    return e instanceof Error && e.message.startsWith(P.REGEN_PROBE_LEDGER_BLOCKED)
  }
}
check('A1 공급 장부 → throw', blocked(ledgerDirForHome(opHome)))
check('A2 감사 장부(auto-ready-audit-ledger) → throw', blocked(join(opApp, 'auto-ready-audit-ledger')))
check('A3 댓글 장부(persona-comment-ledger) → throw', blocked(join(opApp, 'persona-comment-ledger')))
check('A4 운영 앱 폴더 자체 · 그 위 폴더 → throw', blocked(opApp) && blocked(join(opHome, 'Library')))
check('A5 공급 장부 안쪽 폴더 → throw', blocked(join(ledgerDirForHome(opHome), 'sub')))
check('A6 끝 `/` · `..` 로 돌아 들어온 공급 장부 → throw', blocked(`${join(opApp, 'x', '..', 'llm-ledger')}/`))
mkdirSync(ledgerDirForHome(opHome), { recursive: true })
symlinkSync(ledgerDirForHome(opHome), join(tmp, 'alias-ledger'))
check('A7 공급 장부를 가리키는 심볼릭 링크 → throw', blocked(join(tmp, 'alias-ledger')))
check('A8 $HOME(임시) 쪽 공급 장부도 → throw', blocked(ledgerDirForHome(fakeHome)))
check('A9 운영 앱 폴더 안의 실측 자리(regen-probe-ledger) → 허용', !blocked(P.probeLedgerDirFor(opHome)))
check('A10 운영 앱 폴더 밖의 임시 자리 → 허용', !blocked(join(tmp, 'probe-ledger-a')))

// ─────────────────────────────────────────────────────────
console.log('\n입력 — 원문 20편(사진 있는 글 10 · 없는 글 10 · 작업 본문 주입 3)')
// ─────────────────────────────────────────────────────────
const SITE = 'navercafe:777'
const ids = Array.from({ length: 20 }, (_, n) => String(5000 + n))
const capturedAt = new Date(Date.now() - 2 * 3600_000).toISOString()
const thinRows = ids.map((id, n) => ({
  sourceSite: SITE, sourceArticleId: id, title: `동네 이야기 ${n + 1}`,
  bodyHead: `오늘 시장에 다녀왔는데 사람이 정말 많더라고요. 다들 주말에 뭐 하시나요 ${n + 1}`,
  access: 'ok', axis: 'story', lane: 'originalRaw', assetAxes: '', commentCount: 3,
  safetyVerdict: 'pass', safetyReasons: '', bodyLength: 120 + n, imageCount: n < 10 ? 2 : 0,
  sourcePostedAt: capturedAt, sourceListedAt: capturedAt, sourceCapturedAt: capturedAt,
}))
const thinPath = join(tmp, 'fixture.detail.jsonl')
writeFileSync(thinPath, `${thinRows.map((r) => JSON.stringify(r)).join('\n')}\n`)
const wbDir = join(tmp, 'working')
mkdirSync(wbDir)
const idsPath = join(tmp, 'ids.jsonl')
writeFileSync(idsPath, [
  '# 사진 있는 글 10 · 없는 글 10',
  ...ids.map((id, n) => {
    const wb = n < 3 ? join(wbDir, `${id}.txt`) : null
    if (wb !== null) writeFileSync(wb, `오늘 시장에 다녀왔는데 사람이 정말 많더라고요. 다들 주말에 뭐 하시나요 ${n + 1}\n그래서 저는 일찍 들어왔어요.`)
    return JSON.stringify({ site: SITE, id, label: n < 10 ? `사진-${n + 1}` : `글만-${n - 9}`, ...(wb === null ? {} : { workingBodyPath: wb }) })
  }),
].join('\n'))
const parsed = P.parseIdsFile(readFileSync(idsPath, 'utf-8'))
check('원문 목록 20편을 읽는다(# 줄 · 작업 본문 경로)', parsed.ok && parsed.refs.length === 20 && parsed.refs.filter((r) => r.workingBodyPath !== null).length === 3)
check('같은 원천 두 번 → 거부', !P.parseIdsFile(`${JSON.stringify({ site: SITE, id: '1' })}\n${JSON.stringify({ site: SITE, id: '1' })}`).ok)
const refs = parsed.ok ? parsed.refs : []
const { sourceIdentityOf } = await import('../src/lib/source-identity')
const keys = new Set(refs.map((r) => sourceIdentityOf(r.site, r.id)!))
const entries = P.readThinEntries([thinPath], keys)
const workingBodies = new Map(refs.flatMap((r) => (r.workingBodyPath === null ? []
  : [[sourceIdentityOf(r.site, r.id)!, P.readWorkingBody(r.workingBodyPath, r.site, r.id)] as const])))
const planBoth = P.buildProbePlan({ refs, entries: entries.entries, workingBodies, stages: ['judge', 'draft'] })
check('계획 — 판정 20 · 초안 20 · 요청 상한 = 20 + 20 × 원천 상한',
  planBoth.judgeAsk === 20 && planBoth.draftSources === 20 && planBoth.maxRequests === 20 + 20 * P.DRAFT_REQUESTS_PER_SOURCE,
  JSON.stringify({ ask: planBoth.judgeAsk, draft: planBoth.draftSources, max: planBoth.maxRequests }))
check('계획 — 작업 본문 3편이 원천에 붙는다', planBoth.sources.filter((s) => s.workingBody !== null).length === 3)

// ─────────────────────────────────────────────────────────
console.log('\nB 예산 — 천장 · 실행 조건 · 요청 전 차단')
// ─────────────────────────────────────────────────────────
check('B1 0.30 허용 · 0.31 · 0 · 글자 · 빈 값 거부',
  P.budgetOf('0.30').ok && !P.budgetOf('0.31').ok && !P.budgetOf('0').ok && !P.budgetOf('abc').ok && !P.budgetOf('').ok && !P.budgetOf(undefined).ok)
const now = new Date('2026-12-07T03:00:00.000Z')
const base = [`--ids=${idsPath}`, `--thin=${thinPath}`, '--stages=judge,draft', '--label=after']
const mode = (extra: string[]): string => P.parseProbeArgs([...base, ...extra], now).mode
check('B2 인자 없음 → 계획만', mode([]) === 'dry')
check('B3 --budget-usd 만 → 계획만(호출 0)', mode(['--budget-usd=0.30', `--out=${tmp}`]) === 'dry')
check('B4 --execute 만 → 거부', mode(['--execute', `--out=${tmp}`]) === 'refuse')
check('B5 --execute + 천장 넘는 예산 → 거부', mode(['--execute', '--budget-usd=0.5', `--out=${tmp}`]) === 'refuse')
check('B6 --execute + 예산 + 결과 폴더 → 실행', mode(['--execute', '--budget-usd=0.30', `--out=${tmp}`]) === 'execute')
check('B7 --execute + 예산 · 결과 폴더 없음 → 거부', mode(['--execute', '--budget-usd=0.30']) === 'refuse')
const before0 = fetchLines().length
const overCeiling = await threw(() => P.runProbe({ plan: planBoth, label: 'x', at: now, ledgerDir: join(tmp, 'probe-ledger-b'), budgetUsd: 0.5, homes }))
check('B8 runProbe 에 천장 넘는 예산 → throw · fetch 0 · 장부 0',
  overCeiling !== null && fetchLines().length === before0 && !existsSync(join(tmp, 'probe-ledger-b')), overCeiling ?? '')
const supplyBefore = existsSync(ledgerDirForHome(opHome)) ? readdirSync(ledgerDirForHome(opHome)).length : -1
const onSupply = await threw(() => P.runProbe({ plan: planBoth, label: 'x', at: now, ledgerDir: ledgerDirForHome(opHome), budgetUsd: 0.3, homes }))
check('B9 runProbe 에 공급 장부 자리 → throw · fetch 0 · 그 자리에 쓰기 0',
  onSupply !== null && onSupply.startsWith(P.REGEN_PROBE_LEDGER_BLOCKED) && fetchLines().length === before0
  && readdirSync(ledgerDirForHome(opHome)).length === supplyBefore, onSupply ?? '')
const tiny = await P.runProbe({ plan: planBoth, label: 'tiny', at: now, ledgerDir: join(tmp, 'probe-ledger-tiny'), budgetUsd: 0.000001, homes })
check('B10 예산이 요청 하나도 못 덮으면 → 유료 요청 0(장부가 요청 전에 막음)',
  paidLines() === 0 && tiny.ledger.paid === 0 && tiny.ledger.blocked > 0, `paid ${paidLines()} · 장부 ${tiny.ledger.paid}/${tiny.ledger.blocked}`)
check('B11 막힌 원천은 판정 보류(물었으나 답 없음)로 남는다 — 지어낸 판정 0',
  tiny.sources.every((s) => s.judge !== null && s.judge.asked && s.judge.decision !== 'AUTO_SEED'))

// ─────────────────────────────────────────────────────────
console.log('\nC 계획만 — CLI 를 띄워도 호출 0')
// ─────────────────────────────────────────────────────────
const cliHome = join(tmp, 'cli-home')
mkdirSync(cliHome)
const CLI_LOG = join(tmp, 'cli-fetch.log')
const runCli = (args: string[]): { status: number | null; out: string } => {
  const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, 'scripts/regen-probe.mts'), ...args], {
    cwd: ROOT, encoding: 'utf-8', timeout: 120_000,
    env: {
      ...process.env, HOME: cliHome, FAKE_PROVIDER_LOG: CLI_LOG,
      ANTHROPIC_API_KEY: 'fixture-fake-key', GEMINI_API_KEY: 'fixture-fake-gemini-key',
      NODE_OPTIONS: `--import=${join(ROOT, 'scripts/lib/fake-provider-hook.mjs')}`,
    },
  })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
const cliLines = (): number => (existsSync(CLI_LOG) ? readFileSync(CLI_LOG, 'utf-8').split('\n').filter((l) => l !== '').length : 0)
const dry = runCli(base)
check('C1 계획만 — 끝까지 돈다 · fetch 0(사전 계산 포함)', dry.status === 0 && cliLines() === 0 && dry.out.includes('호출 0'), dry.out.slice(-400))
const dryBudget = runCli([...base, '--budget-usd=0.30'])
check('C2 예산만 있고 --execute 없음 → 계획만 · fetch 0', dryBudget.status === 0 && cliLines() === 0 && dryBudget.out.includes('--execute 가 없다'))
// 🔴 거부 시험은 --out 을 주지 않는다 — 어떤 변이가 실행으로 새도 결과 폴더 조건에서 멈춰 정본 실측 장부에 닿지 않는다
const noBudget = runCli([...base, '--execute'])
check('C3 --execute 만 → 거부(exit 2) · fetch 0', noBudget.status === 2 && cliLines() === 0 && noBudget.out.includes('--budget-usd 가 없다'), noBudget.out.slice(-300))
const over = runCli([...base, '--execute', '--budget-usd=0.31'])
check('C4 --execute + 0.31 → 거부(천장) · fetch 0', over.status === 2 && cliLines() === 0 && over.out.includes('천장'), over.out.slice(-300))
check('C5 CLI 는 화면에 원문을 찍지 않는다(제목 · 머리)', !dry.out.includes('동네 이야기') && !dry.out.includes('시장에 다녀왔는데'))
const cli = readFileSync(join(ROOT, 'scripts/regen-probe.mts'), 'utf-8')
check('C6 CLI 는 장부 자리를 인자로 받지 않는다 — 계정 홈 한 자리(canonicalProbeLedgerDir)',
  !/ledger-dir/.test(cli) && /const ledgerDir = canonicalProbeLedgerDir\(\)/.test(cli))
const lib = readFileSync(join(ROOT, 'scripts/lib/regen-probe.mts'), 'utf-8')
check('C7 실측 길은 provider 를 직접 부르지 않는다 — 장부 세션만(callProvider 0)', !/callProvider/.test(lib) && /new SupplyLlmSession\(/.test(lib))
const draftRunner = readFileSync(join(ROOT, 'scripts/micro-seed-auto-draft.mts'), 'utf-8')
check('C8 초안 입력의 제목 가림 kind 가 운영 러너와 같다 — 둘 다 maskSensitive(…, \'title\')',
  /title:\s*maskSensitive\(m\.title, 'title'\),\s*maskedBody:\s*m\.bodyHead/.test(lib)
  && /title:\s*maskSensitive\(meta\.title, 'title'\),\s*maskedBody:\s*meta\.bodyHead/.test(draftRunner))

// ─────────────────────────────────────────────────────────
console.log('\nD 가짜 provider — 원문 20편 전 판 · 새 판 · 나란히')
// ─────────────────────────────────────────────────────────
const ledgerDir = join(tmp, 'probe-ledger')
const outDir = join(tmp, 'out')
const paid0 = paidLines()
const before = await P.runProbe({ plan: planBoth, label: 'before', at: now, ledgerDir, budgetUsd: 0.3, homes })
const after = await P.runProbe({ plan: planBoth, label: 'after', at: now, ledgerDir, budgetUsd: 0.3, homes })
for (const r of [before, after]) {
  P.writePrivate(join(outDir, `${r.label}.regen.json`), `${JSON.stringify(r, null, 1)}\n`)
  P.writePrivate(join(outDir, `${r.label}.regen.md`), P.renderRunMd(r))
}
check('D1 두 판 모두 20편 · 판정 20 · 초안 20', [before, after].every((r) => r.sources.length === 20
  && r.sources.every((s) => s.judge !== null && s.judge.asked && s.draft !== null)))
check('D2 판정 — 가짜 provider 답(AUTO_SEED)을 판정 함수가 그대로 읽는다',
  after.sources.every((s) => s.judge?.decision === 'AUTO_SEED' && s.judge.semanticStatus === 'ok'),
  after.sources.map((s) => `${s.judge?.decision}/${s.judge?.semanticStatus}`).slice(0, 3).join(' '))
check('D3 판정 — 보낸 입력이 결과 파일에 남는다(제목)', after.sources.every((s) => (s.judge?.payload ?? '').includes(s.input.title)))
check('D4 초안 — 말투 근거가 서고(차단 0) 20편 모두 만들었다',
  after.sources.every((s) => s.draft?.ran === true && s.draft.title !== null && s.draft.body !== null),
  after.sources.map((s) => s.draft?.heldCode ?? s.draft?.failure ?? '').filter((x) => x !== '').slice(0, 3).join(' · '))
check('D5 유료 요청이 실제로 나갔다 · 전부 실측 장부에 정산', paidLines() > paid0 && before.ledger.paid + after.ledger.paid === paidLines() - paid0
  && before.ledger.usageUnknown === 0 && after.ledger.usageUnknown === 0)
const dayFiles = existsSync(ledgerDir) ? readdirSync(ledgerDir).filter((f) => f.endsWith('.jsonl')) : []
check('D6 실측 장부에 하루 파일 하나 · 공급 장부(임시 HOME) 0', dayFiles.length === 1 && !existsSync(ledgerDirForHome(fakeHome)))
const spent = before.ledger.settledUsd + after.ledger.settledUsd
const third = await P.runProbe({ plan: planBoth, label: 'third', at: now, ledgerDir, budgetUsd: spent / 2, homes })
check('D7 같은 장부의 하루 합 — 앞 두 판이 쓴 것보다 작은 예산이면 세 번째는 유료 0', third.ledger.paid === 0 && third.ledger.blocked > 0,
  `spent ${spent} · paid ${third.ledger.paid}`)
const cmpMd = join(outDir, 'compare.md')
P.writePrivate(cmpMd, P.renderComparisonMd(P.readProbeResult(join(outDir, 'before.regen.json')), P.readProbeResult(join(outDir, 'after.regen.json'))))
const md = readFileSync(cmpMd, 'utf-8')
check('D8 나란히 md — 원문 20 절 · 원문 · 판정 표 · 초안 전/새',
  (md.match(/^## \d+\. /gm) ?? []).length === 20 && md.includes('### 원문') && md.includes('| 결정 |')
  && (md.match(/\*\*전 판\*\*/g) ?? []).length === 20 && (md.match(/\*\*새 판\*\*/g) ?? []).length === 20)
check('D9 나란히 md — 원문 비공개 안내 · 작업 본문 주입 3편', md.includes(P.PRIVATE_NOTE) && (md.match(/작업 본문\(주입/g) ?? []).length === 3)
check('D10 결과 파일 0600', ['before.regen.json', 'after.regen.json', 'compare.md'].every((f) => (statSync(join(outDir, f)).mode & 0o777) === 0o600))

// ─────────────────────────────────────────────────────────
console.log('\nE 결과 폴더 — 저장소 안 거부')
// ─────────────────────────────────────────────────────────
check('E1 저장소 안 폴더 → 거부', P.outDirError(join(ROOT, 'reports-x'), ROOT) !== null && P.outDirError(ROOT, ROOT) !== null)
check('E2 .microseed-data/ 아래 → 허용 · .microseed-data 자체 → 거부',
  P.outDirError(join(ROOT, '.microseed-data', 'regen'), ROOT) === null && P.outDirError(join(ROOT, '.microseed-data'), ROOT) !== null)
check('E3 저장소 밖 → 허용', P.outDirError(outDir, ROOT) === null)

rmSync(tmp, { recursive: true, force: true })
console.log(`\n${failCount === 0 ? '✅' : '🔴'} regen-probe 검사 ${pass + failCount}개 — 통과 ${pass} · 실패 ${failCount}`)
process.exit(failCount === 0 ? 0 : 1)
