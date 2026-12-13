import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseItems, expenses } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  confirmNoVat,
  ingestSourceRecord,
  listExceptions,
  resolveFlag,
} from "@/lib/documents";

// An imported expense has amounts on the header and no line items. The to-do
// fixes must work on the header alone.
describe("to-do fixes on an expense without line items", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "itemless-todo");
  });
  afterAll(async () => teardown());

  const imported = async (supplierInvoiceNumber: string) => {
    const [row] = await dbHolder.current
      .insert(expenses)
      .values({
        orgId,
        expenseNumber: `EXP-${supplierInvoiceNumber}`,
        expenseDate: "2026-03-10",
        subtotal: "100.00",
        taxAmount: "24.00",
        total: "124.00",
        contactVatNumber: "123456789",
        supplierInvoiceNumber,
        source: "csv",
      })
      .returning();
    return row;
  };

  it("using the source values gives the header and the lines of the record", async () => {
    const e = await imported("ITL1");
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        externalRef: "ITL-1",
        documentNumber: "ITL1",
        amount: "150.00",
        rawPayload: invoice("400000000000301", {
          type: "1.1",
          lines: [{ net: "150.00", vat: "0.00", cat: "7" }],
        }),
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");
    expect(
      await resolveFlag(orgId, outcome.flagIds[0], "use_source", null),
    ).toEqual({
      kind: "resolved",
    });
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, e.id));
    expect(row.total).toBe("150.00");
    expect(Number(row.subtotal) + Number(row.taxAmount)).toBeCloseTo(150, 2);
    expect(
      await dbHolder.current
        .select()
        .from(expenseItems)
        .where(eq(expenseItems.expenseId, e.id)),
    ).toHaveLength(1);
  });

  it("is never listed as missing VAT, and cannot be confirmed as no VAT", async () => {
    const e = await imported("ITL2");
    const rows = await listExceptions(orgId);
    expect(
      rows.some(
        (r) => r.kind === "expense_missing_vat" && r.expenseId === e.id,
      ),
    ).toBe(false);
    expect(await confirmNoVat(orgId, e.id)).toEqual({ kind: "unsupported" });
  });
});
