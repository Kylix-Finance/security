// Shared live Hub code, settings and local Foundry setup.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
// The test files are read once, so every run uses the same ones.
const FIXTURE = Object.fromEntries(['foundry.toml', 'test/Kylix.sol', 'test/Rounding.t.sol'].map(file => [file, readFileSync(join(here, file))]))
const rpc = process.env.HUB_ETH_RPC || 'https://eth-rpc.polkadot.io'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const stop = message => { console.error(`FAILED: ${message}`); process.exit(1) }

// The reviewed code of the current release: name in the test, component, address and SHA-256 of its code.
const pinned = JSON.parse(readFileSync(new URL('../core.json', import.meta.url))).code
const CODE = [
  ['proxy', 'lending-core'], ['implementation', 'lending-core-implementation'], ['administration', 'core-administration'],
  ['claims', 'core-claims'], ['math', 'core-math'], ['operations', 'core-operations'], ['preferences', 'core-preferences'],
  ['risk-configuration', 'core-risk-configuration'], ['settlement', 'core-settlement'], ['settlement-math', 'core-settlement-math'],
  ['router', 'oracle-router'],
].map(([name, component]) => [name, component, pinned[component].address, pinned[component].sha256])
const POOLS = { usdc: '0000053900000000000000000000000001200000', usdt: '000007c000000000000000000000000001200000', dot: '0'.repeat(40) }

const call = async (method, params) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const reply = await fetch(rpc, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) })
      if (reply.status >= 300 && reply.status < 400) stop('unexpected RPC redirect')
      const { result, error } = await reply.json()
      if (error || result == null) throw Error(error?.message ?? 'empty answer')
      return result
    } catch (error) {
      if (attempt === 4) stop(`Polkadot Hub did not answer ${method}: ${error.message}`)
      await new Promise(done => setTimeout(done, attempt * 2000))
    }
  }
}

// The compiler and test program, at fixed versions with fixed digests. On other systems, Foundry must be installed.
const tools = async () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    if (spawnSync('forge', ['--version']).status !== 0) stop('install Foundry first: https://getfoundry.sh')
    return ['forge', '0.8.38']
  }
  const folder = join(here, 'tools'), forge = join(folder, 'forge'), solc = join(folder, 'solc')
  const download = async (url, digest) => {
    console.log(`   downloading ${url.split('/').at(-1)}`)
    const bytes = Buffer.from(await (await fetch(url)).arrayBuffer())
    if (sha256(bytes) !== digest) stop(`${url} is not the expected file`)
    return bytes
  }
  mkdirSync(folder, { recursive: true })
  if (!existsSync(solc)) {
    const bytes = await download('https://github.com/argotorg/solidity/releases/download/v0.8.38/solc-static-linux', '65c3180a336eabb6bdc4bbd49cc405aeb233976964ae6c11fba2a6c8be8f3243')
    writeFileSync(solc, bytes); chmodSync(solc, 0o755)
  }
  // The digest of the program inside the archive, checked again on every run.
  const forgeDigest = '678fdce22159d43ece16eb49a3a3e7196203988fc1fc97c5b4555a538f8f49d3'
  if (!existsSync(forge)) {
    const bytes = await download('https://github.com/foundry-rs/foundry/releases/download/nightly-cc29fe1ce8ba9366dc3bdb57ddf790d51420cfd5/foundry_nightly_linux_amd64.tar.gz', '3bea287e11b92cf8144a0d0aaffe8cba9fe9dc6d7bcaf88c8d1375f060ae4ee7')
    const archive = join(folder, 'foundry.tar.gz')
    writeFileSync(archive, bytes)
    if (spawnSync('tar', ['-xzf', archive, '-C', folder, 'forge']).status !== 0) stop('could not unpack Foundry')
    rmSync(archive)
  }
  for (const [file, digest] of [[solc, '65c3180a336eabb6bdc4bbd49cc405aeb233976964ae6c11fba2a6c8be8f3243'], [forge, forgeDigest]]) {
    if (sha256(readFileSync(file)) !== digest) stop(`${file} is not the expected file. Delete it and start again`)
  }
  return [forge, solc]
}

