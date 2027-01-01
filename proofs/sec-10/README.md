# Who can change lending rules?

The lending contract names a timelock as its administrator. The minimum delay is one hour. It was 48 hours until Hub block 25,172,171 on 1 January 2027. The governance account checked here can propose and cancel operations. Anyone can execute a ready operation. Execution alone does not give that person permission to propose it.

## Repeat the check

From the repository root with Node 22.22.3, run

```sh
npm ci --ignore-scripts && npm run sec-10
```

On Linux x64 the command downloads checked copies of Forge and Solidity. On other platforms install Foundry first. No wallet or key is needed. The command sends no transactions.

- At a recent finalized Hub block the command compares the timelock code and 18 authority and mode readings with HUB-R0001, except the delay, which must be one hour. It rejects three changed records, including a different delay. The role checks cover the addresses in the report. They do not enumerate every possible role holder.
- At block 24,225,799 the timelock operation to resume normal service moved from ready to done. The mode changed from risk paused to normal. The native transaction was `0xb5a2172db5f0fae9722953ec300b6827464c319ed14cd6fd17c6811552c4d8f6`. The command checks its bytes on Parity and Helixstreet and reads contract state before and after the block. Set `HUB_SECOND_RPC` to another Hub Ethereum HTTPS provider with historical state to repeat the state reads there too.
- A local copy of the lending code must refuse an ordinary account's change to USDC pool limits, leave the limits unchanged and apply the same change for its appointed administrator. This uses the [local rounding setup](../sec-09/README.md) with invented accounts and open caps. No Hub limit changes.

Look for a final line starting with `PASSED`. This covers the named roles and one local rule change. It does not establish who controls the accounts, test every administrative method or verify consensus. The historical comparison relies on provider answers. It does not reconstruct the full proposal history.

This check is included in [HUB-R0002](../../reports/HUB-R0002/README.md). No human audited the code.
