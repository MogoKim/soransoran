#!/usr/bin/env node
/** 공개 글로 연결할 수 있는 후속 질문을 저장된 검색 근거에서 찾는다. 출력은 연구 후보이며 원고·운영 장부에는 쓰지 않는다. */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { INPUT_FILES } from './lib/magazine-graph-build.mjs'
import { parseGraphControl } from './lib/magazine-graph-control.mjs'
import { acceptEvidenceDoc, parsePlanInputBundle, planInputRel } from './lib/magazine-content-plan-input.mjs'
import { compileContentPlans, parseArticleIdentityText, releaseBindingOf } from './lib/magazine-content-plan.mjs'
import { provenanceOverlay } from '../src/lib/magazine-provenance-rule.mjs'
import { isPublicAt } from './lib/magazine-public-rule.mjs'

const options = Object.fromEntries(['product-root','snapshot','archive','as-of','since'].map(k => [k,{type:'string'}]))
const { values } = parseArgs({options})
if (Object.keys(options).some(k => !values[k])) throw Error('필수 인자 --product-root --snapshot --archive --since --as-of')
const product = resolve(values['product-root'])
const archive = realpathSync(values.archive)
const since = Date.parse(values.since), asOf = Date.parse(values['as-of'])
if (!Number.isFinite(since) || !Number.isFinite(asOf) || since > asOf) throw Error('INVALID_WINDOW')
const read = path => readFileSync(path,'utf8')
const sha = text => createHash('sha256').update(text).digest('hex')
const norm = s => s.normalize('NFKC').trim().replace(/\s+/gu,' ')
const control = parseGraphControl(read(join(product,'src/content/magazine/graph/control.ts')))
if (!control) throw Error('CONTROL_UNREADABLE')
const bundle = parsePlanInputBundle(read(join(product,planInputRel(control.graphVersion))))
if (bundle.graphVersion !== control.graphVersion) throw Error('GRAPH_VERSION_MISMATCH')
function snapshotRows(name) {
  const text = read(join(values.snapshot,name))
  if (sha(text) !== bundle.provenance.research.inputHashes[name]) throw Error('SNAPSHOT_MISMATCH '+name)
  return text.trimEnd().split('\n').map(line => JSON.parse(line))
}
const intents = new Map(snapshotRows(INPUT_FILES.canonical).map(i => [i.intentId,i]))
const edges = snapshotRows(INPUT_FILES.graph)
const articles = parseArticleIdentityText(read(join(product,'src/content/magazine/articles.ts')))
if (!articles.ok) throw Error(articles.code)
const compiled = compileContentPlans({bundle})
const publiclyVisible = articles.rows.filter(article => isPublicAt(article, asOf))
const publicSlugs = new Set(publiclyVisible.map(article => article.slug))
const mapped = new Set([...bundle.mappings.map(m => m.intentId), ...articles.rows.map(a=>a.release?.intentId).filter(Boolean)])
// 새로 발행한 글도 공개 시각과 release 출처가 제품과 일치하면 다음 글의 읽을거리가 된다.
const canonical = bundle.mappings.map(m => ({intent:m.intentId, slug:m.slug}))
const released = provenanceOverlay({
  canonical,
  graphIntentIds: bundle.intents.map(i => i.intentId),
  rows: publiclyVisible.filter(a => a.release),
  binding: releaseBindingOf(compiled),
})
const byIntent = new Map()
for (const {intent, slug} of [...canonical, ...released]) {
  if (!publicSlugs.has(slug)) continue
  if (!byIntent.has(intent)) byIntent.set(intent, new Set())
  byIntent.get(intent).add(slug)
}
const destinations = [...byIntent].filter(([, slugs]) => slugs.size === 1)
  .map(([intentId, slugs]) => ({intentId, slug:[...slugs][0]}))
const clusters = new Map(bundle.intents.map(i => [i.intentId,i.cluster]))
const adjacent = new Map()
for (const {fromIntentId, toIntentId} of edges) {
  for (const [from, to] of [[fromIntentId,toIntentId],[toIntentId,fromIntentId]]) {
    if (!adjacent.has(from)) adjacent.set(from,new Set())
    adjacent.get(from).add(to)
  }
}
const plannedIntents = new Set(compiled.plans.map(plan => plan.intentId))
const docs = new Map()
function observation(ref) {
  if (docs.has(ref)) return docs.get(ref)
  let found = null
  try {
    if (typeof ref === 'string' && /^(?:account-\d+\/)?evidence\/[\w-]+\/[\w.-]+\.json$/.test(ref)) {
      const path = realpathSync(join(archive,ref))
      if (path.startsWith(archive+sep)) {
        const text = read(path)
        if (acceptEvidenceDoc(text)) {
          const d = JSON.parse(text)
          const time = Date.parse(d.observedAt)
          if (d.providerQuery === d.query && time >= since && time <= asOf) found = d
        }
      }
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  docs.set(ref,found)
  return found
}
const surface = new Map([['관련 검색어','relatedSearches'],['People also ask','peopleAlsoAsk'],['자동완성','autocomplete']])
function* seeds(id) {
  for (const e of intents.get(id)?.evidenceRefs ?? []) {
    if (e.invalidVerdict || typeof e.seedQuery !== 'string' || !e.seedQuery.trim()) continue
    const doc = observation(e.evidencePath)
    if (!doc) continue
    const term = norm(e.seedQuery), field = surface.get(e.observedAs)
    const kind = term === norm(doc.query) ? 'QUERY' : field
    if (kind !== 'QUERY' && !doc[field]?.some(x => typeof x === 'string' && norm(x) === term)) continue
    yield {ref:e.evidencePath,doc,term,kind}
  }
}
const proposals = []
const awaitingPublicTarget = []
for (const h of compiled.held) {
  const source = h.intentId
  if (mapped.has(source) || !control.enabled || control.killSwitch.tripped || !control.enabledClusters.includes(clusters.get(source))) continue
  if (h.reasons.length !== 1 || h.reasons[0] !== 'DIRECT_RELATION_MINIMUM_UNMET') continue
  const neighbors = adjacent.get(source) ?? new Set()
  const targets = destinations.filter(d => d.intentId !== source && neighbors.has(d.intentId))
  if (!targets.length) {
    const plannedNeighbors = [...neighbors].filter(id => id !== source && plannedIntents.has(id) && !mapped.has(id)).sort()
    awaitingPublicTarget.push({source,plannedNeighbors})
  }
  for (const {intentId:target,slug} of targets) {
    const matches = new Map()
    for (const a of seeds(source)) {
      if (a.kind !== 'QUERY') continue
      for (const b of seeds(target)) {
        if (a.ref === b.ref || a.doc.providerQuery === b.doc.providerQuery) continue
        for (const field of ['peopleAlsoAsk','relatedSearches']) {
          if (!a.doc[field].some(x => typeof x === 'string' && norm(x) === b.term)) continue
          const match = {term:b.term,surface:field,sourceRef:a.ref,targetRef:b.ref,targetSurface:b.kind}
          matches.set(JSON.stringify(match),match)
        }
      }
    }
    if (matches.size) proposals.push({source,target,slug,matches:[...matches.values()]})
  }
}
console.log(JSON.stringify({graphVersion:bundle.graphVersion,since:values.since,asOf:values['as-of'],proposals,awaitingPublicTarget},null,2))
