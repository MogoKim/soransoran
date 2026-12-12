#!/usr/bin/env tsx
/**
 * 보이는 숫자(display-counts) 검사 + 변이 — 설계 4판 2절 F · 9절 · 지시서 09.
 *
 *   1. 식 — 시간 0 → 30일 단조 증가 · 댓글 · 실제 값이 올라도 줄지 않음 · 댓글 12개 글의 조회 ≥ 144 ·
 *      표본 1,000글의 조회 중앙값이 설정 ±15% · 댓글 공감 몫의 모양(대부분 0 · 긴 꼬리 · 상한) ·
 *      OFF_AT 전후 고정 · 스위치 꺼짐 = 실제 값 그대로.
 *   2. 늘 켬 — 화면용 함수가 전환 스위치(`NEXT_PUBLIC_PIVOT_IA`)와 **무관하게** 켜져 있는지 자식 프로세스 둘(꺼짐 · 켬)로 본다.
 *      스위치를 청소할 때 보이는 숫자가 같이 꺼지지 않게 하는 검사다(2026-12-12 D9).
 *   3. 🔴 금지 import — 이 함수를 부를 수 있는 곳은 화면 몇 곳(ALLOWED)뿐이다. 순위 · 조회순 정렬 · North Star ·
 *      단계 판정 · 구조화 데이터 · sitemap · RSS · 운영 판정이 import 하면 실패. 허용 목록 방식이라 새 파일도 막힌다.
 *      변이: 금지 대표 파일마다 import 한 줄을 넣은 사본을 만들어 이 검사가 잡는지 본다.
 *   4. 변이 — display-counts.ts 를 임시 디렉터리에 복사해 한 곳씩 망가뜨리고 1 · 2 가 **하나 이상 실패**하는지 본다.
 *
 * 🔴 repo 파일에 쓰지 않는다. 임시 디렉터리만 쓰고 끝나면 지운다.
 * 🔴 변이 지점(needle)이 원본에 없으면 그 자체로 FAIL — 지점 0곳은 아무것도 시험하지 않는다.
 *    display-counts.ts 의 문구를 고치면 여기 needle 도 같이 고친다.
 *
 * 사용법: npm run check:display-counts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
const TARGET = 'src/lib/display-counts.ts'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = ''): void {
  ok ? (pass += 1) : (fail += 1)
  console.log(`  ${ok ? '✅' : '🔴'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

type Switch = { on: boolean; offAt: Date | null }
type PostInput = { id: string; createdAt: Date; commentCount: number; realViews: number; realLikes: number }
type Mod = {
  DISPLAY_COUNTS_SETTINGS: Record<string, number>
  OFF_AT: Date | null
  computeDisplayPostCounts: (i: PostInput, now: Date, sw: Switch) => { views: number; likes: number }
  computeDisplayCommentLikes: (id: string, createdAt: Date, real: number, now: Date, sw: Switch) => number
}

// ── 표본 — 결정적 의사 난수로 만든 cuid 꼴 글 번호 1,000개 ──
function ids(n: number, seed: number): string[] {
  let x = seed >>> 0
  const next = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x
  }
  return Array.from({ length: n }, () => `cm${next().toString(36)}${next().toString(36)}`.slice(0, 25))
}
const SAMPLE = ids(1000, 20261202)
const H = 60 * 60 * 1000
const D = 24 * H
const NOW = new Date('2026-12-02T12:00:00+09:00')
const ON: Switch = { on: true, offAt: null }
const OFF: Switch = { on: false, offAt: null }
const ago = (ms: number) => new Date(NOW.getTime() - ms)
/** 시간 단조를 보는 시점 — 차오르는 첫 이틀은 1시간마다, 그 뒤 30일까지는 6시간마다(CI 시간을 아낀다) */
const HOURS_TO_30D = [
  ...Array.from({ length: 49 }, (_, h) => h),
  ...Array.from({ length: (30 * 24 - 48) / 6 }, (_, i) => 54 + i * 6),
]

