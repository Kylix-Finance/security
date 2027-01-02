# Can I repay during a pause?

**It depends on the mode.** In the local test the same lending code as Hub accepted repayment during a risk pause. A full halt stopped repayment until reopening.

| Mode | Local example |
| --- | --- |
| Risk paused | A request to borrow another 1 USDt on top of 30 USDt was refused. The borrower could still repay 10 USDt. |
| Halted | A 10 USDt repayment was refused. The checked wallet, contract, cash, share and debt records stayed unchanged. |
| Reopened into risk pause | The borrower could repay 10 USDt. |
| Normal again | The borrower could repay another 10 USDt. |

The test checks the specific reason for each refusal, and checks the payment and debt reduction after each successful repayment. The accounts, tokens, prices and open borrowing caps are local examples. No live pool is paused or changed.

## What actually happened on Hub?

Two recorded timelock operations changed the mode. The command checks their native transaction hashes on two providers and compares contract state at the end of the previous block and the transaction block.

| Block | Transition | Native transaction |
| --- | --- | --- |
| 24,220,729 | Halted to risk paused | `0x676b8b63604edef481201638e9a2bfac111d0e3a91e62cfd71b375a5136b0ea6` |
| 24,225,799 | Risk paused to normal | `0xb5a2172db5f0fae9722953ec300b6827464c319ed14cd6fd17c6811552c4d8f6` |

These show recovery transitions. Neither transaction was a repayment. The examples above use code from a recent finalized block, not historical repayment records.

## Repeat the check

With Node 22.22.3, from the repository root run

```sh
npm ci --ignore-scripts && npm run sec-24
```

Linux x64 downloads checked test tools. Install Foundry first on other systems. No account or key is required. See [the authority check](../sec-10/README.md) for the additional Ethereum provider option. A passing run ends with `PASSED` and requires the current authority and mode readings to match HUB-R0001, with the minimum delay now one hour. A changed mode requires a fresh assessment.

This covers the listed actions only. It relies on provider responses and cannot tell you how long a future halt will last. This evidence is included in [HUB-R0002](../../reports/HUB-R0002/README.md). No human audited the code.
