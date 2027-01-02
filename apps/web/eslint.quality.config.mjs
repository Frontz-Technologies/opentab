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

const config = [
  // Only defined here, so the disable directives of `pnpm lint` resolve.
  {
    plugins: {
      "opentab-comments": {
        rules: {
          "max-comment-lines": require("./eslint-rules/max-comment-lines.cjs"),
        },
      },
    },
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
  {
    ignores: [
      "components/ui/**",
      ".next/**",
      ".next-e2e/**",
      "coverage/**",
      "node_modules/**",
      "**/*.d.ts",
      "next-env.d.ts",
      "__tests__/**",
      "e2e/**",
      // Sample-data seeder and a Zod v3/v4 compat shim: long and branchy by nature.
      "lib/demo/**",
      "lib/country/schema-introspect.ts",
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
      // 20, not 15: `??` and `||` chains in form-data mapping inflate the score
      // without real branching.
      complexity: ["warn", 20],
      "max-lines": [
        "warn",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
      // 120 for .ts: a long function there usually mixes concerns.
      "max-lines-per-function": [
        "warn",
        { max: 120, skipBlankLines: true, skipComments: true },
      ],
      "max-depth": ["warn", 4],
    },
  },
  {
    // 200 for .tsx: React pages and forms are long linear JSX.
    files: ["**/*.tsx"],
    rules: {
      "max-lines-per-function": [
        "warn",
        { max: 200, skipBlankLines: true, skipComments: true },
      ],
    },
  },
];

export default config;