/** 식 사례 — 실패 사유 목록을 돌려준다(빈 배열 = 통과). 원본과 변이본에 같이 쓴다 */
function runCases(m: Mod, log: boolean): string[] {
  const problems: string[] = []
  const say = (label: string, ok: boolean, detail = '') => {
    if (!ok) problems.push(`${label}${detail ? ` — ${detail}` : ''}`)
    if (log) check(label, ok, detail)
  }
  function post(id: string, createdAt: Date, commentCount: number, realViews = 0, realLikes = 0): PostInput {
    return { id, createdAt, commentCount, realViews, realLikes }
  }

  // 1-a 시간 0 → 30일 단조(1시간 간격) · 댓글 0 · 3 · 15
  {
    let bad = ''
    const created = ago(30 * D)
    for (const id of SAMPLE) {
      for (const comments of [0, 3, 15]) {
        let prev = { views: -1, likes: -1 }
        for (const h of HOURS_TO_30D) {
          if (bad) break
          const v = m.computeDisplayPostCounts(post(id, created, comments, 5, 1), new Date(created.getTime() + h * H), ON)
          if (v.views < prev.views || v.likes < prev.likes) bad = `${id} 댓글 ${comments} · ${h}시간: ${prev.views}/${prev.likes} → ${v.views}/${v.likes}`
          prev = v
        }
      }
      if (bad) break
    }
    say(`시간 0 → 30일 — 조회 · 공감이 줄지 않는다(1,000글 × 댓글 0 · 3 · 15 × ${HOURS_TO_30D.length}시점)`, !bad, bad)
  }

  // 1-b 댓글이 늘어도 · 실제 조회가 올라도 줄지 않는다(댓글 하한이 걸린 어린 글 포함)
  {
    let bad = ''
    for (const id of SAMPLE.slice(0, 300)) {
      for (const age of [0, 0.5 * H, 3 * H, 2 * D, 60 * D]) {
        let prev = { views: -1, likes: -1 }
        for (let c = 0; c <= 40 && !bad; c += 1) {
          const v = m.computeDisplayPostCounts(post(id, ago(age), c), NOW, ON)
          if (v.views < prev.views || v.likes < prev.likes) bad = `${id} 댓글 ${c - 1} → ${c}`
          prev = v
        }
        prev = { views: -1, likes: -1 }
        for (let r = 0; r <= 600 && !bad; r += 7) {
          const v = m.computeDisplayPostCounts(post(id, ago(age), 15, r, 0), NOW, ON)
          if (v.views < prev.views || v.likes < prev.likes) bad = `${id} 실제 조회 ${r - 7} → ${r}: 공감 ${prev.likes} → ${v.likes}`
          prev = v
        }
      }
      if (bad) break
    }
    say('댓글 수 · 실제 조회가 올라도 보이는 조회 · 공감이 줄지 않는다', !bad, bad)
  }

  // 1-c 보이는 값 ≥ 실제 값 · 정수 · 같은 입력 같은 값
  {
    let bad = ''
    for (const id of SAMPLE.slice(0, 200)) {
      const i = post(id, ago(5 * D), 4, 37, 6)
      const a = m.computeDisplayPostCounts(i, NOW, ON)
      const b = m.computeDisplayPostCounts(i, NOW, ON)
      if (a.views < 37 || a.likes < 6) bad = `${id} 실제보다 작다 ${a.views}/${a.likes}`
      else if (!Number.isInteger(a.views) || !Number.isInteger(a.likes)) bad = `${id} 정수가 아니다 ${a.views}/${a.likes}`
      else if (a.views !== b.views || a.likes !== b.likes) bad = `${id} 같은 입력 다른 값`
      if (bad) break
    }
    const future = m.computeDisplayPostCounts(post(SAMPLE[0], new Date(NOW.getTime() + D), 0, 3, 1), NOW, ON)
    if (!bad && (future.views !== 3 || future.likes !== 1)) bad = `미래 시각 글 ${future.views}/${future.likes}(실제 3/1 이어야)`
    say('보이는 값 ≥ 실제 · 정수 · 결정적 · 미래 시각 글은 더하지 않음', !bad, bad)
  }

  // 1-d 댓글 12개 글의 조회 ≥ 144 — 쓴 직후부터 30일까지
  {
    let bad = ''
    for (const id of SAMPLE) {
      for (const age of [0, 10 * 60 * 1000, H, 8 * H, D, 30 * D]) {
        const v = m.computeDisplayPostCounts(post(id, ago(age), 12), NOW, ON).views
        if (v < 144) { bad = `${id} 나이 ${age / H}시간: ${v}`; break }
      }
      if (bad) break
    }
    say('댓글 12개 글의 조회 ≥ 144(1,000글 × 나이 6점)', !bad, bad)
  }

  // 1-e 표본 1,000글 조회 중앙값 — 다 찬 때(48시간 · 댓글 0 · 실제 0)가 BOWL_MEDIAN ±15%
  {
    const median = m.DISPLAY_COUNTS_SETTINGS.BOWL_MEDIAN
    const v = SAMPLE.map((id) => m.computeDisplayPostCounts(post(id, ago(2 * D), 0), NOW, ON).views).sort((a, b) => a - b)
    const mid = (v[499] + v[500]) / 2
    const lo = Math.min(...v)
    const hi = Math.max(...v)
    const ok = Math.abs(mid - median) <= median * 0.15
    say(`조회 중앙값 ${mid} — 설정 ${median} ±15% · 범위 ${lo}~${hi}`, ok, `허용 ${median * 0.85}~${median * 1.15}`)
  }

  // 1-f 댓글 공감 — 더한 몫 0 ~ 상한 · 시간에 단조 · 1년까지 · 모양(대부분 0 · 몇 개만 큼 · 긴 꼬리)
  {
    let bad = ''
    const cap = m.DISPLAY_COUNTS_SETTINGS.COMMENT_LIKES_CAP
    const alpha = m.DISPLAY_COUNTS_SETTINGS.COMMENT_LIKES_TAIL_ALPHA
    const full: number[] = []
    for (const id of SAMPLE) {
      const created = ago(365 * D)
      let prev = -1
      for (const h of [0, 1, 4, 8, 24, 72, 24 * 30, 24 * 90, 24 * 365]) {
        const v = m.computeDisplayCommentLikes(id, created, 2, new Date(created.getTime() + h * H), ON)
        if (v < prev || v - 2 < 0 || v - 2 > cap || !Number.isInteger(v)) { bad = `${id} ${h}시간: ${v}(실제 2)`; break }
        prev = v
      }
      full.push(prev - 2)
      if (bad) break
    }
    say(`댓글 공감 더한 몫 0~${cap} · 정수 · 시간에 단조(1년까지)`, !bad, bad)
    // 모양 — P(몫 ≥ k) = (k + 1)^(−α) 에 ±0.05 안 · 0 이 과반 · 꼬리(≥ 10)가 실제로 있다
    const share = (k: number) => full.filter((x) => x >= k).length / full.length
    const off = [1, 3, 10].map((k) => ({ k, got: share(k), want: Math.pow(k + 1, -alpha) })).filter((r) => Math.abs(r.got - r.want) > 0.05)
    const zero = 1 - share(1)
    say(
      `댓글 공감 모양 — 0 이 ${(zero * 100).toFixed(1)}%(과반) · ≥3 ${(share(3) * 100).toFixed(1)}% · ≥10 ${(share(10) * 100).toFixed(1)}% · 최댓값 ${Math.max(...full)}`,
      zero > 0.5 && share(10) > 0 && off.length === 0,
      off.map((r) => `≥${r.k} ${r.got.toFixed(3)}(기대 ${r.want.toFixed(3)})`).join(' · '),
    )
  }

  // 1-g OFF_AT — 그 전 글 · 댓글은 끄는 때 값에서 멈춤 · 그 뒤 글 · 댓글은 더하는 값 0
  {
    let bad = ''
    const offAt = new Date('2027-03-01T00:00:00+09:00')
    const sw: Switch = { on: true, offAt }
    const at = (ms: number) => new Date(offAt.getTime() + ms)
    for (const id of SAMPLE.slice(0, 300)) {
      const before = post(id, at(-3 * H), 6, 10, 2)
      const frozen = m.computeDisplayPostCounts(before, offAt, sw)
      const growing = m.computeDisplayPostCounts(before, at(-1 * H), sw)
      if (growing.views > frozen.views || growing.likes > frozen.likes) bad = `${id} 끄기 전에 줄었다`
      for (const later of [1, D, 30 * D, 400 * D]) {
        const v = m.computeDisplayPostCounts(before, at(later), sw)
        if (v.views !== frozen.views || v.likes !== frozen.likes) bad = `${id} 끈 뒤 ${later / H}시간: ${frozen.views}/${frozen.likes} → ${v.views}/${v.likes}`
      }
      // 댓글이 달린 글로 본다 — 차오름은 끄는 때에서 이미 0 이라, 댓글 0 이면 댓글 하한이 새는 것을 못 본다
      const after = post(id, at(H), 6, 4, 1)
      for (const later of [2 * H, 30 * D]) {
        const v = m.computeDisplayPostCounts(after, at(later), sw)
        if (v.views !== 4 || v.likes !== 1) bad = `${id} 끈 뒤에 쓴 글이 ${v.views}/${v.likes}(실제 4/1)`
      }
      const cFrozen = m.computeDisplayCommentLikes(id, at(-2 * H), 1, offAt, sw)
      if (m.computeDisplayCommentLikes(id, at(-2 * H), 1, at(90 * D), sw) !== cFrozen) bad = `${id} 댓글 공감이 끈 뒤에 변했다`
      if (m.computeDisplayCommentLikes(id, at(H), 1, at(90 * D), sw) !== 1) bad = `${id} 끈 뒤 댓글에 공감을 더했다`
      if (bad) break
    }
    say('OFF_AT — 그 전 것은 끄는 때 값에서 고정 · 그 뒤 것은 실제 값 그대로', !bad, bad)
  }

  // 1-h 스위치 꺼짐 = 실제 값 그대로
  {
    let bad = ''
    for (const id of SAMPLE.slice(0, 300)) {
      for (const [age, c, rv, rl] of [[0, 0, 0, 0], [3 * H, 15, 2, 0], [80 * D, 0, 41, 3], [80 * D, 15, 0, 0]] as const) {
        const v = m.computeDisplayPostCounts(post(id, ago(age), c, rv, rl), NOW, OFF)
        if (v.views !== rv || v.likes !== rl) bad = `${id} 꺼짐인데 ${v.views}/${v.likes}(실제 ${rv}/${rl})`
      }
      if (m.computeDisplayCommentLikes(id, ago(30 * D), 2, NOW, OFF) !== 2) bad = `${id} 꺼짐인데 댓글 공감을 더했다`
      if (bad) break
    }
    say('스위치 꺼짐 — 글 조회 · 공감 · 댓글 공감 모두 실제 값 그대로', !bad, bad)
  }

  return problems
}

