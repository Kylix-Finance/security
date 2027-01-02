import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { fixture } from '../accounting.mjs'
import { files } from '../sec-09/hub.mjs'
import { current, execution, timelock, selector, keccak } from '../governance.mjs'
import { core, usdc, word, hex, reader, urls, checkCode, periods, sha } from '../hub-usdc.mjs'
import { included } from '../sec-21/providers.mjs'

const upgrade = {
  height: 24346966,
  native: '0x253bbbaf61f48ced088026971caca7a71a4b04dcb29a9ed4d2dee885a41e060c',
  tx: '0x5ddf7c1eddeb74d31e762b1799e3e25df0ad7d5ed9034c5c7c9ec80558672446',
  evm: '0xc75eba043e962ba248900cef3461af78e9efee61fffe21e176c0cd7e0a8969c3',
  operation: '0x1244773ba76268f8d79373359e24fc50256ea8c6fbaad3a881daa9e7feb0b9bd',
  method: 'upgradeToAndCall(address,bytes)',
}
const old = '0xc2640c0dd116bd2307776508bc15e9877f29709c'
const assets = [usdc, '0x000007c000000000000000000000000001200000', '0x0']
// Later upgrades. Three pools already held deposits.
const load = file => JSON.parse(readFileSync(new URL(file, import.meta.url)))
const december = {
  height: periods[1].from,
  native: '0x69a16bdbac29554fac15914a06c7b014268a0a224d76ede9d01392edfadcb97c',
  tx: '0xdb4f1da65d8e5680e29610fb6f6f210bd21b4f3fd959dda1fdd88d5b975ac778',
  evm: '0x0222b2f8f92dceded73cf9b6742fcd52a5f5afdbbbdaeb6f70752afc8dbf9b99',
  scheduled: 24986540, // the block that put the operation in the timelock
  delay: 172800n, // 48 hours
  operation: '0x879e401c6bd1e0b1f3bb3677f483f0ffe316bfc0f06903ff7a5ad854d4c22b83',
  next: periods[1].implementation,
  replaced: load('funded.json'),
}
const january = {
  height: periods[2].from,
  native: '0xdae8b4e6961a61a99b388560c4736bbcc13970d7939846ace08d3c035985f35b',
  tx: '0x2cfa6c30397906838bb0d6ad5afab037fcacf57d1cf275f3ee3d8c4e9e27ee66',
  evm: '0x4f6b6098889864198bf6280543934e15f01db6822105fffd0d893036b6ae8bbe',
  scheduled: 25185741,
  delay: 3600n, // one hour since block 25172171
  operation: '0x53911170dc8ff12f68b112b245190d5836fd5a3ec6f630ba9a01cce7c9d636f8',
  next: periods[2].implementation,
  replaced: load('december.json'),
}
const poolCash = [610000n, 100000n, 10n ** 17n] // USDC, USDt, DOT before and after both upgrades
const owner = '0xea274b6f4ee31b9d2f44a72467906afe3ca83abd' // holds every share in the three pools
const previous = load('previous.json')
const policy = JSON.parse(readFileSync(new URL('../../policy/hub-deployment.json', import.meta.url)))
const slot = policy.reads.find(r => r.component === 'core-active-implementation').slot

// The number of values in each complete answer.
const sizes = { 'core-authorities': 4, 'core-guardians': 2, 'core-pause-mode': 1, 'core-oracle-router': 1, seed: 11, dust: 1 }

async function state(read, tag, empty = true) {
  const call = (data, to = core) => read('eth_call', { to, data }, tag)
  const result = {}
  for (const name of ['core-authorities', 'core-guardians', 'core-pause-mode', 'core-oracle-router']) {
    result[name] = await call(policy.reads.find(r => r.component === name).data)
    assert.match(result[name], /^0x([0-9a-f]{64})+$/)
    assert.equal((result[name].length - 2) / 64, sizes[name], name + ' length')
  }
  for (const [i, asset] of assets.entries()) {
    const pool = await call('0xbbe4f6db' + word(asset))
    assert.match(pool, /^0x[0-9a-f]{2176}$/)
    const words = pool.slice(2).match(/.{64}/g)
    if (empty) assert.deepEqual(words.slice(23, 28), Array(5).fill(word(0)), 'empty pool ledger')
    else {
      const [cash, , , debt, shares] = words.slice(23, 28).map(x => BigInt('0x' + x))
      assert.equal(cash, poolCash[i], 'documented cash')
      assert.ok(shares > 0n && debt === 0n, 'deposits and no loans')
      result[asset + '-position'] = await call('0xb33dc190' + word(owner) + word(asset))
      assert.match(result[asset + '-position'], /^0x[0-9a-f]{256}$/, 'complete position')
      // Equal numbers mean that nobody else holds shares, so this is every depositor.
      assert.equal(BigInt(result[asset + '-position'].slice(0, 66)), shares, 'every depositor')
      for (const [name, method] of [['seed', 'protectedSeedStatus(address)'], ['dust', 'unpricedDustRaw(address)']]) {
        result[asset + '-' + name] = await call(selector(method) + word(asset))
        assert.match(result[asset + '-' + name], /^0x([0-9a-f]{64})+$/, name)
        assert.equal((result[asset + '-' + name].length - 2) / 64, sizes[name], name + ' length')
      }
    }
    result[asset] = pool
    const balance = asset === '0x0' ? await read('eth_getBalance', core, tag) : await call('0x70a08231' + word(core), asset)
    if (empty) assert.equal(BigInt(balance), asset === '0x0' ? 0n : 10000n)
    else assert.ok(BigInt(balance) >= BigInt('0x' + words[23]), 'the pool holds its cash')
    result[asset + '-balance'] = balance
  }
  return result
}

