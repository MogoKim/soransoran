/**
 * 격리 DB 검사 전용 — 로그인한 사람을 정해 두고 화면 쿼리 · 서버 액션을 그대로 부르기 위한 대역.
 * `scripts/tsconfig.viewer.json` 이 `@/lib/auth` 와 `next/headers` 를 이 파일로 잇는다.
 *
 * 🔴 대역은 세션의 회원 번호와 빈 요청 머리뿐이다. 가입 확인 · 횟수 제한 · 쿼리는 전부 실제 코드다.
 * 🔴 값은 globalThis 에 둔다 — 검사(.mts)와 src(.ts)가 이 파일을 따로 읽어도 같은 사람을 본다.
 */
const store = globalThis as { __soranViewerId?: string | null }

export function setViewer(userId: string | null): void {
  store.__soranViewerId = userId
}

export async function auth(): Promise<{ user: { id: string } } | null> {
  return store.__soranViewerId ? { user: { id: store.__soranViewerId } } : null
}

export const headers = () => new Headers()
