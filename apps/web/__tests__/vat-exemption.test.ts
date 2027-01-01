import { describe, it, expect } from "vitest";
import {
  VAT_EXEMPTIONS,
  vatExemptionByCode,
  asksExemptionReason,
} from "@/lib/books/client";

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
    expect(asksExemptionReason("S", "0")).toBe(true);
    expect(asksExemptionReason("E", "0")).toBe(true);
    expect(asksExemptionReason("AE", "0")).toBe(true);
  });

  it("does not ask when the rate is empty, non-zero, or the line is zero rated or has no VAT", () => {
    expect(asksExemptionReason("S", "")).toBe(false);
    expect(asksExemptionReason("S", "  ")).toBe(false);
    expect(asksExemptionReason("S", "24")).toBe(false);
    expect(asksExemptionReason("Z", "0")).toBe(false);
    expect(asksExemptionReason("L", "0")).toBe(false);
    expect(asksExemptionReason("M", "0.00")).toBe(false);
    expect(asksExemptionReason("", "0")).toBe(false);
  });
});
