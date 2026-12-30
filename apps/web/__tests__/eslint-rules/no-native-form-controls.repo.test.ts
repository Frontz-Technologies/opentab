import { RuleTester } from "eslint";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/no-native-form-controls.cjs");

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run("no-native-form-controls", rule, {
  valid: [
    `<Select name="x" />`,
    `<input type="hidden" name="d" value={v} />`,
    `<input type="text" />`,
    `<input type={kind} />`,
    `<input />`,
  ],
  invalid: [
    {
      code: `<select name="type"><option>a</option></select>`,
      errors: [{ messageId: "select" }],
    },
    {
      code: `<input type="date" />`,
      errors: [{ messageId: "input", data: { type: "date" } }],
    },
    {
      code: `<input type={"checkbox"} />`,
      errors: [{ messageId: "input", data: { type: "checkbox" } }],
    },
    {
      code: `<input type="DateTime-Local" />`,
      errors: [{ messageId: "input", data: { type: "datetime-local" } }],
    },
  ],
});
