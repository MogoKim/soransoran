/**
 * 작업 본문 — 🔴 **보관은 300자 · 작업은 전문(살아 있는 동안만)** (quality-v35 · 2026-12-05 · 설계 FP2 2판)
 *
 * 왜 있나 — `300` 은 「남의 글을 얼마나 보관하나」였는데, 수집기가 디스크에 쓰기 전에 잘라 버려서 같은 숫자가
 *   「AI 가 원문을 얼마나 읽나」까지 정했다. 원문 3편 중 1편(35%)은 뒤(대개 물음 · 결말)가 없는 채로 초안이 됐다.
 *   이 파일은 **마스킹 · 공지 줄 걷기 뒤의 본문**을 수집 뒤 6시간만 따로 둔다 — 초안 입력 전용이다.
 *
 * 🔴 **지키는 것**
 *   · 쓰는 것은 수집기의 `masked`(공지 줄 걷기 → `maskSensitive`) 하나다. 출처 카페 이름 · 연락처는 이미 바뀌었다.
 *   · 얇은 행이 된 글만 쓴다. 얇은 행 · `violatesStorage` · `FORBIDDEN_COLUMNS` 는 그대로다 — 이 파일은 그 계약 밖의 별도 폴더다.
 *   · 수명은 새 숫자가 아니라 **이미 있는 한도**다 — 수집 뒤 6시간이 지나면 그 글은 어차피 공개 자격을 잃는다
 *     (`CAPTURED_TOO_OLD_AT_SLOT` · `CAPTURE_AGE_LIMIT_HOURS`). 같은 상수를 읽는다.
 *   · 없거나 깨지거나 한도를 넘기면 `null` — 부르는 쪽은 지금 길(저장된 머리)로 간다. 막는 규칙이 아니다.
 *   · 실패는 로그 한 줄 — 수집 · 공급 회차를 막지 않는다(부르는 쪽이 `try` 로 감싼다).
 */
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { CAPTURE_AGE_LIMIT_HOURS } from '../../src/lib/source-slot-release'
import { WORKING_SOURCE_CHARS } from '../../src/lib/content-core/evidence'

/** 🔴 작업 묶음 예산의 정본은 `evidence.ts` 다 — 여기서 다시 적지 않는다 */
export { WORKING_SOURCE_CHARS }

/** 🔴 한 행 본문의 폭주 상한 — 넘으면 여기서 자른다(묶음이 1,500 을 넘는 글을 머리+꼬리로 자른다 · 원문 p99 1,232자) */
export const WORKING_SOURCE_ROW_MAX_CHARS = 5000

/** 🔴 수집 뒤 수명 — 정본 한도(`CAPTURE_AGE_LIMIT_HOURS`)를 그대로 읽는다 */
export const WORKING_SOURCE_TTL_MS = CAPTURE_AGE_LIMIT_HOURS * 3600_000

export const WORKING_SOURCE_DIR_NAME = 'working-source'
const DEFAULT_DATA_DIR = '.microseed-data'
const FILE_RE = /^navercafe-work-.+\.jsonl$/

export type WorkingSourceRow = {
  sourceSite: string
  sourceArticleId: string
  /** 🔴 얇은 행의 `sourceCapturedAt` 과 같은 값(ISO) — 수명은 이 값으로 잰다 */
  capturedAt: string
  /** 🔴 마스킹 · 공지 줄 걷기 뒤의 본문 */
  body: string
}

type Opts = { dataDir?: string }

export function workingSourceDirOf(dataDir: string = DEFAULT_DATA_DIR): string {
  return join(dataDir, WORKING_SOURCE_DIR_NAME)
}

export function workingSourcePathOf(dataDir: string, cafeId: string, runId: string): string {
  return join(workingSourceDirOf(dataDir), `navercafe-work-${cafeId}-${runId}.jsonl`)
}

const timeOf = (iso: unknown): number | null => {
  if (typeof iso !== 'string' || iso.trim() === '') return null
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t : null
}

/** 🔴 한 줄을 읽는다 — 칸이 모자라거나 깨졌으면 `null` */
function parseRow(line: string): WorkingSourceRow | null {
  const t = line.trim()
  if (t === '') return null
  let j: unknown
  try { j = JSON.parse(t) } catch { return null }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return null
  const r = j as Record<string, unknown>
  const ok = typeof r.sourceSite === 'string' && r.sourceSite.trim() !== ''
    && typeof r.sourceArticleId === 'string' && r.sourceArticleId.trim() !== ''
    && timeOf(r.capturedAt) !== null
    && typeof r.body === 'string' && r.body.trim() !== ''
  return ok ? { sourceSite: r.sourceSite as string, sourceArticleId: r.sourceArticleId as string, capturedAt: r.capturedAt as string, body: r.body as string } : null
}

