import { describe, it, expect } from "vitest";
import {
  createQuoteSchema,
  quoteSavedFigures,
  updateQuoteSchema,
} from "@/lib/entities/quote";
import {
  AMOUNT_TOO_LARGE_MESSAGE,
  lineFormErrors,
} from "@/lib/entities/document-amounts";

// A quote whose operands are each allowed can still store an amount that does
// not fit numeric(12,2). The schema refuses it, as the invoice schema does.

const MAX = "9999999999.99";
const line = (quantity: string, unitPrice: string, taxRate = "0") => ({
  sortOrder: 0,
  name: "Work",
  quantity,
  unitPrice,
  taxRate,
});
const quote = (items: unknown[], usesInclusiveTax = false) => ({
  contactId: "11111111-1111-4111-8111-111111111111",
  issueDate: "2026-04-01",
  contactName: "Client",
  usesInclusiveTax,
  items,
});

function tooLarge(
  schema: typeof createQuoteSchema,
  input: ReturnType<typeof quote>,
) {
  const r = schema.safeParse(input);
  if (r.success) return null;
  return r.error.issues
    .filter((i) => i.message === AMOUNT_TOO_LARGE_MESSAGE)
    .map((i) => i.path.join("."));
}

describe.each([
  ["createQuoteSchema", createQuoteSchema],
  ["updateQuoteSchema", updateQuoteSchema],
])("%s: stored amounts", (_name, schema) => {
  it("takes a line that just fits, and refuses one cent more", () => {
    expect(schema.safeParse(quote([line("1", MAX)])).success).toBe(true);
    expect(schema.safeParse(quote([line("3", "3333333333.33")])).success).toBe(
      true,
    );
    expect(tooLarge(schema, quote([line("3", "3333333333.34")]))).toEqual([
      "items.0.lineTotal",
    ]);
  });

  it("refuses a line whose operands are each allowed", () => {
    expect(
      tooLarge(schema, quote([line("1", "1.00"), line("2", "5000000000.00")])),
    ).toEqual(["items.1.lineTotal"]);
  });

  it("names the total when only the sum is too large", () => {
    expect(
      tooLarge(
        schema,
        quote([line("1", "6000000000.00"), line("1", "6000000000.00")]),
      ),
    ).toEqual(["total"]);
  });

  it("counts the VAT added to a price without VAT", () => {
    expect(schema.safeParse(quote([line("1", MAX, "0")])).success).toBe(true);
    expect(tooLarge(schema, quote([line("1", MAX, "1")]))).toEqual([
      "items.0.lineTotal",
    ]);
  });

  it("reads a price with VAT included as the line total", () => {
    expect(schema.safeParse(quote([line("1", MAX, "24")], true)).success).toBe(
      true,
    );
    expect(
      tooLarge(schema, quote([line("2", "5000000000.00", "24")], true)),
    ).toEqual(["items.0.lineTotal"]);
  });

  it("leaves a wrong line to its own check", () => {
    const r = schema.safeParse(quote([line("", "10")]));
    expect(r.success).toBe(false);
    expect(tooLarge(schema, quote([line("", "10")]))).toEqual([]);
  });

  it("counts the tax the way the stored total does, shared over the lines", () => {
    // Nine lines of 0.10 at 24%: 0.216 of tax rounds to 0.22 (0.18 line by
    // line), so the total is 9999999998.90 + 0.90 + 0.22 = 10000000000.02.
    const nine = Array.from({ length: 9 }, () => line("1", "0.10", "24"));
    expect(
      tooLarge(schema, quote([line("1", "9999999998.90"), ...nine])),
    ).toEqual(["total"]);
    expect(
      schema.safeParse(quote([line("1", "9999999998.90"), ...nine.slice(1)]))
        .success,
    ).toBe(true);
  });

  it("refuses a currency it does not support, without failing", () => {
    const r = schema.safeParse({
      ...quote([line("1", "10")]),
      currencyCode: "ZZZ",
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toEqual([
      "currencyCode",
    ]);
  });
});

describe("the form's check before a save", () => {
  // Yen has no minor unit: 9999999999.60 is stored as 10000000000, one digit too many.
  const items = [line("1", "9999999999.60")];
  const check = (currency: string) =>
    lineFormErrors(
      { items, usesInclusiveTax: false },
      undefined,
      quoteSavedFigures(currency),
    );

  it("uses the calculation of the save, so both refuse the same quote", () => {
    expect(check("EUR")).toBeNull();
    expect(check("JPY")).not.toBeNull();
    const saved = (currencyCode: string) =>
      createQuoteSchema.safeParse({ ...quote(items), currencyCode }).success;
    expect([saved("EUR"), saved("JPY")]).toEqual([true, false]);
  });
});
