# OpenTab Architecture

> Living document — update when structural decisions change.

---

## Monorepo Structure

OpenTab is a Turborepo monorepo managed with pnpm workspaces.

```
opentab/
├── apps/
│   └── web/                  # Next.js 15 App Router application
│       ├── app/              # Routes, layouts, pages
│       ├── components/       # Shared UI components
│       ├── hooks/            # Custom React hooks
│       ├── i18n/             # next-intl configuration
│       ├── lib/              # Auth, utilities, domain modules
│       └── messages/         # i18n translation files
├── packages/
│   ├── db/                   # Drizzle ORM schema + client
│   │   └── src/
│   │       ├── schema/       # Table definitions
│   │       ├── client.ts     # Drizzle client factory
│   │       ├── index.ts      # Public exports
│   │       └── test-utils.ts # PGlite test helpers
│   ├── country-kit/          # The country contract (zod only)
│   ├── country-gr/           # Greece: provider facts, tax tables, myDATA
│   └── country-fixture/      # Test-only country "ZZ"
├── docker/                   # Docker Compose for self-hosting
├── docs/                     # Architecture, design, conventions
├── turbo.json                # Turborepo pipeline config
├── pnpm-workspace.yaml       # Workspace package paths
└── package.json              # Root scripts + devDependencies
```

**Key principle:** `packages/db` is the single source of truth for the database schema. `apps/web` imports it via `@opentab/db` and never defines its own schema or raw SQL.

---

## Tech Stack

| Layer                | Technology          | Version      |
| -------------------- | ------------------- | ------------ |
| Framework            | Next.js App Router  | 15.x         |
| Runtime              | Node.js             | >=26         |
| Language             | TypeScript          | 5.8 (strict) |
| Auth                 | Better Auth         | 1.x          |
| ORM                  | Drizzle ORM         | latest       |
| Database (prod)      | PostgreSQL          | 16           |
| Database (test)      | PGlite              | in-process   |
| Styling              | Tailwind CSS        | v4           |
| Components           | shadcn/ui + Base UI | latest       |
| State                | Zustand             | 5.x          |
| Data fetching        | TanStack Query      | 5.x          |
| Internationalisation | next-intl           | 4.x          |
| Build orchestration  | Turborepo           | 2.x          |
| Package manager      | pnpm                | 10.x         |
| Test runner          | Vitest              | 3.x          |

---

## Request Flow

```
Browser
  └─▶ Next.js Middleware (auth check)
        ├─ Unauthenticated → redirect to /login
        └─ Authenticated
              └─▶ Server Component
                    └─▶ getSession()
                          └─▶ Returns: user + organisation + role
                                └─▶ Renders page with org context
```

1. Every request passes through Next.js middleware first.
2. Middleware calls `auth.api.getSession()` from the request cookies.
3. Protected routes redirect unauthenticated users to `/login`.
4. Authenticated server components receive the session and use it to scope all DB queries to the user's organisation.
5. No organisation slug appears in the URL — org context is derived entirely from the session.

---

## Auth Architecture

Better Auth is used **as a library**, not a hosted service. The auth logic runs inside the Next.js app process.

**Key characteristics:**

- Session stored in an `httpOnly` cookie (no localStorage, no JWTs in JS-accessible storage)
- Email/password as the primary credential method
- On first sign-up, Better Auth automatically creates an organisation for the user
- The organisation is linked via `org_membership` — the user is always an `owner` of their auto-created org
- Session expiry and rotation are handled by Better Auth internally

**Auth files:**

- `apps/web/lib/auth-server.ts` — server-side Better Auth configuration
- `apps/web/lib/auth-client.ts` — client-side Better Auth hooks/methods

**Getting the session in a server component:**

```typescript
import { auth } from "@/lib/auth";
import { headers } from "next/headers";

const session = await auth.api.getSession({ headers: await headers() });
if (!session) redirect("/login");
const { user, session: sessionData } = session;
```

---

## Database Layer

### Schema (packages/db)

Table definitions live in `packages/db/src/schema/` (one file per table or table group, exported from `schema/index.ts`). Line items are separate tables, not JSON. Expense groups are a global, string-keyed system table; expense categories are per-org.

Sale documents, quotes included, are rows of `document`. Converting an accepted quote (`lib/books/convert-quote.ts`) makes one draft invoice linked to it as `converted_from` and marks the quote converted.

### The document model (`lib/books/`)

One table holds every booked record. `document.kind` says what it is (`invoice`, `credit_note`, `debit_note`, `proforma`, `quote`, `bill`, `supplier_credit`), and the kind gives its direction and sign (`kinds.ts`).

- **Lines and taxes**: `document_line` and `document_line_tax`. The totals on the document are computed from them (`computeDocument`), never taken from a form. With `amounts_mode = recorded` (received records, imports, bills with stated amounts) the line and tax amounts are kept as stated and only summed.
- **Links**: `document_link` joins two documents as `credits`, `debits` or `converted_from`, only in the pairs of `LINK_PAIRS`.
- **Payments**: `payment` and its `payment_allocation` rows. The open balance is what the document asks for, less its payments and credits (`balance.ts`); no paid flag is stored.
- **Files**: `file` rows, attached through `document_attachment`.
- **Inbox item**: what arrived from outside, before or beside the document it belongs to (`inbox_item`, below).

**Period lock.** In a closed `fiscal_period`, booked records and payments dated inside it cannot change, and nothing can be issued or booked there (`assertPeriodOpen`). A draft dated inside may be created and edited, since it is not booked; it cannot be issued. Quote steps and resending are free. A receipt can still be attached to a booked record, and a contact's corrected country still reaches its booked purchases: neither changes an amount. Only the date of the record being written counts, so an invoice of a closed year can still be paid and credited. A writer takes the organisation's period lock (shared) before it locks a payment or document row (`lockPayments`, `lockExistingDocuments`); closing takes it exclusive.

**Sale documents for screens** (`lib/invoicing/`): the form inputs, the row and state a list shows (`saleState`, `toSaleRow`) and the invoice and credit note PDFs. The records themselves are written by `lib/books`.

Better Auth manages its own session/account/verification tables alongside these. Drizzle schema types are exported and used throughout `apps/web` for type-safe queries.

### Source records for received documents

`inbox_item` is the source record for documents received from outside (myDATA, a mailbox): `source`, `external_ref` (unique per org with `source`), its file (`file_id`, a row of `file`), and how it was linked (`link_method`, `document_id`, `ignore_reason`). Related tables: `document_flag` (review flags such as possible duplicates), `document_attachment` (the files of a document, with `provenance` of `original` or `manual`), and `connector_sync_state` (cursor and last-run status per org and connector). `document.issuer` is `opentab` for sales issued here and `external` for ones issued elsewhere; external documents are never submitted to a country integration (`submit-document.ts`).

### Inbox module (`lib/inbox/`)

