# Local stack reliability verification

Verified commit `31c08c6` on Node 26.

| Check | Result |
| --- | --- |
| Web typecheck | Passed. |
| Full unit suite | 887 web tests and 63 database tests passed, including all 10 process-matching tests. |
| Start two checkouts with root `pnpm dev`, one on an alternate port | Both login pages returned HTTP 200 on their configured ports. |
| Run `pnpm dev:stop` from the alternate-port checkout | The Next process and worker launcher stopped, the port was released, and the dev launcher exited. |
| Check the other checkout and an unrelated process | The other login page still returned HTTP 200. The unrelated process was still running. |
| Cleanup | All QA listeners were stopped. |

This run did not measure the effect of worker sizing against a controlled before-and-after baseline. The Windows process matcher has unit coverage, but the live shutdown check did not run on Windows.