console.log('1. Get the test tools')
const [forge, solc] = await tools()
console.log(`   ${spawnSync(forge, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]}, Solidity 0.8.38`)
// Settings of Foundry on this computer must not change which tests run, or how often.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FOUNDRY|DAPP|FORGE)_/i.test(name)))
Object.assign(env, { FOUNDRY_DISABLE_NIGHTLY_WARNING: '1', FOUNDRY_PROFILE: 'default' })
const SETTINGS = { src: 'test', test: 'test', libs: [], remappings: [], evm_version: 'paris', via_ir: true, optimizer_runs: 1, ffi: false, match_test: null, no_match_test: null, match_contract: null, no_match_contract: null, match_path: null, no_match_path: null }
const test = (folder, filters = []) => {
  const settings = JSON.parse(spawnSync(forge, ['config', '--json', '--root', folder], { cwd: folder, encoding: 'utf8', env }).stdout || '{}')
  for (const [name, value] of Object.entries(SETTINGS)) if (JSON.stringify(settings[name] ?? null) !== JSON.stringify(value)) stop(`a Foundry setting on this computer changes the test: ${name}`)
  if (settings.fuzz?.runs !== 256 || BigInt(settings.fuzz?.seed ?? 0) !== 0x5ec09n) stop('a Foundry setting on this computer changes the number of tests')
  const run = spawnSync(forge, ['test', '--root', folder, '--use', solc, '-vv', ...filters], { cwd: folder, encoding: 'utf8', maxBuffer: 1 << 28, env })
  return { ok: run.status === 0, output: `${run.stdout}\n${run.stderr}` }
}

console.log('2. Read Kylix from Polkadot Hub')
if (BigInt(await call('eth_chainId', [])) !== 420420419n) stop('this server is not Polkadot Hub')
const { number: block, hash, timestamp } = await call('eth_getBlockByNumber', ['finalized', false])
if (![block, timestamp].every(value => /^0x[0-9a-f]+$/.test(value)) || !/^0x[0-9a-f]{64}$/.test(hash)) stop('the server gave an invalid block')
if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 600) stop('the last final block of this server is more than 10 minutes old. Check the clock of your computer or use another server')
const files = {}
for (const [name, component, address, digest] of CODE) {
  files[name] = await call('eth_getCode', [address, block])
  if (sha256(Buffer.from(files[name].slice(2), 'hex')) !== digest) stop(`the code of ${component} is not the reviewed code`)
}
const [core, implementation] = [CODE[0][2], CODE[1][2]]
const current = await call('eth_getStorageAt', [core, '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', block])
if (!current.endsWith(implementation.slice(2))) stop('Kylix now uses a newer version. This proof is for the older one')
const router = await call('eth_call', [{ to: core, data: '0x55a29e91' }, block])
if (`0x${router.slice(-40)}` !== CODE.find(([name]) => name === 'router')[2]) stop('Kylix now uses another price router. This proof is for the older one')
for (const [name, asset] of Object.entries(POOLS)) {
  for (const [file, selector] of [['pool', '0xbbe4f6db'], ['seed', '0xb20d46bf'], ['dust', '0x1d0855e4'], ['share', '0xbc14ee37']]) {
    files[`${file}-${name}`] = await call('eth_call', [{ to: core, data: `${selector}${asset.padStart(64, '0')}` }, block])
  }
}
if ((await call('eth_getBlockByNumber', [block, false])).hash !== hash) stop('the server changed its answer for the same block. Start again')

// Every run and every bug gets a new folder, with the files that were checked above.
const inNewFolder = (code, work, extra = {}) => {
  const folder = mkdtempSync(join(here, 'run-'))
  try {
    for (const item of ['test', 'code']) mkdirSync(join(folder, item))
    for (const [file, bytes] of Object.entries({ ...FIXTURE, ...extra })) writeFileSync(join(folder, file), bytes)
    for (const [name, hex] of Object.entries(code)) writeFileSync(join(folder, 'code', `${name}.hex`), hex)
    return work(folder)
  } finally { rmSync(folder, { recursive: true, force: true }) }
}
console.log(`   ${CODE.length} contracts at block ${Number(block)}, ${hash}\n   Their code is the reviewed code of the current release`)

export { block, hash, files, here, inNewFolder, stop, test }
