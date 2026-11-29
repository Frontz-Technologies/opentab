import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["__tests__/**/*.test.{ts,tsx}"],
    // Off by default; CI runs `pnpm test -- --coverage`. Thresholds sit just
    // under the measured baseline so coverage can only go up. Raise them
    // when it does.
    coverage: {
      provider: "v8",
      include: ["lib/**", "app/**/actions.ts"],
      reporter: ["text-summary", "html"],
      thresholds: { statements: 59, branches: 47, functions: 69, lines: 60 },
    },
    // PGlite WASM instances collide when too many run concurrently.
    // Cap the thread pool so total memory pressure stays bounded.
    pool: "threads",
    maxWorkers: 4,
  },
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
