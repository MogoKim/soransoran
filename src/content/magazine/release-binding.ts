/**
 * vNext release 출처 결속 — 생성 파일이다. 손으로 고치지 않는다.
 * 만드는 곳: `node scripts/magazine-release-binding.mjs --write` — 지금 graph 판의 ContentPlanInputBundle 을 정적 컴파일한 결과 그대로.
 * 검사: check:magazine-graph · scripts/magazine-release-check.mjs 가 컴파일 결과와 바이트로 대조한다.
 * 판이 지금 graph 와 다르거나 null 이면 runtime 은 출처를 쓰지 않는다(폴백).
 */
import type { ReleaseBinding } from '@/lib/magazine-provenance-rule.mjs'

export const RELEASE_BINDING: ReleaseBinding | null = {
  "graphVersion": "g-20261130-355c95",
  "bundleHash": "c38010552ba9c72e62c34eb958f875248f9a6e4d6bc0d1f7507d937f4b38d22d",
  "policyBoard": {
    "id": "magazine-content-plan-policy/1",
    "hash": "c21d58fd6089c49a1bf3475e74fa8cddc774051d37be777707de07670a15250d"
  },
  "planHashOf": {
    "I-T3-03": "b9ea2884107158241a6962c0299a124dfd7fb08e6184de7d095ecb1898304e0b",
    "I-T3-39": "ce4296e4a6618a6e68af24ab8075c73984017b8601fdc190353275de02412fb5",
    "I-T3-44": "7ef5ee209e21eafb5124abcdc1ed0e4cda497cdd141b820e39e62cd6521d32a8",
    "I-T3-47": "2a8ed07dd3f26d260428a5e45ff0a2ae2ddd7104f4f5e5176e309a8d46e7dac5",
    "I-T6-03": "6152bf3cfc215ea2acaf2de40830122a6c837b632981246d4f0ce2ebe948c578",
    "I-T6-05": "8386dc9fcabcdc25ff3d02f6c43affc3afdabbcc5d7db52c49fec0fbaf773a2e",
    "I-T6-11": "c07aa86af5f0b0c7b9722358d8c9a732b6a4652f381f3c763e44b158afb48b75"
  },
  "relationsOf": {
    "I-T3-03": [
      "E-0341"
    ],
    "I-T3-39": [
      "E-0320"
    ],
    "I-T3-44": [
      "E-0049"
    ],
    "I-T3-47": [
      "E-0326"
    ],
    "I-T6-03": [
      "E-0338",
      "E-0339",
      "E-0340"
    ],
    "I-T6-05": [
      "E-0329"
    ],
    "I-T6-11": [
      "E-0092"
    ]
  }
}
