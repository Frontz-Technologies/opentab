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
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// Characterisation of GET /api/invoices/[id]/pdf: pins status codes,
// headers, filenames, footer blocks and the 500 shape.

const { dbHolder, getSessionMock, generatePdfMock, getProviderMock } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    generatePdfMock: vi.fn(),
    getProviderMock: vi.fn(),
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
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));

import { GET } from "@/app/api/invoices/[id]/pdf/route";

const FAKE_PDF = Buffer.from("%PDF-fake");
const call = (id: string) =>
  GET(new Request("http://x"), { params: Promise.resolve({ id }) });

describe("GET /api/invoices/[id]/pdf", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let numberedId: string;
  let draftId: string;
  let greekId: string;
  let pendingId: string;
  let orgBInvoiceId: string;
  const renderOnPdf = vi.fn();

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
    const orgA = await mkOrg("pdf-route-a");
    const orgB = await mkOrg("pdf-route-b");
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
      invoiceNumber: string | null,
      status: number,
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
            status,
          })
          .returning()
      )[0].id;
    numberedId = await mkInvoice(
      orgA.id,
      cA.id,
      "INV-0001",
      INVOICE_STATUS.SENT,
    );
    pendingId = await mkInvoice(
      orgA.id,
      cA.id,
      "INV-0002",
      INVOICE_STATUS.SENT,
    );
    draftId = await mkInvoice(orgA.id, cA.id, null, INVOICE_STATUS.DRAFT);
    greekId = await mkInvoice(orgA.id, cA.id, "ΤΙΜ-0001", INVOICE_STATUS.SENT);
    orgBInvoiceId = await mkInvoice(
      orgB.id,
      cB.id,
      "INV-B-001",
      INVOICE_STATUS.SENT,
    );

    const sub = (invoiceId: string, status: number) => ({
      orgId: orgA.id,
      invoiceId,
      countryCode: "GR",
      kind: "mydata",
      status,
      externalId: "MARK-1",
      qrUrl: "https://qr.example/1",
    });
    await db
      .insert(countryIntegrationSubmissions)
      .values([
        sub(numberedId, COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED),
        sub(pendingId, COUNTRY_INTEGRATION_SUBMISSION_STATUS.PENDING),
      ]);
  });

  afterAll(async () => {
    await teardown();
  });

  const resetMocks = () => {
    generatePdfMock.mockReset().mockResolvedValue(FAKE_PDF);
    renderOnPdf.mockReset().mockResolvedValue("<p>FOOTER-BLOCK</p>");
    getProviderMock.mockReset().mockReturnValue({
      code: "GR",
      integrations: [{ kind: "mydata", renderOnPdf }],
    });
    getSessionMock.mockResolvedValue({
      org: { id: orgAId, countryCode: "GR" },
    });
  };

  it("401 without a session", async () => {
    resetMocks();
    getSessionMock.mockResolvedValue(null);
    const res = await call(numberedId);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("404 for unknown id and for another org's invoice", async () => {
    resetMocks();
    for (const id of ["00000000-0000-4000-8000-000000000000", orgBInvoiceId]) {
      const res = await call(id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("200 with headers and number filename; confirmed submission adds footer block", async () => {
    resetMocks();
    const res = await call(numberedId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="INV-0001.pdf"',
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(FAKE_PDF);
    const html = generatePdfMock.mock.calls[0][0] as string;
    expect(html).toContain("INV-0001");
    expect(html).toContain("FOOTER-BLOCK");
    expect(renderOnPdf).toHaveBeenCalledWith({
      invoice: { invoiceNumber: "INV-0001" },
      submission: { externalId: "MARK-1", qrUrl: "https://qr.example/1" },
    });
  });

  it("200 with an encoded Content-Disposition for a Greek invoice number", async () => {
    resetMocks();
    const res = await call(greekId);
    expect(res.status).toBe(200);
    const header = res.headers.get("Content-Disposition") ?? "";
    expect(header).toContain("filename=");
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent("ΤΙΜ-0001.pdf"));
    expect(header).toMatch(/^[\x20-\x7e]*$/);
  });

  it("no footer block for a PENDING submission", async () => {
    resetMocks();
    const res = await call(pendingId);
    expect(res.status).toBe(200);
    expect(renderOnPdf).not.toHaveBeenCalled();
    expect(generatePdfMock.mock.calls[0][0]).not.toContain("FOOTER-BLOCK");
  });

  it("draft uses draft-<id8>.pdf filename and no footer block", async () => {
    resetMocks();
    const res = await call(draftId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="draft-${draftId.slice(0, 8)}.pdf"`,
    );
    expect(renderOnPdf).not.toHaveBeenCalled();
  });

  it("500 JSON with requestId when the generator throws", async () => {
    resetMocks();
    generatePdfMock.mockRejectedValue(new Error("gotenberg down"));
    const res = await call(numberedId);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("PDF generation failed. Please try again.");
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
