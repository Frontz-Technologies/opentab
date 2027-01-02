import { type FullConfig, request } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

// `postgres` is an ESM dependency of packages/db: take require()'s default export.
// No `import.meta`: Playwright compiles to CJS, and it would load the file as ESM.
function loadPostgres(rootDir: string) {
  const mod = createRequire(path.join(rootDir, "packages/db/package.json"))(
    "postgres",
  );
  return mod.default ?? mod;
}

/**
 * Creates and migrates the local `opentab_e2e` database and refuses any other name.
 * CI has its own database and skips this (`E2E_DATABASE_URL` is local only).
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
 * `next dev` compiles a route on first hit, which can pass 45 s and time out the first specs.
 * Warm them with throwaway requests; failures of dummy payloads do not matter.
 */
const WARMUP_ROUTES: Array<{
  method: "GET" | "POST";
  path: string;
  data?: unknown;
}> = [
  { method: "GET", path: "/login" },
  { method: "GET", path: "/register" },
  { method: "GET", path: "/dashboard" },
  // Signed-in routes too: unauthenticated GETs redirect to /login but still compile them.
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
      // 4xx on dummy payloads is expected; log anything else, such as a refused connection.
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
