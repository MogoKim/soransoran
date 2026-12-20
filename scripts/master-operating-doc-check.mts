import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVED_DECISION } from '../src/lib/persona-canon-decision'
import { PRODUCTION_PERSONA_CODES } from '../src/lib/persona-cohort'
import { countManagedPosts, judgeBootstrapBudget } from '../src/lib/persona-comment-bootstrap-budget'
import { PERSONA_COMMENTS_PER_POST_MAX } from '../src/lib/persona-target-rules'
import { planCommentLoopSchedule, FIRST_COMMENT_MAX_MINUTES, COMMENT_RUNNER_DAILY_CAPACITY } from './lib/persona-comment-runner-template'
import { HEARTBEAT_INTERVAL_MINUTES, PUBLISH_WINDOW_END_MINUTE, PUBLISH_WINDOW_START_MINUTE } from '../src/lib/publish-slot-catchup'
import { COMMENT_STAGES } from '../src/lib/persona-comment-stage'
import { PROFILES, RUNTIME_STAGES, minuteOfDay, profileOf } from '../src/lib/scale-profile'
import { PUBLISH_RUNNER_ARGS } from './lib/original-post-runner-template'
import { AUTHORITY_TREE, brokenLinksOf, guideTextOf } from './lib/active-doc-authority.mjs'

const MASTER = 'docs/operations/MASTER-OPERATING-SYSTEM.md'
const INDEX = 'docs/operations/README.md'
const NORTH_STAR = 'docs/operations/NORTH-STAR.md'
const D100_GOAL = 'docs/operations/2026-09-21-d100-goal-canon.md'
const CURRENT = 'docs/operations/CURRENT-MILESTONE.md'
const ALWAYS_ON = 'docs/operations/ALWAYS-ON-HOST.md'
const INVENTORY = 'docs/operations/D100-DOCUMENT-INVENTORY.md'
const PERSONA_POOL = 'docs/operations/2026-08-30-persona-pool-design.md'
const HISTORICAL_ORIGINAL = 'docs/operations/2026-09-02-original-post-lane-strategy.md'
const HISTORICAL_AUTOMATION = 'docs/operations/2026-09-03-controlled-activity-automation-strategy.md'
const HISTORICAL_MILESTONES = 'docs/operations/2026-08-26-soransoran-milestones.md'
const HISTORICAL_SCHEDULER = 'docs/operations/2026-09-14-reliable-publish-scheduler.md'

const master = readFileSync(MASTER, 'utf8')
const index = readFileSync(INDEX, 'utf8')
const northStar = readFileSync(NORTH_STAR, 'utf8')
const d100Goal = readFileSync(D100_GOAL, 'utf8')
const current = readFileSync(CURRENT, 'utf8')
const alwaysOn = readFileSync(ALWAYS_ON, 'utf8')
const inventory = readFileSync(INVENTORY, 'utf8')
const personaPool = readFileSync(PERSONA_POOL, 'utf8')
const historicalOriginal = readFileSync(HISTORICAL_ORIGINAL, 'utf8')
const historicalAutomation = readFileSync(HISTORICAL_AUTOMATION, 'utf8')
const historicalMilestones = readFileSync(HISTORICAL_MILESTONES, 'utf8')
const historicalScheduler = readFileSync(HISTORICAL_SCHEDULER, 'utf8')

/**
 * 🔴 **역사 표시를 뺀 "지금 이렇다" 는 주장만 남긴다** (2026-09-30).
 *
 *    - 제목에 📜 가 붙은 절: 같은 수준 이상의 다음 제목 전까지 전부 역사다.
 *    - 📜 · 취소선(~~) · `옛 경로` 가 있는 줄: 그 줄만 역사다.
 *    - 코드 펜스 안의 `#` 은 제목이 아니다.
 *
 *    역사를 지우지 않으면서 옛 정책이 현재 문장으로 되살아나는 것을 잡으려면
 *    "역사라고 밝힌 곳" 과 "주장" 을 먼저 갈라야 한다.
 */
