---
name: checking-changes
description: Runs the project's checks (format, lint, typecheck, unit tests) before committing or declaring work done, and fixes what fails. Use after changing code, before a commit, before opening or updating a pull request, or when asked to check, validate or verify changes.
---

# Checking changes

## Run

```
pnpm format:check
pnpm check
```

`pnpm check` runs each package's `check` script through turbo: lint, typecheck and unit tests for `apps/web`, typecheck and unit tests for `packages/db`. If formatting fails, run `pnpm format` and run both again.

## Workflow

1. Run both commands.
2. Fix failures at the cause. Don't disable rules, skip tests or raise warning ceilings.
3. Run again until both pass. Work is only done when they pass.

`pnpm lint:count` prints one line with the warning and error counts against the `--max-warnings` ceiling (`--by-rule` adds counts per rule) and exits 1 when over. Use it to see how close lint is to the ceiling.

## Quality reports

`pnpm quality` lists overly complex functions, oversized files and functions, deep nesting (ESLint, config in `apps/web/eslint.quality.config.mjs`) and duplicated code (jscpd, config in `.jscpd.json`, report in `work-tmp/jscpd/`). It is report-only: CI shows the worst offenders in the job summary and never fails on them. `pnpm --filter @opentab/web lint:quality` shows the ESLint findings on their own, because `pnpm quality` prints them above the jscpd output. In files you touch, don't make the numbers worse: don't add a function over the limits, and don't copy a block that already exists elsewhere.

## Notes

- Unit tests use in-process PGlite and are slow on small machines. Don't run them while a dev server or a `pnpm qa` session is running on the same machine; stop it first (see the debugging-opentab skill).
- Turbo replays a cached result when nothing it tracks has changed. To force a real run, use `pnpm check --force`.
- CI skips "Lint, Test & Build" and "Playwright e2e" on pull requests that change no code (`scripts/ci-changes.mjs`: turbo's affected packages plus root config, `scripts/`, `e2e/` and `.github/`). Format and the docs-reference test always run. Run `node scripts/ci-changes.mjs origin/main` to see what CI decides.
- E2E is not part of `pnpm check`. Run it per the writing-e2e-tests skill when the change is user-visible.
- Schema changes also need `pnpm db:generate` and the committed migration. CI fails otherwise.
- In Claude Code, a Stop hook already lints and typechecks changed files. It doesn't replace this full run.
