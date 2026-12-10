# e2e/ (Playwright)

Specs are `NN-name.spec.ts`. Shared code: `fixtures.ts`, `helpers.ts`, `hydration.ts`, `seed.ts`. Skill: `writing-e2e-tests`.

- Import `test` and `expect` from `./fixtures`, not `@playwright/test`. Ask for `account`: a new user and org per test, so a retry never meets old rows.
- Load pages with `gotoReady` / `reloadReady` (or `goReady` / `reloadHydrated`). A fill before hydration is lost, and `page.goto` / `page.reload` are lint errors.
- Never branch on the real date (`new Date()`, `Date.now()`) in a spec. Pin the clock (`page.clock`), or a test that passes today fails next month.
- Each context sends its own `x-forwarded-for` (`testAddress()`), so rate limits are not shared between tests.
- Do not edit `fixtures.ts` or `helpers.ts` in an unrelated PR: CI repeats every spec that imports a changed file 3 times.
- CI runs changed specs with `--repeat-each=3 --retries=0`. Run the same before you push, and never set `retries` in a spec.
- New auth-gated route: add it to `WARMUP_ROUTES` in `global-setup.ts`.
- Run `pnpm e2e:typecheck` before you push. Stop any server on port 3200 when done.
