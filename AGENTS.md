# AGENTS.md

AI agent guide for the OpenTab repository.

---

## Behavioral Guidelines

### 1. Think Before Coding

- State assumptions explicitly. If uncertain, ask.
- If multiple approaches exist, present them — don't pick silently.
- If a simpler approach exists, say so.

### 2. Simplicity First

- No features beyond what was asked.
- No abstractions for single-use code.
- No error handling for impossible scenarios.
- If 200 lines could be 50, rewrite it.

### 3. Surgical Changes

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated issues, mention them — don't fix them.
- For work in `apps/web/lib/<module>/`: follow the deep-module pattern documented in [`docs/CONVENTIONS.md#module-structure`](docs/CONVENTIONS.md#module-structure). Cross-module imports go through `index.ts` only; ESLint enforces this for modules on the strict-list (errors) and warns for the rest.

### 4. Goal-Driven Execution

- Transform tasks into verifiable goals.
- For multi-step tasks, state a brief plan with verification steps.
- Unverified work is incomplete work.

### 5. Output Precision

- Lead with findings, not process descriptions.
- Include absolute file paths — never relative.
- Always stop dev servers after testing to free ports.

---

## Overview

- **Framework**: Next.js 15 App Router (`apps/web/`)
- **Database**: PostgreSQL 16 + Drizzle ORM (`packages/db/`)
- **Auth**: Better Auth (email/password, self-hosted)
- **UI**: shadcn/ui + Tailwind CSS v4
- **Test DB**: PGlite (in-process PostgreSQL)
- **Monorepo**: Turborepo + pnpm workspaces

## Code Layout

```
apps/web/
├── app/
│   ├── (auth)/         # Public auth pages (login, register, forgot/reset)
│   ├── (app)/          # Authenticated pages
│   │   ├── contacts/   # Contact CRUD + VAT lookup
│   │   ├── products/   # Product/service CRUD
│   │   ├── invoices/   # Invoice CRUD + country e-invoicing submission
│   │   ├── quotes/     # Estimate CRUD + conversion
│   │   ├── recurring/  # Recurring invoice management
│   │   ├── recurring-expenses/ # Recurring expense management
│   │   ├── reports/    # Reports overview, P&L, VAT, tax projection
│   │   ├── settings/   # Company settings, country integrations + credentials
│   │   └── dashboard/  # Dashboard with KPIs
│   └── api/            # Auth handler, PDF route
├── components/
│   ├── ui/             # shadcn components
│   ├── layout/         # Sidebar, page header, mobile nav, user menu
│   ├── invoicing/      # Line items builder, PDF template
│   ├── onboarding/     # Quick Setup widget
│   └── reports/        # KPI cards, charts, period selector, tax tables
├── lib/
│   ├── country/        # Country providers: tax rules + e-invoicing integrations per country (e.g. providers/gr/integrations/mydata/)
│   ├── expenses/       # AI extraction, category seeding, duplicate detection
│   ├── invoicing/      # Calculations, numbering, PDF, email
│   ├── reports/        # Aggregation queries, cache, tax, insights, export
│   └── ...             # Auth, DB, session, utils
├── hooks/              # Client-side hooks
└── messages/           # i18n translation files

packages/db/
├── src/schema/         # Drizzle table definitions
├── src/test-utils.ts   # PGlite test helpers
└── src/seed.ts         # Development seed data

e2e/                    # Playwright end-to-end tests (specs, fixtures.ts, helpers.ts shared utilities)
```

## Commands

| Task             | Command                                                                                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start everything | `docker compose -f docker/docker-compose.dev.yml up`                                                                                                                                                                                                                                 |
| Dev server only  | `pnpm dev` (turbo: web + job worker; needs Postgres and Redis running separately)                                                                                                                                                                                                    |
| Build            | `pnpm build`                                                                                                                                                                                                                                                                         |
| Unit tests       | `pnpm test`                                                                                                                                                                                                                                                                          |
| E2E tests        | `pnpm e2e` (locally Playwright builds and starts the app itself; needs Postgres + Redis)                                                                                                                                                                                             |
| Format           | `pnpm format`                                                                                                                                                                                                                                                                        |
| Lint             | `pnpm lint`                                                                                                                                                                                                                                                                          |
| DB schema sync   | `pnpm db:push` — applies the Drizzle schema to your local dev DB only (dev entrypoint, e2e setup). Never run it against a shared or production DB.                                                                                                                                   |
| DB migration     | `pnpm db:generate` after a schema change — commit the generated SQL in `packages/db/migrations/`. Deploys (compose `db-sync`, e2e CI) apply them with `pnpm db:migrate`. New files are named with a timestamp; CI runs `pnpm --filter @opentab/db db:check` for clashing migrations. |

---

## Documentation References

| Topic                                           | File                                   |
| ----------------------------------------------- | -------------------------------------- |
| Design system (colours, typography, components) | `docs/DESIGN.md`                       |
| System architecture and data flow               | `docs/ARCHITECTURE.md`                 |
| Code conventions and patterns                   | `docs/CONVENTIONS.md`                  |
| Module structure (deep-module pattern)          | `docs/CONVENTIONS.md#module-structure` |
| Report queries and aggregation                  | `apps/web/lib/reports/`                |
| Country provider architecture                   | `apps/web/lib/country/`                |

---

## Project skills

Task playbooks live in `.claude/skills/<name>/SKILL.md` and load automatically by description — invoke by name if one does not trigger. How to write or edit one: `.claude/skills/AGENTS.md`.

- `running-local-stack` — start/stop/debug the dev stack, DB, worker, env vars. `.claude/skills/running-local-stack/SKILL.md`
- `checking-changes` — format, lint, typecheck and unit tests before a commit or PR. `.claude/skills/checking-changes/SKILL.md`
- `debugging-opentab` — manual QA, logs, screenshots, and e2e. `.claude/skills/debugging-opentab/SKILL.md`
- `adding-background-job` — BullMQ job: queue, processor, worker registration, enqueue, retries, tests. `.claude/skills/adding-background-job/SKILL.md`
- `reviewing-readability` — comments, JSDoc and names in changed code; findings with rewrites, no edits. `.claude/skills/reviewing-readability/SKILL.md`
- `applying-design-system` — styling, theming, tokens, icons. `.claude/skills/applying-design-system/SKILL.md`
- `adding-ui-component` — add or customise a shadcn/ui component. `.claude/skills/adding-ui-component/SKILL.md`
- `adding-i18n-strings` — any user-facing string (next-intl). `.claude/skills/adding-i18n-strings/SKILL.md`
- `writing-e2e-tests` — Playwright specs for user-visible features. `.claude/skills/writing-e2e-tests/SKILL.md`
- `writing-unit-tests` — Vitest unit and integration tests, PGlite, cross-org isolation, mocks, coverage. `.claude/skills/writing-unit-tests/SKILL.md`
- `changing-db-schema` — tables/columns, PGlite test DDL, migrations. `.claude/skills/changing-db-schema/SKILL.md`
- `adding-feature-page` — new page, server actions, reports. `.claude/skills/adding-feature-page/SKILL.md`
- `adding-lib-module` — new `apps/web/lib/<module>/` deep module. `.claude/skills/adding-lib-module/SKILL.md`

Review agent: `.claude/agents/reviewing-changes.md` reviews a branch against main (bugs, conventions, tests, readability) and reports findings without editing. Run it after implementing, before QA or a pull request.

---

## Key Architecture Decisions

- **One org per user** — org context from session, no slug in URLs
- **Better Auth as library** — runs inside the app, not an external service
- **Dual theme** — Dark (default) + Light, see `docs/DESIGN.md` section "Dual Theme Architecture"
- **Server components by default** — `"use client"` only when needed
- **Shared DB instance** — single connection pool via `apps/web/lib/db.ts`
- **EU-only cloud infrastructure** — Hetzner (Germany), no US services

## Conventions

- Conventional Commits: `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`
- Small PRs and short descriptions: `docs/CONVENTIONS.md#git-workflow`
- File naming: kebab-case (`user-menu.tsx`), PascalCase components (`UserMenu`)
- All user-facing strings through next-intl
- Zod validation on all server action inputs
- Entity Zod schemas live in `apps/web/lib/entities/<name>.ts` (one file per CRUD entity, exports `create*Schema` / `update*Schema` + inferred types); actions and forms import from there
- See `docs/CONVENTIONS.md` for full details

---

## Migrations in progress

Older code in the repo still uses patterns we are moving away from. Agents copy nearby code, so when you touch or add code, follow the target pattern below, not the legacy code next to it. Do not start a bulk migration as a side effect of an unrelated task.

| Legacy pattern (don't copy)                                                                | Do this instead                                                                                                                                                                                                                                      | Enforced by                                                                                             |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Lib module without an `index.ts`, imported by deep path (e.g. `@/lib/reports/queries`)     | Import through the module's `index.ts`. New modules follow the deep-module pattern in `docs/CONVENTIONS.md#module-structure` and copy `apps/web/lib/fx/`                                                                                             | `boundaries/dependencies` ESLint rule (error for modules in `STRICT_LIB_MODULES`, warning for the rest) |
| Zod schemas declared inline in a server action file                                        | One file per entity in `apps/web/lib/entities/<name>.ts`, exported as `create*Schema` / `update*Schema`. Actions and forms import it                                                                                                                 | Review                                                                                                  |
| Hardcoded English in server action results (`error: "Not found"`) or JSX                   | Strings through next-intl (`adding-i18n-strings` skill). Actions return a message key or code that the UI translates                                                                                                                                 | Review                                                                                                  |
| `btn-gradient` buttons in six legacy settings and entity forms                             | Design-system `Button` variants (`applying-design-system` skill)                                                                                                                                                                                     | `opentab-design/no-hardcoded-colors`, with a shrink-only exemption list in `apps/web/eslint.config.mjs` |
| Very large files (some forms and `actions.ts` files are over 600 lines)                    | Keep new files small. Split an action file by operation when you add to it                                                                                                                                                                           | Review                                                                                                  |
| Money formatted with ad hoc `Intl.NumberFormat` or local `formatEur` helpers               | One shared formatter from `@/lib/currency` (add it there if missing)                                                                                                                                                                                 | Review                                                                                                  |
| e2e specs that import `test` from `@playwright/test` and share one user per run (38 specs) | `import { test, expect } from "./fixtures"`: a new account per test (or `signUp` in a serial group's `beforeAll`) and `gotoReady` / `goReady` (`writing-e2e-tests` skill). Delete the spec from the list in `e2e/eslint.config.mjs` when you move it | `pnpm lint:e2e` (exemption list only shrinks)                                                           |

When you finish migrating something, remove its row, or tighten the rule that enforces it (for example add the module to `STRICT_LIB_MODULES`).

---

## Validation Checklist

Before completing any task:

- [ ] `pnpm test` passes
- [ ] TypeScript compiles: `cd apps/web && npx tsc --noEmit`
- [ ] Changes are minimal and surgical
- [ ] Dev server stopped after testing
- [ ] No hardcoded English strings (use i18n)

Before opening a PR on a user-visible feature:

- [ ] Happy-path Playwright spec added in `e2e/` — don't defer to the tester agent
- [ ] Feature verified via repo-root `pnpm dev` (runs through turbo). `pnpm --filter @opentab/web dev` bypasses turbo's strict env filter and can mask missing `turbo.json` `globalPassThroughEnv` entries. The docker dev stack also bypasses turbo (its entrypoint runs `next dev` directly), so it will not catch a missing allowlist entry
- [ ] Seed / init / populate code throws loudly on unexpected empty dependencies — no silent `if (x.length === 0) return;`

---

When in doubt, follow the nearest existing pattern.
