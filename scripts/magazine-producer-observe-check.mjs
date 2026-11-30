/** 실제 Slack 발송 함수의 목적지만 루프백으로 대체한다. 운영 로그와 자격 증명은 사용하지 않는다. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, readFileSync, utimesSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classify, observe, readObservation } from './magazine-producer-observe.mjs'
import { send } from './lib/slack-notify.mjs'

const root = mkdtempSync(join(tmpdir(),'magazine-incident-'))
const log = join(root,'producer.log'), ledger = join(root,'observer.json'), hook = join(root,'mock.env')
const day = '2026-11-30', at = day+'T00:10:00+09:00'
const report = {schemaVersion:'magazine-vnext-produce/1',at,outcome:'RAN',notices:[],selected:[],jobs:[]}
const ready = {...report, jobs:[{planHash:'p',state:'HERO_READY'}],readyThisRun:['p']}
const messages = []
let status = 200
const server = createServer(async (req,res)=>{
  let body=''
  for await (const part of req) body += part
  if (status === 200) messages.push(JSON.parse(body).text)
  res.writeHead(status).end()
})
function writeRows(...rows) {
  writeFileSync(log,rows.map(r=>typeof r==='string' ? r : JSON.stringify(r)).join('\n')+'\n')
  utimesSync(log,new Date(at),new Date(at))
}
try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  writeFileSync(hook,'SLACK_WEBHOOK_URL=http://127.0.0.1:'+server.address().port+'/hook\n',{mode:0o600})
  const deliver = msg=>send(msg,{dryRun:false,path:hook})
  const inspect = expected=>observe({log,ledger,day,expected,deliver})
  assert.deepEqual(readObservation(log,day,'live'),{kind:'FAILURE',code:'RUN_MISSING'})
  for (const early of ['CANARY_CONFIG_INVALID', {outcome:'KEY_MISSING'}]) {
    writeRows({...report,outcome:'PLAN_ONLY'}, early)
    assert.equal(readObservation(log,day,'plan').code, typeof early === 'string' ? early : early.outcome)
  }
  writeRows({...report,outcome:'PLAN_ONLY'})
  assert.equal((await inspect('plan')).delivery,'QUIET')
  assert.equal(classify({...report,outcome:'PLAN_ONLY'},'live').code,'EXPECTED_LIVE')
  writeRows({...report,at:'2026-11-29T00:10:00+09:00'},{outcome:'KEY_UNAVAILABLE'},{code:'VNEXT_PRODUCE_LANE'})
  assert.equal(readObservation(log,day,'live').code,'KEY_UNAVAILABLE')
  status=503
  assert.equal((await inspect('live')).delivery,'SEND_FAILED')
  status=200
  assert.equal((await inspect('live')).delivery,'ALERT_SENT')
  assert.equal((await inspect('live')).delivery,'QUIET')
  writeRows({...report,at:'2026-11-29T00:10:00+09:00'})
  assert.equal((await inspect('live')).delivery,'ALERT_SENT')
  writeRows({...report,outcome:'PLAN_ONLY'})
  assert.equal((await inspect('plan')).delivery,'RECOVERY_SENT')
  assert.deepEqual(JSON.parse(readFileSync(ledger)).open,['KEY_UNAVAILABLE'])
  writeRows({...report,jobs:ready.jobs})
  assert.equal((await inspect('live')).delivery,'QUIET')
  writeRows(ready)
  assert.equal((await inspect('live')).delivery,'RECOVERY_SENT')
  assert.equal((await inspect('live')).delivery,'QUIET')
  assert.equal(messages.length,4)
  assert(messages[0].includes('KEY_UNAVAILABLE') && messages[3].includes('KEY_UNAVAILABLE'))
  assert.equal(classify({...ready,notices:[{code:'SUBMISSION_UNKNOWN'}]},'live').code,'SUBMISSION_UNKNOWN')
  assert.equal(classify({...report,selected:[{planHash:'x'}]},'live').kind,'PENDING')
  assert.equal(classify(report,'live').kind,'NO_NEW_CANDIDATE')
  assert.equal((await observe({log,ledger,day:'2026-11-29',expected:'live',deliver})).delivery,'OLDER_DAY')
  console.log(JSON.stringify({result:'PASS',keyUnavailableAlerts:1,keyUnavailableRecoveries:1,missingAlerts:1,missingRecoveries:1,duplicateMessages:0,actualSlack:0}))
} finally {
  await new Promise(resolve=>server.close(resolve))
  rmSync(root,{force:true,recursive:true})
}
