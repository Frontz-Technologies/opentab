import { z } from "zod";
import type { ImporterDescriptor } from "../core/types";
import {
  importDate,
  netFromTotal,
  optionalText,
  TAX_EXCEEDS_TOTAL,
} from "../core/row-fields";
import { MONEY_MAX } from "@/lib/validation";

// `expenseNumber` is notNull at the DB level (verified during the
// spec audit). When the user's CSV doesn't supply one, the action
// auto-generates `IMPORT-<timestamp>-<rand>` per the existing demo-
// seed pattern; schema below permits it to be optional.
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
    expenseNumber: optionalText(50),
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
    { name: "expenseNumber", required: false, type: "string" },
    { name: "notes", required: false, type: "string" },
  ],
  amountFields: { total: 2, subtotal: 2, taxAmount: 2 },
  amountMax: { total: MONEY_MAX, subtotal: MONEY_MAX, taxAmount: MONEY_MAX },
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
    expenseNumber: [
      "number",
      "expense number",
      "ref",
      "reference",
      "invoice number",
    ],
    notes: ["notes", "memo", "description"],
  },
  rowSchema: expenseRowSchema,
  idempotencyKeyParts: (row, orgId) => [
    orgId,
    row.expenseDate,
    row.total,
    (row.supplierName ?? row.supplierVat ?? "").toLowerCase(),
    row.expenseNumber ?? "",
  ],
};
