# OpenTab

**The open-source financial platform for freelancers and startups.**

Invoice clients, track expenses, file taxes, and understand your finances — without calling your accountant for every question.

Self-hosted, privacy-first, and built for the EU.

## Key Features

### Invoicing & Quotes

Create professional invoices in seconds. Convert quotes to invoices with one click, set up recurring billing for retainer clients, and let AI draft the email for you. Auto-numbering, PDF generation, and full status tracking from draft to paid.

### Smart Expense Tracking

Snap a photo of a receipt and AI extracts the supplier, amounts, and tax details automatically. Expenses are matched to suppliers via VAT number, duplicates are caught by file hash, and recurring costs are tracked on autopilot. Forward receipts by email and they appear in your dashboard.

### Financial Reports & Insights

See how your business is doing at a glance — revenue trends, expense breakdowns, profit & loss, and VAT summaries. A Greek tax projection tool shows exactly what you'll owe with an interactive bracket slider. AI-generated insights surface trends you might miss.

### Greek E-Invoicing (myDATA)

Submit invoices directly to ΑΑΔΕ with automatic document type resolution, retry logic, and MARK number tracking. QR codes are embedded in your PDFs. Credentials are encrypted with AES-256-GCM.

### AI Assistant

Ask questions about your finances in plain language. The chat panel uses function calling to query your real data — revenue summaries, outstanding invoices, expense breakdowns — and responds with accurate, contextual answers.

### Contacts & Products

Manage your clients and suppliers with automatic VAT validation (Greek ΑΑΔΕ + EU VIES). Maintain a product catalogue with tax categories, default prices, and units. Country-aware features activate based on your tax ID.

### Built for You

- Dark + light themes with a full design system (glass effects and emerald accents)
- Shipped in English, Greek, and Spanish
- Responsive layout — sidebar on desktop, bottom nav on mobile
- One-command Docker setup for self-hosting
- CI/CD pipeline with automated formatting, linting, testing, and builds

## Tech Stack

| Layer     | Technology                                |
| --------- | ----------------------------------------- |
| Framework | Next.js 15 (App Router)                   |
| Auth      | Better Auth (email/password, self-hosted) |
| Database  | PostgreSQL 16 + Drizzle ORM               |
| UI        | shadcn/ui + Tailwind CSS v4               |
| PDF       | Gotenberg (Chromium-based)                |
| AI        | OpenRouter SDK (model-agnostic)           |
| Charts    | Recharts                                  |
| i18n      | next-intl                                 |
| Testing   | Vitest + PGlite + Playwright              |
| Monorepo  | Turborepo + pnpm workspaces               |

## Project Structure

