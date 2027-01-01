import { type FullConfig, request } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

// `postgres` is a dependency of packages/db, not of the root. It ships as
// ESM, so require() returns the module namespace: take its default export.
// No `import.meta`: Playwright compiles this file to CJS, and `import.meta`
// makes Node load it as ESM ("exports is not defined").
function loadPostgres(rootDir: string) {
  const mod = createRequire(path.join(rootDir, "packages/db/package.json"))(
    "postgres",
  );
  return mod.default ?? mod;
}

/**
 * Creates the local e2e database if missing and applies the migrations to it.
 * `E2E_DATABASE_URL` is set by playwright.config.ts for local runs only, so
 * CI (which has its own service DB) skips this. Only touches the
 * `opentab_e2e` database: it refuses any other name.
 */
async function prepareLocalDatabase(
  url: string,
  rootDir: string,
): Promise<void> {
  const postgres = loadPostgres(rootDir);
  const target = new URL(url);
  const name = target.pathname.slice(1);
  if (name !== "opentab_e2e") {
    throw new Error(
      `[e2e global-setup] refusing to prepare database "${name}"`,
    );
  }
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const rows = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (rows.length === 0) await sql.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await sql.end();
  }
  execFileSync("pnpm", ["--filter", "@opentab/db", "db:migrate"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

/**
 * Warm Next.js dev-mode routes before any spec runs.
 *
 * `next dev` compiles each route on first hit; a cold `/login` or
 * `/api/auth/sign-in/email` compile commonly exceeds 45 s on the
 * Colima dev VM. Playwright has no awareness of compile state, so
 * `e2e/01-auth.spec.ts`'s first `page.goto("/login")` times out, and
 * every downstream spec's `beforeAll` cascades (`registerTestUser` /
 * `loginTestUser` hit cold auth endpoints and fail).
 *
 * This setup fires throwaway requests at each cold route so Next has
 * compiled them before any test runs. We do not care whether the
 * requests succeed — dummy POST payloads will fail auth validation
 * and that is fine; only the compile is needed.
 */
const WARMUP_ROUTES: Array<{
  method: "GET" | "POST";
  path: string;
  data?: unknown;
}> = [
  { method: "GET", path: "/login" },
  { method: "GET", path: "/register" },
  { method: "GET", path: "/dashboard" },
  // Auth-gated routes that specs navigate to after login. Cold-compile
  // on first visit otherwise lands inside a spec's test body and blows
  // the test timeout. Unauthenticated GETs get redirected to /login,
  // which is fine — middleware + the page component still compile.
  { method: "GET", path: "/inbox" },
  { method: "GET", path: "/products" },
  { method: "GET", path: "/contacts" },
  { method: "GET", path: "/invoices" },
  { method: "GET", path: "/quotes" },
  { method: "GET", path: "/quotes/new" },
  { method: "GET", path: "/expenses" },
  { method: "GET", path: "/settings/integrations/ai" },
  { method: "GET", path: "/settings/periods" },
  {
    method: "POST",
    path: "/api/auth/sign-up/email",
    data: {
      email: "warmup@invalid",
      password: "warmup-noop",
      name: "Warmup",
      country: "GR",
      currency: "EUR",
      timeZone: "Europe/Athens",
    },
  },
  {
    method: "POST",
    path: "/api/auth/sign-in/email",
    data: { email: "warmup@invalid", password: "warmup-noop" },
  },
];

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (process.env.E2E_DATABASE_URL) {
    // Playwright's rootDir is the configured testDir (`e2e`).
    const repoRoot = path.resolve(config.rootDir, "..");
    await prepareLocalDatabase(process.env.E2E_DATABASE_URL, repoRoot);
  }
  const baseURL = config.projects[0]?.use?.baseURL ?? "http://localhost:3000";
  const ctx = await request.newContext({ baseURL, timeout: 120_000 });
  const startedAt = Date.now();

  for (const r of WARMUP_ROUTES) {
    try {
      if (r.method === "GET") {
        await ctx.get(r.path);
      } else {
        await ctx.post(r.path, { data: r.data });
      }
    } catch (err) {
      // Auth-validation failures on dummy payloads (400/422) are
      // expected and swallowed silently — the HTTP call already forced
      // Next.js to compile the route, which is all we need. Log
      // anything else (connection refused, DNS failure, timeout) so a
      // real misconfiguration doesn't fail quietly.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/\b(40\d|41\d|42\d)\b/.test(msg)) {
        console.warn(
          `[e2e global-setup] ${r.method} ${r.path} warmup warning: ${msg}`,
        );
      }
    }
  }

  await ctx.dispose();
  const durationMs = Date.now() - startedAt;
  console.log(
    `[e2e global-setup] warmup complete in ${durationMs} ms ` +
      `(${WARMUP_ROUTES.length} routes)`,
  );
}
