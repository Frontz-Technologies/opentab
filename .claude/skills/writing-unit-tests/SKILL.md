---
name: writing-unit-tests
description: Use when writing or changing Vitest unit or integration tests in OpenTab, including server action tests, PGlite database tests, cross-org isolation tests, mocking external services, coverage thresholds and running a single test file. Make sure to use this skill whenever a task adds a server action, a lib function or a schema change that needs tests, even if the user only says "add tests".
---

# Writing unit tests

## Test first

Write the test before the change and watch it fail once.

- Bug fix: a test that reproduces the bug.
- Refactor: characterisation tests that pass on the current code first, then refactor with them green.
- Feature: a test per acceptance criterion, failing until it works. Say in the PR which tests you saw fail first.

Read `references/tdd.md` before writing tests.

## Property tests

When one rule must hold for many valid inputs (totals, rounding, date ranges), add a fast-check property next to the worked examples, as in `apps/web/__tests__/books/quote-figures-rounding.test.ts`. Give each assertion a message that names the rule, so a failure shows which rule broke and for which input.

When code reads a value from outside (a Zod input schema, an API or a model answer), also feed each field what the form never sends: `null`, `""`, `false`, `[]`, a missing field (an update must leave it unset) and a real 0 (fixed cases, not only random ones). The rule: a value that means nothing is refused or stays empty, and never becomes a real one such as 0. The assistant and MCP call the same schemas as the form.

## Where tests live

- `apps/web` tests go in `apps/web/__tests__/` (glob `__tests__/**/*.test.{ts,tsx}`). Group tests in a subfolder by area, for example `cross-org/`, `jobs/`, `ai/` or `import/`. Name files kebab-case ending `.test.ts`. React component tests are `.test.tsx` and start with `// @vitest-environment jsdom`.
- Db package tests go in `packages/db/src/__tests__/`, one file per entity (`products.test.ts`), plus `schema.test.ts` for structural checks.
- Import app code with the `@/` alias. Import db helpers from `@opentab/db/test-utils` and `@opentab/db/schema`. Vitest globals are on, but existing tests import `describe`, `it`, `expect` and `vi` from `"vitest"`. Do the same.
- Naming for affected runs: a test that reads repository files, scans the source or runs a script is named `*.repo.test.ts`. A test that needs a text or JSON file imports it instead of reading it, so it is selected when the file changes. `repo-test-names.repo.test.ts` checks this. Import modules with a literal path; a path built from a variable is not seen.
- Repo-guard tests check docs, config and code against the repo. Read the one that fails before you edit it, and never loosen it to get green. Read them before adding a new guard.
  - `docs-references.repo.test.ts`: files and pnpm scripts named in the docs and skills exist.
  - `env-samples.repo.test.ts`: every env var allow-listed in `turbo.json` is in a sample env file.
  - `route-literals-exist.repo.test.ts`: every literal path in `revalidatePath` or `redirect` has a page.
  - `turbo-env`, `compose-env`, `e2e-port`, `workflows-concurrency`, `workflows-merge-group`: env, compose, port and workflow files agree with each other.
  - `e2e-controls-hydrated.test.tsx` and `pr-evidence.test.ts` are unit tests of `e2e/hydration.ts` and `scripts/pr-evidence-lib.mjs`, not repo scans.

## Database tests with PGlite

- `createTestDb()` in `packages/db/src/test-utils.ts` returns `{ db, teardown }`. It starts an in-process PGlite and builds the schema by running the migrations in `packages/db/migrations`. A schema change needs `pnpm db:generate` before tests see it (see the changing-db-schema skill).
- Pattern: `createTestDb` in `beforeAll`, insert organisations (and users if needed), `teardown` in `afterAll`. Examples: `packages/db/src/__tests__/products.test.ts`, `apps/web/__tests__/cross-org/products.test.ts`.
- To run a server action against the test db, mock `@/lib/db` so its `db` getter returns a holder object (created with `vi.hoisted`). Also mock `@/lib/session` (`getSession`) and `next/cache` (`revalidatePath`). Import the action after the `vi.mock` calls. Example: `apps/web/__tests__/cross-org/products.test.ts`.

### Mailbox sync rows