function activeTextOf(body: string): string {
  const out: string[] = []
  let historyLevel: number | null = null
  let fence = false
  for (const line of body.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    const h = fence ? null : /^(#{1,6})\s/.exec(line)
    if (h !== null) {
      const level = h[1]!.length
      if (historyLevel !== null && level <= historyLevel) historyLevel = null
      if (historyLevel === null && line.includes('📜')) {
        historyLevel = level
        continue
      }
    }
    if (historyLevel !== null) continue
    if (line.includes('📜') || line.includes('~~') || line.includes('옛 경로')) continue
    out.push(line)
  }
  return out.join('\n')
}

/** `from` 이 처음 나오는 곳부터 그 뒤의 `to` 전까지 */
function sectionIn(body: string, from: string, to: string): string {
  const a = body.indexOf(from)
  if (a < 0) return ''
  const b = body.indexOf(to, a + from.length)
  return body.slice(a, b < 0 ? body.length : b)
}

interface ForbiddenRule {
  readonly label: string
  readonly re: RegExp
  /** 이 파일들에만 적용한다. 없으면 권위 문서 다섯 전부 */
  readonly only?: readonly string[]
}

/**
 * 🔴 **active 문서에 다시 들어오면 실패하는 옛 정책** (reconciliation 2026-09-30 §10).
 *    부정문("~하지 않는다")은 걸리지 않게 긍정 서술형만 잡는다.
 */
const FORBIDDEN: readonly ForbiddenRule[] = [
  {
    label: 'capture·초안 시각을 원문 게시 시각처럼 쓰지 않는다',
    re: /관측 시각 proxy|capture[- ]time proxy|(수집|capture|적재|초안|draft) 시각을 (원문 )?(게시|publication) 시각(으로|처럼|대신)|sourceCapturedAt[^\n]{0,30}(으로|로) (신선도|나이|freshness)를? (잰다|판정한다|쓴다)|(적재|초안|draft) 시각[^\n]{0,15}(신선도|나이)[^\n]{0,8}(잰다|판정한다)/,
  },
  {
    label: '완성 글 700·2일치·14일치 재고를 성공 기준으로 쓰지 않는다',
    re: /(700|이틀|2일|14일)\s*(치|편|건)?[^\n|]{0,20}(완성 글|재고|stock|inventory)|(재고|stock)[^\n|]{0,15}(700|2일치|14일치)/,
  },
  {
    label: '사건별 신선도 분기·옛 초안 구제 경로를 두지 않는다',
    re: /(명절|선거|방송|날씨|이벤트|사건)[^\n]{0,15}(신선도|freshness|TTL)[^\n]{0,15}(분기|예외|연장)(한다|을 둔다|를 둔다|을 만든다|를 만든다)|timely|evergreen|(옛|오래된|이미 만든|식은) (초안|draft|글)[^\n]{0,20}(구제한다|살린다|되살린다|재사용한다|내보낸다)|rescue/,
  },
  {
    label: '사람이 env·stage 를 올리는 승격을 routine 으로 쓰지 않는다',
    re: /SORAN_(RELEASE|CAPACITY)_STAGE\s*=\s*d\d+|로 올리는 절차|(사람|운영자|창업자)[이가]?[^\n]{0,20}(stage|단계|env|Variable)[^\n]{0,12}(올린다|바꾼다|승격한다)|(7|14|21)일 (연속|대기)[^\n]{0,10}(뒤|후)에? 승격/,
  },
  {
    label: '별도 SEO 정보형 레인을 만들지 않는다',
    re: /SEO Bulk|SEO100|SEO[^\n]{0,8}(레인|Lane|lane)[^\n]{0,20}(만든다|운영한다|추가한다|가동한다|착수한다|준비한다)/,
  },
  {
    label: 'Persona 이름·active 행을 contract-valid 로 세지 않는다',
    re: /(active|이름)[^\n]{0,20}(곧|=|→)\s*(계약 유효|contract-valid)(?![^\n]{0,20}(않|아니))|(active 행|active 수|이름 수)[^\n]{0,15}(계약 유효|contract-valid)[^\n]{0,6}(로|으로) (센다|본다)/,
  },
  {
    label: '답글·대댓글을 영구 범위 밖으로 두지 않는다',
    re: /(대댓글|답글|reply|replies)[^\n]{0,25}(범위 \*{0,2}아님|범위가 아니다|범위 밖|영구히 (하지 않는다|만들지 않는다)|out of scope)/,
  },
  {
    label: 'Persona 사이 답글을 일괄 금지하지 않는다 (정본: 같은 reply-worthiness)',
    re: /(Persona|페르소나|봇)\s*끼리[^\n]{0,30}(만들지 않|금지|하지 않|않고)|Persona-to-Persona[^\n]{0,30}(금지|prohibit|forbid)|(Persona|페르소나) (간|사이)의? (대화|답글|대댓글)[^\n]{0,10}(금지|하지 않)/,
  },
  {
    label: '현재 SHA·PR 번호를 적지 않는다',
    only: [NORTH_STAR, MASTER],
    re: /`(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,12}`|`[0-9a-f]{40}`|(^|[\s(])#\d{3,4}\b|\bPR\s*#?\d{3,4}\b/,
  },
  {
    label: '현재 DB 수를 적지 않는다',
    only: [NORTH_STAR, MASTER],
    re: /(현재|지금)[^\n|]{0,30}\b\d+\s*(건|명|행)(?![가-힣])|\|\s*(User \/ Account|PersonaAuditLog|현재 사용 가능 재고|현재 행 수)\s*\|/,
  },
  {
    label: '단계 숫자·단계 상태를 적지 않는다',
    only: [NORTH_STAR],
    // 파일 이름(`…-d100-goal-canon.md`) 속 글자는 단계 주장이 아니다
    re: /(?<![-\w])[Dd](1|3|5|10|20|30|50|100)\b|\bPASS\b|\/day/,
  },
  {
    label: 'D100 canon 밖에 단계 표를 두지 않는다',
    only: [NORTH_STAR, CURRENT, MASTER, INDEX],
    re: /^\|\s*\*{0,2}[Dd](1|3|5|10|20|30|50|100)\*{0,2}\s*\|\s*\*{0,2}\d/,
  },  // ── 🔴 2026-10-11 P0-0 창업자 결정 — 옛 계약이 현재 문장으로 돌아오면 실패한다 ──
  {
    label: '평상시 매일 정확한 Dn 편수 · 매일 자동 재증명을 현재 계약으로 주장하지 않는다 (canon §1.1)',
    re: /(평상시|매일|하루마다)[^\n|]{0,25}정확히\s*(N|n|Dn|\d+)\s*편?[^\n|]{0,15}(공개한다|발행한다|채운다|낸다|강제한다)(?![^\n]{0,6}(않|아니))|매일[^\n|]{0,15}(자동 )?(REPROVE|재증명)(한다|으로 쓴다|로 쓴다|을 연다|를 연다)/,
  },
  {
    label: '며칠치 완성 글 재고 · 준비 단계 내일 전체 선생산을 현재 정책으로 쓰지 않는다 (canon §3)',
    re: /(7일치|일주일치|며칠치)[^\n|]{0,15}(완성 글|재고)[^\n|]{0,20}(만든다|준비한다|유지한다|쌓는다|쌓아 둔다)(?![^\n]{0,6}(않|아니))|내일[^\n|]{0,15}(준비 단계|capacity|D10)[^\n|]{0,15}(슬롯 )?전체[^\n|]{0,25}(만든다|구매한다|산다|생산한다|미리 준비한다)(?![^\n]{0,6}(않|아니))/,
  },
  {
    label: '회사 Mac 매거진 job 수를 낡은 4개로 고정하지 않는다 (현재 구성은 CURRENT 실측)',
    // 표 칸 경계(`| 회사 Mac 매거진 job | 4개 loaded |`)를 넘어서도 잡는다 · `14개` 같은 다른 수는 잡지 않는다
    re: /(매거진|magazine)[^\n]{0,16}?(?<!\d)4\s*개|(?<!\d)4\s*개[^\n|]{0,6}(매거진|magazine)/,
  },
  {
    label: 'MASTER 를 현재 권위 · 기본 필독으로 올리지 않는다 (REFERENCE)',
    re: /MASTER-OPERATING-SYSTEM\.md`?[^\n|]{0,60}(권위 문서다|정본이다|반드시 읽는다|기본 필독이다|현재 정책을 정한다)/,
  },
  {
    label: '저장소 밖 handoff · agent memory 를 정본으로 선언하지 않는다',
    re: /(soransoran-handoff|\.codex\/memories)[^\n|]{0,80}(정본이다|권위 문서다|정본으로 삼는다)|(외부|저장소 밖)[^\n|]{0,20}(handoff|memory|감사 보고서)[^\n|]{0,20}(정본이다|권위다|권위 문서다)/,
  },
  {
    label: 'North Star 에 Persona · 봇 · 운영자 활동을 넣지 않는다',
    only: [NORTH_STAR],
    re: /(Persona|봇|운영자)[^\n|]{0,30}(포함한다|North Star 에 넣는다|North Star 로 센다)/,
  },
]

/** 🔴 새 정책의 뼈대 — 빠지면 실패한다 (reconciliation 2026-09-30 §10 "Checks should also require") */
function REQUIRED(): ReadonlyArray<readonly [string, boolean]> {
  const out: Array<readonly [string, boolean]> = []
  /** 🔴 2026-10-11 P0-0: 권위는 세 문서다. MASTER 는 필요할 때만 여는 기술 지도·역사(REFERENCE) */
  const AUTHORITY: readonly string[] = AUTHORITY_TREE
  // ① 권위 인덱스는 하나
  const table = sectionIn(index, '## 권위 문서', '\n## ')
  const listed = [...table.matchAll(/^\|\s*\d+\s*\|\s*`([^`]+\.md)`/gm)].map((m) => m[1])
  out.push(['README 권위 표가 정확히 세 문서를 이 순서로 싣는다 (MASTER 제외)',
    JSON.stringify(listed) === JSON.stringify(AUTHORITY)])
  const reference = sectionIn(index, '## 기술 지도와 역사', '\n## ')
  out.push(['README 가 MASTER 를 필요할 때만 여는 비권위 문서로 따로 둔다',
    reference.includes('`MASTER-OPERATING-SYSTEM.md`')
    && reference.includes('필요할 때만')
    && reference.includes('기본 필독')
    && !table.includes('MASTER-OPERATING-SYSTEM.md')])
  out.push(['README 가 저장소 밖 handoff · 감사 보고서 · 외부 memory 를 정본이 아니라고 밝힌다',
    /handoff[^\n]{0,40}감사 보고서[^\n]{0,40}memory[^\n]{0,10}정본이 아니다/.test(index)])
  out.push(['README 가 AGENTS · CLAUDE 를 얇은 진입점으로 한정한다',
    /`AGENTS\.md`[^\n]{0,20}`CLAUDE\.md`[^\n]{0,40}얇은 진입점/.test(index)])
  out.push(['README 가 자기를 권위 인덱스 하나라고 밝힌다', index.includes('이 README 가 권위 인덱스 하나다')])
  for (const [file, body] of [[NORTH_STAR, northStar], [D100_GOAL, d100Goal], [CURRENT, current], [MASTER, master]] as const) {
    out.push([`${file} 가 README 권위 지도를 가리킨다`, body.includes('(./README.md)')])
  }
  const rivals = readdirSync('docs/operations')
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .filter((n) => readFileSync(join('docs/operations', n), 'utf8').includes('권위 인덱스 하나'))
  out.push(['다른 문서가 권위 인덱스를 자처하지 않는다', rivals.length === 0])
  // ② CURRENT-MILESTONE 은 as-of 시각을 가진다
  out.push(['CURRENT-MILESTONE 이 as-of 시각을 KST 분 단위로 적는다',
    /^> as-of: 20\d\d-\d\d-\d\d \d\d:\d\d KST$/m.test(current)])
  // ③ 답글 안전 불변식
  const invariants = ['자기 답글', '중복 답글', '고아 답글', '상한 없는 깊이', '두 화자 자동 루프',
    '삭제·신고된 대상', '안전 우회', '예산 우회']
  out.push(['canon 이 답글 안전 불변식 여덟 가지를 적는다', invariants.every((t) => d100Goal.includes(t))])
  // 🔴 2026-12-12 창업자 결정(C-1) — Persona 에게 온 실회원 말에는 그 Persona 가 답한다 · 옛 「물러서기 · 마지막 말 멈춤」 문장은 남지 않는다
  //    2026-12-16 — 글에 바로 단 말에는 글쓴 Persona 가 답한다 · 옛 「Persona 에게 온 말에만」 문장은 남지 않는다
  out.push(['canon 이 실회원 대화를 적는다 — Persona 에게 온 말에는 그 Persona, 글에 바로 단 말에는 글쓴 Persona 가 답하고 실회원 원문을 고치지·보관하지·말투 재료로 쓰지 않는다',
    d100Goal.includes('실회원 원문을 고치지 않는다 · 따로 보관하지 않는다 · 말투 재료로 쓰지 않는다. 답하려고 읽는다.')
    && d100Goal.includes('Persona 에게 온 말에 답한다') && d100Goal.includes('글에 바로 단 말에는 글쓴 Persona 가 답한다')
    && !d100Goal.includes('Persona 에게 온 말에만 답한다')
    && d100Goal.includes('정체(AI 인지 · 사람인지)를 묻는 말에는 답하지 않는다')
    && !d100Goal.includes('추가 댓글을 1건까지만 단다') && !d100Goal.includes('마지막 말이 실회원이면 멈춘다')
    && !activeTextOf(d100Goal).includes('reply-worthiness')])
  // ④ source-to-slot 판정과 용어
  out.push(['canon 이 source-to-slot 판정 하나와 원문 증거 용어를 정의한다',
    ['source-to-slot', '`sourcePostedAt`', '`sourceListedAt`', '`sourceCapturedAt`',
      'capture 시각은 게시 시각을 대신하지 않는다', '판정 함수는 하나다', '발행 직전',
      '`unknown` 은 공개 경로에 들어가지 않는다'].every((t) => d100Goal.includes(t))])
  out.push(['canon 이 Persona 네 상태와 "이름·active 행은 용량이 아니다" 를 적는다',
    ['designed', 'qualification-pending', 'contract-valid reserve', 'stage-active',
      '이름이나 active 행은 용량이 아니다'].every((t) => d100Goal.includes(t))])
  // ⑤ 새 정책마다 제거한 옛 경로
  const legacy = sectionIn(d100Goal, '## 11. 제거·대체한 옛 경로', '\n### ')
  const cells = legacy.split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('| 새 정책') && !l.startsWith('|---'))
    .map((l) => l.split('|').map((c) => c.trim()))
  out.push(['제거한 옛 경로 표가 10행 이상이고 모든 행이 옛 경로를 적는다',
    cells.length >= 10 && cells.every((c) => (c[2] ?? '').length >= 8)])
  for (const p of ['source-to-slot 판정', '발행 직전 재판정', '판정 함수 하나', 'JIT 공급', '증명일 준비도',
    '지속 준비도', 'Persona 4상태', '선택적 다중 턴', '자동 사다리', '계약 경계',
    // 🔴 2026-10-11 창업자 결정 — 새 정책마다 대체한 옛 경로를 같은 변경에서 적는다
    'Dn 최대 용량', '가까운 수요 지평', '댓글 event-assisted·공급 자연 예약', '원천 순위 하나', '날짜 정밀도 보존',
    'Persona 결정 분리', '자동 댓글 provenance', '댓글 최대 10 · 실제 답글', '실제 열람·노출 조회수', '초기 조회수·공감 보정',
    '자동 품질 생명주기', 'bounded creativity',
    // 🔴 2026-11-06 창업자 결정 — 예측은 경고 · 같은 실행 경로 · 공급 부족 재시험 · sourceAge 단일 정렬
    '공급 예측 경고화', '평상일·증명일 같은 경로', '공급 부족 재시험', '`sourceAge` 단일 정렬', '수집 시각 최신순', '하루 하나의 단계',
    // 🔴 2026-11-17/11-18 창업자 결정 — 대화 계획 · 비용 표본 · 06:15 수요 · 수집 재배분 · 82cook
    '대화 계획', '계획이 대화 크기를 정함', '글쓴이 아닌 사람 두 번까지', '비용 단가 표본 합산', '06:15 공급 회차의 수요 단계',
    '쫑알 2~6쪽 · 상세 20', '재선정은 신규가 남긴 자리', '축은 코드가 정함', '82cook 제외']) {
    out.push([`새 정책 "${p}" 이 제거한 옛 경로를 가진다`,
      cells.some((c) => (c[1] ?? '').startsWith(p) && (c[2] ?? '').length >= 8)])
  }
  // ⑤-b 🔴 2026-10-11 · 2026-11-19 창업자 결정의 뼈대 — 빠지면 실패한다
  const goalLiveEarly = activeTextOf(d100Goal)
  out.push(['canon §1.1 이 Dn 을 인증된 최대 용량 · 평상시 0..Dn · 하루 판정(비율) · 올림 · 유지 · 내림으로 정의한다',
    ['### 1.1 Dn 은 인증된 최대 용량이다', '증명된 최대 용량', '`0..Dn`', '**하루 판정**', '**올림**', '**유지**', '**내림**',
      '평상시의 부족분은 다음 날의 실패 증거가 아니다', '`src/lib/ladder-table.ts`'].every((t) => sectionIn(d100Goal, '### 1.1 Dn 은 인증된 최대 용량이다', '\n## ').includes(t))])
  out.push(['canon §6 이 하루 판정을 수 + 결의 비율 + 무결성으로 정하고 숫자를 다시 적지 않는다',
    goalLiveEarly.includes('하루 판정은 수와 결의 비율 + 무결성이다')
    && goalLiveEarly.includes('글 한 편의 누락이 하루를 무효로 만들지 않는다')
    && goalLiveEarly.includes('한 건이어도 그대로 막는다')
    && goalLiveEarly.includes('이 문서에 숫자를 다시 적지 않는다')
    // 🔴 옛 전부-아니면-0 문장이 현재 정책 본문에 다시 나오면 실패한다
    && !goalLiveEarly.includes('PASS 조건을 정확한 `N`으로 적용한다')
    && !goalLiveEarly.includes('`N-1`은 FAIL')])
  out.push(['canon §6 이 미달이어도 내리지 않고 · 내려가는 길을 brake 하나로 · 열린 단계를 CERTIFIED 로 잇는다',
    goalLiveEarly.includes('하루 판정이 FAIL 또는 UNKNOWN 이어도 공개 단계를 내리지 않는다')
    && goalLiveEarly.includes('내려가는 길은 brake 하나다')
    && goalLiveEarly.includes('열린 단계는 결정 행의 구조화된 `CERTIFIED` 칸이 다음 날로 잇고')
    && !goalLiveEarly.includes('READER_READY')
    && !goalLiveEarly.includes('같은 단계의 증명일을 다시 잡는다')])
  out.push(['canon §3.4 가 preflight·proof 공용 bounded envelope와 비용 표본(그날 정기 회차 전부 · 기록된 값끼리의 정합)을 고정한다',
    d100Goal.includes('정산 요청 20건 이상')
    && d100Goal.includes('정산 비율 95% 이상')
    && d100Goal.includes('절대 미상 건수 상한을 따로 두지 않는다')
    && d100Goal.includes('`supply-cost-envelope-v2`')
    && d100Goal.includes('하루 Dn proof의 비용 표본은 그날 정기 공급 회차 전부다')
    && d100Goal.includes('지금 시각표와 다시 대조하지 않는다')
    // 🔴 옛 "당일용 5회 / 다음 날용 2회" 구분과 손으로 적은 공급 시각이 정책 본문에 다시 나오면 실패한다
    && !activeTextOf(d100Goal).includes('다음날 준비 회차') && !activeTextOf(d100Goal).includes('`06:15·08:15·12:15·14:15·17:15`')
    && d100Goal.includes('`runId`와 `runSlot`이 같은 자연 예약 슬롯')
    && d100Goal.includes('producer가 `SCHEDULED_WINDOW_CLOSED`로 차단')
    && d100Goal.includes('처음부터 수동·event·복구인 요청은')
    && d100Goal.includes('자연 예약 실행 token까지 증명')
    && d100Goal.includes('사람이 제공사 사용량과 대조해')
    && d100Goal.includes('표본에서 지우지 않고 `ineligible`로 세어 `UNKNOWN`으로 닫는다')
    && d100Goal.includes('승인 예산 천장·신뢰 출처·proof 예산')
    && d100Goal.includes('`budgetDailyUsd`·`budgetCeilingUsd`·`budgetCapUsd`')
    && d100Goal.includes('`min(daily, ceiling)`')
    && d100Goal.includes('유효한 기록 중 가장 큰 cap')
    && d100Goal.includes('proof·preflight 표본의 provenance 책임')
    && d100Goal.includes('2026-11-05 KST부터만')
    && d100Goal.includes('그 이전 증거는 당시의 하루 전체 `usageUnknown=0`')])
  out.push(['canon §3.2.1 이 바퀴마다 공급 · 남은 예산 ÷ 남은 회차를 적고 공급 시각을 다시 적지 않는다',
    ['공급 회차는 수집 바퀴마다 한 번', '`SUPPLY_AFTER_COLLECT_MINUTES`', '예산 배분은 "남은 예산 ÷ 남은 회차" 하나다',
      '수집과 공급은 서로를 부르지 않는다'].every((t) => d100Goal.includes(t))
    && !activeTextOf(d100Goal).includes('proof-first') && !activeTextOf(d100Goal).includes('하루 7회')])
  out.push(['canon §3 이 생성 수요를 가장 가까운 실제 공개 기회로 정한다',
    d100Goal.includes('가장 가까운 실제 공개 기회')
    && d100Goal.includes('Persona 여력도 같은')])
  out.push(['canon §3.3 이 공급 자연 예약 · 댓글 event-assisted · 공통 lease · exactly-once 금지를 적는다',
    ['일반 공급 owner는 바퀴 표에서 계산한 고정 schedule 하나다', '공개 commit 이 첫 댓글을 깨운다', '정기 댓글 회차가 fallback',
      '실행 lease/token', '예외 공급 경로는 없다',
      'exactly-once 시스템을 새로 만들지 않는다']
      .every((t) => d100Goal.includes(t))])
  /**
   * 🔴 2026-11-06 창업자 결정 — 아침 공급·READY 예측은 경고이고, 평상일과 증명일은 같은 실행 경로다.
   *    대체한 제한 복구는 §11 📜 표와 §11.1 📜 전환기 호환에만 남는다. 현재 정책 본문(📜 밖)에 다시 나오면 실패한다.
   */
  const goalLive = activeTextOf(d100Goal)
  out.push(['canon 이 공급·READY 예측과 비용 추정을 경고·계획 입력으로, 올림 관문을 Persona·발행 구조로 정한다',
    ['공급·READY 예측은 경고·계획 입력이다', '단계 시험을 FAIL로 막지 않는다',
      '대상 단계의 runtime scheduler/profile 지원 ·',
      '발행 슬롯이 목표 `N`편을 물리적으로 담는 발행 용량',
      '**공급 비용 추정**은 경고·계획 입력이며 관문을 FAIL로 만들지 않는다',
      '이 문서는 별도의 단계 승인 천장을 두지 않는다',
      '모든 날은 같은 실행 경로를 쓴다', '실제 원천·READY 공급이 모자라 통과선에 못 미친 날은 결함이']
      .every((t) => goalLive.includes(t))])
  /**
   * 🔴 2026-11-06 교차 검토 — `StageDecision.capacity` 는 controller 가 계산한 다음 증명 준비 단계다.
   *    단계 hard gate 를 "승인 상한(capacity)" 로 부르면 존재하지 않는 승인 천장을 지어낸다. (비용 예산 천장은 별개다)
   */
  out.push(['🔴 canon 현재 정책 본문이 단계 hard gate 를 "승인 상한" 으로 부르지 않는다',
    !goalLive.includes('승인 상한') && !goalLive.includes('승인 상한(capacity)')])
  out.push(['🔴 canon 현재 정책 본문에 대체된 제한 복구·07:55/07:58 복구 사슬이 다시 나오지 않는다',
    !['stage-active-recovery-v2', '제한 복구', '07:58 fallback', '07:00·07:20·07:40·07:55·07:58',
      'controller-owned']
      .some((t) => goalLive.includes(t))])
  out.push(['canon 이 대체된 복구의 회계 경계를 📜 전환기 호환 절에만 격리한다',
    d100Goal.includes('### 11.1 📜 전환기 호환 — 대체됐지만 코드에 남은 경로 (정책 아님)')
    && sectionIn(d100Goal, '### 11.1 📜 전환기 호환', '\n### ').includes('`stage-active-recovery-v2`')
    && sectionIn(d100Goal, '### 11.1 📜 전환기 호환', '\n### ').includes('해당 코드를 지우는 변경에서 이 절의 항목도 함께 지운다')])
  // 🔴 2026-12-12 A 고르는 한 줄 — 순서는 게시 시각 최신순 · 자격은 게시 뒤 N 하나. 옛 두 축(72시간 · 수집 뒤 6시간)과
  //    수집 시각 최신순 · 시간당 댓글 순이 현재 문장으로 돌아오면 실패한다
  out.push(['canon §2.3 이 고르는 한 줄(댓글 ≥1 · 게시 최신순 · 게시 뒤 N)을 적고 옛 두 자격 축 · 수집 시각 순서를 현재 문장으로 두지 않는다 · 나이 bucket·quota 금지',
    goalLive.includes('**고르는 한 줄**')
    && goalLive.includes('**원천에서 댓글이 1개 이상 달린 글 가운데, 가장 최근에 쓰인 글부터,')
    && goalLive.includes('**순서는 게시 시각 최신순 하나다**')
    && goalLive.includes('**자격 = 예정 공개 시각 − 원문 게시 시각 < N** 하나다')
    && goalLive.includes('**게시 뒤 N 이 지난 원문은 자격 밖이다**')
    && goalLive.includes('runtime bucket·quota·예약석을 만들지 않는다')
    && !goalLive.includes('**순서는 수집 시각 최신순 하나다**')
    && !goalLive.includes('**72시간 자격 판정에만** 쓴다')
    && !goalLive.includes('72시간이 지난 원문은 자격 밖이다(hard exclusion)')
    && !goalLive.includes('시간당 댓글 →')
    && !goalLive.includes('`sourceAge` 오름차순 한 줄로 세운다')])
  out.push(['canon §2.3 이 원천 순위 하나를 창업자 순서 그대로 적는다',
    d100Goal.includes('hard safety/truth -> 발행 자격 gate (품질·독창성·게시 뒤 N 등 §2.2) -> 게시 시각 최신순 -> 결정적 tie')
    && d100Goal.includes('수집 시각 · 반응 백분위 · velocity · 시간당 댓글은 순서에 들어오지 않는다')
    && d100Goal.includes('출처별 우대 없음')
    && d100Goal.includes('주제형 숫자 보너스 없음')
    && d100Goal.includes('수집은 job 하나가 바퀴마다 원천 목록을 차례로 돈다')
    && !d100Goal.includes('`jjong 20 + humor 1` 이다')])
  // 🔴 2026-12-01 35+ 피벗 — 게시판 = 주제(뷰티 · 연예) 아니면 쓴 사람 나이대. 위험 판정은 모르면 보류 · 진열 정보는 모르면 기본값.
  //    옛 두 게시판 라우팅(중심 주제 MENOPAUSE → 갱년기톡)이 현재 문장으로 돌아오면 실패한다
  out.push(['canon §7 이 게시판을 주제 아니면 쓴 사람 나이대로 라우팅하고 옛 글 · 호환 경계를 닫는다',
    d100Goal.includes('게시판 라우팅 — 주제 아니면 쓴 사람 나이대')
    && d100Goal.includes('아니면 쓴 사람 나이대(30대 · 40대 · 50대+) 게시판이다')
    && d100Goal.includes('위험 판정은 모르면 보류, 진열 정보는 모르면 기본값')
    && d100Goal.includes('게시판 편수 quota·예약석·숫자 보너스를 만들지 않는다')
    && d100Goal.includes('옛 글은 주소 · 게시판을 그대로 둔다')
    && d100Goal.includes('실제로 운영됐던 옛 판(`auto-judge-v3` · `auto-judge-v4`)')
    && d100Goal.includes('손상됐거나 모르는/미래 판이면')
    && !d100Goal.includes('게시판 라우팅 — 중심 주제 하나')
    && !d100Goal.includes('갱년기톡 편수 quota')])
  out.push(['canon §2.1 이 날짜만 아는 게시 시각을 00:00 으로 지어내지 않는다',
    d100Goal.includes('날짜만 아는 게시 시각을 그날 00:00 으로 지어내지 않는다')])
  out.push(['canon §4.1 이 유료 생성 전 코드의 Persona 확정을 적는다',
    d100Goal.includes('유료 초안 생성 전에 코드가')
    && d100Goal.includes('생성기가 Persona 후보를 임의로 다시 고르지 않는다')])
  // §4.2 구간만 잘라 줄바꿈을 접어 비교한다. #641 이 원작가 정체를 제거했으므로 "수집 작성자 대조 gate"는 증명 불가능하다.
  // 복사 금지는 구조 증명(source author 후보 입력 0)으로, 충돌은 라이브 회원·기존 Persona·cohort 내 대조로 잠근다.
  const canon42 = (d100Goal.split(/^### 4\.2 /m)[1] ?? '').split(/^#{2,3} /m)[0].replace(/\s+/g, ' ')
  out.push(['canon §4.2 가 집계 분포만 쓰고 닉네임 복사·작성자 입력 없이 구조 증명과 라이브 충돌 대조로 확장 Persona 를 만든다',
    d100Goal.includes('실제 고객 작명 분포를 닮되 복사하지 않는다')
    && canon42.includes('길이·리듬·평범한 작명 습관의 집계 분포')
    && canon42.includes('문자열을 후보로 복사·변형·노출하지 않는다')
    && canon42.includes('후보 생성 입력으로도 쓰지 않는다')
    && canon42.includes('source author 는 후보 생성·배정에 들어갈 수 없다')
    && canon42.includes('npm run persona:source-author-check')
    && canon42.includes('npm run persona:gate6b-check')
    && canon42.includes('"크롤 작성자 충돌 0"이라 부르지 않는다')
    && canon42.includes('현재 회원, 비활성·폐기로 남은 정체성까지 포함한 모든 기존 Persona, 같은 신규 cohort 안의 exact 충돌과')
    && canon42.includes('near 충돌을 모두 거절한다')
    && canon42.includes('DB create 전에 한 번, create 트랜잭션·활성화 순서 안에서 다시 판정한다')
    && !canon42.includes('수집 작성자 대조')])
  out.push(['canon §5 가 자동 runner provenance 댓글만 자동 증명에 센다',
    d100Goal.includes('자동 증명에는 자동 runner provenance 가 있는 댓글만 센다')
    && d100Goal.includes('bounded recovery')])
  out.push(['canon §5 가 첫 댓글 1 + 추가 댓글·답글(구조 상한 = 코드 값)과 실제 스레드 행을 고정한다',
    d100Goal.includes(`합계 \`1..${PERSONA_COMMENTS_PER_POST_MAX}\`건`)
    && d100Goal.includes('부모 댓글을 가리키는 실제 스레드 행')
    && d100Goal.includes('모든 글을 상한으로 채우지 않는다')
    && d100Goal.includes('답글로 최대 3회')])
  out.push(['canon §5.2 가 글마다의 대화 계획(실제 최종 분포에서 뽑은 크기 · 실제 시차 × 한국 시계 · 자리 종류 셋 · 타인 3명 분모)과 글쓴이 아닌 사람 두 번까지를 적는다',
    ['### 5.2 대화 계획', '**글당 Persona 댓글 수(첫 댓글 포함) = 출처 목록에서 잰 실제 최종 댓글 수 분포에서 글 id 로 뽑은 값**',
      '크기는 원천 수의 크기를 따르지 않는다 — 실제 최종 분포를 따른다. 원천 수를 모르는 글만 1 이다',
      '**적재 때 저장된 관측**', '**대화 마감**',
      '§6 의 「타인 3명」은 계획이 3명을 세울 수 있는 글만 분모로 센다', '자리 종류는 셋이다', '(`slotDueAtMs`)',
      '글쓴이 아닌 Persona 는 한 글에 두 번까지 말한다', '새 댓글을 두 번 달지 않는다', '한 댓글에는 답이 하나만 달린다',
      '한 후보의 실패가 글을 멈추지 않는다', '`src/lib/persona-thread-target.ts`'].every((t) => d100Goal.includes(t))
    && !d100Goal.includes('같은 글에서 한 번만 말한다') && !/대화 hook만 대상|첫 댓글도 대화 기능을 쓴다/.test(d100Goal)
    // 🔴 지운 옛 판(12-17) — 원천 수 그대로 · 마감에서 역산한 간격이 현재 정책 문장으로 되살아나지 않는다
    && !d100Goal.includes('원천의 댓글 수 그대로**') && !d100Goal.includes('대화 마감에서 역산한다')
    // 🔴 지운 옛 판(12-17 정정) — 원천 수를 크기의 하한으로 쓰던 「큰 쪽」 문장이 되살아나지 않는다
    && !d100Goal.includes('가운데 큰 쪽**') && !d100Goal.includes('원천이 크면 원천을 따른다')
    // 🔴 지운 옛 판(12-14 · #993) — 목표 평균 줄 · 뜨거운 글 칸이 현재 정책 문장으로 되살아나지 않는다(§11 대체 표 한 줄은 역사)
    && !d100Goal.includes('**글당 목표 평균**') && !d100Goal.includes('**뜨거운 글**') && !d100Goal.includes('같은 판독**(`src/lib/persona-thread-hot.ts`)')])
  out.push(['canon §5.2 가 추가 댓글의 일상 경험 허용과 막는 것 넷을 적고 첫 댓글은 제외한다',
    ['가벼운 일상 경험을 자기 이야기로 말해도 된다', '막는 것은 넷뿐이다', '의료 사실', '갱년기를 자기 일로', '부부 사이가 틀어진 일',
      '설정 모순', '첫 댓글은 이 허용을 받지 않는다'].every((t) => d100Goal.includes(t))])
  out.push(['canon §3.4 가 비용 단가 표본(현재 품질 계약 → 최소 표본 미만이면 72시간 창 합산 → 그래도 모자라면 UNKNOWN)을 적는다',
    ['**비용 단가의 표본**', '하루 목표 ÷ 3 올림', '같은 72시간 창의 모든 품질 계약', '합치는 것은 비용 단가 한 칸뿐이다',
      '재고와 수율은 현재 품질 계약 표본만 센다'].every((t) => d100Goal.includes(t))
    && !d100Goal.includes('rolling 72h cohort') && !d100Goal.includes('완전 정산된 소표본을 이유 없이 막지 않되')])
  // 🔴 (2026-11-23) 공개 하루 전체 — 그날 결정(01:50) 전 회차는 공급 · 댓글 · 발행 모두 전날 결정이 지킨 단계로 잇는다(댓글은 브레이크 날 제외).
  //    옛 문장("발행과 댓글은 언제나 그날 결정만" · "시험일이면 기반 단계")은 코드(`headStartFor` · 전날 release)와 다르다 — 남으면 FAIL
  out.push(['canon 이 결정 전 회차의 단계(공급 · 댓글 · 발행이 전날 결정으로 · 결정 01:50)를 §3 과 §6 에 적는다',
    d100Goal.includes('**결정 전 회차의 단계**')
    && d100Goal.split('그날 결정 전에는 공급 · 댓글 · 발행 모두 전날 결정이').length - 1 === 2
    && d100Goal.includes('그날 결정은 01:50 에 돈다') && d100Goal.includes('그날 결정(01:50) 전 회차다')
    && !d100Goal.includes('발행과 댓글은 언제나 그날 결정만 따른다') && !d100Goal.includes('시험 대상 단계가 아니라 그 기반 단계다')])
  out.push(['canon §13 이 82cook 을 수집원에서 뺐다고 적고 필수 수집원이라고 하지 않는다',
    d100Goal.includes('## 13. 82cook — 수집원에서 뺐다') && !d100Goal.includes('필수 수집원이다') && !d100Goal.includes('향후 82cook')])
  // 🔴 2026-12-01 창업자 정정 — 목적은 진짜 사람 커뮤니티이고 검색은 수단이다. 절 이름이 수단을 목적처럼 읽히게 하면 실패한다
  out.push(['NORTH-STAR 가 지금 단계의 수단(검색 유입 · 비회원 가입 · 초기 실회원)을 적고 canon 이 그 절을 가리킨다',
    ['## 지금 단계의 수단(성장 동력)', '네이버 검색 노출과 유입', '사람이 사는 곳으로 느끼고 가입', '실회원이 적은 것이 당연하다'].every((t) => northStar.includes(t))
    && d100Goal.includes('「지금 단계의 수단(성장 동력)」')
    && !northStar.includes('## 지금 단계의 목적') && !d100Goal.includes('「지금 단계의 목적」')])
  out.push(['NORTH-STAR 고객이 35+ 여성(중심 35~44)이고 본질에 관계(친구처럼 · 자매처럼)가 있다',
    northStar.includes('35세 이상 여성. **중심은 35~44세 여성이다.**')
    && northStar.includes('**친구처럼, 때로는 자매처럼**')
    && !northStar.includes('40대 중반~60대 중반') && !northStar.includes('핵심은 50대')])
  out.push(['canon 이 글 쓰는 Persona 의 나이 구성을 명단으로 지키고 옛 30대 10% · cohort canary 문장을 두지 않는다',
    d100Goal.includes('30~34 8% · 35~39 35% · 40~44 35% · 45~50 15% · 51~55 6% · 56+ 1%')
    && d100Goal.includes('글 쓰는 Persona 의 나이 구성은 명단으로 지킨다')
    && !d100Goal.includes('전체의 10% 로 넣고') && !d100Goal.includes('별도 cohort canary')])
  out.push(['canon §5 에 옛 「실회원 댓글에는 자동으로 답하지 않는다」 문장이 남지 않는다(2026-12-12 C-1)',
    !d100Goal.includes('실회원 댓글에는 자동으로 답하지 않는다')])
  out.push(['North Star와 canon이 실제 값(실제 상세 열람·목록 노출)을 내부에 분리해 남긴다',
    [northStar, d100Goal].every((body) => body.includes('실제 상세 열람') && body.includes('실제 목록 노출'))
    && d100Goal.includes('내부 원장에서는 두 값을 분리')
    && d100Goal.includes('관리자·Persona·자동화·검색봇을 제외')])
  // 🔴 2026-11-18 창업자 결정 — 조회수·공감 초기 보정. 결정 다섯 줄이 두 문서에 같은 글자로 있고, 구현됨(2026-12-03)과 실제 값 분리를 밝힌다
  out.push(['North Star와 canon이 조회수·공감 초기 보정의 결정 다섯 줄을 같은 문장으로 적고 "구현됨"과 실제 값 분리를 밝힌다',
    [northStar, d100Goal].every((body) => ['대상은 글의 조회수와, 글·댓글의 공감 수다.',
      '글의 나이와 댓글 수에 맞춰 자연스럽게 늘어나는 값을 실제 값에 더해 보여 준다.', '회원 약 1만 명에서 끈다.',
      '더해 보여 주는 값은 North Star 지표 · 내부 보고 · 단계 증거에 넣지 않는다. 화면 안의 순서(댓글 공감순)는 보이는 숫자와 같은 값으로 선다 — 숫자와 순서가 어긋나는 것이 먼저 가짜로 보인다.',
      '접속자 수 · "지금 N명 보는 중" 같은 실시간 표시는 하지 않는다.',
      '결정됨 · 구현됨(2026-12-03 전환 · `src/lib/display-counts.ts`) — 화면의 조회수·공감은 실제 값에 더한 값이고, 내부 원장·보고·단계 증거는 실제 값만 쓴다.'].every((t) => body.includes(t)))
    && [northStar, d100Goal].every((body) => !body.includes('아직 구현 전 — 지금 화면의 숫자는 실제 열람·노출이다'))
    // 2026-12-12 D9 — 옛 문장(「순위와 North Star 지표에는 넣지 않는다」)은 댓글 공감순과 부딪혀 지웠다. 되살아나면 FAIL
    && [northStar, d100Goal].every((body) => !body.includes('실제 값은 내부에 따로 남기고, 순위와 North Star 지표에는 넣지 않는다.'))])
  out.push(['canon 이 더해 보여 주는 값을 실제 값 원장·순위·North Star·단계 증거에 섞는 것과 실시간 표시를 금지한다',
    d100Goal.includes('더해 보여 주는 값을 실제 값 원장에 쓰지 않는다')
    && d100Goal.includes('실제 값 원장·글 순위·North Star 지표·단계 증거에 섞기')
    && d100Goal.includes('같은 실시간 표시 만들기')
    && d100Goal.includes('공개 조회수로 홈·베스트 순위를 올리지 않는다')])
  out.push(['NORTH-STAR 가 Persona · 봇 · 운영자 활동을 North Star 에서 제외한다',
    northStar.includes('Persona · 봇 · 운영자 활동은 제외한다')])
  // ⑤-c 🔴 상대 링크 무결성 — 권위 문서 · 인덱스 · 목록
  for (const f of [NORTH_STAR, D100_GOAL, CURRENT, INDEX, INVENTORY]) {
    const broken = brokenLinksOf(f)
    out.push([`${f} 의 상대 링크가 모두 실제 파일을 가리킨다${broken.length > 0 ? ` (깨짐: ${broken.slice(0, 3).join(', ')})` : ''}`,
      broken.length === 0])
  }
  // ⑥ 문서별 역할
  out.push(['NORTH-STAR 가 현재성과 이어지는 대화를 다시 올 이유로 적는다',
    northStar.includes('**현재성.**') && northStar.includes('**이어지는 대화.**')])
  out.push(['MASTER 가 자기를 기술 지도와 역사 증거로 한정한다',
    master.includes('현재 운영 상태도, 현재 정책도 말하지 않는다')])
  out.push(['MASTER 목표 루프 지도가 구현 상태를 주장하지 않는다고 밝힌다',
    master.includes('### 3.1 목표 루프') && master.includes('이 지도는 목표 구조다')])
  out.push(['MASTER DB 스냅샷(§6.3)은 역사 절 안에만 있다',
    master.includes('### 6.3 DB 스냅샷') && !activeTextOf(master).includes('### 6.3 DB 스냅샷')])
  out.push(['MASTER 완성 글 고정 재고선 절(§8.0-D100)은 역사 절 안에만 있다',
    master.includes('### 8.0-D100') && !activeTextOf(master).includes('### 8.0-D100')])
  out.push(['MASTER 30% ratio 기본 상한 문단은 역사 절 안에만 있다',
    master.includes('Persona 댓글은 전체 댓글의 30% 이하를 기본 안전 상한으로 한다')
    && !activeTextOf(master).includes('전체 댓글의 30% 이하를 기본 안전 상한')])
  out.push(['README 가 상시 호스트 문서를 현재 실행 runbook으로 분리한다',
    index.includes('## 현재 실행 runbook — 정책 투표권 없음')
    && sectionIn(index, '## 현재 실행 runbook', '\n## ').includes('`ALWAYS-ON-HOST.md`')
    && sectionIn(index, '## 현재 실행 runbook', '\n## ').includes('`launchd/README.md`')])
  out.push(['D100 canon 이 상시 호스트를 모든 운영일의 선행조건으로 둔다',
    d100Goal.includes('상시 호스트는 D100의 마지막 마일스톤이 아니라 모든 운영일의 선행조건이다')
    && d100Goal.includes('운영 창에 잠들거나')])
  out.push(['상시 호스트 runbook 이 집 Mac 단일 owner 결정을 기록한다',
    alwaysOn.includes('집 Mac 한 대를 D100 9개 job의 유일한 owner로 쓴다')
    && alwaysOn.includes('두 Mac에서 D100을 동시에 실행하지 않는다')])
  out.push(['상시 호스트 runbook 이 clamshell 실패와 migration blocker를 기록한다',
    alwaysOn.includes('clamshell sleep')
    && alwaysOn.includes('`persona-autogen`')
    && alwaysOn.includes('`queue-locks`')])
  out.push(['상시 호스트 runbook 이 완료된 보조 Mac owner와 AC 계약 차이를 기록한다',
    alwaysOn.includes('cutover는 완료됐다')
    && alwaysOn.includes('D100 9개 job loaded')
    && alwaysOn.includes('AC 상시 연결')
    && alwaysOn.includes('배터리 임계값 Slack 알림')])
  out.push(['82cook live canary를 공용 Wi-Fi에서 금지한다',
    master.includes('도서관·스타벅스 등 공용 Wi-Fi에서는 82cook live 수집을 하지 않는다')])
  // ⑦ 문서 분류는 파일 날짜가 아니라 역할로 고정한다
  out.push(['README 가 날짜가 아니라 authority·실행 입력·역사 역할로 문서를 분류한다',
    index.includes('D100-DOCUMENT-INVENTORY.md')
    && index.includes('날짜가 붙은 문서라도 runtime이 구조화해 직접 읽는')
    && index.includes('EXECUTABLE_INPUT')])
  const invAuthority = sectionIn(inventory, '## 2. AUTHORITY', '\n### ')
  const invReference = sectionIn(inventory, '### 2.1 REFERENCE', '\n## ')
  const invListed = [...invAuthority.matchAll(/^\|\s*`([^`]+\.md)`\s*\|/gm)].map((m) => m[1])
  out.push(['D100 문서 목록이 여섯 분류를 고정하고 AUTHORITY 를 README 와 같은 세 문서로 싣는다',
    ['AUTHORITY', 'REFERENCE', 'EXECUTABLE_INPUT', 'RUNBOOK', 'HISTORY', 'ADJACENT'].every((t) => inventory.includes(`\`${t}\``))
    && JSON.stringify(invListed) === JSON.stringify(AUTHORITY)])
  out.push(['D100 문서 목록이 MASTER 를 REFERENCE(기본 필독 아님)로만 분류한다',
    invReference.includes('`MASTER-OPERATING-SYSTEM.md`')
    && invReference.includes('기본 필독이 아니다')
    && !invAuthority.includes('MASTER-OPERATING-SYSTEM.md')])
  out.push(['D100 문서 목록이 저장소 밖 handoff · memory 를 분류 밖 비정본으로 적는다',
    /저장소 밖 handoff[^\n]{0,60}memory[^\n]{0,40}분류에도 들지 않는다/.test(inventory)])
  out.push(['MASTER 가 기본 필독이 아니라고 머리말에 밝힌다',
    master.slice(0, 1_500).includes('기본 필독 문서가 아니다')])
  const operationDocs = readdirSync('docs/operations')
    .filter((name) => name.endsWith('.md'))
  out.push(['D100 문서 목록이 operations 최상위 Markdown을 정확한 파일명으로 전부 분류한다',
    operationDocs.every((name) => inventory.includes(`\`${name}\``))])
  out.push(['Persona Pool 문서가 §5 좁은 실행 입력이고 현재 상태 authority가 아니라고 밝힌다',
    personaPool.slice(0, 1_500).includes('좁은 실행 입력')
    && personaPool.slice(0, 1_500).includes('EXECUTABLE_INPUT')
    && personaPool.slice(0, 1_500).includes('단계별 인원 목표·현재 active 수·D100 정책은 정하지 않는다')
    && !personaPool.slice(0, 500).includes('구현 미착수')])
  for (const [file, body] of [
    [HISTORICAL_ORIGINAL, historicalOriginal],
    [HISTORICAL_AUTOMATION, historicalAutomation],
    [HISTORICAL_MILESTONES, historicalMilestones],
    [HISTORICAL_SCHEDULER, historicalScheduler],
  ] as const) {
    out.push([`${file} 가 역사 문서이며 현재 정책에 투표하지 않는다고 밝힌다`,
      body.slice(0, 1200).includes('역사 문서')
      && body.slice(0, 1200).includes('현재 정책에 투표하지 않는다')])
  }
  return out
}

