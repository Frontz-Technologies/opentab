import { RuleTester } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const selectors: {
  selector: string;
  message: string;
}[] = require("../../eslint-rules/real-date-selectors.cjs");

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

const rule = builtinRules.get("no-restricted-syntax")!;
const options = selectors;

const invalid = (code: string) => ({
  code,
  options,
  errors: [{ message: selectors[0].message }],
});

ruleTester.run("real-date-selectors", rule, {
  valid: [
    `const a = new Date("2026-01-01").getFullYear() === 2026;`,
    `expect(parseDate("01/02/2026").getFullYear()).toBe(2026);`,
    `expect(invoice.issueDate.getMonth()).toBe(1);`,
    `const a = invoice.issueDate.getFullYear() === 2026;`,
    `const birthYear = new Date().getFullYear() - 22;`,
    `const a = new Date().getFullYear() === year;`,
    `expect(new Date().getFullYear()).toBe(year);`,
    `expect(new Date().getFullYear()).toBeGreaterThan(startYear);`,
  ].map((code) => ({ code, options })),
  invalid: [
    invalid(`const a = new Date().getFullYear() === 2026;`),
    invalid(`const a = 2026 === new Date().getFullYear();`),
    invalid(`const a = new Date().getUTCFullYear() < 2027;`),
    invalid(`const a = new Date().getMonth() !== 0;`),
    invalid(`const a = new Date(Date.now()).getFullYear() === 2026;`),
    invalid(`const a = new Date().getMonth() + 1 === 12;`),
    invalid(`expect(new Date().getFullYear()).toBe(2026);`),
    invalid(`expect(new Date().getFullYear()).not.toBe(2026);`),
    invalid(`expect(new Date().getFullYear()).toBeGreaterThan(2025);`),
    invalid(`expect(new Date().getUTCMonth()).toBeLessThan(6);`),
    invalid(`expect(new Date().getMonth() + 1).toBe(12);`),
  ],
});
