import { describe, expect, it } from "vitest";
import { linkAmount } from "../lib/country/providers/gr/integrations/mydata/inbound/credit-links";

describe("linkAmount", () => {
  it.each([
    ["124.00", "129.00", "0.00", "124.00"],
    ["1240.00", "1040.00", "0.00", "1040.00"],
    ["620.00", "1040.00", "0.00", "620.00"],
    ["620.00", "1040.00", "620.00", "420.00"],
    ["104.00", "124.00", "0.00", "104.00"],
    ["50.00", "124.00", "124.00", null],
  ])("credit %s, invoice %s, credited %s: %s", (c, i, done, want) => {
    expect(linkAmount(c, i, done)).toBe(want);
  });
});
