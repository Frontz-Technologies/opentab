// Lint for e2e/. Run with `pnpm lint:e2e` (it borrows the eslint install and
// TypeScript parser of apps/web; the root has neither).
//
// Specs take `test` from ./fixtures, so each test gets its own account and
// waits for hydration. Importing `test` from "@playwright/test" is an error.
import { createRequire } from "node:module";

const require = createRequire(
  new URL("../apps/web/package.json", import.meta.url),
);
// Block 1 of eslint-config-next is the TypeScript parser setup.
const tsParser = require("eslint-config-next")[1];

// Only fixtures.ts is allowed: it builds on the base `test`. Never add a spec.
const LEGACY_SPECS = ["fixtures.ts"];

export default [
  { ...tsParser, files: ["**/*.ts"] },
  {
    files: ["**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ["@playwright/test", "playwright/test"].map((name) => ({
            name,
            importNames: ["test", "default"],
            message:
              'Import `test` from "./fixtures": it gives every test its own account and waits for hydration.',
          })),
        },
      ],
    },
  },
  {
    files: LEGACY_SPECS.map((name) => `**/${name}`),
    rules: { "no-restricted-imports": "off" },
  },
];
