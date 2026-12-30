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

const { dbHolder, generatePdfMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  generatePdfMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: generatePdfMock,
}));

import { renderCreditNotePdf } from "@/lib/invoicing";

const FAKE_PDF = Buffer.from("%PDF-fake");

describe("renderCreditNotePdf", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let withParentId: string;
  let crossOrgParentId: string;
  let draftId: string;
  let otherOrgId: string;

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
    const orgA = await mkOrg("render-cn-a");
    const orgB = await mkOrg("render-cn-b");
    orgAId = orgA.id;
    const mkContact = async (orgId: string) =>
      (
        await db
          .insert(contacts)
          .values({ orgId, displayName: "Client" })
          .returning()
      )[0].id;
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
    const parentA = await mkInvoice(orgA.id, cA, "INV-PARENT-A");
    const parentB = await mkInvoice(orgB.id, cB, "INV-SECRET-B");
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
    withParentId = await mkCn(orgA.id, cA, "CN-0001", parentA);
    crossOrgParentId = await mkCn(orgA.id, cA, "CN-0002", parentB);
    draftId = await mkCn(orgA.id, cA, null, null);
    otherOrgId = await mkCn(orgB.id, cB, "CN-B-1", null);
  });

  afterAll(async () => {
    await teardown();
  });

  const reset = () => generatePdfMock.mockReset().mockResolvedValue(FAKE_PDF);

  it("returns pdf, filename, meta and the same-org parent invoice number", async () => {
    reset();
    const result = await renderCreditNotePdf(orgAId, withParentId);
    expect(result!.pdf).toEqual(FAKE_PDF);
    expect(result!.filename).toBe("CN-0001.pdf");
    expect(result!.meta).toMatchObject({ itemCount: 0 });
    expect(generatePdfMock.mock.calls[0][0]).toContain("INV-PARENT-A");
  });

  it("omits a parent invoice number from another org", async () => {
    reset();
    const result = await renderCreditNotePdf(orgAId, crossOrgParentId);
    expect(result).not.toBeNull();
    expect(generatePdfMock.mock.calls[0][0]).not.toContain("INV-SECRET-B");
  });

  it("uses the draft filename for an unnumbered credit note", async () => {
    reset();
    const result = await renderCreditNotePdf(orgAId, draftId);
    expect(result!.filename).toBe(`draft-cn-${draftId.slice(0, 8)}.pdf`);
  });

  it("returns null for unknown and other-org ids without rendering", async () => {
    reset();
    expect(
      await renderCreditNotePdf(orgAId, "00000000-0000-4000-8000-000000000000"),
    ).toBeNull();
    expect(await renderCreditNotePdf(orgAId, otherOrgId)).toBeNull();
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("throws when the generator throws", async () => {
    reset();
    generatePdfMock.mockRejectedValue(new Error("gotenberg down"));
    await expect(renderCreditNotePdf(orgAId, withParentId)).rejects.toThrow(
      "gotenberg down",
    );
  });
});
