import { createRequire } from "module";

const require = createRequire(import.meta.url);
const noSharedDbImport = require("./eslint-rules/no-shared-db-import.cjs");
const noCountryPackageImport = require("./eslint-rules/no-country-package-import.cjs");
const nextConfig = require("eslint-config-next");
const noUnscopedOrgQuery = require("./eslint-rules/no-unscoped-org-query.cjs");
const boundaries = require("eslint-plugin-boundaries");
const realDateSelectors = require("./eslint-rules/real-date-selectors.cjs");
const { layerPolicies } = require("./lib-layers.cjs");

// Modules on the strict-list get the boundary rule at error level.
// Add a module here when its migration to the deep-module pattern lands.
// See docs/CONVENTIONS.md "Module Structure" (added in a later task).
// Kept out of tenancy's index; opentab-db/no-shared-db-import lists who may import them.
const TENANCY_GUARDED_ENTRIES = {
  from: { type: "lib-module" },
  allow: {
    to: {
      type: "lib-module",
      captured: { name: "tenancy" },
      internalPath: "@(system|backup).ts",
    },
  },
};

const STRICT_LIB_MODULES = [
  "logging",
  "security",
  "sentry",
  "storage",
  "fx",
  "net-safety",
  "ai-threads",
  "inbox",
  "accountant-package",
  "mailbox",
  "mcp",
  "document-fetch",
  "dashboard-widgets",
  "permissions",
  "capabilities",
  "books",
  "tenancy",
  "rate-limit",
  "ai-usage",
  "redis",
  "contacts",
  "text-search",
  "company",
  "files",
  "document-files",
  "assistant",
  "geo",
  "reports",
  "activities",
  "validation",
  "config",
  "entities",
  "expenses",
  "import",
  "ai",
  "ai-shared",
  "email",
  "demo",
  "business-lookup",
  "backup",
  "jobs",
  "currency",
  "invoicing",
];

// Flat config replaces rule options per file, so every no-restricted-imports
// block repeats these paths.
const RESTRICTED_IMPORT_PATHS = [
  {
    name: "decimal.js",
    message: "Import Money from @/lib/books instead.",
  },
];

