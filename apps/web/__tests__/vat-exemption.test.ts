import { describe, it, expect } from "vitest";
import {
  VAT_EXEMPTIONS,
  vatExemptionByCode,
  asksExemptionReason,
} from "@/lib/entities";

describe("VAT_EXEMPTIONS list", () => {
  it("has 10 entries with unique ids and distinct non-null codes", () => {
    expect(VAT_EXEMPTIONS).toHaveLength(10);

    const ids = new Set(VAT_EXEMPTIONS.map((exemption) => exemption.id));
    expect(ids.size).toBe(10);

    const codes = VAT_EXEMPTIONS.map((exemption) => exemption.code).filter(
      (code) => code != null,
    );
    expect(codes).toHaveLength(9);
    expect(new Set(codes).size).toBe(9);
  });

  it("keeps every code within 30 characters", () => {
    for (const exemption of VAT_EXEMPTIONS) {
      if (exemption.code != null) {
        expect(exemption.code.length).toBeLessThanOrEqual(30);
      }
    }
  });
});

describe("vatExemptionByCode", () => {
  it("finds the entry for a known code", () => {
    expect(vatExemptionByCode("VATEX-EU-G")?.categoryCode).toBe("G");
  });

  it("returns undefined for empty input and unknown codes", () => {
    expect(vatExemptionByCode(null)).toBeUndefined();
    expect(vatExemptionByCode(undefined)).toBeUndefined();
    expect(vatExemptionByCode("")).toBeUndefined();
    expect(vatExemptionByCode("VATEX-EU-X")).toBeUndefined();
  });
});

describe("asksExemptionReason", () => {
  it("asks for a reason when the typed rate is 0 and the category is not zero rated", () => {
    expect(asksExemptionReason("standard", "0")).toBe(true);
    expect(asksExemptionReason("reduced", "0.00")).toBe(true);
    expect(asksExemptionReason("super_reduced", "0")).toBe(true);
    expect(asksExemptionReason("exempt", "0")).toBe(true);
    expect(asksExemptionReason("reverse_charge", "0")).toBe(true);
  });

  it("does not ask when the rate is empty, non-zero, or the category is zero rated", () => {
    expect(asksExemptionReason("standard", "")).toBe(false);
    expect(asksExemptionReason("standard", "  ")).toBe(false);
    expect(asksExemptionReason("standard", "24")).toBe(false);
    expect(asksExemptionReason("zero_rated", "0")).toBe(false);
  });
});
