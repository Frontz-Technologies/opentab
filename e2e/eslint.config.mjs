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
  "00-demo-mode.spec.ts",
  "01-auth.spec.ts",
  "02-contacts.spec.ts",
  "03-products.spec.ts",
  "04-navigation.spec.ts",
  "05-invoices.spec.ts",
  "06-expenses.spec.ts",
  "07-dashboard-kpis.spec.ts",
  "08-reports.spec.ts",
  "09-settings.spec.ts",
  "10-invoice-pdf.spec.ts",
  "11-invoice-activity.spec.ts",
  "12-credit-notes.spec.ts",
  "12-invoice-number-deferral.spec.ts",
  "13-invoice-numbering-settings.spec.ts",
  "13-job-queue.spec.ts",
  "14-import-contacts.spec.ts",
  "15-import-credit-notes.spec.ts",
  "16-import-wizard.spec.ts",
  "17-expense-form-polish.spec.ts",
  "18-dashboard-insights.spec.ts",
  "19-multi-currency-expense.spec.ts",
  "20-expenses-create-like-this.spec.ts",
  "21-business-lookup.spec.ts",
  "22-supplier-combobox.spec.ts",
  "23-asterisk-hint.spec.ts",
  "24-password-reveal.spec.ts",
  "25-last-year-preset.spec.ts",
  "26-org-email.spec.ts",
  "27-line-items-insecure-context.spec.ts",
  "28-insecure-connection-banner.spec.ts",
  "29-mobile-nav.spec.ts",
  "30-form-fields.spec.ts",
  "31-expense-receipt-vat.spec.ts",
  "32-ai-chat-streaming.spec.ts",
  "33-ai-chat-threads.spec.ts",
  "33-auth-rate-limit.spec.ts",
  "33-dashboard-cards-fit.spec.ts",
  "33-mcp-discovery.spec.ts",
  "33-money-input.spec.ts",
  "34-documents-exceptions.spec.ts",
  "35-accountant-package.spec.ts",
  "36-mailbox-settings.spec.ts",
  "39-reports-net-of-vat.spec.ts",
  "40-report-date-buttons-zones.spec.ts",
  "41-ai-provider-settings.spec.ts",
  "44-vat-period-setting.spec.ts",
  "45-expense-edit.spec.ts",
  "45-tax-profile-setting.spec.ts",
  "46-expense-pdf-status.spec.ts",
  "46-one-number-per-fact.spec.ts",
  "47-mydata-sync-status.spec.ts",
  "48-documents-unread-mail.spec.ts",
  "48-mydata-sync-controls.spec.ts",
  "49-mydata-mark-paid.spec.ts",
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
