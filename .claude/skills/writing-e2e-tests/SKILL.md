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
- Import from `./helpers`: `TEST_USER`, `registerTestUser`, `loginTestUser`, `ensureLoggedIn`.
- Log in through the helpers, not the login form. `registerTestUser` signs up (an "already exists" response is tolerated) then logs in. `loginTestUser` posts to `/api/auth/sign-in/email` and lands on `/dashboard`.
- Use one user for the whole run. The email derives from `OPENTAB_E2E_RUN_ID`, which `playwright.config.ts` sets once per invocation. Never generate your own run id or email in a spec: specs would stop sharing the user.
- The suite is serial (`workers: 1`, `fullyParallel: false`) and specs share a database. Make your test data unique per spec, and do not assume a clean database.
- Locally both projects, `chromium` and `mobile-chromium` (Pixel 5), run every spec, so assert things visible at phone width. CI runs `chromium` only.
- The default timeout is 60 s. Do not paper over slowness with huge per-step timeouts; find the cold route (see below).

## Selectors and assertions

- Drive shadcn controls (combobox, option, date picker, checkbox) by role and accessible name: `getByRole("option", { name: ... })`. Grep `e2e/` for `getByRole("option"` to find examples. Why: these are not native inputs, so `selectOption` and CSS selectors break.
- Native `<select name="...">` elements still use `locator('select[name="type"]').selectOption(...)`.
- Next.js adds a route announcer with `role="alert"`, so a bare `getByRole("alert")` hits two elements and fails strict mode. Scope it: `page.getByRole("alert").filter({ hasText: /\S/ })` (see the auth spec in `e2e/`).
- After auth, assert the URL: `await expect(page).toHaveURL(/dashboard/)`. Do not assert a heading; the dashboard greeting is time-based.
- Settings pages render their content twice (a desktop and a mobile copy), so scope locators with `:visible` there, as `e2e/30-form-fields.spec.ts` does.
- Code inside `page.evaluate` runs in the browser: `document.querySelectorAll` takes plain CSS only, and Playwright selectors such as `:has-text` throw.
- Before reading computed styles, turn off CSS transitions (see spec 30), or you read a value mid-animation. Take expected values from the Tailwind class in the code, not from memory.
- Keep assertions on user-visible text through i18n strings in `apps/web/messages/en.json`; do not hardcode copy you have not checked there.

## New auth-gated routes

Add the route to `WARMUP_ROUTES` in `e2e/global-setup.ts` as `{ method: "GET", path: "/your-route" }`, so global setup hits it once before the tests. Unauthenticated warmup GETs redirect to `/login`, which is fine.

## Web server and env

- Outside CI, Playwright runs `pnpm --filter @opentab/web build` then `start` (a production build, not `next dev`) with env set inline in `playwright.config.ts`, and reuses a server already on `http://localhost:3000`. With `CI` set it starts no server and expects one running.
- `.github/workflows/e2e.yml` (job "Playwright e2e") runs on every pull request to `main`, `develop` and `feature/**` branches, and is a required check on `main`. It starts Postgres, Redis and Gotenberg as services, builds and starts the app, then runs `pnpm e2e` with `CI` set, chromium project only. A spec that needs a phone layout in CI sets its own viewport with `test.use({ viewport: ... })`.
- `NEXT_PUBLIC_*` values are baked in at build time. If your feature needs a new one, add it to both the build and the start command in `playwright.config.ts`. A server already running with an old build will not see your change: stop it so Playwright rebuilds.
- Other server env your feature needs must also be added to that inline env.

## Running

1. Start only Postgres and Redis (the config expects `localhost:5432` and `localhost:6379`): `docker compose -f docker/docker-compose.dev.yml up -d postgres redis`. Do not start the full dev stack: its app container takes port 3000, which Playwright would reuse instead of the build it makes.
2. Push the schema to that local DB if it changed: `pnpm db:push`.
3. From the repo root: `pnpm e2e` (all specs, both projects). Narrow with `pnpm e2e e2e/NN-name.spec.ts --project=chromium`. `pnpm e2e:ui` opens the UI runner.
4. Stop any dev or start server you launched when done (frees port 3000).

The e2e build turns on `NEXT_PUBLIC_FEATURE_AI_CHAT=on` (both commands in `playwright.config.ts` and `e2e.yml`), so the floating AI assistant button renders in every spec. If a click near the bottom right misses, the button may be covering the target.

## Flaky or failing

- Timeout in `beforeAll` or on first navigation: check the route is in `WARMUP_ROUTES`.
- Works on desktop, fails on `mobile-chromium`: a label or control is hidden at narrow width; assert on what the phone layout shows.
- Strict-mode violation on a locator: scope or filter it, as with the alert above.
- `retries` is 0 locally and 1 in CI; do not rely on retries to hide a real race.
- Run a new spec on its own once (`pnpm e2e e2e/NN-name.spec.ts --project=chromium`). A spec that only passes after another spec created the user or data is broken: use the register-or-login `beforeAll` from `e2e/02-contacts.spec.ts`.