// Reads and checks the ten earlier modules, and keeps their code for the local upgrade.
async function modules(read, tag, list, keep) {
  assert.equal(list.length, 10)
  for (const [i, entry] of list.entries()) {
    const code = await read('eth_getCode', entry.address, tag)
    assert.match(code, /^0x([0-9a-f]{2})+$/)
    assert.equal(sha(Buffer.from(code.slice(2), 'hex')), entry.sha256)
    if (keep) files['previous-' + i] = code
  }
}
const differs = (later, prior, keys) => {
  for (const key of keys) assert.throws(() => assert.deepEqual({ ...later, [key]: '0x' + word(1) }, prior, 'historical state'), { code: 'ERR_ASSERTION' })
}

let reference
for (const url of urls) await current(reader(url))
await execution(upgrade, async (read, before, after) => {
  assert.equal(await read('eth_getStorageAt', core, slot, before), '0x' + word(old))
  assert.equal(await read('eth_getCode', core, before), files.proxy)
  await checkCode(read, after)
  assert.ok(previous.some(x => x.address === old))
  await modules(read, before, previous)
  const prior = await state(read, before)
  const later = await state(read, after)
  assert.deepEqual(later, prior, 'historical state')
  if (reference) assert.deepEqual(prior, reference, 'provider agreement')
  reference = prior
  differs(later, prior, ['core-guardians', usdc, usdc + '-balance'])
})

await included([december, january].map(u => [u.height, u.tx, u.native]))
for (const funded of [december, january]) {
  reference = undefined
  for (const url of urls) {
    const read = reader(url), at = hex(funded.height), before = hex(funded.height - 1)
    assert.ok(BigInt((await read('eth_getBlockByNumber', 'finalized', false)).number) >= funded.height)
    const block = await read('eth_getBlockByNumber', at, false)
    assert.equal(block.number, at)
    assert.equal(block.hash, funded.evm)
    assert.deepEqual(block.transactions, [funded.tx], 'only transaction in the block')
    assert.equal((await read('eth_getBlockByNumber', before, false)).hash, block.parentHash)
    const transaction = await read('eth_getTransactionByHash', funded.tx)
    const receipt = await read('eth_getTransactionReceipt', funded.tx)
    assert.equal(receipt.status, '0x1')
    assert.equal(transaction.hash, funded.tx)
    assert.match(transaction.from, /^0x[0-9a-f]{40}$/)
    assert.equal(receipt.transactionHash, funded.tx)
    assert.equal(transaction.value, '0x0')
    for (const record of [transaction, receipt]) {
      assert.equal(record.blockNumber, at)
      assert.equal(record.blockHash, funded.evm)
      assert.equal(record.to, timelock)
      assert.equal(record.from, transaction.from)
    }
    // execute(core, 0, upgradeToAndCall(next, ""), ...). Its arguments give the operation ID.
    assert.equal(transaction.input.slice(0, 10), selector('execute(address,uint256,bytes,bytes32,bytes32)'))
    const args = transaction.input.slice(10)
    assert.equal(keccak(Buffer.from(args, 'hex')), funded.operation, 'operation ID')
    assert.equal(args.slice(0, 64), word(core))
    assert.equal(args.slice(384, 392), selector(upgrade.method).slice(2), 'Core method')
    assert.equal(args.slice(392, 456), word(funded.next), 'new implementation')
    const done = '0x' + word(1), stamp = selector('getTimestamp(bytes32)') + funded.operation.slice(2)
    const ready = BigInt(await read('eth_call', { to: timelock, data: stamp }, before))
    assert.ok(ready > 1n && ready <= BigInt(block.timestamp), 'operation ready')
    // The operation is absent one block before it was scheduled. Its waiting time is the full minimum delay.
    const placed = hex(funded.scheduled)
    assert.equal(BigInt(await read('eth_call', { to: timelock, data: stamp }, hex(funded.scheduled - 1))), 0n, 'not scheduled yet')
    assert.equal(BigInt(await read('eth_call', { to: timelock, data: stamp }, placed)), ready, 'scheduled')
    const delay = BigInt(await read('eth_call', { to: timelock, data: selector('getMinDelay()') }, placed))
    assert.equal(delay, funded.delay, 'minimum delay')
    assert.equal(ready - BigInt((await read('eth_getBlockByNumber', placed, false)).timestamp), delay, 'full delay')
    assert.equal(await read('eth_call', { to: timelock, data: stamp }, at), done, 'operation done')
    await checkCode(read, before)
    await checkCode(read, at)
    await modules(read, before, funded.replaced, funded === january)
    const prior = await state(read, before, false)
    const later = await state(read, at, false)
    assert.deepEqual(later, prior, 'historical state')
    if (reference) assert.deepEqual(prior, reference, 'provider agreement')
    reference = prior
    differs(later, prior, ['core-guardians', usdc, usdc + '-balance', usdc + '-position', usdc + '-seed', usdc + '-dust', '0x0', '0x0-position'])
  }
  const cash = assets.map(a => String(BigInt('0x' + reference[a].slice(2).match(/.{64}/g)[23])))
  console.log('Funded upgrade at block', funded.height, funded.tx, 'cash USDC', cash[0], 'USDt', cash[1], 'DOT', cash[2], 'unchanged')
}

// The local upgrade starts from the code that the upgrade of 2 January replaced.
files.old = '0x' + word(december.next)
files.previous = '0x' + january.replaced.map(x => word(x.address)).join('')
fixture('UpgradeTest', ['sec-05/Deposit.t.sol', 'sec-11/Upgrade.t.sol'], ['test_fundedUpgrade'])
console.log('PASSED: empty and funded Hub pools and funded local positions compared across three upgrades')
