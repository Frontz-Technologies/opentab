---
name: debugging-opentab
description: Reproduce bugs, verify changes in the running app, run E2E tests, and collect evidence for a pull request.
---

# Debugging OpenTab

## Run the app

- Start Postgres and Redis as described in the running-local-stack skill, then run `pnpm dev` from the repo root. Wait for `/api/healthz` before testing. The first visit to a route can take longer while Next.js compiles it.
- If manual testing will change data, create a disposable local database. Set `DATABASE_URL` to that database for both `pnpm db:migrate` and `pnpm dev`. Check the target before migrating.
- Set `NEXT_PUBLIC_APP_URL` to the URL you'll open if you use a tunnel or another port. Set feature flags in the process environment or local env file before starting.
- Stop the server with Ctrl-C when finished.

## Investigate

- Check the server and worker output where `pnpm dev` is running and open the browser console to check for client errors.
- Keep screenshots and troubleshooting notes in the ignored `work-tmp/` directory. Share only the evidence needed to prove the result.
- Reproduce the bug before fixing it. For a UI change, capture before (on the default branch) and after.

## Beyond the happy path

Walk this list for a change before you call it verified. Skip an item only when it can't apply, and say so.

- Input: empty, invalid, too large and boundary values (zero, maximum length, first and last allowed).
- Roles: repeat the action as the other roles, not only the owner.
- Cross-org: with a second org's data present, check the page and action never show or change it. "Try the demo" users all share one organisation, so sign up a throwaway `@example.test` user for the second one.
- Both themes (dark and light) and a mobile width such as 375 px.
- Locales `el` and `es`, not only `en`: no missing keys, no overflow from longer text.
- After every write, verify the stored result in the test database. A success message alone is not enough.
- Confirm there are no new server, worker, or browser console errors.
- Capture one screenshot per visual acceptance criterion.
- Before anything goes into a PR, check screenshots and logs for emails, hostnames, IPs and tokens.

## Feature and data limits

- The AI chat route returns 404 unless `FEATURE_AI_CHAT=on` was set before the server started. Live AI checks also need a model key (`OPENROUTER_API_KEY`) from the environment. Never print it or let it appear in logs or screenshots.
- The demo organisation is Greek. Its myDATA e-invoicing UI (invoice list column, status card, Retry and Cancel) only shows once the integration has credentials and `EINVOICING_DIRECT_SUBMISSION=on` is set, so set it and save throwaway sandbox credentials in Settings > Integrations first. Never press a send, Retry or Cancel button: they reach the tax system.
- The demo data has no confirmed or failed e-invoicing submission. To check those states, insert rows on a disposable DB (statuses are in `COUNTRY_INTEGRATION_SUBMISSION_STATUS`, `packages/db/src/schema/country-integrations.ts`; 3 is confirmed, 4 is failed):

  ```sql
  INSERT INTO country_integration_submission
    (org_id, country_code, kind, invoice_id, status, external_id, error_code, error_message, attempt_count, submitted_at)
  VALUES
    ('<org-id>', 'GR', 'mydata', '<confirmed-invoice-id>', 3, '<mark>', NULL, NULL, 1, now()),
    ('<org-id>', 'GR', 'mydata', '<failed-invoice-id>', 4, NULL, 'ERR', 'Sandbox failure', 1, now());
  ```

## Evidence for a PR

Never commit evidence to a branch. Screenshots and videos go into the PR description as attachments (`gh pr create --attach` or `gh pr edit --attach`). Text output (logs, command output) goes inline in `<details>` blocks.

## Run E2E tests

Run `pnpm e2e <spec> --project chromium` from the repo root. Run new specs on their own as well as in the suite. Local Playwright starts its own server and uses a separate build directory and database, so `pnpm dev` can stay running. The E2E database persists between runs; a new run does not have an empty database.

Stop dev servers and builds before running the unit suite on the same machine.

## Related

- running-local-stack: Postgres, Redis, env vars.
- checking-changes: format, lint, typecheck, unit tests.
- writing-e2e-tests: writing and structuring specs.
