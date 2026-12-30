import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// Characterisation of GET /api/credit-notes/[id]/pdf: pins status codes,
// headers, filenames, the org-scoped parent invoice number and the 500 shape.

const { dbHolder, getSessionMock, generatePdfMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  generatePdfMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: generatePdfMock,
}));

import { GET } from "@/app/api/credit-notes/[id]/pdf/route";

const FAKE_PDF = Buffer.from("%PDF-fake");
const call = (id: string) =>
  GET(new Request("http://x"), { params: Promise.resolve({ id }) });

describe("GET /api/credit-notes/[id]/pdf", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let withParentId: string;
  let crossOrgParentId: string;
  let draftId: string;
  let greekId: string;
  let orgBCreditNoteId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const db = ctx.db;

    const mkOrg = async (slug: string) =>
      (
        await db
          .insert(organisations)
          .values({ name: slug, slug, countryCode: "GR" })
          .returning()
      )[0];
    const orgA = await mkOrg("cn-route-a");
    const orgB = await mkOrg("cn-route-b");
    orgAId = orgA.id;
    const mkContact = async (orgId: string) =>
      (
        await db
          .insert(contacts)
          .values({ orgId, displayName: "Client" })
          .returning()
      )[0];
    const cA = await mkContact(orgA.id);
    const cB = await mkContact(orgB.id);
    const mkInvoice = async (
      orgId: string,
      contactId: string,
      invoiceNumber: string,
    ) =>
      (
        await db
          .insert(invoices)
          .values({
            orgId,
            contactId,
            contactName: "Client",
            invoiceNumber,
            issueDate: "2026-04-25",
            status: INVOICE_STATUS.SENT,
          })
          .returning()
      )[0].id;
    const parentA = await mkInvoice(orgA.id, cA.id, "INV-PARENT-A");
    const parentB = await mkInvoice(orgB.id, cB.id, "INV-SECRET-B");

    const mkCn = async (
      orgId: string,
      contactId: string,
      creditNoteNumber: string | null,
      invoiceId: string | null,
    ) =>
      (
        await db
          .insert(creditNotes)
          .values({
            orgId,
            contactId,
            contactName: "Client",
            creditNoteNumber,
            invoiceId,
            status: CREDIT_NOTE_STATUS.SENT,
            issueDate: "2026-04-25",
            reason: CREDIT_NOTE_REASON.RETURN,
          })
          .returning()
      )[0].id;
    withParentId = await mkCn(orgA.id, cA.id, "CN-0001", parentA);
    crossOrgParentId = await mkCn(orgA.id, cA.id, "CN-0002", parentB);
    draftId = await mkCn(orgA.id, cA.id, null, null);
    greekId = await mkCn(orgA.id, cA.id, "ΠΙΣ-0001", null);
    orgBCreditNoteId = await mkCn(orgB.id, cB.id, "CN-B-001", null);
  });

  afterAll(async () => {
    await teardown();
  });

  const resetMocks = () => {
    generatePdfMock.mockReset().mockResolvedValue(FAKE_PDF);
    getSessionMock.mockResolvedValue({
      org: { id: orgAId, countryCode: "GR" },
    });
  };

  it("401 without a session", async () => {
    resetMocks();
    getSessionMock.mockResolvedValue(null);
    const res = await call(withParentId);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("404 for unknown id and for another org's credit note", async () => {
    resetMocks();
    for (const id of [
      "00000000-0000-4000-8000-000000000000",
      orgBCreditNoteId,
    ]) {
      const res = await call(id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("200 with headers, filename and the same-org parent invoice number", async () => {
    resetMocks();
    const res = await call(withParentId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="CN-0001.pdf"',
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(FAKE_PDF);
    const html = generatePdfMock.mock.calls[0][0] as string;
    expect(html).toContain("CN-0001");
    expect(html).toContain("INV-PARENT-A");
  });

  it("does not leak a parent invoice number from another org", async () => {
    resetMocks();
    const res = await call(crossOrgParentId);
    expect(res.status).toBe(200);
    expect(generatePdfMock.mock.calls[0][0]).not.toContain("INV-SECRET-B");
  });

  it("200 with an encoded Content-Disposition for a Greek credit note number", async () => {
    resetMocks();
    const res = await call(greekId);
    expect(res.status).toBe(200);
    const header = res.headers.get("Content-Disposition") ?? "";
    expect(header).toContain("filename=");
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent("ΠΙΣ-0001.pdf"));
    expect(header).toMatch(/^[\x20-\x7e]*$/);
  });

  it("draft uses draft-cn-<id8>.pdf filename", async () => {
    resetMocks();
    const res = await call(draftId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="draft-cn-${draftId.slice(0, 8)}.pdf"`,
    );
  });

  it("500 JSON with requestId when the generator throws", async () => {
    resetMocks();
    generatePdfMock.mockRejectedValue(new Error("gotenberg down"));
    const res = await call(withParentId);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("PDF generation failed. Please try again.");
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
