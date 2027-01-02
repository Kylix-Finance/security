import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { fixture } from '../accounting.mjs'
import { core, hex, reader, urls, word } from '../hub-usdc.mjs'

// Governance set a borrow cap and the share of each pool that may be lent in this block. Both were zero one block earlier, which refuses every new loan.
const opened = 25204097
const read = reader(urls[0])
for (const [name, asset] of [['USDC', '0x0000053900000000000000000000000001200000'], ['USDt', '0x000007c000000000000000000000000001200000'], ['DOT', '0x' + '0'.repeat(40)]]) {
  const share = async height => BigInt(await read('eth_call', { to: core, data: '0xbc14ee37' + word(asset) }, hex(height)))
  assert.deepEqual([await share(opened - 1), await share(opened)], [0n, 500_000_000n], 'opening of ' + name)
  // The second word of the limits is the borrow cap. The last word says whether the pool is active.
  const words = async height => (await read('eth_call', { to: core, data: '0xbbe4f6db' + word(asset) }, hex(height))).slice(2).match(/.{64}/g).map(x => BigInt('0x' + x))
  for (const height of [opened - 1, opened]) {
    const pool = await words(height)
    assert.equal(pool.length, 34, 'pool record')
    assert.equal(pool[33], 1n, 'active pool of ' + name)
    assert.equal(pool[19] > 0n, height === opened, 'borrow cap of ' + name)
  }
}
const { address, data } = JSON.parse(readFileSync(new URL('../../policy/hub-deployment.json', import.meta.url))).reads.find(r => r.component === 'core-pause-mode')
for (const height of [opened - 1, opened]) assert.equal(BigInt(await read('eth_call', { to: address, data }, hex(height))), 0n, 'normal mode')
console.log('Borrow caps and lending shares of three active pools raised from zero at block', opened, 'with a share of 50%')

fixture('BorrowingTest', ['sec-05/Deposit.t.sol', 'sec-03/Borrowing.t.sol'], [
  'test_borrowLimit', 'test_poolShareLimit',
])
console.log('PASSED: local SEC-03 example only. Finalized loan evidence remains open.')
