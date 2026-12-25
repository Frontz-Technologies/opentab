import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";

const { sendInvoicesMock, findMarkMock, cancelMock, isCancelledMock } =
  vi.hoisted(() => ({
    isCancelledMock: vi.fn(),
    cancelMock: vi.fn(),
    sendInvoicesMock: vi.fn(),
    findMarkMock: vi.fn(),
  }));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => findMarkMock() }),
        }),
      }),
    }),
  },
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataApiError: class extends Error {},
  MyDataClient: class {
    sendInvoices = sendInvoicesMock;
    cancelInvoice = cancelMock;
  },
}));

// A refused cancel asks myDATA whether the copy is cancelled already.
vi.mock(
  "../lib/country/providers/gr/integrations/mydata/inbound/find-sent",
  async (orig) => ({
    ...(await orig<object>()),
    isCancelledAt: isCancelledMock,
  }),
);

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import { MyDataTransportError } from "@opentab/country-gr/mydata";
import type { MyDataInvoice } from "@opentab/country-gr/mydata";

const CREDENTIALS = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox",
};

const ok = {
  results: [
    {
      statusCode: "Success",
      invoiceMark: "400000000001",
      invoiceUid: "uid",
      qrUrl: "https://example.test/qr",
    },
  ],
  requestXml: "<x/>",
  responseXml: "<y/>",
};

function item(unit: string | null) {
  return {
    id: "i1",
    sortOrder: 0,
    lineTotal: "1240.00",
    taxRate: "24",
    taxAmount: "240.00",
    unit,
  };
}

function invoiceInput(
  over: Partial<IntegrationInvoiceInput["invoice"]> = {},
  unit: string | null = "service",
): IntegrationInvoiceInput {
  return {
    orgId: "org",
    orgTaxId: "123456789",
    invoice: {
      id: "inv",
      invoiceNumber: "INV-0001",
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
      ...over,
    },
    items: [item(unit)],
    credentials: CREDENTIALS,
  };
}

function cnInput(
  over: Partial<IntegrationCreditNoteInput["creditNote"]> = {},
  parent: IntegrationCreditNoteInput["parentInvoice"] = null,
): IntegrationCreditNoteInput {
  return {
    orgId: "org",
    orgTaxId: "123456789",
    creditNote: {
      id: "cn",
      creditNoteNumber: "CN-0001",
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
      reason: "return",
      ...over,
    },
    parentInvoice: parent,
    items: [item("service")],
    credentials: CREDENTIALS,
  };
}

function sent(): MyDataInvoice {
  return sendInvoicesMock.mock.calls[0][0][0];
}

beforeEach(() => {
  sendInvoicesMock.mockReset();
  sendInvoicesMock.mockResolvedValue(ok);
  findMarkMock.mockReset();
});

describe("MydataIntegration.submit client country", () => {
  it("DE service -> 2.2 with counterpart DE, name, address, bare VAT", async () => {
    await MydataIntegration.submit!(invoiceInput());
    const inv = sent();
    expect(inv.invoiceHeader.invoiceType).toBe("2.2");
    expect(inv.counterpart).toMatchObject({
      country: "DE",
      vatNumber: "123456789",
      name: "Beispiel GmbH",
      address: { postalCode: "10115", city: "Berlin" },
    });
  });

  it("DE goods -> 1.2", async () => {
    await MydataIntegration.submit!(invoiceInput({}, "piece"));
    expect(sent().invoiceHeader.invoiceType).toBe("1.2");
  });

  it("US service -> 2.3 with counterpart US", async () => {
    await MydataIntegration.submit!(
      invoiceInput({ contactCountryCode: "US", contactVatNumber: "98765" }),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("2.3");
    expect(sent().counterpart?.country).toBe("US");
  });

  it("US goods -> 1.3", async () => {
    await MydataIntegration.submit!(
      invoiceInput(
        { contactCountryCode: "US", contactVatNumber: "98765" },
        "piece",
      ),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("1.3");
  });

  it("GR business -> 2.1, GR counterpart without name or address", async () => {
    await MydataIntegration.submit!(
      invoiceInput({ contactCountryCode: "GR", contactVatNumber: "987654321" }),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("2.1");
    expect(sent().counterpart).toEqual({
      vatNumber: "987654321",
      country: "GR",
      branch: 0,
    });
  });

  it("consumer (no VAT number) -> 11.x, no counterpart", async () => {
    await MydataIntegration.submit!(
      invoiceInput({ contactVatNumber: null, contactCountryCode: "DE" }),
    );
    expect(sent().invoiceHeader.invoiceType).toMatch(/^11\./);
    expect(sent().counterpart).toBeUndefined();
  });

  it("no country + EL VAT -> 2.1 and GR, prefix stripped", async () => {
    await MydataIntegration.submit!(
      invoiceInput({
        contactCountryCode: null,
        contactVatNumber: "EL987654321",
      }),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("2.1");
    expect(sent().counterpart).toMatchObject({
      country: "GR",
      vatNumber: "987654321",
    });
  });

  it("no country + DE VAT prefix -> 2.2 and DE", async () => {
    await MydataIntegration.submit!(invoiceInput({ contactCountryCode: null }));
    expect(sent().invoiceHeader.invoiceType).toBe("2.2");
    expect(sent().counterpart?.country).toBe("DE");
  });
});

describe("MydataIntegration.submitCreditNote client country", () => {
  it("DE client, parent with MARK -> 5.1 and counterpart DE", async () => {
    findMarkMock.mockResolvedValue([{ externalId: "400000000009" }]);
    await MydataIntegration.submitCreditNote!(
      cnInput({}, { id: "inv", invoiceNumber: "INV-0001" }),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("5.1");
    expect(sent().counterpart).toMatchObject({
      country: "DE",
      name: "Beispiel GmbH",
    });
  });

  it("US client, no parent -> 5.2 and counterpart US", async () => {
    await MydataIntegration.submitCreditNote!(
      cnInput({ contactCountryCode: "US", contactVatNumber: "98765" }),
    );
    expect(sent().invoiceHeader.invoiceType).toBe("5.2");
    expect(sent().counterpart?.country).toBe("US");
  });

  it("no country + DE VAT prefix falls back to DE", async () => {
    await MydataIntegration.submitCreditNote!(
      cnInput({ contactCountryCode: null }),
    );
    expect(sent().counterpart?.country).toBe("DE");
  });
});

describe("MydataIntegration transport failures", () => {
  const fail = () => new MyDataTransportError("network");

  it("submit stores a fixed code", async () => {
    sendInvoicesMock.mockRejectedValue(fail());
    expect(await MydataIntegration.submit!(invoiceInput())).toMatchObject({
      ok: false,
      errorMessage: "transport:network",
    });
  });

  it("submitCreditNote stores a fixed code", async () => {
    sendInvoicesMock.mockRejectedValue(fail());
    expect(await MydataIntegration.submitCreditNote!(cnInput())).toMatchObject({
      ok: false,
      errorMessage: "transport:network",
    });
  });

  it("cancel stores a fixed code", async () => {
    cancelMock.mockRejectedValue(fail());
    isCancelledMock.mockResolvedValue(false);
    expect(
      await MydataIntegration.cancel!({
        externalId: "400000000000000",
        orgId: "org",
        credentials: CREDENTIALS,
      } as Parameters<NonNullable<typeof MydataIntegration.cancel>>[0]),
    ).toMatchObject({ ok: false, errorMessage: "transport:network" });
    expect(isCancelledMock).toHaveBeenCalledWith(
      expect.anything(),
      "400000000000000",
    );
  });
});
