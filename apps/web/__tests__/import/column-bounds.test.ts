import { describe, it, expect } from "vitest";
import { getTableColumns } from "drizzle-orm";
import {
  expenses,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
  expenseCategories,
  contacts,
  contactIdentifiers,
} from "@opentab/db";
import { MONEY_MAX, QUANTITY_MAX } from "@/lib/validation";
import { expenseRowSchema } from "@/lib/import/importers/expenses";
import { invoiceRowSchema } from "@/lib/import/importers/invoices";
import { creditNoteRowSchema } from "@/lib/import/importers/credit-notes";
import { contactRowSchema } from "@/lib/import/importers/contacts";

// The import limits are numbers in code; these tests tie them to the columns
// they protect, so a schema change cannot leave them behind.

type Numeric = { precision: number; scale: number };
type Text = { length: number };
type Schema = { safeParse(v: unknown): { success: boolean } };

const maxOf = (col: unknown) => {
  const { precision, scale } = col as Numeric;
  return Number(`${"9".repeat(precision - scale)}.${"9".repeat(scale)}`);
};
const lengthOf = (col: unknown) => (col as Text).length;

const expenseCols = getTableColumns(expenses);
const invoiceCols = getTableColumns(invoices);
const invoiceItemCols = getTableColumns(invoiceItems);
const creditNoteCols = getTableColumns(creditNotes);
const creditNoteItemCols = getTableColumns(creditNoteItems);
const categoryCols = getTableColumns(expenseCategories);
const contactCols = getTableColumns(contacts);
const vatCol = getTableColumns(contactIdentifiers).value;

describe("numeric bounds follow the columns", () => {
  it.each([
    ["expenses.total", expenseCols.total],
    ["expenses.subtotal", expenseCols.subtotal],
    ["expenses.taxAmount", expenseCols.taxAmount],
    ["invoices.total", invoiceCols.total],
    ["invoiceItems.unitPrice", invoiceItemCols.unitPrice],
    ["invoiceItems.lineTotal", invoiceItemCols.lineTotal],
    ["creditNotes.total", creditNoteCols.total],
    ["creditNoteItems.unitPrice", creditNoteItemCols.unitPrice],
    ["creditNoteItems.lineTotal", creditNoteItemCols.lineTotal],
  ])("%s matches MONEY_MAX", (_name, col) => {
    expect(MONEY_MAX).toBe(maxOf(col));
  });

  it.each([
    ["invoiceItems.quantity", invoiceItemCols.quantity],
    ["creditNoteItems.quantity", creditNoteItemCols.quantity],
  ])("%s matches QUANTITY_MAX", (_name, col) => {
    expect(QUANTITY_MAX).toBe(maxOf(col));
  });
});

const expenseBase = { expenseDate: "2026-04-26", total: "10" };
const invoiceBase = {
  issueDate: "2026-04-26",
  contactName: "Acme",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "10",
  taxRate: "24",
  total: "10",
};
const creditBase = { ...invoiceBase, reason: "return" };
const contactBase = { company: "Acme" };

const textCases: [string, Schema, object, string, unknown][] = [
  [
    "expense supplierName",
    expenseRowSchema,
    expenseBase,
    "supplierName",
    expenseCols.contactName,
  ],
  [
    "expense supplierVat",
    expenseRowSchema,
    expenseBase,
    "supplierVat",
    expenseCols.contactVatNumber,
  ],
  [
    "expense supplierInvoiceNumber",
    expenseRowSchema,
    expenseBase,
    "supplierInvoiceNumber",
    expenseCols.supplierInvoiceNumber,
  ],
  [
    "expense categoryName",
    expenseRowSchema,
    expenseBase,
    "categoryName",
    categoryCols.name,
  ],
  [
    "expense categoryCode",
    expenseRowSchema,
    expenseBase,
    "categoryCode",
    categoryCols.code,
  ],
  [
    "invoice invoiceNumber",
    invoiceRowSchema,
    invoiceBase,
    "invoiceNumber",
    invoiceCols.invoiceNumber,
  ],
  [
    "invoice contactName",
    invoiceRowSchema,
    invoiceBase,
    "contactName",
    invoiceCols.contactName,
  ],
  [
    "invoice contactVatNumber",
    invoiceRowSchema,
    invoiceBase,
    "contactVatNumber",
    invoiceCols.contactVatNumber,
  ],
  [
    "invoice itemName",
    invoiceRowSchema,
    invoiceBase,
    "itemName",
    invoiceItemCols.name,
  ],
  ["invoice unit", invoiceRowSchema, invoiceBase, "unit", invoiceItemCols.unit],
  [
    "credit note number",
    creditNoteRowSchema,
    creditBase,
    "creditNoteNumber",
    creditNoteCols.creditNoteNumber,
  ],
  [
    "credit note contactName",
    creditNoteRowSchema,
    creditBase,
    "contactName",
    creditNoteCols.contactName,
  ],
  [
    "credit note contactVatNumber",
    creditNoteRowSchema,
    creditBase,
    "contactVatNumber",
    creditNoteCols.contactVatNumber,
  ],
  [
    "credit note itemName",
    creditNoteRowSchema,
    creditBase,
    "itemName",
    creditNoteItemCols.name,
  ],
  [
    "credit note unit",
    creditNoteRowSchema,
    creditBase,
    "unit",
    creditNoteItemCols.unit,
  ],
  ["contact company", contactRowSchema, {}, "company", contactCols.company],
  ["contact phone", contactRowSchema, contactBase, "phone", contactCols.phone],
  [
    "contact addressLine1",
    contactRowSchema,
    contactBase,
    "addressLine1",
    contactCols.addressLine1,
  ],
  ["contact city", contactRowSchema, contactBase, "city", contactCols.city],
  [
    "contact postalCode",
    contactRowSchema,
    contactBase,
    "postalCode",
    contactCols.postalCode,
  ],
];

