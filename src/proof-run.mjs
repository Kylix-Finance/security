import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical, digest, parseStrict } from './canonical.mjs'
import { recoveryEvidence } from './services.mjs'
import { campaign, current } from './campaigns.mjs'
import { preserve } from './partial.mjs'
import { suiteBytes } from './suite.mjs'

// This list is local to the reviewed checkout. Never run commands, URLs or paths
// from a report, including one with a valid signature.
const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root))
const browser = parseStrict(read('proofs/sec-22/638ea240.json'))
const recovery = parseStrict(read('proofs/sec-19/observations.json'))
const kinds = { TEST: 'implementation-fixture', HUB: 'finalized-hub-observation', OPS: 'operator-observation' }
Object.assign(kinds, { DOT: kinds.HUB, USDT: kinds.HUB, FUNDED: kinds.HUB })
const tests = {
  '03': ['borrowLimit', 'poolShareLimit'],
  '04': ['withdrawDOT', 'withdrawUSDC', 'withdrawUSDt', 'collateralLimit'],
  '05': ['depositDOT', 'depositUSDC', 'depositUSDt'],
  '06': ['dotRefund', 'repayments'],
  '09': ['everyOperationHappens', 'lendersLoseEverythingDot', 'lendersLoseEverythingUsdc', 'lendersLoseEverythingUsdt'],
  '10': ['poolLimits'],
  '11': ['fundedUpgrade'],
  '17': ['elapsedInterest'],
  '24': ['haltAndReopen', 'riskPause']
}
const transfers = {
  '04': [24730299], '05': [24730225], '12': [24730186, 24730225], '21': [24730225, 24730299]
}
const operations = { '10': [24225799], '11': [24346966], '24': [24220729, 24225799] }
const plan = [
  ...Object.keys(tests).map(id => [id, 'TEST']),
  ...Object.keys({ ...transfers, ...operations }).map(id => [id, 'HUB']),
  ['19', 'OPS'], ['22', 'OPS']
]
const idOf = ([id, type]) => 'HUB-SEC-' + id + '-' + type
const actions = { '01': 'valuation', '02': 'priceRecovery', '07': 'liquidation', '08': 'rejectedTransfer', '12': 'allowances', '21': 'movements', '23': 'otherDepositor' }
const pendingId = 'HUB-SEC-19-SERVICES'
// Finalized records since 29 December, in the order in which the proofs print them.
const fundedIds = ['HUB-SEC-11-FUNDED', 'HUB-SEC-11-FUNDED-2']
const assetIds = { 'DOT deposit': 'HUB-SEC-21-DOT', 'USDt deposit': 'HUB-SEC-21-USDT', 'DOT withdrawal': 'HUB-SEC-21-DOT-OUT' }
const operatorFiles = new Map([
  [pendingId, 'evidence/recovery.json'],
  ['HUB-SEC-02-OPS', 'evidence/outage.json']
])

function operatorEvidence(c) {
  const record = parseStrict(read(operatorFiles.get(c.id)))
  assert.equal(c.reproducibility, record === null ? 'unavailable' : 'public')
  return record === null ? null : recoveryEvidence(record, browser.builtBrowser, undefined, c.controls[0])
}

export const second = 'HUB-CHECK-2'
export const firstManifest = campaign(second).previous
export const browserComponent = { component: 'browser-wasm', category: 'wallet-build', value: browser.builtBrowser }

// The signed catalog of a past campaign fixes every case, and it must name the kept list of proof files. The files here belong to newer code.
export function checkPast(catalog, kept = read(campaign(catalog.campaignId).suite)) {
  assert.equal(digest(canonical(catalog)), campaign(catalog.campaignId).catalogDigest)
  for (const c of catalog.cases) if (c.evidenceKind !== 'model') assert.deepEqual(c.fixture, { path: 'evidence/suite.json', sha256: digest(kept), size: kept.length })
}

