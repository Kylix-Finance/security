# How this repository works

| Part | What it does |
| --- | --- |
| `catalog/hub.json` | Lists 24 security controls for Kylix on Polkadot Hub, and the cases that test them |
| `cases/hub/`, `src/replay.mjs` | Six synthetic scenarios, replayed without network access or keys. `src/examples.mjs` prints them for people |
| `src/assess.mjs` | Runs the six scenarios and functional checks, then compares the starting and ending release measurements |
| `src/verify.mjs` | Checks a report without trusting the Kylix website. [What you still trust](verify.md#what-you-still-trust) |
| `src/anchor.mjs`, `src/receipt.mjs` | Prepares and checks the records on Hub. Never signs |
| `src/archive.mjs`, `src/history.mjs` | Keeps the reports added to it, including failed and withdrawn ones, and records cancelled campaigns |
| `src/report-page.mjs`, `reports/` | Draws the charts of a report from its own files, as a page for GitHub and as one that works offline. They are only for reading |
| `proofs/sec-09/` | Tests how the live contract code rounds amounts. [What it shows and its limits](../proofs/sec-09/README.md) |
| `src/reconcile.mjs` | Lists what is missing before a report is complete, and who owns it |

## Report history

- **The first report marks no control as passed.** The six scenarios are models and cover only 4 of the 24 controls: SEC-01, SEC-02, SEC-20 and SEC-24. Each control also needs evidence from the contracts, from operators or from finalized Hub blocks, which the first report did not include.
- **HUB-R0001 remains in the history.** The publisher signed its scope in Hub block 24,921,908 and the report in block 24,922,697, both on 27 December 2026. It comes from run 52034820887. The `Assess Hub` workflow is approved in `policy/trust.json`. Its run of 26 December, named `HUB-R9999`, was a trial and not an official report. Two earlier runs for `HUB-R0001`, 52032540189 and 52033700726, were not published, because the report did not state its limits clearly enough. Their case results were the same. GitHub removes their files after a time. A Hub record stays "unknown" until its receipt is available, final and checkable.

## Second campaign

The publisher recorded the scope for [HUB-R0002](../reports/HUB-R0002/README.md) in finalized Hub block 24,965,534 at index 2. [Assessment 52200752754](https://github.com/Kylix-Finance/kylix-security-checks/actions/runs/52200752754) ran from block 24,965,563 to 24,965,685. The publisher recorded the manifest in block 24,966,018 at index 2. This is the second report in the archive. Its manifest points to the original HUB-R0001 digest.

HUB-CHECK-2 has 24 controls and 25 cases. It reuses six models and runs 13 public check scripts plus a separate two-provider comparison. Together these supply 18 observations. A command can supply two different cases, such as a local test of a withdrawal with debt and a finalized USDC withdrawal without debt. A further case tracks recovery across services and remains pending. The four isolated browser measurements only address one part of SEC-19.

- A model counts toward a control only if the control requires a model. The two price-related models still illustrate SEC-01 and SEC-24. Neither earns credit there. The first signed report retains its original counting rule.
- A control with a failed case fails. Otherwise it stays pending until evidence of a required kind is checked. It passes within the examples only if every required kind is present and all cases pass. Other supported controls are partial.
- The six calculations still run offline. The additional commands run from a fixed local list. The scope binds the comparison code, public proof scripts, dependency lock, policy, workflow and records through `evidence/suite.json`. The workflow reads current Hub code and uses the existing local examples. Historical state comes from one Ethereum endpoint. Two native providers check transaction inclusion. Assets and market conditions in the local examples can differ from those available on Hub.
- The new verifier repeats the commands and compares the observations to their individual files. It credits the additional evidence only when the manifest is intact and GitHub confirms its provenance. A download failure or an incomplete run cannot produce a passing assessment. The operator records remain team observations, including the comparison of the active server to the reviewed build.
- The assessment compares 45 chain measurements at two finalized blocks. It records the browser digest separately. It cannot rule out temporary changes between reads. Review a report again after a release, changed limits, a configuration change or an incident.

## Third campaign

HUB-CHECK-3 keeps the same 24 controls and the 25 earlier cases, and has 52 cases in total. It checks the lending code active since Hub block 25,073,686. On 31 December 2026 Kylix decided to publish it as a partial report, because some evidence is not available yet. For example, it has no verified loan on Hub.

- **The label.** The first limit in a partial report starts with `PARTIAL REPORT`. It counts the cases with evidence and names every case without evidence and every service whose settings were not confirmed. The verifier builds the same sentence itself and refuses the report if one word differs.
- **What must still match.** The files, the GitHub attestation, both Hub records and their order, the repeated proofs, the contract code, the recorded settings, the dates and the history. One failed case stops the publication.
- **What does not count.** A control with a missing case is partial or pending. A control that depends on service settings does not pass while they are unconfirmed, even if its own cases passed. In HUB-R0002 such a control could pass, so SEC-22 moved from passed to partial without a new problem.

The publisher recorded the scope for [HUB-R0003](../reports/HUB-R0003/README.md) in finalized Hub block 25,104,945 at index 2. [Assessment 52929259437](https://github.com/Kylix-Finance/kylix-security-checks/actions/runs/52929259437) ran from block 25,104,994 to 25,105,074. The publisher recorded the manifest in block 25,105,379 at index 2. The result is 11 passed, 8 partial, 5 pending and 0 failed.

## Fourth campaign, in preparation

HUB-CHECK-4 keeps the 24 controls and the 52 earlier cases and adds one, for the upgrade of 2 January 2027. It checks the lending code active since Hub block 25,193,713. There is no HUB-R0004 yet: no scope is recorded on Hub and no report is signed.

- **What is new.** A finalized DOT withdrawal, the January upgrade, a local test of the limit on the share of a pool that may be lent, and the settings of all three pools instead of USDC only.
- **What is still missing.** 16 cases have no evidence that others can repeat, including a finalized loan, repayment, interest and USDt withdrawal. Unless that changes, the report will again be partial.
- **Past campaigns.** `src/campaigns.mjs` lists every campaign. The signed catalog of a past campaign and its list of proof files may not change.

## Run the tests

```bash
npm ci --ignore-scripts
npm test
node src/replay.mjs --catalog catalog/hub.json
```

To repeat the additional public checks on Linux x64, run `node src/repeat-proofs.mjs`. This requires network access and can take several minutes. See [verification](verify.md) for the tools it runs.

The model replay prints each result and a digest of all results. It exits with 0 when every scenario matches its expectation and 1 when one does not. The digest contains no time, so two runs of the same revision print the same value.

After changing a scenario or `catalog/source.json`, run `npm run build` to rebuild `catalog/hub.json`.

To repeat everything from an empty folder, see [our clean-machine check](verify.md#repeat-our-clean-machine-check).
