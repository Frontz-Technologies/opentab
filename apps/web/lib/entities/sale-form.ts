import { z } from "zod";
import {
  lineFormErrors,
  type LineFormErrors,
  type SavedFigures,
} from "./document-amounts";
import { billLineSchema, lineSchema } from "./document-line";
import { NUMBER_OUT_OF_RANGE_MESSAGE } from "./number-input";
import { vatExemptionByCode } from "./vat-exemption";
// Client-safe file of the books module: its index also holds server-only code.
import { quoteFigures } from "@/lib/books/quote-figures";

export const saleFormLineSchema = z.strictObject({
  productId: z.uuid().nullable().optional(),
  name: z.string().max(255),
  description: z.string().max(4000).nullable().optional(),
  quantity: z.string().regex(/^\d{1,8}(\.\d{1,4})?$/),
  unitPrice: z.string().regex(/^\d{1,10}(\.\d{1,6})?$/),
  unit: z.string().max(50).nullable().optional(),
  unitCode: z
    .string()
    .regex(/^[A-Z0-9]{2,3}$/)
    .nullable()
    .optional(),
  taxCategory: z.enum([
    "standard",
    "reduced",
    "super_reduced",
    "exempt",
    "zero_rated",
    "reverse_charge",
  ]),
  taxRate: z.string().regex(/^(100(\.0{1,4})?|\d{1,2}(\.\d{1,4})?)$/),
  exemptionReasonCode: z
    .string()
    .max(30)
    .refine((v) => vatExemptionByCode(v) !== undefined)
    .nullable()
    .optional(),
  exemptionReasonText: z.string().max(4000).nullable().optional(),
});

export const saleFormSchema = z.strictObject({
  contactId: z.uuid(),
  issueDate: z.iso.date(),
  /** Absent: the contact's payment terms apply. null: no due date. */
  dueDate: z.iso.date().nullable().optional(),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  exchangeRate: z
    .string()
    .regex(/^(?!0+(\.0+)?$)\d{1,10}(\.\d{1,8})?$/)
    .optional(),
  pricesIncludeTax: z.boolean(),
  notes: z.string().max(50000).nullable().optional(),
  terms: z.string().max(50000).nullable().optional(),
  /** Made once per open form; saving twice with it gives one document. */
  attemptId: z.uuid(),
  lines: z.array(saleFormLineSchema).min(1).max(1000),
});

export type SaleFormValues = z.infer<typeof saleFormSchema>;
export type SaleFormLine = z.infer<typeof saleFormLineSchema>;

/** The amounts a quote save stores, as `amountOverflowOf` wants them. */
export const savedFiguresOf =
  (currency: string): SavedFigures =>
  (lines, inclusive) => {
    const { lines: rows, totals } = quoteFigures(lines, inclusive, currency);
    return { lines: rows, totals };
  };

/** A line as the server takes it: a quantity of 0 is refused there. */
const serverSchema = (line: typeof lineSchema) =>
  line.extend({
    quantity: line.shape.quantity.refine((v) => Number(v) > 0, {
      error: NUMBER_OUT_OF_RANGE_MESSAGE,
    }),
  });
const saleLine = serverSchema(lineSchema);
const billLine = serverSchema(billLineSchema as typeof lineSchema);

/** What the sale form shows for its lines: the amounts and totals the server stores (VAT rounded once over the document), and the lines it would refuse. */
export function saleFormFigures(
  items: Parameters<SavedFigures>[0],
  pricesIncludeTax: boolean,
  currency: string,
  /** A supplier's bill takes prices of up to 6 decimals. */
  side: "sale" | "bill" = "sale",
): ReturnType<SavedFigures> & { errors: LineFormErrors | null } {
  const figures = savedFiguresOf(currency);
  return {
    ...figures(items, pricesIncludeTax),
    errors: lineFormErrors(
      { items, usesInclusiveTax: pricesIncludeTax },
      side === "bill" ? billLine : saleLine,
      figures,
    ),
  };
}