export function checkSuite(catalog) {
  const own = campaign(catalog.campaignId)
  if (own && own !== current) return checkPast(catalog)
  preserve(catalog)
  const input = suiteBytes()
  assert.equal(input, read('evidence/suite.json').toString(), 'Rebuild and review the proof suite after a change')
  const cases = catalog.cases.filter(c => c.evidenceKind !== 'model' && (c.reproducibility === 'public' || operatorFiles.has(c.id)))
  assert.deepEqual(cases.map(c => c.id).sort(), [...plan.map(idOf), ...operatorFiles.keys(), ...fundedIds, ...Object.values(assetIds), ...[...Object.keys(actions), '20'].map(id => idOf([id, 'TEST']))].sort(), 'Unexpected proof selection')
  for (const c of cases) {
    const [, , id, type] = c.id.split('-')
    assert.deepEqual(c.controls, ['SEC-' + id])
    assert.equal(c.evidenceKind, type === 'SERVICES' ? kinds.OPS : kinds[type])
    if (operatorFiles.has(c.id)) operatorEvidence(c)
    assert.deepEqual(c.fixture, { path: 'evidence/suite.json', sha256: digest(input), size: Buffer.byteLength(input) })
  }
}

// The historical checks use two native providers for inclusion. Ethereum
// balances, settings and contract code come from one public Ethereum RPC.
const scripts = { loss: 'proofs/third/loss.mjs', third: 'proofs/third/run.mjs', providers: 'proofs/sec-21/providers.mjs', assets: 'proofs/sec-21/assets.mjs' }

async function run(id) {
  const args = [scripts[id] ?? 'proofs/sec-' + id + '/run.mjs']
  if (id === '22') args.push('https://app.kylix.finance/')
  try {
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      cwd: root, encoding: 'utf8', timeout: 2400000, maxBuffer: 1 << 26,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: '1' }
    })
    if (stdout.trimEnd().split('\n').at(-1).startsWith('PASSED:')) return stdout
  } catch (error) {
    // Raw diagnostics may contain provider or machine details. Never publish them. PROOF_LOGS keeps them in a local folder.
    if (process.env.PROOF_LOGS) writeFileSync(join(process.env.PROOF_LOGS, id + '.log'), `${error.stdout}\n${error.stderr}\n${error.code} ${error.signal}`)
  }
  throw new Error('Could not confirm public proof ' + id + '. Repeat its command locally.')
}

// The proofs are independent. The first one also gets the test tools, so it runs alone.
async function runAll(ids, width = 3) {
  const logs = new Map(), queue = [...ids]
  const next = async () => { const id = queue.shift(); logs.set(id, await run(id)) }
  await next()
  await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await next() }))
  return logs
}

