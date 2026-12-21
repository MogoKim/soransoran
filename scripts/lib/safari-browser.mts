/**
 * 네이버 카페 수집 브라우저 — 🔴 **Safari WebDriver 하나** (12-14 Chrome → Safari 이관)
 *
 * 왜 이 파일이 있는가:
 *   12-12 부터 Chrome 자동화의 카페 요청이 403 을 받았다. 네이버는 「의도한 차단이 아니다 · Safari 를 써 보라」고 답했다.
 *   그래서 수집기는 macOS 기본 `/usr/bin/safaridriver` 로 Safari 를 띄운다 — 다운로드 0 · 모듈 0(fetch 로 W3C WebDriver 를 부른다).
 *   🔴 UA 위장 · 자동화 표시 숨기기 · 계정/IP 바꾸기는 하지 않는다. Safari 가 스스로 밝히는 자동화 그대로다.
 *
 * Safari 가 Chrome(Playwright)과 다른 셋 — 이 파일이 수집기 대신 감당한다
 *   ① **세션은 하나뿐이다.** 두 번째 세션은 거부된다 → 로그인 없는 창과 계정 창을 **쿠키 단계**로 가른다.
 *      처음은 빈 쿠키(로그인 없음) · 계정 단계로 넘어갈 때 세션 파일 쿠키를 넣는다 · 로그인 없는 단계로 돌아갈 때 지운다.
 *      🔴 단계를 바꾼 뒤와 로그인 없는 이동 뒤마다 쿠키를 다시 읽어 확인한다 — 계정 쿠키가 로그인 없는 요청에 섞이면 멈춘다.
 *   ② **응답 코드를 주지 않는다.** → 화면을 읽어 판정한다(`inferPageBlock`). 403 · 429 꼴 화면은 같은 숫자로 보호장치에 넘겨
 *      차단기가 그대로 센다. 네이버 보호조치 화면은 `protection` 이다(수집기가 계정 전체를 멈춘다).
 *   ③ **프레임 객체가 없다.** → 같은 출처 iframe(`cafe_main`)의 `contentDocument` 를 읽는다. 다른 출처(광고) 프레임은 건너뛴다.
 *
 * 🔴 `$$eval` 은 콜백의 **소스 글자**를 Safari 안에서 돌린다(Playwright 와 같은 계약). 콜백 안에 이름 있는 함수를 만들지 않는다
 *    (esbuild `__name` 헬퍼가 브라우저에 없다). 반환값은 JSON 으로 건너온다 — 요소 · 함수를 돌려주지 않는다.
 * 🔴 쿠키 값은 출력하지 않는다. 이 파일의 로그 · 오류 글자에는 쿠키 이름 · 수만 나온다.
 * 🔴 DB 쓰기 0. 파일 쓰기는 세션 정본 되쓰기 하나다(`writeBackSession` — 정상 종료 회차 · 검사 3칸 · 직전 사본 · 600 · rename).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, dirname, join } from 'node:path'

import { judgeAuthCookies } from '../../src/lib/collect-run-record'
import {
  judgeStorageStateShape, SESSION_BACKUP_KEEP_MS, SESSION_FILE_MODE, sessionBackupPathOf,
} from '../../src/lib/naver-session-canon'
import type { NavigationResponse } from './collect-guard-store.mjs'

export const SAFARIDRIVER_PATH = '/usr/bin/safaridriver'
/**
 * 이동 하나의 한도 — 🔴 Safari 는 load 이벤트(광고 프레임 포함)까지 기다린다(Chrome 판은 DOMContentLoaded · 20초).
 *    그래서 30초를 주고, 넘겨도 화면에 글자가 그려져 있으면 그 화면을 읽는다(`goto`) — 광고가 늦은 것을 연결 실패로 세지 않는다.
 */
export const PAGE_LOAD_TIMEOUT_MS = 30_000
/** 드라이버 요청 하나의 한도 — 이동 한도보다 30초 길다(드라이버가 이동 한도를 먼저 알린다 · 이것은 드라이버가 굳었을 때) */
const WD_CALL_TIMEOUT_MS = PAGE_LOAD_TIMEOUT_MS + 30_000
/** 로그인 판정에 쓰는 계정 쿠키 — 이것이 로그인 없는 단계에 보이면 멈춘다 */
export const ACCOUNT_COOKIE_NAMES: readonly string[] = ['NID_AUT', 'NID_SES']

// ─────────────────────────────────────────────────────────
// 순수 함수 — 🔴 하네스(collect-safari-check)가 브라우저 없이 본다
// ─────────────────────────────────────────────────────────

