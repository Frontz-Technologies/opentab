import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type {
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";

// The real client and XML builder run; only the transport is a stub, so no
// request can leave the test.
const { fetchMock, noRows } = vi.hoisted(() => {
  // Any query chain ends in no rows: no document has a confirmed MARK.
  const chain: object = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === "then"
          ? undefined
          : name === "limit"
            ? async () => []
            : () => chain,
    },
  );
  return { fetchMock: vi.fn(), noRows: chain };
});

vi.mock("@/lib/db", () => ({ db: { select: () => noRows } }));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => {
    if (v === "unreadable") throw new Error("bad key");
    return v;
  },
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/transport", () => ({
  mydataTransport: {
    host: {
      fetch: fetchMock,
      log: () => ({ warn: vi.fn(), time: () => vi.fn() }),
    },
    baseUrl: () => "https://mydata.test",
  },
}));

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";

interface Line {
  quantity: string;
  unitPrice: string;
  taxRate: string;
  vatCategoryCode?: string;
  exemptionReasonCode?: string;
}
const line = (
  unitPrice: string,
  taxRate: string,
  quantity = "1",
  exemption?: Pick<Line, "vatCategoryCode" | "exemptionReasonCode">,
): Line => ({ quantity, unitPrice, taxRate, ...exemption });

/** The amounts as the forms, the assistant drafts and the demo data store them. */
function stored(lines: Line[], usesInclusiveTax: boolean) {
  return {
    totals: calculateInvoiceTotals(lines, usesInclusiveTax),
    items: lines.map((l, i) => {
      const { taxAmount, lineTotal } = calculateLineTotal({
        ...l,
        usesInclusiveTax,
      });
      return {
        id: `i${i}`,
        sortOrder: i,
        lineTotal,
        taxAmount,
        taxRate: l.taxRate,
        unit: "service",
        ...(l.vatCategoryCode !== undefined && {
          vatCategoryCode: l.vatCategoryCode,
        }),
        ...(l.exemptionReasonCode !== undefined && {
          exemptionReasonCode: l.exemptionReasonCode,
        }),
      };
    }),
  };
}

type Stored = ReturnType<typeof stored>;
const COMMON = {
  orgId: "org",
  orgTaxId: "123456789",
  credentials: {
    aadeUserId: "u",
    subscriptionKey: "k",
    environment: "sandbox",
  },
};
const HEADER = {
  issueDate: "2026-04-12",
  currencyCode: "EUR",
  contactVatNumber: "DE123456789",
  contactName: "Beispiel GmbH",
  contactCountryCode: "DE",
  contactPostalCode: "10115",
  contactCity: "Berlin",
};
const invoice = ({ totals, items }: Stored): IntegrationInvoiceInput => ({
  ...COMMON,
  invoice: { id: "inv", invoiceNumber: "INV-0001", ...HEADER, ...totals },
  items,
});
const creditNote = ({ totals, items }: Stored): IntegrationCreditNoteInput => ({
  ...COMMON,
  creditNote: {
    id: "cn",
    creditNoteNumber: "CN-0001",
    reason: "return",
    ...HEADER,
    ...totals,
  },
  parentInvoice: null,
  items,
});

/** As the submit service does: preflight first, then send. */
async function sendInvoice(doc: Stored) {
  const checked = await MydataIntegration.validate!(invoice(doc));
  if (!checked.ok) return { ok: false, errorMessage: checked.errors!.join() };
  return MydataIntegration.submit!(invoice(doc));
}
const sendCreditNote = (doc: Stored) =>
  MydataIntegration.submitCreditNote!(creditNote(doc));

const DOCUMENTS = [
  ["invoice", sendInvoice],
  ["credit note", sendCreditNote],
] as const;

const values = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map(
    (m) => m[1],
  );
const cents = (amount: string) => Math.round(Number(amount) * 100);
const sum = (amounts: string[]) => amounts.reduce((a, b) => a + cents(b), 0);

