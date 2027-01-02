/**
 * 앱 알림 보내기 — Firebase Cloud Messaging HTTP v1. 안드로이드 · 아이폰 모두 이 길 하나다.
 *
 * 🔴 구성은 env 하나다 — `FCM_SERVICE_ACCOUNT_JSON`(Firebase 콘솔이 내려 주는 서비스 계정 키 파일의 내용 그대로 · 서버 전용).
 *    비었거나 읽히지 않으면 앱 기기를 받지도 보내지도 않는다. 웹 푸시(VAPID)와 서로 기대지 않는다.
 * 🔴 새 의존 0 — 서비스 계정 키로 JWT(RS256)를 서명해 OAuth 토큰을 받고, 그 토큰으로 기기마다 한 번 보낸다.
 * 🔴 토큰 · 키 · 응답 본문을 결과나 오류에 싣지 않는다 — 정해진 오류 이름이나 상태 코드만 돌려준다.
 * 🔴 fetch 를 인자로 받는다. 격리 DB 검사(scripts/push-notify-db-check.mts)가 가짜를 넣어 실제 요청 0 으로 잰다.
 *
 * 공식 문서(2027-01-02 확인):
 *  · OAuth   https://developers.google.com/identity/protocols/oauth2/service-account
 *  · 보내기   https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages
 *  · 오류     https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode
 */
import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { PUSH_TTL_SECONDS, type PushPayload, type SendPushResult } from '@/lib/push'

type Env = Readonly<Record<string, string | undefined>>
type Fetch = (url: string, init: RequestInit) => Promise<Response>

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
/** 요청 하나의 시간 제한 — cron 한 번이 60초라, 답 없는 기기 하나가 다음 회원을 막지 않게 한다 */
const TIMEOUT_MS = 5_000
/** JWT 유효 시간 — 문서의 상한이 1시간이다 */
const JWT_LIFETIME_SECONDS = 60 * 60

type ServiceAccount = { projectId: string; clientEmail: string; privateKey: KeyObject }

function serviceAccount(env: Env): ServiceAccount | null {
  try {
    const json = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON ?? '') as Record<string, unknown>
    const { project_id: projectId, client_email: clientEmail, private_key: pem } = json
    if (typeof projectId !== 'string' || !/^[a-z0-9-]+$/.test(projectId)) return null
    if (typeof clientEmail !== 'string' || !clientEmail || typeof pem !== 'string') return null
    return { projectId, clientEmail, privateKey: createPrivateKey(pem) }
  } catch {
    return null
  }
}

export function isAppPushConfigured(env: Env = process.env): boolean {
  return serviceAccount(env) !== null
}

export type SendAppPush = (token: string, payload: PushPayload) => Promise<SendPushResult>

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

async function requestAccessToken(account: ServiceAccount, request: Fetch): Promise<string | null> {
  const iat = Math.floor(Date.now() / 1000)
  const unsigned = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iss: account.clientEmail,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat,
    exp: iat + JWT_LIFETIME_SECONDS,
  })}`
  const assertion = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), account.privateKey).toString('base64url')}`
  const response = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) return null
  const { access_token: accessToken } = (await response.json()) as { access_token?: unknown }
  return typeof accessToken === 'string' && accessToken ? accessToken : null
}

/** 오류 응답에서 FCM 오류 이름만 꺼낸다(details 의 FcmError.errorCode). 모르는 모양이면 null */
async function fcmErrorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { error?: { details?: { '@type'?: unknown; errorCode?: unknown }[] } }
    const code = body.error?.details?.find((d) => d['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode
    return typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? code : null
  } catch {
    return null
  }
}

/**
 * 보내는 함수를 만든다 — cron 한 번에 하나. OAuth 토큰은 처음 보낼 때 한 번만 받아 같이 쓴다
 * (실패도 같이 쓴다 — 기기마다 다시 물어 시간을 다 쓰지 않게).
 */
export function createAppPushSender(env: Env = process.env, request: Fetch = fetch): SendAppPush {
  const account = serviceAccount(env)
  let accessToken: Promise<string | null> | undefined
  return async (token, payload) => {
    if (!account) return { error: 'not-configured' }
    accessToken ??= requestAccessToken(account, request).catch(() => null)
    const bearer = await accessToken
    if (!bearer) return { error: 'oauth' }
    try {
      const response = await request(`https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: payload.title, body: payload.body },
            data: { href: payload.href },
            android: { ttl: `${PUSH_TTL_SECONDS}s` },
            apns: { headers: { 'apns-expiration': String(Math.floor(Date.now() / 1000) + PUSH_TTL_SECONDS) } },
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (response.ok) return { ok: true }
      const code = await fcmErrorCode(response)
      // 🔴 사라졌다고 보는 것은 UNREGISTERED 하나다. 404 만 보면 프로젝트 이름이 틀렸을 때, INVALID_ARGUMENT 까지 보면
      //    보낸 내용이 틀렸을 때도 기기가 한꺼번에 지워진다. 꼴이 틀린 토큰은 3번 실패로 지워진다.
      if (code === 'UNREGISTERED') return { gone: true }
      return { error: code ?? `status ${response.status}` }
    } catch (error) {
      return { error: error instanceof Error ? error.name : 'unknown' }
    }
  }
}