/** 화면용 함수(displayPostCounts · displayCommentLikes)가 전환 스위치와 무관하게 켜져 있는지 — 자식 프로세스에서 env 를 바꿔 본다 */
/**
 * 자식 프로세스 쪽 — 이 파일을 `--probe <모듈 경로>` 로 다시 띄운다.
 * 🔴 `tsx --eval` 로 띄우지 않는다. eval 은 CJS 로 돌아 .ts 를 CJS 로 읽고, Node 20(CI)에서는 이름 있는 export 가
 *    `default` 밑으로 숨어 `m.displayPostCounts is not a function` 이 된다(Node 24 에서는 통과해 로컬에서 안 보였다).
 *    이 파일(.mts · ESM)에서 import 하면 1 절 · 4 절과 같은 길이라 두 버전에서 같다.
 */
async function probeChild(modulePath: string): Promise<void> {
  type Live = {
    displayPostCounts: (i: PostInput, now: Date) => { views: number; likes: number }
    displayPostViews: (i: Omit<PostInput, 'realLikes'>, now: Date) => number
    displayCommentLikes: (id: string, createdAt: Date, real: number, now: Date) => number
    OFF_AT: Date | null
  }
  const m = (await import(pathToFileURL(modulePath).href)) as Live
  const now = new Date('2026-12-02T12:00:00+09:00')
  const old = new Date(now.getTime() - 70 * D)
  const p = m.displayPostCounts({ id: 'cmswitchprobe0001', createdAt: old, commentCount: 15, realViews: 3, realLikes: 1 }, now)
  const v = m.displayPostViews({ id: 'cmswitchprobe0001', createdAt: old, commentCount: 15, realViews: 3 }, now)
  const c = m.displayCommentLikes('cmgswitchprobe0002', old, 1, now)
  console.log(JSON.stringify({ views: p.views, likes: p.likes, listViews: v, comment: c, offAt: m.OFF_AT }))
}

