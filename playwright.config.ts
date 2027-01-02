import { defineConfig, devices } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Set here, before workers spawn: they re-evaluate `helpers.ts` per spec, so an
// id made there would differ and break the shared user.
process.env.OPENTAB_E2E_RUN_ID ??= randomUUID().slice(0, 8);
console.log(`[playwright] run id = ${process.env.OPENTAB_E2E_RUN_ID}`);

// Local runs use their own database and port (3200: not `pnpm dev` or
// Gotenberg), so e2e never writes into the developer's data. CI is untouched.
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
  // First-compile sign-in can exceed 30s on a slow dev VM, and the timeout then
  // kills the context mid-POST.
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
        // `next start`, not `next dev`: cold compile per route is far slower.
        // `env` covers build and start; NEXT_PUBLIC_* is baked in at build.
        command:
          "pnpm --filter @opentab/web build && pnpm --filter @opentab/web start",
        env: {
          DATABASE_URL: LOCAL_E2E_DB_URL,
          BETTER_AUTH_SECRET: "e2e-test-secret-at-least-32-chars!",
          // No proxy on localhost: trusting it makes X-Forwarded-For count, so
          // each test account signs up from its own address.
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
          // Scripted model, reachable only with this flag. No deployment key:
          // it would hide the provider fields in AI settings.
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
