import { z } from "zod";
import type { propose } from "@/lib/capabilities";
import { checkAmounts, lineSchema } from "@/lib/entities";

/**
 * The lines a draft tool takes from the model. The same strict reader as the
 * forms: an empty or wrong quantity, price or rate is refused, never filled in.
 * The tool numbers the lines itself.
 */
/** The card of a bill lists 50 lines; one more would be booked unseen. */
export const draftExpenseLines = z
  .array(lineSchema.omit({ sortOrder: true }))
  .min(1)
  .max(50);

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

/** What the model is told about a proposal: its card waits, or why there is none. */
export function proposed(
  asked: Awaited<ReturnType<typeof propose>>,
  nothing: string,
) {
  if (asked.status === "failed") {
    const { code, message } = asked.error;
    return { error: { code, message } };
  }
  if (asked.status !== "pending") {
    throw new Error("The change could not be proposed.");
  }
  return {
    proposalId: asked.id,
    status: "waiting_for_approval",
    note: `${nothing} The user decides on the card; do not say it is done.`,
  };
}
