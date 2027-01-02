// Reconcile finalized deposits of DOT and USDt, and a withdrawal of DOT. Historical observation only. No wallet access.
import { strict as assert } from 'node:assert'
import { core, hex, word, reader, checkCode, urls } from '../hub-usdc.mjs'
import { events, included } from './providers.mjs'

const usdt = '0x000007c000000000000000000000000001200000', dot = '0x' + '0'.repeat(40)
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const supplied = '0xeec2d1221e63bc42a4a8f011641ded34e2601a7feadbc0692f4f03c3fdef5083'
const withdrawn = '0x9851be44f5c95d916e7b57584efea33922d096f9e2da74da0f74bb1d64c5ae45'
// Setting an allowance to zero returns the deposit that Hub took when the owner approved it.
const allowanceDeposit = 10n ** 16n
const movements = [
  {
    name: 'DOT', asset: dot, amount: 10n ** 17n, height: 25049555,
    tx: '0x5e7c1885fc3322a1ffb42b1f2172aa87b6d0f659ff9ffbf1a0b90259f388c704',
    hash: '0xf45ddb53aac149feb62c02e21392655ce7ee4098669cdc82281b1d70b3cef443',
    native: '0x21884de5aeae82bd4e4b4e45f33f4950759fa5b48adbff0207dc647ade947f7f',
  },
  {
    name: 'USDt', asset: usdt, amount: 100000n, height: 25049631,
    tx: '0xf37c936a7b27fa358096d56dbdcbef3d81bc16d619f496f3827a1e1252148b6e',
    hash: '0x460ff8b6d73b96dfc0f8ca2074486875e56c2f253e3b8a753317fbe09a140ab7',
    native: '0x63e8dd60bda7ed6696bc58ac79a760cd0fe38e0ea8d957f728f791673a319a0b',
  },
  {
    // The owner withdrew everything. Hub then returned the deposit it had taken for storing the position.
    // That was more than the fee, so the Ethereum receipt shows a fee of zero. Both values come from the native events of the block.
    name: 'DOT', out: true, asset: dot, amount: 10n ** 16n, height: 25195278, returned: 132n * 10n ** 14n, fee: 5396016n * 10n ** 9n,
    tx: '0x0adfdd056bbe166e30e19db5b8b90e54bae8322382ae0513edf5f86195a060b3',
    hash: '0x97210152988d33ff16ddb4d2887c0c6bd7026c706c24697fdcb3b75f0d056ccc',
    native: '0xd6e373baa5cfaeb8003e6d6ec25979fb1ec9561f6167a1cd45f1b52cc94962eb',
  },
]

async function snapshot(read, d, owner, height) {
  const words = async (to, data, count) => {
    const raw = await read('eth_call', { to, data }, hex(height))
    assert.match(raw, /^0x[0-9a-f]+$/)
    assert.equal(raw.length, 2 + 64 * count, 'ABI length')
    return raw.slice(2).match(/.{64}/g).map(x => BigInt('0x' + x))
  }
  const native = async address => BigInt(await read('eth_getBalance', address, hex(height)))
  const token = async address => (await words(usdt, '0x70a08231' + word(address), 1))[0]
  const balance = d.asset === dot ? native : token
  const position = await words(core, '0xb33dc190' + word(owner) + word(d.asset), 4)
  const [cash, reserves, buffer, debt, shares, , index] = (await words(core, '0xbbe4f6db' + word(d.asset), 34)).slice(23)
  const allowance = d.asset === dot ? null : (await words(usdt, '0xdd62ed3e' + word(owner) + word(core), 1))[0]
  return { wallet: await balance(owner), held: await balance(core), fees: await native(owner), allowance, position, cash, reserves, buffer, debt, shares, index }
}

async function observe(url) {
  const read = reader(url)
  assert.equal(await read('eth_chainId'), hex(420420419), 'Hub mainnet')
  const tip = await read('eth_getBlockByNumber', 'finalized', false)
  assert.ok(BigInt(tip.number) >= movements.at(-1).height, 'finalized height')
  const rows = []
  for (const d of movements) {
    const block = await read('eth_getBlockByNumber', hex(d.height), false)
    const parent = await read('eth_getBlockByNumber', hex(d.height - 1), false)
    assert.equal(block.number, hex(d.height), 'block number')
    assert.equal(parent.number, hex(d.height - 1), 'parent number')
    assert.equal(block.hash, d.hash, 'block hash')
    assert.equal(block.parentHash, parent.hash, 'parent')
    assert.deepEqual(block.transactions, [d.tx], 'only transaction in the block')
    await checkCode(read, block.number)
    const transaction = await read('eth_getTransactionByHash', d.tx)
    const receipt = await read('eth_getTransactionReceipt', d.tx)
    assert.match(transaction.from, /^0x[0-9a-f]{40}$/)
    rows.push({ transaction, receipt, before: await snapshot(read, d, transaction.from, d.height - 1), after: await snapshot(read, d, transaction.from, d.height) })
  }
  return rows
}

