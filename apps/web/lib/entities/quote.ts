import { z } from "zod";
import { salesLineSchema } from "./document-line";
import {
  addAmountIssues,
  amountOverflowOf,
  type SavedFigures,
} from "./document-amounts";
import { isSupportedCurrency } from "@/lib/currency";
// Client-safe file of the books module: its index also holds server-only code.
import { quoteFigures } from "@/lib/books/quote-figures";
import { quotes, quoteItems, QUOTE_STATUS } from "@opentab/db/schema";

export { quotes, quoteItems, QUOTE_STATUS };

/** The one calculation a quote or a sale form shows and saves. */
export { quoteFigures };

export const quoteLineItemSchema = salesLineSchema;

/** The amounts a quote save stores, as `amountOverflowOf` wants them. */
export const quoteSavedFigures =
  (currency: string): SavedFigures =>
  (lines, inclusive) => {
    const { lines: rows, totals } = quoteFigures(lines, inclusive, currency);
    return { lines: rows, totals };
  };

export const createQuoteSchema = z
  .object({
    contactId: z.string().uuid(),
    issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    validUntil: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .or(z.literal("")),
    currencyCode: z
      .string()
      .length(3)
      .refine(isSupportedCurrency)
      .default("EUR"),
    usesInclusiveTax: z.coerce.boolean().default(false),
    contactName: z.string().min(1).max(255),
    contactEmail: z.string().email().optional().or(z.literal("")),
    contactVatNumber: z.string().max(50).optional().default(""),
    contactAddress: z.string().optional().default(""),
    notes: z.string().optional().default(""),
    terms: z.string().optional().default(""),
    items: z.array(quoteLineItemSchema).min(1),
  })
  .superRefine((data, ctx) => {
    // An unsupported currency has its own issue; its amounts cannot be worked out.
    if (!isSupportedCurrency(data.currencyCode)) return;
    addAmountIssues(
      amountOverflowOf(
        data.items,
        data.usesInclusiveTax,
        quoteSavedFigures(data.currencyCode),
      ),
      ctx,
    );
  });

export const updateQuoteSchema = createQuoteSchema;

export type QuoteLineItemInput = z.infer<typeof quoteLineItemSchema>;
export type QuoteCreateInput = z.infer<typeof createQuoteSchema>;
