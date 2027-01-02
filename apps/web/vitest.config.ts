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
    // Thresholds sit just under the measured baseline: raise them when it
    // rises.
    coverage: {
      provider: "v8",
      include: ["lib/**", "app/**/actions.ts"],
      reporter: ["text-summary", "html"],
      thresholds: { statements: 59, branches: 47, functions: 69, lines: 60 },
    },
    // Each PGlite instance is memory and CPU heavy, so use half the cores: more
    // made tests time out next to a dev server.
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
