---
name: adding-feature-page
description: Adds a new authenticated page, route, server action, CRUD screen or report page to the OpenTab web app (apps/web). Covers the route file, PageHeader, sidebar and mobile nav entries, "use server" actions with Zod, session, role and orgId checks, revalidatePath, and report queries and charts. Use this whenever the user asks for a new page, screen, route, list or detail view, form action, report, or any frontend feature under apps/web/app/(app), even if they do not say "page".
---

# Adding a feature page

Pattern source: `apps/web/app/(app)/contacts/` (page.tsx + actions.ts + client list). When in doubt, copy the nearest existing route.

## 1. Route (server component)

1. Create `apps/web/app/(app)/<page>/page.tsx` as an async server component. Do not add `"use client"` to it.
2. Start with the session guard: `const session = await getSession(); if (!session) redirect("/login");` (`getSession` from `@/lib/session`, `redirect` from `next/navigation`).
3. Read data through a query capability (`runAction` from `@/lib/capabilities`, or a thin action that calls it). Do not import `@/lib/db`. The organisation comes from the session inside the capability, never from the client.
4. Render `<PageHeader heading=... userName={session.user.name} userEmail={session.user.email} actions=... />` from `@/components/layout/page-header`, then a `<main>` body. Sub-pages can pass `headingPrefix` (see `app/(app)/reports/vat/page.tsx`).
5. Extract interactivity (state, handlers, forms) into a `"use client"` component in the same folder (e.g. `contact-list.tsx`). Keep data fetching in the server page and pass plain props down.
6. List pages: use `parsePage`, `paginationOffset`, `DEFAULT_PAGE_SIZE` from `@/lib/pagination` and `components/ui/pagination`.

Styling: follow `applying-design-system`. UI controls: follow `adding-ui-component`.

## 2. Props across the server/client boundary

Pass only serialisable values. Do not pass component references (for example a lucide icon) from a server component to a client component: Next returns HTTP 500 ("Only plain objects can be passed to Client Components"). Pass a string key and map it to the icon inside the client component. Precedent: `InsightCard.icon` is a string, rendered through `IconByName`.

## 3. Navigation

Nav items are plain arrays inside client components. Add the entry where users should find it:

- `apps/web/components/layout/app-sidebar.tsx` - grouped desktop sidebar (item: `icon`, `labelKey`, `href`).
- `apps/web/components/layout/mobile-nav.tsx` - the short primary bottom bar. Add here only for top-level destinations.
- `apps/web/components/layout/mobile-more-sheet.tsx` - overflow list for the rest. Most new pages belong here on mobile.

`labelKey` resolves in the `nav` i18n namespace; add the string by following `adding-i18n-strings`. Active state is a `pathname.startsWith(href)` check, so nest sub-routes under the parent path.

## 4. Server actions

Put them in `apps/web/app/(app)/<page>/actions.ts`.

1. First line `"use server";`. A `"use server"` file may export only async functions. Exporting constants, types-as-values, or a re-exported function breaks the build; wrap a re-export in an `async function` instead. `pnpm lint` fails on this (`opentab-actions/use-server-async-exports`).
2. An action is a thin wrapper: `return runAction("<capability_name>", input)` from `@/lib/capabilities`, nothing else. It imports only `@/lib/capabilities` and `next/navigation`; the coverage test fails on any other value import.
3. The capability lives in `apps/web/lib/capabilities/areas/<area>.ts`. Follow `adding-capability` for the input and output schemas, the permission, the risk level and the surfaces. Input schemas live in `apps/web/lib/entities/<name>.ts` (`create*Schema` / `update*Schema`).
4. Auth, role, organisation scope and the audit row come from the capability executor. Use `ctx.db` and `ctx.principal`; do not read the session or import `@/lib/db`. Before writing a foreign-key id from user input, verify it with the helpers in `@/lib/security`. See `docs/CONVENTIONS.md` "Cross-org safety".
5. A write lists its pages in `revalidate`; the executor revalidates them after the commit. Work that waits on a queue or the network runs in `prepare` (before the transaction) or `ctx.afterCommit`.
6. The wrapper returns a `CapabilityResult` (`{ ok, data }` or `{ ok: false, error }`). Forms read it with `capabilityErrorMessage` and `capabilityReason` from `@/components/forms/capability-error`; a server page unwraps it with `unwrapResult`.
7. Add the action to `__tests__/helpers/action-permissions.ts` as `{ capability: "<name>" }`.

Tables for the feature: follow `changing-db-schema`.

## 5. Report pages

Reports live under `apps/web/app/(app)/reports/<report>/` (examples: `pnl`, `vat`, `tax-projection`).

1. Add the query to `apps/web/lib/reports/queries.ts`. Signature starts `(orgId, start, end, ...)` and every SQL clause filters `org_id = ${orgId}`.
2. Add types to `lib/reports/types.ts`. Period helpers are in `lib/reports/periods.ts`.
3. Expose it as a query capability in `lib/capabilities/areas/report.ts` (`adding-capability`): validate dates with `z.string().date()`, take the org from `ctx.principal`, never from the client, and pass `ctx.db` to the query.
4. Wrap expensive queries in `getCachedOrCompute` from `lib/reports/cache.ts`. It currently just calls the compute function (no Redis), so do not rely on it for speed.
5. Charts go in `apps/web/components/reports/charts/` (Recharts). Date range UI: `components/reports/period-selector.tsx`.
6. Reports are not linked from an overview list. `/reports` redirects to `/reports/pnl`; navigation is the tab list in `app/(app)/reports/reports-tabs.tsx`. Add the new report there. Gate it with a country-provider capability as `vat` does if it is country-specific.
7. Strings go under the `reports` i18n namespace (`adding-i18n-strings`).

## 6. Verify

- Write unit tests per the `writing-unit-tests` skill (every action needs a cross-org test).
- `pnpm test`, then `cd apps/web && npx tsc --noEmit`.
- For a user-visible feature add a happy-path Playwright spec (`writing-e2e-tests`) and check it in a running app via `pnpm dev` or the docker compose dev stack. Stop the dev server afterwards.
