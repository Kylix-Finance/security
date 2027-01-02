import { complete, partial } from './partial.mjs'
import { strictReport } from './campaigns.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { audit, readIndex } from './archive.mjs'
import { canonical, parseStrict } from './canonical.mjs'
import { verifyOrder } from './receipt.mjs'

// Lists what still separates a report from being complete, and who has to act.
// `state` holds facts checked elsewhere: receipts, their order, drift, findings, cap review and signer.
// The facts in `state` come from the release owner. This compares them with each other and with the archive. It does not replace src/verify.mjs.
export function reconcile(dir, reportId, state) {
  const pending = [], differences = []
  const wait = (item, owner, action) => pending.push({ item, owner, action })
  const { history, problems } = audit(dir, state.trustedHead)
  const index = readIndex(dir)
  const entry = index.entries.find(e => e.kind === 'report' && e.reportId === reportId)
  for (const p of problems) differences.push(`Stored file ${p.digest} is ${p.problem}`)
  if (history.freshness.status === 'mismatch') differences.push(history.freshness.reason)
  if (history.freshness.status === 'unknown') wait('checkpoint', 'release owner', 'Give the checkpoint kept outside the archive')
  for (const id of history.openCampaigns) wait(`campaign ${id}`, 'release owner', 'Publish its report or record why it was cancelled')
  if (!entry) {
    differences.push(`Report ${reportId} is not in the archive`)
    return { reportId, complete: false, pending, differences }
  }
  if (history.withdrawn[reportId]) differences.push(`Withdrawn: ${history.withdrawn[reportId]}`)
  else if (history.current !== reportId) differences.push(`A newer report is current: ${history.current}`)
  const scope = index.entries.find(e => e.kind === 'scope' && e.campaignId === entry.campaignId)
  if (state.catalogDigest !== scope.artifact) differences.push('The scope differs from the one recorded before the run')
  if (state.manifestDigest !== entry.artifact) differences.push('The manifest differs from the archived one')

  for (const [name, r] of Object.entries({ scope: state.receipts?.scope, report: state.receipts?.report })) {
    if (r?.status === 'match') continue
    if (r?.status === 'mismatch') differences.push(`Hub record for the ${name}: ${r.reason}`)
    else wait(`Hub record for the ${name}`, 'signer', state.signerAvailable ? 'Check earlier submissions and finality, then sign once' : 'Name an available approved signer. Do not change the publisher without governance')
  }
  if (state.order?.status === 'mismatch') differences.push(`Order of the Hub records: ${state.order.reason}`)
  else if (state.order?.status !== 'match') wait('order of the Hub records', 'release owner', 'Verify both records and the attested run')
  const strict = !!strictReport(reportId)
  if (strict) {
    // Work out the order again from the two records and the run in the archived report.
    const { scope: s, report: r } = state.receipts ?? {}
    let order
    try {
      const { run } = parseStrict(readFileSync(join(dir, 'blobs', entry.artifact)))
      const blocks = [s, r].map(x => x.block.number), dims = state.verification.dimensions
      order = !blocks.every(Number.isSafeInteger) || dims.scope.block.number !== blocks[0] || dims.release.block.number !== blocks[1] ||
        s.record.digest !== scope.artifact || r.record.digest !== entry.artifact || s.record.campaignId !== entry.campaignId
        ? { status: 'mismatch', reason: 'The records differ from the verification or the archive' } : verifyOrder(s, r, run)
    } catch { order = null }
    if (!order) wait('order of both records', 'release owner', 'Give both verified records and the full verification')
    else if (order.status !== 'match') differences.push(`Order of both records: ${order.reason}`)
  }
  // The gaps of an official partial report are named in its label. They stay visible here, but they do not hold the publication.
  const v = state.verification
  const accepted = strict && v?.manifestDigest === entry.artifact && partial(v)
  if (strict && v && canonical(state.drift ?? null) !== canonical(v.drift ?? null)) differences.push('The Hub state differs from the one in the verification')
  if (!Array.isArray(state.drift?.reassess) || !Array.isArray(state.drift?.unconfirmed)) wait('current Hub state', 'operators', 'Read the deployment from a working RPC')
  else {
    if (state.drift.reassess.length) differences.push(`Changed since the report: ${state.drift.reassess.join(', ')}`)
    if (state.drift.unconfirmed.length && !accepted) wait('unconfirmed controls', 'operators', `Provide evidence for ${state.drift.unconfirmed.join(', ')}`)
  }
  if (strict && !accepted && (!complete(v) || v.manifestDigest !== entry.artifact)) {
    wait('verification of ' + reportId, 'release owner', 'Repeat all verification dimensions against the archived manifest. A report with gaps must name each one in its label')
  }
  const f = state.findings
  if (!f) wait('findings', 'release owner', 'Reconcile the register of findings')
  else if (f.confirmed !== f.published + f.withheld) differences.push(`Findings do not add up: ${f.confirmed} confirmed, ${f.published} published, ${f.withheld} withheld`)
  if (typeof state.liveLimits !== 'string' || !state.liveLimits || state.capReview?.limits !== state.liveLimits) wait('cap review', 'release approver', 'Review the limits that are live now')
  if (!state.disclosureApproved) wait('disclosure', 'release approver', 'Approve what may be published')
  return { reportId, complete: !pending.length && !differences.length, pending, differences, ...(accepted ? { partial: { label: v.limitations[0], unconfirmed: v.drift.unconfirmed } } : {}) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { release: { type: 'string' }, archive: { type: 'string' }, state: { type: 'string' } } })
  if (!o.release || !o.archive || !o.state || !existsSync(join(resolve(o.archive), 'index.json'))) { console.error('Usage: node src/reconcile.mjs --release REPORT_ID --archive DIR --state FILE'); process.exit(2) }
  const out = reconcile(resolve(o.archive), o.release, parseStrict(readFileSync(o.state)))
  process.stdout.write(canonical(out))
  process.exitCode = out.differences.length ? 1 : out.complete ? 0 : 2
}
