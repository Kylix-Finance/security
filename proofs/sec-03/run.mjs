import { fixture } from '../accounting.mjs'

fixture('BorrowingTest', ['sec-05/Deposit.t.sol', 'sec-03/Borrowing.t.sol'], [
  'test_borrowLimit', 'test_poolShareLimit',
])
console.log('PASSED: local SEC-03 example only. Finalized loan evidence remains open.')
