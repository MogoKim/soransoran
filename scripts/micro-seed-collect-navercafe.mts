#!/usr/bin/env tsx
/**
 * 네이버 카페 Raw 수집 — 🔴 로컬 Mac 전용 · dry-run 기본
 *
 * 정본: docs/operations/2026-09-03-raw-supply-chain-design.md §4-A · §5 · §5-A~D
 *
 * 🔴 **LOCAL ONLY.** 이 스크립트를 GHA 에서 돌리지 않는다.
 *    네이버 쿠키를 Secrets 에 올리는 순간 계정이 위험해지고, 계정 정지는 되돌릴 수 없다.
 *    82cook 은 로그인이 없어 GHA 후보지만 네이버는 아니다.
 *
 * 🔴 **여기가 종점이다.** DB 에 적재하지 않는다.
 *    prisma 를 import 하지 않고 Sheet 를 부르지 않는다. 산출물은 로컬 JSONL 뿐이고,
 *    공급 처리(supply-process)가 그 파일을 읽는다 — 수집과 적재를 파일로 나눈 것이 이 레일의 설계다.
 *
 * 🔴 **댓글 본문은 보조 Persona 말투 근거로만, salt 게이트 뒤에서만 남긴다.**
 *    `SORAN_VOICE_EVIDENCE_SALT` 가 없으면 댓글 DOM 을 읽지도 않는다. salt 가 있으면 이미 연
 *    상세 화면에서 문자열만 읽고, 안전·개인정보·경험형 검사를 통과한 행의 작성자를 즉시 HMAC 으로 바꾼다.
 *    추가 요청, DB write, 회원 ID·프로필·댓글 시각 저장은 없다.
 * 🔴 **이미지를 가져오지 않는다.** 텍스트만 남긴다.
 *
 * 🔴 **사람 속도로 읽는다**(12-14) — 글을 연 뒤 글 길이만큼 머문다(초당 10자 · 20~90초). 바퀴 예산(공급 +15분 앞) 안에서만
 *    늘리고, 모자라면 머묾을 줄인다 — 글을 버리지 않는다(`lib/navercafe-pacing.mts`). 바퀴 마감(시작 + 예산 · 실행 시계 하나)이
 *    지나면 새 글을 열지 않는다 — 읽은 글은 남기고(한 편이라도 읽었으면 정상 종료), 남은 고른 글은 다음 바퀴가 다시 본다. 카페 순서 · 시작 지연은 실행기가 날짜 씨앗으로 정한다.
 *    이것은 자연화이지 우회가 아니다. UA 위장 · 자동화 표시 숨기기 · IP/계정 바꾸기 · robots 무시는 하지 않는다.
 *
 * 🔴 **원천 한 줄을 돈다.** 카페 · 게시판 · 하루 요청 수는 `src/lib/collect-sources.ts` 의 그 줄이고,
 *    이 바퀴에서 열 본문 수는 실행 때 정한다(`cycleDetailQuota` — 이 바퀴 공개 자리 × k 가운데 이 카페 몫 · 고를 수 있는 글 · 하루 상한).
 * 🔴 **고르는 한 줄(2026-12-12 A)**: 목록은 로그인 없는 창(`navercafe-list:<cafe>` 장부 · 50줄 쪽 · 후보 창이 덮일 때까지) →
 *    회원 확인 → 댓글 ≥1 · 쓴 지 N 안인 글을 게시 최신순으로 골라 그 순서로 본문을 연다(계정 창 · `pickCandidateOf`).
 *    목록 단계는 `lib/navercafe-list-lane.mts`. 화제 레인(`SORAN_HOT_LANE` · 기본 shadow · `lib/hot-lane-pick.ts`):
 *    · shadow — 고른 **뒤** 「화제 자리라면 골랐을 글」 을 `hot-lane-shadow-<KST 날짜>.jsonl` 에 한 줄 남긴다(고른 글 · 요청 수 · 회차 기록 그대로)
 *    · on — 바퀴가 넘긴 남은 화제 몫(`SORAN_COLLECT_HOT_LEFT`) 안에서 댓글 많은 글을 이 카페 몫 **안의** 앞자리로 먼저 연다(요청 수 그대로).
 *      연 글에는 `pickLane`('hot' | 'fresh')을 얇은 행에 싣고, 화제로 연 수를 회차 기록 `hotDetailRequests` 에 남긴다. 그림자 줄도 같이 남긴다.
 *    바퀴 시각은 `cycle-schedule.ts` 가 정하고, 원천을 차례로 부르는 것은 `micro-seed-navercafe-run.mts` 다.
 *
 * ⚠️ **브라우저는 `--live` 일 때만 뜬다.**
 *    dry-run · fixture · typecheck 는 브라우저 없이 전부 돈다.
 *    🔴 **브라우저는 Safari 하나다**(12-14 — Chrome 자동화 요청이 403 을 받았고, 네이버가 Safari 를 권했다).
 *    macOS 의 `/usr/bin/safaridriver` 를 이 프로세스가 띄운다(`lib/safari-browser.mts`) — 모듈 · 다운로드 0.
 *    Safari 는 세션이 하나라 로그인 없는 창 · 계정 창을 쿠키 단계로 가르고, 응답 코드가 없어 막힌 화면을 글자로 판정한다.
 *
 * 안전장치
 *   dry-run 기본     --live 가 없으면 브라우저를 열지 않는다
 *   kill switch      SORAN_NAVERCAFE_COLLECT_ENABLED=true 가 아니면 --live 가 무시된다
 *   전용 세션        SORAN_NAVERCAFE_SESSION_PATH · 🔴 우나어 세션 재사용은 코드가 막는다
 *   락파일           /tmp/soransoran-navercafe.lock · TTL 30분(바퀴 예산 두 배 + 5분) > 바퀴 마감(시작 + 12.5분)
 *   하루 상한        카페마다 · 수집 계정 전체(`ACCOUNT_DAILY_REQUESTS`) — 보호장치가 요청마다 본다
 *
 * 사용법
 *   npx tsx scripts/micro-seed-collect-navercafe.mts --source=wgang           계획만
 *   npx tsx scripts/micro-seed-collect-navercafe.mts --source=wgang --live    🔴 실제 수집
 *   npx tsx scripts/micro-seed-collect-navercafe.mts --source=wgang --live --list-probe
 *       🔴 로그인 없는 창으로 목록만 읽고 꼴을 출력한다 — 계정 창 0 · 회원 확인 0 · 본문 0 · 파일 쓰기 0(보호장치 장부만).
 *          배포 전 호스트에서 목록 화면(size=50 · 시각 라벨 · 조회 칸 · 고정 글)을 확인하는 자리다
 */
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync,
} from 'node:fs'

import { classifyDetail } from './lib/micro-seed-detail-classify.mjs'
import { safetyReasonCodes } from './lib/micro-seed-safety-filter.mjs'
import { maskSensitive, BODY_HEAD_CHARS } from './lib/micro-seed-raw-originality.mjs'
import { parseNoticeBook, stripCafeNoticeLinesWithBook, type NoticeHashBook } from './lib/cafe-notice-lines.mjs'
import { violatesStorage } from '../src/lib/micro-seed-82cook-thin'
import { keepAfterClassify, outPathOf, thinRowFromCollected } from '../src/lib/micro-seed-navercafe-thin'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import {
  sourceSiteOf, buildCollected, assertNaverCandidate, ARTICLE_BODY_SELECTORS, pickArticleBody,
  pickArticleImageCount, ARTICLE_IMAGE_SELECTOR, ARTICLE_STICKER_SCOPE,
  judgeSession, parseArticleId, judgeStorageStateShape,
  ARTICLE_URL,
  LOCK_PATH, LOCK_MAX_AGE_MS,
  SESSION_PATH_ENV, KILL_SWITCH_ENV,
  normalizeCount,
  safeFrameLabel, diagnoseEmptyList, summarizeProbes, judgeLockRelease, type FrameProbe,
  runCollectorTerminationCleanup, type CollectorTerminationSignal,
  LIST_SELECTORS, runIdOf, runOutputPath, boardListUrl, isLoginWallUrl,
  detectRowLabel, dedupeListRows, parsePostedLabel, postedDayOfLabel,
  type CollectedCandidate, type NaverListItem,
} from './lib/micro-seed-navercafe.mjs'
import type { SessionShape } from '../src/lib/naver-session-canon'
import {
  ACCOUNT_PROTECTION_ALERT, BLOCK_ALERT, collapseByRunId, failureCodeOf, judgeAuthCookies, judgeTrigger,
  type CollectFailureCode, type CollectRunRecord,
} from '../src/lib/collect-run-record'
import {
  appendDetailLedger, appendRunRecord, readDetailLedger, readRunRecords, readSeenArticleIds,
  BODY_RETRY_MAX,
} from './lib/collect-run-store.mjs'
import {
  ACCOUNT_DAILY_REQUESTS, cafeReadShare, COLLECT_SOURCES, cycleDetailQuota, cycleReadTarget, cyclesAfterMinute, findSource,
  inCandidateWindow, kstMinuteOf, laneOf, listSourceIdOf, MEMBER_CHECK_REQUESTS, overheadPerCycle, pickCandidateOf, sourceIdOf,
  type CollectLane, type GuardSourceId, type ListRowTiming,
} from '../src/lib/collect-sources'
import { ELIGIBILITY_WINDOW_MS } from '../src/lib/source-slot-release'
import { cycleIndexAt } from '../src/lib/cycle-schedule'
import { LoginWallStop, openAnonymousPage, openLanePages, runListPhase } from './lib/navercafe-list-lane.mjs'
import { previousListOf, withCarriedTime, type PreviousList } from './lib/navercafe-list-carry.mjs'
import {
  isMemberGateText, judgeSessionExpiry, SESSION_EXPIRY_WARN_DAYS, SESSION_REISSUE_COMMAND,
  CAFE_HOME_URL, SESSION_ALERT, concludeFailedRun, judgeCafeMembership, judgeCollectTerminal, membershipFailureCode, needsMemberCheck,
  type CafeMembership, type SessionFailureCode,
} from '../src/lib/naver-member-gate'
import { notifyOncePerDay, type CollectAlert } from './lib/collect-alert.mjs'
import { acquireLock, releaseLock, type LockHandle } from './lib/collect-lock.mjs'
import { writeJsonlAtomic } from './lib/atomic-jsonl.mjs'
import { purgeWorkingSource, writeWorkingSource, type WorkingSourceRow } from './lib/working-source.mjs'
import {
  captureVoiceEvidence, evidenceRowProblems, readEvidenceSalt, voiceEvidenceDataDir, voiceEvidencePathOf,
  type CapturedComment, type VoiceEvidenceRow,
} from './lib/voice-evidence-capture.mjs'
import { planAutoFetch, AUTO_SKIP_LIST_FLAGS } from './lib/micro-seed-supply.mjs'
import { hotLaneModeOf, hotLanePlan, hotLaneQuota, hotLaneShadowFileName, hotLaneShadowLine, hotLeftOf } from './lib/hot-lane-pick'
import type { PickLane } from '../src/lib/pick-lane'
import { articleIdHashOf } from '../src/lib/source-slot-release'
import { loadEnvLocal, kstString } from './lib/micro-seed-time.mjs'
import {
  accountUsedToday, guardedNavigate, GuardedNavigationError, readGuard, settleRequest,
} from './lib/collect-guard-store.mjs'
import {
  launchSafari, purgeSessionBackup, quitSafari, sessionBackupPurgeAllowed, writeBackSession, type SafariBrowser, type SafariPage, type WebDriverCookie,
} from './lib/safari-browser.mjs'
import {
  between, cafeDeadlineMs, CycleDeadlineStop, cycleDeadlineMs, cycleSlotOf, deadlineStopFailed, fitDwellMs, LIST_DWELL_MS, OPEN_GAP_MS, readDwellMs,
  readQuotaSlotOf,
} from './lib/navercafe-pacing.mjs'
import { budgetOf, describeGuard } from '../src/lib/collect-guard'
import { validateStageRecoveryReceiptIdentityEnv } from './lib/stage-recovery-intent.mjs'
import { writeStageRecoverySourceReceipt } from './lib/stage-recovery-source-receipt.mjs'

