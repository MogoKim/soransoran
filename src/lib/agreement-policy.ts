/**
 * 동의 항목과 판본.
 *
 * 🔴 version 은 약관 화면의 시행일이다.
 *    '1.0' 같은 임의 번호를 쓰면 약관이 바뀌었을 때 누가 어느 판본에 동의했는지
 *    되짚을 수 없다. 시행일이면 화면과 기록이 같은 것을 가리킨다.
 *
 * 🔴 시행일이 바뀌면 여기도 바꾼다.
 *    (userId, type, version) 이 unique 라 판본이 바뀌면 새 행이 생기고,
 *    그것이 곧 "다시 받아야 한다" 는 신호가 된다.
 */

/** Agreement.type 에 쓰는 값. 스키마가 String 이라 여기서 좁힌다 */
export const AGREEMENT_TYPE = {
  terms: 'TERMS_OF_SERVICE',
  privacy: 'PRIVACY_POLICY',
  marketing: 'MARKETING',
} as const

export type AgreementType = (typeof AGREEMENT_TYPE)[keyof typeof AGREEMENT_TYPE]

/**
 * 판본 = 시행일.
 *   이용약관        /terms   시행일
 *   개인정보처리방침 /privacy 시행일
 *   광고성 정보 수신  온보딩 화면의 동의 문구가 바뀐 날
 *
 * 🔴 terms·privacy 판본과 각 화면의 EFFECTIVE_DATE 는 check:brand 가 쌍으로 대조한다.
 * 🕘 privacy 는 2026-10-12 방침 개정 때 시행일만 바뀌고 여기가 2026-08-27 에 남아,
 *    그 뒤 가입자의 동의 행이 옛 판본으로 기록됐다. 이미 쌓인 행은 사실 기록이라 고치지 않는다.
 */
export const AGREEMENT_VERSION = {
  [AGREEMENT_TYPE.terms]: '2026-12-03',
  [AGREEMENT_TYPE.privacy]: '2026-12-03',
  [AGREEMENT_TYPE.marketing]: '2026-08-28',
} as const

/**
 * 광고성 정보 수신 **철회** 기록의 Agreement.type.
 *
 * 🔴 AGREEMENT_TYPE 에 넣지 않는다. 그 표의 키가 곧 온보딩 체크박스 목록이라, 넣으면 "철회 동의" 칸이 생긴다.
 * 🔴 version 은 철회한 동의의 판본(AGREEMENT_VERSION.MARKETING)이다. (userId, type, version) 이 unique 라
 *    같은 판본을 다시 끄면 행이 늘지 않고 agreedAt(= 처리 시각)만 새로 쓴다. 다시 켤 때의 MARKETING 행도 같다.
 *    그래서 이 표가 답하는 것은 "마지막 동의 시각 · 마지막 철회 시각" 까지다. 지금 상태의 정본은
 *    User.marketingConsentAt 하나다(null = 받지 않음).
 */
export const MARKETING_WITHDRAWAL_TYPE = 'MARKETING_WITHDRAWAL'

/** 동의하지 않으면 가입이 끝나지 않는 항목 */
export const REQUIRED_AGREEMENTS = [AGREEMENT_TYPE.terms, AGREEMENT_TYPE.privacy] as const