```
opentab/
├── apps/web/              # Next.js application
│   ├── app/(app)/         # Authenticated pages (invoices, contacts, products, etc.)
│   ├── app/(auth)/        # Public auth pages (login, register)
│   ├── components/        # UI components (invoicing, layout, onboarding)
│   ├── lib/               # Business logic (country, invoicing, mydata)
│   └── messages/          # i18n translation files
├── packages/db/           # Drizzle ORM schema (synced via db:push)
├── e2e/                   # Playwright end-to-end tests
├── docker/                # Docker Compose (dev + production)
└── docs/                  # Design system, architecture, conventions
```

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 22+
- [pnpm](https://pnpm.io/) 10+
- [PostgreSQL](https://www.postgresql.org/) 16+

### Building from Source

1. **Clone the repository**:

   ```bash
   git clone https://github.com/Frontz-Technologies/opentab.git
   cd opentab
   ```

2. **Install dependencies**:

   ```bash
   pnpm install
   ```

3. **Create a PostgreSQL database**:

   ```bash
   createdb opentab_dev
   ```

   Or via `psql`:

   ```sql
   CREATE USER opentab WITH PASSWORD 'opentab_dev';
   CREATE DATABASE opentab_dev OWNER opentab;
   ```

4. **Configure environment**:

   ```bash
   cp docker/.env.sample apps/web/.env
   ```

   Edit `apps/web/.env` with your values:

   | Variable                       | Description                                                                             | Example                                                       |
   | ------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
   | `DATABASE_URL`                 | PostgreSQL connection string                                                            | `postgresql://opentab:opentab_dev@localhost:5432/opentab_dev` |
   | `BETTER_AUTH_SECRET`           | Random string for session signing                                                       | Generate with `openssl rand -base64 48`                       |
   | `NEXT_PUBLIC_APP_URL`          | Public URL of the app                                                                   | `http://localhost:3000`                                       |
   | `EINVOICING_DIRECT_SUBMISSION` | Optional. `off` turns off direct submission to country e-invoicing systems (default on) | `off`                                                         |

   See `docker/.env.sample` for all available options including email (Resend / SMTP) and Redis.

5. **Push the database schema**:

   ```bash
   pnpm db:push
   ```

6. **Start the dev server**:

   ```bash
   pnpm dev
   ```

   Open [http://localhost:3000](http://localhost:3000) to see the app.

### Try the demo

If you'd rather explore the app before adding your own data, turn on demo mode:

```bash
# macOS / Linux (bash/zsh)
export DEMO_SAMPLE_DATA_ENABLED=true
export NEXT_PUBLIC_DEMO_SAMPLE_DATA_ENABLED=true
pnpm dev
```

On Windows PowerShell, use `$env:DEMO_SAMPLE_DATA_ENABLED = "true"` (same for the `NEXT_PUBLIC_` one).

The login page will show a **"Try the demo"** card. One click provisions a demo user (`demo@opentab.dev`) with a realistic fictional business — contacts, products, ~48 invoices across 8 months, ~50 expenses — and signs you in. A persistent banner labels the org as sample data; Settings → Account exposes a **Reset demo** button to wipe + re-populate.

Leave these flags unset for any real-customer production deployment.

### Docker

#### Development

One command to start everything — PostgreSQL, Redis, schema migration, and the dev server:

```bash
docker compose -f docker/docker-compose.dev.yml up
```

Source code is mounted as a volume so changes are reflected immediately. Open [http://localhost:3000](http://localhost:3000).

#### Production

A production compose file is included with Caddy for automatic HTTPS:

```bash
cd docker
cp .env.sample .env
```

Edit `.env` with your domain and production credentials. Before starting Caddy
for network users, follow [Auth ingress setup](docs/auth-ingress.md#network-access-through-a-trusted-reverse-proxy):
keep the app port private, configure Caddy to replace incoming `X-Forwarded-For`,
and set `TRUSTED_PROXIES` to your proxy addresses. Leave it blank only for
local-only access, where all users share one sign-in limit.

```bash
docker compose up -d --build
```

Services:

- **app** — Next.js production server (auto-migrates DB on start)
- **postgres** — PostgreSQL 16 with persistent volume
- **redis** — Redis 7 with persistent volume
- **caddy** — Reverse proxy with automatic HTTPS (ports 80/443)

#### HTTPS

See [Auth ingress setup](docs/auth-ingress.md) for local-only access and per-client sign-in limits behind a trusted reverse proxy.

Serve OpenTab over HTTPS. The recommended setup is a reverse proxy in front of the app that terminates TLS, with `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL` set to the `https://` address.

OpenTab still runs over plain HTTP, for example on a LAN at `http://nas.lan:3000`, but everything crosses the network unencrypted: passwords, session cookies and the tax-authority keys stored under Settings. In that case the app shows a warning banner on every page and logs a `[security]` warning at startup. `http://localhost` and `http://127.0.0.1` count as secure and show no warning.

**Caddy** (bundled in `docker/docker-compose.yml`). Set `DOMAIN` in `docker/.env` to a public domain and Caddy gets a Let's Encrypt certificate. For a LAN-only host, Caddy can issue a certificate from its own local CA instead. Trust that CA on your devices:

```caddyfile
nas.lan {
	tls internal
	reverse_proxy app:3000
}
```

**Traefik**. If Traefik already fronts your other services, add labels to the `app` service instead of running Caddy:

```yaml
app:
  labels:
    - traefik.enable=true
    - traefik.http.routers.opentab.rule=Host(`opentab.example.com`)
    - traefik.http.routers.opentab.entrypoints=websecure
    - traefik.http.routers.opentab.tls.certresolver=letsencrypt
    - traefik.http.services.opentab.loadbalancer.server.port=3000
```

Session cookies follow `NEXT_PUBLIC_APP_URL`: an `https://` URL gives `Secure` cookies, an `http://` URL gives non-`Secure` cookies so login works over plain HTTP. Change the URL when you add or remove the proxy.

### Testing

```bash
# Run all unit tests (uses PGlite — no external database needed)
pnpm test

# Run tests for a specific package
pnpm --filter @opentab/db test
pnpm --filter @opentab/web test

# Run end-to-end tests (requires PostgreSQL + Redis running)
pnpm e2e
```

## Roadmap

| Phase | Description                                                | Status |
| ----- | ---------------------------------------------------------- | ------ |
| 1     | Foundation — Auth, dashboard, settings, design system      | Done   |
| 2     | Contacts & Products — CRUD, VAT lookup, country support    | Done   |
| 3     | Invoicing — Creation, PDF, AI emails, quotes, recurring    | Done   |
| 4     | myDATA — Greek e-invoicing, transmission, MARK/QR          | Done   |
| 5     | Expenses — AI extraction, categories, recurring, email     | Done   |
| 6     | Reports — KPIs, charts, P&L, VAT, tax projection           | Done   |
| 7     | AI Assistant — Chat panel, function calling, financial Q&A | Done   |
| 8     | Country plugin API — pluggable per-country tax & filings   | Done   |

## Documentation

- [Design System](docs/DESIGN.md) — colours, typography, components
- [Architecture](docs/ARCHITECTURE.md) — system design, data flow, key decisions
- [Conventions](docs/CONVENTIONS.md) — code style, testing, git workflow

## License

AGPLv3 — see [LICENSE](LICENSE) for details.
