import { RuleTester } from "eslint";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/no-shared-db-import.cjs");
const listed: string[] = require("../../eslint-rules/legacy-shared-db-importers.json");

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const at = (rel: string) => path.join(WEB_ROOT, rel);

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

ruleTester.run("no-shared-db-import", rule, {
  valid: [
    {
      code: `export { db } from "@/lib/db"; import("@/lib/db");`,
      filename: at(listed[0]),
    },
    { code: `import { db } from "@/lib/db";`, filename: at(listed[0]) },
    {
      code: `import { db } from "@/lib/db";`,
      filename: at("lib/tenancy/pool.ts"),
    },
    {
      code: `import { db } from "@/lib/db";`,
      filename: at("__tests__/x.test.ts"),
    },
    {
      code: `import { inOrg } from "@/lib/tenancy";`,
      filename: at("lib/new-module/index.ts"),
    },
  ],
  invalid: [
    `import { db } from "@/lib/db";`,
    `import { db } from "./db";`,
    `import { db } from "../db";`,
    `export { db } from "@/lib/db";`,
    `export * from "@/lib/db";`,
    `const m = import("@/lib/db");`,
  ].map((code) => ({
    code,
    filename: at("lib/new-module/index.ts"),
    errors: [{ messageId: "sharedDb" as const }],
  })),
});
