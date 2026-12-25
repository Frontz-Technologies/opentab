import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";

// An invoice and a credit note store the same code for the same answer: a
// retry reads "unclear" from the code, so a credit note must not differ.
// The client is a mock: nothing here reaches a tax authority.

const { sendInvoicesMock } = vi.hoisted(() => ({ sendInvoicesMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataApiError: class extends Error {},
  MyDataClient: class {
    sendInvoices = sendInvoicesMock;
  },
}));

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import {
  MyDataApiError,
  MyDataTransportError,
} from "@opentab/country-gr/mydata";

const CREDENTIALS = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox",
};

const item = {
  id: "i1",
  sortOrder: 0,
  lineTotal: "1240.00",
  taxRate: "24.00",
  taxAmount: "240.00",
  unit: "service",
};
const party = {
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
};

function invoiceInput(
  over: Partial<IntegrationInvoiceInput> = {},
): IntegrationInvoiceInput {
  return {
    orgId: "org",
    orgTaxId: "123456789",
    invoice: { id: "inv", invoiceNumber: "INV-0001", ...party },
    items: [item],
    credentials: CREDENTIALS,
    ...over,
  } as IntegrationInvoiceInput;
}

function creditNoteInput(
  over: Partial<IntegrationCreditNoteInput> = {},
): IntegrationCreditNoteInput {
  return {
    orgId: "org",
    orgTaxId: "123456789",
    creditNote: {
      id: "cn",
      creditNoteNumber: "CN-0001",
      reason: "return",
      ...party,
    },
    parentInvoice: null,
    items: [item],
    credentials: CREDENTIALS,
    ...over,
  } as IntegrationCreditNoteInput;
}

function apiError(statusCode: number) {
  return Object.assign(new MyDataApiError("x", statusCode, ""), {
    statusCode,
  });
}

type Row = {
  name: string;
  code: string;
  /** Unclear: it may have reached the authority, so it is never sent blind. */
  unclear: boolean;
  setup: () => void;
  /** Overrides for the input, for the answers that never reach the client. */
  input?: { orgTaxId?: null; credentials?: null };
};

const reply = (code?: string) =>
  sendInvoicesMock.mockResolvedValue({
    results: [
      {
        statusCode: "ValidationError",
        errors: code ? [{ code, message: "no" }] : undefined,
      },
    ],
    requestXml: "<x/>",
    responseXml: "<y/>",
  });

const rows: Row[] = [
  {
    name: "no tax ID",
    code: "NO_TAX_ID",
    unclear: false,
    setup: () => {},
    input: { orgTaxId: null },
  },
  {
    name: "unreadable credentials",
    code: "DECRYPT_FAILED",
    unclear: false,
    setup: () => {},
    input: { credentials: null },
  },
  {
    name: "a reply with an error code",
    code: "E101",
    unclear: false,
    setup: () => reply("E101"),
  },
  {
    name: "a reply with no code",
    code: SEND_UNCLEAR_CODE,
    unclear: true,
    setup: () => reply(),
  },
  {
    name: "HTTP 401",
    code: "HTTP_401",
    unclear: false,
    setup: () =>
      sendInvoicesMock.mockImplementation(() => Promise.reject(apiError(401))),
  },
  {
    name: "HTTP 503",
    code: SEND_UNCLEAR_CODE,
    unclear: true,
    setup: () =>
      sendInvoicesMock.mockImplementation(() => Promise.reject(apiError(503))),
  },
  {
    name: "no answer (transport)",
    code: SEND_UNCLEAR_CODE,
    unclear: true,
    setup: () =>
      sendInvoicesMock.mockImplementation(() =>
        Promise.reject(new MyDataTransportError("network")),
      ),
  },
  {
    name: "an unexpected error",
    code: SEND_UNCLEAR_CODE,
    unclear: true,
    setup: () =>
      sendInvoicesMock.mockImplementation(() =>
        Promise.reject(new Error("boom")),
      ),
  },
];

describe("stored codes: invoice and credit note agree", () => {
  beforeEach(() => {
    sendInvoicesMock.mockReset();
  });

  it.each(rows)("$name", async (row) => {
    row.setup();
    const invoice = await MydataIntegration.submit!(
      invoiceInput(row.input as Partial<IntegrationInvoiceInput>),
    );
    const note = await MydataIntegration.submitCreditNote!(
      creditNoteInput(row.input as Partial<IntegrationCreditNoteInput>),
    );
    expect(invoice).toMatchObject({ ok: false, errorCode: row.code });
    expect(note).toMatchObject({ ok: false, errorCode: row.code });
    // The retry gate's own rule: unclear = the unclear code, or no code.
    const isUnclear = (code?: string) => !code || code === SEND_UNCLEAR_CODE;
    expect(isUnclear(note.errorCode)).toBe(row.unclear);
  });
});