/**
 * The rules of the AADE API document (v2.0.2, ERP) that compare amounts,
 * each named after the error AADE answers when it is broken.
 */
function expectDocumentedRules(xml: string) {
  const [details, summary] = xml.split("<invoiceSummary>");
  const total = (tag: string) => cents(values(summary, tag)[0]);
  const net = values(details, "netValue");
  const vat = values(details, "vatAmount");
  const classified = values(details, "icls:amount");
  expect(total("totalNetValue") + total("totalVatAmount"), "203").toBe(
    total("totalGrossValue"),
  );
  expect(sum(net), "207").toBe(total("totalNetValue"));
  expect(sum(net) + sum(vat), "208").toBe(total("totalGrossValue"));
  expect(sum(vat), "209").toBe(total("totalVatAmount"));
  expect(sum(classified), "312").toBe(total("icls:amount"));
  expect(classified).toEqual(net);
  for (const amount of [...net, ...vat, ...classified]) {
    expect(amount, "5.4, 5.8: 0 or more, 2 decimals").toMatch(/^\d+\.\d{2}$/);
  }
}

const sentXml = (): string => fetchMock.mock.calls[0][1].body;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    status: 200,
    body: Buffer.from(
      `<ResponseDoc><response><index>1</index><invoiceUid>U</invoiceUid><invoiceMark>400000000001</invoiceMark><statusCode>Success</statusCode></response></ResponseDoc>`,
    ),
  });
});

