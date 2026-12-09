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

// Shrink-only: delete a line when its spec moves to ./fixtures, never add one.
// fixtures.ts itself builds on the base `test`.
const LEGACY_SPECS = [
  "44-vat-period-setting.spec.ts",
  "45-expense-edit.spec.ts",
  "45-tax-profile-setting.spec.ts",
  "46-expense-pdf-status.spec.ts",
  "46-one-number-per-fact.spec.ts",
  "47-mydata-sync-status.spec.ts",
  "48-documents-unread-mail.spec.ts",
  "48-mydata-sync-controls.spec.ts",
  "50-mcp-flow.spec.ts",
  "51-chat-tool-results.spec.ts",
  "51-greek-label-font.spec.ts",
  "52-mydata-credit-notes.spec.ts",
  "52-phone-layout.spec.ts",
  "fixtures.ts",
];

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
