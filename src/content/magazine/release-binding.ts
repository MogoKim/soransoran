/**
 * vNext release 출처 결속 — 생성 파일이다. 손으로 고치지 않는다.
 * 만드는 곳: `node scripts/magazine-release-binding.mjs --write` — 지금 graph 판의 ContentPlanInputBundle 을 정적 컴파일한 결과 그대로.
 * 검사: check:magazine-graph · scripts/magazine-release-check.mjs 가 컴파일 결과와 바이트로 대조한다.
 * 판이 지금 graph 와 다르거나 null 이면 runtime 은 출처를 쓰지 않는다(폴백).
 */
import type { ReleaseBinding } from '@/lib/magazine-provenance-rule.mjs'

export const RELEASE_BINDING: ReleaseBinding | null = {
  "graphVersion": "g-20261130-4b9670",
  "bundleHash": "0e9dbadb7f16c635a6b4a67f973b8987ad6f06b98b9c9494bc561c5a4c7b4c61",
  "policyBoard": {
    "id": "magazine-content-plan-policy/1",
    "hash": "c21d58fd6089c49a1bf3475e74fa8cddc774051d37be777707de07670a15250d"
  },
  "planHashOf": {
    "I-T3-03": "043a57ae3eb67c55a2bdf8e1c12493d5035826e2b1fad3de0b45be66b5563556",
    "I-T3-39": "0b5211c43eb3686b60d923cb342188eeb12eea38c3867439e5b06d207b22a71e",
    "I-T3-44": "55a237e6cde73164152e9d82dd74f3da95d0b1855867db097b5ab8e5dc6682de",
    "I-T3-47": "0d8d544d52585a1fc26e881a22513cef560ca9920a440e383217e3610939df69",
    "I-T5-09": "639521cf0010f10f8147b010898e8f4cfe89405dd7d435ffc3d44f1471cf3922",
    "I-T6-03": "efd07eaa2a898240054e257befade81017978af5f81cba9fbec544486743edd6",
    "I-T6-05": "7b746854930b0dd9cb55a5330b638f5e85158061a690ab5a9b2ca2cf43adab2b",
    "I-T6-11": "5083f0de6966b06d49f3e447368ec1350c288eae854b2e40cb8fefae83c78a58"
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
    "I-T5-09": [
      "E-0342"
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