function runSwitchProbe(modulePath: string, log: boolean): string[] {
  const problems: string[] = []
  for (const env of ['off', 'on'] as const) {
    let out: { views: number; likes: number; listViews: number; comment: number; offAt: unknown }
    try {
      const raw = execFileSync(join(ROOT, 'node_modules/.bin/tsx'), [fileURLToPath(import.meta.url), '--probe', modulePath], {
        cwd: ROOT,
        env: { ...process.env, NEXT_PUBLIC_PIVOT_IA: env },
        encoding: 'utf8',
      })
      out = JSON.parse(raw.trim().split('\n').pop() ?? '{}')
    } catch (e) {
      problems.push(`스위치 ${env} 자식 프로세스 실패 — ${(e as Error).message.split('\n')[0]}`)
      if (log) check(`전환 스위치 ${env} — 화면용 함수 실행`, false, problems[problems.length - 1])
      continue
    }
    // 🔴 꺼짐 · 켬 모두 더한다 — 보이는 숫자는 전환 스위치를 읽지 않는다. 댓글 probe id 는 몫이 0 이 아닌 것으로 골랐다
    const ok = out.views > 3 && out.views >= 15 * 12 && out.likes > 1 && out.listViews === out.views && out.comment > 1 && out.offAt === null
    const label = `전환 스위치 ${env}(NEXT_PUBLIC_PIVOT_IA=${env}) — 화면용 함수가 그래도 더한다(조회 ${out.views} · 공감 ${out.likes} · 목록 ${out.listViews} · 댓글 ${out.comment}) · OFF_AT 없음`
    if (!ok) problems.push(label)
    if (log) check(label, ok, JSON.stringify(out))
  }
  return problems
}

