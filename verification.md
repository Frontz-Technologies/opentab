# Local E2E isolation verification

Verified commit `3461272` on Node 26.

| Check | Result |
| --- | --- |
| E2E and web typechecks | Passed. The web check generated route types before running TypeScript. |
| Port, docs-reference, and environment-sample tests | 7 passed. |
| Desktop auth spec with the dev app running from the same checkout | 9 passed, 1 existing skip. The flow registered a user and checked the dashboard. |
| Dev `/login` before and after the Playwright run | HTTP 200 both times. Separate dev and E2E build directories existed after the run. |
| Database isolation | The development organisation count stayed unchanged. The new test user was present only in the E2E database. |
| Occupied E2E port | Playwright stopped with an occupied-port error and left the existing server running. |
| Git status after the run | Clean. |

The full local desktop and mobile run timed out after failures in a live VIES check and several mobile checks. That run does not count as a full-suite pass.
