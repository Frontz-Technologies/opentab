import { describe, it, expect } from "vitest";
import { validateRows } from "@/lib/import/core/validator";
import { invoicesImporter } from "@/lib/import/importers/invoices";
import { creditNotesImporter } from "@/lib/import/importers/credit-notes";
import { contactsImporter } from "@/lib/import/importers/contacts";
import { expensesImporter } from "@/lib/import/importers/expenses";

const texts = {
  missing: (field: string) => `${field}: missing`,
  ambiguous: (field: string, value: string) =>
    `${field}: "${value}" is ambiguous`,
  unreadable: (field: string, value: string) =>
    `${field}: "${value}" is not an amount`,
  tooHigh: (field: string, value: string, max: number) =>
    `${field}: "${value}" is more than ${max}`,
  lineTotalTooHigh: (value: string, max: number) =>
    `lineTotal: "${value}" is more than ${max}`,
  nameTooLong: (max: number) => `name is longer than ${max}`,
  invalidDate: () => "invalid date",
  textTooLong: (max: number) => `longer than ${max}`,
  taxExceedsTotal: () => "tax is more than the total",
};

const invoiceBase = {
  issueDate: "2026-04-26",
  contactName: "Acme Co",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "10",
  taxRate: "24",
  total: "10",
};
const creditBase = { ...invoiceBase, reason: "return" };
const expenseBase = { expenseDate: "2026-04-26", total: "10" };

function run(
  importer: Parameters<typeof validateRows>[2],
  row: Record<string, string>,
) {
  const mapping = Object.fromEntries(Object.keys(row).map((k) => [k, k]));
  return validateRows([row], mapping, importer, "org-1", "us", texts)[0];
}

function messagesOf(r: ReturnType<typeof run>): string {
  return r.kind === "blocked" ? r.messages.join(" | ") : "";
}

const importers = [
  ["expenses", expensesImporter, expenseBase, "expenseDate"],
  ["invoices", invoicesImporter, invoiceBase, "issueDate"],
  ["credit notes", creditNotesImporter, creditBase, "issueDate"],
] as const;

describe.each(importers)("%s: dates", (_n, importer, base, dateField) => {
  it.each([
    "2026-02-31",
    "2026-02-30",
    "2025-02-29",
    "2026-13-01",
    "2026-04-31",
  ])("blocks %s", (date) => {
    const r = run(importer as never, { ...base, [dateField]: date });
    expect(r.kind).toBe("blocked");
    expect(messagesOf(r)).toContain(dateField);
  });

  it.each(["2028-02-29", "2026-02-28", "2026-12-31"])("accepts %s", (date) => {
    expect(run(importer as never, { ...base, [dateField]: date }).kind).toBe(
      "ok",
    );
  });
});

describe("second dates", () => {
  it("blocks an impossible due date on an invoice", () => {
    const r = run(invoicesImporter as never, {
      ...invoiceBase,
      dueDate: "2026-02-31",
    });
    expect(messagesOf(r)).toContain("dueDate");
  });
  it("blocks an impossible payment date on an expense", () => {
    const r = run(expensesImporter as never, {
      ...expenseBase,
      paymentDate: "2026-02-31",
    });
    expect(messagesOf(r)).toContain("paymentDate");
  });
});

describe.each(importers)("%s: money limit", (_n, importer, base) => {
  it("accepts the largest amount the column holds", () => {
    expect(
      run(importer as never, { ...base, total: "9999999999.99" }).kind,
    ).toBe("ok");
  });
  it("blocks one cent more, with the translated too-high message", () => {
    const r = run(importer as never, { ...base, total: "10000000000.00" });
    expect(r.kind).toBe("blocked");
    expect(messagesOf(r)).toContain("is more than 9999999999.99");
  });
  it("still reads 1.500 as money (not asked about)", () => {
    const r = run(importer as never, { ...base, total: "1.500" });
    expect(messagesOf(r)).not.toContain("ambiguous");
  });
});

describe("expense amounts", () => {
  it.each(["subtotal", "taxAmount"])("%s is bounded too", (field) => {
    const r = run(expensesImporter as never, {
      ...expenseBase,
      [field]: "10000000000",
    });
    expect(messagesOf(r)).toContain("is more than");
  });
});

describe.each([
  ["invoices", invoicesImporter, invoiceBase],
  ["credit notes", creditNotesImporter, creditBase],
] as const)("%s: line amounts", (_n, importer, base) => {
  it("accepts the largest quantity", () => {
    expect(
      run(importer as never, {
        ...base,
        quantity: "99999999.9999",
        unitPrice: "0",
      }).kind,
    ).toBe("ok");
  });
  it("blocks a quantity above it", () => {
    const r = run(importer as never, { ...base, quantity: "100000000" });
    expect(messagesOf(r)).toContain("quantity");
    expect(messagesOf(r)).toContain("is more than 99999999.9999");
  });
  it("blocks a unit price above the money limit", () => {
    const r = run(importer as never, { ...base, unitPrice: "10000000000" });
    expect(messagesOf(r)).toContain("unitPrice");
  });
  it("keeps asking about an ambiguous quantity and tax rate", () => {
    expect(
      messagesOf(run(importer as never, { ...base, quantity: "1,500" })),
    ).toContain("ambiguous");
    expect(
      messagesOf(run(importer as never, { ...base, taxRate: "1,500" })),
    ).toContain("ambiguous");
  });
  it("blocks a line whose quantity times price overflows the column", () => {
    const r = run(importer as never, {
      ...base,
      quantity: "1000000",
      unitPrice: "100000",
    });
    expect(r.kind).toBe("blocked");
    expect(messagesOf(r)).toContain("lineTotal");
  });
  it("blocks a line that overflows only once tax is added", () => {
    const r = run(importer as never, {
      ...base,
      quantity: "1",
      unitPrice: "9999999999.99",
      taxRate: "24",
    });
    expect(messagesOf(r)).toContain("lineTotal");
  });
  it("accepts a line at the limit with no tax", () => {
    const r = run(importer as never, {
      ...base,
      quantity: "1",
      unitPrice: "9999999999.99",
      taxRate: "0",
    });
    expect(r.kind).toBe("ok");
  });
});

describe("contacts: full name", () => {
  it("is reported with the translated text, not the raw code", () => {
    const r = run(contactsImporter as never, {
      firstName: "a".repeat(200),
      lastName: "b".repeat(100),
    });
    expect(messagesOf(r)).toBe("lastName: name is longer than 255");
  });
});

describe.each([
  ["invoices", invoicesImporter, invoiceBase],
  ["credit notes", creditNotesImporter, creditBase],
] as const)("%s: new contact values in the preview", (_n, importer, base) => {
  it("marks a row with a 60-character VAT number failed", () => {
    const r = run(importer as never, {
      ...base,
      contactVatNumber: "1".repeat(60),
    });
    expect(r.kind).toBe("blocked");
    expect(messagesOf(r)).toContain("contactVatNumber");
  });
  it("marks a row with a 256-character contact name failed", () => {
    const r = run(importer as never, { ...base, contactName: "a".repeat(256) });
    expect(messagesOf(r)).toContain("contactName");
  });
});
