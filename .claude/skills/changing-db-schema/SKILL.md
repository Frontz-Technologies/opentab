---
name: changing-db-schema
description: Use when adding or changing database schema in OpenTab - a new table, column, index, foreign key, enum or any Drizzle schema edit under packages/db, including migrations, pushSchema() in test-utils, org-scoping (orgId) and the no-unscoped-org-query ESLint rule. Make sure to use this skill whenever a task touches packages/db/src/schema, mentions db:push, db:generate, db:migrate or migrations, or adds a table that holds per-organisation data, even if the user only says "add a field" or "store X".
---

# Changing the DB schema

Schema lives in Drizzle (`packages/db/src/schema/`). Three other places must stay in sync by hand, and CI will not always tell you when they drift, so work through every step.

## 1. Edit the Drizzle schema

- New table: create `packages/db/src/schema/<table>.ts` (kebab-case file, see neighbours for style).
- Export it (and its inferred types) from `packages/db/src/schema/index.ts`. Apps import via `@opentab/db/schema`.
- Column, index or FK change: edit the existing table file.
- Org-owned data (anything one organisation must not see of another's): add an `orgId` column with an FK to organisations, as the existing org tables do. Line/item tables inherit scope through their parent FK and carry no `orgId` of their own.

## 2. Mirror it in `pushSchema()` (hand-maintained)

Unit tests run on PGlite, which is built from raw SQL in `pushSchema()` in `packages/db/src/test-utils.ts` - not from the Drizzle schema. Add the matching `CREATE TABLE` / `ALTER` / `CREATE INDEX` / enum statement there, with the same column names, types, defaults and FKs. Create tables in FK dependency order (parents first). If you skip this, tests fail with "relation does not exist" or silently test a different shape.

## 3. Apply to real databases

- `pnpm db:push` (root, runs turbo into `packages/db`: `drizzle-kit push`) diffs the schema against the live DB and applies it. Both `docker/entrypoint.sh` (production image) and `docker/entrypoint.dev.sh` (dev) run `pnpm --filter @opentab/db db:push` on container start, so deploys sync the schema automatically. Run it against your local dev DB only; never against a shared or production DB.
- Migration tooling also exists: `pnpm db:generate` writes SQL plus meta snapshots to `packages/db/migrations/`, and `pnpm db:migrate` applies them. Entrypoints, CI and deploy do not call these: deploys apply the schema with `db:push`, and the migration files are a reviewable record of each change. Recent column additions were committed with a generated migration, so run `pnpm db:generate` after a schema change and commit the new files under `packages/db/migrations/` (including `meta/`). Review the generated SQL before committing; if generation fails or looks wrong, tell the user rather than hand-editing snapshots.
- Destructive changes (drop/rename column, narrowing a type) are applied by `db:push` on deploy. Flag them to the user explicitly.
- Avoid column type changes (for example widening `varchar(100)` to `varchar(255)`) on tables that may hold rows. `drizzle-kit push` stops at an interactive data-loss prompt for them, and without a TTY the container entrypoint hangs on `db:push`, so the deploy never finishes. If one is unavoidable, say so in the PR and use a safe rollout: add a new column, copy the data, switch the code over, then drop the old column in a later PR.

## 4. Cross-org safety (org-owned tables only)

Full rules: [docs/CONVENTIONS.md](../../../docs/CONVENTIONS.md) section "Cross-org safety". The parts that touch schema work:

- Register the new table name in the `ORG_OWNED_TABLES` set in `apps/web/eslint-rules/no-unscoped-org-query.cjs`. The set is a hardcoded list; the rule (`cross-org-scope/no-unscoped-org-query`, error level in `apps/web/eslint.config.mjs`) only checks tables named there. It only catches one shape: a `.from/.update/.delete(<table>)` chain whose `.where(...)` matches `eq(<table>.id, ...)` without referencing `<table>.orgId`. Queries with no `.where` or without an id lookup are not checked, so scoping the rest is on you. It skips `__tests__/`.
- Every query against the table filters by `eq(<table>.orgId, session.org.id)`, including UPDATE/DELETE.
- New cross-table FKs accepted from user input must be checked as same-org before the write. Helpers live in `apps/web/lib/security/assert-same-org.ts` (`assertContactInOrg`, `assertInvoiceInOrg`, ...), exported through `apps/web/lib/security/index.ts`. Add a sibling helper for a new FK target and call it in the create/update actions.

## 5. Demo data and seeds

- `clearOrgData()` in `apps/web/lib/demo/populate.ts` deletes business records in reverse FK order for the demo org. A new table that references (or is referenced by) tables listed there needs a delete added in the right position, otherwise clearing fails on an FK violation or leaves orphans. Child tables without `orgId` are deleted via `WHERE parent_id IN (SELECT id FROM parent WHERE org_id = ...)`.
- If the demo org should show the new data, extend `populateOrgDemo` in the same file. Seed/populate code must throw on unexpected empty dependencies, not silently return.
- `packages/db/src/seed.ts` holds development seed data; update it only if dev data needs the new table.

## 6. Tests

See the `writing-unit-tests` skill for the full test patterns.

- Add tests in `packages/db/src/__tests__/` (one file per entity such as `products.test.ts`, or `schema.test.ts` for structural checks). Pattern: `createTestDb()` in `beforeAll`, `teardown()` in `afterAll`.
- Add a test that loads each new table and resolves its FKs (`getTableConfig(table).foreignKeys.map((fk) => fk.reference())`), as `packages/db/src/__tests__/documents.test.ts` does. Each `references(() => ...)` callback counts as a function in the db coverage threshold (`packages/db/vitest.config.ts`), and unresolved ones lower it until CI fails.
- For org-owned tables, add a test that a row inserted for org B is not returned by an org A scoped query.
- Run `pnpm test`, then `pnpm lint` (the ESLint rule) and `cd apps/web && npx tsc --noEmit`.