// ── 3. 금지 import — 허용 목록 ──
/** display-counts 를 import 해도 되는 곳 — 화면뿐. 여기에 순위 · 정렬 · 지표 · 판정 · 구조화 데이터 파일을 더하지 않는다 */
const ALLOWED = new Set([
  'src/lib/display-counts.ts',
  'src/components/features/PostCard.tsx',
  'src/components/features/PostListItem.tsx',
  'src/components/features/PostDetailScreen.tsx',
  'src/components/features/CommentSection.tsx',
  'src/app/admin/(ops)/content/[id]/page.tsx',
  'scripts/display-counts-check.mts',
])
/** 지시서 09 「건드리지 않는 것」의 대표 파일 — 변이로 한 줄씩 넣어 본다(허용 목록이라 이 밖의 새 파일도 막힌다) */
const FORBIDDEN_SAMPLES = [
  'src/lib/popularity.ts',
  'src/lib/popularity-db.ts',
  'src/lib/best-ranking.ts',
  'src/lib/best-ranking-db.ts',
  'src/lib/home-popular-views.ts',
  'src/lib/queries/posts.ts',
  'src/lib/north-star.ts',
  'src/lib/stage-controller.ts',
  'src/lib/stage-ladder.ts',
  'src/app/magazine/[slug]/page.tsx',
  // 검색 · 구조화 데이터(지시서 11) — 실제 값만
  'src/lib/sitemap-files.ts',
  'src/app/sitemap.xml/route.ts',
  'src/lib/search-targets.ts',
  'src/lib/rss.ts',
  'src/app/rss.xml/route.ts',
  'src/lib/indexnow.ts',
  'src/app/sitemap/[file]/route.ts',
  'src/lib/post-structured-data.ts',
  'src/components/features/PostStructuredData.tsx',
  'src/lib/post-detail-route.ts',
  'src/lib/post-last-modified.ts',
  'src/lib/list-index.ts',
]
const IMPORT_RE = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/display-counts(?:\.[cm]?[jt]sx?)?['"]/

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(?:[cm]?[jt]sx?)$/.test(name)) out.push(full)
  }
}
function importers(files: Map<string, string>): string[] {
  return [...files].filter(([, src]) => IMPORT_RE.test(src)).map(([rel]) => rel)
}

