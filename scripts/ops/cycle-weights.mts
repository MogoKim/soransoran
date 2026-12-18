#!/usr/bin/env tsx
/**
 * 바퀴 몫(`CYCLES[].weight`) 산출 — 🔴 **읽기 전용 · 목록 파일만 읽는다 · DB 0 · 네트워크 0 · 쓰기 0** (2026-12-07 Fable 판정 3 조건 1 · 5)
 *
 * 무엇을 세나: 바퀴 i 의 몫 = 그 바퀴 수집이 **앞 바퀴 목록 뒤에 새로 쓰인 글**로 본 수(정확 시각 있는 줄만 · 고정 글 뺌).
 *   바퀴의 재료가 그 사이에 쓰인 글이라서다. 카페 넷을 더한 하루 평균을 반올림해 그대로 weight 에 적는다(비율로 다듬지 않는다 · 판정 2 물음 1).
 * 대조: 같은 두 목록 사이 **최대 글 번호 차**(쪽 상한과 무관 · 다른 게시판 · 지운 글 포함)로 낸 몫을 나란히 놓는다.
 *   바퀴마다 두 몫의 차가 ±2%p 안인지 본다(판정 3 물음 2). 출처 B · C 는 번호에 다른 게시판이 섞여 번호 차가 크다.
 * 🔴 **14바퀴 자료부터는 14칸 전부 실측 · 13바퀴 자료는 23:50 · 01:00 두 칸이 추정이다.**
 *   자료에 23:50 목록(파일명 분 23:40~23:59)이 하나라도 있으면 14바퀴 자료다 — 목록마다 가장 가까운 바퀴(23:50 포함)로 바로 배정하고
 *   추정 분기는 타지 않는다(12-15 부터 · 23:50 목록이 자정 뒤 00:00~00:01 에 읽힌 카페도 가장 가까운 바퀴가 23:50 이다).
 *   🔴 13바퀴 시절과 14바퀴 시절이 섞인 기간을 한 번에 세지 않는다 — `--since` 를 14바퀴 첫날 뒤로 둔다.
 *   23:50 목록이 하나도 없는 자료(13바퀴 · 22:20 → 01:00 · 옛 자료 재현용)에서만 옛 추정을 탄다. 01:00 목록은 자정 전 글을
 *   날짜만으로 보인다(「23시 구멍」). 그래서
 *     · 자정 뒤 글(00:00~01:00)은 01:00 목록의 정확 시각으로 센다
 *     · 22:20 목록 뒤 ~ 자정 전 글은 글 번호 차(22:20 최대 번호 → 자정 뒤 가장 작은 번호) × 그 카페의 「목록 수 ÷ 번호 차」 비율로 환산하고,
 *       그 구간을 시각 비율로 23:50 앞(→ 23:50 칸) · 뒤(→ 01:00 칸)로 나눈다
 *   그 경우에만 출력의 바퀴 칸에 `*` 와 추정 각주가 붙는다.
 * 🔴 목록이 앞 목록 시각까지 닿지 못한 칸(⚑ — 쪽 상한)은 수가 잘려 평균에서 뺀다(판정 2 물음 1-3).
 *
 * 사용: npx tsx scripts/ops/cycle-weights.mts [--dir <목록 폴더>] [--since YYYYMMDD] [--json]
 *   기본 폴더 `~/Documents/soransoran-runtime/.microseed-data/`(호스트) · 기본 since 20261206(쪽을 늘린 뒤 · 그 전 목록은 1쪽 15행이라 밤을 덜 센다).
 *   since 전 파일은 「앞 목록」(읽은 시각 · 최대 글 번호)으로만 쓴다.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CYCLES, cycleLabel } from '../../src/lib/cycle-schedule'

type Row = { sourceArticleId?: string; sourcePostedAt?: string | null; sourcePinned?: boolean }
type ListFile = { cafe: string; at: Date; rows: Row[] }

const DAY_MIN = 24 * 60
const KST_MS = 9 * 3_600_000
const argv = process.argv.slice(2)
const arg = (k: string): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined }
const DIR = arg('--dir') ?? join(homedir(), 'Documents/soransoran-runtime/.microseed-data/')
const SINCE = arg('--since') ?? '20261206'
const NAME = /^navercafe-([a-z]+)-(\d{8})-(\d{6})\.list\.jsonl$/

const kstMinute = (d: Date): number => { const k = new Date(d.getTime() + KST_MS); return k.getUTCHours() * 60 + k.getUTCMinutes() }
const kstMidnightBefore = (d: Date): Date => { const k = d.getTime() + KST_MS; return new Date(k - (k % 86_400_000) - KST_MS) }
const idOf = (r: Row): number => Number.parseInt(r.sourceArticleId ?? '', 10)
const postedOf = (r: Row): Date | null => (typeof r.sourcePostedAt === 'string' ? new Date(r.sourcePostedAt) : null)

function readLists(): ListFile[] {
  const out: ListFile[] = []
  for (const f of readdirSync(DIR)) {
    const m = NAME.exec(f)
    if (m === null) continue
    const [, cafe, ymd, hms] = m
    const at = new Date(`${ymd!.slice(0, 4)}-${ymd!.slice(4, 6)}-${ymd!.slice(6)}T${hms!.slice(0, 2)}:${hms!.slice(2, 4)}:${hms!.slice(4)}+09:00`)
    const rows = readFileSync(join(DIR, f), 'utf-8').split('\n').filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as Row).filter((r) => r.sourcePinned !== true && Number.isFinite(idOf(r)))
    if (rows.length > 0) out.push({ cafe: cafe!, at, rows })
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

const lists = readLists()
const LATE = 23 * 60 + 50
const ymdOf = (d: Date): string => new Date(d.getTime() + KST_MS).toISOString().slice(0, 10).replaceAll('-', '')
/** 14바퀴 자료인가 — 세는 기간(since 뒤)에 23:50 목록(파일명 분 23:40~23:59)이 하나라도 있다 */
const FOURTEEN = lists.some((l) => ymdOf(l.at) >= SINCE && kstMinute(l.at) >= LATE - 10 && kstMinute(l.at) < DAY_MIN)
/** 목록을 읽은 시각에 가장 가까운 바퀴 — 13바퀴 자료에는 23:50 목록이 없으므로 23:50 은 고르지 않는다 */
const DATA_CYCLES = CYCLES.map((c) => c.minute).filter((m) => FOURTEEN || m !== LATE)
function dataCycleOf(d: Date): number {
  const m = kstMinute(d)
  return DATA_CYCLES.reduce((best, c) => {
    const dist = (x: number): number => Math.min(Math.abs(x - m), DAY_MIN - Math.abs(x - m))
    return dist(c) < dist(best) ? c : best
  })
}

