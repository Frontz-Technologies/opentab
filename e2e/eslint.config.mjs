// Lint for e2e/ (`pnpm lint:e2e`), with the ESLint and parser of apps/web; the root has neither.
// Specs must use `test` and hydration-safe navigation from ./fixtures.
import { createRequire } from "node:module";

const require = createRequire(
  new URL("../apps/web/package.json", import.meta.url),
);
// Block 1 of eslint-config-next is the TypeScript parser setup.
const tsParser = require("eslint-config-next")[1];
const realDateSelectors = require("./eslint-rules/real-date-selectors.cjs");

// Only fixtures.ts is allowed: it builds on the base `test`. Never add a spec.
const LEGACY_SPECS = ["fixtures.ts"];

export default [
  { ...tsParser, files: ["**/*.ts"] },
  {
    plugins: {
      "opentab-comments": {
        rules: {
          "max-comment-lines": require("./eslint-rules/max-comment-lines.cjs"),
        },
      },
    },
    rules: { "opentab-comments/max-comment-lines": "error" },
  },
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
    files: ["**/*.ts"],
    ignores: ["fixtures.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name=/^(goto|reload)$/]",
          message:
            "Use goReady(page, path) or reloadHydrated(page) (or the gotoReady / reloadReady fixtures): they wait until React has hydrated the page's controls.",
        },
        {
          selector: [
            // An `if` in the body of a test, unless it only throws.
            "CallExpression[callee.name='test'] > :matches(ArrowFunctionExpression,FunctionExpression) > BlockStatement > IfStatement:not([consequent.type='ThrowStatement'], [consequent.body.0.type='ThrowStatement'])",
            // An `if` with a check in it, at any depth of a test.
            "CallExpression[callee.name='test'] IfStatement:has(CallExpression:matches([callee.name='expect'], [callee.object.name='expect']))",
            // An `if` that asks the page what is there, anywhere.
            "IfStatement > AwaitExpression.test[argument.callee.property.name=/^(isVisible|isHidden|isEnabled|isDisabled|isChecked|count)$/]",
          ].join(", "),
          message:
            "A test that decides with `if` what it checks can pass without checking anything. Set up the state in the test and write one test per case.",
        },
        {
          selector: [
            "MemberExpression[property.name='catch'] CallExpression:matches([callee.name='expect'], [callee.object.name='expect'])",
            "TryStatement[handler] > BlockStatement.block CallExpression:matches([callee.name='expect'], [callee.object.name='expect'])",
          ].join(", "),
          message:
            "A caught `expect` cannot fail the test. Set up the state in the test and check it.",
        },
        ...realDateSelectors,
      ],
    },
  },
  {
    files: LEGACY_SPECS.map((name) => `**/${name}`),
    rules: { "no-restricted-imports": "off" },
  },
];
