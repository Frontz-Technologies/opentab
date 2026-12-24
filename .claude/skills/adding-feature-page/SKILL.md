---
name: adding-feature-page
description: Adds a new authenticated page, route, server action, CRUD screen or report page to the OpenTab web app (apps/web). Covers the route file, PageHeader, sidebar and mobile nav entries, "use server" actions with Zod, session, role and orgId checks, revalidatePath, and report queries and charts. Use this whenever the user asks for a new page, screen, route, list or detail view, form action, report, or any frontend feature under apps/web/app/(app), even if they do not say "page".
---

# Adding a feature page

Pattern source: `apps/web/app/(app)/contacts/` (page.tsx + actions.ts + client list). When in doubt, copy the nearest existing route.

## 1. Route (server component)

1. Create `apps/web/app/(app)/<page>/page.tsx` as an async server component. Do not add `"use client"` to it.
2. Start with the session guard: `const session = await getSession(); if (!session) redirect("/login");` (`getSession` from `@/lib/session`, `redirect` from `next/navigation`).
3. Query with the shared `db` from `@/lib/db`. Scope every query by `session.org.id` (one org per user; no org slug in URLs).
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

1. First line `"use server";`. A `"use server"` file may export only async functions. Exporting constants, types-as-values, or a re-exported function breaks the build; wrap a re-export in an `async function` instead (fixed in `lookupVat` in the expenses actions). `pnpm lint` fails on this (`opentab-actions/use-server-async-exports`).
2. New actions go through a capability: follow `adding-capability` and keep the action a `runAction` wrapper. (Older notes below on session and role checks apply to files that have not moved.) Validate input with Zod. Schemas live in `apps/web/lib/entities/<name>.ts` (`create*Schema` / `update*Schema`), re-exported from `lib/entities/index.ts`. Import them into actions and forms. Use `safeParse` and return `{ success: false, error: parsed.error.flatten().fieldErrors }`.
3. Auth: `const session = await getSession(); if (!session) throw new Error("Unauthorized");`.
4. Role: `session.role` is `"owner" | "admin" | "member" | "accountant"`. There is no shared helper; restricted actions use a small local guard that throws `Error("Forbidden")` for roles other than owner/admin (see `app/(app)/settings/integrations/[slug]/actions.ts`). Add one only if the action needs restricting.
5. Org scope: put `eq(table.orgId, session.org.id)` in every select, update and delete `where`. Before writing a foreign-key id from user input, verify it with the helpers in `@/lib/security` (`assertContactInOrg`, `assertInvoiceInOrg`, ...). See `docs/CONVENTIONS.md` "Cross-org safety".
6. After a write, call `revalidatePath()` for each affected route.
7. Return `{ success: true }` / `{ success: false, error }` for expected failures; throw for unauthorised or forbidden.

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
