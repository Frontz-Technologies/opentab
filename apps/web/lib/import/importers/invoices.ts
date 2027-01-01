import { z } from "zod";
import type { ImporterDescriptor } from "../core/types";
import {
  documentNumber,
  importDate,
  optionalText,
  requiredText,
} from "../core/row-fields";
import { MOST_AMOUNT } from "@/lib/books/client";
import { QUANTITY_MAX } from "@/lib/validation";

// Empty invoiceNumber imports as DRAFT; number assigned on first publish.
// Idempotency key falls back to a contact+date+total fingerprint.
export const invoiceRowSchema = z.object({
  invoiceNumber: documentNumber(50),
  issueDate: importDate,
  contactName: requiredText(255),
  contactVatNumber: optionalText(50),
  total: z.string().regex(/^\d+(\.\d{1,2})?$/),
  currencyCode: z.string().length(3).optional(),
  dueDate: importDate.optional(),
  itemName: requiredText(255),
  quantity: z.string().regex(/^\d+(\.\d{1,4})?$/),
  unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/),
  taxRate: z.string().regex(/^\d+(\.\d{1,2})?$/),
  unit: optionalText(50),
});

type InvoiceRow = z.infer<typeof invoiceRowSchema>;

export const invoicesImporter: ImporterDescriptor<InvoiceRow> = {
  entityKey: "invoices",
  label: "Invoices",
  fields: [
    { name: "invoiceNumber", required: false, type: "string" },
    { name: "issueDate", required: true, type: "date" },
    { name: "contactName", required: true, type: "string" },
    { name: "contactVatNumber", required: false, type: "string" },
    { name: "total", required: true, type: "string" },
    { name: "currencyCode", required: false, type: "string" },
    { name: "dueDate", required: false, type: "date" },
    { name: "itemName", required: true, type: "string" },
    { name: "quantity", required: true, type: "string" },
    { name: "unitPrice", required: true, type: "string" },
    { name: "taxRate", required: true, type: "string" },
    { name: "unit", required: false, type: "string" },
  ],
  amountFields: { total: 2, quantity: 4, unitPrice: 2, taxRate: 2 },
  amountMax: {
    total: MOST_AMOUNT,
    quantity: QUANTITY_MAX,
    unitPrice: MOST_AMOUNT,
    taxRate: 100,
  },
  strictAmounts: ["taxRate"],
  checksLineTotal: true,
  aliases: {
    invoiceNumber: ["invoice number", "invoice_number", "number", "no", "ref"],
    issueDate: ["date", "issue date", "issue_date", "invoice date"],
    contactName: [
      "customer",
      "client",
      "contact",
      "client name",
      "customer name",
    ],
    contactVatNumber: ["vat", "client vat", "customer vat", "afm"],
    total: ["total", "amount", "gross"],
    currencyCode: ["currency", "ccy"],
    dueDate: ["due date", "due_date", "due"],
    itemName: ["item", "item name", "description", "line item"],
    quantity: ["qty", "quantity"],
    unitPrice: ["unit price", "unit_price", "rate", "price"],
    taxRate: ["tax rate", "vat rate", "tax %", "vat %"],
    unit: ["unit", "uom"],
  },
  rowSchema: invoiceRowSchema,
  idempotencyKeyParts: (row, orgId) =>
    row.invoiceNumber
      ? [orgId, "num", row.invoiceNumber.toLowerCase()]
      : // Empty-number fallback: contact+date+total fingerprint.
        // The "nonum" tag prevents collisions with numbered rows' keys.
        [
          orgId,
          "nonum",
          row.contactName.toLowerCase(),
          row.issueDate,
          // Number() drops trailing zeros so "100.00" and "100" share one key.
          // Changing it would re-import old files as duplicates.
          Number(row.total).toString(),
        ],
};
