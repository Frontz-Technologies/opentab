import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems } from "@opentab/db/schema";
import { fillOf, seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, reconcileDocument } from "@/lib/inbox";
import { identityOfRow } from "@/lib/inbox/identity";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

// A stored amount is compared with a record amount in the sign of the
// record's kind: a supplier credit is negative, its record is not.
describe("the fill screening reads a supplier credit in its own sign", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "fill-sign");
  });
  afterAll(async () => teardown());

  const fillable = (taxId: string, number: string, total: string) =>
    seedBill(dbHolder.current, orgId, {
      supplierInvoiceNumber: number,
      contactVatNumber: taxId,
      total,
      subtotal: total,
      taxAmount: "0.00",
      taxRate: "0.00",
    });

  async function record(kind: "invoice" | "credit_note", number: string) {
    n += 1;
    const [row] = await dbHolder.current
      .insert(inboxItems)
      .values({
        orgId,
        kind: kind === "credit_note" ? "supplier_credit" : "bill",
        source: "mydata_received",
        direction: "purchase",
        externalRef: `FILL-${n}`,
        counterpartyTaxId: "800000001",
        counterpartyName: "Supplier SA",
        amount: "120.00",
        bookedVat: "24.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: number,
        documentNumberNormalized: number,
      })
      .returning();
    return row;
  }

  const decide = (row: Awaited<ReturnType<typeof record>>) =>
    reconcileDocument(dbHolder.current, orgId, identityOfRow(row), {
      fillProposal: { total: "120.00", taxAmount: "24.00" },
    });

  it("TX-5e-1: an untouched zero-VAT supplier credit links, not amount_mismatch", async () => {
    const e = await fillable("800000001", "CN1", "-120.00");
    const row = await record("credit_note", "CN1");
    expect(await decide(row)).toEqual({
      kind: "link",
      target: { type: "expense", id: e.id },
      via: "number_amount",
    });
  });

  it("TX-5e-2: settling a received credit note links it and fills the VAT", async () => {
    const e = await fillable("800000001", "CN2", "-120.00");
    const out = await ingestSourceRecord(
      orgId,
      {
        source: "mydata_received",
        direction: "purchase",
        externalRef: "FILL-INGEST-1",
        kind: "credit_note",
        counterpartyTaxId: "EL800000001",
        counterpartyName: "Supplier SA",
        amount: "120.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "CN2",
        bookedVat: "24.00",
      },
      { afterLink: fillOf("120.00", "24.00") },
    );
    expect(out.kind).toBe("linked");
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, out.inboxItemId));
    expect(row.documentId).toBe(e.id);
    const [after] = await purchasesOf(dbHolder.current, orgId).then((all) =>
      all.filter((b) => b.id === e.id),
    );
    expect(after.taxAmount).toBe("-24.00");
  });

  it("TX-5e-3: drafting from a credit-note record reuses the fillable supplier credit", async () => {
    const e = await fillable("800000001", "CN3", "-120.00");
    const row = await record("credit_note", "CN3");
    const before = (await purchasesOf(dbHolder.current, orgId)).length;
    const result = await createExpenseFromSourceRecord(orgId, row.id, {
      afterLink: fillOf("120.00", "24.00"),
      prepare: vi.fn(),
    });
    expect(result).toEqual({ kind: "exists", expenseId: e.id });
    expect(await purchasesOf(dbHolder.current, orgId)).toHaveLength(before);
  });

  it("TX-5e-4: an invoice with the same numbers still links", async () => {
    const e = await fillable("800000001", "INV4", "120.00");
    const row = await record("invoice", "INV4");
    expect(await decide(row)).toEqual({
      kind: "link",
      target: { type: "expense", id: e.id },
      via: "number_amount",
    });
  });

  it("TX-5e-5: a credit note is not fillable on a positive bill of the same number", async () => {
    await fillable("800000001", "CN5", "120.00");
    const row = await record("credit_note", "CN5");
    const d = await decide(row);
    expect(d.kind).not.toBe("link");
  });
});
