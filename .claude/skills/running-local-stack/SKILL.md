---
name: running-local-stack
description: Start, stop, restart and debug the OpenTab local dev stack - Docker dev compose (app, worker, postgres, redis, gotenberg, optional MinIO), host `pnpm dev`, DB migrations and psql shell, the job-queue worker, and runtime env-var problems. Use whenever the user says run/start/stop/restart the app or stack, `make dev`, docker compose, ports in use, "app won't start", db:migrate, worker not processing jobs, or a new env var is undefined/missing at runtime or works in one mode but not another, even if they do not name the stack explicitly.
---

# Running the local stack

Two ways to run. Pick one; do not run both at once (both bind port 3000).

This skill is about the stack itself. To check that a change passes, use the checking-changes skill.

For manual QA and E2E testing, see the debugging-opentab skill.

Sign-in in development works from any `http://localhost:<port>` or `http://127.0.0.1:<port>`, so a fallback port is fine. Auth requests use the browser's origin; production uses runtime `APP_URL` for password-reset links and session cookie security.

## A. Docker dev stack (preferred, full stack)

1. First time only: `cp docker/.env.dev.sample docker/.env`. Defaults work as-is. The compose file reads `docker/.env`, so compose fails without it.
2. From repo root: `make dev` (runs the dev Compose stack with `--env-file docker/.env`, foreground).
3. Other targets (see `Makefile`): `make dev-down`, `make dev-build`, `make dev-logs` (app only), `make dev-ps`.
4. Optional MinIO/S3: add `--profile s3` to the compose command and set the `S3_*` vars from `docker/.env.dev.sample`.
5. Services and host ports are defined in `docker/docker-compose.dev.yml`; check there if a port is already in use.
6. `make clean` runs `down -v` on the dev stack: it deletes the dev volumes (DB data). Use only when a reset is intended.

What the app container does on start (`docker/entrypoint.dev.sh`): waits for postgres, creates the DB if missing, runs `db:migrate`, then starts Next via `pnpm --filter @opentab/web dev`. It deliberately bypasses turbo (see the comment in that script). The worker is a separate container (`pnpm --filter @opentab/web worker`). Source is bind-mounted, so code edits hot-reload; dependency or Dockerfile changes need `make dev-build`.

## B. Host `pnpm dev`

- Run `pnpm dev` at repo root: turbo runs `dev` and `worker` in parallel.
- Postgres and redis are not started for you. Start them separately (for example `docker compose -f docker/docker-compose.dev.yml up postgres redis -d`) and point `DATABASE_URL`/`REDIS_URL` at localhost via an env file (see `.env.example`, `apps/web/.env.example`). The sample in `docker/.env.dev.sample` uses container hostnames that do not resolve from the host.
- Apply the migrations to your local dev DB: `pnpm db:migrate`. A dev DB made by the old `db:push` fails: the migrator logs that objects "already exist" and exits. Drop it (`make clean` for the Docker stack) and start again with a rebuilt image (`up --build`).
- Run a second checkout with `PORT=<n> pnpm dev`. Set `NEXT_PUBLIC_APP_URL` to the URL you'll open in the browser so sign-in uses the right origin. Turbo passes `PORT` to the `dev` task only.
- Stop with Ctrl-C, or `pnpm dev:stop` when the process is detached or in another terminal. `pnpm dev:stop` ends only this checkout's `next dev`/`next start` and worker, found by this checkout's path in their command line. It leaves other checkouts and unrelated processes alone, so do not use `pkill -f worker`.
- Unit tests size their worker pool to the machine (half the cores), so they can run next to a dev server. Do not run them while a heavy build (`next build`, a Docker build) is running: PGlite tests are CPU heavy and time out under load.

## Feature flags and demo login

- `NEXT_PUBLIC_FEATURE_AI_CHAT` defaults to `off`. With `on`, the floating AI assistant button and chat panel render. The chat route returns 404 when it is off, and live replies need a model key (`OPENROUTER_API_KEY`) in the environment, never in logs or screenshots. It is a `NEXT_PUBLIC_` value: a production build bakes it in at build time, and `pnpm dev` needs a restart after you change it. Set it in your env file.
- "Try the demo" on /login signs in to a sample-data org without a password when `DEMO_SAMPLE_DATA_ENABLED=true` and `NEXT_PUBLIC_DEMO_SAMPLE_DATA_ENABLED=true` are set. All demo users share one organisation, so cross-organisation checks need a second account (a throwaway `@example.test` sign-up).
- Env vars are documented in `apps/web/.env.example` (host) and `docker/.env.dev.sample` (Docker dev). The demo flags appear only in the Docker sample, commented out.

## Database

- Docker: `make db-migrate` (runs db:migrate inside the app container), `make db-shell` (psql in the postgres container).
- Schema is code (`packages/db/src/schema/`). `pnpm db:generate` writes the migration and `pnpm db:migrate` applies it. For schema changes follow the changing-db-schema skill.

## Debugging checklist

- App not up: `make dev-ps`, then `make dev-logs`. For the worker: `docker compose -f docker/docker-compose.dev.yml logs -f worker`.
- Jobs not running: the worker is a separate process and needs `REDIS_URL`. In `pnpm dev` it starts alongside; in Docker confirm the worker container is up. To add a job, see the adding-background-job skill.
- Stale DB volume or wrong DB name: the entrypoint creates the DB if absent; otherwise `make clean` (destructive) and restart.
- After testing, stop everything: Ctrl-C or `make dev-down` for Docker, and `pnpm dev:stop` for any background `pnpm dev`. Leaving servers running holds ports 3000/5432/6379 and breaks the next run (AGENTS.md requires this).

## Env vars: the silent-drop pitfall

Turbo runs in strict env mode: a server-side env var that is not in `turbo.json` `globalPassThroughEnv` is silently dropped under `pnpm dev` / turbo tasks, while it may appear to work elsewhere. When adding a new env var:

- Always add it to `turbo.json` `globalPassThroughEnv`. `pnpm lint` fails if you don't (`opentab-env/env-in-turbo-passthrough`).
- Add it to the sample env files that apply: `.env.example` (host), `docker/.env.dev.sample` (Docker dev), `docker/.env.sample` (production compose). The samples are not complete today, so do not treat a var's absence there as proof it is unused.

`NEXT_PUBLIC_*` values are inlined at build time by `next build`. Setting them only at container runtime has no effect on the client bundle. In dev (`next dev`) they are read from the environment at start, so restart after changing them.

If a var is undefined at runtime: confirm it is in `docker/.env` (Docker) or your host env file (host), restart the stack (env is read at start), then check the turbo allowlist.

Dev-vs-host quirk: the Docker dev entrypoint bypasses turbo, so a missing allowlist entry will not show up there but will under host `pnpm dev`. Verify new vars under both.

## References

- `AGENTS.md` (commands, validation checklist), `docs/CONVENTIONS.md`, `docs/ARCHITECTURE.md`
