#!/usr/bin/env tsx
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  captureVoiceEvidence, evidenceRowProblems, memberKeyOf, parseEvidenceUntil, readEvidenceSalt, rowsFromVoiceEvidence,
  speakerHashOf, voiceEvidenceDataDir, type VoiceEvidenceRow,
} from './lib/voice-evidence-capture.mjs'
import { purgeVoiceEvidence } from './lib/voice-evidence-retention.mjs'
import { readUsableVoiceEvidence, readVoiceEvidenceStatus } from './lib/voice-evidence-status.mjs'

let passed = 0
let failed = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) { passed += 1; console.log(`  PASS ${name}`); return }
  failed += 1
  console.error(`  FAIL ${name}${detail === '' ? '' : ` - ${detail}`}`)
}

const now = new Date('2026-10-15T00:00:00.000Z')
const saltValue = 'voice-evidence-test-salt-0123456789abcdef'
const salt = readEvidenceSalt({ SORAN_VOICE_EVIDENCE_SALT: saltValue })
const otherSalt = readEvidenceSalt({ SORAN_VOICE_EVIDENCE_SALT: `${saltValue}-rotated` })
check('salt missing fails closed', readEvidenceSalt({}).ok === false)
check('short salt fails closed', readEvidenceSalt({ SORAN_VOICE_EVIDENCE_SALT: 'short' }).ok === false)
check('valid salt accepted', salt.ok)
check('evidence directory is deploy-independent and dedicated',
  voiceEvidenceDataDir('/tmp/home') === '/tmp/home/Library/Application Support/soransoran/microseed-data/voice-evidence')

const safeText = '그러게요, 이 부분은 다시 생각해 볼 만하네요.'
const author = '바람꽃'
const captured = captureVoiceEvidence({
  source: 'navercafe:test', articleId: '100', runId: 'run-1', now,
  comments: [{ author, text: safeText }],
}, salt)
check('safe public comment captured', captured.stored && captured.rows.length === 1, captured.code)
const row = captured.rows[0]!
check('stored row contains no raw author', !JSON.stringify(row).includes(author))
check('stored row contract passes', evidenceRowProblems(row, [author]).length === 0)
check('speaker HMAC deterministic', salt.ok
  && speakerHashOf(salt.salt, 'navercafe:test', author) === speakerHashOf(salt.salt, 'navercafe:test', author))
check('speaker HMAC is source scoped', salt.ok
  && speakerHashOf(salt.salt, 'navercafe:test', author) !== speakerHashOf(salt.salt, 'navercafe:other', author))
check('member HMAC is source independent', salt.ok
  && row.memberKey === memberKeyOf(salt.salt, author))

const piiTexts = [
  '연락은 010-1234-5678로 주시면 자세히 알려드릴게요.',
  '메일은 sample@example.com 으로 보내 주세요.',
  '서울 강남구 역삼동으로 오시면 바로 찾을 수 있어요.',
  '카 톡 아이디 알려드릴 테니 거기로 이야기해요.',
]
for (const [index, text] of piiTexts.entries()) {
  const result = captureVoiceEvidence({
    source: 'navercafe:test', articleId: String(200 + index), runId: 'run-pii', now,
    comments: [{ author: `작성자${index}`, text }],
  }, salt)
  check(`PII variant ${index + 1} blocked`, result.rows.length === 0)
}
const experience = captureVoiceEvidence({
  source: 'navercafe:test', articleId: '300', runId: 'run-exp', now,
  comments: [{ author: '해바라기', text: '저도 작년에 같은 일을 겪어서 한동안 정말 힘들었어요.' }],
}, salt)
check('lived experience is not retained as quote', experience.rows.length === 0)
const placeholder = captureVoiceEvidence({
  source: 'navercafe:test', articleId: '301', runId: 'run-placeholder', now,
  comments: [{ author: '해바라기', text: '삭제된 댓글입니다.' }],
}, salt)
check('deleted placeholder blocked', placeholder.rows.length === 0)

const readOk = rowsFromVoiceEvidence([row], { salt, members: { memberNames: [], personaNames: [] }, now })
check('valid row is readable', readOk.rows.length === 1)
const readMember = rowsFromVoiceEvidence([row], { salt, members: { memberNames: [author] }, now })
check('real member exact match excluded', readMember.rows.length === 0 && readMember.dropped.REAL_MEMBER_SPEAKER === 1)
const readNormalizedMember = rowsFromVoiceEvidence([row], { salt, members: { memberNames: ['바람 꽃'] }, now })
check('member exclusion uses N2 normalization', readNormalizedMember.rows.length === 0
  && readNormalizedMember.dropped.REAL_MEMBER_SPEAKER === 1)
