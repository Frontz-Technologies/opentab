import { describe, it, expect } from "vitest";
import { computeExternalTotals } from "../lib/country/providers/gr/integrations/mydata/inbound/external-totals";

const zero = {
  totalWithheldAmount: "0.00",
  totalFeesAmount: "0.00",
  totalStampDutyAmount: "0.00",
  totalOtherTaxesAmount: "0.00",
  totalDeductionsAmount: "0.00",
};

describe("computeExternalTotals", () => {
  it("has nothing paid and no extras without withholding", () => {
    const t = computeExternalTotals({
      ...zero,
      totalNetValue: "100.00",
      totalVatAmount: "24.00",
      totalGrossValue: "124.00",
    });
    expect(t).toMatchObject({
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
      amountPaid: "0.00",
      balance: "124.00",
      extras: {},
      grossMatchesFormula: true,
    });
  });

  it("counts the withheld part as paid and does not reduce the total", () => {
    const t = computeExternalTotals({
      ...zero,
      totalWithheldAmount: "20.00",
      totalNetValue: "100.00",
      totalVatAmount: "24.00",
      totalGrossValue: "104.00",
    });
    expect(t.total).toBe("124.00");
    expect(t.amountPaid).toBe("20.00");
    expect(t.balance).toBe("104.00");
    expect(t.grossMatchesFormula).toBe(true);
  });

  it("keeps fees, stamp duty, other taxes and deductions as extras only", () => {
    const t = computeExternalTotals({
      totalNetValue: "100.00",
      totalVatAmount: "24.00",
      totalWithheldAmount: "0.00",
      totalFeesAmount: "1.00",
      totalStampDutyAmount: "0.50",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: "2.00",
      totalGrossValue: "123.50",
    });
    expect(t.extras).toEqual({
      fees: "1.00",
      stampDuty: "0.50",
      deductions: "2.00",
    });
    expect(t.total).toBe("124.00");
    expect(t.grossMatchesFormula).toBe(true);
  });

  it("never lets the paid amount exceed the total and flags a gross mismatch", () => {
    const t = computeExternalTotals({
      ...zero,
      totalWithheldAmount: "500.00",
      totalNetValue: "10.00",
      totalVatAmount: "0.00",
      totalGrossValue: "10.00",
    });
    expect(t.amountPaid).toBe("10.00");
    expect(t.balance).toBe("0.00");
    expect(t.grossMatchesFormula).toBe(false);
  });
});
