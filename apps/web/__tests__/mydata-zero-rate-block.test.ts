import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";

const { sendInvoicesMock } = vi.hoisted(() => ({
  sendInvoicesMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: class {
    sendInvoices = sendInvoicesMock;
  },
}));

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";

const CREDENTIALS = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox",
};

const standardItem = {
  id: "i1",
  sortOrder: 0,
  lineTotal: "1000.00",
  taxRate: "24",
  taxAmount: "240.00",
  unit: "service",
};

const zeroItem = {
  id: "i2",
  sortOrder: 1,
  lineTotal: "100.00",
  taxRate: "0",
  taxAmount: "0.00",
  unit: "service",
};

function input(items = [standardItem]): IntegrationInvoiceInput {
  return {
    orgId: "org",
    orgTaxId: "123456789",
    invoice: {
      id: "inv",
      invoiceNumber: "INV-0007",
      issueDate: "2026-04-12",
      currencyCode: "EUR",
      subtotal: "1000.00",
      taxAmount: "240.00",
      total: "1240.00",
      contactVatNumber: "DE123456789",
      contactName: "Beispiel GmbH",
      contactCountryCode: "DE",
      contactPostalCode: "10115",
      contactCity: "Berlin",
    },
    items,
    credentials: CREDENTIALS,
  };
}

const creditNote: IntegrationCreditNoteInput = {
  orgId: "org",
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
  items: [zeroItem],
  credentials: CREDENTIALS,
};

const BLOCKED = {
  ok: false,
  errorCode: "VAT_EXEMPTION_REQUIRED",
  errorMessage: "vat:exemption_required",
};

beforeEach(() => sendInvoicesMock.mockReset());

describe("a 0% line without a reason is not sent (AC-4)", () => {
  it("blocks an invoice with only a 0% line", async () => {
    expect(await MydataIntegration.submit!(input([zeroItem]))).toMatchObject(
      BLOCKED,
    );
    expect(sendInvoicesMock).not.toHaveBeenCalled();
  });

  it("blocks an invoice with a 24% and a 0% line", async () => {
    expect(
      await MydataIntegration.submit!(input([standardItem, zeroItem])),
    ).toMatchObject(BLOCKED);
    expect(sendInvoicesMock).not.toHaveBeenCalled();
  });

  it("blocks a credit note with a 0% line", async () => {
    expect(await MydataIntegration.submitCreditNote!(creditNote)).toMatchObject(
      BLOCKED,
    );
    expect(sendInvoicesMock).not.toHaveBeenCalled();
  });

  it("still sends an invoice with no 0% line", async () => {
    sendInvoicesMock.mockResolvedValue({
      results: [{ statusCode: "Success", invoiceMark: "400000000001" }],
      requestXml: "<x/>",
      responseXml: "<y/>",
    });
    expect(await MydataIntegration.submit!(input())).toMatchObject({
      ok: true,
    });
    expect(sendInvoicesMock).toHaveBeenCalledTimes(1);
  });
});
