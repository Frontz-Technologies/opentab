import { z } from "zod";
import { canonicalTaxId } from "@/lib/contacts/client";
import type { ImporterDescriptor } from "../core/types";
import {
  importDate,
  netFromTotal,
  optionalText,
  TAX_EXCEEDS_TOTAL,
} from "../core/row-fields";
import { MOST_AMOUNT } from "@/lib/books/client";

// CSV number is the supplier's own invoice number; document matching reads it.
export const expenseRowSchema = z
  .object({
    expenseDate: importDate,
    total: z.string().regex(/^\d+(\.\d{1,2})?$/),
    subtotal: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/)
      .optional(),
    taxAmount: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/)
      .optional(),
    supplierName: optionalText(255),
    supplierVat: optionalText(50),
    categoryName: optionalText(255),
    categoryCode: optionalText(50),
    currencyCode: z.string().length(3).optional(),
    paymentDate: importDate.optional(),
    supplierInvoiceNumber: optionalText(100),
    notes: z
      .string()
      .optional()
      .or(z.literal(""))
      .transform((v) => v || undefined),
  })
  // No net column but a tax column: net is total minus tax. Tax above the
  // total would make it negative, so that row fails.
  .refine(
    (d) =>
      d.subtotal !== undefined ||
      d.taxAmount === undefined ||
      netFromTotal(d.total, d.taxAmount) !== null,
    { message: TAX_EXCEEDS_TOTAL, path: ["taxAmount"] },
  )
  .transform((d) => ({
    ...d,
    subtotal:
      d.subtotal ??
      (d.taxAmount === undefined
        ? undefined
        : (netFromTotal(d.total, d.taxAmount) ?? undefined)),
  }));

type ExpenseRow = z.infer<typeof expenseRowSchema>;

export const expensesImporter: ImporterDescriptor<ExpenseRow> = {
  entityKey: "expenses",
  label: "Expenses",
  fields: [
    { name: "expenseDate", required: true, type: "date" },
    { name: "total", required: true, type: "string" },
    { name: "subtotal", required: false, type: "string" },
    { name: "taxAmount", required: false, type: "string" },
    { name: "supplierName", required: false, type: "string" },
    { name: "supplierVat", required: false, type: "string" },
    { name: "categoryName", required: false, type: "string" },
    { name: "categoryCode", required: false, type: "string" },
    { name: "currencyCode", required: false, type: "string" },
    { name: "paymentDate", required: false, type: "date" },
    {
      name: "supplierInvoiceNumber",
      required: false,
      type: "string",
      hint:
        "The number printed on the supplier's own invoice or receipt, not an " +
        "internal expense number from the buyer's or another app's records.",
      confirmOnly: true,
    },
    { name: "notes", required: false, type: "string" },
  ],
  amountFields: { total: 2, subtotal: 2, taxAmount: 2 },
  amountMax: {
    total: MOST_AMOUNT,
    subtotal: MOST_AMOUNT,
    taxAmount: MOST_AMOUNT,
  },
  aliases: {
    expenseDate: ["date", "expense date", "expense_date", "issue date"],
    total: ["total", "amount", "total amount", "gross"],
    subtotal: ["subtotal", "net", "net amount"],
    taxAmount: ["tax", "tax amount", "vat amount", "vat"],
    supplierName: ["supplier", "vendor", "supplier name", "vendor name"],
    supplierVat: [
      "supplier vat",
      "vendor vat",
      "vendor tax id",
      "supplier afm",
    ],
    categoryName: ["category", "category name", "expense category"],
    categoryCode: ["category code", "category_code"],
    currencyCode: ["currency", "currency code", "currency_code", "ccy"],
    paymentDate: ["payment date", "paid date", "paid on"],
    supplierInvoiceNumber: ["invoice number", "ref", "reference", "number"],
    notes: ["notes", "memo", "description"],
  },
  rowSchema: expenseRowSchema,
  // Without the supplier's number, two coffees of one day are two purchases.
  repeatsAreSeparate: (row) => !row.supplierInvoiceNumber,
  idempotencyKeyParts: (row, orgId) => {
    // Two suppliers of one name are told apart by their tax IDs, however written.
    const taxId =
      row.supplierName && row.supplierVat
        ? canonicalTaxId(row.supplierVat, null, null)?.number
        : undefined;
    return [
      orgId,
      row.expenseDate,
      row.total,
      (row.supplierName ?? row.supplierVat ?? "").toLowerCase(),
      row.supplierInvoiceNumber ?? "",
      ...(taxId ? [taxId] : []),
      // 10 USD and 10 EUR are two purchases: neither counts as a repeat of the other.
      ...(!row.supplierInvoiceNumber && row.currencyCode
        ? [`cur:${row.currencyCode.toUpperCase()}`]
        : []),
    ];
  },
};
