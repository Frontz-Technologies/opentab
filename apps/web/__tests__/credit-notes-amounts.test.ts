import { describe, it, expect } from "vitest";
import {
  createCreditNoteSchema,
  updateCreditNoteSchema,
  CREDIT_NOTE_REASON,
} from "@/lib/entities/credit-note";
import { AMOUNT_TOO_LARGE_MESSAGE } from "@/lib/entities/document-amounts";

// A credit note whose operands are each allowed can still store an amount that
// does not fit numeric(12,2). The schema refuses it, as for invoices.

const MAX = "9999999999.99";
const line = (quantity: string, unitPrice: string, taxRate = "0") => ({
  sortOrder: 0,
  name: "Refund",
  quantity,
  unitPrice,
  taxRate,
});
const note = (items: unknown[], usesInclusiveTax = false) => ({
  contactId: "12345678-1234-4234-9234-123456789012",
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  reason: CREDIT_NOTE_REASON.RETURN,
  usesInclusiveTax,
  items,
});

function tooLarge(schema: typeof createCreditNoteSchema, input: unknown) {
  const r = schema.safeParse(input);
  if (r.success) return null;
  return r.error.issues
    .filter((i) => i.message === AMOUNT_TOO_LARGE_MESSAGE)
    .map((i) => i.path.join("."));
}

describe.each([
  ["createCreditNoteSchema", createCreditNoteSchema],
  ["updateCreditNoteSchema", updateCreditNoteSchema],
])("%s: stored amounts", (_name, schema) => {
  it("takes a line that just fits, and refuses one cent more", () => {
    expect(schema.safeParse(note([line("1", MAX)])).success).toBe(true);
    expect(schema.safeParse(note([line("3", "3333333333.33")])).success).toBe(
      true,
    );
    expect(tooLarge(schema, note([line("3", "3333333333.34")]))).toEqual([
      "items.0.lineTotal",
    ]);
  });

  it("refuses a line whose operands are each allowed", () => {
    expect(
      tooLarge(schema, note([line("1", "1.00"), line("2", "5000000000.00")])),
    ).toEqual(["items.1.lineTotal"]);
  });

  it("names the total when only the sum is too large", () => {
    expect(
      tooLarge(
        schema,
        note([line("1", "6000000000.00"), line("1", "6000000000.00")]),
      ),
    ).toEqual(["total"]);
  });

  it("counts the VAT added to a price without VAT", () => {
    expect(schema.safeParse(note([line("1", MAX, "0")])).success).toBe(true);
    expect(tooLarge(schema, note([line("1", MAX, "1")]))).toEqual([
      "items.0.lineTotal",
    ]);
  });

  it("reads a price with VAT included as the line total", () => {
    expect(schema.safeParse(note([line("1", MAX, "24")], true)).success).toBe(
      true,
    );
    expect(
      tooLarge(schema, note([line("2", "5000000000.00", "24")], true)),
    ).toEqual(["items.0.lineTotal"]);
  });
});
