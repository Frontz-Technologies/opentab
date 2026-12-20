import { describe, it, expect, vi } from "vitest";
import {
  defineCountry,
  type CountryProvider,
  type CountryHost,
} from "@opentab/country-kit";
import { fixtureCountry } from "@opentab/country-fixture";
import { COUNTRIES } from "@/lib/country/countries";
import { internationalProvider } from "@/lib/country/providers/international";
import { createCountryRegistry } from "@/lib/country/registry";

const CAPABILITY_KEYS = [
  "taxOfficeList",
  "eInvoicing",
  "taxProjection",
  "vatReport",
  "expenseClassification",
] as const;

const providers: CountryProvider[] = [
  ...COUNTRIES,
  fixtureCountry,
  internationalProvider,
];

describe.each(providers)("country contract: $code", (provider) => {
  it("has an upper-case code of two to four letters", () => {
    expect(provider.code).toMatch(/^[A-Z]{2,4}$/);
  });

  it("has a non-empty name", () => {
    expect(provider.name.trim().length).toBeGreaterThan(0);
  });

  it("declares all five capability flags as booleans", () => {
    for (const key of CAPABILITY_KEYS) {
      expect(typeof provider.capabilities[key]).toBe("boolean");
    }
  });

  it("has VAT rates of numbers with at most one default", () => {
    expect(provider.vatRates.length).toBeGreaterThan(0);
    for (const entry of provider.vatRates) {
      expect(typeof entry.rate).toBe("number");
    }
    expect(
      provider.vatRates.filter((e) => e.isDefault).length,
    ).toBeLessThanOrEqual(1);
  });

  it("returns a default VAT rate that is a declared rate", () => {
    const rate = provider.getDefaultVatRate();
    const defaultEntry = provider.vatRates.find((e) => e.isDefault);
    if (defaultEntry) expect(rate).toBe(defaultEntry.rate);
    else expect(provider.vatRates.map((e) => e.rate)).toContain(rate);
  });

  it("validates a tax id as a boolean", () => {
    expect(typeof provider.validateTaxId("")).toBe("boolean");
  });

  it("declares unique integration kinds with a label", () => {
    const kinds = provider.integrations.map((i) => i.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const integration of provider.integrations) {
      expect(integration.kind.trim().length).toBeGreaterThan(0);
      expect(integration.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("declares the extension arrays", () => {
    for (const list of [
      provider.documentTypes,
      provider.requiredContactFields,
      provider.lineItemExtensions,
      provider.taxRegimes,
      provider.numberingRules,
    ]) {
      expect(Array.isArray(list)).toBe(true);
    }
  });

  it("carries none of the removed fields", () => {
    for (const key of ["aiTools", "aiKnowledgeSource", "returnSchedule"]) {
      expect(key in provider).toBe(false);
    }
    for (const integration of provider.integrations) {
      for (const key of [
        "dashboardModule",
        "syncInbound",
        "renderInvoiceStatus",
        "attachToPdf",
        "aiTools",
      ]) {
        expect(key in integration).toBe(false);
      }
    }
  });
});

describe("fixture country", () => {
  it("validates its own tax id format", () => {
    expect(fixtureCountry.validateTaxId("ZZ123456")).toBe(true);
    expect(fixtureCountry.validateTaxId("ZZ12")).toBe(false);
  });
});

describe("createCountryRegistry", () => {
  const hostFor = vi.fn(() => ({}) as unknown as CountryHost);

  it("registers the fixture beside Greece with no core change", () => {
    const registry = createCountryRegistry(
      [...COUNTRIES, fixtureCountry],
      hostFor,
    );
    expect(registry.get("ZZ")).toBe(fixtureCountry);
    expect(registry.get("GR")).toBe(COUNTRIES.find((c) => c.code === "GR"));
    expect(registry.get("XX")).toBeUndefined();
    expect(registry.all()).toHaveLength(COUNTRIES.length + 1);
  });

  it("calls init once with the host built for that provider", () => {
    const host = {} as CountryHost;
    const init = vi.fn();
    const provider: CountryProvider = { ...fixtureCountry, code: "QQ", init };
    createCountryRegistry([provider], () => host);
    expect(init).toHaveBeenCalledExactlyOnceWith(host);
  });

  it("throws on a repeated country code", () => {
    expect(() =>
      createCountryRegistry([fixtureCountry, fixtureCountry], hostFor),
    ).toThrow(/registered twice/);
  });

  it("throws on an integration kind two countries declare", () => {
    const other: CountryProvider = { ...fixtureCountry, code: "QQ" };
    expect(() =>
      createCountryRegistry([fixtureCountry, other], hostFor),
    ).toThrow(/integration kind/i);
  });
});

describe("defineCountry", () => {
  it("rejects a lower-case code", () => {
    expect(() => defineCountry({ ...fixtureCountry, code: "gr" })).toThrow();
  });

  it("rejects two integrations of one kind", () => {
    const [integration] = fixtureCountry.integrations;
    expect(() =>
      defineCountry({
        ...fixtureCountry,
        integrations: [integration, { ...integration, label: "Again" }],
      }),
    ).toThrow();
  });
});
