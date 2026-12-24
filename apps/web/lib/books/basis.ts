import type { Kind } from "./kinds";

/** Sale kinds that count as revenue (the sign comes from SIGN). */
export const REVENUE_KINDS: readonly Kind[] = [
  "invoice",
  "credit_note",
  "debit_note",
];

/** Purchase kinds that count as expense. */
export const PURCHASE_KINDS: readonly Kind[] = ["bill", "supplier_credit"];

/** The statuses in which a document counts, per kind. */
export const COUNTED_STATUSES: Record<Kind, readonly string[]> = {
  invoice: ["issued"],
  credit_note: ["issued"],
  debit_note: ["issued"],
  proforma: [],
  quote: [],
  bill: ["booked"],
  supplier_credit: ["booked"],
};

/** Credit kinds whose links reduce a balance. */
export const BALANCE_CREDIT_KINDS: readonly Kind[] = [
  "credit_note",
  "supplier_credit",
];
