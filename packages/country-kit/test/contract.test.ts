import { describe, expect, it } from "vitest";
import {
  assertCountryProvider,
  CountryContractError,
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
    expect(() => defineCountry({ ...base, code: "z" })).toThrow(
      /two upper-case/,
    );
    expect(() => defineCountry({ ...base, code: "ZZZ" })).toThrow(/ZZZ/);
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
    ).toThrow(/unique/);
  });
});

describe("assertCountryProvider", () => {
  it("names the country and each failing field", () => {
    const bad = { ...base, name: "", vatRates: [{ rate: "x" }] };
    try {
      assertCountryProvider(bad as unknown as CountryProvider);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CountryContractError);
      const { country, issues } = error as CountryContractError;
      expect(country).toBe("ZZ");
      expect(issues.some((i) => i.startsWith("name"))).toBe(true);
      expect(issues.some((i) => i.startsWith("vatRates"))).toBe(true);
    }
  });

  it("reports a provider without a code", () => {
    const rest: Partial<CountryProvider> = { ...base };
    delete rest.code;
    expect(() =>
      assertCountryProvider(rest as unknown as CountryProvider),
    ).toThrow(/\(no code\)/);
  });

  it("rejects a non-function tax id check and unlabelled integrations", () => {
    expect(() =>
      assertCountryProvider({ ...base, validateTaxId: 1 } as never),
    ).toThrow(/validateTaxId/);
    expect(() =>
      assertCountryProvider({
        ...base,
        integrations: [{ kind: "a" }],
      } as never),
    ).toThrow(/label/);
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

describe("defineCountry outboundHosts", () => {
  const withHost = (host: string) => ({
    ...base,
    integrations: [{ kind: "a", label: "A", outboundHosts: [host] }],
  });

  it("rejects a host with a port", () => {
    expect(() => defineCountry(withHost("b.example:8443"))).toThrow(
      CountryContractError,
    );
  });

  it("rejects a host containing a path", () => {
    expect(() => defineCountry(withHost("c.example/x"))).toThrow(
      CountryContractError,
    );
  });

  it.each(["Sync.Example", "bücher.example"])(
    "rejects %s, not canonical",
    (h) => {
      expect(() => defineCountry(withHost(h))).toThrow(CountryContractError);
    },
  );

  it("accepts a canonical host", () => {
    const p = withHost("xn--bcher-kva.example");
    expect(defineCountry(p)).toBe(p);
  });
});

describe("defineCountry sync", () => {
  const withSync = (sync: unknown): CountryProvider => ({
    ...base,
    integrations: [{ kind: "a", label: "A", sync } as never],
  });
  const run = async () => ({ status: "completed" });

  it("accepts a sync with an interval and a run function", () => {
    expect(() =>
      defineCountry(withSync({ everyMs: 3_600_000, run })),
    ).not.toThrow();
  });

  it("rejects a missing run, a zero or fractional interval, and one under a minute", () => {
    for (const bad of [
      { everyMs: 3_600_000 },
      { everyMs: 0, run },
      { everyMs: 1.5, run },
      { everyMs: 59_999, run },
    ]) {
      expect(() => defineCountry(withSync(bad))).toThrow(/sync/);
    }
  });

  it("rejects a kind a scheduler id cannot hold", () => {
    expect(() =>
      defineCountry({
        ...base,
        integrations: [
          { kind: "a:b", label: "A", sync: { everyMs: 3_600_000, run } },
        ],
      }),
    ).toThrow(/kind/);
  });
});
