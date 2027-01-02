import vitest from "@vitest/eslint-plugin";
import { createRequire } from "module";
import { vitestTestConfig } from "../../packages/eslint.vitest.mjs";

const require = createRequire(import.meta.url);
const noSharedDbImport = require("./eslint-rules/no-shared-db-import.cjs");
const noCountryPackageImport = require("./eslint-rules/no-country-package-import.cjs");
const nextConfig = require("eslint-config-next");
const noUnscopedOrgQuery = require("./eslint-rules/no-unscoped-org-query.cjs");
const boundaries = require("eslint-plugin-boundaries");
const realDateSelectors = require("./eslint-rules/real-date-selectors.cjs");
const { layerPolicies } = require("./lib-layers.cjs");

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
    // Cross-org tests insert as another org on purpose, so the rule is off
    // there.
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
      // Cross-module imports go through index.ts or client.ts, at any depth.
      "boundaries/dependencies": [
        "error",
        {
          default: "allow",
          rules: [
            {
              from: { type: ["app", "components", "lib-module"] },
              disallow: {
                to: {
                  type: "lib-module",
                  internalPath: ["!(index|client).ts", "*/**"],
                },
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
  // A `mailbox:<id>` sync row counts only with its account: seed both with
  // `seedMailboxSync`, else the test silently sees `no_connectors`.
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
  // A test that can never fail or checks nothing. Rules: packages/eslint.vitest.mjs.
  vitestTestConfig(
    vitest,
    ["__tests__/**/*.{ts,tsx}"],
    ["staysWithTheLink", "moved", "lostRun", "unpaidWithCard", "withinBound"],
  ),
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
