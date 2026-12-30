import { describe, expect, it } from "vitest";
import {
  billFormSchema,
  createDocumentSchema,
  updateDocumentSchema,
  type BillFormValues,
} from "@/lib/entities";
import { statedTotalFits, toBillChanges, toBillInput } from "@/lib/invoicing";

const CONTACT = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
const form = (over: Partial<BillFormValues> = {}): BillFormValues => ({
  contactId: CONTACT,
  supplierName: "",
  supplierTaxId: "",
  number: "INV-7",
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  categoryId: null,
  notes: "",
  internalNotes: "",
  paidOn: null,
  attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22",
  lines: [
    {
      name: "Rent",
      quantity: "1",
      unitPrice: "100.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
  ...over,
});

describe("billFormSchema", () => {
  it("takes a filled form and needs a line and a date", () => {
    expect(billFormSchema.safeParse(form()).success).toBe(true);
    expect(billFormSchema.safeParse(form({ lines: [] })).success).toBe(false);
    expect(billFormSchema.safeParse(form({ issueDate: "" })).success).toBe(
      false,
    );
  });
});

describe("toBillInput", () => {
  it("is an input create_bill takes; empty fields are left out", () => {
    const input = toBillInput(form(), "EUR");
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).not.toHaveProperty("counterpartyName");
    expect(input).not.toHaveProperty("paidOn");
    expect(input).not.toHaveProperty("exchangeRate");
    expect(input).not.toHaveProperty("fileId");
    expect(input).toMatchObject({ contactId: CONTACT, number: "INV-7" });
  });

  it("carries the free supplier, the paid date, the file and a foreign rate", () => {
    const input = toBillInput(
      form({
        contactId: null,
        supplierName: "Acme",
        supplierTaxId: "099999999",
        paidOn: "2026-12-15",
        fileId: CONTACT,
        currencyCode: "USD",
        exchangeRate: "0.92",
      }),
      "EUR",
    );
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      counterpartyName: "Acme",
      counterpartyTaxId: "099999999",
      paidOn: "2026-12-15",
      fileId: CONTACT,
      exchangeRate: "0.92",
    });
    expect(input).not.toHaveProperty("contactId");
  });
});

describe("a recorded bill in the form (D10)", () => {
  const [line] = form().lines;
  const recorded = (over: Partial<BillFormValues> = {}) =>
    form({
      amountsMode: "recorded",
      lines: [{ ...line, netAmount: "100.00", vatAmount: "23.99" }],
      ...over,
    });

  it("sends the stated amounts as they are, the VAT base with them", () => {
    const input = toBillInput(recorded(), "EUR");
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      amountsMode: "recorded",
      lines: [
        {
          netAmount: "100.00",
          taxes: [{ baseAmount: "100.00", amount: "23.99" }],
        },
      ],
    });
  });

  it("sends no lines when no amount changed", () => {
    const opened = recorded();
    expect(
      toBillChanges({ ...opened, notes: "n" }, opened, "EUR"),
    ).not.toHaveProperty("lines");
  });

  it("needs the net of every line, and a printed total that the lines add up to", () => {
    expect(billFormSchema.safeParse(recorded({ lines: [line] })).success).toBe(
      false,
    );
    for (const [printed, fits] of [
      ["123.99", true],
      ["124.01", true],
      ["124.02", false],
    ] as const) {
      const parsed = billFormSchema.safeParse(
        recorded({ totalAsPrinted: printed }),
      );
      expect(statedTotalFits(recorded({ totalAsPrinted: printed }))).toBe(fits);
      expect(parsed.success).toBe(true);
    }
  });
});

describe("toBillChanges", () => {
  const changes = (over: Partial<BillFormValues>, opened = form()) =>
    toBillChanges(form({ ...opened, ...over }), opened, "EUR");

  it("is null when nothing changed", () => {
    expect(changes({})).toBeNull();
  });

  it("sends only what changed: no lines, no paid date (D10, D32)", () => {
    const paid = form({ paidOn: "2026-12-14" });
    expect(changes({ internalNotes: "seen" }, paid)).toEqual({
      internalNotes: "seen",
    });
  });

  it("sends lines when a line or the tax mode changed", () => {
    const [line] = form().lines;
    expect(changes({ lines: [{ ...line, unitPrice: "110.00" }] })).toEqual({
      lines: [expect.objectContaining({ unitPrice: "110.00" })],
    });
    expect(changes({ pricesIncludeTax: true })).toMatchObject({
      pricesIncludeTax: true,
      lines: [expect.anything()],
    });
  });

  it("clears the paid date, a text and the contact with null", () => {
    const opened = form({ paidOn: "2026-12-14", notes: "x" });
    const out = changes(
      { paidOn: null, notes: "", contactId: null, supplierName: "Acme" },
      opened,
    );
    expect(out).toEqual({
      paidOn: null,
      notes: null,
      contactId: null,
      counterpartyName: "Acme",
    });
    expect(
      updateDocumentSchema("bill").safeParse({ id: CONTACT, ...out }).success,
    ).toBe(true);
  });

  it("sends a foreign rate when the rate or the currency changed", () => {
    const usd = form({ currencyCode: "USD", exchangeRate: "0.92" });
    expect(changes({ exchangeRate: "0.95" }, usd)).toEqual({
      exchangeRate: "0.95",
    });
    expect(changes({ currencyCode: "EUR" }, usd)).toEqual({
      currencyCode: "EUR",
    });
  });
});