type Cell = { list: number; num: number; flagged: boolean; estimated: boolean }
const cells = new Map<string, Map<number, Cell[]>>() // cafe → 바퀴 분 → 표본
const push = (cafe: string, minute: number, c: Cell): void => {
  const byCycle = cells.get(cafe) ?? new Map<number, Cell[]>()
  byCycle.set(minute, [...(byCycle.get(minute) ?? []), c]); cells.set(cafe, byCycle)
}

const pending: { cafe: string; prev: ListFile; cur: ListFile }[] = []
for (const cafe of [...new Set(lists.map((l) => l.cafe))].sort()) {
  const mine = lists.filter((l) => l.cafe === cafe)
  for (let i = 1; i < mine.length; i += 1) {
    const prev = mine[i - 1]!; const cur = mine[i]!
    if (ymdOf(cur.at) < SINCE) continue
    if (cur.at.getTime() - prev.at.getTime() > 4 * 3_600_000) continue // 바퀴를 건너뛴 쌍(수집이 빠진 바퀴)은 세지 않는다
    const minute = dataCycleOf(cur.at)
    const prevMax = Math.max(...prev.rows.map(idOf))
    const curMax = Math.max(...cur.rows.map(idOf))
    const exact = cur.rows.map(postedOf).filter((d): d is Date => d !== null)
    const flagged = !(exact.length > 0 && Math.min(...exact.map((d) => d.getTime())) <= prev.at.getTime())
    if (FOURTEEN || minute !== CYCLES[0]!.minute) {
      push(cafe, minute, { list: exact.filter((d) => d > prev.at && d <= cur.at).length, num: curMax - prevMax, flagged, estimated: false })
    } else pending.push({ cafe, prev, cur })
  }
}

