import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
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

const { dbHolder, getProviderMock, submitMock, submitCreditNoteMock } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getProviderMock: vi.fn(),
    submitMock: vi.fn(),
    submitCreditNoteMock: vi.fn(),
  }));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/country", () => ({
  getCountryProvider: getProviderMock,
}));

vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";
import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("external invoices are never submitted to country integrations", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let orgCtx: { id: string; taxId: string | null; countryCode: string | null };
  let externalInvoiceId: string;
  let ownInvoiceId: string;
  let contactId: string;

  async function makeInvoice(origin: "external" | "opentab", number: string) {
    const [inv] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId,
        invoiceNumber: number,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        status: INVOICE_STATUS.SENT,
        origin,
      })
      .returning();
    return inv.id;
  }

  async function makeCreditNote(invoiceId: string, number: string) {
    const [cn] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        invoiceId,
        creditNoteNumber: number,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    return cn.id;
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Guard Org",
        slug: "guard-org",
        countryCode: "GR",
        taxId: "123456789",
      })
      .returning();
    orgId = org.id;
    orgCtx = { id: orgId, taxId: "123456789", countryCode: "GR" };

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Test Client" })
      .returning();
    contactId = contact.id;

    externalInvoiceId = await makeInvoice("external", "EXT-0001");
    ownInvoiceId = await makeInvoice("opentab", "INV-0001");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    submitMock
      .mockReset()
      .mockResolvedValue({ ok: true, externalId: "MARK-1" });
    submitCreditNoteMock
      .mockReset()
      .mockResolvedValue({ ok: true, externalId: "MARK-2" });
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          submit: submitMock,
          submitCreditNote: submitCreditNoteMock,
        },
      ],
    });
  });

  it("refuses an external invoice with EXTERNAL_INVOICE and never calls an integration", async () => {
    const results = await submitInvoiceThroughPlugins(
      externalInvoiceId,
      orgCtx,
    );

    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].errorCode).toBe("EXTERNAL_INVOICE");
    expect(results[0].error).toBeTruthy();
    expect(submitMock).not.toHaveBeenCalled();
  });

  it("still submits an opentab invoice", async () => {
    const results = await submitInvoiceThroughPlugins(ownInvoiceId, orgCtx);

    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(results.some((r) => r.errorCode === "EXTERNAL_INVOICE")).toBe(false);
  });

  it("refuses a credit note whose parent invoice is external", async () => {
    const cnId = await makeCreditNote(externalInvoiceId, "CN-EXT-1");

    const results = await submitCreditNoteThroughPlugins(cnId, orgCtx);

    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].errorCode).toBe("EXTERNAL_INVOICE");
    expect(submitCreditNoteMock).not.toHaveBeenCalled();
  });

  it("still submits a credit note whose parent invoice is an opentab invoice", async () => {
    const cnId = await makeCreditNote(ownInvoiceId, "CN-OWN-1");

    const results = await submitCreditNoteThroughPlugins(cnId, orgCtx);

    expect(submitCreditNoteMock).toHaveBeenCalledTimes(1);
    expect(results.some((r) => r.errorCode === "EXTERNAL_INVOICE")).toBe(false);
  });
});
