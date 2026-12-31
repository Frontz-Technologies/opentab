import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { seedInvoice, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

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

import { lockRecordAndTarget, type Tx } from "@/lib/documents";

/** TX-5f-1: the shared lock helper: target first, then the record, both of the org. */
describe("lockRecordAndTarget", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "lock-rt-a");
    otherOrgId = await seedOrg(ctx.db, "lock-rt-b");
  });
  afterAll(async () => teardown());

  const run = <T>(work: (tx: Tx) => Promise<T>) =>
    dbHolder.current.transaction((tx) => work(tx as unknown as Tx));

  it("returns the record for a bill of the org", async () => {
    const bill = await seedBill(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    const got = await run((tx) =>
      lockRecordAndTarget(tx, orgId, {
        rowId: row.id,
        documentId: bill.id,
      }),
    );
    expect(got?.row.id).toBe(row.id);
  });

  it("returns the record for an invoice of the org", async () => {
    const invoice = await seedInvoice(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    const got = await run((tx) =>
      lockRecordAndTarget(tx, orgId, {
        rowId: row.id,
        documentId: invoice.id,
      }),
    );
    expect(got?.row.id).toBe(row.id);
  });

  it("is null for another organisation's bill, invoice or record", async () => {
    const mine = await storedRow(dbHolder.current, orgId);
    const theirRow = await storedRow(dbHolder.current, otherOrgId);
    const theirBill = await seedBill(dbHolder.current, otherOrgId);
    const theirInvoice = await seedInvoice(dbHolder.current, otherOrgId);
    const myBill = await seedBill(dbHolder.current, orgId);
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: mine.id,
          documentId: theirBill.id,
        }),
      ),
    ).toBeNull();
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: mine.id,
          documentId: theirInvoice.id,
        }),
      ),
    ).toBeNull();
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: theirRow.id,
          documentId: myBill.id,
        }),
      ),
    ).toBeNull();
  });
});
