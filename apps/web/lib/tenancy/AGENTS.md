# tenancy

Postgres row-level security reads `app.org_id` and `app.user_id`. `inOrg` (organisation and user) and `inUser` (user only) are the only code that sets them.

- `inOrg({ orgId, userId }, fn, { base, readOnly })` opens (`base` defaults to `appDb`, the app pool in `pool.ts`, not in the barrel; `@/lib/db` is the only bridge and re-exports it until the shared db is retired) one transaction, sets both with a parameterised `set_config(..., true)` and runs `fn(db)`. The setting ends with the transaction.
- Outside a scope, a query on an organisation table as `opentab_app` raises (42704, or 22P02 after a scope ended on the connection) instead of returning no rows. `organisation` and `org_membership` raise only when neither the org nor the user is set. Owner, `BYPASSRLS` roles, views owned by the owner and `SECURITY DEFINER` functions are not affected. The expressions are in `packages/db/src/schema/tenancy.ts`.
- Never call `.prepare("name")`: a named statement keeps its plan across scopes. A source test checks this.
- `inUser(userId, fn, opts)` sets only the user, for lookups before the org is known (session, role, consent): it sees the user's own memberships and organisations and no org-scoped row. Once the org is known, use `inOrg`.
- The same statement also runs `set_config('role', 'opentab_app', true)` (`inOrg`, `inUser`, read-only scopes too): the scope runs as `opentab_app` and the role ends with the transaction. A login that may not switch (`pg_has_role(current_user, 'opentab_app', 'SET')` is false) keeps its own role and logs one warning with the `GRANT` to run. No extra round trip.
- One scope per unit of work. A nested `inOrg` throws `NestedTenantScopeError`; helpers take `db: Db` and use the one they are given.
- Never wrap a network call (S3, mail, model, tax API) in a scope.
- The capability executor opens one scope per top-level `execute`. A query called inside it runs on that transaction.
- Never set the org with a session-level `SET` or `set_config(..., false)`: a pooled connection would keep it. A source test checks this.
- New code never imports `@/lib/db`: ESLint errors, with a shrink-only list in `eslint-rules/legacy-shared-db-importers.json`.
- In test and dev the shared `@/lib/db` throws inside a scope (`lib/tenancy/db-guard.ts`).
- Real-Postgres checks: `__tests__/tenancy/tenancy.pg.test.ts` (own CI step).
- Jobs: `defineOrgJob` (a payload without a valid `orgId` fails at once, no retry, no query; the handler gets `inOrg` bound to that org) and `defineSystemJob` (sweeps; `system` lookups and `forEachOrg`) in `lib/jobs/define-job.ts`. Every `new Worker(` in `apps/web/worker.ts` uses one of them.
- `system` (`system.ts`, the `opentab_system` pool, `SYSTEM_DATABASE_URL` or `DATABASE_URL`): named lookups that return routing keys or run one maintenance statement. It is not in the `@/lib/tenancy` barrel: import `@/lib/tenancy/system`. ESLint allows it only in `lib/jobs/`; the worker reaches it through `defineSystemJob`. It holds no FX and no backup lookup: the rate cache runs on the app connection, the backup uses `lib/tenancy/backup.ts` (`BACKUP_DATABASE_URL`, else `SYSTEM_DATABASE_URL` or `DATABASE_URL`; ESLint allows it only in `lib/jobs/backup/` and `lib/jobs/processors/backup.ts`).
- Backups: `backupConnection()` in `backup.ts` is the one place that picks the login and role (`opentab_backup`, by `SET ROLE` from the system login, or `BACKUP_DATABASE_URL` as it is).
- Roles, memberships and rights: `packages/db/scripts/access.mjs` only. It runs after the migrations at every db-sync start and in `createTestDb`; a migration holds no GRANT, REVOKE or ROLE statement. A new table gets its rights there (`opentab_app` all four, except where `APP_TABLE_RIGHTS` says otherwise; `opentab_system` only what `SYSTEM_RIGHTS` lists).
- Inside a transaction (`inOrg`, `tx`) nest with `tx.transaction()`, never a raw `savepoint`: postgres.js rejects the whole transaction for an error caught after a raw savepoint, and PGlite hides it.
