/**
 * 배포 전 재생성 실측 — 🔴 **운영 장부 · 그날 판정 · 단계 증거와 완전히 분리된 길** (REDESIGN-1206 §3-F · 2026-12-06)
 *
 * 왜 있나 — 판정 지시문 · 초안 지시문을 바꾼 결과를 배포 전에 다시 만들어 볼 길이 없었다(설계 §2-2 ⑤).
 *   ① 유료 공급 호출은 공급 장부(계정 홈 정본 자리)로 고정이다 — 손 실행은 정기 회차 몫을 남기느라 보류되고(12-02 층 5),
 *      정산되면 계약 표식이 없는 줄이 그날 판정의 「귀속 불명」으로 세어져 하루 판정을 깨뜨릴 수 있다.
 *   ② 장부를 지나지 않는 재생성(`persona-comment-replay --call`)은 운영 키로 세지도 막지도 않고 돈을 쓴다(12-05 권한 검사가 막음).
 *   그래서 이 길은 **같은 장부 판정(`SupplyLlmSession` → `judgeSpend`)을 쓰되 자리만 따로**(`regen-probe-ledger`) 둔다.
 *   그 자리는 공급 · 감사 · 댓글 장부와 겹치지 않고, 그날 판정 · 단계 증거가 읽지 않는다.
 *
 * 🔴 **지키는 것**
 *   · 장부 자리 — 운영 장부와 겹치면 던진다(`assertProbeLedgerDir`). CLI 는 계정 홈(passwd) 아래 한 자리만 쓴다 —
 *     `$HOME` 을 바꿔 새 장부 = 새 하루 예산을 여는 길이 없다.
 *   · 하루 천장 $0.30(창업자 승인 12-06) — 넘는 예산은 받지 않는다. 장부가 요청 **전에** 막는다(공급 장부와 같은 `judgeSpend`).
 *   · 기본은 계획만(호출 0 · 장부 0 · 파일 0). 실제 호출은 `--execute` 와 `--budget-usd` 가 **둘 다** 있어야 한다.
 *   · 판정 · 초안은 **이 체크아웃의 함수를 그대로** 부른다(지시문 · 입력 · 파서 · 결정). 캐시 · 판정 파일 · 큐 · DB · 발행 0.
 *   · 원문(제목 · 머리 · 작업 본문)은 **로컬 결과 파일에만** 남는다(0600) — 화면 출력 · 저장소 · 메신저 0.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { ledgerDirForHome, realDirOf } from './llm-ledger-store.mjs'
import { SupplyLlmSession } from './supply-llm-call.mjs'
import { ledgerAskOf } from './content-core-ledger-ask.mjs'
import { runContentCore } from './content-core-run.mjs'
import { currentContractBase } from './generation-contract.mjs'
import { loadVoice } from './voice-runtime.mjs'
import { maskSensitive } from './micro-seed-raw-originality.mjs'
import {
  JUDGE_MAX_TOKENS, JUDGE_MODEL, JUDGE_TIMEOUT_MS, SYSTEM_PROMPT as JUDGE_SYSTEM_PROMPT, buildPayload, statusOf,
} from '../micro-seed-auto-judge.mjs'
import { DRAFT_TIMEOUT_MS, V2_CALL_CAP } from '../micro-seed-auto-draft.mjs'
import {
  HARD_BLOCK, PROMPT_VERSION as JUDGE_PROMPT_VERSION, RULE_VERSION as JUDGE_RULE_VERSION,
  hardGate, holdBeforeAsking, inputHashOf, judgeOne, mergeJudgeRows, parseSemantic,
  type JudgeInput, type SemanticOutcome,
} from '../../src/lib/micro-seed-auto-judge'
import { judgeSourceGate } from '../../src/lib/micro-seed-auto-draft'
import { GENERATION_RETRY_MAX } from '../../src/lib/content-core/generation-failure'
import type { HumanReviewArtifact } from '../../src/lib/content-core/artifact'
import type { DraftGateSource } from '../../src/lib/content-core/draft-life-gates'
import { sourceIdentityOf } from '../../src/lib/source-identity'

export const REGEN_PROBE_VERSION = 'regen-probe-v1'

// ─────────────────────────────────────────────────────────
// 장부 자리
// ─────────────────────────────────────────────────────────

/** 🔴 실측 장부의 이름 — 운영 앱 폴더 안에서 이 이름 하나만 쓴다 */
export const REGEN_PROBE_LEDGER_DIR_NAME = 'regen-probe-ledger'
/** 운영 장부와 겹친 자리를 받았을 때 던지는 오류의 머리 */
export const REGEN_PROBE_LEDGER_BLOCKED = 'REGEN_PROBE_LEDGER_BLOCKED'

/** 한 HOME 의 운영 앱 폴더 — 공급 · 감사 · 댓글 장부가 전부 이 아래에 있다 */
/** 공급 장부를 품은 운영 앱 폴더 — 공급 장부 자리에서 바로 얻는다(공급 · 감사 · 댓글 장부가 전부 이 안이다) */
export const appDirOf = (home: string): string => dirname(ledgerDirForHome(home))
export const probeLedgerDirFor = (home: string): string => join(appDirOf(home), REGEN_PROBE_LEDGER_DIR_NAME)

/**
 * 🔴 **CLI 가 쓰는 유일한 자리** — 계정 홈(passwd)에서 온다. `$HOME` 을 보지 않는다.
 *    `$HOME` 을 바꿔 띄운 실행이 빈 장부(= 새 하루 예산)를 여는 길을 막는다. 공급 장부의 `canonicalLedgerDir` 와 같은 이유다.
 */
export function canonicalProbeLedgerDir(): string {
  const home = userInfo().homedir
  if (typeof home !== 'string' || home === '') throw new Error(`${REGEN_PROBE_LEDGER_BLOCKED}: 계정 홈을 읽지 못했다`)
  return probeLedgerDirFor(home)
}

