#!/usr/bin/env tsx
/**
 * visibility-guard 실행 예산 fixture — 🔴 **DB 0 · 네트워크 0 · 파일 write 0**
 *
 * 왜 이 파일이 있는가:
 *   2026-09-15 Actions 무료 2,000 분이 소진되어 **발행이 멈췄다.**
 *   auto-publish 가 러너를 배정받지 못했다(run 34931463988 · steps=0).
 *   원인은 발행이 아니라 CI 였다 — visibility-guard 가 702 회 / 1,888 분을 썼다.
 *
 *   비용이 이렇게 된 이유는 하나씩 보면 전부 합리적이었다.
 *   step 을 하나 더 붙이는 것도, merge 후 한 번 더 도는 것도 각각은 옳다.
 *   **아무도 합계를 세지 않았을 뿐이다.** 실측: run 1 회가 2 주 만에 1.11 분 → 5.72 분.
 *
 *   그래서 합계를 세는 자리를 만든다. 이 fixture 가 깨지면
 *   "예산을 넘었다" 는 뜻이지 "코드가 틀렸다" 는 뜻이 아니다 —
 *   step 을 게이트 뒤로 옮기거나, 재고 뒤에 상한을 **의식적으로** 올린다.
 *
 *   🔴 (2026-12-09) 저장소가 **공개**라 GitHub 호스트 러너 분이 무료다(창업자 12-08 「공개 유지」).
 *      그래서 main push 트리거를 다시 켠다(🟣 Fable 12-08 판정 6-a — 밤 배포는 main 끝 트리를 올리고,
 *      여러 PR 을 합친 그 트리가 CI 를 받는 길은 push 하나뿐이다). 비공개로 바꾸면 이 전제가 깨진다 —
 *      그때는 push 를 끄고 「밤마다 배포할 끝 트리 한 번 workflow_dispatch」로 바꾸고 이 검사도 함께 고친다.
 *
 * 지키는 것 다섯 가지
 *   ① merge 전 PR CI 가 살아 있다            (pull_request 트리거)
 *   ② main 끝 트리를 합칠 때마다 본다          (push: branches [main] · 같은 ref 앞 run 취소)
 *   ③ 시간에 따라 바뀌는 검사를 매일 1 회 본다  (schedule 트리거)
 *   ④ 손으로 돌릴 길이 있다                   (workflow_dispatch)
 *   ⑤ 무거운 fixture 는 경로 조건 뒤에 있고,
 *      무조건 실행 step 이 말없이 늘지 않는다
 *
 * 사용법: npm run check:workflow-budget
 * 종료 코드: FAIL 이 있으면 1
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const read = (f: string): string => readFileSync(join(ROOT, f), 'utf-8')

let pass = 0
let failN = 0
const check = (n: string, ok: boolean): void => {
  if (ok) { pass += 1 } else { failN += 1; console.log(`  🔴 FAIL  ${n}`) }
}

const WF = '.github/workflows/visibility-guard.yml'
const yml = read(WF)
const lines = yml.split('\n')
const d100DbRunner = read('scripts/ci-d100-db-check.sh')

/** 🔴 주석을 판정 근거로 쓰지 않는다 — 주석에 적힌 `cron:` 이 트리거로 읽히면 안 된다 */
const code = lines.filter((l) => !/^\s*#/.test(l))

// ─────────────────────────────────────────────────────────
console.log('\n① 안전장치가 살아 있다')
// ─────────────────────────────────────────────────────────
const onIdx = code.findIndex((l) => /^on:\s*$/.test(l))
const jobsIdx = code.findIndex((l) => /^jobs:\s*$/.test(l))
check('🔴 on: 블록과 jobs: 블록이 있다', onIdx >= 0 && jobsIdx > onIdx)
const onBlock = code.slice(onIdx + 1, jobsIdx).join('\n')

check('🔴 merge 전 PR CI 가 산다 — pull_request 트리거가 있다',
  /^ {2}pull_request:\s*$/m.test(onBlock))
check('🔴 시간에 따라 바뀌는 검사를 매일 본다 — schedule 트리거가 있다',
  /^ {2}schedule:\s*$/m.test(onBlock))
check('🔴 그 schedule 에 cron 이 정확히 1 줄이다 (하루 1 회)',
  (onBlock.match(/^\s*- cron:/gm) ?? []).length === 1)
check('🔴 손으로 돌릴 길이 있다 — workflow_dispatch 가 있다',
  /^ {2}workflow_dispatch:\s*$/m.test(onBlock))

/**
 * 🔴 **main 끝 트리는 합칠 때마다 본다 — main 만**(2026-12-09 · 머리 주석 · 공개 저장소라 러너 분 무료).
 *    가지 push 까지 열면 PR run 과 같은 트리를 두 번 돈다(옛 판 2026-09 의 38% 낭비와 같은 꼴) — main 하나로 좁힌다.
 *    같은 ref 의 앞 run 을 취소해야 연달아 합칠 때 마지막 끝 트리만 끝까지 돈다.
 */
check('🔴 main 끝 트리를 합칠 때마다 본다 — push 트리거가 main 한 갈래로만 있다',
  /^ {2}push:\s*\n {4}branches: \[main\]\s*$/m.test(onBlock))
check('🔴 같은 ref 의 앞 run 을 취소한다 — 연달아 합치면 마지막 끝 트리만 돈다',
  /^concurrency:\s*\n {2}group: visibility-guard-\$\{\{ github\.ref \}\}\s*\n {2}cancel-in-progress: true\s*$/m.test(onBlock))

/**
 * 🔴 **경로로 run 을 거르지 않는다.**
 *    옛 판은 docs 와 markdown 을 paths-ignore 로 걸렀다. 이 저장소의 문서는 검사 대상이다 —
 *    실측(2026-09-15): CURRENT-MILESTONE.md 의 `| d3 | **42** |` 한 줄을 고치면
 *    master:doc-check 가 exit 1 이다(그 값은 derive(PROFILES.d3).stockTarget 과 같아야 한다).
 *    걸렀다면 그 회차는 초록도 빨강도 아닌 **무음**이 됐다.
 */
check('🔴 pull_request 를 경로로 거르지 않는다 — 문서 전용 PR 도 워크플로우가 뜬다',
  !/paths-ignore:/.test(onBlock) && !/^ {4}paths:/m.test(onBlock))

// ─────────────────────────────────────────────────────────
console.log('\n② 경로 판정이 fail-closed 다')
// ─────────────────────────────────────────────────────────
const SCOPE_ID = 'scope'
check('🔴 변경 경로를 판정하는 step 이 있다', new RegExp(`^\\s*id: ${SCOPE_ID}\\s*$`, 'm').test(yml))

/** 🔴 판정 step 본문만 떼어 본다 — 다른 step 의 문자열을 근거로 삼지 않는다 */
const scopeStart = lines.findIndex((l) => l.includes(`id: ${SCOPE_ID}`))
const scopeEnd = lines.findIndex((l, i) => i > scopeStart && /^      - (name|uses):/.test(l))
/**
 * 🔴 **주석을 코드로 세지 않는다.** 이 파일 상단의 `code` 필터와 같은 원칙이다.
 *    판정 step 은 자기가 왜 `set -e` 를 쓰지 않는지 주석으로 적어 둔다 —
 *    그 설명이 "set -e 가 있다" 로 읽히면 가드가 사실이 아닌 것을 막는다.
 */
const scopeBlock = lines
  .slice(scopeStart, scopeEnd < 0 ? lines.length : scopeEnd)
  .filter((l) => !/^\s*#/.test(l))
  .join('\n')

check('🔴 기본값이 heavy=true 다 — 모르면 돌린다', /^\s*heavy=true\s*$/m.test(scopeBlock))
check('🔴 기본값이 magazine=true 다 — 모르면 매거진 관문을 돌린다', /^\s*magazine=true\s*$/m.test(scopeBlock))
check('🔴 기본값이 d100_db=true 다 — 모르면 격리 DB를 돌린다', /^\s*d100_db=true\s*$/m.test(scopeBlock))
check('🔴 heavy=false 는 한 곳에서만 난다 — 빠져나갈 구멍이 하나여야 읽을 수 있다',
  (scopeBlock.match(/^\s*heavy=false\s*$/gm) ?? []).length === 1)
check('🔴 판정 결과를 출력으로 넘긴다', /echo "heavy=\$heavy" >> "\$GITHUB_OUTPUT"/.test(scopeBlock))
check('🔴 도메인 판정 결과도 출력으로 넘긴다',
  /echo "magazine=\$magazine" >> "\$GITHUB_OUTPUT"/.test(scopeBlock)
  && /echo "d100_db=\$d100_db" >> "\$GITHUB_OUTPUT"/.test(scopeBlock))
/**
 * 🔴 `set -e` 가 있으면 diff 실패가 job 을 죽인다. 그건 fail-closed 가 아니라 fail-stop 이다.
 *    판정에 실패하면 **무거운 쪽으로 남아야** 한다.
 */
check('🔴 판정 step 에 set -e 가 없다 — 실패해도 heavy 로 남는다', !/set -e/.test(scopeBlock))
check('🔴 base 커밋을 읽을 수 있을 때만 판정한다', /git cat-file -e/.test(scopeBlock))
check('🔴 diff 를 낼 수 있게 fetch-depth: 0 이다', /fetch-depth: 0/.test(yml))

/**
 * 🔴 **영향 범위가 넓은 경로는 화면 전용으로 분류하지 않는다.**
 *    이들이 바뀌면 어느 fixture 가 깨질지 미리 말할 수 없다.
 */
check('🔴 허용 목록(ALLOW)이 판정 step 안에 있다', /^\s*ALLOW='/m.test(scopeBlock))
check('🔴 금지 목록(DENY)이 판정 step 안에 있다', /^\s*DENY='/m.test(scopeBlock))
check('🔴 정본 문서 경량 목록(AUTHORITY)이 판정 step 안에 있다', /^\s*AUTHORITY='/m.test(scopeBlock))
check('🔴 허용과 금지를 둘 다 세어서 본다 — 허용만으로는 부족하다',
  /grep -cE "\$ALLOW"/.test(scopeBlock) && /grep -cE "\$DENY"/.test(scopeBlock))
/** 🔴 금지에 하나라도 걸리면 무겁다 — 개수가 0 일 때만 내려간다 */
check('🔴 금지에 걸린 것이 0 건일 때만 화면 전용으로 내려간다',
  /\[ "\$risky" = '0' \]/.test(scopeBlock))
for (const broad of ['src/lib', 'scripts', 'prisma', 'package-lock', 'tsconfig', '.github', 'docs']) {
  check(`🔴 ${broad} 는 허용 목록에 없다 (바뀌면 무거운 검사를 돌린다)`,
    !new RegExp(`ALLOW='[^']*\\^?\\(?[^']*${broad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(scopeBlock))
}

// ─────────────────────────────────────────────────────────
console.log('\n③ 무거운 fixture 가 경로 조건 뒤에 있다')
// ─────────────────────────────────────────────────────────
/**
 * 🔴 **실측값이다** (2026-09-15 · 로컬 61 개 스크립트 전량 계측).
 *    이 다섯이 174.2 초 중 152.6 초(88%)다. 나머지 56 개를 합쳐도 21.6 초다.
 *    숫자를 베껴 적은 것이 아니라, 줄이는 판단의 근거라 여기 남긴다.
 */
const HEAVY_STEPS: readonly { script: string; sec: number }[] = [
  { script: 'd10:prep-check', sec: 41.6 },
  { script: 'collect:lock-check', sec: 41.5 },
  { script: 'supply:process-check', sec: 39.4 },
  { script: 'collect:guard-lock-check', sec: 18.2 },
  { script: 'scale:foundation-check', sec: 11.9 },
]

const GATE = `needs.${SCOPE_ID}.outputs.heavy == 'true'`

/** 어떤 step 의 `run:` 이 그 스크립트를 부르는가 — 그 step 이 게이트를 갖는가 */
function stepIsGated(script: string): boolean {
  /**
   * 🔴 **한 줄 `run:` 과 여러 줄 `run: |` 을 둘 다 읽는다** (2026-09-21).
   *
   *    앞판은 `        run: npm run X` 한 모양만 찾았다. 그래서 같은 step 안에
   *    명령을 하나 더 붙여 `run: |` 로 바꾸면, **경로 조건은 그대로인데**
   *    "게이트가 없다" 로 읽혀 빨개졌다 — 실제로 이 판에서 그렇게 됐다.
   *    실패 방향이 안전한 쪽이었을 뿐 탐지가 맞은 것은 아니다.
   */
  const esc = script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const runLine = new RegExp(`^\\s*(run: )?npm run ${esc}\\s*$`)
  const runIdx = lines.findIndex((l) => runLine.test(l))
  if (runIdx < 0) return false
  // 이 run 이 속한 step 의 머리(`- name:`)까지 거슬러 올라가 그 사이에 if 가 있는지 본다
  for (let i = runIdx; i >= 0; i -= 1) {
    if (/^      - (name|uses):/.test(lines[i] ?? '')) {
      return lines.slice(i, runIdx).some((l) => l.includes(GATE))
    }
  }
  return false
}

for (const h of HEAVY_STEPS) {
  check(`🔴 ${h.script} (${h.sec}초) 가 경로 조건 뒤에 있다`, stepIsGated(h.script))
}

/**
 * 🔴 **새로 생기는 형제도 잡는다.** 위 목록은 오늘 아는 것이고,
 *    같은 성격의 fixture 가 내일 추가되면 목록에 없어서 통과해 버린다.
 *    이름 규칙으로 한 겹 더 받친다 — 실제 프로세스를 띄우거나 준비 상태를 재는 것들이다.
 */
const HEAVY_NAME = /npm run (\S*(lock-check|prep-check|process-check|foundation-check))\s*$/
for (const l of lines) {
  const m = HEAVY_NAME.exec(l)
  if (m === null) continue
  const script = m[1] ?? ''
  check(`🔴 이름 규칙상 무거운 ${script} 도 경로 조건 뒤에 있다`, stepIsGated(script))
}

// ─────────────────────────────────────────────────────────
console.log('\n④ 무조건 실행 step 이 말없이 늘지 않는다')
// ─────────────────────────────────────────────────────────
/**
 * 🔴 **상한을 올리려면 재야 한다.** 이 숫자는 2026-09-15 정본의 실제 값이다.
 *    step 을 더할 때 길은 둘뿐이다 —
 *      ① 무거우면 `if: steps.scope.outputs.heavy` 뒤로 보낸다 (상한을 안 쓴다)
 *      ② 가벼우면 실제로 재고 이 숫자를 **손으로** 올린다
 *    "일단 올리고 나중에 본다" 를 막으려고 헤드룸을 두지 않는다.
 *
 * 🔴 66 → 67 (2026-09-16). 안전 필터 fixture 를 무조건 실행으로 더했다.
 *    실측 0.30 초 (3 회 평균 · `micro-seed:safety-check`). DB·네트워크·write 0.
 *    🔴 경로 조건 뒤로 보내지 않는다 — 안전 판정은 화면과 무관하고 어떤 PR 이든
 *       깨뜨릴 수 있다. 실제로 이 검사가 CI 에 없어 fixture 1 건이 실패한 채로
 *       서 있었고, 위기 신호 축이 통째로 빠진 것도 그때까지 드러나지 않았다.
 *
 * 🔴 64 → 66 (2026-09-16). 매거진 자동 PR 레인 게이트 2 개를 무조건 실행으로 더했다.
 *    실측: `magazine:auto-check` 142ms · `chatgpt:session-check` 110ms.
 *    둘 다 DB·네트워크·브라우저·write 가 없는 순수 판정이라 경로 조건 뒤로 보내지 않는다 —
 *    그 레인은 무인으로 articles.ts 를 고치고 PR 을 열고, **매거진 파일을 건드리지 않는
 *    PR 도 articles.ts 재고를 바꿔** 그 게이트를 깨뜨릴 수 있다.
 *    실제로 #524 merge 뒤 13 건이 깨졌는데 CI 에 없어 아무도 몰랐다.
 *
 * 🔴 67 → 68 (2026-09-17). 운영자 직접 작성 fixture 1 개를 무조건 실행으로 더했다.
 *    실측 0.23 초(3 회 · 0.34 / 0.23 / 0.23). 기존 무조건 step 과 같은 값이고
 *    DB · 네트워크 · write · provider 가 0 이다.
 *
 *    🔴 **경로 조건 뒤로 보내지 않는다.** 이 검사가 지키는 것은 운영 화면이 아니라
 *       **"수동 작성이 자동 배정·상한·모델 입력을 건드리지 않는다"** 는 계약이다.
 *       그 계약은 `persona-comment-planner` · `persona-comment-bootstrap-budget` ·
 *       `persona-comment-release` 를 고치는 PR 이 깨뜨린다 — 운영 화면 파일을
 *       하나도 건드리지 않는 PR 이다. 경로 조건 뒤에 두면 바로 그 PR 에서 돌지 않는다.
 *       `micro-seed:safety-check` 를 무조건으로 둔 것과 같은 이유다.
 *
 * 🔴 68 → 69 (2026-09-21). 목록 쪽 이동 경계값 fixture 1 개를 무조건 실행으로 더했다.
 * 🔴 2026-10-15: M3-A와 격리 DB 사슬을 별도 병렬 job으로 옮겼다.
 *    core 상한은 이동 뒤 실측값 68로 다시 잠근다. 도메인 job의 존재·조건·최종 집계는
 *    바로 아래 ⑤에서 별도로 검증하므로 병렬화가 검사 누락 통로가 되지 않는다.
 * 🔴 2026-11-19: 매거진 자동 레인 게이트를 매거진 job 으로 옮겼다 (68 → 67).
 *    2026-09-16 에 142ms 였던 이 단계가 검사가 붙으며 17분(실측 run 44424521765 · 1,029초)이 되어
 *    core 벽시계의 절반을 썼다. 매거진 job 은 매거진·공용 경로 PR · 판정이 모호한 PR · 매일 main
 *    정기 실행에서 돈다 — merge 로 재고가 바뀌어 깨지는 경우는 정기 실행이 잡는다.
 */
const MAX_UNCONDITIONAL_STEPS = 67

const coreStart = lines.findIndex((l) => /^  core:\s*$/.test(l))
const coreEnd = lines.findIndex((l, i) => i > coreStart && /^  [a-zA-Z0-9_-]+:\s*$/.test(l))
const coreLines = lines.slice(coreStart, coreEnd < 0 ? lines.length : coreEnd)
check('🔴 core job 범위를 읽을 수 있다', coreStart >= 0 && coreLines.length > 0)

let total = 0
let gated = 0
for (let i = 0; i < coreLines.length; i += 1) {
  if (!/^      - (name|uses):/.test(coreLines[i] ?? '')) continue
  total += 1
  const relativeEnd = coreLines.findIndex((l, j) => j > i && /^      - (name|uses):/.test(l))
  const block = coreLines.slice(i, relativeEnd < 0 ? coreLines.length : relativeEnd)
  if (block.some((l) => l.includes(GATE))) gated += 1
}
const unconditional = total - gated

console.log(`  core step ${total} 개 · 경로 조건 뒤 ${gated} 개 · 무조건 ${unconditional} 개 (상한 ${MAX_UNCONDITIONAL_STEPS})`)
check(`🔴 core 무조건 실행 step 이 ${MAX_UNCONDITIONAL_STEPS} 개 이하다`,
  unconditional <= MAX_UNCONDITIONAL_STEPS)
check('🔴 경로 조건 뒤에 있는 step 이 실제로 있다 (게이트가 통째로 사라지지 않았다)',
  gated >= HEAVY_STEPS.length)

/**
 * 🔴 실패를 삼키는 길을 막는다 — persona-comment-engine-check 가 지키는 것과 같은 원칙이다.
 *    거기서는 `|| echo` 하나가 preflight 의 **모든** 실패를 초록으로 바꿨다.
 */
check('🔴 continue-on-error 가 없다', !/continue-on-error/.test(yml))

// ─────────────────────────────────────────────────────────
console.log('\n⑤ 느린 도메인 검사가 병렬 job으로 분리돼 있다')
// ─────────────────────────────────────────────────────────
const jobBlock = (id: string): string => {
  const start = lines.findIndex((l) => new RegExp(`^  ${id}:\\s*$`).test(l))
  if (start < 0) return ''
  const end = lines.findIndex((l, i) => i > start && /^  [a-zA-Z0-9_-]+:\s*$/.test(l))
  return lines.slice(start, end < 0 ? lines.length : end).join('\n')
}

const scopeJob = jobBlock('scope')
const coreJob = jobBlock('core')
const magazineJob = jobBlock('magazine')
const d100DbJob = jobBlock('d100-db')
const resultJob = jobBlock('result')

check('🔴 scope job 이 세 판정을 job output으로 공개한다',
  /heavy: \$\{\{ steps\.scope\.outputs\.heavy \}\}/.test(scopeJob)
  && /magazine: \$\{\{ steps\.scope\.outputs\.magazine \}\}/.test(scopeJob)
  && /d100_db: \$\{\{ steps\.scope\.outputs\.d100_db \}\}/.test(scopeJob))
check('🔴 core job 은 scope 뒤에서 실행된다', /needs: scope/.test(coreJob))
check('🔴 M3-A는 매거진 전용 job에서만 실행된다',
  /if: needs\.scope\.outputs\.magazine == 'true'/.test(magazineJob)
  && /npm run check:m3a/.test(magazineJob)
  && !/npm run check:m3a/.test(coreJob))
check('🔴 매거진 자동 레인 게이트는 매거진 전용 job에서만 실행된다',
  /npm run magazine:auto-check/.test(magazineJob) && !/npm run magazine:auto-check/.test(coreJob))
check('🔴 D100 DB 사슬은 전용 job에서만 실행된다',
  /if: needs\.scope\.outputs\.d100_db == 'true'/.test(d100DbJob)
  && /bash scripts\/ci-d100-db-check\.sh/.test(d100DbJob)
  && !/ci-d100-db-check/.test(coreJob))
const EXPECTED_D100_DB_COMMANDS = [
  'persona:comment-cap-db-check',
  'stage:db-check',
  // 2026-11-05 D20+ 제한 복구 — DB 사슬을 늘리지 않고 같은 격리 job에서 순수 상태·시간·once-only 계약을 고정한다
  'stage:active-recovery-check',
  'stage:preflight-window-check',
  'stage:preflight-window-mutation',
  'supply:cost-envelope-mutation',
  'ops:loop-db-check',
  'stage:evidence-db-check',
  'stage:auto-count-db-check',
  'auto-ready:db-check',
  'auto-ready:evidence-db-check',
  'auto-ready:quality-db-check',
  'publish:slot-db-check',
  'publish:heartbeat-db-check',
  // 2026-11-29 계획 held 만료 전이 · 공급 정합 함정 — 같은 격리 DB 한 번에서 러너 프로세스 · CAS 를 잰다(새 job·step 없음)
  'publish:release-expire-db-check',
  'supply:stock-parity-db-check',
  'publish:lane-fairness-db-check',
  'supply:wip-contract-db-check',
  // 2026-11-19 그 글이 나갈 날에 쓸 수 있는 사람에게만 초안 — 같은 격리 DB 한 번에서 실제 수요·여력을 잰다(새 job·step 없음)
  'supply:seat-writers-db-check',
  // 2026-11-11 ops shadow S1/S2 격리 DB A-to-Z — 기존 D100 DB job 에 한 줄로 잇는다(새 job · 컨테이너 · step 없음)
  'ops:shadow-plan-db-check',
  'supply:draft-deferral-e2e-db-check',
  // 2026-10-27 공급 적재 뒤 자동 READY 도장 마감 — controller 전 unknown 잔여를 같은 격리 DB에서 검증한다
  'supply:auto-ready-finalize-db-check',
  'check:draft-life-gates-db',
  'auto-ready:audit-db-check',
  'auto-ready:audit-day-db-check',
  'auto-ready:defect-resolution-db-check',
  'check:comment-thread-db',
  // 2026-10-21 작성자 대댓글 — 운영 직접 작성 DB 검사를 같은 격리 DB 한 번에서 잰다(새 job·container·step 없음)
  'operator:compose-db-check',
  'member-response:db-check',
  // 2026-12-03 종 알림(#935) — 내 글 댓글 · 내 댓글 답글 · 본인/차단/삭제 제외를 같은 격리 DB 한 번에서 잰다(새 job·step 없음)
  'notifications:db-check',
  // 2026-12-19 알림 2단계(웹 푸시) — 5분 cron · 구독 저장을 같은 격리 DB 한 번에서 잰다(자기 변이 포함 · 새 job·step 없음)
  'push:db-check',
  // 2026-12-03 검색 · GEO(#937) — sitemap 수정일 · 목록 1쪽 줄 · 파일 나눔을 같은 격리 DB 한 번에서 잰다(새 job·step 없음)
  'sitemap:db-check',
  'persona:comment-loop-db-check',
  'persona:followup-db-check',
  // 2026-12-11 activityRhythm 재생성 스크립트 — dry-run · --apply · --restore 왕복을 같은 격리 DB 한 번에서 잰다(새 job·step 없음)
  'persona:active-hours-regen-db-check',
  'persona:autogen-db-check',
  'persona:creative-db-check',
  'persona:remediation-db-check',
  // 2026-11-15 P15 정본 교정 1회 — 같은 격리 DB 한 번에서 실제 트랜잭션·되돌림을 잰다(새 job·step 없음)
  'persona:p15-remediation-db-check',
  // 실제 조회 원장은 같은 격리 DB 한 번에서 확인한다. 새 job·container·step은 만들지 않는다.
  'check:post-exposure-db',
  // 2026-10-21 어드민 게시판 변경 — 자동 운영 글 · 열린 Persona 후보 차단을 같은 격리 DB 한 번에서 잰다
  // (Codex [3] 계약: 로컬 검사로 끝내지 않고 이 사슬에 영구 편입 · 새 job·container·step 없음)
  'check:board-move',
  'board-move:db-check',
] as const
const wiredD100DbCommands = [...d100DbRunner.matchAll(/^npm run (\S+)\s*$/gm)].map((m) => m[1])
check(`🔴 격리 DB 명령 ${EXPECTED_D100_DB_COMMANDS.length}개가 승인된 순서로 모두 남아 있다`,
  JSON.stringify(wiredD100DbCommands) === JSON.stringify(EXPECTED_D100_DB_COMMANDS))
check('🔴 D100 DB runner는 격리 주소만 만들고 종료 때 컨테이너를 정리한다',
  /SORAN_ISOLATED_DB=yes-throwaway/.test(d100DbRunner)
  && /trap cleanup EXIT/.test(d100DbRunner)
  && /postgres:17/.test(d100DbRunner))
check('🔴 required-check 이름은 최종 집계 job이 유지한다',
  /name: Micro Seed 3축 게이트/.test(resultJob)
  && /needs: \[scope, core, magazine, d100-db\]/.test(resultJob)
  && /if: always\(\)/.test(resultJob))
check('🔴 최종 집계는 core 실패와 선택 job 실패를 삼키지 않는다',
  /test "\$CORE_RESULT" = success/.test(resultJob)
  && /success\|skipped/.test(resultJob)
  && !/continue-on-error/.test(resultJob))

/**
 * 🔴 **생략하면 안 되는 검사** — 배선이 지워지거나 경로 조건 뒤로 밀리면 여기서 빨개진다.
 *
 *    2026-09-16 실측: `micro-seed:safety-check` 가 CI 에 **없었다.** 그래서 안전 필터
 *    fixture 는 한 번도 돌지 않았고, 낡은 계약 1 건이 실패한 채로 서 있었으며
 *    자해·자살 위기 신호 축이 통째로 빠진 것도 드러나지 않았다.
 */
/**
 * 🔴 **배선이 말없이 사라지면 안 되는 검사** (2026-10-04 D100 생동감 PR #655) — 경로 조건 뒤여도 된다.
 *    package.json 에만 있고 CI 에서 한 번도 돌지 않던 상태로 merge 직전까지 갔다. 주석 줄은 배선으로 세지 않는다.
 */
const MUST_BE_WIRED: readonly string[] = [
  'stage:ready-loss-check', 'supply:jit-contract-check',
  // 2026-11-16 답 기다리는 글 — 판정 · 변이
  'check:member-response', 'check:member-response-mutation',
]
for (const cmd of MUST_BE_WIRED) {
  check(`🔴 ${cmd} 가 워크플로우에 배선되어 있다`,
    code.some((l) => new RegExp(`(^|\\s)npm run ${cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`).test(l)))
}

const MUST_RUN_ALWAYS: readonly string[] = ['micro-seed:safety-check']
for (const cmd of MUST_RUN_ALWAYS) {
  const i = lines.findIndex((l) => l.includes(`npm run ${cmd}`))
  check(`🔴 ${cmd} 가 워크플로우에 배선되어 있다`, i >= 0)
  if (i < 0) continue
  // 🔴 이 step 블록 안에 경로 조건이 있으면 heavy=false 회차에서 생략된다
  const start = lines.slice(0, i).map((l, j) => ({ l, j }))
    .filter((x) => /^      - (name|uses):/.test(x.l)).pop()?.j ?? 0
  const end = lines.findIndex((l, j) => j > i && /^      - (name|uses):/.test(l))
  const block = lines.slice(start, end < 0 ? lines.length : end)
  check(`🔴 ${cmd} 가 경로 조건 뒤에 있지 않다 (heavy=false 에서도 돈다)`,
    !block.some((l) => l.includes(GATE)))
}

// ─────────────────────────────────────────────────────────
console.log('\n⑥ 화면 전용 판정이 실제 경로에서 맞는다')
// ─────────────────────────────────────────────────────────
/**
 * 🔴 **패턴을 여기 다시 적지 않는다.** 워크플로우에서 그대로 꺼내 쓴다 —
 *    복사본은 반드시 원본과 어긋나고, 어긋난 순간 이 가드가 거짓말을 한다.
 *
 * 🔴 판정을 눈으로만 읽지 않는 이유: 2026-09-15 개발 중에 `grep -qv` 로 짠 첫 판이
 *    ugrep 에서는 "화면 전용", GNU grep 에서는 "무거움" 으로 갈렸다.
 *    그래서 지금은 **세어서 비교**하고, 그 판정을 표본으로 고정한다.
 */
const grab = (name: string): RegExp | null => {
  const line = lines.find((l) => new RegExp(`^\\s*${name}='`).test(l))
  if (line === undefined) return null
  const m = new RegExp(`${name}='([^']+)'`).exec(line)
  return m === null ? null : new RegExp(m[1] ?? '')
}
const ALLOW = grab('ALLOW')
const DENY = grab('DENY')
const AUTHORITY = grab('AUTHORITY')
const SHARED = grab('SHARED')
const MAGAZINE = grab('MAGAZINE')
const D100_DB = grab('D100_DB')
const SAFE_NO_MAGAZINE = grab('SAFE_NO_MAGAZINE')
const SAFE_NO_D100_DB = grab('SAFE_NO_D100_DB')
check('🔴 허용 패턴(ALLOW)을 워크플로우에서 읽어 올 수 있다', ALLOW !== null)
check('🔴 금지 패턴(DENY)을 워크플로우에서 읽어 올 수 있다', DENY !== null)
check('🔴 정본 문서 패턴(AUTHORITY)을 워크플로우에서 읽어 올 수 있다', AUTHORITY !== null)
check('🔴 도메인 판정 패턴을 워크플로우에서 읽어 올 수 있다',
  SHARED !== null && MAGAZINE !== null && D100_DB !== null
  && SAFE_NO_MAGAZINE !== null && SAFE_NO_D100_DB !== null)

if (ALLOW !== null && DENY !== null && AUTHORITY !== null) {
  /** 워크플로우의 계수 비교와 같은 규칙 — 전부 허용에 들고, 금지에 하나도 안 걸려야 화면 전용이다 */
  const isLight = (files: readonly string[]): boolean =>
    files.length > 0
    && files.every((f) => ALLOW.test(f) || AUTHORITY.test(f))
    && !files.some((f) => DENY.test(f))

  const CASES: readonly { light: boolean; why: string; files: readonly string[] }[] = [
    // 🔴 문서 — 워크플로우는 뜨지만(위 ① 참조) 무거운 검사도 돈다.
    //    d10:prep-check 가 MASTER-OPERATING-SYSTEM.md 를, scale:foundation-check 가
    //    persona-pool-design.md 를 읽는다. 문서만 고쳤다고 건너뛰면 그 검사를 건너뛴다.
    { light: false, why: '운영 정본 문서', files: ['docs/operations/MASTER-OPERATING-SYSTEM.md'] },
    { light: true, why: '분기 목표 정본 문서', files: ['docs/operations/CURRENT-MILESTONE.md'] },
    { light: false, why: '문서 여러 개', files: ['docs/operations/NORTH-STAR.md', 'README.md'] },

    // 🔴 서버·쓰기 경로 — src/app 아래에 있어도 화면이 아니다
    { light: false, why: 'API route', files: ['src/app/api/example/route.ts'] },
    { light: false, why: '업로드 API', files: ['src/app/api/uploads/route.ts'] },
    { light: false, why: '인증 API', files: ['src/app/api/auth/[...nextauth]/route.ts'] },
    { light: false, why: '어드민 업로드 API', files: ['src/app/api/admin/hero-banners/upload/route.ts'] },
    { light: false, why: 'server action', files: ['src/app/dashboard/actions.ts'] },
    { light: false, why: 'server action (lib)', files: ['src/lib/actions/reports.ts'] },
    { light: false, why: '어드민 화면(use server 포함)', files: ['src/app/admin/(ops)/members/[id]/page.tsx'] },
    { light: false, why: '어드민 컴포넌트(use server 포함)', files: ['src/components/admin/ReportCard.tsx'] },
    { light: false, why: 'middleware', files: ['src/middleware.ts'] },
    /** 🔴 ALLOW 안에 있으면서 route.ts / middleware.ts 만이 잡는 자리 */
    { light: false, why: 'api 밖의 route.ts (route.ts 만 잡는다)', files: ['src/app/feed/route.ts'] },
    { light: false, why: 'app 안의 middleware (middleware.ts 만 잡는다)', files: ['src/app/middleware.ts'] },

    /**
     * 🔴 **DENY 의 각 항목을 하나씩 고립시켜 본다.**
     *    위 케이스들은 `api/` 와 `route.ts` 가 겹쳐 잡는다 — 그래서 `api` 를 빼도
     *    표본이 전부 통과했다(2026-09-15 음성 테스트 ⑬에서 실제로 새어 나갔다).
     *    항목마다 **그것만이 잡는** 경로를 둔다. 하나를 빼면 여기서 빨갛게 뜬다.
     */
    { light: false, why: 'api 하위 비-route 파일 (api/ 만 잡는다)', files: ['src/app/api/shared/helper.ts'] },
    { light: false, why: '어드민 화면 (admin/ 만 잡는다)', files: ['src/app/admin/settings/page.tsx'] },
    { light: false, why: '인증 화면 (auth/ 만 잡는다)', files: ['src/app/auth/callback/page.tsx'] },
    { light: false, why: '업로드 화면 (upload/ 만 잡는다)', files: ['src/app/uploads/preview.tsx'] },
    { light: false, why: 'actions 디렉터리 (actions/ 만 잡는다)', files: ['src/app/x/actions/save.tsx'] },
    /**
     * 🔴 **그래프 번들** — `src/content/` 이라 ALLOW 에 들지만 화면이 아니다.
     *    이것이 바뀌면 독자가 보는 연관 글이 통째로 달라진다. graph/ 만이 잡는다.
     *    이 줄을 DENY 에서 빼면 전달 PR 이 M-GRAPH 가드를 건너뛴다.
     */
    { light: false, why: '그래프 current (graph/ 만 잡는다)', files: ['src/content/magazine/graph/current.ts'] },
    { light: false, why: '그래프 control', files: ['src/content/magazine/graph/control.ts'] },
    { light: false, why: '그래프 버전 파일', files: ['src/content/magazine/graph/g-20260923-4b759b.ts'] },
    {
      light: false,
      why: '🔴 그래프 전달 커밋 4파일 — 이 회차가 반드시 heavy 여야 한다',
      files: [
        'src/content/magazine/graph/types.ts',
        'src/content/magazine/graph/current.ts',
        'src/content/magazine/graph/control.ts',
        'src/content/magazine/graph/g-20260923-4b759b.ts',
      ],
    },

    // 🟢 진짜 화면만
    { light: true, why: '일반 화면 컴포넌트', files: ['src/components/post/PostCard.tsx'] },
    { light: true, why: '일반 페이지', files: ['src/app/page.tsx'] },
    { light: true, why: '화면 여러 개', files: ['src/app/page.tsx', 'src/components/ui/Button.tsx'] },
    { light: true, why: '스타일', files: ['src/styles/x.css'] },
    { light: true, why: '정적 자산', files: ['public/og.png'] },
    /** 🔴 원고는 여전히 화면 전용이다 — graph/ 만 무겁게 했지 src/content/magazine 전체가 아니다 */
    { light: true, why: '매거진 원고 (graph/ 가 아니다)', files: ['src/content/magazine/articles.ts'] },
    { light: true, why: '매거진 타입 (graph/ 가 아니다)', files: ['src/content/magazine/types.ts'] },

    // 🔴 섞이면 무겁다 — 화면 파일이 같이 있다고 가벼워지지 않는다
    { light: false, why: '화면 + API 혼합', files: ['src/app/page.tsx', 'src/app/api/example/route.ts'] },
    { light: false, why: '화면 + server action 혼합', files: ['src/components/ui/Button.tsx', 'src/lib/actions/scraps.ts'] },
    { light: true, why: '화면 + 정본 문서 혼합', files: ['src/app/page.tsx', 'docs/operations/CURRENT-MILESTONE.md'] },
    { light: false, why: '화면 + 공용 lib', files: ['src/app/page.tsx', 'src/lib/cycle-schedule.ts'] },

    // 🔴 영향 범위가 넓은 것들
    { light: false, why: '의존성 잠금', files: ['package-lock.json'] },
    { light: false, why: 'DB 스키마', files: ['prisma/schema.prisma'] },
    { light: false, why: '타입 설정', files: ['tsconfig.json'] },
    { light: false, why: '워크플로우 자신', files: ['.github/workflows/visibility-guard.yml'] },
    { light: false, why: 'fixture 자신', files: ['scripts/workflow-budget-check.mts'] },

    // 🔴 빈 목록은 화면 전용이 아니다 — 모르면 돌린다
    { light: false, why: '빈 목록', files: [] },
  ]
  for (const c of CASES) {
    check(`🔴 [${c.light ? '화면전용' : '무거움'}] ${c.why} — ${c.files.join(' · ') || '(없음)'}`,
      isLight(c.files) === c.light)
  }

  /**
   * 🔴 **DENY 가 통째로 사라지지 않았는지** 따로 본다.
   *    위 표본이 전부 통과해도 DENY 가 빈 패턴이면 의미가 없다.
   */
  check('🔴 DENY 가 실제로 서버 경로를 잡는다',
    DENY.test('src/app/api/x/route.ts') && DENY.test('src/lib/actions/y.ts'))
  check('🔴 DENY 가 평범한 화면 파일을 잡지 않는다',
    !DENY.test('src/app/page.tsx') && !DENY.test('src/components/post/PostCard.tsx'))

  /**
   * 🔴 **죽은 게이트를 만들지 않는다.**
   *    M-GRAPH 가드를 heavy 뒤로 보냈다. 그 자체는 비용을 아끼는 결정이지만,
   *    그래프 경로가 heavy 를 강제하지 않으면 **가드가 영영 돌지 않는 회차**가 생긴다.
   *    그래서 두 사실을 짝으로 고정한다 — 하나만 만족하면 실패다.
   */
  const graphFiles = ['src/content/magazine/graph/current.ts']
  check('🔴 그래프 변경은 heavy 를 강제한다 (가드가 돌 수 있다)', !isLight(graphFiles))
  const guardLine = lines.findIndex((l) => l.includes('npm run check:magazine-graph'))
  check('🔴 M-GRAPH 가드가 워크플로우에 배선되어 있다', guardLine >= 0)
  if (guardLine >= 0) {
    const start = lines.slice(0, guardLine).map((l, j) => ({ l, j }))
      .filter((x) => /^      - (name|uses):/.test(x.l)).pop()?.j ?? 0
    const end = lines.findIndex((l, j) => j > guardLine && /^      - (name|uses):/.test(l))
    const block = lines.slice(start, end < 0 ? lines.length : end)
    check('🔴 M-GRAPH 가드는 heavy 조건 뒤에 있다 (화면 전용 PR 에 tsc 를 더하지 않는다)',
      block.some((l) => l.includes(GATE)))
  }
}

if (AUTHORITY !== null && SHARED !== null && MAGAZINE !== null && D100_DB !== null
  && SAFE_NO_MAGAZINE !== null && SAFE_NO_D100_DB !== null) {
  const classifyDomains = (files: readonly string[]): { magazine: boolean; d100Db: boolean } => {
    if (files.length === 0) return { magazine: true, d100Db: true }
    const shared = files.some((f) => SHARED.test(f))
    const magazineHit = files.some((f) => MAGAZINE.test(f))
    const d100DbHit = files.some((f) => D100_DB.test(f))
    const safeNoMagazine = files.every((f) => SAFE_NO_MAGAZINE.test(f) || AUTHORITY.test(f))
    const safeNoD100Db = files.every((f) => SAFE_NO_D100_DB.test(f) || AUTHORITY.test(f))
    return {
      magazine: !(!shared && !magazineHit && safeNoMagazine),
      d100Db: !(!shared && !d100DbHit && safeNoD100Db),
    }
  }

  const DOMAIN_CASES: readonly {
    files: readonly string[]
    magazine: boolean
    d100Db: boolean
    why: string
  }[] = [
    { files: ['docs/operations/CURRENT-MILESTONE.md'], magazine: false, d100Db: false, why: '운영 정본 문서' },
    {
      files: [
        'docs/decisions/persona-comment-followup.md',
        'docs/operations/2026-09-21-d100-goal-canon.md',
        'docs/operations/CURRENT-MILESTONE.md',
        'docs/operations/NORTH-STAR.md',
        'scripts/lib/active-doc-authority.mts',
        'scripts/master-operating-doc-check.mts',
      ],
      magazine: false,
      d100Db: false,
      why: 'PR #729과 같은 정본 동기화',
    },
    { files: ['src/app/page.tsx'], magazine: false, d100Db: false, why: '일반 화면' },
    { files: ['scripts/magazine-m3a-check.mjs'], magazine: true, d100Db: false, why: '매거진 전용' },
    { files: ['scripts/auto-ready-check.mts'], magazine: false, d100Db: true, why: 'D100 DB 전용' },
    { files: ['scripts/magazine-m3a-check.mjs', 'scripts/auto-ready-check.mts'], magazine: true, d100Db: true, why: '두 도메인 혼합' },
    { files: ['package-lock.json'], magazine: true, d100Db: true, why: '공용 의존성' },
    { files: ['prisma/schema.prisma'], magazine: true, d100Db: true, why: '공용 DB 스키마' },
    { files: ['.github/workflows/visibility-guard.yml'], magazine: true, d100Db: true, why: '워크플로우 자신' },
    { files: ['unknown/new-system.ts'], magazine: true, d100Db: true, why: '미분류 경로' },
    { files: [], magazine: true, d100Db: true, why: '빈 목록' },
  ]
  for (const c of DOMAIN_CASES) {
    const got = classifyDomains(c.files)
    check(`🔴 도메인 판정 ${c.why} — magazine=${c.magazine} d100Db=${c.d100Db}`,
      got.magazine === c.magazine && got.d100Db === c.d100Db)
  }
}

// ─────────────────────────────────────────────────────────
console.log(`\n${failN === 0 ? '✅' : '🔴'} ${pass} PASS · ${failN} FAIL\n`)
process.exit(failN === 0 ? 0 : 1)
