import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Inputs that no import shows: a change here runs every test with --changed.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      "**/pnpm-lock.yaml",
      "**/pnpm-workspace.yaml",
      "**/tsconfig*.json",
      "**/patches/**",
      "**/packages/db/migrations/**",
      "**/packages/db/src/test-utils.ts",
      "**/packages/db/drizzle.config.ts",
    ],
    include: ["src/**/*.test.ts"],
    // Off by default; the merge queue and main run `pnpm test -- --coverage`.
    // Functions stay low because Drizzle `relations()` callbacks only run when
    // queried.
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary", "html"],
      thresholds: { statements: 58, branches: 99, functions: 37, lines: 58 },
    },
    pool: "forks",
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 10000,
  },
});
