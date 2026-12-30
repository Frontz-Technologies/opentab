import { RuleTester } from "eslint";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/use-server-async-exports.cjs");

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

ruleTester.run("use-server-async-exports", rule, {
  valid: [
    `"use server"; export async function a() {}`,
    `"use server"; export const b = async () => {};`,
    `"use server"; export default async function () {}`,
    `export const x = 1;`,
    `"use client"; export const x = 1;`,
  ],
  invalid: [
    {
      code: `"use server"; export const schema = {};`,
      errors: [{ messageId: "nonAsync", data: { name: "schema" } }],
    },
    {
      code: `"use server"; export function sync() {}`,
      errors: [{ messageId: "nonAsync", data: { name: "sync" } }],
    },
    {
      code: `"use server"; export const f = () => {};`,
      errors: [{ messageId: "nonAsync", data: { name: "f" } }],
    },
    {
      code: `"use server"; export * from "./x";`,
      errors: [{ messageId: "reExport" }],
    },
    {
      code: `"use server"; import { a } from "./a"; export { a };`,
      errors: [{ messageId: "reExport", data: { name: "a" } }],
    },
    {
      code: `"use server"; export default {};`,
      errors: [{ messageId: "nonAsync", data: { name: "default" } }],
    },
  ],
});
