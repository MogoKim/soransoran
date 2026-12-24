/**
 * IndexNow — 새로 공개된 색인 대상 글을 검색엔진에 한 번 알린다(Vercel cron 10분마다 · `/api/internal/indexnow`).
 *
 * 🔴 새 글 1회 알림이다. 갱신(새 댓글 · 수정)은 sitemap lastmod 가 맡는다.
 *    기준은 공개 시각(`publishAt ?? createdAt` — 공개 시각을 읽는 다른 자리와 같은 식) 하나다.
 *    `postLastModified`(마지막 댓글 때) · 글 수정 시각 칸(조회 · 공감에도 움직인다)을 쓰면 Persona 댓글이 달릴 때마다
 *    같은 주소를 하루 여러 번 다시 보낸다 — 검색엔진에는 스팸 신호다(SEO 정책 원칙 7 · §5 재제출 남발 금지).
 * 🔴 자동(Persona) 글은 공개 순간 아직 검색 자격이 없다(글자 자격 · post-visibility). 그 글은 **자격이 생긴 때**
 *    (searchEligibleAt · 1시간 cron 이 채운다)가 검색에 처음 알리는 때다 — 창 OR 의 세 번째 분기. 채움은 글당 한 번이라
 *    글당 1회 알림이 그대로다(재제출 남발 아님 · 2026-12-23 🟣 A4).
 * 🔴 창은 최근 12분(cron 10분 + 여유 2분) · 상태를 저장하지 않는다 — 같은 주소는 많아야 두 번 나간다.
 * 🔴 글 범위는 search-targets.ts 의 SEARCH_TARGET_POST_WHERE 하나다 — sitemap · RSS 와 같다.
 * 🔴 키(env INDEXNOW_KEY)가 없거나 색인 스위치(SORAN_ALLOW_INDEXING)가 꺼져 있으면 요청 0 · 로그 한 줄.
 *    robots 가 막은 주소를 다른 길로 알리지 않는다.
 * 🔴 실패는 막지 않는다 — 상태 코드만 로그에 남긴다. 다음 실행이 같은 창을 다시 보지 않으므로 재시도도 없다.
 * 🔴 DB 는 읽기만 한다(findMany · id · boardType).
 */
import type { PrismaClient } from '@prisma/client'
import { SITE } from '@/lib/brand'
import { validCleanupAuthorization } from '@/lib/post-exposure-cleanup'
import { searchEligibleWithinWhere } from '@/lib/post-visibility'
import { SEARCH_TARGET_POST_WHERE, isIndexingAllowed, searchTargetPostUrl, type EnvLike } from '@/lib/search-targets'

type Db = Pick<PrismaClient, 'post'>

/** 알림 창 — cron 간격 10분 + 여유 2분 */
export const INDEXNOW_WINDOW_MS = 12 * 60 * 1000
/** 한 번에 보내는 주소 수 상한 */
export const INDEXNOW_MAX_URLS = 1000
/** 요청 하나의 타임아웃 */
export const INDEXNOW_TIMEOUT_MS = 10_000
/** 받는 곳 — 공용 IndexNow(빙 등) · 네이버 서치어드바이저 */
export const INDEXNOW_ENDPOINTS = ['https://api.indexnow.org/indexnow', 'https://searchadvisor.naver.com/indexnow'] as const
/** 키 파일 주소 */
export const INDEXNOW_KEY_PATH = '/indexnow-key.txt'

/** IndexNow 키 꼴 — 영문 · 숫자 · `-` 8~128자(프로토콜 규격) */
const KEY_RE = /^[A-Za-z0-9-]{8,128}$/

/** 읽는 칸 — INDEXNOW_KEY · SORAN_ALLOW_INDEXING · CRON_SECRET */
type Env = EnvLike

/** 쓸 수 있는 키 — 없거나 꼴이 틀리면 null */
export function indexNowKey(env: Env = process.env): string | null {
  const key = env.INDEXNOW_KEY?.trim()
  return key && KEY_RE.test(key) ? key : null
}

/** 창의 시작 — 이 시각 이상 · now 이하에 공개된 글만 보낸다 */
export function indexNowWindowStart(now: Date): Date {
  return new Date(now.getTime() - INDEXNOW_WINDOW_MS)
}

