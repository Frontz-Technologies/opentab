import { describe, expect, it } from "vitest";
import { saleFormFigures, salesLineSchema } from "@/lib/entities";

const line = {
  sortOrder: 0,
  name: "Call",
  description: "",
  quantity: "1000",
  unitPrice: "0.001234",
  taxRate: "24",
};

describe("a price with more than 2 decimals on a sale", () => {
  it("is a line the form and the assistant take, unrounded", () => {
    const { errors, totals } = saleFormFigures([line], false, "EUR");
    expect(errors).toBeNull();
    expect(totals.subtotal).toBe("1.23");
    expect(salesLineSchema.parse(line).unitPrice).toBe("0.001234");
  });
});