function importGuard(): void {
  console.log('\n3. 금지 import')
  const paths: string[] = []
  walk(join(ROOT, 'src'), paths)
  walk(join(ROOT, 'scripts'), paths)
  const files = new Map(paths.map((p) => [relative(ROOT, p), readFileSync(p, 'utf8')]))
  const found = importers(files)
  const outside = found.filter((rel) => !ALLOWED.has(rel))
  check(`허용된 화면 밖에서 display-counts 를 import 하는 파일 0(지금 import ${found.length}곳)`, outside.length === 0, outside.join(' · '))
  const screens = [...ALLOWED].filter((rel) => rel.startsWith('src/') && rel !== TARGET)
  const unwired = screens.filter((rel) => !found.includes(rel))
  check('허용 목록의 화면이 모두 실제로 부른다(만든 것 ≠ 연결된 것)', unwired.length === 0, unwired.join(' · '))

  // 변이 — 금지 대표 파일마다 import 한 줄을 넣은 사본에서 이 검사가 잡는가
  for (const rel of FORBIDDEN_SAMPLES) {
    if (!existsSync(join(ROOT, rel))) {
      check(`변이 지점 ${rel}`, false, '파일 없음 — 변이 지점 0곳은 아무것도 시험하지 않는다')
      continue
    }
    for (const line of [
      "import { displayPostCounts } from '@/lib/display-counts'\n",
      "export { displayPostViews } from './display-counts'\n",
      "const m = await import('@/lib/display-counts.ts')\n",
    ]) {
      const mutated = new Map(files)
      mutated.set(rel, line + (files.get(rel) ?? ''))
      const caught = importers(mutated).some((r) => r === rel && !ALLOWED.has(r))
      if (!caught) check(`변이 — ${rel} 에 「${line.trim()}」`, false, '검사가 잡지 못함')
      else pass += 1
    }
  }
  console.log(`  ✅ 변이 — 금지 대표 ${FORBIDDEN_SAMPLES.length}파일 × import 꼴 3가지를 넣은 사본을 모두 잡음`)
}

