import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { numberColumns } from "@/lib/books";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentFlags,
  documents,
  expenseCategories,
  inboxItems,
  files,
  documentAttachments,
} from "@opentab/db/schema";
import {
  seedBill,
  vatEntered,
  type TypedPurchase,
} from "./helpers/purchase-view";
import { insertInvoices } from "./helpers/sale-rows";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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

import { listExceptions } from "./helpers/inbox-readers";
import type { ExceptionKind } from "@/lib/inbox";
import { confirmNoVat } from "./helpers/inbox-writers";

describe("listExceptions", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "exceptions-a", "GR");
    const [cat] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", name: "Other", code: "other" })
      .returning();
    categoryId = cat.id;
  });

  afterAll(async () => {
    await teardown();
  });

  async function attach(billId: string) {
    n += 1;
    const [file] = await dbHolder.current
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey: `${orgId}/bills/${n}.pdf`,
        originalName: "r.pdf",
        mimeType: "application/pdf",
        size: 1,
        sha256: String(n).padStart(64, "e"),
      })
      .returning();
    await dbHolder.current.insert(documentAttachments).values({
      orgId,
      documentId: billId,
      fileId: file.id,
      provenance: "manual",
    });
  }

  const bill = (overrides: TypedPurchase = {}) =>
    seedBill(dbHolder.current, orgId, {
      categoryId,
      supplierInvoiceNumber: `C${(n += 1)}`,
      ...overrides,
    });

  /** A complete bill: category, receipt and VAT all present. */
  async function completeExpense(overrides: TypedPurchase = {}) {
    const made = await bill(overrides);
    await attach(made.id);
    return made;
  }

  const noVat = { taxAmount: "0.00", taxRate: "0.00" };

  const kindsFor = async (
    match: {
      documentId?: string;
      inboxItemId?: string;
    },
    period?: { from?: string; to?: string },
  ): Promise<ExceptionKind[]> =>
    (await listExceptions(orgId, { period }))
      .filter(
        (r) =>
          (match.documentId && r.documentId === match.documentId) ||
          (match.inboxItemId && r.inboxItemId === match.inboxItemId),
      )
      .map((r) => r.kind);

  it("a complete expense is not listed", async () => {
    const expense = await completeExpense();

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("expense_missing_receipt appears and disappears when a receipt is added", async () => {
    const expense = await bill();
    expect(await kindsFor({ documentId: expense.id })).toEqual([
      "expense_missing_receipt",
    ]);

    await attach(expense.id);

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("expense_missing_category appears and disappears when a category is set", async () => {
    const expense = await completeExpense({ categoryId: null });
    expect(await kindsFor({ documentId: expense.id })).toEqual([
      "expense_missing_category",
    ]);

    await dbHolder.current
      .update(documents)
      .set({ categoryId })
      .where(and(eq(documents.id, expense.id), eq(documents.orgId, orgId)));

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("expense_missing_vat lists a domestic zero-VAT expense and drops it once VAT is set", async () => {
    const expense = await completeExpense(noVat);
    expect(await kindsFor({ documentId: expense.id })).toEqual([
      "expense_missing_vat",
    ]);

    await vatEntered(dbHolder.current, orgId, expense.id, {
      rate: "24.00",
      vat: "24.00",
    });

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("expense_missing_vat never lists a foreign supplier", async () => {
    const [foreign] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Foreign", countryCode: "DE" })
      .returning();
    const expense = await completeExpense({
      ...noVat,
      contactId: foreign.id,
      counterpartyCountry: "DE",
    });

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("expense_missing_vat lists a domestic contact and an unknown country", async () => {
    const [domestic] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Local", countryCode: "GR" })
      .returning();
    const [unknown] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Unknown" })
      .returning();
    const a = await completeExpense({
      ...noVat,
      contactId: domestic.id,
      counterpartyCountry: "GR",
    });
    const b = await completeExpense({ ...noVat, contactId: unknown.id });

    expect(await kindsFor({ documentId: a.id })).toEqual([
      "expense_missing_vat",
    ]);
    expect(await kindsFor({ documentId: b.id })).toEqual([
      "expense_missing_vat",
    ]);
  });

  it("mark no VAT removes the row permanently", async () => {
    const expense = await completeExpense(noVat);
    expect(await kindsFor({ documentId: expense.id })).toEqual([
      "expense_missing_vat",
    ]);

    await confirmNoVat(orgId, expense.id);

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("received_missing_pdf lists a mydata expense without a file, not expense_missing_receipt", async () => {
    const expense = await bill({ fromTaxOffice: true });
    expect(await kindsFor({ documentId: expense.id })).toEqual([
      "received_missing_pdf",
    ]);

    await attach(expense.id);

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("issued_missing_pdf lists an external invoice without a file", async () => {
    const [contact] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const values = {
      orgId,
      contactId: contact.id,
      contactName: "Client",
      issueDate: "2026-03-10",
    };
    const [external] = await insertInvoices(dbHolder.current, {
      ...values,
      external: true,
    });
    const [own] = await insertInvoices(dbHolder.current, values);
    expect(await kindsFor({ documentId: external.id })).toEqual([
      "issued_missing_pdf",
    ]);
    expect(await kindsFor({ documentId: own.id })).toEqual([]);

    const [file] = await dbHolder.current
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey: "z",
        sha256: "c".repeat(64),
        mimeType: "application/pdf",
        size: 1,
        originalName: "i.pdf",
      })
      .returning();
    await dbHolder.current.insert(documentAttachments).values({
      orgId,
      documentId: external.id,
      fileId: file.id,
      provenance: "original",
    });

    expect(await kindsFor({ documentId: external.id })).toEqual([]);
  });

  it("issued_missing_pdf skips an imported external invoice, still lists a synced one", async () => {
    const values = {
      orgId,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      issuer: "external",
      status: "issued",
      ...numberColumns("EXT 1"),
      counterpartyName: "Client",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
    };
    const [imported] = await dbHolder.current
      .insert(documents)
      .values({ ...values, origin: "import" })
      .returning();
    const [synced] = await dbHolder.current
      .insert(documents)
      .values({
        ...values,
        ...numberColumns("EXT 2"),
        origin: "integration",
        integration: "mydata",
      })
      .returning();

    expect(await kindsFor({ documentId: imported.id })).toEqual([]);
    expect(await kindsFor({ documentId: synced.id })).toEqual([
      "issued_missing_pdf",
    ]);
  });

  it("unprocessed_source_record lists an UNMATCHED row until it is linked", async () => {
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        source: "mydata_received",
        orgId,
        kind: "bill",
        externalRef: "UNPROC-1",
      })
      .returning();
    expect(await kindsFor({ inboxItemId: doc.id })).toEqual([
      "unprocessed_source_record",
    ]);

    await dbHolder.current
      .update(inboxItems)
      .set({ status: 3 })
      .where(and(eq(inboxItems.id, doc.id), eq(inboxItems.orgId, orgId)));

    expect(await kindsFor({ inboxItemId: doc.id })).toEqual([]);
  });

  it("filters by period", async () => {
    const expense = await bill({ expenseDate: "2025-01-15" });

    expect(
      await kindsFor(
        { documentId: expense.id },
        { from: "2025-01-01", to: "2025-01-31" },
      ),
    ).toEqual(["expense_missing_receipt"]);
    expect(
      await kindsFor({ documentId: expense.id }, { from: "2025-02-01" }),
    ).toEqual([]);
  });

  it("open_flag lists an open flag and drops it when dismissed; vat_zero_confirmed is not listed", async () => {
    const expense = await completeExpense();
    const [flag] = await dbHolder.current
      .insert(documentFlags)
      .values({ orgId, kind: "possible_duplicate", documentId: expense.id })
      .returning();
    expect(await kindsFor({ documentId: expense.id })).toEqual(["open_flag"]);

    await dbHolder.current
      .update(documentFlags)
      .set({ status: "dismissed" })
      .where(
        and(eq(documentFlags.id, flag.id), eq(documentFlags.orgId, orgId)),
      );
    await confirmNoVat(orgId, expense.id);

    expect(await kindsFor({ documentId: expense.id })).toEqual([]);
  });

  it("lists each group newest first, with the id as the tie-break", async () => {
    const orderOrg = await seedOrg(dbHolder.current, "exceptions-order", "GR");
    const dates = [
      "2026-01-05",
      "2026-03-01",
      "2026-03-01",
      "2026-02-10",
      "2026-03-01",
      "2026-03-01",
      "2026-03-01",
    ];
    const made = [];
    for (const expenseDate of dates) {
      const { id } = await seedBill(dbHolder.current, orderOrg, {
        expenseDate,
        supplierInvoiceNumber: `O${made.length}`,
      });
      made.push({ id, expenseDate });
    }
    const expected = [...made]
      .sort(
        (a, b) =>
          b.expenseDate.localeCompare(a.expenseDate) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .map((e) => e.id);

    const rows = await listExceptions(orderOrg);

    const receipts = rows.filter((r) => r.kind === "expense_missing_receipt");
    expect(receipts.map((r) => r.documentId)).toEqual(expected);
  });
});