/** 이동 뒤 화면 판정 — 🔴 응답 코드가 없어서 화면 꼴로 본다 */
export type PageBlock = 'protection' | 'forbidden' | 'rate-limit'
export type PageState = { url: string; title: string; texts: string[] }

/** 네이버 계정 보호조치 · 본인 확인 화면의 문구 — 🔴 nid.naver.com 같은 **카페 밖** 화면에서만 본다(글 본문의 같은 낱말에 속지 않는다) */
export const PROTECTION_RE = /보호조치|보호 조치|본인 확인|본인확인|휴대전화 인증|아이디를 보호/
const FORBIDDEN_TITLE_RE = /^\s*(403\b|forbidden|access denied|접근이 (거부|차단|제한))/i
const FORBIDDEN_TEXT_RE = /403 forbidden|\bforbidden\b|access denied|접근이 (거부|차단|제한)되었|비정상적인 (접근|요청)/i
const RATE_TITLE_RE = /^\s*(429\b|too many requests)/i
const RATE_TEXT_RE = /too many requests|요청이 너무 많|잠시 후 다시 (시도|이용)/i
/** 🔴 막힌 화면은 짧다 — 글 본문 · 목록은 이보다 길다. 긴 화면의 낱말로는 막힘을 판정하지 않는다 */
export const SHORT_PAGE_CHARS = 800

/** 🔴 네이버 화면인가 — 끝 글자만 보면 `evilnaver.com` 도 네이버가 된다. 점 경계로 본다 */
export function isNaverHost(host: string): boolean {
  return host === 'naver.com' || host.endsWith('.naver.com')
}

export function inferPageBlock(s: PageState): PageBlock | null {
  let host = ''
  try { host = new URL(s.url).hostname } catch { /* about:blank 등 */ }
  const all = s.texts.join('\n')
  if (host !== 'cafe.naver.com' && isNaverHost(host) && PROTECTION_RE.test(all)) return 'protection'
  // 🔴 제목도 짧은 화면에서만 본다 — 「403 …」으로 시작하는 긴 글 제목에 속지 않는다
  if (all.trim().length >= SHORT_PAGE_CHARS) return null
  if (FORBIDDEN_TITLE_RE.test(s.title) || FORBIDDEN_TEXT_RE.test(all)) return 'forbidden'
  if (RATE_TITLE_RE.test(s.title) || RATE_TEXT_RE.test(all)) return 'rate-limit'
  return null
}

/** 🔴 화면 판정을 보호장치의 숫자로 — 차단기 · 회차 기록 · 알림이 Chrome 때와 같은 길을 지난다. 보호조치도 403(그 카페 차단기)이다 */
export function navigationResponseOf(block: PageBlock | null): NavigationResponse {
  if (block === null) return null
  const status = block === 'rate-limit' ? 429 : 403
  return { status: () => status }
}

/** Playwright `storageState` 의 쿠키 한 줄(세션 발급 도구가 쓰는 꼴) */
export type StorageCookie = {
  name: string; value: string; domain: string; path?: string
  expires?: number; httpOnly?: boolean; secure?: boolean
}
export type WebDriverCookie = {
  name: string; value: string; domain: string; path: string
  secure: boolean; httpOnly: boolean; expiry?: number; sameSite?: string
}

/** 🔴 이 주소에 보낼 수 있는 쿠키만 — `.naver.com` 은 하위 주소 전부, 점 없는 도메인은 그 주소 하나 */
export function cookiesForHost(cookies: readonly StorageCookie[], host: string): StorageCookie[] {
  return cookies.filter((c) => {
    const d = c.domain.toLowerCase()
    if (d.startsWith('.')) return host === d.slice(1) || host.endsWith(d)
    return host === d
  })
}

export function webDriverCookieOf(c: StorageCookie): WebDriverCookie {
  const out: WebDriverCookie = {
    name: c.name, value: c.value, domain: c.domain, path: c.path ?? '/',
    secure: c.secure === true, httpOnly: c.httpOnly === true,
  }
  // 🔴 Playwright 는 세션 쿠키를 -1 로 적는다 — WebDriver 에는 만료를 넘기지 않는다(세션 쿠키)
  if (typeof c.expires === 'number' && c.expires > 0) out.expiry = Math.floor(c.expires)
  return out
}

export function readStorageCookies(path: string): StorageCookie[] {
  const parsed = JSON.parse(readFileSync(path, 'utf-8')) as { cookies?: unknown }
  if (!Array.isArray(parsed.cookies)) throw new Error('세션 파일에 cookies 배열이 없다')
  return (parsed.cookies as StorageCookie[]).filter(isStorageCookie)
}

