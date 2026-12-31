import type { Kind } from "@/lib/books";
import type { Surface } from "../../core/define";

/** Where each kind is offered; the PR with its screens adds it (`invoice: ["web", "agent", "mcp"]`). */
export const DOCUMENT_SURFACES: Partial<Record<Kind, readonly Surface[]>> = {
  invoice: ["web"],
  credit_note: ["web"],
  bill: ["web"],
  supplier_credit: ["web"],
  quote: ["web"],
};

export const PAYMENT_SURFACES: readonly Surface[] = ["web"];

/**
 * Creates the chat assistant may run for the person, after its card was
 * approved; the other capabilities of the kind stay closed to it.
 */
export const AGENT_CREATES: readonly Kind[] = ["bill", "invoice"];
