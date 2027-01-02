import { campaign, isStrict, strictReport } from './campaigns.mjs'
import { browserComponent, runProofs, sameProofs } from './proof-run.mjs'
import { services } from './services.mjs'
import { complete, partial } from './partial.mjs'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { canonical, digest, parseStrict, safePath } from './canonical.mjs'
import { deploymentFrom } from './deployment.mjs'
import { MAX_FILE } from './manifest.mjs'
import { collect } from './receipt.mjs'
import { rejected } from './attestation.mjs'
import { audit } from './archive.mjs'
import { replay, sameResults } from './replay.mjs'
import { rpcSource } from './rpc.mjs'
import { DIMENSIONS, exitCode, verifyEvidence } from './verify-core.mjs'

const root = new URL('../', import.meta.url)
const local = path => parseStrict(readFileSync(new URL(path, root)))
const usage = `Usage: node src/verify.mjs --release DIR [--rpc NATIVE_RPC] [--eth-rpc ETH_RPC] [--replay] [--archive DIR --checkpoint SEQUENCE:DIGEST] [--require ${DIMENSIONS.join(',')}] [--json]`

try {
  const { values: o } = parseArgs({ options: { release: { type: 'string' }, rpc: { type: 'string' }, 'eth-rpc': { type: 'string' }, archive: { type: 'string' }, checkpoint: { type: 'string' }, require: { type: 'string' }, replay: { type: 'boolean' }, json: { type: 'boolean' } } })
  if (!o.release) throw new Error(usage)
  const dir = resolve(o.release)
  const read = path => {
    const full = join(dir, safePath(path))
    if (statSync(full).size > MAX_FILE) throw new Error(`${path} is too large`)
    return readFileSync(full)
  }
  const policy = local('policy/trust.json')
  const [, sequence, sha] = /^(\d{1,9}):([0-9a-f]{64})$/.exec(o.checkpoint ?? '') ?? []
  if (o.checkpoint && !sha) throw new Error('The checkpoint must look like SEQUENCE:DIGEST')
  const checkpoint = sha ? { sequence: Number(sequence), digest: sha } : policy.checkpoint
  const required = o.require ? o.require.split(',') : DIMENSIONS
  const adapters = {
    file: read,
    now: () => Math.floor(Date.now() / 1000),
    provenance: attest(read),
    // The receipt file only says where to look. The block itself comes from the reader's RPC.
    receipt: o.rpc && (purpose => {
      const { blockHash, extrinsicIndex } = parseStrict(read(`${purpose.toLowerCase()}-receipt.json`))
      if (!/^0x[0-9a-f]{64}$/.test(blockHash) || !Number.isSafeInteger(extrinsicIndex)) throw new Error('Invalid receipt')
      return collect(rpcSource(o.rpc), { blockHash, extrinsicIndex })
    }),
    deployment: o['eth-rpc'] && (async id => {
      const live = await deploymentFrom(o['eth-rpc'], local('policy/hub-deployment.json'))
      if (campaign(id)) {
        let value = null
        if (o.replay) {
          try {
            const response = await fetch('https://app.kylix.finance/kylix_client_bg.wasm', { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000) })
            if (response.status === 200) value = digest(await response.arrayBuffer())
          } catch { /* No reading means unknown. */ }
        }
        live.components[browserComponent.component] = { category: browserComponent.category, value }
      }
      if (isStrict(id)) Object.assign(live.components, (await services()).components)
      return live
    }),
    replay: o.replay && ((catalog, attempts) => {
      const path = catalog.campaignId === 'HUB-CHECK-1' ? 'reports/HUB-R0001/data/catalog.json' : campaign(catalog.campaignId)?.catalog ?? 'catalog/hub.json'
      const own = readFileSync(new URL(path, root))
      if (digest(canonical(catalog)) !== digest(own)) throw new Error('This copy of the tools belongs to another campaign')
      return sameResults(replay(root, path).attempts, attempts)
    }),
    proofs: o.replay && (async (catalog, attempts, files) => sameProofs(catalog, await runProofs(catalog), attempts, files)),
    history: o.archive && (() => {
      const { history, problems } = audit(resolve(o.archive), checkpoint)
      return { ...history, problems: problems.length }
    })
  }
  const result = await verifyEvidence(read('manifest.json'), policy, adapters)
  const code = exitCode(result, required) || (!o.require && strictReport(result.reportId) && !complete(result) && !partial(result) ? 2 : 0)
  if (o.json) process.stdout.write(JSON.stringify({ ...result, exitCode: code }, null, 2) + '\n')
  else {
    console.log(`Report ${result.reportId ?? 'not readable'}`)
    for (const [name, d] of Object.entries(result.dimensions)) console.log(`${name.padEnd(16)} ${d.status.padEnd(9)} ${d.reason ?? d.source}`)
    for (const c of result.coverage?.cases.filter(c => c.state !== 'passed') ?? []) console.log(`case ${c.id}: ${c.state}`)
    // The report's own words. Escaped, because they are printed even when a check above failed.
    if (!result.coverage) console.log('The report states: results not readable')
    else {
      const count = Object.values(result.coverage.controls).reduce((n, c) => ({ ...n, [c.state]: (n[c.state] ?? 0) + 1 }), {})
      console.log(`Reported results show ${result.coverage.cases.filter(c => c.state === 'passed').length} of ${result.coverage.cases.length} cases passed.`)
      if (['integrity', 'provenance', 'reproducibility'].every(d => result.dimensions[d].status === 'match')) {
        console.log(`Controls credited within the tested examples — ${Object.entries({ passed: 0, ...count }).map(([k, n]) => `${n} ${k}`).join(', ')}.`)
      } else console.log('Control totals require matching integrity, provenance and replay. See the verification results above.')
    }
    if (partial(result)) console.log('This is a PARTIAL report. Its files and records match, but some checks have no evidence yet.')
    for (const text of result.limitations) console.log(`The report states a limit: ${JSON.stringify(text).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`)
    if (result.drift?.reassess.length) console.log(`Check again: ${result.drift.reassess.join(', ')}`)
    console.log('The receipt and deployment checks use your chosen RPCs. Later campaigns also use fixed public providers and the Kylix app for proof replay.')
  }
  process.exitCode = code
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}

// GitHub's own tool checks the signature. Only a clear yes or a clear rejection counts as an answer.
function attest(read) {
  return async (bytes, manifest, workflow) => {
    const dir = mkdtempSync(join(tmpdir(), 'kylix-verify-'))
    try {
      writeFileSync(join(dir, 'manifest.json'), bytes)
      writeFileSync(join(dir, 'bundle.jsonl'), read('attestation.jsonl'))
      await promisify(execFile)('gh', ['attestation', 'verify', join(dir, 'manifest.json'), '--bundle', join(dir, 'bundle.jsonl'), '--repo', workflow.repository,
        '--signer-workflow', workflow.path, '--source-ref', 'refs/heads/main', '--source-digest', manifest.sourceRevision, '--deny-self-hosted-runners'], { timeout: 60000 })
      return true
    } catch (error) {
      if (error.code === 1 && rejected(error.stderr)) return false
      throw new Error(error.code === 'ENOENT' ? 'A file or the gh tool is missing' : `gh could not decide: ${String(error.stderr || error.code).trim().split('\n').at(-1).slice(0, 200)}`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}
