# capabilities (shared action layer)

Every action goes through `execute` (or `runAction` for a server action). It checks the surface, the permission and the input, runs a command in one transaction (or as a dry run that rolls back) and returns one `CapabilityResult`. Import from other modules only through `index.ts`. Domain modules never import capabilities; an area file may import domain modules through their index.

- Layout: `core/` (define, entities, context, errors, executor, input hash, registry builder), `areas/<entity>.ts` (definitions), `registry.ts` (one line per area).
- A definition has `entity`, `operation`, `effect`, `risk` and a `permission` from `@/lib/permissions`. Do not add a second permission list. The contract test (`__tests__/capabilities/registry-contract.test.ts`) checks the shape rules.
- Org ids never come from input. Filter every query by `ctx.principal.orgId`.
- Commands write only through `ctx.db`, the transaction. Helpers a command calls take `db: Db` as their first argument. In test and dev the shared `@/lib/db` throws inside a command (`lib/db-scope.ts`); tests mock it with `__tests__/helpers/shared-db-mock.ts`.
- Outside calls (email, enqueue) go in `ctx.afterCommit`. A hook may throw `CapabilityError`; the hook owns its compensation.
- Fail with `throw new CapabilityError(code, message, { nextActions })`. `message` is English for a model: no SQL, ids or stack. Unknown errors become `internal`.
- R3 (permanent delete, tax credentials, tax settings) is web only, and the executor refuses it on agent and MCP at run time.
- Output schemas must convert with `z.toJSONSchema` (no `z.date()`).
