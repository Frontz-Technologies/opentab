import { z } from "zod";
import { salesLineSchema } from "./document-line";
import { checkAmounts } from "./document-amounts";
import { quotes, quoteItems, QUOTE_STATUS } from "@opentab/db/schema";

export { quotes, quoteItems, QUOTE_STATUS };

export const quoteLineItemSchema = salesLineSchema;

export const createQuoteSchema = z
  .object({
    contactId: z.string().uuid(),
    issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    validUntil: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .or(z.literal("")),
    currencyCode: z.string().length(3).default("EUR"),
    usesInclusiveTax: z.coerce.boolean().default(false),
    contactName: z.string().min(1).max(255),
    contactEmail: z.string().email().optional().or(z.literal("")),
    contactVatNumber: z.string().max(50).optional().default(""),
    contactAddress: z.string().optional().default(""),
    notes: z.string().optional().default(""),
    terms: z.string().optional().default(""),
    items: z.array(quoteLineItemSchema).min(1),
  })
  .superRefine(checkAmounts);

export const updateQuoteSchema = createQuoteSchema;

export type QuoteLineItemInput = z.infer<typeof quoteLineItemSchema>;
export type QuoteCreateInput = z.infer<typeof createQuoteSchema>;