/**
 * 창 안에 새로 공개됐거나 새로 검색 자격을 얻은 색인 대상 글. 미래 공개 시각(예약)은 now 를 넘으므로 빠진다.
 * 🔴 자동 글은 자격이 생긴 때가 검색에 처음 알리는 때다 · 글당 1회(채움은 한 번).
 */
export function newlyPublishedWhere(now: Date) {
  const range = { gte: indexNowWindowStart(now), lte: now }
  return {
    AND: [
      SEARCH_TARGET_POST_WHERE,
      { OR: [{ publishAt: range }, { publishAt: null, createdAt: range }, searchEligibleWithinWhere(range)] },
    ],
  }
}

/** 창 안에 새로 공개된 글의 주소 — 최대 1000개 */
export async function newlyPublishedUrls(db: Db, now: Date): Promise<string[]> {
  const posts = await db.post.findMany({
    where: newlyPublishedWhere(now),
    select: { id: true, boardType: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: INDEXNOW_MAX_URLS,
  })
  return posts.map(searchTargetPostUrl)
}

/** 보내는 본문 — 프로토콜의 JSON 꼴 */
export function indexNowPayload(key: string, urlList: readonly string[]) {
  return {
    host: new URL(SITE.url).host,
    key,
    keyLocation: `${SITE.url}${INDEXNOW_KEY_PATH}`,
    urlList: [...urlList],
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<{ status: number }>

export type IndexNowSubmitResult = { endpoint: string; status: number | null }

/** 두 곳에 보낸다. 실패는 막지 않는다 — status null 이 네트워크 실패 · 타임아웃이다 */
export async function submitIndexNow(
  key: string,
  urlList: readonly string[],
  deps: { fetch: Fetch; log: (line: string) => void },
): Promise<IndexNowSubmitResult[]> {
  if (urlList.length === 0) return []
  const body = JSON.stringify(indexNowPayload(key, urlList))
  return Promise.all(
    INDEXNOW_ENDPOINTS.map(async (endpoint) => {
      try {
        const res = await deps.fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body,
          signal: AbortSignal.timeout(INDEXNOW_TIMEOUT_MS),
        })
        deps.log(`indexnow: ${endpoint} ${res.status} · 주소 ${urlList.length}개`)
        return { endpoint, status: res.status }
      } catch (error) {
        deps.log(`indexnow: ${endpoint} 실패(${error instanceof Error ? error.name : 'unknown'}) · 주소 ${urlList.length}개`)
        return { endpoint, status: null }
      }
    }),
  )
}

export type IndexNowCronResult = {
  status: number
  body:
    | { ok: false }
    | { ok: true; skipped: 'no-key' | 'indexing-off' }
    | { ok: true; urls: number; results: IndexNowSubmitResult[] }
}

/** cron 한 번 — 인증 → 키 → 색인 스위치 → 글 → 보내기 */
export async function runIndexNowCron(input: {
  authorization: string | null
  env: Env
  db: Db
  now?: Date
  fetch?: Fetch
  log?: (line: string) => void
}): Promise<IndexNowCronResult> {
  const log = input.log ?? ((line: string) => console.log(line))
  if (!validCleanupAuthorization(input.authorization, input.env.CRON_SECRET)) return { status: 401, body: { ok: false } }

  const key = indexNowKey(input.env)
  if (!key) {
    log('indexnow: INDEXNOW_KEY 없음 — 건너뜀')
    return { status: 200, body: { ok: true, skipped: 'no-key' } }
  }
  if (!isIndexingAllowed(input.env)) {
    log('indexnow: 색인 스위치 꺼짐(SORAN_ALLOW_INDEXING) — 건너뜀')
    return { status: 200, body: { ok: true, skipped: 'indexing-off' } }
  }

  let urls: string[]
  try {
    urls = await newlyPublishedUrls(input.db, input.now ?? new Date())
  } catch {
    log('indexnow: 글을 읽지 못함 — 건너뜀')
    return { status: 500, body: { ok: false } }
  }
  const results = await submitIndexNow(key, urls, { fetch: input.fetch ?? fetch, log })
  return { status: 200, body: { ok: true, urls: urls.length, results } }
}
