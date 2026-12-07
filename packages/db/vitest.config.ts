import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Off by default; CI runs `pnpm test -- --coverage`. Functions stay low
    // because Drizzle `relations()` callbacks only run when queried.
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
