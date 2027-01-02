// Cross-check inclusion of the three public transactions in native Hub blocks.
// These fixed historical calls use two-byte SCALE lengths. No generic decoder.
import { strict as assert } from 'node:assert'
import { fileURLToPath } from 'node:url'
import { keccak_256 } from '@noble/hashes/sha3'
import { approval, supply, reader, finalizedHeader, hex } from '../hub-usdc.mjs'

const genesis = '0x68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f'
const cases = [
  [approval.height, approval.tx, '0x92d4273f83fc943d6ddeeb884f98353d064120463954c7667aa9b093137a6935'],
  [supply.height, supply.tx, '0x5c8730648d5226ccb2c784adbd6023afcf887b389835aa7374371f79de1d4712'],
  [24730299, '0xa424f21d45e72ed326d2c6b80d5acb606bebe58c4b347d6e730162c767b83867',
    '0x98c12284fd018b7668f9024250362936adbb6ba08f60e12be55d350c6d8f9a76'],
]

function transactionHash(encoded) {
  assert.match(encoded, /^0x(?:[a-f0-9]{2})+$/)
  const bytes = Buffer.from(encoded.slice(2), 'hex')
  // Unsigned version 4, Revive, eth_transact on these blocks.
  if (bytes.subarray(2, 5).toString('hex') !== '045a00') return null
  for (const offset of [0, 5]) {
    const length = bytes.length - offset - 2
    assert.ok(length >= 64 && length < 16384)
    assert.equal(bytes.readUInt16LE(offset), length * 4 + 1, 'SCALE length')
  }
  return '0x' + Buffer.from(keccak_256(bytes.subarray(7))).toString('hex')
}

async function observe(url, cases) {
  const read = reader(url)
  assert.equal(await read('chain_getBlockHash', 0), genesis)
  const tip = await finalizedHeader(read)
  assert.match(tip.number, /^0x[0-9a-f]+$/)
  const answers = []
  for (const [height, tx, hash] of cases) {
    assert.ok(BigInt(tip.number) >= height, 'finalized height')
    assert.equal(await read('chain_getBlockHash', height), hash, 'native block hash')
    const { block } = await read('chain_getBlock', hash)
    assert.equal(block.header.number, hex(height), 'native height')
    const matches = block.extrinsics.filter(x => transactionHash(x) === tx)
    assert.equal(matches.length, 1, 'transaction inclusion')
    const changed = Buffer.from(matches[0].slice(2), 'hex')
    changed[changed.length - 1] ^= 1
    assert.notEqual(transactionHash('0x' + changed.toString('hex')), tx, 'altered transaction')
    answers.push(block)
    console.log(height, hash, tx)
  }
  return answers
}

// Both providers must return the same block, and it must hold the transaction exactly once.
export async function included(wanted) {
  const first = await observe('https://polkadot-asset-hub-rpc.polkadot.io', wanted)
  const second = await observe('https://asset-hub-polkadot-rpc.n.dwellir.com', wanted)
  assert.deepEqual(second, first, 'native block agreement')
  // The place of each transaction in its native block.
  return first.map((block, i) => block.extrinsics.findIndex(x => transactionHash(x) === wanted[i][1]))
}

// The raw event list of a native block. Both providers must return the same bytes.
export async function events(hash) {
  const key = '0x26aa394eea5630e07c48ae0c9558cef780d41e5e16056765bc8461851072c9d7' // System.Events
  const [first, second] = await Promise.all(['https://polkadot-asset-hub-rpc.polkadot.io', 'https://asset-hub-polkadot-rpc.n.dwellir.com']
    .map(url => reader(url)('state_getStorage', key, hash)))
  assert.match(first, /^0x(?:[0-9a-f]{2})+$/)
  assert.equal(second, first, 'native event agreement')
  return first
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await included(cases)
  console.log('PASSED: three transaction hashes in matching Hub blocks from two providers')
}
