import { defineConfig, devices } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Generate a single RUN_ID for the whole test invocation, set it as an
// env var, and let helpers.ts read it. Setting it here (at config
// module load) guarantees it exists before workers spawn and is
// inherited via `process.env`. Workers re-evaluate `helpers.ts` per
// spec file, so generating the ID inside helpers would produce a
// different value per spec and defeat the cross-spec user share.
// See #178 / PR #179 tester regression.
process.env.OPENTAB_E2E_RUN_ID ??= randomUUID().slice(0, 8);
console.log(`[playwright] run id = ${process.env.OPENTAB_E2E_RUN_ID}`);

// Local runs get their own database and port so e2e never writes into the
// developer's working `opentab_dev` or attaches to their `pnpm dev` on 3000.
// CI sets its own service DB and starts its own app on 3000, so it is
// untouched. global-setup.ts reads E2E_DATABASE_URL to create and migrate
// the local database.
// Use 3200 to avoid `pnpm dev` on 3000 and Gotenberg on 3100.
const LOCAL_E2E_PORT = 3200;
const LOCAL_E2E_DB_URL =
  "postgresql://opentab:opentab_dev@localhost:5432/opentab_e2e";
const LOCAL_E2E_BASE_URL = `http://localhost:${LOCAL_E2E_PORT}`;
if (!process.env.CI) {
  process.env.E2E_DATABASE_URL = LOCAL_E2E_DB_URL;
  process.env.E2E_BASE_URL = LOCAL_E2E_BASE_URL;
  // The server inherits it, and the seeds encrypt with the same key.
  process.env.ENCRYPTION_KEY ||= "0".repeat(64);
}

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // A test that passes only on a retry fails the run in CI: it is flaky.
  failOnFlakyTests: !!process.env.CI,
  // Stop slightly before the CI job timeout (45 min) so the report is always written.
  globalTimeout: process.env.CI ? 40 * 60_000 : undefined,
  workers: 1,
  // Raise the default per-test/hook timeout from 30s. Specs 05–09
  // beforeAll hooks do a full sign-in redirect chain on first compile;
  // under Colima dev-VM latency this can exceed 30s and the fired
  // timeout tears down the context mid-POST, surfacing as
  // "apiRequestContext.post: Target page, context or browser has been
  // closed" on /api/auth/sign-in/email. See #179 tester follow-up.
  timeout: 60_000,
  // CI keeps an HTML report too, uploaded as a workflow artifact.
  reporter: process.env.CI
    ? [
        ["list"],
        ["github"],
        ["html", { open: "never" }],
        // Read by scripts/flaky-report.mjs in the e2e workflow.
        ["json", { outputFile: "test-results/results.json" }],
      ]
    : "html",
  use: {
    baseURL: process.env.E2E_BASE_URL || "http://localhost:3000",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // Video needs the Playwright ffmpeg binary, which CI does not install (system Chrome is used). Failures keep screenshots and a retry trace.
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: "chrome", headless: true },
    },
    // CI runs desktop only for now; mobile-chromium is a follow-up.
    ...(process.env.CI
      ? []
      : [
          {
            name: "mobile-chromium",
            use: { ...devices["Pixel 5"], channel: "chrome", headless: true },
          },
        ]),
  ],
  webServer: process.env.CI
    ? undefined
    : {
        // Run tests against a built + `next start` app, NOT `next dev`.
        // Tester iteration at SHA 4985901 confirmed a 10× speedup on
        // list-page navigations (demo-mode spec 120 s timeout → 9.4 s
        // PASS) because `next start` serves pre-compiled routes instead
        // of paying 5–20 s per-route cold compile on first visit.
        //
        // `env` below applies to both the build and the start. NEXT_PUBLIC_*
        // values are baked in at build time.
        command:
          "pnpm --filter @opentab/web build && pnpm --filter @opentab/web start",
        env: {
          DATABASE_URL: LOCAL_E2E_DB_URL,
          BETTER_AUTH_SECRET: "e2e-test-secret-at-least-32-chars!",
          // The app listens on localhost behind no proxy. Trusting it makes the
          // X-Forwarded-For header count, so each test account (e2e/fixtures.ts)
          // signs up from its own address.
          TRUSTED_PROXIES: "127.0.0.1",
          NEXT_PUBLIC_APP_URL: LOCAL_E2E_BASE_URL,
          PORT: String(LOCAL_E2E_PORT),
          // Own build dir: `next build` into .next would break a running `next dev`.
          NEXT_DIST_DIR: ".next-e2e",
          REDIS_URL: "redis://localhost:6379",
          DEMO_SAMPLE_DATA_ENABLED: "true",
          FEATURE_AI_CHAT: "on",
          FEATURE_MCP: "on",
          // No mail server, also when the shell names one.
          EMAIL_SMTP_HOST: "",
          // The specs show seeded myDATA rows. None of them presses a send button.
          EINVOICING_DIRECT_SUBMISSION: "on",
          // Scripted chat model, so the chat works with no real key. The mock
          // is reachable only with OPENTAB_E2E_MOCK_MODEL=1. No deployment key
          // here: it would hide the provider fields on the AI settings page.
          // The chat spec saves a dummy key through that page instead.
          OPENTAB_E2E_MOCK_MODEL: "1",
          // The test-connection spec talks to a fake provider on 127.0.0.1.
          AI_ALLOW_PRIVATE_BASE_URL: "true",
          AI_MODEL_CHAT: "e2e-mock",
          AI_ENCRYPTION_KEY:
            "1111111111111111111111111111111111111111111111111111111111111111",
        },
        url: LOCAL_E2E_BASE_URL,
        // An existing server may be connected to a different database.
        reuseExistingServer: false,
        // Accommodate first-time build: pnpm build + .next compile ≈ 1–2 min.
        timeout: 300_000,
      },
});