const eslintConfig = [
  ...nextConfig,
  // eslint-config-next ignores .next only; the local e2e build uses .next-e2e.
  { ignores: [".next-e2e/**"] },
  {
    rules: {
      // False positive in App Router — this rule is for Pages Router _document.js
      "@next/next/no-page-custom-font": "off",
    },
  },
  {
    // Semantic design tokens only. See the applying-design-system skill.
    plugins: {
      "opentab-design": {
        rules: {
          "no-hardcoded-colors": require("./eslint-rules/no-hardcoded-colors.cjs"),
        },
      },
    },
    ignores: ["__tests__/**", "e2e/**"],
    rules: { "opentab-design/no-hardcoded-colors": "error" },
  },
  {
    // Legacy forms that still use `.btn-gradient`. Shrink-only list: remove
    // a file when its button moves to the default Button; never add one.
    files: [
      "app/(app)/contacts/new/contact-form.tsx",
      "app/(app)/products/new/product-form.tsx",
      "app/(app)/settings/account/account-form.tsx",
      "app/(app)/settings/appearance/appearance-form.tsx",
      "app/(app)/settings/general/general-form.tsx",
      "app/(app)/settings/organisation/company-form.tsx",
    ],
    rules: { "opentab-design/no-hardcoded-colors": "off" },
  },
  {
    plugins: {
      "cross-org-scope": {
        rules: {
          "no-unscoped-org-query": noUnscopedOrgQuery,
        },
      },
    },
    rules: {
      "cross-org-scope/no-unscoped-org-query": "error",
    },
    // Tests under __tests__/ legitimately exercise unscoped queries —
    // the cross-org/* specs intentionally insert from Org B and assert
    // the production action refuses them. Excluding the rule keeps the
    // signal-to-noise ratio of the lint pass meaningful.
    ignores: ["__tests__/**"],
  },
  {
    // Turbo strict env mode drops env vars missing from turbo.json under
    // `pnpm dev`. See the running-local-stack skill.
    plugins: {
      "opentab-env": {
        rules: {
          "env-in-turbo-passthrough": require("./eslint-rules/env-in-turbo-passthrough.cjs"),
        },
      },
    },
    ignores: ["__tests__/**", "e2e/**"],
    rules: { "opentab-env/env-in-turbo-passthrough": "error" },
  },
  // ============================================================
  // Deep-module boundary enforcement (#291) — eslint-plugin-boundaries v6
  // ============================================================
  {
    // Registered twice, so the layer rule keeps its own severity and options.
    plugins: { boundaries, layers: boundaries },
    settings: {
      "boundaries/elements": [
        {
          type: "lib-module",
          pattern: "lib/*",
          mode: "folder",
          capture: ["name"],
        },
        { type: "app", pattern: "app/**", mode: "full" },
        { type: "components", pattern: "components/*/**", mode: "full" },
        { type: "tests", pattern: "__tests__/**", mode: "full" },
        {
          type: "lib-file",
          pattern: "lib/*.{ts,tsx}",
          mode: "file",
          capture: ["name"],
        },
        { type: "components", pattern: "components/*.tsx", mode: "full" },
        { type: "hooks", pattern: "hooks/**", mode: "full" },
        { type: "i18n", pattern: "i18n/**", mode: "full" },
        {
          type: "entry",
          pattern: [
            "worker.ts",
            "instrumentation.ts",
            "middleware.ts",
            "scripts/**",
          ],
          mode: "full",
        },
      ],
      "boundaries/include": ["**/*.ts", "**/*.tsx", "**/*.mts"],
      // The `full` patterns start here, wherever ESLint is run from.
      "boundaries/root-path": import.meta.dirname,
    },
    rules: {
      // lib/ imports only downwards: the order is in lib-layers.cjs.
      "layers/dependencies": [
        "error",
        { default: "allow", policies: layerPolicies() },
      ],
      // Cross-module imports must go through the module's index.ts.
      // Warn level for all modules; strict-list modules get the same
      // rule at error level in the next config block.
      "boundaries/dependencies": [
        "warn",
        {
          default: "allow",
          rules: [
            {
              from: { type: ["app", "components"] },
              disallow: {
                to: { type: "lib-module", internalPath: "!(index|client).ts" },
              },
              message:
                "Cross-module imports must go through the module's index.ts. See docs/CONVENTIONS.md 'Module Structure'.",
            },
            {
              from: { type: "lib-module" },
              disallow: {
                to: { type: "lib-module", internalPath: "!(index|client).ts" },
              },
              message:
                "Cross-module imports must go through the module's index.ts. See docs/CONVENTIONS.md 'Module Structure'.",
            },
            TENANCY_GUARDED_ENTRIES,
          ],
        },
      ],
    },
  },
  // Form controls come from components/ui. See the adding-ui-component skill.
  {
    plugins: {
      "opentab-forms": {
        rules: {
          "no-native-form-controls": require("./eslint-rules/no-native-form-controls.cjs"),
        },
      },
    },
    // The shadcn primitives themselves wrap native controls.
    ignores: ["components/ui/**", "__tests__/**", "e2e/**"],
    rules: { "opentab-forms/no-native-form-controls": "error" },
  },
  // Strict block: errors for files inside the strict-list modules.
  {
    files: STRICT_LIB_MODULES.flatMap((m) => [
      `lib/${m}/**/*.ts`,
      `lib/${m}/**/*.tsx`,
    ]),
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "allow",
          rules: [
            {
              from: { type: "lib-module" },
              disallow: {
                to: { type: "lib-module", internalPath: "!(index|client).ts" },
              },
              message:
                "Cross-module imports must go through the module's index.ts (strict module).",
            },
            TENANCY_GUARDED_ENTRIES,
          ],
        },
      ],
    },
  },
  // decimal.js is configured once (half up, 40 digits) in lib/books/money.ts.
  {
    files: ["**/*.{ts,tsx}"],
    ignores: ["lib/books/money.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_IMPORT_PATHS,
        },
      ],
    },
  },
  // Only the files the rule lists with a reason import the shared db.
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "opentab-db": { rules: { "no-shared-db-import": noSharedDbImport } },
    },
    rules: { "opentab-db/no-shared-db-import": "error" },
  },
  // Country packages are only imported by the country provider files;
  // core code goes through @/lib/country.
  {
    plugins: {
      "opentab-country": {
        rules: { "no-country-package-import": noCountryPackageImport },
      },
    },
    ignores: ["__tests__/**", "e2e/**"],
    rules: { "opentab-country/no-country-package-import": "error" },
  },
  // Widgets show what the tool catalogue returns; they never compute a figure
  // from report queries themselves.
  {
    files: [
      "components/dashboard/**/*.{ts,tsx}",
      "lib/dashboard-widgets/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_IMPORT_PATHS,
          patterns: [
            {
              group: [
                "@/lib/reports",
                "@/lib/reports/*",
                "**/lib/reports",
                "**/lib/reports/*",
                "../reports",
                "../reports/*",
              ],
              message:
                "Dashboard widgets read capability results; do not import report queries.",
            },
          ],
        },
      ],
    },
  },
  // A `mailbox:<id>` sync row counts only while its mailbox account exists, so
  // a test that inserts one without the account silently checks
  // `no_connectors`. Seed both with `seedMailboxSync` instead.
  {
    files: ["__tests__/**/*.{ts,tsx}"],
    ignores: ["__tests__/helpers/mailbox-sync.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Property[key.name='connector'][value.type='TemplateLiteral'][value.quasis.0.value.raw=/^mailbox:/]",
          message:
            "Do not insert a mailbox sync row by hand: use seedMailboxSync from __tests__/helpers/mailbox-sync.ts, which adds the account too.",
        },
        {
          selector:
            "Property[key.name='connector'][value.type='Literal'][value.value=/^mailbox:/]",
          message:
            "Do not insert a mailbox sync row by hand: use seedMailboxSync from __tests__/helpers/mailbox-sync.ts, which adds the account too.",
        },
        {
          selector:
            "Property[key.name='connector'] > BinaryExpression[left.value=/^mailbox:/]",
          message:
            "Do not insert a mailbox sync row by hand: use seedMailboxSync from __tests__/helpers/mailbox-sync.ts, which adds the account too.",
        },
        {
          selector:
            "Property[key.name='connector'] > CallExpression[callee.name='mailboxConnector']",
          message:
            "Do not insert a mailbox sync row by hand: use seedMailboxSync from __tests__/helpers/mailbox-sync.ts, which adds the account too.",
        },
        // A fixed sleep then an assert is a flaky test. See __tests__/AGENTS.md.
        {
          selector:
            "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout'][arguments.0.type='Identifier']",
          message:
            "Do not wait a fixed time in a test. Wait for the event: vi.waitFor(() => expect(...), { timeout: 5_000 }), expect.poll, or a deferred promise the test resolves. To yield one turn use setImmediate. If the wait proves that nothing happened, add // eslint-disable-next-line no-restricted-syntax -- <reason>.",
        },
        {
          selector:
            "ImportDeclaration[source.value=/^(node:)?timers\\/promises$/] ImportSpecifier[imported.name='setTimeout']",
          message:
            "Do not import setTimeout from node:timers/promises in a test: it is the same fixed sleep. Use vi.waitFor, expect.poll or a deferred promise.",
        },
        ...realDateSelectors,
      ],
    },
  },
  // "use server" files export async functions only. See the
  // adding-feature-page skill.
  {
    plugins: {
      "opentab-actions": {
        rules: {
          "use-server-async-exports": require("./eslint-rules/use-server-async-exports.cjs"),
        },
      },
    },
    rules: { "opentab-actions/use-server-async-exports": "error" },
  },
];

export default eslintConfig;