const isStorageCookie = (c: unknown): c is StorageCookie => {
  const o = c as Partial<StorageCookie> | null
  return typeof o?.name === 'string' && typeof o.value === 'string' && typeof o.domain === 'string'
}

// ─────────────────────────────────────────────────────────
// 세션 정본 되쓰기(S2 ④ · 2026-12-15) — 🔴 순수 판정 + 파일 하나
// ─────────────────────────────────────────────────────────

/** WebDriver 쿠키 → storageState 쿠키 — `webDriverCookieOf` 의 역. 만료가 없으면 세션 쿠키(-1) */
export function storageCookieOf(c: WebDriverCookie): StorageCookie & { sameSite?: string } {
  return {
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    expires: typeof c.expiry === 'number' && c.expiry > 0 ? Math.floor(c.expiry) : -1,
    httpOnly: c.httpOnly === true, secure: c.secure === true,
    ...(typeof c.sameSite === 'string' ? { sameSite: c.sameSite } : {}),
  }
}

/** 🔴 병합 열쇠 = (이름 · 도메인 · 경로). 도메인 앞 점은 뗀다 — 드라이버와 세션 발급 도구의 표기가 다를 수 있다 */
const cookieKeyOf = (c: { name: string; domain: string; path?: string }): string =>
  `${c.name}\u0000${c.domain.toLowerCase().replace(/^\./, '')}\u0000${c.path || '/'}`

/**
 * 🔴 **(이름 · 도메인 · 경로)로 합친다.** 같은 열쇠는 값 · 만료 · 플래그만 새것으로 — 옛 줄의 다른 칸과 도메인 표기는 그대로다.
 *    새 열쇠는 뒤에 붙인다. 세션 파일에만 있는 쿠키(이번 화면에 안 보인 다른 주소)는 그대로 남는다.
 */
export function mergeStorageCookies(
  old: readonly unknown[], fresh: readonly StorageCookie[],
): { cookies: unknown[]; updated: number; added: number } {
  const byKey = new Map(fresh.map((c) => [cookieKeyOf(c), c]))
  const used = new Set<string>()
  let updated = 0
  const cookies = old.map((c) => {
    if (!isStorageCookie(c)) return c
    const k = cookieKeyOf(c)
    const f = byKey.get(k)
    if (f === undefined) return c
    used.add(k)
    const next = { ...c, value: f.value, expires: f.expires, httpOnly: f.httpOnly, secure: f.secure }
    if (next.value !== c.value || next.expires !== c.expires || next.httpOnly !== c.httpOnly || next.secure !== c.secure) updated += 1
    return next
  })
  const extra = fresh.filter((c) => !used.has(cookieKeyOf(c)))
  return { cookies: [...cookies, ...extra], updated, added: extra.length }
}

/** 만료(초)의 크기 — 세션 쿠키(-1 · 없음)는 끝이 없다(세션 파일에서는 저절로 지워지지 않는다). 초 아래는 버린다(드라이버는 정수 초) */
const expiryRank = (e: number | undefined): number => (typeof e === 'number' && e > 0 ? Math.floor(e) : Number.POSITIVE_INFINITY)

export type SessionWriteBackPlan =
  /** `keptDated` — 만료 날짜를 지키려고 덮지 않은 인증 쿠키 이름(③-가) · 값은 없다 */
  | { ok: true; changed: boolean; text: string; updated: number; added: number; keptDated: string[] }
  | { ok: false; reason: string }

/**
 * 🔴 **세션 정본 되쓰기 판정 — 검사 3칸**(S2 ④). 하나라도 실패하면 덮지 않는다.
 *    ① 모양 — 지금 파일이 storageState 모양(`judgeStorageStateShape`) — 합친 결과는 그 모양을 그대로 잇는다
 *    ② 인증 — 이번에 읽은 쿠키에 계정 쿠키(NID_AUT · NID_SES)가 있고, 합친 결과가 `judgeAuthCookies` 를 지난다
 *    ③ 만료 — 계정 쿠키의 만료가 지금 파일보다 당겨지지 않는다(세션 쿠키는 끝이 없다고 본다)
 *    ③-가 만료 날짜 — 지금 파일의 계정 쿠키에 만료 **날짜**가 있는데 새 쿠키에 만료가 없으면(-1 · 세션 쿠키) **그 쿠키는 덮지 않는다**
 *         (옛 값 · 옛 만료를 남기고 이름을 `keptDated` 에 적는다). ③ 은 -1 을 「끝 없음」으로 봐서 이 방향을 통과시킨다 —
 *         그러면 정본에서 날짜가 사라져 `judgeSessionExpiry` 가 그 쿠키를 빼고 세고 「세션 만료 7일 전」 알림이 조용히 꺼진다(12-16 판정 결함 1).
 *    막는 사고: 깨졌거나 로그아웃된 · 곧 끝나는 쿠키가 정본을 덮어 다음 바퀴 전부가 로그인 화면(LOGIN_WALL)이 된다.
 *    🔴 값은 반환 · 사유 어디에도 담지 않는다 — 이름과 수만.
 */
