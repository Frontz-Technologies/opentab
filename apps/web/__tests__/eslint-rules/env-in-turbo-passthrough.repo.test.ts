import { RuleTester } from "eslint";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/env-in-turbo-passthrough.cjs");

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

ruleTester.run("env-in-turbo-passthrough", rule, {
  valid: [
    "process.env.DATABASE_URL",
    "process.env.NODE_ENV",
    'process.env["REDIS_URL"]',
    "process.env[key]",
    "const { DATABASE_URL } = process.env",
    { code: "process.env.MY_LOCAL", options: [{ allow: ["MY_LOCAL"] }] },
    "foo.env.NOT_PROCESS",
  ],
  invalid: [
    {
      code: "process.env.TOTALLY_UNKNOWN_VAR_XYZ",
      errors: [{ messageId: "notInTurbo" }],
    },
    {
      code: 'process.env["TOTALLY_UNKNOWN_VAR_XYZ"]',
      errors: [{ messageId: "notInTurbo" }],
    },
    {
      code: "const { TOTALLY_UNKNOWN_VAR_XYZ } = process.env",
      errors: [{ messageId: "notInTurbo" }],
    },
  ],
});
