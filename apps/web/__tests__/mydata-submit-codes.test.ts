import { describe, it, expect, vi, beforeEach } from "vitest";
import type { IntegrationInvoiceInput } from "../lib/country/types";

const { sendInvoicesMock, findSentInvoiceMock } = vi.hoisted(() => ({
  sendInvoicesMock: vi.fn(),
  findSentInvoiceMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/client", () => ({
  MyDataApiError: class extends Error {
    constructor(
      message: string,
      public statusCode: number,
      public responseBody: string,
    ) {
      super(message);
    }
  },
  MyDataClient: class {
    sendInvoices = sendInvoicesMock;
  },
}));
vi.mock(
  "../lib/country/providers/gr/integrations/mydata/inbound/find-sent",
  () => ({ findSentInvoice: findSentInvoiceMock }),
);

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import { MyDataApiError } from "../lib/country/providers/gr/integrations/mydata/client";
import { MyDataTransportError } from "../lib/country/providers/gr/integrations/mydata/transport-error";

const CREDENTIALS = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox",
};

function input(
  over: Partial<IntegrationInvoiceInput> = {},
): IntegrationInvoiceInput {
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
    items: [
      {
        id: "i1",
        sortOrder: 0,
        lineTotal: "1000.00",
        taxRate: "24",
        taxAmount: "240.00",
        unit: "service",
      },
    ],
    credentials: CREDENTIALS,
    ...over,
  };
}

const apiError = (status: number) =>
  new (MyDataApiError as unknown as new (
    m: string,
    s: number,
    b: string,
  ) => Error)("x", status, "");

beforeEach(() => {
  sendInvoicesMock.mockReset();
  findSentInvoiceMock.mockReset();
});

describe("submit error codes", () => {
  it.each([
    ["a timeout", new MyDataTransportError("timeout")],
    ["a dropped connection", new MyDataTransportError("network")],
    ["a 500 answer", apiError(500)],
    ["a 503 answer", apiError(503)],
    ["an unreadable reply", new Error("Unexpected token")],
  ])("%s is SEND_UNCLEAR", async (_name, error) => {
    sendInvoicesMock.mockRejectedValue(error);
    const result = await MydataIntegration.submit!(input());
    expect(result).toMatchObject({ ok: false, errorCode: "SEND_UNCLEAR" });
    expect(result.responsePayload).toBeUndefined();
  });

  it.each([400, 401, 404, 429])(
    "HTTP %i keeps its own code",
    async (status) => {
      sendInvoicesMock.mockRejectedValue(apiError(status));
      expect(await MydataIntegration.submit!(input())).toMatchObject({
        ok: false,
        errorCode: `HTTP_${status}`,
      });
    },
  );

  it("an AADE rejection keeps the AADE code", async () => {
    sendInvoicesMock.mockResolvedValue({
      results: [
        {
          statusCode: "ValidationError",
          errors: [{ code: "228", message: "bad" }],
        },
      ],
      requestXml: "<x/>",
      responseXml: "<y/>",
    });
    expect(await MydataIntegration.submit!(input())).toMatchObject({
      ok: false,
      errorCode: "228",
    });
  });

  it("an error reply without an AADE code is unclear", async () => {
    sendInvoicesMock.mockResolvedValue({
      results: [{ statusCode: "Error", invoiceMark: "400000000009" }],
      requestXml: "<x/>",
      responseXml: "<y/>",
    });
    expect(await MydataIntegration.submit!(input())).toMatchObject({
      ok: false,
      errorCode: "SEND_UNCLEAR",
    });
  });

  it("no tax ID and a bad credential blob are clear, and send nothing", async () => {
    expect(
      await MydataIntegration.submit!(input({ orgTaxId: null })),
    ).toMatchObject({ errorCode: "NO_TAX_ID" });
    expect(
      await MydataIntegration.submit!(input({ credentials: null })),
    ).toMatchObject({ errorCode: "DECRYPT_FAILED" });
    expect(sendInvoicesMock).not.toHaveBeenCalled();
  });
});

describe("findSent", () => {
  it("asks for the series, number, date, type and issuer that submit sends", async () => {
    findSentInvoiceMock.mockResolvedValue({ state: "not_found" });
    await MydataIntegration.findSent!(input());
    expect(findSentInvoiceMock).toHaveBeenCalledWith(
      expect.objectContaining({ environment: "sandbox" }),
      {
        series: "INV",
        aa: "INV-0007",
        issueDate: "2026-04-12",
        invoiceType: "2.2",
        issuerVatNumber: "123456789",
      },
    );
  });

  it("adds the document type to a found MARK", async () => {
    findSentInvoiceMock.mockResolvedValue({
      state: "found",
      externalId: "400000000001",
    });
    expect(await MydataIntegration.findSent!(input())).toEqual({
      state: "found",
      externalId: "400000000001",
      documentType: "2.2",
    });
  });

  it("is not_found without a tax ID and unknown when credentials do not decrypt", async () => {
    expect(
      await MydataIntegration.findSent!(input({ orgTaxId: null })),
    ).toEqual({ state: "not_found" });
    expect(
      await MydataIntegration.findSent!(input({ credentials: null })),
    ).toEqual({ state: "unknown" });
    expect(findSentInvoiceMock).not.toHaveBeenCalled();
  });
});