describe.each(DOCUMENTS)("myDATA line amounts: %s", (_name, send) => {
  it("sends 100.00 + 24% with a net of 100.00", async () => {
    expect(await send(stored([line("100.00", "24.00")], false))).toMatchObject({
      ok: true,
    });
    const xml = sentXml();
    expect(values(xml, "netValue")).toEqual(["100.00"]);
    expect(values(xml, "vatAmount")).toEqual(["24.00"]);
    expect(values(xml, "icls:amount")).toEqual(["100.00", "100.00"]);
    expectDocumentedRules(xml);
  });

  it("sends the net of a price that includes VAT", async () => {
    await send(
      stored([line("10.00", "24.00"), line("9.99", "13.00", "3")], true),
    );
    const xml = sentXml();
    expect(values(xml, "netValue")).toEqual(["8.06", "26.52"]);
    expect(values(xml, "vatAmount")).toEqual(["1.94", "3.45"]);
    expectDocumentedRules(xml);
  });

  it("adds up to the cent for any lines, both ways of pricing", async () => {
    const anyLine = fc.record({
      quantity: fc.integer({ min: 1, max: 99999 }).map((n) => `${n / 100}`),
      unitPrice: fc.integer({ min: 1, max: 999999 }).map((n) => `${n / 100}`),
      taxRate: fc.constantFrom("24.00", "13.00", "6.00", "17.00", "9", "4"),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(anyLine, { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        async (lines, inclusive) => {
          fetchMock.mockClear();
          expect(await send(stored(lines, inclusive))).toMatchObject({
            ok: true,
          });
          expectDocumentedRules(sentXml());
        },
      ),
      { seed: 951, numRuns: 100 },
    );
  });

  it("sends each rate under its own category, 3% as category 9", async () => {
    const rates = ["24.00", "13.00", "6.00", "17.00", "9.00", "4.00", "3.00"];
    await send(
      stored(
        rates.map((r) => line("100.00", r)),
        false,
      ),
    );
    expect(values(sentXml(), "vatCategory")).toEqual(
      ["1", "2", "3", "4", "5", "6", "9"], // table 8.2
    );
  });

  it.each(["10.00", "23.00", "24.50"])(
    "refuses a line at %s% and sends nothing",
    async (rate) => {
      const doc = stored([line("50.00", "24.00"), line("100.00", rate)], false);
      expect(await send(doc)).toMatchObject({
        ok: false,
        errorMessage: "vat:rate_not_supported",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["net", { subtotal: "99.99" }],
    ["VAT", { taxAmount: "24.01" }],
    ["gross", { total: "124.01" }],
  ])(
    "refuses lines that miss the %s total by a cent",
    async (_part, changed) => {
      const doc = stored([line("100.00", "24.00")], false);
      const off = { ...doc, totals: { ...doc.totals, ...changed } };
      expect(await send(off)).toMatchObject({
        ok: false,
        errorMessage: "amounts:lines_mismatch",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe.each(DOCUMENTS)("myDATA VAT exemption: %s", (_name, send) => {
  const exempt = () =>
    stored(
      [
        line("100.00", "24.00"),
        line("50.00", "0.00", "1", {
          vatCategoryCode: "G",
          exemptionReasonCode: "VATEX-EU-G",
        }),
      ],
      false,
    );

  it("sends a 0% line with exemption code 8 and category 7", async () => {
    expect(await send(exempt())).toMatchObject({ ok: true });
    const xml = sentXml();
    expect(values(xml, "vatExemptionCategory")).toEqual(["8"]);
    expect(values(xml, "vatCategory")).toEqual(["1", "7"]);
    expect(values(xml, "netValue")).toEqual(["100.00", "50.00"]);
    expect(values(xml, "vatAmount")).toEqual(["24.00", "0.00"]);
    expectDocumentedRules(xml);
  });

  it("refuses a 0% line without a reason code and sends nothing", async () => {
    expect(
      await send(
        stored([line("100.00", "24.00"), line("50.00", "0.00")], false),
      ),
    ).toMatchObject({
      ok: false,
      errorMessage: "vat:exemption_required:2",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("gives a refused credit note a fixed error code", async () => {
  expect(
    await sendCreditNote(stored([line("100.00", "10.00")], false)),
  ).toMatchObject({ errorCode: "VAT_RATE_NOT_SUPPORTED" });
});

it("gives a refused zero-rate credit note an exemption error code", async () => {
  expect(
    await sendCreditNote(stored([line("50.00", "0.00")], false)),
  ).toMatchObject({ errorCode: "VAT_EXEMPTION_REQUIRED" });
});

it("submit alone never sends a rate without a category", async () => {
  const doc = stored([line("100.00", "10.00")], false);
  await expect(MydataIntegration.submit!(invoice(doc))).rejects.toThrow(
    "vat:rate_not_supported",
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it("numbers the lines from 1", async () => {
  await sendCreditNote(
    stored([line("10.00", "24.00"), line("20.00", "24.00")], false),
  );
  expect(values(sentXml(), "lineNumber")).toEqual(["1", "2"]);
});

describe("credit note refused before sending, as a stored code", () => {
  const doc = () => stored([line("100.00", "24.00")], false);

  it("has no tax ID", async () => {
    const input = { ...creditNote(doc()), orgTaxId: "" };
    expect(await MydataIntegration.submitCreditNote!(input)).toMatchObject({
      ok: false,
      errorMessage: "mydata:no_tax_id",
    });
  });

  it("has a parent invoice without a MARK", async () => {
    const input = {
      ...creditNote(doc()),
      parentInvoice: { id: "parent" },
    } as IntegrationCreditNoteInput;
    expect(await MydataIntegration.submitCreditNote!(input)).toMatchObject({
      ok: false,
      errorCode: "MISSING_PARENT_MARK",
      errorMessage: "mydata:missing_parent_mark",
    });
  });

  it("has credentials that cannot be read", async () => {
    const input = creditNote(doc());
    input.credentials = {
      ...COMMON.credentials,
      subscriptionKey: "unreadable",
    };
    expect(await MydataIntegration.submitCreditNote!(input)).toMatchObject({
      ok: false,
      errorMessage: "mydata:credentials_unreadable",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
