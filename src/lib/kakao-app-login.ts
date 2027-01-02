import { preloadKakaoSdk } from '@/lib/share-link'

/**
 * 앱 안에서 카카오 로그인 시작 — 카카오 공식 JS SDK 가 카카오톡을 연다.
 *
 * 앱 속 화면에서는 카카오 로그인 화면이 「카카오톡으로 로그인」 버튼을 숨긴다. 그래서 앱에서만 이 길로 시작한다.
 * 돌아오는 주소와 확인값(state)은 우리 서버가 만든 로그인 주소에서 꺼내 쓴다. 여기서 만들지 않는다 —
 * 서버가 쿠키에 담아 둔 값과 같아야 로그인이 끝난다(src/lib/auth.ts appHandlers).
 */
/** 로그인 버튼이 보일 때 미리 받아 둔다 */
export const prepareKakaoAppLogin = preloadKakaoSdk

const SDK_WAIT_MS = 5_000

async function readySdk() {
  preloadKakaoSdk()
  for (let waited = 0; waited < SDK_WAIT_MS; waited += 100) {
    if (window.Kakao?.isInitialized()) return window.Kakao
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return undefined
}

export async function startKakaoAppLogin(authorizeUrl: string): Promise<void> {
  const params = new URL(authorizeUrl).searchParams
  const redirectUri = params.get('redirect_uri')
  const state = params.get('state')
  const kakao = redirectUri && state ? await readySdk() : undefined
  if (kakao?.Auth && redirectUri && state) {
    try {
      kakao.Auth.authorize({ redirectUri, state })
      return
    } catch {
      // 아래의 카카오계정 로그인으로 내려간다
    }
  }
  // SDK 를 못 쓰면 웹과 같은 주소로 간다 — 카카오계정으로는 로그인할 수 있다
  window.location.href = authorizeUrl
}
