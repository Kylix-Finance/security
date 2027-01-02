import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canonical, digest, parseStrict } from '../src/canonical.mjs'
import { buildCatalog, validateCoverage } from '../src/catalog.mjs'
import { buildManifest } from '../src/manifest.mjs'
import { addProofs, browserComponent, checkSuite, firstManifest, observations, sameProofs } from '../src/proof-run.mjs'
import { publicAttempts, replay, sameResults } from '../src/replay.mjs'
import { verifyEvidence } from '../src/verify-core.mjs'

const root = new URL('../', import.meta.url)
const bytes = path => readFileSync(new URL(path, root))
const load = path => parseStrict(bytes(path))
const before = load('reports/HUB-R0001/data/catalog.json')
const scope = load('reports/HUB-R0002/data/catalog.json')
const time = '2026-12-28T01:00:00Z'
const models = replay(root, 'reports/HUB-R0002/data/catalog.json').attempts
function fixture() {
  const { attempts, outputs } = publicAttempts(scope, models, time)
  const examples = new Map(scope.cases.filter(c => c.evidenceKind !== 'model' && c.reproducibility === 'public').map(c => [c.id, { example: c.id }]))
  addProofs(scope, examples, attempts, outputs)
  const catalogDigest = digest(bytes('reports/HUB-R0002/data/catalog.json'))
  const results = { schemaVersion: 1, campaignId: scope.campaignId, catalogDigest, attempts }
  const files = { ...outputs, 'catalog.json': bytes('reports/HUB-R0002/data/catalog.json'), 'results.json': Buffer.from(canonical(results)) }
  const manifest = buildManifest({
    files, reportId: 'HUB-R0002', sequence: 2, previousManifestDigest: firstManifest,
    run: { startBlock: 25000000, endBlock: 25000010 }, release: [browserComponent],
    sourceRevision: 'c'.repeat(40), runIds: ['example'], observedAt: time,
    validUntil: '2027-01-26T01:00:00Z', limitations: ['Test data only.']
  })
  return { manifest, files, attempts, examples, results }
}
test('the next scope preserves all control requirements, models and first report bytes', () => {
  assert.equal(digest(bytes('reports/HUB-R0001/data/manifest.json')), firstManifest)
  assert.deepEqual(scope.controls, before.controls)
  assert.deepEqual(scope.cases.filter(c => c.evidenceKind === 'model'), before.cases)
  assert.equal(digest(bytes('reports/HUB-R0002/data/catalog.json')), '217a0df929898157c8d5ca6ec2d933a9416bfe23a75ce78d629ccfa96ad1f6dc')
  checkSuite(scope)
  const old = load('reports/HUB-R0001/data/results.json')
  assert.equal(sameResults(replay(root, 'reports/HUB-R0001/data/catalog.json').attempts, old.attempts), true)
  assert.equal(validateCoverage(before, old).counts.controlStates.partial, 4)
})
test('a changed input, wrong group or absent proof is refused', () => {
  for (const change of [
    c => { c.controls = ['SEC-01'] },
    c => { c.evidenceKind = 'model' },
    c => { c.fixture.sha256 = '0'.repeat(64) }
  ]) {
    const other = structuredClone(scope)
    change(other.cases.find(c => c.id === 'HUB-SEC-22-OPS'))
    assert.throws(() => checkSuite(other))
  }
  assert.throws(() => observations(() => 'PASSED: no actual observations'))
})
test('a model alone does not count when its kind is not required', () => {
  const { results } = fixture()
  const out = validateCoverage(scope, results)
  assert.deepEqual(out.controls.filter(c => c.state === 'partial').map(c => c.id), ['SEC-02', 'SEC-20'])
  assert.equal(out.counts.controlStates.passed, 0)
  const a = results.attempts.find(r => r.caseId === 'HUB-SEC-09-TEST')
  Object.assign(a, { result: 'failed', reason: 'Example disagreement' })
  assert.equal(validateCoverage(scope, results).controls.find(c => c.id === 'SEC-09').state, 'failed')
})
test('a claim needs the attestation, a repeat and its own exact evidence file', async () => {
  const { manifest, files, examples } = fixture()
  const adapters = {
    file: path => files[path], provenance: () => true,
    replay: (c, attempts) => sameResults(models, attempts),
    proofs: (c, attempts, given) => sameProofs(c, examples, attempts, given)
  }
  const verify = override => verifyEvidence(manifest, load('policy/trust.json'), { ...adapters, ...override })
  const out = await verify()
  assert.equal(out.dimensions.integrity.status, 'match')
  assert.equal(out.dimensions.reproducibility.status, 'match')
  assert.deepEqual(out.coverage.controls.filter(c => c.state === 'passed').map(c => c.id),
    ['SEC-04', 'SEC-05', 'SEC-09', 'SEC-10', 'SEC-11', 'SEC-22', 'SEC-24'])
  assert.equal(out.coverage.controls.find(c => c.id === 'SEC-19').state, 'partial')
  assert.equal(out.coverage.counts.controlStates.partial, 8)
  for (const missing of ['provenance', 'replay', 'proofs']) {
    const absent = await verify({ [missing]: undefined })
    assert.equal(absent.coverage.counts.controlStates.passed, 0)
  }
  const wrong = await verify({ file: path => path === 'evidence/HUB-SEC-04-HUB.json' ? files['evidence/HUB-SEC-05-HUB.json'] : files[path] })
  assert.equal(wrong.dimensions.integrity.status, 'mismatch')
  assert.equal(wrong.coverage, null)
  examples.get('HUB-SEC-04-HUB').example = 'different'
  const changed = await verify()
  assert.equal(changed.dimensions.reproducibility.status, 'mismatch')
  assert.equal(changed.coverage.counts.controlStates.passed, 0)
})
test('service recovery cannot borrow a result from a different observation', () => {
  const { files, attempts, examples } = fixture()
  const pending = attempts.find(a => a.caseId === 'HUB-SEC-19-SERVICES')
  const replayed = attempts.find(a => a.caseId === 'HUB-SEC-19-OPS')
  Object.assign(pending, { result: 'passed', files: replayed.files, observed: replayed.observed, reason: null })
  assert.equal(sameProofs(scope, examples, attempts, new Map(Object.entries(files))), null)
})
test('historical approval plans and the newer recovery experiment have separate build records', () => {
  const current = load('proofs/sec-22/638ea240.json')
  const earlier = load('proofs/sec-22/record.json')
  assert.notEqual(current.source, earlier.source)
  assert.equal(load('proofs/sec-19/observations.json').revision, current.source)
  assert.equal(earlier.source, '1c7f53b5db34b7d485890a642e58cb87a7d15552')
  assert.equal(browserComponent.value, current.builtBrowser)
})

test('checking file integrity alone never claims that cases were repeated', async () => {
  const { execFileSync } = await import('node:child_process')
  const output = execFileSync(process.execPath, ['src/verify.mjs', '--release', 'reports/HUB-R0001/data', '--require', 'integrity'], { cwd: root, encoding: 'utf8' })
  assert.match(output, /Reported results show 6 of 6 cases passed/)
  assert.match(output, /reproducibility\s+unknown/)
  assert.doesNotMatch(output, /Controls credited|Evidence checked/)
})
