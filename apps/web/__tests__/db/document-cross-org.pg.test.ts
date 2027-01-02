/**
 * The same cross-organisation cases on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { expect, afterAll, beforeAll, describe, it } from "vitest";
import { createDb } from "@opentab/db";
import {
  crossOrgCases,
  orgs,
  type CrossOrgDb,
} from "./document-cross-org-cases";

type Sql = ReturnType<typeof createDb>["$client"];
const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)(
  "document references stay inside one organisation (PostgreSQL)",
  () => {
    let owner: Sql;
    const pg: CrossOrgDb = {
      async run(as, orgId, text) {
        await owner.begin(async (tx) => {
          if (as === "app") {
            await tx`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`;
            await tx.unsafe("set local role opentab_app");
          }
          await tx.unsafe(text);
        });
      },
      async query(text) {
        return [...(await owner.unsafe(text))];
      },
    };

    beforeAll(() => {
      owner = createDb(process.env.DATABASE_URL!, { max: 1 }).$client;
    });
    afterAll(async () => {
      // Only this file's rows: other files use the same database at the same time.
      const own = Object.values(orgs);
      for (const table of [
        "payment_allocation",
        "document_attachment",
        "document_link",
      ]) {
        await owner`delete from ${owner(table)} where org_id in ${owner(own)}`;
      }
      await owner`delete from organisation where id in ${owner(own)}`;
      await owner.end();
    });
    crossOrgCases(pg);
  },
);