`ingestSourceRecord` stores one normalised source record in `inbox_item`, then has it booked: the job command `book_source_record` links it or drafts it. Calling it again with the same `(source, external_ref)` returns `duplicate` (or `ignored` after the user deleted the linked bill). An inbox item stores the document number as printed (`document_number`) and normalised (`document_number_normalized`, see `normalizeDocumentNumber`). A document keeps the printed number and its normalised form in the indexed column `number_key`, and matching compares the normalised forms. `reconcileDocument` is conservative (`findSubmittedSale` finds the MARK): a link needs the same tax ID, normalised number, total and currency (`vat_number_amount`), or the MARK of an invoice OpenTab sent (`mark`). A different total raises an `amount_mismatch` flag, and the same tax ID and total within 7 days with a number missing raises `possible_duplicate`; neither links. A transmitted sale invoice is decided by `reconcileDocument` too (`settleSaleIn`): the same number and values link, another value or a cancelled invoice raises a `number_conflict` flag that carries the differences, and the same UID as an earlier record links to that record's invoice. An unmatched received record becomes a bill (`document.origin = 'integration'`); an unmatched transmitted record stays UNMATCHED. The module never issues an invoice or submits to a tax system, and makes no network calls. `listExceptions` reports what needs attention (missing receipt, category or VAT, missing PDFs, unprocessed records, open flags), the capabilities `resolve_inbox_flag` and `confirm_no_vat` settle flags, and `markSourceRecordsDeleted` runs when a bill is voided, so the source row is IGNORED instead of being drafted again.

**Inbox** (`/inbox`). One flat list of what needs a decision: open flags first, then unmatched source records, newest first, built by `listInbox` and `describeExceptions`. The number in the heading is the length of the whole list, so a page and its total agree. Checks on booked expenses (missing receipt, category or VAT) are not listed here; they are the "Needs attention" filter on the Expenses list. The actions are amount-mismatch flags (`use_source`, `keep`), possible duplicates (`not_duplicate` drafts the received record as its own expense and closes the flag in one transaction; `dismiss` ignores it), and unprocessed source records (create an expense through the same drafting code ingest uses, only for received invoices and receipts in a convertible currency; or ignore, for every kind). Create and ignore claim the source row with a conditional update, so a double click or a second tab produces one expense. The capabilities are in `lib/capabilities/areas/inbox.ts`; accountants are read-only. The page issues and submits nothing.

**Amount lock.** `isAmountLocked` is true for a bill a tax authority's record is linked to and for a sale issued elsewhere. A content change is then refused with `amount_locked`.

### myDATA inbound sync (`lib/country/providers/gr/integrations/mydata/inbound/`)

The `integration-sync` queue runs the scheduled pull of every integration whose provider declares a `sync` (today only myDATA), for each organisation that has it on. For myDATA it pulls received documents (`RequestDocs`, GET only) and nothing here submits, cancels or issues anything. One BullMQ job scheduler per (integration kind, organisation) fires at the interval the provider declares (4 hours for myDATA); "Sync now" and the follow-up run after a page cap are plain jobs. Adds for one pair are deduplicated while one is waiting or running, and `setGlobalConcurrency(1)` keeps one sync active across all worker processes and kinds. A job checks `enabledIntegrations` first and skips an integration that is off. The `integration-reconcile` job (every 15 minutes and at worker boot) reads the active credentials as ids through the system role and makes the schedulers match; it removes nothing when it sees no credential at all, and logs every removal. Saving or deleting credentials (both settings paths) schedules or unschedules, and a Redis failure never fails the save.

Per page: fetch (no database), process every record, then save the cursor in one write that checks a revision (`cursor_json.rev`), so a stalled worker waking up late cannot overwrite a newer run. Every step of a record is idempotent: the `inbox_item` insert is unique per `(org, source, MARK)`, and the expense carries `import_idempotency_key = src:<source>:<hash of the UID, else the MARK>` (`draftKeyFor`, one expense per UID), inserted with its items and the link to the source row in one transaction. A crash before the cursor save refetches the page and finds every record stored; a crash between the source row and the expense leaves an UNMATCHED row that the repair step (`completeUnfinished`) completes at the start of the next run. A record that fails is counted with a short code, counts against five attempts per MARK (kept in the cursor, cleared by "Sync now"), and never blocks the others. A record that failed before any row was stored holds the baseline back (`partial`) until it gives up, so it is not lost. An invoice or cancellation the parser sets aside as unreadable (with a MARK, not issued before the start date) is counted, and the smallest such MARK is kept in the cursor as `replayFrom`: scheduled runs move past it, "Sync now" reads again from just below it.

The cursor is one row per direction in `connector_sync_state` (`mydata:received`). MARKs are strings. The `mark` sent to AADE is the baseline of the whole chain; it moves to the largest MARK seen only when a chain ends with no gap. A continuation token is saved with each page, dropped when older than 24 hours, and dropped once per run when AADE refuses it. A cursor saved for another environment or user id is reset, so sandbox data never reaches a production cursor. Sandbox runs are dry runs (counts only) unless the operator sets `MYDATA_SANDBOX_WRITE`; never set it on a database with real books. The first sync starts on 1 January of the current year; `setStartDate` moves it (earlier rescans).