let passed = 0
let failed = 0

function check(label: string, condition: boolean): void {
  if (condition) {
    passed += 1
    console.log(`PASS ${label}`)
    return
  }
  failed += 1
  console.error(`FAIL ${label}`)
}

const requiredSections = [
  '## 1. 목적, 본질, 철학',
  '## 2. North Star와 지표 위계',
  '## 3. 전체 시스템 구조',
  '## 4. Lane별 계약과 실제 상태',
  '## 5. AI API와 모델 정본',
  '## 6. 현재 main, 설정, DB',
  '## 7. 마일스톤과 진행률',
  '## 8. Scale: 현재 능력과 목표',
  '## 9. 댓글 규모와 ratio 계약',
  '## 10. 82cook 사건과 수집 원칙',
  '## 11. 문서 감사 결과',
  '## 12. 다음 실행 계획',
  '## 13. 전략 변경 프로토콜',
]

for (const heading of requiredSections) {
  check(`Master 필수 절: ${heading}`, master.includes(heading))
}

check('운영 문서 index가 목적→D100 목표→현재 실행→기술 지도의 권한 순서를 지킨다', (() => {
  const positions = [
    index.indexOf('`NORTH-STAR.md`'),
    index.indexOf('`2026-09-21-d100-goal-canon.md`'),
    index.indexOf('`CURRENT-MILESTONE.md`'),
    index.indexOf('`MASTER-OPERATING-SYSTEM.md`'),
  ]
  return positions.every((position) => position >= 0)
    && positions.every((position, i) => i === 0 || positions[i - 1]! < position)
})())
check('North Star가 원문의 참여 동력 보존과 억지 자극 금지를 함께 정의한다',
  northStar.includes('원문의 참여 동력을 없애면 실패다')
  && northStar.includes('잔잔한 일상 원문은 잔잔한 글로 살아나도 된다')
  && northStar.includes('선정성을 억지로 넣는다'))
