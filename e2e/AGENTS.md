# e2e/ (Playwright)

Specs are named like `01-auth.spec.ts`. Shared code: `fixtures.ts`, `helpers.ts`, `hydration.ts`, `seed.ts`. Skill: `writing-e2e-tests`.

- Import `test` and `expect` from `./fixtures`, not `@playwright/test`. Ask for `account`: a new user and org per test, so a retry never meets old rows.
- Load pages with `gotoReady` / `reloadReady` (or `goReady` / `reloadHydrated`). A fill before hydration is lost, and `page.goto` / `page.reload` are lint errors. The one exception is `gotoNoScript(page, path)`, for a page that runs no scripts.
- Never branch on the real date (`new Date()`, `Date.now()`) in a spec. Use fixed dates in data and URLs (`?period=`); `page.clock` moves only the browser clock, not the server's.
- New auth-gated route: add it to `WARMUP_ROUTES` in `global-setup.ts`.
