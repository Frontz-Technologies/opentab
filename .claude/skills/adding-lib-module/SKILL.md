---
name: adding-lib-module
description: Create or migrate a module under apps/web/lib/ using the OpenTab deep-module pattern (index.ts public surface, tagged outcomes, Zod-decoded wire data). Use this whenever the user adds a new lib module, adds an index.ts to an existing one, flips a module from warn to strict, or hits ESLint boundaries errors or warnings such as "Cross-module imports must go through the module's index.ts", even if they never say "deep module".
---

# Adding or migrating a lib module

The pattern, layout and rules are documented in `docs/CONVENTIONS.md#module-structure`. Read it first; this skill is the procedure and the traps.

Reference implementation: `apps/web/lib/fx/` (`index.ts`, `types.ts`, `orchestrator.ts`, `registry.ts`, `providers/`, `jobs/`). Tests live in `apps/web/__tests__/fx-*.test.ts`.

## Steps

1. Create `apps/web/lib/<module>/` following the layout in CONVENTIONS. Copy fx's shape, rename, fill in.
2. Write `index.ts` with named re-exports only (`export { x } from "./y"`, `export type { T } from "./z"`). Never `export *`. Group by concern, TSDoc on every public name. Export only what outside code needs.
3. Model outcomes as a discriminated union on `kind` (see `FxResult` / `FxError` in `lib/fx/types.ts`) instead of throwing. If callers want throw semantics, add a thin wrapper like `getFxRateWithFallback`.
4. Decode every external HTTP/JSON response with Zod `safeParse` once, in the adapter (see `lib/fx/providers/frankfurter.ts`). No `as Type` casts on wire data; map decode failures to a `BadResponse`-style variant.
5. Repoint outside imports at `@/lib/<module>`. Find offenders:
   `grep -rn "@/lib/<module>/" apps/web/app apps/web/components apps/web/lib --include="*.ts" --include="*.tsx"`
   Anything left (other than the module's own files and tests) needs either a promoted export in `index.ts` or a different import.
6. Add the module name to `STRICT_LIB_MODULES` in `apps/web/eslint.config.mjs` once it has an `index.ts` and no boundary violations. Do this in the same diff as the migration. Put a new module in `apps/web/lib-layers.cjs` (`docs/CONVENTIONS.md#module-order`); lint and a test refuse it otherwise.
7. Add at least one happy-path and one error-path test in `apps/web/__tests__/<module>-*.test.ts`.
8. Run `pnpm check` from the repo root. It runs `turbo run check`; in `apps/web` that is lint, `tsc --noEmit`, then tests.

## Pitfalls

- Boundary rule is `warn` for every `lib/*` module and `error` only for strict-list modules, so a clean-looking local lint can still hide warnings. Read the full lint output.
- The module's own imports of other modules are checked too: a module cannot go on the strict list while it imports sub-paths of unmigrated modules. Migrate or reshape those imports first (the comment above `STRICT_LIB_MODULES` explains this).
- Tests under `apps/web/__tests__/` may import internals; production code may not. If production code needs something deeper, promote it to `index.ts` rather than loosening the ESLint rule.
- The `--max-warnings` value in the `lint` script of `apps/web/package.json` is a ratchet. After removing warnings, lower it to the new warning count. Never raise it to get a PR green; fix the new warning instead.