check('D100 목표가 참여 신호를 사용하되 안전 검사를 우회하지 않는다',
  d100Goal.includes('원천 상대 반응 증거')
  && d100Goal.includes('참여 신호는 안전·사실 검사를 우회하지 않는다'))
check('D100 목표가 수동 물량을 단계 PASS에서 제외한다',
  d100Goal.includes('수동 물량은 성공이 아니다') && d100Goal.includes('commissioning'))
check('D100 목표가 사람 승인 글을 자동 단계 목표에서 제외한다',
  d100Goal.includes('단계 목표 편수는 자동 READY 글만으로 채워야 한다'))
check('D100 목표가 Persona 다양성과 지속 용량을 단계 계약에 포함한다',
  d100Goal.includes('Persona 확장 계약') && d100Goal.includes('계약 유효 화자'))
check('D100 목표가 canary 운영 하한과 지속 다양성 300명을 구분한다',
  d100Goal.includes('자동 canary를 실행할 **운영 하한**')
  && /\| D100 \| 100 \| 180 \| \*\*300\+\*\* \| 100 \| 대화 계획\(§5\.2\) \|/.test(d100Goal)
  && /300명은 상한이\s*아니라 첫 지속 운영 목표/.test(d100Goal))
check('D100 목표가 고정 20% READY 할증과 상세 원천 고정 환산을 폐기한다',
  d100Goal.includes('보충량은 고정 할증이 아니라 실측이다')
  && d100Goal.includes('근거 없는 20%를 영구 gate로 만들지 않는다')
  && d100Goal.includes('READY 생산량과 상세 원천 필요량은 §3.1의 실측 보충 계약으로 계산한다')
  && !d100Goal.includes('| 단계 | 공개 글/day | READY/day | 상세 원천/day |'))
check('D100 목표가 정치 선동과 연예·방송·셀럽을 분리한다',
  d100Goal.includes('정치와 공개 인물을 한 필터로 묶지 않는다')
  && d100Goal.includes('연예인·배우·가수·방송인·셀럽')
  && d100Goal.includes('정치적 조직화·선동과 생활 이야기를 문맥으로 분리한다'))
check('D100 목표가 첫 댓글 증명과 대화 계획의 대화량을 구분한다 — 계획의 숫자는 단계 PASS 기준이 아니다',
  d100Goal.includes('첫 댓글 1건은 증명용 하한')
  && d100Goal.includes('계획의 숫자는 단계 PASS 기준이 아니다')
  && d100Goal.includes('계획보다 적게 달린 글을')
  && d100Goal.includes(`합계 \`1..${PERSONA_COMMENTS_PER_POST_MAX}\`건`))
// 2026-12-12 D — 순서는 말을 건 사람 수(Persona 포함)의 화면 편성 · 실회원 반응은 성과 지표로 따로. 옛 「실회원 우선」 문장이 되살아나면 FAIL
check('NORTH-STAR · D100 목표가 홈·베스트 순서(화면 편성)와 실회원 반응(성과)을 가른다',
  northStar.includes('홈과 베스트의 순서는 그 글에 말을 건 사람 수(Persona 포함)와 현재성으로 정한다. 이것은 화면 편성이지 성과가 아니다')
  && d100Goal.includes('홈·베스트 순서는 화면 편성이고, 실회원 반응은 따로 센다')
  && d100Goal.includes('Persona 가 올린 인기는 North Star 와 단계 증거에서 실사용자 반응을 대신하지 않는다')
  && d100Goal.includes('Persona 댓글 대상 우선순위는 홈 노출 · 인기를 입력으로 받지 않는다')
  && !northStar.includes('홈과 베스트는 실회원의 반응과 현재성을 우선하고')
  && !d100Goal.includes('홈·베스트는 실회원 반응을 우선한다'))
check('D100 목표가 M0~M7을 날짜가 아니라 완료 증거로 정의한다',
  d100Goal.includes('마일스톤 — 날짜가 아니라 증거로 이동한다')
  && Array.from({ length: 8 }, (_, i) => `| M${i} |`).every((t) => d100Goal.includes(t)))
/**
 * 🔴 2026-11-06 정정 — 하루는 create-only StageDecision 하나 · 공개 단계 하나 · 정확 N 증명 최대 한 번이다.
 *    PASS 확정 뒤 다음 단계는 다음 KST 운영일 첫 슬롯 전 결정으로만 연다. "같은 날 남은 슬롯" 시작은 현재 정책 본문에서 금지.
 */
check('D100 목표가 연속 통과 뒤 다음 KST 운영일의 결정으로 한 칸 올린다 (임의 대기 없음)',
  d100Goal.includes('**다음 KST 운영일**의 controller 결정으로 한 칸 올린다')
  && d100Goal.includes('KST 하루에는 create-only `StageDecision` 하나, 공개 단계 하나다')
  && d100Goal.includes('임의의 달력 대기를 넣지 않는다')
  && d100Goal.includes('사람이 env나 stage를 바꾸지 않는다'))
check('🔴 D100 목표 현재 정책 본문이 같은 날 다음 단계 시작을 말하지 않는다',
  !activeTextOf(d100Goal).includes('같은 날 남은 유효 슬롯으로')
  && !activeTextOf(d100Goal).includes('같은 날 남은 슬롯 또는'))
check('🔴 D100 목표가 마지막 예약의 공급 lease busy·unknown 을 무결성 안전 HOLD 로 적는다(예측 경고가 아니다)',
  activeTextOf(d100Goal).includes('마지막 controller 예약까지 공급 lease가 busy·unknown이면 무결성 안전 HOLD다')
  && !activeTextOf(d100Goal).includes('공급 상태를 모르면 그 사실은 예측 경고'))
/**
 * 🔴 2026-09-30: 첫 canary 2일치 · 지속 14일치 **완성 글 재고** 검사를 뒤집었다.
 *    옛 판은 그 문구를 **강제**했다 — 검사가 폐기된 정책의 편에 서 있었다.
 *    지금은 증명일 준비도와 지속 준비도를 따로 정의하고, 둘 다 완성 글 며칠 치로 재지 않는다.
 */
check('D100 목표가 올림 관문과 지속 준비도를 따로 정의한다',
  /\*\*올림 관문\*\*:[\s\S]{0,200}슬롯/.test(d100Goal)
  && /\*\*지속 준비도\*\*:[^\n]*반복 관측/.test(d100Goal)
  && d100Goal.includes('둘 다 완성 글을 며칠 치 쌓아 둔 양으로 재지 않는다'))
check('D100 목표가 감사를 20% 표본 계약으로 고정한다',
  d100Goal.includes('ceil(자동 발행 N × 20%)')
  && d100Goal.includes('전수 감사를 새 선행조건으로 만들지 않는다'))
/** 🔴 CURRENT-MILESTONE 은 정책을 복제하지 않는다 — 상태와 다음 실행만 */
check('현재 실행이 code / deployed / operating PASS 를 한 표의 세 칸으로 나눈다',
  /^\| 축 \| code PASS \| deployed PASS \| operating PASS \|/m.test(current))
check('현재 실행이 모르는 운영 결과를 UNKNOWN 으로 적을 수 있다',
  current.includes('UNKNOWN') && /관측하지 않은 것을 PASS\s*로 쓰지 않는다/.test(current))
check('현재 실행이 다음 critical path 를 표 하나로 적는다',
  current.includes('## 5. 다음 critical path') && /^\| D\d+-FIX \|/m.test(current))
check('현재 실행의 대화 절이 canon §5 와 같은 reply-worthiness 를 가리킨다',
  current.includes('첫 댓글 1 + 대화 계획')
  && current.includes(`총 구조 상한 ${PERSONA_COMMENTS_PER_POST_MAX}`)
  && current.includes('글쓴이 답글 최대 3회')
  && current.includes('automatic provenance'))
/**
 * 🔴 2026-10-11 P0-0: 옛 판은 "10월 8일 자동 5/5 · PR #677 · 공급 11/12" 같은 **그날의 문자열**을 요구했다.
 *    상태가 바뀌어 문서를 사실대로 고치면 검사가 깨지는 구조였다 — 검사가 낡은 사실의 편에 섰다.
 *    지금은 어느 시점에도 성립해야 하는 **구조**를 본다: 최신 결정을 코드 모양으로 적는가, 증거 날짜가 있는가,
 *    blocker 를 preflight 코드로 적는가, main 과 runtime 을 따로 적는가, 완료된 PR 이 다시 활성 목록에 오지 않는가.
 */
const currentLive = activeTextOf(current)
check('현재 실행이 최신 자연 controller 결정을 결정 모양(상태 · 공개 · 준비)으로 적는다',
  /`(REPROVE|TRIAL|HOLD|PREPARE|PROMOTE) · 공개 d\d+ · 준비 d\d+`/.test(currentLive))
check('현재 실행이 최신 d 단계 증거를 날짜와 판정으로 적는다',
  /\d\d-\d\d d\d+ 증거[^\n]{0,8}(PASS|FAIL|UNKNOWN)/.test(currentLive))
const blockerHeading = /^## 3\. (D\d+) 개방의 정확한 blocker$/m.exec(current)
check('현재 실행이 현재 단계 blocker 를 preflight 코드로 적는다',
  blockerHeading !== null
  && /^\| `[A-Z0-9_]+` \|/m.test(sectionIn(current, blockerHeading?.[0] ?? '', '\n## ')))