const argv = process.argv.slice(2)
const arg = (n: string): string | undefined => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`))
  return hit ? hit.slice(n.length + 3) : undefined
}
const LIVE = argv.includes('--live')
/** 🔴 로그인 없는 창 목록만 — 계정 창 · 회원 확인 · 본문 0 · 파일 쓰기 0(보호장치 장부만). 배포 전 목록 꼴 확인용 */
const LIST_PROBE = argv.includes('--list-probe')
/** 🔴 원천 한 줄 — `collect-sources` 의 id. 정기 수집은 runner 가 차례로 넘긴다 */
const SOURCE_ARG = (arg('source') ?? '').trim()

/**
 * 🔴 **회차마다 구조적 기록을 남긴다** (2026-09-10).
 *
 *    관제가 append-only stderr 의 **글자**로 현재 상태를 판정했다 —
 *    옛 `SESSION_FILE_MISSING` 이 남아 있어 세션을 고친 뒤에도 "만료" 라고 말했다.
 *    로그를 지워서 통과시키는 것은 답이 아니다. 회차 기록으로 판정한다.
 */
/**
 * 🔴 이미 본 글을 기억하는 두 자리 — 실행 디렉터리의 산출물과 worktree 밖 정본.
 *    정본 쪽이 배포·checkout 과 무관하게 살아남는다.
 */
const DATA_DIR = './.microseed-data'
const CANON_DATA_DIR = join(
  homedir(), 'Library', 'Application Support', 'soransoran', 'microseed-data',
)

const RUN_TRIGGER = judgeTrigger(process.env)
let runRecord: CollectRunRecord | null = null
/**
 * 🔴 **락은 소유 token 으로 다룬다** (2026-09-10).
 *    `unlinkSync(LOCK_PATH)` 는 누구의 락인지 묻지 않는다 —
 *    늦게 깨어난 옛 owner 가 후임의 락을 지운다.
 */
let lockHandle: LockHandle | null = null
/**
 * 🔴 **락을 쥐고 죽지 않는다.** 다만 **내 것일 때만** 놓는다.
 *    쥔 채로 exit 하면 다음 예약 회차가 TTL 을 기다린다.
 */
const releaseOwnLock = (): void => {
  if (lockHandle === null) return
  const h = lockHandle
  // 🔴 먼저 비운다 — 어느 경로로 두 번 불려도 실제 해제는 한 번뿐이다
  lockHandle = null
  const r = releaseLock(h)
  // 🔴 내 것이 아니었으면 그것도 사실이다 — 경고로 남기고 예외는 가리지 않는다
  const rel = judgeLockRelease(true, r === 'RELEASED' || r === 'ABSENT' ? null : new Error(`락 해제 ${r}`))
  if (rel.warning) console.warn(`  ⚠️ ${rel.warning}`)
}
const markRun = (patch: Partial<CollectRunRecord>): void => {
  if (runRecord === null) return
  runRecord = { ...runRecord, ...patch }
}
/**
 * 🔴 **종료 기록은 저장에 성공한 뒤에만 확정한다** (2026-09-10).
 *
 *    앞선 판은 `runFinished = true` 를 먼저 세우고 저장 결과를 버렸다.
 *    terminal 저장이 실패하면 그 회차는 **영원히 `started` 로 남는데**
 *    스크립트는 exit 0 으로 끝났다 — 성공이라고 말하면서 증거가 없었다.
 */
let runFinished = false
const finishRun = (status: 'ok' | 'failed', code: CollectFailureCode | null = null): boolean => {
  if (runRecord === null || runFinished) return true
  const okWrite = appendRunRecord({
    ...runRecord, status, code, endedAt: new Date().toISOString(),
  })
  // 🔴 저장에 성공했을 때만 "끝났다" 로 본다
  if (okWrite) runFinished = true
  return okWrite
}

const fail = (msg: string, code: CollectFailureCode = 'OTHER'): never => {
  finishRun('failed', code)
  // 🔴 락을 쥐고 죽지 않는다 — 다음 회차가 30분을 기다리게 된다
  releaseOwnLock()
  console.error(`\n🛑 ${msg}\n`)
  process.exit(1)
}

let terminationStarted = false
const terminateSafely = (signal: CollectorTerminationSignal): void => {
  if (terminationStarted) return
  terminationStarted = true
  runCollectorTerminationCleanup({
    signal,
    finish: () => { finishRun('failed', 'OTHER') },
    release: releaseOwnLock,
    exit: (code) => { process.exit(code) },
  })
}
process.once('SIGTERM', () => { terminateSafely('SIGTERM') })
process.once('SIGINT', () => { terminateSafely('SIGINT') })

/** 🔴 **세션 알림** — 하루 한 번(`notifyOncePerDay`). 할 일은 늘 네이버 세션 재발급이다 */
const notifySessionAlert = (key: string, msg: Omit<CollectAlert, 'next'>): Promise<void> =>
  notifyOncePerDay(key, { ...msg, next: SESSION_REISSUE_COMMAND })
/** 가입 안내를 만난 글 — 🔴 원장에 남기지 않는다. 회원 세션으로 바뀐 뒤 다음 회차가 다시 연다 */
let memberGateId: string | null = null
/** 🔴 회차 시작 전 카페 홈 판정이 실패하면 목록·상세를 열지 않고 이 코드로 끝낸다 */
class MembershipStop extends Error {
  constructor(readonly code: SessionFailureCode, readonly seen: CafeMembership) { super(code) }
}
/**
 * 🔴 **네이버 계정 보호조치 · 본인 확인 화면**(12-14 Safari) — 카페 하나가 아니라 **계정**이 멈춘 것이다.
 *    모든 카페의 403 차단기를 함께 연다(`open`) → 다음 바퀴의 첫 카페가 한 편으로 시험하고, 사람이 본인 확인을 마쳤으면 저절로 다시 돈다.
 *    🔴 계정을 바꾸지 않는다 — 막힌 계정을 다른 계정으로 돌리는 것은 차단 회피다(창업자 12-14 합의).
 */
class AccountProtectionStop extends Error {
  constructor(readonly url: string) { super(`네이버 계정 보호조치 · 본인 확인 화면이 열렸다 (${url})`) }
}
/** 🔴 본문이 연달아 이만큼 비면 그 카페 상세 요청을 그 회차에서 멈춘다 */
const EMPTY_BODY_STOP = 2
/**
 * 🔴 **실패 종료 하나** — 기록(failed) → 알림 → exit 1. 순서와 보장은 `concludeFailedRun` 이 정한다.
 *    회원 확인 실패 · 가입 안내 · 본문 0 이 모두 이 길로 끝난다.
 */
async function endWithSessionFailure(code: SessionFailureCode, detail: string): Promise<never> {
  await concludeFailedRun(code, {
    finish: (c) => finishRun('failed', c),
    notify: (c) => notifySessionAlert(`${c}:${CAFE_ID}`, {
      severity: SESSION_ALERT[c].severity,
      title: `${SESSION_ALERT[c].title} · ${cafe!.label}`,
      reason: `${SESSION_ALERT[c].why} — ${detail}`,
    }),
    exit: () => {
      releaseOwnLock()
      console.error(`\n🛑 ${code} — ${detail}\n   다시 발급: ${SESSION_REISSUE_COMMAND}\n`)
      process.exit(1)
    },
  })
  // concludeFailedRun 이 exit 를 부른다 — 여기 닿지 않는다
  return process.exit(1)
}

const cafe = findSource(SOURCE_ARG)
if (cafe === null) {
  fail(`모르는 원천: ${SOURCE_ARG === '' ? '(없음)' : SOURCE_ARG} — --source=<${COLLECT_SOURCES.map((c) => c.id).join(' | ')}>`)
}
/** 🔴 보호장치 · 회차 기록 · 원장이 같은 이름을 쓴다 — 계정 창(본문 · 회원 확인 · 막힌 회차의 대체 목록) */
const GUARD_SOURCE = sourceIdOf(cafe!.id)
/** 🔴 로그인 없는 창 목록의 장부 — 계정 하루 합 밖 */
const LIST_GUARD_SOURCE = listSourceIdOf(cafe!.id)
const CAFE_ID: string = cafe!.id
/** 표의 길 — 회차 자동 대체는 실행 중에 계정 창 대체 길(`accountFallbackLaneOf`)로 바뀐다 */
const PLANNED_LANE: CollectLane = laneOf(cafe!)

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * 🔴 **append 하지 않는다** (PR-S2-b-6).
 *
 *    실행별 파일이라 섞일 일이 없고, 같은 파일에 두 번 쓰는 것은 `--out` 을 준
 *    수동 실행뿐이다. 그때도 "이번 실행의 결과" 가 파일 내용이어야 한다.
 *    append 였을 때 두 실행이 44행으로 섞여 분석을 한 번 망쳤다.
 * 🔴 **한 번에 내놓는다**(`writeJsonlAtomic`) — 공급이 같은 시간대에 돌며 이 파일들을 읽는다.
 */
function writeJsonl(path: string, rows: object[]) {
  mkdirSync(dirname(path), { recursive: true })
  writeJsonlAtomic(path, rows)
}

/** 작은 JSON 상태 파일 하나 — 임시 파일에 쓰고 rename(반쯤 쓴 장부를 남기지 않는다) */
function writeJsonAtomic(path: string, value: object): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, 'utf-8')
  renameSync(tmp, path)
}

function writeSecureJsonl(path: string, rows: object[]) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  chmodSync(dirname(path), 0o700)
  writeFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(''), { encoding: 'utf-8', mode: 0o600 })
  chmodSync(path, 0o600)
}

async function main() {
  await loadEnvLocal()
  const now = new Date()
  const enabled = process.env[KILL_SWITCH_ENV] === 'true'
  const sessionPath = process.env[SESSION_PATH_ENV] ?? null

  console.log('\n네이버 카페 Raw 수집 — 🔴 로컬 전용')
  console.log(`  원천   ${CAFE_ID} (${cafe!.label}) · ${PLANNED_LANE.boardLabel} (menuId=${PLANNED_LANE.menuId}) · ${GUARD_SOURCE}`)
  console.log(`  고르기 — 목록은 로그인 없는 창(${LIST_GUARD_SOURCE} · 계정 300 밖) · 댓글 ≥1 · 쓴 지 ${ELIGIBILITY_WINDOW_MS / 3_600_000}h 안 · 게시 최신순`)
  // 🔴 보호장치 상태를 **먼저** 말한다 — 막혀 있으면 계획을 읽기 전에 알아야 한다
  {
    const g = readGuard(GUARD_SOURCE, new Date())
    console.log(`  보호장치 ${describeGuard(g, Date.now())} · 남은 예산 ${budgetOf(g).remaining}건`
      + ` · 계정 전체 ${accountUsedToday(new Date())}/${ACCOUNT_DAILY_REQUESTS} (403·429·TCP 차단기 분리)`)
    if (!PLANNED_LANE.listOnAccount) {
      const lg = readGuard(LIST_GUARD_SOURCE, new Date())
      console.log(`  보호장치 ${describeGuard(lg, Date.now())} · 남은 예산 ${budgetOf(lg).remaining}건 (로그인 없는 창 · 403·429 차단기는 두 창이 같이 본다)`)
    }
  }
  console.log(`  계획   목록 1~${PLANNED_LANE.maxListPages}쪽(${PLANNED_LANE.pageSize}줄 · 쪽에 후보 창 밖 글이 있으면 멈춤) · 본문 수는 목록을 본 뒤 정한다(자리 × k 의 이 카페 몫 · 후보 수 · 하루 상한)`)
  console.log(`  리듬   목록 ${LIST_DWELL_MS[0] / 1000}~${LIST_DWELL_MS[1] / 1000}초 · 글 열기 전 ${OPEN_GAP_MS[0] / 1000}~${OPEN_GAP_MS[1] / 1000}초`
    + ' · 읽은 뒤 글 길이만큼 머묾(바퀴 예산 안 · lib/navercafe-pacing) · 본문 연달아 빔 '
    + `${EMPTY_BODY_STOP}편이면 멈춤 · 브라우저 Safari`)
  console.log(`  kill switch ${KILL_SWITCH_ENV}=${enabled ? 'ON' : 'OFF'} · --live ${LIVE ? '있음' : '없음'}`)
  /**
   * 🔴 **회원 확인은 이번 회차를 열기 전에 정한다** — 이번 회차 기록이 판정에 섞이지 않는다.
   *    건너뛴 회차는 본문 감지기(`isMemberGateText`)가 지킨다(가입 화면 → 회차 멈춤 → 다음 회차 확인).
   */
  const memberPlan = needsMemberCheck({
    mode: cafe!.memberCheck, runs: collapseByRunId(readRunRecords(GUARD_SOURCE)), now,
  })
  /** 바퀴 몫(`overheadPerCycle`) 밖에서 이번 회차가 더 쓰는 회원 확인 요청 */
  const memberExtra = memberPlan.check && cafe!.memberCheck === 'daily' ? MEMBER_CHECK_REQUESTS : 0
  console.log(`  회원 확인 ${memberPlan.check ? '이번 회차에 한다' : '건너뛴다'} — ${memberPlan.reason} (${cafe!.memberCheck})`)
  console.log(`  세션   ${SESSION_PATH_ENV} ${sessionPath === null ? '🔴 없음' : '설정됨'}`)
  console.log('')
  console.log('  🔴 DB write 없음 · Sheet 접근 없음 · Candidate 없음 · Post 없음 · Queue 없음 · 보관 앞 300자(작업 본문은 마스킹본 · 수집 뒤 6시간)')
  {
    const salt = readEvidenceSalt(process.env)
    console.log(salt.ok
      ? `  🟢 댓글 말투 근거 ON (작성자 HMAC · salt 지문 ${salt.saltId})`
      : `  🔴 댓글 본문 미수집 (${salt.code} · DOM read 0 · 저장 0)`)
  }
  console.log(`  ① 목록 단계 제외 : 고정 글 · 이미 연 글 · ${AUTO_SKIP_LIST_FLAGS.join(' · ')} · 바퀴 몫 밖`)
  console.log('')

  // ── dry-run 종점 ────────────────────────────────────
  const live = LIVE && enabled
  if (!live) {
    console.log(`  첫 목록 URL: ${boardListUrl({ cafeNo: cafe!.cafeNo, menuId: PLANNED_LANE.menuId, pageSize: PLANNED_LANE.pageSize }, 1)}`)
    if (LIST_PROBE) console.log('  (--list-probe 는 --live 와 kill switch 가 있을 때만 목록을 연다)')
    console.log('\n  🔍 dry-run 종료. 브라우저 0 · 네트워크 0 · 파일 쓰기 0.')
    if (LIVE && !enabled) console.log(`     (--live 를 줬지만 ${KILL_SWITCH_ENV} 가 true 가 아니라 무시했다)`)
    console.log('')
    return
  }

  // ── 여기서부터 live ─────────────────────────────────
  if (LIST_PROBE) {
    await listProbe()
    return
  }
  /**
   * 🔴 **수명이 다한 작업 본문을 먼저 지운다** (quality-v35 · 수집 뒤 6시간). dry-run 은 위에서 끝났다(파일 쓰기 0).
   *    실패는 로그 한 줄 — 회차를 막지 않는다.
   */
  try {
    const p = purgeWorkingSource(new Date(), { dataDir: DATA_DIR })
    console.log(`  작업 본문 정리 — 지움 ${p.removed} · 남김 ${p.kept} (수집 뒤 6시간)`)
  } catch (e) {
    console.log(`  ⚠️ 작업 본문 정리 실패 — ${e instanceof Error ? e.message : String(e)} (회차는 계속)`)
  }
  // (세션 되쓰기 사본 정리는 회차 끝 — 되쓰기 바로 뒤 · 로그인 상태로 본문을 읽은 회차만. 12-16 판정 결함 6)
  /**
   * 🔴 **회차 기록을 여기서 연다** (2026-09-10 정정).
   *
   *    앞선 판은 브라우저를 띄운 뒤에야 기록을 만들었다. 그래서
   *    세션·인증·락·의존성 실패는 **terminal record 를 하나도 남기지 못했고**,
   *    관제는 그 회차가 있었다는 사실조차 알지 못했다 —
   *    8회 연속 실패가 조용했던 이유가 이것이다.
   *
   *    live 가 확정된 직후, **어떤 검사보다 먼저** 연다.
   */
  const OPEN_ISO = new Date().toISOString()
  runRecord = {
    runId: runIdOf(OPEN_ISO),
    source: sourceSiteOf(CAFE_ID),
    trigger: RUN_TRIGGER,
    mode: 'detail',
    status: 'started',
    startedAt: OPEN_ISO,
    endedAt: null,
    code: null,
    listRows: 0, detailRequests: 0, bodyRows: 0, thinRows: 0,
    skippedSeen: 0, repeatedRows: 0, newUniqueThinRows: 0,
  }
  /**
   * 🔴 **기록을 남기지 못하면 외부 요청을 하지 않는다.**
   *    증거를 못 남기는 회차는 돌아도 관제가 볼 수 없다 — 조용한 실패가 다시 생긴다.
   */
  if (!appendRunRecord(runRecord)) {
    runRecord = null
    console.error('\n🛑 RECORD_WRITE_FAILED — 회차 기록을 남기지 못했다. 외부 요청 0으로 멈춘다.\n')
    process.exit(1)
  }

  /**
   * 🔴 **이미 본 글 목록** — 상세 요청 전에 거르고, 산출 뒤 신규를 세는 데 쓴다.
   *    한 번만 읽어 두 곳에서 같은 집합을 본다(두 벌이면 숫자가 갈린다).
   */
  /**
   * 🔴 **상세 조회 이력 원장** — thin 이 남지 않는 결과(drop·본문 실패)까지 기억한다.
   *    thin 만 보면 걸러진 글을 회차마다 다시 열게 된다.
   *    🔴 못 읽거나 손상됐으면 "중복 없음" 으로 보정하지 않고 **여기서 멈춘다.**
   */
  const ledger = readDetailLedger(GUARD_SOURCE)
  if (!ledger.ok) {
    fail(`상세 조회 원장을 신뢰할 수 없다 — ${ledger.reason}\n`
      + '   🔴 중복 없음으로 보정하지 않는다. 같은 글을 다시 열지 않기 위해 멈춘다.',
      'OTHER')
  }
  const ledgerEntries = ledger.ok ? ledger.entries : new Map()
  /**
   * 🔴 **원장 저장 실패는 회차 실패다** (2026-09-10).
   *
   *    남기지 못한 조회는 다음 회차가 또 연다. 같은 글에 두 번 요청하는 것을
   *    "조용히" 하지 않는다 — 여기서 멈추고 이후 상세 요청을 중단한다.
   */
  const recordDetail = (e: Parameters<typeof appendDetailLedger>[1]): void => {
    if (appendDetailLedger(GUARD_SOURCE, e)) return
    fail(`LEDGER_WRITE_FAILED — 상세 조회 이력을 남기지 못했다 (${e.articleId})\n`
      + '   🔴 남기지 못한 조회는 다음 회차가 또 연다. 이후 상세 요청을 중단한다.',
      'OTHER')
  }
  const seen = readSeenArticleIds(GUARD_SOURCE, [DATA_DIR, CANON_DATA_DIR])
  /**
   * 🔴 **다시 열지 않을 글** = thin 에 남은 글 ∪ 원장이 끝냈다고 말한 글.
   *    본문 실패는 재시도하되 `BODY_RETRY_MAX` 를 넘기면 포기한다(무한 반복 상한).
   */
  const doneIds = new Set<string>(seen)
  for (const [id, e] of ledgerEntries) {
    if (e.outcome === 'body_failed' && e.attempts < BODY_RETRY_MAX) continue
    doneIds.add(id)
  }

  /**
   * 🔴 **남은 예산이 회원 확인 · 목록 · 본문 1건도 안 되면 요청 0 으로 끝낸다.** 열어 놓고 중간에
   *    보호장치에 막히면 그 회차는 실패로 남고, 다음 바퀴의 목록 몫까지 먹는다.
   *    목록은 로그인 없는 창 장부라 그 장부에 1쪽이 남았는지도 본다.
   */
  {
    const left = Math.min(cafe!.dailyRequests - readGuard(GUARD_SOURCE, now).requestsToday,
      ACCOUNT_DAILY_REQUESTS - accountUsedToday(now))
    if (left < overheadPerCycle(cafe!) + memberExtra + 1) {
      console.log(`  ▸ 요청 0 — 남은 하루 예산 ${Math.max(0, left)}건이 이 바퀴 최소(회원 확인 · 목록 ${overheadPerCycle(cafe!) + memberExtra} + 본문 1)보다 적다`)
      return
    }
    if (!PLANNED_LANE.listOnAccount && budgetOf(readGuard(LIST_GUARD_SOURCE, now)).remaining < 1) {
      console.log(`  ▸ 요청 0 — 로그인 없는 창 하루 목록 상한(${budgetOf(readGuard(LIST_GUARD_SOURCE, now)).limit})을 다 썼다`)
      return
    }
  }

  // 🔴 세션 판정을 브라우저보다 **먼저** 한다. 우나어 세션 재사용은 파일이 실제로
  //    존재하므로, 존재 검사만 하면 통과해 버린다.
  /**
   * 🔴 **파일을 실제로 재어 넘긴다** (2026-09-10).
   *    존재만 보던 옛 판은 상대 경로·깨진 파일·느슨한 권한을 전부 통과시켰다.
   *    쿠키 값은 어디에도 담지 않는다 — 모양과 권한만 판정에 넘긴다.
   */
  const sessionStat = ((): { isFile: boolean; mode: number } | null => {
    if (sessionPath === null || sessionPath === '') return null
    try {
      const st = statSync(sessionPath)
      return { isFile: st.isFile(), mode: st.mode }
    } catch { return null }
  })()
  const sessionShape = ((): SessionShape | null => {
    if (sessionStat === null || !sessionStat.isFile) return null
    try { return judgeStorageStateShape(readFileSync(sessionPath!, 'utf-8')) } catch { return 'unreadable' }
  })()
  const sv = judgeSession({
    sessionPath,
    exists: sessionStat !== null,
    halted: existsSync(`${LOCK_PATH}.halted`),
    isFile: sessionStat?.isFile ?? false,
    mode: sessionStat?.mode ?? null,
    shape: sessionShape,
  })
  if (!sv.ok) {
    // 🔴 경로 없음과 인증 만료를 같은 코드로 뭉개지 않는다 — 조치가 다르다
    fail(`${sv.code} — ${sv.detail}`,
      sv.code === 'SESSION_FILE_MISSING' ? 'SESSION_FILE_MISSING' : 'OTHER')
  }
  /**
   * 🔴 **인증 쿠키를 브라우저 열기 전에 본다.** 이름과 만료 시각만 본다 —
   *    값은 어디에도 담지 않는다. 만료됐으면 자동 로그인하지 않고 멈춘다.
   */
  let authCookies: { name: string; expires?: number }[] = []
  const auth = ((): ReturnType<typeof judgeAuthCookies> => {
    try {
      const j = JSON.parse(readFileSync(sessionPath!, 'utf-8')) as {
        cookies?: { name: string; expires?: number }[]
      }
      // 🔴 이름과 만료 시각만 남긴다 — 값은 담지 않는다
      authCookies = (j.cookies ?? []).map((c) => ({ name: c.name, expires: c.expires }))
      return judgeAuthCookies(authCookies, Date.now())
    } catch { return { ok: false, code: 'AUTH_MISSING', reason: '세션을 읽지 못했다' } }
  })()
  console.log(`  인증   ${auth.ok ? '🟢' : '🔴'} ${auth.reason}`)
  if (!auth.ok) {
    // 🔴 멈추기 전에 알린다 — 10/3 오후 만료 4회 실패도 아무도 몰랐다
    await notifySessionAlert(auth.code, {
      severity: 'BLOCKED',
      title: '네이버 카페 수집 중단 — 로그인 세션 만료',
      reason: `${auth.reason} · ${cafe!.label} 회차부터 수집이 멈췄다`,
    })
    fail(`${auth.code} — ${auth.reason}\n   🔴 사람이 headed 로 재발급한다: ${SESSION_REISSUE_COMMAND}`,
      auth.code)
  }
  // 🔴 만료 예고 — 만료 전에 다시 발급하면 회차를 잃지 않는다
  const expiry = judgeSessionExpiry(authCookies, Date.now())
  if (expiry.warn && expiry.soonest !== null) {
    console.log(`  ⏳ 인증 쿠키 ${expiry.soonest.name} 가 ${expiry.soonest.daysLeft}일 뒤 만료된다 (${SESSION_EXPIRY_WARN_DAYS}일 안)`)
    await notifySessionAlert('SESSION_EXPIRY_SOON', {
      severity: 'WARN',
      title: `네이버 세션 만료 ${expiry.soonest.daysLeft}일 전`,
      reason: `${expiry.soonest.name} 만료 ${kstString(new Date(expiry.soonest.expiresAt))} KST — 만료되면 두 카페 수집이 멈춘다`,
    })
  }

  /**
   * 🔴 **원자적으로 잡는다.** TTL(30분) > 바퀴 마감(시작 + 12.5분 · `cycleDeadlineMs`) —
   *    짧으면 아직 도는 작업을 죽은 것으로 본다.
   *    `exists → stat → append` 방식은 셋 사이에 끼어들 틈이 있었다.
   */
  const lock = acquireLock(LOCK_PATH, now.getTime(), LOCK_MAX_AGE_MS)
  if (!lock.ok) {
    /**
     * 🔴 **일시적인 겹침과 남아 있는 죽은 락은 다른 사건이다** (2026-09-10 정정).
     *
     *    `HELD` 는 다음 회차에 저절로 풀린다. `STALE_HELD` 는 **저절로 풀리지 않는다** —
     *    자동 회수를 하지 않기로 했기 때문이다(그것이 두 회차를 동시에 들여보낸다).
     *    둘을 한 코드로 뭉개면 사람이 봐야 할 것이 "흔한 겹침" 에 묻힌다.
     */
    fail(`락이 잡혀 있다 — ${lock.reason}`,
      lock.kind === 'STALE_HELD' ? 'LOCK_STALE' : 'LOCK_BUSY')
  }
  else lockHandle = lock.handle

  // 🔴 실행 식별자를 여기서 못 박는다. 이 뒤의 모든 행이 같은 runId 를 갖는다.
  const listedAtIso = new Date().toISOString()
  // 🔴 회차 id 는 위에서 이미 못 박았다 — 기록과 산출물이 같은 id 를 쓴다
  const RUN_ID = runRecord!.runId
  const OUT_LIST = runOutputPath(CAFE_ID, RUN_ID, 'list')
  const OUT_DIR = dirname(OUT_LIST)

  console.log(`  🔴 실제 수집 · run ${RUN_ID}`)
  console.log(`     목록 ${OUT_LIST}\n`)
  const collected: CollectedCandidate[] = []
  /** 🔴 연 글의 고른 자리 표식(화제 레인 on 일 때만 채운다 · `src/lib/pick-lane.ts`) — 얇은 행에 그대로 싣는다 */
  const pickLaneById = new Map<string, PickLane>()
  /** 🔴 본문 칸의 사진 수 — 글 id 별(모르면 null). 분류 · 얇은 행이 같은 값을 받는다 */
  const imagesById = new Map<string, number | null>()
  const evidenceSalt = readEvidenceSalt(process.env)
  const evidence: VoiceEvidenceRow[] = []
  let evidenceSeen = 0
  let evidenceArticles = 0
  let browser: NaverBrowser | null = null
  let membershipStop: MembershipStop | null = null
  /**
   * 🔴 **본문 단계에서 막히면 읽은 글을 먼저 남기고 던진다**(12-14). 앞 판은 403 · 로그인 화면을 그 자리에서 던져
   *    이미 읽은 본문까지 버렸다. 멈추는 것은 같다 — 다음 요청을 보내지 않는다.
   */
  let detailStop: unknown = null
  /**
   * 🔴 **바퀴 마감으로 멈춘 회차**(S2 ⑤) — 열지 못한 고른 글 수. 막힘(`detailStop`)과 다른 변수다: 마감은 카페 넷이 나눠 쓰는
   *    정상 경로라 본문을 한 편이라도 읽었으면 정상 종료다(`deadlineStopFailed`). 남은 고른 글은 다음 바퀴가 다시 본다.
   */
  let deadlineLeft: number | null = null
  /** 🔴 세션 되쓰기 재료 — 브라우저를 닫기 전 계정 단계 쿠키(`accountCookies`). 쓰는 것은 회차가 정상으로 끝난 뒤 한 번(main 끝) */
  let freshAccountCookies: WebDriverCookie[] | null = null
  /** 🔴 바퀴 예산 — 실행기가 넘긴 바퀴 시작 시각 · 순번(없으면 손 실행) */
  const slot = cycleSlotOf(process.env)
  /** 🔴 **바퀴 마감 — 실행 시계는 이것 하나다**(S2 ⑤). 지나면 목록 · 본문을 새로 열지 않는다(손 실행은 지금 + 바퀴 예산) */
  const readUntilMs = cycleDeadlineMs({ nowMs: Date.now(), cycleStartedAtMs: slot.cycleStartedAtMs })

  try {
    // 🔴 의존성 실패도 terminal record 를 남긴다 (배포·설치 문제로 읽혀야 한다 — safaridriver 꺼짐 · 원격 자동화 꺼짐 · 다른 세션)
    // 🔴 답하지 않는 Safari 를 끄는 것은 바퀴 실행기가 띄운 정기 회차만이다 — 손 실행은 사람이 쓰는 Safari 일 수 있다
    browser = await launchSafari({
      log: (line) => console.log(line), quitStaleSafari: slot.cycleStartedAtMs === null ? undefined : quitSafari,
    }).catch((e: unknown) =>
      fail(`브라우저를 띄우지 못했다 — ${e instanceof Error ? e.message : String(e)}`, 'RUNTIME_DEPENDENCY'))
    /**
     * 🔴 **창 둘** — 목록은 로그인 없는 창, 회원 확인 · 본문은 계정 창.
     *    Safari 는 세션이 하나라 두 창이 쿠키 단계로 갈린다(`lib/safari-browser.mts`) — 창이 바뀔 때마다 단계를 맞춘다
     *    (로그인 없음 → 계정: 계정 쿠키를 넣고 확인 · 계정 → 로그인 없음: 쿠키를 지우고 확인 · 이동마다 계정 쿠키가 새지 않았는지 다시 본다).
     *    page 를 나눠 쓰지 않는다(`openLanePages`).
     */
    const { listPage, accountPage } = await openLanePages(browser, { sessionPath: sessionPath! })

    /**
     * ── ⓪ 카페 회원 확인 (2026-10-07) ──
     * 🔴 쿠키 만료일은 로그인 상태를 말해 주지 않는다 — 비밀번호 변경·회원 상태 변경은 만료일 전에도 세션을 끊는다.
     *    카페 홈을 **보호장치를 지나** 1회 연다(요청 예산·차단기·간격에 들어간다).
     *    회원이 아니거나 확인할 수 없으면 목록·상세를 열지 않는다 — 요청을 쓰지 않고 실패로 끝낸다.
     *    🔴 `daily` 카페는 그날 첫 회차(와 세션 · 가입 화면 실패 뒤)에만 연다(`needsMemberCheck`).
     *    🔴 로그인 없는 목록 **뒤**에 한다(목록 → 회원 확인 → 본문) — 목록이 막힌 회차는 계정 요청 0 이다.
     */
    const memberCheck = async (): Promise<void> => {
      if (memberPlan.check) {
        await open(accountPage, CAFE_HOME_URL(CAFE_ID), GUARD_SOURCE)
        await sleep(between(LIST_DWELL_MS, Math.random))
        const membership = judgeCafeMembership(await readPageText(accountPage))
        const stop = membershipFailureCode(membership)
        console.log(`  회원   ${stop === null ? '🟢 카페 회원' : `🔴 ${membership === 'nonMember' ? '회원 아님(카페 가입하기)' : '확인 불가'}`}`)
        if (stop !== null) throw new MembershipStop(stop, membership)
        markRun({ memberCheck: 'ok' })
      } else {
        console.log('  회원   ⏭ 오늘 이미 확인했다 — 요청 0 · 본문 감지기가 가입 화면을 지킨다')
        markRun({ memberCheck: 'skipped' })
      }
    }

    // ── ① 목록 — 로그인 없는 창. 막히면 그 회차만 계정 창 대체 길(`accountFallbackLaneOf`) ──
    // 🔴 쪽 규칙도 앞 목록에서 이어 받은 시각으로 본다(`withCarriedTime`) — 후보 판정과 같은 시각이어야 쪽을 일찍 멈추지 않는다
    const timingOf = (i: NaverListItem): ListRowTiming => withCarriedTime({
      sourceArticleId: i.sourceArticleId, sourcePinned: i.sourcePinned,
      sourcePostedAt: parsePostedLabel(i.sourcePostedLabel, new Date(listedAtIso)),
      sourcePostedDay: postedDayOfLabel(i.sourcePostedLabel, new Date(listedAtIso)),
    }, previousListFor(i.sourceMenuId))
    const phase = await runListPhase({
      cafe: cafe!, listPage, accountPage,
      navigate: open,
      readList: (page, pageNo, lane) => readList(page, CAFE_ID, pageNo, lane),
      timingOf, memberCheck,
      now: () => new Date(listedAtIso), pause: () => sleep(between(LIST_DWELL_MS, Math.random)),
      log: (line) => console.log(line), timedOut: () => Date.now() > readUntilMs,
    })
    const lane = phase.lane
    const items = phase.items
    markRun({ listFallback: phase.listFallback, listPages: phase.pagesRead })
    if (items.length === 0) {
      const d = diagnoseEmptyList(phase.probes)
      throw new Error(`목록이 비었다 [${d.code}] — ${d.detail}`)
    }

    // ── ② 고르기 ──
    // 🔴 목록을 **본** 시각과 상세를 여는 시각은 다르다 — time lag 조사가 그 차이를 쓴다.
    //    날짜만 보이는 줄이 앞 목록에 정확한 시각으로 있었으면 그 시각을 이어 받는다(`withCarriedTime` · 조건 11).
    //    🔴 목록 행 · 본문 행이 같은 `rowOf` 를 지난다 — 한쪽만 이어 받으면 후보와 얇은 행의 시각이 갈린다.
    const rowOf = (i: NaverListItem, body: string, capturedAtIso: string) =>
      withCarriedTime(buildCollected(CAFE_ID, i, body, capturedAtIso, listedAtIso), previousListFor(i.sourceMenuId))
    const rawRows = items.map((i) => rowOf(i, '', listedAtIso))

    // 🔴 크롤 중 새 글이 올라오면 같은 글이 두 페이지에 걸린다 (실측: 225건 중 1건) — 세기 전에 지운다
    const dedup = dedupeListRows(rawRows)
    if (dedup.duplicates > 0) {
      console.log(`  ♻️ 페이지 간 중복 ${dedup.duplicates}건 제거 (${dedup.duplicateIds.slice(0, 5).join(' · ')})`)
    }
    const listRows = dedup.rows
    writeJsonl(OUT_LIST, listRows)

    // 🔴 고정 글은 자동 상세 대상이 아니다(`judgeExcludeReason`). 목록 JSONL 에는 전부 남는다
    const eligible = listRows.filter((r) => r.sourceExcludeReason === null)
    const pinned = listRows.length - eligible.length
    /**
     * 🔴 **고르는 한 줄**(2026-12-12 A · `pickCandidateOf`) — 댓글 ≥1 · 쓴 지 N 안 · 고정 글 아님. 길(대체 포함)과 무관하게 하나다.
     *    후보 가운데 아직 안 연 글 수가 이 바퀴 몫의 상한이자 비율의 근거다. 댓글 0 인 글은 다음 바퀴에도 N 안이면 다시 본다.
     */
    const listedAtMs = Date.parse(listedAtIso)
    const orderAt = new Map<string, number>()
    for (const r of eligible) {
      const at = pickCandidateOf({
        sourceArticleId: r.sourceArticleId, sourcePinned: r.sourcePinned,
        sourcePostedAt: r.sourcePostedAt, sourcePostedDay: r.sourcePostedDay,
        commentCount: r.sourceCommentCountRead ? r.sourceCommentCount : null,
      }, listedAtMs)
      if (at !== null) orderAt.set(r.sourceArticleId, at)
    }
    const pool = eligible.filter((r) => orderAt.has(r.sourceArticleId))
    const outOfWindow = eligible.filter((r) => !inCandidateWindow(r, listedAtMs)).length
    const newCount = pool.filter((r) => !doneIds.has(r.sourceArticleId)).length
    const nowAt = new Date()
    const nowMinute = kstMinuteOf(nowAt)
    const used = readGuard(GUARD_SOURCE, nowAt).requestsToday
    /**
     * 🔴 **이 카페 몫**(S2 ①) — 이 바퀴 R(공개 자리 × k)에서 앞 카페가 연 만큼 뺀 남은 R 을 이 카페와 아직 안 돈 카페가
     *    고르게 나눈다. 손 실행(env 없음)은 지금 바퀴 R 을 전체 카페 수로 나눈다.
     */
    const cycleIdx = cycleIndexAt(kstMinuteOf(new Date(slot.cycleStartedAtMs ?? nowAt.getTime())))
    const readSlot = readQuotaSlotOf(process.env)
    const readLeft = readSlot?.readLeft ?? (cycleIdx === null ? 0 : cycleReadTarget(cycleIdx))
    const cafesLeft = 1 + (readSlot?.cafesAfter ?? COLLECT_SOURCES.map((s) => s.id))
      .filter((id) => id !== CAFE_ID && findSource(id) !== null).length
    const readShare = cafeReadShare({ readLeft, cafesLeft })
    const q = cycleDetailQuota({
      dailyLimit: cafe!.dailyRequests, usedToday: used,
      accountLimit: ACCOUNT_DAILY_REQUESTS, accountUsedToday: accountUsedToday(nowAt),
      cyclesAfter: cyclesAfterMinute(nowMinute), overheadPerCycle: overheadPerCycle(cafe!),
      newCount, readShare,
    })
    console.log(`  ▸ 바퀴 몫 ${q.quota}건 — ${q.reason} (남은 읽는 수 ${readLeft} ÷ 남은 카페 ${cafesLeft}${readSlot === null ? ' · 손 실행' : ''}`
      + ` · 오늘 사용 ${used}/${cafe!.dailyRequests} · 남은 바퀴 몫 ${q.reserve})`)

    const skippedSeen = eligible.filter((r) => doneIds.has(r.sourceArticleId)).length
    /**
     * 🔴 **화제 자리**(2026-12-24 · HOT-LANE PR-B · on 일 때만) — 몫은 바퀴가 정한다(🟣 P-1 · 실행기 env `SORAN_COLLECT_HOT_LEFT`).
     *    손 실행(env 없음)은 지금 바퀴 R 로 ⌈R × h⌉. 카페 안 몫 = min(남은 화제 몫, 화제 후보 수, 이 카페 몫) — 카페 몫 `q.quota` 안이라
     *    요청 수는 그대로다. 화제 순서는 `hot-lane-pick` 이 정하고 `planAutoFetch` 는 받은 순서대로 앞자리에 담을 뿐이다.
     */
    const hotMode = hotLaneModeOf(process.env)
    const hot = hotMode !== 'on' ? undefined : hotLanePlan({
      rows: pool.filter((r) => !doneIds.has(r.sourceArticleId)), nowMs: listedAtMs,
      hotLeft: hotLeftOf(process.env) ?? hotLaneQuota(readLeft), quota: q.quota,
    })
    const plan = planAutoFetch(
      pool.map((r) => ({
        sourceArticleId: r.sourceArticleId,
        flags: r.qualityFlags,
        // 🔴 게시 최신이 먼저 — 날짜만 알면 구간 가운데(`postedSpanOf`)
        postedOrderAt: new Date(orderAt.get(r.sourceArticleId)!).toISOString(),
        alreadyInVault: doneIds.has(r.sourceArticleId),
      })),
      { max: q.quota, hot },
    )
    markRun({ listRows: listRows.length, skippedSeen, candidateCount: newCount })
    if (hot !== undefined) {
      const hotSet = new Set(plan.hotPicked ?? [])
      for (const id of plan.picked) pickLaneById.set(id, hotSet.has(id) ? 'hot' : 'fresh')
      markRun({ hotDetailRequests: 0 })
      console.log(`  ▸ 화제 자리 ${hotSet.size}편 (몫 ${hot.max} · 화제 후보 ${hot.ids.length})`)
    }
    const skippedBy = (reason: string): number => plan.skipped.filter((x) => x.reason === reason).length
    console.log(`  ▸ 목록 ${listRows.length}건 → 고정 글 ${pinned} · 후보 창 밖 ${outOfWindow}`
      + ` · 창 안 댓글 0(못 읽음 포함) ${eligible.length - outOfWindow - pool.length}`
      + ` · 이미 연 글 ${skippedBy('ALREADY_IN_VAULT')}`
      + ` · 한자 제목 ${skippedBy('SKIP_FLAG')} · 몫 밖 ${skippedBy('OVER_MAX')} → 본문 ${plan.picked.length}건`
      + ` (후보 ${newCount}${lane.listOnAccount ? ' · 계정 창 대체 목록' : ''})`)
    if (plan.picked.length > 0) {
      const byId = new Map(pool.map((r) => [r.sourceArticleId, r]))
      console.log(`  ▸ 고른 글(순위 순) ${plan.picked.slice(0, 8).map((id) => {
        const r = byId.get(id)!
        const ageH = (listedAtMs - orderAt.get(id)!) / 3_600_000
        return `${id} 댓글 ${r.sourceCommentCount}/${ageH.toFixed(1)}h`
      }).join(' · ')}${plan.picked.length > 8 ? ' …' : ''}`)
    }

    /**
     * 🔴 **화제 레인 그림자**(2026-12-23 · 설계 3판 PR-A) — 위 고르기가 끝난 **뒤** 「화제 자리라면 골랐을 글」 을 한 줄 남긴다.
     *    `plan` 은 읽기만 한다 — 고른 글 · 요청 수 · 회차 기록이 그대로다(`hot-lane-pick-check` 동등성 500벌).
     *    이미 연 글 · 자동 제외 플래그는 지금 고르기가 뺀 그대로 뺀다. 출처 열쇠는 내부 키(`CAFE_ID`) — 제목 · 본문 조각은 싣지 않는다.
     *    on 에서도 같은 모양으로 남긴다(`mode: 'on'` · H 는 카페 몫 기준 근사 — 실제로 연 화제 수는 회차 기록 `hotDetailRequests`).
     *    🔴 쓰기 실패는 수집을 멈추지 않는다(stderr 한 줄).
     */
    if (hotMode !== 'off') {
      try {
        const blocked = new Set(plan.skipped.filter((x) => x.reason !== 'OVER_MAX').map((x) => x.sourceArticleId))
        const line = hotLaneShadowLine({
          sourceKey: CAFE_ID, rows: pool.filter((r) => !blocked.has(r.sourceArticleId)),
          listedAtMs, R: q.quota, picked: plan.picked, mode: hotMode,
        })
        mkdirSync(DATA_DIR, { recursive: true })
        appendFileSync(join(DATA_DIR, hotLaneShadowFileName(listedAtMs)), `${JSON.stringify(line)}\n`)
      } catch (e) {
        console.error(`  ⚠️ 화제 그림자 기록 실패(수집은 계속) — ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    // ── ③ 상세 ──
    let detailRequests = 0
    let hotDetailRequests = 0
    /** 🔴 **연 것과 읽은 것은 다르다** — 셀렉터가 터지면 열어도 0 이다 */
    let bodyRows = 0
    const known = new Map(items.map((i) => [i.sourceArticleId, i]))
    /**
     * 🔴 **읽기 리듬**(12-14) — 열기 전 짧은 틈(2~6초) → 화면이 그려질 틈(1.5~3초) → 읽기 → 글 길이만큼 머묾.
     *    머묾은 이 카페 몫의 바퀴 예산 안에서만 늘린다(`cafeDeadlineMs` · `fitDwellMs`). 마지막 글 뒤에는 머물지 않는다.
     */
    const deadlineMs = cafeDeadlineMs({ nowMs: Date.now(), ...slot })
    console.log(`  ▸ 읽기 예산 — 이 카페 ${Math.round((deadlineMs - Date.now()) / 1000)}초`
      + `${slot.cycleStartedAtMs === null ? ' (손 실행 · 바퀴 예산 전부)' : ` (바퀴 ${slot.cafeIndex + 1}/${slot.cafeCount}번째)`}`)
    /**
     * 🔴 **본문이 연달아 비면 그 카페를 멈춘다**(12-14 · 2편). Safari 는 응답 코드가 없어 화면 판정이 놓친 막힘이 빈 본문으로 온다.
     *    앞 판은 빈 본문을 회차 끝에 한 번 판정해 막힌 날에도 끝까지 두드렸다(12-12 요청 176 · 본문 59).
     */
    let emptyInRow = 0
    for (const [idx, id] of plan.picked.entries()) {
      if (Date.now() > readUntilMs) {
        // 🔴 바퀴 마감 — 새 글을 열지 않는다. 읽은 글은 아래에서 남긴다(남은 고른 글은 원장에 없어 다음 바퀴가 다시 본다)
        deadlineLeft = plan.picked.length - idx
        markRun({ deadlineLeft })
        console.log(`  ⏱ 바퀴 마감 — 상세 요청을 멈춘다(읽은 ${bodyRows}편은 남긴다 · 남은 ${deadlineLeft}편은 다음 바퀴)`)
        break
      }
      await sleep(between(OPEN_GAP_MS, Math.random))
      // 🔴 상세를 **실제로 연 횟수**를 센다 — 화제 자리로 연 글은 따로도 센다(실행기가 남은 화제 몫을 줄인다)
      detailRequests += 1
      markRun({ detailRequests })
      if (pickLaneById.get(id) === 'hot') {
        hotDetailRequests += 1
        markRun({ hotDetailRequests })
      }
      try {
        await open(accountPage, ARTICLE_URL(CAFE_ID, id), GUARD_SOURCE)
      } catch (e) {
        // 🔴 막힘(403 · 429 · 보호조치) · 로그인 화면 — 다음 요청을 보내지 않는다. 읽은 글은 아래에서 남긴 뒤 던진다
        if (e instanceof GuardedNavigationError || e instanceof LoginWallStop || e instanceof AccountProtectionStop) {
          detailStop = e
          console.log(`  🛑 ${id} — ${e.message.slice(0, 160)} · 상세 요청을 멈춘다(읽은 ${bodyRows}편은 남긴다)`)
          break
        }
        throw e
      }
      await sleep(between([1_500, 3_000], Math.random))
      const read = await readArticleBody(accountPage)
      const body = read.body
      if (!body) {
        emptyInRow += 1
        // 🔴 본문 실패도 조회는 끝났다 — 재시도 횟수 · 사유와 함께 남긴다
        recordDetail({
          articleId: id, outcome: 'body_failed', at: new Date().toISOString(),
          runId: RUN_ID, attempts: (ledgerEntries.get(id)?.attempts ?? 0) + 1,
          reasons: [read.errors.length > 0 ? 'BODY_SELECTOR_ERROR' : 'BODY_EMPTY'],
        })
        console.log(
          read.errors.length
            ? `  ⚠️ ${id} — 본문 셀렉터가 터졌다(건너뛴다): ${read.errors[0]}`
            : `  ⚠️ ${id} — 본문이 비었다. 셀렉터가 안 맞거나 접근이 막혔다(건너뛴다)`,
        )
        if (emptyInRow >= EMPTY_BODY_STOP) {
          console.log(`  🛑 본문이 ${emptyInRow}편 연달아 비었다 — ${cafe!.label} 상세 요청을 이 회차에서 멈춘다`)
          break
        }
        continue
      }
      emptyInRow = 0
      /**
       * 🔴 **가입 안내는 본문이 아니다** (2026-10-04~07 실측).
       *    회원 세션이면 회원 전용 글도 열린다 — 하나라도 안내가 나오면 세션이 회원이 아니다.
       *    다음 글도 같으니 요청을 더 쓰지 않고 멈춘다. 원장에는 남기지 않는다 —
       *    회원 세션으로 바뀐 뒤 다음 회차가 이 글을 다시 연다.
       */
      if (isMemberGateText(body)) {
        memberGateId = id
        console.log(`  🛑 ${id} — 본문 대신 카페 가입 안내가 나왔다. 이 세션은 ${cafe!.label} 회원이 아니다 — 상세 요청을 멈춘다`)
        break
      }
      const row = rowOf(known.get(id)!, body, new Date().toISOString())
      assertNaverCandidate(row)
      bodyRows += 1
      markRun({ bodyRows })
      /**
       * 🔴 **여기서 `kept` 를 확정하지 않는다** (2026-09-10 정정).
       *    본문을 읽었을 뿐 아직 분류도 저장도 하지 않았다. 여기서 적으면 thin 저장이 실패했을 때
       *    **원장에는 있고 산출물은 없는** 영구 유실이 된다. 분류 뒤(`dropped`)와 저장 뒤(`kept`)에 나눠 적는다.
       */
      collected.push(row)
      imagesById.set(id, read.imageCount)
      if (evidenceSalt.ok) {
        const readComments = await readArticleComments(accountPage)
        const captured = captureVoiceEvidence({
          source: sourceSiteOf(CAFE_ID), articleId: id, comments: readComments.comments,
          runId: RUN_ID, now: new Date(),
        }, evidenceSalt)
        evidenceSeen += captured.seen
        if (captured.rows.length > 0) evidenceArticles += 1
        evidence.push(...captured.rows)
        if (readComments.errors.length > 0) {
          console.log(`  ⚠️ ${id} — 댓글 셀렉터 오류(말투 근거 0): ${readComments.errors[0]}`)
        }
        console.log(`  💬 ${id} — 댓글 읽음 ${captured.seen} / 목록 ${row.sourceCommentCount} · 남김 ${captured.rows.length}`
          + `${captured.seen === 0 && row.sourceCommentCount > 0 ? ' · 🔴 셀렉터 0건' : ''}`)
      }
      const chars = [...body].length
      const remaining = plan.picked.length - idx - 1
      const dwell = remaining === 0 ? 0
        : fitDwellMs(readDwellMs(chars, Math.random), { nowMs: Date.now(), deadlineMs, remaining })
      console.log(`  ✅ ${id} · ${chars}자 · 댓글 ${row.sourceCommentCount}${dwell > 0 ? ` · 머묾 ${Math.round(dwell / 1000)}초` : ''}`)
      if (dwell > 0) await sleep(dwell)
    }
  } catch (e) {
    // 🔴 회원 확인 실패만 여기서 잡는다 — 나머지 예외는 그대로 바깥(main().catch)으로 간다
    if (!(e instanceof MembershipStop)) throw e
    membershipStop = e
  } finally {
    /**
     * 🔴 **브라우저만 닫는다. 락은 여기서 풀지 않는다** (2026-09-10 정정).
     *
     *    앞선 판은 여기서 락을 놓았다. 그런데 분류·thin 저장·원장 확정은
     *    **이 뒤에** 온다 — 그 사이에 B 가 락을 얻으면
     *    A 가 이미 읽은 글을 **다시 상세 조회한다.**
     *    요청은 두 배로 나가고 원장에는 한 번만 남는다.
     *
     *    락은 최외곽(`main().then/catch`·`fail()`)에서 **결과가 확정된 뒤**
     *    정확히 한 번 풀린다(`releaseOwnLock` 이 `lockHandle` 을 먼저 비운다).
     *    🔴 세션 되쓰기 재료는 닫기 전에 읽기만 한다 — 쓰는 것은 정상 종료가 확정된 뒤(main 끝 `writeBackSession`).
     */
    if (browser) {
      freshAccountCookies = await browser.accountCookies().catch(() => null)
      await browser.close().catch(() => {})
    }
  }

  // 🔴 회원이 아니거나 확인할 수 없었다 — 목록·상세를 열지 않았다(상세 요청 0)
  if (membershipStop !== null) {
    await endWithSessionFailure(membershipStop.code, `카페 홈 판정 ${membershipStop.seen} · 상세 요청 0`)
  }

  if (collected.length > 0) {
    // 🔴 **얇은 행에 전문을 쓰지 않는다.** 메모리에서 곧바로 얇은 행을 만든다.
    //    crash 나 부분 실패로 중간에 죽어도 날것 전문 파일은 애초에 생기지 않는다 —
    //    수집 루프는 메모리에만 쌓고, 파일 write 는 이 아래 한 자리뿐이기 때문이다.
    //    (quality-v35) 마스킹본 전문은 얇은 행 저장 뒤 작업 본문(별도 폴더 · 수집 뒤 6시간)으로만 남는다.
    const thinRows: Record<string, unknown>[] = []
    /**
     * 🔴 **작업 본문** (quality-v35) — 얇은 행이 된 글의 `masked`(공지 줄 걷기 → `maskSensitive` 뒤)만 담는다.
     *    전문을 얇은 행에 넣지 않는다 — 별도 폴더 · 수집 뒤 6시간 · 초안 입력 전용(`working-source.mts`).
     */
    const workingRows: WorkingSourceRow[] = []
    let droppedThin = 0
    /** 버린 사유별 건수 — 사유 없이 사라지는 글을 만들지 않는다 */
    const dropReasons = new Map<string, number>()
    /**
     * 🔴 **카페 공지 줄을 먼저 걷는다** (12-03 · 모든 카페) — 이 회차에 읽은 이 카페의 본문 가운데 30% 이상 ·
     *    두 편 이상에 똑같이 나온 줄(`cafe-notice-lines`). 자르기 · 마스킹 · 분류 전에 걷어야 앞 글자를 공지가 차지하지 않는다.
     *    로그에는 수만 남긴다 — 줄 글자는 남기지 않는다.
     *    🔴 12-05: 두 회차에서 회차 규칙으로 걸린 줄의 해시(`cafe-notice-lines-<cafe>.json` · 글자 0)도 공지로 본다 — 소금이 있을 때만.
     */
    const noticeBookPath = join(DATA_DIR, `cafe-notice-lines-${CAFE_ID}.json`)
    const noticeBook = ((): NoticeHashBook | null => {
      try { return parseNoticeBook(JSON.parse(readFileSync(noticeBookPath, 'utf-8'))) } catch { return null }
    })()
    const noticeStrip = stripCafeNoticeLinesWithBook(
      collected.map((r) => ({ id: String(r.sourceArticleId ?? ''), body: String(r.rawBody ?? '') })),
      noticeBook, { salt: evidenceSalt.ok ? evidenceSalt.salt : null, runId: RUN_ID, now: new Date() },
    )
    if (noticeStrip.book !== null) {
      try { writeJsonAtomic(noticeBookPath, noticeStrip.book) } catch (e) {
        console.log(`  ⚠️ 공지 줄 해시 장부를 쓰지 못했다 — 다음 회차는 배운 해시 없이 돈다 (${e instanceof Error ? e.message : String(e)})`)
      }
    }
    console.log(`  ▸ 카페 공지 줄 ${noticeStrip.noticeLineKinds}종 · 지운 줄 ${noticeStrip.removedLines}개(배운 해시로 ${noticeStrip.removedByHash}) (본문 ${collected.length}편 기준)`
      + `${noticeStrip.book === null ? ' · 해시 장부 꺼짐(소금 없음)' : ` · 해시 장부 ${noticeStrip.book.entries.length}줄`}`)
    for (const [at, r] of collected.entries()) {
      const masked = maskSensitive(noticeStrip.bodies[at] ?? '')
      const imageCount = imagesById.get(String(r.sourceArticleId ?? '')) ?? null
      const v = classifyDetail({
        // 🔴 사진 수는 본문 칸에서 센 값이다(앞판 0 고정) — 모르면 0 이 아니라 "센 사진 없음" 으로만 분류에 넘긴다
        title: String(r.originalTitle ?? ''), body: masked, comments: [], imageCount: imageCount ?? 0,
        boardName: String(r.sourceBoardName ?? '') || '자유게시판',
        qualityFlags: Array.isArray(r.qualityFlags) ? r.qualityFlags.map(String) : [],
        access: 'ok',
      })
      const axis = String(v.axis)
      const safetyVerdict = String(v.safety.verdict)
      // 🔴 drop · hardExclude 는 얇은 사본조차 만들지 않는다 — 판정이 낸 사유는 원장에 남긴다
      const keep = keepAfterClassify({ axis, safetyVerdict })
      if (!keep.keep) {
        droppedThin += 1
        const reasons = [keep.code ?? 'DROP', ...safetyReasonCodes(v.safety.reasons)]
        for (const code of reasons.slice(1)) dropReasons.set(code, (dropReasons.get(code) ?? 0) + 1)
        /**
         * 🔴 **걸러진 글도 조회는 끝났다.** 여기 남기지 않으면 thin 이 없으므로
         *    다음 회차가 같은 글을 다시 연다 — 요청은 쓰이고 산출은 0 이다.
         */
        const dropId = String(r.sourceArticleId ?? '')
        if (dropId !== '') {
          recordDetail({
            articleId: dropId, outcome: 'dropped', at: new Date().toISOString(),
            runId: RUN_ID, attempts: (ledgerEntries.get(dropId)?.attempts ?? 0) + 1, reasons,
          })
        }
        continue
      }
      /**
       * 🔴 **정본 조립 함수를 부른다** (2026-09-17 보정).
       *
       *    앞판은 여기서 `toThinRow` 를 직접 불렀고 `times` 를 넘기지 않았다.
       *    얇은 변환기(`micro-seed-navercafe-thin.mts`)에만 배선이 있어서,
       *    **운영 수집 경로의 세 시각이 통째로 비어 나갔다.**
       *    이제 두 경로가 같은 함수를 쓰고, fixture 가 그 함수를 직접 시험한다.
       */
      const row = thinRowFromCollected({
        collected: r,
        maskedBody: masked, bodyHeadChars: BODY_HEAD_CHARS, imageCount,
        // 🔴 고른 자리 표식 — 화제 레인 on 일 때만 있다(없으면 칸을 만들지 않는다)
        pickLane: pickLaneById.get(String(r.sourceArticleId ?? '')),
        // 🔴 정본 code 만 — `String(사유 객체)` 는 "[object Object]" 였다(2026-10-10)
        axis, safetyVerdict, safetyReasons: safetyReasonCodes(v.safety.reasons),
        reason: String(v.reason), runId: RUN_ID, fetchedAt: new Date().toISOString(),
      }) as unknown as Record<string, unknown>
      const bad = violatesStorage(row, BODY_HEAD_CHARS)
      if (bad.length > 0) throw new Error(`저장 계약 위반: ${bad.join(' · ')}`)
      thinRows.push(row)
      workingRows.push({
        sourceSite: String(row.sourceSite ?? ''), sourceArticleId: String(row.sourceArticleId ?? ''),
        capturedAt: String(row.sourceCapturedAt ?? ''), body: masked,
      })
    }
    const thinPath = outPathOf(OUT_DIR, CAFE_ID, RUN_ID)
    /**
     * 🔴 **저장이 끝난 뒤에만 `kept` 를 확정한다.**
     *    저장이 실패하면 원장에 아무것도 남지 않고, 다음 회차가 그 글을 다시 연다 —
     *    되찾을 수 있는 상태로 남기는 것이 영구 유실보다 낫다.
     */
    /**
     * 🔴 복구 원천 provenance는 thin 저장보다 먼저 남긴다. 상세 조회 뒤 intent가 취소되거나
     * 마감돼도 이미 본 원천을 다음 자연 회차의 새 기회로 다시 세면 안 된다. 이후 저장이
     * 실패해 hash만 남는 과소 계상은, 영수증 없이 중복 계상하는 것보다 안전하다.
     */
    const recoveryIntent = validateStageRecoveryReceiptIdentityEnv(process.env)
    if (recoveryIntent !== null) {
      const hashes = thinRows.flatMap((row) => {
        const site = typeof row.sourceSite === 'string' ? row.sourceSite : null
        const id = typeof row.sourceArticleId === 'string' ? row.sourceArticleId : null
        return site === null || id === null ? [] : [articleIdHashOf(site, id)]
      })
      writeStageRecoverySourceReceipt({
        kstDate: recoveryIntent.kstDate,
        nonce: recoveryIntent.nonce,
        runId: RUN_ID,
        sourceHashes: hashes,
        now: new Date(),
      })
    }
    writeJsonl(thinPath, thinRows)
    if (!existsSync(thinPath)) {
      fail(`THIN_WRITE_FAILED — 산출물을 저장하지 못했다 (${thinPath})\n`
        + '   🔴 kept 를 확정하지 않았다. 다음 회차가 그 글을 다시 연다.', 'OTHER')
    }
    /**
     * 🔴 **얇은 행 저장이 끝난 뒤에 작업 본문을 쓴다** (quality-v35). 실패해도 회차는 그대로다 —
     *    작업 본문이 없으면 초안은 지금 길(저장된 머리)로 간다.
     */
    try {
      const w = writeWorkingSource(workingRows, { cafeId: CAFE_ID, runId: RUN_ID }, { dataDir: DATA_DIR })
      console.log(`  작업 본문 ${w.rows}행${w.path === null ? '' : ` → ${w.path}`} (마스킹본 · 수집 뒤 6시간 · 초안 입력 전용)`)
    } catch (e) {
      console.log(`  ⚠️ 작업 본문을 쓰지 못했다 — ${e instanceof Error ? e.message : String(e)} (초안은 저장된 머리로 간다)`)
    }
    if (evidenceSalt.ok) {
      const keptIds = new Set(thinRows.map((r) => String(r.sourceArticleId ?? r.id ?? '')))
      const keptEvidence = evidence.filter((row) => keptIds.has(row.articleId))
      const broken = keptEvidence.filter((row) => evidenceRowProblems(row).length > 0).length
      if (broken > 0) {
        console.log(`  🔴 말투 근거 계약 위반 ${broken}행 — 이 회차의 말투 근거 저장 0`)
      } else if (keptEvidence.length > 0) {
        const evidencePath = voiceEvidencePathOf(voiceEvidenceDataDir(), CAFE_ID, RUN_ID)
        writeSecureJsonl(evidencePath, keptEvidence)
        console.log(`  말투 근거 ${keptEvidence.length}행 (댓글 ${evidenceSeen}건 · 글 ${evidenceArticles}건) → ${evidencePath}`)
      } else {
        console.log(`  말투 근거 0행 (댓글 ${evidenceSeen}건 읽음)`)
      }
    }
    for (const r of thinRows) {
      const keptId = typeof r.id === 'string' ? r.id
        : typeof r.sourceArticleId === 'string' ? r.sourceArticleId : ''
      if (keptId === '') continue
      recordDetail({
        articleId: keptId, outcome: 'kept', at: new Date().toISOString(),
        runId: RUN_ID, attempts: (ledgerEntries.get(keptId)?.attempts ?? 0) + 1,
      })
    }
    /**
     * 🔴 **공급은 신규 고유 행이다.**
     *    같은 글을 네 회차가 반복해 담으면 `thinRows` 합은 4 지만 공급은 1 건이다.
     *    관측 처리량은 이 값으로 센다.
     */
    const newUnique = thinRows.filter((r) => {
      const id = typeof r.id === 'string' ? r.id
        : typeof r.sourceArticleId === 'string' ? r.sourceArticleId : ''
      return id !== '' && !doneIds.has(id)
    }).length
    const repeated = thinRows.length - newUnique
    markRun({ thinRows: thinRows.length, newUniqueThinRows: newUnique, repeatedRows: repeated })
    console.log(`  신규 고유 ${newUnique}행 · 반복 ${repeated}행 (🔴 공급은 신규 고유 행이다)`)
    console.log(`\n  → ${thinPath} (${thinRows.length}건 · run ${RUN_ID})`)
    console.log(`  🔴 보관은 마스킹 후 앞 ${BODY_HEAD_CHARS}자 — 작업 본문은 수집 뒤 6시간만 따로 둔다`)
    if (droppedThin > 0) {
      console.log(`  ▸ 버림 ${droppedThin}건 — 얇은 사본도 만들지 않았다 · 사유 ${[...dropReasons].map(([c, n]) => `${c} ${n}`).join(' · ')}`)
    }
    console.log(`  다음: 공급 처리(supply-process)가 이 파일을 읽는다 (${kstString(now)} KST)\n`)
  }

  /**
   * 🔴 **연 것과 읽은 것은 다르다 — 종료 판정 하나** (`judgeCollectTerminal`).
   *    · 가입 안내를 만났으면 MEMBER_GATE (10/4~10/7 실측 — 3일 넘게 ok 였다)
   *    · 상세를 열었는데 본문 0건이면 BODY_EMPTY (10/7 15:30 실측 — 로그아웃 세션, 상세 16 · 본문 0 이 ok 였다)
   *    안내 앞에서 읽은 본문은 위에서 그대로 남겼다. 본문 실패 글은 `body_failed` 로 남아 다음 회차가 다시 연다.
   *    🔴 본문 단계에서 막혔으면(403 · 429 · 보호조치 · 로그인 화면) 읽은 글을 남긴 **뒤** 그 사유로 끝낸다 — 빈 본문 판정보다 앞이다.
   */
  if (detailStop !== null) throw detailStop
  // 🔴 마감에 걸렸는데 본문을 한 편도 못 읽었으면 실패다 — 한 편도 못 읽은 바퀴를 조용히 넘기지 않는다
  if (deadlineStopFailed({ deadlineLeft, bodyRows: runRecord?.bodyRows ?? 0 })) {
    throw new CycleDeadlineStop(`실행 timeout — 바퀴 마감을 넘겼다(본문 0편 · 남은 ${deadlineLeft ?? 0}편은 다음 바퀴)`)
  }
  const terminal = judgeCollectTerminal({
    memberGateId,
    detailRequests: runRecord?.detailRequests ?? 0,
    bodyRows: runRecord?.bodyRows ?? 0,
  })
  if (terminal !== null) {
    await endWithSessionFailure(terminal, terminal === 'MEMBER_GATE'
      ? `글 ${memberGateId} 에서 본문 대신 가입 안내`
      : `상세 ${runRecord?.detailRequests ?? 0}건 · 본문 0건`)
  }
  /**
   * 🔴 **세션 정본 되쓰기**(S2 ④ · 2026-12-15) — 여기 닿은 회차만 쓴다: 회원 확인 실패 · 가입 안내 · 본문 0 · 본문 단계 막힘 ·
   *    본문 0편 바퀴 마감 · 예외는 위에서 이미 끝났다(본문을 읽고 마감에 멈춘 회차는 정상 종료라 여기 닿는다). 계정 단계 쿠키만(`accountCookies`) · (이름 · 도메인 · 경로)로 합친다.
   *    검사 3칸(모양 · 인증 쿠키 · 만료 안 당김) 중 하나라도 실패하면 정본은 그대로다. 되쓰기 실패가 회차 결과를 바꾸지 않는다.
   */
  if (freshAccountCookies !== null && sessionPath !== null) {
    try {
      const w = writeBackSession(sessionPath, freshAccountCookies, new Date())
      console.log(`  세션 되쓰기 ${w.written ? '🟢 했다' : '⏭ 안 했다'} — ${w.reason} (값 미출력)`)
    } catch (e) {
      console.log(`  ⚠️ 세션 되쓰기 실패 — ${e instanceof Error ? e.message : String(e)} (정본은 rename 전 바이트 그대로 · 회차는 계속)`)
    }
  }
  /**
   * 🔴 하루 지난 세션 되쓰기 사본을 지운다(S2 ④ · 자격증명 사본을 오래 두지 않는다) — **로그인 상태로 본문을 1편 이상 읽은 회차만**
   *    (`sessionBackupPurgeAllowed` · 12-16 판정 결함 6). 실패 회차는 위에서 이미 끝났고 여기 닿지 않는다 — 깨진 세션으로 하루가 지나도
   *    되돌릴 사본이 남는다. 되쓰기 뒤라 방금 쓴 사본은 하루 안이라 남는다. 실패는 로그 한 줄 — 회차를 막지 않는다.
   */
  if (sessionPath !== null && sessionPath !== ''
    && sessionBackupPurgeAllowed({ loggedIn: freshAccountCookies !== null, bodyRows: runRecord?.bodyRows ?? 0 })) {
    try {
      if (purgeSessionBackup(sessionPath, new Date()) === 'removed') console.log('  세션 되쓰기 사본 정리 — 하루 지난 사본을 지웠다')
    } catch (e) {
      console.log(`  ⚠️ 세션 되쓰기 사본 정리 실패 — ${e instanceof Error ? e.message : String(e)} (회차는 계속)`)
    }
  }
}

