# How much can I borrow against 100 USDt?

With both prices set to one dollar and a 75% collateral factor, 100 USDt backs 75 USDC. The borrower takes 75 USDC. The check compares the wallet, pool cash, shares and debt with that calculation. An extra 1 USDC must be refused for exceeding the limit. The two pool ledgers, borrower positions and checked balances must stay unchanged after refusal. These amounts do not describe current lending availability.

A second example sets the share of a pool that may be lent to 50%, the value on Hub when this check was written. Borrowing up to half of the pool works. A loan above that must be refused.

## Repeat the local check

From the repository root, use Node 22 and the [SEC-09 prerequisites](../sec-09/README.md).

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run sec-03
```

The command also reads two settings on Hub at block 25,204,096 and at block 25,204,097. The borrow cap and this share were both zero, and then both above zero in all three pools, with a share of 50%. The pools were active and the contract was in normal mode at both blocks. This does not show that a pool held enough money for a loan. Expect the settings check and both local examples to pass. The command reads finalized Hub code and runs it locally with invented accounts, tokens, prices and open caps. It sends no live transaction. A matching finalized loan record is still required for SEC-03. No human audited the code. This example is outside HUB-R0001.