/** 운영 장부가 있을 수 있는 HOME 들 — 계정 홈과 이 프로세스의 `$HOME` 둘 다 본다 */
export function operatingHomes(): string[] {
  const out: string[] = []
  try { const h = userInfo().homedir; if (typeof h === 'string' && h !== '') out.push(h) } catch { /* 아래 $HOME 만 */ }
  const h = homedir()
  if (h !== '' && !out.includes(h)) out.push(h)
  return out
}

const insideOrSame = (child: string, parent: string): boolean => {
  const r = relative(parent, child)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

/**
 * 🔴 **실측 장부 자리가 운영 장부와 겹치는가** — 겹치면 사유, 아니면 `null`. 실경로로 비교한다(끝 `/` · `..` · 심볼릭 링크).
 *    ① 운영 앱 폴더를 품는다(공급 · 감사 · 댓글 장부 전부) ② 운영 앱 폴더 안의 다른 이름이다(공급 장부 자체 · 그 안 포함).
 */
export function probeLedgerDirError(dir: string, homes: readonly string[]): string | null {
  if (dir.trim() === '') return '실측 장부 자리가 비었다'
  const d = realDirOf(dir)
  for (const home of homes) {
    const app = realDirOf(appDirOf(home))
    if (insideOrSame(app, d)) return `운영 앱 폴더(${app})를 품는다 — 공급 · 감사 · 댓글 장부와 겹친다`
    if (insideOrSame(d, app) && d !== realDirOf(probeLedgerDirFor(home))) {
      return `운영 앱 폴더 안의 다른 자리다(${d}) — 그 안에서는 ${REGEN_PROBE_LEDGER_DIR_NAME} 하나만 쓴다`
    }
  }
  return null
}

/** 🔴 겹치면 **던진다** — 장부를 열기 전 · 요청 전이다 */
export function assertProbeLedgerDir(dir: string, homes: readonly string[] = operatingHomes()): void {
  const e = probeLedgerDirError(dir, homes)
  if (e !== null) throw new Error(`${REGEN_PROBE_LEDGER_BLOCKED}: ${e}`)
}

// ─────────────────────────────────────────────────────────
// 예산
// ─────────────────────────────────────────────────────────

/** 🔴 하루 천장 — 창업자 승인(12-06 · 감사 예산과 같은 크기). 장부 자리 하나의 KST 하루 합이다 */
export const REGEN_PROBE_DAILY_CEILING_USD = 0.3
/** 예약 여유 배수 — 감사 장부와 같은 값 */
export const REGEN_PROBE_HEADROOM = 1.5

export function budgetOf(raw: string | undefined): { ok: true; usd: number } | { ok: false; reason: string } {
  if (raw === undefined || raw.trim() === '') return { ok: false, reason: '--budget-usd 가 없다' }
  const n = Number(raw.trim())
  if (!Number.isFinite(n) || n <= 0) return { ok: false, reason: `--budget-usd 를 읽지 못했다 — ${raw}` }
  if (n > REGEN_PROBE_DAILY_CEILING_USD) {
    return { ok: false, reason: `--budget-usd ${n} 는 하루 천장 $${REGEN_PROBE_DAILY_CEILING_USD} 를 넘는다` }
  }
  return { ok: true, usd: n }
}

// ─────────────────────────────────────────────────────────
// 인자
// ─────────────────────────────────────────────────────────

export type ProbeStage = 'judge' | 'draft'
export type RunArgs = {
  mode: 'dry' | 'execute'
  ids: string
  thin: string[]
  stages: ProbeStage[]
  label: string
  out: string | null
  at: Date
  /** `execute` 일 때만 값이 있다 */
  budgetUsd: number | null
  envFrom: string | null
  /** 계획만으로 떨어진 까닭(예산만 있고 `--execute` 가 없다 등) */
  note: string | null
}
export type ProbeArgs =
  | RunArgs
  | { mode: 'compare'; before: string; after: string; md: string; json: string | null }
  | { mode: 'refuse'; reason: string }

/**
 * 🔴 **인자 → 실행 모드.** 기본은 계획만이다. `execute` 는 `--execute` + 천장 안의 `--budget-usd` + `--out` 이 **다** 있을 때만.
 *    `--execute` 만 있으면 거부(계획으로 조용히 바꾸지 않는다 — 부른 사람은 돈을 쓰려 했다). 예산만 있으면 계획만.
 */
export function parseProbeArgs(argv: readonly string[], now: Date): ProbeArgs {
  const val = (k: string): string | undefined => {
    const hit = argv.find((a) => a.startsWith(`--${k}=`))
    return hit === undefined ? undefined : hit.slice(k.length + 3)
  }
  const compare = val('compare')
  if (compare !== undefined) {
    const [before, after, ...rest] = compare.split(',').map((x) => x.trim())
    const md = val('md')
    if (before === undefined || after === undefined || before === '' || after === '' || rest.length > 0) {
      return { mode: 'refuse', reason: '--compare=<전 판.json>,<새 판.json> 두 개를 준다' }
    }
    if (md === undefined || md.trim() === '') return { mode: 'refuse', reason: '--compare 는 --md=<나란히 읽을 파일> 과 함께 쓴다' }
    return { mode: 'compare', before, after, md, json: val('json') ?? null }
  }
  const ids = val('ids')
  if (ids === undefined || ids.trim() === '') return { mode: 'refuse', reason: '--ids=<원문 목록 파일> 이 없다' }
  const thin = (val('thin') ?? '').split(',').map((x) => x.trim()).filter((x) => x !== '')
  if (thin.length === 0) return { mode: 'refuse', reason: '--thin=<얇은 행 파일,…> 이 없다' }
  const stageRaw = (val('stages') ?? '').split(',').map((x) => x.trim()).filter((x) => x !== '')
  if (stageRaw.length === 0 || stageRaw.some((s) => s !== 'judge' && s !== 'draft')) {
    return { mode: 'refuse', reason: '--stages=judge | draft | judge,draft' }
  }
  const stages = (['judge', 'draft'] as const).filter((s) => stageRaw.includes(s))
  const label = val('label') ?? ''
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(label)) return { mode: 'refuse', reason: '--label=<영소문자 · 숫자 · - 40자 이하>(예: before · after)' }
  const atRaw = val('at')
  const at = atRaw === undefined ? now : new Date(atRaw)
  if (!Number.isFinite(at.getTime())) return { mode: 'refuse', reason: `--at 을 읽지 못했다 — ${atRaw}` }
  const out = val('out') ?? null
  const envFrom = val('env-from') ?? null
  const base = { ids, thin, stages: [...stages], label, out, at, envFrom }
  const wantsExecute = argv.includes('--execute')
  const budgetRaw = val('budget-usd')
  if (!wantsExecute) {
    return {
      ...base, mode: 'dry', budgetUsd: null,
      note: budgetRaw === undefined ? null : '--budget-usd 만 있고 --execute 가 없다 — 계획만 본다(호출 0)',
    }
  }
  const budget = budgetOf(budgetRaw)
  if (!budget.ok) return { mode: 'refuse', reason: `--execute 를 거부한다 — ${budget.reason}` }
  if (out === null || out.trim() === '') return { mode: 'refuse', reason: '--execute 는 --out=<결과 폴더> 와 함께 쓴다' }
  return { ...base, mode: 'execute', budgetUsd: budget.usd, note: null }
}