/**
 * 🔴 **요청 하나 = 보호장치 하나 + 로그인 화면 확인.** 글 대신 네이버 로그인 화면(nid.naver.com)으로
 *    넘어가면 그 뒤 요청은 전부 같은 화면이다 — 계정 창이면 차단으로 기록하고 멈춘다.
 *    로그인 없는 창이면 목록 단계가 그 회차만 계정 창 대체 길로 돈다(`runListPhase`). 수집기의 이동은 전부 이 하나를 지난다.
 *
 * 🔴 **Safari 는 응답 코드를 주지 않는다**(12-14) — `page.goto` 가 화면을 읽어 403 · 429 꼴이면 그 숫자를 돌려주고
 *    (`inferPageBlock` · `navigationResponseOf`), 보호장치가 Chrome 때와 같이 차단기에 센다.
 *    보호조치 화면이면 그 카페 차단기는 이미 열렸고, 여기서 **모든 카페**의 403 차단기를 함께 연다 — 계정이 멈춘 것이다.
 *    403 차단기는 이제 40분 뒤 한 편으로 스스로 시험한다(`BREAKER.FORBIDDEN` · 사람 해제 불필요).
 */
const open = async (page: NaverPage, url: string, source: GuardSourceId): Promise<void> => {
  try {
    await guardedNavigate({ url, source, now: () => new Date(), goto: (u) => page.goto(u) })
  } catch (e) {
    if (e instanceof GuardedNavigationError && e.phase === 'response' && page.lastBlock() === 'protection') {
      const at = new Date()
      for (const s of COLLECT_SOURCES) {
        if (sourceIdOf(s.id) !== source) await settleRequest(sourceIdOf(s.id), at, { ok: false, cls: 'FORBIDDEN' })
      }
      throw new AccountProtectionStop(url)
    }
    throw e
  }
  if (isLoginWallUrl(page.url())) throw new LoginWallStop(url)
}

