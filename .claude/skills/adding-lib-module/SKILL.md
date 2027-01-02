---
name: adding-lib-module
description: Create or change a module under apps/web/lib/ using the OpenTab deep-module pattern (index.ts public surface, tagged outcomes, Zod-decoded wire data). Use this whenever the user adds a new lib module, adds an index.ts to an existing one, or hits ESLint boundaries errors such as "Cross-module imports must go through the module's index.ts", even if they never say "deep module".
---

# Adding a lib module

The pattern, layout and rules are documented in `docs/CONVENTIONS.md#module-structure`. Read it first; this skill is the procedure and the traps.

Reference implementation: `apps/web/lib/fx/` (`index.ts`, `types.ts`, `orchestrator.ts`, `registry.ts`, `providers/`, `jobs/`). Tests live in `apps/web/__tests__/fx-*.test.ts`.

## Steps

1. Create `apps/web/lib/<module>/` following the layout in CONVENTIONS. Copy fx's shape, rename, fill in.
2. Write `index.ts` with named re-exports only (`export { x } from "./y"`, `export type { T } from "./z"`). Never `export *`. Group by concern, TSDoc on every public name. Export only what outside code needs.
3. Model outcomes as a discriminated union on `kind` (see `FxResult` / `FxError` in `lib/fx/types.ts`) instead of throwing. If callers want throw semantics, add a thin wrapper like `getFxRateWithFallback`.
4. Decode every external HTTP/JSON response with Zod `safeParse` once, in the adapter (see `lib/fx/providers/frankfurter.ts`). No `as Type` casts on wire data; map decode failures to a `BadResponse`-style variant.
5. Import it from outside only as `@/lib/<module>` (or `@/lib/<module>/client`). Lint refuses a deeper path.
6. Put a new module in `apps/web/lib-layers.cjs` (`docs/CONVENTIONS.md#module-order`); a test refuses an unlisted module.
7. Add at least one happy-path and one error-path test in `apps/web/__tests__/<module>-*.test.ts`.
8. Run `pnpm check` from the repo root. It runs `turbo run check`; in `apps/web` that is lint, `tsc --noEmit`, then tests.

## Pitfalls

- A file of the module that the index re-exports must not import that same index: it makes a cycle. Import the file it needs.
- Tests under `apps/web/__tests__/` may import internals; production code may not. If production code needs something deeper, promote it to `index.ts` rather than loosening the ESLint rule.
- The `--max-warnings` value in the `lint` script of `apps/web/package.json` is a ratchet. After removing warnings, lower it to the new warning count. Never raise it to get a PR green; fix the new warning instead.
