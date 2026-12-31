import { defineConfig } from "vitest/config";
import path from "path";

/** Live model conversations only; never part of `pnpm test`. */
export default defineConfig({
  test: {
    globals: true,
    env: { BETTER_AUTH_SECRET: "test-secret-for-capability-input-hash" },
    environment: "node",
    include: [
      "__tests__/assistant-eval/*.live.ts",
      "__tests__/receipt-eval/*.live.ts",
    ],
    pool: "forks",
    maxWorkers: 1,
  },
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      "server-only": path.resolve(__dirname, "__tests__/stubs/server-only.ts"),
    },
  },
});
