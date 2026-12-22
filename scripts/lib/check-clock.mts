/**
 * 검사 시계 — 🔴 격리 DB 검사가 **실제로 도는 시각에 따라 결과가 바뀌지 않게** KST 하루 중 시각을 고정한다.
 *
 * 왜 있나: 대화 계획의 자리 시각은 공개 시각의 KST 시계를 따른다(존재 곡선 · 새벽은 낮의 약 1/9 · `activityRateAt`). DB 검사는
 * 글을 「지금 − n분」에 심고 러너 · 발행 트랜잭션을 「지금」으로 돌리므로, 시계를 고정하지 않으면 새벽에 돈 CI 만
 * 다른 계획을 보고 다르게 판정한다. 그래서 날짜는 실제 KST 날짜 그대로 두고 하루 중 시각만 정한 값으로 옮긴다.
 *
 *   · JS 시계 — 전역 `Date`(인자 없는 생성 · `Date.now()`)를 같은 폭만큼 옮긴다. 흐름(초 단위 경과)은 실제와 같다.
 *   · DB 기본값 — `@default(now())` · `@updatedAt` 은 Prisma 엔진이 실제 시계로 채운다. `withPinnedDbDefaults` 가
 *     최상위 create · createMany · upsert · update 에 그 칸을 옮긴 시계 값으로 넣는다(값을 이미 준 칸은 건드리지 않는다).
 *
 * 운영 코드는 이 파일을 import 하지 않는다 — 검사 전용이다.
 */
import { Prisma, type PrismaClient } from '@prisma/client'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const KST_OFFSET_MS = 9 * HOUR_MS

export type PinnedClock = {
  /** 옮긴 폭(ms) — 고정 시계 = 바탕 시계 + offsetMs */
  offsetMs: number
  /** 고정한 KST 시각(HH:MM) */
  pinnedKst: string
  /** 고정하기 전 바탕 시계의 KST 시각(HH:MM) — 보고용 */
  baseKst: string
}

const kstHhmm = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(11, 16)

/** 하루 중 KST 시각을 `hhmm` 으로 고정한다. 날짜는 바탕 시계의 KST 날짜다. 모듈을 읽기 **전에** 부른다 */
export function pinCheckClockKst(hhmm: string): PinnedClock {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm)
  if (m === null || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`검사 시계 — HH:MM 이 아니다: ${hhmm}`)
  const Base = globalThis.Date
  const baseNow = Base.now()
  const kstDayStart = Math.floor((baseNow + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS
  const offsetMs = kstDayStart + Number(m[1]) * HOUR_MS + Number(m[2]) * 60_000 - baseNow
  const nowMs = (): number => Base.now() + offsetMs
  globalThis.Date = new Proxy(Base, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [nowMs()] : args, newTarget),
    apply: () => new Base(nowMs()).toString(),
    get: (target, prop, receiver) => (prop === 'now' ? nowMs : Reflect.get(target, prop, receiver)),
  })
  return { offsetMs, pinnedKst: hhmm, baseKst: kstHhmm(baseNow) }
}

type Stampable = { now: readonly string[]; updatedAt: readonly string[] }
const STAMP: ReadonlyMap<string, Stampable> = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, {
  now: model.fields.filter((f) => f.default !== undefined && typeof f.default === 'object' && !Array.isArray(f.default)
    && 'name' in f.default && f.default.name === 'now').map((f) => f.name),
  updatedAt: model.fields.filter((f) => f.isUpdatedAt === true).map((f) => f.name),
}]))

type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)
function stamp(data: unknown, fields: readonly string[]): unknown {
  if (Array.isArray(data)) return data.map((d) => stamp(d, fields))
  if (!isRow(data) || fields.length === 0) return data
  const now = new Date()
  const out: Row = { ...data }
  for (const f of fields) if (out[f] === undefined) out[f] = now
  return out
}

/**
 * DB 기본 시각 칸을 고정 시계로 채우는 client. 대화형 트랜잭션(`$transaction(async (tx) => …)`) 안의 쿼리에도 걸린다.
 * 중첩 create(`data: { x: { create: … } }`)는 엔진 기본값 그대로다 — 이 검사가 기대는 행은 전부 최상위 쓰기로 생긴다.
 */
export function withPinnedDbDefaults(prisma: PrismaClient): PrismaClient {
  const fieldsOf = (model: string | undefined): Stampable => STAMP.get(model ?? '') ?? { now: [], updatedAt: [] }
  const created = (model: string | undefined): readonly string[] => [...fieldsOf(model).now, ...fieldsOf(model).updatedAt]
  const ext = prisma.$extends({
    query: {
      $allModels: {
        create: ({ model, args, query }) => query({ ...args, data: stamp(args.data, created(model)) } as typeof args),
        createMany: ({ model, args, query }) => query({ ...args, data: stamp(args.data, created(model)) } as typeof args),
        createManyAndReturn: ({ model, args, query }) => query({ ...args, data: stamp(args.data, created(model)) } as typeof args),
        upsert: ({ model, args, query }) => query({
          ...args, create: stamp(args.create, created(model)), update: stamp(args.update, fieldsOf(model).updatedAt),
        } as typeof args),
        update: ({ model, args, query }) => query({ ...args, data: stamp(args.data, fieldsOf(model).updatedAt) } as typeof args),
        updateMany: ({ model, args, query }) => query({ ...args, data: stamp(args.data, fieldsOf(model).updatedAt) } as typeof args),
      },
    },
  })
  return ext as unknown as PrismaClient
}