Seed a `mailbox:<id>` sync row with `seedMailboxSync(db, orgId, options)` from `apps/web/__tests__/helpers/mailbox-sync.ts`. It inserts the mailbox account and the sync row together. The sync status counts such a row only while its account exists, so a row inserted without the account is ignored and the test silently checks `no_connectors`. A `no-restricted-syntax` rule for `__tests__` in `apps/web/eslint.config.mjs` fails a raw insert of a `mailbox:` connector key, with a literal, template or concatenated key, or a direct `mailboxConnector(...)` call.

### Simulating a failed write

To test that an action rolls back, don't mock the db. Create a Postgres trigger in the test's PGlite database that raises on a marker value, for example an item named `FAIL-INSERT`, and send that value as the second item. The first item inserts, the second fails, and you assert that nothing was kept. This covers both the `db.insert` and the `tx.insert` paths.

`createTestDb` builds the schema from the migrations, so the trigger uses the real table names (`document`, `document_line` and so on).

## Cross-org isolation

Every server action that reads or writes org data needs a test in `apps/web/__tests__/cross-org/`, one file per entity. Copy `products.test.ts`.

1. Create org A and org B and insert a row owned by B.
2. Mock `getSession` to return an owner session for A and call the action with B's row id.
3. Read the row back from the db and assert it is unchanged or still there. A blocked update often returns success, so the return value alone proves nothing.
4. Add a sanity test that the same action from org B works.

## Mocking

- Mock external services (Redis, S3, child processes, fetch) so tests never touch the network. Use `vi.hoisted` for mocks that `vi.mock` factories reference.
- Under Vitest 5 a mock called with `new` must use a `function` implementation, never an arrow function. Write `vi.fn(function () { return { add: addMock }; })` or `vi.fn().mockImplementation(function () { ... })`. Examples: `apps/web/__tests__/jobs/queues.test.ts` (ioredis, bullmq) and `apps/web/__tests__/jobs/backup.test.ts` (S3 client, Upload, `node:child_process`).
- `queues.test.ts` calls `vi.resetModules()` in `beforeEach` because the module caches state. Re-import after the reset.
- For fetch use `vi.stubGlobal("fetch", fetchMock)`, as in `apps/web/__tests__/fx-frankfurter.test.ts`.
- Mock at the boundary (db holder, session, SDK clients), not the code under test.
- Tests never branch on the real date: pin the clock with `vi.setSystemTime` or pass the date in. Tax rules change every year, and a check on the real year fails on 1 January. Lint flags direct comparisons of today's year or month with a number; don't store today's year and compare it either.
- A test must be able to fail: lint rules in `packages/eslint.vitest.mjs`. Name a helper that asserts `expect<Name>`, or add it to the list its package passes to `vitestTestConfig`.

## Assistant-eval goldens

`apps/web/__tests__/assistant-eval/` locks the assistant tools' numbers in golden files. Read `apps/web/__tests__/assistant-eval/README.md` before you touch one: work every number by hand there, and never paste a tool's output into a golden. When a golden test fails, decide which side is wrong before you edit.

## Coverage

Coverage is off by default and on pull requests. The merge queue and `main` run `pnpm test -- --coverage`. Thresholds live in `apps/web/vitest.config.ts` and `packages/db/vitest.config.ts` and sit just under the measured baseline. Raise them when coverage rises. Never lower them to get a run through.

## Running tests

- One file: `cd apps/web && npx vitest run __tests__/cross-org/products.test.ts`, or `cd packages/db && npx vitest run src/__tests__/products.test.ts`. Filter by name with `-t "name"`.
- Whole suite: `pnpm test`. Full gate: `pnpm check` (see the checking-changes skill).
- Quick check while working: `pnpm test:affected origin/main` (run `git fetch` first; without a branch name it looks only at uncommitted changes). It runs the tests the diff reaches plus every `*.repo.test.ts`, the same as pull request CI.
- PGlite tests are slow and use a lot of memory. Stop dev servers and builds first.

## What not to do

- Don't hand-write a test schema. Use `createTestDb`.
- Don't test isolation through the return value only. Check the row.
- Don't use arrow functions for constructor mocks.
- Don't skip, `.only` or delete a failing test to get green. Fix the cause.
- Don't hit real Redis, S3, SMTP or AI providers.
- Don't write e2e specs here. See the writing-e2e-tests skill.