// An Ethereum account as Hub's native account, and a native amount. Hub counts DOT in units of 10^-10, Ethereum in 10^-18.
const account = address => address.slice(2).toLowerCase() + 'ee'.repeat(12)
const native = wei => Buffer.from((wei / 10n ** 8n).toString(16).padStart(32, '0'), 'hex').reverse().toString('hex')
// Each event record starts with its phase: 00 and the place of the transaction in the block. This searches for exact bytes and does not decode the whole list.
// Two events of this Hub version: TransactionFeePaid (0b00) with the owner, the fee and no tip, and the storage deposit released from the contract (0a1c5a01).
function nativeFee(raw, d, owner, place) {
  const at = Buffer.alloc(5)
  at.writeUInt32LE(place, 1)
  const phase = at.toString('hex')
  const bytes = Buffer.from(raw.slice(2), 'hex')
  const times = text => {
    const wanted = Buffer.from(text, 'hex')
    let found = 0
    for (let i = bytes.indexOf(wanted); i >= 0; i = bytes.indexOf(wanted, i + 1)) found++
    return found
  }
  assert.equal(times(phase + '0b00' + account(owner) + native(d.fee) + native(0n)), 1, 'native fee')
  assert.equal(times(phase + '0a1c5a01' + account(core) + native(d.returned)), 1, 'returned deposit')
}

function verify(rows) {
  const [first, second, last] = rows.map(r => r.transaction.from)
  assert.ok(first === second && last !== first, 'owners')
  for (const [i, d] of movements.entries()) {
    const { transaction, receipt, before, after } = rows[i]
    const owner = transaction.from, isDot = d.asset === dot
    assert.equal(receipt.status, '0x1', 'successful receipt')
    for (const record of [transaction, receipt]) {
      assert.equal(record.blockNumber, hex(d.height), 'height')
      assert.equal(record.blockHash, d.hash, 'record block')
      assert.equal(record.from, owner, 'owner')
      assert.equal(record.to, core, 'target')
    }
    assert.equal(transaction.hash, d.tx, 'transaction')
    assert.equal(receipt.transactionHash, d.tx, 'receipt')
    assert.equal(BigInt(transaction.value), isDot && !d.out ? d.amount : 0n, 'native value')
    // supply(asset, amount, ...) or withdrawAll(asset, ...)
    assert.match(transaction.input, d.out ? /^0x491e18bd[a-f0-9]{320}$/ : /^0x2ca84316[a-f0-9]{256}$/)
    assert.equal(transaction.input.slice(10, d.out ? 74 : 138), word(d.asset) + (d.out ? '' : word(d.amount)), 'asset and amount')
    const moved = receipt.logs.filter(l => l.address === usdt && l.topics[0] === transfer)
    assert.equal(moved.length, isDot ? 0 : 1, 'token events')
    if (!isDot) {
      assert.deepEqual(moved[0].topics, [transfer, '0x' + word(owner), '0x' + word(core)], 'transfer direction')
      assert.equal(moved[0].data, '0x' + word(d.amount), 'transfer amount')
    }
    const booked = receipt.logs.filter(l => l.address === core && l.topics[0] === (d.out ? withdrawn : supplied))
    assert.equal(booked.length, 1, 'booked event')
    assert.deepEqual(booked[0].topics.slice(2), ['0x' + word(owner), '0x' + word(d.asset)], 'booked owner and asset')
    for (const log of [...moved, ...booked]) {
      assert.equal(log.removed, false, 'removed event')
      assert.equal(log.blockHash, d.hash, 'event block')
      assert.equal(log.transactionHash, d.tx, 'event transaction')
    }
    assert.equal(booked[0].data.length, 2 + 64 * 5, 'booked event length')
    const [amount, minted, index] = booked[0].data.slice(2).match(/.{64}/g).map(x => BigInt('0x' + x))
    assert.equal(amount, d.amount, 'booked amount')
    assert.equal(index, before.index, 'booked index')

    if (d.out) { verifyOut(d, before, after, minted); continue }
    const fee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)
    assert.ok(fee > 0n, 'fee')
    assert.equal(before.wallet - after.wallet, d.amount + (isDot ? fee : 0n), 'wallet movement')
    assert.equal(before.fees - after.fees, isDot ? d.amount + fee : fee - allowanceDeposit, 'fee')
    assert.deepEqual([before.allowance, after.allowance], isDot ? [null, null] : [d.amount, 0n], 'allowance')
    assert.equal(after.held - before.held, d.amount, 'contract movement')
    assert.equal(after.cash - before.cash, d.amount, 'pool cash')
    assert.equal(after.index, before.index, 'unchanged supply index')
    const shares = d.amount * 10n ** 36n / before.index
    assert.equal(minted, shares, 'booked shares')
    assert.equal(after.position[0] - before.position[0], shares, 'wallet shares')
    assert.equal(after.shares - before.shares, shares, 'pool shares')
    for (const s of [before, after]) assert.deepEqual([s.debt, s.position[1], s.reserves, s.buffer], [0n, 0n, 0n, 0n], 'no debt, reserves or buffer')
  }
}

