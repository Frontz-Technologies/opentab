/**
 * A bill's line and total are held to the limit of the sales form
 * (9,999,999,999.99), by one rule in the form and in the action.
 */
import { describe, expect, it } from "vitest";
import { billFormSchema } from "@/lib/entities/bill-form";
import { saleFormRefusal } from "@/lib/invoicing/sale-form-input";
import { recordedErrors } from "@/app/(app)/expenses/new/form-values";
import en from "../../messages/en.json";

const line = (over: Record<string, unknown> = {}) => ({
  name: "Goods",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "0",
  taxCategory: "standard",
  ...over,
});
const form = (
  lines: ReturnType<typeof line>[],
  over: Record<string, unknown> = {},
) => ({
  contactId: null,
  supplierName: "Supplier SA",
  supplierTaxId: "",
  number: "",
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  categoryId: null,
  notes: "",
  internalNotes: "",
  paidOn: null,
  attemptId: "4f1f0f3e-1111-4111-8111-111111111111",
  lines,
  ...over,
});
const refusal = (input: unknown) => {
  const read = billFormSchema.safeParse(input);
  return read.success ? null : saleFormRefusal(read.error.issues);
};
const recorded = { amountsMode: "recorded" };
const stated = (netAmount: string, vatAmount = "0") =>
  line({ netAmount, vatAmount, taxRate: "24" });

describe("a bill over the amount limit", () => {
  it("names the line: 2 x 5,000,000,000.00 is 0.01 over", () => {
    const over = line({ quantity: "2", unitPrice: "5000000000.00" });
    expect(refusal(form([line(), over]))).toEqual({
      key: "lineTooLarge",
      line: 2,
    });
  });

  it("takes a line at the limit", () => {
    expect(refusal(form([line({ unitPrice: "9999999999.99" })]))).toBeNull();
  });

  it("names the line whose VAT takes it over", () => {
    const over = line({ unitPrice: "9999999999.99", taxRate: "24" });
    expect(refusal(form([over]))).toEqual({ key: "lineTooLarge", line: 1 });
  });

  it("names the total when only the sum does not fit", () => {
    const half = line({ unitPrice: "5000000000.00" });
    expect(refusal(form([half, half]))).toEqual({ key: "totalTooLarge" });
  });

  it("holds typed amounts to the same limit, line and total", () => {
    expect(refusal(form([stated("9999999999.99", "0.01")], recorded))).toEqual({
      key: "lineTooLarge",
      line: 1,
    });
    expect(
      refusal(form([stated("5000000000"), stated("5000000000")], recorded)),
    ).toEqual({ key: "totalTooLarge" });
    expect(refusal(form([stated("9999999999.99")], recorded))).toBeNull();
  });

  it("has words for both refusals", () => {
    expect(en.saleErrors).toHaveProperty("lineTooLarge");
    expect(en.saleErrors).toHaveProperty("totalTooLarge");
  });
});

it("marks the line of a typed-amounts form before it is sent", () => {
  const item = {
    id: "a",
    name: "Goods",
    quantity: "1",
    unitPrice: "1",
    taxRate: "24",
  };
  const fields = {
    items: [item, { ...item, id: "b" }],
    amounts: {
      a: { netAmount: "9999999999.99", vatAmount: "0.01" },
      b: { netAmount: "1", vatAmount: "" },
    },
    totalAsPrinted: "",
  };
  const wrong = recordedErrors(fields as never, { extras: {} } as never);

  expect([...wrong]).toEqual(["a.amount"]);
});
