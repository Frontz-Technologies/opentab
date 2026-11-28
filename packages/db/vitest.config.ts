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
      thresholds: { statements: 95, branches: 88, functions: 5, lines: 95 },
    },
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    hookTimeout: 30000,
    testTimeout: 10000,
  },
});
