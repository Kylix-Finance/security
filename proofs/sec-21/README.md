# Did the USDC that moved match the records?

**Yes, for these two transactions.** One wallet deposited 0.1 USDC and later withdrew 0.1 USDC on Polkadot Hub. For each transaction the change in the wallet matched the opposite change in the lending contract. The pool's cash record changed by the same amount as the contract balance.

| Transaction | Hub block | Wallet | Contract | Pool cash |
| --- | ---: | ---: | ---: | ---: |
| [Deposit](https://assethub-polkadot.subscan.io/tx/0x1a7ab3225860a79ddc0305ca6fb4ff5b4065d1117938c58cabd539a3b559a08b) | 24,730,225 | −0.1 | +0.1 | +0.1 |
| [Withdrawal](https://assethub-polkadot.subscan.io/tx/0xa424f21d45e72ed326d2c6b80d5acb606bebe58c4b347d6e730162c767b83867) | 24,730,299 | +0.1 | −0.1 | −0.1 |

All three columns show changes in USDC. The contract can hold tokens outside the pool's cash balance.

Kylix tracks a depositor's claim in shares. The check calculates how many shares the deposit should add and the withdrawal should remove using the conversion rate before each transaction. The wallet and pool each gained 10²³ share units on deposit and lost the same number on withdrawal.

## Repeat the check

Run this from the repository root with Node 22.22.3. No wallet, key or package installation is needed.

```sh
npm run sec-21
```

Expect changes of 100000 and −100000 in the smallest units of USDC, then a line beginning with `PASSED`. The command reads one public endpoint by default. Set `HUB_SECOND_RPC` to a different provider's HTTPS Hub Ethereum RPC URL to compare two sets of answers. Historical state is required. Both endpoints could share infrastructure.

The check reads the transaction, receipt, transfer event and balances at the end of the preceding and transaction blocks. It checks the lending proxy and implementation against HUB-R0001 at each transaction block, and against the current reviewed code at a recent finalized block. A different balance change or a single extra share fails the check. Five altered copies must fail for the expected reasons.

## DOT and USDt

`node proofs/sec-21/assets.mjs` checks one deposit of each other asset, both on 30 December 2026, and one later DOT withdrawal.

| Deposit | Hub block | Wallet | Contract | Pool cash | Fee in DOT |
| --- | ---: | ---: | ---: | ---: | ---: |
| [0.1 DOT](https://assethub-polkadot.subscan.io/tx/0x5e7c1885fc3322a1ffb42b1f2172aa87b6d0f659ff9ffbf1a0b90259f388c704) | 25,049,555 | −0.1 and the fee | +0.1 | +0.1 | 0.0183904 |
| [0.1 USDt](https://assethub-polkadot.subscan.io/tx/0xf37c936a7b27fa358096d56dbdcbef3d81bc16d619f496f3827a1e1252148b6e) | 25,049,631 | −0.1 | +0.1 | +0.1 | 0.024032 |

Hub also returned the 0.01 DOT that it had kept for the USDt approval, because the allowance ended at zero. Another account later withdrew its whole deposit of [0.01 DOT](https://assethub-polkadot.subscan.io/tx/0x0adfdd056bbe166e30e19db5b8b90e54bae8322382ae0513edf5f86195a060b3) in block 25,195,278. The contract and the pool cash each fell by 0.01 DOT. The wallet gained 0.017803984 DOT: the 0.01 DOT, plus a returned storage deposit of 0.0132 DOT, minus a fee of 0.005396016 DOT.

The fee and the returned deposit were read from the native events of this transaction. The command looks for the exact bytes of both events, including the place of the transaction in the block, in the event data from two providers. It does not decode the whole event list. Nineteen altered copies must fail. No withdrawal of USDt on Hub has been checked, only local ones, so SEC-21 stays partial. [HUB-R0003](../../reports/HUB-R0003/README.md) includes the two deposits, not the withdrawal.

## Limits

This is partial evidence for SEC-21. The two USDC transactions are included in [HUB-R0002](../../reports/HUB-R0002/README.md). All snapshots showed zero debt. We have not checked withdrawals constrained by collateral, other transactions within these blocks outside the Ethereum transaction list, or every contract setting. We rely on the RPC answers. Separate implementation tests are still required. No human audited the code.

## Did two providers see the same transactions?

From a clean checkout with Node 22.22.3, run this additional check.

```sh
npm ci --ignore-scripts && npm run sec-21:providers
```

The command asks Parity and Dwellir for the native Hub blocks containing the [approval](../sec-12/README.md), deposit and withdrawal. It checks that both report the expected chain, finalized heights at or above the transactions and the same recorded blocks. It reads the Ethereum transaction bytes inside each native block and calculates each transaction hash. Each must appear once. Changing one byte must give a different hash.

This checks inclusion as reported by two providers. It does not verify consensus or compare execution results. Use the main SEC-21 command for receipts and balances. Native block hashes differ from the Ethereum block hashes for the same heights.

For the separate local accounting tests on USDC, USDt and DOT, run `npm run sec-04`. That command checks the tokens received and cash booked on deposit and the reverse movements on withdrawal. It uses substitute tokens and local balances.