/**
 * 🔴 **목록 꼴 확인(`--list-probe`)** — 배포 전 호스트에서 로그인 없는 창 목록이 실제로 어떻게 보이는지 본다.
 *    · 창은 storageState 없는 context 하나뿐이다(`openAnonymousPage`) — 세션 파일을 읽지도 넘기지도 않는다
 *    · 요청은 목록 쪽뿐이다 — 회원 확인 · 본문 · 댓글 요청 0. 로그인 없는 창 장부(`navercafe-list:<cafe>`)에만 센다
 *    · 🔴 파일을 쓰지 않는다 — 목록 파일을 남기면 다음 정기 회차의 앞 목록(`readPreviousList`)이 바뀐다. 회차 기록도 남기지 않는다
 *    · 쪽 수는 2쪽(표의 상한이 더 작으면 그만큼) — 하루 목록 상한(13 × 쪽 상한)의 여유 안이다. 글 제목 · 닉네임은 출력하지 않는다(꼴 · 수만)
 */
async function listProbe(): Promise<void> {
  const lane = laneOf(cafe!)
  // 🔴 쪽 수는 표의 상한까지만이다 — 원천 줄 밖의 쪽 · 게시판 인자를 받지 않는다(수집기 계약)
  const maxPages = Math.min(2, lane.maxListPages)
  const lock = acquireLock(LOCK_PATH, Date.now(), LOCK_MAX_AGE_MS)
  if (!lock.ok) {
    console.error(`\n🛑 락이 잡혀 있다 — ${lock.reason} (정기 회차가 도는 중이면 끝난 뒤 다시)\n`)
    process.exit(1)
  }
  lockHandle = lock.handle
  /**
   * 🔴 실패해도 Slack 세션 알림 · 회차 기록을 남기지 않는다 — 수집기 catch 로 던지지 않는다.
   *    알림은 하루 한 번 키라, 확인 실행이 보내면 그날 정기 회차의 진짜 차단 알림이 묻힌다.
   */
  const browser = await (async () => {
    try {
      return await launchSafari({ log: (line) => console.log(line) })
    } catch (e) {
      console.error(`\n🛑 목록 꼴 확인 — 브라우저를 못 띄웠다: ${e instanceof Error ? e.message : String(e)}\n`)
      process.exitCode = 1
      return null
    }
  })()
  if (browser === null) return
  const listedAt = new Date()
  try {
    const page = await openAnonymousPage(browser)
    console.log(`  🔎 목록 꼴 확인 — 로그인 없는 창 · ${LIST_GUARD_SOURCE} · 1~${maxPages}쪽 · 계정 요청 0 · 본문 0`
      + ` · 목록 파일 · 회차 기록 · 알림 0 (보호장치 장부 ${LIST_GUARD_SOURCE} 에 쪽마다 1건이 더해진다)`)
    const items: NaverListItem[] = []
    for (let p = 1; p <= maxPages; p += 1) {
      if (p > 1) await sleep(between(LIST_DWELL_MS, Math.random))
      const url = boardListUrl({ cafeNo: cafe!.cafeNo, menuId: lane.menuId, pageSize: lane.pageSize }, p)
      try {
        await open(page, url, LIST_GUARD_SOURCE)
      } catch (e) {
        if (!(e instanceof LoginWallStop)) throw e
        console.log(`  ${p}p 🔴 로그인 화면으로 넘어갔다 — 이 카페는 로그인 없는 목록을 못 읽는다(배포하면 회차마다 계정 창 대체 목록 1쪽으로 읽는다)`)
        process.exitCode = 1
        return
      }
      await sleep(between(LIST_DWELL_MS, Math.random))
      const read = await readList(page, CAFE_ID, p, lane)
      items.push(...read.items)
      const regular = read.items.filter((i) => !i.sourcePinned)
      const labels = read.items.map((i) => i.sourcePostedLabel ?? '')
      const hm = labels.filter((l) => /^\d{1,2}:\d{2}$/.test(l.trim())).length
      const day = read.items.filter((i) => postedDayOfLabel(i.sourcePostedLabel, listedAt) !== null).length
      console.log(`  ${p}p 줄 ${read.items.length} · 고정 ${read.items.length - regular.length}`
        + ` · 시각 라벨 HH:MM ${hm} · 날짜만 ${day} · 그 밖 ${labels.length - hm - day}`
        + ` · 조회 칸 ${read.items.filter((i) => i.sourceViewCount !== null).length}`
        + ` · 댓글 칸(행 찾음) ${read.items.filter((i) => i.sourceCommentCountRead).length}`
        + ` · 라벨 예 ${[...new Set(labels.map((l) => l.replace(/\d/g, '9')))].slice(0, 4).join(' | ')}`)
      if (read.items.length === 0) for (const line of summarizeProbes(read.probes)) console.log(`     · ${line}`)
    }
    // 🔴 정기 회차와 같은 앞 목록 · 같은 이어 받기로 센다 — 확인 실행의 후보 수가 정기 회차와 같아야 한다
    const prev = previousListFor(lane.menuId)
    const timed = items.map((i) => withCarriedTime({
      sourceArticleId: i.sourceArticleId, sourcePinned: i.sourcePinned,
      sourcePostedAt: parsePostedLabel(i.sourcePostedLabel, listedAt), sourcePostedDay: postedDayOfLabel(i.sourcePostedLabel, listedAt),
    }, prev))
    const byId = new Map(items.map((i) => [i.sourceArticleId, i]))
    const inWindow = timed.filter((t) => inCandidateWindow(t, listedAt.getTime()))
    const cands = timed.filter((t) => {
      const i = byId.get(t.sourceArticleId)!
      return pickCandidateOf({ ...t, commentCount: i.sourceCommentCountRead ? i.sourceCommentCount ?? null : null }, listedAt.getTime()) !== null
    })
    console.log(`  ▸ 합 ${items.length}줄 · 후보 창(쓴 지 ${ELIGIBILITY_WINDOW_MS / 3_600_000}h 안) ${inWindow.length} · 그 가운데 댓글 ≥1 후보 ${cands.length}`
      + ` · 앞 목록 시각 이어 받음 ${timed.filter((t) => t.sourcePostedAtCarriedFrom !== null).length}`)
    console.log('  🔴 계정 창 0 · 회원 확인 0 · 본문 0 · 목록 파일 · 회차 기록 쓰기 0')
  } catch (e) {
    const how = e instanceof GuardedNavigationError ? ` [${e.blockedBy} · ${e.phase}]` : ''
    console.error(`\n🛑 목록 꼴 확인 실패${how} — ${e instanceof Error ? e.message : String(e)}`
      + '\n   (알림 · 회차 기록 0 — 이 카페는 로그인 없는 목록을 못 읽을 수 있다. 막히면 회차마다 계정 창 대체 목록 1쪽이다)\n')
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
}

/**
 * 🔴 **앞 바퀴 목록** — 이 카페 · 이 게시판(`menuId` — 그 회차가 도는 길의 게시판)의 가장 최근 목록 파일에서
 *    이어 받을 시각(글 번호 → 그 목록이 본 정확한 시각)을 읽는다(`previousListOf`).
 *    파일 이름의 회차 시각이 정렬 순서다. 다른 게시판 줄(옛 유머 게시판 · 미즈넷 옛 전체글)은 세지 않는다. 못 읽으면 다음 파일을 본다.
 */
function readPreviousList(menuId: string): PreviousList | null {
  let names: string[] = []
  try { names = readdirSync(DATA_DIR) } catch { return null }
  const re = new RegExp(`^navercafe-${CAFE_ID}-\\d{8}-\\d{6}\\.list\\.jsonl$`)
  for (const name of names.filter((n) => re.test(n)).sort().reverse().slice(0, 20)) {
    try {
      const rows = readFileSync(join(DATA_DIR, name), 'utf-8').split('\n').filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>)
      const prev = previousListOf(rows, menuId)
      if (prev !== null) return prev
    } catch { /* 깨진 파일은 건너뛴다 — 다음 파일을 본다 */ }
  }
  return null
}

