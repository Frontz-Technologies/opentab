---
name: checking-changes
description: Runs the project's checks (format, lint, typecheck, unit tests) before committing or declaring work done, and fixes what fails. Use after changing code, before a commit, before opening or updating a pull request, or when asked to check, validate or verify changes.
---

# Checking changes

## Run

```
pnpm format:check
pnpm check
pnpm lint:count
pnpm lint:root
node scripts/quality-gate.mjs
```

`pnpm check` runs each package's `check` script through turbo: lint, typecheck and unit tests for `apps/web`, lint of the test files, typecheck and unit tests for `packages/db`. `pnpm lint:count` fails when warnings go above the `--max-warnings` ceiling. `pnpm lint:root` lints `e2e/`, `scripts/` and `packages/eslint.*.mjs`. `node scripts/quality-gate.mjs` is the CI gate on changed files (see "Quality reports"): it compares your commits with `origin/main`, so commit first and fetch if `origin/main` is old. If formatting fails, run `pnpm format` and run all five again.

`pnpm check` stays the full check before a pull request. While working, use `pnpm test:affected origin/main` as the quick check: it runs the unit tests the changed files reach plus every `*.repo.test.ts`, the same as pull request CI.

## Workflow

1. Run all five commands.
2. Fix failures at the cause. Don't disable rules, skip tests or raise warning ceilings.
3. Run again until all pass. Work is only done when they pass.

### Before VM QA

Commit the candidate and fetch its PR base branch, `origin/<pr base branch>`. That branch is the PR's real target, also when the PR targets another branch in a stack. Run the existing push checks before spending a VM run on that commit:

- Run the lint ceiling and web typecheck from the pre-push hook. When `packages/` changed, also run the database typecheck: `pnpm --filter @opentab/db exec tsc --noEmit`.
- Run `node scripts/quality-gate.mjs --base "origin/<pr base branch>"`. This is the same base CI uses.
- Run `bash scripts/pr-size.sh "origin/<pr base branch>"`, the same base as the quality gate. Use the explicit `origin/` ref. A bare branch name can be a stale local ref.

Fix any failures before recording the SHA for the VM. The size script excludes migrations, tests and translations; use its counted total rather than GitHub's raw diff size.

`pnpm lint:count` prints one line with the warning and error counts against the `--max-warnings` ceiling (`--by-rule` adds counts per rule) and exits 1 when over. Use it to see how close lint is to the ceiling. CI runs it the same way. Don't lower `--max-warnings` in a feature PR, even when it removes warnings: every open PR would then edit the same line and conflict after each merge. Lower it in a separate `chore:` PR, using the number `pnpm lint:count --exact` prints.

## Quality reports

`pnpm quality` lists overly complex functions, oversized files and functions, deep nesting (ESLint, config in `apps/web/eslint.quality.config.mjs`) and duplicated code (jscpd, config in `.jscpd.json`, report in `work-tmp/jscpd/`). CI shows the worst offenders in the job summary and never fails on them. `pnpm --filter @opentab/web lint:quality` shows the ESLint findings on their own, because `pnpm quality` prints them above the jscpd output. The ESLint findings are also a gate on the files your branch changes: `node scripts/quality-gate.mjs` (CI passes `--base origin/<target>`; the default is `origin/main`) fails when a changed file has more findings than at the merge base, or a new file has any. Duplication stays report-only, but don't copy a block that already exists elsewhere.

## Notes

- Unit tests use in-process PGlite and are slow on small machines. Stop dev servers and builds on the same machine before running them.
- Turbo replays a cached result when nothing it tracks has changed. To force a real run, use `pnpm check --force`.
- CI skips "Lint, Test & Build" and "Playwright e2e" on pull requests that only change markdown or `docs/` (the `changes` job in `pr-check.yml` and `e2e.yml`, using `dorny/paths-filter`). Format and the docs-reference test always run. Both jobs also run on `main` after every merge, docs-only ones included.
- The merge queue and `main` run `pnpm test -- --coverage` and fail below the thresholds in `apps/web/vitest.config.ts` and `packages/db/vitest.config.ts`; `pnpm check` does not measure coverage. After adding schema files or new modules, run `pnpm test -- --coverage` (slow, so not every time) and compare with the thresholds.
- E2E is not part of `pnpm check`. Run it per the writing-e2e-tests skill when the change is user-visible.
- Schema changes also need `pnpm db:generate` and the committed migration. CI fails otherwise.
- `git push` runs `.husky/pre-push`: `pnpm lint:count` (warning ceiling, ESLint cache), the web typecheck and the quality gate (`scripts/quality-gate.mjs`), plus the db typecheck when `packages/` changed. Those are skipped when the push changes nothing under `apps/web` or `packages/`; `pnpm lint:root` always runs. Fix what it reports; don't skip it.
- In Claude Code, a Stop hook already lints and typechecks changed files. It doesn't replace this full run.
