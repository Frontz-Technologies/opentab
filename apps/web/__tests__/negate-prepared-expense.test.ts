import { describe, it, expect } from "vitest";
import { negatePreparedExpense } from "@/lib/expenses/negate-draft";

type Out = {
  data: {
    usesInclusiveTax: boolean;
    items: Record<string, string | undefined>[];
  };
  totals: Record<string, string>;
  expenseNumber: string;
};

const prepared = () =>
  ({
    data: {
      usesInclusiveTax: false,
      items: [
        {
          sortOrder: 0,
          name: "A",
          description: "",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "24.00",
          taxAmount: "24.00",
        },
        {
          sortOrder: 1,
          name: "A",
          description: "",
          quantity: "2",
          unitPrice: "0.00",
          taxRate: "0.00",
        },
      ],
    },
    totals: { subtotal: "100.00", taxAmount: "24.00", total: "124.00" },
    expenseNumber: "EXP-1",
  }) as never;

describe("negatePreparedExpense", () => {
  it("negates unit prices, line VAT and the totals", () => {
    const out = negatePreparedExpense(prepared()) as unknown as Out;
    expect(out.data.items[0]).toMatchObject({
      unitPrice: "-100.00",
      taxAmount: "-24.00",
    });
    expect(out.totals).toEqual({
      subtotal: "-100.00",
      taxAmount: "-24.00",
      total: "-124.00",
    });
  });

  it("keeps zero as 0.00 and a missing line VAT missing", () => {
    const out = negatePreparedExpense(prepared()) as unknown as Out;
    expect(out.data.items[1].unitPrice).toBe("0.00");
    expect(out.data.items[1].taxAmount).toBeUndefined();
  });

  it("does not change its input and keeps the other fields", () => {
    const input = prepared();
    const out = negatePreparedExpense(input) as unknown as Out;
    expect((input as unknown as Out).totals.total).toBe("124.00");
    expect(out.expenseNumber).toBe("EXP-1");
    expect(out.data.usesInclusiveTax).toBe(false);
    expect(out.data.items[1].quantity).toBe("2");
  });
});