/**
 * 🔴 **한 회차에 앞 목록은 한 번만 읽는다** — 이 회차가 자기 목록 파일을 쓴 뒤(본문 행을 만들 때) 다시 읽으면
 *    자기 파일을 「앞 목록」으로 집는다. 게시판마다 처음 부른 값을 끝까지 쓴다. 게시판을 모르면(옛 줄) 앞 목록 없음.
 */
const previousLists = new Map<string, PreviousList | null>()
function previousListFor(menuId: string | null | undefined): PreviousList | null {
  if (typeof menuId !== 'string' || menuId === '') return null
  if (!previousLists.has(menuId)) previousLists.set(menuId, readPreviousList(menuId))
  return previousLists.get(menuId) ?? null
}


// ─────────────────────────────────────────────────────────
// DOM 읽기 — 🔴 셀렉터는 실측으로 확정한다
// ─────────────────────────────────────────────────────────

/** 브라우저에서 꺼내오는 원자료 — 🔴 문자열뿐. 해석은 밖에서 한다 */
type ListProbeRow = {
  href: string; title: string
  comments: string; date: string; views: string; board: string
  /** 🔴 공지·필독·추천 라벨 텍스트와 행 class — 둘 다 봐야 놓치지 않는다 */
  labelText: string; rowClass: string
  rowFound: boolean; metaError: string | null
}
type ListProbe = { linkHits: number; rows: ListProbeRow[] }

