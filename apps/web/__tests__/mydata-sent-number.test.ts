import { describe, expect, it } from "vitest";
import { sentNumber } from "@/lib/country/providers/gr/integrations/mydata/sent-number";

describe("sentNumber", () => {
  it.each([
    ["invoice", "INV-2026-0001", "INV", "INV-2026-0001"],
    ["invoice", "A 40", "A", "A 40"],
    ["invoice", "0040", "INV", "0040"],
    ["credit_note", "CN-0001", "CN", "CN-0001"],
    ["credit_note", "0007", "CN", "0007"],
  ])("%s %s: series %s, number %s", (kind, number, series, aa) => {
    expect(sentNumber(kind, number)).toEqual({ series, aa });
  });
});
