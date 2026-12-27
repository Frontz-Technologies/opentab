import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { ACTIVITY_TYPE } from "@/lib/entities";
import type { IntegrationCreditNoteInput } from "@opentab/country-kit";

// A 0% line without a reason must stop the invoice in the preflight of
// submitInvoiceThroughPlugins, before anything reaches myDATA.

const { dbHolder, sendInvoicesMock, findSentMock, recordActivityMock } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    sendInvoicesMock: vi.fn(),
    findSentMock: vi.fn(),
    recordActivityMock: vi.fn().mockResolvedValue(undefined),
  }));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/country", async () => {
  const { MydataIntegration } =
    await import("../lib/country/providers/gr/integrations/mydata");
  return {
    getCountryProvider: () => ({
      code: "GR",
      integrations: [MydataIntegration],
    }),
  };
});
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock(
  "../lib/country/providers/gr/integrations/mydata/inbound/find-sent",
  () => ({ findSentInvoice: findSentMock }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: class {
    sendInvoices = sendInvoicesMock;
  },
}));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));

import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";
import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";

const STOPPED = (error: string) => ({ kind: "mydata", ok: false, error });

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("a 0% line without a reason is stopped before sending", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Zero Rate", slug: "zero-rate", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    contactId = contact.id;
    await ctx.db.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: {
        aadeUserId: "u",
        subscriptionKey: "k",
        environment: "sandbox",
      },
    });
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    sendInvoicesMock.mockReset();
    findSentMock.mockReset();
    recordActivityMock.mockClear();
  });

  const db = () => dbHolder.current;
  const org = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });

  async function createInvoice(
    items: { taxRate: string; lineTotal: string; taxAmount: string }[],
  ) {
    const total = (pick: "lineTotal" | "taxAmount") =>
      items.reduce((sum, item) => sum + Number(item[pick]), 0);
    const [inv] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId,
        subtotal: (total("lineTotal") - total("taxAmount")).toFixed(2),
        taxAmount: total("taxAmount").toFixed(2),
        total: total("lineTotal").toFixed(2),
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-04-25",
        contactName: "Client",
        status: INVOICE_STATUS.SENT,
      })
      .returning();
    await db()
      .insert(invoiceItems)
      .values(
        items.map((item, i) => ({
          invoiceId: inv.id,
          sortOrder: i,
          name: "Item",
          quantity: "1",
          unitPrice: item.lineTotal,
          lineTotal: item.lineTotal,
          taxRate: item.taxRate,
          taxAmount: item.taxAmount,
          unit: "service",
        })),
      );
    return inv;
  }

  const rows = (invoiceId: string) =>
    db().select().from(submissions).where(eq(submissions.invoiceId, invoiceId));

  async function expectStopped(invoiceId: string, error: string) {
    const results = await submitInvoiceThroughPlugins(invoiceId, org());
    expect(results).toMatchObject([STOPPED(error)]);
    const all = await rows(invoiceId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      status: STATUS.FAILED,
      attemptCount: 0,
      errorMessage: error,
    });
    expect(recordActivityMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: ACTIVITY_TYPE.MYDATA_SUBMITTED }),
    );
    expect(sendInvoicesMock).not.toHaveBeenCalled();
    expect(findSentMock).not.toHaveBeenCalled();
  }

  it("stops an invoice whose only line is 0%", async () => {
    const inv = await createInvoice([
      { taxRate: "0", lineTotal: "100.00", taxAmount: "0.00" },
    ]);
    await expectStopped(inv.id, "vat:exemption_required:1");
  });

  it("stops an invoice with a 24% line and a 0% line", async () => {
    const inv = await createInvoice([
      { taxRate: "24", lineTotal: "124.00", taxAmount: "24.00" },
      { taxRate: "0", lineTotal: "50.00", taxAmount: "0.00" },
    ]);
    await expectStopped(inv.id, "vat:exemption_required:2");
  });

  it("sends an invoice with no 0% line", async () => {
    sendInvoicesMock.mockResolvedValue({
      results: [{ statusCode: "Success", invoiceMark: "400000000001" }],
      requestXml: "<x/>",
      responseXml: "<y/>",
    });
    const inv = await createInvoice([
      { taxRate: "24", lineTotal: "124.00", taxAmount: "24.00" },
    ]);
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(sendInvoicesMock).toHaveBeenCalledTimes(1);
  });

  it("still refuses a credit note with a 0% line", async () => {
    const creditNote: IntegrationCreditNoteInput = {
      orgId,
      orgTaxId: "123456789",
      creditNote: {
        id: "cn",
        creditNoteNumber: "CN-0001",
        issueDate: "2026-04-12",
        currencyCode: "EUR",
        subtotal: "100.00",
        taxAmount: "0.00",
        total: "100.00",
        contactVatNumber: "DE123456789",
        contactName: "Beispiel GmbH",
        contactCountryCode: "DE",
        contactPostalCode: "10115",
        contactCity: "Berlin",
        reason: "Returned goods",
      },
      parentInvoice: null,
      items: [
        {
          id: "i1",
          sortOrder: 0,
          lineTotal: "100.00",
          taxRate: "0",
          taxAmount: "0.00",
          unit: "service",
        },
      ],
      credentials: { aadeUserId: "u", subscriptionKey: "k" },
    };
    expect(await MydataIntegration.submitCreditNote!(creditNote)).toMatchObject(
      { ok: false, errorMessage: "vat:exemption_required:1" },
    );
    expect(sendInvoicesMock).not.toHaveBeenCalled();
  });
});
