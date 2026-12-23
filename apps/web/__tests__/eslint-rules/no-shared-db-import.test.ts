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
    ...[
      ["lib/jobs/outbox.ts", `import { system } from "@/lib/tenancy";`],
      ["worker.ts", `import { system } from "@/lib/tenancy";`],
      ["app/share/page.tsx", `import { system } from "@/lib/tenancy";`],
      [
        "lib/accountant-package/share-public.ts",
        `import { system } from "@/lib/tenancy";`,
      ],
      ["__tests__/x.test.ts", `import { system } from "@/lib/tenancy";`],
      ["lib/tenancy/system.ts", `import { systemDb } from "./system-pool";`],
    ].map(([file, code]) => ({ code, filename: at(file) })),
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
    // The bridge may import the pool.
    {
      code: `export { appDb as db } from "@/lib/tenancy/pool";`,
      filename: at("lib/db.ts"),
    },
    // A local db file in another folder is not the shared db.
    { code: `import { db } from "./db";`, filename: at("lib/x/index.ts") },
  ],
  invalid: [
    ...[
      `import { system } from "@/lib/tenancy";`,
      `import { system } from "@/lib/tenancy/system";`,
      `import { systemDb } from "@/lib/tenancy/system-pool";`,
    ].map((code) => ({
      code,
      filename: at("lib/new-module/index.ts"),
      errors: [{ messageId: "systemLookups" as const }],
    })),
    // A legacy shared-db file gets no system access.
    {
      code: `import { system } from "@/lib/tenancy";`,
      filename: at(listed[0]),
      errors: [{ messageId: "systemLookups" as const }],
    },
    ...[
      `import { db } from "@/lib/db";`,
      `import { db } from "../db";`,
      `export { db } from "@/lib/db";`,
      `export * from "@/lib/db";`,
      `const m = import("@/lib/db");`,
      `import { appDb } from "@/lib/tenancy";`,
      `import { appDb } from "@/lib/tenancy/pool";`,
      `import { db } from "../../lib/db";`,
      `import { db } from "@/lib/db/index";`,
    ].map((code) => ({
      code,
      filename: at("lib/new-module/index.ts"),
      errors: [{ messageId: "sharedDb" as const }],
    })),
    {
      code: `import { db } from "../../../lib/db.ts";`,
      filename: at("lib/new-module/deeper/index.ts"),
      errors: [{ messageId: "sharedDb" as const }],
    },
  ],
});