// ─────────────────────────────────────────────────────────
// 입력 — 원문 목록 · 얇은 행 · 작업 본문
// ─────────────────────────────────────────────────────────

export type ProbeRef = { site: string; id: string; label: string; workingBodyPath: string | null }

/**
 * 원문 목록 — 한 줄에 JSON 하나: `{"site":"navercafe:123","id":"456","label":"사진-1","workingBodyPath":"/abs/456.txt"}`.
 *    `#` 로 시작하는 줄 · 빈 줄은 건너뛴다. `label` · `workingBodyPath` 는 선택이다. 같은 원천이 두 번 나오면 거부한다.
 */
export function parseIdsFile(text: string): { ok: true; refs: ProbeRef[] } | { ok: false; reason: string } {
  const refs: ProbeRef[] = []
  const seen = new Set<string>()
  const lines = text.split('\n')
  for (const [i, raw] of lines.entries()) {
    const t = raw.trim()
    if (t === '' || t.startsWith('#')) continue
    let j: unknown
    try { j = JSON.parse(t) } catch { return { ok: false, reason: `${i + 1}행을 JSON 으로 읽지 못했다` } }
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: `${i + 1}행이 객체가 아니다` }
    const r = j as Record<string, unknown>
    const site = typeof r.site === 'string' ? r.site.trim() : ''
    const id = typeof r.id === 'string' ? r.id.trim() : typeof r.id === 'number' ? String(r.id) : ''
    const key = sourceIdentityOf(site, id)
    if (key === null) return { ok: false, reason: `${i + 1}행에 site · id 가 없다` }
    if (seen.has(key)) return { ok: false, reason: `${i + 1}행 — 같은 원천이 두 번 있다(${key})` }
    seen.add(key)
    const wb = typeof r.workingBodyPath === 'string' && r.workingBodyPath.trim() !== '' ? r.workingBodyPath.trim() : null
    refs.push({ site, id, label: typeof r.label === 'string' ? r.label.trim() : '', workingBodyPath: wb })
  }
  return refs.length === 0 ? { ok: false, reason: '원문이 0편이다' } : { ok: true, refs }
}

export type ThinEntry = { kind: 'detail' | 'raw-detail'; row: Record<string, unknown> }

/** 얇은 행 파일들 — 고른 원천의 줄만 남긴다. 🔴 읽기만 한다. `.raw-detail.jsonl` 은 raw, 나머지는 detail 로 읽는다 */
export function readThinEntries(paths: readonly string[], wanted: ReadonlySet<string>): { entries: ThinEntry[]; unreadable: string[] } {
  const entries: ThinEntry[] = []
  const unreadable: string[] = []
  for (const p of paths) {
    let raw: string
    try { raw = readFileSync(p, 'utf-8') } catch { unreadable.push(p); continue }
    const kind = p.endsWith('.raw-detail.jsonl') ? 'raw-detail' : 'detail'
    for (const line of raw.split('\n')) {
      const t = line.trim()
      if (t === '') continue
      let r: unknown
      try { r = JSON.parse(t) } catch { continue }
      if (r === null || typeof r !== 'object' || Array.isArray(r)) continue
      const row = r as Record<string, unknown>
      const key = sourceIdentityOf(row.sourceSite, row.sourceArticleId)
      if (key !== null && wanted.has(key)) entries.push({ kind, row })
    }
  }
  return { entries, unreadable }
}

/**
 * 작업 본문 — `.jsonl` 이면 작업 본문 파일 꼴(`sourceSite` · `sourceArticleId` · `capturedAt` · `body`)에서 그 원천의 가장 늦은 줄,
 *    아니면 파일 전체(이미 마스킹된 본문)다. 🔴 수명(6시간)은 보지 않는다 — 실측은 지난 원문을 일부러 고른다.
 */
