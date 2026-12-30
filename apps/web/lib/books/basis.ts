import { KINDS, isRecordStatus, type Kind } from "./kinds";
import { KIND_STATUSES } from "./transitions";

/** Sale kinds that count as revenue (the sign comes from SIGN). */
export const REVENUE_KINDS: readonly Kind[] = [
  "invoice",
  "credit_note",
  "debit_note",
];

/** Purchase kinds that count as expense. */
export const PURCHASE_KINDS: readonly Kind[] = ["bill", "supplier_credit"];

/** The kinds a flag can sit on and the accountant package lists. */
export const BOOKED_KINDS: readonly Kind[] = [
  "invoice",
  "credit_note",
  "bill",
  "supplier_credit",
];

/** The statuses in which a document counts, per kind: the record statuses of the kinds that count. */
export const COUNTED_STATUSES: Record<Kind, readonly string[]> =
  Object.fromEntries(
    KINDS.map((kind) => [
      kind,
      [...REVENUE_KINDS, ...PURCHASE_KINDS].includes(kind)
        ? KIND_STATUSES[kind].filter(isRecordStatus)
        : [],
    ]),
  ) as unknown as Record<Kind, readonly string[]>;