// ── 3-b. 같은 값 — 댓글 공감순 · 「많이 공감한 댓글」 문턱 · 그 숫자 · 공감 버튼이 한 번 계산한 보이는 값을 읽는다 ──
/** 실제 값(likeCount)을 읽어도 되는 자리는 보이는 값을 만드는 호출 하나뿐이다 */
function sameValueProblems(section: string, item: string): string[] {
  const problems: string[] = []
  const realReads = section.replace('displayCommentLikes(c.id, c.createdAt, c.likeCount, now)', '').match(/\.likeCount\b/g) ?? []
  if (realReads.length > 0) problems.push(`CommentSection 이 실제 likeCount 를 ${realReads.length}곳에서 따로 읽는다(정렬 · 문턱 · 표시가 갈라진다)`)
  if ((section.match(/displayCommentLikes\(/g) ?? []).length !== 1) problems.push('CommentSection 의 보이는 값 계산이 한 곳이 아니다')
  if (/displayCommentLikes|new Date\(\)/.test(item)) problems.push('CommentItem 이 보이는 값을 다시 계산한다')
  return problems
}
function sameValueGuard(): void {
  console.log('\n3-b. 같은 값 — 정렬 · 문턱 · 표시')
  const section = read('src/components/features/CommentSection.tsx')
  const item = read('src/components/features/CommentItem.tsx')
  const problems = sameValueProblems(section, item)
  check('댓글 공감순 · 많이 공감한 댓글 문턱 · 숫자 · 공감 버튼이 한 번 계산한 같은 값을 읽는다', problems.length === 0, problems.join(' · '))
  // 변이 — 옛 꼴(실제 값으로 정렬 · 문턱 · 다시 계산)을 넣은 사본을 잡는가
  const mutants: [string, string, string][] = [
    ['정렬이 실제 값', section.replace('shownLikes: shown(thread.root.id)', 'shownLikes: thread.root.likeCount'), item],
    ['문턱이 실제 값', section.replace('.filter((c) => shown(c.id) >= POPULAR_COMMENT_MIN_LIKES)', '.filter((c) => c.likeCount >= POPULAR_COMMENT_MIN_LIKES)'), item],
    ['댓글이 다시 계산', section, item.replace('addedLikes={shownLikes - comment.likeCount}', 'addedLikes={displayCommentLikes(comment.id, comment.createdAt, comment.likeCount, new Date()) - comment.likeCount}')],
  ]
  for (const [label, sec, it] of mutants) {
    if (sec === section && it === item) { check(`변이 지점 — ${label}`, false, '지점 없음 — 변이 지점 0곳은 아무것도 시험하지 않는다'); continue }
    check(`변이 — 「${label}」 사본을 잡는다`, sameValueProblems(sec, it).length > 0, '살아남음 — 죽은 검사')
  }
}

// ── 4. 변이 ──
type Mutation = { id: string; needle: string; replace: string; catches: string }
const MUTATIONS: Mutation[] = [
  { id: 'M1', catches: '댓글 12 ≥ 144',
    needle: 'views: Math.max(input.realViews + Math.floor(grown), commentFloor)', replace: 'views: input.realViews + Math.floor(grown)' },
  { id: 'M2', catches: '시간 단조',
    needle: 'return 1 - Math.exp(-ageMs / HOUR_MS / s.FILL_HOURS)', replace: 'return Math.exp(-ageMs / HOUR_MS / s.FILL_HOURS)' },
  { id: 'M3', catches: 'OFF_AT 고정',
    needle: 'const until = offAt ? Math.min(now.getTime(), offAt.getTime()) : now.getTime()', replace: 'const until = now.getTime()' },
  { id: 'M4', catches: 'OFF_AT 뒤 글 0',
    needle: 'return offAt !== null && createdAt.getTime() >= offAt.getTime()', replace: 'return false' },
  { id: 'M5', catches: '스위치 꺼짐(글)',
    needle: 'if (!sw.on || bornAfterOff(input.createdAt, sw.offAt)) return real', replace: 'if (bornAfterOff(input.createdAt, sw.offAt)) return real' },
  { id: 'M6', catches: '중앙값 ±15%',
    needle: "const t = unit(id, 'bowl-a') + unit(id, 'bowl-b') - 1", replace: "const t = unit(id, 'bowl-a') + unit(id, 'bowl-b') - 0.6" },
  { id: 'M7', catches: '실제 조회가 올라도 공감이 줄지 않음',
    needle: 'likes: input.realLikes + Math.floor(Math.max(grown, commentFloor) * likeRatio)',
    replace: 'likes: input.realLikes + Math.floor((Math.max(input.realViews + Math.floor(grown), commentFloor) - input.realViews) * likeRatio)' },
  { id: 'M8', catches: '댓글 공감 모양(옛 0~5 균등으로 되돌림)',
    needle: "Math.floor(Math.pow(1 - unit(id, 'comment-like'), -1 / s.COMMENT_LIKES_TAIL_ALPHA)) - 1",
    replace: "Math.floor(unit(id, 'comment-like') * 6)" },
  { id: 'M13', catches: '댓글 공감 상한',
    needle: 'const cap = Math.min(\n    s.COMMENT_LIKES_CAP,', replace: 'const cap = Math.max(\n    s.COMMENT_LIKES_CAP,' },
  { id: 'M9', catches: '스위치 꺼짐(댓글)',
    needle: 'if (!sw.on || bornAfterOff(createdAt, sw.offAt)) return realLikes', replace: 'if (bornAfterOff(createdAt, sw.offAt)) return realLikes' },
  { id: 'M10', catches: '댓글 공감 상한(1년 · 차오름 꼬리)',
    needle: 'Math.floor(cap * Math.min(1, fillAt(createdAt, now, sw.offAt)))', replace: 'Math.floor(cap * fillAt(createdAt, now, sw.offAt))' },
  { id: 'M11', catches: '화면용 함수가 전환 스위치에 다시 묶임',
    needle: 'const LIVE_SWITCH: DisplayCountsSwitch = { on: true, offAt: OFF_AT }',
    replace: "const LIVE_SWITCH: DisplayCountsSwitch = { on: process.env.NEXT_PUBLIC_PIVOT_IA === 'on', offAt: OFF_AT }" },
  { id: 'M12', catches: '시간 단조(꼬리)',
    needle: '+ s.TAIL_WEIGHT * Math.log(1 + ageMs / DAY_MS / s.TAIL_DAYS)', replace: '- s.TAIL_WEIGHT * Math.log(1 + ageMs / DAY_MS / s.TAIL_DAYS)' },
]

async function loadCopy(source: string, tag: string): Promise<{ mod: Mod; path: string; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), `display-counts-${tag}-`))
  // 🔴 import 가 없는 순수 파일이어야 사본이 그대로 돈다 — import 가 생기면(예: 전환 스위치) 여기서 멈춘다
  if (/^import /m.test(source)) throw new Error('사본을 만들 수 없다 — display-counts.ts 에 import 가 생겼다')
  const path = join(dir, 'display-counts.ts')
  writeFileSync(path, source)
  const mod = (await import(pathToFileURL(path).href + `?t=${Date.now()}-${tag}`)) as Mod
  return { mod, path, dir }
}

