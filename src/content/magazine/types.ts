/** 상세: docs/operations/2026-08-23-soransoran-magazine-strategy.md */

/**
 * 분류.
 *
 * 🔴 **연관 글이 같은 분류 안에만 머무르지 않는다** (M-GRAPH G9).
 *    폴백(getRelatedMagazineArticles)은 같은 분류 최신 3편이지만,
 *    그래프를 켜면 BRIDGE 관계가 분류를 건너뛴다 —
 *    「남편이 이해 못 할 때」(부부·가족) → 「이유 없이 눈물이 날 때」(감정) 처럼
 *    독자의 다음 질문이 분류 경계를 지키지 않기 때문이다.
 *    분류는 여전히 목록의 칩과 화면 표기에 쓰인다. 연결의 울타리가 아닐 뿐이다.
 */
export type MagazineCluster =
  | 'menopause-symptom'
  | 'sleep'
  | 'emotion'
  | 'family'
  | 'clinic'
  | 'daily'
  | 'money-work'
  | 'relationship'

export const MAGAZINE_CLUSTER_LABELS: Record<MagazineCluster, string> = {
  'menopause-symptom': '갱년기 증상',
  sleep: '수면',
  emotion: '감정',
  family: '부부·가족',
  clinic: '병원·검진',
  daily: '일상관리',
  'money-work': '돈·일',
  relationship: '관계 회복',
}

/** next/image 에 필요한 값을 전부 필수로 둔다. 하나라도 빠지면 빌드가 막는다. */
export type MagazineImage = {
  src: string
  alt: string
  width: number
  height: number
}

/** 본문 블록 8종. 본문은 HTML 문자열이 아니라 이 배열이다. */
export type MagazineBlock =
  | { type: 'p'; text: string }
  | { type: 'h2'; text: string }
  | { type: 'h3'; text: string }
  | { type: 'list'; items: string[]; ordered?: boolean }
  | { type: 'callout'; text: string }
  | { type: 'image'; image: MagazineImage }
  /** 본문 마지막에서 커뮤니티로 넘긴다. 내부 경로만 쓴다 */
  | { type: 'cta'; href: string; label: string; text?: string }
  /**
   * 「소란소란 대화에서」 — Persona 댓글 id 만 적는다. 본문은 렌더 때 DB 에서 읽는다.
   * 글이 숨겨지거나 댓글이 지워지면 그 줄이 저절로 빠지게 하려고 본문을 원고에 복사하지 않는다.
   */
  | { type: 'quotes'; commentIds: string[] }

/**
 * 공개 상태. 없으면 'PUBLISHED' 로 본다 — 기존 글을 고치지 않기 위해서다.
 *   DRAFT      아직 낼 준비가 안 됨. 언제나 숨김
 *   SCHEDULED  publishAt 이 지나면 공개
 *   PUBLISHED  publishAt 이 지나면 공개 (SCHEDULED 와 판정은 같다. 표기 구분용)
 *   BLOCKED    사람이 열기 전까지 언제나 숨김 (HIGH 등급 대기 포함)
 */
export type MagazineStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'BLOCKED'

export type MagazineSeries = {
  id: string
  title: string
  description: string
}

/** slug 를 뺀 본문 — slug 는 레코드 key 에서 주입된다. */
export type MagazineArticleBody = {
  title: string
  /** 본문 자동 절단이 아니라 직접 쓴 요약 */
  description: string
  cluster: MagazineCluster
  /** YYYY-MM-DD */
  publishedAt: string
  heroImage?: MagazineImage
  body: MagazineBlock[]
  /** 건강 글이면 true — 하단 상담 권장 문구가 자동으로 붙는다 */
  medical?: boolean
  /** 없으면 단발 글 */
  seriesId?: string
  /** 시리즈 안에서의 순서. 1 부터 */
  seriesOrder?: number

  /** 없으면 'PUBLISHED'. 제작과 공개를 분리하는 축이다 */
  status?: MagazineStatus

  /**
   * 공개 시각. **ISO 8601 with offset** 으로 적는다 — 예: '2026-08-25T10:30:00+09:00'
   * 없으면 `publishedAt` 을 KST 10:30 으로 해석한다.
   * 오프셋을 문자열에 박아야 서버 타임존(UTC)과 무관하게 같은 시각을 가리킨다.
   */
  publishAt?: string

  /**
   * vNext release 출처 — vNext release writer 가 만든 행에만 있다(legacy 행에는 없다).
   * 🔴 신원만 싣는다. 관계(edge · readerReason · placement)는 canonical graph 가, 공개 시각은 위 필드가 유일한 소유자다.
   * 판독 계약은 `scripts/lib/magazine-content-plan.mjs` 의 parseArticleIdentityText 한 곳이다.
   */
  release?: MagazineReleaseProvenance
}

/**
 * vNext 출처 — planId 는 저장하지 않는다(`${graphVersion}:${intentId}` 로 파생).
 * 🔴 publishAt · edge · readerReason · 산출물 해시 · provider · runtime 상태는 넣지 않는다.
 */
export type MagazineReleaseProvenance = {
  schemaVersion: 'magazine-article-release/1'
  intentId: string
  graphVersion: string
  bundleHash: string
  planHash: string
  policyBoard: { id: string; hash: string }
}

export type MagazineArticle = MagazineArticleBody & {
  /** 영문 kebab-case. 한 번 정하면 바꾸지 않는다 */
  slug: string
}