`documentPolicy` maps each AADE invoice type to what happens to it. Received money documents become expenses (one item per VAT group, with AADE's own VAT amount). Credit types (5.1, 5.2, 8.5, 11.4) never become an expense when received. An issued 5.1, 5.2 or 11.4 is linked to the credit note the user already has, or becomes a read-only external credit note; 8.5 is stored UNMATCHED. Types the business records as buyer (13.x, 14.1-14.4, 14.30, 16.1, and the credits 13.31 and 14.31) are transmitted records but purchases: the issuer is the supplier (the mapper stores it as the counterparty), and they are built like received documents (`prepareReceived`, matching in `lib/inbox`; 13.31 and 14.31 as supplier credits). VAT follows the type: 14.1-14.4 and 14.31 book none (VAT in the payload flags the record and nothing is drafted), 13.x, 13.31 and 14.30 book input VAT only for a Greek issuer (otherwise the gross goes to cost), 16.1 as sent. 14.5, 15.1, rents and contracts are stored UNMATCHED and never drafted. The POS payment record 8.4, 17.x, delivery documents and unknown types are stored IGNORED with a reason; classification and payment events are only counted. After an `auth` error scheduled runs retry once every 24 hours, "Sync now" always tries, and saving credentials or one success clears it.

### File storage keys

Import files wait under `<orgId>/imports/tmp/`. Every other file is a row of `file`, keyed `<orgId>/files/<file id>.<ext>`. An upload goes through `lib/files` only: the row is claimed and committed, the bytes are put, `stored_at` is set. A key is never used twice, and a row without `stored_at` cannot be attached or backed up. The backup manifest (`lib/backup/manifest.ts`) and the restore drill list the rows of `file` that have bytes.

### Accountant package (`lib/accountant-package/`)

`/accountant` shows a month checklist (issued, received and missing-file counts, plus other exceptions from `listExceptions`) and builds a ZIP of that month's documents with `issued/`, `received/` and `MISSING.txt`. Pressing Build ZIP inserts an `accountant_package` row in `building` (a partial unique index allows one running build per org and month) and enqueues `build-accountant-package`. The worker's `buildPackage(orgId, packageId)` renders OpenTab invoices and credit notes one at a time, streams stored files through `archiver`, uploads the ZIP while it is written (`putFileStream`) and then marks the row `ready`. Entry names are `YYYY-MM-DD_<counterparty>_<number>.<ext>`, cleaned and made unique by `file-names.ts`. A stored file whose key is outside the org's folder, or that no longer exists, is listed in `MISSING.txt` instead of being read. `MISSING.txt` is translated through next-intl in the language of the user who started the build. The ZIP is stored at `<orgId>/packages/<packageId>.zip` and downloaded through `GET /api/accountant/packages/<id>/download`, which returns 404 for any package outside the session's org that is not ready. Packages are derived data: the backup manifest does not include them. Rows expire 30 days after creation (`expires_at`).

**Share link.** An owner or admin shares one ready package through a link and a separate generated password (`share-*.ts` in the module; routes under `app/share/package/[token]/`). It is the one part of the app a stranger can reach without a session, so:

- The token (256 bits) and the password (about 79 bits, scrypt) are stored only as hashes. Both are shown once; a lost password means a new link, which also ends the old one.
- The page, `POST .../unlock` and `GET .../download` are matched by exact paths in `middleware.ts` (`lib/share-paths.ts`), never by prefix, and carry no-referrer, no-store, noindex, no-frame and a CSP with `script-src 'none'`. The page needs no script, and its component reads no session (the root layout still does, for the theme); its language comes from `Accept-Language`.
- Five wrong passwords lock that one link for 15 minutes. One atomic UPDATE claims each attempt before any password check, so parallel requests run at most five checks. Nothing is counted per address.
- A right password sets a 5 minute HttpOnly cookie, signed with a key derived from `BETTER_AUTH_SECRET` and scoped to the link's path. Every download is a single UPDATE that checks revoke, expiry, package status and the download limit.
- All share timestamps are written and compared with the database clock (`now()`).
- Audit rows go to `activities` (`accountant_package.share_*`), without IP addresses or user agents (an emailed recipient is kept). Reverse proxy access logs contain the token path: the password is the second factor, and the token alone opens nothing.
- The link base comes from `NEXT_PUBLIC_APP_URL`, or `APP_URL` when that is unset, never from the request's Host header. If the app URL changes, links already sent stop working and must be created again.

### Outbound requests to untrusted URLs

Fetch URLs that come from outside the app (mailbox links, provider-supplied URLs) only through `safeFetch` in `lib/net-safety/`. It allows https only, rejects URL credentials, checks every DNS answer and every redirect hop against public unicast ranges (`assertPublicAddress`), connects to the validated address, and caps redirects (5), response size and total time.

An operator can list extra `host:port` entries in `OUTBOUND_ALLOWED_HOSTS` (parsed in `lib/net-safety/allowlist.ts`). The one override checked against that list is `MYDATA_API_BASE_URL` (`OVERRIDE_ENVS` in `outbound-config.ts`), read through `resolveBaseUrl` and checked against that list when a call is made, and again at startup. Every myDATA call goes through `safeFetch` with the base URL from `mydata/base-url.ts`; do not add a raw `fetch` for it.

Name lookups run in the libuv thread pool, which lets only half of its threads do them. `lib/net-safety/lookup-limit.ts` therefore runs at most six lookups at once, two per organisation (`lookupKey`; hosts the operator chose use `OPERATOR_LOOKUPS`), and gives up waiting after 8 seconds; the images set `UV_THREADPOOL_SIZE=16`, and with the Node default of 4 threads only one lookup runs at a time.

### Mailbox module

`lib/mailbox/` reads one IMAP account per organisation (`mailbox_account`, unique per org) for invoices and receipts sent by mail. The password is encrypted with `encryptField` and read back only inside `connect.ts` and `account.ts`; settings views carry `hasPassword` instead. A blank password on save or test keeps the stored one only when host, port, security and user name are all unchanged. Access is read-only (`getMailboxLock(..., { readOnly: true })`, no flag, move or delete calls) and nothing outside the module sees server error text, only a `MailboxErrorCode`. The cursor (`folder`, `uidValidity`, `lastUid`, and a failure counter for one stuck message) lives in `connector_sync_state` under `mailbox:<id>`.

The mail host is user input. It is resolved once with `assertPublicAddress` and the connection goes to that address, with `servername` set to the original name so certificate checks still apply. TLS is always on (`tls` is implicit TLS, `starttls` must upgrade) and certificate checks cannot be turned off from the app. By default only ports 993 (tls) and 143 (starttls) are allowed. `ALLOW_PRIVATE_MAILBOX_HOSTS=true` is a deployment opt-in for private hosts and any port (a bridge on a local port, a mail server on your network); org admins can then probe private hosts through test results. A server with a private certificate authority is trusted by the operator through `NODE_EXTRA_CA_CERTS`; there is no per-user CA. The Docker Compose file does not forward `NODE_EXTRA_CA_CERTS`; add it (and a mount for the CA file) to the `app` and `worker` services when you need it.

Mailbox intake runs in the worker. A repeating `mailbox-poll-tick` (every 10 minutes) queues one `mailbox-poll` per enabled mailbox that is due; the queue id is `mailbox-poll-<accountId>`, so a poll that is waiting or running is not doubled and a failed one does not block the next tick. A refused login (`auth_failed`, `tls_failed`) is tried once every 6 hours, a bad host or port waits for a save, and a save or "Read now" (`requestMailboxPoll`) starts a run at once. A poll hands each new mail to `handle-message.ts`: attachments are picked from the body structure (PDF, JPEG, PNG; at most 10 per mail, 15 MB each, no nested mail), downloaded one at a time, typed from their bytes, and kept unread with `stageSourceFile`. A `process-source-record` job (2 at a time, 10 a minute) then reads the file with the organisation's AI key and settles it with `completeSourceRecord`: a draft expense, a link, a flag, or a to-do. Nothing from the mail body, subject or sender reaches a model or a log. A run stops before the next mail at 20 new files, or 100 in 24 hours. A mail whose handling fails three runs in a row is skipped and kept in `last_counts_json.givenUp` (date and UID) until the cursor is reset. A connection that drops during a download ends the run as `connect_failed` and the mail is read again; it is not skipped as a file of a bad type. The bytes of mail the model judged not to be an invoice go 30 days after that verdict, and files nothing uses go 14 days after their last use: `sweep-files`, daily. The object is deleted a day after its row changed. The worker runs with `--conditions=react-server` so modules marked `server-only` can load.

### One-Org-Per-User Model

```
user
  └─▶ org_membership
        └─▶ organisation
```

- `org_membership.user_id` has a unique constraint — one user, one org
- No multi-tenancy in the traditional sense; each user _is_ their own financial entity
- Org context is loaded from the session and passed down through server components; it never comes from a URL segment

### Country Detection

Sign-up asks for the country and the currency of the books; both are required.
A tax ID typed later in Settings can still change the country, from its format:

- 9 digits → Greek AFM (Greece)
- 2-letter EU prefix (e.g. `DE`, `FR`, `IT`) → corresponding EU country

The country drives VAT rate lookups and invoice compliance rules.

### Tax rates

Rates come from one place: the tax tables of the country package (`packages/country-gr/src/tax-tables/`, each with its sources). The database has no rate table. A document line stores the rate, category and amount it was booked with, so a later change of the tables does not change booked documents.

### Drizzle Client

`packages/db/src/client.ts` exports a factory that accepts a connection string and returns a typed Drizzle client. This keeps the database connection logic in one place and makes it testable.

### PGlite for Testing

Tests use `@electric-sql/pglite` — an in-process WebAssembly PostgreSQL build. This means:

- No external database needed for tests
- Tests run in CI without Docker
- Each test database is built from the committed migrations in `packages/db/migrations`, the same SQL `db:migrate` runs at deploy time; `packages/db/src/test-utils.ts` migrates once per test file and loads a copy for each test
- `packages/db/src/test-utils.ts` exports helpers for setting up and tearing down PGlite instances

---

## Testing Strategy

| Type        | Tool                | What it tests                                                  |
| ----------- | ------------------- | -------------------------------------------------------------- |
| Unit        | Vitest              | Pure functions, utilities, schema types                        |
| Integration | Vitest + PGlite     | DB queries, auth flows, server actions                         |
| E2E         | Playwright (`e2e/`) | Full user journeys in a real browser (login → create → verify) |
| Visual      | Playwright MCP      | Ad-hoc UI inspection during review                             |

**Philosophy:** TDD. Tests are written before implementation code. The test suite is the living specification of behaviour.

Run tests:

```bash
pnpm test            # unit + integration across packages via Turborepo
pnpm test --filter=web  # web app only
pnpm e2e             # Playwright end-to-end suite (locally builds + starts the app itself; needs Postgres + Redis running)
```

### E2E notes

- `e2e/global-setup.ts` warms cold Next.js dev routes before tests run, so the first spec doesn't time out on first-compile cost.
- `e2e/fixtures.ts` gives every test its own account (`account`) and a hydration-aware `gotoReady`; `e2e/helpers.ts` holds the shared page helpers. For hydration helpers, the per-test `x-forwarded-for` and the `page.goto` lint ban, read the `writing-e2e-tests` skill.
- `e2e/seed.ts` inserts rows the UI cannot create (source records, open flags) with plain SQL, for the specs that need source rows (34, 35, 45 and 48-documents-unread-mail). It refuses to run unless the database host is `localhost`, `127.0.0.1` or `[::1]` and the run is a local Playwright run (`E2E_DATABASE_URL`) or CI. It is never imported by the app.
- Specs share a single worker (`workers: 1` in `playwright.config.ts`) — rely on serial execution; tests are not parallel-safe.
- Post-auth assertion style: prefer `expect(page).toHaveURL(/\/dashboard/)` over `getByRole("heading", …)` — URL stability is the stable post-auth marker.

### Schema + JSON-Schema conversion

Zod schemas that will be handed to the AI SDK's `generateObject({ schema })` call go through Zod v4's built-in `z.toJSONSchema()` before the provider is contacted. Features that cannot be represented in JSON Schema — notably **`.transform()`** — throw at conversion time before any network call. When writing a schema for `generateObject`:

- Keep the schema as pure data shape: scalar unions, arrays, enums, nullable, optional. Do any coercion or default-filling in a post-parse plain-JS normaliser.
- Add a conversion regression test: `expect(() => z.toJSONSchema(buildSchema())).not.toThrow()`. `.safeParse()` tests do not cover the conversion path.

---

## Demo / Sample Data

Opt-in "try it with real numbers" experience gated by `DEMO_SAMPLE_DATA_ENABLED=true`, read on the server for each request, so the published image needs no rebuild. When enabled:

- The login page renders a **Try the demo** card that calls a server action which idempotently provisions a canonical demo user (`demo@opentab.dev`) via Better Auth's `signUpEmail`, stamps the resulting org as `isDemo=true`, and runs the seed factory if the org has no business data yet.
- A persistent amber banner labels every `(app)` route as sample data when `session.org.isDemo === true`.
- Settings → Account gains a **Reset demo** panel (owner-only, server-side re-check of `org.isDemo`) that wipes + re-populates in one transaction.

The factory layer lives in `apps/web/lib/demo/` and is composed of:

- `rng.ts` — seeded mulberry32 PRNG so every populate is byte-identical for a given seed.
- `data-pool.ts` — narrative data for "Aegean Systems Ltd.", a fictional Athens tech consultancy (clients, suppliers, products, invoice/expense narratives).
- `populate.ts` — `populateOrgDemo(db, orgId)` and `clearOrgData(db, orgId)` — order-aware inserts respecting FK/denormalised-snapshot invariants; writes through the same books calls, so totals match the production code path.
- `ensure.ts` — idempotent provisioning + reset.

Prod-safety guards (two independent layers):

1. Env flag must be `"true"`, read on the server.
2. `resetDemoAction` re-checks `role === "owner"` and `org.isDemo === true` at call time.

---

## OSS vs Cloud

The codebase is identical between the open-source self-hosted version and any hosted cloud offering. Environment variables switch the external service providers:

| Concern      | OSS / Self-hosted         | Cloud              |
| ------------ | ------------------------- | ------------------ |
| Email        | SMTP (any provider)       | Resend             |
| File storage | MinIO                     | Cloudflare R2      |
| Database     | PostgreSQL (self-managed) | Managed PostgreSQL |

No feature flags, no separate branches. The same `apps/web` build runs both variants.

---

## Docker Compose

The root `docker-compose.yml` is the production self-hosting stack.
`web`, `worker` and `db-sync` use the same image, built from `apps/web/Dockerfile`.
The one-shot `db-sync` service applies the committed migrations (`db:migrate`) before the web and worker services
start. PostgreSQL 16 and Redis 7 use named volumes; receipt attachments use an
external S3-compatible bucket. Gotenberg renders PDFs. The web port binds to
loopback, with HTTPS terminated by a reverse proxy on the same host. See the
[self-hosting guide](self-hosting.md) for setup and operations.

`docker/docker-compose.dev.yml` is the development stack, with bind mounts and
hot reload. It uses `docker/Dockerfile.dev`.

Root `pnpm dev` runs through Turbo, which only passes env vars allowlisted in `turbo.json`'s `globalPassThroughEnv` to the Next.js dev process. The docker dev entrypoint bypasses Turbo and runs `next dev` directly (Turbo's env passthrough stripped server-only vars for persistent tasks), so the full container env reaches the app there.

