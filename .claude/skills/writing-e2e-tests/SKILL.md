---
name: writing-e2e-tests
description: Writes and debugs Playwright e2e specs for OpenTab (the e2e/ folder, `pnpm e2e`). Use whenever a feature PR needs its happy-path e2e spec, when adding or editing any e2e/*.spec.ts, when an e2e test is flaky, times out, or fails on login/auth, or when the user mentions Playwright, e2e, end-to-end, global-setup, or test helpers. Covers spec naming, shared login helpers, selectors for shadcn controls, the built-app web server, and how to run the suite.
---

# Writing e2e tests

Every user-visible feature PR ships a happy-path Playwright spec. Do not defer it to a follow-up or the tester agent. Rule: `docs/CONVENTIONS.md` ("Happy-Path e2e Per Feature PR"). Background notes: `docs/ARCHITECTURE.md` ("E2E notes").

## Before writing

1. Read `playwright.config.ts`, `e2e/helpers.ts`, `e2e/global-setup.ts`. Trust them over docs.
2. Open one existing spec close to your feature (same page type) and copy its structure.

## Spec rules

- Put the file in `e2e/` named `NN-feature-name.spec.ts`: highest existing number + 1, kebab-case.
- Import `test` and `expect` from `./fixtures`, not `@playwright/test` (`pnpm lint:e2e` fails otherwise). Other helpers (`createContact`, `pickClient`, ...) stay in `./helpers`.
- Ask for the `account` fixture: every test gets a new user and organisation, made by one sign-up API call, and the page is signed in. Never share a user between specs or runs (no `registerTestUser`, no user derived from the run id): a retry or `--repeat-each` would meet the first attempt's rows. A second user (cross-organisation checks) comes from `makeAccount()`, which returns `{ account, page }` in its own browser context.
- A serial group whose tests build on each other (one page kept across tests) signs up one new user in `beforeAll` with `signUp(page)` from `./fixtures`, and loads pages with `goReady(page, path)`. A retry or repeat reruns the whole group, so it gets a new user. Navigate once (`goReady(page, "/dashboard")`) before `addCookies` with `page.url()`: sign-up does not open a page.
- Load pages with `gotoReady(path)` (and `reloadReady()`; `goReady(page, path)` and `reloadHydrated(page)` where you keep one page). `page.goto` and `page.reload` are lint errors in `e2e/`.
- These helpers wait for the `data-hydrated` attribute on `<html>` and for React to take over every form control and button (`e2e/hydration.ts`), also under a `loading.tsx` or Suspense boundary. A fill before hydration is lost, so never retry fills or clear-then-fill.
- A page that runs no scripts (the share link page) uses `gotoNoScript(page, path)`.
- Every test's browser contexts send their own `x-forwarded-for` (set in `fixtures.ts` from `testAddress()`, a random `10.x.x.x` address), so the per-address limits on sign-up, sign-in and change-password are never shared between tests. A context that sets its own `extraHTTPHeaders` replaces them: add `"x-forwarded-for": testAddress()` there, or import `testAddress` from `./fixtures` for a raw `request` call. Do not touch `helpers.ts` or `fixtures.ts` in a PR that is not about them: CI repeats every spec that imports a changed file three times. Never put `retries` in a spec's `describe.configure`: it overrides `--retries=0` in the repeat step.
- CI runs the specs a pull request changes three times with no retries (`--only-changed --repeat-each=3 --retries=0`), so a spec that passes only on a retry fails the check. A spec you edit must be repeat-safe, which means it must use the fixtures. Run it the same way before you push: `pnpm e2e e2e/NN-name.spec.ts --project=chromium --repeat-each=3 --retries=0`.
- Route mocks: end a test that mocks routes with `page.unrouteAll({ behavior: "wait" })`, so a request still running does not hit a missing handler.
- The suite is serial (`workers: 1`, `fullyParallel: false`) and specs share a database. Each test has its own organisation, so its data is its own, but the database itself is shared and not clean.
- A cross-organisation check needs a second user in another organisation: use `makeAccount()`. Demo-login users all share one organisation.
- Locally both projects, `chromium` and `mobile-chromium` (Pixel 5), run every spec, so assert things visible at phone width. CI runs `chromium` only.
- The default timeout is 60 s. Do not paper over slowness with huge per-step timeouts; find the cold route (see below).

## Selectors and assertions

- Drive shadcn controls (combobox, option, date picker, checkbox) by role and accessible name: `getByRole("option", { name: ... })`. Grep `e2e/` for `getByRole("option"` to find examples. Why: these are not native inputs, so `selectOption` and CSS selectors break.
- Native `<select name="...">` elements still use `locator('select[name="type"]').selectOption(...)`.
- Next.js adds a route announcer with `role="alert"`, so a bare `getByRole("alert")` hits two elements and fails strict mode. Scope it: `page.getByRole("alert").filter({ hasText: /\S/ })` (see the auth spec in `e2e/`).
- After auth, assert the URL: `await expect(page).toHaveURL(/dashboard/)`. Do not assert a heading; the dashboard greeting is time-based.
- Specs never branch on the real date: pin the clock with `page.clock`, or assert text that holds in any year (`page.clock` does not reach the server). Tax rules change every year, and a check on the real year fails on 1 January. Lint flags direct comparisons of today's year or month with a number.
- Keep assertions on user-visible text through i18n strings in `apps/web/messages/en.json`; do not hardcode copy you have not checked there.

## New auth-gated routes

Add the route to `WARMUP_ROUTES` in `e2e/global-setup.ts` as `{ method: "GET", path: "/your-route" }`, so global setup hits it once before the tests. Unauthenticated warmup GETs redirect to `/login`, which is fine.

## Web server and env

- Outside CI, Playwright builds and starts the web app on port 3200 with its own `opentab_e2e` database. It writes build output to `.next-e2e` in the web package, so `pnpm dev` can keep using `.next` on port 3000. If port 3200 already serves another app, Playwright refuses to reuse it. With `CI` set, Playwright uses the server and database started by the workflow.
- `.github/workflows/e2e.yml` (job "Playwright e2e") runs on every pull request to `main`, `develop` and `feature/**` branches, and is a required check on `main`. It starts Postgres, Redis and Gotenberg as services, builds and starts the app, then runs `pnpm e2e` with `CI` set, chromium project only. A spec that needs a phone layout in CI sets its own viewport with `test.use({ viewport: ... })`.
- `NEXT_PUBLIC_*` values are baked in at build time. If your feature needs a new one, add it to the webServer `env` in `playwright.config.ts` (it applies to the build and the start). A server already running with an old build will not see your change: stop it so Playwright rebuilds.
- Other server env your feature needs must also be added to that inline env.

## Running

1. Start Postgres and Redis (the config expects `localhost:5432` and `localhost:6379`): `docker compose -f docker/docker-compose.dev.yml up -d postgres redis`. A dev stack on port 3000 does not interfere.
2. Nothing to push by hand: `e2e/global-setup.ts` creates `opentab_e2e` if missing and pushes the schema to it before every run.
3. From the repo root: `pnpm e2e` (all specs, both projects). Narrow with `pnpm e2e e2e/NN-name.spec.ts --project=chromium`. `pnpm e2e:ui` opens the UI runner.
4. Stop any server you launched when done (frees port 3200).
5. Before pushing a spec change, run `pnpm e2e:typecheck`. It type-checks `e2e/` and `playwright.config.ts` with `tsc` and needs no browser, so it also works on machines that cannot run Playwright. The PR check runs it too.
   The e2e build turns on `NEXT_PUBLIC_FEATURE_AI_CHAT=on` (both commands in `playwright.config.ts` and `e2e.yml`), so the floating AI assistant button renders in every spec. If a click near the bottom right misses, the button may be covering the target.

## Flaky or failing

- Timeout in `beforeAll` or on first navigation: check the route is in `WARMUP_ROUTES`.
- Works on desktop, fails on `mobile-chromium`: a label or control is hidden at narrow width; assert on what the phone layout shows.
- Strict-mode violation on a locator: scope or filter it, as with the alert above.
- `retries` is 0 locally and 1 in CI; do not rely on retries to hide a real race.
- Run a new spec on its own once (`pnpm e2e e2e/NN-name.spec.ts --project=chromium`). A spec that only passes after another spec created the user or data is broken: ask for the `account` fixture. Then run it again with `--repeat-each=3 --retries=0`.
