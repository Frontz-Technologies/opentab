import { describe, it, expect } from "vitest";
import {
  companyChoiceSchema,
  createCompanySchema,
} from "@/lib/entities/company";

describe("company entity schemas", () => {
  it("Greece with USD is accepted", () => {
    const parsed = companyChoiceSchema.safeParse({
      country: "GR",
      currency: "USD",
      timeZone: "UTC",
    });
    expect(parsed.success).toBe(true);
  });

  it("any country can be chosen", () => {
    const parsed = companyChoiceSchema.safeParse({
      country: "JP",
      currency: "USD",
      timeZone: "UTC",
    });
    expect(parsed.success).toBe(true);
  });

  it("a missing country or currency is refused", () => {
    expect(companyChoiceSchema.safeParse({}).success).toBe(false);
    expect(companyChoiceSchema.safeParse({ currency: "EUR" }).success).toBe(
      false,
    );
    expect(companyChoiceSchema.safeParse({ country: "GR" }).success).toBe(
      false,
    );
  });

  it("an unknown country is refused", () => {
    const parsed = companyChoiceSchema.safeParse({
      country: "XX",
      currency: "EUR",
    });
    expect(parsed.success).toBe(false);
  });

  it("an unsupported currency is refused", () => {
    const parsed = companyChoiceSchema.safeParse({
      country: "GR",
      currency: "XXX",
    });
    expect(parsed.success).toBe(false);
  });

  it("an empty name is refused", () => {
    const parsed = createCompanySchema.safeParse({
      country: "GR",
      currency: "EUR",
      name: "   ",
    });
    expect(parsed.success).toBe(false);
  });
});
