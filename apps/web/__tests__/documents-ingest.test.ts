import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationSubmissions,
  documentFlags,
  expenseAttachments,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  invoices,
  organisations,
} from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";

const { dbHolder, files, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
  getSessionMock: vi.fn(),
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
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => files.get(key)),
  deleteTempFile: vi.fn(async (key: string) => {
    files.delete(key);
  }),
}));

vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  ingestSourceRecord,
  listDocuments,
  listExceptions,
  markSourceRecordsDeleted,
} from "@/lib/documents";
import { getFxRateWithFallback } from "@/lib/fx";
import { deleteExpense } from "@/app/(app)/expenses/actions";
import { processDeleteExpenseFiles } from "@/lib/jobs/processors/delete-expense-files";

describe("ingestSourceRecord", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "ingest-a");
  });

  afterAll(async () => {
    await teardown();
  });

  const countExpenses = async () =>
    (
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgId))
    ).length;

  it("ingesting the same (source, externalRef) twice gives one row and one expense", async () => {
    const record = sourceRecord({ externalRef: "MARK-ONCE" });

    const first = await ingestSourceRecord(orgId, record);
    const second = await ingestSourceRecord(orgId, record);

    expect(first.kind).toBe("created");
    expect(second).toEqual({
      kind: "duplicate",
      inboundDocumentId: first.inboundDocumentId,
    });
    const rows = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.externalRef, "MARK-ONCE"),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(
      (
        await dbHolder.current
          .select()
          .from(expenses)
          .where(and(eq(expenses.orgId, orgId), eq(expenses.source, "mydata")))
      ).length,
    ).toBe(1);
  });

  it("links a second record with the same UID by uid, and stores what differs on a review flag", async () => {
    const org = await seedOrg(dbHolder.current, "ingest-uid");
    const first = await ingestSourceRecord(
      org,
      sourceRecord({ sourceUid: "UID-S3", documentNumber: "UIDA 1" }),
    );
    expect(first.kind).toBe("created");
    const second = await ingestSourceRecord(
      org,
      sourceRecord({ sourceUid: "UID-S3", documentNumber: "UIDA 1" }),
    );
    expect(second.kind).toBe("linked");
    const [linked] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, second.inboundDocumentId));
    expect(linked.linkMethod).toBe("uid");

    const third = await ingestSourceRecord(
      org,
      sourceRecord({
        sourceUid: "UID-S3",
        documentNumber: "UIDA 1",
        amount: "130.00",
      }),
    );
    expect(third.kind).toBe("flagged");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, third.inboundDocumentId));
    expect(flag.detailJson).toMatchObject({
      differences: [{ field: "amount", ours: "124.00", theirs: "130.00" }],
    });
  });

  it("links by the number and amount with its own method", async () => {
    const org = await seedOrg(dbHolder.current, "ingest-num");
    await seedExpense(dbHolder.current, org);
    const out = await ingestSourceRecord(org, sourceRecord());
    expect(out.kind).toBe("linked");
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, out.inboundDocumentId));
    expect(row.linkMethod).toBe("vat_number_amount");
  });

  it("rejects a lone surrogate before storing a row or a file", async () => {
    const rowsBefore = await dbHolder.current.select().from(inboundDocuments);
    const filesBefore = files.size;

    await expect(
      ingestSourceRecord(
        orgId,
        sourceRecord({
          externalRef: "MARK-BAD",
          rawPayload: { note: "x\ud83d" },
          file: {
            buffer: Buffer.from("pdf"),
            name: "a.pdf",
            mimeType: "application/pdf",
          },
        }),
      ),
    ).rejects.toThrow();

    expect(await dbHolder.current.select().from(inboundDocuments)).toHaveLength(
      rowsBefore.length,
    );
    expect(files.size).toBe(filesBefore);
  });

  it("drafts a mydata expense for an unmatched received record", async () => {
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        counterpartyTaxId: "EL111111111",
        documentNumber: "X-1",
        amount: "62.00",
      }),
    );
    if (outcome.kind !== "created") throw new Error("expected created");

    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(
        and(eq(expenses.id, outcome.expenseId), eq(expenses.orgId, orgId)),
      );
    expect(expense.source).toBe("mydata");
    expect(expense.total).toBe("62.00");
    expect(expense.supplierInvoiceNumber).toBe("X-1");
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(doc.linkMethod).toBe("new");
  });

  it("leaves an unmatched transmitted record UNMATCHED and creates nothing", async () => {
    const before = await countExpenses();

    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({ source: "mydata_transmitted", direction: "sale" }),
    );

    expect(outcome.kind).toBe("unmatched");
    expect(await countExpenses()).toBe(before);
  });

  it("drafts in the org default currency when the record has none, else the record currency", async () => {
    const orgUsd = await seedOrg(dbHolder.current, "ingest-usd");
    await dbHolder.current
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, orgUsd));

    const noCurrency = await ingestSourceRecord(
      orgUsd,
      sourceRecord({ externalRef: "CUR-1", currency: null }),
    );
    const withCurrency = await ingestSourceRecord(
      orgUsd,
      sourceRecord({
        externalRef: "CUR-2",
        currency: "gbp",
        counterpartyTaxId: "999999999",
      }),
    );

    const currencyOf = async (outcome: { expenseId?: string }) =>
      (
        await dbHolder.current
          .select({ c: expenses.currencyCode })
          .from(expenses)
          .where(
            and(
              eq(expenses.id, outcome.expenseId as string),
              eq(expenses.orgId, orgUsd),
            ),
          )
      )[0].c;
    expect(await currencyOf(noCurrency as { expenseId: string })).toBe("USD");
    expect(await currencyOf(withCurrency as { expenseId: string })).toBe("GBP");
  });

  it("keeps the source file after the expense is deleted and files are cleaned up (user_deleted)", async () => {
    const buffer = Buffer.from("pdf bytes");
    const sha = createHash("sha256").update(buffer).digest("hex");
    const record = sourceRecord({
      externalRef: "MARK-DEL",
      counterpartyTaxId: "222222222",
      file: { buffer, name: "doc.pdf", mimeType: "application/pdf" },
    });
    const created = await ingestSourceRecord(orgId, record);
    if (created.kind !== "created") throw new Error("expected created");
    const key = `${orgId}/sources/${sha}.pdf`;
    const attachments = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, created.expenseId));
    expect(attachments).toHaveLength(1);
    expect(attachments[0].provenance).toBe("original");
    expect(attachments[0].filePath).toBe(key);

    await dbHolder.current.transaction(async (tx) => {
      await markSourceRecordsDeleted(tx as never, orgId, {
        expenseId: created.expenseId,
      });
      await tx
        .delete(expenses)
        .where(
          and(eq(expenses.id, created.expenseId), eq(expenses.orgId, orgId)),
        );
    });
    await processDeleteExpenseFiles({
      orgId,
      expenseId: created.expenseId,
      filePaths: attachments.map((a) => a.filePath),
    });

    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, created.inboundDocumentId));
    expect(doc.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(doc.ignoreReason).toBe("user_deleted");
    expect(files.has(key)).toBe(true);

    const before = await countExpenses();
    const again = await ingestSourceRecord(orgId, record);
    expect(again).toEqual({
      kind: "ignored",
      inboundDocumentId: created.inboundDocumentId,
    });
    expect(await countExpenses()).toBe(before);
  });

  const rowFor = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  it("stores a credit note unmatched: no expense, no link, no comparison", async () => {
    const orgCn = await seedOrg(dbHolder.current, "ingest-credit-note");
    const expense = await seedExpense(dbHolder.current, orgCn, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "123456789",
    });
    const before = (
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgCn))
    ).length;

    // Same tax ID, number and total as the expense above: must not link.
    const sameAsInvoice = await ingestSourceRecord(
      orgCn,
      sourceRecord({ kind: "credit_note", externalRef: "CN-1" }),
    );
    const unrelated = await ingestSourceRecord(
      orgCn,
      sourceRecord({
        kind: "credit_note",
        externalRef: "CN-2",
        counterpartyTaxId: "EL999999999",
        documentNumber: "CN 5",
      }),
    );

    expect(sameAsInvoice.kind).toBe("unmatched");
    expect(unrelated.kind).toBe("unmatched");
    const row = await rowFor(sameAsInvoice.inboundDocumentId);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(row.matchedExpenseId).toBeNull();
    expect(row.matchedInvoiceId).toBeNull();
    expect(
      (
        await dbHolder.current
          .select({ id: expenses.id })
          .from(expenses)
          .where(eq(expenses.orgId, orgCn))
      ).length,
    ).toBe(before);
    expect(
      await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.expenseId, expense.id)),
    ).toHaveLength(0);
    const exceptions = await listExceptions(orgCn);
    expect(
      exceptions.filter((e) => e.kind === "unprocessed_source_record"),
    ).toHaveLength(2);
  });

  it("rejects a kind that is not invoice, receipt or credit_note", async () => {
    await expect(
      ingestSourceRecord(orgId, sourceRecord({ kind: "credit-note" as never })),
    ).rejects.toThrow();
  });

  it("leaves a record in an unsupported currency unmatched, without throwing", async () => {
    const orgFx = await seedOrg(dbHolder.current, "ingest-unknown-currency");

    const outcome = await ingestSourceRecord(
      orgFx,
      sourceRecord({ currency: "XYZ", externalRef: "CUR-1" }),
    );

    expect(outcome.kind).toBe("unmatched");
    expect((await rowFor(outcome.inboundDocumentId)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
    expect(
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgFx)),
    ).toHaveLength(0);
  });

  it("leaves a record unmatched when no exchange rate can be fetched", async () => {
    const orgFx = await seedOrg(dbHolder.current, "ingest-no-rate");
    vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
      new Error("no rate"),
    );

    const outcome = await ingestSourceRecord(
      orgFx,
      sourceRecord({ currency: "USD", externalRef: "CUR-2" }),
    );

    expect(outcome.kind).toBe("unmatched");
    expect(
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgFx)),
    ).toHaveLength(0);
  });

  it("drafts a supported foreign currency with the fetched rate", async () => {
    const orgFx = await seedOrg(dbHolder.current, "ingest-fx-rate");
    vi.mocked(getFxRateWithFallback).mockResolvedValue({
      rate: 0.9,
    } as never);

    const outcome = await ingestSourceRecord(
      orgFx,
      sourceRecord({ currency: "USD", externalRef: "CUR-3" }),
    );
    vi.mocked(getFxRateWithFallback).mockImplementation(
      async () => ({ rate: 1 }) as never,
    );

    if (outcome.kind !== "created") throw new Error("expected created");
    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, outcome.expenseId));
    expect(expense.exchangeRate).toBe("0.900000");
  });

  it("sets the expense source from the record's source", async () => {
    const orgSrc = await seedOrg(dbHolder.current, "ingest-source-label");
    const fromMydata = await ingestSourceRecord(
      orgSrc,
      sourceRecord({
        source: "mydata_received",
        externalRef: "SRC-1",
        counterpartyTaxId: "EL111000111",
      }),
    );
    const fromMailbox = await ingestSourceRecord(
      orgSrc,
      sourceRecord({
        source: "mailbox",
        externalRef: "SRC-2",
        counterpartyTaxId: "EL222000222",
      }),
    );
    if (fromMydata.kind !== "created" || fromMailbox.kind !== "created") {
      throw new Error("expected created");
    }

    const sourceOf = async (id: string) =>
      (
        await dbHolder.current
          .select({ source: expenses.source })
          .from(expenses)
          .where(eq(expenses.id, id))
      )[0].source;
    expect(await sourceOf(fromMydata.expenseId)).toBe("mydata");
    expect(await sourceOf(fromMailbox.expenseId)).toBe("mailbox");

    // A mailbox expense without a file is still a source-record expense:
    // it shows as received_missing_pdf and its foundIn has no "opentab".
    const kinds = (await listExceptions(orgSrc))
      .filter((e) => e.expenseId === fromMailbox.expenseId)
      .map((e) => e.kind);
    expect(kinds).toContain("received_missing_pdf");
    expect(kinds).not.toContain("expense_missing_receipt");
    const doc = (await listDocuments(orgSrc)).find(
      (r) => r.id === fromMailbox.expenseId,
    );
    expect(doc?.foundIn).toEqual(["mailbox"]);
  });

  it("listDocuments returns one row per expense with every source in foundIn", async () => {
    const orgB = await seedOrg(dbHolder.current, "ingest-list");
    const expense = await seedExpense(dbHolder.current, orgB, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "123456789",
    });
    await ingestSourceRecord(
      orgB,
      sourceRecord({ source: "mydata_received", externalRef: "L-1" }),
    );
    await ingestSourceRecord(
      orgB,
      sourceRecord({ source: "mailbox", externalRef: "L-2" }),
    );

    const rows = await listDocuments(orgB);

    const matching = rows.filter((r) => r.id === expense.id);
    expect(matching).toHaveLength(1);
    expect(matching[0].foundIn.sort()).toEqual(
      ["mailbox", "mydata_received", "opentab"].sort(),
    );
    expect(rows).toHaveLength(1);
  });

  it("deleteExpense marks the linked source row IGNORED before deleting", async () => {
    const orgC = await seedOrg(dbHolder.current, "ingest-action");
    getSessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgC },
      role: "owner",
    });
    const created = await ingestSourceRecord(
      orgC,
      sourceRecord({ externalRef: "MARK-ACT", counterpartyTaxId: "777777777" }),
    );
    if (created.kind !== "created") throw new Error("expected created");

    const result = await deleteExpense(created.expenseId);

    expect(result).toEqual({ success: true });
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, created.inboundDocumentId));
    expect(doc.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(doc.ignoreReason).toBe("user_deleted");
  });

  it("deleting an expense with an open flag leaves the source row unprocessed and visible", async () => {
    const orgF = await seedOrg(dbHolder.current, "ingest-open-flag-delete");
    getSessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgF },
      role: "owner",
    });
    const expense = await seedExpense(dbHolder.current, orgF, {
      supplierInvoiceNumber: "OF1",
      contactVatNumber: "123456789",
    });
    const flagged = await ingestSourceRecord(
      orgF,
      sourceRecord({
        externalRef: "OF-1",
        documentNumber: "OF1",
        amount: "150.00",
      }),
    );
    expect(flagged.kind).toBe("flagged");

    expect(await deleteExpense(expense.id)).toEqual({ success: true });

    // A real document must stay visible: not IGNORED, still UNMATCHED.
    const row = await rowFor(flagged.inboundDocumentId);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(
      (await listExceptions(orgF)).some(
        (e) =>
          e.kind === "unprocessed_source_record" &&
          e.inboundDocumentId === flagged.inboundDocumentId,
      ),
    ).toBe(true);
  });

  it("deleteExpense fails cleanly for an unknown id", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgId },
      role: "owner",
    });

    const result = await deleteExpense("00000000-0000-4000-8000-000000000000");

    expect(result).toEqual({ success: false, error: "Expense not found" });
  });

  it("links a transmitted record to the OpenTab invoice with the same MARK and creates nothing", async () => {
    const orgD = await seedOrg(dbHolder.current, "ingest-mark");
    const [contact] = await dbHolder.current
      .insert(contacts)
      .values({ orgId: orgD, displayName: "Client" })
      .returning();
    const [invoice] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId: orgD,
        contactId: contact.id,
        contactName: "Client",
        issueDate: "2026-03-10",
      })
      .returning();
    await dbHolder.current.insert(countryIntegrationSubmissions).values({
      orgId: orgD,
      countryCode: "GR",
      kind: "mydata",
      invoiceId: invoice.id,
      externalId: "400009999",
    });

    const outcome = await ingestSourceRecord(
      orgD,
      sourceRecord({
        source: "mydata_transmitted",
        externalRef: "400009999",
      }),
    );

    expect(outcome).toMatchObject({ kind: "linked", invoiceId: invoice.id });
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.matchedInvoiceId).toBe(invoice.id);
    expect(doc.linkMethod).toBe("mark");
    expect(doc.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgD)),
    ).toHaveLength(0);
  });

  it("attaches the source file to the matched expense once and creates no second expense", async () => {
    const orgE = await seedOrg(dbHolder.current, "ingest-file");
    const expense = await seedExpense(dbHolder.current, orgE, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "123456789",
    });
    const buffer = Buffer.from("matched pdf");
    const sha = createHash("sha256").update(buffer).digest("hex");
    const file = { buffer, name: "m.pdf", mimeType: "application/pdf" };

    const first = await ingestSourceRecord(
      orgE,
      sourceRecord({ externalRef: "FILE-1", file }),
    );
    const second = await ingestSourceRecord(
      orgE,
      sourceRecord({ source: "mailbox", externalRef: "FILE-2", file }),
    );

    expect(first).toMatchObject({ kind: "linked", expenseId: expense.id });
    expect(second).toMatchObject({ kind: "linked", expenseId: expense.id });
    const attachments = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expense.id));
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      fileHash: sha,
      provenance: "original",
      filePath: `${orgE}/sources/${sha}.pdf`,
    });
    expect(
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(eq(expenses.orgId, orgE)),
    ).toHaveLength(1);
  });
});
