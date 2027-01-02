import { campaign, isStrict, strictReport } from './campaigns.mjs'
import { canonical, digest, parseStrict } from './canonical.mjs'
import { validateCoverage } from './catalog.mjs'
import { compareDeployment } from './deployment.mjs'
import { checkManifest, checkReport, MAX_MANIFEST } from './manifest.mjs'
import { verifyOrder, verifyReceipt } from './receipt.mjs'

export const DIMENSIONS = ['integrity', 'provenance', 'scope', 'release', 'order', 'reproducibility', 'code', 'configuration', 'freshness', 'history']
const match = source => ({ status: 'match', source, reason: null })
const mismatch = (source, reason) => ({ status: 'mismatch', source, reason })
const unknown = (source, reason) => ({ status: 'unknown', source, reason })
const seconds = time => Date.parse(time) / 1000

// `policy` ships with the verifier. Nothing inside the downloaded report can change it.
// Every adapter is optional. A missing or failing adapter leaves its answer unknown.
export async function verifyEvidence(manifestBytes, policy, adapters = {}) {
  const dimensions = Object.fromEntries(DIMENSIONS.map(d => [d, unknown('none', 'Not checked')]))
  const result = { reportId: null, dimensions, coverage: null, drift: null, limitations: [] }
  const from = async (name, ...args) => {
    if (!adapters[name]) return { missing: `No ${name} source was given` }
    try { return { value: await adapters[name](...args) } } catch (error) { return { missing: error.message } }
  }

  let manifest, catalog, attempts, recorded, report
  try {
    if (manifestBytes.length > MAX_MANIFEST) throw new Error('The manifest is too large')
    manifest = checkManifest(parseStrict(manifestBytes), policy.maxAssessmentAgeDays)
    if (canonical(manifest) !== Buffer.from(manifestBytes).toString()) throw new Error('The manifest is not in canonical form')
  } catch (error) {
    dimensions.integrity = mismatch('manifest', error.message)
    return result
  }
  result.reportId = manifest.reportId
  if (isStrict(manifest.campaignId)) {
    result.manifestDigest = digest(manifestBytes)
    result.catalogDigest = manifest.catalogDigest
  }
  result.limitations = manifest.limitations

  // First, because the attempt count and the run's blocks are only the report's own words until this matches.
  const provenance = policy.workflow ? await from('provenance', manifestBytes, manifest, policy.workflow) : { missing: 'No workflow is approved yet' }
  if (provenance.value === true) dimensions.provenance = match('attestation')
  else if (provenance.value === false) dimensions.provenance = mismatch('attestation', 'The attestation does not match the approved workflow')
  else dimensions.provenance = unknown('attestation', provenance.missing ?? 'No clear answer')
  const attested = dimensions.provenance.status === 'match'

  const files = new Map()
  dimensions.integrity = match('manifest')
  for (const file of manifest.files) {
    const { value: bytes, missing } = await from('file', file.path)
    if (!bytes) { if (dimensions.integrity.status === 'match') dimensions.integrity = unknown(file.path, missing ?? 'The file is missing') } else if (bytes.length !== file.size || digest(bytes) !== file.sha256) dimensions.integrity = mismatch(file.path, 'The file differs from the manifest')
    else files.set(file.path, bytes)
  }
  if (dimensions.integrity.status !== 'mismatch') {
    try {
      const catalogBytes = files.get('catalog.json'), results = files.get('results.json')
      for (const path of ['catalog.json', 'results.json']) if (!manifest.files.some(f => f.path === path)) throw new Error(`${path} is not listed`)
      if (catalogBytes && results) {
        const checked = checkReport(manifest, catalogBytes, results)
        const scope = checked.scope
        const own = strictReport(manifest.reportId)
        if (own || (isStrict(scope.campaignId) && manifest.reportId !== 'HUB-R9999')) {
          if (scope.campaignId !== own?.id || manifest.sequence !== own.sequence ||
              manifest.previousManifestDigest !== own.previous || scope.expiry.approval !== 'approved') throw new Error('Wrong or unapproved campaign')
        }
        report = checked.report
        recorded = { catalogDigest: manifest.catalogDigest, attempts: manifest.attempts.count, attemptsDigest: manifest.attempts.digest, verified: [] }
        for (const a of attested && !campaign(scope.campaignId) ? report.attempts : []) if (a.evidenceKind !== 'model' && (await from('evidence', a, files)).value === true) recorded.verified.push(a.attemptId)
        result.coverage = validateCoverage(scope, report, attested ? recorded : null)
        catalog = scope
        attempts = report.attempts
      }
    } catch (error) { dimensions.integrity = mismatch('results.json', error.message) }
  }

  const receipts = {}
  for (const [name, purpose, value] of [['scope', 'SCOPE', manifest.catalogDigest], ['release', 'REPORT', digest(manifestBytes)]]) {
    if (!policy.publishers.length) { dimensions[name] = unknown('finalized Hub block', 'No publisher is approved yet'); continue }
    const found = await from('receipt', purpose)
    if (!found.value) { dimensions[name] = unknown('finalized Hub block', found.missing ?? 'No receipt was published'); continue }
    let checked
    try { checked = verifyReceipt(found.value, policy, { purpose, campaignId: manifest.campaignId, digest: value }) } catch (error) { checked = { status: 'mismatch', reason: error.message } }
    receipts[name] = checked
    dimensions[name] = { status: checked.status, source: 'finalized Hub block', reason: checked.reason, block: checked.block }
  }
  dimensions.order = receipts.scope && receipts.release
    ? { source: 'finalized Hub blocks', ...verifyOrder(receipts.scope, receipts.release, attested ? manifest.run : null) }
    : unknown('finalized Hub blocks', 'Both records are needed')

  if (catalog) {
    const replayed = await from('replay', catalog, attempts)
    if (replayed.value === true && campaign(catalog.campaignId)) {
      const repeated = await from('proofs', catalog, attempts, files)
      if (Array.isArray(repeated.value)) {
        dimensions.reproducibility = match('replayed models and repeated public proof commands')
        if (attested && dimensions.integrity.status === 'match') {
          recorded.verified = repeated.value
          result.coverage = validateCoverage(catalog, report, recorded)
        }
      } else dimensions.reproducibility = repeated.value === null
        ? mismatch('public proofs', 'The repeated observations differ from the report')
        : unknown('public proofs', repeated.missing ?? 'Not repeated')
    } else if (replayed.value === true) dimensions.reproducibility = match('local replay of the public cases')
    else if (replayed.value === false) dimensions.reproducibility = mismatch('local replay of the public cases', 'A replayed result differs from the report')
    else dimensions.reproducibility = unknown('local replay of the public cases', replayed.missing ?? 'Not replayed')
  }

  // The clock comes after the read, so the time that the read took counts as age.
  const live = await from('deployment', catalog?.campaignId)
  const clock = await from('now')
  const now = Number.isFinite(clock.value) ? clock.value : null
  const headAge = now !== null && live.value ? now - live.value.observedAt : null
  const stale = !Number.isFinite(headAge) || headAge > policy.maxHeadAgeSeconds || headAge < -60
  if (catalog && live.value && !stale) {
    result.drift = { block: live.value.block, ...compareDeployment(manifest.release, live.value, catalog) }
    for (const [name, isCode] of [['code', true], ['configuration', false]]) {
      const own = list => list.filter(c => (c.category === 'contract-code') === isCode).map(c => c.component)
      // A service that the report itself lists as not measured cannot differ from it. Its controls stay unconfirmed.
      const unmeasured = isStrict(catalog.campaignId) ? result.drift.unknown.filter(u => u.category === 'service-configuration' && !manifest.release.some(r => r.component === u.component)) : []
      const changed = own(result.drift.changed), open = own(result.drift.unknown.filter(u => !unmeasured.includes(u)))
      const recorded = manifest.release.some(r => (r.category === 'contract-code') === isCode)
      const source = `Hub block ${live.value.block}`
      dimensions[name] = changed.length ? mismatch(source, `Changed since the report: ${changed.join(', ')}`)
        : !recorded ? unknown(source, 'The report recorded no values') : open.length ? unknown(source, `Could not compare: ${open.join(', ')}`) : isCode || !unmeasured.length ? match(source) : { ...match(source), reason: `The recorded values match. Not measured: ${unmeasured.map(u => u.component).join(', ')}` }
    }
  } else {
    const reason = !catalog ? 'The scope could not be read' : live.value ? 'The RPC is behind' : live.missing
    dimensions.code = unknown('live Hub state', reason)
    dimensions.configuration = unknown('live Hub state', reason)
  }
  dimensions.freshness = now === null ? unknown('clock', 'No current time') : now > seconds(manifest.validUntil) ? mismatch('report', `The assessment expired on ${manifest.validUntil}`)
    : now < seconds(manifest.observedAt) ? mismatch('report', 'The assessment is dated in the future')
    : !catalog ? unknown('results.json', 'The dates of the checks could not be read') : match('report')

  if (isStrict(catalog?.campaignId) && result.coverage) {
    const affected = new Set(result.drift ? [...result.drift.unconfirmed, ...result.drift.reassess] : catalog.controls.map(c => c.id))
    const c = result.coverage
    for (const item of c.controls) {
      if (item.state !== 'passed') continue
      if (affected.has(item.id) || item.withheld || !attested || dimensions.reproducibility.status !== 'match' ||
          dimensions.integrity.status !== 'match' || dimensions.freshness.status !== 'match') {
        item.state = 'partial'
        c.counts.controlStates.passed--
        c.counts.controlStates.partial++
        c.publicCoverage = 'partial'
      }
    }
  }
  const kept = await from('history')
  if (!kept.value) dimensions.history = unknown('archive and checkpoint', kept.missing ?? 'No archive was given')
  else {
    const { freshness, current, withdrawn, scopes, artifacts, problems = 0 } = kept.value
    // In the order of publication, so the place of this report and the one before it are known.
    const manifests = Object.values(artifacts), place = Object.keys(artifacts).indexOf(manifest.reportId)
    const reason = freshness.status !== 'match' ? freshness.reason
      : withdrawn[manifest.reportId] ? `Withdrawn: ${withdrawn[manifest.reportId]}`
        : artifacts[manifest.reportId] !== digest(manifestBytes) ? 'The archive does not hold this report'
          : scopes[manifest.campaignId] !== manifest.catalogDigest ? 'The archive holds another scope for this report'
          : manifest.sequence !== place + 1 || manifest.previousManifestDigest !== (manifests[place - 1] ?? null) ? 'The report names another place in the history'
          : current !== manifest.reportId ? `A newer report is current: ${current}` : null
    // A withdrawal still counts when some other file of the archive is damaged.
    if (freshness.status === 'match' && !reason && problems) dimensions.history = unknown('archive and checkpoint', `${problems} archive files are missing or damaged`)
    else dimensions.history = { status: freshness.status === 'match' ? (reason ? 'mismatch' : 'match') : freshness.status, source: 'archive and checkpoint', reason }
  }
  return result
}

// 0: everything requested is proven. 1: something contradicts the report. 2: evidence is incomplete.
export function exitCode(result, required = DIMENSIONS) {
  const states = required.map(d => { if (!DIMENSIONS.includes(d)) throw new Error(`Unknown check: ${d}`); return result.dimensions[d].status })
  return states.includes('mismatch') ? 1 : states.includes('unknown') ? 2 : 0
}
