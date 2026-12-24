import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  expenseAttachments,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, files } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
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
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));

import { fetchDocumentPdf } from "@/lib/document-fetch";
import { storeAndAttachFile } from "@/lib/documents";
import { storeSourceFile } from "@/lib/expenses/file-storage";
import { StorageLimitError } from "@/lib/storage";
import type { safeFetch } from "@/lib/net-safety";

const LINK = "https://provider.example/inv/1";
const PDF = Buffer.from(`%PDF-1.4\n${"x".repeat(300)}\n%%EOF\n`, "latin1");

function answer(body: Buffer | string, status = 200, type?: string) {
  return vi.fn(async () => ({
    status,
    headers: type ? { "content-type": type } : {},
    body: Buffer.from(body),
    url: LINK,
  })) as unknown as typeof safeFetch & ReturnType<typeof vi.fn>;
}

describe("fetchDocumentPdf", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "fetch-a");
    otherOrgId = await seedOrg(ctx.db, "fetch-b");
  });
  afterAll(async () => {
    await teardown();
  });

  /** A linked source row (and its expense) whose payload holds `link`. */
  async function linkedDoc(
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
    link: string | null = LINK,
  ) {
    n += 1;
    const expense = await seedExpense(db(), orgId);
    const [doc] = await db()
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        externalRef: `4000${n}`,
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: expense.id,
        rawPayloadJson: link ? { downloadingInvoiceUrl: link } : {},
        ...over,
      })
      .returning();
    return { doc, expense };
  }
  const reload = async (id: string) =>
    (
      await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];
  const attachments = (expenseId: string) =>
    db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));

  it("attaches a real PDF as the original of the expense", async () => {
    const { doc, expense } = await linkedDoc();
    const f = answer(PDF, 200, "text/plain");
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("fetched");
    // The link comes from provider data: its lookups count for the organisation.
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({
      lookupKey: orgId,
    });

    const [att] = await attachments(expense.id);
    expect(att).toMatchObject({
      fileName: `mydata-${doc.externalRef}.pdf`,
      mimeType: "application/pdf",
      provenance: "original",
      inboundDocumentId: doc.id,
    });
    expect(await reload(doc.id)).toMatchObject({
      pdfState: "fetched",
      pdfHost: "provider.example",
      pdfAttempts: 1,
      filePath: att.filePath,
    });
    expect((await reload(doc.id)).pdfUrlHash).toHaveLength(64);
  });

  it("attaches to a linked external invoice", async () => {
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const [invoice] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: "2026-03-10",
        origin: "external",
      })
      .returning();
    const { doc } = await linkedDoc({
      matchedExpenseId: null,
      matchedInvoiceId: invoice.id,
      source: "mydata_transmitted",
    });
    expect(await fetchDocumentPdf(orgId, doc.id, answer(PDF))).toBe("fetched");
    const rows = await db()
      .select()
      .from(invoiceAttachments)
      .where(eq(invoiceAttachments.invoiceId, invoice.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].provenance).toBe("original");
  });

  it("stores nothing for a login page, and records the reason", async () => {
    const { doc, expense } = await linkedDoc();
    const f = answer("<html><input type=password></html>", 200, "text/html");
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("unavailable");
    expect(await attachments(expense.id)).toHaveLength(0);
    expect(await reload(doc.id)).toMatchObject({
      pdfReason: "login_required",
      filePath: null,
    });
  });

  it("makes no request when the user already has a file", async () => {
    const { doc, expense } = await linkedDoc();
    await db().insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: "k",
      fileName: "mine.pdf",
      mimeType: "application/pdf",
      fileSize: 1,
      fileHash: "h",
    });
    const f = answer(PDF);
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("skipped");
    expect(f).not.toHaveBeenCalled();
    expect(await attachments(expense.id)).toHaveLength(1);
  });

  it("lets a file added during the download win", async () => {
    const { doc, expense } = await linkedDoc();
    const f = vi.fn(async () => {
      await db().insert(expenseAttachments).values({
        expenseId: expense.id,
        filePath: "k2",
        fileName: "mine.pdf",
        mimeType: "application/pdf",
        fileSize: 1,
        fileHash: "h2",
      });
      return { status: 200, headers: {}, body: PDF, url: LINK };
    }) as unknown as typeof safeFetch;
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("skipped");
    const rows = await attachments(expense.id);
    expect(rows.map((r) => r.fileName)).toEqual(["mine.pdf"]);
  });

  it("drops the result when the document is ignored during the download", async () => {
    const { doc, expense } = await linkedDoc();
    const f = vi.fn(async () => {
      await db()
        .update(inboundDocuments)
        .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED })
        .where(eq(inboundDocuments.id, doc.id));
      return { status: 200, headers: {}, body: PDF, url: LINK };
    }) as unknown as typeof safeFetch;
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("gone");
    expect(await attachments(expense.id)).toHaveLength(0);
    expect(await reload(doc.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      filePath: null,
      pdfState: "pending",
    });
  });

  it("drops the result when the document is deleted during the download", async () => {
    const { doc, expense } = await linkedDoc();
    const f = vi.fn(async () => {
      await db()
        .delete(inboundDocuments)
        .where(eq(inboundDocuments.id, doc.id));
      return { status: 200, headers: {}, body: PDF, url: LINK };
    }) as unknown as typeof safeFetch;
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("gone");
    expect(await attachments(expense.id)).toHaveLength(0);
  });

  it("does not fetch again after the user removed the fetched file", async () => {
    const { doc, expense } = await linkedDoc();
    const f = answer(PDF);
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("fetched");
    await db()
      .delete(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expense.id));
    await db()
      .update(inboundDocuments)
      .set({ pdfNextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(inboundDocuments.id, doc.id));
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("not_claimed");
    expect(f).toHaveBeenCalledTimes(1);
    expect(await attachments(expense.id)).toHaveLength(0);
    expect((await reload(doc.id)).pdfState).toBe("fetched");
  });

  it("stores the file and the fetched state together", async () => {
    const { doc } = await linkedDoc();
    const result = await storeAndAttachFile(
      orgId,
      doc.id,
      PDF,
      "a.pdf",
      "application/pdf",
      true,
    );
    expect(result).toBe("attached");
    expect(await reload(doc.id)).toMatchObject({
      pdfState: "fetched",
      pdfReason: null,
      pdfNextAttemptAt: null,
    });
  });

  it("two runs at once make one request and one attachment", async () => {
    const { doc, expense } = await linkedDoc();
    const f = answer(PDF);
    const results = await Promise.all([
      fetchDocumentPdf(orgId, doc.id, f),
      fetchDocumentPdf(orgId, doc.id, f),
    ]);
    expect(results.sort()).toEqual(["fetched", "not_claimed"]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(await attachments(expense.id)).toHaveLength(1);
  });

  it("does not repeat a claimed row before its next-attempt time", async () => {
    const { doc } = await linkedDoc();
    const f = answer("", 503);
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("pending");
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("not_claimed");
    expect(f).toHaveBeenCalledTimes(1);
    await db()
      .update(inboundDocuments)
      .set({ pdfNextAttemptAt: new Date(Date.now() - 1000), pdfAttempts: 4 })
      .where(eq(inboundDocuments.id, doc.id));
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("failed");
    expect(await reload(doc.id)).toMatchObject({
      pdfState: "failed",
      pdfAttempts: 5,
      pdfNextAttemptAt: null,
    });
  });

  it("a storage error after the claim counts as an attempt and ends in failed", async () => {
    const { doc, expense } = await linkedDoc();
    vi.mocked(storeSourceFile).mockRejectedValue(new Error("disk full"));
    try {
      const f = answer(PDF);
      for (let i = 1; i <= 5; i++) {
        await db()
          .update(inboundDocuments)
          .set({ pdfNextAttemptAt: new Date(Date.now() - 1000) })
          .where(eq(inboundDocuments.id, doc.id));
        const result = await fetchDocumentPdf(orgId, doc.id, f);
        expect(result).toBe(i < 5 ? "pending" : "failed");
      }
    } finally {
      vi.mocked(storeSourceFile).mockReset();
      vi.mocked(storeSourceFile).mockImplementation(
        async (o: string, sha: string, _b: Buffer, name: string) =>
          `${o}/sources/${sha}.${name.split(".").pop()}`,
      );
    }
    expect((await reload(doc.id)).pdfState).toBe("failed");
    expect(await attachments(expense.id)).toHaveLength(0);
  });

  it("a demo organisation with no room fails the fetch at once, without retries", async () => {
    const { doc, expense } = await linkedDoc();
    vi.mocked(storeSourceFile).mockRejectedValue(new StorageLimitError());
    try {
      expect(await fetchDocumentPdf(orgId, doc.id, answer(PDF))).toBe("failed");
    } finally {
      vi.mocked(storeSourceFile).mockReset();
      vi.mocked(storeSourceFile).mockImplementation(
        async (o: string, sha: string, _b: Buffer, name: string) =>
          `${o}/sources/${sha}.${name.split(".").pop()}`,
      );
    }
    expect((await reload(doc.id)).pdfReason).toBe("storage_limit");
    expect(await attachments(expense.id)).toHaveLength(0);
  });

  it("refuses a download that ended on another port after a redirect", async () => {
    const { doc, expense } = await linkedDoc();
    const f = vi.fn(async () => ({
      status: 200,
      headers: {},
      body: PDF,
      url: "https://provider.example:8443/x.pdf",
    })) as unknown as typeof safeFetch;
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("blocked");
    expect(await attachments(expense.id)).toHaveLength(0);
  });

  it("blocks a bad link without a request", async () => {
    const { doc } = await linkedDoc({}, "http://provider.example/a");
    const f = answer(PDF);
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("blocked");
    expect(f).not.toHaveBeenCalled();
  });

  it("leaves a row with no link alone", async () => {
    const { doc } = await linkedDoc({}, null);
    const f = answer(PDF);
    expect(await fetchDocumentPdf(orgId, doc.id, f)).toBe("no_link");
    expect(await reload(doc.id)).toMatchObject({
      pdfState: null,
      pdfAttempts: 0,
    });
    expect(f).not.toHaveBeenCalled();
  });

  it("ignores unlinked rows, mailbox rows, other orgs and bad ids", async () => {
    const f = answer(PDF);
    const unlinked = await linkedDoc({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
    });
    const mailbox = await linkedDoc({ source: "mailbox" });
    const mine = await linkedDoc();
    expect(await fetchDocumentPdf(orgId, unlinked.doc.id, f)).toBe(
      "not_claimed",
    );
    expect(await fetchDocumentPdf(orgId, mailbox.doc.id, f)).toBe(
      "not_claimed",
    );
    expect(await fetchDocumentPdf(otherOrgId, mine.doc.id, f)).toBe(
      "not_claimed",
    );
    expect(await fetchDocumentPdf(orgId, "not-a-uuid", f)).toBe("not_claimed");
    expect(f).not.toHaveBeenCalled();
  });
});