export function readWorkingBody(path: string, site: string, id: string): { ok: true; body: string } | { ok: false; reason: string } {
  let raw: string
  try { raw = readFileSync(path, 'utf-8') } catch { return { ok: false, reason: `작업 본문을 읽지 못했다 — ${path}` } }
  if (!path.endsWith('.jsonl')) {
    const body = raw.trim()
    return body === '' ? { ok: false, reason: `작업 본문이 비었다 — ${path}` } : { ok: true, body }
  }
  let best: { at: number; body: string } | null = null
  for (const line of raw.split('\n')) {
    let r: Record<string, unknown>
    try { r = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (String(r.sourceSite ?? '').trim() !== site || String(r.sourceArticleId ?? '').trim() !== id) continue
    const body = typeof r.body === 'string' ? r.body.trim() : ''
    const at = new Date(String(r.capturedAt ?? '')).getTime()
    if (body === '') continue
    if (best === null || (Number.isFinite(at) && at > best.at)) best = { at: Number.isFinite(at) ? at : 0, body }
  }
  return best === null ? { ok: false, reason: `작업 본문 파일에 ${site}/${id} 줄이 없다` } : { ok: true, body: best.body }
}

/** 초안 쪽 원천 메타 — 🔴 `micro-seed-auto-draft` 의 `loadMeta` 와 같은 규칙(detail 먼저 · 아는 값을 모르는 값으로 덮지 않는다) */
export type ProbeMeta = {
  title: string; site: string; bodyHead: string; axis: string; lane: string; assetAxes: string
  sourcePostedAt: string; sourceCapturedAt: string
  imageCount: number | null; bodyLength: number | null
}
const S = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim())

export function metaOf(entries: readonly ThinEntry[]): ProbeMeta | null {
  let m = null as ProbeMeta | null
  const ordered = [...entries.filter((e) => e.kind === 'detail'), ...entries.filter((e) => e.kind === 'raw-detail')]
  for (const { row: r } of ordered) {
    const title = S(r.title)
    if (title === '') continue
    const keep = (next: string, prev: string | undefined): string => (next !== '' ? next : (prev ?? ''))
    const len = typeof r.bodyLength === 'number' && Number.isFinite(r.bodyLength) && r.bodyLength > 0 ? r.bodyLength : null
    const img = typeof r.imageCount === 'number' && Number.isFinite(r.imageCount) ? r.imageCount : null
    m = {
      title, site: S(r.sourceSite), bodyHead: keep(S(r.bodyHead), m?.bodyHead),
      axis: keep(S(r.axis), m?.axis), lane: keep(S(r.lane), m?.lane), assetAxes: keep(S(r.assetAxes), m?.assetAxes),
      sourcePostedAt: keep(S(r.sourcePostedAt), m?.sourcePostedAt),
      sourceCapturedAt: keep(S(r.sourceCapturedAt), m?.sourceCapturedAt),
      imageCount: img !== null && img > 0 ? img : (m?.imageCount ?? img),
      bodyLength: S(r.bodyHead) !== '' ? len : (m?.bodyLength ?? null),
    }
  }
  return m
}

/** 🔴 초안 게이트의 원천 · 시각 입력 — 러너의 `gateSourceMetaOf` 와 같은 칸 · 같은 규칙 */
const isoOrNull = (v: string): Date | null => {
  if (v.trim() === '') return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}
export const gateSourceMetaOf = (m: ProbeMeta): Omit<DraftGateSource, 'title' | 'body'> => ({
  site: m.site, postedAt: isoOrNull(m.sourcePostedAt), capturedAt: isoOrNull(m.sourceCapturedAt),
  imageCount: m.imageCount, bodyLength: m.bodyLength,
})

// ─────────────────────────────────────────────────────────
// 계획
// ─────────────────────────────────────────────────────────

export type ProbeSource = {
  key: string
  ref: ProbeRef
  judgeInput: JudgeInput | null
  meta: ProbeMeta | null
  workingBody: string | null
  /** 판정 — 묻기 전에 정해지는가(hard gate · 묻기 전 보류) */
  judgePreDecided: boolean
  /** 초안 — 위기 소재라 만들지 않는가(러너와 같은 함수) */
  draftCrisis: boolean
  problems: string[]
}
export type ProbePlan = {
  sources: ProbeSource[]
  stages: ProbeStage[]
  /** 판정에서 실제로 물을 원천 수(한 원천 = 요청 1) */
  judgeAsk: number
  /** 초안을 시도할 원천 수 */
  draftSources: number
  /** 🔴 이 실행이 보낼 수 있는 유료 요청 상한 — 장부의 회차 요청 상한으로 그대로 쓴다 */
  maxRequests: number
}

/** 초안 원천 하나의 요청 상한 — 러너와 같은 값(정상 상한 + 일시 실패 재시도) */
export const DRAFT_REQUESTS_PER_SOURCE = V2_CALL_CAP + GENERATION_RETRY_MAX

export function buildProbePlan(input: {
  refs: readonly ProbeRef[]
  entries: readonly ThinEntry[]
  workingBodies: ReadonlyMap<string, { ok: true; body: string } | { ok: false; reason: string }>
  stages: readonly ProbeStage[]
}): ProbePlan {
  const byKey = new Map<string, ThinEntry[]>()
  for (const e of input.entries) {
    const k = sourceIdentityOf(e.row.sourceSite, e.row.sourceArticleId)
    if (k === null) continue
    byKey.set(k, [...(byKey.get(k) ?? []), e])
  }
  const sources: ProbeSource[] = input.refs.map((ref) => {
    const key = sourceIdentityOf(ref.site, ref.id)!
    const es = byKey.get(key) ?? []
    const problems: string[] = []
    if (es.length === 0) problems.push('얇은 행이 없다')
    // 🔴 판정 입력은 판정 러너와 같은 정규화(`mergeJudgeRows`) 하나로 만든다 — 칸을 손으로 고르지 않는다
    const judgeInput = es.length === 0 ? null : (mergeJudgeRows(es)[0] ?? null)
    const meta = metaOf(es)
    const wb = input.workingBodies.get(key)
    if (wb !== undefined && !wb.ok) problems.push(wb.reason)
    const hard = judgeInput === null ? [] : hardGate(judgeInput)
    const judgePreDecided = judgeInput !== null && (hard.some((c) => HARD_BLOCK.includes(c))
      || S(judgeInput.sourceArticleId) === '' || holdBeforeAsking(judgeInput).length > 0)
    const draftCrisis = meta !== null && !judgeSourceGate({ title: meta.title, bodyHead: meta.bodyHead }).generate
    return {
      key, ref, judgeInput, meta, workingBody: wb !== undefined && wb.ok ? wb.body : null,
      judgePreDecided, draftCrisis, problems,
    }
  })
  const judgeOn = input.stages.includes('judge')
  const draftOn = input.stages.includes('draft')
  const judgeAsk = judgeOn ? sources.filter((s) => s.judgeInput !== null && !s.judgePreDecided).length : 0
  const draftSources = draftOn ? sources.filter((s) => s.meta !== null && !s.draftCrisis).length : 0
  return {
    sources, stages: [...input.stages], judgeAsk, draftSources,
    maxRequests: judgeAsk + draftSources * DRAFT_REQUESTS_PER_SOURCE,
  }
}

