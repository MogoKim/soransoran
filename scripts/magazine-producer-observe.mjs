#!/usr/bin/env node
/** 완료가 예상되는 회차 뒤에 생산기 밖에서 실행한다. 기본은 관측만 한다.
 * node scripts/magazine-producer-observe.mjs --day YYYY-MM-DD --expected plan|live [--notify]
 * 로그와 장애 장부만 읽고 Slack을 선택적으로 호출한다. 생산·재시도·등록은 수행하지 않는다.
 */
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireLock } from './lib/magazine-auto-lock.mjs'
import { writeFileAtomic } from './lib/magazine-release-journal.mjs'
import { buildMessage, send } from './lib/slack-notify.mjs'

const kstDay = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 10)
const failure = code => ({ kind: 'FAILURE', code })
const earlyStops = new Set(['LIVE_PRICE_UNVERIFIED', 'CANARY_CONFIG_INVALID', 'KEY_MISSING', 'LIVE_OFF', 'KEY_UNAVAILABLE', 'KEYCHAIN_CONFIG_MISMATCH', 'PRODUCE_ERROR', 'VNEXT_NOT_IMPLEMENTED'])
const incidentCode = code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : 'UNRECOGNIZED_FAILURE'

export function classify(row, expected) {
  if (!row) return failure('RUN_MISSING')
  if (row.outcome === 'PLAN_ONLY') return expected === 'plan' ? { kind: 'PLANNED' } : failure('EXPECTED_LIVE')
  if (row.outcome === 'PRODUCE_LOCK_HELD') return { kind: 'PENDING' }
  if (row.outcome !== 'RAN') return failure(incidentCode(row.outcome))
  if (expected !== 'live') return failure('UNEXPECTED_LIVE')
  if (!Array.isArray(row.jobs) || !Array.isArray(row.selected) || !Array.isArray(row.notices)) return failure('REPORT_INVALID')
  const action = row.notices.find(n => ['DELETE_REPEATED_FAILURE','SUBMISSION_UNKNOWN'].includes(n.code))
  if (action) return failure(action.code)
  const operationalHolds = ['IMAGE_SUBMISSION_UNKNOWN', 'IMAGE_USAGE_UNKNOWN', 'POLL_ERRORS', 'HERO_FAILED',
    'PROVIDER_PLAN_DRIFT', 'DESIGN_CONTRACT_CONFLICT', 'HERO_SOURCE_MISMATCH']
  const unknown = row.jobs.find(job => job.state === 'SUBMISSION_UNKNOWN' || operationalHolds.includes(job.hold?.reason))
  if (unknown) return failure(incidentCode(unknown.hold?.reason ?? unknown.state))
  // 누적 장부의 과거 완료 건을 이번 회차의 유료 공급으로 세지 않는다.
  const newReady = new Set(row.readyThisRun ?? row.selected.map(plan => plan.planHash))
  if (row.jobs.some(job => job.state === 'HERO_READY' && newReady.has(job.planHash))) return { kind: 'NEW_READY' }
  if (!row.selected.length && !row.jobs.some(job => !['HERO_READY','HOLD'].includes(job.state))) return { kind: 'NO_NEW_CANDIDATE' }
  return { kind: 'PENDING' }
}

export function readObservation(log, day, expected) {
  let fd
  try { fd = openSync(log, 'r') }
  catch (error) { if (error.code === 'ENOENT') return failure('RUN_MISSING'); throw error }
  let text, mtime
  try {
    const before = fstatSync(fd)
    text = readFileSync(fd, 'utf8')
    const after = fstatSync(fd)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('LOG_CHANGING')
    mtime = after.mtimeMs
  } finally { closeSync(fd) }
  let daily, trailing
  for (const line of text.split('\n')) {
    if (earlyStops.has(line)) { trailing = line; continue }
    if (!line.startsWith('{')) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (!row || typeof row !== 'object') continue
    if (row?.schemaVersion === 'magazine-vnext-produce/1' && Number.isFinite(Date.parse(row.at))) {
      trailing = undefined
      if (kstDay(Date.parse(row.at)) === day) daily = row
    } else if (earlyStops.has(row?.outcome) || earlyStops.has(row?.code)) {
      trailing = earlyStops.has(row.outcome) ? row.outcome : row.code
    }
  }
  // 초기 오류에는 시각이 없다. 마지막 기록일 때만 이 로그의 수정일과 결합한다.
  if (trailing && kstDay(mtime) === day) return failure(trailing)
  return classify(daily, expected)
}

export async function observe({ log, day, expected, ledger, deliver }) {
  if (!['live','plan'].includes(expected) || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) throw new Error('INVALID_ARGUMENT')
  if (!deliver) return { observation:readObservation(log,day,expected), delivery:'DRY_RUN' }
  const lock = acquireLock({path:ledger+'.lock',label:'magazine-producer-observer'})
  if (!lock.ok) throw new Error(lock.code)
  try {
    const observation = readObservation(log,day,expected)
    let state = { day:'', open:[] }
    try { state = JSON.parse(readFileSync(ledger,'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (typeof state?.day !== 'string' || !Array.isArray(state.open) ||
        !state.open.every(code => code === incidentCode(code))) throw new Error('STATE_INVALID')
    if (day < state.day) return { observation, delivery:'OLDER_DAY' }
    let open = state.open
    let delivery = 'QUIET'
    let causes = []
    if (observation.kind === 'FAILURE' && !open.includes(observation.code)) {
      causes = [observation.code]
      open = [...open, observation.code]
      delivery = 'ALERT_SENT'
    } else if (observation.kind !== 'FAILURE' && observation.kind !== 'PENDING') {
      causes = open.filter(code => observation.kind === 'NEW_READY' || code === 'RUN_MISSING')
      if (causes.length) {
        open = open.filter(code => !causes.includes(code))
        delivery = 'RECOVERY_SENT'
      }
    }
    if (causes.length) {
      const recovered = delivery === 'RECOVERY_SENT'
      const message = buildMessage({severity: recovered ? 'INFO':'ERROR', title: recovered ? '매거진 야간 생산 복구':'매거진 야간 생산 장애',
        reason: day+' · '+causes.join(', '), next: recovered ? '다음 정규 회차를 관측합니다.':'회사 Mac의 해당 회차 로그와 비용 장부를 확인하세요.'})
      if (!(await deliver(message)).sent) return { observation, delivery:'SEND_FAILED' }
    }
    if (causes.length || state.day !== day) writeFileAtomic(ledger,JSON.stringify({day, open})+'\n',{tag:'observer',mode:0o600})
    return { observation, delivery }
  } finally { lock.release() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const arg = k => args.includes(k) ? args[args.indexOf(k)+1] : undefined
  const day = arg('--day')
  const notify = args.includes('--notify')
  if (notify && day !== kstDay(Date.now())) throw new Error('NOTIFY_REQUIRES_TODAY')
  const result = await observe({log:join(homedir(),'Library/Logs/soransoran/magazine-producer.log'), day, expected:arg('--expected'),
    ledger:join(homedir(),'Library/Application Support/soransoran/magazine-incident/producer.json'),
    deliver:notify ? message=>send(message,{dryRun:false}) : undefined})
  console.log(JSON.stringify(result))
  if (result.delivery === 'SEND_FAILED' || result.observation.kind === 'FAILURE') process.exitCode = 1
}
