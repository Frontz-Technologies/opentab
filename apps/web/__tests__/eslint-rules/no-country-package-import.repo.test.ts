import { RuleTester } from "eslint";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/no-country-package-import.cjs");

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const at = (rel: string) => path.join(WEB_ROOT, rel);

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

ruleTester.run("no-country-package-import", rule, {
  valid: [
    ...[
      ["app/x.ts", `import { countries } from "@opentab/country-kit";`],
      ["app/x.ts", `import { provider } from "@/lib/country";`],
      [
        "lib/country/countries.ts",
        `import { fixture } from "@opentab/country-fixture";`,
      ],
      [
        "lib/country/providers/greece.ts",
        `import { gr } from "@opentab/country-gr";`,
      ],
      [
        "lib/country/providers/gr/integrations/mydata/index.ts",
        `import { mydata } from "@opentab/country-gr/mydata";`,
      ],
    ].map(([file, code]) => ({ code, filename: at(file) })),
    {
      code: `import { gr } from "@opentab/country-gr";`,
      filename: "C:\\repo\\apps\\web\\lib\\country\\providers\\greece.ts",
    },
    ...[
      `import { x } from "../../../packages/country-kit/src";`,
      `import { x } from "./country-gr";`,
      `require("@opentab/country-kit");`,
      "async function f() { await import(`@opentab/country-kit`); }",
    ].map((code) => ({ code, filename: at("app/x.ts") })),
  ],
  invalid: [
    ...[
      `import { gr } from "@opentab/country-gr";`,
      `export { a } from "@opentab/country-gr";`,
      `export * from "@opentab/country-gr";`,
      `async function f() { await import("@opentab/country-gr"); }`,
      `import { fixture } from "@opentab/country-fixture";`,
      `import { mydata } from "@opentab/country-gr/mydata";`,
      `import { x } from "../../../packages/country-gr/src";`,
      `import x from "@/../../packages/country-fixture/src";`,
      `require("@opentab/country-gr");`,
      `require("../../../packages/country-gr/src");`,
      "async function f() { await import(`@opentab/country-gr`); }",
      "async function f(c) { await import(`@opentab/country-${c}`); }",
    ].map((code) => ({
      code,
      filename: at("app/x.ts"),
      errors: [{ messageId: "countryPackage" as const }],
    })),
  ],
});

// The TypeScript parser that lints the app, as eslint-config-next brings it.
const nextRequire = createRequire(require.resolve("eslint-config-next"));
const typeScriptTester = new RuleTester({
  languageOptions: { parser: nextRequire("typescript-eslint").parser },
});

typeScriptTester.run("no-country-package-import in types", rule, {
  valid: [
    {
      code: `type X = import("@opentab/country-kit").Y;`,
      filename: at("app/x.ts"),
    },
  ],
  invalid: [
    `type X = import("@opentab/country-gr").Y;`,
    `type X = typeof import("../../../packages/country-gr/src");`,
  ].map((code) => ({
    code,
    filename: at("app/x.ts"),
    errors: [{ messageId: "countryPackage" as const }],
  })),
});
