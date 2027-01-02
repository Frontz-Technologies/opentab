import type { Kind } from "@/lib/books";

/** What a purchase caller must know about the two text fields (easy to take the other way round). */
export const PURCHASE_TEXTS =
  " `notes` is the description printed with the document; `internalNotes` stays inside.";

/** An act capability's description: how it moves the document; a quote's send queues no delivery. */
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