/** 카페별 「목록 수 ÷ 번호 차」 — ⚑ 없는 일반 바퀴 표본으로 */
const ratioOf = (cafe: string): number => {
  const all = [...(cells.get(cafe)?.values() ?? [])].flat().filter((c) => !c.flagged)
  const n = all.reduce((s, c) => s + c.num, 0)
  return n > 0 ? all.reduce((s, c) => s + c.list, 0) / n : 0
}
for (const { cafe, prev, cur } of pending) {
  const midnight = kstMidnightBefore(cur.at)
  const after = cur.rows.filter((r) => { const p = postedOf(r); return p !== null && p >= midnight && p <= cur.at })
  const prevMax = Math.max(...prev.rows.map(idOf))
  const curMax = Math.max(...cur.rows.map(idOf))
  const minAfter = after.length > 0 ? Math.min(...after.map(idOf)) : curMax + 1
  const numPre = Math.max(0, minAfter - 1 - prevMax)
  const numPost = curMax - minAfter + 1
  const span = midnight.getTime() - prev.at.getTime()
  const lateAt = midnight.getTime() - (DAY_MIN - LATE) * 60_000
  const frac = span > 0 ? Math.max(0, Math.min(1, (lateAt - prev.at.getTime()) / span)) : 0
  const r = ratioOf(cafe)
  push(cafe, LATE, { list: r * numPre * frac, num: numPre * frac, flagged: false, estimated: true })
  push(cafe, CYCLES[0]!.minute, { list: r * numPre * (1 - frac) + after.length, num: numPre * (1 - frac) + Math.max(0, numPost), flagged: false, estimated: true })
}

const cafes = [...cells.keys()].sort()
const mean = (v: number[]): number => (v.length === 0 ? 0 : v.reduce((s, x) => s + x, 0) / v.length)
const rows = CYCLES.map((c) => {
  let list = 0; let num = 0; let samples = 0; let flagged = 0; let estimated = false
  const perCafe: string[] = []
  for (const cafe of cafes) {
    const v = cells.get(cafe)?.get(c.minute) ?? []
    const ok = v.filter((x) => !x.flagged)
    flagged += v.length - ok.length; samples += ok.length; estimated ||= v.some((x) => x.estimated)
    const l = mean(ok.map((x) => x.list)); const n = mean(ok.map((x) => x.num))
    list += l; num += n; perCafe.push(`${cafe} ${l.toFixed(0)}/${n.toFixed(0)}(${ok.length}${v.length > ok.length ? ` ⚑${v.length - ok.length}` : ''})`)
  }
  return { minute: c.minute, list, num, samples, flagged, estimated, perCafe, weight: Math.round(list) }
})
const listTotal = rows.reduce((s, r) => s + r.list, 0)
const numTotal = rows.reduce((s, r) => s + r.num, 0)
const files = lists.filter((l) => ymdOf(l.at) >= SINCE)
const period = files.length === 0 ? '-' : `${files[0]!.at.toISOString()} ~ ${files.at(-1)!.at.toISOString()}`

if (argv.includes('--json')) {
  console.log(JSON.stringify({ since: SINCE, period, files: files.length, dataCycles: FOURTEEN ? 14 : 13, cafes, weights: rows.map((r) => r.weight), rows }, null, 2))
} else {
  console.log(`\n바퀴 몫 산출 — 목록 ${files.length}개(since ${SINCE}) · ${period} · 카페 ${cafes.join(' · ')} · ${FOURTEEN ? '14바퀴 자료(전부 실측)' : '13바퀴 자료(23:50 · 01:00 추정)'}`)
  console.log('바퀴   목록몫  번호몫   차(%p)  weight  표본  카페별 목록/번호(표본)')
  for (const r of rows) {
    const ls = 100 * r.list / listTotal; const ns = 100 * r.num / numTotal; const d = ls - ns
    console.log(`${cycleLabel(r.minute)}${r.estimated ? '*' : ' '} ${ls.toFixed(1).padStart(6)}% ${ns.toFixed(1).padStart(6)}% ${(d >= 0 ? '+' : '') + d.toFixed(1).padStart(5)} ${Math.abs(d) > 2 ? '⚠' : ' '} ${String(r.weight).padStart(6)}  ${String(r.samples).padStart(4)}${r.flagged > 0 ? ` ⚑${r.flagged}` : '   '}  ${r.perCafe.join(' · ')}`)
  }
  if (rows.some((r) => r.estimated)) console.log(`* = 추정 칸(23:50 · 01:00 — 자정 전 구간을 번호 차 × 목록/번호 비율로 환산 · 시각 비율로 나눔)`)
  console.log(`하루 합(목록 · 반올림 전) ${listTotal.toFixed(0)} · weight 합 ${rows.reduce((s, r) => s + r.weight, 0)}`)
  console.log(`weight: [${rows.map((r) => r.weight).join(', ')}]`)
}
