/**
 * 지금 화면이 앱 안인가 — 판정은 이 파일만 한다.
 *
 * 앱은 브라우저 이름(User-Agent) 뒤에 `SoranApp/<판>` 을 붙인다.
 * 🔴 누구나 흉내 낼 수 있는 값이다. 화면과 로그인 길을 고르는 데만 쓰고 권한을 주는 데 쓰지 않는다.
 */
export function isAppShell(userAgent: string | null | undefined): boolean {
  return /\bSoranApp\/\d/.test(userAgent ?? '')
}
