import { RuleTester } from "eslint";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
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
      ...[
        "lib/jobs/define-job.ts",
        "lib/jobs/outbox.ts",
        "lib/worker/integration-schedulers.ts",
        "lib/worker/purge-idempotency-keys.ts",
      ].map((file) => [file, `import { system } from "@/lib/tenancy/system";`]),
      [
        "lib/backup/combined.ts",
        `import { withBackupSnapshot } from "@/lib/tenancy/backup";`,
      ],
      [
        "lib/worker/backup.ts",
        `import { backupConnection } from "@/lib/tenancy/backup";`,
      ],
      ["__tests__/x.test.ts", `import { system } from "@/lib/tenancy/system";`],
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
    ...[
      "app/api/healthz/route.ts",
      "lib/auth-server.ts",
      "lib/capabilities/core/context.ts",
      "lib/fx/db.ts",
    ].map((file) => ({
      code: `import { db } from "@/lib/db";`,
      filename: at(file),
    })),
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
    // Only the job code may use the system role.
    ...[
      "worker.ts",
      "lib/jobs/queues.ts",
      "lib/worker/send-document.ts",
      "lib/backup/combined.ts",
      "app/share/page.tsx",
      "lib/accountant-package/share-public.ts",
    ].map((file) => ({
      code: `import { system } from "@/lib/tenancy/system";`,
      filename: at(file),
      errors: [{ messageId: "systemLookups" as const }],
    })),
    ...[
      `const m = import("@/lib/tenancy/system");`,
      `export * from "@/lib/tenancy/system";`,
    ].map((code) => ({
      code,
      filename: at("lib/new-module/index.ts"),
      errors: [{ messageId: "systemLookups" as const }],
    })),
    // Only the backup code may use the backup lookup.
    ...["lib/jobs/outbox.ts", "worker.ts", "lib/worker/fx-prune-cache.ts"].map(
      (file) => ({
        code: `import { withBackupSnapshot } from "@/lib/tenancy/backup";`,
        filename: at(file),
        errors: [{ messageId: "backupLookups" as const }],
      }),
    ),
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

describe("tenancy barrel", () => {
  it("does not export the system role", () => {
    const text = fs.readFileSync(at("lib/tenancy/index.ts"), "utf8");
    expect(text).not.toMatch(/system/);
  });
});
