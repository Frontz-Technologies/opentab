import { RuleTester } from "eslint";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/no-hardcoded-colors.cjs");

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run("no-hardcoded-colors", rule, {
  valid: [
    `<div className="bg-primary text-on-primary" />`,
    `<div className={cn("bg-surface-container", x && "text-warning")} />`,
    `const c = "#ffffff";`,
    `<div className="bg-warning/20 border-outline-variant/15" />`,
    `<div title="bg-red-500" />`,
  ],
  invalid: [
    {
      code: `<div className="bg-[#10b981]" />`,
      errors: [{ messageId: "hex" }],
    },
    {
      code: `<div className="dark:text-emerald-500" />`,
      errors: [{ messageId: "palette" }],
    },
    {
      code: `<div className={cn("p-2", ok ? "bg-amber-100" : "")} />`,
      errors: [{ messageId: "palette" }],
    },
    {
      code: `<button className="btn-gradient" />`,
      errors: [{ messageId: "gradient" }],
    },
    {
      code: "<div className={`text-blue-600 ${x}`} />",
      errors: [{ messageId: "palette" }],
    },
    {
      code: `cva("bg-red-500/50")`,
      errors: [{ messageId: "palette" }],
    },
  ],
});
