import { describe, expect, it } from "vitest";
import {
  HostError,
  defineCountry,
  sourceDocumentSchema,
  type CountryProvider,
} from "../src/index";

const base: CountryProvider = {
  code: "ZZ",
  name: "Fixtureland",
  capabilities: {
    taxOfficeList: false,
    eInvoicing: false,
    taxProjection: false,
    vatReport: false,
    expenseClassification: false,
  },
  vatRates: [{ rate: 10, label: "10%", isDefault: true }],
  validateTaxId: () => true,
  getDefaultVatRate: () => 10,
  integrations: [{ kind: "a", label: "A" }],
  documentTypes: [],
  requiredContactFields: [],
  lineItemExtensions: [],
  taxRegimes: [],
  numberingRules: [],
};

describe("defineCountry", () => {
  it("returns a valid provider unchanged", () => {
    expect(defineCountry(base)).toBe(base);
  });

  it("rejects a bad code, two defaults and a repeated kind", () => {
    expect(() => defineCountry({ ...base, code: "z" })).toThrow(/upper-case/);
    expect(() =>
      defineCountry({
        ...base,
        vatRates: [
          { rate: 1, label: "a", isDefault: true },
          { rate: 2, label: "b", isDefault: true },
        ],
      }),
    ).toThrow(/default VAT/);
    expect(() =>
      defineCountry({
        ...base,
        integrations: [
          { kind: "a", label: "A" },
          { kind: "a", label: "B" },
        ],
      }),
    ).toThrow(/twice/);
  });
});

describe("HostError", () => {
  it("carries only its code", () => {
    const err = new HostError("host_not_allowed");
    expect(err.code).toBe("host_not_allowed");
    expect(err.message).toBe("host_not_allowed");
  });
});

describe("sourceDocumentSchema", () => {
  const doc = {
    kind: "invoice",
    direction: "received",
    number: "A-1",
    issueDate: "2026-01-02",
    currency: "EUR",
    counterparty: {
      name: "Supplier",
      taxId: null,
      country: "ZZ",
      identifiers: [{ scheme: "zz:reg", value: "1" }],
    },
    lines: [
      {
        description: "Work",
        quantity: "1",
        unitCode: null,
        net: "100.00",
        taxes: [
          {
            taxType: "vat",
            categoryCode: "S",
            rate: "10",
            base: "100.00",
            amount: "10.00",
            exemptionCode: null,
          },
        ],
      },
    ],
    totals: { net: "100.00", tax: "10.00", gross: "110.00" },
    externalRefs: { uid: "x" },
    cancelsRef: null,
  };

  it("accepts a document with tax rows shaped like document_line_tax", () => {
    expect(sourceDocumentSchema.parse(doc).lines[0].taxes[0].categoryCode).toBe(
      "S",
    );
  });

  it("rejects a tax row without a category code", () => {
    const bad = structuredClone(doc);
    delete (bad.lines[0].taxes[0] as { categoryCode?: string }).categoryCode;
    expect(() => sourceDocumentSchema.parse(bad)).toThrow();
  });
});
