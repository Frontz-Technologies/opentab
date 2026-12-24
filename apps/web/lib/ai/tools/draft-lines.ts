import { z } from "zod";
import { lineSchema, salesLineSchema } from "@/lib/entities";

/**
 * The lines a draft tool takes from the model. The same strict reader as the
 * forms: an empty or wrong quantity, price or rate is refused, never filled in.
 * The tool numbers the lines itself.
 */
export const draftInvoiceLines = z
  .array(
    salesLineSchema.omit({
      sortOrder: true,
      productId: true,
      taxCategory: true,
    }),
  )
  .min(1);

export const draftExpenseLines = z
  .array(lineSchema.omit({ sortOrder: true }))
  .min(1);
