import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    env: {
      BETTER_AUTH_SECRET: "test-secret-for-sessions-and-share-links",
      ENCRYPTION_KEY: "ab".repeat(32),
    },
    environment: "node",
    // Many tests fill an in-process PostgreSQL. With coverage on a slow CI
    // machine that takes more than the default 5 seconds.
    testTimeout: 30_000,
    // Inputs that no import shows: a change here runs every test with --changed.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      "**/pnpm-lock.yaml",
      "**/pnpm-workspace.yaml",
      "**/tsconfig*.json",
      "**/patches/**",
      "**/packages/db/migrations/**",
      "**/packages/db/src/test-utils.ts",
      "**/packages/country-gr/test/fixtures/**/*.xml",
    ],
    include: ["__tests__/**/*.test.{ts,tsx}"],
    setupFiles: [
      "__tests__/setup/no-demo-organisations.ts",
      "__tests__/setup/no-outside-network.ts",
    ],
    // Off by default; the merge queue and main run `pnpm test -- --coverage`.
    // Thresholds sit just under the measured baseline so coverage can only go
    // up. Raise them when it does.
    coverage: {
      provider: "v8",
      include: ["lib/**", "app/**/actions.ts"],
      reporter: ["text-summary", "html"],
      thresholds: { statements: 59, branches: 47, functions: 69, lines: 60 },
    },
    // PGlite WASM instances collide when too many run concurrently, and each
    // one is memory and CPU heavy. Cap the thread pool at half the cores: a
    // fixed 4 took every core of a 4-core laptop, so tests timed out while a
    // dev server was also running.
    pool: "threads",
    maxWorkers: "50%",
  },
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      "server-only": path.resolve(__dirname, "__tests__/stubs/server-only.ts"),
    },
  },
});
