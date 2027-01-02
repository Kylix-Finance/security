import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publish, readIndex } from '../src/archive.mjs'
import { checkHistory } from '../src/history.mjs'
import { reconcile } from '../src/reconcile.mjs'
import { manifestStub, receiptFor } from './helpers.mjs'
import { canonical, digest, parseStrict } from '../src/canonical.mjs'
import { buildManifest } from '../src/manifest.mjs'
import { verifyEvidence } from '../src/verify-core.mjs'
import { campaign, campaigns, current } from '../src/campaigns.mjs'
import { authorize, complete, keeps, matchesScope, partial, partialLabel, preserve } from '../src/partial.mjs'
import { addProofs, browserComponent, checkPast, checkSuite, lossAmounts, sameProofs } from '../src/proof-run.mjs'
import { changedServices, compareServices, recoveryEvidence } from '../src/services.mjs'
import { publicAttempts, replay, sameResults } from '../src/replay.mjs'
import { attemptsDigest, validateCoverage } from '../src/catalog.mjs'
import { chart, thirdPage } from '../src/third-page.mjs'

const root = new URL('../', import.meta.url)
const scope = parseStrict(readFileSync(new URL('catalog/hub.json', root)))
const options = { scope: digest(canonical(scope)), report: current.report, previous: current.previous, sequence: String(current.sequence) }

test('past campaigns keep their signed scope and their list of proof files', () => {
  for (const own of campaigns.slice(0, -1)) {
    const bytes = readFileSync(new URL(own.catalog, root)), catalog = parseStrict(bytes)
    assert.equal(digest(bytes), own.catalogDigest)
    assert.equal(catalog.campaignId, own.id)
    checkSuite(catalog)
    const kept = readFileSync(new URL(own.suite, root))
    checkPast(catalog, kept)
    assert.throws(() => checkPast(catalog, Buffer.concat([kept, Buffer.from(' ')])), /sha256/)
    const copy = structuredClone(catalog)
    copy.cases.at(-1).reproducibility = copy.cases.at(-1).reproducibility === 'public' ? 'unavailable' : 'public'
    assert.throws(() => checkSuite(copy))
    assert.throws(() => authorize(catalog, { ...options, scope: own.catalogDigest, report: own.report, previous: own.previous, sequence: String(own.sequence) }))
    if (own.strict) assert.throws(() => preserve(copy))
  }
  // Each campaign names the signed manifest of the one before it.
  for (const [i, own] of campaigns.slice(1).entries()) {
    assert.equal(own.previous, digest(readFileSync(new URL('reports/' + campaigns[i].report + '/data/manifest.json', root))))
  }
})

test('the current campaign preserves old cases and blocks a changed scope or wrong sequence', () => {
  checkSuite(scope)
  authorize(scope, options)
  assert.throws(() => authorize(scope, { ...options, scope: '0'.repeat(64) }))
  assert.throws(() => authorize(scope, { ...options, sequence: '2' }))
  assert.throws(() => authorize(scope, { ...options, previous: null }))
  authorize(scope, { scope: options.scope, report: 'HUB-R9999', sequence: '1' })
  const before = parseStrict(readFileSync(new URL(campaigns.at(-2).catalog, root)))
  const found = id => s => s.cases.find(c => c.id === id)
  keeps(scope, before, current.reworded)
  assert.throws(() => keeps(scope, before), 'the new sentences are not allowed without the list')
  for (const mutate of [
    s => { found('HUB-SEC-11-FUNDED')(s).expected = 'Another sentence' },
    s => { found('HUB-SEC-09-TEST')(s).expected = found('HUB-SEC-09-TEST')(before).expected },
    s => { found('HUB-SEC-11-FUNDED')(s).controls = ['SEC-09'] },
    s => { found(before.cases.find(c => c.evidenceKind !== 'model' && c.reproducibility === 'public').id)(s).reproducibility = 'unavailable' },
    s => { found('HUB-SEC-21-DOT')(s).expected = 'Another result' },
    s => { found('HUB-SEC-11-FUNDED')(s).title = 'Another title' },
    s => s.cases.pop(), s => s.controls[0].dependencies.pop(), s => s.cases[0].expected = 'other'
  ]) {
    const copy = structuredClone(scope)
    mutate(copy)
    // The rule itself refuses, without help from the comparison with catalog/source.json.
    assert.throws(() => keeps(copy, before, current.reworded))
    assert.throws(() => preserve(copy))
  }
})

