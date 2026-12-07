import { describe, it, expect } from "vitest";
import { buildInvoicesDoc } from "../lib/country/providers/gr/integrations/mydata/xml-builder";
import type { MyDataInvoice } from "../lib/country/providers/gr/integrations/mydata/types";

function makeInvoice(overrides: Partial<MyDataInvoice> = {}): MyDataInvoice {
  return {
    issuer: { vatNumber: "123456789", country: "GR", branch: 0 },
    counterpart: { vatNumber: "987654321", country: "GR", branch: 0 },
    invoiceHeader: {
      series: "INV",
      aa: "2026-0042",
      issueDate: "2026-04-12",
      invoiceType: "2.1",
      currency: "EUR",
    },
    paymentMethods: [{ type: 5, amount: "1240.00" }],
    invoiceDetails: [
      {
        lineNumber: 1,
        netValue: "1000.00",
        vatCategory: 1,
        vatAmount: "240.00",
        incomeClassification: {
          classificationType: "E3_561_001",
          classificationCategory: "category1_1",
          amount: "1000.00",
        },
      },
    ],
    invoiceSummary: {
      totalNetValue: "1000.00",
      totalVatAmount: "240.00",
      totalWithheldAmount: "0.00",
      totalFeesAmount: "0.00",
      totalStampDutyAmount: "0.00",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: "0.00",
      totalGrossValue: "1240.00",
    },
    ...overrides,
  };
}

function inOrder(xml: string, ...tags: string[]) {
  const positions = tags.map((t) => xml.indexOf(t));
  expect(positions.every((p) => p >= 0)).toBe(true);
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
}

describe("mydata xml-builder foreign counterpart", () => {
  it("emits name and address after branch, in schema order", () => {
    const xml = buildInvoicesDoc([
      makeInvoice({
        counterpart: {
          vatNumber: "555555555",
          country: "DE",
          branch: 0,
          name: "Beispiel GmbH & Co",
          address: { postalCode: "10115", city: "Berlin" },
        },
      }),
    ]);
    expect(xml).toContain("<name>Beispiel GmbH &amp; Co</name>");
    inOrder(
      xml.slice(xml.indexOf("<counterpart>")),
      "<vatNumber>555555555</vatNumber>",
      "<country>DE</country>",
      "<branch>0</branch>",
      "<name>",
      "<address>",
      "<postalCode>10115</postalCode>",
      "<city>Berlin</city>",
      "</counterpart>",
    );
  });

  it("emits no name or address for a Greek counterpart", () => {
    const xml = buildInvoicesDoc([makeInvoice()]);
    expect(xml).not.toContain("<name>");
    expect(xml).not.toContain("<address>");
  });
});

describe("mydata xml-builder vatExemptionCategory", () => {
  it("emits it right after vatAmount when set", () => {
    const base = makeInvoice();
    const xml = buildInvoicesDoc([
      makeInvoice({
        invoiceDetails: [
          {
            ...base.invoiceDetails[0],
            vatCategory: 7,
            vatExemptionCategory: 14,
          },
        ],
      }),
    ]);
    inOrder(
      xml,
      "</vatAmount>",
      "<vatExemptionCategory>14</vatExemptionCategory>",
      "<incomeClassification>",
    );
  });

  it("omits it when not set", () => {
    expect(buildInvoicesDoc([makeInvoice()])).not.toContain(
      "vatExemptionCategory",
    );
  });
});