/**
 * 🔴 수집기가 쓰는 창 · 브라우저 — Safari 어댑터(`lib/safari-browser.mts`) 그대로다(12-14 Chrome · Playwright 제거).
 *    `$$eval` 은 콜백 글자를 Safari 안에서 돌린다 — 셀렉터는 콜백 **밖에서** arg 로 넘긴다(콜백 안에 이름 있는 상수 · 함수 금지 · esbuild __name).
 *    `frames()` 는 부를 때마다 지금 화면의 같은 출처 iframe 을 다시 찾는다(비동기).
 */
type NaverPage = SafariPage
type NaverBrowser = SafariBrowser

/**
 * 🔴 목록 셀렉터는 **첫 live 에서 실측 후 확정**한다.
 *    네이버 카페는 iframe 구조이고 신형/구형 DOM 이 섞여 있어(우나어 실측),
 *    실제 페이지를 보지 않고 적은 셀렉터는 조용히 0건을 반환한다.
 *    지금은 구조만 두고 첫 live 에서 사람이 확인한다 — 0건이면 위에서 throw 한다.
 */
async function readList(
  page: NaverPage,
  cafeId: string,
  pageNo: number,
  lane: CollectLane,
): Promise<{ items: NaverListItem[]; probes: FrameProbe[] }> {
  const frames = (await page.frames()).filter((f) => f.url().includes('cafe.naver.com'))
  const probes: FrameProbe[] = []
  const unknownLabels = new Set<string>()

  for (const [idx, f] of [page, ...frames].entries()) {
    const label = idx === 0 ? '(top)' : safeFrameLabel(frames[idx - 1].url())
    try {
      // 🔴 브라우저 안에서는 **문자열을 그대로 꺼내오기만** 한다.
      //    해석(숫자 변환 · 시각 파싱)은 밖의 순수 함수가 한다 —
      //    $$eval 안의 코드는 fixture 로 검증할 수 없기 때문이다.
      //
      // 🔴 **메타 추출이 링크 수집을 죽이지 않는다** (PR-S2-b-5).
      //    메타 셀렉터 하나가 터지면 콜백 전체가 터지고, 그 예외를 바깥
      //    catch 가 삼켜 "목록 0건" 으로 보였다 — 2026-09-03 실측 사고.
      //    그래서 메타는 콜백 **안에서** 각자 try 로 감싼다.
      // 🔴 명시 제네릭을 주지 않는다 — 주면 arg 없는 오버로드가 선택된다. 추론에 맡긴다.
      const probe: ListProbe = await f.$$eval(LIST_SELECTORS.link, (els: Element[], sel: typeof LIST_SELECTORS): ListProbe => {
        const rows = els.map((el) => {
          const a = el as HTMLAnchorElement
          const base = { href: a.href, title: (a.textContent ?? '').trim() }
          try {
            const near = a.closest(sel.row)
            // 🔴 여기서 `const pick = () => ...` 같은 **이름 있는 함수를 만들지 않는다.**
            //    esbuild(tsx) 의 keepNames 가 __name(...) 래퍼를 씌우는데
            //    브라우저에는 그 헬퍼가 없어 ReferenceError 가 난다 — 2026-09-03 실측 원인.
            return {
              ...base,
              comments: near?.querySelector(sel.comment)?.textContent?.trim() ?? '',
              date: near?.querySelector(sel.date)?.textContent?.trim() ?? '',
              views: near?.querySelector(sel.view)?.textContent?.trim() ?? '',
              board: near?.querySelector(sel.board)?.textContent?.trim() ?? '',
              labelText: near?.querySelector(sel.label)?.textContent?.trim() ?? '',
              rowClass: near === null ? '' : String((near as HTMLElement).className || ''),
              // 🔴 행을 찾았는가. 댓글 링크는 **댓글이 0 이면 아예 없다** —
              //    행을 찾았는데 링크가 없으면 "못 읽음" 이 아니라 "진짜 0" 이다.
              rowFound: near !== null,
              metaError: null as string | null,
            }
          } catch (e) {
            return {
              ...base, comments: '', date: '', views: '', board: '', labelText: '', rowClass: '', rowFound: false,
              metaError: e instanceof Error ? e.message : String(e),
            }
          }
        })
        return { linkHits: els.length, rows }
      }, LIST_SELECTORS)

      const items: NaverListItem[] = []
      for (const r of probe.rows) {
        const id = parseArticleId(r.href)
        if (id === null || r.title === '') continue
        if (items.some((i) => i.sourceArticleId === id)) continue
        const comments = normalizeCount(r.comments)
        const label = detectRowLabel(r.labelText, r.rowClass)
        items.push({
          sourceArticleId: id,
          sourceUrl: ARTICLE_URL(cafeId, id),
          originalTitle: r.title,
          // 🔴 댓글 수만 0 으로 떨어뜨린다 — assessCandidate 계약이 number 다.
          //    다만 "진짜 0" 과 구분되도록 read 플래그를 함께 남긴다.
          sourceCommentCount: comments ?? 0,
          // 🔴 행을 찾았으면 읽은 것이다. 네이버는 댓글이 0 이면 `a.cmt` 를 아예 렌더하지 않는다 —
          //    "링크가 없다" 를 "못 읽었다" 로 보면 진짜 0 인 글이 전부 미지값이 된다.
          sourceCommentCountRead: r.rowFound,
          // 나머지 메타는 못 읽으면 null 로 남긴다(추측하지 않는다)
          sourcePostedLabel: r.date || null,
          sourceViewCount: normalizeCount(r.views),
          // 🔴 개별 게시판 페이지에는 a.board_name 셀이 없다. 그때는 타깃의 label 을 쓴다 —
          //    앞 코드는 기본값 '전체글보기' 로 떨어져 쫑알쫑알 225건이 전부 잘못 기록됐다.
          sourceBoardName: r.board || lane.boardLabel,
          sourcePage: pageNo,
          sourceRankOnPage: items.length + 1,
          // ── PR-S2-b-7 ──
          sourceRowLabel: label.label ?? label.unknown,
          sourcePinned: label.pinned,
          sourceMenuId: lane.menuId,
          sourceBoardKey: `${CAFE_ID}:${lane.menuId}`,
        })
        // 🔴 모르는 라벨은 조용히 넘기지 않는다. 네이버가 문구를 바꾸면 여기서 드러난다
        if (label.unknown !== null) unknownLabels.add(label.unknown)
      }
      const metaErr = probe.rows.find((r) => r.metaError !== null)?.metaError ?? null
      probes.push({ frame: label, linkHits: probe.linkHits, rows: probe.rows.length, items: items.length, error: metaErr })
      if (unknownLabels.size) {
        console.log(`     ⚠️ 모르는 행 라벨 ${unknownLabels.size}종 — 네이버가 문구를 바꿨을 수 있다: ${[...unknownLabels].slice(0, 5).join(' · ')}`)
      }
      if (items.length) return { items, probes }
    } catch (e) {
      // 🔴 삼키지 않는다. 이 프레임에 목록이 없는 것과 콜백이 터진 것은 다른 사건이다.
      //    HTML 전문은 담지 않는다 — message 만 남긴다.
      probes.push({
        frame: label,
        linkHits: 0,
        rows: 0,
        items: 0,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  return { items: [], probes }
}

/**
 * 🔴 (readArticleBody) 이미지 파일을 내려받지 않는다 — 본문 텍스트와 본문 칸 안의 사진 수만 읽는다. 댓글은 `readArticleComments` 가 따로 읽는다.
 *
 * 🔴 **여기도 실패를 삼키지 않는다** (PR-S2-b-5). readList 와 같은 결함이 한 단계 뒤에 있었다 —
 *    콜백이 터져도 "본문을 읽지 못했다" 한 줄만 나와서, 셀렉터가 안 맞는 것인지
 *    코드가 터진 것인지 구분할 수 없었다.
 */
/**
 * 카페 홈 화면 글자 — 🔴 회원 판정(`judgeCafeMembership`) 입력으로만 쓴다. 저장·출력하지 않는다.
 *    프레임 하나가 터져도 나머지를 읽는다. 하나도 못 읽으면 빈 문자열 → unknown → 진행하지 않는다.
 */
async function readPageText(page: NaverPage): Promise<string> {
  const frames = (await page.frames()).filter((f) => f.url().includes('cafe.naver.com'))
  let text = ''
  for (const f of [page, ...frames]) {
    try {
      const parts = await f.$$eval<string[]>('body', (els) => els.map((el) => (el as HTMLElement).innerText ?? ''))
      text += `\n${parts.join('\n')}`
    } catch { /* 다른 출처·사라진 프레임 — 다음 프레임을 본다 */ }
  }
  return text
}

async function readArticleBody(page: NaverPage): Promise<{ body: string | null; imageCount: number | null; errors: string[] }> {
  const frames = (await page.frames()).filter((f) => f.url().includes('cafe.naver.com'))
  const errors: string[] = []
  for (const f of [page, ...frames]) {
    try {
      // 🔴 칸마다 가장 앞 순위 번호를 함께 읽는다 — 바깥 칸이 안쪽 칸을 감싸 두 벌이 되던 결함(`pickArticleBody`)
      //    같은 칸 안의 사진 수(스티커 제외)도 함께 센다 — 본문 · 사진 수가 같은 칸을 본다(`pickArticleImageCount`)
      const hits = await f.$$eval<[number, string, number][], readonly [readonly string[], string, string]>(
        ARTICLE_BODY_SELECTORS.join(', '), (els, [sels, img, sticker]) =>
          els.map((el) => [
            sels.findIndex((sel) => el.matches(sel)), (el as HTMLElement).innerText ?? '',
            [...el.querySelectorAll(img)].filter((x) => x.closest(sticker) === null).length,
          ] as [number, string, number]),
        [ARTICLE_BODY_SELECTORS, ARTICLE_IMAGE_SELECTOR, ARTICLE_STICKER_SCOPE])
      const body = pickArticleBody(hits)
      if (body !== null) return { body, imageCount: pickArticleImageCount(hits), errors }
    } catch (e) {
      // 🔴 message 만 남긴다 — 본문 HTML 을 로그로 흘리지 않는다
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  return { body: null, imageCount: null, errors }
}

/** 이미 열린 상세 화면에서 공개 댓글의 작성자 표시와 본문 문자열만 읽는다. */
async function readArticleComments(page: NaverPage): Promise<{ comments: CapturedComment[]; errors: string[] }> {
  const frames = (await page.frames()).filter((f) => f.url().includes('cafe.naver.com'))
  const errors: string[] = []
  const selectors = {
    item: '.CommentItem, .comment_list > li',
    author: '.comment_nickname',
    text: '.text_comment',
  }
  for (const frame of [page, ...frames]) {
    try {
      const rows = await frame.$$eval<CapturedComment[], typeof selectors>(selectors.item, (elements, selected) =>
        elements.map((element) => ({
          author: (element.querySelector(selected.author)?.textContent ?? '').trim() || null,
          text: (element.querySelector(selected.text)?.textContent ?? '').trim(),
        })), selectors)
      const comments = rows.filter((row) => row.text !== '')
      if (comments.length > 0) return { comments, errors }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  return { comments: [], errors }
}

main()
  .then(() => {
    // 🔴 여기 닿았으면 회차가 끝난 것이다. scout 는 이미 위에서 기록했다
    if (!finishRun('ok')) {
      // 🔴 성공했는데 종료 기록을 못 남겼다 — exit 0 으로 끝내지 않는다.
      //    그 회차는 `started` 로 남고, 관제는 그것을 STALE_STARTED 로 잡는다
      releaseOwnLock()
      console.error('\n🛑 RECORD_TERMINAL_WRITE_FAILED — 수집은 됐으나 종료 기록을 남기지 못했다.\n')
      process.exit(1)
    }
    releaseOwnLock()
  })
  .catch(async (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e)
    // 🔴 원인별로 코드를 남긴다 — 보호장치가 분류한 값(403 · 429)과 로그인 화면은 글자가 아니라 값으로 온다
    // 🔴 계정 보호조치는 모든 카페의 403 차단기를 연 것이다 — 회차 코드는 HTTP_403, 알림은 계정 하나에 하루 한 번(창업자 할 일)
    const protection = e instanceof AccountProtectionStop
    const code = protection ? 'HTTP_403' : failureCodeOf({
      blockedBy: e instanceof GuardedNavigationError ? e.blockedBy : null,
      loginWall: e instanceof LoginWallStop, message: msg,
      // 🔴 바퀴 마감으로 본문 0편(상세 · 목록 단계) — NETWORK 가 아니라 OTHER 로 적는다(12-16 판정 결함 4)
      cycleDeadline: e instanceof CycleDeadlineStop,
    })
    finishRun('failed', code)
    if (protection) {
      await notifySessionAlert(ACCOUNT_PROTECTION_ALERT.key, { severity: 'BLOCKED', title: ACCOUNT_PROTECTION_ALERT.title, reason: `${ACCOUNT_PROTECTION_ALERT.why} — ${cafe!.label}` })
    } else {
      // 🔴 보내기 전에 보호장치가 막은 회차(이미 열린 차단기)는 알리지 않는다 — 막힌 그 회차가 이미 알렸다. 40분 뒤 시험은 저절로 돈다
      const alert = e instanceof GuardedNavigationError && e.phase === 'reserve' ? undefined : BLOCK_ALERT[code]
      if (alert !== undefined) {
        await notifySessionAlert(`${code}:${CAFE_ID}`, { severity: 'BLOCKED', title: `${alert.title} · ${cafe!.label}`, reason: `${alert.why} — ${msg}` })
      }
    }
    releaseOwnLock()
    console.error(`\n❌ [${code}] ${msg}\n`)
    process.exit(1)
  })
