import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  seedExpense,
  seedInvoice,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";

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

  it("returns the record and the expense of the org", async () => {
    const expense = await seedExpense(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    const got = await run((tx) =>
      lockRecordAndTarget(tx, orgId, {
        rowId: row.id,
        target: { expenseId: expense.id },
      }),
    );
    expect(got?.row.id).toBe(row.id);
    expect(got?.expense.id).toBe(expense.id);
  });

  it("returns the record for an invoice of the org", async () => {
    const invoice = await seedInvoice(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    const got = await run((tx) =>
      lockRecordAndTarget(tx, orgId, {
        rowId: row.id,
        target: { documentId: invoice.id },
      }),
    );
    expect(got?.row.id).toBe(row.id);
  });

  it("is null for another organisation's expense, invoice or record", async () => {
    const mine = await storedRow(dbHolder.current, orgId);
    const theirRow = await storedRow(dbHolder.current, otherOrgId);
    const theirExpense = await seedExpense(dbHolder.current, otherOrgId);
    const theirInvoice = await seedInvoice(dbHolder.current, otherOrgId);
    const myExpense = await seedExpense(dbHolder.current, orgId);
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: mine.id,
          target: { expenseId: theirExpense.id },
        }),
      ),
    ).toBeNull();
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: mine.id,
          target: { documentId: theirInvoice.id },
        }),
      ),
    ).toBeNull();
    expect(
      await run((tx) =>
        lockRecordAndTarget(tx, orgId, {
          rowId: theirRow.id,
          target: { expenseId: myExpense.id },
        }),
      ),
    ).toBeNull();
  });
});
