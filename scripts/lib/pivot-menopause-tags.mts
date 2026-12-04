/**
 * 옛 갱년기톡 공개 글에 `#갱년기` 태그 붙이기(설계 3절 「옛 갱년기톡 75편 → PostTag 75행」) — 🔴 순수 계획.
 *
 *   더하기만: PostTag(postId, 갱년기 tagId, source OPERATOR) 행. 글 행 · 주소 · 다른 태그는 한 글자도 쓰지 않는다.
 *   되돌림은 이 도구가 **만든** 행만 지운다 — 장부의 (postId, tagId, createdAt) 가 지금 행과 같을 때만.
 */
import type { BoardType, PostStatus, PostTagSource, Prisma } from '@prisma/client'

import { POST_ID_SHAPE } from './pivot-write-guard.mjs'

export const TAGS_TOOL = 'pivot-menopause-tags'

/**
 * 🔴 태그 표 정본은 `src/lib/tags.ts`(#930 · feat/pivot-05-judge) 의 `['menopause', '갱년기']` 줄이다.
 *    이 브랜치 기준(feat/pivot)에는 아직 그 파일이 없어 값을 여기 적는다 — check:pivot-menopause-tags 가
 *    그 파일이 생기면 같은 값인지 대조한다. DB 행은 `tag:sync` 가 그 표에서 만든다(이 도구는 Tag 를 만들지 않는다).
 */
export const MENOPAUSE_TAG = { slug: 'menopause', label: '갱년기' } as const

export const TAG_SOURCE: PostTagSource = 'OPERATOR'

/** 대상 — 옛 갱년기톡의 공개 글 */
export const TAG_TARGET_WHERE = { boardType: 'MENOPAUSE', status: 'PUBLISHED' } as const satisfies Prisma.PostWhereInput

export type TagRow = { id: string; slug: string; label: string; active: boolean }

/** 갱년기 Tag 행 판정 — 없으면 「tag:sync 먼저」로 멈춘다 · 이름이 다르거나 꺼져 있어도 멈춘다 */
export function judgeTagRow(row: TagRow | null): { ok: true; tagId: string } | { ok: false; problem: string } {
  if (row === null) return { ok: false, problem: `Tag(slug=${MENOPAUSE_TAG.slug}) 행이 없다 — tag:sync 먼저(npm run tag:sync -- --execute · #930)` }
  if (row.label !== MENOPAUSE_TAG.label) return { ok: false, problem: `Tag(${row.slug}) 이름이 '${row.label}' 이다 — 정본 '${MENOPAUSE_TAG.label}' 와 다르다(tag:sync 먼저)` }
  if (!row.active) return { ok: false, problem: `Tag(${row.slug}) 가 꺼져 있다(active=false) — 붙이지 않는다` }
  return { ok: true, tagId: row.id }
}

export type TagTargetRow = { id: string; boardType: BoardType; status: PostStatus }

export type TagExecutePlan = {
  add: string[]
  /** 이미 그 태그가 있다 — 건너뛴다(두 번 실행 안전) */
  already: string[]
  notFound: string[]
  /** 옛 갱년기톡 공개 글이 아니다(그 사이 숨김 · 이동) — 붙이지 않는다 */
  notTarget: { id: string; boardType: BoardType; status: PostStatus }[]
}

export function planTagExecute(ids: readonly string[], rows: readonly TagTargetRow[], tagged: ReadonlySet<string>): TagExecutePlan {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const plan: TagExecutePlan = { add: [], already: [], notFound: [], notTarget: [] }
  for (const id of ids) {
    const r = byId.get(id)
    if (r === undefined) plan.notFound.push(id)
    else if (r.boardType !== TAG_TARGET_WHERE.boardType || r.status !== TAG_TARGET_WHERE.status) plan.notTarget.push({ id, boardType: r.boardType, status: r.status })
    else if (tagged.has(id)) plan.already.push(id)
    else plan.add.push(id)
  }
  return plan
}

export type TagLedgerKind = 'intent' | 'created'
export type TagLedgerEntry = {
  v: 1; tool: typeof TAGS_TOOL; kind: TagLedgerKind; postId: string; tagId: string; source: PostTagSource
  /** created 줄만 — DB 가 찍은 PostTag.createdAt(되돌림이 "이 도구가 만든 그 행" 인지 대조한다) */
  createdAt?: string
  at: string
}

