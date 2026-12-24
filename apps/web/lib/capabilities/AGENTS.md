# capabilities (shared action layer)

Every action goes through `execute` (or `runAction` for a server action). It checks the surface, the permission and the input, runs each call in one tenant transaction (`lib/tenancy`: a command is a normal one, a query is read-only; a dry run rolls back) and returns one `CapabilityResult`. Import from other modules only through `index.ts`. Domain modules never import capabilities; an area file may import domain modules through their index.

- Layout: `core/` (define, entities, context, errors, executor, command, failure, input hash, registry builder), `areas/<entity>.ts` (definitions), `registry.ts` (one line per area).
- A definition has `entity`, `operation`, `effect`, `risk` and a `permission` from `@/lib/permissions`. Do not add a second permission list. The contract test (`__tests__/capabilities/registry-contract.test.ts`) checks the shape rules.
- Org ids never come from input. Filter every query by `ctx.principal.orgId`.
- Commands write only through `ctx.db`, the transaction. Helpers a command calls take `db: Db` as their first argument. In test and dev the shared `@/lib/db` throws inside a command or a tenant scope (`lib/tenancy/db-guard.ts`); tests mock it with `__tests__/helpers/shared-db-mock.ts`.
- A query called inside a running scope (a command's handler, a hook) runs on that transaction; a command there is refused. Nested queries run one at a time, read-only. One that hits an SQL error fails the whole command (`internal`, reason `nested_query_failed`), even if its handler swallowed the error.
- Outside calls (email, enqueue) go in `ctx.afterCommit`, which runs each hook after commit with no transaction open and passes it `{ inOrg }`, bound to the caller's organisation: wrap only the hook's own DB work in `inOrg(db => ...)`, never the network call. A hook may throw `CapabilityError`; the hook owns its compensation.
- A read that calls an outside service (a registry lookup, a tax API) sets `db: "none"`: the executor runs its handler with no tenant transaction, `ctx.db` throws, and so does the shared `@/lib/db`. Short database work goes through `ctx.inOrg(db => ...)`, never around the outside call. Reads only (the contract test checks it), and it is refused inside a command or any open scope, so an outside call never holds a transaction.
- Moved server actions are thin: `runAction(name, formDataToObject(formData))` and nothing else, and return the `CapabilityResult`. Forms read `result.ok` and show `capabilityErrorMessage` (`components/forms/capability-error.ts`). `__tests__/capability-coverage.test.ts` fails on a moved file that does more, and its lists only shrink. `runAction` and `execute` take a registered name and type the result by it. A moved action holds only `capability` in `__tests__/helpers/action-permissions.ts`: the role test reads permission and kind from the registry.
- A new capability goes on `DEMO_LIMITS.capabilities.refused` or `.allowed` in `lib/permissions/demo-limits.ts`: the shared demo account cannot change its own settings, reach outside or store a secret. A table test fails until it is listed.
- Fail with `throw new CapabilityError(code, message, { nextActions })`. `message` is English for a model: no SQL, ids or stack. Unknown errors become `internal`.
- Audit (`core/audit.ts`): `execute` is the only writer. A command writes its `ok` row in its own transaction (`recordOk`); `execute` writes one row for every refusal after the scope ended (`recordRefusal`). Queries, dry runs and nested commands write none. A row holds no input, output or error text. Set `secretInput: true` on a command whose input holds a password or key: its row stores no hash, and the contract test requires the flag for secret-named fields and allows it on web only. `prepare` must only look things up and change nothing outside.
- R3 (permanent delete, tax credentials, tax settings) is web only, and the executor refuses it on agent and MCP at run time.
- Output schemas must convert with `z.toJSONSchema` (no `z.date()`).

## Assistant tools (`areas/insights/`)

The ten read-only assistant tools are `insight` queries: one object out, the figures plus `meta`. Chat, MCP and the dashboard call them through `execute`. Docs: `docs/ARCHITECTURE.md`, "Assistant Tools". Skill for tests: [writing-unit-tests](../../../../.claude/skills/writing-unit-tests/SKILL.md).

- Figures come from `@/lib/reports` (and `lib/reports/basis.ts`). Never write a second query for a number a report page already shows: the two would drift.
- Read only through `ctx.db`. A helper that reads documents or reports takes the db as an argument; the shared `@/lib/db` throws inside a query.
- Limits go in `meta.caveats` as a code in `CAVEAT_TEXT` (`areas/insights/meta.ts`). The list holds at most `MAX_CAVEATS`, and `areas/insights/get-tax-set-aside.ts` is already at it. Count before you add a code.
- Sync status (`areas/insights/connector-status.ts`): a `mydata:` row counts only when `enabledIntegrations` lists myDATA for the org.
- "Today" comes from `todayFor(ctx)`, which feeds `resolvePeriod` (`lib/reports/period.ts`). A UTC "today" is wrong near midnight.
- Names from third-party documents go through `sanitizeUntrusted` (`@/lib/security`), because a model reads them.
- Tax figures: change the country provider tables, not the tool (`apps/web/lib/country/providers/AGENTS.md`).
- Every tool change updates its golden in `__tests__/assistant-eval/`, by hand-checked numbers.
