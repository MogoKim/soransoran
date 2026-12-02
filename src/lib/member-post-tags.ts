/**
 * 회원이 글쓰기에서 고른 태그를 받아들일지 — 서버 액션(createPost)이 저장 전에 부른다. DB 를 모르는 순수 함수다.
 *
 * 🔴 거절이지 고쳐 주기가 아니다. 회원 화면은 3개까지만 고르게 하고 표에 있는 것만 보이므로,
 *    그 밖의 값은 화면을 거치지 않은 요청이다. 몰래 잘라 저장하면 무엇이 저장됐는지 아무도 모른다.
 *    (자동 판정의 태그는 반대로 "모르면 버린다" — 진열 정보라 글을 세우지 않는다. 그쪽은 05 의 몫이다)
 */
export const MAX_MEMBER_POST_TAGS = 3

export const MEMBER_TAG_TOO_MANY = `태그는 ${MAX_MEMBER_POST_TAGS}개까지 붙일 수 있어요.`
export const MEMBER_TAG_UNKNOWN = '붙일 수 없는 태그가 있어요. 다시 골라 주세요.'

type Ok<T> = { ok: true } & T
type Fail = { ok: false; error: string }

/** 폼 값 → 태그 slug 목록(빈 값 · 같은 값은 하나로). 3개를 넘으면 거절 — DB 를 묻기 전에 자른다 */
export function normalizeMemberTagSlugs(raw: readonly unknown[]): Ok<{ slugs: string[] }> | Fail {
  const slugs = [...new Set(raw.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))]
  if (slugs.length > MAX_MEMBER_POST_TAGS) return { ok: false, error: MEMBER_TAG_TOO_MANY }
  return { ok: true, slugs }
}

/**
 * slug → 태그 id. 표(켜 둔 Tag 행)에 없는 것이 하나라도 있으면 거절.
 * @param table 켜 둔 Tag 행 중 이 slug 들에 해당하는 것(부르는 쪽이 `active: true` 로 읽는다)
 */
export function resolveMemberTagIds(
  slugs: readonly string[],
  table: readonly { id: string; slug: string }[],
): Ok<{ tagIds: string[] }> | Fail {
  const idOf = new Map(table.map((t) => [t.slug, t.id]))
  const tagIds: string[] = []
  for (const slug of slugs) {
    const id = idOf.get(slug)
    if (!id) return { ok: false, error: MEMBER_TAG_UNKNOWN }
    tagIds.push(id)
  }
  return { ok: true, tagIds }
}