export function tagEntry(kind: TagLedgerKind, postId: string, tagId: string, at: Date, createdAt?: Date): TagLedgerEntry {
  return { v: 1, tool: TAGS_TOOL, kind, postId, tagId, source: TAG_SOURCE, ...(createdAt ? { createdAt: createdAt.toISOString() } : {}), at: at.toISOString() }
}

export type CreatedRow = { postId: string; tagId: string; createdAt: string }

/**
 * 장부 읽기 — 되돌릴 행 = created 줄. intent 만 있고 created 가 없는 글은 "커밋됐는지 모름" 으로 따로 보인다(지우지 않는다).
 * 🔴 모양이 틀린 줄 · 다른 도구 줄 · source 가 OPERATOR 아닌 줄 → problems.
 */
export function parseTagLedger(rows: readonly unknown[]): { created: CreatedRow[]; intentOnly: string[]; problems: string[] } {
  const created = new Map<string, CreatedRow>()
  const intents = new Set<string>()
  const problems: string[] = []
  rows.forEach((r, i) => {
    const e = r as Partial<TagLedgerEntry> | null
    const at = `${i + 1}번째 장부 줄`
    if (e === null || typeof e !== 'object' || e.v !== 1 || e.tool !== TAGS_TOOL) { problems.push(`${at}: 이 도구의 장부 줄이 아니다`); return }
    if (typeof e.postId !== 'string' || !POST_ID_SHAPE.test(e.postId)) { problems.push(`${at}: 글 id 모양이 아니다`); return }
    if (typeof e.tagId !== 'string' || e.tagId === '') { problems.push(`${at}: tagId 가 없다`); return }
    if (e.source !== TAG_SOURCE) { problems.push(`${at}: source 가 ${TAG_SOURCE} 가 아니다`); return }
    const key = `${e.postId}:${e.tagId}`
    if (e.kind === 'intent') { intents.add(key); return }
    if (e.kind !== 'created') { problems.push(`${at}: kind 를 모른다`); return }
    if (typeof e.createdAt !== 'string' || Number.isNaN(Date.parse(e.createdAt))) { problems.push(`${at}: createdAt 이 없다`); return }
    const prev = created.get(key)
    if (prev !== undefined && prev.createdAt !== e.createdAt) { problems.push(`${at}: 같은 행에 createdAt 이 둘이다`); return }
    created.set(key, { postId: e.postId, tagId: e.tagId, createdAt: e.createdAt })
  })
  const intentOnly = [...intents].filter((k) => !created.has(k)).map((k) => k.split(':')[0]!)
  return { created: [...created.values()].sort((a, b) => a.postId.localeCompare(b.postId)), intentOnly, problems }
}

export type CurrentPostTag = { postId: string; tagId: string; source: PostTagSource; createdAt: Date }

export type TagRestorePlan = {
  /** 지울 것 — 지금 행이 장부의 그 행(source · createdAt 같음) */
  remove: CreatedRow[]
  /** 이미 없다 — 건너뛴다(두 번 실행 안전) */
  gone: CreatedRow[]
  /** 지금 행이 장부와 다르다(다른 손이 다시 붙였다) — 지우지 않는다 */
  changed: CreatedRow[]
}

export function planTagRestore(created: readonly CreatedRow[], current: readonly CurrentPostTag[]): TagRestorePlan {
  const byKey = new Map(current.map((c) => [`${c.postId}:${c.tagId}`, c]))
  const plan: TagRestorePlan = { remove: [], gone: [], changed: [] }
  for (const row of created) {
    const c = byKey.get(`${row.postId}:${row.tagId}`)
    if (c === undefined) plan.gone.push(row)
    else if (c.source === TAG_SOURCE && c.createdAt.toISOString() === row.createdAt) plan.remove.push(row)
    else plan.changed.push(row)
  }
  return plan
}

export function defaultTagLedgerPath(idsPath: string): string {
  return `${idsPath.replace(/\.txt$/, '')}.ledger.jsonl`
}