Local development can also use `pnpm dev` directly against a local PostgreSQL instance without Docker.

---

## Key Design Decisions

**Why Better Auth over NextAuth?**
Better Auth runs as a library with full TypeScript types, no adapter abstraction, and direct Drizzle integration. It gives us type-safe session access without the indirection of NextAuth's callback-heavy API.

**Why one org per user?**
Freelancers and small startups are the primary users. They don't switch between organisations. Removing multi-tenancy from the URL and UX eliminates an entire class of routing complexity, permission bugs, and onboarding friction.

**Why Turborepo?**
`packages/db` is shared between the web app and future packages (e.g. a CLI, a mobile app). Turborepo caches builds and test runs across packages, and its pipeline config enforces that `db` is built before `web`.

**Why Tailwind CSS v4?**
v4's CSS-native approach (no `tailwind.config.js` for theming, CSS variables as the primary token system) aligns with the design system's need for dynamic surface tokens. The `@theme` directive replaces the old JS config for most token definitions.

---

## Country Plugin Architecture

OpenTab is an EU-wide bookkeeping tool. The core platform is country-agnostic; every piece of country-specific behaviour — VAT rates, tax IDs, e-invoicing integrations, PDF elements, AI context, dashboards — ships through two contracts: **`CountryProvider`** and **`Integration`**. Adding a country (DE, ES, IT, FR, CY, PT, PL, AT…) is a mechanical provider registration, not a core change.

