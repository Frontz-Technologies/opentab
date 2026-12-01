# CI change detection verification

Both draft trials used commit `08a6020` as their base.

| Draft | Change | Lint, Test & Build | Playwright e2e | Format & docs references |
| --- | --- | --- | --- | --- |
| [#363](https://github.com/Frontz-Technologies/opentab/pull/363) | Markdown under `apps/web` | [Skipped](https://github.com/Frontz-Technologies/opentab/actions/runs/46737472667/job/142965227258) | [Skipped](https://github.com/Frontz-Technologies/opentab/actions/runs/46737472623/job/142965257154) | [Passed](https://github.com/Frontz-Technologies/opentab/actions/runs/46737472667/job/142965165225) |
| [#364](https://github.com/Frontz-Technologies/opentab/pull/364) | TypeScript under `apps/web/lib` | [Passed](https://github.com/Frontz-Technologies/opentab/actions/runs/46737783995/job/142966368542) | [Passed](https://github.com/Frontz-Technologies/opentab/actions/runs/46737783974/job/142966342437) | [Passed](https://github.com/Frontz-Technologies/opentab/actions/runs/46737783995/job/142966278719) |

These trials did not test merging under `main` branch protection or restoring an ESLint cache seeded by `main`.
