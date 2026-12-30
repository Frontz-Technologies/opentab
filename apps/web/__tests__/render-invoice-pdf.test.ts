import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

const { dbHolder, generatePdfMock, getProviderMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  generatePdfMock: vi.fn(),
  getProviderMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: generatePdfMock,
}));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));

import { renderInvoicePdf } from "@/lib/invoicing";

const FAKE_PDF = Buffer.from("%PDF-1.7 fake \x00\x01\x02 bytes");

describe("renderInvoicePdf", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let numberedId: string;
  let draftId: string;
  let otherOrgInvoiceId: string;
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
    const orgA = await mkOrg("render-inv-a");
    const orgB = await mkOrg("render-inv-b");
    orgAId = orgA.id;
    const mkInv = async (
      orgId: string,
      invoiceNumber: string | null,
      status: number,
    ) => {
      const [c] = await db
        .insert(contacts)
        .values({ orgId, displayName: "Client" })
        .returning();
      const [inv] = await db
        .insert(invoices)
        .values({
          orgId,
          contactId: c.id,
          contactName: "Client",
          invoiceNumber,
          issueDate: "2026-04-25",
          status,
        })
        .returning();
      return inv.id;
    };
    numberedId = await mkInv(orgA.id, "INV-0001", INVOICE_STATUS.SENT);
    draftId = await mkInv(orgA.id, null, INVOICE_STATUS.DRAFT);
    otherOrgInvoiceId = await mkInv(orgB.id, "INV-B-1", INVOICE_STATUS.SENT);
    await db.insert(countryIntegrationSubmissions).values({
      orgId: orgA.id,
      invoiceId: numberedId,
      countryCode: "GR",
      kind: "mydata",
      status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
      externalId: "MARK-1",
      qrUrl: "https://qr.example/1",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  const reset = () => {
    generatePdfMock.mockReset().mockResolvedValue(FAKE_PDF);
    renderOnPdf.mockReset().mockResolvedValue("<p>FOOTER-BLOCK</p>");
    getProviderMock.mockReset().mockReturnValue({
      code: "GR",
      integrations: [{ kind: "mydata", renderOnPdf }],
    });
  };

  it("returns pdf, filename and meta for an own invoice, with footer block", async () => {
    reset();
    const result = await renderInvoicePdf(orgAId, numberedId);
    expect(result).not.toBeNull();
    expect(result!.pdf).toEqual(FAKE_PDF);
    expect(result!.filename).toBe("INV-0001.pdf");
    expect(result!.meta).toMatchObject({
      itemCount: 0,
      footerBlockCount: 1,
      countryCode: "GR",
    });
    expect(result!.meta.htmlBytes).toBeGreaterThan(0);
    expect(generatePdfMock.mock.calls[0][0]).toContain("FOOTER-BLOCK");
  });

  it("uses the draft filename for an unnumbered invoice", async () => {
    reset();
    const result = await renderInvoicePdf(orgAId, draftId);
    expect(result!.filename).toBe(`draft-${draftId.slice(0, 8)}.pdf`);
    expect(result!.meta.footerBlockCount).toBe(0);
  });

  it("returns null for unknown and other-org ids without rendering", async () => {
    reset();
    expect(
      await renderInvoicePdf(orgAId, "00000000-0000-4000-8000-000000000000"),
    ).toBeNull();
    expect(await renderInvoicePdf(orgAId, otherOrgInvoiceId)).toBeNull();
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("throws when the generator throws", async () => {
    reset();
    generatePdfMock.mockRejectedValue(new Error("gotenberg down"));
    await expect(renderInvoicePdf(orgAId, numberedId)).rejects.toThrow(
      "gotenberg down",
    );
  });

  it("output piped through Readable.from into putFileStream reads back identical", async () => {
    reset();
    const dir = await mkdtemp(join(tmpdir(), "render-inv-"));
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("UPLOADS_DIR", dir);
    try {
      const { putFileStream } = await import("@/lib/storage/streams");
      const result = await renderInvoicePdf(orgAId, numberedId);
      await putFileStream("pkg/inv.pdf", Readable.from(result!.pdf));
      expect(await readFile(join(dir, "pkg/inv.pdf"))).toEqual(FAKE_PDF);
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
