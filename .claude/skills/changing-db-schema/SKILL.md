---
name: changing-db-schema
description: Use when adding or changing database schema in OpenTab - a new table, column, index, foreign key, enum or any Drizzle schema edit under packages/db, including migrations, test database, org-scoping (orgId) and the no-unscoped-org-query ESLint rule. Make sure to use this skill whenever a task touches packages/db/src/schema, mentions db:generate, db:migrate or migrations, or adds a table that holds per-organisation data, even if the user only says "add a field" or "store X".
---

# Changing the DB schema

Schema lives in Drizzle (`packages/db/src/schema/`). Three other places must stay in sync by hand, and CI will not always tell you when they drift, so work through every step.

## 1. Edit the Drizzle schema

- New table: create `packages/db/src/schema/<table>.ts` (kebab-case file, see neighbours for style).
- Export it (and its inferred types) from `packages/db/src/schema/index.ts`. Apps import via `@opentab/db/schema`.
- Column, index or FK change: edit the existing table file.
- Org-owned data (anything one organisation must not see of another's): add an `orgId` column with an FK to organisations, as the existing org tables do. Line/item tables inherit scope through their parent FK and carry no `orgId` of their own.
- Every org-owned table also gets the row-level security policy: add `orgIsolation(table.orgId)` (from `./tenancy`) to its extra-config array and an index that starts with `org_id`. `apps/web/__tests__/db/rls-coverage.test.ts` fails without them. Add one row for the table to `seedOrg` in `apps/web/__tests__/helpers/tenant-fixture.ts`, or `rls-isolation.test.ts` fails. A table that is not org data goes in `GLOBAL_TABLES` in the coverage test, with a reason.
- A line or attachment table without its own `org_id` gets `parentIsolation(parent, parent.id, table.parentId)` (from `./tenancy`): its rows are visible only while the parent document is. The coverage test fails for any table that points at organisation data and has no policy; add the table to `rls-line-policies.test.ts`.

## 2. Tests get it from the migration

Unit tests run on PGlite, which `createTestDb()` in `packages/db/src/test-utils.ts` builds by running `packages/db/migrations`, the same SQL deploys run. There is no hand-written DDL to mirror: generate the migration (step 3) before tests can see the change, or they fail with "relation does not exist". A test guards `test-utils.ts` against hand-written `CREATE TABLE`, `TYPE` and `INDEX`.

## 3. Apply to real databases

- Deploys run the committed migrations: the compose `db-sync` service and the e2e workflow call `pnpm --filter @opentab/db db:migrate`. A schema change without its generated migration never reaches production.
- After every schema change run `pnpm db:generate` and commit the new SQL and `meta/` files in `packages/db/migrations/`. Read the generated SQL before committing.
- New migrations are named `<timestamp>_<name>.sql` with `meta/<timestamp>_snapshot.json`. CI runs `pnpm --filter @opentab/db db:check`, which fails when two migrations share one parent snapshot.
- On a conflict in `packages/db/migrations/meta/` (another branch merged a migration first): take main's files, delete your migration (both the `.sql` and `meta/<timestamp>_snapshot.json`), and run `pnpm db:generate` again. Deleting only the `.sql` leaves a clash that `db:generate` reports but does not fail on (`db:check` catches it); deleting only the snapshot leaves an orphan `.sql` that nothing reports. The migrator skips a migration whose `when` in `_journal.json` is not later than the newest applied one; `migrations.test.ts` checks this.
- A change that loses data (drop or rename column, narrowing a type) is written by hand in the generated SQL, for example copy the data before the drop, and flagged in the pull request. Migrations run in one transaction, so a failing one leaves the schema as it was.
- There is no `db:push`: the dev entrypoint, e2e and deploys all run `pnpm db:migrate`, so one path builds the schema and the system rows. Never point `db:migrate` at a database you do not own.
- System reference rows (data every organisation needs, such as `expense_group`) are written by a custom migration (`pnpm --filter @opentab/db exec drizzle-kit generate --custom --name <what>`), never by app code or `test-utils.ts`. A change to one of those rows is a new migration.
- Squash the baseline (pre-release only):
  1. Save the seed SQL (the custom `seed_expense_groups` migration) aside.
  2. Delete the `packages/db/migrations` folder.
  3. Run `pnpm --filter @opentab/db exec drizzle-kit generate --name baseline`.
  4. Run `pnpm --filter @opentab/db exec drizzle-kit generate --custom --name seed_expense_groups`.
  5. Paste the saved SQL into the new seed file.
  6. Run prettier on the meta files.
  7. The `when` of the seed entry in `meta/_journal.json` must be later than the baseline's, or the migrator skips it.
  8. Run `pnpm --filter @opentab/db db:check`.
- Pre-release only: the migrations were squashed into one baseline, so a database made by the earlier files has to be reset once (`docs/self-hosting.md`, "Reset to the squashed schema").

## 4. Cross-org safety (org-owned tables only)

Full rules: [docs/CONVENTIONS.md](../../../docs/CONVENTIONS.md) section "Cross-org safety". The parts that touch schema work:

- Register the new table name in the `ORG_OWNED_TABLES` set in `apps/web/eslint-rules/no-unscoped-org-query.cjs`. The set is a hardcoded list; the rule (`cross-org-scope/no-unscoped-org-query`, error level in `apps/web/eslint.config.mjs`) only checks tables named there. It only catches one shape: a `.from/.update/.delete(<table>)` chain whose `.where(...)` matches `eq(<table>.id, ...)` without referencing `<table>.orgId`. Queries with no `.where` or without an id lookup are not checked, so scoping the rest is on you. It skips `__tests__/`.
- Every query against the table filters by `eq(<table>.orgId, session.org.id)`, including UPDATE/DELETE.
- New cross-table FKs accepted from user input must be checked as same-org before the write. Helpers live in `apps/web/lib/security/assert-same-org.ts` (`assertContactInOrg`, `assertProductsInOrg`, ...), exported through `apps/web/lib/security/index.ts`. Add a sibling helper for a new FK target and call it in the create/update actions.

## 5. Demo data and seeds

- `clearOrgData()` in `apps/web/lib/demo/populate.ts` deletes business records in reverse FK order for the demo org. A new table that references (or is referenced by) tables listed there needs a delete added in the right position, otherwise clearing fails on an FK violation or leaves orphans. Child tables without `orgId` are deleted via `WHERE parent_id IN (SELECT id FROM parent WHERE org_id = ...)`.
- If the demo org should show the new data, extend `populateOrgDemo` in the same file. Seed/populate code must throw on unexpected empty dependencies, not silently return.
- `packages/db/src/seed.ts` holds development seed data; update it only if dev data needs the new table.

## 5b. Rights

A new table needs no GRANT: `packages/db/scripts/access.mjs` gives `opentab_app` its rights at every db-sync start and in `createTestDb`. Never put GRANT, REVOKE or ROLE in a migration. Another right for a table (read-only for the app, a column list for `opentab_system`) goes in that file only.

## 6. Tests

See the `writing-unit-tests` skill for the full test patterns.

- Add tests in `packages/db/src/__tests__/` (one file per entity such as `products.test.ts`, or `schema.test.ts` for structural checks). Pattern: `createTestDb()` in `beforeAll`, `teardown()` in `afterAll`.
- Add a test that loads each new table and resolves its FKs (`getTableConfig(table).foreignKeys.map((fk) => fk.reference())`), as `packages/db/src/__tests__/documents.test.ts` does. Each `references(() => ...)` callback counts as a function in the db coverage threshold (`packages/db/vitest.config.ts`), and unresolved ones lower it until CI fails.
- For org-owned tables, add a test that a row inserted for org B is not returned by an org A scoped query.
- Run `pnpm test`, then `pnpm lint` (the ESLint rule) and `cd apps/web && npx tsc --noEmit`.
