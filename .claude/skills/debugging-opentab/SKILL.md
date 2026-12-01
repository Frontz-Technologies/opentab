---
name: debugging-opentab
description: Runs an isolated QA session of the current checkout (fresh database, free port, its own logs) with pnpm qa, to reproduce bugs, check a change in the running app, take screenshots, read server and worker logs, or run e2e against a branch. Use when testing or verifying a change in the app, investigating a bug, capturing evidence for a pull request, or running e2e on a clean database.
---

# Debugging OpenTab

`pnpm qa` (`scripts/qa.mjs`) runs the current checkout in a throwaway session: its own database, a free port and its own log folder. It never touches `.env.local`, other databases, or processes it didn't start.

## Start a session

```
pnpm qa start --name nav-fix
pnpm qa start --prod --flag NEXT_PUBLIC_FEATURE_AI_CHAT=on
```

- It reads `apps/web/.env.local` (needs `DATABASE_URL` and `REDIS_URL`; Postgres and Redis must be running, see the running-local-stack skill).
- It creates a database `opentab_qa_<session>`, pushes the schema, picks the first free port from 3001 (3000 stays free for your own `pnpm dev`), starts the app and the worker, and waits for `/api/healthz`. `--prod` builds and runs `next start` instead of `next dev`.
- Dev mode is ready in under a minute, but each route compiles on its first visit (30 s or more), so give the first page load a long timeout. `--prod` builds first and takes a few minutes.
- It prints the URL and the session folder, `work-tmp/qa/<id>/` (gitignored): `app.log`, `worker.log`, `db-push.log`, `build.log`, `state.json` and `screenshots/`.
- `--url <origin>` sets `NEXT_PUBLIC_APP_URL`. Auth checks the request origin against it, so set it to the address the browser really uses, for example a tunnel. With `--prod` it is baked into the build.
- `--flag KEY=VALUE` passes env overrides. Demo login: `--flag DEMO_SAMPLE_DATA_ENABLED=true --flag NEXT_PUBLIC_DEMO_SAMPLE_DATA_ENABLED=true`, then "Try the demo" on /login, no password.

## Investigate

- Read `pnpm qa logs --errors` first for server and worker errors.
- Check browser console errors with Playwright. Keep screenshots and throwaway scripts in the session folder.
- Reproduce the bug before fixing it. For a UI change, capture before (on the default branch) and after.

## Beyond the happy path

Walk this list for a change before you call it verified. Skip an item only when it can't apply, and say so.

- Input: empty, invalid, too large and boundary values (zero, maximum length, first and last allowed).
- Roles: repeat the action as the other roles, not only the owner.
- Cross-org: with a second org's data present, check the page and action never show or change it.
- Both themes (dark and light) and a mobile width such as 375 px.
- Locales `el` and `es`, not only `en`: no missing keys, no overflow from longer text.
- After every write, read the stored result from the session database (`db` in `state.json`) with `docker exec opentab-dev-postgres sh -c 'psql -U "$POSTGRES_USER" -d <db>'`, or in a test. A success message proves nothing.
- `pnpm qa logs --errors` shows no new server or worker errors, and the browser console is clean.
- One screenshot per acceptance criterion, saved in the session's `screenshots/` folder.
- Before anything goes into a PR, check screenshots and logs for emails, hostnames, IPs and tokens.

## E2E on a clean database

Start a `--prod` session, then `pnpm qa e2e e2e/NN-name.spec.ts` (chromium, `CI=1`, against the session URL). Run a new spec alone once, not only in the full suite. The run tees its output to `work-tmp/qa/<id>/e2e.log` and writes the exit code to `work-tmp/qa/<id>/e2e-exit` when it ends, so for a long run over SSH start it in the background and poll that one file: no file means still running, `0` means passed.

The mobile nav spec needs the session started with `--flag NEXT_PUBLIC_FEATURE_AI_CHAT=on`, as CI does. Without it those tests time out (one run took 33 minutes instead of 5).

## Other commands

`pnpm qa status` lists sessions. `pnpm qa stop` stops the latest session (`--id <id>` or `--all` for others) and drops its database unless `--keep-db`. The folder stays as evidence. `pnpm qa clean` removes folders of stopped sessions.

If `start` fails, it stops what it started and prints the end of the relevant log. Fix the cause, then `pnpm qa clean` and start again.

## Rules

- Always `pnpm qa stop` when done. Otherwise the processes and the database stay.
- Don't run unit tests (`pnpm check`) while a session runs on the same machine: PGlite tests time out.
- One session per checkout: sessions share the app's Next.js build folder, and `--prod` replaces the build output. Use separate git worktrees for parallel runs; each gets its own port and database.
- Never post logs or screenshots that show hostnames, IPs, emails or tokens.

## Related

- running-local-stack: Postgres, Redis, env vars.
- checking-changes: format, lint, typecheck, unit tests.
- writing-e2e-tests: writing and structuring specs.
