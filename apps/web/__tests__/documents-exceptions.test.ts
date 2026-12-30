import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentFlags,
  documents,
  expenseAttachments,
  expenseCategories,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  files,
  documentAttachments,
} from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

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

import { confirmNoVat, listExceptions } from "@/lib/documents";
import type { ExceptionKind } from "@/lib/documents";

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

  /** A complete expense: category, receipt and VAT all present. */
  async function completeExpense(
    overrides: Partial<typeof expenses.$inferInsert> & {
      taxRate?: string;
    } = {},
  ) {
    n += 1;
    const expense = await seedExpense(dbHolder.current, orgId, {
      categoryId,
      supplierInvoiceNumber: `C${n}`,
      ...overrides,
    });
    await dbHolder.current.insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: `${orgId}/expenses/${expense.id}.pdf`,
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: 1,
      fileHash: `h${n}`,
    });
    return expense;
  }

  const kindsFor = async (
    match: {
      expenseId?: string;
      invoiceId?: string;
      inboundDocumentId?: string;
    },
    period?: { from?: string; to?: string },
  ): Promise<ExceptionKind[]> =>
    (await listExceptions(orgId, { period }))
      .filter(
        (r) =>
          (match.expenseId && r.expenseId === match.expenseId) ||
          (match.invoiceId && r.invoiceId === match.invoiceId) ||
          (match.inboundDocumentId &&
            r.inboundDocumentId === match.inboundDocumentId),
      )
      .map((r) => r.kind);

  it("a complete expense is not listed", async () => {
    const expense = await completeExpense();

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
  });

  it("expense_missing_receipt appears and disappears when a receipt is added", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, { categoryId });
    expect(await kindsFor({ expenseId: expense.id })).toEqual([
      "expense_missing_receipt",
    ]);

    await dbHolder.current.insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: "x",
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: 1,
      fileHash: "hx",
    });

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
  });

  it("expense_missing_category appears and disappears when a category is set", async () => {
    const expense = await completeExpense({ categoryId: null });
    expect(await kindsFor({ expenseId: expense.id })).toEqual([
      "expense_missing_category",
    ]);

    await dbHolder.current
      .update(expenses)
      .set({ categoryId })
      .where(and(eq(expenses.id, expense.id), eq(expenses.orgId, orgId)));

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
  });

  it("expense_missing_vat lists a domestic zero-VAT expense and drops it once VAT is set", async () => {
    const expense = await completeExpense({ taxRate: "0.00" });
    expect(await kindsFor({ expenseId: expense.id })).toEqual([
      "expense_missing_vat",
    ]);

    await dbHolder.current.execute(
      sql`UPDATE expense_item SET tax_rate = '24.00' WHERE expense_id = ${expense.id}`,
    );

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
  });

  it("expense_missing_vat never lists a foreign supplier", async () => {
    const [foreign] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Foreign", countryCode: "DE" })
      .returning();
    const expense = await completeExpense({
      taxRate: "0.00",
      contactId: foreign.id,
    });

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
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
      taxRate: "0.00",
      contactId: domestic.id,
    });
    const b = await completeExpense({ taxRate: "0.00", contactId: unknown.id });

    expect(await kindsFor({ expenseId: a.id })).toEqual([
      "expense_missing_vat",
    ]);
    expect(await kindsFor({ expenseId: b.id })).toEqual([
      "expense_missing_vat",
    ]);
  });

  it("mark no VAT removes the row permanently", async () => {
    const expense = await completeExpense({ taxRate: "0.00" });
    expect(await kindsFor({ expenseId: expense.id })).toEqual([
      "expense_missing_vat",
    ]);

    await confirmNoVat(orgId, expense.id);

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
  });

  it("received_missing_pdf lists a mydata expense without a file, not expense_missing_receipt", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      categoryId,
      source: "mydata",
    });
    expect(await kindsFor({ expenseId: expense.id })).toEqual([
      "received_missing_pdf",
    ]);

    await dbHolder.current.insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: "y",
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: 1,
      fileHash: "hy",
    });

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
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
    expect(await kindsFor({ invoiceId: external.id })).toEqual([
      "issued_missing_pdf",
    ]);
    expect(await kindsFor({ invoiceId: own.id })).toEqual([]);

    const [file] = await dbHolder.current
      .insert(files)
      .values({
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

    expect(await kindsFor({ invoiceId: external.id })).toEqual([]);
  });

  it("issued_missing_pdf skips an imported external invoice, still lists a synced one", async () => {
    const values = {
      orgId,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      issuer: "external",
      status: "issued",
      number: "EXT 1",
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
        number: "EXT 2",
        origin: "integration",
        integration: "mydata",
      })
      .returning();

    expect(await kindsFor({ invoiceId: imported.id })).toEqual([]);
    expect(await kindsFor({ invoiceId: synced.id })).toEqual([
      "issued_missing_pdf",
    ]);
  });

  it("unprocessed_source_record lists an UNMATCHED row until it is linked", async () => {
    const [doc] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        externalRef: "UNPROC-1",
      })
      .returning();
    expect(await kindsFor({ inboundDocumentId: doc.id })).toEqual([
      "unprocessed_source_record",
    ]);

    await dbHolder.current
      .update(inboundDocuments)
      .set({ status: 3 })
      .where(
        and(eq(inboundDocuments.id, doc.id), eq(inboundDocuments.orgId, orgId)),
      );

    expect(await kindsFor({ inboundDocumentId: doc.id })).toEqual([]);
  });

  it("filters by period", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      categoryId,
      expenseDate: "2025-01-15",
    });

    expect(
      await kindsFor(
        { expenseId: expense.id },
        { from: "2025-01-01", to: "2025-01-31" },
      ),
    ).toEqual(["expense_missing_receipt"]);
    expect(
      await kindsFor({ expenseId: expense.id }, { from: "2025-02-01" }),
    ).toEqual([]);
  });

  it("open_flag lists an open flag and drops it when dismissed; vat_zero_confirmed is not listed", async () => {
    const expense = await completeExpense();
    const [flag] = await dbHolder.current
      .insert(documentFlags)
      .values({ orgId, kind: "possible_duplicate", expenseId: expense.id })
      .returning();
    expect(await kindsFor({ expenseId: expense.id })).toEqual(["open_flag"]);

    await dbHolder.current
      .update(documentFlags)
      .set({ status: "dismissed" })
      .where(
        and(eq(documentFlags.id, flag.id), eq(documentFlags.orgId, orgId)),
      );
    await confirmNoVat(orgId, expense.id);

    expect(await kindsFor({ expenseId: expense.id })).toEqual([]);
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
      made.push(
        await seedExpense(dbHolder.current, orderOrg, {
          expenseDate,
          categoryId,
        }),
      );
    }
    const expected = [...made]
      .sort(
        (a, b) =>
          b.expenseDate.localeCompare(a.expenseDate) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .map((e) => e.id);

    const rows = await listExceptions(orderOrg);

    expect(rows.map((r) => r.expenseId)).toEqual(expected);
  });
});