describe("text limits follow the columns", () => {
  it("contact vatNumber: the column length passes, one more fails", () => {
    const len = lengthOf(vatCol);
    const parse = (n: number) =>
      contactRowSchema.safeParse({ ...contactBase, vatNumber: "1".repeat(n) })
        .success;
    expect(parse(len)).toBe(true);
    expect(parse(len + 1)).toBe(false);
  });

  it.each(textCases)(
    "%s: the column length passes, one more fails",
    (_name, schema, base, field, col) => {
      const len = lengthOf(col);
      expect(
        schema.safeParse({ ...base, [field]: "a".repeat(len) }).success,
      ).toBe(true);
      expect(
        schema.safeParse({ ...base, [field]: "a".repeat(len + 1) }).success,
      ).toBe(false);
    },
  );

  // An invoice or credit note creates its contact from these two values.
  it.each([
    ["invoice", invoiceRowSchema, invoiceBase],
    ["credit note", creditNoteRowSchema, creditBase],
  ])(
    "%s: contact name and VAT fit the contacts columns",
    (_n, schema, base) => {
      const name = lengthOf(contactCols.displayName);
      const vat = lengthOf(vatCol);
      const parse = (extra: object) =>
        schema.safeParse({ ...base, ...extra }).success;
      expect(parse({ contactName: "a".repeat(name) })).toBe(true);
      expect(parse({ contactName: "a".repeat(name + 1) })).toBe(false);
      expect(parse({ contactVatNumber: "1".repeat(vat) })).toBe(true);
      expect(parse({ contactVatNumber: "1".repeat(vat + 1) })).toBe(false);
    },
  );

  it("contact email", () => {
    const len = lengthOf(contactCols.email);
    const email = (n: number) =>
      `${"a".repeat(n - "@example.com".length)}@example.com`;
    expect(
      contactRowSchema.safeParse({ ...contactBase, email: email(len) }).success,
    ).toBe(true);
    expect(
      contactRowSchema.safeParse({ ...contactBase, email: email(len + 1) })
        .success,
    ).toBe(false);
  });

  it.each([
    ["firstName", contactCols.firstName],
    ["lastName", contactCols.lastName],
  ])("contact %s: one more than the column fails", (field, col) => {
    const row = {
      firstName: "A",
      lastName: "B",
      [field]: "a".repeat(lengthOf(col) + 1),
    };
    expect(contactRowSchema.safeParse(row).success).toBe(false);
  });

  it.each([
    ["firstName", contactCols.firstName],
    ["lastName", contactCols.lastName],
  ])("contact %s: the column length passes (with a company)", (field, col) => {
    const row = { company: "Acme", [field]: "a".repeat(lengthOf(col)) };
    expect(contactRowSchema.safeParse(row).success).toBe(true);
  });

  it("contact first + last name must fit displayName", () => {
    const len = lengthOf(contactCols.displayName);
    const fits = { firstName: "a".repeat(len - 2), lastName: "b" };
    expect(contactRowSchema.safeParse(fits).success).toBe(true);
    expect(
      contactRowSchema.safeParse({ ...fits, lastName: "bb" }).success,
    ).toBe(false);
  });
});
