import type { Kind } from "@/lib/books";

/** What a purchase caller must know about the two text fields (the old expense form called them the other way round). */
export const PURCHASE_TEXTS =
  " `notes` is the description printed with the document; `internalNotes` stays inside.";

/** The description of one act capability: how it moves the document, and for a quote's send that no delivery is queued. */
export function actDescription(
  kind: Kind,
  noun: string,
  action: string,
): string {
  if (action === "send") {
    return kind === "quote"
      ? "Marks a quote as sent; OpenTab does not email it."
      : `Sends a ${noun} outside OpenTab: the status changes and the delivery is queued in the same transaction.`;
  }
  if (kind === "bill" && action === "void") {
    return `Voids a bill. A paid bill is refused unless \`withPayment\` is true: then its one whole payment is voided with it, and a linked record is ignored as deleted by the user.`;
  }
  return `Does "${action}" on a ${noun} when its status allows it.`;
}
