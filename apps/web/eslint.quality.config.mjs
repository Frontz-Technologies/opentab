// Report-only complexity and size rules. Kept out of eslint.config.mjs so the
// `--max-warnings` ceiling of `pnpm lint` is unaffected. Run: pnpm quality
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const nextConfig = require("eslint-config-next");

// Reuse the TypeScript parser setup from eslint-config-next, as eslint.config.mjs does.
const tsConfig = nextConfig.find(
  (c) => c.languageOptions?.parser?.meta?.name === "typescript-eslint/parser",
);
if (!tsConfig) {
  throw new Error("TypeScript parser config not found in eslint-config-next");
}

export default [
  {
    ignores: [
      "components/ui/**",
      ".next/**",
      "node_modules/**",
      "**/*.d.ts",
      "next-env.d.ts",
      "__tests__/**",
      "e2e/**",
    ],
  },
  {
    files: [
      "app/**/*.{ts,tsx}",
      "components/**/*.{ts,tsx}",
      "lib/**/*.{ts,tsx}",
    ],
    languageOptions: tsConfig.languageOptions,
    // Registered with no rules enabled, so existing
    // `eslint-disable react-hooks/...` comments don't report as unknown rules.
    plugins: {
      "react-hooks": nextConfig.find((c) => c.plugins?.["react-hooks"]).plugins[
        "react-hooks"
      ],
    },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: {
      complexity: ["warn", 15],
      "max-lines": [
        "warn",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
      "max-lines-per-function": [
        "warn",
        { max: 120, skipBlankLines: true, skipComments: true },
      ],
      "max-depth": ["warn", 4],
    },
  },
];
