# Does rounding lose anyone's money?

Tokens have a smallest unit, so Kylix must round. This proof tests **SEC-09**: *rounding stays within approved asset precision, and remainders are accounted for.* It runs the contract code that is live on Polkadot Hub, on your own computer.

**Result on 2 January 2027, on the lending code active since Hub block 25,193,713: every test passed.** In each deposit, loan, repayment and withdrawal, rounding cost the person at most one transferable unit. A liquidation has its own limit, shown in the table below. In the pool's totals, every remainder was in its rounding buffer.

[HUB-R0002](../../reports/HUB-R0002/README.md) includes this result for the earlier code. [HUB-R0003](../../reports/HUB-R0003/README.md) includes the result for the code after that. No report includes the result of 2 January yet. The first report [HUB-R0001](../../reports/HUB-R0001/README.md) covered models only.

## Repeat it

You need internet, [Git](https://git-scm.com/downloads) and [Node.js 22](https://nodejs.org/en/download). On Windows, macOS or an ARM computer, also install [Foundry](https://getfoundry.sh). You do not need a wallet or a key.

```bash
git clone https://github.com/Kylix-Finance/kylix-security-checks.git
cd kylix-security-checks
npm run sec-09
```

It takes about six minutes, plus the first download. The last line must start with `PASSED`. The command:

1. reads 11 Kylix contracts from the newest final block on Hub, and checks that their code is the reviewed code listed in [core.json](../core.json)
2. checks that the test uses the same pool settings as Hub. Three things differ. In the test, the caps are open and all three pools are active. The command does not compare those two. The test also lets almost a whole pool be lent. The command checks that Hub allows 50%, and [SEC-03](../sec-03/README.md) tests that limit
3. runs 256 random histories of 40 steps, one fixed history of 5,000 steps, and three tests in which lenders lose everything. After each one, everybody repays and leaves
4. puts eight rounding bugs into copies of the code, one at a time. The tests must notice each one

If Kylix installs a newer version, the command stops and says so. The proof is only for the version it names.

## What is checked

The test calculates every expected amount and share itself, and keeps its own record of who owns what. The fixed history fails unless each action below happens at least 20 times for USDC, for USDt and for DOT. Each kind of liquidation happens that often with each asset as the loan, and with each asset as the collateral.

| Action | What must be true |
| --- | --- |
| Deposit, borrow, withdraw a chosen amount | Rounding costs at most 0.000001 USDC or USDt, or 0.000000000000000001 DOT |
| Repay, withdraw everything, take out liquidated collateral, close a leftover | Rounding costs at most one transferable unit: 0.000001 USDC or USDt, or 0.0000000001 DOT. A repayment is the smallest amount that Hub can transfer for that debt |
| Interest | The number that all loans grow with follows from the yearly rate that Kylix chose and the time that passed. Each time interest is added, it may differ from the calculation by 2 parts in 10^18 plus two of its smallest steps. The test does not limit how these tiny differences add up over many times. The interest charged goes completely to lenders, reserves and the rounding buffer. Reserves get 10%, rounded down |
| Reserves and added capital | The amount that moves is exact |
| Liquidation of a part | The liquidator pays the value of the debt shares they remove, rounded up to a transferable amount. The collateral is calculated from the fall in the borrower's rounded debt, which can be one unit less than the payment. They receive exactly the calculated collateral, never more than 108% of the value of that fall. Compared with that value in whole smallest units, rounding takes at most 0.000003 USDC or USDt, or 0.0000000001 DOT |
| Liquidation of exactly the last collateral | The same payment and collateral rules. In the same call, the rest of the loan becomes a loss. For every liquidation, the payment, the debt and the collateral in Kylix's answer are the calculated ones. The answer of a liquidation in two parts also lists the loss, and that is checked too. The total value in dollars and the public event logs are not checked |
| Liquidation of all remaining collateral, worth less than 1 USD | Two payments are tried. One that covers the collateral with the 8% on top is accepted, and one that is about 1% lower is refused. The exact limit between them is not tested |
| Closing a leftover | Works only below one transferable unit, because it pays nothing. Kylix refuses it for a deposit or liquidated collateral worth one unit or more |
| A changed reserve share or interest rate curve | Interest up to that moment is saved with the old reserve share or rate, and no other setting, cap or total changes |
| Loss | The whole remaining loan is closed. The rounding buffer pays first, then reserves, then lenders. What rounding takes on top stays in the buffer. Other people's loans do not change |
| After every step | Cash plus loans equals deposits plus reserves plus buffer. Kylix really holds that cash. The people who stay, the liquidator and the newest temporary borrower or visitor own the calculated shares, and their wallets hold the calculated money. The others are checked when they leave and again at the end. The settings are the same as at the start. No pool has changed without a reason that the test calculated |
| After everybody leaves | The money left is exactly the reserves plus the buffer, and the 0.01 USDC or USDt that Kylix keeps in the account for Hub |

An account can owe only one asset at a time. When a borrower asks for a loan in a second asset, Kylix must refuse it and nothing may change. Some borrowers have two collaterals, and some collateral is in the same asset as the loan. Some losses happen while an earlier liquidator still has collateral in the pool.

The last two rows are checked after each step or history. The number 20 is not about them.

The rounding buffer is an account inside each pool. It keeps the remainders and is the first to pay for a loss. One person's balance and the pool's total are rounded separately. So a person can lose one smallest unit that the total, and therefore the buffer, does not show.

"Smallest unit" is the smallest amount the contracts can count. For DOT, Hub can only transfer 100,000,000 of them at a time. That is the transferable unit. So a new DOT loan can add one smallest unit to the debt in Kylix's books, and paying it back at once then costs one transferable unit more than you borrowed: 0.0000000001 DOT.

Interest and losses are shared through one number for the whole pool. Rounding that number can move more than one unit from lenders to the buffer: one unit, plus one for each 10^36 pool shares. That is one more for each 10^18 units deposited when a pool starts, and more after large losses.

## What this does not show

- **Tests are not a mathematical proof.** They try many cases, not all of them.
- **No human has audited the code.** AI models wrote and reviewed this proof for Kylix.
- **It does not show that every rounding instruction is right.** The instruction that rounds up is in five of the contracts. When it is wrong in one of the two contracts that calculate the booked amounts, the tests notice. When it is wrong in `claims`, `operations` or `settlement`, they do not. An earlier version of this test changed all five at once, which hid that.
- **It does not check which interest rate Kylix chooses,** only that the rate is between 3% and 80% a year and that the interest follows from it.
- The code runs in a standard Ethereum test program, not in Hub's own. The accounts, amounts, prices and tokens are invented. The test tokens always transfer the exact amount.
- Both price sources always agree in the test. One separate account does all liquidations, so nobody liquidates their own loan. Repayments are offered in whole transferable units. Governance can no longer tell Kylix to treat a deposit as worthless, and the test checks that Kylix refuses it. To still check the arithmetic of a loss without a liquidation, the test changes that stored setting in its own copy. Nobody can do that on Hub.
- When a pool has too little cash for a withdrawal, another person in the test often deposits first. On Hub, you may have to wait until someone repays or deposits.
- All pools and borrowing are open in the test. On Hub, they can be closed or limited.
- The largest single deposit in the test is about 20 million tokens. Larger amounts are not tested. Neither are the limits that stop a pool when its numbers become extremely large.
- Payments with a signed permission, payments through the forwarding contract, and Hub's own minimum balances are not part of this test. Neither are assets added later.
- The command trusts the Hub server that it asks. `HUB_ETH_RPC` lets you choose another one.
- It says nothing about other risks, such as wrong prices or loans that nobody liquidates.

Kylix's source code is not public yet, so this proof uses the code on Hub instead.

Found a mistake? [Tell us](../../SECURITY.md).
