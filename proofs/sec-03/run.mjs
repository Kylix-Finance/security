import { strict as assert } from 'node:assert'
import { fixture } from '../accounting.mjs'
import { core, hex, reader, urls, word } from '../hub-usdc.mjs'

// Borrowing opened when governance set the share of each pool that may be lent. It was zero one block earlier.
const opened = 25204097
const read = reader(urls[0])
for (const [name, asset] of [['USDC', '0x0000053900000000000000000000000001200000'], ['USDt', '0x000007c000000000000000000000000001200000'], ['DOT', '0x' + '0'.repeat(40)]]) {
  const share = async height => BigInt(await read('eth_call', { to: core, data: '0xbc14ee37' + word(asset) }, hex(height)))
  assert.deepEqual([await share(opened - 1), await share(opened)], [0n, 500_000_000n], 'opening of ' + name)
}
console.log('Borrowing opened at block', opened, 'for up to half of each pool')

fixture('BorrowingTest', ['sec-05/Deposit.t.sol', 'sec-03/Borrowing.t.sol'], [
  'test_borrowLimit', 'test_poolShareLimit',
])
console.log('PASSED: local SEC-03 example only. Finalized loan evidence remains open.')
