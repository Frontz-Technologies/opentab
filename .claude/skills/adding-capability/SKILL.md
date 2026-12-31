---
name: adding-capability
description: Add or change a capability, the unit every server action, assistant tool and MCP tool runs through (apps/web/lib/capabilities). Use when a feature needs a new server action, a write, a report query or an assistant tool, when a "use server" file fails the capability coverage test, or when the registry contract test fails.
---

# Adding a capability

Rules and layout: `apps/web/lib/capabilities/AGENTS.md`. Overview: `docs/ARCHITECTURE.md`, "Capability layer". Reference areas: `areas/contact.ts` (commands), `areas/report.ts` (queries), `areas/accountant-package.ts` (outside calls and a secret answer).

## Steps

1. Domain code stays in its `lib/<module>/`. A helper a capability calls takes `db: Db` and uses it, never `@/lib/db`.
2. Write the definition in `areas/<entity>.ts` with `defineCapability`: snake_case `verb_noun` name, entity, operation, effect, risk, a `permission` from `@/lib/permissions`, `surfaces`, zod `input` (from `lib/entities/` when a form shares it) and `output` (JSON-representable, no `z.date()`). Org and user come from `ctx.principal`, never from input.
3. Register the area in `registry.ts` (one line for capabilities, one for entities).
4. Make the server action a wrapper: `runAction("name", input)`. The form reads `result.ok` and shows `capabilityErrorMessage`. Add the export to `__tests__/helpers/action-permissions.ts` as `{ capability: "name" }`.
5. Outside calls: a lookup before the transaction goes in `prepare`; a database write goes in the handler on `ctx.db`; a job that must follow from a write goes through `enqueueInTx(ctx.db, ...)`; mail and "run now" queue calls go in `ctx.afterCommit`. A hook's failure is the answer: do not catch it. `{ optional: true }` only when the person loses nothing.
6. Secrets: `secretInput: true` when the input holds one, `secretOutput: true` when the answer does (web only, a keyed call is refused).
7. Tests: PGlite with `__tests__/helpers/capability-fixtures.ts`. Cover the refused role, a second organisation, and what is written. Run `registry-contract.test.ts`, `capability-coverage.repo.test.ts` and `server-action-roles.repo.test.ts`.

Agent and MCP exposure is a separate decision (it adds a live chat tool); start with `surfaces: ["web"]`.