### Layout

```
apps/web/lib/country/
├── index.ts                       # Public surface of the module
├── provider.ts                    # getCountryProvider(code), registry built from countries.ts
├── countries.ts                   # registration (COUNTRIES)
├── registry.ts                    # createCountryRegistry: duplicate codes and kinds throw
└── providers/
    ├── international.ts           # Fallback for orgs outside the EU country list
    ├── eu.ts                      # EU countries without a package: standard VAT rate only
    ├── greece.ts                  # Greek provider: package facts + core myDATA parts
    └── gr/integrations/mydata/    # What needs the app: transport, credentials' encryption,
        └── inbound/               #   checks, and the read-only sync (GET only)
packages/country-gr/
├── src/provider.ts            # Greek provider facts (VAT rates, offices, brackets, EFKA)
├── src/mydata/                # AADE client, XML builder and parsers, codes, endpoints
├── src/tax-calculator.ts      # calculateGreekTax, missingGreekTaxTable, RULES_YEAR
├── src/tax-tables/            # one JSON file per table (vat, income-tax, social-security, corporate, advance) + index.ts that loads and checks them
└── test/                      # calculator goldens, provider, tax-tables-source
```

Future countries follow the same pattern: `providers/de.ts` + `providers/de/integrations/xrechnung/*`, etc.

### Country packages

The contract lives in `packages/country-kit` (`@opentab/country-kit`, depends on zod only): `CountryProvider`, `Integration`, `defineCountry`, the country-neutral `SourceDocument`. A country is one package (`packages/country-<code>`) with its own lint, typecheck and test scripts. It may import only the kit and its own dependencies, never `@/` or `@opentab/db` (ESLint, `packages/eslint.country.mjs`).

- Registration: add the package as a dependency of `apps/web`, and one line in `apps/web/lib/country/countries.ts`. `next.config.ts` transpiles every `@opentab/*` dependency, so nothing else changes.
- `packages/country-fixture` is a test-only country (`ZZ`); `__tests__/country/country-contract.test.ts` runs the same contract checks over it and over Greece.

### CountryProvider contract

Each provider declares what the country supports. The interface covers:

| Field                   | Purpose                                                                      |
| ----------------------- | ---------------------------------------------------------------------------- |
| `code`, `name`          | ISO country code + display name                                              |
| `capabilities`          | Feature flags (eInvoicing, taxProjection, vatReport, expenseClassification…) |
| `vatRates`              | Allowed VAT rates with default                                               |
| `validateTaxId`         | Regex / checksum for country VAT/tax ID                                      |
| `lookupCompany`         | Optional: public tax-authority lookup (AADE for GR, Gov.uk for UK, …)        |
| `documentTypes`         | Country-recognised document kinds (invoice / credit note / …)                |
| `requiredContactFields` | Country-specific contact fields (e.g. DE steueridentifikationsnummer)        |
| `lineItemExtensions`    | Per-country line-item extensions (e.g. withholding on service rows in GR)    |
| `taxRegimes`            | OSS, reverse-charge, exempt regimes the country understands                  |
| `numberingRules`        | Series / branch / prefix rules the country expects                           |
| `aiContext`             | System-prompt context for the AI agent                                       |
| `integrations`          | Array of `Integration` — e-invoicing, VAT-filing, authority connectors       |
| `mapGroupToTaxCode`     | Map the universal expense groups to the country's tax-code catalogue         |

### Integration contract

An `Integration` is a concrete connector (GR myDATA, DE XRechnung, ES Verifactu, ES TicketBAI, IT FatturaPA, FR Chorus Pro…). It implements whichever of these hooks make sense for the authority:

| Hook           | Purpose                                                          |
| -------------- | ---------------------------------------------------------------- |
| `validate`     | Pre-submission validation of an invoice / org                    |
| `submit`       | Push to the authority; returns an `externalId` + optional QR URL |
| `getStatus`    | Re-query the authority for a previously-submitted document       |
| `renderOnPdf`  | Return PDF blocks (e.g. QR + MARK) for the invoice PDF           |
| `settingsPage` | Integration's own settings at `/settings/integrations/{slug}`    |

All credentials, submissions, and inbound payloads flow through the three generic tables (`country_integration_credential`, `country_integration_submission`, `inbox_item`) — no country- or kind-specific columns anywhere in the schema.

### Runtime flow (invoice submission)

```
User issues a sale
  └─▶ send-document job
        └─▶ submitDocument({ orgId, documentId, userId })
              └─▶ provider of the organisation's country
                    └─▶ for each integration in provider.integrations:
                          ├─ claim a row in country_integration_submission
                          ├─ send with no database scope open
                          └─ record the outcome on that row
```

The core `submitDocument` service iterates `provider.integrations`; there are no `=== "GR"` branches outside provider code.

Direct submission is off by default. A deployment turns it on with `EINVOICING_DIRECT_SUBMISSION=on` (`true` and `1` also work; unset, empty and any other value mean off). While it is off, the submit and cancel services return a failed result with the stable code `DIRECT_SUBMISSION_DISABLED` without calling any integration, no job or retry sends anything, and the invoice and credit note pages hide the submission controls and status. Sending a document still sets its status and number and the PDF can be downloaded; no e-mail is sent. Waiting, failed and retryable documents are not sent, and a document the tax system already confirmed stays valid there: the cancel dialog says it must be cancelled there. Credential settings, test connection and inbound reads are not affected. Whether an operator may send documents to a tax system this way is for the operator to check. When it is on, the send dialogs and the invoice cancel dialog say that the document or the cancellation goes to the tax authority.

