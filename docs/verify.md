# Check a report yourself

You need Node 22, this repository and a report folder. You do not need a wallet or a Kylix account.

```bash
npm ci --ignore-scripts
node src/verify.mjs --release REPORT_FOLDER \
  --rpc https://asset-hub-polkadot-rpc.n.dwellir.com \
  --eth-rpc https://eth-rpc.polkadot.io \
  --replay \
  --archive ARCHIVE_FOLDER --checkpoint SEQUENCE:DIGEST
```

| Exit code | Meaning |
| --- | --- |
| 0 | The requested verification dimensions matched. Check the separate case outcomes and limits. |
| 1 | Something contradicts the report |
| 2 | Evidence is missing or could not be read |

Each check is separate, and there is no overall score.

| Check | Question |
| --- | --- |
| `integrity` | Are these the files the report describes, and do its rules hold? |
| `provenance` | Did the approved public workflow produce the report? It covers the attempts inside that run. It cannot show that no other run was started |
| `scope`, `release`, `order` | Did the approved publisher record the scope on Hub no later than the start block of the assessment, and the report in a block after its end block? |
| `reproducibility` | Do the public cases give the same numbers on your computer? |
| `code`, `configuration` | Do the contract code and settings that the report read from Hub still have the same values? The second campaign also compares the browser file when replay is enabled |
| `freshness` | Is the assessment still within its validity period? |
| `history` | Is this report in the archive, current and not withdrawn, compared with a checkpoint from another place? |

To check only some of them, add `--require integrity,reproducibility`. Add `--json` for a full machine-readable answer.

**A genuine report can contain failed checks.** Read the case results too.

## Changes after HUB-R0003

**Some live checks of HUB-R0003 no longer match.** Kylix has changed since the report was signed on 31 December 2026:

- The browser file of the public app changed later that day, and again on 1 January 2027. The report recorded the file with SHA-256 `d5d572a16dde800bf164012ea0882ece6a3400ed58a6960e563f3d7a7ffabbd1`.
- The minimum governance delay was changed from 48 hours to one hour at Hub block 25,172,171 on 1 January 2027.
- The lending code was replaced at Hub block 25,193,713 on 2 January 2027. The new code limits new loans to a share of each pool.
- At Hub block 25,204,097 on 2 January 2027 the borrow caps of USDC, DOT and USDt were raised from zero, and so was the share of each pool that may be lent. The share is 50%. Before that, both settings refused every new loan.
- The browser file changed once more on 2 January 2027.

Later changes can add more differences, also in `code`. HUB-R0003 describes Kylix when it was assessed, not the app and settings that are live now.

The signed report itself is unchanged. Its files, attestation and Hub records can still be verified. The verifier reports `code` and `configuration` as different and `reproducibility` as unknown for it. Its live tests can no longer be repeated, because they described the earlier lending code. Its original proof files are in the Git tag `HUB-R0003`. `npm run sec-22` with the public app address, run from the tag `HUB-R0003`, fails because the browser file is different. On the main branch the same command compares the app with a newer record.

**One sentence in HUB-R0002 and HUB-R0003 promises too much.** Case `HUB-SEC-09-TEST` says that rounding stays within one transferable unit in each tested operation. For a liquidation in USDC or USDt that leaves collateral behind, the test allows up to three units, 0.000003 in total. For one that takes all collateral, it does not test this limit. The [SEC-09 page](../proofs/sec-09/README.md) describes the limits. The next campaign corrects the sentence.

## Repeating the second campaign

**The live tests of HUB-R0002 can no longer be repeated.** The lending code changed at Hub block 25,073,686 on 30 December 2026, and HUB-R0002 describes the code before that. Its files, attestation and Hub records can still be verified. The verifier now reports `code` and `configuration` as different and `reproducibility` as unknown for it. The app build has changed too. Its original proof files are in the Git tag `HUB-R0002`.

On Linux x64 use Node 22.22.3, npm, tar and the GitHub CLI. With `--replay`, a trial of the current campaign runs the reviewed scripts from your local checkout, including local contract examples. On first use the tools download Foundry and Solidity and compare the downloaded bytes with the digests in the repository. See [the setup instructions](../proofs/sec-09/README.md) for other platforms. Allow several minutes. No wallet is used.

The verifier only accepts a catalog from this checkout. It never runs a command from the downloaded report. The public scripts use their own fixed RPCs and the public app even if you supply a different RPC for the release comparison. To repeat the six offline calculations alone, run `npm run replay`. The first report can still be replayed from the copy in `reports/HUB-R0001/data`. When checking a historical release, use its original checkpoint and verifier revision. A newer checkpoint should refuse a history that ends too early.

## Repeat our clean-machine check

```bash
bash test/clean-machine.sh
```

It downloads this repository again into an empty folder without an account and runs the tests. Then it makes a trial report, compares it with Hub, changes one result and requires the verifier to refuse it. The [Clean machine](https://github.com/Kylix-Finance/kylix-security-checks/actions/workflows/clean-machine.yml) workflow runs the same script on a new GitHub server after every change. Reading its log needs a free GitHub account, and GitHub deletes old logs.

The trial omits the attestation and Hub records. Run `bash test/official-report.sh HUB-R0003` to download the latest signed release and check all ten dimensions. It is a partial report, so the verifier prints its label with every gap. Kylix has changed since that report was signed, so the command now ends with an error in its second step. See [Changes after HUB-R0003](#changes-after-hub-r0003). For HUB-R0002 three dimensions can no longer match since the changes of 30 December: `code`, `configuration`, which includes the app build, and `reproducibility`. Install GitHub's `gh` tool. No login is required. Set `HUB_ETH_RPC` to choose the Ethereum endpoint used for the deployment comparison.

The current archive includes all three reports. The downloads of the first two predate the new checkpoint. To check HUB-R0002 against its own checkpoint, use `bash test/official-report.sh HUB-R0002 be3fccab3038222ead6ba49e4e0a4138d6c00abd`. For HUB-R0001 use `bash test/official-report.sh HUB-R0001 778b93da2781a17e6497f32707a95ced600b98a3`. These use the old checkpoints and still compare the live deployment and the expiry date. A later change or expiry can prevent a match.

## What you still trust

- For the current campaign, observations beyond the models require an intact report, GitHub provenance and repeated proof commands. The verifier repeats the comparison with operator records. It cannot confirm the original operator measurement independently. The current verifier repeats none of these commands for HUB-R0002, because the code has changed.
- Receipt and deployment comparisons use the RPCs you choose. The second campaign also relies on fixed public RPCs for its functional checks. The tool checks the publisher's signature and the block header, but it does not check Polkadot consensus or prove that the transaction is inside that block. A node you operate can supply the receipt and deployment comparisons.
- `policy/trust.json` names the approved publisher and the approved workflow. Get it from more than one place. It must never come from the report folder.
- `provenance` uses GitHub's `gh` tool and trusts GitHub's signing service.
- Someone who controls every Kylix channel could hide a whole campaign. Compare the history with a checkpoint that someone else keeps.
