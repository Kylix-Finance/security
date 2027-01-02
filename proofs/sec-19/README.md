# When can I use the app again after a read fails?

The browser needs a deployment file and working Hub reads before it can show a verified block and enable a wallet. On 2 January 2027 we measured the [released browser build](../sec-22/README.md) in Chromium using saved Hub responses from block 25,193,915. The browser could not contact live services.

| Simulated interruption | Time from restoring replies to observing the block and enabled wallet |
| --- | ---: |
| Hub reads unavailable | 5.329 s |
| Contract storage read unavailable | 5.315 s |
| Deployment file temporarily unavailable | 4.814 s |
| Deployment file rate limited | 14.845 s |

Before restoration, the fixture wallet was disabled and the verified block was absent. Afterward the browser showed the expected block and enabled the wallet. No wallet calls were made. In the rate limit example, the app asked again 15.031 seconds after its first request, respecting a 12-second retry delay. Two more requests for the same file came from charts, 0.3 seconds after the start. We did not record which chart sent them and did not measure how charts retry.

The service became active on 2 January 2027 at 11:03:16 UTC. The check of the publicly served files finished at 11:07:29 UTC. The interval between those timestamps says nothing about user downtime.

## Repeat the comparison

Run `npm run sec-19` with Node 22.22.3 from the repository root. No account or key is needed. The command checks the [recorded observations](observations.json), compares the build identity with SEC-22 and rejects six changed copies. It requires recovery within the fixture's ten-second observation window, or twenty seconds for rate limiting. A premature retry or a different recovered block fails. Look for a last line beginning with `PASSED`.

This is partial evidence for SEC-19. The command relies on operator records and does not repeat the original browser experiment or measure a live outage. Each timing comes from one run. It provides no guarantee for another session, the price services, background workers or recovery of the full system. [HUB-R0003](../../reports/HUB-R0003/README.md) contains the earlier measurements of the previous app release. No human audited the code.