const readPersona = rowsFromVoiceEvidence([row], { salt, members: { memberNames: [], personaNames: [author] }, now })
check('Persona exact match excluded', readPersona.rows.length === 0 && readPersona.dropped.REAL_MEMBER_SPEAKER === 1)
const splitIdentity: VoiceEvidenceRow = {
  ...row,
  articleId: '101',
  memberKey: `${row.memberKey.slice(0, -1)}${row.memberKey.endsWith('0') ? '1' : '0'}`,
}
const readWholeSpeaker = rowsFromVoiceEvidence([row, splitIdentity], { salt, members: { memberNames: [author] }, now })
check('one member match excludes every row from that speaker', readWholeSpeaker.rows.length === 0
  && readWholeSpeaker.dropped.REAL_MEMBER_SPEAKER === 2)
const readUnknownMembers = rowsFromVoiceEvidence([row], { salt, members: null, now })
check('member set unavailable fails closed', readUnknownMembers.rows.length === 0
  && readUnknownMembers.dropped.REAL_MEMBER_UNMEASURED === 1)
const readRotated = rowsFromVoiceEvidence([row], { salt: otherSalt, members: { memberNames: [] }, now })
check('salt rotation blocks old evidence', readRotated.rows.length === 0 && readRotated.dropped.SALT_ROTATED === 1)
const oldRow: VoiceEvidenceRow = { ...row, capturedAt: '2026-07-01T00:00:00.000Z' }
const readExpired = rowsFromVoiceEvidence([oldRow], { salt, members: { memberNames: [] }, now })
check('90 day retention blocks expired evidence', readExpired.rows.length === 0 && readExpired.dropped.EXPIRED === 1)

// ── 증거 시각 상한 — 계획 도구(persona:expansion)와 기록 도구(persona:reference-supplement-build)가 같은 판독기를 쓴다 ──
const untilZ = parseEvidenceUntil('2026-10-14T12:00:00Z', now)
check('evidence-until accepts a zoned ISO instant and normalizes it', untilZ.ok && untilZ.iso === '2026-10-14T12:00:00.000Z')
const untilKst = parseEvidenceUntil('2026-10-14T21:00:00+09:00', now)
check('evidence-until offset form normalizes to the same instant', untilKst.ok && untilKst.iso === '2026-10-14T12:00:00.000Z')
check('evidence-until without a zone is refused', !parseEvidenceUntil('2026-10-14T12:00:00', now).ok)
check('evidence-until date-only is refused', !parseEvidenceUntil('2026-10-14', now).ok)
check('evidence-until in the future is refused', !parseEvidenceUntil('2026-10-15T00:00:00.001Z', now).ok)
const noUntil = parseEvidenceUntil(null, now)
check('no evidence-until means no bound', noUntil.ok && noUntil.until === null && noUntil.iso === null)
const beforeBound: VoiceEvidenceRow = { ...row, articleId: '120', capturedAt: '2026-10-14T00:00:00.000Z' }
const atBound: VoiceEvidenceRow = { ...row, articleId: '121', capturedAt: '2026-10-14T12:00:00.000Z' }
const afterBound: VoiceEvidenceRow = { ...row, articleId: '122', capturedAt: '2026-10-14T12:00:00.001Z' }
const bounded = rowsFromVoiceEvidence([beforeBound, atBound, afterBound], {
  salt, members: { memberNames: [] }, now, until: untilZ.ok ? untilZ.until : null,
})
check('evidence-until keeps rows captured at or before the bound and drops later rows',
  bounded.rows.length === 2 && bounded.dropped.AFTER_EVIDENCE_UNTIL === 1
  && bounded.rows.every((value) => value.articleId !== '122'))
const unbounded = rowsFromVoiceEvidence([beforeBound, atBound, afterBound], { salt, members: { memberNames: [] }, now })
check('without evidence-until every unexpired row stays', unbounded.rows.length === 3 && unbounded.dropped.AFTER_EVIDENCE_UNTIL === 0)
const readMalformed = rowsFromVoiceEvidence([{ ...row, rawAuthor: author }], {
  salt, members: { memberNames: [] }, now,
})
check('unexpected row field is malformed', readMalformed.rows.length === 0 && readMalformed.dropped.MALFORMED === 1)