async function main(): Promise<void> {
  const original = read(TARGET)

  console.log('1. 식(원본)')
  const base = await loadCopy(original, 'base')
  const baseProblems = runCases(base.mod, true)
  const s = base.mod.DISPLAY_COUNTS_SETTINGS
  check(
    '설정 — 그릇 중앙값 180(60~900) · 차오름 8시간 · 공감 0.5~3% · 댓글당 조회 12~30 · 댓글 공감 꼬리 α 1.5 · 상한 60',
    s.BOWL_MEDIAN === 180 && s.BOWL_MIN === 60 && s.BOWL_MAX === 900 && s.FILL_HOURS === 8 &&
      s.LIKE_RATIO_MIN === 0.005 && s.LIKE_RATIO_MAX === 0.03 && s.VIEWS_PER_COMMENT_MIN === 12 &&
      s.VIEWS_PER_COMMENT_MAX === 30 && s.COMMENT_LIKES_TAIL_ALPHA === 1.5 && s.COMMENT_LIKES_CAP === 60,
    JSON.stringify(s),
  )

  console.log('\n2. 늘 켬 — 전환 스위치와 무관(진짜 파일 · 자식 프로세스)')
  const switchProblems = runSwitchProbe(join(ROOT, TARGET), true)
  rmSync(base.dir, { recursive: true, force: true })

  importGuard()
  sameValueGuard()

  console.log('\n4. 변이 — display-counts.ts')
  if (baseProblems.length + switchProblems.length > 0) {
    check('변이 판정 — 원본이 이미 실패해 판정할 수 없다', false)
  } else {
    for (const mu of MUTATIONS) {
      if (!original.includes(mu.needle)) {
        check(`${mu.id} 변이 지점`, false, `needle 없음: ${mu.needle}`)
        continue
      }
      const copy = await loadCopy(original.replace(mu.needle, mu.replace), mu.id)
      const problems = [...runCases(copy.mod, false), ...(mu.id === 'M11' ? runSwitchProbe(copy.path, false) : [])]
      rmSync(copy.dir, { recursive: true, force: true })
      check(`${mu.id} 잡힘(${mu.catches}) — 실패 ${problems.length}건`, problems.length > 0, '살아남음 — 죽은 검사')
    }
  }

  console.log(`\n결과: 통과 ${pass} · 실패 ${fail}`)
  if (fail > 0) process.exit(1)
}

if (process.argv[2] === '--probe') await probeChild(process.argv[3])
else await main()
