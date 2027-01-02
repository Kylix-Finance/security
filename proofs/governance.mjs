import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { blake2AsHex } from '@polkadot/util-crypto'
import { keccak_256 } from '@noble/hashes/sha3'
import { HUB_GENESIS } from '../src/anchor.mjs'
import { block, hash } from './sec-09/hub.mjs'
import { core, reader, finalizedHeader, urls, hex, word } from './hub-usdc.mjs'

const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url)))
const policy = load('../policy/hub-deployment.json')
const report = load('../reports/HUB-R0001/data/manifest.json')
const rule = name => policy.reads.find(r => r.component === name)
const timelock = rule('code-timelock-controller').address
// HUB-R0001 recorded 48 hours. The delay has been one hour since this Hub block.
const shortened = 25172171
const delay = '0x' + word(3600)
const expected = name => report.release.find(r => r.component === name).value
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const keccak = data => '0x' + Buffer.from(keccak_256(data)).toString('hex')
const selector = signature => keccak(signature).slice(0, 10)
const call = (read, to, data, at) => read('eth_call', { to, data }, at)
const pause = (read, at) => call(read, core, rule('core-pause-mode').data, at)

async function authorities(read) {
  const values = {}
  for (const entry of report.release.filter(x => x.category === 'authorities')) {
    const r = rule(entry.component)
    assert.equal(r.kind, 'call')
    values[entry.component] = await call(read, r.address, r.data, block)
  }
  return values
}

function verifyRoles(values) {
  const roles = report.release.filter(x => x.category === 'authorities')
  assert.equal(roles.length, 18)
  for (const role of roles) assert.equal(values[role.component], role.component === 'timelock-delay' ? delay : role.value, role.component)
  assert.equal(values['core-authorities'].slice(2, 66), word(timelock))
}

export async function current(read) {
  assert.equal(await read('eth_chainId'), hex(420420419))
  const tip = await read('eth_getBlockByNumber', 'finalized', false)
  assert.ok(BigInt(tip.number) >= BigInt(block), 'provider has not finalized the sampled block')
  const code = await read('eth_getCode', timelock, block)
  assert.match(code, /^0x([0-9a-f]{2})+$/)
  assert.equal(digest(Buffer.from(code.slice(2), 'hex')), expected('code-timelock-controller'))
  const values = await authorities(read)
  verifyRoles(values)
  for (const key of ['timelock-delay', 'core-guardians', 'timelock-proposer-governance']) {
    const altered = { ...values, [key]: '0x' + word(0) }
    assert.throws(() => verifyRoles(altered), e => e.code === 'ERR_ASSERTION' && e.message.split('\n')[0] === key)
  }
  const minimum = height => call(read, timelock, rule('timelock-delay').data, hex(height))
  assert.deepEqual([await minimum(shortened - 1), await minimum(shortened)], ['0x' + word(172800), delay], 'block of the shorter delay')
  assert.equal((await read('eth_getBlockByNumber', block, false)).hash, hash)
  console.log('18 authority readings and timelock code matched. Three altered records rejected.')
}

export const resume = {
  height: 24225799,
  native: '0xe0aafcf5c357f2b526adf19a11262cc774c254942788c2e01411901b50208044',
  tx: '0xb5a2172db5f0fae9722953ec300b6827464c319ed14cd6fd17c6811552c4d8f6',
  evm: '0x6b90b06113e735bb5acc8101ce34f4cc54dce10efa6e94a7de840fed9d40913a',
  operation: '0x391c2662d781fe16b86533f21f492ee1c11e7bb620989d69052a5f7a1e57aea3',
  method: 'resumeNormal(uint64)',
}

// Only the pinned, historical native transactions below use this encoding.
async function native(read, item) {
  assert.equal(await read('chain_getBlockHash', 0), '0x' + HUB_GENESIS)
  const tip = await finalizedHeader(read)
  assert.ok(BigInt(tip.number) >= item.height)
  assert.equal(await read('chain_getBlockHash', item.height), item.native)
  const { block: b } = await read('chain_getBlock', item.native)
  assert.equal(b.header.number, hex(item.height))
  const matches = b.extrinsics.filter(x => blake2AsHex(x) === item.tx)
  assert.equal(matches.length, 1, 'transaction inclusion')
  const tx = matches[0]
  assert.equal(tx.slice(216, 260), '5a01' + timelock.slice(2), 'timelock destination')
  assert.equal(tx.slice(286, 294), selector('execute(address,uint256,bytes,bytes32,bytes32)').slice(2))
  const args = tx.slice(294)
  assert.equal(keccak(Buffer.from(args, 'hex')), item.operation, 'operation ID')
  assert.equal(args.slice(0, 64), word(core))
  assert.equal(args.slice(64, 128), word(0))
  assert.equal(args.slice(128, 192), word(160))
  assert.equal(args.slice(384, 392), selector(item.method).slice(2), 'Core method')
  return tx
}

export async function execution(item, compare) {
  const providers = ['https://polkadot-asset-hub-rpc.polkadot.io', 'https://rpc-asset-hub-polkadot.helixstreet.io']
  const first = await native(reader(providers[0]), item)
  assert.equal(await native(reader(providers[1]), item), first)
  const at = hex(item.height), previous = hex(item.height - 1)
  const data = selector('getTimestamp(bytes32)') + item.operation.slice(2)
  for (const url of urls) {
    const read = reader(url)
    assert.equal(await read('eth_chainId'), hex(420420419))
    assert.ok(BigInt((await read('eth_getBlockByNumber', 'finalized', false)).number) >= item.height)
    const b = await read('eth_getBlockByNumber', at, false)
    assert.equal(b.hash, item.evm)
    assert.equal(b.number, at)
    assert.equal((await read('eth_getBlockByNumber', previous, false)).hash, b.parentHash)
    const ready = BigInt(await call(read, timelock, data, previous))
    assert.ok(ready > 1n && ready <= BigInt(b.timestamp), 'operation ready')
    assert.equal(await call(read, timelock, data, at), '0x' + word(1), 'operation done')
    await compare(read, previous, at)
  }
  console.log(item.method, 'at block', item.height, item.tx, 'verified on two native providers and', urls.length, 'Ethereum endpoint(s)')
}

export async function resumed(read, previous, at) {
  assert.equal(await pause(read, previous), '0x' + word(1), 'risk paused')
  assert.equal(await pause(read, at), '0x' + word(0), 'normal')
}
export { pause, timelock, selector, keccak }