export function describePlan(p: ProbePlan): string[] {
  const missing = p.sources.filter((s) => s.problems.length > 0)
  return [
    `원문 ${p.sources.length}편 · 단계 ${p.stages.join(' + ')}`,
    ...(p.stages.includes('judge')
      ? [`판정 — 물을 원천 ${p.judgeAsk}편(요청 1편당 1) · 묻기 전에 정해지는 원천 ${p.sources.filter((s) => s.judgePreDecided).length}편`]
      : []),
    ...(p.stages.includes('draft')
      ? [`초안 — 시도할 원천 ${p.draftSources}편(1편당 요청 상한 ${DRAFT_REQUESTS_PER_SOURCE}) · 위기 소재라 만들지 않는 원천 ${p.sources.filter((s) => s.draftCrisis).length}편`
        + ` · 작업 본문 주입 ${p.sources.filter((s) => s.workingBody !== null).length}편`]
      : []),
    `유료 요청 상한 ${p.maxRequests}건 — 장부의 회차 요청 상한으로 그대로 건다`,
    ...missing.map((s) => `  🟡 ${s.key}${s.ref.label === '' ? '' : ` (${s.ref.label})`} — ${s.problems.join(' · ')}`),
  ]
}

// ─────────────────────────────────────────────────────────
// 실행
// ─────────────────────────────────────────────────────────

export type JudgeSide = {
  asked: boolean
  decision: string
  reasonCodes: string[]
  topic: string | null
  tags: string[]
  communityAngle: string
  risks: string[]
  confidence: number | null
  semanticStatus: string
  providerErrorCode: string | null
  /** 🔴 보낸 그대로의 입력(마스킹된 제목 · 머리) — 로컬 결과 파일에만 */
  payload: string | null
  rawText: string | null
  settledUsd: number | null
}
export type DraftSide = {
  ran: boolean
  heldCode: string | null
  title: string | null
  body: string | null
  personaCode: string | null
  stance: string | null
  selfBasis: string | null
  machineOutcome: string | null
  machineReason: string | null
  semanticIssues: string[]
  deterministicFailures: string[]
  /** 이 판이 작업 본문을 읽었는가(`full` · `head`) — 칸이 없는 판이면 `null` */
  workingScope: string | null
  failure: string | null
  totalCalls: number
  totalUsd: number | null
  artifact: HumanReviewArtifact | null
}
export type ResultSource = {
  key: string
  label: string
  input: {
    title: string; bodyHead: string; imageCount: number | null; bodyLength: number | null
    lane: string; axis: string; safetyVerdict: string; safetyReasons: string; workingBody: string | null
  }
  judge: JudgeSide | null
  draft: DraftSide | null
  problems: string[]
}
export type ProbeResult = {
  probeVersion: string
  label: string
  gitHead: string | null
  ranAt: string
  at: string
  stages: ProbeStage[]
  budgetUsd: number
  ledgerDir: string
  runId: string
  versions: { judgeRule: string; judgePrompt: string; draftPrompt: string | null }
  ledger: { paid: number; blocked: number; reservedUsd: number; settledUsd: number; usageUnknown: number; describe: string }
  sources: ResultSource[]
}

export type RunProbeInput = {
  plan: ProbePlan
  label: string
  at: Date
  /** 🔴 기본값이 없다 — CLI 는 `canonicalProbeLedgerDir()`, 시험은 임시 자리를 준다 */
  ledgerDir: string
  budgetUsd: number
  /** 운영 HOME 목록 — 시험이 가짜 운영 위치를 보탤 때만 준다 */
  homes?: readonly string[]
}

const gitHeadOf = (): string | null => {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf-8' })
  const t = (r.stdout ?? '').trim()
  return r.status === 0 && /^[0-9a-f]{40}$/.test(t) ? t : null
}

/**
 * 🔴 **유료 실행 하나.** 장부 자리 · 예산을 다시 확인한 뒤에야 장부를 연다 — 부르는 쪽이 인자 해석을 건너뛰어도 같다.
 *    판정 · 초안 요청은 전부 이 장부 세션(`judgeSpend` 요청 전 차단)을 지난다. provider 를 직접 부르지 않는다.
 */