// Retain the reproducible observations, leaving out changing head heights,
// machine paths and gas measurements. Each script asserts its full result.
export function observations(runOne) {
  const included = runOne('providers')
  const byId = new Map()
  const outputs = new Map()
  for (const [id, type] of plan) {
    if (!outputs.has(id)) outputs.set(id, runOne(id))
    const log = outputs.get(id)
    let observed
    if (type === 'TEST') {
      const names = [...log.matchAll(/^\s*\[PASS\] (test_\w+)\(\)/gm)].map(m => m[1]).sort()
      assert.deepEqual(names, [...tests[id], 'settingsAreTheLiveOnes'].map(n => 'test_' + n).sort())
      observed = { tests: names }
      if (id === '09') {
        assert.match(log, /\[PASS\] testFuzz_everyRemainderIsSmallAndAccountedFor\(uint256\) \(runs: 256,/)
        assert.match(log, /PASSED: 6 tests on the live code, and 8 of 8 bugs noticed/)
        observed.roundingHistories = 256
        observed.alteredCopiesRejected = 8
      }
    } else if (type === 'HUB' && transfers[id]) {
      const blocks = transfers[id].map(height => {
        const lines = included.split('\n').filter(line => line.startsWith(height + ' '))
        assert.equal(lines.length, 2)
        assert.equal(lines[0], lines[1])
        assert.match(lines[0], /^\d+ 0x[0-9a-f]{64} 0x[0-9a-f]{64}$/)
        const [, block, transaction] = lines[0].split(' ')
        return { height, block, transaction }
      })
      if (id === '12') {
        assert.match(log, /USDC allowance in raw units: 0 -> 100000 -> 100000 -> 0$/m)
        observed = { blocks, allowanceRaw: [0, 100000, 100000, 0] }
      } else {
        const changes = transfers[id].map(height => {
          const sign = height === 24730225 ? '' : '-'
          const cash = sign + '100000', shares = sign + '100000000000000000000000'
          assert.ok(log.split('\n').includes('Block ' + height + ' raw USDC change in pool cash ' + cash + ' wallet share change ' + shares))
          return { height, cash, shares }
        })
        observed = { blocks, changes }
      }
    } else if (type === 'HUB') {
      assert.match(log, /18 authority readings and timelock code matched/)
      const rows = [...log.matchAll(/^([A-Za-z]+\([a-z0-9,]+\)) at block (\d+) (0x[0-9a-f]{64}) verified on two native providers and 1 Ethereum endpoint\(s\)$/gm)]
      assert.deepEqual(rows.map(m => Number(m[2])), operations[id])
      observed = { authorityReads: 18, operations: rows.map(([, method, height, transaction]) => ({ method, height: Number(height), transaction })) }
    } else if (id === '19') {
      for (const c of recovery.cases) assert.ok(log.split('\n').includes(c.scenario + ' ' + c.restoredMs + ' ms'))
      observed = recovery
    } else {
      assert.ok(log.split('\n').includes('Browser SHA-256: ' + browser.builtBrowser))
      assert.ok(log.split('\n').includes('Operator observation: ' + browser.observed))
      observed = browser
    }
    byId.set(idOf([id, type]), observed)
  }
  return byId
}

export async function runProofs(catalog) {
  checkSuite(catalog)
  const { report, until } = campaign(catalog.campaignId)
  if (until) throw new Error(report + ' covers the lending code before the upgrade at Hub block ' + until + '. Its live proofs cannot be repeated on the current code')
  const logs = await runAll(['03', '09', 'loss', 'third', 'providers', 'assets', ...new Set(plan.map(([id]) => id).filter(id => !['03', '09'].includes(id)))])
  return collectExamples(catalog, id => {
    assert.ok(logs.has(id), 'Proof did not run: ' + id)
    return logs.get(id)
  })
}

export function collectExamples(catalog, runOne) {
  const logs = new Map()
  const once = id => { if (!logs.has(id)) logs.set(id, runOne(id)); return logs.get(id) }
  const data = observations(once)
  if (catalog.campaignId === current.id) {
    const upgrades = [...once('11').matchAll(/^Funded upgrade at block (\d+) (0x[0-9a-f]{64}) cash USDC (\d+) USDt (\d+) DOT (\d+) unchanged$/gm)]
    assert.equal(upgrades.length, fundedIds.length, 'Missing funded upgrade')
    for (const [i, [, height, transaction, USDC, USDt, DOT]] of upgrades.entries()) data.set(fundedIds[i], { height: Number(height), transaction, cashRaw: { USDC, USDt, DOT } })
    const moved = [...once('assets').matchAll(/^(DOT deposit|USDt deposit|DOT withdrawal) at block (\d+) (0x[0-9a-f]{64}) raw amount (\d+) share change (-?\d+) fee (\d+)$/gm)]
    assert.deepEqual(moved.map(m => m[1]), Object.keys(assetIds))
    for (const [, name, height, transaction, amount, shares, fee] of moved) data.set(assetIds[name], { height: Number(height), transaction, amount, shares, fee })
    for (const c of catalog.cases.filter(c => operatorFiles.has(c.id))) {
      const record = operatorEvidence(c)
      if (record !== null) data.set(c.id, record)
    }
    const loss = runOne('loss')
    const tests = [...loss.matchAll(/^\[PASS\] (test_\w+)\(\)/gm)].map(m => m[1]).sort()
    assert.deepEqual(tests, ['test_r3Delayed', 'test_r3DelayedWithBuffer', 'test_r3Immediate', 'test_settingsAreTheLiveOnes'])
    data.set('HUB-SEC-20-TEST', { tests, ...lossAmounts(loss) })
    const log = runOne('third')
    const passed = [...log.matchAll(/^\[PASS\] test_(\w+)\(\)/gm)].map(m => m[1])
    assert.deepEqual(passed.sort(), [...Object.values(actions), 'settingsAreTheLiveOnes'].sort())
    for (const [id, name] of Object.entries(actions)) {
      data.set(idOf([id, 'TEST']), { tests: ['test_' + name, 'test_settingsAreTheLiveOnes'] })
    }
  }
  return data
}

const descriptions = {
  'implementation-fixture': 'Local examples using contract code read from finalized Hub blocks',
  'finalized-hub-observation': 'Historical finalized Hub records and end-of-block state',
  'operator-observation': 'Recorded operator measurements'
}

// Use exactly the same serialization when repeating a published observation.
function repeated(c, data) {
  assert.ok(data.has(c.id) && data.get(c.id) != null, 'Missing observation for ' + c.id)
  const path = 'evidence/' + c.id + '.json'
  const bytes = Buffer.from(canonical({ caseId: c.id, inputDigest: c.fixture.sha256, observed: data.get(c.id) }))
  const fields = {
    environment: descriptions[c.evidenceKind],
    command: 'node src/repeat-proofs.mjs',
    observed: 'Matched the recorded checks for ' + c.title,
    result: 'passed', reason: null, disclosure: 'public',
    files: [{ path, size: bytes.length, sha256: digest(bytes) }]
  }
  return { path, fields, bytes }
}

export function addProofs(catalog, data, attempts, outputs) {
  for (const c of catalog.cases.filter(c => c.evidenceKind !== 'model')) {
    const a = attempts.find(r => r.caseId === c.id)
    if (c.reproducibility === 'unavailable') {
      Object.assign(a, { environment: 'Measurement unavailable', command: 'No verified measurement', reason: c.id === 'HUB-SEC-02-OPS' ? 'No verified price outage and repayment availability record.' : c.id === pendingId ? 'Recovery across the full set of services has not been measured.' : 'No reviewed collector for this case.' })
      continue
    }
    const { path, fields, bytes } = repeated(c, data)
    Object.assign(a, fields)
    outputs[path] = bytes
  }
}

export function sameProofs(catalog, data, attempts, files) {
  const verified = []
  for (const c of catalog.cases.filter(c => c.evidenceKind !== 'model')) {
    const rows = attempts.filter(r => r.caseId === c.id)
    if (rows.length !== 1) return null
    const [a] = rows
    if (c.reproducibility === 'unavailable') {
      if (a.result !== 'pending' || a.observed !== null || a.files.length || a.disclosure !== 'withheld') return null
      continue
    }
    const { path, fields, bytes } = repeated(c, data)
    if (!bytes.equals(files.get(path) ?? Buffer.alloc(0))) return null
    if (Object.entries(fields).some(([key, value]) => canonical(a[key]) !== canonical(value))) return null
    verified.push(a.attemptId)
  }
  return verified
}

export function lossAmounts(log) {
  const columns = ['paid', 'open', 'gross', 'reserves', 'buffer', 'net']
  const rows = [...log.matchAll(/^\[PASS\] test_r3(\w+)\(\).*\nrawUSDC: (\d+(?:,\d+){5})$/gm)]
  assert.equal(rows.length, 3)
  const amounts = Object.fromEntries(rows.map(([, name, values]) => [name, values.split(',').map(Number)]))
  assert.deepEqual(amounts, {
    Immediate: [56875000, 8125000, 0, 0, 0, 0],
    Delayed: [55556000, 0, 9444000, 0, 0, 9444000],
    DelayedWithBuffer: [55556000, 0, 9444000, 0, 2000000, 7444000]
  })
  return { units: 'raw USDC', decimals: 6, elapsedSeconds: 0, priceTicks: 60, borrowed: 65000000, columns, amounts }
}
