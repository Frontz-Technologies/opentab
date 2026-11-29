## Summary

<!-- What changed and why, 2-3 sentences. -->

Closes #

## Verified how

<!-- One row per acceptance criterion from the issue, plus edge cases and neighbouring flows you checked. Evidence is a screenshot, video, test name or log excerpt. -->

| AC   | Check | Result | Evidence |
| ---- | ----- | ------ | -------- |
| AC-1 |       |        |          |

## Not verified

<!-- Anything you could not check and why. Write "Nothing" if everything was checked. -->

## Risks

<!-- What could break, migrations, config or env changes. Optional. -->

## Checklist

- [ ] Tests pass locally (`pnpm test`)
- [ ] Formatting is correct (`pnpm format:check`)
- [ ] Lint passes (`pnpm lint`)
- [ ] Typecheck passes (`pnpm --filter @opentab/web exec tsc --noEmit`)
- [ ] User-facing strings go through next-intl
- [ ] Schema changes include a generated migration (`pnpm db:generate`)
- [ ] Evidence has no hostnames, IPs, emails, tokens or real customer data
- [ ] No unrelated changes included