export function planSessionWriteBack(oldText: string, fresh: readonly WebDriverCookie[], nowMs: number): SessionWriteBackPlan {
  if (judgeStorageStateShape(oldText) !== 'ok') return { ok: false, reason: '모양 — 지금 세션 파일이 storageState 모양이 아니다' }
  const freshNames = new Set(fresh.map((c) => c.name))
  const missing = ACCOUNT_COOKIE_NAMES.filter((n) => !freshNames.has(n))
  if (missing.length > 0) return { ok: false, reason: `인증 — 이번에 읽은 쿠키에 ${missing.join(' · ')} 가 없다` }
  const parsed = JSON.parse(oldText) as Record<string, unknown> & { cookies: unknown[] }
  const freshStorage = fresh.filter((c) => isStorageCookie(c)).map(storageCookieOf)
  // ③-가 — 날짜 있는 계정 쿠키를 만료 없는 새 쿠키로 덮지 않는다(그 쿠키만 옛 값 그대로 · 나머지는 합친다)
  const datedAuthKeys = new Set(parsed.cookies.filter(isStorageCookie)
    .filter((c) => ACCOUNT_COOKIE_NAMES.includes(c.name) && typeof c.expires === 'number' && c.expires > 0).map(cookieKeyOf))
  const keptDated = freshStorage.filter((c) => datedAuthKeys.has(cookieKeyOf(c)) && !(typeof c.expires === 'number' && c.expires > 0))
  const merged = mergeStorageCookies(parsed.cookies, freshStorage.filter((c) => !keptDated.includes(c)))
  // 합친 결과는 지금 파일의 다른 칸(origins)을 그대로 두고 쿠키만 늘거나 바뀐다 — ① 을 지난 파일이면 쓸 바이트도 같은 모양이다
  const text = `${JSON.stringify({ ...parsed, cookies: merged.cookies }, null, 2)}\n`
  const mergedCookies = merged.cookies.filter(isStorageCookie)
  const auth = judgeAuthCookies(mergedCookies, nowMs)
  if (!auth.ok) return { ok: false, reason: `인증 — ${auth.reason}` }
  const after = new Map(mergedCookies.map((c) => [cookieKeyOf(c), c]))
  for (const c of parsed.cookies.filter(isStorageCookie)) {
    if (!ACCOUNT_COOKIE_NAMES.includes(c.name)) continue
    const next = after.get(cookieKeyOf(c))
    if (next !== undefined && expiryRank(next.expires) < expiryRank(c.expires)) {
      return { ok: false, reason: `만료 — ${c.name} 의 만료가 지금 파일보다 당겨진다` }
    }
  }
  return {
    ok: true, changed: JSON.stringify(parsed.cookies) !== JSON.stringify(merged.cookies),
    text, updated: merged.updated, added: merged.added, keptDated: [...new Set(keptDated.map((c) => c.name))],
  }
}