### UI slot pattern

- `/settings/integrations/[slug]` dispatches to `integration.settingsPage`.
- PDF template exposes regions (header / body / totals / footer / tail); each `renderOnPdf` result is placed in its declared region.
- AI system prompt composes: base prompt + `provider.aiContext` + each `integration.aiContext`.

### Translations

Each integration owns its UI strings under `integrations.<kind>.*` in `apps/web/messages/{locale}.json`. Example: `integrations.mydata.dashboard.outbound.title`, `integrations.xrechnung.settings.leitweg.label`.

### Adding a new country

Write a package under `packages/` that exports a `CountryProvider` (the contract is `@opentab/country-kit`), add it to `apps/web`'s dependencies and register it in `apps/web/lib/country/countries.ts`, then add its `integrations.<kind>.*` translation keys.

### Plugin marketplace

Future / optional (#145). Phases 1-3 build a clean `CountryProvider` + `Integration` contract, which is the only real prerequisite for a marketplace. The manifest/SDK/permissions layer is deliberately deferred until a concrete 3rd-party author needs it.

### Two-Layer Expense Category System

Expense categories use a universal-then-local architecture:

1. **Expense groups** (`expense_group` table) — universal groups with string keys (e.g. `office_supplies`, `travel`, `professional_services`, `purchases`, `salaries`). They are rows of the baseline migration, shared by all organisations.
2. **Expense categories** (`expense_category` table) — per-organisation categories linked to a group. An organisation without any gets its country's default names (`lib/expenses/category-seed.ts`).

Each country provider implements `mapGroupToTaxCode(groupId)` to map universal groups to country-specific tax deduction codes (e.g. Greek E3 codes, German SKR03/04). This allows the reporting and integration layers to derive tax treatment from the category without country-specific branching.

Each group also carries an accounting-classification `type` enum (`operating_expense` / `purchase` / `asset` / `other`) that drives P&L grouping and VAT-report splits. Every category under a group inherits its type; users don't pick a classification per-expense. A new group or a changed type is a migration.

---

## Reports & Data Aggregation

`apps/web/lib/reports/` contains the query and aggregation layer for financial reports.

### Query Layer

- `queries.ts` — core aggregation queries (revenue, expenses, net income, outstanding) scoped by org and date range
- `periods.ts` — period utilities (month/quarter/year boundaries, comparison periods)
- `types.ts` — shared TypeScript types for report data
- `tax/types.ts` — org tax settings; the projection types live in `@opentab/country-kit` (country-specific calculators live under `lib/country/providers/*`)
- `insights/` — insight cards made by plain rules over the same figures
- `export/` — report export utilities

### What the numbers mean (VAT basis)

`lib/reports/basis.ts` states what the queries count, built from the constants their SQL reads.

- **Revenue is net of VAT**: `SUM(tax_exclusive_total * exchange_rate)` over issued sale documents (`lib/reports/document-sql.ts`), credit notes subtracted, by issue date. A credit note reduces revenue once. A void invoice counts only when credit notes credit it in full: it then counts in its own period and the notes in theirs. Any other void invoice, and credit notes linked to it, count as nothing.
- **Expenses** are net of VAT only when the business reclaims VAT. `organisation.vat_registered` decides (true, false, or null = detect: the business has issued an invoice that charged VAT). A business that does not reclaim VAT keeps expenses at the full amount, because VAT paid is a cost for it. `resolveReclaimsVat()` in `vat-status.ts` is the one place that answers this.
- **Outstanding and overdue stay gross** (the open balance, what the client still owes) and count issued invoices.
- **VAT report**: output VAT counts the same documents as revenue and subtracts credit notes; base and VAT come from the stored line taxes, also for tax-inclusive prices. Input VAT comes from the same stored line taxes of bills, minus supplier credits: no rate is guessed.

### UI Components

`apps/web/components/reports/` contains the presentation layer:

- `kpi-card.tsx` — reusable KPI display card
- `insight-cards-row.tsx` — insight summary cards
- `period-selector.tsx` — month/quarter/year period picker
- `charts/` — Recharts-based chart components (revenue trend, expense breakdown, income comparison)

### Report Pages

- `/reports` — overview with KPIs and charts
- `/reports/pnl` — Profit & Loss statement
- `/reports/vat` — VAT input/output report
- `/reports/tax-projection` — Greek tax projection with bracket breakdown

---

## AI Integration

The AI layer uses the Vercel AI SDK. The base URL picks the package: OpenRouter, OpenAI, Anthropic and Google at their own addresses (`lib/ai/presets.ts`), anything else through OpenAI-compatible chat completions. Every call goes through the pinned fetch and the usage meter, and calls to OpenAI and OpenRouter send `store: false` (Anthropic, Google and compatible addresses are sent no such field). Each organisation configures their own API key and preferred model through encrypted settings (AES-256-GCM).

### Capabilities

| Feature             | Location                           | Description                                                      |
| ------------------- | ---------------------------------- | ---------------------------------------------------------------- |
| Receipt extraction  | `lib/expenses/ai-extraction.ts`    | OCR and structured data extraction from uploaded receipts        |
| Import column match | `lib/import/core/ai-match.ts`      | Suggests which column of an uploaded file is which field         |
| Chat assistant      | `lib/assistant/`, `components/ai/` | Conversational interface with function calling for financial Q&A |

### Chat Assistant Architecture

The AI assistant (`app/api/ai/chat/route.ts`) uses the Vercel AI SDK's `streamText` with function calling:

- **System prompt** (`lib/assistant/system-prompt.ts`) — provides org context, user role, and available capabilities
- **Tools** (`lib/assistant/tools.ts`) — the read-only insight queries (`lib/capabilities/areas/insights/`, the same queries as the report pages), the draft tools for roles that may write, and the country tools
- **Rate limiting** (`lib/rate-limit`) — per-org, per-user and sign-in limits in Redis, shared by every instance. Chat and MCP check a long window and a short burst window together (chat 20 per 60 s and 5 per 10 s, MCP 30 per 60 s and 10 per 10 s); sign-in and FX preview use one fixed window. Sign-in keys are an HMAC of the client address and path, so no address or reset token reaches Redis. When Redis is down every request is refused by default; the only exceptions are the session reads `/api/auth/get-session` and `/api/auth/list-sessions` (exact match) on the auth routes, and `/api/auth/sign-out`, which is never limited
- **Writing tools** — `createDraftInvoice` and `bookExpense` save nothing. Each stores a proposal (`create_invoice`, `create_bill`) and returns its id, also where the organisation lets writes run alone. The chat shows that proposal, the user can edit, approve or reject it, and approving runs the stored input through `execute`, with its audit row. A new message in the thread withdraws an open proposal. In the history the model reads, such a call answers with what became of the proposal (`withProposalOutcomes`), not with "waiting". The card of a new bill also names a booked one it may repeat (`areas/documents/same-bill.ts`). Issuing and sending are not tools. Nothing under `lib/assistant/tools/` imports the shared `db` or a writer of `lib/books`
- **Saved threads** (`lib/ai-threads/`, table `ai_chat_thread`) — each conversation is a row private to its user within one organisation (every query filters by `org_id` and `user_id`; a thread id of someone else answers 404). The server owns the history: the browser posts `{ id, message }` only, and `prepareTurn` merges that one message into the stored thread. From the browser it takes only the text of a new user message, so a replayed history cannot fake a tool result. The route reads its own copy of the stream to the end, so the thread gets the reply even when the browser stops reading. A disconnect cancels the model call and what was streamed so far is saved. Errors are logged by name or code only, never by message, since a message can quote the conversation. On end it re-reads the thread and writes only this turn's reply (by message id, after the message it answers) with a compare-and-set and a few retries, so two tabs on one thread keep each other's messages and a thread deleted meanwhile stays deleted. Caps: 50 threads per user and org; 100 messages and 512 KB per thread refuse only a new user message (413, with room kept for the reply). A reply to an accepted message is always stored, shortened with a note only past a far higher hard limit.
- **Client** (`components/ai/ai-chat-provider.tsx`) — one `useChat` instance with `DefaultChatTransport`, mounted above the sheet so closing the sheet keeps the conversation. Assistant text renders as it streams. A proposal card calls the proposal actions itself; the chat is not part of the decision
- **Markdown safety** (`components/ai/ai-markdown.tsx`) — model output is untrusted: images are dropped, raw HTML is skipped and links render as plain text with the URL shown
- **Mock model for e2e** (`lib/ai/mock-model.ts`) — `createAiProvider` returns a scripted `MockLanguageModelV4` only when `OPENTAB_E2E_MOCK_MODEL=1`. Only `playwright.config.ts` and `.github/workflows/e2e.yml` set it. The marker in the last user message picks the script (`[e2e:slow]`, `[e2e:error]`, `[e2e:expense]`, `[e2e:invoice:<contact id>]`, `[e2e:tool:<name>]` to run a catalogue tool, `[e2e:tool-fail]`)

Tools are role-scoped: accountants see different capabilities than owners. Tool calls render inline with the conversation as `tool-<name>` parts (`isToolUIPart`).

### Capability layer

Every server action and write route, and every assistant and MCP tool, runs a capability registered in `lib/capabilities/registry.ts`. `execute(name, input, ctx)` checks the surface and the permission (`lib/permissions`), parses the input, runs a query in a read-only tenant transaction or a command in a normal one (or as a dry run that rolls back), writes the audit row, and returns one `CapabilityResult`. A command on agent or MCP carries an idempotency key and a retry gets the first answer. Server actions are thin `runAction` wrappers; after-commit work (mail, queue) runs in hooks, and a job that must not be lost is saved with the command (`enqueueInTx`). The few actions and routes that are no capability (sign-in, the chat and MCP transports, approving a proposal, temporary and file uploads) are named with their reason in `EXEMPT` of `__tests__/capability-coverage.repo.test.ts`. Background jobs book through commands too: the worker runs job-only commands such as `book_source_record` with a context from `contextForJob`, and each write is audited with the job and the inbox item that caused it. Outside a command a job writes only what books nothing: received records, fetched files and the log of send attempts. Rules: `lib/capabilities/AGENTS.md`; how to add one: `.claude/skills/adding-capability/SKILL.md`.

### Assistant Tools (Capability Queries)

Outside AI apps get the generic tools (`describe`, `search`, `get`, `report`) over MCP, reads only; see [mcp.md](mcp.md). `toolOf(cap)` in `lib/capabilities/tools/catalogue.ts` maps a capability to its tool, and every MCP answer passes a strict parse of `mcp.output` (else `output`).

`lib/capabilities/areas/insights/` holds ten read-only capabilities that answer business questions with the same queries as the report pages (`lib/reports`): entity `insight`, operation `act`, effect `read`, risk R0, permission `books.read`, surfaces web, agent and mcp. One file per tool, listed in `areas/insights/index.ts` and in `lib/capabilities/registry.ts`. The chat and MCP reach them as `report(insight, <action>)`.

`areas/contact-search.ts` adds `search_contacts` (entity `contact`, operation `search`, agent and mcp). The assistant uses it to find the contact id for a draft (`search(contact)`). It matches the display name by words (case and Greek accents ignored) and a whole tax number or email, returns at most 5 rows with `id`, `name`, `type`, `exact` and `currency`, and adds `city` and the last 4 characters of a long tax number only when the user has to choose between rows. Email, phone, address and notes are never returned by the search.

**What the chat reads.** The chat has four shared tools, `describe`, `search`, `get` and `report`, and no write call among them; its two writing tools, the draft invoice and the expense, store a proposal that the user decides on a card. They reach every capability offered to the `agent` surface for the user's role: the ten insights, `search_contacts`, `get_contact`, `search_products`, `get_product` and `search_expense_categories`. A failure is the tool's result (`{ error: { code, message } }`), which the model can correct and the chat shows as failed (except a refused input, which only the model sees); an argument the tools do not know is refused by name. A turn has at most 12 model calls, and the last one gets no tool.

`get_contact` is the one read that can send personal details to the AI provider: with `fields` the assistant asks for any detail saved on one contact (name, company, email, phone, address, tax ID, tax office, payment terms, currency, language, notes), and the contact goes to the provider set in AI settings. It is chat only (never MCP) and one contact per call; notes come back marked as untrusted text. The notice "What goes to the AI provider" in AI settings says so (`settingsAi.privacy.chat`, en, el, es). Keep it in step when a read adds data; `contact-privacy-notice.test.ts` fails when `CONTACT_FIELDS` gains a field the notice does not cover.

- **One entry point.** `execute(name, rawInput, ctx)` from `@/lib/capabilities` checks the surface and the permission, parses the input, runs the handler in a read-only tenant transaction (`ctx.db` is that transaction), validates the output and caps it at 32 KB on the agent and MCP channels. It returns `{ ok: true, data }` or `{ ok: false, error: { code, message } }` and never throws for a business error; failures are logged as `capability.<code>`. Adapters (`tools/definitions.ts` with `createGenericTools(ctx, readRegistry)` for the chat, `adapters/mcp.ts` with `registerCapabilityTools(server, ctx)`) serve the registry for their channel; MCP serves the generic read tools only and hides every write; server code (dashboard widgets) calls `execute` too, so every caller gets identical numbers. Tools read the database only through `ctx.db`.
- **Context is never model input.** `ExecutionContext` (principal `{ orgId, userId, role }`, actor, channel, `org` `{ countryCode, baseCurrency, timeZone, locale }`, now, db) is built on the server by `contextForWeb()`, `contextForAgent()`, `contextForMcp()` or `contextForJob()` and closed over by the adapter. The schema the model sees has no org, user or role field. `todayFor(ctx)` gives today in the user's zone.
- **Basis on every output.** `meta` carries `currency`, `asOf`, `asOfDate` (in the user's time zone), `sources`, `lastSynced` and `basis` (date field, amounts with or without VAT, counted statuses, credit-note treatment). The basis and the tool descriptions read the constants in `lib/reports/basis.ts`, which the SQL in `lib/reports/queries.ts` also uses. To change what "revenue" or "unpaid" counts, change `basis.ts`.
- **Caveats.** `meta.caveats` lists known limits of a figure (an estimate, an assumption, data that is not modelled) as a fixed `code` plus English text. Add a code to `CAVEAT_TEXT` in `meta.ts` (`lib/capabilities/areas/insights/`) instead of writing the limit into prose. The list holds at most `MAX_CAVEATS` (16); the output schema fails past that. `get_tax_set_aside` is at the limit (its estimate caveats plus the fallback and two sync caveats), so one more code fails the schema.
- **Periods** go through `resolvePeriod` in `lib/reports` (`period.ts`, with `monthsBetween`; `todayInZone` is in `lib/iso-date.ts`): calendar months, quarters and years, comparison window one year earlier. Do not write another period parser.
- **Untrusted strings.** Names and numbers from third-party documents pass through `sanitizeUntrusted` and are declared with `untrustedText(max)` in the output schema (both in `lib/security`), so a tool that forgets to sanitize fails its own tests.
- **Tax set-aside.** `get_tax_set_aside` is a rough estimate, labelled as one in every field (`isEstimate`, a fixed `statement`, `rules.reviewStatus`, one caveat per assumption). It takes the brackets and EFKA table from the country provider (`taxRules` names the one year they are for) and runs `calculateTax`; the tool only adds the year to date (with the EFKA of the calendar months begun so far, not 12), the straight-line full year (12 months) and the status checks. Each status other than `ok` returns no tax amount. To change a rate, change the provider table, not the tool. A year after `taxRules.year` still gets an estimate from the latest rules, labelled with `rules.fallback` and the `tax_rules_prior_year` caveat; add the new year's rules before 1 January so the label is never needed. The pinned tax widget reads the same `rules.fallback` (`dashboard-widgets/build.ts`) and shows a line naming the rules year, so a change to the `rules` shape must update that schema and `components/dashboard/pinned-widgets.tsx`. The advance on next year's tax uses `greekAdvanceRate(taxYear)`, which is year-aware.
- **Accountant checklist.** `get_accountant_checklist` calls `getMonthChecklist`, the function the `/accountant` page uses, so counts, missing files and exceptions are the same. The default month and the future-month check use the user's time zone, like the other tools. Counts are exact and the lists show the first 15; the counts say how many more there are. It is read-only and returns no share data. Any role of the organisation can call it, as the page does. `tool-catalogue-contract.test.ts` runs every registered tool on an empty and a seeded organisation.

- **Audit.** Every command that runs through `execute` writes one `audit_event` row per attempt (`lib/capabilities/core/audit.ts`): who, channel, capability, entity, record id, outcome and a keyed hash of the input; a background job's row also names the job (`cause_job`, actor `system`, no user) and the inbox item that caused the write (`cause_inbox_item_id`). A job call that changed nothing writes no row. An `ok` row commits in the command's own transaction, so a command that cannot be recorded does not happen. A refusal (surface, permission, input, availability, `prepare`, handler, hook) is written after the rollback in a transaction of its own; if that write fails it is logged as `capability.audit_failed` and the caller still gets the refusal. A failed after-commit hook gives a second row. Queries, dry runs, unknown names and nested commands write nothing. No input, output or error text is stored, and `secretInput` commands store no hash. Not recorded yet: screens that do not use capabilities.
- **Idempotency keys.** An agent or MCP command carries a key (`ctx.idempotencyKey`); the web sends none. The call claims `idempotency_key` first in its transaction and stores its answer there; a retry gets that answer with `replayed: true` and runs nothing, writes no audit row. A hook failure is stored as the answer too, and the key is never released. While hooks run, the same key gives `conflict`. Keys are purged after 24 hours.

Adding a tool: write the definition with `defineCapability` in `areas/insights/` (snake_case `verb_noun` name, entity `insight`, effect `read`, every input optional or defaulted, object output with `meta`) and add it to `areas/insights/index.ts`; take numbers from `@/lib/reports` and the basis from `basis.ts`; use `untrustedText` for third-party strings; test it with two organisations and a hostile name; compare it with the matching report.

To print a tool's output for an organisation: `pnpm tsx scripts/run-tool.ts <tool> <org-slug> '<json>'` from `apps/web`; it runs `execute` as the organisation's first owner.

### Security

- API keys are encrypted at rest (AES-256-GCM) and never exposed to the client
- The chat route validates the session and org membership before every request
- Tools are read-only by default; a write waits as a proposal until the user approves it
- Rate limiting prevents runaway API costs

---

## Credential Encryption

Every country integration (myDATA, future FatturaPA, Chorus Pro, etc.) stores its per-org credentials in `country_integration_credential.config_json`. The storage layer uses a shared implementation in `apps/web/lib/security/crypto.ts`.

### Algorithm

- **AES-256-GCM** per field, with a random 12-byte IV and a 16-byte auth tag
- Key material: 32 bytes, loaded at runtime from the `ENCRYPTION_KEY` env var (hex-encoded)
- Wire format: `base64(iv) + ':' + base64(authTag) + ':' + base64(ciphertext)`
- Non-string values are JSON-serialised before encryption

### Opt-OUT encryption model

Each `Integration` declares `publicFields: string[]` listing the config keys that are safe to store in plaintext (environment flags, public endpoint IDs, VAT numbers). **Every other key is encrypted.** An integration author who adds a new field and forgets to list it gets encryption by default — the safer failure mode.

```ts
// Example — GR myDATA
configSchema = z.object({
  aadeUserId: z.string(), // public
  subscriptionKey: z.string(), // encrypted
  environment: z.enum(["sandbox", "production"]), // public
});
publicFields = ["aadeUserId", "environment"];
```

### Submit-time decryption

Credentials are decrypted only when the server invokes an integration's `submit()` or `validateCredentials()` — i.e. at the moment we need to call the tax authority on the user's behalf. The decrypted bundle never leaves the server; the browser only ever sees public-field values.

This is a **server-side trust boundary**. Users who need a stricter guarantee (end-to-end zero-knowledge) run the self-hosted build, which keeps everything in-process.

### Logging

`maskConfig(config, publicFields)` redacts every non-public field value to `"***"`. All log statements that touch a decrypted config MUST pass it through `maskConfig` first. Never log raw `configJson` or a decrypted bundle.

### Key rotation

Key rotation is not part of the current release.

Backups: `ENCRYPTION_KEY` MUST be stored separately from `pg_dump` output. A compromised backup with the key in the same tarball is equivalent to plaintext.
