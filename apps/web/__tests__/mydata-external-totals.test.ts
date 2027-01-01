import { describe, it, expect } from "vitest";
import { externalExtrasNote } from "../lib/country/providers/gr/integrations/mydata/inbound/external-totals";

const summary = {
  totalNetValue: "100.00",
  totalVatAmount: "24.00",
  totalGrossValue: "124.00",
  totalWithheldAmount: "0.00",
  totalFeesAmount: "0.00",
  totalStampDutyAmount: "0.00",
  totalOtherTaxesAmount: "0.00",
  totalDeductionsAmount: "0.00",
};

describe("externalExtrasNote", () => {
  it("is empty without amounts beyond net and VAT", () => {
    expect(externalExtrasNote(summary)).toBe("");
  });

  it("names the withheld part", () => {
    expect(
      externalExtrasNote({ ...summary, totalWithheldAmount: "20.00" }),
    ).toBe("myDATA amounts not in the total: withheld 20.00");
  });

  it("names every non-zero amount, in one order", () => {
    expect(
      externalExtrasNote({
        ...summary,
        totalWithheldAmount: "20.00",
        totalFeesAmount: "1.00",
        totalStampDutyAmount: "0.50",
        totalOtherTaxesAmount: "3.00",
        totalDeductionsAmount: "2.00",
      }),
    ).toBe(
      "myDATA amounts not in the total: fees 1.00, stamp duty 0.50, other taxes 3.00, deductions 2.00, withheld 20.00",
    );
  });
});