test('the verifier refuses an official report with another ID, number, history or approval than its campaign', async () => {
  const time = '2027-01-02T18:00:00Z', models = replay(root).attempts
  const verify = async ({ catalog = scope, ...facts } = {}) => {
    const { attempts, outputs } = publicAttempts(catalog, structuredClone(models), time)
    addProofs(catalog, new Map(catalog.cases.filter(c => c.evidenceKind !== 'model' && c.reproducibility === 'public').map(c => [c.id, { example: c.id }])), attempts, outputs)
    const catalogBytes = Buffer.from(canonical(catalog))
    const files = { ...outputs, 'catalog.json': catalogBytes,
      'results.json': Buffer.from(canonical({ schemaVersion: 1, campaignId: catalog.campaignId, catalogDigest: digest(catalogBytes), attempts })) }
    const manifest = buildManifest({
      files, reportId: current.report, sequence: current.sequence, previousManifestDigest: current.previous,
      run: { startBlock: 25300000, endBlock: 25300010 }, release: [browserComponent],
      sourceRevision: 'c'.repeat(40), runIds: ['example'], observedAt: time,
      validUntil: '2027-01-20T18:00:00Z', limitations: ['Test data only.'], ...facts
    })
    return (await verifyEvidence(manifest, parseStrict(readFileSync(new URL('policy/trust.json', root))), { file: path => files[path] })).dimensions.integrity
  }
  const old = campaigns.at(-2)
  assert.equal((await verify()).status, 'match')
  assert.equal((await verify({ reportId: 'HUB-R9999', sequence: 1, previousManifestDigest: null })).status, 'match')
  for (const facts of [
    { reportId: old.report }, { reportId: old.report, sequence: old.sequence, previousManifestDigest: old.previous },
    { reportId: 'HUB-R0005' }, { reportId: 'HUB-R0002' }, { sequence: old.sequence }, { sequence: current.sequence + 1 },
    { previousManifestDigest: old.previous }, { previousManifestDigest: '0'.repeat(64) },
    { catalog: { ...structuredClone(scope), expiry: { ...scope.expiry, approval: 'proposed' } } },
    { catalog: { ...structuredClone(scope), campaignId: old.id } }, { catalog: { ...structuredClone(scope), campaignId: 'HUB-CHECK-2' } }
  ]) {
    const { status, reason } = await verify(facts)
    assert.deepEqual([status, reason], ['mismatch', 'Wrong or unapproved campaign'], Object.keys(facts) + ' ' + (facts.reportId ?? facts.sequence ?? ''))
  }
})

test('the verifier itself withholds a pass from every control with unconfirmed service settings', async () => {
  const time = '2027-01-02T18:00:00Z', policy = parseStrict(readFileSync(new URL('policy/hub-deployment.json', root)))
  const models = replay(root).attempts, { attempts, outputs } = publicAttempts(scope, structuredClone(models), time)
  const data = new Map(scope.cases.filter(c => c.evidenceKind !== 'model' && c.reproducibility === 'public').map(c => [c.id, { example: c.id }]))
  addProofs(scope, data, attempts, outputs)
  const files = { ...outputs, 'catalog.json': Buffer.from(canonical(scope)),
    'results.json': Buffer.from(canonical({ schemaVersion: 1, campaignId: scope.campaignId, catalogDigest: options.scope, attempts })) }
  const known = [...policy.reads.map(r => ({ component: r.component, category: r.category, value: '0x01' })), browserComponent]
  const names = ['oracle-a', 'oracle-b', 'api', 'rewards', 'staking', 'worker', 'web'].map(r => 'service-' + r)
  const services = value => names.map(component => ({ component, category: 'service-configuration', value }))
  const states = async (release, live) => {
    const manifest = buildManifest({
      files, reportId: current.report, sequence: current.sequence, previousManifestDigest: current.previous,
      run: { startBlock: 25300000, endBlock: 25300010 }, release, sourceRevision: 'c'.repeat(40), runIds: ['example'],
      observedAt: time, validUntil: '2027-01-20T18:00:00Z', limitations: ['Test data only.']
    })
    const now = Date.parse(time) / 1000 + 60
    const out = await verifyEvidence(manifest, parseStrict(readFileSync(new URL('policy/trust.json', root))), {
      file: path => files[path], provenance: () => true, replay: (c, given) => sameResults(models, given), proofs: (c, given, held) => sameProofs(c, data, given, held),
      now: () => now, deployment: () => ({ block: 25300020, observedAt: now, components: Object.fromEntries(live.map(({ component, category, value }) => [component, { category, value }])) })
    })
    const found = ['passed', 'partial', 'pending', 'failed'].map(s => out.coverage.controls.filter(c => c.state === s).map(c => c.id))
    const counts = out.coverage.counts.controlStates
    assert.deepEqual([counts.passed, counts.partial, counts.pending, counts.failed], found.map(x => x.length))
    return found
  }
  const dependent = scope.controls.filter(c => c.dependencies.includes('service-configuration')).map(c => c.id)
  const open = await states(known, [...known, ...services(null)])
  const confirmed = await states([...known, ...services('a'.repeat(64))], [...known, ...services('a'.repeat(64))])
  assert.deepEqual(open.map(x => x.length), [11, 8, 5, 0])
  const withheld = confirmed[0].filter(id => !open[0].includes(id))
  assert.ok(withheld.length > 0)
  assert.ok(withheld.every(id => dependent.includes(id)))
  assert.ok(open[0].every(id => !dependent.includes(id)))
})