export async function runProbe(i: RunProbeInput): Promise<ProbeResult> {
  assertProbeLedgerDir(i.ledgerDir, i.homes ?? operatingHomes())
  const budget = budgetOf(String(i.budgetUsd))
  if (!budget.ok) throw new Error(`${REGEN_PROBE_LEDGER_BLOCKED}: ${budget.reason}`)
  const runId = `regen-${i.label}-${randomUUID().slice(0, 8)}`
  const session = new SupplyLlmSession({
    runId, dir: i.ledgerDir,
    limits: { dailyUsd: budget.usd, runRequestCap: i.plan.maxRequests, headroomMultiplier: REGEN_PROBE_HEADROOM },
  })
  const nowIso = i.at.toISOString()
  const out: ResultSource[] = []

  // ── 판정 — 판정 러너와 같은 지시문 · 입력 · 파서 · 결정. 🔴 한 원천 한 요청(재시도 없음 — 지출을 예측할 수 있게) ──
  const judgeOf = async (s: ProbeSource): Promise<JudgeSide | null> => {
    if (!i.plan.stages.includes('judge') || s.judgeInput === null) return null
    const t = s.judgeInput
    if (s.judgePreDecided) {
      const jd = judgeOne(t, nowIso)
      return {
        asked: false, decision: jd.decision, reasonCodes: [...jd.reasonCodes], topic: jd.topic, tags: [...jd.tags],
        communityAngle: jd.communityAngle, risks: [...jd.semanticRisks], confidence: jd.confidence,
        semanticStatus: jd.semanticStatus, providerErrorCode: null, payload: null, rawText: null, settledUsd: null,
      }
    }
    const payload = buildPayload(t)
    const r = await session.call({
      stage: 'judge', model: JUDGE_MODEL, systemPrompt: JUDGE_SYSTEM_PROMPT, userPayload: payload,
      maxOutputTokens: JUDGE_MAX_TOKENS, timeoutMs: JUDGE_TIMEOUT_MS,
    })
    let status = statusOf(r.errorCode, r.maxTokensReached)
    const verdict = status === 'ok' && r.settlementRecorded ? parseSemantic(r.rawText) : null
    if (status === 'ok' && verdict === null) status = 'parseError'
    const outcome: SemanticOutcome = {
      verdict, status, attemptCount: 1, providerErrorCode: r.errorCode, model: JUDGE_MODEL,
    }
    const jd = judgeOne(t, nowIso, outcome)
    return {
      asked: true, decision: jd.decision, reasonCodes: [...jd.reasonCodes], topic: jd.topic, tags: [...jd.tags],
      communityAngle: jd.communityAngle, risks: [...jd.semanticRisks], confidence: jd.confidence,
      semanticStatus: jd.semanticStatus, providerErrorCode: r.errorCode, payload, rawText: r.rawText === '' ? null : r.rawText,
      settledUsd: r.settledUsd,
    }
  }

  // ── 초안 — 러너와 같은 `runContentCore` · 같은 장부 변환(`ledgerAskOf`) · 같은 상한 ──
  const draftOn = i.plan.stages.includes('draft')
  const voice = draftOn ? loadVoice(i.at) : null
  const contractBase = draftOn ? currentContractBase(i.at) : null
  const ask = ledgerAskOf({
    // 🔴 회차 요청 상한은 장부(`runRequestCap`)가 센다 — 여기서 따로 세지 않는다
    take: () => true,
    count: () => {},
    call: (stage, system, payload, maxOut, model, thinkingLevel) => session.call({
      stage, model, systemPrompt: system, userPayload: payload, maxOutputTokens: maxOut, timeoutMs: DRAFT_TIMEOUT_MS,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    }),
  })
  const heldDraft = (code: string): DraftSide => ({
    ran: false, heldCode: code, title: null, body: null, personaCode: null, stance: null, selfBasis: null,
    machineOutcome: null, machineReason: null, semanticIssues: [], deterministicFailures: [], workingScope: null,
    failure: null, totalCalls: 0, totalUsd: null, artifact: null,
  })
  const draftOf = async (s: ProbeSource): Promise<DraftSide | null> => {
    if (!draftOn || voice === null || contractBase === null) return null
    const m = s.meta
    if (m === null) return heldDraft('sourceMetaMissing')
    if (voice.blockAllCode !== null) return heldDraft(`voiceBlocked:${voice.blockAllCode}`)
    if (s.draftCrisis) return heldDraft('sourceCrisis')
    // 🔴 작업 본문(FP2 · quality-v35) — 러너와 같은 필수 칸. 없으면 null = 앞판 그대로 머리만 읽는다(`workingScope` 로 남는다)
    const art = await runContentCore({
      artifactId: randomUUID().replace(/-/g, ''),
      sourceSite: m.site, sourceArticleId: s.ref.id,
      // 🔴 운영 러너(`micro-seed-auto-draft.mts`)와 같은 제목 가림 — 말머리를 걷는다(`'title'`). 측정이 운영과 달리 재지 않는다
      title: maskSensitive(m.title, 'title'), maskedBody: m.bodyHead,
      workingBody: s.workingBody,
      sourceMeta: gateSourceMetaOf(m),
      personas: voice.candidates, personaPoolSize: voice.candidates.length,
      contract: {
        ...contractBase,
        sourceInputHash: inputHashOf({ title: m.title, bodyHead: m.bodyHead, axis: m.axis, lane: m.lane, assetAxes: m.assetAxes }),
      },
      voiceSourceDigest: voice.sourceDigest,
      ask, now: i.at, callCap: V2_CALL_CAP, retryCap: GENERATION_RETRY_MAX,
    })
    const scope = (art.evidence as { workingScope?: unknown }).workingScope
    return {
      ran: true, heldCode: null,
      title: art.draft?.title ?? null, body: art.draft?.body ?? null,
      personaCode: art.plan.personaCode, stance: art.plan.stance, selfBasis: art.plan.selfBasis,
      machineOutcome: art.review.machineOutcome, machineReason: art.review.machineReason,
      semanticIssues: [...(art.review.semantic?.issues ?? []), ...(art.review.semantic?.unknownIssues ?? [])].map(String),
      deterministicFailures: art.review.deterministic.failures.map((f) => `${f.code}: ${f.detail}`),
      workingScope: typeof scope === 'string' ? scope : null,
      failure: art.failure == null ? null : `${art.failure.stage}/${art.failure.kind}${art.failure.retried ? ' (재시도 뒤)' : ''}`,
      totalCalls: art.cost.totalCalls, totalUsd: art.cost.totalUsd, artifact: art,
    }
  }

  for (const s of i.plan.sources) {
    const judge = await judgeOf(s)
    const draft = await draftOf(s)
    const m = s.meta
    out.push({
      key: s.key, label: s.ref.label,
      input: {
        title: m?.title ?? S(s.judgeInput?.title), bodyHead: m?.bodyHead ?? S(s.judgeInput?.bodyHead),
        imageCount: m?.imageCount ?? null, bodyLength: m?.bodyLength ?? null,
        lane: m?.lane ?? '', axis: m?.axis ?? '',
        safetyVerdict: S(s.judgeInput?.safetyVerdict), safetyReasons: S(s.judgeInput?.safetyReasons),
        workingBody: s.workingBody,
      },
      judge, draft, problems: [...s.problems],
    })
  }
  const t = session.tally
  return {
    probeVersion: REGEN_PROBE_VERSION, label: i.label, gitHead: gitHeadOf(),
    ranAt: new Date().toISOString(), at: nowIso, stages: [...i.plan.stages],
    budgetUsd: budget.usd, ledgerDir: i.ledgerDir, runId,
    versions: { judgeRule: JUDGE_RULE_VERSION, judgePrompt: JUDGE_PROMPT_VERSION, draftPrompt: contractBase?.promptVersion ?? null },
    ledger: {
      paid: t.paid, blocked: t.blocked, reservedUsd: t.reservedUsd, settledUsd: t.settledUsd, usageUnknown: t.usageUnknown,
      describe: session.describe(),
    },
    sources: out,
  }
}