function verifyOut(d, before, after, burned) {
  assert.equal(after.wallet - before.wallet, d.amount + d.returned - d.fee, 'withdrawal wallet')
  assert.equal(before.held - after.held, d.amount, 'withdrawal from the contract')
  assert.equal(before.cash - after.cash, d.amount, 'withdrawal pool cash')
  assert.equal(after.index, before.index, 'unchanged supply index')
  assert.equal(burned, before.position[0], 'withdrawal booked shares')
  assert.equal(before.position[0] * before.index / 10n ** 36n, d.amount, 'value of the shares')
  assert.equal(after.position[0], 0n, 'no shares left')
  assert.equal(before.shares - after.shares, burned, 'withdrawal pool shares')
  for (const s of [before, after]) assert.deepEqual([s.debt, s.position[1], s.reserves, s.buffer], [0n, 0n, 0n, 0n], 'no debt, reserves or buffer')
}

const places = await included(movements.map(d => [d.height, d.tx, d.native]))
const rows = await observe(urls[0])
verify(rows)
if (urls.length === 2) {
  const second = await observe(urls[1])
  verify(second)
  assert.deepEqual(second, rows, 'two-endpoint agreement')
}
const out = movements[2], raw = await events(out.native), owner = rows[2].transaction.from
nativeFee(raw, out, owner, places[2])
for (const [reason, d, who, place] of [['native fee', { ...out, fee: out.fee + 10n ** 15n, returned: out.returned + 10n ** 15n }, owner],
  ['returned deposit', { ...out, returned: out.returned + 10n ** 15n }, owner], ['native fee', out, core], ['native fee', out, owner, places[2] + 1]]) {
  assert.throws(() => nativeFee(raw, d, who, place ?? places[2]), e => e.message.split('\n')[0] === reason, reason)
}
const changes = [
  ['owners', r => { r[2].transaction.from = r[0].transaction.from }],
  ['wallet movement', r => { r[0].after.wallet++ }],
  ['fee', r => { r[1].after.fees-- }],
  ['contract movement', r => { r[1].after.held-- }],
  ['pool cash', r => { r[0].after.cash++ }],
  ['wallet shares', r => { r[1].after.position[0]++ }],
  ['pool shares', r => { r[0].after.shares-- }],
  ['transfer amount', r => { r[1].receipt.logs.find(l => l.address === usdt && l.topics[0] === transfer).data = '0x' + word(99999n) }],
  ['removed event', r => { r[1].receipt.logs.find(l => l.address === usdt && l.topics[0] === transfer).removed = true }],
  ['event transaction', r => { r[0].receipt.logs.find(l => l.address === core && l.topics[0] === supplied).transactionHash = movements[1].tx }],
  ['withdrawal wallet', r => { r[2].after.wallet-- }],
  ['withdrawal from the contract', r => { r[2].after.held++ }],
  ['withdrawal pool cash', r => { r[2].after.cash++ }],
  ['no shares left', r => { r[2].after.position[0] = 1n }],
  ['withdrawal pool shares', r => { r[2].after.shares++ }],
]
for (const [reason, change] of changes) {
  const copy = structuredClone(rows)
  change(copy)
  assert.throws(() => verify(copy), e => e.code === 'ERR_ASSERTION' && e.message.split('\n')[0] === reason, reason)
}
for (const [i, d] of movements.entries()) {
  const { receipt, before, after } = rows[i]
  console.log(d.name, d.out ? 'withdrawal' : 'deposit', 'at block', d.height, d.tx, 'raw amount', String(d.amount), 'share change', String(after.shares - before.shares), 'fee', String(d.out ? d.fee : BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)))
}
console.log('PASSED: one DOT and one USDt deposit and one DOT withdrawal,', urls.length, 'RPC endpoint(s),', changes.length + 4, 'altered copies rejected')