check('현재 실행이 보조 Mac D100 owner · 회사 Mac D100 0 · Persona contract-valid 를 현재 상태로 적는다',
  /보조 Mac D100 job \| \d+개 loaded/.test(currentLive)
  && /회사 Mac D100 job \| 0/.test(currentLive)
  && /contract-valid \d+ · active \d+/.test(currentLive))
{
  /** 🔴 main 과 D100 runtime 을 별도 칸으로 — runtime SHA 는 문서 전체에서 하나여야 한다 */
  const mainRow = /^\| 원격 main[^|\n]*\| `([0-9a-f]{40})` \|/m.exec(currentLive)
  const runtimeRow = /^\| 보조 Mac D100 runtime HEAD = pin = manifest \| `([0-9a-f]{40})`/m.exec(currentLive)
  check('현재 실행이 원격 main 과 D100 runtime(HEAD = pin = manifest)을 별도 칸에 40자 SHA 로 적는다',
    mainRow !== null && runtimeRow !== null)
  const runtimeSha = runtimeRow?.[1] ?? ''
  const otherRuntime = currentLive.split('\n').filter((l) =>
    /(runtime|pin|manifest)/.test(l)
    && [...l.matchAll(/`([0-9a-f]{7,40})`/g)].some((m) => !runtimeSha.startsWith(m[1]!) && m[1] !== mainRow?.[1]))
  check('🔴 현재 실행에 다른 runtime SHA 가 섞여 있지 않다 (낡은 runtime 값 금지)', otherRuntime.length === 0)
  for (const l of otherRuntime.slice(0, 2)) console.log(`     🔴 ${l.trim().slice(0, 120)}`)
}
{
  /** 🔴 완료로 기록한 PR 은 다음 critical path 표에 다시 나오지 않는다 */
  const done = new Set([...(/📜 완료되어 활성 목록에서 뺀 작업:[^\n]*/.exec(current)?.[0] ?? '')
    .matchAll(/#(\d{3,4})/g)].map((m) => m[1]!))
  const path = activeTextOf(sectionIn(current, '## 5. 다음 critical path', '\n## '))
  const revived = path.split('\n').filter((l) => [...l.matchAll(/#(\d{3,4})/g)].some((m) => done.has(m[1]!)))
  check('현재 실행이 완료된 PR 목록을 역사 표시로 적는다', done.size > 0)
  check('🔴 완료된 PR 이 다음 critical path 에 활성 작업으로 다시 나오지 않는다', revived.length === 0)
  for (const l of revived.slice(0, 2)) console.log(`     🔴 ${l.trim().slice(0, 120)}`)
  const rows = [...path.matchAll(/^\| ([^|]+?) \|/gm)].map((m) => m[1]!.trim()).filter((c) => c !== '순서' && !/^-+$/.test(c))
  const firstFix = /^(D\d+)-FIX$/.exec(rows[0] ?? '')
  check('현재 실행의 다음 critical path 첫 두 항목이 같은 단계 병목 보정 → 자연 증명이다',
    firstFix !== null && rows[1] === firstFix[1])
  check('현재 실행이 D20 이후 단계의 직전 operating PASS를 선행조건으로 적는다',
    /^\| D20 \|[^\n]*D10 operating PASS/m.test(path)
    && /^\| D30 \|[^\n]*D20 operating PASS/m.test(path)
    && /^\| D50 \|[^\n]*D30 operating PASS/m.test(path))
}
check('현재 실행이 원격 main과 runtime을 분 단위 관측값으로 분리하고 D100 차이를 판정한다',
  /^\| 원격 main \(20\d\d-\d\d-\d\d \d\d:\d\d 관측\) \| `[0-9a-f]{40}` \|/m.test(currentLive)
  && /^\| 보조 Mac D100 runtime HEAD = pin = manifest \| `[0-9a-f]{40}`[^\n]*(?:main과 동일 SHA|main 차이를 별도 판정)/m.test(currentLive))
check('현재 실행이 추가 댓글의 운영 공통 profile 배포와 자연 followup 증거를 함께 적는다',
  currentLive.includes('switch ON · 운영 공통 profile · E6 consumer plist')
  && currentLive.includes('자연 followup 3건 확인'))
check('현재 실행이 공격적 목표일을 PASS 약속과 구분하고 D30을 생략하지 않는다',
  currentLive.includes('공격적 목표일은 PASS 약속이 아니다')
  && currentLive.includes('D30은 생략하지 않음'))
check('canon 이 routine 기계 초안 사람 검토를 자동 READY·품질 격리로 대체한다',
  d100Goal.includes('autoReadyPending')
  && d100Goal.includes('qualityQuarantine')
  && d100Goal.includes('기계 초안마다 `ready/edit/reject`를 결정하지 않는다')
  && d100Goal.includes('발행 후 20% 표본 감사'))
check('현재 실행이 조회수·공감 초기 보정을 구현됨(2026-12-03)으로 두고 실시간 표시·순위 혼입을 금지한다',
  /^\| VIEWS \| 조회수·공감 초기 보정\(2026-11-18 창업자 결정 · 구현됨 2026-12-03/m.test(currentLive)
  && currentLive.includes('접속자 수·실시간 표시')
  && currentLive.includes('더한 값을 글 순위·North Star 에 넣기'))
check('🔴 canon 이 Persona 300+ 를 주간 게시 편수 산식으로 정당화하지 않는다',
  !/주\s*\d+\s*(건|편)씩 맡으면/.test(d100Goal)
  && d100Goal.includes('주간 게시 상한은 집중을 막는 안전 상한이지 고정 생산 목표가 아니다'))
check('현재 실행이 단계 PASS와 제품 건강을 분리한다',
  /단계 PASS는 무인 운영 계약의\s+증거이지 제품 건강 전체의 PASS가 아니다/.test(current)
  && /같은 KST 운영일\s+공개/.test(current))
check('Master의 수동 d3 절차가 실행 금지 역사로 축약됐다',
  master.includes('#### d3 로 올리는 절차 — 📜 폐기된 수동 절차, 실행 금지')
  && master.includes('당시의 상세 명령과')
  && master.includes('화면 순서는 오작동을 유도하므로 삭제했다'))
check('North Star가 재방문+글/댓글+고유 실사용자를 모두 요구한다',
  /최근 7일 안에 재방문했고 글 또는 댓글을 한 번 이상 남긴 고유 실사용자 수/.test(master))
check('Persona를 North Star에서 제외한다', master.includes('Persona, 봇, 운영 계정은 제외한다'))
check('설계/main/설정/가동/관찰을 분리한다',
  ['설계', 'main 구현', '설정', '가동', '관찰'].every((term) => master.includes(term)))
/**
 * 🔴 **Persona-first 가 "가동 중" 으로 읽히지 않게 한다.**
 *
 *    옛 판은 그 행에 `미구현` 이라는 글자가 있는지만 봤다. 그런데 2026-09-09 에
 *    입력 계약·분산 planner·속도 제어가 실제로 구현됐고, 그 행은 더 이상 "미구현" 이 아니다.
 *    글자 하나를 지키면 문서가 사실과 어긋나고, 사실을 적으면 가드가 깨진다 —
 *    그때 가드를 지우는 것이 아니라 **무엇을 지키려 했는지**로 다시 쓴다.
 *
 *    지켜야 하는 것은 "구현했다" 가 아니라 **공개 발행이 아직 꺼져 있다** 는 사실이다.
 */
check('Persona-first 레인이 공개 가동 중으로 읽히지 않는다',
  /Persona-first Generation[^\n]*\|[^\n]*(미구현|공개 미활성)/.test(master))
check('Persona 댓글 public 설정이 없음을 명시한다',
  /public 설정 \| 🔴 \*\*없음\*\*/.test(master))
/**
 * 🔴 **"코드가 됐다" 와 "공개가 돈다" 를 섞지 않게 한다.**
 *    상한이 0을 넘는 조건(실사용자 댓글·env)만 적어 두면, 그것만 채우면 자동 댓글이
 *    시작된다고 읽힌다. 실제로는 승인 Queue·transaction 재검사·runner 가 더 필요하다.
 */
check('자동 공개 runner·schedule 이 없음을 명시한다',
  /자동 공개 runner\/schedule \| 🔴 \*\*없음\*\*/.test(master))
check('실제 공개 가동이 0/day 임을 명시한다',
  /실제 공개 가동 \| 🔴 \*\*0\/day\*\*/.test(master))
check('env 와 댓글 3건만으로 시작되지 않음을 명시한다',
  master.includes('만으로 자동 댓글이 시작되지 않는다'))
check('공개 release 에 남은 항목을 표로 적는다',
  master.includes('공개 release 에 남은 것')
  && ['승인 Queue', 'transaction', 'runner'].every((t) => master.includes(t)))
/**
 * 🔴 **문자열이 있는가가 아니라 상태가 어긋나는가를 본다** (2026-09-10 정정).
 *
 *    옛 판은 `"provisional · winner 없음" 이라고 적혀 있는가` 를 통과 조건으로 삼았다.
 *    그런데 창업자가 모델을 확정한 날, 문서를 사실대로 고치면 검사가 깨지고
 *    검사를 지키면 문서가 거짓이 된다 — **검사가 거짓을 지키는 쪽**이 된다.
 *    실제로 그렇게 됐다: canon 은 confirmed 인데 문서는 provisional 이었고
 *    두 검사가 그 상태를 붙잡고 있었다.
 *
 *    그래서 기준을 **repo 안의 승인 결정**(`APPROVED_DECISION`) 으로 옮긴다.
 *    canon 정본 파일은 worktree 밖이라 CI 에서 읽히지 않는다 — 읽히지 않는 것을
 *    기준으로 삼으면 CI 에서는 아무것도 검사하지 못한다.
 */
check('문서가 승인된 winner 와 같은 모델을 적는다',
  master.includes(APPROVED_DECISION.winner))
check('문서가 승인된 확정 회차를 적는다',
  master.includes(APPROVED_DECISION.runId))
check('🔴 확정과 미확정을 동시에 주장하지 않는다',
  !master.includes('provisional · winner 없음')
  && !master.includes('모델 미확정으로 fail-closed')
  && !/모델 확정 경로[^\n]*아직 실행하지 않았다/.test(master))
/** 🔴 호출 수와 비용은 **실측**으로 적는다. 추정과 섞으면 "얼마 안 든다" 가 근거 없이 돈다 */
check('실제 API 호출 수와 실제 비용을 함께 적는다',
  /\*\*\d+회 · \$0\.\d+\*\*/.test(master))
/**
 * 🔴 **`statusPass` 를 "9관문 통과" 로 읽지 못하게 한다.**
 *    옛 집계가 `status === 'pass'` 만 보고 ⑧ 이 notRun 인 20건을 전부 통과로 셌다.
 */
check('모델 비교 표가 statusPass 와 fullGatePass 를 나눠 적는다',
  master.includes('| parse | statusPass | 🔴 fullGatePass | missingRequired | bootstrap review |'))
check('지금 표본의 fullGatePass 가 0 임을 정직하게 적는다',
  master.includes('fullGatePass 는 0/20'))
check('사람 채점 미완료와 winner null 을 적는다',
  master.includes('사람 채점 미완료 · winner null'))
/** 🔴 유료 결과가 dry-run 에 지워진 사고를 남겨 둔다 — 잊으면 같은 구조를 다시 만든다 */
check('평가 artifact 불변성 계약을 적는다',
  master.includes('유료 실행 결과를 dry-run 이 덮어썼다')
  && master.includes('덮어쓰지 않는다')
  && master.includes('성공한 유료 실행 뒤에만'))
check('Gate ⑧ cold-start 계약을 적는다',
  master.includes('첫 댓글을 영원히 시작할 수 없는 자리가 있었다')
  && master.includes('bootstrapReviewEligible')
  && master.includes('자동 공개 발행 **불가**')
  && master.includes('사람 승인 Queue 로만 이동'))
check('이번 PR 에 Queue write 경로가 없음을 명시한다',
  master.includes('공개 Queue write 경로가 없다'))
/**
 * 🔴 **없는 경로를 있다고 쓰지 않게 한다.**
 *    실제 DB 글로는 provider 를 부르지 않는데 "end-to-end 완료" 라고 적혀 있었다.
 */
check('실제 DB shadow 와 합성 eval 경로를 나눠 적는다',
  master.includes('경로는 **둘**이고 하나로 이어져 있지 않다')
  && master.includes('Gate 입력 사전검사')
  && master.includes('합성 input → buildPrompt → provider → 실제 Gate'))
check('단일 end-to-end 경로가 의도적으로 없다고 적는다',
  master.includes('의도적으로 막혀 있다')
  && master.includes('"end-to-end 완료" 라고 쓰지 않는다'))

/**
 * 🔴 **존재 여부 검사로는 모순을 못 잡는다.**
 *
 *    §9.3 이 "실제 DB 글은 provider 로 가지 않는다" 를 정확히 적어 두었는데도
 *    §9.4 상태표는 `end-to-end shadow 검증 | 완료 — … callProvider → 9관문 Gate` 였고,
 *    M10 은 `end-to-end shadow 파이프라인` 이었다. 두 문장이 문서 안에 함께 있었고
 *    검사가 **각각의 존재만** 봐서 102 pass 로 지나갔다(2026-09-09 Codex 지적).
 *
 *    그래서 여기서는 "옳은 문장이 있는가" 가 아니라
 *    **"현재 상태 표가 틀린 주장을 하고 있지 않은가"** 를 본다.
 *
 * 🔴 과거를 설명하는 역사 문장은 허용한다 — 사고를 지우면 같은 구조를 다시 만든다.
 *    그래서 §9.3 의 정정 문단(`앞선 판이 …`, `… 라고 쓰지 않는다`)은 대상에서 뺀다.
 */
{
  /** 상태를 주장하는 줄만 고른다 — 표의 행과 상태 표기 */
  const lines = master.split('\n')
  const HISTORY = [
    '앞선 판이', '사실이 아니다', '라고 쓰지 않는다', '의도적으로 막혀 있다',
    '옛 판', '한 줄로 합쳐 적으면',
  ]
  const isHistory = (l: string): boolean => HISTORY.some((h) => l.includes(h))

  /** 🔴 실제 DB 경로를 말하면서 provider 호출·9관문 완료를 주장하는 줄 */
  const badCurrent = lines.filter((l) => {
    if (isHistory(l)) return false
    // 표 행 또는 상태 문장만 본다
    const claimsDone = /완료|가동|파이프라인/.test(l)
    if (!claimsDone) return false
    const mentionsProvider = /callProvider|provider 호출|9관문 Gate/.test(l)
    const mentionsSynthetic = /합성/.test(l)
    // 🔴 합성이라고 밝힌 줄은 provider·Gate 완료를 말해도 된다
    return mentionsProvider && !mentionsSynthetic
  })
  check('🔴 현재 상태 표가 실제 DB 경로의 provider 호출·9관문 완료를 주장하지 않는다',
    badCurrent.length === 0)
  for (const l of badCurrent) console.log(`     🔴 모순: ${l.trim().slice(0, 110)}`)

  /** 🔴 `end-to-end shadow` 를 현재 상태로 쓰지 않는다 — 역사 문장만 허용 */
  const badE2E = lines.filter((l) => /end-to-end shadow/.test(l) && !isHistory(l))
  check('🔴 `end-to-end shadow` 를 현재 상태 표기로 쓰지 않는다', badE2E.length === 0)
  for (const l of badE2E) console.log(`     🔴 모순: ${l.trim().slice(0, 110)}`)

  // 🟢 반대로, 나눠 적은 두 행은 실제로 있어야 한다
  check('§9.4 가 실제 DB shadow 의 종점을 Gate 입력 사전검사로 적는다',
    /\| \*\*실제 DB shadow\*\* \|[^\n]*Gate 입력 사전검사[^\n]*외부 호출 0[^\n]*후보 Gate 실행 0/.test(master))
  check('§9.4 가 합성 eval 만 provider·9관문까지 갔다고 적는다',
    /\| \*\*합성 eval\*\* \|[^\n]*provider[^\n]*9관문 Gate[^\n]*실행 완료/.test(master))
  /** 옛 M10은 역사로 보존하되 현재 실행 계약으로 읽히지 않아야 한다. */
  const m10 = lines.find((l) => /^\| M10 \|/.test(l)) ?? ''
  check('M10 행이 존재한다', m10 !== '')
  check('🔴 옛 M10 상태가 날짜 붙은 역사 스냅샷으로 격리됐다',
    m10.includes('2026-09-10 당시')
    && master.includes('현재 자동 운영\n> M0~M12의 완료 판정은'))
  check('🔴 M10 이 운영을 "완료" 로 적지 않는다', !/\| 완료 \|\s*$/.test(m10))
  check('Lane 표의 Persona-first Generation 이 Comment 경로임을 밝힌다',
    master.includes('Persona-first Generation (Comment 경로)'))
  check('그 행이 provider 호출은 합성 eval 만이라고 적는다',
    /Persona-first Generation \(Comment 경로\)[^\n]*provider 호출은 합성 eval 만/.test(master))
  check('shadow 검증 완료를 한 줄로 적지 않는다고 못박는다',
    master.includes('"shadow 검증 완료" 를 한 줄로 적지 않는다'))
}

/**
 * 🔴 **Wave 단계와 수집 능력은 구조로 검사한다** (2026-09-10).
 *
 *    숫자를 하드코딩하면 값이 바뀔 때마다 검사가 깨지고, 사람은 검사를 고친다.
 *    지켜야 하는 것은 값이 아니라 **구분**이다 —
 *    끝난 Wave 를 "다음 단계" 로 적지 않는 것, 등록을 능력으로 적지 않는 것.
 */
{
  console.log('\n── Wave 단계 · 수집 능력 구분')
  const lines = master.split('\n')
  /** 🔴 이미 끝난 Wave 를 "다음 단계" 로 가리키지 않는다 */
  const nextStepLines = lines.filter((l) => /\*\*다음 단계\*\*/.test(l))
  check('🔴 끝난 Wave 를 "다음 단계" 로 적지 않는다',
    !nextStepLines.some((l) => /Wave B/.test(l)))
  check('🔴 현재 단계를 명시한다', /\*\*현재 단계\*\*/.test(master))

  /** 🔴 Wave B 는 구현·설정과 운영 성공을 갈라 적는다 */
  check('🔴 Wave B 의 구현·설정과 운영 성공을 갈라 적는다',
    /Wave B 는 구현·설정은 끝났고 운영 성공은/.test(master))

  /** 🔴 수집 능력은 configured 와 observed 를 따로 적는다 */
  // 🔴 행 이름이 `설정된 상세 상한 (configured ceiling)` 으로 바뀌었다 (2026-09-14) —
  //    보는 것은 "설정값 행이 따로 있는가" 이지 특정 문구가 아니다
  check('🔴 수집 능력에 configured 행이 있다', /\(configured[^)]*\)/.test(master))
  check('🔴 수집 능력에 observed 행이 있다', /수집 능력 \(observed\)/.test(master))
  check('🔴 둘을 한 행으로 합치지 않는다',
    !lines.some((l) => /^\| 수집 능력 \(현재\) \|/.test(l)))

  /** 🔴 등록을 능력으로 읽지 말라고 못박는다 */
  check('🔴 "등록 ≠ 능력" 을 문서가 말한다', /등록은 능력이 아니다|등록 ≠ 능력/.test(master))
  check('🔴 슬롯 건강도 다섯 갈래를 적는다',
    ['OBSERVATION_PENDING', 'ACCUMULATING', 'DEGRADED', 'BROKEN', 'OK']
      .every((k) => master.includes(k)))
  check('🔴 guard closed + 요청 0 을 건강으로 읽지 말라고 적는다',
    /요청이 0회면 건강의 증거가 아니다/.test(master))

  /** 🔴 세션 정본이 절대 경로이고 worktree 밖이다 */
  check('🔴 세션 정본 절을 둔다', /### 8\.0-a 세션 정본/.test(master))
  check('🔴 세션 정본이 Application Support 아래다',
    /Application Support\/soransoran\/naver-session/.test(master))
  check('🔴 문서가 상대 경로를 정본으로 적지 않는다',
    !/SORAN_NAVERCAFE_SESSION_PATH\s*=\s*\.naver-session/.test(master))
  check('🔴 권한 700·600 을 적는다', /700/.test(master) && /600/.test(master))

  /** 🔴 세 값을 갈라 적는다 — 합치면 등록이 능력이 된다 */
  check('🔴 configured / scheduled liveness / observed 를 나눠 적는다',
    /`configured`/.test(master) && /`scheduled liveness`/.test(master) && /`observed`/.test(master))
  check('🔴 observed 를 설정값의 그림자로 만들지 말라고 적는다',
    /설정값의 그림자/.test(master))
  check('🔴 scout 가 예약 성공 증거가 아니라고 적는다',
    /--scout` 는 예약 경로의 성공 증거가 아니다|scout` 는 예약/.test(master))
  check('🔴 수동 회차가 예약 슬롯을 채우지 못한다고 적는다',
    /수동 preflight 가 성공해도/.test(master))
  check('🔴 경로 없음과 인증 만료를 다른 조치로 적는다',
    /RUN_SESSION_FILE_MISSING/.test(master) && /RUN_AUTH_EXPIRED/.test(master)
    && /env 를 고친다/.test(master))
  check('🔴 로그를 지워 통과시키지 않는다고 못박는다',
    /로그를 지우거나 잘라서 통과시키지 않는다/.test(master))
  check('🔴 기술적 성공과 공급 산출을 나눈다고 적는다',
    /기술적 성공과 공급 산출 성공을 나눈다/.test(master))
  check('🔴 setup 이 정본에 직접 쓰지 않는다고 적는다',
    /정본 자리에 직접 쓰지 않는다/.test(master))

  /**
   * 🔴 **옛 문구가 되돌아오면 잡는다** (2026-09-10).
   *    plist 템플릿과 README 가 "하루 2회 · 09:20/13:20 · 1회판 · 미등록" 으로
   *    되돌아가면 사람이 그것을 계약으로 읽는다.
   */
  const launchdDir = 'docs/operations/launchd'
  const launchdFiles = readdirSync(launchdDir)
    .filter((n) => n.endsWith('.template') || n === 'README.md')
  for (const n of launchdFiles) {
    const body = readFileSync(join(launchdDir, n), 'utf-8')
    /**
     * 🔴 **역사라고 표시한 줄은 현재 주장이 아니다.**
     *    정정문("더는 사실이 아니다")과 📜 로 시작하는 역사 블록을 빼고 본다 —
     *    그 표시가 없는 줄만 "지금 이렇다" 는 주장으로 읽힌다.
     */
    const claim = body.split('\n')
      .filter((l) => !l.includes('더는 사실이 아니다') && !l.includes('옛 문구')
        && !l.includes('📜') && !l.includes('그때의 기록'))
      .join('\n')
    check(`🔴 ${n} 에 옛 슬롯 문구가 없다`,
      !/카페는 하루 2회/.test(claim)
      && !/`09:20 remonterrace`/.test(claim))
  }

  /** 🔴 configured 를 current 로 부르지 않는다 */
  check('🔴 configured 를 current 라고 부르지 않는다',
    /`current` 라고 부르지 않는다|current 가 아니다/.test(master))
  check('🔴 observed 가 신규 고유 행이라고 적는다',
    /신규 고유 산출 행 수|신규 고유 행이다/.test(master))
  check('🔴 body-read 를 따로 적는다', /`body-read`/.test(master))
  check('🔴 NO_NEW 와 BODY_EMPTY 를 나눠 적는다',
    /NO_NEW/.test(master) && /BODY_EMPTY/.test(master))
  check('🔴 기록이 검사보다 먼저라고 적는다', /어떤 검사보다 먼저 연다/.test(master))

  /**
   * 🔴 **배포되지 않은 코드로 4/4 를 약속하지 않는다.**
   *    지금 runtime 은 이 PR 이전 SHA 다 — 다음 슬롯은 새 기록을 만들지 못한다.
   */
  /**
   * 🔴 **configured 를 current 라고 부르지 않는다** (2026-09-10 P1).
   *    §8.0 표가 `current` 라는 이름으로 등록 기반 값을 적고 있었다 —
   *    그 이름은 "지금 실제로 나오는 양" 으로 읽힌다.
   */
  check('🔴 §8.0 표가 configured 로 이름을 바꿨다',
    /~~current~~ → \*\*configured\*\*/.test(master))
  check('🔴 등록을 능력으로 읽지 말라고 그 자리에 적는다',
    /이 행을 `current` 라고 부르지 않는다/.test(master))
  check('🔴 화면 문구도 "설정" 이다', (() => {
    const inv = readFileSync('src/lib/collect-inventory.ts', 'utf-8')
    return /return `설정 \$\{Math\.round\(cur\.effectivePerDay\)\}건\/day/.test(inv)
      && !/return `현재 \$\{Math\.round/.test(inv)
  })())

  check('🔴 지금 배포된 것이 이 코드가 아니라고 밝힌다',
    /지금 배포된 것은 이 코드가 아니다/.test(master))
  check('🔴 "다음 슬롯부터 4\/4" 라고 쓰지 않는다',
    /다음 슬롯부터 4\/4 가 시작된다" 고 쓰지 않는다/.test(master)
    && !/^[^🔴\n]*다음 슬롯부터 4\/4 가 시작된다\s*$/m.test(master))
  check('🔴 4/4 는 배포 이후 슬롯부터라고 적는다',
    /merge 후 runtime 배포 시각 이후 슬롯부터/.test(master))
}
/** 🔴 bootstrap 숫자를 문서에 다시 적으면 코드와 어긋난다 */
check('bootstrap 기준을 Gate ⑧ 정본에서 파생한다고 적는다',
  master.includes('DEFAULT_FINGERPRINT_THRESHOLDS.minSamples')
  && master.includes('필요한 이전 발화는 `minSamples - 1` 건'))
check('옛 사각지대를 기록으로 남긴다',
  master.includes('bootstrap 도 막히고 ⑧ 도 돌지 않는 사각지대'))
check('필드 전달과 실제 실행 가능을 나눠 적는다',
  master.includes('**필드 전달**과 **실제 실행 가능**을 나눠 돌려준다'))
/**
 * 🔴 **공개를 켜는 조건이 문서에서 빠지지 않게 한다.**
 *    조건이 흩어지면 하나가 빠진 채로 켜지고, 빠진 것이 무엇인지 나중에 알게 된다.
 */
check('공개 release 조건을 표로 적는다',
  master.includes('### 9.5-d 공개 release 계약')
  && ['모델 확정', '사람이 승인한 Queue', 'bootstrap', '트랜잭션 재검사', 'runner/schedule 등록']
    .every((t) => master.includes(t)))
check('하나라도 빠지면 0 이라고 못박는다',
  master.includes('하나라도 빠지면 0 이다'))
check('역사 release 절이 당시 runner 미등록을 기록한다',
  master.includes('plist 를 쓰지도 load 하지도 않았다')
  && master.includes('### 9.5-g 초기 부트스트랩 — 역사 댓글 계약'))
/**
 * 🔴 Queue 가 막힌 **이유**는 바뀌었다 — 모델은 확정됐고, 지금 막는 것은
 *    shadow 미완료·허용량 0·runner 미등록이다. 막혀 있다는 사실만 지킨다.
 */
check('Queue 적재가 여전히 fail-closed 임을 적는다',
  /Queue 적재 실행 \|[^\n]*🔴 \*\*[^\n]*fail-closed\*\*/.test(master)
  && /Queue 적재 실행 \|[^\n]*DB write 0/.test(master))
/**
 * 🔴 **"구현됨" 을 "실가동" 으로 읽지 못하게 한다.**
 *    앞선 판은 계약을 만들고도 어느 것도 write 경로에 닿지 않았다.
 */
check('구현됨·연결됨·실가동을 나눠 적는다',
  master.includes('구현됨 / 연결됨 / 실가동을 나눈다')
  && /\| 축 \| 구현됨 \| 연결됨 \| 실가동 \|/.test(master))
check('runner schedule 이 미등록임을 그 표에도 적는다',
  /schedule 등록 \| ✅ 템플릿 \| 🔴 \*\*미등록\*\*/.test(master))
check('글로벌 상한을 Serializable 로 막는다고 적는다',
  master.includes('Serializable') && master.includes('재시도하지 않는다'))
check('bootstrap 자동 발행이 bootstrap-auto 단계로만 열린다고 적는다',
  master.includes('requireAdmin()') && master.includes('dead-end')
  && master.includes('**`bootstrap-auto` 단계 하나**에만 열린다'))
/** 🔴 production 에 적용하지 않은 것을 blocker 로 남긴다 */
check('provenance 전용 컬럼이 blocker 임을 적는다',
  master.includes('임의로 적용하지 않았다') && master.includes('창업자 승인이 필요한 blocker'))
check('--apply 가 계약을 이기지 못한다고 적는다',
  master.includes('플래그가 계약을 이기지 못하게 한다'))
check('실회원 글은 답하려고 읽을 뿐(고치지 · 보관하지 않음)이라고 release 절에도 적는다',
  master.includes('실회원이 쓴 글에는 답하려고 읽을 뿐이다')
  && master.includes('`slice` 를 요약이나 익명화라고 부르지 않는다'))
check('댓글 회차를 글 발행량과 묶지 않는다고 적는다',
  master.includes('글 발행량(d1~d10)과 묶지 않는다'))
/**
 * 🔴 **"결과가 다 왔다" 를 "관문 통과" 로 읽지 못하게 한다.**
 *    입력을 빠뜨리면 notRun 인 채로 줄 수만 채워진다 — 첫 shadow 판이 그랬다.
 */
check('관문의 결과 존재와 실제 실행을 나눠 적는다',
  master.includes('"결과가 다 왔다" 와 "실제 실행" 을 나눈다')
  && ['결과 존재', '실제 실행', 'notRun', '필수 미실행'].every((t) => master.includes(t)))
check('notRun 을 pass 로 세지 않는다고 명시한다',
  master.includes('`notRun` 을 `pass` 로 세지 않는다'))
/** 🔴 자른 원문을 "요약" 이라 부르지 않게 한다 */
check('실제 회원 글의 외부 전송 금지를 명시한다',
  master.includes('요약이 아니라 원문 앞부분')
  && master.includes('PII 제거'))
check('옛 1회판 job 처리 상태를 적는다',
  master.includes('옛 1회판 수집 job') && master.includes('재부팅 재등록 차단'))
/** 🔴 앞선 판의 오진이 되살아나지 않게 한다 */
check('옛 생성기 오진을 정정한 채로 둔다',
  master.includes('그것은 사실이 아니다')
  && !master.includes('옛 생성기는 근거를 그 Persona 가 과거에 쓴'))
check('모델 비교가 합성 입력이었음을 명시한다',
  master.includes('합성 fixture') && master.includes('원문·닉네임·개인정보는 나가지 않았다'))
/**
 * 🔴 2026-09-30: "대댓글은 이번 범위 아님" 은 **2026-09-10 당시 PR 범위**였다.
 *    지금 대댓글은 canon §5 의 다음 제품 층이다. 그 줄은 역사 절(§9.4 📜) 안에만 남는다.
 */
check('Memory·대댓글 범위 제외는 역사 절 안에만 남는다',
  /Memory · 대댓글 \| 🔴 이번 범위 \*\*아님\*\*/.test(master)
  && !/Memory · 대댓글 \| 🔴 이번 범위/.test(activeTextOf(master)))
/** 🔴 옛 수치가 "현재값" 으로 되살아나지 않게 한다 */
for (const stale of ['댓글 0개 25/30', '댓글 15건, 고유 기여자']) {
  check(`옛 댓글 수치가 상단에 남아 있지 않다 — ${stale}`, !master.includes(stale))
}
check('살아 있는 댓글 기준 실측을 §6.3 에 둔다',
  master.includes('최근 7일 살아 있는 실사용자 댓글'))
/**
 * 🔴 ratio 계약이 **문서에만** 남지 않게 한다.
 *    숫자를 문서에 적어 두고 코드가 그것을 모르면, 그 숫자는 지켜지지 않는다.
 */
check('ratio 계약의 정본이 코드임을 가리킨다',
  master.includes('src/lib/persona-comment-governor.ts'))
check('ratio 를 내림한다고 명시한다 (반올림하면 사람 1명에 봇 1개가 붙는다)',
  master.includes('내림한다') && master.includes('0.43건은 0건'))
check('집계 실패 시 상한 0 임을 명시한다',
  /집계에 실패하거나 값이 손상되면 상한은 0이다/.test(master))
check('글 발행량과 댓글 상한을 묶지 않는다고 명시한다',
  master.includes('글 발행량(d1/d3/d5/d10)과 댓글 상한을 묶지 않는다'))
check('RawContent 혼재 상태를 명시한다', master.includes('생성 후보 envelope도 이 테이블에 저장한다') || master.includes('생성·큐레이션 후보를 Queue에 연결하기 위한 envelope'))
check('82cook 10슬롯을 현재 READY로 표시하지 않는다', master.includes('82cook 10슬롯 활성화 보류'))
check('100/day와 공개 Persona 레인을 분리한다', master.includes('100/day는 Shadow 또는 별도 SEO Lane이며 Persona 공개 100/day가 아님'))

const judgeCode = readFileSync('scripts/micro-seed-auto-judge.mts', 'utf8')
const draftCode = readFileSync('scripts/micro-seed-auto-draft.mts', 'utf8')
const voiceContract = readFileSync('scripts/lib/voice-m3-contract.mts', 'utf8')

const judgeModel = judgeCode.match(/JUDGE_MODEL[^=]*=\s*'([^']+)'/)?.[1]
const draftModel = draftCode.match(/DRAFT_MODEL[^=]*=\s*'([^']+)'/)?.[1]
const analysisModel = voiceContract.match(/M3_ANALYSIS_MODEL\s*=\s*'([^']+)'/)?.[1]

check('judge 기본 모델을 코드에서 읽을 수 있다', typeof judgeModel === 'string')
check('draft 기본 모델을 코드에서 읽을 수 있다', typeof draftModel === 'string')
check('Voice 분석 모델을 코드에서 읽을 수 있다', typeof analysisModel === 'string')
check('Master의 Haiku 역할이 현재 코드와 일치한다',
  judgeModel === 'claude-haiku-4.5' && draftModel === judgeModel && analysisModel === judgeModel &&
  master.includes('`claude-haiku-4.5` | Voice M3 분석, 자동 judge, 자동 draft/review'))
check('분석 모델과 생성 모델 결정을 구분한다', master.includes('분석 모델 선정은 `생성 모델` 선정을 의미하지 않는다'))

const workflow = readFileSync('.github/workflows/auto-publish.yml', 'utf8')
/**
 * 🔴 **문서와 코드가 갈라지지 않는가** — 모순만 잡는다 (2026-09-12).
 *
 *    옛 판은 `master.includes('1슬롯/day, --limit=1')` 로 **고장난 상태를 고정**하고 있었다.
 *    워크플로우가 네 단계 슬롯을 예약하게 바뀌어도 문서가 "1슬롯/day" 라고 말하면
 *    이 검사는 초록이었다. 검사가 낡은 사실의 편에 서 있었던 것이다.
 *
 *    🔴 문자열 개수를 늘려 부풀리지 않는다. **사실이 갈라지는 다섯 지점**만 본다.
 */
/**
 * 🔴 (2026-09-30 · 단일 실행 authority) 예약 발행의 정본은 launchd 러너다 — GitHub 워크플로는 dry-run 만 한다.
 *    회차당 1건 계약은 러너 템플릿의 인자(`PUBLISH_RUNNER_ARGS`)에서 읽는다.
 */
check('현재 scheduled publish는 회차당 1건이다(launchd 러너 인자)',
  PUBLISH_RUNNER_ARGS.includes('--apply') && PUBLISH_RUNNER_ARGS.includes('--limit=1')
  && !workflow.split('\n').filter((l) => !l.trim().startsWith('#')).some((l) => l.includes('--apply')))
check('🔴 workflow 상단이 "매일 한 번" 이라고 주장하지 않는다', !workflow.includes('매일 한 번'))
check('🔴 Master 현재 상태에 workflow 1슬롯/day 가 남아 있지 않다', !master.includes('1슬롯/day'))
check('🔴 Master 현재 병목에 workflow 1/10 슬롯이 남아 있지 않다', (() => {
  // 취소선(~~…~~)으로 해소를 적은 줄은 역사 기록이다 — 현재 주장만 본다
  const live = master.split('\n').filter((l) => !l.includes('~~'))
  return !live.some((l) => l.includes('1/10 슬롯'))
})())
check('🔴 현재 설정을 "저장된 d1" 이라고 오기하지 않는다',
  /`SORAN_CAPACITY_STAGE`\s*\|\s*🔴 \*\*Variable 없음\*\*/.test(master)
  && /`SORAN_RELEASE_STAGE`\s*\|\s*🔴 \*\*Variable 없음\*\*/.test(master))
/**
 * 🔴 2026-09-30: 사람이 env 를 올리는 d3 절차는 **역사**다(canon §6 자동 사다리).
 *    기록은 남기되(당시 사고의 증거) 역사 절 밖에서 다시 절차로 읽히면 실패다.
 */
check('🔴 d3 수동 전환 절차는 역사 절 안에만 남는다', (() => {
  const m = /#### d3 로 올리는 절차[\s\S]*?(?=\n#{1,4} |$)/.exec(master)?.[0] ?? ''
  return m.includes('SORAN_CAPACITY_STAGE=d3') && m.includes('SORAN_RELEASE_STAGE=d3')
    && !activeTextOf(master).includes('로 올리는 절차')
})())

const historicalDocs = [
  'docs/operations/2026-08-26-soransoran-milestones.md',
  'docs/operations/2026-08-29-persona-network-strategy.md',
  'docs/operations/2026-08-30-persona-architecture-design.md',
  'docs/operations/2026-08-30-persona-safety-originality-gate-design.md',
  'docs/operations/2026-08-30-persona-mvp-activation-design.md',
  'docs/operations/2026-08-31-persona-db-model-design.md',
  'docs/operations/2026-08-31-persona-gate6-nickname-collision-design.md',
  'docs/operations/2026-09-03-raw-supply-chain-design.md',
  'docs/operations/2026-09-02-original-post-lane-strategy.md',
  'docs/operations/2026-09-03-controlled-activity-automation-strategy.md',
]

for (const file of historicalDocs) {
  const body = readFileSync(file, 'utf8').slice(0, 1_200)
  check(`${file}가 현재 권위 인덱스를 안내한다`, body.includes('(./README.md)'))
}

/**
 * 🔴 **문서 내부 정합성 — 변동 숫자를 두 곳에 적지 않는다** (2026-09-09 실제 사고).
 *
 *    Wave A 로 Persona 가 8 → 24 명이 됐는데 §4 Lane 표에는 `재고 14/14` · `8명 대상 가동` 이,
 *    §6.3 에는 `User / Account 12 / 3` · `Persona 8, 모두 active` 가 그대로 남아 있었다.
 *    같은 값을 여러 절에 복제해 둔 것이 원인이다 — 한 곳을 고치면 다른 곳이 낡는다.
 *
 * 🔴 **그래서 "지금 값이 얼마인가" 를 검사하지 않는다.**
 *    검사기에 24·101·13/14 를 박아 두면 그 검사기 자체가 또 하나의 복제본이 되고,
 *    내일 사람이 한 명 늘면 **문서가 옳은데 검사기가 FAIL** 한다. 그건 같은 실수의 반복이다.
 *
 *    검사하는 것은 **구조**다.
 *      ① 현재 상태 절(§4 Lane 표 · §6.1)이 변동 숫자를 복제하지 않고 §6.3 을 가리키는가
 *      ② §6.3 에 필요한 행이 있고 **숫자로 파싱되는가**
 *      ③ §6.3 이 스스로 모순되지 않는가 ("모두 active" 면 총계 == active 수)
 *      ④ Wave A 의 24·101 은 **역사 기록**으로만 존재하는가 (현재값으로 읽히지 않는가)
 */
const sectionOf = (from: string, to: string): string => {
  const a = master.indexOf(from)
  const b = master.indexOf(to, a + 1)
  if (a < 0) return ''
  return master.slice(a, b < 0 ? master.length : b)
}
/** §4 Lane 표 — 표 헤더부터 §4.0 앞까지 */
const laneTable = sectionOf('| Lane | 입력 | 저장/출력 | AI |', '### 4.0')
/** §6.1 main 반영분 표 */
const mainTable = sectionOf('### 6.1 main 반영분', '### 6.2')
/** §6.3 — 현재 운영 숫자의 유일한 정본 */
const snapshot = sectionOf('### 6.3 DB 스냅샷', '## 7.')
/** §7.x Wave A — 역사적 실행 기록 */
const waveA = sectionOf('### 7.x Scale Activation Wave A', '### 8.0')
/** 현재 d10 병목 목록 */
const bottleneck = sectionOf('현재 d10 병목은 다음 네 가지다.', '### 7.x')

/** 🔴 표 행에서 값을 실제로 읽는다 — "그 글자가 있나" 가 아니라 "무슨 값인가" 를 본다 */
const rowValue = (body: string, label: string): string => {
  const m = new RegExp(`\\|\\s*${label}\\s*\\|([^|\\n]*)\\|`).exec(body)
  return m === null ? '' : m[1]!.trim()
}

// ── ① 현재 상태 절은 변동 숫자를 복제하지 않는다 ──
/**
 * 🔴 **현재 상태 절**은 §4 Lane 표 · §6.1 · d10 병목 목록이다.
 *    여기에 `숫자/숫자` 재고나 `active N명` 을 다시 쓰면 §6.3 과 갈라진다.
 */
const currentSections: ReadonlyArray<readonly [string, string]> = [
  ['§4 Lane 표', laneTable],
  ['§6.1 main 반영분', mainTable],
  ['현재 d10 병목', bottleneck],
]
for (const [label, body] of currentSections) {
  check(`${label} 이 비어 있지 않다 (앵커가 살아 있다)`, body !== '')
  check(`${label} 이 재고 숫자를 복제하지 않는다`, body !== '' && !/재고[^|\n]{0,6}\d+\/\d+/.test(body))
  check(`${label} 이 active 인원을 복제하지 않는다`,
    body !== '' && !/active\s*\d+\s*명/.test(body) && !/\d+\s*명\s*(전원|대상)\s*(active|가동)/.test(body))
  check(`${label} 이 §6.3 을 가리킨다`, body !== '' && /§6\.3/.test(body))
}
check('§4 Lane 표에 변동 숫자 금지 규칙이 있다',
  master.includes('이 표에 변동하는 운영 숫자를 적지 않는다'))
check('§6.1 에도 같은 규칙이 있다',
  master.includes('이 표에도 변동하는 운영 숫자를 적지 않는다'))

// ── ② §6.3 에 필요한 행이 있고 숫자로 파싱된다 ──
check('§6.3 이 존재하고 "여기 한 곳에서만 관리한다" 를 밝힌다',
  snapshot !== '' && /변동하는 운영 숫자는 여기 한 곳에서만 관리한다/.test(snapshot))
const userRow = rowValue(snapshot, 'User / Account')
const personaRow = rowValue(snapshot, 'Persona')
const auditRow = rowValue(snapshot, 'PersonaAuditLog')
const stockRow = rowValue(snapshot, '현재 사용 가능 재고')
check('§6.3 User / Account 행이 숫자 두 개로 파싱된다', /^\d+\s*\/\s*\d+/.test(userRow))
check('§6.3 Persona 행이 총계 숫자로 파싱된다', /^\d+\b/.test(personaRow))
check('§6.3 Persona 행이 상태 분포를 적는다', /active/.test(personaRow))
check('§6.3 PersonaAuditLog 행이 숫자다', /^\d+$/.test(auditRow))
check('§6.3 재고 행이 `쓸 수 있는 수/목표` 로 파싱된다', /\d+\s*\/\s*\d+/.test(stockRow))

// ── ③ §6.3 이 스스로 모순되지 않는다 ──
/**
 * 🔴 "모두 active" 라고 적었으면 총계와 active 수가 같아야 한다.
 *    숫자를 박지 않고 **문장과 숫자가 서로 맞는지**만 본다.
 */
check('§6.3 Persona 행이 스스로 모순되지 않는다 ("모두 active" ↔ 총계·분포)', (() => {
  const total = /^(\d+)/.exec(personaRow)
  if (total === null) return false
  const n = Number(total[1])
  if (/모두 active/.test(personaRow)) {
    // draft 를 함께 적었다면 0 이어야 "모두" 가 참이다
    const draft = /draft\s*(\d+)/.exec(personaRow)
    return draft === null || Number(draft[1]) === 0
  }
  // "모두" 가 아니면 분포 합이 총계와 같아야 한다
  const parts = [...personaRow.matchAll(/(?:active|draft|paused|retired)\s*(\d+)/g)].map((m) => Number(m[1]))
  return parts.length > 0 && parts.reduce((a, b) => a + b, 0) === n
})())
check('§6.3 재고가 목표를 넘지 않는다', (() => {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(stockRow)
  return m !== null && Number(m[1]) <= Number(m[2])
})())

// ── ④ Wave A 의 숫자는 **역사 기록**으로만 존재한다 ──
check('Wave A 절이 존재한다', waveA !== '')
check('Wave A 절이 before/after 실행 기록임을 밝힌다',
  /이 회차가 바꾼 것/.test(waveA) && /before/.test(waveA) && /after/.test(waveA))
check('Wave A 절이 지금 값의 정본을 §6.3 으로 넘긴다',
  /지금 값의 정본은 §6\.3 하나뿐이다/.test(waveA))
check('Wave A 의 숫자는 그 절 안에만 있다 — 현재 상태 절로 새지 않았다',
  currentSections.every(([, body]) => !/24 \(active 24/.test(body) && !/AuditLog\s*\|\s*101/.test(body)))

// ── ⑤ 옛 현재값이 남아 있지 않다 ──
for (const stale of [
  '8명 대상 가동',
  '| User / Account | 12 / 3 |',
  '| Persona | 8, 모두 active |',
  '재고 14/14',
  '재고가 14/140이다',
]) {
  check(`옛 현재값이 남아 있지 않다 — ${stale}`, !master.includes(stale))
}

/**
 * ══ 🔴 Persona 준비 상태 — **숫자끼리 어긋나는지** 본다 ══
 *
 *    창업자 지적: 문서가 "9명" 과 "15명" 과 "18명" 을 서로 다른 절에서 말하고 있었다.
 *    절마다 문자열이 있는지 세는 검사로는 이런 모순을 절대 잡지 못한다 —
 *    셋 다 "있었기" 때문이다.
 *
 *    그래서 §9.5-f 표의 숫자를 **뽑아서 서로 더해 본다.** 그리고 정본 universe 는
 *    문서가 아니라 코드(`PRODUCTION_PERSONA_CODES`)에서 가져와 맞춘다.
 */
const num = (label: string): number | null => {
  const m = new RegExp(`\\| \\*?\\*?${label}\\*?\\*? \\| \\*\\*(\\d+)명\\*\\*`).exec(master)
  return m === null ? null : Number(m[1])
}
const universe = num('production 정본 universe')
/** 🔴 측정값(bundle · 입력 · shadow)은 측정 당시 universe 와 더한다 — 현재 universe 가 커져도 옛 측정을 지어내지 않는다 */
const measuredUniverse = num('측정 기준 universe')
const bundleOk = num('reference bundle 성립')
const bundleNo = num('bundle 미성립')
const inputOk = num('production 입력 성립')
const inputNo = num('production 입력 실패')
const shadowRan = num('Gemini shadow 실행')
const fullPass = num('9관문 완주')

check('🔴 Persona 준비 상태 정본 표(§9.5-f)가 있다',
  master.includes('### 9.5-f Persona reference 준비 상태')
  && [universe, measuredUniverse, bundleOk, bundleNo, inputOk, inputNo, shadowRan, fullPass]
    .every((v) => v !== null))
check('🔴 문서의 정본 universe 가 코드의 정본 universe 와 같다',
  universe === PRODUCTION_PERSONA_CODES.length)
check('🔴 bundle 성립 + 미성립 = 측정 기준 universe',
  measuredUniverse !== null && bundleOk !== null && bundleNo !== null
  && bundleOk + bundleNo === measuredUniverse)
check('🔴 측정 기준 universe 는 현재 universe 보다 클 수 없다',
  measuredUniverse !== null && universe !== null && measuredUniverse <= universe)
check('🔴 입력 성립 + 입력 실패 = bundle 성립',
  bundleOk !== null && inputOk !== null && inputNo !== null
  && inputOk + inputNo === bundleOk)
check('🔴 shadow 실행이 입력 성립보다 많지 않다',
  shadowRan !== null && inputOk !== null && shadowRan <= inputOk)
/**
 * 🔴 **관문 ⑧ 이 돌지 않은 만큼은 9관문을 완주할 수 없다.**
 *    수만 비교하면 `9관문 완주 14 / shadow 14` 가 통과한다 — 같은 문서가
 *    바로 아래에서 `관문 ⑧ notRun 14` 라고 적고 있는데도. 두 문장을 함께 본다.
 */
const notRun8 = ((): number | null => {
  const m = /관문 ⑧ \*\*notRun (\d+)\*\*/.exec(master)
  return m === null ? null : Number(m[1])
})()
check('🔴 관문 ⑧ notRun 수를 적는다', notRun8 !== null)
check('🔴 9관문 완주가 shadow 실행보다 많지 않다',
  fullPass !== null && shadowRan !== null && fullPass <= shadowRan)
check('🔴 9관문 완주 + 관문 ⑧ notRun 이 shadow 실행을 넘지 않는다',
  fullPass !== null && shadowRan !== null && notRun8 !== null
  && fullPass + notRun8 <= shadowRan)
check('🔴 statusPass 를 9관문 통과로 읽지 말라고 적는다',
  master.includes('`statusPass` 를 "9관문 통과" 로 읽지 않는다'))
/** 🔴 막힌 P 코드를 적었으면 **개수가 표와 같아야 한다** */
const codesOf = (label: string): number => {
  const m = new RegExp(`\\| \\*?\\*?${label}\\*?\\*? \\|[^\\n]*\\| ((?:P\\d\\d ?)+)`).exec(master)
  return m === null ? -1 : m[1]!.trim().split(/\s+/).length
}
check('🔴 bundle 미성립 P 코드 개수가 표의 수와 같다', codesOf('bundle 미성립') === bundleNo)
check('🔴 입력 실패 P 코드 개수가 표의 수와 같다', codesOf('production 입력 실패') === inputNo)
/**
 * 🔴 **같은 숫자를 두 곳에서 말하지 않는다.** 두 곳에 적으면 한쪽만 고쳐지는 날이 온다 —
 *    "9명뿐이다 / 나머지 15명" 이 정확히 그렇게 남아 있었다.
 */
check('🔴 Persona 준비 수를 정본 표 밖에서 또 주장하지 않는다',
  !/(검증된 )?reference Persona (는|가) \d+명뿐/.test(master)
  && !/나머지 \d+명은 근거가 없어/.test(master))

/**
 * ══ 🔴 부트스트랩 정책 — **문서의 숫자를 코드로 계산해서 맞춘다** ══
 *
 *    표에 `100편 → 50건` 이라고 적어 두고 코드가 다른 답을 내면,
 *    그 표는 계약이 아니라 소망이다. 그래서 여기서 실제로 계산해 비교한다.
 */
check('🔴 부트스트랩 역사 계약 절(§9.5-g)이 있다',
  master.includes('### 9.5-g 초기 부트스트랩'))
check('🔴 단계 네 개를 코드와 같은 이름으로 적는다',
  COMMENT_STAGES.every((s) => master.includes(`\`${s}\``)))
check('🔴 기본 단계가 shadow 임을 적는다',
  /\| `shadow` \(기본\) \| 🔴 0 \| 🔴 0 \|/.test(master))
check('🔴 모르는 값이 shadow 로 내려간다고 적는다',
  master.includes('모르는 값은 `shadow` 다'))
check('🔴 옛 문자열 이동을 적는다',
  master.includes('`release` → `organic`') && master.includes('`inspect` → `shadow`'))
check('🔴 옛 값이 bootstrap-auto 로 가지 않는다고 적는다',
  master.includes('옛 값이 `bootstrap-auto` 로 올라가는 경로는 없다'))
/** §9.5-g의 수치는 역사 계약이며 현재 실행 권한이 아니다. */
check('🔴 §2 를 장기 정본으로 선언한다',
  master.includes('### 2.1 North Star — 🔴 장기 정본')
  && master.includes('이 절은 장기 정본이다. 단기 목표는 여기 적지 않는다'))
check('🔴 현재 단기 실행은 CURRENT-MILESTONE만 권한을 가진다',
  master.includes('현재 목표와 상태는 이 절에서 읽지 않는다')
  && master.includes('지금 병목과 다음 실행은 `CURRENT-MILESTONE.md`에서만 판정한다'))
check('🔴 Persona·봇 활동을 North Star 에 넣지 않는다고 적는다',
  master.includes('Persona·봇 활동과 게시량은 North Star 에 넣지 않는다'))
check('🔴 2026-09-11 당시 단기 계약 표가 보존돼 있다', master.includes('#### 2026-09-11 당시 단기 계약'))
check('🔴 2026-09-11 역사 표는 당시 글당 1~5 계약을 그대로 보존한다',
  master.includes('| 한 글의 Persona 댓글 | **1~5건** |'))
check('🔴 현재 글당 구조 상한은 canon과 코드가 같은 수다',
  d100Goal.includes(`합계 \`1..${PERSONA_COMMENTS_PER_POST_MAX}\`건`))
check('🔴 하루 500건 상한은 역사 표에서 2026-12-10 삭제로 적는다 · 살아 있는 상수 이름을 적지 않는다',
  master.includes('| Persona 댓글 하루 상한 | **500건** | 2026-12-10 삭제')
  && !master.includes('BOOTSTRAP_DAILY_MAX') && !master.includes('min(남은 자리, 500'))
check('🔴 첫 댓글 목표를 코드와 같은 수로 적는다',
  master.includes(`| 새 관리형 글의 첫 댓글 | **${FIRST_COMMENT_MAX_MINUTES}분 안에** |`))
check('🔴 댓글 0개 글을 먼저 고른다고 적는다',
  master.includes('| 선택 순서 | **댓글 0개 글을 항상 먼저** |'))
check('🔴 같은 Persona 가 같은 글에 두 번 달지 않는다고 적는다',
  master.includes('| 같은 Persona 가 같은 글에 | **금지** |'))
check('🔴 30% 는 organic 에서만이라고 적는다',
  master.includes('| 30% ratio | **`organic` 단계에서만** |'))
/**
 * 🔴 **폐기한 계약을 역사로 명시한다.** 지우기만 하면 다음 사람이
 *    "왜 없지" 하고 되살린다 — 실제로 되살아난 적이 있다(은퇴 job 2개).
 */
for (const gone of ['coverage **50%**', '하루 **100건** 절대 상한', '하루 **500건** 절대 상한',
  '한 글에 Persona **1명**', 'Queue 적재 **회차당 1건**',
  '한 Persona 는 **한 회차에 한 번**', '댓글 runner **하루 1회**(19:40)']) {
  check(`🔴 폐기 계약을 역사로 남긴다 — ${gone}`, master.includes(gone))
}
check('🔴 폐기 표에 "되살리지 않는다" 를 적는다',
  master.includes('폐기한 계약 — 역사로만 남긴다'))
/**
 * 🔴 **살아 있는 coverage 문구가 남아 있으면 안 된다.**
 *    폐기 표의 한 줄(`| coverage **50%** | ...`)만 허용한다 — 그 줄은 역사다.
 *    본문 어디든 다시 나타나면 다음 사람은 그것을 현재 계약으로 읽는다.
 */
{
  const lines = master.split('\n').filter((l) => l.includes('coverage **50%**'))
  check('🔴 coverage 50% 는 폐기 표의 한 줄로만 남아 있다',
    lines.length === 1 && lines[0]!.startsWith('| coverage **50%** |'))
}
/** 🔴 표의 네 줄을 실제 함수로 계산해 맞춘다 */
for (const posts of [1, 10, 100, 200]) {
  const budget = judgeBootstrapBudget({
    openSlots: posts * PERSONA_COMMENTS_PER_POST_MAX, publishedToday: 0, killSwitchOff: true,
  })
  const row = new RegExp(`\\| ${posts}편 \\| (\\d+) \\| \\*\\*(\\d+)건\\*\\*`).exec(master)
  check(`🔴 문서의 "글 ${posts}편 → 자리 N · 상한 M" 이 실제 계산과 같다`,
    row !== null
    && Number(row[1]) === posts * PERSONA_COMMENTS_PER_POST_MAX
    && Number(row[2]) === budget.remaining)
}
check('🔴 예산 절이 하루 건수 상한이 없고 돈 하나가 막는다고 적는다',
  master.includes('🔴 하루 건수 상한은 없다 (2026-12-10)') && master.includes('하루 총량을 막는 것은 **돈 하나**다'))
/**
 * 🔴 **남은 자리 표(기존 0/1/4/5 → 글당 상한에서 뺀 값)를 실제 계산과 맞춘다.**
 *    이 줄이 문서에만 있고 코드와 어긋나면, 다음 사람은 문서를 믿고 예산을 잘못 읽는다.
 */
{
  const row = /\| 남은 자리 \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \|/
    .exec(master)
  const want = [0, 1, 4, 5].map((had) => countManagedPosts([
    { authorKind: 'persona', externalSourced: false, personaCommentCount: had },
  ]).openSlots)
  check(`🔴 "기존 0/1/4/5 → 남은 ${[0, 1, 4, 5].map((h) => PERSONA_COMMENTS_PER_POST_MAX - h).join('/')}" 가 실제 계산과 같다`,
    row !== null && want.every((v, i) => Number(row[i + 1]) === v))
}
/** 🔴 이중 차감 정정을 기록으로 남긴다 — 지우면 같은 산식이 되살아난다 */
check('🔴 오늘 발행 수를 두 번 빼지 않는다고 적는다',
  master.includes('**오늘 발행 수를 두 번 빼지 않는다**')
  && master.includes('**3건**') && master.includes('**250건**'))
check('🔴 트랜잭션 재검증을 유지한다고 적는다',
  master.includes('**그 재검증은 유지한다.**'))
/** 🔴 산식이 실제로 이중 차감을 하지 않는지 값으로 확인한다 */
check('🔴 cap - used 가 remaining 과 같다 (재검증이 이중 차감이 되지 않는다)',
  [0, 1, 250, 499, 500].every((used) => {
    const b = judgeBootstrapBudget({ openSlots: 500, publishedToday: used, killSwitchOff: true })
    return b.cap - b.used === b.remaining
  }))
/** 🔴 Gate ⑧ cold-start 개방 범위를 문서가 좁게 적는다 */
check('🔴 cold-start 를 영구 blocker 로 쓰지 않는다고 적는다',
  master.includes('Gate ⑧ cold-start 를 자동화의 영구 blocker 로 쓰지 않는다'))
check('🔴 여는 단계가 bootstrap-auto 하나뿐이라고 적는다',
  master.includes('**`bootstrap-auto` 단계 하나**에만 열린다'))
check('🔴 여는 모양이 좁다고 적는다', master.includes('isGateEightColdStart'))
check('🔴 다른 Gate 실패는 그대로 막는다고 적는다',
  master.includes('① 유출이 `reject` 면 Gate 재검사에서 그대로 막힌다'))
/** 🔴 schedule 실측을 문서가 그대로 적는다 */
{
  const plan = planCommentLoopSchedule(COMMENT_RUNNER_DAILY_CAPACITY)
  check('🔴 슬롯 수·간격(자정 포함)을 실제 계산과 같이 적는다',
    master.includes(`회차당 25건 × **${plan.runs}회**`)
    && master.includes(`회차 간격 최대 ${plan.maxGapMinutes}분(자정 포함)`))
  check('🔴 60분 계약을 슬롯이 실제로 만족한다',
    plan.maxGapMinutes !== null && plan.maxGapMinutes <= FIRST_COMMENT_MAX_MINUTES)
}
/** 🔴 관문 ②·④ 삭제를 문서가 그대로 적는다 — 지운 코퍼스 읽기를 지금 있는 것처럼 적지 않는다 */
check('🔴 관문 ②·④ 가 없다고 적고 이유를 남긴다',
  master.includes('관문 ②(고유 표현)·④(전개 순서)는 없다')
  && master.includes('우리 사이트에 이미 공개된 글·댓글'))
check('🔴 번호를 당기지 않고 옛 행의 ②·④ 줄은 읽을 때 버린다고 적는다',
  master.includes('②·④ 는 없는 번호다') && master.includes('`judgeGateReport` 가 읽을 때 버린다'))
check('🔴 지운 ② 코퍼스 읽기를 살아 있는 것처럼 적지 않는다',
  !master.includes('loadCanonCorpusTexts') && !master.includes('frequencyLookup'))
/** 🔴 운영 창 계약 — 발행 · 댓글 · 감사 24시간 · 결정 02:50(2026-11-23 · 11-19 승인 묶음 C · 2026-12-07 Fable 판정 2 · 3) */
check('🔴 운영 창 계약을 발행 · 댓글 · 감사 24시간으로 적는다',
  master.includes('#### 🔴 운영 창 계약 — 발행 · 댓글 · 감사 24시간 · 결정 02:50')
  && !master.includes('24시간으로 만들지 않는다') && !master.includes('발행 08~22시 · 댓글 24시간'))
check('🔴 관리형 글 발행은 하루 전체 창에 바퀴 비중으로 배치한다고 적는다(옛 08~22시 문장 없음)',
  master.includes('관리형 글 발행은 하루 전체(00:00~23:55) 창에 바퀴 비중으로 배치한다')
  && !master.includes('관리형 글 발행은 08:00~22:00 창 안에만 배치한다'))
check('🔴 글 100/day 확장은 별도 승인 대상이라고 적는다',
  master.includes('글 파이프라인을 100/day 로 확장하는 것은 여전히 별도 승인 대상이다'))
/**
 * 🔴 **글 슬롯이 댓글 운영 창 안에 있는가** — 문서가 아니라 **코드**에 묻는다 (2026-09-12).
 *
 *    §9.5-g 는 "창 밖에 글을 내보내는 것이 계약 위반" 이라고 적어 두고도
 *    `PROFILES` 는 네 단계 전부 `00:05` 를 갖고 있었다. 문서와 코드가 갈라진 것이다.
 *    문자열을 세지 않고 **실제 슬롯과 실제 댓글 회차**를 대조한다.
 */
{
  const commentMins = planCommentLoopSchedule(COMMENT_RUNNER_DAILY_CAPACITY).slots
    .map(minuteOfDay).sort((a, b) => a - b)
  const winStart = PUBLISH_WINDOW_START_MINUTE
  const winEnd = PUBLISH_WINDOW_END_MINUTE
  // 🔴 (2026-11-23) 러너 단계 전부(d1~d50) — D20 이상은 바퀴 비중 자리라 새벽 · 자정 근처 자리가 있다
  const allPostMins = RUNTIME_STAGES.flatMap((st) => profileOf(st).slots.map(minuteOfDay))
  check('🔴 모든 공개 슬롯이 발행 창 안이다 (코드 대조 · d1~d50)',
    allPostMins.length > 0 && allPostMins.every((m) => m >= winStart && m <= winEnd))
  check('🔴 모든 공개 슬롯의 첫 댓글이 60분 안이다 (코드 대조 · 자정 넘는 회차 포함)',
    commentMins.length > 0 && allPostMins.every((m) => {
      const next = commentMins.find((c) => c >= m) ?? commentMins[0]! + 24 * 60
      return next - m <= FIRST_COMMENT_MAX_MINUTES
    }))
  // 🔴 격자 밖 자리는 heartbeat 가 늦게 낸다 — 자리가 전부 격자 위인지 코드에 묻는다
  check('🔴 모든 공개 슬롯이 heartbeat 격자(HEARTBEAT_INTERVAL_MINUTES) 위다 — 격자 밖 자리가 없다',
    allPostMins.every((m) => m % HEARTBEAT_INTERVAL_MINUTES === 0))
}
/** 🔴 Persona 하루 1건 폐기를 기록으로 남긴다 */
check('🔴 Persona 하루 1건 폐기를 역사로 남긴다',
  master.includes('Persona **하루 1건** bootstrap')
  && master.includes('planner 의 soft balancing 이 다룬다'))
/** 🔴 마일스톤 — 하나라도 빠지면 로드맵이 아니다 */
for (const m of ['M0', 'M1', 'M2', 'M3', 'M4', 'M5']) {
  check(`🔴 ${m} 을 적는다`, new RegExp(`\\*\\*${m}\\*\\*`).test(master))
}
/**
 * 🔴 **글 쪽 준비 상태를 숨기지 않는다.**
 *    댓글 목표 100/200 을 적으면서 글이 하루 1편인 사실을 빼면,
 *    읽는 사람은 100/day 가 이미 도는 줄로 읽는다.
 */
check('🔴 역사 절이 당시 글 단계 d1과 하루 1편을 기록한다',
  master.includes('`SORAN_RELEASE_STAGE=d1`')
  && master.includes(`\`dailyTarget\` 은 **${PROFILES.d1.dailyTarget}**`)
  && master.includes('2026-09-11 당시'))
check('🔴 이번 변경이 글을 올린 것이 아니라고 적는다',
  master.includes('글 자체를 100 으로 올린 것이 아니다'))
check('🔴 역사 절이 당시 runner 미등록을 기록한다',
  master.includes('runner 는 등록하지 않았다')
  && master.includes('역사 스냅샷'))

/**
 * 🔴 **운영 정본을 두 지침이 모두 가리킨다** (2026-09-11).
 *    한쪽만 가리키면 그 도구로 들어온 세션은 목적을 모른 채 일한다.
 */
for (const f of ['AGENTS.md', 'CLAUDE.md']) {
  // 🔴 2026-10-11: CLAUDE.md 는 `@AGENTS.md` 로 공통 지침을 가져온다 — 에이전트가 실제로 읽는 본문으로 본다
  const g = guideTextOf(f)
  check(`🔴 ${f} 가 NORTH-STAR 를 가리킨다`, g.includes('docs/operations/NORTH-STAR.md'))
  check(`🔴 ${f} 가 D100 목표 정본을 가리킨다`, g.includes('docs/operations/2026-09-21-d100-goal-canon.md'))
  check(`🔴 ${f} 가 CURRENT-MILESTONE 을 가리킨다`, g.includes('docs/operations/CURRENT-MILESTONE.md'))
  check(`🔴 ${f} 가 PR마다 창업자 승인을 요구하지 않는다`,
    g.includes('PR마다') && g.includes('창업자') && g.includes('승인'))
  check(`🔴 ${f} 가 Codex와 Claude Code 역할을 구분한다`,
    g.includes('Codex') && g.includes('Claude Code') && g.includes('끝까지'))
}
/** 🔴 정본을 복제하지 않는다 — 복제하면 한쪽이 낡고 낡은 쪽이 먼저 읽힌다 */
check('🔴 North Star 문장을 지침에 복제하지 않았다',
  ['AGENTS.md', 'CLAUDE.md'].every((f) =>
    !guideTextOf(f).includes('7일 안에 다시 방문해')))

/**
 * 🔴 **두 지침이 CURRENT-MILESTONE 과 반대말을 하지 않는다** (2026-09-11).
 *
 *    AGENTS.md 는 "정상 상태 봇 글·댓글 0건 · 봇으로 채우지 않는다" 라고 적고,
 *    CLAUDE.md 는 "봇 글·댓글로 채우기" 를 금지 목록에 두고 있었다.
 *    그런데 CURRENT-MILESTONE 의 승인된 단기 목표는 **관리형 공개 글 100/day 와
 *    글당 Persona 댓글 구조 상한 10**이다. 두 문서가 정반대를 말하면, 먼저 읽은 쪽이 이긴다 —
 *    에이전트마다 다른 답을 내고, 그 차이를 아무도 못 본다.
 *
 * 🔴 막아야 할 것은 **없는 활동을 있는 것처럼 보이는 지표**이지 글과 댓글 자체가 아니다.
 */
for (const f of ['AGENTS.md', 'CLAUDE.md']) {
  const g = guideTextOf(f)
  check(`🔴 ${f} 에 "봇 글·댓글 0건" 류의 반대말이 없다`,
    !g.includes('봇 글·댓글 0건')
    && !g.includes('봇 글·댓글로 채우기')
    && !g.includes('봇으로 채우지 않는다'))
  check(`🟢 ${f} 가 가짜 지표 금지는 유지한다`,
    g.includes('접속자 수') || g.includes('가짜 실시간 지표'))
  check(`🟢 ${f} 가 실제 회원 원문 보호는 유지한다`, g.includes('실제 회원 원문'))
  // 🔴 목표 수치는 CURRENT-MILESTONE 한 곳에만 — 복제하면 한쪽이 낡는다
  check(`🔴 ${f} 가 목표 수치를 복제하지 않는다`,
    !/100\s*(건)?\/day/.test(g) && !g.includes('1~5건') && !g.includes('최대 10건'))
}
check('🔴 D100 정책 정본과 현재 구현 보고를 구분한다',
  d100Goal.includes('정책 목표는 이 문서가 정본')
  && d100Goal.includes('현재 구현과 운영이 정본에서 얼마나 떨어졌는지')
  && d100Goal.includes('이 문서는 **현재 상태를 적지 않는다.**')
  && /\| D100 \| 100 \| 180 \| \*\*300\+\*\* \| 100 \| 대화 계획\(§5\.2\) \|/.test(d100Goal))

/**
 * ══ 🔴 하나의 루프 — 권위 문서 재정렬 (2026-09-30 창업자 재동기화) ══
 *
 *    옛 판(2026-09-29)은 "첫 canary 2일치 · 지속 14일치 완성 글 재고" 문구를 **강제**했다.
 *    창업자가 그 정책을 폐기한 날, 문서를 사실대로 고치면 검사가 깨지는 구조였다 —
 *    검사가 폐기된 정책의 편에 선 것이다. 그래서 방향을 뒤집는다:
 *
 *      ① 금지: active 문서에 옛 정책이 **다시 들어오면** 실패한다(아래 FORBIDDEN).
 *      ② 요구: 새 정책의 뼈대가 **빠지면** 실패한다(아래 REQUIRED).
 *
 *    역사는 지우지 않는다. 📜 가 붙은 절(제목의 수준까지)과 줄, 취소선(~~) 줄,
 *    `옛 경로` 라고 밝힌 줄은 역사 증거로 보고 ① 의 대상에서 뺀다.
 *    그 표시 없이 옛 문구를 쓰면 그것은 "지금 이렇다" 는 주장이다.
 */
{
  console.log('\n── 하나의 루프 — 권위 문서 (2026-09-30)')
  const ACTIVE: ReadonlyArray<readonly [string, string]> = [
    [NORTH_STAR, northStar], [D100_GOAL, d100Goal], [CURRENT, current], [MASTER, master], [INDEX, index],
    [INVENTORY, inventory],
  ]
  for (const [file, body] of ACTIVE) {
    const live = activeTextOf(body)
    for (const rule of FORBIDDEN) {
      if (rule.only !== undefined && !rule.only.includes(file)) continue
      const hits = live.split('\n').filter((l) => rule.re.test(l))
      check(`🔴 ${file}: ${rule.label}`, hits.length === 0)
      for (const h of hits.slice(0, 3)) console.log(`     🔴 ${h.trim().slice(0, 120)}`)
    }
  }
  for (const [label, ok] of REQUIRED()) check(`🟢 ${label}`, ok)
}

// 🔴 에이전트 지침(AGENTS · CLAUDE) · launchd/상시 호스트 설명도 같은 authority 를 말한다 (Lane D · 2026-09-30)
{
  const { authorityViolations, authorityRequired } = await import('./lib/active-doc-authority.mjs')
  console.log('\n── 활성 지침 · 실행 설명 authority (2026-09-30)')
  for (const v of authorityViolations()) {
    check(`🔴 ${v.file}: ${v.label}`, v.hits.length === 0)
    for (const h of v.hits.slice(0, 2)) console.log(`     🔴 ${h.slice(0, 140)}`)
  }
  for (const [label, ok] of authorityRequired()) check(`🟢 ${label}`, ok)
}

console.log(`\nMaster 운영 문서 검사: ${passed} pass, ${failed} fail`)
if (failed > 0) process.exit(1)
