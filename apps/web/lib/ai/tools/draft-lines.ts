import { z } from "zod";
import { checkAmounts, lineSchema, salesLineSchema } from "@/lib/entities";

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

/** `checkAmounts` for lines the tool has not numbered yet. */
export function checkDraftAmounts(
  data: { items: unknown[]; usesInclusiveTax?: boolean },
  ctx: z.RefinementCtx,
) {
  checkAmounts(
    {
      ...data,
      items: data.items.map((item, sortOrder) => ({
        ...(item as object),
        sortOrder,
      })),
    },
    ctx,
  );
}
