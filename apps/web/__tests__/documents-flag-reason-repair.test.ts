import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboundDocuments } from "@opentab/db/schema";
import {
  planFor,
  seedExpense,
  seedFlag,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { settlePurchase } from "@/lib/documents/settle-purchase";
import { repairableRows } from "@/lib/country/providers/gr/integrations/mydata/inbound/repair-filter";
import { emptyCursor } from "@/lib/country/providers/gr/integrations/mydata/inbound/cursor";

const migrationStatements = () => {
  const dir = join(__dirname, "..", "..", "..", "packages", "db", "migrations");
  const name = readdirSync(dir).find((f) =>
    f.endsWith("_document_flag_reason.sql"),
  )!;
  return readFileSync(join(dir, name), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
};

describe("a card the reason migration deletes comes back with a reason", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("repair takes the row up, and its new card carries the reason", async () => {
    const org = await seedOrg(db(), "flag-reason-repair");
    await seedExpense(db(), org);
    const row = await storedRow(db(), org, {
      rawPayloadJson: { invoiceHeader: { invoiceType: "1.1" } },
      amount: "140.00",
    });
    // An old card with no reason, and a closed flag of another kind.
    await seedFlag(db(), org, {
      kind: "possible_duplicate",
      inboundDocumentId: row.id,
      detailJson: { documentAmount: "140.00" },
    });
    await seedFlag(db(), org, {
      kind: "cancelled_in_source",
      status: "resolved",
      inboundDocumentId: row.id,
    });
    const repairable = async () =>
      (
        await db()
          .select({ id: inboundDocuments.id })
          .from(inboundDocuments)
          .where(
            repairableRows(
              org,
              "received",
              emptyCursor("2026-01-01", "production", "acct"),
            ),
          )
      ).map((r) => r.id);
    expect(await repairable()).not.toContain(row.id);

    for (const statement of migrationStatements()) {
      await db().execute(sql.raw(statement));
    }
    expect(await repairable()).toContain(row.id);

    // What the repair does with it: decide it again.
    await settlePurchase(org, row, {
      prepare: async () =>
        planFor(org, "140.00", "0.00", { trusted: true, number: "TPY 0012" }),
    });
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, row.id));
    expect(flags).toHaveLength(1);
    expect(flags[0]!.detailJson).toMatchObject({ reason: "values_differ" });
  });
});