const temp = mkdtempSync(join(tmpdir(), 'voice-evidence-check-'))
const missingPlan = purgeVoiceEvidence({ dataDir: join(temp, 'missing'), now, execute: false })
check('missing evidence directory is an empty dry-run', missingPlan.totals.files === 0 && !missingPlan.executed)
const oldPath = join(temp, 'navercafe-voice-test-old.voice-evidence.jsonl')
const mixedPath = join(temp, 'navercafe-voice-test-mixed.voice-evidence.jsonl')
const unrelatedPath = join(temp, 'other.jsonl')
const symlinkTarget = join(temp, 'outside.txt')
const symlinkPath = join(temp, 'navercafe-voice-test-link.voice-evidence.jsonl')
const eligiblePath = join(temp, 'navercafe-voice-test-eligible.voice-evidence.jsonl')
const insecurePath = join(temp, 'navercafe-voice-test-insecure.voice-evidence.jsonl')
writeFileSync(oldPath, `${JSON.stringify(oldRow)}\n`, { mode: 0o600 })
writeFileSync(mixedPath, `${JSON.stringify(oldRow)}\nnot-json\n${JSON.stringify(row)}\n`, { mode: 0o600 })
writeFileSync(unrelatedPath, 'leave-me\n')
writeFileSync(symlinkTarget, 'outside\n')
symlinkSync(symlinkTarget, symlinkPath)
const eligibleRows = [
  { ...row, articleId: '401', text: '그러게요, 찬찬히 다시 보면 답이 보일 것 같아요.' },
  { ...row, articleId: '402', text: '맞아요, 서두르지 말고 하나씩 살펴보면 좋겠네요.' },
  { ...row, articleId: '403', text: '저도 같은 생각이에요, 설명이 참 이해하기 쉽네요.' },
]
writeFileSync(eligiblePath, eligibleRows.map((value) => `${JSON.stringify(value)}\n`).join(''), { mode: 0o600 })
writeFileSync(insecurePath, `${JSON.stringify(row)}\n`, { mode: 0o600 })
chmodSync(insecurePath, 0o644)
const status = readVoiceEvidenceStatus({ dataDir: temp, salt, members: { memberNames: [] }, now })
check('status counts only secure regular evidence files', status.insecureFiles === 1 && status.files === 4)
check('status reports newly eligible stable speaker', status.eligible === 1 && status.nearMiss === 0)
const usable = readUsableVoiceEvidence({ dataDir: temp, salt, members: { memberNames: [] }, now })
check('consumer gets only the same usable anonymous rows counted by status',
  usable.rows.length === usable.status.usableRows
  && usable.rows.every((value) => /^vs1:[0-9a-f]{64}$/.test(value.speakerId)))
const usableBefore = readUsableVoiceEvidence({ dataDir: temp, salt, members: { memberNames: [] }, now, until: new Date('2026-10-01T00:00:00.000Z') })
check('file reader passes the evidence upper bound through — later rows are not usable',
  usableBefore.rows.length === 0 && usableBefore.status.usableRows === 0 && usableBefore.status.dropped.AFTER_EVIDENCE_UNTIL > 0)
const dry = purgeVoiceEvidence({ dataDir: temp, now, execute: false })
check('purge defaults to a write-free plan', !dry.executed && dry.totals.expired === 2 && dry.totals.malformed === 1
  && readFileSync(mixedPath, 'utf8').split('\n').filter(Boolean).length === 3)
const applied = purgeVoiceEvidence({ dataDir: temp, now, execute: true })
check('expired-only file deleted', applied.totals.deletedFiles === 1)
check('mixed file drops expired and malformed rows', readFileSync(mixedPath, 'utf8').split('\n').filter(Boolean).length === 1)
check('rewritten evidence remains mode 0600', (statSync(mixedPath).mode & 0o777) === 0o600)
check('unrelated file untouched', readFileSync(unrelatedPath, 'utf8') === 'leave-me\n')
check('matching symlink is not followed', readFileSync(symlinkTarget, 'utf8') === 'outside\n')

const collector = readFileSync(new URL('./micro-seed-collect-navercafe.mts', import.meta.url), 'utf8')
// 🔴 수집기는 언제나 얇은 행만 쓴다(전문 경로 삭제) — 댓글 DOM 은 salt 문 안에서만 읽는다
const GATE = 'if (evidenceSalt.ok) {\n        const readComments'
const gated = collector.slice(collector.indexOf(GATE), collector.indexOf('console.log(`  ✅', collector.indexOf(GATE)))
const reader = collector.slice(collector.indexOf('async function readArticleComments'), collector.indexOf('\nmain()', collector.indexOf('async function readArticleComments')))
check('collector reads comments only inside the salt gate', collector.indexOf(GATE) > 0 && gated.includes('readArticleComments(accountPage)')
  && (collector.match(/readArticleComments\(accountPage\)/g) ?? []).length === 1)
check('comment reader performs no navigation', !reader.includes('.goto(') && !reader.includes('guardedNavigate'))
check('collector writes evidence with restricted mode', collector.includes('writeSecureJsonl(evidencePath, keptEvidence)')
  && collector.includes('mode: 0o600') && collector.includes('chmodSync(dirname(path), 0o700)')
  && collector.includes('chmodSync(path, 0o600)'))
check('collector and operators share the canonical evidence directory',
  collector.includes('voiceEvidencePathOf(voiceEvidenceDataDir(), CAFE_ID, RUN_ID)'))
check('collector never logs comment text or raw author', !gated.includes('.text}') && !gated.includes('.author}'))

rmSync(temp, { recursive: true, force: true })
console.log(`\nvoice-evidence-capture-check: ${passed} pass / ${failed} fail`)
if (failed > 0) process.exit(1)