test('missing cases remain pending and auxiliary files cannot earn credit alone', () => {
  const { attempts, outputs } = publicAttempts(scope, replay(root).attempts, '2026-12-28T01:00:00Z')
  const data = new Map(scope.cases.filter(c => c.evidenceKind !== 'model' && c.reproducibility === 'public').map(c => [c.id, { example: c.id }]))
  assert.throws(() => addProofs(scope, new Map(), structuredClone(attempts), {}))
  addProofs(scope, data, attempts, outputs)
  const files = new Map(Object.entries(outputs))
  assert.equal(sameProofs(scope, data, attempts, files).length, data.size)
  const report = { schemaVersion: 1, campaignId: scope.campaignId, attempts, catalogDigest: options.scope }
  const coverage = validateCoverage(scope, report)
  assert.ok(matchesScope(coverage, scope))
  for (const mutate of [c => c.cases.pop(), c => { c.cases[1] = c.cases[0] }, c => c.controls[0].cases.pop(), c => { c.controls[1] = c.controls[0] }]) {
    const copy = structuredClone(coverage)
    mutate(copy)
    assert.equal(matchesScope(copy, scope), false)
  }
  assert.equal(coverage.counts.controlStates.passed, 0)
  assert.equal(coverage.counts.cases.pending, scope.cases.filter(c => c.reproducibility === 'unavailable').length)
  assert.equal(complete({ reportId: options.report, coverage }), false)
  assert.equal(chart(coverage.controls).match(/<rect/g).length, 24)

  // Every field of a labelled partial report is needed.
  const recorded = { catalogDigest: options.scope, attempts: attempts.length, attemptsDigest: attemptsDigest(report), verified: attempts.filter(a => data.has(a.caseId)).map(a => a.attemptId) }
  const services = ['oracle-a', 'oracle-b', 'api', 'rewards', 'staking', 'worker', 'web'].map(r => 'service-' + r)
  const unconfirmed = scope.controls.filter(c => c.dependencies.includes('service-configuration')).map(c => c.id)
  const credited = validateCoverage(scope, report, recorded)
  for (const c of credited.controls) if (c.state === 'passed' && unconfirmed.includes(c.id)) {
    c.state = 'partial'
    credited.counts.controlStates.passed--
    credited.counts.controlStates.partial++
  }
  assert.deepEqual(['passed', 'partial', 'pending', 'failed'].map(s => credited.controls.filter(c => c.state === s).length), [11, 8, 5, 0])
  const names = ['integrity', 'provenance', 'scope', 'release', 'order', 'reproducibility', 'code', 'configuration', 'freshness', 'history']
  const result = {
    reportId: current.report, catalogDigest: options.scope, coverage: credited, limitations: [partialLabel(scope, services)],
    drift: { block: 25100000, changed: [], reassess: [], unconfirmed, unknown: services.map(component => ({ component, category: 'service-configuration' })) },
    dimensions: Object.fromEntries(names.map(n => [n, { status: 'match' }]))
  }
  assert.equal(partial(result), true)
  assert.equal(partial(null), false)
  assert.equal(complete(result), false)
  for (const id of scope.cases.filter(c => c.reproducibility === 'unavailable').map(c => c.id)) assert.ok(result.limitations[0].includes(id), id)
  for (const change of [
    r => { r.reportId = 'HUB-R9999' }, r => { r.reportId = 'HUB-R0003' }, r => { r.catalogDigest = '0'.repeat(64) },
    r => { r.limitations = [] }, r => { r.limitations.unshift('Another limit') },
    r => { r.limitations[0] = r.limitations[0].replace(', HUB-SEC-21-USDT-OUT', '') },
    r => { r.limitations[0] = partialLabel(scope, services.slice(1)) },
    r => { r.coverage.completeness = 'unknown' },
    r => { r.coverage.cases.find(c => c.state === 'pending').state = 'passed' },
    r => { r.coverage.cases.find(c => c.state === 'passed').state = 'failed' },
    r => { r.coverage.cases.find(c => c.state === 'passed').state = 'pending' },
    r => { r.coverage.controls.find(c => c.state === 'pending').state = 'failed' },
    r => { r.coverage.controls.find(c => c.id === 'SEC-22').state = 'passed' },
    r => { r.coverage.controls.find(c => c.id === 'SEC-21').state = 'passed' },
    r => { r.drift.unknown.pop(); r.limitations[0] = partialLabel(scope, services.slice(0, -1)) },
    r => { r.drift.unknown.push(r.drift.unknown[0]) },
    r => { r.drift.unconfirmed = unconfirmed.filter(id => id !== 'SEC-22'); r.coverage.controls.find(c => c.id === 'SEC-22').state = 'passed' },
    r => { Object.assign(r.coverage.controls.find(c => c.id === 'SEC-21'), { state: 'passed', withheld: false, missingEvidence: [] }) },
    r => { r.coverage.controls.find(c => c.id === 'SEC-13').state = 'partial'; r.coverage.counts.controlStates.partial++; r.coverage.counts.controlStates.pending-- },
    r => { r.coverage.publicCoverage = 'full' }, r => { r.coverage.counts.controlStates.passed++ }, r => { r.coverage.counts.cases.pending-- },
    r => { r.coverage.controls.find(c => c.id === 'SEC-13').missingEvidence = [] },
    r => { r.coverage.counts.attempts = 0 }, r => { r.coverage.cases.find(c => c.id === 'HUB-SEC-03-TEST').attempts = 0 },
    r => { r.coverage.cases.find(c => c.id === 'HUB-SEC-13-HUB').disclosure = 'public' },
    r => { delete r.coverage.counts.controlStates }, r => { delete r.coverage.controls[12].missingEvidence }, r => { delete r.coverage.counts },
    r => { delete r.coverage }, r => { delete r.dimensions.history }, r => { delete r.drift.unknown }, r => { delete r.drift.block }, r => { r.coverage.extra = 1 }, r => { r.drift.extra = 1 },
    r => { r.drift = null }, r => { r.drift.changed.push({ component: 'usdc-limits', category: 'risk-limits' }) },
    r => { r.drift.reassess.push('SEC-10') },
    r => { r.drift.unknown.push({ component: 'usdc-limits', category: 'risk-limits' }) },
    ...names.flatMap(n => ['unknown', 'mismatch'].map(status => r => { r.dimensions[n].status = status }))
  ]) {
    const copy = structuredClone(result)
    change(copy)
    assert.equal(partial(copy), false, String(change))
  }

  // Reconciliation accepts the named gaps, keeps them visible and refuses another Hub state or manifest.
  const dir = mkdtempSync(join(tmpdir(), 'kylix-third-'))
  try {
    const stub = canonical({ ...parseStrict(manifestStub(scope.campaignId, current.report)), run: { startBlock: 50, endBlock: 105 } })
    const entry = { campaignId: scope.campaignId, supersedes: null, reason: null, recordedAt: '2026-12-31T00:00:00Z' }
    for (const [kind, reportId, files] of [['scope', null, [readFileSync(new URL('catalog/hub.json', root))]], ['report', current.report, [stub, 'results']]]) {
      const e = { ...entry, kind, reportId, artifact: digest(files[0]) }
      publish(dir, e, files, { receipt: receiptFor(e) })
    }
    const record = (purpose, artifact, number) => ({ status: 'match', block: { number }, record: { purpose, campaignId: scope.campaignId, digest: artifact } })
    const receipts = { scope: record('SCOPE', options.scope, 40), report: record('REPORT', digest(stub), 120) }
    const verified = r => ({ ...result, manifestDigest: digest(stub), dimensions: { ...result.dimensions, scope: { status: 'match', block: r.scope.block }, release: { status: 'match', block: r.report.block } } })
    const verification = verified(receipts)
    const match = { status: 'match' }
    const state = { verification, drift: result.drift, trustedHead: checkHistory(readIndex(dir)).head, catalogDigest: options.scope, manifestDigest: digest(stub), order: match,
      receipts, signerAvailable: true, findings: { confirmed: 0, published: 0, withheld: 0 }, liveLimits: 'L', capReview: { limits: 'L' }, disclosureApproved: true }
    const good = reconcile(dir, current.report, state)
    assert.deepEqual([good.complete, good.pending, good.differences], [true, [], []])
    assert.deepEqual(good.partial, { label: result.limitations[0], unconfirmed })
    assert.equal(reconcile(dir, current.report, { ...state, drift: { ...result.drift, unconfirmed: [] } }).complete, false)
    assert.equal(reconcile(dir, current.report, { ...state, verification: { ...verification, manifestDigest: '0'.repeat(64) } }).complete, false)
    assert.equal(reconcile(dir, current.report, { ...state, verification: { ...verification, limitations: [] } }).complete, false)
    assert.equal(reconcile(dir, current.report, { ...state, verification: undefined }).complete, false)
    for (const [purpose, number] of [['scope', 51], ['report', 30], ['report', 105], ['report', null]]) {
      const moved = structuredClone(receipts)
      moved[purpose].block.number = number
      assert.ok(reconcile(dir, current.report, { ...state, receipts: moved, verification: verified(moved) }).differences.length, purpose + number)
      assert.ok(reconcile(dir, current.report, { ...state, verification: verified(moved) }).differences.length)
    }
    for (const gone of ['reassess', 'unconfirmed']) {
      const drift = { ...result.drift }
      delete drift[gone]
      assert.equal(reconcile(dir, current.report, { ...state, drift }).complete, false)
      assert.equal(reconcile(dir, current.report, { ...state, drift, verification: { ...verification, drift } }).complete, false)
    }
    for (const receipts of [undefined, {}, { scope: match, report: match }]) assert.equal(reconcile(dir, current.report, { ...state, receipts }).complete, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  const pending = attempts.find(a => a.result === 'pending')
  pending.result = 'passed'
  assert.equal(sameProofs(scope, data, attempts, files), null)
  assert.throws(() => thirdPage('reports/HUB-R0002'), /reviewed/)
})

test('service role, commit, approved digest and measurement age are all required', () => {
  const rec = { commit: 'a'.repeat(40), configDigest: 'b'.repeat(64), timestamp: 100 }
  const baseline = { api: rec }
  for (const timestamp of ["100", null, 0]) assert.equal(compareServices(baseline, { api: { ...rec, timestamp } }, 101).missing.length, 7)
  assert.equal(compareServices(baseline, baseline, 101).missing.length, 6)
  assert.equal(compareServices({}, baseline, 101).missing.length, 7)
  assert.deepEqual(changedServices(baseline, { api: { ...rec, timestamp: 200 } }), [])
  assert.deepEqual(changedServices(baseline, { api: { ...rec, commit: 'c'.repeat(40) } }), ['api'])
  assert.deepEqual(changedServices(baseline, {}), [])
  assert.equal(compareServices(baseline, baseline, 281).missing.length, 7)
  assert.equal(compareServices(baseline, baseline, 99).missing.length, 7)
  for (const changed of [{ commit: 'c'.repeat(40) }, { configDigest: 'c'.repeat(64) }]) {
    assert.deepEqual(compareServices(baseline, { api: { ...rec, ...changed } }, 101).differences, ['api'])
  }
})

test('each fixed-time settlement must reconcile its own loss amounts', () => {
  const log = [
    '[PASS] test_r3Delayed()','rawUSDC: 55556000,0,9444000,0,0,9444000',
    '[PASS] test_r3DelayedWithBuffer()','rawUSDC: 55556000,0,9444000,0,2000000,7444000',
    '[PASS] test_r3Immediate()','rawUSDC: 56875000,8125000,0,0,0,0'
  ].join('\n')
  assert.equal(lossAmounts(log).amounts.DelayedWithBuffer[5], 7444000)
  assert.throws(() => lossAmounts(log.replace('7444000', '7443999')))
  assert.throws(() => lossAmounts(log.replace('DelayedWithBuffer', 'Delayed')))
})

test('recovery requires an outage, every service and a later matching position or price', () => {
  assert.throws(() => recoveryEvidence(null, 'a'.repeat(64)))
  const config = { configDigest: 'b'.repeat(64), commit: 'c'.repeat(40) }
  const roles = ['web','api','oracle-a','oracle-b','worker','rewards','staking']
  const approved = Object.fromEntries(roles.map(role => [role, config]))
  const time = sec => '2026-01-01T00:00:' + String(sec).padStart(2, '0') + '.000Z'
  const initial = { height: 1, hash: '1'.repeat(64), resultDigest: '2'.repeat(64) }
  const final = { height: 3, hash: 'e'.repeat(64), resultDigest: '3'.repeat(64) }
  const route = {
    initial: { ...initial, finalizedHeight: 2, at: time(1) },
    final: { ...final, finalizedHeight: 3, at: time(14) }
  }
  const example = {
    environment: 'isolated', browser: 'a'.repeat(64), action: 'read-position',
    sourceDigest: 'd'.repeat(64), operatorRecordDigest: 'f'.repeat(64),
    opened: time(0), started: time(3), firstVisible: time(18),
    routes: { 'route-a': route, 'route-b': structuredClone(route) },
    samples: [
      { at: time(2), state: 'position', ...initial },
      { at: time(4), state: 'stale', ...initial },
      { at: time(8), state: 'unavailable', height: null, hash: null, resultDigest: null },
      { at: time(18), state: 'position', ...final }
    ],
    initialBlock: 1, finalizedBlock: 3, finalizedHash: 'e'.repeat(64),
    expectedDigest: final.resultDigest, visibleDigest: final.resultDigest,
    restored: roles.map(role => ({ role, ...config, at: '2026-01-01T00:00:12.000Z' }))
  }
  const check = (r, control) => recoveryEvidence(r, example.browser, approved, control)
  assert.equal(check(example).elapsedMs, 15000)
  for (const change of [{ finalizedBlock: 1 }, { browser: 'f'.repeat(64) }, { visibleDigest: null },
    { restored: example.restored.slice(1) }, { firstVisible: '2026-01-01T00:00:10.000Z' }]) {
    assert.throws(() => check({ ...example, ...change }))
  }

  for (const mutate of [
    r => { r.expectedDigest = r.visibleDigest = '0'.repeat(64) },
    r => { r.opened = time(2) },
    r => { r.firstVisible = r.samples[3].at = '9999-01-01T00:00:00.000Z' },
    r => { r.sourceDigest = '0'.repeat(64) },
    r => { r.samples.splice(2, 1) },
    r => { r.samples[2].at = time(13) },
    r => { r.samples[1].hash = '4'.repeat(64) },
    r => { r.samples[1].resultDigest = '4'.repeat(64) },
    r => { r.samples[1].state = 'position' },
    r => { r.samples[3].at = time(17) },
    r => { r.routes['route-b'].initial.finalizedHeight = 4 },
    r => { r.routes['route-b'].final.hash = '4'.repeat(64) },
    r => { r.routes['route-a'].final.at = time(6) },
    r => { delete r.routes['route-a'] }
  ]) {
    const copy = structuredClone(example)
    mutate(copy)
    assert.throws(() => check(copy), /recovery/)
  }
  assert.throws(() => recoveryEvidence(example, example.browser, { ...approved, keeper: config }))

  const price = structuredClone(example)
  price.action = 'read-price'
  for (const sample of price.samples) {
    sample.repaymentAvailable = true
    if (sample.state === 'position') sample.state = 'priced'
    if (sample.state === 'unavailable') sample.state = 'price-unavailable'
  }
  assert.equal(check(price, 'SEC-02').repaymentAvailable, true)
  assert.throws(() => check(price))
  assert.throws(() => check(example, 'SEC-02'))
  assert.throws(() => check(example, 'SEC-03'))
  for (const mutate of [
    r => { r.samples[2].state = 'unavailable' },
    r => { r.samples[2].repaymentAvailable = false },
    r => { delete r.samples[0].repaymentAvailable },
    r => { r.samples[2].at = time(11)
      for (const row of r.restored) if (row.role.startsWith('oracle-')) row.at = time(10)
    }
  ]) {
    const copy = structuredClone(price)
    mutate(copy)
    assert.throws(() => check(copy, 'SEC-02'), /recovery/)
  }
})
