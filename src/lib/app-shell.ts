/**
 * 지금 화면이 앱 안인가 — 판정도, 앱에 부탁하는 일도 이 파일만 한다.
 *
 * 앱은 브라우저 이름(User-Agent) 뒤에 `SoranApp/<판>` 을 붙인다.
 * 🔴 누구나 흉내 낼 수 있는 값이다. 화면과 로그인 길을 고르는 데만 쓰고 권한을 주는 데 쓰지 않는다.
 */
export function isAppShell(userAgent: string | null | undefined): boolean {
  return /\bSoranApp\/\d/.test(userAgent ?? '')
}

type AppSharePlugin = { share: (options: { title: string; url: string }) => Promise<unknown> }

/** 앱이 화면에 넣어 준 공유 창. 브라우저 · 공유가 없는 옛 앱이면 undefined */
export function appShare(): AppSharePlugin | undefined {
  if (typeof window === 'undefined' || !isAppShell(navigator.userAgent)) return undefined
  return (window as { Capacitor?: { Plugins?: { Share?: AppSharePlugin } } }).Capacitor?.Plugins?.Share
}