/** 같은 디렉터리 임시 파일 → 600 → rename. 실패하면 임시 파일을 지우고 던진다 — 대상은 옛 바이트 그대로다 */
function writeFile600Atomic(target: string, data: string | Buffer): void {
  const tmp = join(dirname(target), `.${basename(target)}.tmp-${process.pid}`)
  try {
    writeFileSync(tmp, data, { mode: SESSION_FILE_MODE })
    chmodSync(tmp, SESSION_FILE_MODE)
    renameSync(tmp, target)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

/**
 * 🔴 **세션 정본 되쓰기** — 수집기가 **정상 종료 회차**에서만 부른다. 검사 3칸(`planSessionWriteBack`)이 하나라도 실패하면
 *    정본 바이트를 건드리지 않는다. 순서: 직전 사본(같은 디렉터리 · 600) → 새 바이트를 같은 디렉터리 임시 파일 → 600 → rename
 *    (세션 발급 도구와 같은 순서). 사본은 하나다(되쓰기마다 덮는다) — 되돌림은 사람이 사본을 정본 이름으로 rename 한다.
 */
export function writeBackSession(path: string, fresh: readonly WebDriverCookie[], now: Date): { written: boolean; reason: string } {
  const oldBytes = readFileSync(path)
  const plan = planSessionWriteBack(oldBytes.toString('utf-8'), fresh, now.getTime())
  if (!plan.ok) return { written: false, reason: plan.reason }
  // 🔴 ③-가 로 남긴 쿠키는 이름만 사유에 적는다(수집기가 이 사유를 로그 한 줄로 찍는다 · 값 미출력)
  const kept = plan.keptDated.length > 0
    ? ` · 만료 날짜 유지 ${plan.keptDated.join(' · ')} — 새 쿠키에 만료가 없어 덮지 않았다`
    : ''
  if (!plan.changed) return { written: false, reason: `바뀐 쿠키가 없다${kept}` }
  writeFile600Atomic(sessionBackupPathOf(path), oldBytes)
  writeFile600Atomic(path, plan.text)
  return { written: true, reason: `검사 3칸 통과 · 바꿈 ${plan.updated} · 더함 ${plan.added}${kept}` }
}

/**
 * 🔴 **사본 정리는 이번 회차가 로그인 상태로 본문을 1편 이상 읽었을 때만**(12-16 판정 결함 6) — 그 회차가 지금 정본이 살아 있다는 증거다.
 *    막는 사고: 실패 회차에서도 지우면 세션이 깨진 채 하루가 지났을 때 되돌릴 사본이 사라진다.
 *    `loggedIn` = 계정 단계 쿠키를 읽었다(`accountCookies` 가 null 이 아니다).
 */
export function sessionBackupPurgeAllowed(input: { loggedIn: boolean; bodyRows: number }): boolean {
  return input.loggedIn && input.bodyRows >= 1
}

/** 🔴 하루 지난 되쓰기 사본을 지운다 — 자격증명 사본을 오래 두지 않는다. 없으면 'none' · 부르는 조건은 `sessionBackupPurgeAllowed` */
export function purgeSessionBackup(path: string, now: Date): 'removed' | 'kept' | 'none' {
  const bak = sessionBackupPathOf(path)
  let mtimeMs: number
  try { mtimeMs = statSync(bak).mtimeMs } catch { return 'none' }
  if (now.getTime() - mtimeMs <= SESSION_BACKUP_KEEP_MS) return 'kept'
  rmSync(bak, { force: true })
  return 'removed'
}

// ─────────────────────────────────────────────────────────
// WebDriver
// ─────────────────────────────────────────────────────────

/** 🔴 WebDriver 오류 — `code` 는 W3C 오류 이름(`timeout` 이면 보호장치가 NETWORK 로 센다) */
export class WebDriverError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`) }
}

type EvalFn = {
  <T>(sel: string, fn: (els: Element[]) => T): Promise<T>
  <T, A>(sel: string, fn: (els: Element[], arg: A) => T, arg: A): Promise<T>
}
export type SafariFrame = { url: () => string; $$eval: EvalFn }
export type CookieMode = 'anon' | 'account'
export type SafariPage = {
  /** 🔴 이동 + 화면 판정. 막힌 화면이면 403/429 꼴 응답을 돌려준다(`navigationResponseOf`) */
  goto: (url: string) => Promise<NavigationResponse>
  /** 마지막 이동이 닿은 주소(넘겨진 뒤) */
  url: () => string
  /** 마지막 이동의 화면 판정 */
  lastBlock: () => PageBlock | null
  $$eval: EvalFn
  /** 같은 출처 iframe — 🔴 부를 때마다 지금 화면에서 다시 찾는다 */
  frames: () => Promise<SafariFrame[]>
  readonly mode: CookieMode
}
export type SafariBrowser = {
  /** `storageState`(세션 파일 경로)가 있으면 계정 단계 창, 없으면 로그인 없는 창 */
  newContext: (o: Record<string, unknown>) => Promise<{ newPage: () => Promise<SafariPage> }>
  /**
   * 🔴 **계정 단계일 때만** 지금 화면에 보이는 쿠키(되쓰기 재료 · `writeBackSession`) — 로그인 없는 단계면 null.
   *    닫기 전에 읽는다. 값은 출력하지 않는다.
   */
  accountCookies: () => Promise<WebDriverCookie[] | null>
  close: () => Promise<void>
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const srv = createServer()
  srv.once('error', reject)
  srv.listen(0, '127.0.0.1', () => {
    const addr = srv.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    srv.close(() => (port > 0 ? resolve(port) : reject(new Error('빈 포트를 못 찾았다'))))
  })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 지금 화면 판정 재료 — 위 화면과 같은 출처 iframe 의 글자(앞 4000자) */
const STATE_SCRIPT = `
const cap = (s) => (s || '').slice(0, 4000);
const out = { url: location.href, title: document.title || '', texts: [cap(document.body ? document.body.innerText : '')] };
const fr = document.querySelectorAll('iframe');
for (let i = 0; i < fr.length; i += 1) {
  try { const d = fr[i].contentDocument; if (d && d.body) out.texts.push(cap(d.body.innerText)); } catch (e) { /* 다른 출처 */ }
}
return out;`

/** 같은 출처 iframe 목록 — 순번과 주소 */
const FRAMES_SCRIPT = `
const out = [];
const fr = document.querySelectorAll('iframe');
for (let i = 0; i < fr.length; i += 1) {
  try { const d = fr[i].contentDocument; if (d) out.push({ index: i, url: fr[i].contentWindow.location.href }); } catch (e) { /* 다른 출처 */ }
}
return out;`

/**
 * 🔴 **떠 있는 Safari 가 자동화 연결에 답하지 않는 오류인가**(2026-12-21) — 이 문구 하나만 다시 여는 대상이다.
 *    보조 Mac 재부팅(12-20 20:43) 뒤 5바퀴 × 4곳 20회가 전부 이 문구였고, Safari 를 끄자 다음 세션이 바로 열렸다.
 *    원격 자동화 꺼짐 · 다른 세션 · 드라이버 무응답(`timeout`)은 Safari 를 꺼도 낫지 않는다 — 여기서 거짓이고 바로 실패한다.
 */
export const isStaleSafariError = (e: unknown): boolean => e instanceof WebDriverError
  && e.code === 'session not created' && /timed out while connecting to a Safari instance/i.test(e.message)

/** 끈 Safari 가 사라지기를 기다리는 한도 */
const SAFARI_QUIT_WAIT_MS = 10_000

/**
 * 🔴 **이 사용자의 Safari 를 끈다** — 사라진 것을 확인하면 true. 상시 호스트의 Safari 는 수집 전용이라는 전제다:
 *    부르는 쪽은 바퀴 실행기가 띄운 정기 회차뿐이다(`launchSafari` 의 `quitStaleSafari` · 손 실행은 넘기지 않는다).
 */
export async function quitSafari(): Promise<boolean> {
  const mine = ['-x', '-U', String(process.getuid?.() ?? ''), 'Safari']
  const alive = (): boolean => spawnSync('/usr/bin/pgrep', mine, { stdio: 'ignore' }).status === 0
  for (const signal of ['-TERM', '-KILL']) {
    spawnSync('/usr/bin/pkill', [signal, ...mine], { stdio: 'ignore' })
    const until = Date.now() + SAFARI_QUIT_WAIT_MS
    while (alive() && Date.now() < until) await sleep(250)
    if (!alive()) return true
  }
  return false
}

export type LaunchSafariOptions = {
  log?: (line: string) => void
  /** 🔴 넘기면 답하지 않는 Safari 를 끄고 **한 번만** 다시 연다. 안 넘기면 Safari 를 끄지 않는다(손 실행 · 사람이 쓰는 Safari) */
  quitStaleSafari?: () => Promise<boolean>
}

/** 🔴 **수집 브라우저를 연다** — 답하지 않는 Safari 는 끄고 한 번만 다시(`isStaleSafariError`). 정상이면 Safari 를 끄지 않는다 */
export async function launchSafari(
  opts: LaunchSafariOptions = {}, open: (o: LaunchSafariOptions) => Promise<SafariBrowser> = openSafari,
): Promise<SafariBrowser> {
  try {
    return await open(opts)
  } catch (e) {
    const cause = e instanceof Error ? e.cause : undefined
    if (opts.quitStaleSafari === undefined || !isStaleSafariError(cause)) throw e
    opts.log?.('  🔁 Safari 가 자동화 연결에 답하지 않는다 — Safari 를 끄고 한 번만 다시 연다')
    if (!(await opts.quitStaleSafari())) throw e
    const browser = await open(opts)
    opts.log?.('  🟢 다시 열었다')
    return browser
  }
}

/**
 * 🔴 **Safari 세션 하나를 연다.** safaridriver 를 이 프로세스가 직접 띄우고(launchd 아래에서도 된다 — 12-14 14:05 실측), 세션 하나를 연다.
 *    실패 사유: safaridriver 가 꺼져 있다(`sudo safaridriver --enable`) · Safari 「원격 자동화 허용」이 꺼져 있다 ·
 *    다른 자동화 세션이 이미 붙어 있다(Safari 는 하나만 받는다) · Safari 를 켠 뒤 설정을 바꾸고 재시작하지 않았다(⌘Q).
 */
async function openSafari(opts: LaunchSafariOptions): Promise<SafariBrowser> {
  const log = opts.log ?? (() => {})
  const port = await freePort()
  const driver: ChildProcess = spawn(SAFARIDRIVER_PATH, ['-p', String(port)], { stdio: 'ignore' })
  const killDriver = () => { if (driver.exitCode === null) driver.kill() }
  process.once('exit', killDriver)
  const base = `http://127.0.0.1:${port}`

  const wd = async (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> => {
    let r: Response
    try {
      r = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(WD_CALL_TIMEOUT_MS),
      })
    } catch (e) {
      // 🔴 한도를 넘겨 끊긴 요청은 DOMException(TimeoutError · `code` 가 숫자)이다 — 드라이버의 시간 초과와 같은 이름으로 바꿔
      //    보호장치가 NETWORK 로 센다(그대로 던지면 분류가 숫자 `code` 에서 깨졌다)
      const name = (e as { name?: unknown } | null)?.name
      if (name === 'TimeoutError' || name === 'AbortError') throw new WebDriverError('timeout', `드라이버가 ${WD_CALL_TIMEOUT_MS}ms 안에 답하지 않았다`)
      throw e
    }
    const j = (await r.json().catch(() => ({}))) as { value?: unknown }
    if (!r.ok) {
      const v = (j.value ?? {}) as { error?: string; message?: string }
      throw new WebDriverError(v.error ?? `http ${r.status}`, (v.message ?? '').slice(0, 300))
    }
    return j.value
  }

  // 드라이버가 뜰 때까지(보통 0.3초)
  const readyBy = Date.now() + 10_000
  for (;;) {
    try { await wd('GET', '/status'); break } catch (e) {
      if (driver.exitCode !== null) throw new Error(`safaridriver 가 바로 끝났다(exit ${driver.exitCode}) — sudo safaridriver --enable 이 필요할 수 있다`)
      if (Date.now() > readyBy) { killDriver(); throw new Error(`safaridriver 가 10초 안에 뜨지 않았다 — ${e instanceof Error ? e.message : String(e)}`) }
      await sleep(150)
    }
  }
  let sessionId: string
  try {
    const v = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })) as { sessionId?: string }
    if (typeof v.sessionId !== 'string') throw new Error('세션 id 가 없다')
    sessionId = v.sessionId
  } catch (e) {
    killDriver()
    throw new Error(`Safari 자동화 세션을 못 열었다 — ${e instanceof Error ? e.message : String(e)}`
      + ' (Safari 「원격 자동화 허용」 · 다른 자동화 세션 · ⌘Q 재시작을 확인한다)', { cause: e })
  }
  const S = `/session/${sessionId}`
  await wd('POST', `${S}/timeouts`, { pageLoad: PAGE_LOAD_TIMEOUT_MS, script: 15_000, implicit: 0 })
  log(`  브라우저: Safari (safaridriver :${port})`)

  const exec = (script: string, args: unknown[] = []) => wd('POST', `${S}/execute/sync`, { script, args })
  const currentHost = async (): Promise<string> => {
    try { return new URL(String(await wd('GET', `${S}/url`))).hostname } catch { return '' }
  }
  const visibleCookieNames = async (): Promise<string[]> =>
    ((await wd('GET', `${S}/cookie`)) as { name: string }[]).map((c) => c.name)

  /** 🔴 세션 하나의 쿠키 단계 — 처음은 빈 쿠키(로그인 없음) */
  let mode: CookieMode = 'anon'
  let accountCookies: StorageCookie[] = []
  /** 계정 단계에서 이미 넣은 주소 — 주소마다 한 번 */
  const seededHosts = new Set<string>()

  const seedCookiesHere = async (host: string): Promise<void> => {
    if (seededHosts.has(host)) return
    let failed = 0
    for (const c of cookiesForHost(accountCookies, host)) {
      try { await wd('POST', `${S}/cookie`, { cookie: webDriverCookieOf(c) }) } catch { failed += 1 }
    }
    seededHosts.add(host)
    const names = await visibleCookieNames()
    const missing = ACCOUNT_COOKIE_NAMES.filter((n) => !names.includes(n))
    if (missing.length > 0) throw new Error(`계정 쿠키를 넣지 못했다(${host} · 빠짐 ${missing.join(' · ')} · 실패 ${failed}) — 세션 파일을 확인한다`)
  }

  /** 네이버 첫 화면으로 — 쿠키를 넣을 네이버 화면이 없을 때만(사람이 브라우저를 여는 자리 · 카페 요청이 아니다) */
  const openPortal = async (): Promise<void> => {
    try { await wd('POST', `${S}/url`, { url: 'https://www.naver.com/' }) } catch (e) {
      if (!(e instanceof WebDriverError && e.code === 'timeout')) throw e
    }
  }

  const enterMode = async (want: CookieMode): Promise<void> => {
    if (want === mode) return
    const host = await currentHost()
    if (want === 'account') {
      // 🔴 쿠키는 그 도메인 화면에서만 넣을 수 있다 — 네이버 화면이 아니면 네이버 첫 화면에서 넣는다
      if (!isNaverHost(host)) await openPortal()
      mode = 'account'
      try {
        await seedCookiesHere(await currentHost())
      } catch (e) {
        // 지금 화면(카페)에서 `.naver.com` 쿠키를 받지 않으면 네이버 첫 화면에서 한 번 더 — 거기서도 안 되면 멈춘다
        if ((await currentHost()) === 'www.naver.com') throw e
        seededHosts.clear()
        await openPortal()
        await seedCookiesHere(await currentHost())
      }
      return
    }
    // 로그인 없는 단계로 — 지금 화면에 보이는 쿠키(.naver.com 포함)를 지우고 확인한다
    if (isNaverHost(host)) await wd('DELETE', `${S}/cookie`)
    const left = (await visibleCookieNames()).filter((n) => ACCOUNT_COOKIE_NAMES.includes(n))
    if (left.length > 0) throw new Error(`로그인 없는 창으로 바꾸지 못했다 — 계정 쿠키 ${left.join(' · ')} 가 남았다`)
    mode = 'anon'
    seededHosts.clear()
  }

  const evalIn = (frameIndex: number | null): EvalFn => (async (sel: string, fn: (els: Element[], arg?: unknown) => unknown, arg?: unknown) => {
    const doc = frameIndex === null
      ? 'document'
      : `(function () { const f = document.querySelectorAll('iframe')[${frameIndex}]; if (!f || !f.contentDocument) throw new Error('프레임이 사라졌다'); return f.contentDocument })()`
    return exec(`const els = Array.from(${doc}.querySelectorAll(arguments[0])); return (${fn.toString()})(els, arguments[1]);`, [sel, arg ?? null])
  }) as EvalFn

  const makePage = (pageMode: CookieMode): SafariPage => {
    let lastUrl = 'about:blank'
    let lastBlock: PageBlock | null = null
    return {
      mode: pageMode,
      url: () => lastUrl,
      lastBlock: () => lastBlock,
      async goto(url: string): Promise<NavigationResponse> {
        await enterMode(pageMode)
        let timedOut: WebDriverError | null = null
        try { await wd('POST', `${S}/url`, { url }) } catch (e) {
          if (!(e instanceof WebDriverError && e.code === 'timeout')) throw e
          timedOut = e
        }
        const state = (await exec(STATE_SCRIPT)) as PageState
        // 🔴 로드 한도를 넘겼고 화면에 글자도 없으면 연결 실패다(보호장치가 NETWORK 로 센다)
        if (timedOut !== null && state.texts.every((t) => t.trim() === '')) throw timedOut
        lastUrl = state.url
        lastBlock = inferPageBlock(state)
        const host = (() => { try { return new URL(state.url).hostname } catch { return '' } })()
        if (pageMode === 'account' && lastBlock === null && isNaverHost(host)) await seedCookiesHere(host)
        if (pageMode === 'anon') {
          // 🔴 로그인 없는 요청에 계정 쿠키가 실려 갔으면 그 회차를 멈춘다(창이 섞이면 계정 300 밖 요청이 계정 요청이 된다)
          const leaked = (await visibleCookieNames()).filter((n) => ACCOUNT_COOKIE_NAMES.includes(n))
          if (leaked.length > 0) throw new Error(`로그인 없는 창에 계정 쿠키 ${leaked.join(' · ')} 가 있다 — 멈춘다`)
        }
        return navigationResponseOf(lastBlock)
      },
      $$eval: evalIn(null),
      async frames(): Promise<SafariFrame[]> {
        const list = (await exec(FRAMES_SCRIPT)) as { index: number; url: string }[]
        return list.map((f) => ({ url: () => f.url, $$eval: evalIn(f.index) }))
      },
    }
  }

  return {
    async newContext(o: Record<string, unknown>) {
      const sessionPath = typeof o.storageState === 'string' ? o.storageState : null
      if (sessionPath !== null) {
        accountCookies = readStorageCookies(sessionPath)
        log(`  계정 쿠키 ${accountCookies.length}개를 읽었다(값은 출력하지 않는다)`)
      }
      return { newPage: async () => makePage(sessionPath === null ? 'anon' : 'account') }
    },
    async accountCookies() {
      if (mode !== 'account') return null
      const v = await wd('GET', `${S}/cookie`)
      return Array.isArray(v) ? (v as WebDriverCookie[]).filter((c) => isStorageCookie(c)) : null
    },
    async close() {
      try { await wd('DELETE', S) } catch { /* 이미 닫혔다 */ }
      killDriver()
    },
  }
}