// ─────────────────────────────────────────────────────────
// 결과 파일 — 🔴 원문이 든다. 로컬 · 0600 · 저장소 밖(또는 무시되는 `.microseed-data/`)
// ─────────────────────────────────────────────────────────

export const repoRootOf = (cwd: string = process.cwd()): string => {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8' })
  return r.status === 0 && (r.stdout ?? '').trim() !== '' ? (r.stdout ?? '').trim() : resolve(cwd)
}

/** 🔴 결과 폴더가 저장소 안이면 거부한다 — 무시되는 `.microseed-data/` 아래만 예외다(원문이 커밋으로 새지 않게) */
export function outDirError(out: string, repoRoot: string): string | null {
  const d = realDirOf(resolve(out))
  const root = realDirOf(repoRoot)
  if (!insideOrSame(d, root)) return null
  if (insideOrSame(d, join(root, '.microseed-data')) && d !== join(root, '.microseed-data')) return null
  return `결과 폴더(${d})가 저장소 안이다 — 원문이 든 파일이라 저장소 밖이나 .microseed-data/ 아래에 둔다`
}

/** 한 번에 쓴다(임시 이름 → rename) · 폴더 0700 · 파일 0600 */
export function writePrivate(path: string, text: string): void {
  const dir = resolve(path, '..')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${path}.partial-${process.pid}`
  writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

// ─────────────────────────────────────────────────────────
// 나란히 읽기
// ─────────────────────────────────────────────────────────

export function readProbeResult(path: string): ProbeResult {
  const j = JSON.parse(readFileSync(path, 'utf-8')) as ProbeResult
  if (j.probeVersion !== REGEN_PROBE_VERSION || !Array.isArray(j.sources)) {
    throw new Error(`실측 결과 파일이 아니다(판 ${String(j.probeVersion)}) — ${path}`)
  }
  return j
}

const oneLine = (s: string | null | undefined): string => (s ?? '').replace(/\s*\n\s*/g, ' ⏎ ').replace(/\|/g, '｜').trim()
const quote = (s: string | null | undefined): string =>
  (s ?? '').trim() === '' ? '> (없음)' : (s ?? '').split('\n').map((l) => `> ${l}`).join('\n')
const usd = (v: number | null): string => (v === null ? '모름' : `$${v.toFixed(4)}`)

const judgeCell = (j: JudgeSide | null | undefined): string => (j == null ? '—'
  : `${j.decision}${j.asked ? '' : '(묻기 전)'}`)
const draftCell = (d: DraftSide | null | undefined): string => (d == null ? '—'
  : !d.ran ? `만들지 않음(${d.heldCode ?? '?'})` : `${d.machineOutcome ?? '?'} · ${d.personaCode ?? '화자 없음'} · ${d.stance ?? '자리 없음'}`)

function judgeTable(b: JudgeSide | null | undefined, a: JudgeSide | null | undefined): string[] {
  const row = (name: string, f: (j: JudgeSide) => string): string =>
    `| ${name} | ${b == null ? '—' : oneLine(f(b))} | ${a == null ? '—' : oneLine(f(a))} |`
  return [
    '| | 전 판 | 새 판 |',
    '|---|---|---|',
    row('결정', (j) => `${j.decision}${j.asked ? '' : ' (묻기 전에 정해짐)'}`),
    row('사유', (j) => j.reasonCodes.join(' · ') || '—'),
    row('위험', (j) => j.risks.join(' · ') || '—'),
    row('주제 · 태그', (j) => `${j.topic ?? '—'} · ${j.tags.join(' ') || '—'}`),
    row('한 줄', (j) => j.communityAngle || '—'),
    row('상태', (j) => `${j.semanticStatus}${j.providerErrorCode === null ? '' : ` (${j.providerErrorCode})`} · ${usd(j.settledUsd)}`),
  ]
}

function draftBlock(name: string, d: DraftSide | null | undefined): string[] {
  if (d == null) return [`**${name}** — 이 판은 초안 단계를 돌리지 않았다`]
  if (!d.ran) return [`**${name}** — 만들지 않음(${d.heldCode ?? '?'})`]
  return [
    `**${name}** — ${d.machineOutcome ?? '?'} · 화자 ${d.personaCode ?? '없음'} · ${d.stance ?? '자리 없음'}`
      + `${d.selfBasis === null ? '' : `(${d.selfBasis})`} · 작업 본문 ${d.workingScope ?? '칸 없음'} · 요청 ${d.totalCalls} · ${usd(d.totalUsd)}`,
    ...(d.machineReason === null || d.machineReason === '' ? [] : [`- 기계 사유: ${oneLine(d.machineReason)}`]),
    ...(d.semanticIssues.length === 0 ? [] : [`- 검수 축: ${d.semanticIssues.join(' · ')}`]),
    ...(d.deterministicFailures.length === 0 ? [] : [`- 결정 검사: ${d.deterministicFailures.map(oneLine).join(' / ')}`]),
    ...(d.failure === null ? [] : [`- 완주 실패: ${d.failure}`]),
    '',
    quote(d.title === null ? null : `【${d.title}】`),
    '>',
    quote(d.body),
  ]
}

const header = (r: ProbeResult): string =>
  `${r.label} · ${r.gitHead?.slice(0, 8) ?? '머리 모름'} · 판정 ${r.versions.judgeRule}/${r.versions.judgePrompt}`
  + ` · 초안 ${r.versions.draftPrompt ?? '—'} · 기준 시각 ${r.at} · 유료 ${r.ledger.paid}건 · 보류 ${r.ledger.blocked}건 · 정산 ${usd(r.ledger.settledUsd)}`

export const PRIVATE_NOTE = '🔴 원문(제목 · 머리 · 작업 본문)이 든 로컬 파일이다 — 저장소 · 메신저 · DB · 문서로 옮기지 않는다.'

export function renderComparisonMd(before: ProbeResult, after: ProbeResult): string {
  const bOf = new Map(before.sources.map((s) => [s.key, s]))
  const aOf = new Map(after.sources.map((s) => [s.key, s]))
  const keys = [...new Set([...before.sources.map((s) => s.key), ...after.sources.map((s) => s.key)])]
  const changed = (k: string, f: (s: ResultSource) => string): boolean => {
    const b = bOf.get(k)
    const a = aOf.get(k)
    return b !== undefined && a !== undefined && f(b) !== f(a)
  }
  const jd = (s: ResultSource): string => judgeCell(s.judge)
  const dr = (s: ResultSource): string => draftCell(s.draft)
  const lines: string[] = [
    '# 배포 전 재생성 — 전 판 · 새 판 나란히',
    '',
    PRIVATE_NOTE,
    '',
    `- 전 판: ${header(before)}`,
    `- 새 판: ${header(after)}`,
    `- 원문 ${keys.length}편 · 판정이 바뀐 원문 ${keys.filter((k) => changed(k, jd)).length}편 · 초안 결과가 바뀐 원문 ${keys.filter((k) => changed(k, dr)).length}편`,
    ...(before.at === after.at ? [] : ['- 🟡 두 판의 기준 시각(`--at`)이 다르다 — 나이 · 신선도 판정이 시각 때문에 갈릴 수 있다']),
    '',
    '| # | 원천 | 표식 | 판정 전 → 새 | 초안 전 → 새 |',
    '|---|---|---|---|---|',
    ...keys.map((k, n) => {
      const b = bOf.get(k)
      const a = aOf.get(k)
      return `| ${n + 1} | ${k} | ${oneLine((a ?? b)?.label ?? '')} | ${b === undefined ? '없음' : jd(b)} → ${a === undefined ? '없음' : jd(a)}`
        + ` | ${b === undefined ? '없음' : dr(b)} → ${a === undefined ? '없음' : dr(a)} |`
    }),
    '',
  ]
  for (const [n, k] of keys.entries()) {
    const b = bOf.get(k)
    const a = aOf.get(k)
    const src = (a ?? b)!
    const inp = src.input
    lines.push(
      `## ${n + 1}. ${k}${src.label === '' ? '' : ` — ${src.label}`}`,
      '',
      `사진 ${inp.imageCount ?? '모름'} · 원래 길이 ${inp.bodyLength ?? '모름'}자 · 레인 ${inp.lane || '—'} · 축 ${inp.axis || '—'}`
        + ` · 수집 안전 ${inp.safetyVerdict || '—'}${inp.safetyReasons === '' ? '' : `(${inp.safetyReasons})`}`,
      ...(src.problems.length === 0 ? [] : [`🟡 ${src.problems.join(' · ')}`]),
      '',
      '### 원문',
      quote(`【${inp.title}】`),
      '>',
      quote(inp.bodyHead),
      ...(inp.workingBody === null ? [] : ['', `작업 본문(주입 · ${inp.workingBody.length}자)`, quote(inp.workingBody)]),
      '',
      '### 판정',
      ...judgeTable(b?.judge, a?.judge),
      '',
      '### 초안',
      ...draftBlock('전 판', b?.draft),
      '',
      ...draftBlock('새 판', a?.draft),
      '',
    )
  }
  return `${lines.join('\n')}\n`
}

/** 한 판만 — 실행 직후 읽는 파일 */
export function renderRunMd(r: ProbeResult): string {
  const lines: string[] = [
    `# 재생성 실측 — ${r.label}`, '', PRIVATE_NOTE, '', `- ${header(r)}`, `- 장부 ${r.ledgerDir} · 회차 ${r.runId}`, '',
    '```', r.ledger.describe, '```', '',
  ]
  for (const [n, s] of r.sources.entries()) {
    lines.push(
      `## ${n + 1}. ${s.key}${s.label === '' ? '' : ` — ${s.label}`}`, '',
      quote(`【${s.input.title}】`), '>', quote(s.input.bodyHead), '',
      `판정 ${judgeCell(s.judge)}${s.judge == null ? '' : ` · ${s.judge.reasonCodes.join(' · ') || '사유 없음'}`}`, '',
      ...draftBlock('초안', s.draft), '',
    )
  }
  return `${lines.join('\n')}\n`
}