function rowsOf(path: string): WorkingSourceRow[] {
  let raw: string
  try { raw = readFileSync(path, 'utf-8') } catch { return [] }
  return raw.split('\n').map(parseRow).filter((r): r is WorkingSourceRow => r !== null)
}

function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return []
  try { return readdirSync(dir).filter((f) => FILE_RE.test(f)).sort().map((f) => join(dir, f)) } catch { return [] }
}

/**
 * 🔴 **한 회차의 작업 본문을 한 번에 쓴다** — 임시 파일에 다 쓴 뒤 rename(읽는 쪽은 아예 못 보거나 전부 본다).
 *    폴더 0700 · 파일 0600. 칸이 모자란 행은 쓰지 않는다. 본문은 `WORKING_SOURCE_ROW_MAX_CHARS` 에서 자른다.
 *    쓸 행이 없으면 파일을 만들지 않는다. 돌려주는 값은 쓴 경로(없으면 `null`)와 행 수다.
 */
export function writeWorkingSource(
  rows: readonly WorkingSourceRow[], at: { cafeId: string; runId: string }, opts: Opts = {},
): { path: string | null; rows: number } {
  const keep = rows
    .map((r) => ({ ...r, body: r.body.slice(0, WORKING_SOURCE_ROW_MAX_CHARS) }))
    .filter((r) => parseRow(JSON.stringify(r)) !== null)
  if (keep.length === 0) return { path: null, rows: 0 }
  const dir = workingSourceDirOf(opts.dataDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const path = workingSourcePathOf(opts.dataDir ?? DEFAULT_DATA_DIR, at.cafeId, at.runId)
  // 🔴 임시 이름은 `.` 으로 시작하고 `.jsonl` 로 끝나지 않는다 — 읽는 쪽(`FILE_RE`)이 쓰는 중인 파일을 집지 않는다
  const tmp = join(dir, `.navercafe-work-${at.cafeId}-${at.runId}.partial-${process.pid}`)
  try {
    writeFileSync(tmp, keep.map((r) => `${JSON.stringify(r)}\n`).join(''), { encoding: 'utf-8', mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return { path, rows: keep.length }
}

/**
 * 🔴 **수명이 다한 파일을 지운다** — 파일 안 **가장 늦은 `capturedAt`** 이 `now - 수명` 보다 오래면 지운다.
 *    읽을 수 있는 행이 하나도 없는 파일은 파일 시각(mtime)으로 잰다 — 깨진 파일도 쌓이지 않는다.
 *    쓰는 중인 임시 파일(`.…partial-…`)은 이름으로 거른다. 돌려주는 값은 지운 파일 수 · 남긴 파일 수다.
 */
export function purgeWorkingSource(now: Date, opts: Opts = {}): { removed: number; kept: number } {
  let removed = 0
  let kept = 0
  for (const path of filesIn(workingSourceDirOf(opts.dataDir))) {
    const times = rowsOf(path).map((r) => timeOf(r.capturedAt)!)
    let latest: number
    if (times.length > 0) latest = Math.max(...times)
    else {
      try { latest = statSync(path).mtimeMs } catch { continue }
    }
    if (latest < now.getTime() - WORKING_SOURCE_TTL_MS) {
      rmSync(path, { force: true })
      removed += 1
    } else kept += 1
  }
  return { removed, kept }
}

/**
 * 🔴 **이 원천의 작업 본문** — 없거나 깨졌거나 수명(수집 뒤 6시간)을 넘겼으면 `null`(지금 길 그대로).
 *    네이버 카페 원천만 이 파일을 가진다. 같은 글이 여러 회차에 있으면 가장 늦게 수집한 행을 쓴다.
 *    `head` 를 주면 그 머리(얇은 행 `bodyHead`)로 시작하는 본문만 받는다 — 판정이 본 머리와 다른 회차의 본문을 짝짓지 않는다.
 */
export function loadWorkingBody(
  sourceSite: string, sourceArticleId: string, now: Date, opts: Opts & { head?: string } = {},
): string | null {
  const site = sourceSite.trim()
  const id = sourceArticleId.trim()
  if (!site.startsWith('navercafe:') || id === '') return null
  const cafeId = site.slice('navercafe:'.length)
  const prefix = `navercafe-work-${cafeId}-`
  let best: { at: number; body: string } | null = null
  for (const path of filesIn(workingSourceDirOf(opts.dataDir))) {
    if (!path.slice(path.lastIndexOf('/') + 1).startsWith(prefix)) continue
    for (const r of rowsOf(path)) {
      if (r.sourceSite.trim() !== site || r.sourceArticleId.trim() !== id) continue
      const at = timeOf(r.capturedAt)!
      if (!(now.getTime() - at < WORKING_SOURCE_TTL_MS)) continue
      if (opts.head !== undefined && !r.body.trim().startsWith(opts.head.trim())) continue
      if (best === null || at > best.at) best = { at, body: r.body }
    }
  }
  return best === null ? null : best.body
}
