import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
} from "@opentab/db/schema";
import {
  planFor,
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";

import { purchasesOf } from "./helpers/purchase-view";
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
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, isLegitimatelyUnmatched } from "@/lib/documents";
import { createDraftExpense } from "./helpers/draft-expense";

describe("ingest hooks used by the myDATA sync", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "ingest-hooks");
  });
  afterAll(async () => {
    await teardown();
  });

  const expenseCount = async () =>
    (
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgId))
    ).length;

  it("ignoreReason stores the row as IGNORED with the reason and creates nothing", async () => {
    const before = await expenseCount();
    const rec = sourceRecord();
    const first = await ingestSourceRecord(orgId, rec, {
      ignoreReason: "type_not_used",
    });
    expect(first.kind).toBe("ignored");
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, first.inboundDocumentId));
    expect(row.status).toBe(3);
    expect(row.ignoreReason).toBe("type_not_used");
    expect(await expenseCount()).toBe(before);
    // A repeat does nothing and keeps the row ignored.
    const again = await ingestSourceRecord(orgId, rec, {
      ignoreReason: "type_not_used",
    });
    expect(again.kind).toBe("ignored");
  });

  it("manualOnly leaves an unmatched record alone, but still links an exact match", async () => {
    const before = await expenseCount();
    const out = await ingestSourceRecord(orgId, sourceRecord(), {
      manualOnly: true,
    });
    expect(out.kind).toBe("unmatched");
    expect(await expenseCount()).toBe(before);

    await seedExpense(dbHolder.current, orgId, {
      contactVatNumber: "555555555",
      supplierInvoiceNumber: "MAN 1",
      total: "50.00",
    });
    const linked = await ingestSourceRecord(
      orgId,
      sourceRecord({
        counterpartyTaxId: "555555555",
        documentNumber: "MAN 1",
        amount: "50.00",
      }),
      { manualOnly: true },
    );
    expect(linked.kind).toBe("linked");
  });

  it("prepare replaces the default draft", async () => {
    const prepare = vi.fn(async () =>
      planFor(dbHolder.current, orgId, "124.00", "24.00", {
        number: "PREPARED",
      }),
    );
    const out = await ingestSourceRecord(orgId, sourceRecord(), { prepare });
    expect(out.kind).toBe("created");
    expect(prepare).toHaveBeenCalledTimes(1);
    const bills = await purchasesOf(dbHolder.current, orgId);
    expect(
      bills.find((r) => r.id === (out as { expenseId: string }).expenseId),
    ).toMatchObject({ number: "PREPARED" });
  });

  it("an issued record in another currency is legitimately unmatched; one in euro is not", async () => {
    const usd = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "4000000099001",
        currency: "USD",
      }),
    );
    expect(usd.kind).toBe("unmatched");
    expect(await isLegitimatelyUnmatched(orgId, usd.inboundDocumentId)).toBe(
      true,
    );
    const eur = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "4000000099002",
        currency: "EUR",
      }),
    );
    expect(await isLegitimatelyUnmatched(orgId, eur.inboundDocumentId)).toBe(
      false,
    );
  });

  it("isLegitimatelyUnmatched: credit note, open flag and a currency without a rate; not an ordinary row", async () => {
    const credit = await ingestSourceRecord(
      orgId,
      sourceRecord({ kind: "credit_note" }),
    );
    expect(await isLegitimatelyUnmatched(orgId, credit.inboundDocumentId)).toBe(
      true,
    );

    const odd = await ingestSourceRecord(
      orgId,
      sourceRecord({ currency: "ZZZ" }),
    );
    expect(odd.kind).toBe("unmatched");
    expect(await isLegitimatelyUnmatched(orgId, odd.inboundDocumentId)).toBe(
      true,
    );

    const plain = await ingestSourceRecord(
      orgId,
      sourceRecord({ counterpartyTaxId: "777777777" }),
      { manualOnly: true },
    );
    expect(await isLegitimatelyUnmatched(orgId, plain.inboundDocumentId)).toBe(
      false,
    );
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: "possible_duplicate",
      inboundDocumentId: plain.inboundDocumentId,
    });
    expect(await isLegitimatelyUnmatched(orgId, plain.inboundDocumentId)).toBe(
      true,
    );
  });
});

describe("draft expense options", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "draft-opts");
  });
  afterAll(async () => {
    await teardown();
  });

  const input = (taxAmount?: string) => ({
    expenseDate: "2026-03-10",
    currencyCode: "EUR",
    usesInclusiveTax: false,
    supplierInvoiceNumber: "X 1",
    contactName: "S",
    contactVatNumber: "123",
    categoryId: "",
    description: "",
    notes: "",
    items: [
      {
        sortOrder: 0,
        name: "a",
        description: "",
        quantity: "1",
        unitPrice: "33.33",
        taxRate: "24.00",
        ...(taxAmount ? { taxAmount } : {}),
      },
    ],
  });

  it("uses the given item VAT instead of recomputing it", async () => {
    const { expense } = await createDraftExpense(
      dbHolder.current,
      orgId,
      input("8.01"),
    );
    expect(expense.taxAmount).toBe("8.01");
    expect(expense.total).toBe("41.34");
    const [item] = await dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expense.id));
    expect(item.taxAmount).toBe("8.01");
    expect(item.lineTotal).toBe("41.34");
  });

  it("without it, VAT is computed as before", async () => {
    const { expense } = await createDraftExpense(
      dbHolder.current,
      orgId,
      input(),
    );
    expect(expense.taxAmount).toBe("8.00");
  });

  it("an idempotency key makes a second insert return the first expense with no extra items", async () => {
    const key = "k".repeat(64);
    const a = await createDraftExpense(dbHolder.current, orgId, input(), {
      importIdempotencyKey: key,
    });
    const b = await createDraftExpense(dbHolder.current, orgId, input(), {
      importIdempotencyKey: key,
    });
    expect(b.expense.id).toBe(a.expense.id);
    const items = await dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, a.expense.id));
    expect(items).toHaveLength(1);
  });
});
