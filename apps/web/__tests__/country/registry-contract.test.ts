import { describe, it, expect } from "vitest";
import {
  CountryContractError,
  type CountryProvider,
} from "@opentab/country-kit";
import { fixtureCountry } from "@opentab/country-fixture";
import { createCountryRegistry } from "@/lib/country/registry";
import { COUNTRIES } from "@/lib/country/countries";
import { getCountryProvider } from "@/lib/country";
import { internationalProvider } from "@/lib/country/providers/international";

function contractError(provider: unknown): CountryContractError {
  try {
    createCountryRegistry([provider as CountryProvider]);
  } catch (error) {
    expect(error).toBeInstanceOf(CountryContractError);
    return error as CountryContractError;
  }
  throw new Error("expected createCountryRegistry to throw");
}

describe("createCountryRegistry contract", () => {
  it("rejects two default VAT rates, naming the country and the issue", () => {
    const rate = { rate: 10, label: "Standard", isDefault: true };
    const error = contractError({
      ...fixtureCountry,
      vatRates: [rate, { ...rate, rate: 20 }],
    });
    expect(error.country).toBe("ZZ");
    expect(error.message).toMatch(/ZZ/);
    expect(error.message).toMatch(/default VAT/);
    expect(error.issues.length).toBeGreaterThan(0);
  });

  it("rejects a declared outbound host with a port", () => {
    const error = contractError({
      ...fixtureCountry,
      integrations: [
        { kind: "zz-x", label: "X", outboundHosts: ["b.example:8443"] },
      ],
    });
    expect(error.message).toMatch(/outbound host/);
  });

  it("rejects a lower-case code", () => {
    expect(contractError({ ...fixtureCountry, code: "gr" }).message).toContain(
      "gr",
    );
  });

  it("rejects registered codes longer than two letters", () => {
    for (const code of ["ZZZ", "ZZZZ"]) {
      expect(contractError({ ...fixtureCountry, code }).country).toBe(code);
    }
  });

  it("rejects a missing required field", () => {
    const error = contractError({
      ...fixtureCountry,
      name: "",
      capabilities: undefined,
    });
    expect(error.message).toMatch(/name/);
    expect(error.message).toMatch(/capabilities/);
  });

  it("rejects duplicate integration kinds in one provider", () => {
    const [integration] = fixtureCountry.integrations;
    const error = contractError({
      ...fixtureCountry,
      integrations: [integration, { ...integration, label: "Again" }],
    });
    expect(error.message).toMatch(/unique/);
  });

  it("accepts every registered country, Greece included", () => {
    expect(() =>
      createCountryRegistry(COUNTRIES.map((load) => load())),
    ).not.toThrow();
  });
});

describe("getCountryProvider", () => {
  it("falls back to INTL for an unknown or absent code", () => {
    expect(getCountryProvider("XX")).toBe(internationalProvider);
    expect(getCountryProvider(null)).toBe(internationalProvider);
  });

  it("resolves a registered code", () => {
    expect(getCountryProvider("GR").code).toBe("GR");
  });

  it("keeps INTL out of the registry", () => {
    expect(internationalProvider.code).toBe("INTL");
    expect(createCountryRegistry([fixtureCountry]).get("INTL")).toBeUndefined();
  });
});
